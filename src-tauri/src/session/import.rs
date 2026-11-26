//! A recording made elsewhere, made into a meeting: a phone's voice memo, a
//! Zoom or Teams download, a dictaphone file.
//!
//! The file is decoded (mp3, m4a/AAC, wav, flac, ogg), mixed to one channel,
//! brought to 16 kHz and written as the meeting's audio files, exactly as a
//! live recording would have left them: playback, the waveform, search, the
//! clean-up and the summary then work on it as on any other meeting. The
//! speech in it is found and transcribed as recovery does it, in one pass.
//!
//! The meeting is marked started and ended only once it is all done, so a
//! half-imported meeting is never offered for recovery.

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::recovery::rebuild_peaks;
use super::{audio_dir, new_id, SessionDeps};
use crate::audio::vad::{CutterConfig, Segmenter};
use crate::audio::writer::{read_samples, ChunkWriter};
use crate::audio::{ms_of_samples, SourceKind, SAMPLE_RATE};
use crate::ipc::SegmentFinal;
use crate::stt::Transcriber;

/// Where an import is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ImportStage {
    /// Decoding the file into the meeting's audio.
    Reading,
    /// Finding and transcribing what was said.
    Transcribing,
}

/// Audio read and transcribed at a time: half a minute.
const BLOCK: usize = 30 * SAMPLE_RATE as usize;

/// The file's audio, mixed to mono, resampled to 16 kHz, written to `dir`.
/// `progress` hears seconds read of seconds in the file (0 when the file
/// does not say how long it is). Returns the number of samples written.
pub fn decode_into(path: &Path, dir: &Path, progress: &dyn Fn(u32, u32)) -> Result<u64, String> {
    use anlg_resampler::{Async, FixedAsync, PolynomialDegree, RubatoChunkResampler};
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
    use symphonia::core::errors::Error;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let file = std::fs::File::open(path)
        .map_err(|error| format!("the file could not be opened: {error}"))?;
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(extension) = path.extension().and_then(|extension| extension.to_str()) {
        hint.with_extension(extension);
    }
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|_| "this is not an audio file Scribe can read".to_string())?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|track| track.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or("the file has no sound in it")?;
    let track_id = track.id;
    let time_base = track.codec_params.time_base;
    let total_s = match (track.codec_params.n_frames, track.codec_params.sample_rate) {
        (Some(frames), Some(rate)) if rate > 0 => (frames / u64::from(rate)) as u32,
        _ => 0,
    };
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|_| "the sound in this file is in a format Scribe cannot read".to_string())?;

    let mut writer = ChunkWriter::create(dir).map_err(|error| error.to_string())?;
    let mut written = 0u64;
    let mut resampler: Option<RubatoChunkResampler<Async<f32>, 1>> = None;
    let mut rate = 0u32;
    let mut mono: Vec<f32> = Vec::new();
    // Samples fed to the resampler: the zeros it is padded with at the end
    // must not lengthen the recording.
    let mut fed = 0u64;

    let mut write = |samples: &[f32], written: &mut u64| -> Result<(), String> {
        writer.write(samples).map_err(|error| error.to_string())?;
        *written += samples.len() as u64;
        Ok(())
    };

    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(Error::IoError(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
                break
            }
            // A stream that changes shape midway: what came before is kept.
            Err(Error::ResetRequired) => break,
            Err(error) => return Err(format!("the file could not be read to its end: {error}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            // One bad frame is skipped, as players do.
            Err(Error::DecodeError(_)) | Err(Error::IoError(_)) => continue,
            Err(error) => return Err(format!("the file could not be decoded: {error}")),
        };
        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        if rate == 0 {
            rate = spec.rate;
            if rate != SAMPLE_RATE {
                let ratio = f64::from(SAMPLE_RATE) / f64::from(rate);
                let block = 4096;
                let inner = Async::<f32>::new_poly(
                    ratio,
                    2.0,
                    PolynomialDegree::Cubic,
                    block,
                    1,
                    FixedAsync::Input,
                )
                .map_err(|error| format!("the sound could not be resampled: {error}"))?;
                resampler = Some(RubatoChunkResampler::new(inner, block, block));
            }
        }
        let mut samples = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        samples.copy_interleaved_ref(decoded);
        mono.clear();
        mono.extend(
            samples
                .samples()
                .chunks(channels)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32),
        );
        match resampler.as_mut() {
            None => write(&mono, &mut written)?,
            Some(resampler) => {
                for &sample in &mono {
                    resampler.push_sample(sample);
                }
                fed += mono.len() as u64;
                resampler
                    .process_all_ready_blocks()
                    .map_err(|error| error.to_string())?;
                if let Some(out) = resampler.take_all_output() {
                    write(&out, &mut written)?;
                }
            }
        }
        if let Some(base) = time_base {
            let at = base.calc_time(packet.ts());
            progress(at.seconds as u32, total_s);
        }
    }
    if let Some(resampler) = resampler.as_mut() {
        resampler
            .process_partial_block(true)
            .map_err(|error| error.to_string())?;
        if let Some(out) = resampler.take_all_output() {
            let wanted = (fed as f64 * f64::from(SAMPLE_RATE) / f64::from(rate)).round() as u64;
            let keep = wanted.saturating_sub(written).min(out.len() as u64) as usize;
            write(&out[..keep], &mut written)?;
        }
    }
    drop(write);
    writer.finish().map_err(|error| error.to_string())?;
    if written == 0 {
        return Err("the file has no sound in it".into());
    }
    Ok(written)
}

/// Finds and transcribes the speech in `samples` of the meeting's audio.
/// `progress` hears seconds done of seconds in all.
pub fn transcribe_all(
    deps: &SessionDeps,
    meeting_id: &str,
    samples: u64,
    transcriber: &dyn Transcriber,
    progress: &dyn Fn(u32, u32),
) -> Vec<SegmentFinal> {
    let source = SourceKind::Laptop;
    let dir = audio_dir(&deps.data_dir, meeting_id, source);
    let total_s = ms_of_samples(samples) / 1000;
    let mut segmenter = Segmenter::new((deps.detector)(), CutterConfig::default());
    let mut utterances = Vec::new();
    let mut segments = Vec::new();
    let mut position = 0u64;
    let mut hear = |utterances: &mut Vec<crate::audio::vad::Utterance>| {
        for utterance in utterances.drain(..) {
            let transcript = transcriber.transcribe(&utterance.samples);
            if !transcript.text.is_empty() {
                segments.push(SegmentFinal {
                    id: new_id("s"),
                    meeting_id: meeting_id.to_string(),
                    t0_ms: utterance.t0_ms,
                    t1_ms: utterance.t1_ms,
                    speaker_label: source.label().to_string(),
                    source: source.id().to_string(),
                    text: transcript.text,
                    confidence: transcript.confidence,
                });
            }
        }
    };
    while position < samples {
        let count = (samples - position).min(BLOCK as u64) as usize;
        let block = read_samples(&dir, position, count);
        if block.is_empty() {
            break;
        }
        segmenter.push(&block, &mut utterances);
        hear(&mut utterances);
        position += block.len() as u64;
        progress(ms_of_samples(position) / 1000, total_s);
    }
    segmenter.flush(&mut utterances);
    hear(&mut utterances);
    segments
}

/// Makes `meeting_id`, a meeting created for it and never recorded, out of
/// the recording at `path`, transcribed with `model_id`. Returns its length.
/// On failure the meeting's files are left for the caller to remove.
pub async fn import(
    deps: &SessionDeps,
    meeting_id: &str,
    path: &Path,
    model_id: &str,
    progress: impl Fn(ImportStage, u32, u32) + Send + Sync + 'static,
) -> Result<u32, String> {
    let work = {
        let deps = deps.clone();
        let (meeting_id, model_id) = (meeting_id.to_string(), model_id.to_string());
        let path = path.to_path_buf();
        // Decoding an hour of audio and running the recogniser are blocking
        // work: keep them off the async runtime.
        tokio::task::spawn_blocking(move || -> Result<(u64, Vec<SegmentFinal>), String> {
            let transcriber: Arc<dyn Transcriber> = (deps.transcriber)(&model_id)
                .map_err(|_| "the speech model is not installed".to_string())?;
            let dir = audio_dir(&deps.data_dir, &meeting_id, SourceKind::Laptop);
            let samples = decode_into(&path, &dir, &|done, total| {
                progress(ImportStage::Reading, done, total)
            })?;
            rebuild_peaks(&deps.data_dir, &meeting_id, samples)
                .map_err(|error| error.to_string())?;
            let segments = transcribe_all(
                &deps,
                &meeting_id,
                samples,
                transcriber.as_ref(),
                &|done, total| progress(ImportStage::Transcribing, done, total),
            );
            Ok((samples, segments))
        })
    };
    let (samples, segments) = work.await.map_err(|error| error.to_string())??;

    let storage = |error: sqlx::Error| error.to_string();
    for segment in &segments {
        deps.store.insert_segment(segment).await.map_err(storage)?;
    }
    let duration_ms = ms_of_samples(samples);
    deps.store
        .mark_started(meeting_id, false)
        .await
        .map_err(storage)?;
    deps.store
        .mark_ended(meeting_id, duration_ms)
        .await
        .map_err(storage)?;
    log::info!(
        "recording imported: {duration_ms} ms of audio, {} segments",
        segments.len()
    );
    Ok(duration_ms)
}

#[cfg(test)]
mod tests {
    use super::super::testing::*;
    use super::*;
    use crate::audio::writer::chunk_files;

    /// A 44.1 kHz stereo WAV: `pattern` is (ms, loud) stretches.
    fn wav(name: &str, pattern: &[(u32, bool)]) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("scribe-import-{name}-{}.wav", std::process::id()));
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 44_100,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        let mut n = 0u64;
        for &(ms, loud) in pattern {
            for _ in 0..(44_100 * u64::from(ms) / 1000) {
                let value = if loud {
                    (0.3 * (n as f32 * 2.0 * std::f32::consts::PI * 220.0 / 44_100.0).sin()
                        * f32::from(i16::MAX)) as i16
                } else {
                    0
                };
                writer.write_sample(value).unwrap();
                writer.write_sample(value).unwrap();
                n += 1;
            }
        }
        writer.finalize().unwrap();
        path
    }

    fn deps(rig: &Rig, with_model: bool) -> SessionDeps {
        SessionDeps {
            data_dir: rig.data_dir.clone(),
            store: rig.store.clone(),
            source: rig.source.clone(),
            events: rig.events.clone(),
            detector: Arc::new(|| Box::new(crate::audio::vad::EnergyDetector { floor_rms: 0.01 })),
            transcriber: Arc::new(move |_| {
                if with_model {
                    Ok(Arc::new(CountingTranscriber) as Arc<dyn Transcriber>)
                } else {
                    Err(crate::stt::SttError::NotInstalled)
                }
            }),
            mute_system: rig.mute_system.clone(),
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_recording_from_a_file_becomes_a_finished_meeting_with_its_transcript() {
        let rig = rig("import", true).await;
        meeting(&rig.store, "m_1").await;
        let file = wav(
            "ok",
            &[
                (1_000, false),
                (3_000, true),
                (2_000, false),
                (4_000, true),
                (2_000, false),
            ],
        );
        let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = heard.clone();
        let duration = import(
            &deps(&rig, true),
            "m_1",
            &file,
            "test",
            move |stage, done, total| {
                seen.lock().unwrap().push((stage, done, total));
            },
        )
        .await
        .unwrap();

        // 12 s of audio, at 16 kHz, in two chunk files.
        assert!(duration.abs_diff(12_000) < 50, "{duration}");
        let dir = audio_dir(&rig.data_dir, "m_1", SourceKind::Laptop);
        assert_eq!(chunk_files(&dir).unwrap().len(), 2);

        let meeting = rig.store.meeting("m_1").await.unwrap().unwrap();
        assert!(meeting.started_at_ms.is_some() && meeting.ended_at_ms.is_some());
        assert!(!meeting.is_unfinished());
        assert!(meeting.duration_ms.abs_diff(12_000) < 50);

        // The two stretches of sound, at their places in the recording.
        let segments = rig.store.segments("m_1").await.unwrap();
        assert_eq!(segments.len(), 2, "{segments:?}");
        assert!(segments[0].t0_ms.abs_diff(1_000) < 300, "{segments:?}");
        assert!(segments[1].t0_ms.abs_diff(6_000) < 300, "{segments:?}");
        assert_eq!(segments[0].source, "laptop");

        let heard = heard.lock().unwrap();
        assert!(heard
            .iter()
            .any(|(stage, _, _)| *stage == ImportStage::Reading));
        assert_eq!(
            heard
                .last()
                .map(|(stage, done, total)| (*stage, *done, *total)),
            Some((ImportStage::Transcribing, 12, 12))
        );
        let _ = std::fs::remove_file(file);
        let _ = std::fs::remove_dir_all(&rig.data_dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_file_that_is_not_audio_is_refused_and_the_meeting_is_left_unrecorded() {
        let rig = rig("import-bad", true).await;
        meeting(&rig.store, "m_1").await;
        let file =
            std::env::temp_dir().join(format!("scribe-import-bad-{}.mp3", std::process::id()));
        std::fs::write(&file, b"this is a text file, not a recording").unwrap();
        let result = import(&deps(&rig, true), "m_1", &file, "test", |_, _, _| {}).await;
        assert!(result.is_err());
        let meeting = rig.store.meeting("m_1").await.unwrap().unwrap();
        assert!(meeting.started_at_ms.is_none());
        let _ = std::fs::remove_file(file);
        let _ = std::fs::remove_dir_all(&rig.data_dir);
    }

    /// A real file through the real models, timed:
    /// `SCRIBE_IMPORT_FILE=… cargo test --lib real_recording -- --ignored --nocapture`.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "needs the installed speech model and SCRIBE_IMPORT_FILE"]
    async fn a_real_recording_through_the_real_models() {
        let Ok(file) = std::env::var("SCRIBE_IMPORT_FILE") else {
            return;
        };
        let data_dir = std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap())
            .join("co.custore.scribe");
        let spec = crate::stt::models::spec(crate::stt::models::DEFAULT_MODEL).unwrap();
        let model: Arc<dyn Transcriber> = Arc::new(
            crate::stt::LocalSherpa::load(spec, &data_dir, crate::stt::default_threads(), "cpu")
                .unwrap(),
        );
        let rig = rig("import-real", true).await;
        meeting(&rig.store, "m_1").await;
        let mut deps = deps(&rig, true);
        deps.transcriber = Arc::new(move |_| Ok(model.clone()));
        deps.detector = Arc::new(crate::state::detector);
        let started = std::time::Instant::now();
        let duration = import(&deps, "m_1", Path::new(&file), "real", |_, _, _| {})
            .await
            .unwrap();
        let segments = rig.store.segments("m_1").await.unwrap();
        println!(
            "{} s of audio imported in {:.1} s: {} segments",
            duration / 1000,
            started.elapsed().as_secs_f32(),
            segments.len()
        );
        for segment in segments.iter().take(8) {
            println!("[{}] {}", segment.t0_ms / 1000, segment.text);
        }
        let _ = std::fs::remove_dir_all(&rig.data_dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn without_a_speech_model_nothing_is_imported() {
        let rig = rig("import-nomodel", false).await;
        meeting(&rig.store, "m_1").await;
        let file = wav("nomodel", &[(1_000, true)]);
        let result = import(&deps(&rig, false), "m_1", &file, "test", |_, _, _| {}).await;
        assert_eq!(result, Err("the speech model is not installed".to_string()));
        let _ = std::fs::remove_file(file);
        let _ = std::fs::remove_dir_all(&rig.data_dir);
    }
}

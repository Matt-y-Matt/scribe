use rodio::cpal::traits::HostTrait;
use rodio::stream::{DeviceSinkBuilder, DeviceSinkError, MixerDeviceSink};
use rodio::{DeviceTrait, cpal};

pub fn open_default_playback_sink() -> Result<MixerDeviceSink, DeviceSinkError> {
    open_default_playback_sink_with(log_audio_stream_error)
}

/// The id of the system's default output device right now, to notice that
/// the user switched speakers or unplugged a headset.
pub fn default_output_device_id() -> Option<String> {
    cpal::default_host()
        .default_output_device()
        .and_then(|device| device.id().ok())
        .map(|id| id.1)
}

/// Like [`open_default_playback_sink`], with `on_error` hearing stream
/// errors, such as the device going away.
pub fn open_default_playback_sink_with<F>(on_error: F) -> Result<MixerDeviceSink, DeviceSinkError>
where
    F: FnMut(cpal::StreamError) + Clone + Send + 'static,
{
    let open_builder = |builder: DeviceSinkBuilder| open_builder(builder, on_error.clone());
    DeviceSinkBuilder::from_default_device()
        .and_then(open_builder)
        .or_else(|original_err| {
            let devices = match cpal::default_host().output_devices() {
                Ok(devices) => devices,
                Err(err) => {
                    tracing::warn!(error = %err, "error getting list of output devices");
                    return Err(original_err);
                }
            };
            devices
                .filter(is_usable_output_device)
                .find_map(|device| {
                    DeviceSinkBuilder::from_device(device)
                        .and_then(open_builder)
                        .ok()
                })
                .ok_or(original_err)
        })
}

fn open_builder<F>(builder: DeviceSinkBuilder, on_error: F) -> Result<MixerDeviceSink, DeviceSinkError>
where
    F: FnMut(cpal::StreamError) + Clone + Send + 'static,
{
    // rodio's default callback uses eprintln!, which panics if writing to stderr fails.
    builder
        .with_error_callback(on_error)
        .open_sink_or_fallback()
        .map(disable_drop_log)
}

fn disable_drop_log(mut sink: MixerDeviceSink) -> MixerDeviceSink {
    sink.log_on_drop(false);
    sink
}

fn is_usable_output_device(device: &impl DeviceTrait) -> bool {
    if device
        .id()
        .ok()
        .is_some_and(|id| is_silent_output_pcm(&id.1))
    {
        return false;
    }

    let Some(description) = device.description().ok() else {
        return false;
    };
    if is_silent_output_pcm(description.name())
        || description.driver().is_some_and(is_silent_output_pcm)
    {
        return false;
    }

    description.driver().is_some()
}

fn is_silent_output_pcm(id: &str) -> bool {
    matches!(
        id.trim()
            .split_once([':', ','])
            .map_or(id.trim(), |(plugin, _)| plugin),
        "null" | "dummy"
    )
}

fn log_audio_stream_error(err: cpal::StreamError) {
    tracing::warn!(error = %err, "audio output stream error");
}

#[cfg(test)]
mod tests {
    use super::is_silent_output_pcm;

    #[test]
    fn skips_alsa_discard_pcms() {
        assert!(is_silent_output_pcm("null"));
        assert!(is_silent_output_pcm("dummy"));
        assert!(is_silent_output_pcm("null:CARD=Dummy"));
        assert!(!is_silent_output_pcm("alsa"));
        assert!(!is_silent_output_pcm("default"));
        assert!(!is_silent_output_pcm("pipewire"));
        assert!(!is_silent_output_pcm("hw:0,0"));
    }
}

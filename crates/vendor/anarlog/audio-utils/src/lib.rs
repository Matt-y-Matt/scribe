// Trimmed for Scribe (see ../../VENDORED.md): upstream also has decoding,
// resampling and Vorbis helpers that `audio-actual` does not use.
mod pcm;
mod playback;

pub use pcm::*;
pub use playback::{
    default_output_device_id, open_default_playback_sink, open_default_playback_sink_with,
};

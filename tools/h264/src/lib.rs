//! H.264 für das AppImage, siehe `Cargo.toml`. WebKit spielt Videos mit GStreamer ab
//! und findet diesen Baustein, weil er bei den anderen im Ordner `gstreamer-1.0` liegt.

mod decoder;
mod nal;

use decoder::register;

gst::plugin_define!(
    rostfreih264,
    env!("CARGO_PKG_DESCRIPTION"),
    register,
    env!("CARGO_PKG_VERSION"),
    "GPL",
    env!("CARGO_PKG_NAME"),
    env!("CARGO_PKG_NAME"),
    env!("CARGO_PKG_REPOSITORY")
);

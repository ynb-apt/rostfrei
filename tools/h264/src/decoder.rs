//! Das eigentliche Element: nimmt H.264 aus MP4 und Matroska oder mit Startcodes und
//! gibt Bilder aus.

use std::ptr::null_mut;
use std::slice;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use gst::glib;
use gst::prelude::*;
use gst::subclass::prelude::*;
use gst_video::prelude::*;
use gst_video::subclass::prelude::*;
use gst_video::video_codec_state::Readable;
use gst_video::{VideoCodecFrame, VideoCodecState, VideoFormat, VideoFrameRef};
use openh264::decoder::{Decoder, DecoderConfig, DecoderRawAPI};
use openh264::OpenH264API;
use openh264_sys2::{SBufferInfo, DECODER_OPTION_END_OF_STREAM};

use crate::nal::Avc;

/// So viele Bilder dürfen in Folge misslingen, bis das Video als kaputt gilt.
const MAX_ERRORS: i32 = 60;

static CAT: LazyLock<gst::DebugCategory> =
    LazyLock::new(|| gst::DebugCategory::new("rostfreih264dec", gst::DebugColorFlags::empty(), Some("H.264 (OpenH264)")));

glib::wrapper! {
    pub struct H264Dec(ObjectSubclass<Element>) @extends gst_video::VideoDecoder, gst::Element, gst::Object;
}

pub fn register(plugin: &gst::Plugin) -> Result<(), glib::BoolError> {
    gst::Element::register(Some(plugin), "rostfreih264dec", gst::Rank::PRIMARY, H264Dec::static_type())
}

#[derive(Default)]
pub struct Element {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    decoder: Option<Decoder>,
    /// Beschreibung aus der Datei; `None`: Die Bilder kommen schon mit Startcodes.
    avc: Option<Avc>,
    /// Der nächste Aufruf muss SPS und PPS mitschicken.
    headers_due: bool,
    /// Speicher für das umgewandelte Bild
    packet: Vec<u8>,
    input: Option<VideoCodecState<'static, Readable>>,
    size: Option<(u32, u32)>,
}

/// Was OpenH264 zurückgibt. Die Zeiger gelten nur bis zu seinem nächsten Aufruf.
struct Picture {
    planes: [*mut u8; 3],
    info: SBufferInfo,
}

impl Picture {
    fn new(number: u32) -> Self {
        let info = SBufferInfo { uiInBsTimeStamp: number.into(), ..Default::default() };
        Self { planes: [null_mut(); 3], info }
    }

    fn ready(&self) -> bool {
        self.info.iBufferStatus == 1 && self.planes.iter().all(|p| !p.is_null())
    }
}

impl State {
    /// Frischer Decoder, der von vorigen Bildern nichts mehr weiß.
    fn restart(&mut self) -> Result<(), openh264::Error> {
        self.headers_due = true;
        self.decoder = None;
        self.decoder = Some(Decoder::with_api_config(OpenH264API::from_source(), DecoderConfig::new())?);
        Ok(())
    }

    fn raw(&mut self) -> Option<&DecoderRawAPI> {
        // Sicher: Es wird nur dekodiert und keine Einstellung geändert, auf die `Decoder` baut
        self.decoder.as_mut().map(|decoder| unsafe { &*decoder.raw_api() })
    }

    /// Gibt ein Bild hinein und bekommt oft ein früheres heraus, weil B-Bilder
    /// umsortiert werden. `false`: Es ließ sich nicht dekodieren.
    fn decode(&mut self, data: &[u8], picture: &mut Picture) -> bool {
        let mut packet = std::mem::take(&mut self.packet);
        let data = match &self.avc {
            Some(avc) => {
                avc.convert(data, self.headers_due, &mut packet);
                &packet
            }
            None => data,
        };
        let ok = match (i32::try_from(data.len()), self.raw()) {
            (Ok(length @ 1..), Some(raw)) => {
                // Sicher: Zeiger und Länge gehören zu `data`, das Ergebnis zu `picture`
                unsafe { raw.decode_frame_no_delay(data.as_ptr(), length, picture.planes.as_mut_ptr(), &mut picture.info) == 0 }
            }
            _ => false,
        };
        self.packet = packet;
        self.headers_due &= !ok;
        ok
    }

    /// Holt am Ende ein Bild, das noch auf andere gewartet hat.
    fn remaining(&mut self) -> Option<Picture> {
        let mut picture = Picture::new(0);
        let raw = self.raw()?;
        let mut end = 1i32;
        // Sicher wie oben; die Einstellung ist laut Schnittstelle ein `int`
        let code = unsafe {
            raw.set_option(DECODER_OPTION_END_OF_STREAM, (&raw mut end).cast());
            raw.flush_frame(picture.planes.as_mut_ptr(), &mut picture.info)
        };
        (code == 0 && picture.ready()).then_some(picture)
    }
}

impl Element {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Kopiert ein fertiges Bild in den Puffer der Ausgabe.
    fn show(&self, mut state: MutexGuard<State>, picture: &Picture) -> Result<gst::FlowSuccess, gst::FlowError> {
        let decoder = self.obj();
        let Some(mut frame) = i32::try_from(picture.info.uiOutYuvTimeStamp).ok().and_then(|n| decoder.frame(n)) else {
            // Nach einem Sprung im Video: Das Bild will niemand mehr
            return Ok(gst::FlowSuccess::Ok);
        };
        // Sicher: OpenH264 gibt Bilder immer im Arbeitsspeicher zurück
        let memory = unsafe { picture.info.UsrData.sSystemBuffer };
        let (Ok(width), Ok(height)) = (u32::try_from(memory.iWidth), u32::try_from(memory.iHeight)) else {
            return decoder.drop_frame(frame);
        };
        if state.size != Some((width, height)) {
            let output = decoder.set_output_state(VideoFormat::I420, width, height, state.input.as_ref())?;
            decoder.negotiate(output)?;
            state.size = Some((width, height));
        }
        decoder.allocate_output_frame(&mut frame, None)?;
        let output = decoder.output_state().ok_or(gst::FlowError::NotNegotiated)?;
        let buffer = frame.output_buffer_mut().ok_or(gst::FlowError::Error)?;
        let mut target = VideoFrameRef::from_buffer_ref_writable(buffer, output.info()).map_err(|_| gst::FlowError::Error)?;
        for (i, plane) in picture.planes.iter().enumerate() {
            let (width, height) = (target.comp_width(i as u32) as usize, target.comp_height(i as u32) as usize);
            let from = usize::try_from(memory.iStride[i.min(1)]).unwrap_or(0);
            let to = usize::try_from(target.plane_stride()[i]).unwrap_or(0);
            if width == 0 || height == 0 || from < width || to < width {
                return Err(gst::FlowError::Error);
            }
            // Sicher: So groß ist eine Ebene mit diesen Maßen, und bis zum nächsten
            // Aufruf des Decoders – `state` ist gesperrt – ändert sie niemand
            let source = unsafe { slice::from_raw_parts(plane.cast_const(), from * (height - 1) + width) };
            let target = target.plane_data_mut(i as u32).map_err(|_| gst::FlowError::Error)?;
            for (source, target) in source.chunks(from).zip(target.chunks_mut(to)) {
                target[..width].copy_from_slice(&source[..width]);
            }
        }
        drop(target);
        drop(state);
        decoder.finish_frame(frame)
    }
}

#[glib::object_subclass]
impl ObjectSubclass for Element {
    const NAME: &'static str = "RostfreiH264Dec";
    type Type = H264Dec;
    type ParentType = gst_video::VideoDecoder;
}

impl ObjectImpl for Element {
    fn constructed(&self) {
        self.parent_constructed();
        let decoder = self.obj();
        decoder.set_packetized(true);
        decoder.set_needs_format(true);
        decoder.set_max_errors(MAX_ERRORS);
    }
}

impl GstObjectImpl for Element {}

impl ElementImpl for Element {
    fn metadata() -> Option<&'static gst::subclass::ElementMetadata> {
        static METADATA: LazyLock<gst::subclass::ElementMetadata> = LazyLock::new(|| {
            gst::subclass::ElementMetadata::new("H.264 decoder", "Codec/Decoder/Video", env!("CARGO_PKG_DESCRIPTION"), "Rostfrei")
        });
        Some(&METADATA)
    }

    fn pad_templates() -> &'static [gst::PadTemplate] {
        static TEMPLATES: LazyLock<Vec<gst::PadTemplate>> = LazyLock::new(|| {
            // 10 Bit und 4:2:2 kann OpenH264 nicht, deshalb die Liste der Profile
            let sink = gst::Caps::builder("video/x-h264")
                .field("stream-format", gst::List::new(["avc", "avc3", "byte-stream"]))
                .field("alignment", "au")
                .field("profile", gst::List::new(["constrained-baseline", "baseline", "main", "high", "constrained-high", "progressive-high"]))
                .build();
            let src = gst_video::VideoCapsBuilder::new().format(VideoFormat::I420).build();
            [("sink", gst::PadDirection::Sink, sink), ("src", gst::PadDirection::Src, src)]
                .map(|(name, direction, caps)| gst::PadTemplate::new(name, direction, gst::PadPresence::Always, &caps).unwrap())
                .into()
        });
        &TEMPLATES
    }
}

impl VideoDecoderImpl for Element {
    fn start(&self) -> Result<(), gst::ErrorMessage> {
        let mut state = self.state();
        *state = State::default();
        state.restart().map_err(|e| gst::error_msg!(gst::LibraryError::Init, ["OpenH264: {e}"]))
    }

    fn stop(&self) -> Result<(), gst::ErrorMessage> {
        *self.state() = State::default();
        Ok(())
    }

    fn set_format(&self, input: &VideoCodecState<'static, Readable>) -> Result<(), gst::LoggableError> {
        let mut state = self.state();
        let caps = input.caps().and_then(|caps| caps.structure(0));
        state.avc = match caps.and_then(|s| s.get::<&str>("stream-format").ok()) {
            Some("byte-stream") => None,
            _ => {
                let data = input.codec_data().and_then(|buffer| buffer.map_readable().ok());
                Some(data.and_then(|data| Avc::parse(&data)).ok_or_else(|| gst::loggable_error!(CAT, "Beschreibung des Videos fehlt"))?)
            }
        };
        state.input = Some(input.clone());
        state.restart().map_err(|e| gst::loggable_error!(CAT, "OpenH264: {e}"))
    }

    /// Nach einem Sprung geht es mit einem vollständigen Bild weiter.
    fn flush(&self) -> bool {
        self.state().restart().is_ok()
    }

    fn drain(&self) -> Result<gst::FlowSuccess, gst::FlowError> {
        loop {
            let mut state = self.state();
            let Some(picture) = state.remaining() else { return Ok(gst::FlowSuccess::Ok) };
            self.show(state, &picture)?;
        }
    }

    fn finish(&self) -> Result<gst::FlowSuccess, gst::FlowError> {
        self.drain()
    }

    fn handle_frame(&self, frame: VideoCodecFrame) -> Result<gst::FlowSuccess, gst::FlowError> {
        let mut picture = Picture::new(frame.system_frame_number());
        let mut state = self.state();
        let ok = match frame.input_buffer().map(|buffer| buffer.map_readable()) {
            Some(Ok(data)) => state.decode(&data, &mut picture),
            _ => false,
        };
        if picture.ready() {
            // Meist ein anderes als das gerade hineingegebene
            drop(frame);
            return self.show(state, &picture);
        }
        drop(state);
        if ok {
            return Ok(gst::FlowSuccess::Ok);
        }
        let decoder = self.obj();
        decoder.drop_frame(frame)?;
        gst_video::video_decoder_error!(decoder, 1, gst::StreamError::Decode, ("Bild nicht lesbar"))
    }
}

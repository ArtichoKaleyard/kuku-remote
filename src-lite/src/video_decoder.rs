//! Software H.264 + lossless RGBA video frame decoder & shared framebuffer for `kuku-remote-lite`.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use kuku_remote::DecodedRemoteFrame;
#[cfg(feature = "h264-decode")]
use openh264::decoder::Decoder;
#[cfg(feature = "h264-decode")]
use openh264::formats::YUVSource;

/// Latest decoded RGBA8 frame ready for `cpui::Frame::pixels_scaled` blitting.
#[derive(Clone)]
pub struct SharedVideoFrame {
    pub width: u32,
    pub height: u32,
    pub codec_label: &'static str,
    pub rgba: Arc<Vec<u8>>,
}

/// Thread-safe triple-free latest-frame buffer shared between the decode worker and UI `paint()`.
pub struct RemoteVideoBuffer {
    latest: Mutex<Option<SharedVideoFrame>>,
    last_error: Mutex<Option<String>>,
    revision: AtomicU64,
    fps: AtomicU32,
    fps_window_start: Mutex<Instant>,
    fps_window_frames: AtomicU32,
}

impl RemoteVideoBuffer {
    pub fn new() -> Self {
        Self {
            latest: Mutex::new(None),
            last_error: Mutex::new(None),
            revision: AtomicU64::new(0),
            fps: AtomicU32::new(0),
            fps_window_start: Mutex::new(Instant::now()),
            fps_window_frames: AtomicU32::new(0),
        }
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }

    pub fn fps(&self) -> u32 {
        self.fps.load(Ordering::Relaxed)
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_error(&self, err: impl Into<String>) {
        if let Ok(mut g) = self.last_error.lock() {
            *g = Some(err.into());
        }
    }

    pub fn clear_error(&self) {
        if let Ok(mut g) = self.last_error.lock() {
            *g = None;
        }
    }

    pub fn publish(&self, frame: SharedVideoFrame) {
        if let Ok(mut g) = self.latest.lock() {
            *g = Some(frame);
        }
        self.clear_error();
        self.revision.fetch_add(1, Ordering::Release);

        let count = self.fps_window_frames.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut started) = self.fps_window_start.try_lock() {
            let elapsed = started.elapsed();
            if elapsed.as_millis() >= 1_000 {
                let measured = ((f64::from(count) / elapsed.as_secs_f64()).round() as u32).max(1);
                self.fps.store(measured, Ordering::Relaxed);
                self.fps_window_frames.store(0, Ordering::Relaxed);
                *started = Instant::now();
            }
        }
    }

    pub fn latest(&self) -> Option<SharedVideoFrame> {
        self.latest.lock().ok().and_then(|g| g.clone())
    }
}

/// Stateful software decoder supporting H.264 Annex-B (`openh264`) and raw/zlib RGBA frames.
pub struct SoftwareVideoDecoder {
    #[cfg(feature = "h264-decode")]
    h264: Option<Decoder>,
    scratch_rgba: Vec<u8>,
}

impl SoftwareVideoDecoder {
    pub fn new() -> Self {
        Self {
            #[cfg(feature = "h264-decode")]
            h264: None,
            scratch_rgba: Vec::new(),
        }
    }

    /// Resets stateful H.264 decoder instances on stream epoch change.
    pub fn reset(&mut self) {
        #[cfg(feature = "h264-decode")]
        {
            self.h264 = None;
        }
    }

    /// Decodes an H.264 Annex-B access unit into a contiguous `SharedVideoFrame`.
    pub fn decode_h264_annex_b(
        &mut self,
        annex_b: &[u8],
        rotation_deg: u16,
    ) -> Result<Option<SharedVideoFrame>, String> {
        #[cfg(feature = "h264-decode")]
        {
            if self.h264.is_none() {
                self.h264 = Some(
                    Decoder::new().map_err(|e| format!("openh264 init failed: {e}"))?,
                );
            }
            let dec = self.h264.as_mut().expect("openh264 decoder initialized");
            let yuv_opt = dec
                .decode(annex_b)
                .map_err(|e| format!("openh264 decode failed: {e}"))?;
            let Some(yuv) = yuv_opt else {
                return Ok(None);
            };
            let (w, h) = yuv.dimensions();
            if w == 0 || h == 0 {
                return Ok(None);
            }
            let needed = w.saturating_mul(h).saturating_mul(4);
            self.scratch_rgba.resize(needed, 0);
            yuv.write_rgba8(&mut self.scratch_rgba);

            let (out_w, out_h, rgba) = if rotation_deg.is_multiple_of(360) {
                (w as u32, h as u32, self.scratch_rgba.clone())
            } else {
                rotate_rgba(w as u32, h as u32, &self.scratch_rgba, rotation_deg)
            };

            Ok(Some(SharedVideoFrame {
                width: out_w,
                height: out_h,
                codec_label: "H.264 (OpenH264)",
                rgba: Arc::new(rgba),
            }))
        }
        #[cfg(not(feature = "h264-decode"))]
        {
            let _ = (annex_b, rotation_deg);
            Err("H.264 software decoder feature is disabled".to_owned())
        }
    }

    /// Converts a host-decoded `RawRgba`/`Zlib` frame into `SharedVideoFrame` without copying
    /// when `rotation_deg == 0`.
    pub fn convert_raw_frame(&self, frame: DecodedRemoteFrame) -> Option<SharedVideoFrame> {
        if frame.width == 0 || frame.height == 0 {
            return None;
        }
        if frame.rotation_deg.is_multiple_of(360) {
            Some(SharedVideoFrame {
                width: frame.width,
                height: frame.height,
                codec_label: "Lossless RGBA",
                rgba: frame.rgba,
            })
        } else {
            let (rw, rh, rotated) =
                rotate_rgba(frame.width, frame.height, &frame.rgba, frame.rotation_deg);
            Some(SharedVideoFrame {
                width: rw,
                height: rh,
                codec_label: "Lossless RGBA",
                rgba: Arc::new(rotated),
            })
        }
    }
}

fn rotate_rgba(w: u32, h: u32, src: &[u8], deg: u16) -> (u32, u32, Vec<u8>) {
    let wu = w as usize;
    let hu = h as usize;
    let norm = deg % 360;
    if src.len() < wu * hu * 4 || norm == 0 {
        return (w, h, src.to_vec());
    }
    match norm {
        90 => {
            let mut out = vec![0u8; wu * hu * 4];
            for y in 0..hu {
                for x in 0..wu {
                    let s = (y * wu + x) * 4;
                    let dx = hu - 1 - y;
                    let dy = x;
                    let d = (dy * hu + dx) * 4;
                    out[d..d + 4].copy_from_slice(&src[s..s + 4]);
                }
            }
            (h, w, out)
        }
        180 => {
            let mut out = vec![0u8; wu * hu * 4];
            for y in 0..hu {
                for x in 0..wu {
                    let s = (y * wu + x) * 4;
                    let dx = wu - 1 - x;
                    let dy = hu - 1 - y;
                    let d = (dy * wu + dx) * 4;
                    out[d..d + 4].copy_from_slice(&src[s..s + 4]);
                }
            }
            (w, h, out)
        }
        270 => {
            let mut out = vec![0u8; wu * hu * 4];
            for y in 0..hu {
                for x in 0..wu {
                    let s = (y * wu + x) * 4;
                    let dx = y;
                    let dy = wu - 1 - x;
                    let d = (dy * hu + dx) * 4;
                    out[d..d + 4].copy_from_slice(&src[s..s + 4]);
                }
            }
            (h, w, out)
        }
        _ => (w, h, src.to_vec()),
    }
}

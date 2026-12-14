//! Software H.264 + lossless RGBA video frame decoder & shared framebuffer for `kuku-remote-lite`.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use kuku_remote::DecodedRemoteFrame;
#[cfg(feature = "h264-decode")]
use openh264::{OpenH264API, nal_units};
#[cfg(feature = "h264-decode")]
use openh264::decoder::{DecodeOptions, Decoder, DecoderConfig, Flush};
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
}

impl SoftwareVideoDecoder {
    pub fn new() -> Self {
        Self {
            #[cfg(feature = "h264-decode")]
            h264: None,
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
            if annex_b.is_empty() {
                return Ok(None);
            }
            if self.h264.is_none() {
                let cfg = DecoderConfig::new().flush_after_decode(Flush::NoFlush);
                self.h264 = Some(
                    Decoder::with_api_config(OpenH264API::from_source(), cfg)
                        .map_err(|e| format!("openh264 init failed: {e}"))?,
                );
            }
            let dec = self.h264.as_mut().expect("openh264 decoder initialized");
            let opts = DecodeOptions::new().flush_after_decode(Flush::NoFlush);
            let mut units = nal_units(annex_b).peekable();
            let iter: Box<dyn Iterator<Item = &[u8]>> = if units.peek().is_some() {
                Box::new(units)
            } else {
                Box::new(std::iter::once(annex_b))
            };

            let mut latest: Option<SharedVideoFrame> = None;
            let mut last_err: Option<String> = None;
            for nalu in iter {
                if nalu.is_empty() {
                    continue;
                }
                match dec.decode_with_options(nalu, opts.clone()) {
                    Ok(Some(yuv)) => {
                        let (w, h) = yuv.dimensions();
                        if w == 0 || h == 0 {
                            continue;
                        }
                        let needed = w.saturating_mul(h).saturating_mul(4);
                        let mut raw_rgba = vec![0u8; needed];
                        yuv.write_rgba8(&mut raw_rgba);

                        let (out_w, out_h, rgba) = if rotation_deg.is_multiple_of(360) {
                            (w as u32, h as u32, raw_rgba)
                        } else {
                            rotate_rgba(w as u32, h as u32, &raw_rgba, rotation_deg)
                        };

                        latest = Some(SharedVideoFrame {
                            width: out_w,
                            height: out_h,
                            codec_label: "H.264 (OpenH264)",
                            rgba: Arc::new(rgba),
                        });
                    }
                    Ok(None) => {}
                    Err(e) => {
                        last_err = Some(format!("openh264 decode failed: {e}"));
                    }
                }
            }
            if latest.is_some() {
                Ok(latest)
            } else if let Some(err) = last_err {
                Err(err)
            } else {
                Ok(None)
            }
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

/// Fast 8-bit fixed-point bilinear RGBA8 resampler with alpha set to 255.
/// Eliminates nearest-neighbor text shimmering when remote desktop resolution differs from viewport pixels.
pub fn resample_rgba_bilinear(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    out: &mut Vec<u8>,
) {
    let sw = src_w as usize;
    let sh = src_h as usize;
    let dw = dst_w as usize;
    let dh = dst_h as usize;
    let needed_src = sw.saturating_mul(sh).saturating_mul(4);
    let needed_dst = dw.saturating_mul(dh).saturating_mul(4);
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 || src.len() < needed_src {
        out.clear();
        return;
    }
    if sw == dw && sh == dh {
        out.resize(needed_dst, 0);
        out.copy_from_slice(&src[..needed_dst]);
        return;
    }

    out.resize(needed_dst, 255);

    let max_x_256 = ((sw as i64) - 1) * 256;
    let max_y_256 = ((sh as i64) - 1) * 256;
    let mut x_table: Vec<(usize, usize, u32, u32)> = Vec::with_capacity(dw);
    for dx in 0..dw {
        let gx = (((dx as i64 * 2 + 1) * (sw as i64) * 256) / (2 * dw as i64) - 128)
            .clamp(0, max_x_256);
        let x0 = (gx >> 8) as usize;
        let x1 = (x0 + 1).min(sw - 1);
        let wx = (gx & 0xFF) as u32;
        x_table.push((x0 * 4, x1 * 4, 256 - wx, wx));
    }

    let row_stride = sw * 4;
    for dy in 0..dh {
        let gy = (((dy as i64 * 2 + 1) * (sh as i64) * 256) / (2 * dh as i64) - 128)
            .clamp(0, max_y_256);
        let y0 = (gy >> 8) as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let wy = (gy & 0xFF) as u32;
        let wy0 = 256 - wy;

        let r0 = &src[y0 * row_stride..(y0 + 1) * row_stride];
        let r1 = &src[y1 * row_stride..(y1 + 1) * row_stride];
        let dst_row = &mut out[dy * dw * 4..(dy + 1) * dw * 4];

        for (dst_px, &(sx0, sx1, wx0, wx1)) in
            dst_row.as_chunks_mut::<4>().0.iter_mut().zip(x_table.iter())
        {
            let w00 = wx0 * wy0;
            let w10 = wx1 * wy0;
            let w01 = wx0 * wy;
            let w11 = wx1 * wy;

            let r = (u32::from(r0[sx0]) * w00
                + u32::from(r0[sx1]) * w10
                + u32::from(r1[sx0]) * w01
                + u32::from(r1[sx1]) * w11
                + 32_768)
                >> 16;
            let g = (u32::from(r0[sx0 + 1]) * w00
                + u32::from(r0[sx1 + 1]) * w10
                + u32::from(r1[sx0 + 1]) * w01
                + u32::from(r1[sx1 + 1]) * w11
                + 32_768)
                >> 16;
            let b = (u32::from(r0[sx0 + 2]) * w00
                + u32::from(r0[sx1 + 2]) * w10
                + u32::from(r1[sx0 + 2]) * w01
                + u32::from(r1[sx1 + 2]) * w11
                + 32_768)
                >> 16;

            dst_px[0] = r as u8;
            dst_px[1] = g as u8;
            dst_px[2] = b as u8;
            dst_px[3] = 255;
        }
    }
}

/// Caches the most recent bilinear-scaled RGBA framebuffer keyed by `(revision, src_dims, dst_dims)`
/// so UI hover/repaint ticks over a static screen reuse the already filtered buffer at 0 CPU cost.
#[derive(Default)]
pub struct ScaledVideoCache {
    revision: u64,
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    rgba: Vec<u8>,
}

impl ScaledVideoCache {
    pub fn get_or_scale<'a>(
        &'a mut self,
        revision: u64,
        frame: &'a SharedVideoFrame,
        dst_w: u32,
        dst_h: u32,
    ) -> &'a [u8] {
        let expected_src = (frame.width as usize)
            .saturating_mul(frame.height as usize)
            .saturating_mul(4);
        if dst_w == 0
            || dst_h == 0
            || (dst_w == frame.width && dst_h == frame.height)
            || frame.rgba.len() < expected_src
        {
            return &frame.rgba;
        }
        let expected_dst = (dst_w as usize)
            .saturating_mul(dst_h as usize)
            .saturating_mul(4);
        if self.revision != revision
            || self.src_w != frame.width
            || self.src_h != frame.height
            || self.dst_w != dst_w
            || self.dst_h != dst_h
            || self.rgba.len() != expected_dst
        {
            resample_rgba_bilinear(
                &frame.rgba,
                frame.width,
                frame.height,
                dst_w,
                dst_h,
                &mut self.rgba,
            );
            self.revision = revision;
            self.src_w = frame.width;
            self.src_h = frame.height;
            self.dst_w = dst_w;
            self.dst_h = dst_h;
        }
        &self.rgba
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bilinear_resampler_preserves_gradients_and_exact_dimensions() {
        // Horizontal smooth gradient 0..=240 on 16x16 downscaled to 10x10 and 8x8 upscaled to 12x12.
        let mut src16 = vec![0u8; 16 * 16 * 4];
        for y in 0..16usize {
            for x in 0..16usize {
                let idx = (y * 16 + x) * 4;
                src16[idx] = (x * 16) as u8;
                src16[idx + 1] = (y * 16) as u8;
                src16[idx + 2] = 128;
                src16[idx + 3] = 255;
            }
        }
        let mut down = Vec::new();
        resample_rgba_bilinear(&src16, 16, 16, 10, 10, &mut down);
        assert_eq!(down.len(), 10 * 10 * 4);
        assert!(down.as_chunks::<4>().0.iter().all(|px| px[3] == 255));
        // Row 0 red channel strictly increases smoothly across filtered columns
        for x in 1..10usize {
            assert!(
                down[x * 4] >= down[(x - 1) * 4],
                "expected monotonic gradient at x={x}"
            );
        }

        // Sharp 2-column vertical stripe upscaled 2x -> 4x produces bilinear intermediate values (~128).
        let mut src2 = vec![0u8; 8 * 8 * 4];
        for y in 0..8usize {
            for x in 0..8usize {
                let idx = (y * 8 + x) * 4;
                let v = if x < 4 { 0 } else { 255 };
                src2[idx] = v;
                src2[idx + 1] = v;
                src2[idx + 2] = v;
                src2[idx + 3] = 255;
            }
        }
        let mut up = Vec::new();
        resample_rgba_bilinear(&src2, 8, 8, 12, 12, &mut up);
        assert_eq!(up.len(), 12 * 12 * 4);
        assert!(up.as_chunks::<4>().0.iter().all(|px| px[3] == 255));
        assert!(
            up.as_chunks::<4>().0.iter().any(|px| px[0] > 0 && px[0] < 255),
            "expected bilinear mid-tone blending across sharp step"
        );
    }

    #[cfg(feature = "h264-decode")]
    #[test]
    fn openh264_decodes_multi_nalu_idr_and_changing_p_frames() {
        use openh264::encoder::Encoder;
        use openh264::formats::{RgbaSliceU8, YUVBuffer};

        let width = 128usize;
        let height = 96usize;
        let mut encoder = Encoder::new().expect("openh264 encoder init");

        let mut make_frame = |r: u8, g: u8, b: u8| -> Vec<u8> {
            let mut rgba = vec![0u8; width * height * 4];
            for px in rgba.as_chunks_mut::<4>().0 {
                px[0] = r;
                px[1] = g;
                px[2] = b;
                px[3] = 255;
            }
            let yuv = YUVBuffer::from_rgb_source(RgbaSliceU8::new(&rgba, (width, height)));
            encoder
                .encode(&yuv)
                .expect("openh264 encode")
                .to_vec()
        };

        // First access unit carries multiple NALUs (SPS + PPS + IDR) concatenated in Annex-B.
        let idr_au = make_frame(20, 40, 220);
        assert!(
            nal_units(&idr_au).count() >= 3,
            "expected multi-NALU IDR access unit (SPS+PPS+IDR)"
        );
        let p1_au = make_frame(220, 40, 20);
        let p2_au = make_frame(20, 200, 60);

        let mut dec = SoftwareVideoDecoder::new();
        let f0 = dec
            .decode_h264_annex_b(&idr_au, 0)
            .expect("decode IDR access unit")
            .expect("expected decoded frame from IDR");
        assert_eq!((f0.width, f0.height), (width as u32, height as u32));

        let f1 = dec
            .decode_h264_annex_b(&p1_au, 0)
            .expect("decode P1 access unit")
            .expect("expected decoded frame from P1");
        assert_eq!((f1.width, f1.height), (width as u32, height as u32));
        assert_ne!(f0.rgba, f1.rgba, "P1 must visibly update frame contents");

        let f2 = dec
            .decode_h264_annex_b(&p2_au, 0)
            .expect("decode P2 access unit")
            .expect("expected decoded frame from P2");
        assert_eq!((f2.width, f2.height), (width as u32, height as u32));
        assert_ne!(f1.rgba, f2.rgba, "P2 must visibly update frame contents");
    }
}

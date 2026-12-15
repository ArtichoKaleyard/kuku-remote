//! Software H.264 + lossless RGBA video frame decoder & shared framebuffer for `kuku-remote-lite`.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use kuku_remote::DecodedRemoteFrame;
#[cfg(feature = "h264-decode")]
use kuku_remote::h264_vt::{
    Yuv420PlaneView, parse_dual_yuv444_packet, reconstruct_yuv444_from_dual_nv12,
};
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
    pub last_frame_yuv444: bool,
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

#[cfg(feature = "h264-decode")]
#[derive(Default)]
struct I420Scratch {
    width: usize,
    height: usize,
    y_stride: usize,
    u_stride: usize,
    v_stride: usize,
    y: Vec<u8>,
    u: Vec<u8>,
    v: Vec<u8>,
}

#[cfg(feature = "h264-decode")]
impl I420Scratch {
    fn clear(&mut self) {
        self.width = 0;
        self.height = 0;
    }

    fn capture_from(&mut self, yuv: &impl YUVSource) {
        let (w, h) = yuv.dimensions();
        let (ys, us, vs) = yuv.strides();
        self.width = w;
        self.height = h;
        self.y_stride = ys;
        self.u_stride = us;
        self.v_stride = vs;
        self.y.clear();
        self.y.extend_from_slice(yuv.y());
        self.u.clear();
        self.u.extend_from_slice(yuv.u());
        self.v.clear();
        self.v.extend_from_slice(yuv.v());
    }

    fn as_view(&self) -> Yuv420PlaneView<'_> {
        Yuv420PlaneView::from_i420(
            &self.y,
            self.y_stride,
            &self.u,
            self.u_stride,
            &self.v,
            self.v_stride,
        )
    }
}

#[cfg(feature = "h264-decode")]
fn ensure_openh264_decoder(slot: &mut Option<Decoder>) -> Result<&mut Decoder, String> {
    if slot.is_none() {
        let cfg = DecoderConfig::new().flush_after_decode(Flush::NoFlush);
        *slot = Some(
            Decoder::with_api_config(OpenH264API::from_source(), cfg)
                .map_err(|e| format!("openh264 init failed: {e}"))?,
        );
    }
    Ok(slot.as_mut().expect("openh264 decoder initialized"))
}

/// Stateful software decoder supporting H.264 Annex-B (`openh264`), dual-stream YUV 4:4:4 H.264,
/// and raw/zlib RGBA frames.
pub struct SoftwareVideoDecoder {
    #[cfg(feature = "h264-decode")]
    h264: Option<Decoder>,
    #[cfg(feature = "h264-decode")]
    aux_h264: Option<Decoder>,
    #[cfg(feature = "h264-decode")]
    aux_scratch: I420Scratch,
}

impl SoftwareVideoDecoder {
    pub fn new() -> Self {
        Self {
            #[cfg(feature = "h264-decode")]
            h264: None,
            #[cfg(feature = "h264-decode")]
            aux_h264: None,
            #[cfg(feature = "h264-decode")]
            aux_scratch: I420Scratch::default(),
        }
    }

    /// Resets stateful H.264 decoder instances on stream epoch change.
    pub fn reset(&mut self) {
        #[cfg(feature = "h264-decode")]
        {
            self.h264 = None;
            self.aux_h264 = None;
            self.aux_scratch.clear();
        }
    }

    /// Decodes an H.264 Annex-B access unit into a contiguous `SharedVideoFrame`.
    pub fn decode_h264_annex_b(
        &mut self,
        annex_b: &[u8],
        rotation_deg: u16,
    ) -> Result<Option<SharedVideoFrame>, String> {
        self.decode_h264_packet(annex_b, rotation_deg, false)
    }

    /// Decodes a `VideoFrameCodec::H264Yuv444Dual` wire payload (`[main_len: u32 LE][main][aux]`)
    /// using paired OpenH264 decoders, falling back gracefully to Main 4:2:0 if Aux has no IDR yet.
    pub fn decode_h264_yuv444_dual(
        &mut self,
        dual_pkt: &[u8],
        rotation_deg: u16,
    ) -> Result<Option<SharedVideoFrame>, String> {
        self.decode_h264_packet(dual_pkt, rotation_deg, true)
    }

    fn decode_h264_packet(
        &mut self,
        payload: &[u8],
        rotation_deg: u16,
        is_yuv444_dual: bool,
    ) -> Result<Option<SharedVideoFrame>, String> {
        #[cfg(feature = "h264-decode")]
        {
            if payload.is_empty() {
                return Ok(None);
            }
            let (main_bytes, aux_bytes_opt) = if is_yuv444_dual {
                let (m, a) = parse_dual_yuv444_packet(payload)
                    .ok_or_else(|| "invalid dual YUV 4:4:4 H.264 packet".to_owned())?;
                (m, Some(a))
            } else {
                (payload, None)
            };

            let opts = DecodeOptions::new().flush_after_decode(Flush::NoFlush);
            let mut aux_ready = false;
            if let Some(aux_bytes) = aux_bytes_opt
                && !aux_bytes.is_empty()
                && let Ok(aux_dec) = ensure_openh264_decoder(&mut self.aux_h264)
            {
                let mut aux_units = nal_units(aux_bytes).peekable();
                let aux_iter: Box<dyn Iterator<Item = &[u8]>> = if aux_units.peek().is_some() {
                    Box::new(aux_units)
                } else {
                    Box::new(std::iter::once(aux_bytes))
                };
                let mut aux_had_err = false;
                for nalu in aux_iter {
                    if nalu.is_empty() {
                        continue;
                    }
                    match aux_dec.decode_with_options(nalu, opts.clone()) {
                        Ok(Some(yuv)) => {
                            let (aw, ah) = yuv.dimensions();
                            if aw > 0 && ah > 0 {
                                self.aux_scratch.capture_from(&yuv);
                                aux_ready = true;
                            }
                        }
                        Ok(None) => {}
                        Err(_) => {
                            aux_had_err = true;
                        }
                    }
                }
                if !aux_ready && aux_had_err {
                    self.aux_h264 = None;
                    self.aux_scratch.clear();
                }
            }

            let dec = ensure_openh264_decoder(&mut self.h264)?;
            let mut units = nal_units(main_bytes).peekable();
            let iter: Box<dyn Iterator<Item = &[u8]>> = if units.peek().is_some() {
                Box::new(units)
            } else {
                Box::new(std::iter::once(main_bytes))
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
                        let mut reconstructed_444 = false;
                        if aux_ready
                            && self.aux_scratch.width == w
                            && self.aux_scratch.height == h
                            && w >= 2
                            && h >= 2
                            && w.is_multiple_of(2)
                            && h.is_multiple_of(2)
                        {
                            let (mys, mus, mvs) = yuv.strides();
                            let main_view = Yuv420PlaneView::from_i420(
                                yuv.y(),
                                mys,
                                yuv.u(),
                                mus,
                                yuv.v(),
                                mvs,
                            );
                            let aux_view = self.aux_scratch.as_view();
                            if reconstruct_yuv444_from_dual_nv12(
                                w as u32,
                                h as u32,
                                main_view,
                                aux_view,
                                &mut raw_rgba,
                            )
                            .is_ok()
                            {
                                reconstructed_444 = true;
                            }
                        }
                        if !reconstructed_444 {
                            yuv.write_rgba8(&mut raw_rgba);
                        }

                        let (out_w, out_h, rgba) = if rotation_deg.is_multiple_of(360) {
                            (w as u32, h as u32, raw_rgba)
                        } else {
                            rotate_rgba(w as u32, h as u32, &raw_rgba, rotation_deg)
                        };

                        latest = Some(SharedVideoFrame {
                            width: out_w,
                            height: out_h,
                            codec_label: if reconstructed_444 {
                                "H.264 4:4:4 (OpenH264)"
                            } else {
                                "H.264 (OpenH264)"
                            },
                            last_frame_yuv444: reconstructed_444,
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
            let _ = (payload, rotation_deg, is_yuv444_dual);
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
                last_frame_yuv444: false,
                rgba: frame.rgba,
            })
        } else {
            let (rw, rh, rotated) =
                rotate_rgba(frame.width, frame.height, &frame.rgba, frame.rotation_deg);
            Some(SharedVideoFrame {
                width: rw,
                height: rh,
                codec_label: "Lossless RGBA",
                last_frame_yuv444: false,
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
        assert!(!f2.last_frame_yuv444);
        assert_ne!(f1.rgba, f2.rgba, "P2 must visibly update frame contents");
    }

    #[cfg(feature = "h264-decode")]
    #[test]
    fn dual_yuv444_packet_parsing_reconstruction_and_aux_fallback() {
        use kuku_remote::h264_vt::rgba_to_dual_nv12;
        use openh264::encoder::{Encoder, EncoderConfig};
        use openh264::formats::YUVSlices;

        let width = 128usize;
        let height = 96usize;
        let mut rgba = vec![0u8; width * height * 4];
        // 1px-wide alternating bright red / bright cyan stripes: a strict 4:4:4 chroma test.
        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) * 4;
                if x % 2 == 0 {
                    rgba[idx] = 240;
                    rgba[idx + 1] = 20;
                    rgba[idx + 2] = 20;
                } else {
                    rgba[idx] = 20;
                    rgba[idx + 1] = 240;
                    rgba[idx + 2] = 240;
                }
                rgba[idx + 3] = 255;
            }
        }

        let mut main_nv12 = Vec::new();
        let mut aux_nv12 = Vec::new();
        let (ew, eh) = rgba_to_dual_nv12(
            &rgba,
            width as u32,
            height as u32,
            0,
            &mut main_nv12,
            &mut aux_nv12,
        )
        .expect("rgba_to_dual_nv12");
        assert_eq!((ew, eh), (width as u32, height as u32));

        let nv12_to_i420 = |nv12: &[u8]| -> (Vec<u8>, Vec<u8>, Vec<u8>) {
            let y_len = width * height;
            let y = nv12[..y_len].to_vec();
            let uv = &nv12[y_len..];
            let mut u = Vec::with_capacity(y_len / 4);
            let mut v = Vec::with_capacity(y_len / 4);
            for pair in uv.as_chunks::<2>().0 {
                u.push(pair[0]);
                v.push(pair[1]);
            }
            (y, u, v)
        };

        let (my, mu, mv) = nv12_to_i420(&main_nv12);
        let (ay, au, av) = nv12_to_i420(&aux_nv12);

        let mut enc_main =
            Encoder::with_api_config(OpenH264API::from_source(), EncoderConfig::new())
                .expect("main encoder");
        let mut enc_aux =
            Encoder::with_api_config(OpenH264API::from_source(), EncoderConfig::new())
                .expect("aux encoder");

        let main_au = enc_main
            .encode(&YUVSlices::new(
                (&my, &mu, &mv),
                (width, height),
                (width, width / 2, width / 2),
            ))
            .expect("encode main")
            .to_vec();
        let aux_au = enc_aux
            .encode(&YUVSlices::new(
                (&ay, &au, &av),
                (width, height),
                (width, width / 2, width / 2),
            ))
            .expect("encode aux")
            .to_vec();

        // Pack wire payload `[main_len: u32 LE][main_annex_b][aux_annex_b]`
        let mut dual_pkt = Vec::with_capacity(4 + main_au.len() + aux_au.len());
        dual_pkt.extend_from_slice(&(main_au.len() as u32).to_le_bytes());
        dual_pkt.extend_from_slice(&main_au);
        dual_pkt.extend_from_slice(&aux_au);

        let (parsed_main, parsed_aux) =
            parse_dual_yuv444_packet(&dual_pkt).expect("parse dual packet");
        assert_eq!(parsed_main, main_au.as_slice());
        assert_eq!(parsed_aux, aux_au.as_slice());

        // 1) Fallback when Aux has not produced an IDR yet (non-IDR/unparseable aux slice).
        let mut fallback_pkt = Vec::with_capacity(4 + main_au.len() + 8);
        fallback_pkt.extend_from_slice(&(main_au.len() as u32).to_le_bytes());
        fallback_pkt.extend_from_slice(&main_au);
        fallback_pkt.extend_from_slice(&[0x00, 0x00, 0x00, 0x01, 0x01, 0x9A]);

        let mut dec = SoftwareVideoDecoder::new();
        let fallback_frame = dec
            .decode_h264_yuv444_dual(&fallback_pkt, 0)
            .expect("fallback decode succeeds without panic")
            .expect("expected main 4:2:0 fallback frame");
        assert!(!fallback_frame.last_frame_yuv444);
        assert_eq!(fallback_frame.codec_label, "H.264 (OpenH264)");
        assert_eq!(
            (fallback_frame.width, fallback_frame.height),
            (width as u32, height as u32)
        );

        // 2) Full dual-stream YUV 4:4:4 reconstruction on synchronized Main + Aux IDRs.
        dec.reset();
        let frame_444 = dec
            .decode_h264_yuv444_dual(&dual_pkt, 0)
            .expect("dual 4:4:4 decode")
            .expect("expected reconstructed 4:4:4 frame");
        assert!(frame_444.last_frame_yuv444);
        assert_eq!(frame_444.codec_label, "H.264 4:4:4 (OpenH264)");
        assert_eq!(
            (frame_444.width, frame_444.height),
            (width as u32, height as u32)
        );

        let px_even = (10 * width + 10) * 4;
        let px_odd = (10 * width + 11) * 4;
        assert!(
            frame_444.rgba[px_even] > 160 && frame_444.rgba[px_even + 2] < 95,
            "even column must retain red chroma: {:?}",
            &frame_444.rgba[px_even..px_even + 4]
        );
        assert!(
            frame_444.rgba[px_odd] < 95 && frame_444.rgba[px_odd + 2] > 160,
            "odd column must retain cyan chroma: {:?}",
            &frame_444.rgba[px_odd..px_odd + 4]
        );

        // 3) Malformed packet (truncated / zero aux) returns Err cleanly.
        assert!(dec.decode_h264_yuv444_dual(&[1, 0, 0, 0], 0).is_err());
    }
}

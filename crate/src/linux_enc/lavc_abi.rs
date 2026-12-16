//! Pure-Rust, zero-header-dependency `#[repr(C)]` ABI definitions for in-process
//! `dlopen("libavcodec.so.*")` + `dlopen("libavutil.so.*")` (`M2`, FFmpeg 4.x–8.x).
//!
//! Avoids hardcoding fragile `AVCodecContext` struct offsets across FFmpeg major versions by
//! configuring all codec/session parameters exclusively through `av_opt_set*` reflection,
//! and dispatches minimal `AVFrame` / `AVPacket` field offsets strictly by `avutil_version()`.

#![allow(dead_code)]

use std::ffi::{CStr, c_char, c_int, c_uint, c_void};

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct LavcSonamePair {
    pub avcodec_soname: &'static CStr,
    pub avutil_soname: &'static CStr,
    pub avcodec_major: u32,
    pub avutil_major: u32,
}

/// Strictly paired `(libavcodec, libavutil)` SONAMEs ordered newest-to-oldest (FFmpeg 8.x -> 4.x).
/// Mixing major versions across pairs is forbidden.
pub(crate) const LAVC_SONAME_PAIRS: [LavcSonamePair; 5] = [
    LavcSonamePair {
        avcodec_soname: c"libavcodec.so.62",
        avutil_soname: c"libavutil.so.60",
        avcodec_major: 62,
        avutil_major: 60,
    },
    LavcSonamePair {
        avcodec_soname: c"libavcodec.so.61",
        avutil_soname: c"libavutil.so.59",
        avcodec_major: 61,
        avutil_major: 59,
    },
    LavcSonamePair {
        avcodec_soname: c"libavcodec.so.60",
        avutil_soname: c"libavutil.so.58",
        avcodec_major: 60,
        avutil_major: 58,
    },
    LavcSonamePair {
        avcodec_soname: c"libavcodec.so.59",
        avutil_soname: c"libavutil.so.57",
        avcodec_major: 59,
        avutil_major: 57,
    },
    LavcSonamePair {
        avcodec_soname: c"libavcodec.so.58",
        avutil_soname: c"libavutil.so.56",
        avcodec_major: 58,
        avutil_major: 56,
    },
];

pub(crate) const AV_PIX_FMT_NV12: c_int = 23;
pub(crate) const AV_PICTURE_TYPE_NONE: c_int = 0;
pub(crate) const AV_PICTURE_TYPE_I: c_int = 1;
pub(crate) const AV_PKT_FLAG_KEY: c_int = 0x1;
pub(crate) const AV_OPT_SEARCH_CHILDREN: c_int = 0x1;

/// `-MKTAG('E','O','F',' ')` across all FFmpeg versions (`-541478725`).
pub(crate) const AVERROR_EOF: c_int = -((b'E' as c_int)
    | ((b'O' as c_int) << 8)
    | ((b'F' as c_int) << 16)
    | ((b' ' as c_int) << 24));

/// OS-portable `AVERROR(EAGAIN)` (`-11` on Linux, `-35` on macOS).
#[inline]
pub(crate) fn averror_eagain() -> c_int {
    -libc::EAGAIN
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AvRational {
    pub num: c_int,
    pub den: c_int,
}

/// Verified LP64 byte offsets for `AVFrame` across `libavutil` major versions `56..=60` (FFmpeg 4–8).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct LavcFrameLayout {
    pub avutil_major: u32,
    pub data_offset: usize,
    pub linesize_offset: usize,
    pub width_offset: usize,
    pub height_offset: usize,
    pub format_offset: usize,
    pub pict_type_offset: usize,
    pub pts_offset: usize,
}

impl LavcFrameLayout {
    /// Returns the verified `AVFrame` offset layout for `libavutil` major version `56..=60`.
    pub(crate) const fn for_avutil_major(major: u32) -> Option<Self> {
        let pict_type_offset = match major {
            // FFmpeg 4.x - 7.x retain `int key_frame;` at offset 120 before `enum AVPictureType pict_type;`.
            56..=59 => 124,
            // FFmpeg 8.0 (avutil 60) removed `key_frame`, moving `pict_type` to offset 120.
            60 => 120,
            _ => return None,
        };
        Some(Self {
            avutil_major: major,
            data_offset: 0,
            linesize_offset: 64,
            width_offset: 104,
            height_offset: 108,
            format_offset: 116,
            pict_type_offset,
            pts_offset: 136,
        })
    }

    /// Reads `frame->data[plane]` (`0..8`).
    ///
    /// # Safety
    /// `frame` must be a valid non-null `AVFrame*` matching `self.avutil_major`.
    pub(crate) unsafe fn data_ptr(self, frame: *mut c_void, plane: usize) -> *mut u8 {
        debug_assert!(plane < 8);
        // SAFETY: `data_offset` points to `uint8_t *data[8]` inside `AVFrame`.
        unsafe {
            let base = frame.cast::<u8>().add(self.data_offset).cast::<*mut u8>();
            base.add(plane).read()
        }
    }

    /// Reads `frame->linesize[plane]` (`0..8`).
    ///
    /// # Safety
    /// `frame` must be a valid non-null `AVFrame*` matching `self.avutil_major`.
    pub(crate) unsafe fn linesize(self, frame: *mut c_void, plane: usize) -> c_int {
        debug_assert!(plane < 8);
        // SAFETY: `linesize_offset` points to `int linesize[8]` inside `AVFrame`.
        unsafe {
            let base = frame.cast::<u8>().add(self.linesize_offset).cast::<c_int>();
            base.add(plane).read()
        }
    }

    /// Writes `width`, `height`, and `format` into `AVFrame`.
    ///
    /// # Safety
    /// `frame` must be a valid non-null `AVFrame*` matching `self.avutil_major`.
    pub(crate) unsafe fn set_dims_and_fmt(
        self,
        frame: *mut c_void,
        width: c_int,
        height: c_int,
        format: c_int,
    ) {
        // SAFETY: Verified offsets for `width`, `height`, and `format`.
        unsafe {
            frame
                .cast::<u8>()
                .add(self.width_offset)
                .cast::<c_int>()
                .write(width);
            frame
                .cast::<u8>()
                .add(self.height_offset)
                .cast::<c_int>()
                .write(height);
            frame
                .cast::<u8>()
                .add(self.format_offset)
                .cast::<c_int>()
                .write(format);
        }
    }

    /// Writes `frame->pict_type`.
    ///
    /// # Safety
    /// `frame` must be a valid non-null `AVFrame*` matching `self.avutil_major`.
    pub(crate) unsafe fn set_pict_type(self, frame: *mut c_void, pict_type: c_int) {
        // SAFETY: Verified offset for `pict_type`.
        unsafe {
            frame
                .cast::<u8>()
                .add(self.pict_type_offset)
                .cast::<c_int>()
                .write(pict_type);
        }
    }

    /// Writes `frame->pts`.
    ///
    /// # Safety
    /// `frame` must be a valid non-null `AVFrame*` matching `self.avutil_major`.
    pub(crate) unsafe fn set_pts(self, frame: *mut c_void, pts: i64) {
        // SAFETY: Verified offset for `int64_t pts`.
        unsafe {
            frame
                .cast::<u8>()
                .add(self.pts_offset)
                .cast::<i64>()
                .write(pts);
        }
    }
}

/// Verified LP64 offsets for `AVPacket` (`buf`, `pts`, `dts`, `data`, `size`, `stream_index`, `flags`)
/// identical across `libavcodec` `58..=62`.
pub(crate) struct LavcPacketView;

impl LavcPacketView {
    const DATA_OFFSET: usize = 24;
    const SIZE_OFFSET: usize = 32;
    const FLAGS_OFFSET: usize = 40;

    /// Reads `(data_slice, flags)` from a populated `AVPacket*`.
    ///
    /// # Safety
    /// `pkt` must be a valid non-null `AVPacket*` populated by `avcodec_receive_packet`.
    pub(crate) unsafe fn read_slice_and_flags<'a>(pkt: *mut c_void) -> Option<(&'a [u8], c_int)> {
        // SAFETY: LP64 `AVPacket` head fields (`buf @ 0`, `pts @ 8`, `dts @ 16`, `data @ 24`, `size @ 32`, `stream_index @ 36`, `flags @ 40`).
        unsafe {
            let base = pkt.cast::<u8>();
            let data_ptr = base.add(Self::DATA_OFFSET).cast::<*const u8>().read();
            let size = base.add(Self::SIZE_OFFSET).cast::<c_int>().read();
            let flags = base.add(Self::FLAGS_OFFSET).cast::<c_int>().read();
            if data_ptr.is_null() || size <= 0 {
                return None;
            }
            Some((std::slice::from_raw_parts(data_ptr, size as usize), flags))
        }
    }
}

pub(crate) type FnAvcodecVersion = unsafe extern "C" fn() -> c_uint;
pub(crate) type FnAvutilVersion = unsafe extern "C" fn() -> c_uint;
pub(crate) type FnAvcodecFindEncoderByName = unsafe extern "C" fn(*const c_char) -> *const c_void;
pub(crate) type FnAvcodecAllocContext3 = unsafe extern "C" fn(*const c_void) -> *mut c_void;
pub(crate) type FnAvcodecFreeContext = unsafe extern "C" fn(*mut *mut c_void);
pub(crate) type FnAvcodecOpen2 =
    unsafe extern "C" fn(*mut c_void, *const c_void, *mut *mut c_void) -> c_int;
pub(crate) type FnAvcodecSendFrame = unsafe extern "C" fn(*mut c_void, *const c_void) -> c_int;
pub(crate) type FnAvcodecReceivePacket = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;

pub(crate) type FnAvPacketAlloc = unsafe extern "C" fn() -> *mut c_void;
pub(crate) type FnAvPacketFree = unsafe extern "C" fn(*mut *mut c_void);
pub(crate) type FnAvPacketUnref = unsafe extern "C" fn(*mut c_void);

pub(crate) type FnAvFrameAlloc = unsafe extern "C" fn() -> *mut c_void;
pub(crate) type FnAvFrameFree = unsafe extern "C" fn(*mut *mut c_void);
pub(crate) type FnAvFrameGetBuffer = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
pub(crate) type FnAvFrameMakeWritable = unsafe extern "C" fn(*mut c_void) -> c_int;

pub(crate) type FnAvOptSet =
    unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char, c_int) -> c_int;
pub(crate) type FnAvOptSetInt =
    unsafe extern "C" fn(*mut c_void, *const c_char, i64, c_int) -> c_int;
pub(crate) type FnAvOptSetQ =
    unsafe extern "C" fn(*mut c_void, *const c_char, AvRational, c_int) -> c_int;
pub(crate) type FnAvOptSetImageSize =
    unsafe extern "C" fn(*mut c_void, *const c_char, c_int, c_int, c_int) -> c_int;
pub(crate) type FnAvOptSetPixelFmt =
    unsafe extern "C" fn(*mut c_void, *const c_char, c_int, c_int) -> c_int;

#[cfg(target_pointer_width = "64")]
const _: () = {
    use core::mem::{align_of, size_of};
    assert!(size_of::<AvRational>() == 8 && align_of::<AvRational>() == 4);
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lavc_soname_pairs_and_frame_layouts_cover_ffmpeg_4_to_8() {
        assert_eq!(LAVC_SONAME_PAIRS.len(), 5);
        assert_eq!(LAVC_SONAME_PAIRS[0].avcodec_major, 62);
        assert_eq!(LAVC_SONAME_PAIRS[0].avutil_major, 60);
        assert_eq!(LAVC_SONAME_PAIRS[4].avcodec_major, 58);
        assert_eq!(LAVC_SONAME_PAIRS[4].avutil_major, 56);

        assert!(LavcFrameLayout::for_avutil_major(55).is_none());
        assert!(LavcFrameLayout::for_avutil_major(61).is_none());
        for major in 56..=59 {
            let layout = LavcFrameLayout::for_avutil_major(major).unwrap();
            assert_eq!(layout.pict_type_offset, 124);
            assert_eq!(layout.pts_offset, 136);
        }
        let f8 = LavcFrameLayout::for_avutil_major(60).unwrap();
        assert_eq!(f8.pict_type_offset, 120);
        assert_eq!(f8.pts_offset, 136);
        assert_eq!(AVERROR_EOF, -541_478_725);
    }
}

//! Pure Linux kernel DRM/KMS & DMA-BUF ioctl UAPI definitions (`<drm/drm.h>`, `<drm/drm_mode.h>`,
//! `<linux/dma-buf.h>`) with zero `libdrm-dev` / `bindgen` compile-time dependencies.
//!
//! Includes RAII `GemHandleGuard` to guarantee every GEM handle returned by `GETFB2`/`GETFB`
//! is closed via `DRM_IOCTL_GEM_CLOSE` before leaving scope, preventing kernel VRAM/GEM leaks.

#[cfg(target_os = "linux")]
use std::ffi::{c_int, c_void};
use std::mem::size_of;

/// Retries `libc::ioctl` on `EINTR` / `EAGAIN` (portable across glibc & musl).
#[cfg(target_os = "linux")]
pub fn drm_ioctl_retry(fd: c_int, req: u32, arg: *mut c_void) -> c_int {
    loop {
        let rc = unsafe { libc::ioctl(fd, req as libc::Ioctl, arg) };
        if rc >= 0 {
            return rc;
        }
        let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
        if err != libc::EINTR && err != libc::EAGAIN {
            return rc;
        }
    }
}

const IOC_WRITE: u32 = 1;
const IOC_READ: u32 = 2;

pub const fn linux_ioc(dir: u32, ty: u8, nr: u8, size: usize) -> u32 {
    (dir << 30) | ((size as u32) << 16) | ((ty as u32) << 8) | (nr as u32)
}

pub const fn linux_iow<T>(ty: u8, nr: u8) -> u32 {
    linux_ioc(IOC_WRITE, ty, nr, size_of::<T>())
}

pub const fn linux_iowr<T>(ty: u8, nr: u8) -> u32 {
    linux_ioc(IOC_READ | IOC_WRITE, ty, nr, size_of::<T>())
}

pub const fn drm_fourcc(a: u8, b: u8, c: u8, d: u8) -> u32 {
    (a as u32) | ((b as u32) << 8) | ((c as u32) << 16) | ((d as u32) << 24)
}

pub const DRM_FORMAT_XRGB8888: u32 = drm_fourcc(b'X', b'R', b'2', b'4');
pub const DRM_FORMAT_ARGB8888: u32 = drm_fourcc(b'A', b'R', b'2', b'4');
pub const DRM_FORMAT_XBGR8888: u32 = drm_fourcc(b'X', b'B', b'2', b'4');
pub const DRM_FORMAT_ABGR8888: u32 = drm_fourcc(b'A', b'B', b'2', b'4');
pub const DRM_FORMAT_XRGB2101010: u32 = drm_fourcc(b'X', b'R', b'3', b'0');
pub const DRM_FORMAT_ARGB2101010: u32 = drm_fourcc(b'A', b'R', b'3', b'0');
pub const DRM_FORMAT_XBGR2101010: u32 = drm_fourcc(b'X', b'B', b'3', b'0');
pub const DRM_FORMAT_ABGR2101010: u32 = drm_fourcc(b'A', b'B', b'3', b'0');

#[cfg(target_os = "linux")]
pub const DRM_FORMAT_MOD_LINEAR: u64 = 0;
#[cfg(target_os = "linux")]
pub const DRM_FORMAT_MOD_INVALID: u64 = 0x00ff_ffff_ffff_ffff;

#[cfg(target_os = "linux")]
pub const DRM_CLIENT_CAP_UNIVERSAL_PLANES: u64 = 2;
#[cfg(target_os = "linux")]
pub const DRM_CLIENT_CAP_ATOMIC: u64 = 3;

#[cfg(target_os = "linux")]
pub const DRM_CLOEXEC: u32 = libc::O_CLOEXEC as u32;
#[cfg(target_os = "linux")]
pub const DRM_RDONLY: u32 = 0;

#[cfg(target_os = "linux")]
pub const DRM_MODE_OBJECT_PLANE: u32 = 0xeeee_eeee;
#[cfg(target_os = "linux")]
pub const DRM_MODE_CONNECTED: u32 = 1;

#[cfg(target_os = "linux")]
pub const DRM_PLANE_TYPE_PRIMARY: u64 = 1;
#[cfg(target_os = "linux")]
pub const DRM_PLANE_TYPE_CURSOR: u64 = 2;

#[cfg(target_os = "linux")]
pub const DMA_BUF_SYNC_READ: u64 = 1 << 0;
#[cfg(target_os = "linux")]
pub const DMA_BUF_SYNC_START: u64 = 0 << 2;
#[cfg(target_os = "linux")]
pub const DMA_BUF_SYNC_END: u64 = 1 << 2;

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmSetClientCap {
    pub capability: u64,
    pub value: u64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmGemClose {
    pub handle: u32,
    pub pad: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmPrimeHandle {
    pub handle: u32,
    pub flags: u32,
    pub fd: i32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeModeInfo {
    pub clock: u32,
    pub hdisplay: u16,
    pub hsync_start: u16,
    pub hsync_end: u16,
    pub htotal: u16,
    pub hskew: u16,
    pub vdisplay: u16,
    pub vsync_start: u16,
    pub vsync_end: u16,
    pub vtotal: u16,
    pub vscan: u16,
    pub vrefresh: u32,
    pub flags: u32,
    pub type_bits: u32,
    pub name: [u8; 32],
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeCardRes {
    pub fb_id_ptr: u64,
    pub crtc_id_ptr: u64,
    pub connector_id_ptr: u64,
    pub encoder_id_ptr: u64,
    pub count_fbs: u32,
    pub count_crtcs: u32,
    pub count_connectors: u32,
    pub count_encoders: u32,
    pub min_width: u32,
    pub max_width: u32,
    pub min_height: u32,
    pub max_height: u32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeCrtc {
    pub set_connectors_ptr: u64,
    pub count_connectors: u32,
    pub crtc_id: u32,
    pub fb_id: u32,
    pub x: u32,
    pub y: u32,
    pub gamma_size: u32,
    pub mode_valid: u32,
    pub mode: DrmModeModeInfo,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeGetEncoder {
    pub encoder_id: u32,
    pub encoder_type: u32,
    pub crtc_id: u32,
    pub possible_crtcs: u32,
    pub possible_clones: u32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeGetConnector {
    pub encoders_ptr: u64,
    pub modes_ptr: u64,
    pub props_ptr: u64,
    pub prop_values_ptr: u64,
    pub count_modes: u32,
    pub count_props: u32,
    pub count_encoders: u32,
    pub encoder_id: u32,
    pub connector_id: u32,
    pub connector_type: u32,
    pub connector_type_id: u32,
    pub connection: u32,
    pub mm_width: u32,
    pub mm_height: u32,
    pub subpixel: u32,
    pub pad: u32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeGetPlaneRes {
    pub plane_id_ptr: u64,
    pub count_planes: u32,
    pub pad: u32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeGetPlane {
    pub plane_id: u32,
    pub crtc_id: u32,
    pub fb_id: u32,
    pub possible_crtcs: u32,
    pub gamma_size: u32,
    pub count_format_types: u32,
    pub format_type_ptr: u64,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeObjGetProperties {
    pub props_ptr: u64,
    pub prop_values_ptr: u64,
    pub count_props: u32,
    pub obj_id: u32,
    pub obj_type: u32,
    pub pad: u32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeGetProperty {
    pub values_ptr: u64,
    pub enum_blob_ptr: u64,
    pub prop_id: u32,
    pub flags: u32,
    pub name: [u8; 32],
    pub count_values: u32,
    pub count_enum_blobs: u32,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeFbCmd {
    pub fb_id: u32,
    pub width: u32,
    pub height: u32,
    pub pitch: u32,
    pub bpp: u32,
    pub depth: u32,
    pub handle: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DrmModeFbCmd2 {
    pub fb_id: u32,
    pub width: u32,
    pub height: u32,
    pub pixel_format: u32,
    pub flags: u32,
    pub handles: [u32; 4],
    pub pitches: [u32; 4],
    pub offsets: [u32; 4],
    pub modifier: [u64; 4],
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DmaBufSync {
    pub flags: u64,
}

pub const DRM_IOCTL_GEM_CLOSE: u32 = linux_iow::<DrmGemClose>(b'd', 0x09);
pub const DRM_IOCTL_SET_CLIENT_CAP: u32 = linux_iow::<DrmSetClientCap>(b'd', 0x0d);
pub const DRM_IOCTL_DROP_MASTER: u32 = linux_ioc(0, b'd', 0x1f, 0);
pub const DRM_IOCTL_PRIME_HANDLE_TO_FD: u32 = linux_iowr::<DrmPrimeHandle>(b'd', 0x2d);

#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETRESOURCES: u32 = linux_iowr::<DrmModeCardRes>(b'd', 0xA0);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETCRTC: u32 = linux_iowr::<DrmModeCrtc>(b'd', 0xA1);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETENCODER: u32 = linux_iowr::<DrmModeGetEncoder>(b'd', 0xA6);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETCONNECTOR: u32 = linux_iowr::<DrmModeGetConnector>(b'd', 0xA7);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETPROPERTY: u32 = linux_iowr::<DrmModeGetProperty>(b'd', 0xAA);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETFB: u32 = linux_iowr::<DrmModeFbCmd>(b'd', 0xAD);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETPLANERESOURCES: u32 = linux_iowr::<DrmModeGetPlaneRes>(b'd', 0xB5);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_GETPLANE: u32 = linux_iowr::<DrmModeGetPlane>(b'd', 0xB6);
#[cfg(target_os = "linux")]
pub const DRM_IOCTL_MODE_OBJ_GETPROPERTIES: u32 =
    linux_iowr::<DrmModeObjGetProperties>(b'd', 0xB9);
pub const DRM_IOCTL_MODE_GETFB2: u32 = linux_iowr::<DrmModeFbCmd2>(b'd', 0xCE);

pub const DMA_BUF_IOCTL_SYNC: u32 = linux_iow::<DmaBufSync>(b'b', 0x00);

/// Maps DRM `connector_type` IDs to standard Linux KMS connector prefixes.
pub fn drm_connector_type_prefix(connector_type: u32) -> &'static str {
    match connector_type {
        1 => "VGA",
        2 => "DVI-I",
        3 => "DVI-D",
        4 => "DVI-A",
        5 => "Composite",
        6 => "SVIDEO",
        7 => "LVDS",
        10 => "DP",
        11 => "HDMI-A",
        12 => "HDMI-B",
        13 => "TV",
        14 => "eDP",
        15 => "Virtual",
        16 => "DSI",
        17 => "DPI",
        18 => "Writeback",
        19 => "SPI",
        20 => "USB",
        _ => "DRM",
    }
}

/// RAII guard that closes deduplicated non-zero kernel GEM handles on `Drop`.
#[cfg(target_os = "linux")]
pub struct GemHandleGuard {
    pub card_fd: c_int,
    pub handles: [u32; 4],
}

#[cfg(target_os = "linux")]
impl Drop for GemHandleGuard {
    fn drop(&mut self) {
        let mut closed = [0u32; 4];
        let mut n = 0usize;
        for &h in &self.handles {
            if h == 0 || closed[..n].contains(&h) {
                continue;
            }
            closed[n] = h;
            n += 1;
            let mut req = DrmGemClose { handle: h, pad: 0 };
            let _ = drm_ioctl_retry(
                self.card_fd,
                DRM_IOCTL_GEM_CLOSE,
                (&raw mut req).cast::<c_void>(),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drm_and_dmabuf_ioctl_numbers_match_linux_uapi() {
        assert_eq!(DRM_IOCTL_GEM_CLOSE, 0x4008_6409);
        assert_eq!(DRM_IOCTL_SET_CLIENT_CAP, 0x4010_640d);
        assert_eq!(DRM_IOCTL_DROP_MASTER, 0x0000_641f);
        assert_eq!(DRM_IOCTL_PRIME_HANDLE_TO_FD, 0xc00c_642d);
        assert_eq!(DRM_IOCTL_MODE_GETFB2, 0xc068_64ce);
        assert_eq!(DMA_BUF_IOCTL_SYNC, 0x4008_6200);
        assert_eq!(DRM_FORMAT_XRGB8888, 0x3432_5258);
        assert_eq!(DRM_FORMAT_ARGB8888, 0x3432_5241);
    }

    #[test]
    fn connector_prefixes_cover_common_outputs() {
        assert_eq!(drm_connector_type_prefix(10), "DP");
        assert_eq!(drm_connector_type_prefix(11), "HDMI-A");
        assert_eq!(drm_connector_type_prefix(14), "eDP");
        assert_eq!(drm_connector_type_prefix(15), "Virtual");
    }
}

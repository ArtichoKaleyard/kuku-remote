//! Pure-Rust, zero-header-dependency `#[repr(C)]` ABI definitions for native Linux VA-API
//! (`libva.so.2` + `libva-drm.so.2`, `M3`) plus a minimal low-latency `IPPP` H.264 Annex-B
//! Exp-Golomb packed-header writer (`AUD` / `SPS` / `PPS` / `SliceHeader`).
//!
//! All struct sizes, alignments, byte offsets, and bitfield values are verified against
//! `intel/libva` 2.22.0 (`va.h` + `va_enc_h264.h`) on LP64 Linux.

#![allow(dead_code)]

use std::ffi::{c_char, c_int, c_uint, c_void};

// ============================================================================
// libva 2.x Core Constants & Status Codes
// ============================================================================

pub(crate) type VaStatus = c_int;
pub(crate) type VaDisplay = *mut c_void;
pub(crate) type VaConfigId = u32;
pub(crate) type VaContextId = u32;
pub(crate) type VaSurfaceId = u32;
pub(crate) type VaBufferId = u32;
pub(crate) type VaImageId = u32;

pub(crate) const VA_STATUS_SUCCESS: VaStatus = 0;
pub(crate) const VA_INVALID_ID: u32 = 0xffff_ffff;
pub(crate) const VA_INVALID_SURFACE: VaSurfaceId = 0xffff_ffff;

pub(crate) const VA_PROFILE_H264_MAIN: c_int = 6;
pub(crate) const VA_PROFILE_H264_HIGH: c_int = 7;
pub(crate) const VA_PROFILE_H264_CONSTRAINED_BASELINE: c_int = 13;

pub(crate) const VA_ENTRYPOINT_ENC_SLICE: c_int = 6;
pub(crate) const VA_ENTRYPOINT_ENC_SLICE_LP: c_int = 8;

pub(crate) const VA_CONFIG_ATTRIB_RT_FORMAT: c_int = 0;
pub(crate) const VA_CONFIG_ATTRIB_RATE_CONTROL: c_int = 5;
pub(crate) const VA_CONFIG_ATTRIB_ENC_PACKED_HEADERS: c_int = 10;
pub(crate) const VA_ATTRIB_NOT_SUPPORTED: u32 = 0x8000_0000;

pub(crate) const VA_RT_FORMAT_YUV420: u32 = 0x1;
pub(crate) const VA_FOURCC_NV12: u32 = 0x3231_564e;

pub(crate) const VA_RC_CBR: u32 = 0x2;
pub(crate) const VA_RC_VBR: u32 = 0x4;
pub(crate) const VA_RC_CQP: u32 = 0x10;

pub(crate) const VA_ENC_PACKED_HEADER_SEQUENCE: u32 = 0x1;
pub(crate) const VA_ENC_PACKED_HEADER_PICTURE: u32 = 0x2;
pub(crate) const VA_ENC_PACKED_HEADER_SLICE: u32 = 0x4;
pub(crate) const VA_ENC_PACKED_HEADER_RAW_DATA: u32 = 0x10;

pub(crate) const VA_BUFFER_ENC_CODED: c_int = 21;
pub(crate) const VA_BUFFER_ENC_SEQUENCE_PARAM: c_int = 22;
pub(crate) const VA_BUFFER_ENC_PICTURE_PARAM: c_int = 23;
pub(crate) const VA_BUFFER_ENC_SLICE_PARAM: c_int = 24;
pub(crate) const VA_BUFFER_ENC_PACKED_HEADER_PARAM: c_int = 25;
pub(crate) const VA_BUFFER_ENC_PACKED_HEADER_DATA: c_int = 26;
pub(crate) const VA_BUFFER_ENC_MISC_PARAM: c_int = 27;

pub(crate) const VA_ENC_MISC_TYPE_FRAME_RATE: u32 = 0;
pub(crate) const VA_ENC_MISC_TYPE_RATE_CONTROL: u32 = 1;
pub(crate) const VA_ENC_MISC_TYPE_HRD: u32 = 5;

pub(crate) const VA_ENC_PACKED_HEADER_TYPE_SEQUENCE: u32 = 1;
pub(crate) const VA_ENC_PACKED_HEADER_TYPE_PICTURE: u32 = 2;
pub(crate) const VA_ENC_PACKED_HEADER_TYPE_SLICE: u32 = 3;
pub(crate) const VA_ENC_PACKED_HEADER_TYPE_RAW_DATA: u32 = 4;

pub(crate) const VA_SURFACE_ATTRIB_PIXEL_FORMAT: c_int = 1;
pub(crate) const VA_SURFACE_ATTRIB_SETTABLE: c_int = 2;
pub(crate) const VA_GENERIC_VALUE_TYPE_INTEGER: c_int = 1;

pub(crate) const VA_PICTURE_H264_INVALID: u32 = 0x1;
pub(crate) const VA_PICTURE_H264_SHORT_TERM_REFERENCE: u32 = 0x8;

pub(crate) const VA_RC_FLAG_RESET: u32 = 0x1;
pub(crate) const VA_RC_FLAG_DISABLE_FRAME_SKIP: u32 = 0x2;

/// Fixed H.264 VUI clock tick base (`1 / 120` -> 60 Hz nominal timebase, VFR) so dynamic
/// QoS FPS shifts never mutate SPS bytes mid-session and trigger WebCodecs decoder resets.
pub(crate) const H264_VUI_FIXED_NUM_UNITS_IN_TICK: u32 = 1;
pub(crate) const H264_VUI_FIXED_TIME_SCALE: u32 = 120;

// ============================================================================
// libva 2.x #[repr(C)] Structs (Verified via clang against libva 2.22.0)
// ============================================================================

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaConfigAttrib {
    pub type_: c_int,
    pub value: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaGenericValue {
    pub value_type: c_int,
    pub _pad: u32,
    pub value_u64: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaSurfaceAttrib {
    pub type_: c_int,
    pub flags: c_int,
    pub value: VaGenericValue,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct VaImageFormat {
    pub fourcc: u32,
    pub byte_order: u32,
    pub bits_per_pixel: u32,
    pub depth: u32,
    pub red_mask: u32,
    pub green_mask: u32,
    pub blue_mask: u32,
    pub alpha_mask: u32,
    pub va_reserved: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct VaImage {
    pub image_id: VaImageId,
    pub format: VaImageFormat,
    pub buf: VaBufferId,
    pub width: u16,
    pub height: u16,
    pub data_size: u32,
    pub num_planes: u32,
    pub pitches: [u32; 3],
    pub offsets: [u32; 3],
    pub num_palette_entries: c_int,
    pub entry_bytes: c_int,
    pub component_order: [c_char; 4],
    pub va_reserved: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct VaCodedBufferSegment {
    pub size: u32,
    pub bit_offset: u32,
    pub status: u32,
    pub _pad: u32,
    pub buf: *mut c_void,
    pub next: *mut VaCodedBufferSegment,
    pub va_reserved: [*mut c_void; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaEncPackedHeaderParameterBuffer {
    pub type_: u32,
    pub bit_length: u32,
    pub has_emulation_bytes: u8,
    pub _pad: [u8; 3],
    pub va_reserved: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaEncMiscParameterRateControl {
    pub bits_per_second: u32,
    pub target_percentage: u32,
    pub window_size: u32,
    pub initial_qp: u32,
    pub min_qp: u32,
    pub basic_unit_size: u32,
    pub rc_flags: u32,
    pub icq_quality_factor: u32,
    pub max_qp: u32,
    pub quality_factor: u32,
    pub target_frame_size: u32,
    pub va_reserved: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaMiscRateControlBuf {
    pub hdr_type: u32,
    pub data: VaEncMiscParameterRateControl,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaEncMiscParameterHrd {
    pub initial_buffer_fullness: u32,
    pub buffer_size: u32,
    pub va_reserved: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaMiscHrdBuf {
    pub hdr_type: u32,
    pub data: VaEncMiscParameterHrd,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaEncMiscParameterFrameRate {
    pub framerate: u32,
    pub framerate_flags: u32,
    pub va_reserved: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct VaMiscFrameRateBuf {
    pub hdr_type: u32,
    pub data: VaEncMiscParameterFrameRate,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct VaPictureH264 {
    pub picture_id: VaSurfaceId,
    pub frame_idx: u32,
    pub flags: u32,
    pub top_field_order_cnt: i32,
    pub bottom_field_order_cnt: i32,
    pub va_reserved: [u32; 4],
}

impl Default for VaPictureH264 {
    fn default() -> Self {
        Self::invalid()
    }
}

impl VaPictureH264 {
    pub(crate) const fn invalid() -> Self {
        Self {
            picture_id: VA_INVALID_SURFACE,
            frame_idx: 0,
            flags: VA_PICTURE_H264_INVALID,
            top_field_order_cnt: 0,
            bottom_field_order_cnt: 0,
            va_reserved: [0; 4],
        }
    }
}

#[repr(C, align(4))]
#[derive(Clone, Copy)]
pub(crate) struct VaEncSeqParamH264Raw {
    pub bytes: [u8; 1132],
}

impl Default for VaEncSeqParamH264Raw {
    fn default() -> Self {
        Self { bytes: [0; 1132] }
    }
}

impl VaEncSeqParamH264Raw {
    #[inline]
    fn write_u16(&mut self, off: usize, v: u16) {
        self.bytes[off..off + 2].copy_from_slice(&v.to_ne_bytes());
    }

    #[inline]
    fn write_u32(&mut self, off: usize, v: u32) {
        self.bytes[off..off + 4].copy_from_slice(&v.to_ne_bytes());
    }

    /// Populates `VAEncSequenceParameterBufferH264` using verified LP64 offsets.
    ///
    /// VUI timing uses a fixed nominal clock tick base (`H264_VUI_FIXED_NUM_UNITS_IN_TICK` /
    /// `H264_VUI_FIXED_TIME_SCALE`, `fixed_frame_rate_flag = 0`) so dynamic FPS updates via
    /// `VAEncMiscParameterFrameRate` do not mutate SPS bytes mid-session.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn configure(
        &mut self,
        level_idc: u8,
        gop_len: u32,
        bitrate_bps: u32,
        width: u32,
        height: u32,
        _fps: u32,
        log2_max_fn_minus4: u32,
    ) {
        let mb_w = width.div_ceil(16) as u16;
        let mb_h = height.div_ceil(16) as u16;
        let crop_right = (u32::from(mb_w) * 16 - width) / 2;
        let crop_bottom = (u32::from(mb_h) * 16 - height) / 2;

        self.bytes.fill(0);
        self.bytes[0] = 0; // seq_parameter_set_id
        self.bytes[1] = level_idc; // level_idc
        self.write_u32(4, gop_len); // intra_period
        self.write_u32(8, gop_len); // intra_idr_period
        self.write_u32(12, 1); // ip_period (IPPP, 0 B-frames)
        self.write_u32(16, bitrate_bps); // bits_per_second
        self.write_u32(20, 1); // max_num_ref_frames
        self.write_u16(24, mb_w); // picture_width_in_mbs
        self.write_u16(26, mb_h); // picture_height_in_mbs

        // seq_fields: chroma_format_idc=1 (0x1) | frame_mbs_only_flag=1 (0x4) |
        // direct_8x8_inference_flag=1 (0x20) | log2_max_frame_num_minus4 (bit 6, 0x40*n) |
        // pic_order_cnt_type=2 (0x800).
        let seq_fields = 0x0000_0825 | ((log2_max_fn_minus4 & 0x1f) << 6);
        self.write_u32(28, seq_fields);

        if crop_right > 0 || crop_bottom > 0 {
            self.bytes[1068] = 1; // frame_cropping_flag
            self.write_u32(1076, crop_right); // frame_crop_right_offset
            self.write_u32(1084, crop_bottom); // frame_crop_bottom_offset
        }
        self.bytes[1088] = 1; // vui_parameters_present_flag
        self.write_u32(1092, 0x0000_0002); // vui_fields: timing_info_present_flag=1, fixed_frame_rate_flag=0
        self.write_u32(1108, H264_VUI_FIXED_NUM_UNITS_IN_TICK); // num_units_in_tick
        self.write_u32(1112, H264_VUI_FIXED_TIME_SCALE); // time_scale
    }
}

#[repr(C, align(4))]
#[derive(Clone, Copy)]
pub(crate) struct VaEncPicParamH264Raw {
    pub bytes: [u8; 648],
}

impl Default for VaEncPicParamH264Raw {
    fn default() -> Self {
        Self { bytes: [0; 648] }
    }
}

impl VaEncPicParamH264Raw {
    fn write_picture(&mut self, off: usize, pic: &VaPictureH264) {
        // SAFETY: `VaPictureH264` is 36-byte `#[repr(C)]` POD (`align 4`).
        let src = unsafe { std::slice::from_raw_parts((pic as *const VaPictureH264).cast::<u8>(), 36) };
        self.bytes[off..off + 36].copy_from_slice(src);
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn configure(
        &mut self,
        curr_pic: &VaPictureH264,
        ref_pic: Option<&VaPictureH264>,
        coded_buf: VaBufferId,
        frame_num: u16,
        is_idr: bool,
        use_cabac: bool,
        use_8x8: bool,
        is_last_pic: bool,
    ) {
        self.bytes.fill(0);
        self.write_picture(0, curr_pic); // CurrPic @ 0
        for idx in 0..16 {
            let entry = if idx == 0 && !is_idr {
                ref_pic.copied().unwrap_or_else(VaPictureH264::invalid)
            } else {
                VaPictureH264::invalid()
            };
            self.write_picture(36 + idx * 36, &entry); // ReferenceFrames @ 36
        }
        self.bytes[612..616].copy_from_slice(&coded_buf.to_ne_bytes()); // coded_buf @ 612
        self.bytes[616] = 0; // pic_parameter_set_id
        self.bytes[617] = 0; // seq_parameter_set_id
        self.bytes[618] = u8::from(is_last_pic); // last_picture
        self.bytes[620..622].copy_from_slice(&frame_num.to_ne_bytes()); // frame_num @ 620
        self.bytes[622] = 26; // pic_init_qp
        self.bytes[623] = 0; // num_ref_idx_l0_active_minus1
        self.bytes[624] = 0; // num_ref_idx_l1_active_minus1

        let mut pic_fields: u32 = 0x2 /* reference_pic_flag */ | 0x200 /* deblocking_filter_control_present_flag */;
        if is_idr {
            pic_fields |= 0x1; // idr_pic_flag
        }
        if use_cabac {
            pic_fields |= 0x8; // entropy_coding_mode_flag
        }
        if use_8x8 {
            pic_fields |= 0x100; // transform_8x8_mode_flag
        }
        self.bytes[628..632].copy_from_slice(&pic_fields.to_ne_bytes()); // pic_fields @ 628
    }
}

#[repr(C, align(4))]
#[derive(Clone, Copy)]
pub(crate) struct VaEncSliceParamH264Raw {
    pub bytes: [u8; 3140],
}

impl Default for VaEncSliceParamH264Raw {
    fn default() -> Self {
        Self { bytes: [0; 3140] }
    }
}

impl VaEncSliceParamH264Raw {
    fn write_picture(&mut self, off: usize, pic: &VaPictureH264) {
        // SAFETY: `VaPictureH264` is 36-byte `#[repr(C)]` POD (`align 4`).
        let src = unsafe { std::slice::from_raw_parts((pic as *const VaPictureH264).cast::<u8>(), 36) };
        self.bytes[off..off + 36].copy_from_slice(src);
    }

    pub(crate) fn configure(
        &mut self,
        num_macroblocks: u32,
        is_idr: bool,
        idr_pic_id: u16,
        ref_pic: Option<&VaPictureH264>,
    ) {
        self.bytes.fill(0);
        self.bytes[0..4].copy_from_slice(&0u32.to_ne_bytes()); // macroblock_address @ 0
        self.bytes[4..8].copy_from_slice(&num_macroblocks.to_ne_bytes()); // num_macroblocks @ 4
        self.bytes[8..12].copy_from_slice(&VA_INVALID_ID.to_ne_bytes()); // macroblock_info @ 8
        self.bytes[12] = if is_idr { 2 } else { 0 }; // slice_type: 2=I, 0=P @ 12
        self.bytes[13] = 0; // pic_parameter_set_id @ 13
        self.bytes[14..16].copy_from_slice(&idr_pic_id.to_ne_bytes()); // idr_pic_id @ 14
        self.bytes[32] = 1; // direct_spatial_mv_pred_flag @ 32
        self.bytes[33] = 0; // num_ref_idx_active_override_flag @ 33
        self.bytes[34] = 0; // num_ref_idx_l0_active_minus1 @ 34
        self.bytes[35] = 0; // num_ref_idx_l1_active_minus1 @ 35

        for idx in 0..32 {
            let entry0 = if idx == 0 && !is_idr {
                ref_pic.copied().unwrap_or_else(VaPictureH264::invalid)
            } else {
                VaPictureH264::invalid()
            };
            self.write_picture(36 + idx * 36, &entry0); // RefPicList0 @ 36
            self.write_picture(1188 + idx * 36, &VaPictureH264::invalid()); // RefPicList1 @ 1188
        }
        self.bytes[3118] = 0; // cabac_init_idc
        self.bytes[3119] = 0; // slice_qp_delta
        self.bytes[3120] = 0; // disable_deblocking_filter_idc
    }
}

pub(crate) type FnVaGetDisplayDrm = unsafe extern "C" fn(c_int) -> VaDisplay;
pub(crate) type FnVaInitialize = unsafe extern "C" fn(VaDisplay, *mut c_int, *mut c_int) -> VaStatus;
pub(crate) type FnVaTerminate = unsafe extern "C" fn(VaDisplay) -> VaStatus;
pub(crate) type FnVaQueryConfigEntrypoints =
    unsafe extern "C" fn(VaDisplay, c_int, *mut c_int, *mut c_int) -> VaStatus;
pub(crate) type FnVaGetConfigAttributes =
    unsafe extern "C" fn(VaDisplay, c_int, c_int, *mut VaConfigAttrib, c_int) -> VaStatus;
pub(crate) type FnVaCreateConfig = unsafe extern "C" fn(
    VaDisplay,
    c_int,
    c_int,
    *mut VaConfigAttrib,
    c_int,
    *mut VaConfigId,
) -> VaStatus;
pub(crate) type FnVaDestroyConfig = unsafe extern "C" fn(VaDisplay, VaConfigId) -> VaStatus;
pub(crate) type FnVaCreateSurfaces = unsafe extern "C" fn(
    VaDisplay,
    c_uint,
    c_uint,
    c_uint,
    *mut VaSurfaceId,
    c_uint,
    *mut VaSurfaceAttrib,
    c_uint,
) -> VaStatus;
pub(crate) type FnVaDestroySurfaces =
    unsafe extern "C" fn(VaDisplay, *mut VaSurfaceId, c_int) -> VaStatus;
pub(crate) type FnVaCreateContext = unsafe extern "C" fn(
    VaDisplay,
    VaConfigId,
    c_int,
    c_int,
    c_int,
    *mut VaSurfaceId,
    c_int,
    *mut VaContextId,
) -> VaStatus;
pub(crate) type FnVaDestroyContext = unsafe extern "C" fn(VaDisplay, VaContextId) -> VaStatus;
pub(crate) type FnVaCreateBuffer = unsafe extern "C" fn(
    VaDisplay,
    VaContextId,
    c_int,
    c_uint,
    c_uint,
    *mut c_void,
    *mut VaBufferId,
) -> VaStatus;
pub(crate) type FnVaDestroyBuffer = unsafe extern "C" fn(VaDisplay, VaBufferId) -> VaStatus;
pub(crate) type FnVaMapBuffer =
    unsafe extern "C" fn(VaDisplay, VaBufferId, *mut *mut c_void) -> VaStatus;
pub(crate) type FnVaUnmapBuffer = unsafe extern "C" fn(VaDisplay, VaBufferId) -> VaStatus;
pub(crate) type FnVaBeginPicture =
    unsafe extern "C" fn(VaDisplay, VaContextId, VaSurfaceId) -> VaStatus;
pub(crate) type FnVaRenderPicture =
    unsafe extern "C" fn(VaDisplay, VaContextId, *mut VaBufferId, c_int) -> VaStatus;
pub(crate) type FnVaEndPicture = unsafe extern "C" fn(VaDisplay, VaContextId) -> VaStatus;
pub(crate) type FnVaSyncSurface = unsafe extern "C" fn(VaDisplay, VaSurfaceId) -> VaStatus;
pub(crate) type FnVaDeriveImage =
    unsafe extern "C" fn(VaDisplay, VaSurfaceId, *mut VaImage) -> VaStatus;
pub(crate) type FnVaCreateImage = unsafe extern "C" fn(
    VaDisplay,
    *mut VaImageFormat,
    c_int,
    c_int,
    *mut VaImage,
) -> VaStatus;
pub(crate) type FnVaDestroyImage = unsafe extern "C" fn(VaDisplay, VaImageId) -> VaStatus;
pub(crate) type FnVaPutImage = unsafe extern "C" fn(
    VaDisplay,
    VaSurfaceId,
    VaImageId,
    c_int,
    c_int,
    c_uint,
    c_uint,
    c_int,
    c_int,
    c_uint,
    c_uint,
) -> VaStatus;
pub(crate) type FnVaQueryImageFormats =
    unsafe extern "C" fn(VaDisplay, *mut VaImageFormat, *mut c_int) -> VaStatus;
pub(crate) type FnVaMaxNumImageFormats = unsafe extern "C" fn(VaDisplay) -> c_int;

// ============================================================================
// Pure-Rust H.264 Annex-B Exp-Golomb Packed-Header Builder
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum VaH264ProfileChoice {
    High,
    Main,
    ConstrainedBaseline,
}

impl VaH264ProfileChoice {
    pub(crate) const fn va_profile(self) -> c_int {
        match self {
            Self::High => VA_PROFILE_H264_HIGH,
            Self::Main => VA_PROFILE_H264_MAIN,
            Self::ConstrainedBaseline => VA_PROFILE_H264_CONSTRAINED_BASELINE,
        }
    }

    pub(crate) const fn profile_idc(self) -> u8 {
        match self {
            Self::High => 100,
            Self::Main => 77,
            Self::ConstrainedBaseline => 66,
        }
    }

    pub(crate) const fn use_cabac(self) -> bool {
        !matches!(self, Self::ConstrainedBaseline)
    }

    pub(crate) const fn use_8x8(self) -> bool {
        matches!(self, Self::High)
    }
}

/// Computes an appropriate H.264 `level_idc` (4.2 / 5.1 / 5.2) from coded dimensions.
pub(crate) const fn h264_level_idc_for_dims(width: u32, height: u32) -> u8 {
    let mbs = width.div_ceil(16) * height.div_ceil(16);
    if mbs <= 8_704 {
        42
    } else if mbs <= 36_864 {
        51
    } else {
        52
    }
}

/// Minimal Exp-Golomb + RBSP bit writer for generating H.264 Annex-B packed headers.
pub(crate) struct H264BitWriter {
    rbsp: Vec<u8>,
    bit_len: usize,
}

impl H264BitWriter {
    pub(crate) fn new() -> Self {
        Self {
            rbsp: Vec::with_capacity(64),
            bit_len: 0,
        }
    }

    pub(crate) fn write_bit(&mut self, bit: bool) {
        let byte_idx = self.bit_len >> 3;
        let bit_in_byte = 7 - (self.bit_len & 7);
        if byte_idx >= self.rbsp.len() {
            self.rbsp.push(0);
        }
        if bit {
            self.rbsp[byte_idx] |= 1u8 << bit_in_byte;
        }
        self.bit_len += 1;
    }

    pub(crate) fn write_bits(&mut self, val: u64, count: u8) {
        for shift in (0..count).rev() {
            self.write_bit(((val >> shift) & 1) != 0);
        }
    }

    pub(crate) fn write_ue(&mut self, val: u32) {
        let code_num = u64::from(val) + 1;
        let bits = 64 - code_num.leading_zeros() as u8;
        let leading_zeros = bits - 1;
        for _ in 0..leading_zeros {
            self.write_bit(false);
        }
        self.write_bits(code_num, bits);
    }

    pub(crate) fn write_se(&mut self, val: i32) {
        let mapped = if val <= 0 {
            ((-i64::from(val)) * 2) as u32
        } else {
            (i64::from(val) * 2 - 1) as u32
        };
        self.write_ue(mapped);
    }

    pub(crate) fn write_rbsp_trailing_bits(&mut self) {
        self.write_bit(true);
        while (self.bit_len & 7) != 0 {
            self.write_bit(false);
        }
    }

    /// Serializes `[0, 0, 0, 1][nal_header][escaped_rbsp]` and returns `(annex_b_bytes, total_bit_length)`.
    ///
    /// Note: `total_bit_length` counts the exact bits including the 4-byte start code and RBSP
    /// emulation-prevention bytes when byte-aligned, or `(bytes.len() - 1) * 8 + tail_bits` for
    /// unaligned slice headers as required by `VAEncPackedHeaderParameterBuffer::bit_length`.
    pub(crate) fn finish_annex_b(
        mut self,
        nal_ref_idc: u8,
        nal_unit_type: u8,
        add_trailing_bits: bool,
    ) -> (Vec<u8>, u32) {
        if add_trailing_bits {
            self.write_rbsp_trailing_bits();
        }
        let tail_bits = self.bit_len & 7;
        let mut out = Vec::with_capacity(5 + self.rbsp.len() + 4);
        out.extend_from_slice(&[0x00, 0x00, 0x00, 0x01]);
        out.push(((nal_ref_idc & 0x03) << 5) | (nal_unit_type & 0x1f));

        let mut zero_run = 0u8;
        for &b in &self.rbsp {
            if zero_run >= 2 && b <= 0x03 {
                out.push(0x03);
                zero_run = 0;
            }
            out.push(b);
            if b == 0 {
                zero_run = zero_run.saturating_add(1);
            } else {
                zero_run = 0;
            }
        }

        let bit_length = if tail_bits == 0 {
            (out.len() * 8) as u32
        } else {
            ((out.len() - 1) * 8 + tail_bits) as u32
        };
        (out, bit_length)
    }
}

pub(crate) fn build_h264_aud_nal(is_idr: bool) -> (Vec<u8>, u32) {
    let mut bw = H264BitWriter::new();
    // primary_pic_type: 0 = I, 1 = I,P
    bw.write_bits(if is_idr { 0 } else { 1 }, 3);
    bw.finish_annex_b(0, 9, true)
}

pub(crate) fn build_h264_sps_nal(
    profile: VaH264ProfileChoice,
    level_idc: u8,
    width: u32,
    height: u32,
    _fps: u32,
    log2_max_fn_minus4: u32,
) -> (Vec<u8>, u32) {
    let mb_w = width.div_ceil(16);
    let mb_h = height.div_ceil(16);
    let crop_right = (mb_w * 16 - width) / 2;
    let crop_bottom = (mb_h * 16 - height) / 2;

    let mut bw = H264BitWriter::new();
    bw.write_bits(u64::from(profile.profile_idc()), 8);
    let cs0 = matches!(profile, VaH264ProfileChoice::ConstrainedBaseline);
    let cs1 = matches!(
        profile,
        VaH264ProfileChoice::ConstrainedBaseline | VaH264ProfileChoice::Main
    );
    bw.write_bit(cs0); // constraint_set0_flag
    bw.write_bit(cs1); // constraint_set1_flag
    bw.write_bit(false); // constraint_set2_flag
    bw.write_bit(false); // constraint_set3_flag
    bw.write_bit(false); // constraint_set4_flag
    bw.write_bit(false); // constraint_set5_flag
    bw.write_bits(0, 2); // reserved_zero_2bits
    bw.write_bits(u64::from(level_idc), 8);
    bw.write_ue(0); // seq_parameter_set_id

    if matches!(profile, VaH264ProfileChoice::High) {
        bw.write_ue(1); // chroma_format_idc = 4:2:0
        bw.write_ue(0); // bit_depth_luma_minus8
        bw.write_ue(0); // bit_depth_chroma_minus8
        bw.write_bit(false); // qpprime_y_zero_transform_bypass_flag
        bw.write_bit(false); // seq_scaling_matrix_present_flag
    }

    bw.write_ue(log2_max_fn_minus4);
    bw.write_ue(2); // pic_order_cnt_type = 2
    bw.write_ue(1); // max_num_ref_frames = 1
    bw.write_bit(false); // gaps_in_frame_num_value_allowed_flag
    bw.write_ue(mb_w - 1);
    bw.write_ue(mb_h - 1);
    bw.write_bit(true); // frame_mbs_only_flag
    bw.write_bit(true); // direct_8x8_inference_flag

    if crop_right > 0 || crop_bottom > 0 {
        bw.write_bit(true);
        bw.write_ue(0);
        bw.write_ue(crop_right);
        bw.write_ue(0);
        bw.write_ue(crop_bottom);
    } else {
        bw.write_bit(false);
    }

    // VUI parameters: BT.709 Video Range + timing + low-delay bitstream restriction
    bw.write_bit(true); // vui_parameters_present_flag
    bw.write_bit(false); // aspect_ratio_info_present_flag
    bw.write_bit(false); // overscan_info_present_flag
    bw.write_bit(true); // video_signal_type_present_flag
    bw.write_bits(5, 3); // video_format = Unspecified
    bw.write_bit(false); // video_full_range_flag = 0 (Video Range)
    bw.write_bit(true); // colour_description_present_flag
    bw.write_bits(1, 8); // colour_primaries = BT.709
    bw.write_bits(13, 8); // transfer_characteristics = IEC 61966-2-1 (sRGB)
    bw.write_bits(1, 8); // matrix_coefficients = BT.709
    bw.write_bit(false); // chroma_loc_info_present_flag
    bw.write_bit(true); // timing_info_present_flag
    bw.write_bits(u64::from(H264_VUI_FIXED_NUM_UNITS_IN_TICK), 32); // num_units_in_tick
    bw.write_bits(u64::from(H264_VUI_FIXED_TIME_SCALE), 32); // time_scale
    bw.write_bit(false); // fixed_frame_rate_flag = 0 (VFR across dynamic QoS FPS shifts)
    bw.write_bit(false); // nal_hrd_parameters_present_flag
    bw.write_bit(false); // vcl_hrd_parameters_present_flag
    bw.write_bit(false); // pic_struct_present_flag
    bw.write_bit(true); // bitstream_restriction_flag
    bw.write_bit(true); // motion_vectors_over_pic_boundaries_flag
    bw.write_ue(0); // max_bytes_per_pic_denom
    bw.write_ue(0); // max_bits_per_mb_denom
    bw.write_ue(15); // log2_max_mv_length_horizontal
    bw.write_ue(15); // log2_max_mv_length_vertical
    bw.write_ue(0); // max_num_reorder_frames
    bw.write_ue(1); // max_dec_frame_buffering

    bw.finish_annex_b(3, 7, true)
}

pub(crate) fn build_h264_pps_nal(profile: VaH264ProfileChoice) -> (Vec<u8>, u32) {
    let mut bw = H264BitWriter::new();
    bw.write_ue(0); // pic_parameter_set_id
    bw.write_ue(0); // seq_parameter_set_id
    bw.write_bit(profile.use_cabac()); // entropy_coding_mode_flag
    bw.write_bit(false); // bottom_field_pic_order_in_frame_present_flag
    bw.write_ue(0); // num_slice_groups_minus1
    bw.write_ue(0); // num_ref_idx_l0_default_active_minus1
    bw.write_ue(0); // num_ref_idx_l1_default_active_minus1
    bw.write_bit(false); // weighted_pred_flag
    bw.write_bits(0, 2); // weighted_bipred_idc
    bw.write_se(0); // pic_init_qp_minus26
    bw.write_se(0); // pic_init_qs_minus26
    bw.write_se(0); // chroma_qp_index_offset
    bw.write_bit(true); // deblocking_filter_control_present_flag
    bw.write_bit(false); // constrained_intra_pred_flag
    bw.write_bit(false); // redundant_pic_cnt_present_flag

    if profile.use_8x8() {
        bw.write_bit(true); // transform_8x8_mode_flag
        bw.write_bit(false); // pic_scaling_matrix_present_flag
        bw.write_se(0); // second_chroma_qp_index_offset
    }

    bw.finish_annex_b(3, 8, true)
}

pub(crate) fn build_h264_slice_header_nal(
    profile: VaH264ProfileChoice,
    frame_num: u16,
    log2_max_fn_minus4: u32,
    is_idr: bool,
    idr_pic_id: u16,
) -> (Vec<u8>, u32) {
    let mut bw = H264BitWriter::new();
    bw.write_ue(0); // first_mb_in_slice
    bw.write_ue(if is_idr { 7 } else { 0 }); // slice_type: 7=I(all I), 0=P
    bw.write_ue(0); // pic_parameter_set_id
    bw.write_bits(u64::from(frame_num), (log2_max_fn_minus4 + 4) as u8);
    if is_idr {
        bw.write_ue(u32::from(idr_pic_id));
    } else {
        bw.write_bit(false); // num_ref_idx_active_override_flag
        bw.write_bit(false); // ref_pic_list_modification_flag_l0
    }
    // dec_ref_pic_marking() (`nal_ref_idc` = 3)
    if is_idr {
        bw.write_bit(false); // no_output_of_prior_pics_flag
        bw.write_bit(false); // long_term_reference_flag
    } else {
        bw.write_bit(false); // adaptive_ref_pic_marking_mode_flag
    }
    if profile.use_cabac() && !is_idr {
        bw.write_ue(0); // cabac_init_idc
    }
    bw.write_se(0); // slice_qp_delta
    // deblocking_filter_control_present_flag == 1
    bw.write_ue(0); // disable_deblocking_filter_idc
    bw.write_se(0); // slice_alpha_c0_offset_div2
    bw.write_se(0); // slice_beta_offset_div2

    // Note: VAEncPackedHeaderSlice omits rbsp_trailing_bits because hardware appends slice payload.
    bw.finish_annex_b(3, if is_idr { 5 } else { 1 }, false)
}

// ============================================================================
// Compile-Time LP64 ABI Layout Assertions (Verified vs clang + libva 2.22.0)
// ============================================================================

#[cfg(target_pointer_width = "64")]
const _: () = {
    use core::mem::{align_of, offset_of, size_of};

    assert!(size_of::<VaConfigAttrib>() == 8 && align_of::<VaConfigAttrib>() == 4);
    assert!(size_of::<VaSurfaceAttrib>() == 24 && align_of::<VaSurfaceAttrib>() == 8);
    assert!(offset_of!(VaSurfaceAttrib, value) == 8);
    assert!(size_of::<VaImageFormat>() == 48 && align_of::<VaImageFormat>() == 4);
    assert!(size_of::<VaImage>() == 120 && align_of::<VaImage>() == 4);
    assert!(offset_of!(VaImage, buf) == 52);
    assert!(offset_of!(VaImage, pitches) == 68);
    assert!(offset_of!(VaImage, offsets) == 80);
    assert!(size_of::<VaCodedBufferSegment>() == 48 && align_of::<VaCodedBufferSegment>() == 8);
    assert!(offset_of!(VaCodedBufferSegment, buf) == 16);
    assert!(offset_of!(VaCodedBufferSegment, next) == 24);
    assert!(size_of::<VaEncPackedHeaderParameterBuffer>() == 28);
    assert!(size_of::<VaEncMiscParameterRateControl>() == 60);
    assert!(offset_of!(VaEncMiscParameterRateControl, rc_flags) == 24);
    assert!(offset_of!(VaEncMiscParameterRateControl, max_qp) == 32);
    assert!(size_of::<VaMiscRateControlBuf>() == 64);
    assert!(size_of::<VaEncMiscParameterHrd>() == 24);
    assert!(size_of::<VaMiscHrdBuf>() == 28);
    assert!(size_of::<VaEncMiscParameterFrameRate>() == 24);
    assert!(size_of::<VaMiscFrameRateBuf>() == 28);
    assert!(size_of::<VaPictureH264>() == 36);
    assert!(size_of::<VaEncSeqParamH264Raw>() == 1132 && align_of::<VaEncSeqParamH264Raw>() == 4);
    assert!(size_of::<VaEncPicParamH264Raw>() == 648 && align_of::<VaEncPicParamH264Raw>() == 4);
    assert!(size_of::<VaEncSliceParamH264Raw>() == 3140 && align_of::<VaEncSliceParamH264Raw>() == 4);
};

#[cfg(test)]
mod tests {
    use super::super::ffmpeg_cli::parse_annex_b_aus;
    use super::*;

    struct BitReader<'a> {
        rbsp: &'a [u8],
        bit_pos: usize,
    }

    impl<'a> BitReader<'a> {
        fn new(rbsp: &'a [u8]) -> Self {
            Self { rbsp, bit_pos: 0 }
        }

        fn read_bit(&mut self) -> bool {
            let b = self.rbsp[self.bit_pos >> 3];
            let shift = 7 - (self.bit_pos & 7);
            self.bit_pos += 1;
            ((b >> shift) & 1) != 0
        }

        fn read_bits(&mut self, n: u8) -> u64 {
            let mut v = 0u64;
            for _ in 0..n {
                v = (v << 1) | u64::from(self.read_bit());
            }
            v
        }

        fn read_ue(&mut self) -> u32 {
            let mut zeros = 0u8;
            while !self.read_bit() {
                zeros += 1;
            }
            let tail = self.read_bits(zeros) as u32;
            ((1u32 << zeros) - 1) + tail
        }
    }

    fn unescape_rbsp(nal_body: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(nal_body.len());
        let mut i = 0;
        while i < nal_body.len() {
            if i + 2 < nal_body.len()
                && nal_body[i] == 0
                && nal_body[i + 1] == 0
                && nal_body[i + 2] == 3
            {
                out.push(0);
                out.push(0);
                i += 3;
            } else {
                out.push(nal_body[i]);
                i += 1;
            }
        }
        out
    }

    #[test]
    fn h264_bit_writer_emulation_prevention_and_sps_pps_roundtrip() {
        let mut bw = H264BitWriter::new();
        bw.write_bits(0x00_00_01, 24);
        let (nal, bits) = bw.finish_annex_b(3, 5, true);
        assert_eq!(&nal[..5], &[0, 0, 0, 1, 0x65]);
        assert!(nal[5..].windows(3).any(|w| w == [0, 0, 3]));
        assert_eq!(bits as usize, nal.len() * 8);

        let (sps, sps_bits) = build_h264_sps_nal(VaH264ProfileChoice::High, 51, 1920, 1080, 60, 4);
        assert_eq!(sps_bits as usize, sps.len() * 8);
        assert_eq!(&sps[..5], &[0, 0, 0, 1, 0x67]);
        let sps_rbsp = unescape_rbsp(&sps[5..]);
        let mut br = BitReader::new(&sps_rbsp);
        assert_eq!(br.read_bits(8), 100); // High profile
        assert_eq!(br.read_bits(8), 0); // constraint flags
        assert_eq!(br.read_bits(8), 51); // level 5.1
        assert_eq!(br.read_ue(), 0); // sps_id
        assert_eq!(br.read_ue(), 1); // chroma 4:2:0
        assert_eq!(br.read_ue(), 0); // bit_depth_luma_minus8
        assert_eq!(br.read_ue(), 0); // bit_depth_chroma_minus8
        assert!(!br.read_bit());
        assert!(!br.read_bit());
        assert_eq!(br.read_ue(), 4); // log2_max_frame_num_minus4
        assert_eq!(br.read_ue(), 2); // poc_type = 2
        assert_eq!(br.read_ue(), 1); // max_num_ref_frames = 1
        assert!(!br.read_bit());
        assert_eq!(br.read_ue(), 119); // 1920/16 - 1
        assert_eq!(br.read_ue(), 67); // 1088/16 - 1
        assert!(br.read_bit()); // frame_mbs_only
        assert!(br.read_bit()); // direct_8x8
        assert!(br.read_bit()); // frame_cropping_flag = 1
        assert_eq!(br.read_ue(), 0);
        assert_eq!(br.read_ue(), 0);
        assert_eq!(br.read_ue(), 0);
        assert_eq!(br.read_ue(), 4); // crop_bottom = (1088-1080)/2

        let (aud, _) = build_h264_aud_nal(true);
        let (pps, _) = build_h264_pps_nal(VaH264ProfileChoice::High);
        let (idr_hdr, idr_bits) =
            build_h264_slice_header_nal(VaH264ProfileChoice::High, 0, 4, true, 0);
        assert!(idr_bits > 40);
        assert_eq!(&idr_hdr[..5], &[0, 0, 0, 1, 0x65]);

        let mut combined = Vec::new();
        combined.extend_from_slice(&aud);
        combined.extend_from_slice(&sps);
        combined.extend_from_slice(&pps);
        combined.extend_from_slice(&idr_hdr);
        let aus = parse_annex_b_aus(&combined, false);
        assert_eq!(aus.len(), 1);
        assert!(aus[0].1);
    }

    #[test]
    fn vaapi_raw_parameter_builders_populate_verified_offsets() {
        let mut seq = VaEncSeqParamH264Raw::default();
        seq.configure(42, 300, 10_000_000, 1920, 1080, 60, 4);
        assert_eq!(seq.bytes[1], 42);
        assert_eq!(u16::from_ne_bytes([seq.bytes[24], seq.bytes[25]]), 120);
        assert_eq!(u16::from_ne_bytes([seq.bytes[26], seq.bytes[27]]), 68);
        assert_eq!(seq.bytes[1068], 1);
        assert_eq!(
            u32::from_ne_bytes(seq.bytes[1084..1088].try_into().unwrap()),
            4
        );

        let curr = VaPictureH264 {
            picture_id: 42,
            frame_idx: 0,
            flags: VA_PICTURE_H264_SHORT_TERM_REFERENCE,
            top_field_order_cnt: 0,
            bottom_field_order_cnt: 0,
            va_reserved: [0; 4],
        };
        let mut pic = VaEncPicParamH264Raw::default();
        pic.configure(&curr, None, 99, 0, true, true, true, false);
        assert_eq!(
            u32::from_ne_bytes(pic.bytes[612..616].try_into().unwrap()),
            99
        );
        assert_eq!(
            u32::from_ne_bytes(pic.bytes[628..632].try_into().unwrap()),
            0x030b
        );

        let mut slice = VaEncSliceParamH264Raw::default();
        slice.configure(120 * 68, true, 0, None);
        assert_eq!(slice.bytes[12], 2); // I-slice
        assert_eq!(
            u32::from_ne_bytes(slice.bytes[4..8].try_into().unwrap()),
            8160
        );
    }

    #[test]
    fn vaapi_sps_and_seq_vui_timing_stay_stable_across_dynamic_fps_shifts() {
        for profile in [
            VaH264ProfileChoice::High,
            VaH264ProfileChoice::Main,
            VaH264ProfileChoice::ConstrainedBaseline,
        ] {
            let (baseline, baseline_bits) = build_h264_sps_nal(profile, 42, 1920, 1080, 60, 4);
            for fps in [5u32, 15, 24, 30, 60, 90, 120, 144] {
                let (sps, sps_bits) = build_h264_sps_nal(profile, 42, 1920, 1080, fps, 4);
                assert_eq!(
                    sps, baseline,
                    "SPS bytes mutated on FPS shift to {fps} for {profile:?}"
                );
                assert_eq!(sps_bits, baseline_bits);
            }
        }

        // Parse VUI timing fields directly out of SPS RBSP.
        let (sps, _) = build_h264_sps_nal(VaH264ProfileChoice::High, 51, 1920, 1080, 15, 4);
        let sps_rbsp = unescape_rbsp(&sps[5..]);
        let mut br = BitReader::new(&sps_rbsp);
        assert_eq!(br.read_bits(8), 100);
        assert_eq!(br.read_bits(8), 0);
        assert_eq!(br.read_bits(8), 51);
        let _sps_id = br.read_ue();
        let _chroma = br.read_ue();
        let _bd_luma = br.read_ue();
        let _bd_chroma = br.read_ue();
        let _qpprime = br.read_bit();
        assert!(!br.read_bit()); // scaling_matrix
        let _log2_fn = br.read_ue();
        let _poc = br.read_ue();
        let _max_ref = br.read_ue();
        let _gaps = br.read_bit();
        let _mb_w = br.read_ue();
        let _mb_h = br.read_ue();
        let _frame_mbs = br.read_bit();
        let _direct_8x8 = br.read_bit();
        if br.read_bit() {
            let _ = (br.read_ue(), br.read_ue(), br.read_ue(), br.read_ue());
        }
        assert!(br.read_bit()); // vui_parameters_present_flag
        assert!(!br.read_bit()); // aspect_ratio_info_present_flag
        assert!(!br.read_bit()); // overscan_info_present_flag
        assert!(br.read_bit()); // video_signal_type_present_flag
        assert_eq!(br.read_bits(3), 5); // video_format
        assert!(!br.read_bit()); // video_full_range_flag
        assert!(br.read_bit()); // colour_description_present_flag
        assert_eq!(br.read_bits(8), 1); // colour_primaries
        assert_eq!(br.read_bits(8), 13); // transfer_characteristics = sRGB (IEC 61966-2-1)
        assert_eq!(br.read_bits(8), 1); // matrix_coefficients
        assert!(!br.read_bit()); // chroma_loc_info_present_flag
        assert!(br.read_bit()); // timing_info_present_flag
        assert_eq!(br.read_bits(32), u64::from(H264_VUI_FIXED_NUM_UNITS_IN_TICK));
        assert_eq!(br.read_bits(32), u64::from(H264_VUI_FIXED_TIME_SCALE));
        assert!(!br.read_bit()); // fixed_frame_rate_flag = 0

        // Also verify VAEncSequenceParameterBufferH264 VUI timing stays invariant across FPS.
        let mut seq_a = VaEncSeqParamH264Raw::default();
        let mut seq_b = VaEncSeqParamH264Raw::default();
        seq_a.configure(42, 300, 10_000_000, 1920, 1080, 10, 4);
        seq_b.configure(42, 300, 10_000_000, 1920, 1080, 144, 4);
        assert_eq!(seq_a.bytes[1088..1116], seq_b.bytes[1088..1116]);
        assert_eq!(
            u32::from_ne_bytes(seq_a.bytes[1108..1112].try_into().unwrap()),
            H264_VUI_FIXED_NUM_UNITS_IN_TICK
        );
        assert_eq!(
            u32::from_ne_bytes(seq_a.bytes[1112..1116].try_into().unwrap()),
            H264_VUI_FIXED_TIME_SCALE
        );
    }
}

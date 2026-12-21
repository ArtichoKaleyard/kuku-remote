import {
  HardwareH264StreamDecoder,
  LIVE_H264_PACKET_MAGIC,
  areHevcStructuralParamsEqual,
  normalizeHevcStructuralParamSet,
} from "./h264Decoder.ts";

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it } = (await import(NODE_TEST_SPEC)) as {
  describe: (name: string, fn: () => void | Promise<void>) => void;
  it: (name: string, fn: () => void | Promise<void>) => void;
};
const assert = ((await import(NODE_ASSERT_SPEC)) as {
  default: {
    equal: (a: unknown, b: unknown, msg?: string) => void;
    deepEqual: (a: unknown, b: unknown, msg?: string) => void;
    notDeepEqual: (a: unknown, b: unknown, msg?: string) => void;
    ok: (v: unknown, msg?: string) => void;
  };
}).default;

class BitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private bitPos = 0;

  writeBit(bit: number): void {
    this.cur = (this.cur << 1) | (bit & 1);
    this.bitPos++;
    if (this.bitPos === 8) {
      this.bytes.push(this.cur);
      this.cur = 0;
      this.bitPos = 0;
    }
  }

  writeBits(val: number, n: number): void {
    for (let i = n - 1; i >= 0; i--) {
      this.writeBit((val >>> i) & 1);
    }
  }

  writeUe(val: number): void {
    const codeNum = (val >>> 0) + 1;
    const bitLen = 32 - Math.clz32(codeNum);
    for (let i = 0; i < bitLen - 1; i++) {
      this.writeBit(0);
    }
    this.writeBits(codeNum, bitLen);
  }

  finishRbsp(): Uint8Array {
    this.writeBit(1);
    while (this.bitPos !== 0) {
      this.writeBit(0);
    }
    return new Uint8Array(this.bytes);
  }
}

function escapeHevcNal(nalType: number, rbsp: Uint8Array): Uint8Array {
  const header0 = (nalType & 0x3f) << 1;
  const header1 = 0x01; // nuh_layer_id = 0, nuh_temporal_id_plus1 = 1
  const out: number[] = [header0, header1];
  let zeros = 0;
  for (let i = 0; i < rbsp.byteLength; i++) {
    const b = rbsp[i];
    if (zeros >= 2 && b <= 0x03) {
      out.push(0x03);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return new Uint8Array(out);
}

function writeProfileTierLevel(
  w: BitWriter,
  profileIdc: number,
  tierFlag: number,
  levelIdc: number
): void {
  w.writeBits(0, 2); // general_profile_space
  w.writeBit(tierFlag); // general_tier_flag (0 = Main/L, 1 = High/H)
  w.writeBits(profileIdc, 5); // general_profile_idc
  // general_profile_compatibility_flag[0..31] (sets bit for profileIdc, leaves zeros triggering 0x00 0x00 0x03!)
  w.writeBits(1 << (31 - profileIdc), 32);
  // 48-bit general constraint flags (progressive + non-packed + frame-only + zeros)
  w.writeBits(0xb000, 16);
  w.writeBits(0x0000, 16);
  w.writeBits(0x0000, 16);
  w.writeBits(levelIdc, 8);
}

function writeHrdParams(
  w: BitWriter,
  opts: {
    bitRateScale: number;
    cpbSizeScale: number;
    bitRateValueMinus1: number;
    cpbSizeValueMinus1: number;
    subPicHrd?: boolean;
    bitRateDuValueMinus1?: number;
    cpbSizeDuValueMinus1?: number;
  }
): void {
  const subPic = Boolean(opts.subPicHrd);
  w.writeBit(1); // nal_hrd_parameters_present_flag
  w.writeBit(0); // vcl_hrd_parameters_present_flag
  w.writeBit(subPic ? 1 : 0); // sub_pic_hrd_params_present_flag
  if (subPic) {
    w.writeBits(1, 8); // tick_divisor_minus2
    w.writeBits(4, 5); // du_cpb_removal_delay_increment_length_minus1
    w.writeBit(0); // sub_pic_cpb_params_in_pic_timing_sei_flag
    w.writeBits(4, 5); // dpb_output_delay_du_length_minus1
  }
  w.writeBits(opts.bitRateScale, 4);
  w.writeBits(opts.cpbSizeScale, 4);
  if (subPic) {
    w.writeBits(2, 4); // cpb_size_du_scale
  }
  w.writeBits(23, 5); // initial_cpb_removal_delay_length_minus1
  w.writeBits(15, 5); // au_cpb_removal_delay_length_minus1
  w.writeBits(5, 5); // dpb_output_delay_length_minus1

  // sub_layer 0
  w.writeBit(1); // fixed_pic_rate_general_flag
  w.writeUe(0); // elemental_duration_in_tc_minus1
  w.writeUe(0); // cpb_cnt_minus1 = 0 (1 CPB)
  // sub_layer_hrd_parameters
  w.writeUe(opts.bitRateValueMinus1);
  w.writeUe(opts.cpbSizeValueMinus1);
  if (subPic) {
    w.writeUe(opts.cpbSizeDuValueMinus1 ?? 0);
    w.writeUe(opts.bitRateDuValueMinus1 ?? 0);
  }
  w.writeBit(0); // cbr_flag
}

function buildHevcVps(opts?: {
  profileIdc?: number;
  tierFlag?: number;
  levelIdc?: number;
  timing?: {
    numUnitsInTick: number;
    timeScale: number;
    hrd?: {
      bitRateScale: number;
      cpbSizeScale: number;
      bitRateValueMinus1: number;
      cpbSizeValueMinus1: number;
    };
  };
}): Uint8Array {
  const w = new BitWriter();
  w.writeBits(0, 4); // vps_video_parameter_set_id
  w.writeBit(1); // vps_base_layer_internal_flag
  w.writeBit(1); // vps_base_layer_available_flag
  w.writeBits(0, 6); // vps_max_layers_minus1
  w.writeBits(0, 3); // vps_max_sub_layers_minus1
  w.writeBit(1); // vps_temporal_id_nesting_flag
  w.writeBits(0xffff, 16); // vps_reserved_0xffff_16bits
  writeProfileTierLevel(
    w,
    opts?.profileIdc ?? 1,
    opts?.tierFlag ?? 0,
    opts?.levelIdc ?? 123
  );
  w.writeBit(0); // vps_sub_layer_ordering_info_present_flag
  w.writeUe(1); // vps_max_dec_pic_buffering_minus1
  w.writeUe(0); // vps_max_num_reorder_pics
  w.writeUe(0); // vps_max_latency_increase_plus1
  w.writeBits(0, 6); // vps_max_layer_id
  w.writeUe(0); // vps_num_layer_sets_minus1
  if (opts?.timing) {
    w.writeBit(1); // vps_timing_info_present_flag
    w.writeBits(opts.timing.numUnitsInTick >>> 16, 16);
    w.writeBits(opts.timing.numUnitsInTick & 0xffff, 16);
    w.writeBits(opts.timing.timeScale >>> 16, 16);
    w.writeBits(opts.timing.timeScale & 0xffff, 16);
    w.writeBit(0); // vps_poc_proportional_to_timing_flag
    if (opts.timing.hrd) {
      w.writeUe(1); // vps_num_hrd_parameters
      w.writeUe(0); // hrd_layer_set_idx[0]
      writeHrdParams(w, opts.timing.hrd);
    } else {
      w.writeUe(0);
    }
  } else {
    w.writeBit(0); // vps_timing_info_present_flag
  }
  w.writeBit(0); // vps_extension_flag
  return escapeHevcNal(32, w.finishRbsp());
}

function buildHevcSps(opts?: {
  width?: number;
  height?: number;
  profileIdc?: number;
  tierFlag?: number;
  levelIdc?: number;
  colorTransfer?: number;
  vuiTiming?: {
    numUnitsInTick: number;
    timeScale: number;
    hrd?: {
      bitRateScale: number;
      cpbSizeScale: number;
      bitRateValueMinus1: number;
      cpbSizeValueMinus1: number;
      subPicHrd?: boolean;
      bitRateDuValueMinus1?: number;
      cpbSizeDuValueMinus1?: number;
    };
  };
  bitstreamRestriction?: {
    maxBytesPerPicDenom: number;
  };
}): Uint8Array {
  const w = new BitWriter();
  w.writeBits(0, 4); // sps_video_parameter_set_id
  w.writeBits(0, 3); // sps_max_sub_layers_minus1
  w.writeBit(1); // sps_temporal_id_nesting_flag
  writeProfileTierLevel(
    w,
    opts?.profileIdc ?? 1,
    opts?.tierFlag ?? 0,
    opts?.levelIdc ?? 123
  );
  w.writeUe(0); // sps_seq_parameter_set_id
  w.writeUe(1); // chroma_format_idc = 4:2:0
  w.writeUe(opts?.width ?? 1920);
  w.writeUe(opts?.height ?? 1200);
  w.writeBit(0); // conformance_window_flag
  w.writeUe(0); // bit_depth_luma_minus8
  w.writeUe(0); // bit_depth_chroma_minus8
  w.writeUe(4); // log2_max_pic_order_cnt_lsb_minus4
  w.writeBit(0); // sps_sub_layer_ordering_info_present_flag
  w.writeUe(1); // sps_max_dec_pic_buffering_minus1
  w.writeUe(0); // sps_max_num_reorder_pics
  w.writeUe(0); // sps_max_latency_increase_plus1
  w.writeUe(0); // log2_min_luma_coding_block_size_minus3
  w.writeUe(3); // log2_diff_max_min_luma_coding_block_size
  w.writeUe(0); // log2_min_luma_transform_block_size_minus2
  w.writeUe(3); // log2_diff_max_min_luma_transform_block_size
  w.writeUe(0); // max_transform_hierarchy_depth_inter
  w.writeUe(0); // max_transform_hierarchy_depth_intra
  w.writeBit(0); // scaling_list_enabled_flag
  w.writeBit(1); // amp_enabled_flag
  w.writeBit(1); // sample_adaptive_offset_enabled_flag
  w.writeBit(0); // pcm_enabled_flag
  w.writeUe(0); // num_short_term_ref_pic_sets
  w.writeBit(0); // long_term_ref_pics_present_flag
  w.writeBit(0); // sps_temporal_mvp_enabled_flag
  w.writeBit(1); // strong_intra_smoothing_enabled_flag

  w.writeBit(1); // vui_parameters_present_flag
  w.writeBit(0); // aspect_ratio_info_present_flag
  w.writeBit(0); // overscan_info_present_flag
  w.writeBit(1); // video_signal_type_present_flag
  w.writeBits(5, 3); // video_format
  w.writeBit(0); // video_full_range_flag
  w.writeBit(1); // colour_description_present_flag
  w.writeBits(1, 8); // colour_primaries = BT.709
  w.writeBits(opts?.colorTransfer ?? 1, 8); // transfer_characteristics
  w.writeBits(1, 8); // matrix_coeffs = BT.709
  w.writeBit(0); // chroma_loc_info_present_flag
  w.writeBit(0); // neutral_chroma_indication_flag
  w.writeBit(0); // field_seq_flag
  w.writeBit(0); // frame_field_info_present_flag
  w.writeBit(0); // default_display_window_flag

  if (opts?.vuiTiming) {
    w.writeBit(1); // vui_timing_info_present_flag
    w.writeBits(opts.vuiTiming.numUnitsInTick >>> 16, 16);
    w.writeBits(opts.vuiTiming.numUnitsInTick & 0xffff, 16);
    w.writeBits(opts.vuiTiming.timeScale >>> 16, 16);
    w.writeBits(opts.vuiTiming.timeScale & 0xffff, 16);
    w.writeBit(0); // vui_poc_proportional_to_timing_flag
    if (opts.vuiTiming.hrd) {
      w.writeBit(1); // vui_hrd_parameters_present_flag
      writeHrdParams(w, opts.vuiTiming.hrd);
    } else {
      w.writeBit(0);
    }
  } else {
    w.writeBit(0); // vui_timing_info_present_flag
  }

  if (opts?.bitstreamRestriction) {
    w.writeBit(1); // bitstream_restriction_flag
    w.writeBit(0); // tiles_fixed_structure_flag
    w.writeBit(1); // motion_vectors_over_pic_boundaries_flag
    w.writeBit(1); // restricted_ref_pic_lists_flag
    w.writeUe(0); // min_spatial_segmentation_idc
    w.writeUe(opts.bitstreamRestriction.maxBytesPerPicDenom);
    w.writeUe(0); // max_bits_per_min_cu_denom
    w.writeUe(11); // log2_max_mv_length_horizontal
    w.writeUe(11); // log2_max_mv_length_vertical
  } else {
    w.writeBit(0); // bitstream_restriction_flag
  }
  w.writeBit(0); // sps_extension_present_flag

  return escapeHevcNal(33, w.finishRbsp());
}

function makeAnnexBPacket(
  nals: Uint8Array[],
  seq: number,
  w: number,
  h: number,
  isKey: boolean
): ArrayBuffer {
  const startCode = new Uint8Array([0, 0, 0, 1]);
  let bodyLen = 0;
  for (const n of nals) {
    bodyLen += 4 + n.byteLength;
  }
  const buf = new ArrayBuffer(20 + bodyLen);
  const dv = new DataView(buf);
  dv.setUint32(0, LIVE_H264_PACKET_MAGIC, true);
  dv.setUint32(4, w, true);
  dv.setUint32(8, h, true);
  dv.setUint32(12, seq, true);
  // flags: bit 0 = keyframe, bit 1 = HEVC
  const flags = (isKey ? 0x01 : 0x00) | 0x02;
  dv.setUint32(16, flags, true);
  const out = new Uint8Array(buf);
  let off = 20;
  for (const n of nals) {
    out.set(startCode, off);
    off += 4;
    out.set(n, off);
    off += n.byteLength;
  }
  return buf;
}

describe("hevcStructural normalization", () => {
  it("treats same-resolution HEVC VPS differing only in general_tier_flag (H123 vs L123) as equal", () => {
    const vpsLow = buildHevcVps({ tierFlag: 0, levelIdc: 123 });
    const vpsHigh = buildHevcVps({ tierFlag: 1, levelIdc: 123 });

    assert.notDeepEqual(vpsLow, vpsHigh);
    assert.deepEqual(
      normalizeHevcStructuralParamSet(32, vpsLow),
      normalizeHevcStructuralParamSet(32, vpsHigh)
    );
    assert.equal(areHevcStructuralParamsEqual(32, vpsLow, vpsHigh), true);
  });

  it("treats HEVC VPS with dynamic timing & HRD bitrate/CPB updates as equal", () => {
    const vpsA = buildHevcVps({
      tierFlag: 0,
      levelIdc: 123,
      timing: {
        numUnitsInTick: 1,
        timeScale: 60,
        hrd: {
          bitRateScale: 2,
          cpbSizeScale: 3,
          bitRateValueMinus1: 12000,
          cpbSizeValueMinus1: 24000,
        },
      },
    });
    const vpsB = buildHevcVps({
      tierFlag: 1,
      levelIdc: 123,
      timing: {
        numUnitsInTick: 1,
        timeScale: 120,
        hrd: {
          bitRateScale: 5,
          cpbSizeScale: 6,
          bitRateValueMinus1: 99999,
          cpbSizeValueMinus1: 180000,
        },
      },
    });
    const vpsNoTiming = buildHevcVps({ tierFlag: 0, levelIdc: 123 });

    assert.equal(areHevcStructuralParamsEqual(32, vpsA, vpsB), true);
    assert.equal(areHevcStructuralParamsEqual(32, vpsA, vpsNoTiming), true);
  });

  it("treats same-resolution HEVC SPS differing only in general_tier_flag (H123 vs L123) as equal", () => {
    const spsLow = buildHevcSps({ width: 1920, height: 1200, tierFlag: 0, levelIdc: 123 });
    const spsHigh = buildHevcSps({ width: 1920, height: 1200, tierFlag: 1, levelIdc: 123 });

    assert.notDeepEqual(spsLow, spsHigh);
    assert.deepEqual(
      normalizeHevcStructuralParamSet(33, spsLow),
      normalizeHevcStructuralParamSet(33, spsHigh)
    );
    assert.equal(areHevcStructuralParamsEqual(33, spsLow, spsHigh), true);
  });

  it("treats same-resolution HEVC SPS with modified VUI HRD bitrate/CPB/DU fields as equal", () => {
    const spsA = buildHevcSps({
      width: 1920,
      height: 1200,
      tierFlag: 0,
      levelIdc: 123,
      vuiTiming: {
        numUnitsInTick: 1,
        timeScale: 60,
        hrd: {
          bitRateScale: 2,
          cpbSizeScale: 3,
          bitRateValueMinus1: 10000,
          cpbSizeValueMinus1: 20000,
          subPicHrd: true,
          bitRateDuValueMinus1: 500,
          cpbSizeDuValueMinus1: 1000,
        },
      },
      bitstreamRestriction: { maxBytesPerPicDenom: 2 },
    });
    const spsB = buildHevcSps({
      width: 1920,
      height: 1200,
      tierFlag: 1,
      levelIdc: 123,
      vuiTiming: {
        numUnitsInTick: 1,
        timeScale: 144,
        hrd: {
          bitRateScale: 4,
          cpbSizeScale: 5,
          bitRateValueMinus1: 55000,
          cpbSizeValueMinus1: 110000,
          subPicHrd: true,
          bitRateDuValueMinus1: 7777,
          cpbSizeDuValueMinus1: 9999,
        },
      },
      bitstreamRestriction: { maxBytesPerPicDenom: 2 },
    });

    assert.notDeepEqual(spsA, spsB);
    assert.equal(areHevcStructuralParamsEqual(33, spsA, spsB), true);

    // Changing a real bitstream_restriction field after HRD MUST stay structurally different.
    const spsDiffRestriction = buildHevcSps({
      width: 1920,
      height: 1200,
      tierFlag: 0,
      levelIdc: 123,
      vuiTiming: {
        numUnitsInTick: 1,
        timeScale: 60,
        hrd: {
          bitRateScale: 2,
          cpbSizeScale: 3,
          bitRateValueMinus1: 10000,
          cpbSizeValueMinus1: 20000,
          subPicHrd: true,
          bitRateDuValueMinus1: 500,
          cpbSizeDuValueMinus1: 1000,
        },
      },
      bitstreamRestriction: { maxBytesPerPicDenom: 4 },
    });
    assert.equal(areHevcStructuralParamsEqual(33, spsA, spsDiffRestriction), false);
  });

  it("detects different resolutions, profiles, levels, and color transfer as structurally different", () => {
    const base = buildHevcSps({
      width: 1920,
      height: 1200,
      profileIdc: 1,
      tierFlag: 0,
      levelIdc: 123,
      colorTransfer: 1,
    });
    const diffRes = buildHevcSps({
      width: 1728,
      height: 1080,
      profileIdc: 1,
      tierFlag: 0,
      levelIdc: 123,
      colorTransfer: 1,
    });
    const diffProfile = buildHevcSps({
      width: 1920,
      height: 1200,
      profileIdc: 2,
      tierFlag: 0,
      levelIdc: 123,
      colorTransfer: 1,
    });
    const diffLevel = buildHevcSps({
      width: 1920,
      height: 1200,
      profileIdc: 1,
      tierFlag: 0,
      levelIdc: 150,
      colorTransfer: 1,
    });
    const diffColor = buildHevcSps({
      width: 1920,
      height: 1200,
      profileIdc: 1,
      tierFlag: 0,
      levelIdc: 123,
      colorTransfer: 13,
    });

    assert.equal(areHevcStructuralParamsEqual(33, base, diffRes), false);
    assert.equal(areHevcStructuralParamsEqual(33, base, diffProfile), false);
    assert.equal(areHevcStructuralParamsEqual(33, base, diffLevel), false);
    assert.equal(areHevcStructuralParamsEqual(33, base, diffColor), false);
  });

  it("prevents VideoDecoder teardown storm on HEVC tier/HRD updates and mid-GOP PPS updates", () => {
    const origDecoder = (globalThis as Record<string, unknown>).VideoDecoder;
    const origChunk = (globalThis as Record<string, unknown>).EncodedVideoChunk;
    let configureCalls = 0;
    let closeCalls = 0;

    class MockEncodedVideoChunk {
      type: string;
      timestamp: number;
      data: Uint8Array;
      constructor(init: { type: string; timestamp: number; data: Uint8Array }) {
        this.type = init.type;
        this.timestamp = init.timestamp;
        this.data = init.data;
      }
    }

    class MockVideoDecoder {
      state = "unconfigured";
      decodeQueueSize = 0;
      configure() {
        configureCalls++;
        this.state = "configured";
      }
      decode() {
        // no-op
      }
      close() {
        closeCalls++;
        this.state = "closed";
      }
    }

    (globalThis as Record<string, unknown>).VideoDecoder = MockVideoDecoder;
    (globalThis as Record<string, unknown>).EncodedVideoChunk = MockEncodedVideoChunk;

    try {
      const dec = new HardwareH264StreamDecoder(
        "avc1.42e01e",
        () => {},
        () => {},
        () => {},
        "prefer-hardware",
        "hvc1.1.6.L120.B0"
      );
      const pps1 = new Uint8Array([(34 << 1), 0x01, 0xc0, 0x73, 0xc0, 0x4c, 0x90]);
      const pps2 = new Uint8Array([(34 << 1), 0x01, 0xc0, 0x73, 0xc0, 0x55, 0x90]);
      const idrSlice = new Uint8Array([(19 << 1), 0x01, 0xaf, 0x01, 0x02]);
      const pSlice = new Uint8Array([(1 << 1), 0x01, 0xd0, 0x03, 0x04]);

      const vps1 = buildHevcVps({
        tierFlag: 0,
        levelIdc: 123,
        timing: {
          numUnitsInTick: 1,
          timeScale: 60,
          hrd: {
            bitRateScale: 2,
            cpbSizeScale: 3,
            bitRateValueMinus1: 10000,
            cpbSizeValueMinus1: 20000,
          },
        },
      });
      const sps1 = buildHevcSps({
        width: 1920,
        height: 1200,
        tierFlag: 0,
        levelIdc: 123,
        vuiTiming: {
          numUnitsInTick: 1,
          timeScale: 60,
          hrd: {
            bitRateScale: 2,
            cpbSizeScale: 3,
            bitRateValueMinus1: 10000,
            cpbSizeValueMinus1: 20000,
          },
        },
      });
      const vps2 = buildHevcVps({
        tierFlag: 1,
        levelIdc: 123,
        timing: {
          numUnitsInTick: 1,
          timeScale: 60,
          hrd: {
            bitRateScale: 4,
            cpbSizeScale: 5,
            bitRateValueMinus1: 88888,
            cpbSizeValueMinus1: 160000,
          },
        },
      });
      const sps2 = buildHevcSps({
        width: 1920,
        height: 1200,
        tierFlag: 1,
        levelIdc: 123,
        vuiTiming: {
          numUnitsInTick: 1,
          timeScale: 60,
          hrd: {
            bitRateScale: 4,
            cpbSizeScale: 5,
            bitRateValueMinus1: 88888,
            cpbSizeValueMinus1: 160000,
          },
        },
      });

      // Frame 1: Initial IDR configures decoder once.
      dec.decodePacket(makeAnnexBPacket([vps1, sps1, pps1, idrSlice], 1, 1920, 1200, true));
      assert.equal(configureCalls, 1);
      assert.equal(closeCalls, 0);

      // Frame 2: Non-IDR with dynamic tier + HRD bitrate update AND mid-GOP PPS change -> ZERO teardown!
      dec.decodePacket(makeAnnexBPacket([vps2, sps2, pps2, pSlice], 2, 1920, 1200, false));
      assert.equal(configureCalls, 1);
      assert.equal(closeCalls, 0);

      // Frame 3: Keyframe with only tier + HRD bitrate update -> ZERO teardown!
      dec.decodePacket(makeAnnexBPacket([vps2, sps2, pps1, idrSlice], 3, 1920, 1200, true));
      assert.equal(configureCalls, 1);
      assert.equal(closeCalls, 0);

      // Frame 4: Real resolution change (1920x1200 -> 1728x1080) -> MUST reconfigure!
      const spsResChange = buildHevcSps({
        width: 1728,
        height: 1080,
        tierFlag: 0,
        levelIdc: 123,
      });
      dec.decodePacket(makeAnnexBPacket([vps1, spsResChange, pps1, idrSlice], 4, 1728, 1080, true));
      assert.equal(configureCalls, 2);
      assert.equal(closeCalls, 1);

      dec.dispose();
    } finally {
      (globalThis as Record<string, unknown>).VideoDecoder = origDecoder;
      (globalThis as Record<string, unknown>).EncodedVideoChunk = origChunk;
    }
  });
});

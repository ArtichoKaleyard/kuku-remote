interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): asserts value;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  type ActiveVideoCodecKind,
  getMaxInFlightHwDecodes,
  HardwareH264StreamDecoder,
  LIVE_H264_PACKET_MAGIC,
  parseDualYuv444Packet,
  reconstructYuv444RgbaCpu,
} from "./h264Decoder.ts";

function buildAnnexBPacket(
  seq: number,
  isKey: boolean,
  nalus: number[][]
): ArrayBuffer {
  const annexBParts: number[] = [];
  for (const nalu of nalus) {
    annexBParts.push(0x00, 0x00, 0x00, 0x01, ...nalu);
  }
  const buf = new ArrayBuffer(20 + annexBParts.length);
  const dv = new DataView(buf);
  dv.setUint32(0, LIVE_H264_PACKET_MAGIC, true);
  dv.setUint32(4, 1920, true);
  dv.setUint32(8, 1080, true);
  dv.setUint32(12, seq, true);
  dv.setUint32(16, isKey ? 1 : 0, true);
  new Uint8Array(buf, 20).set(annexBParts);
  return buf;
}

interface MockDecodedChunkRecord {
  type: EncodedVideoChunkType;
  timestamp: number;
  bytes: Uint8Array;
}

function installWebCodecsMock() {
  const prevDecoder = (globalThis as Record<string, unknown>).VideoDecoder;
  const prevChunk = (globalThis as Record<string, unknown>).EncodedVideoChunk;
  const instances: MockVideoDecoder[] = [];

  class MockEncodedVideoChunk {
    public type: EncodedVideoChunkType;
    public timestamp: number;
    public data: Uint8Array;

    constructor(init: EncodedVideoChunkInit) {
      this.type = init.type;
      this.timestamp = init.timestamp;
      const src = init.data as Uint8Array;
      this.data = new Uint8Array(src);
    }
  }

  class MockVideoDecoder {
    public state: CodecState = "unconfigured";
    public decodeQueueSize = 0;
    public fedChunks: MockDecodedChunkRecord[] = [];
    public lastConfig: VideoDecoderConfig | null = null;
    private outputCb: (vf: VideoFrame) => void;
    private errorCb: (err: DOMException) => void;
    private queueTs: number[] = [];

    constructor(init: VideoDecoderInit) {
      this.outputCb = init.output;
      this.errorCb = init.error;
      instances.push(this);
    }

    triggerError(err: Error): void {
      this.errorCb(err as unknown as DOMException);
    }

    configure(config: VideoDecoderConfig): void {
      this.lastConfig = config;
      this.state = "configured";
    }

    decode(chunk: MockEncodedVideoChunk): void {
      this.decodeQueueSize += 1;
      this.queueTs.push(chunk.timestamp);
      this.fedChunks.push({
        type: chunk.type,
        timestamp: chunk.timestamp,
        bytes: new Uint8Array(chunk.data),
      });
    }

    emitNextOutput(): void {
      const ts = this.queueTs.shift();
      assert.ok(ts !== undefined, "expected queued chunk to emit");
      this.decodeQueueSize = Math.max(0, this.decodeQueueSize - 1);
      const fakeFrame = {
        timestamp: ts,
        displayWidth: 1920,
        displayHeight: 1080,
        codedWidth: 1920,
        codedHeight: 1080,
        close: () => {},
      } as unknown as VideoFrame;
      this.outputCb(fakeFrame);
    }

    close(): void {
      this.state = "closed";
    }
  }

  Object.defineProperty(globalThis, "EncodedVideoChunk", {
    configurable: true,
    writable: true,
    value: MockEncodedVideoChunk,
  });
  Object.defineProperty(globalThis, "VideoDecoder", {
    configurable: true,
    writable: true,
    value: MockVideoDecoder,
  });

  return {
    instances,
    restore: () => {
      if (prevDecoder === undefined) {
        delete (globalThis as Record<string, unknown>).VideoDecoder;
      } else {
        Object.defineProperty(globalThis, "VideoDecoder", {
          configurable: true,
          writable: true,
          value: prevDecoder,
        });
      }
      if (prevChunk === undefined) {
        delete (globalThis as Record<string, unknown>).EncodedVideoChunk;
      } else {
        Object.defineProperty(globalThis, "EncodedVideoChunk", {
          configurable: true,
          writable: true,
          value: prevChunk,
        });
      }
    },
  };
}

await describe("HardwareH264StreamDecoder", async () => {
  await it("clones pendingChunks bytes so consecutive parseAnnexBToAvc calls never overwrite queued chunks", () => {
    const mock = installWebCodecsMock();
    try {
      const sps = [0x67, 0x42, 0xe0, 0x28];
      const pps = [0x68, 0xce, 0x38, 0x80];
      const idrSlice = [0x65, 0x88, 0x84, 0x21];
      const p2 = [0x41, 0x21, 0x22];
      const p3 = [0x41, 0x31, 0x32];
      const p4 = [0x41, 0x41, 0x42];
      const p5 = [0x41, 0xaa, 0xbb, 0xcc, 0xdd];
      const p6 = [0x41, 0x11, 0x22, 0x33, 0x44, 0x55];

      const decoder = new HardwareH264StreamDecoder(
        "avc1.42e028",
        (vf) => vf.close(),
        () => {},
        () => {}
      );

      // Fill in-flight hardware decode queue up to Desktop max depth (2)
      decoder.decodePacket(buildAnnexBPacket(1, true, [sps, pps, idrSlice]));
      decoder.decodePacket(buildAnnexBPacket(2, false, [p2]));

      // Now qSize === 2: seq 3..6 enter pendingChunks.
      // Parsing seq 6 overwrites sharedAvccScratch; seq 5 must retain its own cloned bytes.
      decoder.decodePacket(buildAnnexBPacket(3, false, [p3]));
      decoder.decodePacket(buildAnnexBPacket(4, false, [p4]));
      decoder.decodePacket(buildAnnexBPacket(5, false, [p5]));
      decoder.decodePacket(buildAnnexBPacket(6, false, [p6]));

      assert.equal(mock.instances.length, 1);
      const dec = mock.instances[0];
      assert.equal(getMaxInFlightHwDecodes(), 2);
      assert.equal(dec.fedChunks.length, 2);

      // Drain outputs 1..4 so pendingChunks 3..6 are submitted to VideoDecoder.decode()
      for (let i = 0; i < 4; i++) {
        dec.emitNextOutput();
      }
      assert.equal(dec.fedChunks.length, 6);

      assert.deepEqual(
        Array.from(dec.fedChunks[4].bytes),
        [0x00, 0x00, 0x00, p5.length, ...p5],
        "queued pending chunk 5 must keep its original AVCC bytes after seq 6 parsed"
      );
      assert.deepEqual(
        Array.from(dec.fedChunks[5].bytes),
        [0x00, 0x00, 0x00, p6.length, ...p6],
        "queued pending chunk 6 must carry its own AVCC bytes"
      );

      decoder.dispose();
    } finally {
      mock.restore();
    }
  });

  await it("uses in-flight depth 2 on desktop and 4 on Android user agents", () => {
    const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        writable: true,
        value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
      });
      assert.equal(getMaxInFlightHwDecodes(), 2);

      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        writable: true,
        value: { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)" },
      });
      assert.equal(getMaxInFlightHwDecodes(), 4);
    } finally {
      if (prevNavDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavDesc);
      }
    }
  });

  await it("caps decodeMs on sparse frames with interFeedGapMs >= 150 while preserving real latency on steady cadence", () => {
    const mock = installWebCodecsMock();
    const origNow = performance.now.bind(performance);
    let nowMs = 1_000;
    performance.now = () => nowMs;

    try {
      const sps = [0x67, 0x42, 0xe0, 0x28];
      const pps = [0x68, 0xce, 0x38, 0x80];
      const idrSlice = [0x65, 0x88, 0x84, 0x21];
      const pFrame = [0x41, 0x9a, 0x01, 0x02];
      const reportedDecodeMs: Array<{ seq: number; decodeMs: number }> = [];

      const decoder = new HardwareH264StreamDecoder(
        "avc1.42e028",
        (vf, _w, _h, seq, decodeMs) => {
          reportedDecodeMs.push({ seq, decodeMs });
          vf.close();
        },
        () => {},
        () => {}
      );

      // Initial IDR frame decoded in 3ms
      decoder.decodePacket(buildAnnexBPacket(1, true, [sps, pps, idrSlice]));
      const dec = mock.instances[0];
      nowMs = 1_003;
      dec.emitNextOutput();

      // Sparse frame after 200ms idle (interFeedGapMs = 200 >= 150, queueAtFeed = 0),
      // held in 1-frame DPB for 120ms (> 80ms) before output
      nowMs = 1_200;
      decoder.decodePacket(buildAnnexBPacket(2, false, [pFrame]));
      nowMs = 1_320;
      dec.emitNextOutput();

      // Steady frame (interFeedGapMs = 16ms < 150) taking 95ms should NOT be capped
      nowMs = 1_336;
      // Wait: lastFeedAtMs was 1_200, so 1_336 - 1_200 = 136ms (< 150ms)
      decoder.decodePacket(buildAnnexBPacket(3, false, [pFrame]));
      nowMs = 1_431;
      dec.emitNextOutput();

      assert.deepEqual(reportedDecodeMs, [
        { seq: 1, decodeMs: 3 },
        { seq: 2, decodeMs: 32 },
        { seq: 3, decodeMs: 95 },
      ]);

      decoder.dispose();
    } finally {
      performance.now = origNow;
      mock.restore();
    }
  });

  await it("parseDualYuv444Packet unpacks [main_len: u32 LE][main_annex_b][aux_annex_b] and rejects malformed inputs", () => {
    assert.equal(parseDualYuv444Packet(new Uint8Array(0)), null);
    assert.equal(parseDualYuv444Packet(new Uint8Array(5)), null);

    // Zero main length or overflowing main length must be rejected
    const zeroMain = new Uint8Array([0, 0, 0, 0, 0xaa, 0xbb]);
    assert.equal(parseDualYuv444Packet(zeroMain), null);

    const noAux = new Uint8Array(8);
    new DataView(noAux.buffer).setUint32(0, 4, true);
    assert.equal(parseDualYuv444Packet(noAux), null);

    const mainBytes = [0x00, 0x00, 0x00, 0x01, 0x65, 0x11];
    const auxBytes = [0x00, 0x00, 0x00, 0x01, 0x65, 0x22, 0x33];
    const pkt = new Uint8Array(4 + mainBytes.length + auxBytes.length);
    new DataView(pkt.buffer).setUint32(0, mainBytes.length, true);
    pkt.set(mainBytes, 4);
    pkt.set(auxBytes, 4 + mainBytes.length);

    const parsed = parseDualYuv444Packet(pkt);
    assert.ok(parsed !== null);
    assert.deepEqual(Array.from(parsed.mainAnnexB), mainBytes);
    assert.deepEqual(Array.from(parsed.auxAnnexB), auxBytes);
  });

  await it("reconstructYuv444RgbaCpu roundtrips 1px red-on-dark-green BT.709 Video Range with maxDiff <= 2", () => {
    const w = 4;
    const h = 4;
    // Background dark green (0, 128, 0) with a 1px pure red pixel (255, 0, 0) at (1, 0)
    const srcRgba = new Uint8Array(w * h * 4);
    for (let p = 0; p < w * h; p++) {
      srcRgba[p * 4] = 0;
      srcRgba[p * 4 + 1] = 128;
      srcRgba[p * 4 + 2] = 0;
      srcRgba[p * 4 + 3] = 255;
    }
    const redIdx = (0 * w + 1) * 4;
    srcRgba[redIdx] = 255;
    srcRgba[redIdx + 1] = 0;
    srcRgba[redIdx + 2] = 0;

    // Encode exact BT.709 Video-Range into dual NV12 matching h264_vt::rgba_to_dual_nv12
    const rgbToBt709 = (r: number, g: number, b: number): [number, number, number] => {
      const y = Math.min(235, Math.max(16, ((11966 * r + 40254 * g + 4064 * b + 32768) >> 16) + 16));
      const u = Math.min(240, Math.max(16, ((-6595 * r - 22189 * g + 28784 * b + 32768) >> 16) + 128));
      const v = Math.min(240, Math.max(16, ((28784 * r - 26145 * g - 2639 * b + 32768) >> 16) + 128));
      return [y, u, v];
    };

    const ySize = w * h;
    const hw = w / 2;
    const hh = h / 2;
    const mainY = new Uint8Array(ySize);
    const mainUv = new Uint8Array(ySize / 2);
    const auxY = new Uint8Array(ySize);
    const auxUv = new Uint8Array(ySize / 2);

    for (let j = 0; j < hh; j++) {
      for (let i = 0; i < hw; i++) {
        const px00 = (2 * j * w + 2 * i) * 4;
        const px01 = (2 * j * w + 2 * i + 1) * 4;
        const px10 = ((2 * j + 1) * w + 2 * i) * 4;
        const px11 = ((2 * j + 1) * w + 2 * i + 1) * 4;
        const [y00, u00, v00] = rgbToBt709(srcRgba[px00], srcRgba[px00 + 1], srcRgba[px00 + 2]);
        const [y01, u01, v01] = rgbToBt709(srcRgba[px01], srcRgba[px01 + 1], srcRgba[px01 + 2]);
        const [y10, u10, v10] = rgbToBt709(srcRgba[px10], srcRgba[px10 + 1], srcRgba[px10 + 2]);
        const [y11, u11, v11] = rgbToBt709(srcRgba[px11], srcRgba[px11 + 1], srcRgba[px11 + 2]);

        mainY[2 * j * w + 2 * i] = y00;
        mainY[2 * j * w + 2 * i + 1] = y01;
        mainY[(2 * j + 1) * w + 2 * i] = y10;
        mainY[(2 * j + 1) * w + 2 * i + 1] = y11;

        mainUv[j * w + 2 * i] = u00;
        mainUv[j * w + 2 * i + 1] = v00;

        auxY[2 * j * w + i] = u01;
        auxY[2 * j * w + hw + i] = v01;
        auxY[(2 * j + 1) * w + i] = u11;
        auxY[(2 * j + 1) * w + hw + i] = v11;

        auxUv[j * w + 2 * i] = u10;
        auxUv[j * w + 2 * i + 1] = v10;
      }
    }

    const outRgba = reconstructYuv444RgbaCpu(
      w,
      h,
      { y: mainY, yStride: w, u: mainUv, uStride: w, v: new Uint8Array(0), vStride: 0, uvInterleaved: true },
      { y: auxY, yStride: w, u: auxUv, uStride: w, v: new Uint8Array(0), vStride: 0, uvInterleaved: true }
    );

    let maxDiff = 0;
    for (let idx = 0; idx < srcRgba.length; idx++) {
      const diff = Math.abs(outRgba[idx] - srcRgba[idx]);
      if (diff > maxDiff) maxDiff = diff;
    }
    assert.ok(maxDiff <= 2, `expected BT.709 4:4:4 roundtrip maxDiff <= 2, got ${maxDiff}`);
    // Specifically verify the 1px red pixel at (1, 0) did NOT bleed chroma from green neighbors
    assert.ok(outRgba[redIdx] >= 253, `expected crisp red R >= 253, got ${outRgba[redIdx]}`);
    assert.ok(outRgba[redIdx + 1] <= 2, `expected crisp red G <= 2, got ${outRgba[redIdx + 1]}`);
    assert.ok(outRgba[redIdx + 2] <= 2, `expected crisp red B <= 2, got ${outRgba[redIdx + 2]}`);
  });

  await it("pairs main and aux VideoDecoders by timestamp, closes both VideoFrames, and updates isLiveYuv444", async () => {
    const prevDecoder = (globalThis as Record<string, unknown>).VideoDecoder;
    const prevChunk = (globalThis as Record<string, unknown>).EncodedVideoChunk;
    const instances: Array<{
      emitNv12: (yFill: number, uvFill: number) => { closed: () => boolean };
    }> = [];

    class MockEncodedVideoChunk {
      public type: EncodedVideoChunkType;
      public timestamp: number;
      public data: Uint8Array;
      constructor(init: EncodedVideoChunkInit) {
        this.type = init.type;
        this.timestamp = init.timestamp;
        this.data = new Uint8Array(init.data as Uint8Array);
      }
    }

    class PairedMockVideoDecoder {
      public state: CodecState = "unconfigured";
      public decodeQueueSize = 0;
      private outputCb: (vf: VideoFrame) => void;
      private queueTs: number[] = [];

      constructor(init: VideoDecoderInit) {
        this.outputCb = init.output;
        instances.push(this);
      }

      configure(_config: VideoDecoderConfig): void {
        this.state = "configured";
      }

      decode(chunk: MockEncodedVideoChunk): void {
        this.decodeQueueSize += 1;
        this.queueTs.push(chunk.timestamp);
      }

      emitNv12(yFill: number, uvFill: number): { closed: () => boolean } {
        const ts = this.queueTs.shift();
        assert.ok(ts !== undefined, "expected queued chunk");
        this.decodeQueueSize = Math.max(0, this.decodeQueueSize - 1);
        let closed = false;
        const nv12 = new Uint8Array(4 * 4 + (4 * 4) / 2);
        nv12.fill(yFill, 0, 16);
        nv12.fill(uvFill, 16);
        const vf = {
          timestamp: ts,
          format: "NV12",
          displayWidth: 4,
          displayHeight: 4,
          codedWidth: 4,
          codedHeight: 4,
          visibleRect: { x: 0, y: 0, width: 4, height: 4 },
          allocationSize: () => nv12.byteLength,
          copyTo: async (dest: Uint8Array) => {
            dest.set(nv12, 0);
            return [
              { offset: 0, stride: 4 },
              { offset: 16, stride: 4 },
            ];
          },
          close: () => {
            closed = true;
          },
        } as unknown as VideoFrame;
        this.outputCb(vf);
        return { closed: () => closed };
      }

      close(): void {
        this.state = "closed";
      }
    }

    Object.defineProperty(globalThis, "EncodedVideoChunk", {
      configurable: true,
      writable: true,
      value: MockEncodedVideoChunk,
    });
    Object.defineProperty(globalThis, "VideoDecoder", {
      configurable: true,
      writable: true,
      value: PairedMockVideoDecoder,
    });

    try {
      const sps = [0x67, 0x42, 0xe0, 0x28];
      const pps = [0x68, 0xce, 0x38, 0x80];
      const idrMain = [0x65, 0x88, 0x84, 0x21];
      const idrAux = [0x65, 0x99, 0x01, 0x02];
      const buildUnit = (nalus: number[][]): number[] => {
        const out: number[] = [];
        for (const n of nalus) out.push(0, 0, 0, 1, ...n);
        return out;
      };
      const mainAnnexB = buildUnit([sps, pps, idrMain]);
      const auxAnnexB = buildUnit([sps, pps, idrAux]);
      const pktBuf = new ArrayBuffer(20 + 4 + mainAnnexB.length + auxAnnexB.length);
      const dv = new DataView(pktBuf);
      dv.setUint32(0, LIVE_H264_PACKET_MAGIC, true);
      dv.setUint32(4, 4, true);
      dv.setUint32(8, 4, true);
      dv.setUint32(12, 1, true);
      dv.setUint32(16, 1 | 4, true); // keyframe + yuv444 (0x04)
      dv.setUint32(20, mainAnnexB.length, true);
      const u8 = new Uint8Array(pktBuf);
      u8.set(mainAnnexB, 24);
      u8.set(auxAnnexB, 24 + mainAnnexB.length);

      const states: boolean[] = [];
      let receivedPlanes: { hasAux: boolean; mainY0: number; auxY0: number } | null = null;
      const decoder = new HardwareH264StreamDecoder(
        "avc1.42e028",
        (vf) => vf.close(),
        () => {},
        () => {}
      );
      decoder.onYuv444StateChange = (active) => states.push(active);
      decoder.onYuv444Frame = (planes) => {
        receivedPlanes = {
          hasAux: planes.aux !== null,
          mainY0: planes.main.y[0],
          auxY0: planes.aux ? planes.aux.y[0] : -1,
        };
      };

      assert.equal(decoder.isLiveYuv444(), false);
      decoder.decodePacket(pktBuf);
      assert.equal(instances.length, 2, "expected paired main + aux VideoDecoders");

      // Emit aux slightly before main (out-of-order async completion)
      const auxHandle = instances[1].emitNv12(200, 111);
      const mainHandle = instances[0].emitNv12(80, 128);
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(auxHandle.closed(), true, "aux VideoFrame must be closed immediately");
      assert.equal(mainHandle.closed(), true, "main VideoFrame must be closed immediately");
      assert.equal(decoder.isLiveYuv444(), true);
      assert.deepEqual(states, [true]);
      assert.deepEqual(receivedPlanes, { hasAux: true, mainY0: 80, auxY0: 200 });

      // Transitioning back to non-444 packet must turn off live YUV444 state
      decoder.decodePacket(buildAnnexBPacket(2, false, [[0x41, 0x21, 0x22]]));
      assert.equal(decoder.isLiveYuv444(), false);
      assert.deepEqual(states, [true, false]);

      decoder.dispose();
    } finally {
      if (prevDecoder === undefined) {
        delete (globalThis as Record<string, unknown>).VideoDecoder;
      } else {
        Object.defineProperty(globalThis, "VideoDecoder", {
          configurable: true,
          writable: true,
          value: prevDecoder,
        });
      }
      if (prevChunk === undefined) {
        delete (globalThis as Record<string, unknown>).EncodedVideoChunk;
      } else {
        Object.defineProperty(globalThis, "EncodedVideoChunk", {
          configurable: true,
          writable: true,
          value: prevChunk,
        });
      }
    }
  });

  await it("decodes AV1 (flags = 1 | 8) without description and emits onActiveCodecChange('av1')", () => {
    const mock = installWebCodecsMock();
    try {
      const av1Obu = [0x12, 0x00, 0x0a, 0x0f, 0xaa, 0xbb, 0xcc];
      const buf = new ArrayBuffer(20 + av1Obu.length);
      const dv = new DataView(buf);
      dv.setUint32(0, LIVE_H264_PACKET_MAGIC, true);
      dv.setUint32(4, 1920, true);
      dv.setUint32(8, 1080, true);
      dv.setUint32(12, 1, true);
      dv.setUint32(16, 1 | 8, true); // keyframe + AV1
      new Uint8Array(buf, 20).set(av1Obu);

      const emittedCodecs: ActiveVideoCodecKind[] = [];
      const decoder = new HardwareH264StreamDecoder(
        "avc1.42e028",
        (vf) => vf.close(),
        () => {},
        () => {},
        "prefer-hardware",
        null,
        undefined,
        {
          av1Codec: "av01.0.08M.08",
          onActiveCodecChange: (codec) => emittedCodecs.push(codec),
        }
      );

      decoder.decodePacket(buf);
      assert.equal(mock.instances.length, 1);
      const dec = mock.instances[0];
      assert.ok(dec.lastConfig?.codec.startsWith("av01."), `expected av01.* codec, got ${dec.lastConfig?.codec}`);
      assert.equal(dec.lastConfig?.description, undefined, "AV1 must not attach avcC/hvcC description");
      assert.equal(dec.fedChunks.length, 1);
      assert.equal(dec.fedChunks[0].type, "key");
      assert.deepEqual(Array.from(dec.fedChunks[0].bytes), av1Obu);

      dec.emitNextOutput();
      assert.deepEqual(emittedCodecs, ["av1"]);
      decoder.dispose();
    } finally {
      mock.restore();
    }
  });

  await it("decodes VP9 (flags = 1 | 16) without description and emits onActiveCodecChange('vp9')", () => {
    const mock = installWebCodecsMock();
    try {
      const vp9Payload = [0x82, 0x49, 0x83, 0x42, 0x00, 0x77, 0x88];
      const buf = new ArrayBuffer(20 + vp9Payload.length);
      const dv = new DataView(buf);
      dv.setUint32(0, LIVE_H264_PACKET_MAGIC, true);
      dv.setUint32(4, 1920, true);
      dv.setUint32(8, 1080, true);
      dv.setUint32(12, 1, true);
      dv.setUint32(16, 1 | 16, true); // keyframe + VP9
      new Uint8Array(buf, 20).set(vp9Payload);

      const emittedCodecs: ActiveVideoCodecKind[] = [];
      const decoder = new HardwareH264StreamDecoder(
        "avc1.42e028",
        (vf) => vf.close(),
        () => {},
        () => {},
        "prefer-hardware",
        null,
        undefined,
        {
          vp9Codec: "vp09.00.31.08",
          onActiveCodecChange: (codec) => emittedCodecs.push(codec),
        }
      );

      decoder.decodePacket(buf);
      assert.equal(mock.instances.length, 1);
      const dec = mock.instances[0];
      assert.ok(dec.lastConfig?.codec.startsWith("vp09."), `expected vp09.* codec, got ${dec.lastConfig?.codec}`);
      assert.equal(dec.lastConfig?.description, undefined, "VP9 must not attach avcC/hvcC description");
      assert.equal(dec.fedChunks.length, 1);
      assert.equal(dec.fedChunks[0].type, "key");
      assert.deepEqual(Array.from(dec.fedChunks[0].bytes), vp9Payload);

      dec.emitNextOutput();
      assert.deepEqual(emittedCodecs, ["vp9"]);
      decoder.dispose();
    } finally {
      mock.restore();
    }
  });

  await it("reenableAltCodec('av1') clears av1Disabled so explicit re-selection decodes AV1 again", () => {
    const mock = installWebCodecsMock();
    try {
      const av1Obu = [0x0a, 0x03, 0x01, 0x02, 0x03, 0x32, 0x02, 0xaa, 0xbb];
      const makeAv1Pkt = (seq: number) => {
        const buf = new ArrayBuffer(20 + av1Obu.length);
        const dv = new DataView(buf);
        dv.setUint32(0, LIVE_H264_PACKET_MAGIC, true);
        dv.setUint32(4, 1920, true);
        dv.setUint32(8, 1080, true);
        dv.setUint32(12, seq, true);
        dv.setUint32(16, 1 | 8, true); // keyframe + AV1
        new Uint8Array(buf, 20).set(av1Obu);
        return buf;
      };
      const fallbacks: string[] = [];
      const emittedCodecs: ActiveVideoCodecKind[] = [];
      const decoder = new HardwareH264StreamDecoder(
        "avc1.42e028",
        (vf) => vf.close(),
        () => {},
        () => {},
        "prefer-hardware",
        null,
        undefined,
        {
          av1Codec: "av01.0.08M.08",
          onActiveCodecChange: (codec) => emittedCodecs.push(codec),
          onCodecFallback: (kind) => fallbacks.push(kind),
        }
      );

      decoder.decodePacket(makeAv1Pkt(1));
      assert.equal(mock.instances.length, 1);
      // Trigger two AV1 decoder errors to demote AV1.
      mock.instances[0].triggerError(new Error("av1 decode fail 1"));
      decoder.decodePacket(makeAv1Pkt(2));
      mock.instances[1].triggerError(new Error("av1 decode fail 2"));
      assert.deepEqual(fallbacks, ["av1"]);

      // Demoted AV1 frame triggers fallback callback without spinning up a decoder.
      const instancesBefore = mock.instances.length;
      decoder.decodePacket(makeAv1Pkt(3));
      assert.equal(mock.instances.length, instancesBefore);

      // Re-enabling AV1 clears the demotion and decodes normally again.
      decoder.reenableAltCodec("av1");
      decoder.resetForResubscribe();
      decoder.decodePacket(makeAv1Pkt(4));
      assert.equal(mock.instances.length, instancesBefore + 1);
      mock.instances[mock.instances.length - 1].emitNextOutput();
      assert.deepEqual(emittedCodecs, ["av1"]);
      decoder.dispose();
    } finally {
      mock.restore();
    }
  });
});

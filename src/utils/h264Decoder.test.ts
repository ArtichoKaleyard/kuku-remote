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
  HardwareH264StreamDecoder,
  LIVE_H264_PACKET_MAGIC,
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

      // Fill in-flight hardware decode queue up to MAX_IN_FLIGHT_HW_DECODES (4)
      decoder.decodePacket(buildAnnexBPacket(1, true, [sps, pps, idrSlice]));
      decoder.decodePacket(buildAnnexBPacket(2, false, [p2]));
      decoder.decodePacket(buildAnnexBPacket(3, false, [p3]));
      decoder.decodePacket(buildAnnexBPacket(4, false, [p4]));

      // Now qSize === 4: seq 5 and seq 6 enter pendingChunks.
      // Parsing seq 6 overwrites sharedAvccScratch; seq 5 must retain its own cloned bytes.
      decoder.decodePacket(buildAnnexBPacket(5, false, [p5]));
      decoder.decodePacket(buildAnnexBPacket(6, false, [p6]));

      assert.equal(mock.instances.length, 1);
      const dec = mock.instances[0];
      assert.equal(dec.fedChunks.length, 4);

      // Drain outputs 1..4 so pendingChunks 5 and 6 are submitted to VideoDecoder.decode()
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
});

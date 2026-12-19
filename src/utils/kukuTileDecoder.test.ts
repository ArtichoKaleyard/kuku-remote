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
  EXT_ID_GFX_CURSOR_BITMAP_V1,
  EXT_ID_GFX_TILE_PATCH_BATCH_V1,
  HybridTileWatermarkTracker,
  KukuCursorBitmapLruCache,
  KukuTileDecoder,
  LIVE_TILE_PATCH_MAGIC,
  decompressLz4RawBlock,
  encodeRgbaToPngDataUrl,
  parseLiveCursorBitmapPacket,
  parseLiveTilePatchPacket,
} from "./kukuTileDecoder.ts";

function buildLz4LiteralBlock(literals: Uint8Array): Uint8Array {
  const out: number[] = [];
  if (literals.length < 15) {
    out.push(literals.length << 4);
  } else {
    out.push(0xf0);
    let rem = literals.length - 15;
    while (rem >= 255) {
      out.push(255);
      rem -= 255;
    }
    out.push(rem);
  }
  for (const b of literals) out.push(b);
  return new Uint8Array(out);
}

void describe("kukuTileDecoder", () => {
  void it("decodes Solid opaque 64x64 tile in 4 bytes", () => {
    const dec = new KukuTileDecoder();
    const pkt = new Uint8Array([0b00_000_0_0_1, 30, 40, 50]);
    const info = dec.decode(pkt);
    assert.ok(info !== null);
    assert.equal(info.width, 64);
    assert.equal(info.height, 64);
    assert.equal(info.mode, 0);
    assert.equal(info.hasAlpha, false);
    assert.equal(info.rgba.byteLength, 64 * 64 * 4);
    assert.deepEqual(Array.from(info.rgba.subarray(0, 8)), [30, 40, 50, 255, 30, 40, 50, 255]);
  });

  void it("decodes BiLevel 64x64 uncompressed and LZ4-compressed tiles", () => {
    const dec = new KukuTileDecoder();
    const idx = new Uint8Array(512);
    idx[0] = 0b0000_0101;
    const raw = new Uint8Array(1 + 6 + idx.length);
    raw[0] = (1 << 3) | 1;
    raw.set([10, 20, 30, 200, 210, 220], 1);
    raw.set(idx, 7);
    const infoRaw = dec.decode(raw);
    assert.ok(infoRaw !== null);
    assert.equal(infoRaw.mode, 1);
    assert.deepEqual(Array.from(infoRaw.rgba.subarray(0, 16)), [
      200, 210, 220, 255, 10, 20, 30, 255, 200, 210, 220, 255, 10, 20, 30, 255,
    ]);

    // LZ4 compressed using a match repeating 0x00 bytes (1 lit + (4 + 15 + 255 + 237) match = 512 bytes)
    const lz4Match = new Uint8Array([0x1f, 0x00, 0x01, 0x00, 0xff, 0xed]);
    const decomp = new Uint8Array(512);
    assert.equal(decompressLz4RawBlock(lz4Match, decomp, 512), 512);
    assert.equal(decomp[0], 0);
    assert.equal(decomp[511], 0);
    const comp = new Uint8Array(1 + 6 + lz4Match.length);
    comp[0] = (1 << 3) | (1 << 1) | 1;
    comp.set([10, 20, 30, 200, 210, 220], 1);
    comp.set(lz4Match, 7);
    const infoComp = dec.decode(comp);
    assert.ok(infoComp !== null);
    assert.equal(infoComp.compressed, true);
    assert.equal(infoComp.rgba[0], 10);
    assert.equal(infoComp.rgba[3], 255);
  });

  void it("decodes Palette4, Palette16, Palette256, and non-64x64 edge tile 64x56", () => {
    const dec = new KukuTileDecoder();

    const p4 = new Uint8Array([
      2 << 3,
      3,
      0,
      3,
      1, 2, 3,
      4, 5, 6,
      7, 8, 9,
      10, 11, 12,
      0b11_10_01_00,
    ]);
    const r4 = dec.decode(p4);
    assert.ok(r4 !== null);
    assert.equal(r4.mode, 2);
    assert.equal(r4.width, 4);
    assert.equal(r4.height, 1);
    assert.deepEqual(Array.from(r4.rgba), [
      1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255,
    ]);

    const p16Header = [3 << 3, 63, 55, 4];
    const p16Pal = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4];
    const p16Idx = new Uint8Array((64 * 56) / 2);
    p16Idx[0] = 0x42;
    const p16 = new Uint8Array(p16Header.length + p16Pal.length + p16Idx.length);
    p16.set(p16Header, 0);
    p16.set(p16Pal, p16Header.length);
    p16.set(p16Idx, p16Header.length + p16Pal.length);
    const r16 = dec.decode(p16);
    assert.ok(r16 !== null);
    assert.equal(r16.width, 64);
    assert.equal(r16.height, 56);
    assert.deepEqual(Array.from(r16.rgba.subarray(0, 8)), [2, 2, 2, 255, 4, 4, 4, 255]);

    const p256 = new Uint8Array(3 + 1 + 17 * 3 + 17);
    p256[0] = 4 << 3;
    p256[1] = 16;
    p256[2] = 0;
    p256[3] = 16;
    for (let i = 0; i < 17; i++) {
      p256[4 + i * 3] = i;
      p256[4 + i * 3 + 1] = i * 2;
      p256[4 + i * 3 + 2] = i * 3;
      p256[4 + 17 * 3 + i] = i;
    }
    const r256 = dec.decode(p256);
    assert.ok(r256 !== null);
    assert.equal(r256.mode, 4);
    assert.deepEqual(Array.from(r256.rgba.subarray(16 * 4, 17 * 4)), [16, 32, 48, 255]);
  });

  void it("decodes QoiLz4 honoring initial [0,0,0,255] run and rejects uninit index on opaque", () => {
    const dec = new KukuTileDecoder();
    const qoiRun = new Uint8Array([0xc1]);
    const lz4 = buildLz4LiteralBlock(qoiRun);
    const pkt = new Uint8Array([
      (5 << 3) | (1 << 1),
      1,
      0,
      qoiRun.length,
      0,
      ...lz4,
    ]);
    const info = dec.decode(pkt);
    assert.ok(info !== null);
    assert.equal(info.mode, 5);
    assert.deepEqual(Array.from(info.rgba), [0, 0, 0, 255, 0, 0, 0, 255]);

    const bad = new Uint8Array([5 << 3, 0, 0, 0x00]);
    assert.equal(dec.decode(bad), null);

    const rawAlpha = new Uint8Array([(6 << 3) | (1 << 2), 0, 0, 12, 34, 56, 78]);
    const infoRaw = dec.decode(rawAlpha);
    assert.ok(infoRaw !== null);
    assert.deepEqual(Array.from(infoRaw.rgba), [12, 34, 56, 78]);
  });

  void it("rejects malformed headers and parses TilePatchBatch wire packet", () => {
    const dec = new KukuTileDecoder();
    assert.equal(dec.decode(new Uint8Array([])), null);
    assert.equal(dec.decode(new Uint8Array([0b01_000_0_0_1, 0, 0, 0])), null);
    assert.equal(dec.decode(new Uint8Array([0b00_111_0_0_1, 0, 0, 0])), null);
    assert.equal(dec.decode(new Uint8Array([0b00_000_0_1_1, 0, 0, 0])), null);

    const tile = new Uint8Array([0b00_000_0_0_1, 9, 8, 7]);
    const buf = new ArrayBuffer(8 + 14 + 4 + tile.length);
    const dv = new DataView(buf);
    dv.setUint32(0, LIVE_TILE_PATCH_MAGIC, true);
    dv.setUint16(4, EXT_ID_GFX_TILE_PATCH_BATCH_V1, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, 0, true);
    dv.setUint32(10, 42, true);
    dv.setUint16(14, 1920, true);
    dv.setUint16(16, 1080, true);
    dv.setUint16(18, 0, true);
    dv.setUint16(20, 1, true);
    dv.setUint8(22, 3);
    dv.setUint8(23, 5);
    dv.setUint16(24, tile.length, true);
    new Uint8Array(buf, 26).set(tile);

    const parsed = parseLiveTilePatchPacket(buf);
    assert.ok(parsed !== null);
    assert.equal(parsed.refFrameSeq, 42);
    assert.equal(parsed.canvasW, 1920);
    assert.equal(parsed.patches.length, 1);
    assert.equal(parsed.patches[0].gridX, 3);
    assert.equal(parsed.patches[0].gridY, 5);
  });

  void it("enforces per-tile sequence watermark and tracks sharp coverage", () => {
    const wm = new HybridTileWatermarkTracker();
    wm.onVideoFrame(128, 64, 10, true);
    assert.equal(wm.getSharpCoveragePct(), 0);

    const mask = new Uint8Array([0b0000_0010]);
    wm.onVideoFrame(128, 64, 12, false, 2, mask);

    assert.equal(wm.shouldApplyTile(128, 64, 1, 0, 11), false);
    assert.equal(wm.shouldApplyTile(128, 64, 0, 0, 10), true);
    assert.equal(wm.getSharpCoveragePct(), 50);
    assert.equal(wm.shouldApplyTile(128, 64, 1, 0, 12), true);
    assert.equal(wm.getSharpCoveragePct(), 100);
    assert.equal(wm.shouldApplyTile(64, 64, 0, 0, 999), false);
  });

  void it("survives 20 consecutive hot-toggle cycles resetting and re-seeding watermarks", () => {
    const wm = new HybridTileWatermarkTracker();
    for (let cycle = 1; cycle <= 20; cycle++) {
      wm.reset();
      assert.equal(wm.getSharpCoveragePct(), 0);
      wm.onVideoFrame(128, 64, cycle * 10, true);
      assert.equal(wm.shouldApplyTile(128, 64, 0, 0, cycle * 10 - 1), false);
      assert.equal(wm.shouldApplyTile(128, 64, 0, 0, cycle * 10), true);
      assert.equal(wm.getSharpCoveragePct(), 50);
      assert.equal(wm.shouldApplyTile(128, 64, 1, 0, cycle * 10), true);
      assert.equal(wm.getSharpCoveragePct(), 100);
    }
  });

  void it("parses EXT_ID_GFX_CURSOR_BITMAP_V1, encodes PNG data URL, and enforces 32-entry LRU", () => {
    const buildCursorPkt = (hashLow: number, r: number, g: number, b: number): ArrayBuffer => {
      // Non-64x64 2x2 Solid RGBA tile (flags = 0b00_000_0_0_0, w-1=1, h-1=1, r, g, b)
      const tile = new Uint8Array([0x00, 1, 1, r, g, b]);
      const buf = new ArrayBuffer(28 + tile.length);
      const dv = new DataView(buf);
      dv.setUint32(0, LIVE_TILE_PATCH_MAGIC, true);
      dv.setUint16(4, EXT_ID_GFX_CURSOR_BITMAP_V1, true);
      dv.setUint16(6, 0, true);
      dv.setUint16(8, 0, true); // source_id
      dv.setUint32(10, hashLow >>> 0, true); // shape_hash low u32
      dv.setUint32(14, 0, true); // shape_hash high u32
      dv.setUint16(18, 0x8001, true); // hot_x = 1 with relative hint bit
      dv.setUint16(20, 1, true); // hot_y = 1
      dv.setUint16(22, 2, true); // width
      dv.setUint16(24, 2, true); // height
      dv.setUint16(26, tile.length, true);
      new Uint8Array(buf, 28).set(tile);
      return buf;
    };

    const url = encodeRgbaToPngDataUrl(2, 2, new Uint8Array(16).fill(255));
    assert.ok(url.startsWith("data:image/png;base64,"));

    const cache = new KukuCursorBitmapLruCache(32);
    const p1 = parseLiveCursorBitmapPacket(buildCursorPkt(1, 10, 20, 30));
    assert.ok(p1 !== null);
    assert.equal(p1.hotX, 1);
    assert.equal(p1.hotY, 1);
    assert.equal(p1.relativeHint, true);
    const css1 = cache.resolveCssCursor(p1);
    assert.ok(css1 !== null && css1.startsWith('url("data:image/png;base64,') && css1.endsWith(") 1 1, auto"));

    for (let i = 2; i <= 32; i++) {
      const pi = parseLiveCursorBitmapPacket(buildCursorPkt(i, i, 0, 0));
      assert.ok(pi !== null);
      assert.ok(cache.resolveCssCursor(pi) !== null);
    }
    assert.equal(cache.size, 32);

    // Touch hash 1 so hash 2 becomes the LRU victim.
    assert.equal(cache.resolveCssCursor(p1), css1);

    for (let i = 33; i <= 36; i++) {
      const pi = parseLiveCursorBitmapPacket(buildCursorPkt(i, i, 50, 0));
      assert.ok(pi !== null);
      assert.ok(cache.resolveCssCursor(pi) !== null);
    }
    assert.equal(cache.size, 32);
    assert.equal(cache.has(p1.shapeHashHex), true);
    const p2 = parseLiveCursorBitmapPacket(buildCursorPkt(2, 2, 0, 0));
    assert.ok(p2 !== null);
    assert.equal(cache.has(p2.shapeHashHex), false);
    cache.dispose();
  });

  void it("delegates decode to attached WASM accelerator and disposes cleanly", () => {
    const dec = new KukuTileDecoder();
    assert.equal(dec.isWasmAccelerated(), false);
    let calls = 0;
    let disposedCount = 0;
    const fakeRgba = new Uint8ClampedArray(64 * 64 * 4).fill(9);
    dec.attachWasmAccelerator({
      decode: () => {
        calls++;
        return {
          width: 64,
          height: 64,
          mode: 0,
          hasAlpha: false,
          compressed: false,
          rgba: fakeRgba,
        };
      },
      dispose: () => {
        disposedCount++;
      },
    });
    assert.equal(dec.isWasmAccelerated(), true);
    const out = dec.decode(new Uint8Array([0b00_000_0_0_1, 1, 2, 3]));
    assert.ok(out !== null);
    assert.equal(calls, 1);
    assert.equal(out.rgba, fakeRgba);
    dec.dispose();
    assert.equal(dec.isWasmAccelerated(), false);
    assert.equal(disposedCount, 1);
  });

  void it("auto-attaches WASM accelerator when registerWasmFactory resolves after requestWasmAcceleration", async () => {
    KukuTileDecoder.registerWasmFactory(null);
    const dec = new KukuTileDecoder();
    let calls = 0;
    const fakeRgba = new Uint8ClampedArray(64 * 64 * 4).fill(42);
    const fakeU8 = new Uint8Array(fakeRgba.buffer);

    try {
      // Simulate session requesting WASM acceleration before dynamic import finishes.
      dec.requestWasmAcceleration();
      assert.equal(dec.isWasmAccelerated(), false);

      KukuTileDecoder.registerWasmFactory(async () => ({
        decode: () => {
          calls++;
          return {
            width: 64,
            height: 64,
            mode: 0,
            hasAlpha: false,
            compressed: false,
            rgba: fakeRgba,
            rgbaU8: fakeU8,
          };
        },
        dispose: () => {},
      }));

      // Flush microtask queue so the registered factory promise resolves.
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

      assert.equal(dec.isWasmAccelerated(), true);
      const out = dec.decode(new Uint8Array([0b00_000_0_0_1, 1, 2, 3]));
      assert.ok(out !== null);
      assert.equal(calls, 1);
      assert.equal(out.rgba, fakeRgba);
      assert.equal(out.rgbaU8, fakeU8);
    } finally {
      dec.dispose();
      KukuTileDecoder.registerWasmFactory(null);
    }
  });
});

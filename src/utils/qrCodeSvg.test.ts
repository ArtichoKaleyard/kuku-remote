import jsQR from "jsqr";
import { buildQrSvgPath, encodeQrMatrix } from "./qrCodeSvg.ts";

interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): asserts value;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

function rasterizeMatrixWithQuietZone(
  matrix: boolean[][],
  quietModules: number,
  pxPerModule: number
): { data: Uint8ClampedArray; width: number; height: number } {
  const totalModules = matrix.length + quietModules * 2;
  const side = totalModules * pxPerModule;
  const data = new Uint8ClampedArray(side * side * 4);
  data.fill(255);
  for (let my = 0; my < matrix.length; my++) {
    for (let mx = 0; mx < matrix.length; mx++) {
      if (!matrix[my][mx]) continue;
      const startX = (mx + quietModules) * pxPerModule;
      const startY = (my + quietModules) * pxPerModule;
      for (let py = 0; py < pxPerModule; py++) {
        for (let px = 0; px < pxPerModule; px++) {
          const offset = ((startY + py) * side + (startX + px)) * 4;
          data[offset] = 17;
          data[offset + 1] = 24;
          data[offset + 2] = 39;
          data[offset + 3] = 255;
        }
      }
    }
  }
  return { data, width: side, height: side };
}

await describe("qrCodeSvg + jsQR round-trip & ISO 4-module quiet zone", async () => {
  await it("encodes compact Web QR login URI as low-density QR (<=33x33) with 4-module quiet zone and decodes via jsQR", () => {
    const compactUri =
      "kukuremote://qrlogin?id=1&dev=w&os=web&cid=qr_70e0d57ebd464d2eb80e070bf9deb6";
    const matrix = encodeQrMatrix(compactUri);
    assert.ok(matrix.length <= 33, `expected <=33x33 matrix, got ${matrix.length}`);

    const svg = buildQrSvgPath(matrix);
    assert.equal(svg.viewBoxSize, matrix.length + 8);
    assert.ok(svg.pathData.startsWith("M4,4h1v1h-1z"));

    const raster = rasterizeMatrixWithQuietZone(matrix, 4, 6);
    const decoded = jsQR(raster.data, raster.width, raster.height, {
      inversionAttempts: "attemptBoth",
    });
    assert.equal(decoded?.data, compactUri);
  });

  await it("decodes dense Version 12 (65x65) legacy QR URI cleanly at 1:1 ROI resolution", () => {
    const legacyUri =
      "kukuremote://qrlogin?v=1&id=qr_70e0d57ebd464d2eb80e070bf9deb63f" +
      "&n=0123456789abcdef0123456789abcdef&dev=web-8f12a3b4c5d6e7f8" +
      "&name=KuKu%20Web%20Controller%20(Chrome)&os=web" +
      "&pk=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" +
      "&lan=&cid=qr_70e0d57ebd464d2eb80e070bf9deb63f" +
      "&cloud=https%3A%2F%2Fcontrol-remote.kukuvm.com";
    const matrix = encodeQrMatrix(legacyUri);
    assert.equal(matrix.length, 65);

    const raster = rasterizeMatrixWithQuietZone(matrix, 4, 6);
    const decoded = jsQR(raster.data, raster.width, raster.height, {
      inversionAttempts: "attemptBoth",
    });
    assert.equal(decoded?.data, legacyUri);
  });
});

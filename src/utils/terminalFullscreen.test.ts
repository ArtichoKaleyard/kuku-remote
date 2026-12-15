interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  ok(value: unknown, message?: string): void;
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  TERMINAL_FONT_SIZE_MAX_PX,
  TERMINAL_FONT_SIZE_MIN_PX,
  buildTermuxExtraKeyRows,
  clampTerminalFontSize,
  shouldOpenTermuxDrawerSwipe,
  terminalLineHeightPx,
} from "./terminalFullscreen.ts";

describe("terminalFullscreen", () => {
  it("clamps font sizes into [10, 22] in 0.5px steps and computes line height", () => {
    assert.equal(clampTerminalFontSize(6, true), TERMINAL_FONT_SIZE_MIN_PX);
    assert.equal(clampTerminalFontSize(40, false), TERMINAL_FONT_SIZE_MAX_PX);
    assert.equal(clampTerminalFontSize(14.3, true), 14.5);
    assert.equal(clampTerminalFontSize(Number.NaN, true), 13);
    assert.equal(clampTerminalFontSize(0, false), 13.5);
    assert.equal(terminalLineHeightPx(13), 18);
    assert.equal(terminalLineHeightPx(16), 22);
  });

  it("detects Termux left-edge drawer swipe and rejects scroll or center drags", () => {
    assert.equal(shouldOpenTermuxDrawerSwipe(12, 64, 8), true);
    assert.equal(shouldOpenTermuxDrawerSwipe(28, 52, -15), true);
    assert.equal(shouldOpenTermuxDrawerSwipe(48, 80, 0), false);
    assert.equal(shouldOpenTermuxDrawerSwipe(10, 40, 0), false);
    assert.equal(shouldOpenTermuxDrawerSwipe(10, 60, 50), false);
    assert.equal(shouldOpenTermuxDrawerSwipe(10, 54, 40), false);
  });

  it("builds standard and application-cursor Termux 2-row extra keys", () => {
    const [r1Normal, r2Normal] = buildTermuxExtraKeyRows(false);
    assert.equal(r1Normal.length, 7);
    assert.equal(r2Normal.length, 7);
    assert.equal(r1Normal[0]?.seq, "\x1b");
    assert.equal(r1Normal[4]?.seq, "\x1b[A");
    assert.equal(r2Normal[1]?.modifier, "ctrl");
    assert.equal(r2Normal[2]?.modifier, "alt");
    assert.equal(r2Normal[4]?.seq, "\x1b[B");

    const [r1App, r2App] = buildTermuxExtraKeyRows(true);
    assert.equal(r1App[4]?.seq, "\x1bOA");
    assert.equal(r2App[3]?.seq, "\x1bOD");
    assert.equal(r2App[4]?.seq, "\x1bOB");
    assert.equal(r2App[5]?.seq, "\x1bOC");
  });
});

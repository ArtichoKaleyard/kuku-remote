interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import { terminalMouseAction } from "./terminalMouse.ts";

function gesture(platform: string | undefined, selected: boolean, button = 0, shiftKey = false, altKey = false) {
  return ["mousedown", "mouseup", "click"].map(type =>
    terminalMouseAction(platform, { type, button, shiftKey, altKey }, selected)
  );
}

describe("terminal mouse reporting", () => {
  it("keeps a macOS primary drag local and reports an ordinary click once", () => {
    assert.deepEqual(gesture("macos", true), [null, null, null]);
    assert.deepEqual(gesture("macos", false), [null, null, "click"]);
  });

  it("keeps immediate press and release outside the native macOS client", () => {
    for (const platform of ["windows", "linux", "android", "ios", "ohos", "web", undefined]) {
      assert.deepEqual(gesture(platform, false), ["press", "release", null]);
    }
  });

  it("preserves middle and secondary clicks on macOS", () => {
    for (const button of [1, 2]) {
      assert.deepEqual(gesture("macos", false, button), ["press", "release", null]);
    }
  });

  it("leaves Shift and Alt gestures local", () => {
    for (const platform of ["macos", "linux"]) {
      assert.deepEqual(gesture(platform, false, 0, true), [null, null, null]);
      assert.deepEqual(gesture(platform, false, 0, false, true), [null, null, null]);
    }
  });
});

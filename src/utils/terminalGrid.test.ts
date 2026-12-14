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

import { terminalGridSize } from "./terminalGrid.ts";
import { VtClientEngine } from "./vtClientEngine.ts";

const style = {
  paddingLeft: "12px", paddingRight: "12px", paddingTop: "8px", paddingBottom: "8px",
  lineHeight: "19px",
};

describe("terminal viewport", () => {
  it("counts only fully visible cells in each pane", () => {
    assert.deepEqual(terminalGridSize({ width: 664, height: 396 }, style, 8),
      { cols: 80, rows: 20, pxW: 640, pxH: 380 });
    assert.equal(terminalGridSize({ width: 663.9, height: 395.9 }, style, 8)?.rows, 19);
    assert.equal(terminalGridSize({ width: 663.9, height: 395.9 }, style, 8)?.cols, 79);
    assert.equal(terminalGridSize({ width: 320, height: 135 }, { ...style, lineHeight: "17px" }, 7)?.rows, 7);
    assert.equal(terminalGridSize({ width: 0, height: 0 }, style, 8), null);
  });

  for (const alternate of [false, true]) {
    it("preserves the Bash prompt and scrollback when shrinking " + (alternate ? "inside a TUI" : "at the prompt"), () => {
      const vt = new VtClientEngine(80, 10);
      vt.feedText(Array.from({ length: 9 }, (_, i) => i + "\r\n").join("") + "$ test");
      if (alternate) vt.feedText("\x1b[?1049hTUI");
      vt.resize(80, 6);
      if (alternate) vt.feedText("\x1b[?1049l");
      vt.feedText("!");
      const lines = (offset: number) => vt.getViewportSpans(offset, false)
        .map(row => row.map(span => span.text).join("").trimEnd());
      assert.equal(vt.cursorRow, 5);
      assert.equal(vt.scrollbackLength(), 4);
      assert.deepEqual(lines(0), ["4", "5", "6", "7", "8", "$ test!"]);
      assert.equal(lines(4)[0], "0");
    });
  }

  it("does not push the prompt up when there are spare blank lines", () => {
    const vt = new VtClientEngine(80, 10);
    vt.feedText("hello\r\n$ ");
    vt.resize(80, 6);
    assert.equal(vt.cursorRow, 1);
    assert.equal(vt.scrollbackLength(), 0);
  });
});

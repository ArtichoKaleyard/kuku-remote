interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  compactTransportBadgeLabel,
  resolveDesktopStageBarLayout,
} from "./desktopStageBarLayout.ts";

describe("desktopStageBarLayout responsive presets", () => {
  it("defaults to wide when viewportWidth <= 0", () => {
    const layout = resolveDesktopStageBarLayout(0, 1, true);
    assert.equal(layout.tier, "wide");
    assert.equal(layout.isCompact, false);
    assert.equal(layout.useShortTransportLabel, false);
    assert.equal(layout.showHudSpeed, true);
    assert.equal(layout.showElapsedTimer, true);
  });

  it("selects wide at 1600px", () => {
    const layout = resolveDesktopStageBarLayout(1600, 1, true);
    assert.equal(layout.tier, "wide");
    assert.equal(layout.isCompact, false);
    assert.equal(layout.useShortTransportLabel, false);
    assert.equal(layout.showHudInline, true);
    assert.equal(layout.showHudRes, true);
    assert.equal(layout.showHudSpeed, true);
    assert.equal(layout.showElapsedTimer, true);
    assert.equal(layout.showTabDisplayBadge, true);
    assert.equal(layout.showUserChipText, true);
  });

  it("selects medium at 1240px macOS single tab", () => {
    const layout = resolveDesktopStageBarLayout(1240, 1, true);
    assert.equal(layout.tier, "medium");
    assert.equal(layout.isCompact, false);
    assert.equal(layout.useShortTransportLabel, true);
    assert.equal(layout.showHudInline, true);
    assert.equal(layout.showHudRes, true);
    assert.equal(layout.showHudSpeed, false);
    assert.equal(layout.showElapsedTimer, false);
    assert.equal(layout.showTabDisplayBadge, true);
    assert.equal(layout.showUserChipText, true);
  });

  it("tightens from medium to narrow with multiple tabs", () => {
    const layout = resolveDesktopStageBarLayout(1240, 3, true);
    assert.equal(layout.tier, "narrow");
    assert.equal(layout.isCompact, false);
    assert.equal(layout.useShortTransportLabel, true);
    assert.equal(layout.showHudInline, true);
    assert.equal(layout.showHudRes, false);
    assert.equal(layout.showHudSpeed, false);
    assert.equal(layout.showElapsedTimer, false);
    assert.equal(layout.showTabDisplayBadge, false);
    assert.equal(layout.showUserChipText, false);
  });

  it("selects narrow at 980px", () => {
    const layout = resolveDesktopStageBarLayout(980, 1, false);
    assert.equal(layout.tier, "narrow");
    assert.equal(layout.isCompact, false);
    assert.equal(layout.showHudInline, true);
    assert.equal(layout.showHudRes, false);
    assert.equal(layout.showUserChipText, false);
  });

  it("selects compact at 760px and 600px", () => {
    for (const w of [760, 600]) {
      const layout = resolveDesktopStageBarLayout(w, 1, false);
      assert.equal(layout.tier, "compact");
      assert.equal(layout.isCompact, true);
      assert.equal(layout.useShortTransportLabel, true);
      assert.equal(layout.showHudInline, false);
      assert.equal(layout.showHudRes, false);
      assert.equal(layout.showHudSpeed, false);
      assert.equal(layout.showElapsedTimer, false);
      assert.equal(layout.showTabDisplayBadge, false);
      assert.equal(layout.showUserChipText, false);
    }
  });

  it("keeps primary segment cleanly in zh-CN and English", () => {
    assert.equal(
      compactTransportBadgeLabel("\u5c40\u57df\u7f51 P2P \u00b7 \u540c\u5b50\u7f51 \u00b7 UDP \u00b7 \u4e0d\u52a0\u5bc6"),
      "\u5c40\u57df\u7f51 P2P"
    );
    assert.equal(
      compactTransportBadgeLabel("LAN Direct · UDP · Unencrypted"),
      "LAN Direct"
    );
    assert.equal(compactTransportBadgeLabel("Official Relay"), "Official Relay");
  });
});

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
  OVERLAY_BAR_MOUSE_LEAVE_DELAY_MS,
  shouldDismissStageOverlayOnPointerDown,
} from "./stageOverlayDismiss.ts";

await describe("shouldDismissStageOverlayOnPointerDown", async () => {
  await it("gives overlay bar mouseleave a generous grace delay (>=600ms)", () => {
    assert.equal(OVERLAY_BAR_MOUSE_LEAVE_DELAY_MS >= 600, true);
  });
  await it("keeps control panel open on second click of nested Radix select trigger (target=html)", () => {
    assert.equal(
      shouldDismissStageOverlayOnPointerDown({
        insideBar: false,
        insidePullTab: false,
        insideFb: false,
        insideSelectMenu: false,
        insideRadixPortal: false,
        hasOpenNestedPortal: true,
      }),
      false
    );
  });

  await it("dismisses control panel on outside click when no nested portal is open", () => {
    assert.equal(
      shouldDismissStageOverlayOnPointerDown({
        insideBar: false,
        insidePullTab: false,
        insideFb: false,
        insideSelectMenu: false,
        insideRadixPortal: false,
        hasOpenNestedPortal: false,
      }),
      true
    );
  });

  await it("keeps control panel open when clicking inside bar, pull tab, floating ball, select menu, or radix portal", () => {
    const base = {
      insideBar: false,
      insidePullTab: false,
      insideFb: false,
      insideSelectMenu: false,
      insideRadixPortal: false,
      hasOpenNestedPortal: false,
    };
    for (const key of [
      "insideBar",
      "insidePullTab",
      "insideFb",
      "insideSelectMenu",
      "insideRadixPortal",
    ] as const) {
      assert.equal(shouldDismissStageOverlayOnPointerDown({ ...base, [key]: true }), false);
    }
  });
});

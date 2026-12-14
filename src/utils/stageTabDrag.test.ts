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

import {
  computeReorderInsertIndex,
  hasCrossedDragThreshold,
  reorderTabList,
  shouldDetachDraggedTab,
  TAB_DRAG_START_DISTANCE_PX,
  TAB_TEAR_OFF_TOP_DELTA_PX,
  TAB_TEAR_OFF_VERTICAL_DELTA_PX,
} from "./stageTabDrag.ts";

void describe("stageTabDrag utilities", () => {
  void it("detects drag threshold at 6px Euclidean distance", () => {
    assert.equal(TAB_DRAG_START_DISTANCE_PX, 6);
    assert.equal(TAB_TEAR_OFF_VERTICAL_DELTA_PX, 38);
    assert.equal(TAB_TEAR_OFF_TOP_DELTA_PX, 26);

    assert.equal(hasCrossedDragThreshold(100, 20, 100, 20), false);
    assert.equal(hasCrossedDragThreshold(100, 20, 105, 20), false);
    assert.equal(hasCrossedDragThreshold(100, 20, 106, 20), true);
    assert.equal(hasCrossedDragThreshold(100, 20, 100, 26), true);
    assert.equal(hasCrossedDragThreshold(100, 20, 104, 24), false); // hypot ~5.65
    assert.equal(hasCrossedDragThreshold(100, 20, 105, 24), true); // hypot ~6.40
    assert.equal(hasCrossedDragThreshold(Number.NaN, 20, 110, 20), false);
  });

  void it("determines tear-off detach when crossing vertical or horizontal bounds or empty track", () => {
    const trackRect = { left: 100, right: 500, top: 0, bottom: 38, width: 400, height: 38 };

    // Inside track and within vertical thresholds -> stay in strip
    assert.equal(
      shouldDetachDraggedTab({ startX: 200, startY: 18, curX: 280, curY: 56, trackRect }),
      false
    );
    assert.equal(
      shouldDetachDraggedTab({ startX: 200, startY: 30, curX: 200, curY: 4, trackRect }),
      false
    );

    // Pulled downward > 38px -> tear off
    assert.equal(
      shouldDetachDraggedTab({ startX: 200, startY: 18, curX: 200, curY: 57, trackRect }),
      true
    );

    // Pulled upward > 26px -> tear off
    assert.equal(
      shouldDetachDraggedTab({ startX: 200, startY: 30, curX: 200, curY: 3, trackRect }),
      true
    );

    // Pulled horizontally well outside trackRect -> tear off
    assert.equal(
      shouldDetachDraggedTab({ startX: 120, startY: 18, curX: 64, curY: 18, trackRect }),
      false
    );
    assert.equal(
      shouldDetachDraggedTab({ startX: 120, startY: 18, curX: 63, curY: 18, trackRect }),
      true
    );
    assert.equal(
      shouldDetachDraggedTab({ startX: 480, startY: 18, curX: 537, curY: 18, trackRect }),
      true
    );

    // Missing or zero-width track -> tear off
    assert.equal(
      shouldDetachDraggedTab({ startX: 100, startY: 18, curX: 100, curY: 18, trackRect: null }),
      true
    );
    assert.equal(
      shouldDetachDraggedTab({
        startX: 100,
        startY: 18,
        curX: 100,
        curY: 18,
        trackRect: { left: 100, right: 100, width: 0 },
      }),
      true
    );
  });

  void it("computes midpoint-based reorder insert index cleanly in both directions", () => {
    const rects = [
      { left: 0, right: 100 }, // mid 50
      { left: 104, right: 204 }, // mid 154
      { left: 208, right: 308 }, // mid 258
    ];

    // Dragging tab 0 rightwards
    assert.equal(computeReorderInsertIndex(30, rects, 0), 0);
    assert.equal(computeReorderInsertIndex(140, rects, 0), 0);
    assert.equal(computeReorderInsertIndex(154, rects, 0), 1);
    assert.equal(computeReorderInsertIndex(220, rects, 0), 1);
    assert.equal(computeReorderInsertIndex(270, rects, 0), 2);

    // Dragging tab 2 leftwards
    assert.equal(computeReorderInsertIndex(280, rects, 2), 2);
    assert.equal(computeReorderInsertIndex(180, rects, 2), 2);
    assert.equal(computeReorderInsertIndex(140, rects, 2), 1);
    assert.equal(computeReorderInsertIndex(40, rects, 2), 0);

    // Dragging middle tab 1
    assert.equal(computeReorderInsertIndex(45, rects, 1), 0);
    assert.equal(computeReorderInsertIndex(150, rects, 1), 1);
    assert.equal(computeReorderInsertIndex(265, rects, 1), 2);

    // Single tab or empty list
    assert.equal(computeReorderInsertIndex(50, [{ left: 0, right: 100 }], 0), 0);
    assert.equal(computeReorderInsertIndex(50, [], 0), 0);
  });

  void it("reorders tab arrays immutably without mutating input", () => {
    const original = ["host-a", "host-b", "host-c", "host-d"];
    assert.deepEqual(reorderTabList(original, 0, 2), ["host-b", "host-c", "host-a", "host-d"]);
    assert.deepEqual(reorderTabList(original, 3, 1), ["host-a", "host-d", "host-b", "host-c"]);
    assert.deepEqual(reorderTabList(original, 1, 1), ["host-a", "host-b", "host-c", "host-d"]);
    assert.deepEqual(reorderTabList(original, -1, 2), ["host-a", "host-b", "host-c", "host-d"]);
    assert.deepEqual(reorderTabList(original, 0, 99), ["host-a", "host-b", "host-c", "host-d"]);
    assert.deepEqual(original, ["host-a", "host-b", "host-c", "host-d"]);
  });
});

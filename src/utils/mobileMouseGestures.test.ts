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

export {};

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

// Minimal browser globals for MobileMouseGestures timer & DPR calls in Node tests.
type TimerEntry = { fn: () => void; at: number };
let nextTimerId = 1;
let nowMock = 0;
const timers = new Map<number, TimerEntry>();
const g = globalThis as unknown as {
  window?: {
    devicePixelRatio: number;
    setTimeout: (fn: () => void, ms?: number) => number;
    clearTimeout: (id?: number) => void;
  };
};
g.window = {
  devicePixelRatio: 1,
  setTimeout(fn: () => void, ms = 0) {
    const id = nextTimerId++;
    timers.set(id, { fn, at: nowMock + ms });
    return id;
  },
  clearTimeout(id?: number) {
    if (id !== undefined) timers.delete(id);
  },
};

function advanceTimersTo(targetMs: number) {
  nowMock = targetMs;
  for (const [id, entry] of [...timers.entries()]) {
    if (entry.at <= targetMs) {
      timers.delete(id);
      entry.fn();
    }
  }
}

const {
  MobileMouseGestures,
  encodeWheelGesturePhaseFlags,
  resolveFloatingWheelStripTapDy,
  shouldSendRemoteWheelPacket,
} = await import("./mobileMouseGestures.ts");
const { normalizeMobileLongPressAction, loadStageShortcutPreferences } = await import(
  "./stageViewportPreferences.ts"
);

function makeHarness(
  mode: "touch" | "trackpad",
  longPressAction?: "right_click" | "drag"
) {
  let cursor = { x: 0.5, y: 0.5 };
  const events: Array<{ x: number; y: number; buttons: number; dragging: boolean }> = [];
  const wheels: Array<{ dx: number; dy: number; phase?: string }> = [];
  const feedbacks: Array<string | null> = [];
  const surface = {
    mode,
    longPressAction,
    readOnly: false,
    mainButton: 1,
    shortSide: 390,
    held: () => 0,
    cursor: () => cursor,
    project: (p: { x: number; y: number }) => ({ x: p.x / 1000, y: p.y / 1000 }),
    offset: (dx: number, dy: number) => {
      cursor = { x: cursor.x + dx / 1000, y: cursor.y + dy / 1000 };
      return cursor;
    },
    pointer: (p: { x: number; y: number }, buttons: number, dragging: boolean) => {
      cursor = p;
      events.push({ x: p.x, y: p.y, buttons, dragging });
    },
    wheel: (dx: number, dy: number, phase?: string) => {
      wheels.push({ dx, dy, phase });
    },
    canPan: false,
    pan: () => {},
    pinch: () => {},
    reveal: () => {},
    commit: () => {},
    feedback: (s: "drag" | "scroll" | "right" | null) => {
      feedbacks.push(s);
    },
    beforeRightClick: () => {},
  };
  return { surface, events, wheels, feedbacks };
}

describe("mobileMouseGestures long-press configurability & handoff", () => {
  it("defaults mobileLongPressAction preference to right_click and normalizes values", () => {
    assert.equal(loadStageShortcutPreferences().mobileLongPressAction, "right_click");
    assert.equal(normalizeMobileLongPressAction(undefined), "right_click");
    assert.equal(normalizeMobileLongPressAction("bogus"), "right_click");
    assert.equal(normalizeMobileLongPressAction("drag"), "drag");
  });

  it("triggers right-click on long press by default without emitting a left click on lift", () => {
    nowMock = 0;
    timers.clear();
    const gestures = new MobileMouseGestures();
    const { surface, events, feedbacks } = makeHarness("touch", "right_click");

    gestures.handle("down", { id: 1, x: 200, y: 300, time: 0 }, surface);
    advanceTimersTo(400);
    assert.ok(events.some((e) => e.buttons === 2));
    assert.ok(feedbacks.includes("right"));

    const countAtHold = events.length;
    gestures.handle("up", { id: 1, x: 200, y: 300, time: 420 }, surface);
    assert.equal(
      events.slice(countAtHold).some((e) => e.buttons === 1),
      false,
      "lifting after long-press right-click must not emit a left click"
    );
  });

  it("supports double-tap-and-drag when longPressAction is right_click", () => {
    nowMock = 0;
    timers.clear();
    const gestures = new MobileMouseGestures();
    const { surface, events } = makeHarness("trackpad", "right_click");

    // Quick first tap
    gestures.handle("down", { id: 1, x: 300, y: 300, time: 0 }, surface);
    gestures.handle("up", { id: 1, x: 300, y: 300, time: 50 }, surface);
    advanceTimersTo(130);

    // Quick second tap followed by drag movement
    gestures.handle("down", { id: 2, x: 302, y: 302, time: 140 }, surface);
    gestures.handle("move", { id: 2, x: 340, y: 310, time: 180 }, surface);
    assert.ok(events.some((e) => e.buttons === 1 && e.dragging));

    gestures.handle("up", { id: 2, x: 360, y: 310, time: 230 }, surface);
    assert.equal(events[events.length - 1]?.buttons, 0);
  });

  it("triggers hold-to-drag on long press when longPressAction is set to drag", () => {
    nowMock = 0;
    timers.clear();
    const gestures = new MobileMouseGestures();
    const { surface, events, feedbacks } = makeHarness("touch", "drag");

    gestures.handle("down", { id: 1, x: 400, y: 400, time: 0 }, surface);
    advanceTimersTo(310);
    assert.ok(events.some((e) => e.buttons === 1 && e.dragging));
    assert.ok(feedbacks.includes("drag"));

    gestures.handle("move", { id: 1, x: 520, y: 420, time: 350 }, surface);
    assert.equal(events[events.length - 1]?.buttons, 1);

    gestures.handle("up", { id: 1, x: 520, y: 420, time: 400 }, surface);
    assert.equal(events[events.length - 1]?.buttons, 0);
  });

  it("keeps two-finger scrolling active across single-finger lift and landing", () => {
    nowMock = 0;
    timers.clear();
    const gestures = new MobileMouseGestures();
    const { surface, wheels } = makeHarness("touch", "right_click");

    gestures.handle("down", { id: 1, x: 200, y: 500, time: 0 }, surface);
    gestures.handle("down", { id: 2, x: 240, y: 500, time: 10 }, surface);
    gestures.handle("move", { id: 1, x: 200, y: 440, time: 80 }, surface);
    gestures.handle("move", { id: 2, x: 240, y: 440, time: 80 }, surface);
    assert.ok(wheels.length > 0);

    // Lift finger 2 while keeping finger 1 parked, land finger 3, keep sliding
    gestures.handle("up", { id: 2, x: 240, y: 440, time: 120 }, surface);
    const countBeforeHandoff = wheels.length;
    gestures.handle("down", { id: 3, x: 240, y: 520, time: 150 }, surface);
    gestures.handle("move", { id: 3, x: 240, y: 460, time: 190 }, surface);
    assert.ok(wheels.length > countBeforeHandoff);
  });

  it("emits began, changed, and ended wheel phases for two-finger scroll", () => {
    nowMock = 0;
    timers.clear();
    const gestures = new MobileMouseGestures();
    const { surface, wheels } = makeHarness("touch", "right_click");

    gestures.handle("down", { id: 1, x: 200, y: 500, time: 0 }, surface);
    gestures.handle("down", { id: 2, x: 240, y: 500, time: 10 }, surface);
    assert.equal(gestures.contactCount, 2);
    gestures.handle("move", { id: 1, x: 200, y: 440, time: 80 }, surface);
    gestures.handle("move", { id: 2, x: 240, y: 440, time: 80 }, surface);
    gestures.handle("move", { id: 1, x: 200, y: 390, time: 120 }, surface);
    gestures.handle("move", { id: 2, x: 240, y: 390, time: 120 }, surface);
    gestures.handle("up", { id: 2, x: 240, y: 390, time: 150 }, surface);
    gestures.handle("move", { id: 1, x: 200, y: 340, time: 190 }, surface);
    gestures.handle("up", { id: 1, x: 200, y: 340, time: 220 }, surface);
    gestures.handle("up", { id: 1, x: 200, y: 340, time: 240 }, surface);

    assert.equal(wheels[0]?.phase, "began");
    for (let i = 1; i < wheels.length - 1; i += 1) {
      assert.equal(wheels[i]?.phase, "changed");
    }
    const last = wheels[wheels.length - 1];
    assert.deepEqual(last, { dx: 0, dy: 0, phase: "ended" });
    assert.equal(
      wheels.filter((w) => w.phase === "ended").length,
      1,
      "ended phase must emit exactly once"
    );
  });

  it("emits cancelled wheel phase exactly once on cancel or third-finger abort", () => {
    nowMock = 0;
    timers.clear();
    const gestures = new MobileMouseGestures();
    const { surface, wheels } = makeHarness("trackpad", "right_click");

    gestures.handle("down", { id: 1, x: 200, y: 500, time: 0 }, surface);
    gestures.handle("down", { id: 2, x: 240, y: 500, time: 10 }, surface);
    gestures.handle("move", { id: 1, x: 200, y: 440, time: 60 }, surface);
    gestures.handle("move", { id: 2, x: 240, y: 440, time: 60 }, surface);
    assert.equal(wheels[0]?.phase, "began");

    // Third finger down cancels active gesture and must emit cancelled exactly once.
    gestures.handle("down", { id: 3, x: 280, y: 500, time: 90 }, surface);
    gestures.cancel();

    assert.deepEqual(wheels[wheels.length - 1], { dx: 0, dy: 0, phase: "cancelled" });
    assert.equal(
      wheels.filter((w) => w.phase === "cancelled").length,
      1,
      "cancelled phase must emit exactly once"
    );
  });

  it("encodes wheel phase flags for trackpad hosts and resolves rotated tap notches", () => {
    assert.equal(encodeWheelGesturePhaseFlags("began", true), 1);
    assert.equal(encodeWheelGesturePhaseFlags("changed", true), 2);
    assert.equal(encodeWheelGesturePhaseFlags("ended", true), 3);
    assert.equal(encodeWheelGesturePhaseFlags("cancelled", true), 4);
    assert.equal(encodeWheelGesturePhaseFlags("began", false), 0);
    assert.equal(encodeWheelGesturePhaseFlags("ended", false), 0);
    assert.equal(encodeWheelGesturePhaseFlags(undefined, true), 0);

    assert.equal(shouldSendRemoteWheelPacket(0, 0, 0), false);
    assert.equal(shouldSendRemoteWheelPacket(0, 0, 3), true);
    assert.equal(shouldSendRemoteWheelPacket(0, -12, 0), true);
    assert.equal(shouldSendRemoteWheelPacket(8, 0, 0), true);

    const rect = { left: 100, top: 200, width: 40, height: 120 };
    // 0 deg: visual upper half has smaller clientY
    assert.equal(resolveFloatingWheelStripTapDy(120, 220, rect, 0), 48);
    assert.equal(resolveFloatingWheelStripTapDy(120, 300, rect, 0), -48);
    // +90 deg: visual upper half has larger clientX (-clientX is smaller)
    assert.equal(resolveFloatingWheelStripTapDy(135, 260, rect, 90), 48);
    assert.equal(resolveFloatingWheelStripTapDy(105, 260, rect, 90), -48);
    // -90 deg: visual upper half has smaller clientX
    assert.equal(resolveFloatingWheelStripTapDy(105, 260, rect, -90), 48);
    assert.equal(resolveFloatingWheelStripTapDy(135, 260, rect, -90), -48);
    // 180 deg: visual upper half has larger clientY (-clientY is smaller)
    assert.equal(resolveFloatingWheelStripTapDy(120, 300, rect, 180), 48);
    assert.equal(resolveFloatingWheelStripTapDy(120, 220, rect, 180), -48);
  });
});

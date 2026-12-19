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
  createHotUiWatchdog,
  DEFAULT_HOT_UI_WATCHDOG_RESUME_GRACE_MS,
  DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS,
  scheduleHotUiHealthConfirmation,
} from "./hotUiWatchdog.ts";

interface ScheduledTask {
  id: number;
  at: number;
  cb: () => void;
  cancelled: boolean;
}

function createFakeClock() {
  let currentMs = 0;
  let nextId = 1;
  const tasks: ScheduledTask[] = [];
  const rafCallbacks: Map<number, (ts: number) => void> = new Map();

  const setTimeoutFake = (cb: () => void, delayMs: number) => {
    const id = nextId++;
    tasks.push({
      id,
      at: currentMs + Math.max(0, delayMs),
      cb,
      cancelled: false,
    });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  const clearTimeoutFake = (handle: ReturnType<typeof setTimeout>) => {
    const id = handle as unknown as number;
    const task = tasks.find((entry) => entry.id === id);
    if (task) {
      task.cancelled = true;
    }
  };

  const requestAnimationFrameFake = (cb: FrameRequestCallback) => {
    const id = nextId++;
    rafCallbacks.set(id, cb);
    return id;
  };

  const cancelAnimationFrameFake = (id: number) => {
    rafCallbacks.delete(id);
  };

  const advanceBy = (ms: number) => {
    const targetMs = currentMs + ms;
    while (true) {
      let nextIdx = -1;
      let nextAt = targetMs + 1;
      for (let i = 0; i < tasks.length; i += 1) {
        const task = tasks[i];
        if (!task.cancelled && task.at <= targetMs && task.at < nextAt) {
          nextAt = task.at;
          nextIdx = i;
        }
      }
      if (nextIdx === -1) {
        break;
      }
      const [task] = tasks.splice(nextIdx, 1);
      currentMs = task.at;
      task.cb();
    }
    currentMs = targetMs;
  };

  const flushRaf = () => {
    const pending = Array.from(rafCallbacks.values());
    rafCallbacks.clear();
    for (const cb of pending) {
      cb(currentMs);
    }
  };

  return {
    now: () => currentMs,
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
    requestAnimationFrame: requestAnimationFrameFake,
    cancelAnimationFrame: cancelAnimationFrameFake,
    advanceBy,
    flushRaf,
    pendingTimers: () => tasks.filter((t) => !t.cancelled).length,
    pendingRafs: () => rafCallbacks.size,
  };
}

function createFakeVisibility(initialHidden: boolean) {
  let hidden = initialHidden;
  const listeners = new Set<() => void>();
  return {
    isHidden: () => hidden,
    setHidden: (next: boolean) => {
      hidden = next;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    setHiddenSilent: (next: boolean) => {
      hidden = next;
    },
    onVisibilityChange: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    listenerCount: () => listeners.size,
  };
}

void describe("createHotUiWatchdog", () => {
  void it("does not time out while launched hidden and arms full budget on visible", () => {
    const clock = createFakeClock();
    const visibility = createFakeVisibility(true);
    const timeouts: string[] = [];

    createHotUiWatchdog({
      isConfirmed: () => false,
      onTimeout: (reason) => timeouts.push(reason),
      env: {
        isHidden: visibility.isHidden,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        onVisibilityChange: visibility.onVisibilityChange,
      },
    });

    clock.advanceBy(60_000);
    assert.deepEqual(timeouts, []);
    assert.equal(clock.pendingTimers(), 0);

    visibility.setHidden(false);
    clock.advanceBy(DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS - 1);
    assert.deepEqual(timeouts, []);

    clock.advanceBy(1);
    assert.deepEqual(timeouts, ["watchdog_15s_visible_timeout"]);
    assert.equal(visibility.listenerCount(), 0);
  });

  void it("pauses while hidden mid-countdown and grants resume grace period", () => {
    const clock = createFakeClock();
    const visibility = createFakeVisibility(false);
    const timeouts: string[] = [];

    createHotUiWatchdog({
      isConfirmed: () => false,
      onTimeout: (reason) => timeouts.push(reason),
      env: {
        isHidden: visibility.isHidden,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        onVisibilityChange: visibility.onVisibilityChange,
      },
    });

    clock.advanceBy(13_000);
    assert.deepEqual(timeouts, []);

    visibility.setHidden(true);
    clock.advanceBy(30_000);
    assert.deepEqual(timeouts, []);

    visibility.setHidden(false);
    clock.advanceBy(2_000);
    assert.deepEqual(timeouts, []);

    clock.advanceBy(DEFAULT_HOT_UI_WATCHDOG_RESUME_GRACE_MS - 2_000);
    assert.deepEqual(timeouts, ["watchdog_15s_visible_timeout"]);
  });

  void it("does not fire when hidden flips true before late visibility event", () => {
    const clock = createFakeClock();
    const visibility = createFakeVisibility(false);
    const timeouts: string[] = [];

    createHotUiWatchdog({
      isConfirmed: () => false,
      onTimeout: (reason) => timeouts.push(reason),
      env: {
        isHidden: visibility.isHidden,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        onVisibilityChange: visibility.onVisibilityChange,
      },
    });

    visibility.setHiddenSilent(true);
    clock.advanceBy(DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS + 5_000);
    assert.deepEqual(timeouts, []);

    visibility.setHidden(false);
    clock.advanceBy(DEFAULT_HOT_UI_WATCHDOG_RESUME_GRACE_MS - 1);
    assert.deepEqual(timeouts, []);

    clock.advanceBy(1);
    assert.deepEqual(timeouts, ["watchdog_15s_visible_timeout"]);
  });

  void it("cancels cleanly when confirmed or cleared", () => {
    const clock = createFakeClock();
    const visibility = createFakeVisibility(false);
    let confirmed = false;
    const timeouts: string[] = [];

    const wd1 = createHotUiWatchdog({
      isConfirmed: () => confirmed,
      onTimeout: (reason) => timeouts.push(reason),
      env: {
        isHidden: visibility.isHidden,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        onVisibilityChange: visibility.onVisibilityChange,
      },
    });

    assert.equal(visibility.listenerCount(), 1);
    confirmed = true;
    clock.advanceBy(DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS + 1_000);
    assert.deepEqual(timeouts, []);
    assert.equal(visibility.listenerCount(), 0);
    wd1.clear();

    confirmed = false;
    const wd2 = createHotUiWatchdog({
      isConfirmed: () => confirmed,
      onTimeout: (reason) => timeouts.push(reason),
      env: {
        isHidden: visibility.isHidden,
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        onVisibilityChange: visibility.onVisibilityChange,
      },
    });

    assert.equal(visibility.listenerCount(), 1);
    wd2.clear();
    assert.equal(visibility.listenerCount(), 0);
    clock.advanceBy(DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS + 1_000);
    assert.deepEqual(timeouts, []);
  });
});

void describe("scheduleHotUiHealthConfirmation", () => {
  void it("confirms via setTimeout fallback when rAF never fires and runs only once", () => {
    const clock = createFakeClock();
    let confirms = 0;

    scheduleHotUiHealthConfirmation({
      isFatal: () => false,
      hasMountedDom: () => true,
      onConfirm: () => {
        confirms += 1;
      },
      env: {
        requestAnimationFrame: clock.requestAnimationFrame,
        cancelAnimationFrame: clock.cancelAnimationFrame,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
      },
    });

    clock.advanceBy(249);
    assert.equal(confirms, 0);

    clock.advanceBy(1);
    assert.equal(confirms, 1);
    assert.equal(clock.pendingRafs(), 0);
    assert.equal(clock.pendingTimers(), 0);

    clock.flushRaf();
    clock.advanceBy(10_000);
    assert.equal(confirms, 1);
  });

  void it("waits for DOM mount across fallback polls and aborts on fatal error", () => {
    const clock = createFakeClock();
    let mounted = false;
    let fatal = false;
    let confirms = 0;

    scheduleHotUiHealthConfirmation({
      isFatal: () => fatal,
      hasMountedDom: () => mounted,
      onConfirm: () => {
        confirms += 1;
      },
      env: {
        requestAnimationFrame: clock.requestAnimationFrame,
        cancelAnimationFrame: clock.cancelAnimationFrame,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
      },
    });

    // First poll at 250ms sees empty DOM.
    clock.advanceBy(250);
    assert.equal(confirms, 0);

    // DOM mounts before second poll (+500ms => 750ms).
    mounted = true;
    clock.advanceBy(499);
    assert.equal(confirms, 0);
    clock.advanceBy(1);
    assert.equal(confirms, 1);

    // Second instance aborts immediately if fatal is true.
    let fatalConfirms = 0;
    fatal = true;
    scheduleHotUiHealthConfirmation({
      isFatal: () => fatal,
      hasMountedDom: () => true,
      onConfirm: () => {
        fatalConfirms += 1;
      },
      env: {
        requestAnimationFrame: clock.requestAnimationFrame,
        cancelAnimationFrame: clock.cancelAnimationFrame,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
      },
    });

    clock.flushRaf();
    clock.advanceBy(10_000);
    assert.equal(fatalConfirms, 0);
    assert.equal(clock.pendingTimers(), 0);
    assert.equal(clock.pendingRafs(), 0);
  });
});

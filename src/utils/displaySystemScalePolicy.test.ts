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
  buildDisplaySystemScaleKey,
  buildVirtualDisplaySystemScaleKey,
  clearSavedDisplaySystemScale,
  DISPLAY_SYSTEM_SCALE_STORAGE_KEY,
  getSavedDisplaySystemScale,
  saveDisplaySystemScale,
  subscribeDisplaySystemScaleChanges,
} from "./displaySystemScalePolicy.ts";

function installMockWindow(): {
  store: Map<string, string>;
  listeners: Map<string, Set<(ev?: unknown) => void>>;
} {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<(ev?: unknown) => void>>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: (type: string, fn: (ev?: unknown) => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: (ev?: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: { type: string }) => {
        listeners.get(ev.type)?.forEach((fn) => fn(ev));
        return true;
      },
    },
  });
  Object.defineProperty(globalThis, "CustomEvent", {
    configurable: true,
    writable: true,
    value: class MockCustomEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
  });
  return { store, listeners };
}

void describe("displaySystemScalePolicy", () => {
  void it("builds exact and virtual fallback keys", () => {
    assert.equal(buildDisplaySystemScaleKey("host-1", "display-0"), "host-1::display-0");
    assert.equal(buildDisplaySystemScaleKey("host-1", ""), "host-1::display-0");
    assert.equal(buildDisplaySystemScaleKey("", "display-0"), "");
    assert.equal(buildVirtualDisplaySystemScaleKey("host-1"), "host-1::__virtual__");
    assert.equal(buildVirtualDisplaySystemScaleKey(""), "");
  });

  void it("persists per-monitor scale and rejects out-of-range values", () => {
    installMockWindow();
    assert.equal(saveDisplaySystemScale("host-1", "display-0", 50, true), null);
    assert.equal(saveDisplaySystemScale("host-1", "display-0", 900, true), null);
    assert.equal(saveDisplaySystemScale("", "display-0", 150, true), null);
    assert.equal(window.localStorage.getItem(DISPLAY_SYSTEM_SCALE_STORAGE_KEY), null);

    const saved = saveDisplaySystemScale("host-1", "display-0", 150, true, false);
    assert.equal(saved?.scalePercent, 150);
    assert.equal(saved?.applyOnConnect, true);

    const loaded = getSavedDisplaySystemScale("host-1", "display-0", false);
    assert.equal(loaded?.scalePercent, 150);
    assert.equal(loaded?.applyOnConnect, true);

    // Physical monitor scale does NOT leak to another monitor or virtual fallback
    assert.equal(getSavedDisplaySystemScale("host-1", "display-1", false), null);
    assert.equal(getSavedDisplaySystemScale("host-1", "display-2", true), null);

    clearSavedDisplaySystemScale("host-1", "display-0", false);
    assert.equal(getSavedDisplaySystemScale("host-1", "display-0", false), null);
  });

  void it("shares __virtual__ fallback across recreated virtual display IDs without affecting physical monitors", () => {
    installMockWindow();
    saveDisplaySystemScale("host-v", "display-0", 100, true, false);
    saveDisplaySystemScale("host-v", "display-1", 175, true, true);

    // Newly recreated virtual display gets `display-2` or empty query ID -> inherits 175%
    assert.equal(getSavedDisplaySystemScale("host-v", "display-2", true)?.scalePercent, 175);
    assert.equal(getSavedDisplaySystemScale("host-v", "", true)?.scalePercent, 175);
    // Physical monitor remains untouched at 100%
    assert.equal(getSavedDisplaySystemScale("host-v", "display-0", false)?.scalePercent, 100);

    clearSavedDisplaySystemScale("host-v", "display-1", true);
    assert.equal(getSavedDisplaySystemScale("host-v", "display-2", true), null);
    assert.equal(getSavedDisplaySystemScale("host-v", "display-0", false)?.scalePercent, 100);
  });

  void it("notifies subscribers on local writes and matching StorageEvent", () => {
    const { listeners } = installMockWindow();
    let count = 0;
    const unsub = subscribeDisplaySystemScaleChanges(() => {
      count += 1;
    });
    saveDisplaySystemScale("host-s", "display-0", 125, true);
    assert.equal(count, 1);

    // Storage event for unrelated key does not notify; matching key notifies
    listeners.get("storage")?.forEach((fn) => fn({ key: "other-key" }));
    assert.equal(count, 1);
    listeners
      .get("storage")
      ?.forEach((fn) => fn({ key: DISPLAY_SYSTEM_SCALE_STORAGE_KEY }));
    assert.equal(count, 2);

    unsub();
    clearSavedDisplaySystemScale("host-s", "display-0");
    assert.equal(count, 2);
  });
});

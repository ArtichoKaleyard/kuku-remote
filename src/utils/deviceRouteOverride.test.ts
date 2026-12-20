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
  DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY,
  DEVICE_ROUTE_MODE_STORAGE_KEY,
  DEVICE_ROUTE_OVERRIDE_CHANNEL,
  DEVICE_ROUTE_OVERRIDE_EVENT,
  getDevicePreferredEndpoint,
  getDeviceRouteModeOverride,
  resolveDeviceRouteModeOverrideForConnect,
  setDevicePreferredEndpoint,
  setDeviceRouteModeOverride,
  subscribeDeviceRouteModeOverrides,
} from "./deviceRouteOverride.ts";

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
    removeItem(k: string) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

await describe("deviceRouteOverride", async () => {
  await it("persists per-device route overrides and clears storage when reset to inherit", () => {
    const storage = installMemoryLocalStorage();

    assert.equal(getDeviceRouteModeOverride("dev-a"), "inherit");
    assert.equal(resolveDeviceRouteModeOverrideForConnect("dev-a"), null);

    setDeviceRouteModeOverride("dev-a", "force_relay");
    assert.equal(getDeviceRouteModeOverride("dev-a"), "force_relay");
    assert.equal(resolveDeviceRouteModeOverrideForConnect("dev-a"), "force_relay");

    setDeviceRouteModeOverride("dev-b", "p2p_first");
    assert.equal(getDeviceRouteModeOverride("dev-b"), "p2p_first");
    assert.equal(resolveDeviceRouteModeOverrideForConnect("dev-b"), "p2p_first");

    setDeviceRouteModeOverride("dev-a", "inherit");
    assert.equal(getDeviceRouteModeOverride("dev-a"), "inherit");
    assert.equal(resolveDeviceRouteModeOverrideForConnect("dev-a"), null);
    assert.equal(getDeviceRouteModeOverride("dev-b"), "p2p_first");

    setDeviceRouteModeOverride("dev-b", "inherit");
    assert.equal(storage.getItem(DEVICE_ROUTE_MODE_STORAGE_KEY), null);
  });

  await it("persists preferred endpoint and enforces mutual exclusion with force_relay", () => {
    const storage = installMemoryLocalStorage();

    assert.equal(getDevicePreferredEndpoint("dev-c"), null);
    setDeviceRouteModeOverride("dev-c", "force_relay");
    assert.equal(getDeviceRouteModeOverride("dev-c"), "force_relay");

    // Pinning a direct IP automatically clears force_relay
    setDevicePreferredEndpoint("dev-c", "100.64.1.2:17582");
    assert.equal(getDevicePreferredEndpoint("dev-c"), "100.64.1.2:17582");
    assert.equal(getDeviceRouteModeOverride("dev-c"), "inherit");

    // Switching to force_relay automatically clears pinned IP
    setDeviceRouteModeOverride("dev-c", "force_relay");
    assert.equal(getDevicePreferredEndpoint("dev-c"), null);
    assert.equal(storage.getItem(DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY), null);
  });

  await it("subscribes to window events, storage events, and BroadcastChannel updates", () => {
    installMemoryLocalStorage();
    const winListeners = new Map<string, Set<EventListener>>();
    const mockWindow = {
      addEventListener(type: string, fn: EventListener) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)?.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        for (const fn of winListeners.get(ev.type) ?? []) {
          fn(ev);
        }
        return true;
      },
    };
    const bcPeers = new Map<string, Set<(ev: Event) => void>>();
    class MockBroadcastChannel {
      name: string;
      closed = false;
      private handlers = new Set<(ev: Event) => void>();
      constructor(name: string) {
        this.name = name;
        if (!bcPeers.has(name)) bcPeers.set(name, new Set());
      }
      addEventListener(_type: string, fn: (ev: Event) => void) {
        this.handlers.add(fn);
        bcPeers.get(this.name)?.add(fn);
      }
      removeEventListener(_type: string, fn: (ev: Event) => void) {
        this.handlers.delete(fn);
        bcPeers.get(this.name)?.delete(fn);
      }
      postMessage(data: unknown) {
        if (this.closed) return;
        const ev = { data } as unknown as Event;
        for (const fn of bcPeers.get(this.name) ?? []) {
          if (!this.handlers.has(fn)) fn(ev);
        }
      }
      close() {
        this.closed = true;
        for (const fn of this.handlers) {
          bcPeers.get(this.name)?.delete(fn);
        }
        this.handlers.clear();
      }
    }
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevBc = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, "BroadcastChannel", { value: MockBroadcastChannel, configurable: true, writable: true });
    try {
      let count = 0;
      const unsub = subscribeDeviceRouteModeOverrides(() => {
        count += 1;
      });
      mockWindow.dispatchEvent(new Event(DEVICE_ROUTE_OVERRIDE_EVENT));
      assert.equal(count, 1);

      mockWindow.dispatchEvent(Object.assign(new Event("storage"), { key: "other.key" }));
      assert.equal(count, 1);
      mockWindow.dispatchEvent(Object.assign(new Event("storage"), { key: DEVICE_ROUTE_MODE_STORAGE_KEY }));
      assert.equal(count, 2);

      const sender = new MockBroadcastChannel(DEVICE_ROUTE_OVERRIDE_CHANNEL);
      sender.postMessage({ deviceId: "dev-x", mode: "force_relay" });
      sender.close();
      assert.equal(count, 3);

      unsub();
      mockWindow.dispatchEvent(new Event(DEVICE_ROUTE_OVERRIDE_EVENT));
      const sender2 = new MockBroadcastChannel(DEVICE_ROUTE_OVERRIDE_CHANNEL);
      sender2.postMessage({ deviceId: "dev-x", mode: "inherit" });
      sender2.close();
      assert.equal(count, 3);
    } finally {
      Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
      Object.defineProperty(globalThis, "BroadcastChannel", { value: prevBc, configurable: true, writable: true });
    }
  });
});

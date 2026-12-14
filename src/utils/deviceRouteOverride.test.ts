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
  DEVICE_ROUTE_MODE_STORAGE_KEY,
  getDeviceRouteModeOverride,
  resolveDeviceRouteModeOverrideForConnect,
  setDeviceRouteModeOverride,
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
});

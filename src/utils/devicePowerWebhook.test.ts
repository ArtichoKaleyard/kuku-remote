interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  ok(value: unknown, message?: string): void;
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
  DEVICE_POWER_WEBHOOK_STORAGE_KEY,
  getDevicePowerWebhook,
  hasActiveDevicePowerWebhook,
  parsePowerWebhookHeaders,
  setDevicePowerWebhook,
  validateDevicePowerWebhook,
} from "./devicePowerWebhook.ts";

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const mock = {
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
    removeItem(k: string) {
      store.delete(k);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return store;
}

await describe("devicePowerWebhook", async () => {
  await it("persists and clears per-device power webhook config in localStorage", () => {
    const backing = installMockLocalStorage();
    assert.equal(getDevicePowerWebhook("dev-1"), null);
    assert.equal(hasActiveDevicePowerWebhook("dev-1"), false);

    setDevicePowerWebhook("dev-1", {
      enabled: true,
      url: "http://192.168.1.50:8123/api/webhook/turn_on_pc",
      method: "POST",
      headersText: "Authorization: Bearer secret-token\n# comment line",
      body: '{"entity_id":"switch.pc_plug"}',
      triggerMode: "wol_and_webhook",
    });

    assert.ok(backing.has(DEVICE_POWER_WEBHOOK_STORAGE_KEY));
    const loaded = getDevicePowerWebhook("dev-1");
    assert.equal(loaded?.enabled, true);
    assert.equal(loaded?.method, "POST");
    assert.equal(loaded?.triggerMode, "wol_and_webhook");
    assert.equal(hasActiveDevicePowerWebhook("dev-1"), true);

    setDevicePowerWebhook("dev-1", null);
    assert.equal(getDevicePowerWebhook("dev-1"), null);
    assert.equal(hasActiveDevicePowerWebhook("dev-1"), false);
    assert.equal(backing.has(DEVICE_POWER_WEBHOOK_STORAGE_KEY), false);
  });

  await it("rejects unsupported URL schemes and malformed or excessive headers", () => {
    assert.equal(
      validateDevicePowerWebhook({
        url: "file:///etc/passwd",
        method: "POST",
        headersText: "",
        body: "",
        triggerMode: "wol_and_webhook",
      }).ok,
      false
    );
    assert.equal(
      validateDevicePowerWebhook({
        url: "javascript:alert(1)",
        method: "GET",
        headersText: "",
        body: "",
        triggerMode: "webhook_only",
      }).ok,
      false
    );

    assert.equal(parsePowerWebhookHeaders("MissingColonHeader").ok, false);
    assert.equal(parsePowerWebhookHeaders("Bad Header: val").ok, false);
    const seventeenHeaders = Array.from({ length: 17 }, (_, i) => `X-H-${i}: 1`).join("\n");
    assert.equal(parsePowerWebhookHeaders(seventeenHeaders).ok, false);
  });

  await it("auto-adds Content-Type JSON when body looks like JSON and omits body on GET", () => {
    const postRes = validateDevicePowerWebhook({
      url: "https://ha.example.com/api/services/switch/turn_on",
      method: "POST",
      headersText: "Authorization: Bearer abc",
      body: '{"entity_id": "switch.desk"}',
      triggerMode: "webhook_only",
    });
    assert.equal(postRes.ok, true);
    if (postRes.ok) {
      assert.deepEqual(postRes.payload.headers, [
        { key: "Authorization", value: "Bearer abc" },
        { key: "Content-Type", value: "application/json" },
      ]);
      assert.equal(postRes.payload.body, '{"entity_id": "switch.desk"}');
    }

    const getRes = validateDevicePowerWebhook({
      url: "http://192.168.1.10/relay/0?turn=on",
      method: "GET",
      headersText: "",
      body: '{"ignored":true}',
      triggerMode: "wol_and_webhook",
    });
    assert.equal(getRes.ok, true);
    if (getRes.ok) {
      assert.equal(getRes.payload.body, null);
      assert.deepEqual(getRes.payload.headers, []);
    }
  });
});

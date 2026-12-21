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
  DEFAULT_APP_LOCK_CONFIG,
  hashLockSecret,
  isValidAppLockPassword,
  isValidAppLockPin,
  normalizeAppLockConfig,
  shouldStartAppLocked,
  verifyAppLockSecret,
} from "./appLock.ts";

void describe("appLock", () => {
  void it("defaults to disabled with startup lock ready once enabled", () => {
    assert.equal(DEFAULT_APP_LOCK_CONFIG.enabled, false);
    assert.equal(DEFAULT_APP_LOCK_CONFIG.mode, "pin");
    assert.equal(DEFAULT_APP_LOCK_CONFIG.secretHash, "");
    assert.equal(DEFAULT_APP_LOCK_CONFIG.lockOnStartup, true);
    assert.equal(DEFAULT_APP_LOCK_CONFIG.lockOnMinimize, false);
    assert.equal(DEFAULT_APP_LOCK_CONFIG.idleLockMinutes, 0);
  });

  void it("migrates legacy v1 JSON cleanly without new fields", () => {
    const pinHash = hashLockSecret("1234");
    const migrated = normalizeAppLockConfig({
      enabled: true,
      mode: "pin",
      secretHash: pinHash,
      biometricEnabled: true,
    });
    assert.equal(migrated.enabled, true);
    assert.equal(migrated.mode, "pin");
    assert.equal(migrated.secretHash, pinHash);
    assert.equal(migrated.biometricEnabled, true);
    assert.equal(migrated.lockOnStartup, true);
    assert.equal(migrated.lockOnMinimize, false);
    assert.equal(migrated.idleLockMinutes, 0);

    const disabledWithoutHash = normalizeAppLockConfig({
      enabled: true,
      mode: "password",
      secretHash: "",
    });
    assert.equal(disabledWithoutHash.enabled, false);
    assert.equal(disabledWithoutHash.mode, "password");
  });

  void it("validates PIN and password rules accurately", () => {
    assert.equal(isValidAppLockPin("123"), false);
    assert.equal(isValidAppLockPin("1234"), true);
    assert.equal(isValidAppLockPin("123456"), true);
    assert.equal(isValidAppLockPin("1234567"), false);
    assert.equal(isValidAppLockPin("12ab"), false);

    assert.equal(isValidAppLockPassword("abc"), false);
    assert.equal(isValidAppLockPassword("abcd"), true);
    assert.equal(isValidAppLockPassword("a".repeat(32)), true);
    assert.equal(isValidAppLockPassword("a".repeat(33)), false);
  });

  void it("verifies secrets and rejects wrong values", () => {
    const cfg = normalizeAppLockConfig({
      enabled: true,
      mode: "password",
      secretHash: hashLockSecret("Kuku#2026"),
      idleLockMinutes: 15,
    });
    assert.equal(verifyAppLockSecret(cfg, "Kuku#2026"), true);
    assert.equal(verifyAppLockSecret(cfg, "wrong"), false);
    assert.equal(verifyAppLockSecret(DEFAULT_APP_LOCK_CONFIG, "Kuku#2026"), false);
    assert.equal(cfg.idleLockMinutes, 15);
  });

  void it("computes startup lock state while exempting host-guard windows", () => {
    const enabledCfg = normalizeAppLockConfig({
      enabled: true,
      mode: "pin",
      secretHash: hashLockSecret("2468"),
      lockOnStartup: true,
    });
    assert.equal(shouldStartAppLocked(enabledCfg, "main"), true);
    assert.equal(shouldStartAppLocked(enabledCfg, "settings"), true);
    assert.equal(shouldStartAppLocked(enabledCfg, "host-guard"), false);
    assert.equal(shouldStartAppLocked({ ...enabledCfg, lockOnStartup: false }, "main"), false);
    assert.equal(shouldStartAppLocked(DEFAULT_APP_LOCK_CONFIG, "main"), false);
  });
});

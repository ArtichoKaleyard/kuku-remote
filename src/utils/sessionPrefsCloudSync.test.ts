interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
  beforeEach(fn: () => void): void;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): asserts value;
  rejects(fn: () => Promise<unknown>, regExp?: RegExp): Promise<void>;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";
const { describe, it, beforeEach } = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = ((await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }).default;

import {
  decodeSessionPrefsEncryptedBundle,
  encodeRelayBundleCode,
  encodeSessionPrefsEncryptedBundle,
  RELAY_CODE_ENC1_PREFIX,
  SESSION_PREFS_ENCRYPTED_CODE_PREFIX,
} from "./relayNodeCode.ts";
import {
  loadStageDisplayPreferencesStore,
  mergeStageDisplayPreferencesFromCloud,
  resolveInitialStageDisplayPrefs,
  saveStageDisplayPreferences,
} from "./stageViewportPreferences.ts";
import {
  clearSavedDisplayResolutionPolicy,
  commitDisplayResolutionPolicyChoice,
  DISPLAY_RES_POLICIES_STORAGE_KEY,
  DISPLAY_RES_PREFERRED_SCOPE_STORAGE_KEY,
  DISPLAY_RES_TOMBSTONES_STORAGE_KEY,
  getSavedDisplayResolutionPolicy,
  loadDisplayResolutionTombstones,
  loadPreferredDisplayResolutionScope,
  mergeDisplayResolutionPoliciesFromCloud,
  savePreferredDisplayResolutionScope,
} from "./displayResolutionPolicy.ts";
import {
  buildLocalSyncedSessionPrefsBundle,
  pruneSessionPrefsEnvelopeToFit,
  type SyncedSessionPrefsEnvelope,
} from "./sessionPrefsCloudSync.ts";

function installMockLocalStorage() {
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: mockStorage,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: mockStorage,
      dispatchEvent: () => true,
    },
  });
  return map;
}

describe("sessionPrefsCloudSync", () => {
  beforeEach(() => {
    installMockLocalStorage();
  });

  it("encrypts and decrypts kuku-prefs://enc1/ bundles with cross-domain AAD rejection", async () => {
    const sample = JSON.stringify({
      v: 1,
      stageByHost: {
        "host-1": {
          qualityPreset: "ultra",
          preferredCodec: "auto",
          hybridGfxEnabled: false,
          fps: 60,
          yuv444: true,
          dataSaver: false,
          viewMode: "fit",
          selectedTargetId: "mon-2",
          updatedAtMs: 1700000000000,
        },
      },
      resolutionByKey: {},
      scaleByKey: {},
    });

    const enc = await encodeSessionPrefsEncryptedBundle(sample, "Strong-Prefs-Pass");
    assert.ok(enc.startsWith(SESSION_PREFS_ENCRYPTED_CODE_PREFIX));
    assert.ok(!enc.includes("mon-2"));

    await assert.rejects(
      () => encodeSessionPrefsEncryptedBundle(sample, "12345"),
      /SESSION_PREFS_PASSPHRASE_TOO_SHORT/
    );
    await assert.rejects(
      () => decodeSessionPrefsEncryptedBundle(enc, "Wrong-Prefs-Pass"),
      /SESSION_PREFS_DECRYPT_FAILED/
    );
    const dec = await decodeSessionPrefsEncryptedBundle(enc, "  Strong-Prefs-Pass  ");
    assert.equal(dec, sample);

    // Cross-domain rejection: a kuku-relay://enc1/ payload re-labeled as kuku-prefs://enc1/ MUST fail.
    const relayEnc = await encodeRelayBundleCode(
      [
        {
          id: "sh-1",
          name: "Relay",
          ws_url: "wss://relay.example.com:17690",
          access_token: "secret_token_1234",
          updated_at_ms: 1700000000000,
        },
      ],
      "Strong-Prefs-Pass"
    );
    const forged = relayEnc.replace(RELAY_CODE_ENC1_PREFIX, SESSION_PREFS_ENCRYPTED_CODE_PREFIX);
    await assert.rejects(
      () => decodeSessionPrefsEncryptedBundle(forged, "Strong-Prefs-Pass"),
      /SESSION_PREFS_DECRYPT_FAILED/
    );
  });

  it("persists selectedTargetId per host and merges via LWW", () => {
    saveStageDisplayPreferences("host-a", { selectedTargetId: "display-2", userStreamFps: 120 }, 1000);
    assert.equal(resolveInitialStageDisplayPrefs("host-a").selectedTargetId, "display-2");
    assert.equal(resolveInitialStageDisplayPrefs("host-a").userStreamFps, 120);

    // Older remote update must NOT overwrite newer local entry.
    const ignored = mergeStageDisplayPreferencesFromCloud({
      "host-a": { selectedTargetId: "display-0", userStreamFps: 30, updatedAtMs: 500 },
    });
    assert.equal(ignored, false);
    assert.equal(resolveInitialStageDisplayPrefs("host-a").selectedTargetId, "display-2");

    // Newer remote update wins.
    const applied = mergeStageDisplayPreferencesFromCloud({
      "host-a": { selectedTargetId: "display-3", userStreamFps: 90, updatedAtMs: 2000 },
    });
    assert.equal(applied, true);
    const merged = loadStageDisplayPreferencesStore().byHost["host-a"];
    assert.equal(merged.selectedTargetId, "display-3");
    assert.equal(merged.userStreamFps, 90);
  });

  it("keeps preferred resolution scope non-destructive and merges tombstones", () => {
    assert.equal(loadPreferredDisplayResolutionScope(), "temporary");
    savePreferredDisplayResolutionScope("on_connect", 100);
    assert.equal(loadPreferredDisplayResolutionScope(), "on_connect");
    savePreferredDisplayResolutionScope("permanent", 200);
    assert.equal(loadPreferredDisplayResolutionScope(), "on_connect");

    commitDisplayResolutionPolicyChoice({
      hostId: "host-r",
      targetId: "display-0",
      scope: "on_connect",
      spec: { kind: "fixed", width: 1920, height: 1080, hiDpi: false },
    });
    assert.equal(getSavedDisplayResolutionPolicy("host-r", "display-0")?.width, 1920);

    clearSavedDisplayResolutionPolicy("host-r", "display-0");
    assert.equal(getSavedDisplayResolutionPolicy("host-r", "display-0"), null);
    const tombs = loadDisplayResolutionTombstones();
    assert.ok(tombs["host-r::display-0"] > 0);

    // Stale remote entry older than tombstone must not resurrect the cleared rule.
    mergeDisplayResolutionPoliciesFromCloud(
      {
        "host-r::display-0": {
          mode: "on_connect",
          width: 1280,
          height: 720,
          updatedAtMs: 1,
        },
      },
      undefined
    );
    assert.equal(getSavedDisplayResolutionPolicy("host-r", "display-0"), null);
    assert.ok(DISPLAY_RES_POLICIES_STORAGE_KEY && DISPLAY_RES_TOMBSTONES_STORAGE_KEY && DISPLAY_RES_PREFERRED_SCOPE_STORAGE_KEY);
  });

  it("prunes oldest host entries to keep cloud prefs JSON under 28 KiB while preserving devices", () => {
    for (let i = 0; i < 64; i += 1) {
      saveStageDisplayPreferences(`host-${String(i).padStart(3, "0")}`, {
        selectedTargetId: `display-${i}`,
        userStreamFps: 60,
        qualityPreset: "ultra",
      }, 1000 + i);
    }
    const bundle = buildLocalSyncedSessionPrefsBundle(64, 64);
    const env: SyncedSessionPrefsEnvelope = {
      enabled: true,
      authMode: "totp",
      updatedAtMs: 9999,
      bundle,
    };
    const payload = {
      version: 1,
      devices: { "dev-keep": { remark: "Office", updatedAtMs: 5 } },
      selfHostedRelays: { enabled: true, mode: "metadata_only", updatedAtMs: 5, nodes: [] },
      sessionPrefs: env,
    };
    const maxBytes = 4096;
    const serialized = pruneSessionPrefsEnvelopeToFit(
      payload,
      maxBytes,
      (s) => new TextEncoder().encode(s).length
    );
    assert.ok(new TextEncoder().encode(serialized).length <= maxBytes);
    const parsed = JSON.parse(serialized);
    assert.equal(parsed.devices["dev-keep"].remark, "Office");
    assert.equal(parsed.selfHostedRelays.enabled, true);
    assert.ok(Object.keys(parsed.sessionPrefs.bundle.stageByHost).length < 64);
  });
});

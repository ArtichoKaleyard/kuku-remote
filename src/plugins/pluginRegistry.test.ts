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
const NODE_FS_SPEC: string = "node:fs";
const NODE_PATH_SPEC: string = "node:path";
const NODE_URL_SPEC: string = "node:url";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;
const fs = (await import(NODE_FS_SPEC)) as {
  default: {
    existsSync(p: string): boolean;
    readFileSync(p: string, enc: string): string;
  };
};
const path = (await import(NODE_PATH_SPEC)) as {
  default: { resolve(...parts: string[]): string; dirname(p: string): string };
};
const { fileURLToPath } = (await import(NODE_URL_SPEC)) as {
  fileURLToPath(url: string): string;
};

import { OFFICIAL_PLUGIN_CATALOG } from "./officialCatalog.ts";
import {
  PLUGIN_CONFIG_STORAGE_PREFIX,
  PLUGIN_QUARANTINE_WINDOW_MS,
  PLUGIN_SECRET_STORAGE_PREFIX,
  createPluginRegistryStore,
  detectLegacyPluginMigrations,
} from "./pluginRegistry.ts";
import type { PluginKeyValueStorage } from "./pluginTypes.ts";

function makeMemoryStorage(): {
  storage: PluginKeyValueStorage;
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
      removeItem: (key) => {
        map.delete(key);
      },
    },
  };
}

void describe("PluginRegistry clean-core microkernel", () => {
  void it("defaults all 13 official plugins to disabled on a fresh install", () => {
    assert.equal(OFFICIAL_PLUGIN_CATALOG.length, 13);
    const { storage } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "minimal" });
    for (const desc of OFFICIAL_PLUGIN_CATALOG) {
      assert.equal(store.isPluginEnabled(desc.id), false, `${desc.id} must start disabled`);
    }
    const enabled = store.getEnabledPlugins({
      isWebRuntime: false,
      isNativeMobilePlatform: false,
    });
    assert.deepEqual(enabled, []);
  });

  void it("supports enable, disable, and uninstall with optional config purge", () => {
    const { storage, map } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "minimal" });

    assert.equal(store.enablePlugin("kuku.terminal"), true);
    assert.equal(store.isPluginEnabled("kuku.terminal"), true);

    store.updatePluginConfig("kuku.terminal", { font_size: 16 });
    assert.ok(map.has(`${PLUGIN_CONFIG_STORAGE_PREFIX}kuku.terminal`));

    // Uninstall without purge preserves isolated config
    assert.equal(store.uninstallPlugin("kuku.terminal", { purgeConfig: false }), true);
    assert.equal(store.isPluginEnabled("kuku.terminal"), false);
    assert.equal(store.getPluginState("kuku.terminal")?.installed, false);
    assert.equal(store.getPluginConfig("kuku.terminal").font_size, 16);

    // Uninstall with purge deletes isolated config & secrets
    assert.equal(store.uninstallPlugin("kuku.power-control", { purgeConfig: false }), true);
    store.updatePluginConfig("kuku.power-control", {
      webhook_secret: "top-secret-token",
    });
    assert.ok(map.has(`${PLUGIN_SECRET_STORAGE_PREFIX}kuku.power-control`));
    store.uninstallPlugin("kuku.power-control", { purgeConfig: true });
    assert.equal(map.has(`${PLUGIN_SECRET_STORAGE_PREFIX}kuku.power-control`), false);
  });

  void it("isolates secret fields from plain config JSON and clamps numeric/select values", () => {
    const { storage } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "minimal" });

    store.updatePluginConfig("kuku.terminal", {
      font_size: 999,
      default_shell: "invalid-shell",
    });
    const cfg = store.getPluginConfig("kuku.terminal");
    const desc = OFFICIAL_PLUGIN_CATALOG.find((p) => p.id === "kuku.terminal");
    const fontField = desc?.settingsSchema.find((f) => f.key === "font_size");
    assert.equal(cfg.font_size, fontField?.max);
    assert.equal(cfg.default_shell, "auto");

    store.updatePluginConfig("kuku.power-control", {
      wol_broadcast_addr: "192.168.1.255",
      webhook_secret: "s3cr3t-value",
    });
    const plainRaw = store.readRawPlainConfig("kuku.power-control");
    const secretRaw = store.readRawSecretConfig("kuku.power-control");
    assert.equal(plainRaw.webhook_secret, undefined);
    assert.equal(plainRaw.wol_broadcast_addr, "192.168.1.255");
    assert.equal(secretRaw.webhook_secret, "s3cr3t-value");
  });

  void it("quarantines a plugin after 2 runtime faults within 5 minutes and allows reset", () => {
    const { storage } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "minimal" });
    store.enablePlugin("kuku.screen-wall");

    const t0 = 1_700_000_000_000;
    const first = store.recordPluginFault("kuku.screen-wall", "boom-1", t0);
    assert.equal(first?.quarantined, false);
    assert.equal(store.isPluginEnabled("kuku.screen-wall"), true);

    const second = store.recordPluginFault(
      "kuku.screen-wall",
      "boom-2",
      t0 + PLUGIN_QUARANTINE_WINDOW_MS - 1000
    );
    assert.equal(second?.quarantined, true);
    assert.equal(store.isPluginEnabled("kuku.screen-wall"), false);
    assert.equal(store.enablePlugin("kuku.screen-wall"), false);

    assert.equal(store.clearPluginQuarantine("kuku.screen-wall"), true);
    assert.equal(store.enablePlugin("kuku.screen-wall"), true);
  });

  void it("filters non-store-bundled plugins in store profile and marks bundled items installed", () => {
    const { storage } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "store" });
    const visible = store.getVisibleCatalog({
      isWebRuntime: false,
      isNativeMobilePlatform: false,
      isStoreChannel: true,
    });
    for (const desc of visible) {
      assert.equal(desc.storeBundled, true);
      assert.equal(store.getPluginState(desc.id)?.installed, true);
      assert.equal(store.getPluginState(desc.id)?.enabled, false);
    }
  });

  void it("detects legacy migration signals without altering fresh clean installs", () => {
    const { storage } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "minimal" });
    const ctx = { isWebRuntime: false, isNativeMobilePlatform: false };
    assert.deepEqual(detectLegacyPluginMigrations({}, store.getState(), ctx), []);
    const detected = detectLegacyPluginMigrations(
      {
        hasPortMappingRules: true,
        hasScreenWallPins: true,
        hasHostTotpOrExpertPrefs: true,
      },
      store.getState(),
      ctx
    );
    assert.ok(detected.includes("kuku.port-mapping"));
    assert.ok(detected.includes("kuku.screen-wall"));
    assert.ok(detected.includes("kuku.expert-tuning"));
  });

  void it("matches all 13 monorepo plugin manifest.json files when present", () => {
    const here = path.default.dirname(fileURLToPath(import.meta.url));
    const pluginsRoot = path.default.resolve(here, "../../../kuku-plugins/plugins");
    if (!fs.default.existsSync(pluginsRoot)) {
      return;
    }
    for (const desc of OFFICIAL_PLUGIN_CATALOG) {
      const manifestPath = path.default.resolve(pluginsRoot, desc.id, "manifest.json");
      assert.ok(fs.default.existsSync(manifestPath), `missing manifest for ${desc.id}`);
      const manifest = JSON.parse(fs.default.readFileSync(manifestPath, "utf8")) as {
        id: string;
        version: string;
        slots?: Array<string | { id: string }>;
        permissions?: string[];
      };
      assert.equal(manifest.id, desc.id);
      assert.equal(manifest.version, desc.version);
      const slotIds = (manifest.slots ?? []).map((s) =>
        typeof s === "string" ? s : s.id
      );
      assert.deepEqual(slotIds, [...desc.slots]);
      assert.deepEqual(manifest.permissions ?? [], [...desc.permissions]);
    }
  });

  void it("mirrors lifecycle and config mutations to an attached native sync bridge", () => {
    const { storage } = makeMemoryStorage();
    const store = createPluginRegistryStore(storage, { profile: "minimal" });
    const events: string[] = [];
    store.attachNativeSyncBridge({
      setState: (p) => {
        events.push(`state:${p.pluginId}:${p.installed}:${p.enabled}:${Boolean(p.purgeConfig)}`);
      },
      saveConfig: (p) => {
        events.push(`cfg:${p.pluginId}:${String(p.plain.font_size ?? "")}:${p.secrets.webhook_secret ?? ""}`);
      },
      recordFault: (id, msg) => {
        events.push(`fault:${id}:${msg}`);
      },
      clearQuarantine: (id) => {
        events.push(`clear:${id}`);
      },
    });

    store.enablePlugin("kuku.terminal");
    store.updatePluginConfig("kuku.terminal", { font_size: 18 });
    store.updatePluginConfig("kuku.power-control", { webhook_secret: "shh" });
    store.recordPluginFault("kuku.terminal", "crash-1", 1000);
    store.recordPluginFault("kuku.terminal", "crash-2", 2000);
    store.clearPluginQuarantine("kuku.terminal");
    store.disablePlugin("kuku.terminal");
    store.uninstallPlugin("kuku.terminal", { purgeConfig: true });

    assert.ok(events.includes("state:kuku.terminal:true:true:false"));
    assert.ok(events.includes("cfg:kuku.terminal:18:"));
    assert.ok(events.includes("cfg:kuku.power-control::shh"));
    assert.ok(events.includes("fault:kuku.terminal:crash-1"));
    assert.ok(events.includes("fault:kuku.terminal:crash-2"));
    assert.ok(events.includes("clear:kuku.terminal"));
    assert.ok(events.includes("state:kuku.terminal:true:false:false"));
    assert.ok(events.includes("state:kuku.terminal:false:false:true"));

    // Store profile refuses enabling non-store-bundled plugin.
    const storeMem = makeMemoryStorage();
    const storeProfile = createPluginRegistryStore(storeMem.storage, { profile: "store" });
    assert.equal(storeProfile.enablePlugin("kuku.mcp-gateway"), false);
    assert.equal(storeProfile.enablePlugin("kuku.screen-wall"), true);
  });
});

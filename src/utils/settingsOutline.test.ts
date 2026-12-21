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
  default: { readFileSync(p: string, enc: string): string };
};
const path = (await import(NODE_PATH_SPEC)) as {
  default: { resolve(...parts: string[]): string; dirname(p: string): string };
};
const { fileURLToPath } = (await import(NODE_URL_SPEC)) as {
  fileURLToPath(url: string): string;
};
import {
  buildDesktopSettingsOutline,
  buildVisibleSettingsSearchCatalog,
  getPrivateNetDisclosureIds,
  resolveActiveOutlineSection,
  searchSettingsCatalog,
  type SettingsOutlineFlags,
  type SettingsOutlineMenuSection,
} from "./settingsOutline.ts";

const desktopNativeFlags: SettingsOutlineFlags = {
  isNativeMobilePlatform: false,
  isWebRuntime: false,
  privateCloudEnabled: false,
  agentSupported: true,
  hostListening: true,
  hasTerminalAndMcp: true,
  hasMcpGateway: true,
  mcpGatewayRunning: false,
  remotePowerActive: false,
  signedIn: true,
};

void describe("buildDesktopSettingsOutline", () => {
  void it("includes desktop general sections and omits web local state on native desktop", () => {
    const items = buildDesktopSettingsOutline("general", desktopNativeFlags);
    assert.deepEqual(
      items.map((i) => i.id),
      [
        "sec-general-appearance",
        "sec-general-session",
        "sec-general-network-profile",
      ]
    );
  });

  void it("includes web state in general and puts shortcut cards in shortcuts tab", () => {
    const items = buildDesktopSettingsOutline("general", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.deepEqual(
      items.map((i) => i.id),
      [
        "sec-general-appearance",
        "sec-general-session",
        "sec-general-network-profile",
        "sec-general-web-state",
      ]
    );

    const desktopShortcuts = buildDesktopSettingsOutline("shortcuts", desktopNativeFlags);
    assert.deepEqual(
      desktopShortcuts.map((i) => i.id),
      ["sec-shortcuts-custom", "sec-general-shortcuts", "sec-general-bosskey"]
    );

    const webShortcuts = buildDesktopSettingsOutline("shortcuts", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.deepEqual(
      webShortcuts.map((i) => i.id),
      ["sec-shortcuts-custom", "sec-general-shortcuts"]
    );
  });

  void it("links private_net disclosures and sets online badge when private cloud is enabled", () => {
    const items = buildDesktopSettingsOutline("private_net", {
      ...desktopNativeFlags,
      privateCloudEnabled: true,
    });
    assert.equal(items.length, 5);
    assert.equal(items[0]?.id, "sec-net-relay");
    assert.equal(items[0]?.disclosureId, "sec-net-relay");
    assert.equal(items[0]?.badgeTone, "online");
    assert.equal(items[2]?.disclosureId, undefined);
    assert.equal(items[3]?.disclosureId, "sec-net-qos");
    assert.equal(items[4]?.disclosureId, "sec-net-p2p");

    const webItems = buildDesktopSettingsOutline("private_net", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.equal(webItems.length, 4);
    assert.equal(webItems.some((i) => i.id === "sec-net-p2p"), false);
  });

  void it("filters conditional security cards when agent host or MCP gateway are unavailable", () => {
    const webMinimal = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      isWebRuntime: true,
      agentSupported: false,
      hasTerminalAndMcp: false,
      hasMcpGateway: false,
    });
    assert.deepEqual(
      webMinimal.map((i) => i.id),
      ["sec-sec-privacy", "sec-sec-encryption"]
    );

    const nativeControllerOnly = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      isWebRuntime: false,
      agentSupported: false,
      hasTerminalAndMcp: false,
      hasMcpGateway: false,
    });
    assert.deepEqual(
      nativeControllerOnly.map((i) => i.id),
      ["sec-sec-privacy", "sec-sec-encryption", "sec-sec-remote-power"]
    );

    const full = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      remotePowerActive: true,
      mcpGatewayRunning: true,
    });
    assert.deepEqual(
      full.map((i) => i.id),
      [
        "sec-sec-host-shield",
        "sec-sec-privacy",
        "sec-sec-encryption",
        "sec-sec-auth-policy",
        "sec-sec-terminal-mcp",
        "sec-sec-persistence",
        "sec-sec-remote-power",
        "sec-sec-mcp-gateway",
      ]
    );
    assert.equal(full[0]?.badgeTone, "online");
    assert.equal(full[6]?.badgeTone, "online");
    assert.equal(full[7]?.badgeTone, "online");
  });

  void it("returns permissions sections with conditional file scope card", () => {
    const withAgent = buildDesktopSettingsOutline("permissions", desktopNativeFlags);
    assert.deepEqual(
      withAgent.map((i) => i.id),
      ["sec-perm-system", "sec-perm-clipboard-files", "sec-perm-file-scope"]
    );

    const withoutAgent = buildDesktopSettingsOutline("permissions", {
      ...desktopNativeFlags,
      agentSupported: false,
    });
    assert.deepEqual(
      withoutAgent.map((i) => i.id),
      ["sec-perm-system", "sec-perm-clipboard-files"]
    );
  });

  void it("returns about and conditional account sections", () => {
    const about = buildDesktopSettingsOutline("about", desktopNativeFlags);
    assert.deepEqual(
      about.map((i) => i.id),
      ["sec-about-update", "sec-about-app", "sec-about-changelog"]
    );

    const signedOutWeb = buildDesktopSettingsOutline("account", {
      ...desktopNativeFlags,
      signedIn: false,
      isWebRuntime: true,
    });
    assert.deepEqual(
      signedOutWeb.map((i) => i.id),
      ["sec-account-profile", "sec-account-web-state"]
    );
  });

  void it("assigns a non-empty icon identifier to every outline item across all tabs", () => {
    const menus: SettingsOutlineMenuSection[] = [
      "general",
      "shortcuts",
      "private_net",
      "security",
      "permissions",
      "about",
      "account",
    ];
    for (const menu of menus) {
      const items = buildDesktopSettingsOutline(menu, desktopNativeFlags);
      assert.ok(items.length > 0);
      for (const item of items) {
        assert.ok(typeof item.icon === "string" && item.icon.length > 0);
      }
    }
  });

  void it("computes private_net disclosure IDs matching platform visibility", () => {
    assert.deepEqual(
      getPrivateNetDisclosureIds({ isWebRuntime: false, agentSupported: true }),
      ["sec-net-relay", "sec-net-proxy", "sec-net-qos", "sec-net-p2p"]
    );
    assert.deepEqual(
      getPrivateNetDisclosureIds({ isWebRuntime: true, agentSupported: true }),
      ["sec-net-relay", "sec-net-proxy", "sec-net-qos"]
    );
    assert.deepEqual(
      getPrivateNetDisclosureIds({ isWebRuntime: false, agentSupported: false }),
      ["sec-net-relay", "sec-net-proxy", "sec-net-qos"]
    );
  });
});

void describe("resolveActiveOutlineSection", () => {
  const sections = [
    { id: "a", top: 20 },
    { id: "b", top: 320 },
    { id: "c", top: 760 },
  ];

  void it("returns null for empty sections", () => {
    assert.equal(resolveActiveOutlineSection([], 0, 500, 1000), null);
  });

  void it("picks the last section whose top passed scrollTop + threshold", () => {
    assert.equal(resolveActiveOutlineSection(sections, 0, 500, 1200, 96), "a");
    assert.equal(resolveActiveOutlineSection(sections, 250, 500, 1200, 96), "b");
    assert.equal(resolveActiveOutlineSection(sections, 680, 500, 1200, 96), "c");
  });

  void it("selects the final section when scrolled to the bottom", () => {
    assert.equal(resolveActiveOutlineSection(sections, 690, 500, 1200, 96), "c");
    assert.equal(resolveActiveOutlineSection(sections, 400, 500, 910, 96), "c");
  });
});

void describe("searchSettingsCatalog", () => {
  const flattenLocale = (
    obj: Record<string, unknown>,
    prefix = "",
    out: Record<string, string> = {}
  ): Record<string, string> => {
    for (const [k, v] of Object.entries(obj)) {
      if (!prefix && k === "_meta") continue;
      const next = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        flattenLocale(v as Record<string, unknown>, next, out);
      } else if (typeof v === "string") {
        out[next] = v;
      }
    }
    return out;
  };
  const zhPath = path.default.resolve(
    path.default.dirname(fileURLToPath(import.meta.url)),
    "../i18n/locales/zh-CN.json"
  );
  const zhCN = JSON.parse(fs.default.readFileSync(zhPath, "utf8")) as Record<string, unknown>;
  const zhFlat = flattenLocale(zhCN);
  const mockT = (key: string) => zhFlat[key] ?? key;

  void it("returns empty array for blank query", () => {
    assert.deepEqual(searchSettingsCatalog("   ", desktopNativeFlags, mockT), []);
  });

  void it("finds sec-sec-persistence in security tab for Chinese and English autostart keywords", () => {
    const zhHits = searchSettingsCatalog("\u5f00\u673a\u81ea\u542f\u52a8", desktopNativeFlags, mockT);
    assert.ok(zhHits.length > 0);
    assert.equal(zhHits[0]?.id, "sec-sec-persistence");
    assert.equal(zhHits[0]?.menu, "security");

    const enHits = searchSettingsCatalog("autostart", desktopNativeFlags, mockT);
    assert.ok(enHits.some((r) => r.id === "sec-sec-persistence" && r.menu === "security"));
    assert.equal(enHits[0]?.id, "sec-sec-persistence");
  });

  void it("finds proxy with disclosureId and update/data-saver sections", () => {
    const proxyHits = searchSettingsCatalog("\u4ee3\u7406", desktopNativeFlags, mockT);
    assert.ok(proxyHits.length > 0);
    assert.equal(proxyHits[0]?.id, "sec-net-proxy");
    assert.equal(proxyHits[0]?.menu, "private_net");
    assert.equal(proxyHits[0]?.disclosureId, "sec-net-proxy");

    const updateHits = searchSettingsCatalog("\u66f4\u65b0", desktopNativeFlags, mockT);
    assert.ok(updateHits.some((r) => r.id === "sec-about-update" && r.menu === "about"));
    assert.equal(updateHits[0]?.id, "sec-about-update");

    const dataSaverHits = searchSettingsCatalog("\u7701\u6d41", desktopNativeFlags, mockT);
    assert.equal(dataSaverHits[0]?.id, "sec-general-data-saver");
    assert.equal(dataSaverHits[0]?.menu, "general");

    const fullscreenHits = searchSettingsCatalog("fullscreen", desktopNativeFlags, mockT);
    assert.equal(fullscreenHits[0]?.id, "sec-shortcuts-custom");
    assert.equal(fullscreenHits[0]?.menu, "shortcuts");

    const fullscreenZhHits = searchSettingsCatalog("\u5168\u5c4f", desktopNativeFlags, mockT);
    assert.equal(fullscreenZhHits[0]?.id, "sec-shortcuts-custom");
    assert.equal(fullscreenZhHits[0]?.menu, "shortcuts");
  });

  void it("filters out hidden sections based on platform and cloud flags", () => {
    const webNoAgentCatalog = buildVisibleSettingsSearchCatalog({
      ...desktopNativeFlags,
      isWebRuntime: true,
      agentSupported: false,
      cloudEnabled: false,
    });
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-sec-persistence"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-general-bosskey"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-about-update"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-account-profile"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-general-web-state"), true);
  });
});

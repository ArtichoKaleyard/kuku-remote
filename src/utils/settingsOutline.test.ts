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

const ALL_MENUS: SettingsOutlineMenuSection[] = [
  "general",
  "display",
  "shortcuts",
  "private_net",
  "security",
  "permissions",
  "account",
  "about",
];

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
  void it("includes desktop general host lifecycle sections and omits web local state on native desktop", () => {
    const items = buildDesktopSettingsOutline("general", {
      ...desktopNativeFlags,
      keepAwakeActive: true,
    });
    assert.deepEqual(
      items.map((i) => i.id),
      [
        "sec-general-appearance",
        "sec-host-startup",
        "sec-host-keepawake",
        "sec-host-prelogin",
      ]
    );
    assert.equal(items[2]?.badgeTone, "online");

    const noPreloginNoKeepAwake = buildDesktopSettingsOutline("general", {
      ...desktopNativeFlags,
      keepAwakeSupported: false,
      hasPreloginService: false,
    });
    assert.deepEqual(
      noPreloginNoKeepAwake.map((i) => i.id),
      ["sec-general-appearance", "sec-host-startup"]
    );
  });

  void it("includes web state in general and omits desktop host lifecycle sections on web and mobile", () => {
    const webItems = buildDesktopSettingsOutline("general", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.deepEqual(
      webItems.map((i) => i.id),
      ["sec-general-appearance", "sec-general-web-state"]
    );

    const mobileItems = buildDesktopSettingsOutline("general", {
      ...desktopNativeFlags,
      isNativeMobilePlatform: true,
      keepAwakeSupported: true,
    });
    assert.deepEqual(
      mobileItems.map((i) => i.id),
      ["sec-general-appearance"]
    );
  });

  void it("returns display tab sections with conditional virtual display and badges", () => {
    const desktopDisplay = buildDesktopSettingsOutline("display", {
      ...desktopNativeFlags,
      virtualDisplayActive: true,
      dataSaverEnabled: true,
    });
    assert.deepEqual(
      desktopDisplay.map((i) => i.id),
      [
        "sec-display-virtual",
        "sec-display-stage",
        "sec-display-clipboard-audio",
        "sec-display-codec",
        "sec-general-labs",
        "sec-general-data-saver",
        "sec-general-network-profile",
      ]
    );
    assert.equal(desktopDisplay[0]?.badgeTone, "online");
    assert.equal(desktopDisplay[5]?.badgeTone, "online");

    const webDisplay = buildDesktopSettingsOutline("display", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.equal(webDisplay.some((i) => i.id === "sec-display-virtual"), false);
    assert.deepEqual(
      webDisplay.map((i) => i.id),
      [
        "sec-display-stage",
        "sec-display-clipboard-audio",
        "sec-display-codec",
        "sec-general-labs",
        "sec-general-data-saver",
        "sec-general-network-profile",
      ]
    );

    const noVddDisplay = buildDesktopSettingsOutline("display", {
      ...desktopNativeFlags,
      hasVirtualDisplay: false,
    });
    assert.equal(noVddDisplay.some((i) => i.id === "sec-display-virtual"), false);
  });

  void it("puts shortcut cards in shortcuts tab and hides them on native mobile", () => {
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

    const mobileShortcuts = buildDesktopSettingsOutline("shortcuts", {
      ...desktopNativeFlags,
      isNativeMobilePlatform: true,
    });
    assert.deepEqual(mobileShortcuts, []);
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

  void it("always shows app lock and filters conditional security cards with proper indentation and badges", () => {
    const webMinimal = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      isWebRuntime: true,
      agentSupported: false,
      hasTerminalAndMcp: false,
      hasMcpGateway: false,
    });
    assert.deepEqual(
      webMinimal.map((i) => i.id),
      ["sec-sec-app-lock", "sec-sec-privacy", "sec-sec-encryption"]
    );

    const webWithAgent = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      isWebRuntime: true,
      agentSupported: true,
      hasTerminalAndMcp: false,
      hasMcpGateway: false,
    });
    assert.equal(webWithAgent.some((i) => i.id === "sec-sec-host-totp"), false);
    assert.equal(webWithAgent.some((i) => i.id === "sec-sec-agent-only"), true);
    assert.equal(webWithAgent.some((i) => i.id === "sec-sec-trusted-audit"), true);

    const nativeControllerOnly = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      isWebRuntime: false,
      agentSupported: false,
      hasTerminalAndMcp: false,
      hasMcpGateway: false,
    });
    assert.deepEqual(
      nativeControllerOnly.map((i) => i.id),
      [
        "sec-sec-app-lock",
        "sec-sec-privacy",
        "sec-sec-encryption",
        "sec-sec-remote-power",
      ]
    );

    const full = buildDesktopSettingsOutline("security", {
      ...desktopNativeFlags,
      appLockEnabled: true,
      hostTotpEnabled: true,
      agentOnlyEnabled: true,
      remotePowerActive: true,
      mcpGatewayRunning: true,
    });
    assert.deepEqual(
      full.map((i) => i.id),
      [
        "sec-sec-app-lock",
        "sec-sec-host-shield",
        "sec-sec-guard-lan",
        "sec-sec-privacy",
        "sec-sec-auth-policy",
        "sec-sec-host-totp",
        "sec-sec-agent-only",
        "sec-sec-trusted-audit",
        "sec-sec-encryption",
        "sec-sec-terminal-mcp",
        "sec-sec-remote-power",
        "sec-sec-mcp-gateway",
      ]
    );
    const byId = new Map(full.map((item) => [item.id, item]));
    assert.equal(byId.get("sec-sec-app-lock")?.badgeTone, "online");
    assert.equal(byId.get("sec-sec-host-shield")?.badgeTone, "online");
    assert.equal(byId.get("sec-sec-guard-lan")?.indent, true);
    assert.equal(byId.get("sec-sec-host-totp")?.indent, true);
    assert.equal(byId.get("sec-sec-host-totp")?.badgeTone, "online");
    assert.equal(byId.get("sec-sec-agent-only")?.indent, true);
    assert.equal(byId.get("sec-sec-agent-only")?.badgeTone, "online");
    assert.equal(byId.get("sec-sec-trusted-audit")?.indent, true);
    assert.equal(byId.get("sec-sec-remote-power")?.badgeTone, "online");
    assert.equal(byId.get("sec-sec-mcp-gateway")?.badgeTone, "online");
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

  void it("returns about and conditional account sections with indented sub-items", () => {
    const about = buildDesktopSettingsOutline("about", desktopNativeFlags);
    assert.deepEqual(
      about.map((i) => i.id),
      ["sec-about-update", "sec-about-app", "sec-about-changelog"]
    );

    const signedInAccount = buildDesktopSettingsOutline("account", desktopNativeFlags);
    assert.deepEqual(
      signedInAccount.map((i) => i.id),
      [
        "sec-account-profile",
        "sec-account-totp",
        "sec-account-cloud-sync",
        "sec-account-oauth",
        "sec-account-devices",
      ]
    );
    assert.equal(signedInAccount[1]?.indent, true);
    assert.equal(signedInAccount[2]?.indent, true);
    assert.equal(signedInAccount[3]?.indent, true);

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

  void it("assigns a non-empty icon identifier to every outline item across all 8 tabs", () => {
    for (const menu of ALL_MENUS) {
      const items = buildDesktopSettingsOutline(menu, desktopNativeFlags);
      assert.ok(items.length > 0, `expected items for tab ${menu}`);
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

  void it("keeps search catalog 100% synchronized with every outline item across all 8 tabs", () => {
    const scenarios: SettingsOutlineFlags[] = [
      desktopNativeFlags,
      { ...desktopNativeFlags, isWebRuntime: true },
      { ...desktopNativeFlags, isNativeMobilePlatform: true },
      { ...desktopNativeFlags, agentSupported: false, signedIn: false },
    ];
    for (const flags of scenarios) {
      const catalog = buildVisibleSettingsSearchCatalog(flags);
      const catalogByKey = new Map(catalog.map((e) => [`${e.menu}:${e.id}`, e]));
      for (const menu of ALL_MENUS) {
        const outline = buildDesktopSettingsOutline(menu, flags);
        for (const item of outline) {
          const entry = catalogByKey.get(`${menu}:${item.id}`);
          assert.ok(entry, `missing search catalog entry for ${menu}:${item.id}`);
          assert.equal(entry.labelKey, item.labelKey);
          assert.equal(entry.icon, item.icon);
          assert.equal(entry.disclosureId, item.disclosureId);
        }
      }
    }
  });

  void it("returns empty array for blank query", () => {
    assert.deepEqual(searchSettingsCatalog("   ", desktopNativeFlags, mockT), []);
  });

  void it("matches all required bilingual queries to their target sections", () => {
    const cases: Array<{ query: string; id: string; menu: SettingsOutlineMenuSection }> = [
      { query: "\u865a\u62df\u663e\u793a\u5c4f", id: "sec-display-virtual", menu: "display" },
      { query: "virtual display", id: "sec-display-virtual", menu: "display" },
      { query: "\u4fdd\u6d3b", id: "sec-host-keepawake", menu: "general" },
      { query: "\u5408\u76d6", id: "sec-host-keepawake", menu: "general" },
      { query: "keep awake", id: "sec-host-keepawake", menu: "general" },
      { query: "\u9632\u4f11\u7720", id: "sec-host-keepawake", menu: "general" },
      { query: "\u9501\u5b9a\u5ba2\u6237\u7aef", id: "sec-sec-app-lock", menu: "security" },
      { query: "app lock", id: "sec-sec-app-lock", menu: "security" },
      { query: "2FA", id: "sec-sec-host-totp", menu: "security" },
      { query: "\u540c\u8d26\u53f7", id: "sec-sec-host-totp", menu: "security" },
      { query: "AV1", id: "sec-display-codec", menu: "display" },
      { query: "\u6df7\u5408", id: "sec-general-labs", menu: "display" },
      { query: "\u5f00\u673a\u81ea\u542f", id: "sec-host-startup", menu: "general" },
      { query: "\u9884\u767b\u5f55", id: "sec-host-prelogin", menu: "general" },
      { query: "\u53ea\u53d7\u63a7", id: "sec-sec-agent-only", menu: "security" },
      { query: "\u4fe1\u4efb\u8bbe\u5907", id: "sec-sec-trusted-audit", menu: "security" },
      { query: "\u5ba1\u8ba1\u65e5\u5fd7", id: "sec-sec-trusted-audit", menu: "security" },
      { query: "\u526a\u8d34\u677f", id: "sec-display-clipboard-audio", menu: "display" },
      { query: "\u9ea6\u514b\u98ce", id: "sec-display-clipboard-audio", menu: "display" },
    ];
    for (const tc of cases) {
      const hits = searchSettingsCatalog(tc.query, desktopNativeFlags, mockT);
      assert.ok(
        hits.some((r) => r.id === tc.id && r.menu === tc.menu),
        `expected query "${tc.query}" to match ${tc.menu}:${tc.id}, got ${JSON.stringify(
          hits.map((h) => `${h.menu}:${h.id}`)
        )}`
      );
    }
  });

  void it("finds proxy with disclosureId and update/data-saver/fullscreen sections", () => {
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
    assert.equal(dataSaverHits[0]?.menu, "display");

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
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-host-startup"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-host-keepawake"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-host-prelogin"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-display-virtual"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-general-bosskey"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-about-update"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-account-profile"), false);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-general-web-state"), true);
    assert.equal(webNoAgentCatalog.some((e) => e.id === "sec-sec-app-lock"), true);
  });
});

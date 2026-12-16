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
  buildDesktopSettingsOutline,
  getPrivateNetDisclosureIds,
  resolveActiveOutlineSection,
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
        "sec-general-shortcuts",
        "sec-general-bosskey",
        "sec-general-network-profile",
      ]
    );
  });

  void it("includes web state and omits boss key in web controller runtime", () => {
    const items = buildDesktopSettingsOutline("general", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.deepEqual(
      items.map((i) => i.id),
      [
        "sec-general-appearance",
        "sec-general-session",
        "sec-general-shortcuts",
        "sec-general-network-profile",
        "sec-general-web-state",
      ]
    );
  });

  void it("links private_net disclosures and sets online badge when private cloud is enabled", () => {
    const items = buildDesktopSettingsOutline("private_net", {
      ...desktopNativeFlags,
      privateCloudEnabled: true,
    });
    assert.equal(items.length, 6);
    assert.equal(items[0]?.id, "sec-net-private");
    assert.equal(items[0]?.disclosureId, "sec-net-private");
    assert.equal(items[0]?.badgeTone, "online");
    assert.equal(items[3]?.disclosureId, undefined);
    assert.equal(items[4]?.disclosureId, "sec-net-qos");
    assert.equal(items[5]?.disclosureId, "sec-net-p2p");

    const webItems = buildDesktopSettingsOutline("private_net", {
      ...desktopNativeFlags,
      isWebRuntime: true,
    });
    assert.equal(webItems.length, 5);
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
        "sec-sec-privacy",
        "sec-sec-encryption",
        "sec-sec-host-shield",
        "sec-sec-auth-policy",
        "sec-sec-terminal-mcp",
        "sec-sec-persistence",
        "sec-sec-remote-power",
        "sec-sec-mcp-gateway",
      ]
    );
    assert.equal(full[2]?.badgeTone, "online");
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
      ["sec-net-private", "sec-net-relay", "sec-net-proxy", "sec-net-qos", "sec-net-p2p"]
    );
    assert.deepEqual(
      getPrivateNetDisclosureIds({ isWebRuntime: true, agentSupported: true }),
      ["sec-net-private", "sec-net-relay", "sec-net-proxy", "sec-net-qos"]
    );
    assert.deepEqual(
      getPrivateNetDisclosureIds({ isWebRuntime: false, agentSupported: false }),
      ["sec-net-private", "sec-net-relay", "sec-net-proxy", "sec-net-qos"]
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

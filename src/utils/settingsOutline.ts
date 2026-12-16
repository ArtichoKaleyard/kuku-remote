export type SettingsOutlineMenuSection =
  | "account"
  | "private_net"
  | "security"
  | "permissions"
  | "general"
  | "about";

export type SettingsOutlineIcon =
  | "palette"
  | "sliders"
  | "keyboard"
  | "eye-off"
  | "activity"
  | "database"
  | "cloud"
  | "route"
  | "network"
  | "lock"
  | "shield"
  | "folder"
  | "key"
  | "terminal"
  | "server"
  | "cpu"
  | "refresh"
  | "info"
  | "history"
  | "user"
  | "monitor"
  | "power";

export interface SettingsOutlineItem {
  id: string;
  labelKey: string;
  icon: SettingsOutlineIcon;
  disclosureId?: string;
  badgeTone?: "online" | "active" | "warning";
}

export interface SettingsOutlineFlags {
  isNativeMobilePlatform: boolean;
  isWebRuntime: boolean;
  privateCloudEnabled: boolean;
  agentSupported: boolean;
  hostListening: boolean;
  hasTerminalAndMcp: boolean;
  hasMcpGateway: boolean;
  mcpGatewayRunning: boolean;
  remotePowerActive: boolean;
  signedIn: boolean;
}

/**
 * Returns the ordered disclosure IDs currently rendered in the Network tab
 * so "Expand all / Collapse all" only targets visible disclosures.
 */
export function getPrivateNetDisclosureIds(
  flags: Pick<SettingsOutlineFlags, "isWebRuntime" | "agentSupported">
): string[] {
  const ids = ["sec-net-private", "sec-net-relay", "sec-net-proxy", "sec-net-qos"];
  if (!flags.isWebRuntime && flags.agentSupported) {
    ids.push("sec-net-p2p");
  }
  return ids;
}

/**
 * Returns the ordered right-side outline sections for the active desktop
 * settings tab, filtering out conditional cards that are not rendered.
 */
export function buildDesktopSettingsOutline(
  menu: SettingsOutlineMenuSection,
  flags: SettingsOutlineFlags
): SettingsOutlineItem[] {
  switch (menu) {
    case "general": {
      const items: SettingsOutlineItem[] = [
        {
          id: "sec-general-appearance",
          labelKey: "desk.secGeneralAppearance",
          icon: "palette",
        },
        {
          id: "sec-general-session",
          labelKey: "desk.secGeneralSession",
          icon: "sliders",
        },
      ];
      if (!flags.isNativeMobilePlatform) {
        items.push({
          id: "sec-general-shortcuts",
          labelKey: "desk.secGeneralShortcuts",
          icon: "keyboard",
        });
      }
      if (!flags.isNativeMobilePlatform && !flags.isWebRuntime) {
        items.push({
          id: "sec-general-bosskey",
          labelKey: "desk.secGeneralBossKey",
          icon: "eye-off",
        });
      }
      items.push({
        id: "sec-general-network-profile",
        labelKey: "desk.secGeneralNetProfile",
        icon: "activity",
      });
      if (flags.isWebRuntime) {
        items.push({
          id: "sec-general-web-state",
          labelKey: "desk.secWebLocalState",
          icon: "database",
        });
      }
      return items;
    }

    case "private_net": {
      const items: SettingsOutlineItem[] = [
        {
          id: "sec-net-private",
          labelKey: "desk.privateHead",
          icon: "cloud",
          disclosureId: "sec-net-private",
          badgeTone: flags.privateCloudEnabled ? "online" : undefined,
        },
        {
          id: "sec-net-relay",
          labelKey: "desk.nodeHead",
          icon: "route",
          disclosureId: "sec-net-relay",
        },
        {
          id: "sec-net-proxy",
          labelKey: "desk.proxyHead",
          icon: "network",
          disclosureId: "sec-net-proxy",
        },
        {
          id: "sec-net-encryption",
          labelKey: "desk.secDirectEncryption",
          icon: "lock",
        },
        {
          id: "sec-net-qos",
          labelKey: "desk.secNetQos",
          icon: "activity",
          disclosureId: "sec-net-qos",
        },
      ];
      if (!flags.isWebRuntime && flags.agentSupported) {
        items.push({
          id: "sec-net-p2p",
          labelKey: "desk.secNetP2p",
          icon: "network",
          disclosureId: "sec-net-p2p",
        });
      }
      return items;
    }

    case "security": {
      const items: SettingsOutlineItem[] = [
        {
          id: "sec-sec-privacy",
          labelKey: "desk.secPrivacyDefaults",
          icon: "eye-off",
        },
        {
          id: "sec-sec-encryption",
          labelKey: "desk.secDirectEncryption",
          icon: "lock",
        },
      ];
      if (flags.agentSupported) {
        items.push(
          {
            id: "sec-sec-host-shield",
            labelKey: "desk.secHostShield",
            icon: "shield",
            badgeTone: flags.hostListening ? "online" : undefined,
          },
          {
            id: "sec-sec-auth-policy",
            labelKey: "desk.secAuthPolicy",
            icon: "key",
          }
        );
        if (flags.hasTerminalAndMcp) {
          items.push({
            id: "sec-sec-terminal-mcp",
            labelKey: "desk.secTerminalAndPorts",
            icon: "terminal",
          });
        }
        items.push({
          id: "sec-sec-persistence",
          labelKey: "desk.secHostPersistence",
          icon: "server",
        });
      }
      if (!flags.isWebRuntime) {
        items.push({
          id: "sec-sec-remote-power",
          labelKey: "desk.secRemotePower",
          icon: "power",
          badgeTone: flags.remotePowerActive ? "online" : undefined,
        });
      }
      if (flags.hasMcpGateway) {
        items.push({
          id: "sec-sec-mcp-gateway",
          labelKey: "desk.secMcpGateway",
          icon: "cpu",
          badgeTone: flags.mcpGatewayRunning ? "online" : undefined,
        });
      }
      return items;
    }

    case "permissions": {
      const items: SettingsOutlineItem[] = [
        {
          id: "sec-perm-system",
          labelKey: "desk.secPermSystem",
          icon: "shield",
        },
        {
          id: "sec-perm-clipboard-files",
          labelKey: "desk.secPermClipboardFiles",
          icon: "folder",
        },
      ];
      if (flags.agentSupported) {
        items.push({
          id: "sec-perm-file-scope",
          labelKey: "desk.secPermFileScope",
          icon: "lock",
        });
      }
      return items;
    }

    case "about":
      return [
        { id: "sec-about-update", labelKey: "desk.secAboutUpdate", icon: "refresh" },
        { id: "sec-about-app", labelKey: "desk.secAboutApp", icon: "info" },
        { id: "sec-about-changelog", labelKey: "desk.secAboutChangelog", icon: "history" },
      ];

    case "account": {
      const items: SettingsOutlineItem[] = [
        { id: "sec-account-profile", labelKey: "desk.secAccountProfile", icon: "user" },
      ];
      if (flags.signedIn) {
        items.push({
          id: "sec-account-devices",
          labelKey: "desk.secAccountDevices",
          icon: "monitor",
        });
      }
      if (flags.isWebRuntime) {
        items.push({
          id: "sec-account-web-state",
          labelKey: "desk.secWebLocalState",
          icon: "database",
        });
      }
      return items;
    }
  }
}

/**
 * Picks the active outline anchor based on current scroll position inside the
 * settings main scroll container.
 */
export function resolveActiveOutlineSection(
  sections: Array<{ id: string; top: number }>,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  thresholdPx = 96
): string | null {
  if (sections.length === 0) return null;
  if (scrollHeight > clientHeight && scrollTop + clientHeight >= scrollHeight - 24) {
    return sections[sections.length - 1].id;
  }
  const cutoff = scrollTop + thresholdPx;
  let active = sections[0].id;
  for (const sec of sections) {
    if (sec.top <= cutoff) {
      active = sec.id;
    } else {
      break;
    }
  }
  return active;
}

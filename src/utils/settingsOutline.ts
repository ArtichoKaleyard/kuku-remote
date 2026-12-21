export type SettingsOutlineMenuSection =
  | "account"
  | "private_net"
  | "security"
  | "permissions"
  | "shortcuts"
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
  cloudEnabled?: boolean;
  isMobileUi?: boolean;
}

export interface SettingsSearchCatalogEntry {
  id: string;
  menu: SettingsOutlineMenuSection;
  labelKey: string;
  keywordsKey: string;
  disclosureId?: string;
  icon: SettingsOutlineIcon;
  keywords: string;
}

export interface SettingsSearchResult extends SettingsSearchCatalogEntry {
  title: string;
  menuLabel: string;
  score: number;
}

/**
 * Returns the ordered disclosure IDs currently rendered in the Network tab
 * so "Expand all / Collapse all" only targets visible disclosures.
 */
export function getPrivateNetDisclosureIds(
  flags: Pick<SettingsOutlineFlags, "isWebRuntime" | "agentSupported">
): string[] {
  const ids = ["sec-net-relay", "sec-net-proxy", "sec-net-qos"];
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

    case "shortcuts": {
      if (flags.isNativeMobilePlatform) {
        return [];
      }
      const items: SettingsOutlineItem[] = [
        {
          id: "sec-shortcuts-custom",
          labelKey: "desk.secShortcutsCustom",
          icon: "keyboard",
        },
        {
          id: "sec-general-shortcuts",
          labelKey: "desk.secGeneralShortcuts",
          icon: "sliders",
        },
      ];
      if (!flags.isWebRuntime) {
        items.push({
          id: "sec-general-bosskey",
          labelKey: "desk.secGeneralBossKey",
          icon: "eye-off",
        });
      }
      return items;
    }

    case "private_net": {
      const items: SettingsOutlineItem[] = [
        {
          id: "sec-net-relay",
          labelKey: "desk.nodeHead",
          icon: "route",
          disclosureId: "sec-net-relay",
          badgeTone: flags.privateCloudEnabled ? "online" : undefined,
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
      const items: SettingsOutlineItem[] = [];
      if (flags.agentSupported) {
        items.push({
          id: "sec-sec-host-shield",
          labelKey: "desk.secHostShield",
          icon: "shield",
          badgeTone: flags.hostListening ? "online" : undefined,
        });
      }
      items.push(
        {
          id: "sec-sec-privacy",
          labelKey: "desk.secPrivacyDefaults",
          icon: "eye-off",
        },
        {
          id: "sec-sec-encryption",
          labelKey: "desk.secDirectEncryption",
          icon: "lock",
        }
      );
      if (flags.agentSupported) {
        items.push({
          id: "sec-sec-auth-policy",
          labelKey: "desk.secAuthPolicy",
          icon: "key",
        });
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

const MENU_LABEL_KEYS: Record<SettingsOutlineMenuSection, string> = {
  general: "desk.gen",
  shortcuts: "desk.shortcuts",
  private_net: "desk.net",
  security: "desk.sec",
  permissions: "desk.perm",
  about: "desk.about",
  account: "desk.acct",
};

/**
 * Builds the visibility-filtered settings search catalog across all tabs so users
 * can jump straight to any rendered card or disclosure by Chinese/English keywords.
 */
export function buildVisibleSettingsSearchCatalog(
  flags: SettingsOutlineFlags
): SettingsSearchCatalogEntry[] {
  const cloudEnabled = flags.cloudEnabled !== false;
  const entries: SettingsSearchCatalogEntry[] = [
    {
      id: "sec-general-appearance",
      menu: "general",
      labelKey: "desk.secGeneralAppearance",
      keywordsKey: "desk.searchKwGeneralAppearance",
      icon: "palette",
      keywords:
        "appearance theme dark light palette accent color language locale layout device name",
    },
    {
      id: "sec-general-session",
      menu: "general",
      labelKey: "desk.secGeneralSession",
      keywordsKey: "desk.searchKwGeneralSession",
      icon: "sliders",
      keywords:
        "session background keep connection clipboard smart clipboard audio sound mic microphone pip top bar toolbar floating ball long press keyboard orientation",
    },
  ];

  if (!flags.isNativeMobilePlatform) {
    entries.push(
      {
        id: "sec-shortcuts-custom",
        menu: "shortcuts",
        labelKey: "desk.secShortcutsCustom",
        keywordsKey: "desk.searchKwShortcutsCustom",
        icon: "keyboard",
        keywords:
          "custom shortcut hotkey fullscreen toggle topbar monitor mouse lock exit stage keybinding",
      },
      {
        id: "sec-general-shortcuts",
        menu: "shortcuts",
        labelKey: "desk.secGeneralShortcuts",
        keywordsKey: "desk.searchKwGeneralShortcuts",
        icon: "sliders",
        keywords:
          "minimap shortcut keymap modifier system keys trackpad gesture double tap esc spacebar hand pan",
      }
    );
  }

  if (!flags.isNativeMobilePlatform && !flags.isWebRuntime) {
    entries.push({
      id: "sec-general-bosskey",
      menu: "shortcuts",
      labelKey: "desk.secGeneralBossKey",
      keywordsKey: "desk.searchKwGeneralBosskey",
      icon: "eye-off",
      keywords: "boss key hide hotkey panic mute tray",
    });
  }

  entries.push(
    {
      id: "sec-general-data-saver",
      menu: "general",
      labelKey: "kuku.globalDataSaverTitle",
      keywordsKey: "desk.searchKwGeneralDataSaver",
      icon: "activity",
      keywords: "data saver bandwidth idle zero fps",
    },
    {
      id: "sec-general-network-profile",
      menu: "general",
      labelKey: "desk.secGeneralNetProfile",
      keywordsKey: "desk.searchKwGeneralNetProfile",
      icon: "activity",
      keywords: "dynamic network profile bitrate ceiling cap lan wan relay quality",
    }
  );

  if (flags.isWebRuntime) {
    entries.push({
      id: "sec-general-web-state",
      menu: "general",
      labelKey: "desk.secWebLocalState",
      keywordsKey: "desk.searchKwGeneralWebState",
      icon: "database",
      keywords: "web local state cache storage wipe reset",
    });
  }

  entries.push(
    {
      id: "sec-net-relay",
      menu: "private_net",
      labelKey: "desk.nodeHead",
      keywordsKey: "desk.searchKwNetRelay",
      disclosureId: "sec-net-relay",
      icon: "route",
      keywords:
        "relay private cloud self hosted node latency probe import export sync",
    },
    {
      id: "sec-net-proxy",
      menu: "private_net",
      labelKey: "desk.proxyHead",
      keywordsKey: "desk.searchKwNetProxy",
      disclosureId: "sec-net-proxy",
      icon: "network",
      keywords: "proxy system proxy custom proxy socks bypass",
    },
    {
      id: "sec-net-encryption",
      menu: "private_net",
      labelKey: "desk.secDirectEncryption",
      keywordsKey: "desk.searchKwNetEncryption",
      icon: "lock",
      keywords: "encryption cipher direct wan p2p unencrypted",
    },
    {
      id: "sec-net-qos",
      menu: "private_net",
      labelKey: "desk.secNetQos",
      keywordsKey: "desk.searchKwNetQos",
      disclosureId: "sec-net-qos",
      icon: "activity",
      keywords: "routing force relay p2p first tcp websocket",
    }
  );

  if (!flags.isWebRuntime && flags.agentSupported) {
    entries.push({
      id: "sec-net-p2p",
      menu: "private_net",
      labelKey: "desk.secNetP2p",
      keywordsKey: "desk.searchKwNetP2p",
      disclosureId: "sec-net-p2p",
      icon: "network",
      keywords: "port forwarding external host wan",
    });
  }

  if (flags.isMobileUi) {
    entries.push({
      id: "sec-sec-app-lock",
      menu: "security",
      labelKey: "kuku.appLockCardTitle",
      keywordsKey: "desk.searchKwSecAppLock",
      icon: "lock",
      keywords: "app lock gesture biometric",
    });
  }

  entries.push(
    {
      id: "sec-sec-privacy",
      menu: "security",
      labelKey: "desk.secPrivacyDefaults",
      keywordsKey: "desk.searchKwSecPrivacy",
      icon: "eye-off",
      keywords: "privacy blackout screen lock on exit",
    },
    {
      id: "sec-sec-encryption",
      menu: "security",
      labelKey: "desk.secDirectEncryption",
      keywordsKey: "desk.searchKwSecEncryption",
      icon: "lock",
      keywords: "direct encryption cipher security",
    }
  );

  if (flags.agentSupported) {
    entries.push(
      {
        id: "sec-sec-host-shield",
        menu: "security",
        labelKey: "desk.secHostShield",
        keywordsKey: "desk.searchKwSecHostShield",
        icon: "shield",
        keywords: "host shield listening capture accessibility agent only mode",
      },
      {
        id: "sec-sec-auth-policy",
        menu: "security",
        labelKey: "desk.secAuthPolicy",
        keywordsKey: "desk.searchKwSecAuthPolicy",
        icon: "key",
        keywords:
          "auth password pin dynamic code token trusted device audit zero trust",
      }
    );
    if (flags.hasTerminalAndMcp) {
      entries.push({
        id: "sec-sec-terminal-mcp",
        menu: "security",
        labelKey: "desk.secTerminalAndPorts",
        keywordsKey: "desk.searchKwSecTerminalMcp",
        icon: "terminal",
        keywords: "terminal ports tunnel forwarding power",
      });
    }
    entries.push({
      id: "sec-sec-persistence",
      menu: "security",
      labelKey: "desk.secHostPersistence",
      keywordsKey: "desk.searchKwSecPersistence",
      icon: "server",
      keywords: "autostart launch at login startup tray background silent service",
    });
  }

  if (!flags.isWebRuntime) {
    entries.push({
      id: "sec-sec-remote-power",
      menu: "security",
      labelKey: "desk.secRemotePower",
      keywordsKey: "desk.searchKwSecRemotePower",
      icon: "power",
      keywords: "wake on lan power",
    });
  }

  if (flags.hasMcpGateway && !flags.isMobileUi) {
    entries.push({
      id: "sec-sec-mcp-gateway",
      menu: "security",
      labelKey: "desk.secMcpGateway",
      keywordsKey: "desk.searchKwSecMcpGateway",
      icon: "cpu",
      keywords: "mcp gateway ai agent server",
    });
  }

  entries.push(
    {
      id: "sec-perm-system",
      menu: "permissions",
      labelKey: "desk.secPermSystem",
      keywordsKey: "desk.searchKwPermSystem",
      icon: "shield",
      keywords: "permissions capture accessibility firewall admin autostart",
    },
    {
      id: "sec-perm-clipboard-files",
      menu: "permissions",
      labelKey: "desk.secPermClipboardFiles",
      keywordsKey: "desk.searchKwPermClipboardFiles",
      icon: "folder",
      keywords: "clipboard file sync transfer",
    }
  );

  if (flags.agentSupported) {
    entries.push({
      id: "sec-perm-file-scope",
      menu: "permissions",
      labelKey: "desk.secPermFileScope",
      keywordsKey: "desk.searchKwPermFileScope",
      icon: "lock",
      keywords: "file scope sandbox read write directory",
    });
  }

  if (cloudEnabled) {
    entries.push({
      id: "sec-about-update",
      menu: "about",
      labelKey: "desk.secAboutUpdate",
      keywordsKey: "desk.searchKwAboutUpdate",
      icon: "refresh",
      keywords: "rollback update upgrade version",
    });
  }

  entries.push({
    id: "sec-about-app",
    menu: "about",
    labelKey: "desk.secAboutApp",
    keywordsKey: "desk.searchKwAboutApp",
    icon: "info",
    keywords: "feedback issue bug report version",
  });

  if (cloudEnabled) {
    entries.push({
      id: "sec-about-changelog",
      menu: "about",
      labelKey: "desk.secAboutChangelog",
      keywordsKey: "desk.searchKwAboutChangelog",
      icon: "history",
      keywords: "changelog release notes history",
    });
  }

  if (cloudEnabled) {
    entries.push({
      id: "sec-account-profile",
      menu: "account",
      labelKey: "desk.secAccountProfile",
      keywordsKey: "desk.searchKwAccountProfile",
      icon: "user",
      keywords: "account profile avatar email login sign out password oauth",
    });
    if (flags.signedIn) {
      entries.push({
        id: "sec-account-devices",
        menu: "account",
        labelKey: "desk.secAccountDevices",
        keywordsKey: "desk.searchKwAccountDevices",
        icon: "monitor",
        keywords: "devices sessions sign out",
      });
    }
    if (flags.isWebRuntime) {
      entries.push({
        id: "sec-account-web-state",
        menu: "account",
        labelKey: "desk.secWebLocalState",
        keywordsKey: "desk.searchKwAccountWebState",
        icon: "database",
        keywords: "web local state cache",
      });
    }
  }

  return entries;
}

/**
 * Searches visible settings entries by localized title, tab label, and rich bilingual aliases.
 */
export function searchSettingsCatalog(
  query: string,
  flags: SettingsOutlineFlags,
  t: (key: string) => string
): SettingsSearchResult[] {
  const normQuery = query.trim().toLowerCase();
  if (!normQuery) return [];
  const compactQuery = normQuery.replace(/[\s\-_]+/g, "");
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  const catalog = buildVisibleSettingsSearchCatalog(flags);
  const results: SettingsSearchResult[] = [];

  for (const entry of catalog) {
    const title = t(entry.labelKey);
    const menuLabel = t(MENU_LABEL_KEYS[entry.menu]);
    const localizedKeywords = t(entry.keywordsKey);
    const cleanLocalizedKw =
      localizedKeywords === entry.keywordsKey ? "" : localizedKeywords;
    const titleLower = title.toLowerCase();
    const menuLower = menuLabel.toLowerCase();
    const kwLower = `${entry.keywords} ${cleanLocalizedKw}`.toLowerCase();
    const combined = `${titleLower} ${menuLower} ${kwLower}`;
    const compactCombined = combined.replace(/[\s\-_]+/g, "");

    const allTokensMatch =
      tokens.every((tok) => combined.includes(tok)) ||
      (compactQuery.length > 0 && compactCombined.includes(compactQuery));
    if (!allTokensMatch) continue;

    let score = 0;
    if (titleLower === normQuery) score += 200;
    else if (titleLower.startsWith(normQuery)) score += 140;
    else if (titleLower.includes(normQuery)) score += 100;

    if (kwLower.includes(normQuery)) score += 70;
    else if (compactQuery.length > 0 && compactCombined.includes(compactQuery)) score += 50;

    if (menuLower.includes(normQuery)) score += 30;

    for (const tok of tokens) {
      if (titleLower.includes(tok)) score += 35;
      else if (kwLower.includes(tok)) score += 20;
      else if (menuLower.includes(tok)) score += 10;
    }

    results.push({
      ...entry,
      title,
      menuLabel,
      score,
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

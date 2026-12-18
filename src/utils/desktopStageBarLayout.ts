export type DesktopStageBarTier = "wide" | "medium" | "narrow" | "compact";

export interface DesktopStageBarLayout {
  tier: DesktopStageBarTier;
  isCompact: boolean;
  useShortTransportLabel: boolean;
  showHudInline: boolean;
  showHudRes: boolean;
  showHudSpeed: boolean;
  showElapsedTimer: boolean;
  showTabDisplayBadge: boolean;
  showUserChipText: boolean;
}

/**
 * Resolves the responsive preset tier for the desktop stage top bar based on
 * the current viewport width, visible tab count, and macOS traffic-light inset.
 */
export function resolveDesktopStageBarLayout(
  viewportWidth: number,
  tabCount = 1,
  hasMacTrafficLightInset = false
): DesktopStageBarLayout {
  if (!(viewportWidth > 0)) {
    return {
      tier: "wide",
      isCompact: false,
      useShortTransportLabel: false,
      showHudInline: true,
      showHudRes: true,
      showHudSpeed: true,
      showElapsedTimer: true,
      showTabDisplayBadge: true,
      showUserChipText: true,
    };
  }

  const extraTabs = Math.min(Math.max(Math.floor(tabCount) - 1, 0), 4);
  const effectiveWidth =
    viewportWidth - (hasMacTrafficLightInset ? 66 : 0) - extraTabs * 120;

  if (effectiveWidth >= 1360) {
    return {
      tier: "wide",
      isCompact: false,
      useShortTransportLabel: false,
      showHudInline: true,
      showHudRes: true,
      showHudSpeed: true,
      showElapsedTimer: true,
      showTabDisplayBadge: true,
      showUserChipText: true,
    };
  }

  if (effectiveWidth >= 1060) {
    return {
      tier: "medium",
      isCompact: false,
      useShortTransportLabel: true,
      showHudInline: true,
      showHudRes: true,
      showHudSpeed: false,
      showElapsedTimer: false,
      showTabDisplayBadge: true,
      showUserChipText: true,
    };
  }

  if (effectiveWidth >= 820) {
    return {
      tier: "narrow",
      isCompact: false,
      useShortTransportLabel: true,
      showHudInline: true,
      showHudRes: false,
      showHudSpeed: false,
      showElapsedTimer: false,
      showTabDisplayBadge: false,
      showUserChipText: false,
    };
  }

  return {
    tier: "compact",
    isCompact: true,
    useShortTransportLabel: true,
    showHudInline: false,
    showHudRes: false,
    showHudSpeed: false,
    showElapsedTimer: false,
    showTabDisplayBadge: false,
    showUserChipText: false,
  };
}

/**
 * Extracts the concise primary transport badge label (e.g., "局域网 P2P") from
 * a full segmented transport string ("局域网 P2P · 同子网 · UDP · 不加密") while
 * leaving full details for tooltips and click popovers.
 */
export function compactTransportBadgeLabel(fullLabel: string): string {
  const firstSegment = fullLabel.split(" · ")[0]?.trim();
  return firstSegment || fullLabel.trim();
}

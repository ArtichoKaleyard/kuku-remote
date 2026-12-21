import type { ActiveControllerSessionView } from "../types/remote.ts";

export const HOST_GUARD_EXPANDED_WIDTH_THRESHOLD = 300;
export const HOST_GUARD_COLLAPSE_RESIZE_GRACE_MS = 600;

export interface GuardCollapseStatusInput {
  collapsed: boolean;
  prevSessionIds: readonly string[];
  nextSessionIds: readonly string[];
  hasPendingApproval: boolean;
}

export interface GuardCollapseStatusResult {
  nextCollapsed: boolean;
  shouldSyncExpandToHost: boolean;
  nextSessionIds: string[];
}

export interface GuardCollapseViewportInput {
  collapsed: boolean;
  viewportWidth: number;
  nowMs: number;
  collapsePendingUntilMs: number;
}

export interface GuardCollapseViewportResult {
  nextCollapsed: boolean;
  nextCollapsePendingUntilMs: number;
}

function normalizeSessionIds(rawIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawIds) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Reconciles the floating host guard banner's collapsed state against incoming host status
 * updates so disconnecting (or a fast disconnect -> reconnect that skips an empty poll)
 * never leaves the next session rendered in collapsed layout inside an expanded window.
 */
export function resolveGuardCollapseOnStatusUpdate(
  input: GuardCollapseStatusInput
): GuardCollapseStatusResult {
  const normalizedNext = normalizeSessionIds(input.nextSessionIds);

  if (input.hasPendingApproval) {
    return {
      nextCollapsed: false,
      shouldSyncExpandToHost: false,
      nextSessionIds: normalizedNext,
    };
  }

  if (normalizedNext.length === 0) {
    return {
      nextCollapsed: false,
      shouldSyncExpandToHost: false,
      nextSessionIds: [],
    };
  }

  const normalizedPrev = normalizeSessionIds(input.prevSessionIds);
  if (input.collapsed && normalizedPrev.length > 0) {
    const prevSet = new Set(normalizedPrev);
    const hasOverlap = normalizedNext.some((id) => prevSet.has(id));
    if (!hasOverlap) {
      return {
        nextCollapsed: false,
        shouldSyncExpandToHost: true,
        nextSessionIds: normalizedNext,
      };
    }
  }

  return {
    nextCollapsed: input.collapsed,
    shouldSyncExpandToHost: false,
    nextSessionIds: normalizedNext,
  };
}

/**
 * Reconciles React's `collapsed` flag against the actual floating window width so an expanded
 * `host-guard-banner` window (476px) never stays stuck rendering the compact collapsed bar.
 */
export function resolveGuardCollapseFromViewport(
  input: GuardCollapseViewportInput
): GuardCollapseViewportResult {
  if (!Number.isFinite(input.viewportWidth) || input.viewportWidth <= 0) {
    return {
      nextCollapsed: input.collapsed,
      nextCollapsePendingUntilMs: input.collapsePendingUntilMs,
    };
  }

  if (input.viewportWidth < HOST_GUARD_EXPANDED_WIDTH_THRESHOLD) {
    return {
      nextCollapsed: input.collapsed,
      nextCollapsePendingUntilMs: 0,
    };
  }

  if (input.collapsed && input.nowMs >= input.collapsePendingUntilMs) {
    return {
      nextCollapsed: false,
      nextCollapsePendingUntilMs: 0,
    };
  }

  return {
    nextCollapsed: input.collapsed,
    nextCollapsePendingUntilMs: input.collapsePendingUntilMs,
  };
}

export type GuardActivityTranslateFn = (
  key: string,
  params?: Record<string, string | number>
) => string;

/**
 * Maps a connected controller's latest activity kind/detail onto the localized status string
 * displayed in the Host Guard banner.
 */
export function formatControllerActivityText(
  t: GuardActivityTranslateFn,
  sess: ActiveControllerSessionView
): string {
  const rawDetail = (sess.last_activity_detail ?? "").trim();
  const shortDetail = rawDetail ? rawDetail.split(/[\\/]/).pop() ?? rawDetail : "";
  switch (sess.last_activity_kind) {
    case "mouse_click":
      return t("kuku.guardActMouseClick");
    case "mouse_move":
      return t("kuku.guardActMouseMove");
    case "mouse_scroll":
      return t("kuku.guardActMouseScroll");
    case "keyboard_input":
      return t("kuku.guardActKeyboard");
    case "shortcut_combo":
      return shortDetail
        ? t("kuku.guardActShortcutWith", { key: shortDetail })
        : t("kuku.guardActShortcut");
    case "touch_control":
      return t("kuku.guardActTouch");
    case "system_nav":
      return t("kuku.guardActNav");
    case "gamepad_input":
      return t("kuku.guardActGamepad");
    case "clipboard_sync":
      return t("kuku.guardActClipboard");
    case "file_upload":
      return shortDetail
        ? t("kuku.guardActFileUploadWith", { name: shortDetail })
        : t("kuku.guardActFileUpload");
    case "apk_install":
      return shortDetail
        ? t("kuku.guardActApkInstallWith", { name: shortDetail })
        : t("kuku.guardActApkInstall");
    case "file_download":
      return shortDetail
        ? t("kuku.guardActFileDownloadWith", { name: shortDetail })
        : t("kuku.guardActFileDownload");
    case "launch_app":
      return shortDetail
        ? t("kuku.guardActLaunchAppWith", { name: shortDetail })
        : t("kuku.guardActLaunchApp");
    case "privacy_blackout":
      return t("kuku.guardActBlackout");
    case "terminal_open":
    case "mcp_terminal_open":
      return t("terminal.toolRemoteTerminal");
    case "exec_command":
    case "mcp_exec_command":
      return shortDetail ? `CLI: ${shortDetail}` : "CLI";
    case "mcp_screen_capture":
    case "mcp_ui_tree":
      return "MCP";
    case "tcp_tunnel_open":
      return t("portMapping.entryBtn");
    case "diag_export":
      return t("stage.guardActDiagExport");
    case "idle_connected":
      return t("kuku.guardActIdleConnected");
    default:
      return t("kuku.guardActViewing");
  }
}

export const HOST_GUARD_HIDE_PAUSE_BTN_STORAGE_KEY = "kuku-guard-hide-pause-host-btn";
export const HOST_GUARD_PREFS_EVENT = "host-guard-preferences-updated";
export const HOST_GUARD_PREFS_LOCAL_EVENT = "kuku:host-guard-prefs-updated";

export interface HostGuardPreferencesPayload {
  hidePauseHostBtn?: boolean;
}

/**
 * Parses the stored preference for hiding the "Turn Off Host" button on the connection banner.
 * Defaults to `true` (hidden) unless explicitly stored as `"0"` or `"false"`.
 */
export function parseHideGuardPauseHostBtn(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return true;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "0" || normalized === "false") {
    return false;
  }
  return true;
}

/**
 * Reads whether the "Turn Off Host" button should be hidden in the connection guard banner.
 */
export function readHideGuardPauseHostBtn(
  storage?: Pick<Storage, "getItem"> | null
): boolean {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
        ? window.localStorage
        : null;
    if (!target) return true;
    return parseHideGuardPauseHostBtn(target.getItem(HOST_GUARD_HIDE_PAUSE_BTN_STORAGE_KEY));
  } catch {
    return true;
  }
}

/**
 * Persists the "hide Turn Off Host button" preference and notifies listeners in the same WebView.
 */
export function writeHideGuardPauseHostBtn(
  hide: boolean,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
        ? window.localStorage
        : null;
    target?.setItem(HOST_GUARD_HIDE_PAUSE_BTN_STORAGE_KEY, hide ? "1" : "0");
  } catch {
    // ignore storage errors
  }

  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(
        new CustomEvent<HostGuardPreferencesPayload>(HOST_GUARD_PREFS_LOCAL_EVENT, {
          detail: { hidePauseHostBtn: hide },
        })
      );
    } catch {
      // ignore event dispatch errors
    }
  }
}

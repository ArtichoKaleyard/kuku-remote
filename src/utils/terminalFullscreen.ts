export const TERMINAL_FULLSCREEN_STORAGE_KEY = "kuku-terminal-fullscreen-v1";
export const TERMINAL_FONT_SIZE_STORAGE_KEY = "kuku-terminal-font-size-v1";

export const TERMINAL_FONT_SIZE_MIN_PX = 10;
export const TERMINAL_FONT_SIZE_MAX_PX = 22;

export interface TermuxExtraKeySpec {
  id: string;
  label: string;
  seq?: string;
  modifier?: "ctrl" | "alt";
}

export function defaultTerminalFontSizePx(isMobile: boolean): number {
  return isMobile ? 13 : 13.5;
}

export function clampTerminalFontSize(px: number, isMobile: boolean): number {
  if (!Number.isFinite(px) || px <= 0) {
    return defaultTerminalFontSizePx(isMobile);
  }
  const clamped = Math.max(
    TERMINAL_FONT_SIZE_MIN_PX,
    Math.min(TERMINAL_FONT_SIZE_MAX_PX, Math.round(px * 2) / 2)
  );
  return clamped;
}

export function terminalLineHeightPx(fontSizePx: number): number {
  const safe = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 13;
  return Math.max(14, Math.round(safe * 1.38));
}

export function loadTerminalFullscreenPref(): boolean {
  try {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(TERMINAL_FULLSCREEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveTerminalFullscreenPref(enabled: boolean): void {
  try {
    if (typeof window === "undefined") return;
    if (enabled) {
      window.localStorage.setItem(TERMINAL_FULLSCREEN_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(TERMINAL_FULLSCREEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadTerminalFontSizePref(isMobile: boolean): number {
  try {
    if (typeof window === "undefined") return defaultTerminalFontSizePx(isMobile);
    const raw = window.localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY);
    if (!raw) return defaultTerminalFontSizePx(isMobile);
    return clampTerminalFontSize(Number(raw), isMobile);
  } catch {
    return defaultTerminalFontSizePx(isMobile);
  }
}

export function saveTerminalFontSizePref(px: number): void {
  try {
    if (typeof window === "undefined") return;
    const val = Math.max(
      TERMINAL_FONT_SIZE_MIN_PX,
      Math.min(TERMINAL_FONT_SIZE_MAX_PX, Math.round(px * 2) / 2)
    );
    window.localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, String(val));
  } catch {
    // ignore storage errors
  }
}

export function shouldOpenTermuxDrawerSwipe(
  startX: number,
  deltaX: number,
  deltaY: number
): boolean {
  if (!Number.isFinite(startX) || !Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
    return false;
  }
  return (
    startX >= 0 &&
    startX <= 28 &&
    deltaX >= 52 &&
    Math.abs(deltaY) < 42 &&
    deltaX > Math.abs(deltaY) * 1.4
  );
}

export function buildTermuxExtraKeyRows(
  appCursorKeys: boolean
): [TermuxExtraKeySpec[], TermuxExtraKeySpec[]] {
  const row1: TermuxExtraKeySpec[] = [
    { id: "esc", label: "ESC", seq: "\x1b" },
    { id: "slash", label: "/", seq: "/" },
    { id: "dash", label: "-", seq: "-" },
    { id: "home", label: "HOME", seq: "\x1b[H" },
    { id: "up", label: "↑", seq: appCursorKeys ? "\x1bOA" : "\x1b[A" },
    { id: "end", label: "END", seq: "\x1b[F" },
    { id: "pgup", label: "PGUP", seq: "\x1b[5~" },
  ];
  const row2: TermuxExtraKeySpec[] = [
    { id: "tab", label: "TAB", seq: "\t" },
    { id: "ctrl", label: "CTRL", modifier: "ctrl" },
    { id: "alt", label: "ALT", modifier: "alt" },
    { id: "left", label: "←", seq: appCursorKeys ? "\x1bOD" : "\x1b[D" },
    { id: "down", label: "↓", seq: appCursorKeys ? "\x1bOB" : "\x1b[B" },
    { id: "right", label: "→", seq: appCursorKeys ? "\x1bOC" : "\x1b[C" },
    { id: "pgdn", label: "PGDN", seq: "\x1b[6~" },
  ];
  return [row1, row2];
}

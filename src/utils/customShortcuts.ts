export type CustomStageShortcutAction =
  | "toggleFullscreen"
  | "toggleTopBarLock"
  | "cycleMonitor"
  | "toggleMouseLock"
  | "exitStage";

export const CUSTOM_STAGE_SHORTCUT_ACTIONS: readonly CustomStageShortcutAction[] = [
  "toggleFullscreen",
  "toggleTopBarLock",
  "cycleMonitor",
  "toggleMouseLock",
  "exitStage",
];

export type CustomStageShortcutsMap = Record<CustomStageShortcutAction, string>;

export const DEFAULT_CUSTOM_STAGE_SHORTCUTS: CustomStageShortcutsMap = {
  toggleFullscreen: "Ctrl+Alt+F",
  toggleTopBarLock: "Ctrl+Alt+Shift+H",
  cycleMonitor: "Ctrl+Alt+M",
  toggleMouseLock: "",
  exitStage: "",
};

export interface ParsedCustomShortcut {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

export interface CustomShortcutKeyInput {
  code: string;
  key?: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export type CaptureCustomShortcutResult =
  | { status: "ignore" }
  | { status: "cancel" }
  | { status: "clear" }
  | { status: "error"; code: "requires_modifier" | "unsupported_key" | "reserved_os_shortcut" }
  | { status: "ok"; shortcut: string };

export type CustomShortcutConflict =
  | { kind: "action"; action: CustomStageShortcutAction }
  | { kind: "boss_key" };

const MODIFIER_ONLY_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "CapsLock",
  "NumLock",
  "ScrollLock",
]);

const NAMED_MAIN_KEYS = new Set([
  "Space",
  "Tab",
  "Enter",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backquote",
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Comma",
  "Period",
  "Slash",
]);

const NAMED_KEY_ALIASES: Record<string, string> = {
  space: "Space",
  spacebar: "Space",
  tab: "Tab",
  enter: "Enter",
  return: "Enter",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  ins: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  backquote: "Backquote",
  "`": "Backquote",
  minus: "Minus",
  "-": "Minus",
  equal: "Equal",
  "=": "Equal",
  bracketleft: "BracketLeft",
  "[": "BracketLeft",
  bracketright: "BracketRight",
  "]": "BracketRight",
  backslash: "Backslash",
  "\\": "Backslash",
  semicolon: "Semicolon",
  ";": "Semicolon",
  quote: "Quote",
  "'": "Quote",
  comma: "Comma",
  ",": "Comma",
  period: "Period",
  ".": "Period",
  slash: "Slash",
  "/": "Slash",
};

const DISPLAY_KEY_LABELS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

function isFunctionKeyToken(key: string): boolean {
  return /^F([1-9]|1[0-2])$/.test(key);
}

function normalizeMainKeyToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z]$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^[0-9]$/.test(trimmed)) {
    return trimmed;
  }
  if (/^F([1-9]|1[0-2])$/i.test(trimmed)) {
    return `F${trimmed.slice(1)}`;
  }
  if (NAMED_MAIN_KEYS.has(trimmed)) {
    return trimmed;
  }
  const alias = NAMED_KEY_ALIASES[trimmed.toLowerCase()];
  if (alias && NAMED_MAIN_KEYS.has(alias)) {
    return alias;
  }
  return null;
}

function formatParsedShortcut(
  parsed: ParsedCustomShortcut,
  metaLabel: "Meta" | "Cmd" | "Win",
  useCompactKeyLabel: boolean
): string {
  const parts: string[] = [];
  if (parsed.ctrl) parts.push("Ctrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  if (parsed.meta) parts.push(metaLabel);
  const keyLabel = useCompactKeyLabel
    ? DISPLAY_KEY_LABELS[parsed.key] ?? parsed.key
    : parsed.key;
  parts.push(keyLabel);
  return parts.join("+");
}

function isReservedOsCombo(parsed: ParsedCustomShortcut): boolean {
  return (
    parsed.ctrl &&
    parsed.alt &&
    !parsed.shift &&
    !parsed.meta &&
    parsed.key === "Delete"
  );
}

/**
 * Parses a shortcut string into canonical modifier flags and normalized key token.
 * Accepts aliases such as Control, Option, Cmd, Command, Win, and Super.
 */
export function parseCustomShortcut(raw: string): ParsedCustomShortcut | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed
    .split("+")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let mainKey: string | null = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "ctrl" || lower === "control") {
      ctrl = true;
      continue;
    }
    if (lower === "alt" || lower === "option") {
      alt = true;
      continue;
    }
    if (lower === "shift") {
      shift = true;
      continue;
    }
    if (
      lower === "meta" ||
      lower === "cmd" ||
      lower === "command" ||
      lower === "win" ||
      lower === "super"
    ) {
      meta = true;
      continue;
    }
    if (mainKey !== null) {
      return null;
    }
    mainKey = normalizeMainKeyToken(part);
    if (!mainKey) {
      return null;
    }
  }

  if (!mainKey) return null;
  const hasModifier = ctrl || alt || shift || meta;
  if (!hasModifier && !isFunctionKeyToken(mainKey)) {
    return null;
  }
  const parsed: ParsedCustomShortcut = { ctrl, alt, shift, meta, key: mainKey };
  if (isReservedOsCombo(parsed)) {
    return null;
  }
  return parsed;
}

/**
 * Canonicalizes a shortcut string into a deterministic internal form (e.g. `Ctrl+Alt+F` or `F11`).
 * Returns an empty string when unset or invalid.
 */
export function canonicalizeCustomShortcut(raw: string): string {
  const parsed = parseCustomShortcut(raw);
  if (!parsed) return "";
  return formatParsedShortcut(parsed, "Meta", false);
}

/**
 * Merges persisted custom shortcuts with defaults while preserving explicit empty strings
 * so users can intentionally leave an action unbound.
 */
export function normalizeCustomStageShortcuts(
  raw?: Partial<Record<CustomStageShortcutAction, unknown>> | null
): CustomStageShortcutsMap {
  const out: CustomStageShortcutsMap = { ...DEFAULT_CUSTOM_STAGE_SHORTCUTS };
  if (!raw || typeof raw !== "object") {
    return out;
  }
  for (const action of CUSTOM_STAGE_SHORTCUT_ACTIONS) {
    const val = raw[action];
    if (typeof val !== "string") {
      continue;
    }
    const trimmed = val.trim();
    if (!trimmed) {
      out[action] = "";
      continue;
    }
    const canonical = canonicalizeCustomShortcut(trimmed);
    if (canonical) {
      out[action] = canonical;
    }
  }
  return out;
}

/**
 * Formats a canonical shortcut for display using platform-native modifier names (`Cmd` vs `Win`).
 */
export function formatCustomShortcutForDisplay(raw: string, isMac: boolean): string {
  const parsed = parseCustomShortcut(raw);
  if (!parsed) return "";
  return formatParsedShortcut(parsed, isMac ? "Cmd" : "Win", true);
}

/**
 * Returns true if any custom shortcut binding differs from the built-in defaults.
 */
export function hasCustomStageShortcutChanges(current: CustomStageShortcutsMap): boolean {
  for (const action of CUSTOM_STAGE_SHORTCUT_ACTIONS) {
    if (canonicalizeCustomShortcut(current[action]) !== canonicalizeCustomShortcut(DEFAULT_CUSTOM_STAGE_SHORTCUTS[action])) {
      return true;
    }
  }
  return false;
}

function extractMainKeyFromEvent(code: string, key?: string): string | null {
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^Numpad[0-9]$/.test(code)) {
    return code.slice(6);
  }
  if (isFunctionKeyToken(code)) {
    return code;
  }
  if (NAMED_MAIN_KEYS.has(code)) {
    return code;
  }
  if (key && /^[a-zA-Z0-9]$/.test(key)) {
    return key.toUpperCase();
  }
  if (key) {
    return normalizeMainKeyToken(key);
  }
  return null;
}

/**
 * Captures and validates a custom stage shortcut from a live KeyboardEvent during recording.
 */
export function captureCustomShortcutFromEvent(ev: {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): CaptureCustomShortcutResult {
  if (MODIFIER_ONLY_CODES.has(ev.code)) {
    return { status: "ignore" };
  }

  const hasModifier = ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey;
  if (!hasModifier && (ev.code === "Escape" || ev.key === "Escape")) {
    return { status: "cancel" };
  }
  if (
    !hasModifier &&
    (ev.code === "Backspace" ||
      ev.code === "Delete" ||
      ev.key === "Backspace" ||
      ev.key === "Delete")
  ) {
    return { status: "clear" };
  }

  const mainKey = extractMainKeyFromEvent(ev.code, ev.key);
  if (!mainKey) {
    return { status: "error", code: "unsupported_key" };
  }

  if (!hasModifier && !isFunctionKeyToken(mainKey)) {
    return { status: "error", code: "requires_modifier" };
  }

  const parsed: ParsedCustomShortcut = {
    ctrl: ev.ctrlKey,
    alt: ev.altKey,
    shift: ev.shiftKey,
    meta: ev.metaKey,
    key: mainKey,
  };
  if (isReservedOsCombo(parsed)) {
    return { status: "error", code: "reserved_os_shortcut" };
  }

  return {
    status: "ok",
    shortcut: formatParsedShortcut(parsed, "Meta", false),
  };
}

/**
 * Tests whether a DOM or native hardware key event matches a configured shortcut binding.
 */
export function matchesCustomStageShortcut(
  binding: string,
  input: CustomShortcutKeyInput
): boolean {
  const parsed = parseCustomShortcut(binding);
  if (!parsed) return false;
  if (
    parsed.ctrl !== Boolean(input.ctrl) ||
    parsed.alt !== Boolean(input.alt) ||
    parsed.shift !== Boolean(input.shift) ||
    parsed.meta !== Boolean(input.meta)
  ) {
    return false;
  }
  const eventKey = extractMainKeyFromEvent(input.code, input.key);
  return eventKey === parsed.key;
}

/**
 * Returns the first configured stage action matching the given key event, or null if none match.
 */
export function matchCustomStageShortcutAction(
  map: CustomStageShortcutsMap,
  input: CustomShortcutKeyInput
): CustomStageShortcutAction | null {
  for (const action of CUSTOM_STAGE_SHORTCUT_ACTIONS) {
    const binding = map[action];
    if (binding && matchesCustomStageShortcut(binding, input)) {
      return action;
    }
  }
  return null;
}

/**
 * Checks whether a candidate shortcut collides with another stage shortcut or the active Boss Key.
 */
export function findCustomShortcutConflict(
  action: CustomStageShortcutAction,
  candidate: string,
  map: CustomStageShortcutsMap,
  bossKeyShortcut?: string | null
): CustomShortcutConflict | null {
  const normalizedCandidate = canonicalizeCustomShortcut(candidate);
  if (!normalizedCandidate) return null;

  for (const other of CUSTOM_STAGE_SHORTCUT_ACTIONS) {
    if (other === action) continue;
    if (canonicalizeCustomShortcut(map[other]) === normalizedCandidate) {
      return { kind: "action", action: other };
    }
  }

  if (bossKeyShortcut && canonicalizeCustomShortcut(bossKeyShortcut) === normalizedCandidate) {
    return { kind: "boss_key" };
  }

  return null;
}

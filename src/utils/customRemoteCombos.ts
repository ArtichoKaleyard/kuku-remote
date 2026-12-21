/**
 * Pure, framework-agnostic custom remote key combo helpers aligned with `kuku_proto::parse_key_chord`.
 * Used by MobileControlCenter, MobileKeyboardDock, DesktopStageBar, and stageViewportPreferences.
 */

export interface CustomRemoteComboItem {
  id: string;
  label: string;
  combo: string;
}

export interface RemoteComboModifiers {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface ParsedRemoteCombo {
  mods: RemoteComboModifiers;
  mainKey: string | null;
  canonical: string;
  isSystemMacro?: boolean;
}

export interface CustomRemoteComboPreset {
  labelKey?: string;
  label: string;
  combo: string;
  macOnly?: boolean;
  winOnly?: boolean;
}

export interface CustomRemoteComboKeyOption {
  token: string;
  label: string;
  category: "letters" | "digits" | "fn" | "control" | "symbols";
}

export const MAX_CUSTOM_REMOTE_COMBOS = 32;
export const MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN = 24;

export const CUSTOM_REMOTE_COMBO_PRESETS: ReadonlyArray<CustomRemoteComboPreset> = [
  { label: "Ctrl+Alt+Del", combo: "ctrl_alt_del", winOnly: true },
  { label: "Alt+F4", combo: "alt+f4", winOnly: true },
  { label: "Win+R", combo: "meta+r", winOnly: true },
  { label: "Win+E", combo: "meta+e", winOnly: true },
  { label: "Win+Shift+S", combo: "meta+shift+s", winOnly: true },
  { label: "Ctrl+Shift+Esc", combo: "ctrl+shift+escape", winOnly: true },
  { label: "Ctrl+Shift+T", combo: "ctrl+shift+t" },
  { label: "Ctrl+Shift", combo: "ctrl+shift" },
  { label: "F5", combo: "f5" },
  { label: "F11", combo: "f11" },
  { label: "Cmd+Q", combo: "meta+q", macOnly: true },
  { label: "Cmd+Shift+4", combo: "meta+shift+4", macOnly: true },
];

export const CUSTOM_REMOTE_COMBO_KEY_OPTIONS: ReadonlyArray<CustomRemoteComboKeyOption> = [
  ...Array.from({ length: 26 }, (_, i) => {
    const ch = String.fromCharCode(65 + i);
    return {
      token: ch.toLowerCase(),
      label: ch,
      category: "letters" as const,
    };
  }),
  ...Array.from({ length: 9 }, (_, i) => ({
    token: String(i + 1),
    label: String(i + 1),
    category: "digits" as const,
  })),
  { token: "0", label: "0", category: "digits" },
  ...Array.from({ length: 12 }, (_, i) => ({
    token: `f${i + 1}`,
    label: `F${i + 1}`,
    category: "fn" as const,
  })),
  { token: "escape", label: "Esc", category: "control" },
  { token: "tab", label: "Tab", category: "control" },
  { token: "enter", label: "Enter", category: "control" },
  { token: "space", label: "Space", category: "control" },
  { token: "backspace", label: "Bksp", category: "control" },
  { token: "delete", label: "Del", category: "control" },
  { token: "insert", label: "Ins", category: "control" },
  { token: "home", label: "Home", category: "control" },
  { token: "end", label: "End", category: "control" },
  { token: "page_up", label: "PgUp", category: "control" },
  { token: "page_down", label: "PgDn", category: "control" },
  { token: "up", label: "Up", category: "control" },
  { token: "down", label: "Down", category: "control" },
  { token: "left", label: "Left", category: "control" },
  { token: "right", label: "Right", category: "control" },
  { token: "caps_lock", label: "Caps", category: "control" },
  { token: "print_screen", label: "PrtSc", category: "control" },
  { token: "scroll_lock", label: "ScrLk", category: "control" },
  { token: "pause", label: "Pause", category: "control" },
  { token: "backquote", label: "`", category: "symbols" },
  { token: "minus", label: "-", category: "symbols" },
  { token: "equal", label: "=", category: "symbols" },
  { token: "bracket_left", label: "[", category: "symbols" },
  { token: "bracket_right", label: "]", category: "symbols" },
  { token: "backslash", label: "\\", category: "symbols" },
  { token: "semicolon", label: ";", category: "symbols" },
  { token: "quote", label: "'", category: "symbols" },
  { token: "comma", label: ",", category: "symbols" },
  { token: "period", label: ".", category: "symbols" },
  { token: "slash", label: "/", category: "symbols" },
];

type ModifierKey = keyof RemoteComboModifiers;

const MODIFIER_ALIASES: Record<string, ModifierKey> = {
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  lctrl: "ctrl",
  left_ctrl: "ctrl",
  leftcontrol: "ctrl",
  rctrl: "ctrl",
  right_ctrl: "ctrl",
  rightcontrol: "ctrl",
  shift: "shift",
  shft: "shift",
  lshift: "shift",
  left_shift: "shift",
  leftshift: "shift",
  rshift: "shift",
  right_shift: "shift",
  rightshift: "shift",
  alt: "alt",
  opt: "alt",
  option: "alt",
  menu: "alt",
  lalt: "alt",
  left_alt: "alt",
  leftalt: "alt",
  leftoption: "alt",
  ralt: "alt",
  altgr: "alt",
  right_alt: "alt",
  rightalt: "alt",
  rightoption: "alt",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  win: "meta",
  windows: "meta",
  super: "meta",
  gui: "meta",
  os: "meta",
  lmeta: "meta",
  lwin: "meta",
  lcmd: "meta",
  left_meta: "meta",
  rmeta: "meta",
  rwin: "meta",
  rcmd: "meta",
  right_meta: "meta",
};

const KEY_ALIASES: Record<string, string> = {
  enter: "enter",
  return: "enter",
  ret: "enter",
  esc: "escape",
  escape: "escape",
  backspace: "backspace",
  bksp: "backspace",
  bs: "backspace",
  tab: "tab",
  space: "space",
  spacebar: "space",
  spc: "space",
  minus: "minus",
  hyphen: "minus",
  dash: "minus",
  "-": "minus",
  equal: "equal",
  equals: "equal",
  "=": "equal",
  bracket_left: "bracket_left",
  bracketleft: "bracket_left",
  lbracket: "bracket_left",
  left_bracket: "bracket_left",
  "[": "bracket_left",
  bracket_right: "bracket_right",
  bracketright: "bracket_right",
  rbracket: "bracket_right",
  right_bracket: "bracket_right",
  "]": "bracket_right",
  backslash: "backslash",
  bslash: "backslash",
  "\\": "backslash",
  semicolon: "semicolon",
  ";": "semicolon",
  quote: "quote",
  apostrophe: "quote",
  single_quote: "quote",
  "'": "quote",
  backquote: "backquote",
  grave: "backquote",
  backtick: "backquote",
  "`": "backquote",
  comma: "comma",
  ",": "comma",
  period: "period",
  dot: "period",
  ".": "period",
  slash: "slash",
  forwardslash: "slash",
  forward_slash: "slash",
  "/": "slash",
  caps_lock: "caps_lock",
  capslock: "caps_lock",
  caps: "caps_lock",
  print_screen: "print_screen",
  printscreen: "print_screen",
  prtsc: "print_screen",
  prtscr: "print_screen",
  sysrq: "print_screen",
  scroll_lock: "scroll_lock",
  scrolllock: "scroll_lock",
  scrlk: "scroll_lock",
  pause: "pause",
  break: "pause",
  insert: "insert",
  ins: "insert",
  home: "home",
  page_up: "page_up",
  pageup: "page_up",
  pgup: "page_up",
  prior: "page_up",
  delete: "delete",
  del: "delete",
  forward_delete: "delete",
  forwarddelete: "delete",
  end: "end",
  page_down: "page_down",
  pagedown: "page_down",
  pgdn: "page_down",
  next: "page_down",
  right: "right",
  arrow_right: "right",
  arrowright: "right",
  left: "left",
  arrow_left: "left",
  arrowleft: "left",
  down: "down",
  arrow_down: "down",
  arrowdown: "down",
  up: "up",
  arrow_up: "up",
  arrowup: "up",
  num_lock: "num_lock",
  numlock: "num_lock",
  context_menu: "context_menu",
  contextmenu: "context_menu",
  apps: "context_menu",
  application: "context_menu",
};

const DISPLAY_KEY_LABELS: Record<string, string> = {
  escape: "Esc",
  tab: "Tab",
  enter: "Enter",
  space: "Space",
  backspace: "Bksp",
  delete: "Del",
  insert: "Ins",
  home: "Home",
  end: "End",
  page_up: "PgUp",
  page_down: "PgDn",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  caps_lock: "Caps",
  print_screen: "PrtSc",
  scroll_lock: "ScrLk",
  pause: "Pause",
  num_lock: "NumLk",
  context_menu: "Menu",
  backquote: "`",
  minus: "-",
  equal: "=",
  bracket_left: "[",
  bracket_right: "]",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  comma: ",",
  period: ".",
  slash: "/",
};

function normalizeMainKeyToken(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z]$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^[0-9]$/.test(trimmed)) return trimmed;
  if (KEY_ALIASES[trimmed]) return KEY_ALIASES[trimmed];

  const lower = trimmed.toLowerCase().replace(/-/g, "_");
  if (/^key[a-z]$/.test(lower)) return lower.slice(3);
  if (/^digit[0-9]$/.test(lower)) return lower.slice(5);
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower;
  return KEY_ALIASES[lower] ?? null;
}

function emptyMods(): RemoteComboModifiers {
  return { ctrl: false, alt: false, shift: false, meta: false };
}

function isExactCtrlAltDel(mods: RemoteComboModifiers, mainKey: string | null): boolean {
  return mods.ctrl && mods.alt && !mods.shift && !mods.meta && mainKey === "delete";
}

function formatModOrderTokens(mods: RemoteComboModifiers): string[] {
  const parts: string[] = [];
  if (mods.ctrl) parts.push("ctrl");
  if (mods.alt) parts.push("alt");
  if (mods.shift) parts.push("shift");
  if (mods.meta) parts.push("meta");
  return parts;
}

function formatDisplayKeyLabel(mainKey: string): string {
  if (/^[a-z]$/.test(mainKey)) return mainKey.toUpperCase();
  if (/^[0-9]$/.test(mainKey)) return mainKey;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(mainKey)) return mainKey.toUpperCase();
  return DISPLAY_KEY_LABELS[mainKey] ?? mainKey;
}

/**
 * Builds a canonical `kuku_proto::parse_key_chord`-compatible combo string.
 * Normalizes `Ctrl+Alt+Delete` to `"ctrl_alt_del"`, supports modifier-only combos
 * (e.g. `"ctrl+shift"` or `"meta"`), and standalone keys (e.g. `"f5"`, `"print_screen"`).
 */
export function buildRemoteComboString(
  mods: RemoteComboModifiers,
  mainKey: string | null
): string | null {
  const cleanMods: RemoteComboModifiers = {
    ctrl: Boolean(mods.ctrl),
    alt: Boolean(mods.alt),
    shift: Boolean(mods.shift),
    meta: Boolean(mods.meta),
  };

  let normalizedKey: string | null = null;
  if (mainKey !== null && mainKey.trim().length > 0) {
    normalizedKey = normalizeMainKeyToken(mainKey);
    if (!normalizedKey) {
      return null;
    }
  }

  if (isExactCtrlAltDel(cleanMods, normalizedKey)) {
    return "ctrl_alt_del";
  }

  const parts = formatModOrderTokens(cleanMods);
  if (normalizedKey) {
    parts.push(normalizedKey);
  }
  if (parts.length === 0) {
    return null;
  }
  return parts.join("+");
}

function parseTokenSequence(tokens: string[]): ParsedRemoteCombo | null {
  if (tokens.length === 0) return null;
  const mods = emptyMods();
  let mainKey: string | null = null;

  for (let i = 0; i < tokens.length; i += 1) {
    const rawTok = tokens[i].trim();
    if (!rawTok) return null;
    const lowerTok = rawTok.toLowerCase().replace(/-/g, "_");
    const modKey = MODIFIER_ALIASES[lowerTok];
    if (modKey) {
      if (mainKey !== null) {
        return null;
      }
      mods[modKey] = true;
      continue;
    }
    if (mainKey !== null) {
      return null;
    }
    const resolvedKey = normalizeMainKeyToken(rawTok);
    if (!resolvedKey) {
      return null;
    }
    mainKey = resolvedKey;
  }

  const canonical = buildRemoteComboString(mods, mainKey);
  if (!canonical) return null;
  return {
    mods,
    mainKey,
    canonical,
    ...(canonical === "ctrl_alt_del" ? { isSystemMacro: true } : {}),
  };
}

function tryParseUnderscoreOrDashPrefix(raw: string, sep: "_" | "-"): ParsedRemoteCombo | null {
  const mods = emptyMods();
  let rest = raw.trim();
  let consumedAny = false;
  while (rest.includes(sep)) {
    const idx = rest.indexOf(sep);
    const head = rest.slice(0, idx).trim();
    const tail = rest.slice(idx + 1).trim();
    if (!head || !tail) break;
    const modKey = MODIFIER_ALIASES[head.toLowerCase()];
    if (!modKey) break;
    mods[modKey] = true;
    consumedAny = true;
    rest = tail;
    const wholeKey = normalizeMainKeyToken(rest);
    if (wholeKey) {
      const canonical = buildRemoteComboString(mods, wholeKey);
      if (!canonical) return null;
      return {
        mods,
        mainKey: wholeKey,
        canonical,
        ...(canonical === "ctrl_alt_del" ? { isSystemMacro: true } : {}),
      };
    }
  }
  if (!consumedAny) return null;
  const tailMod = MODIFIER_ALIASES[rest.toLowerCase()];
  if (tailMod) {
    mods[tailMod] = true;
    const canonical = buildRemoteComboString(mods, null);
    return canonical ? { mods, mainKey: null, canonical } : null;
  }
  const finalKey = normalizeMainKeyToken(rest);
  if (!finalKey) return null;
  const canonical = buildRemoteComboString(mods, finalKey);
  if (!canonical) return null;
  return {
    mods,
    mainKey: finalKey,
    canonical,
    ...(canonical === "ctrl_alt_del" ? { isSystemMacro: true } : {}),
  };
}

/**
 * Parses a remote combo string into structured modifier flags, optional main key, and canonical wire string.
 */
export function parseRemoteComboString(raw: string): ParsedRemoteCombo | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;

  const snake = trimmed.toLowerCase().replace(/[+-]/g, "_");
  if (snake === "ctrl_alt_del" || snake === "ctrl_alt_delete") {
    return {
      mods: { ctrl: true, alt: true, shift: false, meta: false },
      mainKey: "delete",
      canonical: "ctrl_alt_del",
      isSystemMacro: true,
    };
  }

  // Whole-string single base key (handles `"page_up"`, `"print_screen"`, `"-"`, `"f5"`)
  const wholeBaseKey = normalizeMainKeyToken(trimmed);
  if (wholeBaseKey) {
    return {
      mods: emptyMods(),
      mainKey: wholeBaseKey,
      canonical: wholeBaseKey,
    };
  }

  // Whole-string single bare modifier (e.g. `"meta"`, `"Win"`, `"Shift"`)
  const wholeMod = MODIFIER_ALIASES[trimmed.toLowerCase().replace(/-/g, "_")];
  if (wholeMod) {
    const mods = emptyMods();
    mods[wholeMod] = true;
    const canonical = buildRemoteComboString(mods, null);
    return canonical ? { mods, mainKey: null, canonical } : null;
  }

  // Explicit `+` separated chord (e.g. `"Ctrl+Shift+Escape"`, `"meta+shift+4"`, `"ctrl+shift"`)
  if (trimmed.includes("+")) {
    return parseTokenSequence(trimmed.split("+"));
  }

  // Prefix-delimited chords (`"ctrl_shift_page_up"`, `"cmd_q"`, `"alt-f4"`, `"ctrl_shift"`)
  if (trimmed.includes("_")) {
    return tryParseUnderscoreOrDashPrefix(trimmed, "_");
  }
  if (trimmed.includes("-")) {
    return tryParseUnderscoreOrDashPrefix(trimmed, "-");
  }

  return null;
}

/**
 * Formats a combo string for UI display using platform-native modifier labels.
 */
export function formatRemoteComboForDisplay(combo: string, isMacTarget: boolean): string {
  const parsed = parseRemoteComboString(combo);
  if (!parsed) return combo.trim();
  if (parsed.canonical === "ctrl_alt_del") {
    return "Ctrl+Alt+Del";
  }
  const parts: string[] = [];
  if (parsed.mods.ctrl) parts.push("Ctrl");
  if (parsed.mods.alt) parts.push(isMacTarget ? "Opt" : "Alt");
  if (parsed.mods.meta) parts.push(isMacTarget ? "\u2318" : "Win");
  if (parsed.mods.shift) parts.push("Shift");
  if (parsed.mainKey) {
    parts.push(formatDisplayKeyLabel(parsed.mainKey));
  }
  return parts.join("+");
}

function generateCustomRemoteComboId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `crc_${Date.now().toString(36)}_${rand}`;
}

export function normalizeCustomRemoteCombos(raw: unknown): CustomRemoteComboItem[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomRemoteComboItem[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length && out.length < MAX_CUSTOM_REMOTE_COMBOS; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const rawId = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!rawId || seenIds.has(rawId)) continue;
    const parsed = typeof obj.combo === "string" ? parseRemoteComboString(obj.combo) : null;
    if (!parsed) continue;
    const rawLabel = typeof obj.label === "string" ? obj.label.trim() : "";
    const label = rawLabel.slice(0, MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN);
    seenIds.add(rawId);
    out.push({
      id: rawId,
      label,
      combo: parsed.canonical,
    });
  }
  return out;
}

export function upsertCustomRemoteCombo(
  list: CustomRemoteComboItem[],
  item: { id?: string; label?: string; combo: string }
): CustomRemoteComboItem[] {
  const parsed = parseRemoteComboString(item.combo);
  if (!parsed) return list;
  const label = (item.label ?? "").trim().slice(0, MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN);
  const candidateId = (item.id ?? "").trim();

  if (candidateId) {
    const existingIdx = list.findIndex((entry) => entry.id === candidateId);
    if (existingIdx >= 0) {
      const next = list.slice();
      next[existingIdx] = {
        id: candidateId,
        label,
        combo: parsed.canonical,
      };
      return next;
    }
  }

  if (list.length >= MAX_CUSTOM_REMOTE_COMBOS) {
    return list;
  }

  let nextId = candidateId || generateCustomRemoteComboId();
  while (list.some((entry) => entry.id === nextId)) {
    nextId = generateCustomRemoteComboId();
  }

  return [
    ...list,
    {
      id: nextId,
      label,
      combo: parsed.canonical,
    },
  ];
}

export function deleteCustomRemoteCombo(
  list: CustomRemoteComboItem[],
  id: string
): CustomRemoteComboItem[] {
  const target = id.trim();
  if (!target) return list;
  const next = list.filter((entry) => entry.id !== target);
  return next.length === list.length ? list : next;
}

export function reorderCustomRemoteCombos(
  list: CustomRemoteComboItem[],
  fromIndex: number,
  toIndex: number
): CustomRemoteComboItem[] {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }
  const next = list.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

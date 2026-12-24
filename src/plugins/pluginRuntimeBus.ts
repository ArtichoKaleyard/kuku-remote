import { useSyncExternalStore } from "react";
import type { PluginSlotDynamicState, PluginSlotManifestEntry } from "./pluginTypes.ts";
import { pluginRegistry } from "./pluginRegistry.ts";

export const ALLOWED_THEME_TOKENS: ReadonlySet<string> = new Set([
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--border",
  "--input",
  "--ring",
  "--radius",
]);

export interface RuntimeThemePack {
  pluginId: string;
  id: string;
  name: string;
  mode?: "light" | "dark" | "auto";
  tokens: Record<string, string>;
}

export interface RuntimeCursorSpec {
  pluginId: string;
  style: "default" | "crosshair" | "spotlight" | "ring" | "custom_svg";
  color?: string;
  sizePx: number;
  hotspotX: number;
  hotspotY: number;
  svgDataUri?: string;
  hideNativeCursor: boolean;
}

export type RuntimeGestureTrigger =
  | "mouse_long_press"
  | "two_finger_tap"
  | "three_finger_tap"
  | "three_finger_swipe_up"
  | "three_finger_swipe_down"
  | "three_finger_swipe_left"
  | "three_finger_swipe_right"
  | "edge_swipe_left"
  | "edge_swipe_right"
  | "pinch_in"
  | "pinch_out"
  | "long_press_drag";

export type RuntimeGestureAction =
  | "emit_event"
  | "right_click"
  | "middle_click"
  | "drag_lock"
  | "key_combo"
  | "open_floating";

export interface RuntimeGestureBinding {
  pluginId: string;
  id: string;
  trigger: RuntimeGestureTrigger;
  button?: "left" | "right" | "middle";
  holdMs: number;
  moveTolerancePx: number;
  action: RuntimeGestureAction;
  keyCombo?: string;
}

export interface RuntimeFloatingPanel {
  pluginId: string;
  title: string;
  entryPath: string;
  permissions: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
}

export interface RuntimeNetworkPolicy {
  prefer_lan: boolean;
  route_mode: "auto" | "p2p_first" | "relay_only";
  relay_fallback_ms: number;
  p2p_retry_limit: number;
}

export interface RuntimeMediaQosPolicy {
  profile: "auto" | "quality" | "balanced" | "smooth" | "data_saver";
  max_bitrate_kbps: number;
  target_fps: number;
  preferred_codec: "auto" | "h264" | "hevc" | "av1" | "vp9";
  data_compression: "none" | "balanced" | "aggressive";
}

export interface RuntimeBinaryStream {
  streamId: string;
  pluginId: string;
  tag: string;
  compression: "none" | "gzip" | "deflate";
  bytesWritten: number;
  openedAtMs: number;
}

export interface RuntimePluginSurface {
  pluginId: string;
  title: string;
  entryPath: string;
  permissions: string[];
  width?: number;
}

export interface PluginBusEvent {
  name: string;
  targetPluginId?: string;
  params: Record<string, unknown>;
}

const NETWORK_POLICY_KEY = "kuku_plugin_network_policy_v1";
const MEDIA_QOS_KEY = "kuku_plugin_media_qos_v1";
const MAX_STREAMS_PER_PLUGIN = 8;
const MAX_STREAM_WRITE_BYTES = 1024 * 1024;
const MAX_NOTIF_PER_WINDOW = 3;
const NOTIF_WINDOW_MS = 6000;

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function isSafeCssValue(raw: string): boolean {
  if (!raw || raw.length > 96) return false;
  if (/[;{}<>\\\0]/.test(raw)) return false;
  const lower = raw.toLowerCase();
  if (
    lower.includes("url(") ||
    lower.includes("expression(") ||
    lower.includes("@import") ||
    lower.includes("javascript:")
  ) {
    return false;
  }
  return true;
}

export function sanitizeThemeTokens(
  tokens: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tokens)) {
    const key = k.trim();
    if (!ALLOWED_THEME_TOKENS.has(key)) continue;
    if (typeof v !== "string") continue;
    const val = v.trim();
    if (!isSafeCssValue(val)) continue;
    out[key] = val;
  }
  return out;
}

export function sanitizeSvgDataUri(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("data:image/svg+xml") || trimmed.length > 16 * 1024) {
    return undefined;
  }
  let decoded = trimmed;
  try {
    const commaIdx = trimmed.indexOf(",");
    if (commaIdx > 0) {
      const meta = trimmed.slice(0, commaIdx);
      const body = trimmed.slice(commaIdx + 1);
      if (meta.includes(";base64") && typeof atob === "function") {
        decoded = atob(body);
      } else {
        decoded = decodeURIComponent(body);
      }
    }
  } catch {
    return undefined;
  }
  const lower = decoded.toLowerCase();
  if (
    lower.includes("<script") ||
    lower.includes("javascript:") ||
    lower.includes("<foreignobject") ||
    /\bon[a-z]+\s*=/.test(lower)
  ) {
    return undefined;
  }
  return trimmed;
}

export function isWithinMoveTolerance(dx: number, dy: number, tolerancePx: number): boolean {
  return Math.hypot(dx, dy) <= Math.max(1, tolerancePx);
}

export function detectMultiTouchSwipe(
  dx: number,
  dy: number,
  fingerCount: number,
  minDistancePx = 56
): RuntimeGestureTrigger | null {
  if (fingerCount !== 3) return null;
  if (Math.hypot(dx, dy) < minDistancePx) return null;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx > 0 ? "three_finger_swipe_right" : "three_finger_swipe_left";
  }
  return dy > 0 ? "three_finger_swipe_down" : "three_finger_swipe_up";
}

function isBlockedIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const octets = m.slice(1).map((n) => Number(n));
  if (octets.some((o) => o < 0 || o > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function validatePluginFetchUrl(
  rawUrl: string,
  grantedPermissions: Iterable<string>
): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "invalid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "net.fetch only permits https:// URLs" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "embedded URL credentials are forbidden" };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    isBlockedIpv4(host)
  ) {
    return { ok: false, error: "local/private/loopback hosts are blocked (SSRF guard)" };
  }
  const allowedDomains: string[] = [];
  for (const p of grantedPermissions) {
    if (p.startsWith("net.https:")) {
      const d = p.slice("net.https:".length).trim().toLowerCase();
      if (d) allowedDomains.push(d);
    }
  }
  const matched = allowedDomains.some((d) =>
    d.startsWith("*.") ? host === d.slice(2) || host.endsWith(d.slice(1)) : host === d
  );
  if (!matched) {
    return { ok: false, error: `domain '${host}' not declared in net.https:<domain>` };
  }
  return { ok: true, url: parsed.toString() };
}

// ---------- Runtime State Store ----------

const themes = new Map<string, RuntimeThemePack>();
let activeThemeKey: string | null = null;
let appliedThemeTokens: string[] = [];

let activeCursor: RuntimeCursorSpec | null = null;
const gestures = new Map<string, RuntimeGestureBinding>();
const floatingPanels = new Map<string, RuntimeFloatingPanel>();
const slotDynamicStates = new Map<string, Record<string, PluginSlotDynamicState>>();
let activeDrawer: RuntimePluginSurface | null = null;
let activeModal: RuntimePluginSurface | null = null;
let activeWorkspace: RuntimePluginSurface | null = null;
const streams = new Map<string, RuntimeBinaryStream>();
const notifTimestamps = new Map<string, number[]>();
const eventSubscribers = new Set<(ev: PluginBusEvent) => void>();
const stateSubscribers = new Set<() => void>();
let streamCounter = 1;
let inputInjectEmergencyStopped = false;
let lastInputInjectAtMs = 0;
let inputInjectExpireTimer: ReturnType<typeof setTimeout> | null = null;

type PointerPosListener = (pos: { x: number; y: number } | null) => void;
type LongPressListener = (state: { x: number; y: number; progress: number } | null) => void;
const pointerPosListeners = new Set<PointerPosListener>();
const longPressListeners = new Set<LongPressListener>();
let lastPointerPos: { x: number; y: number } | null = null;
let lastLongPressState: { x: number; y: number; progress: number } | null = null;

export function publishStagePointerPosition(pos: { x: number; y: number } | null): void {
  lastPointerPos = pos;
  for (const fn of pointerPosListeners) fn(pos);
}

export function subscribeStagePointerPosition(fn: PointerPosListener): () => void {
  pointerPosListeners.add(fn);
  if (lastPointerPos) fn(lastPointerPos);
  return () => {
    pointerPosListeners.delete(fn);
  };
}

export function publishStageLongPressProgress(
  state: { x: number; y: number; progress: number } | null
): void {
  lastLongPressState = state;
  for (const fn of longPressListeners) fn(state);
}

export function subscribeStageLongPressProgress(fn: LongPressListener): () => void {
  longPressListeners.add(fn);
  if (lastLongPressState) fn(lastLongPressState);
  return () => {
    longPressListeners.delete(fn);
  };
}

let cachedGestures: RuntimeGestureBinding[] = [];
let cachedPanels: RuntimeFloatingPanel[] = [];
let cachedSlotStates: Record<string, Record<string, PluginSlotDynamicState>> = {};

const DEFAULT_NET_POLICY: RuntimeNetworkPolicy = {
  prefer_lan: true,
  route_mode: "auto",
  relay_fallback_ms: 1500,
  p2p_retry_limit: 3,
};

const DEFAULT_MEDIA_QOS: RuntimeMediaQosPolicy = {
  profile: "auto",
  max_bitrate_kbps: 12000,
  target_fps: 60,
  preferred_codec: "auto",
  data_compression: "balanced",
};

let networkPolicy: RuntimeNetworkPolicy = loadJsonStorage(NETWORK_POLICY_KEY, DEFAULT_NET_POLICY);
let mediaQos: RuntimeMediaQosPolicy = loadJsonStorage(MEDIA_QOS_KEY, DEFAULT_MEDIA_QOS);

function loadJsonStorage<T extends object>(key: string, fallback: T): T {
  try {
    if (typeof window === "undefined" || !window.localStorage) return { ...fallback };
    const raw = window.localStorage.getItem(key);
    if (!raw) return { ...fallback };
    const parsed = JSON.parse(raw) as Partial<T>;
    return { ...fallback, ...parsed };
  } catch {
    return { ...fallback };
  }
}

function saveJsonStorage(key: string, value: unknown): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors.
  }
}

function rebuildCachesAndNotify(): void {
  cachedGestures = [...gestures.values()];
  cachedPanels = [...floatingPanels.values()];
  const nextSlots: Record<string, Record<string, PluginSlotDynamicState>> = {};
  for (const [pid, map] of slotDynamicStates.entries()) {
    nextSlots[pid] = { ...map };
  }
  cachedSlotStates = nextSlots;
  for (const fn of stateSubscribers) {
    fn();
  }
}

function subscribeState(fn: () => void): () => void {
  stateSubscribers.add(fn);
  return () => {
    stateSubscribers.delete(fn);
  };
}

export function subscribePluginBusEvents(fn: (ev: PluginBusEvent) => void): () => void {
  eventSubscribers.add(fn);
  return () => {
    eventSubscribers.delete(fn);
  };
}

export function emitPluginBusEvent(ev: PluginBusEvent): void {
  for (const fn of eventSubscribers) {
    try {
      fn(ev);
    } catch {
      // Keep event fanout isolated.
    }
  }
}

// ---------- Themes ----------

export function listPluginThemes(): RuntimeThemePack[] {
  return [...themes.values()];
}

export function registerPluginTheme(
  pluginId: string,
  def: { id: string; name: string; mode?: "light" | "dark" | "auto"; tokens: Record<string, string> }
): RuntimeThemePack {
  const safeTokens = sanitizeThemeTokens(def.tokens ?? {});
  const pack: RuntimeThemePack = {
    pluginId,
    id: def.id.trim(),
    name: def.name.trim() || def.id.trim(),
    mode: def.mode ?? "auto",
    tokens: safeTokens,
  };
  themes.set(`${pluginId}:${pack.id}`, pack);
  return pack;
}

function clearAppliedThemeDom(): void {
  if (typeof document !== "undefined" && document.documentElement) {
    for (const token of appliedThemeTokens) {
      document.documentElement.style.removeProperty(token);
    }
  }
  appliedThemeTokens = [];
}

export function applyPluginTheme(pluginId: string, themeId: string): boolean {
  const key = `${pluginId}:${themeId.trim()}`;
  const pack = themes.get(key);
  if (!pack) return false;
  clearAppliedThemeDom();
  if (typeof document !== "undefined" && document.documentElement) {
    for (const [token, value] of Object.entries(pack.tokens)) {
      document.documentElement.style.setProperty(token, value);
      appliedThemeTokens.push(token);
    }
  }
  activeThemeKey = key;
  rebuildCachesAndNotify();
  return true;
}

export function resetPluginTheme(pluginId?: string): void {
  if (pluginId && activeThemeKey && !activeThemeKey.startsWith(`${pluginId}:`)) {
    return;
  }
  clearAppliedThemeDom();
  activeThemeKey = null;
  rebuildCachesAndNotify();
}

export function getActivePluginThemeKey(): string | null {
  return activeThemeKey;
}

// ---------- Stage Cursor ----------

export function setPluginStageCursor(
  pluginId: string,
  spec: {
    style: "default" | "crosshair" | "spotlight" | "ring" | "custom_svg";
    color?: string;
    sizePx?: number;
    hotspotX?: number;
    hotspotY?: number;
    svgDataUri?: string;
    hideNativeCursor?: boolean;
  }
): RuntimeCursorSpec {
  const safeSvg =
    spec.style === "custom_svg" ? sanitizeSvgDataUri(spec.svgDataUri) : undefined;
  const effectiveStyle =
    spec.style === "custom_svg" && !safeSvg ? "ring" : spec.style;
  activeCursor =
    effectiveStyle === "default"
      ? null
      : {
          pluginId,
          style: effectiveStyle,
          color: spec.color && isSafeCssValue(spec.color) ? spec.color : "#3b82f6",
          sizePx: clamp(spec.sizePx ?? 28, 12, 96),
          hotspotX: clamp(spec.hotspotX ?? 0, -48, 48),
          hotspotY: clamp(spec.hotspotY ?? 0, -48, 48),
          svgDataUri: safeSvg,
          hideNativeCursor: Boolean(spec.hideNativeCursor),
        };
  rebuildCachesAndNotify();
  return (
    activeCursor ?? {
      pluginId,
      style: "default",
      sizePx: 28,
      hotspotX: 0,
      hotspotY: 0,
      hideNativeCursor: false,
    }
  );
}

export function resetPluginStageCursor(pluginId?: string): void {
  if (pluginId && activeCursor && activeCursor.pluginId !== pluginId) return;
  activeCursor = null;
  rebuildCachesAndNotify();
}

export function usePluginStageCursor(): RuntimeCursorSpec | null {
  return useSyncExternalStore(
    subscribeState,
    () => activeCursor,
    () => null
  );
}

// ---------- Gestures & Long-Press ----------

export function registerPluginGesture(
  pluginId: string,
  binding: {
    id: string;
    trigger: RuntimeGestureTrigger;
    button?: "left" | "right" | "middle";
    holdMs?: number;
    moveTolerancePx?: number;
    action: RuntimeGestureAction;
    keyCombo?: string;
  }
): RuntimeGestureBinding {
  const clean: RuntimeGestureBinding = {
    pluginId,
    id: binding.id.trim(),
    trigger: binding.trigger,
    button: binding.button ?? "left",
    holdMs: clamp(binding.holdMs ?? 500, 250, 3000),
    moveTolerancePx: clamp(binding.moveTolerancePx ?? 10, 2, 48),
    action: binding.action,
    keyCombo: binding.keyCombo?.trim() || undefined,
  };
  gestures.set(`${pluginId}:${clean.id}`, clean);
  rebuildCachesAndNotify();
  return clean;
}

export function unregisterPluginGesture(pluginId: string, id: string): void {
  gestures.delete(`${pluginId}:${id.trim()}`);
  rebuildCachesAndNotify();
}

export function listPluginGestures(pluginId?: string): RuntimeGestureBinding[] {
  if (!pluginId) return cachedGestures;
  return cachedGestures.filter((g) => g.pluginId === pluginId);
}

export function usePluginGestureBindings(): RuntimeGestureBinding[] {
  return useSyncExternalStore(
    subscribeState,
    () => cachedGestures,
    () => []
  );
}

// ---------- Input Injection Safety Latch ----------

export function markPluginInputInjected(): boolean {
  if (inputInjectEmergencyStopped) return false;
  lastInputInjectAtMs = Date.now();
  if (inputInjectExpireTimer !== null) {
    clearTimeout(inputInjectExpireTimer);
  }
  inputInjectExpireTimer = setTimeout(() => {
    inputInjectExpireTimer = null;
    if (Date.now() - lastInputInjectAtMs >= 5000) {
      rebuildCachesAndNotify();
    }
  }, 5050);
  rebuildCachesAndNotify();
  return true;
}

export function triggerPluginInputEmergencyStop(): void {
  inputInjectEmergencyStopped = true;
  lastInputInjectAtMs = 0;
  if (inputInjectExpireTimer !== null) {
    clearTimeout(inputInjectExpireTimer);
    inputInjectExpireTimer = null;
  }
  rebuildCachesAndNotify();
}

export function clearPluginInputEmergencyStop(): void {
  inputInjectEmergencyStopped = false;
  rebuildCachesAndNotify();
}

export function usePluginInputInjectActive(): boolean {
  return useSyncExternalStore(
    subscribeState,
    () => !inputInjectEmergencyStopped && Date.now() - lastInputInjectAtMs < 5000,
    () => false
  );
}

// ---------- Floating Panels ----------

export function openPluginFloatingPanel(panel: {
  pluginId: string;
  title?: string;
  entryPath?: string;
  permissions?: string[];
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  minimized?: boolean;
}): RuntimeFloatingPanel {
  const existing = floatingPanels.get(panel.pluginId);
  const next: RuntimeFloatingPanel = {
    pluginId: panel.pluginId,
    title: panel.title?.trim() || existing?.title || panel.pluginId,
    entryPath: panel.entryPath?.trim() || existing?.entryPath || "ui/index.html",
    permissions: panel.permissions ?? existing?.permissions ?? [],
    x: panel.x ?? existing?.x ?? 24,
    y: panel.y ?? existing?.y ?? 72,
    width: clamp(panel.width ?? existing?.width ?? 360, 260, 720),
    height: clamp(panel.height ?? existing?.height ?? 440, 240, 720),
    minimized: panel.minimized ?? false,
  };
  floatingPanels.set(panel.pluginId, next);
  rebuildCachesAndNotify();
  return next;
}

export function updatePluginFloatingBounds(
  pluginId: string,
  bounds: { x?: number; y?: number; width?: number; height?: number }
): void {
  const cur = floatingPanels.get(pluginId);
  if (!cur) return;
  floatingPanels.set(pluginId, {
    ...cur,
    x: bounds.x !== undefined ? clamp(bounds.x, 0, 4000) : cur.x,
    y: bounds.y !== undefined ? clamp(bounds.y, 0, 4000) : cur.y,
    width: bounds.width !== undefined ? clamp(bounds.width, 260, 720) : cur.width,
    height: bounds.height !== undefined ? clamp(bounds.height, 240, 720) : cur.height,
  });
  rebuildCachesAndNotify();
}

export function toggleMinimizePluginFloatingPanel(pluginId: string): void {
  const cur = floatingPanels.get(pluginId);
  if (!cur) return;
  floatingPanels.set(pluginId, { ...cur, minimized: !cur.minimized });
  rebuildCachesAndNotify();
}

export function closePluginFloatingPanel(pluginId: string): void {
  if (floatingPanels.delete(pluginId)) {
    rebuildCachesAndNotify();
  }
}

export function usePluginFloatingPanels(): RuntimeFloatingPanel[] {
  return useSyncExternalStore(
    subscribeState,
    () => cachedPanels,
    () => []
  );
}

// ---------- ABI v1.3 Dynamic Slot State & Host Surfaces ----------

export function setPluginSlotState(
  pluginId: string,
  slotId: string,
  patch: PluginSlotDynamicState
): void {
  const cur = slotDynamicStates.get(pluginId) ?? {};
  const prev = cur[slotId] ?? {};
  const next: PluginSlotDynamicState = { ...prev };
  if (patch.label !== undefined) next.label = patch.label;
  if (patch.tooltip !== undefined) next.tooltip = patch.tooltip;
  if (patch.badge !== undefined) next.badge = patch.badge;
  if (patch.active !== undefined) next.active = Boolean(patch.active);
  if (patch.disabled !== undefined) next.disabled = Boolean(patch.disabled);
  slotDynamicStates.set(pluginId, { ...cur, [slotId]: next });
  rebuildCachesAndNotify();
}

export function getPluginSlotState(
  pluginId: string,
  slotId: string
): PluginSlotDynamicState | null {
  return slotDynamicStates.get(pluginId)?.[slotId] ?? null;
}

export function usePluginSlotStates(): Record<string, Record<string, PluginSlotDynamicState>> {
  return useSyncExternalStore(
    subscribeState,
    () => cachedSlotStates,
    () => ({})
  );
}

export function openPluginDrawer(surface: RuntimePluginSurface): void {
  activeDrawer = {
    ...surface,
    width: surface.width !== undefined ? clamp(surface.width, 280, 520) : 360,
  };
  rebuildCachesAndNotify();
}

export function closePluginDrawer(): void {
  if (activeDrawer) {
    activeDrawer = null;
    rebuildCachesAndNotify();
  }
}

export function useActivePluginDrawer(): RuntimePluginSurface | null {
  return useSyncExternalStore(
    subscribeState,
    () => activeDrawer,
    () => null
  );
}

export function openPluginModal(surface: RuntimePluginSurface): void {
  activeModal = { ...surface };
  rebuildCachesAndNotify();
}

export function closePluginModal(): void {
  if (activeModal) {
    activeModal = null;
    rebuildCachesAndNotify();
  }
}

export function useActivePluginModal(): RuntimePluginSurface | null {
  return useSyncExternalStore(
    subscribeState,
    () => activeModal,
    () => null
  );
}

export function openPluginWorkspace(surface: RuntimePluginSurface): void {
  activeWorkspace = { ...surface };
  rebuildCachesAndNotify();
}

export function closePluginWorkspace(): void {
  if (activeWorkspace) {
    activeWorkspace = null;
    rebuildCachesAndNotify();
  }
}

export function useActivePluginWorkspace(): RuntimePluginSurface | null {
  return useSyncExternalStore(
    subscribeState,
    () => activeWorkspace,
    () => null
  );
}

export function dispatchPluginSlotAction(params: {
  pluginId: string;
  slot: PluginSlotManifestEntry;
  title: string;
  permissions: string[];
  deviceId?: string | null;
  hostId?: string | null;
  hostOs?: string | null;
}): void {
  const { pluginId, slot, title, permissions, deviceId, hostId, hostOs } = params;
  const action =
    slot.ui?.action ??
    (slot.id === "floating.panel"
      ? "open_floating"
      : slot.id === "stage.sidebar"
      ? "open_drawer"
      : slot.id === "nav.workspace"
      ? "open_workspace"
      : "open_modal");
  const entryPath = slot.entry?.trim() || "ui/index.html";
  if (action === "open_floating") {
    openPluginFloatingPanel({
      pluginId,
      title,
      entryPath,
      permissions,
      width: slot.ui?.floating?.width,
      height: slot.ui?.floating?.height,
    });
    return;
  }
  if (action === "open_drawer") {
    openPluginDrawer({
      pluginId,
      title,
      entryPath,
      permissions,
      width: slot.ui?.drawer?.width,
    });
    return;
  }
  if (action === "open_workspace") {
    openPluginWorkspace({ pluginId, title, entryPath, permissions });
    return;
  }
  if (action === "toggle") {
    const prev = getPluginSlotState(pluginId, slot.id);
    const nextActive = !prev?.active;
    setPluginSlotState(pluginId, slot.id, { active: nextActive });
    emitPluginBusEvent({
      name: "slot.clicked",
      targetPluginId: pluginId,
      params: {
        slotId: slot.id,
        active: nextActive,
        deviceId: deviceId ?? null,
        hostId: hostId ?? null,
        hostOs: hostOs ?? null,
      },
    });
    return;
  }
  if (action === "command") {
    emitPluginBusEvent({
      name: "slot.clicked",
      targetPluginId: pluginId,
      params: {
        slotId: slot.id,
        deviceId: deviceId ?? null,
        hostId: hostId ?? null,
        hostOs: hostOs ?? null,
      },
    });
    return;
  }
  openPluginModal({ pluginId, title, entryPath, permissions });
}

export function collectHostDesignTokens(themeOverride?: string): {
  theme: string;
  dir: "ltr" | "rtl";
  tokens: Record<string, string>;
} {
  const isDark =
    themeOverride === "dark" ||
    (typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"));
  const resolvedTheme = isDark ? "dark" : "light";
  const fallback = isDark
    ? {
        "--kuku-bg": "#0f172a",
        "--kuku-surface": "#1e293b",
        "--kuku-fg": "#f8fafc",
        "--kuku-muted": "#94a3b8",
        "--kuku-border": "#334155",
        "--kuku-primary": "#3b82f6",
        "--kuku-primary-fg": "#ffffff",
        "--kuku-danger": "#ef4444",
        "--kuku-radius": "8px",
        "--kuku-font": "system-ui, sans-serif",
      }
    : {
        "--kuku-bg": "#f8fafc",
        "--kuku-surface": "#ffffff",
        "--kuku-fg": "#0f172a",
        "--kuku-muted": "#64748b",
        "--kuku-border": "#e2e8f0",
        "--kuku-primary": "#2563eb",
        "--kuku-primary-fg": "#ffffff",
        "--kuku-danger": "#dc2626",
        "--kuku-radius": "8px",
        "--kuku-font": "system-ui, sans-serif",
      };
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { theme: resolvedTheme, dir: "ltr", tokens: fallback };
  }
  const cs = window.getComputedStyle(document.documentElement);
  const pick = (name: string, fb: string) => {
    const val = cs.getPropertyValue(name).trim();
    return val || fb;
  };
  return {
    theme: resolvedTheme,
    dir: document.documentElement.dir === "rtl" ? "rtl" : "ltr",
    tokens: {
      "--kuku-bg": pick("--background", fallback["--kuku-bg"]),
      "--kuku-surface": pick("--card", fallback["--kuku-surface"]),
      "--kuku-fg": pick("--foreground", fallback["--kuku-fg"]),
      "--kuku-muted": pick("--muted-foreground", fallback["--kuku-muted"]),
      "--kuku-border": pick("--border", fallback["--kuku-border"]),
      "--kuku-primary": pick("--primary", fallback["--kuku-primary"]),
      "--kuku-primary-fg": pick("--primary-foreground", fallback["--kuku-primary-fg"]),
      "--kuku-danger": pick("--destructive", fallback["--kuku-danger"]),
      "--kuku-radius": pick("--radius", fallback["--kuku-radius"]),
      "--kuku-font": pick("--font-sans", fallback["--kuku-font"]),
    },
  };
}

// ---------- Network & Media QoS Policies ----------

export function getPluginNetworkPolicy(): RuntimeNetworkPolicy {
  return { ...networkPolicy };
}

export function setPluginNetworkPolicy(
  patch: Partial<RuntimeNetworkPolicy>
): RuntimeNetworkPolicy {
  const mode =
    patch.route_mode === "auto" ||
    patch.route_mode === "p2p_first" ||
    patch.route_mode === "relay_only"
      ? patch.route_mode
      : networkPolicy.route_mode;
  networkPolicy = {
    prefer_lan:
      typeof patch.prefer_lan === "boolean" ? patch.prefer_lan : networkPolicy.prefer_lan,
    route_mode: mode,
    relay_fallback_ms:
      patch.relay_fallback_ms !== undefined
        ? clamp(patch.relay_fallback_ms, 400, 10000)
        : networkPolicy.relay_fallback_ms,
    p2p_retry_limit:
      patch.p2p_retry_limit !== undefined
        ? Math.round(clamp(patch.p2p_retry_limit, 1, 10))
        : networkPolicy.p2p_retry_limit,
  };
  saveJsonStorage(NETWORK_POLICY_KEY, networkPolicy);
  rebuildCachesAndNotify();
  return { ...networkPolicy };
}

export function getPluginMediaQosPolicy(): RuntimeMediaQosPolicy {
  return { ...mediaQos };
}

export function setPluginMediaQosPolicy(
  patch: Partial<RuntimeMediaQosPolicy>
): RuntimeMediaQosPolicy {
  const profile =
    patch.profile === "auto" ||
    patch.profile === "quality" ||
    patch.profile === "balanced" ||
    patch.profile === "smooth" ||
    patch.profile === "data_saver"
      ? patch.profile
      : mediaQos.profile;
  const codec =
    patch.preferred_codec === "auto" ||
    patch.preferred_codec === "h264" ||
    patch.preferred_codec === "hevc" ||
    patch.preferred_codec === "av1" ||
    patch.preferred_codec === "vp9"
      ? patch.preferred_codec
      : mediaQos.preferred_codec;
  const comp =
    patch.data_compression === "none" ||
    patch.data_compression === "balanced" ||
    patch.data_compression === "aggressive"
      ? patch.data_compression
      : mediaQos.data_compression;

  mediaQos = {
    profile,
    max_bitrate_kbps:
      patch.max_bitrate_kbps !== undefined
        ? Math.round(clamp(patch.max_bitrate_kbps, 300, 60000))
        : mediaQos.max_bitrate_kbps,
    target_fps:
      patch.target_fps !== undefined
        ? Math.round(clamp(patch.target_fps, 15, 144))
        : mediaQos.target_fps,
    preferred_codec: codec,
    data_compression: comp,
  };
  saveJsonStorage(MEDIA_QOS_KEY, mediaQos);
  rebuildCachesAndNotify();
  return { ...mediaQos };
}

// ---------- Notifications Rate Limiter ----------

export function canDeliverPluginNotification(pluginId: string, nowMs = Date.now()): boolean {
  const prev = (notifTimestamps.get(pluginId) ?? []).filter((ts) => nowMs - ts < NOTIF_WINDOW_MS);
  if (prev.length >= MAX_NOTIF_PER_WINDOW) {
    notifTimestamps.set(pluginId, prev);
    return false;
  }
  prev.push(nowMs);
  notifTimestamps.set(pluginId, prev);
  return true;
}

// ---------- Binary Streams ----------

export function openPluginBinaryStream(
  pluginId: string,
  tag: string,
  compression: "none" | "gzip" | "deflate" = "none"
): RuntimeBinaryStream {
  const activeCount = [...streams.values()].filter((s) => s.pluginId === pluginId).length;
  if (activeCount >= MAX_STREAMS_PER_PLUGIN) {
    throw new Error(`stream limit reached (max ${MAX_STREAMS_PER_PLUGIN} per plugin)`);
  }
  const cleanTag = tag.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "data";
  const streamId = `${pluginId}__plg_${cleanTag}_${streamCounter++}`;
  const stream: RuntimeBinaryStream = {
    streamId,
    pluginId,
    tag: cleanTag,
    compression,
    bytesWritten: 0,
    openedAtMs: Date.now(),
  };
  streams.set(streamId, stream);
  return stream;
}

export function writePluginBinaryStream(
  pluginId: string,
  streamId: string,
  dataBase64: string
): { ok: true; bytes: number } {
  const stream = streams.get(streamId);
  if (!stream || stream.pluginId !== pluginId) {
    throw new Error("stream not found or not owned by plugin");
  }
  const estimatedBytes = Math.floor((dataBase64.length * 3) / 4);
  if (estimatedBytes > MAX_STREAM_WRITE_BYTES) {
    throw new Error(`stream write exceeds ${MAX_STREAM_WRITE_BYTES} bytes`);
  }
  stream.bytesWritten += estimatedBytes;
  return { ok: true, bytes: estimatedBytes };
}

export function closePluginBinaryStream(pluginId: string, streamId: string): void {
  const stream = streams.get(streamId);
  if (stream && stream.pluginId === pluginId) {
    streams.delete(streamId);
  }
}

// ---------- Lifecycle Cleanup ----------

export function revokePluginRuntimeResources(pluginId: string): void {
  let changed = false;
  if (activeThemeKey && activeThemeKey.startsWith(`${pluginId}:`)) {
    clearAppliedThemeDom();
    activeThemeKey = null;
    changed = true;
  }
  if (activeCursor && activeCursor.pluginId === pluginId) {
    activeCursor = null;
    changed = true;
  }
  for (const key of [...gestures.keys()]) {
    if (key.startsWith(`${pluginId}:`)) {
      gestures.delete(key);
      changed = true;
    }
  }
  if (floatingPanels.delete(pluginId)) {
    changed = true;
  }
  if (slotDynamicStates.delete(pluginId)) {
    changed = true;
  }
  if (activeDrawer?.pluginId === pluginId) {
    activeDrawer = null;
    changed = true;
  }
  if (activeModal?.pluginId === pluginId) {
    activeModal = null;
    changed = true;
  }
  if (activeWorkspace?.pluginId === pluginId) {
    activeWorkspace = null;
    changed = true;
  }
  for (const [sid, st] of [...streams.entries()]) {
    if (st.pluginId === pluginId) {
      streams.delete(sid);
    }
  }
  if (changed) {
    rebuildCachesAndNotify();
  }
}

pluginRegistry.subscribe(() => {
  const snap = pluginRegistry.getState();
  for (const [id, st] of Object.entries(snap.plugins)) {
    if (!st.installed || !st.enabled || st.quarantined) {
      revokePluginRuntimeResources(id);
    }
  }
});

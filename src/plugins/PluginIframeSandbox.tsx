import { useEffect, useMemo, useRef } from "react";
import { remoteApi } from "../api/remote";
import type { ConnectedHostView, RemoteTargetSummary } from "../types/remote";
import { getOfficialPluginDescriptor, isOfficialPluginId } from "./officialCatalog";
import officialPluginDocsRaw from "./officialPluginDocs.json";
import { pluginRegistry } from "./pluginRegistry";
import {
  applyPluginTheme,
  canDeliverPluginNotification,
  closePluginBinaryStream,
  closePluginFloatingPanel,
  collectHostDesignTokens,
  getPluginMediaQosPolicy,
  getPluginNetworkPolicy,
  getPluginHostGuardStyle,
  getPluginHudDockLayout,
  getPluginHudPolicy,
  getPluginInputPolicy,
  listPluginGestures,
  listPluginThemes,
  markPluginInputInjected,
  openPluginBinaryStream,
  openPluginFloatingPanel,
  registerPluginGesture,
  registerPluginTheme,
  resetPluginHostGuardStyle,
  resetPluginHudDockLayout,
  resetPluginStageCursor,
  resetPluginTheme,
  setPluginHostGuardStyle,
  setPluginHudDockLayout,
  setPluginHudPolicy,
  setPluginInputPolicy,
  setPluginMediaQosPolicy,
  setPluginNetworkPolicy,
  setPluginSlotState,
  setPluginStageCursor,
  subscribePluginBusEvents,
  triggerPluginInputEmergencyStop,
  unregisterPluginGesture,
  updatePluginFloatingBounds,
  validatePluginFetchUrl,
  writePluginBinaryStream,
  type RuntimeGestureAction,
  type RuntimeGestureTrigger,
  type RuntimeHudDockLayout,
  type RuntimeHudPolicy,
  type RuntimeImeState,
  type RuntimeInputPolicy,
  type RuntimeViewportFitMode,
  type RuntimeViewportState,
} from "./pluginRuntimeBus";
import {
  resolvePluginLocalizedMultilineText,
  resolvePluginLocalizedText,
  sanitizeLocalizedTextMap,
  sanitizeSlotPlainText,
} from "./pluginI18n";
import type { PluginChangelogEntryData, PluginGuideData, PluginI18nMeta } from "./pluginTypes";

const OFFICIAL_PLUGIN_DOCS = officialPluginDocsRaw as Record<
  string,
  { i18n?: PluginI18nMeta; guide?: PluginGuideData; changelog?: PluginChangelogEntryData[] }
>;

export const HOST_PLUGIN_ABI_VERSION = "1.4.0";

export interface PluginIframeSandboxHostContext {
  appVersion?: string;
  platform?: string;
  locale?: string;
  theme?: string;
  hosts?: ConnectedHostView[];
  activeHostId?: string | null;
  activeTargetId?: string | null;
  activeHost?: ConnectedHostView | null;
  activeTarget?: RemoteTargetSummary | null;
  stageStats?: {
    fps?: number;
    rttMs?: number;
    transportKind?: string;
    viewportWidth?: number;
    viewportHeight?: number;
  };
  captureStageSnapshot?: (opts: {
    maxWidth?: number;
    quality?: number;
    format?: "image/jpeg" | "image/png";
  }) => Promise<{
    dataUrl: string;
    width: number;
    height: number;
    format: "image/jpeg" | "image/png";
    capturedAtMs: number;
  }>;
  injectStageInput?: (action: Record<string, unknown>) => Promise<void>;
  onEmergencyStopInput?: () => void;
  getStageViewport?: () => RuntimeViewportState;
  setStageViewport?: (patch: {
    scale?: number;
    panX?: number;
    panY?: number;
    fitMode?: RuntimeViewportFitMode;
    reset?: boolean;
  }) => Promise<RuntimeViewportState>;
  getImeState?: () => RuntimeImeState;
  setImeVisible?: (visible: boolean) => Promise<{ ok: boolean; visible: boolean }>;
  startSpeechRecognition?: (
    pluginId: string,
    opts: { locale?: string; partialResults?: boolean }
  ) => Promise<{ started: boolean; supported: boolean; reason?: string }>;
  stopSpeechRecognition?: (pluginId: string) => Promise<{ stopped: boolean }>;
  onToast?: (msg: string) => void;
  onOpenSlot?: (target: "devices" | "settings" | "transfer" | "terminal") => void;
  onSendBinaryExt?: (
    schema: string,
    dataBase64: string,
    compression: "none" | "gzip" | "deflate"
  ) => Promise<void>;
}

export interface PluginIframeSandboxProps {
  pluginId: string;
  entryPath?: string;
  permissions: readonly string[];
  title: string;
  className?: string;
  hostContext?: PluginIframeSandboxHostContext;
  onSendExt?: (schema: string, payload: Record<string, unknown>) => Promise<void>;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function sanitizeEntryPath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("..") || cleaned.includes("://")) {
    return "ui/index.html";
  }
  return cleaned;
}

function isSafeFsPath(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  if (!raw || raw.length > 1024 || raw.includes("\0")) return false;
  return !raw.replace(/\\/g, "/").split("/").some((seg) => seg === "..");
}

function hasAnyFsScope(permSet: Set<string>): boolean {
  for (const p of permSet) {
    if (p.startsWith("fs.scoped:")) return true;
  }
  return false;
}

function hasWriteFsScope(permSet: Set<string>): boolean {
  for (const p of permSet) {
    if (p === "fs.scoped:readwrite") return true;
    if (p.startsWith("fs.scoped:") && !p.toLowerCase().includes("readonly")) {
      return true;
    }
  }
  return false;
}

function stripSecretFields(
  pluginId: string,
  cfg: Record<string, boolean | number | string>
): Record<string, boolean | number | string> {
  const desc = getOfficialPluginDescriptor(pluginId);
  if (!desc) {
    return { ...cfg };
  }
  const secretKeys = new Set(
    desc.settingsSchema.filter((f) => f.type === "secret").map((f) => f.key)
  );
  const out: Record<string, boolean | number | string> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (!secretKeys.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

function sanitizeHosts(hosts: ConnectedHostView[] | undefined) {
  return (hosts ?? []).map((h) => ({
    host_id: h.host_id,
    host_name: h.host_name,
    host_platform: h.host_platform,
    connected: Boolean(h.connected),
    online: Boolean(h.connected),
    targets: (h.targets ?? []).map((tg) => ({
      id: tg.id,
      name: tg.name,
      status: tg.status,
      node_kind: tg.capabilities?.node_kind ?? "android_device",
    })),
  }));
}

const ABI_CAPABILITIES: readonly string[] = [
  "host.info",
  "i18n.getBundle",
  "plugin.getDocs",
  "config.get",
  "config.set",
  "config.reset",
  "ui.toast",
  "ui.openSlot",
  "ui.openFloating",
  "ui.closeFloating",
  "ui.setFloatingBounds",
  "ui.setSlotState",
  "ui.getDesignTokens",
  "notifications.send",
  "theme.list",
  "theme.register",
  "theme.apply",
  "theme.reset",
  "theme.getHostGuardStyle",
  "theme.setHostGuardStyle",
  "theme.resetHostGuardStyle",
  "devices.list",
  "devices.getActive",
  "session.getState",
  "session.snapshotFrame",
  "session.injectInput",
  "session.emergencyStop",
  "stage.setCursor",
  "stage.resetCursor",
  "stage.getViewport",
  "stage.setViewport",
  "input.getPolicy",
  "input.setPolicy",
  "ime.show",
  "ime.hide",
  "ime.getState",
  "speech.startRecognition",
  "speech.stopRecognition",
  "hud.getPolicy",
  "hud.setPolicy",
  "hud.dock.getLayout",
  "hud.dock.setLayout",
  "hud.dock.reset",
  "gesture.register",
  "gesture.unregister",
  "gesture.list",
  "network.getStats",
  "network.getPolicy",
  "network.setPolicy",
  "media.getQos",
  "media.setQos",
  "fs.listLocal",
  "fs.listRemote",
  "fs.createLocalDir",
  "fs.createRemoteDir",
  "fs.pushFile",
  "fs.pullFile",
  "ext.send",
  "ext.sendBinary",
  "stream.open",
  "stream.write",
  "stream.close",
  "net.fetch",
  "events",
];

const MAX_SNAPSHOT_INTERVAL_MS = 500;
const MAX_INPUT_INJECT_INTERVAL_MS = 33;
const MAX_FETCH_RESPONSE_BYTES = 2 * 1024 * 1024;

function PluginIframeSandboxInner({
  pluginId,
  entryPath = "ui/index.html",
  permissions,
  title,
  className,
  hostContext,
  onSendExt,
}: PluginIframeSandboxProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hostContextRef = useRef<PluginIframeSandboxHostContext | undefined>(hostContext);
  hostContextRef.current = hostContext;
  const lastSnapshotAtRef = useRef(0);
  const lastInjectAtRef = useRef(0);
  const permSet = useMemo(() => new Set(permissions), [permissions]);
  const safeEntry = useMemo(() => sanitizeEntryPath(entryPath), [entryPath]);
  const safeId = encodeURIComponent(pluginId.trim());
  const iframeSrc = `kukuplugin://${safeId}/${safeEntry}`;

  useEffect(() => {
    const pushEvent = (eventName: string, params: Record<string, unknown>) => {
      try {
        iframeRef.current?.contentWindow?.postMessage(
          { jsonrpc: "2.0", method: `event.${eventName}`, params },
          "*"
        );
      } catch {
        // Ignore detached iframe windows.
      }
    };
    if (hostContext?.theme) {
      pushEvent("theme.changed", { theme: hostContext.theme });
      pushEvent("theme.tokensChanged", collectHostDesignTokens(hostContext.theme));
    }
  }, [hostContext?.theme]);

  useEffect(() => {
    if (!hostContext?.locale) return;
    try {
      iframeRef.current?.contentWindow?.postMessage(
        {
          jsonrpc: "2.0",
          method: "event.locale.changed",
          params: { locale: hostContext.locale, dir: "ltr" },
        },
        "*"
      );
    } catch {
      // Ignore detached iframe windows.
    }
  }, [hostContext?.locale]);

  useEffect(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        {
          jsonrpc: "2.0",
          method: "event.devices.changed",
          params: {
            count: (hostContext?.hosts ?? []).length,
            activeHostId: hostContext?.activeHostId ?? null,
            activeTargetId: hostContext?.activeTargetId ?? null,
          },
        },
        "*"
      );
    } catch {
      // Ignore detached iframe windows.
    }
  }, [hostContext?.hosts?.length, hostContext?.activeHostId, hostContext?.activeTargetId]);

  useEffect(() => {
    return subscribePluginBusEvents((ev) => {
      if (ev.targetPluginId && ev.targetPluginId !== pluginId) return;
      try {
        iframeRef.current?.contentWindow?.postMessage(
          { jsonrpc: "2.0", method: `event.${ev.name}`, params: ev.params },
          "*"
        );
      } catch {
        // Ignore detached iframe windows.
      }
    });
  }, [pluginId]);

  useEffect(() => {
    const reply = (
      id: string | number | null | undefined,
      payload: { result?: unknown; error?: { code: number; message: string } }
    ) => {
      if (id === undefined) return;
      try {
        iframeRef.current?.contentWindow?.postMessage(
          {
            jsonrpc: "2.0",
            id,
            ...payload,
          },
          "*"
        );
      } catch {
        // Ignore closed or detached iframe windows.
      }
    };

    const handleMessage = (event: MessageEvent) => {
      const targetWin = iframeRef.current?.contentWindow;
      if (!targetWin || event.source !== targetWin) {
        return;
      }
      const msg = event.data as JsonRpcRequest | null | undefined;
      if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || !msg.method) {
        return;
      }
      const method = msg.method;
      const params =
        msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
          ? msg.params
          : {};
      const ctx = hostContextRef.current;

      try {
        if (method === "plugin.error") {
          const errMsg =
            typeof params.message === "string" && params.message.trim()
              ? params.message.trim()
              : "Sandbox plugin reported a runtime error";
          pluginRegistry.recordPluginFault(pluginId, errMsg);
          reply(msg.id, { result: { recorded: true } });
          return;
        }

        if (method === "host.info") {
          reply(msg.id, {
            result: {
              host_plugin_api: 1,
              abi_version: HOST_PLUGIN_ABI_VERSION,
              app_version: ctx?.appVersion ?? "0.1.9",
              platform: ctx?.platform ?? "desktop",
              locale: ctx?.locale ?? (typeof navigator !== "undefined" ? navigator.language : "en"),
              theme: ctx?.theme ?? "light",
              plugin_id: pluginId,
              granted_permissions: [...permSet],
              capabilities: [...ABI_CAPABILITIES],
            },
          });
          return;
        }

        if (method === "plugin.getDocs" || method === "i18n.getBundle") {
          const reqLocale =
            typeof params.locale === "string" && params.locale.trim()
              ? params.locale.trim()
              : ctx?.locale ?? (typeof navigator !== "undefined" ? navigator.language : "en");
          const officialDoc = isOfficialPluginId(pluginId) ? OFFICIAL_PLUGIN_DOCS[pluginId] : undefined;
          const customDoc = pluginRegistry.getCustomManifest(pluginId);
          const i18nMeta = customDoc?.i18n ?? officialDoc?.i18n;
          const guide = customDoc?.guide ?? officialDoc?.guide;
          const changelog = customDoc?.changelog ?? officialDoc?.changelog ?? [];
          const supportedLocales = i18nMeta?.supported_locales?.length
            ? i18nMeta.supported_locales
            : ["en"];
          const resolvedGuide = {
            summary: resolvePluginLocalizedText(guide?.summary, reqLocale, "", 400),
            sections: (guide?.sections ?? []).map((sec) => ({
              id: sec.id,
              title: resolvePluginLocalizedText(sec.title, reqLocale, sec.id, 80),
              body: resolvePluginLocalizedMultilineText(sec.body, reqLocale, "", 2000),
            })),
          };
          const resolvedChangelog = changelog.map((entry) => ({
            version: entry.version,
            date: entry.date,
            changes: (entry.changes ?? []).map((c) => ({
              type: c.type,
              text: resolvePluginLocalizedText(c.text, reqLocale, "", 300),
            })),
          }));

          if (method === "plugin.getDocs") {
            reply(msg.id, {
              result: {
                locale: reqLocale,
                supportedLocales,
                guide: resolvedGuide,
                changelog: resolvedChangelog,
              },
            });
            return;
          }

          const localesDir = i18nMeta?.locales_dir || "locales";
          const loadBundle = async (loc: string): Promise<Record<string, unknown> | null> => {
            try {
              const resp = await fetch(`kukuplugin://${safeId}/${localesDir}/${encodeURIComponent(loc)}.json`);
              if (!resp.ok) return null;
              const json = (await resp.json()) as Record<string, unknown>;
              return json && typeof json === "object" ? json : null;
            } catch {
              return null;
            }
          };
          void (async () => {
            const norm = reqLocale.replace(/_/g, "-");
            const matched =
              supportedLocales.find((l) => l.toLowerCase() === norm.toLowerCase()) ??
              supportedLocales.find((l) => l.toLowerCase().startsWith(norm.split("-")[0].toLowerCase())) ??
              i18nMeta?.default_locale ??
              "en";
            const loaded = (await loadBundle(matched)) ?? (matched !== "en" ? await loadBundle("en") : null);
            reply(msg.id, {
              result: {
                schema_version: 1,
                locale: matched,
                activeLocale: matched,
                defaultLocale: i18nMeta?.default_locale ?? "en",
                supportedLocales,
                display_name: loaded?.display_name ?? title,
                description: loaded?.description ?? "",
                guide: loaded?.guide ?? resolvedGuide,
                changelog: loaded?.changelog ?? Object.fromEntries(resolvedChangelog.map((e) => [e.version, e.changes])),
                messages: (loaded?.messages && typeof loaded.messages === "object") ? loaded.messages : {},
              },
            });
          })();
          return;
        }

        const hasUiScope =
          permSet.has("ui.settings") || permSet.has("ui.workspace") || permSet.has("ui.toolbar");

        if (method === "ui.toast") {
          if (!hasUiScope) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.* permission" } });
            return;
          }
          const message = typeof params.message === "string" ? params.message.slice(0, 300) : "";
          if (message) ctx?.onToast?.(message);
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.openSlot") {
          if (!hasUiScope) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.* permission" } });
            return;
          }
          const target = params.target;
          if (
            target !== "devices" &&
            target !== "settings" &&
            target !== "transfer" &&
            target !== "terminal"
          ) {
            reply(msg.id, { error: { code: -32602, message: "invalid slot target" } });
            return;
          }
          ctx?.onOpenSlot?.(target);
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.openFloating") {
          if (!hasUiScope) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.* permission" } });
            return;
          }
          openPluginFloatingPanel({
            pluginId,
            title: typeof params.title === "string" ? params.title : title,
            entryPath: typeof params.entryPath === "string" ? params.entryPath : safeEntry,
            permissions: [...permSet],
            x: typeof params.x === "number" ? params.x : undefined,
            y: typeof params.y === "number" ? params.y : undefined,
            width: typeof params.width === "number" ? params.width : undefined,
            height: typeof params.height === "number" ? params.height : undefined,
            minimized: typeof params.minimized === "boolean" ? params.minimized : false,
          });
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.closeFloating") {
          closePluginFloatingPanel(pluginId);
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.setFloatingBounds") {
          updatePluginFloatingBounds(pluginId, {
            x: typeof params.x === "number" ? params.x : undefined,
            y: typeof params.y === "number" ? params.y : undefined,
            width: typeof params.width === "number" ? params.width : undefined,
            height: typeof params.height === "number" ? params.height : undefined,
          });
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.setSlotState") {
          if (!hasUiScope) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.* permission" } });
            return;
          }
          const slotId = typeof params.slotId === "string" ? params.slotId.trim() : "";
          if (!slotId) {
            reply(msg.id, { error: { code: -32602, message: "slotId is required" } });
            return;
          }
          const patchLabel =
            typeof params.label === "string"
              ? sanitizeSlotPlainText(params.label, 24)
              : sanitizeLocalizedTextMap(params.label, 24);
          const patchTooltip =
            typeof params.tooltip === "string"
              ? sanitizeSlotPlainText(params.tooltip, 80)
              : sanitizeLocalizedTextMap(params.tooltip, 80);
          const rawBadge = params.badge;
          const badge =
            rawBadge === null
              ? null
              : typeof rawBadge === "number" && Number.isFinite(rawBadge)
              ? Math.max(0, Math.min(999, Math.round(rawBadge)))
              : typeof rawBadge === "string"
              ? sanitizeSlotPlainText(rawBadge, 12)
              : undefined;
          setPluginSlotState(pluginId, slotId, {
            ...(patchLabel !== undefined ? { label: patchLabel } : {}),
            ...(patchTooltip !== undefined ? { tooltip: patchTooltip } : {}),
            ...(badge !== undefined ? { badge } : {}),
            ...(typeof params.active === "boolean" ? { active: params.active } : {}),
            ...(typeof params.disabled === "boolean" ? { disabled: params.disabled } : {}),
          });
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.getDesignTokens") {
          reply(msg.id, { result: collectHostDesignTokens(ctx?.theme) });
          return;
        }

        if (method === "notifications.send") {
          if (!permSet.has("ui.notifications")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing ui.notifications permission" },
            });
            return;
          }
          if (!canDeliverPluginNotification(pluginId)) {
            reply(msg.id, {
              result: { delivered: false, channel: "rate_limited" },
            });
            return;
          }
          const nTitle = typeof params.title === "string" ? params.title.slice(0, 100) : pluginId;
          const nBody = typeof params.body === "string" ? params.body.slice(0, 300) : "";
          if (
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          ) {
            try {
              new Notification(nTitle, {
                body: nBody,
                tag: typeof params.tag === "string" ? params.tag : `kuku-plugin:${pluginId}`,
              });
              reply(msg.id, { result: { delivered: true, channel: "os" } });
              return;
            } catch {
              // Fall back to in-app toast below.
            }
          }
          ctx?.onToast?.(nBody ? `${nTitle}: ${nBody}` : nTitle);
          reply(msg.id, { result: { delivered: true, channel: "toast" } });
          return;
        }

        if (method === "theme.list") {
          reply(msg.id, { result: listPluginThemes() });
          return;
        }

        if (method === "theme.register") {
          if (!permSet.has("theme.write")) {
            reply(msg.id, { error: { code: -32001, message: "missing theme.write permission" } });
            return;
          }
          const tid = typeof params.id === "string" ? params.id.trim() : "";
          if (!tid) {
            reply(msg.id, { error: { code: -32602, message: "theme id is required" } });
            return;
          }
          const tokens =
            params.tokens && typeof params.tokens === "object" && !Array.isArray(params.tokens)
              ? (params.tokens as Record<string, string>)
              : {};
          const hostGuard =
            params.hostGuard && typeof params.hostGuard === "object" && !Array.isArray(params.hostGuard)
              ? (params.hostGuard as Record<string, unknown>)
              : undefined;
          const pack = registerPluginTheme(pluginId, {
            id: tid,
            name: typeof params.name === "string" ? params.name : tid,
            mode:
              params.mode === "light" || params.mode === "dark" || params.mode === "auto"
                ? params.mode
                : "auto",
            tokens,
            hostGuard,
          });
          reply(msg.id, { result: { ok: true, id: pack.id } });
          return;
        }

        if (method === "theme.getHostGuardStyle") {
          reply(msg.id, { result: getPluginHostGuardStyle() });
          return;
        }

        if (method === "theme.setHostGuardStyle") {
          if (!permSet.has("theme.write")) {
            reply(msg.id, { error: { code: -32001, message: "missing theme.write permission" } });
            return;
          }
          const styleObj =
            params.style && typeof params.style === "object" && !Array.isArray(params.style)
              ? (params.style as Record<string, unknown>)
              : params;
          const saved = setPluginHostGuardStyle(pluginId, styleObj);
          reply(msg.id, { result: { ok: true, style: saved } });
          return;
        }

        if (method === "theme.resetHostGuardStyle") {
          if (!permSet.has("theme.write")) {
            reply(msg.id, { error: { code: -32001, message: "missing theme.write permission" } });
            return;
          }
          resetPluginHostGuardStyle(pluginId);
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "theme.apply") {
          if (!permSet.has("theme.write")) {
            reply(msg.id, { error: { code: -32001, message: "missing theme.write permission" } });
            return;
          }
          const themeId = typeof params.themeId === "string" ? params.themeId.trim() : "";
          const ok = applyPluginTheme(pluginId, themeId);
          reply(msg.id, { result: { ok, id: themeId } });
          return;
        }

        if (method === "theme.reset") {
          if (!permSet.has("theme.write")) {
            reply(msg.id, { error: { code: -32001, message: "missing theme.write permission" } });
            return;
          }
          resetPluginTheme(pluginId);
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "devices.list") {
          if (!permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing device.list:read permission" },
            });
            return;
          }
          reply(msg.id, {
            result: {
              hosts: sanitizeHosts(ctx?.hosts),
              activeHostId: ctx?.activeHostId ?? null,
              activeTargetId: ctx?.activeTargetId ?? null,
            },
          });
          return;
        }

        if (method === "devices.getActive") {
          if (!permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing device.list:read permission" },
            });
            return;
          }
          reply(msg.id, {
            result: {
              hostId: ctx?.activeHostId ?? null,
              targetId: ctx?.activeTargetId ?? null,
            },
          });
          return;
        }

        if (method === "session.getState") {
          if (!permSet.has("session.lifecycle:read") && !permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing session.lifecycle:read permission" },
            });
            return;
          }
          reply(msg.id, {
            result: {
              connected: Boolean(ctx?.activeHost?.connected && ctx?.activeTarget),
              hostId: ctx?.activeHost?.host_id ?? ctx?.activeHostId ?? null,
              hostName: ctx?.activeHost?.host_name ?? null,
              targetId: ctx?.activeTarget?.id ?? ctx?.activeTargetId ?? null,
              targetName: ctx?.activeTarget?.name ?? null,
              viewportWidth: ctx?.stageStats?.viewportWidth ?? ctx?.activeTarget?.resolution?.[0] ?? 0,
              viewportHeight: ctx?.stageStats?.viewportHeight ?? ctx?.activeTarget?.resolution?.[1] ?? 0,
              fps: ctx?.stageStats?.fps ?? 0,
              rttMs: ctx?.stageStats?.rttMs ?? ctx?.activeHost?.rtt_ms ?? 0,
              transportKind: ctx?.stageStats?.transportKind ?? ctx?.activeHost?.transport_kind ?? "unknown",
            },
          });
          return;
        }

        if (method === "session.snapshotFrame") {
          if (!permSet.has("session.frame:snapshot")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing session.frame:snapshot permission" },
            });
            return;
          }
          const now = Date.now();
          if (now - lastSnapshotAtRef.current < MAX_SNAPSHOT_INTERVAL_MS) {
            reply(msg.id, { error: { code: -32008, message: "snapshot rate limit exceeded (max 2/s)" } });
            return;
          }
          if (!ctx?.captureStageSnapshot) {
            reply(msg.id, { error: { code: -32004, message: "no active stage snapshot provider" } });
            return;
          }
          lastSnapshotAtRef.current = now;
          void ctx
            .captureStageSnapshot({
              maxWidth: typeof params.maxWidth === "number" ? params.maxWidth : 720,
              quality: typeof params.quality === "number" ? params.quality : 0.72,
              format: params.format === "image/png" ? "image/png" : "image/jpeg",
            })
            .then((snap) => reply(msg.id, { result: snap }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "session.injectInput") {
          if (!permSet.has("session.input:inject")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing session.input:inject permission" },
            });
            return;
          }
          const now = Date.now();
          if (now - lastInjectAtRef.current < MAX_INPUT_INJECT_INTERVAL_MS) {
            reply(msg.id, { error: { code: -32008, message: "input injection rate limit exceeded (max 30/s)" } });
            return;
          }
          if (!markPluginInputInjected()) {
            reply(msg.id, { error: { code: -32009, message: "input injection halted by emergency stop" } });
            return;
          }
          if (!ctx?.injectStageInput) {
            reply(msg.id, { error: { code: -32004, message: "input injection bridge unavailable" } });
            return;
          }
          lastInjectAtRef.current = now;
          void ctx
            .injectStageInput(params)
            .then(() => reply(msg.id, { result: { ok: true } }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "session.emergencyStop") {
          triggerPluginInputEmergencyStop();
          ctx?.onEmergencyStopInput?.();
          reply(msg.id, { result: { stopped: true } });
          return;
        }

        if (method === "stage.setCursor") {
          if (!permSet.has("stage.cursor")) {
            reply(msg.id, { error: { code: -32001, message: "missing stage.cursor permission" } });
            return;
          }
          const styleRaw = params.style;
          const style =
            styleRaw === "crosshair" ||
            styleRaw === "spotlight" ||
            styleRaw === "ring" ||
            styleRaw === "custom_svg"
              ? styleRaw
              : "default";
          setPluginStageCursor(pluginId, {
            style,
            color: typeof params.color === "string" ? params.color : undefined,
            sizePx: typeof params.sizePx === "number" ? params.sizePx : undefined,
            hotspotX: typeof params.hotspotX === "number" ? params.hotspotX : undefined,
            hotspotY: typeof params.hotspotY === "number" ? params.hotspotY : undefined,
            svgDataUri: typeof params.svgDataUri === "string" ? params.svgDataUri : undefined,
            hideNativeCursor: Boolean(params.hideNativeCursor),
          });
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "stage.resetCursor") {
          resetPluginStageCursor(pluginId);
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "stage.getViewport") {
          if (!permSet.has("stage.viewport") && !permSet.has("session.lifecycle:read")) {
            reply(msg.id, { error: { code: -32001, message: "missing stage.viewport permission" } });
            return;
          }
          const vp = ctx?.getStageViewport?.() ?? { scale: 1, panX: 0, panY: 0, fitMode: "fit" as const };
          reply(msg.id, { result: vp });
          return;
        }

        if (method === "stage.setViewport") {
          if (!permSet.has("stage.viewport")) {
            reply(msg.id, { error: { code: -32001, message: "missing stage.viewport permission" } });
            return;
          }
          if (!ctx?.setStageViewport) {
            reply(msg.id, { error: { code: -32004, message: "stage viewport bridge unavailable" } });
            return;
          }
          const fitRaw = params.fitMode;
          const fitMode: RuntimeViewportFitMode | undefined =
            fitRaw === "fit" || fitRaw === "actual" || fitRaw === "stretch" || fitRaw === "custom"
              ? fitRaw
              : undefined;
          const clampNum = (v: unknown, lo: number, hi: number): number | undefined =>
            typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined;
          void ctx
            .setStageViewport({
              scale: clampNum(params.scale, 0.25, 8),
              panX: clampNum(params.panX, -4, 4),
              panY: clampNum(params.panY, -4, 4),
              fitMode,
              reset: Boolean(params.reset),
            })
            .then((next) => reply(msg.id, { result: next }))
            .catch((err: unknown) => reply(msg.id, { error: { code: -32005, message: String(err) } }));
          return;
        }

        if (method === "input.getPolicy") {
          if (!permSet.has("input.policy:read") && !permSet.has("input.policy:write")) {
            reply(msg.id, { error: { code: -32001, message: "missing input.policy:read permission" } });
            return;
          }
          reply(msg.id, { result: getPluginInputPolicy(ctx?.activeHostId) });
          return;
        }

        if (method === "input.setPolicy") {
          if (!permSet.has("input.policy:write")) {
            reply(msg.id, { error: { code: -32001, message: "missing input.policy:write permission" } });
            return;
          }
          reply(msg.id, {
            result: setPluginInputPolicy(params as Partial<RuntimeInputPolicy>, ctx?.activeHostId),
          });
          return;
        }

        if (method === "ime.getState") {
          if (!permSet.has("ui.ime")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.ime permission" } });
            return;
          }
          const st = ctx?.getImeState?.() ?? {
            visible: false,
            heightPx: 0,
            decoupled: getPluginHudPolicy().decoupleSystemIme,
          };
          reply(msg.id, { result: st });
          return;
        }

        if (method === "ime.show" || method === "ime.hide") {
          if (!permSet.has("ui.ime")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.ime permission" } });
            return;
          }
          const visible = method === "ime.show";
          if (!ctx?.setImeVisible) {
            reply(msg.id, { result: { ok: false, visible: false } });
            return;
          }
          void ctx
            .setImeVisible(visible)
            .then((res) => reply(msg.id, { result: res }))
            .catch((err: unknown) => reply(msg.id, { error: { code: -32005, message: String(err) } }));
          return;
        }

        if (method === "speech.startRecognition") {
          if (!permSet.has("input.speech")) {
            reply(msg.id, { error: { code: -32001, message: "missing input.speech permission" } });
            return;
          }
          if (!ctx?.startSpeechRecognition) {
            reply(msg.id, { result: { started: false, supported: false, reason: "unsupported" } });
            return;
          }
          void ctx
            .startSpeechRecognition(pluginId, {
              locale: typeof params.locale === "string" ? params.locale.slice(0, 16) : undefined,
              partialResults: Boolean(params.partialResults),
            })
            .then((res) => reply(msg.id, { result: res }))
            .catch((err: unknown) => reply(msg.id, { error: { code: -32005, message: String(err) } }));
          return;
        }

        if (method === "speech.stopRecognition") {
          if (!permSet.has("input.speech")) {
            reply(msg.id, { error: { code: -32001, message: "missing input.speech permission" } });
            return;
          }
          if (!ctx?.stopSpeechRecognition) {
            reply(msg.id, { result: { stopped: true } });
            return;
          }
          void ctx
            .stopSpeechRecognition(pluginId)
            .then((res) => reply(msg.id, { result: res }))
            .catch((err: unknown) => reply(msg.id, { error: { code: -32005, message: String(err) } }));
          return;
        }

        if (method === "hud.getPolicy") {
          if (!permSet.has("ui.hud.layout")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.hud.layout permission" } });
            return;
          }
          reply(msg.id, { result: getPluginHudPolicy() });
          return;
        }

        if (method === "hud.setPolicy") {
          if (!permSet.has("ui.hud.layout")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.hud.layout permission" } });
            return;
          }
          reply(msg.id, { result: setPluginHudPolicy(params as Partial<RuntimeHudPolicy>) });
          return;
        }

        if (method === "hud.dock.getLayout") {
          if (!permSet.has("ui.hud.layout")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.hud.layout permission" } });
            return;
          }
          reply(msg.id, { result: getPluginHudDockLayout() });
          return;
        }

        if (method === "hud.dock.setLayout") {
          if (!permSet.has("ui.hud.layout")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.hud.layout permission" } });
            return;
          }
          reply(msg.id, { result: setPluginHudDockLayout(params as Partial<RuntimeHudDockLayout>) });
          return;
        }

        if (method === "hud.dock.reset") {
          if (!permSet.has("ui.hud.layout")) {
            reply(msg.id, { error: { code: -32001, message: "missing ui.hud.layout permission" } });
            return;
          }
          reply(msg.id, { result: resetPluginHudDockLayout() });
          return;
        }

        if (method === "gesture.register") {
          if (!permSet.has("gesture.bind")) {
            reply(msg.id, { error: { code: -32001, message: "missing gesture.bind permission" } });
            return;
          }
          const gid = typeof params.id === "string" ? params.id.trim() : "";
          const trigger = params.trigger as RuntimeGestureTrigger;
          const action = params.action as RuntimeGestureAction;
          if (!gid || !trigger || !action) {
            reply(msg.id, { error: { code: -32602, message: "invalid gesture binding" } });
            return;
          }
          const saved = registerPluginGesture(pluginId, {
            id: gid,
            trigger,
            button:
              params.button === "left" || params.button === "right" || params.button === "middle"
                ? params.button
                : "left",
            holdMs: typeof params.holdMs === "number" ? params.holdMs : undefined,
            moveTolerancePx:
              typeof params.moveTolerancePx === "number" ? params.moveTolerancePx : undefined,
            action,
            keyCombo: typeof params.keyCombo === "string" ? params.keyCombo : undefined,
          });
          reply(msg.id, { result: { ok: true, id: saved.id } });
          return;
        }

        if (method === "gesture.unregister") {
          unregisterPluginGesture(pluginId, typeof params.id === "string" ? params.id : "");
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "gesture.list") {
          reply(msg.id, { result: listPluginGestures(pluginId) });
          return;
        }

        if (method === "network.getStats") {
          if (!permSet.has("network.policy:read") && !permSet.has("network.policy:write")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing network.policy:read permission" },
            });
            return;
          }
          reply(msg.id, {
            result: {
              transportKind: ctx?.stageStats?.transportKind ?? ctx?.activeHost?.transport_kind ?? "unknown",
              rttMs: ctx?.stageStats?.rttMs ?? ctx?.activeHost?.rtt_ms ?? 0,
              fps: ctx?.stageStats?.fps ?? 0,
              connected: Boolean(ctx?.activeHost?.connected),
            },
          });
          return;
        }

        if (method === "network.getPolicy") {
          if (!permSet.has("network.policy:read") && !permSet.has("network.policy:write")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing network.policy:read permission" },
            });
            return;
          }
          reply(msg.id, { result: getPluginNetworkPolicy() });
          return;
        }

        if (method === "network.setPolicy") {
          if (!permSet.has("network.policy:write")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing network.policy:write permission" },
            });
            return;
          }
          reply(msg.id, { result: setPluginNetworkPolicy(params) });
          return;
        }

        if (method === "media.getQos") {
          reply(msg.id, { result: getPluginMediaQosPolicy() });
          return;
        }

        if (method === "media.setQos") {
          if (!permSet.has("media.qos:write")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing media.qos:write permission" },
            });
            return;
          }
          reply(msg.id, { result: setPluginMediaQosPolicy(params) });
          return;
        }

        const hasConfigScope =
          permSet.has("storage.local") || permSet.has("ui.settings");

        if (method === "config.get") {
          if (!hasConfigScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing storage.local/ui.settings permission" },
            });
            return;
          }
          reply(msg.id, {
            result: stripSecretFields(pluginId, pluginRegistry.getPluginConfig(pluginId)),
          });
          return;
        }

        if (method === "config.set") {
          if (!hasConfigScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing storage.local/ui.settings permission" },
            });
            return;
          }
          const patch =
            params.patch && typeof params.patch === "object" && !Array.isArray(params.patch)
              ? (params.patch as Record<string, unknown>)
              : params;
          reply(msg.id, {
            result: stripSecretFields(pluginId, pluginRegistry.updatePluginConfig(pluginId, patch)),
          });
          return;
        }

        if (method === "config.reset") {
          if (!hasConfigScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing storage.local/ui.settings permission" },
            });
            return;
          }
          reply(msg.id, {
            result: stripSecretFields(pluginId, pluginRegistry.resetPluginConfig(pluginId)),
          });
          return;
        }

        if (method === "fs.listLocal") {
          if (!hasAnyFsScope(permSet)) {
            reply(msg.id, { error: { code: -32001, message: "missing fs.scoped:* permission" } });
            return;
          }
          const rawPath = params.path ?? null;
          if (rawPath !== null && !isSafeFsPath(rawPath)) {
            reply(msg.id, { error: { code: -32602, message: "invalid filesystem path" } });
            return;
          }
          void remoteApi
            .listLocalFiles(rawPath)
            .then((listing) => reply(msg.id, { result: listing }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "fs.listRemote") {
          if (!hasAnyFsScope(permSet) || !permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing fs.scoped:* or device.list:read permission" },
            });
            return;
          }
          const hostId = typeof params.hostId === "string" ? params.hostId.trim() : "";
          const targetId = typeof params.targetId === "string" ? params.targetId.trim() : "";
          const rawPath = params.path ?? null;
          if (!hostId || !targetId || (rawPath !== null && !isSafeFsPath(rawPath))) {
            reply(msg.id, { error: { code: -32602, message: "invalid remote listing parameters" } });
            return;
          }
          void remoteApi
            .listRemoteFiles(hostId, targetId, rawPath)
            .then((listing) => reply(msg.id, { result: listing }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "fs.createLocalDir") {
          if (!hasWriteFsScope(permSet)) {
            reply(msg.id, { error: { code: -32001, message: "missing fs.scoped:readwrite permission" } });
            return;
          }
          if (!isSafeFsPath(params.path)) {
            reply(msg.id, { error: { code: -32602, message: "invalid filesystem path" } });
            return;
          }
          void remoteApi
            .createLocalDir(params.path)
            .then(() => reply(msg.id, { result: { ok: true } }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "fs.createRemoteDir") {
          if (!hasWriteFsScope(permSet) || !permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing fs.scoped:readwrite or device.list:read permission" },
            });
            return;
          }
          const hostId = typeof params.hostId === "string" ? params.hostId.trim() : "";
          const targetId = typeof params.targetId === "string" ? params.targetId.trim() : "";
          if (!hostId || !targetId || !isSafeFsPath(params.path)) {
            reply(msg.id, { error: { code: -32602, message: "invalid directory parameters" } });
            return;
          }
          void remoteApi
            .createRemoteDir(hostId, targetId, params.path)
            .then(() => reply(msg.id, { result: { ok: true } }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "fs.pushFile") {
          if (!hasWriteFsScope(permSet) || !permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing fs.scoped:readwrite or device.list:read permission" },
            });
            return;
          }
          const hostId = typeof params.hostId === "string" ? params.hostId.trim() : "";
          const targetId = typeof params.targetId === "string" ? params.targetId.trim() : "";
          if (!hostId || !targetId || !isSafeFsPath(params.localPath) || !isSafeFsPath(params.remoteDir)) {
            reply(msg.id, { error: { code: -32602, message: "invalid pushFile parameters" } });
            return;
          }
          void remoteApi
            .pushLocalFileToRemote(hostId, targetId, params.localPath, params.remoteDir)
            .then((res) => reply(msg.id, { result: { ok: true, detail: res?.detail } }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "fs.pullFile") {
          if (!hasWriteFsScope(permSet) || !permSet.has("device.list:read")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing fs.scoped:readwrite or device.list:read permission" },
            });
            return;
          }
          const hostId = typeof params.hostId === "string" ? params.hostId.trim() : "";
          const targetId = typeof params.targetId === "string" ? params.targetId.trim() : "";
          if (!hostId || !targetId || !isSafeFsPath(params.remotePath) || !isSafeFsPath(params.localDir)) {
            reply(msg.id, { error: { code: -32602, message: "invalid pullFile parameters" } });
            return;
          }
          void remoteApi
            .pullRemoteFileToLocal(hostId, targetId, params.remotePath, params.localDir)
            .then((res) => reply(msg.id, { result: { ok: true, detail: res?.detail } }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "stream.open") {
          if (!permSet.has("krp.stream:binary")) {
            reply(msg.id, { error: { code: -32001, message: "missing krp.stream:binary permission" } });
            return;
          }
          const tag = typeof params.tag === "string" ? params.tag : "data";
          const comp =
            params.compression === "gzip" || params.compression === "deflate"
              ? params.compression
              : "none";
          const st = openPluginBinaryStream(pluginId, tag, comp);
          reply(msg.id, { result: { streamId: st.streamId } });
          return;
        }

        if (method === "stream.write") {
          if (!permSet.has("krp.stream:binary")) {
            reply(msg.id, { error: { code: -32001, message: "missing krp.stream:binary permission" } });
            return;
          }
          const streamId = typeof params.streamId === "string" ? params.streamId : "";
          const dataBase64 = typeof params.dataBase64 === "string" ? params.dataBase64 : "";
          const wr = writePluginBinaryStream(pluginId, streamId, dataBase64);
          reply(msg.id, { result: wr });
          return;
        }

        if (method === "stream.close") {
          closePluginBinaryStream(pluginId, typeof params.streamId === "string" ? params.streamId : "");
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ext.sendBinary") {
          if (!permSet.has("krp.stream:binary") || !permSet.has("krp.ext:send")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing krp.stream:binary or krp.ext:send permission" },
            });
            return;
          }
          const schema = typeof params.schema === "string" ? params.schema.trim() : "";
          const requiredPrefix = `ext.plugin.${pluginId}.`;
          if (!schema.startsWith(requiredPrefix)) {
            reply(msg.id, { error: { code: -32002, message: `schema must start with '${requiredPrefix}'` } });
            return;
          }
          const dataBase64 = typeof params.dataBase64 === "string" ? params.dataBase64 : "";
          const comp =
            params.compression === "gzip" || params.compression === "deflate"
              ? params.compression
              : "none";
          if (!ctx?.onSendBinaryExt) {
            reply(msg.id, { result: { ok: true, queued: false } });
            return;
          }
          void ctx
            .onSendBinaryExt(schema, dataBase64, comp)
            .then(() => reply(msg.id, { result: { ok: true } }))
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            );
          return;
        }

        if (method === "net.fetch") {
          const rawUrl = typeof params.url === "string" ? params.url : "";
          const checked = validatePluginFetchUrl(rawUrl, permSet);
          if (!checked.ok) {
            reply(msg.id, { error: { code: -32002, message: checked.error } });
            return;
          }
          const ctrl = new AbortController();
          const timeoutMs =
            typeof params.timeoutMs === "number"
              ? Math.max(1000, Math.min(15000, params.timeoutMs))
              : 10000;
          const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
          const fetchMethod =
            params.method === "POST" ||
            params.method === "PUT" ||
            params.method === "PATCH" ||
            params.method === "DELETE"
              ? params.method
              : "GET";
          const fetchHeaders =
            params.headers && typeof params.headers === "object" && !Array.isArray(params.headers)
              ? (params.headers as Record<string, string>)
              : undefined;
          const fetchBody = typeof params.body === "string" ? params.body : undefined;
          void fetch(checked.url, {
            method: fetchMethod,
            headers: fetchHeaders,
            body: fetchMethod === "GET" ? undefined : fetchBody,
            signal: ctrl.signal,
            credentials: "omit",
          })
            .then(async (resp) => {
              const rawText = await resp.text();
              const headers: Record<string, string> = {};
              resp.headers.forEach((v, k) => {
                headers[k] = v;
              });
              reply(msg.id, {
                result: {
                  status: resp.status,
                  headers,
                  bodyText: rawText.slice(0, MAX_FETCH_RESPONSE_BYTES),
                },
              });
            })
            .catch((err: unknown) =>
              reply(msg.id, { error: { code: -32005, message: String(err) } })
            )
            .finally(() => window.clearTimeout(timer));
          return;
        }

        if (method === "ext.send") {
          if (!permSet.has("krp.ext:send")) {
            reply(msg.id, {
              error: { code: -32001, message: "missing krp.ext:send permission" },
            });
            return;
          }
          const schema = typeof params.schema === "string" ? params.schema.trim() : "";
          const requiredPrefix = `ext.plugin.${pluginId}.`;
          if (!schema.startsWith(requiredPrefix)) {
            reply(msg.id, {
              error: {
                code: -32002,
                message: `schema must start with '${requiredPrefix}'`,
              },
            });
            return;
          }
          const payload =
            params.payload && typeof params.payload === "object" && !Array.isArray(params.payload)
              ? (params.payload as Record<string, unknown>)
              : {};
          if (!onSendExt) {
            reply(msg.id, {
              error: { code: -32004, message: "ext.send bridge unavailable" },
            });
            return;
          }
          void onSendExt(schema, payload)
            .then(() => reply(msg.id, { result: { ok: true } }))
            .catch((err: unknown) => {
              reply(msg.id, {
                error: { code: -32005, message: String(err) },
              });
            });
          return;
        }

        reply(msg.id, {
          error: { code: -32601, message: `unsupported method: ${method}` },
        });
      } catch (err) {
        const errText = err instanceof Error ? err.message : String(err);
        pluginRegistry.recordPluginFault(pluginId, errText);
        reply(msg.id, {
          error: { code: -32603, message: errText },
        });
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [pluginId, permSet, onSendExt, title, safeEntry]);

  return (
    <iframe
      ref={iframeRef}
      title={title}
      src={iframeSrc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onLoad={() => {
        const ctx = hostContextRef.current;
        try {
          const win = iframeRef.current?.contentWindow;
          win?.postMessage(
            {
              jsonrpc: "2.0",
              method: "event.theme.tokensChanged",
              params: collectHostDesignTokens(ctx?.theme),
            },
            "*"
          );
          if (ctx?.locale) {
            win?.postMessage(
              {
                jsonrpc: "2.0",
                method: "event.locale.changed",
                params: { locale: ctx.locale, dir: "ltr" },
              },
              "*"
            );
          }
        } catch {
          // Ignore detached iframe windows.
        }
      }}
      className={className ?? "h-[360px] w-full rounded-lg border border-border/70 bg-background"}
    />
  );
}

/**
 * Tier-2 sandboxed UI plugin host (ABI v1.2.0).
 * Renders plugin assets inside a zero-same-origin iframe (`sandbox="allow-scripts"`)
 * backed by a strict JSON-RPC 2.0 `postMessage` bridge scoped to declared permissions.
 *
 * Completely omitted from App Store builds (`__KUKU_STORE_CHANNEL__`).
 */
export function PluginIframeSandbox(props: PluginIframeSandboxProps) {
  if (typeof __KUKU_STORE_CHANNEL__ !== "undefined" && __KUKU_STORE_CHANNEL__) {
    return null;
  }
  return <PluginIframeSandboxInner {...props} />;
}

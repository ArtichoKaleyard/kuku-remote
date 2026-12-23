import { useEffect, useMemo, useRef } from "react";
import { remoteApi } from "../api/remote";
import type { ConnectedHostView } from "../types/remote";
import { getOfficialPluginDescriptor } from "./officialCatalog";
import { pluginRegistry } from "./pluginRegistry";

export const HOST_PLUGIN_ABI_VERSION = "1.1.0";

export interface PluginIframeSandboxHostContext {
  appVersion?: string;
  platform?: string;
  locale?: string;
  theme?: string;
  hosts?: ConnectedHostView[];
  activeHostId?: string | null;
  activeTargetId?: string | null;
  onToast?: (msg: string) => void;
  onOpenSlot?: (target: "devices" | "settings" | "transfer" | "terminal") => void;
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

const ABI_CAPABILITIES = [
  "host.info",
  "config.get",
  "config.set",
  "config.reset",
  "ui.toast",
  "ui.openSlot",
  "devices.list",
  "devices.getActive",
  "fs.listLocal",
  "fs.listRemote",
  "fs.createLocalDir",
  "fs.createRemoteDir",
  "fs.pushFile",
  "fs.pullFile",
  "ext.send",
  "events",
];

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
    }
  }, [hostContext?.theme]);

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
              capabilities: ABI_CAPABILITIES,
            },
          });
          return;
        }

        const hasUiScope =
          permSet.has("ui.settings") || permSet.has("ui.workspace") || permSet.has("ui.toolbar");

        if (method === "ui.toast") {
          if (!hasUiScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing ui.* permission" },
            });
            return;
          }
          const message = typeof params.message === "string" ? params.message.slice(0, 300) : "";
          if (message) {
            ctx?.onToast?.(message);
          }
          reply(msg.id, { result: { ok: true } });
          return;
        }

        if (method === "ui.openSlot") {
          if (!hasUiScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing ui.* permission" },
            });
            return;
          }
          const target = params.target;
          if (
            target !== "devices" &&
            target !== "settings" &&
            target !== "transfer" &&
            target !== "terminal"
          ) {
            reply(msg.id, {
              error: { code: -32602, message: "invalid slot target" },
            });
            return;
          }
          ctx?.onOpenSlot?.(target);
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

        const hasConfigScope =
          permSet.has("storage.local") || permSet.has("ui.settings");

        if (method === "config.get") {
          if (!hasConfigScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing storage.local/ui.settings permission" },
            });
            return;
          }
          const cfg = stripSecretFields(
            pluginId,
            pluginRegistry.getPluginConfig(pluginId)
          );
          reply(msg.id, { result: cfg });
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
          const updated = stripSecretFields(
            pluginId,
            pluginRegistry.updatePluginConfig(pluginId, patch)
          );
          reply(msg.id, { result: updated });
          return;
        }

        if (method === "config.reset") {
          if (!hasConfigScope) {
            reply(msg.id, {
              error: { code: -32001, message: "missing storage.local/ui.settings permission" },
            });
            return;
          }
          const reset = stripSecretFields(
            pluginId,
            pluginRegistry.resetPluginConfig(pluginId)
          );
          reply(msg.id, { result: reset });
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
  }, [pluginId, permSet, onSendExt]);

  return (
    <iframe
      ref={iframeRef}
      title={title}
      src={iframeSrc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className={className ?? "h-[360px] w-full rounded-lg border border-border/70 bg-background"}
    />
  );
}

/**
 * Tier-2 sandboxed UI plugin host (ABI v1.1).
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

import { useEffect, useMemo, useRef } from "react";
import { getOfficialPluginDescriptor } from "./officialCatalog";
import { pluginRegistry } from "./pluginRegistry";

export interface PluginIframeSandboxProps {
  pluginId: string;
  entryPath?: string;
  permissions: readonly string[];
  title: string;
  className?: string;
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

function PluginIframeSandboxInner({
  pluginId,
  entryPath = "ui/index.html",
  permissions,
  title,
  className,
  onSendExt,
}: PluginIframeSandboxProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const permSet = useMemo(() => new Set(permissions), [permissions]);
  const safeEntry = useMemo(() => sanitizeEntryPath(entryPath), [entryPath]);
  const safeId = encodeURIComponent(pluginId.trim());
  const iframeSrc = `kukuplugin://${safeId}/${safeEntry}`;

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
 * Tier-2 sandboxed UI plugin host.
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

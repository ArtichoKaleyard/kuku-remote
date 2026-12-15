export type PowerWebhookMethod = "POST" | "GET" | "PUT";
export type PowerWebhookTriggerMode = "wol_and_webhook" | "webhook_only";

export interface DevicePowerWebhookConfig {
  enabled: boolean;
  url: string;
  method: PowerWebhookMethod;
  headersText: string;
  body: string;
  triggerMode: PowerWebhookTriggerMode;
}

export interface PowerWebhookHeader {
  key: string;
  value: string;
}

export interface ValidatedPowerWebhookPayload {
  url: string;
  method: PowerWebhookMethod;
  headers: PowerWebhookHeader[];
  body: string | null;
  triggerMode: PowerWebhookTriggerMode;
}

export const DEVICE_POWER_WEBHOOK_STORAGE_KEY = "kuku.remote.devicePowerWebhook.v1";
export const DEVICE_POWER_WEBHOOK_EVENT = "kuku:device-power-webhook-changed";

const MAX_WEBHOOK_HEADERS = 16;
const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;

function normalizeStoredConfig(raw: unknown): DevicePowerWebhookConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const url = typeof obj.url === "string" ? obj.url.trim() : "";
  if (!url) return null;
  const methodRaw = typeof obj.method === "string" ? obj.method.trim().toUpperCase() : "POST";
  const method: PowerWebhookMethod =
    methodRaw === "GET" || methodRaw === "PUT" || methodRaw === "POST" ? methodRaw : "POST";
  const triggerMode: PowerWebhookTriggerMode =
    obj.triggerMode === "webhook_only" ? "webhook_only" : "wol_and_webhook";
  return {
    enabled: Boolean(obj.enabled),
    url,
    method,
    headersText: typeof obj.headersText === "string" ? obj.headersText : "",
    body: typeof obj.body === "string" ? obj.body : "",
    triggerMode,
  };
}

function readStore(): Record<string, DevicePowerWebhookConfig> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(DEVICE_POWER_WEBHOOK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, DevicePowerWebhookConfig> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const normalized = normalizeStoredConfig(v);
      if (normalized) {
        out[k] = normalized;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeStore(next: Record<string, DevicePowerWebhookConfig>): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Object.keys(next).length === 0) {
      localStorage.removeItem(DEVICE_POWER_WEBHOOK_STORAGE_KEY);
    } else {
      localStorage.setItem(DEVICE_POWER_WEBHOOK_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota/private-mode errors
  }
}

export function getDevicePowerWebhook(deviceId: string): DevicePowerWebhookConfig | null {
  const key = deviceId.trim();
  if (!key) return null;
  const store = readStore();
  return store[key] ?? null;
}

export function setDevicePowerWebhook(
  deviceId: string,
  config: DevicePowerWebhookConfig | null
): void {
  const key = deviceId.trim();
  if (!key) return;
  const store = readStore();
  const normalized = config ? normalizeStoredConfig(config) : null;
  if (!normalized) {
    delete store[key];
  } else {
    store[key] = normalized;
  }
  writeStore(store);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(
      new CustomEvent(DEVICE_POWER_WEBHOOK_EVENT, {
        detail: { deviceId: key, config: normalized },
      })
    );
  }
}

export function hasActiveDevicePowerWebhook(deviceId: string): boolean {
  const cfg = getDevicePowerWebhook(deviceId);
  if (!cfg?.enabled) return false;
  return validateDevicePowerWebhook(cfg).ok;
}

export function parsePowerWebhookHeaders(
  headersText: string
): { ok: true; headers: PowerWebhookHeader[] } | { ok: false; error: string } {
  const lines = headersText.split(/\r?\n/);
  const headers: PowerWebhookHeader[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      return { ok: false, error: `Invalid header line (expected Key: Value): ${trimmed}` };
    }
    const key = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim();
    if (!key || /[\r\n\0\s]/.test(key) || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) {
      return { ok: false, error: `Invalid header name: ${key}` };
    }
    if (/[\r\n\0]/.test(value)) {
      return { ok: false, error: `Invalid control characters in header value for ${key}` };
    }
    headers.push({ key, value });
    if (headers.length > MAX_WEBHOOK_HEADERS) {
      return { ok: false, error: `Too many headers (max ${MAX_WEBHOOK_HEADERS})` };
    }
  }
  return { ok: true, headers };
}

export function validateDevicePowerWebhook(
  config: Pick<DevicePowerWebhookConfig, "url" | "method" | "headersText" | "body" | "triggerMode">
): { ok: true; payload: ValidatedPowerWebhookPayload } | { ok: false; error: string } {
  const trimmedUrl = config.url.trim();
  if (!trimmedUrl) {
    return { ok: false, error: "Webhook URL is required" };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedUrl);
  } catch {
    return { ok: false, error: "Invalid URL format" };
  }
  const proto = parsedUrl.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:") {
    return { ok: false, error: `Unsupported URL protocol: ${parsedUrl.protocol}` };
  }
  if (!parsedUrl.hostname) {
    return { ok: false, error: "Webhook URL must include a host" };
  }

  const parsedHeaders = parsePowerWebhookHeaders(config.headersText);
  if (!parsedHeaders.ok) {
    return parsedHeaders;
  }

  const method: PowerWebhookMethod =
    config.method === "GET" || config.method === "PUT" || config.method === "POST"
      ? config.method
      : "POST";
  const headers = [...parsedHeaders.headers];
  const rawBody = config.body ?? "";
  let body: string | null = null;
  if (method !== "GET" && rawBody.length > 0) {
    const byteLen = new TextEncoder().encode(rawBody).length;
    if (byteLen > MAX_WEBHOOK_BODY_BYTES) {
      return { ok: false, error: `Request body exceeds ${MAX_WEBHOOK_BODY_BYTES} bytes` };
    }
    body = rawBody;
    const trimmedBody = rawBody.trimStart();
    const hasContentType = headers.some((h) => h.key.toLowerCase() === "content-type");
    if (!hasContentType && (trimmedBody.startsWith("{") || trimmedBody.startsWith("["))) {
      headers.push({ key: "Content-Type", value: "application/json" });
    }
  }

  return {
    ok: true,
    payload: {
      url: parsedUrl.toString(),
      method,
      headers,
      body,
      triggerMode: config.triggerMode === "webhook_only" ? "webhook_only" : "wol_and_webhook",
    },
  };
}

export type DeviceRouteModeOverride = "inherit" | "p2p_first" | "force_relay";

export const DEVICE_ROUTE_MODE_STORAGE_KEY = "kuku.remote.deviceRouteMode.v1";
export const DEVICE_ROUTE_OVERRIDE_EVENT = "kuku:device-route-override-changed";

function readStore(): Record<string, "p2p_first" | "force_relay"> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(DEVICE_ROUTE_MODE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, "p2p_first" | "force_relay"> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === "p2p_first" || v === "force_relay") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeStore(next: Record<string, "p2p_first" | "force_relay">): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Object.keys(next).length === 0) {
      localStorage.removeItem(DEVICE_ROUTE_MODE_STORAGE_KEY);
    } else {
      localStorage.setItem(DEVICE_ROUTE_MODE_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore quota/private-mode storage failures
  }
}

export function getDeviceRouteModeOverride(deviceId: string): DeviceRouteModeOverride {
  const key = deviceId.trim();
  if (!key) return "inherit";
  const map = readStore();
  return map[key] ?? "inherit";
}

export function setDeviceRouteModeOverride(
  deviceId: string,
  mode: DeviceRouteModeOverride
): void {
  const key = deviceId.trim();
  if (!key) return;
  const map = readStore();
  if (mode === "inherit") {
    delete map[key];
  } else {
    map[key] = mode;
  }
  writeStore(map);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(
      new CustomEvent(DEVICE_ROUTE_OVERRIDE_EVENT, {
        detail: { deviceId: key, mode },
      })
    );
  }
}

export function resolveDeviceRouteModeOverrideForConnect(
  deviceId: string
): "p2p_first" | "force_relay" | null {
  const mode = getDeviceRouteModeOverride(deviceId);
  return mode === "inherit" ? null : mode;
}

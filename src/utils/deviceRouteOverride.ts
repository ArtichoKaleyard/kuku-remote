export type DeviceRouteModeOverride = "inherit" | "p2p_first" | "force_relay";

export const DEVICE_ROUTE_MODE_STORAGE_KEY = "kuku.remote.deviceRouteMode.v1";
export const DEVICE_ROUTE_OVERRIDE_EVENT = "kuku:device-route-override-changed";
export const DEVICE_ROUTE_OVERRIDE_CHANNEL = "kuku.deviceRouteModeOverrides.v1";

export const DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY = "kuku.remote.devicePreferredEndpoint.v1";
export const DEVICE_PREFERRED_ENDPOINT_EVENT = "kuku:device-preferred-endpoint-changed";
export const DEVICE_PREFERRED_ENDPOINT_CHANNEL = "kuku.devicePreferredEndpoints.v1";

function broadcastOverrideChange(deviceId: string, mode: DeviceRouteModeOverride): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const ch = new BroadcastChannel(DEVICE_ROUTE_OVERRIDE_CHANNEL);
    ch.postMessage({ deviceId, mode });
    ch.close();
  } catch {
    // ignore environments without BroadcastChannel support
  }
}

function broadcastPreferredEndpointChange(deviceId: string, addr: string | null): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const ch = new BroadcastChannel(DEVICE_PREFERRED_ENDPOINT_CHANNEL);
    ch.postMessage({ deviceId, addr });
    ch.close();
  } catch {
    // ignore environments without BroadcastChannel support
  }
}

export function subscribeDeviceRouteModeOverrides(onChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === DEVICE_ROUTE_MODE_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener(DEVICE_ROUTE_OVERRIDE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      ch = new BroadcastChannel(DEVICE_ROUTE_OVERRIDE_CHANNEL);
      ch.addEventListener("message", onChange);
    } catch {
      ch = null;
    }
  }
  return () => {
    window.removeEventListener(DEVICE_ROUTE_OVERRIDE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
    if (ch) {
      try {
        ch.removeEventListener("message", onChange);
        ch.close();
      } catch {
        // ignore close errors
      }
    }
  };
}

export function subscribeDevicePreferredEndpoints(onChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener(DEVICE_PREFERRED_ENDPOINT_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      ch = new BroadcastChannel(DEVICE_PREFERRED_ENDPOINT_CHANNEL);
      ch.addEventListener("message", onChange);
    } catch {
      ch = null;
    }
  }
  return () => {
    window.removeEventListener(DEVICE_PREFERRED_ENDPOINT_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
    if (ch) {
      try {
        ch.removeEventListener("message", onChange);
        ch.close();
      } catch {
        // ignore close errors
      }
    }
  };
}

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

function readPreferredEndpointStore(): Record<string, string> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePreferredEndpointStore(next: Record<string, string>): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Object.keys(next).length === 0) {
      localStorage.removeItem(DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY);
    } else {
      localStorage.setItem(DEVICE_PREFERRED_ENDPOINT_STORAGE_KEY, JSON.stringify(next));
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

export function getDevicePreferredEndpoint(deviceId: string): string | null {
  const key = deviceId.trim();
  if (!key) return null;
  const map = readPreferredEndpointStore();
  return map[key] ?? null;
}

export function setDevicePreferredEndpoint(deviceId: string, addr: string | null): void {
  const key = deviceId.trim();
  if (!key) return;
  const clean = addr?.trim() ? addr.trim() : null;
  const map = readPreferredEndpointStore();
  if (!clean) {
    delete map[key];
  } else {
    map[key] = clean;
  }
  writePreferredEndpointStore(map);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(
      new CustomEvent(DEVICE_PREFERRED_ENDPOINT_EVENT, {
        detail: { deviceId: key, addr: clean },
      })
    );
  }
  broadcastPreferredEndpointChange(key, clean);

  // Mutual exclusion: pinning a direct IP clears `force_relay` so the chosen IP actually dials.
  if (clean && getDeviceRouteModeOverride(key) === "force_relay") {
    setDeviceRouteModeOverride(key, "inherit");
  }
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
  broadcastOverrideChange(key, mode);

  // Mutual exclusion: forcing relay clears any pinned direct IP so the two never conflict.
  if (mode === "force_relay" && getDevicePreferredEndpoint(key) !== null) {
    setDevicePreferredEndpoint(key, null);
  }
}

export function resolveDeviceRouteModeOverrideForConnect(
  deviceId: string
): "p2p_first" | "force_relay" | null {
  const mode = getDeviceRouteModeOverride(deviceId);
  return mode === "inherit" ? null : mode;
}

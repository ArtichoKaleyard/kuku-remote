/**
 * Per-device & per-display OS System Scale persistence for KuKu Remote.
 *
 * Unlike local viewport zoom (`stageViewportEngine`), OS system scale controls the remote
 * host monitor's DPI scale factor (e.g. Windows 100%/125%/150%/200% or macOS Retina/virtual
 * scaled mode). Virtual displays created across sessions often receive new `display-N` IDs,
 * so virtual display scale preferences are also mirrored to a host-level `__virtual__` slot.
 */

export interface SavedDisplaySystemScalePolicy {
  scalePercent: number;
  applyOnConnect: boolean;
  updatedAtMs: number;
}

export const DISPLAY_SYSTEM_SCALE_STORAGE_KEY = "kuku-remote-display-system-scale-v1";
const SCALE_CHANGED_EVENT = "kuku-display-system-scale-changed";
const VIRTUAL_FALLBACK_TARGET = "__virtual__";

export function buildDisplaySystemScaleKey(hostId: string, targetId: string): string {
  const hid = String(hostId || "").trim();
  const tid = String(targetId || "").trim() || "display-0";
  return hid ? `${hid}::${tid}` : "";
}

export function buildVirtualDisplaySystemScaleKey(hostId: string): string {
  const hid = String(hostId || "").trim();
  return hid ? `${hid}::${VIRTUAL_FALLBACK_TARGET}` : "";
}

function isValidScalePercent(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val >= 100 && val <= 500;
}

function isValidSavedScaleEntry(raw: unknown): raw is SavedDisplaySystemScalePolicy {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  if (!isValidScalePercent(r.scalePercent)) return false;
  if (typeof r.applyOnConnect !== "boolean") return false;
  return true;
}

export function loadAllDisplaySystemScales(): Record<string, SavedDisplaySystemScalePolicy> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DISPLAY_SYSTEM_SCALE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SavedDisplaySystemScalePolicy> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k && isValidSavedScaleEntry(v)) {
        out[k] = {
          scalePercent: Math.round(v.scalePercent),
          applyOnConnect: Boolean(v.applyOnConnect),
          updatedAtMs: typeof v.updatedAtMs === "number" && Number.isFinite(v.updatedAtMs) ? v.updatedAtMs : 0,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllDisplaySystemScales(
  nextMap: Record<string, SavedDisplaySystemScalePolicy>
): void {
  if (typeof window === "undefined") return;
  try {
    if (Object.keys(nextMap).length === 0) {
      window.localStorage.removeItem(DISPLAY_SYSTEM_SCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(DISPLAY_SYSTEM_SCALE_STORAGE_KEY, JSON.stringify(nextMap));
    }
    window.dispatchEvent(new CustomEvent(SCALE_CHANGED_EVENT));
  } catch {
    // ignore storage quota errors
  }
}

export function getSavedDisplaySystemScale(
  hostId: string,
  targetId: string,
  isVirtual = false
): SavedDisplaySystemScalePolicy | null {
  const map = loadAllDisplaySystemScales();
  const tid = String(targetId || "").trim();
  if (tid) {
    const exactKey = buildDisplaySystemScaleKey(hostId, tid);
    if (exactKey && map[exactKey]) {
      return map[exactKey];
    }
  }
  if (isVirtual) {
    const virtKey = buildVirtualDisplaySystemScaleKey(hostId);
    if (virtKey && map[virtKey]) {
      return map[virtKey];
    }
  }
  if (!tid && !isVirtual) {
    const fallbackKey = buildDisplaySystemScaleKey(hostId, "display-0");
    if (fallbackKey && map[fallbackKey]) {
      return map[fallbackKey];
    }
  }
  return null;
}

export function saveDisplaySystemScale(
  hostId: string,
  targetId: string,
  scalePercent: number,
  applyOnConnect = true,
  isVirtual = false
): SavedDisplaySystemScalePolicy | null {
  const hid = String(hostId || "").trim();
  if (!hid || !isValidScalePercent(scalePercent)) return null;
  const tid = String(targetId || "").trim();
  const entry: SavedDisplaySystemScalePolicy = {
    scalePercent: Math.round(scalePercent),
    applyOnConnect: Boolean(applyOnConnect),
    updatedAtMs: Date.now(),
  };
  const map = loadAllDisplaySystemScales();
  if (tid || !isVirtual) {
    const exactKey = buildDisplaySystemScaleKey(hid, tid || "display-0");
    if (exactKey) {
      map[exactKey] = entry;
    }
  }
  if (isVirtual) {
    const virtKey = buildVirtualDisplaySystemScaleKey(hid);
    if (virtKey) {
      map[virtKey] = entry;
    }
  }
  writeAllDisplaySystemScales(map);
  return entry;
}

export function clearSavedDisplaySystemScale(
  hostId: string,
  targetId: string,
  isVirtual = false
): void {
  const hid = String(hostId || "").trim();
  if (!hid) return;
  const tid = String(targetId || "").trim();
  const map = loadAllDisplaySystemScales();
  let changed = false;
  if (tid || !isVirtual) {
    const exactKey = buildDisplaySystemScaleKey(hid, tid || "display-0");
    if (exactKey && exactKey in map) {
      delete map[exactKey];
      changed = true;
    }
  }
  if (isVirtual) {
    const virtKey = buildVirtualDisplaySystemScaleKey(hid);
    if (virtKey && virtKey in map) {
      delete map[virtKey];
      changed = true;
    }
  }
  if (changed) {
    writeAllDisplaySystemScales(map);
  }
}

export function subscribeDisplaySystemScaleChanges(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === DISPLAY_SYSTEM_SCALE_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(SCALE_CHANGED_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SCALE_CHANGED_EVENT, listener);
  };
}

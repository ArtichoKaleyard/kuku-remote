export interface DeviceSortMeta {
  online: boolean;
  hostDisabled?: boolean;
  connected?: boolean;
  favorite?: boolean;
  lastSeenMs?: number;
  title?: string;
}

/**
 * Deterministic comparator placing online active devices first, then online paused,
 * then offline devices (most recently seen first), with connected/favorite/title tie-breakers.
 */
export function compareDevicePriority(a: DeviceSortMeta, b: DeviceSortMeta): number {
  const rank = (m: DeviceSortMeta): number => {
    if (m.online && !m.hostDisabled) return 0;
    if (m.online && m.hostDisabled) return 1;
    return 2;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;

  if (ra < 2) {
    const ca = a.connected ? 0 : 1;
    const cb = b.connected ? 0 : 1;
    if (ca !== cb) return ca - cb;
  }

  const fa = a.favorite ? 0 : 1;
  const fb = b.favorite ? 0 : 1;
  if (fa !== fb) return fa - fb;

  if (ra === 2) {
    const la = a.lastSeenMs ?? 0;
    const lb = b.lastSeenMs ?? 0;
    if (la !== lb) return lb - la;
  }

  const ta = (a.title ?? "").trim().toLowerCase();
  const tb = (b.title ?? "").trim().toLowerCase();
  return ta.localeCompare(tb);
}

/**
 * Returns a new array sorted by {@link compareDevicePriority}.
 */
export function sortDevicesByPriority<T>(
  items: readonly T[],
  getMeta: (item: T) => DeviceSortMeta
): T[] {
  return [...items].sort((a, b) => compareDevicePriority(getMeta(a), getMeta(b)));
}

/**
 * Splits items into sorted `online` and `offline` buckets for per-group rendering.
 */
export function partitionOnlineOffline<T>(
  items: readonly T[],
  getMeta: (item: T) => DeviceSortMeta
): { online: T[]; offline: T[] } {
  const sorted = sortDevicesByPriority(items, getMeta);
  const online: T[] = [];
  const offline: T[] = [];
  for (const item of sorted) {
    if (getMeta(item).online) {
      online.push(item);
    } else {
      offline.push(item);
    }
  }
  return { online, offline };
}

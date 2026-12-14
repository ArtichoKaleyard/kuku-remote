import { useCallback, useEffect, useState } from "react";

export interface CustomDeviceGroup {
  id: string;
  name: string;
}

export interface AssignableDeviceSummary {
  id: string;
  name: string;
  subtitle?: string;
}

const GROUPS_STORAGE_KEY = "kuku.remote.customGroups.v1";
const DEVICE_GROUP_MAP_KEY = "kuku.remote.deviceGroupMap.v1";
const DEVICE_ALIAS_MAP_KEY = "kuku.remote.deviceAliases.v1";
const HIDDEN_DEVICE_KEYS_STORAGE = "kuku.remote.hiddenDevices.v1";
const GROUPS_SYNC_EVENT = "kuku-device-groups-changed";

export function loadDeviceAliases(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DEVICE_ALIAS_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveDeviceAlias(deviceKey: string, rawAlias: string): Record<string, string> {
  const cur = loadDeviceAliases();
  const next = { ...cur };
  const clean = rawAlias.trim().slice(0, 40);
  if (clean) {
    next[deviceKey] = clean;
  } else {
    delete next[deviceKey];
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(DEVICE_ALIAS_MAP_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(new CustomEvent(GROUPS_SYNC_EVENT));
  }
  return next;
}

export function loadHiddenDeviceKeys(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HIDDEN_DEVICE_KEYS_STORAGE);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === "string" && s.length > 0);
  } catch {
    return [];
  }
}

export function saveHiddenDeviceKeys(keys: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIDDEN_DEVICE_KEYS_STORAGE, JSON.stringify(Array.from(new Set(keys))));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(GROUPS_SYNC_EVENT));
}

export function useDeviceLocalMeta() {
  const [aliases, setAliases] = useState<Record<string, string>>(() => loadDeviceAliases());
  const [hiddenKeys, setHiddenKeys] = useState<string[]>(() => loadHiddenDeviceKeys());

  useEffect(() => {
    const sync = () => {
      setAliases(loadDeviceAliases());
      setHiddenKeys(loadHiddenDeviceKeys());
    };
    window.addEventListener(GROUPS_SYNC_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(GROUPS_SYNC_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const setAlias = useCallback((deviceKey: string, alias: string) => {
    setAliases(saveDeviceAlias(deviceKey, alias));
  }, []);

  const hideDevice = useCallback((deviceKey: string) => {
    const cur = loadHiddenDeviceKeys();
    if (!cur.includes(deviceKey)) {
      const next = [...cur, deviceKey];
      saveHiddenDeviceKeys(next);
      setHiddenKeys(next);
    }
  }, []);

  const clearHiddenDevices = useCallback(() => {
    saveHiddenDeviceKeys([]);
    setHiddenKeys([]);
  }, []);

  return {
    aliases,
    hiddenKeys,
    setAlias,
    hideDevice,
    clearHiddenDevices,
  };
}

export function loadCustomDeviceGroups(): CustomDeviceGroup[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(GROUPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomDeviceGroup =>
        Boolean(item && typeof item.id === "string" && typeof item.name === "string" && item.name.trim())
    );
  } catch {
    return [];
  }
}

export function saveCustomDeviceGroups(groups: CustomDeviceGroup[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(groups));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(GROUPS_SYNC_EVENT));
}

export function loadDeviceGroupAssignments(): Record<string, string[]> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DEVICE_GROUP_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((g): g is string => typeof g === "string");
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveDeviceGroupAssignments(map: Record<string, string[]>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEVICE_GROUP_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(GROUPS_SYNC_EVENT));
}

export function useCustomDeviceGroups() {
  const [groups, setGroups] = useState<CustomDeviceGroup[]>(() => loadCustomDeviceGroups());
  const [assignments, setAssignments] = useState<Record<string, string[]>>(() =>
    loadDeviceGroupAssignments()
  );

  useEffect(() => {
    const sync = () => {
      setGroups(loadCustomDeviceGroups());
      setAssignments(loadDeviceGroupAssignments());
    };
    window.addEventListener(GROUPS_SYNC_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(GROUPS_SYNC_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const createGroup = useCallback((rawName: string): CustomDeviceGroup | null => {
    const name = rawName.trim().slice(0, 32);
    if (!name) return null;
    const cur = loadCustomDeviceGroups();
    const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const created: CustomDeviceGroup = { id, name };
    saveCustomDeviceGroups([...cur, created]);
    return created;
  }, []);

  const renameGroup = useCallback((groupId: string, rawName: string) => {
    const name = rawName.trim().slice(0, 32);
    if (!name) return;
    const cur = loadCustomDeviceGroups();
    saveCustomDeviceGroups(cur.map((g) => (g.id === groupId ? { ...g, name } : g)));
  }, []);

  const deleteGroup = useCallback((groupId: string) => {
    const cur = loadCustomDeviceGroups().filter((g) => g.id !== groupId);
    saveCustomDeviceGroups(cur);
    const curMap = loadDeviceGroupAssignments();
    const nextMap: Record<string, string[]> = {};
    for (const [devId, gids] of Object.entries(curMap)) {
      const filtered = gids.filter((id) => id !== groupId);
      if (filtered.length > 0) nextMap[devId] = filtered;
    }
    saveDeviceGroupAssignments(nextMap);
  }, []);

  const toggleDeviceInGroup = useCallback((deviceId: string, groupId: string) => {
    if (!deviceId || !groupId) return;
    const curMap = loadDeviceGroupAssignments();
    const existing = curMap[deviceId] ?? [];
    const next = existing.includes(groupId)
      ? existing.filter((id) => id !== groupId)
      : [...existing, groupId];
    const updated = { ...curMap };
    if (next.length > 0) {
      updated[deviceId] = next;
    } else {
      delete updated[deviceId];
    }
    saveDeviceGroupAssignments(updated);
  }, []);

  const isDeviceInGroup = useCallback(
    (deviceId: string, groupId: string): boolean => {
      return Boolean(assignments[deviceId]?.includes(groupId));
    },
    [assignments]
  );

  return {
    groups,
    assignments,
    createGroup,
    renameGroup,
    deleteGroup,
    toggleDeviceInGroup,
    isDeviceInGroup,
  };
}

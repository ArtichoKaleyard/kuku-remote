export type AppLockMode = "pin" | "password" | "gesture";
export type AppLockIdleMinutes = 0 | 5 | 15 | 30 | 60;

export interface AppLockConfig {
  enabled: boolean;
  mode: AppLockMode;
  secretHash: string;
  biometricEnabled: boolean;
  lockOnStartup: boolean;
  lockOnMinimize: boolean;
  idleLockMinutes: AppLockIdleMinutes;
}

export const APP_LOCK_STORAGE_KEY = "kuku.remote.appLock.v1";
export const APP_LOCK_MAX_FAILED_ATTEMPTS = 5;
export const APP_LOCK_COOLDOWN_MS = 30_000;
export const APP_LOCK_IDLE_OPTIONS: readonly AppLockIdleMinutes[] = [0, 5, 15, 30, 60];

export const DEFAULT_APP_LOCK_CONFIG: AppLockConfig = {
  enabled: false,
  mode: "pin",
  secretHash: "",
  biometricEnabled: false,
  lockOnStartup: true,
  lockOnMinimize: false,
  idleLockMinutes: 0,
};

function normalizeMode(raw: unknown): AppLockMode {
  if (raw === "gesture") return "gesture";
  if (raw === "password") return "password";
  return "pin";
}

function normalizeIdleMinutes(raw: unknown): AppLockIdleMinutes {
  if (raw === 5 || raw === 15 || raw === 30 || raw === 60) {
    return raw;
  }
  return 0;
}

export function normalizeAppLockConfig(raw: Partial<AppLockConfig> | null | undefined): AppLockConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_APP_LOCK_CONFIG };
  }
  const secretHash = typeof raw.secretHash === "string" ? raw.secretHash : "";
  return {
    enabled: Boolean(raw.enabled && secretHash),
    mode: normalizeMode(raw.mode),
    secretHash,
    biometricEnabled: Boolean(raw.biometricEnabled),
    lockOnStartup: typeof raw.lockOnStartup === "boolean" ? raw.lockOnStartup : true,
    lockOnMinimize: Boolean(raw.lockOnMinimize),
    idleLockMinutes: normalizeIdleMinutes(raw.idleLockMinutes),
  };
}

export function loadAppLockConfig(): AppLockConfig {
  if (typeof window === "undefined") {
    return { ...DEFAULT_APP_LOCK_CONFIG };
  }
  try {
    const raw = window.localStorage.getItem(APP_LOCK_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APP_LOCK_CONFIG };
    const parsed = JSON.parse(raw) as Partial<AppLockConfig>;
    return normalizeAppLockConfig(parsed);
  } catch {
    return { ...DEFAULT_APP_LOCK_CONFIG };
  }
}

export function saveAppLockConfig(cfg: AppLockConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APP_LOCK_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota errors
  }
}

/**
 * Deterministic FNV-1a dual-lane 64-bit hex digest (synchronous & WebView-universal
 * even on non-HTTPS origins). Preserved unchanged for v1 migration compatibility.
 */
export function hashLockSecret(secret: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  const salted = `kuku-lock-v1:${secret}`;
  for (let i = 0; i < salted.length; i++) {
    const c = salted.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i * 31);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function isValidAppLockPin(raw: string): boolean {
  return /^\d{4,6}$/.test(raw.trim());
}

export function isValidAppLockPassword(raw: string): boolean {
  const len = raw.trim().length;
  return len >= 4 && len <= 32;
}

export function verifyAppLockSecret(config: AppLockConfig, raw: string): boolean {
  if (!config.secretHash) return false;
  return hashLockSecret(raw) === config.secretHash;
}

export function shouldStartAppLocked(config: AppLockConfig, windowKind: string): boolean {
  return windowKind !== "host-guard" && Boolean(config.enabled && config.secretHash && config.lockOnStartup);
}

export const SKIPPED_UPDATE_VERSION_STORAGE_KEY = "kuku_remote_skipped_update_version_v1";
export const SKIPPED_UPDATE_VERSION_EVENT = "kuku-update-skipped-version-changed";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function notifySkippedVersionChanged(): void {
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(SKIPPED_UPDATE_VERSION_EVENT));
    }
  } catch {
    // ignore event dispatch errors in restricted environments
  }
}

export function normalizeUpdateVersionTag(v: string | null | undefined): string {
  return (v ?? "").trim().replace(/^v/i, "").trim();
}

export function loadSkippedUpdateVersion(storage?: StorageLike | null): string | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(SKIPPED_UPDATE_VERSION_STORAGE_KEY);
    const normalized = normalizeUpdateVersionTag(raw);
    return normalized ? normalized : null;
  } catch {
    return null;
  }
}

export function saveSkippedUpdateVersion(
  version: string,
  storage?: StorageLike | null
): string | null {
  const normalized = normalizeUpdateVersionTag(version);
  if (!normalized) return null;
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(SKIPPED_UPDATE_VERSION_STORAGE_KEY, normalized);
    } catch {
      // ignore storage quota/privacy errors
    }
  }
  notifySkippedVersionChanged();
  return normalized;
}

export function clearSkippedUpdateVersion(storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.removeItem(SKIPPED_UPDATE_VERSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }
  notifySkippedVersionChanged();
}

export function isUpdateVersionSkipped(
  latestVersion: string | null | undefined,
  skippedVersion: string | null | undefined
): boolean {
  const normLatest = normalizeUpdateVersionTag(latestVersion);
  const normSkipped = normalizeUpdateVersionTag(skippedVersion);
  if (!normLatest || !normSkipped) return false;
  return normLatest === normSkipped;
}

export function shouldSuppressStartupUpdatePrompt(opts: {
  latestVersion: string | null | undefined;
  skippedVersion: string | null | undefined;
  rollbackSuppressedVersions?: readonly string[] | null;
  forcedOfficialUpdate?: boolean;
}): boolean {
  if (opts.forcedOfficialUpdate) return false;
  if (isUpdateVersionSkipped(opts.latestVersion, opts.skippedVersion)) {
    return true;
  }
  const normLatest = normalizeUpdateVersionTag(opts.latestVersion);
  if (!normLatest) return false;
  return Boolean(
    opts.rollbackSuppressedVersions?.some(
      (v) => normalizeUpdateVersionTag(v) === normLatest
    )
  );
}

import {
  loadAllDisplayResolutionPolicies,
  loadDisplayResolutionTombstones,
  loadPreferredDisplayResolutionScopeRecord,
  mergeDisplayResolutionPoliciesFromCloud,
  type PreferredDisplayResolutionScope,
} from "./displayResolutionPolicy.ts";
import {
  loadAllDisplaySystemScales,
  loadDisplaySystemScaleTombstones,
  mergeDisplaySystemScalePoliciesFromCloud,
} from "./displaySystemScalePolicy.ts";
import {
  decodeSessionPrefsEncryptedBundle,
  encodeSessionPrefsEncryptedBundle,
  isEncryptedSessionPrefsBundle,
} from "./relayNodeCode.ts";
import {
  loadStageDisplayPreferencesStore,
  mergeStageDisplayPreferencesFromCloud,
  normalizePreferredVideoCodec,
  normalizeSelectedTargetId,
  normalizeStageScaleMode,
  normalizeStreamQualityPreset,
  type PreferredVideoCodec,
  type StageHostDisplayPreferencesEntry,
} from "./stageViewportPreferences.ts";
import type { StreamQualityPreset } from "../types/remote.ts";
import type { StageScaleMode } from "./stageViewportEngine.ts";

export interface SyncedHostDisplayPrefEntryV1 {
  qualityPreset: StreamQualityPreset;
  preferredCodec: PreferredVideoCodec;
  hybridGfxEnabled: boolean;
  fps: number | null;
  customBitrateMbps?: number | null;
  yuv444: boolean;
  dataSaver: boolean;
  viewMode: "fit" | "original" | "stretch";
  scaleMode?: StageScaleMode;
  customPhysicalScale?: number;
  selectedTargetId?: string | null;
  updatedAtMs: number;
}

export interface SyncedResolutionPolicyEntryV1 {
  mode: "on_connect";
  width: number;
  height: number;
  hiDpi?: boolean | null;
  scalePercent?: number | null;
  updatedAtMs: number;
}

export interface SyncedSystemScaleEntryV1 {
  scalePercent: number;
  updatedAtMs: number;
}

export interface SyncedSessionPrefsBundleV1 {
  v: 1;
  preferredResolutionScope?: PreferredDisplayResolutionScope;
  preferredResolutionScopeUpdatedAtMs?: number;
  stageByHost: Record<string, SyncedHostDisplayPrefEntryV1>;
  resolutionByKey: Record<string, SyncedResolutionPolicyEntryV1>;
  deletedResolutionKeys?: Record<string, number>;
  scaleByKey: Record<string, SyncedSystemScaleEntryV1>;
  deletedScaleKeys?: Record<string, number>;
}

export type SessionPrefsSyncAuthMode = "totp" | "passphrase";

export interface SyncedSessionPrefsEnvelope {
  enabled: boolean;
  authMode: SessionPrefsSyncAuthMode;
  updatedAtMs: number;
  encryptedBundle?: string;
  bundle?: SyncedSessionPrefsBundleV1;
}

const MAX_SYNC_HOSTS = 64;
const MAX_SYNC_KEYS = 64;
const MAX_ENCRYPTED_BUNDLE_LEN = 22_000;

function mapScaleModeToViewMode(mode: StageScaleMode): "fit" | "original" | "stretch" {
  if (mode === "actual_1_1") return "original";
  if (mode === "stretch") return "stretch";
  return "fit";
}

function mapViewModeToScaleMode(
  viewMode: unknown,
  scaleMode: unknown
): StageScaleMode {
  if (
    scaleMode === "adaptive" ||
    scaleMode === "cover" ||
    scaleMode === "actual_1_1" ||
    scaleMode === "stretch" ||
    scaleMode === "custom"
  ) {
    return scaleMode;
  }
  if (viewMode === "original") return "actual_1_1";
  if (viewMode === "stretch") return "stretch";
  return "adaptive";
}

export function sanitizeSyncedSessionPrefsBundle(
  raw: unknown
): SyncedSessionPrefsBundleV1 | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const stageByHost: Record<string, SyncedHostDisplayPrefEntryV1> = {};
  if (r.stageByHost && typeof r.stageByHost === "object" && !Array.isArray(r.stageByHost)) {
    const entries = Object.entries(r.stageByHost as Record<string, unknown>)
      .map(([rawId, rawVal]): readonly [string, SyncedHostDisplayPrefEntryV1] | null => {
        const hid = rawId.trim().slice(0, 96);
        if (!hid || !rawVal || typeof rawVal !== "object") return null;
        const v = rawVal as Record<string, unknown>;
        const updatedAtMs =
          typeof v.updatedAtMs === "number" && Number.isFinite(v.updatedAtMs) && v.updatedAtMs >= 0
            ? Math.trunc(v.updatedAtMs)
            : 0;
        const fpsNum = v.fps === null || v.fps === undefined ? null : Number(v.fps);
        const fps =
          fpsNum !== null && Number.isFinite(fpsNum) && fpsNum > 0
            ? Math.min(240, Math.max(5, Math.round(fpsNum)))
            : null;
        const bitrateNum =
          v.customBitrateMbps === null || v.customBitrateMbps === undefined
            ? null
            : Number(v.customBitrateMbps);
        const customBitrateMbps =
          bitrateNum !== null && Number.isFinite(bitrateNum) && bitrateNum > 0
            ? Math.min(200, Math.max(0.2, Math.round(bitrateNum * 100) / 100))
            : null;
        const customScaleNum =
          typeof v.customPhysicalScale === "number" && Number.isFinite(v.customPhysicalScale)
            ? Math.min(8, Math.max(0.25, v.customPhysicalScale))
            : undefined;
        const scaleMode = mapViewModeToScaleMode(v.viewMode, v.scaleMode);
        const viewMode =
          v.viewMode === "original" || v.viewMode === "stretch" || v.viewMode === "fit"
            ? v.viewMode
            : mapScaleModeToViewMode(scaleMode);
        return [
          hid,
          {
            qualityPreset: normalizeStreamQualityPreset(v.qualityPreset),
            preferredCodec: normalizePreferredVideoCodec(v.preferredCodec),
            hybridGfxEnabled: Boolean(v.hybridGfxEnabled),
            fps,
            ...(customBitrateMbps !== null ? { customBitrateMbps } : {}),
            yuv444: Boolean(v.yuv444),
            dataSaver: Boolean(v.dataSaver),
            viewMode,
            scaleMode: normalizeStageScaleMode(scaleMode),
            ...(customScaleNum !== undefined ? { customPhysicalScale: customScaleNum } : {}),
            selectedTargetId: normalizeSelectedTargetId(v.selectedTargetId),
            updatedAtMs,
          } satisfies SyncedHostDisplayPrefEntryV1,
        ] as const;
      })
      .filter((item): item is readonly [string, SyncedHostDisplayPrefEntryV1] => item !== null)
      .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
      .slice(0, MAX_SYNC_HOSTS);
    for (const [k, v] of entries) {
      stageByHost[k] = v;
    }
  }

  const resolutionByKey: Record<string, SyncedResolutionPolicyEntryV1> = {};
  if (r.resolutionByKey && typeof r.resolutionByKey === "object" && !Array.isArray(r.resolutionByKey)) {
    const entries = Object.entries(r.resolutionByKey as Record<string, unknown>)
      .map(([rawKey, rawVal]): readonly [string, SyncedResolutionPolicyEntryV1] | null => {
        const key = rawKey.trim().slice(0, 192);
        if (!key || !rawVal || typeof rawVal !== "object") return null;
        const v = rawVal as Record<string, unknown>;
        const width = Math.round(Number(v.width));
        const height = Math.round(Number(v.height));
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
          return null;
        }
        const updatedAtMs =
          typeof v.updatedAtMs === "number" && Number.isFinite(v.updatedAtMs) && v.updatedAtMs >= 0
            ? Math.trunc(v.updatedAtMs)
            : 0;
        const scalePct =
          typeof v.scalePercent === "number" && Number.isFinite(v.scalePercent)
            ? Math.min(500, Math.max(100, Math.round(v.scalePercent)))
            : undefined;
        return [
          key,
          {
            mode: "on_connect" as const,
            width,
            height,
            ...(typeof v.hiDpi === "boolean" ? { hiDpi: v.hiDpi } : {}),
            ...(scalePct !== undefined ? { scalePercent: scalePct } : {}),
            updatedAtMs,
          } satisfies SyncedResolutionPolicyEntryV1,
        ] as const;
      })
      .filter((item): item is readonly [string, SyncedResolutionPolicyEntryV1] => item !== null)
      .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
      .slice(0, MAX_SYNC_KEYS);
    for (const [k, v] of entries) {
      resolutionByKey[k] = v;
    }
  }

  const deletedResolutionKeys: Record<string, number> = {};
  if (r.deletedResolutionKeys && typeof r.deletedResolutionKeys === "object") {
    const entries = Object.entries(r.deletedResolutionKeys as Record<string, unknown>)
      .filter(([, ts]) => typeof ts === "number" && Number.isFinite(ts) && ts > 0)
      .map(([k, ts]) => [k.trim().slice(0, 192), Math.trunc(ts as number)] as const)
      .filter(([k]) => Boolean(k))
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_SYNC_KEYS);
    for (const [k, ts] of entries) deletedResolutionKeys[k] = ts;
  }

  const scaleByKey: Record<string, SyncedSystemScaleEntryV1> = {};
  if (r.scaleByKey && typeof r.scaleByKey === "object" && !Array.isArray(r.scaleByKey)) {
    const entries = Object.entries(r.scaleByKey as Record<string, unknown>)
      .map(([rawKey, rawVal]) => {
        const key = rawKey.trim().slice(0, 192);
        if (!key || !rawVal || typeof rawVal !== "object") return null;
        const v = rawVal as Record<string, unknown>;
        const scalePercent = Math.round(Number(v.scalePercent));
        if (!Number.isFinite(scalePercent) || scalePercent < 100 || scalePercent > 500) {
          return null;
        }
        const updatedAtMs =
          typeof v.updatedAtMs === "number" && Number.isFinite(v.updatedAtMs) && v.updatedAtMs >= 0
            ? Math.trunc(v.updatedAtMs)
            : 0;
        return [key, { scalePercent, updatedAtMs } satisfies SyncedSystemScaleEntryV1] as const;
      })
      .filter((item): item is readonly [string, SyncedSystemScaleEntryV1] => item !== null)
      .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
      .slice(0, MAX_SYNC_KEYS);
    for (const [k, v] of entries) scaleByKey[k] = v;
  }

  const deletedScaleKeys: Record<string, number> = {};
  if (r.deletedScaleKeys && typeof r.deletedScaleKeys === "object") {
    const entries = Object.entries(r.deletedScaleKeys as Record<string, unknown>)
      .filter(([, ts]) => typeof ts === "number" && Number.isFinite(ts) && ts > 0)
      .map(([k, ts]) => [k.trim().slice(0, 192), Math.trunc(ts as number)] as const)
      .filter(([k]) => Boolean(k))
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_SYNC_KEYS);
    for (const [k, ts] of entries) deletedScaleKeys[k] = ts;
  }

  const preferredResolutionScope: PreferredDisplayResolutionScope | undefined =
    r.preferredResolutionScope === "on_connect" || r.preferredResolutionScope === "temporary"
      ? r.preferredResolutionScope
      : undefined;
  const preferredResolutionScopeUpdatedAtMs =
    typeof r.preferredResolutionScopeUpdatedAtMs === "number" &&
    Number.isFinite(r.preferredResolutionScopeUpdatedAtMs) &&
    r.preferredResolutionScopeUpdatedAtMs > 0
      ? Math.trunc(r.preferredResolutionScopeUpdatedAtMs)
      : undefined;

  return {
    v: 1,
    ...(preferredResolutionScope
      ? { preferredResolutionScope, preferredResolutionScopeUpdatedAtMs }
      : {}),
    stageByHost,
    resolutionByKey,
    ...(Object.keys(deletedResolutionKeys).length > 0 ? { deletedResolutionKeys } : {}),
    scaleByKey,
    ...(Object.keys(deletedScaleKeys).length > 0 ? { deletedScaleKeys } : {}),
  };
}

export function sanitizeSyncedSessionPrefsEnvelope(
  raw: unknown
): SyncedSessionPrefsEnvelope | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.enabled !== "boolean") return undefined;
  const authMode: SessionPrefsSyncAuthMode = rec.authMode === "totp" ? "totp" : "passphrase";
  const updatedAtMs =
    typeof rec.updatedAtMs === "number" && Number.isFinite(rec.updatedAtMs) && rec.updatedAtMs >= 0
      ? Math.trunc(rec.updatedAtMs)
      : 0;
  const encryptedBundle =
    typeof rec.encryptedBundle === "string" &&
    rec.encryptedBundle.length <= MAX_ENCRYPTED_BUNDLE_LEN &&
    isEncryptedSessionPrefsBundle(rec.encryptedBundle)
      ? rec.encryptedBundle.trim()
      : undefined;
  const bundle = rec.bundle ? sanitizeSyncedSessionPrefsBundle(rec.bundle) : undefined;
  return {
    enabled: rec.enabled,
    authMode,
    updatedAtMs,
    ...(encryptedBundle ? { encryptedBundle } : {}),
    ...(bundle ? { bundle } : {}),
  };
}

export function buildLocalSyncedSessionPrefsBundle(
  maxHosts = MAX_SYNC_HOSTS,
  maxKeys = MAX_SYNC_KEYS
): SyncedSessionPrefsBundleV1 {
  const stageStore = loadStageDisplayPreferencesStore();
  const stageByHost: Record<string, SyncedHostDisplayPrefEntryV1> = {};
  const hostEntries = Object.entries(stageStore.byHost)
    .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
    .slice(0, maxHosts);
  for (const [hid, entry] of hostEntries) {
    stageByHost[hid] = {
      qualityPreset: entry.qualityPreset,
      preferredCodec: entry.preferredCodec,
      hybridGfxEnabled: false,
      fps: entry.userStreamFps,
      ...(entry.customBitrateMbps !== null ? { customBitrateMbps: entry.customBitrateMbps } : {}),
      yuv444: entry.preferYuv444,
      dataSaver: entry.dataSaver,
      viewMode: mapScaleModeToViewMode(entry.scaleMode),
      scaleMode: entry.scaleMode,
      customPhysicalScale: entry.customPhysicalScale,
      ...(entry.selectedTargetId ? { selectedTargetId: entry.selectedTargetId } : {}),
      updatedAtMs: entry.updatedAtMs,
    };
  }

  const allRes = loadAllDisplayResolutionPolicies();
  const resolutionByKey: Record<string, SyncedResolutionPolicyEntryV1> = {};
  const resEntries = Object.entries(allRes)
    .filter(([, entry]) => entry.scope === "on_connect" && entry.width > 0 && entry.height > 0)
    .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
    .slice(0, maxKeys);
  for (const [key, entry] of resEntries) {
    resolutionByKey[key] = {
      mode: "on_connect",
      width: entry.width,
      height: entry.height,
      ...(typeof entry.hiDpi === "boolean" ? { hiDpi: entry.hiDpi } : {}),
      updatedAtMs: entry.updatedAtMs,
    };
  }

  const resTombstones = loadDisplayResolutionTombstones();
  const deletedResolutionKeys: Record<string, number> = {};
  for (const [k, ts] of Object.entries(resTombstones)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxKeys)) {
    deletedResolutionKeys[k] = ts;
  }

  const allScales = loadAllDisplaySystemScales();
  const scaleByKey: Record<string, SyncedSystemScaleEntryV1> = {};
  const scaleEntries = Object.entries(allScales)
    .filter(([, entry]) => entry.applyOnConnect)
    .sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs)
    .slice(0, maxKeys);
  for (const [key, entry] of scaleEntries) {
    scaleByKey[key] = {
      scalePercent: entry.scalePercent,
      updatedAtMs: entry.updatedAtMs,
    };
  }

  const scaleTombstones = loadDisplaySystemScaleTombstones();
  const deletedScaleKeys: Record<string, number> = {};
  for (const [k, ts] of Object.entries(scaleTombstones)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxKeys)) {
    deletedScaleKeys[k] = ts;
  }

  const scopeRec = loadPreferredDisplayResolutionScopeRecord();
  return {
    v: 1,
    preferredResolutionScope: scopeRec.scope,
    ...(scopeRec.updatedAtMs > 0
      ? { preferredResolutionScopeUpdatedAtMs: scopeRec.updatedAtMs }
      : {}),
    stageByHost,
    resolutionByKey,
    ...(Object.keys(deletedResolutionKeys).length > 0 ? { deletedResolutionKeys } : {}),
    scaleByKey,
    ...(Object.keys(deletedScaleKeys).length > 0 ? { deletedScaleKeys } : {}),
  };
}

export function applySyncedSessionPrefsBundleToLocal(
  bundle: SyncedSessionPrefsBundleV1
): boolean {
  const mappedStage: Record<string, Partial<StageHostDisplayPreferencesEntry>> = {};
  for (const [hid, entry] of Object.entries(bundle.stageByHost)) {
    mappedStage[hid] = {
      scaleMode: mapViewModeToScaleMode(entry.viewMode, entry.scaleMode),
      ...(entry.customPhysicalScale !== undefined
        ? { customPhysicalScale: entry.customPhysicalScale }
        : {}),
      qualityPreset: entry.qualityPreset,
      userStreamFps: entry.fps,
      ...(entry.customBitrateMbps !== undefined
        ? { customBitrateMbps: entry.customBitrateMbps }
        : {}),
      preferYuv444: entry.yuv444,
      dataSaver: entry.dataSaver,
      preferredCodec: entry.preferredCodec,
      selectedTargetId: normalizeSelectedTargetId(entry.selectedTargetId),
      updatedAtMs: entry.updatedAtMs,
    };
  }
  const c1 = mergeStageDisplayPreferencesFromCloud(mappedStage);
  const c2 = mergeDisplayResolutionPoliciesFromCloud(
    bundle.resolutionByKey,
    bundle.deletedResolutionKeys,
    bundle.preferredResolutionScope,
    bundle.preferredResolutionScopeUpdatedAtMs
  );
  const c3 = mergeDisplaySystemScalePoliciesFromCloud(
    bundle.scaleByKey,
    bundle.deletedScaleKeys
  );
  return c1 || c2 || c3;
}

export async function buildSyncedSessionPrefsEnvelope(opts: {
  enabled: boolean;
  authMode: SessionPrefsSyncAuthMode;
  passphrase?: string | null;
  wipeCloudCopy?: boolean;
  maxHosts?: number;
  maxKeys?: number;
}): Promise<SyncedSessionPrefsEnvelope> {
  const nowMs = Date.now();
  if (!opts.enabled) {
    return {
      enabled: false,
      authMode: opts.authMode,
      updatedAtMs: nowMs,
    };
  }
  const bundle = buildLocalSyncedSessionPrefsBundle(
    opts.maxHosts ?? MAX_SYNC_HOSTS,
    opts.maxKeys ?? MAX_SYNC_KEYS
  );
  if (opts.authMode === "totp") {
    return {
      enabled: true,
      authMode: "totp",
      updatedAtMs: nowMs,
      bundle,
    };
  }
  const cleanPass = (opts.passphrase ?? "").trim();
  const encryptedBundle = await encodeSessionPrefsEncryptedBundle(
    JSON.stringify(bundle),
    cleanPass
  );
  return {
    enabled: true,
    authMode: "passphrase",
    updatedAtMs: nowMs,
    encryptedBundle,
  };
}

export async function decryptSyncedSessionPrefsEnvelope(
  envelope: SyncedSessionPrefsEnvelope,
  passphrase: string
): Promise<SyncedSessionPrefsBundleV1> {
  if (!envelope.encryptedBundle) {
    throw new Error("SESSION_PREFS_DECRYPT_FAILED");
  }
  const plainJson = await decodeSessionPrefsEncryptedBundle(
    envelope.encryptedBundle,
    passphrase
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(plainJson);
  } catch {
    throw new Error("SESSION_PREFS_DECRYPT_FAILED");
  }
  const sanitized = sanitizeSyncedSessionPrefsBundle(parsed);
  if (!sanitized) {
    throw new Error("SESSION_PREFS_DECRYPT_FAILED");
  }
  return sanitized;
}

export function pruneSessionPrefsEnvelopeToFit<T extends { sessionPrefs?: SyncedSessionPrefsEnvelope }>(
  payload: T,
  maxBytes: number,
  measureBytes: (s: string) => number
): string {
  let serialized = JSON.stringify(payload);
  const env = payload.sessionPrefs;
  if (!env || !env.bundle || measureBytes(serialized) <= maxBytes) {
    return serialized;
  }
  const b = env.bundle;
  const trimOldest = (obj: Record<string, { updatedAtMs: number }>): boolean => {
    const keys = Object.keys(obj);
    if (keys.length === 0) return false;
    keys.sort((a, c) => (obj[a]?.updatedAtMs ?? 0) - (obj[c]?.updatedAtMs ?? 0));
    delete obj[keys[0]];
    return true;
  };
  const trimOldestTs = (obj: Record<string, number> | undefined): boolean => {
    if (!obj) return false;
    const keys = Object.keys(obj);
    if (keys.length === 0) return false;
    keys.sort((a, c) => (obj[a] ?? 0) - (obj[c] ?? 0));
    delete obj[keys[0]];
    return true;
  };
  while (measureBytes(serialized) > maxBytes) {
    const removed =
      trimOldestTs(b.deletedResolutionKeys) ||
      trimOldestTs(b.deletedScaleKeys) ||
      trimOldest(b.scaleByKey) ||
      trimOldest(b.resolutionByKey) ||
      trimOldest(b.stageByHost);
    if (!removed) break;
    serialized = JSON.stringify(payload);
  }
  return serialized;
}

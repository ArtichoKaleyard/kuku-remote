import { useEffect, useSyncExternalStore } from "react";
import type {
  AppUpdateProgressEvent,
  AppUpdateStateView,
  PersistedOtaFailure,
} from "../types/remote.ts";

export interface AppUpdateProgressStoreState {
  inFlight: boolean;
  runId: number;
  seq: number;
  progress: AppUpdateProgressEvent | null;
  lastFailure: PersistedOtaFailure | null;
  hydrated: boolean;
}

export function createInitialAppUpdateProgressState(): AppUpdateProgressStoreState {
  return {
    inFlight: false,
    runId: 0,
    seq: 0,
    progress: null,
    lastFailure: null,
    hydrated: false,
  };
}

export function normalizeAppUpdateVersionTag(v: string | undefined | null): string {
  return (v ?? "").trim().replace(/^v/i, "");
}

export function doesProgressMatchTargetVersion(
  eventVersion: string | undefined | null,
  targetVersion: string | undefined | null
): boolean {
  const targetNorm = normalizeAppUpdateVersionTag(targetVersion);
  const eventNorm = normalizeAppUpdateVersionTag(eventVersion);
  if (!targetNorm || !eventNorm) return true;
  return targetNorm === eventNorm;
}

function getStageOrder(stage: string | undefined | null): number {
  switch ((stage ?? "").trim().toLowerCase()) {
    case "downloading":
      return 1;
    case "verifying":
      return 2;
    case "applying":
    case "installing":
      return 3;
    case "done":
    case "completed":
      return 4;
    case "error":
      return 5;
    default:
      return 0;
  }
}

function isErrorStage(stage: string | undefined | null): boolean {
  return (stage ?? "").trim().toLowerCase() === "error";
}

function isTerminalStage(stage: string | undefined | null): boolean {
  const s = (stage ?? "").trim().toLowerCase();
  return s === "done" || s === "completed" || s === "error";
}

function parseRunId(runId: number | undefined | null): number {
  return typeof runId === "number" && Number.isFinite(runId) && runId > 0
    ? Math.trunc(runId)
    : 0;
}

function parseSeq(seq: number | undefined | null): number {
  return typeof seq === "number" && Number.isFinite(seq) && seq > 0
    ? Math.trunc(seq)
    : 0;
}

function areSameProgress(
  a: AppUpdateProgressEvent | null,
  b: AppUpdateProgressEvent | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.stage === b.stage &&
    a.version === b.version &&
    a.downloaded_bytes === b.downloaded_bytes &&
    a.total_bytes === b.total_bytes &&
    a.percent === b.percent &&
    a.speed_bps === b.speed_bps &&
    (a.detail ?? null) === (b.detail ?? null) &&
    (a.run_id ?? 0) === (b.run_id ?? 0) &&
    (a.seq ?? 0) === (b.seq ?? 0)
  );
}

function areSameFailure(
  a: PersistedOtaFailure | null,
  b: PersistedOtaFailure | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.version !== b.version ||
    a.stage !== b.stage ||
    a.error !== b.error ||
    a.platform_slot !== b.platform_slot ||
    a.timestamp_ms !== b.timestamp_ms ||
    a.mirror_errors.length !== b.mirror_errors.length
  ) {
    return false;
  }
  for (let i = 0; i < a.mirror_errors.length; i++) {
    if (a.mirror_errors[i] !== b.mirror_errors[i]) return false;
  }
  return true;
}

/**
 * Pure monotonic reducer for live `app-update-progress` events.
 * Keyed by `(run_id, seq)` when provided and falls back to monotonic stage/bytes
 * guards for legacy events without `run_id` / `seq`.
 */
export function reduceAppUpdateProgressEvent(
  state: AppUpdateProgressStoreState,
  event: AppUpdateProgressEvent
): AppUpdateProgressStoreState {
  const evRunId = parseRunId(event.run_id);
  const evSeq = parseSeq(event.seq);

  // Ignore events from older runs or untagged legacy events once structured runs exist.
  if (state.runId > 0 && (evRunId === 0 || evRunId < state.runId)) {
    return state;
  }

  // Higher run_id starts a fresh monotonic baseline and clears any prior failure unless this event is an error.
  if (evRunId > state.runId) {
    const nextInFlight = !isTerminalStage(event.stage);
    const nextLastFailure = isErrorStage(event.stage) ? state.lastFailure : null;
    return {
      ...state,
      inFlight: nextInFlight,
      runId: evRunId,
      seq: evSeq,
      progress: event,
      lastFailure: nextLastFailure,
    };
  }

  // Same run_id (including 0 for legacy hosts).
  if (evSeq > 0 && state.seq > 0 && evSeq < state.seq) {
    return state;
  }

  const prev = state.progress;
  if (prev) {
    const prevVersion = normalizeAppUpdateVersionTag(prev.version);
    const evVersion = normalizeAppUpdateVersionTag(event.version);
    const isNewLegacyVersionRun =
      evRunId === 0 &&
      isTerminalStage(prev.stage) &&
      !isTerminalStage(event.stage) &&
      Boolean(prevVersion && evVersion && prevVersion !== evVersion);

    if (!isNewLegacyVersionRun) {
      if (isTerminalStage(prev.stage)) {
        if (!isErrorStage(prev.stage)) {
          // Already done/completed in this run: ignore any further updates.
          return state;
        }
        // Already in error stage: ignore non-error regressions in the same run.
        if (!isErrorStage(event.stage)) {
          return state;
        }
        if (areSameProgress(prev, event) && evSeq <= state.seq) {
          return state;
        }
        return {
          ...state,
          inFlight: false,
          seq: Math.max(state.seq, evSeq),
          progress: event,
        };
      }

      if (isErrorStage(event.stage)) {
        return {
          ...state,
          inFlight: false,
          seq: Math.max(state.seq, evSeq),
          progress: event,
        };
      }

      const prevOrder = getStageOrder(prev.stage);
      const nextOrder = getStageOrder(event.stage);

      if (nextOrder < prevOrder) {
        return state;
      }

      if (nextOrder === prevOrder) {
        if (
          event.downloaded_bytes < prev.downloaded_bytes ||
          event.percent < prev.percent
        ) {
          return state;
        }
        if (areSameProgress(prev, event) && evSeq <= state.seq) {
          return state;
        }
      }
    }
  }

  const nextInFlight = !isTerminalStage(event.stage);
  const nextLastFailure = isErrorStage(event.stage) ? state.lastFailure : null;
  return {
    ...state,
    inFlight: nextInFlight,
    seq: Math.max(state.seq, evSeq),
    progress: event,
    lastFailure: nextLastFailure,
  };
}

/**
 * Pure reducer merging a backend `get_app_update_state` snapshot without regressing
 * ahead-of-snapshot live events already received in memory.
 */
export function reduceAppUpdateHydratedState(
  state: AppUpdateProgressStoreState,
  view: AppUpdateStateView | null | undefined
): AppUpdateProgressStoreState {
  if (!view) {
    return state.hydrated ? state : { ...state, hydrated: true };
  }

  const viewRunId = parseRunId(view.run_id);

  if (state.runId > 0 && viewRunId < state.runId) {
    return state.hydrated ? state : { ...state, hydrated: true };
  }

  if (viewRunId > state.runId) {
    const nextProgress = view.latest_progress ?? null;
    const nextSeq = parseSeq(nextProgress?.seq);
    const nextInFlight =
      Boolean(view.in_flight) &&
      !(nextProgress && isTerminalStage(nextProgress.stage));
    const nextFailure = view.last_failure ?? null;
    return {
      inFlight: nextInFlight,
      runId: viewRunId,
      seq: nextSeq,
      progress: nextProgress,
      lastFailure: nextFailure,
      hydrated: true,
    };
  }

  // viewRunId === state.runId
  let nextState = state;
  if (view.latest_progress) {
    nextState = reduceAppUpdateProgressEvent(nextState, view.latest_progress);
  }

  const terminalLocal = Boolean(
    nextState.progress && isTerminalStage(nextState.progress.stage)
  );
  const nextInFlight = terminalLocal ? false : Boolean(view.in_flight);
  const nextFailure =
    view.last_failure !== undefined
      ? view.last_failure ?? null
      : nextState.lastFailure;

  if (
    nextState.hydrated &&
    nextState.inFlight === nextInFlight &&
    areSameFailure(nextState.lastFailure, nextFailure) &&
    areSameProgress(nextState.progress, state.progress)
  ) {
    return state;
  }

  return {
    ...nextState,
    inFlight: nextInFlight,
    lastFailure: nextFailure,
    hydrated: true,
  };
}

export function reduceBeginAppUpdateRun(
  state: AppUpdateProgressStoreState
): AppUpdateProgressStoreState {
  return {
    ...state,
    inFlight: true,
    seq: state.runId === 0 ? 0 : state.seq,
    progress: null,
    lastFailure: null,
  };
}

export function reduceFinishAppUpdateRun(
  state: AppUpdateProgressStoreState
): AppUpdateProgressStoreState {
  if (!state.inFlight) return state;
  return {
    ...state,
    inFlight: false,
  };
}

export function reduceFailAppUpdateRun(
  state: AppUpdateProgressStoreState,
  version: string,
  errorMessage: string
): AppUpdateProgressStoreState {
  const alreadyError = Boolean(
    state.progress && isErrorStage(state.progress.stage)
  );
  if (alreadyError && !state.inFlight) {
    return state;
  }
  const nextProgress: AppUpdateProgressEvent = alreadyError && state.progress
    ? state.progress
    : {
        stage: "error",
        version,
        downloaded_bytes: state.progress?.downloaded_bytes ?? 0,
        total_bytes: state.progress?.total_bytes ?? 0,
        percent: state.progress?.percent ?? 0,
        speed_bps: 0,
        detail: errorMessage,
        run_id: state.runId > 0 ? state.runId : undefined,
        seq: state.seq > 0 ? state.seq + 1 : undefined,
      };
  return {
    ...state,
    inFlight: false,
    progress: nextProgress,
  };
}

// ---------------------------------------------------------------------------
// Module-level singleton store & React subscription helper
// ---------------------------------------------------------------------------

let storeState: AppUpdateProgressStoreState = createInitialAppUpdateProgressState();
const listeners = new Set<() => void>();
let listenerInitPromise: Promise<void> | null = null;
let unlistenHostProgress: (() => void) | null = null;
let inflightHydrationPromise: Promise<AppUpdateStateView | null> | null = null;

function setStoreState(next: AppUpdateProgressStoreState): void {
  if (next === storeState) return;
  storeState = next;
  for (const listener of listeners) {
    listener();
  }
}

export function getAppUpdateProgressSnapshot(): AppUpdateProgressStoreState {
  return storeState;
}

export function subscribeAppUpdateProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dispatchAppUpdateProgressEvent(
  event: AppUpdateProgressEvent
): void {
  setStoreState(reduceAppUpdateProgressEvent(storeState, event));
}

export function beginAppUpdateRun(): void {
  setStoreState(reduceBeginAppUpdateRun(storeState));
}

export function finishAppUpdateRun(): void {
  setStoreState(reduceFinishAppUpdateRun(storeState));
}

export function failAppUpdateRun(version: string, errorMessage: string): void {
  setStoreState(reduceFailAppUpdateRun(storeState, version, errorMessage));
}

export async function hydrateAppUpdateProgressStore(
  fetcher?: () => Promise<AppUpdateStateView | null>
): Promise<AppUpdateStateView | null> {
  if (inflightHydrationPromise) {
    return inflightHydrationPromise;
  }
  const run = (async (): Promise<AppUpdateStateView | null> => {
    try {
      const load =
        fetcher ??
        (async () => {
          const { getAppUpdateState } = await import("../api/remote");
          return getAppUpdateState();
        });
      const view = await load();
      setStoreState(reduceAppUpdateHydratedState(storeState, view));
      return view;
    } catch {
      setStoreState(reduceAppUpdateHydratedState(storeState, null));
      return null;
    } finally {
      inflightHydrationPromise = null;
    }
  })();
  inflightHydrationPromise = run;
  return run;
}

export function ensureAppUpdateProgressListener(): void {
  if (listenerInitPromise || unlistenHostProgress) return;
  listenerInitPromise = (async () => {
    try {
      const { listenHostEvent } = await import("../api/remote");
      unlistenHostProgress = await listenHostEvent<AppUpdateProgressEvent>(
        "app-update-progress",
        (ev) => {
          if (!ev?.payload) return;
          dispatchAppUpdateProgressEvent(ev.payload);
        }
      );
    } catch {
      listenerInitPromise = null;
    }
  })();
}

export function resetAppUpdateProgressStoreForTest(): void {
  unlistenHostProgress?.();
  unlistenHostProgress = null;
  listenerInitPromise = null;
  inflightHydrationPromise = null;
  storeState = createInitialAppUpdateProgressState();
  listeners.clear();
}

export function useAppUpdateProgressStore(targetVersion?: string | null): {
  inFlight: boolean;
  progress: AppUpdateProgressEvent | null;
  lastFailure: PersistedOtaFailure | null;
  hydrated: boolean;
} {
  const snapshot = useSyncExternalStore(
    subscribeAppUpdateProgress,
    getAppUpdateProgressSnapshot,
    getAppUpdateProgressSnapshot
  );

  useEffect(() => {
    ensureAppUpdateProgressListener();
    void hydrateAppUpdateProgressStore();
  }, []);

  const progressMatches =
    snapshot.progress != null &&
    doesProgressMatchTargetVersion(snapshot.progress.version, targetVersion);
  const failureMatches =
    snapshot.lastFailure != null &&
    doesProgressMatchTargetVersion(snapshot.lastFailure.version, targetVersion);

  return {
    inFlight: snapshot.inFlight,
    progress: progressMatches ? snapshot.progress : null,
    lastFailure: failureMatches ? snapshot.lastFailure : null,
    hydrated: snapshot.hydrated,
  };
}

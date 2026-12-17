interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
  beforeEach(fn: () => void | Promise<void>): void;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it, beforeEach }: NodeTestApi = (await import(
  NODE_TEST_SPEC
)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import type {
  AppUpdateProgressEvent,
  AppUpdateStateView,
  PersistedOtaFailure,
} from "../types/remote.ts";
import {
  beginAppUpdateRun,
  createInitialAppUpdateProgressState,
  dispatchAppUpdateProgressEvent,
  doesProgressMatchTargetVersion,
  failAppUpdateRun,
  finishAppUpdateRun,
  getAppUpdateProgressSnapshot,
  hydrateAppUpdateProgressStore,
  reduceAppUpdateHydratedState,
  reduceAppUpdateProgressEvent,
  reduceBeginAppUpdateRun,
  reduceFailAppUpdateRun,
  reduceFinishAppUpdateRun,
  resetAppUpdateProgressStoreForTest,
  subscribeAppUpdateProgress,
  type AppUpdateProgressStoreState,
} from "./appUpdateProgressStore.ts";

function makeProgress(
  overrides: Partial<AppUpdateProgressEvent> = {}
): AppUpdateProgressEvent {
  return {
    stage: "downloading",
    version: "0.1.9.010",
    downloaded_bytes: 1_000_000,
    total_bytes: 10_000_000,
    percent: 10,
    speed_bps: 500_000,
    detail: null,
    ...overrides,
  };
}

function makeFailure(
  overrides: Partial<PersistedOtaFailure> = {}
): PersistedOtaFailure {
  return {
    version: "0.1.9.010",
    stage: "downloading",
    error: "all mirrors failed",
    mirror_errors: ["cdn1: timeout", "github: HTTP 502"],
    platform_slot: "macos-aarch64",
    timestamp_ms: 1_700_000_000_000,
    ...overrides,
  };
}

describe("appUpdateProgressStore", () => {
  beforeEach(() => {
    resetAppUpdateProgressStoreForTest();
  });

  it("matches target versions ignoring leading v prefix and allowing empty wildcards", () => {
    assert.equal(doesProgressMatchTargetVersion("0.1.9.010", "v0.1.9.010"), true);
    assert.equal(doesProgressMatchTargetVersion("v0.1.9.010", "0.1.9.010"), true);
    assert.equal(doesProgressMatchTargetVersion("0.1.9.010", null), true);
    assert.equal(doesProgressMatchTargetVersion("", "0.1.9.010"), true);
    assert.equal(doesProgressMatchTargetVersion("0.1.9.009", "0.1.9.010"), false);
  });

  it("enforces monotonic (run_id, seq) and ignores regressive bytes/percent within same run", () => {
    let state = createInitialAppUpdateProgressState();

    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 2, seq: 1, downloaded_bytes: 2_000_000, percent: 20 })
    );
    assert.equal(state.inFlight, true);
    assert.equal(state.runId, 2);
    assert.equal(state.seq, 1);
    assert.equal(state.progress?.percent, 20);

    // Regressive downloaded_bytes even with higher seq in same run_id is ignored
    const afterRegressBytes = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 2, seq: 2, downloaded_bytes: 1_500_000, percent: 25 })
    );
    assert.equal(afterRegressBytes, state);

    // Regressive percent in same run_id is ignored
    const afterRegressPct = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 2, seq: 2, downloaded_bytes: 2_500_000, percent: 15 })
    );
    assert.equal(afterRegressPct, state);

    // Advance cleanly
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 2, seq: 3, downloaded_bytes: 5_000_000, percent: 50 })
    );
    assert.equal(state.seq, 3);
    assert.equal(state.progress?.percent, 50);

    // Out-of-order lower seq in same run_id is ignored
    const afterLowerSeq = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 2, seq: 2, downloaded_bytes: 6_000_000, percent: 60 })
    );
    assert.equal(afterLowerSeq, state);

    // Stale lower run_id is ignored
    const afterLowerRun = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 1, seq: 99, downloaded_bytes: 9_000_000, percent: 90 })
    );
    assert.equal(afterLowerRun, state);
  });

  it("preserves forward stage transitions and terminal states, and accepts higher run_id", () => {
    let state: AppUpdateProgressStoreState = {
      ...createInitialAppUpdateProgressState(),
      lastFailure: makeFailure(),
    };

    // Higher run_id resets baseline and clears old failure
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 3, seq: 1, downloaded_bytes: 3_000_000, percent: 30 })
    );
    assert.equal(state.runId, 3);
    assert.equal(state.lastFailure, null);
    assert.equal(state.inFlight, true);

    // Transition to verifying (even if downloaded_bytes is 0)
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({
        run_id: 3,
        seq: 2,
        stage: "verifying",
        downloaded_bytes: 0,
        percent: 100,
      })
    );
    assert.equal(state.progress?.stage, "verifying");
    assert.equal(state.inFlight, true);

    // Regressive stage back to downloading is ignored
    const regressedStage = reduceAppUpdateProgressEvent(
      state,
      makeProgress({
        run_id: 3,
        seq: 3,
        stage: "downloading",
        downloaded_bytes: 9_000_000,
        percent: 90,
      })
    );
    assert.equal(regressedStage, state);

    // Installing/applying and completed/done transitions are accepted
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({
        run_id: 3,
        seq: 4,
        stage: "installing" as AppUpdateProgressEvent["stage"],
        downloaded_bytes: 0,
        percent: 100,
      })
    );
    assert.equal(state.progress?.stage, "installing");
    assert.equal(state.inFlight, true);

    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({
        run_id: 3,
        seq: 5,
        stage: "completed" as AppUpdateProgressEvent["stage"],
        downloaded_bytes: 0,
        percent: 100,
      })
    );
    assert.equal(state.progress?.stage, "completed");
    assert.equal(state.inFlight, false);

    // Post-completion downloading event in same run_id is ignored
    const afterDone = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 3, seq: 6, downloaded_bytes: 10_000_000, percent: 100 })
    );
    assert.equal(afterDone, state);

    // Error stage transition in a new run sets inFlight=false
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 4, seq: 1, downloaded_bytes: 1_000_000, percent: 10 })
    );
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({
        run_id: 4,
        seq: 2,
        stage: "error",
        downloaded_bytes: 1_000_000,
        percent: 10,
        detail: "checksum mismatch",
      })
    );
    assert.equal(state.progress?.stage, "error");
    assert.equal(state.inFlight, false);

    // Regressive downloading event after error in same run_id is ignored
    const afterErr = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 4, seq: 3, downloaded_bytes: 5_000_000, percent: 50 })
    );
    assert.equal(afterErr, state);
  });

  it("handles legacy events without run_id or seq monotonically and supports retry reset", () => {
    let state = createInitialAppUpdateProgressState();

    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ downloaded_bytes: 4_000_000, percent: 40 })
    );
    assert.equal(state.runId, 0);
    assert.equal(state.inFlight, true);

    // Regressive legacy event ignored
    assert.equal(
      reduceAppUpdateProgressEvent(
        state,
        makeProgress({ downloaded_bytes: 2_000_000, percent: 20 })
      ),
      state
    );

    // Legacy error transition
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ stage: "error", detail: "network reset" })
    );
    assert.equal(state.inFlight, false);
    assert.equal(state.progress?.stage, "error");

    // User clicks retry -> begin resets progress and allows fresh legacy run
    state = reduceBeginAppUpdateRun(state);
    assert.equal(state.inFlight, true);
    assert.equal(state.progress, null);
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ downloaded_bytes: 500_000, percent: 5 })
    );
    assert.equal(state.progress?.percent, 5);

    // Upgrading mid-flight to structured run_id works cleanly
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 1, seq: 1, downloaded_bytes: 1_000_000, percent: 10 })
    );
    assert.equal(state.runId, 1);
    assert.equal(state.progress?.percent, 10);
  });

  it("hydrates active download and last_failure from backend without regressing newer live state", () => {
    const failure = makeFailure();
    const hydratedInFlight: AppUpdateStateView = {
      in_flight: true,
      run_id: 5,
      latest_progress: makeProgress({
        run_id: 5,
        seq: 4,
        downloaded_bytes: 4_500_000,
        percent: 45,
      }),
      last_failure: null,
    };

    let state = reduceAppUpdateHydratedState(
      createInitialAppUpdateProgressState(),
      hydratedInFlight
    );
    assert.equal(state.hydrated, true);
    assert.equal(state.inFlight, true);
    assert.equal(state.runId, 5);
    assert.equal(state.progress?.percent, 45);
    assert.equal(state.lastFailure, null);

    // Live event advances ahead of snapshot (seq 7)
    state = reduceAppUpdateProgressEvent(
      state,
      makeProgress({ run_id: 5, seq: 7, downloaded_bytes: 7_500_000, percent: 75 })
    );

    // Stale snapshot (run_id 4 or run_id 5 seq 4) must not regress live state
    state = reduceAppUpdateHydratedState(state, {
      in_flight: true,
      run_id: 4,
      latest_progress: makeProgress({ run_id: 4, seq: 9, percent: 99 }),
      last_failure: failure,
    });
    assert.equal(state.runId, 5);
    assert.equal(state.progress?.percent, 75);
    assert.equal(state.lastFailure, null);

    state = reduceAppUpdateHydratedState(state, hydratedInFlight);
    assert.equal(state.progress?.percent, 75);

    // Persisted failure on finished run is surfaced
    state = reduceAppUpdateHydratedState(state, {
      in_flight: false,
      run_id: 5,
      latest_progress: makeProgress({
        run_id: 5,
        seq: 8,
        stage: "error",
        downloaded_bytes: 7_500_000,
        percent: 75,
        detail: failure.error,
      }),
      last_failure: failure,
    });
    assert.equal(state.inFlight, false);
    assert.deepEqual(state.lastFailure, failure);

    // Null snapshot (legacy host) marks hydrated without clearing existing state
    const afterNull = reduceAppUpdateHydratedState(
      createInitialAppUpdateProgressState(),
      null
    );
    assert.equal(afterNull.hydrated, true);
    assert.equal(afterNull.progress, null);
  });

  it("handles reduceFinishAppUpdateRun and reduceFailAppUpdateRun helpers", () => {
    let state = reduceBeginAppUpdateRun(createInitialAppUpdateProgressState());
    assert.equal(state.inFlight, true);

    state = reduceFailAppUpdateRun(state, "0.1.9.010", "IPC rejected");
    assert.equal(state.inFlight, false);
    assert.equal(state.progress?.stage, "error");
    assert.equal(state.progress?.detail, "IPC rejected");

    state = reduceBeginAppUpdateRun(state);
    state = reduceFinishAppUpdateRun(state);
    assert.equal(state.inFlight, false);
  });

  it("notifies singleton subscribers across simulated unmount/remount and hydration", async () => {
    let notifications = 0;
    const unsub = subscribeAppUpdateProgress(() => {
      notifications += 1;
    });

    beginAppUpdateRun();
    dispatchAppUpdateProgressEvent(
      makeProgress({ run_id: 10, seq: 1, downloaded_bytes: 3_000_000, percent: 30 })
    );
    // Unmount simulated: subscriber unsubscribes while background download continues
    unsub();

    dispatchAppUpdateProgressEvent(
      makeProgress({ run_id: 10, seq: 2, downloaded_bytes: 6_000_000, percent: 60 })
    );

    const failure = makeFailure();
    const view = await hydrateAppUpdateProgressStore(async () => ({
      in_flight: false,
      run_id: 11,
      latest_progress: makeProgress({
        run_id: 11,
        seq: 3,
        stage: "error",
        detail: failure.error,
      }),
      last_failure: failure,
    }));

    assert.ok(view);
    const snap = getAppUpdateProgressSnapshot();
    assert.equal(snap.runId, 11);
    assert.equal(snap.inFlight, false);
    assert.deepEqual(snap.lastFailure, failure);
    assert.equal(notifications, 2);

    finishAppUpdateRun();
    failAppUpdateRun("0.1.9.010", "ignored duplicate");
    assert.equal(getAppUpdateProgressSnapshot().progress?.detail, failure.error);
  });
});

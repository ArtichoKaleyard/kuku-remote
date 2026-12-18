import { useSyncExternalStore } from "react";
import type { FileTransferJob, RemoteInstallOutcome } from "../types/remote.ts";

export interface RemoteFileTransferProgressPayload {
  transfer_id?: string;
  transferId?: string;
  host_id?: string;
  hostId?: string;
  direction?: string;
  phase?: string;
  transferred_bytes?: number;
  transferredBytes?: number;
  total_bytes?: number;
  totalBytes?: number;
  active?: boolean;
}

export type FileTransferTaskSpec =
  | {
      kind: "create_remote_dir";
      hostId: string;
      targetId: string;
      remoteDir: string;
      batchDestDir: string;
    }
  | {
      kind: "upload_local";
      hostId: string;
      targetId: string;
      localPath: string;
      fileName: string;
      sizeBytes: number;
      destDir: string;
      batchDestDir: string;
    }
  | {
      kind: "upload_web_file";
      hostId: string;
      targetId: string;
      file: File;
      fileName: string;
      sizeBytes: number;
      destDir: string | null;
      batchDestDir: string | null;
    }
  | {
      kind: "download_file";
      hostId: string;
      targetId: string;
      remotePath: string;
      fileName: string;
      sizeBytes: number;
      localDest: string;
    }
  | {
      kind: "download_dir";
      hostId: string;
      targetId: string;
      remotePath: string;
      fileName: string;
      sizeBytes: number;
      localDest: string;
    };

export interface FileTransferRunnerHooks {
  createRemoteDir: (hostId: string, targetId: string, remoteDir: string) => Promise<void>;
  pushLocalFile: (
    hostId: string,
    targetId: string,
    localPath: string,
    destDir: string | null,
    transferId: string
  ) => Promise<RemoteInstallOutcome>;
  pullRemoteFile: (
    hostId: string,
    targetId: string,
    remotePath: string,
    localDest: string,
    transferId: string
  ) => Promise<RemoteInstallOutcome>;
  pullRemoteDir: (
    targetId: string,
    remotePaths: string[],
    localDest: string,
    hostId: string,
    transferId: string
  ) => Promise<{ stagedPaths: string[]; totalBytes: number; seq: number }>;
  stageLocalFile?: (file: File) => Promise<string>;
  waitForHostReconnect?: (hostId: string) => Promise<boolean>;
  onBatchFinished?: (info: {
    side: "local" | "remote";
    hostId: string;
    targetId: string;
    destDir: string | null;
  }) => void;
  onToast?: (message: string) => void;
  formatUploadDoneToast?: (detail: string) => string;
  formatDownloadDoneToast?: (detail: string) => string;
  localizeError?: (err: unknown) => string;
}

interface InternalQueuedTask {
  spec: FileTransferTaskSpec;
  jobId: string | null;
  transferId: string | null;
  batchId: number;
}

interface BatchCompletionTracker {
  side: "local" | "remote";
  hostId: string;
  targetId: string;
  destDir: string | null;
  remaining: number;
}

const MAX_RETAINED_FINISHED_JOBS = 200;
const MAX_TRANSIENT_RETRIES = 2;

let jobsSnapshot: FileTransferJob[] = [];
const jobListeners = new Set<() => void>();

let rememberedLocalPath: string | null = null;
let rememberedLocalHistory: string[] = [];
const rememberedRemotePathByTarget = new Map<string, string>();
const rememberedRemoteHistoryByTarget = new Map<string, string[]>();

const pendingQueue: InternalQueuedTask[] = [];
const activeBatches = new Map<number, BatchCompletionTracker>();
let nextBatchSeq = 1;
let workerRunning = false;
let latestHooks: FileTransferRunnerHooks | null = null;

type UnlistenFn = () => void;
type ProgressListenFn = (
  event: string,
  handler: (ev: { payload: RemoteFileTransferProgressPayload }) => void
) => Promise<UnlistenFn>;

let progressListenerSetupStarted = false;
let progressUnlistenFn: UnlistenFn | null = null;

function notifyJobListeners(): void {
  for (const fn of jobListeners) {
    fn();
  }
}

function updateJobs(updater: (prev: FileTransferJob[]) => FileTransferJob[]): void {
  const next = updater(jobsSnapshot);
  if (next === jobsSnapshot) return;
  jobsSnapshot = trimFinishedJobs(next);
  notifyJobListeners();
}

function trimFinishedJobs(list: FileTransferJob[]): FileTransferJob[] {
  let finishedCount = 0;
  for (const j of list) {
    if (j.status === "done" || j.status === "error") {
      finishedCount += 1;
    }
  }
  if (finishedCount <= MAX_RETAINED_FINISHED_JOBS) {
    return list;
  }
  let keepFinished = MAX_RETAINED_FINISHED_JOBS;
  return list.filter((j) => {
    if (j.status !== "done" && j.status !== "error") return true;
    if (keepFinished > 0) {
      keepFinished -= 1;
      return true;
    }
    return false;
  });
}

function makeTransferId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Returns `true` when an error indicates a dropped/stale transport connection that may recover
 * after KRP reconnects.
 */
export function isTransientTransferConnectionError(err: unknown): boolean {
  const msg = String(err ?? "").toLowerCase();
  return (
    msg.includes("closed") ||
    msg.includes("disconnected") ||
    msg.includes("not connected") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("broken pipe") ||
    msg.includes("connection reset") ||
    msg.includes("connection aborted") ||
    msg.includes("unknown_upload") ||
    msg.includes("upload session not found") ||
    msg.includes("early eof") ||
    msg.includes("remote peer disconnected")
  );
}

/**
 * Applies an incoming `"remote-file-transfer-progress"` payload to the matching queued/running
 * file transfer job, updating transferred bytes, percentage, phase, and live speed.
 */
export function applyFileTransferProgressPayload(
  payload: RemoteFileTransferProgressPayload | null | undefined
): void {
  if (!payload) return;
  const tid = (payload.transfer_id ?? payload.transferId ?? "").trim();
  if (!tid) return;

  const doneRaw = Math.max(
    0,
    Number(payload.transferred_bytes ?? payload.transferredBytes ?? 0) || 0
  );
  const totalRaw = Math.max(
    0,
    Number(payload.total_bytes ?? payload.totalBytes ?? 0) || 0
  );
  const nextPhase =
    payload.phase === "preparing"
      ? "preparing"
      : payload.phase === "transferring"
        ? "transferring"
        : undefined;

  let changed = false;
  const next = jobsSnapshot.map((job) => {
    if (job.transferId !== tid) return job;
    if (job.status === "done" || job.status === "error") return job;
    const effectiveTotal = Math.max(job.sizeBytes || 0, totalRaw);
    const effectiveDone =
      effectiveTotal > 0 ? Math.min(effectiveTotal, doneRaw) : doneRaw;
    const nextPercent =
      effectiveTotal > 0
        ? Math.min(100, Math.max(0, Math.round((effectiveDone / effectiveTotal) * 100)))
        : 0;
    const elapsedMs =
      job.startedAtMs && job.startedAtMs > 0
        ? Math.max(1, performance.now() - job.startedAtMs)
        : 0;
    const nextSpeed =
      effectiveDone > 0 && elapsedMs >= 150
        ? Math.round((effectiveDone * 1000) / elapsedMs)
        : job.speedBps;
    const resolvedPhase = nextPhase ?? job.phase ?? "transferring";
    if (
      (job.transferredBytes ?? 0) === effectiveDone &&
      (job.totalBytes ?? 0) === effectiveTotal &&
      (job.percent ?? 0) === nextPercent &&
      job.phase === resolvedPhase &&
      job.speedBps === nextSpeed
    ) {
      return job;
    }
    changed = true;
    return {
      ...job,
      transferredBytes: effectiveDone,
      totalBytes: effectiveTotal,
      percent: nextPercent,
      phase: resolvedPhase,
      speedBps: nextSpeed,
    };
  });
  if (changed) {
    jobsSnapshot = next;
    notifyJobListeners();
  }
}

/**
 * Registers the global `"remote-file-transfer-progress"` listener once per process so background
 * transfers continue updating percentages and speeds even when `TransferToolsView` unmounts.
 */
export function ensureFileTransferProgressListener(listenFn: ProgressListenFn): void {
  if (progressListenerSetupStarted) return;
  progressListenerSetupStarted = true;
  void listenFn("remote-file-transfer-progress", (ev) => {
    applyFileTransferProgressPayload(ev?.payload);
  })
    .then((unlisten) => {
      progressUnlistenFn = unlisten;
    })
    .catch(() => {
      progressListenerSetupStarted = false;
    });
}

export function setRememberedLocalDir(path: string | null, history?: string[]): void {
  rememberedLocalPath = path;
  if (history) {
    rememberedLocalHistory = [...history];
  }
}

export function getRememberedLocalDir(): string | null {
  return rememberedLocalPath;
}

export function getRememberedLocalHistory(): string[] {
  return [...rememberedLocalHistory];
}

export function setRememberedRemoteDir(
  targetKey: string,
  path: string | null,
  history?: string[]
): void {
  if (!targetKey) return;
  if (path) {
    rememberedRemotePathByTarget.set(targetKey, path);
  } else {
    rememberedRemotePathByTarget.delete(targetKey);
  }
  if (history) {
    rememberedRemoteHistoryByTarget.set(targetKey, [...history]);
  }
}

export function getRememberedRemoteDir(targetKey: string | null | undefined): string | null {
  if (!targetKey) return null;
  return rememberedRemotePathByTarget.get(targetKey) ?? null;
}

export function getRememberedRemoteHistory(targetKey: string | null | undefined): string[] {
  if (!targetKey) return [];
  return [...(rememberedRemoteHistoryByTarget.get(targetKey) ?? [])];
}

export function clearFinishedFileTransferJobs(): void {
  updateJobs((prev) =>
    prev.filter(
      (j) => j.status === "queued" || j.status === "running" || j.status === "reconnecting"
    )
  );
}

export function getFileTransferJobsSnapshot(): FileTransferJob[] {
  return jobsSnapshot;
}

function subscribeFileTransferJobs(listener: () => void): () => void {
  jobListeners.add(listener);
  return () => {
    jobListeners.delete(listener);
  };
}

export function useFileTransferJobs(): FileTransferJob[] {
  return useSyncExternalStore(
    subscribeFileTransferJobs,
    getFileTransferJobsSnapshot,
    getFileTransferJobsSnapshot
  );
}

async function runWithTransientReconnectRetry<T>(
  hostId: string,
  jobId: string | null,
  hooks: FileTransferRunnerHooks,
  op: () => Promise<T>
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await op();
    } catch (err) {
      const canRetry =
        attempt < MAX_TRANSIENT_RETRIES &&
        isTransientTransferConnectionError(err) &&
        Boolean(hooks.waitForHostReconnect);
      if (!canRetry) {
        throw err;
      }
      attempt += 1;
      if (jobId) {
        updateJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? { ...j, status: "reconnecting", phase: "reconnecting" }
              : j
          )
        );
      }
      const reconnected = await hooks.waitForHostReconnect!(hostId);
      if (!reconnected) {
        throw err;
      }
      if (jobId) {
        const retryStart = performance.now();
        updateJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: "running",
                  phase: "preparing",
                  transferredBytes: 0,
                  percent: 0,
                  startedAtMs: retryStart,
                }
              : j
          )
        );
      }
    }
  }
}

async function executeQueuedTask(item: InternalQueuedTask): Promise<void> {
  const hooks = latestHooks;
  if (!hooks) return;
  const { spec, jobId, transferId } = item;

  if (spec.kind === "create_remote_dir") {
    try {
      await runWithTransientReconnectRetry(spec.hostId, null, hooks, () =>
        hooks.createRemoteDir(spec.hostId, spec.targetId, spec.remoteDir)
      );
    } catch (err) {
      const msg = hooks.localizeError ? hooks.localizeError(err) : String(err);
      hooks.onToast?.(msg);
    }
    return;
  }

  const startedAt = performance.now();
  if (jobId) {
    updateJobs((prev) =>
      prev.map((j) =>
        j.id === jobId
          ? {
              ...j,
              status: "running",
              phase: "preparing",
              transferredBytes: 0,
              percent: 0,
              startedAtMs: startedAt,
            }
          : j
      )
    );
  }

  try {
    if (spec.kind === "upload_local") {
      const tid = transferId ?? makeTransferId("up");
      const out = await runWithTransientReconnectRetry(spec.hostId, jobId, hooks, () =>
        hooks.pushLocalFile(spec.hostId, spec.targetId, spec.localPath, spec.destDir, tid)
      );
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const speedBps =
        !out.instant_dedup_hit && spec.sizeBytes > 0
          ? Math.round((spec.sizeBytes * 1000) / elapsedMs)
          : undefined;
      if (jobId) {
        updateJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: "done",
                  phase: "transferring",
                  transferredBytes: spec.sizeBytes,
                  totalBytes: Math.max(spec.sizeBytes, j.totalBytes ?? 0),
                  percent: 100,
                  detail: out.detail,
                  dedupHit: out.instant_dedup_hit,
                  elapsedMs,
                  speedBps,
                }
              : j
          )
        );
      }
      hooks.onToast?.(
        hooks.formatUploadDoneToast ? hooks.formatUploadDoneToast(out.detail) : out.detail
      );
    } else if (spec.kind === "upload_web_file") {
      const tid = transferId ?? makeTransferId("up");
      if (!hooks.stageLocalFile) {
        throw new Error("stageLocalFile handler unavailable");
      }
      const stagedPath = await hooks.stageLocalFile(spec.file);
      const pushStartedAt = performance.now();
      const out = await runWithTransientReconnectRetry(spec.hostId, jobId, hooks, () =>
        hooks.pushLocalFile(spec.hostId, spec.targetId, stagedPath, spec.destDir, tid)
      );
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const netElapsedMs = Math.max(1, Math.round(performance.now() - pushStartedAt));
      const speedBps =
        !out.instant_dedup_hit && spec.sizeBytes > 0
          ? Math.round((spec.sizeBytes * 1000) / netElapsedMs)
          : undefined;
      if (jobId) {
        updateJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: "done",
                  phase: "transferring",
                  transferredBytes: spec.sizeBytes,
                  totalBytes: Math.max(spec.sizeBytes, j.totalBytes ?? 0),
                  percent: 100,
                  detail: out.detail,
                  dedupHit: out.instant_dedup_hit,
                  elapsedMs,
                  speedBps,
                }
              : j
          )
        );
      }
      hooks.onToast?.(
        hooks.formatUploadDoneToast ? hooks.formatUploadDoneToast(out.detail) : out.detail
      );
    } else if (spec.kind === "download_dir") {
      const tid = transferId ?? makeTransferId("dl");
      const res = await runWithTransientReconnectRetry(spec.hostId, jobId, hooks, () =>
        hooks.pullRemoteDir(spec.targetId, [spec.remotePath], spec.localDest, spec.hostId, tid)
      );
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const detailPath = res.stagedPaths[0] ?? spec.localDest;
      const effectiveSize = res.totalBytes || spec.sizeBytes;
      const speedBps =
        res.totalBytes > 0 ? Math.round((res.totalBytes * 1000) / elapsedMs) : undefined;
      if (jobId) {
        updateJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  sizeBytes: effectiveSize,
                  transferredBytes: effectiveSize,
                  totalBytes: effectiveSize,
                  percent: 100,
                  phase: "transferring",
                  status: "done",
                  detail: detailPath,
                  elapsedMs,
                  speedBps,
                }
              : j
          )
        );
      }
      hooks.onToast?.(
        hooks.formatDownloadDoneToast
          ? hooks.formatDownloadDoneToast(detailPath)
          : detailPath
      );
    } else if (spec.kind === "download_file") {
      const tid = transferId ?? makeTransferId("dl");
      const out = await runWithTransientReconnectRetry(spec.hostId, jobId, hooks, () =>
        hooks.pullRemoteFile(
          spec.hostId,
          spec.targetId,
          spec.remotePath,
          spec.localDest,
          tid
        )
      );
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const speedBps =
        !out.instant_dedup_hit && spec.sizeBytes > 0
          ? Math.round((spec.sizeBytes * 1000) / elapsedMs)
          : undefined;
      if (jobId) {
        updateJobs((prev) =>
          prev.map((j) =>
            j.id === jobId
              ? {
                  ...j,
                  status: "done",
                  phase: "transferring",
                  transferredBytes: spec.sizeBytes,
                  totalBytes: Math.max(spec.sizeBytes, j.totalBytes ?? 0),
                  percent: 100,
                  detail: out.detail,
                  dedupHit: out.instant_dedup_hit,
                  elapsedMs,
                  speedBps,
                }
              : j
          )
        );
      }
      hooks.onToast?.(
        hooks.formatDownloadDoneToast
          ? hooks.formatDownloadDoneToast(out.detail)
          : out.detail
      );
    }
  } catch (err) {
    const msg = hooks.localizeError ? hooks.localizeError(err) : String(err);
    if (jobId) {
      updateJobs((prev) =>
        prev.map((j) =>
          j.id === jobId ? { ...j, status: "error", detail: msg } : j
        )
      );
    }
    hooks.onToast?.(msg);
  }
}

async function drainPendingQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      if (!item) continue;
      try {
        await executeQueuedTask(item);
      } finally {
        const tracker = activeBatches.get(item.batchId);
        if (tracker) {
          tracker.remaining -= 1;
          if (tracker.remaining <= 0) {
            activeBatches.delete(item.batchId);
            latestHooks?.onBatchFinished?.({
              side: tracker.side,
              hostId: tracker.hostId,
              targetId: tracker.targetId,
              destDir: tracker.destDir,
            });
          }
        }
      }
    }
  } finally {
    workerRunning = false;
  }
}

/**
 * Enqueues a batch of file/folder transfer tasks into the persistent FIFO worker queue so
 * transfers survive component unmounts, track live byte progress, allow adding more files while
 * running, and auto-resume after transient disconnects.
 */
export function enqueueFileTransferTasks(
  tasks: FileTransferTaskSpec[],
  hooks: FileTransferRunnerHooks
): { jobIds: string[]; hadActiveJobs: boolean } {
  latestHooks = hooks;
  if (tasks.length === 0) {
    return {
      jobIds: [],
      hadActiveJobs: jobsSnapshot.some(
        (j) => j.status === "queued" || j.status === "running" || j.status === "reconnecting"
      ),
    };
  }

  const hadActiveJobs = jobsSnapshot.some(
    (j) => j.status === "queued" || j.status === "running" || j.status === "reconnecting"
  );

  const first = tasks[0];
  const side: "local" | "remote" =
    first.kind === "download_file" || first.kind === "download_dir" ? "local" : "remote";
  const destDir =
    first.kind === "download_file" || first.kind === "download_dir"
      ? first.localDest
      : first.batchDestDir;

  const batchId = nextBatchSeq++;
  activeBatches.set(batchId, {
    side,
    hostId: first.hostId,
    targetId: first.targetId,
    destDir,
    remaining: tasks.length,
  });

  const newJobs: FileTransferJob[] = [];
  const jobIds: string[] = [];

  for (const spec of tasks) {
    if (spec.kind === "create_remote_dir") {
      pendingQueue.push({
        spec,
        jobId: null,
        transferId: null,
        batchId,
      });
      continue;
    }

    const isDownload = spec.kind === "download_file" || spec.kind === "download_dir";
    const prefix = isDownload ? "dl" : "up";
    const jobId = makeTransferId(prefix);
    const transferId = makeTransferId(`xfer-${prefix}`);
    jobIds.push(jobId);

    const job: FileTransferJob = {
      id: jobId,
      transferId,
      hostId: spec.hostId,
      targetId: spec.targetId,
      direction: isDownload ? "download" : "upload",
      fileName: spec.fileName,
      sizeBytes: spec.sizeBytes,
      transferredBytes: 0,
      totalBytes: spec.sizeBytes,
      percent: 0,
      phase: "preparing",
      fromPath:
        spec.kind === "upload_local"
          ? spec.localPath
          : spec.kind === "upload_web_file"
            ? spec.fileName
            : spec.remotePath,
      toPath:
        spec.kind === "upload_local"
          ? spec.destDir
          : spec.kind === "upload_web_file"
            ? spec.destDir ?? "/sdcard/Download/KukuShare"
            : spec.localDest,
      status: "queued",
    };
    newJobs.push(job);
    pendingQueue.push({
      spec,
      jobId,
      transferId,
      batchId,
    });
  }

  if (newJobs.length > 0) {
    updateJobs((prev) => [...newJobs.slice().reverse(), ...prev]);
  }

  void drainPendingQueue();
  return { jobIds, hadActiveJobs };
}

/** Updates runner hooks when `TransferToolsView` re-mounts after switching tabs. */
export function updateFileTransferRunnerHooks(hooks: FileTransferRunnerHooks): void {
  latestHooks = hooks;
}

/** Test-only reset helper for deterministic unit tests. */
export function resetFileTransferStoreForTests(): void {
  jobsSnapshot = [];
  jobListeners.clear();
  rememberedLocalPath = null;
  rememberedLocalHistory = [];
  rememberedRemotePathByTarget.clear();
  rememberedRemoteHistoryByTarget.clear();
  pendingQueue.length = 0;
  activeBatches.clear();
  workerRunning = false;
  latestHooks = null;
  progressUnlistenFn?.();
  progressUnlistenFn = null;
  progressListenerSetupStarted = false;
}

import type { ConnectedHostView, RemoteTargetSummary } from "../types/remote.ts";
import { isTransientTransferConnectionError } from "./fileTransferStore.ts";

export interface StageTransferProgressState {
  active: boolean;
  direction?: "upload" | "download";
  phase?: "preparing" | "transferring" | "reconnecting";
  doneCount: number;
  totalCount: number;
  transferredBytes: number;
  totalBytes: number;
  activeFileName: string;
  stagedLocalPaths?: string[];
  error?: string | null;
}

export interface StageActiveUploadTracker {
  transferId: string;
  direction: "upload";
  bytesBeforeFile: number;
  fileTotalBytes: number;
  totalBytes: number;
  doneCount: number;
  totalCount: number;
  activeFileName: string;
}

export interface StageUploadFileItem {
  localPath: string;
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  isDir?: boolean;
}

export interface StageUploadBatchResult {
  uploadedPaths: string[];
  topLevelRemotePaths: string[];
}

export interface StageUploadBatchSpec {
  host: ConnectedHostView;
  target: RemoteTargetSummary;
  items: StageUploadFileItem[];
  baseDirOverride?: string;
  avoidTopLevelOverwrite?: boolean;
  fingerprint?: string | null;
  onBatchUploaded?: (result: StageUploadBatchResult) => Promise<void> | void;
}

export interface StageUploadQueueDeps {
  listRemoteFiles: (hostId: string, targetId: string, path: string) => Promise<{ entries: Array<{ name: string }> }>;
  createRemoteDir: (hostId: string, targetId: string, path: string) => Promise<void>;
  pushLocalFileToRemote: (
    hostId: string,
    targetId: string,
    localPath: string,
    destDir: string,
    transferId: string
  ) => Promise<unknown>;
  waitForHostReconnect: (hostId: string) => Promise<boolean>;
  onProgress: (state: StageTransferProgressState | null) => void;
  onActiveTransferChange: (tracker: StageActiveUploadTracker | null) => void;
  onAllFinished?: () => void;
  onFatalError?: (message: string) => void;
  localizeError?: (err: unknown) => string;
}

interface QueuedStageBatch extends StageUploadBatchSpec {
  batchBytes: number;
}

const MAX_TRANSIENT_RETRIES = 2;

export function sanitizeStageSubpathParts(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  return normalized
    .slice(0, lastSlash)
    .split("/")
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== "." && s !== "..")
    .join("/");
}

function makeUploadTransferId(index: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `up-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Retries a transient transport failure up to 2 times after waiting for host reconnection.
 */
export async function runStageOpWithReconnectRetry<T>(
  hostId: string,
  waitForHostReconnect: (hostId: string) => Promise<boolean>,
  op: () => Promise<T>,
  onBeforeReconnect?: () => void
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await op();
    } catch (err) {
      if (attempt >= MAX_TRANSIENT_RETRIES || !isTransientTransferConnectionError(err)) {
        throw err;
      }
      attempt += 1;
      onBeforeReconnect?.();
      const recovered = await waitForHostReconnect(hostId);
      if (!recovered) {
        throw err;
      }
    }
  }
}

/**
 * FIFO upload queue for the remote control stage supporting mid-transfer file additions
 * and automatic resume of the interrupted file after network reconnection.
 */
export class StageUploadQueue {
  private readonly deps: StageUploadQueueDeps;
  private pending: QueuedStageBatch[] = [];
  private activeBatch: QueuedStageBatch | null = null;
  private running = false;
  private totalCount = 0;
  private doneCount = 0;
  private totalBytes = 0;
  private completedBytes = 0;
  private currentFileName = "";
  private currentPhase: "preparing" | "transferring" | "reconnecting" = "preparing";
  private activeTracker: StageActiveUploadTracker | null = null;
  private runCompletionWaiters: Array<{
    resolve: (res: StageUploadBatchResult) => void;
    reject: (err: unknown) => void;
    batch: QueuedStageBatch;
  }> = [];

  constructor(deps: StageUploadQueueDeps) {
    this.deps = deps;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public enqueue(spec: StageUploadBatchSpec): {
    enqueued: boolean;
    appendedWhileRunning: boolean;
    promise: Promise<StageUploadBatchResult>;
  } {
    if (spec.items.length === 0) {
      return {
        enqueued: false,
        appendedWhileRunning: false,
        promise: Promise.resolve({ uploadedPaths: [], topLevelRemotePaths: [] }),
      };
    }

    const fp = spec.fingerprint?.trim() || null;
    if (fp) {
      const sameKey = (b: QueuedStageBatch | null) =>
        Boolean(b && b.fingerprint === fp && b.host.host_id === spec.host.host_id && b.target.id === spec.target.id);
      if (sameKey(this.activeBatch) || this.pending.some((b) => sameKey(b))) {
        return {
          enqueued: false,
          appendedWhileRunning: false,
          promise: Promise.resolve({ uploadedPaths: [], topLevelRemotePaths: [] }),
        };
      }
    }

    const batchBytes = spec.items.reduce((acc, it) => acc + Math.max(0, it.sizeBytes), 0);
    const queued: QueuedStageBatch = {
      ...spec,
      fingerprint: fp,
      batchBytes,
    };

    const appendedWhileRunning = this.running;
    if (!this.running) {
      this.totalCount = 0;
      this.doneCount = 0;
      this.totalBytes = 0;
      this.completedBytes = 0;
      this.currentFileName = spec.items[0]?.fileName ?? "";
      this.currentPhase = "preparing";
    }

    this.totalCount += spec.items.length;
    this.totalBytes += batchBytes;
    this.pending.push(queued);

    const promise = new Promise<StageUploadBatchResult>((resolve, reject) => {
      this.runCompletionWaiters.push({ resolve, reject, batch: queued });
    });

    if (appendedWhileRunning) {
      if (this.activeTracker) {
        this.activeTracker = {
          ...this.activeTracker,
          totalBytes: this.totalBytes,
          totalCount: Math.max(1, this.totalCount),
        };
        this.deps.onActiveTransferChange(this.activeTracker);
      }
      this.emitActiveProgress();
    }

    if (!this.running) {
      void this.drain();
    }

    return { enqueued: true, appendedWhileRunning, promise };
  }

  private emitActiveProgress(): void {
    this.deps.onProgress({
      active: true,
      direction: "upload",
      phase: this.currentPhase,
      doneCount: this.doneCount,
      totalCount: Math.max(1, this.totalCount),
      transferredBytes: this.completedBytes,
      totalBytes: this.totalBytes,
      activeFileName: this.currentFileName,
      error: null,
    });
  }

  private resolveBatch(batch: QueuedStageBatch, result: StageUploadBatchResult): void {
    const idx = this.runCompletionWaiters.findIndex((w) => w.batch === batch);
    if (idx >= 0) {
      const [waiter] = this.runCompletionWaiters.splice(idx, 1);
      waiter.resolve(result);
    }
  }

  private rejectRemainingBatches(err: unknown): void {
    const waiters = this.runCompletionWaiters.splice(0, this.runCompletionWaiters.length);
    for (const w of waiters) {
      w.reject(err);
    }
  }

  private async runSingleBatch(batch: QueuedStageBatch): Promise<StageUploadBatchResult> {
    const { host, target, items, baseDirOverride, avoidTopLevelOverwrite = false } = batch;
    const isDesktopTg = Boolean(
      target.capabilities.desktop ||
        target.capabilities.node_kind === "windows_desktop" ||
        target.capabilities.node_kind === "mac_os_desktop" ||
        target.capabilities.node_kind === "linux_desktop"
    );
    const baseDir = (
      baseDirOverride ??
      (isDesktopTg ? "@downloads/KukuShare" : "/sdcard/Download/KukuShare")
    ).replace(/\/+$/, "");

    const topRenameMap = new Map<string, string>();
    if (avoidTopLevelOverwrite) {
      try {
        const existing = await runStageOpWithReconnectRetry(
          host.host_id,
          this.deps.waitForHostReconnect,
          () => this.deps.listRemoteFiles(host.host_id, target.id, baseDir),
          () => {
            this.currentPhase = "reconnecting";
            this.emitActiveProgress();
          }
        );
        const taken = new Set(existing.entries.map((e) => e.name.toLowerCase()));
        const seenTop = new Set<string>();
        for (const it of items) {
          const normRel = it.relativePath.replace(/\\/g, "/");
          const topSeg = normRel.split("/").filter(Boolean)[0] || it.fileName;
          if (seenTop.has(topSeg)) continue;
          seenTop.add(topSeg);
          if (!taken.has(topSeg.toLowerCase())) {
            taken.add(topSeg.toLowerCase());
            topRenameMap.set(topSeg, topSeg);
          } else {
            const dotIdx = !it.isDir && !normRel.includes("/") ? topSeg.lastIndexOf(".") : -1;
            const stem = dotIdx > 0 ? topSeg.slice(0, dotIdx) : topSeg;
            const ext = dotIdx > 0 ? topSeg.slice(dotIdx) : "";
            let n = 1;
            let cand = `${stem} (${n})${ext}`;
            while (taken.has(cand.toLowerCase())) {
              n += 1;
              cand = `${stem} (${n})${ext}`;
            }
            taken.add(cand.toLowerCase());
            topRenameMap.set(topSeg, cand);
          }
        }
      } catch {
        // Directory may not exist yet; proceed with original names
      }
    }

    const remapRelative = (rel: string, fallbackName: string): string => {
      const norm = rel.replace(/\\/g, "/");
      const parts = norm.split("/").filter((s) => Boolean(s) && s !== "." && s !== "..");
      if (parts.length === 0) return fallbackName;
      const mappedTop = topRenameMap.get(parts[0]);
      if (mappedTop) {
        parts[0] = mappedTop;
      }
      return parts.join("/");
    };

    const uploadedPaths: string[] = [];
    const topLevelSet = new Set<string>();

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const effRel = remapRelative(item.relativePath, item.fileName);
      const topSeg = effRel.split("/")[0] || item.fileName;
      topLevelSet.add(`${baseDir}/${topSeg}`);
      this.currentFileName = item.fileName;
      this.currentPhase = "preparing";
      this.emitActiveProgress();

      if (item.isDir) {
        this.activeTracker = null;
        this.deps.onActiveTransferChange(null);
        await runStageOpWithReconnectRetry(
          host.host_id,
          this.deps.waitForHostReconnect,
          () => this.deps.createRemoteDir(host.host_id, target.id, `${baseDir}/${effRel}`),
          () => {
            this.currentPhase = "reconnecting";
            this.emitActiveProgress();
          }
        );
        uploadedPaths.push(`${baseDir}/${effRel}`);
      } else {
        const subDir = sanitizeStageSubpathParts(effRel);
        const destDir = subDir ? `${baseDir}/${subDir}` : baseDir;
        const leafName = effRel.split("/").pop() || item.fileName;
        const effectiveDestDir =
          leafName !== item.fileName
            ? `${baseDir}/${topSeg.replace(/\.[^.]+$/, "")}_copy`
            : destDir;
        const fileSize = Math.max(0, item.sizeBytes);

        await runStageOpWithReconnectRetry(
          host.host_id,
          this.deps.waitForHostReconnect,
          async () => {
            const transferId = makeUploadTransferId(i);
            this.currentPhase = "preparing";
            this.activeTracker = {
              transferId,
              direction: "upload",
              bytesBeforeFile: this.completedBytes,
              fileTotalBytes: fileSize,
              totalBytes: this.totalBytes,
              doneCount: this.doneCount,
              totalCount: Math.max(1, this.totalCount),
              activeFileName: item.fileName,
            };
            this.deps.onActiveTransferChange(this.activeTracker);
            await this.deps.pushLocalFileToRemote(
              host.host_id,
              target.id,
              item.localPath,
              effectiveDestDir,
              transferId
            );
          },
          () => {
            this.activeTracker = null;
            this.deps.onActiveTransferChange(null);
            this.currentPhase = "reconnecting";
            this.emitActiveProgress();
          }
        );

        if (leafName !== item.fileName) {
          topLevelSet.delete(`${baseDir}/${topSeg}`);
        }
        topLevelSet.add(
          leafName !== item.fileName
            ? `${effectiveDestDir}/${item.fileName}`
            : `${baseDir}/${topSeg}`
        );
        uploadedPaths.push(`${effectiveDestDir}/${item.fileName}`);
        this.completedBytes += fileSize;
      }
      this.doneCount += 1;
    }

    this.activeTracker = null;
    this.deps.onActiveTransferChange(null);
    const result: StageUploadBatchResult = {
      uploadedPaths,
      topLevelRemotePaths: Array.from(topLevelSet),
    };
    if (batch.onBatchUploaded) {
      await batch.onBatchUploaded(result);
    }
    return result;
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const next = this.pending.shift()!;
        this.activeBatch = next;
        const result = await this.runSingleBatch(next);
        this.activeBatch = null;
        this.resolveBatch(next, result);
      }

      this.deps.onProgress({
        active: false,
        direction: "upload",
        doneCount: this.totalCount,
        totalCount: Math.max(1, this.totalCount),
        transferredBytes: this.totalBytes,
        totalBytes: this.totalBytes,
        activeFileName: "",
        error: null,
      });
      this.deps.onAllFinished?.();
    } catch (err) {
      this.activeBatch = null;
      this.pending.length = 0;
      this.activeTracker = null;
      this.deps.onActiveTransferChange(null);
      const msg = this.deps.localizeError ? this.deps.localizeError(err) : String(err);
      this.deps.onProgress({
        active: false,
        direction: "upload",
        doneCount: this.doneCount,
        totalCount: Math.max(1, this.totalCount),
        transferredBytes: this.completedBytes,
        totalBytes: this.totalBytes,
        activeFileName: "",
        error: msg,
      });
      this.deps.onFatalError?.(msg);
      this.rejectRemainingBatches(err);
    } finally {
      this.activeBatch = null;
      this.activeTracker = null;
      this.deps.onActiveTransferChange(null);
      this.running = false;
    }
  }
}

/**
 * Serializes remote -> local clipboard file pulls so concurrent remote copies execute cleanly
 * without racing on local clipboard staging and retry once after host reconnection.
 */
export class StageRemotePullQueue {
  private tail: Promise<void> = Promise.resolve();
  private readonly waitForHostReconnect: (hostId: string) => Promise<boolean>;

  constructor(waitForHostReconnect: (hostId: string) => Promise<boolean>) {
    this.waitForHostReconnect = waitForHostReconnect;
  }

  public enqueue<T>(hostId: string | undefined, op: () => Promise<T>): Promise<T> {
    const run = async () => {
      if (!hostId) {
        return op();
      }
      return runStageOpWithReconnectRetry(hostId, this.waitForHostReconnect, op);
    };
    const next = this.tail.then(run, run);
    this.tail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}

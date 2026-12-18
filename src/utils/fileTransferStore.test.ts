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

import {
  applyFileTransferProgressPayload,
  clearFinishedFileTransferJobs,
  enqueueFileTransferTasks,
  ensureFileTransferProgressListener,
  getFileTransferJobsSnapshot,
  getRememberedLocalDir,
  getRememberedLocalHistory,
  getRememberedRemoteDir,
  getRememberedRemoteHistory,
  isTransientTransferConnectionError,
  resetFileTransferStoreForTests,
  setRememberedLocalDir,
  setRememberedRemoteDir,
  type FileTransferRunnerHooks,
  type RemoteFileTransferProgressPayload,
} from "./fileTransferStore.ts";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

void describe("fileTransferStore persistence, progress, directory memory & reconnect retry", () => {
  beforeEach(() => {
    resetFileTransferStoreForTests();
  });

  void it("preserves local and per-target remote directories across remounts and reconnects", () => {
    setRememberedLocalDir("/Users/demo/Projects", ["/Users/demo"]);
    setRememberedRemoteDir("host-a:disp-0", "D:\\Work", ["C:\\Users"]);

    assert.equal(getRememberedLocalDir(), "/Users/demo/Projects");
    assert.deepEqual(getRememberedLocalHistory(), ["/Users/demo"]);
    assert.equal(getRememberedRemoteDir("host-a:disp-0"), "D:\\Work");
    assert.deepEqual(getRememberedRemoteHistory("host-a:disp-0"), ["C:\\Users"]);
    assert.equal(getRememberedRemoteDir("host-b:disp-0"), null);
  });

  void it("tracks live byte progress percentages and persists jobs across listener updates", async () => {
    const emitter: {
      fn: ((ev: { payload: RemoteFileTransferProgressPayload }) => void) | null;
    } = { fn: null };
    ensureFileTransferProgressListener(async (_event, handler) => {
      emitter.fn = handler;
      return () => {
        emitter.fn = null;
      };
    });
    await flushMicrotasks();

    const uploadGate = createDeferred<{
      package_name: string | null;
      detail: string;
      instant_dedup_hit: boolean;
    }>();
    const batchesFinished: string[] = [];

    const hooks: FileTransferRunnerHooks = {
      createRemoteDir: async () => {},
      pushLocalFile: async () => uploadGate.promise,
      pullRemoteFile: async () => ({
        package_name: null,
        detail: "ok",
        instant_dedup_hit: false,
      }),
      pullRemoteDir: async () => ({ stagedPaths: [], totalBytes: 0, seq: 0 }),
      onBatchFinished: ({ side, destDir }) => {
        batchesFinished.push(`${side}:${destDir}`);
      },
    };

    const { jobIds } = enqueueFileTransferTasks(
      [
        {
          kind: "upload_local",
          hostId: "host-1",
          targetId: "disp-0",
          localPath: "/tmp/video.mp4",
          fileName: "video.mp4",
          sizeBytes: 1000,
          destDir: "/sdcard/Download",
          batchDestDir: "/sdcard/Download",
        },
        {
          kind: "upload_local",
          hostId: "host-1",
          targetId: "disp-0",
          localPath: "/tmp/doc.pdf",
          fileName: "doc.pdf",
          sizeBytes: 500,
          destDir: "/sdcard/Download",
          batchDestDir: "/sdcard/Download",
        },
      ],
      hooks
    );
    await flushMicrotasks();

    const snapWhileRunning = getFileTransferJobsSnapshot();
    assert.equal(snapWhileRunning.length, 2);
    const firstJob = snapWhileRunning.find((j) => j.id === jobIds[0])!;
    const secondJob = snapWhileRunning.find((j) => j.id === jobIds[1])!;
    assert.equal(firstJob.status, "running");
    assert.equal(secondJob.status, "queued");
    assert.ok(Boolean(firstJob.transferId));

    // Simulate incoming progress event while user switched to another tab
    emitter.fn?.({
      payload: {
        transfer_id: firstJob.transferId,
        phase: "transferring",
        transferred_bytes: 420,
        total_bytes: 1000,
        active: true,
      },
    });
    const afterPct = getFileTransferJobsSnapshot().find((j) => j.id === jobIds[0])!;
    assert.equal(afterPct.percent, 42);
    assert.equal(afterPct.transferredBytes, 420);
    assert.equal(afterPct.phase, "transferring");

    uploadGate.resolve({
      package_name: null,
      detail: "/sdcard/Download/video.mp4",
      instant_dedup_hit: false,
    });
    await flushMicrotasks(10);

    const doneSnap = getFileTransferJobsSnapshot();
    assert.equal(doneSnap.find((j) => j.id === jobIds[0])?.status, "done");
    assert.equal(doneSnap.find((j) => j.id === jobIds[0])?.percent, 100);
    assert.equal(doneSnap.find((j) => j.id === jobIds[1])?.status, "done");
    assert.deepEqual(batchesFinished, ["remote:/sdcard/Download"]);

    clearFinishedFileTransferJobs();
    assert.equal(getFileTransferJobsSnapshot().length, 0);

    // Direct call edge check: ignores missing transfer_id
    applyFileTransferProgressPayload({ transferred_bytes: 10, total_bytes: 100 });
  });

  void it("retries transient disconnect errors without dropping remaining queued files and isolates dir errors", async () => {
    let pushAttempts = 0;
    let reconnectCount = 0;
    const pushedFiles: string[] = [];

    const hooks: FileTransferRunnerHooks = {
      createRemoteDir: async (_h, _t, dir) => {
        if (dir.endsWith("/empty-fail")) {
          throw new Error("permission denied on subdir");
        }
      },
      pushLocalFile: async (_h, _t, localPath, destDir) => {
        if (localPath === "/tmp/a.bin") {
          pushAttempts += 1;
          if (pushAttempts === 1) {
            throw new Error("remote connection closed while awaiting RPC");
          }
        }
        pushedFiles.push(`${localPath}->${destDir}`);
        return {
          package_name: null,
          detail: `${destDir}/${localPath}`,
          instant_dedup_hit: false,
        };
      },
      pullRemoteFile: async () => ({
        package_name: null,
        detail: "ok",
        instant_dedup_hit: false,
      }),
      pullRemoteDir: async () => ({ stagedPaths: [], totalBytes: 0, seq: 0 }),
      waitForHostReconnect: async () => {
        reconnectCount += 1;
        return true;
      },
    };

    const { jobIds } = enqueueFileTransferTasks(
      [
        {
          kind: "create_remote_dir",
          hostId: "host-1",
          targetId: "disp-0",
          remoteDir: "/dest/empty-fail",
          batchDestDir: "/dest",
        },
        {
          kind: "upload_local",
          hostId: "host-1",
          targetId: "disp-0",
          localPath: "/tmp/a.bin",
          fileName: "a.bin",
          sizeBytes: 2048,
          destDir: "/dest",
          batchDestDir: "/dest",
        },
        {
          kind: "upload_local",
          hostId: "host-1",
          targetId: "disp-0",
          localPath: "/tmp/b.bin",
          fileName: "b.bin",
          sizeBytes: 1024,
          destDir: "/dest",
          batchDestDir: "/dest",
        },
      ],
      hooks
    );
    await flushMicrotasks(14);

    assert.equal(reconnectCount, 1);
    assert.equal(pushAttempts, 2);
    assert.deepEqual(pushedFiles, ["/tmp/a.bin->/dest", "/tmp/b.bin->/dest"]);
    assert.equal(getFileTransferJobsSnapshot().find((j) => j.id === jobIds[0])?.status, "done");
    assert.equal(getFileTransferJobsSnapshot().find((j) => j.id === jobIds[1])?.status, "done");
    assert.ok(isTransientTransferConnectionError("remote peer disconnected"));
    assert.ok(!isTransientTransferConnectionError("permission denied"));
  });
});

interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import type { ConnectedHostView, RemoteTargetSummary } from "../types/remote.ts";
import {
  StageRemotePullQueue,
  StageUploadQueue,
  type StageActiveUploadTracker,
  type StageTransferProgressState,
} from "./stageTransferQueue.ts";

const MOCK_HOST: ConnectedHostView = {
  host_id: "host-1",
  host_name: "TestPC",
  host_platform: "windows",
  addr: "192.168.1.10:17654",
  connected: true,
  transport_kind: "direct_p2p",
  rtt_ms: 4,
  policy: {
    plan_id: "free",
    badge_label: "Free",
    max_bound_nodes: 5,
    max_concurrent_streams: 2,
    max_lan_fps: 60,
    max_wan_height_px: 1080,
    max_wan_fps: 60,
    max_stream_bitrate_kbps: 20000,
    relay_rate_limit_kbps: 4000,
    max_desktop_shortcuts: 5,
    max_apk_upload_mb: 100,
    allow_cross_device_sync: true,
  },
  targets: [],
};

const MOCK_TARGET: RemoteTargetSummary = {
  id: "display-0",
  name: "Primary",
  status: "running",
  resolution: [1920, 1080],
  refresh_rate: 60,
  android_api: null,
  capabilities: {
    node_kind: "windows_desktop",
    media: {
      codecs: ["h264"],
      supports_yuv444: false,
      supports_audio_capture: true,
      max_refresh_rate: 60,
    },
    input: {
      multitouch_slots: 0,
      hid_keyboard: true,
      gamepad: false,
      relative_mouse: true,
      cursor_shape_sync: true,
    },
    transfer: {
      clipboard_sync: true,
      chunked_file_transfer: true,
    },
    android: null,
    desktop: {
      monitor_count: 1,
      supports_session_lock: true,
      supports_uac_elevation: true,
    },
  },
};

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushTicks(n = 8): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

void describe("stageTransferQueue mid-transfer append and reconnect resume", () => {
  void it("appends new files while a transfer is running, updates aggregate totals, and deduplicates identical fingerprints", async () => {
    const progressEvents: Array<StageTransferProgressState | null> = [];
    const trackers: Array<StageActiveUploadTracker | null> = [];
    const firstFileGate = createDeferred<void>();
    const uploadedOrder: string[] = [];
    const stagedBatches: string[][] = [];

    const queue = new StageUploadQueue({
      listRemoteFiles: async () => ({ entries: [] }),
      createRemoteDir: async () => {},
      pushLocalFileToRemote: async (_h, _t, localPath) => {
        uploadedOrder.push(localPath);
        if (localPath === "/tmp/first.zip") {
          await firstFileGate.promise;
        }
      },
      waitForHostReconnect: async () => true,
      onProgress: (st) => progressEvents.push(st),
      onActiveTransferChange: (tr) => trackers.push(tr),
    });

    const first = queue.enqueue({
      host: MOCK_HOST,
      target: MOCK_TARGET,
      items: [
        {
          localPath: "/tmp/first.zip",
          fileName: "first.zip",
          relativePath: "first.zip",
          sizeBytes: 1000,
        },
      ],
      fingerprint: "fp-batch-1",
      onBatchUploaded: ({ topLevelRemotePaths }) => {
        stagedBatches.push(topLevelRemotePaths);
      },
    });
    assert.equal(first.enqueued, true);
    assert.equal(first.appendedWhileRunning, false);
    await flushTicks();

    // Identical fingerprint while active must be ignored cleanly
    const dup = queue.enqueue({
      host: MOCK_HOST,
      target: MOCK_TARGET,
      items: [
        {
          localPath: "/tmp/first.zip",
          fileName: "first.zip",
          relativePath: "first.zip",
          sizeBytes: 1000,
        },
      ],
      fingerprint: "fp-batch-1",
    });
    assert.equal(dup.enqueued, false);

    // Distinct new batch added mid-transfer must append and immediately expand totals
    const second = queue.enqueue({
      host: MOCK_HOST,
      target: MOCK_TARGET,
      items: [
        {
          localPath: "/tmp/second.png",
          fileName: "second.png",
          relativePath: "second.png",
          sizeBytes: 500,
        },
      ],
      fingerprint: "fp-batch-2",
      onBatchUploaded: ({ topLevelRemotePaths }) => {
        stagedBatches.push(topLevelRemotePaths);
      },
    });
    assert.equal(second.enqueued, true);
    assert.equal(second.appendedWhileRunning, true);

    const lastProgressMid = progressEvents[progressEvents.length - 1]!;
    assert.equal(lastProgressMid.totalCount, 2);
    assert.equal(lastProgressMid.totalBytes, 1500);
    const lastTrackerMid = trackers[trackers.length - 1]!;
    assert.equal(lastTrackerMid.totalCount, 2);
    assert.equal(lastTrackerMid.totalBytes, 1500);

    firstFileGate.resolve();
    const [res1, res2] = await Promise.all([first.promise, second.promise]);
    await flushTicks();

    assert.equal(res1.uploadedPaths.length, 1);
    assert.equal(res2.uploadedPaths.length, 1);
    assert.deepEqual(uploadedOrder, ["/tmp/first.zip", "/tmp/second.png"]);
    assert.equal(stagedBatches.length, 2);
    const finalProgress = progressEvents[progressEvents.length - 1]!;
    assert.equal(finalProgress.active, false);
    assert.equal(finalProgress.doneCount, 2);
    assert.equal(finalProgress.transferredBytes, 1500);
  });

  void it("transitions to reconnecting on transient disconnect and resumes from interrupted file without re-uploading completed files", async () => {
    const phases: Array<string | undefined> = [];
    const attemptsByFile = new Map<string, number>();
    let reconnectWaitCalls = 0;

    const queue = new StageUploadQueue({
      listRemoteFiles: async () => ({ entries: [] }),
      createRemoteDir: async () => {},
      pushLocalFileToRemote: async (_h, _t, localPath) => {
        const count = (attemptsByFile.get(localPath) ?? 0) + 1;
        attemptsByFile.set(localPath, count);
        if (localPath === "/tmp/part2.bin" && count === 1) {
          throw new Error("remote peer disconnected");
        }
      },
      waitForHostReconnect: async () => {
        reconnectWaitCalls += 1;
        return true;
      },
      onProgress: (st) => {
        if (st?.active) phases.push(st.phase);
      },
      onActiveTransferChange: () => {},
    });

    const res = await queue.enqueue({
      host: MOCK_HOST,
      target: MOCK_TARGET,
      items: [
        {
          localPath: "/tmp/part1.bin",
          fileName: "part1.bin",
          relativePath: "part1.bin",
          sizeBytes: 100,
        },
        {
          localPath: "/tmp/part2.bin",
          fileName: "part2.bin",
          relativePath: "part2.bin",
          sizeBytes: 200,
        },
      ],
    }).promise;

    assert.equal(reconnectWaitCalls, 1);
    assert.equal(attemptsByFile.get("/tmp/part1.bin"), 1);
    assert.equal(attemptsByFile.get("/tmp/part2.bin"), 2);
    assert.ok(phases.includes("reconnecting"));
    assert.equal(res.uploadedPaths.length, 2);
  });

  void it("clears active state cleanly with localized error when reconnect fails, and serializes remote pull queue", async () => {
    const states: Array<StageTransferProgressState | null> = [];
    const fatalMessages: string[] = [];

    const queue = new StageUploadQueue({
      listRemoteFiles: async () => ({ entries: [] }),
      createRemoteDir: async () => {},
      pushLocalFileToRemote: async () => {
        throw new Error("remote connection closed");
      },
      waitForHostReconnect: async () => false,
      onProgress: (st) => states.push(st),
      onActiveTransferChange: () => {},
      onFatalError: (msg) => fatalMessages.push(msg),
      localizeError: () => "Localized network failure",
    });

    let caught = false;
    try {
      await queue.enqueue({
        host: MOCK_HOST,
        target: MOCK_TARGET,
        items: [
          {
            localPath: "/tmp/fail.bin",
            fileName: "fail.bin",
            relativePath: "fail.bin",
            sizeBytes: 500,
          },
        ],
      }).promise;
    } catch {
      caught = true;
    }
    assert.equal(caught, true);
    assert.equal(queue.isRunning(), false);
    const last = states[states.length - 1]!;
    assert.equal(last.active, false);
    assert.equal(last.error, "Localized network failure");
    assert.deepEqual(fatalMessages, ["Localized network failure"]);

    // Remote pull queue serializes concurrent pulls and retries transient disconnect
    let pullTry = 0;
    const pullQueue = new StageRemotePullQueue(async () => true);
    const pullRes = await pullQueue.enqueue("host-1", async () => {
      pullTry += 1;
      if (pullTry === 1) throw new Error("timed out");
      return "pulled-ok";
    });
    assert.equal(pullRes, "pulled-ok");
    assert.equal(pullTry, 2);
  });
});

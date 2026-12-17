interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  equal<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  compareDevicePriority,
  partitionOnlineOffline,
  sortDevicesByPriority,
  type DeviceSortMeta,
} from "./deviceGrouping.ts";

interface MockDev extends DeviceSortMeta {
  id: string;
}

describe("deviceGrouping online-first sorting & partitioning", () => {
  it("places online active before online paused before offline, respecting connected/favorite/lastSeen", () => {
    const input: MockDev[] = [
      { id: "off-old", online: false, favorite: true, lastSeenMs: 1000, title: "Alpha" },
      { id: "off-new", online: false, favorite: false, lastSeenMs: 5000, title: "Zulu" },
      { id: "paused", online: true, hostDisabled: true, title: "Beta" },
      { id: "on-cloud", online: true, connected: false, favorite: true, title: "Charlie" },
      { id: "on-conn", online: true, connected: true, favorite: false, title: "Delta" },
    ];

    const sorted = sortDevicesByPriority(input, (d) => d);
    assert.deepEqual(
      sorted.map((d) => d.id),
      ["on-conn", "on-cloud", "paused", "off-old", "off-new"]
    );
  });

  it("orders offline devices without favorites by most recent lastSeenMs descending", () => {
    const input: MockDev[] = [
      { id: "a", online: false, lastSeenMs: 100, title: "A" },
      { id: "b", online: false, lastSeenMs: 900, title: "B" },
      { id: "c", online: false, lastSeenMs: 400, title: "C" },
    ];
    const { online, offline } = partitionOnlineOffline(input, (d) => d);
    assert.equal(online.length, 0);
    assert.deepEqual(
      offline.map((d) => d.id),
      ["b", "c", "a"]
    );
  });

  it("partitions each group cleanly into online and offline buckets", () => {
    const groupA: MockDev[] = [
      { id: "g1-off", online: false, lastSeenMs: 200, title: "Host B" },
      { id: "g1-on", online: true, connected: false, title: "Host A" },
      { id: "g1-paused", online: true, hostDisabled: true, title: "Host C" },
    ];
    const { online, offline } = partitionOnlineOffline(groupA, (d) => d);
    assert.deepEqual(
      online.map((d) => d.id),
      ["g1-on", "g1-paused"]
    );
    assert.deepEqual(
      offline.map((d) => d.id),
      ["g1-off"]
    );
    assert.equal(
      compareDevicePriority(
        { online: true, title: "Z" },
        { online: false, favorite: true, title: "A" }
      ) < 0,
      true
    );
  });
});

interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  HOST_GUARD_COLLAPSE_RESIZE_GRACE_MS,
  resolveGuardCollapseFromViewport,
  resolveGuardCollapseOnStatusUpdate,
} from "./hostGuardCollapseState.ts";

await describe("hostGuardCollapseState reconciliation", async () => {
  await it("resets collapsed state to false when all sessions disconnect", () => {
    const res = resolveGuardCollapseOnStatusUpdate({
      collapsed: true,
      prevSessionIds: ["sess-1"],
      nextSessionIds: [],
      hasPendingApproval: false,
    });
    assert.deepEqual(res, {
      nextCollapsed: false,
      shouldSyncExpandToHost: false,
      nextSessionIds: [],
    });
  });

  await it("resets collapsed state and requests host expand sync on fast disconnect/reconnect with disjoint session id", () => {
    const res = resolveGuardCollapseOnStatusUpdate({
      collapsed: true,
      prevSessionIds: ["sess-1"],
      nextSessionIds: [" sess-2 ", "sess-2"],
      hasPendingApproval: false,
    });
    assert.deepEqual(res, {
      nextCollapsed: false,
      shouldSyncExpandToHost: true,
      nextSessionIds: ["sess-2"],
    });
  });

  await it("preserves collapsed state when at least one active session overlaps", () => {
    const sameRes = resolveGuardCollapseOnStatusUpdate({
      collapsed: true,
      prevSessionIds: ["sess-1"],
      nextSessionIds: ["sess-1"],
      hasPendingApproval: false,
    });
    assert.deepEqual(sameRes, {
      nextCollapsed: true,
      shouldSyncExpandToHost: false,
      nextSessionIds: ["sess-1"],
    });

    const multiRes = resolveGuardCollapseOnStatusUpdate({
      collapsed: true,
      prevSessionIds: ["sess-1"],
      nextSessionIds: ["sess-1", "sess-2"],
      hasPendingApproval: false,
    });
    assert.deepEqual(multiRes, {
      nextCollapsed: true,
      shouldSyncExpandToHost: false,
      nextSessionIds: ["sess-1", "sess-2"],
    });
  });

  await it("forces nextCollapsed to false when manual approval is pending", () => {
    const res = resolveGuardCollapseOnStatusUpdate({
      collapsed: true,
      prevSessionIds: ["sess-1"],
      nextSessionIds: ["sess-1"],
      hasPendingApproval: true,
    });
    assert.deepEqual(res, {
      nextCollapsed: false,
      shouldSyncExpandToHost: false,
      nextSessionIds: ["sess-1"],
    });
  });

  await it("reconciles collapsed state with viewport width and collapse resize grace period", () => {
    const healed = resolveGuardCollapseFromViewport({
      collapsed: true,
      viewportWidth: 476,
      nowMs: 5000,
      collapsePendingUntilMs: 4000,
    });
    assert.deepEqual(healed, {
      nextCollapsed: false,
      nextCollapsePendingUntilMs: 0,
    });

    const inGrace = resolveGuardCollapseFromViewport({
      collapsed: true,
      viewportWidth: 476,
      nowMs: 1200,
      collapsePendingUntilMs: 1200 + HOST_GUARD_COLLAPSE_RESIZE_GRACE_MS,
    });
    assert.deepEqual(inGrace, {
      nextCollapsed: true,
      nextCollapsePendingUntilMs: 1200 + HOST_GUARD_COLLAPSE_RESIZE_GRACE_MS,
    });

    const shrunk = resolveGuardCollapseFromViewport({
      collapsed: true,
      viewportWidth: 172,
      nowMs: 1300,
      collapsePendingUntilMs: 1800,
    });
    assert.deepEqual(shrunk, {
      nextCollapsed: true,
      nextCollapsePendingUntilMs: 0,
    });
  });
});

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

import { resolveHomePeerIdNoticeState } from "./selfHostedPrivateLink.ts";

describe("selfHostedPrivateLink", () => {
  it("resolves setup and ready states across signed-in and self-hosted standby", () => {
    assert.deepEqual(
      resolveHomePeerIdNoticeState({
        hasLocalPeerCode: false,
        signedIn: false,
        privateCloudEnabled: false,
      }),
      { kind: "setup" }
    );
    assert.deepEqual(
      resolveHomePeerIdNoticeState({
        hasLocalPeerCode: true,
        signedIn: true,
        privateCloudEnabled: false,
      }),
      { kind: "ready" }
    );
    assert.deepEqual(
      resolveHomePeerIdNoticeState({
        hasLocalPeerCode: true,
        signedIn: false,
        privateCloudEnabled: true,
      }),
      { kind: "ready" }
    );
  });

  it("distinguishes mobile_self_account_only from lan_only", () => {
    assert.deepEqual(
      resolveHomePeerIdNoticeState({
        hasLocalPeerCode: true,
        signedIn: false,
        privateCloudEnabled: false,
        mobileControllerOnly: true,
      }),
      { kind: "mobile_self_account_only" }
    );
    assert.deepEqual(
      resolveHomePeerIdNoticeState({
        hasLocalPeerCode: true,
        signedIn: true,
        privateCloudEnabled: false,
        mobileControllerOnly: true,
      }),
      { kind: "ready" }
    );
    assert.deepEqual(
      resolveHomePeerIdNoticeState({
        hasLocalPeerCode: true,
        signedIn: false,
        privateCloudEnabled: false,
        mobileControllerOnly: false,
      }),
      { kind: "lan_only" }
    );
  });
});

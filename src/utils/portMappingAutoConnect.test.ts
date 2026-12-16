interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  shouldAutoConnectForPortMapping,
  type PortMappingAutoConnectInput,
} from "./portMappingAutoConnect.ts";

function makeInput(
  overrides: Partial<PortMappingAutoConnectInput> = {}
): PortMappingAutoConnectInput {
  return {
    deviceId: "dev-win-1",
    autoConnectIfOnline: true,
    isWebRuntime: false,
    agentOnlyMode: false,
    connecting: false,
    alreadyConnected: false,
    cloudNode: { online: true, krp_port: 17582, host_disabled: false },
    hasBookmark: false,
    ...overrides,
  };
}

describe("shouldAutoConnectForPortMapping", () => {
  it("returns true for an online enabled cloud node", () => {
    assert.equal(shouldAutoConnectForPortMapping(makeInput()), true);
  });

  it("returns false for an offline, zero-krp-port, or host_disabled cloud node", () => {
    assert.equal(
      shouldAutoConnectForPortMapping(
        makeInput({ cloudNode: { online: false, krp_port: 17582, host_disabled: false } })
      ),
      false
    );
    assert.equal(
      shouldAutoConnectForPortMapping(
        makeInput({ cloudNode: { online: true, krp_port: 0 } })
      ),
      false
    );
    assert.equal(
      shouldAutoConnectForPortMapping(
        makeInput({ cloudNode: { online: true, krp_port: 17582, host_disabled: true } })
      ),
      false
    );
  });

  it("returns false when already connected, connecting, web runtime, or agent-only mode", () => {
    assert.equal(shouldAutoConnectForPortMapping(makeInput({ alreadyConnected: true })), false);
    assert.equal(shouldAutoConnectForPortMapping(makeInput({ connecting: true })), false);
    assert.equal(shouldAutoConnectForPortMapping(makeInput({ isWebRuntime: true })), false);
    assert.equal(shouldAutoConnectForPortMapping(makeInput({ agentOnlyMode: true })), false);
  });

  it("returns true for a standalone saved bookmark when no cloud node entry exists", () => {
    assert.equal(
      shouldAutoConnectForPortMapping(makeInput({ cloudNode: null, hasBookmark: true })),
      true
    );
    assert.equal(
      shouldAutoConnectForPortMapping(makeInput({ cloudNode: null, hasBookmark: false })),
      false
    );
  });

  it("returns false when autoConnectIfOnline is false/omitted or deviceId is empty", () => {
    assert.equal(
      shouldAutoConnectForPortMapping(makeInput({ autoConnectIfOnline: false })),
      false
    );
    assert.equal(
      shouldAutoConnectForPortMapping(makeInput({ autoConnectIfOnline: undefined })),
      false
    );
    assert.equal(shouldAutoConnectForPortMapping(makeInput({ deviceId: "   " })), false);
  });
});

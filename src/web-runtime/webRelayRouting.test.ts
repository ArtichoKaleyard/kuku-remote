interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): asserts value;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import type { SelfHostedRelayNode } from "../types/remote";
import {
  buildSelfHostedBridgeHostRelayUrl,
  deriveDeterministicPeerCode,
  isDeterministicBridgeRejectionError,
  resolveActiveWebSelfHostedRelayFromParts,
  resolveWebPeerConnectPlan,
  WEB_OFFICIAL_RELAY_OVERRIDE_ID,
} from "./webRelayRouting.ts";

function sampleNode(overrides: Partial<SelfHostedRelayNode> = {}): SelfHostedRelayNode {
  return {
    id: "sh-1",
    name: "Office Relay",
    ws_url: "wss://relay.example.com:17690",
    https_url: "https://relay.example.com:17690",
    connection_mode: "auto",
    link_mode: "auto",
    access_token: "secret-key-1234",
    server_pubkey_hex: null,
    ...overrides,
  };
}

await describe("webRelayRouting", async () => {
  await it("returns null when saved self-hosted relay list is empty", () => {
    const resolved = resolveActiveWebSelfHostedRelayFromParts([], null, null, null);
    assert.equal(resolved, null);
  });

  await it("honors __official__ override even when saved nodes are configured", () => {
    assert.equal(
      resolveActiveWebSelfHostedRelayFromParts(
        [sampleNode()],
        null,
        WEB_OFFICIAL_RELAY_OVERRIDE_ID,
        null
      ),
      null
    );
    assert.equal(
      resolveActiveWebSelfHostedRelayFromParts(
        [sampleNode()],
        null,
        null,
        WEB_OFFICIAL_RELAY_OVERRIDE_ID
      ),
      null
    );
  });

  await it("maps legacy private-cloud preference and selects keyed saved nodes by default", () => {
    const node = sampleNode();
    const mappedLegacy = resolveActiveWebSelfHostedRelayFromParts(
      [node],
      null,
      "private-cloud",
      null
    );
    assert.equal(mappedLegacy?.id, "sh-1");

    const defaultSaved = resolveActiveWebSelfHostedRelayFromParts(
      [sampleNode({ id: "sh-nokey", access_token: null }), node],
      null,
      null,
      null
    );
    assert.equal(defaultSaved?.id, "sh-1");

    const explicitId = resolveActiveWebSelfHostedRelayFromParts(
      [sampleNode({ id: "sh-nokey", access_token: null }), node],
      null,
      "sh-nokey",
      null
    );
    assert.equal(explicitId?.id, "sh-nokey");
  });

  await it("builds bare host relay URL without duplicate role/token query params", () => {
    const url = buildSelfHostedBridgeHostRelayUrl(
      "wss://relay.example.com:17690///",
      "web-1234-abcd"
    );
    assert.equal(url, "wss://relay.example.com:17690/v1/relay/web-1234-abcd");
    assert.ok(!url.includes("?"));
    assert.ok(!url.includes("role="));
    assert.ok(!url.includes("token="));
  });

  await it("identifies deterministic HTTP bridge rejections vs transient errors", () => {
    assert.equal(
      isDeterministicBridgeRejectionError("target device is offline on signaling"),
      true
    );
    assert.equal(
      isDeterministicBridgeRejectionError("plan does not allow self-hosted relay"),
      true
    );
    assert.equal(isDeterministicBridgeRejectionError("target_hosting_disabled: ..."), true);
    assert.equal(isDeterministicBridgeRejectionError("HTTP 403"), true);
    assert.equal(isDeterministicBridgeRejectionError("HTTP 503"), true);
    assert.equal(isDeterministicBridgeRejectionError("Failed to fetch"), false);
  });

  await it("derives 9-digit numeric peer code matching Rust derive_peer_code", async () => {
    const code = await deriveDeterministicPeerCode(
      "web-18187b11-2346-4b83-b346-7fddd3d3599e"
    );
    assert.equal(code.length, 9);
    assert.ok(/^\d{9}$/.test(code), `expected 9 digits, got ${code}`);
    const again = await deriveDeterministicPeerCode(
      "  web-18187b11-2346-4b83-b346-7fddd3d3599e  "
    );
    assert.equal(again, code);
  });

  await it("resolves Web Peer ID connect plans across signed-in, private-relay, and unauthenticated states", () => {
    const emptyPlan = resolveWebPeerConnectPlan({
      rawPeerId: "   ",
      selfDeviceId: "web-self",
      selfPeerCode: "111222333",
      signedIn: false,
      privateCloud: null,
      savedRelays: [],
    });
    assert.equal(emptyPlan.kind, "error");
    if (emptyPlan.kind === "error") {
      assert.equal(emptyPlan.code, "PEER_ID_REQUIRED");
    }

    const selfPlan = resolveWebPeerConnectPlan({
      rawPeerId: "111 222 333",
      selfDeviceId: "web-self",
      selfPeerCode: "111222333",
      signedIn: true,
      privateCloud: null,
      savedRelays: [],
    });
    assert.equal(selfPlan.kind, "error");
    if (selfPlan.kind === "error") {
      assert.equal(selfPlan.code, "SELF_CONNECTION_FORBIDDEN");
    }

    const signedInNoPrivate = resolveWebPeerConnectPlan({
      rawPeerId: "384 920 174",
      selfDeviceId: "web-self",
      selfPeerCode: "111222333",
      signedIn: true,
      privateCloud: null,
      savedRelays: [],
    });
    assert.equal(signedInNoPrivate.kind, "official_then_optional_private");
    if (signedInNoPrivate.kind === "official_then_optional_private") {
      assert.equal(signedInNoPrivate.lookupKey, "384920174");
      assert.equal(signedInNoPrivate.fallbackRelay, null);
    }

    const signedInWithSaved = resolveWebPeerConnectPlan({
      rawPeerId: "384 920 174",
      selfDeviceId: "web-self",
      selfPeerCode: "111222333",
      signedIn: true,
      privateCloud: null,
      savedRelays: [sampleNode({ ws_url: "wss://relay.home.example:17690", access_token: "key-12345" })],
    });
    assert.equal(signedInWithSaved.kind, "official_then_optional_private");
    if (signedInWithSaved.kind === "official_then_optional_private") {
      assert.equal(signedInWithSaved.fallbackRelay?.wsUrl, "wss://relay.home.example:17690");
    }

    const unauthNoRelay = resolveWebPeerConnectPlan({
      rawPeerId: "384 920 174",
      selfDeviceId: "web-self",
      selfPeerCode: "111222333",
      signedIn: false,
      privateCloud: null,
      savedRelays: [],
    });
    assert.equal(unauthNoRelay.kind, "error");
    if (unauthNoRelay.kind === "error") {
      assert.equal(unauthNoRelay.code, "PEER_CONNECT_LOGIN_OR_RELAY_REQUIRED");
    }

    const unauthWithSavedRelay = resolveWebPeerConnectPlan({
      rawPeerId: "384 920 174",
      selfDeviceId: "web-self",
      selfPeerCode: "111222333",
      signedIn: false,
      privateCloud: null,
      savedRelays: [sampleNode()],
    });
    assert.equal(unauthWithSavedRelay.kind, "private_relay");
    if (unauthWithSavedRelay.kind === "private_relay") {
      assert.equal(unauthWithSavedRelay.roomId, "384920174");
      assert.equal(unauthWithSavedRelay.wsUrl, "wss://relay.example.com:17690");
      assert.equal(unauthWithSavedRelay.accessToken, "secret-key-1234");
    }
  });
});

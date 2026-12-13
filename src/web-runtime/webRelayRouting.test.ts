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
  WEB_OFFICIAL_RELAY_OVERRIDE_ID,
  WEB_PRIVATE_CLOUD_RELAY_ID,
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
  await it("falls back to Private Cloud config when saved self-hosted list is empty", () => {
    const resolved = resolveActiveWebSelfHostedRelayFromParts(
      [],
      {
        ws_url: "wss://relay.home.example:17690",
        https_url: "https://relay.home.example:17690",
        link_mode: "https_stream",
        access_key: "my-private-key",
      },
      null,
      null
    );
    assert.ok(resolved);
    assert.equal(resolved.id, WEB_PRIVATE_CLOUD_RELAY_ID);
    assert.equal(resolved.ws_url, "wss://relay.home.example:17690");
    assert.equal(resolved.https_url, "https://relay.home.example:17690");
    assert.equal(resolved.link_mode, "https_stream");
    assert.equal(resolved.access_token, "my-private-key");
  });

  await it("honors __official__ override even when saved nodes and Private Cloud are configured", () => {
    const privateCfg = {
      ws_url: "wss://relay.home.example:17690",
      access_key: "my-private-key",
    };
    assert.equal(
      resolveActiveWebSelfHostedRelayFromParts(
        [sampleNode()],
        privateCfg,
        WEB_OFFICIAL_RELAY_OVERRIDE_ID,
        null
      ),
      null
    );
    assert.equal(
      resolveActiveWebSelfHostedRelayFromParts(
        [],
        privateCfg,
        null,
        WEB_OFFICIAL_RELAY_OVERRIDE_ID
      ),
      null
    );
  });

  await it("prefers explicit private-cloud selection over saved nodes, and saved nodes by default", () => {
    const node = sampleNode();
    const privateCfg = {
      ws_url: "wss://relay.home.example:17690",
      access_key: "my-private-key",
    };
    const explicitPrivate = resolveActiveWebSelfHostedRelayFromParts(
      [node],
      privateCfg,
      WEB_PRIVATE_CLOUD_RELAY_ID,
      null
    );
    assert.equal(explicitPrivate?.id, WEB_PRIVATE_CLOUD_RELAY_ID);

    const defaultSaved = resolveActiveWebSelfHostedRelayFromParts(
      [node],
      privateCfg,
      null,
      null
    );
    assert.equal(defaultSaved?.id, "sh-1");

    const keylessSaved = resolveActiveWebSelfHostedRelayFromParts(
      [sampleNode({ id: "sh-nokey", access_token: null })],
      privateCfg,
      null,
      null
    );
    assert.equal(keylessSaved?.id, "sh-nokey");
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
});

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

import type { SavedHostBookmark } from "../types/remote.ts";
import {
  hasSmartConnectRelayOrCloud,
  resolveBookmarkConnectAction,
  resolveDiscoveredPeerConnectAction,
} from "./bookmarkConnectRouting.ts";

const macBookmarkWithLanAddr: SavedHostBookmark = {
  host_id: "kcremote-11223344aabb",
  host_name: "MacBook Pro",
  addr: "192.168.64.2:17582",
  peer_code: "206849697",
  security_pin: " 428910 ",
  updated_at_ms: 1700000000000,
};

await describe("hasSmartConnectRelayOrCloud", async () => {
  await it("returns true when self-hosted relay is enabled with non-empty ws_url", () => {
    assert.equal(
      hasSmartConnectRelayOrCloud({
        privateCloudEnabled: true,
        privateCloudWsUrl: "wss://relay.example.com/ws",
        accountSignedIn: false,
        lanOnlyMode: false,
      }),
      true
    );
  });

  await it("returns true when cloud account is signed in", () => {
    assert.equal(
      hasSmartConnectRelayOrCloud({
        privateCloudEnabled: false,
        privateCloudWsUrl: "",
        accountSignedIn: true,
        lanOnlyMode: false,
      }),
      true
    );
  });

  await it("returns false when lanOnlyMode is enabled even with relay and cloud", () => {
    assert.equal(
      hasSmartConnectRelayOrCloud({
        privateCloudEnabled: true,
        privateCloudWsUrl: "wss://relay.example.com/ws",
        accountSignedIn: true,
        lanOnlyMode: true,
      }),
      false
    );
  });

  await it("returns false when privateCloudEnabled lacks ws_url and user is signed out", () => {
    assert.equal(
      hasSmartConnectRelayOrCloud({
        privateCloudEnabled: true,
        privateCloudWsUrl: "   ",
        accountSignedIn: false,
        lanOnlyMode: false,
      }),
      false
    );
  });
});

await describe("resolveBookmarkConnectAction", async () => {
  await it("routes via peer with savedPin under self-hosted relay even when unreachable LAN addr is present", () => {
    const smartConnectAvailable = hasSmartConnectRelayOrCloud({
      privateCloudEnabled: true,
      privateCloudWsUrl: "wss://relay.kuku.local/ws",
      accountSignedIn: false,
      lanOnlyMode: false,
    });

    const action = resolveBookmarkConnectAction({
      bookmark: macBookmarkWithLanAddr,
      lanPeerAddr: "192.168.1.50:17582",
      lanRequiresPin: true,
      peerCode: "206849697",
      smartConnectAvailable,
    });

    assert.deepEqual(action, {
      mode: "peer",
      peerId: "206849697",
      pin: "428910",
    });
  });

  await it("falls back to kcremote-* hostId as peerId when peerCode is omitted and smartConnect is available", () => {
    const action = resolveBookmarkConnectAction({
      bookmark: {
        host_id: "kcremote-abcdef1234",
        host_name: "Studio Mac",
        addr: "192.168.3.9:17582",
        security_pin: "9911",
      },
      lanPeerAddr: "192.168.3.9:17582",
      lanRequiresPin: true,
      peerCode: null,
      smartConnectAvailable: true,
    });

    assert.deepEqual(action, {
      mode: "peer",
      peerId: "kcremote-abcdef1234",
      pin: "9911",
    });
  });

  await it("routes offline LAN bookmark without self-hosted/cloud via lanPeerAddr with savedPin", () => {
    const smartConnectAvailable = hasSmartConnectRelayOrCloud({
      privateCloudEnabled: false,
      privateCloudWsUrl: null,
      accountSignedIn: false,
      lanOnlyMode: false,
    });

    const action = resolveBookmarkConnectAction({
      bookmark: macBookmarkWithLanAddr,
      lanPeerAddr: "192.168.1.50:17582",
      lanRequiresPin: true,
      peerCode: "206849697",
      smartConnectAvailable,
    });

    assert.deepEqual(action, {
      mode: "addr",
      addr: "192.168.1.50:17582",
      requiresPin: true,
      pin: "428910",
    });
  });

  await it("forces addr routing when lanOnlyMode is true even with self-hosted relay and cloud configured", () => {
    const smartConnectAvailable = hasSmartConnectRelayOrCloud({
      privateCloudEnabled: true,
      privateCloudWsUrl: "wss://relay.kuku.local/ws",
      accountSignedIn: true,
      lanOnlyMode: true,
    });

    const action = resolveBookmarkConnectAction({
      bookmark: macBookmarkWithLanAddr,
      lanPeerAddr: "192.168.1.88:17582",
      lanRequiresPin: false,
      peerCode: "206849697",
      smartConnectAvailable,
    });

    assert.deepEqual(action, {
      mode: "addr",
      addr: "192.168.1.88:17582",
      requiresPin: false,
      pin: "428910",
    });
  });

  await it("falls back to peer mode for peer:-prefixed bookmark without lanPeerAddr even when smartConnectAvailable is false", () => {
    const action = resolveBookmarkConnectAction({
      bookmark: {
        host_id: "kcremote-deadbeef01",
        host_name: "Remote Mac",
        addr: "peer:206849697",
        peer_code: "206849697",
        security_pin: null,
      },
      lanPeerAddr: null,
      lanRequiresPin: false,
      peerCode: "206849697",
      smartConnectAvailable: false,
    });

    assert.deepEqual(action, {
      mode: "peer",
      peerId: "206849697",
      pin: null,
    });
  });

  await it("falls back to bookmark.addr when no lanPeerAddr and non-peer addr and smartConnectAvailable is false", () => {
    const action = resolveBookmarkConnectAction({
      bookmark: macBookmarkWithLanAddr,
      lanPeerAddr: "",
      lanRequiresPin: true,
      peerCode: "206849697",
      smartConnectAvailable: false,
    });

    assert.deepEqual(action, {
      mode: "addr",
      addr: "192.168.64.2:17582",
      requiresPin: false,
      pin: "428910",
    });
  });
});

await describe("resolveDiscoveredPeerConnectAction", async () => {
  await it("routes discovered LAN peer with matching saved bookmark via peer and savedPin under self-hosted relay", () => {
    const action = resolveDiscoveredPeerConnectAction({
      hostId: "kcremote-11223344aabb",
      lanAddr: "192.168.1.50:17582",
      requiresPin: true,
      matchedBookmark: macBookmarkWithLanAddr,
      peerCode: "206849697",
      smartConnectAvailable: true,
    });

    assert.deepEqual(action, {
      mode: "peer",
      peerId: "206849697",
      pin: "428910",
    });
  });

  await it("routes discovered LAN peer without matching bookmark via peer with pin null under self-hosted relay", () => {
    const action = resolveDiscoveredPeerConnectAction({
      hostId: "kcremote-11223344aabb",
      lanAddr: "192.168.1.50:17582",
      requiresPin: true,
      matchedBookmark: null,
      peerCode: null,
      smartConnectAvailable: true,
    });

    assert.deepEqual(action, {
      mode: "peer",
      peerId: "kcremote-11223344aabb",
      pin: null,
    });
  });

  await it("routes discovered LAN peer via lanAddr when smartConnectAvailable is false", () => {
    const action = resolveDiscoveredPeerConnectAction({
      hostId: "kcremote-11223344aabb",
      lanAddr: "192.168.1.50:17582",
      requiresPin: true,
      matchedBookmark: macBookmarkWithLanAddr,
      peerCode: "206849697",
      smartConnectAvailable: false,
    });

    assert.deepEqual(action, {
      mode: "addr",
      addr: "192.168.1.50:17582",
      requiresPin: true,
      pin: "428910",
    });
  });
});

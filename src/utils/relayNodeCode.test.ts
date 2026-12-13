interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): asserts value;
  rejects(
    block: (() => Promise<unknown>) | Promise<unknown>,
    error?: RegExp | ((err: unknown) => boolean),
    message?: string
  ): Promise<void>;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import type { SelfHostedRelayNode } from "../types/remote.ts";
import {
  base64UrlToBytes,
  bytesToBase64UrlNoPad,
  decodeRelayBundleCode,
  encodeRelayBundleCode,
  encodeRelayQuickCode,
  isEncryptedRelayBundleCode,
  isRelayBundleCode,
  mergeSelfHostedRelayLists,
  parseFallbackConsentError,
  RELAY_BUNDLE_PBKDF2_ITERS,
  RELAY_BUNDLE_VERSION_BYTE,
  RELAY_CODE_ENC1_PREFIX,
  upsertImportedRelayNodes,
} from "./relayNodeCode.ts";

const SAMPLE_NODES: SelfHostedRelayNode[] = [
  {
    id: "sh-tokyo-01",
    name: "\u4e1c\u4eac\u81ea\u5efa VPS",
    ws_url: "wss://relay-tyo.example.com:17690",
    https_url: "https://relay-tyo.example.com:17690",
    connection_mode: "auto",
    link_mode: "auto",
    access_token: "kuku_7f8e9a0b1c2d3e4f",
    server_pubkey_hex: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    updated_at_ms: 1765500000123,
  },
  {
    id: "sh-office-02",
    name: "Office Strict Relay",
    ws_url: "ws://10.20.30.40:17690",
    https_url: "http://10.20.30.40:17690",
    connection_mode: "relay_only",
    link_mode: "https_stream",
    access_token: "kuku_strict_secret_token",
    server_pubkey_hex: null,
    updated_at_ms: 1765500000456,
  },
];

describe("relayNodeCode v1 & enc1 WebCrypto bundle codec", () => {
  it("roundtrips v1 quick code synchronously and asynchronously", async () => {
    const quick = encodeRelayQuickCode(SAMPLE_NODES);
    assert.ok(quick.startsWith("kuku-relay://v1/"));
    assert.equal(isRelayBundleCode(quick), true);
    assert.equal(isEncryptedRelayBundleCode(quick), false);

    const asyncQuick = await encodeRelayBundleCode(SAMPLE_NODES, "   ");
    assert.equal(asyncQuick, quick);

    const decoded = await decodeRelayBundleCode(quick);
    assert.equal(decoded.length, 2);
    assert.deepEqual(decoded, SAMPLE_NODES);
  });

  it("encrypts and decrypts enc1 AES-256-GCM envelope with exact binary header layout", async () => {
    const code = await encodeRelayBundleCode(SAMPLE_NODES, "  My-Super-Secret-Pass!  ");
    assert.ok(code.startsWith(RELAY_CODE_ENC1_PREFIX));
    assert.equal(isRelayBundleCode(code), true);
    assert.equal(isEncryptedRelayBundleCode(code), true);

    // Verify exact byte-for-byte binary header: [0]=0x01, [1..5]=u32 BE 210000, [5..21]=16B salt, [21..33]=12B iv
    const rawEnvelope = base64UrlToBytes(code.slice(RELAY_CODE_ENC1_PREFIX.length));
    assert.ok(rawEnvelope.byteLength >= 49);
    assert.equal(rawEnvelope[0], RELAY_BUNDLE_VERSION_BYTE);
    const dv = new DataView(rawEnvelope.buffer, rawEnvelope.byteOffset, rawEnvelope.byteLength);
    assert.equal(dv.getUint32(1, false), RELAY_BUNDLE_PBKDF2_ITERS);

    const decoded = await decodeRelayBundleCode(code, "My-Super-Secret-Pass!");
    assert.deepEqual(decoded, SAMPLE_NODES);
  });

  it("rejects enc1 when passphrase is missing or wrong, and rejects out-of-bounds KDF iterations", async () => {
    const code = await encodeRelayBundleCode(SAMPLE_NODES, "CorrectHorseBatteryStaple");

    await assert.rejects(
      () => decodeRelayBundleCode(code),
      /RELAY_CODE_PASSPHRASE_REQUIRED/
    );
    await assert.rejects(
      () => decodeRelayBundleCode(code, "   "),
      /RELAY_CODE_PASSPHRASE_REQUIRED/
    );
    await assert.rejects(
      () => decodeRelayBundleCode(code, "WrongPassphrase123"),
      /RELAY_CODE_DECRYPT_FAILED/
    );

    // Tamper iteration count below 10000
    const tampered = base64UrlToBytes(code.slice(RELAY_CODE_ENC1_PREFIX.length));
    new DataView(tampered.buffer, tampered.byteOffset, tampered.byteLength).setUint32(1, 500, false);
    const badIterCode = `${RELAY_CODE_ENC1_PREFIX}${bytesToBase64UrlNoPad(tampered)}`;
    await assert.rejects(
      () => decodeRelayBundleCode(badIterCode, "CorrectHorseBatteryStaple"),
      /RELAY_CODE_INVALID_KDF_ITERS/
    );
  });

  it("handles multi-line terminal wrapping and arbitrary whitespace on paste", async () => {
    const enc = await encodeRelayBundleCode([SAMPLE_NODES[0]], "wrap-pass-2026");
    const wrapped = `  \n  ${enc.slice(0, 24)}\r\n   ${enc.slice(24, 58)} \t\n ${enc.slice(58)}  \n `;
    assert.equal(isRelayBundleCode(wrapped), true);
    assert.equal(isEncryptedRelayBundleCode(wrapped), true);

    const decoded = await decodeRelayBundleCode(wrapped, "wrap-pass-2026");
    assert.equal(decoded.length, 1);
    assert.deepEqual(decoded[0], SAMPLE_NODES[0]);
  });

  it("upserts imported nodes by id or normalized ws_url while preserving local token if incoming has none", () => {
    const existing: SelfHostedRelayNode[] = [SAMPLE_NODES[0]];
    const metadataOnlyIncoming: SelfHostedRelayNode[] = [
      {
        id: "different-id-same-url",
        name: "Renamed Tokyo Relay",
        ws_url: "wss://relay-tyo.example.com:17690/",
        connection_mode: "relay_only",
        access_token: null,
        updated_at_ms: 1765500009999,
      },
      SAMPLE_NODES[1],
    ];
    const merged = upsertImportedRelayNodes(existing, metadataOnlyIncoming);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].id, "sh-tokyo-01");
    assert.equal(merged[0].name, "Renamed Tokyo Relay");
    assert.equal(merged[0].connection_mode, "relay_only");
    assert.equal(merged[0].access_token, "kuku_7f8e9a0b1c2d3e4f");
    assert.equal(merged[1].id, "sh-office-02");
  });

  it("parses SELF_HOSTED_RELAY_FALLBACK_CONSENT_REQUIRED errors cleanly", () => {
    assert.equal(parseFallbackConsentError("Network timeout"), null);
    assert.deepEqual(
      parseFallbackConsentError(
        new Error(
          "Error: SELF_HOSTED_RELAY_FALLBACK_CONSENT_REQUIRED|Tokyo VPS|dial tcp 203.0.113.10:17690: i/o timeout"
        )
      ),
      {
        relayName: "Tokyo VPS",
        detail: "dial tcp 203.0.113.10:17690: i/o timeout",
      }
    );
    assert.deepEqual(
      parseFallbackConsentError(
        "SELF_HOSTED_RELAY_FALLBACK_CONSENT_REQUIRED|Office Relay|ws://10.0.0.2:17690 | HTTP 502"
      ),
      {
        relayName: "Office Relay",
        detail: "ws://10.0.0.2:17690 | HTTP 502",
      }
    );
  });

  it("merges multi-device relay lists with LWW timestamps, tombstones, and metadata_only local key preservation", () => {
    const local: SelfHostedRelayNode[] = [
      { ...SAMPLE_NODES[0], updated_at_ms: 1000 },
      { ...SAMPLE_NODES[1], updated_at_ms: 2000 },
    ];
    const remoteMetadataOnly: SelfHostedRelayNode[] = [
      {
        id: "sh-tokyo-01",
        name: "Tokyo Updated Label",
        ws_url: "wss://relay-tyo.example.com:17690",
        connection_mode: "relay_only",
        link_mode: "auto",
        access_token: null,
        updated_at_ms: 3000,
      },
      {
        id: "sh-new-03",
        name: "Frankfurt Relay",
        ws_url: "wss://fra.example.com:17690",
        connection_mode: "auto",
        link_mode: "auto",
        access_token: null,
        updated_at_ms: 4000,
      },
    ];
    const tombstones = { "sh-office-02": 2500 };

    const { merged, changedLocal } = mergeSelfHostedRelayLists(
      local,
      remoteMetadataOnly,
      tombstones
    );
    assert.equal(changedLocal, true);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].id, "sh-tokyo-01");
    assert.equal(merged[0].name, "Tokyo Updated Label");
    assert.equal(merged[0].connection_mode, "relay_only");
    assert.equal(merged[0].access_token, "kuku_7f8e9a0b1c2d3e4f");
    assert.equal(merged[1].id, "sh-new-03");
    assert.equal(merged[1].access_token, null);
  });
});

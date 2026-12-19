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
  extractSshHostHintFromEndpoints,
  isE2eeSyncInitRequiredError,
  isE2eeSyncUnlockRequiredError,
  parseSshHostKeyError,
  parseSshQuickTarget,
} from "./sshFallbackError.ts";
import { localizeRemoteError } from "./errorLocalizer.ts";

await describe("sshFallbackError utilities", async () => {
  await it("parses TOFU untrusted host key errors", () => {
    const parsed = parseSshHostKeyError(
      "Error: SSH_HOST_KEY_UNTRUSTED|fingerprint=SHA256:abc123|algo=ssh-ed25519"
    );
    assert.deepEqual(parsed, {
      kind: "untrusted",
      fingerprint: "SHA256:abc123",
      algo: "ssh-ed25519",
    });
  });

  await it("parses changed host key errors", () => {
    const parsed = parseSshHostKeyError(
      "SSH_HOST_KEY_CHANGED|expected=SHA256:old|actual=SHA256:new|algo=ecdsa-sha2-nistp256"
    );
    assert.deepEqual(parsed, {
      kind: "changed",
      expected: "SHA256:old",
      actual: "SHA256:new",
      algo: "ecdsa-sha2-nistp256",
    });
  });

  await it("returns null for unrelated errors", () => {
    assert.equal(parseSshHostKeyError("SSH_AUTH_FAILED: bad password"), null);
  });

  await it("detects E2EE sync init and unlock required errors", () => {
    assert.equal(isE2eeSyncInitRequiredError("E2EE_SYNC_INIT_REQUIRED: setup"), true);
    assert.equal(isE2eeSyncUnlockRequiredError("E2EE_SYNC_UNLOCK_REQUIRED: enter"), true);
    assert.equal(isE2eeSyncInitRequiredError("other"), false);
  });

  await it("extracts clean host IP hints from mixed endpoint strings", () => {
    assert.equal(
      extractSshHostHintFromEndpoints(["peer:123456", "127.0.0.1:17582", "192.168.1.50:17582"]),
      "192.168.1.50"
    );
    assert.equal(
      extractSshHostHintFromEndpoints(["ws://[2001:db8::1]:17582/krp"]),
      "2001:db8::1"
    );
    assert.equal(
      extractSshHostHintFromEndpoints(["wss://host.example.com:443/ws"]),
      "host.example.com"
    );
  });

  await it("parses pasted SSH quick targets accurately", () => {
    assert.deepEqual(parseSshQuickTarget("ops@192.168.1.20:2222"), {
      host: "192.168.1.20",
      port: 2222,
      username: "ops",
    });
    assert.deepEqual(parseSshQuickTarget("ssh://root@[2001:db8::1]:2200/shell"), {
      host: "2001:db8::1",
      port: 2200,
      username: "root",
    });
    assert.deepEqual(parseSshQuickTarget("10.0.0.8:2222"), {
      host: "10.0.0.8",
      port: 2222,
    });
    assert.equal(parseSshQuickTarget("192.168.1.20"), null);
    assert.equal(parseSshQuickTarget("not valid input"), null);
    assert.equal(parseSshQuickTarget("192.168.1.20:99999"), null);
  });

  await it("localizes SSH and E2EE sync error codes", () => {
    const t = (key: string) => `[${key}]`;
    assert.equal(
      localizeRemoteError("SSH_CONNECT_TIMEOUT: timed out", t),
      "[sshFallback.errConnectTimeout]"
    );
    assert.equal(
      localizeRemoteError("SSH_AUTH_FAILED: bad password", t),
      "[sshFallback.errAuthFailed]"
    );
    assert.equal(
      localizeRemoteError("SSH_KEY_INVALID: bad passphrase", t),
      "[sshFallback.errKeyInvalid]"
    );
    assert.equal(
      localizeRemoteError("SSH_SESSION_LIMIT: max 16", t),
      "[sshFallback.errSessionLimit]"
    );
    assert.equal(
      localizeRemoteError("E2EE_SYNC_UNLOCK_REQUIRED: locked", t),
      "[sshFallback.errSyncUnlockRequired]"
    );
    assert.equal(
      localizeRemoteError("SSH_CONFIG_INVALID: password authentication requires a password", t),
      "[sshFallback.errPasswordRequired]"
    );
  });
});

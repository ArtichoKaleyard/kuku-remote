import type { SelfHostedRelayNode } from "../types/remote";

export const WEB_OFFICIAL_RELAY_OVERRIDE_ID = "__official__";

/**
 * Resolves the active self-hosted relay for a Web Remote cloud session, matching desktop Rust's
 * `resolve_preferred_self_hosted_relay_from_parts`:
 * 1. Explicit `"__official__"` override -> `null` (force official relay)
 * 2. Explicit matching saved node id (legacy `"private-cloud"` maps to first enabled saved node)
 * 3. Saved preference `"__official__"` -> `null`, else matching saved node id
 * 4. First saved node with non-empty `access_token`, else first saved node.
 */
export function resolveActiveWebSelfHostedRelayFromParts(
  savedNodes: SelfHostedRelayNode[],
  _legacyPrivateCloud: unknown,
  explicitSelfHostedRelayId: string | null | undefined,
  preferredSelfHostedRelayId: string | null | undefined
): SelfHostedRelayNode | null {
  const pickDefault = (): SelfHostedRelayNode | null =>
    savedNodes.find((n) => Boolean(n.access_token && n.access_token.trim())) ??
    savedNodes[0] ??
    null;

  const explicit = (explicitSelfHostedRelayId ?? "").trim();
  if (explicit === WEB_OFFICIAL_RELAY_OVERRIDE_ID) {
    return null;
  }
  if (explicit) {
    if (explicit === "private-cloud") {
      return pickDefault();
    }
    const matched = savedNodes.find((n) => n.id === explicit);
    if (matched) return matched;
  }

  const prefId = (preferredSelfHostedRelayId ?? "").trim();
  if (prefId === WEB_OFFICIAL_RELAY_OVERRIDE_ID) {
    return null;
  }
  if (prefId && prefId !== "private-cloud") {
    const matchedPref = savedNodes.find((n) => n.id === prefId);
    if (matchedPref) return matchedPref;
  }

  return pickDefault();
}

/**
 * Builds the bare `relay_ws_url` sent in `/v1/mesh/relay/self-hosted-bridge`.
 * Must NOT contain `?role=host&token=...`, because the controlled host appends `role=host&token=...`
 * from `host_token` on receipt of `SignalEnvelope::RelayOpen`.
 */
export function buildSelfHostedBridgeHostRelayUrl(
  wsOriginUrl: string,
  sessionId: string
): string {
  const cleanOrigin = wsOriginUrl.trim().replace(/\/+$/, "");
  return `${cleanOrigin}/v1/relay/${encodeURIComponent(sessionId)}`;
}

/**
 * Returns true when `/v1/mesh/relay/self-hosted-bridge` failed deterministically (plan/offline/auth/
 * hosting disabled) and must surface immediately instead of being swallowed by WS fallback.
 */
export function isDeterministicBridgeRejectionError(errMsg: string): boolean {
  return /target_hosting_disabled|plan does not allow self-hosted relay|self_hosted_denied|target device is offline|target_offline|target device not in user mesh|unauthorized|HTTP 401|HTTP 403|HTTP 409|HTTP 503/i.test(
    errMsg
  );
}

/**
 * Returns true when `raw` is a KuKu Remote Host ID (`kcremote-*`) without whitespace, dots, or
 * port colons, so callers preserve the full ID instead of stripping non-digits.
 */
export function isHostDeviceId(raw: string): boolean {
  return /^kcremote-[a-z0-9_-]+$/i.test(raw.trim());
}

/**
 * Normalizes a 9-digit Peer ID by stripping all non-digit characters (spaces, dashes, etc.).
 */
export function normalizePeerCodeDigits(raw: string): string {
  return raw.replace(/\D/g, "");
}

export type WebPeerConnectPlan =
  | {
      kind: "error";
      code:
        | "PEER_ID_REQUIRED"
        | "SELF_CONNECTION_FORBIDDEN"
        | "PEER_CONNECT_LOGIN_OR_RELAY_REQUIRED";
    }
  | {
      kind: "official_then_optional_private";
      lookupKey: string;
      fallbackRelay: { wsUrl: string; accessToken: string | null } | null;
    }
  | {
      kind: "private_relay";
      roomId: string;
      wsUrl: string;
      accessToken: string | null;
    };

/**
 * Resolves the connection strategy for a 9-digit Peer ID (or raw host ID) in the Web runtime:
 * - Signed-in users resolve via Official Cloud `/v1/mesh/peers/resolve` first, optionally falling
 *   back to a configured self-hosted relay if the target is not in the official mesh.
 * - Unauthenticated users can connect when a saved self-hosted relay is
 *   configured; otherwise return `PEER_CONNECT_LOGIN_OR_RELAY_REQUIRED` for localized UI guidance.
 */
export function resolveWebPeerConnectPlan(opts: {
  rawPeerId: string;
  selfDeviceId: string;
  selfPeerCode: string;
  signedIn: boolean;
  privateCloud?: unknown;
  savedRelays: SelfHostedRelayNode[];
  preferredSelfHostedRelayId?: string | null;
}): WebPeerConnectPlan {
  const rawTrimmed = opts.rawPeerId.trim();
  const isHostId = isHostDeviceId(rawTrimmed);
  const cleanCode = isHostId ? "" : normalizePeerCodeDigits(rawTrimmed);
  if (!rawTrimmed && !cleanCode) {
    return { kind: "error", code: "PEER_ID_REQUIRED" };
  }
  if (
    (cleanCode && cleanCode === opts.selfPeerCode) ||
    rawTrimmed.toLowerCase() === opts.selfDeviceId.trim().toLowerCase()
  ) {
    return { kind: "error", code: "SELF_CONNECTION_FORBIDDEN" };
  }

  const lookupKey = isHostId ? rawTrimmed : cleanCode || rawTrimmed;
  const activeRelay = resolveActiveWebSelfHostedRelayFromParts(
    opts.savedRelays,
    opts.privateCloud,
    null,
    opts.preferredSelfHostedRelayId
  );
  const fallbackRelay = activeRelay
    ? {
        wsUrl: activeRelay.ws_url,
        accessToken: activeRelay.access_token ?? null,
      }
    : null;

  if (opts.signedIn) {
    return {
      kind: "official_then_optional_private",
      lookupKey,
      fallbackRelay,
    };
  }
  if (fallbackRelay) {
    return {
      kind: "private_relay",
      roomId: lookupKey,
      wsUrl: fallbackRelay.wsUrl,
      accessToken: fallbackRelay.accessToken,
    };
  }
  return {
    kind: "error",
    code: "PEER_CONNECT_LOGIN_OR_RELAY_REQUIRED",
  };
}

/**
 * Derives a deterministic 9-digit numeric Peer ID (`100000000..999999999`) matching
 * `shared/kuku-proto/src/cloud.rs::derive_peer_code` (SHA-256 first 8 bytes LE mod 900_000_000).
 */
export async function deriveDeterministicPeerCode(deviceId: string): Promise<string> {
  const bytes = new TextEncoder().encode(deviceId.trim());
  let val: bigint;
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    const digestBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const view = new DataView(digestBuf);
    val = view.getBigUint64(0, true);
  } else {
    let hash = 0xcbf29ce484222325n;
    const fnvPrime = 0x100000001b3n;
    const mask64 = 0xffffffffffffffffn;
    for (let i = 0; i < bytes.length; i += 1) {
      hash ^= BigInt(bytes[i]);
      hash = (hash * fnvPrime) & mask64;
    }
    val = hash;
  }
  const code = 100_000_000n + (val % 900_000_000n);
  return code.toString().padStart(9, "0");
}

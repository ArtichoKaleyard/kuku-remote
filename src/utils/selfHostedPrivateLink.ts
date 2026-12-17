import type { SelfHostedRelayNode } from "../types/remote";

export type HomePeerIdNoticeState =
  | { kind: "setup" }
  | { kind: "ready" }
  | { kind: "mobile_self_account_only" }
  | { kind: "lan_only" };

/**
 * Resolves the homepage 9-digit Peer ID status notice:
 * - Official mobile packages require same-account sign-in to host connections.
 * - Desktop / unlocked hosts can stand by via Signed-in Official Cloud OR Self-Hosted Relay.
 * - Unsigned desktop without an active Self-Hosted Relay works on LAN only.
 */
export function resolveHomePeerIdNoticeState(opts: {
  hasLocalPeerCode: boolean;
  signedIn: boolean;
  privateCloudEnabled: boolean;
  mobileControllerOnly?: boolean;
  selfHostedNodes?: readonly SelfHostedRelayNode[];
}): HomePeerIdNoticeState {
  if (!opts.hasLocalPeerCode) {
    return { kind: "setup" };
  }
  if (opts.mobileControllerOnly && !opts.signedIn) {
    return { kind: "mobile_self_account_only" };
  }
  if (opts.signedIn || opts.privateCloudEnabled) {
    return { kind: "ready" };
  }
  return { kind: "lan_only" };
}

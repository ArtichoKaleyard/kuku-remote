import type { SavedHostBookmark } from "../types/remote";

export type BookmarkConnectAction =
  | { mode: "peer"; peerId: string; pin: string | null }
  | { mode: "addr"; addr: string; requiresPin: boolean; pin: string | null };

const KCREMOTE_HEX_HOST_ID_RE = /^kcremote-[0-9a-f]{8,}$/i;

export function hasSmartConnectRelayOrCloud(opts: {
  privateCloudEnabled?: boolean;
  privateCloudWsUrl?: string | null;
  accountSignedIn?: boolean;
  lanOnlyMode?: boolean;
}): boolean {
  return (
    !opts.lanOnlyMode &&
    ((Boolean(opts.privateCloudEnabled) && Boolean(opts.privateCloudWsUrl?.trim())) ||
      Boolean(opts.accountSignedIn))
  );
}

export function resolveBookmarkConnectAction(opts: {
  bookmark: SavedHostBookmark;
  lanPeerAddr?: string | null;
  lanRequiresPin?: boolean;
  peerCode?: string | null;
  smartConnectAvailable: boolean;
}): BookmarkConnectAction {
  const cleanPin = opts.bookmark.security_pin?.trim() || null;
  const trimmedHostId = opts.bookmark.host_id.trim();
  const cleanPeer =
    opts.peerCode?.trim() ||
    (KCREMOTE_HEX_HOST_ID_RE.test(trimmedHostId) ? trimmedHostId : "");

  if (opts.smartConnectAvailable && cleanPeer) {
    return { mode: "peer", peerId: cleanPeer, pin: cleanPin };
  }

  const trimmedLanAddr = opts.lanPeerAddr?.trim();
  if (trimmedLanAddr) {
    return {
      mode: "addr",
      addr: trimmedLanAddr,
      requiresPin: Boolean(opts.lanRequiresPin),
      pin: cleanPin,
    };
  }

  const trimmedBookmarkAddr = opts.bookmark.addr.trim();
  if (cleanPeer && (trimmedBookmarkAddr.startsWith("peer:") || !trimmedBookmarkAddr)) {
    return { mode: "peer", peerId: cleanPeer, pin: cleanPin };
  }

  return {
    mode: "addr",
    addr: trimmedBookmarkAddr,
    requiresPin: false,
    pin: cleanPin,
  };
}

export function resolveDiscoveredPeerConnectAction(opts: {
  hostId: string;
  lanAddr: string;
  requiresPin: boolean;
  matchedBookmark?: SavedHostBookmark | null;
  peerCode?: string | null;
  smartConnectAvailable: boolean;
}): BookmarkConnectAction {
  const savedPin = opts.matchedBookmark?.security_pin?.trim() || null;
  const trimmedHostId = opts.hostId.trim();
  const cleanPeer =
    opts.peerCode?.trim() ||
    (KCREMOTE_HEX_HOST_ID_RE.test(trimmedHostId) ? trimmedHostId : "");

  if (opts.smartConnectAvailable && cleanPeer) {
    return { mode: "peer", peerId: cleanPeer, pin: savedPin };
  }

  return {
    mode: "addr",
    addr: opts.lanAddr.trim(),
    requiresPin: Boolean(opts.requiresPin),
    pin: savedPin,
  };
}

import type {
  ConnectedHostView,
  MeshNodeSummary,
  RemoteNodeKind,
} from "../types/remote";

/**
 * Presentation only. These hints must never select a transport, a target or
 * available actions. Use the real capabilities for those decisions.
 */
export const markerLabels = {
  windows: "Windows", macos: "macOS", linux: "Linux", server: "Linux",
  android: "Android", ios: "iOS", ipados: "iPadOS",
  harmony: "HarmonyOS", harmonyPhone: "HarmonyOS", harmonyDesktop: "HarmonyOS",
  vm: "KuKu VM", unknown: "—",
  web: "Web", chrome: "Chrome", firefox: "Firefox", safari: "Safari", edge: "Edge",
} as const;

export type DeviceMarker = keyof typeof markerLabels;
export const isBrowserMarker = (m: DeviceMarker) =>
  m === "web" || m === "chrome" || m === "firefox" || m === "safari" || m === "edge";
export const isHandheldMarker = (m: DeviceMarker) =>
  m === "android" || m === "ios" || m === "ipados" || m === "harmonyPhone" || m === "vm";

export function markerCaption(marker: DeviceMarker, platform: string): string {
  if (isBrowserMarker(marker)) return marker === "web" ? "Web" : "Web · " + markerLabels[marker];
  // Keep version/distro details when supplied. Raw web and kernel aliases
  // should not leak through as a different operating system.
  const os = platform.trim();
  if (marker === "vm" || !os || /^(?:unknown|darwin|win32|win64|ohos)$/i.test(os)) return markerLabels[marker];
  if (os.toLowerCase() === markerLabels[marker].toLowerCase()) return markerLabels[marker];
  return os;
}

// Web controllers report os_platform=web with a compatibility desktop kind.
// Only the generated name in webLocalStorage carries a browser hint. Renames,
// missing metadata and unrecognized browsers must stay generic.
function browserMarker(hint: string): DeviceMarker {
  switch (hint.toLowerCase()) {
    case "chrome": return "chrome";
    case "safari": return "safari";
    case "edge": return "edge";
    case "firefox": return "firefox";
    default: return "web";
  }
}

export function deviceMarker(
  platform: string,
  kind?: RemoteNodeKind,
  reportedName?: string,
): DeviceMarker {
  if (kind === "kuku_vm_instance") return "vm";
  const os = platform.trim().toLowerCase();
  if (os === "web" || os === "browser") {
    const generated = /^KuKu Web \((Chrome|Edge|Safari|Firefox|Browser) · (?:Windows|macOS|Linux|Android|iOS|iPadOS|Web)\)$/i;
    return browserMarker(generated.exec(reportedName ?? "")?.[1] ?? "");
  }
  if (/^(?:chrome|edge|safari|firefox)$/.test(os)) return browserMarker(os);
  // iOS and iPadOS have no dedicated RemoteNodeKind.
  if (/^(?:iphone|ipod|ios)\b/.test(os)) return "ios";
  if (/^(?:ipad|ipados)\b/.test(os)) return "ipados";
  if (kind === "harmony_os_desktop") return "harmonyDesktop";
  if (kind === "harmony_os_mobile") return "harmonyPhone";
  if (/^(?:harmony(?:[ _-]?os)?|ohos|openharmony)\b/.test(os)) return "harmony";
  if (kind === "linux_server") return "server";
  switch (kind) {
    case "mac_os_desktop": return "macos";
    case "windows_desktop": return "windows";
    case "linux_desktop": return "linux";
    case "android_device": return "android";
  }
  // Deliberately do not match a substring like "win" in Darwin, consult
  // navigator.userAgent (the *local* machine), or guess from a display name.
  if (/^(?:darwin|macos|mac(?: os(?: x)?)?|os x)\b/.test(os)) return "macos";
  if (/^(?:windows|win(?:32|64)?)\b/.test(os)) return "windows";
  if (/^android\b/.test(os)) return "android";
  if (/^(?:linux|ubuntu|debian|fedora)\b/.test(os)) return "linux";
  return "unknown";
}

type Source =
  | { kind: "connected"; host: ConnectedHostView; group?: string }
  | { kind: "cloud"; node: MeshNodeSummary; group?: string }
  | { kind: "discovered"; peer: { beacon: { platform: string; host_name: string } } }
  | { kind: "bookmark" };

export function markerForDevice(item: Source): DeviceMarker {
  switch (item.kind) {
    case "bookmark": return "unknown";
    case "discovered": return deviceMarker(item.peer.beacon.platform, undefined, item.peer.beacon.host_name);
    case "connected": {
      if (item.group === "vm") return "vm";
      const host = item.host;
      return deviceMarker(host.host_platform, host.targets[0]?.capabilities.node_kind, host.host_name);
    }
    case "cloud": {
      if (item.group === "vm") return "vm";
      const node = item.node;
      const kind = node.node_kind === "unknown" ? node.targets[0]?.capabilities.node_kind : node.node_kind;
      return deviceMarker(node.os_platform, kind, node.display_name);
    }
  }
}

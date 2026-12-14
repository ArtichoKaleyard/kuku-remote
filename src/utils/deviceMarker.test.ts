import { formatWallPlatformName } from "./screenWallEngine.ts";
import { deviceMarker, markerCaption, markerForDevice, isBrowserMarker, isHandheldMarker } from "./deviceMarker.ts";
import type { MeshNodeSummary } from "../types/remote.ts";

const testModule: string = "node:test";
const assertModule: string = "node:assert/strict";
const { test }: { test(name: string, fn: () => void): void } = await import(testModule);
const { equal }: { equal(a: unknown, b: unknown): void } = await import(assertModule);

test("web platform wins over the compatibility Mac kind; use only generated hints", () => {
  for (const browser of ["Chrome", "Edge", "Safari", "Firefox"]) {
    const name = "KuKu Web (" + browser + " · macOS)";
    const marker = deviceMarker("web", "mac_os_desktop", name);
    equal(marker, browser.toLowerCase());
    equal(isBrowserMarker(marker), true);
    equal(isHandheldMarker(marker), false);
  }
});

test("a renamed browser, unrecognized agent, or a native nickname cannot spoof the platform", () => {
  for (const name of ["Chrome", "Studio (Safari)", "KuKu Web (Browser · Windows)",
    "KuKu Web (Opera · Linux)", "KuKu Web (Firefox · Linux) test", ""]) {
    equal(deviceMarker("Web", "mac_os_desktop", name), "web");
  }
  equal(deviceMarker("linux", "linux_desktop", "KuKu Web (Safari · iOS)"), "linux");
  equal(deviceMarker("unknown", "unknown", "Living room iPhone"), "unknown");
  equal(deviceMarker("Mozilla/5.0 (iPhone; Mac OS X) Chrome/123 Safari/123"), "unknown");
  equal(deviceMarker(""), "unknown");
  equal(markerForDevice({ kind: "bookmark" }), "unknown");
});

test("native desktop, mobile and VM distinctions survive incomplete platform data", () => {
  equal(deviceMarker("Darwin"), "macos");
  equal(deviceMarker("Windows 11"), "windows");
  equal(deviceMarker("Win32"), "windows");
  equal(deviceMarker(" Linux "), "linux");
  equal(deviceMarker("Linux", "linux_server"), "server");
  equal(deviceMarker("linux", "android_device"), "android");
  equal(deviceMarker("Android 16"), "android");
  equal(deviceMarker("iOS", "mac_os_desktop"), "ios");
  equal(deviceMarker("iPadOS"), "ipados");
  equal(deviceMarker("OHOS"), "harmony");
  equal(deviceMarker("HarmonyOS", "harmony_os_mobile"), "harmonyPhone");
  equal(deviceMarker("HarmonyOS", "harmony_os_desktop"), "harmonyDesktop");
  equal(isHandheldMarker("harmonyPhone"), true);
  equal(isHandheldMarker("harmonyDesktop"), false);
  equal(deviceMarker("macos", "kuku_vm_instance"), "vm");
});

test("display adapters are read-only and keep VM targets distinct from their host", () => {
  const node: MeshNodeSummary = {
    user_id: "demo", device_id: "01", node_kind: "mac_os_desktop", os_platform: "web",
    display_name: "KuKu Web (Firefox · Linux)", online: false, krp_port: 0,
    lan_addrs: [], requires_pin: true, targets: [], last_seen_ms: 0,
  };
  const original = JSON.stringify(node);
  equal(markerForDevice({ kind: "cloud", node }), "firefox");
  equal(markerForDevice({ kind: "cloud", node, group: "vm" }), "vm");
  equal(JSON.stringify(node), original);
  equal(markerForDevice({ kind: "discovered", peer: { beacon: {
    platform: "darwin", host_name: "Windows VM",
  } } }), "macos");
});

test("OS descriptions and wall subtitles do not expose capability fallbacks", () => {
  equal(markerCaption("macos", "darwin"), "macOS");
  equal(markerCaption("chrome", "web"), "Web · Chrome");
  equal(markerCaption("windows", "Windows 11"), "Windows 11");
  equal(markerCaption("unknown", ""), "—");
  equal(formatWallPlatformName("web", "macos", "mac_os_desktop"), "Web");
  equal(formatWallPlatformName("Darwin", "windows"), "macOS");
  equal(formatWallPlatformName("iOS", "android"), "iOS");
  equal(formatWallPlatformName("", "android"), "—");
  equal(formatWallPlatformName("macOS", "vm"), "KuKuVM (macOS)");
});

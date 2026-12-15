interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  ok(value: unknown, message?: string): asserts value;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  buildTransferDevicePickerGroups,
  formatTransferTargetDisplayName,
} from "./transferDevicePicker.ts";
import type {
  ConnectedHostView,
  MeshNodeSummary,
  RemoteTargetSummary,
} from "../types/remote.ts";

function makeTarget(id: string, name: string, status = "online"): RemoteTargetSummary {
  return {
    id,
    name,
    status,
    resolution: [1920, 1080],
    refresh_rate: 60,
    android_api: null,
    capabilities: {
      node_kind: "mac_os_desktop",
      media: {
        codecs: ["h264"],
        supports_yuv444: false,
        supports_audio_capture: true,
        max_refresh_rate: 60,
      },
      input: {
        multitouch_slots: 0,
        hid_keyboard: true,
        gamepad: false,
        relative_mouse: true,
        cursor_shape_sync: true,
      },
      transfer: {
        clipboard_sync: true,
        chunked_file_transfer: true,
      },
      android: null,
      terminal: null,
    },
  };
}

function makeHost(hostId: string, hostName: string, targets: RemoteTargetSummary[]): ConnectedHostView {
  return {
    host_id: hostId,
    host_name: hostName,
    host_platform: "macos",
    addr: "192.168.1.2:17582",
    connected: true,
    transport_kind: "direct_p2p",
    is_lan: true,
    rtt_ms: 5,
    policy: {
      plan_id: "free",
      badge_label: "Free",
      max_bound_nodes: 5,
      max_concurrent_streams: 2,
      max_lan_fps: 60,
      max_wan_height_px: 1080,
      max_wan_fps: 60,
      max_stream_bitrate_kbps: 20000,
      relay_rate_limit_kbps: 4000,
      max_desktop_shortcuts: 5,
      max_apk_upload_mb: 100,
      allow_cross_device_sync: true,
    },
    targets,
  };
}

function makeNode(
  deviceId: string,
  displayName: string,
  online: boolean,
  targets: RemoteTargetSummary[] = [],
  osPlatform = "windows",
): MeshNodeSummary {
  return {
    device_id: deviceId,
    user_id: "u1",
    display_name: displayName,
    os_platform: osPlatform,
    node_kind: osPlatform === "macos" ? "mac_os_desktop" : "windows_desktop",
    online,
    krp_port: 17582,
    lan_addrs: [],
    requires_pin: false,
    targets,
    last_seen_ms: 0,
  };
}

void describe("transferDevicePicker", () => {
  void it("deduplicates connected hosts from cloudNodes and marks the active target", () => {
    const t1 = makeTarget("d1", "Display 1");
    const t2 = makeTarget("d2", "Display 2");
    const connectedHost = makeHost("h-conn", "MMM (macOS)", [t1, t2]);
    const cloudNodes: MeshNodeSummary[] = [
      makeNode("h-conn", "MMM (macOS)", true, [t1, t2], "macos"),
      makeNode("n-online", "Office PC", true, [makeTarget("main", "Display 1")]),
      makeNode("n-online-no-targets", "Linux Box", true, [], "linux"),
      makeNode("n-offline", "BLYC040", false, [makeTarget("main", "Display 1", "offline")]),
    ];

    const groups = buildTransferDevicePickerGroups([connectedHost], cloudNodes, connectedHost, t2);
    assert.equal(groups.connected.length, 2);
    assert.equal(groups.connected[0]?.isSelected, false);
    assert.equal(groups.connected[1]?.isSelected, true);

    assert.equal(groups.online.length, 2);
    assert.equal(groups.online[0]?.node.device_id, "n-online");
    assert.equal(groups.online[0]?.targetId, "main");
    assert.equal(groups.online[1]?.node.device_id, "n-online-no-targets");
    assert.equal(groups.online[1]?.targetId, undefined);
    assert.equal(groups.online[1]?.targetName, "linux");

    assert.equal(groups.offline.length, 1);
    assert.equal(groups.offline[0]?.node.device_id, "n-offline");
    assert.equal(groups.offline[0]?.targetId, "main");
    assert.equal(groups.totalCount, 5);
  });

  void it("handles empty host and node lists cleanly", () => {
    const groups = buildTransferDevicePickerGroups([], [], null, null);
    assert.deepEqual(groups, { connected: [], online: [], offline: [], totalCount: 0 });
  });

  void it("formats concise display labels without repeating identical target names", () => {
    assert.equal(formatTransferTargetDisplayName("MMM", "Display 1"), "MMM · Display 1");
    assert.equal(formatTransferTargetDisplayName("MMM", "MMM"), "MMM");
    assert.equal(formatTransferTargetDisplayName("MMM", undefined), "MMM");
  });
});

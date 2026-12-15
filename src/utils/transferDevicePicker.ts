import type {
  ConnectedHostView,
  MeshNodeSummary,
  RemoteTargetSummary,
} from "../types/remote";

export interface ConnectedPickerTargetEntry {
  key: string;
  host: ConnectedHostView;
  target: RemoteTargetSummary;
  isSelected: boolean;
}

export interface OnlinePickerNodeEntry {
  key: string;
  node: MeshNodeSummary;
  targetId?: string;
  targetName?: string;
}

export interface OfflinePickerNodeEntry {
  key: string;
  node: MeshNodeSummary;
  targetId?: string;
  subtitle: string;
}

export interface TransferDevicePickerGroups {
  connected: ConnectedPickerTargetEntry[];
  online: OnlinePickerNodeEntry[];
  offline: OfflinePickerNodeEntry[];
  totalCount: number;
}

/**
 * Formats a concise display label for a host + target pair without duplicating identical names.
 */
export function formatTransferTargetDisplayName(hostName: string, targetName?: string | null): string {
  const host = hostName.trim();
  const target = (targetName ?? "").trim();
  if (!target || target === host) {
    return host || target;
  }
  return host ? `${host} · ${target}` : target;
}

/**
 * Builds deduplicated Connected, Online, and Offline device groups for the unified Transfer / Apps picker.
 */
export function buildTransferDevicePickerGroups(
  hosts: ConnectedHostView[],
  cloudNodes: MeshNodeSummary[],
  activeHost: ConnectedHostView | null,
  activeTarget: RemoteTargetSummary | null,
): TransferDevicePickerGroups {
  const connected: ConnectedPickerTargetEntry[] = [];
  const connectedIds = new Set<string>();

  for (const host of hosts) {
    connectedIds.add(host.host_id);
    for (const target of host.targets) {
      connected.push({
        key: `${host.host_id}::${target.id}`,
        host,
        target,
        isSelected:
          activeHost?.host_id === host.host_id && activeTarget?.id === target.id,
      });
    }
  }

  const online: OnlinePickerNodeEntry[] = [];
  const offline: OfflinePickerNodeEntry[] = [];

  for (const node of cloudNodes) {
    if (connectedIds.has(node.device_id)) {
      continue;
    }
    if (node.online) {
      if (node.targets.length > 0) {
        for (const tg of node.targets) {
          online.push({
            key: `${node.device_id}:${tg.id}`,
            node,
            targetId: tg.id,
            targetName: tg.name,
          });
        }
      } else {
        online.push({
          key: `${node.device_id}:primary`,
          node,
          targetId: undefined,
          targetName: node.os_platform,
        });
      }
    } else {
      offline.push({
        key: `offline:${node.device_id}`,
        node,
        targetId: node.targets[0]?.id,
        subtitle: node.os_platform,
      });
    }
  }

  return {
    connected,
    online,
    offline,
    totalCount: connected.length + online.length + offline.length,
  };
}

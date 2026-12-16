export interface PortMappingAutoConnectInput {
  deviceId: string;
  autoConnectIfOnline?: boolean;
  isWebRuntime: boolean;
  agentOnlyMode: boolean;
  connecting: boolean;
  alreadyConnected: boolean;
  cloudNode?: { online: boolean; krp_port?: number; host_disabled?: boolean } | null;
  hasBookmark: boolean;
}

/**
 * Determines whether opening the Port Mapping panel for `deviceId` from a device
 * action should silently initiate a headless (`dest: "none"`) tunnel connection.
 */
export function shouldAutoConnectForPortMapping(input: PortMappingAutoConnectInput): boolean {
  if (!input.autoConnectIfOnline) return false;
  if (!input.deviceId.trim()) return false;
  if (input.isWebRuntime) return false;
  if (input.agentOnlyMode) return false;
  if (input.connecting) return false;
  if (input.alreadyConnected) return false;
  if (input.cloudNode) {
    const portDisabled =
      typeof input.cloudNode.krp_port === "number" && input.cloudNode.krp_port <= 0;
    return Boolean(input.cloudNode.online && !input.cloudNode.host_disabled && !portDisabled);
  }
  return Boolean(input.hasBookmark);
}

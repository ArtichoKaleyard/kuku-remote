import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { copyTextSafe, remoteApi } from "../api/remote";
import { useI18n } from "../i18n";
import type {
  EphemeralTunnelInfo,
  PortMappingMode,
  PortMappingProbeResult,
  PortMappingRule,
  PortMappingRuleRuntimeView,
  PortMappingRuntimeStatus,
  PortMappingUpsertInput,
} from "../types/remote";
import { formatBytesHuman, formatRateBytesPerSec } from "../utils/deviceMetadata";
import { PortMappingRuleEditorModal } from "./PortMappingRuleEditorModal";

export interface PortMappingDeviceOption {
  id: string;
  name: string;
  online: boolean;
  connected: boolean;
  platformKind?: string;
  supportsPortMapping?: boolean;
  guestBlocked?: boolean;
}

export interface PortMappingPrefillRequest {
  deviceId?: string;
  targetPort?: number;
  name?: string;
}

export interface PortMappingPanelProps {
  open: boolean;
  devices: PortMappingDeviceOption[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  rules: PortMappingRuleRuntimeView[];
  ephemeralTunnels: EphemeralTunnelInfo[];
  isWebRuntime?: boolean;
  isMobilePlatform?: boolean;
  connectingDevice?: boolean;
  onConnectTunnelOnly: (deviceId: string) => void;
  onRefresh: () => void;
  onRulesChanged: () => void;
  onTriggerRemoteUpgrade?: (hostId: string) => void;
  onClose: () => void;
  onShowToast: (msg: string) => void;
  prefillRequest?: PortMappingPrefillRequest | null;
}

const HTTP_LIKE_PORTS = new Set([
  80, 443, 3000, 3001, 4173, 5000, 5173, 8000, 8080, 8081, 8443, 8888, 9000, 11434,
]);

function formatLocalListenAddr(bindIp: string, localPort: number): string {
  const cleanBind = bindIp || "127.0.0.1";
  return cleanBind.includes(":") && !cleanBind.startsWith("[")
    ? `[${cleanBind}]:${localPort}`
    : `${cleanBind}:${localPort}`;
}

function formatTargetAddr(host: string, port: number): string {
  const cleanHost = host || "127.0.0.1";
  return cleanHost.includes(":") && !cleanHost.startsWith("[")
    ? `[${cleanHost}]:${port}`
    : `${cleanHost}:${port}`;
}

function isHttpOpenableRule(rule: PortMappingRule): boolean {
  if (rule.mode !== "tcp") return false;
  return HTTP_LIKE_PORTS.has(rule.local_port) || HTTP_LIKE_PORTS.has(rule.target_port);
}

function buildLocalBrowserUrl(rule: PortMappingRule): string {
  const host = rule.bind_ip === "::1" ? "[::1]" : rule.bind_ip || "127.0.0.1";
  const scheme = rule.target_port === 443 || rule.target_port === 8443 ? "https" : "http";
  return `${scheme}://${host}:${rule.local_port}`;
}

function statusBadgeClass(status: PortMappingRuntimeStatus): string {
  switch (status) {
    case "active":
      return "kr-pm-status-active";
    case "connecting":
      return "kr-pm-status-connecting";
    case "waiting_connection":
      return "kr-pm-status-waiting";
    case "degraded":
      return "kr-pm-status-degraded";
    case "failed":
      return "kr-pm-status-failed";
    case "disabled":
    default:
      return "kr-pm-status-disabled";
  }
}

function statusTranslationKey(status: PortMappingRuntimeStatus): string {
  switch (status) {
    case "active":
      return "portMapping.statusActive";
    case "connecting":
      return "portMapping.statusConnecting";
    case "waiting_connection":
      return "portMapping.statusWaitingConnection";
    case "degraded":
      return "portMapping.statusDegraded";
    case "failed":
      return "portMapping.statusFailed";
    case "disabled":
    default:
      return "portMapping.statusDisabled";
  }
}

type FailureCategory =
  | "rule_limit"
  | "scope_loopback"
  | "host_disabled"
  | "ssrf_blocked"
  | "port_in_use"
  | "perm_denied"
  | "guest_blocked"
  | "unsupported"
  | "refused"
  | "dns"
  | "timeout"
  | "generic";

function normalizeFailureCategory(code?: string | null): FailureCategory {
  const c = (code ?? "").trim().toUpperCase();
  if (c === "RULE_LIMIT_REACHED" || c.includes("RULE_LIMIT")) {
    return "rule_limit";
  }
  if (c === "HOST_SCOPE_LOOPBACK_ONLY" || c.includes("LOOPBACK_ONLY")) {
    return "scope_loopback";
  }
  if (c === "HOST_POLICY_DISABLED" || c.includes("HOST_POLICY_DISABLED")) {
    return "host_disabled";
  }
  if (
    c === "TARGET_SSRF_BLOCKED" ||
    c === "PERM_TUNNEL_TARGET_BLOCKED" ||
    c.includes("SSRF_BLOCKED") ||
    c.includes("TUNNEL_TARGET_BLOCKED")
  ) {
    return "ssrf_blocked";
  }
  if (c.includes("IN_USE") || c.includes("EADDRINUSE") || c.includes("PORT_BUSY")) {
    return "port_in_use";
  }
  if (c.includes("PERM") || c.includes("EACCES") || c.includes("PRIVILEGED")) {
    return "perm_denied";
  }
  if (c.includes("GUEST") || c.includes("POLICY") || c.includes("FORBIDDEN")) {
    return "guest_blocked";
  }
  if (c.includes("UNSUPPORTED") || c.includes("UPGRADE")) {
    return "unsupported";
  }
  if (c.includes("REFUSED") || c.includes("UNREACHABLE")) {
    return "refused";
  }
  if (c.includes("DNS") || c.includes("RESOLV")) {
    return "dns";
  }
  if (c.includes("TIMEOUT") || c.includes("TIMEDOUT")) {
    return "timeout";
  }
  return "generic";
}

function failureDescription(
  t: (key: string, params?: Record<string, string | number>) => string,
  cat: FailureCategory,
  item: PortMappingRuleRuntimeView,
  targetAddr: string
): string {
  switch (cat) {
    case "rule_limit":
      return t("portMapping.failureDescRuleLimit");
    case "scope_loopback":
      return t("portMapping.failureDescScopeLoopback");
    case "host_disabled":
      return t("portMapping.failureDescHostDisabled");
    case "ssrf_blocked":
      return t("portMapping.failureDescSsrfBlocked");
    case "port_in_use":
      return t("portMapping.failureDescPortInUse", {
        bindIp: item.rule.bind_ip,
        port: item.rule.local_port,
      });
    case "perm_denied":
      return t("portMapping.failureDescPermDenied");
    case "guest_blocked":
      return t("portMapping.failureDescGuestBlocked");
    case "unsupported":
      return t("portMapping.failureDescUnsupported");
    case "refused":
      return t("portMapping.failureDescTargetRefused", { target: targetAddr });
    case "dns":
      return t("portMapping.failureDescDnsFailed");
    case "timeout":
      return t("portMapping.failureDescTimeout");
    case "generic":
    default:
      return t("portMapping.failureDescGeneric");
  }
}

interface ExportableRuleJson {
  name: string;
  mode: PortMappingMode;
  bind_ip: string;
  local_port: number;
  target_host: string;
  target_port: number;
  enabled: boolean;
  auto_start: boolean;
  max_streams: number;
  preset_tag?: string | null;
}

function parseImportedRulesJson(
  rawText: string,
  deviceId: string
): { inputs: PortMappingUpsertInput[]; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return { inputs: [], error: err instanceof Error ? err.message : "JSON parse error" };
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.rules)) {
      rawList = obj.rules;
    }
  }
  if (!rawList || rawList.length === 0) {
    return { inputs: [], error: "empty rules array" };
  }

  const inputs: PortMappingUpsertInput[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== "object") {
      return { inputs: [], error: `item[${i}] is not an object` };
    }
    const rec = item as Record<string, unknown>;
    const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!rawName || rawName.length > 40) {
      return { inputs: [], error: `item[${i}] invalid name` };
    }
    const mode: PortMappingMode = rec.mode === "socks5" ? "socks5" : rec.mode === "tcp" ? "tcp" : "tcp";
    if (rec.mode !== undefined && rec.mode !== "tcp" && rec.mode !== "socks5") {
      return { inputs: [], error: `item[${i}] invalid mode` };
    }
    const localPort = Number(rec.local_port);
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      return { inputs: [], error: `item[${i}] invalid local_port` };
    }
    const targetHost =
      typeof rec.target_host === "string" && rec.target_host.trim()
        ? rec.target_host.trim()
        : "127.0.0.1";
    const targetPort = mode === "tcp" ? Number(rec.target_port) : 0;
    if (mode === "tcp" && (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535)) {
      return { inputs: [], error: `item[${i}] invalid target_port` };
    }
    const bindIp = rec.bind_ip === "::1" ? "::1" : "127.0.0.1";
    const maxStreamsRaw = rec.max_streams === undefined ? 32 : Number(rec.max_streams);
    const maxStreams =
      Number.isInteger(maxStreamsRaw) && maxStreamsRaw >= 1 && maxStreamsRaw <= 64
        ? maxStreamsRaw
        : 32;
    inputs.push({
      rule_id: null,
      device_id: deviceId,
      name: rawName,
      mode,
      bind_ip: bindIp,
      local_port: localPort,
      target_host: targetHost,
      target_port: targetPort,
      enabled: rec.enabled !== false,
      auto_start: rec.auto_start !== false,
      max_streams: maxStreams,
      preset_tag:
        typeof rec.preset_tag === "string" && rec.preset_tag.trim()
          ? rec.preset_tag.trim().slice(0, 32)
          : null,
    });
  }

  return { inputs };
}

export function PortMappingPanel(props: PortMappingPanelProps) {
  const {
    open,
    devices,
    selectedDeviceId,
    onSelectDevice,
    rules,
    ephemeralTunnels,
    isWebRuntime = false,
    isMobilePlatform = false,
    connectingDevice = false,
    onConnectTunnelOnly,
    onRefresh,
    onRulesChanged,
    onTriggerRemoteUpgrade,
    onClose,
    onShowToast,
    prefillRequest,
  } = props;
  const { t } = useI18n();

  const [editorOpen, setEditorOpen] = useState<boolean>(false);
  const [editingRule, setEditingRule] = useState<PortMappingRule | null>(null);
  const [editingDuplicate, setEditingDuplicate] = useState<boolean>(false);
  const [editorPrefill, setEditorPrefill] = useState<{
    targetPort?: number;
    name?: string;
  } | null>(null);

  const [busyRuleIds, setBusyRuleIds] = useState<Record<string, boolean>>({});
  const [testingRuleIds, setTestingRuleIds] = useState<Record<string, boolean>>({});
  const [testingAll, setTestingAll] = useState<boolean>(false);
  const [probeOverlayByRule, setProbeOverlayByRule] = useState<
    Record<string, PortMappingProbeResult>
  >({});

  const [failurePopoverRuleId, setFailurePopoverRuleId] = useState<string | null>(null);
  const [pendingDeleteRule, setPendingDeleteRule] = useState<PortMappingRuleRuntimeView | null>(
    null
  );
  const [deletingRule, setDeletingRule] = useState<boolean>(false);

  const [jsonModalOpen, setJsonModalOpen] = useState<boolean>(false);
  const [jsonImportText, setJsonImportText] = useState<string>("");
  const [jsonImportError, setJsonImportError] = useState<string | null>(null);
  const [importingJson, setImportingJson] = useState<boolean>(false);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const [ephemeralExpanded, setEphemeralExpanded] = useState<boolean>(false);
  const [closingTunnelIds, setClosingTunnelIds] = useState<Record<string, boolean>>({});

  const lastHandledPrefillRef = useRef<PortMappingPrefillRequest | null | undefined>(null);

  useEffect(() => {
    if (!open || !prefillRequest || prefillRequest === lastHandledPrefillRef.current) {
      return;
    }
    lastHandledPrefillRef.current = prefillRequest;
    if (prefillRequest.deviceId && prefillRequest.deviceId !== selectedDeviceId) {
      onSelectDevice(prefillRequest.deviceId);
    }
    setEditingRule(null);
    setEditingDuplicate(false);
    setEditorPrefill({
      targetPort: prefillRequest.targetPort,
      name: prefillRequest.name,
    });
    setEditorOpen(true);
  }, [open, prefillRequest, selectedDeviceId, onSelectDevice]);

  useEffect(() => {
    if (!open) {
      setFailurePopoverRuleId(null);
      setPendingDeleteRule(null);
      setJsonModalOpen(false);
    }
  }, [open]);

  const selectedDevice = useMemo(
    () => devices.find((d) => d.id === selectedDeviceId) ?? devices[0] ?? null,
    [devices, selectedDeviceId]
  );

  const activeDeviceId = selectedDevice?.id ?? selectedDeviceId;

  const deviceRules = useMemo(() => {
    const filtered = activeDeviceId
      ? rules.filter((item) => item.rule.device_id === activeDeviceId)
      : rules;
    return [...filtered].sort((a, b) => {
      const orderDiff = (a.rule.sort_order ?? 0) - (b.rule.sort_order ?? 0);
      if (orderDiff !== 0) return orderDiff;
      return (a.rule.created_at_ms ?? 0) - (b.rule.created_at_ms ?? 0);
    });
  }, [rules, activeDeviceId]);

  const deviceEphemeralTunnels = useMemo(() => {
    if (!activeDeviceId) return ephemeralTunnels;
    return ephemeralTunnels.filter((tun) => tun.host_id === activeDeviceId);
  }, [ephemeralTunnels, activeDeviceId]);

  const stats = useMemo(() => {
    let activeCount = 0;
    let streamCount = 0;
    let totalTx = 0;
    let totalRx = 0;
    for (const item of deviceRules) {
      if (item.status === "active") activeCount += 1;
      streamCount += item.active_streams || 0;
      totalTx += item.bytes_tx || 0;
      totalRx += item.bytes_rx || 0;
    }
    for (const tun of deviceEphemeralTunnels) {
      streamCount += tun.active_streams || 0;
      totalTx += tun.bytes_tx || 0;
      totalRx += tun.bytes_rx || 0;
    }
    return {
      totalRules: deviceRules.length,
      activeCount,
      streamCount,
      totalTx,
      totalRx,
    };
  }, [deviceRules, deviceEphemeralTunnels]);

  const exportedJsonText = useMemo(() => {
    const cleanRules: ExportableRuleJson[] = deviceRules.map((item) => ({
      name: item.rule.name,
      mode: item.rule.mode,
      bind_ip: item.rule.bind_ip,
      local_port: item.rule.local_port,
      target_host: item.rule.target_host,
      target_port: item.rule.target_port,
      enabled: item.rule.enabled,
      auto_start: item.rule.auto_start,
      max_streams: item.rule.max_streams,
      preset_tag: item.rule.preset_tag ?? null,
    }));
    return JSON.stringify({ rules: cleanRules }, null, 2);
  }, [deviceRules]);

  if (!open) return null;

  const isDeviceConnected = Boolean(selectedDevice?.connected);
  const canProbeSelectedDevice = !isWebRuntime && isDeviceConnected;

  const setRuleBusy = (ruleId: string, busy: boolean) => {
    setBusyRuleIds((prev) => ({ ...prev, [ruleId]: busy }));
  };

  const handleToggleRule = async (item: PortMappingRuleRuntimeView) => {
    const id = item.rule.rule_id;
    setRuleBusy(id, true);
    try {
      await remoteApi.togglePortMappingRule(id, !item.rule.enabled);
      onShowToast(t("portMapping.ruleToggledToast"));
      onRulesChanged();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRuleBusy(id, false);
    }
  };

  const handleTestSingleRule = async (item: PortMappingRuleRuntimeView) => {
    if (!canProbeSelectedDevice || item.rule.mode !== "tcp") return;
    const id = item.rule.rule_id;
    setTestingRuleIds((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await remoteApi.probePortMappingTarget({
        hostId: item.rule.device_id,
        remoteHost: item.rule.target_host,
        remotePort: item.rule.target_port,
      });
      setProbeOverlayByRule((prev) => ({ ...prev, [id]: res }));
      if (res.reachable) {
        onShowToast(
          t("portMapping.probeOkToast", {
            name: item.rule.name,
            ms: res.latency_ms,
          })
        );
      } else {
        onShowToast(
          t("portMapping.probeFailToast", {
            name: item.rule.name,
            detail: res.error_message || res.error_code || "unreachable",
          })
        );
      }
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingRuleIds((prev) => ({ ...prev, [id]: false }));
    }
  };

  const handleTestAllTcpRules = async () => {
    if (!canProbeSelectedDevice) return;
    const tcpRules = deviceRules.filter((item) => item.rule.mode === "tcp");
    if (tcpRules.length === 0) {
      onShowToast(t("portMapping.testAllNoTcpToast"));
      return;
    }
    setTestingAll(true);
    let okCount = 0;
    let failCount = 0;
    try {
      await Promise.all(
        tcpRules.map(async (item) => {
          const id = item.rule.rule_id;
          setTestingRuleIds((prev) => ({ ...prev, [id]: true }));
          try {
            const res = await remoteApi.probePortMappingTarget({
              hostId: item.rule.device_id,
              remoteHost: item.rule.target_host,
              remotePort: item.rule.target_port,
            });
            setProbeOverlayByRule((prev) => ({ ...prev, [id]: res }));
            if (res.reachable) okCount += 1;
            else failCount += 1;
          } catch {
            failCount += 1;
          } finally {
            setTestingRuleIds((prev) => ({ ...prev, [id]: false }));
          }
        })
      );
      onShowToast(
        t("portMapping.testAllSummaryToast", {
          total: tcpRules.length,
          ok: okCount,
          fail: failCount,
        })
      );
    } finally {
      setTestingAll(false);
    }
  };

  const handleSwitchFreePortAndRetry = async (item: PortMappingRuleRuntimeView) => {
    const id = item.rule.rule_id;
    setRuleBusy(id, true);
    try {
      const nextPort = await remoteApi.pickFreeLocalPort(
        item.rule.bind_ip,
        item.rule.local_port
      );
      await remoteApi.upsertPortMappingRule({
        rule_id: item.rule.rule_id,
        device_id: item.rule.device_id,
        name: item.rule.name,
        mode: item.rule.mode,
        bind_ip: item.rule.bind_ip,
        local_port: nextPort,
        target_host: item.rule.target_host,
        target_port: item.rule.target_port,
        enabled: true,
        auto_start: item.rule.auto_start,
        max_streams: item.rule.max_streams,
        preset_tag: item.rule.preset_tag ?? null,
      });
      setFailurePopoverRuleId(null);
      onShowToast(
        t("portMapping.switchPortSuccessToast", {
          name: item.rule.name,
          port: nextPort,
        })
      );
      onRulesChanged();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRuleBusy(id, false);
    }
  };

  const handleMoveRule = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (
      isWebRuntime ||
      !activeDeviceId ||
      targetIndex < 0 ||
      targetIndex >= deviceRules.length
    ) {
      return;
    }
    const item = deviceRules[index];
    const id = item.rule.rule_id;
    const nextIds = deviceRules.map((entry) => entry.rule.rule_id);
    const [moved] = nextIds.splice(index, 1);
    if (!moved) return;
    nextIds.splice(targetIndex, 0, moved);
    setRuleBusy(id, true);
    try {
      await remoteApi.reorderPortMappingRules(activeDeviceId, nextIds);
      onRulesChanged();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRuleBusy(id, false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDeleteRule) return;
    setDeletingRule(true);
    try {
      await remoteApi.deletePortMappingRule(pendingDeleteRule.rule.rule_id);
      setPendingDeleteRule(null);
      onShowToast(t("portMapping.ruleDeletedToast"));
      onRulesChanged();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingRule(false);
    }
  };

  const handleImportJson = async () => {
    if (!activeDeviceId) return;
    const trimmed = jsonImportText.trim();
    if (!trimmed) {
      setJsonImportError(t("portMapping.jsonImportEmptyErr"));
      return;
    }
    const parsed = parseImportedRulesJson(trimmed, activeDeviceId);
    if (parsed.error || parsed.inputs.length === 0) {
      setJsonImportError(
        t("portMapping.jsonImportInvalidErr", { detail: parsed.error || "invalid" })
      );
      return;
    }

    setImportingJson(true);
    setJsonImportError(null);
    try {
      for (const input of parsed.inputs) {
        await remoteApi.upsertPortMappingRule(input);
      }
      onShowToast(t("portMapping.jsonImportSuccessToast", { count: parsed.inputs.length }));
      setJsonModalOpen(false);
      setJsonImportText("");
      onRulesChanged();
    } catch (err) {
      setJsonImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingJson(false);
    }
  };

  const handleDownloadJson = () => {
    try {
      const blob = new Blob([exportedJsonText], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kuku-port-mappings-${activeDeviceId || "rules"}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCloseEphemeral = async (tun: EphemeralTunnelInfo) => {
    setClosingTunnelIds((prev) => ({ ...prev, [tun.tunnel_id]: true }));
    try {
      await remoteApi.closeEphemeralTunnel(tun.host_id, tun.tunnel_id);
      onShowToast(t("portMapping.ephemeralClosedToast"));
      onRulesChanged();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setClosingTunnelIds((prev) => ({ ...prev, [tun.tunnel_id]: false }));
    }
  };

  const renderFailurePopover = (item: PortMappingRuleRuntimeView) => {
    if (!item.failure) return null;
    const cat = normalizeFailureCategory(item.failure.code);
    const listenAddr = formatLocalListenAddr(item.rule.bind_ip, item.rule.local_port);
    const targetAddr = formatTargetAddr(item.rule.target_host, item.rule.target_port);
    const friendlyDesc = failureDescription(t, cat, item, targetAddr);

    const canSwitchPort = cat === "port_in_use" || cat === "perm_denied";
    const canUpgrade = cat === "unsupported" && Boolean(onTriggerRemoteUpgrade);
    const canRetest =
      item.rule.mode === "tcp" &&
      canProbeSelectedDevice &&
      (cat === "refused" || cat === "dns" || cat === "timeout" || cat === "generic");

    return (
      <div
        className="kr-pm-failure-popover"
        role="dialog"
        aria-label={t("portMapping.failurePopoverTitle")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="kr-pm-failure-popover-head">
          <strong>{t("portMapping.failurePopoverTitle")}</strong>
          <Button variant="ghost" size="sm"
            type="button"
            className="kr-pm-inline-close"
            aria-label={t("common.close")}
            onClick={() => setFailurePopoverRuleId(null)}
          >
            ✕
          </Button>
        </div>
        <div className="kr-pm-failure-code">
          {t("portMapping.failureCodeLabel", { code: item.failure.code || "ERR" })}
        </div>
        <div className="kr-pm-failure-desc">{friendlyDesc}</div>
        {item.failure.message && (
          <div className="kr-pm-failure-raw" title={listenAddr}>
            {item.failure.message}
          </div>
        )}
        <div className="kr-pm-failure-actions">
          {canSwitchPort && (
            <Button
              type="button"
              size="sm"
              disabled={Boolean(busyRuleIds[item.rule.rule_id])}
              onClick={() => {
                void handleSwitchFreePortAndRetry(item);
              }}
            >
              {t("portMapping.failureCtaSwitchFreePort")}
            </Button>
          )}
          {canUpgrade && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                onTriggerRemoteUpgrade?.(item.rule.device_id);
                setFailurePopoverRuleId(null);
              }}
            >
              {t("portMapping.failureCtaUpgradeHost")}
            </Button>
          )}
          {canRetest && (
            <Button
              type="button"
              variant="outline" size="sm"
              disabled={Boolean(testingRuleIds[item.rule.rule_id])}
              onClick={() => {
                void handleTestSingleRule(item);
              }}
            >
              {t("portMapping.failureCtaRetest")}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="kr-modal-backdrop"
      style={{ zIndex: 84 }}
      onClick={() => {
        if (!editorOpen && !jsonModalOpen && !pendingDeleteRule) {
          onClose();
        }
      }}
    >
      <div
        className="kr-modal kr-pm-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("portMapping.panelTitle")}
        onClick={(e) => {
          e.stopPropagation();
          if (failurePopoverRuleId) setFailurePopoverRuleId(null);
        }}
      >
        {/* Header */}
        <div className="kr-pm-modal-header">
          <div style={{ minWidth: 0 }}>
            <div className="kr-pm-modal-title">{t("portMapping.panelTitle")}</div>
            <div className="kr-pm-modal-subtitle">{t("portMapping.panelSubtitle")}</div>
          </div>
          <Button variant="ghost" size="sm"
            type="button"
            className="kr-modal-close-btn"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            ✕
          </Button>
        </div>

        {/* Device selector & Toolbar */}
        <div className="kr-pm-toolbar">
          <div className="kr-pm-device-select-wrap">
            <label className="kr-pm-sr-only" htmlFor="kr-pm-device-select">
              {t("portMapping.deviceLabel")}
            </label>
            <Select
              value={activeDeviceId}
              disabled={devices.length === 0}
              onValueChange={onSelectDevice}
            >
              <SelectTrigger id="kr-pm-device-select" className="w-full">
                <SelectValue placeholder={t("portMapping.noDevicesOption")} />
              </SelectTrigger>
              <SelectContent className="z-[104]">
                {devices.map((dev) => {
                  const stateText = dev.connected
                    ? t("portMapping.deviceConnected")
                    : dev.online
                    ? t("portMapping.deviceOnline")
                    : t("portMapping.deviceOffline");
                  return (
                    <SelectItem key={dev.id} value={dev.id}>
                      {dev.name} ({stateText})
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          <div className="kr-pm-toolbar-actions">
            <Button
              type="button"
              variant="outline" size="sm"
              disabled={!canProbeSelectedDevice || testingAll || deviceRules.length === 0}
              onClick={() => {
                void handleTestAllTcpRules();
              }}
            >
              {testingAll ? t("portMapping.testingAllBtn") : t("portMapping.testAllBtn")}
            </Button>
            <Button
              type="button"
              variant="outline" size="sm"
              disabled={isWebRuntime || !selectedDevice}
              onClick={() => {
                setJsonImportError(null);
                setJsonModalOpen(true);
              }}
            >
              {t("portMapping.importExportBtn")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
              {t("portMapping.refreshBtn")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isWebRuntime || !selectedDevice}
              onClick={() => {
                setEditingRule(null);
                setEditingDuplicate(false);
                setEditorPrefill(null);
                setEditorOpen(true);
              }}
            >
              {t("portMapping.addRuleBtn")}
            </Button>
          </div>
        </div>

        {/* Status Banners */}
        {isWebRuntime ? (
          <div className="kr-pm-banner kr-pm-banner-warn" role="status">
            {t("portMapping.bannerWebUnsupported")}
          </div>
        ) : selectedDevice?.guestBlocked ? (
          <div className="kr-pm-banner kr-pm-banner-danger" role="status">
            {t("portMapping.bannerGuestBlocked")}
          </div>
        ) : selectedDevice && selectedDevice.supportsPortMapping === false ? (
          <div className="kr-pm-banner kr-pm-banner-warn" role="status">
            <span>{t("portMapping.bannerUnsupportedHost")}</span>
            {onTriggerRemoteUpgrade && (
              <Button
                type="button"
                size="sm"
                onClick={() => onTriggerRemoteUpgrade(selectedDevice.id)}
              >
                {t("portMapping.upgradeHostBtn")}
              </Button>
            )}
          </div>
        ) : selectedDevice && !selectedDevice.connected ? (
          <div className="kr-pm-banner kr-pm-banner-info" role="status">
            <span>{t("portMapping.bannerDisconnected")}</span>
            <Button
              type="button"
              size="sm"
              disabled={connectingDevice || !selectedDevice.online}
              onClick={() => onConnectTunnelOnly(selectedDevice.id)}
            >
              {connectingDevice
                ? t("portMapping.connectingTunnelBtn")
                : t("portMapping.connectTunnelOnlyBtn")}
            </Button>
          </div>
        ) : selectedDevice?.connected ? (
          <div className="kr-pm-banner kr-pm-banner-ok" role="status">
            {t("portMapping.bannerConnected", { device: selectedDevice.name })}
          </div>
        ) : null}

        {isMobilePlatform && !isWebRuntime && (
          <div className="kr-pm-banner kr-pm-banner-muted">
            {t("portMapping.bannerMobileBackground")}
          </div>
        )}

        {/* Stats summary bar */}
        <div className="kr-pm-stats-bar">
          <div className="kr-pm-stat-item">
            <span className="kr-pm-stat-label">{t("portMapping.statRules")}</span>
            <strong className="kr-pm-stat-val">{stats.totalRules}</strong>
          </div>
          <div className="kr-pm-stat-item">
            <span className="kr-pm-stat-label">{t("portMapping.statActive")}</span>
            <strong className="kr-pm-stat-val">{stats.activeCount}</strong>
          </div>
          <div className="kr-pm-stat-item">
            <span className="kr-pm-stat-label">{t("portMapping.statStreams")}</span>
            <strong className="kr-pm-stat-val">{stats.streamCount}</strong>
          </div>
          <div className="kr-pm-stat-item">
            <span className="kr-pm-stat-label">{t("portMapping.statTraffic")}</span>
            <strong className="kr-pm-stat-val">
              ↑ {formatBytesHuman(stats.totalTx)} / ↓ {formatBytesHuman(stats.totalRx)}
            </strong>
          </div>
        </div>

        {/* 7-column Responsive Table */}
        <div className="kr-pm-table-wrap">
          {deviceRules.length === 0 ? (
            <div className="kr-pm-empty">
              <div className="kr-pm-empty-title">{t("portMapping.emptyTitle")}</div>
              <div className="kr-pm-empty-desc">{t("portMapping.emptyDesc")}</div>
            </div>
          ) : (
            <table className="kr-pm-table">
              <thead>
                <tr>
                  <th>{t("portMapping.colEnabled")}</th>
                  <th>{t("portMapping.colName")}</th>
                  <th>{t("portMapping.colLocal")}</th>
                  <th>{t("portMapping.colStatus")}</th>
                  <th>{t("portMapping.colTarget")}</th>
                  <th>{t("portMapping.colTraffic")}</th>
                  <th>{t("portMapping.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {deviceRules.map((item, idx) => {
                  const rule = item.rule;
                  const listenAddr = formatLocalListenAddr(rule.bind_ip, rule.local_port);
                  const copyValue =
                    rule.mode === "socks5" ? `socks5h://${listenAddr}` : listenAddr;
                  const targetAddr =
                    rule.mode === "socks5"
                      ? t("portMapping.socks5TargetDynamic")
                      : formatTargetAddr(rule.target_host, rule.target_port);
                  const isBusy = Boolean(busyRuleIds[rule.rule_id]);
                  const isTesting = Boolean(testingRuleIds[rule.rule_id]);
                  const probeOverlay = probeOverlayByRule[rule.rule_id];
                  const probeLatency = probeOverlay
                    ? probeOverlay.reachable
                      ? probeOverlay.latency_ms
                      : null
                    : item.last_probe_ok
                    ? item.last_probe_latency_ms
                    : null;

                  return (
                    <tr key={rule.rule_id} className="kr-pm-row">
                      <td className="kr-pm-cell kr-pm-cell-toggle" data-label={t("portMapping.colEnabled")}>
                        <label className="kr-pm-toggle-label">
                          <Switch
                            checked={rule.enabled}
                            disabled={isWebRuntime || isBusy}
                            aria-label={rule.name}
                            onCheckedChange={() => {
                              void handleToggleRule(item);
                            }}
                          />
                        </label>
                      </td>

                      <td className="kr-pm-cell kr-pm-cell-name" data-label={t("portMapping.colName")}>
                        <div className="kr-pm-rule-title-line">
                          <span className="kr-pm-rule-name">{rule.name}</span>
                          <span className={`kr-pm-mode-badge is-${rule.mode}`}>
                            {rule.mode === "socks5"
                              ? t("portMapping.modeSocks5Badge")
                              : t("portMapping.modeTcpBadge")}
                          </span>
                          {rule.preset_tag && (
                            <span className="kr-pm-preset-badge">{rule.preset_tag}</span>
                          )}
                          {rule.auto_start && (
                            <span className="kr-pm-autostart-badge">
                              {t("portMapping.autoStartBadge")}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="kr-pm-cell kr-pm-cell-local" data-label={t("portMapping.colLocal")}>
                        <div className="kr-pm-addr-cell">
                          <code className="kr-pm-mono">{listenAddr}</code>
                          <Button variant="ghost" size="sm"
                            type="button"
                            className="kr-pm-mini-btn"
                            title={
                              rule.mode === "socks5"
                                ? t("portMapping.copySocks5Tooltip", { addr: copyValue })
                                : listenAddr
                            }
                            onClick={() => {
                              void copyTextSafe(copyValue).then((ok) => {
                                if (ok) {
                                  onShowToast(
                                    t("portMapping.copiedAddrToast", { addr: copyValue })
                                  );
                                }
                              });
                            }}
                          >
                            {t("portMapping.copyAddrBtn")}
                          </Button>
                          {isHttpOpenableRule(rule) && (
                            <Button variant="ghost" size="sm"
                              type="button"
                              className="kr-pm-mini-btn"
                              onClick={() => {
                                void remoteApi.openExternalUrl(buildLocalBrowserUrl(rule));
                              }}
                            >
                              {t("portMapping.openBrowserBtn")}
                            </Button>
                          )}
                        </div>
                      </td>

                      <td className="kr-pm-cell kr-pm-cell-status" data-label={t("portMapping.colStatus")}>
                        <div className="kr-pm-status-wrap">
                          <span className={`kr-pm-status-badge ${statusBadgeClass(item.status)}`}>
                            {t(statusTranslationKey(item.status))}
                          </span>
                          {typeof probeLatency === "number" && (
                            <span className="kr-pm-probe-pill">
                              {t("portMapping.probeLatencyBadge", { ms: probeLatency })}
                            </span>
                          )}
                          {item.failure && (
                            <Button variant="ghost" size="sm"
                              type="button"
                              className="kr-pm-why-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setFailurePopoverRuleId((prev) =>
                                  prev === rule.rule_id ? null : rule.rule_id
                                );
                              }}
                            >
                              {t("portMapping.failureBtnLabel")}
                            </Button>
                          )}
                          {failurePopoverRuleId === rule.rule_id && renderFailurePopover(item)}
                        </div>
                      </td>

                      <td className="kr-pm-cell kr-pm-cell-target" data-label={t("portMapping.colTarget")}>
                        <span className={rule.mode === "tcp" ? "kr-pm-mono" : "kr-pm-muted-text"}>
                          {targetAddr}
                        </span>
                      </td>

                      <td className="kr-pm-cell kr-pm-cell-traffic" data-label={t("portMapping.colTraffic")}>
                        <div className="kr-pm-traffic-cell">
                          <span className="kr-pm-mono">
                            {item.active_streams} · ↑ {formatBytesHuman(item.bytes_tx)} / ↓{" "}
                            {formatBytesHuman(item.bytes_rx)}
                          </span>
                          {(item.tx_bps > 0 || item.rx_bps > 0) && (
                            <span className="kr-pm-rate-line">
                              ↑ {formatRateBytesPerSec(item.tx_bps)} · ↓{" "}
                              {formatRateBytesPerSec(item.rx_bps)}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="kr-pm-cell kr-pm-cell-actions" data-label={t("portMapping.colActions")}>
                        <div className="kr-pm-row-actions">
                          <Button variant="ghost" size="sm"
                            type="button"
                            className="kr-pm-mini-btn"
                            disabled={isWebRuntime || isBusy || idx === 0}
                            title={t("portMapping.moveUpBtn")}
                            aria-label={t("portMapping.moveUpBtn")}
                            onClick={() => {
                              void handleMoveRule(idx, -1);
                            }}
                          >
                            ↑
                          </Button>
                          <Button variant="ghost" size="sm"
                            type="button"
                            className="kr-pm-mini-btn"
                            disabled={
                              isWebRuntime || isBusy || idx === deviceRules.length - 1
                            }
                            title={t("portMapping.moveDownBtn")}
                            aria-label={t("portMapping.moveDownBtn")}
                            onClick={() => {
                              void handleMoveRule(idx, 1);
                            }}
                          >
                            ↓
                          </Button>
                          {rule.mode === "tcp" && (
                            <Button variant="ghost" size="sm"
                              type="button"
                              className="kr-pm-mini-btn"
                              disabled={!canProbeSelectedDevice || isTesting}
                              onClick={() => {
                                void handleTestSingleRule(item);
                              }}
                            >
                              {isTesting
                                ? t("portMapping.actionTesting")
                                : t("portMapping.actionTest")}
                            </Button>
                          )}
                          <Button variant="ghost" size="sm"
                            type="button"
                            className="kr-pm-mini-btn"
                            disabled={isWebRuntime || isBusy}
                            onClick={() => {
                              setEditingRule(rule);
                              setEditingDuplicate(false);
                              setEditorPrefill(null);
                              setEditorOpen(true);
                            }}
                          >
                            {t("portMapping.actionEdit")}
                          </Button>
                          <Button variant="ghost" size="sm"
                            type="button"
                            className="kr-pm-mini-btn"
                            disabled={isWebRuntime || isBusy}
                            onClick={() => {
                              setEditingRule(rule);
                              setEditingDuplicate(true);
                              setEditorPrefill(null);
                              setEditorOpen(true);
                            }}
                          >
                            {t("portMapping.actionDuplicate")}
                          </Button>
                          <Button variant="destructive" size="sm"
                            type="button"
                            className="kr-pm-mini-btn is-danger"
                            disabled={isWebRuntime || isBusy}
                            onClick={() => setPendingDeleteRule(item)}
                          >
                            {t("portMapping.actionDelete")}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Collapsible Footer: MCP / CLI Ephemeral Tunnels */}
        <div className="kr-pm-ephemeral-footer">
          <Button variant="ghost" size="sm"
            type="button"
            className="kr-pm-ephemeral-toggle"
            onClick={() => setEphemeralExpanded((prev) => !prev)}
          >
            <span>{ephemeralExpanded ? "▾" : "▸"}</span>
            <span>
              {t("portMapping.ephemeralTitle", { count: deviceEphemeralTunnels.length })}
            </span>
          </Button>

          {ephemeralExpanded && (
            <div className="kr-pm-ephemeral-list">
              {deviceEphemeralTunnels.length === 0 ? (
                <div className="kr-pm-ephemeral-empty">{t("portMapping.ephemeralEmpty")}</div>
              ) : (
                deviceEphemeralTunnels.map((tun) => (
                  <div key={tun.tunnel_id} className="kr-pm-ephemeral-row">
                    <div className="kr-pm-ephemeral-info">
                      <span className="kr-pm-rule-name">
                        {tun.label || tun.tunnel_id}
                      </span>
                      <code className="kr-pm-mono">
                        {formatLocalListenAddr(tun.local_addr, tun.local_port)} →{" "}
                        {formatTargetAddr(tun.remote_host, tun.remote_port)}
                      </code>
                      <span className="kr-pm-preset-badge">
                        {t("portMapping.ephemeralOriginLabel", { origin: tun.origin })}
                      </span>
                      <span className="kr-pm-muted-text">
                        {tun.active_streams} · ↑ {formatBytesHuman(tun.bytes_tx)} / ↓{" "}
                        {formatBytesHuman(tun.bytes_rx)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline" size="sm" className="text-destructive hover:text-destructive"
                      disabled={isWebRuntime || Boolean(closingTunnelIds[tun.tunnel_id])}
                      onClick={() => {
                        void handleCloseEphemeral(tun);
                      }}
                    >
                      {t("portMapping.ephemeralCloseBtn")}
                    </Button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Rule Editor Modal */}
      {selectedDevice && (
        <PortMappingRuleEditorModal
          open={editorOpen}
          deviceId={selectedDevice.id}
          deviceName={selectedDevice.name}
          isConnected={selectedDevice.connected}
          initialRule={editingRule}
          isDuplicate={editingDuplicate}
          prefill={editorPrefill}
          existingRules={rules}
          onClose={() => {
            setEditorOpen(false);
            setEditingRule(null);
            setEditingDuplicate(false);
            setEditorPrefill(null);
          }}
          onSaved={() => {
            onRulesChanged();
          }}
          onShowToast={onShowToast}
        />
      )}

      {/* Delete Confirmation Modal */}
      {pendingDeleteRule && (
        <div
          className="kr-modal-backdrop"
          style={{ zIndex: 94 }}
          onClick={() => {
            if (!deletingRule) setPendingDeleteRule(null);
          }}
        >
          <div
            className="kr-modal kr-pm-confirm-modal"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            style={{ width: "min(420px, calc(100vw - 24px))" }}
          >
            <div className="kr-pm-modal-title">{t("portMapping.deleteConfirmTitle")}</div>
            <div className="kr-pm-modal-subtitle" style={{ marginTop: 8 }}>
              {t("portMapping.deleteConfirmDesc", {
                name: pendingDeleteRule.rule.name,
                addr: formatLocalListenAddr(
                  pendingDeleteRule.rule.bind_ip,
                  pendingDeleteRule.rule.local_port
                ),
              })}
            </div>
            <div className="kr-pm-modal-footer" style={{ marginTop: 16 }}>
              <Button
                type="button"
                variant="outline" size="sm"
                disabled={deletingRule}
                onClick={() => setPendingDeleteRule(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="outline" size="sm" className="text-destructive hover:text-destructive"
                disabled={deletingRule}
                onClick={() => {
                  void handleConfirmDelete();
                }}
              >
                {t("portMapping.deleteConfirmBtn")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Import / Export JSON Modal */}
      {jsonModalOpen && (
        <div
          className="kr-modal-backdrop"
          style={{ zIndex: 94 }}
          onClick={() => {
            if (!importingJson) setJsonModalOpen(false);
          }}
        >
          <div
            className="kr-modal kr-pm-json-modal"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            style={{ width: "min(540px, calc(100vw - 24px))" }}
          >
            <div className="kr-pm-modal-header">
              <div className="kr-pm-modal-title">{t("portMapping.jsonModalTitle")}</div>
              <Button variant="ghost" size="sm"
                type="button"
                className="kr-modal-close-btn"
                aria-label={t("common.close")}
                disabled={importingJson}
                onClick={() => setJsonModalOpen(false)}
              >
                ✕
              </Button>
            </div>

            <div className="kr-pm-field">
              <div className="kr-pm-json-head">
                <span className="kr-pm-label">
                  {t("portMapping.jsonExportSection", { count: deviceRules.length })}
                </span>
                <div className="kr-pm-row-actions">
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    onClick={() => {
                      void copyTextSafe(exportedJsonText).then((ok) => {
                        if (ok) onShowToast(t("portMapping.jsonCopiedToast"));
                      });
                    }}
                  >
                    {t("portMapping.jsonCopyBtn")}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={handleDownloadJson}>
                    {t("portMapping.jsonDownloadBtn")}
                  </Button>
                </div>
              </div>
              <Textarea
                className="kr-input kr-pm-json-textarea"
                readOnly
                rows={5}
                value={exportedJsonText}
              />
            </div>

            <div className="kr-pm-field">
              <div className="kr-pm-json-head">
                <span className="kr-pm-label">{t("portMapping.jsonImportSection")}</span>
                <Button
                  type="button"
                  variant="outline" size="sm"
                  disabled={importingJson}
                  onClick={() => jsonFileInputRef.current?.click()}
                >
                  {t("portMapping.jsonUploadFileBtn")}
                </Button>
                <input
                  ref={jsonFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    void file.text().then((txt) => {
                      setJsonImportText(txt);
                      setJsonImportError(null);
                    });
                    e.target.value = "";
                  }}
                />
              </div>
              <Textarea
                className="kr-input kr-pm-json-textarea"
                rows={6}
                value={jsonImportText}
                placeholder={t("portMapping.jsonImportPlaceholder")}
                disabled={importingJson}
                onChange={(e) => {
                  setJsonImportText(e.target.value);
                  setJsonImportError(null);
                }}
              />
              {jsonImportError && <div className="kr-pm-field-error">{jsonImportError}</div>}
            </div>

            <div className="kr-pm-modal-footer">
              <Button
                type="button"
                variant="outline" size="sm"
                disabled={importingJson}
                onClick={() => setJsonModalOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={importingJson}
                onClick={() => {
                  void handleImportJson();
                }}
              >
                {importingJson
                  ? t("portMapping.jsonImportingBtn")
                  : t("portMapping.jsonImportBtn")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { HostWolConfigCard } from "../components/HostWolConfigCard";
import { RemotePowerWebhookSettings } from "../components/RemotePowerWebhookSettings";
import { HostConnectionTotpPanel } from "../components/HostConnectionTotpPanel";
import { remoteApi } from "../api/remote";
import type {
  AgentHostStatusView,
  ConnectedHostView,
  HostTotpStatusView,
  MeshNodeSummary,
} from "../types/remote";
import {
  isKnownEmulatorHost,
  listRegisteredEmulatorProviders,
} from "./emulatorProviders";
import type { OfficialPluginId } from "./pluginTypes";

export interface OfficialPluginRichContext {
  agentHostStatus?: AgentHostStatusView | null;
  cloudNodes?: MeshNodeSummary[];
  hosts?: ConnectedHostView[];
  selfDeviceId?: string | null;
  hostTotpStatus?: HostTotpStatusView | null;
  hasStaticPin?: boolean;
  onRefreshAgentStatus?: () => void;
  onRefreshHostTotp?: () => Promise<void>;
  onShowToast?: (msg: string) => void;
  onUpdateTerminalAndMcpOptions?: (opts: {
    allowRemoteTerminal?: boolean;
    allowGuestPowerControl?: boolean;
    mcpAllowed?: boolean;
    filesystemScope?: string;
  }) => void;
  onUpdatePortMappingOptions?: (opts: {
    allowPortMapping?: boolean;
    portMappingScope?: string;
  }) => Promise<void> | void;
  onOpenPortMapping?: () => void;
  onOpenFolderMapping?: () => void;
  folderMappingRuleCount?: number;
  onOpenPluginWorkspace?: (pluginId: OfficialPluginId) => void;
  onOpenLegacyFullSettings?: () => void;
  onOpenShortcutsSettings?: () => void;
  onOpenDisplaySettings?: () => void;
  onOpenGeneralSettings?: () => void;
}

function HostTotpSelfHydratingPanel({
  ctx,
  t,
}: {
  ctx: OfficialPluginRichContext;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const [localStatus, setLocalStatus] = useState<HostTotpStatusView | null>(
    ctx.hostTotpStatus ?? null
  );
  const refreshLocal = useCallback(async () => {
    if (ctx.onRefreshHostTotp) {
      await ctx.onRefreshHostTotp();
      return;
    }
    try {
      const next = await remoteApi.getHostTotpStatus();
      setLocalStatus(next);
    } catch {
      // Ignore unsupported host status errors.
    }
  }, [ctx.onRefreshHostTotp]);

  useEffect(() => {
    if (ctx.hostTotpStatus) {
      setLocalStatus(ctx.hostTotpStatus);
      return;
    }
    if (ctx.agentHostStatus?.supported) {
      void refreshLocal();
    }
  }, [ctx.hostTotpStatus, ctx.agentHostStatus?.supported, refreshLocal]);

  if (!ctx.agentHostStatus?.supported) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("pluginCatalog.hostTotp.desc")}
      </p>
    );
  }
  return (
    <HostConnectionTotpPanel
      status={ctx.hostTotpStatus ?? localStatus}
      hasStaticPin={Boolean(ctx.hasStaticPin)}
      onRefresh={refreshLocal}
      onSetup={(pw) => remoteApi.setupHostTotp(pw)}
      onConfirm={(code, mode) => remoteApi.confirmHostTotp(code, mode)}
      onDisable={(opts) => remoteApi.disableHostTotp(opts)}
      onRegenerateRecovery={(code) => remoteApi.regenerateHostTotpRecovery(code)}
      onUpdatePolicy={(opts) => remoteApi.setHostTotpPolicy(opts)}
    />
  );
}

export function OfficialPluginRichPanel({
  pluginId,
  t,
  context,
}: {
  pluginId: OfficialPluginId;
  t: (key: string, params?: Record<string, string | number>) => string;
  context?: Record<string, unknown>;
}) {
  const ctx = (context ?? {}) as OfficialPluginRichContext;
  const agent = ctx.agentHostStatus ?? null;

  switch (pluginId) {
    case "kuku.power-control":
      return (
        <div className="flex flex-col gap-3">
          {agent?.supported && ctx.onRefreshAgentStatus && (
            <Card className="p-4 shadow-none">
              <HostWolConfigCard
                agentHostStatus={agent}
                onRefreshAgentStatus={ctx.onRefreshAgentStatus}
                onShowToast={ctx.onShowToast}
                t={t}
                standalone
              />
            </Card>
          )}
          <Card className="p-4 shadow-none">
            <RemotePowerWebhookSettings
              t={t}
              cloudNodes={ctx.cloudNodes ?? []}
              hosts={ctx.hosts ?? []}
              selfDeviceId={ctx.selfDeviceId ?? null}
              onShowToast={ctx.onShowToast}
              hasHostWolAbove={Boolean(agent?.supported)}
            />
          </Card>
        </div>
      );

    case "kuku.file-tools": {
      const currentFsScope = agent?.filesystem_scope || "full_filesystem";
      return (
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="text-xs font-semibold">{t("permCenter.fsScopeLabel")}</div>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: "full_filesystem", label: t("permCenter.fsScopeFull") },
                { id: "user_home", label: t("permCenter.fsScopeHome") },
                { id: "sandbox_shared", label: t("permCenter.fsScopeSandbox") },
              ] as const
            ).map((opt) => (
              <Button
                key={opt.id}
                type="button"
                size="sm"
                variant={currentFsScope === opt.id ? "default" : "outline"}
                onClick={() =>
                  ctx.onUpdateTerminalAndMcpOptions?.({
                    filesystemScope: opt.id,
                  })
                }
              >
                {opt.label}
              </Button>
            ))}
          </div>
          {ctx.onOpenPluginWorkspace && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => ctx.onOpenPluginWorkspace?.("kuku.file-tools")}
            >
              {t("plugins.openBtn")}
            </Button>
          )}
        </Card>
      );
    }

    case "kuku.terminal":
      return (
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">{t("terminal.toolRemoteTerminal")}</span>
            <Badge variant={agent?.allow_remote_terminal ? "default" : "secondary"}>
              {agent?.allow_remote_terminal
                ? t("plugins.statusEnabled")
                : t("plugins.statusDisabled")}
            </Badge>
          </div>
          {agent?.supported && ctx.onUpdateTerminalAndMcpOptions && (
            <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
              <span>{t("pluginCatalog.terminal.allowHostLabel")}</span>
              <Switch
                checked={Boolean(agent.allow_remote_terminal)}
                onCheckedChange={(checked) =>
                  ctx.onUpdateTerminalAndMcpOptions?.({ allowRemoteTerminal: checked })
                }
              />
            </label>
          )}
        </Card>
      );

    case "kuku.port-mapping":
      return (
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">{t("portMapping.entryBtn")}</span>
            {ctx.onOpenPortMapping && (
              <Button type="button" size="sm" variant="outline" onClick={ctx.onOpenPortMapping}>
                {t("plugins.openBtn")}
              </Button>
            )}
          </div>
          {agent?.supported && ctx.onUpdatePortMappingOptions && (
            <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
              <span>{t("pluginCatalog.portMapping.allowHostLabel")}</span>
              <Switch
                checked={Boolean(agent.allow_port_mapping)}
                onCheckedChange={(checked) => {
                  void ctx.onUpdatePortMappingOptions?.({ allowPortMapping: checked });
                }}
              />
            </label>
          )}
        </Card>
      );

    case "kuku.mcp-gateway":
      return (
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">{t("desk.secMcpGateway")}</span>
            <Badge variant={agent?.mcp_allowed ? "default" : "secondary"}>
              {agent?.mcp_allowed ? t("plugins.statusEnabled") : t("plugins.statusDisabled")}
            </Badge>
          </div>
          {agent?.supported && ctx.onUpdateTerminalAndMcpOptions && (
            <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
              <span>{t("pluginCatalog.mcpGateway.allowHostLabel")}</span>
              <Switch
                checked={Boolean(agent.mcp_allowed)}
                onCheckedChange={(checked) =>
                  ctx.onUpdateTerminalAndMcpOptions?.({ mcpAllowed: checked })
                }
              />
            </label>
          )}
        </Card>
      );

    case "kuku.host-totp":
      return (
        <Card className="p-4 shadow-none">
          <HostTotpSelfHydratingPanel ctx={ctx} t={t} />
        </Card>
      );

    case "kuku.codec-qos":
      return (
        <Card className="flex flex-col gap-2 p-4 shadow-none">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("pluginCatalog.codecQos.desc")}
          </p>
          {ctx.onOpenDisplaySettings && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={ctx.onOpenDisplaySettings}
            >
              {t("plugins.openSettingsDetailsBtn")}
            </Button>
          )}
        </Card>
      );

    case "kuku.unattended-host":
      return (
        <Card className="flex flex-col gap-2 p-4 shadow-none">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("pluginCatalog.unattendedHost.desc")}
          </p>
          {ctx.onOpenGeneralSettings && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={ctx.onOpenGeneralSettings}
            >
              {t("plugins.openSettingsDetailsBtn")}
            </Button>
          )}
        </Card>
      );

    case "kuku.hotkeys":
      return (
        <Card className="flex flex-col gap-2 p-4 shadow-none">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("pluginCatalog.hotkeys.panelDesc")}
          </p>
          {ctx.onOpenShortcutsSettings && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={ctx.onOpenShortcutsSettings}
            >
              {t("pluginCatalog.hotkeys.openPanelBtn")}
            </Button>
          )}
        </Card>
      );

    case "kuku.folder-mapping":
      return (
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold">
              {t("pluginCatalog.folderMapping.title")}
            </div>
            <Badge variant="secondary" className="font-normal">
              {t("folderMapping.ruleCountBadge", {
                count: ctx.folderMappingRuleCount ?? 0,
              })}
            </Badge>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("folderMapping.subtitle")}
          </p>
          {ctx.onOpenFolderMapping && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={ctx.onOpenFolderMapping}
            >
              {t("folderMapping.openBtn")}
            </Button>
          )}
        </Card>
      );

    case "kuku.vm-kukuvm": {
      const providers = listRegisteredEmulatorProviders();
      const connectedVmHosts = (ctx.hosts ?? []).filter((h) =>
        isKnownEmulatorHost({
          targets: h.targets,
          osPlatform: h.host_platform,
          nodeKind: h.targets[0]?.capabilities.node_kind,
          hostName: h.host_name,
        })
      ).length;
      const cloudVmHosts = (ctx.cloudNodes ?? []).filter((n) =>
        isKnownEmulatorHost({
          targets: n.targets,
          osPlatform: n.os_platform,
          nodeKind: n.node_kind,
          hostName: n.display_name,
        })
      ).length;
      return (
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold">
              {t("pluginCatalog.vmKukuvm.engineSummary")}
            </div>
            <Badge variant="secondary" className="font-normal">
              {t("pluginCatalog.vmKukuvm.detectedHosts", {
                count: connectedVmHosts + cloudVmHosts,
              })}
            </Badge>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {providers.map((p) => (
              <Badge key={`${p.pluginId}:${p.engineId}`} variant="outline" className="font-normal">
                {p.displayName} · EmulatorProvider v1
              </Badge>
            ))}
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("pluginCatalog.vmKukuvm.extensibleHint")}
          </p>
        </Card>
      );
    }

    case "kuku.virtual-display":
    case "kuku.labs-gfx":
      return (
        <Card className="flex flex-col gap-2 p-4 shadow-none">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("plugins.richPanelActiveHint")}
          </p>
          {ctx.onOpenLegacyFullSettings && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={ctx.onOpenLegacyFullSettings}
            >
              {t("plugins.openSettingsDetailsBtn")}
            </Button>
          )}
        </Card>
      );

    default:
      return null;
  }
}

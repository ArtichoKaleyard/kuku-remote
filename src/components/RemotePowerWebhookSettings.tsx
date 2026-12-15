import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Webhook } from "lucide-react";
import type { ConnectedHostView, MeshNodeSummary } from "../types/remote";
import {
  DEVICE_META_SYNC_EVENT,
  loadDeviceUserMetaMap,
} from "../utils/deviceMetadata";
import {
  collectPowerWebhookTargets,
  DEVICE_POWER_WEBHOOK_EVENT,
} from "../utils/devicePowerWebhook";
import { PowerWebhookModal } from "./PowerWebhookModal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export interface RemotePowerWebhookSettingsProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  cloudNodes: MeshNodeSummary[];
  hosts: ConnectedHostView[];
  selfDeviceId?: string | null;
  onShowToast?: (msg: string) => void;
  hasHostWolAbove?: boolean;
}

export function RemotePowerWebhookSettings({
  t,
  cloudNodes,
  hosts,
  selfDeviceId,
  onShowToast,
  hasHostWolAbove = false,
}: RemotePowerWebhookSettingsProps) {
  const [expanded, setExpanded] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [modalTarget, setModalTarget] = useState<{
    deviceId: string;
    displayName: string;
  } | null>(null);

  useEffect(() => {
    const handleRefresh = () => setRefreshTick((n) => n + 1);
    window.addEventListener(DEVICE_POWER_WEBHOOK_EVENT, handleRefresh);
    window.addEventListener(DEVICE_META_SYNC_EVENT, handleRefresh);
    return () => {
      window.removeEventListener(DEVICE_POWER_WEBHOOK_EVENT, handleRefresh);
      window.removeEventListener(DEVICE_META_SYNC_EVENT, handleRefresh);
    };
  }, []);

  const targets = useMemo(() => {
    void refreshTick;
    const metaMap = loadDeviceUserMetaMap();
    const remarksByDeviceId: Record<string, string | undefined> = {};
    for (const [id, entry] of Object.entries(metaMap)) {
      if (entry?.remark) {
        remarksByDeviceId[id] = entry.remark;
      }
    }
    return collectPowerWebhookTargets({
      cloudNodes,
      hosts,
      selfDeviceId,
      remarksByDeviceId,
    });
  }, [cloudNodes, hosts, selfDeviceId, refreshTick]);

  const activeCount = useMemo(
    () => targets.filter((item) => item.webhookActive).length,
    [targets]
  );

  return (
    <div
      style={{
        ...(hasHostWolAbove
          ? {
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: 12,
            }
          : {}),
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Webhook className="size-4 text-muted-foreground" aria-hidden="true" />
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text-primary)" }}>
            {t("powerWebhook.settingsSectionTitle")}
          </span>
          <Badge variant={activeCount > 0 ? "default" : "secondary"} className="text-[10.5px]">
            {activeCount > 0
              ? t("powerWebhook.settingsStatusCountBadge", { count: activeCount })
              : t("powerWebhook.settingsStatusOptionalBadge")}
          </Badge>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? (
            <ChevronDown className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5" aria-hidden="true" />
          )}
          <span>{expanded ? t("hostWol.collapseBtn") : t("hostWol.expandConfigureBtn")}</span>
        </Button>
      </div>

      {!expanded ? (
        <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/25 px-3 py-2">
          <button
            type="button"
            className="min-w-0 flex-1 text-left text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded(true)}
          >
            {activeCount > 0
              ? t("powerWebhook.settingsQuickConfigured", { count: activeCount })
              : t("powerWebhook.settingsQuickUnconfigured")}
          </button>
        </div>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
            {t("powerWebhook.settingsSectionDesc")}
          </p>

          {targets.length === 0 ? (
            <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
              {t("powerWebhook.settingsNoDevicesHint")}
            </div>
          ) : (
            <div className="grid gap-1.5">
              {targets.map((item) => (
                <div
                  key={item.deviceId}
                  className="flex items-center justify-between gap-3 rounded-lg border bg-muted/25 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={
                          item.online
                            ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
                            : "size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
                        }
                        aria-hidden="true"
                      />
                      <span className="truncate font-medium text-foreground">
                        {item.displayName}
                      </span>
                      {item.webhookActive && (
                        <>
                          <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                            {t("powerWebhook.enabledBadge")}
                          </Badge>
                          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                            {item.webhook?.triggerMode === "webhook_only"
                              ? t("powerWebhook.modeBadgeOnly")
                              : t("powerWebhook.modeBadgeBoth")}
                          </Badge>
                        </>
                      )}
                      {item.wolReady && (
                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                          {t("hostWol.readyShortBadge")}
                        </Badge>
                      )}
                    </div>
                    {(item.osLabel || (item.wolReady && item.wolMacs.length > 0)) && (
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        {item.osLabel && <span>{item.osLabel}</span>}
                        {item.wolReady && item.wolMacs.length > 0 && (
                          <span className="truncate font-mono">
                            {item.osLabel ? "· " : ""}
                            {item.wolMacs.join(", ")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 shrink-0 px-2.5 text-xs"
                    onClick={() =>
                      setModalTarget({
                        deviceId: item.deviceId,
                        displayName: item.displayName,
                      })
                    }
                  >
                    <Webhook className="size-3.5" aria-hidden="true" />
                    <span>
                      {item.webhook
                        ? t("powerWebhook.configuredActionBtn")
                        : t("powerWebhook.configureActionBtn")}
                    </span>
                  </Button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <PowerWebhookModal
        open={Boolean(modalTarget)}
        onOpenChange={(open) => {
          if (!open) setModalTarget(null);
        }}
        t={t}
        deviceId={modalTarget?.deviceId ?? ""}
        deviceName={modalTarget?.displayName ?? ""}
        onShowToast={onShowToast}
        onSaved={() => setRefreshTick((n) => n + 1)}
      />
    </div>
  );
}

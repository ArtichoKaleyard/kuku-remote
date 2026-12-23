import {
  ArrowLeftRight,
  FolderOpen,
  FolderSync,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { remoteApi } from "../api/remote";
import type { ConnectedHostView } from "../types/remote";
import {
  computeFolderMappingPlan,
  DEFAULT_FOLDER_EXCLUDES,
  executeFolderMappingSync,
  type FolderMappingDirection,
  type FolderMappingPlan,
  type FolderMappingRule,
} from "../plugins/folderMappingEngine";

export interface FolderMappingPanelProps {
  open: boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
  hosts: ConnectedHostView[];
  selectedDeviceId: string;
  rules: FolderMappingRule[];
  onRulesChanged: (next: FolderMappingRule[]) => void;
  onClose: () => void;
  onShowToast?: (msg: string) => void;
}

const DIRECTION_OPTIONS: readonly FolderMappingDirection[] = [
  "bidirectional",
  "local_to_remote",
  "remote_to_local",
  "readonly_mirror",
];

function directionLabelKey(dir: FolderMappingDirection): string {
  switch (dir) {
    case "local_to_remote":
      return "folderMapping.dirPush";
    case "remote_to_local":
      return "folderMapping.dirPull";
    case "readonly_mirror":
      return "folderMapping.dirReadonly";
    case "bidirectional":
    default:
      return "folderMapping.dirBidirectional";
  }
}

export function FolderMappingPanel({
  open,
  t,
  hosts,
  selectedDeviceId,
  rules,
  onRulesChanged,
  onClose,
  onShowToast,
}: FolderMappingPanelProps) {
  const connectedHosts = useMemo(
    () => hosts.filter((h) => h.connected && h.targets.length > 0),
    [hosts]
  );

  const initialHostId =
    connectedHosts.find((h) => h.host_id === selectedDeviceId)?.host_id ??
    connectedHosts[0]?.host_id ??
    "";

  const [hostId, setHostId] = useState(initialHostId);
  const [name, setName] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [direction, setDirection] = useState<FolderMappingDirection>("bidirectional");
  const [excludePatterns, setExcludePatterns] = useState(DEFAULT_FOLDER_EXCLUDES);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);
  const [previewByRuleId, setPreviewByRuleId] = useState<Record<string, FolderMappingPlan>>({});

  const effectiveHost =
    connectedHosts.find((h) => h.host_id === hostId) ?? connectedHosts[0] ?? null;

  const handleBrowseLocal = async () => {
    try {
      const res = await remoteApi.listLocalFiles(localPath.trim() || null);
      if (res.current_path) {
        setLocalPath(res.current_path);
      }
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseRemote = async () => {
    if (!effectiveHost || !effectiveHost.targets[0]) return;
    try {
      const res = await remoteApi.listRemoteFiles(
        effectiveHost.host_id,
        effectiveHost.targets[0].id,
        remotePath.trim() || null
      );
      if (res.current_path) {
        setRemotePath(res.current_path);
      }
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateRule = () => {
    if (!effectiveHost || !effectiveHost.targets[0]) {
      onShowToast?.(t("folderMapping.noConnectedDevice"));
      return;
    }
    const cleanLocal = localPath.trim();
    const cleanRemote = remotePath.trim();
    if (!cleanLocal || !cleanRemote) {
      onShowToast?.(t("folderMapping.pathsRequired"));
      return;
    }
    const newRule: FolderMappingRule = {
      id: `fm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim() || `${effectiveHost.host_name}`,
      deviceId: effectiveHost.host_id,
      deviceName: effectiveHost.host_name,
      targetId: effectiveHost.targets[0].id,
      localPath: cleanLocal,
      remotePath: cleanRemote,
      direction,
      excludePatterns: excludePatterns.trim(),
      enabled: true,
    };
    onRulesChanged([newRule, ...rules]);
    setName("");
    onShowToast?.(t("folderMapping.ruleAddedToast"));
  };

  const handlePreview = async (rule: FolderMappingRule) => {
    setBusyRuleId(rule.id);
    try {
      const [loc, rem] = await Promise.all([
        remoteApi.listLocalFiles(rule.localPath),
        remoteApi.listRemoteFiles(rule.deviceId, rule.targetId, rule.remotePath),
      ]);
      const plan = computeFolderMappingPlan(
        loc.entries,
        rem.entries,
        rule.direction,
        rule.excludePatterns,
        rule.localPath,
        rule.remotePath
      );
      setPreviewByRuleId((prev) => ({ ...prev, [rule.id]: plan }));
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRuleId(null);
    }
  };

  const handleSync = async (rule: FolderMappingRule) => {
    setBusyRuleId(rule.id);
    try {
      const res = await executeFolderMappingSync(rule, {
        listLocal: (p) => remoteApi.listLocalFiles(p),
        listRemote: (h, tg, p) => remoteApi.listRemoteFiles(h, tg, p),
        pushFile: async (h, tg, lp, rd) => {
          const out = await remoteApi.pushLocalFileToRemote(h, tg, lp, rd);
          return { ok: true, detail: out.detail };
        },
        pullFile: async (h, tg, rp, ld) => {
          const out = await remoteApi.pullRemoteFileToLocal(h, tg, rp, ld);
          return { ok: true, detail: out.detail };
        },
      });
      const summary = t("folderMapping.syncResultSummary", {
        uploaded: res.uploaded,
        downloaded: res.downloaded,
        skipped: res.skipped,
        errors: res.errors.length,
      });
      onRulesChanged(
        rules.map((r) =>
          r.id === rule.id
            ? { ...r, lastSyncAtMs: res.completedAtMs, lastSyncSummary: summary }
            : r
        )
      );
      onShowToast?.(summary);
      await handlePreview(rule);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRuleId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="w-[min(calc(100dvw-24px),46rem)] max-h-[84dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderSync className="size-4 text-primary" />
            <span>{t("folderMapping.title")}</span>
          </DialogTitle>
          <DialogDescription>{t("folderMapping.subtitle")}</DialogDescription>
        </DialogHeader>

        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="text-xs font-semibold">{t("folderMapping.newRuleTitle")}</div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("folderMapping.targetDeviceLabel")}
              </label>
              <select
                value={effectiveHost?.host_id ?? ""}
                onChange={(ev) => setHostId(ev.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
              >
                {connectedHosts.length === 0 && (
                  <option value="">{t("folderMapping.noConnectedDevice")}</option>
                )}
                {connectedHosts.map((h) => (
                  <option key={h.host_id} value={h.host_id}>
                    {h.host_name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("folderMapping.ruleNameLabel")}
              </label>
              <Input
                value={name}
                onChange={(ev) => setName(ev.target.value)}
                placeholder={t("folderMapping.ruleNamePlaceholder")}
                className="h-9 text-xs"
              />
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("folderMapping.localPathLabel")}
              </label>
              <div className="flex gap-1.5">
                <Input
                  value={localPath}
                  onChange={(ev) => setLocalPath(ev.target.value)}
                  placeholder="/Users/me/Projects"
                  className="h-9 font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0 gap-1 px-2.5"
                  onClick={() => void handleBrowseLocal()}
                >
                  <FolderOpen className="size-3.5" />
                  {t("folderMapping.browseBtn")}
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("folderMapping.remotePathLabel")}
              </label>
              <div className="flex gap-1.5">
                <Input
                  value={remotePath}
                  onChange={(ev) => setRemotePath(ev.target.value)}
                  placeholder="/home/user/workspace"
                  className="h-9 font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0 gap-1 px-2.5"
                  disabled={!effectiveHost}
                  onClick={() => void handleBrowseRemote()}
                >
                  <FolderOpen className="size-3.5" />
                  {t("folderMapping.browseBtn")}
                </Button>
              </div>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("folderMapping.directionLabel")}
              </label>
              <select
                value={direction}
                onChange={(ev) => setDirection(ev.target.value as FolderMappingDirection)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
              >
                {DIRECTION_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {t(directionLabelKey(opt))}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("folderMapping.excludesLabel")}
              </label>
              <Input
                value={excludePatterns}
                onChange={(ev) => setExcludePatterns(ev.target.value)}
                className="h-9 font-mono text-xs"
              />
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            className="self-end gap-1.5"
            onClick={handleCreateRule}
          >
            <Plus className="size-3.5" />
            {t("folderMapping.addRuleBtn")}
          </Button>
        </Card>

        <div className="flex flex-col gap-2.5">
          {rules.length === 0 ? (
            <Card className="p-6 text-center text-xs text-muted-foreground shadow-none">
              {t("folderMapping.emptyRules")}
            </Card>
          ) : (
            rules.map((rule) => {
              const plan = previewByRuleId[rule.id];
              const isBusy = busyRuleId === rule.id;
              return (
                <Card key={rule.id} className="flex flex-col gap-2.5 p-4 shadow-none">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold">{rule.name}</span>
                        <Badge variant="secondary" className="font-normal">
                          {rule.deviceName}
                        </Badge>
                        <Badge variant="outline" className="font-normal">
                          {t(directionLabelKey(rule.direction))}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                        <span className="truncate">{rule.localPath}</span>
                        <ArrowLeftRight className="size-3 shrink-0" />
                        <span className="truncate">{rule.remotePath}</span>
                      </div>
                      {rule.lastSyncSummary && (
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {rule.lastSyncSummary}
                        </div>
                      )}
                    </div>
                    <Switch
                      checked={rule.enabled}
                      onCheckedChange={(checked) =>
                        onRulesChanged(
                          rules.map((r) => (r.id === rule.id ? { ...r, enabled: checked } : r))
                        )
                      }
                    />
                  </div>

                  {plan && (
                    <div className="rounded-md border border-border/70 bg-muted/30 p-2.5 text-[11px]">
                      <div className="font-medium">
                        {t("folderMapping.previewSummary", {
                          upload: plan.toUpload.length,
                          download: plan.toDownload.length,
                          skipped: plan.skippedCount,
                          excluded: plan.excludedCount,
                        })}
                      </div>
                      {(plan.toUpload.length > 0 || plan.toDownload.length > 0) && (
                        <div className="mt-1.5 flex max-h-28 flex-col gap-0.5 overflow-y-auto font-mono text-[10.5px] text-muted-foreground">
                          {plan.toUpload.slice(0, 12).map((item) => (
                            <div key={`up:${item.name}`}>↑ {item.name}</div>
                          ))}
                          {plan.toDownload.slice(0, 12).map((item) => (
                            <div key={`dn:${item.name}`}>↓ {item.name}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 px-2.5 text-xs"
                      disabled={isBusy}
                      onClick={() => void handlePreview(rule)}
                    >
                      {t("folderMapping.previewBtn")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 gap-1 px-2.5 text-xs"
                      disabled={isBusy || !rule.enabled}
                      onClick={() => void handleSync(rule)}
                    >
                      <RefreshCw className={`size-3 ${isBusy ? "animate-spin" : ""}`} />
                      {t("folderMapping.syncNowBtn")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
                      onClick={() => onRulesChanged(rules.filter((r) => r.id !== rule.id))}
                    >
                      <Trash2 className="size-3" />
                      {t("folderMapping.deleteBtn")}
                    </Button>
                  </div>
                </Card>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

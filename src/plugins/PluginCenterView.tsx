import {
  CheckCircle2,
  ChevronRight,
  Flag,
  Layers,
  PackagePlus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getOfficialPluginDescriptor } from "./officialCatalog";
import {
  detectLegacyPluginMigrations,
  isStorePluginChannel,
  pluginRegistry,
  usePluginsSnapshot,
} from "./pluginRegistry";
import { PluginSettingsSchemaForm } from "./PluginSettingsSchemaForm";
import { PluginSlotErrorBoundary } from "./PluginSlotHost";
import type {
  LegacyMigrationSignals,
  OfficialPluginDescriptor,
  OfficialPluginId,
  PluginCategory,
} from "./pluginTypes";

const LazyOfficialPluginRichPanel = lazy(() =>
  import("./OfficialPluginSettingsPanels").then((m) => ({
    default: m.OfficialPluginRichPanel,
  }))
);

export interface PluginCenterViewProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  isWebRuntime: boolean;
  isNativeMobilePlatform: boolean;
  migrationSignals?: LegacyMigrationSignals;
  initialFocusPluginId?: OfficialPluginId | null;
  cloudApiBase?: string;
  killSwitchPubkeyHex?: string;
  authToken?: string;
  onShowToast?: (msg: string) => void;
  onOpenSettingsSection?: (section: "general" | "display" | "security" | "account" | "extensions") => void;
  onOpenPluginWorkspace?: (pluginId: OfficialPluginId) => void;
  richPanelContext?: Record<string, unknown>;
}

const CATEGORY_ORDER: readonly ("all" | PluginCategory)[] = [
  "all",
  "ops",
  "display",
  "input",
  "security",
];

function getCategoryLabelKey(cat: "all" | PluginCategory): string {
  switch (cat) {
    case "ops":
      return "plugins.catOps";
    case "display":
      return "plugins.catDisplay";
    case "input":
      return "plugins.catInput";
    case "security":
      return "plugins.catSecurity";
    case "all":
    default:
      return "plugins.catAll";
  }
}

export function PluginCenterView({
  t,
  isWebRuntime,
  isNativeMobilePlatform,
  migrationSignals,
  initialFocusPluginId,
  cloudApiBase,
  killSwitchPubkeyHex,
  authToken,
  onShowToast,
  onOpenSettingsSection,
  onOpenPluginWorkspace,
  richPanelContext,
}: PluginCenterViewProps) {
  const snapshot = usePluginsSnapshot();
  const isStore = isStorePluginChannel();
  const platformCtx = useMemo(
    () => ({
      isWebRuntime,
      isNativeMobilePlatform,
      isStoreChannel: isStore,
    }),
    [isWebRuntime, isNativeMobilePlatform, isStore]
  );

  const visibleCatalog = useMemo(
    () => pluginRegistry.getVisibleCatalog(platformCtx),
    [platformCtx, snapshot]
  );

  const detectedMigrations = useMemo(
    () =>
      migrationSignals
        ? detectLegacyPluginMigrations(migrationSignals, snapshot, platformCtx)
        : [],
    [migrationSignals, snapshot, platformCtx]
  );

  const [selectedCategory, setSelectedCategory] = useState<"all" | PluginCategory>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [configPluginId, setConfigPluginId] = useState<OfficialPluginId | null>(
    initialFocusPluginId ?? null
  );
  const [uninstallPluginId, setUninstallPluginId] = useState<OfficialPluginId | null>(null);
  const [purgeOnUninstall, setPurgeOnUninstall] = useState(false);
  const [installDialogOpen, setInstallDialogOpen] = useState(false);
  const [installFileName, setInstallFileName] = useState("");
  const [installBase64, setInstallBase64] = useState("");
  const [installPubkeyHex, setInstallPubkeyHex] = useState("");
  const [installAutoEnable, setInstallAutoEnable] = useState(true);
  const [installBusy, setInstallBusy] = useState(false);
  const [installFeedback, setInstallFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [cloudCatalogCount, setCloudCatalogCount] = useState<number | null>(null);
  const [reportPluginId, setReportPluginId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState("security");
  const [reportDetail, setReportDetail] = useState("");
  const [reportBusy, setReportBusy] = useState(false);

  const enabledCount = useMemo(
    () =>
      visibleCatalog.filter((p) => {
        const st = snapshot.plugins[p.id];
        return Boolean(st && st.installed && st.enabled && !st.quarantined);
      }).length,
    [visibleCatalog, snapshot]
  );

  const filteredPlugins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return visibleCatalog.filter((p) => {
      if (selectedCategory !== "all" && p.category !== selectedCategory) return false;
      if (!q) return true;
      const hay = `${p.id} ${t(p.titleKey)} ${t(p.descKey)} ${t(p.keywordsKey)} ${p.keywords}`.toLowerCase();
      return hay.includes(q);
    });
  }, [visibleCatalog, selectedCategory, searchQuery, t]);

  const configPlugin: OfficialPluginDescriptor | undefined = configPluginId
    ? getOfficialPluginDescriptor(configPluginId)
    : undefined;
  const uninstallPlugin: OfficialPluginDescriptor | undefined = uninstallPluginId
    ? getOfficialPluginDescriptor(uninstallPluginId)
    : undefined;

  const handleTogglePlugin = (plugin: OfficialPluginDescriptor, checked: boolean) => {
    if (checked) {
      const ok = pluginRegistry.enablePlugin(plugin.id);
      if (ok) {
        onShowToast?.(t("plugins.enabledToast", { name: t(plugin.titleKey) }));
      }
    } else {
      pluginRegistry.disablePlugin(plugin.id);
      onShowToast?.(t("plugins.disabledToast", { name: t(plugin.titleKey) }));
    }
  };

  const handleConfirmUninstall = () => {
    if (!uninstallPlugin) return;
    pluginRegistry.uninstallPlugin(uninstallPlugin.id, {
      purgeConfig: purgeOnUninstall,
    });
    onShowToast?.(
      t(
        purgeOnUninstall
          ? "plugins.uninstalledPurgedToast"
          : "plugins.uninstalledKeepCfgToast",
        { name: t(uninstallPlugin.titleKey) }
      )
    );
    setUninstallPluginId(null);
    setPurgeOnUninstall(false);
  };

  const MAX_LOCAL_KPK_BYTES = 15 * 1024 * 1024;
  const effectiveCloudBase = (cloudApiBase ?? "").trim();

  const handleSelectKpkFile = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    setInstallFeedback(null);
    if (!file) return;
    if (file.size > MAX_LOCAL_KPK_BYTES) {
      setInstallFeedback({ ok: false, message: t("plugins.kpkTooLargeErr") });
      ev.target.value = "";
      return;
    }
    setInstallFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = raw.indexOf(",");
      setInstallBase64(commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw);
    };
    reader.readAsDataURL(file);
  };

  const handleInstallLocalKpk = async () => {
    if (typeof __KUKU_STORE_CHANNEL__ !== "undefined" && __KUKU_STORE_CHANNEL__) {
      return;
    }
    if (!installBase64) {
      setInstallFeedback({ ok: false, message: t("plugins.kpkSelectFileErr") });
      return;
    }
    const pubkey = installPubkeyHex.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) {
      setInstallFeedback({ ok: false, message: t("plugins.kpkInvalidPubkeyErr") });
      return;
    }
    setInstallBusy(true);
    setInstallFeedback(null);
    try {
      const remoteMod = await import("@/api/remote");
      const manifest = await remoteMod.installNativePluginKpkBase64(
        installBase64,
        pubkey,
        installAutoEnable
      );
      const msg = t("plugins.kpkInstallSuccess", {
        id: manifest.id,
        version: manifest.version,
      });
      setInstallFeedback({ ok: true, message: msg });
      onShowToast?.(msg);
      const snap = await remoteMod.getNativePluginHostSnapshot();
      if (snap && typeof snap === "object") {
        pluginRegistry.applyNativeSnapshot(
          snap as Parameters<typeof pluginRegistry.applyNativeSnapshot>[0]
        );
      }
    } catch (err) {
      setInstallFeedback({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstallBusy(false);
    }
  };

  const handleSyncCloudMarket = async () => {
    if (typeof __KUKU_STORE_CHANNEL__ !== "undefined" && __KUKU_STORE_CHANNEL__) {
      return;
    }
    if (!effectiveCloudBase) {
      onShowToast?.(t("plugins.cloudBaseMissingToast"));
      return;
    }
    setSyncBusy(true);
    try {
      const remoteMod = await import("@/api/remote");
      const items = await remoteMod.fetchCloudPluginCatalog(effectiveCloudBase, {
        platform: isNativeMobilePlatform ? "android_full" : isWebRuntime ? "web" : "desktop",
        flavor: "full",
        channel: "website",
        hostApi: 1,
      });
      setCloudCatalogCount(items.length);
      let disabledCount = 0;
      const crlJson = await remoteMod.fetchCloudPluginRevocations(effectiveCloudBase);
      if (crlJson && killSwitchPubkeyHex && /^[0-9a-fA-F]{64}$/.test(killSwitchPubkeyHex.trim())) {
        try {
          const disabled = await remoteMod.syncNativePluginRevocationsJson(
            crlJson,
            killSwitchPubkeyHex.trim()
          );
          disabledCount = disabled.length;
        } catch {
          // Ignore non-native web preview CRL persistence errors.
        }
      }
      onShowToast?.(
        t("plugins.marketSyncedToast", {
          count: items.length,
          revoked: disabledCount,
        })
      );
    } catch (err) {
      onShowToast?.(
        t("plugins.marketSyncFailedToast", {
          error: err instanceof Error ? err.message : String(err),
        })
      );
    } finally {
      setSyncBusy(false);
    }
  };

  const handleSubmitReport = async () => {
    if (typeof __KUKU_STORE_CHANNEL__ !== "undefined" && __KUKU_STORE_CHANNEL__) {
      return;
    }
    if (!reportPluginId || !effectiveCloudBase) {
      onShowToast?.(t("plugins.cloudBaseMissingToast"));
      return;
    }
    setReportBusy(true);
    try {
      const remoteMod = await import("@/api/remote");
      const ok = await remoteMod.submitCloudPluginAbuseReport(
        effectiveCloudBase,
        reportPluginId,
        reportReason.trim() || "security",
        reportDetail.trim(),
        authToken
      );
      if (ok) {
        onShowToast?.(t("plugins.reportSubmittedToast"));
        setReportPluginId(null);
        setReportDetail("");
      } else {
        onShowToast?.(t("plugins.reportFailedToast"));
      }
    } catch {
      onShowToast?.(t("plugins.reportFailedToast"));
    } finally {
      setReportBusy(false);
    }
  };

  const pageTitle = isStore ? t("plugins.navTitleStore") : t("plugins.navTitle");
  const pageSubtitle = isStore ? t("plugins.subtitleStore") : t("plugins.subtitleWebsite");

  return (
    <section className="ku-page mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 py-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Puzzle className="size-5 text-primary" />
            <h2 className="text-lg font-semibold tracking-tight">{pageTitle}</h2>
            <Badge variant="secondary" className="font-normal">
              {t("plugins.enabledCountBadge", {
                enabled: enabledCount,
                total: visibleCatalog.length,
              })}
            </Badge>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {pageSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isStore && !isWebRuntime && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                setInstallFeedback(null);
                setInstallDialogOpen(true);
              }}
            >
              <PackagePlus className="size-3.5" />
              {t("plugins.installLocalKpkBtn")}
            </Button>
          )}
          {!isStore && effectiveCloudBase && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={syncBusy}
              onClick={() => {
                void handleSyncCloudMarket();
              }}
            >
              <RefreshCw className={`size-3.5 ${syncBusy ? "animate-spin" : ""}`} />
              {cloudCatalogCount !== null
                ? t("plugins.syncMarketCountBtn", { count: cloudCatalogCount })
                : t("plugins.syncMarketBtn")}
            </Button>
          )}
          {enabledCount > 0 && onOpenSettingsSection && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => onOpenSettingsSection("extensions")}
            >
              <Settings2 className="size-3.5" />
              {t("plugins.openExtensionsSettingsBtn")}
            </Button>
          )}
        </div>
      </header>

      {detectedMigrations.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/10 p-4 shadow-none">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Sparkles className="size-4 text-amber-600 dark:text-amber-400" />
                <span>{t("plugins.migrationBannerTitle")}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t("plugins.migrationBannerDesc", {
                  count: detectedMigrations.length,
                })}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {detectedMigrations.map((id) => {
                  const desc = getOfficialPluginDescriptor(id);
                  return (
                    <Badge key={id} variant="outline" className="text-[11px]">
                      {desc ? t(desc.titleKey) : id}
                    </Badge>
                  );
                })}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  pluginRegistry.restoreDetectedPlugins(detectedMigrations);
                  onShowToast?.(
                    t("plugins.migrationRestoredToast", {
                      count: detectedMigrations.length,
                    })
                  );
                }}
              >
                {t("plugins.migrationRestoreAllBtn")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => pluginRegistry.dismissMigrationPrompt()}
              >
                {t("plugins.migrationDismissBtn")}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="text"
            value={searchQuery}
            onChange={(ev) => setSearchQuery(ev.target.value)}
            placeholder={t("plugins.searchPlaceholder")}
            className="h-9 pl-8 text-xs"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {CATEGORY_ORDER.map((cat) => (
            <Button
              key={cat}
              type="button"
              size="sm"
              variant={selectedCategory === cat ? "secondary" : "ghost"}
              className="h-8 text-xs"
              onClick={() => setSelectedCategory(cat)}
            >
              {t(getCategoryLabelKey(cat))}
            </Button>
          ))}
        </div>
      </div>

      {filteredPlugins.length === 0 ? (
        <Card className="p-8 text-center text-xs text-muted-foreground shadow-none">
          {t("plugins.emptySearchResult")}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredPlugins.map((plugin) => {
            const st = snapshot.plugins[plugin.id];
            const isInstalled = Boolean(st?.installed);
            const isEnabled = Boolean(st && st.installed && st.enabled && !st.quarantined);
            const isQuarantined = Boolean(st?.quarantined);
            const canOpenWorkspace =
              isEnabled &&
              (plugin.id === "kuku.screen-wall" ||
                plugin.id === "kuku.file-tools" ||
                plugin.id === "kuku.terminal") &&
              Boolean(onOpenPluginWorkspace);

            return (
              <Card
                key={plugin.id}
                data-plugin-card={plugin.id}
                className="flex flex-col gap-3 p-4 shadow-none"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold">{t(plugin.titleKey)}</h3>
                      <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                        v{plugin.version}
                      </Badge>
                      <Badge variant="secondary" className="h-4 gap-0.5 px-1.5 text-[10px] font-normal">
                        <ShieldCheck className="size-2.5" />
                        {t("plugins.officialBadge")}
                      </Badge>
                      {plugin.topology === "dual_peer" && (
                        <Badge variant="outline" className="h-4 gap-0.5 px-1.5 text-[10px] font-normal">
                          <Layers className="size-2.5" />
                          {t("plugins.dualPeerBadge")}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {t(plugin.descKey)}
                    </p>
                  </div>

                  {!isQuarantined && (
                    <Switch
                      checked={isEnabled}
                      aria-label={t(plugin.titleKey)}
                      onCheckedChange={(checked) => handleTogglePlugin(plugin, checked)}
                    />
                  )}
                </div>

                {isQuarantined && (
                  <div className="flex items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-destructive">
                        <ShieldAlert className="size-3.5" />
                        <span>{t("plugins.quarantinedTitle")}</span>
                      </div>
                      {st?.lastError && (
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {st.lastError}
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 gap-1 text-[11px]"
                      onClick={() => {
                        pluginRegistry.clearPluginQuarantine(plugin.id);
                        onShowToast?.(
                          t("plugins.quarantineClearedToast", { name: t(plugin.titleKey) })
                        );
                      }}
                    >
                      <RotateCcw className="size-3" />
                      {t("plugins.resetQuarantineBtn")}
                    </Button>
                  </div>
                )}

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <CheckCircle2
                      className={`size-3.5 ${isEnabled ? "text-emerald-500" : "text-muted-foreground/50"}`}
                    />
                    <span>
                      {isQuarantined
                        ? t("plugins.statusQuarantined")
                        : isEnabled
                          ? t("plugins.statusEnabled")
                          : isInstalled
                            ? t("plugins.statusDisabled")
                            : isStore
                              ? t("plugins.statusDisabled")
                              : t("plugins.statusNotEnabled")}
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {canOpenWorkspace && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs"
                        onClick={() => onOpenPluginWorkspace?.(plugin.id)}
                      >
                        {t("plugins.openBtn")}
                        <ChevronRight className="size-3.5" />
                      </Button>
                    )}
                    {isEnabled && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs"
                        onClick={() => setConfigPluginId(plugin.id)}
                      >
                        <Settings2 className="size-3" />
                        {t("plugins.configureBtn")}
                      </Button>
                    )}
                    {!isStore && effectiveCloudBase && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                        onClick={() => {
                          setReportPluginId(plugin.id);
                          setReportReason("security");
                          setReportDetail("");
                        }}
                      >
                        <Flag className="size-3" />
                        {t("plugins.reportBtn")}
                      </Button>
                    )}
                    {!isStore && isInstalled && !isEnabled && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => {
                          setPurgeOnUninstall(false);
                          setUninstallPluginId(plugin.id);
                        }}
                      >
                        <Trash2 className="size-3" />
                        {t("plugins.removeBtn")}
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={Boolean(configPlugin)}
        onOpenChange={(open) => {
          if (!open) setConfigPluginId(null);
        }}
      >
        <DialogContent className="max-h-[82vh] max-w-xl overflow-y-auto">
          {configPlugin && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <span>{t(configPlugin.titleKey)}</span>
                  <Badge variant="outline" className="text-[10px] font-normal">
                    v{configPlugin.version}
                  </Badge>
                </DialogTitle>
                <DialogDescription>{t(configPlugin.descKey)}</DialogDescription>
              </DialogHeader>

              <PluginSlotErrorBoundary pluginId={configPlugin.id}>
                <div className="flex flex-col gap-4 py-1">
                  <PluginSettingsSchemaForm plugin={configPlugin} t={t} />
                  {configPlugin.hasRichSettingsPanel && (
                    <Suspense
                      fallback={
                        <div className="rounded-lg border border-border/60 p-3 text-xs text-muted-foreground">
                          {t("plugins.loadingPanel")}
                        </div>
                      }
                    >
                      <LazyOfficialPluginRichPanel
                        pluginId={configPlugin.id}
                        t={t}
                        context={richPanelContext}
                      />
                    </Suspense>
                  )}
                </div>
              </PluginSlotErrorBoundary>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConfigPluginId(null)}
                >
                  {t("plugins.closeBtn")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(uninstallPlugin)}
        onOpenChange={(open) => {
          if (!open) {
            setUninstallPluginId(null);
            setPurgeOnUninstall(false);
          }
        }}
      >
        <DialogContent className="max-w-md">
          {uninstallPlugin && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("plugins.uninstallTitle", { name: t(uninstallPlugin.titleKey) })}
                </DialogTitle>
                <DialogDescription>{t("plugins.uninstallDesc")}</DialogDescription>
              </DialogHeader>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/30 p-3 text-xs">
                <input
                  type="checkbox"
                  checked={purgeOnUninstall}
                  onChange={(ev) => setPurgeOnUninstall(ev.target.checked)}
                  className="mt-0.5"
                />
                <span>{t("plugins.purgeConfigLabel")}</span>
              </label>

              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setUninstallPluginId(null);
                    setPurgeOnUninstall(false);
                  }}
                >
                  {t("plugins.cancelBtn")}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={handleConfirmUninstall}
                >
                  {t("plugins.confirmRemoveBtn")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {!isStore && (
        <Dialog
          open={installDialogOpen}
          onOpenChange={(open) => {
            if (!open) setInstallDialogOpen(false);
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t("plugins.installKpkTitle")}</DialogTitle>
              <DialogDescription>{t("plugins.installKpkDesc")}</DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3 text-xs">
              <div className="flex flex-col gap-1">
                <label className="font-medium">{t("plugins.kpkFileLabel")}</label>
                <input
                  type="file"
                  accept=".kpk,.zip"
                  onChange={handleSelectKpkFile}
                  className="text-xs"
                />
                {installFileName && (
                  <span className="text-[11px] text-muted-foreground">{installFileName}</span>
                )}
              </div>

              <div className="flex flex-col gap-1">
                <label className="font-medium">{t("plugins.kpkPubkeyLabel")}</label>
                <Input
                  type="text"
                  value={installPubkeyHex}
                  onChange={(ev) => setInstallPubkeyHex(ev.target.value)}
                  placeholder={t("plugins.kpkPubkeyPlaceholder")}
                  className="h-8 font-mono text-[11px]"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={installAutoEnable}
                  onChange={(ev) => setInstallAutoEnable(ev.target.checked)}
                />
                <span>{t("plugins.kpkAutoEnableLabel")}</span>
              </label>

              {installFeedback && (
                <div
                  className={`rounded-md border px-3 py-2 text-[11px] ${
                    installFeedback.ok
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "border-destructive/40 bg-destructive/10 text-destructive"
                  }`}
                >
                  {installFeedback.message}
                </div>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setInstallDialogOpen(false)}
              >
                {t("plugins.cancelBtn")}
              </Button>
              <Button
                type="button"
                disabled={installBusy}
                onClick={() => {
                  void handleInstallLocalKpk();
                }}
              >
                {t("plugins.kpkVerifyInstallBtn")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {!isStore && (
        <Dialog
          open={Boolean(reportPluginId)}
          onOpenChange={(open) => {
            if (!open) setReportPluginId(null);
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t("plugins.reportTitle")}</DialogTitle>
              <DialogDescription>
                {reportPluginId ?? ""}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3 text-xs">
              <div className="flex flex-col gap-1">
                <label className="font-medium">{t("plugins.reportReasonLabel")}</label>
                <Input
                  type="text"
                  value={reportReason}
                  onChange={(ev) => setReportReason(ev.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="font-medium">{t("plugins.reportDetailLabel")}</label>
                <textarea
                  value={reportDetail}
                  onChange={(ev) => setReportDetail(ev.target.value)}
                  rows={3}
                  className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setReportPluginId(null)}
              >
                {t("plugins.cancelBtn")}
              </Button>
              <Button
                type="button"
                disabled={reportBusy}
                onClick={() => {
                  void handleSubmitReport();
                }}
              >
                {t("plugins.reportSubmitBtn")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

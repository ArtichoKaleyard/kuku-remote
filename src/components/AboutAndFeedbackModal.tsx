import { LoaderCircle, MessagesSquare, X } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { isIosClient, isIpadClient, listenHostEvent, remoteApi } from "../api/remote";
import { CLOUD_COMPILED_IN, isCloudEnabled } from "../config/cloudFeature";
import { AppUpdateCard } from "./UpdateAndAnnouncementCenter";
import { useBackdropClose } from "./RemoteModals";
import { KrSelect } from "./KrSelect";
import { attachGithubIssueToFeedbackDescription } from "../utils/githubIssueRef";
import type {
  BuildFlavorInfo,
  CloudFeedbackLookupTicket,
  CloudFeedbackStatusItem,
  DiagnosticLogSnapshot,
  FeedbackScreenshotUpload,
  FeedbackSystemDiagnostics,
  PublicChangelogEntry,
} from "../types/remote";

const LOCAL_TICKETS_KEY = "kuku_remote_feedback_tickets_v1";

function loadSavedTickets(): CloudFeedbackLookupTicket[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_TICKETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (it) =>
          it &&
          typeof it.feedback_id === "string" &&
          typeof it.lookup_token === "string" &&
          it.feedback_id.length > 0 &&
          it.lookup_token.length > 0
      )
      .slice(0, 30);
  } catch {
    return [];
  }
}

function saveTicket(ticket: CloudFeedbackLookupTicket): CloudFeedbackLookupTicket[] {
  const cur = loadSavedTickets().filter((x) => x.feedback_id !== ticket.feedback_id);
  const next = [ticket, ...cur].slice(0, 30);
  try {
    window.localStorage.setItem(LOCAL_TICKETS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

function detectLocalSystemPreview(flavorInfo: BuildFlavorInfo | null): FeedbackSystemDiagnostics {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isIosOrIpad =
    flavorInfo?.os_platform === "ios" ||
    flavorInfo?.os_platform === "ipados" ||
    isIosClient();

  let osVer = flavorInfo?.os_platform ?? "unknown";
  const iosLikeMatch = ua.match(/OS ([0-9_]+) like Mac OS X/i);
  const macMatch = ua.match(/Mac OS X ([0-9_]+)/i);
  const winMatch = ua.match(/Windows NT ([0-9.]+)/i);
  const androidMatch = ua.match(/Android ([0-9.]+)/i);
  if (isIosOrIpad) {
    if (isIpadClient()) {
      osVer = iosLikeMatch ? `iPadOS ${iosLikeMatch[1].replace(/_/g, ".")}` : "iPadOS";
    } else {
      osVer = iosLikeMatch ? `iOS ${iosLikeMatch[1].replace(/_/g, ".")}` : "iOS";
    }
  } else if (macMatch) {
    osVer = `macOS ${macMatch[1].replace(/_/g, ".")}`;
  } else if (winMatch) {
    osVer = `Windows NT ${winMatch[1]}`;
  } else if (androidMatch) {
    osVer = `Android ${androidMatch[1]}`;
  } else if (/Linux/i.test(ua)) {
    osVer = "Linux";
  }

  const rawArch = (flavorInfo?.cpu_arch ?? "").trim().toLowerCase();
  let cpuArch: string;
  if (rawArch) {
    cpuArch =
      rawArch === "aarch64" || rawArch === "arm64"
        ? "arm64"
        : rawArch === "x86_64" || rawArch === "amd64" || rawArch === "x64"
        ? "x64"
        : rawArch;
  } else if (
    isIosOrIpad ||
    /arm64|aarch64/i.test(ua) ||
    (flavorInfo?.os_platform ?? "").toLowerCase().includes("arm64")
  ) {
    cpuArch = "arm64";
  } else {
    cpuArch = "x64";
  }

  let scr: string | null = null;
  if (typeof window !== "undefined" && window.screen) {
    const baseScr = `${window.screen.width}×${window.screen.height} @${window.devicePixelRatio || 1}x`;
    const vw = Math.round(window.innerWidth || 0);
    const vh = Math.round(window.innerHeight || 0);
    const hasSplitViewport =
      vw > 0 &&
      vh > 0 &&
      (vw !== window.screen.width || vh !== window.screen.height);
    scr = hasSplitViewport ? `${baseScr} (viewport ${vw}×${vh})` : baseScr;
  }

  const mem =
    typeof navigator !== "undefined" && "deviceMemory" in navigator
      ? Number((navigator as unknown as { deviceMemory?: number }).deviceMemory) || null
      : null;

  return {
    os_platform: flavorInfo?.os_platform ?? "desktop",
    os_version: osVer,
    cpu_arch: cpuArch,
    memory_gb: mem,
    screen_info: scr,
    extra_summary: flavorInfo?.flavor ? `edition=${flavorInfo.flavor}` : null,
  };
}

interface AboutAndFeedbackModalProps {
  open: boolean;
  initialTab?: "about" | "feedback" | "history";
  initialCategory?: string;
  onClose: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  language: string;
  flavorInfo: BuildFlavorInfo | null;
  accountEmail?: string | null;
  isSignedIn?: boolean;
  onFeedbackSeen?: (latestMs: number) => void;
  onShowToast: (msg: string) => void;
  hasActiveRemoteSession?: boolean;
}

export function AboutAndFeedbackModal(props: AboutAndFeedbackModalProps) {
  const feedbackFormId = React.useId();
  const {
    open,
    initialTab = "about",
    initialCategory,
    onClose,
    t,
    language,
    flavorInfo,
    accountEmail,
    isSignedIn = false,
    onFeedbackSeen,
    onShowToast,
    hasActiveRemoteSession = false,
  } = props;

  const cloudEnabled = CLOUD_COMPILED_IN && isCloudEnabled(flavorInfo);
  const [tab, setTab] = useState<"about" | "feedback" | "history">(
    cloudEnabled ? initialTab : "about"
  );
  const [remoteChangelogs, setRemoteChangelogs] = useState<PublicChangelogEntry[] | null>(null);
  const changelogs = useMemo<PublicChangelogEntry[]>(() => {
    if (remoteChangelogs && remoteChangelogs.length > 0) return remoteChangelogs;
    const t018 = t("app.cl018Title");
    const i018 = [t("app.cl018Item1"), t("app.cl018Item2"), t("app.cl018Item3"), t("app.cl018Item4")];
    const t017 = t("app.cl017Title");
    const i017 = [t("app.cl017Item1"), t("app.cl017Item2")];
    return [
      {
        version: flavorInfo?.app_version ?? "0.1.8.0021",
        date: "2026-12-01",
        product: "all",
        title_zh: t018,
        title_en: t018,
        items_zh: i018,
        items_en: i018,
      },
      {
        version: "0.1.7",
        date: "2026-11-22",
        product: "all",
        title_zh: t017,
        title_en: t017,
        items_zh: i017,
        items_en: i017,
      },
    ];
  }, [remoteChangelogs, flavorInfo?.app_version, t]);
  const [tickets, setTickets] = useState<CloudFeedbackLookupTicket[]>(() => loadSavedTickets());
  const [historyItems, setHistoryItems] = useState<CloudFeedbackStatusItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [category, setCategory] = useState("bug");
  const [githubIssueRef, setGithubIssueRef] = useState("");
  const [description, setDescription] = useState("");
  const [exportingZip, setExportingZip] = useState(false);
  const [screenshots, setScreenshots] = useState<FeedbackScreenshotUpload[]>([]);
  const [consentVersion, setConsentVersion] = useState(true);
  const [consentSystem, setConsentSystem] = useState(false);
  const [consentLogs, setConsentLogs] = useState(true);
  const [consentEmail, setConsentEmail] = useState(false);
  const [emailNotify, setEmailNotify] = useState(false);
  const [consentAccount, setConsentAccount] = useState(true);
  const [contactEmail, setContactEmail] = useState(accountEmail ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [logSnapshot, setLogSnapshot] = useState<DiagnosticLogSnapshot | null>(null);
  const [showLogPreview, setShowLogPreview] = useState(false);
  const [logWarnOnly, setLogWarnOnly] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Follow-up / post-resolution review / versioned reopen composer state
  const [activeFollowup, setActiveFollowup] = useState<{
    feedbackId: string;
    mode: "comment" | "reopen";
  } | null>(null);
  const [fuText, setFuText] = useState("");
  const [fuRating, setFuRating] = useState<number | null>(null);
  const [fuConsentVersion, setFuConsentVersion] = useState(true);
  const [fuConsentSystem, setFuConsentSystem] = useState(false);
  const [fuConsentLogs, setFuConsentLogs] = useState(true);
  const [fuScreenshots, setFuScreenshots] = useState<FeedbackScreenshotUpload[]>([]);
  const [fuShowLogPreview, setFuShowLogPreview] = useState(false);
  const [fuSubmitting, setFuSubmitting] = useState(false);
  const fuFileInputRef = useRef<HTMLInputElement | null>(null);
  const backdropProps = useBackdropClose(onClose);

  const appVersion = flavorInfo?.app_version ?? "0.1.8.0010";
  const isZh = language.toLowerCase().startsWith("zh");
  const sysPreview = useMemo(() => {
    void open;
    return detectLocalSystemPreview(flavorInfo);
  }, [flavorInfo, open]);
  const sysPreviewText = useMemo(() => {
    const parts = [sysPreview.os_platform, sysPreview.os_version, sysPreview.cpu_arch];
    if (sysPreview.screen_info) parts.push(sysPreview.screen_info);
    if (sysPreview.extra_summary) parts.push(sysPreview.extra_summary);
    return parts.filter(Boolean).join(" · ");
  }, [sysPreview]);

  const refreshDiagSnapshot = async (warnOnly = logWarnOnly) => {
    try {
      const snap = await remoteApi.getDiagnosticLogSnapshot(250, warnOnly);
      setLogSnapshot(snap);
    } catch {
      // ignore in browser preview without Tauri runtime
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab(cloudEnabled ? initialTab : "about");
    if (initialCategory) {
      setCategory(initialCategory);
      if (
        initialCategory === "bug" ||
        initialCategory === "connection" ||
        initialCategory === "performance" ||
        initialCategory === "kuku_gfx"
      ) {
        setConsentLogs(true);
      }
    }
    if (accountEmail && !contactEmail) {
      setContactEmail(accountEmail);
    }
    if (!cloudEnabled) return;
    remoteApi
      .fetchAppChangelogs()
      .then((list) => {
        if (Array.isArray(list) && list.length > 0) {
          setRemoteChangelogs(list);
        }
      })
      .catch(() => {});
  }, [open, initialTab, initialCategory, accountEmail, cloudEnabled]);

  useEffect(() => {
    if (open && (tab === "about" || tab === "feedback")) {
      void refreshDiagSnapshot(logWarnOnly);
    }
  }, [open, tab, logWarnOnly]);

  const refreshHistory = async (tkList = tickets) => {
    if (!cloudEnabled) {
      setHistoryItems([]);
      return;
    }
    if (!isSignedIn && tkList.length === 0) {
      setHistoryItems([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const res = await remoteApi.lookupAppFeedbackTickets(tkList);
      setHistoryItems(res);
      if (tab === "history" && res.length > 0 && onFeedbackSeen) {
        const latestMs = res.reduce(
          (acc, it) => Math.max(acc, it.updated_at_ms ?? it.created_at_ms),
          0
        );
        if (latestMs > 0) onFeedbackSeen(latestMs);
      }
    } catch {
      // ignore offline error
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (isSignedIn || tickets.length > 0) {
      void refreshHistory();
    }
  }, [open, tab, isSignedIn]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | undefined;
    void listenHostEvent("feedback-updated", () => {
      void refreshHistory();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open, isSignedIn, tickets]);

  if (!open) return null;

  const appendImageFile = (file: File) => {
    if (screenshots.length >= 3) return;
    if (file.size > 5 * 1024 * 1024) {
      onShowToast(t("app.fbImageTooLargeToast"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      setScreenshots((prev) =>
        prev.length >= 3
          ? prev
          : [
              ...prev,
              {
                file_name: file.name || `screenshot_${prev.length + 1}.png`,
                content_type: file.type || "image/png",
                data_base64: dataUrl,
              },
            ]
      );
    };
    reader.readAsDataURL(file);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          appendImageFile(file);
        }
      }
    }
  };

  const handleCopyDiagLogs = async () => {
    try {
      await navigator.clipboard.writeText(logSnapshot?.log_text || "");
      onShowToast(t("app.fbLogsCopiedToast"));
    } catch {
      // ignore clipboard errors
    }
  };

  const handleExportDiagLogsZip = async () => {
    if (exportingZip) return;
    setExportingZip(true);
    try {
      const res = await remoteApi.exportDiagnosticLogsZip(JSON.stringify(sysPreview));
      onShowToast(t("app.fbLogsExportedToast", { path: res.zip_path }));
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setExportingZip(false);
    }
  };

  const handleClearDiagLogs = async () => {
    try {
      await remoteApi.clearDiagnosticLogs();
      await refreshDiagSnapshot(logWarnOnly);
      onShowToast(t("app.fbLogsClearedToast"));
    } catch {
      // ignore
    }
  };

  const handleToggleEmailNotify = (next: boolean) => {
    setEmailNotify(next);
    if (next) {
      setConsentEmail(true);
      if (!contactEmail.trim() && accountEmail) {
        setContactEmail(accountEmail);
      }
    } else {
      setConsentEmail(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim() || submitting) return;
    const trimmedEmail = contactEmail.trim();
    if (emailNotify && (!trimmedEmail || !trimmedEmail.includes("@"))) {
      onShowToast(t("app.fbEmailNotifyMissingEmailToast"));
      return;
    }
    setSubmitting(true);
    try {
      const latestSnap = consentLogs
        ? await remoteApi.getDiagnosticLogSnapshot(250, false).catch(() => logSnapshot)
        : null;
      const diagText = consentLogs && latestSnap?.log_text?.trim() ? latestSnap.log_text : null;

      const shouldShareEmail = (emailNotify || consentEmail) && trimmedEmail.length > 0;
      const consented: string[] = [];
      if (consentVersion) consented.push("app_version");
      if (consentSystem) consented.push("system_info");
      if (diagText) consented.push("diagnostic_log");
      if (shouldShareEmail) consented.push("contact_email");
      if (emailNotify) consented.push("email_notify");
      if (screenshots.length > 0) consented.push("screenshots");
      if (isSignedIn && consentAccount) consented.push("account_identity");

      const finalDescription = attachGithubIssueToFeedbackDescription(
        description,
        githubIssueRef
      );
      const res = await remoteApi.submitAppFeedback({
        product: "kuku-remote",
        category,
        title: "",
        description: finalDescription,
        // Strictly omit any field the user did not consent to share
        app_version: consentVersion ? appVersion : null,
        system_info: consentSystem ? sysPreview : null,
        contact_email: shouldShareEmail ? trimmedEmail : null,
        email_notify: emailNotify,
        screenshots,
        diagnostic_log: diagText,
        consented_fields: consented,
        bind_account: isSignedIn ? consentAccount : false,
      });

      const updatedTickets = saveTicket({
        feedback_id: res.feedback_id,
        lookup_token: res.lookup_token,
      });
      setTickets(updatedTickets);
      setDescription("");
      setGithubIssueRef("");
      setScreenshots([]);
      setEmailNotify(false);
      setConsentEmail(false);
      onShowToast(t("app.fbSubmittedToast"));
      setTab("history");
      void refreshHistory(updatedTickets);
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const appendFollowupImageFile = (file: File) => {
    if (fuScreenshots.length >= 3) return;
    if (file.size > 5 * 1024 * 1024) {
      onShowToast(t("app.fbImageTooLargeToast"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      setFuScreenshots((prev) =>
        prev.length >= 3
          ? prev
          : [
              ...prev,
              {
                file_name: file.name || `screenshot_${prev.length + 1}.png`,
                content_type: file.type || "image/png",
                data_base64: dataUrl,
              },
            ]
      );
    };
    reader.readAsDataURL(file);
  };

  const openFollowupComposer = (item: CloudFeedbackStatusItem, mode: "comment" | "reopen") => {
    setActiveFollowup({ feedbackId: item.feedback_id, mode });
    setFuText("");
    setFuRating(null);
    setFuScreenshots([]);
    setFuShowLogPreview(false);
    setFuConsentVersion(true);
    setFuConsentSystem(mode === "reopen");
    setFuConsentLogs(mode === "reopen");
    if (mode === "reopen") {
      void refreshDiagSnapshot(false);
    }
  };

  const handleFollowupSubmit = async (e: React.FormEvent, item: CloudFeedbackStatusItem) => {
    e.preventDefault();
    if (!activeFollowup || fuText.trim().length < 2 || fuSubmitting) return;
    setFuSubmitting(true);
    try {
      const latestSnap = fuConsentLogs
        ? await remoteApi.getDiagnosticLogSnapshot(250, false).catch(() => logSnapshot)
        : null;
      const diagText = fuConsentLogs && latestSnap?.log_text?.trim() ? latestSnap.log_text : null;

      const consented: string[] = [];
      if (fuConsentVersion) consented.push("app_version");
      if (fuConsentSystem) consented.push("system_info");
      if (diagText) consented.push("diagnostic_log");
      if (fuScreenshots.length > 0) consented.push("screenshots");

      const localTk = tickets.find((tk) => tk.feedback_id === item.feedback_id);
      const res = await remoteApi.followupAppFeedback(item.feedback_id, {
        action: activeFollowup.mode,
        description: fuText.trim(),
        lookup_token: localTk?.lookup_token ?? null,
        app_version: fuConsentVersion ? appVersion : null,
        system_info: fuConsentSystem ? sysPreview : null,
        screenshots: fuScreenshots,
        diagnostic_log: diagText,
        consented_fields: consented,
        rating: activeFollowup.mode === "comment" ? fuRating : null,
      });

      setHistoryItems((prev) =>
        prev.map((it) => (it.feedback_id === res.item.feedback_id ? res.item : it))
      );
      if (onFeedbackSeen) {
        onFeedbackSeen(res.updated_at_ms);
      }
      onShowToast(
        activeFollowup.mode === "reopen"
          ? t("app.fbReopenSuccessToast", { version: appVersion })
          : t("app.fbFollowupSuccessToast")
      );
      setActiveFollowup(null);
      setFuText("");
      setFuScreenshots([]);
      setFuRating(null);
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setFuSubmitting(false);
    }
  };

  const statusLabel = (st: string) => {
    if (st === "replied") return t("app.fbStatusReplied");
    if (st === "resolved") return t("app.fbStatusResolved");
    if (st === "archived") return t("app.fbStatusArchived");
    if (st === "in_progress") return t("app.fbStatusInProgress");
    return t("app.fbStatusPending");
  };

  return (
    <div className="kr-modal-backdrop" {...backdropProps}>
      <Card className="ku-feedback" role="dialog" aria-modal="true" aria-labelledby="ku-feedback-title"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between gap-2">
          <h2 className="text-base font-semibold" id="ku-feedback-title">{t("proHome.toolbarHelp")}</h2>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label={t("desk.close")}>
            <X />
          </Button>
        </div>
        <Tabs className="min-h-0 flex-1 gap-4" value={tab} onValueChange={v => setTab(v as typeof tab)}>
          <TabsList className="w-full shrink-0" aria-label={t("app.aboutModalTitle")}>
            <TabsTrigger value="about">{t("app.aboutTabInfo")}</TabsTrigger>
            {cloudEnabled && <TabsTrigger value="feedback">{t("app.aboutTabFeedback")}</TabsTrigger>}
            {cloudEnabled && (
              <TabsTrigger value="history">{t("app.aboutTabHistory", { count: Math.max(historyItems.length, tickets.length) })}</TabsTrigger>
            )}
          </TabsList>
          <TabsContent value={tab} key={tab} className="kr-modal-scroll kr-scroll">
          {tab === "about" && (
            <>
              {cloudEnabled && (
                <AppUpdateCard
                  currentVersion={appVersion}
                  language={language}
                  t={t}
                  onShowToast={onShowToast}
                  hasActiveRemoteSession={hasActiveRemoteSession}
                />
              )}

              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--accent-border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{t("app.brand")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 3 }}>
                    {t("app.aboutCurrentVersion", { version: appVersion })} ·{" "}
                    {t("app.aboutPlatformBadge", { platform: flavorInfo?.os_platform ?? "native" })}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ height: 26, minHeight: 26, padding: "0 10px", fontSize: 11.5 }}
                      onClick={() => void remoteApi.openExternalUrl("https://github.com/kukuvm/kuku-remote")}
                    >
                      GitHub · kuku-remote (AGPL-3.0) ↗
                    </Button>
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ height: 26, minHeight: 26, padding: "0 10px", fontSize: 11.5 }}
                      onClick={() => void remoteApi.openExternalUrl("https://github.com/kukuvm/kuku-relay")}
                    >
                      GitHub · kuku-relay (MIT) ↗
                    </Button>
                  </div>
                </div>
                {cloudEnabled && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setTab("feedback")}
                  >
                    {t("app.aboutFeedbackEntryBtn")}
                  </Button>
                )}
              </div>

              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 9,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>{t("app.fbDiagCardTitle")}</div>
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {t("app.fbConsentLogsMeta", {
                      lines: logSnapshot?.total_lines ?? 0,
                      alerts: logSnapshot?.warn_error_count ?? 0,
                    })}
                  </span>
                </div>
                {logSnapshot?.log_file_path && (
                  <code style={{ fontSize: 10.5, color: "var(--text-muted)", wordBreak: "break-all" }}>
                    {t("app.fbDiagCardPath", { path: logSnapshot.log_file_path })}
                  </code>
                )}
                {logSnapshot?.adb_pull_hint && (
                  <code style={{ fontSize: 10.5, color: "var(--text-secondary)", wordBreak: "break-all" }}>
                    {logSnapshot.adb_pull_hint}
                  </code>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 9px" }}
                    onClick={() => setShowLogPreview((v) => !v)}
                  >
                    {showLogPreview ? t("app.fbHideLogsBtn") : t("app.fbPreviewLogsBtn")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 9px" }}
                    disabled={!logSnapshot?.log_text}
                    onClick={() => void handleCopyDiagLogs()}
                  >
                    {t("app.fbCopyLogsBtn")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 9px" }}
                    disabled={exportingZip}
                    onClick={() => void handleExportDiagLogsZip()}
                  >
                    {t("app.fbExportLogsZipBtn")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 9px" }}
                    onClick={() => void handleClearDiagLogs()}
                  >
                    {t("app.fbClearLogsBtn")}
                  </Button>
                  {showLogPreview && (
                    <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--text-secondary)", cursor: "pointer", marginLeft: "auto" }}>
                      <Checkbox
                        checked={logWarnOnly}
                        onCheckedChange={(checked) => setLogWarnOnly(checked === true)}
                      />
                      <span>{t("app.fbLogsWarnOnly")}</span>
                    </label>
                  )}
                </div>
                {showLogPreview && (
                  <pre
                    style={{
                      margin: 0,
                      padding: "8px 10px",
                      maxHeight: 160,
                      overflow: "auto",
                      borderRadius: 7,
                      background: "var(--bg-surface, rgba(0,0,0,0.22))",
                      border: "1px solid var(--border-subtle)",
                      fontSize: 10.5,
                      lineHeight: 1.45,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-all",
                    }}
                  >
                    {logSnapshot?.log_text || "—"}
                  </pre>
                )}
              </div>

              {cloudEnabled && (
                <>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{t("app.aboutChangelogHeading")}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {changelogs.map((cl) => {
                      const title = isZh ? cl.title_zh : cl.title_en;
                      const items = isZh ? cl.items_zh : cl.items_en;
                      return (
                        <div
                          key={cl.version}
                          style={{
                            padding: "10px 12px",
                            borderRadius: 9,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span style={{ fontWeight: 700, fontSize: 13 }}>
                              v{cl.version} · {title}
                            </span>
                            {cl.date && (
                              <span style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0 }}>
                                {cl.date}
                              </span>
                            )}
                          </div>
                          <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6 }}>
                            {items.map((line, idx) => (
                              <li key={idx}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {tab === "feedback" && (
            <form id={feedbackFormId} onSubmit={handleSubmit} onPaste={handlePaste} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12.5, color: "var(--text-secondary)", flexShrink: 0 }}>
                  {t("app.fbCategoryLabel")}
                </span>
                <KrSelect
                  className="kr-input"
                  ariaLabel={t("app.fbCategoryLabel")}
                  style={{ flex: 1 }}
                  value={category}
                  onChange={(nextCat) => {
                    setCategory(nextCat);
                    if (
                      nextCat === "bug" ||
                      nextCat === "connection" ||
                      nextCat === "performance" ||
                      nextCat === "kuku_gfx"
                    ) {
                      setConsentLogs(true);
                    }
                  }}
                  options={[
                    { value: "bug", label: t("app.fbCatBug") },
                    { value: "connection", label: t("app.fbCatConnection") },
                    { value: "performance", label: t("app.fbCatPerformance") },
                    { value: "kuku_gfx", label: t("app.fbCatKukuGfx") },
                    { value: "i18n", label: t("app.fbCatI18n") },
                    { value: "feature", label: t("app.fbCatFeature") },
                    { value: "account", label: t("app.fbCatAccount") },
                    { value: "other", label: t("app.fbCatOther") },
                  ]}
                />
              </div>

              <Textarea
                aria-label={t("app.fbDescPlaceholder")}
                rows={4}
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("app.fbDescPlaceholder")}
                style={{ resize: "vertical", minHeight: 92, padding: "8px 10px", lineHeight: 1.5 }}
              />

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 11.5, color: "var(--text-secondary)", flexShrink: 0 }}>
                  {t("app.fbGithubIssueLabel")}
                </span>
                <Input
                  type="text"
                  aria-label={t("app.fbGithubIssueLabel")}
                  value={githubIssueRef}
                  onChange={(e) => setGithubIssueRef(e.target.value)}
                  placeholder={t("app.fbGithubIssuePlaceholder")}
                  style={{ flex: 1, height: 28, fontSize: 12 }}
                />
              </div>

              {/* Optional Screenshots */}
              <div
                style={{
                  padding: "9px 11px",
                  borderRadius: 9,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    {t("app.fbScreenshotsLabel")}
                  </span>
                  {screenshots.length < 3 && (
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 9px" }}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t("app.fbAddScreenshotBtn")}
                    </Button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    tabIndex={-1}
                    aria-hidden="true"
                    style={{
                      position: "fixed",
                      left: "50%",
                      top: "50%",
                      width: 1,
                      height: 1,
                      opacity: 0,
                      pointerEvents: "none",
                    }}
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      files.slice(0, 3 - screenshots.length).forEach(appendImageFile);
                      e.target.value = "";
                    }}
                  />
                </div>
                {screenshots.length > 0 && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {screenshots.map((shot, idx) => (
                      <div
                        key={idx}
                        style={{
                          position: "relative",
                          width: 84,
                          height: 64,
                          borderRadius: 7,
                          overflow: "hidden",
                          border: "1px solid var(--border-subtle)",
                          background: "#000",
                        }}
                      >
                        <img
                          src={shot.data_base64}
                          alt={shot.file_name}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                        <Button
                          type="button" aria-label={t("desk.removeScreenshot") + " " + (idx + 1)} size="icon-xs" variant="default" className="absolute top-0.5 right-0.5"
                          onClick={() => setScreenshots((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          ×
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Email Reply Notification Opt-In (Off by default) */}
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 9,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <label
                    htmlFor="ku-fb-email-notify"
                    style={{ display: "flex", flexDirection: "column", gap: 2, cursor: "pointer", flex: 1 }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-primary)" }}>
                      {t("app.fbEmailNotifyLabel")}
                    </span>
                    <span id="ku-fb-email-notify-hint" style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.4 }}>
                      {t("app.fbEmailNotifyHint")}
                    </span>
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: emailNotify ? "var(--accent, var(--primary))" : "var(--text-muted)",
                      }}
                    >
                      {emailNotify ? t("app.fbEmailNotifyStatusOn") : t("app.fbEmailNotifyStatusOff")}
                    </span>
                    <Switch
                      id="ku-fb-email-notify"
                      aria-describedby="ku-fb-email-notify-hint"
                      checked={emailNotify}
                      onCheckedChange={handleToggleEmailNotify}
                    />
                  </div>
                </div>
                {emailNotify && (
                  <Input
                    type="email"
                    aria-label={t("app.fbEmailPlaceholder")}
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    placeholder={t("app.fbEmailPlaceholder")}
                  />
                )}
              </div>

              {/* Explicit Granular User Consent Box */}
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 9,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-secondary)" }}>
                  {t("app.fbPrivacyHeading")}
                </div>

                <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12, cursor: "pointer" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Checkbox
                      checked={consentVersion}
                      onCheckedChange={(checked) => setConsentVersion(checked === true)}
                    />
                    <span>{t("app.fbConsentVersion")}</span>
                  </span>
                  <code style={{ fontSize: 11, color: "var(--text-muted)" }}>v{appVersion}</code>
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12, cursor: "pointer" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Checkbox
                      checked={consentSystem}
                      onCheckedChange={(checked) => setConsentSystem(checked === true)}
                    />
                    <span>{t("app.fbConsentSystem")}</span>
                  </span>
                  <code style={{ fontSize: 10.5, color: "var(--text-muted)", paddingLeft: 20 }}>
                    {sysPreviewText}
                  </code>
                </label>

                <div style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                  <label style={{ display: "flex", alignItems: "flex-start", gap: 6, cursor: "pointer" }}>
                    <Checkbox
                      style={{ marginTop: 2 }}
                      checked={consentLogs}
                      onCheckedChange={(checked) => setConsentLogs(checked === true)}
                    />
                    <span style={{ flex: 1, lineHeight: 1.45 }}>{t("app.fbConsentLogs")}</span>
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", paddingLeft: 20 }}>
                    <code style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                      {t("app.fbConsentLogsMeta", {
                        lines: logSnapshot?.total_lines ?? 0,
                        alerts: logSnapshot?.warn_error_count ?? 0,
                      })}
                    </code>
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ height: 22, minHeight: 22, fontSize: 10.5, padding: "0 7px" }}
                      onClick={() => setShowLogPreview((v) => !v)}
                    >
                      {showLogPreview ? t("app.fbHideLogsBtn") : t("app.fbPreviewLogsBtn")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ height: 22, minHeight: 22, fontSize: 10.5, padding: "0 7px" }}
                      disabled={!logSnapshot?.log_text}
                      onClick={() => void handleCopyDiagLogs()}
                    >
                      {t("app.fbCopyLogsBtn")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ height: 22, minHeight: 22, fontSize: 10.5, padding: "0 7px" }}
                      disabled={exportingZip}
                      onClick={() => void handleExportDiagLogsZip()}
                    >
                      {t("app.fbExportLogsZipBtn")}
                    </Button>
                    {showLogPreview && (
                      <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10.5, color: "var(--text-secondary)", cursor: "pointer" }}>
                        <Checkbox
                          checked={logWarnOnly}
                          onCheckedChange={(checked) => setLogWarnOnly(checked === true)}
                        />
                        <span>{t("app.fbLogsWarnOnly")}</span>
                      </label>
                    )}
                  </div>
                  {showLogPreview && (
                    <pre
                      style={{
                        margin: "2px 0 0 20px",
                        padding: "7px 9px",
                        maxHeight: 150,
                        overflow: "auto",
                        borderRadius: 7,
                        background: "var(--bg-surface, rgba(0,0,0,0.22))",
                        border: "1px solid var(--border-subtle)",
                        fontSize: 10.5,
                        lineHeight: 1.45,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-all",
                      }}
                    >
                      {logSnapshot?.log_text || "—"}
                    </pre>
                  )}
                </div>

                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                  <Checkbox
                    checked={consentEmail}
                    onCheckedChange={(checked) => {
                      const next = checked === true;
                      setConsentEmail(next);
                      if (!next) setEmailNotify(false);
                    }}
                  />
                  <span>{t("app.fbConsentEmail")}</span>
                </label>

                {consentEmail && !emailNotify && (
                  <Input
                    type="email"
                    aria-label={t("app.fbEmailPlaceholder")}
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    placeholder={t("app.fbEmailPlaceholder")}
                  />
                )}

                {isSignedIn ? (
                  <label style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 12, cursor: "pointer" }}>
                    <Checkbox
                      style={{ marginTop: 2 }}
                      checked={consentAccount}
                      onCheckedChange={(checked) => setConsentAccount(checked === true)}
                    />
                    <span style={{ lineHeight: 1.45 }}>
                      {t("app.fbConsentAccount", { email: accountEmail || "KuKu" })}
                    </span>
                  </label>
                ) : (
                  <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.45 }}>
                    {t("app.fbGuestSyncHint")}
                  </div>
                )}
              </div>
            </form>
          )}

          {tab === "history" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <span style={{ fontSize: 11.5, color: isSignedIn ? "var(--accent-text)" : "var(--text-muted)" }}>
                  {isSignedIn ? t("app.fbSyncedAccountBadge") : t("app.fbLocalOnlyBadge")}
                </span>
                <Button
                  type="button"
                  variant="outline" size="sm"
                  style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 10px" }}
                  disabled={historyLoading}
                  onClick={() => void refreshHistory()}
                >
                  {t("app.fbHistoryRefreshBtn")}
                </Button>
              </div>

              {historyItems.length === 0 ? (
                <div className="flex min-h-[min(40dvh,360px)] flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground" role="status">
                  {historyLoading ? (
                    <LoaderCircle className="size-6 motion-safe:animate-spin" aria-label={t("app.fbHistoryRefreshBtn")} />
                  ) : (
                    <>
                      <MessagesSquare className="size-7" aria-hidden="true" />
                      {t("app.fbHistoryEmpty")}
                    </>
                  )}
                </div>
              ) : (
                historyItems.map((item) => {
                  const timeline = [
                    ...item.replies.map((rep) => ({
                      kind: "admin" as const,
                      id: rep.reply_id,
                      createdAtMs: rep.created_at_ms,
                      rep,
                    })),
                    ...(item.followups ?? []).map((fu) => ({
                      kind: "user" as const,
                      id: fu.followup_id,
                      createdAtMs: fu.created_at_ms,
                      fu,
                    })),
                  ].sort((a, b) => a.createdAtMs - b.createdAtMs);
                  const isClosed = item.status === "resolved" || item.status === "archived";
                  const isComposingThis = activeFollowup?.feedbackId === item.feedback_id;
                  const prevVer = item.latest_app_version || item.app_version;

                  return (
                    <div
                      key={item.feedback_id}
                      style={{
                        padding: "10px 12px",
                        borderRadius: 9,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            #{item.feedback_id.slice(0, 11)} · {new Date(item.created_at_ms).toLocaleString()}
                          </span>
                          {item.app_version && (
                            <code style={{ fontSize: 10.5, padding: "1px 5px", borderRadius: 4, background: "var(--bg-surface, rgba(0,0,0,0.2))" }}>
                              v{item.app_version}
                              {item.latest_app_version && item.latest_app_version !== item.app_version
                                ? ` → v${item.latest_app_version}`
                                : ""}
                            </code>
                          )}
                          {item.bound_to_account && (
                            <span style={{ fontSize: 10.5, padding: "1px 6px", borderRadius: 999, background: "var(--accent-soft)", color: "var(--accent-text)", border: "1px solid var(--accent-border)" }}>
                              {t("app.fbBoundBadge")}
                            </span>
                          )}
                          {(item.reopen_count ?? 0) > 0 && (
                            <span style={{ fontSize: 10.5, padding: "1px 6px", borderRadius: 999, background: "rgba(244,63,94,0.12)", color: "#fb7185", border: "1px solid rgba(244,63,94,0.3)" }}>
                              {t("app.fbReopenCountBadge", { count: item.reopen_count ?? 0 })}
                            </span>
                          )}
                        </div>
                        <span
                          className={`kr-status-pill ${item.replies.length > 0 ? "online" : ""}`}
                          style={{ fontSize: 11, padding: "1px 7px" }}
                        >
                          {statusLabel(item.status)}
                        </span>
                      </div>

                      <div style={{ fontSize: 12.5, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                        {item.description || item.description_excerpt}
                      </div>

                      {timeline.length > 0 ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {timeline.map((entry) =>
                            entry.kind === "admin" ? (
                              <div
                                key={entry.id}
                                style={{
                                  padding: "8px 10px",
                                  borderRadius: 8,
                                  background: "var(--accent-soft)",
                                  border: "1px solid var(--accent-border)",
                                  fontSize: 12,
                                  lineHeight: 1.55,
                                }}
                              >
                                <div style={{ fontWeight: 700, marginBottom: 3 }}>
                                  {entry.rep.responder_name} · {new Date(entry.rep.created_at_ms).toLocaleString()}
                                </div>
                                <div style={{ whiteSpace: "pre-wrap" }}>{entry.rep.body_text}</div>
                              </div>
                            ) : (
                              <div
                                key={entry.id}
                                style={{
                                  padding: "8px 10px",
                                  borderRadius: 8,
                                  background:
                                    entry.fu.action === "reopen"
                                      ? "rgba(244,63,94,0.08)"
                                      : "var(--bg-surface, rgba(255,255,255,0.04))",
                                  border:
                                    entry.fu.action === "reopen"
                                      ? "1px solid rgba(244,63,94,0.32)"
                                      : "1px solid var(--border-subtle)",
                                  fontSize: 12,
                                  lineHeight: 1.55,
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 3 }}>
                                  <span style={{ fontWeight: 700, color: entry.fu.action === "reopen" ? "#fb7185" : "var(--text-primary)" }}>
                                    {entry.fu.action === "reopen" ? t("app.fbUserReopenTag") : t("app.fbUserFollowupTag")}
                                  </span>
                                  {entry.fu.app_version && (
                                    <code style={{ fontSize: 10.5 }}>v{entry.fu.app_version}</code>
                                  )}
                                  {entry.fu.rating && (
                                    <span style={{ fontSize: 11, color: "#fbbf24", fontWeight: 700 }}>
                                      {t("app.fbRatingBadge", { rating: entry.fu.rating })}
                                    </span>
                                  )}
                                  {entry.fu.has_diagnostic_log && (
                                    <span style={{ fontSize: 10.5, color: "var(--accent-text)" }}>
                                      · {t("app.fbFollowupLogAttached")}
                                    </span>
                                  )}
                                  {(entry.fu.screenshot_count ?? 0) > 0 && (
                                    <span style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                                      · {t("app.fbFollowupShotsAttached", { count: entry.fu.screenshot_count ?? 0 })}
                                    </span>
                                  )}
                                  <span style={{ fontSize: 10.5, color: "var(--text-muted)", marginLeft: "auto" }}>
                                    {new Date(entry.fu.created_at_ms).toLocaleString()}
                                  </span>
                                </div>
                                <div style={{ whiteSpace: "pre-wrap" }}>{entry.fu.body_text}</div>
                              </div>
                            )
                          )}
                        </div>
                      ) : (
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                          {t("app.fbWaitingReplyHint")}
                        </div>
                      )}

                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", paddingTop: 2 }}>
                        {isClosed ? (
                          <>
                            <Button
                              type="button"
                              variant="outline" size="sm"
                              style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 10px" }}
                              onClick={() => openFollowupComposer(item, "comment")}
                            >
                              {t("app.fbReviewBtn")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 10px" }}
                              onClick={() => openFollowupComposer(item, "reopen")}
                            >
                              {t("app.fbReopenWithLogsBtn")}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="outline" size="sm"
                            style={{ height: 26, minHeight: 26, fontSize: 11.5, padding: "0 10px" }}
                            onClick={() => openFollowupComposer(item, "comment")}
                          >
                            {t("app.fbAddCommentBtn")}
                          </Button>
                        )}
                      </div>

                      {isComposingThis && activeFollowup && (
                        <form
                          onSubmit={(e) => void handleFollowupSubmit(e, item)}
                          onPaste={(e) => {
                            const items = e.clipboardData?.items;
                            if (!items) return;
                            for (let i = 0; i < items.length; i += 1) {
                              const it = items[i];
                              if (it && it.type.startsWith("image/")) {
                                const file = it.getAsFile();
                                if (file) appendFollowupImageFile(file);
                              }
                            }
                          }}
                          style={{
                            marginTop: 4,
                            padding: "10px",
                            borderRadius: 8,
                            background: "var(--bg-surface, rgba(0,0,0,0.22))",
                            border:
                              activeFollowup.mode === "reopen"
                                ? "1px solid rgba(244,63,94,0.35)"
                                : "1px solid var(--accent-border)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 12, fontWeight: 700 }}>
                              {activeFollowup.mode === "reopen"
                                ? t("app.fbComposerTitleReopen")
                                : t("app.fbComposerTitleComment")}
                            </span>
                            {prevVer && (
                              <code style={{ fontSize: 10.5, color: "var(--accent-text)" }}>
                                {t("app.fbComposerVersionJump", { next: appVersion, prev: prevVer })}
                              </code>
                            )}
                          </div>

                          {activeFollowup.mode === "comment" && isClosed && (
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                                {t("app.fbComposerRatingLabel")}:
                              </span>
                              {[1, 2, 3, 4, 5].map((star) => (
                                <Button
                                  key={star}
                                  type="button"
                                  aria-pressed={fuRating === star} variant={fuRating === star ? "default" : "outline"} size="sm"
                                  onClick={() => setFuRating((prev) => (prev === star ? null : star))}
                                >
                                  ★ {star}
                                </Button>
                              ))}
                            </div>
                          )}

                          <Textarea
                            rows={3}
                            required
                            value={fuText}
                            onChange={(e) => setFuText(e.target.value)}
                            placeholder={
                              activeFollowup.mode === "reopen"
                                ? t("app.fbComposerPlaceholderReopen", { version: appVersion })
                                : t("app.fbComposerPlaceholderComment")
                            }
                            style={{ resize: "vertical", minHeight: 72, padding: "7px 9px", lineHeight: 1.5 }}
                          />

                          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11.5 }}>
                            <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "pointer" }}>
                              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <Checkbox
                                  checked={fuConsentVersion}
                                  onCheckedChange={(checked) => setFuConsentVersion(checked === true)}
                                />
                                <span>{t("app.fbConsentVersion")}</span>
                              </span>
                              <code style={{ fontSize: 10.5, color: "var(--text-muted)" }}>v{appVersion}</code>
                            </label>

                            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                              <Checkbox
                                checked={fuConsentSystem}
                                onCheckedChange={(checked) => setFuConsentSystem(checked === true)}
                              />
                              <span>{t("app.fbConsentSystem")}</span>
                            </label>

                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                                <Checkbox
                                  checked={fuConsentLogs}
                                  onCheckedChange={(checked) => setFuConsentLogs(checked === true)}
                                />
                                <span>{t("app.fbConsentLogs")}</span>
                              </label>
                              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", paddingLeft: 20 }}>
                                <code style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                                  {t("app.fbConsentLogsMeta", {
                                    lines: logSnapshot?.total_lines ?? 0,
                                    alerts: logSnapshot?.warn_error_count ?? 0,
                                  })}
                                </code>
                                <Button
                                  type="button"
                                  variant="outline" size="sm"
                                  style={{ height: 22, minHeight: 22, fontSize: 10.5, padding: "0 7px" }}
                                  onClick={() => {
                                    if (!logSnapshot) void refreshDiagSnapshot(false);
                                    setFuShowLogPreview((v) => !v);
                                  }}
                                >
                                  {fuShowLogPreview ? t("app.fbHideLogsBtn") : t("app.fbPreviewLogsBtn")}
                                </Button>
                              </div>
                              {fuShowLogPreview && (
                                <pre
                                  style={{
                                    margin: "2px 0 0 20px",
                                    padding: "6px 8px",
                                    maxHeight: 120,
                                    overflow: "auto",
                                    borderRadius: 6,
                                    background: "var(--bg-elevated)",
                                    border: "1px solid var(--border-subtle)",
                                    fontSize: 10,
                                    lineHeight: 1.4,
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-all",
                                  }}
                                >
                                  {logSnapshot?.log_text || "—"}
                                </pre>
                              )}
                            </div>

                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              {fuScreenshots.length < 3 && (
                                <Button
                                  type="button"
                                  variant="outline" size="sm"
                                  style={{ height: 24, minHeight: 24, fontSize: 11, padding: "0 8px" }}
                                  onClick={() => fuFileInputRef.current?.click()}
                                >
                                  {t("app.fbAddScreenshotBtn")}
                                </Button>
                              )}
                              <input
                                ref={fuFileInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                multiple
                                style={{ display: "none" }}
                                onChange={(e) => {
                                  const files = Array.from(e.target.files ?? []);
                                  files.slice(0, 3 - fuScreenshots.length).forEach(appendFollowupImageFile);
                                  e.target.value = "";
                                }}
                              />
                              {fuScreenshots.map((shot, idx) => (
                                <span
                                  key={idx}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    padding: "2px 6px",
                                    borderRadius: 5,
                                    background: "var(--bg-elevated)",
                                    border: "1px solid var(--border-subtle)",
                                    fontSize: 10.5,
                                  }}
                                >
                                  {shot.file_name}
                                  <Button
                                    type="button" aria-label={t("desk.removeScreenshot") + ": " + shot.file_name} size="icon-xs" variant="ghost"
                                    onClick={() => setFuScreenshots((prev) => prev.filter((_, i) => i !== idx))}
                                  >
                                    ×
                                  </Button>
                                </span>
                              ))}
                            </div>
                          </div>

                          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                            <Button
                              type="button"
                              variant="outline" size="sm"
                              style={{ height: 28, minHeight: 28, fontSize: 11.5 }}
                              onClick={() => setActiveFollowup(null)}
                            >
                              {t("app.cancel")}
                            </Button>
                            <Button
                              type="submit"
                              size="sm"
                              style={{ height: 28, minHeight: 28, fontSize: 11.5 }}
                              disabled={fuSubmitting || fuText.trim().length < 2}
                            >
                              {fuSubmitting
                                ? t("app.fbComposerSubmitting")
                                : activeFollowup.mode === "reopen"
                                ? t("app.fbComposerSubmitReopen")
                                : t("app.fbComposerSubmitComment")}
                            </Button>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
          </TabsContent>
          {tab === "feedback" && (
            <div className="ku-feedback-footer shrink-0">
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                {t("app.cancel")}
              </Button>
              <Button
                type="submit"
                form={feedbackFormId}
                size="sm"
                disabled={submitting || description.trim().length < 4}
              >
                {submitting ? t("app.fbSubmittingBtn") : t("app.fbSubmitBtn")}
              </Button>
            </div>
          )}
        </Tabs>
      </Card>
    </div>
  );
}

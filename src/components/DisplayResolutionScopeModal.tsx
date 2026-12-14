import { MonitorCog, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DecisionDialog } from "./DecisionDialog";
import React, { useEffect } from "react";
import type {
  DisplayResolutionRequestSpec,
  DisplayResolutionScope,
  SavedDisplayResolutionPolicy,
} from "../utils/displayResolutionPolicy";

export interface DisplayResolutionScopeModalProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  open: boolean;
  spec: DisplayResolutionRequestSpec | null;
  currentSavedPolicy: SavedDisplayResolutionPolicy | null;
  busy?: boolean;
  onSelectScope: (scope: DisplayResolutionScope) => void;
  onCancel: () => void;
}

export function DisplayResolutionScopeModal(
  props: DisplayResolutionScopeModalProps
): React.ReactElement | null {
  const { t, open, spec, currentSavedPolicy, busy = false, onSelectScope, onCancel } = props;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busy) {
        ev.preventDefault();
        ev.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, busy, onCancel]);

  if (!open || !spec) return null;

  const targetSummary =
    spec.displayLabel ||
    (spec.kind === "fit_window"
      ? t("stage.proHostDisplayResFitWindow")
      : spec.kind === "restore"
      ? t("stage.resScopeRestoreTarget")
      : `${spec.width}×${spec.height}${spec.hiDpi ? " (HiDPI)" : ""}`);

  const isRestore = spec.kind === "restore";

  const options: Array<{
    scope: DisplayResolutionScope;
    title: string;
    badge: string;
    desc: string;
    isCurrent: boolean;
  }> = [
    {
      scope: "temporary",
      title: t("stage.resScopeTempTitle"),
      badge: t("stage.resScopeTempBadge"),
      desc: isRestore ? t("stage.resScopeRestoreTempDesc") : t("stage.resScopeTempDesc"),
      isCurrent: false,
    },
    {
      scope: "on_connect",
      title: isRestore ? t("stage.resScopeClearAutoTitle") : t("stage.resScopeOnConnectTitle"),
      badge: t("stage.resScopeOnConnectBadge"),
      desc: isRestore ? t("stage.resScopeRestoreClearDesc") : t("stage.resScopeOnConnectDesc"),
      isCurrent: !isRestore && currentSavedPolicy?.scope === "on_connect",
    },
    {
      scope: "permanent",
      title: t("stage.resScopePermanentTitle"),
      badge: t("stage.resScopePermanentBadge"),
      desc: isRestore ? t("stage.resScopeRestorePermDesc") : t("stage.resScopePermanentDesc"),
      isCurrent: !isRestore && currentSavedPolicy?.scope === "permanent",
    },
  ];

  return (
    <DecisionDialog
      title={t("stage.resScopeModalTitle")}
      description={t("stage.resScopeModalTarget", { res: targetSummary })}
      icon={MonitorCog}
      busy={busy}
      onCancel={onCancel}
      actions={
        <Button type="button" variant="outline" disabled={busy} data-initial-focus="" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      }
    >
      <Button type="button" aria-label={t("common.cancel")} disabled={busy}
        className="absolute right-3 top-3" variant="ghost" size="icon-sm" onClick={onCancel}>
        <X />
      </Button>
      <div className="grid min-w-0 grid-cols-1 gap-2">
        {options.map(opt => (
          <Button key={opt.scope} type="button" variant={opt.isCurrent ? "secondary" : "outline"}
            className="h-auto w-full min-w-0 flex-col items-stretch gap-1.5 whitespace-normal p-3 text-left"
            data-testid={"res-scope-" + opt.scope} disabled={busy} onClick={() => onSelectScope(opt.scope)}>
            <span className="flex flex-wrap items-center justify-between gap-2 font-semibold">
              {opt.title}
              <Badge variant={opt.isCurrent ? "default" : "secondary"}>
                {opt.isCurrent ? t("stage.resScopeActiveTag") : opt.badge}
              </Badge>
            </span>
            <span className="text-xs font-normal leading-relaxed text-muted-foreground">{opt.desc}</span>
          </Button>
        ))}
      </div>
    </DecisionDialog>
  );
}

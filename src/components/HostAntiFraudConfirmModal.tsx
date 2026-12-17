import { useCallback, useEffect, useRef, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { DecisionDialog } from "./DecisionDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { remoteApi } from "@/api/remote";
import type { MobileHostAntiFraudChallengeView } from "@/types/remote";

export interface MobileAntiFraudConfirmProof {
  challengeId: string;
  declaration: string;
}

interface HostAntiFraudConfirmModalProps {
  open: boolean;
  mobileMode?: boolean;
  windowsLimitedPrivilege?: boolean;
  locale?: string;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onCancel: (abortedReason?: "outside" | "switch" | "manual", errorMessage?: string) => void;
  onConfirm: (proof?: MobileAntiFraudConfirmProof) => void;
  onConfirmAndElevate?: () => void;
}

const STAGE_SECONDS = 15;

/**
 * Mandatory red anti-fraud confirmation dialog displayed before enabling local remote-controlled
 * hosting (`resume_agent_hosting`). On mobile platforms, enforces 3 sequential 15-second reading
 * stages plus manual verbatim declaration input (>15 chars), immediately aborting and resetting to
 * stage 1 upon any tap outside the confirmation card, focus loss, or screen/app switch.
 */
export function HostAntiFraudConfirmModal({
  open,
  mobileMode = false,
  windowsLimitedPrivilege = false,
  locale,
  t,
  onCancel,
  onConfirm,
  onConfirmAndElevate,
}: HostAntiFraudConfirmModalProps) {
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [secondsLeft, setSecondsLeft] = useState<number>(STAGE_SECONDS);
  const [typedDeclaration, setTypedDeclaration] = useState<string>("");
  const [challenge, setChallenge] = useState<MobileHostAntiFraudChallengeView | null>(null);
  const [loadingChallenge, setLoadingChallenge] = useState<boolean>(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const abortedRef = useRef<boolean>(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const resetLocalState = useCallback(() => {
    setStage(1);
    setSecondsLeft(STAGE_SECONDS);
    setTypedDeclaration("");
    setChallenge(null);
    setLoadingChallenge(false);
  }, []);

  const abortFlow = useCallback(
    (reason: "outside" | "switch" | "manual", errorMessage?: string) => {
      if (abortedRef.current) return;
      abortedRef.current = true;
      void remoteApi.cancelMobileHostAntiFraudChallenge().catch(() => {});
      resetLocalState();
      onCancelRef.current(reason, errorMessage);
    },
    [resetLocalState]
  );

  // Initialize mobile challenge when opened.
  useEffect(() => {
    if (!open || !mobileMode) {
      abortedRef.current = false;
      resetLocalState();
      return;
    }
    abortedRef.current = false;
    setStage(1);
    setSecondsLeft(STAGE_SECONDS);
    setTypedDeclaration("");
    setChallenge(null);
    setLoadingChallenge(true);
    let cancelled = false;
    void remoteApi
      .beginMobileHostAntiFraudChallenge(locale)
      .then((res) => {
        if (cancelled) return;
        setChallenge(res);
        setLoadingChallenge(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadingChallenge(false);
        abortFlow("manual", err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open, mobileMode, locale, resetLocalState, abortFlow]);

  // Per-stage 15-second countdown (mobile only).
  useEffect(() => {
    if (!open || !mobileMode || !challenge) {
      return;
    }
    if (secondsLeft <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, mobileMode, challenge, stage, secondsLeft]);

  // Zero-tolerance abort on outside tap, window blur, screen/app switch, or Escape key.
  useEffect(() => {
    if (!open || !mobileMode) {
      return;
    }
    const handleOutsidePointer = (ev: Event) => {
      const target = ev.target as Node | null;
      const card = cardRef.current;
      if (!card || !target || !card.contains(target)) {
        ev.preventDefault();
        ev.stopPropagation();
        abortFlow("outside");
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") {
        abortFlow("switch");
      }
    };
    let blurTimer: number | null = null;
    const handleBlur = () => {
      // Debounce briefly so virtual soft-keyboard focus transitions don't false-trigger,
      // while genuine app switching, notification shade pull-down, or screen lock aborts immediately.
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
      }
      blurTimer = window.setTimeout(() => {
        if (document.visibilityState !== "visible" || !document.hasFocus()) {
          abortFlow("switch");
        }
      }, 60);
    };
    const handlePageHide = () => {
      abortFlow("switch");
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" || ev.key === "GoBack") {
        ev.preventDefault();
        abortFlow("outside");
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    document.addEventListener("touchstart", handleOutsidePointer, { capture: true, passive: false });
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
      }
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
      document.removeEventListener("touchstart", handleOutsidePointer, true);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, mobileMode, abortFlow]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  if (!mobileMode) {
    return (
      <DecisionDialog
        icon={ShieldAlert}
        title={t("agentShield.antiFraudTitle")}
        description={
          <div className="space-y-3">
            <span className="block rounded-lg border border-[var(--destructive-border)] bg-[var(--destructive-soft)] p-3 font-semibold text-destructive">
              {t("agentShield.antiFraudPrompt")}
            </span>
            {windowsLimitedPrivilege && (
              <div className="rounded-lg border border-amber-500/45 bg-amber-500/12 p-3 text-left text-xs leading-relaxed text-foreground">
                <div className="font-semibold text-amber-600 dark:text-amber-400">
                  {t("agentShield.winElevateWarnTitle")}
                </div>
                <p className="mt-1 text-muted-foreground">
                  {t("agentShield.winElevateWarnDesc")}
                </p>
              </div>
            )}
          </div>
        }
        warning
        explicitChoice
        onCancel={() => onCancel("manual")}
        actions={
          windowsLimitedPrivilege && onConfirmAndElevate ? (
            <>
              <Button type="button" variant="outline" onClick={() => onCancel("manual")}>
                {t("app.cancel")}
              </Button>
              <Button type="button" variant="outline" onClick={() => onConfirm()}>
                {t("agentShield.winLimitedConfirmBtn")}
              </Button>
              <Button type="button" variant="default" data-initial-focus="" onClick={() => onConfirmAndElevate()}>
                {t("agentShield.winElevateAndConfirmBtn")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" data-initial-focus="" onClick={() => onCancel("manual")}>
                {t("app.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="bg-[#dc2626] text-white hover:bg-[#b91c1c] dark:bg-[#ef4444] dark:text-white dark:hover:bg-[#dc2626]"
                onClick={() => onConfirm()}
              >
                {t("agentShield.antiFraudConfirmBtn")}
              </Button>
            </>
          )
        }
      />
    );
  }

  const normalizeDecl = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
  const requiredPhrase = challenge?.required_phrase ?? "";
  const declarationMatches =
    requiredPhrase.length > 0 && normalizeDecl(typedDeclaration) === normalizeDecl(requiredPhrase);
  const stageReady = !loadingChallenge && Boolean(challenge) && secondsLeft === 0;
  const canSubmitFinal = stage === 3 && stageReady && declarationMatches;

  return (
    <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) abortFlow("outside"); }}>
      <DialogContent
        ref={cardRef}
        role="alertdialog"
        showCloseButton={false}
        className="ku-decision max-w-[calc(100vw-24px)] sm:max-w-md"
        onInteractOutside={(event) => {
          event.preventDefault();
          abortFlow("outside");
        }}
        onPointerDownOutside={(event) => {
          event.preventDefault();
          abortFlow("outside");
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          abortFlow("outside");
        }}
      >
        <div className="ku-decision-body space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <ShieldAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
              <div className="min-w-0">
                <DialogTitle className="text-base leading-6">
                  {t("agentShield.mobileAntiFraudTitle")}
                </DialogTitle>
                <p className="mt-0.5 text-xs font-semibold text-destructive">
                  {t("agentShield.mobileAntiFraudStageLabel", { stage, total: 3 })}
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-full border border-[var(--destructive-border)] bg-[var(--destructive-soft-strong)] px-2.5 py-0.5 text-xs font-bold tabular-nums text-destructive">
              {secondsLeft > 0 ? `${secondsLeft}s` : t("agentShield.mobileAntiFraudReadyTag")}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {([1, 2, 3] as const).map((step) => (
              <div
                key={step}
                className={
                  "h-1.5 rounded-full transition-colors " +
                  (step < stage
                    ? "bg-emerald-500"
                    : step === stage
                    ? "bg-destructive"
                    : "bg-muted")
                }
              />
            ))}
          </div>

          <DialogDescription className="sr-only">
            {t("agentShield.mobileAntiFraudTitle")}
          </DialogDescription>

          {stage === 1 && (
            <div className="rounded-lg border border-[var(--destructive-border)] bg-[var(--destructive-soft)] p-3 text-sm leading-relaxed font-semibold text-destructive">
              {t("agentShield.mobileAntiFraudStage1Body")}
            </div>
          )}

          {stage === 2 && (
            <div className="rounded-lg border border-[var(--destructive-border)] bg-[var(--destructive-soft)] p-3 text-sm leading-relaxed font-semibold text-destructive">
              {t("agentShield.mobileAntiFraudStage2Body")}
            </div>
          )}

          {stage === 3 && (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-[var(--destructive-border)] bg-[var(--destructive-soft)] p-3 text-xs leading-relaxed font-semibold text-destructive">
                {t("agentShield.mobileAntiFraudStage3Body")}
              </div>
              <div className="rounded-lg border bg-muted/60 p-2.5">
                <p className="text-[11px] text-muted-foreground">
                  {t("agentShield.mobileAntiFraudTypeInstruction")}
                </p>
                <p className="mt-1 select-none font-mono text-sm font-bold tracking-wide text-foreground">
                  {requiredPhrase}
                </p>
              </div>
              <Input
                value={typedDeclaration}
                onChange={(e) => setTypedDeclaration(e.target.value)}
                onPaste={(e) => e.preventDefault()}
                onDrop={(e) => e.preventDefault()}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t("agentShield.mobileAntiFraudInputPlaceholder")}
                className="h-11 font-medium"
              />
              {typedDeclaration.length > 0 && !declarationMatches && (
                <p className="text-xs text-destructive">
                  {t("agentShield.mobileAntiFraudMismatchHint")}
                </p>
              )}
            </div>
          )}

          <p className="text-[11.5px] leading-4 text-muted-foreground">
            {t("agentShield.mobileAntiFraudInterruptRule")}
          </p>
        </div>

        <div className="ku-decision-actions">
          <Button
            type="button"
            variant="outline"
            data-initial-focus=""
            onClick={() => abortFlow("manual")}
          >
            {t("app.cancel")}
          </Button>
          {stage < 3 ? (
            <Button
              type="button"
              variant="destructive"
              className="bg-[#dc2626] text-white hover:bg-[#b91c1c] dark:bg-[#ef4444] dark:text-white dark:hover:bg-[#dc2626]"
              disabled={!stageReady}
              onClick={() => {
                setStage((prev) => (prev === 1 ? 2 : 3));
                setSecondsLeft(STAGE_SECONDS);
              }}
            >
              {secondsLeft > 0
                ? t("agentShield.mobileAntiFraudNextWaitBtn", { secs: secondsLeft })
                : t("agentShield.mobileAntiFraudNextBtn")}
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              className="bg-[#dc2626] text-white hover:bg-[#b91c1c] dark:bg-[#ef4444] dark:text-white dark:hover:bg-[#dc2626]"
              disabled={!canSubmitFinal || !challenge}
              onClick={() => {
                if (!challenge || !canSubmitFinal) return;
                const proof: MobileAntiFraudConfirmProof = {
                  challengeId: challenge.challenge_id,
                  declaration: typedDeclaration.trim(),
                };
                resetLocalState();
                onConfirm(proof);
              }}
            >
              {secondsLeft > 0
                ? t("agentShield.mobileAntiFraudFinalWaitBtn", { secs: secondsLeft })
                : t("agentShield.antiFraudConfirmBtn")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

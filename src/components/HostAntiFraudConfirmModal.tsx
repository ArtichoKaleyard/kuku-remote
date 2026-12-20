import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ShieldAlert, XCircle } from "lucide-react";
import { DecisionDialog } from "./DecisionDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { remoteApi } from "@/api/remote";
import type { MobileHostAntiFraudChallengeView } from "@/types/remote";

export interface MobileAntiFraudConfirmProof {
  challengeId: string;
  declaration: string;
  rememberForAccount?: boolean;
}

interface HostAntiFraudConfirmModalProps {
  open: boolean;
  mobileMode?: boolean;
  windowsLimitedPrivilege?: boolean;
  locale?: string;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onCancel: (abortedReason?: "outside" | "switch" | "manual" | "wrong", errorMessage?: string) => void;
  onConfirm: (proof?: MobileAntiFraudConfirmProof) => void;
  onConfirmAndElevate?: () => void;
}

const DEFAULT_STAGE_SECONDS = 15;
const TOTAL_STEPS = 6;
type QuizStatus = "idle" | "submitting" | "passed_waiting" | "wrong_locked";

/**
 * Mandatory red anti-fraud confirmation dialog displayed before enabling local remote-controlled
 * hosting (`resume_agent_hosting`). On mobile platforms, enforces a 6-step sequential flow
 * (3 warnings + 3 paired single-click randomized quizzes, 15s per step / >=84s total). Selecting a
 * wrong quiz answer immediately voids the challenge and locks the modal until the 15s timer
 * expires; any outside tap, Back/Escape, focus loss, or app switch during active steps immediately
 * aborts and resets to Step 1.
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
  const [step, setStep] = useState<number>(1);
  const [stepDeadlineMs, setStepDeadlineMs] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState<number>(DEFAULT_STAGE_SECONDS);
  const [quizStatus, setQuizStatus] = useState<QuizStatus>("idle");
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [advancingStep, setAdvancingStep] = useState<boolean>(false);
  const [rememberForAccount, setRememberForAccount] = useState<boolean>(true);
  const [challenge, setChallenge] = useState<MobileHostAntiFraudChallengeView | null>(null);
  const [loadingChallenge, setLoadingChallenge] = useState<boolean>(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const abortedRef = useRef<boolean>(false);
  const wrongLockedRef = useRef<boolean>(false);
  const stepDeadlineRef = useRef<number>(0);
  const autoAdvancingRef = useRef<boolean>(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const resetLocalState = useCallback(() => {
    setStep(1);
    setStepDeadlineMs(0);
    stepDeadlineRef.current = 0;
    setSecondsLeft(DEFAULT_STAGE_SECONDS);
    setQuizStatus("idle");
    wrongLockedRef.current = false;
    setSelectedOptionId(null);
    setAdvancingStep(false);
    autoAdvancingRef.current = false;
    setRememberForAccount(true);
    setChallenge(null);
    setLoadingChallenge(false);
  }, []);

  const startStepTimer = useCallback((durationSecs: number) => {
    const secs = Math.max(1, durationSecs || DEFAULT_STAGE_SECONDS);
    const deadline = Date.now() + secs * 1000;
    stepDeadlineRef.current = deadline;
    setStepDeadlineMs(deadline);
    setSecondsLeft(secs);
  }, []);

  const abortFlow = useCallback(
    (reason: "outside" | "switch" | "manual" | "wrong", errorMessage?: string) => {
      if (abortedRef.current) return;
      abortedRef.current = true;
      void remoteApi.cancelMobileHostAntiFraudChallenge().catch(() => {});
      resetLocalState();
      onCancelRef.current(reason, errorMessage);
    },
    [resetLocalState]
  );

  // Initialize mobile 6-step challenge when opened.
  useEffect(() => {
    if (!open || !mobileMode) {
      abortedRef.current = false;
      resetLocalState();
      return;
    }
    abortedRef.current = false;
    resetLocalState();
    setLoadingChallenge(true);
    let cancelled = false;
    void remoteApi
      .beginMobileHostAntiFraudChallenge(locale)
      .then((res) => {
        if (cancelled) return;
        setChallenge(res);
        setLoadingChallenge(false);
        setStep(1);
        startStepTimer(res.stage_seconds || DEFAULT_STAGE_SECONDS);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadingChallenge(false);
        abortFlow("manual", err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open, mobileMode, locale, resetLocalState, startStepTimer, abortFlow]);

  // Wall-clock countdown tick so backgrounding or wrong-answer lock cannot drift or freeze.
  useEffect(() => {
    if (!open || !mobileMode || !challenge || stepDeadlineMs <= 0) {
      return;
    }
    const updateRemaining = () => {
      const remMs = stepDeadlineMs - Date.now();
      const remSecs = remMs <= 0 ? 0 : Math.ceil(remMs / 1000);
      setSecondsLeft(remSecs);
    };
    updateRemaining();
    const timer = window.setInterval(updateRemaining, 250);
    return () => window.clearInterval(timer);
  }, [open, mobileMode, challenge, step, stepDeadlineMs]);

  // Auto-advance (or complete on the final quiz step) once the 15s countdown reaches 0.
  useEffect(() => {
    if (
      !open ||
      !mobileMode ||
      !challenge ||
      quizStatus !== "passed_waiting" ||
      secondsLeft > 0 ||
      autoAdvancingRef.current
    ) {
      return;
    }
    const maxSteps = challenge.total_stages || TOTAL_STEPS;
    autoAdvancingRef.current = true;
    if (step >= maxSteps) {
      const proof: MobileAntiFraudConfirmProof = {
        challengeId: challenge.challenge_id,
        declaration: "",
        rememberForAccount,
      };
      resetLocalState();
      onConfirm(proof);
      return;
    }
    setAdvancingStep(true);
    void remoteApi
      .advanceMobileHostAntiFraudStep(challenge.challenge_id, step)
      .then((adv) => {
        autoAdvancingRef.current = false;
        setAdvancingStep(false);
        setQuizStatus("idle");
        setSelectedOptionId(null);
        setStep(adv.current_step);
        startStepTimer(adv.stage_seconds || challenge.stage_seconds || DEFAULT_STAGE_SECONDS);
      })
      .catch((err) => {
        autoAdvancingRef.current = false;
        setAdvancingStep(false);
        abortFlow("manual", err instanceof Error ? err.message : String(err));
      });
  }, [
    open,
    mobileMode,
    challenge,
    quizStatus,
    secondsLeft,
    step,
    rememberForAccount,
    resetLocalState,
    onConfirm,
    startStepTimer,
    abortFlow,
  ]);

  // Auto-close after wrong quiz answer once the 15s penalty countdown completes.
  useEffect(() => {
    if (!open || !mobileMode || quizStatus !== "wrong_locked" || secondsLeft > 0) {
      return;
    }
    if (abortedRef.current) return;
    abortedRef.current = true;
    wrongLockedRef.current = false;
    resetLocalState();
    onCancelRef.current("wrong");
  }, [open, mobileMode, quizStatus, secondsLeft, resetLocalState]);

  // Zero-tolerance abort on outside tap, window blur, screen/app switch, or Escape/Back key
  // (while wrong_locked && timer > 0, outside taps & Escape/Back are blocked until timer ends).
  useEffect(() => {
    if (!open || !mobileMode) {
      return;
    }
    const isLockedByWrongPenalty = () =>
      wrongLockedRef.current && Date.now() < stepDeadlineRef.current;

    const handleOutsidePointer = (ev: Event) => {
      const target = ev.target as Node | null;
      const card = cardRef.current;
      if (!card || !target || !card.contains(target)) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!isLockedByWrongPenalty()) {
          abortFlow("outside");
        }
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState !== "visible" && !wrongLockedRef.current) {
        abortFlow("switch");
      }
    };
    let blurTimer: number | null = null;
    const handleBlur = () => {
      if (wrongLockedRef.current) return;
      // Debounce briefly so virtual soft-keyboard focus transitions don't false-trigger,
      // while genuine app switching, notification shade pull-down, or screen lock aborts immediately.
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
      }
      blurTimer = window.setTimeout(() => {
        if (
          !wrongLockedRef.current &&
          (document.visibilityState !== "visible" || !document.hasFocus())
        ) {
          abortFlow("switch");
        }
      }, 60);
    };
    const handlePageHide = () => {
      if (!wrongLockedRef.current) {
        abortFlow("switch");
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" || ev.key === "GoBack") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!isLockedByWrongPenalty()) {
          abortFlow("outside");
        }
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

  const totalSteps = challenge?.total_stages || TOTAL_STEPS;
  const stageSeconds = challenge?.stage_seconds || DEFAULT_STAGE_SECONDS;
  const isWarningStep = step % 2 === 1 && step < totalSteps;
  const isQuizStep = step % 2 === 0 && step <= totalSteps;
  const isLastQuizStep = isQuizStep && step === totalSteps;

  const currentWarning = isWarningStep
    ? challenge?.warnings?.find((w) => w.step === step) ?? null
    : null;
  const currentQuiz = isQuizStep
    ? challenge?.quizzes?.find((q) => q.step === step) ?? null
    : null;

  const warningReady = !loadingChallenge && Boolean(challenge) && secondsLeft === 0 && !advancingStep;
  const isWrongLockedActive = quizStatus === "wrong_locked" && secondsLeft > 0;

  const handleAdvanceWarning = () => {
    if (!challenge || !warningReady || !isWarningStep) return;
    setAdvancingStep(true);
    void remoteApi
      .advanceMobileHostAntiFraudStep(challenge.challenge_id, step)
      .then((adv) => {
        setAdvancingStep(false);
        setQuizStatus("idle");
        setSelectedOptionId(null);
        setStep(adv.current_step);
        startStepTimer(adv.stage_seconds || stageSeconds);
      })
      .catch((err) => {
        setAdvancingStep(false);
        abortFlow("manual", err instanceof Error ? err.message : String(err));
      });
  };

  const handleSelectQuizOption = (optionId: string) => {
    if (!challenge || !isQuizStep || quizStatus !== "idle") return;
    setSelectedOptionId(optionId);
    setQuizStatus("submitting");
    void remoteApi
      .submitMobileHostAntiFraudQuiz(challenge.challenge_id, step, optionId)
      .then((res) => {
        if (res.passed && res.advanced) {
          if (isLastQuizStep) {
            const proof: MobileAntiFraudConfirmProof = {
              challengeId: challenge.challenge_id,
              declaration: "",
              rememberForAccount,
            };
            resetLocalState();
            onConfirm(proof);
            return;
          }
          setQuizStatus("idle");
          setSelectedOptionId(null);
          setStep(res.next_step);
          startStepTimer(stageSeconds);
          return;
        }
        setQuizStatus("passed_waiting");
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/MOBILE_ANTIFRAUD_QUIZ_WRONG/i.test(msg)) {
          if (Date.now() < stepDeadlineRef.current) {
            wrongLockedRef.current = true;
            setQuizStatus("wrong_locked");
          } else {
            abortedRef.current = true;
            resetLocalState();
            onCancelRef.current("wrong");
          }
          return;
        }
        abortFlow("manual", msg);
      });
  };

  const stepKindLabel = isWarningStep
    ? t("agentShield.mobileAntiFraudKindWarning")
    : t("agentShield.mobileAntiFraudKindQuiz");

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (wrongLockedRef.current && Date.now() < stepDeadlineRef.current) {
            return;
          }
          abortFlow("outside");
        }
      }}
    >
      <DialogContent
        ref={cardRef}
        role="alertdialog"
        showCloseButton={false}
        className="ku-decision max-w-[calc(100vw-24px)] sm:max-w-md"
        onInteractOutside={(event) => {
          event.preventDefault();
          if (!(wrongLockedRef.current && Date.now() < stepDeadlineRef.current)) {
            abortFlow("outside");
          }
        }}
        onPointerDownOutside={(event) => {
          event.preventDefault();
          if (!(wrongLockedRef.current && Date.now() < stepDeadlineRef.current)) {
            abortFlow("outside");
          }
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (!(wrongLockedRef.current && Date.now() < stepDeadlineRef.current)) {
            abortFlow("outside");
          }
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
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <p className="text-xs font-semibold text-destructive">
                    {t("agentShield.mobileAntiFraudStageLabel", { stage: step, total: totalSteps })}
                  </p>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                    {stepKindLabel}
                  </span>
                </div>
              </div>
            </div>
            <span className="shrink-0 rounded-full border border-[var(--destructive-border)] bg-[var(--destructive-soft-strong)] px-2.5 py-0.5 text-xs font-bold tabular-nums text-destructive">
              {secondsLeft > 0
                ? `${secondsLeft}s`
                : isQuizStep && quizStatus === "idle"
                ? t("agentShield.mobileAntiFraudQuizPromptTag")
                : t("agentShield.mobileAntiFraudReadyTag")}
            </span>
          </div>

          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${totalSteps}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: totalSteps }, (_, idx) => idx + 1).map((s) => (
              <div
                key={s}
                className={
                  "h-1.5 rounded-full transition-colors " +
                  (s < step
                    ? "bg-emerald-500"
                    : s === step && quizStatus === "passed_waiting"
                    ? "bg-emerald-500"
                    : s === step && isQuizStep && quizStatus !== "wrong_locked"
                    ? "bg-amber-500"
                    : s === step
                    ? "bg-destructive"
                    : "bg-muted")
                }
              />
            ))}
          </div>

          <DialogDescription className="sr-only">
            {t("agentShield.mobileAntiFraudTitle")}
          </DialogDescription>

          {loadingChallenge && (
            <div className="rounded-lg border bg-muted/40 p-4 text-center text-xs text-muted-foreground">
              {t("agentShield.mobileAntiFraudLoading")}
            </div>
          )}

          {!loadingChallenge && isWarningStep && currentWarning && (
            <div className="space-y-2 rounded-lg border border-[var(--destructive-border)] bg-[var(--destructive-soft)] p-3 text-destructive">
              <p className="text-xs font-bold tracking-tight">{currentWarning.title}</p>
              <p className="text-sm leading-relaxed font-semibold">{currentWarning.body}</p>
            </div>
          )}

          {!loadingChallenge && isQuizStep && currentQuiz && (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-amber-500/45 bg-amber-500/10 p-3">
                <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                  {t("agentShield.mobileAntiFraudQuizPairedHint", {
                    warnStep: currentQuiz.paired_warning_step,
                  })}
                </p>
                <p className="mt-1 text-sm leading-snug font-semibold text-foreground">
                  {currentQuiz.question}
                </p>
              </div>

              <div className="space-y-1.5">
                {currentQuiz.options.map((opt) => {
                  const isPicked = selectedOptionId === opt.option_id;
                  const isWrongPicked = isPicked && quizStatus === "wrong_locked";
                  const isRightPicked = isPicked && quizStatus === "passed_waiting";
                  return (
                    <button
                      key={opt.option_id}
                      type="button"
                      disabled={quizStatus !== "idle"}
                      onClick={() => handleSelectQuizOption(opt.option_id)}
                      className={
                        "flex w-full items-start gap-2 rounded-lg border px-3 py-2.5 text-left text-xs leading-relaxed font-medium transition-colors " +
                        (isWrongPicked
                          ? "border-destructive bg-destructive/15 text-destructive font-semibold"
                          : isRightPicked
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold"
                          : quizStatus !== "idle"
                          ? "border-border/60 bg-muted/40 text-muted-foreground opacity-65 cursor-not-allowed"
                          : "border-border bg-background hover:border-destructive/60 hover:bg-destructive/5 active:bg-destructive/10 cursor-pointer")
                      }
                    >
                      <span className="mt-0.5 shrink-0">
                        {isWrongPicked ? (
                          <XCircle className="size-4 text-destructive" />
                        ) : isRightPicked ? (
                          <CheckCircle2 className="size-4 text-emerald-500" />
                        ) : (
                          <span className="inline-block size-3.5 rounded-full border border-muted-foreground/50" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {quizStatus === "passed_waiting" && (
                <div className="rounded-lg border border-emerald-500/50 bg-emerald-500/12 p-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  {t(
                    isLastQuizStep
                      ? "agentShield.mobileAntiFraudQuizFinalPassedWait"
                      : "agentShield.mobileAntiFraudQuizPassedWait",
                    { secs: secondsLeft }
                  )}
                </div>
              )}

              {quizStatus === "wrong_locked" && (
                <div className="rounded-lg border border-[var(--destructive-border)] bg-[var(--destructive-soft-strong)] p-2.5 text-xs font-bold leading-relaxed text-destructive">
                  {t("agentShield.mobileAntiFraudQuizWrongLockBody", { secs: secondsLeft })}
                </div>
              )}

              {quizStatus === "idle" && (
                <p className="text-[11px] leading-4 font-medium text-amber-700 dark:text-amber-300">
                  {t("agentShield.mobileAntiFraudQuizClickRule")}
                </p>
              )}

              {isLastQuizStep && quizStatus !== "wrong_locked" && (
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-2 text-[11.5px] leading-4 text-foreground">
                  <Checkbox
                    checked={rememberForAccount}
                    onCheckedChange={(checked) => setRememberForAccount(checked === true)}
                    className="mt-0.5"
                  />
                  <span>{t("agentShield.mobileAntiFraudRememberCheckbox")}</span>
                </label>
              )}
            </div>
          )}
        </div>

        <div className="ku-decision-actions">
          <Button
            type="button"
            variant="outline"
            data-initial-focus=""
            disabled={isWrongLockedActive}
            onClick={() => {
              if (!isWrongLockedActive) {
                abortFlow("manual");
              }
            }}
          >
            {isWrongLockedActive
              ? t("agentShield.mobileAntiFraudWrongLockWaitBtn", { secs: secondsLeft })
              : t("app.cancel")}
          </Button>
          {isWarningStep && (
            <Button
              type="button"
              variant="destructive"
              className="bg-[#dc2626] text-white hover:bg-[#b91c1c] dark:bg-[#ef4444] dark:text-white dark:hover:bg-[#dc2626]"
              disabled={!warningReady}
              onClick={handleAdvanceWarning}
            >
              {secondsLeft > 0
                ? t("agentShield.mobileAntiFraudNextWaitBtn", { secs: secondsLeft })
                : t("agentShield.mobileAntiFraudNextToQuizBtn")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

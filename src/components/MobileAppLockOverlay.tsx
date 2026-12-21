import { Delete, Eye, EyeOff, Fingerprint, LockKeyhole, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useEffect, useRef, useState } from "react";
import { capturePointerSafe, remoteApi } from "../api/remote";
import {
  APP_LOCK_COOLDOWN_MS,
  APP_LOCK_IDLE_OPTIONS,
  APP_LOCK_MAX_FAILED_ATTEMPTS,
  DEFAULT_APP_LOCK_CONFIG,
  hashLockSecret,
  isValidAppLockPassword,
  isValidAppLockPin,
  loadAppLockConfig,
  saveAppLockConfig,
  verifyAppLockSecret,
  type AppLockConfig,
  type AppLockIdleMinutes,
  type AppLockMode,
} from "../utils/appLock";

export {
  DEFAULT_APP_LOCK_CONFIG,
  hashLockSecret,
  loadAppLockConfig,
  saveAppLockConfig,
  type AppLockConfig,
  type AppLockIdleMinutes,
  type AppLockMode,
};

interface GesturePadProps {
  onComplete: (pattern: string) => void;
  errorFlash?: boolean;
  surface?: "dark" | "card";
}

function NineDotGesturePad({ onComplete, errorFlash, surface = "dark" }: GesturePadProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const selectedRef = useRef<number[]>([]);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const drawingRef = useRef(false);

  const dotCenters = [
    { x: 50, y: 50 },
    { x: 130, y: 50 },
    { x: 210, y: 50 },
    { x: 50, y: 130 },
    { x: 130, y: 130 },
    { x: 210, y: 130 },
    { x: 50, y: 210 },
    { x: 130, y: 210 },
    { x: 210, y: 210 },
  ];

  const hitTestDot = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const lx = ((clientX - rect.left) / rect.width) * 260;
    const ly = ((clientY - rect.top) / rect.height) * 260;
    setCursor({ x: lx, y: ly });
    for (let i = 0; i < dotCenters.length; i++) {
      const dx = lx - dotCenters[i].x;
      const dy = ly - dotCenters[i].y;
      if (dx * dx + dy * dy <= 28 * 28) {
        return i;
      }
    }
    return null;
  };

  const finishGesture = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    setCursor(null);
    const snapshot = selectedRef.current;
    selectedRef.current = [];
    setSelected([]);
    if (snapshot.length > 0) {
      onComplete(snapshot.join("-"));
    }
  };

  const isCard = surface === "card";
  const strokeColor = errorFlash ? "#ef4444" : isCard ? "var(--foreground)" : "#fafafa";
  const activeRingFill = errorFlash
    ? "rgba(239, 68, 68, 0.16)"
    : isCard
    ? "rgba(100, 116, 139, 0.18)"
    : "rgba(255,255,255,0.2)";
  const idleRingFill = isCard
    ? "rgba(100, 116, 139, 0.09)"
    : "rgba(255, 255, 255, 0.06)";
  const idleRingStroke = isCard
    ? "rgba(100, 116, 139, 0.52)"
    : "rgba(255, 255, 255, 0.28)";
  const idleDotFill = isCard
    ? "var(--text-secondary, #475569)"
    : "rgba(255, 255, 255, 0.72)";

  return (
    <div
      ref={padRef}
      style={{
        width: 248,
        height: 248,
        touchAction: "none",
        userSelect: "none",
        position: "relative",
        borderRadius: isCard ? 16 : undefined,
        background: isCard ? "var(--bg-muted, rgba(148, 163, 184, 0.1))" : undefined,
        border: isCard ? "1px solid var(--border-subtle, rgba(148, 163, 184, 0.28))" : undefined,
      }}
      onPointerDown={(e) => {
        capturePointerSafe(e.currentTarget, e.pointerId);
        drawingRef.current = true;
        const hit = hitTestDot(e.clientX, e.clientY);
        const next = hit !== null ? [hit] : [];
        selectedRef.current = next;
        setSelected(next);
      }}
      onPointerMove={(e) => {
        if (!drawingRef.current) return;
        const hit = hitTestDot(e.clientX, e.clientY);
        if (hit !== null && !selectedRef.current.includes(hit)) {
          const next = [...selectedRef.current, hit];
          selectedRef.current = next;
          setSelected(next);
        }
      }}
      onPointerUp={finishGesture}
      onPointerCancel={finishGesture}
      onLostPointerCapture={finishGesture}
    >
      <svg viewBox="0 0 260 260" width="100%" height="100%">
        {selected.length > 1 &&
          selected.slice(0, -1).map((fromIdx, idx) => {
            const toIdx = selected[idx + 1];
            return (
              <line
                key={`${fromIdx}-${toIdx}`}
                x1={dotCenters[fromIdx].x}
                y1={dotCenters[fromIdx].y}
                x2={dotCenters[toIdx].x}
                y2={dotCenters[toIdx].y}
                stroke={strokeColor}
                strokeWidth="5"
                strokeLinecap="round"
              />
            );
          })}
        {selected.length > 0 && cursor && (
          <line
            x1={dotCenters[selected[selected.length - 1]].x}
            y1={dotCenters[selected[selected.length - 1]].y}
            x2={cursor.x}
            y2={cursor.y}
            stroke={strokeColor}
            strokeWidth="3.5"
            strokeOpacity="0.65"
            strokeLinecap="round"
          />
        )}
        {dotCenters.map((pt, idx) => {
          const active = selected.includes(idx);
          return (
            <g key={idx}>
              <circle
                cx={pt.x}
                cy={pt.y}
                r={22}
                fill={active ? activeRingFill : idleRingFill}
                stroke={active ? strokeColor : idleRingStroke}
                strokeWidth="2.2"
              />
              <circle
                cx={pt.x}
                cy={pt.y}
                r={active ? 7.5 : 5.5}
                fill={active ? strokeColor : idleDotFill}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

interface MobileAppLockOverlayProps {
  locked: boolean;
  config: AppLockConfig;
  t: (key: string, params?: Record<string, string | number>) => string;
  onUnlock: () => void;
  isMobile?: boolean;
  signedIn?: boolean;
  onForgotReset?: () => void;
}

export function MobileAppLockOverlay({
  locked,
  config,
  t,
  onUnlock,
  isMobile = true,
  signedIn = false,
  onForgotReset,
}: MobileAppLockOverlayProps) {
  const [pinBuf, setPinBuf] = useState("");
  const [pwdBuf, setPwdBuf] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorFlash, setErrorFlash] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownUntilMs, setCooldownUntilMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showForgotConfirm, setShowForgotConfirm] = useState(false);
  const [showDesktopPad, setShowDesktopPad] = useState(false);
  const pwdInputRef = useRef<HTMLInputElement | null>(null);

  const cooldownSecs = Math.max(0, Math.ceil((cooldownUntilMs - nowMs) / 1000));
  const isCoolingDown = cooldownSecs > 0;

  useEffect(() => {
    if (cooldownUntilMs <= Date.now()) return;
    const id = window.setInterval(() => {
      const cur = Date.now();
      setNowMs(cur);
      if (cur >= cooldownUntilMs) {
        setCooldownUntilMs(0);
        setFailedAttempts(0);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [cooldownUntilMs]);

  const triggerBiometric = () => {
    void remoteApi
      .authenticateMobileBiometric(
        t("kuku.appLockTitle"),
        t("kuku.appLockBioPrompt"),
        t("kuku.appLockUseSecretBtn")
      )
      .then((ok) => {
        if (ok) {
          setPinBuf("");
          setPwdBuf("");
          setErrorMsg(null);
          setFailedAttempts(0);
          setShowForgotConfirm(false);
          onUnlock();
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (locked && config.enabled) {
      // Dismiss any open Radix select portals sitting above the lock overlay (`z-index: 2147483000`).
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        active.blur();
      }
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      setPinBuf("");
      setPwdBuf("");
      setErrorMsg(null);
      setShowForgotConfirm(false);
      if (isMobile && config.biometricEnabled) {
        triggerBiometric();
      } else if (config.mode === "password") {
        window.setTimeout(() => pwdInputRef.current?.focus(), 60);
      }
    } else if (!locked) {
      setFailedAttempts(0);
      setCooldownUntilMs(0);
      setErrorMsg(null);
      setShowForgotConfirm(false);
    }
  }, [locked, config.enabled, config.biometricEnabled, config.mode, isMobile]);

  const registerFailure = () => {
    const nextFail = failedAttempts + 1;
    setFailedAttempts(nextFail);
    setPinBuf("");
    setPwdBuf("");
    setErrorFlash(true);
    navigator.vibrate?.(40);
    window.setTimeout(() => setErrorFlash(false), 500);
    if (nextFail >= APP_LOCK_MAX_FAILED_ATTEMPTS) {
      const until = Date.now() + APP_LOCK_COOLDOWN_MS;
      setNowMs(Date.now());
      setCooldownUntilMs(until);
      setErrorMsg(null);
    } else {
      setErrorMsg(t("kuku.appLockWrongError"));
    }
  };

  const verifySecret = (raw: string) => {
    if (isCoolingDown) return;
    if (verifyAppLockSecret(config, raw)) {
      setPinBuf("");
      setPwdBuf("");
      setErrorMsg(null);
      setFailedAttempts(0);
      setCooldownUntilMs(0);
      setShowForgotConfirm(false);
      onUnlock();
    } else {
      registerFailure();
    }
  };

  const appendPinDigit = (d: string) => {
    if (isCoolingDown) return;
    const next = (pinBuf + d).slice(0, 6);
    setPinBuf(next);
    setErrorMsg(null);
    if (verifyAppLockSecret(config, next)) {
      setPinBuf("");
      setFailedAttempts(0);
      setCooldownUntilMs(0);
      setShowForgotConfirm(false);
      onUnlock();
    } else if (next.length >= 6) {
      registerFailure();
    }
  };

  // Desktop keyboard input for PIN mode (`0-9`, `Backspace`, `Enter`)
  useEffect(() => {
    if (!locked || !config.enabled || isMobile || config.mode !== "pin" || showForgotConfirm) {
      return;
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isCoolingDown) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (/^\d$/.test(ev.key)) {
        ev.preventDefault();
        appendPinDigit(ev.key);
      } else if (ev.key === "Backspace") {
        ev.preventDefault();
        setPinBuf((p) => p.slice(0, -1));
      } else if (ev.key === "Enter" && pinBuf.length >= 4) {
        ev.preventDefault();
        verifySecret(pinBuf);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (!locked || !config.enabled) return null;

  const statusText = isCoolingDown
    ? t("kuku.appLockCooldownError", { secs: cooldownSecs })
    : errorMsg ??
      t(
        config.mode === "gesture"
          ? "kuku.appLockDrawGestureHint"
          : config.mode === "password"
            ? "kuku.appLockEnterPasswordHint"
            : "kuku.appLockEnterPinHint"
      );

  const showPad = isMobile || showDesktopPad;

  const innerContent = (
    <>
      <div className="flex size-12 items-center justify-center rounded-full bg-white/10">
        <LockKeyhole className="size-5" aria-hidden="true" />
      </div>
      <div className="grid gap-1">
        <h1 className="text-lg font-semibold tracking-tight">{t("kuku.appLockTitle")}</h1>
        {!isMobile && (
          <p className="text-xs text-neutral-400">{t("kuku.appLockHostAliveHint")}</p>
        )}
      </div>
      <p
        role="status"
        className={
          errorMsg || isCoolingDown ? "text-sm text-red-400" : "text-sm text-neutral-300"
        }
      >
        {statusText}
      </p>

      {config.mode === "gesture" ? (
        <NineDotGesturePad
          errorFlash={errorFlash}
          onComplete={(pattern) => verifySecret(pattern)}
        />
      ) : config.mode === "password" ? (
        <form
          className="flex w-full max-w-[300px] flex-col gap-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!isCoolingDown && pwdBuf.length > 0) {
              verifySecret(pwdBuf);
            }
          }}
        >
          <div className="relative flex items-center">
            <Input
              ref={pwdInputRef}
              type={showPwd ? "text" : "password"}
              value={pwdBuf}
              disabled={isCoolingDown}
              autoFocus
              autoComplete="current-password"
              aria-label={t("kuku.appLockEnterPasswordHint")}
              placeholder={t("kuku.appLockPasswordPlaceholder1")}
              className="h-11 border-white/20 bg-white/10 pr-10 text-white placeholder:text-neutral-400"
              onChange={(e) => {
                setPwdBuf(e.target.value);
                setErrorMsg(null);
              }}
            />
            <button
              type="button"
              tabIndex={-1}
              aria-label={showPwd ? t("desk.hidePassword") : t("desk.showPassword")}
              className="absolute right-2.5 text-neutral-300 hover:text-white"
              onClick={() => setShowPwd((v) => !v)}
            >
              {showPwd ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          <Button
            type="submit"
            disabled={isCoolingDown || pwdBuf.length < 1}
            className="h-11 bg-white text-neutral-950 hover:bg-neutral-200"
          >
            {t("kuku.appLockUnlockBtn")}
          </Button>
        </form>
      ) : (
        <>
          <div className="my-2 flex gap-3" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map((idx) => (
              <span
                key={idx}
                className="size-3 rounded-full border border-white/40 bg-white/10 data-[filled=true]:bg-white"
                data-filled={idx < pinBuf.length}
              />
            ))}
          </div>
          {!isMobile && (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 bg-white/10 text-xs text-neutral-200 hover:bg-white/20 hover:text-white"
                disabled={isCoolingDown || pinBuf.length < 4}
                onClick={() => verifySecret(pinBuf)}
              >
                {t("kuku.appLockUnlockBtn")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs text-neutral-400 hover:bg-white/10 hover:text-white"
                onClick={() => setShowDesktopPad((v) => !v)}
              >
                {showDesktopPad ? t("kuku.appLockHideKeypadBtn") : t("kuku.appLockShowKeypadBtn")}
              </Button>
            </div>
          )}
          {showPad && (
            <div className="ku-lock-pad">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
                <Button
                  key={d}
                  type="button"
                  variant="ghost"
                  disabled={isCoolingDown}
                  onClick={() => appendPinDigit(d)}
                >
                  {d}
                </Button>
              ))}
              {isMobile && config.biometricEnabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="ku-lock-action"
                  title={t("kuku.appLockBioShort")}
                  aria-label={t("kuku.appLockBioBtn")}
                  onClick={triggerBiometric}
                >
                  <Fingerprint className="size-6" />
                </Button>
              ) : (
                <span aria-hidden="true" />
              )}
              <Button
                type="button"
                variant="ghost"
                disabled={isCoolingDown}
                onClick={() => appendPinDigit("0")}
              >
                0
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="ku-lock-action"
                aria-label={t("desk.eraseDigit")}
                disabled={isCoolingDown}
                onClick={() => setPinBuf((p) => p.slice(0, -1))}
              >
                <Delete className="size-5" />
              </Button>
            </div>
          )}
        </>
      )}

      {isMobile && config.biometricEnabled && config.mode !== "pin" && (
        <Button
          type="button"
          variant="ghost"
          className="h-11 bg-white/10 text-white hover:bg-white/20 hover:text-white"
          onClick={triggerBiometric}
        >
          <Fingerprint />
          {t("kuku.appLockBioBtn")}
        </Button>
      )}

      {onForgotReset && (
        <div className="mt-2 flex w-full max-w-[320px] flex-col items-center gap-2">
          {!showForgotConfirm ? (
            <button
              type="button"
              className="text-xs text-neutral-400 underline-offset-4 hover:text-white hover:underline"
              onClick={() => setShowForgotConfirm(true)}
            >
              {t("kuku.appLockForgotBtn")}
            </button>
          ) : (
            <div className="w-full rounded-xl border border-red-400/35 bg-red-500/10 p-3 text-left text-xs text-neutral-200">
              <p className="leading-relaxed">
                {t(signedIn ? "kuku.appLockForgotConfirmSignedIn" : "kuku.appLockForgotConfirmLocal")}
              </p>
              <div className="mt-2.5 flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="flex-1"
                  onClick={() => {
                    setShowForgotConfirm(false);
                    setFailedAttempts(0);
                    setCooldownUntilMs(0);
                    onForgotReset();
                  }}
                >
                  {t("kuku.appLockForgotResetBtn")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="flex-1 text-neutral-200 hover:bg-white/10 hover:text-white"
                  onClick={() => setShowForgotConfirm(false)}
                >
                  {t("desk.cancel")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("kuku.appLockTitle")}
      className={isMobile ? "ku-lock-overlay" : "ku-lock-overlay ku-lock-overlay-desktop"}
      data-tauri-drag-region={!isMobile || undefined}
    >
      {isMobile ? innerContent : <div className="ku-lock-card">{innerContent}</div>}
    </div>
  );
}

interface AppLockSetupModalProps {
  open: boolean;
  config: AppLockConfig;
  biometricAvailable: boolean;
  isMobile?: boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
  onSave: (next: AppLockConfig) => void;
  onClose: () => void;
}

export function AppLockSetupModal({
  open,
  config,
  biometricAvailable,
  isMobile = true,
  t,
  onSave,
  onClose,
}: AppLockSetupModalProps) {
  const [step, setStep] = useState<"verify" | "configure">("configure");
  const [currentSecret, setCurrentSecret] = useState("");
  const [mode, setMode] = useState<AppLockMode>(config.mode);
  const [pin1, setPin1] = useState("");
  const [pin2, setPin2] = useState("");
  const [pwd1, setPwd1] = useState("");
  const [pwd2, setPwd2] = useState("");
  const [gesture1, setGesture1] = useState<string | null>(null);
  const [bioOn, setBioOn] = useState(config.biometricEnabled);
  const [lockOnStartup, setLockOnStartup] = useState(config.lockOnStartup);
  const [lockOnMinimize, setLockOnMinimize] = useState(config.lockOnMinimize);
  const [idleLockMinutes, setIdleLockMinutes] = useState<AppLockIdleMinutes>(config.idleLockMinutes);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStep(config.enabled ? "verify" : "configure");
      setCurrentSecret("");
      const initialMode: AppLockMode =
        !isMobile && config.mode === "gesture" ? "pin" : config.mode;
      setMode(initialMode);
      setPin1("");
      setPin2("");
      setPwd1("");
      setPwd2("");
      setGesture1(null);
      setBioOn(config.biometricEnabled);
      setLockOnStartup(config.lockOnStartup);
      setLockOnMinimize(config.lockOnMinimize);
      setIdleLockMinutes(config.idleLockMinutes);
      setErr(null);
    }
  }, [open, config, isMobile]);

  if (!open) return null;

  const basePolicy = {
    biometricEnabled: isMobile && biometricAvailable && bioOn,
    lockOnStartup,
    lockOnMinimize: !isMobile && lockOnMinimize,
    idleLockMinutes,
  };

  const handleSavePin = () => {
    const clean1 = pin1.trim();
    if (!isValidAppLockPin(clean1)) {
      setErr(t("kuku.appLockPinFormatErr"));
      return;
    }
    if (clean1 !== pin2.trim()) {
      setErr(t("kuku.appLockMismatchErr"));
      return;
    }
    onSave({
      enabled: true,
      mode: "pin",
      secretHash: hashLockSecret(clean1),
      ...basePolicy,
    });
    onClose();
  };

  const handleSavePassword = () => {
    const clean1 = pwd1.trim();
    if (!isValidAppLockPassword(clean1)) {
      setErr(t("kuku.appLockPasswordFormatErr"));
      return;
    }
    if (clean1 !== pwd2.trim()) {
      setErr(t("kuku.appLockMismatchErr"));
      return;
    }
    onSave({
      enabled: true,
      mode: "password",
      secretHash: hashLockSecret(clean1),
      ...basePolicy,
    });
    onClose();
  };

  const availableModes: Array<{ value: AppLockMode; label: string }> = isMobile
    ? [
        { value: "pin", label: t("kuku.appLockModePin") },
        { value: "gesture", label: t("kuku.appLockModeGesture") },
        { value: "password", label: t("kuku.appLockModePassword") },
      ]
    : [
        { value: "pin", label: t("kuku.appLockModePin") },
        { value: "password", label: t("kuku.appLockModePassword") },
      ];

  const handleVerifyCurrent = (raw: string) => {
    if (verifyAppLockSecret(config, raw)) {
      setErr(null);
      setCurrentSecret("");
      setStep("configure");
    } else {
      setErr(t("kuku.appLockWrongError"));
      setCurrentSecret("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="ku-lock-setup" showCloseButton={false} aria-describedby={undefined}>
        <header className="flex items-center justify-between gap-2">
          <DialogTitle>{t("kuku.appLockSetupTitle")}</DialogTitle>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-10 shrink-0"
            aria-label={t("desk.close")}
            onClick={onClose}
          >
            <X />
          </Button>
        </header>

        {step === "verify" ? (
          <div className="grid min-h-0 min-w-0 gap-3 overflow-y-auto p-1">
            <p className="text-sm text-muted-foreground">{t("kuku.appLockVerifyCurrentHint")}</p>
            {err && (
              <p role="alert" className="text-sm text-destructive">
                {err}
              </p>
            )}
            {config.mode === "gesture" ? (
              <div className="grid justify-items-center gap-2">
                <NineDotGesturePad
                  surface="card"
                  onComplete={(pat) => handleVerifyCurrent(pat)}
                />
              </div>
            ) : (
              <form
                className="grid gap-2.5"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  handleVerifyCurrent(currentSecret);
                }}
              >
                <Input
                  type="password"
                  inputMode={config.mode === "pin" ? "numeric" : "text"}
                  maxLength={config.mode === "pin" ? 6 : 32}
                  value={currentSecret}
                  autoFocus
                  onChange={(e) => {
                    setCurrentSecret(
                      config.mode === "pin" ? e.target.value.replace(/\D/g, "") : e.target.value
                    );
                    setErr(null);
                  }}
                  placeholder={t("kuku.appLockVerifyCurrentPlaceholder")}
                  className="h-11"
                />
                <Button type="submit" className="h-10" disabled={currentSecret.length === 0}>
                  {t("kuku.appLockVerifyContinueBtn")}
                </Button>
              </form>
            )}
          </div>
        ) : (
          <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto p-1">
            <div
              className="grid gap-1 rounded-lg bg-muted p-1"
              style={{ gridTemplateColumns: `repeat(${availableModes.length}, minmax(0, 1fr))` }}
            >
              {availableModes.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  variant={mode === opt.value ? "outline" : "ghost"}
                  aria-pressed={mode === opt.value}
                  className="h-auto min-h-10 px-1 text-xs whitespace-normal"
                  onClick={() => {
                    setMode(opt.value);
                    setGesture1(null);
                    setErr(null);
                  }}
                >
                  {opt.label}
                </Button>
              ))}
            </div>

            {isMobile && biometricAvailable && (
              <label className="flex min-h-9 items-center justify-between gap-3 text-sm">
                <span>{t("kuku.appLockEnableBioLabel")}</span>
                <Switch checked={bioOn} onCheckedChange={setBioOn} />
              </label>
            )}

            <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/30 p-3">
              <label className="flex items-center justify-between gap-3 text-xs">
                <span>{t("kuku.appLockOnStartupLabel")}</span>
                <Switch checked={lockOnStartup} onCheckedChange={setLockOnStartup} />
              </label>
              {!isMobile && (
                <label className="flex items-center justify-between gap-3 text-xs">
                  <span>{t("kuku.appLockOnMinimizeLabel")}</span>
                  <Switch checked={lockOnMinimize} onCheckedChange={setLockOnMinimize} />
                </label>
              )}
              <div className="grid gap-1.5">
                <span className="text-xs text-muted-foreground">{t("kuku.appLockIdleLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {APP_LOCK_IDLE_OPTIONS.map((mins) => (
                    <Button
                      key={mins}
                      type="button"
                      size="xs"
                      variant={idleLockMinutes === mins ? "default" : "outline"}
                      aria-pressed={idleLockMinutes === mins}
                      onClick={() => setIdleLockMinutes(mins)}
                    >
                      {mins === 0
                        ? t("kuku.appLockIdleOff")
                        : t("kuku.appLockIdleMins", { mins })}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            {err && (
              <p role="alert" className="text-sm text-destructive">
                {err}
              </p>
            )}

            {mode === "pin" ? (
              <div className="grid min-w-0 gap-3">
                <Input
                  className="h-11"
                  aria-label={t("kuku.appLockPinPlaceholder1")}
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={pin1}
                  onChange={(e) => setPin1(e.target.value.replace(/\D/g, ""))}
                  placeholder={t("kuku.appLockPinPlaceholder1")}
                />
                <Input
                  className="h-11"
                  aria-label={t("kuku.appLockPinPlaceholder2")}
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={pin2}
                  onChange={(e) => setPin2(e.target.value.replace(/\D/g, ""))}
                  placeholder={t("kuku.appLockPinPlaceholder2")}
                />
                <Button type="button" className="h-11" onClick={handleSavePin}>
                  {t("kuku.appLockSaveBtn")}
                </Button>
              </div>
            ) : mode === "password" ? (
              <div className="grid min-w-0 gap-3">
                <Input
                  className="h-11"
                  aria-label={t("kuku.appLockPasswordPlaceholder1")}
                  type="password"
                  maxLength={32}
                  value={pwd1}
                  onChange={(e) => setPwd1(e.target.value)}
                  placeholder={t("kuku.appLockPasswordPlaceholder1")}
                />
                <Input
                  className="h-11"
                  aria-label={t("kuku.appLockPasswordPlaceholder2")}
                  type="password"
                  maxLength={32}
                  value={pwd2}
                  onChange={(e) => setPwd2(e.target.value)}
                  placeholder={t("kuku.appLockPasswordPlaceholder2")}
                />
                <Button type="button" className="h-11" onClick={handleSavePassword}>
                  {t("kuku.appLockSaveBtn")}
                </Button>
              </div>
            ) : (
              <div className="grid justify-items-center gap-3">
                <p role="status" className="text-center text-sm text-muted-foreground">
                  {gesture1 ? t("kuku.appLockGestureConfirmHint") : t("kuku.appLockGestureFirstHint")}
                </p>
                <NineDotGesturePad
                  surface="card"
                  onComplete={(pat) => {
                    const count = pat.split("-").length;
                    if (count < 4) {
                      setErr(t("kuku.appLockGestureMinDotsErr"));
                      return;
                    }
                    if (!gesture1) {
                      setGesture1(pat);
                      setErr(null);
                    } else if (gesture1 === pat) {
                      onSave({
                        enabled: true,
                        mode: "gesture",
                        secretHash: hashLockSecret(pat),
                        ...basePolicy,
                      });
                      onClose();
                    } else {
                      setGesture1(null);
                      setErr(t("kuku.appLockMismatchErr"));
                    }
                  }}
                />
              </div>
            )}

            {config.enabled && (
              <Button
                type="button"
                variant="destructive"
                className="h-11"
                onClick={() => {
                  onSave({ ...DEFAULT_APP_LOCK_CONFIG });
                  onClose();
                }}
              >
                {t("kuku.appLockDisableBtn")}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

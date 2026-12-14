import { Delete, Fingerprint, LockKeyhole, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useEffect, useRef, useState } from "react";
import { capturePointerSafe, remoteApi } from "../api/remote";

export interface AppLockConfig {
  enabled: boolean;
  mode: "pin" | "gesture";
  secretHash: string;
  biometricEnabled: boolean;
}

const APP_LOCK_STORAGE_KEY = "kuku.remote.appLock.v1";

export function loadAppLockConfig(): AppLockConfig {
  if (typeof window === "undefined") {
    return { enabled: false, mode: "pin", secretHash: "", biometricEnabled: false };
  }
  try {
    const raw = window.localStorage.getItem(APP_LOCK_STORAGE_KEY);
    if (!raw) return { enabled: false, mode: "pin", secretHash: "", biometricEnabled: false };
    const parsed = JSON.parse(raw) as Partial<AppLockConfig>;
    return {
      enabled: Boolean(parsed.enabled && parsed.secretHash),
      mode: parsed.mode === "gesture" ? "gesture" : "pin",
      secretHash: parsed.secretHash ?? "",
      biometricEnabled: Boolean(parsed.biometricEnabled),
    };
  } catch {
    return { enabled: false, mode: "pin", secretHash: "", biometricEnabled: false };
  }
}

export function saveAppLockConfig(cfg: AppLockConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APP_LOCK_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota errors
  }
}

export function hashLockSecret(secret: string): string {
  // Deterministic FNV-1a dual-lane 64-bit hex digest (synchronous & WebView-universal even on non-HTTPS origins)
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  const salted = `kuku-lock-v1:${secret}`;
  for (let i = 0; i < salted.length; i++) {
    const c = salted.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i * 31);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

interface GesturePadProps {
  onComplete: (pattern: string) => void;
  errorFlash?: boolean;
  surface?: "dark" | "card";
}

function NineDotGesturePad({ onComplete, errorFlash, surface = "dark" }: GesturePadProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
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
    if (selected.length > 0) {
      const code = selected.join("-");
      setSelected([]);
      onComplete(code);
    }
  };

  const isCard = surface === "card";
  const strokeColor = errorFlash ? "#ef4444" : isCard ? "var(--foreground)" : "#fafafa";
  const activeRingFill = errorFlash
    ? "rgba(239, 68, 68, 0.16)"
    : isCard
    ? "color-mix(in srgb, var(--foreground) 16%, transparent)"
    : "rgba(255,255,255,0.2)";
  const idleRingFill = isCard
    ? "color-mix(in srgb, var(--foreground) 7%, transparent)"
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
        setSelected(hit !== null ? [hit] : []);
      }}
      onPointerMove={(e) => {
        if (!drawingRef.current) return;
        const hit = hitTestDot(e.clientX, e.clientY);
        if (hit !== null) {
          setSelected((prev) => (prev.includes(hit) ? prev : [...prev, hit]));
        }
      }}
      onPointerUp={finishGesture}
      onPointerCancel={finishGesture}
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
}

export function MobileAppLockOverlay({
  locked,
  config,
  t,
  onUnlock,
}: MobileAppLockOverlayProps) {
  const [pinBuf, setPinBuf] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorFlash, setErrorFlash] = useState(false);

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
          setErrorMsg(null);
          onUnlock();
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (locked && config.enabled && config.biometricEnabled) {
      triggerBiometric();
    }
  }, [locked, config.enabled, config.biometricEnabled]);

  if (!locked || !config.enabled) return null;

  const verifySecret = (raw: string) => {
    if (hashLockSecret(raw) === config.secretHash) {
      setPinBuf("");
      setErrorMsg(null);
      onUnlock();
    } else {
      setPinBuf("");
      setErrorMsg(t("kuku.appLockWrongError"));
      setErrorFlash(true);
      navigator.vibrate?.(40);
      window.setTimeout(() => setErrorFlash(false), 500);
    }
  };

  const appendPinDigit = (d: string) => {
    const next = (pinBuf + d).slice(0, 6);
    setPinBuf(next);
    setErrorMsg(null);
    if (hashLockSecret(next) === config.secretHash) {
      setPinBuf("");
      onUnlock();
    } else if (next.length >= 6) {
      verifySecret(next);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={t("kuku.appLockTitle")} className="ku-lock-overlay">
      <div className="flex size-12 items-center justify-center rounded-full bg-white/10">
        <LockKeyhole className="size-5" aria-hidden="true" />
      </div>
      <h1 className="text-lg font-semibold tracking-tight">{t("kuku.appLockTitle")}</h1>
      <p role="status" className={errorMsg ? "text-sm text-red-400" : "text-sm text-neutral-300"}>
        {errorMsg ?? t(config.mode === "gesture" ? "kuku.appLockDrawGestureHint" : "kuku.appLockEnterPinHint")}
      </p>
      {config.mode === "gesture" ? (
        <NineDotGesturePad errorFlash={errorFlash} onComplete={pattern => verifySecret(pattern)} />
      ) : (
        <>
          <div className="my-2 flex gap-3" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map(idx => (
              <span key={idx} className="size-3 rounded-full border border-white/40 bg-white/10 data-[filled=true]:bg-white"
                data-filled={idx < pinBuf.length} />
            ))}
          </div>
          <div className="ku-lock-pad">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(d => (
              <Button key={d} type="button" variant="ghost" onClick={() => appendPinDigit(d)}>{d}</Button>
            ))}
            {config.biometricEnabled
              ? <Button type="button" variant="ghost" className="ku-lock-action"
                  title={t("kuku.appLockBioShort")} aria-label={t("kuku.appLockBioBtn")} onClick={triggerBiometric}>
                  <Fingerprint className="size-6" />
                </Button>
              : <span aria-hidden="true" />}
            <Button type="button" variant="ghost" onClick={() => appendPinDigit("0")}>0</Button>
            <Button type="button" variant="ghost" className="ku-lock-action" aria-label={t("desk.eraseDigit")}
              onClick={() => setPinBuf(p => p.slice(0, -1))}>
              <Delete className="size-5" />
            </Button>
          </div>
        </>
      )}
      {config.biometricEnabled && config.mode === "gesture" && (
        <Button type="button" variant="ghost" className="h-11 bg-white/10 text-white hover:bg-white/20 hover:text-white"
          onClick={triggerBiometric}><Fingerprint />{t("kuku.appLockBioBtn")}</Button>
      )}
    </div>
  );
}

interface AppLockSetupModalProps {
  open: boolean;
  config: AppLockConfig;
  biometricAvailable: boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
  onSave: (next: AppLockConfig) => void;
  onClose: () => void;
}

export function AppLockSetupModal({
  open,
  config,
  biometricAvailable,
  t,
  onSave,
  onClose,
}: AppLockSetupModalProps) {
  const [mode, setMode] = useState<"pin" | "gesture">(config.mode);
  const [pin1, setPin1] = useState("");
  const [pin2, setPin2] = useState("");
  const [gesture1, setGesture1] = useState<string | null>(null);
  const [bioOn, setBioOn] = useState(config.biometricEnabled);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode(config.mode);
      setPin1("");
      setPin2("");
      setGesture1(null);
      setBioOn(config.biometricEnabled);
      setErr(null);
    }
  }, [open, config]);

  if (!open) return null;

  const handleSavePin = () => {
    const clean1 = pin1.trim();
    if (!/^\d{4,6}$/.test(clean1)) {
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
      biometricEnabled: biometricAvailable && bioOn,
    });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent className="ku-lock-setup" showCloseButton={false} aria-describedby={undefined}>
        <header className="flex items-center justify-between gap-2">
          <DialogTitle>{t("kuku.appLockSetupTitle")}</DialogTitle>
          <Button type="button" size="icon" variant="ghost" className="size-10 shrink-0" aria-label={t("desk.close")}
            onClick={onClose}><X /></Button>
        </header>
        <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto p-1">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            <Button type="button" variant={mode === "pin" ? "outline" : "ghost"} aria-pressed={mode === "pin"}
              className="h-auto min-h-10 px-1 whitespace-normal" onClick={() => {
                setMode("pin");
                setErr(null);
              }}>
              {t("kuku.appLockModePin")}
            </Button>
            <Button type="button" variant={mode === "gesture" ? "outline" : "ghost"} aria-pressed={mode === "gesture"}
              className="h-auto min-h-10 px-1 whitespace-normal" onClick={() => {
                setMode("gesture");
                setGesture1(null);
                setErr(null);
              }}>
              {t("kuku.appLockModeGesture")}
            </Button>
          </div>
          {biometricAvailable && (
            <label className="flex min-h-10 items-center justify-between gap-3 text-sm">
              {t("kuku.appLockEnableBioLabel")}
              <Switch checked={bioOn} onCheckedChange={setBioOn} />
            </label>
          )}
          {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
          {mode === "pin" ? (
            <div className="grid min-w-0 gap-3">
              <Input className="h-11" aria-label={t("kuku.appLockPinPlaceholder1")}
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={pin1}
                onChange={(e) => setPin1(e.target.value.replace(/\D/g, ""))}
                placeholder={t("kuku.appLockPinPlaceholder1")}
              />
              <Input className="h-11" aria-label={t("kuku.appLockPinPlaceholder2")}
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={pin2}
                onChange={(e) => setPin2(e.target.value.replace(/\D/g, ""))}
                placeholder={t("kuku.appLockPinPlaceholder2")}
              />
              <Button type="button" className="h-11" onClick={handleSavePin}>{t("kuku.appLockSaveBtn")}</Button>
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
                      biometricEnabled: biometricAvailable && bioOn,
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
            <Button type="button" variant="destructive" className="h-11"
              onClick={() => {
                onSave({ enabled: false, mode: "pin", secretHash: "", biometricEnabled: false });
                onClose();
              }}
            >
              {t("kuku.appLockDisableBtn")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

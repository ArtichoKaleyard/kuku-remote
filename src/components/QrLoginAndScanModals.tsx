import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { CameraOff, ImagePlus, Monitor, RefreshCw, ShieldAlert, X } from "lucide-react";
import { DecisionDialog } from "./DecisionDialog";
import { Button } from "@/components/ui/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { remoteApi } from "../api/remote";
import type {
  AccountSessionView,
  DesktopQrLoginChallengeView,
  PendingControlApprovalView,
  ScannedQrLoginInfo,
} from "../types/remote";
import { logDiag } from "../utils/diagLogger";
import { localizeRemoteError } from "../utils/errorLocalizer";
import { buildQrSvgPath, encodeQrMatrix } from "../utils/qrCodeSvg";
import { ControlCenterSsoSection } from "./ControlCenterSsoSection";

export const QR_CAMERA_GET_USER_MEDIA_TIMEOUT_MS = 8_000;
export const QR_CAMERA_PREVIEW_WATCHDOG_MS = 4_500;

export class CameraTimeoutError extends Error {
  constructor(message = "getUserMedia timed out") {
    super(message);
    this.name = "CameraTimeoutError";
  }
}

export function isCameraPermissionDeniedError(err: unknown): boolean {
  const name =
    err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name ?? "")
      : "";
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError"
  ) {
    return true;
  }
  const msg = String(err ?? "");
  return /\b(NotAllowedError|PermissionDeniedError|SecurityError)\b/i.test(msg);
}

export async function acquireQrCameraStream(
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
  timeoutMs = QR_CAMERA_GET_USER_MEDIA_TIMEOUT_MS
): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    },
    {
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];

  const callWithTimeout = (constraints: MediaStreamConstraints): Promise<MediaStream> => {
    let timedOut = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const rawPromise = getUserMedia(constraints).then((stream) => {
      if (timedOut) {
        stream.getTracks().forEach((tr) => tr.stop());
      }
      return stream;
    });
    const timeoutPromise = new Promise<MediaStream>((_, reject) => {
      timerId = setTimeout(() => {
        timedOut = true;
        reject(new CameraTimeoutError(`getUserMedia timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    return Promise.race([rawPromise, timeoutPromise]).finally(() => {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    });
  };

  for (let i = 0; i < attempts.length; i += 1) {
    try {
      return await callWithTimeout(attempts[i]);
    } catch (err) {
      if (
        isCameraPermissionDeniedError(err) ||
        err instanceof CameraTimeoutError ||
        i === attempts.length - 1
      ) {
        throw err;
      }
      logDiag(
        "warn",
        "qr.camera",
        `[qr.camera] getUserMedia attempt ${i + 1} failed (${String(err)}), trying fallback constraints`
      );
    }
  }
  throw new Error("Unable to acquire camera stream");
}

type CameraErrorKind =
  | "unsupported"
  | "permission_denied"
  | "permanently_denied"
  | "timeout"
  | "black_preview"
  | "generic";

interface CameraErrorState {
  kind: CameraErrorKind;
  detail?: string;
}

type JsQrDecoder = typeof import("jsqr").default;

interface WebBarcodeDetectorInstance {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
}

interface WebBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): WebBarcodeDetectorInstance;
  getSupportedFormats?: () => Promise<string[]>;
}

let jsQrPromise: Promise<JsQrDecoder | null> | null = null;

function loadJsQr(): Promise<JsQrDecoder | null> {
  if (!jsQrPromise) {
    jsQrPromise = import("jsqr")
      .then((mod) => mod.default)
      .catch(() => {
        jsQrPromise = null;
        return null;
      });
  }
  return jsQrPromise;
}

function decodeCanvasWithJsQr(
  jsQR: JsQrDecoder,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): string | null {
  if (w <= 0 || h <= 0) return null;
  const img = ctx.getImageData(0, 0, w, h);
  const hit = jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" });
  return hit?.data?.trim() || null;
}

async function createQrBarcodeDetector(): Promise<WebBarcodeDetectorInstance | null> {
  const DetectorCtor = (
    window as unknown as { BarcodeDetector?: WebBarcodeDetectorConstructor }
  ).BarcodeDetector;
  if (!DetectorCtor) return null;
  try {
    if (typeof DetectorCtor.getSupportedFormats === "function") {
      const formats = await DetectorCtor.getSupportedFormats();
      if (!Array.isArray(formats) || !formats.includes("qr_code")) {
        return null;
      }
    }
    return new DetectorCtor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

interface DesktopQrLoginPanelProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  onSuccess: (session: AccountSessionView, trustMode: string, ticketId?: string) => void;
  onSwitchOtherMethods: () => void;
  onShowToast: (msg: string) => void;
}

export function DesktopQrLoginPanel({
  t,
  onSuccess,
  onSwitchOtherMethods,
  onShowToast,
}: DesktopQrLoginPanelProps) {
  const [challenge, setChallenge] = useState<DesktopQrLoginChallengeView | null>(null);
  const [loading, setLoading] = useState(true);
  const [qrError, setQrError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(180);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  const loadNewQr = () => {
    setLoading(true);
    setQrError(null);
    void remoteApi
      .startDesktopQrLogin()
      .then((ch) => {
        setChallenge(ch);
        setSecondsLeft(Math.max(0, Math.ceil((ch.expires_at_ms - Date.now()) / 1000)));
      })
      .catch((e) => {
        const rawMsg = e instanceof Error ? e.message : String(e ?? "");
        const msg =
          rawMsg === "TypeError: Failed to fetch" || rawMsg === "Failed to fetch"
            ? t("desk.qrUnavailable")
            : localizeRemoteError(e, t);
        setQrError(msg);
        onShowToast(msg);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadNewQr();
  }, []);

  useEffect(() => {
    if (!challenge || challenge.status === "expired" || challenge.status === "confirmed") {
      return;
    }
    let pollInFlight = false;
    const timer = window.setInterval(() => {
      const rem = Math.max(0, Math.ceil((challenge.expires_at_ms - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem <= 0) {
        setChallenge((prev) => (prev ? { ...prev, status: "expired" } : prev));
        return;
      }
      if (pollInFlight) return;
      pollInFlight = true;
      void remoteApi
        .pollDesktopQrLogin(challenge.qr_id)
        .then((next) => {
          setChallenge(next);
          if (next.status === "confirmed" && next.session) {
            onSuccessRef.current(next.session, next.trust_mode);
          }
        })
        .catch(() => {})
        .finally(() => {
          pollInFlight = false;
        });
    }, 1100);
    return () => window.clearInterval(timer);
  }, [challenge?.qr_id, challenge?.status, challenge?.expires_at_ms]);

  const qrSvg = useMemo(() => {
    if (!challenge?.qr_uri) return null;
    try {
      return buildQrSvgPath(encodeQrMatrix(challenge.qr_uri));
    } catch {
      return null;
    }
  }, [challenge?.qr_uri]);

  const isExpired = challenge?.status === "expired" || secondsLeft <= 0;
  const isScanned = challenge?.status === "scanned";

  return (
    <div className="flex flex-col items-center gap-3.5">
      <p className="text-center text-sm text-muted-foreground">{t("desk.accountQrHint")}</p>
      <div className="relative flex aspect-square w-[228px] max-w-full items-center justify-center overflow-hidden rounded-xl border border-border bg-white p-3">
        {loading ? (
          <div style={{ fontSize: 12.5, color: "#52525b" }}>{t("kuku.qrGenerating")}</div>
        ) : qrError || !qrSvg ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
              padding: 10,
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: 11.5, color: "#dc2626", lineHeight: 1.4, wordBreak: "break-word" }}>
              {qrError || t("kuku.qrExpiredTitle")}
            </div>
            <Button type="button" size="sm" onClick={loadNewQr}>
              {t("kuku.qrRefreshBtn")}
            </Button>
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
            width="212"
            height="212"
            shapeRendering="crispEdges" role="img" aria-label={t("kuku.modeQrTab")}
          >
            <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#ffffff" />
            <path d={qrSvg.pathData} fill="#111827" />
          </svg>
        )}

        {(isExpired || isScanned) && !loading && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(15, 23, 42, 0.84)",
              backdropFilter: "blur(4px)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              padding: 14,
              color: "#ffffff",
              textAlign: "center",
            }}
          >
            {isScanned ? (
              <>
                <div
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 999,
                    background: "rgba(34, 197, 94, 0.25)",
                    border: "1px solid rgba(34, 197, 94, 0.7)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 18,
                  }}
                >
                  ✓
                </div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t("kuku.qrScannedTitle")}</div>
                <div style={{ fontSize: 11.5, color: "rgba(255,255,255,0.82)", lineHeight: 1.4 }}>
                  {challenge?.scanner_name || challenge?.scanner_email
                    ? t("kuku.qrScannedBy", {
                        who: challenge.scanner_name ?? challenge.scanner_email ?? "",
                      })
                    : t("kuku.qrScannedHint")}
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{t("kuku.qrExpiredTitle")}</div>
                <Button type="button" size="sm" onClick={loadNewQr}>
                  {t("kuku.qrRefreshBtn")}
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {(loading || (!qrError && qrSvg && (!isExpired || isScanned))) && (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          {!loading && <span>{t("kuku.qrExpiresIn", { sec: secondsLeft })}</span>}
          <Button type="button" variant="link" size="xs" className="px-0" onClick={loadNewQr}>
            <RefreshCw />{t("kuku.qrRefreshBtn")}
          </Button>
        </div>
      )}
      {challenge?.lan_only && !loading && !qrError && (
        <Alert className="w-full border-amber-500/40 bg-amber-500/10">
          <ShieldAlert />
          <AlertDescription className="text-xs leading-5 text-foreground">
            {t("kuku.qrLanOnlyWarning")}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex w-full flex-col gap-2 border-t border-border pt-4">
        <ControlCenterSsoSection
          t={t}
          showDivider={false}
          onShowToast={onShowToast}
          onSuccess={onSuccess}
        />
        <Button
          type="button"
          variant="ghost" className="h-auto min-h-9 w-full whitespace-normal"
          onClick={onSwitchOtherMethods}
        >
          {t("desk.accountOther")}
        </Button>
      </div>
    </div>
  );
}

interface MobileQrScannerModalProps {
  open: boolean;
  onClose: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  signedIn: boolean;
  onRequireSignIn: () => void;
  onConfirmed: () => void;
  onShowToast: (msg: string) => void;
  onDirectConnectQr?: (targetAddrOrId: string, pin?: string) => void;
}

export function MobileQrScannerModal({
  open,
  onClose,
  t,
  signedIn,
  onRequireSignIn,
  onConfirmed,
  onShowToast,
  onDirectConnectQr,
}: MobileQrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [manualUri, setManualUri] = useState("");
  const [cameraError, setCameraError] = useState<CameraErrorState | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [scannedInfo, setScannedInfo] = useState<ScannedQrLoginInfo | null>(null);
  const [idleMins, setIdleMins] = useState<number>(30);
  const [submitting, setSubmitting] = useState(false);
  const handlingScanRef = useRef<boolean>(false);
  const isAndroid =
    typeof navigator !== "undefined" && /\bAndroid\b/i.test(navigator.userAgent);

  const encodeRgbaToBase64 = (bytes: Uint8ClampedArray): string => {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
    }
    return btoa(bin);
  };

  const handlePickQrPhoto = async (file: File | null) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (nw <= 0 || nh <= 0) {
        onShowToast(t("kuku.qrPhotoNotFound"));
        return;
      }

      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(1, nw, nh));
      const fullW = Math.max(16, Math.round(nw * scale));
      const fullH = Math.max(16, Math.round(nh * scale));
      const canvas = document.createElement("canvas");
      canvas.width = fullW;
      canvas.height = fullH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, fullW, fullH);

      let decoded: string | null = null;

      // 1. Offline pure-JS jsQR high-res pass (full image + 70% center crop)
      const jsQR = await loadJsQr();
      if (jsQR) {
        decoded = decodeCanvasWithJsQr(jsQR, ctx, fullW, fullH);
        if (!decoded) {
          const cropSide = Math.max(16, Math.min(nw, nh, Math.floor(Math.min(nw, nh) * 0.7)));
          const sx = Math.max(0, Math.floor((nw - cropSide) / 2));
          const sy = Math.max(0, Math.floor((nh - cropSide) / 2));
          const outSide = Math.min(1024, cropSide);
          const cropCanvas = document.createElement("canvas");
          cropCanvas.width = outSide;
          cropCanvas.height = outSide;
          const cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
          if (cropCtx) {
            cropCtx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, outSide, outSide);
            decoded = decodeCanvasWithJsQr(jsQR, cropCtx, outSide, outSide);
          }
        }
      }

      // 2. Native WebView BarcodeDetector fallback (if qr_code format is genuinely supported)
      if (!decoded) {
        const detector = await createQrBarcodeDetector();
        if (detector) {
          try {
            const codes = await detector.detect(canvas);
            decoded = codes.find((c) => Boolean(c.rawValue?.trim()))?.rawValue?.trim() || null;
          } catch {
            // Fall through to native host QR decoder
          }
        }
      }

      // 3. Host RGBA QR decoder fallback (iOS CoreImage CIDetector perspective-skewed photos)
      if (!decoded) {
        const ipcMaxDim = 960;
        let ipcW = fullW;
        let ipcH = fullH;
        if (Math.max(fullW, fullH) > ipcMaxDim) {
          const ipcScale = ipcMaxDim / Math.max(fullW, fullH);
          ipcW = Math.max(16, Math.round(fullW * ipcScale));
          ipcH = Math.max(16, Math.round(fullH * ipcScale));
          canvas.width = ipcW;
          canvas.height = ipcH;
          ctx.drawImage(img, 0, 0, ipcW, ipcH);
        }
        const imgData = ctx.getImageData(0, 0, ipcW, ipcH);
        const b64 = encodeRgbaToBase64(imgData.data);
        decoded = await remoteApi
          .decodeQrRgbaFrame(ipcW, ipcH, b64)
          .then((res) => res?.trim() || null)
          .catch(() => null);
      }

      if (decoded) {
        handleDetectedRaw(decoded);
      } else {
        onShowToast(t("kuku.qrPhotoNotFound"));
      }
    } catch {
      onShowToast(t("kuku.qrPhotoNotFound"));
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handleDetectedRaw = (raw: string) => {
    const clean = raw.trim();
    if (!clean || handlingScanRef.current) return;
    if (clean.includes("qrlogin?") || clean.includes("id=")) {
      if (!signedIn) {
        onShowToast(t("kuku.qrSignInPhoneFirst"));
        onClose();
        onRequireSignIn();
        return;
      }
      handlingScanRef.current = true;
      void remoteApi
        .scanQrLoginUri(clean)
        .then((info) => {
          setScannedInfo(info);
        })
        .catch((err) => {
          logDiag(
            "warn",
            "qr.login",
            `scanQrLoginUri failed: ${err instanceof Error ? err.message : String(err)}`
          );
          onShowToast(localizeRemoteError(err, t));
        })
        .finally(() => {
          handlingScanRef.current = false;
        });
      return;
    }
    if (onDirectConnectQr) {
      if (clean.startsWith("kukuremote://")) {
        try {
          const parsed = new URL(clean);
          const addr = parsed.searchParams.get("addr") || parsed.searchParams.get("peer") || "";
          const pin = parsed.searchParams.get("pin") || undefined;
          if (addr.trim()) {
            onClose();
            onDirectConnectQr(addr.trim(), pin);
            return;
          }
        } catch {
          // ignore malformed URI
        }
      }
      if (/^\d{6,12}$/.test(clean.replace(/\s+/g, "")) || /^[\w.-]+:\d{2,5}$/.test(clean)) {
        onClose();
        onDirectConnectQr(clean);
      }
    }
  };

  useEffect(() => {
    if (!open) {
      setScannedInfo(null);
      setManualUri("");
      setCameraError(null);
      setIdleMins(30);
      handlingScanRef.current = false;
      return;
    }
    if (scannedInfo) {
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let scanTimer: number | null = null;
    let previewWatchdogTimer: number | null = null;
    let detachVideoListeners: (() => void) | null = null;

    const stopActiveStream = () => {
      if (scanTimer !== null) {
        window.clearInterval(scanTimer);
        scanTimer = null;
      }
      if (previewWatchdogTimer !== null) {
        window.clearTimeout(previewWatchdogTimer);
        previewWatchdogTimer = null;
      }
      if (detachVideoListeners) {
        detachVideoListeners();
        detachVideoListeners = null;
      }
      if (stream) {
        stream.getTracks().forEach((tr) => tr.stop());
        if (videoRef.current && videoRef.current.srcObject === stream) {
          videoRef.current.srcObject = null;
        }
        stream = null;
      }
    };

    setCameraError(null);

    void (async () => {
      try {
        void loadJsQr();
        const perm = await remoteApi.ensureMobileCameraPermissionDetail(true);
        logDiag(
          "info",
          "qr.camera",
          `[qr.camera] permission check: granted=${perm.granted} permanentlyDenied=${perm.permanentlyDenied} canAskAgain=${perm.canAskAgain}`
        );
        if (cancelled) return;
        if (!perm.granted) {
          logDiag(
            "warn",
            "qr.camera",
            `[qr.camera] camera permission not granted; skipping getUserMedia (permanentlyDenied=${perm.permanentlyDenied})`
          );
          setCameraError({
            kind: perm.permanentlyDenied ? "permanently_denied" : "permission_denied",
          });
          return;
        }

        if (!navigator.mediaDevices?.getUserMedia) {
          logDiag("warn", "qr.camera", "[qr.camera] navigator.mediaDevices.getUserMedia unavailable");
          setCameraError({ kind: "unsupported" });
          return;
        }

        stream = await acquireQrCameraStream(
          (constraints) => navigator.mediaDevices.getUserMedia(constraints),
          QR_CAMERA_GET_USER_MEDIA_TIMEOUT_MS
        );
        if (cancelled) {
          stopActiveStream();
          return;
        }
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.applyConstraints === "function") {
          try {
            await track.applyConstraints({
              advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
            });
          } catch {
            // ignore unsupported continuous focus constraint
          }
        }
        if (cancelled) {
          stopActiveStream();
          return;
        }

        const isVideoPreviewReady = (v: HTMLVideoElement | null): boolean =>
          Boolean(v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0);

        let previewReady = false;
        const markPreviewReady = () => {
          if (previewReady) return;
          previewReady = true;
          if (previewWatchdogTimer !== null) {
            window.clearTimeout(previewWatchdogTimer);
            previewWatchdogTimer = null;
          }
          if (detachVideoListeners) {
            detachVideoListeners();
            detachVideoListeners = null;
          }
        };

        const videoEl = videoRef.current;
        if (videoEl) {
          videoEl.srcObject = stream;
          const onReadyEvent = () => {
            if (isVideoPreviewReady(videoRef.current)) {
              markPreviewReady();
            }
          };
          videoEl.addEventListener("loadeddata", onReadyEvent);
          videoEl.addEventListener("playing", onReadyEvent);
          videoEl.addEventListener("resize", onReadyEvent);
          detachVideoListeners = () => {
            videoEl.removeEventListener("loadeddata", onReadyEvent);
            videoEl.removeEventListener("playing", onReadyEvent);
            videoEl.removeEventListener("resize", onReadyEvent);
          };
          await videoEl.play().catch((playErr) => {
            logDiag("warn", "qr.camera", `[qr.camera] video.play() rejected: ${String(playErr)}`);
          });
          if (cancelled) {
            stopActiveStream();
            return;
          }
          if (isVideoPreviewReady(videoRef.current)) {
            markPreviewReady();
          } else {
            previewWatchdogTimer = window.setTimeout(() => {
              if (cancelled || previewReady) return;
              const cur = videoRef.current;
              if (isVideoPreviewReady(cur)) {
                markPreviewReady();
                return;
              }
              logDiag(
                "error",
                "qr.camera",
                `[qr.camera] video preview timeout/black frame after ${QR_CAMERA_PREVIEW_WATCHDOG_MS}ms (readyState=${cur?.readyState ?? -1}, size=${cur?.videoWidth ?? 0}x${cur?.videoHeight ?? 0})`
              );
              stopActiveStream();
              setCameraError({ kind: "black_preview" });
            }, QR_CAMERA_PREVIEW_WATCHDOG_MS);
          }
        }

        const nativeDetector = await createQrBarcodeDetector();
        let jsQrFn = await loadJsQr();
        if (cancelled) {
          stopActiveStream();
          return;
        }

        const scanCanvas = document.createElement("canvas");
        const scanCtx = scanCanvas.getContext("2d", { willReadFrequently: true });
        let busy = false;
        let nativeFailStreak = 0;
        let nativeDetectorBroken = nativeDetector === null;

        scanTimer = window.setInterval(() => {
          if (busy || cancelled || handlingScanRef.current) return;
          const v = videoRef.current;
          if (!v || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) return;
          markPreviewReady();
          busy = true;
          void (async () => {
            try {
              // 1. Optional Fast Native Pass (falls through to jsQR whenever empty or broken)
              if (nativeDetector && !nativeDetectorBroken) {
                try {
                  const codes = await nativeDetector.detect(v);
                  nativeFailStreak = 0;
                  const rawHit = codes.find((c) => Boolean(c.rawValue?.trim()))?.rawValue?.trim();
                  if (rawHit) {
                    if (!cancelled) {
                      handleDetectedRaw(rawHit);
                    }
                    return;
                  }
                } catch {
                  nativeFailStreak += 1;
                  if (nativeFailStreak >= 2) {
                    nativeDetectorBroken = true;
                  }
                }
              }

              if (cancelled || !scanCtx) return;

              // 2. Mandatory Offline jsQR Dual-Pass Decoder (100% GMS-independent)
              const jsQR = jsQrFn ?? (await loadJsQr());
              if (!jsQR || cancelled) return;
              jsQrFn = jsQR;

              const vw = v.videoWidth;
              const vh = v.videoHeight;

              // Pass 1: Native 1:1 High-Res Center ROI Crop (72% square, capped at 640px)
              const cropSide = Math.max(32, Math.min(vw, vh, Math.floor(Math.min(vw, vh) * 0.72)));
              const sx = Math.max(0, Math.floor((vw - cropSide) / 2));
              const sy = Math.max(0, Math.floor((vh - cropSide) / 2));
              const outSide = Math.min(640, cropSide);
              scanCanvas.width = outSide;
              scanCanvas.height = outSide;
              scanCtx.drawImage(v, sx, sy, cropSide, cropSide, 0, 0, outSide, outSide);
              const roiDecoded = decodeCanvasWithJsQr(jsQR, scanCtx, outSide, outSide);
              if (roiDecoded) {
                if (!cancelled) {
                  handleDetectedRaw(roiDecoded);
                }
                return;
              }

              // Pass 2: Full-Frame Overview (maxDim = 640) for off-center / close-up QR codes
              const fullScale = Math.min(1, 640 / Math.max(vw, vh));
              const fw = Math.max(32, Math.round(vw * fullScale));
              const fh = Math.max(32, Math.round(vh * fullScale));
              scanCanvas.width = fw;
              scanCanvas.height = fh;
              scanCtx.drawImage(v, 0, 0, fw, fh);
              const fullDecoded = decodeCanvasWithJsQr(jsQR, scanCtx, fw, fh);
              if (fullDecoded && !cancelled) {
                handleDetectedRaw(fullDecoded);
              }
            } finally {
              busy = false;
            }
          })();
        }, 220);
      } catch (e) {
        stopActiveStream();
        if (!cancelled) {
          if (isCameraPermissionDeniedError(e)) {
            logDiag("warn", "qr.camera", `[qr.camera] getUserMedia permission denied: ${String(e)}`);
            const silentPerm = await remoteApi
              .ensureMobileCameraPermissionDetail(false)
              .catch(() => ({ granted: false, permanentlyDenied: false, canAskAgain: true }));
            if (!cancelled) {
              setCameraError({
                kind: silentPerm.permanentlyDenied ? "permanently_denied" : "permission_denied",
                detail: String(e),
              });
            }
          } else if (e instanceof CameraTimeoutError) {
            logDiag(
              "error",
              "qr.camera",
              `[qr.camera] getUserMedia timeout after ${QR_CAMERA_GET_USER_MEDIA_TIMEOUT_MS}ms`
            );
            setCameraError({ kind: "timeout", detail: e.message });
          } else {
            logDiag("error", "qr.camera", `[qr.camera] getUserMedia failed: ${String(e)}`);
            setCameraError({ kind: "generic", detail: String(e) });
          }
        }
      }
    })();

    return () => {
      cancelled = true;
      stopActiveStream();
    };
  }, [open, signedIn, scannedInfo, retryNonce]);

  useEffect(() => {
    if (!open || scannedInfo || !cameraError || cameraError.kind === "unsupported") {
      return;
    }
    let active = true;
    let checking = false;

    const recheckOnResume = () => {
      if (!active || checking) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      checking = true;
      void remoteApi
        .ensureMobileCameraPermissionDetail(false)
        .then((perm) => {
          if (!active) return;
          if (perm.granted) {
            logDiag(
              "info",
              "qr.camera",
              "[qr.camera] camera permission granted after returning to foreground; restarting preview"
            );
            setCameraError(null);
            setRetryNonce((n) => n + 1);
          }
        })
        .catch(() => {})
        .finally(() => {
          checking = false;
        });
    };

    document.addEventListener("visibilitychange", recheckOnResume);
    window.addEventListener("focus", recheckOnResume);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", recheckOnResume);
      window.removeEventListener("focus", recheckOnResume);
    };
  }, [open, scannedInfo, cameraError]);

  if (!open) return null;

  const submitConfirm = (mode: "trusted" | "temporary") => {
    if (!scannedInfo || submitting) return;
    setSubmitting(true);
    void remoteApi
      .confirmQrLoginUri(scannedInfo.qr_uri, mode, idleMins)
      .then(() => {
        onShowToast(
          mode === "temporary"
            ? t("kuku.qrConfirmedTempToast", { mins: idleMins })
            : t("kuku.qrConfirmedTrustedToast")
        );
        onConfirmed();
        onClose();
      })
      .catch((err) => {
        logDiag(
          "warn",
          "qr.login",
          `confirmQrLoginUri(${mode}) failed: ${err instanceof Error ? err.message : String(err)}`
        );
        onShowToast(localizeRemoteError(err, t));
      })
      .finally(() => setSubmitting(false));
  };

  const openSettings = () => {
    void remoteApi.openMobileAppSettings().then((opened) => {
      logDiag(
        "info",
        "qr.camera",
        `[qr.camera] openMobileAppSettings opened=${opened}`
      );
      if (!opened) {
        onShowToast(t("kuku.qrCameraOpenSettingsFailed"));
      }
    });
  };
  const retryCamera = () => {
    setCameraError(null);
    setRetryNonce(n => n + 1);
  };
  const directToSettings = isAndroid && cameraError?.kind === "permanently_denied";
  const pasteHint = t(onDirectConnectQr ? "desk.scanAlternative" : "desk.scanPaste");

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent className="ku-mobile-scan" showCloseButton={false} aria-describedby={undefined}>
        <header className="flex min-w-0 items-center justify-between gap-2">
          <DialogTitle>{scannedInfo ? t("kuku.qrConfirmTitle") : t("kuku.qrScanModalTitle")}</DialogTitle>
          <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0"
            aria-label={t("desk.close")} onClick={onClose}><X /></Button>
        </header>
        {scannedInfo ? (
          <div className="grid min-h-0 min-w-0 gap-4 overflow-y-auto p-1">
            <div className="flex items-center gap-3 rounded-lg bg-muted/70 p-3">
              <Monitor className="size-5 shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold [overflow-wrap:anywhere]">{scannedInfo.desktop_name}</p>
                <p className="text-xs leading-5 text-muted-foreground">
                  {t("kuku.qrTargetPlatform", { os: scannedInfo.os_platform.toUpperCase() })}
                </p>
              </div>
            </div>
            <Alert className="border-amber-500/40 bg-amber-500/10">
              <ShieldAlert /><AlertDescription className="text-foreground">{t("kuku.qrStrangerEnvNotice")}</AlertDescription>
            </Alert>
            <div className="grid min-w-0 gap-2">
              <p className="text-sm font-medium">{t("kuku.qrTempTimeoutLabel")}</p>
              <RadioGroup aria-label={t("kuku.qrTempTimeoutLabel")} value={String(idleMins)}
                onValueChange={v => setIdleMins(Number(v))} className="grid-cols-2 gap-2">
                {[15, 30, 60, 120].map(m => (
                  <label key={m} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm has-[[data-state=checked]]:border-foreground has-[[data-state=checked]]:bg-muted">
                    <RadioGroupItem value={String(m)} />{t("kuku.qrTempMinsOption", { mins: m })}
                  </label>
                ))}
              </RadioGroup>
            </div>
            <div className="grid min-w-0 gap-2">
              <Button type="button" disabled={submitting} onClick={() => submitConfirm("temporary")}>
                {t("kuku.qrConfirmTempBtn", { mins: idleMins })}
              </Button>
              <Button type="button" variant="outline" disabled={submitting} onClick={() => submitConfirm("trusted")}>
                {t("kuku.qrConfirmTrustedBtn")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid min-h-0 min-w-0 gap-3 overflow-y-auto p-1">
            <div className="ku-scan-viewfinder" data-error={Boolean(cameraError)}>
              <video ref={videoRef} muted playsInline autoPlay
                className="size-full object-cover" />
              {!cameraError && <span className="ku-scan-guide" aria-hidden="true" />}
              {cameraError && (
                <div className="relative grid justify-items-center gap-3 p-5 text-center">
                  <CameraOff className="size-6 text-muted-foreground" />
                  <p role="status" className="text-sm leading-6">
                    {cameraError.kind === "permanently_denied"
                      ? t("kuku.qrCameraPermanentlyDeniedHint")
                      : cameraError.kind === "permission_denied"
                        ? t("kuku.qrCameraPermissionDeniedHint")
                        : cameraError.kind === "timeout" || cameraError.kind === "black_preview"
                          ? t("kuku.qrCameraTimeoutHint")
                          : cameraError.kind === "unsupported"
                            ? t("kuku.qrCameraUnsupported")
                            : t("kuku.qrCameraFallbackHint")}
                  </p>
                  {cameraError.kind !== "unsupported" && (
                    <div className="grid w-full gap-2">
                      {directToSettings ? (
                        <>
                          <Button type="button" onClick={openSettings}>{t("kuku.qrCameraOpenSettingsBtn")}</Button>
                          <Button type="button" variant="outline" onClick={retryCamera}>{t("kuku.qrCameraRetryBtn")}</Button>
                        </>
                      ) : (
                        <>
                          <Button type="button" onClick={retryCamera}>
                            {t(cameraError.kind === "permission_denied" ? "kuku.qrCameraRequestPermBtn" : "kuku.qrCameraRetryBtn")}
                          </Button>
                          {isAndroid && (
                            <Button type="button" variant="outline" onClick={openSettings}>{t("kuku.qrCameraOpenSettingsBtn")}</Button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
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
                const f = e.target.files?.[0] ?? null;
                e.currentTarget.value = "";
                void handlePickQrPhoto(f);
              }}
            />
            <Button type="button" variant="outline" onClick={() => photoInputRef.current?.click()}>
              <ImagePlus />{t("kuku.qrPickPhotoBtn")}
            </Button>
            <div className="flex min-w-0 items-center gap-2">
              <Input className="h-11 min-w-0 flex-1" value={manualUri}
                onChange={e => setManualUri(e.target.value)} aria-label={pasteHint} placeholder={pasteHint}
                title={t("kuku.qrPastePlaceholder")} />
              <Button type="button" disabled={!manualUri.trim()} onClick={() => handleDetectedRaw(manualUri)}>
                {t("kuku.qrParseBtn")}
              </Button>
            </div>
            {!signedIn && (
              <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
                <span className="min-w-0 flex-1 text-sm leading-5 text-muted-foreground">{t("kuku.qrSignInPhoneFirst")}</span>
                <Button type="button" variant="outline" onClick={() => {
                  onClose();
                  onRequireSignIn();
                }}>{t("app.modeLogin")}</Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface IncomingApprovalModalProps {
  pending: PendingControlApprovalView | null;
  t: (key: string, params?: Record<string, string | number>) => string;
  onResolve: (requestId: string, approved: boolean) => void;
}

export function IncomingApprovalModal({ pending, t, onResolve }: IncomingApprovalModalProps) {
  const [secLeft, setSecLeft] = useState(30);

  useEffect(() => {
    if (!pending) return;
    const update = () => {
      setSecLeft(Math.max(0, Math.ceil((pending.expires_at_ms - Date.now()) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [pending?.request_id, pending?.expires_at_ms]);

  if (!pending || secLeft <= 0) return null;

  return (
    <DecisionDialog icon={ShieldAlert} warning explicitChoice
      title={t("kuku.incomingApprovalTitle")}
      description={t("kuku.incomingApprovalDesc", {
        name: pending.client_name,
        os: pending.client_platform,
        addr: pending.peer_addr,
      })}
      onCancel={() => onResolve(pending.request_id, false)}
      actions={<>
        <Button type="button" variant="outline" data-initial-focus=""
          onClick={() => onResolve(pending.request_id, false)}>{t("kuku.incomingRejectBtn")}</Button>
        <Button type="button" onClick={() => onResolve(pending.request_id, true)}>
          {t("kuku.incomingAcceptBtn", { sec: secLeft })}
        </Button>
      </>}
    >
      {pending.is_self_hosted && (
        <p className="rounded-md border p-3 text-sm font-medium">{t("kuku.selfHostedMandatoryTag")}</p>
      )}
    </DecisionDialog>
  );
}

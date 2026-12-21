import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertTriangle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { remoteApi } from "../api/remote";
import type { CloudAuthCaptchaView } from "../types/remote";
import { formatAllowedDomainsLabel, isAllowedRegistrationEmail } from "../utils/emailPolicy";
import { localizeRemoteError } from "../utils/errorLocalizer";

interface EmailOtpCaptchaFieldProps {
  purpose: "login" | "register";
  email: string;
  emailCode: string;
  onEmailCodeChange: (value: string) => void;
  requireCaptcha: boolean;
  requireTurnstile: boolean;
  turnstileToken: string;
  allowedDomains?: string[];
  smtpConfigured?: boolean;
  disabled?: boolean;
  language: string;
  t: (key: string, params?: Record<string, string | number>) => string;
  onShowToast: (msg: string) => void;
  onConsumeTurnstile: () => void;
  onSubmitEnter?: () => void;
}

export function EmailOtpCaptchaField({
  purpose,
  email,
  emailCode,
  onEmailCodeChange,
  requireCaptcha,
  requireTurnstile,
  turnstileToken,
  allowedDomains,
  smtpConfigured = true,
  disabled = false,
  language,
  t,
  onShowToast,
  onConsumeTurnstile,
  onSubmitEnter,
}: EmailOtpCaptchaFieldProps) {
  const [captcha, setCaptcha] = useState<CloudAuthCaptchaView | null>(null);
  const [captchaCode, setCaptchaCode] = useState("");
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldownSecs, setCooldownSecs] = useState(0);
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const tRef = useRef(t);
  tRef.current = t;

  const refreshCaptcha = useCallback(async () => {
    if (!requireCaptcha) return;
    setCaptchaLoading(true);
    try {
      const next = await remoteApi.getCloudAuthCaptcha(null);
      setCaptcha(next);
      setCaptchaCode("");
    } catch (err) {
      onShowToastRef.current(localizeRemoteError(err, tRef.current));
    } finally {
      setCaptchaLoading(false);
    }
  }, [requireCaptcha]);

  useEffect(() => {
    setCaptchaCode("");
    if (requireCaptcha) {
      void refreshCaptcha();
    } else {
      setCaptcha(null);
    }
  }, [purpose, requireCaptcha, refreshCaptcha]);

  useEffect(() => {
    if (cooldownSecs <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSecs((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSecs]);

  const handleSendCode = async () => {
    if (sendingCode || cooldownSecs > 0 || disabled) return;
    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      onShowToast(t("app.invalidMemberEmail"));
      return;
    }
    if (purpose === "register" && !isAllowedRegistrationEmail(cleanEmail, allowedDomains)) {
      const domainsLabel = formatAllowedDomainsLabel(allowedDomains);
      onShowToast(
        domainsLabel
          ? t("app.invalidRegisterEmailDomains", { domains: domainsLabel })
          : t("app.invalidMemberEmail")
      );
      return;
    }
    if (requireTurnstile && !turnstileToken.trim()) {
      onShowToast(t("app.turnstileRequired"));
      return;
    }
    if (requireCaptcha) {
      if (!captcha?.captchaId) {
        await refreshCaptcha();
        return;
      }
      if (!captchaCode.trim()) {
        onShowToast(t("app.captchaRequired"));
        return;
      }
    }

    setSendingCode(true);
    try {
      const res = await remoteApi.sendCloudAuthEmailCode({
        purpose,
        email: cleanEmail,
        captchaId: requireCaptcha ? captcha?.captchaId : null,
        captchaCode: requireCaptcha ? captchaCode.trim() : null,
        turnstileToken: requireTurnstile ? turnstileToken.trim() : null,
        locale: language,
      });
      setCooldownSecs(Math.max(1, Math.floor(res.cooldownSecs || 60)));
      onShowToast(t("app.emailCodeSentToast"));
      if (requireTurnstile) {
        onConsumeTurnstile();
      }
      if (requireCaptcha) {
        await refreshCaptcha();
      }
    } catch (err) {
      onShowToast(localizeRemoteError(err, t));
      if (requireTurnstile) {
        onConsumeTurnstile();
      }
      if (requireCaptcha) {
        await refreshCaptcha();
      }
    } finally {
      setSendingCode(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-3">
      {smtpConfigured === false && (
        <Alert className="border-amber-500/40 bg-amber-500/10">
          <AlertTriangle className="text-amber-500" />
          <AlertDescription className="text-xs leading-relaxed">
            {t("app.smtpNotConfiguredNotice")}
          </AlertDescription>
        </Alert>
      )}

      {requireCaptcha && (
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="ku-auth-captchaCode" className="text-[13px]">
            {t("app.captchaLabel")}
          </Label>
          <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
            <Input
              id="ku-auth-captchaCode"
              style={{ flex: 1, minWidth: 0, textTransform: "uppercase", letterSpacing: "0.14em" }}
              maxLength={6}
              disabled={disabled || sendingCode}
              autoComplete="off"
              value={captchaCode}
              onChange={(e) => setCaptchaCode(e.target.value.toUpperCase().slice(0, 6))}
              placeholder={t("app.captchaPlaceholder")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSendCode();
                }
              }}
            />
            <button
              type="button"
              disabled={disabled || captchaLoading}
              title={t("app.captchaRefreshTitle")}
              onClick={() => void refreshCaptcha()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                width: 124,
                minHeight: 36,
                padding: 2,
                overflow: "hidden",
                borderRadius: "var(--radius, 8px)",
                border: "1px solid var(--border)",
                background: "var(--muted)",
                cursor: disabled || captchaLoading ? "not-allowed" : "pointer",
              }}
            >
              {captcha?.svgDataUri ? (
                <img
                  src={captcha.svgDataUri}
                  alt={t("app.captchaAlt")}
                  style={{ width: "100%", height: 32, objectFit: "contain", display: "block" }}
                />
              ) : (
                <span style={{ fontSize: 11.5, color: "var(--muted-foreground)" }}>
                  {captchaLoading ? t("app.captchaLoading") : t("app.captchaRefresh")}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="ku-auth-emailCodeInput" className="text-[13px]">
          {t("app.emailCodeLabel")}
        </Label>
        <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
          <Input
            id="ku-auth-emailCodeInput"
            style={{ flex: 1, minWidth: 0, letterSpacing: "0.16em" }}
            inputMode="numeric"
            maxLength={6}
            required
            disabled={disabled}
            autoComplete="one-time-code"
            value={emailCode}
            onChange={(e) => onEmailCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder={t("app.emailCodePlaceholder")}
            onKeyDown={(e) => {
              if (e.key === "Enter" && onSubmitEnter) {
                e.preventDefault();
                onSubmitEnter();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            style={{ whiteSpace: "nowrap", flexShrink: 0, height: "auto", minWidth: 108 }}
            disabled={disabled || sendingCode || cooldownSecs > 0}
            onClick={() => void handleSendCode()}
          >
            {cooldownSecs > 0
              ? t("app.resendCodeCountdown", { secs: cooldownSecs })
              : t("app.sendEmailCodeBtn")}
          </Button>
        </div>
      </div>
    </div>
  );
}

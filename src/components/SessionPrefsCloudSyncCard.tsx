import { useState } from "react";
import { Cloud, Lock, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { SessionPrefsSyncAuthMode } from "../utils/sessionPrefsCloudSync";

export interface SessionPrefsCloudSyncCardProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  totpEnabled: boolean;
  enabled: boolean;
  authMode: SessionPrefsSyncAuthMode;
  needsUnlock: boolean;
  hasCloudEnvelope: boolean;
  hasLocalPassphrase: boolean;
  onEnableWithTotp: (opts: { code?: string; recoveryCode?: string }) => Promise<boolean>;
  onUpdateWithPassphrase: (opts: {
    enabled: boolean;
    passphrase?: string | null;
    wipeCloudCopy?: boolean;
    rekey?: boolean;
  }) => Promise<boolean>;
  onUnlockWithPassphrase: (passphrase: string) => Promise<boolean>;
  onDisable: (opts?: { wipeCloudCopy?: boolean }) => Promise<void>;
}

export function SessionPrefsCloudSyncCard(props: SessionPrefsCloudSyncCardProps) {
  const {
    t,
    totpEnabled,
    enabled,
    authMode,
    needsUnlock,
    hasCloudEnvelope,
    hasLocalPassphrase,
    onEnableWithTotp,
    onUpdateWithPassphrase,
    onUnlockWithPassphrase,
    onDisable,
  } = props;

  const [showEnableForm, setShowEnableForm] = useState(false);
  const [showChangePassForm, setShowChangePassForm] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [passInput, setPassInput] = useState("");
  const [passConfirm, setPassConfirm] = useState("");
  const [unlockPass, setUnlockPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const resetForms = () => {
    setShowEnableForm(false);
    setShowChangePassForm(false);
    setTotpCode("");
    setPassInput("");
    setPassConfirm("");
    setUnlockPass("");
    setErrorText(null);
  };

  const handleToggle = async (checked: boolean) => {
    setErrorText(null);
    if (!checked) {
      setBusy(true);
      try {
        await onDisable({ wipeCloudCopy: false });
        resetForms();
      } finally {
        setBusy(false);
      }
      return;
    }
    if (totpEnabled) {
      setShowEnableForm(true);
      return;
    }
    if (hasLocalPassphrase && !needsUnlock) {
      setBusy(true);
      try {
        const ok = await onUpdateWithPassphrase({ enabled: true });
        if (ok) resetForms();
      } finally {
        setBusy(false);
      }
      return;
    }
    setShowEnableForm(true);
  };

  const submitTotpEnable = async () => {
    const clean = totpCode.trim();
    if (!clean) {
      setErrorText(t("prefsSync.errTotpRequired"));
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const ok = await onEnableWithTotp(
        useRecovery ? { recoveryCode: clean } : { code: clean }
      );
      if (ok) {
        resetForms();
      } else {
        setErrorText(t("prefsSync.errTotpInvalid"));
      }
    } finally {
      setBusy(false);
    }
  };

  const submitPassphraseEnable = async (requireConfirm: boolean) => {
    const clean = passInput.trim();
    if ([...clean].length < 6) {
      setErrorText(t("prefsSync.errPassShort"));
      return;
    }
    if (requireConfirm && clean !== passConfirm.trim()) {
      setErrorText(t("prefsSync.errPassMismatch"));
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const ok = await onUpdateWithPassphrase({
        enabled: true,
        passphrase: clean,
        rekey: showChangePassForm,
      });
      if (ok) {
        resetForms();
      }
    } finally {
      setBusy(false);
    }
  };

  const submitUnlock = async () => {
    const clean = unlockPass.trim();
    if (!clean) {
      setErrorText(t("prefsSync.errPassShort"));
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const ok = await onUnlockWithPassphrase(clean);
      if (ok) {
        resetForms();
      } else {
        setErrorText(t("prefsSync.errDecryptFailed"));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleWipe = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      await onDisable({ wipeCloudCopy: true });
      resetForms();
    } finally {
      setBusy(false);
    }
  };

  const needConfirm = !hasCloudEnvelope || showChangePassForm;

  return (
    <div
      style={{
        marginTop: 12,
        padding: 12,
        borderRadius: 10,
        border: "1px solid var(--border-subtle)",
        background: "var(--bg-muted, rgba(128,128,128,0.06))",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
          <Cloud size={15} />
          <span style={{ fontSize: 13, fontWeight: 600 }}>{t("prefsSync.title")}</span>
          <Badge variant={totpEnabled ? "default" : "secondary"}>
            {totpEnabled ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <ShieldCheck size={12} />
                {t("prefsSync.badgeTotp")}
              </span>
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Lock size={12} />
                {t("prefsSync.badgePassphrase")}
              </span>
            )}
          </Badge>
        </div>
        <Switch
          checked={enabled}
          disabled={busy}
          onCheckedChange={(checked) => {
            void handleToggle(checked);
          }}
        />
      </div>

      <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
        {t("prefsSync.desc")}
      </div>

      {totpEnabled ? (
        <div style={{ fontSize: 11.5, color: "var(--text-secondary)", lineHeight: 1.45 }}>
          {t("prefsSync.totpHint")}
        </div>
      ) : (
        <div style={{ fontSize: 11.5, color: "var(--text-secondary)", lineHeight: 1.45 }}>
          {t("prefsSync.passphraseHint")}
        </div>
      )}

      {needsUnlock && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 500 }}>{t("prefsSync.unlockPrompt")}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Input
              type="password"
              value={unlockPass}
              onChange={(e) => setUnlockPass(e.target.value)}
              placeholder={t("prefsSync.passphrasePlaceholder")}
              disabled={busy}
              style={{ flex: 1, minWidth: 160 }}
            />
            <Button size="sm" disabled={busy} onClick={() => void submitUnlock()}>
              {t("prefsSync.unlockBtn")}
            </Button>
          </div>
        </div>
      )}

      {!needsUnlock && enabled && !showEnableForm && !showChangePassForm && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12, color: "var(--accent, #16a34a)", fontWeight: 500 }}>
            {authMode === "totp"
              ? t("prefsSync.activeTotp")
              : t("prefsSync.activePassphrase")}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {totpEnabled && authMode === "passphrase" && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setErrorText(null);
                  setShowEnableForm(true);
                }}
              >
                {t("prefsSync.switchToTotpBtn")}
              </Button>
            )}
            {!totpEnabled && authMode === "passphrase" && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setErrorText(null);
                  setShowChangePassForm(true);
                }}
              >
                {t("prefsSync.changePassBtn")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              className="text-destructive hover:text-destructive"
              onClick={() => void handleWipe()}
            >
              {t("prefsSync.wipeCloudBtn")}
            </Button>
          </div>
        </div>
      )}

      {(showEnableForm || showChangePassForm) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {totpEnabled && !showChangePassForm ? (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 500 }}>
                  {useRecovery ? t("prefsSync.recoveryLabel") : t("prefsSync.totpLabel")}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setTotpCode("");
                    setErrorText(null);
                  }}
                  style={{
                    fontSize: 11.5,
                    color: "var(--accent, #2563eb)",
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  {useRecovery ? t("prefsSync.useTotpCode") : t("prefsSync.useRecoveryCode")}
                </button>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Input
                  type="text"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder={useRecovery ? "XXXX-XXXX" : "000000"}
                  disabled={busy}
                  style={{ flex: 1, minWidth: 140 }}
                />
                <Button size="sm" disabled={busy} onClick={() => void submitTotpEnable()}>
                  {t("prefsSync.verifyAndEnableBtn")}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={resetForms}>
                  {t("common.cancel")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Input
                  type="password"
                  value={passInput}
                  onChange={(e) => setPassInput(e.target.value)}
                  placeholder={t("prefsSync.passphrasePlaceholder")}
                  disabled={busy}
                  style={{ flex: 1, minWidth: 150 }}
                />
                {needConfirm && (
                  <Input
                    type="password"
                    value={passConfirm}
                    onChange={(e) => setPassConfirm(e.target.value)}
                    placeholder={t("prefsSync.passphraseConfirmPlaceholder")}
                    disabled={busy}
                    style={{ flex: 1, minWidth: 150 }}
                  />
                )}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void submitPassphraseEnable(needConfirm)}
                >
                  {showChangePassForm
                    ? t("prefsSync.savePassBtn")
                    : t("prefsSync.verifyAndEnablePassBtn")}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={resetForms}>
                  {t("common.cancel")}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {errorText && (
        <div style={{ fontSize: 11.5, color: "#dc2626" }}>{errorText}</div>
      )}
    </div>
  );
}

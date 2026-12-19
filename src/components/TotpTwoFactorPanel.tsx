import React, { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import { buildQrSvgPath, encodeQrMatrix } from '../utils/qrCodeSvg';

export interface TotpStatusData {
  totp_enabled: boolean;
  pending_setup: boolean;
  recovery_codes_remaining: number;
  piv_key_count: number;
  require_totp_even_with_piv: boolean;
}

export interface TotpSetupData {
  secret_base32: string;
  otpauth_uri: string;
  algorithm?: string;
  digits?: number;
  period?: number;
}

export interface TotpTwoFactorPanelProps {
  status: TotpStatusData | null;
  loading?: boolean;
  locale?: 'zh' | 'en';
  onRefresh: () => Promise<void>;
  onSetup: (password?: string) => Promise<TotpSetupData>;
  onConfirm: (code: string) => Promise<{ totp_enabled: boolean; recovery_codes: string[] }>;
  onDisable: (payload: { password?: string; code?: string; recovery_code?: string }) => Promise<void>;
  onRegenerateRecovery: (code: string) => Promise<{ recovery_codes: string[]; recovery_codes_remaining: number }>;
  onUpdatePolicy: (requireEvenWithPiv: boolean) => Promise<void>;
}

/**
 * Reusable offline-QR Authenticator TOTP 2FA management card (`docs/30` / Issue #39).
 * Uses zero-dependency `qrCodeSvg.ts` so secrets never leave the device as image URLs.
 */
export const TotpTwoFactorPanel: React.FC<TotpTwoFactorPanelProps> = ({
  status,
  loading = false,
  locale = 'zh',
  onRefresh,
  onSetup,
  onConfirm,
  onDisable,
  onRegenerateRecovery,
  onUpdatePolicy,
}) => {
  const { t } = useI18n();
  void locale;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupData, setSetupData] = useState<TotpSetupData | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableUseRecovery, setDisableUseRecovery] = useState(false);
  const [regenCode, setRegenCode] = useState('');

  const qrSvg = useMemo(() => {
    if (!setupData?.otpauth_uri) return null;
    try {
      const matrix = encodeQrMatrix(setupData.otpauth_uri);
      const { viewBoxSize, pathData } = buildQrSvgPath(matrix);
      return { size: viewBoxSize, path: pathData };
    } catch {
      return null;
    }
  }, [setupData?.otpauth_uri]);

  const handleStartSetup = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const data = await onSetup(setupPassword.trim() || undefined);
      setSetupData(data);
      setSetupPassword('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await onConfirm(confirmCode.trim());
      setRecoveryCodes(res.recovery_codes);
      setSetupData(null);
      setConfirmCode('');
      setMsg(t('totp2fa.enabledMsg'));
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const payload = disableUseRecovery
        ? { password: disablePassword.trim() || undefined, recovery_code: disableCode.trim() }
        : { password: disablePassword.trim() || undefined, code: disableCode.trim() };
      await onDisable(payload);
      setDisablePassword('');
      setDisableCode('');
      setRecoveryCodes(null);
      setMsg(t('totp2fa.disabledMsg'));
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerate = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await onRegenerateRecovery(regenCode.trim());
      setRecoveryCodes(res.recovery_codes);
      setRegenCode('');
      setMsg(t('totp2fa.regeneratedMsg'));
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePivPolicy = async (checked: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      await onUpdatePolicy(checked);
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyRecoveryCodes = async () => {
    if (!recoveryCodes?.length) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setMsg(t('totp2fa.copiedMsg'));
    } catch {
      setErr(t('totp2fa.copyFailErr'));
    }
  };

  return (
    <section
      style={{
        border: '1px solid rgba(148,163,184,0.28)',
        borderRadius: 12,
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <h4 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
            {t('totp2fa.title')}
          </h4>
          <p style={{ margin: '4px 0 0', fontSize: 12, opacity: 0.72 }}>
            {t('totp2fa.subtitle')}
          </p>
        </div>
        <span
          style={{
            padding: '2px 10px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            background: status?.totp_enabled ? 'rgba(16,185,129,0.16)' : 'rgba(148,163,184,0.18)',
            color: status?.totp_enabled ? '#10b981' : 'inherit',
          }}
        >
          {loading ? t('totp2fa.loading') : status?.totp_enabled ? t('totp2fa.enabled') : t('totp2fa.disabled')}
        </span>
      </div>

      {err && (
        <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(239,68,68,0.12)', color: '#ef4444', fontSize: 12 }}>
          {err}
        </div>
      )}
      {msg && (
        <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(16,185,129,0.12)', color: '#10b981', fontSize: 12 }}>
          {msg}
        </div>
      )}

      {recoveryCodes && recoveryCodes.length > 0 && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            border: '1px solid rgba(245,158,11,0.45)',
            background: 'rgba(245,158,11,0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#d97706' }}>
            {t('totp2fa.recoveryWarning')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, fontFamily: 'monospace', fontSize: 13 }}>
            {recoveryCodes.map((c) => (
              <code key={c} style={{ padding: '4px 8px', borderRadius: 6, background: 'rgba(0,0,0,0.06)' }}>
                {c}
              </code>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={copyRecoveryCodes}>
              {t('totp2fa.copyAllBtn')}
            </button>
            <button type="button" onClick={() => setRecoveryCodes(null)}>
              {t('totp2fa.savedBtn')}
            </button>
          </div>
        </div>
      )}

      {!status?.totp_enabled && !setupData && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="password"
            value={setupPassword}
            onChange={(e) => setSetupPassword(e.target.value)}
            placeholder={t('totp2fa.currentPasswordReauth')}
            style={{ minWidth: 200 }}
          />
          <button type="button" disabled={busy} onClick={handleStartSetup}>
            {t('totp2fa.startSetupBtn')}
          </button>
        </div>
      )}

      {setupData && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {qrSvg && (
            <svg
              width={168}
              height={168}
              viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
              style={{ background: '#fff', borderRadius: 8, padding: 4, flexShrink: 0 }}
              role="img"
              aria-label={t('totp2fa.qrAriaLabel')}
            >
              <path d={qrSvg.path} fill="#000" />
            </svg>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 220 }}>
            <div style={{ fontSize: 12, opacity: 0.78 }}>
              {t('totp2fa.step1')}
            </div>
            <code style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', padding: '6px 8px', borderRadius: 6, background: 'rgba(148,163,184,0.14)' }}>
              {setupData.secret_base32}
            </code>
            <div style={{ fontSize: 12, opacity: 0.78 }}>
              {t('totp2fa.step2')}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                style={{ width: 120, fontFamily: 'monospace', letterSpacing: 2 }}
              />
              <button type="button" disabled={busy || confirmCode.length !== 6} onClick={handleConfirm}>
                {t('totp2fa.verifyEnableBtn')}
              </button>
              <button type="button" disabled={busy} onClick={() => setSetupData(null)}>
                {t('totp2fa.cancelBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {status?.totp_enabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12, display: 'flex', gap: 16, flexWrap: 'wrap', opacity: 0.85 }}>
            <span>
              {t('totp2fa.recoveryRemaining', { count: status.recovery_codes_remaining })}
            </span>
            <span>
              {t('totp2fa.pivBoundCount', { count: status.piv_key_count })}
            </span>
          </div>

          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={status.require_totp_even_with_piv}
              disabled={busy}
              onChange={(e) => handleTogglePivPolicy(e.target.checked)}
            />
            {t('totp2fa.requireWithPiv')}
          </label>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={regenCode}
              onChange={(e) => setRegenCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder={t('totp2fa.codePlaceholder')}
              style={{ width: 120, fontFamily: 'monospace' }}
            />
            <button type="button" disabled={busy || regenCode.length !== 6} onClick={handleRegenerate}>
              {t('totp2fa.regenBtn')}
            </button>
          </div>

          <div style={{ borderTop: '1px solid rgba(148,163,184,0.2)', paddingTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="password"
              value={disablePassword}
              onChange={(e) => setDisablePassword(e.target.value)}
              placeholder={t('totp2fa.currentPassword')}
              style={{ width: 160 }}
            />
            <input
              type="text"
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
              placeholder={disableUseRecovery ? 'XXXX-XXXX' : t('totp2fa.codePlaceholder')}
              style={{ width: 130, fontFamily: 'monospace' }}
            />
            <button type="button" onClick={() => setDisableUseRecovery((v) => !v)}>
              {disableUseRecovery ? t('totp2fa.useTotp') : t('totp2fa.useRecovery')}
            </button>
            <button
              type="button"
              disabled={busy || !disableCode.trim()}
              onClick={handleDisable}
              style={{ color: '#ef4444' }}
            >
              {t('totp2fa.disableBtn')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
};

export interface MfaLoginChallengeDialogProps {
  open: boolean;
  emailHint?: string;
  locale?: 'zh' | 'en';
  busy?: boolean;
  error?: string | null;
  onSubmit: (payload: { code?: string; recovery_code?: string }) => Promise<void> | void;
  onCancel: () => void;
}

/**
 * Reusable 6-digit TOTP / recovery-code login challenge modal (`docs/30` §4.2).
 */
export const MfaLoginChallengeDialog: React.FC<MfaLoginChallengeDialogProps> = ({
  open,
  emailHint,
  locale = 'zh',
  busy = false,
  error = null,
  onSubmit,
  onCancel,
}) => {
  const { t } = useI18n();
  void locale;
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState('');

  useEffect(() => {
    if (open) {
      setUseRecovery(false);
      setValue('');
    }
  }, [open]);

  if (!open) return null;

  const submit = () => {
    const clean = value.trim();
    if (!clean) return;
    if (useRecovery) {
      void onSubmit({ recovery_code: clean });
    } else {
      void onSubmit({ code: clean });
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(15,23,42,0.58)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 380,
          borderRadius: 14,
          background: 'var(--bg-elevated, #111827)',
          color: 'var(--text-primary, #f8fafc)',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          border: '1px solid rgba(148,163,184,0.28)',
        }}
      >
        <h3 style={{ margin: 0, fontSize: 16 }}>
          {t('totp2fa.challengeTitle')}
        </h3>
        <p style={{ margin: 0, fontSize: 12, opacity: 0.78 }}>
          {t(useRecovery ? 'totp2fa.challengeDescRecovery' : 'totp2fa.challengeDescCode', { email: emailHint || t('totp2fa.currentAccountFallback') })}
        </p>
        {error && (
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(239,68,68,0.16)', color: '#fca5a5', fontSize: 12 }}>
            {error}
          </div>
        )}
        <input
          type="text"
          value={value}
          onChange={(e) =>
            setValue(
              useRecovery
                ? e.target.value.toUpperCase().slice(0, 12)
                : e.target.value.replace(/\D/g, '').slice(0, 6),
            )
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
          placeholder={useRecovery ? 'XXXX-XXXX' : '000000'}
          autoFocus
          style={{ fontFamily: 'monospace', fontSize: 18, letterSpacing: 3, textAlign: 'center', padding: '10px 12px' }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => {
              setUseRecovery((v) => !v);
              setValue('');
            }}
            style={{ fontSize: 12 }}
          >
            {useRecovery ? t('totp2fa.switchToCode') : t('totp2fa.switchToRecovery')}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" disabled={busy} onClick={onCancel}>
              {t('totp2fa.cancelBtn')}
            </button>
            <button type="button" disabled={busy || !value.trim()} onClick={submit}>
              {busy ? t('totp2fa.verifying') : t('totp2fa.verifyLoginBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

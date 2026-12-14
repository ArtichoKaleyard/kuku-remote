import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { remoteApi } from "../api/remote";
import { useI18n } from "../i18n";
import type {
  PortMappingMode,
  PortMappingProbeResult,
  PortMappingRule,
  PortMappingRuleRuntimeView,
} from "../types/remote";

export interface PortMappingRuleEditorModalProps {
  open: boolean;
  deviceId: string;
  deviceName: string;
  isConnected: boolean;
  initialRule?: PortMappingRule | null;
  isDuplicate?: boolean;
  prefill?: { targetPort?: number; name?: string } | null;
  existingRules: PortMappingRuleRuntimeView[];
  onClose: () => void;
  onSaved: (view: PortMappingRuleRuntimeView) => void;
  onShowToast: (msg: string) => void;
}

interface PresetSpec {
  tag: string;
  label: string;
  mode: PortMappingMode;
  defaultName: string;
  targetHost: string;
  targetPort: number;
  defaultLocalPort: number;
}

const PORT_MAPPING_PRESETS: PresetSpec[] = [
  {
    tag: "mysql",
    label: "MySQL (3306)",
    mode: "tcp",
    defaultName: "MySQL",
    targetHost: "127.0.0.1",
    targetPort: 3306,
    defaultLocalPort: 3306,
  },
  {
    tag: "postgres",
    label: "PostgreSQL (5432)",
    mode: "tcp",
    defaultName: "PostgreSQL",
    targetHost: "127.0.0.1",
    targetPort: 5432,
    defaultLocalPort: 5432,
  },
  {
    tag: "redis",
    label: "Redis (6379)",
    mode: "tcp",
    defaultName: "Redis",
    targetHost: "127.0.0.1",
    targetPort: 6379,
    defaultLocalPort: 6379,
  },
  {
    tag: "web",
    label: "Web (8080)",
    mode: "tcp",
    defaultName: "Web",
    targetHost: "127.0.0.1",
    targetPort: 8080,
    defaultLocalPort: 8080,
  },
  {
    tag: "ssh",
    label: "SSH (22)",
    mode: "tcp",
    defaultName: "SSH",
    targetHost: "127.0.0.1",
    targetPort: 22,
    defaultLocalPort: 2222,
  },
  {
    tag: "ollama",
    label: "Ollama (11434)",
    mode: "tcp",
    defaultName: "Ollama",
    targetHost: "127.0.0.1",
    targetPort: 11434,
    defaultLocalPort: 11434,
  },
  {
    tag: "socks5",
    label: "SOCKS5 (10808)",
    mode: "socks5",
    defaultName: "SOCKS5",
    targetHost: "127.0.0.1",
    targetPort: 0,
    defaultLocalPort: 10808,
  },
];

function parsePortValue(raw: string): number | null {
  const clean = raw.trim();
  if (!/^[0-9]+$/.test(clean)) return null;
  const num = Number(clean);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

function isValidTargetHost(raw: string): boolean {
  const host = raw.trim();
  if (!host || host.length > 253 || /\s/.test(host)) return false;
  if (host === "localhost") return true;
  // IPv4 check
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    return ipv4Match.slice(1).every((part) => {
      const n = Number(part);
      return n >= 0 && n <= 255;
    });
  }
  // Bracketed or bare IPv6 check
  const bareV6 = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (bareV6.includes(":")) {
    return /^[0-9a-fA-F:]+$/.test(bareV6) && bareV6.length >= 2;
  }
  // Hostname / DNS name
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.?$/.test(
    host
  );
}

function formatListenPreview(bindIp: string, portStr: string): string {
  const port = portStr.trim() || "?";
  return bindIp === "::1" ? `[::1]:${port}` : `${bindIp}:${port}`;
}

interface FieldErrors {
  name?: string;
  localPort?: string;
  targetHost?: string;
  targetPort?: string;
  maxStreams?: string;
}

export function PortMappingRuleEditorModal(props: PortMappingRuleEditorModalProps) {
  const {
    open,
    deviceId,
    deviceName,
    isConnected,
    initialRule,
    isDuplicate = false,
    prefill,
    existingRules,
    onClose,
    onSaved,
    onShowToast,
  } = props;
  const { t } = useI18n();

  const localPortInputRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<PortMappingMode>("tcp");
  const [name, setName] = useState<string>("");
  const [bindIp, setBindIp] = useState<string>("127.0.0.1");
  const [localPort, setLocalPort] = useState<string>("");
  const [targetHost, setTargetHost] = useState<string>("127.0.0.1");
  const [targetPort, setTargetPort] = useState<string>("");
  const [enabled, setEnabled] = useState<boolean>(true);
  const [autoStart, setAutoStart] = useState<boolean>(true);
  const [maxStreams, setMaxStreams] = useState<string>("32");
  const [presetTag, setPresetTag] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);

  const [saving, setSaving] = useState<boolean>(false);
  const [pickingPort, setPickingPort] = useState<boolean>(false);
  const [probing, setProbing] = useState<boolean>(false);
  const [probeResult, setProbeResult] = useState<PortMappingProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [openedUpdatedAtMs, setOpenedUpdatedAtMs] = useState<number>(0);

  const isEditingExisting = Boolean(initialRule && !isDuplicate);

  useEffect(() => {
    if (!open) return;
    setFieldErrors({});
    setSaveError(null);
    setProbeResult(null);
    setProbeError(null);

    if (initialRule) {
      setMode(initialRule.mode);
      setName(initialRule.name);
      setBindIp(initialRule.bind_ip || "127.0.0.1");
      setLocalPort(isDuplicate ? "" : String(initialRule.local_port));
      setTargetHost(initialRule.target_host || "127.0.0.1");
      setTargetPort(initialRule.target_port > 0 ? String(initialRule.target_port) : "");
      setEnabled(initialRule.enabled);
      setAutoStart(initialRule.auto_start);
      setMaxStreams(String(initialRule.max_streams || 32));
      setPresetTag(initialRule.preset_tag ?? null);
      setAdvancedOpen(
        initialRule.bind_ip !== "127.0.0.1" || initialRule.max_streams !== 32
      );
      setOpenedUpdatedAtMs(initialRule.updated_at_ms || 0);
    } else {
      const prefillPort =
        prefill?.targetPort && prefill.targetPort >= 1 && prefill.targetPort <= 65535
          ? String(prefill.targetPort)
          : "";
      setMode("tcp");
      setName(prefill?.name ?? "");
      setBindIp("127.0.0.1");
      setLocalPort(prefillPort);
      setTargetHost("127.0.0.1");
      setTargetPort(prefillPort);
      setEnabled(true);
      setAutoStart(true);
      setMaxStreams("32");
      setPresetTag(null);
      setAdvancedOpen(false);
      setOpenedUpdatedAtMs(0);
    }
  }, [open, initialRule, isDuplicate, prefill]);

  useEffect(() => {
    if (!open || !isDuplicate) return;
    const timer = window.setTimeout(() => {
      localPortInputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open, isDuplicate]);

  const hasEditConflict = useMemo(() => {
    if (!open || !isEditingExisting || !initialRule) return false;
    const live = existingRules.find((item) => item.rule.rule_id === initialRule.rule_id);
    if (!live) return false;
    return live.rule.updated_at_ms > openedUpdatedAtMs;
  }, [open, isEditingExisting, initialRule, existingRules, openedUpdatedAtMs]);

  if (!open) return null;

  const editingRuleId = isEditingExisting ? initialRule?.rule_id ?? null : null;

  const validateForm = (): { ok: boolean; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 40) {
      errors.name = t("portMapping.errNameRequired");
    }

    const parsedLocal = parsePortValue(localPort);
    if (parsedLocal === null) {
      errors.localPort = t("portMapping.errPortRange");
    } else {
      const conflict = existingRules.find(
        (item) =>
          item.rule.rule_id !== editingRuleId &&
          item.rule.enabled &&
          item.rule.bind_ip === bindIp &&
          item.rule.local_port === parsedLocal
      );
      if (conflict && enabled) {
        errors.localPort = t("portMapping.errLocalPortConflict", {
          name: conflict.rule.name,
          bindIp,
          port: parsedLocal,
        });
      }
    }

    if (mode === "tcp") {
      if (!isValidTargetHost(targetHost)) {
        errors.targetHost = t("portMapping.errTargetHostRequired");
      }
      if (parsePortValue(targetPort) === null) {
        errors.targetPort = t("portMapping.errPortRange");
      }
    }

    const streamsNum = Number(maxStreams.trim());
    if (!Number.isInteger(streamsNum) || streamsNum < 1 || streamsNum > 64) {
      errors.maxStreams = t("portMapping.errMaxStreamsRange");
      setAdvancedOpen(true);
    }

    return { ok: Object.keys(errors).length === 0, errors };
  };

  const handleApplyPreset = (preset: PresetSpec) => {
    const wasPresetDefaultName =
      !name.trim() || PORT_MAPPING_PRESETS.some((p) => p.defaultName === name.trim());
    setMode(preset.mode);
    setPresetTag(preset.tag);
    if (wasPresetDefaultName) {
      setName(preset.defaultName);
    }
    if (preset.mode === "tcp") {
      setTargetHost(preset.targetHost);
      setTargetPort(String(preset.targetPort));
    }
    if (!isDuplicate) {
      const wasEmptyOrPresetLocal =
        !localPort.trim() ||
        PORT_MAPPING_PRESETS.some((p) => String(p.defaultLocalPort) === localPort.trim());
      if (wasEmptyOrPresetLocal) {
        setLocalPort(String(preset.defaultLocalPort));
      }
    }
    setFieldErrors({});
    setProbeResult(null);
    setProbeError(null);
  };

  const handlePickFreePort = async () => {
    setPickingPort(true);
    setSaveError(null);
    try {
      const preferred = parsePortValue(localPort) ?? parsePortValue(targetPort) ?? null;
      const freePort = await remoteApi.pickFreeLocalPort(bindIp, preferred);
      setLocalPort(String(freePort));
      setFieldErrors((prev) => ({ ...prev, localPort: undefined }));
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingPort(false);
    }
  };

  const handleProbeTarget = async () => {
    if (mode !== "tcp" || !isConnected) return;
    const errors: FieldErrors = {};
    if (!isValidTargetHost(targetHost)) {
      errors.targetHost = t("portMapping.errTargetHostRequired");
    }
    const parsedTarget = parsePortValue(targetPort);
    if (parsedTarget === null) {
      errors.targetPort = t("portMapping.errPortRange");
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, ...errors }));
      onShowToast(t("portMapping.toastCheckFields"));
      return;
    }

    setProbing(true);
    setProbeResult(null);
    setProbeError(null);
    try {
      const res = await remoteApi.probePortMappingTarget({
        hostId: deviceId,
        remoteHost: targetHost.trim(),
        remotePort: parsedTarget!,
      });
      setProbeResult(res);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const handleSave = async () => {
    const check = validateForm();
    if (!check.ok) {
      setFieldErrors(check.errors);
      onShowToast(t("portMapping.toastCheckFields"));
      return;
    }

    const parsedLocal = parsePortValue(localPort)!;
    const parsedTarget = mode === "tcp" ? parsePortValue(targetPort)! : 0;
    const streamsNum = Number(maxStreams.trim());

    setSaving(true);
    setSaveError(null);
    try {
      const savedView = await remoteApi.upsertPortMappingRule({
        rule_id: editingRuleId,
        device_id: deviceId,
        name: name.trim(),
        mode,
        bind_ip: bindIp,
        local_port: parsedLocal,
        target_host: mode === "tcp" ? targetHost.trim() : "127.0.0.1",
        target_port: parsedTarget,
        enabled,
        auto_start: autoStart,
        max_streams: streamsNum,
        preset_tag: presetTag,
      });
      onShowToast(t("portMapping.editorSavedToast", { name: savedView.rule.name }));
      onSaved(savedView);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const modalTitle = isDuplicate
    ? t("portMapping.editorTitleDuplicate")
    : isEditingExisting
    ? t("portMapping.editorTitleEdit")
    : t("portMapping.editorTitleCreate");

  return (
    <div
      className="kr-modal-backdrop"
      style={{ zIndex: 92 }}
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="kr-modal kr-pm-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-label={modalTitle}
        onClick={(e) => e.stopPropagation()}
        style={{ width: "min(520px, calc(100vw - 24px))" }}
      >
        <div className="kr-pm-modal-header">
          <div style={{ minWidth: 0 }}>
            <div className="kr-pm-modal-title">{modalTitle}</div>
            <div className="kr-pm-modal-subtitle">
              {t("portMapping.editorSubtitleDevice", { device: deviceName || deviceId })}
            </div>
          </div>
          <Button variant="ghost" size="sm"
            type="button"
            className="kr-modal-close-btn"
            aria-label={t("common.close")}
            disabled={saving}
            onClick={onClose}
          >
            ✕
          </Button>
        </div>

        {isDuplicate && (
          <div className="kr-pm-banner kr-pm-banner-info">
            {t("portMapping.editorDuplicateHint")}
          </div>
        )}

        {hasEditConflict && (
          <div className="kr-pm-banner kr-pm-banner-warn" role="alert">
            {t("portMapping.editConflictBanner")}
          </div>
        )}

        {/* Mode selector */}
        <div className="kr-pm-field">
          <label className="kr-pm-label">{t("portMapping.editorModeLabel")}</label>
          <div className="kr-pm-mode-grid">
            <Button variant={mode === "tcp" ? "default" : "outline"} size="sm"
              type="button"
              aria-pressed={mode === "tcp"}
              disabled={saving}
              onClick={() => {
                setMode("tcp");
                setProbeResult(null);
                setProbeError(null);
              }}
            >
              {t("portMapping.editorModeTcp")}
            </Button>
            <Button variant={mode === "socks5" ? "default" : "outline"} size="sm"
              type="button"
              aria-pressed={mode === "socks5"}
              disabled={saving}
              onClick={() => {
                setMode("socks5");
                setProbeResult(null);
                setProbeError(null);
                setFieldErrors((prev) => ({
                  ...prev,
                  targetHost: undefined,
                  targetPort: undefined,
                }));
              }}
            >
              {t("portMapping.editorModeSocks5")}
            </Button>
          </div>
        </div>

        {/* Quick presets */}
        <div className="kr-pm-field">
          <span className="kr-pm-label">{t("portMapping.editorPresetsLabel")}</span>
          <div className="kr-pm-preset-chips">
            {PORT_MAPPING_PRESETS.map((preset) => (
              <Button variant="ghost" size="sm"
                key={preset.tag}
                type="button"
                className={`kr-pm-chip ${presetTag === preset.tag ? "is-active" : ""}`}
                disabled={saving}
                onClick={() => handleApplyPreset(preset)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>

        {/* Rule Name */}
        <div className="kr-pm-field">
          <label className="kr-pm-label" htmlFor="kr-pm-rule-name">
            {t("portMapping.editorNameLabel")}
          </label>
          <Input
            id="kr-pm-rule-name"
            type="text"
            className={`${fieldErrors.name ? "kr-pm-input-invalid" : ""}`}
            maxLength={40}
            value={name}
            placeholder={t("portMapping.editorNamePlaceholder")}
            disabled={saving}
            onChange={(e) => {
              setName(e.target.value);
              if (fieldErrors.name) {
                setFieldErrors((prev) => ({ ...prev, name: undefined }));
              }
            }}
          />
          {fieldErrors.name && <div className="kr-pm-field-error">{fieldErrors.name}</div>}
        </div>

        {/* Local Port + Pick Free Port */}
        <div className="kr-pm-field">
          <label className="kr-pm-label" htmlFor="kr-pm-local-port">
            {t("portMapping.editorLocalPortLabel")}
          </label>
          <div className="kr-pm-input-row">
            <Input
              ref={localPortInputRef}
              id="kr-pm-local-port"
              type="number"
              min={1}
              max={65535}
              inputMode="numeric"
              className={`${fieldErrors.localPort ? "kr-pm-input-invalid" : ""}`}
              value={localPort}
              placeholder={t("portMapping.editorLocalPortPlaceholder")}
              disabled={saving}
              onChange={(e) => {
                setLocalPort(e.target.value);
                if (fieldErrors.localPort) {
                  setFieldErrors((prev) => ({ ...prev, localPort: undefined }));
                }
              }}
            />
            <Button
              type="button"
              variant="outline" size="sm"
              disabled={saving || pickingPort}
              onClick={() => {
                void handlePickFreePort();
              }}
            >
              {t("portMapping.editorPickFreePortBtn")}
            </Button>
          </div>
          {fieldErrors.localPort && (
            <div className="kr-pm-field-error">{fieldErrors.localPort}</div>
          )}
        </div>

        {/* Remote target (TCP) or SOCKS5 note */}
        {mode === "tcp" ? (
          <div className="kr-pm-target-grid">
            <div className="kr-pm-field">
              <label className="kr-pm-label" htmlFor="kr-pm-target-host">
                {t("portMapping.editorTargetHostLabel")}
              </label>
              <Input
                id="kr-pm-target-host"
                type="text"
                className={`${fieldErrors.targetHost ? "kr-pm-input-invalid" : ""}`}
                value={targetHost}
                placeholder={t("portMapping.editorTargetHostPlaceholder")}
                disabled={saving}
                onChange={(e) => {
                  setTargetHost(e.target.value);
                  setProbeResult(null);
                  setProbeError(null);
                  if (fieldErrors.targetHost) {
                    setFieldErrors((prev) => ({ ...prev, targetHost: undefined }));
                  }
                }}
              />
              {fieldErrors.targetHost && (
                <div className="kr-pm-field-error">{fieldErrors.targetHost}</div>
              )}
            </div>
            <div className="kr-pm-field">
              <label className="kr-pm-label" htmlFor="kr-pm-target-port">
                {t("portMapping.editorTargetPortLabel")}
              </label>
              <Input
                id="kr-pm-target-port"
                type="number"
                min={1}
                max={65535}
                inputMode="numeric"
                className={`${fieldErrors.targetPort ? "kr-pm-input-invalid" : ""}`}
                value={targetPort}
                placeholder={t("portMapping.editorTargetPortPlaceholder")}
                disabled={saving}
                onChange={(e) => {
                  setTargetPort(e.target.value);
                  setProbeResult(null);
                  setProbeError(null);
                  if (fieldErrors.targetPort) {
                    setFieldErrors((prev) => ({ ...prev, targetPort: undefined }));
                  }
                }}
              />
              {fieldErrors.targetPort && (
                <div className="kr-pm-field-error">{fieldErrors.targetPort}</div>
              )}
            </div>
          </div>
        ) : (
          <div className="kr-pm-banner kr-pm-banner-muted">
            {t("portMapping.editorSocks5Hint", {
              addr: formatListenPreview(bindIp, localPort),
              device: deviceName || deviceId,
            })}
          </div>
        )}

        {/* Probe connectivity inline result (TCP + connected) */}
        {mode === "tcp" && isConnected && (
          <div className="kr-pm-probe-bar">
            <Button
              type="button"
              variant="outline" size="sm"
              disabled={saving || probing}
              onClick={() => {
                void handleProbeTarget();
              }}
            >
              {probing
                ? t("portMapping.editorTestingConnBtn")
                : t("portMapping.editorTestConnBtn")}
            </Button>
            {probeResult && (
              <span
                className={`kr-pm-probe-status ${
                  probeResult.reachable ? "is-ok" : "is-fail"
                }`}
              >
                {probeResult.reachable
                  ? t("portMapping.editorProbeReachable", {
                      ms: probeResult.latency_ms,
                      addr:
                        probeResult.resolved_addr ||
                        `${targetHost.trim()}:${targetPort.trim()}`,
                    })
                  : t("portMapping.editorProbeUnreachable", {
                      code: probeResult.error_code || "ERR",
                      msg: probeResult.error_message || "unreachable",
                    })}
              </span>
            )}
            {probeError && <span className="kr-pm-probe-status is-fail">{probeError}</span>}
          </div>
        )}

        {/* Checkboxes */}
        <div className="kr-pm-checkbox-box">
          <label className="kr-pm-checkbox-row">
            <Checkbox
              checked={enabled}
              disabled={saving}
              onCheckedChange={(checked) => setEnabled(checked === true)}
            />
            <span>{t("portMapping.editorEnabledLabel")}</span>
          </label>
          <label className="kr-pm-checkbox-row">
            <Checkbox
              checked={autoStart}
              disabled={saving}
              onCheckedChange={(checked) => setAutoStart(checked === true)}
            />
            <span>{t("portMapping.editorAutoStartLabel")}</span>
          </label>
        </div>

        {/* Collapsible advanced settings */}
        <div className="kr-pm-advanced">
          <Button variant="ghost" size="sm"
            type="button"
            className="kr-pm-advanced-toggle"
            onClick={() => setAdvancedOpen((prev) => !prev)}
          >
            <span>{advancedOpen ? "▾" : "▸"}</span>
            <span>{t("portMapping.editorAdvancedToggle")}</span>
          </Button>
          {advancedOpen && (
            <div className="kr-pm-advanced-body">
              <div className="kr-pm-field">
                <label className="kr-pm-label" htmlFor="kr-pm-bind-ip">
                  {t("portMapping.editorBindIpLabel")}
                </label>
                <Select
                  value={bindIp}
                  disabled={saving}
                  onValueChange={value => {
                    setBindIp(value);
                    if (fieldErrors.localPort) {
                      setFieldErrors((prev) => ({ ...prev, localPort: undefined }));
                    }
                  }}
                >
                  <SelectTrigger id="kr-pm-bind-ip" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent className="z-[104]">
                    <SelectItem value="127.0.0.1">127.0.0.1 (IPv4 Loopback)</SelectItem>
                    <SelectItem value="::1">::1 (IPv6 Loopback)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="kr-pm-field">
                <label className="kr-pm-label" htmlFor="kr-pm-max-streams">
                  {t("portMapping.editorMaxStreamsLabel")}
                </label>
                <Input
                  id="kr-pm-max-streams"
                  type="number"
                  min={1}
                  max={64}
                  inputMode="numeric"
                  className={`${fieldErrors.maxStreams ? "kr-pm-input-invalid" : ""}`}
                  value={maxStreams}
                  disabled={saving}
                  onChange={(e) => {
                    setMaxStreams(e.target.value);
                    if (fieldErrors.maxStreams) {
                      setFieldErrors((prev) => ({ ...prev, maxStreams: undefined }));
                    }
                  }}
                />
                {fieldErrors.maxStreams && (
                  <div className="kr-pm-field-error">{fieldErrors.maxStreams}</div>
                )}
              </div>
            </div>
          )}
        </div>

        {saveError && (
          <div className="kr-pm-banner kr-pm-banner-danger" role="alert">
            {saveError}
          </div>
        )}

        <div className="kr-pm-modal-footer">
          <Button
            type="button"
            variant="outline" size="sm"
            disabled={saving}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={() => {
              void handleSave();
            }}
          >
            {saving ? t("portMapping.editorSavingBtn") : t("portMapping.editorSaveBtn")}
          </Button>
        </div>
      </div>
    </div>
  );
}

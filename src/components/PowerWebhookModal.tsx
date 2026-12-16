import { useEffect, useState } from "react";
import { Info, LoaderCircle, Play, ShieldCheck, Trash2, Webhook, Zap } from "lucide-react";
import { remoteApi } from "../api/remote";
import {
  getDevicePowerWebhook,
  setDevicePowerWebhook,
  validateDevicePowerWebhook,
  type PowerWebhookMethod,
  type PowerWebhookTriggerMode,
} from "../utils/devicePowerWebhook";
import { localizeRemoteError } from "../utils/errorLocalizer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

export interface PowerWebhookModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  deviceId: string;
  deviceName: string;
  onShowToast?: (msg: string) => void;
  onSaved?: () => void;
}

type SmartPlugPresetId = "ha" | "bemfa" | "tasmota" | "custom";

interface SmartPlugPreset {
  id: SmartPlugPresetId;
  labelKey: string;
  tipKey: string;
  triggerMode: PowerWebhookTriggerMode;
  method: PowerWebhookMethod;
  url: string;
  headersText: string;
  body: string;
}

const SMART_PLUG_PRESETS: SmartPlugPreset[] = [
  {
    id: "ha",
    labelKey: "powerWebhook.presetHa",
    tipKey: "powerWebhook.presetHaTip",
    triggerMode: "wol_and_webhook",
    method: "POST",
    url: "http://192.168.1.50:8123/api/services/switch/turn_on",
    headersText: "Authorization: Bearer YOUR_HA_LONG_LIVED_TOKEN",
    body: '{\n  "entity_id": "switch.pc_smart_plug"\n}',
  },
  {
    id: "bemfa",
    labelKey: "powerWebhook.presetBemfa",
    tipKey: "powerWebhook.presetBemfaTip",
    triggerMode: "wol_and_webhook",
    method: "POST",
    url: "https://apis.bemfa.com/va/postJsonMsg",
    headersText: "Content-Type: application/json",
    body: '{\n  "uid": "YOUR_BEMFA_PRIVATE_KEY",\n  "topic": "pcplug001",\n  "type": 1,\n  "msg": "on"\n}',
  },
  {
    id: "tasmota",
    labelKey: "powerWebhook.presetTasmota",
    tipKey: "powerWebhook.presetTasmotaTip",
    triggerMode: "wol_and_webhook",
    method: "GET",
    url: "http://192.168.1.88/cm?cmnd=Power%20On",
    headersText: "",
    body: "",
  },
  {
    id: "custom",
    labelKey: "powerWebhook.presetCustom",
    tipKey: "powerWebhook.presetCustomTip",
    triggerMode: "wol_and_webhook",
    method: "POST",
    url: "https://your-gateway.example.com/api/power-on",
    headersText: "",
    body: '{\n  "action": "power_on"\n}',
  },
];

export function PowerWebhookModal({
  open,
  onOpenChange,
  t,
  deviceId,
  deviceName,
  onShowToast,
  onSaved,
}: PowerWebhookModalProps) {
  const [enabled, setEnabled] = useState(false);
  const [enabledTouched, setEnabledTouched] = useState(false);
  const [triggerMode, setTriggerMode] = useState<PowerWebhookTriggerMode>("wol_and_webhook");
  const [method, setMethod] = useState<PowerWebhookMethod>("POST");
  const [url, setUrl] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [body, setBody] = useState("");
  const [hasSaved, setHasSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<SmartPlugPresetId | null>(null);

  useEffect(() => {
    if (!open || !deviceId) return;
    const existing = getDevicePowerWebhook(deviceId);
    setHasSaved(Boolean(existing));
    setEnabled(Boolean(existing?.enabled));
    setEnabledTouched(false);
    setTriggerMode(existing?.triggerMode ?? "wol_and_webhook");
    setMethod(existing?.method ?? "POST");
    setUrl(existing?.url ?? "");
    setHeadersText(existing?.headersText ?? "");
    setBody(existing?.body ?? "");
    setFormError(null);
    setTestResult(null);
    setSelectedPresetId(null);
  }, [open, deviceId]);

  const applyPreset = (preset: SmartPlugPreset) => {
    setSelectedPresetId(preset.id);
    setTriggerMode(preset.triggerMode);
    setMethod(preset.method);
    setUrl(preset.url);
    setHeadersText(preset.headersText);
    setBody(preset.body);
    if (!enabledTouched) {
      setEnabled(true);
    }
    if (formError) setFormError(null);
    if (testResult) setTestResult(null);
  };

  const activePreset = SMART_PLUG_PRESETS.find((p) => p.id === selectedPresetId) ?? null;

  const validateCurrent = () => {
    const res = validateDevicePowerWebhook({
      url,
      method,
      headersText,
      body,
      triggerMode,
    });
    if (!res.ok) {
      setFormError(res.error);
      return null;
    }
    setFormError(null);
    return res.payload;
  };

  const handleTest = async () => {
    if (testing) return;
    setTestResult(null);
    const payload = validateCurrent();
    if (!payload) return;
    setTesting(true);
    try {
      const res = await remoteApi.triggerCustomPowerWebhook({
        url: payload.url,
        method: payload.method,
        headers: payload.headers,
        body: payload.body,
        timeoutMs: 10_000,
      });
      if (res.ok) {
        const preview = res.responsePreview ? ` · ${res.responsePreview}` : "";
        setTestResult({
          ok: true,
          text: t("powerWebhook.testSuccessText", { status: res.status, preview }),
        });
      } else {
        const preview = res.responsePreview ? ` (${res.responsePreview})` : "";
        setTestResult({
          ok: false,
          text: t("powerWebhook.testHttpErrorText", { status: res.status, preview }),
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        text: localizeRemoteError(err, t),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceId) return;
    const trimmedUrl = url.trim();
    if (!enabled && !trimmedUrl) {
      setDevicePowerWebhook(deviceId, null);
      onSaved?.();
      onShowToast?.(t("powerWebhook.clearedToast"));
      onOpenChange(false);
      return;
    }
    const payload = validateCurrent();
    if (!payload) return;
    setDevicePowerWebhook(deviceId, {
      enabled,
      url: payload.url,
      method: payload.method,
      headersText,
      body: method === "GET" ? "" : body,
      triggerMode,
    });
    onSaved?.();
    onShowToast?.(t("powerWebhook.savedToast"));
    onOpenChange(false);
  };

  const handleClear = () => {
    if (!deviceId || testing) return;
    setDevicePowerWebhook(deviceId, null);
    onSaved?.();
    onShowToast?.(t("powerWebhook.clearedToast"));
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!testing) onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-max(var(--kuku-safe-top,0px),env(safe-area-inset-top,0px))-max(var(--kuku-safe-bottom,0px),env(safe-area-inset-bottom,0px))-28px)] overflow-y-auto sm:max-w-[540px]" showCloseButton={!testing}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-8">
            <Webhook className="size-4 shrink-0" aria-hidden="true" />
            <span>{t("powerWebhook.modalTitle")}</span>
          </DialogTitle>
          <DialogDescription>
            {t("powerWebhook.modalDesc", { name: deviceName })}
          </DialogDescription>
        </DialogHeader>

        <Alert>
          <ShieldCheck className="size-4" aria-hidden="true" />
          <AlertDescription className="text-xs leading-relaxed">
            {t("powerWebhook.localPrivacyHint")}
          </AlertDescription>
        </Alert>

        <form onSubmit={handleSave} className="grid min-w-0 gap-4">
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="grid min-w-0 gap-0.5">
              <Label htmlFor="ku-webhook-enabled" className="text-sm font-medium">
                {t("powerWebhook.enabledLabel")}
              </Label>
              <span className="text-xs text-muted-foreground">
                {t("powerWebhook.enabledDesc")}
              </span>
            </div>
            <Switch
              id="ku-webhook-enabled"
              className="shrink-0"
              checked={enabled}
              onCheckedChange={(next) => {
                setEnabledTouched(true);
                setEnabled(next);
              }}
            />
          </div>

          <div className="grid min-w-0 gap-2 rounded-lg border bg-muted/25 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Zap className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />
              <span>{t("powerWebhook.presetSectionTitle")}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SMART_PLUG_PRESETS.map((preset) => {
                const isSelected = selectedPresetId === preset.id;
                return (
                  <Button
                    key={preset.id}
                    type="button"
                    size="sm"
                    variant={isSelected ? "default" : "outline"}
                    aria-pressed={isSelected}
                    className="h-auto min-h-8 min-w-0 justify-center px-2 py-1.5 text-center text-xs leading-tight whitespace-normal break-words"
                    onClick={() => applyPreset(preset)}
                  >
                    {t(preset.labelKey)}
                  </Button>
                );
              })}
            </div>
            {activePreset && (
              <p className="rounded-md border bg-background/80 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
                {t(activePreset.tipKey)}
              </p>
            )}
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_8.5rem]">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="ku-webhook-trigger-mode">{t("powerWebhook.triggerModeLabel")}</Label>
              <Select
                value={triggerMode}
                onValueChange={(v) => setTriggerMode(v as PowerWebhookTriggerMode)}
              >
                <SelectTrigger id="ku-webhook-trigger-mode" className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="wol_and_webhook">{t("powerWebhook.modeWolAndWebhook")}</SelectItem>
                  <SelectItem value="webhook_only">{t("powerWebhook.modeWebhookOnly")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="ku-webhook-method">{t("powerWebhook.methodLabel")}</Label>
              <Select
                value={method}
                onValueChange={(v) => setMethod(v as PowerWebhookMethod)}
              >
                <SelectTrigger id="ku-webhook-method" className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="POST">POST</SelectItem>
                  <SelectItem value="GET">GET</SelectItem>
                  <SelectItem value="PUT">PUT</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="ku-webhook-url">{t("powerWebhook.urlLabel")}</Label>
            <Input
              id="ku-webhook-url"
              type="url"
              className="min-w-0"
              value={url}
              placeholder={t("powerWebhook.urlPlaceholder")}
              onChange={(e) => {
                const nextUrl = e.target.value;
                setUrl(nextUrl);
                if (!hasSaved && !enabledTouched) {
                  const trimmed = nextUrl.trim();
                  if (!trimmed) {
                    setEnabled(false);
                  } else if (/^https?:\/\/[^/\s]+/i.test(trimmed)) {
                    setEnabled(true);
                  }
                }
                if (formError) setFormError(null);
                if (testResult) setTestResult(null);
              }}
            />
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="ku-webhook-headers">{t("powerWebhook.headersLabel")}</Label>
            <Textarea
              id="ku-webhook-headers"
              rows={2}
              className="min-w-0 font-mono text-xs"
              value={headersText}
              placeholder={t("powerWebhook.headersPlaceholder")}
              onChange={(e) => {
                setHeadersText(e.target.value);
                if (formError) setFormError(null);
              }}
            />
            <p className="text-xs text-muted-foreground">{t("powerWebhook.headersHint")}</p>
          </div>

          {method !== "GET" && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="ku-webhook-body">{t("powerWebhook.bodyLabel")}</Label>
              <Textarea
                id="ku-webhook-body"
                rows={3}
                className="min-w-0 font-mono text-xs"
                value={body}
                placeholder={t("powerWebhook.bodyPlaceholder")}
                onChange={(e) => {
                  setBody(e.target.value);
                  if (formError) setFormError(null);
                }}
              />
            </div>
          )}

          {formError && (
            <p className="text-xs text-destructive" role="alert">
              {formError}
            </p>
          )}

          {testResult && (
            <Alert variant={testResult.ok ? "default" : "destructive"}>
              <AlertDescription className="break-all text-xs">
                {testResult.text}
              </AlertDescription>
            </Alert>
          )}

          <Alert className="border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200">
            <Info className="size-4" aria-hidden="true" />
            <AlertDescription className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">
              {t("powerWebhook.biosAcRecoveryTip")}
            </AlertDescription>
          </Alert>

          <DialogFooter className="flex-wrap gap-2 sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={testing || !url.trim()}
                onClick={() => void handleTest()}
              >
                {testing ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <Play aria-hidden="true" />
                )}
                {testing ? t("powerWebhook.testingBtn") : t("powerWebhook.testBtn")}
              </Button>
              {hasSaved && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={testing}
                  onClick={handleClear}
                >
                  <Trash2 aria-hidden="true" />
                  {t("powerWebhook.clearBtn")}
                </Button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={testing}
                onClick={() => onOpenChange(false)}
              >
                {t("bento.cancelBtn")}
              </Button>
              <Button type="submit" disabled={testing}>
                {t("bento.saveBtn")}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { LoaderCircle, Play, ShieldCheck, Trash2, Webhook } from "lucide-react";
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

export function PowerWebhookModal({
  open,
  onOpenChange,
  t,
  deviceId,
  deviceName,
  onShowToast,
  onSaved,
}: PowerWebhookModalProps) {
  const [enabled, setEnabled] = useState(true);
  const [triggerMode, setTriggerMode] = useState<PowerWebhookTriggerMode>("wol_and_webhook");
  const [method, setMethod] = useState<PowerWebhookMethod>("POST");
  const [url, setUrl] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [body, setBody] = useState("");
  const [hasSaved, setHasSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!open || !deviceId) return;
    const existing = getDevicePowerWebhook(deviceId);
    setHasSaved(Boolean(existing));
    setEnabled(existing ? existing.enabled : true);
    setTriggerMode(existing?.triggerMode ?? "wol_and_webhook");
    setMethod(existing?.method ?? "POST");
    setUrl(existing?.url ?? "");
    setHeadersText(existing?.headersText ?? "");
    setBody(existing?.body ?? "");
    setFormError(null);
    setTestResult(null);
  }, [open, deviceId]);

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
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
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

        <form onSubmit={handleSave} className="grid gap-4">
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="grid gap-0.5">
              <Label htmlFor="ku-webhook-enabled" className="text-sm font-medium">
                {t("powerWebhook.enabledLabel")}
              </Label>
              <span className="text-xs text-muted-foreground">
                {t("powerWebhook.enabledDesc")}
              </span>
            </div>
            <Switch
              id="ku-webhook-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="ku-webhook-trigger-mode">{t("powerWebhook.triggerModeLabel")}</Label>
              <Select
                value={triggerMode}
                onValueChange={(v) => setTriggerMode(v as PowerWebhookTriggerMode)}
              >
                <SelectTrigger id="ku-webhook-trigger-mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="wol_and_webhook">{t("powerWebhook.modeWolAndWebhook")}</SelectItem>
                  <SelectItem value="webhook_only">{t("powerWebhook.modeWebhookOnly")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="ku-webhook-method">{t("powerWebhook.methodLabel")}</Label>
              <Select
                value={method}
                onValueChange={(v) => setMethod(v as PowerWebhookMethod)}
              >
                <SelectTrigger id="ku-webhook-method" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="POST">POST</SelectItem>
                  <SelectItem value="GET">GET</SelectItem>
                  <SelectItem value="PUT">PUT</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="ku-webhook-url">{t("powerWebhook.urlLabel")}</Label>
            <Input
              id="ku-webhook-url"
              type="url"
              value={url}
              placeholder={t("powerWebhook.urlPlaceholder")}
              onChange={(e) => {
                setUrl(e.target.value);
                if (formError) setFormError(null);
                if (testResult) setTestResult(null);
              }}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="ku-webhook-headers">{t("powerWebhook.headersLabel")}</Label>
            <Textarea
              id="ku-webhook-headers"
              rows={2}
              className="font-mono text-xs"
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
            <div className="grid gap-1.5">
              <Label htmlFor="ku-webhook-body">{t("powerWebhook.bodyLabel")}</Label>
              <Textarea
                id="ku-webhook-body"
                rows={3}
                className="font-mono text-xs"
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
            <div className="flex items-center gap-2">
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

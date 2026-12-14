import { ChevronDown, Download, KeyRound, Trash2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useRef, useState } from "react";
import { isWebControllerRuntime } from "../api/remote";
import {
  exportWebLocalSettingsJson,
  getOrCreateWebDeviceIdentity,
  getWebEphemeralLoginMode,
  getWebTransportMode,
  importWebLocalSettingsJson,
  resetPinnedHostIdentities,
  setWebEphemeralLoginMode,
  setWebTransportMode,
  type WebTransportMode,
  wipeAllWebLocalData,
} from "../web-runtime/webLocalStorage";
import { syncWebSignalTransportMode } from "../web-runtime/webControllerRuntime";

export function WebLoginPersistenceToggle(props: {
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { t } = props;
  const [ephemeral, setEphemeral] = useState<boolean>(() => getWebEphemeralLoginMode());

  if (!isWebControllerRuntime()) return null;

  return (
    <RadioGroup
      name="kuku-web-persist-mode"
      aria-label={t("desk.webSession")}
      value={ephemeral ? "temporary" : "persistent"}
      onValueChange={mode => {
        const temporary = mode === "temporary";
        setWebEphemeralLoginMode(temporary);
        setEphemeral(temporary);
      }}
      className="gap-1 rounded-lg border p-1 text-xs"
    >
      <label className="flex cursor-pointer items-center gap-2 rounded-md p-2 has-[[data-state=checked]]:bg-muted">
        <RadioGroupItem value="persistent" />
        <span>{t("webLocal.rememberLoginLabel")}</span>
      </label>
      <label className="flex cursor-pointer items-center gap-2 rounded-md p-2 has-[[data-state=checked]]:bg-muted">
        <RadioGroupItem value="temporary" />
        <span>{t("webLocal.ephemeralLoginLabel")}</span>
      </label>
    </RadioGroup>
  );
}

export function WebLocalStateCard(props: {
  t: (key: string, params?: Record<string, string | number>) => string;
  onAfterWipe?: () => void;
}) {
  const { t, onAfterWipe } = props;
  const [ephemeral, setEphemeral] = useState<boolean>(() => getWebEphemeralLoginMode());
  const [transportMode, setTransportModeState] = useState<WebTransportMode>(() =>
    getWebTransportMode()
  );
  const [statusMsg, setStatusMsg] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isWebControllerRuntime()) return null;

  const dev = getOrCreateWebDeviceIdentity();

  const handleExport = () => {
    const json = exportWebLocalSettingsJson();
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `kuku-web-remote-settings-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <Card className="ku-web-settings min-w-0 gap-4 p-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t("webLocal.cardTitle")}</h3>
          <Badge variant="secondary">{ephemeral ? t("webLocal.modeEphemeral") : t("webLocal.modePersistent")}</Badge>
        </div>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("webLocal.cardDesc")}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/60 p-3">
        <div className="grid min-w-0 gap-1">
          <span className="text-xs text-muted-foreground">{t("webLocal.deviceIdLabel")}</span>
          <code className="break-all text-xs">{dev.device_id}</code>
        </div>
        <Button type="button" variant="outline" size="sm"
          onClick={() => {
            const next = !ephemeral;
            setWebEphemeralLoginMode(next);
            setEphemeral(next);
          }}
        >
          {ephemeral ? t("webLocal.switchToPersistent") : t("webLocal.switchToEphemeral")}
        </Button>
      </div>
      <section className="grid gap-2">
        <h4 className="text-sm font-medium">{t("webLocal.transportTitle")}</h4>
        <p className="text-xs leading-5 text-muted-foreground">{t("webLocal.transportDesc")}</p>
        <div role="group" aria-label={t("webLocal.transportTitle")} className="flex flex-wrap gap-2">
          {(
            [
              ["auto", t("webLocal.transportAuto")],
              ["https_stream", t("webLocal.transportHttpsStream")],
              ["https_poll", t("webLocal.transportHttpsPoll")],
            ] as Array<[WebTransportMode, string]>
          ).map(([modeKey, label]) => {
            const active = transportMode === modeKey;
            return (
              <Button key={modeKey} type="button" variant={active ? "default" : "outline"}
                size="sm" aria-pressed={active} title={label}
                onClick={() => {
                  const saved = setWebTransportMode(modeKey);
                  setTransportModeState(saved);
                  syncWebSignalTransportMode();
                  setStatusMsg(t("webLocal.transportSwitchedToast", { mode: label }));
                }}
              >
                {modeKey === "auto" ? t("desk.webAuto")
                  : modeKey === "https_stream" ? t("desk.webStream") : t("desk.webPoll")}
              </Button>
            );
          })}
        </div>
      </section>
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button type="button" variant="outline" size="sm" onClick={handleExport}>
          <Download aria-hidden="true" />{t("webLocal.exportBtn")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
          <Upload aria-hidden="true" />{t("webLocal.importBtn")}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void file
              .text()
              .then((txt) => {
                importWebLocalSettingsJson(txt);
                setStatusMsg(t("webLocal.importedToast"));
              })
              .catch((err) => {
                setStatusMsg(err instanceof Error ? err.message : String(err));
              });
          }}
        />
      </div>
      <Collapsible className="border-t pt-2">
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" className="group flex w-full justify-between px-1">
            {t("desk.webManage")}<ChevronDown className="group-data-[state=open]:rotate-180" aria-hidden="true" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="mb-3 px-1 text-xs text-muted-foreground">{t("desk.webClearHint")}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm"
              onClick={() => {
                const cleared = resetPinnedHostIdentities();
                setStatusMsg(t("webLocal.hostKeysResetToast", { count: cleared }));
              }}
            >
              <KeyRound aria-hidden="true" />{t("webLocal.resetHostKeysBtn")}
            </Button>
            <Button type="button" variant="destructive" size="sm"
              onClick={() => {
                if (!window.confirm(t("webLocal.wipeConfirm"))) return;
                void wipeAllWebLocalData().then(() => {
                  setStatusMsg(t("webLocal.wipedToast"));
                  onAfterWipe?.();
                  window.location.reload();
                });
              }}
            >
              <Trash2 aria-hidden="true" />{t("webLocal.wipeAllBtn")}
            </Button>
          </div>
        </CollapsibleContent>
      </Collapsible>
      {statusMsg && <div role="status" className="break-words text-xs">{statusMsg}</div>}
    </Card>
  );
}

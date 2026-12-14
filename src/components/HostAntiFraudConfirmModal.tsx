import { ShieldAlert } from "lucide-react";
import { DecisionDialog } from "./DecisionDialog";
import { Button } from "@/components/ui/button";

interface HostAntiFraudConfirmModalProps {
  open: boolean;
  t: (key: string, vars?: Record<string, string | number>) => string;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Mandatory red anti-fraud confirmation dialog displayed before enabling local remote-controlled
 * hosting (`resume_agent_hosting`) from any UI entry point or desktop system tray.
 */
export function HostAntiFraudConfirmModal({
  open,
  t,
  onCancel,
  onConfirm,
}: HostAntiFraudConfirmModalProps) {
  if (!open || typeof document === "undefined") {
    return null;
  }

  return (
    <DecisionDialog
      icon={ShieldAlert}
      title={t("agentShield.antiFraudTitle")}
      description={<span className="block rounded-lg border border-destructive/35 bg-destructive/10 p-3 font-semibold text-destructive">
        {t("agentShield.antiFraudPrompt")}
      </span>}
      warning
      explicitChoice
      onCancel={onCancel}
      actions={<>
        <Button type="button" variant="outline" data-initial-focus="" onClick={onCancel}>
          {t("app.cancel")}
        </Button>
        <Button type="button" variant="destructive" onClick={onConfirm}>
          {t("agentShield.antiFraudConfirmBtn")}
        </Button>
      </>}
    />
  );
}

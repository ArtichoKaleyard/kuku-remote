import type { ReactNode } from "react";
import { X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

interface DecisionDialogProps {
  title: string;
  description: ReactNode;
  icon: LucideIcon;
  children?: ReactNode;
  actions: ReactNode;
  onCancel: () => void;
  busy?: boolean;
  explicitChoice?: boolean;
  warning?: boolean;
  closeLabel?: string;
}

/** No generic “OK”: the caller owns all choices, busy states and callbacks. */
export function DecisionDialog({
  title, description, icon: Icon, children, actions, onCancel,
  busy = false, explicitChoice = false, warning = false, closeLabel,
}: DecisionDialogProps) {
  const preventDismiss = busy || explicitChoice;
  return (
    <Dialog open onOpenChange={open => { if (!open && !preventDismiss) onCancel(); }}>
      <DialogContent
        role={warning ? "alertdialog" : "dialog"}
        aria-busy={busy}
        showCloseButton={false}
        className="ku-decision"
        onOpenAutoFocus={event => {
          const root = event.target as HTMLElement;
          // Do not drop keyboard users on a destructive or trust-granting action.
          const el = root.querySelector<HTMLElement>("[data-initial-focus]:not(:disabled)");
          event.preventDefault();
          (el ?? root).focus();
        }}
        onInteractOutside={event => { if (preventDismiss) event.preventDefault(); }}
        onEscapeKeyDown={event => { if (preventDismiss) event.preventDefault(); }}
        onClick={event => event.stopPropagation()}
      >
        <div className="ku-decision-body">
          <div className="flex items-start gap-3 pr-6">
            <Icon aria-hidden="true" className={"mt-0.5 size-5 shrink-0 " + (warning ? "text-destructive" : "text-muted-foreground")} />
            <DialogTitle className="min-w-0 text-base leading-6">{title}</DialogTitle>
          </div>
          {closeLabel && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={closeLabel}
              className="absolute right-2 top-2" disabled={preventDismiss} onClick={onCancel}>
              <X aria-hidden="true" />
            </Button>
          )}
          <DialogDescription className={description ? "text-sm leading-relaxed" : "sr-only"}>
            {description || title}
          </DialogDescription>
          {children}
        </div>
        <div className="ku-decision-actions">{actions}</div>
      </DialogContent>
    </Dialog>
  );
}

import { panelNavigation } from "./stagePanelKeys";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Hand, Keyboard, Maximize2, MousePointer2, Mouse, PictureInPicture2, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";
import { capturePointerSafe } from "../api/remote";

interface MobileGestureGuideProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  open: boolean;
  onClose: () => void;
}

/**
 * 3-step interactive KuKu mobile remote control tutorial.
 */
export function MobileGestureGuide({ t, open, onClose }: MobileGestureGuideProps) {
  const [step, setStep] = useState<0 | 1 | 2>(0);

  if (!open) return null;

  const nextOrDone = () => {
    if (step < 2) {
      setStep((s) => (s + 1) as 0 | 1 | 2);
    } else {
      setStep(0);
      onClose();
    }
  };

  const pages = [
    {
      title: t("kuku.guideS1Title"),
      items: [
        [MousePointer2, t("kuku.guideS1A"), t("kuku.guideS1ADesc")],
        [Maximize2, t("kuku.guideS1B"), t("kuku.guideS1BDesc")],
        [Mouse, t("kuku.guideS1C"), t("kuku.guideS1CDesc")],
      ],
    },
    {
      title: t("kuku.guideS2Title"),
      items: [
        [Hand, t("kuku.guideS2A"), t("kuku.guideS2ADesc")],
        [Keyboard, t("kuku.guideS2B"), t("kuku.guideS2BDesc")],
      ],
    },
    {
      title: t("kuku.guideS3Title"),
      items: [
        [SlidersHorizontal, t("kuku.guideS3A"), t("kuku.guideS3ADesc")],
        [PictureInPicture2, t("kuku.guideS3B"), t("kuku.guideS3BDesc")],
      ],
    },
  ] as const;

  return (
    <div className="kr-kuku-guide-backdrop kr-kuku-floating-ctl" onClick={nextOrDone}>
      <Card {...panelNavigation} className="kr-kuku-guide-card ku-gesture-guide"
        role="dialog" aria-labelledby="ku-guide-title"
        onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("kuku.guideBadge", { step: step + 1 })}
          </span>
          <Button type="button" size="icon" variant="ghost" className="kr-kuku-kbd-close"
            aria-label={t("common.close")}
            onClick={() => {
              setStep(0);
              onClose();
            }}>
            <X />
          </Button>
        </header>
        <h2 id="ku-guide-title" aria-live="polite" className="text-lg font-semibold tracking-tight">
          {pages[step].title}
        </h2>
        <ul className="grid list-none gap-4 p-0">
          {pages[step].items.map(([Icon, label, detail]) => (
            <li key={label} className="flex items-start gap-3">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Icon aria-hidden="true" size={18} />
              </span>
              <div>
                <h3 className="text-sm font-medium">{label}</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{detail}</p>
              </div>
            </li>
          ))}
        </ul>
        <footer className="flex flex-wrap items-center justify-between gap-1 border-t border-border pt-3">
          <div className="flex">
            {pages.map(({ title }, idx) => (
              <Button type="button" key={idx} variant="ghost" size="icon-sm"
                aria-label={title} aria-current={step === idx ? "step" : undefined}
                onClick={() => setStep(idx as 0 | 1 | 2)}>
                <span className={step === idx ? "h-1.5 w-4 rounded-full bg-foreground" : "size-1.5 rounded-full bg-input"} />
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {step > 0 && (
              <Button type="button" variant="ghost"
                onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2)}>
                {t("kuku.guidePrev")}
              </Button>
            )}
            <Button type="button" onClick={nextOrDone}>
              {step < 2 ? t("kuku.guideNext") : t("kuku.guideStart")}
            </Button>
          </div>
        </footer>
      </Card>
    </div>
  );
}

interface LandscapeEdgeTriggersProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  visible: boolean;
  isMacTarget: boolean;
  rightClickModeHeld: boolean;
  onRightClickModeHold: (held: boolean) => void;
  onModifierHold: (bit: number, held: boolean) => void;
}

/**
 * Translucent left-edge hold zones in landscape mode.
 */
export function LandscapeEdgeTriggers(props: LandscapeEdgeTriggersProps) {
  const {
    t,
    visible,
    isMacTarget,
    rightClickModeHeld,
    onRightClickModeHold,
    onModifierHold,
  } = props;
  const [shiftHeld, setShiftHeld] = useState(false);
  const [cmdHeld, setCmdHeld] = useState(false);

  if (!visible) return null;

  return (
    <div className="kr-kuku-edge-zones kr-kuku-floating-ctl">
      <Button variant="ghost" size="sm"
        type="button"
        aria-pressed={rightClickModeHeld}
        className={`kr-kuku-edge-pill ${rightClickModeHeld ? "pressed" : ""}`}
        onPointerDown={(e) => {
          e.stopPropagation();
          capturePointerSafe(e.currentTarget, e.pointerId);
          navigator.vibrate?.(8);
          onRightClickModeHold(true);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          onRightClickModeHold(false);
        }}
        onPointerCancel={() => onRightClickModeHold(false)}
      >
        {t("kuku.edgeRightClick")}
      </Button>

      <Button variant="ghost" size="sm"
        type="button"
        aria-pressed={shiftHeld}
        className={`kr-kuku-edge-pill ${shiftHeld ? "pressed" : ""}`}
        onPointerDown={(e) => {
          e.stopPropagation();
          capturePointerSafe(e.currentTarget, e.pointerId);
          setShiftHeld(true);
          onModifierHold(0x02, true);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          setShiftHeld(false);
          onModifierHold(0x02, false);
        }}
        onPointerCancel={() => {
          setShiftHeld(false);
          onModifierHold(0x02, false);
        }}
      >
        Shift
      </Button>

      <Button variant="ghost" size="sm"
        type="button"
        aria-pressed={cmdHeld}
        className={`kr-kuku-edge-pill ${cmdHeld ? "pressed" : ""}`}
        onPointerDown={(e) => {
          e.stopPropagation();
          capturePointerSafe(e.currentTarget, e.pointerId);
          setCmdHeld(true);
          onModifierHold(isMacTarget ? 0x08 : 0x01, true);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          setCmdHeld(false);
          onModifierHold(isMacTarget ? 0x08 : 0x01, false);
        }}
        onPointerCancel={() => {
          setCmdHeld(false);
          onModifierHold(isMacTarget ? 0x08 : 0x01, false);
        }}
      >
        {isMacTarget ? "⌘" : "Ctrl"}
      </Button>
    </div>
  );
}

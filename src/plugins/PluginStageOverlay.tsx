import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  triggerPluginInputEmergencyStop,
  usePluginInputInjectActive,
  usePluginStageCursor,
} from "./pluginRuntimeBus";

export interface PluginStageOverlayProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  pointerPos: { x: number; y: number } | null;
  longPressProgress: { x: number; y: number; progress: number } | null;
}

export function PluginStageOverlay({
  t,
  pointerPos,
  longPressProgress,
}: PluginStageOverlayProps) {
  const cursor = usePluginStageCursor();
  const injectActive = usePluginInputInjectActive();

  if (!cursor && !longPressProgress && !injectActive) {
    return null;
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
      aria-hidden="true"
    >
      {cursor && pointerPos && (
        <div
          style={{
            position: "absolute",
            left: pointerPos.x - cursor.sizePx / 2 + cursor.hotspotX,
            top: pointerPos.y - cursor.sizePx / 2 + cursor.hotspotY,
            width: cursor.sizePx,
            height: cursor.sizePx,
            transform: "translateZ(0)",
          }}
        >
          {cursor.style === "custom_svg" && cursor.svgDataUri ? (
            <img
              src={cursor.svgDataUri}
              alt=""
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          ) : cursor.style === "crosshair" ? (
            <svg width={cursor.sizePx} height={cursor.sizePx} viewBox="0 0 24 24">
              <line x1="12" y1="2" x2="12" y2="22" stroke={cursor.color || "#3b82f6"} strokeWidth="1.75" />
              <line x1="2" y1="12" x2="22" y2="12" stroke={cursor.color || "#3b82f6"} strokeWidth="1.75" />
              <circle cx="12" cy="12" r="3" fill="none" stroke={cursor.color || "#3b82f6"} strokeWidth="1.5" />
            </svg>
          ) : cursor.style === "spotlight" ? (
            <div
              style={{
                width: "100%",
                height: "100%",
                borderRadius: "9999px",
                background: `radial-gradient(circle, ${cursor.color || "#3b82f6"}44 0%, transparent 72%)`,
                border: `1.5px solid ${cursor.color || "#3b82f6"}aa`,
              }}
            />
          ) : (
            <div
              style={{
                width: "100%",
                height: "100%",
                borderRadius: "9999px",
                border: `2px solid ${cursor.color || "#3b82f6"}`,
              }}
            />
          )}
        </div>
      )}

      {longPressProgress && (
        <div
          style={{
            position: "absolute",
            left: longPressProgress.x - 22,
            top: longPressProgress.y - 22,
            width: 44,
            height: 44,
          }}
        >
          <svg width="44" height="44" viewBox="0 0 44 44">
            <circle
              cx="22"
              cy="22"
              r="18"
              fill="none"
              stroke="rgba(59,130,246,0.22)"
              strokeWidth="3.5"
            />
            <circle
              cx="22"
              cy="22"
              r="18"
              fill="none"
              stroke="rgb(59,130,246)"
              strokeWidth="3.5"
              strokeDasharray={String(2 * Math.PI * 18)}
              strokeDashoffset={String(2 * Math.PI * 18 * (1 - Math.min(1, Math.max(0, longPressProgress.progress))))}
              transform="rotate(-90 22 22)"
            />
          </svg>
        </div>
      )}

      {injectActive && (
        <div className="pointer-events-auto absolute right-3 top-3">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs shadow-md"
            onClick={() => triggerPluginInputEmergencyStop()}
          >
            <ShieldAlert className="size-3.5" />
            {t("plugins.stopInputInjectBtn")}
          </Button>
        </div>
      )}
    </div>
  );
}

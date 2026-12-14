import { X } from "lucide-react";
import { panelNavigation } from "./stagePanelKeys";
import { Button } from "@/components/ui/button";
import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { capturePointerSafe } from "../api/remote";
import {
  computeMinimapViewportRect,
  minimapNormToPanOffset,
  type StagePanOffset,
  type StageViewportMetrics,
} from "../utils/stageViewportEngine";

export interface StageMinimapProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  metrics: StageViewportMetrics;
  minimapCanvasRef: RefObject<HTMLCanvasElement | null>;
  onChangePanOffset: (nextPan: StagePanOffset) => void;
  onCloseMinimap?: () => void;
}

/**
 * Bottom-right `160px` live overview minimap (`StageMinimap`).
 * Displays a real-time ~14fps downsampled thumbnail from `CrispFrameRenderer` alongside the
 * crisp white current-viewport box, supporting immediate click & drag navigation.
 */
export function StageMinimap({
  t,
  metrics,
  minimapCanvasRef,
  onChangePanOffset,
  onCloseMinimap,
}: StageMinimapProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragActiveRef = useRef<boolean>(false);

  const aspect = metrics.frameWidth / Math.max(1, metrics.frameHeight);
  const mapWidth =
    aspect >= 1 ? 160 : Math.min(160, Math.max(68, Math.round(168 * aspect)));
  const mapHeight =
    aspect >= 1 ? Math.min(160, Math.max(52, Math.round(160 / aspect))) : 168;
  const cardWidth = Math.max(120, mapWidth);
  const vpBox = computeMinimapViewportRect(metrics);
  const scalePercent = Math.round(metrics.effectivePhysicalScale * 100);

  const jumpToClientPoint = (clientX: number, clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    onChangePanOffset(minimapNormToPanOffset(nx, ny, metrics));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if ((e.target as HTMLElement | null)?.closest("button")) return;
    dragActiveRef.current = true;
    capturePointerSafe(e.currentTarget, e.pointerId);
    jumpToClientPoint(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!dragActiveRef.current) return;
    jumpToClientPoint(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    dragActiveRef.current = false;
  };

  return (
    <div
      className="kr-kuku-floating-ctl ku-stage-overview"
      {...panelNavigation}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        right: 16,
        bottom: 16,
        width: cardWidth + 2,
        zIndex: 26,
        borderRadius: 10,
        overflow: "hidden",
        background: "var(--card)",
        border: "1px solid var(--border)",
        boxShadow: "var(--shadow-lg)",
        userSelect: "none",
        pointerEvents: "auto",
      }}
    >
      <div
        style={{
          height: 26,
          padding: "0 6px 0 8px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          background: "var(--card)",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          fontWeight: 600,
          color: "var(--foreground)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        <span>
          {t("stage.minimapHeader", { scale: `${scalePercent}%` })}
        </span>
        {onCloseMinimap && (
          <Button variant="ghost" size="icon-xs"
            type="button"
            title={t("stage.minimapHideTitle")}
            aria-label={t("stage.minimapHideTitle")}
            onClick={(e) => {
              e.stopPropagation();
              onCloseMinimap();
            }}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--muted-foreground)",
              fontSize: 11,
              lineHeight: 1,
              padding: "1px 3px",
              cursor: "pointer",
              borderRadius: 4,
            }}
          >
            <X />
          </Button>
        )}
      </div>

      <div
        ref={trackRef}
        role="slider"
        aria-label={t("stage.minimapAriaLabel")}
        aria-valuenow={scalePercent}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          position: "relative",
          width: mapWidth,
          height: mapHeight,
          margin: "0 auto",
          cursor: "crosshair",
          touchAction: "none",
          background: "#0a0a0a",
          overflow: "hidden",
        }}
      >
        <canvas
          ref={minimapCanvasRef}
          style={{
            width: "100%",
            height: "100%",
            display: "block",
            objectFit: "fill",
            pointerEvents: "none",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: `${vpBox.leftPct}%`,
            top: `${vpBox.topPct}%`,
            width: `${vpBox.widthPct}%`,
            height: `${vpBox.heightPct}%`,
            border: "1.6px solid #ffffff",
            borderRadius: 2.5,
            background: "rgb(255 255 255 / .14)",
            boxShadow: "0 0 0 999px rgba(0, 0, 0, 0.42), 0 0 8px rgba(255, 255, 255, 0.35)",
            pointerEvents: "none",
          }}
        />
      </div>
    </div>
  );
}

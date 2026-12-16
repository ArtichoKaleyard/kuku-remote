import { Mouse, X } from "lucide-react";
import { touchMetrics } from "../utils/mobileMouseGestures";
import { Button } from "@/components/ui/button";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  capturePointerSafe,
  setMobileGestureExclusionRect,
  triggerHapticSafe,
} from "../api/remote";
import type { ViewportTransform } from "../utils/kukuDesktopInput";
import {
  CROSS_PAD_SIZE_PX,
  CURSOR_TIP_OFFSET_X_PX,
  CURSOR_TIP_OFFSET_Y_PX,
  MOUSE_BODY_HEIGHT_PX,
  MOUSE_BODY_WIDTH_PX,
  SILENT_FAB_SIZE_PX,
  clampExpandedMousePos,
  clampMousePanelPos,
  clampMouseToVideo,
  clampSilentButtonPos,
  computePalmQuickDragDelta,
  computeToggleMoveDelta,
  computeVirtualMouseEdgePan,
  computeWheelCrossVector,
  expandedMousePosToRatio,
  loadTouchVirtualMouseLayout,
  ratioToExpandedMousePos,
  ratioToSilentButtonPos,
  resolveCursorTipRemoteNorm,
  saveTouchVirtualMouseLayout,
  silentButtonPosToRatio,
  type TouchVirtualMouseSavedLayout,
  type VirtualMouseContainerBounds,
  type WheelCrossVector,
} from "../utils/touchVirtualMouseEngine";

export type TouchVirtualMouseMode = "silent" | "expanded" | "wheel_cross";

export interface TouchVirtualMouseOverlayProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  visible: boolean;
  isLandscapeStage: boolean;
  cssRotated90: boolean | 0 | 90 | -90;
  pointerSpeed: number;
  bottomObstaclePx?: number;
  stageWrapRef: RefObject<HTMLDivElement | null>;
  stageBoxRef: RefObject<HTMLDivElement | null>;
  viewportLiveRef: RefObject<ViewportTransform>;
  onApplyEdgeViewportPan?: (nextVp: ViewportTransform, commitState?: boolean) => void;
  onPointerEvent: (buttonsMask: number, normX: number, normY: number) => void;
  onWheelDelta2D: (dx: number, dy: number) => void;
  backInterceptorRef?: MutableRefObject<(() => boolean) | null>;
}

const TOUCH_LOCK_STYLE: CSSProperties = {
  touchAction: "none",
  WebkitTouchCallout: "none",
  WebkitUserSelect: "none",
  userSelect: "none",
};

// Ergonomic mouse body contour inside 104x120: top dome rx~45, bottom palm contour rx~31.
const MOUSE_BODY_PATH =
  "M 46 1 H 58 C 82.8 1 103 21.2 103 46 V 88 C 103 105.1 89.1 119 72 119 H 32 C 14.9 119 1 105.1 1 88 V 46 C 1 21.2 21.2 1 46 1 Z";

// Symmetric 132x132 rounded 4-way cross path with 13px outer corners and 7px concave inner fillets.
const WHEEL_CROSS_PATH =
  "M 56 4 H 76 A 13 13 0 0 1 89 17 V 36 A 7 7 0 0 0 96 43 H 115 A 13 13 0 0 1 128 56 V 76 A 13 13 0 0 1 115 89 H 96 A 7 7 0 0 0 89 96 V 115 A 13 13 0 0 1 76 128 H 56 A 13 13 0 0 1 43 115 V 96 A 7 7 0 0 0 36 89 H 17 A 13 13 0 0 1 4 76 V 56 A 13 13 0 0 1 17 43 H 36 A 7 7 0 0 0 43 36 V 17 A 13 13 0 0 1 56 4 Z";

function clearAndroidGestureExclusion(): void {
  setMobileGestureExclusionRect(null);
}

function updateAndroidGestureExclusionForElement(el: HTMLElement | null): void {
  if (typeof window === "undefined" || !el) return;
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = 12;
    setMobileGestureExclusionRect({
      left: Math.max(0, Math.round(rect.left - pad)),
      top: Math.max(0, Math.round(rect.top - pad)),
      width: Math.round(rect.width + pad * 2),
      height: Math.round(rect.height + pad * 2),
    });
  } catch {
    // Ignore WebView measurement errors.
  }
}

function SplitWingPointerGraphic({
  showMoveCross,
  leftPressed,
  rightPressed,
}: {
  showMoveCross: boolean;
  leftPressed: boolean;
  rightPressed: boolean;
}) {
  if (showMoveCross) {
    // Fig. 4: Crisp #a3a3a3 4-directional move cross centered near the top-left pointer anchor.
    return (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        aria-hidden="true"
        style={{
          position: "absolute",
          left: CURSOR_TIP_OFFSET_X_PX - 4,
          top: CURSOR_TIP_OFFSET_Y_PX - 3,
          zIndex: 2,
          pointerEvents: "none",
          filter: "drop-shadow(0 1.5px 2.5px rgba(0, 0, 0, 0.48))",
        }}
      >
        <path
          d="M12 1.8 L16.2 6.2 H13.6 V10.4 H17.8 V7.8 L22.2 12 L17.8 16.2 V13.6 H13.6 V17.8 H16.2 L12 22.2 L7.8 17.8 H10.4 V13.6 H6.2 V16.2 L1.8 12 L6.2 7.8 V10.4 H10.4 V6.2 H7.8 Z"
          fill="#a3a3a3"
          stroke="#404040"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Fig. 3 / Fig. 5 / Fig. 7 / Fig. 8: Split-Wing Cursor Arrow whose exact apex (2, 2)
  // sits at (CURSOR_TIP_OFFSET_X_PX, CURSOR_TIP_OFFSET_Y_PX) = (-26, -2).
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{
        position: "absolute",
        left: CURSOR_TIP_OFFSET_X_PX - 2,
        top: CURSOR_TIP_OFFSET_Y_PX - 2,
        zIndex: 2,
        pointerEvents: "none",
        filter: "drop-shadow(0 1.5px 2.6px rgba(0, 0, 0, 0.50))",
      }}
    >
      {/* Left wing along central spine: fills #a3a3a3 when Left Button is held (Fig. 8) */}
      <path
        d="M 2 2 L 3.4 21.4 L 10.5 15.0 Z"
        fill={leftPressed ? "#a3a3a3" : "#FFFFFF"}
      />
      {/* Right wing along central spine: fills #a3a3a3 when Right Button is held (Fig. 7) */}
      <path
        d="M 2 2 L 10.5 15.0 L 20.2 11.4 Z"
        fill={rightPressed ? "#a3a3a3" : "#FFFFFF"}
      />
      {/* Spine & outer contour so both wings remain crisp on pure white and pure black remote desktops */}
      <line
        x1="2"
        y1="2"
        x2="10.5"
        y2="15.0"
        stroke="#737373"
        strokeWidth="1.05"
        strokeLinecap="round"
      />
      <path
        d="M 2 2 L 3.4 21.4 L 10.5 15.0 L 20.2 11.4 Z"
        fill="none"
        stroke="#404040"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type WheelPhase =
  | "idle"
  | "pill_pending"
  | "pill_vertical_slide"
  | "cross_hold_slide"
  | "cross_latched_puck"
  | "cross_latched_arm";

export function TouchVirtualMouseOverlay({
  t,
  visible,
  isLandscapeStage,
  cssRotated90,
  pointerSpeed,
  bottomObstaclePx = 0,
  stageWrapRef,
  stageBoxRef,
  viewportLiveRef,
  onApplyEdgeViewportPan,
  onPointerEvent,
  onWheelDelta2D,
  backInterceptorRef,
}: TouchVirtualMouseOverlayProps) {
  const clipPathId = `kr-vmouse-body-${useId().replace(/:/g, "")}`;
  const [mode, setMode] = useState<TouchVirtualMouseMode>("silent");
  const [silentDragging, setSilentDragging] = useState(false);
  const [toggleActive, setToggleActive] = useState(false);
  const [palmActive, setPalmActive] = useState(false);
  const [pressedMask, setPressedMask] = useState(0);
  const [wheelPillActive, setWheelPillActive] = useState(false);
  const [crossHighlightMask, setCrossHighlightMask] = useState<number>(0);
  const [crossOffset, setCrossOffset] = useState<{ left: number; top: number }>({
    left: (MOUSE_BODY_WIDTH_PX - CROSS_PAD_SIZE_PX) / 2,
    top: (MOUSE_BODY_HEIGHT_PX - CROSS_PAD_SIZE_PX) / 2,
  });

  const modeRef = useRef<TouchVirtualMouseMode>("silent");
  modeRef.current = mode;

  const layoutRef = useRef<TouchVirtualMouseSavedLayout>(loadTouchVirtualMouseLayout());
  const safeProbeRef = useRef<HTMLDivElement | null>(null);
  const silentDomRef = useRef<HTMLButtonElement | null>(null);
  const activeClusterDomRef = useRef<HTMLDivElement | null>(null);
  const panelDomRef = useRef<HTMLDivElement | null>(null);
  const wheelPillDomRef = useRef<HTMLDivElement | null>(null);
  const crossDomRef = useRef<HTMLDivElement | null>(null);
  const crossPuckDomRef = useRef<HTMLDivElement | null>(null);

  const silentPosRef = useRef<{ leftPx: number; topPx: number }>({ leftPx: 300, topPx: 260 });
  const mousePosRef = useRef<{ leftPx: number; topPx: number }>({ leftPx: 220, topPx: 240 });
  const heldButtonsMaskRef = useRef<number>(0);
  const lastNormRef = useRef<{ nx: number; ny: number }>({ nx: 0.5, ny: 0.5 });
  const didEdgePanDuringDragRef = useRef<boolean>(false);
  const lastExclusionSyncMsRef = useRef<number>(0);
  const wheelRafIdRef = useRef<number | null>(null);
  const wheelLastFrameMsRef = useRef<number>(0);
  const collapsedViaPointerRef = useRef<boolean>(false);

  const silentGestureRef = useRef<{
    active: boolean;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startTop: number;
    startTime: number;
    repositioning: boolean;
    timerId: number | null;
  }>({
    active: false,
    pointerId: -1,
    startClientX: 0,
    startClientY: 0,
    startLeft: 0,
    startTop: 0,
    startTime: 0,
    repositioning: false,
    timerId: null,
  });

  const toggleGestureRef = useRef<{
    active: boolean;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    dragging: boolean;
    longReady: boolean;
    timerId: number | null;
  }>({
    active: false,
    pointerId: -1,
    startClientX: 0,
    startClientY: 0,
    lastClientX: 0,
    lastClientY: 0,
    dragging: false,
    longReady: false,
    timerId: null,
  });

  const collapseBtnGestureRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
  });

  const bodyContacts = useRef(
    new Map<
      number,
      {
        mask: number;
        x: number;
        y: number;
        startX: number;
        startY: number;
        dragging: boolean;
        slop: number;
      }
    >()
  );
  const driver = useRef<number | null>(null);
  const edgeTimer = useRef<number | undefined>(undefined);
  const edgeStep = useRef({ x: 0, y: 0 });

  const wheelGestureRef = useRef<{
    active: boolean;
    pointerId: number;
    phase: WheelPhase;
    originClientX: number;
    originClientY: number;
    lastClientX: number;
    lastClientY: number;
    armBaseLocalX: number;
    armBaseLocalY: number;
    didSlide: boolean;
    timerId: number | null;
  }>({
    active: false,
    pointerId: -1,
    phase: "idle",
    originClientX: 0,
    originClientY: 0,
    lastClientX: 0,
    lastClientY: 0,
    armBaseLocalX: 0,
    armBaseLocalY: 0,
    didSlide: false,
    timerId: null,
  });
  const crossVecRef = useRef<WheelCrossVector>({
    puckX: 0,
    puckY: 0,
    wheelDx: 0,
    wheelDy: 0,
    activeDir: null,
  });

  const onWheelDelta2DRef = useRef(onWheelDelta2D);
  onWheelDelta2DRef.current = onWheelDelta2D;
  const onPointerEventRef = useRef(onPointerEvent);
  onPointerEventRef.current = onPointerEvent;
  const onApplyEdgeViewportPanRef = useRef(onApplyEdgeViewportPan);
  onApplyEdgeViewportPanRef.current = onApplyEdgeViewportPan;

  const orientKey = isLandscapeStage ? "landscape" : "portrait";

  const readContainerBounds = useCallback((): VirtualMouseContainerBounds => {
    const isCssRot = cssRotated90 === 90 || cssRotated90 === -90 || cssRotated90 === true;
    const wrapEl = stageWrapRef.current;
    let wrapWidth = 390;
    let wrapHeight = 844;
    if (wrapEl) {
      if (wrapEl.clientWidth > 0 && wrapEl.clientHeight > 0) {
        wrapWidth = wrapEl.clientWidth;
        wrapHeight = wrapEl.clientHeight;
      } else {
        const r = wrapEl.getBoundingClientRect();
        wrapWidth = Math.max(1, isCssRot ? r.height : r.width);
        wrapHeight = Math.max(1, isCssRot ? r.width : r.height);
      }
    } else if (typeof window !== "undefined") {
      wrapWidth = Math.max(1, isCssRot ? window.innerHeight : window.innerWidth);
      wrapHeight = Math.max(1, isCssRot ? window.innerWidth : window.innerHeight);
    }

    let safeTop = 0;
    let safeRight = 0;
    let safeBottom = 0;
    let safeLeft = 0;
    const probeEl = safeProbeRef.current;
    if (probeEl && typeof window !== "undefined") {
      const cs = window.getComputedStyle(probeEl);
      safeTop = parseFloat(cs.paddingTop) || 0;
      safeRight = parseFloat(cs.paddingRight) || 0;
      safeBottom = parseFloat(cs.paddingBottom) || 0;
      safeLeft = parseFloat(cs.paddingLeft) || 0;
    }

    let rightRailWidth = isLandscapeStage ? 68 : 0;
    let bottomBarHeight = isLandscapeStage ? 0 : 54;
    if (typeof document !== "undefined") {
      const stageMain =
        wrapEl?.closest(".kr-stage-main") ?? document.querySelector(".kr-stage-main");
      const barEl = stageMain?.querySelector(".kr-kuku-bottom-bar");
      if (!barEl || barEl.classList.contains("auto-hidden")) {
        rightRailWidth = isLandscapeStage ? 28 : 0;
        bottomBarHeight = isLandscapeStage ? 0 : 8;
      }
    }
    if (bottomObstaclePx > 0) {
      bottomBarHeight = Math.max(bottomBarHeight, Math.round(bottomObstaclePx));
      if (isLandscapeStage) {
        rightRailWidth = Math.min(rightRailWidth, 12);
      }
    }

    return {
      wrapWidth,
      wrapHeight,
      safeLeft,
      safeTop,
      safeRight,
      safeBottom,
      rightRailWidth,
      bottomBarHeight,
    };
  }, [stageWrapRef, cssRotated90, isLandscapeStage, bottomObstaclePx]);

  const syncDomTransforms = useCallback((bounds: VirtualMouseContainerBounds) => {
    if (silentDomRef.current) {
      const p = silentPosRef.current;
      silentDomRef.current.style.transform = `translate3d(${p.leftPx}px, ${p.topPx}px, 0)`;
    }
    if (activeClusterDomRef.current) {
      const p = mousePosRef.current;
      activeClusterDomRef.current.style.transform = `translate3d(${p.leftPx}px, ${p.topPx}px, 0)`;
      if (panelDomRef.current) {
        const panel = clampMousePanelPos(p.leftPx, p.topPx, bounds);
        panelDomRef.current.style.transform =
          `translate3d(${panel.leftPx - p.leftPx}px, ${panel.topPx - p.topPx}px, 0)`;
      }
    }
  }, []);

  const computeClampedCrossOffset = useCallback(
    (
      bodyLeft: number,
      bodyTop: number,
      bounds: VirtualMouseContainerBounds
    ): { left: number; top: number } => {
      const idealWrapLeft =
        bodyLeft + (MOUSE_BODY_WIDTH_PX - CROSS_PAD_SIZE_PX) / 2;
      const idealWrapTop =
        bodyTop + (MOUSE_BODY_HEIGHT_PX - CROSS_PAD_SIZE_PX) / 2;
      const minWrapLeft = Math.max(4, bounds.safeLeft + 4);
      const maxWrapLeft = Math.max(
        minWrapLeft,
        bounds.wrapWidth -
          bounds.safeRight -
          bounds.rightRailWidth -
          CROSS_PAD_SIZE_PX -
          4
      );
      const minWrapTop = Math.max(4, bounds.safeTop + 4);
      const maxWrapTop = Math.max(
        minWrapTop,
        bounds.wrapHeight -
          bounds.safeBottom -
          bounds.bottomBarHeight -
          CROSS_PAD_SIZE_PX -
          4
      );
      const clampedWrapLeft = Math.min(
        maxWrapLeft,
        Math.max(minWrapLeft, idealWrapLeft)
      );
      const clampedWrapTop = Math.min(
        maxWrapTop,
        Math.max(minWrapTop, idealWrapTop)
      );
      return {
        left: clampedWrapLeft - bodyLeft,
        top: clampedWrapTop - bodyTop,
      };
    },
    []
  );

  const syncAndroidExclusionNow = useCallback(
    (force = false) => {
      if (!visible) {
        clearAndroidGestureExclusion();
        return;
      }
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (!force && now - lastExclusionSyncMsRef.current < 70) return;
      lastExclusionSyncMsRef.current = now;

      const activeEl =
        modeRef.current === "silent"
          ? silentDomRef.current
          : modeRef.current === "wheel_cross"
          ? crossDomRef.current ?? activeClusterDomRef.current
          : panelDomRef.current ?? activeClusterDomRef.current;
      updateAndroidGestureExclusionForElement(activeEl);
    },
    [visible]
  );

  const projectCurrentTipNorm = useCallback(
    (): { nx: number; ny: number } => {
      const wrapEl = stageWrapRef.current;
      const stageEl = stageBoxRef.current ?? wrapEl;
      if (!wrapEl || !stageEl) {
        return lastNormRef.current;
      }
      const wrapRect = wrapEl.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      const norm = resolveCursorTipRemoteNorm(
        mousePosRef.current.leftPx,
        mousePosRef.current.topPx,
        wrapRect,
        stageRect,
        viewportLiveRef.current,
        cssRotated90
      );
      lastNormRef.current = norm;
      return norm;
    },
    [stageWrapRef, stageBoxRef, viewportLiveRef, cssRotated90]
  );

  const saveCurrentSilentRatio = useCallback(() => {
    const bounds = readContainerBounds();
    const ratio = silentButtonPosToRatio(
      silentPosRef.current.leftPx,
      silentPosRef.current.topPx,
      bounds
    );
    const nextLayout: TouchVirtualMouseSavedLayout = {
      ...layoutRef.current,
      [orientKey]: {
        ...layoutRef.current[orientKey],
        silent: ratio,
      },
    };
    layoutRef.current = nextLayout;
    saveTouchVirtualMouseLayout(nextLayout);
  }, [readContainerBounds, orientKey]);

  const saveCurrentExpandedRatio = useCallback(() => {
    const bounds = readContainerBounds();
    const ratio = expandedMousePosToRatio(
      mousePosRef.current.leftPx,
      mousePosRef.current.topPx,
      bounds
    );
    const nextLayout: TouchVirtualMouseSavedLayout = {
      ...layoutRef.current,
      [orientKey]: {
        ...layoutRef.current[orientKey],
        expanded: ratio,
      },
    };
    layoutRef.current = nextLayout;
    saveTouchVirtualMouseLayout(nextLayout);
  }, [readContainerBounds, orientKey]);

  const stopEdge = useCallback(() => {
    window.clearTimeout(edgeTimer.current);
    edgeTimer.current = undefined;
    edgeStep.current = { x: 0, y: 0 };
  }, []);

  const stopWheelRafLoop = useCallback(() => {
    if (wheelRafIdRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(wheelRafIdRef.current);
      wheelRafIdRef.current = null;
    }
    wheelLastFrameMsRef.current = 0;
    crossVecRef.current = {
      puckX: 0,
      puckY: 0,
      wheelDx: 0,
      wheelDy: 0,
      activeDir: null,
    };
    if (crossPuckDomRef.current) {
      crossPuckDomRef.current.style.transform = "translate3d(0px, 0px, 0)";
    }
    setCrossHighlightMask(0);
  }, []);

  const ensureWheelRafLoop = useCallback(() => {
    if (wheelRafIdRef.current !== null || typeof window === "undefined") return;
    const step = (nowMs: number) => {
      const vec = crossVecRef.current;
      if (modeRef.current !== "wheel_cross" || !vec.activeDir) {
        wheelRafIdRef.current = null;
        wheelLastFrameMsRef.current = 0;
        return;
      }
      const prevMs = wheelLastFrameMsRef.current;
      wheelLastFrameMsRef.current = nowMs;
      const dtMs = prevMs > 0 ? Math.min(48, Math.max(4, nowMs - prevMs)) : 16.67;
      const dtScale = dtMs / 16.67;
      const dx = vec.wheelDx * dtScale;
      const dy = vec.wheelDy * dtScale;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
        onWheelDelta2DRef.current(dx, dy);
      }
      wheelRafIdRef.current = window.requestAnimationFrame(step);
    };
    wheelLastFrameMsRef.current = 0;
    wheelRafIdRef.current = window.requestAnimationFrame(step);
  }, []);

  const applyCrossDeflection = useCallback(
    (vec: WheelCrossVector) => {
      crossVecRef.current = vec;
      if (crossPuckDomRef.current) {
        crossPuckDomRef.current.style.transform = `translate3d(${vec.puckX}px, ${vec.puckY}px, 0)`;
      }
      let mask = 0;
      if (vec.activeDir === "up") mask = 1;
      else if (vec.activeDir === "down") mask = 2;
      else if (vec.activeDir === "left") mask = 4;
      else if (vec.activeDir === "right") mask = 8;
      setCrossHighlightMask((prev) => (prev === mask ? prev : mask));
      if (vec.activeDir) {
        ensureWheelRafLoop();
      }
    },
    [ensureWheelRafLoop]
  );

  const releaseAllActiveInteractions = useCallback(() => {
    stopEdge();
    stopWheelRafLoop();

    const silent = silentGestureRef.current;
    if (silent.timerId !== null) window.clearTimeout(silent.timerId);
    silent.timerId = null;
    silent.active = false;
    silent.repositioning = false;

    const toggle = toggleGestureRef.current;
    if (toggle.timerId !== null) window.clearTimeout(toggle.timerId);
    toggle.timerId = null;
    toggle.active = false;
    toggle.dragging = false;
    toggle.longReady = false;

    const wg = wheelGestureRef.current;
    if (wg.timerId !== null) window.clearTimeout(wg.timerId);
    wg.timerId = null;
    wg.active = false;
    wg.phase = "idle";
    if (modeRef.current === "wheel_cross") {
      setMode("expanded");
    }

    collapseBtnGestureRef.current.active = false;
    bodyContacts.current.clear();
    driver.current = null;

    if (heldButtonsMaskRef.current !== 0) {
      heldButtonsMaskRef.current = 0;
      const { nx, ny } = lastNormRef.current;
      onPointerEventRef.current(0, nx, ny);
    }
    if (didEdgePanDuringDragRef.current) {
      onApplyEdgeViewportPanRef.current?.(viewportLiveRef.current, true);
      didEdgePanDuringDragRef.current = false;
    }

    setSilentDragging(false);
    setToggleActive(false);
    setPalmActive(false);
    setPressedMask(0);
    setWheelPillActive(false);
  }, [stopEdge, stopWheelRafLoop, viewportLiveRef]);

  const applyMouseTranslation = useCallback(
    function translate(dx: number, dy: number) {
      const wrapEl = stageWrapRef.current;
      const stageEl = stageBoxRef.current ?? wrapEl;
      if (!wrapEl || !stageEl || modeRef.current !== "expanded") {
        stopEdge();
        return;
      }
      const bounds = readContainerBounds();
      const wrapRect = wrapEl.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      if (!stageRect.width || !stageRect.height || !wrapRect.width || !wrapRect.height) {
        stopEdge();
        return;
      }
      const viewport = viewportLiveRef.current;
      const tipBounds =
        bottomObstaclePx > bounds.safeBottom ? { ...bounds, safeBottom: bottomObstaclePx } : bounds;
      const geometry = { viewport, bounds: tipBounds, wrapRect, stageRect, cssRotated90 };
      const bodyLeftPx = mousePosRef.current.leftPx + dx;
      const bodyTopPx = mousePosRef.current.topPx + dy;
      const panel = clampMousePanelPos(bodyLeftPx, bodyTopPx, bounds);
      const overflow = (d: number, excess: number) =>
        d > 0 ? Math.min(d, Math.max(0, excess)) : Math.max(d, Math.min(0, excess));
      const overflowDxPx = overflow(dx, bodyLeftPx - panel.leftPx);
      const overflowDyPx = overflow(dy, bodyTopPx - panel.topPx);
      const next =
        bottomObstaclePx > 0 && viewport.zoom <= 1.005
          ? viewport
          : computeVirtualMouseEdgePan({
              ...geometry,
              bodyLeftPx,
              bodyTopPx,
              overflowDxPx,
              overflowDyPx,
            });
      const movedX = Math.abs(next.panX - viewport.panX) > 1e-7;
      const movedY = Math.abs(next.panY - viewport.panY) > 1e-7;
      if (movedX || movedY) {
        didEdgePanDuringDragRef.current = next.zoom > 1.005;
        onApplyEdgeViewportPanRef.current?.(next, next.zoom <= 1.005);
      }
      const width = cssRotated90 ? stageRect.height : stageRect.width;
      const height = cssRotated90 ? stageRect.width : stageRect.height;
      const pos = clampMouseToVideo({
        ...geometry,
        viewport: next,
        bodyLeftPx: bodyLeftPx + (next.panX - viewport.panX) * width * next.zoom,
        bodyTopPx: bodyTopPx + (next.panY - viewport.panY) * height * next.zoom,
      });
      mousePosRef.current = pos;
      syncDomTransforms(bounds);
      const norm = resolveCursorTipRemoteNorm(
        pos.leftPx,
        pos.topPx,
        wrapRect,
        stageRect,
        next,
        cssRotated90
      );
      lastNormRef.current = norm;
      onPointerEventRef.current(heldButtonsMaskRef.current, norm.nx, norm.ny);
      syncAndroidExclusionNow(false);

      if (driver.current === null || next.zoom <= 1.005 || (!movedX && !movedY)) {
        stopEdge();
        return;
      }
      const step = 10 / (window.devicePixelRatio || 1);
      edgeStep.current = {
        x: movedX ? Math.sign(overflowDxPx) * step : 0,
        y: movedY ? Math.sign(overflowDyPx) * step : 0,
      };
      if (edgeTimer.current === undefined) {
        edgeTimer.current = window.setTimeout(() => {
          edgeTimer.current = undefined;
          if (driver.current !== null) translate(edgeStep.current.x, edgeStep.current.y);
        }, 50);
      }
    },
    [
      readContainerBounds,
      stageWrapRef,
      stageBoxRef,
      viewportLiveRef,
      cssRotated90,
      bottomObstaclePx,
      syncAndroidExclusionNow,
      syncDomTransforms,
      stopEdge,
    ]
  );

  const collapseToSilent = useCallback(() => {
    releaseAllActiveInteractions();
    setMode("silent");
    triggerHapticSafe("light");
  }, [releaseAllActiveInteractions]);

  const expandFromSilent = useCallback(() => {
    const bounds = readContainerBounds();
    const expPos = ratioToExpandedMousePos(layoutRef.current[orientKey].expanded, bounds);
    mousePosRef.current = expPos;
    setMode("expanded");
    triggerHapticSafe("light");
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const norm = projectCurrentTipNorm();
        onPointerEventRef.current(0, norm.nx, norm.ny);
        syncAndroidExclusionNow(true);
      });
    }
  }, [readContainerBounds, orientKey, projectCurrentTipNorm, syncAndroidExclusionNow]);

  useLayoutEffect(() => {
    if (!visible) return;
    const bounds = readContainerBounds();
    silentPosRef.current = ratioToSilentButtonPos(
      layoutRef.current[orientKey].silent,
      bounds
    );
    mousePosRef.current = ratioToExpandedMousePos(
      layoutRef.current[orientKey].expanded,
      bounds
    );
    setCrossOffset(
      computeClampedCrossOffset(
        mousePosRef.current.leftPx,
        mousePosRef.current.topPx,
        bounds
      )
    );
    syncDomTransforms(bounds);
    syncAndroidExclusionNow(true);
  }, [
    visible,
    orientKey,
    cssRotated90,
    readContainerBounds,
    computeClampedCrossOffset,
    syncDomTransforms,
    syncAndroidExclusionNow,
  ]);

  useLayoutEffect(() => {
    if (!visible) {
      clearAndroidGestureExclusion();
      return;
    }
    if (mode === "expanded" && !bodyContacts.current.size && !toggleGestureRef.current.active) {
      applyMouseTranslation(0, 0);
    }
    const bounds = readContainerBounds();
    if (mode === "wheel_cross") {
      setCrossOffset(
        computeClampedCrossOffset(
          mousePosRef.current.leftPx,
          mousePosRef.current.topPx,
          bounds
        )
      );
    }
    syncDomTransforms(bounds);
    syncAndroidExclusionNow(true);
  }, [
    visible,
    mode,
    applyMouseTranslation,
    readContainerBounds,
    computeClampedCrossOffset,
    syncDomTransforms,
    syncAndroidExclusionNow,
  ]);

  useEffect(() => {
    if (!visible || typeof window === "undefined") return;
    const reclamp = () => {
      if (
        bodyContacts.current.size ||
        wheelGestureRef.current.active ||
        toggleGestureRef.current.active
      ) {
        releaseAllActiveInteractions();
      }
      const bounds = readContainerBounds();
      silentPosRef.current = clampSilentButtonPos(
        silentPosRef.current.leftPx,
        silentPosRef.current.topPx,
        bounds
      );
      mousePosRef.current = clampExpandedMousePos(
        mousePosRef.current.leftPx,
        mousePosRef.current.topPx,
        bounds
      );
      if (modeRef.current === "wheel_cross") {
        setCrossOffset(
          computeClampedCrossOffset(
            mousePosRef.current.leftPx,
            mousePosRef.current.topPx,
            bounds
          )
        );
      }
      syncDomTransforms(bounds);
      syncAndroidExclusionNow(true);
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && stageWrapRef.current) {
      ro = new ResizeObserver(reclamp);
      ro.observe(stageWrapRef.current);
    }
    const onOhosEvent = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          event?: string;
          type?: string;
          payload?: { foreground?: boolean };
        }>
      ).detail;
      const evName = detail?.event ?? detail?.type;
      if (evName === "ohos-window-metrics") {
        reclamp();
      }
    };
    window.addEventListener("resize", reclamp, { passive: true });
    window.addEventListener("kuku:ohos-event", onOhosEvent);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", reclamp);
      window.removeEventListener("kuku:ohos-event", onOhosEvent);
    };
  }, [
    visible,
    stageWrapRef,
    releaseAllActiveInteractions,
    readContainerBounds,
    computeClampedCrossOffset,
    syncDomTransforms,
    syncAndroidExclusionNow,
  ]);

  useLayoutEffect(() => {
    if (!visible) {
      releaseAllActiveInteractions();
      clearAndroidGestureExclusion();
      return;
    }
    if (typeof window === "undefined") return;

    const handleBlurOrPip = () => {
      releaseAllActiveInteractions();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        releaseAllActiveInteractions();
      }
    };
    const handleOhosLifecycle = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          event?: string;
          type?: string;
          foreground?: boolean;
          payload?: { foreground?: boolean };
        }>
      ).detail;
      const evName = detail?.event ?? detail?.type;
      if (
        evName === "ohos-app-lifecycle" &&
        (detail?.payload?.foreground === false || detail?.foreground === false)
      ) {
        releaseAllActiveInteractions();
      }
    };

    window.addEventListener("blur", handleBlurOrPip);
    window.addEventListener("pagehide", handleBlurOrPip);
    window.addEventListener("kuku-system-pip", handleBlurOrPip);
    window.addEventListener("kuku:ohos-event", handleOhosLifecycle);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("blur", handleBlurOrPip);
      window.removeEventListener("pagehide", handleBlurOrPip);
      window.removeEventListener("kuku-system-pip", handleBlurOrPip);
      window.removeEventListener("kuku:ohos-event", handleOhosLifecycle);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      releaseAllActiveInteractions();
      clearAndroidGestureExclusion();
    };
  }, [visible, releaseAllActiveInteractions]);

  useEffect(() => {
    if (!backInterceptorRef || !visible || mode !== "wheel_cross") return;
    backInterceptorRef.current = () => {
      stopWheelRafLoop();
      const wg = wheelGestureRef.current;
      if (wg.timerId !== null) window.clearTimeout(wg.timerId);
      wg.timerId = null;
      wg.active = false;
      wg.phase = "idle";
      setMode("expanded");
      triggerHapticSafe("light");
      return true;
    };
    return () => {
      backInterceptorRef.current = null;
    };
  }, [visible, mode, backInterceptorRef, stopWheelRafLoop]);

  if (!visible) {
    return null;
  }

  // --- Fig. 2: Silent Circular Button Gesture Handlers ---
  const handleSilentPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (silentGestureRef.current.active) return;
    e.preventDefault();
    capturePointerSafe(e.currentTarget, e.pointerId);
    if (silentGestureRef.current.timerId !== null) {
      window.clearTimeout(silentGestureRef.current.timerId);
    }
    const timerId = window.setTimeout(() => {
      if (!silentGestureRef.current.active) return;
      silentGestureRef.current.repositioning = true;
      setSilentDragging(true);
      triggerHapticSafe("medium");
    }, 220);

    silentGestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft: silentPosRef.current.leftPx,
      startTop: silentPosRef.current.topPx,
      startTime: performance.now(),
      repositioning: false,
      timerId,
    };
  };

  const handleSilentPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const g = silentGestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    const delta = computeToggleMoveDelta(
      e.clientX - g.startClientX,
      e.clientY - g.startClientY,
      cssRotated90
    );
    const dist = Math.hypot(delta.dx, delta.dy);
    if (!g.repositioning && dist >= 8) {
      if (g.timerId !== null) {
        window.clearTimeout(g.timerId);
        g.timerId = null;
      }
      g.repositioning = true;
      setSilentDragging(true);
      triggerHapticSafe("light");
    }
    if (g.repositioning) {
      const bounds = readContainerBounds();
      const clamped = clampSilentButtonPos(
        g.startLeft + delta.dx,
        g.startTop + delta.dy,
        bounds
      );
      silentPosRef.current = clamped;
      if (silentDomRef.current) {
        silentDomRef.current.style.transform = `translate3d(${clamped.leftPx}px, ${clamped.topPx}px, 0)`;
      }
      syncAndroidExclusionNow(false);
    }
  };

  const handleSilentPointerEnd = (
    e: ReactPointerEvent<HTMLButtonElement>,
    cancelled: boolean
  ) => {
    e.stopPropagation();
    const g = silentGestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    if (g.timerId !== null) {
      window.clearTimeout(g.timerId);
      g.timerId = null;
    }
    const elapsed = performance.now() - g.startTime;
    const delta = computeToggleMoveDelta(
      e.clientX - g.startClientX,
      e.clientY - g.startClientY,
      cssRotated90
    );
    const dist = Math.hypot(delta.dx, delta.dy);
    const wasRepositioning = g.repositioning;
    g.active = false;
    g.repositioning = false;
    setSilentDragging(false);

    if (cancelled) return;
    if (wasRepositioning) {
      saveCurrentSilentRatio();
      syncAndroidExclusionNow(true);
    } else if (dist < 8 && elapsed < 240) {
      expandFromSilent();
    }
  };

  // Multi-finger body interaction: Left (0x01), Right (0x02), and Palm 0ms quick-drag (0x00).
  const bodyDown = (e: ReactPointerEvent<HTMLDivElement>, mask: number) => {
    e.stopPropagation();
    e.preventDefault();
    if (wheelGestureRef.current.active || bodyContacts.current.has(e.pointerId)) return;
    capturePointerSafe(e.currentTarget, e.pointerId);
    stopEdge();
    bodyContacts.current.set(e.pointerId, {
      mask,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      slop: touchMetrics().slop,
      dragging: mask === 0,
    });
    if (!mask || driver.current === null) driver.current = e.pointerId;
    if (mask) {
      heldButtonsMaskRef.current |= mask;
      setPressedMask(heldButtonsMaskRef.current);
      triggerHapticSafe("light");
      const norm = projectCurrentTipNorm();
      onPointerEvent(heldButtonsMaskRef.current, norm.nx, norm.ny);
    } else {
      setPalmActive(true);
    }
  };

  const bodyMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const c = bodyContacts.current.get(e.pointerId);
    if (!c) return;
    const { dx, dy } = computePalmQuickDragDelta(
      e.clientX - c.x,
      e.clientY - c.y,
      pointerSpeed,
      cssRotated90
    );
    c.x = e.clientX;
    c.y = e.clientY;
    if (driver.current !== e.pointerId) return;
    if (!c.dragging) {
      if (Math.hypot(c.x - c.startX, c.y - c.startY) > c.slop) c.dragging = true;
      return;
    }
    if (dx || dy) applyMouseTranslation(dx, dy);
  };

  const bodyEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const contacts = bodyContacts.current;
    const c = contacts.get(e.pointerId);
    if (!c) return;
    if (e.type === "pointercancel" || e.type === "lostpointercapture") {
      releaseAllActiveInteractions();
      return;
    }
    contacts.delete(e.pointerId);
    if (driver.current === e.pointerId) {
      stopEdge();
      driver.current = contacts.keys().next().value ?? null;
      const successor = driver.current !== null && contacts.get(driver.current);
      if (successor) {
        successor.startX = successor.x;
        successor.startY = successor.y;
        successor.dragging = true;
      }
    }
    let buttons = 0;
    let palm = false;
    for (const active of contacts.values()) {
      buttons |= active.mask;
      if (!active.mask) palm = true;
    }
    if (c.mask && c.dragging && palm) {
      const next = [...contacts.values()].find((active) => !active.mask);
      if (next) {
        next.mask = c.mask;
        buttons |= c.mask;
      }
    }
    setPalmActive(palm);
    if (buttons !== heldButtonsMaskRef.current) {
      heldButtonsMaskRef.current = buttons;
      setPressedMask(buttons);
      const norm = projectCurrentTipNorm();
      onPointerEvent(buttons, norm.nx, norm.ny);
    }
    if (!contacts.size) {
      saveCurrentExpandedRatio();
      if (didEdgePanDuringDragRef.current) {
        didEdgePanDuringDragRef.current = false;
        onApplyEdgeViewportPanRef.current?.(viewportLiveRef.current, true);
      }
      syncAndroidExclusionNow(true);
    }
  };

  const bodyEvents = (mask: number) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => bodyDown(e, mask),
    onPointerMove: bodyMove,
    onPointerUp: bodyEnd,
    onPointerCancel: bodyEnd,
    onLostPointerCapture: bodyEnd,
  });

  // --- Fig. 4: Center `=` Toggle / 1:1 Move Button Handlers ---
  const handleTogglePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    capturePointerSafe(e.currentTarget, e.pointerId);
    if (toggleGestureRef.current.timerId !== null) {
      window.clearTimeout(toggleGestureRef.current.timerId);
    }
    didEdgePanDuringDragRef.current = false;
    const timerId = window.setTimeout(() => {
      if (!toggleGestureRef.current.active) return;
      toggleGestureRef.current.longReady = true;
      triggerHapticSafe("light");
    }, 200);

    toggleGestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      dragging: false,
      longReady: false,
      timerId,
    };
    setToggleActive(true);
    triggerHapticSafe("light");
  };

  const handleTogglePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const g = toggleGestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    const fromStart = computeToggleMoveDelta(
      e.clientX - g.startClientX,
      e.clientY - g.startClientY,
      cssRotated90
    );
    const distFromStart = Math.hypot(fromStart.dx, fromStart.dy);
    if (!g.dragging) {
      if (distFromStart >= 6 || (g.longReady && distFromStart >= 1)) {
        if (g.timerId !== null) {
          window.clearTimeout(g.timerId);
          g.timerId = null;
        }
        g.dragging = true;
        g.lastClientX = e.clientX;
        g.lastClientY = e.clientY;
        return;
      }
      return;
    }
    const step = computePalmQuickDragDelta(
      e.clientX - g.lastClientX,
      e.clientY - g.lastClientY,
      pointerSpeed,
      cssRotated90
    );
    g.lastClientX = e.clientX;
    g.lastClientY = e.clientY;
    applyMouseTranslation(step.dx, step.dy);
  };

  const handleTogglePointerEnd = (
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    e.stopPropagation();
    const g = toggleGestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    if (g.timerId !== null) {
      window.clearTimeout(g.timerId);
      g.timerId = null;
    }
    const fromStart = computeToggleMoveDelta(
      e.clientX - g.startClientX,
      e.clientY - g.startClientY,
      cssRotated90
    );
    const distFromStart = Math.hypot(fromStart.dx, fromStart.dy);
    const wasDragging = g.dragging || g.longReady;
    g.active = false;
    g.dragging = false;
    g.longReady = false;
    setToggleActive(false);

    if (cancelled) return;
    if (!wasDragging && distFromStart < 6) {
      collapseToSilent();
    } else {
      saveCurrentExpandedRatio();
      if (didEdgePanDuringDragRef.current && viewportLiveRef.current) {
        onApplyEdgeViewportPanRef.current?.(viewportLiveRef.current, true);
        didEdgePanDuringDragRef.current = false;
      }
      syncAndroidExclusionNow(true);
    }
  };

  // --- Fig. 6: Scroll Wheel Pill & Persistent Cluster Wheel Cross Gesture Handlers ---
  const handleWheelPillPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (bodyContacts.current.size || wheelGestureRef.current.active) return;
    capturePointerSafe(activeClusterDomRef.current, e.pointerId);
    const tipNorm = projectCurrentTipNorm();
    onPointerEvent(heldButtonsMaskRef.current, tipNorm.nx, tipNorm.ny);
    if (wheelGestureRef.current.timerId !== null) {
      window.clearTimeout(wheelGestureRef.current.timerId);
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const timerId = window.setTimeout(() => {
      const wg = wheelGestureRef.current;
      if (!wg.active || wg.phase !== "pill_pending") return;
      wg.phase = "cross_hold_slide";
      wg.didSlide = false;
      const bounds = readContainerBounds();
      setCrossOffset(
        computeClampedCrossOffset(
          mousePosRef.current.leftPx,
          mousePosRef.current.topPx,
          bounds
        )
      );
      setWheelPillActive(false);
      setMode("wheel_cross");
      triggerHapticSafe("medium");
    }, 240);

    wheelGestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      phase: "pill_pending",
      originClientX: startX,
      originClientY: startY,
      lastClientX: startX,
      lastClientY: startY,
      armBaseLocalX: 0,
      armBaseLocalY: 0,
      didSlide: false,
      timerId,
    };
    setWheelPillActive(true);
  };

  const handleCrossPadPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (mode !== "wheel_cross") return;
    capturePointerSafe(activeClusterDomRef.current, e.pointerId);
    const tipNorm = projectCurrentTipNorm();
    onPointerEvent(heldButtonsMaskRef.current, tipNorm.nx, tipNorm.ny);

    const padEl = crossDomRef.current;
    let localOffX = 0;
    let localOffY = 0;
    if (padEl) {
      const r = padEl.getBoundingClientRect();
      const rotDeg =
        cssRotated90 === -90 ? -90 : cssRotated90 === 90 || cssRotated90 === true ? 90 : 0;
      if (rotDeg === 90) {
        localOffX = e.clientY - (r.top + r.height / 2);
        localOffY = r.right - r.width / 2 - e.clientX;
      } else if (rotDeg === -90) {
        localOffX = r.top + r.height / 2 - e.clientY;
        localOffY = e.clientX - (r.left + r.width / 2);
      } else {
        localOffX = e.clientX - (r.left + r.width / 2);
        localOffY = e.clientY - (r.top + r.height / 2);
      }
    }

    const distFromCenter = Math.hypot(localOffX, localOffY);
    if (distFromCenter <= 23) {
      wheelGestureRef.current = {
        active: true,
        pointerId: e.pointerId,
        phase: "cross_latched_puck",
        originClientX: e.clientX,
        originClientY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        armBaseLocalX: 0,
        armBaseLocalY: 0,
        didSlide: false,
        timerId: null,
      };
      triggerHapticSafe("light");
      return;
    }

    const isHorizontal = Math.abs(localOffX) > Math.abs(localOffY);
    const armLocalX = isHorizontal ? (localOffX < 0 ? -26 : 26) : 0;
    const armLocalY = isHorizontal ? 0 : localOffY < 0 ? -26 : 26;
    wheelGestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      phase: "cross_latched_arm",
      originClientX: e.clientX,
      originClientY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      armBaseLocalX: armLocalX,
      armBaseLocalY: armLocalY,
      didSlide: true,
      timerId: null,
    };
    triggerHapticSafe("light");
    const vec = computeWheelCrossVector(armLocalX, armLocalY, false, crossVecRef.current);
    applyCrossDeflection(vec);
  };

  const handleClusterPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const wg = wheelGestureRef.current;
    if (!wg.active || wg.pointerId !== e.pointerId) return;
    e.stopPropagation();

    if (wg.phase === "pill_pending") {
      const off = computeToggleMoveDelta(
        e.clientX - wg.originClientX,
        e.clientY - wg.originClientY,
        cssRotated90
      );
      if (Math.abs(off.dy) >= 7 || Math.hypot(off.dx, off.dy) >= 9) {
        if (wg.timerId !== null) {
          window.clearTimeout(wg.timerId);
          wg.timerId = null;
        }
        wg.phase = "pill_vertical_slide";
        wg.lastClientX = e.clientX;
        wg.lastClientY = e.clientY;
        onWheelDelta2D(0, -off.dy * 2.4);
      }
      return;
    }

    if (wg.phase === "pill_vertical_slide") {
      const step = computeToggleMoveDelta(
        e.clientX - wg.lastClientX,
        e.clientY - wg.lastClientY,
        cssRotated90
      );
      wg.lastClientX = e.clientX;
      wg.lastClientY = e.clientY;
      if (Math.abs(step.dy) >= 0.4) {
        onWheelDelta2D(0, -step.dy * 2.6);
      }
      return;
    }

    if (wg.phase === "cross_hold_slide" || wg.phase === "cross_latched_puck") {
      const rawOffX = e.clientX - wg.originClientX;
      const rawOffY = e.clientY - wg.originClientY;
      const vec = computeWheelCrossVector(rawOffX, rawOffY, cssRotated90, crossVecRef.current);
      if (vec.activeDir !== null || Math.hypot(vec.puckX, vec.puckY) >= 6) {
        wg.didSlide = true;
      }
      applyCrossDeflection(vec);
      return;
    }

    if (wg.phase === "cross_latched_arm") {
      const deltaLocal = computeToggleMoveDelta(
        e.clientX - wg.originClientX,
        e.clientY - wg.originClientY,
        cssRotated90
      );
      const vec = computeWheelCrossVector(
        wg.armBaseLocalX + deltaLocal.dx,
        wg.armBaseLocalY + deltaLocal.dy,
        false,
        crossVecRef.current
      );
      applyCrossDeflection(vec);
    }
  };

  const handleClusterPointerEnd = (
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    const wg = wheelGestureRef.current;
    if (!wg.active || wg.pointerId !== e.pointerId) return;
    e.stopPropagation();

    if (wg.timerId !== null) {
      window.clearTimeout(wg.timerId);
      wg.timerId = null;
    }

    const phase = wg.phase;
    const didSlide = wg.didSlide;
    wg.active = false;
    wg.phase = "idle";
    setWheelPillActive(false);

    if (cancelled) {
      stopWheelRafLoop();
      if (phase === "cross_hold_slide") {
        setMode("expanded");
      }
      return;
    }

    if (phase === "pill_pending") {
      let isTopHalf = true;
      const pillEl = wheelPillDomRef.current;
      if (pillEl) {
        const r = pillEl.getBoundingClientRect();
        const rotDeg =
          cssRotated90 === -90 ? -90 : cssRotated90 === 90 || cssRotated90 === true ? 90 : 0;
        if (rotDeg === 90) {
          isTopHalf = r.right - e.clientX <= r.width / 2;
        } else if (rotDeg === -90) {
          isTopHalf = e.clientX - r.left <= r.width / 2;
        } else {
          isTopHalf = e.clientY - r.top <= r.height / 2;
        }
      }
      triggerHapticSafe("light");
      onWheelDelta2D(0, isTopHalf ? 48 : -48);
      return;
    }

    if (phase === "cross_hold_slide") {
      stopWheelRafLoop();
      if (didSlide) {
        setMode("expanded");
      }
      return;
    }

    if (phase === "cross_latched_puck") {
      stopWheelRafLoop();
      if (!didSlide) {
        setMode("expanded");
        triggerHapticSafe("light");
      }
      return;
    }

    if (phase === "cross_latched_arm") {
      stopWheelRafLoop();
    }
  };

  const leftPressed = Boolean(pressedMask & 1);
  const rightPressed = Boolean(pressedMask & 2);
  const upBright = (crossHighlightMask & 1) !== 0;
  const downBright = (crossHighlightMask & 2) !== 0;
  const leftBright = (crossHighlightMask & 4) !== 0;
  const rightBright = (crossHighlightMask & 8) !== 0;

  return (
    <div
      className="kr-touch-vmouse-overlay kr-touch-vmouse-layer"
      aria-label={t("kuku.virtualMouse")}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        ...TOUCH_LOCK_STYLE,
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 24,
        overflow: "visible",
      }}
    >
      {/* Zero-size CSS safe-area probe resolving --kr-stage-safe-*, --kuku-safe-*, and env(safe-area-inset-*) */}
      <div
        ref={safeProbeRef}
        aria-hidden="true"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          visibility: "hidden",
          pointerEvents: "none",
          paddingTop:
            "var(--kr-stage-safe-top, max(var(--kuku-safe-top, 0px), var(--safe-top, 0px), env(safe-area-inset-top, 0px)))",
          paddingRight:
            "var(--kr-stage-safe-right, max(var(--kuku-safe-right, 0px), var(--safe-right, 0px), env(safe-area-inset-right, 0px)))",
          paddingBottom:
            "var(--kr-stage-safe-bottom, max(var(--kuku-safe-bottom, 0px), var(--safe-bottom, 0px), env(safe-area-inset-bottom, 0px)))",
          paddingLeft:
            "var(--kr-stage-safe-left, max(var(--kuku-safe-left, 0px), var(--safe-left, 0px), env(safe-area-inset-left, 0px)))",
        }}
      />

      {/* Transparent outside-tap dismiss shield when 4-Way Wheel Cross is open */}
      {mode === "wheel_cross" && (
        <div
          className="kr-kuku-floating-ctl"
          aria-hidden="true"
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            stopWheelRafLoop();
            const wg = wheelGestureRef.current;
            if (wg.timerId !== null) window.clearTimeout(wg.timerId);
            wg.timerId = null;
            wg.active = false;
            wg.phase = "idle";
            setMode("expanded");
            triggerHapticSafe("light");
          }}
          style={{
            ...TOUCH_LOCK_STYLE,
            position: "absolute",
            inset: 0,
            pointerEvents: "auto",
            background: "transparent",
          }}
        />
      )}

      {/* Collapsed floating mouse button */}
      {mode === "silent" && (
        <Button
          variant="ghost"
          size="icon"
          ref={silentDomRef}
          type="button"
          aria-label={t("kuku.vmouseSilentExpandAria")}
          className="kr-kuku-floating-ctl kr-touch-vmouse-ctl"
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={handleSilentPointerDown}
          onPointerMove={handleSilentPointerMove}
          onPointerUp={(e) => handleSilentPointerEnd(e, false)}
          onPointerCancel={(e) => handleSilentPointerEnd(e, true)}
          onLostPointerCapture={(e) => handleSilentPointerEnd(e, true)}
          style={{
            ...TOUCH_LOCK_STYLE,
            position: "absolute",
            left: 0,
            top: 0,
            width: SILENT_FAB_SIZE_PX,
            height: SILENT_FAB_SIZE_PX,
            padding: 0,
            borderRadius: 999,
            background: "rgb(23 23 23 / .9)",
            border: "1px solid rgba(255, 255, 255, 0.24)",
            boxShadow: silentDragging
              ? "0 8px 22px rgba(0, 0, 0, 0.52), 0 0 0 2px rgb(255 255 255 / .6)"
              : "0 4px 14px rgba(0, 0, 0, 0.42)",
            backdropFilter: "blur(10px)",
            WebkitBackdropFilter: "blur(10px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "auto",
            cursor: "pointer",
            willChange: "transform",
            transform: `translate3d(${silentPosRef.current.leftPx}px, ${silentPosRef.current.topPx}px, 0)`,
          }}
        >
          <Mouse className="size-6" color="#fafafa" aria-hidden="true" />
        </Button>
      )}

      {/* Persistent Active Cluster for Ergonomic 104x120 Mouse & 4-Way Wheel Cross */}
      {mode !== "silent" && (
        <div
          ref={activeClusterDomRef}
          className="kr-kuku-floating-ctl"
          onContextMenu={(e) => e.preventDefault()}
          onPointerMove={handleClusterPointerMove}
          onPointerUp={(e) => handleClusterPointerEnd(e, false)}
          onPointerCancel={(e) => handleClusterPointerEnd(e, true)}
          onLostPointerCapture={(e) => handleClusterPointerEnd(e, true)}
          style={{
            ...TOUCH_LOCK_STYLE,
            position: "absolute",
            left: 0,
            top: 0,
            width: MOUSE_BODY_WIDTH_PX,
            height: MOUSE_BODY_HEIGHT_PX,
            pointerEvents: "none",
            willChange: "transform",
            transform: `translate3d(${mousePosRef.current.leftPx}px, ${mousePosRef.current.topPx}px, 0)`,
          }}
        >
          {mode === "expanded" && (
            <>
              <SplitWingPointerGraphic
                showMoveCross={toggleActive}
                leftPressed={leftPressed}
                rightPressed={rightPressed}
              />

              {/* Ergonomic 104x120 Mouse Shell clamped cleanly inside glass */}
              <div
                ref={panelDomRef}
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  ...TOUCH_LOCK_STYLE,
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: MOUSE_BODY_WIDTH_PX,
                  height: MOUSE_BODY_HEIGHT_PX,
                  pointerEvents: "none",
                  willChange: "transform",
                }}
              >
                <svg
                  width={MOUSE_BODY_WIDTH_PX}
                  height={MOUSE_BODY_HEIGHT_PX}
                  viewBox={`0 0 ${MOUSE_BODY_WIDTH_PX} ${MOUSE_BODY_HEIGHT_PX}`}
                  fill="none"
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    pointerEvents: "none",
                    filter: "drop-shadow(0 8px 20px rgba(0, 0, 0, 0.34))",
                  }}
                >
                  <defs>
                    <clipPath id={clipPathId}>
                      <path d={MOUSE_BODY_PATH} />
                    </clipPath>
                  </defs>

                  <g clipPath={`url(#${clipPathId})`}>
                    <rect
                      x="0"
                      y="0"
                      width={MOUSE_BODY_WIDTH_PX}
                      height={MOUSE_BODY_HEIGHT_PX}
                      fill="rgb(245 245 245 / .95)"
                    />
                    {leftPressed && <rect x="0" y="0" width="52" height="60" fill="#a3a3a3" />}
                    {rightPressed && <rect x="52" y="0" width="52" height="60" fill="#a3a3a3" />}
                    {palmActive && <rect x="0" y="60" width="104" height="60" fill="#a3a3a3" />}
                    <line x1="52" y1="1" x2="52" y2="60" stroke="#737373" strokeWidth="1.45" />
                    <line x1="1" y1="60" x2="103" y2="60" stroke="#737373" strokeWidth="1.45" />
                  </g>

                  <path d={MOUSE_BODY_PATH} fill="none" stroke="#737373" strokeWidth="1.8" />

                  {/* Top-center Scroll Wheel Pill (26x36, rx=10) */}
                  <rect
                    x="39"
                    y="7"
                    width="26"
                    height="36"
                    rx="10"
                    fill={wheelPillActive ? "#a3a3a3" : "rgb(245 245 245 / .98)"}
                    stroke="#737373"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M 52 12.6 L 56.6 18.8 H 47.4 Z"
                    fill={wheelPillActive ? "#171717" : "#525252"}
                  />
                  <path
                    d="M 52 37.4 L 47.4 31.2 H 56.6 Z"
                    fill={wheelPillActive ? "#171717" : "#525252"}
                  />

                  {/* Midline Center `=` Toggle & 1:1 Move Button (26x26, rx=7) */}
                  <rect
                    x="39"
                    y="47"
                    width="26"
                    height="26"
                    rx="7"
                    fill={toggleActive ? "#a3a3a3" : "rgb(245 245 245 / .98)"}
                    stroke="#737373"
                    strokeWidth="1.5"
                  />
                  <line
                    x1="46.2"
                    y1="57.4"
                    x2="57.8"
                    y2="57.4"
                    stroke={toggleActive ? "#171717" : "#525252"}
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <line
                    x1="46.2"
                    y1="62.6"
                    x2="57.8"
                    y2="62.6"
                    stroke={toggleActive ? "#171717" : "#525252"}
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>

                {/* Hit Zone 1: Upper-Left Quadrant -> Left Mouse Button (0x01) */}
                <div
                  role="button"
                  aria-label={t("kuku.vmouseLeftBtnAria")}
                  aria-pressed={leftPressed}
                  {...bodyEvents(1)}
                  style={{
                    ...TOUCH_LOCK_STYLE,
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: 52,
                    height: 60,
                    borderTopLeftRadius: 45,
                    pointerEvents: "auto",
                  }}
                />

                {/* Hit Zone 2: Upper-Right Quadrant -> Right Mouse Button (0x02) */}
                <div
                  role="button"
                  aria-label={t("kuku.vmouseRightBtnAria")}
                  aria-pressed={rightPressed}
                  {...bodyEvents(2)}
                  style={{
                    ...TOUCH_LOCK_STYLE,
                    position: "absolute",
                    left: 52,
                    top: 0,
                    width: 52,
                    height: 60,
                    borderTopRightRadius: 45,
                    pointerEvents: "auto",
                  }}
                />

                {/* Hit Zone 3: Bottom Half -> 0ms Palm Quick-Drag Touchpad */}
                <div
                  role="button"
                  aria-label={t("kuku.vmousePalmDragAria")}
                  aria-pressed={palmActive}
                  {...bodyEvents(0)}
                  style={{
                    ...TOUCH_LOCK_STYLE,
                    position: "absolute",
                    left: 0,
                    top: 60,
                    width: 104,
                    height: 60,
                    borderBottomLeftRadius: 31,
                    borderBottomRightRadius: 31,
                    pointerEvents: "auto",
                  }}
                />

                {/* Hit Zone 4 (Higher Z): Top-Center Scroll Wheel Pill */}
                <div
                  ref={wheelPillDomRef}
                  role="button"
                  aria-label={t("kuku.vmouseWheelAria")}
                  onPointerDown={handleWheelPillPointerDown}
                  style={{
                    ...TOUCH_LOCK_STYLE,
                    position: "absolute",
                    left: 37,
                    top: 5,
                    width: 30,
                    height: 40,
                    borderRadius: 11,
                    pointerEvents: "auto",
                  }}
                />

                {/* Hit Zone 5 (Higher Z): Midline Center `=` Toggle / Move Button */}
                <div
                  role="button"
                  aria-label={t("kuku.vmouseToggleSilentAria")}
                  aria-pressed={toggleActive}
                  onPointerDown={handleTogglePointerDown}
                  onPointerMove={handleTogglePointerMove}
                  onPointerUp={(e) => handleTogglePointerEnd(e, false)}
                  onPointerCancel={(e) => handleTogglePointerEnd(e, true)}
                  onLostPointerCapture={(e) => handleTogglePointerEnd(e, true)}
                  style={{
                    ...TOUCH_LOCK_STYLE,
                    position: "absolute",
                    left: 37,
                    top: 45,
                    width: 30,
                    height: 30,
                    borderRadius: 8,
                    pointerEvents: "auto",
                  }}
                />

                {/* Dedicated Top-Right `×` Collapse Button */}
                <button
                  type="button"
                  aria-label={t("kuku.vmouseCollapseAria")}
                  title={t("kuku.vmouseCollapseAria")}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    collapsedViaPointerRef.current = false;
                    collapseBtnGestureRef.current = {
                      active: true,
                      pointerId: e.pointerId,
                      startX: e.clientX,
                      startY: e.clientY,
                    };
                    capturePointerSafe(e.currentTarget, e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    e.stopPropagation();
                  }}
                  onPointerUp={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    const g = collapseBtnGestureRef.current;
                    if (!g.active || g.pointerId !== e.pointerId) return;
                    g.active = false;
                    if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) <= 18) {
                      collapsedViaPointerRef.current = true;
                      collapseToSilent();
                    }
                  }}
                  onPointerCancel={(e) => {
                    e.stopPropagation();
                    if (collapseBtnGestureRef.current.pointerId === e.pointerId) {
                      collapseBtnGestureRef.current.active = false;
                    }
                  }}
                  onLostPointerCapture={(e) => {
                    e.stopPropagation();
                    if (collapseBtnGestureRef.current.pointerId === e.pointerId) {
                      collapseBtnGestureRef.current.active = false;
                    }
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (collapsedViaPointerRef.current) {
                      collapsedViaPointerRef.current = false;
                      return;
                    }
                    collapseToSilent();
                  }}
                  style={{
                    ...TOUCH_LOCK_STYLE,
                    position: "absolute",
                    right: -6,
                    top: -6,
                    width: 26,
                    height: 26,
                    padding: 0,
                    borderRadius: 999,
                    background: "rgb(23 23 23 / .92)",
                    border: "1.5px solid rgba(255, 255, 255, 0.85)",
                    color: "#ffffff",
                    boxShadow: "0 2px 8px rgba(0, 0, 0, 0.45)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    pointerEvents: "auto",
                    cursor: "pointer",
                    zIndex: 6,
                  }}
                >
                  <X className="size-3.5" strokeWidth={2.6} aria-hidden="true" />
                </button>
              </div>
            </>
          )}

          {/* Fig. 6: 132x132 4-Way Scroll Cross D-Pad */}
          {mode === "wheel_cross" && (
            <div
              ref={crossDomRef}
              role="group"
              aria-label={t("kuku.vmouseCrossPadAria")}
              onPointerDown={handleCrossPadPointerDown}
              style={{
                ...TOUCH_LOCK_STYLE,
                position: "absolute",
                left: crossOffset.left,
                top: crossOffset.top,
                width: CROSS_PAD_SIZE_PX,
                height: CROSS_PAD_SIZE_PX,
                pointerEvents: "auto",
              }}
            >
              <svg
                width={CROSS_PAD_SIZE_PX}
                height={CROSS_PAD_SIZE_PX}
                viewBox={`0 0 ${CROSS_PAD_SIZE_PX} ${CROSS_PAD_SIZE_PX}`}
                fill="none"
                aria-hidden="true"
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  pointerEvents: "none",
                  filter: "drop-shadow(0 10px 24px rgba(0, 0, 0, 0.45))",
                }}
              >
                <path
                  d={WHEEL_CROSS_PATH}
                  fill="rgb(82 82 82 / .9)"
                  stroke="rgb(38 38 38 / .94)"
                  strokeWidth="3.2"
                />
                <path
                  d={WHEEL_CROSS_PATH}
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.72)"
                  strokeWidth="1.35"
                />

                <polygon
                  points="66,14 73.5,25.5 58.5,25.5"
                  fill={upBright ? "rgb(38 38 38 / .72)" : "none"}
                  stroke={upBright ? "#FFFFFF" : "rgba(255, 255, 255, 0.72)"}
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                />
                <polygon
                  points="66,118 58.5,106.5 73.5,106.5"
                  fill={downBright ? "rgb(38 38 38 / .72)" : "none"}
                  stroke={downBright ? "#FFFFFF" : "rgba(255, 255, 255, 0.72)"}
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                />
                <polygon
                  points="14,66 25.5,58.5 25.5,73.5"
                  fill={leftBright ? "rgb(38 38 38 / .72)" : "none"}
                  stroke={leftBright ? "#FFFFFF" : "rgba(255, 255, 255, 0.72)"}
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                />
                <polygon
                  points="118,66 106.5,73.5 106.5,58.5"
                  fill={rightBright ? "rgb(38 38 38 / .72)" : "none"}
                  stroke={rightBright ? "#FFFFFF" : "rgba(255, 255, 255, 0.72)"}
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                />
              </svg>

              {/* 34px #a3a3a3 circular center joystick puck with 3px crisp white ring */}
              <div
                ref={crossPuckDomRef}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  left: (CROSS_PAD_SIZE_PX - 34) / 2,
                  top: (CROSS_PAD_SIZE_PX - 34) / 2,
                  width: 34,
                  height: 34,
                  boxSizing: "border-box",
                  borderRadius: 999,
                  background: "#a3a3a3",
                  border: "3px solid #FFFFFF",
                  boxShadow: "0 3px 10px rgba(0, 0, 0, 0.36)",
                  pointerEvents: "none",
                  willChange: "transform",
                  transform: `translate3d(${crossVecRef.current.puckX}px, ${crossVecRef.current.puckY}px, 0)`,
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

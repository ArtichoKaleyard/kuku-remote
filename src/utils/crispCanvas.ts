import {
  type DualYuv444Planes,
  type Yuv420PlanarFrame,
  reconstructYuv444RgbaCpu,
} from "./h264Decoder.ts";

/**
 * HiDPI Retina + WebGL Contrast-Adaptive Sharpening framebuffer presenter for KuKu Remote.
 *
 * Uploads incoming RGBA8888 / hardware WebCodecs guest frames directly to a GPU texture
 * (`texSubImage2D`), switches dynamically between hardware nearest-neighbor (`gl.NEAREST`,
 * `uSharpen = 0.0`) at integer physical scales (`1:1`, `2x`, `3x`) and linear + subtle CAS
 * sharpening at fractional scales, and blits live ~14fps downsampled frames to `StageMinimap`
 * BEFORE closing `VideoFrame`.
 */
export class CrispFrameRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private isWebGL2 = false;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private offscreen2dCanvas: HTMLCanvasElement | null = null;
  private offscreen2dCtx: CanvasRenderingContext2D | null = null;
  private minimapCanvas: HTMLCanvasElement | null = null;
  private minimapCtx: CanvasRenderingContext2D | null = null;
  private minimapRgbaStagingCanvas: HTMLCanvasElement | null = null;
  private minimapRgbaStagingCtx: CanvasRenderingContext2D | null = null;
  private lastMinimapBlitAt = 0;
  private pixelated = false;
  private currentFilterNearest = false;
  private webglVideoFrameUnsupported = false;
  private isWindows: boolean;
  private isAndroid: boolean;
  private isIos: boolean;
  private preferDirect2dVideo: boolean;
  private reusableImageData: ImageData | null = null;
  private lastRgbaSnapshot: { data: Uint8Array; w: number; h: number } | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private vbo: WebGLBuffer | null = null;
  private uTexelSizeLoc: WebGLUniformLocation | null = null;
  private uDownscaleLoc: WebGLUniformLocation | null = null;
  private uSharpenLoc: WebGLUniformLocation | null = null;
  private yuvProgram: WebGLProgram | null = null;
  private yuvFailed = false;
  private yuvMainYTex: WebGLTexture | null = null;
  private yuvMainUvTex: WebGLTexture | null = null;
  private yuvMainVTex: WebGLTexture | null = null;
  private yuvAuxYTex: WebGLTexture | null = null;
  private yuvAuxUvTex: WebGLTexture | null = null;
  private yuvAuxVTex: WebGLTexture | null = null;
  private yuvMainYLoc: WebGLUniformLocation | null = null;
  private yuvMainUvLoc: WebGLUniformLocation | null = null;
  private yuvMainVLoc: WebGLUniformLocation | null = null;
  private yuvAuxYLoc: WebGLUniformLocation | null = null;
  private yuvAuxUvLoc: WebGLUniformLocation | null = null;
  private yuvAuxVLoc: WebGLUniformLocation | null = null;
  private yuvSizeLoc: WebGLUniformLocation | null = null;
  private yuvChromaModeLoc: WebGLUniformLocation | null = null;
  private yuvTexW = 0;
  private yuvTexH = 0;
  private yuvMainAllocatedMode = -1;
  private yuvAuxAllocatedMode = -1;
  private lastRenderWasDualYuv444 = false;
  private lastDualChromaMode: [number, number] = [-1, -1];
  private yuvCpuRgbaScratch: Uint8Array | null = null;
  private yuvWebglRowScratch: Uint8Array | null = null;
  private maxGlDim = 4096;
  private texW = 0;
  private texH = 0;
  private cssW = 0;
  private cssH = 0;
  private devicePixelW = 0;
  private devicePixelH = 0;
  private lastCssResizeAt = 0;
  private readonly d2dLayout = { targetW: 0, targetH: 0 };
  private readonly glLayout = { targetW: 0, targetH: 0, vx: 0, vy: 0, vw: 0, vh: 0 };
  private resizeObserver: ResizeObserver | null = null;
  private resizeRaf = 0;
  private resizeSettleTimer = 0;
  private last2dFrameW = 0;
  private last2dFrameH = 0;
  private offscreen2dHasFrame = false;
  private offscreen2dDirtyFromMain = false;
  private lastOffscreen2dBlitAt = 0;
  private glFailed = false;
  private webglTainted = false;
  private onContextLostBound: ((e: Event) => void) | null = null;
  private onContextRestoredBound: () => void;

  constructor(canvas: HTMLCanvasElement, forceDirect2d = false) {
    this.canvas = canvas;
    this.pixelated = canvas.dataset.pixelated === "1";
    this.isWindows =
      typeof navigator !== "undefined" && /\bWindows\b/i.test(navigator.userAgent);
    this.isAndroid =
      typeof navigator !== "undefined" && /\bAndroid\b/i.test(navigator.userAgent);
    this.isIos =
      typeof navigator !== "undefined" &&
      (/\b(?:iPhone|iPad|iPod)\b/i.test(navigator.userAgent) ||
        (/Macintosh/i.test(navigator.platform || navigator.userAgent) &&
          (navigator.maxTouchPoints ?? 0) > 1));
    this.onContextRestoredBound = () => {
      this.gl = null;
      this.isWebGL2 = false;
      this.glFailed = false;
      this.yuvFailed = false;
      this.currentFilterNearest = false;
      this.initWebGL();
    };
    // CRITICAL WINDOWS, ANDROID & iOS STABILITY + 60FPS RULE:
    // - On Windows WebView2 (ANGLE over D3D11), uploading hardware `D3D11VideoDecoder` `VideoFrame`s
    //   into WebGL or holding `VideoFrame` across frames exhausts D3D11 keyed-mutex slices in ~3s.
    // - On Android WebView (`ImageReaderGLOwner`), `AImageReader` only has `maxImages = 3` hardware
    //   output buffers, and WebGL1 `texSubImage2D` forces an extra YUV->RGBA FBO copy + high-DPR
    //   5-tap fragment shader pass.
    // - On iOS WKWebView, Retina `dpr = 3` scales WebGL backing buffers up to 2880px + runs a 5-tap
    //   sharpen shader + IOSurface-to-WebGL1 texture readback on every frame. Direct 2D Canvas
    //   (`alpha: false`) composites hardware `VideoFrame`s via CoreGraphics/Metal in <0.5ms!
    this.preferDirect2dVideo =
      forceDirect2d || this.isWindows || this.isAndroid || this.isIos;
    const initRect = canvas.getBoundingClientRect();
    this.cssW = initRect.width;
    this.cssH = initRect.height;
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          const nextW = entry.contentRect.width;
          const nextH = entry.contentRect.height;
          const dpBox = (
            entry as ResizeObserverEntry & {
              devicePixelContentBoxSize?: ReadonlyArray<ResizeObserverSize>;
            }
          ).devicePixelContentBoxSize?.[0];
          const nextDpW = dpBox && dpBox.inlineSize > 0 ? Math.round(dpBox.inlineSize) : 0;
          const nextDpH = dpBox && dpBox.blockSize > 0 ? Math.round(dpBox.blockSize) : 0;
          const dpChanged =
            nextDpW > 0 &&
            nextDpH > 0 &&
            (nextDpW !== this.devicePixelW || nextDpH !== this.devicePixelH);
          const sizeChanged =
            dpChanged ||
            Math.abs(nextW - this.cssW) > 0.25 ||
            Math.abs(nextH - this.cssH) > 0.25;
          if (sizeChanged) {
            this.lastCssResizeAt =
              typeof performance !== "undefined" ? performance.now() : Date.now();
          }
          this.cssW = nextW;
          this.cssH = nextH;
          if (nextDpW > 0 && nextDpH > 0) {
            this.devicePixelW = nextDpW;
            this.devicePixelH = nextDpH;
          }
          const hasResidentGl = this.texW > 0 && this.texH > 0;
          const hasResident2d = this.last2dFrameW > 0 && this.last2dFrameH > 0;
          if ((hasResidentGl || hasResident2d) && !this.resizeRaf) {
            this.resizeRaf = window.requestAnimationFrame(() => {
              this.resizeRaf = 0;
              this.redrawResidentFrame(false);
            });
          }
          if (sizeChanged && (hasResidentGl || hasResident2d)) {
            if (this.resizeSettleTimer) {
              window.clearTimeout(this.resizeSettleTimer);
            }
            this.resizeSettleTimer = window.setTimeout(() => {
              this.resizeSettleTimer = 0;
              this.redrawResidentFrame(true);
            }, 110);
          }
        }
      });
      try {
        this.resizeObserver.observe(canvas, { box: "device-pixel-content-box" });
      } catch {
        this.resizeObserver.observe(canvas);
      }
    }
    if (!this.preferDirect2dVideo) {
      this.onContextLostBound = (e: Event) => {
        e.preventDefault();
        this.program = null;
        this.texture = null;
        this.vbo = null;
        this.uTexelSizeLoc = null;
        this.uDownscaleLoc = null;
        this.uSharpenLoc = null;
        this.yuvProgram = null;
        this.yuvMainYTex = null;
        this.yuvMainUvTex = null;
        this.yuvMainVTex = null;
        this.yuvAuxYTex = null;
        this.yuvAuxUvTex = null;
        this.yuvAuxVTex = null;
        this.yuvMainYLoc = null;
        this.yuvMainUvLoc = null;
        this.yuvMainVLoc = null;
        this.yuvAuxYLoc = null;
        this.yuvAuxUvLoc = null;
        this.yuvAuxVLoc = null;
        this.yuvSizeLoc = null;
        this.yuvChromaModeLoc = null;
        this.texW = 0;
        this.texH = 0;
        this.yuvTexW = 0;
        this.yuvTexH = 0;
        this.yuvMainAllocatedMode = -1;
        this.yuvAuxAllocatedMode = -1;
        this.currentFilterNearest = false;
      };
      this.canvas.addEventListener("webglcontextlost", this.onContextLostBound, false);
      this.canvas.addEventListener("webglcontextrestored", this.onContextRestoredBound, false);
      this.initWebGL();
    }
  }

  public isBoundTo(target: HTMLCanvasElement): boolean {
    return this.canvas === target;
  }

  /**
   * Returns `true` when this canvas previously bound a WebGL context (permanently locking out
   * HTML5 `getContext("2d")` on the same DOM element) and that WebGL context is lost or failed.
   * Callers should remount a fresh `<canvas>` DOM element so WebGL (or 2D fallback) recovers cleanly.
   */
  public needsCanvasRemount(): boolean {
    if (this.preferDirect2dVideo || !this.webglTainted) return false;
    const webglBroken =
      this.glFailed ||
      !this.gl ||
      this.gl.isContextLost() ||
      !this.program ||
      !this.texture;
    return webglBroken && !this.ctx2d;
  }

  private resolveIsPixelated(): boolean {
    return this.pixelated || this.canvas.dataset.pixelated === "1";
  }

  public setPixelated(pixelated: boolean): void {
    const prev = this.pixelated;
    this.pixelated = pixelated;
    if (this.ctx2d) {
      this.ctx2d.imageSmoothingEnabled = !pixelated;
      if (!pixelated) {
        this.ctx2d.imageSmoothingQuality = "high";
      }
    }
    this.syncWebGLFilter(pixelated);
    if (prev !== pixelated) {
      this.redrawResidentFrame(true);
    }
  }

  public setMinimapCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.minimapCanvas === canvas) return;
    this.minimapCanvas = canvas;
    this.minimapCtx = null;
    this.lastMinimapBlitAt = 0;
    if (!canvas) return;

    if (this.lastRgbaSnapshot) {
      const snap = this.lastRgbaSnapshot;
      this.blitMinimapFromRgba(
        snap.data.buffer as ArrayBuffer,
        snap.data.byteOffset,
        snap.w,
        snap.h,
        true
      );
    } else if (this.offscreen2dCanvas && this.offscreen2dCanvas.width > 0) {
      this.blitMinimapFromSource(
        this.offscreen2dCanvas,
        this.offscreen2dCanvas.width,
        this.offscreen2dCanvas.height,
        true
      );
    } else if (this.ctx2d && this.canvas.width > 0 && this.canvas.height > 0) {
      this.blitMinimapFromSource(this.canvas, this.canvas.width, this.canvas.height, true);
    }
  }

  private syncWebGLFilter(wantNearest: boolean): void {
    if (!this.gl || this.gl.isContextLost() || !this.texture) return;
    if (this.currentFilterNearest === wantNearest) return;
    const gl = this.gl;
    const filter = wantNearest ? gl.NEAREST : gl.LINEAR;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    this.currentFilterNearest = wantNearest;
  }

  private compute2dBackingSize(
    w: number,
    h: number,
    isPix: boolean,
    forceExact = false
  ): { targetW: number; targetH: number } {
    const dpr =
      typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const rect = this.getCachedCssSize();
    const physW =
      this.devicePixelW > 0
        ? this.devicePixelW
        : rect.width > 0
          ? Math.max(1, Math.round(rect.width * dpr))
          : w;
    const physH =
      this.devicePixelH > 0
        ? this.devicePixelH
        : rect.height > 0
          ? Math.max(1, Math.round(rect.height * dpr))
          : h;
    const fitFill = this.canvas.dataset.fitFill === "1";

    let targetW: number;
    let targetH: number;
    if (isPix || rect.width <= 0 || rect.height <= 0 || (physW >= w && physH >= h)) {
      targetW = w;
      targetH = h;
    } else {
      let idealW: number;
      let idealH: number;
      if (fitFill) {
        idealW = Math.max(64, physW);
        idealH = Math.max(64, physH);
      } else {
        const scale = Math.min(physW / w, physH / h);
        if (scale >= 1) {
          idealW = w;
          idealH = h;
        } else {
          idealW = Math.max(64, Math.round(w * scale));
          idealH = Math.max(64, Math.round(h * scale));
        }
      }
      const now =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      if (
        !forceExact &&
        now - this.lastCssResizeAt < 90 &&
        this.canvas.width >= 64 &&
        Math.abs(this.canvas.width - idealW) < 48 &&
        Math.abs(this.canvas.height - idealH) < 48
      ) {
        targetW = this.canvas.width;
        targetH = this.canvas.height;
      } else {
        targetW = idealW;
        targetH = idealH;
      }
    }

    // Clamp 2D backing canvas dimensions only when exceeding Safari/WKWebView hard limits (4096 max edge, 16.7M px area).
    if (this.isIos) {
      const maxEdge = 4096;
      const maxArea = 16_777_216;
      if (targetW > maxEdge || targetH > maxEdge || targetW * targetH > maxArea) {
        const capScale = Math.min(
          maxEdge / targetW,
          maxEdge / targetH,
          Math.sqrt(maxArea / (targetW * targetH))
        );
        targetW = Math.max(64, Math.floor(targetW * capScale) & ~1);
        targetH = Math.max(64, Math.floor(targetH * capScale) & ~1);
      }
    }

    this.d2dLayout.targetW = targetW;
    this.d2dLayout.targetH = targetH;
    return this.d2dLayout;
  }

  private computeWebGLBackingViewport(
    w: number,
    h: number,
    isPix: boolean
  ): { targetW: number; targetH: number; vx: number; vy: number; vw: number; vh: number } {
    let targetW = w;
    let targetH = h;
    let vw = w;
    let vh = h;
    let vx = 0;
    let vy = 0;

    if (!isPix) {
      const dpr =
        typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
      const rect = this.getCachedCssSize();
      const scaleCap = w >= 1920 ? 1.5 : 2.0;
      const maxCapPx = this.maxGlDim;
      const maxBackingW = Math.min(maxCapPx, Math.max(w, Math.round(w * scaleCap)));
      const maxBackingH = Math.min(maxCapPx, Math.max(h, Math.round(h * scaleCap)));
      const physW = rect.width > 0 ? Math.round(rect.width * dpr) : w;
      const physH = rect.height > 0 ? Math.round(rect.height * dpr) : h;
      targetW = Math.max(64, Math.min(maxBackingW, physW));
      targetH = Math.max(64, Math.min(maxBackingH, physH));
      vw = targetW;
      vh = targetH;
      const fitFill = this.canvas.dataset.fitFill === "1";
      const canvasAspect = targetW / Math.max(1, targetH);
      const guestAspect = w / Math.max(1, h);
      if (!fitFill) {
        if (canvasAspect > guestAspect) {
          vw = Math.round(targetH * guestAspect);
          vx = Math.round((targetW - vw) / 2);
        } else {
          vh = Math.round(targetW / guestAspect);
          vy = Math.round((targetH - vh) / 2);
        }
      }
    }

    this.glLayout.targetW = targetW;
    this.glLayout.targetH = targetH;
    this.glLayout.vx = vx;
    this.glLayout.vy = vy;
    this.glLayout.vw = vw;
    this.glLayout.vh = vh;
    return this.glLayout;
  }

  private drawWebGLQuad(
    gl: WebGLRenderingContext,
    w: number,
    h: number,
    isPix: boolean,
    sharpen: boolean
  ): void {
    const { targetW, targetH, vx, vy, vw, vh } = this.glLayout;
    if (vx > 0 || vy > 0) {
      gl.viewport(0, 0, targetW, targetH);
      gl.clearColor(0.02, 0.02, 0.025, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    const safeVw = Math.max(1, vw);
    const safeVh = Math.max(1, vh);
    gl.viewport(vx, vy, safeVw, safeVh);
    gl.useProgram(this.program);
    const downX = isPix ? 1.0 : w / safeVw;
    const downY = isPix ? 1.0 : h / safeVh;
    const isDownscaling = !isPix && (downX > 1.04 || downY > 1.04);
    const isNativeOneToOne =
      isPix || (Math.abs(vw - w) <= 2 && Math.abs(vh - h) <= 2);
    const sharpenAmt =
      sharpen && !isNativeOneToOne ? (isDownscaling ? 0.36 : 0.45) : 0.0;
    gl.uniform2f(this.uTexelSizeLoc, 1 / w, 1 / h);
    gl.uniform2f(this.uDownscaleLoc, downX, downY);
    gl.uniform1f(this.uSharpenLoc, sharpenAmt);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private redrawResidentWebGLTexture(sharpen: boolean): void {
    if (!this.gl || this.gl.isContextLost() || !this.program || !this.texture) return;
    const w = this.texW;
    const h = this.texH;
    if (w <= 0 || h <= 0) return;

    const gl = this.gl;
    const isPix = this.resolveIsPixelated();
    this.syncWebGLFilter(isPix);

    const { targetW, targetH } = this.computeWebGLBackingViewport(w, h, isPix);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    this.drawWebGLQuad(gl, w, h, isPix, sharpen);
  }

  private ensureOffscreen2dSurface(w: number, h: number): CanvasRenderingContext2D | null {
    if (typeof document === "undefined" || w <= 0 || h <= 0) return null;
    if (!this.offscreen2dCanvas) {
      this.offscreen2dCanvas = document.createElement("canvas");
      this.offscreen2dCtx =
        (this.offscreen2dCanvas.getContext("2d", {
          alpha: false,
        } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ??
        this.offscreen2dCanvas.getContext("2d");
    }
    if (this.offscreen2dCanvas.width !== w || this.offscreen2dCanvas.height !== h) {
      this.offscreen2dCanvas.width = w;
      this.offscreen2dCanvas.height = h;
      this.offscreen2dHasFrame = false;
    }
    return this.offscreen2dCtx;
  }

  private redrawResident2dCanvas(forceExact = false): void {
    const w = this.last2dFrameW;
    const h = this.last2dFrameH;
    if (w <= 0 || h <= 0) return;

    if (
      this.offscreen2dDirtyFromMain &&
      !this.isAndroid &&
      !this.isIos &&
      this.canvas.width === w &&
      this.canvas.height === h
    ) {
      const offCtx = this.ensureOffscreen2dSurface(w, h);
      if (offCtx && this.offscreen2dCanvas) {
        try {
          offCtx.drawImage(this.canvas, 0, 0, w, h);
          this.offscreen2dHasFrame = true;
          this.offscreen2dDirtyFromMain = false;
        } catch {
          // ignore transient canvas snapshot error
        }
      }
    }

    if (
      !this.offscreen2dHasFrame ||
      !this.offscreen2dCanvas ||
      this.offscreen2dCanvas.width <= 0 ||
      this.offscreen2dCanvas.height <= 0
    ) {
      if (this.lastRgbaSnapshot && this.lastRgbaSnapshot.w === w && this.lastRgbaSnapshot.h === h) {
        const snap = this.lastRgbaSnapshot;
        this.render(snap.data.buffer as ArrayBuffer, snap.data.byteOffset, snap.w, snap.h, true);
      }
      return;
    }

    const isPix = this.resolveIsPixelated();
    const { targetW, targetH } = this.compute2dBackingSize(w, h, isPix, forceExact);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.reusableImageData = null;
    }
    if (!this.ctx2d) {
      this.ctx2d =
        (this.canvas.getContext("2d", {
          alpha: false,
        } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ??
        this.canvas.getContext("2d");
    }
    if (!this.ctx2d) return;
    this.ctx2d.imageSmoothingEnabled = !isPix;
    if (!isPix) {
      this.ctx2d.imageSmoothingQuality = "high";
    }
    try {
      this.ctx2d.drawImage(this.offscreen2dCanvas, 0, 0, targetW, targetH);
    } catch {
      // ignore transient draw error
    }
  }

  private redrawResidentFrame(forceExact2d: boolean): void {
    if (
      this.lastRenderWasDualYuv444 &&
      !this.preferDirect2dVideo &&
      this.gl &&
      !this.gl.isContextLost() &&
      this.yuvProgram &&
      this.yuvTexW > 0 &&
      this.yuvTexH > 0
    ) {
      this.redrawResidentDualYuv444WebGL();
      return;
    }
    if (
      !this.preferDirect2dVideo &&
      this.gl &&
      !this.gl.isContextLost() &&
      this.program &&
      this.texture &&
      this.texW > 0 &&
      this.texH > 0
    ) {
      this.redrawResidentWebGLTexture(true);
      return;
    }
    if (this.last2dFrameW > 0 && this.last2dFrameH > 0) {
      this.redrawResident2dCanvas(forceExact2d);
    }
  }

  private blitMinimapFromSource(
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    force = false
  ): void {
    const mini = this.minimapCanvas;
    if (!mini || srcW <= 0 || srcH <= 0) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!force && now - this.lastMinimapBlitAt < 68) return;
    this.lastMinimapBlitAt = now;

    const dpr = typeof window !== "undefined" ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
    const thumbW = Math.round(160 * dpr);
    const thumbH = Math.max(1, Math.round((thumbW * srcH) / srcW));
    if (mini.width !== thumbW || mini.height !== thumbH) {
      mini.width = thumbW;
      mini.height = thumbH;
      this.minimapCtx = null;
    }
    if (!this.minimapCtx) {
      this.minimapCtx =
        (mini.getContext("2d", {
          alpha: false,
        } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ??
        mini.getContext("2d");
      if (this.minimapCtx) {
        this.minimapCtx.imageSmoothingEnabled = true;
        this.minimapCtx.imageSmoothingQuality = "medium";
      }
    }
    if (!this.minimapCtx) return;
    try {
      this.minimapCtx.drawImage(source, 0, 0, thumbW, thumbH);
    } catch {
      // ignore transient draw error
    }
  }

  private blitMinimapFromRgba(
    buf: ArrayBuffer,
    byteOffset: number,
    w: number,
    h: number,
    force = false
  ): void {
    const mini = this.minimapCanvas;
    if (!mini || w <= 0 || h <= 0) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!force && now - this.lastMinimapBlitAt < 68) return;

    const byteLen = w * h * 4;
    if (byteOffset + byteLen > buf.byteLength) return;
    if (!this.minimapRgbaStagingCanvas) {
      this.minimapRgbaStagingCanvas = document.createElement("canvas");
      this.minimapRgbaStagingCtx = this.minimapRgbaStagingCanvas.getContext("2d", { alpha: false });
    }
    if (this.minimapRgbaStagingCanvas.width !== w || this.minimapRgbaStagingCanvas.height !== h) {
      this.minimapRgbaStagingCanvas.width = w;
      this.minimapRgbaStagingCanvas.height = h;
    }
    if (!this.minimapRgbaStagingCtx) return;
    const rgba = new Uint8ClampedArray(buf, byteOffset, byteLen);
    this.minimapRgbaStagingCtx.putImageData(new ImageData(rgba, w, h), 0, 0);
    this.blitMinimapFromSource(this.minimapRgbaStagingCanvas, w, h, true);
  }

  private drawFromCanvas(srcCanvas: HTMLCanvasElement): boolean {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    if (w <= 0 || h <= 0) return false;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx =
      this.ctx2d ??
      ((this.canvas.getContext("2d", {
        alpha: false,
      } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ??
        this.canvas.getContext("2d"));
    if (!ctx) return false;
    this.ctx2d = ctx;
    const isPix = this.resolveIsPixelated();
    ctx.imageSmoothingEnabled = !isPix;
    if (!isPix) {
      ctx.imageSmoothingQuality = "high";
    }
    try {
      ctx.drawImage(srcCanvas, 0, 0, w, h);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Transfers the currently rendered frame to `nextRenderer` when React mounts a new `<canvas>`
   * (e.g. toggling between full remote stage and floating mini-PiP) so the new canvas paints
   * immediately in 0ms without a black flash even on a static desktop!
   */
  public transferStateTo(nextRenderer: CrispFrameRenderer, sharpen = true): boolean {
    nextRenderer.setPixelated(this.pixelated);
    if (this.lastRgbaSnapshot) {
      const snap = this.lastRgbaSnapshot;
      nextRenderer.render(snap.data.buffer as ArrayBuffer, snap.data.byteOffset, snap.w, snap.h, sharpen);
      return true;
    }
    if (
      this.offscreen2dHasFrame &&
      this.offscreen2dCanvas &&
      this.offscreen2dCanvas.width > 0 &&
      this.offscreen2dCanvas.height > 0
    ) {
      return nextRenderer.drawFromCanvas(this.offscreen2dCanvas);
    }
    if (this.canvas.width > 0 && this.canvas.height > 0) {
      return nextRenderer.drawFromCanvas(this.canvas);
    }
    return false;
  }

  private releaseHeldVideoFrame() {
    // No-op: hardware `VideoFrame`s are now closed immediately after render on every platform
    // so bounded decoder output pools (`Android AImageReader`, `Windows D3D11VA`, `VT`) never starve.
  }

  private getCachedCssSize(): { width: number; height: number } {
    if (this.cssW > 0 && this.cssH > 0) {
      return { width: this.cssW, height: this.cssH };
    }
    const rect = this.canvas.getBoundingClientRect();
    this.cssW = rect.width;
    this.cssH = rect.height;
    return { width: this.cssW, height: this.cssH };
  }

  private initWebGL() {
    if (
      (this.gl && !this.gl.isContextLost() && this.program && this.texture) ||
      this.glFailed
    ) {
      return;
    }
    this.webglTainted = true;
    // Note: Keep `desynchronized: false` on Windows so ANGLE's DXGI flip-model swapchain stays
    // synchronized with DWM (eliminating Multiplane Overlay MPO flashes and mid-scanout tearing!).
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      desynchronized: !this.isWindows,
      powerPreference: "high-performance",
    };
    let gl: WebGLRenderingContext | null = null;
    if (this.gl && !this.gl.isContextLost()) {
      gl = this.gl;
    } else {
      const gl2 = this.canvas.getContext("webgl2", attrs) as WebGL2RenderingContext | null;
      if (gl2) {
        gl = gl2;
        this.isWebGL2 = true;
      } else {
        gl = this.canvas.getContext("webgl", attrs);
        this.isWebGL2 = false;
      }
    }
    if (!gl) {
      this.glFailed = true;
      return;
    }
    this.gl = gl;
    if (gl.isContextLost()) {
      return;
    }

    const maxRb = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || 4096;
    const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    this.maxGlDim = Math.min(5120, Math.max(2880, Math.min(maxRb, maxTex)));

    const vsSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;
    const fsSrc = `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #else
      precision mediump float;
      #endif
      uniform sampler2D uTex;
      uniform vec2 uTexelSize;
      uniform vec2 uDownscale;
      uniform float uSharpen;
      varying vec2 vUv;
      void main() {
        bool isDown = (uDownscale.x > 1.04 || uDownscale.y > 1.04);
        vec3 c;
        if (isDown) {
          vec2 q = uDownscale * uTexelSize * 0.25;
          vec3 c0 = texture2D(uTex, vUv + vec2(-q.x, -q.y)).rgb;
          vec3 c1 = texture2D(uTex, vUv + vec2( q.x, -q.y)).rgb;
          vec3 c2 = texture2D(uTex, vUv + vec2(-q.x,  q.y)).rgb;
          vec3 c3 = texture2D(uTex, vUv + vec2( q.x,  q.y)).rgb;
          c = (c0 + c1 + c2 + c3) * 0.25;
        } else {
          c = texture2D(uTex, vUv).rgb;
        }
        if (uSharpen <= 0.001) {
          gl_FragColor = vec4(c, 1.0);
          return;
        }
        vec2 stepUv = (isDown ? uDownscale : vec2(1.0, 1.0)) * uTexelSize;
        vec3 n = texture2D(uTex, vUv + vec2(0.0, -stepUv.y)).rgb;
        vec3 s = texture2D(uTex, vUv + vec2(0.0,  stepUv.y)).rgb;
        vec3 w = texture2D(uTex, vUv + vec2(-stepUv.x, 0.0)).rgb;
        vec3 e = texture2D(uTex, vUv + vec2( stepUv.x, 0.0)).rgb;

        vec3 blur = (n + s + w + e) * 0.25;
        vec3 high = c - blur;
        vec3 minN = min(c, min(min(n, s), min(w, e)));
        vec3 maxN = max(c, max(max(n, s), max(w, e)));
        vec3 sharpened = clamp(c + high * uSharpen, minN * 0.96, maxN * 1.04);
        gl_FragColor = vec4(clamp(sharpened, 0.0, 1.0), 1.0);
      }
    `;

    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
      this.glFailed = true;
      return;
    }

    const prog = gl.createProgram();
    if (!prog) {
      this.glFailed = true;
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, "aPos");
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      this.glFailed = true;
      return;
    }

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const isPix = this.resolveIsPixelated();
    const initFilter = isPix ? gl.NEAREST : gl.LINEAR;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, initFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, initFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    this.gl = gl;
    this.program = prog;
    this.texture = tex;
    this.vbo = vbo;
    this.currentFilterNearest = isPix;
    this.uTexelSizeLoc = gl.getUniformLocation(prog, "uTexelSize");
    this.uDownscaleLoc = gl.getUniformLocation(prog, "uDownscale");
    this.uSharpenLoc = gl.getUniformLocation(prog, "uSharpen");
  }

  public render(
    buf: ArrayBuffer,
    byteOffset: number,
    w: number,
    h: number,
    sharpen = true
  ) {
    this.lastRenderWasDualYuv444 = false;
    this.releaseHeldVideoFrame();
    const byteLen = w * h * 4;
    if ((!this.preferDirect2dVideo || this.minimapCanvas) && byteLen > 0 && byteOffset + byteLen <= buf.byteLength) {
      const copy = new Uint8Array(byteLen);
      copy.set(new Uint8Array(buf, byteOffset, byteLen));
      this.lastRgbaSnapshot = { data: copy, w, h };
    }
    if (this.minimapCanvas) {
      this.blitMinimapFromRgba(buf, byteOffset, w, h);
    }

    const isPix = this.resolveIsPixelated();
    if (
      !this.preferDirect2dVideo &&
      this.gl &&
      !this.gl.isContextLost() &&
      (!this.program || !this.texture)
    ) {
      this.initWebGL();
    }
    if (this.gl && !this.gl.isContextLost() && this.program && this.texture) {
      const gl = this.gl;
      this.syncWebGLFilter(isPix);

      const { targetW, targetH } = this.computeWebGLBackingViewport(w, h, isPix);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }

      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      const pixels = new Uint8Array(buf, byteOffset, w * h * 4);
      if (this.texW !== w || this.texH !== h) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          w,
          h,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixels
        );
        this.texW = w;
        this.texH = h;
      } else {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          w,
          h,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixels
        );
      }

      this.drawWebGLQuad(gl, w, h, isPix, sharpen);
      return;
    }

    this.last2dFrameW = w;
    this.last2dFrameH = h;
    const { targetW, targetH } = this.compute2dBackingSize(w, h, isPix);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.reusableImageData = null;
    }
    const ctx =
      this.ctx2d ??
      ((this.canvas.getContext("2d", {
        alpha: false,
      } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ??
        this.canvas.getContext("2d"));
    if (ctx && byteLen > 0 && byteOffset + byteLen <= buf.byteLength) {
      this.ctx2d = ctx;
      ctx.imageSmoothingEnabled = !isPix;
      if (!isPix) {
        ctx.imageSmoothingQuality = "high";
      }
      const src = new Uint8Array(buf, byteOffset, byteLen);
      const iosExceeds4k =
        this.isIos && (w > 4096 || h > 4096 || w * h > 16_777_216);
      if (targetW === w && targetH === h) {
        if (
          !this.reusableImageData ||
          this.reusableImageData.width !== w ||
          this.reusableImageData.height !== h
        ) {
          this.reusableImageData = ctx.createImageData(w, h);
        }
        this.reusableImageData.data.set(src);
        ctx.putImageData(this.reusableImageData, 0, 0);
        if (!this.isAndroid && !this.isIos) {
          this.offscreen2dDirtyFromMain = true;
        }
      } else if (!iosExceeds4k) {
        const offCtx = this.ensureOffscreen2dSurface(w, h);
        if (offCtx && this.offscreen2dCanvas) {
          if (
            !this.reusableImageData ||
            this.reusableImageData.width !== w ||
            this.reusableImageData.height !== h
          ) {
            this.reusableImageData = offCtx.createImageData(w, h);
          }
          this.reusableImageData.data.set(src);
          offCtx.putImageData(this.reusableImageData, 0, 0);
          this.offscreen2dHasFrame = true;
          this.offscreen2dDirtyFromMain = false;
          ctx.imageSmoothingEnabled = !isPix;
          if (!isPix) {
            ctx.imageSmoothingQuality = "high";
          }
          ctx.drawImage(this.offscreen2dCanvas, 0, 0, targetW, targetH);
        }
      } else {
        if (
          !this.reusableImageData ||
          this.reusableImageData.width !== targetW ||
          this.reusableImageData.height !== targetH
        ) {
          this.reusableImageData = ctx.createImageData(targetW, targetH);
        }
        const dst = this.reusableImageData.data;
        const src32 = new Uint32Array(buf, byteOffset, Math.floor(byteLen / 4));
        const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, targetW * targetH);
        for (let dy = 0; dy < targetH; dy++) {
          const sy = Math.min(h - 1, Math.floor((dy * h) / targetH));
          const rowOff = sy * w;
          const outOff = dy * targetW;
          for (let dx = 0; dx < targetW; dx++) {
            const sx = Math.min(w - 1, Math.floor((dx * w) / targetW));
            dst32[outOff + dx] = src32[rowOff + sx] ?? 0;
          }
        }
        ctx.putImageData(this.reusableImageData, 0, 0);
      }
    }
  }

  /**
   * Uploads and draws a hardware-decoded WebCodecs `VideoFrame` (and blits downsampled minimap
   * preview if active), then IMMEDIATELY closes `frame` so bounded hardware decoder output pools
   * (`Android AImageReader maxImages=3`, `Windows D3D11VA`, `VideoToolbox`) are never starved.
   */
  public presentAndRetainVideoFrame(
    frame: VideoFrame,
    sharpen = true,
    visibleW?: number,
    visibleH?: number
  ) {
    try {
      this.renderVideoFrame(frame, sharpen, visibleW, visibleH);
    } finally {
      try {
        frame.close();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Zero-copy GPU texture upload for a hardware-decoded WebCodecs `VideoFrame`.
   * Caller retains ownership unless invoked via `presentAndRetainVideoFrame`.
   */
  public renderVideoFrame(
    frame: VideoFrame,
    sharpen = true,
    visibleW?: number,
    visibleH?: number
  ) {
    this.lastRenderWasDualYuv444 = false;
    const rawW = frame.displayWidth || frame.codedWidth;
    const rawH = frame.displayHeight || frame.codedHeight;
    if (rawW <= 0 || rawH <= 0) return;
    const cropW =
      visibleW && visibleW > 0 && visibleW < rawW && rawW - visibleW <= 32
        ? visibleW
        : rawW;
    const cropH =
      visibleH && visibleH > 0 && visibleH < rawH && rawH - visibleH <= 32
        ? visibleH
        : rawH;
    const needsMacroblockCrop = cropW < rawW || cropH < rawH;
    const w = cropW;
    const h = cropH;

    // Blit ~14fps live minimap BEFORE `VideoFrame.close()` so it works even with `preserveDrawingBuffer: false`!
    this.blitMinimapFromSource(frame as unknown as CanvasImageSource, w, h);

    const isPix = this.resolveIsPixelated();
    if (
      !this.preferDirect2dVideo &&
      this.gl &&
      !this.gl.isContextLost() &&
      (!this.program || !this.texture)
    ) {
      this.initWebGL();
    }

    if (
      this.preferDirect2dVideo ||
      !this.gl ||
      this.gl.isContextLost() ||
      !this.program ||
      !this.texture
    ) {
      this.last2dFrameW = w;
      this.last2dFrameH = h;
      const { targetW, targetH } = this.compute2dBackingSize(w, h, isPix);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
      if (!this.ctx2d) {
        this.ctx2d =
          (this.canvas.getContext("2d", {
            alpha: false,
          } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null) ??
          this.canvas.getContext("2d");
      }
      if (this.ctx2d) {
        this.ctx2d.imageSmoothingEnabled = !isPix;
        if (!isPix) {
          this.ctx2d.imageSmoothingQuality =
            this.isAndroid || this.isIos ? "medium" : "high";
        }
        if (needsMacroblockCrop) {
          this.ctx2d.drawImage(
            frame as unknown as CanvasImageSource,
            0,
            0,
            w,
            h,
            0,
            0,
            targetW,
            targetH
          );
        } else {
          this.ctx2d.drawImage(frame as unknown as CanvasImageSource, 0, 0, targetW, targetH);
        }
      }
      if (!this.isAndroid && !this.isIos) {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const dimsChanged =
          !this.offscreen2dCanvas ||
          this.offscreen2dCanvas.width !== w ||
          this.offscreen2dCanvas.height !== h;
        if (targetW === w && targetH === h && !dimsChanged && this.offscreen2dHasFrame) {
          this.offscreen2dDirtyFromMain = true;
        } else if (
          dimsChanged ||
          !this.offscreen2dHasFrame ||
          now - this.lastOffscreen2dBlitAt >= 1000
        ) {
          const offCtx = this.ensureOffscreen2dSurface(w, h);
          if (offCtx) {
            try {
              if (needsMacroblockCrop) {
                offCtx.drawImage(frame as unknown as CanvasImageSource, 0, 0, w, h, 0, 0, w, h);
              } else {
                offCtx.drawImage(frame as unknown as CanvasImageSource, 0, 0, w, h);
              }
              this.offscreen2dHasFrame = true;
              this.offscreen2dDirtyFromMain = false;
              this.lastOffscreen2dBlitAt = now;
            } catch {
              // ignore transient offscreen copy failure
            }
          }
        }
      }
      return;
    }

    const gl = this.gl;
    this.syncWebGLFilter(isPix);

    const { targetW, targetH } = this.computeWebGLBackingViewport(w, h, isPix);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    let uploadSource: TexImageSource = frame as unknown as TexImageSource;
    if (this.webglVideoFrameUnsupported || needsMacroblockCrop) {
      if (!this.offscreen2dCanvas) {
        this.offscreen2dCanvas = document.createElement("canvas");
        this.offscreen2dCtx = this.offscreen2dCanvas.getContext("2d", { alpha: false });
      }
      if (this.offscreen2dCanvas.width !== w || this.offscreen2dCanvas.height !== h) {
        this.offscreen2dCanvas.width = w;
        this.offscreen2dCanvas.height = h;
      }
      if (this.offscreen2dCtx) {
        if (needsMacroblockCrop) {
          this.offscreen2dCtx.drawImage(
            frame as unknown as CanvasImageSource,
            0,
            0,
            w,
            h,
            0,
            0,
            w,
            h
          );
        } else {
          this.offscreen2dCtx.drawImage(frame as unknown as CanvasImageSource, 0, 0, w, h);
        }
        uploadSource = this.offscreen2dCanvas;
      }
    }
    try {
      if (this.texW === w && this.texH === h) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
        this.texW = w;
        this.texH = h;
      }
    } catch {
      // WebKitGTK 2.42–2.46 WebGL1 may reject VideoFrame directly in texImage2D:
      // fall back permanently to an offscreen 2D staging canvas uploaded to WebGL!
      this.webglVideoFrameUnsupported = true;
      if (!this.offscreen2dCanvas) {
        this.offscreen2dCanvas = document.createElement("canvas");
        this.offscreen2dCtx = this.offscreen2dCanvas.getContext("2d", { alpha: false });
      }
      if (this.offscreen2dCanvas.width !== w || this.offscreen2dCanvas.height !== h) {
        this.offscreen2dCanvas.width = w;
        this.offscreen2dCanvas.height = h;
      }
      if (this.offscreen2dCtx) {
        this.offscreen2dCtx.drawImage(frame as unknown as CanvasImageSource, 0, 0, w, h);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          this.offscreen2dCanvas
        );
        this.texW = w;
        this.texH = h;
      }
    }

    this.drawWebGLQuad(gl, w, h, isPix, sharpen);
  }

  private createNearestGlTexture(gl: WebGLRenderingContext): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private initDualYuv444WebGL(): boolean {
    if (this.yuvProgram) return true;
    if (this.yuvFailed || !this.gl || this.gl.isContextLost()) return false;
    const gl = this.gl;

    const vsSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;
    const fsSrc = `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #else
      precision mediump float;
      #endif
      uniform sampler2D uMainY;
      uniform sampler2D uMainUV;
      uniform sampler2D uMainV;
      uniform sampler2D uAuxY;
      uniform sampler2D uAuxUV;
      uniform sampler2D uAuxV;
      uniform vec2 uYuvSize;
      uniform vec4 uChromaMode;
      varying vec2 vUv;

      vec2 readChroma(sampler2D texUV, sampler2D texV, float mode, vec2 uv) {
        vec4 s = texture2D(texUV, uv);
        if (mode < 0.5) {
          return s.rg;
        } else if (mode < 1.5) {
          return vec2(s.r, s.a);
        } else if (mode < 2.5) {
          return uChromaMode.z > 0.5 ? vec2(s.g, s.r) : vec2(s.a, s.r);
        }
        return vec2(s.r, texture2D(texV, uv).r);
      }

      vec3 bt709ToRgb(float yNorm, float uNorm, float vNorm) {
        float c = yNorm * 255.0 - 16.0;
        float d = uNorm * 255.0 - 128.0;
        float e = vNorm * 255.0 - 128.0;
        vec3 rgb = vec3(
          1.164383 * c + 1.792740 * e,
          1.164383 * c - 0.213242 * d - 0.532913 * e,
          1.164383 * c + 2.112396 * d
        ) / 255.0;
        return clamp(rgb, 0.0, 1.0);
      }

      vec3 sampleYuv444AtPixel(vec2 pxCoord) {
        vec2 p = clamp(pxCoord, vec2(0.0), uYuvSize - vec2(1.0));
        vec2 yUv = (p + vec2(0.5)) / uYuvSize;
        float luma = texture2D(uMainY, yUv).r;

        vec2 halfSize = max(vec2(1.0), floor(uYuvSize * 0.5));
        vec2 blk = floor(p * 0.5);
        vec2 cUv = (blk + vec2(0.5)) / halfSize;

        vec2 uv;
        if (uChromaMode.y < -0.5) {
          uv = readChroma(uMainUV, uMainV, uChromaMode.x, cUv);
        } else {
          bool xOdd = mod(p.x, 2.0) >= 0.5;
          bool yOdd = mod(p.y, 2.0) >= 0.5;
          if (xOdd) {
            float u = texture2D(uAuxY, vec2((blk.x + 0.5) / uYuvSize.x, yUv.y)).r;
            float v = texture2D(uAuxY, vec2((halfSize.x + blk.x + 0.5) / uYuvSize.x, yUv.y)).r;
            uv = vec2(u, v);
          } else if (yOdd) {
            uv = readChroma(uAuxUV, uAuxV, uChromaMode.y, cUv);
          } else {
            uv = readChroma(uMainUV, uMainV, uChromaMode.x, cUv);
          }
        }
        return bt709ToRgb(luma, uv.x, uv.y);
      }

      void main() {
        if (uChromaMode.w > 0.5) {
          gl_FragColor = vec4(sampleYuv444AtPixel(floor(vUv * uYuvSize)), 1.0);
          return;
        }
        vec2 pos = vUv * uYuvSize - vec2(0.5);
        vec2 base = floor(pos);
        vec2 f = clamp(pos - base, vec2(0.0), vec2(1.0));
        vec3 c00 = sampleYuv444AtPixel(base);
        vec3 c10 = sampleYuv444AtPixel(base + vec2(1.0, 0.0));
        vec3 c01 = sampleYuv444AtPixel(base + vec2(0.0, 1.0));
        vec3 c11 = sampleYuv444AtPixel(base + vec2(1.0, 1.0));
        vec3 c = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
        gl_FragColor = vec4(c, 1.0);
      }
    `;

    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
      this.yuvFailed = true;
      return false;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      this.yuvFailed = true;
      return false;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, "aPos");
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      this.yuvFailed = true;
      return false;
    }

    this.yuvMainYTex = this.createNearestGlTexture(gl);
    this.yuvMainUvTex = this.createNearestGlTexture(gl);
    this.yuvMainVTex = this.createNearestGlTexture(gl);
    this.yuvAuxYTex = this.createNearestGlTexture(gl);
    this.yuvAuxUvTex = this.createNearestGlTexture(gl);
    this.yuvAuxVTex = this.createNearestGlTexture(gl);
    if (
      !this.yuvMainYTex ||
      !this.yuvMainUvTex ||
      !this.yuvMainVTex ||
      !this.yuvAuxYTex ||
      !this.yuvAuxUvTex ||
      !this.yuvAuxVTex
    ) {
      gl.deleteProgram(prog);
      this.yuvFailed = true;
      return false;
    }

    this.yuvProgram = prog;
    this.yuvMainYLoc = gl.getUniformLocation(prog, "uMainY");
    this.yuvMainUvLoc = gl.getUniformLocation(prog, "uMainUV");
    this.yuvMainVLoc = gl.getUniformLocation(prog, "uMainV");
    this.yuvAuxYLoc = gl.getUniformLocation(prog, "uAuxY");
    this.yuvAuxUvLoc = gl.getUniformLocation(prog, "uAuxUV");
    this.yuvAuxVLoc = gl.getUniformLocation(prog, "uAuxV");
    this.yuvSizeLoc = gl.getUniformLocation(prog, "uYuvSize");
    this.yuvChromaModeLoc = gl.getUniformLocation(prog, "uChromaMode");
    gl.activeTexture(gl.TEXTURE0);
    return true;
  }

  private resolveGlChromaMode(frame: Yuv420PlanarFrame | null): number {
    if (!frame) return -1;
    if (!frame.uvInterleaved) return 3;
    if (frame.vuOrder) return 2;
    return this.isWebGL2 ? 0 : 1;
  }

  private compactPlaneBytes(
    src: Uint8Array,
    stride: number,
    rowBytes: number,
    rows: number
  ): Uint8Array {
    const needed = rowBytes * rows;
    if (stride === rowBytes && src.byteLength >= needed) {
      return src.byteLength === needed ? src : src.subarray(0, needed);
    }
    if (!this.yuvWebglRowScratch || this.yuvWebglRowScratch.byteLength < needed) {
      this.yuvWebglRowScratch = new Uint8Array(needed);
    }
    const dst = this.yuvWebglRowScratch;
    for (let r = 0; r < rows; r++) {
      const sOff = r * stride;
      dst.set(src.subarray(sOff, sOff + rowBytes), r * rowBytes);
    }
    return dst.subarray(0, needed);
  }

  private uploadPlanarGlTex(
    gl: WebGLRenderingContext,
    tex: WebGLTexture,
    unit: number,
    internalFmt: number,
    fmt: number,
    width: number,
    height: number,
    bytes: Uint8Array,
    reallocate: boolean
  ): void {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (reallocate) {
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, width, height, 0, fmt, gl.UNSIGNED_BYTE, bytes);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, fmt, gl.UNSIGNED_BYTE, bytes);
    }
  }

  private drawDualYuv444WebGLQuad(
    gl: WebGLRenderingContext,
    w: number,
    h: number,
    isPix: boolean,
    mainMode: number,
    auxMode: number
  ): void {
    const { targetW, targetH, vx, vy, vw, vh } = this.glLayout;
    if (vx > 0 || vy > 0) {
      gl.viewport(0, 0, targetW, targetH);
      gl.clearColor(0.02, 0.02, 0.025, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    const safeVw = Math.max(1, vw);
    const safeVh = Math.max(1, vh);
    gl.viewport(vx, vy, safeVw, safeVh);
    gl.useProgram(this.yuvProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.yuvMainYTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.yuvMainUvTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.yuvMainVTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.yuvAuxYTex);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.yuvAuxUvTex);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.yuvAuxVTex);
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform1i(this.yuvMainYLoc, 0);
    gl.uniform1i(this.yuvMainUvLoc, 1);
    gl.uniform1i(this.yuvMainVLoc, 2);
    gl.uniform1i(this.yuvAuxYLoc, 3);
    gl.uniform1i(this.yuvAuxUvLoc, 4);
    gl.uniform1i(this.yuvAuxVLoc, 5);
    gl.uniform2f(this.yuvSizeLoc, w, h);

    const isNativeOneToOne =
      isPix || (Math.abs(vw - w) <= 2 && Math.abs(vh - h) <= 2);
    gl.uniform4f(
      this.yuvChromaModeLoc,
      mainMode,
      auxMode,
      this.isWebGL2 ? 1.0 : 0.0,
      isNativeOneToOne ? 1.0 : 0.0
    );

    if (this.vbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private redrawResidentDualYuv444WebGL(): void {
    if (!this.gl || this.gl.isContextLost() || !this.yuvProgram) return;
    const w = this.yuvTexW;
    const h = this.yuvTexH;
    if (w <= 0 || h <= 0) return;

    const gl = this.gl;
    const isPix = this.resolveIsPixelated();
    const { targetW, targetH } = this.computeWebGLBackingViewport(w, h, isPix);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.drawDualYuv444WebGLQuad(
      gl,
      w,
      h,
      isPix,
      this.lastDualChromaMode[0],
      this.lastDualChromaMode[1]
    );
  }

  /**
   * Renders paired Main + Aux planar YUV444 frames via single-pass WebGL2 (`R8`/`RG8`) or
   * WebGL1 (`LUMINANCE`/`LUMINANCE_ALPHA`) BT.709 Video-Range shader, falling back cleanly to
   * CPU `ImageData` `putImageData` (`reconstructYuv444RgbaCpu`) whenever WebGL is unavailable
   * or `preferDirect2dVideo` is enabled (Windows WebView2 / Android / iOS).
   */
  public renderDualYuv444(planes: DualYuv444Planes, sharpen = true): void {
    this.releaseHeldVideoFrame();
    const w = planes.width & ~1;
    const h = planes.height & ~1;
    if (w < 2 || h < 2) return;

    const isPix = this.resolveIsPixelated();
    if (
      !this.preferDirect2dVideo &&
      this.gl &&
      !this.gl.isContextLost() &&
      (!this.program || !this.texture)
    ) {
      this.initWebGL();
    }

    if (
      !this.preferDirect2dVideo &&
      this.gl &&
      !this.gl.isContextLost() &&
      !this.yuvFailed &&
      this.initDualYuv444WebGL()
    ) {
      const gl = this.gl;
      const hw = w >>> 1;
      const hh = h >>> 1;
      const mainMode = this.resolveGlChromaMode(planes.main);
      const auxMode = this.resolveGlChromaMode(planes.aux);
      const reallocMain = this.yuvTexW !== w || this.yuvTexH !== h || this.yuvMainAllocatedMode !== mainMode;
      const reallocAux = this.yuvTexW !== w || this.yuvTexH !== h || this.yuvAuxAllocatedMode !== auxMode;

      const gl2 = this.isWebGL2 ? (gl as unknown as WebGL2RenderingContext) : null;
      const oneChInt = gl2 ? gl2.R8 : gl.LUMINANCE;
      const oneChFmt = gl2 ? gl2.RED : gl.LUMINANCE;
      const twoChInt = gl2 ? gl2.RG8 : gl.LUMINANCE_ALPHA;
      const twoChFmt = gl2 ? gl2.RG : gl.LUMINANCE_ALPHA;

      const { targetW, targetH } = this.computeWebGLBackingViewport(w, h, isPix);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }

      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const mainYBytes = this.compactPlaneBytes(planes.main.y, planes.main.yStride, w, h);
      this.uploadPlanarGlTex(gl, this.yuvMainYTex!, 0, oneChInt, oneChFmt, w, h, mainYBytes, reallocMain);

      if (planes.main.uvInterleaved) {
        const mainUvBytes = this.compactPlaneBytes(planes.main.u, planes.main.uStride, w, hh);
        this.uploadPlanarGlTex(gl, this.yuvMainUvTex!, 1, twoChInt, twoChFmt, hw, hh, mainUvBytes, reallocMain);
      } else {
        const mainUBytes = this.compactPlaneBytes(planes.main.u, planes.main.uStride, hw, hh);
        const mainVBytes = this.compactPlaneBytes(planes.main.v, planes.main.vStride, hw, hh);
        this.uploadPlanarGlTex(gl, this.yuvMainUvTex!, 1, oneChInt, oneChFmt, hw, hh, mainUBytes, reallocMain);
        this.uploadPlanarGlTex(gl, this.yuvMainVTex!, 2, oneChInt, oneChFmt, hw, hh, mainVBytes, reallocMain);
      }

      if (planes.aux) {
        const auxYBytes = this.compactPlaneBytes(planes.aux.y, planes.aux.yStride, w, h);
        this.uploadPlanarGlTex(gl, this.yuvAuxYTex!, 3, oneChInt, oneChFmt, w, h, auxYBytes, reallocAux);
        if (planes.aux.uvInterleaved) {
          const auxUvBytes = this.compactPlaneBytes(planes.aux.u, planes.aux.uStride, w, hh);
          this.uploadPlanarGlTex(gl, this.yuvAuxUvTex!, 4, twoChInt, twoChFmt, hw, hh, auxUvBytes, reallocAux);
        } else {
          const auxUBytes = this.compactPlaneBytes(planes.aux.u, planes.aux.uStride, hw, hh);
          const auxVBytes = this.compactPlaneBytes(planes.aux.v, planes.aux.vStride, hw, hh);
          this.uploadPlanarGlTex(gl, this.yuvAuxUvTex!, 4, oneChInt, oneChFmt, hw, hh, auxUBytes, reallocAux);
          this.uploadPlanarGlTex(gl, this.yuvAuxVTex!, 5, oneChInt, oneChFmt, hw, hh, auxVBytes, reallocAux);
        }
      }

      this.yuvTexW = w;
      this.yuvTexH = h;
      this.yuvMainAllocatedMode = mainMode;
      this.yuvAuxAllocatedMode = auxMode;
      this.lastDualChromaMode = [mainMode, auxMode];
      this.lastRenderWasDualYuv444 = true;

      this.drawDualYuv444WebGLQuad(gl, w, h, isPix, mainMode, auxMode);
      if (this.minimapCanvas) {
        this.blitMinimapFromSource(this.canvas, targetW, targetH);
      }
      return;
    }

    const needed = w * h * 4;
    if (!this.yuvCpuRgbaScratch || this.yuvCpuRgbaScratch.byteLength < needed) {
      this.yuvCpuRgbaScratch = new Uint8Array(needed);
    }
    const rgba = reconstructYuv444RgbaCpu(
      w,
      h,
      planes.main,
      planes.aux,
      this.yuvCpuRgbaScratch
    );
    this.render(rgba.buffer as ArrayBuffer, rgba.byteOffset, w, h, sharpen);
  }

  public dispose(preserveCanvasPixels = false) {
    if (
      preserveCanvasPixels &&
      this.gl &&
      !this.gl.isContextLost() &&
      this.program &&
      this.texture &&
      this.texW > 0 &&
      this.texH > 0
    ) {
      this.redrawResidentWebGLTexture(true);
    }
    this.releaseHeldVideoFrame();
    this.minimapCanvas = null;
    this.minimapCtx = null;
    if (this.resizeRaf) {
      window.cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = 0;
    }
    if (this.resizeSettleTimer) {
      window.clearTimeout(this.resizeSettleTimer);
      this.resizeSettleTimer = 0;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.offscreen2dCanvas) {
      this.offscreen2dCanvas.width = 0;
      this.offscreen2dCanvas.height = 0;
      this.offscreen2dCanvas = null;
      this.offscreen2dCtx = null;
    }
    if (this.minimapRgbaStagingCanvas) {
      this.minimapRgbaStagingCanvas.width = 0;
      this.minimapRgbaStagingCanvas.height = 0;
      this.minimapRgbaStagingCanvas = null;
      this.minimapRgbaStagingCtx = null;
    }
    this.offscreen2dHasFrame = false;
    this.offscreen2dDirtyFromMain = false;
    this.last2dFrameW = 0;
    this.last2dFrameH = 0;
    if (this.onContextLostBound) {
      this.canvas.removeEventListener("webglcontextlost", this.onContextLostBound, false);
      this.onContextLostBound = null;
    }
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestoredBound, false);
    if (this.gl) {
      if (this.texture) this.gl.deleteTexture(this.texture);
      if (this.yuvMainYTex) this.gl.deleteTexture(this.yuvMainYTex);
      if (this.yuvMainUvTex) this.gl.deleteTexture(this.yuvMainUvTex);
      if (this.yuvMainVTex) this.gl.deleteTexture(this.yuvMainVTex);
      if (this.yuvAuxYTex) this.gl.deleteTexture(this.yuvAuxYTex);
      if (this.yuvAuxUvTex) this.gl.deleteTexture(this.yuvAuxUvTex);
      if (this.yuvAuxVTex) this.gl.deleteTexture(this.yuvAuxVTex);
      if (this.vbo) this.gl.deleteBuffer(this.vbo);
      if (this.program) this.gl.deleteProgram(this.program);
      if (this.yuvProgram) this.gl.deleteProgram(this.yuvProgram);
    }
    this.gl = null;
    this.isWebGL2 = false;
    this.program = null;
    this.yuvProgram = null;
    this.texture = null;
    this.yuvMainYTex = null;
    this.yuvMainUvTex = null;
    this.yuvMainVTex = null;
    this.yuvAuxYTex = null;
    this.yuvAuxUvTex = null;
    this.yuvAuxVTex = null;
    this.yuvCpuRgbaScratch = null;
    this.yuvWebglRowScratch = null;
    this.vbo = null;
    if (!preserveCanvasPixels) {
      this.canvas.width = 0;
      this.canvas.height = 0;
    }
  }
}

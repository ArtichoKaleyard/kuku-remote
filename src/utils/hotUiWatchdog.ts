export const DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS = 15_000;
export const DEFAULT_HOT_UI_WATCHDOG_RESUME_GRACE_MS = 4_000;
export const DEFAULT_HOT_UI_HEALTH_SETTLE_MS = 150;
export const DEFAULT_HOT_UI_HEALTH_FALLBACK_POLL_MS = [250, 500, 1000, 2000, 4000] as const;

type TimerHandle = ReturnType<typeof setTimeout>;

export interface HotUiWatchdogEnv {
  isHidden?: () => boolean;
  now?: () => number;
  setTimeout?: (cb: () => void, delayMs: number) => TimerHandle;
  clearTimeout?: (handle: TimerHandle) => void;
  onVisibilityChange?: (cb: () => void) => () => void;
}

export interface HotUiWatchdogOptions {
  isConfirmed: () => boolean;
  onTimeout: (reason: string) => void;
  timeoutMs?: number;
  resumeGraceMs?: number;
  env?: HotUiWatchdogEnv;
}

export interface HotUiWatchdogHandle {
  clear: () => void;
}

export interface HotUiHealthEnv {
  requestAnimationFrame?: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame?: (handle: number) => void;
  setTimeout?: (cb: () => void, delayMs: number) => TimerHandle;
  clearTimeout?: (handle: TimerHandle) => void;
}

export interface HotUiHealthOptions {
  isFatal: () => boolean;
  hasMountedDom: () => boolean;
  onConfirm: () => void;
  settleDelayMs?: number;
  fallbackPollIntervalsMs?: readonly number[];
  env?: HotUiHealthEnv;
}

export interface HotUiHealthHandle {
  cancel: () => void;
}

function defaultIsHidden(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  return Boolean(document.hidden);
}

function defaultOnVisibilityChange(cb: () => void): () => void {
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
    return () => {};
  }
  document.addEventListener("visibilitychange", cb);
  return () => {
    document.removeEventListener("visibilitychange", cb);
  };
}

function defaultSetTimeout(cb: () => void, delayMs: number): TimerHandle {
  return globalThis.setTimeout(cb, delayMs);
}

function defaultClearTimeout(handle: TimerHandle): void {
  globalThis.clearTimeout(handle);
}

function defaultRequestAnimationFrame(cb: FrameRequestCallback): number {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    return window.requestAnimationFrame(cb);
  }
  return Number(globalThis.setTimeout(() => cb(Date.now()), 16));
}

function defaultCancelAnimationFrame(handle: number): void {
  if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(handle);
    return;
  }
  globalThis.clearTimeout(handle as unknown as TimerHandle);
}

/**
 * Foreground-visible-only watchdog for hot-UI bootstrap.
 * Pauses while the document is hidden (e.g. Android background / screen-locked launch)
 * and ensures at least `resumeGraceMs` remains when returning to foreground.
 */
export function createHotUiWatchdog(options: HotUiWatchdogOptions): HotUiWatchdogHandle {
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_HOT_UI_WATCHDOG_TIMEOUT_MS);
  const resumeGraceMs = Math.max(
    0,
    Math.min(timeoutMs, options.resumeGraceMs ?? DEFAULT_HOT_UI_WATCHDOG_RESUME_GRACE_MS)
  );
  const isHidden = options.env?.isHidden ?? defaultIsHidden;
  const now = options.env?.now ?? (() => Date.now());
  const setTimer = options.env?.setTimeout ?? defaultSetTimeout;
  const clearTimer = options.env?.clearTimeout ?? defaultClearTimeout;
  const onVisibilityChange = options.env?.onVisibilityChange ?? defaultOnVisibilityChange;

  let remainingMs = timeoutMs;
  let startedAt: number | null = null;
  let timerId: TimerHandle | null = null;
  let disposed = false;
  let detachVisibility: (() => void) | null = null;

  const cancelActiveTimer = (): void => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const clear = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    cancelActiveTimer();
    startedAt = null;
    const detach = detachVisibility;
    detachVisibility = null;
    detach?.();
  };

  const pauseCountdown = (): void => {
    if (timerId === null) {
      return;
    }
    cancelActiveTimer();
    if (startedAt !== null) {
      const elapsed = Math.max(0, now() - startedAt);
      remainingMs = Math.max(0, remainingMs - elapsed);
      startedAt = null;
    }
  };

  const armCountdown = (grantResumeGrace: boolean): void => {
    if (disposed || timerId !== null) {
      return;
    }
    if (grantResumeGrace) {
      remainingMs = Math.max(remainingMs, resumeGraceMs);
    }
    startedAt = now();
    const delay = remainingMs;
    timerId = setTimer(() => {
      timerId = null;
      startedAt = null;
      if (disposed || options.isConfirmed()) {
        clear();
        return;
      }
      if (isHidden()) {
        // Late visibility event: never blacklist a healthy UI while hidden.
        remainingMs = resumeGraceMs;
        return;
      }
      clear();
      const reason = `watchdog_${Math.round(timeoutMs / 1000)}s_visible_timeout`;
      options.onTimeout(reason);
    }, delay);
  };

  const handleVisibilityChange = (): void => {
    if (disposed || options.isConfirmed()) {
      clear();
      return;
    }
    if (isHidden()) {
      pauseCountdown();
    } else {
      armCountdown(true);
    }
  };

  detachVisibility = onVisibilityChange(handleVisibilityChange);

  if (options.isConfirmed()) {
    clear();
  } else if (!isHidden()) {
    armCountdown(false);
  }

  return { clear };
}

/**
 * Confirms hot-UI mount health using both rAF (fast foreground path) and a
 * sequential non-rAF `setTimeout` fallback chain (backgrounded WebView path where
 * Chromium suspends `requestAnimationFrame`). Fires `onConfirm` at most once.
 */
export function scheduleHotUiHealthConfirmation(
  options: HotUiHealthOptions
): HotUiHealthHandle {
  const settleDelayMs = Math.max(0, options.settleDelayMs ?? DEFAULT_HOT_UI_HEALTH_SETTLE_MS);
  const pollIntervals =
    options.fallbackPollIntervalsMs ?? DEFAULT_HOT_UI_HEALTH_FALLBACK_POLL_MS;
  const reqRaf = options.env?.requestAnimationFrame ?? defaultRequestAnimationFrame;
  const cancelRaf = options.env?.cancelAnimationFrame ?? defaultCancelAnimationFrame;
  const setTimer = options.env?.setTimeout ?? defaultSetTimeout;
  const clearTimer = options.env?.clearTimeout ?? defaultClearTimeout;

  let done = false;
  let rafId: number | null = null;
  let rafSettleTimerId: TimerHandle | null = null;
  let fallbackTimerId: TimerHandle | null = null;

  const cleanup = (): void => {
    if (rafId !== null) {
      cancelRaf(rafId);
      rafId = null;
    }
    if (rafSettleTimerId !== null) {
      clearTimer(rafSettleTimerId);
      rafSettleTimerId = null;
    }
    if (fallbackTimerId !== null) {
      clearTimer(fallbackTimerId);
      fallbackTimerId = null;
    }
  };

  const cancel = (): void => {
    if (done) {
      return;
    }
    done = true;
    cleanup();
  };

  const tryConfirm = (): boolean => {
    if (done) {
      return false;
    }
    if (options.isFatal()) {
      cancel();
      return false;
    }
    if (options.hasMountedDom()) {
      done = true;
      cleanup();
      options.onConfirm();
      return true;
    }
    return false;
  };

  const scheduleFallbackPoll = (index: number): void => {
    if (done || index >= pollIntervals.length) {
      return;
    }
    fallbackTimerId = setTimer(() => {
      fallbackTimerId = null;
      if (tryConfirm()) {
        return;
      }
      scheduleFallbackPoll(index + 1);
    }, Math.max(0, pollIntervals[index]));
  };

  rafId = reqRaf(() => {
    rafId = null;
    if (done) {
      return;
    }
    if (options.isFatal()) {
      cancel();
      return;
    }
    rafSettleTimerId = setTimer(() => {
      rafSettleTimerId = null;
      tryConfirm();
    }, settleDelayMs);
  });

  scheduleFallbackPoll(0);

  return { cancel };
}

import type { KeyboardEvent } from "react";

// Radix form controls are buttons, divs and spans instead of native inputs.
// Treat them like inputs at each stage key boundary (including the portaled
// select). Don't stop every keyup here: a key held before focus moved still
// needs its release delivered by the stage.
const formSlots = new Set([
  "switch", "checkbox", "radio-group-item",
  "select-trigger", "select-content", "select-item", "tabs-trigger",
]);

export function isLocalStageInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  const tag = el?.tagName?.toLowerCase();
  return (
    tag === "input" || tag === "textarea" || tag === "select" ||
    Boolean(el?.isContentEditable) || el?.getAttribute?.("role") === "slider" ||
    formSlots.has(el?.getAttribute?.("data-slot") ?? "")
  );
}

// Dismissing a panel can move focus to the canvas before keyup. Keep
// repeats and the release with the original control until a fresh keydown.
export function createStageInputGuard() {
  const local = new Set<string>();
  return {
    down({ target, code, repeat }: Pick<globalThis.KeyboardEvent, "target" | "code" | "repeat">) {
      if (isLocalStageInput(target)) {
        local.add(code);
        return true;
      }
      if (!repeat) local.delete(code);
      return local.has(code);
    },
    up({ target, code }: Pick<globalThis.KeyboardEvent, "target" | "code">) {
      return local.delete(code) || isLocalStageInput(target);
    },
    clear() { local.clear(); },
  };
}

// Navigation in local overlays must not bubble into the window's remote-key
// listener. Never intercept modifiers, text composition or the remote IME.
function containNavigation(event: KeyboardEvent<HTMLElement>) {
  if (
    isLocalStageInput(event.target) || event.metaKey || event.ctrlKey || event.altKey ||
    event.nativeEvent.isComposing ||
    event.defaultPrevented || !event.currentTarget.contains(event.target as Node)
  ) return;
  if (!["Tab", "Enter", " ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.stopPropagation();
  if (event.key === "Enter" && event.target instanceof HTMLButtonElement && !event.target.hasAttribute("aria-haspopup")) {
    // Activate on release. If a dialog closes on keydown, the keyup would land
    // on the video canvas instead of the local button that received keydown.
    event.preventDefault();
    if (event.type === "keyup") event.target.click();
  }
}

export const panelNavigation = {
  onKeyDown: containNavigation,
  onKeyUp: containNavigation,
};

import type { KeyboardEvent } from "react";

// Navigation in local overlays must not bubble into the window's remote-key
// listener. Never intercept modifiers, text composition or the remote IME.
function containNavigation(event: KeyboardEvent<HTMLElement>) {
  if (
    event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing ||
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

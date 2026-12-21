export const RADIX_PORTAL_SELECTOR =
  '[data-slot="popover-content"], [data-radix-popper-content-wrapper], [data-slot="select-content"], [data-slot="dropdown-menu-content"], [data-slot="dialog-content"], [data-slot="dialog-overlay"]';

export const OPEN_NESTED_PORTAL_SELECTOR =
  '[data-slot="popover-content"][data-state="open"], [data-slot="select-content"][data-state="open"], [data-slot="dropdown-menu-content"][data-state="open"]';

/**
 * Grace period before auto-hiding the overlay top bar after `mouseleave`, giving users enough
 * time to travel from the center expand tab to the far-right control panel button (`fb_cfccfa39`).
 */
export const OVERLAY_BAR_MOUSE_LEAVE_DELAY_MS = 750;

export interface StageOverlayPointerDownParams {
  insideBar: boolean;
  insidePullTab: boolean;
  insideFb: boolean;
  insideSelectMenu: boolean;
  insideRadixPortal: boolean;
  hasOpenNestedPortal: boolean;
}

/**
 * Determines whether a capture-phase `pointerdown` should dismiss the stage control panel /
 * overlay top bar. While a nested Radix modal portal (Select/Popover/Dropdown) is open, Radix
 * sets `document.body.style.pointerEvents = "none"`, so clicking the trigger a second time
 * delivers `ev.target === document.documentElement`; let Radix dismiss only the nested popup.
 */
export function shouldDismissStageOverlayOnPointerDown(
  params: StageOverlayPointerDownParams
): boolean {
  if (params.hasOpenNestedPortal) return false;
  return (
    !params.insideBar &&
    !params.insidePullTab &&
    !params.insideFb &&
    !params.insideSelectMenu &&
    !params.insideRadixPortal
  );
}

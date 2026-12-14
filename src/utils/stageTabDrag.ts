/**
 * Pure geometry and immutable array helpers for Chrome-style draggable stage tabs.
 */

export const TAB_DRAG_START_DISTANCE_PX = 6;
export const TAB_TEAR_OFF_VERTICAL_DELTA_PX = 38;
export const TAB_TEAR_OFF_TOP_DELTA_PX = 26;
export const TAB_TEAR_OFF_HORIZONTAL_MARGIN_PX = 36;

export interface TabStripRectLike {
  left: number;
  right: number;
  top?: number;
  bottom?: number;
  width?: number;
  height?: number;
}

/**
 * Returns `true` once the pointer has moved at least `TAB_DRAG_START_DISTANCE_PX` (6px)
 * from the initial `pointerdown` coordinates.
 */
export function hasCrossedDragThreshold(
  startX: number,
  startY: number,
  curX: number,
  curY: number
): boolean {
  if (
    !Number.isFinite(startX) ||
    !Number.isFinite(startY) ||
    !Number.isFinite(curX) ||
    !Number.isFinite(curY)
  ) {
    return false;
  }
  return Math.hypot(curX - startX, curY - startY) >= TAB_DRAG_START_DISTANCE_PX;
}

/**
 * Determines whether a dragged tab has been pulled outside the tab strip tear-off bounds
 * (either vertically past `TAB_TEAR_OFF_VERTICAL_DELTA_PX` / `TAB_TEAR_OFF_TOP_DELTA_PX`,
 * horizontally outside `trackRect` ± 36px, or when `trackRect` has no horizontal room).
 */
export function shouldDetachDraggedTab(params: {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  trackRect: TabStripRectLike | null | undefined;
}): boolean {
  const { startY, curX, curY, trackRect } = params;
  if (!trackRect) {
    return true;
  }
  const trackWidth =
    typeof trackRect.width === "number" ? trackRect.width : trackRect.right - trackRect.left;
  if (!Number.isFinite(trackWidth) || trackWidth <= 0 || trackRect.right <= trackRect.left) {
    return true;
  }
  if (
    curY - startY > TAB_TEAR_OFF_VERTICAL_DELTA_PX ||
    startY - curY > TAB_TEAR_OFF_TOP_DELTA_PX
  ) {
    return true;
  }
  if (
    curX < trackRect.left - TAB_TEAR_OFF_HORIZONTAL_MARGIN_PX ||
    curX > trackRect.right + TAB_TEAR_OFF_HORIZONTAL_MARGIN_PX
  ) {
    return true;
  }
  return false;
}

/**
 * Computes the target insertion index (`0..=tabRects.length - 1`) for a dragged tab
 * based on pointer X relative to the midpoints of sibling tabs.
 */
export function computeReorderInsertIndex(
  curX: number,
  tabRects: ReadonlyArray<TabStripRectLike>,
  draggedIndex: number
): number {
  const count = tabRects.length;
  if (count <= 1) return 0;

  const hasValidDragged =
    Number.isInteger(draggedIndex) && draggedIndex >= 0 && draggedIndex < count;
  let insertIndex = 0;

  for (let i = 0; i < count; i++) {
    if (hasValidDragged && i === draggedIndex) continue;
    const rect = tabRects[i];
    const mid = (rect.left + rect.right) / 2;
    if (curX >= mid) {
      insertIndex += 1;
    }
  }

  return Math.max(0, Math.min(count - 1, insertIndex));
}

/**
 * Returns a new array with the element at `fromIndex` moved to `toIndex`.
 */
export function reorderTabList<T>(
  tabs: readonly T[],
  fromIndex: number,
  toIndex: number
): T[] {
  const count = tabs.length;
  if (
    count <= 1 ||
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= count ||
    toIndex < 0 ||
    toIndex >= count ||
    fromIndex === toIndex
  ) {
    return [...tabs];
  }
  const next = [...tabs];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

// Measure the VT surface itself. Headers, split gaps and banners live outside it.
export function terminalGridSize(
  rect: Pick<DOMRect, "width" | "height">,
  style: Pick<CSSStyleDeclaration, "paddingLeft" | "paddingRight" | "paddingTop" | "paddingBottom" | "lineHeight">,
  charWidth: number
) {
  const width = rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = rect.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const lineHeight = parseFloat(style.lineHeight);
  if (!(width > 0 && height > 0 && charWidth > 0 && lineHeight > 0)) return null;
  return {
    cols: Math.max(20, Math.min(300, Math.floor(width / charWidth))),
    rows: Math.max(6, Math.min(140, Math.floor(height / lineHeight))),
    pxW: Math.floor(width),
    pxH: Math.floor(height),
  };
}

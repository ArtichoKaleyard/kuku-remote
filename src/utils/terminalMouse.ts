// WebKit needs the original primary press to start selection. Only report a
// completed click to the remote program if the gesture left no selection.
export function terminalMouseAction(
  clientPlatform: string | undefined,
  event: Pick<MouseEvent, "type" | "button" | "shiftKey" | "altKey">,
  hasSelection: boolean
): "press" | "release" | "click" | null {
  if (event.shiftKey || event.altKey) return null;
  if (clientPlatform === "macos" && event.button === 0) {
    return event.type === "click" && !hasSelection ? "click" : null;
  }
  if (event.type === "mousedown") return "press";
  if (event.type === "mouseup") return "release";
  return null;
}

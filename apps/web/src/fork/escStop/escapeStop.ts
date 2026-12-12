/**
 * Fork-only: chat shortcuts resolve on window capture, before composer menus or a held send see
 * Escape, so an Escape stop waits for the same event's window bubble and runs only if nothing
 * prevented or stopped it. Returns false for other keys, which the caller stops on at once.
 */
export function deferStopToUnclaimedEscape(
  event: KeyboardEvent,
  stop: () => void,
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
): boolean {
  if (event.key !== "Escape") return false;
  if (event.repeat || event.isComposing || event.keyCode === 229) return true;
  // Upstream already deferred bare Escape to the bubble phase in useChatShortcuts.
  if (event.eventPhase !== Event.CAPTURING_PHASE) return false;
  const onBubble = (bubbled: Event) => {
    target.removeEventListener("keydown", onBubble);
    if (bubbled === event && !bubbled.defaultPrevented) {
      bubbled.preventDefault();
      stop();
    }
  };
  target.addEventListener("keydown", onBubble);
  // A handler that stopped propagation leaves the listener unreached; drop it before the next key.
  setTimeout(() => target.removeEventListener("keydown", onBubble), 0);
  return true;
}

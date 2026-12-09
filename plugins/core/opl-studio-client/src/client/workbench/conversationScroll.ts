const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

export function findConversationScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (!element || typeof globalThis.getComputedStyle !== "function") return null;
  let cursor = element.parentElement;
  while (cursor) {
    const overflowY = globalThis.getComputedStyle(cursor).overflowY;
    if (SCROLLABLE_OVERFLOW.has(overflowY)) return cursor;
    cursor = cursor.parentElement;
  }
  return null;
}

export function applyConversationScrollPosition(
  element: HTMLElement | null,
  { toBottom }: { toBottom: boolean }
): boolean {
  if (!element) return false;
  const scroller = findConversationScrollContainer(element);
  if (scroller) {
    scroller.scrollTop = toBottom ? scroller.scrollHeight : 0;
    return true;
  }
  element.scrollIntoView?.({ block: toBottom ? "end" : "start" });
  return false;
}

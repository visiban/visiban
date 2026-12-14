/**
 * #3122 — a scroll written to keep content still on screen: the board's `scrollTop` compensation while the tabs row
 * animates its height (`useBoardChromeCollapse`). Nothing the user sees moves, so it is never the user's scroll, and
 * a listener that closes an anchored menu "because the page moved under it" (`useAnchoredPlacement`'s
 * `onOutsideScroll`) must let it pass. Without this, `.` pressed while the row is still folding opens Board actions
 * and the next compensation frame closes it.
 *
 * The record is the position written, not a "skip the next event" flag: several writes in one frame coalesce into one
 * `scroll` event, and a leftover flag would swallow the user's next real scroll. It holds only while the element is
 * still at that position; a scroll that lands anywhere else, or `clearCompensatingScroll` on new user input, ends it.
 * Reading it never consumes it, so every listener on the same event (capture or target phase, in any order) agrees.
 */
const written = new WeakMap<Element, number>();

/** Record that `el.scrollTop` was just set to `top` to keep content still. */
export function noteCompensatingScroll(el: Element, top: number): void {
  written.set(el, top);
}

/** User input on `el` (a wheel, touch, scrollbar press): its next scroll is the user's, whatever position it reaches. */
export function clearCompensatingScroll(el: Element): void {
  written.delete(el);
}

/** True when a `scroll` event on `target` is a compensation scroll, not the content moving. */
export function isCompensatingScroll(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const top = written.get(target);
  if (top === undefined) return false;
  if (Math.abs(target.scrollTop - top) < 1) return true;
  written.delete(target);
  return false;
}

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * #3123 — the board toolbar's give-way order. The toolbar is one measured row (`flex-nowrap`); when its controls are wider
 * than the row, they give way one step at a time, in this fixed order, never by breakpoint:
 *
 * 1. Counts shorten to "29 cards" (the full text moves to the tooltip and the accessible name).
 * 2. The View child-board hint shortens to a badge (#3125; on a board with no hint this step changes nothing and the next
 *    measurement moves straight on).
 * 3. Quick filters drop their word (it stays as the accessible name and the tooltip).
 * 4. Shown tabs take their own line above the row.
 * 5. Counts hide, and + Column becomes an icon button.
 *
 * Filters, Lanes, View, the active-filter count and the child-board count never give way. If the row still
 * overflows at step 5 the caller lets it wrap, so the page never scrolls sideways.
 *
 * Measured, so wider font metrics (macOS system-ui, a user's fallback font, a zoom level) are covered the same as
 * the CI fonts (#3077). Each decision reads `scrollWidth` against `clientWidth` in a layout effect, so every step
 * lands before paint: no frame ever shows a wrapped or clipped row. Stepping back needs room for the width the
 * previous step overflowed at, which keeps a row on the edge from flickering between two steps.
 */
export const GIVE_WAY_LAST_STEP = 5;

export function useToolbarGiveWay(rowEl: HTMLElement | null, enabled: boolean, contentKey: string): number {
  const [step, setStep] = useState(0);
  // needAt[s]: the row's scrollWidth when it overflowed at step s. Cleared when the content changes, so a shorter
  // count or label gets the earlier steps back.
  const needAt = useRef<number[]>([]);
  // Bumped whenever the row or one of its controls changes size (a longer count, a renamed lane order), so the
  // row is measured again without a render of its own.
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!rowEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    ro.observe(rowEl);
    for (const child of Array.from(rowEl.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [rowEl, contentKey, step]);

  useLayoutEffect(() => { needAt.current = []; }, [contentKey]);

  useLayoutEffect(() => {
    if (!enabled) {
      if (step !== 0) setStep(0);
      return;
    }
    if (!rowEl) return;
    const avail = rowEl.clientWidth;
    const need = rowEl.scrollWidth;
    if (need > avail + 1) {
      if (step < GIVE_WAY_LAST_STEP) {
        needAt.current[step] = need;
        setStep(step + 1);
      }
    } else if (step > 0) {
      const prev = needAt.current[step - 1];
      if (prev === undefined || prev <= avail) setStep(step - 1);
    }
  }, [rowEl, enabled, contentKey, step, tick]);

  return enabled ? step : 0;
}

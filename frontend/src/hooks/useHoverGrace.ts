import { useCallback, useEffect, useRef } from "react";

export const HOVER_GRACE_MS = 100;

/**
 * WCAG 1.4.13 "hoverable" (#3452): the pointer has to cross the gap between a trigger and its hand-rolled
 * tooltip, so leaving either one ends the hover late, and entering either one cancels. `later` keeps the
 * first pending call: a window pointermove guard calls it on every move, and restarting would never fire.
 */
export function useHoverGrace() {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const later = useCallback((end: () => void) => {
    if (timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      end();
    }, HOVER_GRACE_MS);
  }, []);
  useEffect(() => cancel, [cancel]);
  return { cancel, later };
}

import { useRef, type TouchEvent } from "react";

/** How far (px) a downward drag must travel before it counts as a dismiss. */
export const SWIPE_DISMISS_DISTANCE = 64;

/**
 * Swipe down on a bottom sheet's grab area to dismiss it (#2702). Touch props
 * go on the handle and title, never on the scrolling body, so scrolling the
 * sheet's content can never close it. A mostly sideways drag is ignored.
 */
export function useSwipeDownDismiss(onDismiss: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (e: TouchEvent) => {
      const t = e.touches[0];
      start.current = t ? { x: t.clientX, y: t.clientY } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const s = start.current;
      start.current = null;
      const t = e.changedTouches[0];
      if (!s || !t) return;
      const dy = t.clientY - s.y;
      if (dy >= SWIPE_DISMISS_DISTANCE && dy > Math.abs(t.clientX - s.x)) onDismiss();
    },
    onTouchCancel: () => { start.current = null; },
  };
}

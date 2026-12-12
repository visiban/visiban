import { useLayoutEffect, useRef, useState } from "react";

/** Whole seconds left until `deadline` (an ISO time), never below 0; 0 for a null deadline. */
export function secondsLeft(deadline: string | null, nowMs: number = Date.now()): number {
  if (!deadline) return 0;
  const end = Date.parse(deadline);
  if (Number.isNaN(end)) return 0;
  return Math.max(0, Math.ceil((end - nowMs) / 1000));
}

/**
 * A seconds countdown to a server deadline (#3032, the move undo window).
 *
 * Computed from the deadline on every render and tick rather than
 * decremented, so a throttled background tab never drifts from the server's
 * window. Stops ticking at 0. The app's other clocks are minute clocks
 * (`useSharedMinuteClock`), too coarse for a 10-second window.
 *
 * The returned value is read from the clock at render time, and the hook's
 * state is only a re-render trigger. It re-renders whenever the clock's value
 * differs from what the last render showed, checked again when the effect
 * starts. An earlier version kept the seconds in state, initialized at mount
 * and re-read only in a passive effect: when that effect ran after the
 * deadline (a slow render, or an effect flushed late), the state was already
 * 0, setting 0 again re-rendered nothing, and a caller that read the clock at
 * render time kept showing "Undo · 1s" forever.
 */
export function useCountdownSeconds(deadline: string | null): number {
  const [, setTick] = useState(0);
  const shown = secondsLeft(deadline);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  // A layout effect, so the countdown is armed in the same commit that first paints the deadline:
  // a passive effect can run a macrotask later, leaving a painted "Undo · Ns" with no clock behind it.
  useLayoutEffect(() => {
    if (!deadline) return;
    const sync = () => {
      const next = secondsLeft(deadline);
      if (next !== shownRef.current) setTick((t) => t + 1);
      return next;
    };
    if (sync() <= 0) return;
    const id = window.setInterval(() => {
      if (sync() <= 0) window.clearInterval(id);
    }, 250);
    return () => window.clearInterval(id);
  }, [deadline]);
  return shown;
}

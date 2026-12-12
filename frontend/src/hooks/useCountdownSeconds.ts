import { useEffect, useState } from "react";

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
 * Computed from the deadline on every tick rather than decremented, so a
 * throttled background tab never drifts from the server's window. Stops
 * ticking at 0. The app's other clocks are minute clocks
 * (`useSharedMinuteClock`), too coarse for a 10-second window.
 */
export function useCountdownSeconds(deadline: string | null): number {
  const [left, setLeft] = useState(() => secondsLeft(deadline));
  useEffect(() => {
    setLeft(secondsLeft(deadline));
    if (!deadline) return;
    const id = window.setInterval(() => {
      const next = secondsLeft(deadline);
      setLeft(next);
      if (next <= 0) window.clearInterval(id);
    }, 250);
    return () => window.clearInterval(id);
  }, [deadline]);
  return left;
}

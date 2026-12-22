import { useEffect, useState } from "react";

/** Below the 24.8-day limit past which `setTimeout` overflows and fires at once. */
const MAX_TIMER_MS = 6 * 60 * 60_000;

/**
 * The current time, re-read as each of `boundaries` passes (#1128), so a component can switch state
 * at an instant it already knows without polling or fetching. `null` and unparseable (NaN) entries
 * are ignored.
 *
 * The returned value may be older than the clock but never by a boundary: the next timer is aimed
 * from that value, so a boundary passed while nothing was watching fires at once.
 */
export function useNowAtBoundaries(boundaries: readonly (number | null)[]): number {
  const [now, setNow] = useState(() => Date.now());
  const upcoming = boundaries.filter((b): b is number => b !== null && b > now);
  const next = upcoming.length > 0 ? Math.min(...upcoming) : null;

  useEffect(() => {
    if (next === null) return;
    const delay = Math.min(Math.max(0, next - Date.now()), MAX_TIMER_MS);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [next, now]);

  return now;
}

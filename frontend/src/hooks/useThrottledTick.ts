import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A counter that says "read again", raised by `bump` at most once per `everyMs` (#1387). Trailing, so steady traffic
 * cannot postpone it for good, with up to 500ms of jitter so viewers of one busy board don't re-read in lockstep. A
 * hidden tab raises nothing; it raises once when shown again. `bump` does nothing while `enabled()` is false.
 */
export function useThrottledTick(everyMs: number, enabled: () => boolean): { tick: number; bump: () => void } {
  const [tick, setTick] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef(0);
  const missed = useRef(false);
  const enabledRef = useRef(enabled);
  useEffect(() => { enabledRef.current = enabled; });
  const bump = useCallback(() => {
    if (!enabledRef.current() || timer.current) return;
    if (document.hidden) { missed.current = true; return; }
    // Jitter only, not security-sensitive.
    const wait = Math.max(0, last.current + everyMs - Date.now()) + Math.floor(Math.random() * 500);
    timer.current = setTimeout(() => {
      timer.current = null;
      if (document.hidden) { missed.current = true; return; }
      last.current = Date.now();
      setTick((n) => n + 1);
    }, wait);
  }, [everyMs]);
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden && missed.current) { missed.current = false; bump(); }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [bump]);
  return { tick, bump };
}

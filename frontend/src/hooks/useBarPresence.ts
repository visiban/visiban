import { useEffect, useState } from "react";

export const BAR_ANIMATION_MS = 150;

type Phase = "closed" | "entering" | "expanding" | "open" | "leaving";

/** No animation under reduced motion, or where media queries cannot say (no `matchMedia`). */
function instant(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * #2744 — keeps the filter bar mounted for its 150ms hide animation and grows it from nothing on show.
 * `mounted` follows `shown` at once on the way in (focus can move into the bar in the same commit);
 * `expanded` is the height target; `animating` is when the content must be clipped. A bar already shown on
 * first render does not animate, and under reduced motion it appears and disappears at once.
 */
export function useBarPresence(shown: boolean) {
  const [phase, setPhase] = useState<Phase>(shown ? "open" : "closed");
  const [wasShown, setWasShown] = useState(shown);
  if (shown !== wasShown) {
    setWasShown(shown);
    setPhase(instant() ? (shown ? "open" : "closed") : shown ? "entering" : "leaving");
  }
  useEffect(() => {
    if (phase === "entering") {
      // One painted frame at zero height, or there is nothing to transition from.
      let second = 0;
      const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setPhase("expanding")); });
      return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }
    if (phase === "expanding" || phase === "leaving") {
      const timer = setTimeout(() => setPhase(phase === "leaving" ? "closed" : "open"), BAR_ANIMATION_MS);
      return () => clearTimeout(timer);
    }
  }, [phase]);
  return {
    mounted: phase !== "closed",
    expanded: phase === "expanding" || phase === "open",
    animating: phase !== "open" && phase !== "closed",
    leaving: phase === "leaving",
  };
}

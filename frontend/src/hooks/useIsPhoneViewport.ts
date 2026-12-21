import { useEffect, useState } from "react";

// Phone width for the redesigned board (#2277): below Tailwind's `sm` (640px).
// Tablets keep the multi-column grid, which scrolls sideways inside its own box.
const PHONE_VIEWPORT_QUERY = "(max-width: 639px)";
// #3253 — the board toolbar's phone layout starts below 600px, not at `sm`. Its CSS uses
// `max-[599px]:` / `min-[600px]:`, and these two must stay in step.
const BOARD_PHONE_VIEWPORT_QUERY = "(max-width: 599px)";
const STACKED_RAIL_QUERY = "(max-width: 1023px)";

function readInitial(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(query).matches;
}

function useViewportQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => readInitial(query));

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);

  return matches;
}

/**
 * True on a phone. `"app"` (default) is narrower than 640px, the app shell's phone width; `"board"` is narrower
 * than 600px, where the board toolbar switches to its phone layout (#3253). The scope is optional so existing
 * callers and mocks keep working.
 */
export function useIsPhoneViewport(scope: "app" | "board" = "app"): boolean {
  return useViewportQuery(scope === "board" ? BOARD_PHONE_VIEWPORT_QUERY : PHONE_VIEWPORT_QUERY);
}

/** True below Tailwind's `lg`, where `OverviewLayout` stacks its side column under the content. */
export function useIsStackedRail(): boolean {
  return useViewportQuery(STACKED_RAIL_QUERY);
}

import { useEffect, useState } from "react";

// Phone width for the redesigned board (#2277): below Tailwind's `sm` (640px).
// Tablets keep the multi-column grid, which scrolls sideways inside its own box.
const PHONE_VIEWPORT_QUERY = "(max-width: 639px)";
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

/** True while the viewport is narrower than 640px (phone layout). */
export function useIsPhoneViewport(): boolean {
  return useViewportQuery(PHONE_VIEWPORT_QUERY);
}

/** True below Tailwind's `lg`, where `OverviewLayout` stacks its side column under the content. */
export function useIsStackedRail(): boolean {
  return useViewportQuery(STACKED_RAIL_QUERY);
}

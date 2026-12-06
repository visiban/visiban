import { useEffect, useState } from "react";

function matches(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia(query).matches;
}

/**
 * True while the viewport is at least `px` wide (matchMedia, like useIsPhoneViewport).
 * Used where a layout must put controls in a different DOM position by width, so the
 * tab order follows what is on screen instead of CSS `order` (#2861, #2926). With no
 * matchMedia (a test harness) it assumes wide.
 */
export function useMinWidth(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  const [wide, setWide] = useState<boolean>(() => matches(query));
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return wide;
}

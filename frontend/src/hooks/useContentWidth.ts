import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { resetTextWidthCache } from "../utils/textWidth";

/**
 * The content-box width (px, floored) of `ref`'s element, or of its descendant matching `selector`,
 * followed with a ResizeObserver (#2910: a pinned-field chip reserves its value's width against
 * this). Returns 0 while `enabled` is false, before layout, and where there is no layout (jsdom), so
 * callers treat 0 as "unknown".
 */
export function useContentWidth(ref: RefObject<HTMLElement | null>, enabled: boolean, selector: string | null = null): number {
  const [width, setWidth] = useState(0);
  // A text width measured before the web font loaded is stale: re-measure once fonts are ready.
  const [, setFontEpoch] = useState(0);
  useEffect(() => {
    if (!enabled || typeof document === "undefined" || !document.fonts || document.fonts.status === "loaded") return;
    let live = true;
    void document.fonts.ready.then(() => {
      if (!live) return;
      resetTextWidthCache();
      setFontEpoch((n) => n + 1);
    });
    return () => { live = false; };
  }, [enabled]);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!enabled || !root) {
      setWidth(0);
      return;
    }
    const target = (selector ? root.querySelector<HTMLElement>(selector) : root) ?? root;
    const read = () => {
      const cs = getComputedStyle(target);
      const w = target.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      setWidth(w > 0 ? Math.floor(w) : 0);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(target);
    return () => ro.disconnect();
  }, [ref, enabled, selector]);
  return width;
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { resetTextWidthCache } from "../utils/textWidth";
import { subscribeResize } from "./useSharedResizeObserver";

/** The element's content-box width in whole pixels; 0 = not laid out. */
export function contentWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const w = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  return w > 0 ? Math.floor(w) : 0;
}

/**
 * The content-box width (px, floored) of `ref`'s element, or of its descendant matching `selector`,
 * followed with the shared ResizeObserver (#2910: a pinned-field chip reserves its value's width against
 * this). Returns 0 while `enabled` is false, before layout, and where there is no layout (jsdom), so
 * callers treat 0 as "unknown".
 */
export function useContentWidth(ref: RefObject<HTMLElement | null>, enabled: boolean, selector: string | null = null): number {
  const [width, setState] = useState(0);
  // Compared against a ref: a setter called with the current value right after an update still costs a commit (#3329).
  const widthRef = useRef(0);
  const setWidth = useCallback((w: number) => {
    if (widthRef.current === w) return;
    widthRef.current = w;
    setState(w);
  }, []);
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
    const read = () => setWidth(contentWidth(target));
    read();
    return subscribeResize(target, read);
  }, [ref, enabled, selector, setWidth]);
  return width;
}

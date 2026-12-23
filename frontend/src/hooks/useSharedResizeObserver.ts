import { useLayoutEffect, useRef } from "react";

/**
 * #3317: one module-level ResizeObserver for every element that asks, instead of one per card. A board of about
 * 1,000 Compact cards would otherwise hold 1,000 observers, each with its own delivery. Callbacks are kept in a
 * WeakMap keyed by element, so an unmounted card that was never unobserved still cannot leak its closure.
 */
type Callback = (width: number) => void;

let observer: ResizeObserver | null = null;
let callbacks = new WeakMap<Element, Set<Callback>>();

function sharedObserver(): ResizeObserver | null {
  if (observer) return observer;
  if (typeof ResizeObserver === "undefined") return null;
  observer = new ResizeObserver((entries) => {
    for (const entry of entries) callbacks.get(entry.target)?.forEach((cb) => cb(entry.contentRect.width));
  });
  return observer;
}

/** Test seam: forget the shared observer, so a test that stubs ResizeObserver gets a fresh one. */
export function resetSharedResizeObserverForTests(): void {
  observer?.disconnect();
  observer = null;
  callbacks = new WeakMap();
}

/**
 * Adds `cb` to the element's subscribers; returns the unsubscribe. One element can have several (#3329: the Dense
 * row's width and its drop plan), and all run in one delivery, so React batches their updates into one commit.
 */
export function subscribeResize(el: Element, cb: Callback): () => void {
  const ro = sharedObserver();
  if (!ro) return () => {};
  const set = callbacks.get(el) ?? new Set<Callback>();
  callbacks.set(el, set);
  set.add(cb);
  if (set.size === 1) ro.observe(el);
  return () => {
    set.delete(cb);
    if (set.size > 0 || callbacks.get(el) !== set) return;
    callbacks.delete(el);
    ro.unobserve(el);
  };
}

/**
 * Calls `onResize(width)` when `ref`'s content width changes. The first delivery (the observer reports every newly
 * observed element once) is skipped when the width equals the one measured at mount, so mounting N cards costs no
 * second render each. `enabled` false: not observed at all.
 */
export function useSharedResizeObserver(ref: React.RefObject<HTMLElement | null>, onResize: Callback, enabled = true): void {
  const cb = useRef(onResize);
  cb.current = onResize;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    let last: number | null = el.clientWidth;
    return subscribeResize(el, (w) => {
      if (last !== null && Math.round(w) === Math.round(last)) { last = null; return; }
      last = null;
      cb.current(w);
    });
  }, [ref, enabled]);
}

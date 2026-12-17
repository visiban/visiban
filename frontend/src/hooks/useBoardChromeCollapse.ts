import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { clearCompensatingScroll, isCompensatingScroll, noteCompensatingScroll } from "../utils/compensatingScroll";

/** Collapse once the board has been scrolled past this many pixels by the user (#2927). */
export const CHROME_COLLAPSE_AT = 120;
/** Expand again only near the top, so the row never flickers between the two thresholds. */
export const CHROME_EXPAND_AT = 8;
/**
 * How long after a wheel, touch or scrollbar press a `scroll` event still counts as the user's. A scroll with no
 * recent input mark came from focus moving or `scrollIntoView`, and must never collapse or expand the row.
 */
export const USER_SCROLL_WINDOW_MS = 250;
/**
 * Anything open that the collapse must not move under: a menu, a popover dialog or a modal. They are portaled, so
 * the probe is document-wide, and it runs only when a threshold is crossed, never per scroll event.
 */
/** While a crossing is held back by an open overlay or focus in the row, how often it is checked again. */
export const PENDING_RECHECK_MS = 250;
export const OPEN_OVERLAY_SELECTOR = '[role="dialog"],[role="alertdialog"],[role="menu"],[aria-modal="true"]';

/**
 * Focus the user can see (keyboard, or a programmatic move after one) holds the row open; the focus Chromium gives a
 * clicked tab or button does not, or the row would never collapse after a click. A browser whose selector engine
 * throws on `:focus-visible` falls back to freezing, the safe side.
 */
function isVisibleFocus(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

export interface BoardChromeCollapseOptions {
  /** The board's own scroll container (`[data-board-scroll]`); the page never scrolls. */
  scrollEl: HTMLElement | null;
  /**
   * The tabs row wrapper. Focus inside it freezes the state, and its height change is taken off `scrollTop`
   * so the cards stay where they are while the row animates.
   */
  chromeEl: HTMLElement | null;
  /**
   * What the DOM cannot show: a drag (mouse or keyboard) or Move to. No change now, checked again when this turns
   * false. Open menus and dialogs are found by `OPEN_OVERLAY_SELECTOR` instead of threading every modal's state.
   */
  frozen: boolean;
  /** Phones, a degraded connection, the drawer: the row is shown and stays shown. */
  forceExpanded: boolean;
  /** Any change (board id, tab) resets to expanded, as on load. */
  resetKey: unknown;
}

/**
 * #2927 — the tabs row collapses into the toolbar's Board menu while the user works deep in a long board.
 *
 * Performance: one passive `scroll` listener reads `scrollTop` and compares it with two thresholds; React state
 * changes only when a threshold is crossed, so BoardView re-renders twice per collapse cycle, never per frame.
 */
export function useBoardChromeCollapse({ scrollEl, chromeEl, frozen, forceExpanded, resetKey }: BoardChromeCollapseOptions) {
  const [collapsed, setCollapsed] = useState(false);
  const collapsedRef = useRef(false);
  const lastInputAt = useRef(-Infinity);
  const scrollbarDrag = useRef(false);
  // A user scroll seen while frozen: the thresholds are checked again when the freeze ends.
  const pendingRef = useRef(false);
  // After expand() (Show board tabs, the drawer, `.`), the row stays until the user is back near the top.
  const latchRef = useRef(false);
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const forceRef = useRef(forceExpanded);
  forceRef.current = forceExpanded;
  const chromeRef = useRef(chromeEl);
  chromeRef.current = chromeEl;

  const apply = useCallback((next: boolean) => {
    if (collapsedRef.current === next) return;
    collapsedRef.current = next;
    setCollapsed(next);
  }, []);

  const expand = useCallback(() => {
    if (collapsedRef.current) latchRef.current = true;
    apply(false);
  }, [apply]);

  /** Frozen by state, or by focus inside the tabs row (read at decision time, so no focus listener is needed). */
  const isFrozen = () => {
    if (frozenRef.current) return true;
    const active = document.activeElement;
    if (active && chromeRef.current?.contains(active) && isVisibleFocus(active)) return true;
    // A closed panel kept mounted under `hidden` (the Lanes menu, #3124) is not open.
    return Array.from(document.querySelectorAll(OPEN_OVERLAY_SELECTOR)).some((el) => !el.closest("[hidden]"));
  };

  const evaluate = useCallback(() => {
    if (!scrollEl) return;
    const top = scrollEl.scrollTop;
    if (top < CHROME_EXPAND_AT) latchRef.current = false;
    if (!collapsedRef.current && top > CHROME_COLLAPSE_AT && !latchRef.current) apply(true);
    else if (collapsedRef.current && top < CHROME_EXPAND_AT) apply(false);
    // apply is stable; scrollEl is the only input.
  }, [scrollEl, apply]);

  useEffect(() => {
    if (!scrollEl) return;
    // The scroll our own scrollTop compensation causes is never a user scroll (utils/compensatingScroll, shared with
    // every anchored menu, which must not close on it either, #3122). Any new input mark ends the record.
    const mark = () => { lastInputAt.current = performance.now(); clearCompensatingScroll(scrollEl); };
    // A press on the element itself, past its client box, is a press on its scrollbar.
    const onPointerDown = (e: PointerEvent) => {
      if (e.target !== scrollEl) return;
      const r = scrollEl.getBoundingClientRect();
      if (e.clientX - r.left >= scrollEl.clientWidth || e.clientY - r.top >= scrollEl.clientHeight) {
        scrollbarDrag.current = true;
        mark();
      }
    };
    const onPointerUp = () => { scrollbarDrag.current = false; };
    const onScroll = () => {
      if (isCompensatingScroll(scrollEl)) return;
      const t = performance.now();
      const fromUser = scrollbarDrag.current || t - lastInputAt.current <= USER_SCROLL_WINDOW_MS;
      if (!fromUser || forceRef.current) return;
      // Trackpad inertia and touch momentum keep scrolling after the last input event: a chain of scroll events
      // that started with the user's input stays the user's.
      lastInputAt.current = t;
      const top = scrollEl.scrollTop;
      const crossing = collapsedRef.current ? top < CHROME_EXPAND_AT : top > CHROME_COLLAPSE_AT;
      if (!crossing) { if (top < CHROME_EXPAND_AT) latchRef.current = false; return; }
      if (isFrozen()) { holdBack(); return; }
      evaluate();
    };
    // A freeze the DOM shows (an open menu or dialog, focus in the row) ends without a React change, so a held-back
    // crossing is checked again on a timer that runs only while one is pending.
    let recheck = 0;
    const holdBack = () => {
      pendingRef.current = true;
      if (recheck) return;
      recheck = window.setInterval(() => {
        if (!pendingRef.current || forceRef.current) { window.clearInterval(recheck); recheck = 0; return; }
        if (isFrozen()) return;
        pendingRef.current = false;
        window.clearInterval(recheck);
        recheck = 0;
        evaluate();
      }, PENDING_RECHECK_MS);
    };
    scrollEl.addEventListener("wheel", mark, { passive: true });
    scrollEl.addEventListener("touchmove", mark, { passive: true });
    scrollEl.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener("wheel", mark);
      scrollEl.removeEventListener("touchmove", mark);
      scrollEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      scrollEl.removeEventListener("scroll", onScroll);
      if (recheck) window.clearInterval(recheck);
    };
    // isFrozen reads refs only.
  }, [scrollEl, evaluate]);

  // The freeze ended: a user scroll it held back is checked now against where the board is.
  useEffect(() => {
    if (frozen || !pendingRef.current) return;
    pendingRef.current = false;
    if (!forceRef.current && !isFrozen()) evaluate();
  }, [frozen, evaluate]);

  // Never leave focus on a control that is about to go inert: if focus reached the row after the decision, the
  // collapse is undone before paint.
  useLayoutEffect(() => {
    if (!collapsed) return;
    const active = document.activeElement;
    if (active && chromeEl?.contains(active) && isVisibleFocus(active)) apply(false);
  }, [collapsed, chromeEl, apply]);

  useEffect(() => {
    if (forceExpanded) { pendingRef.current = false; apply(false); }
  }, [forceExpanded, apply]);

  useEffect(() => {
    pendingRef.current = false;
    latchRef.current = false;
    apply(false);
  }, [resetKey, apply]);

  // Keep the cards still while the row's height animates: whatever the row loses or gains comes off scrollTop.
  useEffect(() => {
    if (!scrollEl || !chromeEl || typeof ResizeObserver === "undefined") return;
    let last = chromeEl.getBoundingClientRect().height;
    const ro = new ResizeObserver(() => {
      const h = chromeEl.getBoundingClientRect().height;
      const delta = h - last;
      last = h;
      if (delta === 0) return;
      const next = Math.max(0, scrollEl.scrollTop + delta);
      if (next === scrollEl.scrollTop) return;
      scrollEl.scrollTop = next;
      noteCompensatingScroll(scrollEl, scrollEl.scrollTop);
    });
    ro.observe(chromeEl);
    return () => ro.disconnect();
  }, [scrollEl, chromeEl]);

  // Derived, not synced in an effect: when the connection degrades the row is shown in the same commit, so nothing
  // that changes in the same render (a live-region message) is ever committed while the row is still hidden.
  return { collapsed: collapsed && !forceExpanded, expand };
}

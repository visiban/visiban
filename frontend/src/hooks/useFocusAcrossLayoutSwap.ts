import { useEffect, useLayoutEffect, useRef } from "react";
import { findFocusMark, focusMarkOf, type FocusMark } from "../utils/focusMarks";

/** The marks of the focused element, or of the opener whose popover (named by its `aria-controls`) holds focus. */
function heldOpener(): FocusMark | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  for (const from of document.querySelectorAll<HTMLElement>("[data-focus-key][aria-controls]")) {
    if (document.getElementById(from.getAttribute("aria-controls") ?? "")?.contains(active)) return focusMarkOf(from);
  }
  // A dialog returns focus itself, to the opener it recorded (`useFocusTrap`).
  return active.closest('[aria-modal="true"]') ? null : focusMarkOf(active);
}

/**
 * For a layout swap that draws popover openers anew (#3593: the board crossing 600px). A marked element that held
 * focus, itself or through its popover, hands it to the element now carrying the same key, else to the stand-in its
 * key or group names (`utils/focusMarks.ts`): a phone board showing another column offers that column's tab (#3630).
 * Focus the person has since moved elsewhere is left alone.
 */
export function useFocusAcrossLayoutSwap(layout: unknown): void {
  const drawn = useRef(layout);
  const pending = useRef<FocusMark | null>(null);
  // The page header listens for the same width and can redraw first, dropping the focus before this render.
  const last = useRef<FocusMark | null>(null);
  useEffect(() => {
    // Focus can already be in the page header when the board arrives.
    last.current = heldOpener();
    const onFocusIn = () => { last.current = heldOpener(); };
    // A removed element blurs too, so look a moment later: still in the page means the person left it.
    const onFocusOut = (e: FocusEvent) => {
      const el = e.target as Node;
      if (!e.relatedTarget) queueMicrotask(() => { if (el.isConnected && document.activeElement === document.body) last.current = null; });
    };
    // The next press or key means the swap is over: a key still waiting must not pull focus later (#3630).
    const settle = () => {
      pending.current = null;
      if (last.current && !last.current.from.isConnected) last.current = null;
    };
    document.addEventListener("pointerdown", settle, true);
    document.addEventListener("keydown", settle, true);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("pointerdown", settle, true);
      document.removeEventListener("keydown", settle, true);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  // Read during render: the commit that follows removes the focused element.
  if (drawn.current !== layout) {
    drawn.current = layout;
    const dropped = document.activeElement === document.body && last.current && !last.current.from.isConnected;
    pending.current = heldOpener() ?? (dropped ? last.current : null);
  }
  // Every commit: an opener portaled into the page header arrives one commit after the swap.
  useLayoutEffect(() => {
    const held = pending.current;
    if (!held) return;
    const active = document.activeElement;
    if (active && active !== document.body) {
      if (active !== held.from) pending.current = null;
      return;
    }
    const next = findFocusMark(held);
    // While the old element is still in the page only its new self counts, never a stand-in.
    if (!next || (held.from.isConnected && !next.same)) return;
    pending.current = null;
    next.el.focus({ preventScroll: true });
    // A stand-in can sit outside its strip's scrolled view; it has to be seen.
    if (!next.same) next.el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });
}

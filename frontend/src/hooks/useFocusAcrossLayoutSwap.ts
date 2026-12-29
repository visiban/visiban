import { useEffect, useLayoutEffect, useRef } from "react";

type Held = { key: string; from: HTMLElement };

/** The `data-focus-key` of the opener holding focus, or whose popover (named by its `aria-controls`) does. */
function heldOpener(): Held | null {
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  for (const from of document.querySelectorAll<HTMLElement>("[data-focus-key]")) {
    const popup = document.getElementById(from.getAttribute("aria-controls") ?? "");
    if (from === active || popup?.contains(active)) return { key: from.dataset.focusKey!, from };
  }
  return null;
}

/**
 * For a layout swap that draws popover openers anew (#3593: the board crossing 600px). An opener marked with
 * `data-focus-key` that held focus, itself or through its popover, hands it to the element now carrying the same key.
 * A layout with no such element can name a stand-in with `data-focus-fallback`.
 * Focus the person has since moved elsewhere is left alone.
 */
export function useFocusAcrossLayoutSwap(layout: unknown): void {
  const drawn = useRef(layout);
  const pending = useRef<Held | null>(null);
  // The page header listens for the same width and can redraw first, dropping the focus before this render.
  const last = useRef<Held | null>(null);
  useEffect(() => {
    const onFocusIn = () => { last.current = heldOpener(); };
    // A removed element blurs too, so look a moment later: still in the page means the person left it.
    const onFocusOut = (e: FocusEvent) => {
      const el = e.target as Node;
      if (!e.relatedTarget) queueMicrotask(() => { if (el.isConnected && document.activeElement === document.body) last.current = null; });
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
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
    // Compared as strings, not through a selector: a key can carry a column name.
    const marked = (attr: string) => Array.from(document.querySelectorAll<HTMLElement>(`[${attr}]`)).find((el) => el.getAttribute(attr) === held.key);
    // A layout that drops the opener altogether names its stand-in with `data-focus-fallback` (#3630).
    const next = marked("data-focus-key") ?? marked("data-focus-fallback");
    if (!next || next === held.from) return;
    pending.current = null;
    next.focus({ preventScroll: true });
  });
}

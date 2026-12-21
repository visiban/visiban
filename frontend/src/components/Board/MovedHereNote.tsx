import { useId, useLayoutEffect, useRef } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { MarksKey, MovedKey } from "../../hooks/useFirstMeetMessage";
import { buttonClasses } from "../Page/buttonClasses";

/** Esc dismisses the note after every open menu, drawer and dialog, but before the view toggle and the page-level "go back" (#3127). */
const MOVED_HERE_ESCAPE_PRIORITY = 16;

/**
 * A one-time "Moved here" callout (#3127): 280px, 8px under its trigger with a notch, and right-aligned under the
 * trigger on a phone. Which note shows, and when, is `useFirstMeetMessage`'s call (one first-meet message per visit);
 * this only draws it. The caller renders it inside a `relative` wrapper around the trigger. `role="status"` and
 * polite, so it is announced without moving focus; it never takes focus. Esc or "Got it" dismisses it, and a
 * dismissal made from inside the note (Got it, or Esc while Got it has focus) returns focus to the trigger, the
 * wrapper's `aria-haspopup` button, so keyboard focus never drops to the page.
 */
export default function MovedHereNote({ id, text, phone, onDismiss, heading = "Moved here" }: {
  id: MovedKey | MarksKey;
  text: string;
  phone: boolean;
  onDismiss: () => void;
  /** #3317: the same callout carries the one-time "Card marks" note on the View trigger. */
  heading?: string;
}) {
  const labelId = useId();
  const noteRef = useRef<HTMLDivElement>(null);
  const notchRef = useRef<HTMLSpanElement>(null);
  const dismiss = () => {
    const note = noteRef.current;
    const hadFocus = !!note && note.contains(document.activeElement);
    const trigger = note?.parentElement?.querySelector<HTMLElement>("[aria-haspopup]") ?? null;
    onDismiss();
    if (hadFocus) trigger?.focus();
  };
  useEscapeStack(() => { dismiss(); }, MOVED_HERE_ESCAPE_PRIORITY);
  // Keep the note inside the viewport at every width: the trigger's wrapper can sit anywhere, so measure the note
  // where it lands and shift it (and counter-shift the notch, so it still points at the trigger).
  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    const place = () => {
      el.style.transform = "";
      const r = el.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const margin = 8;
      let shift = 0;
      if (r.left < margin) shift = margin - r.left;
      else if (r.right > vw - margin) shift = vw - margin - r.right;
      el.style.transform = shift ? `translateX(${shift}px)` : "";
      if (notchRef.current) notchRef.current.style.transform = `translateX(${-shift}px) rotate(45deg)`;
    };
    // The note can mount with the board (it is a first-meet message now), before the toolbar row has settled, so
    // the trigger may still move after the first measure. Re-place when the wrapper or its parent resizes, and on
    // window resize; a settle window stops re-measuring after ~1s without a change (no per-frame polling).
    const anchor = el.parentElement;
    let last = "";
    let timer = 0;
    const settle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => observer?.disconnect(), 1000);
    };
    const measure = () => {
      const r = anchor?.getBoundingClientRect();
      const where = r ? `${r.left},${r.right}` : "";
      if (where !== last) { last = where; place(); settle(); }
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (anchor) { observer?.observe(anchor); if (anchor.parentElement) observer?.observe(anchor.parentElement); }
    const onResize = () => { place(); measure(); };
    measure();
    settle();
    window.addEventListener("resize", onResize);
    return () => { window.clearTimeout(timer); observer?.disconnect(); window.removeEventListener("resize", onResize); };
  }, [phone]);
  const side = phone ? "right-0" : "left-0";
  const notch = phone ? "right-3" : "left-3";
  return (
    <div
      role="status"
      aria-live="polite"
      ref={noteRef}
      aria-labelledby={labelId}
      data-testid={`moved-here-${id}`}
      data-align={phone ? "right" : "left"}
      className={`absolute ${side} top-full mt-2 z-30 w-[280px] max-w-[calc(100vw-1rem)] rounded-lg border border-primary-soft bg-raised text-fg shadow-lg p-3 text-left whitespace-normal`}
    >
      <span ref={notchRef} aria-hidden="true" className={`absolute ${notch} -top-[5px] w-2.5 h-2.5 rotate-45 border-l border-t border-primary-soft bg-raised`} />
      <p id={labelId} className="text-xs font-semibold text-info-on-tint">{heading}</p>
      <p className="mt-1 text-sm text-fg">{text}</p>
      <div className="mt-2 flex items-center justify-between gap-2">
        {/* No key hint on a phone (shell-and-navigation § Phones): Esc is the desktop half of the line. */}
        <span className="text-xs text-fg-secondary">{phone ? "Doesn't take focus" : "Doesn't take focus · Esc closes"}</span>
        <button type="button" onClick={dismiss} className={buttonClasses("quiet")}>
          Got it
        </button>
      </div>
    </div>
  );
}

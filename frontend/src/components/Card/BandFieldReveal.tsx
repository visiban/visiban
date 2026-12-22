import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import HoverEscape from "./HoverEscape";
import { createPortal } from "react-dom";

interface Props {
  /** The full "Name: value" text the tooltip shows. */
  content: string;
  /** A clip the component cannot measure in the DOM: a 20 character value cut, a multi-select's "+N". */
  staticClip: boolean;
  /**
   * Reveal even when nothing is clipped: the field name is hidden (`show_row_chip_field_names` off) and only the
   * tooltip names it, or the value carries a threshold mark (#2217) whose words are only in the tooltip.
   */
  always: boolean;
  className: string;
  children: ReactNode;
}

/** Whether the pair's text is cut: a descendant wider than its box, or a URL host ending in an ellipsis. */
function measureClipped(el: HTMLElement): boolean {
  if (el.scrollWidth > el.clientWidth) return true;
  for (const child of Array.from(el.querySelectorAll<HTMLElement>("*"))) {
    if (child.scrollWidth > child.clientWidth) return true;
  }
  return !!el.querySelector("a")?.textContent?.endsWith("…");
}

/**
 * #2943 — one Band field on the one-line lane band, with a hover/focus/tap reveal of its full text
 * (the lane name's tooltip pattern, #2926). The reveal exists, and the pair is a tab stop, only when
 * the value is actually clipped, its name is hidden or it has a threshold mark: a plain unclipped value adds no tab stop. The
 * tooltip is portaled and fixed because the band's field group clips (`overflow-clip`). While it is
 * in play the native `title` is dropped, so one tooltip shows, not two (#2939).
 */
export default function BandFieldReveal({ content, staticClip, always, className, children }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const tipId = useId();
  const [measured, setMeasured] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; pairTop: number } | null>(null);

  const measure = useCallback(() => {
    if (ref.current) setMeasured(measureClipped(ref.current));
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, content]);

  const reveal = always || staticClip || measured;
  const show = useCallback(() => {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    // The pair's left edge; the layout effect below clamps it once the tooltip's real width is known.
    setCoords({ top: r.bottom + 6, left: r.left, pairTop: r.top });
  }, []);
  // The tooltip is `w-max`, so a short one is far narrower than the 320px cap: clamp with its measured
  // width, not the cap, or a short tooltip is pushed away from its pair near the right edge (#2954).
  const tipRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || !coords) return;
    const w = Math.min(tip.offsetWidth, window.innerWidth - 16);
    tip.style.left = `${Math.max(8, Math.min(coords.left, window.innerWidth - 8 - w))}px`;
    // #2987: a pair near the viewport bottom (the phone board) flips the tooltip above it, then clamps
    // so a tall tooltip never leaves the viewport.
    const h = tip.offsetHeight;
    let top = coords.top;
    if (top + h > window.innerHeight - 8) top = coords.pairTop - 6 - h;
    tip.style.top = `${Math.max(8, Math.min(top, window.innerHeight - 8 - h))}px`;
  }, [coords]);
  // WCAG 1.4.13 hoverable: leaving the trigger closes after a beat, so the pointer can reach the tooltip.
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => { if (closeTimer.current) clearTimeout(closeTimer.current); closeTimer.current = null; };
  const hide = () => { cancelClose(); setCoords(null); };
  const hideSoon = () => { cancelClose(); closeTimer.current = setTimeout(() => setCoords(null), 150); };
  useEffect(() => cancelClose, []);
  const open = coords !== null;
  useEffect(() => {
    if (!open) return;
    // The tooltip is fixed, so a scroll or resize would strand it. While the pair holds focus it
    // follows the pair: keyboard focus on a pair below the fold makes the browser scroll it into
    // view, and that very scroll lands here just after `onFocus` opened the reveal, so closing would
    // leave a focused pair with nothing to read. It closes once the pair has left the viewport. A
    // reveal the pointer opened without focus (hover, or an iOS tap) closes, since the scroll has
    // moved the pair out from under the pointer.
    const follow = () => {
      const el = ref.current;
      if (!el || el !== document.activeElement) { setCoords(null); return; }
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) { setCoords(null); return; }
      // #2959: the board scroller clips too. A pair scrolled out of it (the lane band is sticky, so it
      // leaves when its lane ends and slides under the sticky column headers) is still inside the
      // window, so also close when it no longer overlaps the scroller's rect below the header row. A
      // surface with no [data-board-scroll] (the phone board scrolls with the window) skips this.
      const scroller = el.closest("[data-board-scroll]");
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        const headerH = parseFloat(getComputedStyle(scroller).getPropertyValue("--board-header-h")) || 0;
        if (r.bottom <= sr.top + headerH || r.top >= sr.bottom || r.right <= sr.left || r.left >= sr.right) { setCoords(null); return; }
      }
      show();
    };
    // A tap does not focus the pair on iOS, so blur never closes it: a touch outside the pair and the
    // tooltip does (the pair's own tap re-calls show).
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (ref.current?.contains(t) || (t instanceof Element && t.closest('[data-testid="band-field-tooltip"]')))) return;
      setCoords(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [open, show]);
  useEffect(() => { if (!reveal) setCoords(null); }, [reveal]);

  return (
    <>
      <span
        ref={ref}
        className={`${className} ${reveal ? "rounded max-sm:min-h-11 max-sm:items-center focus:outline-none focus:ring-2 focus:ring-primary-emphasis" : ""}`}
        title={reveal ? undefined : content}
        data-testid="band-field"
        tabIndex={reveal ? 0 : undefined}
        aria-describedby={reveal && coords ? tipId : undefined}
        onFocus={reveal ? show : undefined}
        onBlur={reveal ? hide : undefined}
        // A tap also shows it where the browser does not focus a plain tab stop (iOS Safari).
        onClick={reveal ? show : undefined}
        onKeyDown={reveal ? (e) => { if (e.key === "Enter" || e.key === " ") show(); } : undefined}
        onMouseEnter={reveal ? () => { cancelClose(); show(); } : undefined}
        onMouseLeave={reveal ? hideSoon : undefined}
      >
        {children}
      </span>
      {/* Escape goes through the stack so it cannot also reach the page handler (#3155). */}
      {reveal && coords && <HoverEscape onDismiss={hide} />}
      {reveal && coords && createPortal(
        <span
          id={tipId}
          ref={tipRef}
          role="tooltip"
          data-testid="band-field-tooltip"
          className="bg-sunken text-fg text-xs rounded px-2 py-1 shadow-lg z-50 w-max max-w-[min(20rem,calc(100vw-1rem))] break-words"
          style={{ position: "fixed", top: coords.top, left: coords.left }}
          onMouseEnter={cancelClose}
          onMouseLeave={hideSoon}
        >
          {content}
        </span>,
        document.body,
      )}
    </>
  );
}

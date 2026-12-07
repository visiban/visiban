import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Props {
  /** The full "Name: value" text the tooltip shows. */
  content: string;
  /** A clip the component cannot measure in the DOM: a 20 character value cut, a multi-select's "+N". */
  staticClip: boolean;
  /** Reveal even when nothing is clipped: the field name is hidden (`show_row_chip_field_names` off) and only the tooltip names it. */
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
 * the value is actually clipped or its name is hidden: an unclipped value adds no tab stop. The
 * tooltip is portaled and fixed because the band's field group clips (`overflow-clip`). While it is
 * in play the native `title` is dropped, so one tooltip shows, not two (#2939).
 */
export default function BandFieldReveal({ content, staticClip, always, className, children }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const tipId = useId();
  const [measured, setMeasured] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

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
  const show = () => {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setCoords({ top: r.bottom + 6, left: Math.max(8, r.left) });
  };
  // WCAG 1.4.13 hoverable: leaving the trigger closes after a beat, so the pointer can reach the tooltip.
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => { if (closeTimer.current) clearTimeout(closeTimer.current); closeTimer.current = null; };
  const hide = () => { cancelClose(); setCoords(null); };
  const hideSoon = () => { cancelClose(); closeTimer.current = setTimeout(() => setCoords(null), 150); };
  useEffect(() => cancelClose, []);
  useEffect(() => {
    if (!coords) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCoords(null); };
    const close = () => setCoords(null);
    document.addEventListener("keydown", onKey);
    // The tooltip is fixed, so a scroll or resize would strand it.
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [coords]);
  useEffect(() => { if (!reveal) setCoords(null); }, [reveal]);

  return (
    <>
      <span
        ref={ref}
        className={`${className} ${reveal ? "rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis" : ""}`}
        title={reveal ? undefined : content}
        data-testid="band-field"
        tabIndex={reveal ? 0 : undefined}
        aria-describedby={reveal && coords ? tipId : undefined}
        aria-label={always ? content : undefined}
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
      {reveal && coords && createPortal(
        <span
          id={tipId}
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

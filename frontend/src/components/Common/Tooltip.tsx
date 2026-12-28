import React, { useRef, useState, useId, useEffect, useLayoutEffect, cloneElement } from "react";
import { createPortal } from "react-dom";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { assignRef } from "../../utils/assignRef";

/** Gap between trigger and box, and the least space kept to the viewport edge. */
const GAP = 6;
const HOVER_GRACE_MS = 100;
const EDGE = 8;
/** Above every dialog, menu and toast: a visible tooltip is what the first Escape dismisses (WCAG 1.4.13). */
const TOOLTIP_ESCAPE_PRIORITY = 62;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts any cloned child element; only cloneElement's shape matters here */
type AnyElement = React.ReactElement<any>;

interface Props {
  content: string;
  children: AnyElement;
  position?: "top" | "bottom";
  delay?: number;
  /** Suppress the tooltip (and hide one already showing), e.g. while the trigger's own popover is open. */
  disabled?: boolean;
  /**
   * `false` leaves the tooltip out of the trigger's `aria-describedby`, for a tooltip that only repeats
   * the trigger's name or a description it already has (#3114): a screen reader would read it twice.
   */
  describe?: boolean;
  /** Sentence-length content: wrap at `max-w-xs` and keep the box inside the viewport (#3113). */
  wrap?: boolean;
  /**
   * A tap on the trigger opens the box again. For a trigger with no action of its own (#2747): after a tap outside
   * closed the box, the trigger can still hold focus, so the next tap sends neither a focus nor a mouseenter.
   */
  openOnClick?: boolean;
}

export default function Tooltip({ content, children, position = "bottom", delay = 300, disabled = false, describe = true, wrap = false, openOnClick = false }: Props) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  // The side shown: `position`, or the other one when the measured box fits only there.
  const [side, setSide] = useState(position);
  const id = useId();

  // #1305 — the trigger element (and this Tooltip along with it) can unmount
  // while the hover-delay show timer is still pending, e.g. a card popped
  // off the board by a WebSocket broadcast while the pointer rests on it.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!disabled) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setVisible(false);
  }, [disabled]);

  // A wrapped tooltip is wide enough to run off screen when its trigger sits near an edge, so its center
  // is pulled in by half its measured width.
  useLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!wrap || !visible || !el || !coords) return;
    const half = el.offsetWidth / 2;
    el.style.left = `${Math.max(8 + half, Math.min(coords.left, window.innerWidth - 8 - half))}px`;
  }, [wrap, visible, coords, content]);

  const show = () => {
    if (disabled) return;
    // A tap fires both mouseenter and focus: without this the first timer is orphaned and can show the
    // tooltip after a blur has already hidden it.
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (!triggerRef.current) return;
      const r = triggerRef.current.getBoundingClientRect();
      const left = r.left + r.width / 2;
      setCoords({ top: position === "top" ? r.top - GAP : r.bottom + GAP, left });
      setSide(position);
      setVisible(true);
    }, delay);
  };

  const hide = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setVisible(false);
  };

  // WCAG 1.4.13 "hoverable": the pointer has to cross the gap to reach the box, so leaving hides late.
  // `timerRef` is shared with the show delay, so entering the box (or the trigger again) cancels it.
  const stay = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  const hideSoon = () => {
    stay();
    if (visible) timerRef.current = setTimeout(hide, HOVER_GRACE_MS);
  };

  // #3119: flip before paint when the box (any number of lines) would leave the viewport on the preferred side.
  useLayoutEffect(() => {
    const el = tooltipRef.current;
    const trigger = triggerRef.current;
    if (!visible || !el || !trigger) return;
    const r = trigger.getBoundingClientRect();
    const height = el.offsetHeight + GAP + EDGE;
    const fits = { top: r.top >= height, bottom: window.innerHeight - r.bottom >= height };
    const other = position === "top" ? "bottom" : "top";
    const next = !fits[position] && fits[other] ? other : position;
    setSide(next);
    setCoords((c) => {
      const top = next === "top" ? r.top - GAP : r.bottom + GAP;
      return !c || c.top === top ? c : { top, left: c.left };
    });
  }, [visible, content, position]);

  // Escape dismisses the tooltip without moving the pointer or focus (WCAG 1.4.13), and nothing else.
  useEscapeStack(() => {
    if (!visible || disabled) return false;
    hide();
  }, TOOLTIP_ESCAPE_PRIORITY);

  // A scroll that moves the trigger would leave the `position: fixed` box behind, so it hides (#3119).
  useEffect(() => {
    if (!visible) return;
    const onScroll = (e: Event) => {
      const trigger = triggerRef.current;
      if (trigger && e.target instanceof Node && e.target.contains(trigger)) setVisible(false);
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [visible]);

  // A tap opens the box (focus, or the mouseenter iOS makes up for it), but iOS sends neither a blur nor a
  // mouseleave for the next tap on plain page, so a touch or pen outside the trigger and the box closes it (#2747).
  useEffect(() => {
    if (!visible) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (e.pointerType === "mouse" || (t && (triggerRef.current?.contains(t) || tooltipRef.current?.contains(t)))) return;
      setVisible(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [visible]);

  // React 19 keeps a child's `ref` in its props, and cloneElement's `ref` replaces it: forward the
  // node to the child's own ref too, so a trigger that needs its element (a popover's focus return,
  // #2931) can sit inside a Tooltip.
  const childRef = (children.props as { ref?: React.Ref<HTMLElement> }).ref;
  const child = cloneElement(children, {
    ref: (node: HTMLElement | null) => {
      triggerRef.current = node;
      assignRef(childRef, node);
    },
    onMouseEnter: (e: React.MouseEvent) => {
      show();
      children.props.onMouseEnter?.(e);
    },
    onMouseLeave: (e: React.MouseEvent) => {
      hideSoon();
      children.props.onMouseLeave?.(e);
    },
    ...(openOnClick && {
      onClick: (e: React.MouseEvent) => {
        show();
        children.props.onClick?.(e);
      },
    }),
    onFocus: (e: React.FocusEvent) => {
      show();
      children.props.onFocus?.(e);
    },
    onBlur: (e: React.FocusEvent) => {
      hide();
      children.props.onBlur?.(e);
    },
    // Merge, never overwrite: the child may already carry its own description (#2245).
    "aria-describedby":
      [children.props["aria-describedby"], visible && describe ? id : undefined].filter(Boolean).join(" ") || undefined,
  });

  return (
    <>
      {child}
      {visible && !disabled && coords && createPortal(
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the handlers only stop portal bubbling; the box is not a control
        <div
          id={id}
          ref={tooltipRef}
          role="tooltip"
          onMouseEnter={stay}
          onMouseLeave={hideSoon}
          // Portal events still bubble through React ancestors; a click here must not activate them.
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className={`bg-sunken text-fg text-xs rounded px-2 py-1 shadow-lg z-50 ${
            wrap ? "w-max max-w-[min(20rem,calc(100vw-1rem))] whitespace-normal break-words" : "w-max max-w-[calc(100vw-1rem)]"
          }`}
          style={{
            position: "fixed",
            top: coords.top,
            left: coords.left,
            transform: side === "top" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
          }}
        >
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}

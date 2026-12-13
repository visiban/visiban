import React, { useRef, useState, useId, useEffect, cloneElement } from "react";
import { createPortal } from "react-dom";

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts any cloned child element; only cloneElement's shape matters here */
type AnyElement = React.ReactElement<any>;

interface Props {
  content: string;
  children: AnyElement;
  position?: "top" | "bottom";
  delay?: number;
  /** Suppress the tooltip (and hide one already showing), e.g. while the trigger's own popover is open. */
  disabled?: boolean;
}

/** Hands `node` to a callback or object ref; module-level so the component never mutates a prop. */
function assignRef(ref: React.Ref<HTMLElement> | undefined, node: HTMLElement | null) {
  if (typeof ref === "function") ref(node);
  else if (ref) (ref as React.RefObject<HTMLElement | null>).current = node;
}

export default function Tooltip({ content, children, position = "bottom", delay = 300, disabled = false }: Props) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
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

  const show = () => {
    if (disabled) return;
    timerRef.current = setTimeout(() => {
      if (!triggerRef.current) return;
      const r = triggerRef.current.getBoundingClientRect();
      const top = position === "top" ? r.top - 6 : r.bottom + 6;
      const left = r.left + r.width / 2;
      setCoords({ top, left });
      setVisible(true);
    }, delay);
  };

  const hide = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setVisible(false);
  };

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
      hide();
      children.props.onMouseLeave?.(e);
    },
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
      [children.props["aria-describedby"], visible ? id : undefined].filter(Boolean).join(" ") || undefined,
  });

  return (
    <>
      {child}
      {visible && !disabled && coords && createPortal(
        <div
          id={id}
          role="tooltip"
          className="bg-sunken text-fg text-xs rounded px-2 py-1 shadow-lg pointer-events-none whitespace-nowrap z-50"
          style={{
            position: "fixed",
            top: coords.top,
            left: coords.left,
            transform: position === "top" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
          }}
        >
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}

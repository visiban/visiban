import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import HoverEscape from "../Card/HoverEscape";

interface Props {
  children: ReactNode;
  label?: string;
}

/**
 * Generic info-tooltip triggered by a small "?" button. The caller provides
 * the tooltip content as children. Uses a portal so the tooltip escapes any
 * overflow:hidden ancestors (e.g. modal scrollers).
 */
export default function RoleInfoTooltip({ children, label = "Role information" }: Props) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);

  const id = useId();
  // The pointer has to cross the gap to reach the box (WCAG 1.4.13, hoverable), so leaving hides late.
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stay = () => clearTimeout(leaveTimer.current);
  useEffect(() => stay, []);

  const show = () => {
    stay();
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setAnchor({ top: r.bottom + 6, right: window.innerWidth - r.right });
    }
  };
  const hide = () => {
    stay();
    setAnchor(null);
  };
  const hideSoon = () => {
    stay();
    leaveTimer.current = setTimeout(hide, 100);
  };

  return (
    <div className="inline-flex items-center">
      <button
        ref={btnRef}
        type="button"
        className="w-6 h-6 rounded-full border border-line-strong text-xs text-fg-tertiary hover:text-fg hover:border-line-emphasis flex items-center justify-center transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        aria-label={label}
        aria-describedby={anchor ? id : undefined}
        tabIndex={0}
        onMouseEnter={show}
        onMouseLeave={hideSoon}
        onFocus={show}
        onBlur={hide}
      >
        ?
      </button>
      {anchor && <HoverEscape onDismiss={hide} />}
      {anchor && createPortal(
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the handlers only stop portal bubbling; the box is not a control
        <div
          id={id}
          role="tooltip"
          onMouseEnter={stay}
          onMouseLeave={hideSoon}
          // Portal events still bubble through React ancestors; a click here must not activate them.
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          style={{ position: "fixed", top: anchor.top, right: anchor.right, maxWidth: 280, zIndex: 9999 }}
          className="w-72 bg-sunken border border-line-strong rounded-lg p-3 shadow-xl"
        >
          {children}
        </div>,
        document.body,
      )}
    </div>
  );
}

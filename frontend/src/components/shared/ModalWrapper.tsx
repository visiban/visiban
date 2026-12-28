import { useCallback, useEffect, useRef } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { hasOpenDismissLayer } from "../../utils/dismissLayer";

/** #2407, #3043: at max-sm, and at any width on a coarse pointer, every control inside any modal is at least 44px in its smaller dimension. One container rule on
 *  the panel lifts buttons (plus a 44px width for icon-only ones), text inputs, selects, textareas and the <label> row
 *  of a checkbox or radio, so a new control needs no lift of its own. A bare inline link, a custom role=checkbox/radio/switch that is not a <button>, and an absolute inset-0 click-catcher input
 *  (excluded) still need their own lift. The color swatch row sizes its own swatches and
 *  its trigger's `::before` hit area, so each sets `data-touch-exempt`; the coarse-pointer button lift skips it, since growing one
 *  swatch would misalign the row and grow the trigger's hit area with it. */
export const MODAL_PHONE_TOUCH_TARGETS =
  // The 44px width replaces a button's own minimum, so a long label beside it could squeeze "Cancel" into two lines
  // (#2883): the button row wraps instead.
  "max-sm:[&_.flex.justify-end:not(.flex-col)]:flex-wrap max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 max-sm:[&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=color]):not([type=range]):not([type=hidden]):not(.inset-0)]:min-h-11 max-sm:[&_select]:min-h-11 max-sm:[&_textarea]:min-h-11 max-sm:[&_label:has(input[type=checkbox])]:min-h-11 max-sm:[&_label:has(input[type=radio])]:min-h-11 "+
  "[@media(pointer:coarse)]:[&_button:not([data-touch-exempt])]:min-h-11 [@media(pointer:coarse)]:[&_button:not([data-touch-exempt])]:min-w-11 [@media(pointer:coarse)]:[&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=color]):not([type=range]):not([type=hidden]):not(.inset-0)]:min-h-11 [@media(pointer:coarse)]:[&_select]:min-h-11 [@media(pointer:coarse)]:[&_textarea]:min-h-11 [@media(pointer:coarse)]:[&_label:has(input[type=checkbox])]:min-h-11 [@media(pointer:coarse)]:[&_label:has(input[type=radio])]:min-h-11 [@media(pointer:coarse)]:[&_label:has(input[type=checkbox])]:min-w-11 [@media(pointer:coarse)]:[&_label:has(input[type=radio])]:min-w-11";

/** #2571: the phone bottom sheet. Docked to the bottom edge, full width, rounded top corners
 *  only, and capped at 90dvh so the backdrop stays visible above it; the body scrolls. */
const BOTTOM_SHEET_PANEL =
  "max-sm:max-w-none max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-b-0 max-sm:max-h-[90dvh] max-sm:pb-[env(safe-area-inset-bottom)]";

interface ModalWrapperProps {
  open: boolean;
  onClose: () => void;
  /** A node so a sheet can lead with an `aria-hidden` glyph (the phone move summary, #2571). */
  title: React.ReactNode;
  children: React.ReactNode;
  maxWidth?: string;
  /** When true, the close button and backdrop click are disabled. */
  dismissable?: boolean;
  /** Custom aria-labelledby id. Auto-generated from title if omitted. */
  labelId?: string;
  /** Optional subtitle shown below the title. */
  subtitle?: string;
  /** When true, children control their own padding. Used for scrollable or
   *  multi-section modals that need full layout control below the header. */
  noPadding?: boolean;
  /** Extra CSS classes to apply to the panel element. */
  panelClassName?: string;
  /** When true, a border is shown below the header. Useful for multi-section
   *  modals (tabbed, scrollable body with footer). */
  headerBorder?: boolean;
  /** Fallback focus target for when the control that opened the modal is gone by the
   *  time it closes (#2204: the deleted row's ✕, or the editor's Delete field button,
   *  which leaves with the editor). Passed to useFocusTrap's `restoreTarget`: used only
   *  if the opener is disconnected, and a function is resolved at close, after the
   *  same commit has removed the opener. Without it focus drops to <body>. */
  restoreFocusTo?: HTMLElement | null | (() => HTMLElement | null);
  /** Optional control rendered in the header between the title and the Close button
   *  (Board settings' "Find a setting" input, #2436). */
  headerExtra?: React.ReactNode;
  /** Below 640px the panel is a full-screen sheet: show the "‹ Board" back button (named "Back to
   *  board", 44px) before the title, as every phone sheet has (#2206 shared rule 7). It closes the
   *  sheet, like Close. Ignored on wider screens. */
  phoneBack?: boolean;
  /** `bottom`: below 640px the panel is a bottom sheet (#2571), docked to the bottom edge with
   *  rounded top corners, a decorative grab handle, full width and a scrolling body capped at 90dvh.
   *  Focus trap, Escape and backdrop dismissal are the same as the centered panel. Ignored on wider
   *  screens, where the panel stays centered. Do not combine with `phoneBack` (a full-screen sheet). */
  placement?: "center" | "bottom";
}

/**
 * Shared modal wrapper providing consistent backdrop, panel, close button,
 * and ARIA attributes per the design system spec:
 * - Backdrop: fixed inset-0 bg-backdrop/60 z-50
 * - Panel: bg-surface border border-line rounded-lg shadow-xl
 * - Close button: icon-only variant, top-right corner
 * - role="dialog" aria-modal="true"
 * - Click-outside-to-close on backdrop
 * - Escape key to close via useEscapeStack
 */
export default function ModalWrapper({
  open,
  onClose,
  title,
  children,
  maxWidth = "max-w-lg",
  dismissable = true,
  labelId,
  subtitle,
  noPadding = false,
  panelClassName,
  headerBorder = false,
  restoreFocusTo,
  headerExtra,
  phoneBack = false,
  placement = "center",
}: ModalWrapperProps) {
  const bottom = placement === "bottom";
  // A full-screen phone panel (phoneBack, or a consumer's `max-sm:inset-0` panelClassName) runs under the notch and the
  // home indicator once the viewport meta has viewport-fit=cover (#3217), so its header and body pad past the insets.
  const fullScreenPhone = !bottom && (phoneBack || (panelClassName?.includes("max-sm:inset-0") ?? false));
  const headingId = labelId ?? "modal-title";
  const panelRef = useRef<HTMLDivElement>(null);

  // Escape key handling.
  // The hook is called unconditionally (hooks cannot be conditional), so the handler
  // must guard on `open` itself. When `open=false` it returns `false` to pass through
  // to lower-priority handlers — otherwise a closed ModalWrapper (e.g. the
  // delete/archive confirm dialog inside CardDetail) silently consumes every Escape
  // at priority 40 and prevents the panel-close handler at priority 30 from firing.
  useEscapeStack(() => {
    if (!open) return false;          // modal not visible — pass to lower-priority handlers
    if (!dismissable) return;         // modal locked — consume but do not close
    onClose();
  }, 40);

  // Move focus into the panel on open; trap focus while modal is open
  useEffect(() => {
    // Skip when a child (autoFocus) already took focus inside the panel.
    if (open && !panelRef.current?.contains(document.activeElement)) {
      panelRef.current?.focus();
    }
  }, [open]);

  useFocusTrap(panelRef, open, restoreFocusTo);

  // A press that starts inside the panel and ends on the backdrop (a color picker drag
  // released past the panel's edge, a text selection) fires its click on the backdrop,
  // their common ancestor. Only a press that began on the backdrop may dismiss, and
  // not while a popover inside the panel is open: that press dismisses the popover alone.
  const pressedBackdropRef = useRef(false);
  const handleBackdropMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    pressedBackdropRef.current = e.target === e.currentTarget && !hasOpenDismissLayer(panelRef.current);
  }, []);

  const handleBackdropClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const pressedBackdrop = pressedBackdropRef.current;
      pressedBackdropRef.current = false;
      if (dismissable && pressedBackdrop && e.target === e.currentTarget) {
        onClose();
      }
    },
    [dismissable, onClose],
  );

  if (!open) return null;

  return (
    // role="presentation": the backdrop's click-to-dismiss is a pointer shortcut only —
    // keyboard users dismiss via Escape (useEscapeStack above) or the Close button (#1376).
    <div
      role="presentation"
      className={`fixed inset-0 bg-backdrop/60 z-50 flex items-center justify-center pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]${bottom ? " max-sm:items-end max-sm:p-0" : ""}`}
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className={`bg-surface border border-line rounded-lg shadow-xl w-full ${maxWidth} flex flex-col outline-none ${MODAL_PHONE_TOUCH_TARGETS}${bottom ? ` ${BOTTOM_SHEET_PANEL}` : ""}${panelClassName ? ` ${panelClassName}` : ""}`}
        data-placement={bottom ? "bottom" : undefined}
      >
        {bottom && (
          // The grab handle is decorative: the sheet has no drag gesture, it closes with Close,
          // Cancel, Escape or the backdrop.
          <span aria-hidden="true" className="sm:hidden self-center mt-2 w-9 h-1 rounded-full bg-line-strong" />
        )}
        {/* Header */}
        <div className={`flex items-center justify-between px-6 ${bottom ? "pt-6 max-sm:px-4 max-sm:pt-3" : fullScreenPhone ? "pt-6 max-sm:pt-[max(1.5rem,env(safe-area-inset-top))]" : "pt-6"} pb-4${headerBorder ? " border-b border-line" : ""}`}>
          {phoneBack && dismissable && (
            <button type="button"
              onClick={onClose}
              aria-label="Back to board"
              className="sm:hidden flex-shrink-0 -ml-3 mr-1 min-h-11 min-w-11 px-2 inline-flex items-center text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              <span aria-hidden="true">‹ Board</span>
            </button>
          )}
          <div className={phoneBack ? "flex-1 min-w-0" : "min-w-0"}>
            <h2 id={headingId} className="text-lg font-semibold text-fg break-words">
              {title}
            </h2>
            {subtitle && <p className="text-fg-tertiary text-sm mt-0.5 break-words">{subtitle}</p>}
          </div>
          {headerExtra && <div className="flex-1 min-w-0 mx-4">{headerExtra}</div>}
          {dismissable && (
            <button type="button"
              onClick={onClose}
              className="flex-shrink-0 flex items-center justify-center max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-fg-tertiary hover:text-fg hover:bg-surface-hover rounded p-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              aria-label="Close"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-5 h-5">
                <path d="M6 18L18 6M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>

        {/* Content */}
        {noPadding ? (fullScreenPhone ? (
          <>
            {children}
            {/* A trailing spacer, not padding on the last child: the child keeps its own padding at inset 0 and the home-indicator inset is added below it. */}
            <div aria-hidden="true" data-testid="modal-safe-area-spacer" className="hidden max-sm:block shrink-0 h-[env(safe-area-inset-bottom)]" />
          </>
        ) : children) : (
          // A phone sheet's body scrolls and fills the sheet, so a form inside it can pin its
          // footer (max-sm:mt-auto) and keep it reachable with the keyboard open (#2211).
          <div className={bottom ? "px-6 pb-6 max-sm:px-4 max-sm:min-h-0 max-sm:relative max-sm:overflow-y-auto" : phoneBack ? "px-6 pb-6 max-sm:flex-1 max-sm:min-h-0 max-sm:relative max-sm:overflow-y-auto max-sm:flex max-sm:flex-col max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]" : fullScreenPhone ? "px-6 pb-6 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]" : "px-6 pb-6"}>
            {children}
          </div>
        )}
      </div>
    </div>
  );
}

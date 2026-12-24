import { useLayoutEffect, useRef, type RefObject } from "react";

export interface ChildCardsPointerProps {
  isAdmin: boolean;
  /** Opens Board settings on the "Cards on this board can have children" switch. */
  onSetUp: () => void;
  onDismiss: () => void;
}

/**
 * #3492: one quiet line under the checklist that says child cards exist. Admins get a link to the switch; members
 * are told who can turn it on and never get a control they cannot use. Dismissed once per account.
 */
export default function ChildCardsPointer({ isAdmin, onSetUp, onDismiss, returnFocusRef }: ChildCardsPointerProps & { returnFocusRef: RefObject<HTMLElement | null> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  // The line can leave while it holds focus (Dismiss, or the switch turned on elsewhere): hand focus back to the
  // checklist heading rather than dropping it to <body>.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const target = returnFocusRef;
    return () => {
      if (root?.contains(document.activeElement)) target.current?.focus({ preventScroll: true });
    };
  }, [returnFocusRef]);
  return (
    <div ref={rootRef} data-testid="child-cards-pointer" className="mt-1 flex items-start gap-2 text-xs text-fg-muted">
      <p className="min-w-0 flex-1 break-words max-sm:py-3 [@media(pointer:coarse)]:py-3">
        Need part of this tracked on another board?{" "}
        {isAdmin ? (
          <button type="button" className="relative text-info underline hover:no-underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:-inset-y-3.5 [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:inset-x-0 [@media(pointer:coarse)]:before:-inset-y-3.5" onClick={onSetUp}>
            Set up child cards
          </button>
        ) : (
          "A board admin can turn on child cards."
        )}
      </p>
      <button
        type="button"
        aria-label="Dismiss child cards tip"
        onClick={() => {
          returnFocusRef.current?.focus({ preventScroll: true });
          onDismiss();
        }}
        className="shrink-0 inline-flex items-center justify-center rounded text-fg-tertiary hover:text-fg hover:bg-surface-hover w-6 h-6 max-sm:w-11 max-sm:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}

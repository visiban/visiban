import { useEffect, useId, useRef } from "react";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useAnchoredPlacement, POPOVER_VIEWPORT_MARGIN, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";
import { Button } from "../Page";
import HelpLink from "../Common/HelpLink";
import CommitmentGlyph from "./CommitmentGlyph";
import { inProgressSentence } from "../../utils/commitment";

interface Props {
  columnName: string;
  /** Cards in progress at or past the commitment column, counted once by BoardView (`inProgressCount`). */
  inProgress: number;
  anchorRect: DOMRect;
  /** Admin only (`isAdmin && !demoMode`): omit for everyone else, so the button is not drawn at all. */
  onChangeSetting?: () => void;
  onDismiss: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

const PANEL_WIDTH = 300;

/**
 * What the commitment point is (#2931), opened from the start-gate glyph button in the
 * commitment column's header. Everyone gets the explanation; an admin also gets "Change in
 * board settings", which opens Rules & limits with the select highlighted.
 *
 * Non-modal and untrapped, the anchored-popover pattern of `ColumnPolicyPopover` (frontend/CLAUDE.md
 * § Modals and dialogs, #1455): Escape (the dropdown slot of the Escape stack, 25), Close, a click
 * outside, or focus leaving the panel and its trigger closes it, and Escape and Close return focus
 * to the glyph.
 */
export default function CommitmentPopover({ columnName, inProgress, anchorRect, onChangeSetting, onDismiss, triggerRef }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const top = useAnchoredPlacement(panelRef, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    deps: [inProgress, columnName, !!onChangeSetting],
    onResize: onDismiss,
    onOutsideScroll: onDismiss,
  });

  useDropdownEscape(true, onDismiss, triggerRef);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onDismiss();
    };
    // Closes when keyboard focus leaves the panel and its trigger too, so it never floats over the
    // board with focus elsewhere.
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onDismiss();
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [onDismiss, triggerRef]);

  // Focus after placement, never on the hidden measuring pass (#1455).
  const focusedRef = useRef(false);
  const placed = top !== null;
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    panelRef.current?.focus();
  }, [placed]);

  const close = () => {
    onDismiss();
    triggerRef.current?.focus();
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      tabIndex={-1}
      aria-labelledby={titleId}
      data-testid="commitment-popover"
      className="fixed z-50 bg-surface border border-line-strong rounded-lg shadow-xl p-3 flex flex-col gap-2 focus:outline-none"
      style={{
        top: top ?? 0,
        left: clampLeftToVisible(anchorRect.left, PANEL_WIDTH),
        width: `min(${PANEL_WIDTH}px, calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px))`,
        visibility: top === null ? "hidden" : undefined,
      }}
    >
      <div className="flex items-center gap-2">
        <CommitmentGlyph className="shrink-0 text-primary dark:text-primary-emphasis" />
        <h2 id={titleId} className="text-sm font-semibold text-fg min-w-0">Commitment point</h2>
        <button
          type="button"
          aria-label="Close"
          onClick={close}
          className="ml-auto shrink-0 w-6 h-6 max-sm:w-11 max-sm:h-11 -my-0.5 max-sm:-my-2.5 flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div className="flex flex-col gap-1 text-sm text-fg-secondary">
        <p className="break-words">Cycle time and age start when a card reaches <span className="font-medium text-fg">{columnName}</span> or a later column.</p>
        <p data-testid="commitment-in-progress">{inProgressSentence(inProgress)}</p>
        <p>Changing it re-measures past cards.</p>
      </div>
      {onChangeSetting && (
        <Button
          variant="secondary"
          className="self-start"
          // The popover unmounts as Board settings opens, so focus goes to the glyph first: the
          // modal restores focus to its opener on close, and a removed opener would drop it on the body.
          onClick={() => { triggerRef.current?.focus(); onDismiss(); onChangeSetting(); }}
        >
          Change in board settings
        </Button>
      )}
      <p className="text-sm">
        <HelpLink topic="analytics.commitment-point" variant="text" />
      </p>
    </div>
  );
}

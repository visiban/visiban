import { useId, type CSSProperties, type KeyboardEvent } from "react";

/**
 * #3201 — the two shapes of the one message a visit can show (`hooks/useFirstMeetMessage.ts` decides which).
 * Both are quiet, inline and dismissible: not a toast, not a dialog, not a tour step. Dismissing (or Escape while
 * focus is inside) retires the message on the account, on every board.
 */

const dismissCls =
  "shrink-0 inline-flex items-center min-h-6 [@media(pointer:coarse)]:min-h-11 max-sm:min-h-11 px-1 text-xs text-info underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

const onEscape = (dismiss: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  // Ours alone: the board's own Escape handlers (selection, filters) must not also fire.
  e.stopPropagation();
  e.preventDefault();
  dismiss();
};

/**
 * A first-meet tip under a column header (ColumnHeader), or under the phone column's header (PhoneBoard). It is a
 * tab stop of its own (role="note", tabIndex 0) so a keyboard user reaches the sentence, then its Dismiss.
 */
export function FirstMeetTip({ text, onDismiss, className = "mt-1.5", style }: { text: string; onDismiss: () => void; className?: string; style?: CSSProperties }) {
  // Named by its sentence, so focusing the note reads the tip itself, not just "note".
  const textId = useId();
  return (
    <div
      role="note"
      aria-labelledby={textId}
      data-testid="first-meet-tip"
      style={style}
      tabIndex={0}
      onKeyDown={onEscape(onDismiss)}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={`${className} flex items-start gap-2 rounded-md border border-line bg-sunken px-2 py-1.5 text-xs leading-4 text-fg-secondary whitespace-normal focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
    >
      <p id={textId} className="min-w-0 flex-1">{text}</p>
      <button type="button" className={dismissCls} onClick={onDismiss} aria-label="Dismiss tip">
        Dismiss
      </button>
    </div>
  );
}

export const UPGRADE_LINE_MEMBER_TEXT = "Column rules now show when they apply. Show them all the time: View › Show column rules.";
export const UPGRADE_LINE_ADMIN_TEXT = "Members now see column rules only when they apply. Lock them on in Board settings.";

/** The one-time upgrade line, one line under the board toolbar. */
export function UpgradeLine({ admin, onDismiss, onShowEverything }: {
  admin: boolean;
  onDismiss: () => void;
  /** Members only: "Show everything I used to see". */
  onShowEverything?: () => void;
}) {
  return (
    <div
      role="note"
      aria-label="What changed"
      data-testid="upgrade-line"
      onKeyDown={onEscape(onDismiss)}
      className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 border-b border-line bg-sunken text-xs text-fg-secondary"
    >
      <p className="min-w-0 flex-1 basis-60">{admin ? UPGRADE_LINE_ADMIN_TEXT : UPGRADE_LINE_MEMBER_TEXT}</p>
      {!admin && onShowEverything && (
        <button
          type="button"
          onClick={onShowEverything}
          className="shrink-0 inline-flex items-center min-h-7 [@media(pointer:coarse)]:min-h-11 max-sm:min-h-11 px-2.5 rounded-md border border-line bg-surface text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Show everything I used to see
        </button>
      )}
      <button type="button" className={dismissCls} onClick={onDismiss} aria-label="Dismiss this note">
        Dismiss
      </button>
    </div>
  );
}

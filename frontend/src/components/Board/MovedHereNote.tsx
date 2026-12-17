import { useId } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { MOVED_HERE_COPY, type MovedHereId } from "../../hooks/useMovedHereNotes";

/** Esc dismisses the note after every open menu, drawer and dialog, but before the view toggle and the page-level "go back" (#3127). */
const MOVED_HERE_ESCAPE_PRIORITY = 16;

/**
 * A one-time "Moved here" callout (#3127): 280px, 8px under its trigger with a notch, and right-aligned under the
 * trigger on a phone. The caller renders it inside a `relative` wrapper around the trigger. `role="status"` and
 * polite, so it is announced without moving focus; it never takes focus. Esc or "Got it" dismisses it.
 */
export default function MovedHereNote({ id, phone, onDismiss }: { id: MovedHereId; phone: boolean; onDismiss: () => void }) {
  const labelId = useId();
  useEscapeStack(() => { onDismiss(); }, MOVED_HERE_ESCAPE_PRIORITY);
  const side = phone ? "right-0" : "left-0";
  const notch = phone ? "right-3" : "left-3";
  return (
    <div
      role="status"
      aria-live="polite"
      aria-labelledby={labelId}
      data-testid={`moved-here-${id}`}
      data-align={phone ? "right" : "left"}
      className={`absolute ${side} top-full mt-2 z-30 w-[280px] max-w-[calc(100vw-1rem)] rounded-lg border border-primary-soft bg-raised text-fg shadow-lg p-3 text-left whitespace-normal`}
    >
      <span aria-hidden="true" className={`absolute ${notch} -top-[5px] w-2.5 h-2.5 rotate-45 border-l border-t border-primary-soft bg-raised`} />
      <p id={labelId} className="text-xs font-semibold text-info-on-tint">Moved here</p>
      <p className="mt-1 text-sm text-fg">{MOVED_HERE_COPY[id]}</p>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-xs text-fg-secondary">Doesn't take focus · Esc closes</span>
        <button
          type="button"
          onClick={onDismiss}
          className="h-8 px-2 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

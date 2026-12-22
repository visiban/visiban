import { useId, useRef, type RefObject } from "react";
import { formatDateStr } from "../../utils/date";
import { openNativeDatePicker } from "../../utils/nativeDatePicker";

interface Props {
  /** YYYY-MM-DD, or null for no date. */
  value: string | null;
  onChange: (value: string | null) => void;
  min: string;
  max: string;
  userDateFormat: string;
  /** Replaces the helper in the reserved slot. */
  error?: string | null;
  /** The form's handle on the date input, so a refused date can take focus. */
  inputRef?: RefObject<HTMLInputElement | null>;
}

const HELPER = "Alerts resume on this date. The card stays blocked.";

/**
 * The optional "Waiting until" date of a block (#1842). The same shape as the card's due date: a
 * styled display in the user's own date format under a transparent native date input. The range is
 * checked by the form on submit as well, because a typed date can ignore `min` and `max`.
 */
export default function WaitingUntilField({ value, onChange, min, max, userDateFormat, error = null, inputRef: forwardedRef }: Props) {
  const ownRef = useRef<HTMLInputElement>(null);
  const inputRef = forwardedRef ?? ownRef;
  const id = useId();
  const helperId = `${id}-helper`;
  return (
    <div className="flex flex-col gap-2" data-testid="waiting-until-field">
      <label htmlFor={id} className="text-xs font-medium text-fg-secondary">Waiting until (optional)</label>
      <div className="flex items-center gap-1.5">
        <div className="max-sm:min-h-11 relative flex-1 min-w-0 rounded-lg cursor-pointer focus-within:ring-2 focus-within:ring-primary-emphasis">
          <div className={`max-sm:min-h-11 text-sm bg-surface-hover border rounded-lg px-2.5 py-1.5 select-none flex items-center justify-between pointer-events-none ${error ? "border-danger" : "border-line-strong"} ${value ? "text-fg" : "text-fg-secondary"}`}>
            <span aria-hidden="true">{value ? formatDateStr(value, userDateFormat) : userDateFormat.toLowerCase()}</span>
            <svg aria-hidden="true" className="w-4 h-4 opacity-70 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1.5" y="2.5" width="13" height="12" rx="1.5" /><path d="M5 1v3M11 1v3M1.5 6h13" /></svg>
          </div>
          <input
            ref={inputRef}
            id={id}
            type="date"
            value={value ?? ""}
            min={min}
            max={max}
            aria-invalid={error !== null}
            aria-describedby={helperId}
            onChange={(e) => onChange(e.target.value || null)}
            onClick={() => openNativeDatePicker(inputRef.current)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>
        {value && (
          <button
            type="button"
            // The button unmounts with the date, so focus goes back to the field instead of <body>.
            onClick={() => { onChange(null); inputRef.current?.focus(); }}
            className="max-sm:min-h-11 max-sm:min-w-11 px-1 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
            title="Clear waiting date"
            aria-label="Clear waiting date"
          >
            ✕
          </button>
        )}
      </div>
      <p id={helperId} role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4">
        <span className={error ? "text-danger" : "text-fg-muted"}>{error ?? HELPER}</span>
      </p>
    </div>
  );
}

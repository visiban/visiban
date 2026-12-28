import { useId } from "react";
import { thresholdDraftError, type ThresholdDraft } from "../../utils/customFieldValue";
import ThresholdMark from "../Card/ThresholdMark";

interface Props {
  isDate: boolean;
  draft: ThresholdDraft;
  onChange: (next: ThresholdDraft) => void;
  /** Where a marked value shows, as the legend words it (#2217): "cards" or "swimlanes". */
  shownOn: "cards" | "swimlanes";
}

// Dates read as "on or after / on or before" (inclusive, calendar wording);
// the API values stay `above` / `below` for both field types.
const directions = (isDate: boolean): { value: ThresholdDraft["direction"]; label: string }[] => [
  { value: "", label: "Off" },
  { value: "above", label: isDate ? "On or after" : "Above" },
  { value: "below", label: isDate ? "On or before" : "Below" },
];

/**
 * The "Thresholds" block of the Board Settings card-field (#1122) and
 * swimlane-field (#2217) editors, rendered only for number and date fields.
 * Display-only: a value at or beyond a threshold is marked on the card face or
 * the lane band with a chevron and bold weight, never a color. Date thresholds are whole days relative to today.
 * An invalid draft shows its message here and blocks Save.
 */
export default function ThresholdFields({ isDate, draft, onChange, shownOn }: Props) {
  const id = useId();
  const error = thresholdDraftError(isDate, draft);
  const off = draft.direction === "";
  // Mark only the input that is wrong: a side that does not parse, else (an order
  // or an empty pair) the alert side, or the warn side when neither is set.
  const warnUnparsed = draft.warn.trim() !== "" && thresholdDraftError(isDate, { ...draft, alert: "" }) !== null;
  const alertUnparsed = draft.alert.trim() !== "" && thresholdDraftError(isDate, { ...draft, warn: "" }) !== null;
  const bothSet = draft.warn.trim() !== "" && draft.alert.trim() !== "";
  const neither = draft.warn.trim() === "" && draft.alert.trim() === "";
  const warnBad = !!error && (warnUnparsed || (!alertUnparsed && neither));
  const alertBad = !!error && (alertUnparsed || (!warnUnparsed && bothSet));
  const inputClasses =
    "bg-surface border rounded px-3 py-1.5 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 w-full disabled:opacity-50";
  const okInput = "border-line focus:ring-primary-emphasis focus:border-transparent";
  const badInput = "border-danger focus:ring-danger-emphasis";
  const unit = isDate ? "Days from today" : "Value";
  const unitSuffix = isDate ? " (days from today)" : "";

  return (
    <fieldset className="mb-3">
      <legend className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Thresholds</legend>
      <div role="radiogroup" aria-label="Mark values" className="flex flex-wrap gap-3 mb-2">
        {directions(isDate).map((d) => (
          <label key={d.value || "off"} className="inline-flex items-center gap-1.5 text-sm text-fg-secondary max-sm:min-h-11">
            <input
              type="radio"
              className="accent-primary"
              name={`${id}-direction`}
              value={d.value}
              checked={draft.direction === d.value}
              onChange={() => onChange({ ...draft, direction: d.value })}
            />
            {d.label}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-fg-secondary">Warn at{unitSuffix}</span>
          <input
            type="number"
            step={isDate ? 1 : "any"}
            inputMode={isDate ? "numeric" : "decimal"}
            value={draft.warn}
            disabled={off}
            onChange={(e) => onChange({ ...draft, warn: e.target.value })}
            placeholder={unit}
            aria-invalid={warnBad ? true : undefined}
            aria-describedby={`${id}-help`}
            className={`${inputClasses} ${warnBad ? badInput : okInput}`}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-fg-secondary">Alert at{unitSuffix}</span>
          <input
            type="number"
            step={isDate ? 1 : "any"}
            inputMode={isDate ? "numeric" : "decimal"}
            value={draft.alert}
            disabled={off}
            onChange={(e) => onChange({ ...draft, alert: e.target.value })}
            placeholder={unit}
            aria-invalid={alertBad ? true : undefined}
            aria-describedby={`${id}-help`}
            className={`${inputClasses} ${alertBad ? badInput : okInput}`}
          />
        </label>
      </div>
      {/* Reserved slot (§ Inline status messages): the legend by default, the error when invalid. */}
      <p id={`${id}-help`} className="text-xs min-h-8 mt-1">
        <span role="alert" className={error ? "text-danger" : "sr-only"}>{error}</span>
        {!error && (
          <span className="inline-flex flex-wrap items-center gap-1 text-fg-muted" data-testid="threshold-legend">
            <ThresholdMark level="warn" direction={draft.direction || "above"} />
            <span>warning,</span>
            <ThresholdMark level="alert" direction={draft.direction || "above"} />
            <span>alert, shown in bold on {shownOn}.{isDate ? " Negative days are in the past." : ""}</span>
          </span>
        )}
      </p>
    </fieldset>
  );
}

import { useId, useRef, useState } from "react";
import { thresholdDraftError, withThresholdDirection, type ThresholdDraft, type ThresholdInput } from "../../utils/customFieldValue";
import { formatDateStr } from "../../utils/date";
import { openNativeDatePicker } from "../../utils/nativeDatePicker";
import ThresholdMark from "../Card/ThresholdMark";
import ActiveMark from "../Common/ActiveMark";
import { segmentPadding } from "../Common/segmentPadding";

interface Props {
  isDate: boolean;
  draft: ThresholdDraft;
  onChange: (next: ThresholdDraft) => void;
  /** Where a marked value shows, as the legend words it (#2217): "cards" or "swimlanes". */
  shownOn: "cards" | "swimlanes";
  /** The viewer's date format, for the fixed-date inputs (#2219). */
  userDateFormat: string;
}

// Dates read as "on or after / on or before" (inclusive, calendar wording);
// the API values stay `above` / `below` for both field types. The band is a
// number idea, so a date field does not offer it (#2219).
const directions = (isDate: boolean): { value: ThresholdDraft["direction"]; label: string }[] => [
  { value: "", label: "Off" },
  { value: "above", label: isDate ? "On or after" : "Above" },
  { value: "below", label: isDate ? "On or before" : "Below" },
  ...(isDate ? [] : [{ value: "band" as const, label: "Low or high" }]),
];

const BASES: { value: ThresholdDraft["basis"]; label: string }[] = [
  { value: "days", label: "Days from today" },
  { value: "date", label: "Fixed date" },
];

// The chip radio group of `NumberFormatFields`, plus a disabled state for Off.
const CHIP =
  "inline-flex items-center justify-center gap-1 rounded border text-sm min-h-11 sm:[@media(pointer:fine)]:min-h-8 transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis";
const CHIP_ACTIVE = "border-primary-emphasis bg-primary-emphasis/10 text-fg font-medium";
const CHIP_IDLE = "border-line-strong text-fg-secondary";

const INPUT_GRID = "grid grid-cols-1 min-[400px]:grid-cols-2 gap-3";
// A date box plus its 44px clear button needs 11rem. A screen breakpoint cannot say that: the settings side nav
// makes the panel narrower at 640px than at 480px, so the columns follow the room there is (#2219).
const DATE_GRID = "grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3";

interface InputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  invalid: boolean;
  helpId: string;
}

function NumberInput({ label, value, onChange, disabled, invalid, helpId, wholeDays }: InputProps & { wholeDays: boolean }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-fg-secondary">{label}</span>
      <input
        type="number"
        step={wholeDays ? 1 : "any"}
        inputMode={wholeDays ? "numeric" : "decimal"}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder={wholeDays ? "Days from today" : "Value"}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={helpId}
        className={`[@media(pointer:coarse)]:min-h-11 bg-surface border rounded px-3 py-1.5 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 w-full disabled:opacity-50 ${invalid ? "border-danger focus:ring-danger-emphasis" : "border-line focus:ring-primary-emphasis focus:border-transparent"}`}
      />
    </label>
  );
}

/**
 * A fixed threshold date (#2219): the value in the viewer's own format under a
 * transparent native date input, as in `WaitingUntilField`. Focus is reported
 * so a year still being typed is not called an error.
 */
function DateInput({ label, clearLabel, value, onChange, disabled, invalid, helpId, userDateFormat, onFocusChange }: InputProps & {
  clearLabel: string;
  userDateFormat: string;
  onFocusChange: (focused: boolean) => void;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <label htmlFor={id} className="text-xs text-fg-secondary">{label}</label>
      <div className="flex items-center gap-1.5">
        <div className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 relative flex-1 min-w-0 rounded focus-within:ring-2 ${invalid ? "focus-within:ring-danger-emphasis" : "focus-within:ring-primary-emphasis"} ${disabled ? "opacity-50" : ""}`}>
          <div className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm bg-surface-hover border rounded px-3 py-1.5 select-none flex items-center justify-between gap-2 pointer-events-none ${invalid ? "border-danger" : "border-line-strong"} ${value ? "text-fg" : "text-fg-secondary"}`}>
            <span aria-hidden="true">{value ? formatDateStr(value, userDateFormat) : userDateFormat.toLowerCase()}</span>
            <svg aria-hidden="true" className="w-4 h-4 opacity-70 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="1.5" y="2.5" width="13" height="12" rx="1.5" /><path d="M5 1v3M11 1v3M1.5 6h13" /></svg>
          </div>
          <input
            ref={inputRef}
            id={id}
            type="date"
            value={value}
            // Stops the year at four digits; without it a browser accepts six.
            max="9999-12-31"
            disabled={disabled}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={helpId}
            onChange={(e) => onChange(e.target.value)}
            onClick={() => openNativeDatePicker(inputRef.current)}
            onFocus={() => onFocusChange(true)}
            onBlur={() => onFocusChange(false)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
          />
        </div>
        {value && !disabled && (
          <button
            type="button"
            // The button unmounts with the date, so focus goes back to the input instead of <body>.
            onClick={() => { onChange(""); inputRef.current?.focus(); }}
            className="min-w-6 min-h-6 max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 px-1 text-fg-muted hover:text-danger transition text-xs shrink-0 focus:outline-none focus:ring-2 focus:ring-danger-emphasis rounded"
            title={clearLabel}
            aria-label={clearLabel}
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The "Thresholds" block of the Board Settings card-field (#1122) and
 * swimlane-field (#2217) editors, rendered only for number and date fields.
 * Display-only: a value at or beyond a threshold is marked on the card face or
 * the lane band with a chevron and bold weight, never a color. A number field
 * can be marked above, below, or on both sides of a band; a date field compares
 * with today or with fixed dates (#2219). Each layout keeps its own typed text,
 * and only the one on screen is saved. An invalid draft shows its message here
 * and blocks Save.
 */
export default function ThresholdFields({ isDate, draft, onChange, shownOn, userDateFormat }: Props) {
  const id = useId();
  const helpId = `${id}-help`;
  const [focusedDate, setFocusedDate] = useState<ThresholdInput | null>(null);
  const off = draft.direction === "";
  // Off disables the inputs but keeps the layout they belong to.
  const band = !isDate && draft.shape === "band";
  const fixedDate = isDate && draft.basis === "date";
  const problem = thresholdDraftError(isDate, draft);
  // A year still being typed is not a mistake yet. Save stays blocked either way.
  const invalidInputs = problem?.inputs.filter((k) => !(problem.partialDate && k === focusedDate)) ?? [];
  const error = problem && invalidInputs.length > 0 ? problem.message : null;

  const field = (slot: ThresholdInput, label: string) => ({
    label, helpId, value: draft[slot], disabled: off, invalid: invalidInputs.includes(slot),
    onChange: (value: string) => onChange({ ...draft, [slot]: value }),
  });
  const number = (slot: ThresholdInput, label: string) => <NumberInput {...field(slot, label)} wholeDays={isDate} />;
  const date = (slot: ThresholdInput, label: string, clearLabel: string) => (
    <DateInput
      {...field(slot, label)}
      clearLabel={clearLabel}
      userDateFormat={userDateFormat}
      onFocusChange={(focused) => setFocusedDate(focused ? slot : null)}
    />
  );
  const side = draft.shape === "below" ? "below" : "above";
  const daysSuffix = isDate ? " (days from today)" : "";
  const marks = (level: "warn" | "alert") => band
    ? <><ThresholdMark level={level} side="below" />{"\u00a0"}<ThresholdMark level={level} side="above" /></>
    : <ThresholdMark level={level} side={side} />;
  const legendNote = band ? " Chevrons point left for low values and right for high values."
    : fixedDate ? ` Compares each ${shownOn === "cards" ? "card" : "swimlane"}'s date with the dates set here, not with today.`
    : isDate ? " Negative days are in the past." : "";

  return (
    <fieldset className="mb-3 min-w-0">
      <legend className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">Thresholds</legend>
      <div role="radiogroup" aria-label="Mark values" className="flex flex-wrap gap-3 mb-2">
        {directions(isDate).map((d) => (
          <label key={d.value || "off"} className="inline-flex items-center gap-1.5 text-sm text-fg-secondary max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11">
            <input
              type="radio"
              className="accent-primary"
              name={`${id}-direction`}
              value={d.value}
              checked={draft.direction === d.value}
              onChange={() => onChange(withThresholdDirection(draft, d.value))}
            />
            {d.label}
          </label>
        ))}
      </div>
      {isDate && (
        <fieldset className="mb-2 min-w-0" disabled={off}>
          <legend className="text-xs text-fg-secondary mb-1">Compare with</legend>
          <div className="flex flex-wrap gap-2">
            {BASES.map((b) => {
              const active = draft.basis === b.value;
              return (
                <label
                  key={b.value}
                  className={`${CHIP} ${segmentPadding(active, "px-3")} ${active ? CHIP_ACTIVE : CHIP_IDLE} ${off ? "opacity-50 cursor-not-allowed" : `cursor-pointer ${active ? "" : "hover:bg-surface-hover/40"}`}`}
                >
                  <input
                    type="radio"
                    name={`${id}-basis`}
                    className="sr-only"
                    checked={active}
                    onChange={() => onChange({ ...draft, basis: b.value })}
                  />
                  {active && <ActiveMark active />}
                  {b.label}
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {band ? (
        // In number-line order, which is also the tab order and the stacked order on a phone.
        <div className="flex flex-col gap-2">
          <fieldset className="min-w-0">
            <legend className="text-xs font-medium text-fg-secondary mb-1">Low values</legend>
            <div className={INPUT_GRID}>
              {number("lowAlert", "Alert at or below")}
              {number("lowWarn", "Warn at or below")}
            </div>
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="text-xs font-medium text-fg-secondary mb-1">High values</legend>
            <div className={INPUT_GRID}>
              {number("highWarn", "Warn at or above")}
              {number("highAlert", "Alert at or above")}
            </div>
          </fieldset>
        </div>
      ) : fixedDate ? (
        <div className={DATE_GRID}>
          {date("warnDate", `Warn on or ${side === "above" ? "after" : "before"}`, "Clear warning date")}
          {date("alertDate", `Alert on or ${side === "above" ? "after" : "before"}`, "Clear alert date")}
        </div>
      ) : (
        <div className={INPUT_GRID}>
          {number("warn", `Warn at${daysSuffix}`)}
          {number("alert", `Alert at${daysSuffix}`)}
        </div>
      )}
      {/* Reserved slot (§ Inline status messages): the legend by default, the error when invalid. The two share
          one grid cell and the legend only turns invisible, so the slot keeps its height and nothing jumps. */}
      <p id={helpId} className="grid text-xs min-h-8 mt-1">
        <span role="alert" className={error ? "col-start-1 row-start-1 text-danger" : "sr-only"}>{error}</span>
        {/* Running text, not a flex row: a flex row drops the long last phrase to its own line, away from its marks. */}
        <span className={`col-start-1 row-start-1 text-fg-muted [&_svg]:inline ${error ? "invisible" : ""}`} data-testid="threshold-legend">
          {marks("warn")}{"\u00a0warning, "}{marks("alert")}{`\u00a0alert, shown in bold on ${shownOn}.${legendNote}`}
        </span>
      </p>
    </fieldset>
  );
}

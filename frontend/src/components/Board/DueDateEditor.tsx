import { useRef, useState } from "react";
import type { FilterState } from "./FilterBar";
import { DUE_DATE_OPTIONS } from "./filterOptions";
import { isDueRangeActive, isDueRangeInverted, type DueRange } from "../../utils/dueRangeFilter";

interface Props {
  filters: FilterState;
  onChange: (next: FilterState) => void;
  /** The radio group's `name`, unique per editor instance. */
  name: string;
}

const RADIO_ROW =
  "flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis";
const DATE_INPUT =
  "w-full bg-surface border border-line-strong rounded px-2 py-1 max-sm:min-h-11 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

/**
 * The Due date row's editor (#2694, #2742): Any, the four presets, and Custom range with From / To date
 * inputs. A preset and a range never apply together: picking one drops the other. Custom range stays
 * selected while both inputs are empty (local state), but an empty range is not stored, so it filters
 * nothing and counts as no filter.
 */
export function DueDateEditor({ filters, onChange, name }: Props) {
  const rangeActive = isDueRangeActive(filters.dueRange);
  const [customPicked, setCustomPicked] = useState(rangeActive);
  const fromRef = useRef<HTMLInputElement>(null);
  const custom = rangeActive || (customPicked && filters.dueDate === null);
  const range: DueRange = filters.dueRange ?? {};

  const withoutRange = (): FilterState => {
    const { dueRange: _dropped, ...rest } = filters;
    return rest;
  };
  const pickPreset = (value: FilterState["dueDate"]) => {
    setCustomPicked(false);
    onChange({ ...withoutRange(), dueDate: value });
  };
  const pickCustom = () => {
    setCustomPicked(true);
    if (filters.dueDate !== null) onChange({ ...filters, dueDate: null });
    // Move focus to the first date input so a keyboard user lands where the next step is.
    requestAnimationFrame(() => fromRef.current?.focus());
  };
  const setBound = (key: keyof DueRange, value: string) => {
    const next: DueRange = { ...range };
    if (value) next[key] = value;
    else delete next[key];
    const base = { ...withoutRange(), dueDate: null };
    onChange(isDueRangeActive(next) ? { ...base, dueRange: next } : base);
  };

  return (
    <div>
      <div role="radiogroup" aria-label="Due date">
        {[{ value: null, label: "Any" }, ...DUE_DATE_OPTIONS].map((o) => (
          <label key={o.value ?? "any"} className={RADIO_ROW}>
            <input
              type="radio"
              name={name}
              checked={!custom && filters.dueDate === o.value}
              onChange={() => pickPreset(o.value)}
              className="accent-primary"
            />
            {o.label}
          </label>
        ))}
        <label className={RADIO_ROW}>
          <input type="radio" name={name} checked={custom} onChange={pickCustom} className="accent-primary" />
          Custom range
        </label>
      </div>
      {custom && (
        <div role="group" aria-label="Custom due date range" className="mt-1 grid grid-cols-2 gap-2 px-2 pb-1">
          <label className="flex flex-col gap-1 text-xs text-fg-secondary">
            From
            <input ref={fromRef} type="date" value={range.from ?? ""} max={range.to} onChange={(e) => setBound("from", e.target.value)} className={DATE_INPUT} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-secondary">
            To
            <input type="date" value={range.to ?? ""} min={range.from} onChange={(e) => setBound("to", e.target.value)} className={DATE_INPUT} />
          </label>
          <p className="col-span-2 text-xs text-fg-secondary" aria-live="polite">
            {isDueRangeInverted(filters.dueRange)
              ? "From is after To, so no card matches."
              : "Both dates are included. Leave one empty for an open range."}
          </p>
        </div>
      )}
    </div>
  );
}

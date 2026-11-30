import { useId, useState } from "react";
import type { CustomFieldDefinition } from "../../types";
import type { CustomFieldFilterValue } from "./FilterBar";
import { DIMENSION_RESOLUTION_OPTIONS, type DimensionFilterResolution } from "../../utils/dimensionFilter";

type ChoiceValue = Extract<CustomFieldFilterValue, { kind: "choice" }>;

interface Props {
  definition: Pick<CustomFieldDefinition, "id" | "name">;
  value: ChoiceValue;
  onChange: (value: ChoiceValue) => void;
  /** The field's exact choices, with the same color dots as a dropdown filter. */
  choices: { value: string; label: string; color?: string }[];
  /** The board's `staleness_threshold_days`, for the Stale hint. */
  stalenessDays: number;
}

const ROW = "flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis";

/**
 * A dimension field's filter editor in the Filter panel (#2653): Resolution
 * checkboxes, then Unassigned and Stale, then the exact-choice list collapsed
 * under "Pick exact states". Its own component, holding only the disclosure
 * state, so the filter-panel redesign (#2690) can move it as a unit. Unchecking
 * the last box of a key writes the key as absent, never `[]` or `false`, so a
 * cleared entry saves as the plain `{kind, values}` an older client reads.
 */
export default function DimensionFilterEditor({ definition, value, onChange, choices, stalenessDays }: Props) {
  const ids = useId();
  // Open on first render when exact states are already picked, so a loaded filter never hides them.
  const [exactOpen, setExactOpen] = useState(value.values.length > 0);
  const resolutions = value.resolutions ?? [];
  const toggleResolution = (r: DimensionFilterResolution) => {
    const next = resolutions.includes(r) ? resolutions.filter((x) => x !== r) : [...resolutions, r];
    onChange({ ...value, resolutions: next.length > 0 ? next : undefined });
  };
  const toggleValue = (c: string) =>
    onChange({ ...value, values: value.values.includes(c) ? value.values.filter((x) => x !== c) : [...value.values, c] });
  const days = `${stalenessDays} ${stalenessDays === 1 ? "day" : "days"}`;

  return (
    <div role="group" aria-label={definition.name} className="flex flex-col gap-1">
      <div role="group" aria-labelledby={`${ids}-res`}>
        <p id={`${ids}-res`} className="px-2 pt-1 text-xs font-medium text-fg-tertiary">Resolution</p>
        {DIMENSION_RESOLUTION_OPTIONS.map((o) => (
          <label key={o.value} className={ROW}>
            <input type="checkbox" checked={resolutions.includes(o.value)} onChange={() => toggleResolution(o.value)} className="accent-primary" />
            <span className="min-w-0 break-words">{o.label}</span>
          </label>
        ))}
      </div>
      <div className="border-t border-line pt-1">
        <label className={ROW}>
          <input
            type="checkbox"
            checked={value.unassigned === true}
            onChange={() => onChange({ ...value, unassigned: value.unassigned ? undefined : true })}
            aria-describedby={`${ids}-un`}
            className="accent-primary"
          />
          <span className="min-w-0 break-words">Unassigned</span>
        </label>
        <p id={`${ids}-un`} className="px-2 pl-8 text-xs text-fg-tertiary">Open or not set, with no plan owner</p>
        <label className={ROW}>
          <input
            type="checkbox"
            checked={value.stale === true}
            onChange={() => onChange({ ...value, stale: value.stale ? undefined : true })}
            aria-describedby={`${ids}-st`}
            className="accent-primary"
          />
          <span className="min-w-0 break-words">Stale</span>
        </label>
        <p id={`${ids}-st`} className="px-2 pl-8 text-xs text-fg-tertiary">Open or not set, unchanged for {days} or more</p>
      </div>
      <div className="border-t border-line pt-1">
        <button
          type="button"
          aria-expanded={exactOpen}
          aria-controls={exactOpen ? `${ids}-exact` : undefined}
          onClick={() => setExactOpen((o) => !o)}
          className="flex w-full items-center gap-1 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <span aria-hidden="true" className={`inline-block transition-transform motion-reduce:transition-none ${exactOpen ? "rotate-90" : ""}`}>›</span>
          Pick exact states
          {!exactOpen && value.values.length > 0 && <span className="ml-auto text-xs text-fg-tertiary">{value.values.length} picked</span>}
        </button>
        {exactOpen && (
          <div id={`${ids}-exact`} role="group" aria-label={`${definition.name} exact states`}>
            {choices.length === 0 && <p className="px-2 py-1 text-sm text-fg-secondary">No choices on this field.</p>}
            {choices.map((c) => (
              <label key={c.value} className={ROW}>
                <input type="checkbox" checked={value.values.includes(c.value)} onChange={() => toggleValue(c.value)} className="accent-primary" />
                {c.color && <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />}
                <span className="min-w-0 break-words">{c.label}</span>
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

import { useState } from "react";
import type { ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition } from "../../types";
import { COMPUTED_VALUE_BAND_VISIBLE, computedValueSentence, computedValueSuffix, formatComputedValue } from "../../utils/computedValues";
import { computedValueKey } from "../../hooks/useComputedValueResults";
import { loadLaneValuesOpen, saveLaneValuesOpen } from "../../utils/laneDetailsOpen";

/** What every band needs to draw its swimlane values (#1851); built once per board render. */
export interface BandComputedValues {
  /** The values a band may show, in band order. Follow-the-filter values are left out when the filtered read is impossible. */
  definitions: ComputedValueDefinition[];
  /** Null while loading. */
  results: ReadonlyMap<number, ComputedValueResult> | null;
  /** A board filter, Show chip or search text is hiding cards. */
  filterActive: boolean;
  changed: ReadonlySet<string>;
  fields: CustomFieldDefinition[];
}

/**
 * A band's swimlane values (#1851): after the rollup, two visible and the rest behind
 * a +N / Less pill (per lane, remembered on this device). Text only, one step quieter
 * than the rollup: label in Text 3, number in Text 2 at regular weight with tabular
 * figures. The caller leaves it out on a collapsed lane. A recalculated number is
 * underlined for 2 seconds (also under reduced motion: a static underline is not motion) and
 * never announced.
 */
export default function SwimlaneValues({ boardId, laneId, laneName, values, phone = false }: {
  boardId: number;
  laneId: number;
  laneName: string;
  values: BandComputedValues;
  phone?: boolean;
}) {
  const [open, setOpen] = useState(() => loadLaneValuesOpen(boardId, laneId));
  const { definitions, results, filterActive, changed, fields } = values;
  if (definitions.length === 0) return null;
  const extra = definitions.length - COMPUTED_VALUE_BAND_VISIBLE;
  const shown = open || extra <= 0 ? definitions : definitions.slice(0, COMPUTED_VALUE_BAND_VISIBLE);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    saveLaneValuesOpen(boardId, laneId, next);
  };
  return (
    <div
      role="group"
      aria-label={`Swimlane values for ${laneName}`}
      data-testid={phone ? "phone-lane-values" : "swimlane-values"}
      data-values-open={open && extra > 0 ? "" : undefined}
      // Wraps on every width: with +N open a band can hold 8 values, which never fit one line.
      // Each value stays whole (whitespace-nowrap); the band grows to the wrapped lines.
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-normal ${phone ? "" : "justify-end"}`}
    >
      {shown.map((def) => {
        const field = def.field === null ? null : fields.find((f) => f.id === def.field) ?? null;
        // A lane missing from a landed result (created since) still reads as loading.
        const lane = results?.get(def.id)?.lanes.find((l) => l.swimlane_id === laneId) ?? null;
        const suffix = computedValueSuffix(def, filterActive);
        const isChanged = lane !== null && changed.has(computedValueKey(def.id, laneId));
        return (
          <span key={def.id} className="whitespace-nowrap" data-testid="swimlane-value">
            <span aria-hidden="true">
              <span className="text-fg-tertiary">{def.label}</span>{" "}
              {lane === null ? (
                <span data-testid="swimlane-value-placeholder" className="inline-block align-middle w-10 h-3 rounded bg-surface-active" />
              ) : (
                <span
                  data-testid="swimlane-value-number"
                  data-changed={isChanged || undefined}
                  className={`text-fg-secondary tabular-nums ${isChanged ? "underline decoration-2 underline-offset-4 decoration-primary-emphasis" : ""}`}
                >
                  {formatComputedValue(lane.value, def.aggregate, field)}
                </span>
              )}
              {suffix && <>{" "}<span className="text-fg-tertiary">{suffix}</span></>}
            </span>
            <span className="sr-only">{computedValueSentence(def, lane, field, filterActive)}</span>
          </span>
        );
      })}
      {extra > 0 && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); toggle(); }}
          aria-expanded={open}
          aria-label={open ? `Show fewer values for ${laneName}` : `Show ${extra} more ${extra === 1 ? "value" : "values"} for ${laneName}`}
          data-testid="swimlane-values-toggle"
          className={`inline-flex items-center justify-center px-2 rounded-full border border-line text-xs font-semibold text-fg-secondary hover:text-fg hover:bg-surface-hover shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${phone ? "min-h-11 min-w-11" : "h-[26px] [@media(pointer:coarse)]:min-h-11"}`}
        >
          {open ? "Less" : `+${extra}`}
        </button>
      )}
    </div>
  );
}

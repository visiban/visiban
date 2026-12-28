import { useState } from "react";
import type { ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition } from "../../types";
import {
  COMPUTED_VALUE_BAND_VISIBLE, bandValueSentence, computedValueSuffix, formatComputedValue, type BandValue,
} from "../../utils/computedValues";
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
  const toggle = () => {
    const next = !open;
    setOpen(next);
    saveLaneValuesOpen(boardId, laneId, next);
  };
  const bandValues: BandValue[] = definitions.map((def) => {
    // A lane missing from a landed result (created since) still reads as loading.
    const lane = results?.get(def.id)?.lanes.find((l) => l.swimlane_id === laneId) ?? null;
    return {
      key: def.id,
      label: def.label,
      aggregate: def.aggregate,
      format: def.field === null ? null : fields.find((f) => f.id === def.field) ?? null,
      hasField: def.field !== null,
      lane,
      suffix: computedValueSuffix(def, filterActive),
      spokenScope: filterActive ? (def.filter_mode === "whole_lane" ? "whole swimlane" : "shown cards only") : null,
      changed: lane !== null && changed.has(computedValueKey(def.id, laneId)),
    };
  });
  return <SwimlaneValuesBand laneName={laneName} values={bandValues} open={open} onToggle={toggle} phone={phone} />;
}

/**
 * The presentational core of a lane's values (#3224): the board band (`variant="band"`, a
 * wrapping row) and the public share page's lane panel (`variant="panel"`, a vertical
 * stack whose values wrap inside a 160px label panel). Same group, sentence and pill.
 */
export function SwimlaneValuesBand({ laneName, values, open, onToggle, phone = false, variant = "band" }: {
  laneName: string;
  values: BandValue[];
  open: boolean;
  onToggle: () => void;
  phone?: boolean;
  variant?: "band" | "panel";
}) {
  if (values.length === 0) return null;
  const panel = variant === "panel";
  const extra = values.length - COMPUTED_VALUE_BAND_VISIBLE;
  const shown = open || extra <= 0 ? values : values.slice(0, COMPUTED_VALUE_BAND_VISIBLE);
  const testId = phone ? "phone-lane-values" : panel ? "share-lane-values" : "swimlane-values";
  const groupClass = panel
    // `max-w-full` twice (#2883): the share page's lane panel is an `items-start` column, and so is this group, so
    // without a maximum each is as wide as its longest label and `min-w-0` does not stop that.
    ? `flex flex-col items-start gap-1 min-w-0 max-w-full font-normal ${phone ? "text-sm" : "text-xs"}`
    // Wraps on every width: with +N open a band can hold 8 values, which never fit one line.
    // Each value stays whole on the desktop band (whitespace-nowrap), which grows to the wrapped lines.
    // On a phone a value wider than the screen wraps inside itself (#2883); a shorter one stays whole.
    : `flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-normal ${phone ? "" : "justify-end"}`;
  return (
    <div
      role="group"
      aria-label={`Swimlane values for ${laneName}`}
      data-testid={testId}
      data-values-open={open && extra > 0 ? "" : undefined}
      className={groupClass}
    >
      {shown.map((v) => (
        <span key={v.key} className={panel || phone ? "break-words min-w-0 max-w-full" : "whitespace-nowrap"} data-testid="swimlane-value">
          <span aria-hidden="true">
            <span className="text-fg-tertiary">{v.label}</span>{" "}
            {v.lane === null ? (
              <span data-testid="swimlane-value-placeholder" className="inline-block align-middle w-10 h-3 rounded bg-surface-active" />
            ) : (
              <span
                data-testid="swimlane-value-number"
                data-changed={v.changed || undefined}
                className={`text-fg-secondary tabular-nums ${v.changed ? "underline decoration-2 underline-offset-4 decoration-primary-emphasis" : ""}`}
              >
                {formatComputedValue(v.lane.value, v.aggregate, v.format)}
              </span>
            )}
            {v.suffix && <>{" "}<span className="text-fg-tertiary">{v.suffix}</span></>}
          </span>
          <span className="sr-only">{bandValueSentence(v)}</span>
        </span>
      ))}
      {extra > 0 && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onToggle(); }}
          aria-expanded={open}
          aria-label={open ? `Show fewer values for ${laneName}` : `Show ${extra} more ${extra === 1 ? "value" : "values"} for ${laneName}`}
          data-testid="swimlane-values-toggle"
          className={`inline-flex items-center justify-center px-2 rounded-full border border-line text-xs font-semibold text-fg-secondary hover:text-fg hover:bg-surface-hover shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${panel ? "mt-0.5 self-start " : ""}${phone ? "min-h-11 min-w-11" : "h-[26px] [@media(pointer:coarse)]:min-h-11"}`}
        >
          {open ? "Less" : `+${extra}`}
        </button>
      )}
    </div>
  );
}

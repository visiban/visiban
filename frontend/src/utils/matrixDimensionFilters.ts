import type { CustomFieldDefinition } from "../types";
import type { FilterState, CustomFieldFilterValue } from "../components/Board/FilterBar";
import { isCustomFieldFilterValueActive as isCustomFieldFilterActive } from "./customFieldFilter";
import { isDimensionField } from "./stages";
import { isDimensionFilterActive, type DimensionFilterResolution } from "./dimensionFilter";
import type { MatrixDimensionFilter } from "./dimensionMatrix";

/**
 * How the Filter panel's dimension filters (#2653) reach the matrix (#2746). A dimension's Resolution, Unassigned and
 * Stale ride on its `choice` entry in `customFields`; the matrix endpoint applies exactly those three (`seg`,
 * `unassigned`, `stale`). Pure, no React.
 */

type ChoiceEntry = Extract<CustomFieldFilterValue, { kind: "choice" }>;

const isChoice = (v: CustomFieldFilterValue | undefined): v is ChoiceEntry => v?.kind === "choice";

/** An entry the endpoint can apply whole: a plain choice entry (no exact choices, default operator) with dimension keys. */
function appliesToMatrix(v: CustomFieldFilterValue | undefined): v is ChoiceEntry {
  return isChoice(v) && v.values.length === 0 && (v.op === undefined || v.op === "in") && isDimensionFilterActive(v);
}

/** The shared dimension filters the matrix applies, by field id; only dimension fields of this board. */
export function matrixDimensionFilters(
  customFields: FilterState["customFields"],
  defs: Pick<CustomFieldDefinition, "id" | "field_type" | "is_dimension">[],
): Record<number, MatrixDimensionFilter> {
  const out: Record<number, MatrixDimensionFilter> = {};
  for (const d of defs) {
    if (!isDimensionField(d as CustomFieldDefinition)) continue;
    const v = customFields[d.id];
    if (!appliesToMatrix(v)) continue;
    out[d.id] = { resolutions: v.resolutions ?? [], unassigned: v.unassigned === true, stale: v.stale === true };
  }
  return out;
}

/** Whether an active card-field filter exists that the matrix cannot apply (exact choices, other operators, non-dimension fields). */
export function matrixUnappliedCardFields(
  customFields: FilterState["customFields"],
  defs: Pick<CustomFieldDefinition, "id" | "field_type" | "is_dimension">[],
): boolean {
  const applied = matrixDimensionFilters(customFields, defs);
  return Object.entries(customFields).some(([id, v]) => isCustomFieldFilterActive(v) && !(Number(id) in applied));
}

const ORDER: DimensionFilterResolution[] = ["open", "not_set", "done", "not_applicable"];

/** The filters with one resolution toggled on a dimension's shared entry; the entry's other keys are kept. */
export function toggleDimensionResolution(filters: FilterState, fieldId: number, res: DimensionFilterResolution): FilterState {
  const cur = filters.customFields[fieldId];
  const base: ChoiceEntry = isChoice(cur) ? cur : { kind: "choice", values: [] };
  const has = (base.resolutions ?? []).includes(res);
  const next = ORDER.filter((r) => (r === res ? !has : (base.resolutions ?? []).includes(r)));
  const entry: ChoiceEntry = { ...base, resolutions: next };
  if (next.length === 0) delete entry.resolutions;
  return { ...filters, customFields: { ...filters.customFields, [fieldId]: entry } };
}

/** The filters with the dimension keys (resolutions, unassigned, stale) of one field cleared; exact choices stay. */
export function clearDimensionKeys(filters: FilterState, fieldId: number): FilterState {
  const cur = filters.customFields[fieldId];
  if (!isChoice(cur)) return filters;
  const { resolutions: _r, unassigned: _u, stale: _s, ...rest } = cur;
  void _r; void _u; void _s;
  return { ...filters, customFields: { ...filters.customFields, [fieldId]: rest as ChoiceEntry } };
}

import type { CustomFieldDefinition } from "../types";
import type { FilterState, CustomFieldFilterValue } from "../components/Board/FilterBar";
import { isCustomFieldFilterValueActive as isCustomFieldFilterActive } from "./customFieldFilter";
import { isDimensionField } from "./stages";
import { isDimensionFilterActive, type DimensionFilterResolution } from "./dimensionFilter";
import type { MatrixDimensionFilter } from "./dimensionMatrix";
import { isLaneFilterActive } from "./laneFilter";

/** The most lane ids the matrix endpoint's `lane` parameter takes (`dimension_matrix._MAX_LIST`). */
export const MATRIX_MAX_LANE_IDS = 100;

/** The note's name for a lane filter past that cap; the one left-out filter that `join=or` never widens. */
export const MATRIX_LANE_CAP_NOTE = "lane filter (keeps more than 100 lanes)";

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

/**
 * The filters with one field's dimension keys (resolutions, unassigned, stale) set to `next`; the entry's other keys
 * stay. A matrix chip dismisses one part through this (#2746, the #2653 chips), so the field's other parts survive.
 */
export function setDimensionKeys(filters: FilterState, fieldId: number, next: MatrixDimensionFilter): FilterState {
  const cur = filters.customFields[fieldId];
  if (cur !== undefined && !isChoice(cur)) return filters;
  const { resolutions: _r, unassigned: _u, stale: _s, ...rest } = cur ?? { kind: "choice" as const, values: [] };
  void _r; void _u; void _s;
  const entry: ChoiceEntry = {
    ...(rest as ChoiceEntry),
    ...(next.resolutions.length > 0 ? { resolutions: ORDER.filter((r) => next.resolutions.includes(r)) } : {}),
    ...(next.unassigned ? { unassigned: true } : {}),
    ...(next.stale ? { stale: true } : {}),
  };
  return { ...filters, customFields: { ...filters.customFields, [fieldId]: entry } };
}

/**
 * Dimension fields whose shared entry is active but has exact choices or another operator (#2746). The matrix drops
 * such an entry whole, so a header count click there would change nothing visible: the matrix disables those counts.
 */
export function matrixLockedDimensionIds(
  customFields: FilterState["customFields"],
  defs: Pick<CustomFieldDefinition, "id" | "field_type" | "is_dimension">[],
): number[] {
  return defs
    .filter((d) => isDimensionField(d as CustomFieldDefinition))
    .filter((d) => { const v = customFields[d.id]; return v !== undefined && isCustomFieldFilterActive(v) && !appliesToMatrix(v); })
    .map((d) => d.id);
}

/**
 * The due-date params for the matrix. "Today" and "this week" are read against the board's `todayStr` (the user's
 * time zone), so they go out as an explicit `dueFrom` / `dueTo` range, narrowed by a Custom range if both are stored,
 * and Cards and Matrix return the same cards. "Overdue" stays a preset: both views use the instance's date for it
 * (#2313). The bounds are inclusive, so "this week" (today and the next 6 days) ends at today + 6.
 */
export function matrixDueParams(
  dueDate: FilterState["dueDate"] | undefined,
  dueRange: FilterState["dueRange"],
  todayStr: string,
): { due: FilterState["dueDate"]; dueFrom?: string; dueTo?: string } {
  let due = dueDate ?? null;
  let from = dueRange?.from;
  let to = dueRange?.to;
  if (due === "today" || due === "this_week") {
    const end = new Date(Date.parse(`${todayStr}T00:00:00Z`) + (due === "today" ? 0 : 6) * 86_400_000).toISOString().slice(0, 10);
    from = from !== undefined && from > todayStr ? from : todayStr;
    to = to !== undefined && to < end ? to : end;
    due = null;
  }
  return { due, ...(from ? { dueFrom: from } : {}), ...(to ? { dueTo: to } : {}) };
}

/**
 * Active Filter-panel filters the matrix does not apply, each with its reason, named in the matrix's one-line note
 * (#1924, #2746). Since #3075 the endpoint applies due date, blocked only, planned, match any, the labels' All / Any
 * and the lane filter (as the lanes it keeps); what is left needs data or rules only the browser has.
 */
export function matrixIgnoredFilterNames(
  filters: FilterState,
  defs: Pick<CustomFieldDefinition, "id" | "field_type" | "is_dimension">[],
  { laneFilterApplied = true }: { laneFilterApplied?: boolean } = {},
): string[] {
  const out: string[] = [];
  // Operators (wildcards, relative dates, number ranges, "has all of") are matched by browser-side rules per field type.
  if (matrixUnappliedCardFields(filters.customFields, defs)) out.push("card fields (this condition works only in Cards)");
  // Sub-column and track state read the stage structure of each card's column, built in the browser.
  if (filters.subColumnIds?.length) out.push("sub-columns (works only in Cards)");
  if (filters.trackStates?.length) out.push("column checks (works only in Cards)");
  if (isLaneFilterActive(filters.laneFilter) && !laneFilterApplied) out.push(MATRIX_LANE_CAP_NOTE);
  // A parent on a board you cannot open is hidden from you; only your own board view knows which. "any" filters too:
  // it means "has a parent" (utils/parentFilter.ts); no filter is `undefined`.
  if (filters.parentFilter !== undefined) out.push("parent (depends on which boards you can open)");
  if (filters.parentLaneFilter != null) out.push("parent lane (depends on which boards you can open)");
  // #3203: the Needs reassignment flag is derived per card in the browser; the endpoint never sees -2.
  if (filters.assigneeIds.includes(-2)) out.push("needs reassignment (works only in Cards)");
  // Unmet entry requirements are counted over every card field and lane field set, in the browser.
  if (filters.entryFilter !== undefined) out.push("entry requirements (works only in Cards)");
  return out;
}

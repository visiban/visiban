import type { FilterState } from "../components/Board/FilterBar";
import { isCustomFieldFilterActive } from "../components/Board/filterOptions";
import type { CustomFieldDefinition } from "../types";
import type { BoardShowMode } from "./childrenMode";
import { isDueRangeActive } from "./dueRangeFilter";
import { isLaneFilterActive } from "./laneFilter";
import { matrixIgnoredFilterNames } from "./matrixDimensionFilters";
import { SHOW_CHIP_LABEL, type ShowChipFilter } from "./showChips";

const QUICK_PREFIX = "quick filters (";
const STALE_PREFIX = "stale cards in ";
const UNMET_PREFIX = "unmet entry in ";

export interface ViewFilterInput {
  filters: FilterState;
  defs: Pick<CustomFieldDefinition, "id" | "field_type" | "is_dimension">[];
  /** False when the lane filter keeps too many lanes for the matrix endpoint. */
  laneFilterApplied: boolean;
  quickFilters: readonly ShowChipFilter[];
  /** The column of the column header's stale quick filter (#3174), or null. */
  staleColumnName: string | null;
  /** The column of the header marker's unmet-entry quick filter (#3652), or null. */
  unmetColumnName?: string | null;
}

/** Every Filter panel row that is on; same activity tests as `countActiveFilters`. */
function activeRowNames(f: FilterState): string[] {
  const rows: [string, boolean][] = [
    ["search", f.search !== ""],
    ["assignee", f.assigneeIds.length > 0],
    ["labels", f.labelIds.length > 0],
    ["priority", f.priorities.length > 0],
    ["due date", f.dueDate !== null || isDueRangeActive(f.dueRange)],
    ["card fields", Object.values(f.customFields).some((v) => isCustomFieldFilterActive(v))],
    ["blocked only", !!f.blockedOnly],
    ["sub-columns", (f.subColumnIds?.length ?? 0) > 0],
    ["column checks", (f.trackStates?.length ?? 0) > 0],
    ["parent", f.parentFilter !== undefined],
    ["parent lane", f.parentLaneFilter !== undefined],
    ["planned", f.plannedFilter !== undefined],
    ["entry requirements", f.entryFilter !== undefined],
    ["lane filters", isLaneFilterActive(f.laneFilter)],
  ];
  return rows.filter(([, on]) => on).map(([name]) => name);
}

/**
 * The active filters a view will not apply (#3495): the one source for View > Show as and for the notes in
 * Children, Matrix and Relations views. Cards view applies everything. Children view applies none. Relations view applies
 * every Filter panel row (#3550) but no quick or column filter. Matrix names keep their "(reason)".
 */
export function ignoredFilterNames(view: BoardShowMode, input: ViewFilterInput): string[] {
  if (view === "cards") return [];
  const { filters, defs, laneFilterApplied, quickFilters, staleColumnName, unmetColumnName = null } = input;
  const out = view === "matrix"
    ? matrixIgnoredFilterNames(filters, defs, { laneFilterApplied })
    : view === "relations" ? [] : activeRowNames(filters);
  if (quickFilters.length > 0) out.push(`${QUICK_PREFIX}${quickFilters.map((k) => SHOW_CHIP_LABEL[k]).join(", ")})`);
  if (staleColumnName !== null) out.push(`${STALE_PREFIX}${staleColumnName}`);
  if (unmetColumnName !== null) out.push(`${UNMET_PREFIX}${unmetColumnName}`);
  return out;
}

/** A quick filter or a column header filter: they only narrow Cards view, so a view without them shows more. */
export const isQuickFilterName = (name: string): boolean => name.startsWith(QUICK_PREFIX) || name.startsWith(STALE_PREFIX) || name.startsWith(UNMET_PREFIX);

/** The Show as wording of a name: no reason in brackets. A column's name is kept whole. */
export function shortFilterName(name: string): string {
  if (name.startsWith(STALE_PREFIX) || name.startsWith(UNMET_PREFIX)) return name;
  if (name.startsWith("card fields (")) return "some card field conditions";
  return name.split(" (")[0];
}

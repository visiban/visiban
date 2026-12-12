import type { FilterState } from "../components/Board/FilterBar";
import { isCustomFieldFilterActive } from "../components/Board/filterOptions";
import type { LaneFilter, LaneRule } from "./laneFilter";
import { normalizeFiltersForSave } from "./customFieldFilter";

/** Sorts object keys and primitive lists, and drops values that filter nothing. */
function canonicalValue(value: unknown): unknown {
  if (value === null || value === undefined || value === "" || value === false) return undefined;
  if (Array.isArray(value)) {
    const items = value.map((v) => canonicalValue(v)).filter((v) => v !== undefined);
    if (items.length === 0) return undefined;
    // Selection order is not a difference; a list of rules keeps its order.
    return items.every((v) => typeof v !== "object") ? [...items].sort((a, b) => String(a).localeCompare(String(b))) : items;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => [k, canonicalValue(v)] as const)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

/**
 * Lane rule and group ids are React keys, not part of what is filtered. The URL form drops them and the
 * parser renumbers from 1, so a preset read back from a reload or shared link must still match.
 */
function withoutLaneIds(laneFilter: LaneFilter | undefined) {
  if (!laneFilter) return laneFilter;
  const rule = ({ id: _id, ...r }: LaneRule) => r;
  const items = laneFilter.items.map((it) => {
    if (it.kind === "rule") return rule(it);
    const { id: _id, rules, ...group } = it;
    return { ...group, rules: rules.map((r) => rule(r)) };
  });
  return { ...laneFilter, items };
}

/**
 * #2706 — what a filter state filters, as a comparable string. It starts from the same normalization saving
 * uses (`normalizeFiltersForSave`), then ignores field order, empty values, inactive card fields, lane rule ids
 * and `visibleCustomFieldFilterIds` (which controls the bar shows, not what is filtered).
 */
export function filterMatchKey(filters: FilterState): string {
  const { visibleCustomFieldFilterIds: _shown, customFields, laneFilter, ...rest } = normalizeFiltersForSave(filters);
  const active = Object.fromEntries(Object.entries(customFields ?? {}).filter(([, v]) => isCustomFieldFilterActive(v)));
  return JSON.stringify(canonicalValue({ ...rest, laneFilter: withoutLaneIds(laneFilter), customFields: active }) ?? {});
}

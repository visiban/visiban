import type { FilterState } from "../components/Board/FilterBar";
import { isCustomFieldFilterActive } from "../components/Board/filterOptions";
import { normalizeFiltersForSave } from "./numberFilter";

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
 * #2706 — what a filter state filters, as a comparable string. It starts from the same normalization saving
 * uses (`normalizeFiltersForSave`), then ignores field order, empty values, inactive card fields and
 * `visibleCustomFieldFilterIds` (which controls the bar shows, not what is filtered).
 */
export function filterMatchKey(filters: FilterState): string {
  const { visibleCustomFieldFilterIds: _shown, customFields, ...rest } = normalizeFiltersForSave(filters);
  const active = Object.fromEntries(Object.entries(customFields ?? {}).filter(([, v]) => isCustomFieldFilterActive(v)));
  return JSON.stringify(canonicalValue({ ...rest, customFields: active }) ?? {});
}

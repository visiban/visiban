import { useEffect, useMemo, useState } from "react";
import type { SavedFilter } from "../types";
import { countActiveFilters, type FilterState } from "../components/Board/FilterBar";
import { filterMatchKey } from "../utils/savedFilterMatch";

/** The saved filter the toolbar names (#2706); `changed` when the current filters no longer equal it. */
export interface AppliedSavedFilter {
  name: string;
  changed: boolean;
}

/**
 * #2706 — which saved filter the board shows.
 *
 * `activeFilterId` is set only on an exact match, so no preset is ever shown as on when it is not. `appliedId`
 * remembers the last exact match, so an edit after it reads as "changed since saved" instead of nothing; it is
 * forgotten once no filter is left, or when that preset is deleted. `toFilters` must apply the same pruning
 * the board applies to the live filters, or a preset naming a deleted label could never match.
 */
export function useAppliedSavedFilter(
  filters: FilterState,
  savedFilters: SavedFilter[],
  toFilters: (saved: SavedFilter) => FilterState,
) {
  const [appliedId, setAppliedId] = useState<number | null>(null);
  const keys = useMemo(
    () => savedFilters.map((sf) => ({ saved: sf, key: filterMatchKey(toFilters(sf)) })),
    [savedFilters, toFilters],
  );
  const active = countActiveFilters(filters) > 0;
  const current = filterMatchKey(filters);
  const matches = active ? keys.filter((k) => k.key === current).map((k) => k.saved) : [];
  // Two presets may hold the same filters: the one the user picked keeps its name.
  const match = matches.find((sf) => sf.id === appliedId) ?? matches[0] ?? null;
  const matchId = match?.id ?? null;
  useEffect(() => {
    if (matchId !== null) setAppliedId(matchId);
    else if (!active) setAppliedId(null);
  }, [matchId, active]);

  const last = active ? savedFilters.find((sf) => sf.id === appliedId) : undefined;
  const display: AppliedSavedFilter | null = match
    ? { name: match.name, changed: false }
    : last
      ? { name: last.name, changed: true }
      : null;
  return { activeFilterId: matchId, appliedId, setAppliedId, display };
}

import { useState, useEffect, useCallback } from "react";
import { sanitizeDueRange } from "../utils/dueRangeFilter";
import type { SavedFilter } from "../types";
import type { FilterState } from "../components/Board/FilterBar";
import { EMPTY_FILTER } from "../components/Board/FilterBar";
import { loadCustomFields } from "./usePersistedFilters";
import { sanitizeLaneFilter } from "../utils/laneFilter";
import { sanitizeSubColumnIds, sanitizeTrackStates } from "../utils/stageFilter";
import { sanitizeParentFilter, sanitizeParentLaneFilter } from "../utils/parentFilter";
import { sanitizePlannedFilter } from "../utils/plannedFilter";
import { sanitizeEntryFilter } from "../utils/entryFilter";
import { normalizeFiltersForSave } from "../utils/customFieldFilter";

export { normalizeFiltersForSave };
import {
  listSavedFilters,
  createSavedFilter,
  deleteSavedFilter,
} from "../api/savedFilters";

/**
 * Manages the list of saved filter presets for a board.
 *
 * Filters are loaded from the backend on mount so they persist across devices.
 * The list is kept in local state and updated optimistically on create/delete
 * to avoid an extra round-trip for the common happy-path case.
 */
export function useSavedFilters(boardId: number) {
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([]);
  const [loading, setLoading] = useState(false);
  // True only after a successful fetch: a failed load must not look like "no saved filters" (#3199 seeding).
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setLoaded(false);
    setError(null);
    listSavedFilters(boardId)
      .then((filters) => { setSavedFilters(filters); setLoaded(true); })
      .catch(() => setError("Failed to load saved filters."))
      .finally(() => setLoading(false));
  }, [boardId]);

  const saveFilter = useCallback(
    async (name: string, filters: FilterState): Promise<{ error?: string }> => {
      try {
        const created = await createSavedFilter(boardId, {
          name,
          state_json: normalizeFiltersForSave(filters) as unknown as Record<string, unknown>,
        });
        setSavedFilters((prev) =>
          [...prev, created].sort((a, b) => a.name.localeCompare(b.name)),
        );
        return {};
      } catch (err: unknown) {
        const detail =
          (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ??
          "Failed to save filter.";
        return { error: detail };
      }
    },
    [boardId],
  );

  const removeFilter = useCallback(
    async (filterId: number): Promise<void> => {
      // Optimistic removal — revert on network failure is not implemented;
      // the user can reload to restore the list. This keeps the UX snappy
      // for the typical success case.
      setSavedFilters((prev) => prev.filter((f) => f.id !== filterId));
      try {
        await deleteSavedFilter(boardId, filterId);
      } catch {
        // Revert the optimistic removal on failure.
        listSavedFilters(boardId)
          .then((filters) => setSavedFilters(filters))
          .catch(() => {/* best-effort revert; ignore secondary error */});
      }
    },
    [boardId],
  );

  /**
   * Convert a saved filter's state_json back into a FilterState, dispatching
   * on state_version so a v2+ payload can be migrated forward when the shape
   * changes non-additively. Today only v1 exists; older rows that predate the
   * state_version column backfill to 1 via the column default, and rows from
   * a newer client (higher version) fall through to the defensive v1 reader
   * so fields they share still load rather than silently reset.
   */
  const hydrateFilter = useCallback((saved: SavedFilter): FilterState => {
    const s = saved.state_json;
    // #2205 — absent in a filter saved before lane filters existed.
    const laneFilter = sanitizeLaneFilter(s["laneFilter"]);
    // v1 reader — tolerant of missing/wrong-typed fields so state saved before
    // a filter shape change still loads without throwing.
    // #2367 — absent in a filter saved before sub-column and track filters existed.
    const subColumnIds = sanitizeSubColumnIds(s["subColumnIds"]);
    const trackStates = sanitizeTrackStates(s["trackStates"]);
    // #2209 — absent in a filter saved before the Parent filter existed.
    const parentFilter = sanitizeParentFilter(s["parentFilter"]);
    // #2370 — absent in a filter saved before the Parent lane filter existed.
    const parentLaneFilter = sanitizeParentLaneFilter(s["parentLaneFilter"]);
    // #2550 — absent in a filter saved before the Planned filter existed.
    const plannedFilter = sanitizePlannedFilter(s["plannedFilter"]);
    const entryFilter = sanitizeEntryFilter(s["entryFilter"]);
    // #2742 — absent in a filter saved before the Custom range existed.
    const dueRange = sanitizeDueRange(s["dueRange"]);
    return {
      // #1309 — absent (and "and") in a filter saved before the switch existed.
      ...(s["cardJoin"] === "or" ? { cardJoin: "or" as const } : {}),
      // #3048 — absent (and "and") in a filter saved before the label any/all choice: labels match all.
      ...(s["labelJoin"] === "or" ? { labelJoin: "or" as const } : {}),
      search: typeof s["search"] === "string" ? s["search"] : EMPTY_FILTER.search,
      assigneeIds: Array.isArray(s["assigneeIds"])
        ? (s["assigneeIds"] as number[])
        : EMPTY_FILTER.assigneeIds,
      labelIds: Array.isArray(s["labelIds"])
        ? (s["labelIds"] as number[])
        : EMPTY_FILTER.labelIds,
      priorities: Array.isArray(s["priorities"])
        ? (s["priorities"] as FilterState["priorities"])
        : EMPTY_FILTER.priorities,
      dueDate:
        s["dueDate"] === "overdue" ||
        s["dueDate"] === "today" ||
        s["dueDate"] === "this_week" ||
        s["dueDate"] === "none"
          ? s["dueDate"]
          : EMPTY_FILTER.dueDate,
      // #371 — a v1 saved filter predates custom fields and has none of this;
      // the defensive reader below returns {} for it, same as any other
      // missing field. customFields keys drive visibleCustomFieldFilterIds
      // (not the reverse) so applying a saved filter that has an active
      // custom-field value always shows that field's control — a hidden
      // active filter with no visible control would be a confusing "why is
      // this card missing" state.
      customFields: loadCustomFields(s["customFields"]),
      visibleCustomFieldFilterIds: Object.keys(loadCustomFields(s["customFields"])).map(Number),
      // #1149 — absent in a filter saved before the toggle existed.
      blockedOnly: s["blockedOnly"] === true,
      ...(laneFilter ? { laneFilter } : {}),
      ...(subColumnIds ? { subColumnIds } : {}),
      ...(trackStates ? { trackStates } : {}),
      ...(parentFilter !== undefined ? { parentFilter } : {}),
      ...(parentLaneFilter !== undefined ? { parentLaneFilter } : {}),
      ...(plannedFilter !== undefined ? { plannedFilter } : {}),
      ...(entryFilter !== undefined ? { entryFilter } : {}),
      ...(dueRange ? { dueRange } : {}),
    };
  }, []);

  // Refetch the full filter list from the server. Used by the socket handler for
  // saved_filter.created — the broadcast no longer includes the full filter payload
  // (it was trimmed to {filter_id, user_id} to avoid broadcasting state_json to all
  // board members), so other sessions must refetch rather than inject directly.
  const refreshFilters = useCallback(() => {
    listSavedFilters(boardId)
      .then((filters) => setSavedFilters(filters))
      .catch(() => {/* best-effort refresh; ignore error */});
  }, [boardId]);

  const onSavedFilterEvicted = useCallback((filterId: number) => {
    setSavedFilters((prev) => prev.filter((f) => f.id !== filterId));
  }, []);

  return { savedFilters, loading, loaded, error, saveFilter, removeFilter, hydrateFilter, refreshFilters, onSavedFilterEvicted };
}

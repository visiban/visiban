import { useCallback, useEffect, useRef } from "react";
import type { FilterState } from "../components/Board/FilterBar";
import type { ToastApi } from "../contexts/useToast";
import type { LaneSort } from "../utils/laneSort";
import type { ShowChipFilter } from "../utils/showChips";

/** The one undo toast every filter removal or clear shares; a second change replaces it in place (#2696). */
export const FILTERS_UNDO_KEY = "filters-undo";

/** #2711: the parts of a board view that live in the URL beside the filters. */
export interface BoardViewParams {
  sort: LaneSort | null;
  showChips: readonly ShowChipFilter[];
}

export interface FilterUndoOptions {
  /** `false` when the caller's own live region (the Filter panel's) already announced the change. */
  announce?: boolean;
  /** #3103: writes the change in place of `setFilters`, for a change that also switches view. */
  apply?: (next: FilterState) => void;
  /** #2711: also changes the sort or the quick filters, in the same URL write as the filters. */
  view?: Partial<BoardViewParams>;
}

const NO_VIEW: BoardViewParams = { sort: null, showChips: [] };

interface Args {
  filters: FilterState;
  /** Writes the filters and, when given, the sort and quick filters in ONE URL update: two would overwrite each other. */
  setFilters: (next: FilterState, view?: BoardViewParams) => void;
  /** The sort and quick filters in the URL now (#2711). */
  view?: BoardViewParams;
  activeFilterId: number | null;
  setActiveFilterId: (id: number | null) => void;
  notify: ToastApi["notify"];
  dismiss: ToastApi["dismiss"];
}

/**
 * #2696 — undo for clearing or removing filters.
 *
 * `changeWithUndo` applies a filter change and raises "<message> · Undo". A run is the stretch of such
 * changes with nothing else in between: the snapshot is taken before the first one, so Undo after a second
 * removal restores the state from before the first. `endRun` (any other change: applying, saving or loading a
 * saved filter, typing) forgets the snapshot and dismisses the toast, because Undo would otherwise overwrite
 * that later edit. The snapshot holds the sort and the quick filters too (#2711), so a later change of either ends the
 * run, and Undo restores all of it in one write. Undo goes through the same `setFilters` as every edit, so the URL syncs with
 * `replace: true` and the browser Back button never changes filters.
 */
export function useFilterUndo({ filters, setFilters, view = NO_VIEW, activeFilterId, setActiveFilterId, notify, dismiss }: Args) {
  const run = useRef<{ filters: FilterState; view: BoardViewParams; touchesView: boolean; sortCleared: boolean; activeFilterId: number | null } | null>(null);
  // Latest values for callbacks that outlive a render (the toast's action).
  const latest = useRef({ filters, view, activeFilterId, setFilters, setActiveFilterId, notify, dismiss });
  useEffect(() => {
    latest.current = { filters, view, activeFilterId, setFilters, setActiveFilterId, notify, dismiss };
  });

  // The serialized filter value this hook last wrote. `filters` may be re-derived (from the URL) into a new
  // object, so compare by content, not identity.
  const lastWritten = useRef<string | null>(null);
  const viewKey = JSON.stringify([view.sort, view.showChips]);
  const lastWrittenView = useRef(viewKey);

  const endRun = useCallback(() => {
    if (!run.current) return;
    run.current = null;
    latest.current.dismiss(FILTERS_UNDO_KEY);
  }, []);

  const undo = useCallback(() => {
    const before = run.current;
    if (!before) return;
    run.current = null;
    lastWritten.current = JSON.stringify(before.filters);
    if (before.touchesView) latest.current.setFilters(before.filters, before.view);
    else latest.current.setFilters(before.filters);
    latest.current.setActiveFilterId(before.activeFilterId);
    // The owner replaces the undo toast with the outcome (same key), so one toast shows at a time.
    latest.current.notify({ key: FILTERS_UNDO_KEY, variant: "success", title: before.sortCleared ? "View restored" : "Filters restored", durationMs: 4000 });
  }, []);

  const changeWithUndo = useCallback((next: FilterState, message: string, opts: FilterUndoOptions = {}) => {
    const cur = latest.current;
    if (!run.current) run.current = { filters: cur.filters, view: cur.view, touchesView: false, sortCleared: false, activeFilterId: cur.activeFilterId };
    lastWritten.current = JSON.stringify(next);
    if (opts.view) {
      const nextView = { ...cur.view, ...opts.view };
      run.current.touchesView = true;
      if (cur.view.sort && !nextView.sort) run.current.sortCleared = true;
      lastWrittenView.current = JSON.stringify([nextView.sort, nextView.showChips]);
      cur.setFilters(next, nextView);
    } else {
      lastWrittenView.current = JSON.stringify([cur.view.sort, cur.view.showChips]);
      (opts.apply ?? cur.setFilters)(next);
    }
    cur.notify({
      key: FILTERS_UNDO_KEY,
      variant: "info",
      title: message,
      action: { label: "Undo", onAction: undo },
      announce: opts.announce,
    });
  }, [undo]);

  // Any filter write this hook did not make (a saved-filter load, the All pill, the my-cards shortcut, Clear
  // lane filters, show child cards, ...) ends the run, so Undo can never overwrite it. Central on purpose:
  // call sites cannot forget it.
  useEffect(() => {
    if (!run.current) return;
    if (JSON.stringify(filters) !== lastWritten.current) endRun();
  }, [filters, endRun]);
  // #2711: the same for a sort or a quick filter changed elsewhere. Its own effect, run only when the view
  // changes: the URL can commit a render after the filter state, so the old view is not yet a foreign edit.
  useEffect(() => {
    if (run.current && viewKey !== lastWrittenView.current) endRun();
  }, [viewKey, endRun]);

  return { changeWithUndo, endRun };
}

import { useState, useCallback, useEffect, useRef } from "react";

export interface ViewPrefs {
  hiddenColumnIds: number[];
  hiddenSwimlaneIds: number[];
  // Columns the user has explicitly collapsed. All others are expanded (open by default).
  collapsedColumnIds: number[];
  // Swimlanes the user has explicitly collapsed. Seeded from swimlane.is_collapsed on first load.
  collapsedSwimlaneIds: number[];
  // Legacy: the width of the retired swimlane-label column. Nothing reads or sets
  // it since the full-width lane band (#2300/#2303); it is still parsed so an old
  // stored value stays valid and round-trips unchanged.
  swimlaneColumnWidth: number | null;
  columnWidths: Record<number, number>;
  swimlaneHeights: Record<number, number>;
  /** View menu "Show sub-columns" (#2278). Absent = on; only `false` is stored meaningfully. */
  showSubColumns?: boolean;
}

const DEFAULT_PREFS: ViewPrefs = {
  hiddenColumnIds: [],
  hiddenSwimlaneIds: [],
  collapsedColumnIds: [],
  collapsedSwimlaneIds: [],
  swimlaneColumnWidth: null,
  columnWidths: {},
  swimlaneHeights: {},
};

function storageKey(boardId: number): string {
  return `board:${boardId}:view-prefs`;
}

function load(boardId: number): ViewPrefs {
  try {
    const raw = localStorage.getItem(storageKey(boardId));
    if (!raw) return DEFAULT_PREFS;
    // hideLabels / hideDueDate / hideAssignee / hidePriority / hideLastMoved
    // were per-user per-board prefs in 1.0; #961 replaces them with the
    // per-board admin-controlled ``card_density`` setting on the Board model.
    // Old keys in localStorage are silently ignored (decay).
    const parsed = JSON.parse(raw) as Partial<ViewPrefs> & { expandedColumnIds?: number[] };
    return {
      hiddenColumnIds: Array.isArray(parsed.hiddenColumnIds) ? parsed.hiddenColumnIds : [],
      hiddenSwimlaneIds: Array.isArray(parsed.hiddenSwimlaneIds) ? parsed.hiddenSwimlaneIds : [],
      collapsedColumnIds: Array.isArray(parsed.collapsedColumnIds) ? parsed.collapsedColumnIds : [],
      collapsedSwimlaneIds: Array.isArray(parsed.collapsedSwimlaneIds) ? parsed.collapsedSwimlaneIds : [],
      // 220 was the old default and was persisted for every user who never dragged the
      // separator, so it is treated as "never resized" rather than a deliberate choice.
      swimlaneColumnWidth: typeof parsed.swimlaneColumnWidth === "number" && parsed.swimlaneColumnWidth !== 220 ? parsed.swimlaneColumnWidth : null,
      columnWidths: (typeof parsed.columnWidths === "object" && parsed.columnWidths !== null && !Array.isArray(parsed.columnWidths)) ? parsed.columnWidths as Record<number, number> : {},
      ...(parsed.showSubColumns === false ? { showSubColumns: false } : {}),
      swimlaneHeights: (typeof parsed.swimlaneHeights === "object" && parsed.swimlaneHeights !== null && !Array.isArray(parsed.swimlaneHeights)) ? parsed.swimlaneHeights as Record<number, number> : {},
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function save(boardId: number, prefs: ViewPrefs): void {
  try {
    localStorage.setItem(storageKey(boardId), JSON.stringify(prefs));
  } catch {
    // localStorage unavailable (e.g. private browsing quota exceeded) — fail silently
  }
}

/**
 * @param validColumnIds  – current column IDs on the board; any stored pref
 *   referencing an ID not in this set is silently dropped (stale localStorage
 *   from a previous database or deleted column).
 * @param validSwimlaneIds – same, for swimlane IDs.
 */
export function useViewPrefs(
  boardId: number,
  validColumnIds?: Set<number>,
  validSwimlaneIds?: Set<number>,
) {
  const [prefs, setPrefsState] = useState<ViewPrefs>(() => {
    const raw = load(boardId);
    if (!validColumnIds && !validSwimlaneIds) return raw;
    // Strip IDs that no longer exist in the board (e.g. stale localStorage
    // from a previous database or deleted columns/swimlanes).
    const pruned = { ...raw };
    if (validColumnIds) {
      pruned.hiddenColumnIds = raw.hiddenColumnIds.filter((id) => validColumnIds.has(id));
      pruned.collapsedColumnIds = raw.collapsedColumnIds.filter((id) => validColumnIds.has(id));
      pruned.columnWidths = Object.fromEntries(
        Object.entries(raw.columnWidths).filter(([id]) => validColumnIds.has(Number(id))),
      );
    }
    if (validSwimlaneIds) {
      pruned.hiddenSwimlaneIds = raw.hiddenSwimlaneIds.filter((id) => validSwimlaneIds.has(id));
      pruned.collapsedSwimlaneIds = raw.collapsedSwimlaneIds.filter((id) => validSwimlaneIds.has(id));
      pruned.swimlaneHeights = Object.fromEntries(
        Object.entries(raw.swimlaneHeights).filter(([id]) => validSwimlaneIds.has(Number(id))),
      );
    }
    // Persist the pruned version so stale IDs don't accumulate.
    if (JSON.stringify(pruned) !== JSON.stringify(raw)) save(boardId, pruned);
    return pruned;
  });

  // A resize drag sets the width or height on every frame (#3378). Its
  // localStorage write is deferred and coalesced to the last value, instead of
  // a synchronous JSON write per frame; any other write saves the latest
  // state at once, so a toggle never leaves an older drag value behind.
  const pendingSave = useRef<{ boardId: number; prefs: ViewPrefs; timer: ReturnType<typeof setTimeout> } | null>(null);
  const flushSave = useCallback(() => {
    const p = pendingSave.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingSave.current = null;
    save(p.boardId, p.prefs);
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", flushSave);
    return () => {
      window.removeEventListener("pagehide", flushSave);
      flushSave();
    };
  }, [flushSave]);

  const writePrefs = useCallback(
    (updater: ViewPrefs | ((prev: ViewPrefs) => ViewPrefs), deferSave: boolean) => {
      setPrefsState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (deferSave) {
          if (pendingSave.current) clearTimeout(pendingSave.current.timer);
          pendingSave.current = { boardId, prefs: next, timer: setTimeout(flushSave, 250) };
        } else {
          if (pendingSave.current) { clearTimeout(pendingSave.current.timer); pendingSave.current = null; }
          save(boardId, next);
        }
        return next;
      });
    },
    [boardId, flushSave],
  );
  const setPrefs = useCallback(
    (updater: ViewPrefs | ((prev: ViewPrefs) => ViewPrefs)) => writePrefs(updater, false),
    [writePrefs],
  );

  const toggleHiddenColumn = useCallback(
    (columnId: number) => {
      setPrefs((prev) => {
        const hidden = prev.hiddenColumnIds.includes(columnId)
          ? prev.hiddenColumnIds.filter((id) => id !== columnId)
          : [...prev.hiddenColumnIds, columnId];
        return { ...prev, hiddenColumnIds: hidden };
      });
    },
    [setPrefs],
  );

  const toggleCollapsedColumn = useCallback(
    (columnId: number) => {
      setPrefs((prev) => {
        const collapsed = prev.collapsedColumnIds.includes(columnId)
          ? prev.collapsedColumnIds.filter((id) => id !== columnId)
          : [...prev.collapsedColumnIds, columnId];
        return { ...prev, collapsedColumnIds: collapsed };
      });
    },
    [setPrefs],
  );

  const setColumnWidth = useCallback(
    (columnId: number, width: number) =>
      writePrefs((prev) => ({
        ...prev,
        columnWidths: { ...prev.columnWidths, [columnId]: Math.max(160, Math.min(600, width)) },
      }), true),
    [writePrefs],
  );

  const setSwimlaneHeight = useCallback(
    (swimlaneId: number, height: number) =>
      writePrefs((prev) => ({
        ...prev,
        swimlaneHeights: { ...prev.swimlaneHeights, [swimlaneId]: Math.max(48, Math.min(800, height)) },
      }), true),
    [writePrefs],
  );

  // Expand all: clear the collapsed list so every column reverts to its default (open) state.
  const expandAllColumns = useCallback(
    () => setPrefs((prev) => ({ ...prev, collapsedColumnIds: [] })),
    [setPrefs],
  );

  // Collapse all: mark every current column as explicitly collapsed.
  const collapseAllColumns = useCallback(
    (columnIds: number[]) => setPrefs((prev) => ({ ...prev, collapsedColumnIds: columnIds })),
    [setPrefs],
  );

  const toggleHiddenSwimlane = useCallback(
    (swimlaneId: number) => {
      setPrefs((prev) => {
        const hidden = prev.hiddenSwimlaneIds.includes(swimlaneId)
          ? prev.hiddenSwimlaneIds.filter((id) => id !== swimlaneId)
          : [...prev.hiddenSwimlaneIds, swimlaneId];
        return { ...prev, hiddenSwimlaneIds: hidden };
      });
    },
    [setPrefs],
  );

  const toggleCollapsedSwimlane = useCallback(
    (swimlaneId: number) => {
      setPrefs((prev) => {
        const collapsed = prev.collapsedSwimlaneIds.includes(swimlaneId)
          ? prev.collapsedSwimlaneIds.filter((id) => id !== swimlaneId)
          : [...prev.collapsedSwimlaneIds, swimlaneId];
        return { ...prev, collapsedSwimlaneIds: collapsed };
      });
    },
    [setPrefs],
  );

  // Collapse all swimlanes: mark every swimlane in the provided list as explicitly collapsed.
  const collapseAllSwimlanes = useCallback(
    (swimlaneIds: number[]) => setPrefs((prev) => ({ ...prev, collapsedSwimlaneIds: swimlaneIds })),
    [setPrefs],
  );

  // Expand all swimlanes: clear the collapsed list so every swimlane reverts to its default (open) state.
  const expandAllSwimlanes = useCallback(
    () => setPrefs((prev) => ({ ...prev, collapsedSwimlaneIds: [] })),
    [setPrefs],
  );

  const setShowSubColumns = useCallback(
    (show: boolean) => setPrefs((prev) => {
      const next = { ...prev };
      if (show) delete next.showSubColumns; else next.showSubColumns = false;
      return next;
    }),
    [setPrefs],
  );

  return { prefs, setShowSubColumns, toggleHiddenColumn, toggleCollapsedColumn, expandAllColumns, collapseAllColumns, toggleHiddenSwimlane, toggleCollapsedSwimlane, collapseAllSwimlanes, expandAllSwimlanes, setColumnWidth, setSwimlaneHeight };
}

import { useEffect, useMemo, useState } from "react";
import { getChildrenView } from "../api/cards";
import type { ChildrenViewLane } from "../types";
import { shownInProgress } from "../utils/childrenMode";

const NO_LANES: ChildrenViewLane[] = [];

/**
 * Each lane's Children-mode rollup, read from the server's per-viewer `children-view?counts_only=true` (no page of
 * rows; Rule 19: never re-derived on the client). The lane counts below and the View trigger's child-board hint
 * (#3125) both read it. Disabled, or on a failed read, it returns the same empty array, so callers show their action
 * without a count and a disabled hook never re-renders its board.
 */
export function useChildrenLaneRollups(boardId: number, enabled: boolean, laneId: number | null = null, refreshKey = 0): ChildrenViewLane[] {
  const [lanes, setLanes] = useState<ChildrenViewLane[]>(NO_LANES);
  useEffect(() => {
    if (!enabled) { setLanes(NO_LANES); return; }
    const ctrl = new AbortController();
    // Started inside a promise so any failure, even a synchronous one, lands in the catch: a count is never worth a crash.
    Promise.resolve().then(() => getChildrenView(boardId, { lane: laneId, countsOnly: true }, ctrl.signal))
      .then((d) => setLanes(d.lanes))
      .catch(() => { if (!ctrl.signal.aborted) setLanes(NO_LANES); });
    return () => ctrl.abort();
  }, [boardId, enabled, laneId, refreshKey]);
  return lanes;
}

/**
 * Each lane's in-progress child count (not done, not planned) for the ways into Children mode (#2370): the
 * "Children 12 in progress" lane action and the Children tab's "All children in {lane}" link.
 */
export function useChildrenLaneCounts(boardId: number, enabled: boolean, laneId: number | null = null, refreshKey = 0): Map<number, number> {
  return useChildrenLaneCountsFrom(useChildrenLaneRollups(boardId, enabled, laneId, refreshKey));
}

/** The lane-id → in-progress map of a rollup array; the same empty array gives one stable Map. */
export function useChildrenLaneCountsFrom(lanes: ChildrenViewLane[]): Map<number, number> {
  return useMemo(() => new Map(lanes.map((l) => [l.id, shownInProgress(l)])), [lanes]);
}

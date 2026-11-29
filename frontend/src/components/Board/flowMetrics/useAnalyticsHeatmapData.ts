import { useEffect, useState } from "react";
import { getBoardAnalytics } from "../../../api/boards";
import { OVERVIEW_LIST_LIMIT } from "../../../api/analyticsLimits";
import { cancelableWait, withAnalyticsBusyRetry } from "../../../api/analyticsErrors";
import type { FlowFilters } from "../../../api/flowMetrics";
import type { AnalyticsData } from "./heatmap";
import type { Result } from "./useAnalyticsOverviewData";

interface Options {
  /** Something on screen reads the heatmap now: the "How work flows" Table view is open. */
  wanted: boolean;
  /**
   * The Overview's own request is running. The heatmap waits for it, so a one-slot server
   * never queues one behind the other (#2428).
   */
  paused: boolean;
  /** The page's Retry count: a new attempt fetches again. */
  attempt: number;
}

/**
 * The dwell heatmap's `analytics` request, on demand (#2778). Only the Table view reads it, so
 * it is not fetched on every Analytics load and breakdown change: it is fetched when the Table
 * view opens, once per period, swimlane, label and attempt, and kept for when the view opens
 * again. A breakdown or zone change does not touch it, because the request takes neither.
 *
 * A superseded request is aborted (#2776). The previous answer stays on screen while a new one
 * loads; `result` is undefined only before the first answer.
 */
export function useAnalyticsHeatmapData(boardId: number, filters: FlowFilters, { wanted, paused, attempt }: Options) {
  const { days, swimlaneId, labelId } = filters;
  const key = `${boardId}|${days}|${swimlaneId}|${labelId}|${attempt}`;
  const [settled, setSettled] = useState<{ key: string; result: Result<AnalyticsData | null>; filters: FlowFilters } | null>(null);
  const [loading, setLoading] = useState(false);
  // A failed answer is fetched again when the view reopens; a good one is kept.
  const have = settled?.key === key && settled.result.error === undefined;

  useEffect(() => {
    if (!wanted || paused || have) return;
    let current = true;
    const controller = new AbortController();
    setLoading(true);
    // The heatmap reads only the stalled-card count (stalled_cards_total), so cap the list (#2429), and
    // it shows at most this many swimlane rows (#2548); Export CSV fetches every row.
    void withAnalyticsBusyRetry(
      () => getBoardAnalytics(boardId, days, undefined, { swimlaneId, labelId }, OVERVIEW_LIST_LIMIT, { signal: controller.signal }),
      cancelableWait,
      controller.signal,
    ).then(
      (data): Result<AnalyticsData | null> => ({ data: data as AnalyticsData | null }),
      (error: unknown): Result<AnalyticsData | null> => ({ error }),
    ).then((result) => {
      if (!current) return;
      setSettled({ key, result, filters: { days, swimlaneId, labelId } });
      setLoading(false);
    });
    return () => { current = false; controller.abort(); setLoading(false); };
  }, [boardId, days, swimlaneId, labelId, key, wanted, paused, have]);

  return { result: settled?.result, fetchedFilters: settled?.filters ?? null, loading };
}

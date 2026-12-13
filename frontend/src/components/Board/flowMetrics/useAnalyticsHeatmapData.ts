import { useEffect, useMemo, useRef, useState } from "react";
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
  /** #2051 — the board's zone. The server cuts the period in it, so a change fetches again. */
  timeZone?: string | null;
}

/**
 * The dwell heatmap's `analytics` request, on demand (#2778). Only the Table view reads it, so
 * it is not fetched on every Analytics load and breakdown change: it is fetched when the Table
 * view opens, once per period, swimlane, label, parent (#2754), board zone and attempt, and kept for when the view
 * opens again. A breakdown change does not touch it, because the request takes none. The zone is
 * not a request parameter either, but the server cuts the period in the board's zone (#2051).
 *
 * A superseded request is aborted (#2776): a new key, the view closing or leaving the page.
 * `paused` only holds back the start of a request; one already running for the same key is left
 * to finish, because aborting it would only send the identical request again.
 *
 * The previous answer stays on screen while a new one loads, and after a refetch that fails
 * (#2786): `result` then has both `data` and `error`, and `fetchedFilters` stays the rows'.
 * `result` is undefined before the first answer, and while a failure with no rows to keep, from
 * an earlier key or attempt, waits to be fetched again.
 */
export function useAnalyticsHeatmapData(boardId: number, filters: FlowFilters, { wanted, paused, attempt, timeZone }: Options) {
  const { days, swimlaneId, labelId } = filters;
  const parentId = filters.parentId ?? null;
  // #3020: part of the key, so toggling "Exclude external blocks" refetches.
  const excludeExternalBlocks = filters.excludeExternalBlocks === true;
  // #3105: an explicit window, or none; part of the key like the rest.
  const fromDate = filters.fromDate && filters.toDate ? filters.fromDate : undefined;
  const toDate = fromDate ? filters.toDate : undefined;
  const key = `${boardId}|${days}|${fromDate ?? ""}~${toDate ?? ""}|${swimlaneId}|${labelId}|${parentId ?? ""}|${excludeExternalBlocks}|${timeZone}|${attempt}`;
  const [settled, setSettled] = useState<{ boardId: number; key: string; result: Result<AnalyticsData | null>; filters: FlowFilters; timeZone: Options["timeZone"] } | null>(null);
  const [loading, setLoading] = useState(false);
  // A failed answer is fetched again when the view reopens; a good one is kept.
  const have = settled?.key === key && settled.result.error === undefined;

  const running = useRef<{ key: string; controller: AbortController } | null>(null);

  useEffect(() => {
    const previous = running.current;
    if (previous && (previous.key !== key || !wanted)) {
      previous.controller.abort();
      running.current = null;
      setLoading(false);
    }
    if (!wanted || paused || have || running.current) return;
    const controller = new AbortController();
    running.current = { key, controller };
    setLoading(true);
    // The heatmap reads only the stalled-card count (stalled_cards_total), so cap the list (#2429), and
    // it shows at most this many swimlane rows (#2548); Export CSV fetches every row.
    void withAnalyticsBusyRetry(
      () => getBoardAnalytics(boardId, days, undefined, { swimlaneId, labelId, parentId, excludeExternalBlocks, fromDate, toDate }, OVERVIEW_LIST_LIMIT, { signal: controller.signal }),
      cancelableWait,
      controller.signal,
    ).then(
      (data): Result<AnalyticsData | null> => ({ data: data as AnalyticsData | null }),
      (error: unknown): Result<AnalyticsData | null> => ({ error }),
    ).then((result) => {
      if (controller.signal.aborted) return;
      running.current = null;
      const answer = { boardId, key, result, filters: { days, swimlaneId, labelId, ...(parentId !== null && { parentId }), ...(excludeExternalBlocks && { excludeExternalBlocks }), ...(fromDate && toDate && { fromDate, toDate }) }, timeZone };
      setSettled((previous) => (result.error !== undefined && previous?.boardId === boardId && previous.result.data
        ? { ...answer, result: { data: previous.result.data, error: result.error }, filters: previous.filters, timeZone: previous.timeZone }
        : answer));
      setLoading(false);
    });
  }, [boardId, days, swimlaneId, labelId, parentId, excludeExternalBlocks, fromDate, toDate, timeZone, key, wanted, paused, have]);

  // Separate from the effect above, whose re-runs (a `paused` change) must not abort.
  useEffect(() => () => {
    running.current?.controller.abort();
    running.current = null;
  }, []);

  // A failure is shown only for the key it answered, and not while that key is being fetched again.
  const staleFailure = settled?.result.error !== undefined && (settled.key !== key || (wanted && (loading || paused)));

  // One object while the rows are the same: the section reading it is memoized.
  const kept = settled?.result.data;
  const keptRows = useMemo<Result<AnalyticsData | null> | undefined>(() => (kept ? { data: kept } : undefined), [kept]);

  return { result: staleFailure ? keptRows : settled?.result, fetchedFilters: settled?.filters ?? null, fetchedTimeZone: settled?.timeZone, loading };
}

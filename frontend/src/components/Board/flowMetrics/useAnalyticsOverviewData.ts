import { useEffect, useMemo, useRef, useState } from "react";
import { OVERVIEW_LIST_LIMIT } from "../../../api/analyticsLimits";
import { getFlowOverview } from "../../../api/flowMetrics";
import { cancelableWait, worstAnalyticsErrorKind, withAnalyticsBusyRetry } from "../../../api/analyticsErrors";
import type { FlowFilters, FlowGroupingParams } from "../../../api/flowMetrics";
import type {
  FlowAttention, FlowBlocked, FlowCumulativeFlow, FlowCycleTime, FlowDwell, FlowOverview, FlowThroughput, FlowWipAge,
} from "../../../types";

/** One endpoint's answer: a failure of one does not blank the others. */
export interface Result<T> {
  data?: T;
  error?: unknown;
}

export interface OverviewResults {
  cycle: Result<FlowCycleTime>;
  throughput: Result<FlowThroughput>;
  cumulative: Result<FlowCumulativeFlow>;
  wipAge: Result<FlowWipAge>;
  dwell: Result<FlowDwell>;
  blocked: Result<FlowBlocked>;
  attention: Result<FlowAttention>;
}

/**
 * How long a filter change waits before it is sent (#2776): stepping Period 90 → 180 → 365
 * sends one request, for the value it settles on, not one per step. A first load and a
 * Retry go at once.
 */
export const FILTER_DEBOUNCE_MS = 250;

/** Added to a stale failure line when the filter bar no longer matches the numbers kept on screen (#2786). */
export const UNAPPLIED_NOTE = " They do not reflect your latest filter change.";

/**
 * The seven flow charts of the Overview, in one `metrics/overview` request per filter change
 * (#2261), which loads the board's history once rather than once per chart (#2426). The charts
 * therefore load or fail together. The heatmap's `analytics` is not fetched here: only the
 * "How work flows" Table view and Export use it, so it loads on demand (#2778,
 * `useAnalyticsHeatmapData`).
 *
 * A superseded request is aborted, not just ignored (#2776): its connection is released and
 * its late answer never lands. The answers replace the previous ones only once they arrive,
 * and the previous answers stay on screen meanwhile: a chart that lost its data would unmount
 * and remount, and a keyboard user would lose their place. A failed refetch keeps them too
 * (`stale`, #2786). `results` is null only before the first answer, which is the only time
 * panels show skeletons.
 */
export function useAnalyticsOverviewData(boardId: number, filters: FlowFilters, attempt: number, grouping?: FlowGroupingParams, timeZone?: string | null) {
  // The filters travel with the answers they fetched, swapped in together, so period-labelled copy
  // never names a period the numbers on screen were not computed for.
  const [settled, setSettled] = useState<{ results: OverviewResults; filters: FlowFilters; grouping?: FlowGroupingParams; fetchedAt: number; request: { boardId: number } } | null>(null);
  // One object per set of inputs. `loading` is derived from it, so it is true in the very render
  // that changes an input: a flag set by the effect lags one render, and in that gap the heatmap,
  // which waits on it, would send its request alongside this one (#2428, #2778).
  // timeZone is a refetch key only: a board.updated frame that changes the zone re-buckets every series (#2051).
  const request = useMemo(() => ({ boardId, filters, attempt, grouping, timeZone }), [boardId, filters, attempt, grouping, timeZone]);
  const loading = settled?.request !== request;
  // The attempt the last request was sent for: null before the first. A first load and a Retry
  // (a new attempt) go at once; any other change of key waits out FILTER_DEBOUNCE_MS.
  const sentAttempt = useRef<number | null>(null);

  useEffect(() => {
    // A newer filter or retry supersedes this request: drop its late answer.
    let current = true;
    // Aborts the request itself and a pending busy retry when this one is superseded or the page unmounts (#2428, #2776).
    const controller = new AbortController();
    const { boardId, filters, attempt, grouping } = request;
    const send = () => {
      sentAttempt.current = attempt;
      // A busy server is retried once after its Retry-After (#2428); anything else fails as before.
      // An aborted request rejects too, but `current` is already false, so it sets nothing and shows no error.
      void withAnalyticsBusyRetry(
        () => getFlowOverview(boardId, filters, grouping, OVERVIEW_LIST_LIMIT, { signal: controller.signal }),
        cancelableWait,
        controller.signal,
      ).then(
        (value): PromiseSettledResult<FlowOverview> => ({ status: "fulfilled", value }),
        (reason: unknown): PromiseSettledResult<FlowOverview> => ({ status: "rejected", reason }),
      ).then((overview) => {
        if (!current) return;
        const receivedAt = Date.now();
        setSettled((previous) => {
          // A failed refetch keeps the last answers of this board (#2786): a busy refusal or a
          // network blip must not blank seven panels. Their filters and fetch time stay with
          // them, so period-labelled copy and the axes still describe the numbers on screen.
          const last = overview.status === "rejected" && previous?.request.boardId === boardId
            && previous.results.cycle.data !== undefined ? previous : null;
          // One failed request fails every chart it carried: with nothing to keep, each in its own frame.
          const section = <K extends keyof FlowOverview>(key: K, name: keyof OverviewResults): Result<FlowOverview[K]> =>
            overview.status === "fulfilled"
              ? { data: overview.value[key] }
              : { data: last?.results[name].data as FlowOverview[K] | undefined, error: overview.reason };
          return {
            request,
            filters: last?.filters ?? filters,
            grouping: last ? last.grouping : grouping,
            fetchedAt: last?.fetchedAt ?? receivedAt,
            results: {
              cycle: section("cycle_time", "cycle"),
              throughput: section("throughput", "throughput"),
              cumulative: section("cumulative_flow", "cumulative"),
              wipAge: section("wip_age", "wipAge"),
              dwell: section("dwell", "dwell"),
              blocked: section("blocked", "blocked"),
              attention: section("attention", "attention"),
            },
          };
        });
      });
    };
    const immediate = sentAttempt.current === null || sentAttempt.current !== attempt;
    const timer = immediate ? undefined : setTimeout(send, FILTER_DEBOUNCE_MS);
    if (immediate) send();
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [request]);

  const results = settled?.results ?? null;
  const fetchedFilters = settled?.filters ?? null;
  // Every chart's failure, for a page that adds its own (the heatmap's, #2778) to the one failure line.
  const errors = results === null ? [] : Object.values(results).map((result) => result.error).filter((error) => error !== undefined);
  const failed = errors.length > 0;
  // A failure with the last load's numbers still on screen: the failure line says so.
  const stale = failed && results?.cycle.data !== undefined;
  // When the numbers on screen arrived: a chart's date axis ends here, not at render time (#2786).
  const fetchedAt = settled?.fetchedAt ?? null;
  // Why it failed, for the page's one failure line: busy, too much history, or anything else.
  const failedKind = worstAnalyticsErrorKind(errors);
  // The breakdown the numbers on screen were fetched for, like their filters.
  const fetchedGrouping = settled?.grouping;
  return { results, fetchedFilters, fetchedGrouping, fetchedAt, stale, loading, failed, failedKind, errors };
}

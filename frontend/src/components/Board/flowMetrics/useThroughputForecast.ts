import { useCallback, useEffect, useRef, useState } from "react";
import { getFlowForecast } from "../../../api/flowMetrics";
import type { FlowFilters, ForecastTarget } from "../../../api/flowMetrics";
import { analyticsErrorKind, cancelableWait, isParentRejection, withAnalyticsBusyRetry } from "../../../api/analyticsErrors";
import type { AnalyticsErrorKind } from "../../../api/analyticsErrors";
import type { FlowForecast } from "../../../types";
import { periodKey } from "./analyticsUrlState";

export type ForecastState =
  /** `cleared` says why an answer (or a request for one) is gone; null when there was none. */
  | { phase: "idle"; cleared: "question" | "page" | null }
  /** Submitted: waiting for the page's own requests, or for the server. */
  | { phase: "working"; target: ForecastTarget; busy: boolean }
  | { phase: "answer"; data: FlowForecast }
  /** `rejected`: the server refused the number or date itself. */
  | { phase: "failed"; kind: AnalyticsErrorKind | "rejected" };

const IDLE: ForecastState = { phase: "idle", cleared: null };

const clearedFrom = (state: ForecastState, why: "question" | "page"): ForecastState =>
  state.phase === "working" || state.phase === "answer" ? { phase: "idle", cleared: why } : state.phase === "failed" ? IDLE : state;

const isBadRequest = (error: unknown) => (error as { response?: { status?: number } } | null)?.response?.status === 400;

interface Options {
  boardId: number;
  filters: FlowFilters;
  timeZone: string;
  /** The title row's Refresh count: the numbers beside the answer are new, so the answer goes. */
  refreshToken: number;
  /** One of the page's own requests is running; a submit waits for it, as a one-slot server would (#2428). */
  paused: boolean;
  onParentRejected?: (parentId: number) => void;
}

/**
 * The throughput forecast's request (#1100). Nothing is sent until `submit`. Whatever the answer was
 * computed from (the question, a filter, the zone, a Refresh) aborts the request and clears the answer
 * when it changes, so an answer never sits under inputs it was not computed for.
 * "Exclude external blocks" is in neither the key nor the request: it does not change what finished.
 */
export function useThroughputForecast({ boardId, filters, timeZone, refreshToken, paused, onParentRejected }: Options) {
  const key = `${boardId}|${refreshToken}|${periodKey(filters)}|${filters.swimlaneId}|${filters.labelId}|${filters.parentId ?? ""}|${timeZone}`;
  const [state, setState] = useState<ForecastState>(IDLE);
  // Cleared during render, not in an effect, so the old answer is never drawn under the new filters.
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setState(clearedFrom(state, "page"));
  }
  const running = useRef<AbortController | null>(null);
  const abort = useCallback(() => {
    running.current?.abort();
    running.current = null;
  }, []);
  useEffect(() => abort, [key, abort]);

  const target = state.phase === "working" ? state.target : null;
  useEffect(() => {
    if (target === null || paused || running.current) return;
    const controller = new AbortController();
    running.current = controller;
    const settle = (next: ForecastState) => {
      if (controller.signal.aborted) return;
      running.current = null;
      setState(next);
    };
    withAnalyticsBusyRetry(
      () => getFlowForecast(boardId, filters, target, { signal: controller.signal }),
      async (ms, signal) => {
        if (!controller.signal.aborted) setState({ phase: "working", target, busy: true });
        await cancelableWait(ms, signal);
        setState({ phase: "working", target, busy: false });
      },
      controller.signal,
    ).then(
      (data) => settle({ phase: "answer", data }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (isParentRejection(error) && filters.parentId != null) {
          // The page shows its own "isn't on this board" state (#2754).
          settle(IDLE);
          onParentRejected?.(filters.parentId);
          return;
        }
        settle({ phase: "failed", kind: isBadRequest(error) ? "rejected" : analyticsErrorKind(error) });
      },
    );
  }, [target, paused, boardId, filters, onParentRejected]);

  const submit = useCallback((next: ForecastTarget) => {
    abort();
    setState({ phase: "working", target: next, busy: false });
  }, [abort]);
  /** The question or its input changed. */
  const clearForQuestion = useCallback(() => {
    abort();
    setState((current) => clearedFrom(current, "question"));
  }, [abort]);

  return { state, submit, clearForQuestion };
}

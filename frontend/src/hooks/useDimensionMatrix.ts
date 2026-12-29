import { useCallback, useEffect, useRef, useState } from "react";
import { analyticsErrorKind, cancelableWait, withAnalyticsBusyRetry, type AnalyticsErrorKind } from "../api/analyticsErrors";
import { getDimensionMatrix } from "../api/boards";
import type { DimensionMatrix, DimensionMatrixRow } from "../types";
import { matrixQueryParams, type MatrixQuery } from "../utils/dimensionMatrix";

/** The most rows one live re-read asks for (the endpoint's page-size cap). */
const READ_WINDOW = 200;

/** The most a retry waits on top of Retry-After. */
export const RETRY_JITTER_MS = 5_000;

/** Every viewer of a board is told the same Retry-After, so a random delay on top spreads their retries. */
const waitWithJitter = (ms: number, signal?: AbortSignal) => cancelableWait(ms + Math.random() * RETRY_JITTER_MS, signal);

/** The read takes an analytics slot (#3607): a busy server is asked once more after Retry-After. */
const readMatrix = (boardId: number, params: () => URLSearchParams, signal: AbortSignal, onWait?: () => void) =>
  withAnalyticsBusyRetry(
    () => getDimensionMatrix(boardId, params(), signal),
    (ms, s) => {
      onWait?.();
      return waitWithJitter(ms, s);
    },
    signal,
  );

export type MatrixStatus = "loading" | "ready" | "error";

export interface DimensionMatrixState {
  status: MatrixStatus;
  /** Every loaded row, page after page, in the server's order. */
  rows: DimensionMatrixRow[];
  /** The latest page's envelope: dims, counts (whole filtered set), groups, total, next cursor. */
  data: Omit<DimensionMatrix, "rows"> | null;
  /** "Show 50 more": a failed page keeps the loaded rows and offers Retry in its place (#1924 "States"). */
  moreStatus: "idle" | "loading" | "error";
  loadMore: () => void;
  retry: () => void;
  /** Why the first read, and why a further page, failed: decides the copy and whether a retry is offered. */
  errorKind: AnalyticsErrorKind;
  moreErrorKind: AnalyticsErrorKind;
  /** The last live re-read failed, so the rows on screen may be out of date. The next successful read clears it. */
  stale: boolean;
  /** The first read, or a further page, is waiting out a busy server before asking again. */
  waiting: boolean;
  moreWaiting: boolean;
  /** `retry()` is in flight: its button stays on screen, busy, until the read lands. */
  retrying: boolean;
  /** Re-read the loaded rows in place (the "may be out of date" line); `refreshing` until it lands. */
  refresh: () => void;
  refreshing: boolean;
}

/**
 * One matrix read per query (#1924): a changed sort, group, segment or filter re-reads page one, aborting the
 * read in flight so a slow old answer never overwrites a newer one. `refreshKey` re-reads in place (live updates).
 * `enabled: false` (a board with no dimensions) reads nothing. `schemaKey` names the board's dimensions: a
 * dimension turned off or on sends no card event, so a change re-reads in place like `refreshKey` (#2830).
 */
export function useDimensionMatrix(boardId: number, query: MatrixQuery, refreshKey = 0, enabled = true, schemaKey = ""): DimensionMatrixState {
  const key = matrixQueryParams(query).toString();
  const [status, setStatus] = useState<MatrixStatus>("loading");
  const [rows, setRows] = useState<DimensionMatrixRow[]>([]);
  const [data, setData] = useState<Omit<DimensionMatrix, "rows"> | null>(null);
  const [moreStatus, setMoreStatus] = useState<"idle" | "loading" | "error">("idle");
  const [attempt, setAttempt] = useState(0);
  const [errorKind, setErrorKind] = useState<AnalyticsErrorKind>("other");
  const [moreErrorKind, setMoreErrorKind] = useState<AnalyticsErrorKind>("other");
  const [stale, setStale] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [moreWaiting, setMoreWaiting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const moreAbort = useRef<AbortController | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  /** The query whose first page is on screen; null from the start of a full read until it answers. */
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    const identity = `${boardId}|${key}|${attempt}`;
    // Only over rows this query loaded: a change that lands while its first read is pending, or after that read
    // failed, starts the full read again, since only the full read sets `status`.
    if (loaded.current === identity && rowsRef.current.length > 0) {
      // A live re-read (#1924: "Live updates from others change cells silently"): keep status, rows, focus and
      // loaded pages; re-read as many rows as are loaded and replace them by id. A failure keeps the old rows.
      // Sized when it is sent, not when it is scheduled: a page can load while a busy server is waited for.
      let size = 0;
      readMatrix(boardId, () => {
        size = Math.min(rowsRef.current.length, READ_WINDOW);
        return matrixQueryParams(queryRef.current, null, size);
      }, ctrl.signal)
        .then(({ rows: page, ...rest }) => {
          if (ctrl.signal.aborted) return;
          setStale(false);
          setRefreshing(false);
          setRows((prev) => {
            const fresh = new Map(page.map((r) => [r.id, r]));
            // Past the re-read size (200 rows at most) the rows beyond it are not in `fresh`: update in place and keep
            // them, never trim the loaded list to the refreshed set. Within that size a row the server no
            // longer returns is gone (deleted, or filtered out), so drop it.
            const covered = prev.length <= size;
            const updated = (covered ? prev.filter((r) => fresh.has(r.id)) : prev).map((r) => fresh.get(r.id) ?? r);
            const known = new Set(prev.map((r) => r.id));
            return [...updated, ...page.filter((r) => !known.has(r.id))];
          });
          // The old cursor still points at the first row after the loaded pages while more than was re-read is
          // loaded; the refreshed page's cursor would send "Show more" back over rows already shown.
          setData((prev) => (rowsRef.current.length > size && prev ? { ...rest, next_cursor: prev.next_cursor } : rest));
        })
        .catch(() => {
          if (ctrl.signal.aborted) return;
          setStale(true);
          setRefreshing(false);
        });
      return () => ctrl.abort();
    }
    loaded.current = null;
    moreAbort.current?.abort();
    setStatus("loading");
    setMoreStatus("idle");
    setWaiting(false);
    const settle = () => {
      setWaiting(false);
      setRetrying(false);
      setRefreshing(false);
    };
    readMatrix(boardId, () => matrixQueryParams(queryRef.current), ctrl.signal, () => setWaiting(true))
      .then(({ rows: page, ...rest }) => {
        if (ctrl.signal.aborted) return;
        loaded.current = identity;
        settle();
        setRows(page);
        setData(rest);
        setStale(false);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (ctrl.signal.aborted) return;
        settle();
        setErrorKind(analyticsErrorKind(error));
        setStatus("error");
      });
    return () => ctrl.abort();
  }, [boardId, key, refreshKey, schemaKey, refreshTick, attempt, enabled]);

  const loadMore = useCallback(() => {
    const cursor = data?.next_cursor;
    if (!cursor || moreStatus === "loading") return;
    const ctrl = new AbortController();
    moreAbort.current = ctrl;
    setMoreStatus("loading");
    setMoreWaiting(false);
    readMatrix(boardId, () => matrixQueryParams(queryRef.current, cursor), ctrl.signal, () => setMoreWaiting(true))
      .then(({ rows: page, ...rest }) => {
        if (ctrl.signal.aborted) return;
        setRows((prev) => [...prev, ...page.filter((r) => !prev.some((p) => p.id === r.id))]);
        setData(rest);
        setMoreStatus("idle");
      })
      .catch((error: unknown) => {
        if (ctrl.signal.aborted) return;
        setMoreErrorKind(analyticsErrorKind(error));
        setMoreStatus("error");
      });
  }, [boardId, data?.next_cursor, moreStatus]);

  // Leaving the view drops a page still loading, or waiting to be asked for again.
  useEffect(() => () => moreAbort.current?.abort(), []);

  const retry = useCallback(() => {
    setRetrying(true);
    setAttempt((n) => n + 1);
  }, []);
  const refresh = useCallback(() => {
    setRefreshing(true);
    setRefreshTick((n) => n + 1);
  }, []);

  return { status, rows, data, moreStatus, loadMore, retry, errorKind, moreErrorKind, stale, waiting, moreWaiting, retrying, refresh, refreshing };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { getDimensionMatrix } from "../api/boards";
import type { DimensionMatrix, DimensionMatrixRow } from "../types";
import { matrixQueryParams, type MatrixQuery } from "../utils/dimensionMatrix";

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
}

/**
 * One matrix read per query (#1924): a changed sort, group, segment or filter re-reads page one, aborting the
 * read in flight so a slow old answer never overwrites a newer one. `refreshKey` re-reads in place (live updates).
 * `enabled: false` (a board with no dimensions) reads nothing.
 */
export function useDimensionMatrix(boardId: number, query: MatrixQuery, refreshKey = 0, enabled = true): DimensionMatrixState {
  const key = matrixQueryParams(query).toString();
  const [status, setStatus] = useState<MatrixStatus>("loading");
  const [rows, setRows] = useState<DimensionMatrixRow[]>([]);
  const [data, setData] = useState<Omit<DimensionMatrix, "rows"> | null>(null);
  const [moreStatus, setMoreStatus] = useState<"idle" | "loading" | "error">("idle");
  const [attempt, setAttempt] = useState(0);
  const moreAbort = useRef<AbortController | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    moreAbort.current?.abort();
    setStatus("loading");
    setMoreStatus("idle");
    getDimensionMatrix(boardId, matrixQueryParams(queryRef.current), ctrl.signal)
      .then(({ rows: page, ...rest }) => {
        if (ctrl.signal.aborted) return;
        setRows(page);
        setData(rest);
        setStatus("ready");
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setStatus("error");
      });
    return () => ctrl.abort();
  }, [boardId, key, refreshKey, attempt, enabled]);

  const loadMore = useCallback(() => {
    const cursor = data?.next_cursor;
    if (!cursor || moreStatus === "loading") return;
    const ctrl = new AbortController();
    moreAbort.current = ctrl;
    setMoreStatus("loading");
    getDimensionMatrix(boardId, matrixQueryParams(queryRef.current, cursor), ctrl.signal)
      .then(({ rows: page, ...rest }) => {
        if (ctrl.signal.aborted) return;
        setRows((prev) => [...prev, ...page.filter((r) => !prev.some((p) => p.id === r.id))]);
        setData(rest);
        setMoreStatus("idle");
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setMoreStatus("error");
      });
  }, [boardId, data?.next_cursor, moreStatus]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { status, rows, data, moreStatus, loadMore, retry };
}

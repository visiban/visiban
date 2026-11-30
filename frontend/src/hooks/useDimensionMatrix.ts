import { useCallback, useEffect, useRef, useState } from "react";
import { getDimensionMatrix } from "../api/boards";
import type { DimensionMatrix, DimensionMatrixRow } from "../types";
import { matrixQueryParams, type MatrixQuery } from "../utils/dimensionMatrix";

/** The most rows one live re-read asks for (the endpoint's page-size cap). */
const READ_WINDOW = 200;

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
  const moreAbort = useRef<AbortController | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const lastLoad = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    const identity = `${boardId}|${key}|${attempt}`;
    const refreshOnly = lastLoad.current === identity;
    lastLoad.current = identity;
    if (refreshOnly && rowsRef.current.length > 0) {
      // A live re-read (#1924: "Live updates from others change cells silently"): keep status, rows, focus and
      // loaded pages; re-read as many rows as are loaded and replace them by id. A failure keeps the old rows.
      const size = Math.min(rowsRef.current.length, READ_WINDOW);
      getDimensionMatrix(boardId, matrixQueryParams(queryRef.current, null, size), ctrl.signal)
        .then(({ rows: page, ...rest }) => {
          if (ctrl.signal.aborted) return;
          setRows((prev) => {
            const fresh = new Map(page.map((r) => [r.id, r]));
            // Past the re-read window (200 rows) the rows beyond it are not in `fresh`: update in place and keep
            // them, never trim the loaded list to the refreshed set. Within the window a row the server no
            // longer returns is gone (deleted, or filtered out), so drop it.
            const covered = prev.length <= READ_WINDOW;
            const updated = (covered ? prev.filter((r) => fresh.has(r.id)) : prev).map((r) => fresh.get(r.id) ?? r);
            const known = new Set(prev.map((r) => r.id));
            return [...updated, ...page.filter((r) => !known.has(r.id))];
          });
          // The old cursor still points at the first row after the loaded pages while more than the window is
          // loaded; the refreshed window's cursor would send "Show more" back over rows already shown.
          setData((prev) => (rowsRef.current.length > READ_WINDOW && prev ? { ...rest, next_cursor: prev.next_cursor } : rest));
        })
        .catch(() => {});
      return () => ctrl.abort();
    }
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
  }, [boardId, key, refreshKey, schemaKey, attempt, enabled]);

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

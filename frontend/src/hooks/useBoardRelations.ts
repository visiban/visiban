import { useCallback, useEffect, useState } from "react";
import { getBoardRelations } from "../api/boards";
import type { BoardRelations } from "../types";

export interface BoardRelationsRead {
  /** The last good read; kept while a later one runs or fails. Null until the first lands. */
  data: BoardRelations | null;
  /** The latest read failed. With `data`, what is shown may be out of date. */
  failed: boolean;
  /** A Retry is running. */
  retrying: boolean;
  retry: () => void;
}

/**
 * The board's relations for Relations view (#1387), read on mount and again whenever `refreshKey` changes. A re-read
 * replaces the one in flight and never blanks what is on screen. Mount one instance per board (`key={board.id}`).
 */
export function useBoardRelations(boardId: number, refreshKey: number): BoardRelationsRead {
  const [data, setData] = useState<BoardRelations | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getBoardRelations(boardId, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setData(next);
        setFailed(false);
        setRetrying(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setRetrying(false);
      });
    return () => controller.abort();
  }, [boardId, refreshKey, attempt]);
  const retry = useCallback(() => {
    setRetrying(true);
    setAttempt((n) => n + 1);
  }, []);
  return { data, failed, retrying, retry };
}

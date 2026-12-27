import { useCallback, useEffect, useRef, useState } from "react";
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
 * The board's relations for Relations view (#1387), read on mount and again whenever `refreshKey` changes. A change
 * during a read queues one more after it instead of aborting it: on a busy board with a slow server, aborting would let
 * no read land. A re-read never blanks what is on screen. Mount one instance per board (`key={board.id}`).
 */
export function useBoardRelations(boardId: number, refreshKey: number): BoardRelationsRead {
  const [data, setData] = useState<BoardRelations | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef<AbortController | null>(null);
  const again = useRef(false);
  const read = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    const controller = new AbortController();
    inFlight.current = controller;
    do {
      again.current = false;
      try {
        const next = await getBoardRelations(boardId, controller.signal);
        if (controller.signal.aborted) return;
        setData(next);
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        setFailed(true);
      }
      setRetrying(false);
    } while (again.current);
    inFlight.current = null;
  }, [boardId]);
  useEffect(() => { void read(); }, [read, refreshKey, attempt]);
  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, [read]);
  const retry = useCallback(() => {
    setRetrying(true);
    setAttempt((n) => n + 1);
  }, []);
  return { data, failed, retrying, retry };
}

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { SocketStatus } from "./useBoardSocket";

/**
 * When each open board's socket last delivered a frame, keepalive pings included (#3375).
 *
 * A store outside React rather than state in `useBoardSocket`: that hook lives in BoardView, so a
 * state write per frame re-rendered the whole board for a value only the connection indicator shows.
 * `useBoardSocket` writes it; whoever displays it subscribes.
 */
const lastEventAt = new Map<number, number>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** `at: null` forgets the board (its socket was closed by this client). */
export function recordBoardLastEvent(boardId: number, at: number | null): void {
  if (at === null) lastEventAt.delete(boardId);
  else lastEventAt.set(boardId, at);
  listeners.forEach((l) => l());
}

/** Epoch ms of the board's last frame, or null before the first. Re-renders its caller on every frame. */
export function useBoardLastEventAt(boardId: number): number | null {
  const read = useCallback(() => lastEventAt.get(boardId) ?? null, [boardId]);
  return useSyncExternalStore(subscribe, read);
}

/**
 * `useIsStale` for a board's socket, for a caller too big to re-render on every frame: connected, but
 * nothing arrived for `thresholdMs`. Re-renders its caller only when the answer flips.
 */
export function useIsBoardSocketStale(boardId: number, status: SocketStatus, thresholdMs = 60_000): boolean {
  const [isStale, setIsStale] = useState(false);
  useEffect(() => {
    if (status !== "connected") {
      setIsStale(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const at = lastEventAt.get(boardId);
      const left = at === undefined ? null : thresholdMs - (Date.now() - at);
      setIsStale(left !== null && left <= 0);
      if (left !== null && left > 0) timer = setTimeout(check, left);
    };
    check();
    const unsubscribe = subscribe(check);
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [boardId, status, thresholdMs]);
  return isStale;
}

import { useCallback, useState } from "react";

/**
 * Whether this browser shows the "Needs attention" strip on a board (#1358). Per board and per
 * browser, like the grid overlay (`useGridOverlayPref`); no key means off. Not part of a board
 * preset yet (ADR 0037).
 */
function storageKey(boardId: number): string {
  return `board:${boardId}:attention-strip`;
}

function load(boardId: number): boolean {
  try {
    return localStorage.getItem(storageKey(boardId)) === "on";
  } catch {
    return false;
  }
}

function save(boardId: number, on: boolean): void {
  try {
    if (on) localStorage.setItem(storageKey(boardId), "on");
    else localStorage.removeItem(storageKey(boardId));
  } catch {
    // localStorage unavailable (private browsing, quota exceeded): the choice lasts for this visit only
  }
}

export function useAttentionStripPref(boardId: number): [boolean, (on: boolean) => void] {
  const [state, setState] = useState(() => ({ boardId, on: load(boardId) }));
  // Another board under the same mounted component reads its own key, never the previous board's answer.
  const on = state.boardId === boardId ? state.on : load(boardId);
  const setOn = useCallback((next: boolean) => {
    setState({ boardId, on: next });
    save(boardId, next);
  }, [boardId]);
  return [on, setOn];
}

/**
 * #2936 — whether a lane's Details panel is open, remembered per lane on this device (localStorage,
 * like lane collapse in `useViewPrefs`). Default collapsed: a lane is in the stored list only while
 * its Details is open. No API change; a private window or a full quota quietly falls back to
 * "collapsed, not remembered".
 */
function storageKey(boardId: number): string {
  return `board:${boardId}:lane-details-open`;
}

function readIds(boardId: number): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(boardId)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === "number") : [];
  } catch {
    return [];
  }
}

export function loadLaneDetailsOpen(boardId: number, laneId: number): boolean {
  return readIds(boardId).includes(laneId);
}

export function saveLaneDetailsOpen(boardId: number, laneId: number, open: boolean): void {
  try {
    const rest = readIds(boardId).filter((id) => id !== laneId);
    const next = open ? [...rest, laneId] : rest;
    if (next.length === 0) localStorage.removeItem(storageKey(boardId));
    else localStorage.setItem(storageKey(boardId), JSON.stringify(next));
  } catch {
    // localStorage unavailable: the choice just is not remembered
  }
}

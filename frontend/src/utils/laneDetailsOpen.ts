/**
 * #2936 — whether a lane's Details panel is open, remembered per lane on this device (localStorage,
 * like lane collapse in `useViewPrefs`). Default collapsed: a lane is in the stored list only while
 * its Details is open. No API change; a private window or a full quota quietly falls back to
 * "collapsed, not remembered".
 */
type LaneOpenKind = "lane-details-open" | "lane-values-open";

function storageKey(boardId: number, kind: LaneOpenKind = "lane-details-open"): string {
  return `board:${boardId}:${kind}`;
}

function readIds(boardId: number, kind: LaneOpenKind = "lane-details-open"): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(boardId, kind)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === "number") : [];
  } catch {
    return [];
  }
}

export function loadLaneDetailsOpen(boardId: number, laneId: number, kind: LaneOpenKind = "lane-details-open"): boolean {
  return readIds(boardId, kind).includes(laneId);
}

export function saveLaneDetailsOpen(boardId: number, laneId: number, open: boolean, kind: LaneOpenKind = "lane-details-open"): void {
  try {
    const rest = readIds(boardId, kind).filter((id) => id !== laneId);
    const next = open ? [...rest, laneId] : rest;
    if (next.length === 0) localStorage.removeItem(storageKey(boardId, kind));
    else localStorage.setItem(storageKey(boardId, kind), JSON.stringify(next));
  } catch {
    // localStorage unavailable: the choice just is not remembered
  }
}

/** #1851 — whether a lane's swimlane values are expanded past the first two (+N / Less), per lane on this device. */
export const loadLaneValuesOpen = (boardId: number, laneId: number) => loadLaneDetailsOpen(boardId, laneId, "lane-values-open");
export const saveLaneValuesOpen = (boardId: number, laneId: number, open: boolean) =>
  saveLaneDetailsOpen(boardId, laneId, open, "lane-values-open");

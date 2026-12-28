/**
 * My view (#2705) between its two shapes: `LaneViewSort` as the server stores it and `LaneSort` as the board
 * sorts by it. Pure; the saved record itself lives in `useLaneView`.
 */
import type { LaneView, LaneViewSort, LaneViewWrite, Swimlane } from "../types";
import type { LaneSort } from "./laneSort";

/** "Keep sorted as things change" is per visit and not stored, so a loaded sort starts with it on. */
export const laneSortFromView = (s: LaneViewSort): LaneSort => ({
  key: s.key, reverse: s.reverse, thenBy: s.then_by, emptyFirst: s.empty_first, pins: s.pins, keepSorted: true,
});

export const laneSortToView = (s: LaneSort): NonNullable<LaneViewWrite["sort"]> => ({
  key: s.key, reverse: s.reverse, then_by: s.thenBy, empty_first: s.emptyFirst, pins: s.pins,
});

/** The whole record as a request body. PUT replaces everything, so both `sort` and `lane_ids` always go along. */
export function laneViewBody(view: LaneView | null): LaneViewWrite {
  if (!view) return { is_active: false, kind: "manual", sort: null, lane_ids: [] };
  const { is_active, kind, sort, lane_ids } = view;
  return { is_active, kind, sort: sort && laneSortToView(laneSortFromView(sort)), lane_ids };
}

/**
 * Drops a kept sort whose field is gone: the server refuses a body that names one, even when the order made by hand
 * is what applies. An active sort is left alone, because `useLaneSort` turns that one off out loud.
 */
export function withUsableSort(body: LaneViewWrite, usable: (key: string) => boolean): LaneViewWrite {
  const { sort } = body;
  if (!sort || (body.is_active && body.kind === "sort")) return body;
  if (!usable(sort.key)) return { ...body, kind: "manual", sort: null };
  return sort.then_by && !usable(sort.then_by) ? { ...body, sort: { ...sort, then_by: null } } : body;
}

/** The lanes in an order made by hand. A lane it does not list was added since, and goes to the end. */
export function lanesInMyOrder(lanes: readonly Swimlane[], ids: readonly number[]): Swimlane[] {
  const at = new Map(ids.map((id, i) => [id, i]));
  return [...lanes].sort((a, b) => (at.get(a.id) ?? ids.length) - (at.get(b.id) ?? ids.length));
}

/**
 * Whether the lanes both lists hold are in a different order. As on the server (`_order_differs`), a lane only one of
 * them has was added or deleted, and that is not a change of order.
 */
export function laneOrderDiffers(before: readonly number[], after: readonly number[]): boolean {
  const had = new Set(before);
  const has = new Set(after);
  const kept = before.filter((id) => has.has(id));
  return after.filter((id) => had.has(id)).some((id, i) => id !== kept[i]);
}

/** The tag on a lane someone else added since My order was made. It lasts until the next visit. */
export const NEW_LANE_TAG = "New lane";

export interface LaneOrderComparisonRow {
  place: number;
  mine: Swimlane;
  /** The lane the board order has at this place. */
  board: Swimlane;
  /** Where the board order has `mine`: positive when My view draws it higher. */
  higherBy: number;
}

/** My view beside the board order, place by place. Both lists hold every lane of the board. */
export function compareLaneOrders(mine: readonly Swimlane[], board: readonly Swimlane[]): LaneOrderComparisonRow[] {
  const at = new Map(board.map((l, i) => [l.id, i]));
  return mine.flatMap((lane, i) => (at.has(lane.id) && board[i] ? [{ place: i + 1, mine: lane, board: board[i], higherBy: at.get(lane.id)! - i }] : []));
}

/** `viewUnchanged` is false when lanes moved in My view too: tied and pinned lanes of a sort follow the board order. */
export const boardOrderChangedText = (changedBy: string | null, viewUnchanged: boolean): string => {
  if (!changedBy) return "The board order was changed.";
  return `${changedBy} changed the board order.${viewUnchanged ? " Your view is unchanged." : ""}`;
};

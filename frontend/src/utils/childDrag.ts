import { WRITE_ROLES, moveTargetState } from "../components/Card/cardChildren";
import type { CardChildrenColumn, ChildrenViewBoard, ChildrenViewChild } from "../types";

/**
 * Drag and drop in Children mode (#2960, reversing the #2370 item 9 "no drag" rule): the pure rules, kept out of the
 * component so they are unit-testable. A drag is the pointer path to the same move the Move picker makes: column
 * change only, in the card's own row, on the child board's endpoint with that board's role and limits. The verdict
 * is `moveTargetState`, the picker's own rule: the children view carries only the child board's column counts and
 * limit flags, not its cards, lanes or entry rules, so `placementVerdict` cannot be fed here and entry requirements
 * are the server's to refuse.
 */

/** The child board's role lets this viewer move its cards: the Move gate. Anyone else gets no drag at all. */
export const canDragChild = (board: Pick<ChildrenViewBoard, "role">): boolean => WRITE_ROLES.has(board.role);

/** The dnd-kit ids. A cell is one child-board column in one parent row, so the row is part of the id. */
export const childDragId = (childId: number) => `child:${childId}`;
export const childCellId = (boardId: number, rowId: number, columnId: number) => `child-cell:${boardId}:${rowId}:${columnId}`;

/** What the dragged card carries (dnd-kit `data`). */
export interface ChildDragSource {
  child: ChildrenViewChild;
  rowId: number;
  boardId: number;
}

/** What a cell carries (dnd-kit `data`). */
export interface ChildDropTarget {
  rowId: number;
  boardId: number;
  columnId: number;
}

export interface ChildMover {
  userId: number | null | undefined;
}

export type ChildDrop =
  /** No cell under the pointer, or a cell of the card's own column: nothing happens, nothing is said. */
  | { kind: "none" }
  /** Another parent's row or another lane: re-parenting or a lane change, never a drop (#2960). */
  | { kind: "other-row" }
  /** The picker would disable this column (a hard or enforced limit with no override). */
  | { kind: "refused"; column: CardChildrenColumn; reason: string }
  /** The assignee override: the server needs a reason, which only the Move picker asks for. */
  | { kind: "needs-reason"; column: CardChildrenColumn }
  | { kind: "move"; column: CardChildrenColumn; force: boolean };

/** Resolves a drop the way the Move picker resolves a choice. Fails closed: a missing source or board is no drop. */
export function resolveChildDrop(
  source: ChildDragSource | null | undefined,
  target: ChildDropTarget | null | undefined,
  board: ChildrenViewBoard | null | undefined,
  mover: ChildMover,
): ChildDrop {
  if (!source || !target || !board || !canDragChild(board)) return { kind: "none" };
  if (target.rowId !== source.rowId || target.boardId !== source.boardId) return { kind: "other-row" };
  if (target.columnId === source.child.column_id) return { kind: "none" };
  const column = board.columns.find((c) => c.id === target.columnId);
  if (!column) return { kind: "none" };
  const state = moveTargetState(column, board, { userId: mover.userId, child: source.child });
  if (state.disabled) return { kind: "refused", column, reason: state.reason };
  if (state.needsReason) return { kind: "needs-reason", column };
  return { kind: "move", column, force: state.force };
}

/**
 * The drop forecast (#2930) for one picked-up child: column id → the chip each refusing column shows while
 * the drag lasts. Only the card's own row is marked; other rows refuse every column, said on hover instead.
 */
export function childDropForecast(source: ChildDragSource | null, board: ChildrenViewBoard | null | undefined, mover: ChildMover): ReadonlyMap<number, string> {
  const out = new Map<number, string>();
  if (!source || !board || !canDragChild(board)) return out;
  for (const column of board.columns) {
    if (column.id === source.child.column_id) continue;
    const state = moveTargetState(column, board, { userId: mover.userId, child: source.child });
    if (state.disabled) out.set(column.id, forecastChip(column, board));
  }
  return out;
}

/** The #2930 chip on a refusing column: the regular grid's glyphs (⛔ hard, ⚠ otherwise) and its WIP count. */
export const forecastChip = (column: Pick<CardChildrenColumn, "card_count" | "wip_limit">, board: Pick<ChildrenViewBoard, "enforce_wip_hard">) =>
  `${board.enforce_wip_hard ? "⛔" : "⚠"} WIP ${column.card_count}/${column.wip_limit ?? 0}`;

/** The hover chip on a cell in another row. */
export const OTHER_ROW_CHIP = "⛔ Same row only";

/** Said (polite) when a card is dropped in another row or lane. */
export const otherRowMessage = (title: string) => `${title} stays in its row. A drag changes the column only; open the card to change its parent or lane.`;

/** Said when the picker's rule refuses the column before anything is sent. */
export const refusedMessage = (title: string, column: string, reason: string) => `${title} can't move to ${column}: ${reason.toLowerCase()}.`;

import type { Card } from "../types";

/**
 * Card grouping for the board grid (#2955). BoardCell is memoized, and the board re-renders every
 * lane on each drag target change (BoardView keeps `dragOverId` in state), so a cell bails out only
 * if the `cards` array it receives is the same reference as last time. A `cards.filter(...)` in the
 * render path builds a new array each time and re-renders every cell; these build the arrays once
 * per card list instead, and callers memoize them on that list.
 *
 * A card event replaces the whole list, though it touches one or two cells (#3373). Pass the previous
 * result as `prev` and every lane or column whose cards are the same objects in the same order keeps
 * its previous array, so only the cells that changed re-render.
 */

/** One shared empty list, so a lane or cell with no cards gets the same reference every time. Frozen: never mutate it. */
export const NO_CARDS = Object.freeze([]) as unknown as Card[];

/**
 * The `position` that puts a card after every card in `cellCards` (#3360): one past the highest, 0 for
 * an empty cell. Never the card count: the server reads `position` as a raw slot, and archiving or
 * deleting a card leaves a gap, so a count can name a slot in the middle of the cell.
 */
export function appendPosition(cellCards: readonly Card[]): number {
  return cellCards.reduce((max, c) => Math.max(max, c.position), -1) + 1;
}

function sameCards(a: readonly Card[], b: readonly Card[]): boolean {
  return a.length === b.length && a.every((c, i) => c === b[i]);
}

/** The board's cards per lane id, each in board order (what `cards.filter(c => c.swimlane === id)` gave). */
export function groupCardsByLane(cards: readonly Card[], prev?: ReadonlyMap<number, Card[]>): Map<number, Card[]> {
  const byLane = new Map<number, Card[]>();
  for (const card of cards) {
    const list = byLane.get(card.swimlane);
    if (list) list.push(card);
    else byLane.set(card.swimlane, [card]);
  }
  for (const [lane, list] of byLane) {
    const before = prev?.get(lane);
    if (before && sameCards(before, list)) byLane.set(lane, before);
  }
  return byLane;
}

/**
 * A lane's cards per column id. `inOrder` keeps the lane's order (the collapsed strip's squares and
 * the counts read it); `byPosition` is a sorted copy for the cell, sorted the way SwimlaneRow always
 * sorted it (`position` ascending, stable for ties).
 */
export interface ColumnCards {
  inOrder: Card[];
  byPosition: Card[];
}

export function groupLaneCardsByColumn(cards: readonly Card[], prev?: ReadonlyMap<number, ColumnCards>): Map<number, ColumnCards> {
  const byColumn = new Map<number, ColumnCards>();
  for (const card of cards) {
    const entry = byColumn.get(card.column);
    if (entry) entry.inOrder.push(card);
    else byColumn.set(card.column, { inOrder: [card], byPosition: [] });
  }
  for (const [column, entry] of byColumn) {
    const before = prev?.get(column);
    if (before && sameCards(before.inOrder, entry.inOrder)) { byColumn.set(column, before); continue; }
    entry.byPosition = [...entry.inOrder].sort((a, b) => a.position - b.position);
  }
  return byColumn;
}

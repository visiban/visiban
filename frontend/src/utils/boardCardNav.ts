import type { Card, Column } from "../types";
import type { CardStepDrawn } from "./cardSheetAdjacency";
import { cardSubColumnIndex, isGatedStage, stageSubColumns } from "./stages";

/**
 * Arrow-key focus moves between the cards on the board (#3139).
 *
 * The board is read as a grid of cells: one column per drawn stack (a column, or each
 * sub-column of a gated stage while 'Show sub-columns' is on) and one row per drawn lane.
 * "Drawn" is the rule the card sheet's Alt+↑ / Alt+↓ uses (`adjacentCardIds`): archived
 * cards, cards the active filter hides, and cards in hidden or collapsed columns or in
 * hidden or collapsed lanes have no face on the board, so no key lands on them. Inside a
 * cell, cards are in `position` order (the order the cell renders them).
 *
 * - ↑ / ↓: the previous or next card in the same stack, crossing into the same stack of the
 *   previous or next drawn lane; this is the Alt+arrow order cut at the stack's ends, so
 *   ↓ never jumps to the top of the next column (that is → in a grid).
 * - ← / →: the nearest non-empty stack in that direction within the same lane, at the same
 *   row index, or its last card when that cell is shorter. Lanes never change sideways.
 * - Home / End: the first or last card of the cell.
 *
 * Every edge stops: `null` means "stay", never wrap, so a held key parks on the last card.
 * The focused card always counts, so a card the filter has just hidden still has neighbors.
 */
export type BoardCardNavKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";

export const BOARD_CARD_NAV_KEYS: ReadonlySet<string> = new Set<BoardCardNavKey>(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);

export function boardCardNavTarget(
  cards: readonly Card[],
  columns: readonly Pick<Column, "id" | "position" | "sub_columns">[],
  /** The lanes the board renders, in screen order (hidden lanes removed, lane sort applied); undefined: a board without lanes. */
  swimlanes: readonly { id: number }[] | undefined,
  current: Pick<Card, "id">,
  key: BoardCardNavKey,
  visible: ReadonlySet<number> | null = null,
  drawn: CardStepDrawn | null = null,
): number | null {
  const showSub = drawn?.showSubColumns ?? true;
  // Stacks, left to right.
  const stacks: { column: number; sub: number }[] = [];
  for (const col of [...columns].sort((a, b) => a.position - b.position)) {
    if (drawn && (drawn.hiddenColumnIds.has(col.id) || drawn.collapsedColumnIds.has(col.id))) continue;
    const subs = showSub && isGatedStage(col) ? stageSubColumns(col).length : 1;
    for (let s = 0; s < subs; s++) stacks.push({ column: col.id, sub: s });
  }
  const columnOf = new Map(columns.map((c) => [c.id, c]));
  const subOf = (c: Card) => {
    const col = columnOf.get(c.column);
    return col && showSub && isGatedStage(col) ? cardSubColumnIndex(c, col) : 0;
  };
  // Lanes, top to bottom. Without a lane list every card sits in one row; with one, a card with no
  // lane comes first, as in `adjacentCardIds`.
  const laneKeys: (number | null)[] = swimlanes ? [null, ...swimlanes.filter((l) => !drawn?.collapsedLaneIds.has(l.id)).map((l) => l.id)] : [null];
  const laneOf = (c: Card) => (swimlanes ? c.swimlane ?? null : null);

  const me = cards.find((c) => c.id === current.id);
  if (!me) return null;
  const cellKey = (stack: number, lane: number) => `${stack}:${lane}`;
  const stackIndex = new Map(stacks.map((s, i) => [`${s.column}:${s.sub}`, i]));
  const laneIndex = new Map(laneKeys.map((l, i) => [l, i]));
  const cells = new Map<string, Card[]>();
  for (const c of cards) {
    if (c.archived_at) continue;
    if (c.id !== me.id && visible !== null && !visible.has(c.id)) continue;
    const si = stackIndex.get(`${c.column}:${subOf(c)}`);
    const li = laneIndex.get(laneOf(c));
    if (si === undefined || li === undefined) continue;
    const k = cellKey(si, li);
    const list = cells.get(k);
    if (list) list.push(c); else cells.set(k, [c]);
  }
  for (const list of cells.values()) list.sort((a, b) => a.position - b.position || a.id - b.id);

  const si = stackIndex.get(`${me.column}:${subOf(me)}`);
  const li = laneIndex.get(laneOf(me));
  // A card with no drawn cell (its column was just collapsed under it) has nowhere to step from.
  if (si === undefined || li === undefined) return null;
  const cell = cells.get(cellKey(si, li)) ?? [];
  const at = cell.findIndex((c) => c.id === me.id);
  if (at < 0) return null;

  switch (key) {
    case "Home": return cell[0].id === me.id ? null : cell[0].id;
    case "End": return cell[cell.length - 1].id === me.id ? null : cell[cell.length - 1].id;
    case "ArrowUp": {
      if (at > 0) return cell[at - 1].id;
      for (let l = li - 1; l >= 0; l--) {
        const above = cells.get(cellKey(si, l));
        if (above?.length) return above[above.length - 1].id;
      }
      return null;
    }
    case "ArrowDown": {
      if (at < cell.length - 1) return cell[at + 1].id;
      for (let l = li + 1; l < laneKeys.length; l++) {
        const below = cells.get(cellKey(si, l));
        if (below?.length) return below[0].id;
      }
      return null;
    }
    case "ArrowLeft":
    case "ArrowRight": {
      const step = key === "ArrowLeft" ? -1 : 1;
      for (let s = si + step; s >= 0 && s < stacks.length; s += step) {
        const side = cells.get(cellKey(s, li));
        if (side?.length) return side[Math.min(at, side.length - 1)].id;
      }
      return null;
    }
  }
}

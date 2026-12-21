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
 * Each cell lays its cards out `across` to a row: 1 in the standard layout, and in the compact
 * layout as many as the cell's grid has tracks at the density's card width (`compactGrid.ts`; each cell and each
 * sub-column counts its own). The keys follow
 * what is on screen:
 * - ↑ / ↓: the card above or below in the same stack, crossing into the same stack of the
 *   previous or next drawn lane (at the same place in its row). They never change column, so
 *   ↓ never jumps to the top of the next column (that is → in a grid).
 * - ← / →: the card beside it in the row (compact), else the nearest non-empty stack in that
 *   direction within the same lane, on the same row (its last card when that cell is shorter),
 *   at the near side of the row. Lanes never change sideways.
 * - Home / End: the first or last card of the cell.
 *
 * Every edge stops: `null` means "stay", never wrap, so a held key parks on the last card.
 * The focused card always counts, so a card the filter has just hidden still has neighbors.
 */
export type BoardCardNavKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";

export const BOARD_CARD_NAV_KEYS: ReadonlySet<string> = new Set<BoardCardNavKey>(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);

/** A cell, as `boardCardNavTarget` asks for its cards-per-row count. */
export interface CardNavCell { column: number; sub: number; lane: number | null; firstCardId: number }

export function boardCardNavTarget(
  cards: readonly Card[],
  columns: readonly Pick<Column, "id" | "position" | "sub_columns">[],
  /** The lanes the board renders, in screen order (hidden lanes removed, lane sort applied); undefined: a board without lanes. */
  swimlanes: readonly { id: number }[] | undefined,
  current: Pick<Card, "id">,
  key: BoardCardNavKey,
  visible: ReadonlySet<number> | null = null,
  drawn: CardStepDrawn | null = null,
  /**
   * Cards per row in a cell: 1 in the expanded layout. In the compact layout a cell fits as many as its width allows
   * (#3317), so it may differ per cell: a function is asked per cell, with the cell's first card, at keypress time.
   */
  across: number | ((cell: CardNavCell) => number) = 1,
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

  const acrossOf = (si2: number, li2: number): number => {
    if (typeof across === "number") return Math.max(1, across);
    const list = cells.get(cellKey(si2, li2));
    if (!list?.length) return 1;
    return Math.max(1, across({ column: stacks[si2].column, sub: stacks[si2].sub, lane: laneKeys[li2], firstCardId: list[0].id }) || 1);
  };
  const n = acrossOf(si, li);
  const row = Math.floor(at / n);
  const col = at % n;
  const clamp = (list: Card[], i: number) => list[Math.min(i, list.length - 1)].id;
  switch (key) {
    case "Home": return cell[0].id === me.id ? null : cell[0].id;
    case "End": return cell[cell.length - 1].id === me.id ? null : cell[cell.length - 1].id;
    case "ArrowUp": {
      if (at - n >= 0) return cell[at - n].id;
      for (let l = li - 1; l >= 0; l--) {
        const above = cells.get(cellKey(si, l));
        // The last row of the cell above, same place in the row.
        if (above?.length) { const m = acrossOf(si, l); return clamp(above, Math.floor((above.length - 1) / m) * m + Math.min(col, m - 1)); }
      }
      return null;
    }
    case "ArrowDown": {
      if (at + n < cell.length) return cell[at + n].id;
      // A short last row below: its last card.
      if (Math.floor((cell.length - 1) / n) > row) return cell[cell.length - 1].id;
      for (let l = li + 1; l < laneKeys.length; l++) {
        const below = cells.get(cellKey(si, l));
        if (below?.length) return clamp(below, Math.min(col, acrossOf(si, l) - 1));
      }
      return null;
    }
    case "ArrowLeft":
    case "ArrowRight": {
      const step = key === "ArrowLeft" ? -1 : 1;
      const beside = at + step;
      if (n > 1 && col + step >= 0 && col + step < n && beside >= 0 && beside < cell.length) return cell[beside].id;
      for (let s = si + step; s >= 0 && s < stacks.length; s += step) {
        const side = cells.get(cellKey(s, li));
        // Same row, on the side nearest the card: the left card of the row going right, the right one going left.
        if (side?.length) { const m = acrossOf(s, li); return clamp(side, row * m + (step > 0 ? 0 : m - 1)); }
      }
      return null;
    }
  }
}

/**
 * After a card is scrolled into view, pulls it out from under any sticky layer that paints over
 * its top edge (#3139). The scroller's scroll-padding clears the column header and the tallest
 * lane band, but not an open lane details panel (sticky under its band), so ↑ into a lane whose
 * details are open could land focus on a card the panel hides: the focus ring is the only cue.
 * Probes the card's top edge; when a sticky element inside the scroller is on top there, scrolls
 * up by the overlap plus a margin for the ring. A few rounds at most (a second layer under the
 * first); does nothing where the browser cannot hit-test (jsdom).
 */
export function revealUnderStickyLayers(card: HTMLElement, scroller: HTMLElement, ringMargin = 8): void {
  if (typeof document.elementFromPoint !== "function") return;
  for (let round = 0; round < 3; round++) {
    const r = card.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 1);
    if (!hit || card.contains(hit) || !scroller.contains(hit)) return;
    let layer: Element | null = null;
    for (let e: Element | null = hit; e && e !== scroller; e = e.parentElement) {
      if (getComputedStyle(e).position === "sticky") { layer = e; break; }
    }
    if (!layer) return;
    const overlap = layer.getBoundingClientRect().bottom - r.top + ringMargin;
    if (overlap <= 0) return;
    scroller.scrollTop -= overlap;
  }
}

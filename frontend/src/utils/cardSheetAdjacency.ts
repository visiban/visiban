import type { Card, Column } from "../types";
import { cardSubColumnIndex, isGatedStage } from "./stages";

/**
 * The cards Previous and Next (Alt+↑ / Alt+↓) open from the card sheet (#2905).
 *
 * Order: the visible cards of a column top to bottom, then the next column (#2893 § Keys). "Top to
 * bottom" on a board with swimlanes is lane order first, so a step never jumps back up the board; on a
 * gated stage the sub-columns sit side by side, so within a lane the first sub-column's cards come
 * first. Archived cards, cards the active filter hides and cards in hidden lanes, hidden or collapsed columns and collapsed lanes (counts, not faces) are skipped; the open card itself always
 * counts, so a card the filter has just hidden still has neighbors.
 *
 * `null` at either end: the step does not wrap, so a held key stops at the last card.
 */
export interface CardStepDrawn {
  hiddenColumnIds: ReadonlySet<number>;
  collapsedColumnIds: ReadonlySet<number>;
  collapsedLaneIds: ReadonlySet<number>;
  /** The board's 'Show sub-columns' setting: off, a gated stage is one flat list. */
  showSubColumns: boolean;
}

export function adjacentCardIds(
  cards: readonly Card[],
  columns: readonly Pick<Column, "id" | "position" | "sub_columns">[],
  swimlanes: readonly { id: number }[] | undefined,
  card: Pick<Card, "id">,
  visible: ReadonlySet<number> | null = null,
  drawn: CardStepDrawn | null = null,
): { previous: number | null; next: number | null } {
  const columnRank = new Map([...columns].sort((a, b) => a.position - b.position).map((c, i) => [c.id, i]));
  // The lanes are ranked in the order given: the caller passes the lane list the board renders (hidden
  // lanes removed, the viewer's lane sort applied), so a step follows the screen. Without a list there
  // is no lane order to follow and lanes do not take part.
  const laneRank = new Map((swimlanes ?? []).map((l, i) => [l.id, i]));
  const columnOf = new Map(columns.map((c) => [c.id, c]));
  const subIndex = (c: Card) => {
    const column = columnOf.get(c.column);
    return column && (drawn?.showSubColumns ?? true) && isGatedStage(column) ? cardSubColumnIndex(c, column) : 0;
  };
  const ordered = cards
    .filter((c) => !c.archived_at && columnRank.has(c.column))
    .filter((c) => c.id === card.id || visible === null || visible.has(c.id))
    // A card in a lane the board does not render (hidden, lane-filtered) is not one you can see.
    .filter((c) => c.id === card.id || swimlanes === undefined || c.swimlane == null || laneRank.has(c.swimlane))
    // The board draws a card face only in a column that is neither hidden nor collapsed and a lane that
    // is not collapsed (lane focus collapses every other lane); the rest are counts, so a step skips them.
    .filter((c) => c.id === card.id || drawn === null || (!drawn.hiddenColumnIds.has(c.column) && !drawn.collapsedColumnIds.has(c.column) && (c.swimlane == null || !drawn.collapsedLaneIds.has(c.swimlane))))
    .map((c) => ({ c, key: [columnRank.get(c.column) ?? 0, c.swimlane == null ? -1 : laneRank.get(c.swimlane) ?? -1, subIndex(c), c.position, c.id] }))
    .sort((a, b) => {
      for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
      return 0;
    })
    .map(({ c }) => c.id);
  const at = ordered.indexOf(card.id);
  if (at < 0) return { previous: null, next: null };
  return { previous: ordered[at - 1] ?? null, next: ordered[at + 1] ?? null };
}

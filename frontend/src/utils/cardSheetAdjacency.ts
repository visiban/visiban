import type { Card, Column } from "../types";
import { cardSubColumnIndex, isGatedStage } from "./stages";

/**
 * The cards Previous and Next (Alt+↑ / Alt+↓) open from the card sheet (#2905).
 *
 * Order: the visible cards of a column top to bottom, then the next column (#2893 § Keys). "Top to
 * bottom" on a board with swimlanes is lane order first, so a step never jumps back up the board; on a
 * gated stage the sub-columns sit side by side, so within a lane the first sub-column's cards come
 * first. Archived cards and cards the active filter hides are skipped; the open card itself always
 * counts, so a card the filter has just hidden still has neighbors.
 *
 * `null` at either end: the step does not wrap, so a held key stops at the last card.
 */
export function adjacentCardIds(
  cards: readonly Card[],
  columns: readonly Pick<Column, "id" | "position" | "sub_columns">[],
  swimlanes: readonly { id: number; position: number }[] | undefined,
  card: Pick<Card, "id">,
  visible: ReadonlySet<number> | null = null,
): { previous: number | null; next: number | null } {
  const columnRank = new Map([...columns].sort((a, b) => a.position - b.position).map((c, i) => [c.id, i]));
  const laneRank = new Map([...(swimlanes ?? [])].sort((a, b) => a.position - b.position).map((l, i) => [l.id, i]));
  const columnOf = new Map(columns.map((c) => [c.id, c]));
  const subIndex = (c: Card) => {
    const column = columnOf.get(c.column);
    return column && isGatedStage(column) ? cardSubColumnIndex(c, column) : 0;
  };
  const ordered = cards
    .filter((c) => !c.archived_at && columnRank.has(c.column))
    .filter((c) => c.id === card.id || visible === null || visible.has(c.id))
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

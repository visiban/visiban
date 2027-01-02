import type { Card, Column } from "../types";

/** One column's stale cards (#3174): every open one, and how many the current filters leave on screen. */
export interface ColumnStaleCount {
  total: number;
  shown: number;
}

/**
 * Whether a card belongs in a stale count (#3708): the server's `is_stale`, never a done-column or
 * archived card. Column headers, the Stale chip and the lane counts share it so they cannot drift.
 * It ignores overdue: a count takes every match, unlike the one-status card face.
 */
export function countsAsStale(card: Pick<Card, "is_stale"> & Partial<Pick<Card, "archived_at">>, inDoneColumn: boolean): boolean {
  return card.is_stale && !inDoneColumn && !card.archived_at;
}

/**
 * Stale cards per column, from the server's `is_stale` (#3174; it replaced the client's own clock,
 * `countStaleNow`, so the header count, the popover and the Stale chip can never disagree). `/full/`
 * returns every open card of the board unsliced, so the total needs no server aggregate. A done column
 * never counts (a done card is never stale), archived cards never count, and a column with no stale
 * card is absent. `visibleIds` is the filtered set (null: no filter, everything is shown).
 */
export function staleCountsByColumn(
  cards: readonly Pick<Card, "id" | "column" | "is_stale" | "archived_at">[],
  columns: readonly Pick<Column, "id" | "is_done">[],
  visibleIds: ReadonlySet<number> | null,
): ReadonlyMap<number, ColumnStaleCount> {
  const done = new Set(columns.filter((c) => c.is_done).map((c) => c.id));
  const out = new Map<number, ColumnStaleCount>();
  for (const card of cards) {
    if (!countsAsStale(card, done.has(card.column))) continue;
    const entry = out.get(card.column) ?? { total: 0, shown: 0 };
    entry.total += 1;
    if (visibleIds === null || visibleIds.has(card.id)) entry.shown += 1;
    out.set(card.column, entry);
  }
  return out;
}

/** "1 stale card", "3 stale cards", or "3 stale cards, 1 shown" while filters hide some. */
export function staleCountLabel({ total, shown }: ColumnStaleCount): string {
  const base = `${total} stale ${total === 1 ? "card" : "cards"}`;
  return shown < total ? `${base}, ${shown} shown` : base;
}

/** The popover's line about the stale cards the filters hide, or null when none are hidden. */
export function staleHiddenLine({ total, shown }: ColumnStaleCount): string | null {
  const hidden = total - shown;
  if (hidden <= 0) return null;
  return `${hidden} ${hidden === 1 ? "is" : "are"} hidden by your filters.`;
}

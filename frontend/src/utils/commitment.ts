import type { Card, Column } from "../types";

/**
 * Commitment point helpers (#2050, #2931).
 *
 * `resolveCommitmentColumn` mirrors the server (flow_metrics.py): a stored uid
 * that is empty, no longer matches a column, or points at a done column reads
 * as unset. Pass the board's FULL `columns` (not a view-filtered list), so a
 * column a viewer hid still resolves.
 */
export function resolveCommitmentColumn(
  columns: readonly Column[] | null | undefined,
  uid: string | null | undefined,
): Column | null {
  if (!uid || !columns) return null;
  const column = columns.find((c) => c.uid === uid);
  return column && !column.is_done ? column : null;
}

/**
 * How many cards are in progress at or past the commitment column: cards in a
 * not-done column whose `position` is at or after the commitment column's.
 * `null` when the point is unset or stale, so callers can tell "none" (0) from
 * "no commitment point".
 *
 * The count is POSITIONAL: it looks at where each card is now. The server's
 * age also keeps counting a card that reached the point and then moved back to
 * an earlier column; this count does not include it. Use `position`, never the
 * array index, and pass the board's full columns and unfiltered cards. A split
 * stage needs nothing special: a card's `column` is the stage. Archived cards
 * are skipped.
 */
export function inProgressCount(
  columns: readonly Column[] | null | undefined,
  cards: readonly Pick<Card, "column" | "archived_at">[] | null | undefined,
  uid: string | null | undefined,
): number | null {
  const anchor = resolveCommitmentColumn(columns, uid);
  if (!anchor || !columns) return null;
  const counted = new Set(columns.filter((c) => !c.is_done && c.position >= anchor.position).map((c) => c.id));
  return (cards ?? []).reduce((n, card) => (!card.archived_at && counted.has(card.column) ? n + 1 : n), 0);
}

/**
 * Why the board's in-progress count can be lower than the cards the analytics age still tracks (#2985):
 * it counts where cards are now, so a card that reached the point and moved back to an earlier column is
 * not in it. Shown with the sentence above in the popover and the phone sheet (one source).
 */
export const IN_PROGRESS_POSITIONAL_NOTE = "This counts where cards are now. A card that was moved back to an earlier column is not counted.";

/**
 * The "{N} cards are in progress past it." line of the commitment popover (#2931). Zero reads "No cards", one is singular,
 * so the sentence never says "0 cards" or "1 cards".
 */
export function inProgressSentence(n: number): string {
  if (n === 0) return "No cards are in progress past it.";
  if (n === 1) return "1 card is in progress past it.";
  return `${n} cards are in progress past it.`;
}

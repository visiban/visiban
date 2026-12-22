import type { Card, Column } from "../../types";
import { agingReference } from "../../utils/agingTint";
import { isWaiting, waitingToday, type WaitingFields } from "../../utils/cardWaiting";

/** Names shown before "+N" in a collapsed section's summary (#3210), as in `columnRulesLine`. */
const NAMED_MAX = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A collapsed Card-tab section's summary (#3210): the first names in the section's own
 * order, then "+N". It says what is there, never how many (the heading's "(N)" already does).
 * Null for an empty list, so an empty section shows its count alone.
 */
export function namesSummary(names: readonly string[]): string | null {
  const shown = names.map((n) => n.trim()).filter(Boolean);
  if (shown.length === 0) return null;
  const head = shown.slice(0, NAMED_MAX).join(", ");
  return shown.length > NAMED_MAX ? `${head} +${shown.length - NAMED_MAX}` : head;
}

/**
 * Progress's summary (#3210): how long the card has sat in its column, the one fact the
 * section holds that its checklist count does not ("4 days in Doing", "Stale · 16 days in
 * Doing"). Ages from `agingReference`, the server's stale clock, so it agrees with the card
 * face. Null when the card does not age (a done column sends no reference, a planned child
 * has none) or its column is unknown.
 */
export function progressSummary(
  card: Pick<Card, "column" | "is_stale" | "column_entered_at" | "last_moved_at" | "created_at" | "planned" | "planned_released_at"> & WaitingFields,
  columns: readonly Pick<Column, "id" | "name" | "is_done">[],
  now: number,
): string | null {
  const column = columns.find((c) => c.id === card.column);
  if (!column || column.is_done) return null;
  const since = agingReference(card);
  const at = since ? Date.parse(since) : NaN;
  if (Number.isNaN(at)) return null;
  const days = Math.max(0, Math.floor((now - at) / DAY_MS));
  const dwell = days === 0 ? `Entered ${column.name} today` : `${days} ${days === 1 ? "day" : "days"} in ${column.name}`;
  return card.is_stale && !isWaiting(card, waitingToday(now)) ? `Stale · ${dwell}` : dwell;
}

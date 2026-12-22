import type { Card, Column } from "../types";
import { agingReference } from "./agingTint";
import { formatDateStr, todayInTimezone } from "./date";
import { instanceTimezone } from "./instanceTimezone";
import { isWaiting, waitingStaleText, waitingToday } from "./cardWaiting";
import { effectiveStaleDays, staleWhyAdmin, staleWhyReader, type StaleWhyInput } from "./staleness";

/**
 * The card's stale clock for the "Why is this stale?" surfaces (#3200): when it started, its exact
 * age and, when `planned_released_at` is later than column entry, the release date (the clock then
 * runs from release, as the server's `is_stale` does). Null for a done column, a planned card or an
 * unknown column.
 */
export interface StaleClock {
  since: string;
  ageDays: number;
  /** Formatted date when the clock started at release from planned, else null. */
  releasedOn: string | null;
  /** Formatted date the clock started. */
  sinceOn: string;
}

export function staleClock(card: Card, column: Pick<Column, "is_done"> | undefined, userDateFormat: string, now: number = Date.now()): StaleClock | null {
  if (!column || column.is_done) return null;
  const since = agingReference(card);
  if (since === null) return null;
  const sinceOn = formatDateStr(todayInTimezone(instanceTimezone(), new Date(since)), userDateFormat);
  const released = card.planned_released_at ?? null;
  return {
    since,
    ageDays: Math.max(0, (now - Date.parse(since)) / 86_400_000),
    sinceOn,
    releasedOn: released !== null && released === since ? sinceOn : null,
  };
}

/** The popover / tooltip / opened-card text for this card, by role. Never names a person. */
export function staleWhyText(card: Card, column: Column, boardStalenessDays: number, userDateFormat: string, admin: boolean, now: number = Date.now()): string | null {
  const clock = staleClock(card, column, userDateFormat, now);
  if (!clock) return null;
  // #1842: while the card waits there is no staleness to explain, for either role.
  const today = waitingToday(now);
  if (card.blocked_until && isWaiting(card, today)) return waitingStaleText(card.blocked_until, clock.ageDays, column.name, today);
  const input: StaleWhyInput = {
    ageDays: clock.ageDays, columnName: column.name, limit: effectiveStaleDays(column, boardStalenessDays),
    source: column.staleness_source, releasedOn: clock.releasedOn,
  };
  return admin ? staleWhyAdmin(input) : staleWhyReader(input);
}

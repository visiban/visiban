/**
 * "Waiting until" on a blocked card (#1842): one date on the manual block.
 *
 * `isWaiting` is the browser twin of `is_waiting` in `backend/boards/card_signals.py`; both run
 * `backend/boards/tests/fixtures/waiting_rule_cases.json`. A waiting card is still blocked, but it is
 * not stale and does not ask anyone to act. The wait is over at the start of `blocked_until` itself.
 */
import type { Card } from "../types";
import { formatShortMonthDay } from "./cardStatusLine";
import { todayInTimezone } from "./date";
import { instanceTimezone } from "./instanceTimezone";

/** The furthest ahead a date may be, in days (`MAX_WAITING_DAYS` on the server). */
export const WAITING_MAX_DAYS = 90;

const DAY_MS = 86_400_000;

export type WaitingFields = { blocked_at?: string | null; blocked_until?: string | null };

/** Today as YYYY-MM-DD in the instance time zone, the day the server compares with. */
export function waitingToday(now: number = Date.now()): string {
  return todayInTimezone(instanceTimezone(), new Date(now));
}

/** Manually blocked until a date that has not come yet. */
export function isWaiting(card: WaitingFields, today: string = waitingToday()): boolean {
  return card.blocked_at != null && !!card.blocked_until && today < card.blocked_until;
}

/** Manually blocked with a date that has come: the card asks for attention again. */
export function waitEnded(card: WaitingFields, today: string = waitingToday()): boolean {
  return card.blocked_at != null && !!card.blocked_until && today >= card.blocked_until;
}

/** `days` after a YYYY-MM-DD date. Pure calendar math in UTC, so no daylight-saving day is lost. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The dates the server accepts: tomorrow to 90 days ahead. */
export function waitingRange(today: string = waitingToday()): { min: string; max: string } {
  return { min: addDays(today, 1), max: addDays(today, WAITING_MAX_DAYS) };
}

/** "Nov 3", or "Nov 3, 2027" when the year is not the current one. */
export function waitingDay(date: string, today: string = waitingToday()): string {
  const day = formatShortMonthDay(date);
  return date.slice(0, 4) === today.slice(0, 4) ? day : `${day}, ${date.slice(0, 4)}`;
}

/** "12 days left", "1 day left". Only meaningful while waiting, when at least one day is left. */
export function waitingDaysLeft(until: string, today: string = waitingToday()): string {
  const days = Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
  return `${days} ${days === 1 ? "day" : "days"} left`;
}

/** "Waiting until Nov 3 · 41d idle"; the idle part is left out at 0 days. */
export function waitingLine(until: string, idleDays: number, today: string = waitingToday()): string {
  const head = `Waiting until ${waitingDay(until, today)}`;
  return idleDays > 0 ? `${head} · ${idleDays}d idle` : head;
}

/** The Dense and Compact form: "Waiting · Nov 3". */
export function waitingShort(until: string, today: string = waitingToday()): string {
  return `Waiting · ${waitingDay(until, today)}`;
}

/** What the stale surfaces say while a card waits (the opened card's Status row and "Why is this stale?"). */
export function waitingStaleText(until: string, ageDays: number, columnName: string, today: string = waitingToday()): string {
  const days = Math.max(0, Math.floor(ageDays));
  return `Stale alerts are paused until ${waitingDay(until, today)} because this card is waiting. It has been idle ${days} ${days === 1 ? "day" : "days"} in ${columnName}.`;
}

/** The manual block's reason, when the card is waiting and has one. */
export function waitingOn(card: WaitingFields & Pick<Card, "blocked_reason">, today: string = waitingToday()): string | null {
  return isWaiting(card, today) ? (card.blocked_reason ?? "").trim() || null : null;
}

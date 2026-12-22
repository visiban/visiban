// Settings-side staleness helpers (#2913 MR-D): input validation, draft
// resolution and the "Stale now" preview. The board face reads a saved
// column's threshold through `utils/staleness.ts`; these cover values the
// server has not seen yet.
import type { BoardSettingChange, Card, Column } from "../types";
import { agingReference, agingTint } from "./agingTint";
import { isWaiting, waitingToday } from "./cardWaiting";
import { boardStaleDays } from "./staleness";

export const MAX_STALE_DAYS = 36500;

/** The exact AC-13 messages (canvas artboard 6, #3056), identical to `boards/services/staleness.py`. */
export const STALE_DAYS_MESSAGES = {
  required: "Enter a number of days.",
  zero: "Use 1 day or more. To turn staleness off here, choose Never goes stale.",
  /** The board default has no "Never goes stale" control, so its zero message gives no such advice (#3061). */
  zeroBoard: "Use 1 day or more.",
  negative: "Enter a whole number of days, like 14.",
  tooMany: `At most ${MAX_STALE_DAYS} days (100 years).`,
  notANumber: "Enter a whole number of days, like 14.",
  partOfDay: "Whole days only.",
} as const;

export type ParsedStaleDays = { days: number | null; error: null } | { days: null; error: string };

/** Mirrors the server's `parse_staleness_days`, check order included. Empty is
 *  `null` when `allowEmpty` (a column following the board), else an error. */
export function parseStaleDays(raw: string, allowEmpty: boolean, scope: "column" | "board" = "column"): ParsedStaleDays {
  const fail = (error: string): ParsedStaleDays => ({ days: null, error });
  const value = raw.trim();
  if (value === "") return allowEmpty ? { days: null, error: null } : fail(STALE_DAYS_MESSAGES.required);
  let n: number;
  if (/^[+-]?\d+$/.test(value)) n = Number(value);
  else if (/^[+-]?(\d+\.\d*|\.\d+)$/.test(value)) {
    n = Number(value);
    if (!Number.isInteger(n)) return fail(STALE_DAYS_MESSAGES.partOfDay);
  } else return fail(STALE_DAYS_MESSAGES.notANumber);
  if (n < 0) return fail(STALE_DAYS_MESSAGES.negative);
  if (n === 0) return fail(scope === "board" ? STALE_DAYS_MESSAGES.zeroBoard : STALE_DAYS_MESSAGES.zero);
  if (n > MAX_STALE_DAYS) return fail(STALE_DAYS_MESSAGES.tooMany);
  return { days: n, error: null };
}

/** Blur normalization (#3056, canvas artboard 6): surrounding spaces and a pasted trailing unit ("14 days",
 *  "14d") are dropped silently. Client-side only: the server parser is unchanged, and "two weeks" stays an error. */
export function trimStaleDaysInput(raw: string): string {
  const value = raw.trim();
  const m = /^(\d+)\s*(?:d|day|days)$/i.exec(value);
  return m ? m[1] : value;
}

/** The live line under a days field for an already-parsed, error-free value (#3056): says what the value means. */
export function staleDaysLiveHint(parsed: ParsedStaleDays, boardDays: number | undefined): string | null {
  if (parsed.error) return null;
  if (parsed.days === null) return boardDays === undefined ? null : `Uses board default (${daysText(boardDays)}).`;
  if (parsed.days === MAX_STALE_DAYS) return `Stale after ${daysText(parsed.days)}. If you mean never, use Never goes stale.`;
  return boardDays === undefined ? `Stale after ${daysText(parsed.days)}.` : `Stale after ${daysText(parsed.days)}. Board default is ${daysText(boardDays)}.`;
}

export type StaleTag = "Board default" | "Custom" | "Never";

export function staleTag(days: number | string | null | undefined, never: boolean | undefined): StaleTag {
  if (never) return "Never";
  return days === null || days === undefined || String(days).trim() === "" ? "Board default" : "Custom";
}

/**
 * Cards in one column that the board face would draw as stale at `days`,
 * using the face's own helpers (`agingReference` + `agingTint`) on the column
 * entry time (AC-3). `days === null` (never stale) counts nothing.
 */
export function countStaleNow(cards: readonly Card[], columnId: number, days: number | null, now: number): number {
  if (days === null) return 0;
  let count = 0;
  const today = waitingToday(now);
  for (const card of cards) {
    // A waiting card is not stale at any threshold (#1842).
    if (card.column !== columnId || isWaiting(card, today)) continue;
    const since = agingReference({ ...card, last_moved_at: card.column_entered_at ?? card.last_moved_at });
    if (since && agingTint(since, days, 0, now).ratio >= 1) count += 1;
  }
  return count;
}

/** The days a not-done column would use with these (possibly unsaved) values. */
export function resolveDraftDays(never: boolean, days: number | null, boardDays: number | null): number | null {
  if (never) return null;
  return days ?? boardDays;
}

/** A stored column value of the audit encoding (AC-6) in words. */
function describeValue(value: string, isColumn: boolean): string {
  if (isColumn && value === "") return "the board default";
  if (value.startsWith("never")) return "never stale";
  return value === "1" ? "1 day" : `${value} days`;
}

/** The "Last change" line for the newest `group=staleness` row. */
export function describeStalenessChange(change: BoardSettingChange, formatDate: (iso: string) => string): string {
  const isColumn = change.setting !== "staleness_threshold_days";
  const subject = isColumn ? change.column_name ?? "A deleted column" : "Board default";
  const who = change.changed_by ? ` by ${change.changed_by.display_name || change.changed_by.username}` : "";
  return `Last change: ${subject} from ${describeValue(change.old_value, isColumn)} to ${describeValue(change.new_value, isColumn)}${who}, ${formatDate(change.changed_at)}.`;
}

/** A column's saved settings as the strings and flags the forms edit. */
export function savedColumnStaleness(column: Pick<Column, "staleness_threshold_days" | "never_stale">): { days: string; never: boolean } {
  return { days: column.staleness_threshold_days?.toString() ?? "", never: column.never_stale ?? false };
}

/** The first server validation message for `field` in a DRF 400, or null. */
export function fieldMessage(err: unknown, field: string): string | null {
  const data = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (data?.status !== 400 || typeof data.data !== "object" || data.data === null) return null;
  const value = (data.data as Record<string, unknown>)[field];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" ? first : null;
}

export interface StalenessDraft {
  /** The board default as typed; absent while unedited. */
  board?: string;
  /** Edited columns only, so another admin's change to the rest still shows. */
  columns: Record<number, { days: string; never: boolean; base: { days: string; never: boolean } }>;
}

export const EMPTY_STALENESS_DRAFT: StalenessDraft = { columns: {} };

export const daysText = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** True while the draft holds a threshold edit that differs from what the board saved (#3056: closing asks first). */
export function isStalenessDraftDirty(draft: StalenessDraft, savedBoardDays: number | undefined): boolean {
  if (draft.board !== undefined && draft.board.trim() !== String(boardStaleDays(savedBoardDays ?? 14))) return true;
  return Object.values(draft.columns).some((v) => v.never !== v.base.never || v.days.trim() !== v.base.days);
}

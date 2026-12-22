import type { Column } from "../types";

/**
 * The one place the frontend reads a column's staleness threshold (#2913).
 *
 * The server resolves the rule (`boards.services.staleness`: never-stale, then
 * the column's days, then the board default; done columns are never stale)
 * and sends the answer as `effective_staleness_threshold_days`. Every UI
 * consumer reads it through here, so none re-derives the rule and drifts from
 * the server.
 *
 * Returns days, or `null` when cards in the column never go stale. A payload
 * from before the field existed (a cached or pre-1.3 response) falls back to
 * the old rule: the board default, and never stale in a done column.
 */
export function effectiveStaleDays(
  column: Pick<Column, "is_done" | "effective_staleness_threshold_days">,
  boardStalenessDays: number,
): number | null {
  if (column.effective_staleness_threshold_days !== undefined) {
    return column.effective_staleness_threshold_days;
  }
  return column.is_done ? null : boardStalenessDays;
}

/** Where a column's number comes from, in words. Never-stale is also set on the column. */
export function staleSourceLabel(source: Column["staleness_source"]): string {
  return source === "column" || source === "never" ? "set on this column" : "board default";
}

/**
 * The one wording of the stale fact (#3177), shared by the column header pill (tooltip, popover
 * title, accessible name), the card's aging tooltip and the opened card's Status row, so the
 * three never differ. It leads with what happened to the card ("Cards go stale after 14 days without movement"), not
 * with threshold jargon; the source follows in `staleSummary`, and the full number-and-source
 * explanation sits behind "Why is this stale?". `limit` is days, `null` = never stale.
 * - `rule`: the column's rule; `stale`: a card past it; `fresh`: a card not there yet.
 */
export type StaleState = "rule" | "stale" | "fresh";

export function staleFact(limit: number | null, state: StaleState = "rule"): string {
  if (limit === null) return "Never goes stale";
  const span = `${limit} ${limit === 1 ? "day" : "days"}`;
  if (state === "stale") return `Stale after ${span} without movement`;
  if (state === "fresh") return `Goes stale after ${span} without movement`;
  return `Cards go stale after ${span} without movement`;
}

/** `staleFact` plus where the number comes from: "Cards go stale after 14 days without movement (set on this column)". */
export function staleSummary(limit: number | null, source: Column["staleness_source"], state: StaleState = "rule"): string {
  return `${staleFact(limit, state)} (${staleSourceLabel(source)})`;
}

/**
 * The reader wording (#3194): what a viewer who cannot configure columns sees on the card tooltip
 * and the opened card's Status row. The fact first, in whole days (rounded down), with no
 * threshold and no source; those sit behind "Why is this stale?". `daysIn` is the
 * card's age in its column. A never-stale column reads the same way (days in the column); "Never goes stale" sits behind "Why is this stale?".
 */
export function staleReaderFact(daysIn: number, columnName: string, _limit: number | null, stale: boolean): string {
  const span = `${Math.floor(daysIn)} ${Math.floor(daysIn) === 1 ? "day" : "days"} in ${columnName}`;
  return stale ? `Stale: ${span}` : span;
}

/** A saved board default as the server applies it: a 0 stored before 1.3 reads
 *  back as 0 and counts as 1 (`board_stale_days`, #3022). */
export function boardStaleDays(stored: number): number {
  return Math.max(1, stored);
}

/**
 * Columns after the board default changed. A board PATCH or `board.updated`
 * carries no columns, so the ones following the board (`staleness_source`)
 * would otherwise keep the previous default until the next full read.
 */
export function withBoardStaleDays(columns: Column[], stored: number): Column[] {
  const days = boardStaleDays(stored);
  return columns.map((c) =>
    c.staleness_source === "board" && c.effective_staleness_threshold_days !== days
      ? { ...c, effective_staleness_threshold_days: days }
      : c,
  );
}

// ---- #3200 / #3195: the card face, "Why is this stale?", the admin pill and the other cues ----
// Every one of these strings is built here, so no surface hand-writes "Stale 14d", "Idle Nd" or
// "stale at Nd" and a divergence test can fail when one stops using the builder.

const daysWord = (n: number): string => `${n} ${n === 1 ? "day" : "days"}`;

/** The status line switches to the short card-face form below this many px (#3200). */
export const STALE_FACE_MIN_PX = 180;

/** Decided once from the card's width: `true` = use the short "Stale 14d" form. 0 = unknown, long form. */
export function staleFaceIsShort(availablePx: number): boolean {
  return availablePx > 0 && availablePx < STALE_FACE_MIN_PX;
}

/** The card face, every role: "Stale: 14 days in Review" (whole days, rounded down); short form "Stale 14d". */
export function staleCardFace(ageDays: number, columnName: string | undefined, short = false): string {
  const d = Math.max(0, Math.floor(ageDays));
  if (short || !columnName) return `Stale ${d}d`;
  return `Stale: ${daysWord(d)} in ${columnName}`;
}

/** The exact age the popover shows ("14.2 days"), one decimal, rounded down so it never overstates. */
export function staleExactAge(ageDays: number): string {
  const tenths = Math.floor(Math.max(0, ageDays) * 10) / 10;
  return tenths === 1 ? "1 day" : `${Number.isInteger(tenths) ? tenths : tenths.toFixed(1)} days`;
}

/** When the clock started later than column entry: "since it was released from planned on Dec 3". */
export function staleReleasedClause(releasedOn: string | null | undefined): string {
  return releasedOn ? `since it was released from planned on ${releasedOn}` : "";
}

/** The clock-start sentence for the opened card's Status row (wrong "entered the column" for released cards). */
export function staleClockNote(releasedOn: string | null | undefined): string {
  return releasedOn ? `Age counts from when it was released from planned on ${releasedOn}.` : "Age counts from when the card entered the column.";
}

const STALE_CLOCK_RELEASE_CASE = "or since it was released from planned, if that was later";

/** Settings hint for one column (#3221): the clock start, including release from planned, and what never restarts it. */
export function staleClockColumnNote(): string {
  return `Counts the days since a card entered this column, ${STALE_CLOCK_RELEASE_CASE}. Moving between swimlanes doesn't restart it.`;
}

/** Column-header popover sentence (#3221): the clock start, including release from planned, and what never restarts it. */
export function staleClockPopoverNote(columnName: string): string {
  return `The clock starts when a card enters ${columnName}, ${STALE_CLOCK_RELEASE_CASE}. Moving it to another swimlane or sub-column doesn't restart it.`;
}

/** Board-settings hint (#3221): the same clock start, worded for the whole board. */
export function staleClockBoardNote(): string {
  return `A card is stale once it has been in its column this long. The clock counts from when a card entered the column, ${STALE_CLOCK_RELEASE_CASE}; moving between swimlanes doesn't restart it. A card waiting until a date isn't stale before it, unless a blocking relation blocks it.`;
}

export interface StaleWhyInput {
  ageDays: number;
  columnName: string;
  limit: number | null;
  source: Column["staleness_source"];
  /** Formatted date when the clock started at release from planned, else null. */
  releasedOn?: string | null;
}

/** The reader's popover text: exact age, the rule, the source (never a person), what does not restart the clock. */
export function staleWhyReader({ ageDays, columnName, limit, source, releasedOn }: StaleWhyInput): string {
  const released = staleReleasedClause(releasedOn);
  const age = `This card has been in ${columnName} for ${staleExactAge(ageDays)}${released ? ` (${released})` : ""}.`;
  const rule = limit === null
    ? `Cards in ${columnName} never go stale.`
    : `Cards in ${columnName} are marked stale after ${daysWord(limit)}. This limit is ${staleSourceLabel(source)}.`;
  return `${age} ${rule} Moving it to another swimlane or sub-column doesn't restart the clock.`;
}

/** The admin text, shared by the popover, the tooltip and the opened card: "14.2 days in Review, stale after 14 days", then the source. */
export function staleWhyAdmin({ ageDays, columnName, limit, source, releasedOn }: StaleWhyInput): string {
  const released = staleReleasedClause(releasedOn);
  const head = `${staleExactAge(ageDays)} in ${columnName}${released ? ` (${released})` : ""}`;
  return limit === null ? `${head}, never goes stale (${staleSourceLabel(source)})` : `${head}, stale after ${daysWord(limit)} (${staleSourceLabel(source)})`;
}

/** The admin header pill (visible title and accessible name): the threshold plus the count, never "Stale 14d". */
export function staleHeaderPill(limit: number | null, staleCount?: number): string {
  if (limit === null) return "Never goes stale";
  const base = `Stale after ${daysWord(limit)}`;
  return staleCount === undefined ? base : `${base} · ${staleCount} stale ${staleCount === 1 ? "card" : "cards"}`;
}

/** The aging cue's accessible name (#3195): the full stale string; the warning rung is not yet stale. */
export function staleCueLabel(stale: boolean, idleDays: number, columnName?: string): string {
  if (stale) return staleCardFace(idleDays, columnName);
  return columnName ? `${daysWord(Math.floor(idleDays))} in ${columnName}, approaching stale` : `${daysWord(Math.floor(idleDays))} idle, approaching stale`;
}

/** Home / Needs attention reason (#3195): time in the column against that column's own limit. */
export function staleAttentionReason(ageText: string, columnName: string, limitText: string): string {
  return `${ageText} in ${columnName}, stale after ${limitText}`;
}

/** The flow dwell table's per-column limit cell (#3195). */
export function staleLimitShort(limit: number | null): string {
  return limit === null ? "Never stale" : `Stale ${limit}d`;
}

/** The card tooltip's no-column fallback (#3195): idle time, then the rule through the shared sentence. */
export function staleIdleAge(idleDays: number): string {
  return `Idle ${idleDays}d`;
}

/** The no-column tooltip's rule part (#3195): "stale at 14d". */
export function staleAtLimit(limitDays: number): string {
  return `stale at ${limitDays}d`;
}

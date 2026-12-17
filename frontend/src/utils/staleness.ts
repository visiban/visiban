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
 * threshold and no source; those sit behind "Why is this stale?" (`staleWhy`). `daysIn` is the
 * card's age in its column. A never-stale column reads the same way (days in the column); "Never goes stale" sits behind "Why is this stale?".
 */
export function staleReaderFact(daysIn: number, columnName: string, _limit: number | null, stale: boolean): string {
  const span = `${Math.floor(daysIn)} ${Math.floor(daysIn) === 1 ? "day" : "days"} in ${columnName}`;
  return stale ? `Stale: ${span}` : span;
}

/** The threshold and its source, for the reader's "Why is this stale?" detail (never a person). */
export function staleWhy(limit: number | null, source: Column["staleness_source"]): string {
  return staleSummary(limit, source, "rule");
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

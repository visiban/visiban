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

/** Where a column's number comes from, in words ("custom threshold" / "board default"). */
export function staleSourceLabel(source: Column["staleness_source"]): string {
  return source === "column" ? "custom threshold" : "board default";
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

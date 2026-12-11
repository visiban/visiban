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

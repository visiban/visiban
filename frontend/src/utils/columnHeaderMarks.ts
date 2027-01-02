import type { Column } from "../types";
import { entryMode } from "./entryRequirements";

/** What an expanded column header draws besides its dot, name, count and "+". */
export interface ColumnHeaderMarks {
  /** The stale-threshold pill (#2913): a column with its own number, or one that never goes stale. */
  stalePill: boolean;
  /** The entry-requirement marker: the bare rule, or the unmet count (#3652). */
  entryMarker: boolean;
  /** Any mark at all: under a coarse pointer the header draws a second line for them (#3659). */
  any: boolean;
}

/**
 * Which marks a column header shows (#3174 quiet defaults: the pill and the bare marker need `rulesShown`, an
 * admin or Show column rules; a marker with unmet cards, the stale count and the commitment glyph are everyone's).
 * One rule with two callers that must agree: ColumnHeader draws the marks, and BoardView sizes the board's
 * fixed-height header row for the line they take on a touch screen.
 */
export function columnHeaderMarks(
  column: Pick<Column, "staleness_source" | "entry_enforcement" | "entry_requirements">,
  state: { rulesShown: boolean; entryUnmet: number; hasStaleCount: boolean; isCommitmentPoint: boolean },
): ColumnHeaderMarks {
  const stalePill = state.rulesShown && (column.staleness_source === "column" || column.staleness_source === "never");
  const entryMarker = entryMode(column) !== null && (state.rulesShown || state.entryUnmet > 0);
  return { stalePill, entryMarker, any: stalePill || entryMarker || state.hasStaleCount || state.isCommitmentPoint };
}

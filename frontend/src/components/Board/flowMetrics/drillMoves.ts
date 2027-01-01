/** How the flow drill-down drawer names a card's moves (#2753), from card timeline entries (#2365). */
import type { CardGateTransition, Column } from "../../../types";
import { gateTransitionLabel } from "../../../utils/cardTimelineLabels";

/** The fields of a timeline `move` entry's `data` the drawer reads (#2753). */
export interface MoveData {
  from_column?: number | null;
  from_column_name?: string;
  to_column?: number | null;
  to_column_name?: string;
  movement_type?: string;
  from_gates_passed?: number | null;
  to_gates_passed?: number | null;
  to_sub_column_name?: string | null;
}

/** The fields of a timeline `gate` entry's `data` (a `CardGateTransition`) the drawer reads. */
export interface GateData {
  column?: number | null;
  column_name?: string;
  sub_column_name?: string;
  kind?: "pass" | "reopen";
  from_index?: number;
  to_index?: number;
  cause?: CardGateTransition["cause"];
}

/** Board columns as the drawer reads them, for a split stage's work and wait line. */
export type StageColumns = Partial<Pick<Column, "id" | "sub_columns">>[];

/**
 * A sub-column the record has no name for, by the position it had when the move was written (#3713).
 * Today's sub-column at that position may be another one, after a reorder, rename or removal.
 */
const numbered = (index: number | undefined) =>
  index === undefined ? "a sub-column" : `sub-column ${index + 1}`;

/**
 * "Build · Review" when the move landed in a split stage, else the column's name. The sub-column is
 * the one the move recorded (#3709); a move without the name shows its position, as
 * `movementGateNote` does, since today's sub-column there may be another one.
 */
function landing(name: string, data: MoveData) {
  if (data.to_sub_column_name) return `${name} · ${data.to_sub_column_name}`;
  const gates = data.to_gates_passed;
  if (gates === null || gates === undefined) return name;
  return `${name} · ${numbered(gates)}`;
}

/** The arrow line for a `move` entry: "Up next → Build · Doing". */
export function moveText(data: MoveData) {
  const to = data.to_column_name || "a deleted column";
  if (data.movement_type === "archived") return `Archived in ${to}`;
  if (data.movement_type === "unarchived") return `Restored in ${to}`;
  if (!data.from_column_name) return `Created in ${landing(to, data)}`;
  if (data.from_column_name === data.to_column_name) return `Changed swimlane in ${to}`;
  return `${data.from_column_name} → ${landing(to, data)}`;
}

/**
 * The sub-columns a move skipped as it landed past them (#2753): "via sub-column 1, sub-column 2,
 * no time spent there". Numbered because the move records no name for them (#3713). Null when it
 * landed in the first sub-column or outside a split stage, and on a swimlane change: that records
 * the card's gate too, but the card skipped nothing.
 */
export function skippedText(data: MoveData) {
  const gates = data.to_gates_passed ?? 0;
  if (data.from_column_name && data.from_column_name === data.to_column_name) return null;
  if (gates <= 0 || data.movement_type === "archived" || data.movement_type === "unarchived") return null;
  const skipped = Array.from({ length: gates }, (_, i) => numbered(i));
  return `via ${skipped.join(", ")}, no time spent there`;
}

/**
 * The chevron line for a `gate` entry: "sub-column 1 › Review, within Build", or "sent back" for a
 * reopen. Only the sub-column entered has a recorded name.
 *
 * A stage-settings remap is no one's move, and its "from" number belongs to the old layout, so it
 * reads as card history words it (#3720): "Now in Review in Build (column edited)".
 */
export function gateText(data: GateData) {
  if (data.cause === "stage_edited") return gateTransitionLabel(data as CardGateTransition);
  const to = data.sub_column_name || numbered(data.to_index);
  const within = data.column_name ? `, within ${data.column_name}` : "";
  const from = numbered(data.from_index);
  return data.kind === "reopen" ? `Sent back: ${from} › ${to}${within}` : `${from} › ${to}${within}`;
}

/** Most moves one card's drawer lists; the timeline is paged, and older moves past this are named, not shown. */
export const TRANSITION_LIMIT = 100;

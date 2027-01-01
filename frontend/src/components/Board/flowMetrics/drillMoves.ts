/** How the flow drill-down drawer names a card's moves (#2753), from card timeline entries (#2365). */
import type { Column } from "../../../types";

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
}

/** Board columns as the drawer reads them: by id, for a split stage's sub-column names. */
export type StageColumns = Partial<Pick<Column, "id" | "sub_columns">>[];

const subNames = (columns: StageColumns, columnId: number | null | undefined) =>
  (columns.find((c) => c.id === columnId)?.sub_columns ?? []).map((sub) => sub.name);

/**
 * "Build · Review" when the move landed in a split stage, else the column's name. The sub-column is
 * the one the move recorded (#3709); a move without the name shows its position, as
 * `movementGateNote` does, since today's sub-column there may be another one.
 */
function landing(name: string, data: MoveData) {
  if (data.to_sub_column_name) return `${name} · ${data.to_sub_column_name}`;
  const gates = data.to_gates_passed;
  if (gates === null || gates === undefined) return name;
  return `${name} · sub-column ${gates + 1}`;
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
 * The sub-columns a move skipped as it landed past them (#2753): "via Doing, Review, no time spent
 * there". Null when it landed in the first sub-column or outside a split stage, and on a swimlane
 * change: that records the card's gate too, but the card skipped nothing. A move with no recorded
 * sub-column (#3709) numbers them. Null when the recorded one is no longer at that position: today's
 * names before it may be others.
 */
export function skippedText(data: MoveData, columns: StageColumns = []) {
  const gates = data.to_gates_passed ?? 0;
  if (data.from_column_name && data.from_column_name === data.to_column_name) return null;
  if (gates <= 0 || data.movement_type === "archived" || data.movement_type === "unarchived") return null;
  let skipped = Array.from({ length: gates }, (_, i) => `sub-column ${i + 1}`);
  if (data.to_sub_column_name) {
    const subs = subNames(columns, data.to_column);
    if (subs[gates] !== data.to_sub_column_name) return null;
    skipped = subs.slice(0, gates);
  }
  return `via ${skipped.join(", ")}, no time spent there`;
}

/** The chevron line for a `gate` entry: "Doing › Review, within Build", or "sent back" for a reopen. */
export function gateText(data: GateData, columns: StageColumns = []) {
  const subs = subNames(columns, data.column);
  const name = (index: number | undefined) =>
    (index !== undefined && subs[index]) || (index !== undefined ? `sub-column ${index + 1}` : "a sub-column");
  const to = data.sub_column_name || name(data.to_index);
  const within = data.column_name ? `, within ${data.column_name}` : "";
  const from = name(data.from_index);
  return data.kind === "reopen" ? `Sent back: ${from} › ${to}${within}` : `${from} › ${to}${within}`;
}

/** Most moves one card's drawer lists; the timeline is paged, and older moves past this are named, not shown. */
export const TRANSITION_LIMIT = 100;

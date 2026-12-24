import type { Card, CardMovement, Column, CustomFieldDefinition, Swimlane } from "../types";
import { movementEntryNote } from "./cardTimelineLabels";
import { getTrackStates, isDimensionField, movementGateNote } from "./stages";

/**
 * Pure derivations for the card peek sheet (#2273). Kept out of the component
 * so the status strip and the field rows are testable alone.
 */

export interface PeekStatusStrip {
  previous: Column | null;
  current: Column | null;
  next: Column | null;
}

/** Previous, current and next stage by board order. Plain columns only (sub-columns: #1102). */
export function buildStatusStrip(card: Card, columns: Column[]): PeekStatusStrip {
  const ordered = [...columns].sort((a, b) => a.position - b.position);
  const i = ordered.findIndex((c) => c.id === card.column);
  if (i === -1) return { previous: null, current: null, next: null };
  return { previous: ordered[i - 1] ?? null, current: ordered[i], next: ordered[i + 1] ?? null };
}

/** One track's state on a card (#1920). `done` is the UI word for the API's `satisfied`. */
export interface PeekTrackState {
  id: number;
  name: string;
  state: "done" | "open" | "not_applicable";
  /** The state comes from the swimlane's not-applicable mark (#2278): shown as "for this swimlane". */
  fromLane?: boolean;
  /** Open with no value: shown as "Not set" (#2974). */
  notSet?: boolean;
}

/**
 * Per-card track states for the peek (#2273 seam, fed by #1920/#1921): the
 * card's stage tracks, resolved from its dimension values and the lane's
 * not-applicable marks. A plain column with no tracks gives no rows.
 */
export function getCardTrackStates(
  card: Card,
  column?: Column | null,
  swimlane?: Swimlane | null,
  definitions?: CustomFieldDefinition[],
): PeekTrackState[] {
  return getTrackStates(card, column, swimlane, definitions).map(({ id, name, state, fromLane, notSet }) => ({ id, name, state, fromLane, ...(notSet ? { notSet } : {}) }));
}

export interface PeekFieldRow {
  definition: CustomFieldDefinition;
  /** The stored value, or null when the card has none (rendered "Not set"). */
  value: string | null;
}

/**
 * Every custom field in board order; empty or absent values come back null.
 * Dimension fields (#1921) are shown as tracks, so they are left out here.
 */
export function buildFieldRows(card: Card, definitions: CustomFieldDefinition[]): PeekFieldRow[] {
  return definitions.filter((d) => !isDimensionField(d))
    .sort((a, b) => a.position - b.position)
    .map((definition) => {
      const v = card.custom_field_values.find((x) => x.field_definition === definition.id)?.value;
      return { definition, value: v === undefined || v === "" ? null : v };
    });
}

/** "2 of 8 pinned to the card". */
export function pinnedNote(definitions: CustomFieldDefinition[]): string {
  // Dimensions pin from their own pool as state chips (#1922), not as value
  // chips, so they count on neither side of this note.
  const fields = definitions.filter((d) => !isDimensionField(d));
  const pinned = fields.filter((d) => d.show_on_card).length;
  return `${pinned} of ${fields.length} pinned to the card`;
}

/** One history line: "Qualified to Discovery", "Created in Prospect", "Archived". */
export function describeMovement(m: CardMovement): string {
  if (m.movement_type === "archived") return "Archived";
  if (m.movement_type === "unarchived") return "Restored";
  if (!m.from_column_name && !m.from_column) return `Created in ${m.to_column_name || "a deleted column"}`;
  if (m.from_column === m.to_column && m.from_swimlane !== m.to_swimlane) {
    return `Moved to ${m.to_swimlane_name || "another lane"}`;
  }
  const base = `${m.from_column_name || "?"} to ${m.to_column_name || "?"}`;
  const notes = [movementGateNote(m), movementEntryNote(m)].filter(Boolean);
  return notes.length ? `${base}, ${notes.join(", ")}` : base;
}

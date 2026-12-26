import type { Column, Swimlane } from "../types";

/*
 * Where the Add Column dialog puts the new column (#3527). A chosen spot is remembered as a "trail": the ids of
 * the columns left of it when it was chosen ([] is the start). It follows the neighbor column, not the index, so
 * another user's adds, deletes and reorders do not move it.
 */

/** The default spot: just before the trailing run of done columns. */
export function defaultColumnIndex(columns: readonly Pick<Column, "is_done">[]): number {
  let at = columns.length;
  while (at > 0 && columns[at - 1].is_done) at -= 1;
  return at;
}

/** The index a trail means now: after its nearest column that still exists, else the start. */
export function placementIndex(columns: readonly Pick<Column, "id">[], trail: readonly number[]): number {
  const ids = columns.map((c) => c.id);
  for (let i = trail.length - 1; i >= 0; i -= 1) {
    const found = ids.indexOf(trail[i]);
    if (found !== -1) return found + 1;
  }
  return 0;
}

/** The Position select's options, in board order; none on a board with no columns. Values are "start" or a column id. */
export function columnPositionOptions(columns: readonly Pick<Column, "id" | "name">[]): { value: string; label: string }[] {
  if (columns.length === 0) return [];
  return [
    { value: "start", label: "At the start" },
    ...columns.map((c, i) => ({
      value: String(c.id),
      label: i === columns.length - 1 ? `At the end, after “${c.name}”` : `After “${c.name}”`,
    })),
  ];
}

/**
 * The Add Swimlane dialog's line saying where the new lane will go (#3481). Pass the full `board.swimlanes` (the
 * saved board order, never the viewer's sorted or filtered one) and the index `handleSwimlaneAdded` splices at
 * (null appends). Null when the board has no lanes.
 */
export function newSwimlanePositionText(
  swimlanes: readonly Pick<Swimlane, "name">[],
  insertIndex: number | null,
): string | null {
  if (swimlanes.length === 0) return null;
  const at = insertIndex === null ? swimlanes.length : Math.min(Math.max(0, insertIndex), swimlanes.length);
  if (at === swimlanes.length) return `Goes at the end, after “${swimlanes[at - 1].name}”.`;
  if (at === 0) return `Goes at the start, before “${swimlanes[0].name}”.`;
  return `Goes between “${swimlanes[at - 1].name}” and “${swimlanes[at].name}”.`;
}

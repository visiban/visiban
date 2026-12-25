import type { Column, Swimlane } from "../types";

/**
 * The Add Column dialog's line saying where the new column will go (#3477).
 *
 * `insertIndex` is the index the insert itself uses (null appends), so the text
 * always says where the column lands now, even after another user adds, deletes
 * or reorders columns mid-session. It is clamped the way `slice(0, at)` treats
 * it at the end of the list. Neighbors come from the full `board.columns`:
 * hidden and collapsed columns are drawn as stubs and count. Null when the
 * board has no columns, so there is nothing to place the new one against.
 */
export function newColumnPositionText(
  columns: readonly Pick<Column, "name">[],
  insertIndex: number | null,
): string | null {
  if (columns.length === 0) return null;
  const at = insertIndex === null ? columns.length : Math.min(Math.max(0, insertIndex), columns.length);
  if (at === columns.length) return `Goes at the end, after “${columns[at - 1].name}”.`;
  if (at === 0) return `Goes at the start, before “${columns[0].name}”.`;
  return `Goes between “${columns[at - 1].name}” and “${columns[at].name}”.`;
}

/**
 * The Add Swimlane dialog's line (#3481): the same rule over lanes. Pass the full `board.swimlanes` (the saved
 * board order, never the viewer's sorted or filtered one) and the index `handleSwimlaneAdded` splices at.
 */
export const newSwimlanePositionText: (swimlanes: readonly Pick<Swimlane, "name">[], insertIndex: number | null) => string | null = newColumnPositionText;

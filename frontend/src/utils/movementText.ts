import type { CardMovement } from "../types";

/**
 * The one reading of a CardMovement row as words (#3674), shared by the card's
 * History timeline, the Last activity line, board History, the board activity
 * drawer and the child board preview.
 *
 * Why it never trusts a null column id alone: deleting a column or swimlane
 * nulls the foreign key (SET_NULL) but keeps the `*_name` and `*_uid` copies
 * written with the row. A creation is the row the server wrote with no origin
 * at all. Archive and restore rows name the same column at both ends, so
 * `movement_type` decides those.
 */

export type MovementKind = "created" | "archived" | "restored" | "lane" | "move";

export type MovementLike = Partial<
  Pick<
    CardMovement,
    | "movement_type"
    | "from_column" | "from_column_name" | "from_column_uid"
    | "to_column" | "to_column_name" | "to_column_uid"
    | "from_swimlane" | "from_swimlane_name" | "from_swimlane_uid"
    | "to_swimlane" | "to_swimlane_name" | "to_swimlane_uid"
  >
>;

/** Whether both ends of a move name the same column or swimlane, deleted ones included. */
function sameEnd(
  fromUid: string | undefined, toUid: string | undefined,
  fromId: number | null | undefined, toId: number | null | undefined,
  fromName: string | undefined, toName: string | undefined,
): boolean {
  if (fromUid && toUid) return fromUid === toUid;
  if ((fromId ?? null) !== null || (toId ?? null) !== null) return fromId === toId;
  return (fromName ?? "") === (toName ?? "");
}

export function movementKind(m: MovementLike): MovementKind {
  if (m.movement_type === "archived") return "archived";
  if (m.movement_type === "unarchived") return "restored";
  if ((m.from_column ?? null) === null && !m.from_column_name && !m.from_column_uid) return "created";
  const sameColumn = sameEnd(m.from_column_uid, m.to_column_uid, m.from_column, m.to_column, m.from_column_name, m.to_column_name);
  const sameLane = sameEnd(m.from_swimlane_uid, m.to_swimlane_uid, m.from_swimlane, m.to_swimlane, m.from_swimlane_name, m.to_swimlane_name);
  return sameColumn && !sameLane ? "lane" : "move";
}

export interface MovementWording {
  kind: MovementKind;
  /** The origin and destination column names, never empty. */
  from: string;
  to: string;
  /** "A → B", "Created in B", "Archived", "Restored", or "Moved to {swimlane}". */
  text: string;
}

export function movementWording(m: MovementLike, separator = " → "): MovementWording {
  const kind = movementKind(m);
  const from = m.from_column_name || "a deleted column";
  const to = m.to_column_name || "a deleted column";
  const text =
    kind === "archived" ? "Archived"
    : kind === "restored" ? "Restored"
    : kind === "created" ? `Created in ${to}`
    : kind === "lane" ? `Moved to ${m.to_swimlane_name || "another lane"}`
    : `${from}${separator}${to}`;
  return { kind, from, to, text };
}

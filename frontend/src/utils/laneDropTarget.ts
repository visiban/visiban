import { ordinal } from "./laneSort";

/**
 * Where a lane drag would land, as the drop line and the commit both read it (#2885).
 *
 * Lanes are fixed rows during a drag (no shifting), so the target is "the slot of the lane under the
 * pointer": a lane dragged down lands after it, a lane dragged up lands before it. One helper feeds
 * the drop line, the live-region sentence and `handleDragEnd`, so what the user sees, hears and gets
 * cannot disagree.
 */
export interface LaneDropTarget {
  /** `swim:{id}` of the lane under the pointer; the commit moves the dragged lane to its slot. */
  overId: string;
  /** `before` when the dragged lane moves up, `after` when it moves down. */
  side: "before" | "after";
  /** 1-based position the dragged lane would take among the visible lanes. */
  ordinal: number;
  /** Visible lane count: the same denominator as the keyboard move announcement. */
  total: number;
  /** The lane the line is drawn above (the separator above it); null = the slot after the last lane. */
  beforeLaneId: number | null;
}

/** `swim:7` or `cell:3:7` (a cell can win closestCenter over a lane) -> `swim:7`; anything else null. */
export function laneIdOf(id: string | null | undefined): string | null {
  if (!id) return null;
  if (id.startsWith("swim:")) return id;
  if (id.startsWith("cell:")) {
    const lane = id.split(":")[2];
    return lane ? `swim:${lane}` : null;
  }
  return null;
}

/**
 * `visibleLanes` is the lanes as drawn (hidden lanes removed, any live order applied). Absent input
 * (no over, the dragged lane itself, a non-lane target, a lane that is not drawn) yields null: no
 * line, no commit.
 */
export function laneDropTarget(
  activeId: string,
  overId: string | null | undefined,
  visibleLanes: ReadonlyArray<{ id: number }>,
): LaneDropTarget | null {
  const over = laneIdOf(overId);
  if (!over || over === activeId) return null;
  const ids = visibleLanes.map((l) => `swim:${l.id}`);
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(over);
  if (from === -1 || to === -1) return null;
  const side = to < from ? "before" : "after";
  // The move the commit makes, on the lanes as drawn.
  const moved = [...ids];
  moved.splice(to, 0, ...moved.splice(from, 1));
  const beforeLaneId = side === "before" ? visibleLanes[to].id : (visibleLanes[to + 1]?.id ?? null);
  return { overId: over, side, ordinal: moved.indexOf(activeId) + 1, total: ids.length, beforeLaneId };
}

/** "Drop here: 2nd of 5": the drop line's label. */
export function laneDropLabel(t: LaneDropTarget): string {
  return `Drop here: ${ordinal(t.ordinal)} of ${t.total}`;
}

/** The live-region sentence for the same target. */
export function laneDropSentence(t: LaneDropTarget): string {
  return `${laneDropLabel(t)} lanes.`;
}

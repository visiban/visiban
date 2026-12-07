import type { Swimlane } from "../types";
import { ordinal, type LaneSort, type LaneSortOption } from "./laneSort";

/**
 * "Save as board order" (#2699): the preview rows, the card-filter line and the
 * Activity sentence. Pure so the dialog, the board and Activity read one rule.
 */

export interface BoardOrderPreviewRow {
  lane: Swimlane;
  /** 1-based place in the new order. */
  place: number;
  /** "Stays 2nd", "Up 1", "Down 1". */
  delta: string;
  stays: boolean;
  /** "Pinned", "Hidden by filter", "No [field]". */
  notes: string[];
}

/**
 * One row per lane in the order that will be saved, each saying how it moves in
 * words. `boardLanes` is the current board order; `ordered` is the order shown.
 */
export function boardOrderPreview(
  boardLanes: readonly Swimlane[],
  ordered: readonly Swimlane[],
  opts: { pins: readonly number[]; hiddenIds: ReadonlySet<number>; noValueIds: ReadonlySet<number>; fieldLabel?: string },
): BoardOrderPreviewRow[] {
  const before = new Map(boardLanes.map((l, i) => [l.id, i]));
  const pins = new Set(opts.pins);
  return ordered.map((lane, i) => {
    const was = before.get(lane.id) ?? i;
    const shift = was - i;
    const notes: string[] = [];
    if (pins.has(lane.id)) notes.push("Pinned");
    if (opts.hiddenIds.has(lane.id)) notes.push("Hidden by filter");
    if (opts.noValueIds.has(lane.id) && !pins.has(lane.id) && opts.fieldLabel) notes.push(`No ${opts.fieldLabel.toLowerCase()}`);
    return {
      lane,
      place: i + 1,
      delta: shift === 0 ? `Stays ${ordinal(i + 1)}` : shift > 0 ? `Up ${shift}` : `Down ${-shift}`,
      stays: shift === 0,
      notes,
    };
  });
}

/** Sort keys whose values come from the cards shown, so a card filter changes them (#2698). */
export function sortDependsOnCards(opt: LaneSortOption | undefined): boolean {
  return opt?.kind === "count" || opt?.kind === "sum";
}

/** The preview heading: "New board order · Priority, Critical → Low, then Name". */
export function boardOrderHeading(sort: LaneSort, options: readonly LaneSortOption[]): string {
  const main = options.find((o) => o.key === sort.key);
  if (!main) return "New board order";
  const thenBy = sort.thenBy ? options.find((o) => o.key === sort.thenBy) : undefined;
  return `New board order · ${main.label}, ${main.directions[sort.reverse ? 1 : 0]}${thenBy ? `, then ${thenBy.label}` : ""}`;
}

/**
 * The `sort_field` a saved sort records (#2886): the primary key's label, or null when the
 * primary or the "then by" key is an admin-only lane field. Activity then reads
 * "sorted by a field". The saved order itself is the same either way.
 */
export function recordedSortField(sort: LaneSort, options: readonly LaneSortOption[]): string | null {
  const main = options.find((o) => o.key === sort.key);
  const thenBy = sort.thenBy ? options.find((o) => o.key === sort.thenBy) : undefined;
  if (!main || main.adminOnly || thenBy?.adminOnly) return null;
  return main.label;
}

/** The `board_order` object of a `swimlane.reordered` frame (#2699). */
export interface BoardOrderEvent {
  reason: "sort" | "undo" | "restore" | "manual";
  sort_field: string | null;
  card_filters: string[];
  lanes_moved: number;
  previous_order: number[];
  /** The actor's name as stored when the event was written. */
  actor_name: string;
  /** The acting user's id; absent on rows written before it was added. */
  actor_id?: number | null;
}

/** The Activity sentence after the actor's name, per the copy deck. */
export function boardOrderActivityText(e: BoardOrderEvent): string {
  const moved = `${e.lanes_moved} ${e.lanes_moved === 1 ? "lane" : "lanes"} moved`;
  if (e.reason === "undo") return "undid a board order change.";
  if (e.reason === "restore") return `restored the previous board order: ${moved}.`;
  if (e.reason === "manual") return `changed the board order: ${moved}.`;
  const filters = e.card_filters.length ? `, counting cards matching ${e.card_filters.join(", ")}` : "";
  return `changed the board order: sorted by ${e.sort_field ?? "a field"}${filters}, ${moved}.`;
}

/**
 * The order "Restore previous board order" writes (#2699, canvas 3f): the
 * lanes of `previousOrder` that still exist, in that order, then the lanes
 * created since, in their current relative order. Lanes deleted since are
 * skipped. `current` is the board order now.
 */
export function restoredBoardOrder(previousOrder: readonly number[], current: readonly Swimlane[]): Swimlane[] {
  const byId = new Map(current.map((l) => [l.id, l]));
  const seen = new Set<number>();
  const out: Swimlane[] = [];
  for (const id of previousOrder) {
    const lane = byId.get(id);
    if (lane && !seen.has(id)) { out.push(lane); seen.add(id); }
  }
  for (const lane of current) if (!seen.has(lane.id)) out.push(lane);
  return out;
}

/**
 * Who a board-order change reaches (#2699): "1 member", "all 14 members", or "everyone" when the
 * member count is not known (a board read without its member list).
 */
export function boardOrderAudience(memberCount: number): string {
  if (memberCount === 1) return "1 member";
  if (memberCount > 1) return `all ${memberCount} members`;
  return "everyone";
}

/**
 * The body of a `409 board_order_changed` refusal (#2699), or null for any other error. `swimlanes`
 * is the board's current order, which the caller applies so the screen matches what is stored.
 */
export function boardOrderConflict(err: unknown): { changedBy: string | null; swimlanes: Swimlane[] | null } | null {
  const e = err as { isAxiosError?: boolean; response?: { status?: number; data?: unknown } } | null;
  if (!e?.isAxiosError || e.response?.status !== 409) return null;
  const body = (e.response.data ?? {}) as { changed_by?: string | null; swimlanes?: unknown };
  return { changedBy: body.changed_by ?? null, swimlanes: Array.isArray(body.swimlanes) ? (body.swimlanes as Swimlane[]) : null };
}

/** The toast when an Undo is refused because the board order changed after the save it would undo. */
export function undoConflictTitle(changedBy: string | null): string {
  return changedBy
    ? `Undo did not apply: ${changedBy} changed the board order since. The board shows ${changedBy}'s order.`
    : "Undo did not apply: another admin changed the board order since. The board shows their order.";
}

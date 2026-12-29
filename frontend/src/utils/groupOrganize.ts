import type { Group } from "../types";
import { moveTargetReason, topLevelReason } from "./groupParents";

/** Hold the grip this long before a drag starts (#3031 AC2), so a click or a scroll never lifts a group. */
export const HOLD_TO_DRAG_MS = 250;
/** A collapsed group under the pointer opens after this long (#3031 AC2); the same value as `duration-peek-delay`. */
export const HOVER_EXPAND_MS = 600;
export const TOP_LEVEL_DROP_ID = "top";
export const DROP_HERE = "Drop to move here";
/** Artboard 3's banner while Organize mode is on and nothing is lifted (#3248). */
export const ORGANIZE_BANNER = "Organize mode · you can create, move and restructure groups you administer";
export const TOP_LEVEL_ZONE = "Drop here to make it a top-level group";

/** The banner while a group is lifted; `levels` counts the group itself (`subtreeHeight`), shown only when it has subgroups. */
export function movingCaption(name: string, levels: number): string {
  const withSubgroups = levels > 1 ? ` (${levels} levels with its subgroups)` : "";
  return `Moving “${name}”${withSubgroups} · Esc cancels`;
}

/** The drag ghost's second line: the levels of subgroups that travel with the lifted group, or null for a leaf. */
export function ghostSubgroupsCaption(levels: number): string | null {
  return levels > 1 ? `+ ${levels - 1} ${levels - 1 === 1 ? "level" : "levels"} of subgroups` : null;
}

export const organizeHint = (singleKeys: boolean) =>
  `Hold the grip for 250 ms to lift a group, then drop it on its new parent. Or select a group and ${singleKeys ? "press M" : "choose Move…"}.`;

/**
 * Where a drop lands, or null when it does nothing (#3031). The same reasons
 * the rows show while dragging decide it, so a disabled target can never be
 * the destination; the server re-checks everything at move time.
 */
export function resolveDrop(moving: Group, overId: string | null, byId: ReadonlyMap<number, Group>, height: number): { parent: number | null } | null {
  if (overId === null) return null;
  if (overId === TOP_LEVEL_DROP_ID) return topLevelReason(moving, byId) === null ? { parent: null } : null;
  const target = byId.get(Number(overId));
  if (!target || moveTargetReason(target, moving, byId, height) !== null) return null;
  return { parent: target.id };
}


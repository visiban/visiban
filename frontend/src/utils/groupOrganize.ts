import type { Group } from "../types";
import { moveTargetReason } from "./groupParents";

/** Hold the grip this long before a drag starts (#3031 AC2), so a click or a scroll never lifts a group. */
export const HOLD_TO_DRAG_MS = 250;
/** A collapsed group under the pointer opens after this long (#3031 AC2); the same value as `duration-peek-delay`. */
export const HOVER_EXPAND_MS = 600;
export const TOP_LEVEL_DROP_ID = "top";
export const DROP_HERE = "Drop to move here";
export const ORGANIZE_HINT = "Hold the grip for 250 ms to lift a group, then drop it on its new parent. Esc cancels. Or select a group and press M.";

/**
 * Where a drop lands, or null when it does nothing (#3031). The same reasons
 * the rows show while dragging decide it, so a disabled target can never be
 * the destination; the server re-checks everything at move time.
 */
export function resolveDrop(moving: Group, overId: string | null, byId: ReadonlyMap<number, Group>, height: number): { parent: number | null } | null {
  if (overId === null) return null;
  if (overId === TOP_LEVEL_DROP_ID) return moving.parent === null ? null : { parent: null };
  const target = byId.get(Number(overId));
  if (!target || moveTargetReason(target, moving, byId, height) !== null) return null;
  return { parent: target.id };
}


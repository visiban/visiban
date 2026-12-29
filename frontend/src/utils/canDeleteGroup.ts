import type { Group } from "../types";
import { canDeleteBoard } from "./canDeleteBoard";
import { leaveAuthority, mayLeave, subtreeHoldsBoards } from "./groupParents";

/**
 * Who may delete a group (#2129). Offers the control to the group's owner or a
 * user holding `can_access_all_content`, the same owner-or-all-content rule as
 * boards, so it delegates to `canDeleteBoard` and the two cannot drift apart.
 * The server decides: `GroupViewSet.destroy` additionally requires the owner to
 * hold an admin membership on the group itself, and answers 403 otherwise (as
 * it does for a non-owner group admin). This only decides whether to offer the control.
 *
 * Deleting a subgroup also needs admin above it (#3605): `deleteBlockedAbove`
 * says why the viewer lacks that; pass whether it is null as `isAdminAbove`.
 */
export function canDeleteGroup(args: {
  ownerId: number | null | undefined;
  userId: number | null | undefined;
  /** `can_access_all_content` on the signed-in user. */
  hasAllContentAccess: boolean;
  /** The standing above this group that the delete needs; true for a top-level group. */
  isAdminAbove: boolean;
}): boolean {
  return canDeleteBoard(args) && (args.isAdminAbove || args.hasAllContentAccess);
}

/**
 * True while the groups above a subgroup are still loading, so whether the
 * viewer may delete it is not known yet: show neither the control nor a reason.
 * Once the load ends, parents that are missing block nothing (below).
 */
export function deleteStandingPending(group: Group, byId: ReadonlyMap<number, Group>, loading: boolean): boolean {
  return loading && group.parent !== null && leaveAuthority(group, null, byId) === undefined;
}

/**
 * Why the owner of a subgroup may not delete it (#3605), or null. The boards
 * of a deleted subtree become personal, so with boards in it the delete needs
 * admin on the top-level group; without, admin on any group above. Computed
 * from the loaded groups; while the parents are not in the list it blocks
 * nothing and the server's refusal is shown.
 */
export function deleteBlockedAbove(group: Group, groups: readonly Group[], byId: ReadonlyMap<number, Group>): string | null {
  if (group.parent === null) return null;
  if (!mayLeave(group, group.parent, byId)) {
    return "You own this subgroup, but deleting it also needs admin on a group above it.";
  }
  if (subtreeHoldsBoards(group, groups, byId) && !mayLeave(group, null, byId)) {
    const top = leaveAuthority(group, null, byId)?.name;
    return `You own this subgroup, but it or one of its subgroups holds boards, so deleting it also needs admin on ${top}. You can move the boards to a group above it first.`;
  }
  return null;
}

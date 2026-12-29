import type { Group } from "../types";

/**
 * Where a new group may be placed (#3030). The server is the authority; these
 * mirror its create rules so the pickers can say why a parent is unavailable:
 * `validate_parent` needs admin on the parent (the same predicate as
 * `can_place_boards`), and a new leaf sits at level chain length + 1, never
 * deeper than MAX_GROUP_LEVEL.
 */
export const MAX_GROUP_LEVEL = 6;

export const REASON_NOT_ADMIN = "Not an admin here";
export const REASON_TOO_DEEP = "Would exceed 6 levels";

/** Level of `group` in the full list: roots are 1. A parent missing from the list counts as a root, like the tree. */
export function groupLevel(group: Group, byId: ReadonlyMap<number, Group>): number {
  let level = 1;
  const seen = new Set<number>([group.id]);
  let cur = group.parent !== null ? byId.get(group.parent) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    level += 1;
    cur = cur.parent !== null ? byId.get(cur.parent) : undefined;
  }
  return level;
}

/** Why `parent` cannot take a new subgroup, or null. Admin is checked first, as the server does. */
export function createParentReason(parent: Group, byId: ReadonlyMap<number, Group>): string | null {
  if (parent.navigation_only || !parent.can_place_boards) return REASON_NOT_ADMIN;
  if (groupLevel(parent, byId) >= MAX_GROUP_LEVEL) return REASON_TOO_DEEP;
  return null;
}

/** Ancestors of `group`, root first, then the group itself. */
export function pathWithSelf(group: Group, byId: ReadonlyMap<number, Group>): Group[] {
  const path: Group[] = [group];
  const seen = new Set<number>([group.id]);
  let cur = group.parent !== null ? byId.get(group.parent) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parent !== null ? byId.get(cur.parent) : undefined;
  }
  return path;
}

/** "Level 4 of 6", or "Level 6 of 6 · limit" at the bottom level. */
export function levelLabel(level: number): string {
  return level >= MAX_GROUP_LEVEL ? `Level ${MAX_GROUP_LEVEL} of ${MAX_GROUP_LEVEL} · limit` : `Level ${level} of ${MAX_GROUP_LEVEL}`;
}

export const REASON_SELF = "Can't move into itself";
export const REASON_INSIDE = "Inside the moving group";
export const REASON_ALREADY_PARENT = "Already its parent";

/** Levels in `group`'s subtree, the group itself included (1 for a leaf), from the loaded list. */
export function subtreeHeight(group: Group, groups: readonly Group[]): number {
  const children = new Map<number, Group[]>();
  for (const g of groups) if (g.parent !== null) children.set(g.parent, [...(children.get(g.parent) ?? []), g]);
  const walk = (g: Group, seen: Set<number>): number => {
    let best = 0;
    for (const c of children.get(g.id) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      best = Math.max(best, walk(c, seen));
    }
    return best + 1;
  };
  return walk(group, new Set([group.id]));
}

/** True when `candidate` is `group` or sits anywhere below it. */
export function isInside(candidate: Group, group: Group, byId: ReadonlyMap<number, Group>): boolean {
  const seen = new Set<number>();
  let cur: Group | undefined = candidate;
  while (cur && !seen.has(cur.id)) {
    if (cur.id === group.id) return true;
    seen.add(cur.id);
    cur = cur.parent !== null ? byId.get(cur.parent) : undefined;
  }
  return false;
}

/** Shown where the viewer administers what moves but not a group that stays above it (#3605). */
export const REASON_LEAVES_PARENTS = "Parent group admins only";
/** The same reason with the group whose admins decide, for a surface with no line that names it. */
export const leavesParentsReason = (authority: string) => `${REASON_LEAVES_PARENTS}: ${authority}`;

/**
 * The group whose admins decide whether something may go from `from` to
 * `destination` (#3605), mirroring the server's `user_may_end_group_access`:
 * the nearest group of `from`'s chain that is also the destination or above
 * it, or the top-level group when none is (`null`: a personal board, a group
 * made top level). Undefined when the loaded list does not reach the top of
 * the chain, so it cannot be told.
 */
export function leaveAuthority(from: Group, destination: number | null, byId: ReadonlyMap<number, Group>): Group | undefined {
  const path = pathWithSelf(from, byId);
  const target = destination === null ? undefined : byId.get(destination);
  const over = new Set(target ? pathWithSelf(target, byId).map((g) => g.id) : []);
  for (let i = path.length - 1; i >= 0; i--) if (over.has(path[i].id)) return path[i];
  return path[0].parent === null ? path[0] : undefined;
}

/** Whether the viewer has that standing. Unknown counts as yes: the server decides and its refusal is shown. */
export function mayLeave(from: Group, destination: number | null, byId: ReadonlyMap<number, Group>): boolean {
  const authority = leaveAuthority(from, destination, byId);
  return authority === undefined || (!authority.navigation_only && authority.can_place_boards === true);
}

/** `leavesParentsReason` for a move from `from` to `destination`, or null when the viewer may make it. */
function leaveReason(from: Group, destination: number | null, byId: ReadonlyMap<number, Group>): string | null {
  if (mayLeave(from, destination, byId)) return null;
  const authority = leaveAuthority(from, destination, byId);
  return authority ? leavesParentsReason(authority.name) : REASON_LEAVES_PARENTS;
}

/** Why `moving` cannot become a top-level group, or null. */
export function topLevelReason(moving: Group, byId: ReadonlyMap<number, Group>): string | null {
  if (moving.parent === null) return REASON_ALREADY_PARENT;
  return leaveReason(moving, null, byId);
}

/**
 * The group whose admins could undo moving `moving` under `target`, when the
 * viewer is not one of them; null when the viewer can undo it (#3605). An undo
 * is a move back, so the same rule decides it, from the new place in the tree.
 * At top level only a role on the group itself is left: a role inherited from
 * the old parents ends with the move. Unknown counts as able, as in `mayLeave`.
 */
export function undoAuthorityMissing(moving: Group, target: number | null, byId: ReadonlyMap<number, Group>): Group | null {
  if (target === null) {
    const role = moving.current_user_role;
    if (role === undefined || role === "site_admin") return null;
    return role === "admin" && !moving.current_user_role_source ? null : moving;
  }
  const moved: Group = { ...moving, parent: target };
  const after = new Map(byId).set(moved.id, moved);
  return mayLeave(moved, moving.parent, after) ? null : leaveAuthority(moved, moving.parent, after) ?? null;
}

/** True when `group` or a group below it holds a board, from the loaded list. */
export function subtreeHoldsBoards(group: Group, groups: readonly Group[], byId: ReadonlyMap<number, Group>): boolean {
  return group.board_count > 0 || groups.some((g) => g.board_count > 0 && isInside(g, group, byId));
}

/**
 * Why `moving` cannot move under `target`, or null (#3031). Computed from the
 * groups already loaded (architect review: no endpoint evaluates arbitrary
 * groups); the server re-checks every rule under its lock. Order matches the
 * artboard's reasons; admin comes from `can_place_boards`, the server's
 * `user_is_group_admin`.
 */
export function moveTargetReason(target: Group, moving: Group, byId: ReadonlyMap<number, Group>, height: number): string | null {
  if (target.id === moving.id) return REASON_SELF;
  if (isInside(target, moving, byId)) return REASON_INSIDE;
  if (target.id === moving.parent) return REASON_ALREADY_PARENT;
  if (target.navigation_only || !target.can_place_boards) return REASON_NOT_ADMIN;
  const leaves = leaveReason(moving, target.id, byId);
  if (leaves !== null) return leaves;
  if (groupLevel(target, byId) + height > MAX_GROUP_LEVEL) return REASON_TOO_DEEP;
  return null;
}

/**
 * Whether the viewer may move `group` at all: admin of its current parent chain, or of the group itself at top level (#3036).
 * Where it may go is per target (`moveTargetReason`, `topLevelReason`).
 * `hasAllContentAccess` is the viewer's `can_access_all_content`, the flag the server's admin rule reads (not `is_site_admin`).
 */
export function canMoveGroup(group: Group, byId: ReadonlyMap<number, Group>, hasAllContentAccess: boolean): boolean {
  if (hasAllContentAccess) return true;
  if (group.navigation_only) return false;
  if (group.parent === null) return group.current_user_role === "admin";
  const parent = byId.get(group.parent);
  return !!parent && !parent.navigation_only && !!parent.can_place_boards;
}

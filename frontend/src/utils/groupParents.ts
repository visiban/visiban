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
  if (groupLevel(target, byId) + height > MAX_GROUP_LEVEL) return REASON_TOO_DEEP;
  return null;
}

/**
 * Whether the viewer may move `group` at all: admin of its current parent chain, or of the group itself at top level (#3036).
 * `hasAllContentAccess` is the viewer's `can_access_all_content`, the flag the server's admin rule reads (not `is_site_admin`).
 */
export function canMoveGroup(group: Group, byId: ReadonlyMap<number, Group>, hasAllContentAccess: boolean): boolean {
  if (hasAllContentAccess) return true;
  if (group.navigation_only) return false;
  if (group.parent === null) return group.current_user_role === "admin";
  const parent = byId.get(group.parent);
  return !!parent && !parent.navigation_only && !!parent.can_place_boards;
}

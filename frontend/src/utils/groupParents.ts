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

import type { Group, HealthStatus } from "../types";

/**
 * Pure helpers behind the Groups browser (#3029): tree shape, search with
 * ancestors, filter chips and collapsed-parent rollups. Everything is computed
 * on the client from the full group list (`listAllGroups`), so chip counts
 * cover the whole tree and search can keep each match's ancestors visible.
 */

export type GroupChip = "all" | "starred" | "admin" | "at_risk" | "not_reviewed" | "empty";

export const GROUP_CHIPS: ReadonlyArray<{ key: GroupChip; label: string }> = [
  { key: "all", label: "All" },
  { key: "starred", label: "Starred" },
  { key: "admin", label: "I'm admin" },
  { key: "at_risk", label: "At risk / Off track" },
  { key: "not_reviewed", label: "Not reviewed 14d+" },
  { key: "empty", label: "Empty" },
];

/** Tree columns, px (design: never shrink). One place so header and rows agree. */
export const GROUP_TREE_COLUMNS = { health: 72, boards: 72, members: 88, role: 84, star: 32, indent: 20 } as const;

const DAY_MS = 86_400_000;
export const NOT_REVIEWED_DAYS = 14;

export interface BrowserNode {
  group: Group;
  depth: number;
  children: BrowserNode[];
}

/** Roots and children by `parent`, sorted by name. A parent missing from the list makes its child a root. */
export function buildBrowserTree(groups: Group[]): BrowserNode[] {
  const ids = new Set(groups.map((g) => g.id));
  const byParent = new Map<number | null, Group[]>();
  for (const g of groups) {
    const key = g.parent !== null && ids.has(g.parent) ? g.parent : null;
    const list = byParent.get(key) ?? [];
    list.push(g);
    byParent.set(key, list);
  }
  const seen = new Set<number>();
  const build = (parent: number | null, depth: number): BrowserNode[] =>
    (byParent.get(parent) ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((g) => !seen.has(g.id) && seen.add(g.id))
      .map((g) => ({ group: g, depth, children: build(g.id, depth + 1) }));
  return build(null, 0);
}

/** Ancestor names, root first (breadcrumb, ⌘K path). */
export function groupPath(group: Group, byId: Map<number, Group>): Group[] {
  const path: Group[] = [];
  const seen = new Set<number>();
  let cur = group.parent !== null ? byId.get(group.parent) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parent !== null ? byId.get(cur.parent) : undefined;
  }
  return path;
}

/**
 * "Not reviewed 14d+" (owner decision 2026-12-12): only a group that sets its
 * own status counts, when that status was last set or confirmed 14+ days ago
 * or never. An inherited status is reviewed at its source.
 */
export function isNotReviewed(group: Group, now: number = Date.now()): boolean {
  if (group.navigation_only || !group.health_status) return false;
  if (!group.health_status_changed_at) return true;
  return now - new Date(group.health_status_changed_at).getTime() >= NOT_REVIEWED_DAYS * DAY_MS;
}

export function matchesChip(group: Group, chip: GroupChip, now: number = Date.now()): boolean {
  switch (chip) {
    case "all":
      return true;
    case "starred":
      return group.is_starred;
    case "admin":
      return !group.navigation_only && group.can_place_boards;
    case "at_risk":
      return !group.navigation_only && (group.effective_health_status === "at_risk" || group.effective_health_status === "off_track");
    case "not_reviewed":
      return isNotReviewed(group, now);
    case "empty":
      // Owner decision: no boards and no subgroups; navigation-only rows never count.
      return !group.navigation_only && group.board_count === 0 && group.subgroup_count === 0;
  }
}

export function chipCounts(groups: Group[], now: number = Date.now()): Record<GroupChip, number> {
  const counts = { all: 0, starred: 0, admin: 0, at_risk: 0, not_reviewed: 0, empty: 0 } as Record<GroupChip, number>;
  for (const g of groups) for (const { key } of GROUP_CHIPS) if (matchesChip(g, key, now)) counts[key] += 1;
  return counts;
}

/** Case-insensitive substring match, as [start, end) or null. */
export function matchRange(name: string, query: string): [number, number] | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const i = name.toLowerCase().indexOf(q);
  return i < 0 ? null : [i, i + q.length];
}

export interface VisibleRow {
  node: BrowserNode;
  /** Shown only as the ancestor of a match: dimmed. */
  context: boolean;
  match: [number, number] | null;
  expanded: boolean;
  hasChildren: boolean;
}

/**
 * Rows to render, in order. With a query or a chip other than All, a row shows
 * when it matches both, or when it is an ancestor of one that does (shown
 * dimmed as context, and forced open). Without either, collapse state decides.
 */
export function visibleRows(
  tree: BrowserNode[],
  opts: { query: string; chip: GroupChip; collapsed: ReadonlySet<number>; now?: number },
): VisibleRow[] {
  const { query, chip, collapsed } = opts;
  const now = opts.now ?? Date.now();
  const filtering = query.trim() !== "" || chip !== "all";
  const rows: VisibleRow[] = [];
  const hits = (n: BrowserNode) => (query.trim() === "" || matchRange(n.group.name, query) !== null) && matchesChip(n.group, chip, now);
  const subtreeHit = new Map<number, boolean>();
  const anyHit = (n: BrowserNode): boolean => {
    const cached = subtreeHit.get(n.group.id);
    if (cached !== undefined) return cached;
    let r = hits(n);
    for (const c of n.children) r = anyHit(c) || r;
    subtreeHit.set(n.group.id, r);
    return r;
  };
  const walk = (nodes: BrowserNode[]) => {
    for (const n of nodes) {
      const hasChildren = n.children.length > 0;
      if (filtering) {
        if (!anyHit(n)) continue;
        const self = hits(n);
        const childHit = n.children.some((c) => anyHit(c));
        rows.push({ node: n, context: !self, match: matchRange(n.group.name, query), expanded: childHit, hasChildren });
        if (childHit) walk(n.children);
      } else {
        const expanded = hasChildren && !collapsed.has(n.group.id);
        rows.push({ node: n, context: false, match: null, expanded, hasChildren });
        if (expanded) walk(n.children);
      }
    }
  };
  walk(tree);
  return rows;
}

/** "N off track · N at risk below" for a collapsed parent; zero parts omitted, null when nothing is wrong. */
export function rollupBelow(node: BrowserNode): { off: number; risk: number; label: string } | null {
  let off = 0;
  let risk = 0;
  const walk = (nodes: BrowserNode[]) => {
    for (const c of nodes) {
      // Own statuses only: an inherited status repeats its source's.
      const own: HealthStatus | null = c.group.navigation_only ? null : c.group.health_status;
      if (own === "off_track") off += 1;
      if (own === "at_risk") risk += 1;
      walk(c.children);
    }
  };
  walk(node.children);
  if (off === 0 && risk === 0) return null;
  const parts = [off ? `${off} off track` : "", risk ? `${risk} at risk` : ""].filter(Boolean);
  return { off, risk, label: `${parts.join(" · ")} below` };
}

/** Deepest level in the tree, counting roots as 1 (footer: "deepest branch is N levels"). */
export function deepestLevel(tree: BrowserNode[]): number {
  let max = 0;
  const walk = (nodes: BrowserNode[]) => {
    for (const n of nodes) {
      max = Math.max(max, n.depth + 1);
      walk(n.children);
    }
  };
  walk(tree);
  return max;
}

// Row and panel copy helpers, kept out of the component files so Fast Refresh
// sees components-only modules.

/** The navigation-only tooltip and sr-only description (#3029). */
export function navigationOnlyTip(group: Group): string {
  return `Navigation only. You belong to a subgroup of ${group.name}, not to this group, so its boards, members and health stay hidden.`;
}

/** Admin chip for a tree row or panel: absent unless the viewer administers the group. */
export function adminBadgeFor(group: Group): { variant: "direct" | "inherited"; title: string } | null {
  if (group.navigation_only || !group.can_place_boards) return null;
  const role = group.current_user_role ?? null;
  const source = group.current_user_role_source ?? null;
  if (role === "site_admin") return { variant: "inherited", title: "Admin through site-wide access" };
  if (role === "admin" && source === null) return { variant: "direct", title: "Direct role" };
  if (role === "admin" && source) return { variant: "inherited", title: `Inherited from ${source.name}` };
  // Admin on an ancestor with a lower role here: the right still comes from above.
  return { variant: "inherited", title: "Inherited from a parent group" };
}

const ROLE_WORD: Record<string, string> = { admin: "Admin", member: "Member", collaborator: "Collaborator", viewer: "Viewer" };

/** "Admin · direct role", "Member · inherited from Acme Corp", "Admin through site-wide access" (#3029). */
export function accessLine(group: Group): string | null {
  const role = group.current_user_role ?? null;
  if (!role) return null;
  if (role === "site_admin") return "Admin · site-wide access";
  const source = group.current_user_role_source ?? null;
  return `${ROLE_WORD[role] ?? role} · ${source ? `inherited from ${source.name}` : "direct role"}`;
}

/** A ⌘K group result (#3029): the group, its ancestors root first, and whether only its description matched. */
export interface PaletteGroupMatch {
  group: Group;
  path: Group[];
  inDescription: boolean;
}

/**
 * Group results for the command palette (#3029). Name matches first, then
 * description-only matches; starred first within each, then by name.
 * Navigation-only groups are left out (owner decision 2026-12-12): the viewer
 * cannot open them, and their description is withheld anyway.
 */
export function paletteGroupMatches(groups: Group[], query: string, limit = 5): PaletteGroupMatch[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const scored: { match: PaletteGroupMatch; rank: number }[] = [];
  for (const group of groups) {
    if (group.navigation_only) continue;
    const inName = group.name.toLowerCase().includes(q);
    const inDescription = !inName && (group.description ?? "").toLowerCase().includes(q);
    if (!inName && !inDescription) continue;
    scored.push({ match: { group, path: groupPath(group, byId), inDescription }, rank: inName ? 0 : 1 });
  }
  scored.sort((a, b) =>
    a.rank - b.rank
    || Number(b.match.group.is_starred) - Number(a.match.group.is_starred)
    || a.match.group.name.localeCompare(b.match.group.name));
  return scored.slice(0, limit).map((s) => s.match);
}

/** A `?in=` / `?group=` value as a group the viewer can see, else null. */
export function resolveGroupParam(raw: string | null, byId: Map<number, Group>): Group | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? byId.get(n) ?? null : null;
}

/**
 * The URL position (`?group=` the open detail, `?in=` the level), shared by
 * the phone drill-down and the page so the two can never disagree: a `?group`
 * that does not resolve (deleted over the socket, no access) falls back to the level.
 */
export function resolveUrlPosition(params: URLSearchParams, byId: Map<number, Group>): { level: Group | null; detail: Group | null; current: Group | null } {
  const level = resolveGroupParam(params.get("in"), byId);
  const detail = resolveGroupParam(params.get("group"), byId);
  return { level, detail, current: detail ?? level };
}

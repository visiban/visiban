import type { FilterState } from "../components/Board/FilterBar";

/**
 * #2692 — the Filter panel's "Recent" rows and its group open state, in localStorage (decided 2026-11-27:
 * per user per board, never server-side, never across devices).
 *
 * Recent holds field-and-value filters ("Assignee: Laura Bennett"), so it carries member names' ids:
 * it is keyed by user (`board:{boardId}:user:{userId}:recent`) and wiped on sign-out
 * (`clearFilterRecentPrefs`), so people sharing a browser profile never see each other's values.
 * Every read is guarded and every write fails silently, like the other persisted preferences.
 */
export type RecentKind = "assignee" | "label" | "priority" | "cf";
export interface RecentEntry {
  kind: RecentKind;
  /** Custom field definition id, for `cf` only. */
  defId?: number;
  /** The raw value: a user or label id as text, a priority value, or a choice. */
  value: string;
}

/** Stored entries kept, newest first; the panel shows 3 after hiding active and stale ones. */
export const RECENT_STORED = 10;
export const RECENT_SHOWN = 3;
const RECENT_SUFFIX = ":recent";

export const recentKey = (boardId: number, userId: number) => `board:${boardId}:user:${userId}${RECENT_SUFFIX}`;
export const groupsKey = (boardId: number) => `board:${boardId}:filter-groups`;
export const entryKey = (e: RecentEntry) => `${e.kind}:${e.defId ?? ""}:${e.value}`;

function isEntry(x: unknown): x is RecentEntry {
  if (typeof x !== "object" || x === null) return false;
  const e = x as Record<string, unknown>;
  return (e.kind === "assignee" || e.kind === "label" || e.kind === "priority" || e.kind === "cf")
    && typeof e.value === "string" && (e.defId === undefined || typeof e.defId === "number");
}

export function loadRecent(boardId: number, userId: number | null | undefined): RecentEntry[] {
  if (userId == null) return [];
  try {
    const raw = localStorage.getItem(recentKey(boardId, userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, RECENT_STORED) : [];
  } catch {
    return [];
  }
}

function saveRecent(boardId: number, userId: number, entries: RecentEntry[]): void {
  try {
    localStorage.setItem(recentKey(boardId, userId), JSON.stringify(entries.slice(0, RECENT_STORED)));
  } catch {
    // Storage unavailable or full: Recent is a convenience; nothing to recover.
  }
}

/** Every value in `next` that `prev` did not have: what the user just applied. */
export function addedValues(prev: FilterState, next: FilterState): RecentEntry[] {
  const out: RecentEntry[] = [];
  for (const id of next.assigneeIds) if (!prev.assigneeIds.includes(id)) out.push({ kind: "assignee", value: String(id) });
  for (const id of next.labelIds) if (!prev.labelIds.includes(id)) out.push({ kind: "label", value: String(id) });
  for (const p of next.priorities) if (!prev.priorities.includes(p)) out.push({ kind: "priority", value: String(p) });
  for (const [defId, v] of Object.entries(next.customFields)) {
    if (v.kind !== "choice" && v.kind !== "multi_choice") continue;
    const before = prev.customFields[Number(defId)];
    const had = before && (before.kind === "choice" || before.kind === "multi_choice") ? before.values : [];
    for (const val of v.values) if (!had.includes(val)) out.push({ kind: "cf", defId: Number(defId), value: val });
  }
  return out;
}

/**
 * Put `added` first, drop duplicates, and prune what `isValid` rejects (a removed member, a deleted
 * label, a renamed choice) so a dead value never lingers in storage. Returns the stored list.
 */
export function recordRecent(boardId: number, userId: number | null | undefined, added: RecentEntry[], isValid: (e: RecentEntry) => boolean): RecentEntry[] {
  if (userId == null || added.length === 0) return loadRecent(boardId, userId);
  const seen = new Set<string>();
  const merged = [...added, ...loadRecent(boardId, userId)].filter((e) => {
    const k = entryKey(e);
    if (seen.has(k) || !isValid(e)) return false;
    seen.add(k);
    return true;
  });
  saveRecent(boardId, userId, merged);
  return merged.slice(0, RECENT_STORED);
}

/** The state after applying one Recent entry: its value is added to its field. */
export function applyRecent(filters: FilterState, e: RecentEntry): FilterState {
  switch (e.kind) {
    case "assignee": { const id = Number(e.value); return filters.assigneeIds.includes(id) ? filters : { ...filters, assigneeIds: [...filters.assigneeIds, id] }; }
    case "label": { const id = Number(e.value); return filters.labelIds.includes(id) ? filters : { ...filters, labelIds: [...filters.labelIds, id] }; }
    case "priority": return filters.priorities.includes(e.value as never) ? filters : { ...filters, priorities: [...filters.priorities, e.value as never] };
    case "cf": {
      const cur = filters.customFields[e.defId ?? -1];
      const values = cur && (cur.kind === "choice" || cur.kind === "multi_choice") ? cur.values : [];
      if (values.includes(e.value)) return filters;
      const kind = cur && cur.kind === "multi_choice" ? "multi_choice" : "choice";
      return { ...filters, customFields: { ...filters.customFields, [e.defId ?? -1]: { kind, values: [...values, e.value] } } };
    }
  }
}

/** True when the entry's value is already part of the active filters (its Recent row is then hidden). */
export function isRecentActive(filters: FilterState, e: RecentEntry): boolean {
  return applyRecent(filters, e) === filters;
}

/** Remove every filter Recent key (all boards, all users): called on sign-out and session expiry. */
export function clearFilterRecentPrefs(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null && k.startsWith("board:") && k.includes(":user:") && k.endsWith(RECENT_SUFFIX)) doomed.push(k);
    }
    doomed.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Nothing persisted to clear.
  }
}

export type GroupId = "card" | "lane" | "custom";

/** The groups the user opened or closed by hand on this board; absent keys follow the default. */
export function loadGroupState(boardId: number): Partial<Record<GroupId, boolean>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(groupsKey(boardId)) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Partial<Record<GroupId, boolean>> = {};
    for (const g of ["card", "lane", "custom"] as const) {
      const v = (parsed as Record<string, unknown>)[g];
      if (typeof v === "boolean") out[g] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveGroupState(boardId: number, state: Partial<Record<GroupId, boolean>>): void {
  try {
    localStorage.setItem(groupsKey(boardId), JSON.stringify(state));
  } catch {
    // Fails silently.
  }
}

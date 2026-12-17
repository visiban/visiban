import type { FilterState } from "../components/Board/FilterBar";
import { EMPTY_FILTER } from "../components/Board/FilterBar";
import { cardJoinDimensionCount } from "./filterCards";
import { isLaneFilterActive } from "./laneFilter";
import { isCustomFieldFilterActive } from "../components/Board/filterOptions";
import type { RecentEntry } from "./filterRecent";

/**
 * #3199 — upgrade-day seeding of the account's `advanced_filters_open`. Priority, Parent, Entry requirements,
 * custom fields, Sub-column, Track state and Lane filters moved behind Advanced, so a person whose saved filters or
 * Recent rows already use one of them should find Advanced open. Recents live in localStorage and are never sent
 * to the server, so the decision is made here and then stored on the account.
 */
const SEEDED_KEY = (userId: number) => `visiban:advanced-filters-seeded:${userId}`;

/**
 * True when a filter state narrows by a field that now sits in Advanced (or uses "Matching any").
 * Membership twin of ADVANCED_ORDER in FilterPanel.tsx: a new Advanced row must be added to both.
 */
export function filterUsesAdvancedField(f: Partial<FilterState>): boolean {
  return (f.priorities?.length ?? 0) > 0
    || f.parentFilter !== undefined
    || f.parentLaneFilter !== undefined
    || f.entryFilter !== undefined
    || (f.subColumnIds?.length ?? 0) > 0
    || (f.trackStates?.length ?? 0) > 0
    || isLaneFilterActive(f.laneFilter)
    || Object.values(f.customFields ?? {}).some((v) => isCustomFieldFilterActive(v))
    || // Same test as the panel, chip and "N active" count: "Or" with fewer than two filters has no effect.
    || (f.cardJoin === "or" && cardJoinDimensionCount({ ...EMPTY_FILTER, ...f }) >= 2);
}

/** True when a Recent row (every board, this user) is a Priority or custom-field value. */
export function recentUsesAdvancedField(userId: number): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k === null || !k.startsWith("board:") || !k.endsWith(`:user:${userId}:recent`)) continue;
      const parsed: unknown = JSON.parse(localStorage.getItem(k) ?? "[]");
      if (Array.isArray(parsed) && parsed.some((e: Partial<RecentEntry>) => e?.kind === "priority" || e?.kind === "cf")) return true;
    }
  } catch {
    // Unreadable storage: nothing to seed from.
  }
  return false;
}

/** Whether this account was already considered for seeding in this browser. */
export const advancedSeedDone = (userId: number): boolean => {
  try { return localStorage.getItem(SEEDED_KEY(userId)) === "1"; } catch { return true; }
};
export const markAdvancedSeedDone = (userId: number): void => {
  try { localStorage.setItem(SEEDED_KEY(userId), "1"); } catch { /* best effort */ }
};

/** The seeding decision: Advanced starts open when any saved filter or Recent row uses an Advanced field. */
export const shouldSeedAdvancedOpen = (userId: number, saved: Partial<FilterState>[]): boolean =>
  saved.some((f) => filterUsesAdvancedField(f)) || recentUsesAdvancedField(userId);

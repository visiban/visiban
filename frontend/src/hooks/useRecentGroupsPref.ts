import { useCallback, useEffect, useState } from "react";

// Per-user list of the groups opened most recently, newest first (#3029), for
// Home's Recent section. Ids only: names come from the live group list, so a
// rename or a revoked membership never shows a stale or forbidden name. Keyed
// by user id and wiped on logout and session expiry (clearRecentGroupsPrefs),
// the same shared-browser rule as useRecentBoardsPref (#1955).
const KEY_PREFIX = "user:prefs:recent-groups";
export const MAX_RECENT_GROUPS = 5;

type UserId = number | null | undefined;

const keyFor = (userId: number) => `${KEY_PREFIX}:${userId}`;

function load(userId: UserId): number[] {
  if (userId == null) return [];
  try {
    const raw = localStorage.getItem(keyFor(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

function save(userId: UserId, ids: number[]): void {
  if (userId == null) return;
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(ids));
  } catch {
    // Storage full or blocked: the list still applies for this visit.
  }
}

/** Removes every user's recent groups (logout, session expiry). */
export function clearRecentGroupsPrefs(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(`${KEY_PREFIX}:`)) localStorage.removeItem(k);
    }
  } catch {
    // Nothing to clear.
  }
}

export function useRecentGroupsPref(userId: UserId): {
  recentGroupIds: number[];
  recordVisit: (groupId: number) => void;
  pruneByIds: (validIds: ReadonlySet<number>) => void;
} {
  const [recentGroupIds, setRecentGroupIds] = useState<number[]>(() => load(userId));

  // Account switch within a mounted tree: never show the previous user's list.
  useEffect(() => {
    setRecentGroupIds(load(userId));
  }, [userId]);

  // Read and write storage outside the state updater, which React may call twice.
  const recordVisit = useCallback((groupId: number) => {
    const next = [groupId, ...load(userId).filter((id) => id !== groupId)].slice(0, MAX_RECENT_GROUPS);
    save(userId, next);
    setRecentGroupIds(next);
  }, [userId]);

  // Drop groups the user can no longer see (deleted, access revoked, or a
  // different instance's ids surviving a database reset).
  const pruneByIds = useCallback((validIds: ReadonlySet<number>) => {
    const current = load(userId);
    const kept = current.filter((id) => validIds.has(id));
    if (kept.length === current.length) return;
    save(userId, kept);
    setRecentGroupIds(kept);
  }, [userId]);

  return { recentGroupIds, recordVisit, pruneByIds };
}

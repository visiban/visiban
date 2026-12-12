import { useCallback, useState } from "react";

type UserId = number | string;

const key = (userId: UserId) => `user:prefs:groups-collapsed:${userId}`;

function load(userId: UserId): Set<number> {
  try {
    const raw = localStorage.getItem(key(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === "number") : []);
  } catch {
    return new Set();
  }
}

/**
 * Which Groups-browser parents are collapsed (#3029), per user in localStorage
 * (owner decision: not on the identity object). Same load-with-fallback and
 * silent-save pattern as `useRecentBoardsPref`.
 */
export function useGroupTreeCollapse(userId: UserId): {
  collapsed: ReadonlySet<number>;
  toggle: (groupId: number, collapse?: boolean) => void;
} {
  const [collapsed, setCollapsed] = useState<Set<number>>(() => load(userId));
  const toggle = useCallback((groupId: number, collapse?: boolean) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      const shouldCollapse = collapse ?? !prev.has(groupId);
      if (shouldCollapse) next.add(groupId);
      else next.delete(groupId);
      try {
        localStorage.setItem(key(userId), JSON.stringify([...next]));
      } catch {
        // Storage full or blocked: the state still applies for this visit.
      }
      return next;
    });
  }, [userId]);
  return { collapsed, toggle };
}

/** Removes every user's collapse state (logout). */
export function clearGroupTreeCollapsePrefs(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("user:prefs:groups-collapsed:")) localStorage.removeItem(k);
    }
  } catch {
    // Nothing to clear.
  }
}

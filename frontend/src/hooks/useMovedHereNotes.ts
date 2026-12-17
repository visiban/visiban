import { useCallback, useState } from "react";
import { useOnboardingTourRunning } from "../utils/onboardingTourRunning";

/** One localStorage key holding the ids of the dismissed notes (#3127), per controls-and-settings § User preference persistence. */
export const MOVED_HERE_KEY = "user:prefs:board-chrome-moved";

/** Shown in this order, one at a time: Board actions first, View after it is dismissed. */
export const MOVED_HERE_ORDER = ["board-actions", "view"] as const;
export type MovedHereId = (typeof MOVED_HERE_ORDER)[number];

export const MOVED_HERE_COPY: Record<MovedHereId, string> = {
  "board-actions": "Rename board, Board settings (⌘,), Export board and Full history are in Board actions now. Shows once in this browser.",
  view: "Cards, Children and Matrix are under Show as in View now. Press M to switch. Visiban remembers your choice for each board. Shows once in this browser.",
};

function load(): MovedHereId[] {
  try {
    const raw = localStorage.getItem(MOVED_HERE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return MOVED_HERE_ORDER.filter((id) => parsed.includes(id));
  } catch {
    return []; // Blocked or corrupt storage: show the notes; they only repeat until a dismissal can be saved.
  }
}

function save(ids: MovedHereId[]): void {
  try {
    localStorage.setItem(MOVED_HERE_KEY, JSON.stringify(ids));
  } catch {
    // Private mode or quota: the note shows again next visit.
  }
}

/**
 * The "Moved here" notes for Board actions and View (#3127). `current` is the one note to draw, or null: nothing
 * while the onboarding tour runs (#3183), and never a second note while the first is up. A note is only ever
 * marked seen by `dismiss`, so a note held back by the tour is not spent without being shown.
 */
export function useMovedHereNotes(): { current: MovedHereId | null; dismiss: (id: MovedHereId) => void } {
  const [dismissed, setDismissed] = useState<MovedHereId[]>(() => load());
  const tourRunning = useOnboardingTourRunning();
  const dismiss = useCallback((id: MovedHereId) => {
    setDismissed((prev) => {
      if (prev.includes(id)) return prev;
      const next = MOVED_HERE_ORDER.filter((n) => n === id || prev.includes(n));
      save(next);
      return next;
    });
  }, []);
  const current = tourRunning ? null : MOVED_HERE_ORDER.find((id) => !dismissed.includes(id)) ?? null;
  return { current, dismiss };
}

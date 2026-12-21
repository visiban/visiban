import { useCallback, useEffect, useState } from "react";
import { getCardExtensions } from "../../api/cards";
import type { CardExtensionSection } from "../../types";
import { parseCardExtensionSections } from "./parseCardExtensionSections";

export interface CardExtensionSectionsState {
  sections: CardExtensionSection[];
  /** The read failed: render `CardExtensionFailure`, never the empty state (#2905). */
  failed: boolean;
  /** Reads again. Clears `failed` at once, so the Retry button unmounts: move focus before calling it. */
  retry: () => void;
}

/**
 * Fetches and validates a card's extension sections (#2212) once, for every group (#2905). While
 * loading, and with no extension registered, the list is empty and the Card tab is unchanged.
 */
export function useCardExtensionSections(boardId: number, cardId: number): CardExtensionSectionsState {
  const [sections, setSections] = useState<CardExtensionSection[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setSections([]);
    setFailed(false);
    getCardExtensions(boardId, cardId)
      .then((payload) => { if (live) setSections(parseCardExtensionSections(payload)); })
      .catch(() => {
        if (!live) return;
        setFailed(true);
        // No payload or error text: it may carry extension content.
        console.warn("Card extension sections: fetch failed.");
      });
    return () => { live = false; };
  }, [boardId, cardId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { sections, failed, retry };
}

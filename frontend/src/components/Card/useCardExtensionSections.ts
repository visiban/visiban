import { useEffect, useState } from "react";
import { getCardExtensions } from "../../api/cards";
import type { CardExtensionSection } from "../../types";
import { parseCardExtensionSections } from "./parseCardExtensionSections";

/**
 * Fetches and validates a card's extension sections (#2212) once, for every group (#2905). While
 * loading and after a failed fetch the list is empty: an extension section has no loading or failed
 * state of its own, so with no extension registered the Card tab is unchanged.
 */
export function useCardExtensionSections(boardId: number, cardId: number): CardExtensionSection[] {
  const [sections, setSections] = useState<CardExtensionSection[]>([]);

  useEffect(() => {
    let live = true;
    setSections([]);
    getCardExtensions(boardId, cardId)
      .then((payload) => { if (live) setSections(parseCardExtensionSections(payload)); })
      .catch(() => {
        // No payload or error text: it may carry extension content.
        if (live) console.warn("Card extension sections: fetch failed; nothing rendered.");
      });
    return () => { live = false; };
  }, [boardId, cardId]);

  return sections;
}

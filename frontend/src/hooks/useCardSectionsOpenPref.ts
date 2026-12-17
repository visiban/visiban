import { useCallback, useState } from "react";
import type { CardTabSectionKey } from "../components/Card/cardTabSections";

/**
 * Which Card-tab sections are open in the card sheet (#3175), per user on this
 * device (`user:prefs:*` localStorage, like `useGroupTreeCollapse`; no `User`
 * field, no API). Absent = About open and the rest collapsed, so an
 * occasional reader opens a card to its description and not to four sections
 * of structure. The value is read once per sheet mount, and the sheet remounts
 * per card, so the next card opens the way the user left the last one.
 */
export const CARD_SECTIONS_OPEN_KEY_PREFIX = "user:prefs:card-sections-open";
export const DEFAULT_OPEN_CARD_SECTIONS: readonly CardTabSectionKey[] = ["about"];
const KEYS: readonly CardTabSectionKey[] = ["about", "progress", "links", "connected"];

export const cardSectionsOpenKey = (userId: number | string | null | undefined) =>
  `${CARD_SECTIONS_OPEN_KEY_PREFIX}:${userId ?? "anon"}`;

function load(userId: number | string | null | undefined): Set<CardTabSectionKey> {
  try {
    const raw = localStorage.getItem(cardSectionsOpenKey(userId));
    if (raw === null) return new Set(DEFAULT_OPEN_CARD_SECTIONS);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set(DEFAULT_OPEN_CARD_SECTIONS);
    return new Set(parsed.filter((k): k is CardTabSectionKey => KEYS.includes(k as CardTabSectionKey)));
  } catch {
    return new Set(DEFAULT_OPEN_CARD_SECTIONS);
  }
}

/**
 * `open` is the stored choice; `setOpen` changes one section and saves. A
 * section opened by a jump (a section chip, a key fact, "Why is this stale?")
 * is not a choice and is not stored: the caller keeps that per mount.
 */
export function useCardSectionsOpenPref(userId: number | string | null | undefined): [
  ReadonlySet<CardTabSectionKey>,
  (key: CardTabSectionKey, open: boolean) => void,
] {
  const [openSet, setOpenSet] = useState<Set<CardTabSectionKey>>(() => load(userId));
  const setOpen = useCallback((key: CardTabSectionKey, open: boolean) => {
    setOpenSet((prev) => {
      const next = new Set(prev);
      if (open) next.add(key);
      else next.delete(key);
      try {
        localStorage.setItem(cardSectionsOpenKey(userId), JSON.stringify(KEYS.filter((k) => next.has(k))));
      } catch {
        // Storage full or blocked: the choice still applies to this card.
      }
      return next;
    });
  }, [userId]);
  return [openSet, setOpen];
}

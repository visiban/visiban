import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isAxiosError } from "axios";
import { getCardExtensions, updateCardExtension } from "../../api/cards";
import type { CardExtensionSection } from "../../types";
import { SectionGoneError } from "../../utils/fieldSaveFailure";
import { parseCardExtensionResult, parseCardExtensionSections } from "./parseCardExtensionSections";

export interface CardExtensionSectionsState {
  sections: CardExtensionSection[];
  /** The read failed: render `CardExtensionFailure`, never the empty state (#2905). */
  failed: boolean;
  /** Reads again. Clears `failed` at once, so the Retry button unmounts: move focus before calling it. */
  retry: () => void;
  /** Saves one field (#2452); `null` clears it. Rejects when the save failed, after re-reading on a 403 or 404. */
  save: (extId: string, key: string, value: string | number | null) => Promise<void>;
}

/** The reads and saves of one opened card. Gone (`session.current` differs) once another card is shown. */
interface Session {
  /** Number of the newest read; an older one's answer is dropped. */
  read: number;
  reading: boolean;
  /** A read has succeeded, so a later failed one keeps what is shown. */
  loaded: boolean;
  /** Saves in flight. */
  saving: number;
  /** Two saves were in flight at once, so neither answer is known to hold the other's value. */
  overlapped: boolean;
  /** Read again once no save and no read is in flight. */
  readAgain: boolean;
}

/**
 * Fetches and validates a card's extension sections (#2212) once, for every group (#2905). While
 * loading, and with no extension registered, the list is empty and the Card tab is unchanged.
 *
 * A changed `refreshSignal` (#2452: `card.extension_changed`, a reconnect) reads again silently: what is shown
 * stays until the answer arrives, and stays if the read fails.
 *
 * A read that overlaps a save may hold the value from before it, and would wind the field back. So a save drops
 * the read in flight, and reads asked for during a save wait until every save has settled. Reads asked for during
 * a read become one more after it, so a burst of edits by others is never a burst of requests.
 */
export function useCardExtensionSections(boardId: number, cardId: number, refreshSignal = 0): CardExtensionSectionsState {
  const [sections, setSections] = useState<CardExtensionSection[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const session = useRef<Session | null>(null);

  /** Never rejects. `now`: the new sections are on screen when it resolves. */
  const read = useCallback(function read(s: Session, now = false): Promise<void> {
    const mine = ++s.read;
    s.reading = true;
    const current = () => session.current === s && s.read === mine;
    const next = () => { if (s.readAgain && s.saving === 0) { s.readAgain = false; void read(s); } };
    return getCardExtensions(boardId, cardId).then(
      (payload) => {
        if (!current()) return;
        s.reading = false;
        s.loaded = true;
        const show = () => { setFailed(false); setSections(parseCardExtensionSections(payload)); };
        if (now) flushSync(show); else show();
        next();
      },
      () => {
        if (!current()) return;
        s.reading = false;
        if (!s.loaded) setFailed(true);
        // No payload or error text: it may carry extension content.
        console.warn("Card extension sections: fetch failed.");
        next();
      },
    );
  }, [boardId, cardId]);

  useEffect(() => {
    const s: Session = { read: 0, reading: false, loaded: false, saving: 0, overlapped: false, readAgain: false };
    session.current = s;
    setSections([]);
    setFailed(false);
    void read(s);
    return () => { session.current = null; };
  }, [read, attempt]);

  // Keyed on whether the signal changed, as in CardDetail: the effect above covers the first read.
  const lastSignal = useRef(refreshSignal);
  useEffect(() => {
    if (lastSignal.current === refreshSignal) return;
    lastSignal.current = refreshSignal;
    const s = session.current;
    if (!s) return;
    if (s.saving > 0 || s.reading) s.readAgain = true;
    else void read(s);
  }, [refreshSignal, read]);

  const save = useCallback(async (extId: string, key: string, value: string | number | null) => {
    // Null when a closing card saves what was still being typed: the edit is sent, and nothing is left to update.
    const s = session.current;
    if (s) {
      s.saving += 1;
      if (s.saving > 1) s.overlapped = true;
      if (s.reading) { s.read += 1; s.reading = false; s.readAgain = true; }
    }
    const settle = (reread: boolean, now = false): Promise<void> | undefined => {
      if (!s) return undefined;
      s.saving -= 1;
      if (reread || s.overlapped) s.readAgain = true;
      if (s.saving > 0 || session.current !== s) return undefined;
      s.overlapped = false;
      if (!s.readAgain) return undefined;
      s.readAgain = false;
      return read(s, now);
    };
    let payload: unknown;
    try {
      payload = await updateCardExtension(boardId, cardId, extId, { values: { [key]: value } });
    } catch (err) {
      const status = isAxiosError(err) ? err.response?.status : undefined;
      // The section, or the right to edit it, is gone. Shown before the failure is reported, so that a field that
      // went with it hands its failure to the card's alert (`useLateFailure`) instead of losing it.
      if (status === 403 || status === 404) await settle(true, true);
      else void settle(false);
      throw status === 404 ? new SectionGoneError() : err;
    }
    const section = parseCardExtensionResult(payload, extId);
    if (s && session.current === s && section !== undefined && !s.overlapped) {
      setSections((list) => (section === null ? list.filter((x) => x.id !== extId) : list.map((x) => (x.id === extId ? section : x))));
    }
    void settle(section === undefined);
  }, [boardId, cardId, read]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { sections, failed, retry, save };
}

/**
 * One shared "the open card's description has unsaved changes" guard (#3128).
 *
 * The card description editor registers an `ask` function while it is in edit mode. Every exit
 * that would unmount it (closing the sheet, switching tabs, opening another card) calls
 * `descriptionDraftBlocks(proceed)` first. With an unchanged draft it returns false and the caller
 * carries on; with a changed draft the editor shows the same "Discard unsaved changes?" prompt
 * Escape shows (#3096), the exit waits, and `proceed` runs only if the user picks Discard.
 *
 * A module singleton, not a React context, because the exits live in two trees: CardDetail owns
 * close and tabs, BoardView owns the card swap (a card click, Previous/Next, the command palette).
 * Only one card sheet is open at a time (panels replace, never stack), so one slot is enough.
 */
export type DescriptionDraftAsk = (proceed: () => void) => boolean;

let current: DescriptionDraftAsk | null = null;
let currentUnsaved: (() => boolean) | null = null;

export function registerDescriptionDraftGuard(ask: DescriptionDraftAsk, unsaved: () => boolean): () => void {
  current = ask;
  currentUnsaved = unsaved;
  return () => {
    if (current !== ask) return;
    current = null;
    currentUnsaved = null;
  };
}

/**
 * Whether an exit would be held now, without showing the prompt. A press that will be held must
 * cancel its mousedown, or focus lands on the pressed control before the prompt takes it back (#3153).
 */
export function descriptionDraftUnsaved(): boolean {
  return currentUnsaved?.() ?? false;
}

/**
 * True when a changed description stopped this exit: the prompt is showing and `proceed` runs
 * after Discard. False when nothing is unsaved: the caller performs the exit itself, now.
 */
export function descriptionDraftBlocks(proceed: () => void): boolean {
  return current ? current(proceed) : false;
}

/**
 * The new-comment composer's slot (#3297): its "Discard the draft and its N images?" holds an exit
 * that leaves the card (close, clear, and since #3297 a card swap from the board). Tab switches
 * are not such an exit (both tabs have the composer), so they keep calling `descriptionDraftBlocks`.
 */
let composerAsk: DescriptionDraftAsk | null = null;
export function registerComposerDraftGuard(ask: DescriptionDraftAsk): () => void {
  composerAsk = ask;
  return () => {
    if (composerAsk === ask) composerAsk = null;
  };
}

/** `descriptionDraftBlocks`, then the composer's: for exits that leave the open card (a swap). */
export function cardDraftBlocks(proceed: () => void): boolean {
  return descriptionDraftBlocks(proceed) || (composerAsk ? composerAsk(proceed) : false);
}

/**
 * Where a description draft that left without a chance to ask (browser Back) is kept for this tab.
 * The editor appends its `draftKey`, which the card sheet scopes by user id, so another account
 * signing in to this tab after a session expiry never sees the previous account's draft.
 */
export const DESCRIPTION_DRAFT_STORAGE_PREFIX = "visiban:description-draft:";

/** Logout drops every kept draft, with the other per-user client stores (`useAuth`). */
export function clearDescriptionDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(DESCRIPTION_DRAFT_STORAGE_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => sessionStorage.removeItem(key));
  } catch { /* storage blocked: nothing was kept */ }
}

/**
 * The kept value: the draft and the server description it was started from (`base`), so a restore
 * can tell the user when the description changed elsewhere since. A plain string is the earlier
 * format (draft only): its base is unknown and no warning is shown. `remove` holds the files the
 * user answered "Remove file" for, which are removed only when the draft is saved (#3309).
 */
export interface KeptDescriptionDraft { draft: string; base: string | null; remove?: number[] }

export function encodeKeptDraft(draft: string, base: string, remove: number[] = []): string {
  return JSON.stringify({ v: 2, draft, base, ...(remove.length ? { remove } : {}) });
}

export function decodeKeptDraft(raw: string): KeptDescriptionDraft {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const { v, draft, base, remove } = parsed as { v?: unknown; draft?: unknown; base?: unknown; remove?: unknown };
      if (v === 2 && typeof draft === "string") {
        const ids = Array.isArray(remove) ? remove.filter((id): id is number => typeof id === "number") : [];
        return { draft, base: typeof base === "string" ? base : null, ...(ids.length ? { remove: ids } : {}) };
      }
    }
  } catch { /* not JSON: the earlier plain-string format */ }
  return { draft: raw, base: null };
}

/** The draft kept for this card in this tab, or null. */
export function readKeptDraft(draftKey: string): KeptDescriptionDraft | null {
  try {
    const raw = sessionStorage.getItem(DESCRIPTION_DRAFT_STORAGE_PREFIX + draftKey);
    return raw === null ? null : decodeKeptDraft(raw);
  } catch {
    return null;
  }
}

export function writeKeptDraft(draftKey: string, draft: string, base: string, remove: number[] = []): void {
  try {
    sessionStorage.setItem(DESCRIPTION_DRAFT_STORAGE_PREFIX + draftKey, encodeKeptDraft(draft, base, remove));
  } catch { /* storage full or blocked: the draft lives only as long as the editor */ }
}

export function forgetKeptDraft(draftKey: string): void {
  try {
    sessionStorage.removeItem(DESCRIPTION_DRAFT_STORAGE_PREFIX + draftKey);
  } catch { /* storage blocked: nothing was kept */ }
}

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

export function registerDescriptionDraftGuard(ask: DescriptionDraftAsk): () => void {
  current = ask;
  return () => {
    if (current === ask) current = null;
  };
}

/**
 * True when a changed description stopped this exit: the prompt is showing and `proceed` runs
 * after Discard. False when nothing is unsaved: the caller performs the exit itself, now.
 */
export function descriptionDraftBlocks(proceed: () => void): boolean {
  return current ? current(proceed) : false;
}

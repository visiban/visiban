import type { ClearExampleCardsResult } from "../types";

/** What the toast says after Clear examples (#970). A card someone changed is kept as an ordinary card. */
export function clearedExamplesMessage({ deleted_card_uids, kept_card_uids }: ClearExampleCardsResult): string {
  const kept = kept_card_uids.length;
  // Nothing kept covers the repeat call too (another admin cleared them first): they are gone either way.
  if (kept === 0) return "Example cards cleared.";
  if (deleted_card_uids.length === 0) return "Nothing was deleted. The example cards were changed, so they are ordinary cards now.";
  return `Example cards cleared. Kept ${kept === 1 ? "1 card that was changed" : `${kept} cards that were changed`}.`;
}

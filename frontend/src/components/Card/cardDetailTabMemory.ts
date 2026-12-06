/**
 * Which card detail tab opens (#967, design A-Q7).
 *
 * Kept in module memory, not storage: it lasts for the page session, across
 * card swaps (BoardView remounts CardDetail per card) and closes, so Jordan
 * can step through cards on History. It is deliberately not persisted: a
 * stored "History" would hide comments from an occasional user on their next
 * visit. A deep link (`?card=…&tab=comments`) overrides it.
 */
export type CardDetailTab = "details" | "children" | "comments";

/**
 * Two tabs since #2905: "Card" (`details`) and "Comments and history" (`comments`). The values are
 * the old `?tab=` values, so a link written before the merge keeps its meaning without a rewrite;
 * only `history` is folded into `comments` by `parseCardDetailTab`.
 */
export const CARD_DETAIL_TABS: readonly CardDetailTab[] = ["details", "comments"];

/** A card with the parent capability also has the Children tab, after Card (#2209). */
export const PARENT_CARD_DETAIL_TABS: readonly CardDetailTab[] = ["details", "children", "comments"];

/** Visible tab names (#2905). "Activity" is not used: it is the board drawer's name. */
export const CARD_DETAIL_TAB_LABELS: Record<CardDetailTab, string> = {
  details: "Card",
  children: "Children",
  comments: "Comments and history",
};

/** `?tab=` values from before #2905, and the new tab names, mapped onto today's tabs. */
const TAB_ALIASES: Record<string, CardDetailTab> = {
  details: "details",
  card: "details",
  children: "children",
  comments: "comments",
  history: "comments",
};

/**
 * Whether this card has the parent capability: the Children tab, the rollup, Add child and Link existing.
 *
 * Per card, not per board (#2446): a board whose "can have children" switch was turned off while cards
 * on it had children keeps those cards as parents. The server sends `children_rollup` on such a board
 * only for a card that has children, so its presence is the per-card signal; the board flag covers
 * every card on a parent-tier board, including one with no children yet.
 */
export function cardCanHaveChildren(
  board: { cards_can_have_children?: boolean },
  card?: { children_rollup?: unknown } | null,
): boolean {
  return !!board.cards_can_have_children || (card?.children_rollup !== undefined && card?.children_rollup !== null);
}

/** The tabs `card` on `board` shows (the card is optional for callers that only know the board). */
export function cardDetailTabsFor(
  board: { cards_can_have_children?: boolean },
  card?: { children_rollup?: unknown } | null,
): readonly CardDetailTab[] {
  return cardCanHaveChildren(board, card) ? PARENT_CARD_DETAIL_TABS : CARD_DETAIL_TABS;
}

let lastTab: CardDetailTab = "details";

export function getRememberedCardDetailTab(): CardDetailTab {
  return lastTab;
}

export function rememberCardDetailTab(tab: CardDetailTab): void {
  lastTab = tab;
}

/**
 * Parse a `?tab=` value; unknown values are `null` so the caller keeps session memory. Old links keep
 * working (#2905): `details` opens Card, `comments` and `history` open Comments and history.
 */
export function parseCardDetailTab(value: string | null | undefined): CardDetailTab | null {
  return value != null && Object.prototype.hasOwnProperty.call(TAB_ALIASES, value) ? TAB_ALIASES[value] : null;
}

/** Page size of the timeline on the Comments and history tab, shared so CardDetail's first page matches the panel's paging. */
export const HISTORY_PAGE_LIMIT = 50;

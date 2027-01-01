/**
 * #3200: the plain-language copy a person meets the first time a board shows them sub-columns, tracks or entry
 * requirements, from the owner's "Quiet defaults" canvas (Stale artboard, "Final copy for a person who cannot
 * configure the board"). Every surface that shows one of these strings builds it here, so the wording has one home
 * (the stale strings' sibling is utils/staleness.ts).
 *
 * Every string names the board's own columns, steps, tracks and fields. A rule is attributed to "a board admin" and
 * never to a person (canvas decision 2026-12-16).
 */

/** In-place explanations of the board's own words (#3260): Column details and the column header's tooltip. */
export const SUB_COLUMNS_EXPLAINED = "Sub-columns are steps inside this column, from left to right.";
/** Two sentences, so the column header's tooltip can break the line between them. */
export const CHECKS_SENTENCES = ["Checks are things every card here needs settled.", "Each one is open, done, or not applicable."] as const;
export const CHECKS_EXPLAINED = CHECKS_SENTENCES.join(" ");
/** The Lanes menu, which says "lane" where the docs and settings also say "swimlane" (#3260). */
export const LANES_EXPLAINED = "A swimlane, or lane, is a row that groups cards, for example by customer or project.";

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** First-meet tip, sub-columns: "Review has steps inside it: Ready and Doing. Move a card between them …". */
export function subColumnsTip(columnName: string, stepNames: readonly string[]): string {
  return `${columnName} has steps inside it: ${listNames(stepNames)}. Move a card between them the same way you move it between columns.`;
}

/**
 * First-meet tip, tracks. Not the canvas sentence ("Rows on this board are tracks … Each card belongs to one of
 * them"): the canvas describes tracks as rows, while the code builds them per column and every card in that column
 * carries each track as open or done, so the tip says that. Which wording is right is an open question on #3200.
 */
export function tracksTip(columnName: string, trackNames: readonly string[]): string {
  return `${columnName} has ${trackNames.length === 1 ? "a check" : "checks"}: ${listNames(trackNames)}. Each one shows on the card as open or done.`;
}

/**
 * First-meet tip, entry requirements: "Review asks for Design link before a card can enter. If one is missing,
 * you'll see it when you pick the card up." Without a field name to show (a rule on a field this person cannot
 * see), the sentence stays true without one. The canvas puts an article before the field ("a Design link"); the tip
 * leaves it out on purpose, because no article reads right before every field name ("a Notes", "a Estimate").
 */
export function entryRequirementsTip(columnName: string, fieldNames: readonly string[]): string {
  const what = fieldNames.length > 0 ? listNames(fieldNames) : "some fields";
  return `${columnName} asks for ${what} before a card can enter. If one is missing, you'll see it when you pick the card up.`;
}

/** First-meet tip, dimensions (#3494): names the pinned dimensions whose chips the column's cards draw. */
export function dimensionsTip(dimensionNames: readonly string[]): string {
  return `Cards here show ${listNames(dimensionNames)}: ${dimensionNames.length === 1 ? "a check that is" : "checks that are each"} open, done or not applicable. Open a card to see who does it and by when.`;
}

/** First-meet tip, child cards (#3494): anchored under a column holding a card whose footer counts children. */
export function childCardsTip(columnName: string): string {
  return `Some cards in ${columnName} have child cards on another board. The count on the card shows how many are done; open the card's Children tab to see them.`;
}

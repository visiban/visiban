import { countsAsStale } from "./columnStaleCount";
import type { Card, Column } from "../types";
import { classifyCardUrgency } from "./cardUrgency";
import { activeDueDate, type CardPlannedFields } from "./plannedFields";

/**
 * Show chips (#2272): a one-click quick view above the grid. `all` is the
 * default and is not written to the URL; the others travel as `?show=<key>[,<key>…]`.
 * A chip is a quick view, not a saved filter: it is not persisted to storage or
 * to saved filters, and it combines with the Filter panel (both apply).
 */
export type ShowChipKey = "all" | "overdue" | "stale" | "due_soon";

export const SHOW_CHIP_LABEL: Record<ShowChipKey, string> = {
  all: "All cards",
  overdue: "Overdue",
  stale: "Stale",
  due_soon: "Due soon",
};

/** A quick-filter chip that narrows the board (every chip but the internal `all`). */
export type ShowChipFilter = Exclude<ShowChipKey, "all">;

/**
 * The chips that are on (#2934): several at once, kept in `TOOLBAR_SHOW_CHIP_ORDER`. An empty
 * list is "no chip on" (`all`). A single `ShowChipKey` is still accepted wherever a set is, so a
 * caller written for the single-select chips (#2926) keeps working.
 */
export type ShowChipActive = ShowChipKey | readonly ShowChipFilter[];

const isShowChipFilter = (v: string): v is ShowChipFilter => v === "overdue" || v === "stale" || v === "due_soon";

/** Normalize a single key or a list to the ordered, de-duplicated list of chips that are on. */
export function showChipList(active: ShowChipActive | null | undefined): ShowChipFilter[] {
  if (active == null) return [];
  const keys: readonly string[] = typeof active === "string" ? [active] : active;
  return TOOLBAR_SHOW_CHIP_ORDER.filter((k) => keys.includes(k));
}

/** Parse the `show` URL param; anything unknown falls back to `all`. A list (`overdue,stale`) reads as its first chip. */
export function parseShowChip(value: string | null): ShowChipKey {
  return parseShowChips(value)[0] ?? "all";
}

/**
 * Parse the `show` URL param into the chips that are on (#2934). `?show=overdue,stale` turns on
 * both; a single value (`?show=overdue`, the #2272 format) keeps working. Unknown values, and
 * `?show=children` (the old spelling of Children mode, #2370, #3609; not a chip), are ignored.
 */
export function parseShowChips(value: string | null): ShowChipFilter[] {
  if (!value) return [];
  return showChipList(value.split(",").map((v) => v.trim()).filter(isShowChipFilter));
}

/** The `show` URL value for a set of chips, or null for none. One chip writes the #2272 single value. */
export function serializeShowChips(active: ShowChipActive): string | null {
  const list = showChipList(active);
  return list.length ? list.join(",") : null;
}

/** Write the chips that are on into `params` (mutates and returns it). No chips never clears `show=children`: that is a mode, not a chip. */
export function writeShowChips(params: URLSearchParams, active: ShowChipActive): URLSearchParams {
  const value = serializeShowChips(active);
  if (value !== null) params.set("show", value);
  else if (params.get("show") !== "children") params.delete("show");
  return params;
}

/** Turn one chip on or off within the set, keeping the others (#2934). */
export function toggleShowChip(active: ShowChipActive, key: ShowChipFilter): ShowChipFilter[] {
  const list = showChipList(active);
  return list.includes(key) ? list.filter((k) => k !== key) : showChipList([...list, key]);
}

/** "overdue", "overdue or stale", "overdue, stale or due soon": the chips that are on, in words. */
export function showChipWords(active: ShowChipActive): string {
  const words = showChipList(active).map((k) => SHOW_CHIP_LABEL[k].toLowerCase());
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/**
 * Every chip that keeps a card (#3672). A chip means all of its kind, so a card can be under two:
 * stale is independent of the date chips (an overdue or due-soon card that is also stale is under
 * Stale too), which keeps the Stale count equal to the column headers' and Home's. Overdue and Due
 * soon exclude each other. A done column takes a card out of all three (#2313), and a planned
 * child's date is inactive (#2371). The card face still shows one status line, by precedence.
 */
export function cardShowChips(
  card: Pick<Card, "due_date" | "is_stale"> & CardPlannedFields,
  inDoneColumn: boolean,
  now: number = Date.now(),
): ShowChipFilter[] {
  const kind = classifyCardUrgency(
    { due_date: activeDueDate(card), closed: inDoneColumn, is_stale: false, last_moved_at: null },
    now,
  )?.kind;
  const chips: ShowChipFilter[] = [];
  if (kind === "overdue") chips.push("overdue");
  // The same rule as the column header and lane counts.
  if (countsAsStale(card, inDoneColumn)) chips.push("stale");
  if (kind === "due-soon") chips.push("due_soon");
  return chips;
}

function doneColumnIds(columns: Pick<Column, "id" | "is_done">[]): Set<number> {
  return new Set(columns.filter((c) => c.is_done).map((c) => c.id));
}

/** Counts for the whole board (archived cards excluded), independent of any filter. */
export function showChipCounts(
  cards: (Pick<Card, "column" | "due_date" | "is_stale" | "archived_at"> & CardPlannedFields)[],
  columns: Pick<Column, "id" | "is_done">[],
  now: number = Date.now(),
): Record<ShowChipKey, number> {
  const done = doneColumnIds(columns);
  const counts: Record<ShowChipKey, number> = { all: 0, overdue: 0, stale: 0, due_soon: 0 };
  for (const card of cards) {
    if (card.archived_at) continue;
    counts.all += 1;
    for (const chip of cardShowChips(card, done.has(card.column), now)) counts[chip] += 1;
  }
  return counts;
}

/**
 * Ids of the cards the chips that are on keep. Several chips keep the union (#2934): a card under
 * two chips is kept once, so the kept count can be less than the sum of the chip counts (#3672).
 * Read the drawn count from this set; never add `showChipCounts` values together.
 */
export function showChipCardIds(
  cards: (Pick<Card, "id" | "column" | "due_date" | "is_stale"> & CardPlannedFields)[],
  columns: Pick<Column, "id" | "is_done">[],
  chip: ShowChipActive,
  now: number = Date.now(),
): Set<number> {
  const done = doneColumnIds(columns);
  const on = new Set<string>(showChipList(chip));
  return new Set(cards
    .filter((c) => cardShowChips(c, done.has(c.column), now).some((k) => on.has(k)))
    .map((c) => c.id));
}

/**
 * The quick-filter chips the toolbar draws (#2926; on phones too since #3126): no "All cards" chip. `all`
 * stays the internal "no chip on" state; clicking the active chip (or Clear) returns to it.
 */
export const TOOLBAR_SHOW_CHIP_ORDER: readonly Exclude<ShowChipKey, "all">[] = ["overdue", "stale", "due_soon"];

/**
 * Viewport width (px) from which the board toolbar's target is one row with the tabs in it (#2926, #3123). Nothing
 * switches at this width any more: the row gives way on measured overflow (useToolbarGiveWay). The target is not
 * met until #3124/#3125 shorten the row; the e2e one-row test at 1280 and 1440 is a test.fixme until then.
 */
export const BOARD_TOOLBAR_WIDE_PX = 1280;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The toolbar's count text (#2926). With no chip on: `N cards · L lanes` (whole board, Filters
 * or not). With a chip on: `Showing X of N`, X = cards drawn after the chip and Filters, N =
 * the whole board; Clear shows. An absent input never renders a number (#1075): a missing
 * total or lane count gives no text, and a chip with no drawn count gives Clear but no text,
 * never `Showing 0 of N`.
 */
export function boardCountText({ active, drawn, total, lanes }: {
  active: ShowChipActive | null | undefined;
  drawn?: number | null;
  total?: number | null;
  lanes?: number | null;
}): { text: string; clearable: boolean } {
  // Several chips read the same as one (#2934): X counts the union the chips keep.
  if (showChipList(active).length === 0) {
    if (total == null || lanes == null) return { text: "", clearable: false };
    return { text: `${plural(total, "card", "cards")} · ${plural(lanes, "lane", "lanes")}`, clearable: false };
  }
  if (drawn == null || total == null) return { text: "", clearable: true };
  return { text: `Showing ${drawn} of ${total}`, clearable: true };
}

/**
 * What the live region says when the chips that are on change (#2926); empty when an input is
 * absent. Several chips name them all: "Showing 9 of 114 cards, overdue or stale" (#2934).
 */
export function showChipAnnouncement(active: ShowChipActive, drawn?: number | null, total?: number | null): string {
  if (total == null) return "";
  if (showChipList(active).length === 0) return `Showing all ${plural(total, "card", "cards")}`;
  if (drawn == null) return "";
  return `Showing ${drawn} of ${plural(total, "card", "cards")}, ${showChipWords(active)}`;
}

import type { Card, Column } from "../types";
import { classifyCardUrgency } from "./cardUrgency";
import { activeDueDate, type CardPlannedFields } from "./plannedFields";

/**
 * Show chips (#2272): a one-click quick view above the grid. `all` is the
 * default and is not written to the URL; the others travel as `?show=<key>`.
 * A chip is a quick view, not a saved filter: it is not persisted to storage or
 * to saved filters, and it combines with the Filter panel (both apply).
 */
export type ShowChipKey = "all" | "overdue" | "stale" | "due_soon";

export const SHOW_CHIP_ORDER: readonly ShowChipKey[] = ["all", "overdue", "stale", "due_soon"];

export const SHOW_CHIP_LABEL: Record<ShowChipKey, string> = {
  all: "All cards",
  overdue: "Overdue",
  stale: "Stale",
  due_soon: "Due soon",
};

/** Parse the `show` URL param; anything unknown falls back to `all`. */
export function parseShowChip(value: string | null): ShowChipKey {
  return value === "overdue" || value === "stale" || value === "due_soon" ? value : "all";
}

/**
 * Which chip a card belongs to, by the same precedence the card face uses for
 * its one status line: overdue, then due soon, then stale. Stale is ignored in
 * a done column (finished, not idle), and so are overdue and due soon (#2313).
 * A card on track belongs to no chip. A planned child's date is inactive (#2371).
 */
export function cardShowChip(
  card: Pick<Card, "due_date" | "is_stale"> & CardPlannedFields,
  inDoneColumn: boolean,
  now: number = Date.now(),
): Exclude<ShowChipKey, "all"> | null {
  const kind = classifyCardUrgency(
    { due_date: activeDueDate(card), closed: inDoneColumn, is_stale: card.is_stale && !inDoneColumn, last_moved_at: null },
    now,
  )?.kind;
  if (kind === "overdue") return "overdue";
  if (kind === "due-soon") return "due_soon";
  if (kind === "stale") return "stale";
  return null;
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
    const chip = cardShowChip(card, done.has(card.column), now);
    if (chip) counts[chip] += 1;
  }
  return counts;
}

/** Ids of the cards a non-`all` chip keeps. */
export function showChipCardIds(
  cards: (Pick<Card, "id" | "column" | "due_date" | "is_stale"> & CardPlannedFields)[],
  columns: Pick<Column, "id" | "is_done">[],
  chip: Exclude<ShowChipKey, "all">,
  now: number = Date.now(),
): Set<number> {
  const done = doneColumnIds(columns);
  return new Set(cards.filter((c) => cardShowChip(c, done.has(c.column), now) === chip).map((c) => c.id));
}

/**
 * The quick-filter chips the desktop toolbar row draws (#2926): no "All cards" chip. `all`
 * stays the internal "no chip on" state; clicking the active chip (or Clear) returns to it.
 * Phones keep SHOW_CHIP_ORDER and their All cards chip until #2909.
 */
export const TOOLBAR_SHOW_CHIP_ORDER: readonly Exclude<ShowChipKey, "all">[] = ["overdue", "stale", "due_soon"];

/**
 * Viewport width (px) from which the board toolbar is one line (#2926). Below it the chips,
 * count and Clear render on a second line, in that DOM position (never CSS `order`, #2861).
 * The issue said "about 1200"; the worst-case one-line width is about 1235px, so 1280.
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
  active: ShowChipKey | null | undefined;
  drawn?: number | null;
  total?: number | null;
  lanes?: number | null;
}): { text: string; clearable: boolean } {
  if (!active || active === "all") {
    if (total == null || lanes == null) return { text: "", clearable: false };
    return { text: `${plural(total, "card", "cards")} · ${plural(lanes, "lane", "lanes")}`, clearable: false };
  }
  if (drawn == null || total == null) return { text: "", clearable: true };
  return { text: `Showing ${drawn} of ${total}`, clearable: true };
}

/** What the live region says when the active chip changes (#2926); empty when an input is absent. */
export function showChipAnnouncement(active: ShowChipKey, drawn?: number | null, total?: number | null): string {
  if (total == null) return "";
  if (active === "all") return `Showing all ${plural(total, "card", "cards")}`;
  if (drawn == null) return "";
  return `Showing ${drawn} of ${plural(total, "card", "cards")}, ${SHOW_CHIP_LABEL[active].toLowerCase()}`;
}

import type { Card, Column } from "../types";
import { cardBoardStatus } from "../constants/laneStatus";
import { countsAsStale } from "./columnStaleCount";

/**
 * Jump to lane (#2928): the lane picker and the J / K next / previous lane keys. Pure helpers,
 * shared by `LaneJumpPicker`, `BoardView`'s key handler and `SwimlaneRow`'s band stats, so the
 * picker's counts can never drift from the counts the band draws.
 */

/**
 * A lane's overdue and stale counts. Stale is every stale card, overdue ones too (#3672, #3708), so the
 * lanes add up to the column headers and the Stale chip; the two counts can share a card.
 */
export function laneStatusCounts(
  cards: Card[],
  columns: Pick<Column, "id" | "is_done">[],
): { overdue: number; stale: number } {
  const done = new Set(columns.filter((c) => c.is_done).map((c) => c.id));
  let overdue = 0;
  let stale = 0;
  for (const card of cards) {
    if (card.archived_at) continue;
    const inDone = done.has(card.column);
    if (cardBoardStatus(card, inDone) === "overdue") overdue += 1;
    if (countsAsStale(card, inDone)) stale += 1;
  }
  return { overdue, stale };
}

/** One row of the picker, in the board's drawn lane order. */
export interface LaneJumpEntry {
  id: number;
  name: string;
  overdue: number;
  stale: number;
  /** A card filter or quick filter is on and no card in this lane matches. The lane is still listed. */
  noMatch: boolean;
  collapsed: boolean;
  /** #3124: the lane's color and its card count, for the Lanes menu's list. */
  color?: string;
  cardCount?: number;
}

/** Case-insensitive substring match on the lane name; an empty query keeps every lane. */
export function filterLaneEntries(entries: LaneJumpEntry[], query: string): LaneJumpEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.name.toLowerCase().includes(q));
}

/** "3 overdue, 1 stale", zero counts left out; empty when both are zero. */
export function laneCountWords(entry: Pick<LaneJumpEntry, "overdue" | "stale">): string {
  const parts: string[] = [];
  if (entry.overdue > 0) parts.push(`${entry.overdue} overdue`);
  if (entry.stale > 0) parts.push(`${entry.stale} stale`);
  return parts.join(", ");
}

/**
 * What the live region says after a jump: "Lane Backend, 4 of 52, collapsed, 3 overdue".
 * A lane with no matching cards says so instead of its counts.
 */
export function laneJumpAnnouncement(entry: LaneJumpEntry, index: number, total: number): string {
  const parts = [`Lane ${entry.name}`, `${index + 1} of ${total}`];
  if (entry.collapsed) parts.push("collapsed");
  if (entry.noMatch) parts.push("no matching cards");
  else {
    const counts = laneCountWords(entry);
    if (counts) parts.push(counts);
  }
  return parts.join(", ");
}

/** What the live region says when J or K is pressed at an end: the jump stops, it never wraps. */
export function laneEdgeAnnouncement(direction: 1 | -1, name: string): string {
  return `Already at the ${direction === 1 ? "last" : "first"} lane, ${name}`;
}

/**
 * The lane J (+1) or K (-1) moves to from `currentId` in the drawn order. `atEdge` is true when
 * there is no lane that way (the jump stops). With no current lane, J goes to the first lane
 * and K to the last.
 */
export function adjacentLaneId(order: number[], currentId: number | null, direction: 1 | -1): { id: number | null; atEdge: boolean } {
  if (order.length === 0) return { id: null, atEdge: true };
  const i = currentId === null ? -1 : order.indexOf(currentId);
  if (i === -1) return { id: direction === 1 ? order[0] : order[order.length - 1], atEdge: false };
  const next = i + direction;
  if (next < 0 || next >= order.length) return { id: order[i], atEdge: true };
  return { id: order[next], atEdge: false };
}

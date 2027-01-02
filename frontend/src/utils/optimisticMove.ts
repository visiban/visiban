import type { Card, Column } from "../types";
import { isStaleCard } from "./cardVersion";

/**
 * What a card looked like before the moves this tab is still waiting on, kept
 * on the card's own copy in board state (#3715, #3716).
 *
 * A moved card is drawn in its new place before the server answers. To undo a
 * refused move, the board must know the last place the server confirmed, not
 * the place the card was drawn in when the move started: with two quick moves
 * that is the first move's own unconfirmed place.
 *
 * It is a symbol-keyed property of the card, not a ref in the hook, because
 * every full copy from the server (a frame, a response, a `/full/` read)
 * replaces the card object and carries no mark. So "a server copy arrived" and
 * "nothing is left to undo" are the same event, a deleted card takes its mark
 * along, and the setBoard updaters stay pure. Object spread keeps the mark;
 * JSON and Object.keys do not see it.
 */
const UNCONFIRMED = Symbol("unconfirmed");

type Place = Pick<Card, "column" | "swimlane" | "position" | "column_entered_at" | "is_stale" | "gates_passed">;

interface Unconfirmed {
  /**
   * Set on a card drawn where a move put it: the latest such move, the place the
   * server last confirmed, and `at`, the version of the copy that place came from.
   * The card's own version can be newer: a sub-column edit raises it without
   * saying where the card is. An older server sends no version, and a comparison
   * with a missing `at` is false, so every answer then confirms its place.
   */
  pending?: { move: number; confirmed: Place; at: Card["version"] };
  /** The unanswered reorders of other cards that moved this one down a slot, one entry per slot. */
  shiftedBy: readonly { cardId: number; move: number }[];
}

type MarkedCard = Card & { [UNCONFIRMED]?: Unconfirmed };

const markOf = (card: Card): Unconfirmed | undefined => (card as MarkedCard)[UNCONFIRMED];

function withMark(card: Card, mark: Unconfirmed | undefined): Card {
  if (mark && (mark.pending || mark.shiftedBy.length > 0)) return { ...card, [UNCONFIRMED]: mark } as MarkedCard;
  const { [UNCONFIRMED]: _dropped, ...rest } = card as MarkedCard;
  void _dropped;
  return rest;
}

const placeOf = (c: Card): Place => ({
  column: c.column, swimlane: c.swimlane, position: c.position,
  column_entered_at: c.column_entered_at, is_stale: c.is_stale, gates_passed: c.gates_passed,
});

const sameCell = (a: Pick<Card, "column" | "swimlane">, b: Pick<Card, "column" | "swimlane">) =>
  a.column === b.column && a.swimlane === b.swimlane;

/** The last place the server confirmed for `card`, whatever place it is drawn in. */
export function confirmedPlace(card: Card): Place {
  const mark = markOf(card);
  if (!mark) return placeOf(card);
  return mark.pending?.confirmed ?? { ...placeOf(card), position: card.position - mark.shiftedBy.length };
}

/**
 * A card's optimistic copy at its new location. Moving to another column starts a new
 * visit, so the dwell overlay (#459) drops the card's old time now rather than when the
 * response lands. The server's value replaces this one on the response. A swimlane-only
 * move or a reorder is not a new visit and leaves it alone.
 */
export function placeCardOptimistically(
  card: Card,
  columns: Column[],
  { columnId, swimlaneId, position }: { columnId: number; swimlaneId: number; position: number },
  now: string,
): Card {
  const placed = { ...card, column: columnId, swimlane: swimlaneId, position };
  if (columnId === card.column) return placed;
  const isDone = columns.find((c) => c.id === columnId)?.is_done ?? false;
  // #2913: the new visit starts the stale clock again, so the card is not stale until the server says so.
  return { ...placed, column_entered_at: isDone ? null : now, is_stale: false };
}

/**
 * A reorder within one cell (#2277, the phone's Move earlier / Move later, and
 * a same-cell grid drop): placing only the moved card would leave it tied on
 * `position` with a sibling until the `card.moved` frame's `sibling_positions`
 * arrived. So renumber the cell exactly as the server's same-cell move does
 * (`_move_card_attempt` in `backend/boards/services/cards.py`), so the frame
 * changes nothing visible:
 *
 * - `position` is a raw slot, not an index. A same-cell move does NOT compact
 *   the slot the card leaves (only a move out of the cell compacts).
 * - It is clamped to `[0, highest + 1]`, `highest` being the top position of
 *   the cell's other cards (an empty cell clamps to 0).
 * - Every other card in the cell at or above it shifts up by one; the moved
 *   card's own old slot is not in that set.
 *
 * The server's set includes archived cards in the cell, so this does too (a
 * client rarely holds one; an archived card's position is never shown).
 *
 * The server's numbers still win: a frame's pairs overwrite these when they
 * differ. Cards keep their index in the list, which markMove relies on.
 */
export function reorderWithinCellOptimistically(cards: Card[], cardId: number, position: number): Card[] {
  const moved = cards.find((c) => c.id === cardId);
  if (!moved) return cards;
  const inCell = (c: Card) => c.id !== cardId && sameCell(c, moved);
  let highest: number | null = null;
  for (const c of cards) if (inCell(c) && (highest === null || c.position > highest)) highest = c.position;
  const at = Math.max(0, Math.min(position, highest === null ? 0 : highest + 1));
  let changed = false;
  const out = cards.map((c) => {
    if (c.id === cardId) {
      if (c.position === at) return c;
      changed = true;
      return { ...c, position: at };
    }
    if (!inCell(c) || c.position < at) return c;
    changed = true;
    return { ...c, position: c.position + 1 };
  });
  return changed ? out : cards;
}

/**
 * `drawn` (the board's `cards` after move number `move` of `cardId` was drawn,
 * same order) with what failMove needs to undo it. A card that already has a
 * move in flight keeps the place confirmed before that one.
 */
export function markMove(cards: Card[], drawn: Card[], cardId: number, move: number): Card[] {
  return drawn.map((c, i) => {
    const before = cards[i];
    const mark = markOf(before);
    if (c.id === cardId) {
      const at = mark?.pending ? mark.pending.at : before.version;
      return withMark(c, { pending: { move, confirmed: confirmedPlace(before), at }, shiftedBy: [] });
    }
    if (c.position === before.position) return c;
    return withMark(c, { ...mark, shiftedBy: [...(mark?.shiftedBy ?? []), { cardId, move }] });
  });
}

/** `card` without the slots a reorder of `cardId` moved it down. */
function unshifted(card: Card, cardId: number): Card {
  const mark = markOf(card);
  const rest = mark?.shiftedBy.filter((s) => s.cardId !== cardId);
  if (!mark || !rest || rest.length === mark.shiftedBy.length) return card;
  return withMark({ ...card, position: card.position - (mark.shiftedBy.length - rest.length) }, { ...mark, shiftedBy: rest });
}

/**
 * Undo optimistic move number `move` of `cardId`, which the server refused
 * (#1969). Only what the move drew is undone: restoring the whole pre-request
 * list would also undo every frame that landed while the request was in flight.
 *
 * - The card goes back to the last place the server confirmed (#3715), with the
 *   sub-column and version a stage edit gave it meanwhile (#3716). A full copy
 *   that arrived since has no mark and is kept; a card that left the board
 *   stays gone.
 * - When a later move of the card is the one on screen, the card stays where
 *   that one put it. In the cell they share, that reorder is drawn again over
 *   the confirmed order, which is what the server applies it to.
 * - Siblings a reorder renumbered get their slots back, except one whose
 *   position a frame has set since.
 */
export function failMove(cards: Card[], cardId: number, move: number): Card[] {
  const moved = cards.find((c) => c.id === cardId);
  const pending = moved && markOf(moved)?.pending;
  const later = pending && pending.move !== move ? pending : undefined;
  let changed = false;
  const out = cards.map((c) => {
    let next = c;
    if (c.id === cardId) {
      if (pending && !later) next = withMark({ ...c, ...pending.confirmed }, undefined);
    } else if (!later || sameCell(c, later.confirmed)) {
      next = unshifted(c, cardId);
    }
    if (next !== c) changed = true;
    return next;
  });
  if (!changed) return cards;
  if (!moved || !later || !sameCell(moved, later.confirmed)) return out;
  return markMove(out, reorderWithinCellOptimistically(out, cardId, moved.position), cardId, later.move);
}

/**
 * Apply the server's `answer` to move number `move`, which went through.
 * `replace` puts the answer on the board unless a newer copy is there (#1969).
 *
 * The siblings take the slots the server gave them. When the answer is news,
 * that is this move applied to the confirmed order: a sibling whose confirmed
 * slot is at or above the answer's goes up one, without what any unanswered
 * move drew. A sibling with its own move pending stays where that move drew it,
 * and only its confirmed slot goes up. Otherwise the move's own frame came first
 * and set every slot the server changed: what other moves drew on top of it is
 * undone, and slots only this move drew stand.
 *
 * An answer no newer than the place a later move started from says nothing new
 * about where the card is: only this move's claim on the slots it drew ends.
 */
export function landMove(cards: Card[], answer: Card, move: number, replace: (cards: Card[]) => Card[]): Card[] {
  const stored = cards.find((c) => c.id === answer.id);
  if (!stored) return cards;
  const from = confirmedPlace(stored);
  if (isStaleCard(stored, answer)) {
    const landed = replace(cards.map((c) => unshifted(c, answer.id)));
    if (!sameCell(from, answer)) return landed;
    return landed.map((c) => {
      if (c.id === answer.id) return c;
      // By confirmed slot: a drawn one includes what other unanswered moves added.
      const known = confirmedPlace(c);
      if (!sameCell(known, answer) || known.position < answer.position) return c;
      const mark = markOf(c);
      if (!mark?.pending) return { ...c, position: c.position + 1 };
      return withMark(c, { ...mark, pending: { ...mark.pending, confirmed: { ...known, position: known.position + 1 } } });
    });
  }
  const pending = markOf(stored)?.pending;
  const olderThanStored = isStaleCard(answer, stored);
  if (pending && olderThanStored && answer.version <= pending.at) {
    let changed = false;
    const out = cards.map((c) => {
      const mark = markOf(c);
      const shiftedBy = mark?.shiftedBy.filter((s) => s.cardId !== answer.id || s.move !== move);
      if (!mark || !shiftedBy || shiftedBy.length === mark.shiftedBy.length) return c;
      changed = true;
      return withMark(c, { ...mark, shiftedBy });
    });
    return changed ? out : cards;
  }
  const shifts = cards.flatMap((c) => markOf(c)?.shiftedBy.filter((s) => s.cardId === answer.id) ?? []);
  const settled = shifts.length === 0 ? cards : cards.map((c) => {
    const mark = markOf(c);
    if (!mark || shifts.some((s) => s.move !== move)) return unshifted(c, answer.id);
    return withMark(c, { ...mark, shiftedBy: mark.shiftedBy.filter((s) => s.cardId !== answer.id) });
  });
  const landed = replace(settled);
  if (!pending || !olderThanStored) return landed;
  // The answer is newer than the confirmed place, so only a sub-column edit made
  // the stored copy newer still: the answer's place is confirmed, with the
  // sub-column the edit gave it.
  const confirmed = { ...placeOf(answer), gates_passed: from.gates_passed };
  return landed.map((c) => {
    if (c.id !== answer.id) return c;
    return pending.move === move
      ? withMark({ ...c, ...confirmed }, undefined)
      : withMark(c, { shiftedBy: [], ...markOf(c), pending: { ...pending, confirmed, at: answer.version } });
  });
}

/**
 * `card` at the slot the server gave it in a move of another card. It is a slot
 * in the cell the server has the card in, so a card drawn in another cell only
 * remembers it. Returns the same object when nothing changes.
 */
export function atServerPosition(card: Card, position: number): Card {
  const mark = markOf(card);
  if (!mark) return card.position === position ? card : { ...card, position };
  if (!mark.pending) return withMark({ ...card, position }, undefined);
  const confirmed = { ...mark.pending.confirmed, position };
  const pending = { ...mark.pending, confirmed };
  const known = mark.pending.confirmed.position === position;
  if (!sameCell(card, confirmed)) return known ? card : withMark(card, { ...mark, pending });
  if (known && card.position === position && mark.shiftedBy.length === 0) return card;
  return withMark({ ...card, position }, { pending, shiftedBy: [] });
}

/**
 * `card` after an edit of column `columnId`'s sub-columns re-indexed it (#1102).
 * The entry says where the server has the card, not where it is drawn: while a
 * move to another column is pending, only the confirmed place takes the new
 * index (#3716). An entry for a column other than the confirmed one means the
 * server has already moved the card there.
 */
export function atRemappedGate(card: Card, gatesPassed: number, version: number, columnId: number | undefined): Card {
  const mark = markOf(card);
  if (!mark?.pending) return { ...card, gates_passed: gatesPassed, version };
  const known = mark.pending.confirmed;
  const column = columnId ?? known.column;
  const from = column !== known.column && column === card.column ? placeOf(card) : known;
  const confirmed = { ...from, column, gates_passed: gatesPassed };
  const drawn = card.column === column ? { ...card, gates_passed: gatesPassed, version } : { ...card, version };
  return withMark(drawn, { ...mark, pending: { ...mark.pending, confirmed } });
}

/**
 * `incoming` as a replacement for `stored`. A copy with a mark was not sent by
 * the server: a component spread a card off the board and changed one field (the
 * card panel's attachment and checklist counts). Its place may be one a move
 * drew, and that move may have failed since, so the stored copy's place stands.
 */
export function keepStoredPlace(incoming: Card, stored: Card): Card {
  return markOf(incoming) ? withMark({ ...incoming, ...placeOf(stored) }, markOf(stored)) : incoming;
}

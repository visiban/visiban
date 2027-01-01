import type { Card, CardMovement } from "../types";
import { cardClass } from "./classLimits";
import { countedWeight } from "./weight";

/**
 * The last move this tab made of each card (#3651), so the surfaces that forecast a refusal do not mark, or hold back,
 * a move back: the server lets a person take back their own latest move of a card for 5 minutes, past every limit and
 * entry requirement (`_is_move_back` in `boards/services/cards.py`). This only predicts that answer. An unknown move
 * (a reload, another tab) or a change by someone else keeps the ordinary forecast or gets the server's own refusal.
 */

/** How long a move back is offered: under the server's `MOVE_BACK_WINDOW` (5 min), for a slow answer or a late click. */
export const MOVE_BACK_OFFER_MS = 4.5 * 60_000;

/** The server's `MOVE_BACK_NOTE`: a move that went past a limit this way, which cannot itself be taken back. */
const MOVED_BACK_NOTE = "Moved back";

interface OwnMove {
  movement: CardMovement;
  card: Card;
  at: number;
}

const ownMoves = new Map<number, OwnMove>();

/** Called with every answer of the move endpoint. A move inside one cell writes no movement and changes nothing here. */
export function recordOwnMove(cardId: number, result: { card: Card; movement?: CardMovement | null }): void {
  if (!result?.movement) return;
  const at = Date.now();
  for (const [id, move] of ownMoves) if (at - move.at >= MOVE_BACK_OFFER_MS) ownMoves.delete(id);
  if (result.movement.notes === MOVED_BACK_NOTE) ownMoves.delete(cardId);
  else ownMoves.set(cardId, { movement: result.movement, card: result.card, at });
}

/** The card as the board has it now. The optional parts are compared only where the caller has them. */
export type ReturningCard = Pick<Card, "id" | "column" | "swimlane"> & Partial<Pick<Card, "gates_passed" | "weight" | "custom_field_values">>;

/** Whether moving `card` to this column and lane takes back this tab's own last move of it. Any missing part is no. */
export function isOwnMoveBack(card: ReturningCard, columnId: number, laneId: number, classField?: number | null): boolean {
  const own = ownMoves.get(card.id);
  if (!own || Date.now() - own.at >= MOVE_BACK_OFFER_MS) return false;
  const { movement: m, card: then } = own;
  return m.from_column === columnId && m.from_swimlane === laneId
    && m.to_column === card.column && m.to_swimlane === card.swimlane
    && (card.gates_passed === undefined || card.gates_passed === (then.gates_passed ?? 0))
    // Heavier, or another class, since: the server holds it to the limits again.
    && (card.weight === undefined || countedWeight(card.weight) <= countedWeight(then.weight))
    && (card.custom_field_values === undefined || cardClass(card, classField) === cardClass(then, classField));
}

/** After a refused move of the card, or with no id (a test's reset: the store outlives a component), all of them. */
export function forgetOwnMoves(cardId?: number): void {
  if (cardId === undefined) ownMoves.clear();
  else ownMoves.delete(cardId);
}

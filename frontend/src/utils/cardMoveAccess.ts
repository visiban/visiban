import type { BoardFull, Card } from "../types";
import { userDisplayName } from "../types";
import { MOVE_ASSIGNED_REASON, cardRefusal, type CardActionContext, type CardActionEntry } from "./cardActions";

/**
 * What the opened card's move control is for this viewer (#3198):
 * - `can`: the Review ▾ button.
 * - `readonly`: Collaborators and Viewers see the column as plain text, with no sentence.
 * - `refused`: a Member who cannot move this card sees plain text and `sentence`, which names the
 *   assignee to ask, or a board admin when the assignee can no longer be assigned.
 * One rule, `cardRefusal` (the board menu's), so the sheet and the menu never disagree.
 */
export type CardMoveAccess = { kind: "can" } | { kind: "readonly" } | { kind: "refused"; sentence: string };

export function cardMoveAccess(
  card: Card,
  board: Pick<BoardFull, "members">,
  ctx: CardActionContext,
  canMoveRole: boolean,
): CardMoveAccess {
  if (!canMoveRole) return { kind: "readonly" };
  if (cardRefusal(card, "move", ctx) === undefined) return { kind: "can" };
  const a = card.assignee;
  // cardRefusal only refuses a card with an assignee; the guard keeps an absent one safe (#1075).
  if (!a) return { kind: "can" };
  const still = board.members?.some((m) => m.user.id === a.id);
  if (!still) return { kind: "refused", sentence: "Ask a board admin to move it." };
  const name = userDisplayName(a);
  return { kind: "refused", sentence: `Assigned to ${name}. Ask ${name} or a board admin to move it.` };
}

/**
 * #3174: the cards on the board this viewer may not drag, by the same `cardRefusal` rule the menu
 * uses. The card face drops its drag handle for these, so a Member gets no drag that the server
 * would refuse. Writers only: Collaborators and Viewers have no drag at all.
 */
export function moveRefusedCardIds(cards: Card[], ctx: CardActionContext): ReadonlySet<number> {
  const writer = ctx.role === "admin" || ctx.role === "site_admin" || ctx.role === "member";
  if (!writer) return new Set();
  return new Set(cards.filter((c) => cardRefusal(c, "move", ctx) !== undefined).map((c) => c.id));
}

/**
 * #3174: for one card the viewer cannot move, Move to… names who to ask ("Assigned to Jordan. Ask
 * Jordan or a board admin to move it.") instead of the generic clause. #3236: the card menu opens it and shows
 * the sentence in place of the column list (`askInstead`). The sentence is
 * `cardMoveAccess`'s, so the menu, the palette and the card sheet word it identically. Every other
 * entry, and a multi-card set, is returned unchanged.
 */
export function withMoveRefusalSentence(
  entries: CardActionEntry[],
  cards: Card[],
  board: Pick<BoardFull, "members">,
  ctx: CardActionContext,
): CardActionEntry[] {
  if (cards.length !== 1) return entries;
  const access = cardMoveAccess(cards[0], board, ctx, true);
  if (access.kind !== "refused") return entries;
  return entries.map((e) => (e.id === "move" && !e.enabled && e.reason === MOVE_ASSIGNED_REASON ? { ...e, reason: access.sentence, askInstead: true } : e));
}

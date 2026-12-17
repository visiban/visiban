import type { BoardFull, Card } from "../types";
import { userDisplayName } from "../types";
import { cardRefusal, type CardActionContext } from "./cardActions";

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

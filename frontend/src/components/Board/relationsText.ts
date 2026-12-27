import type { Card } from "../../types";
import { isWaiting } from "../../utils/cardWaiting";
import { listNames } from "../../utils/firstMeetCopy";
import type { RelationLayout, RelationLink } from "../../utils/relationGraph";

/** What RelationsMap and RelationsList draw from (#1387). */
export interface RelationsBodyProps {
  layout: RelationLayout;
  cardsById: ReadonlyMap<number, Card>;
  columnName: (id: number) => string;
  onOpenCard: (cardId: number) => void;
}

/** A relation or a manual block reads Blocked; a wait date alone reads Waiting, as on the card face. */
export function relationCardStatus(card: Card): "Blocked" | "Waiting" | null {
  if (card.blocker_count > 0) return "Blocked";
  if (isWaiting(card)) return "Waiting";
  return card.blocked_at ? "Blocked" : null;
}

const MAX_NAMES = 5;

/** A card's relations in words, for its node's description. */
export function relationDescription(layout: RelationLayout, cardsById: ReadonlyMap<number, Card>, id: number): string {
  const node = layout.byId.get(id);
  if (!node) return "";
  const part = (lead: string, links: RelationLink[]) => {
    if (links.length === 0) return null;
    const names = links.map((l) => cardsById.get(l.cardId)?.title ?? "");
    const more = names.length - MAX_NAMES;
    return `${lead} ${more > 0 ? `${names.slice(0, MAX_NAMES).join(", ")} and ${more} more` : listNames(names)}.`;
  };
  return [
    part("Blocked by", node.blockedBy), part("Blocks", node.blocks), part("Relates to", node.relatesTo),
    node.loop ? "Part of a loop." : null,
  ].filter(Boolean).join(" ");
}

/** "12 relations between 9 cards". */
export const relationsCount = (relations: number, cards: number): string =>
  `${relations} ${relations === 1 ? "relation" : "relations"} between ${cards} cards`;

export const relationsTruncated = (shown: number, total: number, list: boolean): string =>
  `Showing ${shown} of ${total} relations: Blocks first, then the newest. ${list ? "Some loops may not be marked." : "The left-to-right order and some loops may be incomplete."}`;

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
  /** The cards the board's filters match, or null with no filter on (#3550). */
  matchIds: ReadonlySet<number> | null;
}

/** On a card drawn only because its group holds a card that matches (#3550). In words, never dimmed. */
export const NO_MATCH = "Doesn't match filters";

/** A relation or a manual block reads Blocked; a wait date alone reads Waiting, as on the card face. */
export function relationCardStatus(card: Card): "Blocked" | "Waiting" | null {
  if (card.blocker_count > 0) return "Blocked";
  if (isWaiting(card)) return "Waiting";
  return card.blocked_at ? "Blocked" : null;
}

const MAX_NAMES = 5;

/** A card's relations in words, for its node's description. */
export function relationDescription(layout: RelationLayout, cardsById: ReadonlyMap<number, Card>, id: number, matchIds: ReadonlySet<number> | null): string {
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
    matchIds && !matchIds.has(id) ? `${NO_MATCH}.` : null,
  ].filter(Boolean).join(" ");
}

/** "12 relations between 9 cards". */
export const relationsCount = (relations: number, cards: number): string =>
  `${relations} ${relations === 1 ? "relation" : "relations"} between ${cards} cards`;

/** "3 of 9 related cards match filters": of every related card, drawn or not (#3550). */
export const relationsMatched = (matched: number, related: number): string =>
  `${matched} of ${related} related cards ${matched === 1 ? "matches" : "match"} filters`;

/** With filters on, `loaded` is no longer what is drawn, so the sentence says what the filters cover instead. `form` is
 *  "none" when nothing is drawn: then there is no order or loop to warn about. */
export const relationsTruncated = (loaded: number, total: number, form: "map" | "list" | "none", filtered: boolean): string =>
  `${filtered ? "Filters cover only" : "Showing"} ${loaded} of ${total} relations: Blocks first, then the newest.${{
    map: " The left-to-right order and some loops may be incomplete.", list: " Some loops may not be marked.", none: "",
  }[form]}`;

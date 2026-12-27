import type { BoardFull, Card, FlowAttention } from "../../types";
import { attentionReasons, type AttentionReason } from "../../utils/attentionReasons";

/** One listed card, in the server's place, worded from the board as it is now (#1358). */
export interface AttentionRow {
  uid: string;
  title: string;
  /** Column, lane and owner. */
  where: string;
  reasons: AttentionReason[];
  /** Set when the card left the list's rule by moving: "Now in Done" or "No longer on the board". */
  departed: string | null;
  /** Not on the board any more, so there is nothing to open. */
  gone: boolean;
  card: Card | undefined;
}

export type AttentionBoard = Pick<BoardFull, "cards" | "columns" | "swimlanes">;

/**
 * The server's items, in the server's order, one row each. A card that has since left keeps its place
 * and says so: rows are added, removed or moved only by the next answer.
 */
export function attentionRows(data: FlowAttention, { cards, columns, swimlanes }: AttentionBoard, periodDays: number, now = Date.now()): AttentionRow[] {
  const wanted = new Set(data.items.map((i) => i.card_uid));
  const live = new Map<string, Card>();
  for (const card of cards) if (card.archived_at == null && wanted.has(card.uid)) live.set(card.uid, card);
  const listed = new Map(data.cards.map((c) => [c.uid, c]));
  const columnById = new Map(columns.map((c) => [c.id, c]));
  const columnByUid = new Map(columns.map((c) => [c.uid, c]));
  const laneName = new Map(swimlanes.map((s) => [s.id, s.name]));
  return data.items.map((item) => {
    const card = live.get(item.card_uid);
    const entry = listed.get(item.card_uid);
    const measured = columnByUid.get(item.column_uid);
    const column = card ? columnById.get(card.column) : measured;
    const owner = card ? card.assignee : entry?.assignee;
    return {
      uid: item.card_uid,
      title: card?.title ?? entry?.title ?? "Untitled card",
      where: [column?.name, laneName.get(card?.swimlane ?? item.swimlane_id) ?? entry?.swimlane.name, owner ? owner.display_name || owner.username : "Unassigned"]
        .filter(Boolean)
        .join(" · "),
      // Judged in the column the server judged it in, even if the card has moved since.
      reasons: attentionReasons(item, { card, columnName: measured?.name, p85: data.cycle_time_percentiles.p85, periodDays, now }),
      departed: !card ? "No longer on the board" : column?.is_done ? `Now in ${column.name}` : null,
      gone: !card,
      card,
    };
  });
}

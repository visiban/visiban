import { useEffect, useMemo, useRef, useState } from "react";
import { getBoardNeedsReassignment } from "../api/reassignment";
import type { Card, NeedsReassignmentReason } from "../types";

/** How long a burst of card or member changes settles before the cue is re-read. */
export const NEEDS_REASSIGNMENT_REFRESH_MS = 600;

type BoardSlice = {
  id: number;
  cards: Pick<Card, "id" | "assignee">[];
  members?: { user: { id: number }; role: string }[];
};

/**
 * The in-board Needs reassignment cue (#3203): card id -> reason, or `null` when the reader
 * is not a board admin (the endpoint is never called then) or the read failed.
 *
 * The flag is derived on the server from current membership and is deliberately absent from
 * every card payload and broadcast, so this re-reads it when something that can change it
 * changes on the page: an assignee, a card coming or going (an archive drops it), or the
 * member list (a removal or a role change). A burst of socket events settles first.
 */
export function useBoardNeedsReassignment(board: BoardSlice, enabled: boolean): ReadonlyMap<number, NeedsReassignmentReason> | null {
  const [byCard, setByCard] = useState<ReadonlyMap<number, NeedsReassignmentReason> | null>(null);
  const signature = useMemo(
    () => enabled
      // Assigned cards and member roles only, sorted: a reorder or an unassigned card never re-reads.
      ? `${board.cards.filter((c) => c.assignee).map((c) => `${c.id}:${c.assignee?.id}`).sort((a, b) => a.localeCompare(b)).join(",")}|${(board.members ?? []).map((m) => `${m.user.id}:${m.role}`).sort((a, b) => a.localeCompare(b)).join(",")}`
      : "",
    [enabled, board.cards, board.members],
  );
  const loadedFor = useRef<number | null>(null);
  const boardId = board.id;

  useEffect(() => {
    if (!enabled) {
      loadedFor.current = null;
      setByCard(null);
      return;
    }
    let cancelled = false;
    // The first read for a board goes at once; later ones wait for the burst to settle.
    const delay = loadedFor.current === boardId ? NEEDS_REASSIGNMENT_REFRESH_MS : 0;
    if (loadedFor.current !== boardId) setByCard(null);
    const timer = setTimeout(() => {
      getBoardNeedsReassignment(boardId)
        .then((res) => {
          if (cancelled) return;
          loadedFor.current = boardId;
          setByCard(new Map(res.cards.map((c) => [c.card_id, c.reason])));
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          // A demotion between the role read and this call answers 403, a gone board 404: show no
          // cue. Any other failure (a 429, a 5xx, offline) keeps the last map, so the cue does not
          // vanish and an active Needs reassignment filter never falls open to every card.
          const status = (err as { response?: { status?: number } })?.response?.status;
          if (status === 403 || status === 404) setByCard(null);
        });
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, boardId, signature]);

  return enabled ? byCard : null;
}

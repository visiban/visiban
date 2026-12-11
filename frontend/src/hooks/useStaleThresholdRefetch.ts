import { useEffect, useRef } from "react";
import type { BoardFull } from "../types";

type Source = Pick<BoardFull, "id" | "columns" | "staleness_threshold_days">;

/** What each column's cards are judged against, from the configuration inputs (not the server's derived value). */
function thresholdInputs(board: Source): Map<number, string> {
  return new Map(board.columns.map((c) => [
    c.id,
    c.is_done ? `done:${board.staleness_threshold_days}`
      : c.never_stale ? "never"
        : `days:${c.staleness_threshold_days ?? board.staleness_threshold_days}`,
  ]));
}

/**
 * #2913 AC-4 (p): `card.is_stale` is computed by the server, so when a column or board edit changes an
 * effective threshold (`column.updated`, `board.updated`, or this user's own save) the cards are
 * refetched. Columns added or removed alone do not count, and neither does switching boards.
 */
export function useStaleThresholdRefetch(board: Source | null, reload: () => void): void {
  const previous = useRef<{ boardId: number; inputs: Map<number, string> } | null>(null);
  useEffect(() => {
    if (!board) return;
    const inputs = thresholdInputs(board);
    const before = previous.current;
    previous.current = { boardId: board.id, inputs };
    if (!before || before.boardId !== board.id) return;
    for (const [id, value] of inputs) {
      const old = before.inputs.get(id);
      if (old !== undefined && old !== value) { reload(); return; }
    }
  }, [board, reload]);
}

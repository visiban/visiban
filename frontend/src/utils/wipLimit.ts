/**
 * The WIP limit a stored `wip_limit` sets, or `null` for no limit (#3245).
 *
 * A `wip_limit` of 0 (or below) means **no limit**, the same as null: the owner's ruling on #3245. The
 * server stores a written 0 as null and never enforces a stored 0 (`active_wip_limit` in
 * `backend/boards/services/cards.py`), but a row saved before that can still read 0, so every reader that
 * shows or predicts a column or swimlane WIP limit goes through this one rule rather than `!= null`.
 */
export function activeWipLimit(limit: number | null | undefined): number | null {
  return limit != null && limit > 0 ? limit : null;
}

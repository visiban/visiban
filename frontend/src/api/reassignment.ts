import client from "./client";
import type {
  BoardNeedsReassignment, NeedsReassignmentAssignResult, NeedsReassignmentPage,
} from "../types";

/**
 * The cross-board "Needs reassignment" queue (#3033): open cards whose assignee is no
 * longer assignable on the card's board, for boards the caller administers. `board` and
 * `group` narrow it (a board the caller cannot see answers 404, one they do not
 * administer 403); pages hold 50 rows.
 */
export const listNeedsReassignment = (params: { board?: number | null; group?: number | null; page?: number } = {}) =>
  client
    .get<NeedsReassignmentPage>("/api/v1/needs-reassignment/", {
      params: {
        ...(params.board != null && { board: params.board }),
        ...(params.group != null && { group: params.group }),
        ...(params.page != null && params.page > 1 && { page: params.page }),
      },
    })
    .then((r) => r.data);

/**
 * Bulk "Assign all to…" / "Reassign selected" (#3033). At most 100 cards per request;
 * `assigneeId: null` unassigns. The server checks each card on its own and answers per
 * card, so a mixed set comes back partly `assigned` and partly `skipped`.
 */
export const bulkAssignNeedsReassignment = (cardIds: number[], assigneeId: number | null) =>
  client
    .post<{ results: NeedsReassignmentAssignResult[] }>("/api/v1/needs-reassignment/assign/", {
      card_ids: cardIds,
      assignee_id: assigneeId,
    })
    .then((r) => r.data.results);


/**
 * The in-board cue (#3203, experimental): which cards on one board need a new assignee, and why.
 * Board admins only (owner ruling 2026-12-16: the flag tells its reader a teammate lost access),
 * so the board page calls this only when the reader's role is admin.
 */
export const getBoardNeedsReassignment = (boardId: number) =>
  client
    .get<BoardNeedsReassignment>(`/api/v1/boards/${boardId}/needs-reassignment/`)
    .then((r) => r.data);

import type { BoardFull, Card } from "../types";

/**
 * Display mirror of the server's `_require_own_content` (#3089): card content is
 * editable by its creator, board admins, site admins, the board owner and
 * moderators. The server stays the authority. Role gating (viewers and
 * collaborators edit nothing) is the caller's `canEdit`, not this file's.
 */

/** Whether this user may change content on cards other people created. */
export function canModifyOthersContent(board: BoardFull, userId: number | null | undefined): boolean {
  const role = board.current_user_role;
  if (role === "admin" || role === "site_admin") return true;
  if (userId == null) return false;
  return board.owner?.id === userId || !!board.members?.some((m) => m.user.id === userId && m.is_moderator);
}

/**
 * The same, widened for the hosted demo's published visitor (#1179), a plain
 * member whom the server lets edit others' cards. Only for writes the demo fence allows.
 */
export function canModifyOthersContentInDemo(board: BoardFull, userId: number | null | undefined, demoMode: boolean | undefined): boolean {
  return (!!demoMode && board.current_user_role === "member") || canModifyOthersContent(board, userId);
}

/** Per card. An unknown card, user or creator denies unless `canModifyOthers`. */
export function canEditCardContent(card: Pick<Card, "created_by"> | undefined, userId: number | null | undefined, canModifyOthers: boolean): boolean {
  return canModifyOthers || (userId != null && card?.created_by?.id === userId);
}

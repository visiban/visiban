/**
 * Preview as… a member (#3202): who can be previewed, and the banner's words.
 *
 * The descriptor comes from `POST /boards/{id}/preview/`; it never carries the
 * subject's content, only how the board renders for them.
 */
import type { BoardFull, BoardPreviewDescriptor, BoardUser, EffectiveBoardMember } from "../types";

/** Why a write is refused while a preview is on (a move that reached the board's own handler). */
export const PREVIEW_READ_ONLY_REASON = "Nothing on this board is saved while you preview it";

/**
 * The board as the preview renders it: read-only. One rule for every reader of
 * `current_user_role` under BoardView (card detail, card menu, keyboard and
 * palette card actions, sub-column steps, archived-card restore, filter admin
 * controls): they all see a viewer, so none of them offers a write. The real
 * role is untouched on the server, which still enforces it.
 */
export function previewBoard<B extends Pick<BoardFull, "current_user_role">>(board: B): B {
  return { ...board, current_user_role: "viewer" };
}

const PREVIEWABLE_ROLES = new Set(["member", "collaborator", "viewer"]);

/** Display name, or username when there is none. */
export function previewName(user: BoardUser): string {
  return user.display_name?.trim() || user.username;
}

/** The first word of the display name, for "from Sam's own switch". */
export function previewFirstName(user: BoardUser): string {
  return previewName(user).split(/\s+/)[0];
}

/**
 * Members the picker offers: members, collaborators and viewers who are not the
 * owner, the caller, a site admin or (when the row says so, which only a site
 * admin's rows do) an all-content user. The server is the
 * gate and answers one 404 for anyone else; this only keeps the list honest.
 */
export function previewableMembers(
  members: EffectiveBoardMember[],
  opts: { ownerId: number | null | undefined; callerId: number | null | undefined },
): EffectiveBoardMember[] {
  return members
    .filter(
      (m) =>
        PREVIEWABLE_ROLES.has(m.role) &&
        m.user.id !== opts.ownerId &&
        m.user.id !== opts.callerId &&
        !m.is_site_admin &&
        !m.has_all_content_access,
    )
    .sort((a, b) => previewName(a.user).localeCompare(previewName(b.user)));
}

/** The banner sentence for the column rules, naming the deciding layer every time. */
export function columnRulesSentence(d: BoardPreviewDescriptor): string {
  const state = d.show_column_rules ? "shown" : "hidden";
  switch (d.deciding_layer) {
    case "board_lock":
      return `Column rules: ${state}, from the board's Always show setting.`;
    case "own_switch":
      return d.subject
        ? `Column rules: ${state}, from ${previewFirstName(d.subject)}'s own switch.`
        : `Column rules: ${state}, from their own switch.`;
    default:
      return `Column rules: ${state}, from the site default.`;
  }
}

/** The whole banner text, as one string (also the screen-reader announcement). */
export function previewBannerText(d: BoardPreviewDescriptor): string {
  const who = d.subject ? previewName(d.subject) : "a member with default settings";
  const parts = [`Previewing as ${who}.`, columnRulesSentence(d)];
  if (d.subject) {
    parts.push("Their own filters, links to other boards, stars and notifications are not shown.");
  }
  parts.push("Nothing you change on this board is saved; your own view settings still are.");
  return parts.join(" ");
}

import client from "./client";
import { safeJoinToken } from "./joinToken";
import { patchSettings } from "./saveOrder";
import type { HealthHistory, GroupHistoryEntry, GroupHistoryPage, GroupMovePreview, GroupMoveResult, GroupExportEstimate, ImportGroupResponse, BoardUser, Group, GroupLabel, GroupMembership, GroupInviteLink, InviteEmailSent, Board, HealthStatus, Priority } from "../types";

/** First page only (50 groups). Use `listAllGroups` wherever the full set matters (#3029). */
export const listGroups = () =>
  client.get<{ results: Group[] }>("/api/v1/groups/").then((r) => r.data.results);

/**
 * Every group the caller can see, walking all pages at the 200 maximum (#3029).
 * `listGroups` reads one page of 50, so the drawer, the move picker and the
 * Groups page silently dropped every group after the 50th and drew a truncated
 * subgroup as a root. Same paged walk as `listAllBoards` (#2643).
 */
export const listAllGroups = async () => {
  const groups: Group[] = [];
  for (let offset = 0; ; ) {
    const { data } = await client.get<{ count: number; results: Group[] }>("/api/v1/groups/", { params: { offset, page_size: 200 } });
    groups.push(...data.results);
    offset += data.results.length;
    if (data.results.length === 0 || offset >= (data.count ?? offset)) return groups;
  }
};

export const createGroup = (data: { name: string; description?: string; parent?: number | null }) =>
  client.post<Group>("/api/v1/groups/", data).then((r) => r.data);

export const getGroup = (id: number) =>
  client.get<Group>(`/api/v1/groups/${id}/`).then((r) => r.data);

/**
 * `health_status` (#1133): null clears the group's own value so it inherits again.
 * `health_review_days` (#2244): 1-365, or null for off. Group admin only.
 * Two saves of the same field go out in turn, so the last one wins (#3524).
 */
export const updateGroup = (
  id: number,
  data: { name?: string; description?: string; health_status?: HealthStatus | null; health_review_days?: number | null },
) =>
  patchSettings<Group>(`group:${id}`, `/api/v1/groups/${id}/`, data, () => getGroup(id));

export const deleteGroup = (id: number) =>
  client.delete(`/api/v1/groups/${id}/`);

export const getGroupMembers = (id: number) =>
  client.get<GroupMembership[]>(`/api/v1/groups/${id}/members/`).then((r) => r.data);

/** One page of the members list (#3034 Access tab): `{count, offset, page_size, results}`; `count` is the server total of listed people. */
export const getGroupMembersPaged = (id: number, offset = 0, pageSize = 50) =>
  client
    .get<{ count: number; offset: number; page_size: number; results: GroupMembership[] }>(
      `/api/v1/groups/${id}/members/paged/`,
      { params: { offset, page_size: pageSize } },
    )
    .then((r) => r.data);

export const removeGroupMember = (groupId: number, userId: number) =>
  client.delete(`/api/v1/groups/${groupId}/members/${userId}/`);

export const updateGroupMemberRole = (groupId: number, userId: number, role: "admin" | "member" | "collaborator" | "viewer") =>
  client.patch<GroupMembership>(`/api/v1/groups/${groupId}/members/${userId}/`, { role }).then((r) => r.data);

export const getSubgroups = (id: number) =>
  client.get<Group[]>(`/api/v1/groups/${id}/subgroups/`).then((r) => r.data);

export const getGroupBoards = (id: number) =>
  client.get<Board[]>(`/api/v1/groups/${id}/boards/`).then((r) => r.data);

export const getGroupDescendantBoards = (id: number) =>
  client.get<Board[]>(`/api/v1/groups/${id}/descendant-boards/`).then((r) => r.data);

/** One page of the subtree's boards (#1779, endpoint from #1317): `{count, offset, page_size, results}`; `count` includes the group's own direct boards. */
export const getGroupDescendantBoardsPaged = (id: number, offset = 0, pageSize = 50) =>
  client
    .get<{ count: number; offset: number; page_size: number; results: Board[] }>(
      `/api/v1/groups/${id}/descendant-boards/paged/`,
      { params: { offset, page_size: pageSize } },
    )
    .then((r) => r.data);

export const createGroupBoard = (id: number, data: { name: string; description?: string; template?: string; swimlane_name?: string; example_cards?: boolean }) =>
  client.post<Board>(`/api/v1/groups/${id}/boards/`, data).then((r) => r.data);

export const listInviteLinks = (groupId: number) =>
  client.get<GroupInviteLink[]>(`/api/v1/groups/${groupId}/invite-links/`).then((r) => r.data);

/** A shareable group link never grants admin and always expires (#1727):
 *  `expiry_days` is 1-30, default 7, and `null` is refused. No invite,
 *  shareable or emailed, grants admin (#2006). */
export const createInviteLink = (
  groupId: number,
  data: { name?: string; role?: "member" | "collaborator" | "viewer"; expiry_days?: number; single_use?: boolean },
) =>
  client
    .post<GroupInviteLink>(`/api/v1/groups/${groupId}/invite-links/`, data)
    .then((r) => r.data);

export const sendInviteLinkEmail = (
  groupId: number,
  data: { email: string; role?: "member" | "collaborator" | "viewer" },
) =>
  client
    .post<InviteEmailSent>(`/api/v1/groups/${groupId}/invite-links/send/`, data)
    .then((r) => r.data);

export const revokeInviteLink = (groupId: number, linkId: number) =>
  client.delete(`/api/v1/groups/${groupId}/invite-links/${linkId}/`);

/** Public preview of a group invite link (GET /groups/join/<token>/). */
export interface JoinTokenPreview {
  group_id: number;
  group_name: string;
  role?: "admin" | "member" | "collaborator" | "viewer";
  /**
   * Whether sign-up would accept this link right now (#1481). Advisory only —
   * the registration endpoint still enforces. Absent on older backends.
   */
  can_register?: boolean;
}

export const resolveJoinToken = async (token: string) =>
  client.get<JoinTokenPreview>(`/api/v1/groups/join/${encodeURIComponent(safeJoinToken(token))}/`).then((r) => r.data);

export const joinGroup = async (token: string) =>
  client.post<Group>(`/api/v1/groups/join/${encodeURIComponent(safeJoinToken(token))}/`).then((r) => r.data);

export const transferGroupOwnership = (groupId: number, newOwnerId: number, confirmation: string) =>
  client.post(`/api/v1/groups/${groupId}/transfer-ownership/`, { new_owner_id: newOwnerId, confirmation }).then((r) => r.data);

// ------------------------------------------------------------------
// Group labels (shared label library)
// ------------------------------------------------------------------

export const createGroupLabel = (id: number, data: { name: string; color: string }) =>
  client.post<GroupLabel>(`/api/v1/groups/${id}/labels/`, data).then((r) => r.data);

export const updateGroupLabel = (groupId: number, labelId: number, data: { name?: string; color?: string }) =>
  client.patch<GroupLabel>(`/api/v1/groups/${groupId}/labels/${labelId}/`, data).then((r) => r.data);

export const deleteGroupLabel = (groupId: number, labelId: number) =>
  client.delete(`/api/v1/groups/${groupId}/labels/${labelId}/`);

// ------------------------------------------------------------------
// Board defaults (default member role, allowed priorities)
// ------------------------------------------------------------------

export const updateGroupBoardDefaults = (
  id: number,
  // `default_board_member_role` is deprecated (#1430): accepted and stored, but has no effect.
  data: { default_board_member_role?: "admin" | "member" | "collaborator" | "viewer"; allowed_priorities?: Priority[] },
) =>
  client.patch<Group>(`/api/v1/groups/${id}/board-defaults/`, data).then((r) => r.data);

// ------------------------------------------------------------------
// Group favorites (star / unstar)
// ------------------------------------------------------------------

export const starGroup = (id: number) =>
  client.post(`/api/v1/groups/${id}/star/`).then((r) => r.data);

export const unstarGroup = (id: number) =>
  client.delete(`/api/v1/groups/${id}/star/`);

export const listStarredGroups = () =>
  client.get<{ results: Group[] }>("/api/v1/groups/?starred=true").then((r) => r.data.results);

/**
 * Set or confirm the group's health status (#2242): the explicit action, the
 * only write that records a reconfirm (same status) or a note. `status` null
 * clears the group's own value (inherit). Group admin only.
 */
export const setGroupHealthStatus = (id: number, data: { status: HealthStatus | null; note?: string | null }) =>
  client.post<Group>(`/api/v1/groups/${id}/health-status/`, data).then((r) => r.data);

/** A group's History (#3032), newest first, 50 per page. Group admins only. */
export const getGroupHistory = (id: number, offset = 0) =>
  client
    .get<GroupHistoryPage>(`/api/v1/groups/${id}/history/`, { params: offset ? { offset } : undefined })
    .then((r) => r.data);

/** Undo a move (#3032): only its own actor, inside the window. Answers the undo's own History row. */
export const undoGroupMove = (groupId: number, entryId: number) =>
  client.post<GroupHistoryEntry>(`/api/v1/groups/${groupId}/history/${entryId}/undo/`).then((r) => r.data);

/** `parent` for the move endpoints: a group id, or "top" (preview) / null (move) for top level. */
const previewParent = (parent: number | null) => (parent === null ? "top" : String(parent));

/** Advisory access impact of moving `groupId` under `parent` (#3031). The move recomputes it. */
export const getMovePreview = (groupId: number, parent: number | null) =>
  client
    .get<GroupMovePreview>(`/api/v1/groups/${groupId}/move-preview/`, { params: { parent: previewParent(parent) } })
    .then((r) => r.data);

/** "See who": one page of the people a move would affect (#3031). */
export const getMovePreviewPeople = (groupId: number, parent: number | null, change: "lost" | "gained" | "role_changed" | "unchanged") =>
  client
    .get<{ count: number; results: BoardUser[] }>(`/api/v1/groups/${groupId}/move-preview/people/`, {
      params: { parent: previewParent(parent), change, page_size: 8 },
    })
    .then((r) => r.data);

/** Move a group (#3031). `card_assignment` defaults to keep and flag on the server. */
export const moveGroup = (groupId: number, parent: number | null, cardAssignment: "keep_flag" | "unassign") =>
  client
    .post<GroupMoveResult>(`/api/v1/groups/${groupId}/move/`, { parent, card_assignment: cardAssignment })
    .then((r) => r.data);

/** The group's last 20 health status changes, newest first (#2242). Needs access to the group itself. */
export const getGroupHealthHistory = (id: number) =>
  client.get<HealthHistory>(`/api/v1/groups/${id}/health-history/`).then((r) => r.data);

// ------------------------------------------------------------------
// Export and import a group as one file (#2972)
// ------------------------------------------------------------------

/** Which boards an export would include. Not counted against the export limit (the default per-user rate limit still applies), reads no board content. */
export const getGroupExportEstimate = (id: number, signal?: AbortSignal) =>
  client
    .get<GroupExportEstimate>(`/api/v1/groups/${id}/export/`, { params: { estimate: true }, signal })
    .then((r) => r.data);

/** The `filename` of a Content-Disposition header; null when the browser may not read it (cross-origin, #3444). */
function dispositionFilename(header: unknown): string | null {
  const match = typeof header === "string" ? /filename="?([^";]+)"?/i.exec(header) : null;
  return match ? match[1].trim() : null;
}

/**
 * The group's boards as one file. Through axios, not `window.open`: a refusal is
 * expected here and must be shown, not opened as raw JSON in a new tab. Its error
 * body is a Blob too; read it with `describeGroupExportError`.
 */
export const exportGroup = (id: number, signal?: AbortSignal) =>
  client
    .get<Blob>(`/api/v1/groups/${id}/export/`, { responseType: "blob", signal })
    .then((r) => ({ blob: r.data, filename: dispositionFilename(r.headers?.["content-disposition"]) }));

/** Create a new top-level group from a group export. `name` is sent only when it is not empty. */
export const importGroup = (file: File, name?: string) => {
  const formData = new FormData();
  formData.append("file", file);
  if (name) formData.append("name", name);
  return client.post<ImportGroupResponse>("/api/v1/groups/import/", formData).then((r) => r.data);
};

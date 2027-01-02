import client from "./client";
import { patchSettings } from "./saveOrder";
import { safeJoinToken, safeShareToken } from "./joinToken";
import type { BoardTimelineEntry, ClearExampleCardsResult, ChoiceUsageList, BoardAttentionCounts, BoardFeedRow, BoardSettingChange, AffectedEntryRequirement, EntryRequirementWarning, EntryEnforcement, EntryRequirementOperator, Board, BoardFull, HealthHistory, HealthStatus, BoardInviteLink, CreatedBoardInviteLink, InviteEmailSent, BoardExportLogEntry, BoardPreviewDescriptor, BoardPreviewLogEntry, BoardMembership, BoardRelations, BoardTemplate, BoardPublic, CardMovement, Column, Swimlane, Label, ShareActionResponse, CustomFieldDefinition, CustomFieldSet, CustomFieldType, NumberStyle, SwimlaneCustomFieldDefinition, ThresholdDirection, DimensionResolution, TrelloImportMapping, TrelloImportPreview, TrelloImportResult, ImportOptions, ImportBoardResponse, SampleBoardSummary, BoardSummary, ChildrenSettingBlockers, BoardDeleteImpact, DefaultChildBoardOptions, BoardFlows, SwimlaneDefaultTeamAccess, DimensionMatrix, WeightLimitsAction, WeightLimitsResult, WeightLimitsState } from "../types";
import type { AxiosProgressEvent } from "axios";
import type { LaneOrderSummary, LaneViewSeen, LaneViewState, LaneViewWrite } from "../types";

export type BoardRole = "admin" | "member" | "collaborator" | "viewer";

export const setBoardMember = (boardId: number, userId: number, role: BoardRole, is_moderator?: boolean) =>
  client.post<BoardMembership>(`/api/v1/boards/${boardId}/members/`, { user_id: userId, role, ...(is_moderator !== undefined && { is_moderator }) }).then((r) => r.data);

export const removeBoardMember = (boardId: number, userId: number) =>
  client.delete(`/api/v1/boards/${boardId}/members/${userId}/`);

// ------------------------------------------------------------------
// Board invites (#1444)
// ------------------------------------------------------------------

export type BoardInviteRole = "member" | "collaborator" | "viewer";

export const listBoardInviteLinks = (boardId: number) =>
  client.get<BoardInviteLink[]>(`/api/v1/boards/${boardId}/invite-links/`).then((r) => r.data);

/**
 * The board invite list caps past (used / expired / revoked) invites and says so in
 * headers (#1885): `X-Total-Count` is every invite, `X-Truncated` is true when older
 * past ones were left out (#2339). `listBoardInviteLinks` keeps its bare-array shape.
 */
export interface BoardInviteLinkPage {
  links: BoardInviteLink[];
  /** Server-reported number of invites, or `links.length` if the header is absent. */
  total: number;
  /** True when older past invites exist that are not in `links`. */
  truncated: boolean;
}

export const listBoardInviteLinksPage = (boardId: number): Promise<BoardInviteLinkPage> =>
  client.get<BoardInviteLink[]>(`/api/v1/boards/${boardId}/invite-links/`).then((r) => {
    const headerTotal = Number(r.headers?.["x-total-count"]);
    const truncated = String(r.headers?.["x-truncated"]).toLowerCase() === "true";
    return {
      links: r.data,
      total: Number.isFinite(headerTotal) ? Math.max(headerTotal, r.data.length) : r.data.length,
      truncated,
    };
  });

export const sendBoardInviteEmail = (
  boardId: number,
  data: { email: string; role?: BoardInviteRole; expiry_days?: 1 | 7 | 30 },
) =>
  client
    .post<InviteEmailSent>(`/api/v1/boards/${boardId}/invite-links/send/`, data)
    .then((r) => r.data);

/** Create a shareable invite link (#439). The response carries the raw
 * `token` once; the list never returns it. `expiry_days` is required — a
 * shareable board link never "never expires". */
export const createBoardInviteLink = (
  boardId: number,
  data: { name?: string; role?: BoardInviteRole; expiry_days: 1 | 7 | 30; single_use?: boolean },
) =>
  client
    .post<CreatedBoardInviteLink>(`/api/v1/boards/${boardId}/invite-links/`, data)
    .then((r) => r.data);

export const revokeBoardInviteLink = (boardId: number, linkId: number) =>
  client.delete(`/api/v1/boards/${boardId}/invite-links/${linkId}/`);

/** Public preview of a board invite (GET /boards/join/<token>/). 410 bodies
 * carry `code`: "used" | "expired" | "revoked"; an unknown token is a 404. */
export interface BoardJoinPreview {
  board_id: number;
  board_name: string;
  role: BoardInviteRole;
  /** Advisory: whether sign-up would accept this invite right now. */
  can_register: boolean;
}

export interface BoardJoinResult {
  board_id: number;
  board_name: string;
  role: BoardInviteRole;
  /** Whether this invite created the caller's board membership. False when
   * they already had equal or higher access. */
  created: boolean;
}

export const resolveBoardJoinToken = async (token: string) =>
  client.get<BoardJoinPreview>(`/api/v1/boards/join/${encodeURIComponent(safeJoinToken(token))}/`).then((r) => r.data);

export const joinBoard = async (token: string) =>
  client.post<BoardJoinResult>(`/api/v1/boards/join/${encodeURIComponent(safeJoinToken(token))}/`).then((r) => r.data);

/**
 * Live stale and blocked counts for the given boards (#3186), for Home. Boards the caller cannot
 * open are left out of the response. At most 200 ids (the server's cap).
 */
export const getBoardAttentionCounts = (boardIds: number[]) =>
  client
    .get<BoardAttentionCounts>("/api/v1/boards/attention-counts/", { params: { ids: boardIds.join(",") } })
    .then((r) => r.data);

/** Walks every page of the board list (#2570, #3362): one page is 50 rows, so a single request
 * silently drops the rest. */
const walkBoards = async (filter: Record<string, string>) => {
  const boards: Board[] = [];
  for (let offset = 0; ; ) {
    const { data } = await client.get<{ count: number; results: Board[] }>("/api/v1/boards/", { params: { ...filter, offset, page_size: 200 } });
    boards.push(...data.results);
    offset += data.results.length;
    if (data.results.length === 0 || offset >= (data.count ?? offset)) return boards;
  }
};

/** Every board the caller can see. */
export const listAllBoards = () => walkBoards({});

export const listBoardTemplates = () =>
  client.get<BoardTemplate[]>("/api/v1/boards/templates/").then((r) => r.data);

/** Every relation between two live cards of this board, for Relations view (#1387). */
export const getBoardRelations = (boardId: number, signal?: AbortSignal) =>
  client.get<BoardRelations>(`/api/v1/boards/${boardId}/relations/`, { signal }).then((r) => r.data);

// Sample board gallery (#1452). The file endpoint returns the raw export; the
// caller wraps it in a File and posts it through importBoard unchanged.
export const listSampleBoards = (signal?: AbortSignal) =>
  client.get<SampleBoardSummary[]>("/api/v1/boards/samples/", { signal }).then((r) => r.data);

export const getSampleBoardFile = (id: string, signal?: AbortSignal) =>
  client.get<Blob>(`/api/v1/boards/samples/${encodeURIComponent(id)}/`, { responseType: "blob", signal }).then((r) => r.data);

/** A sample with its child board, as one group export (#3507). Only for a sample with a `child_sample_id`. */
export const getSampleBundleFile = (id: string, signal?: AbortSignal) =>
  client.get<Blob>(`/api/v1/boards/samples/${encodeURIComponent(id)}/bundle/`, { responseType: "blob", signal }).then((r) => r.data);

export const createBoard = (data: { name: string; description?: string; template?: string; swimlane_name?: string; example_cards?: boolean }) =>
  client.post<Board>("/api/v1/boards/", data).then((r) => r.data);

/** Deletes the board's untouched example cards (#970). Board admins only; safe to repeat. */
export const clearExampleCards = (boardId: number) =>
  client.post<ClearExampleCardsResult>(`/api/v1/boards/${boardId}/clear-example-cards/`).then((r) => r.data);

export const getBoard = (id: number) =>
  client.get<Board>(`/api/v1/boards/${id}/`).then((r) => r.data);

/**
 * A board's columns (#2549: the parent board's Needed options). The list endpoint is limit/offset paged
 * (`{count, offset, page_size, results}`, 50 by default, no `next`), so this asks for the maximum page and
 * advances `offset` until `count` is reached: a board with more columns must still offer every later column.
 * A bare-list response (no pagination) is returned as is.
 */
export const getColumns = async (boardId: number): Promise<Column[]> => {
  const all: Column[] = [];
  for (let offset = 0; ; ) {
    const { data } = await client.get<Column[] | { count: number; results: Column[] }>(
      `/api/v1/boards/${boardId}/columns/`,
      { params: { offset, page_size: 200 } },
    );
    if (Array.isArray(data)) return data;
    all.push(...data.results);
    offset += data.results.length;
    if (data.results.length === 0 || offset >= data.count) return all;
  }
};

export const getBoardFull = (id: number) =>
  client.get<BoardFull>(`/api/v1/boards/${id}/full/`).then((r) => r.data);

export const updateBoard = (id: number, data: Partial<Board>) =>
  client.put<Board>(`/api/v1/boards/${id}/`, data).then((r) => r.data);

/** Two saves of the same setting go out in turn, so the last one wins (#3524). */
export const patchBoard = (id: number, data: Record<string, unknown>) =>
  patchSettings<Board>(`board:${id}`, `/api/v1/boards/${id}/`, data, () => getBoard(id));

/** #2894: the board's weight limits and what switching them to card counts would set. Board admins only. */
export const getWeightLimits = (id: number) =>
  client.get<WeightLimitsState>(`/api/v1/boards/${id}/weight-limits/`).then((r) => r.data);

/** #2894: switch the weight limits to card counts, remove them, or restore them after a switch. */
export const applyWeightLimits = (id: number, action: WeightLimitsAction) =>
  client.post<WeightLimitsResult>(`/api/v1/boards/${id}/weight-limits/`, { action }).then((r) => r.data);

export const deleteBoard = (id: number) =>
  client.delete(`/api/v1/boards/${id}/`);

export const moveBoardToGroup = (boardId: number, groupId: number | null) =>
  client.post<Board>(`/api/v1/boards/${boardId}/move-group/`, { group_id: groupId }).then((r) => r.data);

export const starBoard = (id: number) =>
  client.post<Board>(`/api/v1/boards/${id}/star/`).then((r) => r.data);

export const unstarBoard = (id: number) =>
  client.delete<Board>(`/api/v1/boards/${id}/star/`).then((r) => r.data);

export const listStarredBoards = () => walkBoards({ starred: "true" });

// Columns
export const createColumn = (boardId: number, data: { name: string; color?: string; wip_limit?: number; weight_limit?: number }) =>
  client.post<Column>(`/api/v1/boards/${boardId}/columns/`, data).then((r) => r.data);

export const updateColumn = (boardId: number, colId: number, data: Partial<Column>) =>
  client.put<Column>(`/api/v1/boards/${boardId}/columns/${colId}/`, data).then((r) => r.data);

/** PATCH one or more column fields. Unlike `updateColumn` (PUT, which requires
 *  `name`), it sends only what it is given, so it never clobbers a concurrent
 *  edit to another field (#2156). */
export const patchColumn = (boardId: number, colId: number, data: Partial<Column>) =>
  client.patch<Column>(`/api/v1/boards/${boardId}/columns/${colId}/`, data).then((r) => r.data);

/** Staleness setting changes, newest first (#2913). Board admins only (403 otherwise). */
export const getStalenessChanges = (boardId: number) =>
  client
    .get<{ results: BoardSettingChange[] }>(`/api/v1/boards/${boardId}/setting-changes/`, { params: { group: "staleness", page_size: 1 } })
    .then((r) => r.data.results);

/** One row of an entry-requirements save (#1923): exactly one of `field_uid` / `field_set_uid`. */
export interface EntryRequirementWrite {
  field_uid?: string;
  field_set_uid?: string;
  operator: EntryRequirementOperator;
  operand?: string | null;
}

/** Replace a column's entry requirements and mode (#1923). Board admins only; returns the column. */
export const saveEntryRequirements = (
  boardId: number, colId: number,
  data: { entry_enforcement: EntryEnforcement | null; requirements: EntryRequirementWrite[] },
) => client.put<Column>(`/api/v1/boards/${boardId}/columns/${colId}/entry-requirements/`, data).then((r) => r.data);

/** What an entry-requirements save would hold back (#2649): the cards in `source_column` (the column just
 *  before, or null for the first column) that miss the proposed requirements, and how many of those a Block
 *  or Hard save would newly refuse. */
export interface EntryRequirementsPreview {
  source_column: { id: number; name: string } | null;
  cards: number;
  newly_blocked: number;
}

/** Dry run of `saveEntryRequirements` (#2649): same body, saves nothing. Board admins only. */
export const previewEntryRequirements = (
  boardId: number, colId: number,
  data: { entry_enforcement: EntryEnforcement | null; requirements: EntryRequirementWrite[] },
) => client.post<EntryRequirementsPreview>(`/api/v1/boards/${boardId}/columns/${colId}/entry-requirements-preview/`, data).then((r) => r.data);

export const deleteColumn = (boardId: number, colId: number) =>
  client.delete(`/api/v1/boards/${boardId}/columns/${colId}/`);

export const reorderColumns = (boardId: number, order: number[]) =>
  client.post<Column[]>(`/api/v1/boards/${boardId}/columns/reorder/`, { order }).then((r) => r.data);

// Swimlanes
export const createSwimlane = (boardId: number, data: { name: string; contact_email?: string; color?: string }) =>
  client.post<Swimlane>(`/api/v1/boards/${boardId}/swimlanes/`, data).then((r) => r.data);

/** Default team members skipped on the child boards this lane feeds (#2211, admins only). */
export const getSwimlaneDefaultTeamAccess = (boardId: number, swimlaneId: number) =>
  client
    .get<SwimlaneDefaultTeamAccess>(`/api/v1/boards/${boardId}/swimlanes/${swimlaneId}/default-team-access/`)
    .then((r) => r.data);

export const updateSwimlane = (boardId: number, swimlaneId: number, data: Partial<Swimlane>) =>
  client.put<Swimlane>(`/api/v1/boards/${boardId}/swimlanes/${swimlaneId}/`, data).then((r) => r.data);

// PATCH, not PUT: a body with only the changed fields (e.g. `health_status`,
// #2243) is a partial update; PUT requires `name`.
export const patchSwimlane = (boardId: number, swimlaneId: number, data: Partial<Swimlane>) =>
  client.patch<Swimlane>(`/api/v1/boards/${boardId}/swimlanes/${swimlaneId}/`, data).then((r) => r.data);

export const deleteSwimlane = (boardId: number, swimlaneId: number) =>
  client.delete(`/api/v1/boards/${boardId}/swimlanes/${swimlaneId}/`);

export const reorderSwimlanes = (boardId: number, order: number[]) =>
  client.post<Swimlane[]>(`/api/v1/boards/${boardId}/swimlanes/reorder/`, { order }).then((r) => r.data);

/** Why a board order changed, recorded on the `swimlane.reordered` event (#2699). */
export type BoardOrderReason =
  /** `sort_field` is null when the sort used an admin-only lane field (#2886). */
  | { reason: "sort"; sort_field: string | null; card_filters: string[] }
  | { reason: "undo" }
  | { reason: "restore" }
  /** A lane moved by hand, by drag or keyboard (#2701). */
  | { reason: "manual" };

/**
 * "Save as board order" (#2699): the reorder call with the order the preview was
 * built from. A 409 `board_order_changed` (someone changed it meanwhile) rejects
 * with the axios error; its body names `changed_by` and the current `swimlanes`.
 */
export const saveBoardOrder = (boardId: number, order: number[], expectedOrder: number[], boardOrder: BoardOrderReason) =>
  client
    .post<Swimlane[]>(`/api/v1/boards/${boardId}/swimlanes/reorder/`, { order, expected_order: expectedOrder, board_order: boardOrder })
    .then((r) => r.data);

export type { BoardFeedRow };

/**
 * A page of the board change feed. `event` (1.3+, #2699) narrows it to the
 * listed types; the Activity drawer reads saved board-order changes this way.
 * `held_back` (1.3+, #2089) is true when a write was still committing, so the
 * page is empty although newer events may exist; absent from an older server.
 */
export const getBoardEvents = (
  boardId: number,
  params: { after?: number; limit?: number; event?: string } = {},
  { signal }: { signal?: AbortSignal } = {},
) =>
  client
    .get<{ results: BoardFeedRow[]; next_cursor: number | null; held_back?: boolean }>(`/api/v1/boards/${boardId}/events/`, { params, signal })
    .then((r) => r.data);

// Analytics
export const getBoardSummary = (id: number, { signal }: { signal?: AbortSignal } = {}) =>
  client.get<BoardSummary>(`/api/v1/boards/${id}/summary/`, { signal }).then((r) => r.data);

/**
 * Optional flow filters for `getBoardAnalytics`, as on the `metrics/*` endpoints (#2280).
 * `null` means "not set" (the Analytics page's filter state, #2261); both are left out of the query.
 */
export interface BoardAnalyticsFilters {
  swimlaneId?: number | null
  labelId?: number | null
  /** #2754: one visible parent's children; the server refuses any other id with the one fixed 400. */
  parentId?: number | null
  /** #3020: leave External blocks out of `blocked`; sent only when true. */
  excludeExternalBlocks?: boolean
  /** #3105: an explicit window (`YYYY-MM-DD`, inclusive); when both are set they replace `days`. */
  fromDate?: string
  toDate?: string
}

export const getBoardAnalytics = (
  id: number,
  days = 30,
  stalledDays?: number,
  filters: BoardAnalyticsFilters = {},
  limit?: number,
  // Cancels a superseded request (#2776).
  { signal }: { signal?: AbortSignal } = {},
) =>
  client
    .get(`/api/v1/boards/${id}/analytics/`, {
      signal,
      params: {
        ...(filters.fromDate && filters.toDate ? { from_date: filters.fromDate, to_date: filters.toDate } : { days }),
        ...(stalledDays !== undefined && { stalled_days: stalledDays }),
        // Caps the stalled_cards of all swimlanes together (#2429; stalled_cards_total keeps each count)
        // and the swimlane rows (#2548; swimlanes_total keeps the count).
        ...(limit !== undefined && { limit }),
        ...(filters.swimlaneId != null && { swimlane_id: filters.swimlaneId }),
        ...(filters.labelId != null && { label_id: filters.labelId }),
        ...(filters.parentId != null && { parent_id: filters.parentId }),
        ...(filters.excludeExternalBlocks && { exclude_external_blocks: true }),
      },
    })
    .then((r) => r.data);

export const getBoardMovements = (boardId: number, params: Record<string, string> = {}) =>
  client.get<{ results: CardMovement[]; count: number; offset: number; page_size: number }>(`/api/v1/boards/${boardId}/movements/`, { params }).then((r) => r.data);

/** One page of the board's activity (#446). Pass `next_cursor` back as `cursor`, with the same filters. */
export const getBoardTimeline = (boardId: number, params: Record<string, string> = {}) =>
  client.get<{ results: BoardTimelineEntry[]; next_cursor: string | null }>(`/api/v1/boards/${boardId}/timeline/`, { params }).then((r) => r.data);

/**
 * The movement-history CSV for the current History filters. Served only when an
 * enterprise export backend is registered (`capabilities.movement_export`); the
 * caller must not offer it otherwise, since OSS answers with the JSON page.
 * Fetched as a blob, not opened in a new tab, so a refusal can be shown.
 */
export const exportBoardMovementsCsv = (boardId: number, params: Record<string, string> = {}) =>
  client
    .get<Blob>(`/api/v1/boards/${boardId}/movements/`, { params: { ...params, export: "csv" }, responseType: "blob" })
    .then((r) => ({
      blob: r.data,
      filename:
        /filename="?([^";]+)"?/i.exec(String(r.headers["content-disposition"] ?? ""))?.[1] ??
        `board-${boardId}-movement-history.csv`,
    }));

// Export
export const exportBoardCsv = (boardId: number) => {
  window.open(`${client.defaults.baseURL}/api/v1/boards/${boardId}/export/`, '_blank');
};

export const exportBoardJson = (boardId: number) => {
  window.open(`${client.defaults.baseURL}/api/v1/boards/${boardId}/export/?format=json`, '_blank');
};

// #2897: export with files, a .zip of the JSON export plus the card files.
export const exportBoardZip = (boardId: number) => {
  window.open(`${client.defaults.baseURL}/api/v1/boards/${boardId}/export/?format=zip`, '_blank');
};

/** What the export dialog says before a download: the size of an export with files
 *  (#2897), and the parent/child links no single-board export carries (#3512). */
export interface BoardExportFilesEstimate {
  file_count: number;
  file_bytes: number;
  max_bytes: number;
  /** Links to cards on boards the viewer can open. Links to other boards are not counted. */
  links_left_out: number;
  /** Whether the viewer can export the board's group; null when it is not directly in one. */
  can_export_group: boolean | null;
}

export const getBoardExportFilesEstimate = (boardId: number) =>
  client
    .get<BoardExportFilesEstimate>(`/api/v1/boards/${boardId}/export/`, { params: { format: 'zip', estimate: 'true' } })
    .then((r) => r.data);

// #842 — admin-only export audit history. Paginated by the viewset's default paginator.
export const getBoardExportHistory = (
  boardId: number,
  params: Record<string, string | number> = {},
) =>
  client
    .get<{ results: BoardExportLogEntry[]; count: number; next: string | null; previous: string | null }>(
      `/api/v1/boards/${boardId}/export-history/`,
      { params },
    )
    .then((r) => r.data);

// #3202 — Preview as… a member (experimental in 1.3). `subject` is a user id or
// "default" (a member with default settings). Board admins only; every
// non-previewable subject answers one 404.
export const startBoardPreview = (boardId: number, subject: number | "default") =>
  client
    .post<BoardPreviewDescriptor>(`/api/v1/boards/${boardId}/preview/`, { subject })
    .then((r) => r.data);

// #3202 — admin-only preview history, newest first. The server pages it with the standard
// offset envelope (`OffsetCountPagination`): `offset` and `page_size` in, the same two echoed back.
export const getBoardPreviewHistory = (
  boardId: number,
  params: { offset?: number; page_size?: number } = {},
) =>
  client
    .get<{ count: number; offset: number; page_size: number; results: BoardPreviewLogEntry[] }>(
      `/api/v1/boards/${boardId}/preview-history/`,
      { params },
    )
    .then((r) => r.data);

// Labels
export const listLabels = (boardId: number) =>
  client.get<Label[]>(`/api/v1/boards/${boardId}/labels/`).then((r) => r.data);

export const createLabel = (boardId: number, data: { name: string; color?: string }) =>
  client.post<Label>(`/api/v1/boards/${boardId}/labels/`, data).then((r) => r.data);

// Field sets (#2570)
export type FieldSetWrite = Partial<Pick<CustomFieldSet, "name" | "description" | "default_size" | "scope" | "swimlanes" | "field_ids">>;
export const listFieldSets = (boardId: number) =>
  client.get<CustomFieldSet[]>(`/api/v1/boards/${boardId}/field-sets/`).then((r) => r.data);
export const createFieldSet = (boardId: number, data: FieldSetWrite) =>
  client.post<CustomFieldSet>(`/api/v1/boards/${boardId}/field-sets/`, data).then((r) => r.data);
export const updateFieldSet = (boardId: number, setId: number, data: FieldSetWrite) =>
  client.patch<CustomFieldSet>(`/api/v1/boards/${boardId}/field-sets/${setId}/`, data).then((r) => r.data);
export const deleteFieldSet = (boardId: number, setId: number) =>
  client.delete(`/api/v1/boards/${boardId}/field-sets/${setId}/`);
/** Dry runs (#1923, owner Q3): the entry requirements a delete or an edit of a set would widen to every lane. Nothing is written. */
export const previewDeleteFieldSet = (boardId: number, setId: number) =>
  client.delete<{ affected_requirements?: AffectedEntryRequirement[] }>(`/api/v1/boards/${boardId}/field-sets/${setId}/?dry_run=true`)
    .then((r) => r.data?.affected_requirements ?? []);
export const previewUpdateFieldSet = (boardId: number, setId: number, data: FieldSetWrite) =>
  client.patch<{ affected_requirements?: AffectedEntryRequirement[] }>(`/api/v1/boards/${boardId}/field-sets/${setId}/?dry_run=true`, data)
    .then((r) => r.data?.affected_requirements ?? []);
export const reorderFieldSets = (boardId: number, order: number[]) =>
  client.post<CustomFieldSet[]>(`/api/v1/boards/${boardId}/field-sets/reorder/`, { order }).then((r) => r.data);
export const copyFieldSet = (boardId: number, data: { source_board: number; source_set: number; name?: string }) =>
  client.post<CustomFieldSet>(`/api/v1/boards/${boardId}/field-sets/copy/`, data).then((r) => r.data);

// Custom fields (#371)
export const listCustomFieldDefinitions = (boardId: number) =>
  client.get<CustomFieldDefinition[]>(`/api/v1/boards/${boardId}/custom-fields/`).then((r) => r.data);

/** One definition, with a fresh server-computed `has_values` (#2202). */
export const getCustomFieldDefinition = (boardId: number, fieldId: number) =>
  client.get<CustomFieldDefinition>(`/api/v1/boards/${boardId}/custom-fields/${fieldId}/`).then((r) => r.data);

export const createCustomFieldDefinition = (boardId: number, data: {
  name: string;
  field_type: CustomFieldType;
  choices?: string[];
  help_text?: string;
  number_prefix?: string;
  number_suffix?: string;
  number_decimals?: number | null;
  number_style?: NumberStyle;
  choice_colors?: Record<string, string>;
  threshold_direction?: ThresholdDirection;
  threshold_warn?: number | null;
  threshold_alert?: number | null;
  threshold_warn_days?: number | null;
  threshold_alert_days?: number | null;
  threshold_low_alert?: number | null;
  threshold_low_warn?: number | null;
  threshold_high_warn?: number | null;
  threshold_high_alert?: number | null;
  threshold_warn_date?: string | null;
  threshold_alert_date?: string | null;
  /** #1921: a dimension dropdown (a track). */
  is_dimension?: boolean;
  choice_resolutions?: Record<string, DimensionResolution>;
}) =>
  client.post<CustomFieldDefinition>(`/api/v1/boards/${boardId}/custom-fields/`, data).then((r) => r.data);

export const updateCustomFieldDefinition = (
  boardId: number,
  fieldId: number,
  data: Partial<Pick<CustomFieldDefinition, "name" | "field_type" | "choices" | "help_text" | "show_on_card" | "number_prefix" | "number_suffix" | "number_decimals" | "number_style" | "choice_colors" | "is_dimension" | "choice_resolutions" | "threshold_direction" | "threshold_warn" | "threshold_alert" | "threshold_warn_days" | "threshold_alert_days" | "threshold_low_alert" | "threshold_low_warn" | "threshold_high_warn" | "threshold_high_alert" | "threshold_warn_date" | "threshold_alert_date">> & {
    /** #3489: `{old choice: new choice}` on a dimension; the server updates the cards holding the old name. */
    choice_renames?: Record<string, string>;
  }
) =>
  client.patch<CustomFieldDefinition & { entry_requirement_warnings?: EntryRequirementWarning[] }>(`/api/v1/boards/${boardId}/custom-fields/${fieldId}/`, data).then((r) => r.data);

/** Live and archived card counts per choice of a dropdown field; board admins only (#3489). */
export const getChoiceUsage = (boardId: number, fieldId: number) =>
  client.get<ChoiceUsageList>(`/api/v1/boards/${boardId}/custom-fields/${fieldId}/choice-usage/`).then((r) => r.data);

export const deleteCustomFieldDefinition = (boardId: number, fieldId: number) =>
  client.delete(`/api/v1/boards/${boardId}/custom-fields/${fieldId}/`);

export const reorderCustomFields = (boardId: number, order: number[]) =>
  client.post<CustomFieldDefinition[]>(`/api/v1/boards/${boardId}/custom-fields/reorder/`, { order }).then((r) => r.data);

// Swimlane (row) custom fields (#1140). A separate endpoint from the card
// fields above, not a scoped variant of it: the two are independent per-board
// schemas with their own caps and their own id space. Row *values* need no
// endpoint here — they ride on updateSwimlane.
export const listSwimlaneCustomFieldDefinitions = (boardId: number) =>
  client.get<SwimlaneCustomFieldDefinition[]>(`/api/v1/boards/${boardId}/swimlane-custom-fields/`).then((r) => r.data);

export const createSwimlaneCustomFieldDefinition = (boardId: number, data: {
  name: string;
  field_type: CustomFieldType;
  choices?: string[];
  help_text?: string;
  is_admin_only?: boolean;
  number_prefix?: string;
  number_suffix?: string;
  number_decimals?: number | null;
  number_style?: NumberStyle;
  choice_colors?: Record<string, string>;
  threshold_direction?: ThresholdDirection;
  threshold_warn?: number | null;
  threshold_alert?: number | null;
  threshold_warn_days?: number | null;
  threshold_alert_days?: number | null;
  threshold_low_alert?: number | null;
  threshold_low_warn?: number | null;
  threshold_high_warn?: number | null;
  threshold_high_alert?: number | null;
  threshold_warn_date?: string | null;
  threshold_alert_date?: string | null;
}) =>
  client.post<SwimlaneCustomFieldDefinition>(`/api/v1/boards/${boardId}/swimlane-custom-fields/`, data).then((r) => r.data);

export const updateSwimlaneCustomFieldDefinition = (
  boardId: number,
  fieldId: number,
  data: Partial<Pick<SwimlaneCustomFieldDefinition, "name" | "field_type" | "choices" | "help_text" | "show_on_row" | "is_admin_only" | "number_prefix" | "number_suffix" | "number_decimals" | "number_style" | "choice_colors" | "band_visibility" | "threshold_direction" | "threshold_warn" | "threshold_alert" | "threshold_warn_days" | "threshold_alert_days" | "threshold_low_alert" | "threshold_low_warn" | "threshold_high_warn" | "threshold_high_alert" | "threshold_warn_date" | "threshold_alert_date">>
) =>
  client.patch<SwimlaneCustomFieldDefinition>(`/api/v1/boards/${boardId}/swimlane-custom-fields/${fieldId}/`, data).then((r) => r.data);

export const deleteSwimlaneCustomFieldDefinition = (boardId: number, fieldId: number) =>
  client.delete(`/api/v1/boards/${boardId}/swimlane-custom-fields/${fieldId}/`);

export const reorderSwimlaneCustomFields = (boardId: number, order: number[]) =>
  client.post<SwimlaneCustomFieldDefinition[]>(`/api/v1/boards/${boardId}/swimlane-custom-fields/reorder/`, { order }).then((r) => r.data);

export const importBoard = (file: File, name?: string, groupId?: number, options?: ImportOptions) => {
  const formData = new FormData();
  formData.append('file', file);
  if (name) formData.append('name', name);
  if (groupId) formData.append('group_id', String(groupId));
  // Selective import (#119): the endpoint is multipart, so options travel as a
  // JSON string. Omitted entirely when everything is included (the default)
  // and no date shift is requested (#1452), so a default import sends exactly
  // what it did before the field existed. Any date-shift key (#1452, #1949:
  // shift_dates, shift_dates_from, shift_dates_to) is a real request and is sent.
  const dateShift = options?.shift_dates !== undefined || !!options?.shift_dates_from || !!options?.shift_dates_to;
  // `import_members: true` (#1441) is the opt-in, so it is a real request too.
  if (options && (Object.values(options).some((v) => v === false) || dateShift || options.import_members === true)) {
    formData.append('options', JSON.stringify(options));
  }
  return client.post<ImportBoardResponse>('/api/v1/boards/import/', formData).then((r) => r.data);
};

// Trello import (#456). Stateless two-step flow: preview with dry_run, then
// re-upload the same file with the chosen mapping to confirm.
const TRELLO_IMPORT_URL = "/api/v1/boards/import/trello/";

interface TrelloRequestOptions {
  groupId?: number;
  signal?: AbortSignal;
  onUploadProgress?: (e: AxiosProgressEvent) => void;
}

export const previewTrelloImport = (file: File, opts: TrelloRequestOptions = {}) => {
  const formData = new FormData();
  formData.append("file", file);
  if (opts.groupId) formData.append("group_id", String(opts.groupId));
  return client
    .post<TrelloImportPreview>(`${TRELLO_IMPORT_URL}?dry_run=true`, formData, {
      signal: opts.signal,
      onUploadProgress: opts.onUploadProgress,
    })
    .then((r) => r.data);
};

export const confirmTrelloImport = (
  file: File,
  params: { name?: string; mapping: TrelloImportMapping; fileSha256?: string },
  opts: TrelloRequestOptions = {},
) => {
  const formData = new FormData();
  formData.append("file", file);
  if (params.name) formData.append("name", params.name);
  if (opts.groupId) formData.append("group_id", String(opts.groupId));
  formData.append("mapping", JSON.stringify(params.mapping));
  if (params.fileSha256) formData.append("file_sha256", params.fileSha256);
  return client
    .post<TrelloImportResult>(`${TRELLO_IMPORT_URL}?confirm=true`, formData, {
      signal: opts.signal,
      onUploadProgress: opts.onUploadProgress,
      // The import runs synchronously server-side; allow a large board time
      // to finish rather than inheriting any future global default.
      timeout: 300_000,
    })
    .then((r) => r.data);
};

// Share link
export const getPublicBoard = async (token: string) =>
  client.get<BoardPublic>(`/api/share/${safeShareToken(token)}/`).then((r) => r.data);

// expiresInDays = null → never expires; allowed values: 7, 30, 90.
// The backend rejects anything else with 400 — keep this list in sync.
// The default here stays null to match the API, where a missing or null
// expires_in_days means "never expires"; the Sharing tab pre-selects 30 days
// and passes it explicitly (#1865).
export type ShareTtlDays = 7 | 30 | 90 | null;

export const enableBoardSharing = (boardId: number, expiresInDays: ShareTtlDays = null) =>
  client
    .post<ShareActionResponse>(`/api/v1/boards/${boardId}/share/`, { expires_in_days: expiresInDays })
    .then((r) => r.data);

export const disableBoardSharing = (boardId: number) =>
  client.delete(`/api/v1/boards/${boardId}/share/`);

/**
 * Set or confirm the board's health status (#2242): the explicit action, the
 * only write that records a reconfirm (same status) or a note. `status` null
 * clears the board's own value (inherit). Board admin only.
 */
export const setBoardHealthStatus = (id: number, data: { status: HealthStatus | null; note?: string | null }) =>
  client.post<Board>(`/api/v1/boards/${id}/health-status/`, data).then((r) => r.data);

/**
 * Set or confirm a lane's pin (#2248): the explicit action, the only writer of
 * a note and of a same-value reconfirm. Board admins only. Returns the lane.
 */
export const setSwimlaneHealthStatus = (
  boardId: number, swimlaneId: number, data: { status: HealthStatus | null; note?: string | null },
) => client.post<Swimlane>(`/api/v1/boards/${boardId}/swimlanes/${swimlaneId}/health-status/`, data).then((r) => r.data);

/** A lane's last 20 health status changes, newest first (#2248). Any board role. */
export const getSwimlaneHealthHistory = (boardId: number, swimlaneId: number) =>
  client.get<HealthHistory>(`/api/v1/boards/${boardId}/swimlanes/${swimlaneId}/health-history/`).then((r) => r.data);

/** The board's last 20 health status changes, newest first (#2242). Any board role. */
export const getBoardHealthHistory = (id: number) =>
  client.get<HealthHistory>(`/api/v1/boards/${id}/health-history/`).then((r) => r.data);

/**
 * Recompute the board's auto health status now (#2245): the same code path as
 * the nightly job. Board admin only; 409 `health_auto_disabled` while auto
 * health is off; throttled to 30 per hour per user (429).
 */
export const recomputeBoardHealth = (id: number) =>
  client.post<{ board: Board; swimlanes: Swimlane[] }>(`/api/v1/boards/${id}/health-recompute/`).then((r) => r.data);

/** Body of `PUT .../columns/{id}/stage/` (#1102/#1921). Every key optional; omitted = unchanged. */
export interface StageSettingsBody {
  /** `[]` (a plain column) or 2 to 4 entries; an entry with `id` keeps (and may rename) that sub-column. */
  sub_columns?: { id?: number; name: string }[];
  /** Ordered ids of the board's dimension fields. */
  tracks?: number[];
  /** Replaces the lane exceptions for this stage's tracks. */
  not_applicable?: { swimlane_id: number; field_id: number }[];
}

/** One sub-column's cards, active and archived, from `GET .../stage-card-counts/` (#2368). */
export interface StageSubColumnCardCount {
  id: number;
  cards: number;
  archived_cards: number;
}

/**
 * Board admins only (#2368). Per-sub-column counts, archived cards included,
 * for the Stage settings "N cards will move" summary: a stage save remaps
 * archived cards too, and the board payload does not carry them.
 */
export const getStageCardCounts = (boardId: number, colId: number) =>
  client.get<{ sub_columns: StageSubColumnCardCount[] }>(
    `/api/v1/boards/${boardId}/columns/${colId}/stage-card-counts/`,
  ).then((r) => r.data.sub_columns);

/** Board admins only. The response's `remapped` lists cards whose `gates_passed` changed. */
export const saveColumnStage = (boardId: number, colId: number, data: StageSettingsBody) =>
  client.put<{ column: Column; remapped: StageRemapEntry[] }>(
    `/api/v1/boards/${boardId}/columns/${colId}/stage/`, data,
  ).then((r) => r.data);

/** One card a stage edit remapped (#1102). `archived` and `moved` since 1.3 (#3116); absent from older servers. */
export interface StageRemapEntry {
  id: number;
  gates_passed: number;
  version: number;
  archived?: boolean;
  /** True only when the card's own sub-column was removed and it now sits in another; false for a re-index (a reorder). */
  moved?: boolean;
}

/**
 * The `stage` section of a configuration save (#3116): the stage PUT's keys, where a track or an exception's
 * `field_id` may be a string naming a `tracks_fields` ref (a dimension dropdown the save creates).
 */
export interface ColumnConfigurationStage {
  sub_columns?: { id?: number; name: string }[];
  tracks?: (number | string)[];
  not_applicable?: { swimlane_id: number; field_id: number | string }[];
}

/** A track field the save creates (`ref`) or renames (`id`). */
export type ColumnConfigurationTrackField = { ref: string; name: string } | { id: number; name: string };

/** Body of `PUT .../columns/{id}/configuration/` (#3116): every section saved or none. */
export interface ColumnConfigurationBody {
  /** The column PATCH's fields, partial. Required; `{}` changes no field. */
  column: Partial<Column>;
  stage?: ColumnConfigurationStage;
  tracks_fields?: ColumnConfigurationTrackField[];
  /** The values last read; one that no longer matches is a 409 and nothing is saved. */
  base?: {
    column?: Partial<Column>;
    /** `not_applicable` (#3116): the stage's lane exceptions as last read, in any order. A save that sends exceptions
     *  replaces them all, so without it another admin's exception edit would be undone with no 409. */
    stage?: { sub_columns?: { id: number; name: string }[]; tracks?: number[]; not_applicable?: { swimlane_id: number; field_id: number }[] };
  };
}

/** The 409 body when a `base` value no longer matches: each changed value, the server's (`current`) and the sent base. */
export interface ColumnConfigurationConflict {
  code: "configuration_conflict";
  detail: string;
  conflicts: {
    column?: Record<string, { current: unknown; base: unknown }>;
    stage?: Record<string, { current: unknown; base: unknown }>;
  };
}

/** Board admins only. All or nothing: a 400 is keyed by section (`column`, `stage`, `tracks_fields`, `base`). */
export const saveColumnConfiguration = (boardId: number, colId: number, data: ColumnConfigurationBody) =>
  client.put<{ column: Column; remapped: StageRemapEntry[] }>(
    `/api/v1/boards/${boardId}/columns/${colId}/configuration/`, data,
  ).then((r) => r.data);

// ── Two-tier child cards (#2208) ─────────────────────────────────────────────

/** `GET /boards/{id}/children-setting-blockers/` (board admin). */
export const getChildrenSettingBlockers = (id: number) =>
  client.get<ChildrenSettingBlockers>(`/api/v1/boards/${id}/children-setting-blockers/`).then((r) => r.data);

/**
 * `GET /boards/{id}/default-child-board-options/` (board admin): boards the viewer may choose as the default.
 * `boards` holds at most 100, by name, always including the current default when it qualifies; `boards_total`
 * (#2449, since 1.3; absent from older servers) counts every qualifying board, for "Showing 100 of N".
 */
export const getDefaultChildBoardOptions = (id: number) =>
  client.get<DefaultChildBoardOptions>(`/api/v1/boards/${id}/default-child-board-options/`).then((r) => r.data);

/** `GET /boards/{id}/delete-impact/` (board owner or a user with access to all content). */
export const getBoardDeleteImpact = (id: number) =>
  client.get<BoardDeleteImpact>(`/api/v1/boards/${id}/delete-impact/`).then((r) => r.data);

/**
 * The dimension matrix (#1924) from `GET /boards/{id}/dimension-matrix/` (#2652): one page of rows, sorted and
 * filtered on the server, with per-dimension counts over the whole filtered set. `params` comes from
 * `matrixQueryParams` (utils/dimensionMatrix), which repeats `seg` once per field.
 */
export const getDimensionMatrix = (boardId: number, params: URLSearchParams, signal?: AbortSignal) =>
  client.get<DimensionMatrix>(`/api/v1/boards/${boardId}/dimension-matrix/`, { params, signal }).then((r) => r.data);

export const FLOWS_TIMEOUT_MS = 25_000;

/** Upstream -> downstream board pairs among the boards the caller can open (#2643). */
export const listBoardFlows = () =>
  // An answer without `links` (a proxy or a catch-all test route) reads as no pairs.
  // The timeout makes a hung request fail: the open drawer reads one at a time, so one that never settled
  // would stop the poll (#2871).
  client.get<BoardFlows>("/api/v1/boards/flows/", { timeout: FLOWS_TIMEOUT_MS }).then((r) => (Array.isArray(r.data?.links) ? r.data.links : []));

// ------------------------------------------------------------------
// My view: the caller's own lane order (#2705)
// ------------------------------------------------------------------

/** `view` is null when the caller has none. */
export const getLaneView = (boardId: number) =>
  client.get<LaneViewState>(`/api/v1/boards/${boardId}/lane-view/`).then((r) => r.data);

/** A full replace: send both `sort` and `lane_ids`, or the one left out is cleared. */
export const saveLaneView = (boardId: number, view: LaneViewWrite) =>
  client.put<LaneViewState>(`/api/v1/boards/${boardId}/lane-view/`, view).then((r) => r.data);

export const deleteLaneView = (boardId: number) =>
  client.delete(`/api/v1/boards/${boardId}/lane-view/`).then(() => undefined);

export const markLaneViewSeen = (boardId: number, seen: LaneViewSeen) =>
  client.post(`/api/v1/boards/${boardId}/lane-view/seen/`, seen).then(() => undefined);

/** Board admins only: who last changed the board order, and how many members use their own. */
export const getLaneOrderSummary = (boardId: number) =>
  client.get<LaneOrderSummary>(`/api/v1/boards/${boardId}/lane-order-summary/`).then((r) => r.data);

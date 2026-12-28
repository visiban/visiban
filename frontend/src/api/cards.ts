import client from "./client";
import type { CardChildrenRollup, Card, CardActivity, CardAttachment, CardAttachmentSource, CardReference, CardBlock, CardGateTransition, CardChecklistItem, CardMovement, CardStageHistory, CardComment, CardRelation, CardRelationDirection, Priority, CardTimelineEntry, CustomFieldValue, CardExternalRef, CardParent, ParentBoardOption, ParentCandidate, ChildBoardOptions, ChildCandidate, CardChildrenRead, CardOverrideInfo, ChildrenView, EntryUnmetItem, BlockCategory, MyCardsPage, MyChecksPage, CardExtensionSection, CardExtensionSectionList, CardExtensionUpdate, CardExtensionUpdateResult } from "../types";
import { pickPlannedFields, type CardPlannedFields } from "../utils/plannedFields";
import { cardOrder, landed, saveInOrder, sendOutliving } from "./saveOrder";
import { ChangedElsewhereError } from "../utils/fieldSaveFailure";

export interface CardPatch {
  title?: string;
  description?: string;
  /** #2893: the typed Next action; "" clears it. */
  next_action?: string;
  priority?: Priority;
  due_date?: string | null;
  assignee_id?: number | null;
  label_ids?: number[];
  weight?: number;
  /**
   * Full replacement array, not a delta (#371) — matches every other list
   * field on this type. Callers rebuild the whole array client-side (existing
   * values with the target field's entry inserted/replaced/removed) before
   * sending; see `frontend/src/utils/customFieldValue.ts` for the merge helper.
   */
  custom_field_values?: CustomFieldValue[];
  /**
   * MR/PR link (#352). An object is a full replace (all three keys required);
   * `null` removes the link; omit the key to leave it untouched.
   */
  external_ref?: CardExternalRef | null;
}

/**
 * The caller's open cards across every board they can open (#3138), for Home's "My cards".
 * Archived cards and cards in a done column are left out; at most 50 rows, soonest due first.
 */
export const listMyCards = () =>
  client.get<MyCardsPage>("/api/v1/cards/mine/").then((r) => r.data);

/**
 * The open checks (dimensions) the caller owns across every board they can open (#3497), for Home's
 * "My checks". Whoever the card is assigned to; at most 50 rows, soonest target date first.
 */
export const listMyChecks = () =>
  client.get<MyChecksPage>("/api/v1/cards/dimension-plans/mine/").then((r) => r.data);

export const createCard = (boardId: number, data: {
  column: number;
  swimlane: number;
  title: string;
  description?: string;
  priority?: string;
  due_date?: string;
  /** #2211: the lane team's pre-assigned member, sent explicitly; the server does not default it. */
  assignee_id?: number;
  /** #2211: true only for that pre-assignment, so the assignee is notified; default false (silent). */
  notify_assignee?: boolean;
}) => client.post<Card>(`/api/v1/boards/${boardId}/cards/`, data).then((r) => r.data);

const patchInOrder = <T>(url: string, data: object) => (outlive: boolean) => (outlive
  ? sendOutliving(data, (config) => (config ? client.patch<T>(url, data, config) : client.patch<T>(url, data)))
  : client.patch<T>(url, data)).then((r) => r.data);

/** Two saves of the same field go out in turn, so the last one wins (#3509). A custom field counts as its own field. */
export const updateCard = (boardId: number, cardId: number, data: CardPatch) => saveInOrder(
  Object.keys(data).flatMap((field) => (field === "custom_field_values" && data.custom_field_values
    ? data.custom_field_values.map((v) => `${cardId}:value:${v.field_definition}`) : `${cardId}:${field}`)),
  patchInOrder<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/`, data),
  cardOrder(() => getCard(boardId, cardId), (card) => Object.keys(data).map((field) => {
    if (field === "assignee_id") return card.assignee?.id ?? null;
    if (field === "label_ids") return card.labels.map((l) => l.id).sort((a, b) => a - b);
    if (field !== "custom_field_values") return card[field as keyof Card];
    return data.custom_field_values?.map((v) => card.custom_field_values.find((h) => h.field_definition === v.field_definition)?.value ?? "");
  })),
);

/**
 * Change the named parts of one dimension's plan on a card (#1922, #3479). An omitted part keeps its stored value.
 * Two saves of the same part go out in turn, so the last one wins (#3509).
 */
export const patchDimensionPlan = (
  boardId: number,
  cardId: number,
  fieldId: number,
  data: { owner_id?: number | null; next_action?: string; target_date?: string | null },
) => saveInOrder(
  Object.keys(data).map((part) => `${cardId}:plan:${fieldId}:${part}`),
  patchInOrder<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/dimension-plans/${fieldId}/`, data),
  cardOrder(() => getCard(boardId, cardId), (card) => {
    const plan = card.dimension_plans?.find((p) => p.field_id === fieldId);
    // A plan with nothing in it may not be stored at all, so an empty part and a missing one are the same.
    return Object.keys(data).map((part) => (part === "owner_id" ? plan?.owner?.id : plan?.[part as "next_action" | "target_date"]) || null);
  }),
);

export const deleteCard = (boardId: number, cardId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/`);

export const moveCard = (boardId: number, cardId: number, data: {
  column_id: number;
  /** Omitted (since 1.3, #2370): the card stays in its current lane, read by the server under the move's lock. */
  swimlane_id?: number;
  position: number;
  version?: number;
  /** Gated stages (#1102): omitted keeps the sub-column within a column and starts at 0 in a new one. */
  gates_passed?: number;
  /** Why the card goes back a sub-column (#1102); the server ignores it when the move reopens no step. */
  gate_reason?: string;
  /** Required by the server on the assignee override (#1923). */
  override_reason?: string;
}, force?: boolean) => client.post<{ card: Card; movement?: CardMovement; gate_transitions?: CardGateTransition[]; override?: CardOverrideInfo; entry_unmet?: EntryUnmetItem[] }>(
  `/api/v1/boards/${boardId}/cards/${cardId}/move/${force ? "?force=true" : ""}`, data
).then((r) => r.data);

/** The card's stays per stage and its blocked spans, oldest first (#1388). */
export const getCardStageHistory = (boardId: number, cardId: number) =>
  client.get<CardStageHistory>(`/api/v1/boards/${boardId}/cards/${cardId}/stage-history/`).then((r) => r.data);

export const getCardComments = (boardId: number, cardId: number) =>
  client.get<CardComment[]>(`/api/v1/boards/${boardId}/cards/${cardId}/comments/`).then((r) => r.data);

/** `bodyFormat` (#2896): the rich composer sends `markdown`; omitted, the server stores `plain`. */
export const addCardComment = (boardId: number, cardId: number, body: string, bodyFormat?: CardComment["body_format"]) =>
  client
    .post<CardComment>(`/api/v1/boards/${boardId}/cards/${cardId}/comments/`, bodyFormat ? { body, body_format: bodyFormat } : { body })
    .then((r) => r.data);

/** Edit your own comment (#3136); the server refuses anyone but its author. */
export const editComment = (boardId: number, cardId: number, commentId: number, body: string, bodyFormat?: CardComment["body_format"]) =>
  client
    .patch<CardComment>(`/api/v1/boards/${boardId}/cards/${cardId}/comments/${commentId}/`, bodyFormat ? { body, body_format: bodyFormat } : { body })
    .then((r) => r.data);

export const deleteComment = (boardId: number, cardId: number, commentId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/comments/${commentId}/`);

export const getCardActivities = (boardId: number, cardId: number) =>
  client.get<CardActivity[]>(`/api/v1/boards/${boardId}/cards/${cardId}/activities/`).then((r) => r.data);

export const getCardAttachments = (boardId: number, cardId: number) =>
  client.get<CardAttachment[]>(`/api/v1/boards/${boardId}/cards/${cardId}/attachments/`).then((r) => r.data);

/** #2890: optional details sent with an upload. */
export interface AttachmentUploadDetails {
  title?: string;
  description?: string;
  source?: CardAttachmentSource;
}

/** #2895: progress and cancel for any card file upload (paste, drop, the Add sheet, the Upload buttons). */
export interface AttachmentUploadOptions {
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

export const uploadCardAttachment = (boardId: number, cardId: number, file: File, details: AttachmentUploadDetails = {}, options: AttachmentUploadOptions = {}) => {
  const form = new FormData();
  form.append("file", file);
  if (details.title) form.append("title", details.title);
  if (details.description) form.append("description", details.description);
  if (details.source) form.append("source", details.source);
  return client.post<CardAttachment>(`/api/v1/boards/${boardId}/cards/${cardId}/attachments/`, form, {
    headers: { "Content-Type": "multipart/form-data" },
    signal: options.signal,
    onUploadProgress: options.onProgress
      ? (e) => options.onProgress?.(e.loaded, e.total ?? file.size)
      : undefined,
  }).then((r) => r.data);
};

export const deleteCardAttachment = (boardId: number, cardId: number, attachmentId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/attachments/${attachmentId}/`);

/** #2890: the editable parts of a link or file. `url` is for links only. */
export interface CardItemPatch {
  title?: string;
  description?: string;
  pinned?: boolean;
  url?: string;
}

export const updateCardAttachment = (boardId: number, cardId: number, attachmentId: number, patch: CardItemPatch) =>
  client.patch<CardAttachment>(`/api/v1/boards/${boardId}/cards/${cardId}/attachments/${attachmentId}/`, patch).then((r) => r.data);

export const getCardReferences = (boardId: number, cardId: number) =>
  client.get<CardReference[]>(`/api/v1/boards/${boardId}/cards/${cardId}/references/`).then((r) => r.data);

export const addCardReference = (
  boardId: number, cardId: number, body: { url: string; title: string; description?: string; pinned?: boolean },
) => client.post<CardReference>(`/api/v1/boards/${boardId}/cards/${cardId}/references/`, body).then((r) => r.data);

export const updateCardReference = (boardId: number, cardId: number, referenceId: number, patch: CardItemPatch) =>
  client.patch<CardReference>(`/api/v1/boards/${boardId}/cards/${cardId}/references/${referenceId}/`, patch).then((r) => r.data);

export const deleteCardReference = (boardId: number, cardId: number, referenceId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/references/${referenceId}/`);

export const archiveCard = (boardId: number, cardId: number) =>
  client.post<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/archive/`).then((r) => r.data);

export const unarchiveCard = (boardId: number, cardId: number) =>
  client.post<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/unarchive/`).then((r) => r.data);

/** Block a card with a required reason (#1149). Resolves to the updated card. */
export const blockCard = (boardId: number, cardId: number, reason: string, category: BlockCategory | null = null, until: string | null = null) =>
  client
    .post<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/block/`, { reason, ...(category !== null && { category }), ...(until !== null && { until }) })
    .then((r) => r.data);

/** Set, change or clear (null) the "Waiting until" date of the card's open block, with a reason (#1842). */
export const setBlockUntil = (boardId: number, cardId: number, until: string | null, reason: string) =>
  client.put<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/block/until/`, { until, reason }).then((r) => r.data);

/** Set, change or clear (null) the category of the card's open block (#3020). */
export const setBlockCategory = (boardId: number, cardId: number, category: BlockCategory | null) =>
  client.put<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/block/category/`, { category }).then((r) => r.data);

/** Clear a card's manual block, with an optional resolution (#1149). */
export const unblockCard = (boardId: number, cardId: number, resolution = "") =>
  client.post<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/unblock/`, { resolution }).then((r) => r.data);

/** Every manual block of a card, newest first (#1149). */
export const getCardBlocks = (boardId: number, cardId: number) =>
  client.get<CardBlock[]>(`/api/v1/boards/${boardId}/cards/${cardId}/blocks/`).then((r) => r.data);

export interface ArchivedCardsPage {
  count: number;
  offset: number;
  page_size: number;
  results: Card[];
}

export const getArchivedCards = (boardId: number, offset = 0) =>
  client
    .get<ArchivedCardsPage>(`/api/v1/boards/${boardId}/cards/archived/`, { params: { offset } })
    .then((r) => r.data);

// Checklists
export const getChecklist = (boardId: number, cardId: number) =>
  client.get<CardChecklistItem[]>(`/api/v1/boards/${boardId}/cards/${cardId}/checklist/`).then((r) => r.data);

export const addChecklistItem = (boardId: number, cardId: number, text: string) =>
  client.post<CardChecklistItem>(`/api/v1/boards/${boardId}/cards/${cardId}/checklist/`, { text }).then((r) => r.data);

/**
 * Two saves of the same field of one item go out in turn, so the last one wins (#3523). An item has no version: a
 * save that could not wait rereads the item, and is sent again only if an earlier one of ours is what is stored.
 */
export const updateChecklistItem = (boardId: number, cardId: number, itemId: number, data: Partial<CardChecklistItem>) => {
  const fields = Object.keys(data);
  const held = (item: CardChecklistItem) => JSON.stringify(fields.map((field) => (field === "assignee_id"
    ? item.assignee?.id ?? null : item[field as keyof CardChecklistItem])));
  return saveInOrder<CardChecklistItem>(
    fields.map((field) => `${cardId}:item:${itemId}:${field}`),
    patchInOrder<CardChecklistItem>(`/api/v1/boards/${boardId}/cards/${cardId}/checklist/${itemId}/`, data),
    async (saved, _, overtaken, again, superseded) => {
      const theirs = (await landed<CardChecklistItem>(overtaken)).map((item) => held(item));
      if (theirs.length === 0) return saved;
      const now = (await getChecklist(boardId, cardId)).find((item) => item.id === itemId);
      if (!now || held(now) === held(saved)) return saved;
      if (!theirs.includes(held(now))) {
        // A later save of ours may be what is stored: it has its own check.
        if (superseded()) return saved;
        throw new ChangedElsewhereError();
      }
      return again();
    },
  );
};

export const deleteChecklistItem = (boardId: number, cardId: number, itemId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/checklist/${itemId}/`);

// Relations (#449)
//
// Fetched on demand rather than riding on the board payload: a card carries
// only the scalar `blocker_count`, so the full list costs one request when the
// detail panel opens instead of an array on every card of every board load.
// Each row is resolved to `cardId`'s point of view — the same relation reads as
// `blocks` from one end and `blocked_by` from the other.
export const getCardRelations = (boardId: number, cardId: number) =>
  client.get<CardRelation[]>(`/api/v1/boards/${boardId}/cards/${cardId}/relations/`).then((r) => r.data);

// `direction` is stated from `cardId`'s point of view — `blocked_by` records
// "the other card blocks this one". The server decides which end is stored as
// `from_card` and normalizes `relates_to` by card id, so the caller never has
// to know the storage layout.
export const addCardRelation = (
  boardId: number,
  cardId: number,
  toCard: number,
  direction: CardRelationDirection,
) =>
  client
    .post<CardRelation>(`/api/v1/boards/${boardId}/cards/${cardId}/relations/`, {
      to_card: toCard,
      direction,
    })
    .then((r) => r.data);

// Deletable from either end — both cards display the relation, so both can
// unlink it. `relationId` is the id returned by getCardRelations().
export const deleteCardRelation = (boardId: number, cardId: number, relationId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/relations/${relationId}/`);

// Parent link, child side (#1104). The card read carries `parent` resolved
// for the viewer; write responses and socket frames never do, so a link
// change is followed by a read of the card (see BoardView's parent refetch).
export const getCard = (boardId: number, cardId: number) =>
  client.get<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/`).then((r) => r.data);

/** Card-detail extension sections (#2212, experimental). Unvalidated: parse before rendering. */
export const getCardExtensions = (boardId: number, cardId: number): Promise<unknown> =>
  client.get(`/api/v1/boards/${boardId}/cards/${cardId}/extensions/`).then((r) => r.data);

/** Read `parent` for one card: `null` (none), hidden, or the visible parent. */
export const getCardParent = (boardId: number, cardId: number): Promise<CardParent | null> =>
  getCard(boardId, cardId).then((c) => c.parent ?? null);

/** The per-reader fields `card.parent_changed` re-reads: `parent` (#1104) and the planned-child fields (#2371). */
export type CardParentState = { parent: CardParent | null } & CardPlannedFields;

/** Read `parent` and the planned fields for one card, in one card read (the planned fields are absent if not sent). */
export const getCardParentState = (boardId: number, cardId: number): Promise<CardParentState> =>
  getCard(boardId, cardId).then((c) => ({ parent: c.parent ?? null, ...pickPlannedFields(c) }));

/** Read `children_rollup` for one parent card (#2210): the `card.children_changed` refetch. */
export const getCardChildrenRollup = (boardId: number, cardId: number): Promise<CardChildrenRollup | undefined> =>
  getCard(boardId, cardId).then((c) => c.children_rollup);

export const linkCardParent = (boardId: number, cardId: number, parentId: number) =>
  client
    .post<{ parent_id: number; child_id: number }>(`/api/v1/boards/${boardId}/cards/${cardId}/parent/`, { parent_id: parentId })
    .then((r) => r.data);

export const unlinkCardParent = (boardId: number, cardId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/parent/`);

/** Parent boards the viewer is member+ on; empty on a parent board (#1104). */
export const getParentBoards = (boardId: number) =>
  client
    .get<{ results: ParentBoardOption[] }>(`/api/v1/boards/${boardId}/parent-boards/`)
    .then((r) => r.data.results);

/** Up to 20 link candidates on parent board `parentBoardId` (#1104). */
export const getParentCandidates = (
  boardId: number,
  cardId: number,
  parentBoardId: number,
  search: string,
  signal?: AbortSignal,
) =>
  client
    .get<{ results: ParentCandidate[] }>(`/api/v1/boards/${boardId}/cards/${cardId}/parent-candidates/`, {
      params: { board: parentBoardId, search },
      signal,
    })
    .then((r) => r.data.results);

export const searchCards = (boardId: number, query: string, signal?: AbortSignal): Promise<Card[]> =>
  client.get<Card[]>(`/api/v1/boards/${boardId}/cards/`, { params: { search: query }, signal })
    .then((r) => r.data);

/** Rows the card list endpoint returns per request (its server-side cap, #1724). */
export const CARD_SEARCH_PAGE_SIZE = 200;
/** Upper bound on pages walked for one search, so a runaway query cannot loop forever. */
export const CARD_SEARCH_MAX_PAGES = 25;

export interface AllCardSearchResult {
  cards: Card[];
  /** True when matches exist that are NOT in `cards` (page ceiling hit). */
  truncated: boolean;
  /** Server-reported number of matches (X-Total-Count), or `cards.length` if absent. */
  total: number;
}

/**
 * Search the whole board and return every match, walking `limit`/`offset`
 * pages while the server reports `X-Truncated: true` (#1763). The endpoint caps
 * one response at 200 rows, so a single request silently drops matches on a
 * large board. Bounded by CARD_SEARCH_MAX_PAGES; if the ceiling is hit the
 * result is flagged `truncated` so the caller can tell the user. A non-abort
 * failure on page 2+ also returns the partial matches flagged `truncated`.
 */
export async function searchAllCards(
  boardId: number,
  query: string,
  signal?: AbortSignal,
): Promise<AllCardSearchResult> {
  const cards: Card[] = [];
  let total = 0;
  for (let page = 0; page < CARD_SEARCH_MAX_PAGES; page++) {
    let r;
    try {
      r = await client.get<Card[]>(`/api/v1/boards/${boardId}/cards/`, {
        params: { search: query, limit: CARD_SEARCH_PAGE_SIZE, offset: cards.length },
        signal,
      });
    } catch (err) {
      // Page 1 failing, or an abort, keeps the caller's existing policy. A failure on a
      // later page (e.g. a 429) returns what was gathered, flagged truncated, so the
      // filter still applies and the notice appears instead of the filter silently
      // dropping and showing every card.
      const e = err as { name?: string };
      const aborted = e?.name === "CanceledError" || e?.name === "AbortError" || signal?.aborted;
      if (page === 0 || aborted) throw err;
      // A truncated result has more matches than were loaded, even if the total header was missing.
      return { cards, truncated: true, total: Math.max(total, cards.length + 1) };
    }
    cards.push(...r.data);
    const headerTotal = Number(r.headers?.["x-total-count"]);
    if (Number.isFinite(headerTotal)) total = headerTotal;
    const truncated = String(r.headers?.["x-truncated"]).toLowerCase() === "true";
    // An empty page while "truncated" would loop without progress; stop and flag it.
    if (!truncated) return { cards, truncated: false, total: Math.max(total, cards.length) };
    if (r.data.length === 0) break;
  }
  return { cards, truncated: true, total: Math.max(total, cards.length) };
}

/** The timeline's `event_types` filter groups (`views/cards.py` `_TIMELINE_EVENT_GROUPS`). */
/** `gate` since 1.3 (#2365). */
export type TimelineEventGroup = "move" | "gate" | "comment" | "field" | "checklist" | "attachment" | "system";

/** Per-group totals, independent of `event_types`; their sum is the unfiltered `count` (#967). */
export type TimelineCounts = Record<TimelineEventGroup, number>;

export interface TimelinePage {
  count: number;
  next: string | null;
  previous: string | null;
  results: CardTimelineEntry[];
  /** Since 1.3 (#967). Present only when the request sent `include_counts: true`. */
  counts?: TimelineCounts;
}

export const getCardTimeline = (
  boardId: number,
  cardId: number,
  params?: { limit?: number; offset?: number; event_types?: string; include_counts?: boolean },
  signal?: AbortSignal
): Promise<TimelinePage> =>
  client
    .get<TimelinePage>(`/api/v1/boards/${boardId}/cards/${cardId}/timeline/`, { params, signal })
    .then((r) => r.data);

export interface CardStatus {
  archived: boolean;
}

/**
 * Fetches minimal status for a card that is not present in the live board state.
 * Used to distinguish between deleted cards and archived ones so the UI can show
 * a contextual "Card not found" message. Returns null on network error (fail-silent).
 */
export const getCardStatus = (boardId: number, cardId: number): Promise<CardStatus | null> =>
  client
    .get<CardStatus>(`/api/v1/boards/${boardId}/cards/${cardId}/status/`)
    .then((r) => r.data)
    .catch(() => null);

// ── Add child (#2208) ────────────────────────────────────────────────────────

/** `GET /boards/{b}/cards/{id}/child-board-options/`: where Add child may put a new child, per viewer. */
export const getChildBoardOptions = (boardId: number, cardId: number) =>
  client.get<ChildBoardOptions>(`/api/v1/boards/${boardId}/cards/${cardId}/child-board-options/`).then((r) => r.data);

/** `POST /boards/{b}/cards/{id}/children/`: create a card on `targetBoardId` and link it under this one. */
export const addChild = (boardId: number, cardId: number, data: { board_id: number; title: string; apply_default_team?: boolean; expected_assignee_id?: number | null; needed_at_column?: number | null; due_date?: string | null }) =>
  client.post<Card>(`/api/v1/boards/${boardId}/cards/${cardId}/children/`, data).then((r) => r.data);

/** `GET /boards/{b}/cards/{id}/children/`: one page of a parent's children, per viewer (#1104, #2209). */
export const getCardChildren = (boardId: number, cardId: number, offset = 0, signal?: AbortSignal) =>
  client.get<CardChildrenRead>(`/api/v1/boards/${boardId}/cards/${cardId}/children/`, { params: offset ? { offset } : undefined, signal }).then((r) => r.data);

/** Children mode on the Board tab (#2370): lane rollups and 20 parent rows a page, all per viewer. */
export const getChildrenView = (
  boardId: number,
  params: { lane?: number | null; cursor?: string | null; done?: boolean; countsOnly?: boolean },
  signal?: AbortSignal,
) =>
  client.get<ChildrenView>(`/api/v1/boards/${boardId}/children-view/`, {
    params: {
      ...(params.lane != null ? { lane: params.lane } : {}),
      ...(params.cursor ? { cursor: params.cursor } : {}),
      ...(params.done ? { done: "true" } : {}),
      // Lane counts only (#2370 perf): the server skips the page of rows.
      ...(params.countsOnly ? { counts_only: "true" } : {}),
    },
    signal,
  }).then((r) => r.data);

/** Up to 20 cards on child board `childBoardId` that could be linked under this card: Link existing (#2209). */
export const getChildCandidates = (
  boardId: number,
  cardId: number,
  childBoardId: number,
  search: string,
  signal?: AbortSignal,
) =>
  client
    .get<{ results: ChildCandidate[] }>(`/api/v1/boards/${boardId}/cards/${cardId}/child-candidates/`, {
      params: { board: childBoardId, search },
      signal,
    })
    .then((r) => r.data.results);

/** `DELETE /boards/{b}/cards/{id}/children/{child}/`: unlink one child from the parent's end (#1104). */
export const unlinkCardChild = (boardId: number, cardId: number, childId: number) =>
  client.delete(`/api/v1/boards/${boardId}/cards/${cardId}/children/${childId}/`);

/** Change a child's Needed (#2371): `null` is Now, a column id plans it for that parent column. */
export const setNeeded = (boardId: number, cardId: number, neededAtColumn: number | null) =>
  client.post<{ needed_at_column: number | null; planned: boolean; planned_released_at: string | null }>(
    `/api/v1/boards/${boardId}/cards/${cardId}/needed/`, { needed_at_column: neededAtColumn },
  ).then((r) => r.data);

/**
 * Edit one card-detail extension section (#2452, experimental): only the fields that change, `null` clears one.
 * The answer is a `CardExtensionUpdateResult`, unvalidated: parse before rendering.
 *
 * Two saves of the same field go out in turn, so the last one wins (#3509). A section has no version, so one that
 * could not wait reads the section again, and is sent again only when an earlier save of ours is what is stored.
 */
export const updateCardExtension = (boardId: number, cardId: number, extId: string, body: CardExtensionUpdate): Promise<unknown> => {
  const keys = Object.keys(body.values);
  const held = (section: CardExtensionSection | null | undefined) => JSON.stringify(keys.map((key) => section?.fields.find((f) => f.key === key)?.value ?? null));
  const answered = (reply: unknown) => held((reply as CardExtensionUpdateResult | null)?.section);
  return saveInOrder<unknown>(
    keys.map((key) => `${cardId}:extension:${extId}:${key}`),
    patchInOrder<unknown>(`/api/v1/boards/${boardId}/cards/${cardId}/extensions/${extId}/`, body),
    async (saved, _, overtaken, again, superseded) => {
      const theirs = (await landed<unknown>(overtaken)).map((reply) => answered(reply));
      if (theirs.length === 0) return saved;
      const sections = ((await getCardExtensions(boardId, cardId)) as CardExtensionSectionList | null)?.sections;
      const now = sections?.find((s) => s.id === extId);
      if (!now || held(now) === answered(saved)) return saved;
      if (!theirs.includes(held(now))) {
        // A later save of ours may be what is stored: it has its own check.
        if (superseded()) return saved;
        throw new ChangedElsewhereError();
      }
      return again();
    },
  );
};

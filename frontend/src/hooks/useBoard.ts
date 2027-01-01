import { clearBoardSeed, peekBoardSeed } from "./boardSeed";
import { useState, useEffect, useCallback, useRef } from "react";
import { pruneSetFields, pruneSetLane } from "../utils/fieldSets";
import { withBoardStaleDays } from "../utils/staleness";
import { useParams } from "react-router-dom";
import { getBoardFull, patchBoard as apiPatchBoard, reorderColumns as apiReorderColumns, reorderSwimlanes as apiReorderSwimlanes, deleteSwimlane as apiDeleteSwimlane, deleteColumn as apiDeleteColumn } from "../api/boards";
import { moveCard as apiMoveCard, getArchivedCards } from "../api/cards";
import { failureReason } from "../utils/moveFailure";
import { useToast } from "../contexts/useToast";
import { alsoSentences } from "../components/Board/moveBlockedMessages";
import { takeMoveOrigin } from "../utils/refusalOrigin";
import { endsWeightLimitsSwitch, placementVerdict, pruneLaneLimitColumn, trippedLimitSentence } from "../utils/placementLimits";
import { dropUnknownLabels } from "../utils/cardLabels";
import { appendPosition } from "../utils/cardsByCell";
import { isStaleCard } from "../utils/cardVersion";
import { swimlaneForRole } from "../utils/swimlaneMerge";
import { mergeHealthSource } from "../utils/healthStatus";
import type { EntryUnmetItem, CardChildrenRollup, BoardFull, BoardMembership, Card, CardParent, CardSiblingPosition, EffectiveBoardMember, Column, Swimlane, Label, CustomFieldDefinition, CustomFieldSet, SwimlaneCustomFieldDefinition } from "../types";
import { pickPlannedFields, type CardPlannedFields } from "../utils/plannedFields";

/** Result of useBoard.moveCard: it never rejects, so callers must check `ok`.
 * `surfaced` (#2571): the failure already raised its own refusal toast. */
export type MoveOutcome = { ok: true } | { ok: false; error: unknown; surfaced?: boolean };

/**
 * `also` (#1150) is client-side: sentences naming the other limits the move
 * tripped, computed from board state when the refusal arrives, because the
 * server's body names only the strictest one.
 */
export type MoveBlockedError =
  | { code: "wip_limit_exceeded"; column_name: string; current_count: number; wip_limit: number; also?: string[] }
  | { code: "wip_hard_blocked"; column_name: string; current_count: number; wip_limit: number; also?: string[] }
  | { code: "weight_limit_exceeded"; column_name: string; current_weight: number; weight_limit: number; card_weight: number; also?: string[] }
  // Swimlane (row) limits (#1150): the column bodies plus `swimlane_name`;
  // the counters are the swimlane's.
  | { code: "swimlane_wip_limit_exceeded"; column_name: string; swimlane_name: string; current_count: number; wip_limit: number; also?: string[] }
  | { code: "swimlane_wip_hard_blocked"; column_name: string; swimlane_name: string; current_count: number; wip_limit: number; also?: string[] }
  | { code: "swimlane_weight_limit_exceeded"; column_name: string; swimlane_name: string; current_weight: number; weight_limit: number; card_weight: number; also?: string[] }
  // Class of service limits (#1103): the column's limit for the card's class; the counters are that class's cards.
  | { code: "class_wip_limit_exceeded"; column_name: string; class_name: string; current_count: number; wip_limit: number; also?: string[] }
  | { code: "class_wip_hard_blocked"; column_name: string; class_name: string; current_count: number; wip_limit: number; also?: string[] }
  // Entry requirements (#1923): `mode` says whether "Move anyway" exists
  // (`block`) or not (`hard`). The server's `also` holds the other limits'
  // bodies; the client turns them into sentences before storing the error.
  | { code: "entry_requirements_unmet"; detail: string; column_name: string; mode: "block" | "hard"; unmet: EntryUnmetItem[]; also?: string[] }
  | { code: "version_conflict"; detail: string; current_version: number }
  | { code: "permission_denied"; detail: string }
  | { code: "maintenance_mode"; detail: string }
  // Any other failure (network, 5xx, 404, unrecognized 409/503): without this the
  // card snaps back with no explanation (#1761).
  | { code: "move_failed"; detail: string };

// Codes the toast has copy for; anything else (a throttle or validation code)
// would render as "undefined weight ... NaN", so it falls to the generic toast.
const KNOWN_MOVE_ERROR_CODES = new Set<string>([
  "wip_limit_exceeded", "wip_hard_blocked", "weight_limit_exceeded",
  "swimlane_wip_limit_exceeded", "swimlane_wip_hard_blocked", "swimlane_weight_limit_exceeded",
  "class_wip_limit_exceeded", "class_wip_hard_blocked",
  "version_conflict", "permission_denied", "maintenance_mode", "move_failed",
  "entry_requirements_unmet",
]);

/** A Warn-mode move that went through with requirements unmet (#1923): the
 * Warn toast reads it. `seq` makes a repeat into the same column re-raise. */
export interface EntryWarning {
  cardId: number;
  columnName: string;
  unmet: EntryUnmetItem[];
  seq: number;
}

// Limit refusals a board admin can override with force (#1150 adds the
// swimlane pair); the hard codes have no retry path.
const SOFT_LIMIT_CODES = new Set<string>([
  "wip_limit_exceeded", "weight_limit_exceeded",
  "swimlane_wip_limit_exceeded", "swimlane_weight_limit_exceeded",
  "class_wip_limit_exceeded",
]);
const HARD_LIMIT_CODES = new Set<string>(["wip_hard_blocked", "swimlane_wip_hard_blocked", "class_wip_hard_blocked"]);

/** The scope and kind a limit refusal's `code` reports, to drop it from `also`. */
function reportedLimit(code: string): { scope: "column" | "swimlane" | "class"; kind: "wip" | "weight" } {
  return {
    scope: code.startsWith("swimlane_") ? "swimlane" : code.startsWith("class_") ? "class" : "column",
    kind: code.includes("weight") ? "weight" : "wip",
  };
}

/**
 * Sentences for every limit the move tripped besides the one the server
 * reported (#1150). Computed from the board as the request found it, with the
 * moved card at its pre-move cell, so a column and a swimlane that both trip
 * are both named. Empty when only one did, or when nothing can be predicted.
 */
function otherTrippedLimits(
  board: BoardFull, before: Card | undefined, columnId: number, swimlaneId: number, code: string,
): string[] {
  const column = board.columns.find((c) => c.id === columnId);
  const lane = board.swimlanes.find((s) => s.id === swimlaneId);
  if (!before || !column || !lane) return [];
  const reported = reportedLimit(code);
  return placementVerdict({ flags: board, columns: board.columns, cards: board.cards, card: before, column, lane })
    // No entry-requirements verdict here: no `entry` context is passed, so
    // placementVerdict never predicts one; the 409's own `also` names it (#2656).
    .filter((t) => !(t.scope === reported.scope && t.kind === reported.kind))
    .map((element) => trippedLimitSentence(element, board.allow_assignee_override));
}

/** Generic toast for a failed move that no specific code covered (#1761). The
 * title is "Move failed", so the body is just the capitalized cause. */
function genericMoveFailure(err: unknown): MoveBlockedError {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  const reason = status === 404
    ? "the card or board no longer exists, so the board was refreshed"
    : failureReason(err);
  return { code: "move_failed", detail: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.` };
}

/** One entry of a stage edit's `remapped` list (#1102). */
export interface StageRemap {
  id: number;
  gates_passed: number;
  version: number;
  /** True for an archived card (#3116; absent from older servers). */
  archived?: boolean;
}

/**
 * Apply a stage edit's `remapped` entries. A card copy already at or past the
 * entry's version holds newer state (a later move frame) and is kept.
 */
export function applyStageRemap(cards: Card[], remapped: StageRemap[] | undefined): Card[] {
  if (!remapped || remapped.length === 0) return cards;
  const byId = new Map(remapped.map((r) => [r.id, r]));
  let changed = false;
  const next = cards.map((c) => {
    const r = byId.get(c.id);
    if (!r || (c.version ?? 0) >= r.version) return c;
    changed = true;
    return { ...c, gates_passed: r.gates_passed, version: r.version };
  });
  return changed ? next : cards;
}

/**
 * The optimistic `gates_passed` of a moved card (#1102): the chosen sub-column
 * when given; otherwise unchanged within a column and 0 in a new one, the
 * server's rule for an omitted value.
 */
function withOptimisticGates(cards: Card[], cardId: number, before: Card | undefined, columnId: number, gatesPassed: number | undefined): Card[] {
  const target = gatesPassed ?? (before && before.column === columnId ? before.gates_passed ?? 0 : 0);
  return cards.map((c) => (c.id === cardId && (c.gates_passed ?? 0) !== target ? { ...c, gates_passed: target } : c));
}

export interface PendingMove {
  cardId: number;
  columnId: number;
  swimlaneId: number;
  position: number;
  /** Gated stages (#1102): the sub-column the move targets; omitted = server default. */
  gatesPassed?: number;
  /** The refused move was to the end of the cell: a replay lands at the end as it is then, not at `position` (#3360). */
  append?: boolean;
}

/** The cell's cards other than the moved one, which are what "the end of the cell" is measured from. */
function otherCardsInCell(cards: Card[], { cardId, columnId, swimlaneId }: Pick<PendingMove, "cardId" | "columnId" | "swimlaneId">): Card[] {
  return cards.filter((c) => c.column === columnId && c.swimlane === swimlaneId && c.id !== cardId);
}

/**
 * Replace a member row with an incoming `member.*` frame, keeping the
 * previously known `is_site_admin` when the frame omits it (#1290). The field
 * is sent only to admin subscribers and the socket resolves the subscriber's
 * role at connect time, so a frame can lack it even though the row had it.
 * A membership change never changes the member's instance-level flag, so the
 * known value stays correct.
 */
function mergeMemberRow(prev: EffectiveBoardMember, incoming: BoardMembership, ownerId?: number): EffectiveBoardMember {
  let merged: EffectiveBoardMember = incoming;
  // The owner is an implicit admin whatever their stored row says (#1905); the
  // backend get_members shapes the row the same way, so a frame for the
  // owner's lower explicit row must not turn them back into a viewer.
  if (ownerId !== undefined && incoming.user.id === ownerId && incoming.role !== "admin") {
    merged = { ...merged, role: "admin" };
  }
  if (!("is_site_admin" in incoming) && prev.is_site_admin !== undefined) {
    merged = { ...merged, is_site_admin: prev.is_site_admin };
  }
  // Same for the all-content signal (#1301): a membership frame never carries
  // it, and dropping it would bring the role picker back on a reopened panel.
  if (prev.has_all_content_access !== undefined) {
    merged = { ...merged, has_all_content_access: prev.has_all_content_access };
  }
  // And for the account state the assignee pickers read.
  if (prev.is_active !== undefined) merged = { ...merged, is_active: prev.is_active };
  return merged;
}

/**
 * Replace the card with `incoming.id` by `prepare(incoming)`, unless `incoming`
 * is an older version than the stored copy (#1969). An HTTP response and a
 * socket frame for the same card travel on different transports, so the older
 * of the two can land last; it must not put the older card back on screen.
 * Returns the same array when nothing is replaced, so callers can keep the
 * board's identity. Every single-card replacement in this hook (socket frames
 * and HTTP card responses) goes through here; see isStaleCard for why an equal
 * version still replaces. The full-board fetches in `load` / `silentReload`
 * apply the same rule, but only to cards written while they were in flight;
 * see mergeFullSnapshot (#2038).
 */
/**
 * `incoming` with `previous.parent` carried over when `incoming` has no
 * `parent` key (#1104). The key is computed for one reader, so write responses
 * and every `card.*` frame leave it out; replacing the card wholesale would
 * blank the parent line on every edit of a child. `card.parent_changed` is
 * what refreshes it (applyCardParents).
 */
export function carryParent(incoming: Card, previous: Card | undefined): Card {
  let out = incoming;
  if (incoming.parent === undefined && previous?.parent !== undefined) out = { ...out, parent: previous.parent };
  // `children_rollup` (#2210) is per-reader the same way; `card.children_changed`
  // refreshes it (applyCardChildrenRollups).
  if (incoming.children_rollup === undefined && previous?.children_rollup !== undefined) {
    out = { ...out, children_rollup: previous.children_rollup };
  }
  // The planned-child fields (#2371) are per-reader the same way; `card.parent_changed`
  // refreshes them (applyCardParents), and a planned card's own move re-reads them.
  if (incoming.planned === undefined && previous?.planned !== undefined) {
    out = { ...out, ...pickPlannedFields(previous) };
  }
  return out;
}

/**
 * `next` (board state after a settings patch over `prev`) with the empty
 * `children_rollup`s dropped when the patch turned Child cards off (#2446).
 *
 * While the flag is on, every card carries a rollup, the empty ones included
 * (rollups_for_viewer gives a parent with no children the zero rollup). On a
 * flag-off board the server sends one only for a leftover parent, and the
 * client reads its presence as "this card can have children"
 * (cardCanHaveChildren). Keeping the flag-on rollups after the flip would make
 * every card look like a leftover parent until a reload, offering Add child
 * and Link existing that the server then refuses (`link_not_allowed`).
 *
 * `total === 0` stands in for "has no children": the flag-on rollup of a card
 * with links counts its live children. It can drop a real leftover parent
 * whose children are all archived (the server keeps such a card a parent, but
 * archived children leave the rollup, so its total is 0 too). That fails
 * safe: the card loses its Children tab and Add child until the next `/full/`
 * read, which sends its rollup again; the server never allows a link the
 * client did not offer. Applied by every path that writes board settings
 * (the acting client's optimistic PATCH and `board.updated` via
 * mergeBoardState); a `/full/` snapshot needs no pruning since the server
 * builds it for the new flag, and a flip replayed over a snapshot read before
 * it runs through here again.
 */
export function dropEmptyRollupsOnChildCardsOff(prev: BoardFull, next: BoardFull): BoardFull {
  if (!prev.cards_can_have_children || next.cards_can_have_children) return next;
  let changed = false;
  const cards = next.cards.map((c) => {
    if (c.children_rollup?.total !== 0) return c;
    changed = true;
    const { children_rollup: _dropped, ...rest } = c;
    void _dropped;
    return rest;
  });
  return changed ? { ...next, cards } : next;
}

/**
 * `next` with every lane back on the board's field order when the patch turned
 * `per_swimlane_field_order` off (#1456), as the server does in the same write.
 *
 * The server's `swimlane.updated` frames say so too, but the acting client's optimistic
 * PATCH comes before them, and orders left on the lanes would show again if the setting
 * were turned back on.
 */
export function clearLaneOrdersOnPerLaneOrderOff(prev: BoardFull, next: BoardFull): BoardFull {
  if (!prev.per_swimlane_field_order || next.per_swimlane_field_order) return next;
  if (!next.swimlanes.some((s) => s.custom_field_order)) return next;
  return { ...next, swimlanes: next.swimlanes.map((s) => (s.custom_field_order ? { ...s, custom_field_order: null } : s)) };
}

function replaceCardUnlessStale(cards: Card[], incoming: Card, prepare: (c: Card) => Card = (c) => c): Card[] {
  const i = cards.findIndex((c) => c.id === incoming.id);
  if (i === -1 || isStaleCard(incoming, cards[i])) return cards;
  const next = cards.slice();
  // Every wholesale replace (frames, move/forced-move/add/unarchive responses)
  // keeps the per-reader `parent` the incoming copy leaves out (#1104).
  next[i] = prepare(carryParent(incoming, cards[i]));
  return next;
}

/**
 * Apply the positions a `card.moved` frame carries for the siblings the move
 * renumbered (#1890). Before 1.3 the frame carried only the moved card, so
 * every other client kept the old positions of the cards around it until it
 * reloaded. The client cannot renumber the cell itself: it does not know the
 * server's tie-break, and a reorder within one cell leaves a gap. So it
 * applies the server's numbers.
 *
 * Only `position` changes; nothing else about the sibling is in the pair.
 * A pair is skipped when the stored copy is newer (`isStaleCard`): a position
 * shift does not bump `version`, so a pair carries the sibling's version as
 * of the move, and a stored copy with a higher one has since been moved or
 * edited and already holds the server's later state. Ids not on the board
 * (an archived card, one this client never loaded) are skipped too. Returns
 * the same array when nothing changes, and untouched cards keep their
 * identity so memoized card faces do not re-render.
 */
function applySiblingPositions(cards: Card[], pairs: readonly CardSiblingPosition[]): Card[] {
  const byId = new Map<number, CardSiblingPosition>();
  for (const pair of pairs) {
    if (typeof pair?.id === "number" && typeof pair.position === "number") byId.set(pair.id, pair);
  }
  let next: Card[] | null = null;
  for (let i = 0; i < cards.length; i++) {
    const pair = byId.get(cards[i].id);
    if (!pair || pair.position === cards[i].position || isStaleCard(pair, cards[i])) continue;
    next ??= cards.slice();
    next[i] = { ...cards[i], position: pair.position };
  }
  return next ?? cards;
}

/**
 * A pure write to the parts of the board that are not cards (#2130): columns,
 * swimlanes, labels (and their copies on cards), members, custom field
 * definitions and board-level fields. It must not mutate its argument, and
 * applying it to a board that already reflects it must change nothing, so that
 * replaying it over a `/full/` snapshot is safe (see mergeFullSnapshot). It
 * names what it changes by id: a write that would replace a whole list is
 * expressed with listChange instead, so it cannot erase an item the snapshot
 * holds and the screen never had.
 */
type BoardWrite = (board: BoardFull) => BoardFull;

/**
 * The writes this client applied while one `/full/` fetch was in flight
 * (#2038, #2130). One set exists per fetch, created when the fetch starts and
 * closed when its response arrives, so it holds only what happened after the
 * start.
 */
interface FetchTouches {
  /**
   * Ids of cards a frame or an HTTP response wrote onto the board. A copy the
   * #1969 guard dropped as older than the one on screen is not a write.
   */
  written: Set<number>;
  /** Ids of cards whose position a `card.moved` sibling pair set (#1890). */
  siblingPositions: Set<number>;
  /**
   * Uids of cards that left the board; `true` when they left by archiving.
   * Also holds the cards a column or swimlane delete took with it (#2130).
   */
  removed: Map<string, boolean>;
  /** Every non-card write, in the order it was applied (#2130). */
  replay: BoardWrite[];
  /** Whether the archived-card count was re-read meanwhile; see refreshArchivedCount. */
  recountArchived: boolean;
}

/**
 * Apply a `/full/` response over the board on screen (#2038).
 *
 * The server serializes the snapshot at some point while the request is in
 * flight. A frame that arrives during the fetch may have been committed after
 * that point, so applying the snapshot wholesale would undo it until the next
 * event for that card: an edit reverts, a card created meanwhile vanishes, a
 * deleted or archived one comes back.
 *
 * Design choice: the snapshot stays authoritative, except for the cards that
 * this client wrote while the fetch was in flight. A blanket merge by version
 * (keep the newer card for every id) was rejected for three reasons:
 * - A reload exists to recover from drift: a frame lost while the socket was
 *   down or before it joined the board group (#1463, #1968), or a counter
 *   change that never sent a frame. For a card nothing touched during the
 *   fetch, the snapshot is the best state the client can get, whatever its
 *   version, so it replaces the local copy. That includes a lower version,
 *   which is how a deliberate server-side correction (a database restore, a
 *   demo reset) reaches the screen.
 * - Versions cannot answer "is this card still on the board". A card missing
 *   from the snapshot was either removed before it was read or created after;
 *   only the knowledge that a frame created it during the fetch tells the two
 *   apart. Removals are the same in reverse.
 * - The local copy of an untouched card carries no information the snapshot
 *   lacks, so there is nothing for a merge to protect.
 *
 * For a written card, the newer copy wins by `version`, with the #1969 rule:
 * only a strictly lower snapshot version loses, and an equal version still
 * replaces, because comments, attachments, checklists, relations and
 * archive/unarchive change a card without bumping `version`. A card whose
 * position a sibling pair set during the fetch keeps that position when the
 * versions are equal: a position shift does not bump the sibling's version, so
 * the version cannot tell an older snapshot from a newer one, and the pair is
 * at least as new as the snapshot read (a later move in that cell sends a
 * later frame, ordered by event_id in updateCard). Keeping the local copy is
 * safe whenever a frame for a later change is still on its way: it lands on
 * top, as it would without the reload.
 *
 * Presence: a card written during the fetch and missing from the snapshot is
 * kept (it was created or restored after the read; a later delete or archive
 * sends its own frame). A card that left the board during the fetch is dropped
 * from the snapshot. One archived meanwhile also raises the snapshot's
 * `archived_card_count`, which was read while the card was still on the board;
 * without that, the count would drop below the truth, the unsafe direction
 * (#1289). A card restored meanwhile and kept is not subtracted: over-counting
 * is the safe direction, and the next full read corrects it.
 *
 * A different board (the hook is reused across /boards/:id), no previous
 * board, or no writes during the fetch: the snapshot is returned unchanged.
 * An equal-version change the snapshot predates (a comment, attachment,
 * checklist or relation) still reverts until the next event for that card;
 * telling those apart would need the merge to compare `event_cursor` (#2089),
 * which only the first open's replay uses.
 *
 * The rest of the board (#2130) is handled differently: every non-card write
 * applied during the fetch is replayed, in order, over the snapshot. This is
 * the rule docs/api/websocket-delivery.md gives API clients (apply the frames that
 * arrived meanwhile on top of the snapshot, idempotently). Replay rather than
 * a per-id comparison like the cards above, because:
 * - Columns, swimlanes, labels, members, custom field definitions and board
 *   fields carry no `version`, so there is nothing to tell an older copy from
 *   a newer one. Replaying a write the snapshot already contains is harmless
 *   (each BoardWrite is idempotent), and a later change the snapshot holds
 *   sends a later frame, which lands after the replayed one. Each write names
 *   only the items it changed (whole lists go through listChange), so an item
 *   the snapshot holds and the screen missed survives the replay.
 * - The writes cascade. A column or swimlane delete also removes its cards
 *   (the server sends only `column.deleted` / `swimlane.deleted`, nothing per
 *   card) and prunes swimlane limits; a label rename or delete rewrites the
 *   copies on every card. Replaying the write repeats the cascade over the
 *   snapshot's cards, including cards this client never had. A deleted column
 *   or swimlane brought back by the snapshot would otherwise stay until the
 *   next full read, since no later event removes it again.
 * - A column or swimlane created meanwhile is put back, so a card created in
 *   it during the fetch (kept above) is not left without its column.
 * - A swimlane.updated write in resolver form (mergeSwimlaneFromBroadcast) is
 *   re-resolved against the snapshot's copy of the swimlane, not the copy
 *   that was on screen.
 * - Every swimlane copy a write carries (a create, either form of an update)
 *   is shaped to the snapshot's `current_user_role` (swimlaneForRole, #2147),
 *   so an HTTP response made under another role is stored as the snapshot's
 *   own swimlanes are.
 *
 * Replay runs after the cards are merged. A card write and a non-card write
 * never undo each other in practice: a card written into a column deleted
 * later in the fetch had already left the board (and is in `removed`), and
 * updateCard drops labels the board no longer has (#1888). A card the screen
 * held in a deleted column but nothing wrote during the fetch is decided by
 * the replayed cascade alone, so a snapshot that has it in another column (a
 * move this tab missed) keeps it there. A written card left without a column
 * or swimlane at the end is dropped (withoutPlacelessCards, #3339).
 */

function mergeFullSnapshot(
  prev: BoardFull | null,
  snapshot: BoardFull,
  touches: FetchTouches,
  // Runs once the cards are merged and before replay, so the caller can see
  // which written cards kept their local copy.
  afterCards?: (merged: BoardFull) => void,
): BoardFull {
  if (!prev || prev.id !== snapshot.id) {
    afterCards?.(snapshot);
    return snapshot;
  }
  const withCards = mergeSnapshotCards(prev, snapshot, touches);
  afterCards?.(withCards);
  return withoutPlacelessCards(touches.replay.reduce((board, write) => write(board), withCards), touches.written);
}

/**
 * `b` without the cards whose column or swimlane is not on the board (#3339), of `among` when given. A card's row
 * can reach a board that never had its column: created, then deleted with the column, while the board was being
 * read. The delete finds no column to take the card with, so the card would stay. Call it only once every write is
 * applied, because the frame that adds the column can come after the card's.
 */
function withoutPlacelessCards(b: BoardFull, among?: ReadonlySet<number>): BoardFull {
  const columns = new Set(b.columns.map((c) => c.id));
  const lanes = new Set(b.swimlanes.map((s) => s.id));
  const cards = b.cards.filter((c) => (among && !among.has(c.id)) || (columns.has(c.column) && lanes.has(c.swimlane)));
  return cards.length === b.cards.length ? b : { ...b, cards };
}

/** The card half of mergeFullSnapshot (#2038). */
function mergeSnapshotCards(prev: BoardFull, snapshot: BoardFull, touches: FetchTouches): BoardFull {
  if (touches.written.size === 0 && touches.siblingPositions.size === 0 && touches.removed.size === 0) return snapshot;
  const local = new Map(prev.cards.map((c) => [c.id, c]));
  const inSnapshot = new Set<number>();
  const cards: Card[] = [];
  let changed = false;
  let archivedMeanwhile = 0;
  for (const card of snapshot.cards) {
    inSnapshot.add(card.id);
    const mine = local.get(card.id);
    if (!mine) {
      // Gone from the screen. Dropped only when it left during the fetch;
      // otherwise this is the drift a reload recovers (a card the client
      // never received).
      const archived = touches.removed.get(card.uid);
      if (archived === undefined) {
        cards.push(card);
      } else {
        changed = true;
        if (archived) archivedMeanwhile += 1;
      }
      continue;
    }
    if (touches.written.has(card.id) && isStaleCard(card, mine)) {
      // The kept copy came from a frame or write response, which never
      // carries `parent` (a copy that has one only carried an older read
      // forward); the snapshot's is the newest read, so it always wins (#1104).
      cards.push({
        ...mine,
        ...(card.parent !== undefined ? { parent: card.parent } : {}),
        ...(card.children_rollup !== undefined ? { children_rollup: card.children_rollup } : {}),
      });
      changed = true;
    } else if (
      touches.siblingPositions.has(card.id) && card.version === mine.version && card.position !== mine.position
    ) {
      cards.push({ ...card, position: mine.position });
      changed = true;
    } else {
      cards.push(card);
    }
  }
  for (const mine of prev.cards) {
    if (!inSnapshot.has(mine.id) && touches.written.has(mine.id)) {
      cards.push(mine);
      changed = true;
    }
  }
  if (!changed) return snapshot;
  const archivedCount = typeof snapshot.archived_card_count === "number"
    ? snapshot.archived_card_count + archivedMeanwhile
    : snapshot.archived_card_count;
  return { ...snapshot, cards, archived_card_count: archivedCount };
}

/**
 * The board without column `columnId`, the cards in it (the server cascades
 * them and sends only `column.deleted`) and its id in swimlane limits. Shared
 * by the local delete and the `column.deleted` frame, and replayed over a
 * `/full/` snapshot that predates the delete (#2130).
 */
function withoutColumn(b: BoardFull, columnId: number): BoardFull {
  return {
    ...b,
    columns: b.columns.filter((c) => c.id !== columnId),
    cards: b.cards.filter((c) => c.column !== columnId),
    swimlanes: pruneLaneLimitColumn(b.swimlanes, columnId),
  };
}

/** The swimlane counterpart of withoutColumn (#2130). */
function withoutSwimlane(b: BoardFull, swimlaneId: number): BoardFull {
  return {
    ...b,
    swimlanes: b.swimlanes.filter((s) => s.id !== swimlaneId),
    cards: b.cards.filter((c) => c.swimlane !== swimlaneId),
    ...(b.custom_field_sets ? { custom_field_sets: pruneSetLane(b.custom_field_sets, swimlaneId) } : {}),
  };
}

/** `b` with new card field definitions; deleted ids also leave every field set (#2570). */
export function withCardDefinitions(b: BoardFull, definitions: CustomFieldDefinition[]): BoardFull {
  const kept = new Set(definitions.map((d) => d.id));
  const removed = new Set(b.custom_field_definitions.filter((d) => !kept.has(d.id)).map((d) => d.id));
  return {
    ...b,
    custom_field_definitions: definitions,
    ...(b.custom_field_sets ? { custom_field_sets: pruneSetFields(b.custom_field_sets, removed) } : {}),
  };
}

/**
 * `items` in `orderedIds` order. An item the list does not name is kept, after
 * the named ones: live, the ids come from the same state and name them all,
 * but replayed over a `/full/` snapshot (#2130) the snapshot can hold a column
 * this client never received, and a reorder must not delete it.
 */
function orderByIds<T extends { id: number }>(items: T[], orderedIds: number[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const named = new Set(orderedIds);
  const ordered = orderedIds.map((id) => byId.get(id)).filter((item): item is T => item !== undefined);
  return [...ordered, ...items.filter((item) => !named.has(item.id))];
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A whole-list write (a reorder frame or response, or the settings Fields tab
 * committing its own list) expressed as what it changed relative to `before`,
 * the list it replaced on screen (#2130). Applied to `current`:
 * - an item `next` dropped is removed;
 * - an item `next` added is inserted (or replaces an echo already there);
 * - an item `next` changed gets only the fields that changed, over the copy in
 *   `current`, and is skipped when `current` no longer has it (deleted);
 * - the order follows `next`; an item `current` has that `next` does not name
 *   (one the screen never had) is kept, placed by its `position`.
 * Applied to `before` it gives `next`, so the live result is unchanged. Replayed
 * over a `/full/` snapshot it does not erase what the snapshot holds and this
 * tab missed, which a plain replace would: the Fields tab's list stops syncing
 * while a row is being edited, and an HTTP response is not ordered against the
 * frames that land around it.
 */
function listChange<T extends { id: number; position: number }>(before: T[], next: T[]): (current: T[]) => T[] {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  const nextIds = new Set(next.map((item) => item.id));
  const removed = new Set(before.filter((item) => !nextIds.has(item.id)).map((item) => item.id));
  return (current) => {
    const currentById = new Map(current.map((item) => [item.id, item]));
    const ordered: T[] = [];
    for (const item of next) {
      const old = beforeById.get(item.id);
      const mine = currentById.get(item.id);
      if (!old) {
        ordered.push(item); // added by this write
      } else if (mine === undefined) {
        continue; // changed here, but gone from `current`: do not bring it back
      } else if (mine === old) {
        ordered.push(item); // untouched since: the live case
      } else {
        const changed = (Object.keys(item) as (keyof T)[]).filter((k) => !sameValue(old[k], item[k]));
        ordered.push(changed.length === 0 ? mine : { ...mine, ...Object.fromEntries(changed.map((k) => [k, item[k]])) });
      }
    }
    for (const extra of current) {
      if (nextIds.has(extra.id) || removed.has(extra.id)) continue;
      const at = ordered.findIndex((item) => item.position > extra.position);
      if (at === -1) ordered.push(extra);
      else ordered.splice(at, 0, extra);
    }
    return ordered;
  };
}

/** The settings `patch` changes; a partial map (`card_sections`) counts key by key. */
function changedSettings(patch: Record<string, unknown>): string[] {
  return Object.entries(patch).flatMap(([field, value]) => (value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.keys(value).map((key) => `${field}.${key}`) : field));
}

/** Insert `item`, or replace the entry with its id: idempotent, so safe to replay (#2130). */
function upsertById<T extends { id: number }>(items: T[], item: T): T[] {
  return items.some((x) => x.id === item.id)
    ? items.map((x) => (x.id === item.id ? item : x))
    : [...items, item];
}

/**
 * Undo an optimistic move that failed (#1969). Only the moved card is touched:
 * restoring the whole pre-request list would also undo every frame that landed
 * while the request was in flight (other cards' edits, a card created, deleted
 * or archived meanwhile). Only its location is put back, and only while the
 * stored copy is still the optimistic one: a newer version that arrived since
 * already carries the server's real location, so it is kept. A card that left
 * the board meanwhile stays gone.
 */
function rollbackMovedCard(cards: Card[], before: Card | undefined): Card[] {
  if (!before) return cards;
  const i = cards.findIndex((c) => c.id === before.id);
  if (i === -1 || isStaleCard(before, cards[i])) return cards;
  const next = cards.slice();
  next[i] = {
    ...cards[i],
    column: before.column,
    swimlane: before.swimlane,
    position: before.position,
    column_entered_at: before.column_entered_at,
    is_stale: before.is_stale,
    gates_passed: before.gates_passed,
  };
  return next;
}

/**
 * A card's optimistic copy at its new location. Moving to another column starts a new
 * visit, so the dwell overlay (#459) drops the card's old time now rather than when the
 * response lands. The server's value replaces this one on the response. A swimlane-only
 * move or a reorder is not a new visit and leaves it alone.
 */
function placeCardOptimistically(
  card: Card,
  columns: Column[],
  { columnId, swimlaneId, position }: Pick<PendingMove, "columnId" | "swimlaneId" | "position">,
  now: string,
): Card {
  const placed = { ...card, column: columnId, swimlane: swimlaneId, position };
  if (columnId === card.column) return placed;
  const isDone = columns.find((c) => c.id === columnId)?.is_done ?? false;
  // #2913: the new visit starts the stale clock again, so the card is not stale until the server says so.
  return { ...placed, column_entered_at: isDone ? null : now, is_stale: false };
}

/**
 * A reorder within one cell (#2277, the phone's Move earlier / Move later, and
 * a same-cell grid drop): placing only the moved card would leave it tied on
 * `position` with a sibling until the `card.moved` frame's `sibling_positions`
 * arrived. So renumber the cell exactly as the server's same-cell move does
 * (`_move_card_attempt` in `backend/boards/services/cards.py`), so the frame
 * changes nothing visible:
 *
 * - `position` is a raw slot, not an index. A same-cell move does NOT compact
 *   the slot the card leaves (only a move out of the cell compacts).
 * - It is clamped to `[0, highest + 1]`, `highest` being the top position of
 *   the cell's other cards (an empty cell clamps to 0).
 * - Every other card in the cell at or above it shifts up by one; the moved
 *   card's own old slot is not in that set.
 *
 * The server's set includes archived cards in the cell, so this does too (a
 * client rarely holds one; an archived card's position is never shown).
 *
 * Returns the siblings' old positions (`previous`) and the positions given
 * here (`optimistic`), so a rollback restores only the siblings no frame has
 * renumbered since. The server's numbers still win: a frame's pairs overwrite
 * these when they differ.
 */
export function reorderWithinCellOptimistically(
  cards: Card[], cardId: number, position: number,
): { cards: Card[]; previous: Map<number, number>; optimistic: Map<number, number> } {
  const moved = cards.find((c) => c.id === cardId);
  const previous = new Map<number, number>();
  const optimistic = new Map<number, number>();
  if (!moved) return { cards, previous, optimistic };
  const inCell = (c: Card) => c.id !== cardId && c.column === moved.column && c.swimlane === moved.swimlane;
  let highest: number | null = null;
  for (const c of cards) if (inCell(c) && (highest === null || c.position > highest)) highest = c.position;
  const at = Math.max(0, Math.min(position, highest === null ? 0 : highest + 1));
  let changed = false;
  const out = cards.map((c) => {
    if (c.id === cardId) {
      if (c.position === at) return c;
      changed = true;
      return { ...c, position: at };
    }
    if (!inCell(c) || c.position < at) return c;
    changed = true;
    previous.set(c.id, c.position);
    optimistic.set(c.id, c.position + 1);
    return { ...c, position: c.position + 1 };
  });
  return { cards: changed ? out : cards, previous, optimistic };
}

export function useBoard() {
  const { id } = useParams<{ id: string }>();
  const boardId = Number(id);
  // The board the hook is on right now. A request's response is applied only
  // while this still equals the boardId the request was made for (#3369):
  // useBoard persists across /boards/:id, so a late response would otherwise
  // land on the next board.
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;
  const { notify: notifyToast } = useToast();
  // A refused structural write otherwise rolls back with no word (#3365).
  // `forBoardId` is the board the write was made on: when the user has since
  // switched boards, the board on screen was not touched, so the toast names the
  // one that was ("Nothing changed on Board A") rather than saying "the board was restored".
  const failed = useCallback((title: string, err: unknown, forBoardId: number, forBoardName: string | undefined) => {
    const reason = failureReason(err);
    const tail = boardIdRef.current === forBoardId
      ? "The board was restored."
      : forBoardName ? `Nothing changed on ${forBoardName}.` : "Nothing changed on the board you left.";
    notifyToast({ key: "board-write-failed", variant: "danger", title, message: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}. ${tail}` });
  }, [notifyToast]);
  const [board, setBoard] = useState<BoardFull | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // True once the board came back 404/403 (deleted or access lost, #2041). The
  // page swaps in an "isn't available" state; the hook never redirects.
  const [unavailable, setUnavailable] = useState(false);
  const [moveError, setMoveError] = useState<MoveBlockedError | null>(null);
  const [entryWarning, setEntryWarning] = useState<EntryWarning | null>(null);
  const entryWarningSeqRef = useRef(0);
  const clearEntryWarning = useCallback(() => setEntryWarning(null), []);
  // Warn mode (#1923): a move that went through lists what is unmet. Shared by
  // the plain and the forced move: a forced WIP move into a Warn column is
  // still a move into it, so its notice must not be lost.
  const announceEntryWarning = useCallback((cardId: number, columnId: number, unmet?: EntryWarning["unmet"]) => {
    if (!unmet || unmet.length === 0) return;
    const columnName = boardRef.current?.columns.find((c) => c.id === columnId)?.name ?? "";
    entryWarningSeqRef.current += 1;
    setEntryWarning({ cardId, columnName, unmet, seq: entryWarningSeqRef.current });
  }, []);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);

  // Ref mirrors the latest board state so callbacks can read it without
  // capturing `board` in their dependency arrays. This stabilizes the
  // identity of moveCard / forceMoveCard / reorderColumns / reorderSwimlanes
  // across renders, preventing unnecessary re-renders of memoized children.
  const boardRef = useRef(board);
  boardRef.current = board;

  const pendingMoveRef = useRef(pendingMove);
  pendingMoveRef.current = pendingMove;

  // Request-sequence guard (#1463): overlapping fetches (visibility + reconnect
  // resync, or a manual reload) can resolve out of order, so only the most
  // recently *started* request may write to state. A ref keeps load /
  // silentReload identities stable.
  const fetchSeqRef = useRef(0);
  // True while a (loading-skeleton) `load` has been superseded or is in flight
  // and no later fetch has produced board state yet. Lets a failed silent
  // resync that superseded a `load` fall back to it instead of leaving the
  // caller's rollback un-applied.
  const loadPendingRef = useRef(false);

  // Bumped by every other writer of archived_card_count: local archive and
  // unarchive, and full reloads (which re-seed it from /full/). A page-0
  // refresh whose response lands after one of those was computed before it,
  // so applying it would overwrite the fresher count with a lower one - the
  // unsafe under-count direction #1289 guards against. Discard such responses.
  const archivedCountGen = useRef(0);

  // Per card, the highest `card.moved` event_id (the frame's change-feed id,
  // #1114) whose data set that card's position (#1890). A position shift does
  // not bump `version`, so two moves of different cards in one cell send the
  // same siblings at the same version, and only the event_id orders them: the
  // later move locks the cell's card rows before it inserts its feed row, so
  // ids follow commit order for any two moves that touch the same card. Kept
  // per card, not per board, because moves in unrelated cells are not ordered
  // against each other. Kept across `/full/` responses on purpose: a frame
  // applied while the fetch was in flight can be newer than a frame for the
  // same card that is delivered after the response lands, and clearing here
  // would let that late frame move the card back. event_id is the global feed
  // PK and card ids are unique across boards, so an entry is never wrong for a
  // later board; the map is bounded by the cards moved in this session.
  const positionEventIds = useRef(new Map<number, number>());

  // Label ids a card.updated frame named before the board knew the label
  // (#1933): card id -> the label objects dropUnknownLabels stripped. A
  // label.created that races behind the card echo puts them back (addLabel).
  // Each later card frame for the card replaces its entry, so a label the card
  // really lost is never restored; a full snapshot and a label delete clear it.
  const pendingCardLabels = useRef(new Map<number, Label[]>());

  // When the latest `/full/` response was applied (Date.now()), or null before
  // the first one. BoardView compares it with the socket's first open (#1968):
  // the socket joins the board's broadcast group only after `/full/` returned,
  // so a frame committed in between is never delivered and the snapshot does
  // not contain it either. A ref (not state) because only that open reads it.
  const lastFullAtRef = useRef<number | null>(null);
  // The latest updateBoardSettings call that changed each setting (#3524).
  const newestSettingChange = useRef(new Map<string, object>());
  const getLastFullFetchAt = useCallback(() => lastFullAtRef.current, []);

  // The writes applied while the latest `/full/` fetch is in flight, or null
  // when none is (#2038, #2130); see mergeFullSnapshot. Each writer reads the
  // ref when it is called and records into that set from inside its setBoard
  // updater, where it knows whether the card is on the board. Reading it at
  // call time matters: React may run an updater queued before the response
  // arrived only after the response's own updater was queued, but always
  // before it, so the write still lands in the set the response merges with.
  // A writer called after the response captures null (or a newer fetch's set)
  // and its updater runs after the merge, on top of it.
  const fetchTouchesRef = useRef<FetchTouches | null>(null);
  const startFetchTouches = useCallback((): FetchTouches => {
    const touches: FetchTouches = { written: new Set(), siblingPositions: new Set(), removed: new Map(), replay: [], recountArchived: false };
    fetchTouchesRef.current = touches;
    return touches;
  }, []);

  // Applies a non-card write to the board and records it for the in-flight
  // fetch, if any, so the response replays it over its snapshot (#2130; see
  // mergeFullSnapshot). The set is read at call time, as for the card writers.
  //
  // `derive` builds the write from the board it is first applied to, the live
  // one, for a write defined by what it changed there (listChange). The replay
  // entry applies whatever the live updater derived; that updater runs before
  // the response's merge (see fetchTouchesRef), and deriving twice (React
  // StrictMode) yields equivalent writes.
  //
  // A card that a write removed (a column or swimlane delete) and that was
  // itself written during this fetch is also recorded as removed: its copy on
  // screen is the server's latest, so it really was in the deleted column, but
  // the snapshot may hold it in its previous column, out of reach of the
  // replayed cascade. Any other card is left to the cascade: its copy on
  // screen may be stale (the reload may be recovering a missed move), and the
  // replayed delete removes exactly the snapshot cards that are in the column.
  //
  // Returns a retraction for an optimistic write that later failed without a
  // reload: a write the server refused is not one the snapshot predates.
  const writeBoardFrom = useCallback((derive: (live: BoardFull) => BoardWrite): (() => void) => {
    const touches = fetchTouchesRef.current;
    let derived: BoardWrite | null = null;
    const entry: BoardWrite = (b) => (derived ? derived(b) : b);
    touches?.replay.push(entry);
    setBoard((b) => {
      if (!b) return b;
      derived = derive(b);
      const next = derived(b);
      if (touches && next.cards.length < b.cards.length) {
        const kept = new Set(next.cards.map((c) => c.id));
        for (const c of b.cards) {
          if (!kept.has(c.id) && touches.written.has(c.id)) touches.removed.set(c.uid, false);
        }
      }
      return next;
    });
    return () => {
      if (!touches) return;
      const i = touches.replay.lastIndexOf(entry);
      if (i !== -1) touches.replay.splice(i, 1);
    };
  }, []);
  const writeBoard = useCallback((write: BoardWrite) => writeBoardFrom(() => write), [writeBoardFrom]);
  // Applies a /full/ response that won the sequence guard. Closing the set
  // first stops later writers from recording into it. Like the close on a
  // failed fetch, this is hygiene rather than correctness: a later writer's
  // updater runs after the merge, and the next fetch opens a fresh set, so a
  // write into a closed set is never read. It only stops a set that is no
  // longer needed from collecting ids.
  const applyFullSnapshot = useCallback((snapshot: BoardFull, touches: FetchTouches) => {
    if (fetchTouchesRef.current === touches) fetchTouchesRef.current = null;
    setBoard((prev) => mergeFullSnapshot(prev, snapshot, touches, (withCards) => {
      // A parked label belongs to the local copy that lost it. Drop the entry
      // only for a card the snapshot replaced; a card this tab wrote during the
      // fetch keeps its label-stripped copy (see mergeSnapshotCards), so its
      // entry must survive for the label.created that is still to come (#1933).
      const snapCards = new Map(snapshot.cards.map((c) => [c.id, c]));
      const mergedCards = new Map(withCards.cards.map((c) => [c.id, c]));
      for (const cardId of [...pendingCardLabels.current.keys()]) {
        const kept = touches.written.has(cardId) && mergedCards.get(cardId) !== snapCards.get(cardId);
        if (!kept) pendingCardLabels.current.delete(cardId);
      }
    }));
  }, []);

  // Deleting a column or swimlane cascades to its archived cards, which the
  // client never holds (they are paged in only by ArchivedCardsPanel) and the
  // *.deleted event does not say how many there were (#1637). Guessing would
  // either under-count, which lets the Danger Zone skip typed confirmation, or
  // keep the stale overstated count. Ask the server for the authoritative
  // count instead. That is one page-0 request, which serializes up to 50 full
  // cards just to read `count` (the API has no count-only form), so it is only
  // made when the board had archived cards at all (`known`, when given, is
  // the count to judge that by instead of the one on screen).
  //
  // A request made while a `/full/` fetch is in flight is flagged on it
  // (#2130): its answer is discarded when the fetch lands first (the
  // archivedCountGen guard), or overwritten by the snapshot's count, read
  // before the delete, when it lands first. Either way the count would stay
  // too high, so the fetch asks again once its snapshot is applied.
  const refreshArchivedCount = useCallback((known?: number | null) => {
    const touches = fetchTouchesRef.current;
    if (touches) touches.recountArchived = true;
    const count = known === undefined ? boardRef.current?.archived_card_count : known;
    if (!count) return;
    const gen = archivedCountGen.current;
    getArchivedCards(boardId, 0)
      .then((page) => {
        if (gen !== archivedCountGen.current) return;
        // b.id guard: BoardProvider stays mounted across /boards/:id changes,
        // so a late response for board A must never land on board B.
        setBoard((b) => b && b.id === boardId ? { ...b, archived_card_count: page.count } : b);
      })
      .catch(() => {
        // Keep the previous count: it can only overstate, the safe direction.
      });
  }, [boardId]);

  // A truthy `known` asks even when the count on screen is 0, which may itself be the stale value (#2089).
  const recountArchivedCards = useCallback(() => refreshArchivedCount(1), [refreshArchivedCount]);

  const load = useCallback(() => {
    // #2749: arriving from a child board preview, paint its already-fetched read at once; the real read below
    // still runs (no skeleton) and replaces it, so stale preview columns never persist.
    const seeded = peekBoardSeed(boardId);
    if (seeded) setBoard(seeded);
    setLoading(!seeded);
    // A retry from the load-error state must clear it, or the error and the skeleton show together.
    setError(null);
    const seq = ++fetchSeqRef.current;
    const touches = startFetchTouches();
    loadPendingRef.current = true;
    archivedCountGen.current += 1;
    getBoardFull(boardId)
      .then((b) => {
        if (seq !== fetchSeqRef.current) return;
        loadPendingRef.current = false;
        archivedCountGen.current += 1;
        lastFullAtRef.current = Date.now();
        clearBoardSeed();
        setUnavailable(false);
        applyFullSnapshot(b, touches);
        if (touches.recountArchived) refreshArchivedCount(b.archived_card_count);
      })
      .catch((err) => {
        // A superseded failure must not surface: the newer request owns state.
        if (seq !== fetchSeqRef.current) return;
        clearBoardSeed();
        if (fetchTouchesRef.current === touches) fetchTouchesRef.current = null;
        loadPendingRef.current = false;
        if (err?.response?.status === 404 || err?.response?.status === 403) {
          // Board doesn't exist or user lost access. The API answers both the
          // same way, so the page shows one "isn't available" state (#2041).
          setUnavailable(true);
        } else {
          setError("Failed to load board");
        }
      })
      // Only the latest request clears `loading`; a superseded load is skipped,
      // and its superseder (load or silentReload) clears it when it settles, so
      // loading can never stay stuck true.
      .finally(() => { if (seq === fetchSeqRef.current) setLoading(false); });
  }, [boardId, startFetchTouches, applyFullSnapshot, refreshArchivedCount]);

  // `load` changes only with boardId. /boards/:id reuses this instance across
  // boards, so a previous board's unavailable/error state must not carry over
  // into the next board's load (#2041).
  useEffect(() => {
    setUnavailable(false);
    setError(null);
    load();
  }, [load]);

  // Silent reload — re-fetches the full board without flashing the loading
  // skeleton.  Used by tab-focus reconciliation so the resync is invisible
  // to the user unless the board no longer exists or access was revoked.
  // Like `load`, it keeps the card writes that landed while it was in flight
  // (#2038, mergeFullSnapshot).
  // Returns the fetch, settled once its state is applied (or refused), so a caller can tell the
  // board changes it brings from the viewer's own (#2700, the live lane order). It never rejects.
  const silentReload = useCallback((): void | Promise<void> => {
    const seq = ++fetchSeqRef.current;
    const touches = startFetchTouches();
    archivedCountGen.current += 1;
    return getBoardFull(boardId)
      .then((b) => {
        if (seq !== fetchSeqRef.current) return;
        loadPendingRef.current = false;
        archivedCountGen.current += 1;
        lastFullAtRef.current = Date.now();
        setUnavailable(false);
        applyFullSnapshot(b, touches);
        if (touches.recountArchived) refreshArchivedCount(b.archived_card_count);
      })
      .catch((err) => {
        if (seq !== fetchSeqRef.current) return;
        if (fetchTouchesRef.current === touches) fetchTouchesRef.current = null;
        if (err?.response?.status === 404 || err?.response?.status === 403) {
          // Lost mid-session: same state as the initial load (#2041).
          setUnavailable(true);
        } else if (loadPendingRef.current) {
          // This resync superseded a `load` that never delivered state; retry
          // it rather than silently dropping the caller's refresh/rollback.
          load();
        }
        // Otherwise swallow silently — a background resync failure is not
        // worth surfacing to the user; the WS connection will recover it.
      })
      .finally(() => { if (seq === fetchSeqRef.current) setLoading(false); });
  }, [boardId, load, startFetchTouches, applyFullSnapshot, refreshArchivedCount]);

  const clearMoveError = useCallback(() => {
    setMoveError(null);
    setPendingMove(null);
  }, []);

  const moveCard = useCallback(async (
    cardId: number,
    columnId: number,
    swimlaneId: number,
    position: number,
    gatesPassed?: number,
    gateReason?: string,
  ): Promise<MoveOutcome> => {
    // Read before the first await (#3701): a Move form's refusal is reported by the form, not announced again.
    const mark = takeMoveOrigin();
    if (!boardRef.current) return { ok: false, error: new Error("board not loaded") };

    // Optimistic update — capture the card's pre-move copy for rollback via
    // the ref so this callback does not depend on the `board` state value.
    const before = boardRef.current.cards.find((c) => c.id === cardId);
    // Read now, for a replay after a refusal: by then the cell may hold more cards (#3360).
    const append = position >= appendPosition(otherCardsInCell(boardRef.current.cards, { cardId, columnId, swimlaneId }));
    const movedAt = new Date().toISOString();
    const sameCell = before !== undefined && before.column === columnId && before.swimlane === swimlaneId;
    let siblingsBefore = new Map<number, number>();
    let siblingsOptimistic = new Map<number, number>();
    setBoard((b) => {
      if (!b) return b;
      if (sameCell) {
        const r = reorderWithinCellOptimistically(b.cards, cardId, position);
        siblingsBefore = r.previous;
        siblingsOptimistic = r.optimistic;
        return { ...b, cards: withOptimisticGates(r.cards, cardId, before, columnId, gatesPassed) };
      }
      return {
        ...b,
        cards: withOptimisticGates(b.cards.map((c) =>
          c.id === cardId
            ? placeCardOptimistically(c, b.columns, { columnId, swimlaneId, position }, movedAt)
            : c
        ), cardId, before, columnId, gatesPassed),
      };
    });

    // Send the card's version for optimistic concurrency control — the server
    // rejects the move if another user has modified the card since we last
    // fetched it.
    const cardVersion = boardRef.current.cards.find((c) => c.id === cardId)?.version;

    try {
      // `gates_passed` only when the caller chose a sub-column (#1102): omitted
      // keeps it within a column and starts the card at 0 in a new one.
      const { card, entry_unmet: entryUnmet } = await apiMoveCard(boardId, cardId, {
        column_id: columnId, swimlane_id: swimlaneId, position, version: cardVersion,
        ...(gatesPassed !== undefined ? { gates_passed: gatesPassed } : {}),
        ...(gateReason ? { gate_reason: gateReason } : {}),
      });
      // A socket frame for a later change (a remote edit, or another move) can
      // arrive before this response; keep that newer copy (#1969).
      const touches = fetchTouchesRef.current;
      setBoard((b) => {
        if (!b) return b;
        const cards = replaceCardUnlessStale(b.cards, card);
        if (cards === b.cards) return b;
        // Recorded only when applied: a copy #1969 dropped as stale must not
        // protect the card from the snapshot (#2038).
        touches?.written.add(card.id);
        return { ...b, cards };
      });
      // A stale "Move failed" / limit toast must not outlive a later success (#1761).
      clearMoveError();
      // Warn mode (#1923): the move went through; the server lists what is unmet.
      announceEntryWarning(cardId, columnId, entryUnmet);
      return { ok: true };
    } catch (err: unknown) {
      // Roll back the optimistic update, leaving frames that landed meanwhile.
      setBoard((b) => {
        if (!b) return b;
        let cards = rollbackMovedCard(b.cards, before);
        // A same-cell reorder also renumbered the siblings; put them back,
        // but only those still at the position this move gave them: another
        // client's `card.moved` frame that renumbered one meanwhile holds the
        // server's newer slot, which the old one must not overwrite.
        if (siblingsBefore.size > 0) {
          let restored: Card[] | null = null;
          for (let i = 0; i < cards.length; i++) {
            const c = cards[i];
            const p = siblingsBefore.get(c.id);
            if (p === undefined || c.position !== siblingsOptimistic.get(c.id)) continue;
            restored ??= cards.slice();
            restored[i] = { ...c, position: p };
          }
          if (restored) cards = restored;
        }
        return cards === b.cards ? b : { ...b, cards };
      });
      // On 409, surface a structured error for the UI to display.
      let surfaced = false;
      const axiosErr = err as { response?: { status?: number; data?: unknown } };
      if (axiosErr?.response?.status === 403) {
        const data = axiosErr.response.data as { code?: string; detail?: string };
        surfaced = true; setMoveError(mark({ code: "permission_denied", detail: data?.detail ?? "You do not have permission to move this card." }));
      } else if (axiosErr?.response?.status === 404) {
        // The card or board is gone, or access to the board was lost: a
        // caller with no access gets 404, not 403. Reload so the board either
        // refreshes or, when it is no longer reachable, shows the unavailable page -
        // rather than the card silently snapping back.
        load();
      } else if (axiosErr?.response?.status === 503) {
        // The instance went read-only mid-drag (#783). Without this branch the
        // card silently snaps back with no explanation at all — the optimistic
        // update makes the move look like it succeeded right up until it
        // vanishes.
        const data = axiosErr.response.data as { code?: string; detail?: string };
        if (data?.code === "maintenance_mode") {
          surfaced = true; setMoveError(mark({ code: "maintenance_mode", detail: data.detail ?? "Maintenance mode is active." }));
        }
      } else if (axiosErr?.response?.status === 409) {
        const data = axiosErr.response.data as MoveBlockedError;
        if (data?.code === "version_conflict") {
          // Another user modified this card — reload the board to get fresh state.
          surfaced = true; setMoveError(mark(data));
          load();
        } else if (data?.code === "entry_requirements_unmet") {
          // #1923: the server names every other limit this move trips in `also`
          // (as bodies), and one force plus a reason covers them all.
          surfaced = true;
          setMoveError(mark({ ...data, also: alsoSentences(data.also) }));
          // Hard too (#2571): "Fill in and move" replays it without force; no
          // surface offers force on a Hard refusal, and the server refuses it.
          setPendingMove({ cardId, columnId, swimlaneId, position, gatesPassed, append });
        } else if (data?.code && (SOFT_LIMIT_CODES.has(data.code) || HARD_LIMIT_CODES.has(data.code))) {
          const board = boardRef.current;
          const predicted = board ? otherTrippedLimits(board, before, columnId, swimlaneId, data.code) : [];
          // A hard WIP refusal that also tripped an entry requirement carries it
          // in the server's `also` (#1923); merge it after the predicted limits.
          const fromServer = alsoSentences("also" in data ? data.also : undefined)
            .filter((line) => !predicted.includes(line));
          const also = [...predicted, ...fromServer];
          // Server `also` is absent here unless an entry requirement tripped, so `fromServer` is then non-empty.
          surfaced = true; setMoveError(mark(also.length > 0 ? { ...data, also } as MoveBlockedError : data));
          // Hard-blocked moves have no retry path — never set pendingMove.
          if (SOFT_LIMIT_CODES.has(data.code)) setPendingMove({ cardId, columnId, swimlaneId, position, gatesPassed, append });
        }
      }
      // Every failure gets a visible message; the branches above only cover the
      // limit/permission/maintenance/conflict codes (#1761).
      if (!surfaced) {
        setMoveError(mark(genericMoveFailure(err)));
      }
      // Surface the failure to the caller (#1761). Drag-and-drop ignores it;
      // CardDetail uses it to roll back its local copy and name the cause.
      return { ok: false, error: err };
    }
  }, [boardId, load, clearMoveError, announceEntryWarning]);

  // Admin-only: move a card with force=true, bypassing a soft WIP/weight limit.
  // Shared by the toast's override (forceMoveCard, which replays pendingMove)
  // and CardDetail's Move popover (forceMoveCardTo, which passes its own
  // target): the panel's backdrop and focus trap make the toast unreachable
  // while the panel is open, so the popover offers the override itself (#1772).
  // Like moveCard it never rejects; failures are reported in the result.
  // `keepRefusal` (#1923): the toast's reason dialog lives on the current
  // refusal, so it stays until the move succeeds; a failure is the dialog's to
  // report, and the typed reason survives it.
  // `force = false` (#2571) replays the refused move as a plain move, after
  // "Fill in and move" saved the values: a refusal that is no longer an entry
  // refusal (only a WIP limit still trips) replaces the toast with its own.
  const runForcedMove = useCallback(async (move: PendingMove, reason?: string, keepRefusal = false, force = true): Promise<MoveOutcome> => {
    const mark = takeMoveOrigin();
    if (!boardRef.current) return { ok: false, error: new Error("board not loaded") };
    const { cardId, columnId, swimlaneId, gatesPassed } = move;
    // Never lower than the refused position: a caller's "last" sentinel (9999) stays as sent.
    const position = move.append
      ? Math.max(move.position, appendPosition(otherCardsInCell(boardRef.current.cards, move)))
      : move.position;
    if (!keepRefusal) clearMoveError();

    const before = boardRef.current.cards.find((c) => c.id === cardId);
    const movedAt = new Date().toISOString();
    setBoard((b) => {
      if (!b) return b;
      return {
        ...b,
        cards: withOptimisticGates(b.cards.map((c) =>
          c.id === cardId
            ? placeCardOptimistically(c, b.columns, { columnId, swimlaneId, position }, movedAt)
            : c
        ), cardId, before, columnId, gatesPassed),
      };
    });

    try {
      const { card, entry_unmet: entryUnmet } = await apiMoveCard(boardId, cardId, {
        column_id: columnId, swimlane_id: swimlaneId, position,
        ...(gatesPassed !== undefined ? { gates_passed: gatesPassed } : {}),
        ...(reason ? { override_reason: reason } : {}),
      }, force);
      // A socket frame for a later change (a remote edit, or another move) can
      // arrive before this response; keep that newer copy (#1969).
      const touches = fetchTouchesRef.current;
      setBoard((b) => {
        if (!b) return b;
        const cards = replaceCardUnlessStale(b.cards, card);
        if (cards === b.cards) return b;
        // Recorded only when applied: a copy #1969 dropped as stale must not
        // protect the card from the snapshot (#2038).
        touches?.written.add(card.id);
        return { ...b, cards };
      });
      // Only the refusal this move answered: a newer one stays.
      if (keepRefusal && pendingMoveRef.current === move) clearMoveError();
      announceEntryWarning(cardId, columnId, entryUnmet);
      return { ok: true };
    } catch (err: unknown) {
      setBoard((b) => {
        if (!b) return b;
        const cards = rollbackMovedCard(b.cards, before);
        return cards === b.cards ? b : { ...b, cards };
      });
      if (keepRefusal && !force) {
        const data = (err as { response?: { status?: number; data?: MoveBlockedError } })?.response?.data;
        if (data?.code && data.code !== "entry_requirements_unmet" && KNOWN_MOVE_ERROR_CODES.has(data.code)) {
          setMoveError(mark("also" in data && data.also ? { ...data, also: alsoSentences(data.also) } as MoveBlockedError : data));
          setPendingMove(SOFT_LIMIT_CODES.has(data.code) ? move : null);
          return { ok: false, error: err, surfaced: true };
        }
      }
      if (keepRefusal) return { ok: false, error: err };
      // Surface any structured error so the user knows the override failed
      // (e.g. a server error or unexpected 409) rather than silently reverting.
      // This generic pass-through already covers the maintenance_mode 503
      // (#783) — its body carries the same {code, detail} shape — so no
      // dedicated branch is added here. Reachable only in the narrow case where
      // maintenance mode is switched on between a blocked move and the
      // operator's override of it.
      const axiosErr = err as { response?: { status?: number; data?: unknown } };
      if (axiosErr?.response?.data) {
        const data = axiosErr.response.data as MoveBlockedError;
        if (data?.code && KNOWN_MOVE_ERROR_CODES.has(data.code)) {
          setMoveError(mark("also" in data && data.also ? { ...data, also: alsoSentences(data.also) } as MoveBlockedError : data));
          return { ok: false, error: err };
        }
      }
      // No structured body (network error, bare 5xx): still say so (#1761).
      setMoveError(mark(genericMoveFailure(err)));
      return { ok: false, error: err };
    }
  }, [boardId, clearMoveError, announceEntryWarning]);

  // Retry the last blocked move (the toast's "Move anyway"). Takes no
  // arguments: App passes it straight to the toast's onClick.
  const forceMoveCard = useCallback(async (reason?: string): Promise<MoveOutcome | void> => {
    if (pendingMoveRef.current) return runForcedMove(pendingMoveRef.current, reason, reason !== undefined);
  }, [runForcedMove]);

  // "Fill in and move" (#2571): send the refused move again, without force,
  // once the values are saved. Keeps the refusal on a failure, for the dialog.
  // The card sheet and the peek pass their own `target`: closing the toast drops
  // pendingMove, and a later refusal replaces it with another card's move.
  const retryMoveCard = useCallback(async (target?: PendingMove): Promise<MoveOutcome> => {
    const move = target ?? pendingMoveRef.current;
    if (!move) return { ok: false, error: new Error("no refused move to retry") };
    const outcome = await runForcedMove(move, undefined, true, false);
    // As after a plain move, a stale refusal must not outlive the success (#1761).
    if (target && outcome.ok) clearMoveError();
    return outcome;
  }, [runForcedMove, clearMoveError]);

  // Force a move to an explicit target, independent of pendingMove (#1772).
  const forceMoveCardTo = useCallback(
    (cardId: number, columnId: number, swimlaneId: number, position: number, gatesPassed?: number, reason?: string): Promise<MoveOutcome> =>
      runForcedMove({ cardId, columnId, swimlaneId, position, gatesPassed }, reason),
    [runForcedMove],
  );

  // Every card writer below records into the in-flight fetch's set, read at
  // call time (#2038; see fetchTouchesRef).
  const addCard = useCallback((card: Card) => {
    const touches = fetchTouchesRef.current;
    setBoard((b) => {
      if (!b) return b;
      if (!b.cards.some((c) => c.id === card.id)) {
        touches?.written.add(card.id);
        return { ...b, cards: [...b.cards, card] };
      }
      // Already present (the create response and the card.created echo both
      // land here): an older copy must not replace a newer one (#1969), nor
      // count as a write for an in-flight fetch.
      const cards = replaceCardUnlessStale(b.cards, card);
      if (cards === b.cards) return b;
      touches?.written.add(card.id);
      return { ...b, cards };
    });
  }, []);

  const removeCard = useCallback((cardId: number) => {
    const touches = fetchTouchesRef.current;
    setBoard((b) => {
      if (!b) return b;
      const gone = b.cards.find((c) => c.id === cardId);
      pendingCardLabels.current.delete(cardId);
      if (gone) touches?.removed.set(gone.uid, false);
      return { ...b, cards: b.cards.filter((c) => c.id !== cardId) };
    });
  }, []);

  // Archive / unarchive keep BoardFull.archived_card_count current in-session,
  // because the settings modal's Danger Zone gates typed-name confirmation on
  // it (#1289) and /full/ only reports it at load time. Each updater only moves
  // the count when the card actually leaves or enters `cards`, so the local
  // handler and the echoed card.archived / card.unarchived socket event for
  // the same action never double-count, whichever lands first.
  //
  // `uid` is the frame's card_uid when the caller has one. A card.archived
  // frame for a card not on screen is still recorded for an in-flight fetch
  // (#2038): the snapshot may hold the card from before the archive, and must
  // not bring it back.
  const archiveCardWhere = useCallback((match: (c: Card) => boolean, uid?: string) => {
    archivedCountGen.current += 1;
    const touches = fetchTouchesRef.current;
    setBoard((b) => {
      if (!b) return b;
      if (uid !== undefined) touches?.removed.set(uid, true);
      const gone = b.cards.filter((element) => match(element));
      if (gone.length === 0) return b;
      for (const c of gone) {
        touches?.removed.set(c.uid, true);
        pendingCardLabels.current.delete(c.id);
      }
      return {
        ...b,
        cards: b.cards.filter((c) => !match(c)),
        archived_card_count: (b.archived_card_count ?? 0) + 1,
      };
    });
  }, []);
  const archiveCard = useCallback((cardId: number) => archiveCardWhere((c) => c.id === cardId), [archiveCardWhere]);
  const archiveCardByUid = useCallback((cardUid: string) => archiveCardWhere((c) => c.uid === cardUid, cardUid), [archiveCardWhere]);

  const unarchiveCard = useCallback((card: Card) => {
    archivedCountGen.current += 1;
    const touches = fetchTouchesRef.current;
    setBoard((b) => {
      if (!b) return b;
      if (b.cards.some((c) => c.id === card.id)) {
        // A stale copy is dropped and, like everywhere, not recorded (#2038).
        const cards = replaceCardUnlessStale(b.cards, card);
        if (cards === b.cards) return b;
        touches?.written.add(card.id);
        return { ...b, cards };
      }
      touches?.written.add(card.id);
      return {
        ...b,
        cards: [...b.cards, card],
        archived_card_count: Math.max(0, (b.archived_card_count ?? 0) - 1),
      };
    });
  }, []);

  // Every non-card writer below goes through writeBoard (or writeBoardFrom),
  // so a `/full/` response replays it over its snapshot (#2130). Each write is
  // idempotent, since the snapshot may already contain it, and names what it
  // changes by id.
  const addColumn = useCallback((column: Column) => {
    writeBoard((b) => ({ ...b, columns: upsertById(b.columns, column) }));
  }, [writeBoard]);

  const removeColumn = useCallback(async (columnId: number) => {
    // Recorded although optimistic: a failure reloads, and that reload
    // supersedes any fetch this was recorded for, so the write is never
    // replayed over a snapshot when the server refused it.
    writeBoard((b) => withoutColumn(b, columnId));
    // Named in a failure toast that settles after a board switch (#3365).
    const boardName = boardRef.current?.name;
    try {
      await apiDeleteColumn(boardId, columnId);
    } catch (err) {
      // Re-fetch on failure so the column and its cards reappear, and say why (#3365).
      failed("Column not deleted", err, boardId, boardName);
      if (boardIdRef.current === boardId) load();
      return;
    }
    // Do not rely on the socket echo to correct the archived count (#1637).
    refreshArchivedCount();
  }, [failed, boardId, load, refreshArchivedCount, writeBoard]);

  const addSwimlane = useCallback((swimlane: Swimlane) => {
    // Shaped to the role of the board it is applied to, live or replayed over
    // a `/full/` snapshot (swimlaneForRole, #2147).
    writeBoard((b) => ({ ...b, swimlanes: upsertById(b.swimlanes, swimlaneForRole(swimlane, b)) }));
  }, [writeBoard]);

  const updateCard = useCallback((card: Card, siblingPositions?: readonly CardSiblingPosition[], eventId?: number) => {
    // Fed by card.updated and card.moved frames and by every HTTP card response
    // (CardDetail, CardItem, the bulk toolbar), which are not ordered against
    // each other: an older version must not replace a newer one (#1969).
    // dropUnknownLabels: a response/echo that lands after label.deleted must not
    // put the deleted label back on the card (#1888).
    //
    // `siblingPositions` is card.moved's `sibling_positions` (#1890), applied
    // in the same update so the cell never renders half-renumbered. A frame
    // from an older server has none, and only the card is applied, as before.
    // The pairs of a frame whose moved card is stale are dropped with it: a
    // later change to that card has already landed, and if it was another move
    // in the same cell, its frame already applied newer positions for the same
    // siblings at the same (unbumped) version, which these would undo.
    //
    // `eventId` is a card.moved frame's event_id. Versions cannot order two
    // frames that set one card's position at the same version (two moves of
    // different cards in its cell), so positionEventIds does: a pair, or the
    // moved card's own position, is not applied over a position a frame with a
    // higher event_id already set. Without an event_id (an older server, or an
    // HTTP response) nothing is compared or recorded: the pre-#1890 behavior.
    //
    // The updater reads and writes positionEventIds. It stays idempotent (it
    // only raises entries to the frame's own id, and compares with a strict
    // >), so React running it twice gives the same result.
    //
    // For an in-flight `/full/` fetch (#2038) it records the card when it is on
    // the board, and each sibling whose position this frame set.
    const ordered = typeof eventId === "number" && Number.isFinite(eventId);
    const touches = fetchTouchesRef.current;
    setBoard((b) => {
      if (!b) return b;
      const seen = positionEventIds.current;
      const newerThanFrame = (id: number) => ordered && (seen.get(id) ?? -Infinity) > eventId;
      const record = (id: number) => {
        if (ordered && !newerThanFrame(id)) seen.set(id, eventId);
      };
      const stored = b.cards.find((c) => c.id === card.id);
      const cardStale = isStaleCard(card, stored);
      const keepPosition = stored !== undefined && newerThanFrame(card.id);
      let cards = replaceCardUnlessStale(b.cards, card, (c) => {
        const prepared = carryParent(dropUnknownLabels(c, b.labels), stored);
        return keepPosition && stored ? { ...prepared, position: stored.position } : prepared;
      });
      if (!cardStale) {
        record(card.id);
        const unknown = card.labels.filter((l) => !b.labels.some((bl) => bl.id === l.id));
        if (unknown.length > 0) pendingCardLabels.current.set(card.id, unknown);
        else pendingCardLabels.current.delete(card.id);
      }
      // Only a copy that was applied counts as a write: a frame #1969 dropped
      // as stale must not protect a pre-fetch copy from the snapshot (#2038).
      if (stored && !cardStale) touches?.written.add(card.id);
      if (Array.isArray(siblingPositions) && siblingPositions.length > 0 && !cardStale) {
        const fresh = siblingPositions.filter((p) => typeof p?.id === "number" && !newerThanFrame(p.id));
        const before = cards;
        cards = applySiblingPositions(cards, fresh);
        for (const p of fresh) record(p.id);
        if (touches && cards !== before) {
          for (let i = 0; i < cards.length; i++) {
            if (cards[i] !== before[i]) touches.siblingPositions.add(cards[i].id);
          }
        }
      }
      return cards === b.cards ? b : { ...b, cards };
    });
  }, []);

  // A column.updated for a column the board does not hold (deleted, or never
  // received) changes nothing, here and when replayed.
  // A stage edit (#1102) carries `remapped`: the cards whose `gates_passed`
  // the server re-indexed, with their bumped version. Applied here so the grid
  // never shows a card in a sub-column that no longer exists; the key itself
  // is stripped so the stored column matches the serializer shape.
  const updateColumn = useCallback((column: Column & { remapped?: StageRemap[] }) => {
    const { remapped, ...plain } = column;
    writeBoard((b) => ({
      ...b,
      columns: b.columns.map((c) => c.id === plain.id ? plain : c),
      cards: applyStageRemap(b.cards, remapped),
    }));
  }, [writeBoard]);

  // An upsert, not an append: replayed over a snapshot that already lists the
  // label (#2130), an append would show it twice.
  // A card.updated echo can beat its label.created (#1933): updateCard stripped
  // the then-unknown label and parked it in pendingCardLabels, so it is put back
  // on those cards here. The ref is read inside the updater, not when addLabel is
  // called, because updateCard fills it from its own updater, which may not have
  // run yet when both frames land in one React batch. Reading is idempotent (a
  // re-run gives the same result and nothing is deleted here); an entry is
  // dropped by the card's next frame, a card removal, removeLabel or a snapshot.
  const addLabel = useCallback((label: Label) => {
    writeBoard((b) => {
      const restore = new Set<number>();
      for (const [cardId, labels] of pendingCardLabels.current) {
        if (labels.some((l) => l.id === label.id)) restore.add(cardId);
      }
      return {
        ...b,
        labels: upsertById(b.labels, label),
        cards: restore.size === 0 ? b.cards : b.cards.map((c) =>
          restore.has(c.id) && !c.labels.some((l) => l.id === label.id)
            ? { ...c, labels: [...c.labels, label] }
            : c),
      };
    });
  }, [writeBoard]);

  const updateLabel = useCallback((label: Label) => {
    // The server broadcasts only the label on `label.updated`, so the copies
    // embedded in cards[*].labels would keep the old name/color (#1888).
    // Untouched cards keep their identity. Replayed over a `/full/` snapshot
    // (#2130), this also renames the copies on the snapshot's cards.
    writeBoard((b) => ({
      ...b,
      labels: b.labels.map((l) => l.id === label.id ? label : l),
      cards: b.cards.map((c) => c.labels.some((l) => l.id === label.id)
        ? { ...c, labels: c.labels.map((l) => l.id === label.id ? label : l) }
        : c),
    }));
  }, [writeBoard]);

  const removeLabel = useCallback((labelUid: string) => {
    for (const [cardId, labels] of pendingCardLabels.current) {
      const rest = labels.filter((l) => l.uid !== labelUid);
      if (rest.length === 0) pendingCardLabels.current.delete(cardId);
      else if (rest.length !== labels.length) pendingCardLabels.current.set(cardId, rest);
    }
    // The server drops the card<->label M2M rows silently and broadcasts only
    // `label.deleted` (no per-card `card.updated`), so strip the label from
    // every local card too (#1888); CardItem renders card.labels unfiltered.
    // Cards not holding the label keep their identity so memo'd CardItems
    // do not re-render. Replayed over a `/full/` snapshot (#2130), this also
    // strips it from the snapshot's cards.
    writeBoard((b) => ({
      ...b,
      labels: b.labels.filter((l) => l.uid !== labelUid),
      cards: b.cards.map((c) => c.labels.some((l) => l.uid === labelUid)
        ? { ...c, labels: c.labels.filter((l) => l.uid !== labelUid) }
        : c),
    }));
  }, [writeBoard]);

  // Custom fields (#371) — one wholesale-replace setter rather than granular
  // add/update/remove mutators like labels above. Callers pass either the full
  // resulting array (the Fields tab's local mutations, `custom_field.reordered`)
  // or an updater `(prev) => next` (the `custom_field.created/updated/deleted`
  // WS events in BoardView, #1970). The updater runs inside `setBoard`, so it
  // sees the latest state even when frames arrive before a re-render.
  const applyCustomFieldDefinitions = useCallback((definitions: CustomFieldDefinition[] | ((prev: CustomFieldDefinition[]) => CustomFieldDefinition[])) => {
    // Updater form (#1970): socket frames can land before React re-renders, so
    // a caller building the next array from render-captured state would
    // overwrite a previous frame's change. Replayed over a `/full/` snapshot
    // (#2130), the updater runs against the snapshot's list, so BoardView's
    // `custom_field.created` updater is an upsert. A whole list (the Fields
    // tab, `custom_field.reordered`) is replayed as what it changed
    // (listChange), so it cannot erase a definition the snapshot holds.
    if (typeof definitions === 'function') {
      writeBoard((b) => withCardDefinitions(b, definitions(b.custom_field_definitions)));
      return;
    }
    writeBoardFrom((live) => {
      const change = listChange(live.custom_field_definitions, definitions);
      return (b) => withCardDefinitions(b, change(b.custom_field_definitions));
    });
  }, [writeBoard, writeBoardFrom]);

  // Field sets (#2570) — same two forms as the definitions setter above: an
  // updater for socket frames, or a whole list replayed as what it changed.
  const applyFieldSets = useCallback((sets: CustomFieldSet[] | ((prev: CustomFieldSet[]) => CustomFieldSet[])) => {
    if (typeof sets === 'function') {
      writeBoard((b) => ({ ...b, custom_field_sets: sets(b.custom_field_sets ?? []) }));
      return;
    }
    writeBoardFrom((live) => {
      const change = listChange(live.custom_field_sets ?? [], sets);
      return (b) => ({ ...b, custom_field_sets: change(b.custom_field_sets ?? []) });
    });
  }, [writeBoard, writeBoardFrom]);

  // Row field schema (#1140) — exactly parallel to the card version above,
  // and separate because the two are independent per-board schemas.
  const applySwimlaneFieldDefinitions = useCallback((definitions: SwimlaneCustomFieldDefinition[] | ((prev: SwimlaneCustomFieldDefinition[]) => SwimlaneCustomFieldDefinition[])) => {
    // A changed definition also reshapes the swimlanes already held
    // (swimlaneForRole, #2147), so they match the schema without a reload.
    if (typeof definitions === 'function') {
      writeBoard((b) => {
        const next = { ...b, swimlane_custom_field_definitions: definitions(b.swimlane_custom_field_definitions) };
        return { ...next, swimlanes: next.swimlanes.map((s) => swimlaneForRole(s, next)) };
      });
      return;
    }
    writeBoardFrom((live) => {
      const change = listChange(live.swimlane_custom_field_definitions, definitions);
      return (b) => {
        const next = { ...b, swimlane_custom_field_definitions: change(b.swimlane_custom_field_definitions) };
        return { ...next, swimlanes: next.swimlanes.map((s) => swimlaneForRole(s, next)) };
      };
    });
  }, [writeBoard, writeBoardFrom]);

  // Member rows merge with mergeMemberRow, so a frame replayed over a `/full/`
  // snapshot (#2130) keeps the snapshot's is_site_admin and all-content flags.
  const addMember = useCallback((membership: BoardMembership) => {
    writeBoard((b) => {
      const exists = b.members.some((m) => m.user.id === membership.user.id);
      return exists
        ? { ...b, members: b.members.map((m) => m.user.id === membership.user.id ? mergeMemberRow(m, membership, b.owner?.id) : m) }
        : { ...b, members: [...b.members, mergeMemberRow({ ...membership } as EffectiveBoardMember, membership, b.owner?.id)] };
    });
  }, [writeBoard]);

  const updateMember = useCallback((membership: BoardMembership) => {
    writeBoard((b) => ({ ...b, members: b.members.map((m) => m.user.id === membership.user.id ? mergeMemberRow(m, membership, b.owner?.id) : m) }));
  }, [writeBoard]);

  const removeMember = useCallback((userId: number) => {
    // Removing a membership does not remove an all-content user's access
    // (#1301): keep them listed with no membership row. A later re-read lists
    // them again only for a reader who sees the all-content roster, or when
    // they are also inherited from the board's group or the owner.
    writeBoard((b) => ({
      ...b,
      members: b.members.flatMap((m): EffectiveBoardMember[] => {
        if (m.user.id !== userId) return [m];
        // The owner stays an implicit admin without a row (#1905).
        if (b.owner?.id === userId) return [{ ...m, id: null, role: "admin" }];
        return m.has_all_content_access
          ? [{ ...m, id: null, role: "site_admin", has_all_content_access: true }]
          : [];
      }),
    }));
  }, [writeBoard]);

  // A whole column or swimlane list: a column.reordered / swimlane.reordered
  // frame, or a reorder response. Replayed as what it changed (listChange,
  // #2130), so it cannot erase a column or swimlane the snapshot holds.
  const writeColumnList = useCallback((columns: Column[]) => {
    writeBoardFrom((live) => {
      const change = listChange(live.columns, columns);
      return (b) => ({ ...b, columns: change(b.columns) });
    });
  }, [writeBoardFrom]);
  const writeSwimlaneList = useCallback((swimlanes: Swimlane[]) => {
    writeBoardFrom((live) => {
      const change = listChange(live.swimlanes, swimlanes);
      return (b) => ({ ...b, swimlanes: change(b.swimlanes) });
    });
  }, [writeBoardFrom]);

  const applyColumnOrder = useCallback((columns: Column[]) => {
    writeColumnList(columns);
  }, [writeColumnList]);

  const applySwimlaneOrder = useCallback((swimlanes: Swimlane[]) => {
    writeSwimlaneList(swimlanes);
  }, [writeSwimlaneList]);

  const reorderColumns = useCallback(async (orderedIds: number[]) => {
    if (!boardRef.current) return;
    // Only the order is kept for the rollback, never the list itself (#2964). boardRef is the last
    // rendered board, so a column added in the same tick (BoardView's insert-at-position calls
    // addColumn and then this) is not in it yet, and neither is a column or an edit that lands
    // while the request is in flight. Restoring a saved list would drop or revert those.
    const prevOrder = boardRef.current.columns.map((c) => c.id);
    const retract = writeBoard((b) => ({ ...b, columns: orderByIds(b.columns, orderedIds) }));
    // Named in a failure toast that settles after a board switch (#3365).
    const boardName = boardRef.current?.name;
    try {
      // An HTTP response is not ordered against frames: applied as what it
      // changed (listChange), it cannot drop a column created meanwhile.
      const saved = await apiReorderColumns(boardId, orderedIds);
      if (boardIdRef.current !== boardId) return true;
      writeColumnList(saved);
      return true;
    } catch (err) {
      failed("Columns not reordered", err, boardId, boardName);
      if (boardIdRef.current !== boardId) return false;
      // This failure rolls back without a reload, so the optimistic order
      // must not be replayed over an in-flight fetch's snapshot (#2130),
      // which holds the order the server kept.
      retract();
      // A column the old order does not name (one created since) goes last, where the server's create put it.
      setBoard((b) => b ? { ...b, columns: orderByIds(b.columns, prevOrder) } : b);
      return false;
    }
  }, [failed, boardId, writeBoard, writeColumnList]);


  const reorderSwimlanes = useCallback(async (orderedIds: number[]) => {
    if (!boardRef.current) return;
    // Recorded although optimistic: a failure reloads (below), superseding
    // any fetch this was recorded for (#2130).
    writeBoard((b) => ({ ...b, swimlanes: orderByIds(b.swimlanes, orderedIds) }));
    // Named in a failure toast that settles after a board switch (#3365).
    const boardName = boardRef.current?.name;
    try {
      const saved = await apiReorderSwimlanes(boardId, orderedIds);
      if (boardIdRef.current !== boardId) return;
      writeSwimlaneList(saved);
    } catch (err) {
      failed("Swimlanes not reordered", err, boardId, boardName);
      if (boardIdRef.current !== boardId) return;
      // Re-fetch on failure rather than rolling back to a stale snapshot.
      // A stale snapshot (captured before addSwimlane ran) would drop any
      // swimlane added in the same batch, even though it was persisted.
      load();
    }
  }, [failed, boardId, load, writeBoard, writeSwimlaneList]);

  /**
   * Replace one swimlane wholesale. Callers handling a `swimlane.updated`
   * *broadcast* must pass a payload already merged through
   * `mergeSwimlaneFromBroadcast` — the broadcast is built from the public
   * serializer and would otherwise blank an admin's contact_email, notes, and
   * admin-only field values (#1140).
   */
  const updateSwimlane = useCallback((swimlane: Swimlane | ((board: BoardFull) => Swimlane)) => {
    // Resolver form (#1970): the socket handler derives the merged swimlane
    // from the latest board state, not a render-captured copy. Replayed over a
    // `/full/` snapshot (#2130), it resolves against the snapshot's copy.
    // Both forms are then shaped to the role of the board they are applied to
    // (swimlaneForRole, #2147): the object form is an HTTP response shaped by
    // the role the request was made under, which a replayed snapshot's role
    // need not match.
    writeBoard((b) => {
      const next = swimlaneForRole(typeof swimlane === 'function' ? swimlane(b) : swimlane, b);
      return { ...b, swimlanes: b.swimlanes.map((s) => s.id === next.id ? next : s) };
    });
  }, [writeBoard]);

  const removeSwimlane = useCallback(async (swimlaneId: number) => {
    // Recorded although optimistic: a failure reloads, superseding any fetch
    // this was recorded for (#2130), as in removeColumn.
    writeBoard((b) => withoutSwimlane(b, swimlaneId));
    // Named in a failure toast that settles after a board switch (#3365).
    const boardName = boardRef.current?.name;
    try {
      await apiDeleteSwimlane(boardId, swimlaneId);
    } catch (err) {
      failed("Swimlane not deleted", err, boardId, boardName);
      if (boardIdRef.current !== boardId) return;
      load();
      return;
    }
    refreshArchivedCount();
  }, [failed, boardId, load, refreshArchivedCount, writeBoard]);

  // Pure state-only helpers for WebSocket receive path — these update local
  // state without firing API calls, preventing redundant round-trips when
  // another client's mutation is broadcast to all connected clients.
  //
  // The frame names the column by uid. Replayed over a `/full/` snapshot
  // (#2130), the uid is looked up in the snapshot, so a column this client
  // never received is still removed, with its cards.
  const evictColumn = useCallback((columnUid: string) => {
    writeBoard((b) => {
      const col = b.columns.find((c) => c.uid === columnUid);
      return col ? withoutColumn(b, col.id) : b;
    });
    refreshArchivedCount();
  }, [refreshArchivedCount, writeBoard]);

  const evictSwimlane = useCallback((swimlaneUid: string) => {
    writeBoard((b) => {
      const sl = b.swimlanes.find((s) => s.uid === swimlaneUid);
      return sl ? withoutSwimlane(b, sl.id) : b;
    });
    refreshArchivedCount();
  }, [refreshArchivedCount, writeBoard]);

  // Runs once a first-open replay has applied its last event (#3339). Not
  // recorded for an in-flight fetch: mergeFullSnapshot does the same for the
  // cards it keeps, and recording a removal would drop the snapshot's copy.
  const dropCardsWithoutPlace = useCallback(() => {
    setBoard((b) => (b ? withoutPlacelessCards(b) : b));
  }, []);

  // card.deleted. Recorded for an in-flight fetch even when the card is not on
  // screen, so a snapshot read before the delete cannot bring it back (#2038).
  const evictCardByUid = useCallback((cardUid: string) => {
    const touches = fetchTouchesRef.current;
    setBoard((b) => {
      if (!b) return b;
      touches?.removed.set(cardUid, false);
      return { ...b, cards: b.cards.filter((c) => c.uid !== cardUid) };
    });
  }, []);

  // `card.parent_changed` refetch results (#1104): sets only `parent`, so a
  // read that raced a newer edit cannot revert any other field. Ids no longer
  // on the board are skipped.
  const applyCardParents = useCallback((
    parents: ReadonlyMap<number, CardParent | null>,
    planned?: ReadonlyMap<number, CardPlannedFields>,
  ) => {
    if (parents.size === 0) return;
    writeBoard((b) => {
      let changed = false;
      const cards = b.cards.map((c) => {
        if (!parents.has(c.id)) return c;
        changed = true;
        // #2371: the planned fields from the same read, when it sent them.
        return { ...c, parent: parents.get(c.id) ?? null, ...planned?.get(c.id) };
      });
      return changed ? { ...b, cards } : b;
    });
  }, [writeBoard]);

  // `card.children_changed` refetch results (#2210): sets only
  // `children_rollup`, for the same reason as applyCardParents.
  // `null` drops the card's rollup (#2446): a leftover parent on a flag-off board stops being a
  // parent with its last child, and the server then sends none.
  const applyCardChildrenRollups = useCallback((rollups: ReadonlyMap<number, CardChildrenRollup | null>) => {
    if (rollups.size === 0) return;
    writeBoard((b) => {
      let changed = false;
      const cards = b.cards.map((c) => {
        const r = rollups.get(c.id);
        if (r === undefined) return c;
        if (r === null) {
          if (c.children_rollup === undefined) return c;
          changed = true;
          const { children_rollup: _dropped, ...rest } = c;
          void _dropped;
          return rest;
        }
        changed = true;
        return { ...c, children_rollup: r };
      });
      return changed ? { ...b, cards } : b;
    });
  }, [writeBoard]);

  const mergeBoardState = useCallback((patch: Partial<BoardFull>) => {
    // archived_card_count is deliberately NOT merged (#1289). board.updated
    // payloads are full BoardSerializer snapshots taken at emit time, so one
    // that lands after a local archive would overwrite the incremented count
    // with the older, lower value — and the later card.archived echo cannot
    // re-add it because the card has already left `cards`. A low count lets
    // the Danger Zone skip typed confirmation. Taking max(local, payload)
    // instead would go wrong the other way after an unarchive (a stale
    // snapshot would re-raise the count). The archive/unarchive handlers and
    // refreshArchivedCount (guarded by archivedCountGen against being overtaken
    // by them or by a reload) are therefore the only in-session writers; a full
    // reload re-seeds it.
    //
    // Fed by board.updated, share_link.updated, board.star_changed, the
    // viewer's own role change and HTTP responses (health status, the Sharing
    // tab), all replayed over an in-flight `/full/` snapshot (#2130).
    //
    // A role change also reshapes the swimlanes already held (swimlaneForRole,
    // #2147), so they match the new role without waiting for the reload
    // BoardView starts on a self role change, including when that reload fails.
    const { archived_card_count: _ignored, ...rest } = patch;
    writeBoard((b) => {
      // #2250: a broadcast's source carries no setter/note; keep the held
      // detail while it describes the same set (mergeHealthSource).
      const merged = 'health_status_source' in rest
        ? { ...rest, health_status_source: mergeHealthSource(b.health_status_source, rest.health_status_source ?? null) }
        : rest;
      const next = clearLaneOrdersOnPerLaneOrderOff(b, dropEmptyRollupsOnChildCardsOff(b, { ...b, ...merged }));
      if (next.staleness_threshold_days !== b.staleness_threshold_days && next.staleness_threshold_days !== undefined) {
        next.columns = withBoardStaleDays(next.columns, next.staleness_threshold_days);
      }
      if (!('current_user_role' in rest)) return next;
      return { ...next, swimlanes: next.swimlanes.map((s) => swimlaneForRole(s, next)) };
    });
  }, [writeBoard]);

  // Resolves with the error on failure, null on success, so a settings control
  // can say why the server refused (the Child cards switch, #1104).
  // Two quick changes of one setting are sent in turn (patchBoard, #3524). When the
  // first is refused, the second is still on its way and is what the control shows:
  // a reload would put the older value back over it, and a message would be about a
  // value the user has already replaced. So only the newest change of a setting
  // reloads and reports.
  const updateBoardSettings = useCallback(async (patch: Record<string, unknown>): Promise<unknown> => {
    if (!boardRef.current) return null;
    const change = {};
    const settings = changedSettings(patch);
    for (const setting of settings) newestSettingChange.current.set(setting, change);
    // Recorded although optimistic: a failure reloads, superseding any fetch
    // this was recorded for (#2130).
    // `card_sections` is a partial map (only the switches being set, #2891), so it
    // merges into the held one; a shallow spread would read unsent keys as on.
    writeBoard((b) => {
      const sections = patch.card_sections ? { ...b.card_sections, ...(patch.card_sections as object) } as BoardFull["card_sections"] : undefined;
      // #2894: turning weight enforcement on over a switch to card counts ends
      // it and shows Weight again, as the server's save does.
      const endsSwitch = endsWeightLimitsSwitch(b, patch);
      return clearLaneOrdersOnPerLaneOrderOff(b, dropEmptyRollupsOnChildCardsOff(b, {
        ...b,
        ...patch,
        ...(sections ? { card_sections: sections } : {}),
        ...(endsSwitch ? {
          weight_limits_suspended: false,
          card_sections: { ...(sections ?? b.card_sections), weight: true } as BoardFull["card_sections"],
        } : {}),
      }));
    });
    try {
      await apiPatchBoard(boardId, patch);
      return null;
    } catch (err) {
      // Reload fresh state on failure. The settings modal toasts the returned
      // error (#3365); callers that show their own inline error do not.
      if (settings.length > 0 && settings.every((setting) => newestSettingChange.current.get(setting) !== change)) return null;
      if (boardIdRef.current === boardId) load();
      return err;
    }
  }, [boardId, load, writeBoard]);

  return { board, loading, error, unavailable, reload: load, silentReload, getLastFullFetchAt, ...({ recountArchivedCards, dropCardsWithoutPlace } as { recountArchivedCards?: () => void; dropCardsWithoutPlace?: () => void }), moveCard, forceMoveCard, forceMoveCardTo, ...({ retryMoveCard } as { retryMoveCard?: (target?: PendingMove) => Promise<MoveOutcome> }), moveError, ...({ entryWarning, clearEntryWarning } as { entryWarning?: EntryWarning | null; clearEntryWarning?: () => void }), ...({ pendingMoveCardId: pendingMove?.cardId } as { pendingMoveCardId?: number | null }), clearMoveError, addCard, removeCard, archiveCard, archiveCardByUid, unarchiveCard, addColumn, removeColumn, addSwimlane, updateCard, updateColumn, addLabel, updateLabel, removeLabel, applyCustomFieldDefinitions, applyFieldSets, applySwimlaneFieldDefinitions, addMember, updateMember, removeMember, applyColumnOrder, applySwimlaneOrder, reorderColumns, reorderSwimlanes, updateSwimlane, removeSwimlane, updateBoardSettings, evictColumn, evictSwimlane, evictCardByUid, mergeBoardState, applyCardParents, applyCardChildrenRollups };
}

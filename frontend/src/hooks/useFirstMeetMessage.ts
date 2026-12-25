import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dismissNotice, updateQuietDefaultsPrefs } from "../api/auth";
import type { BoardFull, Card, Column, CustomFieldDefinition, NoticeKey, User } from "../types";
import { isDimensionField } from "../utils/stages";
import { boardHasColumnRules } from "../utils/columnRulesVisibility";
import { useOnboardingTourRunning } from "../utils/onboardingTourRunning";
import { childCardsTip, dimensionsTip, entryRequirementsTip, listNames, subColumnsTip, tracksTip } from "../utils/firstMeetCopy";

/**
 * #3201 — first-meet tips and the one-time upgrade lines, one message per visit.
 *
 * One hook decides what (if anything) the board shows, so two messages can never be on screen together:
 * - The onboarding tour comes first. While it runs nothing shows (the #3183 contract), and a visit that had the
 *   tour never shows an upgrade line: the line waits for a later visit. A tip may follow once the tour ends.
 * - Then the upgrade line (members: `upgrade_line`; board admins: `upgrade_line_admin`).
 * - Then a "Moved here" note (#3127), every role: Board actions (`moved_board_actions`) first, and View
 *   (`moved_view`) only once that one is dismissed, so on a later visit. Each is a candidate only while its trigger
 *   is on screen (`boardActionsOnScreen`, `viewMenuOnScreen`), so a note that cannot be drawn never claims the visit.
 * - Then the "Marks on compact cards" note (#3317, `tip_compact_marks`), every role, on the View trigger, while
 *   Compact cards that draw a mark (overdue, due soon, stale, needs a new owner) are on screen
 *   (`compactMarksOnScreen`). It is for new accounts too, so it is not an upgrade key, and it shows once per viewer:
 *   the visit that claims it retires it on the account (it stays up for that visit until Got it / Esc).
 * - Then a first-meet tip (sub-columns, tracks, entry requirements, dimensions, child cards), in that order.
 *   Board admins get none of them (#3494): they set these up, and the copy is written for people who did not.
 * - A visit is this tab's session (sessionStorage). The first message shown claims the visit; it stays until it
 *   is dismissed or used, and after that nothing else shows until the next visit. Tips never queue behind each
 *   other: the next one waits for a new visit, not for the first to close.
 *
 * A "Moved here" note shows on at most TWO visits per account (#3284): the first time, and once more as a reminder,
 * whether or not Got it was clicked. A visit that claims the note counts as a showing (localStorage, per user and
 * key, so a refresh in the same visit does not count). The second showing retires the note on the account at once
 * so no third visit shows it, but not in this tab's `localDismissed` and without echoing it into `currentUser`:
 * the reminder must stay on screen for the rest of its visit. Got it / Esc retires at once, as before.
 *
 * Eligibility fails closed: a server that sends no `dismissed_notices` (older than 1.3) shows nothing, and the
 * server already lists the upgrade keys (both upgrade lines and both "Moved here" notes) as dismissed for anyone who
 * joined after the upgrade marker (or when the marker is unknown), so a new account never sees them.
 */

export type TipKey = "tip_sub_columns" | "tip_tracks" | "tip_entry_requirements" | "tip_dimensions" | "tip_child_cards_use";
type UpgradeKey = "upgrade_line" | "upgrade_line_admin";
export type MovedKey = "moved_board_actions" | "moved_view";
/** #3317: the one-time note that explains the marks on Compact cards. */
export type MarksKey = "tip_compact_marks";

/** #3317: the note's words (US English; the owner's copy, exact). */
export const COMPACT_MARKS_TEXT =
  "Marks on compact cards: a filled flag is overdue, an outlined flag is due soon, bars are stale, and ⇄ means the card needs a new owner. Press and hold, or hover, a card for details.";

export type FirstMeetMessage =
  | { kind: "upgrade"; key: UpgradeKey }
  | { kind: "moved"; key: MovedKey }
  | { kind: "marks"; key: MarksKey }
  | { kind: "tip"; key: TipKey; columnId: number; text: string };

/**
 * The upgrade lines describe #3174's visibility pass (members see column rules only when they apply, and the View ›
 * Show column rules switch). Live since that pass landed on the board (#3174), so the line describes what changed.
 * Who gets it is the server's call: it lists both upgrade keys as dismissed for anyone who joined after the upgrade
 * marker, so only accounts from before the upgrade see it, once.
 */
export const UPGRADE_LINES_LIVE = true;

const VISIT_KEY = (userId: number) => `visiban:first-meet-visit:${userId}`;
interface VisitState { shown?: NoticeKey; tourSeen?: boolean }

function readVisit(userId: number): VisitState {
  try {
    const raw = sessionStorage.getItem(VISIT_KEY(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as VisitState) : {};
  } catch {
    return {};
  }
}
const MOVED_COUNT_KEY = (userId: number, key: string) => `visiban:moved-showings:${userId}:${key}`;
/** #3284: how many visits have claimed a "Moved here" note; at this many it is retired on the account. */
export const MOVED_MAX_SHOWINGS = 2;
function readMovedShowings(userId: number, key: string): number {
  try { return Number.parseInt(localStorage.getItem(MOVED_COUNT_KEY(userId, key)) ?? "0", 10) || 0; } catch { return 0; }
}
const MOVED_KEYS: MovedKey[] = ["moved_board_actions", "moved_view"];
function bumpMovedShowings(userId: number, key: string): number {
  try {
    const k = MOVED_COUNT_KEY(userId, key);
    const n = (Number.parseInt(localStorage.getItem(k) ?? "0", 10) || 0) + 1;
    localStorage.setItem(k, String(n));
    return n;
  } catch {
    return 1; // storage blocked: never auto-retire on a count we cannot keep; Got it / Esc still work
  }
}
function writeVisit(userId: number, next: VisitState): void {
  try { sessionStorage.setItem(VISIT_KEY(userId), JSON.stringify(next)); } catch { /* best effort */ }
}

/** "A", "A and B", "A, B and C" (#3200: its home is utils/firstMeetCopy, re-exported for existing callers). */
export { listNames };

/** A column with its own stale threshold (a column value or Never), as the threshold pill reads it. */
const hasEntryRequirements = (c: Column) => (c.entry_requirements?.length ?? 0) > 0 && c.entry_enforcement != null;

/**
 * #3201: using a concept retires its tip, like dismissing it. What counts as use, per concept:
 * - sub-columns: moving a card between a stage's steps (`movedBetweenSteps`, utils/stages).
 * - entry requirements: moving a card into a column that has them, from another column (this helper). The rule
 *   let it in, so the person has met the concept the tip explains.
 * - tracks: changing a track's value on a card that sits in a stage with tracks (`changedTrackValue`).
 */
export function movedIntoEntryColumn(before: Pick<Card, "id" | "column">[], done: Pick<Card, "id">[], column: Column): boolean {
  if (!hasEntryRequirements(column)) return false;
  const doneIds = new Set(done.map((c) => c.id));
  return before.some((c) => doneIds.has(c.id) && c.column !== column.id);
}

/** #3201: the card's value for one of its stage's track fields changed (see `movedIntoEntryColumn`). */
export function changedTrackValue(
  before: Pick<Card, "custom_field_values"> | undefined,
  after: Pick<Card, "column" | "custom_field_values">,
  columns: readonly Column[],
): boolean {
  if (!before) return false;
  const tracks = columns.find((c) => c.id === after.column)?.tracks ?? [];
  if (tracks.length === 0) return false;
  const valueOf = (card: Pick<Card, "custom_field_values">, fieldId: number) =>
    JSON.stringify(card.custom_field_values?.find((v) => v.field_definition === fieldId)?.value ?? null);
  return tracks.some((t) => valueOf(before, t.field_id) !== valueOf(after, t.field_id));
}

/**
 * #3494: a dimension's value or plan changed on the card, which is using dimensions. A payload without
 * `dimension_plans` says nothing about plans.
 */
export function changedDimension(
  before: Pick<Card, "custom_field_values" | "dimension_plans"> | undefined,
  after: Pick<Card, "custom_field_values" | "dimension_plans">,
  definitions: CustomFieldDefinition[],
): boolean {
  if (!before) return false;
  if (after.dimension_plans && JSON.stringify(before.dimension_plans ?? []) !== JSON.stringify(after.dimension_plans)) return true;
  const valueOf = (card: Pick<Card, "custom_field_values">, fieldId: number) =>
    JSON.stringify(card.custom_field_values?.find((v) => v.field_definition === fieldId)?.value ?? null);
  return definitions.some((d) => isDimensionField(d) && valueOf(before, d.id) !== valueOf(after, d.id));
}

type TipBoard = Pick<BoardFull, "columns" | "custom_field_definitions" | "custom_field_sets">;

/** #3200: the words come from utils/firstMeetCopy, the one home for this copy. */
function tipText(key: TipKey, column: Column, board: TipBoard, dimensionNames: readonly string[] = []): string {
  if (key === "tip_dimensions") return dimensionsTip(dimensionNames);
  if (key === "tip_child_cards_use") return childCardsTip(column.name);
  if (key === "tip_sub_columns") return subColumnsTip(column.name, (column.sub_columns ?? []).map((s) => s.name));
  if (key === "tip_tracks") return tracksTip(column.name, (column.tracks ?? []).map((t) => t.name));
  const names = (column.entry_requirements ?? []).map((r) =>
    board.custom_field_definitions?.find((d) => d.uid === r.field_uid)?.name
      ?? board.custom_field_sets?.find((s) => s.uid === r.field_set_uid)?.name,
  ).filter((n): n is string => !!n);
  return entryRequirementsTip(column.name, names);
}

/** The first header (left to right, shown and expanded) where each concept appears, in the tip order. */
export function pickTip(
  board: TipBoard,
  dismissed: ReadonlySet<string>,
  opts: {
    showSubColumns: boolean; hiddenColumnIds: ReadonlySet<number>; collapsedColumnIds: ReadonlySet<number>; onlyColumnId?: number | null;
    /** #3174: the viewer's column-rules decision (View › Show column rules, or the board lock). */
    columnRulesShown?: boolean;
    /** #3174: cards failing each column's entry requirements. */
    entryUnmetByColumn?: ReadonlyMap<number, number>;
    /** #3494: per column, the names of the dimension chips its cards draw. Absent: no dimensions tip. */
    dimensionsByColumn?: ReadonlyMap<number, readonly string[]>;
    /** #3494: columns where a card draws its child count. Absent: no child cards tip. */
    childCardColumnIds?: ReadonlySet<number>;
  },
): Extract<FirstMeetMessage, { kind: "tip" }> | null {
  // On a phone only the current column renders, so only its concepts may claim the visit's message slot (#3201).
  const shown = board.columns.filter((c) => !opts.hiddenColumnIds.has(c.id) && !opts.collapsedColumnIds.has(c.id) && (opts.onlyColumnId === undefined || c.id === opts.onlyColumnId));
  const tests: [TipKey, (c: Column) => boolean][] = [
    ["tip_sub_columns", (c) => opts.showSubColumns && (c.sub_columns?.length ?? 0) >= 2],
    ["tip_tracks", (c) => (c.tracks?.length ?? 0) > 0],
    // #3174: only where the header draws the entry marker for this viewer (ColumnHeader `entryMarkerShown`): with
    // column rules shown, or while cards in the column fail it. A bare rule with nothing unmet is quiet for a
    // member, and a tip must not point at a marker they cannot see. Both inputs absent: no entry tip (fails closed).
    ["tip_entry_requirements", (c) => hasEntryRequirements(c) && (opts.columnRulesShown === true || (opts.entryUnmetByColumn?.get(c.id) ?? 0) > 0)],
    ["tip_dimensions", (c) => (opts.dimensionsByColumn?.get(c.id)?.length ?? 0) > 0],
    ["tip_child_cards_use", (c) => opts.childCardColumnIds?.has(c.id) === true],
  ];
  for (const [key, test] of tests) {
    if (dismissed.has(key)) continue;
    const column = shown.find((c) => test(c));
    if (column) return { kind: "tip", key, columnId: column.id, text: tipText(key, column, board, opts.dimensionsByColumn?.get(column.id)) };
  }
  return null;
}

export interface FirstMeetInput {
  board: TipBoard & Pick<BoardFull, "always_show_column_rules">;
  user: Pick<User, "show_column_rules" | "dismissed_notices"> | null;
  /** Board role: admin (or site admin) gets only the admin upgrade line; viewers get no tips. */
  role: "admin" | "member" | "collaborator" | "viewer";
  tourRunning: boolean;
  visit: VisitState;
  /** Dismissed in this tab but not (yet, or in the demo never) on the account. */
  localDismissed: ReadonlySet<string>;
  showSubColumns: boolean;
  hiddenColumnIds: ReadonlySet<number>;
  collapsedColumnIds: ReadonlySet<number>;
  upgradeLinesLive?: boolean;
  /** Phone: the one column that renders; `null` before it is known (no tip), undefined elsewhere. */
  onlyColumnId?: number | null;
  /** #3127: the Board actions ⋮ trigger is drawn, so its "Moved here" note can be. Omitted: no note. */
  boardActionsOnScreen?: boolean;
  /** #3127: the View trigger with Show as is drawn, so its "Moved here" note can be. Omitted: no note. */
  viewMenuOnScreen?: boolean;
  /** #3317: Compact cards that draw a mark are on screen, under a drawn View trigger. Omitted: no note. */
  compactMarksOnScreen?: boolean;
  /** #3174: whether this viewer sees column rules (`useColumnRulesSwitch().show`); absent reads as off. */
  columnRulesShown?: boolean;
  /** #3174: cards failing each column's entry requirements (BoardView `entryUnmetByColumn`). */
  entryUnmetByColumn?: ReadonlyMap<number, number>;
  /** #3494: see `pickTip`. */
  dimensionsByColumn?: ReadonlyMap<number, readonly string[]>;
  childCardColumnIds?: ReadonlySet<number>;
}

/** Pure decision, for the hook and for tests. */
export function pickFirstMeetMessage(input: FirstMeetInput): FirstMeetMessage | null {
  const { board, user, role, tourRunning, visit, localDismissed } = input;
  // Fail closed: no user, or a server that does not send dismissed_notices.
  if (!user || !Array.isArray(user.dismissed_notices) || tourRunning) return null;
  const dismissed = new Set<string>([...user.dismissed_notices, ...localDismissed]);
  const candidates: FirstMeetMessage[] = [];
  const live = input.upgradeLinesLive ?? UPGRADE_LINES_LIVE;
  if (live && !visit.tourSeen && boardHasColumnRules(board.columns)) {
    if (role === "admin") {
      if (!dismissed.has("upgrade_line_admin")) candidates.push({ kind: "upgrade", key: "upgrade_line_admin" });
    } else if (!dismissed.has("upgrade_line") && user.show_column_rules !== true && board.always_show_column_rules !== true) {
      // Someone who already turned the switch on (or whose board locks the rules on) lost nothing.
      candidates.push({ kind: "upgrade", key: "upgrade_line" });
    }
  }
  // #3127: View's note follows Board actions' on a later visit, never in the same one (the visit is claimed below).
  if (!dismissed.has("moved_board_actions")) {
    if (input.boardActionsOnScreen) candidates.push({ kind: "moved", key: "moved_board_actions" });
  } else if (!dismissed.has("moved_view") && input.viewMenuOnScreen) {
    candidates.push({ kind: "moved", key: "moved_view" });
  }
  if (input.compactMarksOnScreen && !dismissed.has("tip_compact_marks")) candidates.push({ kind: "marks", key: "tip_compact_marks" });
  if (role === "member" || role === "collaborator") {
    const tip = input.onlyColumnId === null ? null : pickTip(board, dismissed, input);
    if (tip) candidates.push(tip);
  }
  // The visit's message is already chosen: keep showing it while it applies here, and nothing else.
  if (visit.shown) return dismissed.has(visit.shown) ? null : candidates.find((c) => c.key === visit.shown) ?? null;
  return candidates[0] ?? null;
}

export interface UseFirstMeetMessage {
  message: FirstMeetMessage | null;
  /** Dismissing or using a concept retires it on every board (stored on the account; local in the demo). */
  retire: (key: NoticeKey) => void;
  /** The member upgrade line's button: show column rules and open Advanced, on the account (local in the demo).
   *  `alsoRetire` lands in the same user update, so the two writes cannot overwrite each other. */
  showEverything: (alsoRetire?: NoticeKey) => void;
  /** #3492: retired on the account or in this tab. For notices that are not visit messages (the child cards line). */
  isDismissed: (key: NoticeKey) => boolean;
}

export function useFirstMeetMessage(args: {
  board: FirstMeetInput["board"];
  currentUser: User | null;
  role: FirstMeetInput["role"];
  demoMode: boolean;
  showSubColumns: boolean;
  hiddenColumnIds: ReadonlySet<number>;
  collapsedColumnIds: ReadonlySet<number>;
  onUserUpdated?: (user: User) => void;
  upgradeLinesLive?: boolean;
  onlyColumnId?: number | null;
  boardActionsOnScreen?: boolean;
  viewMenuOnScreen?: boolean;
  compactMarksOnScreen?: boolean;
  columnRulesShown?: boolean;
  entryUnmetByColumn?: ReadonlyMap<number, number>;
  dimensionsByColumn?: ReadonlyMap<number, readonly string[]>;
  childCardColumnIds?: ReadonlySet<number>;
}): UseFirstMeetMessage {
  const { board, currentUser, role, demoMode, showSubColumns, hiddenColumnIds, collapsedColumnIds, onUserUpdated, upgradeLinesLive, onlyColumnId, boardActionsOnScreen, viewMenuOnScreen, compactMarksOnScreen, columnRulesShown, entryUnmetByColumn, dimensionsByColumn, childCardColumnIds } = args;
  const tourRunning = useOnboardingTourRunning();
  const userId = currentUser?.id ?? null;
  const [visit, setVisit] = useState<VisitState>(() => (userId === null ? {} : readVisit(userId)));
  const [localDismissed, setLocalDismissed] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => { setVisit(userId === null ? {} : readVisit(userId)); }, [userId]);
  // A visit that had the tour never shows an upgrade line.
  useEffect(() => {
    if (!tourRunning || userId === null || visit.tourSeen) return;
    const next = { ...visit, tourSeen: true };
    writeVisit(userId, next);
    setVisit(next);
  }, [tourRunning, userId, visit]);

  // #3284: a note whose reminder already happened (count at the cap, claimed by an EARLIER visit) is not a
  // candidate, even when the reminder's account write failed. The reminder visit itself keeps it (visit.shown).
  const spentMoved = useMemo(() => {
    if (userId === null || demoMode) return [] as MovedKey[];
    return MOVED_KEYS.filter((k) => visit.shown !== k && readMovedShowings(userId, k) >= MOVED_MAX_SHOWINGS);
  }, [userId, demoMode, visit]);
  const hidden = useMemo(() => (spentMoved.length ? new Set<string>([...localDismissed, ...spentMoved]) : localDismissed), [localDismissed, spentMoved]);
  // Retry the retire quietly: no localDismissed or onUserUpdated change beyond hiding it.
  const retried = useRef<Set<string>>(new Set()); // once per key per mount, whatever the user object's identity
  useEffect(() => {
    for (const k of spentMoved) {
      if (retried.current.has(k) || !currentUser || currentUser.dismissed_notices?.includes(k)) continue;
      retried.current.add(k);
      dismissNotice(k).catch(() => { /* retried next visit */ });
    }
  }, [spentMoved, currentUser]);

  const message = useMemo(() => pickFirstMeetMessage({
    board, user: currentUser, role, tourRunning, visit, localDismissed: hidden, showSubColumns, hiddenColumnIds, collapsedColumnIds, upgradeLinesLive, onlyColumnId,
    boardActionsOnScreen, viewMenuOnScreen, compactMarksOnScreen, columnRulesShown, entryUnmetByColumn, dimensionsByColumn, childCardColumnIds,
  }), [board, currentUser, role, tourRunning, visit, hidden, showSubColumns, hiddenColumnIds, collapsedColumnIds, upgradeLinesLive, onlyColumnId, boardActionsOnScreen, viewMenuOnScreen, compactMarksOnScreen, columnRulesShown, entryUnmetByColumn, dimensionsByColumn, childCardColumnIds]);

  // The first message on screen claims the visit.
  useEffect(() => {
    if (!message || userId === null || visit.shown) return;
    // Idempotent per visit (StrictMode runs effects twice from one closure): count only the claim that writes.
    if (readVisit(userId).shown) return;
    if (message.kind === "moved" && bumpMovedShowings(userId, message.key) >= MOVED_MAX_SHOWINGS && !demoMode) {
      // The reminder visit. Write the account only: no localDismissed, no onUserUpdated, because either would make
      // pickFirstMeetMessage hide the note now. It stays up until Got it / Esc or the visit ends; the next
      // page load reads the retired key from the server. If this write fails, the next visit sees the count at
      // the cap, does not show the note, and retries the write (`spentMoved`), so there is no third showing.
      dismissNotice(message.key).catch(() => { /* the next visit retries (spentMoved) */ });
    }
    // #3317: the marks note shows once per viewer. The claiming visit retires it on the account only (same reason as
    // the reminder above: it stays up for this visit). A failed write leaves it for one more visit, never a loop.
    if (message.kind === "marks" && !demoMode) dismissNotice(message.key).catch(() => { /* shown again next visit */ });
    const next = { ...visit, shown: message.key };
    writeVisit(userId, next);
    setVisit(next);
  }, [message, userId, visit, demoMode]);

  const retire = useCallback((key: NoticeKey) => {
    if (!currentUser || currentUser.dismissed_notices?.includes(key)) return;
    setLocalDismissed((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
    // The public demo is one shared account and the endpoint is outside DEMO_ALLOWED_WRITES: keep it local.
    if (demoMode) return;
    dismissNotice(key)
      .then(() => onUserUpdated?.({ ...currentUser, dismissed_notices: [...(currentUser.dismissed_notices ?? []), key] }))
      .catch(() => { /* stays dismissed in this tab; the account write is retried by the next dismissal */ });
  }, [currentUser, demoMode, onUserUpdated]);

  const showEverything = useCallback((alsoRetire?: NoticeKey) => {
    if (!currentUser) return;
    const dismissed = alsoRetire && !currentUser.dismissed_notices?.includes(alsoRetire)
      ? [...(currentUser.dismissed_notices ?? []), alsoRetire]
      : currentUser.dismissed_notices;
    if (alsoRetire) setLocalDismissed((prev) => (prev.has(alsoRetire) ? prev : new Set([...prev, alsoRetire])));
    const local = { ...currentUser, show_column_rules: true, advanced_filters_open: true, dismissed_notices: dismissed };
    if (demoMode) { onUserUpdated?.(local); return; }
    // One merged user update: updateUser replaces the whole user, so two updates from one snapshot undo each other.
    const retired = alsoRetire ? dismissNotice(alsoRetire).catch(() => { /* stays dismissed in this tab */ }) : Promise.resolve();
    Promise.all([updateQuietDefaultsPrefs({ show_column_rules: true, advanced_filters_open: true }), retired])
      .then(([u]) => onUserUpdated?.({ ...local, show_column_rules: u.show_column_rules ?? true, advanced_filters_open: u.advanced_filters_open ?? true }))
      .catch(() => onUserUpdated?.(local));
  }, [currentUser, demoMode, onUserUpdated]);

  const isDismissed = useCallback(
    (key: NoticeKey) => localDismissed.has(key) || !!currentUser?.dismissed_notices?.includes(key),
    [localDismissed, currentUser],
  );

  return { message, retire, showEverything, isDismissed };
}

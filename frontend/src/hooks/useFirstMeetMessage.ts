import { useCallback, useEffect, useMemo, useState } from "react";
import { dismissNotice, updateQuietDefaultsPrefs } from "../api/auth";
import type { BoardFull, Card, Column, NoticeKey, User } from "../types";
import { useOnboardingTourRunning } from "../utils/onboardingTourRunning";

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
 * - Then a first-meet tip (sub-columns, tracks, entry requirements), in that order.
 * - A visit is this tab's session (sessionStorage). The first message shown claims the visit; it stays until it
 *   is dismissed or used, and after that nothing else shows until the next visit. Tips never queue behind each
 *   other: the next one waits for a new visit, not for the first to close.
 *
 * Eligibility fails closed: a server that sends no `dismissed_notices` (older than 1.3) shows nothing, and the
 * server already lists the upgrade keys (both upgrade lines and both "Moved here" notes) as dismissed for anyone who
 * joined after the upgrade marker (or when the marker is unknown), so a new account never sees them.
 */

export type TipKey = "tip_sub_columns" | "tip_tracks" | "tip_entry_requirements";
type UpgradeKey = "upgrade_line" | "upgrade_line_admin";
export type MovedKey = "moved_board_actions" | "moved_view";

export type FirstMeetMessage =
  | { kind: "upgrade"; key: UpgradeKey }
  | { kind: "moved"; key: MovedKey }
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
function writeVisit(userId: number, next: VisitState): void {
  try { sessionStorage.setItem(VISIT_KEY(userId), JSON.stringify(next)); } catch { /* best effort */ }
}

/** "A", "A and B", "A, B and C". */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A column with its own stale threshold (a column value or Never), as the threshold pill reads it. */
const ownStaleThreshold = (c: Column) => c.staleness_source === "column" || c.staleness_source === "never";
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

/** The upgrade line only concerns boards that have column rules: entry requirements or an own stale threshold. */
export function boardHasColumnRules(board: Pick<BoardFull, "columns">): boolean {
  return board.columns.some((c) => hasEntryRequirements(c) || ownStaleThreshold(c));
}

type TipBoard = Pick<BoardFull, "columns" | "custom_field_definitions" | "custom_field_sets">;

function tipText(key: TipKey, column: Column, board: TipBoard): string {
  if (key === "tip_sub_columns") {
    const steps = (column.sub_columns ?? []).map((s) => s.name);
    return `${column.name} has steps inside it: ${listNames(steps)}. Move a card between them the same way you move it between columns.`;
  }
  if (key === "tip_tracks") {
    const tracks = (column.tracks ?? []).map((t) => t.name);
    return `${column.name} has ${tracks.length === 1 ? "a track" : "tracks"}: ${listNames(tracks)}. Each one shows on the card as open or done.`;
  }
  const names = (column.entry_requirements ?? []).map((r) =>
    board.custom_field_definitions?.find((d) => d.uid === r.field_uid)?.name
      ?? board.custom_field_sets?.find((s) => s.uid === r.field_set_uid)?.name,
  ).filter((n): n is string => !!n);
  return names.length > 0
    ? `A card needs ${listNames(names)} before it moves into ${column.name}.`
    : `${column.name} has entry requirements: a card needs some fields filled in before it moves in.`;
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
  ];
  for (const [key, test] of tests) {
    if (dismissed.has(key)) continue;
    const column = shown.find((c) => test(c));
    if (column) return { kind: "tip", key, columnId: column.id, text: tipText(key, column, board) };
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
  /** #3174: whether this viewer sees column rules (`useColumnRulesSwitch().show`); absent reads as off. */
  columnRulesShown?: boolean;
  /** #3174: cards failing each column's entry requirements (BoardView `entryUnmetByColumn`). */
  entryUnmetByColumn?: ReadonlyMap<number, number>;
}

/** Pure decision, for the hook and for tests. */
export function pickFirstMeetMessage(input: FirstMeetInput): FirstMeetMessage | null {
  const { board, user, role, tourRunning, visit, localDismissed } = input;
  // Fail closed: no user, or a server that does not send dismissed_notices.
  if (!user || !Array.isArray(user.dismissed_notices) || tourRunning) return null;
  const dismissed = new Set<string>([...user.dismissed_notices, ...localDismissed]);
  const candidates: FirstMeetMessage[] = [];
  const live = input.upgradeLinesLive ?? UPGRADE_LINES_LIVE;
  if (live && !visit.tourSeen && boardHasColumnRules(board)) {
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
  columnRulesShown?: boolean;
  entryUnmetByColumn?: ReadonlyMap<number, number>;
}): UseFirstMeetMessage {
  const { board, currentUser, role, demoMode, showSubColumns, hiddenColumnIds, collapsedColumnIds, onUserUpdated, upgradeLinesLive, onlyColumnId, boardActionsOnScreen, viewMenuOnScreen, columnRulesShown, entryUnmetByColumn } = args;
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

  const message = useMemo(() => pickFirstMeetMessage({
    board, user: currentUser, role, tourRunning, visit, localDismissed, showSubColumns, hiddenColumnIds, collapsedColumnIds, upgradeLinesLive, onlyColumnId,
    boardActionsOnScreen, viewMenuOnScreen, columnRulesShown, entryUnmetByColumn,
  }), [board, currentUser, role, tourRunning, visit, localDismissed, showSubColumns, hiddenColumnIds, collapsedColumnIds, upgradeLinesLive, onlyColumnId, boardActionsOnScreen, viewMenuOnScreen, columnRulesShown, entryUnmetByColumn]);

  // The first message on screen claims the visit.
  useEffect(() => {
    if (!message || userId === null || visit.shown) return;
    const next = { ...visit, shown: message.key };
    writeVisit(userId, next);
    setVisit(next);
  }, [message, userId, visit]);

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

  return { message, retire, showEverything };
}

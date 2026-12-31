import { overrideEligibility } from "../../utils/forceOverride";
import { isOwnMoveBack } from "../../utils/ownMoves";
import { activeWipLimit } from "../../utils/wipLimit";
import { cardClass, classFieldOf, classLimitRows, type ClassLimitRow } from "../../utils/classLimits";
import { useCallback, useEffect, useState } from "react";
import { getCardChildren } from "../../api/cards";
import { getBoardFull } from "../../api/boards";
import type { BoardFull, BoardOrSiteRole, CardChildRow, CardChildrenColumn, CardChildrenRead } from "../../types";
import { PARENT_PICKER_ESCAPE_PRIORITY } from "./ParentCardPicker";

/**
 * Children tab (#2209): shared constants and the children read, kept out of the component files so they
 * stay fast-refresh clean.
 */

/**
 * Link existing shares the "Link a parent" picker's slot: that picker opens only on a child-tier board and
 * this one only on a parent-tier board, so they are never open together (frontend/CLAUDE.md § Escape priority).
 */
export const CHILD_PICKER_ESCAPE_PRIORITY = PARENT_PICKER_ESCAPE_PRIORITY;

/**
 * Escape slot of the scoped board (frontend/CLAUDE.md § Escape priority inside the card detail panel). 30.4, not
 * 30.5: the field set Maximize layer (#2570) holds 30.5, and the two must not share a slot even though they sit on
 * different tabs (#2370 design ruling).
 */
export const CHILDREN_BOARD_ESCAPE_PRIORITY = 30.4;
/** The in-sheet Move popover shares the card panel's move-popover slot; the two are never open together. */
export const CHILD_MOVE_ESCAPE_PRIORITY = 36;
/**
 * At or above this width of the tab's own container the scoped board shows its columns side by side: "four
 * columns only at 880px or wider" (canvas 2a/2d and Notes; #2370 design ruling). It is compared with the measured
 * container, so the full-width sheet gets four columns and the 540px anchored sheet, or anything narrower, gets
 * the column buttons.
 */
export const WIDE_MIN_PX = 880;

export const WRITE_ROLES = new Set(["member", "admin", "site_admin"]);

/**
 * #2754 (owner decision 2026-11-29): the links from a parent card to its child boards' Analytics,
 * filtered to this parent. Pass only child boards the viewer can open (the children read already
 * leaves the others out): none gives no link, one links straight to its Analytics, several are
 * listed by board name. Analytics is readable by every board role, so an openable board is enough.
 */
export function childAnalyticsLinks(boards: readonly { id: number; name: string }[], parentId: number): { boardId: number; boardName: string; href: string }[] {
  return boards.map((b) => ({ boardId: b.id, boardName: b.name, href: `/boards/${b.id}?view=analytics&a_parent=${parentId}` }));
}

export interface ChildrenState {
  data: CardChildrenRead | null;
  error: boolean;
  loading: boolean;
  reload: () => void;
}

/**
 * The parent's children for the viewer, every page (a parent holds at most 100, two pages of 50), with
 * archived children dropped (#2209 States: an archived child leaves the tab). Fetched when the card opens on
 * a parent-tier board, so the tab can show its count without being opened. `refreshSignal` re-reads it.
 */
export function useCardChildren(boardId: number, cardId: number, enabled: boolean, refreshSignal = 0): ChildrenState {
  const [data, setData] = useState<CardChildrenRead | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    // Aborted on every re-run, so overlapping refreshes never pile up (perf-check).
    const controller = new AbortController();
    const { signal } = controller;
    // Stale-while-revalidate: only a first read shows the skeleton.
    setLoading((was) => was || data === null);
    (async () => {
      const first = await getCardChildren(boardId, cardId, 0, signal);
      const rows = [...first.results];
      while (first.visible && rows.length < first.count && rows.length > 0 && !signal.aborted) {
        const page = await getCardChildren(boardId, cardId, rows.length, signal);
        if (page.results.length === 0) break;
        rows.push(...page.results);
      }
      return { ...first, results: rows.filter((r) => !r.archived) };
    })()
      .then((d) => { if (!signal.aborted) { setData(d); setError(false); setLoading(false); } })
      .catch(() => { if (!signal.aborted) { setError(true); setLoading(false); } });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `data` only decides whether to show the skeleton; re-reading on it would loop
  }, [boardId, cardId, enabled, n, refreshSignal]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { data, error, loading, reload };
}

/**
 * The tab's count: visible, unarchived children; a hidden board's count as the server gives it.
 * Zero is left out like an unknown count: a hidden board whose children are all archived reports
 * 0, and a "Children, 0" chip would tell the viewer a child board was once linked.
 */
export function childrenCount(d: CardChildrenRead | null): number | undefined {
  if (!d) return undefined;
  const n = d.visible ? d.results.length : d.count;
  return n > 0 ? n : undefined;
}


/**
 * What to announce, politely and once, when the children re-read after a change made elsewhere (#2209 row 13,
 * spec "Announcements"): one move reads "<title> moved to <column>. N of M done."; any other change, or several,
 * reads "Children updated. N of M done.". Empty when nothing changed, on the first read, or when either read is
 * not visible: a board the viewer cannot open never yields a title, column or state, only what the tab already
 * shows (the `card.children_changed` frame itself carries ids only and is never read for content).
 */
export function describeChildrenChange(prev: CardChildrenRead | null, next: CardChildrenRead | null): string {
  if (!prev?.visible || !next?.visible) return "";
  const columns = next.board?.columns ?? [];
  const before = new Map(prev.results.map((r) => [r.id, r]));
  const nextIds = new Set(next.results.map((r) => r.id));
  const moved = next.results.filter((r) => before.has(r.id) && before.get(r.id)!.column_id !== r.column_id);
  const other =
    next.results.some((r) => !before.has(r.id) || before.get(r.id)!.blocked !== r.blocked || before.get(r.id)!.title !== r.title)
    || prev.results.some((r) => !nextIds.has(r.id));
  if (moved.length === 0 && !other) return "";
  const doneIds = new Set(columns.filter((c) => c.is_done).map((c) => c.id));
  const done = next.results.filter((r) => doneIds.has(r.column_id)).length;
  const tally = `${done} of ${next.results.length} done.`;
  if (moved.length === 1 && !other) {
    const m = moved[0];
    return `${m.title} moved to ${columns.find((c) => c.id === m.column_id)?.name ?? m.column_name}. ${tally}`;
  }
  return `Children updated. ${tally}`;
}

/** The parts of a board a class limit forecast reads. */
export type ClassBoardData = Pick<BoardFull, "id" | "columns" | "cards" | "class_of_service_field" | "custom_field_definitions">;

/**
 * The child board, read for its class of service limits (#3556): the children reads carry only each column's card
 * count. Read when a Move picker opens or a drag starts, never on load. `board` is null until it answers, and after a
 * failed read: the forecast then names no class limit (nothing is guessed) and the server still refuses the move.
 * `status` says which of the two it is; "none" is no board asked for, or one the page already holds.
 * `loaded` is a board the page already holds: when it is the child board it is used as is, and nothing is read.
 */
export function useChildClassRead(boardId: number | null | undefined, loaded?: Partial<ClassBoardData> | null): {
  board: ClassBoardData | null;
  status: "none" | "loading" | "failed" | "read";
} {
  const [read, setRead] = useState<{ id: number; board: BoardFull | null } | null>(null);
  const held = boardId != null && loaded?.id === boardId && loaded.columns && loaded.cards ? (loaded as ClassBoardData) : null;
  const wanted = held ? null : boardId;
  useEffect(() => {
    if (wanted == null) return;
    let live = true;
    Promise.resolve()
      .then(() => getBoardFull(wanted))
      .then((board) => { if (live) setRead({ id: wanted, board }); })
      .catch(() => { if (live) setRead({ id: wanted, board: null }); });
    return () => { live = false; setRead(null); };
  }, [wanted]);
  if (held) return { board: held, status: "none" };
  if (wanted == null) return { board: null, status: "none" };
  if (!read || read.id !== wanted) return { board: null, status: "loading" };
  return read.board?.id === wanted ? { board: read.board, status: "read" } : { board: null, status: "failed" };
}

/** `useChildClassRead`'s board alone. */
export function useChildClassBoard(boardId: number | null | undefined, loaded?: Partial<ClassBoardData> | null): ClassBoardData | null {
  return useChildClassRead(boardId, loaded).board;
}

/**
 * The limit of the child's class of service in `columnId` when a move there would exceed it, else null. The count
 * is `classLimitRows`' over the column's cards without the child, as the server counts. An unread board, a board
 * with no class field, a child not on the read or one with no class is null.
 */
export function childClassLimit(classBoard: ClassBoardData | null | undefined, columnId: number, childId: number): ClassLimitRow | null {
  const field = classFieldOf(classBoard);
  const column = classBoard?.columns.find((c) => c.id === columnId);
  const child = classBoard?.cards.find((c) => c.id === childId);
  if (!classBoard || !field || !column || !child) return null;
  const name = cardClass(child, field.id);
  const row = classLimitRows(column, field, classBoard.cards.filter((c) => c.id !== childId)).find((r) => r.name === name);
  return row && row.state !== "under" ? row : null;
}

export interface MoveTargetState {
  /** The row cannot be chosen; `reason` says why. */
  disabled: boolean;
  /** Visible words next to the row, or "" when the column has room. */
  reason: string;
  /** The move must send `?force=true` (moving past an enforced limit). */
  force: boolean;
  /** The assignee override (#1923): the server also requires `override_reason`. */
  needsReason?: boolean;
}

/**
 * What the in-sheet Move picker does with a column (#2209: the picker honors the child board's WIP mode).
 * It mirrors the move endpoint's column WIP limit and, when `classLimit` is given (`childClassLimit`, #3556), the
 * column's limit for the child's class, for this viewer. Not every refusal is forecast. Both limits follow the same
 * modes; when both are full the column's is named, as the server reports it. For each:
 * advisory limits (neither flag) never block; enforced limits block every role but a board admin (and, with
 * the board's switch on, the card's assignee, who gives a reason; #1923), who move with `?force=true`;
 * a hard limit blocks every role. None of it holds for taking back your own last move of the card (#3651). A `wip_limit` of 0 is no limit (#3245), as the server enforces it and the board's header shows it.
 * The server still re-checks; its refusal is shown as the picker's error line.
 */
export function moveTargetState(
  col: CardChildrenColumn,
  board: { role: string; enforce_wip_limits?: boolean; enforce_wip_hard?: boolean; allow_assignee_override?: boolean },
  mover?: { userId: number | null | undefined; child: Pick<CardChildRow, "assignee" | "assigned_by"> & Partial<Pick<CardChildRow, "id" | "column_id" | "swimlane_id">> },
  classLimit?: ClassLimitRow | null,
): MoveTargetState {
  const limit = activeWipLimit(col.wip_limit);
  const full = limit !== null && col.card_count >= limit
    ? `At its limit of ${limit}`
    : classLimit ? `${classLimit.name} at its limit of ${classLimit.limit}` : null;
  if (full === null) return { disabled: false, reason: "", force: false };
  // #3651: back where this person just moved it from, in the same lane, is let in past any limit without an override.
  const c = mover?.child;
  if (c?.id !== undefined && c.column_id !== undefined && c.swimlane_id !== undefined
    && isOwnMoveBack({ id: c.id, column: c.column_id, swimlane: c.swimlane_id }, col.id, c.swimlane_id)) return { disabled: false, reason: "", force: false };
  if (board.enforce_wip_hard) return { disabled: true, reason: full, force: false };
  if (board.enforce_wip_limits) {
    // Fails closed: no mover is no assignee override.
    const { kind } = overrideEligibility({
      role: board.role as BoardOrSiteRole,
      userId: mover?.userId,
      allowAssigneeOverride: board.allow_assignee_override,
      card: mover ? { assignee: mover.child.assignee, assigned_by: mover.child.assigned_by ?? null } : null,
    });
    if (kind === "admin") return { disabled: false, reason: `${full} · admin override`, force: true };
    if (kind === "assignee") return { disabled: false, reason: `${full} · assignee override`, force: true, needsReason: true };
    return { disabled: true, reason: full, force: false };
  }
  return { disabled: false, reason: `${full} · not enforced`, force: false };
}

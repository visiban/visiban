import { encodeScrollParam } from "../../utils/parentReturnScroll";
import { focusSurvivor } from "../../utils/focusSurvivor";
import { useChildrenLaneCounts } from "../../hooks/useChildrenLaneCounts";
import { allChildrenLinkText } from "../../utils/childrenMode";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import HelpLink from "../Common/HelpLink";
import { Link, useInRouterContext } from "react-router-dom";
import axios from "axios";
import { getChildBoardOptions, linkCardParent, moveCard, unlinkCardChild } from "../../api/cards";
import { useToast } from "../../contexts/useToast";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import type { BoardFull, CardChildRow, CardChildrenColumn, CardChildrenRollup, ChildRequirementField } from "../../types";
import { childColumnRulesLine } from "../../utils/columnRulesLine";
import type { ClassLimitRow } from "../../utils/classLimits";
import ChildBoardPreview from "./ChildBoardPreview";
import { previewAnnouncement, useChildBoardPreviews } from "./childBoardPreviewState";
import { formatBlockedDuration } from "../../utils/blockedState";
import { colorChipStyle } from "../../utils/colorContrast";
import { formatDueDate, todayInTimezone } from "../../utils/date";
import { shortAge, waitingSuffix } from "./childrenRollup";
import { isWaiting, waitingShort } from "../../utils/cardWaiting";
import { buildPlannedStatusLine } from "../../utils/cardStatusLine";
import PlannedMoveWarning, { plannedMoveWarningText } from "./PlannedMoveWarning";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";
import { PRIORITY_COLORS } from "../../constants/colors";
import { isImeComposing } from "../../utils/imeComposition";
import Avatar from "../Common/Avatar";
import OverrideReasonForm from "../Board/OverrideReasonForm";
import { limitBlockedMessage } from "../Board/moveBlockedMessages";
import AddChildDialog from "./AddChildDialog";
import ChildCardPicker from "./ChildCardPicker";
import { linkableCapLine, linkableChildBoards } from "./childBoardOptionsCap";
import { activeWipLimit } from "../../utils/wipLimit";
import { CHILDREN_BOARD_ESCAPE_PRIORITY, CHILD_MOVE_ESCAPE_PRIORITY, WIDE_MIN_PX, WRITE_ROLES, childAnalyticsLinks, describeChildrenChange, childClassLimit, moveTargetState, useChildClassRead, type ChildrenState, type ClassBoardData } from "./cardChildren";
import { singleKeyShortcutBlocked } from "../../utils/singleKeyShortcuts";
import SingleKeyHint from "../Common/SingleKeyHint";
import { useMountedRef } from "../../hooks/useMountedRef";
import { removalRefusalReason, type ReportActionFailure } from "../../utils/fieldSaveFailure";

/** Per-browser dismissal of the one-time "clicking a child shows its board here" note (#2737). */
const CLICK_NOTE_KEY = "visiban:children-click-note-dismissed";

type Segment = "done" | "doing" | "blocked" | "todo" | "planned";

function segmentOf(child: CardChildRow, columns: CardChildrenColumn[]): Segment {
  const col = columns.find((c) => c.id === child.column_id);
  if (col?.is_done) return "done";
  if (child.blocked) return "blocked";
  // #2551: the footer's rule (is_planned_state): blocked and done beat planned, planned beats to do.
  if (child.planned === true) return "planned";
  return columns[0]?.id === child.column_id ? "todo" : "doing";
}

/** A `wip_limit` of 0 is no limit (#3245), the one rule in `activeWipLimit`, as the server enforces it. */
function hasLimit(col: CardChildrenColumn): col is CardChildrenColumn & { wip_limit: number } {
  return activeWipLimit(col.wip_limit) !== null;
}

interface Props {
  board: Pick<BoardFull, "id" | "name" | "cards_can_have_children" | "current_user_role"> & Partial<Pick<BoardFull, "members" | "columns" | "cards" | "class_of_service_field" | "custom_field_definitions">>;
  cardId: number;
  cardTitle: string;
  /**
   * Whether this card may get more children (#2446): true on a parent-tier board, and for a leftover
   * parent on a board whose switch was turned off. Absent: the board flag decides.
   */
  canHaveChildren?: boolean;
  /** The parent's column, for the Add child dialog's header line. */
  cardColumnName?: string;
  /** The parent board's columns after the parent's (#2371), for Add child's "Needed". */
  laterColumns?: { id: number; name: string }[];
  /** The viewer, for the assignee override (#1923). Absent means no override. */
  currentUserId?: number | null;
  state: ChildrenState;
  /** Escape from the board returns focus to the tab list. */
  onExitToTabs: () => void;
  /**
   * Bumps on every `card.children_changed` or `card.children_bulk_changed` (#2500) ping. The ping carries no actor, so this tab cannot tell its own echo
   * from someone else's; it therefore treats every re-read that lands while one of its own writes is pending as
   * that write's (rule C's accepted trade-off). Accepted for compatibility with the caller's prop contract and
   * currently unused.
   */
  remoteSignal?: number;
  /** The newest move among the children (`children_rollup.last_moved_at`, #2210): "Work moved 1d ago". */
  lastMovedAt?: string | null;
  /**
   * This card's `children_rollup` (#2210): the child board group header's "This card" line (#2736), read with
   * no request of its own and kept live by `card.children_changed`. Absent: the header counts the tab's own read.
   */
  rollup?: CardChildrenRollup | null;
  /** A child to focus once the read lands: the child's "Back to <parent>" link returns here (#2209). */
  focusChildId?: number | null;
  userTimezone?: string;
  userDateFormat?: string;
  /**
   * The parent card is archived (#2447): the server refuses a new child or link under it, so Add child and Link
   * existing stay focusable but `aria-disabled`, with the reason beside them.
   */
  cardArchived?: boolean;
  /**
   * The parent's own lane on this board (#2370 way in 2): Tab stop 8, "All children in {lane} (N in progress)",
   * opens Children mode at that lane. Absent: no link.
   */
  lane?: { id: number; name: string } | null;
  /** An unlink refused after this tab unmounted (#3528). */
  onLateFailure?: ReportActionFailure;
}

const ARCHIVED_PARENT_REASON = "This card is archived. Restore it before adding or linking children.";

/**
 * The Children tab (#2209): a lens over the parent's one child board, scoped to this card (owner design note
 * 2026-11-16). Children stay real cards on their own board; every column, count, color and limit here is the
 * child board's own, and a move goes through the child board's move endpoint and role, so its WIP limits,
 * `CardMovement` history and broadcasts apply unchanged. The parent board's role never authorizes a write on
 * the child board: Move needs member on the child board, Add child and Link existing member on both.
 */
export default function CardChildrenTab({ canHaveChildren, board, cardId, cardTitle, cardColumnName, state, onExitToTabs, lastMovedAt = null, rollup = null, focusChildId = null, userTimezone = "", userDateFormat = "MM/DD/YYYY", cardArchived = false, laterColumns, currentUserId = null, lane = null, onLateFailure }: Props) {
  const mountedRef = useMountedRef();
  const { notify, dismiss } = useToast();
  // Minute ticker (#2210 footer uses the same one) so "Work moved Xd ago" never goes stale
  // while the tab stays open.
  const clock = useSharedMinuteClock();
  const inRouter = useInRouterContext();
  const archivedReasonId = useId();
  // The lane's in-progress count is the server's lane rollup (children-view), read only where Children mode exists.
  const laneCounts = useChildrenLaneCounts(board.id, !!lane && board.cards_can_have_children === true, lane?.id ?? null);
  const { data, error, loading, reload } = state;
  const rootRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const linkRef = useRef<HTMLButtonElement>(null);
  const [wide, setWide] = useState(true);
  const [adding, setAdding] = useState(false);
  const [linkBoards, setLinkBoards] = useState<{ id: number; name: string }[] | null>(null);
  // #2724: set only when the chooser lists `linkableChildBoards`, never for the fixed or default board.
  const [linkCapLine, setLinkCapLine] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [announcement, setAnnouncementState] = useState({ text: "", n: 0 });
  // Every call re-announces, even identical text: the counter alternates a trailing no-break space so the live
  // region's content changes (frontend/CLAUDE.md § Children tab (#2209), rule C). A timer below clears stale text.
  const setAnnouncement = (text: string) => setAnnouncementState((a) => ({ text, n: a.n + 1 }));
  const [activeId, setActiveId] = useState<number | null>(null);
  const [shownColumnId, setShownColumnId] = useState<number | null>(null);
  const [moving, setMoving] = useState<CardChildRow | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The child a Back link returns to, focused once the first read lands.
  const pendingFocus = useRef<number | null>(focusChildId);
  // The child a Move or Undo wrote, with the read on screen when the write answered: its card takes focus in each
  // commit that removes the focused control, until a newer read has placed the row (#2611).
  const writeFocus = useRef<{ id: number; since: typeof data } | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  // Set when Add child succeeds: `{actions}` sits at a different place in the empty, loading and populated
  // branches, so the Add child button remounts when the first child lands and focus drops to <body> (#2627).
  const addFocus = useRef<{ since: typeof data } | null>(null);
  // An Unlink in flight: the child whose row (and focused button) will go, and where focus goes then.
  const unlinkFocus = useRef<{ gone: number; to: number | "add" } | null>(null);
  // A re-read after this tab's own write is announced by that write; any other re-read (a
  // `card.children_changed` ping, #2209 row 13) announces what changed, once.
  const prevData = useRef(data);
  // Set at the START of a write, before its await: the actor's own socket receives the parent-board ping too,
  // and that echo (or a genuine ping) landing before the write's re-read must not replace the write's message.
  // Any re-read that lands while the flag is set is swallowed (the data still refreshes). The accepted
  // trade-off: a truly simultaneous remote change is not announced separately.
  const localWrite = useRef(false);
  const beginWrite = () => { localWrite.current = true; };
  const reloadAfterWrite = () => { localWrite.current = true; reload(); };
  // "Try again" goes with the error (at once, or when the re-read answers): the tab takes focus first (#2575).
  const retryRead = () => { focusSurvivor(rootRef.current); reload(); };
  const tgt = wide ? "" : "min-h-11";
  // #2736: the "Preview board" wells, keyed by child board, lifted here so a row click (#2737) or Expand all
  // (#2738) can open them too.
  const previews = useChildBoardPreviews(() => reload());
  const previewId = useId();
  const previewToggleRef = useRef<HTMLButtonElement>(null);
  // #2737: the child row the person clicked; its board's well pins a "You clicked" line for it and the row stays
  // ringed while the well is open. `tick` re-runs the focus/scroll effect when the same row is clicked again.
  const [clicked, setClicked] = useState<{ id: number; tick: number } | null>(null);
  const [noteDismissed, setNoteDismissed] = useState(() => {
    try { return window.localStorage.getItem(CLICK_NOTE_KEY) === "1"; } catch { return false; }
  });
  const dismissNote = () => {
    setNoteDismissed(true);
    try { window.localStorage.setItem(CLICK_NOTE_KEY, "1"); } catch { /* private mode: the note returns next visit */ }
  };

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= WIDE_MIN_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEscapeStack(() => {
    if (!gridRef.current?.contains(document.activeElement)) return false;
    onExitToTabs();
    return true;
  }, CHILDREN_BOARD_ESCAPE_PRIORITY);

  const parentRole = board.current_user_role ?? "";
  const childBoard = data?.board;
  const columns = childBoard?.columns ?? [];
  const children = data?.visible ? data.results : [];
  const canLinkHere = (canHaveChildren ?? !!board.cards_can_have_children) && WRITE_ROLES.has(parentRole);
  // With children, the child board's role is known; with none, the chooser decides (#2208).
  const canAddOrLink = canLinkHere && data?.visible !== false && (!childBoard || WRITE_ROLES.has(childBoard.role));
  const canMove = !!childBoard && WRITE_ROLES.has(childBoard.role);
  const boardName = childBoard?.name ?? "";
  // `from_parent` makes the child's sheet header read "‹ <this card>" and return here (#2209 Back link).
  const childUrl = (id: number) => `/boards/${childBoard?.id}?card=${id}&from_parent=${cardId}`;

  const previewOpen = !!childBoard && previews.isExpanded(childBoard.id);
  const clickedChild = previewOpen && clicked ? children.find((c) => c.id === clicked.id) ?? null : null;
  // The pinned line always exists for the clicked card, even when it is in none of the well's lists (#2737).
  const pinnedLine = clickedChild
    ? `You clicked ${clickedChild.title} · ${columns.find((c) => c.id === clickedChild.column_id)?.name ?? ""}${
      clickedChild.blocked
        ? ` · blocked${clickedChild.blocked_at && !Number.isNaN(Date.parse(clickedChild.blocked_at)) ? ` ${formatBlockedDuration(clock - Date.parse(clickedChild.blocked_at), 1)}` : ""}`
        : ""}`
    : null;
  // Open board from a row-opened well lands on the clicked card with `from_parent`, so "‹ parent" returns here (R-G).
  // Read at click time (a docked sheet leaves the board scrollable), and only when a card rides along: the
  // child's "‹ parent" link hands it back as `restore_scroll` (#2740).
  const openBoardHref = () => {
    if (!childBoard) return "";
    if (!clickedChild) return `/boards/${childBoard.id}`;
    const el = document.querySelector<HTMLElement>("[data-board-scroll]");
    const scroll = el && (el.scrollLeft > 0 || el.scrollTop > 0) ? `&from_scroll=${encodeScrollParam({ left: el.scrollLeft, top: el.scrollTop })}` : "";
    return `${childUrl(clickedChild.id)}${scroll}`;
  };

  // The pin and ring belong to one open well: closing it by any path (Hide preview, Collapse all, E, Esc) must clear
  // them, or re-expanding later shows the old line, steals focus into the well and opens Open board on a stale card.
  const wasPreviewOpen = useRef(false);
  useEffect(() => {
    if (wasPreviewOpen.current && !previewOpen) setClicked(null);
    wasPreviewOpen.current = previewOpen;
  }, [previewOpen]);

  // A row click moves focus into the well (so Esc and O reach it) and brings it into view.
  useEffect(() => {
    if (!clicked) return;
    const well = document.getElementById(`${previewId}-well`);
    if (!well) return;
    well.focus({ preventScroll: true });
    well.scrollIntoView?.({ block: "nearest" });
  }, [clicked, previewId, previewOpen]);

  const childBoardId = childBoard?.id;
  const toggleAllPreviews = () => {
    if (childBoardId === undefined) return;
    // The tab holds one child board today; each board not yet loaded is fetched by `open`, a held read is reused.
    if (previews.isExpanded(childBoardId)) previews.close(childBoardId);
    else previews.open(childBoardId, previewToggleRef.current);
  };
  // E (scoped to this tab, #2738) toggles every preview. The board's own guard skips this scope, so the board's
  // collapse state never moves. Typing and open dialogs keep their keys.
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || isImeComposing(e)) return;
    if ((e.key !== "e" && e.key !== "E") || e.ctrlKey || e.metaKey || e.altKey || singleKeyShortcutBlocked(e)) return;
    const t = e.target as HTMLElement;
    // The card sheet is itself the surrounding dialog: only a dialog opened inside the tab (Add child, Move) keeps E.
    const dialog = t.closest('[role="dialog"], [aria-modal="true"]');
    if (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || (dialog && rootRef.current?.contains(dialog))) return;
    if (childBoardId === undefined) return;
    e.preventDefault();
    toggleAllPreviews();
  };

  const historyUrl = `/boards/${childBoard?.id}?view=history&parent=${cardId}`;
  const byColumn = (colId: number) =>
    children.filter((c) => c.column_id === colId).sort((a, b) => a.position - b.position || a.id - b.id);
  const nonEmpty = columns.filter((c) => byColumn(c.id).length > 0);
  const shownColumn = columns.find((c) => c.id === shownColumnId) ?? nonEmpty[0] ?? columns[0];
  const shownColumns = wide ? columns : shownColumn ? [shownColumn] : [];

  const counts = { done: 0, doing: 0, blocked: 0, todo: 0, planned: 0 } as Record<Segment, number>;
  for (const c of children) counts[segmentOf(c, columns)] += 1;
  const total = children.length;
  const doneLine = (n: number) => `${n} of ${total} done`;

  const openLinkExisting = async () => {
    if (cardArchived) return; // aria-disabled does not stop a click (frontend/CLAUDE.md #863)
    setLinkError(null);
    try {
      const o = await getChildBoardOptions(board.id, cardId);
      // Archived since this panel read the card: the server's answer wins.
      if (o.disabled_reason === "parent_archived") {
        setLinkError(ARCHIVED_PARENT_REASON);
        return;
      }
      const fixed = o.fixed_board && !o.fixed_board.hidden ? [{ id: o.fixed_board.id, name: o.fixed_board.name }] : null;
      // #2721: the link write's rule, not Add child's creation rule (a closed first column still links).
      const listed = !fixed && !o.default;
      const boards = fixed ?? (o.default ? [o.default] : linkableChildBoards(o));
      if (boards.length === 0) setLinkError("There is no board you can link children from.");
      else {
        setLinkCapLine(listed ? linkableCapLine(o) : null);
        setLinkBoards(boards);
      }
    } catch {
      setLinkError("Couldn't load the boards for child cards. Try again.");
    }
  };

  const unlink = async (child: CardChildRow) => {
    setActionError(null);
    beginWrite();
    // Set before the await: a re-read from this tab's own socket ping can drop the row before the request answers.
    const list = byColumn(child.column_id).filter((c) => c.id !== child.id);
    unlinkFocus.current = { gone: child.id, to: list[0]?.id ?? children.find((c) => c.id !== child.id)?.id ?? "add" };
    try {
      await unlinkCardChild(board.id, cardId, child.id);
      onLateFailure?.succeeded?.(`“${child.title}” not unlinked`);
      setAnnouncement(`Unlinked ${child.title}.`);
      offerUndoUnlink(child);
      reloadAfterWrite();
    } catch (err) {
      // #3528: the tab, and with it this line, may be gone by now.
      if (!mountedRef.current) onLateFailure?.(`“${child.title}” not unlinked`, err, removalRefusalReason(err));
      unlinkFocus.current = null;
      localWrite.current = false;
      setActionError(`Couldn't unlink ${child.title}. Try again.`);
    }
  };

  // Owner decision (2026-11-22): Unlink acts at once, with Undo on a toast instead of a confirm. Undo
  // re-creates the link from the child's end, the same write Link existing makes; the server allows it even
  // when this parent was archived meanwhile. The tab already announced the unlink, so the toast does not.
  const offerUndoUnlink = (child: CardChildRow) => {
    const key = `unlink-child:${child.id}`;
    const childBoardId = child.board_id;
    const childRole = childBoard?.role ?? "";
    notify({
      key,
      variant: "success",
      title: `Unlinked ${child.title}`,
      announce: false,
      testId: "unlink-child-toast",
      // Undo re-creates the link, which needs member or higher on the child's board; a viewer there can
      // unlink (server rule) but would only ever see "Couldn't link again", so offer no Undo.
      action: !WRITE_ROLES.has(childRole) ? undefined : {
        label: "Undo",
        pendingLabel: "Undoing…",
        undo: true,
        onAction: async () => {
          beginWrite();
          try {
            await linkCardParent(childBoardId, child.id, cardId);
            parkToastFocus();
            dismiss(key);
            setAnnouncement(`Linked ${child.title} again.`);
            writeFocus.current = { id: child.id, since: dataRef.current };
            reloadAfterWrite();
          } catch {
            localWrite.current = false;
            parkToastFocus();
            notify({ key, variant: "danger", title: `Couldn't link ${child.title} again`, message: "Link it again with Link existing." });
          }
        },
      },
    });
  };

  // The Undo button goes with its toast (dismissed, or replaced by the failure) before the child row is back, so
  // focus on it moves to the tab itself first. A closed sheet has no ref: the toast region restores focus then.
  const parkToastFocus = () => {
    const active = document.activeElement;
    if (!active || active === document.body || active.closest('[data-testid="unlink-child-toast"]')) focusSurvivor(rootRef.current);
  };

  const move = async (child: CardChildRow, col: CardChildrenColumn, reason?: string, classLimit?: ClassLimitRow | null) => {
    if (!childBoard) return;
    setMoveError(null);
    beginWrite();
    try {
      const target = moveTargetState(col, childBoard, { userId: currentUserId, child }, classLimit);
      // No `swimlane_id`: the server keeps the child's current lane; the one read here can be stale (#2370 audit).
      // 9999 lands it last: `card_count` is a count, not a slot, so a gap left by an archived card puts it higher (#3360).
      await moveCard(childBoard.id, child.id, { column_id: col.id, position: 9999, ...(reason ? { override_reason: reason } : {}) }, target.force);
      const doneAfter = counts.done
        + (col.is_done ? 1 : 0)
        - (columns.find((c) => c.id === child.column_id)?.is_done ? 1 : 0);
      setAnnouncement(`${child.title} moved to ${col.name}. ${doneLine(doneAfter)}.`);
      writeFocus.current = { id: child.id, since: dataRef.current };
      setMoving(null);
      setActiveId(child.id);
      reloadAfterWrite();
    } catch (err) {
      localWrite.current = false;
      const detail = axios.isAxiosError(err) ? (err.response?.data as { detail?: unknown } | undefined)?.detail : undefined;
      // A limit refusal carries a code and no `detail`, so it is worded from the body.
      setMoveError(limitBlockedMessage(err, undefined, true, childBoard.role === "admin" || childBoard.role === "site_admin") ?? (typeof detail === "string" ? detail : `Couldn't move ${child.title}. Try again.`));
    }
  };

  // Roving focus (#2206 rule 9): the board is one Tab stop; arrows move inside it.
  const focusCard = (id: number) => {
    setActiveId(id);
    queueMicrotask(() => gridRef.current?.querySelector<HTMLElement>(`[data-child-id="${id}"]`)?.focus());
  };
  const onCardKeyDown = (e: React.KeyboardEvent, child: CardChildRow) => {
    if (isImeComposing(e)) return;
    const visibleCols = shownColumns.filter((c) => byColumn(c.id).length > 0);
    const ci = visibleCols.findIndex((c) => c.id === child.column_id);
    const list = byColumn(child.column_id);
    const ri = list.findIndex((c) => c.id === child.id);
    let target: CardChildRow | undefined;
    if (e.key === "ArrowDown") target = list[ri + 1];
    else if (e.key === "ArrowUp") target = list[ri - 1];
    else if (e.key === "Home") target = list[0];
    else if (e.key === "End") target = list[list.length - 1];
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const next = visibleCols[ci + (e.key === "ArrowRight" ? 1 : -1)];
      if (next) {
        const nl = byColumn(next.id);
        target = nl[Math.min(ri, nl.length - 1)];
      }
    } else return;
    e.preventDefault();
    if (target) focusCard(target.id);
  };
  // A card's Move and Unlink live inside its one roving stop (#2370 roving fix): Tab never stops on them.
  // Right from the card link walks into its buttons, then on to the next column; Left walks back. Up, Down,
  // Home and End act from any of them as from the card link.
  const cardStops = (id: number) => [
    gridRef.current?.querySelector<HTMLElement>(`[data-child-id="${id}"]`),
    ...Array.from(gridRef.current?.querySelectorAll<HTMLElement>(`[data-child-action="${id}"]`) ?? []),
  ].filter((el): el is HTMLElement => !!el);
  const onCardStopKeyDown = (e: React.KeyboardEvent<HTMLElement>, child: CardChildRow) => {
    if (isImeComposing(e)) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const stops = cardStops(child.id);
      const next = stops[stops.indexOf(e.currentTarget) + (e.key === "ArrowRight" ? 1 : -1)];
      if (next) { e.preventDefault(); next.focus(); return; }
    }
    onCardKeyDown(e, child);
  };
  const rovingId = children.some((c) => c.id === activeId && shownColumns.some((s) => s.id === c.column_id))
    ? activeId
    : shownColumns.flatMap((c) => byColumn(c.id))[0]?.id ?? null;

  useEffect(() => {
    const prev = prevData.current;
    prevData.current = data;
    if (localWrite.current) {
      localWrite.current = false;
      return;
    }
    // Access to the child board lost: drop any title the live region still holds.
    if (data && !data.visible) { setAnnouncement(""); return; }
    const msg = describeChildrenChange(prev, data);
    if (msg) setAnnouncement(msg);
  }, [data]);
  // A failed re-read leaves the data as it was; the next change is someone else's.
  useEffect(() => {
    if (!error) return;
    localWrite.current = false;
    writeFocus.current = null;
    addFocus.current = null;
  }, [error]);

  // A layout effect (focus rule 3, #2608): the commit that remounts Add child must also refocus it, or focus
  // sits on <body> until paint. Only recovers lost focus; never pulls the user back from where they went.
  useLayoutEffect(() => {
    const add = addFocus.current;
    if (!add || !data || data === add.since) return;
    addFocus.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || active === rootRef.current) addRef.current?.focus();
  }, [data]);

  // Stale text must not linger for a screen reader's virtual cursor; the visible default-not-set notice stays.
  useEffect(() => {
    if (!announcement.text || announcement.text.includes("default was not changed")) return;
    const t = setTimeout(() => setAnnouncementState((a) => (a.n === announcement.n ? { text: "", n: a.n } : a)), 8000);
    return () => clearTimeout(t);
  }, [announcement]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null || !data) return;
    pendingFocus.current = null;
    focusCard(target);
  }, [data]);

  // A layout effect, for the same reason as Unlink's below: closing the Move picker, or a re-read that moves the
  // row to another column, drops the focused node, and focus must land in that commit (#2611).
  useLayoutEffect(() => {
    const write = writeFocus.current;
    if (!write || moving || !data) return;
    const row = data.visible ? data.results.find((c) => c.id === write.id) : undefined;
    const active = document.activeElement;
    if (!row) {
      // A newer read without the child (unlinked elsewhere, access lost): its card is gone, so the tab holds focus.
      if (data === write.since) return;
      writeFocus.current = null;
      if (!active || active === document.body) focusSurvivor(rootRef.current);
      return;
    }
    const card = gridRef.current?.querySelector<HTMLElement>(`[data-child-id="${row.id}"]`);
    // Only recover lost or parked focus: never pull the user back from where they went meanwhile.
    if (!active || active === document.body || active === rootRef.current || active === card) {
      // One column at a time (narrow): show the row's column first; this effect runs again with it on screen.
      if (!wide && shownColumn && shownColumn.id !== row.column_id) {
        setShownColumnId(row.column_id);
        return;
      }
      setActiveId(row.id);
      card?.focus();
    }
    if (data !== write.since) writeFocus.current = null;
  }, [data, moving, wide, shownColumn]);

  // A layout effect, not a passive one: the commit that removes the unlinked row (and its focused button)
  // must also move focus, or it sits on <body> in between (#2608).
  useLayoutEffect(() => {
    const unlinked = unlinkFocus.current;
    if (!unlinked || !data || data.results.some((c) => c.id === unlinked.gone)) return;
    unlinkFocus.current = null;
    if (unlinked.to === "add") {
      addRef.current?.focus();
      return;
    }
    setActiveId(unlinked.to);
    gridRef.current?.querySelector<HTMLElement>(`[data-child-id="${unlinked.to}"]`)?.focus();
  }, [data]);

  const onColumnButtonsKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = columns.findIndex((c) => c.id === shownColumn?.id);
    const next = columns[(i + (e.key === "ArrowRight" ? 1 : columns.length - 1)) % columns.length];
    writeFocus.current = null; // The user chose a column: do not switch it back.
    setShownColumnId(next.id);
    queueMicrotask(() => rootRef.current?.querySelector<HTMLElement>(`[data-column-button="${next.id}"]`)?.focus());
  };

  const archivedProps = cardArchived ? { "aria-disabled": true, "aria-describedby": archivedReasonId } : {};
  const actions = canAddOrLink && (
    <div className={`flex max-w-full gap-2 items-center ${wide ? "" : "flex-col items-stretch"}`}>
      <button
        ref={addRef}
        type="button"
        onClick={() => { if (!cardArchived) setAdding(true); }}
        {...archivedProps}
        className={`${tgt} min-w-0 max-w-full break-words px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary aria-disabled:hover:bg-button-primary aria-disabled:opacity-40 aria-disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
      >
        {wide ? "Add child" : `Add child${boardName ? ` to ${boardName}` : ""}`}
      </button>
      <button
        ref={linkRef}
        type="button"
        onClick={() => void openLinkExisting()}
        {...archivedProps}
        className={`${tgt} px-3 py-1.5 text-sm text-fg-secondary border border-line rounded hover:bg-surface-hover aria-disabled:hover:bg-transparent aria-disabled:opacity-40 aria-disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
      >
        {wide ? "Link existing" : "Link existing card"}
      </button>
      {cardArchived && <p id={archivedReasonId} className="text-xs text-fg-muted">{ARCHIVED_PARENT_REASON}</p>}
    </div>
  );

  const body = (() => {
    if (loading && !data) {
      return (
        <div className="flex flex-col gap-3">
        {actions}
        <div role="status" aria-label="Loading children" className="flex flex-col gap-3" data-testid="children-skeleton">
          <div className="h-5 w-40 rounded bg-surface-active" />
          <div className="h-2 w-full rounded bg-surface-active" />
          <div className="flex gap-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-8 flex-1 rounded bg-surface-active" />)}</div>
        </div>
        </div>
      );
    }
    if (error && !data) {
      return (
        <div role="alert" className="flex flex-col gap-2 items-start">
          <p className="text-sm font-medium text-fg">The children didn&apos;t load</p>
          <p className="text-xs text-fg-muted">Check your connection and try again. The rollup on the card face stays as last known.</p>
          <button type="button" onClick={retryRead} className={`${tgt} px-3 py-1.5 text-sm text-fg-secondary border border-line rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}>Try again</button>
        </div>
      );
    }
    // Count 0 (every child archived) falls through to the ordinary no-children state, so a
    // hidden board's former links are not disclosed.
    if (data && !data.visible && data.count > 0) {
      // Accepted disclosure (#1104 sign-off 2026-11-17): the number only, nothing else.
      return <p className="text-sm text-fg-muted" data-testid="children-hidden">{data.count} {data.count === 1 ? "child" : "children"} on a board you can&apos;t open</p>;
    }
    if (total === 0) {
      return (
        <div className="flex flex-col gap-2 items-start" data-testid="children-empty">
          <p className="text-sm font-medium text-fg">No children yet</p>
          <p className="max-w-full text-xs text-fg-muted">Children are cards on {boardName || "another board"} that belong to this one. They move on their own board. <HelpLink topic="child-cards" variant="text" /></p>
          {actions}
        </div>
      );
    }
    const hiddenOthers = columns.reduce((n, c) => n + c.card_count, 0) - total;
    const segments: [Segment, string, string][] = [
      ["done", "done", "bg-success"],
      ["doing", "doing", "bg-info"],
      ["blocked", "blocked", "bg-danger"],
      ["todo", "to do", "bg-fg-tertiary"],
      // Dashed outline, as in the card footer: shape, not color, marks work that is not needed yet.
      ["planned", "planned for later columns", "border border-dashed border-fg-tertiary"],
    ];
    return (
      <div className="flex flex-col gap-4">
        {!noteDismissed && (
          <div role="note" data-testid="children-click-note" className="flex items-center gap-2 flex-wrap rounded border border-info/40 px-3 py-2 text-sm text-fg-secondary">
            <span className="flex-1 min-w-0">New: clicking a child shows its board here. To go to it, use Open board.</span>
            <button type="button" onClick={dismissNote} className={`${tgt} px-2.5 py-1 text-sm text-fg-secondary border border-line rounded bg-surface hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}>Got it</button>
          </div>
        )}
        <div className={`flex gap-3 ${wide ? "items-center justify-between" : "flex-col"}`}>
          <div className="flex flex-col gap-1 min-w-0 flex-1">
            <div className="flex items-baseline gap-3 flex-wrap">
              <span className="text-base font-semibold text-fg">{doneLine(counts.done)}</span>
              {counts.blocked > 0 && <span className="text-sm text-danger"><span aria-hidden="true">⊘ </span>{counts.blocked} blocked</span>}
              {counts.planned > 0 && <span className="text-sm text-fg-tertiary" data-testid="children-planned-count">{counts.planned} planned</span>}
              {lastMovedAt && !Number.isNaN(new Date(lastMovedAt).getTime()) && (
                <span className="text-sm text-fg-tertiary" data-testid="children-work-moved">Work moved {shortAge(lastMovedAt, clock)}</span>
              )}
            </div>
            <div
              role="img"
              aria-label={segments.filter(([k]) => k !== "planned" || counts[k] > 0).map(([k, label]) => `${counts[k]} ${label}`).join(", ")}
              className="flex h-2 w-full rounded overflow-hidden bg-surface-hover"
            >
              {segments.map(([k, , cls]) => counts[k] > 0 && (
                <span key={k} className={cls} style={{ width: `${(counts[k] / total) * 100}%` }} />
              ))}
            </div>
          </div>
          {wide && columns[0] && canAddOrLink && <span className="min-w-0 max-w-full break-words text-xs text-fg-muted">New children go to {boardName} · {columns[0].name}</span>}
          {actions}
          {!wide && columns[0] && canAddOrLink && <span className="min-w-0 max-w-full break-words text-xs text-fg-muted">New children go to {boardName} · {columns[0].name}</span>}
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2 flex-wrap">
            <div className="inline-flex items-start gap-1.5 min-w-0 max-w-full"><h4 className="min-w-0 break-words text-sm font-semibold text-fg">{boardName} board · this card&apos;s {total} {total === 1 ? "child" : "children"}</h4><HelpLink topic="child-cards" /></div>
            {/* Router navigation, no full page load; a bare render with no router (a unit test) keeps an anchor. */}
            {inRouter
              ? <Link to={`/boards/${childBoard?.id}?f_parent=${cardId}`} className={`${tgt} inline-flex max-w-full items-center text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}><span className="min-w-0 break-words">Open on {boardName}</span></Link>
              : <a href={`/boards/${childBoard?.id}?f_parent=${cardId}`} className={`${tgt} inline-flex max-w-full items-center text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}><span className="min-w-0 break-words">Open on {boardName}</span></a>}
          </div>
          <p className="break-words text-xs text-fg-muted">A filtered view of {boardName}. Columns, limits and history are {boardName}&apos;s own.</p>
        </div>

        {childBoard && (() => {
          // The group header (#2736): this card's children on the board, from the rollup; no request.
          const r = rollup?.visible ? rollup : null;
          const groupDone = r ? r.done : counts.done;
          const groupTotal = r ? r.total : total;
          const groupBlocked = r ? r.blocked : counts.blocked;
          const moved = r ? r.last_moved_at : lastMovedAt;
          const summary = [
            `${groupDone} of ${groupTotal} done`,
            ...(groupBlocked > 0 ? [`${groupBlocked} blocked${waitingSuffix(r?.waiting)}`] : []),
            ...(moved && !Number.isNaN(new Date(moved).getTime()) ? [`moved ${shortAge(moved, clock)}`] : []),
          ].join(" · ");
          const expanded = previews.isExpanded(childBoard.id);
          return (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2 flex-wrap" data-testid="child-board-group-header">
                <span className="inline-flex items-center rounded border border-accent-violet/50 px-1.5 py-0.5 text-xs font-semibold text-accent-violet">This card</span>
                <span className="text-sm text-fg-secondary">{summary}</span>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={toggleAllPreviews}
                  data-testid="expand-all-previews"
                  className={`${tgt} inline-flex items-center gap-1.5 px-2.5 py-1 text-sm text-fg-secondary border border-line rounded bg-surface hover:bg-surface-hover hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                >
                  {expanded ? "Collapse all previews" : "Expand all previews"}
                  <SingleKeyHint aria-hidden="true" className="px-1 rounded border border-line bg-surface font-sans text-xs text-fg-secondary">E</SingleKeyHint>
                </button>
                <button
                  ref={previewToggleRef}
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={previewId}
                  onClick={() => previews.toggle(childBoard.id, previewToggleRef.current)}
                  className={`${tgt} inline-flex items-center gap-1 px-2.5 py-1 text-sm text-fg-secondary border border-line rounded bg-surface hover:bg-surface-hover hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                >
                  {expanded ? "Hide preview" : "Preview board"}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={expanded ? "m18 15-6-6-6 6" : "m6 9 6 6 6-6"} /></svg>
                </button>
              </div>
              {/* aria-busy alone is silent. This region mounts with the tab, empty, so its later text is spoken. */}
              <p id={`${previewId}-live`} role="status" className="sr-only" data-testid="preview-live">
                {previewAnnouncement(expanded, previews.entry(childBoard.id), userTimezone)}
              </p>
              <div id={previewId} hidden={!expanded}>
                {expanded && (
                  <ChildBoardPreview
                    id={`${previewId}-well`}
                    boardId={childBoard.id}
                    boardName={boardName}
                    entry={previews.entry(childBoard.id)}
                    childIds={new Set(children.map((c) => c.id))}
                    tgt={tgt}
                    inRouter={inRouter}
                    userTimezone={userTimezone}
                    now={clock}
                    pinnedLine={pinnedLine}
                    getOpenHref={openBoardHref}
                    onRefresh={() => previews.refresh(childBoard.id)}
                    onClose={() => {
                      setClicked(null);
                      const opener = previews.close(childBoard.id);
                      (opener?.isConnected ? opener : previewToggleRef.current)?.focus();
                    }}
                  />
                )}
              </div>
            </div>
          );
        })()}

        {!wide && (
          <div role="group" aria-label={`Columns on ${boardName}`} className="flex gap-1 overflow-x-auto" onKeyDown={onColumnButtonsKeyDown}>
            {columns.map((c) => (
              <button
                key={c.id}
                type="button"
                data-column-button={c.id}
                aria-pressed={c.id === shownColumn?.id}
                tabIndex={c.id === shownColumn?.id ? 0 : -1}
                onClick={() => { writeFocus.current = null; setShownColumnId(c.id); }}
                className={`min-h-11 inline-flex items-center gap-1.5 px-3 text-sm rounded border focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${c.id === shownColumn?.id ? "border-info text-fg" : "border-line text-fg-secondary"}`}
              >
                <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ backgroundColor: c.color }} />
                {c.name}
                <span className="text-fg-tertiary">{byColumn(c.id).length}</span>
              </button>
            ))}
          </div>
        )}

        <div
          ref={gridRef}
          role="group"
          aria-label={`${boardName} board, this card's children`}
          className={wide ? "grid gap-3" : "flex flex-col"}
          style={wide ? { gridTemplateColumns: `repeat(${Math.max(columns.length, 1)}, minmax(0, 1fr))` } : undefined}
        >
          {shownColumns.map((col) => {
            const list = byColumn(col.id);
            // WIP state in words, never color alone (frontend/CLAUDE.md § Children tab (#2209), rule B): at the limit and over it are both said.
            const wipState = hasLimit(col) ? (col.card_count > col.wip_limit ? "over limit" : col.card_count === col.wip_limit ? "at limit" : "") : "";
            const limit = hasLimit(col) ? ` · limit ${col.wip_limit}${wipState ? `, ${wipState}` : ""}` : "";
            return (
              <section key={col.id} aria-label={col.name} className="flex flex-col gap-2 min-w-0">
                <div className="flex flex-col gap-0.5 border-t-2 pt-1.5" style={{ borderTopColor: col.color }}>
                  {wide && <span className="text-xs font-semibold text-fg-secondary uppercase">{col.name}</span>}
                  {/* Narrow (one column at a time): the limit line under the column buttons (#2209 row 12). */}
                  <span className="text-xs text-fg-muted" data-testid="children-limit-line">
                    {wide ? `${list.length} of ${col.card_count} on ${boardName}${limit}` : `${list.length} of ${col.card_count} on ${boardName} are this card's${limit}`}
                  </span>
                  {hasLimit(col) && (
                    // The child board's own WIP meter for the whole column; the line above says it in words.
                    <span aria-hidden="true" data-testid="children-wip-meter" className="block h-1 w-full rounded bg-surface-hover overflow-hidden">
                      <span
                        className={`block h-full ${col.card_count > col.wip_limit ? "bg-warning" : "bg-fg-tertiary"}`}
                        // Non-color cue: over limit is striped, at limit is full width with a solid end cap.
                        style={{
                          width: `${Math.min(100, (col.card_count / col.wip_limit) * 100)}%`,
                          ...(col.card_count > col.wip_limit ? { backgroundImage: "repeating-linear-gradient(45deg, transparent 0 3px, rgb(0 0 0 / 0.35) 3px 5px)" } : {}),
                          ...(col.card_count === col.wip_limit ? { borderRight: "3px solid currentColor" } : {}),
                        }}
                      />
                    </span>
                  )}
                </div>
                {list.map((child, i) => (
                  <div key={child.id} className="flex flex-col gap-1 rounded border border-line bg-surface p-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        if (!childBoard) return;
                        // #2737: a row click opens its board's preview in place; only Open board navigates.
                        previews.open(childBoard.id, e.currentTarget);
                        setClicked((c) => ({ id: child.id, tick: (c?.tick ?? 0) + 1 }));
                      }}
                      aria-expanded={previewOpen}
                      aria-controls={previewId}
                      data-child-id={child.id}
                      tabIndex={child.id === rovingId ? 0 : -1}
                      onFocus={() => setActiveId(child.id)}
                      onKeyDown={(e) => onCardStopKeyDown(e, child)}
                      aria-label={`${child.title}, ${col.name}${child.assignee ? `, ${child.assignee.display_name || child.assignee.username}` : ""}${child.blocked ? ", blocked" : ""}, ${i + 1} of ${list.length}`}
                      className={`${tgt} ${wide ? "" : "flex items-center"} text-left text-sm text-fg hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded ${clickedChild?.id === child.id ? "ring-2 ring-primary-emphasis" : ""}`}
                    >
                      <span className="min-w-0 break-words">{child.title}</span>
                    </button>
                    <ChildCardFace child={child} userTimezone={userTimezone} userDateFormat={userDateFormat} />
                    <div className="flex items-center gap-2 text-xs">
                      {child.assignee && <Avatar user={child.assignee} size="sm" />}
                      <span className="flex-1" />
                      {canMove && (
                        <button
                          type="button"
                          tabIndex={-1}
                          data-child-action={child.id}
                          onFocus={() => setActiveId(child.id)}
                          onKeyDown={(e) => onCardStopKeyDown(e, child)}
                          aria-label={`Move ${child.title}`}
                          onClick={() => setMoving(child)}
                          className={`${tgt} ${wide ? "" : "min-w-11"} px-2 py-0.5 text-xs text-fg-secondary rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                        >
                          Move
                        </button>
                      )}
                      {canLinkHere && data?.visible && (
                        <button
                          type="button"
                          tabIndex={-1}
                          data-child-action={child.id}
                          onFocus={() => setActiveId(child.id)}
                          onKeyDown={(e) => onCardStopKeyDown(e, child)}
                          aria-label={`Unlink child ${child.title}`}
                          onClick={() => void unlink(child)}
                          className={`${tgt} ${wide ? "" : "min-w-11"} px-2 py-0.5 text-xs text-fg-secondary rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                        >
                          Unlink
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </section>
            );
          })}
        </div>

        {hiddenOthers > 0 && <p className="text-xs text-fg-muted">{hiddenOthers} other {hiddenOthers === 1 ? "card" : "cards"} on {boardName} {hiddenOthers === 1 ? "is" : "are"} hidden by this view.</p>}
        {/* The child board's History tab with Parent = this card (#2209, #2499): its own audit trail, filtered. */}
        {inRouter
          ? <Link to={historyUrl} className={`${tgt} self-start inline-flex items-center text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}>Movement history of these children</Link>
          : <a href={historyUrl} className={`${tgt} self-start inline-flex items-center text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}>Movement history of these children</a>}
        {/* #2754: the child board's Analytics filtered to this parent; one board links straight, several are listed, none shows nothing. */}
        {(() => {
          const links = data?.visible && childBoard && children.length > 0 ? childAnalyticsLinks([childBoard], cardId) : [];
          const cls = `${tgt} self-start inline-flex items-center min-w-0 max-w-full [overflow-wrap:anywhere] text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`;
          const anchor = (href: string, text: string) => (inRouter
            ? <Link to={href} className={cls} data-testid="children-analytics-link">{text}</Link>
            : <a href={href} className={cls} data-testid="children-analytics-link">{text}</a>);
          if (links.length === 0) return null;
          if (links.length === 1) return anchor(links[0].href, "Flow analytics of these children");
          return (
            <div className="flex flex-col gap-1">
              <p id={`${previewId}-analytics-links`} className="text-sm text-fg-secondary">Flow analytics of these children</p>
              <ul aria-labelledby={`${previewId}-analytics-links`} className="flex flex-col gap-1">
                {links.map((link) => <li key={link.boardId} className="min-w-0">{anchor(link.href, link.boardName)}</li>)}
              </ul>
            </div>
          );
        })()}
        {/* Tab stop 8 (#2370): the parent's whole lane in Children view on this board. */}
        {lane && board.cards_can_have_children === true && (() => {
          const href = `/boards/${board.id}?layout=children&lane=${lane.id}`;
          const text = allChildrenLinkText(lane.name, laneCounts.get(lane.id) ?? null);
          const cls = `${tgt} self-start inline-flex max-w-full items-center text-sm text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`;
          const label = <span className="min-w-0 break-words">{text}</span>;
          return inRouter
            ? <Link to={href} className={cls} data-testid="all-children-in-lane">{label}</Link>
            : <a href={href} className={cls} data-testid="all-children-in-lane">{label}</a>;
        })()}
        <p className="text-xs text-fg-muted">Arrows move between cards · Enter open on {boardName} · Esc back</p>
      </div>
    );
  })();

  // `break-words` is on the root because it inherits: most lines here name the board, a column or the lane, and one
  // unbroken name scrolled the whole sheet sideways (#2883). A name in a flex box still needs its own `min-w-0` element.
  return (
    <div ref={rootRef} onKeyDown={onTabKeyDown} data-shortcut-scope="children-previews" className="flex flex-col gap-4 break-words rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis" data-testid="card-children-tab">
      {body}
      <div role="alert" className={(error && data) ? "flex items-center gap-2 text-xs text-danger" : "sr-only"}>
        {(error && data) ? (
          <>
            <span>Couldn&apos;t refresh the children.</span>
            <button type="button" onClick={retryRead} className={`${tgt} px-2 text-xs text-fg-secondary border border-line rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}>Try again</button>
          </>
        ) : null}
      </div>
      <p role="alert" className={linkError ? "text-xs text-danger" : "sr-only"}>{linkError}</p>
      <p role="alert" className={actionError ? "text-xs text-danger" : "sr-only"}>{actionError ?? ""}</p>
      <p role="status" aria-live="polite" aria-atomic="true" className={announcement.text.includes("default was not changed") ? "text-xs text-fg-secondary" : "sr-only"}>{announcement.text ? announcement.text + (announcement.n % 2 ? "\u00A0" : "") : ""}</p>
      {moving && childBoard && (
        <ChildMovePopover
          child={moving}
          boardName={boardName}
          columns={columns}
          board={childBoard}
          loadedBoard={board}
          error={moveError}
          userTimezone={userTimezone}
          currentUserId={currentUserId}
          onMove={(col, reason, classLimit) => move(moving, col, reason, classLimit)}
          onClose={() => { const id = moving.id; setMoving(null); setMoveError(null); focusCard(id); }}
        />
      )}
      {adding && (
        <AddChildDialog
          boardId={board.id}
          boardName={board.name}
          cardId={cardId}
          parentTitle={cardTitle}
          parentColumn={cardColumnName}
          laterColumns={laterColumns}
          childBoard={childBoard}
          members={board.members}
          onWriteStart={beginWrite}
          onWriteFailed={() => { localWrite.current = false; }}
          onClose={() => { setAdding(false); queueMicrotask(() => addRef.current?.focus()); }}
          onAdded={({ boardName: b, title, defaultNotSet }) => {
            setAdding(false);
            // Visible as well as announced: the default-not-set notice is the only word the user gets
            // that the checkbox's second write failed (#2208).
            setAnnouncement(`Added "${title}" to ${b}${defaultNotSet ? "; the default was not changed" : ""}.`);
            addFocus.current = { since: dataRef.current };
            reloadAfterWrite();
            queueMicrotask(() => addRef.current?.focus());
          }}
        />
      )}
      {linkBoards && (
        <ChildCardPicker
          boardId={board.id}
          cardId={cardId}
          cardTitle={cardTitle}
          boards={linkBoards}
          capLine={linkCapLine}
          onWriteStart={beginWrite}
          onWriteFailed={() => { localWrite.current = false; }}
          onClose={() => { setLinkBoards(null); queueMicrotask(() => linkRef.current?.focus()); }}
          onLinked={(child) => {
            setLinkBoards(null);
            setAnnouncement(`Linked ${child.title}.`);
            reloadAfterWrite();
            queueMicrotask(() => linkRef.current?.focus());
          }}
        />
      )}
    </div>
  );
}

/** What the Move picker reads of a child: the Children tab's row, or a Children mode card (#2370 item 11). */
export type MovableChild = Pick<CardChildRow, "id" | "title" | "column_id" | "assignee" | "due_date"> & Partial<Pick<CardChildRow, "assigned_by" | "planned">>;

interface MoveProps {
  child: MovableChild;
  boardName: string;
  columns: CardChildrenColumn[];
  board: {
    /** The child board, read for its class limits (#3556); without it none is forecast. */
    id?: number;
    role: string; enforce_wip_limits?: boolean; enforce_wip_hard?: boolean; allow_assignee_override?: boolean;
    /** #3218: the fields the columns' entry requirements name, for each row's rules line. */
    entry_requirement_fields?: readonly ChildRequirementField[];
  };
  currentUserId: number | null;
  error: string | null;
  /** #2550: the viewer's time zone, for the planned-date warning's "today". */
  userTimezone?: string;
  onMove: (col: CardChildrenColumn, reason?: string, classLimit?: ClassLimitRow | null) => void | Promise<void>;
  onClose: () => void;
  /** Opened from a Children-mode drop that needs the assignee override's reason (#2960): that column starts chosen. */
  initialColumnId?: number;
  /** The board on the page, used for the class limits when the child lives on it (#3556). */
  loadedBoard?: Partial<ClassBoardData> | null;
}

/**
 * The in-sheet Move picker (#2209 rulings 2026-11-17): a radio group named "Column on <board>", rows with the
 * child board's counts, at-limit columns disabled with their reason. The server re-checks the limit; its
 * refusal is shown as the tab's error line.
 */
export function ChildMovePopover({ child, boardName, columns, board, currentUserId, error, userTimezone = "", onMove, onClose, initialColumnId, loadedBoard }: MoveProps) {
  const [choice, setChoice] = useState<number>(initialColumnId ?? child.column_id);
  const rulesIdBase = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // A modal over the sheet: its targets are 44px at every width.
  const tgt = "min-h-11";
  useFocusTrap(dialogRef, true);
  useEscapeStack(() => { onClose(); return true; }, CHILD_MOVE_ESCAPE_PRIORITY);
  useEffect(() => { firstRef.current?.focus(); }, []);
  const target = columns.find((c) => c.id === choice);
  const { board: classBoard, status: classRead } = useChildClassRead(board.id, loadedBoard);
  const classOf = (c: CardChildrenColumn) => childClassLimit(classBoard, c.id, child.id);
  const stateOf = (c: CardChildrenColumn) => c.id === child.column_id
    ? { disabled: false, reason: "", force: false, needsReason: false }
    : moveTargetState(c, board, { userId: currentUserId, child }, classOf(c));
  const needsReason = target !== undefined && stateOf(target).needsReason === true;
  // The assignee's reason box (#1923): closed again on every target change.
  const [reasonOpen, setReasonOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const overrideRef = useRef<HTMLButtonElement>(null);
  const closeReason = () => {
    setReasonOpen(false);
    queueMicrotask(() => overrideRef.current?.focus());
  };
  const submitReason = async (reason: string) => {
    if (!target) return;
    setBusy(true);
    // A failed move keeps the box, and the typed reason, open.
    await onMove(target, reason, classOf(target));
    setBusy(false);
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center max-sm:items-end">
    <div className="absolute inset-0 bg-backdrop/40" aria-hidden="true" onClick={onClose} />
    <div ref={dialogRef} role="dialog" aria-modal="true" tabIndex={-1} aria-label={`Move ${child.title}`} className="relative w-[24rem] max-w-[calc(100vw-2rem)] break-words rounded-lg border border-line bg-surface shadow-xl p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))] flex flex-col gap-3 outline-none max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none">
      <div className="flex items-center justify-between">
        <span className="min-w-0 break-words text-sm font-semibold text-fg">Move {child.title}</span>
        <button type="button" aria-label="Close move" onClick={onClose} className="w-11 h-11 shrink-0 flex items-center justify-center rounded text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"><span aria-hidden="true">✕</span></button>
      </div>
      <div role="radiogroup" aria-label={`Column on ${boardName}`} className="flex flex-col gap-1">
        {columns.map((c) => {
          const current = c.id === child.column_id;
          const st = stateOf(c);
          const full = st.disabled;
          const label = current ? `${c.name} · current` : hasLimit(c) ? `${c.name} ${c.card_count} of ${c.wip_limit}` : c.name;
          // The column's rules line (#3198, #3211, #3218), as on every Move list: the input's description.
          const rulesId = `${rulesIdBase}-${c.id}`;
          return (
            <label key={c.id} className={`group min-h-11 flex items-center gap-2 px-2 rounded ${full ? "text-fg-muted cursor-not-allowed" : "text-fg cursor-pointer hover:bg-surface-hover"}`}>
              <input
                ref={current ? firstRef : undefined}
                type="radio"
                className="accent-primary"
                name={`move-${child.id}`}
                checked={choice === c.id}
                disabled={full}
                aria-describedby={rulesId}
                onChange={() => { setChoice(c.id); setReasonOpen(false); }}
              />
              <span className="flex-1 min-w-0 py-1">
                <span className="block break-words">{label}</span>
                <span id={rulesId} aria-hidden="true" data-testid="child-move-rules" className={`block text-xs break-words ${full ? "" : "text-fg-tertiary group-hover:text-fg-secondary"}`}>
                  {childColumnRulesLine(c, board.entry_requirement_fields)}
                </span>
              </span>
              {st.reason && <span className={`text-xs ${full ? "" : "text-fg-muted"}`}>{st.reason}</span>}
            </label>
          );
        })}
      </div>
      {/* The read sends the child board's columns in board order (position, then id), so the first is To do. */}
      <PlannedMoveWarning text={plannedMoveWarningText(child, choice === child.column_id ? null : target, columns[0]?.id, todayInTimezone(userTimezone))} />
      {/* #3556: only for a board that had to be read; the line keeps its space once the read answers. */}
      {classRead !== "none" && (
        <p aria-live="polite" data-testid="child-move-class-read" className="min-h-4 text-xs text-fg-tertiary">
          {classRead === "loading" ? "Checking class limits…" : classRead === "failed" ? "Class limits couldn't be checked." : ""}
        </p>
      )}
      <p role="alert" className={error ? "text-xs text-danger" : "sr-only"}>{error ?? ""}</p>
      {needsReason && reasonOpen ? (
        <OverrideReasonForm busy={busy} onSubmit={(reason) => void submitReason(reason)} onCancel={closeReason} escapePriority={CHILD_MOVE_ESCAPE_PRIORITY + 0.5} />
      ) : (
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} className="min-h-11 px-3 py-1.5 text-sm text-fg-secondary rounded hover:bg-surface-hover hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
          <button
            ref={overrideRef}
            type="button"
            // The class limits can arrive after a column was chosen and refuse it (#3556).
            disabled={!target || choice === child.column_id || stateOf(target).disabled}
            onClick={() => { if (!target) return; if (needsReason) setReasonOpen(true); else void onMove(target, undefined, classOf(target)); }}
            className={`${tgt} px-3 py-1.5 text-sm font-medium rounded bg-button-primary hover:bg-button-primary-hover text-on-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40`}
          >
            {needsReason ? "Move anyway (assignee override)" : "Move"}
          </button>
        </div>
      )}
    </div>
    </div>
  );
}

/**
 * The child board's card face next to the title (#2209 "Cards: Delivery's anatomy, without the parent line"):
 * labels (two, then "+N", tinted like the board's pills), priority in words when not Low, and the due date,
 * overdue in danger text. Blocked comes first, as on the board's card; the owner stays in the action row below.
 */
function ChildCardFace({ child, userTimezone, userDateFormat }: { child: CardChildRow; userTimezone: string; userDateFormat: string }) {
  const labels = child.labels ?? [];
  // #2553: a planned child's date is inactive (never Overdue or Due soon); it reads as the board's planned line.
  const planned = child.planned === true
    ? buildPlannedStatusLine({ planned: true, due_date: child.due_date, is_stale: false }, todayInTimezone(userTimezone))
    : null;
  const due = child.due_date && !planned ? formatDueDate(child.due_date, userTimezone, userDateFormat) : null;
  const showPriority = !!child.priority && child.priority !== "low";
  if (labels.length === 0 && !due && !planned && !showPriority && !child.blocked) return null;
  return (
    <div className="flex items-center gap-1.5 flex-wrap text-xs" data-testid="child-card-face">
      {/* Blocked takes the first metadata slot, as on the board's own card (CardItem). */}
      {child.blocked && (
        <span className="text-danger">
          <span aria-hidden="true">⊘</span>
          {child.blocked_at ? ` ${formatBlockedDuration(Date.now() - Date.parse(child.blocked_at), 1)}` : ""}
        </span>
      )}
      {child.blocked_until && isWaiting(child) && <span className="text-fg-secondary">{waitingShort(child.blocked_until)}</span>}
      {labels.slice(0, 2).map((l) => (
        <span key={l.id} className="cf-choice-badge min-w-0 max-w-full break-words border text-xs font-semibold px-1 py-0.5 rounded leading-tight" style={colorChipStyle(l.color)}>
          {l.name}
        </span>
      ))}
      {labels.length > 2 && <span className="text-fg-tertiary" title={labels.slice(2).map((l) => l.name).join(", ")}>+{labels.length - 2}<span className="sr-only"> more labels</span></span>}
      {showPriority && (
        <span className="inline-flex items-center gap-1 text-fg-secondary">
          <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: PRIORITY_COLORS[child.priority] }} />
          {child.priority.charAt(0).toUpperCase() + child.priority.slice(1)}
        </span>
      )}
      {due && <span className={due.overdue ? "text-danger" : "text-fg-muted"}>{due.overdue && <span className="sr-only">Overdue, </span>}{due.label}</span>}
      {planned && <span className={planned.tone === "warning" ? "text-warning" : "text-fg-tertiary"}>{planned.text}</span>}
    </div>
  );
}

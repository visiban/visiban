import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type FocusEvent as ReactFocusEvent } from "react";
import { SECTION_LABEL } from "../shared/sectionLabel";
import PhoneSheetHeader from "../shared/PhoneSheetHeader";
import { createPortal } from "react-dom";
import { useSwipeDownDismiss } from "../../hooks/useSwipeDownDismiss";
import type { Swimlane } from "../../types";
import ActiveMark from "../Common/ActiveMark";
import { segmentPadding } from "../Common/segmentPadding";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { buttonClasses } from "../Page/buttonClasses";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { MY_VIEW_TOAST_KEY } from "../../hooks/useLaneView";
import { useToast } from "../../contexts/useToast";
import type { LaneSortState } from "../../hooks/useLaneSort";
import { formatFrozenTime, type LiveLaneOrder, type LiveNotice } from "../../hooks/useLiveLaneOrder";
import { Toggle } from "../Common/Toggle";
import {
  laneOrderToolbarLabel,
  laneSortAccessibleName,
  ordinal,
  laneSortRuleText,
  laneSortSummary,
  myViewAccessibleName,
  myViewSummary,
  newLaneSort,
  type LaneSort,
  type LaneSortOption,
} from "../../utils/laneSort";
import { CheckIcon } from "../Common/StatusIcons";
import { boardOrderChangedText } from "../../utils/laneView";
import { BAND_MAX_WIDTH } from "./boardGrid";
import CompareLaneOrderDialog from "./CompareLaneOrderDialog";

/** Up to this many fields show as a plain list; more collapse to a searchable picker. */
export const LANE_SORT_PLAIN_LIST_MAX = 8;
/** Up to this many lanes pin from toggle chips; more pin from a list and a "Pin a lane" picker. */
export const LANE_PIN_CHIPS_MAX = 8;

const BOARD_ORDER = "__board__";
const ONLY_YOU = "Only you see this order.";
const MINE_HELP = "Only you see this order. It follows you to every device. Teammates still see the board order.";
// The app does not know whether there is a view, so neither text says there is one (#3580).
const NOT_LOADED = "Couldn't check for a saved view. Showing the board order.";
const STILL_NOT_LOADED = "Still couldn't check for a saved view. Showing the board order.";
// With a sort in the URL on, the lanes are in that sort (#3591).
const NOT_LOADED_SORTED = "Couldn't check for a saved view. Showing your sort.";
const STILL_NOT_LOADED_SORTED = "Still couldn't check for a saved view. Showing your sort.";
// It arrived, but only after the board was shown without it (#3589).
const READY_LATE = "Your saved view is ready. Showing the board order until you apply it.";
// A sort in the URL is what the lanes show then, not the board order.
const READY_LATE_SORTED = "Your saved view is ready. Showing your sort until you apply it.";
const NOT_SAVED = "Your view wasn't saved. It will be lost when you leave this board.";
const NOTHING = "__nothing__";

interface Props {
  state: LaneSortState;
  /** Every lane in board order. */
  lanes: readonly Swimlane[];
  isAdmin: boolean;
  /** Saves a new order the way a drag does: the board order (#2701), or My order while My view is on (#2705). Phones only: it backs Move up / Move down (#2702). */
  onReorderLanes?: (orderedIds: number[], from?: { inSheet?: boolean }) => void;
  /** Board member count, for "Moving a lane changes it for all N members." */
  memberCount?: number;
  /**
   * The lane-filter notice BoardView owns (#2205). It is passed in so that on a
   * phone it joins this control's status lines and only one line shows (#2702).
   * Its live-region announcement stays in BoardView.
   */
  filterNotice?: { text: string; onEdit: () => void; onDismiss: () => void } | null;
  /** #2711: BoardView's "Your view" line. It joins the status lines, so a phone still shows one line. */
  viewLine?: ReactNode;
  /**
   * Opens the "Save this as the board order?" dialog (#2699). Shown in the footer
   * only to admins and only while a sort is on. The popover closes first, so the
   * dialog gets `restoreFocusTo`: the Lanes control.
   */
  onSaveAsBoardOrder?: (restoreFocusTo: () => HTMLElement | null) => void;
  /** Live re-sorting (#2700): the "Keep sorted" toggle, the frozen time and the live messages. */
  live?: LiveLaneOrder;
  /**
   * #2926 — "toolbar": the trigger sits in the board's one toolbar row (desktop) and reads
   * `Lanes (shared): <order>` or `Lanes (only you): <order>`; the status lines render into
   * `statusHost` (a line under the toolbar) only when there is something to say. "row"
   * (default) is the phone row and bottom sheet (#2702), unchanged. "menu" (#3124): the Lanes menu's
   * "Sort lanes by" picker, a full-width button reading the order; otherwise as "toolbar" (status into `statusHost`).
   */
  variant?: "row" | "toolbar" | "menu";
  statusHost?: HTMLElement | null;
}

const PeopleIcon = (
  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3.5 h-3.5 shrink-0">
    <circle cx="6" cy="5.5" r="2.25" /><path d="M1.75 13c.4-2.3 2.1-3.5 4.25-3.5s3.85 1.2 4.25 3.5" /><circle cx="11.25" cy="6" r="1.75" /><path d="M11 9.6c1.7.1 2.9 1.1 3.25 3" />
  </svg>
);


/**
 * The Lanes control, or, while the closed Lanes menu (#3124) hides it, the control that opens that menu (the one
 * whose aria-controls names it). Focus that would land on a hidden trigger goes there instead of to <body>.
 */
function reachableTrigger(el: HTMLElement | null): HTMLElement | null {
  const host = el?.closest<HTMLElement>("[hidden]");
  return host?.id ? document.querySelector<HTMLElement>(`[aria-controls="${host.id}"]`) ?? el : el;
}

// Exported for YourViewIndicator (#2711), which sits among these lines.
export const focusRing = "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
export const linkButton = `text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-0.5 min-h-6 max-[599px]:min-h-11 [@media(pointer:coarse)]:min-h-11 rounded shrink-0 underline-offset-2 hover:underline ${focusRing}`;

/**
 * The "Lanes: …" control above the board and its Lane order popover (#2698,
 * canvas 9n6A4pJayorNdwbVmRVtPB screens 1, 2, 6, 8, 9 and the copy deck).
 *
 * Sorting is a view, not a mutation: every change here only rewrites the
 * board URL (useLaneSort) and sends no request. Under "Just for me" (#2705)
 * the same controls change My view instead, which saves each change as it is
 * made. "Save as board order" (#2699) only opens its dialog from here;
 * BoardView owns the dialog and the write.
 */
export default function LaneOrderControl({ state, lanes, isAdmin, onReorderLanes, memberCount, filterNotice, viewLine, onSaveAsBoardOrder, live, variant = "row", statusHost = null }: Props) {
  const menu = variant === "menu";
  const toolbar = variant === "toolbar" || menu;
  const { dismiss: dismissToast } = useToast();
  const { sort, options, setSort, notice, dismissNotice, noValuesYet, emptyKeys, togglePin, message, announce, mine, myView } = state;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isPhone = useIsPhoneViewport("board");
  // "reorder" swaps the sheet body for the Move up / Move down list (#2702); never leaves a stale mode behind.
  const [mode, setMode] = useState<"sort" | "reorder">("sort");
  const [lastMoved, setLastMoved] = useState<number | null>(null);
  const [undoMove, setUndoMove] = useState<{ run: () => void } | null>(null);
  // React re-inserts a moved row's <li>, which drops focus to <body>; the pressed button is refocused after the new order renders.
  const pendingFocus = useRef<{ laneId: number; dir: "up" | "down" } | null>(null);
  // Phones show one status line; the rest open from "N more" (#2702).
  const [linesOpen, setLinesOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const moreHadFocus = useRef(false);
  const lineSeq = useRef(new Map<string, number>());
  const lineSeqCounter = useRef(0);
  const popoverId = `lane-order-${useId().replace(/:/g, "")}`;
  // What the phone Reorder lanes list moves: the lanes as shown in My view (#2705), else the board order.
  const listLanes = mine ? live?.displayed ?? state.ordered : lanes;
  const main = sort ? options.find((o) => o.key === sort.key) : undefined;
  const pinnedCount = sort?.pins.length ?? 0;
  // #2700 — with "Keep sorted" off the control carries the time the order was frozen.
  const frozenTime = sort && live?.frozenAt ? formatFrozenTime(live.frozenAt) : null;
  const summary = `${mine ? myViewSummary(sort, options, pinnedCount) : laneSortSummary(sort, options, pinnedCount)}${frozenTime ? ` · ${frozenTime}` : ""}`;
  const rule = sort ? laneSortRuleText(sort, options, pinnedCount) : "";

  const close = (refocus: boolean) => { setOpen(false); setMode("sort"); setLastMoved(null); setUndoMove(null); if (refocus) triggerRef.current?.focus(); };
  const swipe = useSwipeDownDismiss(() => close(true));
  // Inside the Lanes menu (tier 25) the order popover is a tier above, so Escape closes it first (#3124).
  useDropdownEscape(open && !isPhone, () => setOpen(false), triggerRef, menu ? 26 : 25);
  // Below sm the popover is a modal bottom sheet: Tab is trapped and focus returns to the Lanes control (#2702).
  useFocusTrap(panelRef, open && isPhone, () => triggerRef.current);
  // Escape goes through the stack so a nested dropdown (priority 26) closes before the sheet (24). Inside the
  // Lanes sheet (#3124, priority 25) the order sheet sits on top of it, so it takes 25.5: Escape closes it first.
  useEscapeStack(() => {
    if (!open || !isPhone) return false;
    close(true);
  }, menu ? 25.5 : 24);
  useEffect(() => {
    if (!open) return;
    const outside = (t: Node) => !panelRef.current?.contains(t) && !triggerRef.current?.contains(t);
    // On a phone the scrim closes it (and returns focus), so a press outside is not handled here.
    const onDown = (e: MouseEvent) => { if (!isPhone && outside(e.target as Node)) setOpen(false); };
    // Tabbing out closes it too; the inner menus are in-flow (no portalMenu), so they count as inside.
    const onFocusIn = (e: FocusEvent) => { if (!isPhone && outside(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open, isPhone]);
  // Crossing 600px swaps the popover for the sheet, as in the Lanes menu around it: start closed (#3590).
  useEffect(() => { setOpen(false); setMode("sort"); setLastMoved(null); setUndoMove(null); }, [isPhone]);
  // Move focus inside on open so it is announced and reachable (ux-review, #2698).
  useEffect(() => { if (open) panelRef.current?.focus(); }, [open]);
  // The mode swap unmounts the pressed button, so focus moves on purpose (#2702).
  useEffect(() => {
    if (!open) return;
    if (mode === "reorder") panelRef.current?.querySelector<HTMLElement>("[data-reorder-back]")?.focus();
    else panelRef.current?.focus();
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps -- only a mode swap moves focus; open is handled above

  // Runs after `lanes` changes. A button that is now aria-disabled at an edge still takes focus (it is not `disabled`).
  useLayoutEffect(() => {
    const p = pendingFocus.current;
    if (!p || mode !== "reorder") return;
    const btn = panelRef.current?.querySelector<HTMLElement>(`li[data-lane-id="${p.laneId}"] [data-move="${p.dir}"]`);
    if (btn) { btn.focus(); pendingFocus.current = null; }
  }, [listLanes, mode]);

  // Under My view (#2705) every member reorders, sorted or not: the move makes the lanes on screen their own order.
  const canReorder = (isAdmin || !!mine) && !!onReorderLanes;
  // The open list belongs to one order. When My view goes off under it (its field was deleted), the same buttons would
  // move lanes for everyone.
  const inMyView = !!mine;
  useEffect(() => { setMode("sort"); setLastMoved(null); setUndoMove(null); }, [inMyView, canReorder]);
  const reorderBlocked = !!sort && !mine;
  // #2699 — admins only, only while a sort is on, never in the phone reorder list.
  const canSave = isAdmin && !!sort && !mine && !!onSaveAsBoardOrder && mode !== "reorder";
  // The save dialog is modal, so the Lanes menu (#3124) closes under it and this trigger goes `hidden` with the menu:
  // focus then returns to the control that opens that menu (the one whose aria-controls names it), never to <body>.
  const saveReturnFocus = () => reachableTrigger(triggerRef.current);
  const saveButton = canSave ? (
    <button type="button" data-save-board-order-open className={`${buttonClasses("secondary")} max-[599px]:min-h-11 shrink-0`} onClick={() => { close(false); onSaveAsBoardOrder?.(saveReturnFocus); }}>Save as board order…</button>
  ) : null;
  const startReorder = () => {
    if (reorderBlocked) return;
    setMode("reorder"); setLastMoved(null); setUndoMove(null); };
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (!onReorderLanes || target < 0 || target >= listLanes.length) return;
    const before = listLanes.map((l) => l.id);
    const ids = [...before];
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    // My view is put back whole: the move may have replaced a sort.
    const was = mine ? myView?.saved : undefined;
    setUndoMove({ run: was ? () => myView?.restore(was) : () => onReorderLanes(before) });
    setLastMoved(moved);
    pendingFocus.current = { laneId: moved, dir: delta < 0 ? "up" : "down" };
    onReorderLanes(ids, { inSheet: true });
    // My view's move is announced where it is saved (useLaneReorder), with "The board order did not change."
    if (!mine) announce(`${lanes[index].name} moved ${delta < 0 ? "up" : "down"}. Now ${ordinal(target + 1)} of ${lanes.length} lanes.`);
  };
  const undo = () => {
    if (!undoMove) return;
    pendingFocus.current = null;
    undoMove.run();
    setUndoMove(null);
    setLastMoved(null);
    announce("Last move undone.");
  };

  /** Apply a change at once (there is no Apply button) and announce it. */
  const apply = (next: LaneSort | null) => {
    setSort(next);
    if (!next) { announce("Showing the board order."); return; }
    const opt = options.find((o) => o.key === next.key);
    if (opt && (next.key !== sort?.key || next.reverse !== sort?.reverse)) {
      announce(`Lanes sorted by ${opt.label}, ${opt.directions[next.reverse ? 1 : 0]}. Only you see this sort.`);
    }
  };
  const chooseAnother = () => {
    dismissNotice();
    // In the closed Lanes menu the picker would open where nobody can see it: open the menu around it.
    const opener = reachableTrigger(triggerRef.current);
    if (opener !== triggerRef.current) opener?.click();
    setOpen(true);
  };

  // #2705 — My view. What is on screen includes lanes a filter hides, and the order a live change is held at.
  const shownIds = () => (live?.displayed ?? state.ordered).map((l) => l.id);
  const chooseMyOrder = () => { myView?.myOrder(shownIds()); announce(`My order. ${ONLY_YOU}`); };
  const loadFailed = myView?.status === "failed";
  const lateView = !!myView?.lateView;
  // Different words after Try again, so a second failure can be seen as well as heard.
  const failedAgain = (myView?.loadFailures ?? 0) > 1;
  const notLoaded = lateView ? (sort ? READY_LATE_SORTED : READY_LATE)
    : failedAgain ? (sort ? STILL_NOT_LOADED_SORTED : STILL_NOT_LOADED) : sort ? NOT_LOADED_SORTED : NOT_LOADED;
  const unsaved = !!myView?.saveFailures;
  // Said for every way it comes on: the switch, Undo, a load that worked on the second try, a link's sort cleared.
  const wasMine = useRef(!!mine);
  useEffect(() => {
    if (mine && !wasMine.current) announce(ONLY_YOU);
    wasMine.current = !!mine;
  }, [mine, announce]);
  // Reset and Try again remove their own line, some time after the press, and a slow load can remove it under a
  // focused Try again. Focus then goes to the Lanes control, unless the person has moved on.
  const pressedMyView = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const b = pressedMyView.current;
    if (!b || b.isConnected) return;
    pressedMyView.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    reachableTrigger(triggerRef.current)?.focus();
  });
  // Focus that leaves a button which stays was moved by the person. A removal blurs it too, so look a moment later.
  const forgetIfStillThere = (b: HTMLButtonElement) => queueMicrotask(() => { if (b.isConnected && pressedMyView.current === b) pressedMyView.current = null; });
  const myViewAction = (run?: () => void) => (e: ReactMouseEvent<HTMLButtonElement>) => { pressedMyView.current = e.currentTarget; run?.(); };

  // #2705 — "Compare with board order", also where "See the new board order" lands. The button that opened it can be
  // gone by the time it closes; focus then goes to the Lanes control.
  const [comparing, setComparing] = useState(false);
  const orderChange = mine ? myView?.boardOrderChange ?? null : null;
  useEffect(() => { if (!mine) setComparing(false); }, [mine]);
  // Through the always-mounted region: a region that appears already filled is often not read.
  const orderChangeText = orderChange ? boardOrderChangedText(orderChange.changed_by, !!myView?.viewUnchanged) : null;
  useEffect(() => { if (orderChangeText) announce(orderChangeText); }, [orderChangeText, announce]);
  const compare = () => {
    // On a phone the last move's toast would lie over the sheet's buttons.
    if (isPhone) dismissToast(MY_VIEW_TOAST_KEY);
    setComparing(true);
  };

  let noticeText: string | null = null;
  // A sort from a link can fall back to My view under it.
  const orderNow = mine ? "your view's order" : "board order";
  let noticeChoose = false;
  let noticeDismiss = false;
  if (notice?.kind === "deleted") { noticeText = `The field "${notice.field}" was deleted, so your sort was turned off. Lanes are in ${orderNow}.`; noticeChoose = true; noticeDismiss = true; }
  // Decided (#2714): a link naming a field this viewer never loaded keeps the generic message. The field is not
  // in the payload, so there is no name to show, and naming it could disclose a field the viewer cannot read.
  else if (notice?.kind === "cant_use") { noticeText = `You can't use the field ${notice.mine ? "your view" : "this link"} sorts by, so lanes are in ${orderNow}.`; noticeChoose = true; noticeDismiss = true; }
  else if (notice?.kind === "then_deleted") { noticeText = `The field "${notice.field}" was deleted. Ties now follow the board order.`; noticeDismiss = true; }
  else if (sort && main && noValuesYet) { noticeText = `No lane has a ${main.label} yet, so lanes are in board order.`; noticeChoose = true; }

  // Status lines, most recent first. Below sm only the first shows; sm and up show them all.
  const liveLines: [string, LiveNotice][] = [];
  if (live?.notice) liveLines.push(["live", live.notice]);
  if (live?.orderNotice) liveLines.push(["order", live.orderNotice]);
  // #2926 — in the toolbar the board-order "Everyone sees this order." line is gone (the trigger and
  // the popover say it), so a status line shows only when there is something to say. #2711 — a sort that is
  // on is said by "Your view" (`viewLine`), not by a sentence of its own.
  const showBeside = !toolbar && !sort && !mine;
  const active = [showBeside ? "beside" : null, mine ? "myview" : null, viewLine ? "view" : null, noticeText ? "notice" : null, filterNotice ? "filter" : null, orderChange ? "myview-order" : null, ...liveLines.map(([k]) => k), loadFailed ? "myview-load" : null, unsaved ? "myview-save" : null].filter((k): k is string => !!k);
  // Newest first, not a fixed priority: a line gets a sequence number the render it becomes active (#2702 owner decision).
  for (const k of Array.from(lineSeq.current.keys())) if (!active.includes(k)) lineSeq.current.delete(k);
  for (const k of active) if (!lineSeq.current.has(k)) lineSeq.current.set(k, ++lineSeqCounter.current);
  const lineKeys = [...active].sort((a, b) => lineSeq.current.get(b)! - lineSeq.current.get(a)!);
  const extraLines = lineKeys.length - 1;
  const lineCls = (key: string, collapsed = "max-[599px]:hidden") => (key === lineKeys[0] || linesOpen ? "" : collapsed);
  // On a phone a newer line collapses the older ones. A focused button there is no longer drawn, and the browser
  // would drop focus to <body>: "N more" takes it first (#3588), also when narrowing the window is what collapses the
  // line. Widening it takes "N more" itself away, and the Lanes control takes the focus (#3590).
  const rootRef = useRef<HTMLDivElement>(null);
  // Crossing 600px, the media query hides the button before React hears of the new width, so the browser may already
  // have dropped the focus. The blurred button is kept only if it is no longer drawn: a person leaving it is not this.
  const undrawnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocusOut = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      const ours = el === moreRef.current || !!el.closest("[data-status-line]");
      undrawnFocus.current = ours && !e.relatedTarget && el.getClientRects().length === 0 ? el : null;
    };
    const onFocusIn = () => { undrawnFocus.current = null; };
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);
  // A layout effect: when a newer line is what hides the button, it runs before the browser notices.
  useLayoutEffect(() => {
    const active = document.activeElement;
    const held = active && active !== document.body ? active : undrawnFocus.current;
    if (!held) return;
    if (!isPhone && held === moreRef.current) reachableTrigger(triggerRef.current)?.focus();
    if (!isPhone || linesOpen) return;
    const line = held.closest<HTMLElement>("[data-status-line]");
    // The lines may be portaled into `statusHost`, outside this element.
    if (line && line.dataset.statusLine !== lineKeys[0] && (toolbar ? statusHost : rootRef.current)?.contains(line)) moreRef.current?.focus();
  });
  // A live notice action (Re-sort now, Sort again, Dismiss, Reset to board order) usually replaces or
  // removes its own line, unmounting the pressed button; focus then goes to the Lanes control, not the page.
  const pressedLiveAction = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const b = pressedLiveAction.current;
    if (!b) return;
    pressedLiveAction.current = null;
    if (!b.isConnected) reachableTrigger(triggerRef.current)?.focus();
  });
  // When only one line is left the panel closes itself; focus must not fall to the page.
  useEffect(() => {
    if (extraLines > 0) return;
    if (linesOpen) setLinesOpen(false);
    if (moreHadFocus.current) { moreHadFocus.current = false; reachableTrigger(triggerRef.current)?.focus(); }
  }, [extraLines, linesOpen]);

  const toolbarText = mine ? summary : laneOrderToolbarLabel(summary, !!sort);
  const triggerEl = (
    <button
      ref={triggerRef}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? popoverId : undefined}
      aria-label={menu
        ? `Sort lanes by: ${summary.replace(/^Lanes: /, "")}${mine ? ", only you see this order" : sort ? ", only you see this sort" : ", everyone on this board sees this order"}`
        : mine
        ? `${myViewAccessibleName(sort, options, pinnedCount)}${frozenTime ? `, order from ${frozenTime}` : ""}`
        : toolbar
        ? sort
          ? `${laneOrderToolbarLabel(laneSortAccessibleName(sort, options, pinnedCount).replace(/ Change lane order$/, ""), true)}${frozenTime ? `, order from ${frozenTime}` : ""}, not saved as board order. Change lane order`
          : `${toolbarText}, everyone on this board sees this order. Change lane order`
        : `${laneSortAccessibleName(sort, options, pinnedCount)}${frozenTime ? `, order from ${frozenTime}` : ""}`}
      title={toolbar ? [toolbarText, rule].filter(Boolean).join(". ") : rule || undefined}
      onClick={() => setOpen((v) => !v)}
      className={menu
        ? `w-full flex items-center justify-between gap-1.5 h-8 [@media(pointer:coarse)]:min-h-11 max-[599px]:min-h-11 px-2.5 text-sm rounded border transition motion-reduce:transition-none ${focusRing} ${
          sort || mine ? "bg-primary-emphasis/20 border-primary-soft text-fg" : "bg-surface border-line-strong text-fg hover:border-line-emphasis"
        }`
        : toolbar
        ? `inline-flex items-center gap-1.5 h-8 [@media(pointer:coarse)]:min-h-11 px-2.5 text-sm rounded border max-w-[16rem] shrink-0 transition motion-reduce:transition-none ${focusRing} focus:ring-offset-1 focus:ring-offset-surface ${
          sort || mine ? "bg-primary-emphasis/20 border-primary-soft text-fg" : "bg-surface border-line-strong text-fg-secondary hover:border-line-emphasis"
        }`
        : `border rounded px-2 py-1 text-sm min-h-8 max-[599px]:min-h-11 max-[599px]:w-full max-[599px]:text-left shrink-0 transition ${focusRing} focus:ring-offset-1 focus:ring-offset-surface ${
          sort || mine ? "bg-primary-emphasis/20 border-primary-soft text-fg" : "bg-surface border-line-strong text-fg-secondary hover:border-line-emphasis"
        }`}
    >
      {menu ? (
        <>
          <span className="min-w-0 truncate">{summary.replace(/^Lanes: /, "")}</span>
          <svg aria-hidden="true" viewBox="0 0 12 12" className={`w-3 h-3 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 4.5l3 3 3-3" /></svg>
        </>
      ) : toolbar ? (
        <>
          {PeopleIcon}
          <span className="min-w-0 truncate">{toolbarText}</span>
          <svg aria-hidden="true" viewBox="0 0 12 12" className={`w-3 h-3 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 4.5l3 3 3-3" /></svg>
        </>
      ) : summary}
    </button>
  );
  const besideSpan = showBeside ? <span data-status-line="beside" className={`text-xs text-fg-secondary ${lineCls("beside")}`}>Everyone sees this order.</span> : null;
  const otherLines = (
    <>
      {mine && (
        <div data-status-line="myview" className={`flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary ${lineCls("myview")}`}>
          <span className="min-w-0">{ONLY_YOU}</span>
          <button type="button" aria-haspopup="dialog" className={linkButton} onClick={compare}>Compare with board order</button>
          <button type="button" aria-label="Reset to board order" className={linkButton} onClick={myViewAction(myView?.reset)}>
            <span className="max-[599px]:hidden">Reset to board order</span>
            <span aria-hidden="true" className="min-[600px]:hidden">Reset</span>
          </button>
        </div>
      )}
      {orderChange && (
        <div data-status-line="myview-order" className={`flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary ${lineCls("myview-order", "max-[599px]:sr-only")}`}>
          <span className="min-w-0">{orderChangeText}</span>
          <button type="button" aria-haspopup="dialog" className={`${linkButton} ${lineCls("myview-order")}`} onClick={() => { reachableTrigger(triggerRef.current)?.focus(); compare(); myView?.boardOrderSeen(); }}>See the new board order</button>
          <button type="button" className={`${linkButton} ${lineCls("myview-order")}`} onClick={myViewAction(myView?.boardOrderSeen)}>Dismiss</button>
        </div>
      )}
      {viewLine && (
        // #2711 — collapsed on a phone its text is clipped and its button removed, like the notice below.
        <div data-status-line="view" className={lineCls("view", "max-[599px]:sr-only max-[599px]:[&_button]:hidden")}>{viewLine}</div>
      )}
      {filterNotice && (
        // The text is announced by BoardView's live region; this is the visible copy.
        <div data-status-line="filter" className={`flex flex-wrap items-center gap-2 text-xs text-fg-secondary ${lineCls("filter")}`}>
          <span aria-hidden="true" className="min-w-0">{filterNotice.text}</span>
          <button type="button" className={linkButton} onClick={filterNotice.onEdit}>Edit lane filters</button>
          <button type="button" aria-label="Dismiss notice" onClick={filterNotice.onDismiss} className={`w-6 h-6 max-[599px]:w-11 max-[599px]:h-11 rounded hover:bg-surface-hover text-fg-tertiary hover:text-fg flex items-center justify-center shrink-0 ${focusRing}`}><span aria-hidden="true">×</span></button>
        </div>
      )}
      {noticeText && (
        // role=status: a fallback can appear with no user action (a field deleted while looking, a link).
        // Collapsed on a phone the text is clipped (sr-only), not removed, so it is still announced once;
        // its buttons are removed so focus never lands on something invisible.
        <div role="status" data-status-line="notice" className={`flex flex-wrap items-center gap-2 text-xs text-fg-secondary ${lineCls("notice", "max-[599px]:sr-only")}`} data-lane-order-notice>
          <span className="min-w-0">{noticeText}</span>
          {noticeChoose && <button type="button" className={`${linkButton} ${lineCls("notice")}`} onClick={chooseAnother}>Choose another field</button>}
          {noticeDismiss && <button type="button" className={`${linkButton} ${lineCls("notice")}`} onClick={dismissNotice}>Dismiss</button>}
        </div>
      )}
      {liveLines.map(([key, n]) => (
        // #2700 — live messages. Announced once per batch by the live region below, so this copy is not a
        // live region; hovering or focusing it holds the re-sorted message and its tags.
        <div
          key={key}
          data-status-line={key}
          data-live-lane-notice={key}
          className={`flex flex-wrap items-center gap-2 text-xs text-fg-secondary ${lineCls(key)}`}
          onMouseEnter={key === "live" ? () => live?.setNoticeHeld(true) : undefined}
          onMouseLeave={key === "live" ? () => live?.setNoticeHeld(false) : undefined}
          onFocus={key === "live" ? () => live?.setNoticeHeld(true) : undefined}
          onBlur={key === "live" ? () => live?.setNoticeHeld(false) : undefined}
        >
          <span className="min-w-0">{n.text}</span>
          {n.actions.map((a) => (
            <button key={a.label} type="button" className={linkButton} onClick={(e) => { pressedLiveAction.current = e.currentTarget; a.run(); }}>{a.label}</button>
          ))}
        </div>
      ))}
      {loadFailed && <MyViewFailure line="myview-load" text={notLoaded} count={myView.loadFailures} busy={myView.retrying} ready={lateView} buttonClass={lineCls("myview-load")} onFocus={(e) => { pressedMyView.current = e.currentTarget; }} onBlur={(e) => forgetIfStillThere(e.currentTarget)} className={lineCls("myview-load", "max-[599px]:sr-only")} onRetry={myViewAction(lateView ? myView.applyLate : myView.retryLoad)} />}
      {unsaved && <MyViewFailure line="myview-save" text={NOT_SAVED} count={myView!.saveFailures} buttonClass={lineCls("myview-save")} className={lineCls("myview-save", "max-[599px]:sr-only")} onRetry={myViewAction(myView?.retrySave)} />}
    </>
  );
  // Phones show one status line; "N more" reveals the rest (#2702). In the toolbar and the Lanes menu (#3124) the lines
  // render into `statusHost`, so the button goes there with them: beside the hidden menu trigger it could never be reached.
  const moreButton = extraLines > 0 ? (
    <button
      ref={moreRef}
      type="button"
      data-status-more
      aria-expanded={linesOpen}
      aria-label={linesOpen ? `Show less: hide ${extraLines} status ${extraLines === 1 ? "message" : "messages"}` : `${extraLines} more status ${extraLines === 1 ? "message" : "messages"}`}
      onFocus={() => { moreHadFocus.current = true; }}
      onBlur={() => { moreHadFocus.current = false; }}
      onClick={() => setLinesOpen((v) => !v)}
      className={`min-[600px]:hidden self-start text-xs text-fg-secondary underline underline-offset-2 px-2 min-h-11 rounded ${focusRing}`}
    >
      <span aria-hidden="true">{linesOpen ? "Show less" : `${extraLines} more`}</span>
    </button>
  ) : null;
  const announcers = (
    <>
      {/* Mounted whenever live re-sorting is on the board, so each live batch is announced once (#2700). */}
      {live && <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-live-lane-announcer>{live.announcement}</div>}
      {/* Always mounted so "sorted" / "cleared" / pin / move results are announced reliably. Opening the status panel announces nothing. */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{message}</div>
    </>
  );
  const hasStatus = !!(viewLine || filterNotice || noticeText || liveLines.length > 0 || mine || loadFailed || unsaved);

  return (
    <div ref={rootRef} data-lane-order data-variant={variant} className={menu ? "relative flex flex-col" : toolbar ? "relative inline-flex shrink-0" : "relative flex flex-col gap-1 px-3 py-1.5 bg-surface border-b border-line shrink-0"}>
      {toolbar ? (
        <>
          {triggerEl}
          {statusHost && hasStatus && createPortal(
            <div data-lane-order-status className="pt-0.5 flex flex-col gap-1 text-xs text-fg-secondary">
              {otherLines}
              {moreButton}
            </div>,
            statusHost,
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {triggerEl}
            {besideSpan}
          </div>
          {otherLines}
        </>
      )}
      {!toolbar && moreButton}
      {/* Not inside the closed Lanes menu: that is `hidden`, where a live region says nothing (#2705). Not in
          `statusHost` either, which takes no room only while it is empty. While this popover is open the menu is too,
          and on a phone it is `aria-modal`, so the region must be inside it. */}
      {menu && !open ? createPortal(announcers, document.body) : announcers}
      {/* Outside this element: the closed Lanes menu around it is `hidden`, and so would the dialog be. */}
      {comparing && mine && createPortal(
        <CompareLaneOrderDialog
          mine={live?.displayed ?? state.ordered}
          board={lanes}
          onReset={() => { setComparing(false); myView?.reset(); }}
          onClose={() => setComparing(false)}
          restoreFocusTo={() => reachableTrigger(triggerRef.current)}
        />,
        document.body,
      )}
      {open && <div aria-hidden="true" data-lane-order-scrim className="min-[600px]:hidden fixed inset-0 z-40 bg-backdrop/60" onClick={() => close(true)} />}
      {open && (
        <div
          ref={panelRef}
          id={popoverId}
          role="dialog"
          aria-modal={isPhone || undefined}
          data-shortcut-scope="popover"
          data-variant={isPhone ? "sheet" : "popover"}
          tabIndex={-1}
          aria-labelledby={`${popoverId}-title`}
          aria-describedby={toolbar ? `${popoverId}-note` : undefined}
          // Inside the Lanes menu (#3124) the order opens in flow, so the menu scrolls to it: an absolute popover hung
          // off a fixed panel ran past the bottom of the viewport where nothing could scroll it into view.
          className={`${menu ? "relative w-full" : `absolute ${toolbar ? "left-0 w-80" : "left-3 w-80"} top-full z-40`} mt-1 max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto rounded-lg border border-line bg-surface shadow-lg p-3 flex flex-col gap-3 text-sm max-[599px]:fixed max-[599px]:inset-x-0 max-[599px]:bottom-0 max-[599px]:top-auto max-[599px]:left-0 max-[599px]:mt-0 max-[599px]:w-auto max-[599px]:max-w-none max-[599px]:max-h-[85dvh] max-[599px]:z-50 max-[599px]:rounded-b-none max-[599px]:p-0 max-[599px]:gap-0 max-[599px]:overflow-hidden max-[599px]:pb-[env(safe-area-inset-bottom)]`}
        >
          <div className="flex flex-col gap-3 min-[600px]:contents max-[599px]:flex-1 max-[599px]:min-h-0 relative max-[599px]:overflow-y-auto max-[599px]:p-3">
          {/* Grab area: swipe down here to dismiss on a phone. Not on the scrolling body below. */}
          <div data-sheet-grab className="max-[599px]:sticky max-[599px]:top-0 max-[599px]:z-10 max-[599px]:bg-surface max-[599px]:-mx-3 max-[599px]:-mt-3 max-[599px]:px-3 max-[599px]:touch-pan-x" {...swipe}>
            {/* #3124 ux-review: a phone sheet's top is the shared PhoneSheetHeader (handle, title, 44px Close). */}
            {isPhone
              ? <PhoneSheetHeader titleId={`${popoverId}-title`} title="Lane order" onClose={() => close(true)} />
              : <h2 id={`${popoverId}-title`} className="text-sm font-semibold text-fg">Lane order</h2>}
          </div>
          {myView && mode !== "reorder" && (
            <ScopeSwitch
              mine={!!mine}
              blocked={myView.status === "ready" ? null : notLoaded}
              onChange={(on) => { if (on) myView.justForMe(shownIds()); else apply(null); }}
            />
          )}
          {/* #2926 — the "applies to everyone" warning opens the menu, visible text, never a tooltip. */}
          {toolbar && (
            <p id={`${popoverId}-note`} data-lane-order-note className="flex items-start gap-2 rounded bg-sunken px-2 py-1.5 text-xs text-fg-secondary">
              {PeopleIcon}
              <span>{mine ? MINE_HELP : sort ? "Only you see this sort. It is not saved as the board order." : "Everyone on this board sees this order."}</span>
            </p>
          )}
          {mode === "reorder" ? (
            <ReorderList lanes={listLanes} mine={!!mine} help={mine && !toolbar ? MINE_HELP : null} memberCount={memberCount} lastMoved={lastMoved} onMove={move} onBack={() => { setMode("sort"); setLastMoved(null); setUndoMove(null); }} />
          ) : (<>
          {!(mine && toolbar) && <p className="text-xs text-fg-secondary">
            {mine
              ? MINE_HELP
              : sort
              ? "Only you see this sort. It stays on when you reload. The board order stays the same for everyone."
              : "This is the board order. Everyone sees it. Pick a field to sort your own view."}
          </p>}
          <SortFieldPicker
            options={options}
            selected={sort?.key ?? null}
            emptyKeys={emptyKeys}
            mine={!!mine}
            onSelect={(key) => key === null && mine ? chooseMyOrder() : apply(key === null ? null : { ...(sort ?? newLaneSort(key)), key, reverse: false, thenBy: sort?.thenBy === key ? null : sort?.thenBy ?? null })}
          />
          {sort && main && (
            <>
              <fieldset className="flex flex-col gap-1">
                <legend className="text-xs font-medium text-fg-secondary mb-1">Direction</legend>
                {main.directions.map((label, i) => (
                  <label key={label} className="flex items-center gap-2 min-h-8 max-[599px]:min-h-11 text-fg">
                    <input type="radio" name={`${popoverId}-dir`} className={`accent-primary ${focusRing}`} checked={sort.reverse === (i === 1)} onChange={() => apply({ ...sort, reverse: i === 1 })} />
                    <span className="min-w-0">{label}</span>
                  </label>
                ))}
              </fieldset>
              <div>
                <span aria-hidden="true" className="block text-xs font-medium text-fg-secondary mb-1">Then by</span>
                <SingleSelectDropdown<string>
                  label="Then by"
                  ariaLabel="Then by"
                  className="w-full"
                  escapePriority={26}
                  options={[{ value: NOTHING, label: "Nothing (board order)" }, ...options.filter((o) => o.key !== sort.key).map((o) => ({ value: o.key, label: o.label, group: o.group }))]}
                  selected={sort.thenBy ?? NOTHING}
                  onChange={(v) => apply({ ...sort, thenBy: !v || v === NOTHING ? null : v })}
                />
              </div>
              {!main.alwaysHasValue && (
                <fieldset className="flex flex-col gap-1">
                  <legend className="text-xs font-medium text-fg-secondary mb-1">Lanes with no value:</legend>
                  <div className="flex gap-4">
                    {(["Last", "First"] as const).map((label) => (
                      <label key={label} className="flex items-center gap-2 min-h-8 max-[599px]:min-h-11 text-fg">
                        <input type="radio" name={`${popoverId}-empty`} className={`accent-primary ${focusRing}`} checked={sort.emptyFirst === (label === "First")} onChange={() => apply({ ...sort, emptyFirst: label === "First" })} />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <PinControls lanes={lanes} pins={sort.pins} onToggle={togglePin} />
              {live && (
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-col gap-0.5">
                    <span id={`${popoverId}-live`} className="text-sm text-fg">Keep sorted as things change</span>
                    <span id={`${popoverId}-live-help`} className="text-xs text-fg-secondary">
                      {live.keepSorted ? "Lanes move when cards or fields change." : "The order stays put until you sort again."}
                    </span>
                  </div>
                  <Toggle checked={live.keepSorted} onChange={live.setKeepSorted} aria-labelledby={`${popoverId}-live`} aria-describedby={`${popoverId}-live-help`} data-testid="keep-sorted-toggle" />
                </div>
              )}
            </>
          )}
          {canReorder && (
            <>
              <button type="button" data-reorder-lanes aria-disabled={reorderBlocked || undefined} aria-describedby={reorderBlocked ? `${popoverId}-reorder-why` : undefined} className={`min-[600px]:hidden ${buttonClasses("secondary")} max-[599px]:min-h-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent`} onClick={startReorder}>Reorder lanes</button>
              {reorderBlocked && <p id={`${popoverId}-reorder-why`} className="min-[600px]:hidden text-xs text-fg-secondary">Turn off your sort to reorder lanes.</p>}
            </>
          )}
          </>)}
          </div>
          <div className={`flex items-center justify-between gap-2 border-t border-line pt-2 max-[599px]:p-3 max-[599px]:bg-surface max-[599px]:shrink-0 ${canSave ? "max-[599px]:flex-col max-[599px]:items-stretch" : ""}`}>
            {mode === "reorder"
              ? <button type="button" aria-disabled={!undoMove || undefined} className={`${buttonClasses("quiet")} max-[599px]:min-h-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent`} onClick={undo}>Undo</button>
              : mine ? <span className="min-w-0 flex-1 text-xs text-fg-tertiary">{unsaved ? NOT_SAVED : "Saved to My view automatically."}</span>
              : !isAdmin ? <span className="min-w-0 flex-1 text-xs text-fg-tertiary">Only board admins can change the board order for everyone.</span> : <span className="max-[599px]:hidden" />}
            <div className="flex items-center gap-2 max-[599px]:flex-col max-[599px]:items-stretch">
              {/* Desktop: Done, then Save. Phone: Save stacked above Done (canvas screens 3 and 8). The DOM order is the
                  drawn order in both, so Tab follows the eye (WCAG 2.4.3, #2861): no CSS `order-*` here. */}
              {isPhone && saveButton}
              <button type="button" className={`${buttonClasses("quiet")} max-[599px]:min-h-11 shrink-0`} onClick={() => close(true)}>Done</button>
              {!isPhone && saveButton}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * "Who sees this order" (#2705): My view, or the board order with Phase A's unsaved sorts. While My view has not
 * loaded it stays reachable and says why it cannot be turned on: saving now would replace a record nobody has seen.
 */
function ScopeSwitch({ mine, blocked, onChange }: { mine: boolean; blocked: string | null; onChange: (mine: boolean) => void }) {
  const id = useId();
  const segment = (value: boolean, text: string) => {
    const on = mine === value;
    const off = value && !!blocked;
    return (
      <button
        type="button"
        aria-pressed={on}
        aria-disabled={off || undefined}
        aria-describedby={off ? `${id}-why` : undefined}
        onClick={() => { if (!on && !off) onChange(value); }}
        className={`flex-1 basis-0 inline-flex items-center justify-center gap-1 min-h-9 max-[599px]:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2 text-sm transition motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed ${value ? "border-r border-line-strong" : ""} ${
          on ? "bg-primary-emphasis/20 text-info-on-tint font-semibold" : "text-fg-secondary font-normal hover:text-fg hover:bg-surface-hover"
        }`}
      >
        {on && <ActiveMark active />}
        {text}
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="text-xs font-medium text-fg-secondary">Who sees this order</span>
      <div role="group" aria-labelledby={id} data-lane-order-scope className="flex rounded overflow-hidden border border-line-strong">
        {segment(true, "Just for me")}
        {segment(false, "Board order")}
      </div>
      {blocked && <span id={`${id}-why`} className="text-xs text-fg-secondary">{blocked}</span>}
    </div>
  );
}

/**
 * My view did not load or save (#2705). Keyed by `count`, so a retry that fails again is said again.
 * `ready`: it loaded too late instead (#3589). Not an error, and the same button applies it, so focus stays on it.
 */
function MyViewFailure({ line, text, count, busy = false, ready = false, className, buttonClass, onRetry, onFocus, onBlur }: { line: string; text: string; count: number; busy?: boolean; ready?: boolean; buttonClass: string; onFocus?: (e: ReactFocusEvent<HTMLButtonElement>) => void; onBlur?: (e: ReactFocusEvent<HTMLButtonElement>) => void; className: string; onRetry: (e: ReactMouseEvent<HTMLButtonElement>) => void }) {
  return (
    <div data-status-line={line} className={`flex flex-wrap items-center gap-x-2 text-xs ${className}`}>
      <span role="alert" className={`min-w-0 ${ready ? "text-fg-secondary" : "text-danger"}`}><span key={`${count}-${ready}`}>{text}</span></span>
      {/* aria-disabled, not disabled: focus stays on the button while it runs. */}
      <button type="button" aria-busy={busy || undefined} aria-disabled={busy || undefined} className={`${linkButton} aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:no-underline ${buttonClass}`} onFocus={onFocus} onBlur={onBlur} onClick={(e) => { if (!busy) onRetry(e); }}>{busy ? "Retrying…" : ready ? "Apply my view" : "Try again"}</button>
    </div>
  );
}

/** The phone alternative to dragging a lane: one Move up and one Move down button per lane (#2702). */
function ReorderList({ lanes, mine, help, memberCount, lastMoved, onMove, onBack }: {
  lanes: readonly Swimlane[];
  /** The lanes are in My view's order, and moving one changes only that (#2705). */
  mine: boolean;
  /** My view's helper sentence, where the popover does not show it above. */
  help: string | null;
  memberCount?: number;
  lastMoved: number | null;
  onMove: (index: number, delta: -1 | 1) => void;
  onBack: () => void;
}) {
  const uid = useId().replace(/:/g, "");
  const who = memberCount && memberCount > 0 ? `all ${memberCount} members` : "everyone";
  const btn = `min-h-11 min-w-11 px-3 rounded border border-line-strong text-sm text-fg hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent ${focusRing}`;
  return (
    <>
      <button type="button" data-reorder-back className={`${buttonClasses("quiet")} max-[599px]:min-h-11 self-start`} onClick={onBack}>Back to lane order</button>
      <span id={`${uid}-first`} className="sr-only">Already first</span>
      <span id={`${uid}-last`} className="sr-only">Already last</span>
      {(!mine || help) && <p className="text-xs text-fg-secondary">{mine ? help : `This is the board order. Moving a lane changes it for ${who}.`}</p>}
      <ul className="flex flex-col gap-1" aria-label={mine ? "Lanes in your view" : "Lanes in board order"}>
        {lanes.map((l, i) => {
          const first = i === 0;
          const last = i === lanes.length - 1;
          return (
            <li key={l.id} data-lane-id={l.id} data-moved={lastMoved === l.id || undefined} className={`flex items-center gap-2 rounded border px-2 ${lastMoved === l.id ? "border-primary-soft ring-1 ring-primary-emphasis" : "border-line"}`}>
              <span className="min-w-0 flex-1 break-words text-fg">{l.name}</span>
              <button type="button" data-move="up" aria-disabled={first || undefined} aria-describedby={first ? `${uid}-first` : undefined} aria-label={`Move ${l.name} up`} className={btn} onClick={() => { if (!first) onMove(i, -1); }}><span aria-hidden="true">↑</span></button>
              <button type="button" data-move="down" aria-disabled={last || undefined} aria-describedby={last ? `${uid}-last` : undefined} aria-label={`Move ${l.name} down`} className={btn} onClick={() => { if (!last) onMove(i, 1); }}><span aria-hidden="true">↓</span></button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function SortFieldPicker({ options, selected, emptyKeys, mine, onSelect }: {
  options: readonly LaneSortOption[];
  selected: string | null;
  emptyKeys: ReadonlySet<string>;
  /** My view is on (#2705): "no sort" is the order made by hand, not the board order. */
  mine: boolean;
  onSelect: (key: string | null) => void;
}) {
  const id = useId().replace(/:/g, "");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const searchable = options.length > LANE_SORT_PLAIN_LIST_MAX;
  const all = useMemo(() => [
    mine ? { key: BOARD_ORDER, label: "My order", group: "Lane" as const, hint: undefined } : { key: BOARD_ORDER, label: "Board order", group: "Lane" as const, hint: "Set by board admins" },
    ...options.map((o) => ({ key: o.key, label: o.label, group: o.group, hint: emptyKeys.has(o.key) ? "No values yet" : undefined })),
  ], [options, emptyKeys, mine]);
  const q = query.trim().toLocaleLowerCase();
  const matches = q ? all.filter((o) => o.label.toLocaleLowerCase().includes(q)) : all;
  const groups = (["Lane", "Custom fields", "Computed"] as const).map((g) => ({ g, items: matches.filter((m) => m.group === g) })).filter((x) => x.items.length);
  const flat = groups.flatMap((x) => x.items);
  const current = selected ?? BOARD_ORDER;
  const choose = (key: string) => onSelect(key === BOARD_ORDER ? null : key);

  // Phones get a native select with the three groups (#2702); sm and up keep the list or the searchable picker below.
  // Both render and the breakpoint picks one, so there is no JS width check.
  const phoneSelect = (
    <div className="min-[600px]:hidden flex flex-col gap-1">
      <label htmlFor={`${id}-native`} className={SECTION_LABEL}>Sort lanes by</label>
      <select
        id={`${id}-native`}
        data-sort-field-select
        value={current}
        onChange={(e) => choose(e.target.value)}
        className={`bg-surface border border-line-strong rounded px-2 py-1 text-sm min-h-11 text-fg ${focusRing}`}
      >
        {(["Lane", "Custom fields", "Computed"] as const).map((g) => {
          const items = all.filter((o) => o.group === g);
          return items.length ? (
            <optgroup key={g} label={g}>
              {items.map((o) => <option key={o.key} value={o.key}>{o.hint && o.key !== BOARD_ORDER ? `${o.label} (${o.hint})` : o.label}</option>)}
            </optgroup>
          ) : null;
        })}
      </select>
    </div>
  );

  if (!searchable) {
    return (<>
      {phoneSelect}
      <fieldset className="max-[599px]:hidden flex flex-col gap-1">
        <legend className={`mb-1 ${SECTION_LABEL}`}>Sort lanes by</legend>
        {groups.map(({ g, items }) => (
          <div key={g} role="group" aria-label={g} className="flex flex-col">
            <span aria-hidden="true" className="text-xs uppercase tracking-wide text-fg-tertiary mt-1">{g}</span>
            {items.map((o) => (
              <label key={o.key} className="flex items-center gap-2 min-h-8 max-[599px]:min-h-11 text-fg">
                <input type="radio" name={`${id}-field`} className={`accent-primary ${focusRing}`} checked={current === o.key} onChange={() => choose(o.key)} />
                <span className="min-w-0">{o.label}</span>
                {o.hint && <span className="text-xs text-fg-tertiary">{o.hint}</span>}
              </label>
            ))}
          </div>
        ))}
      </fieldset>
    </>);
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(flat.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && flat[active]) { e.preventDefault(); choose(flat[active].key); }
  };
  const activeKey = flat[Math.min(active, flat.length - 1)]?.key;
  return (<>
    {phoneSelect}
    <div className="max-[599px]:hidden flex flex-col gap-1">
      <label htmlFor={`${id}-search`} className={SECTION_LABEL}>Sort lanes by</label>
      <input
        id={`${id}-search`}
        type="search"
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-activedescendant={activeKey ? `${id}-opt-${activeKey}` : undefined}
        aria-describedby={`${id}-result`}
        placeholder="Find a field"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={onKey}
        className={`bg-surface border border-line-strong rounded px-2 py-1 text-sm placeholder-fg-muted min-h-8 max-[599px]:min-h-11 ${focusRing}`}
      />
      <span id={`${id}-result`} role="status" className="text-xs text-fg-tertiary">
        {q && flat.length > 0 ? `${flat.length} of ${all.length} fields match "${query.trim()}". Arrow keys to move, Enter to choose.` : ""}
      </span>
      {q && flat.length === 0 ? (
        <div className="flex items-center gap-2 text-xs text-fg-secondary">
          <span className="min-w-0">{`No field matches "${query.trim()}".`}</span>
          <button type="button" className={linkButton} onClick={() => { setQuery(""); setActive(0); }}>Clear search</button>
        </div>
      ) : (
        <div id={`${id}-list`} role="listbox" aria-label="Sort lanes by" className="flex flex-col max-h-56 relative overflow-y-auto">
          {groups.map(({ g, items }) => (
            <div key={g} role="group" aria-label={g}>
              <span aria-hidden="true" className="block text-xs uppercase tracking-wide text-fg-tertiary mt-1">{g}</span>
              {items.map((o) => (
                <div
                  key={o.key}
                  id={`${id}-opt-${o.key}`}
                  role="option"
                  aria-selected={current === o.key}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o.key)}
                  // Focus stays in the search box, so this seldom fires; it mirrors the click for the Sonar S1082 rule and any AT that targets the option.
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(o.key); } }}
                  className={`flex items-center gap-2 px-2 min-h-8 max-[599px]:min-h-11 rounded cursor-pointer hover:bg-surface-hover ${o.key === activeKey ? "bg-surface-hover ring-1 ring-primary-emphasis" : ""} ${current === o.key ? "font-medium text-fg" : "text-fg-secondary"}`}
                >
                  <span aria-hidden="true" className="w-3">{current === o.key ? <CheckIcon size={12} /> : null}</span>
                  <span className="min-w-0">{o.label}</span>
                  {current === o.key && <span className="sr-only">, selected</span>}
                  {o.hint && <span className="text-xs text-fg-tertiary">{o.hint}</span>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  </>);
}

function PinControls({ lanes, pins, onToggle }: { lanes: readonly Swimlane[]; pins: readonly number[]; onToggle: (lane: Swimlane) => void }) {
  const pinSet = new Set(pins);
  const pinned = lanes.filter((l) => pinSet.has(l.id));
  const heading = `Pinned to the top (${pinned.length})`;
  const list = (
    <div role="group" aria-label={heading} className={`flex flex-col gap-1 ${lanes.length <= LANE_PIN_CHIPS_MAX ? "min-[600px]:hidden" : ""}`}>
      <span aria-hidden="true" className={`block ${SECTION_LABEL}`}>{heading}</span>
      {pinned.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {pinned.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-2 text-fg">
              <span className="flex-1 min-w-[8ch] break-words">{l.name}</span>
              {/* #2883: the name is beside the button, so only the accessible name repeats it. */}
              <button type="button" className={linkButton} aria-label={`Unpin ${l.name}`} onClick={() => onToggle(l)}>Unpin</button>
            </li>
          ))}
        </ul>
      )}
      <SingleSelectDropdown<number>
        label="Pin a lane"
        className="w-full"
        escapePriority={26}
        options={lanes.filter((l) => !pinSet.has(l.id)).map((l) => ({ value: l.id, label: l.name }))}
        selected={null}
        onChange={(v) => { const lane = lanes.find((l) => l.id === v); if (lane) onToggle(lane); }}
      />
    </div>
  );
  // Chips from sm up, the list below it: both render and the breakpoint picks one (no JS width check).
  if (lanes.length <= LANE_PIN_CHIPS_MAX) {
    return (<>
      <div role="group" aria-label={heading} className="max-[599px]:hidden">
        <span aria-hidden="true" className={`block mb-1 ${SECTION_LABEL}`}>{heading}</span>
        <div className="flex flex-wrap gap-1.5">
          {lanes.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={pinSet.has(l.id)}
              onClick={() => onToggle(l)}
              className={`inline-flex max-w-full items-center justify-center gap-1 text-xs rounded-full border ${segmentPadding(pinSet.has(l.id), "px-2")} py-0.5 min-h-6 max-[599px]:min-h-11 ${focusRing} ${pinSet.has(l.id) ? "border-primary-soft bg-primary-emphasis/20 text-fg" : "border-line-strong text-fg-secondary hover:border-line-emphasis"}`}
            >
              {pinSet.has(l.id) && <ActiveMark active />}<span className="min-w-0 break-words">{l.name}</span>
            </button>
          ))}
        </div>
      </div>
      {list}
    </>);
  }
  return list;
}

/**
 * What a lane band adds while a sort is on (#2698): the value it is sorted on
 * (only for keys the band does not already show), a "Pinned" tag, and the
 * pin button. Rendered by SwimlaneRow through its `sortBand` slot, so the band
 * goes back to exactly what it was the moment the sort is cleared.
 */
/** A live tag on a lane band (#2700): "Moved up 3", "Changed", "Would move down 1". Text, never color alone. */
export function LaneLiveTag({ text, outlined }: { text: string; outlined?: boolean }) {
  return (
    <span data-lane-live-tag className={`text-xs font-semibold text-fg rounded-full px-2 py-0.5 whitespace-nowrap ${outlined ? "border border-primary-soft bg-primary-emphasis/20" : "border border-line-strong"}`}>
      {text}
    </span>
  );
}

/**
 * The no-value group's label above the lanes with no value (#2714): "No priority (2) · shown last".
 * Plain text and a rule, never color alone; it labels the group and is not a control.
 */
export function LaneNoValueDivider({ label }: { label: string }) {
  return (
    <div className="sticky left-4 mx-4 mt-3 mb-1 flex items-center gap-3 text-xs font-semibold text-fg-secondary" data-testid="lane-no-value-divider" style={{ maxWidth: BAND_MAX_WIDTH }}>
      <span className="min-w-0 break-words">{label}</span>
      <span aria-hidden="true" className="flex-1 border-t border-line" />
    </div>
  );
}

export function LaneSortBandSlot({ lane, value, pinned, onTogglePin, liveTag, outlined, position, meter, overLimit }: {
  lane: Swimlane;
  value: string | null;
  /** #2714 — a collapsed band's place in this view (never a stored position). */
  position?: { n: number; total: number };
  /** #2714 — a collapsed band sorted by WIP usage: the lane's count against its limit. */
  meter?: { count: number; limit: number };
  /** #2714 — `value` is a WIP count over its limit: said to screen readers, the visible text is unchanged. */
  overLimit?: boolean;
  pinned: boolean;
  onTogglePin: () => void;
  liveTag?: string;
  outlined?: boolean;
}) {
  return (
    <span className="flex items-center gap-2 shrink-0" data-testid="lane-sort-band">
      {position && (
        <span className="text-xs font-semibold text-fg-secondary tabular-nums whitespace-nowrap" data-testid="lane-sort-position">
          <span aria-hidden="true">{position.n}</span>
          <span className="sr-only">Lane {position.n} of {position.total} in this view</span>
        </span>
      )}
      {meter && (
        <span
          role="meter"
          aria-label={`WIP in ${lane.name}`}
          aria-valuemin={0}
          aria-valuemax={meter.limit}
          aria-valuenow={Math.min(meter.count, meter.limit)}
          aria-valuetext={`${meter.count} of limit ${meter.limit}${meter.count > meter.limit ? ", over limit" : ""}`}
          className="w-12 h-[3px] rounded-full bg-surface-active overflow-hidden"
          data-testid="lane-sort-meter"
        >
          <span className={`block h-full rounded-full ${meter.count > meter.limit ? "bg-warning" : "bg-primary-emphasis"}`} style={{ width: `${Math.min(100, (meter.count / meter.limit) * 100)}%` }} />
        </span>
      )}
      {liveTag && <LaneLiveTag text={liveTag} outlined={outlined} />}
      {pinned && <span className="text-xs font-semibold text-fg-secondary bg-surface-hover rounded-full px-2 py-0.5">Pinned</span>}
      {value && <span className="text-sm font-semibold text-fg whitespace-nowrap tabular-nums" data-testid="lane-sort-value">{value}{overLimit && <span className="sr-only">, over limit</span>}</span>}
      <button
        type="button"
        aria-label={pinned ? `Unpin ${lane.name}` : `Pin ${lane.name} to the top`}
        title={pinned ? `Unpin ${lane.name}` : `Pin ${lane.name} to the top`}
        onClick={(e) => { e.stopPropagation(); onTogglePin(); }}
        className={`w-6 h-6 max-[599px]:w-11 max-[599px]:h-11 rounded flex items-center justify-center text-fg-tertiary hover:text-fg hover:bg-surface-hover ${focusRing}`}
      >
        <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 16 16" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
          <path d="M6 2h4l-.5 4 2.5 2.5V10H4V8.5L6.5 6z M8 10v4" />
        </svg>
      </button>
    </span>
  );
}

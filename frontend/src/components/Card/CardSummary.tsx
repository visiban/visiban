import { useCallback, useId, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useResolvedCardSections } from "../Board/cardSections";
import { cardSubColumnIndex, currentStopIndex, movesBackWithinColumn, moveStopKey, moveStops, stageSubColumns } from "../../utils/stages";
import { OUTSIDE_MOVE_EVENT } from "../../utils/outsideMove";
import { updateCard } from "../../api/cards";
import CustomFieldQuickEditPopover from "./CustomFieldQuickEditPopover";
import { useToast } from "../../contexts/useToast";
import { useMountedRef } from "../../hooks/useMountedRef";
import { lateSaveFailureToast } from "../../utils/fieldSaveFailure";
import { mergeMultiSelect } from "../../utils/customFieldValue";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import SelectDropdown from "../Common/SelectDropdown";
import { BOARD_SCROLL_SELECTOR, classifyTransition, findBoardCardElement, useCardSheetPlacement, type SheetPlacement } from "../../hooks/useCardSheetPlacement";
import { useCardSheetDockedPref } from "../../hooks/useCardSheetDockedPref";
import { claimDeparture, departSheet, dropOwnDeparture, playTransition } from "./cardSheetMotion";
import CardSheetDockToggle from "./CardSheetDockToggle";
import type { BoardFull, Card, CustomFieldDefinition } from "../../types";
import { formatDateStr, formatRelativeTime } from "../../utils/date";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";
import { isOverdue } from "../../utils/cardUrgency";
import { failureReason, isLimitFailure } from "../../utils/moveFailure";
import { canOverride, overrideEligibility, overrideHint, overrideLabel } from "../../utils/forceOverride";
import GateReasonField from "./GateReasonField";
import OverrideReasonForm from "../Board/OverrideReasonForm";
import type { EntryFillTarget } from "../Board/entryResolve";
import { sendFromMoveForm } from "../../utils/refusalOrigin";
import { entryNeedsLine, entryNextStep, entryRefusal, isHardLimit, limitBlockedMessage, limitCounts, limitNextStep, limitRefusal, type LimitRefusal } from "../Board/moveBlockedMessages";
import type { MoveOutcome } from "../../hooks/useBoard";
import {
  buildFieldRows,
  buildStatusStrip,
  getCardTrackStates,
  pinnedNote,
} from "../../utils/cardPeek";
import PeekDimensionsRow from "./PeekDimensionsRow";
import CardChildrenRollup from "./CardChildrenRollup";
import { peekDimensions } from "../../utils/dimensionPanel";
import { todayInTimezone } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";
import CustomFieldValueDisplay from "./CustomFieldValueDisplay";
import { usePeople } from "../../contexts/PeopleContext";
import { formatCustomFieldValue } from "../../utils/customFieldValue";
import { colorChipStyle } from "../../utils/colorContrast";
import Avatar from "../Common/Avatar";
import { activeDueDate } from "../../utils/plannedFields";
import { agingReference } from "../../utils/agingTint";
import { isWaiting, waitingLine, waitingOn } from "../../utils/cardWaiting";
import { markCardSheetKey } from "../../utils/keyboard";
import { canEditCardContent, canModifyOthersContentInDemo } from "../../utils/cardContentAccess";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";
import { CheckIcon } from "../Common/StatusIcons";
import MoveRefusalNote from "./MoveRefusalNote";
import CardParentPath from "./CardParentPath";
import LockGlyph from "./LockGlyph";
import { LINKED_CARD_HIDDEN } from "./cardParent";
import { forecastChipLabel, moveRefusalsFor } from "../../utils/dropForecast";
import { columnRulesById } from "../../utils/columnRulesLine";

const OUTSIDE_CONTROL_SELECTOR = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="tab"], [role="link"], [role="menuitem"]';

interface Props {
  card: Card;
  board: BoardFull;
  canEdit: boolean;
  onClose: () => void;
  /** Hands the card to the full card detail sheet. */
  onOpenCard: (card: Card) => void;
  /**
   * "Fill in" on an entry refusal (#2571): opens the board's EntryResolveDialog for the refused target
   * column, which lists every unmet item and sends the move again. Omitted, Fill in opens the card.
   */
  onEntryFillIn?: (target: EntryFillTarget) => void;
  onMoveCard: (
    cardId: number,
    columnId: number,
    swimlaneId: number,
    position: number,
    /** The target sub-column on a gated stage (#2278); omitted on a plain column. */
    gatesPassed?: number,
    /** Why the card goes back a sub-column (#1102). */
    gateReason?: string,
  ) => Promise<{ ok?: boolean; error?: unknown } | void>;
  /**
   * Admin override for a soft-limit refusal (useBoard.forceMoveCardTo). The
   * Move-blocked toast's override sits outside this sheet's focus trap, so the
   * sheet offers it itself, as CardDetail's Move popover does (#1772). Omitted:
   * no override is shown.
   */
  onForceMoveCard?: (cardId: number, columnId: number, swimlaneId: number, position: number, gatesPassed?: number, reason?: string) => Promise<MoveOutcome>;
  /** Decides who is offered the assignee override (#1923). */
  currentUserId?: number | null;
  /**
   * The card's place in its cell (#2277). Given, the sheet offers Move earlier /
   * Move later: the phone has no drag, and on the grid a reorder is one. Each
   * calls onMoveCard with the same cell and the raw slot `cellOrderOf` gives
   * (`earlier` / `later`; `null` disables that button).
   */
  cellOrder?: { index: number; count: number; earlier: number | null; later: number | null };
  /** The board is offline (#2325): Move and the reorder steps are disabled, with the reason in text. */
  movesPaused?: boolean;
  userDateFormat?: string;
  userTimezone?: string;
  /** A pinned field edited in place hands the updated card back (the board merges it). */
  onCardUpdated?: (card: Card) => void;
}

/** The peek's width; the card detail sheet is 540px. */
export const PEEK_WIDTH = 400;

/**
 * The editable summary (#2892, was the peek sheet #2273): a 400px side sheet beside the card's column with
 * the card's status, every field, so a
 * card can be read without leaving the board. It floats; it never resizes the
 * grid. Pinned fields of every type edit in place (a checkbox as a switch, the others in a draft popover, #2921); Move to… moves it; the full card detail sheet does the rest. Per-column time lives on the opened card (`CardTimePerStage`, in its Progress section) and history on its Comments and history tab.
 *
 * Placement, the Dock to edge toggle and its persisted preference, the notch
 * and the transitions are the card detail sheet's, not a second rule (#2507,
 * frontend/CLAUDE.md § Card detail sheet placement); only the width differs.
 *
 * Focus and Escape follow the card detail sheet (frontend/CLAUDE.md § Card
 * detail sheet placement): focus goes to Open card on open (#2358), and on close returns to
 * the opener, else the card's face, else the board region.
 */
export default function CardSummary({ card, board, canEdit, onClose, onCardUpdated, onOpenCard, onEntryFillIn, onMoveCard, onForceMoveCard, cellOrder, movesPaused = false, currentUserId = null, userDateFormat = "MM/DD/YYYY" }: Props) {
  useSharedMinuteClock(); // keeps the relative times below ticking (#3375)
  // #2891: the board's card section switches (display only; a missing map is all on).
  const sections = useResolvedCardSections(board.card_sections);
  const dimensions = peekDimensions(card, board.custom_field_definitions, board.swimlanes.find((s) => s.id === card.swimlane)?.not_applicable_field_ids, todayInTimezone(instanceTimezone()));
  const panelRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const [dockedPref, setDockedPref] = useCardSheetDockedPref();
  const sheet = useCardSheetPlacement(card.id, `${card.column}:${card.swimlane}:${card.gates_passed ?? 0}`, dockedPref, PEEK_WIDTH);
  const { placement } = sheet;
  const anchored = placement.mode === "anchored";
  const fullscreen = placement.mode === "fullscreen";

  // Transitions: the card detail sheet's (cardSheetMotion.ts). A swap mounts
  // the next card's peek in the same commit (`key={peekCard.id}`) and claims
  // the departing sheet's ghost, so a same-side swap slides and a side or mode
  // change fades. Visual only.
  const placementRef = useRef<SheetPlacement>(placement);
  placementRef.current = placement;
  const shownPlacementRef = useRef<SheetPlacement | null>(null);
  const shownRectRef = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!sheet.measured || !panel) return;
    let from = shownPlacementRef.current;
    let fromRect = shownRectRef.current;
    let ghost: HTMLElement | null = null;
    let reason: Parameters<typeof classifyTransition>[2] = sheet.reason;
    if (!from) {
      const departed = claimDeparture(card.id);
      if (departed) {
        from = departed.placement;
        fromRect = departed.rect;
        ghost = departed.ghost;
        reason = "swap";
      }
    }
    playTransition(classifyTransition(from, placement, reason), panel, { placement, from: fromRect, ghost });
    shownPlacementRef.current = placement;
    shownRectRef.current = panel.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the placement object: each re-place is a new object, a no-op re-measure keeps the old one
  }, [placement, sheet.measured]);
  useLayoutEffect(() => {
    dropOwnDeparture(card.id);
    const panel = panelRef.current;
    return () => {
      if (panel) departSheet(card.id, placementRef.current, panel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- card.id is fixed for this instance (`key={peekCard.id}`)
  }, []);
  const [moveOpen, setMoveOpen] = useState(false);
  // The Move to… button unmounts when the form opens, so focus moves to the form's first field in the same commit (#2892 ux-review).
  const moveFirstRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (moveOpen) moveFirstRef.current?.focus(); }, [moveOpen]);
  // Move targets are stops (#2278): a plain column, or one sub-column of a gated stage.
  const stops = useMemo(() => moveStops(board.columns), [board.columns]);
  // #3211: the column option's second line carries the refusal forecast, so the chosen column's rules show under the select.
  const moveRules = useMemo(() => columnRulesById(board), [board]);
  const ownStop = currentStopIndex(card, board.columns, stops);
  const stopKey = (s: { columnId: number; gatesPassed?: number } | undefined) =>
    s ? moveStopKey(board.columns, s) : String(card.column);
  const ownKey = stopKey(stops[ownStop]);
  // #3480: null until the person picks, meaning "the card's own place", so an untouched picker follows a card
  // someone else moves while the form is open instead of sending it back.
  const [pickedKey, setTargetKey] = useState<string | null>(null);
  const targetKey = pickedKey ?? ownKey;
  const target = stops.find((s) => stopKey(s) === targetKey);
  const targetColumn = target?.columnId ?? card.column;
  const targetGates = target?.gatesPassed;
  // The fifth argument only when there is a sub-column to name, so plain moves keep their shape.
  const gateArg = targetGates === undefined ? [] as [] : [targetGates] as [number];
  const [pickedSwimlane, setTargetSwimlane] = useState<number | null>(null);
  const targetSwimlane = pickedSwimlane ?? card.swimlane;
  // #1102: offered, and sent, only while the chosen place sends the card back within its column and lane. A lane
  // change is a movement, whose history entry has no place for the reason.
  const [gateReason, setGateReason] = useState("");
  const movesBack = targetSwimlane === card.swimlane && movesBackWithinColumn(card, board.columns.find((c) => c.id === targetColumn), targetGates);
  const sentGateReason = movesBack ? gateReason.trim() : "";
  // #2956: which columns the chosen swimlane would refuse for this card (the drag's own rule, via
  // moveRefusalsFor); only the open form pays for it. A prediction: the server still decides.
  const moveRefusals = useMemo(
    () => (moveOpen ? moveRefusalsFor(board, { id: card.id, swimlane: targetSwimlane }) : null),
    [moveOpen, board, card.id, targetSwimlane],
  );
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveRefusal, setMoveRefusalState] = useState<LimitRefusal | null>(null);
  // #2571: an entry-requirements refusal, kept apart from the limit body (the
  // Move popover's parity): the sheet lists what is unmet, offers Fill in (the
  // card sheet marks the fields), and its override always needs a reason.
  const [moveEntryRefusal, setMoveEntryRefusal] = useState<ReturnType<typeof entryRefusal>>(null);
  // Every refusal is read through here, so the two never disagree.
  const setMoveRefusalFrom = (err: unknown) => {
    setMoveRefusalState(err === null ? null : limitRefusal(err));
    setMoveEntryRefusal(err === null ? null : entryRefusal(err));
  };
  // One move at a time. A ref, because pending buttons stay focusable (aria-disabled) and so stay clickable.
  const inFlightRef = useRef(false);

  // Non-modal (#2892): no focus trap. Focus moves in on open (below) and returns to the card's face, else the
  // board region, when the summary closes.
  useEscapeStack(() => {
    if (quickEdit) { closeEditor(); return; }
    if (moveOpen) {
      closeMoveForm();
      return;
    }
    onClose();
  }, 30);
  useEffect(() => {
    const panel = panelRef.current;
    return () => {
      // Never over a control the user just clicked elsewhere (the click-catcher lets that click work): restore
      // only when focus was inside the summary or lost.
      const active = document.activeElement;
      if (active && active !== document.body && !panel?.contains(active)) return;
      (findBoardCardElement(card.id) ?? document.querySelector<HTMLElement>(BOARD_SCROLL_SELECTOR))?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- card.id is fixed for this instance (`key={card.id}`)
  }, []);
  // `base` is the card version and field value the editor opened on (#2921): the card PATCH carries no version, so a
  // change made elsewhere while the editor was open is found by comparing the live value with this one.
  const quickEditTrigger = useRef<HTMLElement | null>(null);
  const quickEditTriggerEl = useCallback(() => quickEditTrigger.current, []);
  const [quickEdit, setQuickEdit] = useState<{ fieldId: number; rect: DOMRect; base: { version: number; value: string } } | null>(null);
  const quickEditRef = useRef(quickEdit);
  quickEditRef.current = quickEdit;
  const mounted = useMountedRef();
  const { notify } = useToast();
  const [editError, setEditError] = useState<string | null>(null);
  const [editNotice, setEditNotice] = useState<string | null>(null);
  // Closing the editor returns focus to the field's trigger button, when it still exists. Only focus the editor held,
  // which its unmount drops to <body>: a scroll or a resize can close it while the person is in another control (#3630).
  const returnFocusFieldRef = useRef<number | null>(null);
  const people = usePeople();
  const closeEditor = () => {
    returnFocusFieldRef.current = quickEdit?.fieldId ?? null;
    setQuickEdit(null);
  };
  useEffect(() => {
    const id = returnFocusFieldRef.current;
    if (quickEdit || id === null) return;
    returnFocusFieldRef.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    panelRef.current?.querySelector<HTMLElement>(`[data-testid="summary-edit-${id}"]`)?.focus({ preventScroll: true });
  }, [quickEdit]);
  const liveValueOf = (fieldId: number) => card.custom_field_values.find((v) => v.field_definition === fieldId)?.value ?? "";
  // #3089: field edits (and "Fill in") follow the card's ownership rule; Move keeps `canEdit`.
  const demoMode = useInstanceFlags().demo_mode;
  const canEditContent = canEdit && canEditCardContent(card, currentUserId, canModifyOthersContentInDemo(board, currentUserId, demoMode));
  // Pinned fields edit in place (same write as the card face's chip); a conflict or failure is shown, not swallowed.
  // Resolves true when saved; false on failure (the caller keeps its editor open with the typed value).
  const commitField = async (fieldId: number, value: string, opts: { inEditor?: boolean } = {}): Promise<boolean> => {
    setEditError(null);
    try {
      // Only the edited field, so a quick second edit cannot undo this one (#3487).
      const updated = await updateCard(board.id, card.id, { custom_field_values: [{ field_definition: fieldId, value }] });
      onCardUpdated?.(updated);
      return true;
    } catch (err) {
      // Closed before the answer: nothing here can say it any more (#3508).
      if (!mounted.current) {
        notify(lateSaveFailureToast(card, board.custom_field_definitions?.find((d) => d.id === fieldId)?.name ?? "Change", err, board.current_user_role === "admin" || board.current_user_role === "site_admin"));
        return false;
      }
      // From the popover editor the popover's own alert says it ("Could not save. Your entry is kept."): one channel.
      // Unless that editor was closed (Cancel, Escape) while the save was on its way.
      if (!opts.inEditor || quickEditRef.current?.fieldId !== fieldId) setEditError(limitBlockedMessage(err, undefined, true, board.current_user_role === "admin" || board.current_user_role === "site_admin") ?? `Could not save: ${failureReason(err)}.`);
      return false;
    }
  };
  // The popover editor's save. A card that changed under the open editor is not overwritten silently: the typed value
  // stays in the editor, the live value is named, and a second Save replaces it knowingly (#2921).
  // A multi-select's picks are merged with that change choice by choice instead, so nothing needs replacing (#3508).
  const saveEditor = async (def: CustomFieldDefinition, value: string) => {
    const base = quickEdit?.base;
    const live = liveValueOf(def.id);
    const merges = def.field_type === "multi_select";
    if (base && !merges && card.version !== base.version && live !== base.value) {
      const msg = `${def.name} changed while you were editing; it is now ${live === "" ? "empty" : `"${formatCustomFieldValue(def, live, userDateFormat, people)}"`}. Your entry is kept. Save again to replace it.`;
      setEditNotice(msg);
      setQuickEdit((q) => (q ? { ...q, base: { version: card.version, value: live } } : q));
      return;
    }
    setEditNotice(null);
    const saved = await commitField(def.id, base && merges ? mergeMultiSelect(base.value, value, live, def.choices) : value, { inEditor: true });
    // Closed meanwhile, perhaps with another field's editor open now: that one is not ours to close or to write in.
    if (quickEditRef.current?.fieldId !== def.id) return;
    if (saved) closeEditor();
    else setEditNotice("Could not save. Your entry is kept.");
  };

  const openEditor = (fieldId: number, value: string, rect: DOMRect) => {
    setEditNotice(null);
    setEditError(null);
    setQuickEdit({ fieldId, rect, base: { version: card.version, value } });
  };

  const moveBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    openRef.current?.focus();
  }, []);

  // Click-catcher, mirroring CardDetail's (frontend/CLAUDE.md § Card detail
  // sheet placement): classified at pointerdown, acted on at the following
  // click, so a text selection or scrollbar drag that started in the sheet
  // never closes it. A press on board space is consumed (an empty cell's
  // "+ Add card" must not also fire) and does not move focus, so focus can
  // return to the card on close. A card click is left to the card's own
  // handler, which swaps the peek; a control elsewhere closes the peek AND works.
  // "Inside" is the React tree, not the DOM, as in CardDetail: a menu portaled to
  // document.body from here (the person picker, #1392) is marked by onPointerDownCapture.
  const insidePointerEvents = useRef(new WeakSet<Event>());
  const markPointerInside = (e: React.PointerEvent) => { insidePointerEvents.current.add(e.nativeEvent); };
  const cardIdRef = useRef(card.id);
  cardIdRef.current = card.id;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    let pending: { x: number; y: number; consume: boolean } | null = null;
    // A press on this card's own face must not move focus onto it, outside the
    // aria-modal dialog (CardDetail does the same).
    let ownFacePress = false;
    const onPointerDown = (e: PointerEvent) => {
      pending = null;
      ownFacePress = false;
      if (insidePointerEvents.current.has(e)) return;
      if (e.button !== 0) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (panelRef.current?.contains(t)) return;
      if (t.closest(`[data-card-id="${cardIdRef.current}"]`)) { ownFacePress = true; return; }
      if (t.closest('[data-card-id], [data-keeps-card-sheet-open], [aria-modal="true"], [role="dialog"]')) return;
      if (t instanceof HTMLElement && t.clientWidth > 0 && (e.offsetX > t.clientWidth || e.offsetY > t.clientHeight)) return;
      pending = {
        x: e.clientX,
        y: e.clientY,
        consume: !t.closest(OUTSIDE_CONTROL_SELECTOR) || !!t.closest(BOARD_SCROLL_SELECTOR),
      };
    };
    const onMouseDown = (e: MouseEvent) => { if (ownFacePress || pending?.consume) e.preventDefault(); };
    const onClick = (e: MouseEvent) => {
      const p = pending;
      pending = null;
      if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) return;
      if (p.consume) {
        e.preventDefault();
        e.stopPropagation();
      }
      onCloseRef.current();
    };
    const onCancel = () => { pending = null; };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("click", onClick, true);
    document.addEventListener("pointercancel", onCancel);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("pointercancel", onCancel);
    };
  }, []);

  // Plain text, entities decoded (`&amp;` shows as "&"); parsed into an inert
  // document, never injected.
  const descriptionText = useMemo(
    () => (card.description ? (new DOMParser().parseFromString(card.description, "text/html").body.textContent ?? "").trim() : ""),
    [card.description],
  );
  const strip = useMemo(() => buildStatusStrip(card, board.columns), [card, board.columns]);
  const tracks = useMemo(
    () => getCardTrackStates(
      card,
      board.columns.find((c) => c.id === card.column),
      board.swimlanes.find((l) => l.id === card.swimlane),
      board.custom_field_definitions,
    ),
    [card, board.columns, board.swimlanes, board.custom_field_definitions],
  );
  // A gated stage (#1102) shows its sub-columns in place of the single current stage.
  const currentColumn = board.columns.find((c) => c.id === card.column);
  const peekSubs = stageSubColumns(currentColumn);
  const peekSubIndex = currentColumn ? cardSubColumnIndex(card, currentColumn) : 0;
  const fields = useMemo(() => buildFieldRows(card, board.custom_field_definitions ?? []), [card, board.custom_field_definitions]);
  const lane = board.swimlanes.find((s) => s.id === card.swimlane);
  // A card payload that omits labels (older server, partial socket update) still opens the sheet (#2391).
  const labels = card.labels ?? [];
  const overdue = isOverdue(activeDueDate(card), !!board.columns.find((c) => c.id === card.column)?.is_done || !!card.archived_at);
  // The card face's aging reference: a released planned child counts from its release (#2371).
  const agingRef = agingReference(card);
  const idleDays = agingRef
    ? Math.floor((Date.now() - new Date(agingRef).getTime()) / 86_400_000)
    : 0;
  // #1842: a waiting card is not stale; its own neutral line says until when, and what it waits on.
  const waiting = isWaiting(card);
  // #2891: with Due date off the banner keeps the overdue signal but not the date.
  const banner = overdue && card.due_date
    ? (sections.due_date ? `Was due ${formatDateStr(card.due_date, userDateFormat)}` : "Overdue")
    : card.is_stale && !waiting
      ? `In ${board.columns.find((c) => c.id === card.column)?.name ?? "this column"} for ${idleDays} days`
      : null;

  // Names the column or swimlane for limit refusals (the 409 body carries it).
  const moveFailureMessage = (err: unknown): string => {
    const body = (err as { response?: { data?: { column_name?: unknown; swimlane_name?: unknown; class_name?: unknown } } } | null)?.response?.data;
    if (isLimitFailure(err) && typeof body?.swimlane_name === "string") {
      return `Card could not be moved: swimlane "${body.swimlane_name}" has reached its limit.`;
    }
    // An entry refusal carries column_name too and counts as a limit failure;
    // it must not read as a full column.
    if (entryRefusal(err) && typeof body?.column_name === "string") {
      return `Card could not be moved: "${body.column_name}" has entry requirements this card doesn't meet.`;
    }
    if (isLimitFailure(err) && typeof body?.column_name === "string") {
      // #1103: a class limit names the class; the column itself may have room.
      if (typeof body.class_name === "string") return `Card could not be moved: "${body.column_name}" has reached its ${body.class_name} limit.`;
      return `Card could not be moved: "${body.column_name}" has reached its limit.`;
    }
    return `Card could not be moved: ${failureReason(err)}.`;
  };
  const eligibility = overrideEligibility({
    role: board.current_user_role,
    userId: currentUserId,
    allowAssigneeOverride: board.allow_assignee_override,
    card,
  });
  // Only a soft limit can be forced, never wip_hard_blocked.
  const softRefusal = onForceMoveCard !== undefined && (
    (moveRefusal !== null && !isHardLimit(moveRefusal.code))
    // #2571: a Block column's entry refusal can be overridden; a Hard one never.
    || (moveEntryRefusal !== null && moveEntryRefusal.mode !== "hard")
  );
  const canForceMove = softRefusal && canOverride(eligibility);
  // #3231: overrideHint speaks for self_assigned / other_member. Everyone else falls back to the shared
  // next step: entryNextStep for an entry refusal (#3626), limitNextStep for a limit.
  const nextStep = moveEntryRefusal
    ? entryNextStep(moveEntryRefusal.mode, eligibility)
    : moveRefusal ? limitNextStep(moveRefusal, eligibility) : null;
  const forceHint = (softRefusal ? overrideHint(eligibility) : null) ?? nextStep;
  // An assignee override, and any override past entry requirements, asks for a reason first (#1923, #2571).
  const overrideNeedsReason = eligibility.kind === "assignee" || moveEntryRefusal !== null;
  // The assignee override's inline reason box.
  const [reasonOpen, setReasonOpen] = useState(false);
  const overrideLinkRef = useRef<HTMLButtonElement>(null);
  // Cancel or Escape on the reason form: the override link is not in the DOM until that commit, so focus moves
  // in a layout effect (focus rule 3), never a frame later.
  const refocusOverride = useRef(false);
  useLayoutEffect(() => {
    if (reasonOpen || !refocusOverride.current) return;
    refocusOverride.current = false;
    overrideLinkRef.current?.focus();
  }, [reasonOpen]);
  const refusalId = useId();
  // Counts closes of the Move form (a move, a same-place no-op, Cancel, Escape). A layout effect, so the commit
  // that closes the form (and drops its focused control) also focuses the remounted Move button (#2608, #2611).
  const [formCloses, setFormCloses] = useState(0);
  useLayoutEffect(() => {
    if (formCloses > 0) moveBtnRef.current?.focus();
  }, [formCloses]);
  const closeMoveForm = () => {
    setMoveOpen(false);
    setFormCloses((n) => n + 1);
  };

  // A move from the palette or a menu closes the form, so its refusal is reported by the board (#3664).
  // Focus inside the form goes to the Move button; focus anywhere else is left alone. The command palette holds
  // focus during its own move and restores it to the removed picker afterwards: the focus marks on the form and
  // the button send that restore to the button (useFocusTrap).
  useEffect(() => {
    const close = () => {
      if (moveFormRef.current?.contains(document.activeElement)) closeMoveForm();
      else setMoveOpen(false);
    };
    window.addEventListener(OUTSIDE_MOVE_EVENT, close);
    return () => window.removeEventListener(OUTSIDE_MOVE_EVENT, close);
  }, []);

  // The socket dropping while the Move form is open: moves are paused, so close the form
  // (it would otherwise keep a live "Move card" / "Move anyway" on a stale board), clear its
  // error, and hand focus back to the Move button in the commit that remounts it (#2325, #2611).
  useEffect(() => {
    if (!movesPaused || !moveOpen) return;
    closeMoveForm();
    setMoveError(null);
    setMoveRefusalFrom(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on the pause edge only
  }, [movesPaused]);

  useEffect(() => {
    if (!moveOpen) setReasonOpen(false);
  }, [moveOpen]);

  // #3471: the picked column, sub-column or swimlane was removed while the form is open. The picker goes back
  // to "not picked" (null, never the card's place spelled out: that would be a pick, and would send the card back
  // if someone else then moves it, #3480), and any refusal (with its override) for the old pick goes too:
  // nothing may move the card somewhere the person did not pick. Set during render, so no frame shows it stale.
  const staleTarget = pickedKey !== null && !target;
  const staleSwimlane = pickedSwimlane !== null && !board.swimlanes.some((s) => s.id === pickedSwimlane);
  const [staleResets, setStaleResets] = useState(0);
  if (moveOpen && (staleTarget || staleSwimlane)) {
    setStaleResets((n) => n + 1);
    if (staleTarget) setTargetKey(null);
    if (staleSwimlane) setTargetSwimlane(null);
    setMoveError(null);
    setMoveRefusalFrom(null);
    setReasonOpen(false);
  }
  // That reset can remove the focused control (the override link, the reason box): the Column picker takes focus
  // in the same commit, never <body>. Focus that is still somewhere is left alone.
  useLayoutEffect(() => {
    if (staleResets > 0 && (!document.activeElement || document.activeElement === document.body)) moveFirstRef.current?.focus();
  }, [staleResets]);

  // After an await, focus moves only if it is still in the form or was lost: never from where the user went
  // meanwhile (Open card, Escape, a toast).
  const moveFormRef = useRef<HTMLDivElement>(null);
  const focusStayed = () => {
    const active = document.activeElement;
    return !active || active === document.body || !!moveFormRef.current?.contains(active);
  };
  const closeMoveFormAfterWrite = () => {
    if (focusStayed()) closeMoveForm();
    else setMoveOpen(false);
  };
  // Counts forced-move failures that remove the focused control: a hard refusal (the override link or the reason
  // form's submit), and any non-limit failure from the link. "Move card" takes focus
  // in that commit, as CardDetail's Move does (#2608, #2611).
  const moveSubmitRef = useRef<HTMLButtonElement>(null);
  const [submitFocusRequests, setSubmitFocusRequests] = useState(0);
  const focusMoveSubmit = () => { if (focusStayed()) setSubmitFocusRequests((n) => n + 1); };
  useLayoutEffect(() => {
    if (submitFocusRequests > 0) moveSubmitRef.current?.focus();
  }, [submitFocusRequests]);

  // A refusal is about the place it named. That place also changes when someone else moves the card under a picker
  // nobody touched, and "Move anyway" would then force the card into a place that was never refused (#3480).
  const refocusAfterClear = useRef(false);
  // The place the form names now, to tell whether an answer that arrives later is still about it (#3480).
  const placeRef = useRef("");
  const outdatedRefusal = (sent: string, err: unknown) =>
    sent !== placeRef.current && (limitRefusal(err) !== null || entryRefusal(err) !== null);
  // Whether the form, as it is when a refusal arrives, will show it (#3701): never one it is about to drop.
  // The board passes the 409 body; `outdatedRefusal` reads it off a response.
  const formReports = (form: HTMLDivElement | null, sent: string) => (body: unknown) =>
    !!form?.isConnected && !outdatedRefusal(sent, { response: { status: 409, data: body } });
  useLayoutEffect(() => {
    placeRef.current = `${targetColumn}:${targetGates}:${targetSwimlane}`;
    refocusAfterClear.current = moveError !== null && !!moveFormRef.current?.contains(document.activeElement);
    setMoveError(null);
    setMoveRefusalFrom(null);
    setReasonOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires when the target changes only
  }, [targetColumn, targetGates, targetSwimlane]);
  // The override link or reason box that had focus is gone with the refusal: "Move card" takes it, as above.
  useLayoutEffect(() => {
    if (refocusAfterClear.current && document.activeElement === document.body) moveSubmitRef.current?.focus();
    refocusAfterClear.current = false;
  }, [moveError]);

  const forceMove = async (reason?: string) => {
    if (!onForceMoveCard || inFlightRef.current || movesPaused) return;
    inFlightRef.current = true;
    setMoving(true);
    const sent = placeRef.current;
    const form = moveFormRef.current;
    try {
      const result = await sendFromMoveForm(formReports(form, sent), () => reason === undefined
        ? onForceMoveCard(card.id, targetColumn, targetSwimlane, 9999, ...gateArg)
        : onForceMoveCard(card.id, targetColumn, targetSwimlane, 9999, gateArg[0], reason));
      if (result.ok === false) {
        if (outdatedRefusal(sent, result.error)) return;
        const refusal = limitRefusal(result.error);
        setMoveError(moveFailureMessage(result.error));
        setMoveRefusalFrom(result.error);
        // The typed reason survives any failure but a hard block (#1923).
        const entryAgain = entryRefusal(result.error);
        const hard = (refusal !== null && isHardLimit(refusal.code)) || entryAgain?.mode === "hard";
        if (hard) setReasonOpen(false);
        if (hard || (refusal === null && entryAgain === null && reason === undefined)) focusMoveSubmit();
        return;
      }
      setMoveError(null);
      setMoveRefusalFrom(null);
      closeMoveFormAfterWrite();
    } catch (err) {
      if (outdatedRefusal(sent, err)) return;
      const refusal = limitRefusal(err);
      setMoveError(moveFailureMessage(err));
      setMoveRefusalFrom(err);
      // The link stays only for another overridable limit; the reason box stays open on any failure.
      if (reason === undefined && (refusal === null || isHardLimit(refusal.code))) focusMoveSubmit();
    } finally {
      inFlightRef.current = false;
      setMoving(false);
    }
  };

  const submitMove = async () => {
    if (movesPaused || inFlightRef.current) return;
    // Only a true no-op closes quietly: a different sub-column of the same stage is a move.
    if (targetKey === ownKey && targetSwimlane === card.swimlane) {
      closeMoveForm();
      return;
    }
    inFlightRef.current = true;
    setMoving(true);
    setMoveError(null);
    setMoveRefusalFrom(null);
    const sent = placeRef.current;
    const form = moveFormRef.current;
    try {
      // 9999 appends to the end of the target cell, as the card sheet's Move does.
      const result = await sendFromMoveForm(formReports(form, sent), () => sentGateReason
        ? onMoveCard(card.id, targetColumn, targetSwimlane, 9999, targetGates, sentGateReason)
        : onMoveCard(card.id, targetColumn, targetSwimlane, 9999, ...gateArg));
      if (result && result.ok === false) {
        if (outdatedRefusal(sent, result.error)) return;
        setMoveError(moveFailureMessage(result.error));
        setMoveRefusalFrom(result.error);
        return;
      }
      closeMoveFormAfterWrite();
    } catch (err) {
      if (outdatedRefusal(sent, err)) return;
      setMoveError(moveFailureMessage(err));
      setMoveRefusalFrom(err);
    } finally {
      inFlightRef.current = false;
      setMoving(false);
    }
  };

  const [reorderError, setReorderError] = useState<string | null>(null);
  const reorder = async (dir: -1 | 1) => {
    // The endpoint's raw slot for the step (`cellOrderOf`), not index + 1:
    // a same-cell move does not compact the slot the card leaves.
    const position = !cellOrder ? null : dir === -1 ? cellOrder.earlier : cellOrder.later;
    if (position === null || inFlightRef.current) return;
    inFlightRef.current = true;
    setMoving(true);
    setReorderError(null);
    try {
      const result = await onMoveCard(card.id, card.column, card.swimlane, position);
      if (result && result.ok === false) setReorderError(moveFailureMessage(result.error));
    } catch (err) {
      setReorderError(moveFailureMessage(err));
    } finally {
      inFlightRef.current = false;
      setMoving(false);
    }
  };
  const canReorder = canEdit && cellOrder !== undefined && cellOrder.count > 1 && !moveOpen;

  const selectClass = "w-full [&>button]:w-full [&>button]:min-h-[44px] sm:[&>button]:min-h-0";
  const stage = (name: string | undefined, kind: "previous" | "current" | "next") =>
    name ? (
      <span
        key={kind}
        aria-current={kind === "current" ? "step" : undefined}
        className={`min-w-0 max-w-full break-words px-2 py-1 rounded-md text-xs border ${
          kind === "current"
            ? "font-semibold text-fg border-primary-emphasis bg-primary-emphasis/15"
            : "text-fg-secondary border-line"
        }`}
      >
        <span className="sr-only">{kind === "previous" ? "Previous column: " : kind === "next" ? "Next column: " : "Current column: "}</span>
        {name}
      </span>
    ) : null;

  // Geometry per mode, as the card detail sheet's: anchored is rounded and
  // elevated below the board toolbar; docked is full height at the right edge,
  // square with a left border; full-screen is the whole viewport.
  const panelModeClass = anchored
    ? "rounded-lg border border-primary-emphasis shadow-2xl"
    : fullscreen
      ? "inset-0"
      : "top-0 bottom-0 right-0 w-[400px] pr-[env(safe-area-inset-right)] border-l border-line shadow-2xl";
  const notch = anchored ? placement.notch : null;

  return (
    <div className="contents" onPointerDownCapture={markPointerInside} onKeyDownCapture={markCardSheetKey} data-shortcut-scope="card-sheet">
      {placement.mode === "docked" && (
        <div className="fixed inset-0 z-50 bg-backdrop/20 pointer-events-none" aria-hidden="true" data-testid="card-summary-backdrop" />
      )}
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby="card-summary-title"
      tabIndex={-1}
      data-testid="card-summary" data-card-summary=""
      data-sheet-mode={placement.mode}
      data-sheet-side={anchored ? placement.side ?? undefined : undefined}
      style={anchored ? { left: placement.left ?? undefined, top: placement.top, bottom: placement.bottom, width: PEEK_WIDTH } : undefined}
      className={`fixed z-50 bg-surface text-fg outline-none flex flex-col ${panelModeClass}`}
    >
      {/* Notch: the card detail sheet's speech-bubble tail (#1946), a child of the overflow-visible root. */}
      {notch && (
        <svg
          aria-hidden="true"
          focusable="false"
          width={7}
          height={24}
          viewBox="0 0 7 24"
          data-testid="card-sheet-notch"
          data-clamped={notch.clamped ? "true" : "false"}
          data-direction={notch.clamped ? notch.direction : undefined}
          className={`pointer-events-none absolute z-20 fill-primary-emphasis ${
            placement.side === "right" ? "-left-[7px]" : "-right-[7px] -scale-x-100"
          }`}
          style={{ top: notch.y - 13 }}
        >
          <path d={notch.clamped ? (notch.direction === "up" ? "M7 6H1L7 18Z" : "M7 6L1 18H7Z") : "M7 6L1 12L7 18Z"} />
        </svg>
      )}
      <div className={`flex h-full min-h-0 flex-col overflow-hidden ${anchored ? "rounded-[7px]" : ""}`}>
      <div className={`flex items-start justify-between gap-2 px-4 ${fullscreen ? "pt-[max(1rem,env(safe-area-inset-top))]" : "pt-4"}`}>
        <p className="min-w-0 break-words text-xs font-semibold uppercase tracking-wide text-fg-tertiary" title={lane?.name ?? undefined}>{lane?.name ?? ""}</p>
        <div className="flex items-center gap-1 -mt-2 -mr-2">
        {!fullscreen && <CardSheetDockToggle docked={dockedPref} onToggle={setDockedPref} />}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close summary"
          className={`shrink-0 ${fullscreen ? "min-h-[44px] min-w-[44px]" : ""} p-2 rounded-md text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3 3l10 10M13 3L3 13" /></svg>
        </button>
        </div>
      </div>

      <div className={`flex-1 min-h-0 relative overflow-y-auto px-4 ${fullscreen ? "pb-[max(1rem,env(safe-area-inset-bottom))]" : "pb-4"} space-y-5`}>
        <div>
          <h2 id="card-summary-title" className="text-lg font-semibold text-fg break-words">{card.title}</h2>
          {descriptionText && (
            <p className="text-sm text-fg-secondary line-clamp-2 break-words">{descriptionText}</p>
          )}
        </div>

        {banner && (
          <p data-testid="card-summary-banner" className="rounded-md bg-warning/15 px-3 py-2 text-sm font-medium text-warning-on-tint">
            {banner}
          </p>
        )}
        {waiting && card.blocked_until && (
          <div data-testid="card-summary-waiting" className="rounded-md border border-line-strong bg-surface-hover px-3 py-2 text-sm text-fg break-words">
            <p className="font-medium">{waitingLine(card.blocked_until, board.columns.find((c) => c.id === card.column)?.is_done ? 0 : idleDays)}</p>
            {waitingOn(card) && (
              <p className="mt-0.5 text-xs"><span className="text-fg-secondary">Waiting on</span> {waitingOn(card)}</p>
            )}
          </div>
        )}

        <section aria-labelledby="peek-status">
          <h3 id="peek-status" className="text-sm font-semibold mb-2">Status</h3>
          <div className="flex flex-wrap gap-1.5" data-testid="card-summary-strip">
            {stage(strip.previous?.name, "previous")}
            {peekSubs.length === 0 ? stage(strip.current?.name, "current") : (
              // Same current-step treatment as stage() above, plus a dot so color is not the only cue;
              // aria-current alone names the current step (no extra "(current)" text).
              <ol data-testid="card-summary-sub-columns" aria-label={`${strip.current?.name ?? ""} sub-columns`} className="inline-flex min-w-0 max-w-full flex-wrap gap-1.5">
                {peekSubs.map((s, i) => {
                  const on = i === peekSubIndex;
                  return (
                    <li
                      key={s.id}
                      aria-current={on ? "step" : undefined}
                      className={`inline-flex max-w-full items-center gap-1 px-2 py-1 rounded-md text-xs border ${on ? "font-semibold text-fg border-primary-emphasis bg-primary-emphasis/15" : "text-fg-secondary border-line"}`}
                    >
                      {on && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />}
                      <span className="min-w-0 break-words">{strip.current?.name}: {s.name}</span>
                    </li>
                  );
                })}
              </ol>
            )}
            {stage(strip.next?.name, "next")}
          </div>
          {tracks.length > 0 && (
            <>
            <ul className="mt-2 space-y-1.5" aria-label={currentColumn ? `To finish in ${currentColumn.name}` : "To finish in this column"}>
              {tracks.map((t) => (
                <li key={t.id} className="flex flex-wrap justify-between gap-x-3 rounded-md border border-line px-3 py-1.5 text-sm">
                  <span className="min-w-[8ch] break-words">{t.name}</span>
                  <span className="ml-auto shrink-0 font-semibold">
                    {t.state === "done" ? <><CheckIcon size={12} className="mr-1" />Done</> : t.state === "open" ? (t.notSet ? "Not set" : "Open") : "Not applicable"}
                    {t.fromLane && <span className="font-normal text-fg-secondary"> for this swimlane</span>}
                  </span>
                </li>
              ))}
            </ul>
            {/* #2542, #3491: a static line, because these rows are not controls; only for someone who can change a check, and
                only when one can change here: a swimlane sets the rest. */}
            {canEditContent && tracks.some((t) => !t.fromLane) && <p data-testid="summary-track-hint" className="mt-1.5 text-xs text-fg-muted">Change these from their chips on the card, or under "To finish" in the card's details.</p>}
            </>
          )}
          {sections.dimensions && dimensions && <PeekDimensionsRow data={dimensions} className="mt-2" />}
          {/* #2906: the face shows the child rollup as a `1/3` count; the bar, movement and warnings are here
              (the touch path has no hover summary). */}
          {card.children_rollup && <CardChildrenRollup rollup={card.children_rollup} density="comfortable" stalenessDays={board.staleness_threshold_days ?? 14} />}
        </section>

        <section aria-labelledby="peek-fields">
          <div className="flex items-baseline justify-between mb-2">
            <h3 id="peek-fields" className="text-sm font-semibold">Fields</h3>
            {(board.custom_field_definitions ?? []).length > 0 && (
              <span className="text-xs text-fg-secondary">{pinnedNote(board.custom_field_definitions ?? [])}</span>
            )}
          </div>
          <dl className="space-y-2 text-sm">
            {card.parent && (
              <div className="flex justify-between gap-3" data-testid="card-summary-parent">
                <dt className="shrink-0 text-fg-secondary">Parent</dt>
                <dd className={`min-w-0 break-words text-right ${card.parent.hidden ? "text-fg-tertiary" : "text-fg"}`}>
                  {card.parent.hidden ? <><LockGlyph className="mr-1" />{LINKED_CARD_HIDDEN}</> : <CardParentPath parent={card.parent} />}
                </dd>
              </div>
            )}
            {fields.map(({ definition, value }) => (
              <div key={definition.id} className="flex flex-wrap justify-between gap-x-3">
                <dt className="min-w-0 break-words text-fg-secondary">{definition.name}</dt>
                <dd className={`grow basis-[10ch] min-w-0 text-right break-words ${value === null ? "text-fg-tertiary" : "text-fg"}`}>
                  {canEditContent && definition.show_on_card ? (
                    <button
                      type="button"
                      data-testid={`summary-edit-${definition.id}`}
                      aria-label={`${definition.name}: ${value === null ? "Not set" : formatCustomFieldValue(definition, value, userDateFormat, people)}, edit`}
                      {...(definition.field_type === "checkbox" ? { role: "switch", "aria-checked": value === "true" } : {})}
                      onClick={(e) => {
                        if (definition.field_type === "checkbox") { void commitField(definition.id, value === "true" ? "false" : "true"); return; }
                        // A second press keeps the open editor: reopening it would keep the old draft against a new base (#2921).
                        if (quickEdit?.fieldId === definition.id) return;
                        quickEditTrigger.current = e.currentTarget;
                        openEditor(definition.id, liveValueOf(definition.id), e.currentTarget.getBoundingClientRect());
                      }}
                      className="max-sm:min-h-11 rounded-md border border-line-strong px-2 py-0.5 text-sm text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                    >
                      {value === null ? "Not set" : (
                        <CustomFieldValueDisplay definition={definition} value={value} variant="detail" userDateFormat={userDateFormat} />
                      )}
                    </button>
                  ) : value === null ? "Not set" : (
                    <CustomFieldValueDisplay definition={definition} value={value} variant="detail" userDateFormat={userDateFormat} />
                  )}
                </dd>
              </div>
            ))}
            <div className="flex justify-between gap-3">
              <dt className="text-fg-secondary">Assignee</dt>
              <dd className={`flex min-w-0 items-center gap-1.5 ${card.assignee ? "text-fg" : "text-fg-tertiary"}`}>
                {card.assignee ? <><Avatar user={card.assignee} size="sm" /><span className="min-w-0 break-words">{card.assignee.display_name || card.assignee.username}</span></> : "Not set"}
              </dd>
            </div>
            {sections.due_date && (
              <div className="flex justify-between gap-3">
                <dt className="text-fg-secondary">Due date</dt>
                <dd className={card.due_date ? "text-fg" : "text-fg-tertiary"}>{card.due_date ? formatDateStr(card.due_date, userDateFormat) : "Not set"}</dd>
              </div>
            )}
            {/* Labels (#2391, owner decision): at Dense the face draws none, so
                the peek sheet lists them beside the due date. */}
            <div className="flex justify-between gap-3">
              <dt className="text-fg-secondary">Labels</dt>
              <dd className={labels.length > 0 ? "min-w-0" : "text-fg-tertiary"}>
                {labels.length > 0 ? (
                  <ul className="flex flex-wrap justify-end gap-1" aria-label="Labels" data-testid="card-summary-sheet-labels">
                    {labels.map((label) => (
                      <li
                        key={label.id}
                        className="cf-choice-badge border text-xs font-semibold px-1 py-0.5 rounded leading-none max-w-full truncate"
                        style={colorChipStyle(label.color)}
                        title={label.name}
                      >
                        {label.name}
                      </li>
                    ))}
                  </ul>
                ) : "None"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-fg-secondary">Last moved</dt>
              <dd className={card.last_moved_at ? "text-fg" : "text-fg-tertiary"}>{card.last_moved_at ? formatRelativeTime(card.last_moved_at) : "Never moved"}</dd>
            </div>
          </dl>
        </section>

      </div>

      <p role="alert" className={editError ? "px-4 pb-2 text-sm text-danger" : "sr-only"}>{editError}</p>
      {quickEdit && canEditContent && (() => {
        const def = (board.custom_field_definitions ?? []).find((d) => d.id === quickEdit.fieldId);
        // No definition, or a checkbox (a switch that never opens an editor): nothing to show.
        if (!def || def.field_type === "checkbox") return null;
        return (
          <CustomFieldQuickEditPopover
            anchorRect={quickEdit.rect}
            returnFocusTo={quickEditTriggerEl}
            choices={def.choices}
            selected={liveValueOf(def.id)}
            onSelect={(v) => { closeEditor(); void commitField(def.id, v); }}
            onDismiss={() => { closeEditor(); setEditNotice(null); }}
            editor={def.field_type === "dropdown" ? undefined : {
              definition: def,
              value: quickEdit.base.value,
              onSave: (v) => saveEditor(def, v),
              notice: editNotice,
              userDateFormat,
            }}
          />
        );
      })()}
      <div className="border-t border-line px-4 py-3">
        {moveOpen && (
          // data-move-popover marks an open Move form for Escape and shortcut scoping. That it reports its own move's
          // refusal is carried with the move (`sendFromMoveForm`, #3701), not read from this attribute.
          <div ref={moveFormRef} className="mb-3 space-y-2" data-testid="card-summary-move-form" data-move-popover="" data-focus-group={`card-summary-move-${card.id}`}>
            <div className="text-sm font-medium text-fg-secondary">
              Column
              <SelectDropdown
                buttonRef={moveFirstRef}
                phoneSheet
                className={selectClass}
                ariaLabel="Column"
                ariaDescribedBy={`${refusalId}-rules ${refusalId}-forecast`}
                value={targetKey}
                onChange={(v) => { setTargetKey(v); setMoveError(null); setMoveRefusalFrom(null); setReasonOpen(false); }}
                options={stops.map((s) => {
                  const refused = moveRefusals?.get(s.columnId);
                  return { value: stopKey(s), label: s.label, description: refused ? forecastChipLabel(refused, canOverride(eligibility)) : undefined };
                })}
              />
            </div>
            {/* #3211: the chosen column's rules (`columnRulesLine`), the select's description. A line under the
                select rather than in the option text: the
                rules matter for the column being chosen, which is the selected one. Wraps, never truncates. */}
            <p id={`${refusalId}-rules`} data-testid="summary-move-rules" className="-mt-1 text-xs text-fg-tertiary break-words">{moveRules.get(targetColumn)}</p>
            <div className="text-sm font-medium text-fg-secondary">
              Swimlane
              <SelectDropdown
                phoneSheet
                className={selectClass}
                ariaLabel="Swimlane"
                value={String(targetSwimlane)}
                onChange={(v) => { setTargetSwimlane(Number(v)); setMoveError(null); setMoveRefusalFrom(null); setReasonOpen(false); }}
                options={board.swimlanes.map((s) => ({ value: String(s.id), label: s.name }))}
              />
            </div>
            {movesBack && <GateReasonField value={gateReason} onChange={setGateReason} disabled={moving} />}
            <MoveRefusalNote id={`${refusalId}-forecast`} canOverride={canOverride(eligibility)} refusal={moveError ? undefined : moveRefusals?.get(targetColumn)} emptyOffset="empty:-mt-2" />
            <div id={refusalId} role="alert" className={moveError ? "text-sm" : "sr-only"}>
              {moveError ? (
                <>
                  <p className="text-danger">{moveError}</p>
                  {moveRefusal && <p className="mt-0.5 text-xs text-fg-tertiary">{limitCounts(moveRefusal)}</p>}
                  {/* #2571: what the target column still needs, then any WIP "Also:" line. */}
                  {moveEntryRefusal && (
                    <p className="mt-0.5 text-xs text-fg-tertiary" data-testid="summary-entry-needs">
                      {entryNeedsLine(moveEntryRefusal.unmet, board.custom_field_definitions)}
                      {(moveEntryRefusal.also?.length ?? 0) > 0 && <span className="block">Also: {moveEntryRefusal.also?.join(" ")}</span>}
                    </p>
                  )}
                </>
              ) : null}
            </div>
            {forceHint && <p id={`${refusalId}-hint`} className="text-xs text-fg-tertiary">{forceHint}</p>}
            {/* Stacked, each at its own width: Fill in above the override (#2571). */}
            {!reasonOpen && ((moveEntryRefusal && canEditContent) || canForceMove) && <div className="flex flex-col items-start gap-1">
            {moveEntryRefusal && canEditContent && (
              // "Fill in" (#2571): the peek holds no field editors, so it opens the board's fill dialog for the
              // refused target column, which lists every unmet item. The card sheet's own markers name the
              // card's current column, so the card is only the fallback with no dialog host.
              <button
                type="button"
                onClick={() => {
                  if (onEntryFillIn) {
                    setMoveOpen(false);
                    onEntryFillIn({
                      cardId: card.id, columnId: targetColumn, swimlaneId: targetSwimlane, position: 9999, gatesPassed: targetGates,
                      columnName: moveEntryRefusal.column_name, unmet: moveEntryRefusal.unmet,
                    });
                  } else onOpenCard(card);
                }}
                disabled={moving}
                className="max-sm:min-h-11 text-xs font-medium text-info underline transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded disabled:opacity-40"
              >Fill in</button>
            )}
            {canForceMove && (
              <button
                ref={overrideLinkRef}
                type="button"
                aria-describedby={refusalId}
                onClick={() => (overrideNeedsReason ? setReasonOpen(true) : void forceMove())}
                aria-disabled={moving}
                className="max-sm:min-h-11 text-xs text-warning-on-tint hover:text-fg underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
              >{moving ? "Moving anyway…" : overrideLabel(eligibility)}</button>
            )}
            </div>}
            {reasonOpen && overrideNeedsReason && (
              <OverrideReasonForm
                busy={moving}
                escapePriority={36.5}
                onSubmit={(reason) => void forceMove(reason)}
                onCancel={() => {
                  refocusOverride.current = true;
                  setReasonOpen(false);
                }}
              />
            )}
            {!reasonOpen && <div className="flex gap-2">
              <button ref={moveSubmitRef} type="button" aria-disabled={moving || undefined} onClick={submitMove} aria-describedby={forceHint ? `${refusalId}-hint` : undefined} className="aria-disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-button-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis bg-button-primary hover:bg-button-primary-hover text-on-primary rounded-md px-3 py-2 text-sm font-medium min-h-[44px] sm:min-h-0">{moving ? "Moving..." : "Move card"}</button>
              <button type="button" disabled={moving} onClick={closeMoveForm} className="disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-primary-emphasis text-fg-secondary hover:text-fg rounded-md px-3 py-2 text-sm min-h-[44px] sm:min-h-0 hover:bg-surface-hover">Cancel</button>
            </div>}
          </div>
        )}
        <div className="flex gap-2">
          <button ref={openRef} type="button" onClick={() => onOpenCard(card)} className="focus:outline-none focus:ring-2 focus:ring-primary-emphasis bg-button-primary hover:bg-button-primary-hover text-on-primary rounded-md px-4 py-2 text-sm font-medium min-h-[44px] sm:min-h-0">Open card</button>
          {canEdit && !moveOpen && (
            <button
              type="button"
              ref={moveBtnRef}
              data-focus-fallback={`card-summary-move-${card.id}`}
              // § Withheld actions: aria-disabled keeps it in the tab order, the reason is in text below.
              aria-disabled={movesPaused || undefined}
              aria-describedby={movesPaused ? "card-summary-moves-paused" : undefined}
              onClick={movesPaused ? undefined : () => { setTargetKey(null); setGateReason(""); setTargetSwimlane(null); setMoveError(null); setMoveRefusalFrom(null); setMoveOpen(true); }}
              className="focus:outline-none focus:ring-2 focus:ring-primary-emphasis border border-line-strong text-fg hover:bg-surface-hover aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent rounded-md px-4 py-2 text-sm min-h-[44px] sm:min-h-0"
            >
              Move to…
            </button>
          )}
        </div>
        {/* Never native `disabled`: a pending or just-emptied step keeps focus; `reorder` guards the press (#2611). */}
        {canReorder && (
          <div className="mt-2 flex gap-2" data-testid="card-summary-reorder">
            <button type="button" aria-disabled={movesPaused || moving || cellOrder.earlier === null || undefined} aria-describedby={movesPaused ? "card-summary-moves-paused" : undefined} onClick={movesPaused ? undefined : () => void reorder(-1)} className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent focus:outline-none focus:ring-2 focus:ring-primary-emphasis border border-line-strong text-fg hover:bg-surface-hover rounded-md px-4 py-2 text-sm min-h-[44px]">Move earlier</button>
            <button type="button" aria-disabled={movesPaused || moving || cellOrder.later === null || undefined} aria-describedby={movesPaused ? "card-summary-moves-paused" : undefined} onClick={movesPaused ? undefined : () => void reorder(1)} className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent focus:outline-none focus:ring-2 focus:ring-primary-emphasis border border-line-strong text-fg hover:bg-surface-hover rounded-md px-4 py-2 text-sm min-h-[44px]">Move later</button>
          </div>
        )}
        <p role="alert" className={reorderError ? "mt-2 text-sm text-danger" : "sr-only"}>{reorderError}</p>
        {canEdit && movesPaused && (
          <p id="card-summary-moves-paused" className="mt-2 text-sm text-fg-secondary">Moves are paused while the board is offline.</p>
        )}
      </div>
      </div>
    </div>
    </div>
  );
}

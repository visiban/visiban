import { Fragment, useId, useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo, useContext, memo } from "react";
import { limitBlockedMessage } from "../Board/moveBlockedMessages";
import { entryFaceText } from "../../utils/entryRequirements";
import LockGlyph from "./LockGlyph";
import CardParentPath from "./CardParentPath";
import { CardChildrenCount, CardChildrenCountSkeleton } from "./CardChildrenRollup";
import { useRollupLoading } from "./rollupLoading";
import { LINKED_CARD_HIDDEN } from "./cardParent";
import { checklistFaceSuffix, checklistToday } from "../../utils/checklistFaceSuffix";
import { createPortal } from "react-dom";
import { useDraggable } from "@dnd-kit/core";
import type { Card, CardDensity, Column, CustomFieldDefinition } from "../../types";
import { staleClock, staleWhyText } from "../../utils/staleClock";
import { isWaiting, waitingOn } from "../../utils/cardWaiting";
import { effectiveStaleDays, staleSummary, staleReaderFact, staleFaceIsShort, staleCueLabel } from "../../utils/staleness";
import { colorForPriority, readableTextOn, PRIORITY_HIGH_DIMMED_FILL } from "../../constants/colors";
import {
  blockedIndicatorLabel, isCardBlocked, isManuallyBlocked,
} from "../../utils/blockedState";
import Avatar from "../Common/Avatar";
import { formatDueDate, todayInTimezone } from "../../utils/date";
import { agingReference, agingTint, formatAgingTooltip, isStaleStage, staleBadgeToneClass, urgencyBadgeToneClass } from "../../utils/agingTint";
import AgingCue from "./AgingCue";
import CardCompactRow, { type CompactSignal, type CompactValue } from "./CardCompactRow";
import { NEEDS_REASSIGNMENT_LABEL, needsReassignmentReasonText, useNeedsReassignment } from "../Board/needsReassignment";
import UrgencyGlyph from "./UrgencyGlyph";
import { buildCardStatusLine, buildPlannedStatusLine, type CardStatusKind } from "../../utils/cardStatusLine";
import { classifyCardUrgency } from "../../utils/cardUrgency";
import { instanceTimezone } from "../../utils/instanceTimezone";
import CardPeekPopover from "./CardPeekPopover";
import { CARD_ACTIVITY_EVENT, type CardActivityRequest } from "../../utils/cardActivityRequest";
import HoverEscape from "./HoverEscape";
import { useHoverGrace } from "../../hooks/useHoverGrace";
import { CardFaceClockContext } from "./cardFaceClock";
import { sameJson } from "../../utils/sameJson";
import { useArrivalCue } from "../../utils/arrivalCue";
import CustomFieldQuickEditPopover from "./CustomFieldQuickEditPopover";
import CustomFieldLink from "./CustomFieldLink";
import MultiSelectChips from "./MultiSelectChips";
import { explicitChoiceColor, formatCustomFieldValue, formatNumberCompact, isValidForType, normalizeUrl, parseMultiSelect, urlDisplayHostname, thresholdCrossing, thresholdPhrase } from "../../utils/customFieldValue";
import { usePeople } from "../../contexts/PeopleContext";
import { personName } from "../../utils/people";
import ThresholdMark from "./ThresholdMark";
import { ChoiceBadge, ChoiceDot } from "./ChoiceValue";
import { getCard, updateCard } from "../../api/cards";
import { useToast } from "../../contexts/useToast";
import { useMountedRef } from "../../hooks/useMountedRef";
import { PROVIDER_LABELS, isHttpUrl } from "../../utils/externalRef";
import ExternalRefGlyph from "./ExternalRefGlyph";
import type { CardMenuAnchor } from "./CardContextMenu";
import TrackChips, { DimensionChips, GateProgress } from "./TrackChips";
import { attentionText, checkOptions, checkStateOf, dimensionsNeedingAttention, pinnedDimensionStates } from "../../utils/dimensionChips";
import { checkStateLabel, isDimensionField, type CardTrackState } from "../../utils/stages";
import { activeDueDate } from "../../utils/plannedFields";
import { useCardSections, useWeightLimitActive } from "../Board/cardSections";
import { buildAttention, leadLineText, secondaryLabel, staleCallout } from "../../utils/cardAttention";
import { chipValueFits, CHIP_CHROME_PX, DENSE_FIELD_SHARE, fitChips, FACE_BUDGET, pinnedNameLegible, type ChipKind } from "../../utils/cardFaceBudget";
import { measureTextPx } from "../../utils/textWidth";
import { contentWidth, useContentWidth } from "../../hooks/useContentWidth";
import { textPx, useRowDropPlan, visibleTextPx } from "../../hooks/useRowDropPlan";
import { DENSE_ORDER, type RowDropId } from "./rowDrop";
import { LONG_PRESS_SLOP_PX } from "../../utils/longPress";
import { BlockedFilledIcon, CheckIcon } from "../Common/StatusIcons";
import { singleKeyShortcutBlocked } from "../../utils/singleKeyShortcuts";



const EMPTY_DEFS: CustomFieldDefinition[] = [];

interface Props {
  card: Card;
  /** `{ peek: true }` (Shift+click, Shift+Enter, the Summary menu action) asks for the card summary (#2358, #2892). */
  onClick?: (opts?: { peek?: boolean }) => void;
  overlay?: boolean;
  selected?: boolean;
  highlighted?: boolean;
  /**
   * This card is the one open in the card detail sheet (#1914): a 2px
   * `primary-emphasis` border plus a 2px ring at a 2px offset, and
   * `aria-current="true"`, so color is never the only signal. Takes
   * precedence over the selection and highlight rings while it lasts.
   */
  current?: boolean;
  onSelect?: () => void;
  /**
   * Per-board card layout density (#961, #2272). Drives how much metadata renders on
   * the card face. ``comfortable`` (default) is a status line, one label, chips and
   * assignee. ``standard`` adds due date, weight, attachments and a second label.
   * ``dense`` is ONE row: title, short status, the first pinned field, assignee;
   * everything else is carried as screen-reader text and by the hover peek.
   * Default is ``comfortable`` so any caller that forgets to pass the prop (e.g. drag
   * overlay constructed without a board) degrades gracefully.
   */
  density?: CardDensity;
  userTimezone?: string;
  /** #445: the viewer, for the checklist "mine" suffix. Absent: no "mine" suffix. */
  currentUserId?: number;
  userDateFormat?: string;
  /** When true, the card is non-interactive: no drag, no hover lift, no onClick. Used on the share page. */
  readOnly?: boolean;
  /** #3174: a Member may not move this card (assigned to someone else, not theirs): no drag, menus stay. */
  moveRefused?: boolean;
  /** When true, the hover peek never starts or renders (#1918). BoardView sets it
   *  for every card while the card detail sheet is open, because a floating peek
   *  would cover the fields being edited. Not folded into `readOnly`: hover lift,
   *  `hovered` styling, click-to-swap and the aging tooltip all stay live. */
  peekSuppressed?: boolean;
  /** #2104: a touch hold, then lift, opens the card as a tap does, without waiting for the browser's click.
   *  Only PhoneBoard sets it. Not keyed off `peekSuppressed`, which the grid also sets while a card is open. */
  openOnHold?: boolean;
  /** When true, renders a compact single-line card with reduced padding (per-user layout pref, distinct from density). */
  compact?: boolean;
  staleness_threshold_days?: number;
  stale_warning_pct?: number;
  /** The card's column (#2913): its effective threshold drives the aging ramp, and its name and source are
   *  named in the tooltip. Omitted: the board's `staleness_threshold_days` applies (still used by the child
   *  rollup's idle line either way). */
  staleColumn?: Pick<Column, "name" | "is_done" | "effective_staleness_threshold_days" | "staleness_source">;
  /** The card sits in a done column (`column.is_done`): it is finished, so it
   *  gets no aging tint, no aging tooltip and no "Stale" badge (#1841). */
  inDoneColumn?: boolean;
  /** Every board custom field definition (#371) — not pre-filtered; this
   *  component filters to pinned (`show_on_card`) ones for the chip row and
   *  passes the full list through to `CardPeekPopover` for the non-pinned
   *  ones. */
  customFieldDefinitions?: CustomFieldDefinition[];
  boardId?: number;
  /**
   * Visibility-only twin of the quick-edit opt-in (#2193): the drag overlay
   * gets no `boardId`/`onCardUpdated` (it must stay inert) but must still
   * render the same empty-pinned ghost chips as the in-cell card, or the
   * dragged preview's height differs. Never makes anything interactive.
   */
  canEdit?: boolean;
  /** #3194: board admins see the stale threshold and its source; everyone else sees the fact only. Absent = reader. */
  canConfigureColumns?: boolean;
  /**
   * Called after a quick-edit write succeeds, with the full updated card —
   * same shape as the WS `card.updated` → `onCardUpdated` path in
   * `BoardView`, which already replaces the full card by id in local state.
   * Quick-edit chips (checkbox/dropdown) are interactive only when this is
   * provided; omit it (as the share-page / read-only call sites do) to get
   * plain, non-interactive chips.
   */
  onCardUpdated?: (card: Card) => void;
  /**
   * Opens the card context menu (#2059) for this card at `anchor`: right-click,
   * `Menu` / `Shift+F10` while the card has focus, or the `⋯ More actions`
   * button at coarse pointer. One stable callback for every card (it takes the
   * card), so the memo comparator stays cheap. Omit it and none of those paths
   * exist (share page, drag overlay, while the card detail sheet is open).
   */
  onOpenMenu?: (card: Card, anchor: CardMenuAnchor) => void;
  /** The context menu is open on this card alone (outside the selection): a
   *  transient `ring-info` outline marks what it will act on (#2059). */
  contextTarget?: boolean;
  /** Track states for this card on its stage (#1920); omit or [] for none. */
  trackStates?: CardTrackState[];
  /** Spell the track state out on each chip ("Technical: done"), phone width. */
  trackStatesSpelledOut?: boolean;
  /** The lane's not-applicable dimension ids, for the hover peek's Dimensions row (#2617). */
  laneNotApplicableIds?: number[];
  /** Gate progress (#1102) when a split stage renders at normal width. */
  gateProgress?: { index: number; names: string[] } | null;
  /** #2656: entry requirements of the card's current column it does not meet in its lane (0 hides the line). */
  entryUnmet?: number;
  /** #970: one of the example cards a new board starts with: a dashed border, and "Example card." in its name. */
  isExample?: boolean;
}

/** True when focus arrived by keyboard. Falls back to true where `:focus-visible` is unsupported. */
function isKeyboardFocus(el: HTMLElement): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

// Custom comparator for React.memo: a refetch hands every card a new object, so the card is compared
// by content. The whole card, not a list of the fields the face reads (#3371): the face, its hover
// peek and its menus read most of them, and one missing from a list is a face that stays stale.
function arePropsEqual(prev: Props, next: Props): boolean {
  return (
    sameJson(prev.card, next.card) &&
    prev.onClick === next.onClick &&
    prev.overlay === next.overlay &&
    prev.selected === next.selected &&
    prev.highlighted === next.highlighted &&
    prev.current === next.current &&
    prev.onSelect === next.onSelect &&
    prev.density === next.density &&
    prev.userTimezone === next.userTimezone &&
    prev.currentUserId === next.currentUserId &&
    prev.userDateFormat === next.userDateFormat &&
    prev.readOnly === next.readOnly &&
    prev.moveRefused === next.moveRefused &&
    prev.peekSuppressed === next.peekSuppressed &&
    prev.openOnHold === next.openOnHold &&
    prev.compact === next.compact &&
    prev.staleness_threshold_days === next.staleness_threshold_days &&
    prev.stale_warning_pct === next.stale_warning_pct &&
    prev.staleColumn?.name === next.staleColumn?.name &&
    prev.staleColumn?.is_done === next.staleColumn?.is_done &&
    prev.staleColumn?.effective_staleness_threshold_days === next.staleColumn?.effective_staleness_threshold_days &&
    prev.staleColumn?.staleness_source === next.staleColumn?.staleness_source &&
    prev.inDoneColumn === next.inDoneColumn &&
    prev.customFieldDefinitions === next.customFieldDefinitions &&
    prev.boardId === next.boardId &&
    prev.canEdit === next.canEdit &&
    prev.canConfigureColumns === next.canConfigureColumns &&
    prev.onCardUpdated === next.onCardUpdated &&
    prev.onOpenMenu === next.onOpenMenu &&
    prev.contextTarget === next.contextTarget &&
    // Sub-columns and tracks (#2278): a remap or a track value change must
    // repaint the chips and the progress bar. Compared by content, since the
    // phone board derives a fresh array per render.
    prev.trackStatesSpelledOut === next.trackStatesSpelledOut &&
    sameIds(prev.laneNotApplicableIds, next.laneNotApplicableIds) &&
    sameTrackStates(prev.trackStates, next.trackStates) &&
    sameGateProgress(prev.gateProgress, next.gateProgress) &&
    (prev.entryUnmet ?? 0) === (next.entryUnmet ?? 0) &&
    Boolean(prev.isExample) === Boolean(next.isExample)
  );
}

/** Compares by content: the swimlane serializer hands a fresh array on every board reload (#1924). */
function sameIds(a: number[] | undefined, b: number[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((id, i) => id === b[i]);
}

function sameTrackStates(a: CardTrackState[] | undefined, b: CardTrackState[] | undefined): boolean {
  if (a === b) return true;
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  return x.every((t, i) => t.id === y[i].id && t.name === y[i].name && t.state === y[i].state && t.fromLane === y[i].fromLane && Boolean(t.notSet) === Boolean(y[i].notSet));
}

function sameGateProgress(a: Props["gateProgress"], b: Props["gateProgress"]): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  return a.index === b.index && a.names.length === b.names.length && a.names.every((n, i) => n === b.names[i]);
}

// Keys that never end a hover (#2508): they arm a click (Shift+click opens the
// summary, #2358, #2892) rather than act on their own.
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);
// #2920: the touch long-press that opens the read-only summary. 500 ms is the platform long-press convention and sits
// past dnd-kit's 250 ms touch drag start; the slop (LONG_PRESS_SLOP_PX, shared with BoardView's drop handler) is a
// little above TOUCH_ACTIVATION's 5 px tolerance, so a press that did not move enough to drag still counts. The guard
// swallows the click the browser sends after the release.
const LONG_PRESS_MS = 500;
const LONG_PRESS_CLICK_GUARD_MS = 700;
// #2104: a hold that starts on one of these belongs to the control, not the card. Quick-edit chips are
// `role="button"` spans that let pointerdown bubble, so stopping propagation cannot be relied on.
const HOLD_EXCLUDED = 'a, button, input, select, textarea, label, [role="button"], [role="checkbox"], [role="link"]';

const isTypingTarget = (t: EventTarget | null) =>
  t instanceof HTMLElement && !!t.closest('input, textarea, select, [contenteditable="true"]');

// #2920: the drag a touch long-press starts ends in a re-render that remounts the card (dnd-kit drop; observed in Chromium
// touch emulation), which would throw away the peek the release just opened. The release records the card here and
// the remounted instance reopens the peek. Module-level because component state is exactly what is lost.
const longPressPeekPending = { id: 0, at: 0 };
const LONG_PRESS_REMOUNT_WINDOW_MS = 1200;

/**
 * The due-date text that shares the status line (about "Overdue Nov 12"), reserved before the 180px check (#3200).
 * An estimate, not a measurement: it was picked by hand while building #3200 (about the width of "Overdue Nov 12"
 * at `text-xs` plus the gap) and never measured against every date format or locale, so a longer due-date label can
 * exceed it and the long face may then be kept one step too long. Re-measure if the date formats change.
 */
const STALE_DUE_RESERVE_PX = 90;

// #3314: the Dense Reassign chip's short form in a narrow row: the swap arrows, in the same bordered warning chip.
const NEEDS_REASSIGNMENT_SHORT = "⇄";

// #3314: the lead of the Dense one-row face's metadata cluster. `shrink-0 whitespace-nowrap` keeps its text on one line
// and its box at content width, so neighbors never overprint it; the row (`flex-wrap overflow-hidden`, one line tall)
// wraps an item that does not fit onto a second, clipped line, so items drop whole, last first. With a pinned field the
// drop plan drops the lead's word itself (#2924, DENSE_WORD_DROPPED); without one, inside the lead `flex-wrap h-4` (with the lead's `max-w-full`) does the same to the word (glyph stays, word drops; the word and its
// sr-only twin stay in the DOM for the accessible name).
// #3317: the Compact row's vertical padding per density, so the card is 36 / 30 / 26 px with its 1 px borders.
/** The `ring-*` classes paint through `box-shadow`, so an inline one must list their layers or it hides them (#3576). */
const RING_LAYERS = "var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000)";
const COMPACT_PY: Record<CardDensity, string> = { comfortable: "py-[7px]", standard: "py-1", dense: "py-[3px]" };
const DENSE_ITEM_CLASS = "shrink-0 whitespace-nowrap flex-wrap content-start h-4 overflow-hidden";
// #3329: a dropped callout or glyph goes after everything that stays, onto the row's clipped second line.
const DENSE_DROPPED: readonly (readonly [RowDropId, string])[] = [
  ["callout", "[&>[data-drop-id=callout]]:order-[10]"],
  ["sec-overdue", "[&>[data-drop-id=sec-overdue]]:order-[10]"],
  ["sec-due-soon", "[&>[data-drop-id=sec-due-soon]]:order-[10]"],
  ["sec-stale", "[&>[data-drop-id=sec-stale]]:order-[10]"],
  ["sec-entry", "[&>[data-drop-id=sec-entry]]:order-[10]"],
];
// #2924: the lead's word drops so the `+1` stays; only its glyph is drawn, and the word is still spoken.
const DENSE_WORD_DROPPED = " [&_[data-drop-word]]:sr-only [&>[data-drop-fixed]]:content-center";
// #2924: a lead with no glyph (planned, entry requirements) ellipsizes a little earlier, beside the `+1`.
const DENSE_TEXT_LEAD_CAP = " [&>[data-drop-text]]:max-w-[calc(100%-1.25rem)]";
// #2924: in a row this narrow the lead's glyph, the `+1`, a three-digit weight and the owner can need more than the
// wrapper's 60%; they may have all the title's 3rem (and its 4 px gap) leaves.
const DENSE_NARROW_WRAP = " [@container(min-width:6.5rem)_and_(max-width:8.5rem)]:max-w-[max(60%,calc(100%-3.25rem))]";
// #3329: the field or `+1` that is not drawn: out of flow, unseen, unfocusable, still measurable.
const DENSE_ALT_CLASS = " absolute left-0 top-0 invisible";

/** What the card root takes from dnd-kit's `useDraggable`, handed down by `CardItem`. */
type Draggable = ReturnType<typeof useDraggable>;
interface FaceProps extends Props {
  dragAttributes: Draggable["attributes"];
  dragListeners: Draggable["listeners"];
  setNodeRef: Draggable["setNodeRef"];
  isDragging: boolean;
}

function areFacePropsEqual(prev: FaceProps, next: FaceProps): boolean {
  return (
    prev.isDragging === next.isDragging &&
    prev.dragAttributes === next.dragAttributes &&
    prev.dragListeners === next.dragListeners &&
    prev.setNodeRef === next.setNodeRef &&
    arePropsEqual(prev, next)
  );
}

/**
 * A card, and its drag binding (#3372). `useDraggable` reads a dnd-kit context that carries the drop
 * target, so whoever calls it re-renders each time a dragged card crosses into another cell, and
 * `memo` cannot stop a context. Only this shell calls it; `CardFace` gets the four values it needs,
 * which stay the same for every card except the one picked up. Same shape as `DropRegistrar` in
 * `BoardCell`. Never read a dnd-kit hook in `CardFace`.
 */
const CardItem = memo(function CardItem(props: Props) {
  // Called for a readOnly card too (hook rules), but disabled, so it is non-draggable.
  // role="group", not dnd-kit's default "button" (#2560): the face holds the selection checkbox,
  // More actions, quick-edit chips and the MR/PR link, and a button's children are
  // presentational, so axe `nested-interactive` (WCAG 4.1.2) failed. The root stays a tab stop.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: props.card.id, disabled: !!(props.readOnly || props.moveRefused), attributes: { role: "group" },
  });
  return <CardFace {...props} dragAttributes={attributes} dragListeners={listeners} setNodeRef={setNodeRef} isDragging={isDragging} />;
}, arePropsEqual);

const CardFace = memo(function CardFace({ dragAttributes, dragListeners: listeners, setNodeRef, isDragging, card, onClick, overlay, selected, highlighted, current = false, onSelect, density = "comfortable", userTimezone = "", currentUserId, userDateFormat = "MM/DD/YYYY", readOnly = false, peekSuppressed = false, openOnHold = false, compact = false, staleness_threshold_days = 14, stale_warning_pct = 50, staleColumn, inDoneColumn = false, customFieldDefinitions: allFieldDefinitions = EMPTY_DEFS, boardId, canEdit = false, canConfigureColumns = false, onCardUpdated, onOpenMenu, contextTarget = false, trackStates, trackStatesSpelledOut = false, gateProgress = null, entryUnmet = 0, laneNotApplicableIds, isExample = false }: FaceProps) {
  // Re-reads the clock below when the board's coarse tick moves (#3371); the value itself is not used.
  const faceClock = useContext(CardFaceClockContext);
  const people = usePeople();
  // Dimension fields (#1921) never render as pinned value chips; pinned ones are state chips (#1922, DimensionChips).
  // #2891: the board's card section switches (display only; all on without a provider).
  const sections = useCardSections();
  const weightLimitActive = useWeightLimitActive();
  const checklistTotal = sections.checklist ? card.checklist_total : 0;
  const customFieldDefinitions = useMemo(() => allFieldDefinitions.filter((d) => !isDimensionField(d)), [allFieldDefinitions]);
  const pinnedDimensions = useMemo(() => pinnedDimensionStates(card, allFieldDefinitions, trackStates, laneNotApplicableIds), [card, allFieldDefinitions, trackStates, laneNotApplicableIds]);
  const dimensionAttention = useMemo(
    () => dimensionsNeedingAttention(card, allFieldDefinitions, todayInTimezone(instanceTimezone()), laneNotApplicableIds),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- faceClock is a re-compute trigger for the clock read above
    [card, allFieldDefinitions, laneNotApplicableIds, faceClock],
  );
  const dimensionChipsVisible = !compact && density !== "dense";
  const dimensionSrText = [
    ...pinnedDimensions.map((d) => `${d.name}: ${checkStateLabel(d)}.`),
    dimensionAttention.length > 0 ? `${attentionText(dimensionAttention.length)}: ${dimensionAttention.join(", ")}.` : "",
  ].filter(Boolean).join(" ");
  // Per-density visibility booleans (#961, #2272). The decision tree:
  //   comfortable → status line, one label, checklist, assignee
  //   standard    → adds due date (when not in the status line), weight (>1), attachments, second label
  //   dense       → one row (see `denseRow`); the booleans below only gate the non-dense faces
  // The middle tier is named ``standard`` rather than ``compact`` to avoid
  // colliding with the per-user *Card layout: Compact / Expanded* toolbar pref.
  // #2892: weight shows only while an enforced limit uses it (and its section is on); due date is a footer slot at every tier.
  const showWeight = sections.weight && weightLimitActive;
  // The first pull/merge request reference (#352), glyph and ref at every tier (#2892).
  const showExternalRefText = true; // the reference reads at every tier (#2892)
  const externalRef = sections.pull_requests ? (card.external_ref ?? null) : null;
  const linkFileCount = (card.reference_count ?? 0) + card.attachment_count;
  // #3174: never dnd-kit's aria-disabled on the root. A card the viewer can't move still opens, takes comments
  // and has its card menu, so announcing the whole card as unavailable is wrong; the can't-move state lives on
  // the move controls (Move to… names who to ask, #3236) and the drag stays off.
  const attributes = { ...dragAttributes, "aria-disabled": undefined };
  const [hovered, setHovered] = useState(false);
  const bodyId = useId();
  // #3203 — the Needs reassignment cue, board admins only: the map is null for everyone else and
  // never comes from the card payload. The overlay copy (drag) shows no cue.
  const needsReassignmentMap = useNeedsReassignment();
  const reassignReason = overlay ? undefined : needsReassignmentMap?.get(card.id);
  const hintId = useId();
  // Quick-edit dropdown popover state (#371) — which pinned field's chip
  // opened it, and the chip's own rect for anchoring. Checkbox chips toggle
  // directly on click with no popover.
  const [quickEditFieldId, setQuickEditFieldId] = useState<number | null>(null);
  const [quickEditAnchor, setQuickEditAnchor] = useState<DOMRect | null>(null);
  const quickEditTrigger = useRef<HTMLElement | null>(null);
  const quickEditTriggerEl = useCallback(() => quickEditTrigger.current, []);
  const closeQuickEdit = useCallback(() => setQuickEditFieldId(null), []);
  // #3491: values picked for a check from its chip and still being saved, by field id.
  const [pendingChecks, setPendingChecks] = useState<Readonly<Record<number, string>>>({});
  const { notify, dismiss } = useToast();
  // Tracks tooltip visibility for the aging indicator. We manage this with
  // local state rather than wrapping the card in <Tooltip> (a sibling overlay
  // keeps the draggable root's ref={setNodeRef} untouched and needs no wrapper).
  const [showTooltip, setShowTooltip] = useState(false);
  // #3452: the tooltip is hoverable, so the hover ends a beat after the pointer leaves the card or the tooltip.
  const { cancel: cancelHoverEnd, later: endHoverLater } = useHoverGrace();
  const tooltipRef = useRef<HTMLDivElement>(null);

  // #2892: someone else moved this card a moment ago: a ring and the word "Moved" for 4 s.
  const arrived = useArrivalCue(card.id) && !overlay;
  // --- Card peek state ---
  // Internal peek state — no prop changes needed, so arePropsEqual doesn't need updating.
  const [peekVisible, setPeekVisible] = useState(false);
  // Captured DOMRect of the card element at hover-start time, stored as state so
  // the popover re-renders at the correct position even if the card scrolls.
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [peekMinTop, setPeekMinTop] = useState<number | null>(null);
  // Ref to the card's outer div so we can capture its bounding rect on hover.
  const cardRef = useRef<HTMLDivElement>(null);
  // Context menu (#2059): the pointer type of the last press, so a touch
  // long-press (dnd-kit's drag start, #1287) never opens the menu, and the
  // time a key opened it, so the native `contextmenu` event the Menu key and
  // Shift+F10 also fire does not open it a second time.
  const lastPointerType = useRef<string | null>(null);
  const keyboardMenuAt = useRef(0);
  const rectAnchor = (el: HTMLElement): CardMenuAnchor => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left };
  };
  const menuEnabled = !!onOpenMenu && !readOnly && !overlay;
  // The card's keys, as its accessible description (#2560): a group does not announce that it opens.
  // It replaces dnd-kit's "press space to pick up" text, which is false here (the board has no
  // KeyboardSensor, and Space opens the card).
  const keyHint = !readOnly && onClick
    ? `Press Enter to open, or Shift+Enter for a summary.${menuEnabled ? " Press Shift+F10 for card actions." : ""}`
    : null;
  // Ref to the peek timer so we can clear it on mouseleave / drag start.
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // #1305 — mouseleave/drag-start already clear this timer during normal
  // interaction, but a card can also unmount directly out from under a
  // pending hover (e.g. a WebSocket move/delete broadcast while the pointer
  // is still resting on it), which neither of those handlers would see.
  useEffect(() => {
    return () => {
      if (peekTimer.current !== null) clearTimeout(peekTimer.current);
    };
  }, []);

  // Combine dnd-kit's setNodeRef with our own cardRef using a stable callback ref.
  // setNodeRef is stable for the lifetime of the draggable hook instance.
  const compositeRef = useCallback(
    (el: HTMLDivElement | null) => {
      setNodeRef(el);
      (cardRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
    },
    [setNodeRef],
  );

  // Disabled when: readOnly, overlay prop set. isDragging is checked at render.
  // #2951: no peek while this card's menu is open; it would cover the menu.
  // Reopen a long-press peek that a remount threw away (see longPressPeekPending).
  useEffect(() => {
    if (overlay || longPressPeekPending.id !== card.id || Date.now() - longPressPeekPending.at > LONG_PRESS_REMOUNT_WINDOW_MS) return;
    if (cardRef.current) {
      setAnchorRect(cardRef.current.getBoundingClientRect());
      setPeekMinTop(cardRef.current.closest("[data-board-scroll]")?.getBoundingClientRect().top ?? null);
      setPeekVisible(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only: a remount is the case this handles
  }, []);

  const peekAllowed = !(readOnly || overlay || peekSuppressed || contextTarget || quickEditFieldId !== null);
  const openPeekNow = () => {
    if (!cardRef.current) return;
    setAnchorRect(cardRef.current.getBoundingClientRect());
    // The board region's top (#2508): the peek slides up to stay on screen
    // (#1457) but never above this, so it never covers the toolbar or the
    // filter row. Read with the anchor, the same snapshot moment.
    setPeekMinTop(cardRef.current.closest("[data-board-scroll]")?.getBoundingClientRect().top ?? null);
    setPeekVisible(true);
  };
  const handleMouseEnter = () => {
    cancelHoverEnd();
    setHovered(true);
    setShowTooltip(true);
    if (!peekAllowed) return;
    if (peekTimer.current !== null) clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(openPeekNow, 600);
  };

  // #2920: a touch long-press opens the read-only summary, the touch twin of the 600 ms pointer rest. A held touch is
  // also dnd-kit's drag start (TOUCH_ACTIVATION, 250 ms), so the summary opens on release, and only when the finger
  // stayed within LONG_PRESS_SLOP_PX for LONG_PRESS_MS: a real drag moves and never opens it, and a tap is too short.
  // The click the browser sends after that release must not also open the card.
  // #2104: with `openOnHold` (phone layout) the same release opens the card instead. Real iOS Safari and Android
  // Chrome likely send no click after a long hold, so it cannot wait for one (not reproduced on a device).
  const holdOpened = useRef(false);
  const longPress = useRef<{ x: number; y: number; t: number } | null>(null);
  const longPressOpenedAt = useRef(0);
  const longPressMoved = (lp: { x: number; y: number }, e: React.PointerEvent) =>
    Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > LONG_PRESS_SLOP_PX;

  // The one teardown for every way a hover ends (#2508): the card's own
  // mouseleave, the peek's mouseleave, and the window-level guard below. Before
  // it, the peek's mouseleave hid the peek but left the timer and `hovered`
  // alone, so the two ends of a hover disagreed about what was still live.
  const endHover = useCallback(() => {
    cancelHoverEnd();
    longPressPeekPending.id = 0;
    setHovered(false);
    setShowTooltip(false);
    if (peekTimer.current !== null) {
      clearTimeout(peekTimer.current);
      peekTimer.current = null;
    }
    setPeekVisible(false);
  }, [cancelHoverEnd]);
  // With the aging tooltip up, the pointer may be on its way to it: end late. A summary still waiting on its
  // timer is canceled now, so it cannot open after the pointer has left the card.
  const handleMouseLeave = useCallback(() => {
    if (!tooltipRef.current) { endHover(); return; }
    if (peekTimer.current !== null) { clearTimeout(peekTimer.current); peekTimer.current = null; }
    endHoverLater(endHover);
  }, [endHover, endHoverLater]);

  // #2508 — a hover (the aging tooltip and the hover peek)
  // must never outlive the pointer. React's onMouseLeave is synthesized from a
  // native `mouseout` on the card, and nothing else ends a hover: no key press,
  // scroll or window blur dismisses it. Demonstrated mechanism: the peek is
  // `position: fixed` and, with the pointer resting on it, keeps itself
  // open through its own onMouseEnter, so nothing but a leave would end it. Key, scroll, blur and press now end it.
  // (Chromium alone usually self-heals after a layout shift, which is why the
  // card-only path is not the cause.)
  // The peek is `fixed` at the rect captured
  // when it opened, so a scroll leaves it floating over whatever is there now,
  // the toolbar and filter row included. So, while a hover is live, one set of
  // window listeners re-checks it instead of trusting mouseleave alone: a
  // pointer move or press outside the card ends it (outside the peek too, for a
  // move, so the peek stays hoverable; a press on the peek keeps it, because
  // it holds the Edit button, #2920), and any scroll outside the card and peek, any
  // non-modifier key or the window losing focus ends it. Escape is the WCAG
  // 1.4.13 dismiss key; the other keys end it too because a key means the
  // user's attention has moved off the pointer (F opening the filter row is
  // the reported case). Modifier keys are exempt so Shift+click still lands on
  // the expanded card it was aimed at (#2358). The peek also never slides
  // above the board region (`peekMinTop`), so it cannot sit over the toolbar.
  const hoverLive = hovered || peekVisible;
  // #3155: true while there is hover content for Escape to dismiss. A ref: the aging tooltip's text
  // is computed further down.
  const hoverContentRef = useRef(false);
  const quickEditOpen = quickEditFieldId !== null;
  useEffect(() => {
    if (!hoverLive) return;
    const inCard = (t: EventTarget | null) => t instanceof Node && !!cardRef.current?.contains(t);
    const inPeek = (t: EventTarget | null) =>
      t instanceof Element ? !!t.closest("[data-card-peek]") : t instanceof Node && !!t.parentElement?.closest("[data-card-peek]");
    const inTip = (t: EventTarget | null) => t instanceof Node && !!tooltipRef.current?.contains(t);
    const inHover = (t: EventTarget | null) => inCard(t) || inPeek(t) || inTip(t);
    const onPointerMove = (e: Event) => { if (!inHover(e.target)) handleMouseLeave(); };
    // #2920: a press inside the summary keeps it (its Edit button must receive the click).
    const onPointerDown = (e: Event) => { if (!inHover(e.target)) endHover(); };
    const onScroll = (e: Event) => { if (!inHover(e.target)) endHover(); };
    // The card's own quick-edit list (#371) takes arrow keys while the pointer
    // may still rest on the card; collapsing the card under it would be wrong.
    // #3155: with the summary or aging tooltip up, Escape is left to its Escape stack entry. Ending the hover here
    // would unmount that entry before the key reaches it, and the page-level handler would navigate.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && hoverContentRef.current) return;
      // #761: Shift+A (plain A is the Analytics view) with the summary up opens this card's activity.
      // Never while typing: the pointer may rest on a card while a field elsewhere has focus.
      if (peekVisible && e.shiftKey && (e.key === "A" || e.key === "a") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !singleKeyShortcutBlocked(e) && !isTypingTarget(e.target) && card.uid) {
        e.preventDefault();
        const detail: CardActivityRequest = { uid: card.uid, title: card.title };
        window.dispatchEvent(new CustomEvent(CARD_ACTIVITY_EVENT, { detail }));
      }
      if (!quickEditOpen && !MODIFIER_KEYS.has(e.key)) endHover();
    };
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", endHover);
    return () => {
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", endHover);
    };
  }, [hoverLive, peekVisible, quickEditOpen, endHover, handleMouseLeave, card.uid, card.title]);

  // When dragging starts, clear the timer and hide peek immediately.
  // Using useEffect so we never call setState during render.
  useEffect(() => {
    if (isDragging) {
      if (peekTimer.current !== null) {
        clearTimeout(peekTimer.current);
        peekTimer.current = null;
      }
      setPeekVisible(false);
      setQuickEditFieldId(null);
    }
  }, [isDragging]);

  // #1918 — the card detail sheet opening clears a pending timer and unmounts a
  // visible peek in the same commit. Closing does nothing: the peek only comes
  // back on the next mouseenter.
  useEffect(() => {
    if (peekSuppressed) {
      if (peekTimer.current !== null) {
        clearTimeout(peekTimer.current);
        peekTimer.current = null;
      }
      setPeekVisible(false);
    }
  }, [peekSuppressed]);

  // #2951 — opening this card's menu ends the hover: a visible peek would sit
  // over the menu and a pending 600 ms timer would open one after it. The
  // direct endHover() calls on the ⋯ button and contextmenu cover the press
  // itself; this covers the parent flipping contextTarget on (e.g. keyboard).
  useEffect(() => {
    if (contextTarget) endHover();
  }, [contextTarget, endHover]);

  // Graduated aging ramp (#1841): agingTint is the single source for the stage,
  // the idle days and the tint classes — never recompute the ratio here.
  // A card in a done column is finished, not idle: no tint, tooltip or Stale
  // badge, whatever the server's is_stale says (it does not look at columns).
  // #2913: the column's own number (null = never stale), else the board default.
  const columnDays = staleColumn ? effectiveStaleDays(staleColumn, staleness_threshold_days) : staleness_threshold_days;
  const thresholdDays = columnDays ?? staleness_threshold_days;
  // #1842: while the card waits until a date it is not stale, whatever an older copy's is_stale says.
  const waiting = isWaiting(card);
  const cardStale = card.is_stale && !waiting;
  const aging = agingTint(inDoneColumn || columnDays === null ? null : agingReference(card), thresholdDays, stale_warning_pct, undefined, waiting);
  const { overlayClass, bodyOpacityClass, metaClass } = aging;
  const releasedOn = staleColumn ? staleClock(card, staleColumn as Column, userDateFormat)?.releasedOn ?? null : null;
  const agingTooltip = overlayClass !== null
    ? formatAgingTooltip(aging, thresholdDays, stale_warning_pct, card.is_stale, card.blocker_count, isManuallyBlocked(card),
        staleColumn && (canConfigureColumns
          ? { name: staleColumn.name, releasedOn, summary: staleWhyText(card, staleColumn as Column, staleness_threshold_days, userDateFormat, true) ?? staleSummary(columnDays, staleColumn.staleness_source, card.is_stale ? "stale" : "fresh") }
          : { name: staleColumn.name, reader: true, releasedOn, summary: staleReaderFact(aging.idleDays, staleColumn.name, columnDays, card.is_stale) }))
    : null;
  const hoverContentShown = peekVisible || (showTooltip && !!overlayClass && !!agingTooltip);
  hoverContentRef.current = hoverContentShown;

  // #2891: Due date off hides the date itself; Overdue and Due soon still derive from the stored date.
  const dueInfo = sections.due_date && card.due_date ? formatDueDate(card.due_date, userTimezone, userDateFormat) : null;
  const checklistSuffix = checklistTotal > 0
    ? checklistFaceSuffix(card, checklistToday(userTimezone), currentUserId)
    : null;
  // #2272, #2279: the face is calm: only an overdue card carries a colored
  // border. Priority and blocked (manual or by a relation) move into text (the
  // accessible name, the blocked indicator) and draw no border of their own.
  // The Classic preset id resolves to this face; there is no other.
  // #2272: the calm Dense tier is ONE row: title, short status, first pinned field (and the
  // assignee at the end). Everything else Dense used to carry moves to the hover peek.
  const rollupLoading = useRollupLoading(card.id);
  const denseRow = !compact && density === "dense";
  // #2906: Dense and the compact layout are both one row: glyph + short word + secondary glyphs, then
  // weight and owner (the budget table in #2892). The compact layout has no pinned-field slot.
  const oneRow = denseRow || compact;
  // #2910: the width a pinned chip's value is reserved against: the card body's content box, or the
  // Dense row (the container its 30% field slot is measured in). 0 = unknown (before layout, jsdom).
  const bodyRef = useRef<HTMLDivElement>(null);
  // Observed only on a card with a populated pinned value: a ghost's "—" always fits, so a card
  // without values needs no ResizeObserver (boards of 100+ cards, regression-check).
  const hasPinnedValue = !compact && customFieldDefinitions.some((d) => d.show_on_card && card.custom_field_values.some((v) => v.field_definition === d.id && v.value !== ""));
  const fitWidth = useContentWidth(bodyRef, hasPinnedValue, denseRow ? '[data-testid="card-dense-row"]' : null);
  // #2910: at Dense the field slot gets what the lead, glyphs, weight and owner leave of the right-hand
  // wrapper (`max-w-[60%]` of the row), not a fixed 30%. The glyphs, weight and owner never shrink. The sum
  // (plus the flex gaps) must be the same whether or not the slot is drawn, or the two states undo each other
  // forever (#3641); 0 = unknown (jsdom, first paint).
  const [denseOthersPx, setDenseOthersPx] = useState(0);
  const denseOthersRef = useRef(0);
  const denseRowRef = useRef<HTMLDivElement>(null);
  /** Reads that width from the DOM, keeps the state in step and returns it; null when there is no row to read. */
  const syncDenseOthers = (): number | null => {
    if (!denseRow || !hasPinnedValue) return null;
    const row = bodyRef.current?.querySelector<HTMLElement>('[data-testid="card-metadata-row"]');
    const wrap = row?.parentElement;
    if (!row || !wrap) return null;
    const inRow = Array.from(row.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.dropId !== "v1" && el.dataset.dropId !== "more" && !el.classList.contains("sr-only"));
    const inWrap = Array.from(wrap.children).filter((el): el is HTMLElement => el !== row && el instanceof HTMLElement);
    // Rounded up: the sum caps the field slot, and one rounded down lets the slot out by a fraction the row has not
    // got, so the drop plan would swap the field for its `+1`. (0.01: float noise on a whole width.)
    const up = (px: number) => Math.ceil(px - 0.01);
    const width = (el: HTMLElement) => Math.max(el.offsetWidth, up(el.getBoundingClientRect().width));
    // A dropped lead word (#2924) still counts, rounded as the whole lead is, so the sum is the
    // same whether the word shows or not and a resize that drops it costs one commit.
    const word = row.querySelector<HTMLElement>("[data-drop-word]");
    const lead = word && getComputedStyle(word).position === "absolute" ? word.parentElement : null;
    const wordPx = word && lead
      ? up(lead.getBoundingClientRect().width + (parseFloat(getComputedStyle(lead).columnGap) || 0) + textPx(word)) - width(lead)
      : 0;
    // #3641: a planned or entry lead is capped only while the `+1` is drawn (DENSE_TEXT_LEAD_CAP), so its box is narrower
    // in that state. It counts at its visible text's own width, which no drawn state changes.
    const itemPx = (el: HTMLElement) => (el.dataset.dropText !== undefined && Math.ceil(visibleTextPx(el))) || width(el);
    const sum = (els: HTMLElement[]) => els.reduce((n, el) => n + itemPx(el), 0);
    // gap-1 (4 px) between the row's items (the slot included) and between the wrapper's items.
    const next = wordPx + sum(inRow) + inRow.length * 4 + sum(inWrap) + inWrap.length * 4;
    // Compared against a ref: a setter called with the current value right after an update still costs a commit (#3329).
    if (denseOthersRef.current !== next) {
      denseOthersRef.current = next;
      setDenseOthersPx(next);
    }
    return next;
  };
  // No dependency list on purpose: what the row draws also depends on the card sections, the weight limit, the
  // done column and the clock-driven lead, none of which are props of this effect. It only sets state when the
  // measured number changed, so a stable row settles after one extra pass and never loops.
  useLayoutEffect(() => { syncDenseOthers(); });
  // #2347: with no hover the selection checkbox is always shown, so the first lines keep clear of it.
  // A selected card with the ⋯ menu already reserves more than that (menuReserve at coarse pointers).
  // #2892: the selection box sits top-left and ⋯ top-right, shown on hover or focus at fine pointers. At coarse pointers, where both are always shown, the title always clears them.
  // #2923: at fine pointers the title reserves the box's 20px only where the box stays put: on a selected card, and on
  // keyboard focus (the card itself, or a control in it, matching :focus-visible). Never on hover or pointer focus: a
  // mouse press focuses the card (it has tabIndex), and a reserve there would shift the title 20px on every press and
  // re-wrap it (#2892 rule). So the hover-revealed box is transient and may overlap the first letters of the title.
  // `group/card` is named so an outer `group` (a column, a lane) can never apply it to every card inside.
  // #2924: the Dense row sits inside the body's 10 px padding, so 34 px clears the 44 px ⋯ exactly (44 from the card's
  // inner edge); the other faces keep the full `pr-11`.
  // #3328: a Compact card about 167 px or less (content box 165 px) on touch (ordinary columns floor at a 148 px card, two-way sub-columns ~153)
  // has no room for pl-5 + pr-11 beside the flag, ⇄ and owner. There the ⋯ goes (tap opens the detail, a long press the
  // summary with Edit, Shift+F10 the menu) and the reserves shrink: pl-3 keeps the selection box, pr-0 frees the ⋯ lane.
  const menuPad = !menuEnabled ? "" : denseRow ? " [@media(pointer:coarse)]:pr-[34px]" : " [@media(pointer:coarse)]:pr-11";
  const narrowPad = !compact ? "" : `${onSelect ? " [@media(pointer:coarse)]:[@container_card_(max-width:165px)]:!pl-3" : ""}${menuEnabled ? " [@media(pointer:coarse)]:[@container_card_(max-width:165px)]:!pr-0" : ""}`;
  const selectionPad = `${onSelect ? ` [@media(pointer:coarse)]:pl-5 ${selected ? "pl-5" : "group-focus-visible/card:pl-5 group-has-[:focus-visible]/card:pl-5"}` : ""}${menuPad}${narrowPad}`;
  // The title's and parent line's room for the menu on a selected or focused card: 7rem, but never so much that less
  // than about 6rem is left (#3498). On a ~150 px card the fixed 7rem left no text width, one letter per line. The
  // floor is the 44 px ⋯ itself. % resolves against the card body, so cards from ~228 px up keep the full 7rem.
  const menuReserve = selected
    ? " [@media(pointer:coarse)]:pr-[clamp(2.75rem,calc(100%-6rem),7rem)]"
    : " [@media(pointer:coarse)]:group-focus-within:pr-[clamp(2.75rem,calc(100%-6rem),7rem)]";
  // A fragment outside the dense row, so every other face keeps its DOM byte for byte.
  const RowWrap: React.ElementType = oneRow ? "div" : Fragment;
  // The one pinned field the Dense row carries: the first (by position) that has a
  // value, else the first pinned field as a dashed ghost (#2193), so an unset
  // dropdown or checkbox can still be set from the card face without a second row.
  const denseFieldId = (() => {
    if (!denseRow) return null;
    const pinned = customFieldDefinitions.filter((d) => d.show_on_card).sort((a, b) => a.position - b.position);
    const withValue = pinned.find((d) => card.custom_field_values.some((v) => v.field_definition === d.id && v.value !== ""));
    return (withValue ?? pinned[0])?.id ?? null;
  })();
  // The Dense row ends with weight and owner (#2892); the full faces draw the owner last in the footer;
  // the compact layout keeps the absolutely-positioned bottom-right avatar (#1411).
  const avatarInRow = oneRow;
  const AvatarWrap: React.ElementType = avatarInRow ? "div" : Fragment;
  // The overdue rule (#2313): finished work (a Done column, or archived) is never overdue.
  const cardClosed = inDoneColumn || !!card.archived_at;
  // One clock reading for every classification in this render (#2393): the
  // badge, the status line and the border must classify the same instant, so a
  // midnight or due-soon boundary can never fall between two calls.
  const urgencyNow = Date.now();
  // A planned child's date is inactive (#2371): never overdue or due soon until it is released.
  const activeDue = activeDueDate(card);
  const isOverdueCard = classifyCardUrgency({ due_date: activeDue, closed: cardClosed, is_stale: false, last_moved_at: null }, urgencyNow)?.kind === "overdue";
  const priorityColor = colorForPriority(card.priority);
  const borderColor = isOverdueCard ? "rgb(var(--danger-emphasis))" : undefined;
  // Urgency now owns the border, so priority (otherwise read from its hue) goes
  // into the card's accessible name instead; the peek already states it.
  const prioritySuffix = sections.priority && card.priority !== "low"
    ? `, Priority: ${card.priority}`
    : "";
  const blockedLabel = isCardBlocked(card) ? blockedIndicatorLabel(card) : "";

  // The status line (#2272) is the one place the status shows,
  // at every density: a text line under the metadata at Comfortable, inline in
  // the row at Standard, a short form at Dense. The compact layout keeps the
  // AgingCue glyph and has no status line.
  // The compact layout's stale signal stays the AgingCue glyph before the title (#1843), so its lead
  // never takes the stale rung (one stale glyph per card, not two).
  // #3200: the stale line reads "Stale: 14 days in Review" and drops to "Stale 14d" only when less than
  // STALE_FACE_MIN_PX is left after the due date. Measured from the card body's width, so it switches once
  // (0 = unknown, before layout and in jsdom: the long form). Observed only on a card that can show it.
  const faceWidth = useContentWidth(bodyRef, !compact && !oneRow && cardStale && !inDoneColumn);
  const shortFace = staleFaceIsShort(faceWidth > 0 ? faceWidth - (dueInfo ? STALE_DUE_RESERVE_PX : 0) : 0);
  const statusUrgency = classifyCardUrgency({ due_date: activeDue, closed: cardClosed, is_stale: !compact && cardStale && !inDoneColumn, last_moved_at: null }, urgencyNow);
  const status = statusUrgency && (statusUrgency.kind === "overdue" || statusUrgency.kind === "due-soon" || statusUrgency.kind === "stale")
    ? buildCardStatusLine({
        kind: statusUrgency.kind as CardStatusKind,
        // #2891: with Due date off the signal still shows ("Overdue", "Due soon"),
        // derived from the stored date, but never the date itself.
        dueDate: sections.due_date ? card.due_date : null,
        dueLabel: dueInfo?.label ?? null,
        idleDays: aging.stage !== "none" ? aging.idleDays : 0,
        columnName: staleColumn?.name,
        shortFace,
      })
    : null;
  // #2371: the planned-child line, only when there is no overdue, due-soon or stale line.
  const planned = !status && !cardClosed
    ? buildPlannedStatusLine(card, todayInTimezone(instanceTimezone(), new Date(urgencyNow)), sections.due_date)
    : null;
  // #2656: the entry-requirements line sits after the status, in the same row.
  // The compact layout never draws the entry line (its one row is unchanged); the full faces keep it and the lock glyph.
  const showEntry = !compact && entryUnmet > 0;
  // #2892: one lead signal (the ladder in cardAttention.ts); the rest are secondary glyphs in their home slots.
  const attention = buildAttention({
    blocked: isCardBlocked(card),
    blockedAt: card.blocked_at ?? null,
    blockedReason: card.blocked_reason ?? null,
    waitingUntil: waiting ? card.blocked_until : null,
    relationBlocked: card.blocker_count > 0,
    idleDays: aging.idleDays,
    status,
    planned,
    entryUnmet: showEntry ? entryUnmet : 0,
    entryText: entryFaceText(entryUnmet, !!card.entry_override_at, false),
    entryShortText: entryFaceText(entryUnmet, !!card.entry_override_at, true),
    now: urgencyNow,
  });
  const lead = attention.lead;
  // #2911: a card 2x or more past its stale threshold whose lead is overdue, due soon or blocked says so on that
  // same line (`Due in 2 days · Stale 43d`); the 3x inset ring that used to stand in for it is gone. Never in the
  // compact layout, whose AgingCue meter already carries the stale rung (one stale signal per card).
  const callout = compact ? null : staleCallout(lead, aging, cardStale && !inDoneColumn);
  // The footer date is dropped when the lead already carries it.
  const dueAlreadyInUrgency = lead?.kind === "overdue" || lead?.kind === "due-soon";
  const staleBadgeShown = !compact && (lead?.kind === "stale" || attention.secondary.some((x) => x.kind === "stale"));
  // The one-row Dense face draws none of these, so each is carried as words for
  // assistive technology (visible: the hover peek / peek panel).
  const linkFileTitle = [
    (card.reference_count ?? 0) > 0 ? `${card.reference_count} link${card.reference_count === 1 ? "" : "s"}` : "",
    card.attachment_count > 0 ? `${card.attachment_count} file${card.attachment_count === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(", ");
  const denseSrText = (() => {
    if (!denseRow) return "";
    const parts: string[] = [];
    if (card.labels.length > 0) parts.push(`Labels: ${card.labels.map((l) => l.name).join(", ")}`);
    if (checklistTotal > 0) parts.push(`Checklist ${card.checklist_done} of ${card.checklist_total}`);
    if (linkFileCount > 0) parts.push(linkFileTitle);
    if (sections.weight && card.weight > 1 && !showWeight) parts.push(`Weight ${card.weight}`);
    // The Dense status text is only "Overdue" or "Due soon" (no date), so the date
    // is always spoken here whatever the status kind is.
    // `dueInfo.label` already starts with "Due" ("Due tomorrow", "Due 01/15/2099").
    if (dueInfo) parts.push(dueInfo.label);
    if (externalRef) parts.push(`${PROVIDER_LABELS[externalRef.provider] ?? externalRef.provider} ${externalRef.ref}`);
    // #2906: Dense draws no counts, so the child rollup is spoken here (its bar is in the summary).
    if (card.children_rollup?.visible && card.children_rollup.total > 0) parts.push(`Children: ${card.children_rollup.done} of ${card.children_rollup.total} done`);
    return parts.length > 0 ? `, ${parts.join(". ")}` : "";
  })();
  // Wherever the stale line is not on the card face, the title carries the AgingCue stage glyph instead,
  // so an aging tint is never color-only (#1843, #1863).
  // Pinned custom fields (#371, Direction A). Quick-edit is only wired when
  // the caller opted in by passing both boardId and onCardUpdated — the
  // share page / any read-only render simply omits them and gets plain,
  // non-interactive chips, the same opt-in shape as onSelect above.
  const pinnedFields = customFieldDefinitions.filter((d) => d.show_on_card).sort((a, b) => a.position - b.position);
  const quickEditEnabled = !readOnly && boardId !== undefined && !!onCardUpdated;
  // Whether quick edit can set this field from the card face (#371).
  const isQuickEditable = (d: CustomFieldDefinition) =>
    quickEditEnabled && (d.field_type === "checkbox" || d.field_type === "dropdown");
  // Empty-value handling: dense renders a ghost for every unset pinned
  // field; comfortable/standard render one only for a quick-editable field
  // (#2193, superseding the #371 §2 "omit entirely" rule, which left a
  // cleared dropdown or checkbox with no way back from the card face). A
  // ghost counts toward "is there anything in this row", like a set chip.
  const showsPinnedChip = (d: CustomFieldDefinition) => {
    const v = card.custom_field_values.find((cv) => cv.field_definition === d.id);
    const ghostVisible = (quickEditEnabled || (!!overlay && canEdit && !readOnly)) && (d.field_type === "checkbox" || d.field_type === "dropdown");
    return (v && v.value !== "") || density === "dense" || ghostVisible;
  };

  const openQuickEdit = (fieldId: number, trigger: HTMLElement) => {
    // #2920: the release that ended a long press opened the summary; its click must not open a value list on top.
    if (Date.now() - longPressOpenedAt.current < LONG_PRESS_CLICK_GUARD_MS) return;
    if (quickEditFieldId === fieldId) { closeQuickEdit(); return; }
    // The summary would cover the list; the card keeps its hover lift (#2508).
    if (peekTimer.current !== null) { clearTimeout(peekTimer.current); peekTimer.current = null; }
    setPeekVisible(false);
    setShowTooltip(false);
    quickEditTrigger.current = trigger;
    setQuickEditAnchor(trigger.getBoundingClientRect());
    setQuickEditFieldId(fieldId);
  };
  const checkDef = (fieldId: number) => allFieldDefinitions.find((d) => d.id === fieldId && isDimensionField(d));
  const withPendingPick = (t: CardTrackState): CardTrackState => {
    const picked = pendingChecks[t.id];
    const def = picked === undefined || t.fromLane ? undefined : checkDef(t.id);
    return def ? { id: t.id, name: t.name, fromLane: false, state: checkStateOf(def, picked), ...(picked ? {} : { notSet: true }) } : t;
  };
  const checkEditing = {
    onEdit: quickEditEnabled ? openQuickEdit : undefined,
    openId: quickEditFieldId,
    pendingIds: new Set(Object.keys(pendingChecks).map(Number)),
    editableLook: !!overlay && canEdit && !readOnly,
  };
  // What the open value list edits. A swimlane rule, a deleted field or a lost edit right leaves it empty.
  const quickEditDef = quickEditFieldId === null || !quickEditEnabled ? undefined
    : [...(trackStates ?? []), ...pinnedDimensions].some((t) => t.id === quickEditFieldId && !t.fromLane) ? checkDef(quickEditFieldId)
      : pinnedFields.find((d) => d.id === quickEditFieldId && d.field_type === "dropdown");
  const quickEditGone = quickEditFieldId !== null && !quickEditDef;
  useEffect(() => {
    if (!quickEditGone) return;
    closeQuickEdit();
    // The list took focus and went away with it; its chip may be plain text now, so the card itself is next.
    if (document.activeElement !== document.body && document.activeElement !== null) return;
    (quickEditTrigger.current?.isConnected ? quickEditTrigger.current : cardRef.current)?.focus({ preventScroll: true });
  }, [quickEditGone, closeQuickEdit]);

  const latestCard = useRef(card);
  latestCard.current = card;
  const mounted = useMountedRef();
  const checkValue = (c: Card, fieldId: number) => c.custom_field_values.find((v) => v.field_definition === fieldId)?.value ?? "";
  const checkToastKey = (fieldId: number) => `check-save-${card.id}-${fieldId}`;
  /**
   * Saves a field picked or toggled on the card face (#371, #3491). Only that field is sent, so a teammate's change to
   * another one stands, and so does a second quick edit made before this one answers (#3487). The list has closed by
   * the time a save fails, so the failure is a toast (#3508); the card itself was never changed.
   */
  const saveField = async (def: CustomFieldDefinition, value: string): Promise<void> => {
    if (boardId === undefined || !onCardUpdated) return;
    const key = checkToastKey(def.id);
    // Read before sending: a teammate's change that lands meanwhile must stop a Retry, not become its base.
    const base = checkValue(latestCard.current, def.id);
    setPendingChecks((p) => ({ ...p, [def.id]: value }));
    try {
      const updated = await updateCard(boardId, card.id, { custom_field_values: [{ field_definition: def.id, value }] });
      dismiss(key);
      onCardUpdated(updated);
    } catch (err) {
      const res = (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
      // A 403 with a `code` is another fence (the shared demo), not this card's ownership rule (#3089).
      if (res?.status === 403 && !res.data?.code) {
        notify({ key, variant: "danger", title: `Only the card's creator or an admin can change ${def.name}.` });
      } else {
        notify({
          key, variant: "danger", title: `Couldn't change ${def.name} to ${value ? formatCustomFieldValue(def, value, userDateFormat, people) : "Not set"}.`,
          // #1103: a class of service pick its column has no room for.
          // The reason only: this card does not know whether the viewer is an admin, so it names no next step (#1103).
          message: limitBlockedMessage(err, undefined, false) ?? undefined,
          action: { label: "Retry", pendingLabel: "Retrying…", onAction: async () => {
            // The card may have moved since, which remounts its face: then only the server knows the live value.
            const live = mounted.current ? latestCard.current : await getCard(boardId, card.id).catch(() => null);
            if (live === null) return;
            if (checkValue(live, def.id) !== base) { dismiss(key); return; }
            await saveField(def, value);
          } },
        });
      }
    } finally {
      setPendingChecks(({ [def.id]: _saved, ...rest }) => rest);
    }
  };

  // card.assignee stays in this OR-chain even though the avatar itself no
  // longer renders inside the row (#1411): the row is what reserves the
  // absolutely-positioned avatar's footprint, so when the assignee is the
  // card's ONLY metadata the row must still render. An empty row has zero
  // height, though, so `pr-7` alone reserves nothing vertically — the row also
  // carries `min-h-5` (20px, the xs Avatar's height) whenever an assignee is
  // set. Height + right padding together reserve the avatar's box below the
  // title; without the min-height the 20px avatar (bottom-1.5) overlaps the
  // last title line by ~12px.
  //
  // Only what renders in the compact layout may count without `!compact`
  // (#1843): counting an item the compact branch never renders gives a compact
  // card an empty row and 6px of extra height.
  // Title: text before " -- " is the bold company name, the rest a subtitle (#2272).
  const sepAt = card.title.indexOf(" -- ");
  const splitTitle = !compact && sepAt > 0 && sepAt + 4 < card.title.length
    ? { head: card.title.slice(0, sepAt), rest: card.title.slice(sepAt + 4) }
    : null;
  const showSubtitle = splitTitle !== null && density === "comfortable";
  const statusToneClass = !status
    ? ""
    : status.kind === "overdue"
    ? urgencyBadgeToneClass("danger", aging.stage)
    : status.kind === "stale"
    ? staleBadgeToneClass(aging.stage)
    : "text-fg-secondary";
  const statusNode = status ? (
    <span
      data-testid="card-status-line"
      data-drop-fixed={denseRow ? "" : undefined}
      data-status-kind={status.kind}
      className={`inline-flex items-center gap-1 text-xs font-semibold max-w-full ${denseRow ? DENSE_ITEM_CLASS : "min-w-0 break-words"} ${statusToneClass}`}
      title={status.kind === "stale" ? agingTooltip ?? status.text : (status.kind === "overdue" || status.kind === "due-soon") && sections.due_date ? `Due ${card.due_date}` : denseRow ? status.shortText : undefined}
    >
      <UrgencyGlyph kind={status.kind === "overdue" ? "overdue" : status.kind === "due-soon" ? "due-soon-flag" : "stale"} />
      {oneRow ? (
        <>
          {status.shortSrPrefix && <span className="sr-only">{status.shortSrPrefix}</span>}
          {denseRow ? <span data-drop-word="">{status.shortText}</span> : status.shortText}
        </>
      ) : (
        // A bare string in a flex box cannot shrink, and the stale line names the column (#2883).
        <span className="min-w-0">{status.text}</span>
      )}
    </span>
  ) : planned ? (
    <span
      data-testid="card-status-line"
      data-drop-fixed={denseRow ? "" : undefined}
      data-drop-text={denseRow ? "" : undefined}
      data-status-kind={planned.kind}
      // A column name is user text of any length: the line truncates and carries the full text in `title`, and
      // Dense shows the short form (#2371 ux-review).
      title={planned.text}
      className={`min-w-0 max-w-full ${oneRow ? "truncate" : "break-words"} text-xs font-semibold ${planned.tone === "warning" ? urgencyBadgeToneClass("warning", aging.stage) : "text-fg-tertiary"}`}
    >
      {oneRow ? planned.shortText : planned.text}
    </span>
  ) : null;

  const entryNode = showEntry ? (
    <span
      data-testid="card-entry-unmet"
      data-drop-fixed={denseRow ? "" : undefined}
      data-drop-text={denseRow ? "" : undefined}
      data-overridden={card.entry_override_at ? "true" : undefined}
      className={`min-w-0 ${oneRow ? "truncate" : "break-words"} text-xs font-semibold ${urgencyBadgeToneClass("warning", aging.stage)}${status || planned ? " ml-2" : ""}`}
      title={entryFaceText(entryUnmet, !!card.entry_override_at, false)}
    >
      {oneRow ? (
        <>
          <span className="sr-only">{card.entry_override_at ? "Overridden, " : ""}Entry requirements: </span>
          {entryFaceText(entryUnmet, !!card.entry_override_at, true)}
        </>
      ) : (
        entryFaceText(entryUnmet, !!card.entry_override_at, false)
      )}
    </span>
  ) : null;

  // Blocked leads with its own indicator (role=img carries the full label).
  const blockedNode = lead?.kind === "blocked" || lead?.kind === "waiting" ? (
    <span
      role="img"
      aria-label={blockedLabel}
      title={blockedLabel}
      data-testid="card-blocked-indicator"
      data-drop-fixed={denseRow ? "" : undefined}
      className={`inline-flex gap-1 text-xs font-semibold ${lead.kind === "waiting" ? "text-fg-secondary" : "text-danger"} ${denseRow ? `items-center max-w-full ${DENSE_ITEM_CLASS}` : "items-start min-w-0 break-words"}`}
    >
      <BlockedFilledIcon size={12} className="mt-0.5" />
      <span className="min-w-0" data-drop-word={denseRow ? "" : undefined}>{oneRow ? lead.shortText : lead.text}</span>
    </span>
  ) : null;
  // The lead, as words (#2892): the one place the status shows at every tier.
  // Outside the lead's own node: the blocked indicator is role="img", which would swallow the callout's words.
  const calloutNode = callout ? (
    <span
      data-testid="card-stale-callout"
      data-drop-id={denseRow ? "callout" : undefined}
      className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 whitespace-nowrap ${staleBadgeToneClass(aging.stage)}`}
      title={agingTooltip ?? callout.text}
    >
      <span aria-hidden="true">·</span>
      {oneRow ? (
        <span>
          <span className="sr-only">{callout.srPrefix}</span>
          {callout.shortText}
        </span>
      ) : (
        <span>{callout.text}</span>
      )}
    </span>
  ) : null;
  const leadNode = (_short: boolean): React.ReactNode => {
    if (!lead) return null;
    const node = lead.kind === "blocked" || lead.kind === "waiting" ? blockedNode : lead.kind === "entry" ? entryNode : statusNode;
    return calloutNode ? <>{node}{calloutNode}</> : node;
  };
  // Secondary signals mark their home slot by glyph only, with sr-only words (#2892).
  const secondaryGlyph = (kind: "overdue" | "due-soon" | "stale" | "entry", withSr = true) => {
    const sig = attention.secondary.find((x) => x.kind === kind);
    if (!sig) return null;
    return (
      <span key={`sec-${kind}`} className="inline-flex items-center shrink-0" data-drop-id={denseRow ? `sec-${kind}` : undefined} data-testid={`card-secondary-${kind}`} title={kind === "stale" ? agingTooltip ?? undefined : undefined}>
        {kind === "entry" ? <LockGlyph /> : <UrgencyGlyph kind={kind === "overdue" ? "overdue" : kind === "due-soon" ? "due-soon-flag" : "stale"} className={`w-3 h-3 shrink-0 ${kind === "overdue" ? urgencyBadgeToneClass("danger", aging.stage) : ""}`} />}
        {withSr && <span className="sr-only">{secondaryLabel(sig)}</span>}
      </span>
    );
  };
  // With a stale callout on the lead line the one-row faces drop the stale clock that would follow it: the callout
  // already says it, in words. The full faces keep the footer clock as the secondary marker (#2911).
  const secondaryGlyphs = (["overdue", "due-soon", "stale", "entry"] as const).filter((k) => !(callout && k === "stale")).map((k) => secondaryGlyph(k));
  // Secondary signals in words (sr text and the summary), minus a stale one the callout already spoke.
  const secondaryWords = callout ? attention.secondary.filter((x) => x.kind !== "stale") : attention.secondary;
  const weightNode = showWeight ? (
    <span className="text-xs text-fg-secondary font-medium shrink-0 whitespace-nowrap" title={`Weight: ${card.weight}`} data-testid="card-weight">
      <span className="sr-only">Weight </span>{card.weight}
    </span>
  ) : null;
  // Owner always last; the unassigned marker is an 18px dashed circle (#2892).
  // The Compact row draws its own owner (`compactOwner`, #3317).
  const ownerNode = card.assignee ? (
    <Avatar user={card.assignee} size="xs" className="shrink-0" />
  ) : (
    <span data-testid="card-unassigned" className="inline-block w-[18px] h-[18px] rounded-full border border-dashed border-line-strong shrink-0">
      <span className="sr-only">Unassigned</span>
    </span>
  );
                const externalRefNode = !externalRef ? null : (() => {
                  const label = PROVIDER_LABELS[externalRef.provider] ?? externalRef.provider;
                  const content = (
                    <>
                      {/* Glyph-only at comfortable density makes it the sole
                          visible indicator and click target, so it steps up
                          from the decorative w-3 size (frontend/CLAUDE.md). */}
                      <ExternalRefGlyph className={showExternalRefText ? "w-3 h-3 shrink-0" : "w-3.5 h-3.5 shrink-0"} />
                      {showExternalRefText && <span className="truncate font-mono min-w-0">{externalRef.ref}</span>}
                    </>
                  );
                  return isHttpUrl(externalRef.url) ? (
                    <a
                      href={externalRef.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${externalRef.ref}, ${label}, opens in new tab`}
                      // The real host is in the tooltip because provider/ref are
                      // free text an editor chooses — "GitHub acme/api#42" could
                      // point anywhere, and the tooltip is where a reader checks.
                      title={`${label} ${externalRef.ref} — ${new URL(externalRef.url).host} (opens in new tab)`}
                      onClick={(e) => e.stopPropagation()}
                      // Mouse/touch too: the card's drag sensors start on those (#1287).
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}
                      // shrink-0 is intentional and unlike the custom-field chips
                      // (#1411): this badge is deliberately first in the row (see
                      // the comment above) so it's never hidden by the row's
                      // right-to-left clip — overflow-hidden + the inner span's
                      // min-w-0 (above) just stop its own text bleeding past its
                      // own max-w-[10rem] edge, the same fix applied there.
                      className={`inline-flex items-center gap-1 text-xs ${selected || contextTarget ? "text-info-on-tint" : "text-info"} hover:underline shrink-0 max-w-[min(10rem,100%)] [@media(pointer:coarse)]:min-h-11 min-w-0 overflow-hidden rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
                    >
                      {content}
                    </a>
                  ) : (
                    <span
                      role="img"
                      aria-label={`${externalRef.ref}, ${label}`}
                      title={`${label} ${externalRef.ref}`}
                      // Same shrink-0-is-intentional note as the <a> branch above.
                      className="inline-flex items-center gap-1 text-xs text-fg-tertiary shrink-0 max-w-[min(10rem,100%)] min-w-0 overflow-hidden"
                    >
                      {content}
                    </span>
                  );
                })();
  // The full "Name: value" a pinned chip stands for, for +N's `title` and words (#2910).
  const pinnedChipText = (def: CustomFieldDefinition): string => {
    const entry = card.custom_field_values.find((v) => v.field_definition === def.id);
    if (!entry || entry.value === "") return `${def.name}: not set`;
    return `${def.name}: ${isValidForType(def, entry.value) ? formatCustomFieldValue(def, entry.value, userDateFormat, people) : entry.value}`;
  };
  // #2910: the value-width reservation. A chip whose value cannot render whole (in the row; at Dense,
  // in the 30% field slot) is dropped into +N (Dense: into the row's spoken words), never clipped to
  // a fragment. The name gives way first, by layout: the value span never shrinks.
  const pinnedValueFits = (def: CustomFieldDefinition, width = fitWidth, othersPx = denseOthersPx): boolean => {
    if (width <= 0) return true;
    const entry = card.custom_field_values.find((v) => v.field_definition === def.id);
    if (!entry || entry.value === "") return true; // a ghost's value is "—"
    const value = entry.value;
    const valid = isValidForType(def, value);
    // A URL chip shows its host (#1390) and a multi-select its first two entries and its own +N (#1391):
    // both are measured whole, never cut to a fragment (#2910). An entry or host that cannot fit drops the chip into +N.
    if (valid && def.field_type === "url") {
      const normalized = normalizeUrl(value);
      const hostText = normalized.ok && isHttpUrl(normalized.url) ? urlDisplayHostname(normalized.url) : value;
      return chipValueFits(measureTextPx(hostText, 400), 0, denseRow ? Math.max(1, Math.min(width * DENSE_FIELD_SHARE, width * 0.6 - othersPx)) : width);
    }
    if (valid && def.field_type === "multi_select") {
      const entries = parseMultiSelect(value);
      const shown = entries.slice(0, 2);
      const hidden = entries.length - shown.length;
      // Each entry is a chip (px-1.5 = 12) with gap-1 (4) between items; the cap is the chip's own 14rem.
      const entriesPx = shown.reduce((n, e) => n + measureTextPx(e, 400) + 12, 0) + (shown.length - 1) * 4 + (hidden > 0 ? measureTextPx(`+${hidden}`, 400) + 4 : 0);
      const cap = denseRow ? Math.max(1, Math.min(width * DENSE_FIELD_SHARE, width * 0.6 - othersPx)) : width;
      return chipValueFits(entriesPx, 0, Math.min(cap, 224));
    }
    const displayText = valid ? formatCustomFieldValue(def, value, userDateFormat, people) : value;
    const faceText = valid && def.field_type === "number"
      ? formatNumberCompact(value, { prefix: def.number_prefix, suffix: def.number_suffix, decimals: def.number_decimals })
      : displayText;
    // A dropdown adds a dot or its badge padding (12 px either way); a threshold adds the mark and a gap.
    const extra = (valid && def.field_type === "dropdown" ? 12 : 0) + (thresholdCrossing(def, value, new Date(), userTimezone).level !== "none" ? 16 : 0);
    // Dense: the smaller of the 30% share and what the right-hand wrapper (60% of the row) has left.
    const available = denseRow ? Math.max(1, Math.min(width * DENSE_FIELD_SHARE, width * 0.6 - othersPx)) : width;
    return chipValueFits(measureTextPx(faceText), extra, available);
  };
const renderPinnedChip = (def: CustomFieldDefinition): React.ReactNode => {
                  const entry = card.custom_field_values.find((v) => v.field_definition === def.id);
                  const populated = entry && entry.value !== "";
                  const interactive = isQuickEditable(def);

                  if (!populated) {
                    // Empty-value handling (`showsPinnedChip`, #2193): dense
                    // shows a dashed ghost for every type; comfortable and
                    // standard show one only where quick edit can set the
                    // value, since a text/number/date ghost there would be
                    // inert clutter with no card-face path to act on.
                    // Checkbox/dropdown ghosts open the same toggle/popover
                    // as a set chip. The server pin cap (PIN_CAP) bounds how
                    // many ghosts a card can add. From an unset state the
                    // checkbox label names the outcome ("set it to Yes"),
                    // not a vague "toggle".
                    if (!showsPinnedChip(def)) return null;
                    return (
                      <span
                        key={def.id}
                        role={interactive ? "button" : undefined}
                        tabIndex={interactive ? 0 : undefined}
                        onClick={interactive ? (e) => {
                          e.stopPropagation();
                          if (def.field_type === "checkbox") { void saveField(def, "true"); return; }
                          openQuickEdit(def.id, e.currentTarget);
                        } : undefined}
                        onKeyDown={interactive ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            if (def.field_type === "checkbox") { void saveField(def, "true"); return; }
                            openQuickEdit(def.id, e.currentTarget);
                          }
                        } : undefined}
                        aria-label={interactive ? `${def.name}: not set. Press Enter to ${def.field_type === "checkbox" ? "set it to Yes" : "edit"}.` : undefined}
                        className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded border border-dashed border-line overflow-hidden max-w-full [@media(pointer:coarse)]:min-h-11 text-fg-tertiary ${interactive ? "cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary-emphasis" : ""}`}
                        title={`${def.name}: not set`}
                      >
                        <span className="truncate min-w-0">{def.name}</span>
                        <span className={interactive ? "border-b border-dotted border-fg-tertiary shrink-0" : "shrink-0"}>—</span>
                      </span>
                    );
                  }

                  const value = entry!.value;
                  const valid = isValidForType(def, value);
                  const displayText = valid ? formatCustomFieldValue(def, value, userDateFormat, people) : value;
                  // #2387: a number reads in compact form on the face ($33k); the
                  // title keeps the full value ($33,000). Its value span is
                  // `shrink-0 max-w-full`: flexbox shrinks every shrinkable item at
                  // once (by shrink factor x base size), so a shrinkable value would
                  // lose width alongside the name ("$3…"). Pinned, the name is the
                  // only item that shrinks (down to nothing, ellipsizing as it goes);
                  // the value ellipsizes only when it alone is wider than the chip.
                  const isNumber = valid && def.field_type === "number";
                  const faceText = isNumber
                    ? formatNumberCompact(value, { prefix: def.number_prefix, suffix: def.number_suffix, decimals: def.number_decimals })
                    : displayText;
                  const multiEntries = valid && def.field_type === "multi_select" ? parseMultiSelect(value) : null;
                  // #1391: explicit choice color → tinted badge (no dot);
                  // otherwise the automatic hash dot, exactly as before.
                  const colorKey = valid && def.field_type === "dropdown" ? explicitChoiceColor(def, value) : null;
                  const dot = valid && def.field_type === "dropdown" && !colorKey ? <ChoiceDot choice={value} /> : null;
                  // #1122: threshold mark — shape and weight only, never a
                  // hue (red/amber mean urgency on the card face). The words
                  // ride in `title` and an sr-only suffix; the chevron is
                  // aria-hidden.
                  const { level, side } = thresholdCrossing(def, value, new Date(), userTimezone);
                  const phrase = thresholdPhrase(def, { level, side }, userDateFormat);
                  // #2923: at Dense the name gets what the value leaves of the field slot; when that is one
                  // letter and an ellipsis ("D…") it names nothing, so it hides (the title and label keep it).
                  const hideName = denseRow && fitWidth > 0 && !multiEntries && def.field_type !== "url" && !pinnedNameLegible(
                    Math.max(1, Math.min(fitWidth * DENSE_FIELD_SHARE, fitWidth * 0.6 - denseOthersPx))
                      - CHIP_CHROME_PX - 4 - (dot || colorKey ? 12 : 0) - (level !== "none" ? 16 : 0) - measureTextPx(faceText),
                    measureTextPx(`${def.name.slice(0, 2)}…`, 400),
                  );

                  return (
                    <span
                      key={def.id}
                      role={interactive ? "button" : undefined}
                      tabIndex={interactive ? 0 : undefined}
                      onClick={interactive ? (e) => {
                        e.stopPropagation();
                        if (def.field_type === "checkbox") { void saveField(def, value === "true" ? "false" : "true"); return; }
                        openQuickEdit(def.id, e.currentTarget);
                      } : undefined}
                      onKeyDown={interactive ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          if (def.field_type === "checkbox") { void saveField(def, value === "true" ? "false" : "true"); return; }
                          openQuickEdit(def.id, e.currentTarget);
                        }
                      } : undefined}
                      // An aria-label replaces the subtree's text, so the
                      // sr-only threshold phrase below would not be read on
                      // an editable chip; carry it in the label too (#1122).
                      // Today only checkbox/dropdown are editable and only
                      // number/date carry thresholds, so `phrase` is empty
                      // here; this keeps the words if number/date ever gain
                      // quick edit.
                      aria-label={interactive ? `${def.name}: ${displayText}${phrase ? `, ${phrase}` : ""}. Press Enter to ${def.field_type === "checkbox" ? "toggle" : "edit"}.` : undefined}
                      data-threshold-level={level === "none" ? undefined : level}
                      className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded border border-line overflow-hidden [@media(pointer:coarse)]:min-h-11 ${multiEntries ? "max-w-[14rem] min-w-[4rem]" : "max-w-full"} ${interactive ? "cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary-emphasis" : ""}`}
                      title={phrase ? `${def.name}: ${displayText} (${phrase})` : `${def.name}: ${displayText}`}
                    >
                      {dot}
                      {/* #1391: on a multi-select chip the name yields width before the value chips do. */}
                      {hideName ? (
                        <span className="sr-only">{def.name}:</span>
                      ) : (
                        <span className="text-fg-tertiary truncate min-w-0 shrink-[3]">{def.name}:</span>
                      )}
                      {/* Firm VoC requirement — the editable-badge affordance
                          (dotted underline) stays visible at rest, never
                          hover-reveal-only, so an occasional user can
                          discover it without training. */}
                      {def.field_type === "url" ? (
                        // #1390: hostname-only link. `url` is never a
                        // quick-edit type, so the chip itself is inert and
                        // the link stops propagation so it neither opens the
                        // card nor starts a dnd-kit drag.
                        <CustomFieldLink value={value} variant="host" className="shrink-0 whitespace-nowrap" stopPropagation />
                      ) : multiEntries ? (
                        // #1391: read-only here (no quick edit, no dotted
                        // underline) — a multi-select is edited in card detail.
                        <MultiSelectChips entries={multiEntries} definition={def} max={2} whole />
                      ) : colorKey ? (
                        // The quick-edit hint stays on a tinted badge, as a
                        // dotted text underline in the badge's own fg
                        // (currentColor) — a border would grow the badge and
                        // a fixed gray would vanish on some tints.
                        <ChoiceBadge colorKey={colorKey} className="shrink-0">
                          {interactive ? (
                            <span className="underline decoration-dotted underline-offset-2" data-quick-edit-hint>
                              {displayText}
                            </span>
                          ) : displayText}
                        </ChoiceBadge>
                      ) : (
                        <>
                          <ThresholdMark level={level} side={side} />
                          <span
                            // #2910: the value is whole or the chip is not drawn (`pinnedValueFits`), so it never shrinks or clips.
                            className={`shrink-0 whitespace-nowrap ${level === "none" ? "text-fg-secondary" : "font-semibold text-fg"} ${interactive ? "border-b border-dotted border-fg-tertiary" : ""}`}
                            data-testid={isNumber ? "card-field-number" : undefined}
                            // A compacted number ($33k) is spoken in full ($33,000) by
                            // the sr-only twin below; `title` alone never reaches
                            // keyboard, touch or most screen readers (#2387).
                            aria-hidden={faceText !== displayText ? true : undefined}
                          >
                            {faceText}
                          </span>
                          {faceText !== displayText && <span className="sr-only" data-testid="card-field-number-sr">{displayText}</span>}
                        </>
                      )}
                      {phrase && <span className="sr-only">, {phrase}</span>}
                    </span>
                  );
};
  const denseField = denseFieldId === null ? null : pinnedFields.find((d) => d.id === denseFieldId) ?? null;
  const denseFieldFits = !!denseField && pinnedValueFits(denseField);
  // #3314/#3329: the fit measure above reserves the slot's share of the row, but the title keeps its 8ch minimum and
  // the Reassign chip takes its width too, so a value that "fits" can still have no room. The row's drop plan then
  // shows the visible `+1` instead (the #2924 ruling), and puts the age and the glyphs after it (they drop first).
  const densePlan = useRowDropPlan(denseRowRef, {
    enabled: denseRow && !!denseField,
    order: DENSE_ORDER,
    titleFloorPx: 0,
    gapPx: 4,
    alwaysHidden: 0,
    itemsSelector: '[data-testid="card-metadata-row"]',
    // Asked at the row's width now: a resize that flips the fit is planned in the same commit (#3329).
    v1Fits: () => {
      const row = denseRowRef.current;
      if (!row || !denseField) return true;
      return pinnedValueFits(denseField, contentWidth(row), syncDenseOthers() ?? denseOthersPx);
    },
  });
  const denseDroppedClasses = DENSE_DROPPED.filter(([id]) => densePlan && !densePlan.shown.includes(id)).map(([, c]) => ` ${c}`).join("")
    + (densePlan && !densePlan.shown.includes("signalWord") ? DENSE_WORD_DROPPED : "");
  // The row's height follows the drawn slot: one chip line (22 px at 16 px root, in rem so it scales with the root size)
  // and the 44 px touch target only when the chip is actually drawn. Otherwise the row is at most one text line, the
  // same box as before #3314, so a plain Dense card keeps its height. The row gap is larger than the row, so the
  // second (wrapped) line is never in view.
  const denseSlotDrawn = !!denseField && denseFieldFits && (densePlan?.shown.includes("v1") ?? true);
  // #2924: a `+1` the plan drops is hidden, not left to wrap: with no lead it is the row's first item and would be cut.
  const denseMoreDropped = !!densePlan && !densePlan.shown.includes("more") && !densePlan.shown.includes("v1");
  // #3314: the title keeps 8ch while the row has room for it next to the owner and, when shown, the weight and the
  // Reassign chip's short form (owner decision: the chip never drops at Dense). Only in a row narrower than that (a
  // sub-column card under about 125 px, or about 160 px with the chip) does the title yield, last of all, so the owner
  // stays whole inside the card. The reserve: the title's gap and the owner with its gap (2rem), the short chip and
  // its gap (2.25rem), the weight and its gap (1.25rem). `cqw` is the row's own container (`[container-type:inline-size]`).
  // #2924 (owner ruling): with a pinned field, the title also gives way to the `+1` and the lead's glyph (1rem each,
  // gap included), down to 3rem. Not with the Reassign chip, which leaves the title too little already. In a row
  // of 6.5 to 8.5rem the title's gap is 4 px, like the gaps right of it, which keeps the `+1` on 4 px narrower cards.
  const denseTitleMin = denseField && !reassignReason
    ? (showWeight
      ? (lead ? "min-w-[min(8ch,max(min(3rem,100cqw-3.25rem),100cqw-5.75rem))]" : "min-w-[min(8ch,max(min(3rem,100cqw-3.25rem),100cqw-4.75rem))]")
      : (lead ? "min-w-[min(8ch,max(min(3rem,100cqw-2rem),100cqw-4rem))]" : "min-w-[min(8ch,max(min(3rem,100cqw-2rem),100cqw-3rem))]"))
    : reassignReason
    ? (showWeight ? "min-w-[min(8ch,calc(100cqw-5.5rem))]" : "min-w-[min(8ch,calc(100cqw-4.25rem))]")
    : (showWeight ? "min-w-[min(8ch,calc(100cqw-3.25rem))]" : "min-w-[min(8ch,calc(100cqw-2rem))]");
  // One-row faces: Dense and the compact layout. The full faces use the slots below.
  const hasMetadataRow = oneRow;

  // Slot 4, chips (#2892): priority (High and Urgent only) -> pinned fields -> labels -> +N, cut to the tier's budget.
  const fullFace = !compact && !denseRow;
  const tierBudget = density === "standard" ? FACE_BUDGET.standard : FACE_BUDGET.comfortable;
  const chipEntries: { kind: ChipKind; key: string; text: string; fits?: boolean; node: React.ReactNode }[] = [];
  if (fullFace) {
    if (sections.priority && (card.priority === "high" || card.priority === "urgent")) {
      // #3582: the chip sits in the body that aging dims, so High takes a lighter fill there.
      const chipFill = card.priority === "high" && bodyOpacityClass ? PRIORITY_HIGH_DIMMED_FILL : priorityColor;
      chipEntries.push({
        kind: "priority", key: "priority", text: `Priority: ${card.priority}`,
        node: (
          <span
            key="priority"
            data-testid="card-priority-chip"
            className="text-xs font-semibold shrink-0 capitalize px-1.5 py-0.5 rounded leading-none"
            style={{ backgroundColor: chipFill, color: readableTextOn(chipFill) }}
            title={`Priority: ${card.priority}`}
          >
            {card.priority}
          </span>
        ),
      });
    }
    for (const def of pinnedFields) {
      const node = renderPinnedChip(def);
      if (node) chipEntries.push({ kind: "pinned", key: `f${def.id}`, text: pinnedChipText(def), fits: pinnedValueFits(def), node });
    }
    // Labels (#2906): the admin color is a dot on a neutral chip, never a tinted fill, and the name is
    // never cut: it wraps inside the chip, and a label that does not fit the budget goes to +N.
    for (const label of card.labels) {
      chipEntries.push({
        kind: "label", key: `l${label.id}`, text: label.name,
        node: (
          <span
            key={`l${label.id}`}
            data-testid="card-label-chip"
            className="inline-flex items-center gap-1 max-w-full min-w-0 border border-line text-xs text-fg-secondary px-1.5 py-0.5 rounded leading-tight"
          >
            <span aria-hidden="true" data-testid="card-label-dot" className="color-dot w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: label.color }} />
            <span className="min-w-0 break-words">{label.name}</span>
          </span>
        ),
      });
    }
  }
  const { shown: shownChips, hidden: hiddenChips } = fitChips(chipEntries, tierBudget.chips);
  // What +N stands for, in full ("Deal value: $1,250,000"), for its `title` and the sr-only words (#2910).
  const hiddenChipText = chipEntries.filter((c) => !shownChips.includes(c)).map((c) => c.text).join(", ");

  // Slot 5, footer left: counts with glyphs, cut to the tier's budget (links and files, checklist, first PR reference).
  const countNodes: React.ReactNode[] = [];
  if (fullFace) {
    if (linkFileCount > 0) {
      countNodes.push(
        <span key="links" className="text-xs text-fg-tertiary shrink-0" title={linkFileTitle || `${linkFileCount} links and files`} data-testid="card-links-files">
          <span aria-hidden="true">📎{linkFileCount}</span>
          <span className="sr-only">{linkFileTitle || `${linkFileCount} links and files`}</span>
        </span>,
      );
    }
    if (checklistTotal > 0) {
      countNodes.push(
        <span key="checklist" className="inline-flex items-center gap-1 shrink-0">
          <span
            className={`text-xs font-medium ${card.checklist_done === card.checklist_total ? "text-success" : "text-fg-tertiary"}`}
            title={`${card.checklist_done}/${card.checklist_total} checklist items`}
          >
            <span aria-hidden="true"><CheckIcon size={12} />{card.checklist_done}/{card.checklist_total}</span>
            <span className="sr-only">Checklist {card.checklist_done} of {card.checklist_total}</span>
          </span>
          {checklistSuffix && (checklistSuffix.kind === "overdue" ? (
            <span className="text-xs font-medium text-danger" title={`${checklistSuffix.count} overdue checklist item${checklistSuffix.count === 1 ? "" : "s"}`} data-testid="checklist-suffix">
              <span aria-hidden="true">· <UrgencyGlyph kind="overdue" className="inline-block w-3 h-3 align-[-0.125em]" /> {checklistSuffix.count}</span>
              <span className="sr-only">{checklistSuffix.count} overdue checklist item{checklistSuffix.count === 1 ? "" : "s"}</span>
            </span>
          ) : (
            <span className="text-xs text-fg-tertiary" title={`${checklistSuffix.count} checklist item${checklistSuffix.count === 1 ? "" : "s"} assigned to you`} data-testid="checklist-suffix">
              <span aria-hidden="true">· mine {checklistSuffix.count}</span>
              <span className="sr-only">{checklistSuffix.count} checklist item{checklistSuffix.count === 1 ? "" : "s"} assigned to you</span>
            </span>
          ))}
        </span>,
      );
    }
    // #2906: the child rollup is a footer count (`1/3`), not its own block above the footer. Only a
    // parent-tier board's per-viewer reads carry `children_rollup` (#2210), so a plain board draws nothing.
    if (card.children_rollup) {
      countNodes.push(<CardChildrenCount key="children" rollup={card.children_rollup} stalenessDays={staleness_threshold_days} />);
    } else if (rollupLoading) {
      countNodes.push(<CardChildrenCountSkeleton key="children" />);
    }
    if (externalRefNode) countNodes.push(<Fragment key="pr">{externalRefNode}</Fragment>);
  }
  // Cut order for counts (#2892): child rollup, then PR reference, then checklist, then links and
  // files. The survivors keep their display order.
  const countCutRank = (n: React.ReactNode) => {
    const k = (n as React.ReactElement | null)?.key;
    return k === "children" ? 0 : k === "pr" ? 1 : k === "checklist" ? 2 : 3;
  };
  const keptCounts = new Set(
    countNodes.map((n, i) => ({ i, r: countCutRank(n) })).sort((a, b) => b.r - a.r || a.i - b.i).slice(0, tierBudget.counts).map((x) => x.i),
  );
  const shownCounts = countNodes.filter((_, i) => keptCounts.has(i));
  const showFooterDue = fullFace && !!dueInfo && !dueAlreadyInUrgency;

  // #3317: the Compact row's slots. One lead signal (the #2892 ladder): blocked, then overdue or due soon, then
  // stale (the AgingCue meter), then a planned child's word. Archived cards carry no urgency signal.
  const compactSignal: CompactSignal | null = !compact || card.archived_at ? null : lead?.kind === "blocked" || lead?.kind === "waiting"
    ? { glyph: <BlockedFilledIcon size={12} />, word: lead.shortText, toneClass: lead.kind === "waiting" ? "text-fg-secondary" : "text-danger", sr: blockedLabel }
    : status && (status.kind === "overdue" || status.kind === "due-soon")
    ? { glyph: <UrgencyGlyph kind={status.kind === "overdue" ? "overdue" : "due-soon-flag"} />, word: status.shortText, toneClass: statusToneClass, sr: status.text }
    // The stale meter (and its hollow warning rung, #1863); the word ("41d") only once the card is stale.
    : aging.stage !== "none"
    ? { glyph: <AgingCue stage={aging.stage} idleDays={aging.idleDays} thresholdDays={staleColumn && thresholdDays} columnName={staleColumn?.name} />, word: aging.stage === "warning" ? "" : `${aging.idleDays}d`, toneClass: staleBadgeToneClass(aging.stage), sr: staleCueLabel(aging.stage !== "warning", aging.idleDays, staleColumn?.name) }
    : planned
    ? { glyph: null, word: planned.shortText, toneClass: planned.tone === "warning" ? urgencyBadgeToneClass("warning", aging.stage) : "text-fg-tertiary", sr: planned.text }
    : null;
  // Values (#3317): pinned fields with a value, by position, then labels. Numbers in compact form, a choice as its
  // chip, a date as "Mar 4"; any other type (text, URL, checkbox, multi-select) is never drawn and goes to `+N`.
  const compactValues: CompactValue[] = [];
  const compactExtras: string[] = [];
  let compactExtrasCount = 0;
  if (compact) {
    for (const def of pinnedFields) {
      const entry = card.custom_field_values.find((v) => v.field_definition === def.id);
      if (!entry || entry.value === "") continue;
      const valid = isValidForType(def, entry.value);
      const choice = valid && def.field_type === "dropdown" ? explicitChoiceColor(def, entry.value) : null;
      // The drawn text, kept beside the node: the row re-measures when it changes (CardCompactRow's signature).
      const drawn = !valid ? ""
        : def.field_type === "number" ? formatNumberCompact(entry.value, { prefix: def.number_prefix, suffix: def.number_suffix, decimals: def.number_decimals })
        : def.field_type === "dropdown" ? entry.value
        : def.field_type === "person" ? personName(people, entry.value)
        : def.field_type === "date" ? new Date(`${entry.value.slice(0, 10)}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })
        : "";
      const node = !valid ? null
        : def.field_type === "number" ? <span className="text-xs font-semibold text-fg-secondary tabular-nums">{drawn}</span>
        : def.field_type === "dropdown" ? (choice
          ? <ChoiceBadge colorKey={choice} className="shrink-0 whitespace-nowrap !py-0 leading-4">{drawn}</ChoiceBadge>
          : <span className="rounded border border-line px-1.5 py-0 text-xs leading-4 text-fg-secondary">{drawn}</span>)
        : def.field_type === "date" ? <span className="text-xs font-semibold text-fg-secondary tabular-nums">{drawn}</span>
        : null;
      if (node && compactValues.length < 2) compactValues.push({ key: `f${def.id}`, node, drawn, sr: pinnedChipText(def) });
      else { compactExtras.push(pinnedChipText(def)); compactExtrasCount += 1; }
    }
    const moreLabels: string[] = [];
    for (const label of card.labels) {
      if (compactValues.length < 2) {
        compactValues.push({
          key: `l${label.id}`,
          drawn: label.name,
          sr: `Label: ${label.name}`,
          node: (
            <span data-testid="card-label-chip" className="inline-flex max-w-full items-center gap-1 [overflow-wrap:anywhere] rounded border border-line px-1.5 py-0.5 text-xs leading-tight text-fg-secondary">
              <span aria-hidden="true" data-testid="card-label-dot" className="color-dot w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: label.color }} />
              {label.name}
            </span>
          ),
        });
      } else moreLabels.push(label.name);
    }
    if (moreLabels.length > 0) { compactExtras.push(`Labels: ${moreLabels.join(", ")}`); compactExtrasCount += moreLabels.length; }
  }
  // Weight (#3316 drew it on the old compact row) has no slot: it is one more on-card item, counted in `+N` and spoken
  // after the values.
  if (compact && showWeight) { compactExtras.push(`Weight: ${card.weight}`); compactExtrasCount += 1; }
  // Signals for the two-values guarantee: blocked, overdue or due soon, stale and needs reassignment. Stale is the
  // stale rungs only (`isStaleStage`, the ones that carry the "41d" word): the hollow warning rung before the threshold
  // is not a signal, so an overdue card in its warning window is one signal, as Compact draws only its flag. A planned
  // child's word is not one either. Archived cards carry none.
  const compactSignalCount = !compact ? 0
    : (card.archived_at ? 0 : (isCardBlocked(card) ? 1 : 0) + (status && (status.kind === "overdue" || status.kind === "due-soon") ? 1 : 0) + (isStaleStage(aging.stage) ? 1 : 0))
      + (reassignReason ? 1 : 0);
  const ownerName = card.assignee ? card.assignee.display_name || card.assignee.username : "";
  const compactOwner = card.assignee ? (
    // #3317 (owner decision 4): the 18 px avatar, as in the Expanded footer; its words are the sr-only twin.
    <span data-drop-fixed="" data-testid="card-owner" title={ownerName} className="inline-flex shrink-0">
      <span aria-hidden="true" className="inline-flex"><Avatar user={card.assignee} size="card" /></span>
      <span className="sr-only">{`, Assigned to ${ownerName}`}</span>
    </span>
  ) : (
    <span data-drop-fixed="" data-testid="card-unassigned" className="inline-block w-[18px] h-[18px] rounded-full border border-dashed border-line-boundary shrink-0">
      <span className="sr-only">, Unassigned</span>
    </span>
  );

  return (
    <>
    <div className="relative">
      {/* Sibling tooltip — rendered as an absolutely-positioned overlay so we
          never need to wrap the card root div in <Tooltip>, so the
          draggable root keeps ref={setNodeRef} untouched. */}
      {hoverContentShown && <HoverEscape onDismiss={endHover} />}
      {overlayClass && showTooltip && agingTooltip && (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the handlers only stop bubbling; the box is not a control
        <div
          ref={tooltipRef}
          role="tooltip"
          onMouseEnter={cancelHoverEnd}
          onMouseLeave={handleMouseLeave}
          // The box sits over the card above: a press in it must not reach the cell behind.
          data-no-pan
          onClick={(e) => e.stopPropagation()}
          // A tap fires mouseenter, which holds the box open over the card above: a touch press closes it.
          onPointerDown={(e) => { e.stopPropagation(); if (e.pointerType === "touch") endHover(); }}
          onDoubleClick={(e) => e.stopPropagation()}
          // Outside [data-card-id], so the cell would read a right-click here as one on its empty space (Add card).
          onContextMenu={(e) => e.stopPropagation()}
          className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 z-50 bg-sunken text-fg text-xs rounded px-2 py-1 shadow-lg w-max max-w-[16rem] text-center"
        >
          {agingTooltip}
        </div>
      )}
    <div
      ref={compositeRef}
      {...attributes}
      {...listeners}
      // Sanctioned exception to the "no bare onKeyDown on a div" rule (frontend/CLAUDE.md): this
      // forwards the dnd-kit KeyboardSensor listener, and the div already has role="group" and
      // tabIndex from dnd-kit `attributes`. Behavior is identical to the spread; restating it
      // makes the keyboard handler visible to static analysis (S1082) (#1376).
      onKeyDown={(e) => {
        // Menu / Shift+F10 on the focused card opens its context menu, anchored
        // to the card's bottom-left (#2059). Platform keys, no letters.
        if (menuEnabled && e.target === e.currentTarget && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
          e.preventDefault();
          e.stopPropagation();
          keyboardMenuAt.current = Date.now();
          onOpenMenu?.(card, rectAnchor(e.currentTarget));
          return;
        }
        // Enter or Space on the focused card itself opens it (Shift: the peek, #2358). The div is
        // not a native button, so the browser never turns the key into a click; keys typed
        // in a child control (checkbox, menu button, inputs) have another target.
        if (!readOnly && onClick && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick(e.shiftKey ? { peek: true } : undefined);
          return;
        }
        listeners?.onKeyDown?.(e);
      }}
      onPointerDown={(e) => {
        if (menuEnabled) lastPointerType.current = e.pointerType;
        holdOpened.current = false;
        let armed = peekAllowed;
        if (openOnHold) {
          // `contains` is defensive: no current portaled child's events reach this handler (the popovers are siblings).
          const target = e.target as Element;
          armed = !readOnly && !overlay && !!onClick && e.currentTarget.contains(target) && !target.closest(HOLD_EXCLUDED);
        }
        longPress.current = e.pointerType === "touch" && armed ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
      }}
      onPointerMove={(e) => { if (longPress.current && longPressMoved(longPress.current, e)) longPress.current = null; }}
      onPointerUp={(e) => {
        const lp = longPress.current;
        longPress.current = null;
        if (!lp || e.pointerType !== "touch" || longPressMoved(lp, e) || Date.now() - lp.t < LONG_PRESS_MS) return;
        if (openOnHold) {
          longPressOpenedAt.current = Date.now();
          holdOpened.current = true;
          // The canceled touchend never focuses the card, as a tap would: without this, closing the
          // sheet returns focus to whatever held it before.
          e.currentTarget.focus({ preventScroll: true });
          onClick?.();
          return;
        }
        // peekAllowed again at release: the menu or the card sheet may have opened during the hold.
        if (!peekAllowed) return;
        longPressOpenedAt.current = Date.now();
        // Only while dnd-kit's held drag is still live: that is the drag whose end remounts the card.
        if (isDragging) { longPressPeekPending.id = card.id; longPressPeekPending.at = Date.now(); }
        openPeekNow();
      }}
      onPointerCancel={() => { longPress.current = null; }}
      // #2104: the card is already open. Cancel the touch's mouse events and click, which the browser
      // aims at whatever is under the finger now: the new sheet, not this card.
      onTouchEnd={(e) => {
        if (!holdOpened.current) return;
        holdOpened.current = false;
        if (e.cancelable) e.preventDefault();
      }}
      // The card owns right-click (#2059): it stops here, so the cell's
      // add-card shortcut fires only from empty cell space (BoardCell also
      // ignores a contextmenu from inside a card face).
      onContextMenu={menuEnabled ? (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (isDragging) return;
        // A touch long-press is the drag start (#1287) and, released without movement,
        // opens the read-only summary via onPointerUp (#2920), not through this menu;
        // the menu's touch path is the ⋯ button only (#2104).
        const native = e.nativeEvent as MouseEvent & { pointerType?: string };
        if (native.pointerType === "touch" || lastPointerType.current === "touch") return;
        if (Date.now() - keyboardMenuAt.current < 500) return;
        // A keyboard-generated contextmenu has no pointer position.
        const fromKeyboard = e.clientX === 0 && e.clientY === 0;
        endHover(); // #2951: the peek must not stay open over the menu
        onOpenMenu?.(card, fromKeyboard ? rectAnchor(e.currentTarget) : { top: e.clientY, bottom: e.clientY, left: e.clientX });
      } : undefined}
      onClick={readOnly || !onClick ? undefined : (e) => {
        // #2920: the release that ended a long-press opened the summary (or the card, #2104); its click must not open the card on top.
        if (Date.now() - longPressOpenedAt.current < LONG_PRESS_CLICK_GUARD_MS) return;
        onClick(e.shiftKey ? { peek: true } : undefined);
      }}
      // The card detail sheet finds the open card's face by this (#1914). The
      // drag-overlay copy has none, so it never matches.
      data-card-id={overlay ? undefined : card.id}
      // #3630 — focus on a card, or on a control in it, follows the card when 600px swaps the board; a phone showing another column gives it to that column's tab.
      data-focus-key={overlay ? undefined : `card-${card.id}`}
      data-focus-group={overlay ? undefined : `column-${card.column}`}
      aria-current={current ? "true" : undefined}
      // role="group" takes no name from its content, so the name comes from the body. That also
      // keeps the sibling controls' labels ("Select card <title>", ⋯) out of the card's name.
      aria-labelledby={bodyId}
      aria-describedby={keyHint ? hintId : undefined}
      data-no-pan
      data-tour-step="card"
      // A selected card drops its bg-primary-emphasis/20 fill while an aging tint is shown:
      // the fill under the tint pulled the badge to 3.7:1 (#1841). The
      // selection ring alone still marks it.
      className={`group group/card ${compact ? "[container:card/inline-size] " : ""}bg-surface rounded-md select-none transition-[color,background-color,border-color,box-shadow,transform,outline-color] border z-0 motion-reduce:transition-none
        ${compact || menuEnabled ? "[@media(pointer:coarse)]:min-h-[46px]" : ""}
        relative
        ${readOnly ? "cursor-default" : `cursor-pointer ${compact ? "" : "hover:-translate-y-px "}hover:z-20`}
        ${isExample && !current ? "border-dashed" : ""}
        ${!current && (compact || !isOverdueCard) ? (isExample ? "border-line-boundary hover:border-line-emphasis" : "border-line hover:border-line-strong") : ""}
        ${compact && card.archived_at ? "!bg-sunken" : ""}
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-emphasis focus-visible:ring-offset-2 focus-visible:ring-offset-sunken
        ${isDragging && !overlay ? (compact ? "!border-dashed !border-line-boundary !shadow-none !translate-y-0" : "opacity-25 !shadow-none !translate-y-0") : ""}
        ${overlay ? "rotate-2 opacity-95 !-translate-y-1 shadow-2xl motion-reduce:rotate-0 motion-reduce:!translate-y-0" : ""}
        ${current ? `${isOverdueCard ? "" : "border-2 -m-px border-primary-emphasis"} ring-2 ring-primary-emphasis ring-offset-2 ring-offset-sunken` : contextTarget ? `ring-1 ring-info${overlayClass ? "" : " bg-info/10"}` : highlighted ? "ring-2 ring-card-ring ring-offset-1 ring-offset-sunken animate-pulse motion-reduce:animate-none" : selected ? `ring-2 ring-card-ring${overlayClass ? "" : " bg-primary-emphasis/20"}` : ""}
        ${arrived ? `outline outline-2 outline-dashed outline-info motion-safe:animate-pulse ${current || contextTarget || highlighted || selected ? "outline-offset-[5px]" : "outline-offset-0"}` : ""}
      `}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      // The aging tooltip states the idle days (#1841), so keyboard users get it
      // too: shown on keyboard focus, never on a pointer click's focus. The same
      // gate expands the metadata row (#1414), the keyboard twin of hover.
      onFocus={(e) => {
        if (e.target === e.currentTarget && isKeyboardFocus(e.currentTarget)) {
          setShowTooltip(true);
        }
      }}
      onBlur={() => setShowTooltip(false)}
      style={{
        // The open card's border is the primary-emphasis class above (the -m-px offsets its
        // extra pixel so the card stack does not shift); an overdue open card keeps its danger
        // border and only adds the ring (ring outside, overdue border inside, #2892).
        // #3317 (owner decision 2): no overdue border in Compact; the flag at the left edge carries it.
        borderColor: compact ? undefined : borderColor,
        // The lifted copy takes the spec's deep shadow as the `shadow-2xl` token (#2326),
        // so it is left to the class here; an inline value would override it.
        // #3317: Compact cards have no shadow and no lift; only the drag copy (overlay) keeps one.
        boxShadow: (isDragging || compact) && !overlay
          ? RING_LAYERS
          : overlay
          ? undefined
          : `${RING_LAYERS}, var(${hovered ? "--card-shadow-hover" : "--card-shadow"})`,
      }}
    >
      {keyHint && <span id={hintId} hidden>{keyHint}</span>}
      {/* #3317 (owner decision 2): no aging tint in Compact; the stale meter at the left edge carries it. */}
      {overlayClass && !compact && (
        <div className={overlayClass} aria-hidden="true" />
      )}
      {/* top-[7px], not top-1: the grid cell is a 6px well (5px padding + 1px border, #2270), so the
          13px dwell-overlay tab above a card only clears the checkbox when the checkbox sits 7px
          down (6 + 1px card border + 7 = 14). See frontend/CLAUDE.md (grid overlay value badge). */}
      {onSelect && (
        <div
          role="checkbox"
          aria-label={`Select card ${card.title}`}
          aria-checked={selected}
          tabIndex={0}
          className={`absolute top-[7px] left-0.5 w-4 h-4 rounded border flex items-center justify-center cursor-pointer transition motion-reduce:transition-none z-10
            after:absolute after:-inset-y-1 after:-left-1 after:right-0 after:content-[''] [@media(pointer:coarse)]:after:-inset-[15px]
            focus:outline-none focus:ring-2 focus:ring-primary-emphasis
            ${selected ? "bg-primary-emphasis border-primary-emphasis text-on-primary opacity-100" : "border-line-strong bg-surface-hover opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:opacity-100"}
          `}
          onClick={(e) => { e.stopPropagation(); e.preventDefault(); onSelect(); }}
          onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); onSelect(); } }}
          // Drags start on mousedown / touchstart (#1287), not pointerdown, so all
          // three must stop here or pressing the checkbox and moving drags the card.
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          {selected && (
            <svg className="w-2.5 h-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M2 6l3 3 5-5" />
            </svg>
          )}
        </div>
      )}
      {/* ⋯ More actions (#2059): the guaranteed touch path to the context menu.
          It shows on hover or focus at fine pointers and always, 44px, at coarse ones.
          Presses stop here so they neither open the card nor start a drag (#1287). */}
      {menuEnabled && (
        <button
          type="button"
          aria-label="More actions"
          aria-haspopup="menu"
          // The menu is open exactly while this card is the context target (#2906, N3).
          aria-expanded={contextTarget}
          data-testid="card-more-actions"
          onClick={(e) => { e.stopPropagation(); endHover(); /* #2951 */ onOpenMenu?.(card, rectAnchor(e.currentTarget)); }}
          onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          // #3317: on a Compact row the fine-pointer ⋯ floats over value 2 / +N, left of the owner (px-2 + 18 px avatar +
          // 6 px gap = 2rem), centered on the row, so it never covers the owner; it is absolute, so the title never reflows.
          className={`absolute ${compact ? "top-1/2 -translate-y-1/2 right-8 [@media(pointer:coarse)]:translate-y-0" : "top-0.5 right-0.5"} z-10 w-6 h-6 [@media(pointer:coarse)]:top-0 [@media(pointer:coarse)]:right-0 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 items-center justify-center rounded-full text-fg-secondary hover:text-fg hidden [@media(hover:hover)]:group-hover:flex group-focus-within:flex [@media(pointer:coarse)]:flex focus:outline-none focus:ring-2 focus:ring-primary-emphasis${compact ? " [@media(pointer:coarse)]:[@container_card_(max-width:165px)]:!hidden" : ""}`}
        >
          <span aria-hidden="true" className="w-6 h-6 [@media(pointer:coarse)]:w-7 [@media(pointer:coarse)]:h-7 rounded-full bg-surface-hover border border-line-strong flex items-center justify-center leading-none">⋯</span>
        </button>
      )}
      <div id={bodyId} ref={bodyRef} className={`relative ${compact ? `px-2 ${COMPACT_PY[density]} flex flex-col justify-center [@media(pointer:coarse)]:min-h-11` : "py-2 px-2.5"}${bodyOpacityClass && !compact ? ` card-aging-body ${bodyOpacityClass}` : ""}`}>
        {/* #970: the dashed border says it to the eye only. */}
        {isExample && <span className="sr-only">Example card. </span>}
        {/* The word straddles the card's top edge, right of the title's reserve and left of the coarse ⋯, so it overlaps no text or control; aria-hidden because the board's live region announces the move (#2892 ux-review). */}
        {arrived && !compact && <span data-testid="card-arrival" aria-hidden="true" className="pointer-events-none absolute -top-2.5 right-2 [@media(pointer:coarse)]:right-12 px-1 rounded bg-surface text-xs font-semibold text-info">Moved</span>}
        {/* The title reserves room for the overlay controls at coarse pointers (always shown there) and, at fine pointers, on a selected or keyboard-focused card (selectionPad, #2923); hover and a mouse press never re-wrap it. */}
        {/* Parent line (#1104): one line above the title, in link color,
            wrapping, with the parent's board and column (#3498). Text, not a link: the whole face is one control. A
            hidden parent names nothing (frontend/CLAUDE.md § Cards). The share
            payload carries no `parent`, so a public link shows no line. */}
        {!compact && density === "comfortable" && card.parent && (
          <p data-testid="card-parent-line" className={`mb-0.5 text-[11px] leading-snug break-words ${card.parent.hidden ? "text-fg-tertiary" : selected || contextTarget ? "text-info-on-tint" : "text-info"}${selectionPad}${
            menuEnabled ? menuReserve : ""
          }`}>
            {card.parent.hidden ? (
              <>
                <LockGlyph className="mr-1" />
                {LINKED_CARD_HIDDEN}
              </>
            ) : (
              <>
                <span className="sr-only">Parent: </span>
                <span aria-hidden="true">↳ </span>
                <CardParentPath parent={card.parent} />
              </>
            )}
          </p>
        )}
        {compact ? (
          <CardCompactRow
            dragSource={isDragging && !overlay}
            title={card.title.trim() || "Untitled card"}
            untitled={!card.title.trim()}
            archived={!!card.archived_at}
            dense={density === "dense"}
            selectionPad={selectionPad}
            signal={compactSignal}
            // The blocked label already says "Also waiting until Nov 3: ..." (#1842).
            alsoSr={secondaryWords.filter((x) => x.kind !== "waiting").map((x) => secondaryLabel(x)).join(". ")}
            reassign={reassignReason ? {
              reason: reassignReason,
              title: `${NEEDS_REASSIGNMENT_LABEL}: ${needsReassignmentReasonText(reassignReason)}`,
              sr: `needs reassignment: ${needsReassignmentReasonText(reassignReason)}`,
              toneClass: urgencyBadgeToneClass("warning", aging.stage),
              word: "Reassign",
              short: NEEDS_REASSIGNMENT_SHORT,
            } : null}
            values={compactValues}
            extras={compactExtras}
            extrasCount={compactExtrasCount}
            signalCount={compactSignalCount}
            owner={compactOwner}
          />
        ) : (
        <RowWrap {...(oneRow ? { className: `flex items-center gap-2 [container-type:inline-size]${selectionPad}`, "data-testid": compact ? "card-compact-row" : "card-dense-row", ref: denseRowRef } : {})}>
        <p title={compact || density !== "comfortable" ? card.title : undefined} className={`leading-snug ${oneRow ? "flex-1 min-w-0 " : ""}${denseRow ? `${denseTitleMin} ${denseField && !reassignReason ? "[@container(min-width:6.5rem)_and_(max-width:8.5rem)]:-mr-1 " : ""}` : ""}${compact ? "text-xs text-fg line-clamp-1" : `text-sm font-semibold text-fg ${denseRow ? "line-clamp-1" : "line-clamp-2"}`}${
          // #3314: at Dense the row's own reserve (`menuPad`) already clears the 44 px ⋯ at coarse pointers, and the
          // Reassign chip, weight and owner sit right of the title, so a title reserve would only push the owner out.
          menuEnabled && !denseRow ? menuReserve : ""
        }${oneRow ? "" : selectionPad}`}>
          {!staleBadgeShown && <AgingCue stage={aging.stage} idleDays={aging.idleDays} thresholdDays={staleColumn && thresholdDays} columnName={staleColumn?.name} />}
          {!compact ? (splitTitle ? splitTitle.head : card.title) : card.title}
          {/* #3203: part of the card's name ("Mobile nav, needs reassignment, ..."); the visible chip below is aria-hidden. */}
          {reassignReason && <span className="sr-only">{`, needs reassignment, ${needsReassignmentReasonText(reassignReason)}`}</span>}
        </p>
        {reassignReason && (
          <span
            aria-hidden="true"
            data-testid="card-needs-reassignment"
            data-reason={reassignReason}
            title={`${NEEDS_REASSIGNMENT_LABEL}: ${needsReassignmentReasonText(reassignReason)}`}
            className={`${oneRow ? "shrink-0 whitespace-nowrap" : "mt-1 inline-block"} rounded border border-current px-1 text-xs font-semibold leading-tight ${urgencyBadgeToneClass("warning", aging.stage)}`}
          >
            {/* One-row faces (Dense, compact) use the short word so the title keeps its width. At Dense the chip never
                drops (#3314 owner decision: it is the admin's only visible cue); in a row under 12rem (where the title's
                8ch, the word and the owner do not fit one row after the age, `+1` and lead word have dropped) it
                shrinks to its short form. The chip is aria-hidden; the title's sr-only text names it either way. */}
            {denseRow ? (
              <>
                <span className="hidden [@container(min-width:12rem)]:inline">Reassign</span>
                <span data-testid="card-reassign-short-form" className="[@container(min-width:12rem)]:hidden">{NEEDS_REASSIGNMENT_SHORT}</span>
              </>
            ) : oneRow ? "Reassign" : NEEDS_REASSIGNMENT_LABEL}
          </span>
        )}

        {/* #2272: the text after " -- " is the subtitle (Comfortable only; Standard and Dense keep the title to one line). */}
        {showSubtitle && splitTitle && (
          <p data-testid="card-subtitle" className="mt-0.5 text-xs leading-snug text-fg-secondary line-clamp-1">{splitTitle.rest}</p>
        )}

        {/* #1920 spec § Cards row 2: track chips, only in a column that has tracks; #1102 gate progress when sub-columns are hidden. */}
        {gateProgress && <GateProgress index={gateProgress.index} names={gateProgress.names} />}
        {trackStates && trackStates.length > 0 && <TrackChips tracks={trackStates.map((t) => withPendingPick(t))} spelledOut={trackStatesSpelledOut} {...checkEditing} />}
        {/* #1922: pinned dimension chips and "N need attention"; words only (sr-only) at Dense and in the compact layout. */}
        {!sections.dimensions ? null : dimensionChipsVisible
          ? <DimensionChips dimensions={pinnedDimensions.map((t) => withPendingPick(t))} attention={dimensionAttention} spelledOut={trackStatesSpelledOut} {...checkEditing} />
          : dimensionSrText && <span data-testid="card-dimension-sr" className="sr-only">{dimensionSrText}</span>}

        {/* Description exists — indicator only; full content shown in card detail */}

        {hasMetadataRow && (
          <AvatarWrap {...(avatarInRow ? { className: `flex items-center gap-1 max-w-[60%] ${denseRow ? "min-w-0" : "shrink-0"}${denseField && !reassignReason ? DENSE_NARROW_WRAP : ""}` } : {})}>
          {/* metaClass (#1844): on a tinted card, `card-aging-meta` rescopes every
          // metadata text token in this row to its on-tint value, so the row
          // clears 4.5:1 on every aging stage. Empty on an untinted card, where
          // the row's quietest text is fg-tertiary (#1862): fg-muted and fg-faint
          are below 4.5:1 on bg-surface in dark mode, so they are not used here. */}
          <div
            data-testid="card-metadata-row"
            // #3314: a dropped (wrapped-away) pinned chip is still focusable; the browser would scroll this clipped row to show it and hide the lead.
            onScroll={denseRow ? (e) => { if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0; } : undefined}
            className={`flex items-center gap-1 ${avatarInRow || denseRow ? "min-w-0" : "mt-1.5"}${avatarInRow ? (denseRow ? " flex-auto" : " flex-1") : ""}${denseRow ? ` flex-wrap content-start gap-y-2 ${denseSlotDrawn ? "h-[1.375rem] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:gap-y-11" : "max-h-4"}${denseDroppedClasses}${denseField && !denseSlotDrawn ? DENSE_TEXT_LEAD_CAP : ""}` : ""} overflow-hidden ${card.assignee && !avatarInRow ? "min-h-5 pr-7" : ""}${metaClass ? ` ${metaClass}` : ""}`}
          >
            {/* Blocked indicator (#449) — FIRST in the row, and deliberately
                outside the `!compact` branch and every density gate.

                Position: the row clips right-to-left (`overflow-hidden` with no
                wrap at rest), so anything after a variable-width neighbour can
                be cut off on a narrow column. Leading position also puts every
                blocked card's marker in the same x-gutter, which is what makes
                a top-to-bottom column scan work.

                No density gate: it shows at every density, the one-row Dense face
                included, because blocked-ness is more actionable than checklist progress.
                `comfortable` is the default for boards created since 1.1, so
                gating it out there would mean the board-scan signal — the whole
                point of the feature — is missing on most boards.

                Inline SVG rather than an emoji: ⛔/🚫 render in their own fixed
                color and would ignore `text-danger`, so the badge would stop
                tracking the theme. The neutral 📎 badge gets away with it (the check
                mark is `CheckIcon` now); a danger signal cannot.

                Icon always, numeral only above 1 — at 1 the numeral repeats
                what the icon already says, and the exact count is always in the
                accessible name. `role="img"` + `aria-label` is required: at a
                count of 1 there is no text node, so without it the element has
                no accessible name at all. */}
            {/* Manual block (#1149) joins this same indicator rather than
                adding a second badge (§ System signals, departure 3): the
                glyph, then the elapsed time ("⊘ 3d") when a manual block is
                open. The time is the signal's second half, not a tooltip
                extra, so it renders at every density, compact included. A
                relation-only block keeps the icon-only form above, with its
                numeral from 2 up; when both apply the duration wins the
                visible slot and the relation count stays in the name. */}

            {/* The non-compact (per-user layout) branch shows the full density-driven
                metadata row. compact (single-line layout) keeps only the universal
                bits — blocked glyph, weight, assignee —
                regardless of density; it has no urgency badge, so its age cue is
                the AgingCue glyph in the title (#1843). */}
            {oneRow && (
              <>
                {leadNode(true)}
                {secondaryGlyphs}
                {/* The Dense field slot is at most 30% of the row (#2892 budget; `cqw` of the row's container).
                    #2910/#2924: a value that does not fit is not drawn; the face shows the same `+N` as the other
                    tiers (N is 1: the one Dense field), with the full `Name: value` in the title. The visible `+1` is
                    aria-hidden and the sr-only twin speaks `Name: value`, so a screen reader hears the field once, in
                    full, and never "plus one". The title is mouse-only; at coarse pointers the summary carries it.
                    Whichever of the two is not drawn stays out of flow and invisible (not focusable, not spoken), so
                    the row's drop plan can measure both (#3329). */}
                {denseRow && denseField && (
                  <>
                    <span data-drop-id="v1" data-testid={denseSlotDrawn ? "card-dense-field" : undefined} data-drop-alt={denseSlotDrawn ? undefined : ""} className={`flex shrink-0 min-w-0 max-w-[30cqw] overflow-hidden${denseSlotDrawn ? "" : DENSE_ALT_CLASS}`}
                      // The same cap `pinnedValueFits` reserves the value in, so the field's NAME ellipsizes when the row is short
                      // of room (#2910); without it the slot kept its full name's width and the plan dropped a value that fits.
                      style={hasPinnedValue && denseOthersPx > 0 ? { maxWidth: `min(30cqw, calc(60cqw - ${denseOthersPx}px))` } : undefined}>
                      {renderPinnedChip(denseField)}
                    </span>
                    {denseSlotDrawn ? (
                      <span data-drop-id="more" data-drop-alt="" aria-hidden="true" className={`text-xs shrink-0 whitespace-nowrap before:content-['+1']${DENSE_ALT_CLASS}`} />
                    ) : (
                      <span data-drop-id="more" data-drop-alt={denseMoreDropped ? "" : undefined} className={`text-xs text-fg-tertiary shrink-0 whitespace-nowrap${denseMoreDropped ? DENSE_ALT_CLASS : ""}`} data-testid="card-dense-field-more" title={pinnedChipText(denseField)}>
                        <span aria-hidden="true">+1</span>
                        {/* `visible`: still spoken when the `+1` around it is hidden. */}
                        <span className={`sr-only${denseMoreDropped ? " visible" : ""}`} data-testid="card-dense-field-sr">{pinnedChipText(denseField)}</span>
                      </span>
                    )}
                  </>
                )}
              </>
            )}

          </div>
          {oneRow && weightNode}
          {oneRow && ownerNode}
          </AvatarWrap>
        )}
        </RowWrap>
        )}

        {/* Slot 3, attention (#2892): the one lead signal, glyph + word + reason; empty when nothing needs attention. Names and reasons wrap. */}
        {fullFace && lead && (
          <div data-testid="card-status-row" className={`mt-1.5 flex items-start min-w-0${callout ? " flex-wrap gap-x-1" : ""}${metaClass ? ` ${metaClass}` : ""}`}>
            {leadNode(false)}
          </div>
        )}
        {/* Slot 4, chips: priority (High, Urgent) -> pinned fields -> labels -> +N. Admin colors only on chips. */}
        {/* A lone chip that cannot fit is still announced by the +N, so the row draws for hidden chips too. */}
        {fullFace && (shownChips.length > 0 || hiddenChips > 0) && (
          <div data-testid="card-metadata-row" className={`mt-1.5 flex items-center gap-1 flex-wrap min-w-0${metaClass ? ` ${metaClass}` : ""}`}>
            {shownChips.map((c) => c.node)}
            {hiddenChips > 0 && (
              <span className="text-xs text-fg-tertiary shrink-0" data-testid="card-chip-overflow" title={hiddenChipText}>
                <span aria-hidden="true">+{hiddenChips}</span>
                <span className="sr-only">{`, also ${hiddenChipText}`}</span>
              </span>
            )}
          </div>
        )}

        {/* Slots 5 and 6, footer (#2892): counts left; weight, due date, owner right. Owner always last. */}
        {fullFace && (
          <div data-testid="card-footer" className={`mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0${metaClass ? ` ${metaClass}` : ""}`}>
            {/* #2984: wrap, don't cut. The left group grows from its own width (no flex-1 basis of 0, no min-w-0), so
                the row wraps the right group onto its own line, right-aligned, before any count is squeezed under it. */}
            <div data-testid="card-footer-counts" className="flex flex-wrap items-center gap-x-1.5 gap-y-1 grow max-w-full">
              {shownCounts}
              {secondaryGlyph("stale", false)}
              {/* #2906 decision: an unmet entry requirement below the lead marks the footer with the lock, like
                  the stale clock, so it is not spoken-only on the full faces; its words are in card-secondary-sr. */}
              {secondaryGlyph("entry", false)}
            </div>
            <div data-testid="card-footer-meta" className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1 ml-auto max-w-full">
              {weightNode}
              {showFooterDue && (
                <span className="inline-flex items-center gap-0.5 text-xs font-medium text-fg-tertiary" title={`Due ${card.due_date}`}>
                  {secondaryGlyph("overdue", false)}
                  {secondaryGlyph("due-soon", false)}
                  {dueInfo!.label}
                </span>
              )}
              {ownerNode}
            </div>
            {/* Every secondary signal is carried in words whatever its home slot shows (#2892 ux-review): the
                Due date section may be off, and planned or entry signals have no glyph home on the full faces. */}
            {secondaryWords.length > 0 && (
              <span className="sr-only" data-testid="card-secondary-sr">{secondaryWords.map((x) => secondaryLabel(x)).join(". ")}</span>
            )}
          </div>
        )}

        {/* Dense face omissions: words for what the one-row face does not draw, so the
            card's accessible name stays whole (frontend/CLAUDE.md § Cards, calm-face
            omission rule). */}
        {denseSrText && <span className="sr-only" data-testid="card-dense-sr">{denseSrText}</span>}
        {/* The priority suffix closes the card's accessible content (#2279). */}
        {prioritySuffix && <span className="sr-only" data-testid="card-priority-sr">{prioritySuffix}</span>}
      </div>
    </div>
    </div>
    {peekVisible && anchorRect && !isDragging && !peekSuppressed && createPortal(
      <CardPeekPopover
        card={card}
        anchorRect={anchorRect}
        minTop={peekMinTop}
        onMouseEnter={() => { cancelHoverEnd(); setPeekVisible(true); }}
        onMouseLeave={endHover}
        // The full list: the preview counts dimension fields and leaves them out of its own field rows (#3510).
        customFieldDefinitions={allFieldDefinitions}
        userDateFormat={userDateFormat}
        userTimezone={userTimezone}
        laneNotApplicableIds={laneNotApplicableIds}
        stalenessDays={staleness_threshold_days}
        waitingOn={waitingOn(card)}
        // #2920: Edit switches the read-only summary to the editable one (the Shift+Enter / Shift+click path).
        onEdit={!readOnly && onClick ? () => { endHover(); onClick({ peek: true }); } : undefined}
        // Every signal in words: the lead as the face says it; a secondary one through `secondaryLabel` without
        // "Also", plus its own text when that adds a date or count ("Overdue · Jan 15").
        // #2911: the lead's stale callout is a signal too ("Due in 2 days · Stale 43d").
        signals={lead ? [leadLineText(lead, callout), ...secondaryWords.map((x) => {
          const w = secondaryLabel(x).replace(/^Also /, "");
          const words = w.charAt(0).toUpperCase() + w.slice(1);
          return x.text.toLowerCase().startsWith(w.toLowerCase()) ? x.text : words.includes(x.text) ? words : `${words} · ${x.text}`;
        })] : []}
      />,
      document.body,
    )}
    {quickEditDef && quickEditAnchor && (() => {
      const def = quickEditDef;
      const isCheck = isDimensionField(def);
      const selected = checkValue(card, def.id);
      return createPortal(
        <CustomFieldQuickEditPopover
          anchorRect={quickEditAnchor}
          choices={def.choices}
          label={isCheck ? `Value of ${def.name}` : undefined}
          checks={isCheck ? checkOptions(def, selected) : undefined}
          selected={selected}
          onSelect={(v) => { if (isCheck && v === selected) return; dismiss(checkToastKey(def.id)); void saveField(def, v); }}
          onDismiss={closeQuickEdit}
          returnFocusTo={quickEditTriggerEl}
        />,
        document.body,
      );
    })()}
    </>
  );
}, areFacePropsEqual);

export default CardItem;

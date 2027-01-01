import { NEEDS_REASSIGNMENT_ASSIGNEE, NEEDS_REASSIGNMENT_LABEL, useNeedsReassignment } from "./needsReassignment";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { BlockedFilledIcon } from "../Common/StatusIcons";
import { dueRangeLabel, isDueRangeActive, type DueRange } from "../../utils/dueRangeFilter";
import type { TrackState } from "../../utils/stages";
import type { ParentFilter } from "../../utils/parentFilter";
import type { PlannedFilter } from "../../utils/plannedFilter";
import type { EntryFilter } from "../../utils/entryFilter";
import type { Card, BoardFull, BoardUser, CustomFieldDefinition, Priority, User } from "../../types";
import { userDisplayName } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import CheckboxDropdown from "../Common/CheckboxDropdown";
import Avatar from "../Common/Avatar";
import ActiveMark from "../Common/ActiveMark";
import FilterChip from "./FilterChip";
import { buildFilterChips, chipFieldName, chipRowId, makeLaneValueFormatter } from "./filterChips";
import { fitCount } from "../../utils/chipOverflow";
import type { DimensionFilterKeys } from "../../utils/dimensionFilter";
import { dimensionFilterSummary, isDimensionFilterActive } from "../../utils/dimensionFilter";
import { DUE_DATE_OPTIONS, PRIORITY_OPTIONS, emptyCustomFieldFilterValue, isCustomFieldFilterActive } from "./filterOptions";
import { resolveCardSections } from "./cardSections";
import { choiceColor, explicitChoiceColor, isFormattedNumberField } from "../../utils/customFieldValue";
import GroupedNumberInput from "../Common/GroupedNumberInput";
import { choiceColorBase } from "../../constants/choiceColors";
import { isCardBlocked } from "../../utils/blockedState";
import { useInlineEditEscape } from "../../hooks/useInlineEditEscape";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { LaneFilterControl } from "./LaneFilterPopover";
import {
  isLaneFilterActive,
  laneFilterChipItems,
  laneFilterAvailable,
  laneFilterFields,
  laneTextValueChoices,
  isLaneBuiltinField,
  removeLaneItem,
  summarizeLaneFilter,
  type LaneFilter,
  type LaneFieldKey,
  type LaneValueFormatter,
} from "../../utils/laneFilter";
import type { NumberFilterValue } from "../../utils/numberFilter";
import { customFieldFilterText, hasChoiceOperator, isLegacyOp, personFilterValue, type ChoiceFilterOpKeys, type DateFilterValue, type MultiFilterValue, type TextFilterValue } from "../../utils/customFieldFilter";
import { cardJoinDimensionCount } from "../../utils/filterCards";
import { usePeople } from "../../contexts/PeopleContext";
import { personFilterOptions } from "../../utils/people";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

// #371 — one filter value per custom field, keyed by field_definition id in
// FilterState.customFields. #1847 — date, text/URL, dropdown/checkbox and
// multi-select entries carry an optional operator too (utils/customFieldFilter.ts,
// same absent-op-is-legacy rule). Number (#2357) adds
// between / is empty / has a value on top of equals — see
// utils/numberFilter.ts for the shape and the `equals: ""` constraint that
// keeps older SPAs from misreading a range entry. Matching is client-side and
// numeric (Number()), never a lexicographic compare of the stored TextField. Dropdown and checkbox share the multi-select
// "choice" shape since a checkbox is just a 2-choice dropdown for filtering
// purposes.
//
// #1391 — a multi-select field gets its own "multi_choice" kind rather than
// reusing "choice": the stored value is a JSON array, so matching must parse
// it and test exact membership, where "choice" compares the whole stored
// string. Same OR-within-the-field semantics as "choice": a card matches when
// it holds any of the picked entries.
export type CustomFieldFilterValue =
  | TextFilterValue
  | NumberFilterValue
  | DateFilterValue
  // #2653 — a dimension field's Resolution / Unassigned / Stale filters ride on
  // its choice entry (DimensionFilterKeys), optional so every older entry loads.
  | ({ kind: "choice"; values: string[] } & DimensionFilterKeys & ChoiceFilterOpKeys)
  | MultiFilterValue;

// eslint-disable-next-line react-refresh/only-export-components -- re-export keeps the existing import path
export { isCustomFieldFilterActive };

export interface FilterState {
  search: string;
  assigneeIds: number[]; // -1 = unassigned
  labelIds: number[];
  priorities: Priority[];
  dueDate: "overdue" | "today" | "this_week" | "none" | null;
  /** #371 — keyed by CustomFieldDefinition.id. */
  customFields: Record<number, CustomFieldFilterValue>;
  /**
   * #371 — which custom fields have an open control in the toolbar row. Not
   * itself a filter (an empty/open control filters nothing) — this is UI
   * state so an admin can open a control before typing into it without it
   * disappearing. Seeded to the board's pinned field ids on first load per
   * board; see usePersistedFilters' self-heal fallback.
   */
  visibleCustomFieldFilterIds: number[];
  /**
   * #1149 — show only blocked cards (manual or relation blocks, the union
   * `isCardBlocked` computes). Optional so every filter persisted or saved
   * before this field existed still loads; absent reads as false.
   */
  blockedOnly?: boolean;
  /**
   * #2367 — show only cards in these sub-columns (ids from `column.sub_columns`).
   * Optional and absent from EMPTY_FILTER, so every filter persisted or saved
   * before it existed still loads, and Clear all drops it.
   */
  subColumnIds?: number[];
  /**
   * #2367 — show only cards with at least one track in one of these states on
   * their own stage. Optional and absent from EMPTY_FILTER, like `subColumnIds`.
   */
  trackStates?: TrackState[];
  /**
   * #2205 — rules that hide swimlanes by their own custom field values.
   * Optional and absent from EMPTY_FILTER, so every filter persisted or saved
   * before lane filters existed still loads, and Clear all drops it. Card
   * filters are unaffected; the two are AND-ed on the board.
   */
  laneFilter?: LaneFilter;
  /**
   * #2209 — the Parent filter on a child board: "any", "none" or a parent card id. Optional and absent
   * from EMPTY_FILTER (absent = Any), like `subColumnIds`. Matched on `Card.parent`.
   */
  parentFilter?: ParentFilter;
  /**
   * #2370 — the Parent lane filter on a child board: one parent-board lane id. Optional and absent from
   * EMPTY_FILTER (absent = Any), like `parentFilter`. Matched on `Card.parent.swimlane_id`.
   */
  parentLaneFilter?: number;
  /**
   * #2550 — the Planned filter on a child board: "hide" or "only" planned children. Optional and absent
   * from EMPTY_FILTER (absent = Any), like `parentFilter`. Matched on the card's own `planned` field.
   */
  plannedFilter?: PlannedFilter;
  /** #2656 — the Entry requirements facet; optional and absent from EMPTY_FILTER (absent = Any), like `plannedFilter`. */
  entryFilter?: EntryFilter;
  /**
   * #2742 — the Due date Custom range (inclusive YYYY-MM-DD bounds, either optional). Optional and absent
   * from EMPTY_FILTER, like `plannedFilter`; the panel keeps it and a `dueDate` preset mutually exclusive.
   */
  dueRange?: DueRange;
  /**
   * #1309 — how the card filter dimensions combine: "and" (every active filter
   * must match; also what absent means) or "or" (any one). Search and lane
   * filters always AND. Optional and absent from EMPTY_FILTER, so Clear all
   * drops it; normalizeFiltersForSave drops "and" so an and-filter saves as one
   * from before the switch.
   */
  cardJoin?: "and" | "or";
  /**
   * #3048 — how the picked labels combine within the Label filter: "and" (the
   * card has every picked label; also what absent means, so every filter saved
   * before this key existed keeps its results) or "or" (any one of them).
   * Same vocabulary as `cardJoin`. Optional and absent from EMPTY_FILTER;
   * normalizeFiltersForSave drops "and". Assignees have no such key: a card has
   * one assignee, so "all of two people" could never match and they stay "any".
   */
  labelJoin?: "and" | "or";
}

// eslint-disable-next-line react-refresh/only-export-components -- intentional utility export, co-located with the component for cohesion
export const EMPTY_FILTER: FilterState = {
  search: "",
  assigneeIds: [],
  labelIds: [],
  priorities: [],
  dueDate: null,
  customFields: {},
  visibleCustomFieldFilterIds: [],
  blockedOnly: false,
};

// eslint-disable-next-line react-refresh/only-export-components -- intentional utility export, co-located with the component for cohesion
export function countActiveFilters(f: FilterState): number {
  return [
    f.search !== "",
    f.assigneeIds.length > 0,
    f.labelIds.length > 0,
    f.priorities.length > 0,
    f.dueDate !== null,
    Object.values(f.customFields).some((element) => isCustomFieldFilterActive(element)),
    !!f.blockedOnly,
    (f.subColumnIds?.length ?? 0) > 0,
    (f.trackStates?.length ?? 0) > 0,
    f.parentFilter !== undefined,
    f.parentLaneFilter !== undefined,
    f.plannedFilter !== undefined,
    f.entryFilter !== undefined,
    isDueRangeActive(f.dueRange),
    // #2205 — all lane rules count as one dimension; the per-rule count is on the Lanes trigger.
    isLaneFilterActive(f.laneFilter),
  ].filter(Boolean).length;
}


interface Props {
  board: BoardFull;
  filters: FilterState;
  onChange: (filters: FilterState) => void;
  searchRef?: RefObject<HTMLInputElement | null>;
  isSearching?: boolean;
  currentUser?: User | null;
  hiddenCount?: number;
  /**
   * Search scope — "board" searches card fields on this board, "all" signals
   * a palette-driven cross-board search. Persisted to the URL via ?scope=all
   * (absent ⇒ "board"). Controlled by BoardView.
   */
  scope?: "board" | "all";
  onScopeChange?: (scope: "board" | "all") => void;
  /** The user's `date_format` preference, for date custom-field chips (#1993). */
  userDateFormat?: string;
  /** #2205 — lanes the lane filter hides (excludes the focused lane, which always shows). */
  hiddenLaneCount?: number;
  /** #2214 — a card filter or Show chip is active (BoardView's filteredCardIds is set). */
  cardFilterActive?: boolean;
  /** #2337 — lane rules the viewer's filter carries on fields they cannot use. */
  ignoredLaneRuleCount?: number;
  /** #2205 — the Lanes trigger, so BoardView can open the popover from its notices. */
  lanesTriggerRef?: RefObject<HTMLButtonElement | null>;
  /** #2660 — open the Lanes popover on this field's rule (added when none exists). */
  lanePreselectField?: LaneFieldKey | null;
  onLanePreselectConsumed?: () => void;
  /**
   * #2696 — a removal or Clear all that raises the shared "Undo" toast. Without it the bar applies the
   * change through `onChange` alone (no toast), as isolated tests and the Lens do.
   */
  onChangeUndoable?: (next: FilterState, message: string) => void;
  /** #2696 — click or Enter on a chip: open the Filter panel on that field's editor; Esc returns focus to `from`. */
  onEditChip?: (rowId: string, from: HTMLElement, chipKey: string) => void;
  /** #2741 — the chip whose anchored editor is open. */
  editingChipKey?: string | null;
  /** #3050 — click or Enter on the "Matching any" chip: open the Filter panel on its And/Or switch. */
  onOpenJoin?: (from: HTMLElement) => void;
  /** #2696 — "+N more": open the Filter panel on the Active section, focusing the first row the bar does not show. */
  onShowMoreChips?: (rowId: string, from: HTMLElement) => void;
}

interface MyCardsButtonProps {
  currentUser: User;
  filters: FilterState;
  onChange: (filters: FilterState) => void;
}

interface BlockedOnlyButtonProps {
  filters: FilterState;
  onChange: (filters: FilterState) => void;
  /** Blocked cards on the board, manual and relation (#1149). */
  blockedCount: number;
}

/**
 * "Blocked only" toggle (#1149). A single filter, so it shows its active
 * state the way My cards does (aria-pressed + `border-primary-soft text-info`); the
 * count says how many cards the filter would keep, and is part of the
 * accessible name because the visible number alone has no label.
 */
function BlockedOnlyButton({ filters, onChange, blockedCount }: BlockedOnlyButtonProps) {
  const isActive = !!filters.blockedOnly;
  const name = `Blocked only, ${blockedCount} ${blockedCount === 1 ? "blocked card" : "blocked cards"}`;
  return (
    <button
      type="button"
      onClick={() => onChange({ ...filters, blockedOnly: !isActive })}
      aria-pressed={isActive}
      aria-label={name}
      title={isActive ? "Remove Blocked only filter" : "Show only blocked cards"}
      className={`bg-surface border rounded py-1 text-sm focus:outline-none flex items-center gap-1.5 transition shrink-0 focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-sunken ${
        isActive
          ? "px-2 border-primary-soft text-info"
          : "px-[1.0625rem] border-line-strong text-fg-secondary hover:border-line-emphasis"
      }`}
    >
      {isActive && <ActiveMark active />}
      <BlockedFilledIcon size={12} className="text-danger" />
      Blocked only{" "}
      <span aria-hidden="true" className="text-xs text-fg-tertiary tabular-nums">{blockedCount}</span>
    </button>
  );
}

function MyCardsButton({ currentUser, filters, onChange }: MyCardsButtonProps) {
  const isActive =
    filters.assigneeIds.length === 1 && filters.assigneeIds[0] === currentUser.id;

  return (
    <button
      onClick={() => onChange({ ...filters, assigneeIds: isActive ? [] : [currentUser.id] })}
      aria-pressed={isActive}
      title={isActive ? "Remove My cards filter" : "Show only cards assigned to me"}
      className={`bg-surface border rounded py-1 text-sm focus:outline-none flex items-center gap-1.5 transition shrink-0 focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-sunken ${
        isActive
          ? "px-2 border-primary-soft text-info"
          : "px-[1.0625rem] border-line-strong text-fg-secondary hover:border-line-emphasis"
      }`}
    >
      {isActive && <ActiveMark active />}
      <Avatar user={currentUser} size="xs" />
      My cards
    </button>
  );
}

// #964 — the four built-in facets that used to render as always-visible
// dropdowns in Row 1. They now stay collapsed until picked from the
// "+ Filter" menu. FACET_ORDER is the canonical render order regardless of
// pick order, matching the order the dropdowns appeared in before this
// change.
// #871 — Blocked is NOT a facet: the Blocked only button is its one entry
// point. `blockedOnly` (URL `f_blocked`, saved filters) still applies.
type FacetId = "assignee" | "label" | "priority" | "dueDate";
/** #2696 — the chip row's `gap-1.5`, and the room "+N more" needs, for the one-line fit. */
const MEASURE_GAP_PX = 6;
const MORE_BUTTON_WIDTH_PX = 84;
const FACET_ORDER: FacetId[] = ["assignee", "label", "priority", "dueDate"];
const FACET_OPTIONS: { value: FacetId; label: string }[] = [
  { value: "assignee", label: "Assignee" },
  { value: "label", label: "Label" },
  { value: "priority", label: "Priority" },
  { value: "dueDate", label: "Due date" },
];

export default function FilterBar({ board, filters, onChange, searchRef, isSearching, currentUser, hiddenCount = 0, scope = "board", onScopeChange, userDateFormat = "MM/DD/YYYY", hiddenLaneCount = 0, lanesTriggerRef, cardFilterActive = false, ignoredLaneRuleCount = 0, lanePreselectField = null, onLanePreselectConsumed, onChangeUndoable, onEditChip, onShowMoreChips, editingChipKey = null, onOpenJoin }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  // #3203: the Needs reassignment Assignee value, board admins only (null for everyone else).
  const needsReassignment = useNeedsReassignment();
  const activeCount = countActiveFilters(filters);
  // #2205 — the swimlane fields this viewer may rule on. Admin-only fields are
  // offered to admins only: their values are never sent to other roles.
  const isBoardAdmin = board.current_user_role === "admin" || board.current_user_role === "site_admin";
  const swimlaneDefs = board.swimlane_custom_field_definitions;
  const laneFields = useMemo(() => laneFilterFields(swimlaneDefs ?? [], isBoardAdmin, board.swimlanes), [swimlaneDefs, isBoardAdmin, board.swimlanes]);
  const people = usePeople();
  const laneFmt: LaneValueFormatter = useMemo(() => makeLaneValueFormatter(swimlaneDefs, userDateFormat, people), [swimlaneDefs, userDateFormat, people]);
  // Memoized: chips and the summary are pure in these inputs, and the filter
  // strip re-renders on every keystroke in the search box (#2205 perf-check).
  const laneChips = useMemo(
    () => laneFilterChipItems(filters.laneFilter, laneFields, laneFmt),
    [filters.laneFilter, laneFields, laneFmt],
  );
  const laneRuleCount = useMemo(
    () => summarizeLaneFilter(filters.laneFilter, laneFields, laneFmt).completeCount,
    [filters.laneFilter, laneFields, laneFmt],
  );
  // #2226 — the values text `is` / `is not` lane rules choose from.
  const laneTextChoices = useMemo(() => laneTextValueChoices(board.swimlanes, laneFields), [board.swimlanes, laneFields]);
  const ownLanesTriggerRef = useRef<HTMLButtonElement>(null);
  const lanesTrigger = lanesTriggerRef ?? ownLanesTriggerRef;
  const chipGroupRef = useRef<HTMLDivElement>(null);
  const searchDisabled = scope === "all";
  const blockedCount = useMemo(() => board.cards.filter(isCardBlocked).length, [board.cards]);

  // #964 — which built-in facet controls are currently expanded in Row 1.
  // Deliberately local, ephemeral UI state, NOT a FilterState field: it is
  // not persisted (usePersistedFilters), not serialized into a saved filter
  // (useSavedFilters' state_json goes through the backend's allow-list, which
  // already doesn't know about #371's visibleCustomFieldFilterIds — adding a
  // second UI-only array here would compound that pre-existing gap rather
  // than fix it). A board switch/reload always starts with every facet
  // collapsed, mirroring "+ Custom fields" starting empty for a fresh visit.
  const [openFacetIds, setOpenFacetIds] = useState<FacetId[]>([]);
  // #1850 — the field a single "+ Custom fields" pick just added, and the bump that closes that menu.
  const [justAddedFieldId, setJustAddedFieldId] = useState<number | null>(null);
  const [customPickerClose, setCustomPickerClose] = useState(0);
  // Consumed by the new control's mount (autoFocus / openOnMount), then cleared so a later remount does not grab focus.
  useLayoutEffect(() => {
    if (justAddedFieldId !== null) setJustAddedFieldId(null);
  }, [justAddedFieldId]);
  // #2891 — a hidden card section's facet is not offered, unless it is open or
  // filtering, so an applied filter can always be seen and removed.
  const cardSections = resolveCardSections(board.card_sections);
  const offeredFacets = FACET_OPTIONS.filter((o) =>
    (o.value === "priority" && !cardSections.priority && filters.priorities.length === 0 && !openFacetIds.includes(o.value)) ||
    (o.value === "dueDate" && !cardSections.due_date && filters.dueDate === null && !isDueRangeActive(filters.dueRange) && !openFacetIds.includes(o.value))
      ? false
      : true,
  );
  const filterMenuTriggerRef = useRef<HTMLButtonElement>(null);

  const activeBuiltInFacetCount = [
    filters.assigneeIds.length > 0,
    filters.labelIds.length > 0,
    filters.priorities.length > 0,
    filters.dueDate !== null || isDueRangeActive(filters.dueRange),
    !!filters.blockedOnly,
  ].filter(Boolean).length;

  // #964 — a facet's control auto-collapses out of Row 1 the moment the user
  // closes it (Escape, outside click, or re-toggling), unlike custom fields
  // (which stay open once revealed — see the comment on the custom-field
  // chip dismiss handler below for why that's the right call there but not
  // here). On Escape, useDropdownEscape refocuses the facet's own trigger
  // button before it unmounts, which then strands focus on <body> once React
  // removes that node — that's the one case worth recovering from by
  // refocusing "+ Filter"'s trigger. An *outside click* must NOT get the same
  // recovery: the click already moved focus (or intentionally landed on a
  // non-focusable part of the page, which also reads as document.body) to
  // wherever the user meant to go, so grabbing focus back would be a bug, not
  // a fix. document.activeElement alone can't tell these two cases apart —
  // both can legitimately observe <body> — so escapeCloseRef records whether
  // the close now being processed was actually triggered by Escape.
  const escapeCloseRef = useRef(false);

  // Escape in the focused search box clears it and drops focus, through the stack so it does not also
  // clear the card selection (#1860). Keyed on the focused element, not the ref: searchRef is optional.
  useInlineEditEscape(
    () => document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.boardSearch === "true",
    () => {
      onChange({ ...filters, search: "" });
      (document.activeElement as HTMLInputElement).blur();
    },
  );

  const handleRow1KeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // Row 1's own onKeyDown (React's synthetic bubble phase, delegated at the
    // app root) fires before useEscapeStack's document-level listener, so
    // this flag is already set by the time a facet's onOpenChange(false)
    // — triggered by the very same Escape keypress — runs and consumes it.
    // Self-resetting on the next tick means an Escape that closes something
    // other than a built-in facet (e.g. "+ Filter" itself, which has no
    // onOpenChange wired here) never leaves a stale true behind to
    // mis-attribute a later, unrelated outside-click close.
    escapeCloseRef.current = true;
    setTimeout(() => {
      escapeCloseRef.current = false;
    }, 0);
  };

  // Tab off a portaled facet menu closes it and refocuses the facet's trigger
  // (AnchoredMenuPanel, #1482). Collapsing the facet on that close would unmount
  // the trigger that just took focus and drop it to <body>, so a Tab-out keeps
  // the facet mounted. Capture phase: the panel's own handler (which triggers
  // the close) runs before Row 1's bubble handler.
  const tabCloseRef = useRef(false);
  const handleRow1KeyDownCapture = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !(e.target instanceof Element) || !e.target.closest("[data-anchored-menu]")) return;
    tabCloseRef.current = true;
    setTimeout(() => {
      tabCloseRef.current = false;
    }, 0);
  };

  const handleFacetOpenChange = (id: FacetId, open: boolean) => {
    if (open) return;
    if (tabCloseRef.current) return;
    setOpenFacetIds((prev) => prev.filter((f) => f !== id));
    if (!escapeCloseRef.current) return;
    escapeCloseRef.current = false;
    setTimeout(() => {
      if (!document.body.contains(document.activeElement) || document.activeElement === document.body) {
        filterMenuTriggerRef.current?.focus();
      }
    }, 0);
  };

  // Derive chips from active filter state (search is excluded — the input
  // already communicates state)
  // A chip's dismissal calls its `onChange` synchronously; `dismissCapture` routes that one call through the
  // undo toast (#2696) without teaching every chip builder about it.
  const dismissCapture = useRef<((next: FilterState) => void) | null>(null);
  const chips = buildFilterChips(board, filters, (next) => (dismissCapture.current ?? onChange)(next), userDateFormat);
  const dismissWithUndo = (message: string, run: () => void) => {
    if (!onChangeUndoable) return run();
    dismissCapture.current = (next) => onChangeUndoable(next, message);
    try { run(); } finally { dismissCapture.current = null; }
  };

  // Assignee choices: the board's members, then any assignee on a card who is
  // not in the member list. The list omits users with all-content access for
  // readers who are not site admins (#1714), and their cards stay filterable.
  const assigneeUsers = new Map<number, BoardUser>(board.members.map((m) => [m.user.id, m.user]));
  for (const card of board.cards) {
    if (card.assignee && !assigneeUsers.has(card.assignee.id)) assigneeUsers.set(card.assignee.id, card.assignee);
  }

  // #2696 — the Filters button owns the visible card count ("N of M cards"), so "N cards hidden" is
  // spoken only (sr-only); "N lanes hidden" stays visible because no other surface shows it.
  const laneStatusText = hiddenLaneCount > 0 ? `${hiddenLaneCount} lane${hiddenLaneCount !== 1 ? "s" : ""} hidden` : "";
  const cardStatusText = hiddenCount > 0 ? `${hiddenCount} card${hiddenCount !== 1 ? "s" : ""} hidden` : "";

  // #2696 — every chip (built-in, then lane) as one list, so the bar can show a prefix of it on one line and
  // collapse the rest into "+N more". A lane chip carries its "and" / "or" join in its own item.
  const chipItems: { key: string; sig: string; rowId: string; node: ReactNode }[] = [
    // #1309 — "match any" changes what every other chip means, so it is never hidden: a chip of its own,
    // first, while it applies (2+ joined filters). Dismissing it goes back to matching all.
    ...(filters.cardJoin === "or" && cardJoinDimensionCount(filters) >= 2
      ? [{
          key: "card-join",
          sig: "card-join=or",
          rowId: "card-join",
          node: (
            <FilterChip
              label="Matching any"
              field="Match"
              onEdit={onOpenJoin}
              expanded={null}
              onDismiss={() => dismissWithUndo("Matching any removed", () => { const { cardJoin: _drop, ...rest } = filters; onChange(rest); })}
            />
          ),
        }]
      : []),
    // #3048 — the labels' Any changes what the label chips mean, so it shows as a chip of its own ahead of them
    // whenever it applies (2+ labels), including when it arrived from the URL or a saved filter.
    ...(filters.labelJoin === "or" && filters.labelIds.length >= 2
      ? [{
          key: "label-join",
          sig: "label-join=or",
          rowId: "label",
          node: (
            <FilterChip
              label="Any of these labels"
              field="Match labels"
              onEdit={onEditChip ? (el) => onEditChip("label", el, "label-join") : undefined}
              expanded={editingChipKey === "label-join"}
              onDismiss={() => dismissWithUndo("Matching any label removed", () => { const { labelJoin: _drop, ...rest } = filters; onChange(rest); })}
            />
          ),
        }]
      : []),
    ...chips.map((chip) => ({
      key: chip.key,
      sig: `${chip.key}=${chip.label}`,
      rowId: chipRowId(chip.key),
      node: (
        <FilterChip
          label={chip.label}
          colorDot={chip.colorDot}
          avatarUser={chip.avatarUser}
          field={chipFieldName(chip.key)}
          onEdit={onEditChip ? (el) => onEditChip(chipRowId(chip.key), el, chip.key) : undefined}
          expanded={editingChipKey === chip.key}
          onDismiss={() => dismissWithUndo(`${chip.label} removed`, chip.onDismiss)}
        />
      ),
    })),
    ...laneChips.map((chip, i) => ({
      key: `lane:${chip.id}`,
      sig: `lane:${chip.id}=${chip.label}`,
      rowId: "lanes",
      node: (
        <>
          {i > 0 && <span className="text-xs text-fg-tertiary">{chip.join}</span>}
          <FilterChip
            tag="Lane filters"
            label={chip.label}
            dataLaneChip
            field={onEditChip ? "Lane filters" : undefined}
            onEdit={onEditChip ? (el) => onEditChip("lanes", el, "lanes") : undefined}
            onDismiss={() => {
              if (!filters.laneFilter) return;
              const laneFilter = removeLaneItem(filters.laneFilter, chip.id);
              const next = { ...filters, laneFilter };
              if (!laneFilter) delete next.laneFilter;
              if (onChangeUndoable) onChangeUndoable(next, `Lane filters: ${chip.label} removed`);
              else onChange(next);
              // Focus the chip that takes this one's place, else the Lanes trigger.
              setTimeout(() => {
                const remaining = chipGroupRef.current?.querySelectorAll<HTMLElement>("[data-lane-chip]");
                const target = remaining?.[i] ?? remaining?.[i - 1];
                (target ?? lanesTrigger.current)?.focus();
              }, 0);
            }}
          />
        </>
      ),
    })),
  ];
  const chipKeys = chipItems.map((c) => c.sig).join("|");
  // How many chips the one line holds. Null (a new set of chips, or a resize) renders all of them so their
  // widths can be measured before paint; the layout effect then settles on the count that fits.
  const [fit, setFit] = useState<{ keys: string; count: number } | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const settled = fit !== null && fit.keys === chipKeys;
  // #2697 — on a phone the whole bar scrolls sideways as one line, so every chip shows and none folds into "+N more".
  const isPhone = useIsPhoneViewport("board");
  const shownCount = settled && !isPhone ? Math.min(fit.count, chipItems.length) : chipItems.length;
  const hiddenChipCount = chipItems.length - shownCount;
  // The first Active row the bar does not show; falls back to the first hidden chip's row when every row has a chip shown.
  const shownRows = new Set(chipItems.slice(0, shownCount).map((c) => c.rowId));
  const hiddenItems = chipItems.slice(shownCount);
  const firstHiddenRowId = (hiddenItems.find((c) => !shownRows.has(c.rowId)) ?? hiddenItems[0])?.rowId ?? "";
  useLayoutEffect(() => {
    const group = chipGroupRef.current;
    if (!group || settled) return;
    const widths = Array.from(group.querySelectorAll<HTMLElement>("[data-chip-item]")).map((el) => el.offsetWidth);
    setFit({ keys: chipKeys, count: fitCount(widths, group.clientWidth, MEASURE_GAP_PX, MORE_BUTTON_WIDTH_PX) });
  }, [settled, chipKeys]);
  const hasChipItems = chipItems.length > 0;
  useLayoutEffect(() => {
    const group = chipGroupRef.current;
    if (!group || typeof ResizeObserver === "undefined") return;
    let last = group.clientWidth;
    const ro = new ResizeObserver(() => {
      if (group.clientWidth === last) return;
      last = group.clientWidth;
      setFit(null);
    });
    ro.observe(group);
    return () => ro.disconnect();
  }, [hasChipItems]);

  return (
    // #2697 — on a phone the two rows become one line (controls, then chips) inside the bar's sideways scroller.
    <div className="flex flex-col flex-1 min-w-0 max-[599px]:flex-none max-[599px]:flex-row max-[599px]:items-center max-[599px]:gap-2 max-[599px]:w-max">
      {/* Row 1: filter controls */}
      {/* #2744 — one line: what does not fit scrolls sideways. Every menu these controls open is portaled; the
          padding keeps focus rings clear of the scroll box. */}
      <div data-testid="filter-controls-row" className="flex items-center gap-2 flex-nowrap max-[599px]:flex-nowrap min-[600px]:overflow-x-auto min-[600px]:-m-1 min-[600px]:p-1 min-[600px]:[&>*]:shrink-0" onKeyDown={handleRow1KeyDown} onKeyDownCapture={handleRow1KeyDownCapture}>
        <span className="w-px h-4 bg-surface-active shrink-0" />

        {currentUser && (
          <MyCardsButton currentUser={currentUser} filters={filters} onChange={onChange} />
        )}

        <BlockedOnlyButton filters={filters} onChange={onChange} blockedCount={blockedCount} />

        {/* #852 — scope toggle sits to the left of the search input. Selecting
            "Everywhere" sets ?scope=all AND opens the command palette (until
            #191 ships a dedicated global search surface). While scope=all, the
            board search input is disabled but retains its value, so flipping
            back to "This board" restores the user's search. */}
        {onScopeChange && (
          <SingleSelectDropdown
            portalMenu
            label="This board"
            triggerPrefix={<span>🔍</span>}
            options={[
              { value: "board", label: "This board" },
              { value: "all", label: "Everywhere" },
            ]}
            // Pass null when scope is the default "board" so the trigger renders
            // in the neutral (non-active-filter) color. Selecting "Everywhere"
            // flips it to the active-filter styling, which is the correct signal
            // that the user has diverted from the default scope.
            selected={scope === "all" ? "all" : null}
            onChange={(next) => {
              const resolved: "board" | "all" = next === "all" ? "all" : "board";
              onScopeChange(resolved);
              if (resolved === "all") {
                window.dispatchEvent(new CustomEvent("visiban:open-palette"));
              }
            }}
          />
        )}

        {/* #2744 — the search box gives up room first, so the one line scrolls only when that is not enough. */}
        <div className="flex flex-col shrink-0 w-36 min-[600px]:!shrink min-[600px]:min-w-24">
          <div className="relative min-w-0">
            <input
              ref={searchRef}
              type="text"
              placeholder="Search cards on this board…"
              value={filters.search}
              disabled={searchDisabled}
              title={searchDisabled ? "Switch scope to \"This board\" to search here" : undefined}
              aria-describedby={searchDisabled ? "filterbar-search-helper" : undefined}
              onChange={(e) => onChange({ ...filters, search: e.target.value })}
              data-board-search="true"
              aria-keyshortcuts={singleKeys ? "/" : undefined}
              className="bg-surface border border-line rounded px-2 py-1 pr-12 text-sm text-fg-secondary placeholder-fg-muted w-full min-w-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent disabled:opacity-40 disabled:cursor-not-allowed"
            />
            {/* `/` chip — makes the shortcut discoverable without needing to
                open the shortcuts overlay. Hidden while typing (filter has
                content), while searching (spinner takes the slot), and while
                the search is disabled (cross-board scope). Always pointer-
                events-none so it can't eat clicks intended for the input. */}
            {singleKeys && filters.search === "" && !isSearching && !searchDisabled && (
              <kbd
                aria-hidden="true"
                className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none inline-block bg-surface-hover text-fg text-xs font-mono leading-none px-1 py-0.5 rounded border border-line-strong"
              >
                /
              </kbd>
            )}
            {isSearching && !searchDisabled && (
              <span className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            )}
          </div>
          {searchDisabled && (
            <span id="filterbar-search-helper" className="text-xs text-fg-muted mt-0.5">
              Searching across all your boards
            </span>
          )}
        </div>

        {/* #964 — "+ Filter" replaces the four always-visible built-in facet
            dropdowns (Assignee/Label/Priority/Due date). Picking a facet here
            reveals its own control below (two-click flow, matching
            "+ Custom fields": pick, then open) — auto-opening the just-picked
            facet's menu would yank focus away from this still-open menu
            while the user may still be checking more facets. The badge
            counts facets with an active VALUE (independent of which are
            currently expanded) so it tracks the same signal as the chip row,
            not the toolbar's open/closed state. hideSelectionSummary keeps
            the trigger's own text pinned to "+ Filter" — without it,
            CheckboxDropdown's default label logic would render "+ Filter:
            Assignee, Label" once facets are picked, a second (and, once the
            badge is present, a conflicting) signal on top of the badge and
            the active border color. */}
        <CheckboxDropdown
          ref={filterMenuTriggerRef}
          label="+ Filter"
          hideSelectionSummary
          badge={activeBuiltInFacetCount || undefined}
          options={offeredFacets}
          selected={openFacetIds}
          onChange={setOpenFacetIds}
        />

        {FACET_ORDER.filter((id) => openFacetIds.includes(id)).map((id) => {
          switch (id) {
            case "assignee":
              return (
                <CheckboxDropdown
                  key="assignee"
                  label="Assignee"
                  options={[
                    { value: -1, label: "Unassigned" },
                    // #3203: board admins only (the map is null for everyone else).
                    ...(needsReassignment ? [{ value: NEEDS_REASSIGNMENT_ASSIGNEE, label: `${NEEDS_REASSIGNMENT_LABEL} (${needsReassignment.size})` }] : []),
                    ...[...assigneeUsers.values()].map((u) => ({ value: u.id, label: userDisplayName(u) })),
                  ]}
                  selected={filters.assigneeIds}
                  onChange={(assigneeIds) => onChange({ ...filters, assigneeIds })}
                  onOpenChange={(open) => handleFacetOpenChange("assignee", open)}
                />
              );
            case "label":
              return (
                <CheckboxDropdown
                  key="label"
                  label="Label"
                  options={board.labels.map((l) => ({ value: l.id, label: l.name, color: l.color }))}
                  selected={filters.labelIds}
                  onChange={(labelIds) => onChange({ ...filters, labelIds })}
                  onOpenChange={(open) => handleFacetOpenChange("label", open)}
                />
              );
            case "priority":
              return (
                <CheckboxDropdown
                  key="priority"
                  label="Priority"
                  options={PRIORITY_OPTIONS}
                  selected={filters.priorities}
                  onChange={(priorities) => onChange({ ...filters, priorities })}
                  onOpenChange={(open) => handleFacetOpenChange("priority", open)}
                />
              );
            case "dueDate": {
              // #2742 — a Custom range (set in the Filter panel) has no option here: the trigger names it and reads as active.
              const rangeLabel = filters.dueDate === null ? dueRangeLabel(filters.dueRange) : null;
              return (
                <SingleSelectDropdown
                  key="dueDate"
                  portalMenu
                  label="Due date"
                  options={DUE_DATE_OPTIONS}
                  selected={filters.dueDate}
                  unselectedLabel={rangeLabel !== null ? `Due date: ${rangeLabel}` : undefined}
                  active={rangeLabel !== null || filters.dueDate !== null}
                  onChange={(dueDate) => {
                    // #2742 — a preset replaces a Custom range; the two never apply together.
                    const { dueRange: _range, ...rest } = filters;
                    onChange({ ...rest, dueDate: dueDate as FilterState["dueDate"] });
                  }}
                  onOpenChange={(open) => handleFacetOpenChange("dueDate", open)}
                />
              );
            }
            default:
              return null;
          }
        })}

        {/* #371 — one control per field in visibleCustomFieldFilterIds (seeded
            to the board's pinned fields on first load; see
            usePersistedFilters). All 30 possible fields never get a
            permanent toolbar slot — the "+ Custom fields" picker below adds
            more on demand, matching Maya's "what I filter aligns with what I
            see on the card" mental model for the default set. */}
        {board.custom_field_definitions
          .filter((d) => filters.visibleCustomFieldFilterIds.includes(d.id))
          .sort((a, b) => a.position - b.position)
          .map((def) => (
            <CustomFieldFilterControl
              key={def.id}
              definition={def}
              cards={board.cards}
              value={filters.customFields[def.id] ?? emptyCustomFieldFilterValue(def)}
              onChange={(v) => onChange({ ...filters, customFields: { ...filters.customFields, [def.id]: v } })}
              justAdded={justAddedFieldId === def.id}
              userDateFormat={userDateFormat}
              onEdit={onEditChip ? (el) => onEditChip(`cf:${def.id}`, el, `cf:${def.id}`) : undefined}
              editing={editingChipKey === `cf:${def.id}`}
            />
          ))}

        {board.custom_field_definitions.length > 0 && (
          <CheckboxDropdown
            label="+ Custom fields"
            options={[...board.custom_field_definitions]
              // #2891 — a dimension is not offered while Dimensions is off, unless its control is already shown.
              .filter((d) => cardSections.dimensions || d.is_dimension !== true || filters.visibleCustomFieldFilterIds.includes(d.id))
              .sort((a, b) => a.position - b.position)
              .map((d) => ({ value: d.id, label: d.name }))}
            selected={filters.visibleCustomFieldFilterIds}
            closeSignal={customPickerClose}
            // Toggling a field here only shows/hides its control — it does not
            // itself filter anything until that control gets a value, so this
            // never touches `customFields`.
            // #1850 — one-step add: when a pick adds exactly one field, this menu
            // closes and the new control takes focus (an input) or opens (a
            // dropdown), so the user can filter at once. Closing first is what
            // keeps the new control from pulling focus out of a still-open menu.
            onChange={(visibleCustomFieldFilterIds) => {
              const added = visibleCustomFieldFilterIds.filter((fid) => !filters.visibleCustomFieldFilterIds.includes(fid));
              if (added.length === 1) {
                setJustAddedFieldId(added[0]);
                setCustomPickerClose((n) => n + 1);
              }
              onChange({ ...filters, visibleCustomFieldFilterIds });
            }}
          />
        )}

        {/* #2205, #2336 — offered when there is something to filter lanes by (laneFilterAvailable). */}
        {laneFilterAvailable(
          laneFields.filter((f) => !isLaneBuiltinField(f.id)).length,
          board.swimlanes.length,
          filters.laneFilter,
        ) && (
          <LaneFilterControl
            filter={filters.laneFilter}
            fields={laneFields}
            onChange={(laneFilter) => {
              const next = { ...filters, laneFilter };
              if (!laneFilter) delete next.laneFilter;
              onChange(next);
            }}
            fmt={laneFmt}
            activeRuleCount={laneRuleCount}
            triggerRef={lanesTrigger}
            textChoices={laneTextChoices}
            cardFilterActive={cardFilterActive}
            ignoredCount={ignoredLaneRuleCount}
            preselectField={lanePreselectField}
            onPreselectConsumed={onLanePreselectConsumed}
          />
        )}

        {activeCount > 0 && (
          <button
            onClick={() => (onChangeUndoable ? onChangeUndoable(EMPTY_FILTER, `${activeCount} filter${activeCount === 1 ? "" : "s"} cleared`) : onChange(EMPTY_FILTER))}
            className="text-xs text-fg-tertiary hover:text-fg hover:bg-surface-hover border border-line hover:border-line-emphasis rounded px-2 py-0.5 shrink-0 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Row 2: active filter chips (only when at least one chip exists). The
          status beside them is always mounted so its text is announced (#2205). */}
      <div className={`flex items-center gap-1.5 ${chips.length + laneChips.length > 0 || laneStatusText || cardStatusText ? "mt-1.5 max-[599px]:mt-0" : ""}`} data-testid="filter-chip-row">
        {chipItems.length > 0 && (
          <div ref={chipGroupRef} role="group" aria-label="Active filters" className="flex items-center gap-1.5 flex-nowrap overflow-hidden flex-1 min-w-0 max-[599px]:overflow-visible max-[599px]:flex-none">
            {chipItems.slice(0, shownCount).map((item) => (
              <span key={item.key} data-chip-item className="inline-flex items-center gap-1.5 shrink-0">{item.node}</span>
            ))}
            {hiddenChipCount > 0 && (
              <button
                type="button"
                ref={moreRef}
                data-chip-more
                aria-label={`${hiddenChipCount} more active filter${hiddenChipCount === 1 ? "" : "s"}. Open the filter panel.`}
                onClick={(e) => onShowMoreChips?.(firstHiddenRowId, e.currentTarget)}
                className="shrink-0 whitespace-nowrap text-xs font-medium text-info hover:bg-surface-hover border border-line rounded-full px-2 py-0.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface"
              >
                +{hiddenChipCount} more
              </button>
            )}
          </div>
        )}
        <span role="status" aria-live="polite" aria-atomic="true" className="ml-auto text-xs text-fg-tertiary shrink-0 whitespace-nowrap">
          {laneStatusText}
          {cardStatusText && (
            <span className="sr-only" data-testid="bar-cards-hidden">{laneStatusText ? " · " : ""}{cardStatusText}</span>
          )}
        </span>
      </div>
    </div>
  );
}

interface CustomFieldFilterControlProps {
  /** #1392 — the board's cards, so a person filter offers "Former member" only when one is stored. */
  cards: readonly Card[];
  definition: CustomFieldDefinition;
  value: CustomFieldFilterValue;
  onChange: (value: CustomFieldFilterValue) => void;
  /** #1850 — just added from "+ Custom fields": focus the input or open the menu on mount. */
  justAdded?: boolean;
  /** The user's date format, for the read-only summary of a non-default operator. */
  userDateFormat?: string;
  /** #3050 — open this field's editor (the chip popover, or the Filters panel on a phone) from the read-only summary. */
  onEdit?: (from: HTMLElement) => void;
  /** #3050 — this field's chip editor is open. */
  editing?: boolean;
}

/**
 * #3050 — the toolbar's read-only summary of a filter the toolbar cannot edit (a custom-field operator, or a
 * dimension's Resolution / Unassigned / Stale). With `onEdit` it is a button that opens the field's editor; its
 * accessible name begins with the visible summary (WCAG 2.5.3, #3049). Without one (isolated renders) it stays a
 * read-only box with the old title hint.
 */
function ReadOnlyFilterBox({ definition, text, onEdit, editing = false }: { definition: CustomFieldDefinition; text: string; onEdit?: (from: HTMLElement) => void; editing?: boolean }) {
  const width = { width: `${Math.max(6, text.length + 2)}ch` };
  // The summary can be long; the box caps at 24ch and the title carries the full text.
  const title = `${definition.name}: ${text}. ${onEdit ? "Click to change this filter" : "Change this filter in the Filter panel"}`;
  const box = "bg-surface-hover border border-line rounded px-2 py-1 text-sm text-fg-secondary min-w-24 max-w-[24ch] focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent shrink-0";
  if (!onEdit) {
    return <input type="text" readOnly aria-label={`${definition.name} filter`} value={text} title={title} className={`${box} text-ellipsis cursor-default`} style={width} />;
  }
  return (
    <button
      type="button"
      aria-label={`${text}, ${definition.name} filter`}
      aria-haspopup="dialog"
      aria-expanded={editing}
      data-chip-field={definition.name}
      title={title}
      onClick={(e) => onEdit(e.currentTarget)}
      className={`${box} max-[599px]:min-h-11 truncate text-left cursor-pointer hover:border-line-emphasis focus:ring-offset-1 focus:ring-offset-sunken`}
      style={width}
    >
      {text}
    </button>
  );
}

/**
 * #1850 — a visible field name before a toolbar input, so several open controls
 * can be told apart (a placeholder disappears once typed into). The input keeps
 * the same accessible name (label-in-name).
 */
function FieldLabel({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="inline-flex items-center gap-1 shrink-0">
      <span className="text-xs text-fg-muted max-w-[12ch] max-[599px]:max-w-[8ch] truncate" title={name}>{name}</span>
      {children}
    </label>
  );
}

/**
 * One toolbar control for one custom field (#371), styling matched to the
 * existing dimension controls (plain `<input>` for text/number/date — the
 * board search input already establishes that inline-input pattern in this
 * toolbar; `CheckboxDropdown` for dropdown/checkbox). A dropdown option's
 * dot matches the card face: the choice's explicit palette color (#1391) as
 * its `base` swatch when one is set, else the same deterministic hash dot as
 * the card-face chip. Multi-select options carry no dot.
 */
function CustomFieldFilterControl({ definition, cards, value, onChange, justAdded = false, userDateFormat = "MM/DD/YYYY", onEdit, editing = false }: CustomFieldFilterControlProps) {
  const people = usePeople();
  // The strip re-renders on every search keystroke, so the board's stored values are read once.
  const storedPeople = useMemo(
    () => (definition.field_type === "person" ? cards.flatMap((c) => c.custom_field_values.filter((v) => v.field_definition === definition.id).map((v) => v.value)) : []),
    [cards, definition],
  );
  // #2357, #1847 — the toolbar edits the legacy default operator only. With
  // another operator active (set in the Filter panel or a loaded saved filter)
  // it shows the filter read-only, from the same formatter as the chip: a
  // blank, editable box would hide the active filter, and typing in it would
  // silently drop the operator. An inactive entry stays an editable control,
  // since there is no filter to hide. A dimension's Resolution / Unassigned /
  // Stale (#2653) are shown the same way, below.
  const personAnyOf = definition.field_type === "person" && value.kind === "choice" && (value.op ?? "in") === "in";
  if (!personAnyOf && !isLegacyOp(value) && isCustomFieldFilterActive(value)) {
    const text = customFieldFilterText(definition, value, userDateFormat, people);
    return (
      <FieldLabel name={definition.name}>
        <ReadOnlyFilterBox definition={definition} text={text} onEdit={onEdit} editing={editing} />
      </FieldLabel>
    );
  }

  // #1392 — a person field's "is any of" (an entry without operands is an unused one).
  if (definition.field_type === "person" && value.kind === "choice") {
    const picked = value.operands ?? [];
    return (
      <CheckboxDropdown
        label={definition.name}
        options={personFilterOptions(people, storedPeople, picked)}
        selected={picked}
        onChange={(tokens) => onChange(personFilterValue("in", tokens))}
        openOnMount={justAdded}
      />
    );
  }

  // URL fields (#1390) filter exactly like text — a "contains" match on the
  // stored address — rather than falling through to the choice dropdown,
  // which would render with no options.
  if ((definition.field_type === "text" || definition.field_type === "url") && value.kind === "text") {
    return (
      <FieldLabel name={definition.name}>
        <input
          type="text"
          aria-label={definition.name}
          autoFocus={justAdded}
          value={value.query}
          onChange={(e) => onChange({ kind: "text", query: e.target.value })}
          placeholder="contains…"
          className="bg-surface border border-line rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted w-32 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent shrink-0"
        />
      </FieldLabel>
    );
  }

  if (definition.field_type === "multi_select") {
    // #1391 — the same CheckboxDropdown as a dropdown field; only the
    // matching in filterCards differs (exact membership in the stored array).
    return (
      <CheckboxDropdown
        label={definition.name}
        // No color dot: a multi-select entry never shows a dot anywhere (an
        // explicitly colored one is a tinted chip, an uncolored one neutral).
        options={definition.choices.map((c) => ({ value: c, label: c }))}
        selected={value.kind === "multi_choice" ? value.values : []}
        onChange={(values) => onChange({ kind: "multi_choice", values })}
        openOnMount={justAdded}
      />
    );
  }

  const boxClass = "bg-surface border border-line rounded px-2 py-1 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent shrink-0";

  if (definition.field_type === "number" && value.kind === "number") {
    return (
      <FieldLabel name={definition.name}>
        <GroupedNumberInput
          grouped={isFormattedNumberField(definition)}
          autoFocus={justAdded}
          value={value.equals}
          onValueChange={(equals) => onChange({ kind: "number", equals })}
          aria-label={definition.name}
          className={`${boxClass} w-24`}
        />
      </FieldLabel>
    );
  }

  if (definition.field_type === "date" && value.kind === "date") {
    return (
      <FieldLabel name={definition.name}>
        <input
          type="date"
          aria-label={definition.name}
          autoFocus={justAdded}
          value={value.equals}
          onChange={(e) => onChange({ kind: "date", equals: e.target.value })}
          className={`${boxClass} w-32`}
        />
      </FieldLabel>
    );
  }

  // #2653 — a dimension's Resolution / Unassigned / Stale filters live in the
  // Filter panel. While one is active the toolbar shows it read-only, as for a
  // number operator: the plain dropdown would hide it, and picking there would
  // still keep the keys but read as if only exact states were set.
  if (value.kind === "choice" && isDimensionFilterActive(value)) {
    const text = dimensionFilterSummary(value);
    return (
      <FieldLabel name={definition.name}>
        <ReadOnlyFilterBox definition={definition} text={text} onEdit={onEdit} editing={editing} />
      </FieldLabel>
    );
  }

  // dropdown / checkbox — both use the "choice" multi-select shape.
  const options =
    definition.field_type === "checkbox"
      ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }]
      : definition.choices.map((c) => {
          const key = explicitChoiceColor(definition, c);
          return { value: c, label: c, color: key ? choiceColorBase(key) : choiceColor(c) };
        });
  const selected = value.kind === "choice" ? value.values : [];

  return (
    <CheckboxDropdown
      label={definition.name}
      options={options}
      selected={selected}
      // Spread keeps any inactive dimension keys (#2653) rather than dropping them;
      // an inactive #1847 operator entry starts over as "is any of".
      onChange={(values) => onChange({ ...(value.kind === "choice" && !hasChoiceOperator(value) ? value : {}), kind: "choice", values })}
      openOnMount={justAdded}
    />
  );
}

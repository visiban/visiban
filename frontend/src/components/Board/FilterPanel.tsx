import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { dueRangeLabel } from "../../utils/dueRangeFilter";
import { DueDateEditor } from "./DueDateEditor";
import { createPortal } from "react-dom";
import type { BoardFull, BoardUser, CustomFieldDefinition, SavedFilter } from "../../types";
import { userDisplayName } from "../../types";
import { POPOVER_VIEWPORT_MARGIN, getVisibleViewport, subscribeVisualViewport, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { isCardBlocked } from "../../utils/blockedState";
import { parentFilterAvailable, parentFilterLabel, parentFilterOptions, parentLaneFilterLabel, parentLaneFilterOptions, type ParentFilter } from "../../utils/parentFilter";
import { plannedFilterAvailable, plannedFilterLabel, type PlannedFilter } from "../../utils/plannedFilter";
import { entryFilterLabel, type EntryFilter } from "../../utils/entryFilter";
import { boardHasEntryRequirements, cardEntryUnmetCount } from "../../utils/entryRequirements";
import { choiceColor, explicitChoiceColor, formatCustomFieldValue, CUSTOM_FIELD_TYPE_LABEL } from "../../utils/customFieldValue";
import { choiceColorBase } from "../../constants/choiceColors";
import { isLaneBuiltinField, laneValueLabel, type LaneFieldKey, isLaneFilterActive, laneFilterAvailable, laneFilterFields, laneTextValueChoices, summarizeLaneFilter } from "../../utils/laneFilter";
import LaneFilterPopover from "./LaneFilterPopover";
import FilterResultCount from "./FilterResultCount";
import type { AppliedSavedFilter } from "../../hooks/useAppliedSavedFilter";
import Tooltip from "../Common/Tooltip";
import ActiveMark from "../Common/ActiveMark";
import { MENU_ITEM_FOCUS_RING } from "../Common/menuItemFocusRing";
import { stageSubColumns } from "../../utils/stages";
import { DUE_DATE_OPTIONS, TRACK_STATE_OPTIONS, PRIORITY_OPTIONS, emptyCustomFieldFilterValue, isCustomFieldFilterActive } from "./filterOptions";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { SWIPE_DISMISS_DISTANCE } from "../../hooks/useSwipeDownDismiss";
import { FilterBarSwitch } from "./HideFilterBarButton";
import { FILTER_BAR_SHORTCUT } from "./filterBarToggle";
import { resolveLaneTiers } from "../../utils/laneBand";
import { DEFAULT_LANE_DETAILS_CAP } from "../../utils/laneBand";
import { filterCards } from "../../utils/filterCards";
import { applyValueHit, matchRange, searchFields, valueHitKey, type BuiltinFacetOptions, type SearchScope, type ValueHit, type NameHit } from "../../utils/filterFieldSearch";
import { isImeComposing } from "../../utils/imeComposition";
import { isRuleComplete, ruleValueText, type RuleFieldType } from "../../utils/fieldRules";
import DimensionFilterEditor from "./DimensionFilterEditor";
import { dimensionFilterSummary, isDimensionFilterActive } from "../../utils/dimensionFilter";
import { isDimensionField } from "../../utils/stages";
import NumberFilterEditor from "./NumberFilterEditor";
import { numberFilterDisplay } from "../../utils/numberFilter";
import { makeLaneValueFormatter } from "./filterChips";
import { addedValues, applyRecent, entryKey, isRecentActive, loadGroupState, loadRecent, recordRecent, saveGroupState, RECENT_SHOWN, type GroupId, type RecentEntry } from "../../utils/filterRecent";
import { EMPTY_FILTER, type CustomFieldFilterValue, type FilterState } from "./FilterBar";

interface Props {
  board: BoardFull;
  filters: FilterState;
  /** The same handler FilterBar gets: every edit clears the active saved-filter preset. */
  onChange: (next: FilterState) => void;
  activeCount: number;
  icon: React.ReactNode;
  savedFilters: SavedFilter[];
  /** True while the saved filters are still being fetched, so the list does not read as empty. */
  savedFiltersLoading?: boolean;
  activeFilterId: number | null;
  onLoadSaved: (saved: SavedFilter) => void;
  /** Whether the full filter bar (search, scope, My cards, Lanes) is showing under the toolbar. */
  filterBarShown: boolean;
  onToggleFilterBar: () => void;
  /** Opens the Lanes popover; with a field id, preselects that field's rule (#2660). */
  onOpenLaneFilters: (fieldId?: LaneFieldKey) => void;
  /** #2748 — passed to the Lane filters popover the Lanes row's Edit rules control opens (see FilterBar). */
  laneCardFilterActive?: boolean;
  ignoredLaneRuleCount?: number;
  /** The same save handler the filter bar's Saved dropdown uses; resolves with an error message on failure. */
  onSaveFilter?: (name: string) => Promise<{ error?: string }>;
  userDateFormat?: string;
  /**
   * Phones only (#2340): the Filter button also opens the View options, through a
   * "View options" button in this panel's heading row. Called with the Filter trigger,
   * which the View panel anchors to and returns focus to.
   */
  onOpenViewOptions?: (trigger: HTMLButtonElement) => void;
  /**
   * Phones (#2370 fix A10, canvas 2f g): the rows a child board's phone user reaches most come first, in this order:
   * Assignee, Parent, Parent lane, Planned, Due date; every other row keeps its place after them.
   */
  phoneOrder?: boolean;
  /** #2692 — keys the Recent rows (`board:{id}:user:{userId}:recent`); without it there are no Recent rows. */
  currentUserId?: number | null;
  /**
   * #2696 — a removal or Clear all that raises the shared "Undo" toast. The panel names the change in its
   * own live region and passes `announce: false`, so the toast is not announced a second time.
   */
  onChangeUndoable?: (next: FilterState, message: string, opts: { announce: boolean }) => void;
  /** #2696 — "24 of 61 cards" beside the button while any filter is active; null shows no count. */
  resultCount?: { shown: number; total: number } | null;
  /** #2706 — the saved filter named before the count. */
  appliedFilter?: AppliedSavedFilter | null;
  /** #2696 — the bar asks the panel to open: on one field's editor (a chip) or on Active ("+N more"). */
  request?: FilterPanelRequest | null;
}

/** #2696 — a bar chip or "+N more" opening the panel; a new `seq` is a new request. */
export interface FilterPanelRequest {
  seq: number;
  target: "editor" | "active";
  rowId: string;
  /** Esc closes the panel back to this element (the chip) rather than to the Filters button. */
  returnTo: HTMLElement | null;
}

/** 520px since #2437, kept by #2691: it fits a field label, a value and a card count without truncating typical values. */
const PANEL_WIDTH = 520;
/** #2691 — the pinned shell's height cap, `min(600px, 80vh)`, under the visible viewport cap. */
const panelMaxHeight = (visible: string) => `min(600px, 80vh, ${visible})`;
/** #2697 — the phone sheet opens to this share of the visible viewport, and grows to all of it. */
const SHEET_OPEN_FRACTION = 0.82;

/** #2694 — a checklist with more options than this gets an inner search. */
const OPTION_SEARCH_AT = 8;
const EDITOR_FOCUSABLE = "input:not([disabled]),select:not([disabled]),button:not([disabled])";

interface ChecklistOption { key: string; label: string; checked: boolean; onToggle: () => void; dot?: string; count?: number }

/**
 * #2694 — a checklist editor: options with card counts and, over 8 options, an inner search that narrows them.
 * Its query lives here, so closing the row resets it; every toggle applies at once through `onToggle`.
 */
function ChecklistOptions({ label, options, renderOption }: { label: string; options: ChecklistOption[]; renderOption: (o: ChecklistOption) => React.ReactNode }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  return (
    <div role="group" aria-label={label}>
      {options.length > OPTION_SEARCH_AT && (
        <input
          type="text"
          aria-label={`Search ${label} options`}
          placeholder="Search options"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="w-full mb-1 bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        />
      )}
      {shown.map((o) => renderOption(o))}
      {needle && shown.length === 0 && <p className="px-2 py-1 text-sm text-fg-secondary">No matching options.</p>}
    </div>
  );
}

/** A control that takes typed text: F types there, it never toggles the filter bar (#2691 F rule). */
function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset"].includes(el.type);
}
const FOCUSABLE = 'button:not([disabled]),select:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** #2692 — fewer fields than this is a flat list: no groups, no Recent, no scope chips. */
const GROUPED_AT = 10;
/** #2692 — from this many fields the search placeholder names the count. */
const COUNT_PLACEHOLDER_AT = 20;
/** #2692 — from this many active filters the Active header gets a Collapse control. */
const ACTIVE_COLLAPSE_AT = 6;
/** #2692 — an open group shows this many rows, then "Show N more …". */
const GROUP_VISIBLE = 5;
const GROUP_ORDER: GroupId[] = ["card", "lane", "custom"];
const GROUP_LABEL: Record<GroupId, string> = { card: "Card fields", lane: "Swimlane fields", custom: "Custom fields" };
const rowGroup = (rid: string): GroupId => (rid === "lanes" ? "lane" : rid.startsWith("cf:") ? "custom" : "card");
/** The FilterState keys a row clears; an optional key is dropped, a required one reset, like Clear all. */
const CLEAR_KEYS: Record<string, (keyof FilterState)[]> = {
  search: ["search"], assignee: ["assigneeIds"], label: ["labelIds"], priority: ["priorities"], dueDate: ["dueDate", "dueRange"], planned: ["plannedFilter"],
  blocked: ["blockedOnly"], parent: ["parentFilter"], parentLane: ["parentLaneFilter"], subColumn: ["subColumnIds"], trackState: ["trackStates"], lanes: ["laneFilter"],
};
/** "A, B +1": the first two values, then a count of the rest. */
const chipText = (row: Row): string => (row.parts && row.parts.length > 2 ? `${row.parts.slice(0, 2).join(", ")} +${row.parts.length - 2}` : (row.value ?? ""));

/** The phone Filter panel's leading rows (#2370 fix A10). */
const PHONE_ROW_ORDER: readonly RowId[] = ["assignee", "parent", "parentLane", "planned", "dueDate"];

type RowId = "search" | "assignee" | "label" | "priority" | "dueDate" | "planned" | "blocked" | "entry" | "parent" | "parentLane" | "subColumn" | "trackState" | "lanes" | `cf:${number}`;
interface Row {
  id: RowId;
  label: string;
  /** Current value text, or null when the row is not filtering. */
  value: string | null;
  /** #2550 — an accessible name of its own ("Planned filter: Hide planned"); the visible text otherwise. */
  ariaLabel?: string;
  /** The individual values behind `value`, for the "A, B +1" chip; absent for a single summary. */
  parts?: string[];
}

/** "Card" or "Swimlane" tag on a result row; text, not color, tells them apart. */
function ScopeTag({ scope }: { scope: "card" | "lane" }) {
  return <span className="shrink-0 text-xs font-medium text-fg-secondary border border-line rounded px-1.5 leading-4">{scope === "lane" ? "Swimlane" : "Card"}</span>;
}

/**
 * The board toolbar's Filter button and panel (#2301): a "Find a field" input,
 * one row per filterable field showing its value or "Any", and the saved
 * filters at the bottom. It is a presentation over the same FilterState that
 * FilterBar edits, so URL sync, persistence and saved filters are untouched.
 * A row expands in place to its editor (native checkboxes, radios and inputs,
 * so Tab, arrows and Space need no custom key handling). The Lanes row hands
 * off to the existing Lanes popover (#2205) rather than duplicating it.
 */
export default function FilterPanel({
  board, filters, onChange: onChangeProp, activeCount, icon, savedFilters, savedFiltersLoading = false, activeFilterId, onLoadSaved,
  filterBarShown, onToggleFilterBar, onOpenLaneFilters, onSaveFilter, userDateFormat = "MM/DD/YYYY", onOpenViewOptions, phoneOrder = false, currentUserId = null, onChangeUndoable, resultCount = null, appliedFilter = null, request = null, laneCardFilterActive = false, ignoredLaneRuleCount = 0,
}: Props) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [expanded, setExpanded] = useState<RowId | null>(null);
  const [saveMode, setSaveMode] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // #2691 — the result rows are one Tab stop with arrows inside (a roving tabindex): the last row focused keeps it.
  const [rovingKey, setRovingKey] = useState<string | null>(null);
  // #2692 — what the sections show is fixed when the panel opens and never re-sorts while it is open.
  const [openActive, setOpenActive] = useState<Set<string>>(new Set());
  // #2693 — what the last type-ahead add said ("Deal type: Expansion added. 24 of 61 cards."): shown and announced.
  const [addedNote, setAddedNote] = useState("");
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [groupState, setGroupState] = useState<Partial<Record<GroupId, boolean>>>({});
  const [defaultGroup, setDefaultGroup] = useState<GroupId>("card");
  const [showAll, setShowAll] = useState<Set<GroupId>>(new Set());
  const [activeFolded, setActiveFolded] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const handledRequest = useRef(0);
  const [pendingFocus, setPendingFocus] = useState<FilterPanelRequest | null>(null);
  const saveInputRef = useRef<HTMLInputElement>(null);
  const saveBtnRef = useRef<HTMLButtonElement>(null);
  const clearAllRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const id = useId();
  // #2697 — below 640px the panel is a bottom sheet: 82% tall, full height when dragged up or while typing.
  const isPhone = useIsPhoneViewport();
  const [sheetFull, setSheetFull] = useState(false);
  const scrimRef = useRef<HTMLDivElement>(null);
  const grabStart = useRef<number | null>(null);

  // #2748 — the Lanes row's Edit rules control opens the Lane filters popover over the panel, anchored to it.
  const editRulesRef = useRef<HTMLButtonElement>(null);
  const [laneEditor, setLaneEditor] = useState<DOMRect | null>(null);
  // An empty host inside the panel the popover is portaled into, so it is part of the modal panel (focus trap,
  // aria-modal, outside-click test) rather than a sibling at the end of <body>.
  const [laneEditorHost, setLaneEditorHost] = useState<HTMLDivElement | null>(null);
  const closeLaneEditor = useRef((refocus: boolean) => {
    setLaneEditor(null);
    if (refocus) editRulesRef.current?.focus();
  }).current;

  const close = () => {
    setOpen(false);
    setLaneEditor(null);
    setSheetFull(false);
    setAnchor(null);
    setQuery("");
    setAddedNote("");
    setScope("all");
    setExpanded(null);
    setSaveMode(false);
    setSaveError(null);
    setRovingKey(null);
  };
  // Priority 27, above the panel's own Escape (25): Escape cancels the name input first, a second one closes the panel.
  useEscapeStack(() => {
    if (!saveMode) return false;
    setSaveMode(false);
    setSaveError(null);
  }, 27);
  useEffect(() => {
    if (saveMode) saveInputRef.current?.focus();
  }, [saveMode]);
  // #2694 — priority 26, between the name input (27) and the panel (25): Escape closes an open editor first,
  // then a typed query (below), then the panel.
  useEscapeStack(() => {
    // The Lane filters popover over the panel (#2748) owns Escape at its own tier 25 while it is open.
    if (!open || expanded === null || laneEditor) return false;
    closeEditor();
  }, 26);
  // A row that just opened moves focus to its editor's first control, so the keyboard lands where it is editing.
  useEffect(() => {
    if (expanded === null) return;
    const row = rowButton(expanded);
    if (document.activeElement !== row) return;
    panelRef.current?.querySelector<HTMLElement>(`[data-fp-editor="${expanded}"]`)?.querySelector<HTMLElement>(EDITOR_FOCUSABLE)?.focus();
  }, [expanded]);
  // Popover tier 25, like the View menu. Escape clears a typed query first (#2437), then closes.
  useEscapeStack(() => {
    if (!open || laneEditor) return false;
    if (query !== "") {
      setQuery("");
      findRef.current?.focus();
      return;
    }
    close();
    // A panel opened from a bar chip returns to that chip (#2696) while it is still there.
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    (back?.isConnected ? back : triggerRef.current)?.focus();
  }, 25);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      // The Lane filters popover opened from Edit rules (#2748) is portaled into the panel, so `contains` covers it.
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t) || scrimRef.current?.contains(t)) return;
      close();
    };
    const onScroll = (e: Event) => {
      // On a phone the browser pans the page to keep a focused input above the keyboard; that is not an outside
      // scroll, and the modal sheet has a scrim for dismissal (#2697).
      if (isPhone) return;
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      close();
    };
    document.addEventListener("mousedown", onDown);
    // A soft keyboard resizes the viewport (height only) when the Find input
    // takes focus; closing on that would shut the panel as it opens. Ignore a
    // height-only resize while focus is inside the panel.
    let lastWidth = window.innerWidth;
    const onResize = () => {
      const widthChanged = window.innerWidth !== lastWidth;
      lastWidth = window.innerWidth;
      if (!widthChanged && panelRef.current?.contains(document.activeElement)) return;
      close();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, isPhone]);

  // #2697 — the sheet is anchored to the visible viewport, which the on-screen keyboard shrinks while the layout
  // viewport stays put; re-render on every visual viewport resize/scroll so its bottom and height follow.
  const [, setViewportTick] = useState(0);
  useEffect(() => {
    if (!open || !isPhone) return;
    return subscribeVisualViewport(() => setViewportTick((n) => n + 1));
  }, [open, isPhone]);

  // The panel is portaled to <body>: move focus to Find a field on open so Tab from the button does not skip it.
  useEffect(() => {
    if (open && anchor) findRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focus once per open
  }, [open, anchor !== null]);

  // #2691 — focus is contained while the panel is open: Tab wraps at either end (frontend/CLAUDE.md
  // § Focus containment for modal surfaces), so the panel is aria-modal and uses the shared trap.
  // It stays on while the Lane filters popover (#2748) is open: the popover is portaled into the panel and pushes
  // its own trap on top, so Tab cycles inside the popover, and Escape or Done there returns focus to Edit rules.
  useFocusTrap(panelRef, open && anchor !== null, () => triggerRef.current);
  const focusables = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
  // The board's single-key handler ignores keys inside the panel (data-shortcut-scope="popover"), so the
  // panel owns F itself: it toggles the bar from the switch, a row or an editor's checkbox, never from a
  // text field, because field names and values start with "f" (Forecast) and search must type them.
  const onPanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Lowercase only, like BoardView's handler (`e.key === "f"`); a held key toggles once, not per repeat.
    if (e.key !== FILTER_BAR_SHORTCUT || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTextEntry(e.target)) return;
    e.preventDefault();
    onToggleFilterBar();
  };
  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open && e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      focusables()[0]?.focus();
    }
  };
  const toggle = () => {
    if (open) return close();
    returnFocusRef.current = null;
    openPanel();
  };
  const openPanel = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({
        top: rect.bottom + 4,
        right: Math.max(POPOVER_VIEWPORT_MARGIN, Math.min(window.innerWidth - rect.right, window.innerWidth - PANEL_WIDTH - POPOVER_VIEWPORT_MARGIN)),
      });
    }
    openSections();
    setOpen(true);
  };

  // Assignee choices: board members plus any assignee on a card who is not in
  // the member list (same rule as FilterBar, #1714).
  const assigneeUsers = useMemo(() => {
    const m = new Map<number, BoardUser>(board.members.map((mem) => [mem.user.id, mem.user]));
    for (const c of board.cards) if (c.assignee && !m.has(c.assignee.id)) m.set(c.assignee.id, c.assignee);
    return [...m.values()];
  }, [board.members, board.cards]);
  const subColumnOptions = useMemo(
    () => board.columns.flatMap((c) => stageSubColumns(c).map((s) => ({ id: s.id, label: `${c.name}: ${s.name}` }))),
    [board.columns],
  );
  const hasSubColumns = subColumnOptions.length > 0;
  const hasTracks = board.columns.some((c) => (c.tracks?.length ?? 0) > 0);
  const blockedCount = useMemo(() => board.cards.filter(isCardBlocked).length, [board.cards]);
  /** #2694 — how many cards each checklist option matches; an option no card has reads 0. */
  const counts = useMemo(() => {
    const bump = (m: Map<string, number>, k: string | number) => m.set(String(k), (m.get(String(k)) ?? 0) + 1);
    const assignee = new Map<string, number>(), label = new Map<string, number>(), priority = new Map<string, number>(), custom = new Map<string, number>();
    for (const c of board.cards) {
      bump(assignee, c.assignee ? c.assignee.id : -1);
      for (const l of c.labels ?? []) bump(label, l.id);
      bump(priority, c.priority);
      for (const v of c.custom_field_values ?? []) bump(custom, `${v.field_definition}:${v.value}`);
    }
    return { assignee, label, priority, custom };
  }, [board.cards]);
  const parentOptions = useMemo(() => parentFilterOptions(board.cards), [board.cards]);
  const parentLaneOptions = useMemo(() => parentLaneFilterOptions(board.cards), [board.cards]);
  const isBoardAdmin = board.current_user_role === "admin" || board.current_user_role === "site_admin";
  const laneFields = useMemo(
    () => laneFilterFields(board.swimlane_custom_field_definitions ?? [], isBoardAdmin),
    [board.swimlane_custom_field_definitions, isBoardAdmin],
  );

  const customDefs = useMemo(
    () => [...board.custom_field_definitions].sort((a, b) => a.position - b.position),
    [board.custom_field_definitions],
  );

  // #2692 — Recent: what an entry reads as ("Assignee: Laura Bennett"), or null when its value is gone from
  // the board (a removed member, a deleted label, a renamed or removed choice), so it is never a dead end.
  const entryText = (e: RecentEntry): { field: string; value: string } | null => {
    switch (e.kind) {
      case "assignee": {
        if (e.value === "-1") return { field: "Assignee", value: "Unassigned" };
        const u = assigneeUsers.find((x) => String(x.id) === e.value);
        return u ? { field: "Assignee", value: userDisplayName(u) } : null;
      }
      case "label": { const l = board.labels.find((x) => String(x.id) === e.value); return l ? { field: "Label", value: l.name } : null; }
      case "priority": { const o = PRIORITY_OPTIONS.find((x) => String(x.value) === e.value); return o ? { field: "Priority", value: o.label } : null; }
      case "cf": {
        const def = customDefs.find((d) => d.id === e.defId);
        if (!def) return null;
        if (def.field_type === "checkbox") return e.value === "true" || e.value === "false" ? { field: def.name, value: e.value === "true" ? "Yes" : "No" } : null;
        return def.choices.includes(e.value) ? { field: def.name, value: e.value } : null;
      }
    }
  };
  /** Every filter the user changes in the panel is remembered (values only) before it is applied. */
  const onChange = (next: FilterState) => {
    const added = addedValues(filters, next);
    if (added.length > 0) recordRecent(board.id, currentUserId, added, (e) => entryText(e) !== null);
    onChangeProp(next);
  };
  /** Fix what the sections show for this open: who is active, Recent, and which group starts open. */
  const openSections = () => {
    const stored = loadRecent(board.id, currentUserId);
    setRecent(stored);
    setOpenActive(new Set(rows.filter((r) => r.value !== null).map((r) => r.id)));
    const first = stored.find((e) => entryText(e) !== null);
    setDefaultGroup(first && first.kind === "cf" ? "custom" : "card");
    setGroupState(loadGroupState(board.id));
    setShowAll(new Set());
    setActiveFolded(false);
  };

  // An id that no longer resolves (a removed user or label, e.g. from a shared URL) still
  // filters cards, so the row must still read as active: fall back to a count.
  const namesOrCount = (names: string[]) => {
    const known = names.filter(Boolean);
    return known.length === names.length ? known.join(", ") : `${names.length} selected`;
  };

  const rows: Row[] = [];
  rows.push({ id: "search", label: "Search", value: filters.search !== "" ? filters.search : null });
  rows.push({
    id: "assignee",
    label: "Assignee",
    value: filters.assigneeIds.length
      ? namesOrCount(filters.assigneeIds.map((i) => (i === -1 ? "Unassigned" : assigneeUsers.find((u) => u.id === i) ? userDisplayName(assigneeUsers.find((u) => u.id === i)!) : "")))
      : null,
    parts: filters.assigneeIds.map((i) => (i === -1 ? "Unassigned" : assigneeUsers.find((u) => u.id === i) ? userDisplayName(assigneeUsers.find((u) => u.id === i)!) : "")).filter(Boolean),
  });
  rows.push({
    id: "label",
    label: "Label",
    value: filters.labelIds.length ? namesOrCount(filters.labelIds.map((i) => board.labels.find((l) => l.id === i)?.name ?? "")) : null,
    parts: filters.labelIds.map((i) => board.labels.find((l) => l.id === i)?.name ?? "").filter(Boolean),
  });
  rows.push({
    id: "priority",
    label: "Priority",
    value: filters.priorities.length ? PRIORITY_OPTIONS.filter((o) => filters.priorities.includes(o.value)).map((o) => o.label).join(", ") : null,
    parts: PRIORITY_OPTIONS.filter((o) => filters.priorities.includes(o.value)).map((o) => o.label),
  });
  rows.push({ id: "dueDate", label: "Due date", value: DUE_DATE_OPTIONS.find((o) => o.value === filters.dueDate)?.label ?? dueRangeLabel(filters.dueRange) });
  // #2550 — the Planned row, right after Due date, when the board has planned cards (or while it is active).
  if (plannedFilterAvailable(board.cards, filters.plannedFilter)) {
    const value = plannedFilterLabel(filters.plannedFilter);
    rows.push({ id: "planned", label: "Planned", value, ariaLabel: `Planned filter: ${value ?? "Any"}` });
  }
  rows.push({ id: "blocked", label: "Blocked", value: filters.blockedOnly ? "Blocked only" : null });
  // #2656 — the Entry requirements row, offered only when some column has a mode set (or while it is active).
  if (boardHasEntryRequirements(board.columns) || filters.entryFilter !== undefined) {
    const value = entryFilterLabel(filters.entryFilter);
    rows.push({ id: "entry", label: "Entry requirements", value, ariaLabel: `Entry requirements filter: ${value ?? "Any"}` });
  }
  // #2209 — the Parent row, on a child-tier board with linked cards (or while the filter is active).
  if (parentFilterAvailable(board, filters.parentFilter)) {
    rows.push({ id: "parent", label: "Parent", value: parentFilterLabel(filters.parentFilter, board.cards) });
  }
  // #2370 — the Parent lane row: the same availability as Parent (or while it is active itself).
  if (parentFilterAvailable(board, filters.parentLaneFilter)) {
    const laneValue = parentLaneFilterLabel(filters.parentLaneFilter, board.cards);
    rows.push({ id: "parentLane", label: "Parent lane", value: laneValue, ariaLabel: `Parent lane filter: ${laneValue ?? "Any"}` });
  }
  if (phoneOrder) {
    // A stable sort: the five ranked rows first (after Search), the rest in their desktop order.
    const rank = (id: RowId) => { const i = PHONE_ROW_ORDER.indexOf(id); return i < 0 ? PHONE_ROW_ORDER.length : i; };
    const head = rows.splice(1).sort((a, b) => rank(a.id) - rank(b.id));
    rows.push(...head);
  }
  // #2367 — sub-column and Track state rows exist only when the board has a split stage / tracks.
  if (hasSubColumns) {
    const picked = filters.subColumnIds ?? [];
    rows.push({ id: "subColumn", label: "Sub-column", value: picked.length ? subColumnOptions.filter((o) => picked.includes(o.id)).map((o) => o.label).join(", ") || `${picked.length} selected` : null });
  }
  if (hasTracks) {
    const picked = filters.trackStates ?? [];
    rows.push({ id: "trackState", label: "Track state", value: picked.length ? TRACK_STATE_OPTIONS.filter((o) => picked.includes(o.value)).map((o) => o.label).join(", ") : null });
  }
  // #2336 — the same gate as the filter bar's Lanes trigger.
  if (laneFilterAvailable(laneFields.filter((f) => !isLaneBuiltinField(f.id)).length, board.swimlanes.length, filters.laneFilter)) {
    const n = summarizeLaneFilter(filters.laneFilter, laneFields, (_f, raw) => raw).completeCount;
    rows.push({ id: "lanes", label: "Lane filters", value: isLaneFilterActive(filters.laneFilter) ? `${n} ${n === 1 ? "rule" : "rules"}` : null });
  }
  for (const def of customDefs) {
    const v = filters.customFields[def.id];
    const active = v && isCustomFieldFilterActive(v);
    rows.push({
      id: `cf:${def.id}`,
      label: def.name,
      value: active
        ? v.kind === "choice" && isDimensionFilterActive(v) ? dimensionFilterSummary(v) // #2653
        : v.kind === "choice" || v.kind === "multi_choice" ? (def.field_type === "checkbox" ? v.values.map((x) => (x === "true" ? "Yes" : "No")) : v.values).join(", ") : v.kind === "text" ? v.query : v.kind === "number" ? numberFilterDisplay(v, (raw) => formatCustomFieldValue(def, raw, userDateFormat)) : formatCustomFieldValue(def, v.equals, userDateFormat)
        : null,
      parts: active && (v.kind === "choice" || v.kind === "multi_choice") && !(v.kind === "choice" && isDimensionFilterActive(v)) ? v.values.map((x) => (def.field_type === "checkbox" ? (x === "true" ? "Yes" : "No") : x)) : undefined,
    });
  }

  // A search-only filter or an id that resolves to nobody (a removed assignee) still counts toward activeCount,
  // so Clear all and Save filter follow it, matching the bar's Clear all and the Saved dropdown's Save.
  const hasChips = activeCount > 0 || filters.search.trim() !== "" || rows.some((r) => r.value !== null);
  /** One Active row's filter off: every key it owns is reset or dropped, as Clear all does for all of them. */
  const removeWithUndo = (next: FilterState, message: string) => {
    if (!onChangeUndoable) return onChange(next);
    setAddedNote(`${message}.`);
    onChangeUndoable(next, message, { announce: false });
  };
  const clearRow = (rowId: RowId) => {
    const row = rows.find((r) => r.id === rowId);
    const message = `${row?.label ?? "Filter"}${row?.value ? `: ${row.value}` : ""} removed`;
    if (rowId.startsWith("cf:")) {
      const { [Number(rowId.slice(3))]: _dropped, ...rest } = filters.customFields;
      removeWithUndo({ ...filters, customFields: rest }, message);
      return;
    }
    const next: Record<string, unknown> = { ...filters };
    for (const k of CLEAR_KEYS[rowId] ?? []) {
      if (k in EMPTY_FILTER) next[k] = (EMPTY_FILTER as unknown as Record<string, unknown>)[k];
      else delete next[k];
    }
    removeWithUndo(next as unknown as FilterState, message);
  };
  // The chip row and the name input unmount from under focus (Clear all, last chip, Escape, a saved
  // name); without a landing spot focus drops to <body> and Tab skips the panel's trap.
  useEffect(() => {
    if (!open || !anchor) return;
    const el = document.activeElement;
    if (el && el !== document.body && panelRef.current?.contains(el)) return;
    (saveBtnRef.current ?? findRef.current)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the row or the form toggles
  }, [hasChips, saveMode]);
  const submitSave = async () => {
    if (!onSaveFilter) return;
    const trimmed = saveName.trim();
    if (!trimmed) {
      setSaveError("Filter name is required.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    const result = await onSaveFilter(trimmed);
    setSaving(false);
    if (result.error) {
      setSaveError(result.error);
    } else {
      setSaveName("");
      setSaveMode(false);
    }
  };

  const fieldTypeLabel = (t: string): string => (CUSTOM_FIELD_TYPE_LABEL as Record<string, string>)[t] ?? t;
  const needle = query.trim().toLowerCase();
  const tiers = useMemo(
    () => resolveLaneTiers(board.swimlane_custom_field_definitions ?? [], board.lane_details_cap ?? DEFAULT_LANE_DETAILS_CAP),
    [board.swimlane_custom_field_definitions, board.lane_details_cap],
  );
  // #2693 — the same option lists the Assignee, Label and Priority editors render, so a value is searchable
  // exactly where it can be picked. Unassigned is a choice of the editor, not a person, so it is left out.
  const builtins = useMemo<BuiltinFacetOptions[]>(() => [
    { facet: "assignee", name: "Assignee", options: assigneeUsers.map((u) => ({ id: String(u.id), label: userDisplayName(u), count: counts.assignee.get(String(u.id)) ?? 0 })) },
    { facet: "label", name: "Label", options: board.labels.map((l) => ({ id: String(l.id), label: l.name, count: counts.label.get(String(l.id)) ?? 0 })) },
    { facet: "priority", name: "Priority", options: PRIORITY_OPTIONS.map((o) => ({ id: o.value, label: o.label, count: counts.priority.get(o.value) ?? 0 })) },
  ], [assigneeUsers, board.labels, counts]);
  // Lane fields come from laneFilterFields (admin-only ones already dropped for a non-admin), never the raw definitions.
  const result = useMemo(
    () => searchFields(query, scope, {
      cardFields: customDefs,
      laneFields: laneFields as { id: number | "name" | "contact_email" | "health_status"; name: string; field_type: string; is_admin_only: boolean; position: number; choices?: string[] }[],
      builtins,
      cards: board.cards,
      lanes: board.swimlanes,
      isAdmin: isBoardAdmin,
      tiers,
      format: (sc, f, raw) => {
        const def = sc === "card" ? customDefs.find((d) => d.id === f.id) : (board.swimlane_custom_field_definitions ?? []).find((d) => d.id === f.id);
        return def ? formatCustomFieldValue(def, raw, userDateFormat) : raw;
      },
    }),
    [query, scope, builtins, customDefs, laneFields, board.cards, board.swimlanes, board.swimlane_custom_field_definitions, isBoardAdmin, tiers, userDateFormat],
  );
  // The built-in and card-field rows narrow by name exactly as before; lane fields come from the search.
  const showNames = !result.shorthand || result.shorthand.value === "";
  const nameNeedle = result.shorthand ? result.shorthand.field : needle;
  const rowScope = (r: Row): "card" | "lane" => (r.id === "lanes" ? "lane" : "card");
  const visibleRows = needle
    ? showNames ? rows.filter((r) => (scope === "all" || scope === rowScope(r)) && matchRange(r.label, nameNeedle) !== null) : []
    : rows;
  const laneNameHits = needle && showNames ? result.names.filter((h) => h.scope === "lane" && !isLaneBuiltinField(h.fieldId)) : [];
  const valueHits = result.values;
  const laneTextChoices = useMemo(() => laneTextValueChoices(board.swimlanes, laneFields), [board.swimlanes, laneFields]);
  const laneValueFmt = useMemo(
    () => makeLaneValueFormatter(board.swimlane_custom_field_definitions, userDateFormat),
    [board.swimlane_custom_field_definitions, userDateFormat],
  );
  const laneHitValue = (h: NameHit): string | null => {
    const def = laneFields.find((f) => f.id === h.fieldId);
    if (!def) return null;
    const show = (raw: string) => (h.fieldType === "checkbox" ? (raw === "true" ? "Yes" : raw === "false" ? "No" : raw) : h.fieldType === "multi_select" ? raw : laneValueLabel(def, raw, laneValueFmt));
    // An incomplete rule (an auto-added one with no value yet) filters nothing, so the row reads "Any".
    const vals = (filters.laneFilter?.items ?? []).flatMap((it) => (it.kind === "rule" ? [it] : it.rules))
      .filter((r) => r.field === h.fieldId && isRuleComplete(r, h.fieldType as RuleFieldType))
      .map((r) => ruleValueText(r, h.fieldType as RuleFieldType, show))
      .filter((v) => v !== "");
    return vals.length ? vals.join(", ") : null;
  };
  const titleCount = useMemo(() => {
    // Counts what the search matches server-side: card title or description (not assignee or labels).
    const q = (result.titleQuery ?? "").toLowerCase();
    return q ? board.cards.filter((c) => c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)).length : 0;
  }, [result.titleQuery, board.cards]);
  const addTitle = () => onChange({ ...filters, search: query.trim() });
  /**
   * #2693 — Enter applies the value, clears the query and keeps the panel open (Shift+Enter closes it).
   * A deliberate change from #2660's "Enter to add, panel closes": adding several values in a row is the
   * common case, and the added note below says what happened so an unseen add is not repeated.
   */
  const addValue = (h: ValueHit, closeAfter = false) => {
    const next = applyValueHit(filters, h);
    onChange(next);
    const name = `${h.fieldName}: ${h.label}`;
    const shown = h.scope === "card" ? filterCards(board.cards, next, null, undefined, board.custom_field_definitions).length : null;
    setAddedNote(shown === null ? `${name} added.` : `${name} added. ${shown} of ${board.cards.length} cards.`);
    setQuery("");
    if (closeAfter) { close(); triggerRef.current?.focus(); } else findRef.current?.focus();
  };
  const resultButtons = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>("[data-fp-result]") ?? []);
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      const first = resultButtons()[0];
      if (first) { e.preventDefault(); first.focus(); }
    } else if (e.key === "Enter" && needle && !isImeComposing(e)) {
      // Enter adds the first value (so `tier:gold` jumps and applies). With only name hits it does what
      // selecting the first matching field row does; with neither, the card-text fallback. This order is
      // the DOM order of `resultKeys`, so the row aria-activedescendant names is the one Enter acts on (#2743).
      e.preventDefault();
      if (valueHits[0]) addValue(valueHits[0], e.shiftKey);
      else if (visibleRows[0]) {
        if (visibleRows[0].id === "lanes") { close(); onOpenLaneFilters(); }
        else if (visibleRows[0].id === "blocked") onChange({ ...filters, blockedOnly: !filters.blockedOnly });
        else setExpanded(visibleRows[0].id);
      } else if (laneNameHits[0]) { close(); onOpenLaneFilters(laneNameHits[0].fieldId); }
      else if (result.titleQuery) addTitle();
    }
  };
  const rowButton = (rowId: RowId) => panelRef.current?.querySelector<HTMLElement>(`[data-fp-row="${rowId}"]`) ?? null;
  /** Closes the open editor and returns focus to its row. */
  const closeEditor = () => {
    if (expanded === null) return;
    const rowId = expanded;
    setExpanded(null);
    rowButton(rowId)?.focus();
  };
  // #2696 — the bar asks the panel to open. A chip lands on that field's editor, "+N more" on the first Active
  // row the bar does not show, with Active unfolded. The lands-on step waits for the panel to render.
  useEffect(() => {
    if (!request || request.seq === handledRequest.current) return;
    handledRequest.current = request.seq;
    returnFocusRef.current = request.returnTo;
    if (request.rowId === "lanes" && request.target === "editor") {
      // The Lanes row hands off to its popover, as selecting that row does.
      onOpenLaneFilters();
      return;
    }
    setActiveFolded(false);
    if (!open) openPanel();
    setPendingFocus(request);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [request]);
  useEffect(() => {
    if (!pendingFocus || !open || !anchor) return;
    const rowId = pendingFocus.rowId as RowId;
    setPendingFocus(null);
    if (pendingFocus.target === "editor" && rowId !== "blocked") setExpanded(rowId);
    rowButton(rowId)?.focus();
  }, [pendingFocus, open, anchor]);
  /** Left from a checkbox in an editor closes it (checkboxes have no horizontal arrow of their own; text and radios keep theirs). */
  const onEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" && e.target instanceof HTMLInputElement && e.target.type === "checkbox") {
      e.preventDefault();
      closeEditor();
    }
  };
  /** Delete or Backspace on an Active row, or its ×: focus moves to the next row, else the previous, else search. */
  const removeActiveRow = (rowId: RowId) => {
    // The neighbors are the other Active rows: a header or Recent row below is not "the next row".
    const list = resultButtons().filter((el) => el.hasAttribute("data-fp-active-row"));
    const at = list.findIndex((el) => el.dataset.fpRow === rowId);
    const target = at >= 0 ? (list[at + 1] ?? list[at - 1]) : undefined;
    (target ?? findRef.current)?.focus();
    clearRow(rowId);
  };
  const onResultKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const activeRowId = e.currentTarget.dataset.fpActiveRow;
    if ((e.key === "Delete" || e.key === "Backspace") && activeRowId && e.target === e.currentTarget) {
      e.preventDefault();
      removeActiveRow(activeRowId as RowId);
      return;
    }
    // #2694 — Right opens a field row's editor in place, Left closes it; the Lanes row hands off like Enter.
    const fieldRow = e.currentTarget.dataset.fpRow as RowId | undefined;
    if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && fieldRow && fieldRow !== "blocked" && e.target === e.currentTarget) {
      e.preventDefault();
      if (e.key === "ArrowRight" && expanded !== fieldRow) e.currentTarget.click();
      else if (e.key === "ArrowLeft" && expanded === fieldRow) setExpanded(null);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    // Arrows from an editor's checkbox or input stay native; only a result row moves between rows.
    if (!e.currentTarget.hasAttribute("data-fp-result") || e.target !== e.currentTarget) return;
    e.preventDefault();
    const list = resultButtons();
    const at = list.indexOf(e.currentTarget);
    const next = e.key === "ArrowDown" ? list[at + 1] : list[at - 1];
    if (next) next.focus();
    else if (e.key === "ArrowUp") findRef.current?.focus();
  };
  const hl = (text: string, q: string) => {
    const r = matchRange(text, q);
    if (!r) return text;
    // The marked copy is aria-hidden and the plain text is read instead: a <mark> splits the accessible name ("Lab el").
    return (
      <>
        <span aria-hidden="true">{text.slice(0, r[0])}<mark className="bg-primary-emphasis/10 text-info-on-tint font-semibold underline decoration-1 underline-offset-2 rounded-sm">{text.slice(r[0], r[1])}</mark>{text.slice(r[1])}</span>
        <span className="sr-only">{text}</span>
      </>
    );
  };
  const valueNeedle = result.shorthand ? result.shorthand.value : needle;
  // The roving tab stop's keys, in DOM order; the stop is the last row focused, else the first row.
  const showValues = !!needle && (valueHits.length > 0 || !!result.titleQuery);
  const totalFields = rows.length + laneFields.filter((f) => !isLaneBuiltinField(f.id)).length;
  const grouped = totalFields >= GROUPED_AT;
  // #2692 sections (no query): who was active at open, then Recent, then the grouped rest.
  const activeRows = needle ? [] : rows.filter((r) => r.value !== null && openActive.has(r.id));
  const activeIds = new Set<string>(activeRows.map((r) => r.id));
  const restRows = rows.filter((r) => !activeIds.has(r.id));
  const recentRows = needle || !grouped
    ? []
    : recent.flatMap((e) => { const t = entryText(e); return t && !isRecentActive(filters, e) ? [{ e, t }] : []; }).slice(0, RECENT_SHOWN);
  const groupOpen = (g: GroupId) => groupState[g] ?? g === defaultGroup;
  const groupRows = (g: GroupId) => restRows.filter((r) => rowGroup(r.id) === g);
  // A group shows 5 rows; an expanded row stays visible even when it would sit behind "Show N more".
  const shownInGroup = (g: GroupId): Row[] => {
    const all = groupRows(g);
    return showAll.has(g) || all.findIndex((r) => r.id === expanded) >= GROUP_VISIBLE ? all : all.slice(0, GROUP_VISIBLE);
  };
  const toggleGroup = (g: GroupId) => {
    const next = { ...groupState, [g]: !groupOpen(g) };
    setGroupState(next);
    saveGroupState(board.id, next);
  };
  const foldedActive = activeFolded && activeRows.length >= ACTIVE_COLLAPSE_AT;
  const activeShown = foldedActive ? [] : activeRows;
  const resultKeys = needle
    ? [
      ...(showValues ? valueHits.map((h) => `val:${valueHitKey(h)}`) : []),
      ...visibleRows.map((r) => `row:${r.id}`),
      ...laneNameHits.map((h) => `lane:${h.fieldId}`),
      ...(showValues && result.titleQuery ? ["title"] : []),
    ]
    : [
      ...activeShown.map((r) => `row:${r.id}`),
      ...recentRows.map(({ e }) => `rec:${entryKey(e)}`),
      ...(grouped
        ? GROUP_ORDER.flatMap((g) => (groupRows(g).length === 0 ? [] : [
          `grp:${g}`,
          ...(groupOpen(g) ? [...shownInGroup(g).map((r) => `row:${r.id}`), ...(shownInGroup(g).length < groupRows(g).length ? [`more:${g}`] : [])] : []),
        ]))
        : restRows.map((r) => `row:${r.id}`)),
    ];
  const tabKey = rovingKey !== null && resultKeys.includes(rovingKey) ? rovingKey : resultKeys[0];
  // #2743 — one id per result, from its key and not its position, so the search input's aria-activedescendant
  // changes whenever the result Enter would act on changes. Encoded: a value may hold spaces, an id may not.
  const resultId = (key: string) => `${id}-result-${encodeURIComponent(key)}`;
  const activeResultId = needle && resultKeys.length > 0 ? resultId(resultKeys[0]) : undefined;
  const roving = (key: string) => ({
    id: resultId(key),
    "data-fp-result": "",
    tabIndex: key === tabKey ? 0 : -1,
    onFocus: () => setRovingKey(key),
    onKeyDown: onResultKeyDown,
  });

  const toggleIn = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  // The count is described, not part of the name, so "Jane" stays the option's name and a screen reader adds "3 cards".
  const checkbox = (key: string, label: string, checked: boolean, onToggle: () => void, dot?: string, count?: number) => (
    <Fragment key={key}>
    <label className={`flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis`}>
      <input type="checkbox" checked={checked} onChange={onToggle} className="accent-primary" aria-describedby={count === undefined ? undefined : `${id}-n-${key}`} />
      {dot && <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: dot }} />}
      <span className="min-w-0 flex-1 break-words">{label}</span>
      {count !== undefined && <span aria-hidden="true" className="shrink-0 text-xs tabular-nums text-fg-secondary">{count}</span>}
    </label>
    {count !== undefined && <span id={`${id}-n-${key}`} className="sr-only">{count === 1 ? "1 card" : `${count} cards`}</span>}
    </Fragment>
  );
  /** A checklist editor over these options (counts, and an inner search past 8 of them). */
  const checklist = (label: string, options: ChecklistOption[]) => (
    <ChecklistOptions label={label} options={options} renderOption={(o) => checkbox(o.key, o.label, o.checked, o.onToggle, o.dot, o.count)} />
  );

  const setCustom = (defId: number, v: CustomFieldFilterValue) =>
    onChange({ ...filters, customFields: { ...filters.customFields, [defId]: v } });

  const customEditor = (def: CustomFieldDefinition) => {
    const v = filters.customFields[def.id] ?? emptyCustomFieldFilterValue(def);
    const inputClass = "w-full bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
    if (v.kind === "text") {
      return <input type="text" aria-label={def.name} value={v.query} placeholder={`${def.name} contains…`} onChange={(e) => setCustom(def.id, { kind: "text", query: e.target.value })} className={inputClass} />;
    }
    if (v.kind === "number") {
      return <NumberFilterEditor definition={def} value={v} onChange={(next) => setCustom(def.id, next)} inputClass={inputClass} />;
    }
    if (v.kind === "date") {
      return <input type="date" aria-label={def.name} value={v.equals} onChange={(e) => setCustom(def.id, { kind: "date", equals: e.target.value })} className={inputClass} />;
    }
    if (v.kind !== "choice" && v.kind !== "multi_choice") return null;
    const kind = v.kind;
    const values = v.values;
    const choices = def.field_type === "checkbox" ? [{ value: "true", label: "Yes", color: undefined as string | undefined }, { value: "false", label: "No", color: undefined as string | undefined }] : def.choices.map((c) => {
      // Same dot as the filter bar's dropdown filter; multi-select entries carry none there.
      if (def.field_type === "multi_select") return { value: c, label: c, color: undefined };
      const key = explicitChoiceColor(def, c);
      return { value: c, label: c, color: key ? choiceColorBase(key) : choiceColor(c) };
    });
    // #2653 — a dimension field: Resolution, Unassigned, Stale, exact states collapsed.
    if (v.kind === "choice" && isDimensionField(def)) {
      return <DimensionFilterEditor definition={def} value={v} onChange={(next) => setCustom(def.id, next)} choices={choices} stalenessDays={board.staleness_threshold_days ?? 14} />;
    }
    // Counts for the exact-value types; a multi-select stores its values in one string, so it shows none.
    const counted = def.field_type !== "multi_select";
    return checklist(def.name, choices.map((c) => ({
      key: c.value, label: c.label, checked: values.includes(c.value), dot: c.color,
      onToggle: () => setCustom(def.id, { kind, values: toggleIn(values, c.value) }),
      count: counted ? counts.custom.get(`${def.id}:${c.value}`) ?? 0 : undefined,
    })));
  };

  const editor = (row: Row) => {
    switch (row.id) {
      case "search":
        // Same binding as the filter bar's search box: filters.search, which FilterBar/URL sync already persist.
        return (
          <input
            type="text"
            aria-label="Search cards"
            value={filters.search}
            placeholder="Search cards"
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            className="w-full bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
        );
      case "assignee":
        return checklist("Assignee", [
          { key: "-1", label: "Unassigned", checked: filters.assigneeIds.includes(-1), onToggle: () => onChange({ ...filters, assigneeIds: toggleIn(filters.assigneeIds, -1) }), count: counts.assignee.get("-1") ?? 0 },
          ...assigneeUsers.map((u) => ({ key: String(u.id), label: userDisplayName(u), checked: filters.assigneeIds.includes(u.id), onToggle: () => onChange({ ...filters, assigneeIds: toggleIn(filters.assigneeIds, u.id) }), count: counts.assignee.get(String(u.id)) ?? 0 })),
        ]);
      case "label":
        if (board.labels.length === 0) return <div role="group" aria-label="Label"><p className="px-2 py-1 text-sm text-fg-secondary">No labels on this board.</p></div>;
        return checklist("Label", board.labels.map((l) => ({ key: String(l.id), label: l.name, checked: filters.labelIds.includes(l.id), onToggle: () => onChange({ ...filters, labelIds: toggleIn(filters.labelIds, l.id) }), dot: l.color, count: counts.label.get(String(l.id)) ?? 0 })));
      case "priority":
        return checklist("Priority", PRIORITY_OPTIONS.map((o) => ({ key: o.value, label: o.label, checked: filters.priorities.includes(o.value), onToggle: () => onChange({ ...filters, priorities: toggleIn(filters.priorities, o.value) }), dot: o.color, count: counts.priority.get(o.value) ?? 0 })));
      case "dueDate":
        return <DueDateEditor filters={filters} onChange={onChange} name={`${id}-due`} />;
      case "entry": {
        // Counts follow the blockedCount pattern: live cards on the whole board.
        const ctx = { customFieldDefinitions: board.custom_field_definitions, customFieldSets: board.custom_field_sets };
        let unmetCount = 0;
        let overriddenCount = 0;
        for (const c of board.cards) {
          if (c.archived_at || cardEntryUnmetCount(c, board.columns, board.swimlanes, ctx) === 0) continue;
          unmetCount += 1;
          if (c.entry_override_at) overriddenCount += 1;
        }
        const setEntry = (v: EntryFilter | undefined) => {
          const { entryFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, entryFilter: v });
        };
        return (
          <div role="radiogroup" aria-label="Entry requirements">
            {([[undefined, "Any"], ["unmet", `Unmet entry requirements (${unmetCount})`], ["overridden", `Overridden (${overriddenCount})`]] as const).map(([v, label]) => (
              <label key={v ?? "any"} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-entry`} checked={filters.entryFilter === v} onChange={() => setEntry(v)} className="accent-primary" />
                {label}
              </label>
            ))}
          </div>
        );
      }
      case "planned": {
        const setPlanned = (v: PlannedFilter | undefined) => {
          const { plannedFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, plannedFilter: v });
        };
        return (
          <div role="radiogroup" aria-label="Planned">
            {([[undefined, "Any"], ["hide", "Hide planned"], ["only", "Only planned"]] as const).map(([v, label]) => (
              <label key={v ?? "any"} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-planned`} checked={filters.plannedFilter === v} onChange={() => setPlanned(v)} className="accent-primary" />
                {label}
              </label>
            ))}
          </div>
        );
      }
      case "subColumn":
        return (
          <div role="group" aria-label="Sub-column">
            {subColumnOptions.map((o) => checkbox(`sub-${o.id}`, o.label, (filters.subColumnIds ?? []).includes(o.id), () => {
              const next = toggleIn(filters.subColumnIds ?? [], o.id);
              onChange({ ...filters, subColumnIds: next.length > 0 ? next : undefined });
            }))}
          </div>
        );
      case "trackState":
        return (
          <div role="group" aria-label="Track state" aria-describedby={`${id}-track-hint`}>
            <p id={`${id}-track-hint`} className="px-2 py-1 text-xs text-fg-tertiary">Cards with at least one track in a chosen state</p>
            {TRACK_STATE_OPTIONS.map((o) => checkbox(`track-${o.value}`, o.label, (filters.trackStates ?? []).includes(o.value), () => {
              const next = toggleIn(filters.trackStates ?? [], o.value);
              onChange({ ...filters, trackStates: next.length > 0 ? next : undefined });
            }))}
          </div>
        );
      case "parent": {
        // The standard single-select (as Due date): Any, Any parent, No parent, then each parent the viewer
        // can open, read from the cards' own `parent`; a parent on a board they cannot open is never offered.
        const setParent = (v: ParentFilter | undefined) => {
          const { parentFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, parentFilter: v });
        };
        const options: { key: string; value: ParentFilter | undefined; label: string }[] = [
          { key: "any-value", value: undefined, label: "Any" },
          { key: "any", value: "any", label: "Any parent" },
          { key: "none", value: "none", label: "No parent" },
          ...parentOptions.map((o) => ({ key: `p-${o.id}`, value: o.id as ParentFilter, label: o.label })),
        ];
        return (
          <div role="radiogroup" aria-label="Parent" className="max-h-64 overflow-y-auto">
            {options.map((o) => (
              <label key={o.key} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-parent`} checked={filters.parentFilter === o.value} onChange={() => setParent(o.value)} className="accent-primary" />
                <span className="min-w-0 break-words">{o.label}</span>
              </label>
            ))}
          </div>
        );
      }
      case "parentLane": {
        // Any, then each lane of a parent the viewer can open: never a lane on a board they cannot open.
        const setLane = (v: number | undefined) => {
          const { parentLaneFilter: _dropped, ...rest } = filters;
          onChange(v === undefined ? rest : { ...rest, parentLaneFilter: v });
        };
        const options: { key: string; value: number | undefined; label: string }[] = [
          { key: "any-value", value: undefined, label: "Any" },
          ...parentLaneOptions.map((o) => ({ key: `l-${o.id}`, value: o.id, label: o.label })),
        ];
        return (
          <div role="radiogroup" aria-label="Parent lane" className="max-h-64 overflow-y-auto">
            {options.map((o) => (
              <label key={o.key} className="flex items-center gap-2 px-2 py-1 max-sm:min-h-11 rounded text-sm text-fg cursor-pointer hover:bg-surface-hover focus-within:ring-2 focus-within:ring-primary-emphasis">
                <input type="radio" name={`${id}-parent-lane`} checked={filters.parentLaneFilter === o.value} onChange={() => setLane(o.value)} className="accent-primary" />
                <span className="min-w-0 break-words">{o.label}</span>
              </label>
            ))}
          </div>
        );
      }
      default: {
        const def = customDefs.find((d) => `cf:${d.id}` === row.id);
        return def ? customEditor(def) : null;
      }
    }
  };

  /**
   * One field row. "active" is an Active-section row: the value reads as a removable chip (capped at 210px,
   * the full value in a tooltip) and Delete or the × removes the filter. "search" is a result of a typed
   * query (scope tag, highlighted name); "plain" is a group row. The editor opens below the row in place;
   * the row button is the list item (#2694 puts its inline editors in that slot).
   */
  const renderRow = (row: Row, variant: "active" | "search" | "plain") => {
    const active = row.value !== null;
    const isOpen = expanded === row.id;
    const search = variant === "search";
    const isSwitch = row.id === "blocked";
    const onRow = () => {
      if (row.id === "lanes") {
        close();
        onOpenLaneFilters();
        return;
      }
      // #2694 — Blocked is a switch in its row: it applies at once and never expands.
      if (isSwitch) {
        onChange({ ...filters, blockedOnly: !filters.blockedOnly });
        return;
      }
      setExpanded(isOpen ? null : row.id);
    };
    const button = (
      <button
        type="button"
        onClick={onRow}
        {...roving(`row:${row.id}`)}
        data-fp-row={row.id}
        data-fp-active-row={variant === "active" ? row.id : undefined}
        aria-label={row.ariaLabel}
        role={isSwitch ? "switch" : undefined}
        aria-checked={isSwitch ? !!filters.blockedOnly : undefined}
        aria-describedby={isSwitch ? `${id}-blocked-count` : undefined}
        aria-expanded={row.id === "lanes" || isSwitch ? undefined : isOpen}
        aria-haspopup={row.id === "lanes" ? "dialog" : undefined}
        className={`${variant === "active" || row.id === "lanes" ? "flex-1 min-w-0" : "w-full"} flex items-center justify-between gap-3 px-2 py-2 max-sm:min-h-11 rounded text-sm text-left transition ${MENU_ITEM_FOCUS_RING} ${active ? "bg-primary-emphasis/10 text-info-on-tint font-semibold" : "text-fg hover:bg-surface-hover"}`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <ActiveMark active={active} testId="filter-row-mark" />
          {search && <ScopeTag scope={rowScope(row)} />}
          <span className={search ? "truncate" : "shrink-0"}>{search ? hl(row.label, nameNeedle) : row.label}</span>
          {search && row.id.startsWith("cf:") && <span className="shrink-0 text-xs font-normal text-fg-secondary">{customDefs.find((d) => `cf:${d.id}` === row.id)?.field_type ? fieldTypeLabel(customDefs.find((d) => `cf:${d.id}` === row.id)!.field_type) : null}</span>}
        </span>
        <span className={`truncate text-right ${active ? "" : "text-fg-secondary font-normal"} ${variant === "active" ? "max-w-[210px]" : ""}`}>{variant === "active" ? chipText(row) : (row.value ?? "Any")}</span>
      </button>
    );
    // #2748 — beside the Lanes row, Edit rules opens the Lane filters popover over the panel; the row itself still
    // hands off to the filter bar's popover (#2205). Escape or Done there returns focus here.
    const editRules = row.id === "lanes" ? (
      <button
        ref={editRulesRef}
        type="button"
        data-fp-edit-rules
        aria-haspopup="dialog"
        aria-expanded={laneEditor !== null}
        aria-controls={laneEditor ? `${id}-lane-rules` : undefined}
        onClick={(e) => setLaneEditor(laneEditor ? null : e.currentTarget.getBoundingClientRect())}
        className={`shrink-0 whitespace-nowrap inline-flex items-center px-2 py-1 max-sm:min-h-11 max-sm:px-3 rounded border border-line-strong text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`}
      >
        Edit rules
      </button>
    ) : null;
    return (
      <li key={row.id}>
        {editRules && variant !== "active" ? (
          <div className="flex items-center gap-1">{button}{editRules}</div>
        ) : variant === "active" ? (
          <div className="flex items-center gap-1">
            <Tooltip content={row.value ?? ""} position="top">{button}</Tooltip>
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Remove ${row.label} filter`}
              onClick={() => removeActiveRow(row.id)}
              className={`shrink-0 w-7 h-7 inline-flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover max-sm:min-w-11 ${MENU_ITEM_FOCUS_RING}`}
            >
              <span aria-hidden="true">&times;</span>
            </button>
            {editRules}
          </div>
        ) : button}
        {isSwitch && <span id={`${id}-blocked-count`} className="sr-only">{blockedCount === 1 ? "1 blocked card" : `${blockedCount} blocked cards`}</span>}
        {isOpen && (
          <div data-fp-editor={row.id} onKeyDown={onEditorKeyDown} className="pl-2 pr-1 pb-1 max-h-48 overflow-y-auto">{editor(row)}</div>
        )}
      </li>
    );
  };

  // #2697 — Done, the scrim and a swipe down close the sheet like Escape does: focus goes back to the Filters
  // button (or to the bar chip that opened the panel, while it is still there).
  const closeAndRestore = () => {
    close();
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    (back?.isConnected ? back : triggerRef.current)?.focus();
  };
  // Typing grows the sheet to full height (the saved row hides with a query), so results stay above the keyboard.
  const sheetIsFull = sheetFull || query !== "";
  const onGrabStart = (e: React.TouchEvent) => { grabStart.current = e.touches[0]?.clientY ?? null; };
  const onGrabEnd = (e: React.TouchEvent) => {
    const start = grabStart.current;
    grabStart.current = null;
    const y = e.changedTouches[0]?.clientY;
    if (start === null || y === undefined) return;
    const dy = y - start;
    if (dy <= -SWIPE_DISMISS_DISTANCE) setSheetFull(true);
    else if (dy >= SWIPE_DISMISS_DISTANCE) {
      // Down from full height returns to 82%; down from 82% (or while typing) closes the sheet.
      if (sheetFull && query === "") setSheetFull(false);
      else closeAndRestore();
    }
  };
  const visibleHeight = visibleMaxHeight(0);
  const vv = getVisibleViewport();
  // Gap between the layout viewport's bottom and the visible region's bottom: the keyboard's height.
  const sheetBottom = typeof window === "undefined" ? 0 : Math.max(0, window.innerHeight - (vv.top + vv.height));
  const panelStyle: React.CSSProperties = isPhone
    ? { position: "fixed", left: 0, right: 0, bottom: sheetBottom, height: sheetIsFull ? visibleHeight : `calc(${visibleHeight} * ${SHEET_OPEN_FRACTION})` }
    : { position: "fixed", top: anchor?.top, right: anchor?.right, width: PANEL_WIDTH, maxWidth: `calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px)`, maxHeight: panelMaxHeight(visibleMaxHeight((anchor?.top ?? 0) + POPOVER_VIEWPORT_MARGIN)) };

  const panel = open && anchor ? (
    <div
      ref={panelRef}
      id={`${id}-panel`}
      role="dialog"
      // The Edit rules popover (#2748) is portaled into the panel's own host below, so the panel stays modal.
      aria-modal="true"
      aria-label="Filters"
      data-testid="filter-panel"
      data-shortcut-scope="popover"
      onKeyDown={onPanelKeyDown}
      data-sheet={isPhone ? (sheetIsFull ? "full" : "open") : undefined}
      style={panelStyle}
      className={`z-50 flex flex-col overflow-hidden bg-surface border-line-strong shadow-lg ${isPhone ? "border-t rounded-t-xl transition-[height] duration-150 ease-out motion-reduce:transition-none" : "border rounded-lg"} max-sm:[&_button]:min-h-11 max-sm:[&_input[type=text]]:min-h-11 max-sm:[&_input[type=number]]:min-h-11 max-sm:[&_input[type=date]]:min-h-11`}
    >
      {/* #2691 pinned shell: this header block and the footer never scroll; only the body between them does. */}
      <div data-testid="filter-panel-header" className="shrink-0 px-3 pt-3 pb-2 space-y-2 border-b border-line">
        {isPhone && (
          // The grab handle: drag up for full height, down to shrink or close; a tap toggles the height.
          <button
            type="button"
            data-testid="filter-sheet-handle"
            aria-label={sheetIsFull ? "Shrink the Filters sheet" : "Expand the Filters sheet to full height"}
            aria-expanded={sheetIsFull}
            onClick={() => setSheetFull(!sheetFull)}
            onTouchStart={onGrabStart}
            onTouchEnd={onGrabEnd}
            onTouchCancel={() => { grabStart.current = null; }}
            className="-mt-3 flex w-full items-center justify-center min-h-11 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            <span aria-hidden="true" className="block h-1 w-10 rounded-full bg-line-boundary" />
          </button>
        )}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2 min-w-0">
            <h2 className="text-sm font-semibold text-fg">Filters</h2>
            {activeCount > 0 && <span data-testid="filter-panel-active-count" className="text-xs text-fg-secondary">{activeCount} active</span>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {!isPhone && <FilterBarSwitch shown={filterBarShown} onToggle={onToggleFilterBar} />}
            {onOpenViewOptions && (
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => { const t = triggerRef.current; close(); if (t) onOpenViewOptions(t); }}
                className={`inline-flex items-center gap-1 text-sm text-fg border border-line-strong rounded px-3 hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING}`}
              >
                View options
                <svg className="w-3 h-3" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
        </div>
        <div className="relative">
          <input
            ref={findRef}
            type="text"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setAddedNote(""); }}
            onKeyDown={onSearchKeyDown}
            aria-activedescendant={activeResultId}
            aria-controls={activeResultId ? `${id}-results` : undefined}
            placeholder={totalFields >= COUNT_PLACEHOLDER_AT ? `Find among ${totalFields} fields or values` : "Search fields and values to filter"}
            aria-label="Search fields and values to filter"
            className="w-full bg-sunken border border-line-strong rounded px-2.5 py-2 pr-12 text-sm text-fg placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
          <kbd aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-fg-secondary border border-line-strong rounded px-1 leading-4 max-sm:hidden">Esc</kbd>
        </div>
        {grouped && <div role="group" aria-label="Search in" className="flex items-center gap-1.5">
          {([["all", "All fields"], ["card", "Card fields"], ["lane", "Swimlane fields"]] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={scope === v}
              onClick={() => setScope(v)}
              className={`text-xs rounded-full border px-2.5 py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${scope === v ? "bg-primary-emphasis/10 text-info-on-tint border-info/40 font-semibold" : "text-fg-secondary border-line hover:bg-surface-hover"}`}
            >
              {label}
            </button>
          ))}
        </div>}
        {/* #2695 — saved filters as one-click presets in the pinned header, under search and scope. The
            full list (rename, share, delete) stays in the filter bar's SavedFiltersDropdown. The row hides
            while a query is typed, and when nothing is saved and nothing is active (nothing to save yet). */}
        {!needle && (savedFiltersLoading || savedFilters.length > 0 || hasChips) && (
          <div data-testid="filter-panel-saved" className="flex items-center gap-2 min-w-0">
            <h3 className="shrink-0 text-xs font-semibold uppercase tracking-wide text-fg-secondary">Saved</h3>
            {savedFiltersLoading ? (
              <p role="status" className="text-xs text-fg-muted italic">Loading…</p>
            ) : savedFilters.length === 0 ? (
              <p className="text-xs text-fg-secondary">None yet. Save this view to reuse it in one click.</p>
            ) : (
              <ul aria-label="Saved filters" className="flex items-center gap-1.5 min-w-0 overflow-x-auto py-0.5 px-0.5">
                {savedFilters.map((sf) => {
                  const applied = activeFilterId === sf.id;
                  return (
                    <li key={sf.id} className="shrink-0">
                      <button
                        type="button"
                        aria-pressed={applied}
                        onClick={() => { onLoadSaved(sf); close(); triggerRef.current?.focus(); }}
                        className={`inline-flex items-center gap-1 max-w-[210px] text-xs rounded-full border px-2.5 py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${applied ? "bg-primary-emphasis/10 text-info-on-tint border-info/40 font-semibold" : "text-fg border-line-boundary hover:bg-surface-hover"}`}
                      >
                        <ActiveMark active={applied} testId="saved-filter-mark" />
                        <span className="min-w-0 break-words text-left">{sf.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
      <div id={`${id}-results`} data-testid="filter-panel-body" className="flex-1 min-h-24 overflow-y-auto px-3 py-2 space-y-2">
      {showValues && valueHits.length > 0 && (
        <>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary px-2">Values matching &ldquo;{result.shorthand ? result.shorthand.value : query.trim()}&rdquo;</h3>
          <ul aria-label="Matching values" className="space-y-0.5">
            {valueHits.map((h) => (
              <li key={valueHitKey(h)}>
                <button
                  type="button"
                  onClick={() => addValue(h)}
                  {...roving(`val:${valueHitKey(h)}`)}
                  className={`w-full flex items-center justify-between gap-3 px-2 py-2 rounded text-sm text-left text-fg hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING}`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <ScopeTag scope={h.scope} />
                    <span className="truncate">{h.fieldName} is <span className="font-semibold">{hl(h.label, valueNeedle)}</span></span>
                    {h.hiddenOnBand && <span className="shrink-0 text-xs text-fg-secondary">(hidden on band)</span>}
                  </span>
                  <span className="shrink-0 text-xs text-fg-secondary">{h.count} {h.scope === "lane" ? (h.count === 1 ? "lane" : "lanes") : (h.count === 1 ? "card" : "cards")}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {needle && showNames && <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary px-2">Fields matching &ldquo;{query.trim()}&rdquo;</h3>}
      {needle ? (
        <ul aria-label="Filterable fields" className="space-y-0.5">
          {visibleRows.map((row) => renderRow(row, "search"))}
          {laneNameHits.map((h) => {
            const cur = laneHitValue(h);
            return (
              <li key={`lane-field:${h.fieldId}`}>
                <button
                  type="button"
                  onClick={() => { close(); onOpenLaneFilters(h.fieldId); }}
                  {...roving(`lane:${h.fieldId}`)}
                  aria-haspopup="dialog"
                  className={`w-full flex items-center justify-between gap-3 px-2 py-2 max-sm:min-h-11 rounded text-sm text-left transition ${MENU_ITEM_FOCUS_RING} ${cur ? "bg-primary-emphasis/10 text-info-on-tint font-semibold" : "text-fg hover:bg-surface-hover"}`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <ActiveMark active={!!cur} testId="filter-row-mark" />
                    <ScopeTag scope="lane" />
                    <span className="truncate">{hl(h.name, nameNeedle)}</span>
                    <span className="shrink-0 text-xs font-normal text-fg-secondary">{fieldTypeLabel(h.fieldType)}</span>
                    {h.hiddenOnBand && <span className="shrink-0 text-xs font-normal text-fg-secondary">(hidden on band)</span>}
                  </span>
                  <span className={`truncate text-right ${cur ? "" : "text-fg-secondary font-normal"}`}>{cur ?? "Any"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          {activeRows.length > 0 && (
            <div role="group" aria-labelledby={`${id}-active`} data-testid="filter-panel-active" className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h3 id={`${id}-active`} className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">Active <span className="font-normal normal-case">{activeRows.length}</span></h3>
                {activeRows.length >= ACTIVE_COLLAPSE_AT && (
                  <button type="button" aria-expanded={!foldedActive} onClick={() => setActiveFolded((v) => !v)} className={`text-xs text-fg-secondary hover:text-fg rounded px-1.5 py-0.5 ${MENU_ITEM_FOCUS_RING}`}>
                    {foldedActive ? "Expand" : "Collapse"}
                  </button>
                )}
              </div>
              {foldedActive
                ? <p data-testid="filter-panel-active-summary" className="px-2 py-1 text-sm text-fg-secondary truncate">{activeRows.length} active: {activeRows.slice(0, 3).map((r) => r.label).join(", ")}{activeRows.length > 3 ? ", …" : ""}</p>
                : <ul aria-label="Active filters" className="space-y-0.5">{activeRows.map((row) => renderRow(row, "active"))}</ul>}
            </div>
          )}
          {recentRows.length > 0 && (
            <div role="group" aria-labelledby={`${id}-recent`} data-testid="filter-panel-recent" className="space-y-0.5">
              <h3 id={`${id}-recent`} className="text-xs font-semibold uppercase tracking-wide text-fg-secondary px-0.5">Recent</h3>
              <ul aria-label="Recent filters" className="space-y-0.5">
                {recentRows.map(({ e, t }) => (
                  <li key={entryKey(e)}>
                    <button
                      type="button"
                      {...roving(`rec:${entryKey(e)}`)}
                      onClick={() => onChange(applyRecent(filters, e))}
                      className={`w-full flex items-center gap-1.5 px-2 py-2 rounded text-sm text-left text-fg hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING}`}
                    >
                      <span className="shrink-0">{t.field}:</span>
                      <span className="truncate font-semibold">{t.value}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {grouped ? GROUP_ORDER.map((g) => {
            const all = groupRows(g);
            if (all.length === 0) return null;
            const isOpen = groupOpen(g);
            const shown = shownInGroup(g);
            return (
              <div key={g} role="group" aria-labelledby={`${id}-grp-${g}`} data-testid={`filter-group-${g}`}>
                <h3 id={`${id}-grp-${g}`} className="sticky top-0 z-10 bg-surface">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleGroup(g)}
                    {...roving(`grp:${g}`)}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-xs font-semibold uppercase tracking-wide text-fg-secondary hover:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`}
                  >
                    <span>{GROUP_LABEL[g]}</span>
                    <span className="font-normal normal-case">{all.length}</span>
                  </button>
                </h3>
                {isOpen && (
                  <ul aria-label={GROUP_LABEL[g]} className="space-y-0.5">
                    {shown.map((row) => renderRow(row, "plain"))}
                    {shown.length < all.length && (
                      <li>
                        <button
                          type="button"
                          {...roving(`more:${g}`)}
                          onClick={() => setShowAll((prev) => new Set(prev).add(g))}
                          className={`w-full px-2 py-1.5 rounded text-sm text-left text-fg-secondary hover:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`}
                        >
                          Show {all.length - shown.length} more &hellip;
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </div>
            );
          }) : (
            <ul aria-label="Filterable fields" className="space-y-0.5">{restRows.map((row) => renderRow(row, "plain"))}</ul>
          )}
        </>
      )}

      {showValues && result.titleQuery && (
        <>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary px-2">Text</h3>
          <ul aria-label="Text search" className="space-y-0.5">
            {(
              <li>
                <button
                  type="button"
                  onClick={addTitle}
                  {...roving("title")}
                  className={`w-full flex items-center gap-1.5 px-2 py-2 rounded text-sm text-left text-fg hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING}`}
                >
                  <ScopeTag scope="card" />
                  <span className="truncate">Title contains &ldquo;{result.titleQuery}&rdquo;</span>
                  <span className="shrink-0 ml-auto text-xs text-fg-secondary">{titleCount} {titleCount === 1 ? "card" : "cards"}</span>
                </button>
              </li>
            )}
          </ul>
        </>
      )}

      {needle && valueHits.length === 0 && !result.titleQuery && visibleRows.length + laneNameHits.length === 0 && (
        <div role="status" className="px-2 py-1 text-sm text-fg-secondary space-y-1.5">
          <p>Nothing matches &ldquo;{query.trim()}&rdquo;. Try <span className="font-mono">field:value</span>, like <span className="font-mono">tier:gold</span>. Your active filters stay applied.</p>
          <button type="button" onClick={() => { setQuery(""); findRef.current?.focus(); }} className={`px-2 py-1 rounded border border-line text-xs text-fg hover:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`}>Clear search</button>
        </div>
      )}


      </div>
      <div data-testid="filter-panel-footer" className="shrink-0 border-t border-line px-3 py-2 space-y-2">
        <p role="status" data-testid="filter-added-note" className={addedNote ? "text-xs font-medium text-success-on-tint" : "sr-only"}>{addedNote}</p>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-fg-secondary">{needle && showValues && valueHits[0] ? <>&uarr;&darr; move &middot; &crarr; add {valueHits[0].fieldName}: {valueHits[0].label} &middot; &#8679;&crarr; add and close</> : <>&uarr;&darr; move &middot; &crarr; add &middot; field:value</>}</p>
          {hasChips && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                ref={clearAllRef}
                type="button"
                onClick={() => { setSaveMode(false); setSaveName(""); setSaveError(null); removeWithUndo(EMPTY_FILTER, `${activeCount} filter${activeCount === 1 ? "" : "s"} cleared`); }}
                className="text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover border border-line hover:border-line-emphasis rounded px-2 py-0.5 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Clear all
              </button>
              {onSaveFilter && (
                <button
                  ref={saveBtnRef}
                  type="button"
                  aria-expanded={saveMode}
                  onClick={() => { setSaveMode((v) => !v); setSaveError(null); setSaveName(""); }}
                  className="text-xs text-fg hover:bg-surface-hover border border-line-strong rounded px-2 py-0.5 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  Save filter
                </button>
              )}
            </div>
          )}
        </div>
        {isPhone && (
          <>
            <FilterBarSwitch shown={filterBarShown} onToggle={onToggleFilterBar} fullWidth />
            <button
              type="button"
              onClick={closeAndRestore}
              className="w-full min-h-11 text-sm font-medium text-on-primary bg-button-primary hover:bg-button-primary-hover rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface"
            >
              Done
            </button>
          </>
        )}
        {saveMode && (
          <div className="px-0.5">
            <label className="block text-xs text-fg-secondary mb-1" htmlFor={`${id}-save-name`}>Save current filters as:</label>
            <div className="flex items-center gap-1.5">
              <input
                ref={saveInputRef}
                id={`${id}-save-name`}
                type="text"
                value={saveName}
                placeholder="Filter name"
                maxLength={100}
                aria-invalid={saveError ? true : undefined}
                aria-describedby={saveError ? `${id}-save-error` : undefined}
                onChange={(e) => { setSaveName(e.target.value); setSaveError(null); }}
                onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); void submitSave(); } }}
                className="min-w-0 flex-1 bg-surface border border-line-strong rounded px-2 py-1 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitSave()}
                className="text-xs bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium rounded px-2 py-1 max-sm:min-w-11 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface"
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
            {saveError && <p id={`${id}-save-error`} role="alert" className="text-xs text-danger mt-1">{saveError}</p>}
          </div>
        )}
      </div>
      {/* #2748 — the Lane filters popover's host: empty, so React's own children of the panel are never touched. */}
      <div ref={setLaneEditorHost} data-testid="lane-editor-host" />
    </div>
  ) : null;

  // The bar's visibility no longer tints the button; when filters keep applying behind a hidden bar, say so (#2459).
  const tooltipText = !filterBarShown && activeCount > 0
    ? `${activeCount} filter${activeCount === 1 ? "" : "s"} active (bar hidden)`
    : onOpenViewOptions ? "Filters and view options" : filterBarShown ? "Filters (F hides the filter bar)" : "Filters (F shows the filter bar)";

  return (
    <>
      {/* Tooltip clones its child and takes over the child's ref, so the trigger ref lives on the button inside this span. */}
      <Tooltip content={tooltipText} disabled={open}>
        <span className="inline-flex shrink-0">
        <button
          ref={triggerRef}
          type="button"
          data-tour-step="filter"
          data-filters-trigger
          aria-pressed={filterBarShown}
          onClick={toggle}
          onKeyDown={onTriggerKeyDown}
          className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 max-sm:h-11 max-sm:min-w-11 max-sm:px-0 text-sm rounded border transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${open || activeCount > 0 ? "text-info-on-tint bg-info/10 border-info/40" : "text-fg border-line-strong hover:bg-surface-hover"}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? `${id}-panel` : undefined}
          aria-label={`${onOpenViewOptions ? "Filters and view options" : "Filters"}${activeCount > 0 ? `, ${activeCount} active` : ""}`}
        >
          {icon}
          {/* Icon-only on phones (#2333); the count badge stays. aria-label above names the button. */}
          <span className="max-sm:sr-only">Filters</span>
          {activeCount > 0 && " "}
          {activeCount > 0 && (
            // Scales in once as the bar hides (#2696): keyed on the bar so it replays only on that change, and not at all
            // while the bar is open or under reduced motion.
            <span key={filterBarShown ? "bar-shown" : "bar-hidden"} data-testid="filters-count-badge" className={`bg-button-primary text-on-primary rounded-full px-1.5 text-xs font-medium leading-5 ${filterBarShown ? "" : "animate-badge-pop motion-reduce:animate-none"}`}>{activeCount}</span>
          )}
        </button>
        </span>
      </Tooltip>
      {/* #2696 — the result count lives here, once, whether the bar is open or hidden. On a phone BoardView puts it
          on its own line under the toolbar instead (#2697). */}
      {!isPhone && activeCount > 0 && resultCount && (
        <FilterResultCount resultCount={resultCount} preset={appliedFilter} className="shrink" />
      )}
      {panel && isPhone && createPortal(
        <div ref={scrimRef} data-testid="filter-sheet-scrim" aria-hidden="true" onClick={closeAndRestore} className="fixed inset-0 z-40 bg-backdrop/60" />,
        document.body,
      )}
      {panel && createPortal(panel, document.body)}
      {panel && laneEditor && laneEditorHost && (
        <LaneFilterPopover
          container={laneEditorHost}
          id={`${id}-lane-rules`}
          filter={filters.laneFilter}
          fields={laneFields}
          onChange={(laneFilter) => {
            const next = { ...filters, laneFilter };
            if (!laneFilter) delete next.laneFilter;
            onChange(next);
          }}
          anchorRect={laneEditor}
          triggerRef={editRulesRef}
          onClose={closeLaneEditor}
          fmt={laneValueFmt}
          textChoices={laneTextChoices}
          cardFilterActive={laneCardFilterActive}
          ignoredCount={ignoredLaneRuleCount}
        />
      )}
    </>
  );
}

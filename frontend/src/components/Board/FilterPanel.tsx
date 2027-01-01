import { NEEDS_REASSIGNMENT_ASSIGNEE, NEEDS_REASSIGNMENT_LABEL, useNeedsReassignment } from "./needsReassignment";
import { useEffect, useId, useMemo, useRef, useState, useLayoutEffect } from "react";
import { dueRangeLabel } from "../../utils/dueRangeFilter";
import { createPortal } from "react-dom";
import type { BoardFull, SavedFilter } from "../../types";
import { userDisplayName } from "../../types";
import { POPOVER_VIEWPORT_MARGIN, getVisibleViewport, subscribeVisualViewport, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { useKeyboardUp } from "../../hooks/useKeyboardUp";
import { isCardBlocked } from "../../utils/blockedState";
import { parentFilterAvailable, parentFilterLabel, parentLaneFilterLabel } from "../../utils/parentFilter";
import { plannedFilterAvailable, plannedFilterLabel } from "../../utils/plannedFilter";
import { entryFilterLabel } from "../../utils/entryFilter";
import { boardHasEntryRequirements } from "../../utils/entryRequirements";
import { formatCustomFieldValue, CUSTOM_FIELD_TYPE_LABEL } from "../../utils/customFieldValue";
import { isLaneBuiltinField, laneValueLabel, type LaneFieldKey, isLaneFilterActive, laneFilterAvailable, laneFilterFields, laneTextValueChoices, summarizeLaneFilter } from "../../utils/laneFilter";
import LaneFilterPopover, { JoinToggle } from "./LaneFilterPopover";
import FilterResultCount from "./FilterResultCount";
import FilterRowEditor, { useFilterOptions } from "./FilterRowEditor";
import { firstEditorFocusable } from "./filterEditorFocus";
import type { AppliedSavedFilter } from "../../hooks/useAppliedSavedFilter";
import Tooltip from "../Common/Tooltip";
import ActiveMark from "../Common/ActiveMark";
import { MENU_ITEM_FOCUS_RING } from "../Common/menuItemFocusRing";
import { isCompensatingScroll } from "../../utils/compensatingScroll";
import { refocusOpener } from "../../utils/refocusOpener";
import { DUE_DATE_OPTIONS, TRACK_STATE_OPTIONS, PRIORITY_OPTIONS, isCustomFieldFilterActive } from "./filterOptions";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { SWIPE_DISMISS_DISTANCE } from "../../hooks/useSwipeDownDismiss";
import { FilterBarSwitch } from "./HideFilterBarButton";
import { FILTER_BAR_SHORTCUT } from "./filterBarToggle";
import { resolveLaneTiers } from "../../utils/laneBand";
import { DEFAULT_LANE_DETAILS_CAP } from "../../utils/laneBand";
import { cardJoinDimensionCount, filterCards } from "../../utils/filterCards";
import { applyValueHit, matchRange, searchFields, valueHitKey, type BuiltinFacetOptions, type SearchScope, type ValueHit, type NameHit } from "../../utils/filterFieldSearch";
import { isImeComposing } from "../../utils/imeComposition";
import { isRuleComplete, ruleValueText, type RuleFieldType } from "../../utils/fieldRules";
import { isDimensionFilterActive } from "../../utils/dimensionFilter";
import { customFieldFilterText } from "../../utils/customFieldFilter";
import { makeLaneValueFormatter } from "./filterChips";
import { usePeople } from "../../contexts/PeopleContext";
import { resolveCardSections } from "./cardSections";
import { addedValues, applyRecent, entryKey, isRecentActive, loadRecent, recordRecent, RECENT_SHOWN, type RecentEntry } from "../../utils/filterRecent";
import { EMPTY_FILTER, type FilterState } from "./FilterBar";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

interface Props {
  board: BoardFull;
  /** #3199 — the account's `advanced_filters_open`; null = has not chosen (#3204, shown closed); undefined from a server older than 1.3. */
  advancedOpenSaved?: boolean | null;
  /** #3199 — store the open state on the account, once per panel open. Absent in the demo (the account is read-only there). */
  onAdvancedOpenChange?: (open: boolean) => void;
  /** #3212 — the person changed Advanced from how this open began, whether or not that changes the stored value. */
  onAdvancedChoice?: (open: boolean) => void;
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
   * Phones (#2370 fix A10, canvas 2f g): the rows a child board's phone user reaches most come first, in this order:
   * Assignee, Planned, Due date (Parent and Parent lane sit in Advanced); every other row keeps its place after them.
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
  /** Called once the request is taken, so the owner can drop it (#3537). */
  onRequestHandled?: () => void;
}

/** #2696 — a bar chip or "+N more" opening the panel; a new `seq` is a new request. */
export interface FilterPanelRequest {
  seq: number;
  /** "saved" (#2744): the Saved pill whose id is `rowId`, from the bar's "+N more" saved filters. */
  target: "editor" | "active" | "saved" | "join";
  rowId: string;
  /** Esc closes the panel back to this element (the chip) rather than to the Filters button. */
  returnTo: HTMLElement | null;
}

/** 520px since #2437, kept by #2691: it fits a field label, a value and a card count without truncating typical values. */
const PANEL_WIDTH = 520;
/** #2691 — the pinned shell's height cap, `min(600px, 80vh)`, under the visible viewport cap. */
const panelMaxHeight = (visible: string) => `min(600px, 80vh, ${visible})`;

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
/**
 * #3199 — rows behind the "Advanced" disclosure, in the order the spec lists them (after the Match And/Or switch):
 * Priority, Parent (with Parent lane), custom fields, Entry requirements, Sub-column, Track state, Lane filters.
 * Search, Assignee, Label, Due date, Planned and Blocked stay up front. An active one is also listed under Active.
 */
// Membership twin of filterUsesAdvancedField (utils/advancedFiltersSeed.ts): a new Advanced row must be added to both.
const ADVANCED_ORDER = ["priority", "parent", "parentLane", "cf", "entry", "subColumn", "trackState", "lanes"] as const;
const advancedRank = (rid: string): number => ADVANCED_ORDER.indexOf((rid.startsWith("cf:") ? "cf" : rid) as (typeof ADVANCED_ORDER)[number]);
const isAdvancedRow = (rid: string): boolean => advancedRank(rid) >= 0;
/** The FilterState keys a row clears; an optional key is dropped, a required one reset, like Clear all. */
const CLEAR_KEYS: Record<string, (keyof FilterState)[]> = {
  search: ["search"], assignee: ["assigneeIds"], label: ["labelIds", "labelJoin"], priority: ["priorities"], dueDate: ["dueDate", "dueRange"], planned: ["plannedFilter"],
  blocked: ["blockedOnly"], parent: ["parentFilter"], parentLane: ["parentLaneFilter"], subColumn: ["subColumnIds"], trackState: ["trackStates"], lanes: ["laneFilter"],
};
/** "A, B +1": the first two values, then a count of the rest. */
const chipText = (row: Row): string => (row.parts && row.parts.length > 2 ? `${row.parts.slice(0, 2).join(", ")} +${row.parts.length - 2}` : (row.value ?? ""));

/** The phone Filter panel's leading rows (#2370 fix A10); Parent and Parent lane moved into Advanced (#3199). */
const PHONE_ROW_ORDER: readonly RowId[] = ["assignee", "planned", "dueDate"];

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
  filterBarShown, onToggleFilterBar, onOpenLaneFilters, onSaveFilter, userDateFormat = "MM/DD/YYYY", phoneOrder = false, currentUserId = null, onChangeUndoable, resultCount = null, appliedFilter = null, request = null, onRequestHandled, laneCardFilterActive = false, ignoredLaneRuleCount = 0, advancedOpenSaved, onAdvancedOpenChange, onAdvancedChoice,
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
  const [searchFocused, setSearchFocused] = useState(false);
  // #2692 — what the sections show is fixed when the panel opens and never re-sorts while it is open.
  const [openActive, setOpenActive] = useState<Set<string>>(new Set());
  // #2693 — what the last type-ahead add said ("Deal type: Expansion added. 24 of 61 cards."): shown and announced.
  const [addedNote, setAddedNote] = useState("");
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [activeFolded, setActiveFolded] = useState(false);
  // #3176 — the Advanced disclosure; fixed at open from what is active, then the user's to toggle.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // #3199 — the account's stored choice (or this tab's, in the demo where the account is read-only). Only an explicit
  // toggle changes it, and it is written once per open: when the panel closes with a different state.
  const [storedOpen, setStoredOpen] = useState(advancedOpenSaved ?? false);
  const toggledRef = useRef(false);
  // #3199 — a field named in the panel search that sits in Advanced: open Advanced, then focus its row.
  const [focusRow, setFocusRow] = useState<RowId | null>(null);
  // close() runs from listeners registered once; read the live values through a ref, not a stale closure.
  const startOpenRef = useRef(false);
  const latest = useRef({ open: false, stored: false, start: false, notify: onAdvancedOpenChange, choice: onAdvancedChoice });
  latest.current = { open: advancedOpen, stored: storedOpen, start: startOpenRef.current, notify: onAdvancedOpenChange, choice: onAdvancedChoice };
  useEffect(() => { if (advancedOpenSaved != null) setStoredOpen(advancedOpenSaved); }, [advancedOpenSaved]);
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
  // #2697, #3199 — below 600px the panel is a full-screen sheet (it was an 82% bottom sheet that grew).
  const isPhone = useIsPhoneViewport("board");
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
    if (refocus) editRulesRef.current?.focus({ preventScroll: true });
  }).current;

  // An auto-open (field search, chip, Enter) is never the person's stored choice: if it flips a manually closed
  // Advanced open, forget the earlier toggle so closing the panel writes nothing.
  const autoOpenAdvanced = (rowId: RowId) => {
    if (!latest.current.open) toggledRef.current = false;
    setAdvancedOpen(true);
    setQuery("");
    setFocusRow(rowId);
  };
  const flushAdvancedChoice = (updateLocal: boolean) => {
    if (!toggledRef.current) return;
    toggledRef.current = false;
    const { open: now, stored, start, notify, choice } = latest.current;
    // Only a real change from how this open began is the person's choice (an auto-open is not).
    if (now === start) return;
    // #3212 — reported even when it lands on the stored value (collapsing an auto-opened Advanced on an account that
    // stores closed), so the caller can retire anything that would later override it; only a new value is written.
    choice?.(now);
    if (now !== stored) { if (updateLocal) setStoredOpen(now); notify?.(now); }
  };
  // A toggle is written when the panel closes; if the board unmounts with the panel still open, write it then
  // rather than lose it.
  const flushOnUnmount = useRef(flushAdvancedChoice);
  flushOnUnmount.current = flushAdvancedChoice;
  useEffect(() => () => flushOnUnmount.current(false), []);
  const close = () => {
    flushAdvancedChoice(true);
    setOpen(false);
    setLaneEditor(null);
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
  useEffect(() => {
    if (focusRow === null || query !== "" || !advancedOpen) return;
    const target = focusRow;
    setFocusRow(null);
    rowButton(target)?.focus();
    setExpanded(target);
  }, [focusRow, query, advancedOpen]);
  // A row that just opened moves focus to its editor's first control, so the keyboard lands where it is editing.
  useEffect(() => {
    if (expanded === null) return;
    const row = rowButton(expanded);
    if (document.activeElement !== row) return;
    firstEditorFocusable(panelRef.current?.querySelector<HTMLElement>(`[data-fp-editor="${expanded}"]`))?.focus();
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

  // Narrowing the board can clamp its scroll position; that scroll is not the user's, so it must not close the panel.
  const filtersJustChanged = useRef(false);
  useLayoutEffect(() => {
    filtersJustChanged.current = true;
    const frame = requestAnimationFrame(() => { filtersJustChanged.current = false; });
    return () => cancelAnimationFrame(frame);
  }, [filters]);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    // A panel opened from a bar chip returns to that chip (#2696) while it is still there.
    const keepFocus = () => {
      const back = returnFocusRef.current;
      refocusOpener(panelRef.current, back?.isConnected ? back : triggerRef.current);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      // The Lane filters popover opened from Edit rules (#2748) is portaled into the panel, so `contains` covers it.
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t) || scrimRef.current?.contains(t)) return;
      closeRef.current();
    };
    const onScroll = (e: Event) => {
      // On a phone the browser pans the page to keep a focused input above the keyboard; that is not an outside
      // scroll, and the modal sheet has a scrim for dismissal (#2697).
      if (isPhone) return;
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      // A board scrollTop compensation while the tabs row folds moves nothing on screen (#3122).
      if (filtersJustChanged.current || isCompensatingScroll(e.target)) return;
      keepFocus();
      closeRef.current();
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
      keepFocus();
      closeRef.current();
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
  // #3256 — with the keyboard up the sheet's bottom is the keyboard's top, not the home indicator, so the footer keeps
  // only its own floor. The header keeps the top inset: the keyboard does not hide the status bar, and the sheet's top
  // is the visible viewport's top, which is the screen's.
  const keyboardUp = useKeyboardUp();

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
    if (e.key !== FILTER_BAR_SHORTCUT || e.repeat || e.metaKey || e.ctrlKey || e.altKey || singleKeyShortcutBlocked(e) || isTextEntry(e.target)) return;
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

  const { assigneeUsers, subColumnOptions, counts, customDefs } = useFilterOptions(board);
  // #3203: a Needs reassignment value already in the filter counts the same as on the board.
  const needsReassignment = useNeedsReassignment();
  const people = usePeople();
  const hasSubColumns = subColumnOptions.length > 0;
  const hasTracks = board.columns.some((c) => (c.tracks?.length ?? 0) > 0);
  const blockedCount = useMemo(() => board.cards.filter(isCardBlocked).length, [board.cards]);
  const isBoardAdmin = board.current_user_role === "admin" || board.current_user_role === "site_admin";
  const laneFields = useMemo(
    () => laneFilterFields(board.swimlane_custom_field_definitions ?? [], isBoardAdmin, board.swimlanes),
    [board.swimlane_custom_field_definitions, isBoardAdmin, board.swimlanes],
  );

  // #2692 — Recent: what an entry reads as ("Assignee: Laura Bennett"), or null when its value is gone from
  // the board (a removed member, a deleted label, a renamed or removed choice), so it is never a dead end.
  const entryText = (e: RecentEntry): { field: string; value: string } | null => {
    switch (e.kind) {
      case "assignee": {
        if (e.value === "-1") return { field: "Assignee", value: "Unassigned" };
        if (e.value === String(NEEDS_REASSIGNMENT_ASSIGNEE)) return { field: "Assignee", value: NEEDS_REASSIGNMENT_LABEL };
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
    // An active advanced filter (or "Matching any") opens Advanced, so nothing that narrows the board is hidden.
    const advOpen = storedOpen || (filters.cardJoin === "or" && cardJoinDimensionCount(filters) >= 2) || rows.some((r) => r.value !== null && isAdvancedRow(r.id));
    setActiveFolded(false);
    setAdvancedOpen(advOpen);
    startOpenRef.current = advOpen;
  };
  const toggleAdvanced = () => {
    setAdvancedOpen(!advancedOpen);
    toggledRef.current = true;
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
      ? namesOrCount(filters.assigneeIds.map((i) => (i === -1 ? "Unassigned" : i === NEEDS_REASSIGNMENT_ASSIGNEE ? NEEDS_REASSIGNMENT_LABEL : assigneeUsers.find((u) => u.id === i) ? userDisplayName(assigneeUsers.find((u) => u.id === i)!) : "")))
      : null,
    parts: filters.assigneeIds.map((i) => (i === -1 ? "Unassigned" : i === NEEDS_REASSIGNMENT_ASSIGNEE ? NEEDS_REASSIGNMENT_LABEL : assigneeUsers.find((u) => u.id === i) ? userDisplayName(assigneeUsers.find((u) => u.id === i)!) : "")).filter(Boolean),
  });
  rows.push({
    id: "label",
    label: "Label",
    // #3048 — "any of" is spelled out on the row when two or more labels match any.
    value: filters.labelIds.length ? `${filters.labelJoin === "or" && filters.labelIds.length >= 2 ? "Any of " : ""}${namesOrCount(filters.labelIds.map((i) => board.labels.find((l) => l.id === i)?.name ?? ""))}` : null,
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
    // A stable sort: the three ranked rows first (after Search), the rest in their desktop order.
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
    rows.push({ id: "trackState", label: "Column checks", value: picked.length ? TRACK_STATE_OPTIONS.filter((o) => picked.includes(o.value)).map((o) => o.label).join(", ") : null });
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
      // #1850 — the same formatter as the chip; "+N" parts only for a legacy any-of list.
      value: active ? customFieldFilterText(def, v, userDateFormat, people) : null,
      parts: active && (v.kind === "choice" || v.kind === "multi_choice") && v.op === undefined && !(v.kind === "choice" && isDimensionFilterActive(v)) ? v.values.map((x) => (def.field_type === "checkbox" ? (x === "true" ? "Yes" : "No") : x)) : undefined,
    });
  }

  // #2891 — a hidden card section's row is not offered: Priority, Due date, and
  // a dimension while Dimensions is off. A row that is filtering stays, so an
  // applied (or saved) filter can always be seen and removed.
  const cardSections = resolveCardSections(board.card_sections);
  const hiddenSectionRow = (r: Row) =>
    r.value === null &&
    ((r.id === "priority" && !cardSections.priority) ||
      (r.id === "dueDate" && !cardSections.due_date) ||
      (r.id.startsWith("cf:") && !cardSections.dimensions && customDefs.find((d) => `cf:${d.id}` === r.id)?.is_dimension === true));
  for (let i = rows.length - 1; i >= 0; i--) if (hiddenSectionRow(rows[i])) rows.splice(i, 1);
  /** A Recent value in a hidden section is not offered either: picking it would apply a filter on a hidden section. */
  const hiddenSectionRecent = (e: RecentEntry) =>
    (e.kind === "priority" && !cardSections.priority) ||
    (e.kind === "cf" && !cardSections.dimensions && customDefs.find((d) => d.id === e.defId)?.is_dimension === true);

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
      people,
      tiers,
      format: (sc, f, raw) => {
        const def = sc === "card" ? customDefs.find((d) => d.id === f.id) : (board.swimlane_custom_field_definitions ?? []).find((d) => d.id === f.id);
        return def ? formatCustomFieldValue(def, raw, userDateFormat) : raw;
      },
    }),
    [query, scope, builtins, customDefs, laneFields, board.cards, board.swimlanes, board.swimlane_custom_field_definitions, isBoardAdmin, tiers, userDateFormat, people],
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
    () => makeLaneValueFormatter(board.swimlane_custom_field_definitions, userDateFormat, people),
    [board.swimlane_custom_field_definitions, userDateFormat, people],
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
    const shown = h.scope === "card" ? filterCards(board.cards, next, null, undefined, board.custom_field_definitions, undefined, undefined, undefined, undefined, undefined, needsReassignment, people).length : null;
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
        else if (isAdvancedRow(visibleRows[0].id)) {
          // #3199 — an Advanced field: leave the results, open Advanced and land on that field.
          autoOpenAdvanced(visibleRows[0].id);
        } else setExpanded(visibleRows[0].id);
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
    onRequestHandled?.();
    returnFocusRef.current = request.returnTo;
    if (request.rowId === "lanes" && request.target === "editor") {
      // The Lanes row hands off to its popover, as selecting that row does.
      onOpenLaneFilters();
      return;
    }
    setActiveFolded(false);
    // A chip for an advanced field, or "Matching any", lands inside Advanced: open it so the target exists.
    if (request.target === "join" || (request.target === "editor" && isAdvancedRow(request.rowId))) {
      if (!latest.current.open) toggledRef.current = false;
      setAdvancedOpen(true);
    }
    if (!open) openPanel();
    setPendingFocus(request);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [request]);
  useEffect(() => {
    if (!pendingFocus || !open || !anchor) return;
    const rowId = pendingFocus.rowId as RowId;
    setPendingFocus(null);
    if (pendingFocus.target === "saved") {
      panelRef.current?.querySelector<HTMLElement>(`[data-saved-id="${pendingFocus.rowId}"]`)?.focus();
      return;
    }
    if (pendingFocus.target === "join") {
      // #3050 — the "Matching any" chip lands on the pressed And/Or button of the join switch.
      panelRef.current?.querySelector<HTMLElement>('[data-fp-join] button[aria-pressed="true"]')?.focus();
      return;
    }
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
    : recent.flatMap((e) => { const t = entryText(e); return t && !isRecentActive(filters, e) && !hiddenSectionRecent(e) ? [{ e, t }] : []; }).slice(0, RECENT_SHOWN);
  // #3199 — up front: every row that is not Advanced, in row order; Advanced: its rows in the spec's order.
  const frontRows = restRows.filter((r) => !isAdvancedRow(r.id));
  const advRestRows = restRows.filter((r) => isAdvancedRow(r.id)).sort((x, y) => advancedRank(x.id) - advancedRank(y.id));
  const joinShown = cardJoinDimensionCount(filters) >= 2;
  // Or only applies with 2+ filters (same predicate as the switch and the chip).
  const orApplies = filters.cardJoin === "or" && joinShown;
  const advActiveCount = rows.filter((r) => r.value !== null && isAdvancedRow(r.id)).length + (orApplies ? 1 : 0);
  // #3199 — a name typed in the search that matches an Advanced field opens Advanced (the open state is not stored).
  const searchHitsAdvanced = needle !== "" && showNames && visibleRows.some((r) => isAdvancedRow(r.id));
  useEffect(() => {
    if (!searchHitsAdvanced) return;
    if (!latest.current.open) toggledRef.current = false; // an auto-open is not the person's choice
    setAdvancedOpen(true);
  }, [searchHitsAdvanced]);
  // Collapsed with something active: the header says "N active" and a line names what.
  const advSummary = advActiveCount > 0 && !advancedOpen
    ? [...(orApplies ? ["Matching any"] : []), ...rows.filter((r) => r.value !== null && isAdvancedRow(r.id)).sort((x, y) => advancedRank(x.id) - advancedRank(y.id)).map((r) => `${r.label}: ${chipText(r)}`)].join(" · ")
    : "";
  const hasAdvanced = joinShown || rows.some((r) => isAdvancedRow(r.id));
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
      ...frontRows.map((r) => `row:${r.id}`),
      ...(hasAdvanced ? ["adv", ...(advancedOpen ? advRestRows.map((r) => `row:${r.id}`) : [])] : []),
    ];
  const tabKey = rovingKey !== null && resultKeys.includes(rovingKey) ? rovingKey : resultKeys[0];
  // #2743 — one id per result, from its key and not its position, so the search input's aria-activedescendant
  // changes whenever the result Enter would act on changes. Encoded: a value may hold spaces, an id may not.
  const resultId = (key: string) => `${id}-result-${encodeURIComponent(key)}`;
  const activeResultId = needle && resultKeys.length > 0 ? resultId(resultKeys[0]) : undefined;
  // #3568 — focus stays in the search input, so the row it names needs its own cue: a ring, not a fill.
  const cue = (key: string) => (searchFocused && resultId(key) === activeResultId ? "ring-1 ring-inset ring-primary-emphasis" : "");
  const roving = (key: string) => ({
    id: resultId(key),
    "data-fp-result": "",
    tabIndex: key === tabKey ? 0 : -1,
    onFocus: () => setRovingKey(key),
    onKeyDown: onResultKeyDown,
  });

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
      // #3199 — a tap on an Advanced result does what Enter does: open Advanced and land on the field.
      if (search && isAdvancedRow(row.id)) { autoOpenAdvanced(row.id); return; }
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
        className={`${variant === "active" || row.id === "lanes" ? "flex-1 min-w-0" : "w-full"} flex items-center justify-between gap-3 px-2 py-2 max-[599px]:min-h-11 rounded text-sm text-left transition ${MENU_ITEM_FOCUS_RING} ${cue(`row:${row.id}`)} ${active ? "bg-primary-emphasis/10 text-info-on-tint font-semibold" : "text-fg hover:bg-surface-hover"}`}
      >
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
          <ActiveMark active={active} testId="filter-row-mark" />
          {search && <ScopeTag scope={rowScope(row)} />}
          <span className="min-w-[8ch] break-words">{search ? hl(row.label, nameNeedle) : row.label}</span>
          {search && row.id.startsWith("cf:") && <span className="shrink-0 text-xs font-normal text-fg-secondary">{customDefs.find((d) => `cf:${d.id}` === row.id)?.field_type ? fieldTypeLabel(customDefs.find((d) => `cf:${d.id}` === row.id)!.field_type) : null}</span>}
        </span>
        <span className={`min-w-[8ch] break-words text-right ${active ? "" : "text-fg-secondary font-normal"} ${variant === "active" ? "max-w-[210px]" : ""}`}>{variant === "active" ? chipText(row) : (row.value ?? "Any")}</span>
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
        className={`shrink-0 whitespace-nowrap inline-flex items-center px-2 py-1 max-[599px]:min-h-11 max-[599px]:px-3 rounded border border-line-strong text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`}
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
              className={`shrink-0 w-7 h-7 inline-flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover max-[599px]:min-w-11 ${MENU_ITEM_FOCUS_RING}`}
            >
              <span aria-hidden="true">&times;</span>
            </button>
            {editRules}
          </div>
        ) : button}
        {isSwitch && <span id={`${id}-blocked-count`} className="sr-only">{blockedCount === 1 ? "1 blocked card" : `${blockedCount} blocked cards`}</span>}
        {isOpen && (
          <div data-fp-editor={row.id} onKeyDown={onEditorKeyDown} className="pl-2 pr-1 pb-1 max-h-48 relative overflow-y-auto"><FilterRowEditor board={board} rowId={row.id} filters={filters} onChange={onChange} idPrefix={id} /></div>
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
  // The sheet is always the whole visible viewport (#3199), so results stay above the keyboard without it growing.
  const onGrabStart = (e: React.TouchEvent) => { grabStart.current = e.touches[0]?.clientY ?? null; };
  const onGrabEnd = (e: React.TouchEvent) => {
    const start = grabStart.current;
    grabStart.current = null;
    const y = e.changedTouches[0]?.clientY;
    if (start === null || y === undefined) return;
    const dy = y - start;
    if (dy >= SWIPE_DISMISS_DISTANCE) closeAndRestore();
  };
  const visibleHeight = visibleMaxHeight(0);
  const vv = getVisibleViewport();
  // Gap between the layout viewport's bottom and the visible region's bottom: the keyboard's height.
  const sheetBottom = typeof window === "undefined" ? 0 : Math.max(0, window.innerHeight - (vv.top + vv.height));
  const panelStyle: React.CSSProperties = isPhone
    ? { position: "fixed", left: 0, right: 0, bottom: sheetBottom, height: visibleHeight }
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
      data-sheet={isPhone ? "full" : undefined}
      style={panelStyle}
      className={`z-50 flex flex-col overflow-hidden bg-surface border-line-strong shadow-lg ${isPhone ? "border-t" : "border rounded-lg"} max-[599px]:[&_button]:min-h-11 max-[599px]:[&_input[type=text]]:min-h-11 max-[599px]:[&_input[type=number]]:min-h-11 max-[599px]:[&_input[type=date]]:min-h-11 max-[599px]:[&_select]:min-h-11`}
    >
      {/* #2691 pinned shell: this header block and the footer never scroll; only the body between them does. */}
      <div data-testid="filter-panel-header" className="shrink-0 px-3 pt-3 max-[599px]:pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 space-y-2 border-b border-line">
        {isPhone && (
          // The grab handle: drag down or tap to close the full-screen sheet.
          <button
            type="button"
            data-testid="filter-sheet-handle"
            aria-label="Close the Filters sheet"
            onClick={closeAndRestore}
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
            {isPhone && (
              // #3126: the 44px Close every phone sheet has; the draggable handle above stays the Filters sheet's own.
              <button
                type="button"
                aria-label="Close"
                data-testid="filter-sheet-close"
                onClick={() => { close(); triggerRef.current?.focus(); }}
                className="min-h-11 min-w-11 -mr-3 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><path d="M3 3l8 8M11 3l-8 8" /></svg>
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
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            aria-activedescendant={activeResultId}
            aria-controls={activeResultId ? `${id}-results` : undefined}
            placeholder={totalFields >= COUNT_PLACEHOLDER_AT ? `Find among ${totalFields} fields or values` : "Search fields and values to filter"}
            aria-label="Search fields and values to filter"
            className="w-full bg-sunken border border-line-strong rounded px-2.5 py-2 pr-12 text-sm text-fg placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
          <kbd aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-fg-secondary border border-line-strong rounded px-1 leading-4 max-[599px]:hidden">Esc</kbd>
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
            full list, with delete, stays in the filter bar's SavedFiltersDropdown. The row hides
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
                        data-saved-id={sf.id}
                        onClick={() => { onLoadSaved(sf); close(); triggerRef.current?.focus(); }}
                        className={`inline-flex items-center justify-center gap-1 max-w-[210px] text-xs rounded-full border ${applied ? "px-2.5" : "px-[1.125rem]"} py-1 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${applied ? "bg-primary-emphasis/10 text-info-on-tint border-info/40 font-semibold" : "text-fg border-line-boundary hover:bg-surface-hover"}`}
                      >
                        {applied && <ActiveMark active testId="saved-filter-mark" />}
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
      <div id={`${id}-results`} data-testid="filter-panel-body" className="flex-1 min-h-24 relative overflow-y-auto px-3 py-2 space-y-2">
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
                  className={`w-full flex items-center justify-between gap-3 px-2 py-2 rounded text-sm text-left text-fg hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING} ${cue(`val:${valueHitKey(h)}`)}`}
                >
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                    <ScopeTag scope={h.scope} />
                    <span className="min-w-[8ch] break-words">{h.fieldName} is <span className="font-semibold">{hl(h.label, valueNeedle)}</span></span>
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
                  className={`w-full flex items-center justify-between gap-3 px-2 py-2 max-[599px]:min-h-11 rounded text-sm text-left transition ${MENU_ITEM_FOCUS_RING} ${cue(`lane:${h.fieldId}`)} ${cur ? "bg-primary-emphasis/10 text-info-on-tint font-semibold" : "text-fg hover:bg-surface-hover"}`}
                >
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                    <ActiveMark active={!!cur} testId="filter-row-mark" />
                    <ScopeTag scope="lane" />
                    <span className="min-w-[8ch] break-words">{hl(h.name, nameNeedle)}</span>
                    <span className="shrink-0 text-xs font-normal text-fg-secondary">{fieldTypeLabel(h.fieldType)}</span>
                    {h.hiddenOnBand && <span className="shrink-0 text-xs font-normal text-fg-secondary">(hidden on band)</span>}
                  </span>
                  <span className={`min-w-[8ch] break-words text-right ${cur ? "" : "text-fg-secondary font-normal"}`}>{cur ?? "Any"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          {activeRows.length > 0 && (
            <div data-testid="filter-panel-active" className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">Active <span className="font-normal normal-case">{activeRows.length}</span></h3>
                {activeRows.length >= ACTIVE_COLLAPSE_AT && (
                  <button type="button" aria-expanded={!foldedActive} onClick={() => setActiveFolded((v) => !v)} className={`text-xs text-fg-secondary hover:text-fg rounded px-1.5 py-0.5 ${MENU_ITEM_FOCUS_RING}`}>
                    {foldedActive ? "Expand" : "Collapse"}
                  </button>
                )}
              </div>
              {foldedActive
                ? <p data-testid="filter-panel-active-summary" className="px-2 py-1 text-sm text-fg-secondary break-words">{activeRows.length} active: {activeRows.slice(0, 3).map((r) => r.label).join(", ")}{activeRows.length > 3 ? ", …" : ""}</p>
                : <ul aria-label="Active filters" className="space-y-0.5">{activeRows.map((row) => renderRow(row, "active"))}</ul>}
            </div>
          )}
          {recentRows.length > 0 && (
            <div data-testid="filter-panel-recent" className="space-y-0.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary px-0.5">Recent</h3>
              <ul aria-label="Recent filters" className="space-y-0.5">
                {recentRows.map(({ e, t }) => (
                  <li key={entryKey(e)}>
                    <button
                      type="button"
                      {...roving(`rec:${entryKey(e)}`)}
                      onClick={() => onChange(applyRecent(filters, e))}
                      className={`w-full flex flex-wrap items-center gap-x-1.5 px-2 py-2 rounded text-sm text-left text-fg hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING}`}
                    >
                      <span className="min-w-0 break-words">{t.field}:</span>
                      <span className="min-w-[8ch] break-words font-semibold">{t.value}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ul aria-label="Filterable fields" className="space-y-0.5">{frontRows.map((row) => renderRow(row, "plain"))}</ul>
          {hasAdvanced && (
            <div data-testid="filter-panel-advanced" className="space-y-0.5">
              <h3 id={`${id}-adv`} className="sticky top-0 z-10 bg-surface">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  aria-controls={`${id}-adv-body`}
                  aria-describedby={advSummary ? `${id}-adv-summary` : undefined}
                  aria-label={advActiveCount > 0 ? `Advanced, ${advActiveCount} active${orApplies ? ", matching any" : ""}` : undefined}
                  onClick={toggleAdvanced}
                  {...roving("adv")}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 max-[599px]:min-h-11 rounded text-xs font-semibold uppercase tracking-wide text-fg-secondary hover:bg-surface-hover ${MENU_ITEM_FOCUS_RING}`}
                >
                  <span>Advanced</span>
                  <span className="flex items-center gap-1.5 font-normal normal-case">
                    {orApplies && <span data-testid="filter-panel-advanced-any">Matching any</span>}
                    {advActiveCount > 0 && <span data-testid="filter-panel-advanced-count" aria-hidden="true" className="bg-primary-emphasis/20 text-info-on-tint px-2 py-0.5 text-xs rounded-full">{advActiveCount} active</span>}
                  </span>
                </button>
              </h3>
              {advSummary && <p id={`${id}-adv-summary`} data-testid="filter-panel-advanced-summary" className="px-2 pb-1 text-sm text-fg-secondary break-words">{advSummary}</p>}
              <div id={`${id}-adv-body`} hidden={!advancedOpen} className="space-y-0.5">
                {advancedOpen && (
                  <>
                    {/* #1309 — how the active filters combine; only meaningful with 2 or more. Search and lane
                        filters always narrow, so they are not counted and the copy says "filters". */}
                    {cardJoinDimensionCount(filters) >= 2 && (
                      <div data-fp-join="" className="flex items-center gap-2 px-0.5 py-1">
                        <span aria-hidden="true" className="text-xs text-fg-secondary">Match filters with</span>
                        <JoinToggle label="Match filters with" join={filters.cardJoin ?? "and"} onChange={(j) => { const { cardJoin: _drop, ...rest } = filters; onChange(j === "or" ? { ...rest, cardJoin: "or" } : rest); }} />
                      </div>
                    )}
                    {advRestRows.length > 0 && <ul aria-label="Advanced fields" className="space-y-0.5">{advRestRows.map((row) => renderRow(row, "plain"))}</ul>}
                  </>
                )}
              </div>
            </div>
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
                  className={`w-full flex items-center gap-1.5 px-2 py-2 rounded text-sm text-left text-fg hover:bg-surface-hover transition ${MENU_ITEM_FOCUS_RING} ${cue("title")}`}
                >
                  <ScopeTag scope="card" />
                  <span className="min-w-[8ch] break-words">Title contains &ldquo;{result.titleQuery}&rdquo;</span>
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
      <div data-testid="filter-panel-footer" className={`shrink-0 border-t border-line px-3 py-2 ${keyboardUp ? "" : "max-[599px]:pb-[max(0.5rem,env(safe-area-inset-bottom))]"} space-y-2`}>
        <p role="status" data-testid="filter-added-note" className={addedNote ? "text-xs font-medium text-success-on-tint" : "sr-only"}>{addedNote}</p>
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 text-xs text-fg-secondary">{needle && showValues && valueHits[0] ? <>&uarr;&darr; move &middot; &crarr; add {valueHits[0].fieldName}: {valueHits[0].label} &middot; &#8679;&crarr; add and close</> : <>&uarr;&darr; move &middot; &crarr; add &middot; field:value</>}</p>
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
                className="text-xs bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium rounded px-2 py-1 max-[599px]:min-w-11 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface"
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
            <p id={`${id}-save-error`} role="alert" className={saveError ? "text-xs text-danger mt-1" : "sr-only"}>{saveError}</p>
          </div>
        )}
      </div>
      {/* #2748 — the Lane filters popover's host: empty, so React's own children of the panel are never touched. */}
      <div ref={setLaneEditorHost} data-testid="lane-editor-host" />
    </div>
  ) : null;

  const singleKeys = useSingleKeyShortcuts();
  // The bar's visibility no longer tints the button; when filters keep applying behind a hidden bar, say so (#2459).
  const tooltipText = !filterBarShown && activeCount > 0
    ? `${activeCount} filter${activeCount === 1 ? "" : "s"} active (bar hidden)`
    : !singleKeys ? "Filters" : filterBarShown ? "Filters (F hides the filter bar)" : "Filters (F shows the filter bar)";

  return (
    <>
      {/* Tooltip forwards its node to the child's own ref, so the trigger ref could sit on the span; it lives on the button inside it. */}
      <Tooltip content={tooltipText} disabled={open}>
        <span className="inline-flex shrink-0 max-[599px]:flex-auto">
        <button
          ref={triggerRef}
          type="button"
          data-tour-step="filter"
          data-filters-trigger
          data-focus-key="filters"
          aria-pressed={filterBarShown}
          onClick={toggle}
          onKeyDown={onTriggerKeyDown}
          className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 max-[599px]:h-11 max-[599px]:w-full max-[599px]:px-2 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 text-sm rounded border transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${open || activeCount > 0 ? "text-info-on-tint bg-info/10 border-info/40" : "text-fg border-line-strong hover:bg-surface-hover"}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? `${id}-panel` : undefined}
          aria-label={`Filters${activeCount > 0 ? `, ${activeCount} active` : ""}`}
        >
          {/* #3126: on phones a labeled button with no icon, beside Lanes and View; the count badge stays. */}
          {!isPhone && icon}
          <span>Filters</span>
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
      {!isPhone && activeCount > 0 && (resultCount || appliedFilter) && (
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

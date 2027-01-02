import { useState, useRef, useEffect, useCallback, useId, useLayoutEffect, useMemo, type ReactNode } from "react";
import HoverEscape from "../Card/HoverEscape";
import { laneStatusCounts } from "../../utils/laneJump";
import { laneDefaultAssignee, teamRowNames } from "../../utils/swimlaneDefaultTeam";
import { groupLaneCardsByColumn, NO_CARDS } from "../../utils/cardsByCell";
import SeparatorPlus from "./SeparatorPlus";
import CommitmentBar from "./CommitmentBar";
import type { BoardColor } from "../../utils/boardColors";
import { useInlineEditEscape } from "../../hooks/useInlineEditEscape";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Card, CardDensity, Column, CustomFieldDefinition, EffectiveBoardMember, Swimlane, SwimlaneCustomFieldDefinition } from "../../types";
import { getSwimlaneHealthHistory, patchSwimlane, setSwimlaneHealthStatus, updateSwimlane } from "../../api/boards";
import HealthStatusControl from "../Common/HealthStatusControl";
import type { HealthStatus } from "../../constants/healthStatus";
import { laneHealthAuto, laneHealthDetail, laneHealthFields } from "../../utils/healthStatus";
import BoardCell from "./BoardCell";
import type { CardMenuAnchor } from "../Card/CardContextMenu";
import { inProgressChip } from "../../utils/childrenMode";
import OverflowMenu from "../Layout/OverflowMenu";
import EditSwimlaneModal from "./EditSwimlaneModal";
import CustomFieldValueDisplay from "../Card/CustomFieldValueDisplay";
import { STATUS_LABEL, STATUS_SQUARE_CLASS, cardBoardStatus, type CardBoardStatus } from "../../constants/laneStatus";
import { cellKey } from "../../gridOverlays/types";
import type { GridOverlayCellState } from "../../gridOverlays/slot";
import type { LimitFlags } from "../../utils/placementLimits";
import { cellOverId, forecastKey, type DropForecast } from "../../utils/dropForecast";
import type { CellDrag } from "./BoardCell";
import { isImeComposing } from "../../utils/imeComposition";
import { laneRollup } from "../../utils/laneRollup";
import SwimlaneValues, { type BandComputedValues } from "./SwimlaneValues";
import { splitCellBySubColumn, stageSubColumns } from "../../utils/stages";
import { loadLaneDetailsOpen, saveLaneDetailsOpen } from "../../utils/laneDetailsOpen";
import { BAND_DEFAULT_COUNT, DEFAULT_LANE_DETAILS_CAP, laneBandLimit, laneHasOwnFieldOrder, laneTierFields, type LaneBandField } from "../../utils/laneBand";
import { LaneTierDetails } from "./LaneFieldGrid";
import SwimlaneLimitStat from "./SwimlaneLimitStat";
import ActiveUnderline from "../Common/ActiveUnderline";
import { BAND_MAX_WIDTH, boardGridTemplate, clampColumnWidth, columnResizePreview, commitPreview, frameCoalesced, laneHeightPreview, measureTrackLeftOf, resizedColumnWidth, startInsertGesture, useGestureAbort, SEPARATOR_FOCUS_CLASS, type InsertSpot } from "./boardGrid";
import { GripIcon } from "../Layout/shellIcons";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

/** What a band tells the lane sort it draws (#2714), so the sorted value is shown once. */
export interface LaneBandReport {
  fieldIds: ReadonlySet<number>;
  wipShown: boolean;
  collapsed: boolean;
  valueKeysShown: ReadonlySet<string>;
  healthWordShown: boolean;
}

interface Props {
  swimlane: Swimlane;
  /** #2698 — the lane sort's band slot (sorted value, Pinned tag, pin button); only while a sort is on. #2714: a function gets what the band already shows, so the sorted value is never drawn twice. */
  sortBand?: ReactNode | ((band: LaneBandReport) => ReactNode);
  /** Live lane order (#2700): the lane just moved, so its band carries the selection outline for 6 seconds. */
  outlined?: boolean;
  /**
   * Manual reorder from the handle (#2701): its keys, a press (the "Lanes are
   * sorted" prompt while a sort is on, where the lane does not drag), and
   * whether this lane is picked up with Space.
   */
  reorder?: {
    sorted: boolean;
    /** My view is on (#2705): every role gets the handle, and a move saves only their own order. */
    own?: boolean;
    /** <kbd>P</kbd> pins on this handle: a sort is on. */
    pinKey?: boolean;
    picked: boolean;
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
    onPress: (anchor: HTMLElement) => void;
    /** Focus left the handle: cancels a keyboard pick-up (#2701). */
    onBlur?: () => void;
  };
  /** #2245: the board's auto health is on, so the lane shows its computed status. */
  healthAutoEnabled?: boolean;
  columns: Column[];
  cards: Card[];
  boardId: number;
  isAdmin: boolean;
  /** #2439 — `Board.lane_details_cap`, for `resolveLaneTiers`. */
  laneDetailsCap?: number;
  /** #1456 — `Board.per_swimlane_field_order`: lane details and Edit swimlane use the lane's own field order. */
  perSwimlaneFieldOrder?: boolean;
  /** #2663 — Band fields this screen shows (`useBoardViewWidthVar`). Omitted: the default two. */
  bandSlots?: number;
  canEdit: boolean;
  /** Passed through to BoardCell (#3089). */
  canModifyOthers?: boolean;
  closeEditorOnEnter: boolean;
  collapsedColumnIds: Set<number>;
  hiddenColumnIds?: Set<number>;
  filteredCardIds: Set<number> | null;
  /**
   * #2324 — filters or a Show chip match no card on the board: the lane shrinks
   * to its band, reading "No matching cards", with no cells or resize handle.
   */
  noMatch?: boolean;
  selectedCardIds: Set<number>;
  highlightedCardId?: number | null;
  /** The card open in the card detail sheet, if any (#1914). */
  currentCardId?: number | null;
  onToggleCardSelection: (cardId: number) => void;
  /** Card context menu (#2059), passed through to each BoardCell. */
  onOpenCardMenu?: (card: Card, anchor: CardMenuAnchor) => void;
  contextTargetCardId?: number | null;
  /** View menu "Show sub-columns" (#2278), passed to every cell. */
  showSubColumns?: boolean;
  onCardClick: (card: Card, opts?: { peek?: boolean }) => void;
  onCardAdded: (card: Card) => void;
  onSwimlaneUpdated: (swimlane: Swimlane) => void;
  onSwimlaneDeleted: (swimlaneId: number) => void;
  /** Controlled collapsed state — driven by useViewPrefs.collapsedSwimlaneIds. */
  collapsed: boolean;
  onToggleCollapse: () => void;
  onFocus: (id: number) => void;
  /** Called when the user exits focus mode via the crosshair toggle. */
  onExitFocus: () => void;
  /**
   * The Children lane action (#2370 way in 1), on a board where cards can have children: for everyone, it
   * opens Children mode at this lane. `inProgress` is the server's count, null until it lands.
   */
  childrenAction?: { inProgress: number | null; onOpen: () => void };
  /** True when this swimlane is currently the active focus target. */
  isFocused: boolean;
  /** The pointer is on this lane; pass stable callbacks, the leave one also runs when the row unmounts. */
  onHoverEnter?: (swimlaneId: number) => void;
  onHoverLeave?: (swimlaneId: number) => void;
  /** The board's shared `grid-template-columns` (#2300, `boardGrid.ts`). Omitted
   *  (tests, isolated renders): built from `columns` with every track a normal column. */
  gridTemplate?: string;
  /** Saved per-column widths (px, `viewPrefs.columnWidths`); the lane separators' drag starts from these. */
  colWidths?: Map<number, number>;
  /** Resize a column from a lane separator drag. Omitted: lane separators only insert. */
  setColumnWidth?: (colId: number, width: number) => void;
  onInsertColumn?: (colId: number, spot: InsertSpot) => void;
  /** Which column separator index (0-based from left) is currently hovered — for full-height highlight. */
  hoveredSepIndex?: number | null;
  onSepHoverChange?: (idx: number | null) => void;
  /**
   * #2931 — index of the separator left of the commitment column (the column's index in
   * `columns`), or null for none (unset, stale, done, or the column is hidden). A number, not
   * the column, so the row's props stay referentially stable.
   */
  commitmentSepIndex?: number | null;
  minHeight?: number;
  setSwimlaneHeight?: (h: number) => void;
  density?: CardDensity;
  userTimezone?: string;
  /** #445: the viewer, for the checklist mine suffix on the card face. */
  currentUserId?: number;
  userDateFormat?: string;
  compact?: boolean;
  staleness_threshold_days?: number;
  stale_warning_pct?: number;
  /**
   * Card-level definitions (#371) — passed straight through to
   * BoardCell/CardItem. NOT the row's own fields; see
   * `swimlaneFieldDefinitions` below.
   */
  customFieldDefinitions?: CustomFieldDefinition[];
  /**
   * Row-level definitions (#1140) — consumed here, never forwarded to
   * BoardCell. Kept distinct from `customFieldDefinitions` above because the
   * two are independent schemas with independent id spaces, and conflating
   * them would render card fields on a row or vice versa.
   */
  swimlaneFieldDefinitions?: SwimlaneCustomFieldDefinition[];
  /**
   * #1418 — the board's `show_row_chip_field_names` is off: pinned row chips
   * show values without their `{name}:` label. Board-level admin setting, not
   * a per-viewer preference. The field grid always lists names.
   */
  hideRowChipFieldNames?: boolean;
  /** Admin-only shortcut from the open field grid to Board settings -> Swimlane
   *  fields (#1458). BoardView omits it when there is no order to edit. */
  onEditFieldOrder?: (laneId: number) => void;
  /** #3026 — Add swimlane above / below in the admin lane menu. Omitted (phone, matrix, read-only): no items. */
  onInsertSwimlane?: (where: "above" | "below") => void;
  /** "Manage swimlane fields" in the tiered details footer (#2439): admin-only, no field-count gate. */
  onManageSwimlaneFields?: () => void;
  onCardUpdated?: (card: Card) => void;
  /**
   * Grid-overlay shading for this row's cells (#1147), keyed by
   * `cellKey(columnId, swimlaneId)`. Undefined when no overlay is active. The map is
   * built once per board render, so the per-cell objects handed to `BoardCell` keep a
   * stable identity for as long as the map does.
   */
  overlayCells?: Map<string, GridOverlayCellState>;
  /** The active overlay's label, for cell screen-reader text. */
  overlayLabel?: string;
  /**
   * The board's enforce_* flags (#1150): what a row with
   * `limit_enforcement: null` inherits, for its header glyph and the Edit
   * Swimlane modal's enforcement choice. Omitted, the row reads as unenforced.
   */
  limitFlags?: LimitFlags;
  /** Board members, for Edit swimlane's Default team (#2211). */
  members?: EffectiveBoardMember[];
  /** Colors in use on the board, for the edit modal's custom color popover (#2098). */
  boardColors?: BoardColor[];
  /** The board's `show_wip_at_limit` (#973): whether the "at limit" state shows. */
  showWipAtLimit?: boolean;
  /**
   * The drop forecast (#2930): the strictest limit each drawn cell would trip
   * for the card in hand, computed once per drag start in BoardView. Each cell
   * gets only its own entry, for both the ambient mark and the hover verdict
   * (#1150), and never computes a verdict itself. Absent or empty: no marks.
   */
  dropForecast?: DropForecast;
  /** The drag in progress (#2945), stable for the whole drag; null when none. Handed to each cell as-is. */
  drag?: CellDrag | null;
  /** The droppable id under the pointer during a card drag (#2945); each cell gets it only when it is that cell's. */
  dragOverId?: string | null;
  /** Lane drag (#2885): set on the dragged lane only; draws its old-slot outline and "Was 3rd" chip. */
  laneDragCue?: { was: string };
  /** Entry criteria a dragged card would meet in *column* (#1101); empty for none. */
  getEntryCriteria?: (cardId: number, column: Column) => string[];
  /** #2656: unmet entry-requirement count per card id, for its own column and lane. */
  entryUnmetByCard?: ReadonlyMap<number, number>;
  /** #3174: cards this viewer may not drag. */
  moveRefusedIds?: ReadonlySet<number>;
  /** #970: uids of the board's example cards. */
  exampleCardUids?: ReadonlySet<string>;
  /**
   * The board's swimlane rollup field (#2275, `resolveRollupField`): the card
   * number field the band sums over the lane's open cards. Null or omitted:
   * no rollup in the band.
   */
  rollupField?: CustomFieldDefinition | null;
  /** #1851 — the board's swimlane values, after the rollup; null or absent: none. */
  computedValues?: BandComputedValues | null;
}

const NO_FLAGS: LimitFlags = { enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false };

/**
 * A lane shows its health pill when it has an effective status, or, on an
 * auto-health board (#2245), once it has been computed (an empty lane reads
 * "No open cards" rather than vanishing). Otherwise an admin gets the icon.
 */
function lanePillVisible(lane: Swimlane, autoEnabled: boolean): boolean {
  if (laneHealthFields(lane).effective_health_status !== null) return true;
  return autoEnabled && !!lane.health_computed_at;
}

// The band's lane actions (#2763), as Children mode's REVEAL (#2862): drawn on band hover or keyboard focus anywhere
// in the band, while the lane menu is open (its items take focus in a portal), and always where there is no hover.
// Opacity only, so Tab still reaches them.
// The wrapper span around the menu is not focusable, so it takes the reveal without `focus:opacity-100` (a no-op there).
const LANE_REVEAL_WRAP = "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-has-[[aria-haspopup][aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100";
const LANE_REVEAL = `${LANE_REVEAL_WRAP} focus:opacity-100`;

export default function SwimlaneRow({ swimlane, sortBand, outlined = false, reorder, healthAutoEnabled = false, columns, cards, boardId, isAdmin, laneDetailsCap = DEFAULT_LANE_DETAILS_CAP, perSwimlaneFieldOrder = false, bandSlots = BAND_DEFAULT_COUNT, canEdit, canModifyOthers, closeEditorOnEnter, collapsedColumnIds, hiddenColumnIds, filteredCardIds, noMatch = false, selectedCardIds, highlightedCardId, currentCardId, onToggleCardSelection, onOpenCardMenu, contextTargetCardId, showSubColumns = true, onCardClick, onCardAdded, onSwimlaneUpdated, onSwimlaneDeleted, collapsed, onToggleCollapse, onFocus, onExitFocus, childrenAction, isFocused, onHoverEnter, onHoverLeave, gridTemplate, colWidths, setColumnWidth, onInsertColumn, hoveredSepIndex, onSepHoverChange, commitmentSepIndex = null, minHeight, setSwimlaneHeight, density, userTimezone, currentUserId, userDateFormat, compact, staleness_threshold_days, stale_warning_pct, customFieldDefinitions, swimlaneFieldDefinitions, hideRowChipFieldNames, onEditFieldOrder, onInsertSwimlane, onManageSwimlaneFields, onCardUpdated, overlayCells, overlayLabel, limitFlags = NO_FLAGS, members, boardColors, dropForecast, drag = null, dragOverId = null, laneDragCue, getEntryCriteria, entryUnmetByCard, moveRefusedIds, exampleCardUids, showWipAtLimit = false, rollupField = null, computedValues = null }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // #2926 — the band name always truncates; focus shows it in full (as the column header does).
  const [nameShown, setNameShown] = useState(false);
  const nameTipId = useId();
  const [draft, setDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Focus returns to the opener on Escape/Enter (#2087); a blur-commit never steals focus back.
  const renameTriggerRef = useRef<HTMLButtonElement>(null);
  const focusTriggerRef = useRef(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const heightResizeState = useRef<{ startY: number; startHeight: number } | null>(null);
  // A drag under way (lane height or a cell separator): undone if the lane unmounts mid-drag (#3378).
  const setGestureAbort = useGestureAbort();
  // The Details toggle opens the lane details panel (#2354, #2439, #2926). Remembered per lane on
  // this device, collapsed by default (#2936).
  const [fieldsOpen, setFieldsOpenState] = useState(() => loadLaneDetailsOpen(boardId, swimlane.id));
  const toggleFieldsOpen = () => {
    const next = !fieldsOpen;
    setFieldsOpenState(next);
    saveLaneDetailsOpen(boardId, swimlane.id, next);
  };
  const extraFieldsId = useId();

  // #2439 / #2658: every board renders through the tiers. The band shows its Band fields (as many
  // as `bandSlots` fit, #2663), and "Details opens the Details grid plus Hidden on band
  // (N = details + hidden the viewer may see). A board with no tiers set resolves them by
  // position (`resolveLaneTiers`), so it no longer keeps the pre-#2439 "N fields" grid.
  // Copy link (#2763): the `?focus=<lane id>` link (docs/features/swimlanes.md); `laneLink` would switch a recipient into Children mode, or do nothing on a board without it. The state clears itself so the label does not stick.
  const [copied, setCopied] = useState<null | "ok" | "fail">(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  const copyLaneLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/boards/${boardId}?focus=${swimlane.id}`);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(null), 4000);
  };
  const tiers = laneTierFields(swimlane, swimlaneFieldDefinitions, isAdmin, laneDetailsCap, bandSlots, perSwimlaneFieldOrder);
  // #2211: the lane's default team is the first row behind "+N"; it is not on the band itself.
  const laneDefault = useMemo(() => laneDefaultAssignee(swimlane, members), [swimlane, members]);
  const prevByColumn = useRef<ReturnType<typeof groupLaneCardsByColumn>>(undefined);
  const cardsByColumn = useMemo(() => (prevByColumn.current = groupLaneCardsByColumn(cards, prevByColumn.current)), [cards]);
  const teamNames = useMemo(() => teamRowNames(swimlane, members), [swimlane, members]);
  const teamRows = teamNames.length > 0 ? 1 : 0;
  // #2662: N is the Band fields that did not fit + Details + Hidden; the default-team row is behind
  // the toggle but is not counted.
  const moreCount = tiers.details.length + tiers.hidden.length;
  const bandFields = tiers.band;
  const bandFieldIds = new Set(bandFields.map((f) => f.def.id));
  // #2926 — the band is one fixed-height line, so it can stick under the column headers. #2940: the
  // Band fields (as many as `bandSlots` fit) stay on it as `Label value` pairs that truncate; the ones
  // that did not fit are already first in `tiers.details`, so the Details panel never repeats the rest.

  // Status counts for the band's trailing stats and the collapsed strip's squares.
  const doneColumnIds = new Set(columns.filter((c) => c.is_done).map((c) => c.id));
  const statusOf = (card: Card): CardBoardStatus => cardBoardStatus(card, doneColumnIds.has(card.column));
  // One helper with the Go to lane picker (#2928), so its counts never drift from the band's.
  const { overdue: overdueCount, stale: staleCount } = laneStatusCounts(cards, columns);

  // Row limit state (#1150), from the row's active cards in its counted columns.
  // Null when unset, or calm on a collapsed row (tertiary tier, #2335).
  const limit = laneBandLimit(swimlane, columns, cards, limitFlags, collapsed);
  // Number rollup (#2275); null when the board chose no number field.
  const rollup = laneRollup(swimlane.id, rollupField, columns, cards);
  // #2926 — only a violated limit stays on the band; a calm one is a Details line. The rollup stays on the band (#2940).
  const limitViolated = limit !== null && (limit.reading.state === "overWip" || limit.reading.state === "overWeight");
  const contactShown = isAdmin && !!swimlane.contact_email;
  // The Details toggle shows only when the panel would have something in it; a collapsed lane has none
  // (its open state is kept for when it expands).
  const showFieldToggle = !collapsed && (moreCount > 0 || teamRows > 0 || contactShown || (limit !== null && !limitViolated));
  const detailsOpen = showFieldToggle && fieldsOpen;
  // #1851 — swimlane values may wrap (8 values with +N open), so a band holding them grows past
  // --board-band-h instead of running off the board edge. The Details panel sticks under the band,
  // so it follows the band's measured height rather than the fixed variable. (A lane being dragged is
  // collapsed, so its old-slot outline never meets a wrapped band and needs no measurement, #3226.)
  const hasBandValues = !collapsed && !noMatch && !!computedValues && computedValues.definitions.length > 0;
  // The lane sort's keys for the values the band draws (#2714): a Sum or Card count sort must not repeat one.
  const bandValueKeys = new Set<string>(hasBandValues && computedValues ? computedValues.definitions.flatMap((d) => d.aggregate === "sum" && d.field !== null ? [`sum:${d.field}`] : d.aggregate === "count" && d.field === null ? ["card_count"] : []) : []);
  const [bandEl, setBandEl] = useState<HTMLDivElement | null>(null);
  const [bandHeight, setBandHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!bandEl || !hasBandValues || !detailsOpen || typeof ResizeObserver === "undefined") {
      setBandHeight(null);
      return;
    }
    const measure = () => setBandHeight(bandEl.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bandEl);
    return () => ro.disconnect();
  }, [bandEl, hasBandValues, detailsOpen]);

  const startRenaming = () => {
    setDraft(swimlane.name);
    setRenaming(true);
  };

  // Lane health status (#2243). The set pill (after the name) and the unset
  // icon (right-hand cluster) are different elements, so a save that swaps
  // them hands focus to the new one explicitly, and the announcement lives
  // here because the control that saved may unmount.
  const [healthFocus, setHealthFocus] = useState<"pill" | "icon" | null>(null);
  // Which trigger's popover is open: that trigger stays mounted until it
  // closes, even if a remote swimlane.updated flips the value meanwhile.
  const [healthOpen, setHealthOpen] = useState<"pill" | "icon" | null>(null);
  const onPillOpenChange = useCallback((o: boolean) => setHealthOpen(o ? "pill" : null), []);
  const onIconOpenChange = useCallback((o: boolean) => setHealthOpen(o ? "icon" : null), []);
  // A collapsed lane has no unset icon, so clearing it there hands focus to
  // the name (rename trigger) instead; a ref, read after the next render.
  const focusNameAfterHealthClear = useRef(false);
  useEffect(() => {
    if (!focusNameAfterHealthClear.current) return;
    focusNameAfterHealthClear.current = false;
    renameTriggerRef.current?.focus();
  });
  const [healthAnnouncement, setHealthAnnouncement] = useState("");
  const clearHealthFocus = useCallback(() => setHealthFocus(null), []);
  const saveHealth = useCallback(async (next: HealthStatus | null, note?: string | null) => {
    // Detailed mode passes a note (possibly null): the confirm action is the
    // one writer of a note (#2248). A one-argument call keeps the PATCH.
    const updated = note === undefined
      ? await patchSwimlane(boardId, swimlane.id, { health_status: next })
      : await setSwimlaneHealthStatus(boardId, swimlane.id, { status: next, note });
    onSwimlaneUpdated(updated);
    // The pill and the icon swap only when the pill's visibility changes; on
    // an auto board (#2245) clearing a pin keeps the computed pill.
    const before = lanePillVisible(swimlane, healthAutoEnabled);
    const after = lanePillVisible(updated, healthAutoEnabled);
    if (before !== after) {
      if (after) setHealthFocus("pill");
      else if (collapsed) focusNameAfterHealthClear.current = true;
      else setHealthFocus("icon");
    }
    return { effective_health_status: laneHealthFields(updated).effective_health_status };
  }, [boardId, swimlane, onSwimlaneUpdated, collapsed, healthAutoEnabled]);
  const pillVisible = lanePillVisible(swimlane, healthAutoEnabled);
  const showHealthPill = pillVisible || healthOpen === "pill";
  const showHealthIcon = !collapsed && isAdmin && (!pillVisible || healthOpen === "icon");
  // A row that leaves the board under a still pointer gets no mouseleave (#3658).
  useEffect(() => () => onHoverLeave?.(swimlane.id), [onHoverLeave, swimlane.id]);
  const confirmHealth = useCallback(async (status: HealthStatus, note: string | null) => {
    onSwimlaneUpdated(await setSwimlaneHealthStatus(boardId, swimlane.id, { status, note }));
  }, [boardId, swimlane.id, onSwimlaneUpdated]);
  const fetchHealthHistory = useCallback(
    () => getSwimlaneHealthHistory(boardId, swimlane.id), [boardId, swimlane.id],
  );
  const healthDatePrefs = useMemo(
    () => ({ timezone: userTimezone ?? null, date_format: userDateFormat ?? null }), [userTimezone, userDateFormat],
  );
  const healthFields = { ...laneHealthFields(swimlane), ...laneHealthDetail(swimlane) };
  const healthAuto = laneHealthAuto(swimlane, healthAutoEnabled);

  const commitRename = async (restoreFocus = false) => {
    const trimmed = draft.trim();
    if (restoreFocus) focusTriggerRef.current = true;
    setRenaming(false);
    if (!trimmed || trimmed === swimlane.name) return;
    setRenameError(null);
    try {
      const updated = await updateSwimlane(boardId, swimlane.id, { name: trimmed, color: swimlane.color });
      onSwimlaneUpdated(updated);
    } catch {
      setRenameError("Failed to rename swimlane. Please try again.");
    }
  };

  const cancelRename = () => {
    focusTriggerRef.current = true;
    setRenaming(false);
    setDraft("");
  };

  useEffect(() => {
    if (!renaming && focusTriggerRef.current) {
      focusTriggerRef.current = false;
      renameTriggerRef.current?.focus();
    }
  }, [renaming]);

  // Escape cancels the rename through the stack so it does not also clear the selection (#1860).
  useInlineEditEscape(() => renaming, cancelRename);

  const handleHeightResizeStart = (e: React.MouseEvent) => {
    if (!setSwimlaneHeight) return;
    e.preventDefault();
    e.stopPropagation();
    const startHeight = rowRef.current ? rowRef.current.getBoundingClientRect().height : (minHeight ?? 80);
    heightResizeState.current = { startY: e.clientY, startHeight };
    // Painted straight onto the row once per frame; the prefs state is written once, on release (#3378).
    // A collapsed lane's strip is not painted: React renders no min height on it, so nothing would clear it.
    const preview = laneHeightPreview(collapsed ? null : rowRef.current);
    const paint = frameCoalesced<number>(preview.paint);
    let last: number | null = null;
    const onMove = (ev: MouseEvent) => {
      if (!heightResizeState.current) return;
      last = heightResizeState.current.startHeight + (ev.clientY - heightResizeState.current.startY);
      paint.push(last);
    };
    const detach = () => {
      paint.cancel();
      heightResizeState.current = null;
      setGestureAbort(null);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    const onUp = () => {
      detach();
      const height = last;
      if (height !== null) commitPreview(preview.end, () => setSwimlaneHeight(height));
    };
    setGestureAbort(() => {
      detach();
      preview.end();
    });
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const canReorder = isAdmin || !!reorder?.own;
  const {
    setNodeRef,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: `swim:${swimlane.id}`, disabled: !canReorder || !!reorder?.sorted });

  const color = swimlane.color || "";

  const renderField = ({ def, value }: LaneBandField) => (
    <CustomFieldValueDisplay
      key={def.id}
      definition={def}
      value={value}
      variant="band"
      adminOnly={def.is_admin_only}
      hideName={hideRowChipFieldNames}
      userDateFormat={userDateFormat}
      userTimezone={userTimezone}
      // #2940: inline on the one-line band; a long value truncates, and hovering, tabbing to or tapping it
      // shows the full text (BandFieldReveal, #2943).
      singleLine
    />
  );

  const bandTint = color ? { backgroundColor: `color-mix(in srgb, ${color} 12%, rgb(var(--surface)))`, borderColor: `color-mix(in srgb, ${color} 45%, rgb(var(--border-default)))` } : {};

  return (
    <>
      {laneDragCue && (
        // Old-slot outline (#2885): the lane is faded in place (rows do not shift), so the dashed
        // frame and chip are a zero-height sibling, outside the faded wrapper, over the band's slot.
        <div className="relative h-0 z-[11] pointer-events-none" aria-hidden="true" data-testid="lane-old-slot">
          <div
            className="absolute inset-x-4 top-0.5 h-[var(--board-band-h,38px)] box-border border border-dashed border-line-boundary rounded-lg flex items-center justify-end px-2"
          >
            <span className="text-xs text-fg-secondary bg-canvas rounded px-1.5">{laneDragCue.was}</span>
          </div>
        </div>
      )}
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : 1 }}
        className="relative py-0.5"
        // #2205 — lets the lane-filter notice know which lane holds keyboard focus.
        data-swimlane-id={swimlane.id}
        // #2928 — the lane a Go to lane jump scrolls to (cells also carry data-swimlane-id).
        data-lane-row={swimlane.id}
        // #3630 — a control here that the phone board has no match for hands its focus to the lane.
        data-focus-group={`lane-${swimlane.id}`}
        onMouseEnter={() => onHoverEnter?.(swimlane.id)}
        onMouseLeave={() => onHoverLeave?.(swimlane.id)}
      >
        {/* Swimlane band (#2271): a full-width header tinted with the lane color,
            aligned to the grid (the 16px margins are the first and last gutters).
            #2926: one line of fixed height (--board-band-h, never wraps; #1851: a band showing swimlane values
            grows when they wrap, see hasBandValues), sticky under the column
            headers (top = --board-header-h - 1px) until the next lane's band pushes it off: the lane
            wrapper is its containing block, so bands never stack (the open Details panel sticks right
            under it, #2953), with no scroll listener. Nothing
            between it and the scroller may set overflow, contain or content-visibility. Outside
            the board grid the variable is unset, so `top` is invalid and it does not stick.
            Pinned while the grid scrolls sideways (#2305): `sticky left-4` holds it at
            the left gutter and BAND_MAX_WIDTH caps it to the visible width, so the
            name, fields and the stats at its right stay on screen. When the grid fits
            the window the cap equals the band's own width and nothing moves. The
            cells below are not part of the band, so column alignment is untouched. */}
        <div
          ref={setBandEl}
          className={`group sticky left-4 top-[calc(var(--board-header-h)-1px)] z-[21] focus-within:z-[22] has-[[aria-expanded=true]]:z-[22] mx-4 ${hasBandValues ? "min-h-[var(--board-band-h,38px)] py-1" : "h-[var(--board-band-h,38px)]"} box-border flex flex-nowrap items-center gap-x-3 rounded-lg border px-3 ${detailsOpen ? "rounded-b-none" : ""} ${color ? "" : "bg-surface border-line"} ${outlined ? "ring-2 ring-primary-emphasis" : ""}`}
          style={{ maxWidth: BAND_MAX_WIDTH, ...bandTint }}
          data-tour-step="swimlane"
          data-testid="swimlane-band"
          data-lane-outlined={outlined || undefined}
          data-no-pan
          // A double-click on a control inside the band (rename input, chevron, Details, icons) is
          // that control's own gesture, never "open Edit Swimlane".
          onDoubleClick={isAdmin ? (e) => { if (!(e.target as HTMLElement).closest("button, input, a, [role=button]")) setEditing(true); } : undefined}
        >
          {canReorder && (
            // #2701 — the first control in the band, always visible (no hover reveal): 32px, 44px on touch.
            // dnd-kit's attributes are left off: the button is its own name and role, and its keys are ours.
            <button
              type="button"
              {...(reorder?.sorted ? {} : listeners)}
              data-lane-handle={swimlane.id}
              aria-label={`Reorder ${swimlane.name}`}
              aria-pressed={reorder?.picked ? true : undefined}
              aria-keyshortcuts={reorder?.sorted ? (singleKeys ? "P" : undefined) : `Alt+ArrowUp Alt+ArrowDown Space${reorder?.pinKey && singleKeys ? " P" : ""}`}
              title={reorder?.sorted ? "Lanes are sorted. Press for options" : "Drag to reorder"}
              onKeyDown={reorder?.onKeyDown}
              onBlur={reorder?.onBlur}
              onClick={(e) => reorder?.onPress(e.currentTarget)}
              className={`inline-flex items-center justify-center w-8 h-8 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 -my-1 shrink-0 rounded select-none text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${reorder?.sorted ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"} ${reorder?.picked ? "bg-surface-hover ring-2 ring-primary-emphasis" : ""}`}
            >
              <GripIcon />
            </button>
          )}
          <button type="button"
            // #2928 — a Go to lane jump (picker, J / K) lands focus here: every band has it, for every role.
            data-lane-jump-target={swimlane.id}
            data-focus-fallback={`lane-${swimlane.id}`}
            onClick={onToggleCollapse}
            className="relative inline-flex items-center justify-center w-6 h-6 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 text-fg-secondary hover:text-fg transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Expand ${swimlane.name}` : `Collapse ${swimlane.name}`}
            title={collapsed ? `Expand ${swimlane.name}` : `Collapse ${swimlane.name}`}
          >
            {/* Points down when expanded; turns 90 degrees to point right when collapsed. */}
            <svg
              className={`w-4 h-4 transition-transform motion-reduce:transition-none ${collapsed ? "-rotate-90" : ""}`}
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
            </svg>
            <ActiveUnderline active={collapsed} placement="below" />
          </button>
          {color && <span aria-hidden="true" data-testid="swimlane-color-square" className="w-3 h-3 rounded-[3px] shrink-0" style={{ backgroundColor: color }} />}

          {renaming ? (
            <input
              ref={inputRef}
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isImeComposing(e)) { e.preventDefault(); void commitRename(true); } // commitRename manages its own error state (renameError) and never rejects
              }}
              onBlur={() => void commitRename()}
              onClick={(e) => e.stopPropagation()}
              className="min-w-0 w-48 text-[17px] font-semibold bg-sunken text-fg border border-primary-emphasis rounded px-1 py-0 outline-none"
            />
          ) : (
            <span className="relative min-w-[min(14ch,100%)] max-w-full flex">
            <span
              // #2663: on a one-line band the name stops at 24rem so a long one cannot push the
              // fields and stats to a second line.
              // #2722: opening the band toggle lifts the cap and wraps, so the full name is readable
              // without hover.
              // #2926: the non-admin name is focusable (tabIndex 0, it opens the name tooltip), so it draws the
              // focus ring; p-0.5 -m-0.5 keeps the ring inside the clip box. The admin rename button has its own.
              // #2940: no max-w-full here. The wrapper is only as wide as the text (the margins cancel the
              // padding), so a 100% cap on this border box left the text 4px short and every short name read
              // "North Ame…". The wrapper's own min-w-0 max-w-full is the cap: when the band runs out of room
              // the wrapper shrinks and this min-w-0 flex item shrinks and truncates with it.
              className={`min-w-0 p-0.5 -m-0.5 text-[15px] leading-5 font-semibold text-fg truncate ${isAdmin ? "" : "rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"}`}
              title={isAdmin ? undefined : swimlane.name}
              data-testid="swimlane-name"
              tabIndex={isAdmin ? undefined : 0}
              onFocus={() => setNameShown(true)}
              onBlur={() => setNameShown(false)}
              aria-describedby={nameShown ? nameTipId : undefined}
            >
              {isAdmin ? (
                // A real button so keyboard users can reach inline rename with Tab + Enter/Space (#1376).
                <button
                  type="button"
                  ref={renameTriggerRef}
                  onFocus={() => setNameShown(true)}
                  onBlur={() => setNameShown(false)}
                  className="block max-w-full text-left font-semibold cursor-text rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis truncate"
                  title={`${swimlane.name} (click to rename)`}
                  onClick={(e) => { e.stopPropagation(); startRenaming(); }}
                >
                  {swimlane.name}
                </button>
              ) : (
                swimlane.name
              )}
            </span>
            {nameShown && <HoverEscape onDismiss={() => setNameShown(false)} />}
            {nameShown && (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the handlers only stop bubbling; the box is not a control
              <span id={nameTipId} role="tooltip" data-testid="swimlane-name-tooltip" className="absolute left-0 top-full mt-1 z-30 w-max max-w-[16rem] rounded-md border border-line bg-surface shadow-lg px-2 py-1 text-xs font-semibold text-fg break-words" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => { e.stopPropagation(); if (e.pointerType === "touch") setNameShown(false); }} onDoubleClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()}>{swimlane.name}</span>
            )}
            </span>
          )}

          {/* Health status (#2243), after the name. Collapsed: shape only. The stop on
              double-click is required: the band's double-click opens the edit modal for
              admins, and the portaled popover's events bubble through React to it. */}
          {showHealthPill && (
            <span className="shrink-0 inline-flex" onDoubleClick={(e) => e.stopPropagation()}>
              <HealthStatusControl
                entityKind="swimlane"
                mode="detailed"
                entityName={swimlane.name}
                focusKey={`lane-health-${swimlane.id}`}
                parentName={null}
                canEdit={isAdmin}
                scope="lane"
                shapeOnly={collapsed}
                collapseLabel={!collapsed}
                onSave={saveHealth}
                onConfirm={confirmHealth}
                fetchHistory={fetchHealthHistory}
                datePrefs={healthDatePrefs}
                onAnnounce={setHealthAnnouncement}
                autoFocus={healthFocus === "pill"}
                onAutoFocused={clearHealthFocus}
                onOpenChange={onPillOpenChange}
                auto={healthAuto}
                {...healthFields}
              />
            </span>
          )}
          {showHealthIcon && (
            <span className="inline-flex shrink-0" onDoubleClick={(e) => e.stopPropagation()}>
              <HealthStatusControl
                entityKind="swimlane"
                mode="detailed"
                entityName={swimlane.name}
                focusKey={`lane-health-${swimlane.id}`}
                parentName={null}
                canEdit
                trigger="icon"
                onSave={saveHealth}
                onConfirm={confirmHealth}
                fetchHistory={fetchHealthHistory}
                datePrefs={healthDatePrefs}
                onAnnounce={setHealthAnnouncement}
                autoFocus={healthFocus === "icon"}
                onAutoFocused={clearHealthFocus}
                onOpenChange={onIconOpenChange}
                auto={healthAuto}
                {...healthFields}
              />
            </span>
          )}
          {/* Lane actions beside the name (#2353): Focus (everyone) and the admin menu. Hidden
              controls keep their space (opacity, never display:none) so nothing shifts on hover. */}
          <button type="button"
            onClick={() => isFocused ? onExitFocus() : onFocus(swimlane.id)}
            className={`relative inline-flex items-center justify-center min-w-6 min-h-6 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:min-h-11 rounded shrink-0 hover:bg-surface-hover ${LANE_REVEAL} transition-opacity motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${isFocused ? "!opacity-100 text-info" : "text-fg-tertiary hover:text-fg"}`}
            title={isFocused ? "Exit focus" : `Focus on ${swimlane.name}`}
            // Stable label: aria-pressed carries the state, so a swapped name would announce it twice.
            aria-label={`Focus on ${swimlane.name}`}
            aria-pressed={isFocused}
          >
            <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="8" cy="8" r="3" />
              <line x1="8" y1="1" x2="8" y2="4" />
              <line x1="8" y1="12" x2="8" y2="15" />
              <line x1="1" y1="8" x2="4" y2="8" />
              <line x1="12" y1="8" x2="15" y2="8" />
            </svg>
            <ActiveUnderline active={isFocused} placement="below" />
          </button>
          <button
            type="button"
            onClick={() => void copyLaneLink()}
            aria-label={copied === "ok" ? undefined : `Copy link to ${swimlane.name}`}
            data-testid="lane-copy-link"
            className={`inline-flex items-center min-h-6 [@media(pointer:coarse)]:min-h-11 px-1.5 rounded shrink-0 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover ${copied ? "opacity-100" : LANE_REVEAL} transition-opacity motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
          >
            {copied === "ok" ? "Link copied" : "Copy link"}
          </button>
          <span className={(copied === "fail") ? "text-xs text-danger-on-tint" : "sr-only"} role="alert">{(copied === "fail") ? <>Couldn&apos;t copy the link</> : null}</span>
          {childrenAction && (
            // Visible text leads the name (WCAG 2.5.3); the lane name tells the bands' buttons apart.
            <button
              type="button"
              onClick={childrenAction.onOpen}
              aria-label={`Children${childrenAction.inProgress != null ? ` ${inProgressChip(childrenAction.inProgress)}` : ""}, ${swimlane.name}`}
              data-testid="lane-children-action"
              className={`inline-flex items-center gap-1 min-h-6 [@media(pointer:coarse)]:min-h-11 px-1.5 rounded shrink-0 text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover ${LANE_REVEAL} transition-opacity motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
            >
              Children{" "}
              {childrenAction.inProgress != null && (
                <span className="rounded-full bg-surface-active px-1.5 text-xs text-fg">{inProgressChip(childrenAction.inProgress)}</span>
              )}
            </button>
          )}
          {/* The lane menu renders for every role (#2763): Focus and Copy link first, the admin items after.
              Same reveal as the buttons; the open state is held here because a portaled menu breaks focus-within. */}
          <span
            className={`shrink-0 inline-flex ${LANE_REVEAL_WRAP} transition-opacity motion-reduce:transition-none ${menuOpen ? "!opacity-100" : ""}`}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <OverflowMenu
              ariaLabel={`Actions for swimlane "${swimlane.name}"`}
              triggerFocusKey={`lane-${swimlane.id}`}
              triggerClassName={`inline-flex items-center justify-center min-w-6 min-h-6 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:min-h-11 rounded shrink-0 text-fg-tertiary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${menuOpen ? "text-info-on-tint bg-info/10" : ""}`}
              externalOpen={menuOpen}
              onExternalOpenChange={setMenuOpen}
              items={[
                { id: "focus", label: isFocused ? "Exit focus" : "Focus lane", onSelect: () => (isFocused ? onExitFocus() : onFocus(swimlane.id)) },
                { id: "copy-link", label: "Copy link", onSelect: () => void copyLaneLink() },
                ...(isAdmin ? [
                  { id: "edit", label: "Edit swimlane…", separatorBefore: true, onSelect: () => setEditing(true) },
                  ...(onEditFieldOrder ? [{ id: "field-order", label: "Change field order…", onSelect: () => onEditFieldOrder(swimlane.id) }] : []),
                  ...(onInsertSwimlane ? [
                    { id: "add-lane-above", label: "Add swimlane above…", separatorBefore: true, onSelect: () => onInsertSwimlane("above") },
                    { id: "add-lane-below", label: "Add swimlane below…", onSelect: () => onInsertSwimlane("below") },
                  ] : []),
                ] : []),
              ]}
            />
          </span>
          <span role="status" aria-live="polite" className="sr-only">{healthAnnouncement}{copied === "ok" ? `Link to ${swimlane.name} copied` : ""}</span>
          <span className={renameError ? "text-xs text-danger-on-tint" : "sr-only"} role="alert">{renameError}</span>

          {/* #2940 — the Band fields as "Label value" pairs, after the name and health and before Details.
              The same count on every lane (`bandSlots`, #2663). The group takes the free space and clips, so
              a long value truncates and never wraps the one-line band (p-0.5 keeps a link's focus ring
              inside the clip). They stay while the lane is collapsed. */}
          {bandFields.length > 0 && (
            <div className="flex flex-1 basis-0 min-w-24 items-center gap-x-3 p-0.5 -m-0.5 overflow-clip" data-testid="swimlane-band-fields">
              {bandFields.map((bandField) => renderField(bandField))}
            </div>
          )}
          {/* #2926 — Details (canvas Flow-1-Top): a borderless text toggle that opens the panel under the
              band, which holds the Band fields that did not fit, the Details tier fields, the default team, the contact email,
              and a calm limit line. Shown only when there is something to open. */}
          {showFieldToggle && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); toggleFieldsOpen(); }}
              aria-expanded={fieldsOpen}
              aria-controls={fieldsOpen ? extraFieldsId : undefined}
              // Visible text leads the accessible name (WCAG 2.5.3 label-in-name).
              aria-label={fieldsOpen ? `Hide details for ${swimlane.name}` : `Show details for ${swimlane.name}`}
              data-testid="swimlane-fields-toggle"
              className="inline-flex items-center gap-1 min-h-6 [@media(pointer:coarse)]:min-h-11 text-xs font-semibold text-info-on-tint hover:underline shrink-0 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Details
              <svg aria-hidden="true" className={`w-3 h-3 transition-transform motion-reduce:transition-none ${fieldsOpen ? "rotate-180" : ""}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 6l4 4 4-4" /></svg>
            </button>
          )}
          {bandFields.length === 0 && <div className="flex-1 min-w-0" />}

          {/* Trailing stats (tiers: frontend/CLAUDE.md § Swimlane bands, #2335): overdue and
              stale (secondary, omitted at zero), the limit line (#1150; tertiary: a calm one
              folds away when collapsed, an over-limit one never does), then the number rollup
              (#2275). The band ends at the rollup, as in board-dark.png: no card count (#2328).
              Text always carries the state; color only reinforces it. */}
          {typeof sortBand === "function" ? sortBand({ fieldIds: bandFieldIds, wipShown: limitViolated && limit?.reading.metric === "wip", collapsed, valueKeysShown: bandValueKeys, healthWordShown: !collapsed }) : sortBand}
          {noMatch && <span className="text-sm text-fg-tertiary whitespace-nowrap" data-testid="swimlane-no-match">No matching cards</span>}
          {/* board-states.png: the no-match band is the name and "No matching cards" only, so the stats go. */}
          {!noMatch && (
          <div className={`flex flex-nowrap items-center justify-end gap-x-3 text-sm font-semibold ${hasBandValues ? "" : "shrink-0"}`} data-testid="swimlane-band-stats">
            {overdueCount > 0 && <span className="text-danger-on-tint whitespace-nowrap" data-testid="swimlane-overdue-count">{overdueCount} {STATUS_LABEL.overdue}</span>}
            {staleCount > 0 && <span className="text-warning-on-tint whitespace-nowrap" data-testid="swimlane-stale-count">{staleCount} {STATUS_LABEL.stale}</span>}
            {limit !== null && limitViolated && (
              <SwimlaneLimitStat swimlane={swimlane} usage={limit.usage} reading={limit.reading} hard={limit.hard} showAtLimit={showWipAtLimit} />
            )}
            {/* Number rollup (#2275): the board's chosen number field summed over the
                lane's cards not in a done column. Hidden with no (number) field chosen. */}
            {rollup !== null && (
              <span className="text-fg whitespace-nowrap" data-testid="swimlane-rollup" title={`${rollup.fieldName}: total of the cards not in a done column`}>
                {/* The field name for screen readers: a span's aria-label is not announced
                    (generic role), and the visible "$413k open" does not say what it sums. */}
                <span className="sr-only">{rollup.fieldName}: </span>{rollup.text} open
              </span>
            )}
            {/* #1851 — swimlane values go last, after the rollup and outside its slot; they fold
                away on a collapsed lane. The lane fields yield first (K is computed from the width
                the values leave, in BoardView); what still does not fit wraps inside the values
                group (the stats group may shrink to it), and the band grows to hold the lines. */}
            {hasBandValues && computedValues && (
              <SwimlaneValues boardId={boardId} laneId={swimlane.id} laneName={swimlane.name} values={computedValues} />
            )}
          </div>
          )}

        </div>

        {/* #2926 — the Details panel: a sibling of the band inside the lane wrapper, with the band's tint,
            border and width, continuing it. #2953: it sticks directly beneath the band (top = the band's
            top + --board-band-h; the -mt-px overlap is already inside the band's -1px), z-[21] just under
            the open band's z-[22] and above a hovered card (z-20) and the cells, so it drops down from a stuck band instead of
            opening off-screen above the viewport. The lane wrapper is its containing block, so it leaves
            with its band and never stacks over the next lane's band. */}
        {detailsOpen && (
          <div
            id={extraFieldsId}
            data-testid="swimlane-details"
            className={`sticky left-4 top-[calc(var(--board-header-h)-1px+var(--lane-band-h,var(--board-band-h,38px)))] z-[21] max-h-[calc(100dvh-var(--board-header-h)-var(--lane-band-h,var(--board-band-h,38px))-16px)] overflow-y-auto mx-4 -mt-px box-border rounded-b-lg border border-t-0 px-3 py-2 flex flex-col gap-2 ${color ? "" : "bg-surface border-line"}`}
            style={{ maxWidth: BAND_MAX_WIDTH, ...bandTint, ...(bandHeight !== null ? { "--lane-band-h": `${bandHeight}px` } as React.CSSProperties : {}) }}
            data-no-pan
          >
            {teamNames.length > 0 && (
              <p className="w-full text-xs text-fg-secondary" data-testid="lane-default-team-row">
                <span className="font-medium">Default team:</span> {teamNames.join(", ")}
              </p>
            )}
            {contactShown && <span className="text-xs text-fg-secondary min-w-0 break-all" data-testid="swimlane-contact-email">{swimlane.contact_email}</span>}
            {(limit !== null && !limitViolated) && (
              <div className="flex flex-wrap items-center gap-x-3 text-sm font-semibold" data-testid="swimlane-details-stats">
                {limit !== null && !limitViolated && (
                  <SwimlaneLimitStat swimlane={swimlane} usage={limit.usage} reading={limit.reading} hard={limit.hard} showAtLimit={showWipAtLimit} />
                )}
              </div>
            )}
            {/* The aligned field grid (#2354). */}
            <LaneTierDetails id={`${extraFieldsId}-grid`} laneColor={color} tiers={tiers} userDateFormat={userDateFormat} userTimezone={userTimezone} ownOrder={laneHasOwnFieldOrder(swimlane, swimlaneFieldDefinitions, perSwimlaneFieldOrder)} onManage={isAdmin ? onManageSwimlaneFields : undefined} />
          </div>
        )}

        {/* Grid row. Expanded: one cell per column. Collapsed: a strip of count + status
            squares per column, aligned to the same grid. None when nothing matches (#2324). */}
        {!noMatch && (
        <div
          ref={rowRef}
          data-swimlane-grid={collapsed ? "collapsed" : "expanded"}
          className="relative grid"
          style={{ gridTemplateColumns: gridTemplate ?? boardGridTemplate(columns.map(() => "column")), minHeight: collapsed ? undefined : (minHeight ?? undefined) }}
          data-testid={collapsed ? "swimlane-collapsed-strip" : undefined}
        >
        {/* Cells — always iterate columns so collapsed-column stubs stay aligned */}
        {columns.map((col, colIdx) => {
          // One grouping per `cards` list (#2955), so each BoardCell gets the same array reference
          // on every row render and its memo bails out. A per-render filter re-rendered every cell
          // on each drag target change.
          const grouped = cardsByColumn.get(col.id);
          const cellCards = grouped?.inOrder ?? NO_CARDS;
          const cellCount = cellCards.length;
          const sepHighlighted = hoveredSepIndex === colIdx;

          // The sep sits to the LEFT of col[colIdx], so a drag resizes the column to its left:
          //   colIdx === 0  → insert only (nothing to its left since #2271)
          //   colIdx  >  0  → resize columns[colIdx - 1], unless that is a hidden or
          //                   collapsed 40px stub (no width to drag)
          // This mirrors the header, where the ColumnSeparator after col[i] resizes col[i].
          // A drag changes the column's weight in the shared grid template (#2300).
          const prevCol = colIdx > 0 ? columns[colIdx - 1] : null;
          const canResizeSep = !!prevCol && !!setColumnWidth && !hiddenColumnIds?.has(prevCol.id) && !collapsedColumnIds.has(prevCol.id);
          const canInsert = isAdmin && !!onInsertColumn;
          const handleSepMouseDown = (canResizeSep || canInsert)
            ? (e: React.MouseEvent<HTMLDivElement>) => {
                const startWidth = prevCol ? clampColumnWidth(colWidths?.get(prevCol.id)) : 0;
                const measure = canResizeSep ? measureTrackLeftOf(e.currentTarget, colIdx) : null;
                const preview = canResizeSep ? columnResizePreview(e.currentTarget, colIdx, startWidth) : null;
                const spot = { anchor: e.currentTarget, x: e.clientX, y: e.clientY };
                setGestureAbort(startInsertGesture(
                  e,
                  () => { if (canInsert) onInsertColumn!(col.id, spot); },
                  canResizeSep
                    ? {
                        preview: (delta) => preview?.paint(resizedColumnWidth(startWidth, measure, delta)),
                        commit: (delta) => setColumnWidth!(prevCol!.id, resizedColumnWidth(startWidth, measure, delta)),
                        end: () => preview?.end(),
                      }
                    : undefined,
                ));
              }
            : undefined;

          const sep = (
            <div
              key={`sep-${col.id}`}
              className={`relative flex items-stretch select-none ${canResizeSep ? "cursor-col-resize" : canInsert ? "cursor-pointer" : ""} ${SEPARATOR_FOCUS_CLASS}`}
              onMouseEnter={() => onSepHoverChange?.(colIdx)}
              onMouseLeave={() => onSepHoverChange?.(null)}
              onMouseDown={handleSepMouseDown}
            >
              <div className={`w-px self-stretch transition-colors ${sepHighlighted ? "bg-info/50" : "bg-surface-active/70"}`} />
              <div className={`flex-1 transition-colors ${sepHighlighted ? "bg-info/5" : "bg-sunken/70"}`} />
              <div className={`w-px self-stretch transition-colors ${sepHighlighted ? "bg-info/50" : "bg-surface-active/70"}`} />
              {commitmentSepIndex === colIdx && <CommitmentBar />}
              {isAdmin && onInsertColumn && sepHighlighted && (
                // z-[2]: above the commitment bar (z-[1]) at the track's center (#2931).
                <div className="absolute inset-0 z-[2] flex items-center justify-center pointer-events-none">
                  <SeparatorPlus className="text-xs" />
                </div>
              )}
            </div>
          );

          // Hidden by view prefs — show a narrow placeholder to preserve grid alignment
          if (hiddenColumnIds?.has(col.id)) {
            return (
              <div key={col.id} className="contents">
                {sep}
                <div className="w-10 shrink-0 flex items-center justify-center py-1">
                  {cellCount > 0 && (
                    <span className="text-xs text-fg-muted font-medium">{cellCount}</span>
                  )}
                </div>
              </div>
            );
          }

          if (collapsedColumnIds.has(col.id)) {
            // Collapsed column: show per-swimlane card count; pulse if filter matches are hidden here
            const matchCount = filteredCardIds
              ? cellCards.filter((c) => filteredCardIds.has(c.id)).length
              : 0;
            const hasMatch = matchCount > 0;
            return (
              <div key={col.id} className="contents">
                {sep}
                <div data-motion-column={col.id} className={`w-10 shrink-0 flex items-center justify-center py-1${hasMatch ? " animate-pulse motion-reduce:animate-none bg-info/15" : ""}`}>
                  {(hasMatch ? matchCount : cellCount) > 0 && (
                    <span className={`text-xs font-medium ${hasMatch ? "text-info-on-tint" : "text-fg-tertiary"}`}>
                      {hasMatch ? matchCount : cellCount}
                    </span>
                  )}
                </div>
              </div>
            );
          }

          if (collapsed) {
            // Collapsed lane (#2271): a strip cell per column. The card count is always
            // text (an en dash for none); one 10px square per card follows, colored by
            // status. A filter shows only the matching cards, and a match pulses.
            const shown = filteredCardIds ? cellCards.filter((c) => filteredCardIds.has(c.id)) : cellCards;
            const hasMatch = !!filteredCardIds && shown.length > 0;
            // The spoken counts are the band's (every stale card, #3708); each square shows one status.
            const tally = laneStatusCounts(shown, columns);
            // A split stage shows one count and square row per sub-column, with
            // the dashed divider between them (spec § Lanes, Collapsed).
            const subs = showSubColumns ? stageSubColumns(col) : [];
            const groups = subs.length > 0 ? splitCellBySubColumn(shown, col) : [shown];
            const cardsWord = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;
            const summary = shown.length === 0
              ? `${col.name}: no cards`
              : subs.length > 0
                ? `${col.name}: ${groups.map((g, i) => `${subs[i].name} ${cardsWord(g.length)}`).join(", ")}, ${tally.overdue} overdue, ${tally.stale} stale`
                : `${col.name}: ${cardsWord(shown.length)}, ${tally.overdue} overdue, ${tally.stale} stale`;
            return (
              <div key={col.id} className="contents">
                {sep}
                {/* #2411: a split stage gets the expanded cell's equal tracks (BoardCell), and its 6px
                    side inset, so each divider sits at the same x on every lane and under the cell's. */}
                <div
                  data-motion-column={col.id}
                  style={subs.length > 0 ? { gridTemplateColumns: `repeat(${subs.length}, minmax(0, 1fr))` } : undefined}
                  className={`min-w-0 content-center items-center ${subs.length > 0 ? "grid px-1.5" : "flex flex-wrap gap-x-2 gap-y-1 px-3"} rounded-lg bg-canvas py-2.5 min-h-10${hasMatch ? " animate-pulse motion-reduce:animate-none ring-1 ring-inset ring-info/50" : ""}`}
                  data-testid={`swimlane-strip-cell-${col.id}`}
                >
                  <span className="sr-only">{summary}</span>
                  {groups.map((g, i) => (
                    <span
                      key={i}
                      // 9px = the divider's 1px edge plus the artboard's 8px inset; the first track's 6px keeps its count in line with unsplit columns.
                      className={subs.length > 0 ? `relative min-w-0 self-stretch flex flex-wrap content-center items-center gap-x-2 gap-y-1 ${i === 0 ? "pl-1.5 pr-1" : "pl-[9px]"}` : "contents"}
                      data-testid={subs.length > 0 ? `swimlane-strip-sub-${col.id}-${i}` : undefined}
                    >
                      {i > 0 && <span aria-hidden="true" data-testid="swimlane-strip-sub-divider" className="absolute inset-y-0 left-0 border-l border-dashed border-line-boundary" />}
                      {/* Tabular digits and a minimum width start the squares at the same x on every lane; the empty dash stays quiet. */}
                      <span aria-hidden="true" className={`min-w-[14px] text-sm font-semibold tabular-nums ${g.length > 0 ? "text-fg" : "text-fg-tertiary"}`}>{g.length > 0 ? g.length : "–"}</span>
                      {g.length > 0 && (
                        <span aria-hidden="true" className="flex min-w-0 flex-wrap items-center gap-1">
                          {g.map((c) => (
                            <span key={c.id} data-status={statusOf(c)} className={`w-2.5 h-2.5 rounded-[2px] ${STATUS_SQUARE_CLASS[statusOf(c)]}`} />
                          ))}
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            );
          }

          return (
            <div key={col.id} className="contents">
              {sep}
              <BoardCell
                column={col}
                swimlane={swimlane}
                laneDefault={laneDefault}
                cards={grouped?.byPosition ?? NO_CARDS}
                boardId={boardId}
                canEdit={canEdit}
                canModifyOthers={canModifyOthers}
                closeEditorOnEnter={closeEditorOnEnter}
                filteredCardIds={filteredCardIds}
                selectedCardIds={selectedCardIds}
                highlightedCardId={highlightedCardId}
                currentCardId={currentCardId}
                onToggleCardSelection={onToggleCardSelection}
                onOpenCardMenu={onOpenCardMenu}
                contextTargetCardId={contextTargetCardId}
                showSubColumns={showSubColumns}
                onCardClick={onCardClick}
                onCardAdded={onCardAdded}
                density={density}
                userTimezone={userTimezone}
                currentUserId={currentUserId}
                userDateFormat={userDateFormat}
                compact={compact}
                staleness_threshold_days={staleness_threshold_days}
                stale_warning_pct={stale_warning_pct}
                canConfigureColumns={isAdmin}
                customFieldDefinitions={customFieldDefinitions}
                onCardUpdated={onCardUpdated}
                overlayCell={overlayCells?.get(cellKey(col.id, swimlane.id))}
                overlayLabel={overlayLabel}
                forecast={dropForecast?.get(forecastKey(col.id, swimlane.id))}
                drag={drag}
                dragOverId={cellOverId(dragOverId, col.id, swimlane.id)}
                getEntryCriteria={getEntryCriteria}
                entryUnmetByCard={entryUnmetByCard}
                moveRefusedIds={moveRefusedIds}
                exampleCardUids={exampleCardUids}
              />
            </div>
          );
        })}
        {/* Trailing separator to match header's trailing ColumnSeparator */}
        <div className="flex items-stretch">
          <div className="w-px self-stretch bg-surface-active/70" />
          <div className="flex-1 bg-sunken/70" />
          <div className="w-px self-stretch bg-surface-active/70" />
        </div>
        </div>
        )}
        {/* Bottom resize handle — drag to set row min-height */}
        {setSwimlaneHeight && !noMatch && (
          <div
            className="absolute bottom-0 left-0 right-0 h-1.5 cursor-row-resize hover:bg-info/20 transition-colors group/resize"
            onMouseDown={handleHeightResizeStart}
          >
            <div className="absolute bottom-0 left-0 right-0 h-px bg-info/0 group-hover/resize:bg-info/40 transition-colors" />
          </div>
        )}
      </div>

      {isAdmin && editing && (
        <EditSwimlaneModal
          boardId={boardId}
          swimlane={swimlane}
          cardCount={cards.length}
          columns={columns}
          laneCards={cards}
          boardColors={boardColors}
          limitFlags={limitFlags}
          members={members}
          onUpdated={(s) => { onSwimlaneUpdated(s); setEditing(false); }}
          onDeleted={(id) => { onSwimlaneDeleted(id); setEditing(false); }}
          onClose={() => setEditing(false)}
          swimlaneFieldDefinitions={swimlaneFieldDefinitions}
          perSwimlaneFieldOrder={perSwimlaneFieldOrder}
          userDateFormat={userDateFormat}
          userTimezone={userTimezone}
        />
      )}
    </>
  );
}

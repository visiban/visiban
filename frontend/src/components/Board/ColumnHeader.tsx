import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useHoverGrace } from "../../hooks/useHoverGrace";
import { FirstMeetTip } from "./FirstMeetMessage";
import HoverEscape from "../Card/HoverEscape";
import type { BoardColor } from "../../utils/boardColors";
import { useInlineEditEscape } from "../../hooks/useInlineEditEscape";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Card, Column, CustomFieldDefinition, CustomFieldSet, Swimlane } from "../../types";
import { columnEntryUnmetCount, entryHeaderLine } from "../../utils/entryRequirements";
import { ENTRY_MODE_LABEL, MARKER } from "../../utils/entryRequirementsEditor";
import { entryRequirementsSummary } from "../../utils/columnSettings";
import { columnHeaderMarks } from "../../utils/columnHeaderMarks";
import ColumnSettingsDialog, { type ColumnSettingsSection } from "./ColumnSettingsDialog";
import { subColumnCounts } from "../../utils/stages";
import ColumnPolicyPopover from "./ColumnPolicyPopover";
import { anyClassOver, columnPolicy, policyButtonSummary } from "../../utils/columnPolicy";
import { classFieldOf, classLimitRows } from "../../utils/classLimits";
import { updateColumn } from "../../api/boards";
import OverflowMenu, { type OverflowItem } from "../Layout/OverflowMenu";
import { isImeComposing } from "../../utils/imeComposition";
import { columnTintStyle } from "../../utils/colorContrast";
import { useCoarsePointer } from "../../hooks/useCoarsePointer";
import { columnStatSentence, columnTooltipDetail } from "../../utils/columnTooltip";
import { keepInBoardView } from "../../utils/keepInBoardView";
import Tooltip from "../Common/Tooltip";
import { sumWeight } from "../../utils/weight";
import CommitmentGlyph from "./CommitmentGlyph";
import CommitmentPopover from "./CommitmentPopover";
import StalenessPill from "./StalenessPill";
import ColumnStaleCountButton from "./ColumnStaleCountButton";
import { entryUnmetShowLabel } from "../../utils/columnQuickFilter";
import { staleCountLabel, type ColumnStaleCount } from "../../utils/columnStaleCount";
import { activeWipLimit } from "../../utils/wipLimit";
import { LimitMark, WarningIcon, EntryModeGlyph } from "../Common/StatusIcons";

/** #2931 — visually hidden, so the column's name reads "Discovery, commitment point. Cycle time and age start here." */
const COMMITMENT_SR_SUFFIX = ", commitment point. Cycle time and age start here.";

const ADD_ICON = (
  <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
    <path d="M8 3v10M3 8h10" />
  </svg>
);

interface Props {
  /** #3379: the menu's keyboard path for reordering; an end of the board has no item that way. */
  onMoveColumn?: (columnId: number, direction: -1 | 1) => void | Promise<unknown>;
  canMoveLeft?: boolean;
  canMoveRight?: boolean;
  /** "Show sub-columns" (#2278): off, a gated stage is one normal-width column and gets no sub-column count row (#2531). */
  showSubColumns?: boolean;
  /** Colors in use on the board, for the edit modal's custom color popover (#2098). */
  boardColors?: BoardColor[];
  /** This is the board's first not-done column (#2298); shown in its settings. */
  isIntakeColumn?: boolean;
  /** Every board swimlane (hidden included) and field, for the Stage tab (#2278). */
  swimlanes?: Swimlane[];
  customFieldDefinitions?: CustomFieldDefinition[];
  /** #2656: field sets, for the lane scope of the column's entry requirements. */
  customFieldSets?: CustomFieldSet[];
  /** Cards in this column that do not meet its entry requirements (#2656), counted once by BoardView. Omitted: the header counts `cards` itself. */
  entryUnmet?: number;
  column: Column;
  cards: Card[];
  boardId: number;
  isAdmin: boolean;
  /** #3025 — opens the add-column modal at `position` in the column order (this column's index to insert left, index + 1 for right). Admins only: the kebab offers "Insert column left/right" when set. */
  onAddColumnAt?: (position: number) => void;
  /** #3025 — this column's index in `board.columns`; `onAddColumnAt` receives it (left) or it plus one (right). No default: without it the kebab offers neither item, never an insert at a guessed position. */
  columnIndex?: number;
  onColumnUpdated: (column: Column) => void;
  /** #1923: opens Board settings › Rules & limits › Entry requirements with this column selected. Admins only. */
  onOpenEntryRequirements?: (columnId: number) => void;
  onRequestDelete: (column: Column) => void;
  collapsed: boolean;
  hidden?: boolean;
  abbreviation?: string;
  width?: number;
  onToggleCollapse: () => void;
  hardWipEnforced?: boolean;
  /** #1103: the board enforces WIP limits (block or hard); off, class limits say they are only shown. */
  wipEnforced?: boolean;
  /** #1103: `Board.class_of_service_field`; its limits join the Policy button and popover. */
  classOfServiceField?: number | null;
  /** Expanded header ignores it (its count line always shows "n / limit", #2270); the collapsed strip shows a calm "=" cue at the limit (#972). */
  showWipAtLimit?: boolean;
  /**
   * Opens the add-card input in this column (#2270). Omitted when the viewer cannot
   * create cards here, which removes the button rather than disabling it.
   */
  onAddCard?: (swimlaneId?: number) => void;
  /**
   * Lanes the add button can target (#2317). With more than one, the button opens a
   * "which swimlane?" menu and calls `onAddCard(swimlaneId)`; with one or none it
   * calls `onAddCard()` directly.
   */
  addCardLanes?: { id: number; name: string; color: string; collapsed: boolean }[];
  /**
   * #2931 — this column is the board's commitment point (BoardView resolves it from the FULL column
   * list; unset, stale, done or hidden passes false). Draws the start-gate glyph button, which opens
   * the commitment popover, and the sr-only heading suffix.
   */
  isCommitmentPoint?: boolean;
  /** #2931 — `commitmentInProgress`, counted once by BoardView with `inProgressCount`; the popover's "{N} cards" line. */
  commitmentInProgress?: number;
  /** #2931 — opens Board settings › Rules & limits with "Cycle time starts at" highlighted. Admins only (`isAdmin && !demoMode`). */
  onOpenCommitmentSetting?: () => void;
  /** #2913: the board default, for the stale-threshold popover (omitted: no pill), Column settings and Column details. */
  boardStalenessDays?: number;
  /** #3174: this column's stale cards (server `is_stale`); absent when it holds none or is a done column. */
  staleCount?: ColumnStaleCount;
  /** #3174: selecting the stale count shows this column's stale cards at once. */
  onShowColumnStale?: () => void;
  /** #3652: selecting the unmet marker shows this column's unmet cards; again, clears it. */
  onShowColumnUnmet?: () => void;
  /** #3652: this column's unmet-entry filter is on (the marker's pressed state). */
  unmetFilterOn?: boolean;
  /** #3174: `resolveColumnRules` for a non-admin (View › Show column rules, or the board lock). Admins ignore it. */
  showColumnRules?: boolean;
  /** #2913: opens Board settings › Rules & limits at "Stale card threshold". Admins only. */
  onOpenStalenessSetting?: () => void;
  /** #3056: the popover's "Show stale cards": turns the Stale Show chip on. */
  onShowStale?: () => void;
  /** #3201: the visit's first-meet tip, when this is the first header where its concept appears. */
  tip?: { text: string; onDismiss: () => void };
}

export default function ColumnHeader({ boardColors, isIntakeColumn, swimlanes, customFieldDefinitions, customFieldSets, entryUnmet: entryUnmetProp, column, cards, boardId, isAdmin, onAddColumnAt, columnIndex, onColumnUpdated, onOpenEntryRequirements, onRequestDelete, collapsed, hidden, abbreviation, width, onToggleCollapse, hardWipEnforced, wipEnforced = false, classOfServiceField, showWipAtLimit = false, onAddCard, addCardLanes, showSubColumns = true, isCommitmentPoint = false, commitmentInProgress = 0, onOpenCommitmentSetting, boardStalenessDays, onOpenStalenessSetting, onShowStale, tip, staleCount, onShowColumnStale, onShowColumnUnmet, unmetFilterOn = false, showColumnRules = false, onMoveColumn, canMoveLeft = false, canMoveRight = false }: Props) {
  // Which section Column settings opens on, or null when it is closed (#3115: the popover's "Edit policy" opens
  // Entering, the stale pill opens Limits & aging).
  const [editTab, setEditTab] = useState<ColumnSettingsSection | null>(null);
  // Policy popover anchor (#1101), null while closed.
  const [policyRect, setPolicyRect] = useState<DOMRect | null>(null);
  const policyTriggerRef = useRef<HTMLButtonElement>(null);
  // Touch layout (#2843): structure (kebab in the chevron's slot, no Policy button) follows the pointer; sizing uses the variant.
  const coarse = useCoarsePointer();
  const coarseKebabRef = useRef<HTMLDivElement>(null);
  // What the policy popover returns focus to: the Policy button (fine) or the kebab trigger (coarse).
  const policyAnchorRef = useRef<HTMLButtonElement | null>(null);
  const policy = columnPolicy(column);
  // #1103: a column with class limits and no written policy still has a Policy button, for everyone.
  const classRows = useMemo(
    () => classLimitRows(column, classFieldOf({ class_of_service_field: classOfServiceField, custom_field_definitions: customFieldDefinitions }), cards),
    [column, classOfServiceField, customFieldDefinitions, cards],
  );
  const classOver = anyClassOver(classRows);
  const hasPolicy = policy !== null || classRows.length > 0;
  const policySummary = policyButtonSummary(policy, classRows);
  // A policy removed over the socket closes the popover for good: left set,
  // the stale anchor would reopen it (and take focus) the moment a policy is
  // added again. Adjusted during render, so no stale frame is committed.
  if (!hasPolicy && policyRect !== null) setPolicyRect(null);
  const closePolicy = useCallback(() => setPolicyRect(null), []);
  // #2931 — the commitment popover's anchor, null while closed. Cleared during render when the column
  // stops being the commitment point (changed over the socket), like the policy popover above.
  const [commitmentRect, setCommitmentRect] = useState<DOMRect | null>(null);
  const commitmentTriggerRef = useRef<HTMLButtonElement>(null);
  if (!isCommitmentPoint && commitmentRect !== null) setCommitmentRect(null);
  const closeCommitment = useCallback(() => setCommitmentRect(null), []);
  const [renaming, setRenaming] = useState(false);
  // Full name shown (wrapped) while the name has keyboard focus or a tap toggled it: `title` is hover-only (#2646).
  const [nameShown, setNameShown] = useState(false);
  const { cancel: cancelTipHide, later: hideTipLater } = useHoverGrace();
  const [draft, setDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Focus returns to the opener on Escape/Enter (#2087); a blur-commit never steals focus back.
  const renameTriggerRef = useRef<HTMLButtonElement>(null);
  const focusTriggerRef = useRef(false);
  // #3379: dnd-kit's `attributes` are deliberately not spread anywhere. They make the drag dot a focusable
  // "button" with pick-up instructions, and the board has no keyboard drag; the column menu moves it instead.
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: `col:${column.id}`, disabled: !isAdmin });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : undefined };

  const cardCount = cards.length;
  const totalWeight = sumWeight(cards);
  // A limit of 0 is no limit (#3245), the one rule in `activeWipLimit`.
  const hasLimit = activeWipLimit(column.wip_limit) !== null;
  const overWip = hasLimit && cardCount > column.wip_limit!;
  const overWeight = column.weight_limit !== null && totalWeight > column.weight_limit;
  // Over-limit is a warning, not an error (board-redesign.md § Column headers): the accent
  // strip (collapsed header) and the meter and count (expanded) all use the warning tokens.
  // The collapsed strip is the one header that still honors the board's opt-in (#972): exactly at the
  // limit (never over, never weight-over, which keep their warning treatment) it takes a calm,
  // hue-free "=" cue, since the expanded header's n / limit line is not visible here.
  const atWipLimit = showWipAtLimit && hasLimit && cardCount === column.wip_limit && !overWeight;
  // The button's aria-label replaces its content and `title` is not reliably announced, so the
  // limit state is part of the accessible name (#972); the glyphs stay aria-hidden.
  // Entry requirements (#2656): the header's third line and the "N unmet"
  // count, from the board payload. Null / 0 when the column evaluates nothing.
  const entryCtx = useMemo(
    () => ({ customFieldDefinitions: customFieldDefinitions ?? [], customFieldSets }),
    [customFieldDefinitions, customFieldSets],
  );
  const entryLine = useMemo(() => entryHeaderLine(column, swimlanes ?? [], entryCtx), [column, swimlanes, entryCtx]);
  // #3115: Column settings' read-only Requirements summary, in the header's own words.
  const requirementsSummary = entryLine ? entryRequirementsSummary(entryLine) : null;
  // BoardView passes the count it derived once from its per-card map; the
  // fallback evaluates the column's cards for a caller that does not.
  const computedEntryUnmet = useMemo(
    () => (entryLine && entryUnmetProp === undefined ? columnEntryUnmetCount(column, cards, swimlanes ?? [], entryCtx) : 0),
    [entryLine, entryUnmetProp, column, cards, swimlanes, entryCtx],
  );
  const entryUnmet = entryLine ? (entryUnmetProp ?? computedEntryUnmet) : 0;
  // #3174 quiet defaults: admins keep the always-on marker and the threshold pill. Everyone else sees the
  // marker whenever cards in the column fail it ("2 unmet"); the bare rule with nothing unmet, and the pill,
  // only with Show column rules on (their own switch, or the board's lock: `resolveColumnRules`).
  const rulesShown = isAdmin || showColumnRules;
  const marks = columnHeaderMarks(column, { rulesShown, entryUnmet, hasStaleCount: !!staleCount, isCommitmentPoint });
  const entryMarkerShown = marks.entryMarker;
  const staleStateLabel = staleCount ? `, ${staleCountLabel(staleCount)}` : "";
  // #2926: the split stage's sub-column line (none when the board hides sub-columns).
  const subCells = showSubColumns ? subColumnCounts(column, cards) : [];
  // #3174: a header with no sub-column line draws the stale count on a second line (the board row grows to
  // 56px for it, BoardView `headerWithStaleLine`), so a 160px header's name keeps its room. A split stage keeps
  // it on line 1 (that header is wider, and its second line is taken). A coarse pointer has its own line below.
  const staleOnOwnLine = !!staleCount && !coarse && subCells.length === 0;
  // #3659: at a coarse pointer a 160px header has room for the kebab, the name, the count and "+" on line 1 and
  // nothing else: one mark more pushed "+" out of the header. Every mark goes on a 44px second line instead, at
  // every width and in a split stage too (the board row grows for it, BoardView `headerWithTouchLine`).
  const touchLine = coarse && marks.any;
  const entryStateLabel = entryLine
    ? `, entry requirements: ${ENTRY_MODE_LABEL[entryLine.mode]}${entryUnmet > 0 ? `, ${entryUnmet} unmet` : ""}`
    : "";
  const collapsedStateLabel = overWip
    ? `, over WIP limit (${cardCount}/${column.wip_limit})`
    : overWeight
    ? `, over weight limit (${totalWeight}/${column.weight_limit})`
    : atWipLimit
    ? `, at WIP limit (${cardCount}/${column.wip_limit})`
    : "";
  const accentClass = overWip || overWeight ? "border-t-2 border-t-warning-emphasis" : "";
  // Meter fill: proportional to the limit, full at and over it. Never rendered without a limit.
  const meterPct = hasLimit ? Math.min(100, (cardCount / column.wip_limit!) * 100) : 0;
  // #2926 — what the one-line header abbreviates, for the tooltip and the screen-reader sentence. #3174: the
  // entry rule is in both only where the marker is (admin, Show column rules on, or cards failing it).
  const tooltipId = `col-tip-${column.id}`;
  const policyDescId = `col-policy-desc-${column.id}`;
  const columnStats = { name: column.name, cardCount, wipLimit: column.wip_limit, totalWeight, weightLimit: column.weight_limit, hardWip: !!hardWipEnforced, entryText: entryMarkerShown ? entryLine?.text ?? null : null, entryUnmet, entryShowable: !!onShowColumnUnmet && entryUnmet > 0, showsSubColumns: subCells.length > 0, hasChecks: (column.tracks?.length ?? 0) > 0, canRename: isAdmin };
  // #2939 dropped the admin name's native `{name} (click to rename)` title; its cue moves into the tooltip.
  const tooltipLines = columnTooltipDetail(columnStats);
  const tooltipHelpStart = tooltipLines.findIndex((l) => l.kind === "help");
  const tooltipRef = useRef<HTMLDivElement>(null);
  // Before paint, and after every render: the lines can change while the box is open.
  useLayoutEffect(() => {
    if (tooltipRef.current) keepInBoardView(tooltipRef.current);
  });
  const statSentence = columnStatSentence(columnStats);

  // The hover/focus that opened the kebab never gets its mouseleave/blur once the menu unmounts and the edit
  // dialog opens, so the tooltip would stay painted behind it.
  useEffect(() => {
    if (editTab) setNameShown(false);
  }, [editTab]);

  const startRenaming = () => {
    setNameShown(false); // the rename button unmounts while focused, so its onBlur never fires
    setDraft(column.name);
    setRenaming(true);
  };

  const commitRename = async (restoreFocus = false) => {
    const trimmed = draft.trim();
    if (restoreFocus) focusTriggerRef.current = true;
    setRenaming(false);
    if (!trimmed || trimmed === column.name) return;
    setRenameError(null);
    try {
      const updated = await updateColumn(boardId, column.id, { name: trimmed });
      onColumnUpdated(updated);
    } catch {
      setRenameError("Failed to rename column. Please try again.");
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

  // Kebab items are memoized so the OverflowMenu's items-driven effects don't
  // re-fire on every parent render. `column.name` is captured for the delete
  // accessible label so screen readers announce *which* column is being acted on.
  // Memoized: OverflowMenu re-focuses its first item whenever `items` changes identity (#2317).
  // onAddCard is an inline closure upstream, so read it through a ref to keep `laneItems` stable.
  const onAddCardRef = useRef(onAddCard);
  onAddCardRef.current = onAddCard;
  // Same for collapse: onToggleCollapse is an inline closure upstream (#2843).
  const onToggleCollapseRef = useRef(onToggleCollapse);
  onToggleCollapseRef.current = onToggleCollapse;
  // #2957: collapsing unmounts the control that held focus (the chevron, or the touch kebab), which
  // drops focus to body (WCAG 2.4.3). The same instance renders the collapsed strip, so the collapse
  // sets a flag and the effect moves focus to that strip's Expand button once `collapsed` is true.
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const refocusExpandRef = useRef(false);
  const refocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (refocusTimerRef.current) clearTimeout(refocusTimerRef.current); }, []);
  // #2986, the mirror: expanding unmounts the strip's Expand button, so focus returns to the expanded
  // header's control: the collapse chevron (fine pointer) or the column name (coarse, which has no chevron).
  const collapseButtonRef = useRef<HTMLButtonElement>(null);
  const nameSpanRef = useRef<HTMLSpanElement>(null);
  // #3201: the tip lives inside the name's line (DOM order) but hangs below the whole header box.
  const lineRef = useRef<HTMLDivElement>(null);
  const [tipBox, setTipBox] = useState<{ left: number; top: number; width: number } | null>(null);
  const tipShown = !!tip;
  useLayoutEffect(() => {
    const line = lineRef.current;
    const box = line?.parentElement;
    if (!tipShown || !line || !box) { setTipBox(null); return; }
    const l = line.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    setTipBox({ left: b.left - l.left, top: b.bottom - l.top + 4, width: b.width });
  }, [tipShown, column.name]);
  const refocusExpandedRef = useRef(false);
  useEffect(() => {
    if (collapsed && refocusExpandRef.current) expandButtonRef.current?.focus();
    refocusExpandRef.current = false;
    if (!collapsed && refocusExpandedRef.current) {
      (collapseButtonRef.current ?? renameTriggerRef.current ?? nameSpanRef.current)?.focus();
    }
    refocusExpandedRef.current = false;
  }, [collapsed]);
  const expandColumn = () => {
    refocusExpandedRef.current = true;
    onToggleCollapseRef.current();
    // Expires like the collapse flag, so a vetoed toggle cannot make a later expand elsewhere steal focus.
    if (refocusTimerRef.current) clearTimeout(refocusTimerRef.current);
    refocusTimerRef.current = setTimeout(() => { refocusExpandedRef.current = false; }, 1000);
  };
  // The flag expires if the parent never collapses, so a later collapse from elsewhere cannot steal focus.
  const collapseColumnRef = useRef<() => void>(() => {});
  const collapseColumn = () => {
    refocusExpandRef.current = true;
    onToggleCollapseRef.current();
    if (refocusTimerRef.current) clearTimeout(refocusTimerRef.current);
    refocusTimerRef.current = setTimeout(() => { refocusExpandRef.current = false; }, 1000);
  };
  collapseColumnRef.current = collapseColumn;
  // Keyed on lane content, not array identity: a board reload hands down fresh lane objects with
  // the same content, and a new `items` identity would yank focus back to the first menu item.
  const lanesKey = JSON.stringify(addCardLanes ?? []);
  const laneItems = useMemo<OverflowItem[]>(
    () => (addCardLanes ?? []).map((lane, i) => ({
      id: String(lane.id),
      label: lane.collapsed ? `${lane.name} (collapsed)` : lane.name,
      icon: <span className="block mx-auto w-2.5 h-2.5 rounded-full color-dot" style={{ backgroundColor: lane.color }} />,
      separatorBefore: i > 0,
      onSelect: () => onAddCardRef.current?.(lane.id),
    })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lanesKey is the serialized content of addCardLanes
    [lanesKey],
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  // #3379: moving a column moves its DOM node, which can drop focus: put it back on this column's menu.
  const onMoveColumnRef = useRef(onMoveColumn);
  onMoveColumnRef.current = onMoveColumn;
  // #3448: a refused move moves the column twice (optimistic, then the rollback), and either move can drop focus. The
  // refocus stays armed until the reorder settles (a slow refusal lands well past any fixed window), plus a short
  // grace for the rollback render, instead of being spent by the first index change.
  const refocusUntilRef = useRef(0);
  const refocusMenu = () => {
    // Only restore focus that was dropped; never steal it from where the user (or a remote reorder) left it.
    const a = document.activeElement;
    if (a && a !== document.body) return;
    document.querySelector<HTMLElement>(`[data-motion-column="${column.id}"] [data-testid="column-actions"]`)?.focus();
  };
  const refocusMenuRef = useRef(refocusMenu);
  refocusMenuRef.current = refocusMenu;
  useEffect(() => {
    if (Date.now() > refocusUntilRef.current) return;
    refocusMenuRef.current();
  }, [columnIndex, column.id]);
  const moveColumn = (direction: -1 | 1) => {
    refocusUntilRef.current = Number.POSITIVE_INFINITY;
    const settled = () => {
      refocusUntilRef.current = Date.now() + 3000;
      refocusMenuRef.current();
    };
    void Promise.resolve(onMoveColumnRef.current?.(column.id, direction)).then(settled, settled);
  };
  // #3115: the menu is headed by the column's color dot and name.
  const menuHeading = (
    <>
      <span className="w-2.5 h-2.5 rounded-full shrink-0 color-dot" style={{ backgroundColor: column.color }} />
      <span className="min-w-0 break-words">{column.name}</span>
    </>
  );
  const kebabItems = useMemo<OverflowItem[]>(
    () => {
      // #3115: five admin items. The column's rules (policy, stage, entry requirements summary) are sections of the
      // one Column settings dialog; the Policy popover's Edit policy deep-links to its Entering section.
      const adminItems: OverflowItem[] = [
      { id: "rename", label: "Rename", onSelect: startRenaming },
      { id: "settings", label: "Column settings…", onSelect: () => setEditTab("general") },
      // #3379: the keyboard path for reordering (the dot is drag-only).
      ...(onMoveColumn && canMoveLeft ? [{ id: "move-left", label: "Move column left", separatorBefore: true, onSelect: () => moveColumn(-1) }] : []),
      ...(onMoveColumn && canMoveRight ? [{ id: "move-right", label: "Move column right", separatorBefore: !canMoveLeft, onSelect: () => moveColumn(1) }] : []),
      // #3025: a keyboard path to insert a column next to this one (the hover separators are mouse-only).
      ...(onAddColumnAt && columnIndex !== undefined ? [
        { id: "add-column-left", label: "Insert column left", separatorBefore: true, onSelect: () => onAddColumnAt(columnIndex) },
        { id: "add-column-right", label: "Insert column right", onSelect: () => onAddColumnAt(columnIndex + 1) },
      ] : []),
      {
        id: "delete",
        label: "Delete column…",
        danger: true,
        separatorBefore: true,
        onSelect: () => onRequestDelete(column),
      },
      ];
      // #2913 AC-14: a member's column menu holds the read-only details.
      const memberItems: OverflowItem[] = [{ id: "details", label: "Column details", onSelect: () => setDetailsOpen(true) }];
      if (!coarse) return isAdmin ? adminItems : memberItems;
      // Touch (#2843): the Policy button and the collapse chevron leave the row and become items, for every role.
      const head: OverflowItem[] = [
        ...(hasPolicy ? [{
          id: "policy",
          label: classOver ? "Column policy (class over limit)" : "Column policy",
          onSelect: () => {
            // OverflowMenu focuses its trigger before onSelect (#1775); the popover anchors to and returns focus to it.
            const trigger = coarseKebabRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? null;
            policyAnchorRef.current = trigger;
            if (trigger) setPolicyRect(trigger.getBoundingClientRect());
          },
        }] : []),
        { id: "collapse", label: "Collapse column", onSelect: () => collapseColumnRef.current() },
      ];
      const [first, ...rest] = isAdmin ? adminItems : memberItems;
      return [...head, { ...first, separatorBefore: true }, ...rest];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- startRenaming/setEditTab/onRequestDelete's closures are stable; only the fields read by the memoized items are listed
    [column.id, column.name, onRequestDelete, hasPolicy, classOver, onAddColumnAt, columnIndex, coarse, isAdmin, !!onMoveColumn, canMoveLeft, canMoveRight],
  );

  // #2931 — the start-gate glyph button, after the name in the expanded header and in the status-glyph
  // slot of the collapsed one. 24px target (WCAG 2.5.8, like the header's "+"); negative margins keep
  // it from adding height (expanded) or width (collapsed). Collapsed, the w-10 strip clips its overflow, so
  // the target reaches LEFT over the count (pointer-events-none) with the glyph at its right end: the
  // glyph keeps the status glyph's 12px spot and the whole 24px stays inside the strip.
  // The tooltip steps aside while the popover is open.
  const toggleCommitment = (trigger: HTMLElement) => {
    const rect = trigger.getBoundingClientRect();
    setCommitmentRect((prev) => (prev ? null : rect));
  };
  const commitmentButton = (compact: boolean) => (
    <Tooltip content="Commitment point: cycle time and age start here" disabled={commitmentRect !== null}>
      <button
        data-focus-key={`commitment-point-${column.id}`}
        data-focus-group={`column-${column.id}`}
        ref={commitmentTriggerRef}
        type="button"
        aria-label="About the commitment point"
        aria-haspopup="dialog"
        aria-expanded={commitmentRect !== null}
        data-testid="commitment-glyph-button"
        onClick={(e) => {
          e.stopPropagation();
          toggleCommitment(e.currentTarget);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        className={`${compact ? "relative z-[1] -ml-3 justify-end" : "-my-0.5 justify-center [@media(pointer:coarse)]:my-0 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-[26px]"} shrink-0 w-6 h-6 flex items-center rounded text-primary dark:text-primary-emphasis hover:bg-surface-hover transition motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
      >
        <CommitmentGlyph size={compact ? 12 : 14} />
      </button>
    </Tooltip>
  );
  const commitmentPopover = isCommitmentPoint && commitmentRect && (
    <CommitmentPopover
      columnName={column.name}
      inProgress={commitmentInProgress}
      anchorRect={commitmentRect}
      triggerRef={commitmentTriggerRef}
      onDismiss={closeCommitment}
      onChangeSetting={onOpenCommitmentSetting}
    />
  );

  // Hidden by view prefs — render a narrow stub matching hidden cell width
  if (hidden) {
    return (
      <div
        ref={setNodeRef}
        style={style}
        className="w-10 shrink-0 border-r border-line bg-surface/50"
        data-no-pan
        {...listeners}
      />
    );
  }

  if (collapsed) {
    return (
      <>
      {/* No role on the strip (#2839): it holds the admin drag handle above a stretched control, and a
          role="button" container may not hold another (axe `nested-interactive`, WCAG 4.1.2; the card's
          fix is #2560). The Expand control is a real
          <button> stretched over the strip (sibling of the handle, which sits above it), so a click
          anywhere on the strip and Enter/Space on the focused control both expand. The commitment
          glyph button (#2931) sits above it the same way. */}
      <div
        ref={setNodeRef}
        data-motion-column={column.id}
        data-focus-group={`column-${column.id}`}
        style={style}
        // #2926 — the strip fills the fixed-height header row (36px, 56px with a sub-column line; 60/80
        // coarse, 44px more with a touch line), whose content box is only ~27px tall, so everything visible sits on
        // ONE centered line
        // inside the w-10 strip: the dot, the count and at most one status glyph (the warning icon when over, else the entry
        // glyph, else the calm "=" cue). The column name (or its abbreviation), every other state and the
        // expand verb are in the Expand button's title and accessible name, so no value is lost (AC4).
        className={`relative w-10 shrink-0 flex items-center justify-center gap-0.5 pt-[var(--board-header-fold,0px)] border-r border-line bg-surface hover:bg-surface-hover transition motion-reduce:transition-none overflow-hidden ${accentClass}`}
        data-no-pan
        data-testid="collapsed-column-header"
      >
        <button
          type="button"
          ref={expandButtonRef}
          data-focus-fallback={`column-${column.id}`}
          className="absolute inset-0 w-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
          aria-label={`Expand ${column.name}${collapsedStateLabel}${entryMarkerShown ? entryStateLabel : ""}${staleStateLabel}${isCommitmentPoint ? ", commitment point" : ""}`}
          onClick={expandColumn}
          title={`${
            overWip
              ? `Expand "${column.name}" · Over WIP limit (${cardCount}/${column.wip_limit})`
              : overWeight
              ? `Expand "${column.name}" · Over weight limit (${totalWeight}/${column.weight_limit})`
              : atWipLimit
              ? `Expand "${column.name}" · At WIP limit (${cardCount}/${column.wip_limit})`
              : `Expand "${column.name}"`
          }${abbreviation ? ` (${abbreviation})` : ""}${
            entryMarkerShown && entryLine ? ` · Entry requirements: ${ENTRY_MODE_LABEL[entryLine.mode]}${entryUnmet > 0 ? `, ${entryUnmet} unmet` : ""}` : ""
          }${staleCount ? ` · ${staleCountLabel(staleCount)}` : ""}`}
        />
        {/* Color dot is the drag handle — same pattern as expanded header */}
        <span
          className={`color-dot w-2.5 h-2.5 rounded-full shrink-0 ${isAdmin ? "relative z-[1] cursor-grab active:cursor-grabbing" : ""}`}
          style={{ backgroundColor: column.color }}
          title={isAdmin ? "Drag to reorder" : undefined}
          aria-hidden="true"
          data-column-drag-handle
          {...(isAdmin ? listeners : {})}
        />
        <span
          className={`text-xs leading-4 tabular-nums pointer-events-none ${
            overWip || overWeight
              ? "text-warning-on-tint font-semibold"
              : atWipLimit
              ? "text-fg font-semibold"
              : "text-fg-secondary font-medium"
          }`}
          data-testid="collapsed-column-count"
          data-at-limit={atWipLimit ? "true" : undefined}
        >
          {cardCount}
        </span>
        {/* #2931 — the commitment column's glyph button takes the status-glyph slot; the state it displaces
            stays in the Expand button's name and title. */}
        {isCommitmentPoint ? (
          commitmentButton(true)
        ) : overWip || overWeight ? (
          <span aria-hidden="true" className="text-warning-on-tint pointer-events-none"><WarningIcon size={12} /></span>
        ) : entryMarkerShown && entryLine ? (
          <span aria-hidden="true" data-testid="collapsed-entry-glyph" data-entry-mode={entryLine.mode} className={`text-xs leading-4 pointer-events-none ${entryLine.mode === "hard" ? "text-danger" : "text-warning-on-tint"}`}><EntryModeGlyph mode={entryLine.mode} size={12} /></span>
        ) : atWipLimit ? (
          <span aria-hidden="true" data-testid="collapsed-at-limit-glyph" className="text-xs leading-4 text-fg-secondary pointer-events-none">=</span>
        ) : staleCount ? (
          // #3174: the stale count takes the one glyph slot only when no WIP or entry glyph needs it (a
          // refusal first); it is always in the Expand button's name.
          <span aria-hidden="true" data-testid="collapsed-stale-count" className="text-xs leading-4 font-semibold tabular-nums text-warning-on-tint pointer-events-none">{staleCount.total}</span>
        ) : null}
      </div>
      {commitmentPopover}
      </>
    );
  }

  // The header's marks, drawn on line 1 or, at a coarse pointer, on the touch line (#3659).
  const staleButton = staleCount && <ColumnStaleCountButton columnName={column.name} count={staleCount} onShow={onShowColumnStale} />;
  const stalePill = marks.stalePill && boardStalenessDays !== undefined && (
    <StalenessPill
      focusGroup={`column-${column.id}`}
      columnName={column.name}
      days={column.staleness_source === "never" ? null : column.effective_staleness_threshold_days ?? null}
      boardDays={boardStalenessDays}
      isAdmin={isAdmin}
      onChangeColumn={isAdmin ? () => setEditTab("limits") : undefined}
      onEditAll={onOpenStalenessSetting}
      onShowStale={onShowStale}
      cardCount={cardCount}
      staleCount={column.staleness_source === "column" ? staleCount?.total ?? 0 : undefined}
      staleShown={staleCount?.shown}
    />
  );
  const entryMark = entryMarkerShown && entryLine && (() => {
    const cls = `relative w-4 h-4 rounded-full flex items-center justify-center text-[9px] leading-none shrink-0 ${MARKER[entryLine.mode].cls} ${entryUnmet > 0 ? "ring-1 ring-warning-emphasis" : ""}`;
    const mark = (
      <>
        <EntryModeGlyph mode={entryLine.mode} size={12} />
        {entryUnmet > 0 && (
          <span aria-hidden="true" data-testid="column-entry-unmet" className="absolute -top-1.5 -right-2 min-w-3.5 h-3.5 px-0.5 rounded-full bg-surface text-xs font-semibold leading-[14px] text-center text-warning-on-tint ring-1 ring-warning-emphasis">{entryUnmet}</span>
        )}
      </>
    );
    // #3652: with cards to show, the mark is a button. With a mouse it is the 16px mark itself, so the name keeps
    // its room. On the touch line the mark keeps its size inside a 44px box, button or not, so it does not move
    // when the last unmet card is fixed.
    const markClass = touchLine ? "ml-auto shrink-0 w-11 h-11 flex items-center justify-center rounded" : cls;
    const drawn = touchLine ? <span className={cls}>{mark}</span> : mark;
    return entryUnmet > 0 && onShowColumnUnmet ? (
      <button
        type="button"
        data-testid="column-entry-line"
        data-entry-mode={entryLine.mode}
        data-focus-key={`column-entry-${column.id}`}
        data-focus-group={`column-${column.id}`}
        aria-label={entryUnmetShowLabel(column.name, entryUnmet)}
        aria-pressed={unmetFilterOn}
        onClick={(e) => { e.stopPropagation(); onShowColumnUnmet(); }}
        onDoubleClick={(e) => e.stopPropagation()}
        className={`${markClass} cursor-pointer ${touchLine ? "focus:ring-inset" : "hover:ring-2 hover:ring-warning-emphasis"} focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
      >
        {drawn}
      </button>
    ) : (
      <span aria-hidden="true" data-testid="column-entry-line" data-entry-mode={entryLine.mode} className={markClass}>{drawn}</span>
    );
  })();

  return (
    <>
      <div
        ref={setNodeRef}
        data-motion-column={column.id}
        data-focus-group={`column-${column.id}`}
        style={{ ...style, ...columnTintStyle(column.color), ...(width != null ? { width } : {}) }}
        // A tinted panel (#2270): bg-surface / border-line are the fallback when the color is not a hex.
        // pl-11 under a coarse pointer: the collapse chevron's 44px touch target lives in this padding (#2713).
        // #2926 — always compact: it fills the fixed-height header row (36px, 56px with a sub-column line),
        // so it stretches (no self-start) and centers its lines; nothing in it may wrap. The fold (#3659) is the part
        // of the row that scrolls away on a phone held sideways: every header keeps its lines out of it.
        className="relative min-w-0 box-border [container-type:inline-size] px-2.5 pt-[var(--board-header-fold,0px)] [@media(pointer:coarse)]:pl-11 bg-surface border border-line rounded-lg group/col transition motion-reduce:transition-none flex flex-col justify-center"
        data-no-pan
        // #975: the tour's Column menu step spotlights the whole header, which holds the ⋮ both where a mouse reveals
        // it on hover (end of the name) and where a touch screen draws it (the left padding, outside the name line).
        data-tour-step="column-menu"
        onDoubleClick={isAdmin ? () => setEditTab("general") : undefined}
      >
        {/* Line 1 (#2926): collapse toggle, color dot, name, stats, policy, add card, kebab. Hovering it, or
            focusing the name, shows the tooltip with everything the line abbreviates. */}
        <div
          className={`relative h-5 [@media(pointer:coarse)]:h-11 flex items-center gap-1.5 [@media(pointer:coarse)]:gap-1 min-w-0 ${onAddCard ? "[@media(pointer:coarse)]:-mr-2.5" : ""}`}
          data-testid="column-header-line"
          ref={lineRef}
          onMouseEnter={() => { cancelTipHide(); setNameShown(true); }}
          // #3452: late, so the pointer can cross the gap onto the tooltip (a child of this line).
          onMouseLeave={() => hideTipLater(() => setNameShown(false))}
          // Pressing a control on the line ends the tooltip, so it never holds Escape over that control's menu (#3155).
          onClickCapture={(e) => { if ((e.target as Element).closest("button")) setNameShown(false); }}
        >
          {coarse ? (
            // Touch (#2843): the kebab takes the chevron's 44x44 slot in the header's left padding (#2713 geometry).
            // The box is the hit area, never a pseudo-element past the header. Always visible: no opacity reveal.
            <div
              ref={coarseKebabRef}
              role="presentation"
              data-testid="column-kebab-coarse"
              data-has-policy={hasPolicy || undefined}
              className="absolute -left-11 top-1/2 -translate-y-1/2 w-11 h-11"
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <OverflowMenu
                items={kebabItems}
                ariaLabel={`Actions for column "${column.name}"`}
                heading={menuHeading}
                triggerTestId="column-actions"
                triggerFocusKey={`column-${column.id}`}
                triggerDescribedBy={hasPolicy ? policyDescId : undefined}
                triggerClassName="w-11 h-11 flex items-center justify-center gap-0.5 rounded text-fg-secondary hover:text-fg aria-expanded:text-info-on-tint aria-expanded:bg-info/10 transition focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
                triggerIcon={
                  <>
                    {hasPolicy && classOver && <WarningIcon size={12} className="text-warning-on-tint" />}
                    {hasPolicy && !classOver && (
                      <svg aria-hidden="true" className="w-3 h-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="2.5" width="10" height="12" rx="1.5" />
                        <path d="M6 2.5V1.75h4v.75M5.75 7h4.5M5.75 9.5h4.5M5.75 12h2.5" />
                      </svg>
                    )}
                    <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                      <circle cx="12" cy="5" r="1.75" />
                      <circle cx="12" cy="12" r="1.75" />
                      <circle cx="12" cy="19" r="1.75" />
                    </svg>
                  </>
                }
              />
            </div>
          ) : (
          <button type="button"
            ref={collapseButtonRef}
            onClick={(e) => { e.stopPropagation(); collapseColumn(); }}
            // Hidden at rest like the reference (#2389): opacity, never display:none, so Tab still reaches it and it stays
            // in the a11y tree. Hover, focus and a no-hover device reveal it (frontend/CLAUDE.md § Column headers).
            // Absolute, in the header's left padding (#2450): it reserves no width, so the name keeps the room the
            // reference gives it and hover does not reflow the row. Under a coarse pointer the button itself is a
            // 44x44 box in the header's 44px left padding (#2713), the glyph kept at its fine-pointer offset from
            // the dot. Never a pseudo-element that reaches past the header: that covered the column separator, so
            // a tap meant to insert or resize a column collapsed the next one.
            className="absolute -left-2.5 top-1/2 -translate-y-1/2 flex [@media(pointer:coarse)]:-left-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:justify-end [@media(pointer:coarse)]:pr-[3px] text-fg-secondary hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded opacity-0 group-hover/col:opacity-100 group-focus-within/col:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
            // Names the column it acts on (#2646): a screen-reader user hears one "Collapse column" per column otherwise.
            title={`Collapse column ${column.name}`}
            aria-label={`Collapse column ${column.name}`}
          >
            {/* An SVG, not the ◀ glyph: the glyph's width depends on the font that resolves it and overlapped the dot. 7x8px, clear of the dot at 0 + 7px, 3px short of the 10px padding. */}
            <svg aria-hidden="true" width="7" height="8" viewBox="0 0 7 8" fill="currentColor"><path d="M7 0 0 4l7 4z" /></svg>
          </button>
          )}
          {coarse && hasPolicy && (
            <span id={policyDescId} className="sr-only">{`Column policy: ${policySummary}`}</span>
          )}
          <span
            className={`color-dot relative z-[1] w-2.5 h-2.5 rounded-full shrink-0 ${isAdmin ? "cursor-grab active:cursor-grabbing" : ""}`}
            style={{ backgroundColor: column.color }}
            title={isAdmin ? "Drag to reorder" : undefined}
            aria-hidden="true"
            {...(isAdmin ? listeners : {})}
          />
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
              className="flex-1 min-w-0 h-5 text-[13px] font-semibold bg-sunken text-fg border border-primary-emphasis rounded px-1 py-0 outline-none"
            />
          ) : (
            isAdmin ? (
              // A real button so keyboard users can reach inline rename with Tab + Enter/Space (#1376).
              <button
                type="button"
                ref={renameTriggerRef}
                data-testid="column-name"
                className="flex-1 font-semibold text-fg text-[13px] leading-5 min-w-0 [@media(pointer:coarse)]:min-w-8 [@media(pointer:coarse)]:py-3 [@media(pointer:coarse)]:-my-3 text-left cursor-text truncate hover:text-fg rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                onFocus={() => { cancelTipHide(); setNameShown(true); }}
                onBlur={() => setNameShown(false)}
                aria-describedby={nameShown ? tooltipId : undefined}
                onClick={(e) => { e.stopPropagation(); startRenaming(); }}
              >
                {column.name}
                {isCommitmentPoint && <span className="sr-only">{COMMITMENT_SR_SUFFIX}</span>}
              </button>
            ) : (
              // One line, truncated (#2926): focus (keyboard) and hover show the full name and stats in the
              // tooltip, which replaced the #2646 focus-wrap. tabIndex 0 on a plain name is deliberate: it is
              // the only keyboard path to the full text for a non-admin.
              <span
                tabIndex={0}
                ref={nameSpanRef}
                onFocus={() => { cancelTipHide(); setNameShown(true); }}
                onBlur={() => setNameShown(false)}
                aria-describedby={nameShown ? tooltipId : undefined}
                data-testid="column-name"
                className="flex-1 min-w-0 [@media(pointer:coarse)]:min-w-8 [@media(pointer:coarse)]:py-3 [@media(pointer:coarse)]:-my-3 font-semibold text-fg text-[13px] leading-5 rounded truncate focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                {column.name}
                {isCommitmentPoint && <span className="sr-only">{COMMITMENT_SR_SUFFIX}</span>}
              </span>
            )
          )}
          {/* #3201 — a first-meet tip: in the DOM right after the name so Tab reaches it next, but drawn below the
              header box (absolute, positioned from the box's rect: the header row has one fixed height for the whole
              board, so an in-flow tip would overflow it). Dismissing returns focus to the name. */}
          {tip && (
            <FirstMeetTip
              text={tip.text}
              onDismiss={() => { tip.onDismiss(); (nameSpanRef.current ?? renameTriggerRef.current)?.focus(); }}
              className="absolute z-20 bg-surface shadow-md"
              // A split stage can be wider than the viewport: cap the tip so its Dismiss is never off screen.
              style={{ ...(tipBox ?? { left: 0, right: 0, top: "100%" }), maxWidth: "calc(100vw - 1.5rem)" }}
            />
          )}
          {/* #2926 ux-review: the hover-reveal kebab anchors to the END OF THE NAME (a zero-width anchor between
              the name and the stats), so revealing it covers only the truncatable name, never the stats. */}
          {!coarse && (
            <div className="relative w-0 h-full shrink-0">
              <div style={{ backgroundColor: columnTintStyle(column.color).backgroundColor }} data-testid="column-kebab-reveal" className="absolute right-0 top-1/2 -translate-y-1/2 w-7 rounded bg-surface opacity-0 pointer-events-none transition-opacity group-hover/col:opacity-100 group-hover/col:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto has-[[aria-expanded=true]]:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto">
                <OverflowMenu items={kebabItems} ariaLabel={`Actions for column "${column.name}"`} heading={menuHeading} triggerTestId="column-actions" triggerFocusKey={`column-${column.id}`} />
              </div>
            </div>
          )}
          {!touchLine && isCommitmentPoint && commitmentButton(false)}
          {!touchLine && !staleOnOwnLine && staleButton}
          {!touchLine && stalePill}
          {/* Stats (#2926): `12`, `13/23`, a warning or blocked icon then `8/6`, then ` · W 45/81`, then an entry marker. They never
              truncate; the name gives way. The visible text is aria-hidden: the sr-only sentence carries it. */}
          <span className="shrink-0 [@media(pointer:coarse)]:shrink [@media(pointer:coarse)]:min-w-0 flex items-center gap-1.5 text-xs tabular-nums text-fg-secondary" data-testid="column-stats">
            <span className="sr-only" data-testid="column-stat-sentence">{statSentence}</span>
            <span
              aria-hidden="true"
              data-testid="column-count"
              className={`[@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:truncate ${overWip ? "font-semibold text-warning-on-tint" : ""}`}
            >
              {overWip && <LimitMark hard={!!hardWipEnforced} size={12} className="mr-1" />}
              {hasLimit ? `${cardCount}/${column.wip_limit}` : cardCount}
            </span>
            {column.weight_limit !== null && (
              <span aria-hidden="true" data-testid="column-weight" className={`[@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:truncate [@media(pointer:coarse)]:[flex-shrink:100] ${overWeight ? "font-semibold text-warning-on-tint" : ""}`}>
                <span className="text-fg-tertiary">·</span> {overWeight && <WarningIcon size={12} className="mr-1" />}W {totalWeight}/{column.weight_limit}
              </span>
            )}
            {entryMarkerShown && entryLine && (
              <span className="sr-only">
                {`Entry requirements: ${ENTRY_MODE_LABEL[entryLine.mode]}${entryLine.laneNames.length > 0 ? `, in ${entryLine.laneNames.join(", ")}` : ", every swimlane"}`}
              </span>
            )}
            {!touchLine && entryMark}
          </span>
          {/* Policy affordance (#1101). Visible at rest whenever the column has
              a policy, a recorded exception to hover-reveal (frontend/CLAUDE.md
              § Column headers): the policy is information for every reader,
              not an action. Icon only below lg, same accessible name. */}
          {hasPolicy && !coarse && (
            <button
              ref={policyTriggerRef}
              data-focus-key={`column-policy-${column.id}`}
              data-focus-group={`column-${column.id}`}
              type="button"
              aria-label={`Column policy for ${column.name}: ${policySummary}`}
              aria-haspopup="dialog"
              aria-expanded={policyRect !== null}
              title={classOver ? "Column policy (class over limit)" : "Column policy"}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                policyAnchorRef.current = policyTriggerRef.current;
                setPolicyRect((prev) => (prev ? null : rect));
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className={`shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                policyRect ? "text-info-on-tint bg-info/10" : "text-fg-secondary hover:text-fg hover:bg-surface-hover"
              }`}
            >
              <svg aria-hidden="true" className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="2.5" width="10" height="12" rx="1.5" />
                <path d="M6 2.5V1.75h4v.75M5.75 7h4.5M5.75 9.5h4.5M5.75 12h2.5" />
              </svg>
              <span className="hidden lg:inline">Policy</span>
              {classOver && <span data-testid="column-class-over" className="inline-flex shrink-0 text-warning-on-tint"><WarningIcon size={12} /></span>}
            </button>
          )}
          {/* Column overflow kebab — discoverable surface for Rename, Edit settings,
              and Delete. Replaces the prior `✎` icon button (per #965): the kebab is
              the keyboard-reachable, name-typed-confirm path, while column drag-to-
              trash now requires holding ⌥. Non-admins get a kebab holding only
              "Column details" (#2913 AC-14); no admin item is rendered for them, per
              the conditional-admin-only-elements rule — never a greyed-out control. */}
          {onAddCard && addCardLanes && addCardLanes.length > 1 ? (
            // Several lanes: ask which one (#2317). The wrapper keeps clicks off the header's
            // rename/drag handlers, as the single-lane button below does. It is a pointer-only
            // guard around a control that owns its own keyboard handling (Sonar S1082): the
            // keyboard path lives in OverflowMenu's trigger, so role="presentation", not a keydown stop.
            <div className="shrink-0" role="presentation" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <OverflowMenu
                align="left"
                ariaLabel="Add card to which swimlane?"
                triggerAriaLabel={`Add card to ${column.name}`}
                triggerTitle="Add card"
                triggerTestId="column-add-card"
                triggerClassName="shrink-0 w-6 h-6 [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:focus:ring-inset flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                triggerIcon={ADD_ICON}
                items={laneItems}
              />
            </div>
          ) : onAddCard && (
            <button
              type="button"
              aria-label={`Add card to ${column.name}`}
              title="Add card"
              data-testid="column-add-card"
              onClick={(e) => { e.stopPropagation(); onAddCard(addCardLanes?.[0]?.id); }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="shrink-0 w-6 h-6 [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:focus:ring-inset flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {ADD_ICON}
            </button>
          )}
          {/* Out of the flex row (#2450): absolute, overlaying the end of the name area just left of "+", so
              revealing it reflows nothing; #2926 centers it on the one header line (width never animates under `transition`, and the portal-rendered menu
              would otherwise drop the wrapper back to zero width mid-use). Fixed w-7 holds the 28px trigger.
              Stays shown while its menu is open (aria-expanded), on focus, and on no-hover devices. bg-surface
              masks the name's ellipsis beneath it. right = 24px "+" + 6px gap (relative to line 1). */}
          {nameShown && !renaming && <HoverEscape onDismiss={() => setNameShown(false)} />}
          {nameShown && !renaming && (
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the handlers only stop bubbling; the box is not a control
            <div
              id={tooltipId}
              ref={tooltipRef}
              role="tooltip"
              data-testid="column-header-tooltip"
              // A press or double-click in the box must not drag the column or open its edit dialog.
              onClick={(e) => e.stopPropagation()}
              // A tap fires mouseenter, which holds the box open over what it covers: a touch press closes it.
              onPointerDown={(e) => { e.stopPropagation(); if (e.pointerType === "touch") setNameShown(false); }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute left-0 top-full mt-1 z-30 w-max max-w-[min(26rem,calc(100vw-1rem))] space-y-0.5 rounded-md border border-line bg-surface shadow-lg px-3 py-2 text-xs text-pretty text-fg"
            >
              {tooltipLines.map(({ kind, sentences, strong }, i) => (
                <p
                  key={i}
                  className={`break-words ${
                    kind === "name" ? "font-semibold" : kind === "alert" ? "font-semibold text-warning-on-tint" : "text-fg-secondary"
                  }${i === tooltipHelpStart ? " !mt-1.5 border-t border-line pt-1.5" : ""}`}
                >
                  {sentences.map((sentence, j) => {
                    const lead = j === 0 ? strong : undefined;
                    return (
                      <Fragment key={j}>
                        {j > 0 && " "}
                        <span className="block">
                          {lead && <span className="font-semibold text-fg">{lead}</span>}
                          {lead ? sentence.slice(lead.length) : sentence}
                        </span>
                      </Fragment>
                    );
                  })}
                </p>
              ))}
            </div>
          )}
        </div>

        <p className={renameError ? "absolute left-2.5 top-full mt-1 z-30 rounded bg-surface px-1 text-xs text-danger" : "sr-only"} role="alert">{renameError}</p>

        {/* Meter (#2270): 3px. Column color while at or under the limit, warning when over. role="meter" so
            the proportion is not color-only. #2926: the 3px slot is always reserved, so every header in a row
            lines up whether or not its column has a WIP limit. */}
        {hasLimit ? (
          <div
            role="meter"
            aria-label={`WIP in ${column.name}`}
            aria-valuemin={0}
            aria-valuemax={column.wip_limit!}
            aria-valuenow={Math.min(cardCount, column.wip_limit!)}
            aria-valuetext={`${cardCount} of ${column.wip_limit}`}
            data-testid="column-meter"
            className="mt-0.5 h-[3px] shrink-0 rounded-full bg-surface-active overflow-hidden"
          >
            <div
              data-testid="column-meter-fill"
              className={`h-full rounded-full ${overWip ? "bg-warning" : ""}`}
              style={{ width: `${meterPct}%`, ...(overWip ? {} : { backgroundColor: column.color }) }}
            />
          </div>
        ) : (
          <div aria-hidden="true" className="mt-0.5 h-[3px] shrink-0" />
        )}

        {/* Split stage (#2278, #2386, #2531): the sub-column line (#2926), one line of `<Name> <count>` or
            `<Name> N waiting`, names truncated with the full name in the cell's title. The dividers line up with
            the lane's. The "Doing: 5 working" sentence stays for assistive tech; the visual pieces are aria-hidden. */}
        {/* #3174: the stale count's own line, where a split stage draws its sub-column line, so the name never
            pays for it: on line 1 of a 160px header it left "Prospect" as "Pr…" and "Qualified" (over its WIP limit
            too) no letter. pl-3 plus the button's px-1 starts the text under the name. */}
        {staleCount && staleOnOwnLine && (
          <div data-testid="column-stale-line" className="mt-1 h-4 flex items-center min-w-0 pl-3">
            {staleButton}
          </div>
        )}
        {/* #3659: the touch line. It spans the whole header (negative margins over the 44px kebab padding and the
            right padding), because three 44px targets need nearly all of a 160px header. The leading spacer puts the
            first mark under the name and gives way first; the marker ends the line, under "+". The targets are the
            buttons' own boxes and touch without overlapping. On a phone held sideways it sits in the fold, above
            line 1, and scrolls away with the board (BoardView `--board-header-fold`). */}
        {touchLine && (
          <div data-testid="column-touch-line" className="-ml-11 -mr-2.5 h-11 flex items-center min-w-0 phone-land:absolute phone-land:top-0 phone-land:inset-x-0 phone-land:mx-0">
            <span aria-hidden="true" className="w-[54px] min-w-0 [flex-shrink:9999]" />
            {isCommitmentPoint && commitmentButton(false)}
            {staleButton}
            {stalePill}
            {entryMark}
          </div>
        )}
        {(() => {
          const cells = subCells;
          if (cells.length === 0) return null;
          return (
            <div data-testid="column-sub-counts" className="mt-1 h-4 grid text-xs leading-4 text-fg-secondary" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
              {cells.map((cell, i) => (
                <div key={`${i}-${cell.name}`} data-testid="column-sub-count" title={cell.name} className={`flex min-w-0 items-baseline gap-1 px-1.5 first:pl-0 last:pr-0 ${i > 0 ? "border-l border-dashed border-line-boundary" : ""}`}>
                  <span className="sr-only">{`${cell.name}: ${cell.count} ${cell.state}`}</span>
                  <span aria-hidden="true" className="min-w-0 truncate font-semibold text-fg-secondary">{cell.name}</span>
                  <span aria-hidden="true" className="shrink-0 tabular-nums text-fg-secondary">
                    {cell.state === "waiting" ? `${cell.count} waiting` : <span className="font-semibold">{cell.count}</span>}
                  </span>
                </div>
              ))}
            </div>
          );
        })()}
      </div>

      {hasPolicy && policyRect && (
        <ColumnPolicyPopover
          columnName={column.name}
          policy={policy}
          classRows={classRows}
          classLimitsEnforced={wipEnforced}
          anchorRect={policyRect}
          triggerRef={policyAnchorRef}
          onDismiss={closePolicy}
          // The popover unmounts as the modal opens, so focus moves to the
          // Policy button first: the modal's focus trap restores to its opener
          // on close, and a removed opener would leave focus on the body.
          onEdit={isAdmin ? () => { policyAnchorRef.current?.focus(); setEditTab("entering"); } : undefined}
          onEditLimits={isAdmin ? () => { policyAnchorRef.current?.focus(); setEditTab("limits"); } : undefined}
        />
      )}

      {commitmentPopover}

      {!isAdmin && detailsOpen && (
        // #3115: the member's read-only form of Column settings (replaces ColumnDetailsModal).
        <ColumnSettingsDialog
          readOnly
          boardId={boardId}
          column={column}
          boardStaleDays={boardStalenessDays}
          requirementsSummary={requirementsSummary}
          onUpdated={() => {}}
          onClose={() => setDetailsOpen(false)}
        />
      )}
      {isAdmin && editTab && (
        <ColumnSettingsDialog
          boardStaleDays={boardStalenessDays}
          boardId={boardId}
          column={column}
          initialSection={editTab}
          boardColors={boardColors}
          isIntakeColumn={isIntakeColumn}
          swimlanes={swimlanes}
          customFieldDefinitions={customFieldDefinitions}
          cards={cards}
          requirementsSummary={requirementsSummary}
          onOpenBoardRules={onOpenEntryRequirements ? () => onOpenEntryRequirements(column.id) : undefined}
          onUpdated={(col) => { onColumnUpdated(col); setEditTab(null); }}
          onClose={() => setEditTab(null)}
        />
      )}
    </>
  );
}

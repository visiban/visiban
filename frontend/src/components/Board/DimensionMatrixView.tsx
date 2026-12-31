import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import HelpLink from "../Common/HelpLink";
import type { BoardFull, CustomFieldDefinition, DimensionMatrixCell, DimensionMatrixCounts, DimensionMatrixResolution, DimensionMatrixRow } from "../../types";
import { isDimensionField } from "../../utils/stages";
import { dimensionFilterChips } from "./filterChips";
import ActiveMark from "../Common/ActiveMark";
import { getInitials } from "../Common/avatarText";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { useDimensionMatrix } from "../../hooks/useDimensionMatrix";
import { analyticsErrorMessage, analyticsErrorRetryable, type AnalyticsErrorKind } from "../../api/analyticsErrors";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import {
  ageText, BOARD_ORDER, cellAgeDays, cellLabel, cellLocks, cellShowsOwner, cellStateName, COUNT_SEGMENTS, countsLine,
  cycleDimSort, DEFAULT_MATRIX_VIEW, entryText, gridMove, groupHeader, isCellStale, loadMatrixView, MATRIX_PAGE_SIZE, matrixViewIsCustom,
  rowGroupKey, rowHealth, saveMatrixView, showingText, sortParam,
  type MatrixDimensionFilter, type MatrixGroup, type MatrixQuery,
} from "../../utils/dimensionMatrix";
import DimensionMatrixPeek, { PEEK_WIDTH_PX } from "./DimensionMatrixPeek";
import { InfoIcon, LockIcon, WarningIcon } from "../Common/StatusIcons";
import { todayInTimezone } from "../../utils/date";
import { effectiveStaleDays } from "../../utils/staleness";
import { instanceTimezone } from "../../utils/instanceTimezone";
import { CheckIcon } from "../Common/StatusIcons";
import type { FilterState } from "./FilterBar";
import { isDueRangeActive } from "../../utils/dueRangeFilter";
import { MATRIX_LANE_CAP_NOTE, matrixDueParams } from "../../utils/matrixDimensionFilters";
import { isQuickFilterName } from "../../utils/viewFilters";

const SECONDARY = "inline-flex items-center gap-2 text-sm border border-line-strong bg-surface text-fg px-3 py-1.5 rounded font-medium transition hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11";
const QUIET = "inline-flex items-center max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2 py-1 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const CARD_COL = 300;
const DIM_COL = 184;

/** The Board tab's shared filters the matrix honors (#1924 "Entry point"); the Filter panel stays the owner. */
export interface MatrixSharedFilters {
  search: string;
  assigneeIds: number[];
  labelIds: number[];
  priorities: string[];
  /** #2746: the shared Filter panel's dimension keys, by field id (resolutions, Unassigned, Stale). */
  dimension: Record<number, MatrixDimensionFilter>;
  /** #3075: the rest of the Filter panel the endpoint applies; each optional, absent means no filter. */
  labelJoin?: FilterState["labelJoin"];
  dueDate?: FilterState["dueDate"];
  dueRange?: FilterState["dueRange"];
  blockedOnly?: boolean;
  plannedFilter?: FilterState["plannedFilter"];
  cardJoin?: FilterState["cardJoin"];
  /** Lanes the lane filter keeps (null or absent: no lane filter). */
  laneIds?: number[] | null;
}

export interface DimensionMatrixViewProps {
  board: Pick<BoardFull, "id" | "columns" | "swimlanes" | "cards" | "custom_field_definitions" | "members" | "staleness_threshold_days">;
  isAdmin: boolean;
  filters: MatrixSharedFilters;
  /** The board's today (the user's time zone), which the "today" and "this week" presets are read against (#3075). */
  todayStr: string;
  /** Opens the card sheet (#2617) for edits. */
  onOpenCard: (cardId: number) => void;
  onBackToCards: () => void;
  /** Admin only: Board settings › Card fields. */
  onSetUpDimensions?: () => void;
  /** Clears the shared Filter panel and search, for the no-results state. */
  onClearFilters?: (activeCount: number) => void;
  /** A header count segment toggles that resolution in the shared Filter panel's filter for the field (#2746). */
  onToggleResolution: (fieldId: number, res: DimensionMatrixResolution) => void;
  /** A toolbar chip's remove: sets the field's shared dimension keys with that one part dropped (#2746, #2653 chips). */
  onSetDimensionFilter: (fieldId: number, next: MatrixDimensionFilter, undoMessage?: string) => void;
  /** Dimension fields whose Filter-panel entry has exact choices or another operator: the matrix cannot apply it, so their counts are disabled. */
  lockedDimensionIds?: number[];
  refreshKey?: number;
  /** Names of active Filter-panel filters the matrix cannot apply; shown as a one-line note with the reason. */
  ignoredFilters?: string[];
  userDateFormat?: string;
  /** Epoch ms "now"; tests pin it. */
  now?: number;
  /** Below 600 px the matrix is a list with one dimension in focus (#1924 "Phone"). */
  phone?: boolean;
}

type SortChoice = "board" | "attention" | "sitting" | `${number}:age` | `${number}:state`;

/**
 * The dimension matrix (#1924): the Board tab's third layout, one row per card and one column per dimension.
 * Read-only; a cell opens the floating peek on that dimension. Sort, segment counts, grouping and paging all run on
 * the server (#2652), so page two continues page one's order and the header counts cover every matching card.
 */
export default function DimensionMatrixView({
  board, isAdmin, filters, todayStr, onOpenCard, onBackToCards, onSetUpDimensions, onClearFilters, onToggleResolution, onSetDimensionFilter, lockedDimensionIds = [], refreshKey = 0, ignoredFilters = [], userDateFormat, now: nowProp, phone = false,
}: DimensionMatrixViewProps) {
  const allDims = useMemo(
    () => board.custom_field_definitions.filter(isDimensionField).sort((a, b) => a.position - b.position),
    [board.custom_field_definitions],
  );
  // Sort, group, shown dimensions and the scope are remembered per board (#2746); the filters are the shared panel's.
  const [saved] = useState(() => loadMatrixView(board.id));
  const [shownIds, setShownIds] = useState<number[] | null>(saved.shownIds);
  const [sortGroup, setSortGroup] = useState<Pick<MatrixQuery, "sort" | "group">>({ sort: saved.sort, group: saved.group });
  const [outstanding, setOutstanding] = useState(saved.outstanding);
  useEffect(() => {
    saveMatrixView(board.id, { sort: sortGroup.sort, group: sortGroup.group, shownIds, outstanding });
  }, [board.id, sortGroup, shownIds, outstanding]);
  const [keyVisible, setKeyVisible] = useState(true);
  const [peek, setPeek] = useState<{ rowId: number; fieldId: number | null } | null>(null);
  const [focus, setFocus] = useState({ row: 0, col: 0 });
  const [notice, setNotice] = useState("");
  const [phoneFocusId, setPhoneFocusId] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const chipMessage = useRef<string | null>(null);
  const focusAfterLoad = useRef<number | null>(null);

  const dims = useMemo(
    () => (shownIds ? shownIds.map((id) => allDims.find((d) => d.id === id)).filter((d): d is CustomFieldDefinition => !!d) : allDims),
    [shownIds, allDims],
  );
  // Only live dimension ids go out: the endpoint answers 400 for one that is not a dimension (#2830).
  const dimFilters = useMemo(
    () => Object.entries(filters.dimension).map(([id, v]) => [Number(id), v] as const).filter(([id]) => allDims.some((d) => d.id === id)),
    [filters.dimension, allDims],
  );
  const seg = useMemo(
    () => Object.fromEntries(dimFilters.filter(([, v]) => v.resolutions.length > 0).map(([id, v]) => [id, v.resolutions])) as MatrixQuery["seg"],
    [dimFilters],
  );
  const query: MatrixQuery = useMemo(() => ({
    ...(shownIds ? { dims: dims.map((d) => d.id) } : {}),
    ...sortGroup,
    seg,
    unassigned: dimFilters.filter(([, v]) => v.unassigned).map(([id]) => id),
    stale: dimFilters.filter(([, v]) => v.stale).map(([id]) => id),
    outstanding,
    search: filters.search,
    assignees: filters.assigneeIds,
    labels: filters.labelIds,
    // #3048: the Filter panel's labels match all unless set to Any; the endpoint's own default is any.
    labelMatch: filters.labelJoin === "or" ? "any" : "all",
    priorities: filters.priorities,
    ...matrixDueParams(filters.dueDate, filters.dueRange, todayStr),
    blocked: !!filters.blockedOnly,
    ...(filters.plannedFilter ? { planned: filters.plannedFilter } : {}),
    ...(filters.cardJoin === "or" ? { join: "or" as const } : {}),
    ...(filters.laneIds ? { lanes: filters.laneIds } : {}),
  }), [shownIds, dims, sortGroup, seg, dimFilters, outstanding, filters, todayStr]);
  // A filter left out can only drop cards when it is one of the Or-joined card filters and another of them is applied
  // (cards matching only the left-out one go missing). Otherwise, the lane filter included, it can only add cards.
  // The lane filter past the cap is never Or-joined, so with a left-out card filter beside it both effects happen.
  const appliedCardFilter = (query.assignees?.length ?? 0) > 0 || (query.labels?.length ?? 0) > 0 || (query.priorities?.length ?? 0) > 0
    || !!query.due || !!query.dueFrom || !!query.dueTo || !!query.blocked || !!query.planned
    || Object.keys(query.seg ?? {}).length > 0 || (query.unassigned?.length ?? 0) > 0 || (query.stale?.length ?? 0) > 0;
  // Quick filters and a column's stale filter only narrow Cards view (#3495), so without them this view shows more.
  const mayLeaveOut = query.join === "or" && appliedCardFilter && ignoredFilters.some((f) => f !== MATRIX_LANE_CAP_NOTE && !isQuickFilterName(f));
  const mayInclude = !mayLeaveOut || ignoredFilters.some((f) => f === MATRIX_LANE_CAP_NOTE || isQuickFilterName(f));
  const { status, rows, data, moreStatus, loadMore, retry, errorKind, moreErrorKind, stale, waiting, moreWaiting, retrying, refresh, refreshing } = useDimensionMatrix(board.id, query, refreshKey, allDims.length > 0, allDims.map((d) => d.id).sort((a, b) => a - b).join(","));
  // Frozen per read: ages must not shift between renders of one answer (and memoized rows must not all re-render).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `data` is the trigger: a fresh answer takes a fresh "now"
  const now = useMemo(() => nowProp ?? Date.now(), [nowProp, data]);
  const today = todayInTimezone(instanceTimezone(), new Date(now));
  const threshold = board.staleness_threshold_days ?? 14;

  // "Sitting" is judged against the row's column (#2918): null never sits, a done or unknown column included.
  const sittingAfter = useCallback((id: number) => {
    const column = board.columns.find((c) => c.id === id);
    return column ? effectiveStaleDays(column, threshold) : null;
  }, [board.columns, threshold]);
  const columnName = useCallback((id: number) => board.columns.find((c) => c.id === id)?.name ?? "Unknown column", [board.columns]);
  const laneName = useCallback((id: number) => board.swimlanes.find((s) => s.id === id)?.name ?? "Unknown lane", [board.swimlanes]);
  const fieldName = useCallback((id: number) => allDims.find((d) => d.id === id)?.name ?? "Unknown check", [allDims]);
  const memberById = useMemo(() => new Map(board.members.map((m) => [m.user.id, m.user])), [board.members]);
  const ownerInitials = useCallback((id: number | null) => { const u = id != null ? memberById.get(id) : undefined; return u ? getInitials(u) : null; }, [memberById]);
  const ownerName = useCallback((id: number | null) => { const u = id != null ? memberById.get(id) : undefined; return u ? (u.display_name || u.username) : null; }, [memberById]);

  // A transient notice in the persistent status region clears itself, so later updates never re-announce it.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  // #2830: a dimension turned off or deleted (by anyone) leaves this view's own choices naming it, and the
  // server answers 400 for a `dims`, `sort` or `seg` entry that is not a dimension. Drop them.
  useEffect(() => {
    const live = new Set(allDims.map((d) => d.id));
    const sortGone = sortGroup.sort.kind === "dim" && !live.has(sortGroup.sort.fieldId);
    if (shownIds?.some((id) => !live.has(id))) {
      const kept = shownIds.filter((id) => live.has(id));
      setShownIds(kept.length ? kept : null);
    }
    if (sortGone) setSortGroup((p) => ({ ...p, sort: BOARD_ORDER }));
    if (sortGone) setNotice("A check was removed; its sort was cleared");
  }, [allDims, shownIds, sortGroup]);
  // A column that disappears under the focused cell must not take the grid's only Tab stop with it.
  useEffect(() => {
    setFocus((f) => (f.col > dims.length ? { ...f, col: dims.length } : f));
  }, [dims.length]);

  const openPeek = useCallback((rowIdx: number, col: number) => {
    const row = rows[rowIdx];
    if (!row) return;
    setFocus({ row: rowIdx, col });
    setPeek({ rowId: row.id, fieldId: col > 0 ? dims[col - 1]?.id ?? null : dims[0]?.id ?? null });
  }, [rows, dims]);

  // After "Show 50 more" lands, focus moves to the first new row (#1924 "Large boards").
  useEffect(() => {
    const target = focusAfterLoad.current;
    if (target == null || moreStatus !== "idle" || rows.length <= target) return;
    focusAfterLoad.current = null;
    setFocus({ row: target, col: 0 });
    gridRef.current?.querySelector<HTMLElement>(`[data-r="${target}"][data-c="0"]`)?.focus();
  }, [rows.length, moreStatus]);

  // A Retry, Try again, Show more or Refresh button leaves once its read lands: move the lost focus on, never to <body>.
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!restoreFocus.current || retrying || refreshing || moreStatus === "loading" || status === "loading") return;
    restoreFocus.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    const items = rootRef.current?.querySelectorAll<HTMLElement>('[role="rowheader"][data-r], [data-testid="matrix-phone"] li button');
    const item = items?.[moreStatus === "error" ? items.length - 1 : 0];
    (item ?? rootRef.current?.querySelector<HTMLElement>('[role="toolbar"] button'))?.focus();
  }, [status, moreStatus, retrying, refreshing, stale]);

  const requestMore = useCallback(() => {
    focusAfterLoad.current = rows.length;
    restoreFocus.current = true;
    loadMore();
  }, [rows.length, loadMore]);
  const retryRead = () => {
    if (retrying) return;
    restoreFocus.current = true;
    retry();
  };
  const refreshRows = () => {
    if (refreshing) return;
    restoreFocus.current = true;
    refresh();
  };

  if (allDims.length === 0) {
    return (
      <div data-testid="matrix-no-dimensions" className="flex-1 flex flex-col items-center justify-center gap-2 p-8 text-center">
        <h2 className="text-base font-semibold text-fg">This board has no checks yet</h2>
        <p className="text-sm text-fg-secondary max-w-md">
          A check is something every card needs, such as a security review, that is open, done or not applicable. The matrix shows one column per check.
        </p>
        {isAdmin ? (
          <button type="button" className={SECONDARY} onClick={onSetUpDimensions}>Set up checks</button>
        ) : (
          <p className="text-sm text-fg-secondary">Ask a board admin to add one.</p>
        )}
      </div>
    );
  }

  const total = data?.total ?? 0;
  // A refetch keeps the previous counts (disabled); the en dash is for the first load only.
  const counts = status === "error" ? {} : data?.counts ?? {};
  const sortValue = (sortParam(sortGroup.sort) ?? "board") as SortChoice;
  const sortOptions: { value: SortChoice; label: string; group?: string }[] = [
    { value: "board", label: "Board order" },
    { value: "attention", label: "Needs attention first" },
    { value: "sitting", label: "Sitting longest first" },
    ...dims.flatMap((d) => [
      { value: `${d.id}:age` as SortChoice, label: `${d.name}: Oldest in state`, group: "By one check" },
      { value: `${d.id}:state` as SortChoice, label: `${d.name}: State`, group: "By one check" },
    ]),
  ];
  const setSortChoice = (v: SortChoice | null) => {
    const s = v ?? "board";
    const sort: MatrixQuery["sort"] = s === "board" || s === "attention" || s === "sitting"
      ? (s === "board" ? BOARD_ORDER : { kind: s })
      : { kind: "dim", fieldId: Number(s.split(":")[0]), by: s.endsWith(":age") ? "age" : "state" };
    setSortGroup((p) => ({ ...p, sort }));
  };

  const hideDimension = (id: number) => {
    const next = dims.filter((d) => d.id !== id).map((d) => d.id);
    if (next.length === 0) return;
    // The column's sort goes with it; its filter does not: that is the board-wide Filter panel's, and its chip stays
    // in the toolbar (#2746).
    const hadSort = sortGroup.sort.kind === "dim" && sortGroup.sort.fieldId === id;
    setShownIds(next);
    setSortGroup((p) => (p.sort.kind === "dim" && p.sort.fieldId === id ? { ...p, sort: BOARD_ORDER } : p));
    setNotice(hadSort ? `${fieldName(id)} hidden; its sort was removed` : `${fieldName(id)} hidden`);
  };
  const showDimension = (id: number) => {
    setShownIds((cur) => {
      const base = cur ?? allDims.map((d) => d.id);
      return allDims.map((d) => d.id).filter((x) => x === id || base.includes(x));
    });
    setNotice(`${fieldName(id)} shown`);
  };
  const moveDimension = (id: number, delta: -1 | 1) => {
    const order = dims.map((d) => d.id);
    const i = order.indexOf(id);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    setShownIds(order);
  };

  // The shared Filter panel's dimension chips, built by the #2653 builder: states, Unassigned and Stale each dismiss alone.
  // A chip's remove names itself in the Undo toast, as the Filter bar's chips do (#2696).
  const segChips = dimFilters.flatMap(([fid, v]) => dimensionFilterChips(
    { id: fid, name: fieldName(fid) },
    { kind: "choice", values: [], resolutions: v.resolutions.length > 0 ? v.resolutions : undefined, unassigned: v.unassigned || undefined, stale: v.stale || undefined },
    (n) => onSetDimensionFilter(fid, { resolutions: n.resolutions ?? [], unassigned: n.unassigned === true, stale: n.stale === true }, chipMessage.current ?? undefined),
  ));
  // #3075: every filter the endpoint applies counts here, so an empty result says "No cards match these filters" with
  // Clear filters, never "Every card is ready". The join and the labels' All / Any combine filters and add no count.
  const appliedExtras = (filters.dueDate || isDueRangeActive(filters.dueRange) ? 1 : 0) + (filters.blockedOnly ? 1 : 0)
    + (filters.plannedFilter ? 1 : 0) + (filters.laneIds != null ? 1 : 0);
  const activeFilterCount = (filters.search.trim() ? 1 : 0) + filters.assigneeIds.length + filters.labelIds.length + filters.priorities.length + segChips.length + appliedExtras;
  const hasSharedFilters = activeFilterCount > 0;
  const clearAll = () => { onClearFilters?.(activeFilterCount); };
  const viewCustom = matrixViewIsCustom({ sort: sortGroup.sort, group: sortGroup.group, shownIds, outstanding });
  const resetView = () => {
    setSortGroup({ sort: DEFAULT_MATRIX_VIEW.sort, group: DEFAULT_MATRIX_VIEW.group });
    setShownIds(null);
    setNotice("Matrix view reset");
    // The button unmounts: focus returns to the first control of the options toolbar.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Matrix options"] button')?.focus());
  };

  /** The first read failed, or its retry is still in flight. */
  const failed = status === "error" || retrying;

  // Rows interleaved with group header rows; header rows are skipped by the keyboard (#1924 "Keyboard").
  const grouped = sortGroup.group !== "none" && status === "ready";
  const groupsByKey = new Map((data?.groups ?? []).map((g) => [g.key, g]));
  const peekIndex = peek ? rows.findIndex((r) => r.id === peek.rowId) : -1;
  const peekRow = peekIndex >= 0 ? rows[peekIndex] : null;
  const peekCard = peekRow ? board.cards.find((c) => c.id === peekRow.id) : undefined;

  const focusCell = (row: number, col: number) => {
    setFocus({ row, col });
    gridRef.current?.querySelector<HTMLElement>(`[data-r="${row}"][data-c="${col}"]`)?.focus();
  };
  const closePeek = () => {
    setPeek(null);
    // Esc and "Back to matrix" return focus to the cell the peek opened from (or moved to with previous/next).
    requestAnimationFrame(() => focusCell(focus.row, focus.col));
  };
  const stepPeek = (delta: -1 | 1) => {
    const next = rows[peekIndex + delta];
    if (!next || !peek) return;
    setFocus((f) => ({ ...f, row: peekIndex + delta }));
    setPeek({ rowId: next.id, fieldId: peek.fieldId });
  };

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    // Only the roving cells own these keys; the sort and count buttons in the column headers keep their own.
    if (!(e.target as HTMLElement).closest('[role="gridcell"], [role="rowheader"][data-r]')) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPeek(focus.row, focus.col);
      return;
    }
    if (e.key === "PageDown" && focus.row === rows.length - 1 && data?.next_cursor && moreStatus !== "loading") {
      e.preventDefault();
      requestMore();
      return;
    }
    const next = gridMove(e.key, e.ctrlKey || e.metaKey, focus, { rows: rows.length, cols: dims.length + 1 });
    if (!next) return;
    e.preventDefault();
    focusCell(next.row, next.col);
  };

  const template = `${CARD_COL}px repeat(${dims.length}, ${DIM_COL}px)`;
  let lastGroup: number | null = null;

  // The all-ready and no-results blocks render in both layouts: a phone has no other empty state (#2746).
  const emptyStates = (
    <>
      {status === "ready" && total === 0 && outstanding && !hasSharedFilters && (
        <div data-testid="matrix-all-ready" className="flex flex-col items-center gap-2 p-8 text-center">
          <p className="text-sm font-semibold text-fg">Every card is ready</p>
          <p className="text-sm text-fg-secondary">None of the shown checks is open or not set on any card.</p>
          <button type="button" className={SECONDARY} onClick={() => setOutstanding(false)}>Show everything</button>
        </div>
      )}

      {status === "ready" && total === 0 && !(outstanding && !hasSharedFilters) && (
        <div data-testid="matrix-no-results" className="flex flex-col items-center gap-2 p-8 text-center">
          <p className="text-sm font-semibold text-fg">No cards match these filters</p>
          {hasSharedFilters && (
            <div className="flex gap-2">
              <button type="button" className={SECONDARY} onClick={clearAll}>Clear filters</button>
            </div>
          )}
        </div>
      )}
    </>
  );
  return (
    <div ref={rootRef} data-testid="dimension-matrix" className="relative flex-1 min-h-0 flex flex-col bg-canvas">
      <div role="toolbar" aria-label="Matrix options" className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-line bg-surface">
        <button
          type="button"
          data-testid="matrix-outstanding-toggle"
          aria-pressed={outstanding}
          onClick={() => setOutstanding((v) => !v)}
          className={`inline-flex items-center gap-1 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm border rounded py-1 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${outstanding ? "px-2 border-primary-soft text-info bg-surface font-semibold" : "px-[1.0625rem] border-line-strong text-fg-secondary bg-surface hover:bg-surface-hover"}`}
        >
          {outstanding && <ActiveMark active />}
          Only outstanding checks
        </button>
        <SingleSelectDropdown<SortChoice> label="Sort" ariaLabel="Sort" optionRole="menuitemradio" options={sortOptions} selected={sortValue} onChange={setSortChoice} />
        <SingleSelectDropdown<MatrixGroup>
          label="Group"
          ariaLabel="Group"
          optionRole="menuitemradio"
          options={[{ value: "column", label: "Column" }, { value: "lane", label: "Swimlane" }, { value: "none", label: "None" }]}
          selected={sortGroup.group}
          onChange={(g) => setSortGroup((p) => ({ ...p, group: g ?? "none" }))}
        />
        <DimensionsMenu all={allDims} shown={dims} onHide={hideDimension} onShow={showDimension} onMove={moveDimension} />
        <button type="button" className={QUIET} aria-pressed={!keyVisible} onClick={() => setKeyVisible((v) => !v)}>
          {keyVisible ? "Hide key" : "Show key"}
        </button>
        {viewCustom && (
          <button type="button" className={QUIET} aria-label="Reset view to defaults (sort, group and checks)" onClick={resetView}>Reset view</button>
        )}
        {segChips.map((c) => (
          <button
            key={c.key}
            type="button"
            data-testid={`matrix-filter-chip-${c.key.replace(/^cf:/, "")}`}
            className="inline-flex max-w-full items-center gap-1 text-left max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-xs border border-info/40 text-info-on-tint bg-primary-emphasis/10 px-2 py-1 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            aria-label={`Remove filter ${c.label}`}
            onClick={() => { chipMessage.current = `${c.label} removed`; try { c.onDismiss(); } finally { chipMessage.current = null; } }}
          >
            <span className="min-w-0 break-words">{c.label}</span> <span aria-hidden="true">✕</span>
          </button>
        ))}
        <span className="flex-1" />
        {outstanding && status === "ready" && (
          <button type="button" className={QUIET} onClick={() => setOutstanding(false)}>Show everything</button>
        )}
        <span role="status" aria-live="polite" data-testid="matrix-showing" className="text-xs text-fg-secondary">
          {status === "ready" ? `${showingText(rows.length, total)}${outstanding ? " with an outstanding check" : ""}${hasSharedFilters ? " · filters applied" : ""}` : status === "loading" ? (waiting ? BUSY_WAIT : "Loading cards") : ""}
          {notice ? <span className="sr-only"> {notice}</span> : null}
        </span>
      </div>

      {ignoredFilters.length > 0 && (
        <p role="note" data-testid="matrix-ignored-filters" className="px-3 py-1 text-xs text-fg-secondary border-b border-line bg-surface break-words">
          <span aria-hidden="true" className="inline-flex align-text-bottom mr-1"><InfoIcon size={12} /></span>
          Not applied in Matrix view: {ignoredFilters.join(", ")}.{" "}
          {[
            mayInclude && "Results may include cards these would hide.",
            mayLeaveOut && "Results may leave out cards that match only these.",
          ].filter(Boolean).join(" ")}
        </p>
      )}

      <div role="status" data-testid="matrix-stale" className={stale && status === "ready" ? "flex flex-wrap items-center gap-2 px-3 py-1 text-xs text-fg-secondary border-b border-line bg-surface" : "sr-only"}>
        {stale && status === "ready" ? (
          <>
            <span>Couldn't refresh. These cards may be out of date.</span>
            <button type="button" className={`${SECONDARY} ${BUSY_LOOK}`} aria-disabled={refreshing || undefined} onClick={refreshRows}>Refresh</button>
          </>
        ) : null}
      </div>

      {keyVisible && <MatrixKey />}

      {phone ? (
        <>
        <PhoneMatrixList
          dims={dims}
          focusId={phoneFocusId ?? dims[0]?.id ?? null}
          onFocusDim={setPhoneFocusId}
          status={status}
          rows={rows}
          total={total}
          counts={counts}
          groupLabel={sortGroup.group === "column" ? "grouped by column" : sortGroup.group === "lane" ? "grouped by swimlane" : "not grouped"}
          groupOf={(r) => (sortGroup.group === "column" ? columnName(r.column) : sortGroup.group === "lane" ? laneName(r.swimlane) : null)}
          now={now}
          threshold={threshold}
          ownerInitials={ownerInitials}
          onOpenCard={onOpenCard}
          onRetry={retryRead}
          retrying={retrying}
          waiting={waiting}
          moreWaiting={moreWaiting}
          errorKind={errorKind}
          moreErrorKind={moreErrorKind}
          hasMore={!!data?.next_cursor}
          moreStatus={moreStatus}
          onMore={requestMore}
        />
        {emptyStates}
        </>
      ) : (
      <div className="relative flex-1 min-h-0 overflow-auto" data-testid="matrix-scroll" style={peekRow ? { scrollPaddingRight: PEEK_WIDTH_PX } : undefined}>
        <div
          ref={gridRef}
          role="grid"
          aria-readonly="true"
          aria-label="Matrix of cards and checks"
          aria-rowcount={(status === "ready" ? total : rows.length) + 1}
          aria-colcount={dims.length + 1}
          onKeyDown={onGridKeyDown}
          className="w-max min-w-full"
        >
          <div role="row" aria-rowindex={1} className="grid sticky top-0 z-20 bg-surface border-b border-line" style={{ gridTemplateColumns: template }}>
            <div role="columnheader" className="sticky left-0 z-10 bg-surface px-3 py-2 text-sm font-semibold text-fg border-r border-line">Card</div>
            {dims.map((d) => (
              <DimensionHeader
                key={d.id}
                def={d}
                entry={entryText(d, board.columns)}
                counts={counts[String(d.id)]}
                busy={status === "loading"}
                active={filters.dimension[d.id]?.resolutions ?? []}
                locked={lockedDimensionIds.includes(d.id)}
                sortBy={sortGroup.sort.kind === "dim" && sortGroup.sort.fieldId === d.id ? sortGroup.sort.by : null}
                onSort={() => setSortGroup((p) => ({ ...p, sort: cycleDimSort(p.sort, d.id) }))}
                onSegment={(res) => onToggleResolution(d.id, res)}
              />
            ))}
          </div>

          {status === "loading" && Array.from({ length: 5 }, (_, i) => (
            <div key={`sk${i}`} role="row" aria-hidden="true" data-testid="matrix-skeleton-row" className="grid border-b border-line-subtle" style={{ gridTemplateColumns: template }}>
              <div className="sticky left-0 bg-surface px-3 py-3 border-r border-line"><div className="h-3 w-40 rounded bg-surface-active" /></div>
              {dims.map((d) => <div key={d.id} className="px-3 py-3"><div className="h-3 w-24 rounded bg-surface-active" /></div>)}
            </div>
          ))}

          {status === "ready" && rows.map((row, ri) => {
            const gk = grouped ? rowGroupKey(row, sortGroup.group) : null;
            const header = gk != null && gk !== lastGroup ? groupsByKey.get(gk) : undefined;
            lastGroup = gk;
            const gh = header ? groupHeader(header, sortGroup.group, { column: columnName, lane: laneName, field: fieldName }) : null;
            return (
              <Fragment key={row.id}>
                {gh && (
                  <div role="row" data-testid="matrix-group-row" className="flex sticky left-0 w-full bg-surface border-b border-line px-3 py-1.5 text-sm">
                    <div role="rowheader" className="min-w-0 flex flex-wrap gap-x-3">
                      <span className="min-w-0 font-semibold text-fg">{gh.title}</span>
                      {gh.note && <span className={gh.warning ? "text-warning font-semibold" : "text-fg-secondary"}>{gh.note}</span>}
                    </div>
                  </div>
                )}
                <MatrixRow
                  row={row}
                  rowIndex={ri}
                  dims={dims}
                  template={template}
                  focusCol={focus.row === ri ? focus.col : -1}
                  now={now}
                  threshold={threshold}
                  sittingAfter={sittingAfter(row.column)}
                  columnName={columnName}
                  ownerInitials={ownerInitials}
                  ownerName={ownerName}
                  onOpen={openPeek}
                  peekOpen={peekRow?.id === row.id}
                />
              </Fragment>
            );
          })}
        </div>

        {emptyStates}

        <div role="alert" data-testid={failed ? "matrix-error" : undefined} className={failed ? "flex flex-col items-center gap-2 p-8 text-center" : "sr-only"}>
          {status === "error" && <p className="text-sm font-semibold text-fg">{analyticsErrorMessage(errorKind, { noPeriod: true }) ?? "Couldn't load the matrix"}</p>}
          {failed && (
            <div className="flex flex-wrap justify-center gap-2">
              {(retrying || analyticsErrorRetryable(errorKind)) && <button type="button" className={`${SECONDARY} ${BUSY_LOOK}`} aria-disabled={retrying || undefined} onClick={retryRead}>Try again</button>}
              <button type="button" className={QUIET} onClick={onBackToCards}>Back to Cards view</button>
            </div>
          )}
        </div>

        {status === "ready" && data?.next_cursor && (
          <div className="sticky left-0 flex flex-col items-start gap-1 px-3 py-3">
            <MoreRows status={moreStatus} waiting={moreWaiting} errorKind={moreErrorKind} count={Math.min(MATRIX_PAGE_SIZE, total - rows.length)} onMore={requestMore} />
            <p className="text-xs text-fg-secondary">Counts in each check's header are for all {total} cards</p>
          </div>
        )}
      </div>
      )}

      {/* Announces the peek's load failure: the peek opens already failed, so its own text cannot (#3453). */}
      <p role="alert" className="sr-only">{peekRow && !phone && !peekCard ? "Couldn't load this card's plan." : null}</p>
      {peekRow && !phone && (
        <DimensionMatrixPeek
          card={peekCard ?? null}
          fallbackTitle={peekRow.title}
          fieldId={peek?.fieldId ?? null}
          definitions={allDims}
          swimlane={board.swimlanes.find((s) => s.id === peekRow.swimlane)}
          columnName={columnName(peekRow.column)}
          today={today}
          userDateFormat={userDateFormat}
          onPrev={peekIndex > 0 ? () => stepPeek(-1) : null}
          onNext={peekIndex < rows.length - 1 ? () => stepPeek(1) : null}
          onClose={closePeek}
          onOpenCard={() => onOpenCard(peekRow.id)}
        />
      )}
    </div>
  );
}

function DimensionHeader({ def, entry, counts, busy, active, locked, sortBy, onSort, onSegment }: {
  def: CustomFieldDefinition;
  entry: string;
  counts: DimensionMatrixCounts | undefined;
  /** A refetch is in flight: the previous counts stay, disabled. */
  busy: boolean;
  active: DimensionMatrixResolution[];
  /** The field's Filter-panel entry has exact choices or another operator, which the matrix cannot apply (#2746). */
  locked: boolean;
  sortBy: "age" | "state" | null;
  onSort: () => void;
  onSegment: (res: DimensionMatrixResolution) => void;
}) {
  const sum = counts ? counts.open + counts.done + counts.na + counts.unset : 0;
  const sortWord = sortBy === "age" ? "Oldest in state" : sortBy === "state" ? "State" : "off";
  const sortLabel = sortBy === "age" ? "Age ↓" : sortBy === "state" ? "State ↓" : "Sort";
  // #3308: the name leads with the visible text (WCAG 2.5.3 Label in Name; axe ignores the arrow), then names the column.
  const sortName = sortBy ? `${sortLabel}, sort by ${def.name}: ${sortWord}` : `Sort by ${def.name}: ${sortWord}`;
  return (
    <div role="columnheader" aria-label={`${def.name}. ${entry}${counts ? `. ${countsLine(counts)}` : ""}`} className="px-3 py-2 border-r border-line-subtle text-sm" data-testid={`matrix-header-${def.id}`}>
      <div className="flex items-start gap-1">
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-fg break-words">{def.name}</p>
          <p className="text-xs text-fg-secondary break-words">{entry}</p>
        </div>
        <button
          type="button"
          onClick={onSort}
          aria-label={sortName}
          title={`Sort: ${sortWord}`}
          className={`shrink-0 px-1 rounded text-xs focus:outline-none focus:ring-2 focus:ring-primary-emphasis hover:bg-surface-hover ${sortBy ? "text-info font-semibold" : "text-fg-secondary"}`}
        >
          {sortLabel}
        </button>
      </div>
      {counts && sum > 0 && (
        <div aria-hidden="true" className="mt-1 flex h-1.5 rounded overflow-hidden bg-surface-hover">
          <span className="bg-fg-secondary" style={{ width: `${(counts.open / sum) * 100}%` }} />
          <span className="bg-success" style={{ width: `${(counts.done / sum) * 100}%` }} />
          <span className="bg-line-strong" style={{ width: `${(counts.na / sum) * 100}%` }} />
        </div>
      )}
      <div className="mt-1 flex flex-wrap gap-x-1 text-xs">
        {COUNT_SEGMENTS.map((s, i) => {
          const n = counts ? counts[s.key] : null;
          const zero = n === 0 && !active.includes(s.res);
          // A locked field's count would toggle a key on an entry the matrix drops whole: nothing visible would change.
          const off = zero || n == null || locked;
          return (
            <Fragment key={s.res}>
              {i > 0 && <span aria-hidden="true" className="text-fg-muted">·</span>}
              <button
                type="button"
                aria-pressed={active.includes(s.res)}
                aria-disabled={off || busy ? true : undefined}
                aria-describedby={locked ? `matrix-locked-${def.id}` : undefined}
                tabIndex={zero || n == null ? -1 : undefined}
                onClick={() => { if (!off && !busy) onSegment(s.res); }}
                className={`rounded min-h-6 [@media(pointer:coarse)]:min-h-11 px-1 inline-flex items-center focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${active.includes(s.res) ? "text-info font-semibold underline" : zero || locked ? "text-fg-muted cursor-default" : "text-fg-secondary hover:text-fg"}`}
              >
                {n ?? "–"} {s.word}
              </button>
            </Fragment>
          );
        })}
      </div>
      {locked && <p id={`matrix-locked-${def.id}`} className="mt-0.5 text-xs text-fg-secondary">Set in Filters with other options</p>}
    </div>
  );
}

const MatrixRow = memo(function MatrixRow({ row, rowIndex, dims, template, focusCol, now, threshold, sittingAfter, columnName, ownerInitials, ownerName, onOpen, peekOpen }: {
  row: DimensionMatrixRow;
  rowIndex: number;
  dims: CustomFieldDefinition[];
  template: string;
  /** The focused column in this row, or -1 when focus is elsewhere (a primitive, so other rows skip re-render). */
  focusCol: number;
  now: number;
  threshold: number;
  sittingAfter: number | null;
  columnName: (id: number) => string;
  ownerInitials: (id: number | null) => string | null;
  ownerName: (id: number | null) => string | null;
  onOpen: (row: number, col: number) => void;
  peekOpen: boolean;
}) {
  const health = rowHealth(row, sittingAfter);
  const tab = (c: number) => (focusCol === c ? 0 : -1);
  return (
    <div role="row" aria-rowindex={rowIndex + 2} data-testid="matrix-row" className={`grid border-b border-line-subtle ${peekOpen ? "outline outline-2 outline-primary-emphasis -outline-offset-2" : ""}`} style={{ gridTemplateColumns: template }}>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events -- Enter and Space reach the grid's roving onKeyDown, which opens the peek for the focused cell */}
      <div
        role="rowheader"
        tabIndex={tab(0)}
        data-r={rowIndex}
        data-c={0}
        onClick={() => onOpen(rowIndex, 0)}
        className="sticky left-0 z-10 min-w-0 bg-surface px-3 py-2 border-r border-line cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        <p className="text-sm font-medium text-fg break-words">{row.title}</p>
        <p className="text-xs text-fg-secondary flex items-center gap-2 flex-wrap">
          <span className="min-w-0 break-words">{columnName(row.column)}</span>
          {row.assignee != null && ownerInitials(row.assignee) && <span aria-label={`Assignee ${ownerName(row.assignee)}`}>{ownerInitials(row.assignee)}</span>}
          {row.child_count != null && row.child_count > 0 && <span>{row.child_count} {row.child_count === 1 ? "child" : "children"}</span>}
          {health.tone === "warning" ? (
            <span className="text-warning font-semibold inline-flex items-center gap-0.5"><WarningIcon size={12} />{health.text}</span>
          ) : (
            <span>{health.text}</span>
          )}
        </p>
      </div>
      {dims.map((d, i) => {
        const cell = row.dimensions[String(d.id)];
        return (
          <MatrixCell
            key={d.id}
            cell={cell}
            dimension={d.name}
            row={row}
            now={now}
            threshold={threshold}
            tabIndex={tab(i + 1)}
            rowIndex={rowIndex}
            col={i + 1}
            ownerInitials={cell ? ownerInitials(cell.owner_id) : null}
            ownerName={cell ? ownerName(cell.owner_id) : null}
            blocksColumn={cell?.blocks_column_id != null ? columnName(cell.blocks_column_id) : null}
            onOpen={onOpen}
          />
        );
      })}
    </div>
  );
});

const CELL_LOOK: Record<DimensionMatrixResolution, string> = {
  open: "bg-surface",
  done: "bg-success/10",
  not_applicable: "bg-canvas",
  not_set: "border border-dashed border-line-strong",
};

const NA_STRIPES = { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 6px, rgb(var(--border-subtle) / 0.7) 6px 8px)" };

const MatrixCell = memo(function MatrixCell({ cell, dimension, row, now, threshold, tabIndex, rowIndex, col, ownerInitials, ownerName, blocksColumn, onOpen }: {
  cell: DimensionMatrixCell | undefined;
  dimension: string;
  row: DimensionMatrixRow;
  now: number;
  threshold: number;
  tabIndex: number;
  rowIndex: number;
  col: number;
  ownerInitials: string | null;
  ownerName: string | null;
  blocksColumn: string | null;
  onOpen: (row: number, col: number) => void;
}) {
  const common = {
    role: "gridcell" as const,
    tabIndex,
    "data-r": rowIndex,
    "data-c": col,
    onClick: () => onOpen(rowIndex, col),
  };
  const focusCls = "focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis cursor-pointer";
  if (!cell) {
    return <div {...common} aria-label={`${dimension}, not in this view, ${row.title}`} className={`px-3 py-2 text-xs text-fg-muted ${focusCls}`}>–</div>;
  }
  const days = cellAgeDays(cell, row, now);
  const stale = isCellStale(cell, days, threshold);
  const lock = cellLocks(cell);
  const label = cellLabel({ dimension, cell, days, stale, ownerInitials, owner: ownerName, blocksColumn, card: row.title });
  const muted = cell.resolution === "done" || cell.resolution === "not_applicable";
  return (
    <div
      {...common}
      aria-label={label}
      data-resolution={cell.resolution}
      data-testid="matrix-cell"
      className={`m-0.5 rounded px-2.5 py-1.5 ${CELL_LOOK[cell.resolution]} ${focusCls}`}
      style={cell.resolution === "not_applicable" ? NA_STRIPES : undefined}
    >
      <p className={`flex items-center gap-1.5 text-sm flex-wrap ${cell.resolution === "open" ? "font-semibold text-fg" : muted ? "text-fg-muted" : "text-fg-secondary"}`}>
        <ResolutionMark res={cell.resolution} />
        <span className="min-w-0 break-words">{cellStateName(cell)}</span>
        {lock && <MatrixLock />}
      </p>
      {/* #3313: the spaces separate the visible words for axe and other name checks, which join text nodes as they
          are. A flex container draws none of them. */}
      {" "}
      <p className="text-xs flex items-center gap-2 mt-0.5">
        {cell.lane_rule ? (
          <span className="text-fg-muted">Lane rule</span>
        ) : stale ? (
          <span className="text-warning font-semibold inline-flex items-center gap-0.5"><ClockIcon />{ageText(days)}</span>
        ) : (
          <span className="text-fg-muted">{ageText(days)}</span>
        )}
        {" "}
        {cellShowsOwner(cell) && !cell.lane_rule && (
          <span className="text-fg-secondary">{ownerInitials ?? "Unassigned"}</span>
        )}
      </p>
    </div>
  );
});

function ResolutionMark({ res }: { res: DimensionMatrixResolution }) {
  if (res === "done") {
    return <svg aria-hidden="true" viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0 text-success" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M3 8.5 6.5 12 13 4.5" /></svg>;
  }
  if (res === "not_applicable") return <span aria-hidden="true" className="w-3 h-0.5 shrink-0 bg-fg-muted" />;
  // Not set: a ring with a center dot, distinct from Open's plain ring.
  if (res === "not_set") {
    return <svg aria-hidden="true" viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0 text-fg-muted" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2"><circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" /></svg>;
  }
  return <span aria-hidden="true" className="w-3 h-3 shrink-0 rounded-full border-2 border-fg" />;
}

function MatrixLock() {
  return <span data-testid="matrix-lock" className="inline-flex text-fg-secondary"><LockIcon size={12} /></span>;
}

function ClockIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="w-3 h-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" />
    </svg>
  );
}

/** The hideable key above the grid (#1924 "Grid"). Shapes, not color, tell the four resolutions apart. */
function MatrixKey() {
  const item = "inline-flex items-center gap-1.5";
  return (
    <div data-testid="matrix-key" className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 text-xs text-fg-secondary border-b border-line bg-surface">
      <span className={item}><ResolutionMark res="open" />Open</span>
      <span className={item}><ResolutionMark res="done" />Done</span>
      <span className={item}><ResolutionMark res="not_applicable" />Not applicable</span>
      <span className={item}><ResolutionMark res="not_set" />Not set</span>
      <span className={`${item} text-warning font-semibold`}><ClockIcon />Stale: unchanged past the board&apos;s threshold</span>
      <span className={item}><MatrixLock />Required to enter a later column</span>
      <span className={item}>Unassigned: no plan owner</span>
      <HelpLink topic="checks" variant="text" />
    </div>
  );
}

/** Dimensions: show/hide and reorder (#1924 "Toolbar"). "Dimensions 4 of 5". */
function DimensionsMenu({ all, shown, onHide, onShow, onMove }: {
  all: CustomFieldDefinition[];
  shown: CustomFieldDefinition[];
  onHide: (id: number) => void;
  onShow: (id: number) => void;
  onMove: (id: number, delta: -1 | 1) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useDropdownEscape(open, () => setOpen(false), triggerRef);
  // Outside click closes the panel (focus stays where the click put it).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const shownIds = new Set(shown.map((d) => d.id));
  const ordered = [...shown, ...all.filter((d) => !shownIds.has(d.id))];
  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={`bg-surface border rounded px-2 py-1 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm outline-none flex items-center gap-1 transition focus:ring-2 focus:ring-primary-emphasis ${shown.length < all.length ? "border-primary-soft text-info" : "border-line-strong text-fg-secondary hover:border-line-emphasis"}`}
      >
        Checks {shown.length} of {all.length}
      </button>
      {open && (
        <div role="dialog" aria-label="Checks" className="absolute left-0 top-full mt-1 z-40 w-72 max-[599px]:fixed max-[599px]:inset-x-4 max-[599px]:top-auto max-[599px]:w-auto max-[599px]:max-h-[50dvh] max-[599px]:overflow-y-auto bg-surface border border-line-strong rounded-lg shadow-lg py-1">
          {ordered.map((d) => {
            const on = shownIds.has(d.id);
            const idx = shown.findIndex((x) => x.id === d.id);
            return (
              <div key={d.id} className="flex items-center gap-2 px-3 py-1.5 text-sm text-fg-secondary">
                <label className="flex-1 min-w-0 flex items-center gap-2">
                  <input type="checkbox" className="shrink-0 accent-primary" checked={on} disabled={on && shown.length === 1} onChange={() => (on ? onHide(d.id) : onShow(d.id))} />
                  <span className="min-w-0 break-words">{d.name}</span>
                </label>
                {on && (
                  <>
                    <button type="button" aria-label={`Move ${d.name} left`} disabled={idx === 0} onClick={() => onMove(d.id, -1)} className="px-1 rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11">←</button>
                    <button type="button" aria-label={`Move ${d.name} right`} disabled={idx === shown.length - 1} onClick={() => onMove(d.id, 1)} className="px-1 rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11">→</button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const BUSY_WAIT = "Analytics is busy. Trying again shortly.";
const BUSY_LOOK = "aria-disabled:opacity-50 aria-disabled:cursor-not-allowed";

/** "Show 50 more" and its failure: one button stays mounted through loading, failure and Retry. */
function MoreRows({ status, waiting, errorKind, count, onMore }: {
  status: "idle" | "loading" | "error";
  waiting: boolean;
  errorKind: AnalyticsErrorKind;
  count: number;
  onMore: () => void;
}) {
  const message = status === "error"
    ? analyticsErrorMessage(errorKind, { noPeriod: true }) ?? "Couldn't load more cards."
    : status === "loading" && waiting ? BUSY_WAIT : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className={message ? "text-sm text-fg-secondary" : "sr-only"}>{message}</p>
      {!(status === "error" && !analyticsErrorRetryable(errorKind)) && (
        <button
          type="button"
          className={`${SECONDARY} ${BUSY_LOOK}`}
          aria-disabled={status === "loading" || undefined}
          onClick={() => { if (status !== "loading") onMore(); }}
        >
          {status === "error" ? "Retry" : status === "loading" ? "Loading…" : `Show ${count} more`}
        </button>
      )}
    </div>
  );
}

const TEXT_MARK: Record<DimensionMatrixResolution, string> = { done: "", open: "○", not_applicable: "–", not_set: "◎" };

/**
 * The phone matrix (#1924 "Phone"): dimension chips pick the one in focus; each card shows that dimension's cell in
 * full and the others as text marks (a check done, ○ open, – n/a, ◎ not set). Tapping a card opens its card detail.
 */
function PhoneMatrixList({ dims, focusId, onFocusDim, status, rows, total, counts, groupLabel, groupOf, now, threshold, ownerInitials, onOpenCard, onRetry, retrying, waiting, moreWaiting, errorKind, moreErrorKind, hasMore, moreStatus, onMore }: {
  dims: CustomFieldDefinition[];
  focusId: number | null;
  onFocusDim: (id: number) => void;
  status: "loading" | "ready" | "error";
  rows: DimensionMatrixRow[];
  total: number;
  counts: Record<string, DimensionMatrixCounts>;
  groupLabel: string;
  groupOf: (r: DimensionMatrixRow) => string | null;
  now: number;
  threshold: number;
  ownerInitials: (id: number | null) => string | null;
  onOpenCard: (id: number) => void;
  onRetry: () => void;
  retrying: boolean;
  waiting: boolean;
  moreWaiting: boolean;
  errorKind: AnalyticsErrorKind;
  moreErrorKind: AnalyticsErrorKind;
  hasMore: boolean;
  moreStatus: "idle" | "loading" | "error";
  onMore: () => void;
}) {
  const focused = dims.find((d) => d.id === focusId) ?? dims[0];
  const failed = status === "error" || retrying;
  let lastGroup: string | null = null;
  return (
    <div data-testid="matrix-phone" className="flex-1 min-h-0 relative overflow-y-auto">
      <div role="group" aria-label="Check in focus" className="flex gap-2 overflow-x-auto px-4 py-2">
        {dims.map((d) => (
          <button
            key={d.id}
            type="button"
            aria-pressed={d.id === focused?.id}
            onClick={() => onFocusDim(d.id)}
            className={`shrink-0 h-11 px-3 text-sm rounded border focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${d.id === focused?.id ? "border-primary-soft text-info font-medium bg-surface" : "border-line-strong text-fg-secondary bg-surface"}`}
          >
            {d.name}
          </button>
        ))}
      </div>
      {focused && status !== "error" && <p className="px-4 text-xs text-fg-secondary">{countsLine(counts[String(focused.id)]) || "Counts loading"}</p>}
      {status === "ready" && total > 0 && (
        <p className="px-4 py-1 text-xs text-fg-secondary break-words">Showing {total} {total === 1 ? "card" : "cards"} · {groupLabel} · {focused?.name} in focus</p>
      )}
      {status === "loading" && <p className="px-4 py-3 text-sm text-fg-secondary">{waiting ? BUSY_WAIT : "Loading cards…"}</p>}
      <div role="alert" className={failed ? "px-4 py-3 flex flex-wrap items-center gap-2 text-sm text-fg" : "sr-only"}>
        {status === "error" ? analyticsErrorMessage(errorKind, { noPeriod: true }) ?? "Couldn't load the matrix" : null}
        {failed && (retrying || analyticsErrorRetryable(errorKind)) && (
          <button type="button" className={`${SECONDARY} ${BUSY_LOOK}`} aria-disabled={retrying || undefined} onClick={onRetry}>Try again</button>
        )}
      </div>
      <ul className="px-4 pb-4 space-y-2">
        {status === "ready" && rows.map((r) => {
          const g = groupOf(r);
          const head = g != null && g !== lastGroup ? g : null;
          lastGroup = g;
          const cell = focused ? r.dimensions[String(focused.id)] : undefined;
          const days = cell ? cellAgeDays(cell, r, now) : null;
          const stale = cell ? isCellStale(cell, days, threshold) : false;
          const others = dims.filter((d) => d.id !== focused?.id);
          return (
            <Fragment key={r.id}>
              {head && <li className="pt-2 text-xs font-semibold text-fg-secondary break-words">{head}</li>}
              <li>
                <button
                  type="button"
                  onClick={() => onOpenCard(r.id)}
                  className="w-full text-left bg-surface border border-line rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                >
                  <span className="block text-sm font-medium text-fg break-words">{r.title}</span>
                  {cell && focused && (
                    <span className="flex items-center gap-1.5 text-sm text-fg-secondary">
                      <ResolutionMark res={cell.resolution} />
                      <span className="min-w-0 break-words">{focused.name}: {cellStateName(cell)} · {cell.lane_rule ? "Lane rule" : ageText(days)}</span>
                      {stale && <span className="text-warning font-semibold">stale</span>}
                      {cellShowsOwner(cell) && !cell.lane_rule && <span>· {ownerInitials(cell.owner_id) ?? "Unassigned"}</span>}
                    </span>
                  )}
                  {others.length > 0 && (
                    <span className="block text-xs text-fg-muted">
                      {others.map((d) => {
                        const c = r.dimensions[String(d.id)];
                        if (!c) return null;
                        return (
                          <span key={d.id} className="mr-3 inline-block max-w-full">
                            {c.resolution === "done" ? <><CheckIcon size={12} className="mr-1" /><span className="sr-only">Done: </span></> : `${TEXT_MARK[c.resolution]} `}{d.name}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </button>
              </li>
            </Fragment>
          );
        })}
      </ul>
      {status === "ready" && hasMore && (
        <div className="px-4 pb-4">
          <MoreRows status={moreStatus} waiting={moreWaiting} errorKind={moreErrorKind} count={Math.min(MATRIX_PAGE_SIZE, total - rows.length)} onMore={onMore} />
        </div>
      )}
    </div>
  );
}

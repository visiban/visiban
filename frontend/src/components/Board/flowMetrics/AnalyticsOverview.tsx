import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BoardSlice } from "./analyticsUrlState";
import type { ReactNode, RefObject } from "react";
import type { FlowFilters } from "../../../api/flowMetrics";
import type { Column, CustomFieldDefinition, FlowCumulativeFlow, FlowCycleTime, FlowThroughput, FlowWipAge } from "../../../types";
import type { ChartPanelView } from "../../Common/Chart";
import AnalyticsFilterBar from "./AnalyticsFilterBar";
import { NO_BREAKDOWN, breakdownFields, breakdownKey, breakdownNote, breakdownNoun, breakdownParams } from "./breakdown";
import type { Breakdown } from "./breakdown";
import GroupLegend from "./GroupLegend";
import AttentionSection from "./AttentionSection";
import BlockedSection from "./BlockedSection";
import BottleneckPanel from "./BottleneckPanel";
import ParentBreakdownPanel from "./ParentBreakdownPanel";
import { bottleneckParentLine } from "./parentBreakdown";
import { buildColumnSelection, resolveDrillLink } from "./columnDrill";
import {
  CumulativeFlowPanel, CycleTimePanel, PanelPlaceholder, RegionSlot, ThroughputPanel, WipAgePanel,
} from "./FlowChartPanels";
import { NoHistoryState, NoMatchState, isNarrowed } from "./FlowEmptyStates";
import { parentTermOf } from "./useFlowParents";
import type { FlowParentsState } from "./useFlowParents";
import FlowDrillDrawer from "./FlowDrillDrawer";
import FlowSection from "./FlowSection";
import { resolveZone } from "./flowFormat";
import { getBoardAnalytics } from "../../../api/boards";
import { exportCsv, exportNeedsRefetch, loadViewMode, saveViewMode } from "./heatmap";
import type { AnalyticsData, ViewMode } from "./heatmap";
import HeadlineTiles from "./HeadlineTiles";
import { DEFAULT_DAYS } from "./useAnalyticsFilters";
import { UNAPPLIED_NOTE, useAnalyticsOverviewData } from "./useAnalyticsOverviewData";
import { useAnalyticsHeatmapData } from "./useAnalyticsHeatmapData";
import type { AnalyticsErrorKind } from "../../../api/analyticsErrors";
import { analyticsErrorKind, analyticsErrorMessage, analyticsErrorRetryable, cancelableWait, isParentRejection, withAnalyticsBusyRetry, worstAnalyticsErrorKind } from "../../../api/analyticsErrors";
import ThroughputForecast from "./ThroughputForecast";
import { useFlowDrill } from "./useFlowDrill";
import type { DrillLink } from "./analyticsUrlState";
import { periodKey } from "./analyticsUrlState";

interface Props {
  boardId: number;
  filters: FlowFilters;
  onFiltersChange: (filters: FlowFilters) => void;
  swimlanes: { id: number; name: string }[];
  labels: { id: number; name: string }[];
  /** The board's columns, for WIP limits (matched on `uid`). */
  /** `sub_columns` (optional) names a split stage's sub-columns in the drawer's time-per-column split (#2765), not in its moves (#3713). */
  columns?: (Pick<Column, "uid" | "wip_limit"> & Partial<Pick<Column, "id" | "sub_columns">> & { name?: string })[];
  currentUserRole?: string | null;
  /** #2913: admins only, the heatmap's "Edit column thresholds". */
  onEditThresholds?: () => void;
  onOpenCard?: (cardId: number) => void;
  /** #3103: Open on board passes the slice being read, so the board narrows to it. */
  onGoToBoard?: (slice?: BoardSlice) => void;
  /** Where focus goes when Retry is pressed, so it does not drop to <body>. */
  headingRef?: RefObject<HTMLElement | null>;
  /**
   * The board's card custom fields (#2268). Dropdown and checkbox ones become "Break down by"
   * entries. Card fields carry no admin-only flag, so every role sees the same list.
   */
  customFields?: Pick<CustomFieldDefinition, "id" | "name" | "field_type" | "position">[];
  /**
   * The "Break down by" choice, when the page keeps it in the URL (#2318). Omitted, the Overview
   * keeps its own, as before.
   */
  breakdown?: Breakdown;
  onBreakdownChange?: (breakdown: Breakdown) => void;
  /** Reports the filters the numbers on screen were fetched for, and when they arrived, so the page's title row names that period. */
  onFetchedFilters?: (filters: FlowFilters | null, fetchedAt: number | null) => void;
  /**
   * #3104: the title row's Refresh count. A new value fetches the Overview again at once (and the
   * heatmap, when its Table view is open or next opens), like a Retry; nothing else refetches on its own.
   */
  refreshToken?: number;
  /** #3104: whether a request for the Overview is running, so the title row's Refresh waits for it. */
  onLoadingChange?: (loading: boolean) => void;
  /** The parents the viewer can open (#2754), read once by the page: the Parent filter and breakdown entry. */
  parents?: FlowParentsState;
  /** Called with the filtered parent's id when the server refuses it (the one `parent_id` 400, #2754). */
  onParentRejected?: (parentId: number) => void;
  /** #2051 — the board's zone; a change refetches because every bucket moves. */
  timeZone?: string | null;
  /** #2931: the board's resolved commitment column name, null when unset or stale. */
  commitmentColumnName?: string | null;
  /** The column drill the URL names now (#2765): the drawer follows it, opening once the page's numbers settle. */
  drillLink?: DrillLink | null;
  /** Reports the open column drill (and its expanded card) so the page can keep it in the URL. */
  onDrillLinkChange?: (link: DrillLink | null) => void;
  /** Copies the shareable link to the open drill; omitted where the page has no URL to share. */
  onCopyDrillLink?: () => Promise<void>;
}

/** The export's failure copy: a refusal gets its own words, and "Try again" only when retrying can help (#2428, #2645). */
function exportFailedMessage(kind: AnalyticsErrorKind | "empty" | null): string {
  // The heatmap is fetched on demand (#2778), so the button cannot know beforehand that there is nothing to export.
  if (kind === "empty") return "Nothing to export for these filters.";
  const own = kind === null ? null : analyticsErrorMessage(kind);
  if (own) return own;
  return "Export failed. Try again.";
}

function isEmpty(cycle: FlowCycleTime, throughput: FlowThroughput, cumulative: FlowCumulativeFlow, age: FlowWipAge) {
  return (
    cycle.sample_size === 0
    && throughput.total === 0
    && age.sample_size === 0
    && cumulative.days.every((day) => Object.values(day.counts).every((count) => count === 0))
  );
}

/** The same value while its content is the same: a board update hands down new arrays (#2786). */
function useSameContent<T>(value: T): T {
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- key is the value's identity
  return useMemo(() => value, [key]);
}

/** `fn` under one identity for the component's life, or undefined when there is none (#2786). */
function useStableCallback<A extends unknown[]>(fn: ((...args: A) => void) | undefined) {
  const latest = useRef(fn);
  useLayoutEffect(() => { latest.current = fn; });
  const [stable] = useState(() => (...args: A) => latest.current?.(...args));
  return fn ? stable : undefined;
}

const PANELS = ["throughput", "cycle", "flow", "cumulative", "age"] as const;

/** Two equal columns from `lg`, one below; every child may shrink (no sideways page scroll). */
function ChartRow({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">{children}</div>;
}

/**
 * One of the Overview's four questions (#2457): what is happening, how fast,
 * where work is stuck, why it is stuck. A heading and a line of context over
 * the panels that answer it; no panel is added or hidden by the grouping.
 */
function AnalyticsQuestion({ id, title, hint, children }: { id: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`analytics-q-${id}`} className="flex flex-col gap-3 min-w-0" data-testid={`analytics-q-${id}`}>
      <div>
        <h2 id={`analytics-q-${id}`} className="text-base font-semibold text-fg">{title}</h2>
        <p className="text-xs text-fg-tertiary">{hint}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * The Analytics tab's Overview (#448, #2261): the filter bar, then one region
 * per slot of the build spec (`docs/development/analytics-redesign.md`).
 *
 * One tree with fixed positions: every region is always rendered and shows its
 * own skeleton, failure or data inside its own frame, so a chart never changes
 * position when a sibling changes state (React would remount it). A refetch
 * keeps the previous answers on screen, dimmed, until the new ones are in.
 */
export default function AnalyticsOverview({
  boardId, filters, onFiltersChange, swimlanes: swimlanesProp, labels: labelsProp, columns: columnsProp = [], currentUserRole = null,
  onOpenCard: onOpenCardProp, onEditThresholds, onGoToBoard: onGoToBoardProp, headingRef, onFetchedFilters, customFields = [], breakdown: breakdownProp, onBreakdownChange, timeZone, commitmentColumnName,
  parents = { status: "loading" }, onParentRejected, drillLink = null, onDrillLinkChange, onCopyDrillLink,
  refreshToken = 0, onLoadingChange,
}: Props) {
  const swimlanes = useSameContent(swimlanesProp);
  const labels = useSameContent(labelsProp);
  const columns = useSameContent(columnsProp);
  const onOpenCard = useStableCallback(onOpenCardProp);
  const onGoToBoard = useStableCallback(onGoToBoardProp);
  const rejectParent = useStableCallback(onParentRejected);
  const [ownBreakdown, setOwnBreakdown] = useState<Breakdown>(NO_BREAKDOWN);
  const breakdown = breakdownProp ?? ownBreakdown;
  // Which group is isolated (its index in the response's groups); changing the breakdown clears it.
  const [isolated, setIsolated] = useState<number | null>(null);
  const setBreakdown = (next: Breakdown) => {
    setIsolated(null);
    if (onBreakdownChange) onBreakdownChange(next); else setOwnBreakdown(next);
  };
  const fields = useMemo(() => breakdownFields(customFields), [customFields]);
  // "Break down by" > Parent (#2754): offered only when a card here has a parent the viewer can
  // open. A failed read leaves the entry out; the rest of the page does not depend on it.
  const parentTerm = parentTermOf(parents);
  const bKey = breakdownKey(breakdown);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- bKey is the breakdown's identity; the object is rebuilt only when it changes
  const grouping = useMemo(() => breakdownParams(breakdown), [bKey]);
  // One retry counter per request (#2809): Retry re-sends only the request that failed.
  const [overviewAttempt, setOverviewAttempt] = useState(0);
  const [heatmapAttempt, setHeatmapAttempt] = useState(0);
  // Here, not in the panels, so a panel's Chart | Table choice outlives a refetch.
  const [views, setViews] = useState<Record<string, ChartPanelView>>({});
  const [mode, setModeState] = useState<ViewMode>(() => loadViewMode(boardId));
  // A Refresh (#3104) is one more attempt for each request: it goes at once, not after the filter debounce.
  const overview = useAnalyticsOverviewData(boardId, filters, overviewAttempt + refreshToken, grouping, timeZone);
  const { results, fetchedFilters, loading } = overview;
  // A parent hidden or moved after the page read the list: the server's one 400 (#2754) hands the
  // page to its "isn't on this board" state rather than a failure line. Read from the requested
  // filters once the request ends: after a failed refetch `fetchedFilters` stays the last load's (#2786).
  const rejectedParent = !loading && filters.parentId != null && overview.errors.some((error) => isParentRejection(error)) ? filters.parentId : null;
  useEffect(() => {
    if (rejectedParent !== null) onParentRejected?.(rejectedParent);
  }, [rejectedParent, onParentRejected]);
  // After a failed refetch the charts on screen are still the last load's, so everything fetched beside
  // them (the table's rows, a day's cards, an export) asks for those filters, not the selection (#2786).
  const dataFilters = overview.stale && fetchedFilters ? fetchedFilters : filters;
  // The heatmap loads only while the "How work flows" Table view is open (#2778), after the Overview's own request.
  const tableOpen = views.flow === "table";
  const heatmap = useAnalyticsHeatmapData(boardId, dataFilters, { wanted: tableOpen, paused: loading, attempt: heatmapAttempt + refreshToken, timeZone });

  // Layout effect: the title row must name the period in the same frame as its numbers (#2814).
  useLayoutEffect(() => { onFetchedFilters?.(fetchedFilters, overview.fetchedAt); }, [fetchedFilters, overview.fetchedAt, onFetchedFilters]);
  // The heatmap too (perf-check): a Refresh mid-load would abort it while the server still holds its slot.
  useLayoutEffect(() => { onLoadingChange?.(loading || heatmap.loading); }, [loading, heatmap.loading, onLoadingChange]);

  const cycle = results?.cycle.data;
  const throughput = results?.throughput.data;
  const cumulative = results?.cumulative.data;
  const wipAge = results?.wipAge.data;
  const dwell = results?.dwell.data;
  const attention = results?.attention.data;
  const analytics = heatmap.result?.data;

  const {
    drill, setDrill, cards, closeDrill, selectCycleSample, selectThroughputSample, selectAgeSample, selectDay,
  } = useFlowDrill(boardId, dataFilters, { cycle, throughput, cumulative, wipAge, attention }, timeZone);
  // Instants (a completion, a transition, an axis tick) read in the board zone; bucket days stay UTC labels (#2051).
  const zone = resolveZone(timeZone ?? "UTC");

  const setMode = useCallback((next: ViewMode) => {
    saveViewMode(boardId, next);
    setModeState(next);
  }, [boardId]);

  // One handler per panel for the page's life: a new closure each render would defeat the panels' memo (#2786).
  const [viewHandlers] = useState(() => Object.fromEntries(
    PANELS.map((panel) => [panel, (view: ChartPanelView) => setViews((current) => ({ ...current, [panel]: view }))]),
  ) as Record<(typeof PANELS)[number], (view: ChartPanelView) => void>);
  const panelView = (panel: (typeof PANELS)[number]) => ({
    view: views[panel] ?? ("chart" as ChartPanelView),
    onViewChange: viewHandlers[panel],
  });

  // Period-labelled copy names the period the numbers on screen were fetched for, not the live selection.
  const shownDays = (fetchedFilters ?? filters).days;
  const busy = loading && results !== null;
  const settled = results !== null;
  // The empty block follows the data on screen, so its chips and copy follow the filters that data was fetched
  // for, not the live selection: otherwise a pending refetch would show the wrong state.
  const shownFilters = fetchedFilters ?? filters;
  // The filter bar can name a selection (or a breakdown) the kept numbers were never computed for.
  const differs = (shown: FlowFilters) => periodKey(shown) !== periodKey(filters) || shown.swimlaneId !== filters.swimlaneId || shown.labelId !== filters.labelId
    || (shown.parentId ?? null) !== (filters.parentId ?? null)
    || (shown.excludeExternalBlocks === true) !== (filters.excludeExternalBlocks === true);
  const unapplied = differs(shownFilters) || JSON.stringify(overview.fetchedGrouping) !== JSON.stringify(grouping);
  // Board-wide WIP-limit wording follows the same fetched filters: the dimmed data on screen was not narrowed by the live selection.
  // The empty block's chips are built from the filters on screen. Apply only what a chip changed, so
  // after a failed refetch it does not undo the newer selection in the filter bar (#2786).
  const changeFromShown = (next: FlowFilters) => {
    const parentId = (next.parentId ?? null) === (shownFilters.parentId ?? null) ? filters.parentId : next.parentId;
    // #3105: a chip that changed the period (Show last 90 days) drops a window; otherwise keep the live one.
    const period = periodKey(next) === periodKey(shownFilters)
      ? { days: filters.days, ...(filters.fromDate && filters.toDate && { fromDate: filters.fromDate, toDate: filters.toDate }) }
      : { days: next.days, ...(next.fromDate && next.toDate && { fromDate: next.fromDate, toDate: next.toDate }) };
    onFiltersChange({
      ...period,
      swimlaneId: next.swimlaneId === shownFilters.swimlaneId ? filters.swimlaneId : next.swimlaneId,
      labelId: next.labelId === shownFilters.labelId ? filters.labelId : next.labelId,
      ...(parentId != null && { parentId }),
      // A chip never changes how blocks are counted (#3020): keep the live option.
      ...(filters.excludeExternalBlocks && { excludeExternalBlocks: true }),
    });
  };
  // "Cycle time by <term>" (#2754): a parent's name narrows the Overview to its children.
  const selectParent = useCallback((parentId: number) => {
    headingRef?.current?.focus();
    onFiltersChange({
      ...filters, parentId,
    });
  }, [filters, onFiltersChange, headingRef]);
  // A parent's children (#2754) are a slice too: a board-wide WIP limit means nothing against them.
  const filtered = shownFilters.swimlaneId !== null || shownFilters.labelId !== null || shownFilters.parentId != null;
  const narrowed = isNarrowed(shownFilters);
  // #3103: Open on board lands on the slice being read; "Go to board" (no history yet) has none.
  const goToBoard = useCallback(() => onGoToBoard?.(), [onGoToBoard]);
  const goToBoardSlice = useCallback(
    () => onGoToBoard?.({ swimlaneId: shownFilters.swimlaneId, labelId: shownFilters.labelId, parentId: shownFilters.parentId ?? null }),
    [onGoToBoard, shownFilters.swimlaneId, shownFilters.labelId, shownFilters.parentId],
  );
  // #3132: a heatmap cell passes its row's swimlane, so the drawer lists the cards its figure averages.
  const openColumn = useCallback(
    (uid: string, lane?: { id: number; name: string }) => setDrill(buildColumnSelection(uid, { cumulative, dwell, wipAge, columns, days: shownDays, fromDate: shownFilters.fromDate, toDate: shownFilters.toDate, lane }, filtered)),
    [setDrill, cumulative, dwell, wipAge, columns, filtered, shownDays, shownFilters.fromDate, shownFilters.toDate],
  );
  // The column drill and the URL (#2765): the URL is the one source of truth, and these two
  // effects keep the drawer and it in step. Each acts only when its own side changed, so neither
  // undoes the other's change while the second one catches up. `seenUrl` is the URL drill this
  // drawer last matched; it starts empty, so a drill the URL already names on mount is opened.
  const urlKey = drillLink ? `${drillLink.column}|${drillLink.card ?? ""}` : "";
  // A swimlane-scoped drill (#3132) is not linkable: the link names a column only, so it stays out of the URL.
  const linkable = drill?.kind === "column" && !drill.lane;
  const drillColumn = linkable ? drill.uid : null;
  const drillCard = linkable ? drill.expanded ?? null : null;
  const drillKey = drillColumn === null ? "" : `${drillColumn}|${drillCard ?? ""}`;
  const seenUrl = useRef("");
  const seenDrill = useRef(drillKey);
  // URL → drawer: a link, Back or Forward. Closing needs no data. Opening waits for the settled
  // results: before then there is nothing to resolve it against, and the drill hook's
  // close-on-filter-change would wipe it on mount.
  useEffect(() => {
    if (urlKey === seenUrl.current) return;
    if (urlKey === drillKey) { seenUrl.current = urlKey; return; }
    if (!drillLink) {
      seenUrl.current = "";
      if (drill?.kind === "column") closeDrill();
      return;
    }
    if (loading || !wipAge || !dwell) return;
    seenUrl.current = urlKey;
    const selection = resolveDrillLink(drillLink, { cumulative, dwell, wipAge, columns, days: shownDays, fromDate: shownFilters.fromDate, toDate: shownFilters.toDate }, filtered);
    // An unknown column is ignored, and its params dropped.
    if (selection) setDrill(selection); else onDrillLinkChange?.(null);
  }, [urlKey, drillKey, drillLink, drill, loading, wipAge, dwell, cumulative, columns, shownDays, shownFilters.fromDate, shownFilters.toDate, filtered, setDrill, closeDrill, onDrillLinkChange]);
  // Drawer → URL: the reader opened, expanded, collapsed or closed a column drill. Left alone while
  // a URL drill is still waiting to open, so a link survives the first load.
  useEffect(() => {
    if (drillKey === seenDrill.current) return;
    seenDrill.current = drillKey;
    if (urlKey !== seenUrl.current || drillKey === urlKey) return;
    onDrillLinkChange?.(drillColumn === null ? null : { column: drillColumn, card: drillCard });
  }, [drillKey, urlKey, drillColumn, drillCard, onDrillLinkChange]);
  const empty = cycle && throughput && cumulative && wipAge ? isEmpty(cycle, throughput, cumulative, wipAge) : false;
  // The heatmap's failure joins the page's failure line (and its Retry) only while its view is on screen.
  const heatmapError = tableOpen && !empty ? heatmap.result?.error : undefined;
  const failed = overview.failed || heatmapError !== undefined;
  const failedKind = heatmapError === undefined ? overview.failedKind : worstAnalyticsErrorKind([...overview.errors, heatmapError]);
  // What the failure line says: which part of the page is the last load's, and whether it lags the controls.
  const failureText = () => {
    const own = analyticsErrorMessage(failedKind);
    const lead = own ?? "Could not refresh analytics.";
    if (overview.stale) {
      return empty
        ? `${lead} The message below is from the last load.${unapplied ? " It does not reflect your latest filter change." : ""}`
        : `${lead} The numbers below are from the last load.${unapplied ? UNAPPLIED_NOTE : ""}`;
    }
    // Only the table's refetch failed: the charts are current, its rows are not.
    if (!overview.failed && analytics) {
      return `${lead} The table's rows are from the last load.${heatmap.fetchedFilters && differs(heatmap.fetchedFilters) ? UNAPPLIED_NOTE : ""}`;
    }
    return own ?? "Some panels failed to load.";
  };
  // The legend and colors follow the grouping on screen (the data's), not the live selection, like every other fetched-state label.
  const legendGrouping = (cycle?.grouping ?? throughput?.grouping ?? wipAge?.grouping ?? dwell?.grouping) ?? null;
  const legendGroups = legendGrouping && legendGrouping.groups.length > 0 ? legendGrouping.groups : null;
  const noun = legendGrouping ? breakdownNoun(legendGrouping, customFields.find((f) => f.id === legendGrouping.field_id)?.name, parentTerm) : undefined;
  // Isolation is an index into the groups on screen: drop it when the groups themselves change (a filter can reorder them).
  const groupSignature = legendGroups?.map((g) => g.key ?? "other").join("|") ?? "";
  useEffect(() => { setIsolated(null); }, [groupSignature]);
  const canExport = currentUserRole === "admin" || currentUserRole === "site_admin";
  // The rows on screen can be exported as they are when they were fetched for the filters on screen, in the board's zone.
  const heatmapFilters = heatmap.fetchedFilters;
  const exportable = analytics?.swimlanes?.length && heatmapFilters !== null
    && periodKey(heatmapFilters) === periodKey(shownFilters) && heatmapFilters.swimlaneId === shownFilters.swimlaneId
    && heatmapFilters.labelId === shownFilters.labelId
    && (heatmapFilters.parentId ?? null) === (shownFilters.parentId ?? null)
    && (heatmapFilters.excludeExternalBlocks === true) === (shownFilters.excludeExternalBlocks === true) && heatmap.fetchedTimeZone === timeZone ? analytics : null;
  const [exportFailed, setExportFailed] = useState<AnalyticsErrorKind | "empty" | null>(null);
  // A failure belongs to the filters and board zone it was raised for: new ones make it stale (#2548, #2051).
  const shownKey = `${periodKey(shownFilters)}|${periodKey(filters)}|${shownFilters.days}|${shownFilters.swimlaneId}|${shownFilters.labelId}|${shownFilters.parentId ?? ""}|${shownFilters.excludeExternalBlocks === true}|${filters.days}|${filters.swimlaneId}|${filters.labelId}|${filters.parentId ?? ""}|${filters.excludeExternalBlocks === true}|${timeZone}`;
  // The heatmap on screen may show only some swimlanes (#2548); the CSV is every
  // swimlane, so a capped response is fetched again without `limit`, for the
  // filters the rows on screen were fetched for.
  const [exporting, setExporting] = useState(false);
  // The ref is the guard (a second click in the same tick still sees the old state); the state only drives aria-disabled.
  const exportRequest = useRef<AbortController | null>(null);
  // New filters or board zone, or leaving the page, abort the export (its busy retry and wait too) and free the button (#2776).
  useEffect(() => {
    setExportFailed(null);
    return () => {
      exportRequest.current?.abort();
      exportRequest.current = null;
      setExporting(false);
    };
  }, [shownKey]);
  // With no rows loaded (the Table view never opened, #2778), Export fetches every row itself: one request.
  const exportHeatmap = async (data: AnalyticsData | null) => {
    if (exportRequest.current) return;
    setExportFailed(null);
    if (data && !exportNeedsRefetch(data)) {
      exportCsv(data, mode, heatmap.fetchedFilters);
      return;
    }
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    try {
      // The same refusal rules as every other analytics fetch (#2428, #2645): a busy answer is retried once.
      const full = await withAnalyticsBusyRetry(() => getBoardAnalytics(
        boardId, shownFilters.days, undefined, {
          swimlaneId: shownFilters.swimlaneId, labelId: shownFilters.labelId, parentId: shownFilters.parentId ?? null,
          excludeExternalBlocks: shownFilters.excludeExternalBlocks === true,
          fromDate: shownFilters.fromDate, toDate: shownFilters.toDate,
        },
        undefined, { signal: controller.signal },
      ), cancelableWait, controller.signal) as AnalyticsData | null;
      if (controller.signal.aborted) return;
      if (full?.swimlanes?.length) exportCsv(full, mode, shownFilters);
      else setExportFailed("empty");
    } catch (err) {
      if (!controller.signal.aborted) setExportFailed(analyticsErrorKind(err));
    } finally {
      if (exportRequest.current === controller) {
        exportRequest.current = null;
        setExporting(false);
      }
    }
  };

  // One always-mounted status region: only its text changes, so each message is announced.
  let status = "";
  if (loading) status = results === null ? "Loading flow metrics" : "Updating";
  else if (exportFailed === "empty") status = exportFailedMessage(exportFailed);
  else if (tableOpen && heatmap.result === undefined) status = "Loading analytics";
  else if (empty) status = narrowed ? "No cards match these filters" : "Nothing has moved yet";

  return (
    <div className="flex flex-col gap-4 min-w-0" data-testid="flow-metrics">
      <AnalyticsFilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        swimlanes={swimlanes}
        labels={labels}
        breakdown={breakdown}
        onBreakdownChange={setBreakdown}
        breakdownFields={fields}
        parentTerm={parentTerm}
        parents={parents.status === "ready" ? parents.data : undefined}
        onBeforeParentClear={() => headingRef?.current?.focus()}
        timeZone={zone}
        actions={canExport && settled ? (
          <>
          {exportFailed === "empty" && <span aria-hidden="true" className="text-sm text-fg-tertiary" data-testid="export-csv-empty">{exportFailedMessage(exportFailed)}</span>}
          <span role="alert" className={(exportFailed !== null && exportFailed !== "empty") ? "text-sm text-danger-on-tint" : "sr-only"} data-testid={(exportFailed !== null && exportFailed !== "empty") ? "export-csv-failed" : undefined}>{(exportFailed !== null && exportFailed !== "empty") ? exportFailedMessage(exportFailed) : null}</span>
          <button
            type="button"
            onClick={() => { void exportHeatmap(exportable); }}
            aria-disabled={exporting || undefined}
            aria-busy={exporting || undefined}
            className="text-sm px-3 py-1.5 rounded border border-line-strong bg-surface text-fg-secondary hover:bg-surface-hover hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
          >
            {exporting ? "Exporting…" : "Export CSV"}
          </button>
          </>
        ) : undefined}
      />
      {legendGroups && legendGrouping && !empty && (
        <GroupLegend
          groups={legendGroups}
          noun={noun ?? "group"}
          note={breakdownNote(legendGrouping.by === "custom_field" ? "custom_field" : legendGrouping.by)}
          isolated={isolated}
          onIsolate={setIsolated}
        />
      )}
      {legendGrouping && !legendGroups && !empty && (
        // A breakdown with no groups would otherwise draw exactly like None, with nothing to say why.
        <p role="status" className="text-sm text-fg-tertiary" data-testid="group-legend-empty">
          No cards in this view have a {noun ?? "group"} to break down by.
        </p>
      )}
      <p role="status" className="sr-only">
        {status}
      </p>
      {/* Gone while reloading, so a Retry that fails the same way is announced again (#2786). */}
      {failed && !loading && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-danger-on-tint" role="alert">
            {failureText()}
          </p>
          {/* Too much history is not retried: the same request would be refused again (#2428). */}
          {analyticsErrorRetryable(failedKind) && (
            <button
              type="button"
              onClick={() => {
                // The button unmounts once the panels load, which would drop focus to <body>.
                headingRef?.current?.focus();
                if (overview.failed) setOverviewAttempt((n) => n + 1);
                if (heatmapError !== undefined) setHeatmapAttempt((n) => n + 1);
              }}
              className="px-3 py-1.5 text-sm rounded border border-line-strong bg-surface text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              Retry
            </button>
          )}
        </div>
      )}
      {empty ? (
        // Nothing to draw: one block in place of regions 5 to 9. Going from here to data remounts
        // the charts, which is safe because it follows the data itself, not a sibling's state.
        <div aria-busy={busy} className={`min-w-0 transition-opacity motion-reduce:transition-none ${busy ? "opacity-60" : ""}`}>
          {narrowed
            ? <NoMatchState filters={shownFilters} swimlanes={swimlanes} labels={labels} onFiltersChange={changeFromShown} onClearAll={() => onFiltersChange({ days: DEFAULT_DAYS, swimlaneId: null, labelId: null })}
                parentTitle={parents.status === "ready" ? parents.data.parents.find((p) => p.id === shownFilters.parentId)?.title : undefined} onBeforeChange={() => headingRef?.current?.focus()} />
            : <NoHistoryState onGoToBoard={onGoToBoard && goToBoard} />}
        </div>
      ) : (
        <>
          <AnalyticsQuestion id="happening" title="What is happening?" hint="Where the bottleneck is, and the headline numbers.">
            <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 min-w-0">
              <RegionSlot busy={busy} className="lg:col-span-2">
                <BottleneckPanel
                  cumulative={cumulative}
                  dwell={dwell}
                  cycle={cycle}
                  wipAge={wipAge}
                  columns={columns}
                  filtered={filtered}
                  failed={settled && !cumulative}
                  onOpenColumn={openColumn}
                  onGoToBoard={onGoToBoard && goToBoardSlice}
                  parentLine={bottleneckParentLine(wipAge, cumulative?.bottleneck_column_uid ?? null)}
                />
              </RegionSlot>
              <RegionSlot busy={busy} className="lg:col-span-3">
                <HeadlineTiles
                  cycle={cycle}
                  throughput={throughput}
                  wipAge={wipAge}
                  blocked={results?.blocked.data}
                  columns={columns}
                  filtered={filtered}
                  settled={settled}
                />
              </RegionSlot>
            </div>
          </AnalyticsQuestion>
          <AnalyticsQuestion id="fast" title="How fast does work move?" hint="How long finished work took, how much finishes each week, and what that pace means for what comes next.">
            <ChartRow>
              <RegionSlot busy={busy}>
                {throughput
                  ? <ThroughputPanel {...panelView("throughput")} data={throughput} onSelect={selectThroughputSample} noun={noun} isolated={isolated} />
                  : <PanelPlaceholder title="Throughput" failed={settled} />}
              </RegionSlot>
              <RegionSlot busy={busy}>
                {cycle
                  ? <CycleTimePanel {...panelView("cycle")} data={cycle} cards={cards} days={shownDays} fetchedAt={overview.fetchedAt ?? undefined} onSelect={selectCycleSample} noun={noun} isolated={isolated} timeZone={zone} commitmentColumnName={commitmentColumnName} fromDate={shownFilters.fromDate} toDate={shownFilters.toDate} />
                  : <PanelPlaceholder title="Cycle time" failed={settled} />}
              </RegionSlot>
            </ChartRow>
            {(cycle?.grouping?.by === "parent" || cycle?.grouping?.by === "custom_field") && (
              <RegionSlot busy={busy}>
                <ParentBreakdownPanel grouping={cycle.grouping} term={parentTerm} noun={noun} onSelectParent={selectParent} activeParentId={shownFilters.parentId ?? null} isolated={isolated} />
              </RegionSlot>
            )}
            {/* Not in a RegionSlot: a filter change clears the forecast instead of dimming it (#1100). */}
            <ThroughputForecast
              boardId={boardId}
              filters={dataFilters}
              swimlanes={swimlanes}
              labels={labels}
              parentTitle={parents.status === "ready" ? parents.data.parents.find((p) => p.id === dataFilters.parentId)?.title : undefined}
              timeZone={zone}
              refreshToken={refreshToken}
              paused={loading || heatmap.loading}
              onParentRejected={rejectParent}
            />
          </AnalyticsQuestion>
          <AnalyticsQuestion id="stuck" title="Where is work stuck?" hint="Which columns queue, and which in-progress cards are getting old.">
            <RegionSlot busy={busy || (tableOpen && heatmap.loading && heatmap.result !== undefined)}>
              <FlowSection
                analytics={heatmap.result}
                analyticsDays={heatmap.fetchedFilters?.days}
                analyticsRange={heatmap.fetchedFilters ?? undefined}
                cumulative={cumulative}
                dwell={dwell}
                wipAge={wipAge}
                throughput={throughput}
                columns={columns}
                mode={mode}
                onModeChange={setMode}
                {...panelView("flow")}
                filters={shownFilters}
                filtered={filtered}
                settled={settled}
                onOpenColumn={openColumn}
                isolated={isolated}
                breakdownNoun={noun}
                canExport={canExport}
                onEditThresholds={canExport ? onEditThresholds : undefined}
                timeZone={zone}
              />
            </RegionSlot>
            <ChartRow>
              <RegionSlot busy={busy}>
                {cumulative
                  ? <CumulativeFlowPanel {...panelView("cumulative")} data={cumulative} onSelectDay={selectDay} />
                  : <PanelPlaceholder title="Cumulative flow" failed={settled} loadingNote={!settled} />}
              </RegionSlot>
              <RegionSlot busy={busy}>
                {wipAge
                  ? <WipAgePanel {...panelView("age")} data={wipAge} cards={cards} onSelect={selectAgeSample} noun={noun} isolated={isolated} commitmentColumnName={commitmentColumnName} />
                  : <PanelPlaceholder title="WIP age" failed={settled} />}
              </RegionSlot>
            </ChartRow>
          </AnalyticsQuestion>
          <AnalyticsQuestion id="why" title="Why is it stuck?" hint="Block reasons, and the cards that need attention now.">
            <ChartRow>
              <RegionSlot busy={busy}>
                <BlockedSection blocked={results?.blocked} days={shownDays} fromDate={shownFilters.fromDate} toDate={shownFilters.toDate} excludeExternalBlocks={shownFilters.excludeExternalBlocks === true} />
              </RegionSlot>
              <RegionSlot busy={busy}>
                <AttentionSection attention={results?.attention} swimlanes={swimlanes} columns={columns} onOpenCard={onOpenCard} />
              </RegionSlot>
            </ChartRow>
          </AnalyticsQuestion>
        </>
      )}
      {drill && (
        <FlowDrillDrawer
          boardId={boardId}
          selection={drill}
          cards={cards}
          onChange={setDrill}
          onClose={closeDrill}
          onOpenCard={onOpenCard}
          timeZone={zone}
          columns={columns}
          onCopyLink={drill.kind === "column" && drill.lane ? undefined : onCopyDrillLink}
        />
      )}
    </div>
  );
}


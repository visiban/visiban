import HelpLink from "../Common/HelpLink";
import type { BoardSlice } from "./flowMetrics/analyticsUrlState";
import { useCallback, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { FlowFilters } from "../../api/flowMetrics";
import type { Column, CustomFieldDefinition } from "../../types";
import AnalyticsOverview from "./flowMetrics/AnalyticsOverview";
import AnalyticsSwimlanes from "./flowMetrics/AnalyticsSwimlanes";
import type { SwimlaneSort } from "./flowMetrics/swimlanesFormat";
import { ANALYTICS_PARAM, analyticsShareUrl, parseDrillLink, writeDrillLink, parseAnalyticsFilters, parseAnalyticsTab, parseSwimlaneGroup, parseSwimlaneSort, useAnalyticsUrlParams, writeAnalyticsFilters, writeAnalyticsTab, writeSwimlaneGroup, writeSwimlaneSort } from "./flowMetrics/analyticsUrlState";
import type { AnalyticsUrlSource, DrillLink } from "./flowMetrics/analyticsUrlState";
import { breakdownFields, breakdownFromParam, breakdownToParam } from "./flowMetrics/breakdown";
import type { Breakdown } from "./flowMetrics/breakdown";
import { formatDate, formatTime, resolveZone } from "./flowMetrics/flowFormat";
import { DEFAULT_DAYS, useAnalyticsFilters } from "./flowMetrics/useAnalyticsFilters";
import { ParentUnavailableState } from "./flowMetrics/FlowEmptyStates";
import { parentPluralOf, useFlowParents } from "./flowMetrics/useFlowParents";

const DAY_MS = 86_400_000;

interface Props {
  boardId: number;
  currentUserRole: string | null;
  /** #2913: admins only, the heatmap's "Edit column thresholds". */
  onEditThresholds?: () => void;
  /** Called with a card ID when the user opens a card from a panel. */
  onOpenCard?: (cardId: number) => void;
  /** The filter bar's options (#448). */
  swimlanes?: { id: number; name: string }[];
  labels?: { id: number; name: string }[];
  /** The board's columns: WIP limits for the bottleneck panel and tiles (#2261). */
  columns?: (Pick<Column, "uid" | "wip_limit"> & { name?: string })[];
  /** The board's card custom fields: dropdown and checkbox ones are "Break down by" entries (#2268). */
  customFields?: Pick<CustomFieldDefinition, "id" | "name" | "field_type" | "position">[];
  /** Shown in the title row. */
  boardName?: string;
  /** #2051 — the board's flow-metric time zone; null or omitted is UTC. */
  timeZone?: string | null;
  /** #2931: the board's resolved commitment column name, null when unset or stale. */
  commitmentColumnName?: string | null;
  /** Swimlane custom fields, for the Swimlanes view's "Group lanes by" (#2267). */
  swimlaneFields?: { id: number; name: string }[];
  /** "Go to board" and "Open on board" switch back to the board. */
  /** #3103: Open on board passes the slice being read (swimlane, label), so the board narrows to it. */
  onGoToBoard?: (slice?: BoardSlice) => void;
  /**
   * The router's search params (#2318). Period, Swimlane, Label, Break down by and the
   * Overview/Swimlanes choice are kept there, beside `?view=analytics`, so a reload or a
   * copied link restores them. Omitted, they live in local state.
   */
  urlSource?: AnalyticsUrlSource;
}

/**
 * A view link's real address (#2787): a modifier-click, a middle-click or "Copy link" must open
 * that view, and the view is read from `a_tab`, beside `?view=analytics`.
 */
function viewHref(current: URLSearchParams, view: "overview" | "swimlanes"): string {
  const params = new URLSearchParams(current);
  params.set("view", "analytics");
  writeAnalyticsTab(params, view);
  return `?${params.toString()}`;
}

/** The period in words, in the board's zone like every bucket (UTC by default): "Aug 16 – Nov 14". */
function periodText({ days, fromDate, toDate }: FlowFilters, timeZone: string, fetchedAt: number | null) {
  // #3105: an explicit window names its own days (calendar dates, so read in UTC, not shifted by the zone).
  if (fromDate && toDate) return `${formatDate(`${fromDate}T00:00:00Z`)} – ${formatDate(`${toDate}T00:00:00Z`)}`;
  // Ends when the numbers arrived, as the cycle chart's axis does (#2786); now, only before the first answer.
  const end = fetchedAt ?? Date.now();
  return `${formatDate(end - days * DAY_MS, timeZone)} – ${formatDate(end, timeZone)}`;
}

/**
 * Region 1 (#2261): the page title, the board and the period, then when the numbers on screen were
 * fetched and Refresh (#3104). Nothing refetches on its own: a board event does not, because every
 * analytics request is admission-limited on the server, so a page left open says how old it is and
 * the reader asks for new numbers.
 */
function AnalyticsTitleRow({ boardName, filters, fetchedAt, headingRef, timeZone, loading, onRefresh }: {
  boardName?: string; filters: FlowFilters; fetchedAt: number | null; headingRef: RefObject<HTMLHeadingElement | null>; timeZone: string;
  loading: boolean; onRefresh: () => void;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
      <div className="flex items-center gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-fg focus:outline-none">Analytics</h2>
        <HelpLink topic="analytics.definitions" />
      </div>
      <p className="text-sm text-fg-tertiary min-w-0 break-words">
        {boardName && (
          <>
            {boardName}
            <span className="text-fg-faint select-none mx-1" aria-hidden="true">·</span>
            <span className="sr-only">, </span>
          </>
        )}
        {periodText(filters, timeZone, fetchedAt)}
        {fetchedAt !== null && (
          <>
            <span className="text-fg-faint select-none mx-1" aria-hidden="true">·</span>
            <span className="sr-only">, </span>
            <span data-testid="analytics-fetched-at">Updated {formatTime(fetchedAt, timeZone)}</span>
          </>
        )}
      </p>
      {/* aria-disabled, not disabled, so focus stays on it while the numbers reload. */}
      <button
        type="button"
        onClick={() => { if (!loading) onRefresh(); }}
        aria-disabled={loading || undefined}
        className="self-center px-3 py-1.5 text-sm rounded border border-line-strong bg-surface text-fg font-medium hover:bg-surface-hover transition max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
      >
        {loading ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  );
}

/**
 * The Analytics tab (#448, #2261). It owns the page's one filter selection, so
 * the Swimlanes view (#2267, a `<nav>` between the title row and the
 * Overview) shares the same Period and Label. One return: the Overview keeps
 * its position whatever any region is doing.
 *
 * The selection, the view and the breakdown are URL state (#2318). An unknown
 * value in the URL is ignored, never an error: a swimlane or label the board
 * does not have, a period the bar does not offer, a field that is not a
 * breakdown choice.
 */
export default function AnalyticsView({
  boardId, currentUserRole, onOpenCard, onEditThresholds, swimlanes = [], labels = [], columns = [], boardName, onGoToBoard, swimlaneFields = [], customFields, urlSource,
  timeZone, commitmentColumnName,
}: Props) {
  const zone = resolveZone(timeZone || "UTC");
  const url = useAnalyticsUrlParams(urlSource);
  const { params: urlParams, update: updateUrl } = url;
  const { filters: urlFilters, setFilters } = useAnalyticsFilters(url);
  // An id the board does not have (a deleted lane, a link from another board) is dropped, and an
  // empty list has no ids, so it drops every id: the server 400s on a label_id the board lacks.
  // BoardView mounts this only once the board (and so its lists) has loaded, so empty never means "loading".
  // Keyed on the validated ids, not the lists (#2777): every full-board reload (a tab refocus, a
  // socket reconnect) hands down new swimlane and label arrays with the same ids, and a new
  // `filters` would refetch every chart and close an open drill-down.
  const swimlaneId = swimlanes.some((s) => s.id === urlFilters.swimlaneId) ? urlFilters.swimlaneId : null;
  const labelId = labels.some((l) => l.id === urlFilters.labelId) ? urlFilters.labelId : null;
  const { days, fromDate, toDate } = urlFilters;
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The title row names the period of the numbers on screen, not the live selection (it lags during a refetch).
  const [fetched, setFetched] = useState<{ filters: FlowFilters; at: number | null } | null>(null);
  const reportFetched = useCallback((filters: FlowFilters | null, at: number | null) => setFetched(filters ? { filters, at } : null), []);
  // #3104: Refresh fetches the view on screen again, once; the view reports when it is loading.
  const [refreshToken, setRefreshToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(() => setRefreshToken((n) => n + 1), []);
  // The Parent filter (#2754). A parent the list does not hold, or that the server refused after the
  // list was read, is not sent: the page shows its one "isn't on this board" state instead. While the
  // list loads (or if it failed) the id is sent, and the server's one 400 decides.
  const parents = useFlowParents(boardId);
  const urlParentId = urlFilters.parentId ?? null;
  const [rejectedParent, setRejectedParent] = useState<number | null>(null);
  // The refused request's period is on no numbers now: the title row goes back to the selection.
  const rejectParent = useCallback((id: number) => { setFetched(null); setRejectedParent(id); }, []);
  const parentUnavailable = urlParentId !== null && (
    rejectedParent === urlParentId
    || (parents.status === "ready" && !parents.data.parents.some((p) => p.id === urlParentId))
  );
  const parentId = parentUnavailable ? null : urlParentId;
  const excludeExternalBlocks = urlFilters.excludeExternalBlocks === true;
  const filters = useMemo<FlowFilters>(
    () => ({
      days, swimlaneId, labelId, ...(parentId !== null && { parentId }),
      ...(excludeExternalBlocks && { excludeExternalBlocks }),
      ...(fromDate && toDate && { fromDate, toDate }),
    }),
    [days, swimlaneId, labelId, parentId, excludeExternalBlocks, fromDate, toDate],
  );
  // Both unmount the state whose button was pressed: focus moves to the page heading first.
  const dropParent = useCallback(() => {
    headingRef.current?.focus();
    setFetched(null);
    setFilters((current) => ({ ...current, parentId: null }));
  }, [setFilters]);
  const clearAll = useCallback(() => {
    headingRef.current?.focus();
    setFetched(null);
    setFilters({ days: DEFAULT_DAYS, swimlaneId: null, labelId: null });
  }, [setFilters]);
  const view = parseAnalyticsTab(urlParams);
  const setView = useCallback((next: "overview" | "swimlanes") => updateUrl((p) => writeAnalyticsTab(p, next)), [updateUrl]);
  const swimlaneSort = parseSwimlaneSort(urlParams);
  const setSwimlaneSort = useCallback((next: SwimlaneSort) => updateUrl((p) => writeSwimlaneSort(p, next)), [updateUrl]);
  const groupId = parseSwimlaneGroup(urlParams, swimlaneFields);
  const setGroupId = useCallback((next: number | null) => updateUrl((p) => writeSwimlaneGroup(p, next)), [updateUrl]);
  const eligibleFields = useMemo(() => breakdownFields(customFields ?? []), [customFields]);
  const breakdownRaw = urlParams.get(ANALYTICS_PARAM.by);
  const breakdown = useMemo(() => breakdownFromParam(breakdownRaw, eligibleFields), [breakdownRaw, eligibleFields]);
  const setBreakdown = useCallback((next: Breakdown) => updateUrl((p) => {
    const value = breakdownToParam(next);
    if (value === null) p.delete(ANALYTICS_PARAM.by); else p.set(ANALYTICS_PARAM.by, value);
  }), [updateUrl]);
  // The column drill (#2765) lives in the URL, its one source of truth: the Overview opens what the
  // URL names and writes back what the reader opens or closes, so a remount (Swimlanes, then
  // Overview again) shows what the URL says now, never a drill the reader already closed.
  const drillLink = useMemo(() => parseDrillLink(urlParams), [urlParams]);
  const setDrillLink = useCallback((link: DrillLink | null) => updateUrl((p) => {
    const current = parseDrillLink(p);
    if (current?.column === link?.column && (current?.card ?? null) === (link?.card ?? null)) return;
    writeDrillLink(p, link);
  }), [updateUrl]);
  // Only a page in the router has a URL worth sharing; without one there is no Copy link.
  const copyDrillLink = useMemo(() => (urlSource
    ? async () => {
      // No clipboard outside a secure context (a self-hosted install on plain http://): a failed copy, not a crash.
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(analyticsShareUrl(urlSource.searchParams, window.location));
    }
    : undefined), [urlSource]);
  // One update: the Overview mounts already filtered to the lane, never unfiltered first.
  const openSwimlane = useCallback((swimlaneId: number) => {
    // One URL write for both, so the Overview never mounts unfiltered.
    updateUrl((p) => {
      writeAnalyticsFilters(p, { ...parseAnalyticsFilters(p), swimlaneId });
      writeAnalyticsTab(p, "overview");
    });
    setFetched(null);
  }, [updateUrl]);
  return (
    <div className="break-words flex-1 relative overflow-y-auto bg-page" data-testid="analytics-page">
      <div className="flex flex-col gap-4 p-4 min-w-0">
        <AnalyticsTitleRow boardName={boardName} filters={fetched?.filters ?? filters} fetchedAt={fetched?.at ?? null} headingRef={headingRef} timeZone={zone}
          loading={loading && !parentUnavailable} onRefresh={refresh} />
        <nav aria-label="Analytics views" className="flex gap-6 border-b border-line">
          {([["overview", "Overview"], ["swimlanes", "Swimlanes"]] as const).map(([id, text]) => (
            <a
              key={id}
              href={viewHref(urlParams, id)}
              aria-current={view === id ? "page" : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault(); // the choice is written to ?a_tab= (replace), not followed as a navigation
                if (view !== id) { setFetched(null); setView(id); }
              }}
              className={`px-1 py-2 -mb-px text-sm border-b-2 min-h-6 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded-t ${
                view === id ? "font-semibold text-fg border-primary-emphasis underline underline-offset-4" : "text-fg-secondary border-transparent hover:text-fg"
              }`}
            >
              {/* #3230: the active tab is bold, so each tab reserves its bold width (as the board view tabs do, #3257); a switch moves no neighbor. */}
              <span data-label={text} className="inline-block after:content-[attr(data-label)] after:block after:h-0 after:overflow-hidden after:invisible after:font-bold after:not-italic">{text}</span>
            </a>
          ))}
        </nav>
        {parentUnavailable ? (
          <ParentUnavailableState
            term={parents.status === "ready" ? parents.data.term ?? "Parent" : "Parent"}
            plural={parentPluralOf(parents)}
            onShowAll={dropParent}
            onClearAll={clearAll}
          />
        ) : view === "swimlanes" ? (
          <AnalyticsSwimlanes
            boardId={boardId}
            filters={filters}
            onFiltersChange={setFilters}
            labels={labels}
            swimlaneFields={swimlaneFields}
            sort={swimlaneSort}
            onSortChange={setSwimlaneSort}
            groupId={groupId}
            onGroupChange={setGroupId}
            onOpenSwimlane={openSwimlane}
            onFetchedFilters={reportFetched}
            refreshToken={refreshToken}
            onLoadingChange={setLoading}
            timeZone={timeZone}
            parents={parents.status === "ready" ? parents.data : undefined}
            onParentRejected={rejectParent}
          />
        ) : (
        <AnalyticsOverview
          boardId={boardId}
          filters={filters}
          onFiltersChange={setFilters}
          swimlanes={swimlanes}
          labels={labels}
          columns={columns}
          commitmentColumnName={commitmentColumnName}
          customFields={customFields}
          breakdown={breakdown}
          onBreakdownChange={setBreakdown}
          currentUserRole={currentUserRole}
          onOpenCard={onOpenCard}
          onEditThresholds={onEditThresholds}
          onGoToBoard={onGoToBoard}
          headingRef={headingRef}
          onFetchedFilters={reportFetched}
          refreshToken={refreshToken}
          onLoadingChange={setLoading}
          timeZone={timeZone}
          parents={parents}
          onParentRejected={rejectParent}
          drillLink={drillLink}
          onDrillLinkChange={setDrillLink}
          onCopyDrillLink={copyDrillLink}
        />
        )}
        <p className="text-xs text-fg-tertiary">
          Calendar days in {zone === "UTC" ? "UTC" : zone.replace(/_/g, " ")}, from each card&apos;s movement history. Filters use each card&apos;s current swimlane
          and labels. On boards with years of history some views are refused to protect the server.{" "}
          <HelpLink topic="analytics.known-limits" variant="text" />
        </p>
      </div>
    </div>
  );
}

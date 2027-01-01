import { useEffect, useRef, useState } from "react";
import { movementGateNote } from "../../utils/stages";
import { movementKind, movementWording, type MovementKind } from "../../utils/movementText";
import { getCardTimeline } from "../../api/cards";
import type { TimelineCounts, TimelineEventGroup, TimelinePage } from "../../api/cards";
import { ALL_TOGGLES, HISTORY_TOGGLES, type HistoryToggle } from "./historyToggles";
import type { CardTimelineEntry, CardActivity, CardGateTransition, CardMovement, BoardUser, Column } from "../../types";
import { userDisplayName } from "../../types";
import { formatRelativeTime, formatDateTimeUser } from "../../utils/date";
import type { UserDatePrefs } from "../../utils/date";
import { historyAttribution } from "../../utils/importedHistory";
import { activityLabel, gateTransitionLabel, movementEntryNote, overrideAssignerSuffix } from "../../utils/cardTimelineLabels";
import ActiveMark from "../Common/ActiveMark";
import { HISTORY_PAGE_LIMIT } from "./cardDetailTabMemory";

interface ActivityTabPanelProps {
  boardId: number;
  /** The board's columns, for the sub-column names on move rows (#3674). */
  columns?: Column[];
  cardId: number;
  userDateFormat?: string;
  user?: UserDatePrefs | null;
  /**
   * The first unfiltered page (with `counts`) that CardDetail fetched on
   * open (#967). Used instead of a request while every type is shown, and
   * adopted again whenever CardDetail refetches it.
   */
  initialPage?: TimelinePage | null;
  /** Bumps when another session changed this card; a filtered view refetches. */
  refreshSignal?: number;
  /** Every first page this panel fetches, so the Comments and history tab count stays current. */
  onFirstPage?: (page: TimelinePage) => void;
  /** Set by the Card tab's Last activity line: focus the newest entry once shown. */
  focusFirstEntry?: boolean;
  /** Called once that focus has moved, so a later visit to the tab does not move it again. */
  onFirstEntryFocused?: () => void;
  /**
   * Types this panel neither offers nor fetches (#2905). The Comments and history tab lists
   * comments in their own thread above the timeline, so it leaves the comment group out here.
   * The page CardDetail fetched on open is unfiltered, so with any type left out every first
   * page is fetched with `event_types`; the per-type counts still come from it.
   */
  excludeGroups?: readonly TimelineEventGroup[];
  /**
   * Which of the three toggles are on, owned by the caller (#2905). The Comments and history tab
   * unmounts this panel when another tab opens, so the caller keeps the state: the toggles and
   * the comment thread they show or hide then read one value, and all three survive a tab round
   * trip. Without it the panel keeps its own state, every toggle on at mount.
   */
  shownTypes?: readonly HistoryToggle[];
  /** Every toggle change, with the toggles now on. */
  onShownTypesChange?: (types: HistoryToggle[]) => void;
  /**
   * The Comments toggle's number when comments are listed outside the timeline (#2905): the
   * comments the thread shows, the same number as the tab label. The timeline's own `comment`
   * count also counts edits and deletions, so one comment edited twice would read 3. Used only
   * while `excludeGroups` leaves the comment group out; undefined shows no number.
   */
  commentCount?: number;
  /** "Open the board's full history" (#2905): the host closes the card and opens the board's Full history view (`?view=history`). Omitted where the host has none. */
  onOpenBoardHistory?: () => void;
}

// #967: every type starts shown, so History answers "what changed and when"
// without a filter step, and the unfiltered first page CardDetail already
// fetched on open (for the tab count and the Last activity line) is reused.
const ALL_GROUP_COUNT = HISTORY_TOGGLES.reduce((n, o) => n + o.groups.length, 0);
const LAST_ON_REASON = "At least one type stays shown";

type ChecklistEventType =
  | "checklist_item_added"
  | "checklist_item_checked"
  | "checklist_item_unchecked"
  | "checklist_item_deleted";

const CHECKLIST_EVENT_TYPES = new Set<string>([
  "checklist_item_added",
  "checklist_item_checked",
  "checklist_item_unchecked",
  "checklist_item_deleted",
]);

type ChecklistGroup = {
  kind: "checklist-group";
  ts: string;
  event_type: ChecklistEventType;
  items: string[];
  actor: BoardUser | null;
  imported_from_username: string | null;
};

type DisplayEntry = CardTimelineEntry | ChecklistGroup;

const DEFAULT_LIMIT = HISTORY_PAGE_LIMIT;

// Collapse consecutive same-type checklist entries into a single group,
// so a run of checklist events reads as one entry.
function collapseChecklistGroups(entries: CardTimelineEntry[]): DisplayEntry[] {
  const result: DisplayEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== "activity" || !CHECKLIST_EVENT_TYPES.has(entry.event_type)) {
      result.push(entry);
      continue;
    }
    const data = entry.data as unknown as CardActivity;
    const value =
      entry.event_type === "checklist_item_deleted" ? data.from_value : data.to_value;
    const last = result[result.length - 1];
    // An imported entry never merges with one recorded on this board (or
    // with an import from a different source name), so the group's single
    // attribution line stays true for every item in it (#1675).
    const importedFrom = entry.imported_from_username ?? null;
    if (
      last?.kind === "checklist-group" &&
      last.event_type === (entry.event_type as ChecklistEventType) &&
      last.imported_from_username === importedFrom
    ) {
      last.items.push(value);
    } else {
      result.push({
        kind: "checklist-group",
        ts: entry.ts,
        event_type: entry.event_type as ChecklistEventType,
        items: [value],
        actor: entry.actor,
        imported_from_username: importedFrom,
      });
    }
  }
  return result;
}

function actorName(actor: BoardUser | null): string | null {
  return actor ? userDisplayName(actor) : null;
}

function dotColor(entry: CardTimelineEntry | ChecklistGroup): string {
  if (entry.kind === "checklist-group") return "bg-fg-muted";
  if (entry.kind === "move") {
    const data = entry.data as unknown as CardMovement;
    const kind = movementKind(data);
    if (kind === "created") return "bg-success-emphasis";
    if (kind === "archived") return "bg-surface-active";
    if (kind === "restored") return "bg-activity-reactivated";
    return "bg-primary-emphasis";
  }
  // A sub-column move reads as a move (#2365).
  if (entry.kind === "gate") return "bg-primary-emphasis";
  // activity kind
  switch (entry.event_type) {
    case "comment_added":
    case "comment_edited":
    case "comment_deleted":
      return "bg-activity-date";
    case "attachment_added":
    case "attachment_deleted":
    case "attachment_changed":
    case "reference_added":
    case "reference_removed":
    case "reference_changed":
      // Links and files history (#2890) shares the attachment dot.
      return "bg-activity-assign";
    case "archived":
      return "bg-surface-active";
    case "reactivated":
      return "bg-activity-reactivated";
    default:
      return "bg-fg-muted";
  }
}

/** An archive or restore row reads as a system event, as on board History. */
function movementTextClass(kind: MovementKind): string {
  if (kind === "archived") return "text-fg-tertiary italic";
  if (kind === "restored") return "text-accent-violet";
  return "text-fg-secondary";
}

function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export default function ActivityTabPanel({
  boardId, columns, cardId, userDateFormat = "MM/DD/YYYY", user,
  initialPage = null, refreshSignal = 0, onFirstPage, focusFirstEntry = false, onFirstEntryFocused, excludeGroups,
  shownTypes, onShownTypesChange, commentCount, onOpenBoardHistory,
}: ActivityTabPanelProps) {
  const [entries, setEntries] = useState<CardTimelineEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [counts, setCounts] = useState<TimelineCounts | null>(initialPage?.counts ?? null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const options = HISTORY_TOGGLES;
  const [ownTypes, setOwnTypes] = useState<readonly HistoryToggle[]>(ALL_TOGGLES);
  // One source of truth: the caller's state when it owns the toggles, else this panel's.
  const selectedTypes = shownTypes ?? ownTypes;
  const commentsOutside = excludeGroups?.includes("comment") ?? false;
  // Server groups the timeline asks for: the toggled-on ones, less anything the caller lists elsewhere.
  const selectedGroups = HISTORY_TOGGLES
    .filter((o) => selectedTypes.includes(o.value))
    .flatMap((o) => o.groups)
    .filter((g) => !excludeGroups?.includes(g));
  const groupsKey = selectedGroups.join(",");
  // Only toggles whose events live elsewhere (Comments, with the thread outside the timeline) are on: nothing is
  // requested, so the area says History is hidden instead of reporting "0 events" for a filter that matched none.
  const historyHidden = selectedGroups.length === 0;
  // Every toggle is on: the empty state reads "No history yet", not "No matching events".
  const allShown = selectedTypes.length === ALL_TOGGLES.length;
  // No `event_types` filter at all: only then is CardDetail's unfiltered first page this list.
  const unfiltered = selectedGroups.length === ALL_GROUP_COUNT;
  const allShownRef = useRef(unfiltered);
  allShownRef.current = unfiltered;
  const onFirstPageRef = useRef(onFirstPage);
  onFirstPageRef.current = onFirstPage;
  const listRef = useRef<HTMLOListElement>(null);

  // Request sequence: every first-page fetch, adopt and filter change bumps it,
  // and a response whose sequence is no longer current is dropped. Without it a
  // late filtered response overwrote the unfiltered list adopted after the user
  // toggled a type off and back on (#967).
  const requestSeqRef = useRef(0);

  const adoptFirstPage = (data: TimelinePage) => {
    requestSeqRef.current += 1;
    setLoadingMore(false);
    setTotalCount(data.count);
    setHasMore(data.next !== null);
    setEntries(data.results);
    setOffset(DEFAULT_LIMIT);
    if (data.counts) setCounts(data.counts);
    setError(false);
    setLoading(false);
  };

  // Fetch a page of timeline entries; the first page also asks for counts.
  const fetchPage = (pageOffset: number, reset: boolean) => {
    const params: { limit: number; offset: number; event_types?: string; include_counts?: boolean } = {
      limit: DEFAULT_LIMIT,
      offset: pageOffset,
    };
    if (!allShownRef.current) {
      params.event_types = groupsKey;
    }
    // Nothing to ask for (every selected toggle lives elsewhere): an empty
    // `event_types` means "every event" on the server, so show an empty list
    // instead of sending it.
    if (selectedGroups.length === 0) {
      requestSeqRef.current += 1;
      setEntries([]);
      setTotalCount(0);
      setHasMore(false);
      setLoadingMore(false);
      setError(false);
      setLoading(false);
      return;
    }
    if (reset) {
      requestSeqRef.current += 1;
      setLoadingMore(false);
    }
    const seq = requestSeqRef.current;
    if (reset) {
      params.include_counts = true;
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    setError(false);

    getCardTimeline(boardId, cardId, params)
      .then((data) => {
        if (seq !== requestSeqRef.current) return;
        if (reset) {
          adoptFirstPage(data);
          onFirstPageRef.current?.(data);
          return;
        }
        setTotalCount(data.count);
        setHasMore(data.next !== null);
        setEntries((prev) => [...prev, ...data.results]);
        setOffset(pageOffset + DEFAULT_LIMIT);
      })
      .catch(() => {
        if (seq === requestSeqRef.current) setError(true);
      })
      .finally(() => {
        if (seq !== requestSeqRef.current) return;
        setLoading(false);
        setLoadingMore(false);
      });
  };

  // Re-fetch when card, board, or filter changes. With every type shown, the
  // page CardDetail already fetched is used instead of a second request.
  useEffect(() => {
    if (allShownRef.current && initialPage) {
      adoptFirstPage(initialPage);
      return;
    }
    setEntries([]);
    setOffset(0);
    setHasMore(false);
    setTotalCount(0);
    fetchPage(0, true);
    // fetchPage/adoptFirstPage only set state; initialPage is adopted by the next effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only on card or filter change; see comment above
  }, [boardId, cardId, groupsKey]);

  // CardDetail refetched its first page (open, or another session's change).
  const adoptedPageRef = useRef(initialPage);
  useEffect(() => {
    if (!initialPage || adoptedPageRef.current === initialPage) return;
    adoptedPageRef.current = initialPage;
    if (initialPage.counts) setCounts(initialPage.counts);
    if (allShownRef.current) adoptFirstPage(initialPage);
  }, [initialPage]);

  // A filtered view is not covered by CardDetail's refetch: fetch it again.
  const lastSignalRef = useRef(refreshSignal);
  useEffect(() => {
    if (lastSignalRef.current === refreshSignal) return;
    lastSignalRef.current = refreshSignal;
    if (!allShownRef.current) fetchPage(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only in response to refreshSignal
  }, [refreshSignal]);

  // The Last activity jump: focus the newest entry once it has rendered.
  useEffect(() => {
    if (!focusFirstEntry || loading) return;
    listRef.current?.querySelector<HTMLElement>("li")?.focus();
    onFirstEntryFocused?.();
  }, [focusFirstEntry, loading, entries, onFirstEntryFocused]);

  const handleLoadMore = () => {
    if (loadingMore || !hasMore) return;
    fetchPage(offset, false);
  };

  const toggleType = (value: HistoryToggle) => {
    const on = selectedTypes.includes(value);
    // aria-disabled does not stop activation: guard the last type shown.
    if (on && selectedTypes.length === 1) return;
    const next = on
      ? selectedTypes.filter((g) => g !== value)
      : ALL_TOGGLES.filter((g) => g === value || selectedTypes.includes(g));
    setOwnTypes(next);
    onShownTypesChange?.(next);
    // Pagination resets: the first effect above re-fetches when the groups changed.
  };

  // Build the timeline: collapse checklist groups for cleaner display.
  const moveEntries = entries.filter((e) => e.kind === "move") as CardTimelineEntry[];
  const displayEntries = collapseChecklistGroups(entries);

  return (
    <div>
      {/* Type filter (#967): independent toggles, not a tablist. Each shows
          the card's total for that type; at least one stays on. */}
      <div className="flex flex-col gap-2 mb-4">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5 text-xs">
          {options.map((o) => {
            const on = selectedTypes.includes(o.value);
            const lastOn = on && selectedTypes.length === 1;
            const count = o.value === "comment" && commentsOutside
              ? commentCount
              : counts ? o.groups.reduce((n, g) => n + (counts[g] ?? 0), 0) : undefined;
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                aria-disabled={lastOn || undefined}
                aria-describedby={lastOn ? `history-filter-reason-${cardId}` : undefined}
                title={lastOn ? LAST_ON_REASON : undefined}
                onClick={() => toggleType(o.value)}
                className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 max-sm:min-w-11 inline-flex items-center gap-1 py-1 rounded border transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                  on ? "px-2 bg-surface-hover border-line-strong text-fg font-medium" : "px-4 border-line text-fg-tertiary hover:text-fg"
                } ${lastOn ? "cursor-not-allowed" : ""}`}
              >
                {on && <ActiveMark active />}
                <span>{o.label}</span>
                {count !== undefined && " "}
                {count !== undefined && <span className={`${on ? "text-fg-secondary" : "text-fg-tertiary"} font-normal`}>{count}</span>}
              </button>
            );
          })}
        </div>
        <p id={`history-filter-reason-${cardId}`} className="sr-only">{LAST_ON_REASON}</p>
        {/* Always mounted: a filter change announces the new total, or that History is hidden. */}
        <span role="status" aria-live="polite" aria-atomic="true" className="text-xs text-fg-muted">
          {historyHidden
            ? "History hidden"
            : loading
              ? "Loading…"
              : `${totalCount} event${totalCount !== 1 ? "s" : ""}`}
        </span>
        {onOpenBoardHistory && (
          // #2905: this list is the card's; the board's own history (every card) is its Full history view, which the host opens.
          <button
            type="button"
            onClick={onOpenBoardHistory}
            className="self-start max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-xs text-info hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Open the board&apos;s full history
          </button>
        )}
      </div>

      {/* Loading state (initial load) */}
      {loading && (
        <div className="flex items-center justify-center py-8">
          <span className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <span className="ml-2 text-sm text-fg-tertiary">Loading…</span>
        </div>
      )}

      {/* Error state */}
      {!loading && error && (
        // #2905 States: a failed section names itself and offers Retry, never its empty state.
        <div className="flex flex-col items-center gap-2 py-4">
          <p role="alert" className="text-sm text-danger text-center">Failed to load history. Please try again.</p>
          <button
            type="button"
            onClick={() => fetchPage(0, true)}
            className="inline-flex items-center rounded border border-line-strong px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
          >
            Retry
          </button>
        </div>
      )}

      {/* Empty state — no events at all */}
      {!loading && !error && entries.length === 0 && allShown && (
        <div className="flex flex-col items-center gap-2 py-8 text-fg-muted">
          <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round"
              d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <p className="text-sm text-fg-tertiary">No activity yet</p>
        </div>
      )}

      {/* Filter-active empty state */}
      {!loading && !error && entries.length === 0 && !allShown && (
        <div className="flex flex-col items-center gap-2 py-8 text-fg-muted">
          <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round"
              d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <p className="text-sm text-fg-tertiary">
            {historyHidden ? "History is hidden. Turn on Moves or Field changes to show it." : "No events match the current filter"}
          </p>
          <button
            type="button"
            onClick={() => { setOwnTypes(ALL_TOGGLES); onShownTypesChange?.([...ALL_TOGGLES]); }}
            className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 py-1 text-xs text-info hover:underline transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
          >
            Show all types
          </button>
        </div>
      )}

      {/* Timeline */}
      {!loading && !error && entries.length > 0 && (
        <ol ref={listRef} className="relative border-l border-line ml-2">
          {displayEntries.map((entry) => {
            // Checklist group
            if (entry.kind === "checklist-group") {
              const cg = entry as ChecklistGroup;
              const attribution = historyAttribution(actorName(cg.actor), cg.imported_from_username);
              const plural = cg.items.length > 1;
              const labels: Record<ChecklistEventType, [string, string]> = {
                checklist_item_added:     ["Added checklist item",   "Added checklist items"],
                checklist_item_checked:   ["Checked",                "Checked"],
                checklist_item_unchecked: ["Unchecked",              "Unchecked"],
                checklist_item_deleted:   ["Removed checklist item", "Removed checklist items"],
              };
              const [singular, pluralLabel] = labels[cg.event_type];
              const label = plural ? pluralLabel : singular;
              const itemList = cg.items.map((i) => `"${i}"`).join(", ");
              return (
                <li key={`cg-${cg.ts}-${cg.event_type}`} tabIndex={-1} className="relative mb-3 ml-4 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                  <div className="absolute -left-[1.375rem] top-1 w-3 h-3 rounded-full border-2 border-line-subtle shadow bg-fg-muted" />
                  <div className="bg-surface border border-line rounded-lg px-3 py-2.5 flex flex-col gap-1 shadow-sm">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="min-w-0 text-sm text-fg-secondary break-words">
                        {label}: {itemList}
                      </span>
                      {attribution && (
                        <span className="text-xs text-fg-tertiary ml-auto shrink-0 max-w-full break-words" title={attribution}>{attribution}</span>
                      )}
                    </div>
                    <time
                      className="text-xs text-fg-tertiary"
                      dateTime={cg.ts}
                      title={formatDateTimeUser(cg.ts, user)}
                    >
                      {formatRelativeTime(cg.ts)}
                    </time>
                  </div>
                </li>
              );
            }

            // Regular timeline entry (move or activity)
            const timelineEntry = entry as CardTimelineEntry;
            const dot = dotColor(timelineEntry);
            const attribution = historyAttribution(
              actorName(timelineEntry.actor),
              timelineEntry.imported_from_username,
            );

            if (timelineEntry.kind === "move") {
              const m = timelineEntry.data as unknown as CardMovement;
              const { kind, text: description } = movementWording(m);
              const gateNote = movementGateNote(m, columns);

              // Time-spent calculation: find the next move after this one (oldest-first)
              const moveIndex = moveEntries.findIndex((me) => {
                const md = me.data as unknown as CardMovement;
                return md.id === m.id;
              });
              // moveEntries are newest-first from the server; reverse index to find
              // the chronologically next move (lower index in newest-first order)
              const nextMoveEntry = moveEntries[moveIndex - 1];
              const duration =
                nextMoveEntry
                  ? formatDuration(
                      new Date(nextMoveEntry.ts).getTime() - new Date(timelineEntry.ts).getTime()
                    )
                  : null;

              return (
                <li key={`${timelineEntry.kind}-${timelineEntry.id}`} tabIndex={-1} className="relative mb-3 ml-4 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                  <div className={`absolute -left-[1.375rem] top-1 w-3 h-3 rounded-full border-2 border-line-subtle shadow ${dot}`} />
                  <div className="bg-surface border border-line rounded-lg px-3 py-2.5 flex flex-col gap-1 shadow-sm">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-sm min-w-0 break-words ${movementTextClass(kind)}`} title={movementEntryNote(m) ? `${description} · ${movementEntryNote(m)}` : description}>
                        {description}
                        {m.from_swimlane_name && m.to_swimlane_name && m.from_swimlane_name !== m.to_swimlane_name && (
                          <span className="text-xs text-fg-tertiary ml-1">
                            ({kind === "lane" ? `from ${m.from_swimlane_name}` : `${m.from_swimlane_name} → ${m.to_swimlane_name}`})
                          </span>
                        )}
                        {/* #1102: the gate position recorded on the move (warn and record only). */}
                        {gateNote && (
                          <span data-testid="history-gate-note" className="text-xs text-fg-tertiary ml-1">· {gateNote}</span>
                        )}
                        {/* #2655: the Warn record, a move into a warn column with unmet entry requirements. */}
                        {movementEntryNote(m) && (
                          <span data-testid="history-entry-note" className="text-xs text-fg-tertiary ml-1">· {movementEntryNote(m)}</span>
                        )}
                      </span>
                      {attribution && (
                        <span className="text-xs text-fg-tertiary ml-auto shrink-0 max-w-full break-words" title={attribution}>{attribution}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <time
                        className="text-xs text-fg-tertiary"
                        dateTime={timelineEntry.ts}
                        title={formatDateTimeUser(timelineEntry.ts, user)}
                      >
                        {formatRelativeTime(timelineEntry.ts)}
                      </time>
                      {duration && (
                        <span className="text-xs text-info ml-auto shrink-0">Spent {duration} here</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            }

            // Activity or gate entry (#2365); a gate has no column-dwell line.
            const description = timelineEntry.kind === "gate"
              ? gateTransitionLabel(timelineEntry.data as unknown as CardGateTransition)
              : activityLabel(timelineEntry.event_type, timelineEntry.data, userDateFormat);
            // #2594: the assigner tail stays visible; only the reason text truncates.
            const assignerSuffix = timelineEntry.kind === "gate"
              ? ""
              : overrideAssignerSuffix(timelineEntry.event_type, timelineEntry.data);
            // The row shows a capped name (`overrideAssignerSuffix`) beside the reason,
            // which wraps (#2747); the tooltip keeps the full description.
            const descriptionMain = assignerSuffix ? description.slice(0, -assignerSuffix.length) : description;
            const rowSuffix = assignerSuffix
              ? overrideAssignerSuffix(timelineEntry.event_type, timelineEntry.data, true)
              : "";
            return (
              <li key={`${timelineEntry.kind}-${timelineEntry.id}`} tabIndex={-1} className="relative mb-3 ml-4 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                <div className={`absolute -left-[1.375rem] top-1 w-3 h-3 rounded-full border-2 border-line-subtle shadow ${dot}`} />
                <div className="bg-surface border border-line rounded-lg px-3 py-2.5 flex flex-col gap-1 shadow-sm">
                  <div className="flex items-center gap-2 flex-wrap">
                    {assignerSuffix ? (
                      <span className="flex min-w-0 items-baseline text-sm text-fg-secondary" title={description}>
                        <span className="min-w-0 break-words">{descriptionMain}</span>
                        <span className="shrink-0 whitespace-pre">{rowSuffix}</span>
                      </span>
                    ) : (
                      <span className="text-sm text-fg-secondary min-w-0 break-words" title={description}>
                        {description}
                      </span>
                    )}
                    {attribution && (
                      <span className="text-xs text-fg-tertiary ml-auto shrink-0 max-w-full break-words" title={attribution}>{attribution}</span>
                    )}
                  </div>
                  <time
                    className="text-xs text-fg-tertiary"
                    dateTime={timelineEntry.ts}
                    title={new Date(timelineEntry.ts).toLocaleString()}
                  >
                    {formatRelativeTime(timelineEntry.ts)}
                  </time>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {/* Load more button */}
      {hasMore && !loading && (
        <div className="flex justify-center pt-2 pb-1">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            className="max-sm:min-h-11 flex items-center gap-2 px-3 py-1.5 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            {loadingMore && (
              <span className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            )}
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}

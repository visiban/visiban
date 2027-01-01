import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getBoardTimeline } from "../../api/boards";
import type { BoardFull, BoardTimelineEntry, BoardUser, CardGateTransition, CardMovement, User } from "../../types";
import { userDisplayName } from "../../types";
import { activityLabel, gateTransitionLabel, movementEntryNote } from "../../utils/cardTimelineLabels";
import { formatDateTimeUser } from "../../utils/date";
import { importedNote } from "../../utils/importedHistory";
import { movementGateNote } from "../../utils/stages";
import { movementWording } from "../../utils/movementText";
import { HISTORY_TOGGLES } from "../Card/historyToggles";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";

/** The Action filter: the card sheet's three History toggles, plus the board endpoint's two subsets. */
const ACTIONS: { value: string; label: string; groups: string }[] = [
  ...HISTORY_TOGGLES.map((t) => ({ value: t.value as string, label: t.label, groups: t.groups.join(",") })),
  { value: "blocks", label: "Blocks", groups: "block" },
  { value: "archived", label: "Archived", groups: "archive" },
];

interface TimelineFilters {
  action: string | null;
  userId: number | null;
  swimlaneId: number | null;
  since: string;
  until: string;
}

const EMPTY_FILTERS: TimelineFilters = { action: null, userId: null, swimlaneId: null, since: "", until: "" };

const hasFilters = (f: TimelineFilters) =>
  f.action !== null || f.userId !== null || f.swimlaneId !== null || f.since !== "" || f.until !== "";

function filtersToParams(f: TimelineFilters): Record<string, string> {
  const p: Record<string, string> = {};
  const groups = ACTIONS.find((a) => a.value === f.action)?.groups;
  if (groups) p.event_types = groups;
  if (f.userId !== null) p.actor_id = String(f.userId);
  if (f.swimlaneId !== null) p.swimlane_id = String(f.swimlaneId);
  if (f.since) p.since = f.since;
  if (f.until) p.until = f.until;
  return p;
}

const KNOWN_KINDS: readonly string[] = ["move", "gate", "activity"];
const entryKey = (e: BoardTimelineEntry) => `${e.kind}-${e.id}`;
/** A newer server may send a kind this build cannot word: leave it out. */
const known = (rows: BoardTimelineEntry[]) => rows.filter((e) => KNOWN_KINDS.includes(e.kind));

const TOUCH = "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11";
const DATE_INPUT = `bg-surface border border-line rounded px-2 py-1 ${TOUCH} text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent w-36`;
const SMALL_BUTTON = `px-3 py-1 ${TOUCH} text-xs rounded bg-surface border border-line-strong text-fg-secondary hover:text-fg hover:border-line-emphasis transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40`;

/** Line 2 of a row: what happened to the card. */
function EntryText({ entry, dateFormat, columns }: { entry: BoardTimelineEntry; dateFormat?: string; columns: BoardFull["columns"] }) {
  if (entry.kind === "gate") return <>{gateTransitionLabel(entry.data as unknown as CardGateTransition)}</>;
  if (entry.kind !== "move") return <>{activityLabel(entry.event_type, entry.data, dateFormat)}</>;
  const m = entry.data as unknown as CardMovement;
  const { kind, from, to, text } = movementWording(m);
  if (kind === "archived") return <span className="text-fg-tertiary italic">{text}</span>;
  if (kind === "restored") return <span className="text-accent-violet">{text}</span>;
  const gateNote = movementGateNote(m, columns);
  const entryNote = movementEntryNote(m);
  return (
    <>
      {kind === "move" ? <>{`${from} → `}<span className="text-fg">{to}</span></> : <span className="text-fg">{text}</span>}
      {kind === "move" && m.to_swimlane_name && m.to_swimlane_name !== m.from_swimlane_name && ` · ${m.to_swimlane_name}`}
      {gateNote && <span className="text-fg-tertiary"> · {gateNote}</span>}
      {entryNote && <span data-testid="timeline-entry-note" className="text-fg-tertiary"> · {entryNote}</span>}
    </>
  );
}

interface RowProps {
  entry: BoardTimelineEntry;
  /** The card is on the loaded board, so its title opens it. */
  openable: boolean;
  user?: User | null;
  /** For the sub-column names on move rows (#3674). */
  columns: BoardFull["columns"];
  onOpen: (key: string, cardId: number) => void;
}

/** Memoized: every live board update re-renders the page, and Load more can put hundreds of rows on it. */
const TimelineRow = memo(function TimelineRow({ entry, openable, user, columns, onOpen }: RowProps) {
  const key = entryKey(entry);
  const { card } = entry;
  const cardId = card.id;
  const imported = importedNote(entry.imported_from_username);
  return (
    <li data-entry={key} data-testid="timeline-entry" className="px-4 py-2 border-b border-line-subtle break-words focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis">
      {cardId !== null && openable ? (
        // The touch height borrows the row's own padding, so these rows stay close to the others.
        <button
          type="button"
          onClick={() => onOpen(key, cardId)}
          className={`inline-flex items-center max-w-full ${TOUCH} max-sm:min-w-11 [@media(pointer:coarse)]:min-w-11 max-sm:-my-2 [@media(pointer:coarse)]:-my-2 text-left text-sm font-medium text-fg rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
        >
          <span className="min-w-0 break-words underline decoration-fg-muted underline-offset-2">{card.title}</span>
        </button>
      ) : (
        <p className="text-sm font-medium text-fg">
          {card.title}
          {(card.deleted || card.archived) && (
            <span className="ml-2 text-xs font-normal text-fg-tertiary border border-line-strong rounded px-1.5 whitespace-nowrap">
              {card.deleted ? "Deleted" : "Archived"}
            </span>
          )}
        </p>
      )}
      <p className="text-xs text-fg-secondary break-words"><EntryText entry={entry} dateFormat={user?.date_format} columns={columns} /></p>
      <p className="text-xs text-fg-muted">
        {entry.actor ? userDisplayName(entry.actor) : "Unknown"}
        {" · "}
        <time dateTime={entry.ts}>{formatDateTimeUser(entry.ts, user)}</time>
        {imported && ` · ${imported}`}
      </p>
    </li>
  );
});

interface Props {
  board: BoardFull;
  currentUser?: User | null;
  onOpenCard: (cardId: number) => void;
  /** Whether the card sheet is open; on close, lost focus returns to the title that opened it. */
  cardOpen: boolean;
}

/**
 * Everything recorded on the board's cards, newest first (#446): moves, field changes, comments,
 * blocks and sub-column moves. Read on demand, not live: Refresh reloads the first page.
 */
export default function BoardTimelineView({ board, currentUser, onOpenCard, cardOpen }: Props) {
  const [filters, setFilters] = useState<TimelineFilters>(EMPTY_FILTERS);
  const [entries, setEntries] = useState<BoardTimelineEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  const [retrying, setRetrying] = useState(false);
  const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [seenActors, setSeenActors] = useState<Map<number, BoardUser>>(() => new Map());
  const viewRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const focusEntryRef = useRef<string | null>(null);
  const openedRef = useRef<string | null>(null);
  // Bumped by every read that replaces the list; an answer to an older one is dropped.
  const generation = useRef(0);

  // Actors seen on any loaded page stay offered, so the chosen one keeps its label once results
  // narrow. The member list omits some people with access (#1714), as in the Moves list.
  const noteActors = useCallback((rows: BoardTimelineEntry[]) => {
    setSeenActors((prev) => {
      const unseen = rows.map((e) => e.actor).filter((a): a is BoardUser => a !== null && !prev.has(a.id));
      return unseen.length === 0 ? prev : new Map([...prev, ...unseen.map((a) => [a.id, a] as const)]);
    });
  }, []);

  const loadFirst = useCallback((f: TimelineFilters, onDone: (ok: boolean) => void) => {
    const mine = ++generation.current;
    setMore("idle");
    getBoardTimeline(board.id, filtersToParams(f))
      .then((page) => {
        if (generation.current !== mine) return;
        setEntries(known(page.results));
        setCursor(page.next_cursor);
        noteActors(page.results);
        onDone(true);
      })
      .catch(() => { if (generation.current === mine) onDone(false); });
  }, [board.id, noteActors]);

  useEffect(() => {
    setStatus("loading");
    setRetrying(false);
    setRefreshing(false);
    setRefreshFailed(false);
    setAnnouncement("");
    loadFirst(filters, (ok) => setStatus(ok ? "ready" : "error"));
    const gen = generation;
    return () => { gen.current++; };
  }, [filters, loadFirst]);

  // `leaving`: the pressed control goes away once this works, so its focus moves to the view.
  const retry = (leaving: boolean) => {
    if (retrying) return;
    setRetrying(true);
    loadFirst(filters, (ok) => {
      setRetrying(false);
      setStatus(ok ? "ready" : "error");
      if (ok && leaving) viewRef.current?.focus();
    });
  };

  const runRefresh = (leaving: boolean) => {
    if (refreshing || status === "loading") return;
    if (status === "error") return retry(false);
    setRefreshing(true);
    setAnnouncement("");
    loadFirst(filters, (ok) => {
      setRefreshing(false);
      setRefreshFailed(!ok);
      if (!ok) return;
      setAnnouncement("Activity refreshed");
      if (leaving) viewRef.current?.focus();
    });
  };

  const loadMore = () => {
    if (more === "loading" || refreshing || cursor === null) return;
    const mine = generation.current;
    setMore("loading");
    setAnnouncement("");
    getBoardTimeline(board.id, { ...filtersToParams(filters), cursor })
      .then((page) => {
        if (generation.current !== mine) return;
        const have = new Set(entries.map((e) => entryKey(e)));
        const added = known(page.results).filter((e) => !have.has(entryKey(e)));
        // The last page takes the button away: carry its focus to the first row it added.
        if (page.next_cursor === null && document.activeElement === moreRef.current) {
          focusEntryRef.current = added.length > 0 ? entryKey(added[0]) : "";
        }
        setEntries([...entries, ...added]);
        setCursor(page.next_cursor);
        noteActors(page.results);
        setMore("idle");
        setAnnouncement(`${added.length} more ${added.length === 1 ? "entry" : "entries"} loaded`);
      })
      .catch(() => { if (generation.current === mine) setMore("error"); });
  };

  useLayoutEffect(() => {
    const key = focusEntryRef.current;
    if (key === null) return;
    focusEntryRef.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-entry="${key}"]`);
    // Focusable only for this: a tabindex on every row would ring any row that is clicked.
    row?.setAttribute("tabindex", "-1");
    (row ?? viewRef.current)?.focus();
  }, [entries]);

  // The card sheet unmounts on close and can leave focus on the body. Give it back to the title it
  // was opened from; the row's title is plain text if the card was archived or deleted meanwhile.
  useEffect(() => {
    if (cardOpen || openedRef.current === null) return;
    const key = openedRef.current;
    openedRef.current = null;
    if (document.activeElement !== document.body) return;
    const title = listRef.current?.querySelector<HTMLElement>(`[data-entry="${key}"] button`);
    (title ?? viewRef.current)?.focus();
  }, [cardOpen]);

  const swimlaneOptions = board.swimlanes
    .slice().sort((a, b) => a.position - b.position)
    .map((s) => ({ value: s.id, label: s.name }));
  const memberIds = new Set(board.members.map((m) => m.user.id));
  const userOptions = [
    ...board.members.map((m) => ({ value: m.user.id, label: userDisplayName(m.user) })),
    ...[...seenActors.values()].filter((u) => !memberIds.has(u.id)).map((u) => ({ value: u.id, label: userDisplayName(u) })),
  ];
  const openable = new Set(board.cards.map((c) => c.id));

  // Stable, so memoized rows hold; the latest `onOpenCard` is read when a title is pressed.
  const onOpenCardRef = useRef(onOpenCard);
  useEffect(() => { onOpenCardRef.current = onOpenCard; });
  const openEntry = useCallback((key: string, cardId: number) => {
    openedRef.current = key;
    onOpenCardRef.current(cardId);
  }, []);

  return (
    <div ref={viewRef} tabIndex={-1} className="flex flex-col flex-1 min-h-0 overflow-hidden focus:outline-none" data-testid="board-timeline-view">
      <div className="flex items-center gap-2 px-4 py-2 border-b border-line-subtle flex-wrap shrink-0">
        <SingleSelectDropdown
          label="Action"
          portalMenu
          className="[@media(pointer:coarse)]:min-h-11"
          options={ACTIONS}
          selected={filters.action}
          onChange={(v) => setFilters({ ...filters, action: v })}
        />
        <SingleSelectDropdown
          label="User"
          portalMenu
          className="[@media(pointer:coarse)]:min-h-11"
          options={userOptions}
          selected={filters.userId}
          onChange={(v) => setFilters({ ...filters, userId: v })}
        />
        <SingleSelectDropdown
          label="Current swimlane"
          portalMenu
          className="[@media(pointer:coarse)]:min-h-11"
          options={swimlaneOptions}
          selected={filters.swimlaneId}
          onChange={(v) => setFilters({ ...filters, swimlaneId: v })}
        />
        <div className="flex items-center gap-1 shrink-0">
          <span className="text-xs text-fg-muted">From</span>
          <input type="date" value={filters.since} onChange={(e) => setFilters({ ...filters, since: e.target.value })} className={DATE_INPUT} aria-label="Since date" />
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <span className="text-xs text-fg-muted">To</span>
          <input type="date" value={filters.until} onChange={(e) => setFilters({ ...filters, until: e.target.value })} className={DATE_INPUT} aria-label="Until date" />
        </div>
        {hasFilters(filters) && (
          <button
            type="button"
            onClick={() => { setFilters(EMPTY_FILTERS); viewRef.current?.focus(); }}
            className={`${TOUCH} text-xs text-fg-muted hover:text-fg-secondary underline shrink-0 transition rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
          >
            Clear filters
          </button>
        )}
        <button type="button" onClick={() => runRefresh(false)} aria-disabled={refreshing || status === "loading"} className={`ml-auto ${SMALL_BUTTON}`}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <p role="status" className="sr-only">{announcement}</p>
      {/* Above the scroller, so it shows however far down the list is; it stays while Retry runs, so focus does too. */}
      <div className={status === "ready" && refreshFailed ? "flex items-center justify-center gap-2 px-4 py-2 border-b border-line-subtle shrink-0" : "sr-only"}>
        <p role="alert" className="text-xs text-danger">{status === "ready" && refreshFailed ? "Couldn't refresh." : null}</p>
        {status === "ready" && refreshFailed && <button type="button" onClick={() => runRefresh(true)} aria-disabled={refreshing} className={SMALL_BUTTON}>Retry</button>}
      </div>

      {status === "loading" ? (
        <div className="flex items-center justify-center flex-1 py-16">
          <span className="w-6 h-6 border-2 border-primary-emphasis border-t-transparent rounded-full animate-spin" aria-label="Loading" />
        </div>
      ) : status === "error" ? (
        <div className="flex flex-col items-center justify-center gap-3 flex-1 py-16">
          <p role="alert" className="text-sm text-fg-tertiary">Failed to load activity.</p>
          <button
            type="button"
            aria-disabled={retrying}
            onClick={() => retry(true)}
            className={`px-3 py-1.5 ${TOUCH} text-sm rounded bg-surface border border-line-strong text-fg hover:border-line-emphasis transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40`}
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="flex-1 relative overflow-y-auto">
          {entries.length === 0 && cursor === null ? (
            <p className="py-16 px-4 text-center text-sm text-fg-tertiary">
              {hasFilters(filters) ? "No activity matches the current filters." : "No activity recorded yet."}
            </p>
          ) : (
            <ol ref={listRef} aria-label="Board activity">
              {entries.map((e) => (
                <TimelineRow key={entryKey(e)} entry={e} openable={e.card.id !== null && openable.has(e.card.id)} user={currentUser} columns={board.columns} onOpen={openEntry} />
              ))}
            </ol>
          )}
          {cursor !== null && (
            <div className="flex items-center justify-center gap-2 px-4 py-3">
              <p role="alert" className={(more === "error") ? "text-xs text-danger" : "sr-only"}>{(more === "error") ? <>Couldn't load more.</> : null}</p>
              <button ref={moreRef} type="button" onClick={loadMore} aria-disabled={more === "loading" || refreshing} className={SMALL_BUTTON}>
                {more === "loading" ? "Loading…" : more === "error" ? "Retry" : "Load more"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { formatRelativeTime } from "../../utils/date";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";
import { formatShortcut } from "../../utils/platform";
import ActiveMark from "../Common/ActiveMark";
import { HistoryIcon } from "./toolbarIcons";
import { useIsLargeViewport } from "../../hooks/useIsLargeViewport";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import Avatar from "../Common/Avatar";
import { ACTIVITY_FEED_LIMIT } from "./boardActivityHistory";
import { buttonClasses } from "../Page/buttonClasses";
import type { ActivityHistoryStatus } from "./boardActivityHistory";
import { useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";
import SingleKeyHint from "../Common/SingleKeyHint";

export type ActivityEntry = {
  id: string;
  timestamp: Date;
  /** "board": a change to the shared board order (#2699). */
  kind: "move" | "create" | "member" | "board";
  actor: string;
  headline: string;
  detail: string;
  /** Card title for move/create rows; the row's primary line (#2316). Absent for member rows. */
  subject?: string;
  /** "board" rows: the lane ids in the order the change replaced, for Restore previous board order (#2699). */
  previousOrder?: number[];
  /** Move and create rows: the card, for the one-card filter (#761). */
  cardUid?: string;
};

/** The drawer's two top-level tabs (#2274). */
export type DrawerTab = "recent" | "archived";

type FilterTab = "all" | "moves" | "members";
type TimeWindow = "1h" | "24h" | "7d";

interface Props {
  feed: ActivityEntry[];
  onClose: () => void;
  onOpenHistory: () => void;
  /** Active top-level tab; owned by the host so Y and the archive toast can open Archived. */
  tab?: DrawerTab;
  onTabChange?: (tab: DrawerTab) => void;
  /** Body of the Archived tab (the embedded ArchivedCardsPanel); mounted only while that tab is active. */
  archivedContent?: ReactNode;
  /**
   * Where the saved history the feed is built on stands (#2596). "loading"
   * shows a loading line instead of the empty state, "error" an inline Retry
   * row above whatever live rows exist. Defaults to "ready" (a feed with no
   * saved history behind it).
   */
  historyStatus?: ActivityHistoryStatus;
  /** Refetch the saved history after a failure (the error row's Retry). */
  onRetryHistory?: () => void;
  /** The feed hit {@link ACTIVITY_FEED_LIMIT} and older rows were dropped. */
  truncated?: boolean;
  /** Current time supplier — injected only for deterministic tests. */
  now?: () => number;
  /**
   * Opens "Restore previous board order" for a board-order row (#2699, canvas 3f).
   * Passed only to users who may reorder lanes; without it the row has no button.
   * `restoreFocusTo` finds the row's button again for when the dialog closes.
   */
  onRestoreBoardOrder?: (previousOrder: number[], restoreFocusTo: () => HTMLElement | null) => void;
  /** Shift+A on a card summary (#761): Recent lists this card only, until removed. */
  cardFilter?: { uid: string; title: string; onRemove: () => void };
}

// Window sizes in milliseconds; 24h is the default per #746 AC.
const WINDOW_MS: Record<TimeWindow, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

const DEFAULT_WINDOW: TimeWindow = "24h";

/** The window's span in words, for the empty state ("No activity in the last 24 hours"). */
const WINDOW_WORDS: Record<TimeWindow, string> = { "1h": "hour", "24h": "24 hours", "7d": "7 days" };

/**
 * Whether the drawer should open on 7d instead of its 24h default (#2596): the
 * last day is empty but the last week is not. A quiet board (the hosted demo's
 * seeded boards, whose latest moves are days old) would otherwise open on an
 * empty list with a week of history one filter away.
 */
function shouldWidenToWeek(feed: ActivityEntry[], now: number): boolean {
  const since = (w: TimeWindow) => feed.some((e) => e.timestamp.getTime() >= now - WINDOW_MS[w]);
  return !since("24h") && since("7d");
}

const KIND_OPTIONS: { id: FilterTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "moves", label: "Moves" },
  { id: "members", label: "Members" },
];

const WINDOW_OPTIONS: { id: TimeWindow; label: string }[] = [
  { id: "1h", label: "1h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
];

const DRAWER_TABS: { id: DrawerTab; label: string }[] = [
  { id: "recent", label: "Recent" },
  { id: "archived", label: "Archived" },
];

export default function BoardActivityDrawer({
  feed, onClose, onOpenHistory, tab: drawerTab = "recent", onTabChange, archivedContent,
  historyStatus = "ready", onRetryHistory, truncated = false, now = Date.now, onRestoreBoardOrder, cardFilter,
}: Props) {
  const singleKeys = useSingleKeyShortcuts();
  useSharedMinuteClock(); // keeps the relative times below ticking (#3375)
  const tabRefs = useRef<Record<DrawerTab, HTMLButtonElement | null>>({ recent: null, archived: null });
  // Roving tabindex + arrow keys: a real ARIA tabs widget (frontend/CLAUDE.md § active state).
  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next: DrawerTab =
      e.key === "Home" ? "recent" : e.key === "End" ? "archived" : drawerTab === "recent" ? "archived" : "recent";
    onTabChange?.(next);
    tabRefs.current[next]?.focus();
  };
  // #2274 — below `lg` the floating sheet would cover the whole board and
  // clip off-screen, so it becomes a full-height right edge panel instead.
  const isLarge = useIsLargeViewport();
  // #3384: below `lg` it covers the board, so there it is modal (trap, scrim,
  // focus back to the opener); from `lg` up it floats and stays non-modal.
  const drawerRef = useRef<HTMLElement>(null);
  // Opened from a menu item, the opener is gone by close time: fall back to the Activity button.
  useFocusTrap(drawerRef, !isLarge, () => document.querySelector<HTMLElement>('button[aria-label="Activity"]'));
  // Escape sits BELOW every control that opens over
  // or inside the board (dropdowns 25, View menu 26, inline fields 21, bulk
  // confirm 20) and above the movement-history slide-in (18). One registration
  // for both tabs; below `lg` it is also the only keyboard way out besides Ctrl+\.
  useEscapeStack(onClose, 19);
  // Focus the active tab on open and whenever the host switches tabs (Y, the
  // View menu, the archive toast), so keyboard users land inside the drawer.
  useEffect(() => {
    tabRefs.current[drawerTab]?.focus();
  }, [drawerTab]);
  const [tab, setTab] = useState<FilterTab>("all");
  const [timeWindow, setTimeWindow] = useState<TimeWindow>(DEFAULT_WINDOW);
  // Who set the window: the 24h default, the one-time widen to 7d, or the user.
  // A user's choice is never overridden, even an explicit 24h.
  const [windowSource, setWindowSource] = useState<"default" | "auto" | "user">("default");
  const [widenChecked, setWidenChecked] = useState(false);
  const chooseWindow = (w: TimeWindow) => {
    setTimeWindow(w);
    setWindowSource("user");
  };
  // Decided once per open, the first time the saved history is in (state
  // adjusted during render, not in an effect, so the 24h empty state never
  // flashes before the widen).
  if (historyStatus === "ready" && !widenChecked) {
    setWidenChecked(true);
    if (windowSource === "default" && shouldWidenToWeek(feed, now())) {
      setTimeWindow("7d");
      setWindowSource("auto");
    }
  }
  // "Loaded N recent activities", said once when a load this open was waiting on finishes.
  const [awaitingLoad, setAwaitingLoad] = useState(historyStatus !== "ready");
  const [announcement, setAnnouncement] = useState("");
  if (historyStatus !== "ready" && !awaitingLoad) setAwaitingLoad(true);
  if (historyStatus === "ready" && awaitingLoad) {
    setAwaitingLoad(false);
    setAnnouncement(`Loaded ${feed.length} recent ${feed.length === 1 ? "activity" : "activities"}`);
  }
  // Retry stays one mounted button through the error -> loading transition
  // (frontend/CLAUDE.md § Empty states); after a recovery the row unmounts and
  // focus moves to the feed, never to <body>.
  const [retrying, setRetrying] = useState(false);
  const feedRef = useRef<HTMLDivElement | null>(null);
  // A retry that fails again keeps `retrying` (the row shows Retry either way).
  useEffect(() => {
    if (!retrying || historyStatus !== "ready") return;
    feedRef.current?.focus();
    setRetrying(false);
  }, [retrying, historyStatus]);

  const [filterOpen, setFilterOpen] = useState(false);
  const filterBtnRef = useRef<HTMLButtonElement | null>(null);
  const filterPopRef = useRef<HTMLDivElement | null>(null);
  const filterShown = filterOpen && drawerTab === "recent";
  // Higher than the drawer's own 19 so the first Escape closes the popover and
  // a second closes the drawer; `false` lets the chain fall through when closed.
  useEscapeStack(() => {
    if (!filterShown) return false;
    setFilterOpen(false);
    filterBtnRef.current?.focus();
  }, 19.5);
  // Leaving Recent closes the popover for good, so returning does not reopen it.
  useEffect(() => {
    if (drawerTab !== "recent") setFilterOpen(false);
  }, [drawerTab]);
  useEffect(() => {
    if (!filterShown) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (filterPopRef.current?.contains(t) || filterBtnRef.current?.contains(t)) return;
      setFilterOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [filterShown]);
  // Focus moves into the popover on open so keyboard users can reach the options.
  useEffect(() => {
    if (filterShown) filterPopRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
  }, [filterShown]);
  // A non-default filter must never silently hide events (#746 behavior stays visible).
  const activeFilters = (tab !== "all" ? 1 : 0) + (!cardFilter && timeWindow !== DEFAULT_WINDOW ? 1 : 0);

  // One card's recent moves are rarely all from today, so the card filter reads the whole week
  // unless the user picks a window.
  const shownWindow: TimeWindow = cardFilter && windowSource !== "user" ? "7d" : timeWindow;
  const cutoff = now() - WINDOW_MS[shownWindow];

  const inWindow = feed.filter((e) => e.timestamp.getTime() >= cutoff && (!cardFilter || e.cardUid === cardFilter.uid));
  const filtered = inWindow.filter((e) => {
    if (tab === "moves") return e.kind === "move" || e.kind === "create";
    if (tab === "members") return e.kind === "member";
    return true;
  });
  // The cap dropped the oldest rows; the window is short only if it reaches back past the oldest row kept.
  const windowTruncated = truncated && feed.length > 0 && feed[feed.length - 1].timestamp.getTime() >= cutoff;
  const showHistoryError = historyStatus === "error" || (retrying && historyStatus === "loading");

  return (
    <>
    {!isLarge && <div data-testid="activity-scrim" aria-hidden="true" className="fixed inset-0 z-[39] bg-backdrop/60" onClick={onClose} />}
    <aside
      ref={drawerRef}
      role={isLarge ? undefined : "dialog"}
      aria-modal={isLarge ? undefined : true}
      aria-label="Activity"
      data-testid="activity-drawer"
      // Phone (#2351): one descendant rule lifts the close button, tabs, filter popover and footer link to 44px.
      className={`w-96 max-w-full bg-surface border-line shadow-xl flex flex-col max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 ${
        isLarge
          ? "absolute top-2 right-3 z-30 max-h-[calc(100%-1rem)] rounded-lg border"
          : "fixed inset-y-0 right-0 z-40 border-l pr-[env(safe-area-inset-right)]"
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3 max-sm:pt-[max(0.75rem,env(safe-area-inset-top))] border-b border-line flex items-center justify-between">
        <div>
          <div className="text-[17px] font-semibold text-fg">Activity</div>
          {drawerTab === "archived" && <div className="text-xs text-fg-tertiary">Restore archived cards</div>}
        </div>
        <button type="button"
          onClick={onClose}
          aria-label="Close activity drawer"
          className="text-fg-tertiary hover:text-fg hover:bg-surface-hover p-1 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M3 3l10 10M13 3L3 13" />
          </svg>
        </button>
      </div>

      {/* Recent | Archived */}
      <div className="px-4 border-b border-line flex items-center justify-between">
      <div className="flex gap-4 text-sm" role="tablist" aria-label="Activity sections">
        {DRAWER_TABS.map((t) => {
          const active = drawerTab === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => { tabRefs.current[t.id] = el; }}
              type="button"
              role="tab"
              id={`activity-tab-${t.id}`}
              aria-selected={active}
              aria-controls="activity-tabpanel"
              tabIndex={active ? 0 : -1}
              onClick={() => onTabChange?.(t.id)}
              onKeyDown={onTabKeyDown}
              className={`relative px-1 py-2 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded ${
                active ? "text-fg font-medium" : "text-fg-tertiary hover:text-fg"
              }`}
            >
              {t.label}
              {active && <span aria-hidden="true" data-testid="drawer-tab-underline" className="absolute inset-x-0 -bottom-px h-0.5 bg-primary-emphasis" />}
            </button>
          );
        })}
      </div>
      {drawerTab === "recent" && (
        <div
          className="relative"
          onBlur={(e) => {
            // Tabbing away deliberately closes the popover without stealing focus back.
            const next = e.relatedTarget as Node | null;
            if (next && !e.currentTarget.contains(next)) setFilterOpen(false);
          }}
        >
          <button
            ref={filterBtnRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={filterShown}
            // The active name opens with the visible words "Filter 2" in order, which axe's
            // whole-word label-in-name check needs (WCAG 2.5.3, #2467).
            aria-label={activeFilters ? `Filter, ${activeFilters} active` : "Filter activity"}
            onClick={() => setFilterOpen((o) => !o)}
            className={`relative inline-flex items-center gap-1 px-2 py-1 text-xs rounded border transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
              activeFilters ? "text-info-on-tint bg-info/10 border-info/40" : "text-fg-tertiary hover:text-fg hover:bg-surface-hover border-line"
            }`}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M2 4h12M4.5 8h7M7 12h2" />
            </svg>
            Filter
            {activeFilters > 0 && " "}
            {activeFilters > 0 && (
              <span data-testid="activity-filter-count" aria-hidden="true" className="min-w-4 h-4 px-1 rounded-full bg-primary text-on-primary text-xs leading-4 text-center">
                {activeFilters}
              </span>
            )}
          </button>
          {filterShown && (
            <div
              ref={filterPopRef}
              role="dialog"
              aria-label="Activity filters"
              className="absolute right-0 top-full mt-1 z-10 w-56 rounded-lg border border-line bg-surface shadow-xl p-3 space-y-3 text-xs"
            >
              <div role="group" aria-label="Activity kind filter" className="space-y-1">
                <div className="text-fg-muted">Kind</div>
                <div className="flex gap-1">
                  {KIND_OPTIONS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      aria-pressed={tab === t.id}
                      className={`inline-flex items-center gap-1 min-h-6 py-0.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                        tab === t.id ? "px-2 bg-surface-hover text-fg font-medium" : "px-4 text-fg-tertiary hover:text-fg"
                      }`}
                    >
                      {tab === t.id && <ActiveMark active />}
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
              <div role="group" aria-label="Activity time window" className="space-y-1">
                <div className="text-fg-muted">Window</div>
                <div className="flex gap-1">
                  {WINDOW_OPTIONS.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => chooseWindow(w.id)}
                      aria-pressed={shownWindow === w.id}
                      className={`inline-flex items-center gap-1 min-h-6 py-0.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                        shownWindow === w.id ? "px-2 bg-surface-hover text-fg font-medium" : "px-4 text-fg-tertiary hover:text-fg"
                      }`}
                    >
                      {shownWindow === w.id && <ActiveMark active />}
                      {w.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      </div>

      <div
        id="activity-tabpanel"
        role="tabpanel"
        aria-labelledby={`activity-tab-${drawerTab}`}
        className="flex-1 min-h-0 flex flex-col"
      >
      {drawerTab === "archived" ? (
        <div className="flex-1 relative overflow-y-auto" tabIndex={0}>{archivedContent}</div>
      ) : (
      <>
      {cardFilter && (
        <div className="px-4 pt-2.5">
          <span data-testid="activity-card-filter" className="inline-flex max-w-full items-center gap-1 rounded border border-info/40 bg-info/10 pl-2 text-xs text-info-on-tint">
            <span className="min-w-0 break-words py-0.5">Card: {cardFilter.title}</span>
            <button
              type="button"
              onClick={() => {
                // The chip leaves with the press: keep focus in the drawer.
                feedRef.current?.focus();
                cardFilter.onRemove();
              }}
              aria-label={`Remove card filter: ${cardFilter.title}`}
              className="shrink-0 min-h-6 min-w-6 rounded hover:bg-surface-hover hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              <span aria-hidden="true">×</span>
            </button>
          </span>
        </div>
      )}
      {/* Feed */}
      <div
        ref={feedRef}
        role="region"
        aria-label="Recent activity"
        aria-busy={historyStatus === "loading"}
        className="flex-1 relative overflow-y-auto px-4 text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
        tabIndex={0}
      >
        {/* The alert stays mounted so a failure that arrives later is read (#2232). */}
        <div data-testid={showHistoryError ? "activity-history-error" : undefined} className={showHistoryError ? "flex items-center justify-between gap-2 py-2.5 border-b border-line text-xs" : "sr-only"}>
          <span role="alert" className="text-danger">{showHistoryError ? "Couldn't load earlier activity" : null}</span>
          {showHistoryError && (
            <button
              type="button"
              aria-disabled={historyStatus === "loading"}
              onClick={() => {
                if (historyStatus === "loading") return;
                setRetrying(true);
                onRetryHistory?.();
              }}
              className="shrink-0 rounded border border-line bg-surface px-2 py-1 text-xs font-medium text-fg-secondary hover:border-line-emphasis hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {historyStatus === "loading" ? "Loading…" : "Retry"}
            </button>
          )}
        </div>
        {!cardFilter && windowSource === "auto" && timeWindow === "7d" && filtered.length > 0 && (
          <p data-testid="activity-window-widened" className="text-xs text-fg-muted pt-2.5">
            Nothing in the last 24 hours. Showing the last 7 days.
          </p>
        )}
        {filtered.length === 0 ? (
          historyStatus === "loading" && !showHistoryError ? (
            <p className="text-fg-tertiary text-center py-8 text-xs">Loading activity…</p>
          ) : historyStatus === "ready" ? (
            cardFilter && inWindow.length === 0 ? (
              // A capped feed cannot prove the card was quiet: its rows may be among the dropped ones.
              <p className="text-fg-muted italic text-center py-8 text-xs">
                {windowTruncated ? `Not in the ${ACTIVITY_FEED_LIMIT} most recent activities. See Full history.` : `No activity for this card in the last ${WINDOW_WORDS[shownWindow]}`}
              </p>
            ) : feed.length === 0 ? (
              <p className="text-fg-muted italic text-center py-8 text-xs">No activity yet</p>
            ) : inWindow.length === 0 ? (
              <div className="text-center py-8 text-xs space-y-2">
                <p className="text-fg-muted italic">No activity in the last {WINDOW_WORDS[shownWindow]}</p>
                {shownWindow !== "7d" && (
                  <button
                    type="button"
                    onClick={() => chooseWindow("7d")}
                    className="rounded px-1.5 py-0.5 text-fg-secondary underline hover:text-fg transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                  >
                    Show the last 7 days
                  </button>
                )}
              </div>
            ) : (
              <p className="text-fg-muted italic text-center py-8 text-xs">No activity matches the filter</p>
            )
          ) : null
        ) : (
          <ul className="divide-y divide-line">
            {filtered.map((entry) => {
              const name = entry.actor.replace(/^@/, "");
              const primary = entry.subject ?? name;
              // A row without a card title (member events, or a move whose card is unknown)
              // keeps its headline and detail so no information from before #2316 is lost.
              const lines = entry.subject
                ? [entry.detail ? entry.detail.replace(" → ", " to ") : entry.kind === "create" ? "Created" : ""]
                : [entry.headline, entry.detail];
              return (
                <li key={entry.id} className="flex items-start gap-2 py-2.5">
                  <Avatar user={{ username: name, display_name: name, avatar_url: "" }} size="xs" className="mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-fg break-words">{primary}</div>
                    {lines.filter(Boolean).map((l, i) => <div key={i} className="text-fg-secondary text-xs">{l}</div>)}
                    {entry.subject && <span className="sr-only">by {entry.actor}</span>}
                    {entry.kind === "board" && entry.previousOrder && onRestoreBoardOrder && (
                      <button
                        type="button"
                        data-restore-board-order={entry.id}
                        className={`${buttonClasses("secondary")} mt-1.5`}
                        onClick={() => {
                          const id = entry.id;
                          onRestoreBoardOrder(entry.previousOrder ?? [], () => document.querySelector<HTMLElement>(`[data-restore-board-order="${CSS.escape(id)}"]`));
                        }}
                      >
                        Restore previous board order
                      </button>
                    )}
                  </div>
                  <time dateTime={entry.timestamp.toISOString()} className="text-xs text-fg-muted shrink-0 whitespace-nowrap">
                    {formatRelativeTime(entry.timestamp.toISOString())}
                  </time>
                </li>
              );
            })}
          </ul>
        )}
        {filtered.length > 0 && historyStatus === "loading" && !showHistoryError && (
          <p className="text-fg-tertiary text-xs py-2.5">Loading earlier activity…</p>
        )}
        {windowTruncated && (
          <p data-testid="activity-feed-truncated" className="text-xs text-fg-muted py-2.5 border-t border-line">
            Showing the {ACTIVITY_FEED_LIMIT} most recent activities. Older ones are in Full history.
          </p>
        )}
      </div>
      {/* Always mounted so the one load announcement is read; the list itself is not live. */}
      <div role="status" className="sr-only">{announcement}</div>

      </>
      )}
      </div>

      {/* Footer */}
      <div className="px-4 py-2 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))] border-t border-line text-xs text-fg-muted flex items-center justify-between">
        {/* #2763: the History tab left the tab row, so this is a visible button, not a text link. Same label,
            icon and `H` hint as the board ⋮ menu's Full history item. */}
        <button
          type="button"
          onClick={onOpenHistory}
          // Below lg the drawer is modal and BoardView ignores single keys behind it, so H is not offered.
          aria-keyshortcuts={isLarge && singleKeys ? "H" : undefined}
          className="inline-flex items-center gap-1.5 h-9 max-sm:h-11 px-3 rounded border border-line-strong text-sm text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {HistoryIcon}
          Full history
          {isLarge && <SingleKeyHint aria-hidden="true" className="font-sans text-xs text-fg-muted">H</SingleKeyHint>}
        </button>
        <span className="text-fg-muted">{formatShortcut({ mod: true, key: "\\" })} to close</span>
      </div>
    </aside>
    </>
  );
}

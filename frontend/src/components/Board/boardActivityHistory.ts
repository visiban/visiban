import { useCallback, useEffect, useState } from "react";
import { getBoardEvents, getBoardMovements, type BoardFeedRow } from "../../api/boards";
import type { CardMovement } from "../../types";
import { activityActorName } from "../../types";
import type { ActivityEntry } from "./BoardActivityDrawer";
import { movementWording } from "../../utils/movementText";
import { boardOrderActivityText, type BoardOrderEvent } from "../../utils/boardOrder";

/**
 * Days of saved history the Recent tab opens with: its widest window (7d).
 *
 * Why the drawer reads saved history at all (#2596): it used to show only the
 * socket events this tab had received since the board loaded, so on every
 * fresh page load it read "No activity yet" however busy the board had been,
 * and its 24h/7d windows could only ever fill if the tab stayed open that long.
 * The hosted demo made this obvious: every seeded card carries moves, and the
 * drawer showed none of them.
 */
export const ACTIVITY_HISTORY_DAYS = 7;

/** Most rows the drawer keeps, saved and live together. */
export const ACTIVITY_FEED_LIMIT = 100;

/** The drawer row id of a movement, shared by its saved and live copies so one move never shows twice. */
export const movementEntryId = (movementId: number) => `mv-${movementId}`;

/** The drawer row id of a card's creation, keyed by card uid so the saved creation movement and the live `card.created` event are one row. */
export const createEntryId = (cardUid: string) => `create-${cardUid}`;

/** The drawer row id of a board-order change, shared by its saved feed row and its live frame (the frame's `event_id`). */
export const boardOrderEntryId = (eventId: number) => `board-order-${eventId}`;

/**
 * A board-order change (#2699) as a drawer row, from its `board_order` object.
 * Live frames and saved feed rows build it the same way, so a reload shows the
 * same row, Restore included.
 */
export function boardOrderActivityEntry(
  bo: BoardOrderEvent,
  { id, timestamp, fallbackActor }: { id: string; timestamp: Date; fallbackActor?: string },
): ActivityEntry {
  return {
    id,
    timestamp,
    kind: "board",
    actor: bo.actor_name || fallbackActor || "A board admin",
    headline: boardOrderActivityText(bo),
    detail: "",
    previousOrder: Array.isArray(bo.previous_order) ? bo.previous_order : undefined,
  };
}

/** A saved `swimlane.reordered` feed row as a drawer row, or null for a plain drag reorder (no `board_order`). */
export function feedRowActivityEntry(row: BoardFeedRow): ActivityEntry | null {
  const bo = row.data?.board_order as BoardOrderEvent | undefined;
  if (row.event !== "swimlane.reordered" || !bo || typeof bo !== "object") return null;
  return boardOrderActivityEntry(bo, {
    id: boardOrderEntryId(row.id),
    timestamp: new Date(row.created_at),
    fallbackActor: row.actor ? activityActorName(row.actor) : undefined,
  });
}

/**
 * Most feed pages read for board-order changes (500 rows each). The feed runs oldest first and
 * keeps BOARD_EVENT_RETENTION_DAYS (30 by default), and every lane drag is a `swimlane.reordered`
 * row, so this is a backstop against a runaway loop, not a budget: a board would need 10,000 lane
 * reorders in the retained feed to reach it. If it ever does, the read stops there and the newest
 * board-order changes are the ones missing, which is why the cap is far above any real board.
 */
const BOARD_ORDER_MAX_PAGES = 20;
const BOARD_ORDER_PAGE = 500;

/**
 * Board-order changes saved in the window, newest first (#2699). Read from the
 * change feed narrowed to `swimlane.reordered` (any board role may read it),
 * keeping only rows that carry `board_order`, so a plain drag is not listed.
 * The feed has no time filter and runs oldest first, so every page is read to
 * the end and only the newest {@link ACTIVITY_FEED_LIMIT} entries are kept.
 */
async function loadBoardOrderEntries(boardId: number, sinceMs: number): Promise<ActivityEntry[]> {
  let entries: ActivityEntry[] = [];
  let after: number | undefined;
  for (let page = 0; page < BOARD_ORDER_MAX_PAGES; page++) {
    const res = await getBoardEvents(boardId, { event: "swimlane.reordered", limit: BOARD_ORDER_PAGE, ...(after ? { after } : {}) });
    for (const row of res.results) {
      const entry = feedRowActivityEntry(row);
      if (entry && entry.timestamp.getTime() >= sinceMs) entries.push(entry);
    }
    if (entries.length > ACTIVITY_FEED_LIMIT) entries = entries.slice(-ACTIVITY_FEED_LIMIT);
    if (res.next_cursor == null) break;
    after = res.next_cursor;
  }
  return entries.reverse();
}

/** A saved board movement as a drawer row, worded like the live socket rows it sits beside. */
export function movementActivityEntry(m: CardMovement): ActivityEntry {
  const actor = activityActorName(m.moved_by);
  const title = m.card_title || "a card";
  const { kind, text } = movementWording(m);
  if (kind === "created") {
    return {
      id: m.card_uid ? createEntryId(m.card_uid) : movementEntryId(m.id),
      timestamp: new Date(m.moved_at),
      kind: "create",
      actor,
      headline: `created ${title}`,
      subject: m.card_title || undefined,
      detail: "",
      cardUid: m.card_uid || undefined,
    };
  }
  return {
    id: movementEntryId(m.id),
    timestamp: new Date(m.moved_at),
    kind: "move",
    actor,
    headline: `${kind === "archived" || kind === "restored" ? kind : "moved"} ${title}`,
    subject: m.card_title || undefined,
    detail: kind === "archived" || kind === "restored" ? "" : text,
    cardUid: m.card_uid || undefined,
  };
}

/**
 * Live rows merged over saved ones, newest first, one row per id, capped at
 * {@link ACTIVITY_FEED_LIMIT}. `truncated` is true when the cap dropped rows.
 *
 * On an id collision the live row's wording is kept but the SAVED timestamp
 * wins: the server's `moved_at` is when the move happened, the live row's is
 * when this tab received it (#2596). Ties on time sort by id so the order
 * never depends on which feed a row came from.
 */
export function mergeActivityFeeds(saved: ActivityEntry[], live: ActivityEntry[]): { entries: ActivityEntry[]; truncated: boolean } {
  const savedById = new Map(saved.map((e) => [e.id, e]));
  const byId = new Map<string, ActivityEntry>();
  for (const e of live) {
    if (byId.has(e.id)) continue;
    const s = savedById.get(e.id);
    byId.set(e.id, s ? { ...e, timestamp: s.timestamp } : e);
  }
  for (const e of saved) if (!byId.has(e.id)) byId.set(e.id, e);
  const all = [...byId.values()].sort(
    (a, b) => b.timestamp.getTime() - a.timestamp.getTime() || b.id.localeCompare(a.id, undefined, { numeric: true }),
  );
  return { entries: all.slice(0, ACTIVITY_FEED_LIMIT), truncated: all.length > ACTIVITY_FEED_LIMIT };
}

function isoDateDaysAgo(days: number, now: number): string {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// One stable empty list, so the host's merge memo does not recompute on every render before the load.
const NO_ENTRIES: ActivityEntry[] = [];

/** Where the saved history stands: still fetching, fetched, or failed (Retry refetches). */
export type ActivityHistoryStatus = "loading" | "ready" | "error";

export interface ActivityHistory {
  entries: ActivityEntry[];
  status: ActivityHistoryStatus;
  /** The board has more saved rows in the window than {@link ACTIVITY_FEED_LIMIT}; the oldest were not fetched. */
  truncated: boolean;
  /** Refetch after a failure. */
  retry: () => void;
}

/**
 * The board's saved moves and creations from the last {@link ACTIVITY_HISTORY_DAYS}
 * days, fetched the first time `enabled` is true for a board (the drawer's first
 * open). Later changes reach the drawer as live socket rows, so one successful
 * fetch per board is enough. The endpoint pages at 50, so pages are followed up
 * to {@link ACTIVITY_FEED_LIMIT} rows. Saved board-order changes (#2699) come
 * from the change feed beside them. Archive and unarchive movements are left
 * out, as the live feed has no row for them.
 *
 * `status` keeps "not loaded yet" apart from "loaded and empty" (frontend/CLAUDE.md,
 * async-loaded lists). A failure is never recorded as loaded, so `retry` (or the
 * next open) fetches again.
 */
export function useBoardActivityHistory(boardId: number, enabled: boolean, now: () => number = Date.now): ActivityHistory {
  const [state, setState] = useState<{ boardId: number; entries: ActivityEntry[]; truncated: boolean } | null>(null);
  const [failed, setFailed] = useState<{ boardId: number; attempt: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loaded = state?.boardId === boardId;
  useEffect(() => {
    if (!enabled || loaded) return;
    let canceled = false;
    // A reopen after a failure fetches again; show it as loading, not as the old error.
    setFailed(null);
    // One day more than the window (#2788): the server reads `moved_after` as a day in the
    // board's time zone, and this is a UTC date, so on a board west of UTC the local day
    // starts hours later and the window would open short of 7 days. The extra day keeps it
    // "at least 7 days" in every zone, as it was when the server read UTC days.
    const params = { moved_after: isoDateDaysAgo(ACTIVITY_HISTORY_DAYS + 1, now()), exclude_type: "archived,unarchived" };
    // A failed change-feed read loses only the board-order rows: the movement history still loads.
    const boardOrder = loadBoardOrderEntries(boardId, now() - (ACTIVITY_HISTORY_DAYS + 1) * 24 * 60 * 60 * 1000).catch(() => [] as ActivityEntry[]);
    (async () => {
      const rows: CardMovement[] = [];
      let count = 0;
      while (rows.length < ACTIVITY_FEED_LIMIT) {
        const page = await getBoardMovements(boardId, rows.length ? { ...params, offset: String(rows.length) } : params);
        count = page.count;
        rows.push(...page.results);
        if (page.results.length === 0 || rows.length >= count) break;
      }
      return { rows: rows.slice(0, ACTIVITY_FEED_LIMIT), truncated: count > ACTIVITY_FEED_LIMIT, orderEntries: await boardOrder };
    })()
      .then(({ rows, truncated, orderEntries }) => {
        if (!canceled) setState({ boardId, entries: [...rows.map((m) => movementActivityEntry(m)), ...orderEntries], truncated });
      })
      .catch(() => {
        if (!canceled) setFailed({ boardId, attempt });
      });
    return () => { canceled = true; };
  }, [boardId, enabled, loaded, now, attempt]);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  if (loaded) return { entries: state.entries, status: "ready", truncated: state.truncated, retry };
  const status = failed?.boardId === boardId && failed.attempt === attempt ? "error" : "loading";
  return { entries: NO_ENTRIES, status, truncated: false, retry };
}

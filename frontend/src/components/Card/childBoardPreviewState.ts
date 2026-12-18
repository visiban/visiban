import { useCallback, useRef, useState } from "react";
import { getBoardFull, getBoardMovements } from "../../api/boards";
import type { BoardFull, Card, CardMovement } from "../../types";
import { isCardBlocked } from "../../utils/blockedState";
import { activeWipLimit } from "../../utils/wipLimit";

/**
 * Child board preview (#2736): the Children tab's "Preview board" well, a read-only look at the whole child
 * board without leaving the parent. Kept out of the component file so it stays fast-refresh clean.
 *
 * Data comes only from the two existing reads, `GET /boards/:id/full/` and the first page of
 * `GET /boards/:id/movements/` (archive events excluded; the well shows the newest three), both resolved through `get_board_for_user`: the expand click is the permission
 * check. Nothing is fetched on load or hover. A 404 (or 403) means the board is gone or no longer the viewer's,
 * and the two are deliberately not told apart: the well says "This board isn't available to you" and the cached
 * preview is dropped, so nothing read before a revoke stays on screen.
 */

/** The movements read has a fixed server page size (50); the well keeps only the newest three of it. */
export const PREVIEW_MOVES_SHOWN = 3;
export const PREVIEW_BLOCKED_SHOWN = 3;
/** Past this many columns the strip wraps into "name count" chips instead of tiles (States 6). */
export const PREVIEW_TILE_MAX_COLUMNS = 6;

export type PreviewStatus = "loading" | "ready" | "error" | "unavailable";

export interface PreviewData {
  board: BoardFull;
  moves: CardMovement[];
  /** When the read answered (epoch ms): "Updated HH:MM". */
  fetchedAt: number;
}

export interface PreviewEntry {
  status: PreviewStatus;
  /** The last good read; kept while a refresh is in flight, dropped on a 404 or 403. */
  data: PreviewData | null;
  /**
   * The read before this one failed. A retry keeps the error line and its Retry button mounted while it is in
   * flight, so focus stays on Retry (States 5).
   */
  failed: boolean;
}

export interface ChildBoardPreviews {
  isExpanded: (boardId: number) => boolean;
  entry: (boardId: number) => PreviewEntry | undefined;
  /**
   * Expand a well and fetch it unless a good read is already held. `opener` is where Esc returns focus: the
   * toggle, or (#2737) the child row that opened it. Expand all (#2738) calls this per board.
   */
  open: (boardId: number, opener?: HTMLElement | null) => void;
  /** Collapse a well; returns the element that opened it, for the caller to focus. */
  close: (boardId: number) => HTMLElement | null;
  toggle: (boardId: number, opener?: HTMLElement | null) => void;
  /** Re-read the board (Refresh, Retry). */
  refresh: (boardId: number) => void;
}

function httpStatus(err: unknown): number | undefined {
  return (err as { response?: { status?: number } } | null)?.response?.status;
}

/**
 * The Children tab's preview state, lifted to the tab and keyed by child board id, so several wells can be open
 * at once and a later caller (row click #2737, Expand all #2738) can drive them without owning the fetch.
 */
export function useChildBoardPreviews(onUnavailable?: (boardId: number) => void): ChildBoardPreviews {
  // Latest callback without re-creating fetchPreview: the tab's reload changes identity every render.
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const [entries, setEntries] = useState<ReadonlyMap<number, PreviewEntry>>(() => new Map());
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  // The newest request per board: an older answer never overwrites a newer one.
  const seq = useRef(new Map<number, number>());
  const openers = useRef(new Map<number, HTMLElement | null>());

  const put = (boardId: number, next: (prev: PreviewEntry | undefined) => PreviewEntry) =>
    setEntries((m) => {
      const copy = new Map(m);
      copy.set(boardId, next(m.get(boardId)));
      return copy;
    });

  const fetchPreview = useCallback((boardId: number) => {
    const n = (seq.current.get(boardId) ?? 0) + 1;
    seq.current.set(boardId, n);
    put(boardId, (prev) => ({
      status: "loading",
      data: prev?.data ?? null,
      failed: prev?.status === "error" || (prev?.status === "loading" && prev.failed),
    }));
    Promise.all([getBoardFull(boardId), getBoardMovements(boardId, { exclude_type: "archived,unarchived" })])
      .then(([board, page]) => {
        if (seq.current.get(boardId) !== n) return;
        put(boardId, () => ({ status: "ready", data: { board, moves: page.results, fetchedAt: Date.now() }, failed: false }));
      })
      .catch((err: unknown) => {
        if (seq.current.get(boardId) !== n) return;
        const status = httpStatus(err);
        // Gone and revoked answer alike (#2041): no cached board survives either.
        if (status === 404 || status === 403) {
          put(boardId, () => ({ status: "unavailable", data: null, failed: false }));
          // The tab's own read still holds this board's name, columns and child titles: re-read so it draws the
          // count-only line (#1104) rather than a stale group above an "unavailable" well.
          onUnavailableRef.current?.(boardId);
        }
        else put(boardId, (prev) => ({ status: "error", data: prev?.data ?? null, failed: true }));
      });
  }, []);

  const open = useCallback((boardId: number, opener?: HTMLElement | null) => {
    if (opener !== undefined) openers.current.set(boardId, opener);
    setExpanded((s) => (s.has(boardId) ? s : new Set(s).add(boardId)));
    const e = entriesRef.current.get(boardId);
    // Fetch only what is not loaded yet: a held read is reused (its "Updated" time says how old it is).
    if (!e || e.status === "error" || e.status === "unavailable") fetchPreview(boardId);
  }, [fetchPreview]);

  const close = useCallback((boardId: number) => {
    setExpanded((s) => {
      if (!s.has(boardId)) return s;
      const copy = new Set(s);
      copy.delete(boardId);
      return copy;
    });
    return openers.current.get(boardId) ?? null;
  }, []);

  const isExpanded = (boardId: number) => expanded.has(boardId);
  const toggle = (boardId: number, opener?: HTMLElement | null) => {
    if (expanded.has(boardId)) close(boardId);
    else open(boardId, opener);
  };

  return { isExpanded, entry: (boardId) => entries.get(boardId), open, close, toggle, refresh: fetchPreview };
}

export interface PreviewColumn {
  id: number;
  name: string;
  count: number;
  /** "at limit" or "over limit", in words (never color alone); "" with room or no limit. */
  wip: "" | "at limit" | "over limit";
}

export interface PreviewSummary {
  total: number;
  done: number;
  pct: number;
  blocked: number;
  /** Blocked is more than a third of the board: the blocked count leads (States 7). */
  blockedLeads: boolean;
  /** The oldest blocked cards, oldest first, at most three. */
  oldestBlocked: { card: Card; columnName: string }[];
  columns: PreviewColumn[];
  /** Nothing on the board but this card's children (States 3). */
  empty: boolean;
  /** Cards on the board whose children the viewer can open (States 8); never a hidden board's. */
  nestedParents: number;
}

/**
 * The well's numbers, all from the one `/full/` read. Blocked is the server's #449 predicate (`isCardBlocked`: a
 * manual block or an open blocking relation), and done follows the rollup's rule: a done column, unless blocked.
 * A `wip_limit` of 0 is no limit, as on the board's header.
 */
export function summarizePreview(board: BoardFull, childIds: ReadonlySet<number>): PreviewSummary {
  const cards = board.cards.filter((c) => !c.archived_at);
  const columns = [...board.columns].sort((a, b) => a.position - b.position || a.id - b.id);
  const byId = new Map(columns.map((c) => [c.id, c]));
  const blockedCards = cards.filter((c) => isCardBlocked(c));
  const done = cards.filter((c) => byId.get(c.column)?.is_done && !isCardBlocked(c)).length;
  const total = cards.length;
  // Oldest manual block first; a card blocked only by a relation has no start time and sorts after them.
  const since = (c: Card) => (c.blocked_at ? Date.parse(c.blocked_at) : Number.POSITIVE_INFINITY);
  const oldestBlocked = [...blockedCards]
    .sort((a, b) => since(a) - since(b) || a.id - b.id)
    .slice(0, PREVIEW_BLOCKED_SHOWN)
    .map((card) => ({ card, columnName: byId.get(card.column)?.name ?? "" }));
  return {
    total,
    done,
    pct: total === 0 ? 0 : Math.round((done / total) * 100),
    blocked: blockedCards.length,
    blockedLeads: blockedCards.length * 3 > total,
    oldestBlocked,
    columns: columns.map((col) => {
      const count = cards.filter((c) => c.column === col.id).length;
      const limit = activeWipLimit(col.wip_limit);
      const wip = limit === null ? "" : count > limit ? "over limit" : count === limit ? "at limit" : "";
      return { id: col.id, name: col.name, count, wip };
    }),
    empty: cards.every((c) => childIds.has(c.id)),
    nestedParents: cards.filter((c) => c.children_rollup?.visible === true && c.children_rollup.total > 0).length,
  };
}

/** "14:02" in the viewer's time zone; the browser's when none is set or the name is not one Intl knows. */
export function clockTime(ms: number, timeZone = ""): string {
  const opts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  try {
    return new Intl.DateTimeFormat(undefined, timeZone ? { ...opts, timeZone } : opts).format(ms);
  } catch {
    return new Intl.DateTimeFormat(undefined, opts).format(ms);
  }
}

/** A move's absolute time, "Nov 28, 14:02", in the viewer's time zone. */
export function moveTime(iso: string, timeZone = ""): string {
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  try {
    return new Intl.DateTimeFormat(undefined, timeZone ? { ...opts, timeZone } : opts).format(new Date(iso));
  } catch {
    return new Intl.DateTimeFormat(undefined, opts).format(new Date(iso));
  }
}

/**
 * What the persistent live region says (R-I: the region exists, empty, before its text arrives). Empty while
 * collapsed. It also carries the error and unavailable copy: the visible lines arrive already filled, which a
 * live region does not reliably announce.
 */
export const PREVIEW_ERROR_COPY = "Couldn't load the preview. Check your connection and try again.";
export const PREVIEW_UNAVAILABLE_COPY = "This board isn't available to you";

export function previewAnnouncement(expanded: boolean, entry: PreviewEntry | undefined, timeZone = ""): string {
  if (!expanded) return "";
  const status = entry?.status ?? "loading";
  const loading = status === "loading";
  if (status === "unavailable") return PREVIEW_UNAVAILABLE_COPY;
  if (status === "error" || (loading && entry?.failed === true)) return PREVIEW_ERROR_COPY;
  if (loading) return "Loading preview…";
  return entry?.data ? `Preview loaded, updated ${clockTime(entry.data.fetchedAt, timeZone)}` : "";
}

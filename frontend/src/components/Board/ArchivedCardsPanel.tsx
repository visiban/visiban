import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { BoardFull, Card, User } from "../../types";
import type { BoardEvent } from "../../hooks/useBoardSocket";
import { getArchivedCards } from "../../api/cards";
import { unarchiveCard } from "../../api/cards";
import { formatDate } from "../../utils/date";
import { overrideEligibility } from "../../utils/forceOverride";
import { fieldSaveFailureReason } from "../../utils/fieldSaveFailure";
import InlineOverride from "./InlineOverride";
import { restoreRefusal } from "./moveBlockedMessages";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";

/** Above the Activity drawer's 19, which hosts the reason box. */
const REASON_ESCAPE_PRIORITY = 19.4;

/** One card's restore: the request on its way, or why the last one failed and how to go past it (#3663). */
interface RestoreAttempt {
  busy: "plain" | "forced" | null;
  message: string | null;
  override: { needsReason: boolean } | null;
}

interface Props {
  board: BoardFull;
  onClose: () => void;
  onUnarchived: (card: Card) => void;
  currentUser?: User | null;
  /** Subscribe to the board's card.* socket frames (#2062); returns the unsubscribe. */
  subscribeCardEvents?: (listener: (event: BoardEvent) => void) => () => void;
}

export default function ArchivedCardsPanel({ board, onUnarchived, currentUser, subscribeCardEvents }: Props) {
  const [loadedCards, setCards] = useState<Card[]>([]);
  const [loadedTotal, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempts, setAttempts] = useState<Record<number, RestoreAttempt>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reasonOpen, setReasonOpen] = useState<Record<number, boolean>>({});
  const messageId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const refocusList = useRef(false);

  // Hosted by the Activity drawer's Archived tab (#2274): non-modal, so no focus
  // trap. Escape is owned by BoardActivityDrawer (priority 19), for both tabs.

  useEffect(() => {
    setLoading(true);
    initialLoadingRef.current = true;
    pullAfterLoadRef.current = false;
    setLoadError(null);
    setCards([]);
    setOffset(0);
    getArchivedCards(board.id, 0)
      .then((page) => {
        loadedRef.current = page.results;
        setCards(page.results);
        setTotal(page.count);
        setOffset(page.results.length);
      })
      .catch(() => setLoadError("Could not load archived cards. Please try again."))
      .finally(() => {
        setLoading(false);
        initialLoadingRef.current = false;
        if (pullAfterLoadRef.current) {
          pullAfterLoadRef.current = false;
          pullRef.current();
        }
      });
  }, [board.id]);

  // Deleting a column or swimlane deletes the archived cards in it as well,
  // and the server sends only the container's *.deleted event, not one
  // card.deleted per card (#1615). The board's columns and swimlanes are kept
  // current from those events, so drop any loaded card whose column or
  // swimlane has left the board rather than offer to restore a deleted card.
  const columnIds = new Set(board.columns.map((c) => c.id));
  const swimlaneIds = new Set(board.swimlanes.map((s) => s.id));
  const cards = loadedCards.filter((c) => columnIds.has(c.column) && swimlaneIds.has(c.swimlane));
  const pruned = loadedCards.length - cards.length;
  const total = Math.max(0, loadedTotal - pruned);
  const prunedRef = useRef(0);
  prunedRef.current = pruned;
  // Bumped by every panel action that moves offset/total (Load more,
  // unarchive). A server count read that started before the latest bump may
  // predate that action's effect on the server's list, so applying it could
  // leave total one low or revive a phantom remainder; discard it.
  const totalSeq = useRef(0);

  // The client cannot know how many *unloaded* archived cards went with a
  // deleted container, so subtracting only the loaded ones leaves a phantom
  // "Load more (N remaining)" that returns nothing (#1637). Rather than guess,
  // re-read the authoritative count from the server whenever the set of
  // columns or swimlanes changes. loadedTotal is kept as server count plus the
  // pruned cards still held in loadedCards, so `total` stays server-true.
  // Sorted so a pure reorder or a new board object with the same ids does not
  // trigger a needless request; additions also only grow the set harmlessly,
  // but any membership change is worth one count read.
  const sortedIds = (xs: { id: number }[]) => xs.map((x) => x.id).sort((a, b) => a - b).join(",");
  const containerKey = `${sortedIds(board.columns)}|${sortedIds(board.swimlanes)}`;
  const lastContainerKey = useRef(containerKey);
  useEffect(() => {
    if (lastContainerKey.current === containerKey) return;
    lastContainerKey.current = containerKey;
    const seq = totalSeq.current;
    getArchivedCards(board.id, 0)
      .then((page) => {
        if (seq !== totalSeq.current) return;
        setTotal(page.count + prunedRef.current);
      })
      .catch(() => {
        // Keep the local estimate; the next Load more re-syncs from the server.
      });
  }, [containerKey, board.id]);

  // Removes a loaded card and keeps offset/total in step with the server's
  // list, which shrank by the same row. Idempotent through loadedRef, so the
  // own-unarchive response and its socket echo cannot both decrement (#2062).
  const loadedRef = useRef<Card[]>([]);
  loadedRef.current = loadedCards;
  const boardCardsRef = useRef(board.cards);
  boardCardsRef.current = board.cards;
  const removeLoaded = (match: (c: Card) => boolean): boolean => {
    if (!loadedRef.current.some((element) => match(element))) return false;
    loadedRef.current = loadedRef.current.filter((c) => !match(c));
    totalSeq.current += 1;
    setCards((prev) => prev.filter((c) => !match(c)));
    setTotal((prev) => Math.max(0, prev - 1));
    setOffset((prev) => Math.max(0, prev - 1));
    return true;
  };

  // Re-read the authoritative count after a change the panel cannot apply
  // locally (an unloaded card left, or a new one arrived).
  const resyncTotal = () => {
    totalSeq.current += 1;
    const seq = totalSeq.current;
    getArchivedCards(board.id, 0)
      .then((page) => {
        if (seq !== totalSeq.current) return;
        setTotal(page.count + prunedRef.current);
      })
      .catch(() => {
        // Keep the local estimate; the next Load more re-syncs from the server.
      });
  };

  // Another client archived a card: the frame carries only card_uid, so read
  // the first page and prepend what is not loaded yet. New archives sort to
  // the top, so the server's list grew by that many rows above the offset.
  // It has its own sequence: a concurrent Load more or removal bumps totalSeq
  // and must not discard the only read that carries the new card. Only the
  // latest pull applies, since each page-0 read supersedes the earlier ones.
  const pullSeq = useRef(0);
  // A pull that arrives during the initial load would be overwritten by it, and
  // its offset bump would be over-counted; run it once the load settles.
  const initialLoadingRef = useRef(true);
  const pullAfterLoadRef = useRef(false);
  const pullRef = useRef<() => void>(() => {});
  const MAX_PULL_PAGES = 20;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pullSeq.current += 1;
    };
  }, []);
  const pullNewlyArchived = () => {
    if (!mountedRef.current) return;
    if (initialLoadingRef.current) {
      pullAfterLoadRef.current = true;
      return;
    }
    totalSeq.current += 1;
    pullSeq.current += 1;
    const seq = pullSeq.current;
    // New archives sort to the top, so walk down from row 0 until a page
    // reaches a card already loaded (or the list ends). One page is not enough
    // when a bulk archive added more than a page of cards (#2062).
    const known = new Set(loadedRef.current.map((c) => c.id));
    const fresh: Card[] = [];
    let capped = false;
    const walk = async (): Promise<number> => {
      let at = 0;
      for (let pages = 0; ; pages += 1) {
        if (pages >= MAX_PULL_PAGES) {
          capped = true;
          return -2;
        }
        const page = await getArchivedCards(board.id, at);
        if (seq !== pullSeq.current) return -1;
        let hitKnown = false;
        for (const c of page.results) {
          if (known.has(c.id)) hitKnown = true;
          else if (!fresh.some((f) => f.id === c.id)) fresh.push(c);
        }
        at += page.results.length;
        if (hitKnown || page.results.length === 0 || at >= page.count) return page.count;
      }
    };
    walk()
      .then((count) => {
        if (count === -1) return;
        if (capped) {
          // Too far from the loaded rows to bridge the gap: restart the list
          // from what was fetched so offset and total stay truthful.
          loadedRef.current = fresh;
          setCards(fresh);
          setOffset(fresh.length);
          setTotal(fresh.length);
          resyncTotal();
          return;
        }
        // Recompute against what is loaded now: a Load more that resolved
        // mid-walk may already hold some of these rows.
        const have = new Set(loadedRef.current.map((c) => c.id));
        const add = fresh.filter((c) => !have.has(c.id));
        if (add.length > 0) {
          loadedRef.current = [...add, ...loadedRef.current];
          setCards((prev) => [...add, ...prev]);
          setOffset((prev) => prev + add.length);
        }
        setTotal(count + prunedRef.current);
      })
      .catch(() => {
        // Keep the local view; the next Load more re-syncs from the server.
      });
  };

  pullRef.current = pullNewlyArchived;

  const eventHandlerRef = useRef<(event: BoardEvent) => void>(() => {});
  eventHandlerRef.current = (event) => {
    const d = (event.data ?? {}) as { card_uid?: string; id?: number };
    if (event.event === "card.unarchived") {
      // Full Card payload. Not loaded here means it sat beyond the loaded
      // pages (or this panel's own unarchive already removed it).
      // An old refusal must not come back with the card if it is archived again.
      setAttempts((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => Number(id) !== d.id)));
      if (typeof d.id === "number" && !removeLoaded((c) => c.id === d.id)) resyncTotal();
    } else if (event.event === "card.deleted") {
      const uid = d.card_uid;
      if (!uid) return;
      if (removeLoaded((c) => c.uid === uid)) return;
      // A deleted active card never touches the archived list.
      if (boardCardsRef.current.some((c) => c.uid === uid)) return;
      resyncTotal();
    } else if (event.event === "card.archived") {
      pullNewlyArchived();
    }
  };
  useEffect(() => {
    if (!subscribeCardEvents) return;
    return subscribeCardEvents((event) => eventHandlerRef.current(event));
  }, [subscribeCardEvents]);

  const handleLoadMore = () => {
    totalSeq.current += 1;
    setLoadingMore(true);
    setLoadError(null);
    // Cards pruned above are gone from the server too, so the server's list
    // has shifted down by that many since they were loaded.
    getArchivedCards(board.id, Math.max(0, offset - pruned))
      .then((page) => {
        totalSeq.current += 1;
        // Dedupe by id: a remote archive can shift rows into this page.
        setCards((prev) => {
          const have = new Set(prev.map((c) => c.id));
          return [...prev, ...page.results.filter((c) => !have.has(c.id))];
        });
        setOffset((prev) => prev + page.results.length);
        // Re-sync with the server so an empty page can never leave a phantom
        // remainder behind (#1637).
        setTotal(page.count + pruned);
      })
      .catch(() => setLoadError("Could not load more archived cards. Please try again."))
      .finally(() => setLoadingMore(false));
  };

  // The restored card's row leaves with the button or reason box that had focus: the list takes it, never <body>.
  useLayoutEffect(() => {
    if (!refocusList.current) return;
    refocusList.current = false;
    if (document.activeElement === document.body) listRef.current?.focus();
  });

  const eligibilityFor = (card: Card) => overrideEligibility({
    role, userId: currentUser?.id, allowAssigneeOverride: board.allow_assignee_override, card,
  });

  /** `override`: past the limit or entry requirements that refused the card before (#3663). */
  const handleUnarchive = async (card: Card, override?: { reason?: string }) => {
    if (attempts[card.id]?.busy) return;
    const settle = (next: (was: RestoreAttempt | undefined) => RestoreAttempt | null) => setAttempts((prev) => {
      const { [card.id]: was, ...rest } = prev;
      const now = next(was);
      return now ? { ...rest, [card.id]: now } : rest;
    });
    // The override and its typed reason stay up while it runs, and after it fails.
    settle((was) => ({ busy: override ? "forced" : "plain", message: null, override: override ? was?.override ?? null : null }));
    totalSeq.current += 1;
    try {
      const unarchived = await (override ? unarchiveCard(board.id, card.id, override) : unarchiveCard(board.id, card.id));
      // Bump again: a count read begun while the request was in flight may have
      // been taken before the server applied it.
      totalSeq.current += 1;
      // Also drops total and offset: the server's list shrank by this card,
      // and without the offset step the next page would skip a card (#1637).
      // A no-op if the socket echo already removed it (#2062).
      removeLoaded((c) => c.id === card.id);
      refocusList.current = true;
      settle(() => null);
      onUnarchived(unarchived);
    } catch (err) {
      // Restoring into a full column is refused with the move path's limit
      // body (#1428). The card stays in the panel and the reason is shown.
      const eligibility = eligibilityFor(card);
      const refusal = restoreRefusal(err, eligibility, board.custom_field_definitions);
      const response = (err as { response?: { data?: { code?: unknown } } } | null)?.response;
      // Entry requirements were added since: the same override now needs a reason.
      const reasonNow = response?.data?.code === "override_reason_required";
      settle((was) => ({
        busy: null,
        message: refusal?.message
          ?? `Could not unarchive "${card.title}". ${response ? fieldSaveFailureReason(err, "card", eligibility.kind === "admin") : "Please try again."}`,
        override: refusal ? (refusal.overridable ? { needsReason: refusal.needsReason } : null)
          : was?.override ? { needsReason: was.override.needsReason || reasonNow } : null,
      }));
    }
  };

  const { demo_mode: demoMode } = useInstanceFlags();
  const role = board.current_user_role;
  const isModerator = board.members.some(
    (m) => currentUser != null && m.user.id === currentUser.id && m.is_moderator,
  );
  // Hosted demo (#1179): the published visitor (a plain MEMBER) may restore
  // cards others archived — the server's DEMO_MODE-gated carve-out in
  // boards.permissions allows it and unarchive is on DEMO_ALLOWED_WRITES.
  // Display heuristic only; the server stays the authority.
  const canModifyOthersContent =
    role === "admin" || role === "site_admin" || isModerator ||
    (demoMode && role === "member");
  const canUnarchive = (card: Card) =>
    (role === "site_admin" || role === "admin" || role === "member") &&
    ((currentUser != null && card.created_by?.id === currentUser.id) || canModifyOthersContent);

  const columnName = (colId: number) => board.columns.find((c) => c.id === colId)?.name ?? "—";
  const swimlaneName = (slId: number) => board.swimlanes.find((s) => s.id === slId)?.name ?? "—";

  // The server reports count 0 for an empty page, so a Load more that comes
  // back empty can set total below the cards still listed; never show a header
  // count smaller than what is on screen.
  const shownTotal = Math.max(total, cards.length);
  const hasMore = cards.length < total;

  const list = (
    <div className="px-4 py-3">
      {loading && (
        <div className="flex items-center justify-center py-8 text-fg-tertiary text-sm">Loading…</div>
      )}
      <div role="alert">
        {!loading && loadError && cards.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 gap-2">
            <p className="text-danger text-sm">{loadError}</p>
          </div>
        )}
      </div>
      {!loading && !loadError && cards.length === 0 && (
        <div className="flex flex-col items-center justify-center py-12 gap-2">
          <span className="text-fg-faint text-2xl">📦</span>
          <p className="text-fg-tertiary text-sm">No archived cards</p>
        </div>
      )}
      {!loading && cards.length > 0 && (
        <>
          <ul className="space-y-2">
            {cards.map((card) => {
              const attempt = attempts[card.id];
              return (
              <li
                key={card.id}
                className="bg-sunken border border-line rounded-lg p-3 flex flex-col gap-1.5"
              >
                <span className="text-sm text-fg font-medium break-words">{card.title}</span>
                <span className="text-xs text-fg-tertiary">
                  {columnName(card.column)} · {swimlaneName(card.swimlane)}
                </span>
                <div className="flex items-center justify-between mt-1">
                  <span className="text-xs text-fg-tertiary">
                    {card.archived_at
                      ? `Archived ${formatDate(card.archived_at, currentUser)}`
                      : ""}
                  </span>
                  {canUnarchive(card) && !reasonOpen[card.id] && (
                    <button
                      onClick={() => handleUnarchive(card)}
                      aria-disabled={!!attempt?.busy}
                      className="text-xs text-fg-secondary hover:text-fg hover:bg-surface-hover px-2 py-1 rounded transition aria-disabled:opacity-40 aria-disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                    >
                      {attempt?.busy === "plain" ? "Unarchiving…" : "Unarchive"}
                    </button>
                  )}
                </div>
                {/* Mounted by the click, before the answer, so the answer is announced (#3663). */}
                {attempt && (
                  <p id={`${messageId}-${card.id}`} role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4 text-danger break-words">
                    {attempt.message}
                  </p>
                )}
                {attempt?.override && canUnarchive(card) && (
                  <InlineOverride
                    action={{ kind: "unarchive" }}
                    eligibility={eligibilityFor(card)}
                    needsReason={attempt.override.needsReason}
                    busy={attempt.busy === "forced"}
                    onForce={(reason) => void handleUnarchive(card, { reason })}
                    describedBy={`${messageId}-${card.id}`}
                    escapePriority={REASON_ESCAPE_PRIORITY}
                    onReasonOpenChange={(open) => setReasonOpen((prev) => ({ ...prev, [card.id]: open }))}
                  />
                )}
              </li>
              );
            })}
          </ul>
          {hasMore && (
            <button
              onClick={handleLoadMore}
              disabled={loadingMore}
              className="mt-4 w-full text-sm text-fg-tertiary hover:text-fg hover:bg-surface-hover py-2 rounded transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {loadingMore ? "Loading…" : `Load more (${total - cards.length} remaining)`}
            </button>
          )}
          <div role="alert">
            {loadError && cards.length > 0 && (
              <p className="text-danger text-xs text-center mt-2">{loadError}</p>
            )}
          </div>
        </>
      )}
    </div>
  );

  return (
      <div data-testid="archived-list" ref={listRef} tabIndex={-1} className="focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-emphasis">
        <p className="px-4 pt-3 text-xs text-fg-tertiary">
          Archived cards{shownTotal > 0 && <span className="ml-1">({shownTotal})</span>}
        </p>
        {list}
      </div>
  );
}

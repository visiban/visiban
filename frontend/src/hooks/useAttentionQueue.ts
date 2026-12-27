import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { analyticsErrorKind, withAnalyticsBusyRetry, type AnalyticsErrorKind } from "../api/analyticsErrors";
import { getFlowAttention } from "../api/flowMetrics";
import type { Card, FlowAttention } from "../types";
import { isCardBlocked } from "../utils/blockedState";
import { isWaiting, waitingToday } from "../utils/cardWaiting";

/**
 * The board's "Needs attention" answer (#1358, ADR 0038).
 *
 * `metrics/attention` loads the board's history and holds one of the few analytics slots the server
 * has, so what may send a request is a short, closed list: the strip appearing, or a hidden tab
 * becoming visible, with no attempt in the last 15 minutes, and the viewer pressing Update or Retry.
 * A card event, a socket reconnect and a render never do. They only mark the answer out of date.
 *
 * The answer lives in this module, keyed by user and board, so hiding the strip, changing tabs or
 * leaving the board and coming back costs nothing. A failed attempt is recorded like a good one:
 * otherwise a server that answers "busy" would be asked again by every remount.
 */
export const ATTENTION_FRESH_MS = 15 * 60_000;
export const ATTENTION_LIMIT = 25;
export const ATTENTION_DAYS = 90;

interface Entry {
  data: FlowAttention | null;
  /** When `data` arrived. */
  fetchedAt: number | null;
  /** The board's cards when `data` was asked for (`cardsFingerprint`). */
  fingerprint: string | null;
  /** When the last request was sent, whatever came of it. Null: none yet. */
  attemptedAt: number | null;
  /** Set when the last request failed. */
  errorKind: AnalyticsErrorKind | null;
  loading: "auto" | "user" | null;
  /** An automatic answer that arrived while the viewer was on the list, waiting for them to leave it. */
  held: Pick<Entry, "data" | "fetchedAt" | "fingerprint"> | null;
}

const EMPTY: Entry = { data: null, fetchedAt: null, fingerprint: null, attemptedAt: null, errorKind: null, loading: null, held: null };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
// The mounted strip's `isBusy`, so an answer is checked against whoever is looking when it arrives.
const viewers = new Map<string, () => boolean>();

const read = (key: string): Entry => entries.get(key) ?? EMPTY;
function write(key: string, entry: Entry): void {
  entries.set(key, entry);
  listeners.forEach((notify) => notify());
}
function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/** Tests only: forget every stored answer. */
export function resetAttentionQueueCache(): void {
  entries.clear();
}

/**
 * What the server's rule can change on without time passing: which cards there are, their columns,
 * whether each is blocked and whether it is waiting until a date (#1842). Order-independent, so a reorder is not a change, and a number rather than a
 * copy, because it is recomputed on every card update of a board that may hold thousands.
 */
export function cardsFingerprint(cards: readonly Card[]): string {
  let sum = 0;
  let count = 0;
  const today = waitingToday();
  for (const card of cards) {
    if (card.archived_at != null) continue;
    let h = Math.imul(card.id ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul((h ^ (h >>> 13)) + card.column, 0xc2b2ae35);
    h = Math.imul((h ^ (h >>> 16)) + (isCardBlocked(card) ? 1 : 2) + (isWaiting(card, today) ? 2 : 0), 0x27d4eb2f);
    sum = (sum + (h ^ (h >>> 15))) | 0;
    count += 1;
  }
  return `${count}:${sum}`;
}

async function load(key: string, boardId: number, fingerprint: string, by: "auto" | "user", signal?: AbortSignal): Promise<void> {
  // A new request replaces an answer still being held.
  const before: Entry = { ...read(key), held: null };
  // One request per board and user at a time, whoever asks.
  if (before.loading !== null) return;
  write(key, { ...before, attemptedAt: Date.now(), loading: by });
  const request = () => getFlowAttention(
    boardId, { days: ATTENTION_DAYS, swimlaneId: null, labelId: null }, ATTENTION_LIMIT, { signal },
  );
  try {
    // Only a press waits out a busy server and asks again; an automatic load takes its refusal.
    const data = await (by === "user" ? withAnalyticsBusyRetry(request, undefined, signal) : request());
    const answer = { data, fetchedAt: Date.now(), fingerprint };
    // The viewer may have moved onto the list while this ran: its rows must not change under them.
    if (by === "auto" && read(key).data?.items.length && viewers.get(key)?.()) {
      write(key, { ...read(key), loading: null, held: answer });
      return;
    }
    write(key, { ...read(key), ...answer, errorKind: null, loading: null });
  } catch (error) {
    // Canceled because its strip went away: what was shown stays, but the attempt still counts, so coming
    // straight back does not ask again.
    if (signal?.aborted) { write(key, { ...before, attemptedAt: read(key).attemptedAt }); return; }
    write(key, { ...read(key), errorKind: analyticsErrorKind(error), loading: null });
  }
}

export interface AttentionQueue {
  data: FlowAttention | null;
  fetchedAt: number | null;
  errorKind: AnalyticsErrorKind | null;
  loading: "auto" | "user" | null;
  /** The board's cards changed since `data` was asked for. */
  outOfDate: boolean;
  /** Update or Retry was pressed. */
  refresh: () => void;
  /** The pointer or focus left the strip: show a held answer, or run a refresh that was waiting. */
  release: () => void;
}

/**
 * `isBusy` says whether the viewer's pointer or focus is on the list right now. An automatic refresh
 * waits for it to leave, so a row never changes under a finger; a press on Update does not wait.
 */
export function useAttentionQueue(
  { boardId, userId, cards, isBusy }: { boardId: number; userId: number | null; cards: readonly Card[]; isBusy: () => boolean },
): AttentionQueue {
  const key = `${userId ?? "none"}:${boardId}`;
  const entry = useSyncExternalStore(subscribe, () => read(key));
  const fingerprint = useMemo(() => cardsFingerprint(cards), [cards]);

  const latest = useRef({ fingerprint, isBusy });
  latest.current = { fingerprint, isBusy };
  const waiting = useRef(false);
  const pressed = useRef<AbortController | null>(null);

  const autoLoad = useCallback(() => {
    if (document.visibilityState === "hidden") return;
    const { attemptedAt } = read(key);
    if (attemptedAt !== null && Date.now() - attemptedAt <= ATTENTION_FRESH_MS) return;
    if (latest.current.isBusy()) { waiting.current = true; return; }
    waiting.current = false;
    void load(key, boardId, latest.current.fingerprint, "auto");
  }, [key, boardId]);

  useEffect(() => {
    waiting.current = false;
    viewers.set(key, () => latest.current.isBusy());
    autoLoad();
    document.addEventListener("visibilitychange", autoLoad);
    return () => {
      document.removeEventListener("visibilitychange", autoLoad);
      // Also drops the wait before a busy retry, so a strip that is gone never takes a slot.
      pressed.current?.abort();
      viewers.delete(key);
      // A held answer belongs to this viewing: another board or user never applies it later.
      if (read(key).held) write(key, { ...read(key), held: null });
    };
  }, [key, autoLoad]);

  const refresh = useCallback(() => {
    if (read(key).loading !== null) return;
    waiting.current = false;
    pressed.current = new AbortController();
    void load(key, boardId, latest.current.fingerprint, "user", pressed.current.signal);
  }, [key, boardId]);

  const release = useCallback(() => {
    const { held } = read(key);
    // Still busy: the pointer left but focus stayed, or the other way around.
    if (held && !latest.current.isBusy()) write(key, { ...read(key), ...held, errorKind: null, held: null });
    if (waiting.current) autoLoad();
  }, [key, autoLoad]);

  return {
    data: entry.data,
    fetchedAt: entry.fetchedAt,
    errorKind: entry.errorKind,
    loading: entry.loading,
    outOfDate: entry.data !== null && entry.fingerprint !== fingerprint,
    refresh,
    release,
  };
}

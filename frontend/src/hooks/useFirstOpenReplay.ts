import { useCallback, useEffect, useRef } from "react";
import { getBoardEvents } from "../api/boards";
import type { BoardEvent } from "./useBoardSocket";

/** One page is enough for the seconds between `/full/` and the socket's join; more means re-read. */
const REPLAY_LIMIT = 100;
/** How long frames may be held for the feed read before the board re-reads instead. */
export const REPLAY_TIMEOUT_MS = 5000;
/** Wait before the one retry of a page held back by a write that is still committing. */
export const HELD_BACK_RETRY_MS = 300;

interface Options {
  boardId: number;
  /** Applies one event to the board: the same handler live frames use. */
  apply: (event: BoardEvent) => void;
  /** The full re-read (drag-deferred) used whenever the replay cannot prove it is complete. */
  resync: () => void;
  /** Runs after the last replayed event: drops cards whose column or swimlane was deleted before `/full/` read it (#3339). */
  onReplayed?: () => void;
  /** Re-reads the archived-card count, which replayed card rows cannot keep exact. */
  recountArchived?: () => void;
}

const ARCHIVE_COUNT_EVENTS = new Set(["card.archived", "card.unarchived", "card.deleted"]);

/** One replay in progress: the frames it holds and what must stop when it ends or is dropped. */
interface Run {
  held: BoardEvent[];
  abort: AbortController;
  deadline?: ReturnType<typeof setTimeout>;
  retry?: ReturnType<typeof setTimeout>;
}

function stop(run: Run) {
  clearTimeout(run.deadline);
  clearTimeout(run.retry);
  run.abort.abort();
}

/** Feed rows and held frames in `event_id` order, each event once; frames with no feed row go last. */
export function mergeReplay(rows: BoardEvent[], held: BoardEvent[]): BoardEvent[] {
  const byId = new Map<number, BoardEvent>();
  const unnumbered: BoardEvent[] = [];
  for (const event of [...rows, ...held]) {
    if (event.event_id === undefined) unnumbered.push(event);
    else byId.set(event.event_id, event);
  }
  return [...byId.entries()].sort(([a], [b]) => a - b).map(([, event]) => event).concat(unnumbered);
}

/**
 * Closes the gap between the server reading `/full/` and this socket joining
 * the board's broadcast group (#2089). A frame committed in between reaches
 * neither, so on the first open the board replays the change feed from the
 * snapshot's `event_cursor`.
 *
 * Frames that arrive during that read are held and applied with the rows, in
 * `event_id` order: applying them at once would let an older row overwrite a
 * newer frame. Every path ends by releasing them. When the read cannot prove
 * it returned everything (410, an error, a timeout, a second page, or a page
 * still held back after one retry) the board re-reads `/full/` once, and the
 * held frames are applied after that read starts so its response keeps them
 * (#2038, #2130).
 *
 * `onEvent` replaces the frame handler; `start(cursor)` runs on the first open;
 * `giveUp()` is for a reconnect, whose own resync covers everything.
 */
export function useFirstOpenReplay({ boardId, apply, resync, onReplayed, recountArchived }: Options) {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const resyncRef = useRef(resync);
  resyncRef.current = resync;
  const onReplayedRef = useRef(onReplayed);
  onReplayedRef.current = onReplayed;
  const recountRef = useRef(recountArchived);
  recountRef.current = recountArchived;
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;
  // The replay in progress, or null. Its identity is the guard against a late
  // answer: a board switch, unmount or reconnect drops it.
  const activeRef = useRef<Run | null>(null);

  const giveUp = useCallback(() => {
    const run = activeRef.current;
    if (!run) return;
    activeRef.current = null;
    stop(run);
    run.held.forEach((event) => applyRef.current(event));
  }, []);

  const onEvent = useCallback((event: BoardEvent) => {
    if (activeRef.current) activeRef.current.held.push(event);
    else applyRef.current(event);
  }, []);

  const start = useCallback(async (cursor: number | null) => {
    if (cursor === null) {
      resyncRef.current();
      return;
    }
    const run: Run = { held: [], abort: new AbortController() };
    activeRef.current = run;
    // One deadline for both reads and the wait between them.
    run.deadline = setTimeout(() => run.abort.abort(), REPLAY_TIMEOUT_MS);
    const read = () => getBoardEvents(boardId, { after: cursor, limit: REPLAY_LIMIT }, { signal: run.abort.signal });
    let rows: BoardEvent[] | null = null;
    try {
      let page = await read();
      if (page.held_back) {
        await new Promise<void>((resolve) => { run.retry = setTimeout(resolve, HELD_BACK_RETRY_MS); });
        page = await read();
      }
      if (!page.held_back && page.next_cursor === null) {
        rows = page.results.map(({ id, event, data }) => ({ event, data, event_id: id }));
      }
    } catch {
      // 410, network error or timeout: the re-read below covers all of them.
    } finally {
      clearTimeout(run.deadline);
    }
    // The id check covers a render for the next board whose cleanup has not run yet.
    if (activeRef.current !== run || boardIdRef.current !== boardId) return;
    if (rows === null) {
      resyncRef.current();
      giveUp();
      return;
    }
    activeRef.current = null;
    const events = mergeReplay(rows, run.held);
    events.forEach((event) => applyRef.current(event));
    onReplayedRef.current?.();
    // The snapshot counted archived cards before it read the cards, so these rows can leave the count low.
    if (events.some((event) => ARCHIVE_COUNT_EVENTS.has(event.event))) recountRef.current?.();
  }, [boardId, giveUp]);

  // The held frames belong to the board being left, so they are dropped, not applied.
  useEffect(() => () => {
    if (activeRef.current) stop(activeRef.current);
    activeRef.current = null;
  }, [boardId]);

  return { onEvent, start, giveUp };
}

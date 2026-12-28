import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { deleteLaneView, getLaneView, markLaneViewSeen, saveLaneView } from "../api/boards";
import { useToast } from "../contexts/useToast";
import type { BoardOrderChange, LaneView, LaneViewSeen, LaneViewWrite } from "../types";
import { laneViewBody } from "../utils/laneView";

/** How long the board's skeleton waits for My view once the board itself is there (#2705). */
export const LANE_VIEW_WAIT_MS = 2000;
/** How long Try again stays busy before it can be pressed again: a request that never ends must not lock it. */
export const LANE_VIEW_RETRY_WAIT_MS = 10000;
/** Every My view toast shares it: the next change to the view replaces or removes the one before. */
export const MY_VIEW_TOAST_KEY = "my-view";

/** `viewMoved`: whether it moved lanes in My view as well. Known only for a change that arrived during the visit. */
export type SeenBoardOrderChange = BoardOrderChange & { viewMoved?: boolean };

interface Snapshot {
  status: "loading" | "ready" | "failed";
  /** The record as this tab last left it, saved or not. */
  view: LaneView | null;
  /** Failed loads so far: a retry that fails again is a new message. */
  loadFailures: number;
  /** Try again was pressed and has not been answered. `status` stays "failed": the board keeps showing. */
  retrying: boolean;
  /** A view that is on arrived too late to apply by itself. It waits for `applyLate`, and `status` stays "failed". */
  lateView: boolean;
  /** Failed saves since the last one that worked; 0 means everything is saved. */
  saveFailures: number;
  /** Someone else changed the board order since this user last looked at it; null once they have. */
  boardOrderChange: SeenBoardOrderChange | null;
  /** Lanes someone else added that joined the end of My order during this visit ("New lane"). */
  newLanes: ReadonlySet<number>;
}

type ClearResult = "cleared" | "failed" | "superseded";
type Op =
  | { kind: "put"; body: LaneViewWrite }
  | { kind: "delete"; before: Snapshot; done: (result: ClearResult) => void };

/** Writes still on their way, by board, so leaving a board and coming straight back never reads the state before them. */
const writing = new Map<number, Promise<void>>();

/** The record as the board draws it until the server answers. Mirrors the server, which keeps no empty record. */
function localView(body: LaneViewWrite, prev: LaneView | null): LaneView | null {
  const { sort } = body;
  if (!body.is_active && !sort && body.lane_ids.length === 0) return null;
  return {
    ...body,
    sort: sort && {
      ...sort,
      label: prev?.sort?.key === sort.key ? prev.sort.label : null,
      then_by_label: prev?.sort?.then_by === sort.then_by ? prev.sort.then_by_label : null,
    },
  };
}

/**
 * One board's My view: the record, and the only way to write it.
 *
 * Requests run one at a time and only the newest waiting change is sent. PUT replaces the whole record, so
 * nothing is lost by skipping one in between, and a DELETE in the same queue cannot be undone by an earlier PUT
 * that arrives late. It is a class rather than hook state so that the queue drains after the board is left.
 */
class LaneViewStore {
  private snap: Snapshot = { status: "loading", view: null, loadFailures: 0, retrying: false, lateView: false, saveFailures: 0, boardOrderChange: null, newLanes: new Set() };
  /** Lanes this user added during the visit: never "new" to them. */
  private readonly ownLanes = new Set<number>();
  /** What to tell the server was looked at, once no change to the view is waiting. */
  private seen: LaneViewSeen | null = null;
  private listeners = new Set<() => void>();
  private loadSeq = 0;
  /** The request the board stopped waiting for. */
  private gaveUpSeq = 0;
  /** The late answer behind `lateView`. */
  private late: Pick<Snapshot, "view" | "boardOrderChange"> | null = null;
  private queued: Op | null = null;
  private busy = false;

  private readonly boardId: number;
  constructor(boardId: number) { this.boardId = boardId; }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snap;
  private set(patch: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  load = async () => {
    const seq = ++this.loadSeq;
    this.late = null;
    if (this.snap.status === "failed") this.set({ retrying: true, lateView: false });
    try {
      await writing.get(this.boardId);
      const { view, board_order_change } = await getLaneView(this.boardId);
      // An answer without the key is not "no view": taking it for one would let the next change overwrite the record.
      if (view === undefined) throw new Error("not a lane view");
      if (seq !== this.loadSeq) return;
      const got = { view, boardOrderChange: board_order_change ?? null };
      // Too late for a view that is on: lanes must not move under the viewer, so it is held until they ask.
      // Any other answer moves nothing.
      if (seq === this.gaveUpSeq && view?.is_active) { this.late = got; this.set({ lateView: true }); return; }
      this.set({ status: "ready", retrying: false, lateView: false, ...got });
    } catch {
      // A request given up on has been counted already.
      if (seq === this.loadSeq && seq !== this.gaveUpSeq) this.fail();
    }
  };
  private fail() {
    this.late = null;
    this.set({ status: "failed", retrying: false, lateView: false, loadFailures: this.snap.loadFailures + 1 });
  }
  /** Applies the held answer without asking again: a server that is always slow would time out on every press. */
  applyLate = () => {
    const got = this.late;
    if (!got) return;
    this.late = null;
    this.set({ status: "ready", lateView: false, ...got });
    // Board order changes that arrived while it was held were not noted.
    void this.refreshBoardOrderChange();
  };
  /** Stops waiting: the board is shown without it, or Try again is offered again. */
  giveUp = () => {
    if (this.snap.status !== "loading" && !this.snap.retrying) return;
    this.gaveUpSeq = this.loadSeq;
    this.fail();
  };

  write = (body: LaneViewWrite) => {
    // Until the record has loaded, a write would replace one nobody has seen.
    if (this.snap.status !== "ready") return;
    // Going back to the board order is looking at it.
    this.set({ view: localView(body, this.snap.view), ...(body.is_active ? null : { boardOrderChange: null }) });
    this.enqueue({ kind: "put", body });
  };
  clear = () => new Promise<ClearResult>((done) => {
    const before = this.snap;
    this.set({ view: null, saveFailures: 0, boardOrderChange: null });
    this.enqueue({ kind: "delete", before, done });
  });

  /** Lanes added since My order was made. They join its end, and stay marked as new until the board is left. */
  noticeLanes = (added: number[]) => {
    const { view, newLanes } = this.snap;
    const ids = view ? added.filter((id) => !view.lane_ids.includes(id)) : [];
    if (!view || ids.length === 0) return;
    this.set({
      view: { ...view, lane_ids: [...view.lane_ids, ...ids] },
      newLanes: new Set([...newLanes, ...ids.filter((id) => !this.ownLanes.has(id))]),
    });
    this.markSeen({ lanes: ids });
  };
  /** The board can hear of the user's own new lane over the socket first, so it may be marked already. */
  ownLane = (id: number) => {
    this.ownLanes.add(id);
    if (this.snap.newLanes.has(id)) this.set({ newLanes: new Set([...this.snap.newLanes].filter((n) => n !== id)) });
  };
  noteBoardOrderChange = (changedBy: string | null, viewMoved?: boolean) => {
    const { view, boardOrderChange: before } = this.snap;
    if (!view?.is_active) return;
    // The notice covers every change since the last look: one that moved nothing does not take back one that did.
    this.set({ boardOrderChange: { changed_by: changedBy, viewMoved: !before || viewMoved || before.viewMoved === false ? viewMoved : before.viewMoved } });
  };
  /** After a reconnect: a reorder missed while offline. Only the notice, so the lanes never move under the viewer. */
  refreshBoardOrderChange = async () => {
    const before = this.snap;
    if (!before.view?.is_active || this.busy) return;
    const answer = await getLaneView(this.boardId).catch(() => null);
    // Anything that happened meanwhile is newer than this answer.
    if (answer && this.snap === before && !this.busy) this.set({ boardOrderChange: answer.board_order_change ?? null });
  };
  boardOrderSeen = () => {
    if (!this.snap.boardOrderChange) return;
    this.set({ boardOrderChange: null });
    this.markSeen({ board_order: true });
  };
  private markSeen(seen: LaneViewSeen) {
    this.seen = { ...this.seen, ...seen, ...(seen.lanes && { lanes: [...(this.seen?.lanes ?? []), ...seen.lanes] }) };
    this.run();
  }

  private enqueue(op: Op) {
    if (this.queued?.kind === "delete") this.queued.done("superseded");
    this.queued = op;
    this.run();
  }
  private run() {
    if (this.busy) return;
    this.busy = true;
    const run = this.drain().finally(() => {
      this.busy = false;
      if (writing.get(this.boardId) === run) writing.delete(this.boardId);
    });
    writing.set(this.boardId, run);
  }
  private take() { const op = this.queued; this.queued = null; return op; }
  private async drain() {
    for (;;) {
      const op = this.take();
      if (op) { await this.send(op); continue; }
      const { seen } = this;
      if (!seen) return;
      this.seen = null;
      // Nothing on screen depends on it: if it fails, the notice or the tag is there again next visit.
      await markLaneViewSeen(this.boardId, seen).catch(() => undefined);
    }
  }
  private async send(op: Op) {
    let saved: Pick<Snapshot, "view" | "boardOrderChange"> | null = null;
    let ok = true;
    const noticeBefore = this.snap.boardOrderChange;
    try {
      if (op.kind === "put") {
        const { view, board_order_change } = await saveLaneView(this.boardId, op.body);
        // The answer does not say whether the change moved lanes here, and the notice on screen may know.
        saved = { view, boardOrderChange: board_order_change ? { ...this.snap.boardOrderChange, ...board_order_change } : null };
      }
      else await deleteLaneView(this.boardId);
    } catch {
      ok = false;
    }
    // A newer change is waiting: what is on screen is that one, and its own answer decides.
    if (this.queued) { if (op.kind === "delete") op.done("superseded"); return; }
    if (op.kind === "put") {
      if (!saved) { this.set({ saveFailures: this.snap.saveFailures + 1 }); return; }
      // The server has not heard yet that the change was looked at, or which lanes joined the end meanwhile.
      if (this.seen?.board_order) saved.boardOrderChange = null;
      // A teammate's reorder that arrived during the request, or a look at one, is newer than this answer.
      if (this.snap.boardOrderChange !== noticeBefore) saved.boardOrderChange = this.snap.boardOrderChange;
      if (this.seen?.lanes && saved.view) saved.view = { ...saved.view, lane_ids: [...new Set([...saved.view.lane_ids, ...this.seen.lanes])] };
      this.set({ ...saved, saveFailures: 0 });
    }
    else {
      if (!ok) this.set({ view: op.before.view, saveFailures: op.before.saveFailures, boardOrderChange: op.before.boardOrderChange });
      op.done(ok ? "cleared" : "failed");
    }
  }
}

export interface LaneViewApi extends Snapshot {
  /** The board should keep its skeleton: drawing it now would move the lanes a moment later. */
  waiting: boolean;
  /** Shows and saves a whole record. Does nothing until the record has loaded. */
  write: (body: LaneViewWrite) => void;
  /** Deletes the record, with a toast that offers Undo. `clean` is applied to what Undo saves, when it is pressed. */
  reset: (clean?: (body: LaneViewWrite) => LaneViewWrite) => Promise<void>;
  retryLoad: () => void;
  /** Turns on the view that arrived too late (`lateView`). */
  applyLate: () => void;
  noticeLanes: (ids: number[]) => void;
  /** This user just added the lane, so it is not new to them. */
  ownLane: (id: number) => void;
  /** A teammate's new board order arrived; null when unnamed. `viewMoved`: see `LaneSortState.movesWith`. */
  noteBoardOrderChange: (changedBy: string | null, viewMoved?: boolean) => void;
  /** Asks again whether the board order changed, after the socket was away. */
  refreshBoardOrderChange: () => Promise<void>;
  /** The user dismissed the notice or looked at the board order. */
  boardOrderSeen: () => void;
}

/** The signed-in user's My view of one board (#2705). `enabled: false` neither reads nor offers it. */
export function useLaneView(boardId: number, boardReady: boolean, enabled: boolean): LaneViewApi | null {
  const store = useMemo(() => new LaneViewStore(boardId), [boardId]);
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { notify, dismiss } = useToast();

  useEffect(() => { if (enabled) void store.load(); }, [store, enabled]);
  const waiting = snap.status === "loading";
  useEffect(() => {
    if (!enabled || !waiting || !boardReady) return;
    const t = setTimeout(store.giveUp, LANE_VIEW_WAIT_MS);
    return () => clearTimeout(t);
  }, [store, enabled, waiting, boardReady]);
  useEffect(() => {
    if (!snap.retrying) return;
    const t = setTimeout(store.giveUp, LANE_VIEW_RETRY_WAIT_MS);
    return () => clearTimeout(t);
  }, [store, snap.retrying]);

  // Undo belongs to the board it was offered on, and to the state the reset left.
  const shown = useRef<LaneViewStore | null>(null);
  useEffect(() => {
    shown.current = store;
    return () => { shown.current = null; dismiss(MY_VIEW_TOAST_KEY); };
  }, [store, dismiss]);
  const write = useCallback((body: LaneViewWrite) => { dismiss(MY_VIEW_TOAST_KEY); store.write(body); }, [store, dismiss]);
  const reset = useCallback(async (clean = (body: LaneViewWrite) => body) => {
    const { view } = store.getSnapshot();
    if (!view) return;
    const result = await store.clear();
    if (shown.current !== store || result === "superseded") return;
    notify(result === "failed"
      ? { key: MY_VIEW_TOAST_KEY, variant: "danger", title: "Failed to reset your view. Please try again." }
      : {
        key: MY_VIEW_TOAST_KEY,
        variant: "success",
        title: "You're back on the board order. Your view was cleared.",
        action: { label: "Undo", onAction: () => write(clean(laneViewBody(view))), undo: true },
      });
  }, [store, notify, write]);

  return useMemo(
    () => (enabled ? { ...snap, waiting, write, reset, retryLoad: () => void store.load(), applyLate: store.applyLate, noticeLanes: store.noticeLanes, ownLane: store.ownLane, noteBoardOrderChange: store.noteBoardOrderChange, refreshBoardOrderChange: store.refreshBoardOrderChange, boardOrderSeen: store.boardOrderSeen } : null),
    [enabled, snap, waiting, write, reset, store],
  );
}

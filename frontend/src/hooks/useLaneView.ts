import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { deleteLaneView, getLaneView, saveLaneView } from "../api/boards";
import { useToast } from "../contexts/useToast";
import type { LaneView, LaneViewWrite } from "../types";
import { laneViewBody } from "../utils/laneView";

/** How long the board's skeleton waits for My view once the board itself is there (#2705). */
export const LANE_VIEW_WAIT_MS = 2000;
const TOAST_KEY = "my-view";

interface Snapshot {
  status: "loading" | "ready" | "failed";
  /** The record as this tab last left it, saved or not. */
  view: LaneView | null;
  /** Failed loads so far: a retry that fails again is a new message. */
  loadFailures: number;
  /** Failed saves since the last one that worked; 0 means everything is saved. */
  saveFailures: number;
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
  private snap: Snapshot = { status: "loading", view: null, loadFailures: 0, saveFailures: 0 };
  private listeners = new Set<() => void>();
  private loadSeq = 0;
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
    try {
      await writing.get(this.boardId);
      const { view } = await getLaneView(this.boardId);
      // An answer without the key is not "no view": taking it for one would let the next change overwrite the record.
      if (view === undefined) throw new Error("not a lane view");
      if (seq === this.loadSeq) this.set({ status: "ready", view });
    } catch {
      if (seq === this.loadSeq) this.fail();
    }
  };
  private fail() { this.set({ status: "failed", loadFailures: this.snap.loadFailures + 1 }); }
  /** The board is shown without it. The answer is dropped if it still comes: lanes must not move under the viewer. */
  giveUp = () => {
    if (this.snap.status !== "loading") return;
    this.loadSeq += 1;
    this.fail();
  };

  write = (body: LaneViewWrite) => {
    // Until the record has loaded, a write would replace one nobody has seen.
    if (this.snap.status !== "ready") return;
    this.set({ view: localView(body, this.snap.view) });
    this.enqueue({ kind: "put", body });
  };
  clear = () => new Promise<ClearResult>((done) => {
    const before = this.snap;
    this.set({ view: null, saveFailures: 0 });
    this.enqueue({ kind: "delete", before, done });
  });

  private enqueue(op: Op) {
    if (this.queued?.kind === "delete") this.queued.done("superseded");
    this.queued = op;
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
    for (let op = this.take(); op; op = this.take()) await this.send(op);
  }
  private async send(op: Op) {
    let saved: LaneView | null = null;
    let ok = true;
    try {
      if (op.kind === "put") saved = (await saveLaneView(this.boardId, op.body)).view;
      else await deleteLaneView(this.boardId);
    } catch {
      ok = false;
    }
    // A newer change is waiting: what is on screen is that one, and its own answer decides.
    if (this.queued) { if (op.kind === "delete") op.done("superseded"); return; }
    if (op.kind === "put") this.set(ok ? { view: saved, saveFailures: 0 } : { saveFailures: this.snap.saveFailures + 1 });
    else {
      if (!ok) this.set({ view: op.before.view, saveFailures: op.before.saveFailures });
      op.done(ok ? "cleared" : "failed");
    }
  }
}

export interface LaneViewApi extends Snapshot {
  /** The board should keep its skeleton: drawing it now would move the lanes a moment later. */
  waiting: boolean;
  /** Shows and saves a whole record. Does nothing until the record has loaded. */
  write: (body: LaneViewWrite) => void;
  /** Deletes the record, with a toast that offers Undo. */
  reset: () => Promise<void>;
  retryLoad: () => void;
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

  // Undo belongs to the board it was offered on, and to the state the reset left.
  const shown = useRef<LaneViewStore | null>(null);
  useEffect(() => {
    shown.current = store;
    return () => { shown.current = null; dismiss(TOAST_KEY); };
  }, [store, dismiss]);
  const write = useCallback((body: LaneViewWrite) => { dismiss(TOAST_KEY); store.write(body); }, [store, dismiss]);
  const reset = useCallback(async () => {
    const { view } = store.getSnapshot();
    if (!view) return;
    const result = await store.clear();
    if (shown.current !== store || result === "superseded") return;
    notify(result === "failed"
      ? { key: TOAST_KEY, variant: "danger", title: "Failed to reset your view. Please try again." }
      : {
        key: TOAST_KEY,
        variant: "success",
        title: "You're back on the board order. Your view was cleared.",
        action: { label: "Undo", onAction: () => write(laneViewBody(view)), undo: true },
      });
  }, [store, notify, write]);

  return useMemo(
    () => (enabled ? { ...snap, waiting, write, reset, retryLoad: () => void store.load() } : null),
    [enabled, snap, waiting, write, reset, store],
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pointerWithin, type Announcements, type DragEndEvent, type DragOverEvent, type DragStartEvent } from "@dnd-kit/core";
import { moveCard } from "../../api/cards";
import { useDragSensors } from "../../hooks/useDragSensors";
import { useCardSettle } from "../../hooks/useMotion";
import type { MoveBlockedError } from "../../hooks/useBoard";
import type { CardChildrenColumn, ChildrenViewBoard, ChildrenViewChild, ChildrenViewRow } from "../../types";
import { useChildClassBoard, type ClassBoardData } from "../Card/cardChildren";
import { childDropForecast, otherRowMessage, resolveChildDrop, type ChildDragSource, type ChildDropTarget } from "../../utils/childDrag";
import { NO_OVERRIDE, overrideEligibility, type OverrideEligibility } from "../../utils/forceOverride";
import { moveBlockedFromError } from "../../utils/moveFailure";

/** A refusal for `MoveBlockedToast`, with the retry its "Move anyway" sends. */
export interface ChildDragBlocked {
  error: MoveBlockedError;
  eligibility: OverrideEligibility;
  childId: number;
  retry?: (reason?: string) => Promise<unknown>;
}

interface Pending {
  columnId: number;
  /** The read counter when the move resolved: only a read started after it may clear the entry. */
  settledAt: number | null;
}

interface Args {
  boards: ReadonlyMap<number, ChildrenViewBoard>;
  currentUserId: number | null;
  /** False on phone, while the Move picker is open and while moves are paused: every sensor is disabled (#2963). */
  enabled: boolean;
  /** A move the server took: announce it, put focus back on the card and re-read. */
  onMoved: (child: ChildrenViewChild, column: CardChildrenColumn, rowId: number) => void;
  /** The assignee override needs a reason, which only the Move picker asks for: open it on that column. */
  onNeedsReason: (source: ChildDragSource, column: CardChildrenColumn) => void;
  /** The optimistic overlay changed: the card remounts in another cell, so focus has to be placed again. */
  onOverlayChange: (source: ChildDragSource) => void;
  /** The board the page holds: a child on it is forecast from these cards, with no second read (#3556). */
  loadedBoard?: ClassBoardData | null;
}

/** The grid's wording for the same case (BoardView, #2325). */
export const PAUSED_MESSAGE = "Move canceled, moves are paused while the board is offline";
const sourceOf = (d: unknown) => (d as { current?: ChildDragSource } | undefined)?.current ?? null;
const targetOf = (d: unknown) => (d as { current?: ChildDropTarget } | undefined)?.current ?? null;

/**
 * Children-mode drag and drop (#2960). The rules are `utils/childDrag.ts`; this hook owns the drag state, the
 * optimistic overlay and the move call. The overlay is a child → column remap applied when rows render, never a
 * write into the read store: a live re-read already in flight when the move resolved returns the old column, and
 * an entry is cleared only by a read that started after the move resolved, so the card never bounces back.
 */
export function useChildrenDrag({ boards, loadedBoard, currentUserId, enabled, onMoved, onNeedsReason, onOverlayChange }: Args) {
  // Disabled sensors, never an empty list: swapping 2 entries for 0 made React warn that DndContext's effect
  // dependencies changed size (#2963). Never `undefined` either: DndContext falls back to its default sensors.
  const sensors = useDragSensors({ enabled });
  const [active, setActive] = useState<ChildDragSource | null>(null);
  const [over, setOver] = useState<ChildDropTarget | null>(null);
  const [pending, setPending] = useState<ReadonlyMap<number, Pending>>(new Map());
  const [blocked, setBlocked] = useState<ChildDragBlocked | null>(null);
  const reads = useRef(0);
  // The dragged card's board, for its class limits (#3556).
  const classBoard = useChildClassBoard(active?.boardId, loadedBoard);
  const cb = useRef({ onMoved, onNeedsReason, onOverlayChange });
  cb.current = { onMoved, onNeedsReason, onOverlayChange };
  // Read at drop time: disabling the sensors does not cancel a drag already in progress (#2325).
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const settleCard = useCardSettle((id) => `[data-child-card="${id}"]`);

  const patch = useCallback((source: ChildDragSource, entry: Pending | null) => {
    const id = source.child.id;
    setPending((m) => {
      const n = new Map(m);
      if (entry) n.set(id, entry);
      else n.delete(id);
      return n;
    });
    cb.current.onOverlayChange(source);
  }, []);

  /** A children read starts: returns its sequence number for `readDone`. */
  const readStarted = useCallback(() => ++reads.current, []);
  /** A read landed: it clears every move that resolved before it started. A failed read clears nothing. */
  const readDone = useCallback((seq: number) => {
    setPending((m) => {
      if (![...m.values()].some((p) => p.settledAt != null && p.settledAt < seq)) return m;
      return new Map([...m].filter(([, p]) => p.settledAt == null || p.settledAt >= seq));
    });
  }, []);

  type Send = (source: ChildDragSource, column: CardChildrenColumn, force: boolean, reason?: string) => Promise<unknown>;
  const sendRef = useRef<Send | null>(null);
  const send = useCallback(async (source: ChildDragSource, column: CardChildrenColumn, force: boolean, reason?: string) => {
    const { child, rowId, boardId } = source;
    patch(source, { columnId: column.id, settledAt: null });
    settleCard(child.id);
    try {
      // 9999 lands it last: `card_count` is a count, not a slot, so a gap left by an archived card puts it higher (#3360).
      await moveCard(boardId, child.id, { column_id: column.id, position: 9999, ...(reason ? { override_reason: reason } : {}) }, force);
      setPending((m) => (m.has(child.id) ? new Map(m).set(child.id, { columnId: column.id, settledAt: reads.current }) : m));
      setBlocked(null);
      cb.current.onMoved(child, column, rowId);
      return { ok: true };
    } catch (err) {
      // Rollback: the overlay entry goes, so the card is back where the last read put it.
      patch(source, null);
      const board = boards.get(boardId);
      setBlocked({
        error: moveBlockedFromError(err),
        eligibility: board ? overrideEligibility({ role: board.role, userId: currentUserId, allowAssigneeOverride: undefined, card: { assignee: child.assignee, assigned_by: null } }) : NO_OVERRIDE,
        childId: child.id,
        // Through the ref: the callback can't name itself while it is being declared.
        retry: async (why?: string) => sendRef.current?.(source, column, true, why),
      });
      return { ok: false, error: err };
    }
  }, [boards, currentUserId, patch, settleCard]);
  useEffect(() => { sendRef.current = send; }, [send]);

  const onDragStart = useCallback((e: DragStartEvent) => {
    setBlocked(null);
    setActive(sourceOf(e.active.data));
  }, []);
  const onDragOver = useCallback((e: DragOverEvent) => setOver(targetOf(e.over?.data)), []);
  const onDragCancel = useCallback(() => { setActive(null); setOver(null); }, []);
  const onDragEnd = useCallback((e: DragEndEvent) => {
    const source = sourceOf(e.active.data);
    const target = targetOf(e.over?.data);
    setActive(null);
    setOver(null);
    if (!source) return;
    // A drag that started before moves were paused must not land (#2325); its announcement says so.
    if (!enabledRef.current) return;
    const board = boards.get(source.boardId);
    const drop = resolveChildDrop(source, target, board, { userId: currentUserId }, classBoard);
    if (drop.kind === "none") return;
    if (drop.kind === "other-row") {
      setBlocked({ error: { code: "move_failed", detail: otherRowMessage(source.child.title) }, eligibility: NO_OVERRIDE, childId: source.child.id });
      return;
    }
    if (drop.kind === "refused") {
      // The picker's own refusal, before anything is sent: the toast's limit copy, with no override offered.
      const { column, classLimit } = drop;
      const hard = board?.enforce_wip_hard;
      const error: MoveBlockedError = classLimit
        ? { code: hard ? "class_wip_hard_blocked" : "class_wip_limit_exceeded", column_name: column.name, class_name: classLimit.name, current_count: classLimit.count, wip_limit: classLimit.limit }
        : { code: hard ? "wip_hard_blocked" : "wip_limit_exceeded", column_name: column.name, current_count: column.card_count, wip_limit: column.wip_limit ?? 0 };
      setBlocked({ error, eligibility: NO_OVERRIDE, childId: source.child.id });
      return;
    }
    if (drop.kind === "needs-reason") { cb.current.onNeedsReason(source, drop.column); return; }
    void send(source, drop.column, drop.force);
  }, [boards, classBoard, currentUserId, send]);

  /** Rows with the optimistic columns applied; the same array when nothing is pending. */
  const applyPending = useCallback((rows: ChildrenViewRow[]) => {
    if (pending.size === 0) return rows;
    return rows.map((r) => (r.children.some((k) => pending.has(k.id))
      ? { ...r, children: r.children.map((k) => { const p = pending.get(k.id); return p ? { ...k, column_id: p.columnId } : k; }) }
      : r));
  }, [pending]);

  const forecast = useMemo(() => childDropForecast(active, active ? boards.get(active.boardId) : null, { userId: currentUserId }, classBoard), [active, boards, classBoard, currentUserId]);

  const columnName = useCallback((t: ChildDropTarget | null) => (t ? boards.get(t.boardId)?.columns.find((c) => c.id === t.columnId)?.name : undefined), [boards]);
  // dnd-kit's defaults read "draggable item child:12"; these name the card and the column.
  const announcements = useMemo<Announcements>(() => ({
    onDragStart: ({ active: a }) => {
      const s = sourceOf(a.data);
      const n = s ? childDropForecast(s, boards.get(s.boardId), { userId: currentUserId }).size : 0;
      return `Card ${s?.child.title ?? ""} picked up.${n > 0 ? ` ${n} ${n === 1 ? "column" : "columns"} in its row would refuse it.` : ""}`;
    },
    onDragOver: ({ active: a, over: o }) => {
      const s = sourceOf(a.data);
      const t = targetOf(o?.data);
      if (!s || !t) return undefined;
      if (t.rowId !== s.rowId || t.boardId !== s.boardId) return `${columnName(t) ?? "A column"} in another row: not allowed, a card stays in its own row.`;
      return `${s.child.title} is over ${columnName(t) ?? "a column"}.`;
    },
    onDragEnd: ({ active: a, over: o }) => {
      const s = sourceOf(a.data);
      const t = targetOf(o?.data);
      if (!s) return undefined;
      if (!enabledRef.current) return PAUSED_MESSAGE;
      // A refusal is said by the move toast; an accepted move by the view's own status line.
      if (t && (t.rowId !== s.rowId || t.boardId !== s.boardId)) return `${s.child.title} dropped outside its row. Not moved.`;
      if (!t || t.columnId === s.child.column_id) return `${s.child.title} was dropped where it was.`;
      return undefined;
    },
    onDragCancel: ({ active: a }) => `Drag canceled. ${sourceOf(a.data)?.child.title ?? "The card"} stays where it was.`,
  }), [boards, columnName, currentUserId]);

  return {
    sensors,
    enabled,
    collisionDetection: pointerWithin,
    onDragStart, onDragOver, onDragEnd, onDragCancel, announcements,
    active, over, forecast, pending, applyPending,
    blocked, dismissBlocked: useCallback(() => setBlocked(null), []),
    readStarted, readDone,
  };
}

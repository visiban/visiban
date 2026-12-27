import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { isAxiosError } from "axios";
import { saveBoardOrder } from "../../api/boards";
import type { ToastApi } from "../../contexts/useToast";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { clampLeftToVisible, useAnchoredPlacement, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import type { LaneSortState } from "../../hooks/useLaneSort";
import type { Swimlane } from "../../types";
import { ordinal } from "../../utils/laneSort";
import { boardOrderAudience, boardOrderConflict, undoConflictTitle } from "../../utils/boardOrder";
import { BOARD_ORDER_UNDO_MS } from "./useSaveBoardOrder";

/** Escape on a picked-up lane puts it back (#2701). Above inline board text fields (21), below board popovers (25). */
export const LANE_PICKUP_ESCAPE_PRIORITY = 22;
/** Escape closes the "Lanes are sorted" prompt, like the other board popovers (#2701). */
export const LANE_SORTED_PROMPT_ESCAPE_PRIORITY = 25;
const TOAST_KEY = "board-order";

export type LaneMove = "up" | "down" | "top" | "bottom";

/**
 * The board order after moving `laneId` (#2701), or null when it is already at
 * that edge. Moves are relative to the lanes on screen (`visibleIds`), so a lane
 * hidden by a filter is never the "one place" a lane moves past; the result is
 * still the whole board order.
 */
export function movedOrder(order: readonly number[], visibleIds: readonly number[], laneId: number, move: LaneMove): number[] | null {
  const vis = visibleIds.filter((id) => order.includes(id));
  const at = vis.indexOf(laneId);
  if (at === -1) return null;
  if ((move === "up" || move === "top") && at === 0) return null;
  if ((move === "down" || move === "bottom") && at === vis.length - 1) return null;
  const rest = order.filter((id) => id !== laneId);
  let index: number;
  if (move === "top") index = 0;
  else if (move === "bottom") index = rest.length;
  else if (move === "up") index = rest.indexOf(vis[at - 1]);
  else index = rest.indexOf(vis[at + 1]) + 1;
  return [...rest.slice(0, index), laneId, ...rest.slice(index)];
}

/**
 * The lane a list control moved (#2701): the one that travelled furthest, the first of them on a
 * tie. A Move up / Move down swaps two neighbors, so either is a true answer; it only names the
 * lane in a failed save's "is back in Nth place". Null when nothing moved.
 */
export function movedLaneId(before: readonly number[], after: readonly number[]): number | null {
  let best: number | null = null;
  let far = 0;
  after.forEach((id, i) => {
    const d = Math.abs(i - before.indexOf(id));
    if (d > far) { far = d; best = id; }
  });
  return best;
}

interface Args {
  boardId: number;
  /** Every lane, in board order. */
  swimlanes: readonly Swimlane[];
  /** The lanes on screen, top to bottom. */
  visibleIds: readonly number[];
  laneSort: LaneSortState;
  memberCount: number;
  /** Applies a lane list to board state (the socket handler's updater). */
  applySwimlaneOrder: (lanes: Swimlane[]) => void;
  notify: ToastApi["notify"];
  now?: () => number;
}

/**
 * Manual lane reorder from the lane's handle (#2701, canvas screen 4).
 *
 * Every move writes the shared board order, so every result is said: the move
 * is announced with the new place, the toast names who it changed it for and
 * offers Undo, and a failed save puts the lane back and says so as an alert.
 * Moves within {@link BOARD_ORDER_UNDO_MS} of each other are one run, and Undo
 * restores the order from before the run, because Alt + arrow saves on each
 * press and nobody wants to undo a run one press at a time.
 *
 * While a sort is on, the order on screen is not the board order, so nothing
 * moves: pressing the handle opens a prompt offering the two things the person
 * could mean (pin the lane, or turn the sort off and reorder).
 */
export function useLaneReorder({ boardId, swimlanes, visibleIds, laneSort, memberCount, applySwimlaneOrder, notify, now = Date.now }: Args) {
  const { sort, announce } = laneSort;
  // My order (#2705) is on screen, not the board order: a move made there must never be saved for everyone.
  const mineByHand = laneSort.mine === "manual";
  const lanesRef = useRef(swimlanes);
  lanesRef.current = swimlanes;
  const visibleRef = useRef(visibleIds);
  visibleRef.current = visibleIds;

  // React re-inserts a moved lane's DOM node, which drops focus to <body>; the handle is focused again after the render.
  const focusLane = useRef<number | null>(null);
  useLayoutEffect(() => {
    const id = focusLane.current;
    if (id == null) return;
    focusLane.current = null;
    const el = document.querySelector<HTMLElement>(`[data-lane-handle="${id}"]`);
    if (el && document.activeElement !== el) el.focus();
  });

  const byIds = useCallback((ids: readonly number[]) => {
    const byId = new Map(lanesRef.current.map((l) => [l.id, l]));
    return ids.flatMap((id, position) => (byId.has(id) ? [{ ...byId.get(id)!, position }] : []));
  }, []);
  const place = (ids: readonly number[], laneId: number) => `${ordinal(ids.indexOf(laneId) + 1)}`;
  const nameOf = (laneId: number) => lanesRef.current.find((l) => l.id === laneId)?.name ?? "The lane";

  // Saves run one at a time, so each one's expected order is the order the previous one wrote.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const run = useRef<{ start: number[]; at: number } | null>(null);

  /**
   * Puts the board back to `start`, the order before the run. `after` is the order the run's last
   * save wrote, sent as the expected order: a teammate's change since then refuses the Undo (409)
   * rather than being overwritten, which reading the current order off the screen would do.
   */
  const undoRun = useCallback(async (start: number[], after: number[]) => {
    run.current = null;
    try {
      const restored = await saveBoardOrder(boardId, start, after, { reason: "undo" });
      applySwimlaneOrder(restored);
      notify({ key: TOAST_KEY, variant: "success", title: "Board order restored." });
    } catch (err) {
      const c = boardOrderConflict(err);
      if (c) {
        if (c.swimlanes) applySwimlaneOrder(c.swimlanes);
        notify({ key: TOAST_KEY, variant: "danger", title: undoConflictTitle(c.changedBy) });
        return;
      }
      notify({ key: TOAST_KEY, variant: "danger", title: "Failed to undo. Please try again." });
    }
  }, [boardId, applySwimlaneOrder, notify]);

  /** Shows `after` at once, then saves it as the board order. `before` is the board order it replaces. */
  const commit = useCallback((laneId: number, before: number[], after: number[], keepFocus: boolean) => {
    if (mineByHand) return;
    if (keepFocus) focusLane.current = laneId;
    applySwimlaneOrder(byIds(after));
    const t = now();
    const start = run.current && t - run.current.at <= BOARD_ORDER_UNDO_MS ? run.current.start : before;
    run.current = { start, at: t };
    pending.current += 1;
    queue.current = queue.current.then(async () => {
      try {
        const lanes = await saveBoardOrder(boardId, after, before, { reason: "manual" });
        pending.current -= 1;
        // A later press is already on screen; only the last save's answer may replace it.
        if (pending.current === 0) applySwimlaneOrder(lanes);
        notify({
          key: TOAST_KEY,
          variant: "success",
          title: `Lane order changed for ${boardOrderAudience(memberCount)}.`,
          durationMs: BOARD_ORDER_UNDO_MS,
          // The move itself was announced with its new place: one announcement per action.
          announce: false,
          action: { label: "Undo", pendingLabel: "Undoing…", onAction: () => undoRun(start, after), undo: true },
        });
      } catch (err) {
        pending.current -= 1;
        run.current = null;
        const body = isAxiosError(err) && err.response?.status === 409 ? (err.response.data as { swimlanes?: Swimlane[] }) : null;
        const back = Array.isArray(body?.swimlanes) ? body!.swimlanes : byIds(before);
        if (keepFocus) focusLane.current = laneId;
        applySwimlaneOrder(back);
        notify({
          key: TOAST_KEY,
          variant: "danger",
          title: `Failed to save lane order. Please try again. ${nameOf(laneId)} is back in ${place(back.map((l) => l.id), laneId)} place.`,
        });
      }
    });
  }, [boardId, applySwimlaneOrder, byIds, notify, memberCount, undoRun, now, mineByHand]);

  // ---- Keyboard pick-up (Space, arrows, Space / Escape) ----
  const [picked, setPicked] = useState<{ laneId: number; start: number[] } | null>(null);
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const cancelPickup = useCallback((refocus: boolean) => {
    const p = pickedRef.current;
    if (!p) return false;
    if (refocus) focusLane.current = p.laneId;
    applySwimlaneOrder(byIds(p.start));
    pickedRef.current = null;
    setPicked(null);
    announce(`Move canceled. ${nameOf(p.laneId)} is back in ${place(p.start, p.laneId)} place.`);
    return true;
  }, [applySwimlaneOrder, byIds, announce]);
  useEscapeStack(() => {
    if (!cancelPickup(true)) return false;
  }, LANE_PICKUP_ESCAPE_PRIORITY);
  // Focus leaving the picked-up handle (Tab, a click elsewhere) cancels the pick-up: a lane left
  // half-moved with no focused handle could only be dropped by finding it again. A move re-inserts
  // the lane's DOM node, which blurs the handle for a moment before the layout effect focuses it
  // again, so the check waits a task and ignores a blur after which the handle has focus back.
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (blurTimer.current) clearTimeout(blurTimer.current); }, []);
  const onHandleBlur = useCallback((lane: Swimlane) => {
    if (pickedRef.current?.laneId !== lane.id) return;
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = setTimeout(() => {
      blurTimer.current = null;
      const p = pickedRef.current;
      if (!p || p.laneId !== lane.id) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.getAttribute("data-lane-handle") === String(lane.id)) return;
      cancelPickup(false);
    }, 0);
  }, [cancelPickup]);
  // A sort turned on mid pick-up puts the lane back: the screen order is no longer the board order.
  useEffect(() => {
    if (sort && pickedRef.current) {
      applySwimlaneOrder(byIds(pickedRef.current.start));
      setPicked(null);
    }
  }, [sort, applySwimlaneOrder, byIds]);

  // ---- The "Lanes are sorted" prompt ----
  const [prompt, setPrompt] = useState<{ lane: Swimlane; anchor: HTMLElement; rect: { top: number; bottom: number; left: number } } | null>(null);
  const promptRef = useRef<HTMLDivElement | null>(null);
  const closePrompt = useCallback((refocus: boolean) => {
    setPrompt((p) => {
      if (p && refocus) focusLane.current = p.lane.id;
      return null;
    });
  }, []);
  const dismissPrompt = useCallback(() => closePrompt(false), [closePrompt]);
  // Placed from its measured height like the other anchored popovers (#1455): below the handle,
  // else above it (a lane near the bottom of the screen), else pinned and scrolling. It closes
  // when the handle moves under it (a resize or a scroll outside it).
  const promptTop = useAnchoredPlacement(promptRef, {
    anchor: prompt ? { top: prompt.rect.top, bottom: prompt.rect.bottom } : null,
    onResize: dismissPrompt,
    onOutsideScroll: dismissPrompt,
  });
  const promptPlaced = promptTop !== null;
  useEscapeStack(() => {
    if (!prompt) return false;
    closePrompt(true);
  }, LANE_SORTED_PROMPT_ESCAPE_PRIORITY);
  // Focus moves in once placed: a browser ignores focus() on the hidden measuring pass.
  useEffect(() => {
    if (prompt && promptPlaced) promptRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [prompt, promptPlaced]);
  useEffect(() => {
    if (!prompt) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!promptRef.current?.contains(t) && !prompt.anchor.contains(t)) closePrompt(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [prompt, closePrompt]);
  // The prompt is about a sort; once it is off there is nothing to ask.
  useEffect(() => { if (!sort) setPrompt(null); }, [sort]);

  const openPrompt = useCallback((lane: Swimlane, anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect();
    setPrompt({ lane, anchor, rect: { top: r.top, bottom: r.bottom, left: r.left } });
  }, []);

  const onHandleKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>, lane: Swimlane) => {
    const up = e.key === "ArrowUp";
    const down = e.key === "ArrowDown";
    if (e.ctrlKey || e.metaKey) return;
    if (mineByHand && (e.altKey || e.key === " ")) { e.preventDefault(); return; }
    const order = lanesRef.current.map((l) => l.id);
    const vis = visibleRef.current;
    if ((up || down) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      const p = pickedRef.current;
      if (p && p.laneId === lane.id && !sort) {
        const next = movedOrder(order, vis, lane.id, up ? "up" : "down");
        if (!next) { announce(`${lane.name} is already ${up ? "first" : "last"}.`); return; }
        focusLane.current = lane.id;
        applySwimlaneOrder(byIds(next));
        announce(`${lane.name} moved ${up ? "up" : "down"}. Now ${place(next, lane.id)} of ${next.length} lanes.`);
        return;
      }
      // Plain arrows go to the next lane's handle, in the order on screen.
      const at = vis.indexOf(lane.id);
      const target = vis[at + (up ? -1 : 1)];
      if (target != null) document.querySelector<HTMLElement>(`[data-lane-handle="${target}"]`)?.focus();
      return;
    }
    if ((up || down) && e.altKey) {
      e.preventDefault();
      if (pickedRef.current) return;
      if (sort) { openPrompt(lane, e.currentTarget); return; }
      const move: LaneMove = e.shiftKey ? (up ? "top" : "bottom") : (up ? "up" : "down");
      const next = movedOrder(order, vis, lane.id, move);
      if (!next) { announce(`${lane.name} is already ${up ? "first" : "last"}.`); return; }
      commit(lane.id, order, next, true);
      announce(`${lane.name} moved ${up ? "up" : "down"}. Now ${place(next, lane.id)} of ${next.length} lanes.`);
      return;
    }
    if (e.altKey || e.shiftKey) return;
    if (e.key === " ") {
      e.preventDefault();
      if (sort) { openPrompt(lane, e.currentTarget); return; }
      const p = pickedRef.current;
      if (!p) {
        setPicked({ laneId: lane.id, start: order });
        announce(`${lane.name} picked up. Use the arrow keys to move, Space to drop, Escape to cancel.`);
        return;
      }
      if (p.laneId !== lane.id) return;
      setPicked(null);
      if (p.start.join() !== order.join()) commit(lane.id, p.start, order, true);
      announce(`${lane.name} dropped. Now ${place(order, lane.id)} of ${order.length} lanes.`);
      return;
    }
    if ((e.key === "p" || e.key === "P") && sort) {
      e.preventDefault();
      laneSort.togglePin(lane);
    }
  }, [sort, announce, applySwimlaneOrder, byIds, commit, openPrompt, laneSort, mineByHand]);

  /** A drop from a pointer drag: the same save, toast and Undo as the keyboard. */
  const commitDrag = useCallback((laneId: number, after: number[]) => {
    commit(laneId, lanesRef.current.map((l) => l.id), after, false);
  }, [commit]);

  /**
   * A new order from a list control: the Lane order popover's Reorder mode and phone Move earlier /
   * later (#2701). The same save, Activity entry, expected order, 409 handling and Undo as a drag.
   */
  const commitOrder = useCallback((after: number[]) => {
    const before = lanesRef.current.map((l) => l.id);
    const laneId = movedLaneId(before, after);
    if (laneId == null) return;
    commit(laneId, before, after, false);
  }, [commit]);

  const field = sort ? laneSort.options.find((o) => o.key === sort.key)?.label ?? "a field" : "";
  let promptNode: ReactNode = null;
  if (prompt && sort) {
    const lane = prompt.lane;
    const pinned = sort.pins.includes(lane.id);
    const btn = "text-left text-sm text-fg px-3 py-1.5 min-h-8 max-sm:min-h-11 rounded hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
    promptNode = (
      <div
        ref={promptRef}
        role="dialog"
        aria-label={`Move ${lane.name}`}
        data-shortcut-scope
        data-testid="lane-sorted-prompt"
        className="fixed z-50 w-80 max-w-[calc(100vw-32px)] overflow-y-auto rounded-lg border border-line bg-surface p-3 shadow-lg text-sm text-fg"
        style={{
          top: promptTop ?? 0,
          left: clampLeftToVisible(prompt.rect.left, Math.min(320, window.innerWidth - 32), 16),
          maxHeight: visibleMaxHeight(),
          visibility: promptPlaced ? undefined : "hidden",
        }}
        // Focus leaving the prompt (Tab past its last button) closes it, as a click outside does.
        // Focus going back to the handle that opened it does not.
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (next && !e.currentTarget.contains(next) && !prompt.anchor.contains(next)) closePrompt(false);
        }}
      >
        <p>Lanes are sorted by {field}, so they can't be dragged. To move {lane.name}:</p>
        <div className="mt-2 flex flex-col gap-1">
          {!pinned && (
            <button type="button" className={btn} onClick={() => { laneSort.togglePin(lane); closePrompt(true); }}>
              Pin to the top
            </button>
          )}
          <button type="button" className={btn} onClick={() => { laneSort.setSort(null); announce("Showing the board order."); closePrompt(true); }}>
            Turn off the sort and reorder
          </button>
        </div>
        <p className="mt-2 text-xs text-fg-secondary">Turning off the sort shows the board order. Dragging there changes it for everyone.</p>
      </div>
    );
  }

  return {
    onHandleKeyDown,
    /** Focus leaving a handle: cancels that lane's keyboard pick-up. */
    onHandleBlur,
    /** A press (click, Enter) on a handle: the prompt while a sort is on; a drag handle otherwise. */
    onHandlePress: useCallback((lane: Swimlane, anchor: HTMLElement) => { if (sort) openPrompt(lane, anchor); }, [sort, openPrompt]),
    pickedLaneId: picked?.laneId ?? null,
    commitDrag,
    commitOrder,
    prompt: promptNode,
  };
}

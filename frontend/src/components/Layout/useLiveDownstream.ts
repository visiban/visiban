// Live downstream rows in the nav drawer (#2853): the poll, the "Added now"
// marks and where focus goes when a focused row leaves.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FocusEvent, RefObject } from "react";
import type { Board } from "../../types";

/** How often an open drawer rereads the pairs; the same 30s bound as reopening (#2643). */
export const FLOWS_POLL_MS = 30_000;
/** How long a row that arrived while the drawer was open says "Added now". */
export const ADDED_NOW_MS = 10_000;

export const pairKey = (upstream: number, downstream: number) => `${upstream}:${downstream}`;

/**
 * Rereads the pairs while the drawer is open and the tab is visible. A poll,
 * not a socket event: a pair spans two boards and changes through many writes
 * (link, archive, delete, move, membership), and the drawer holds no socket for
 * either; the existing read already filters to boards the viewer can open.
 */
export function useFlowsPoll(open: boolean, reloadFlows: ((mode: "poll") => void) | undefined) {
  useEffect(() => {
    if (!open || !reloadFlows) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") reloadFlows("poll");
    }, FLOWS_POLL_MS);
    return () => clearInterval(timer);
  }, [open, reloadFlows]);
}

/**
 * The pairs that arrived by a poll while the drawer was open, each kept for
 * {@link ADDED_NOW_MS}. Changes picked up by the read on open happened while the
 * drawer was closed, so they are not marked.
 */
export function useAddedNow(open: boolean, down: Map<number, Board[]>, fromPoll: boolean): ReadonlySet<string> {
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set<string>());
  const previous = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const clearAll = useCallback(() => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);

  // Layout effect: the mark must be there on the row's first paint.
  useLayoutEffect(() => {
    const current = new Set<string>();
    for (const [upstream, boards] of down) for (const b of boards) current.add(pairKey(upstream, b.id));
    const before = previous.current;
    previous.current = current;
    if (!open || !fromPoll) return;
    const fresh = [...current].filter((key) => !before.has(key));
    const gone = [...timers.current.keys()].filter((key) => !current.has(key));
    if (fresh.length === 0 && gone.length === 0) return;
    for (const key of gone) {
      clearTimeout(timers.current.get(key));
      timers.current.delete(key);
    }
    for (const key of fresh) {
      timers.current.set(key, setTimeout(() => {
        timers.current.delete(key);
        setAdded(new Set(timers.current.keys()));
      }, ADDED_NOW_MS));
    }
    setAdded(new Set(timers.current.keys()));
  }, [open, down, fromPoll]);

  useEffect(() => {
    if (open) return;
    clearAll();
    setAdded((prev) => (prev.size === 0 ? prev : new Set<string>()));
  }, [open, clearAll]);
  useEffect(() => clearAll, [clearAll]);

  return added;
}

/**
 * Keeps focus in the drawer when a live change removes the focused control. Rows
 * mark themselves with `data-flow-row` (the upstream board's id), its board link
 * with `data-flow-link`, its toggle with `data-flow-toggle`, and a group's
 * feeding-boards list with `data-flow-group`. A lost board link goes to the
 * board link's new node; anything else goes to the toggle, then the board link.
 * Under Groups the whole row leaves with its last downstream board, so the group
 * link is next, then Close. Nothing is announced: the focus move says it.
 * Only a control that still held focus is replaced: a blur to nowhere (a click
 * on blank space) ends tracking, a window or tab switch does not. React sends no
 * blur for a node its own commit removes, so a removal keeps the record.
 */
export function useFlowFocusRestore(open: boolean, panelRef: RefObject<HTMLElement | null>, fallbackRef: RefObject<HTMLElement | null>) {
  const last = useRef<{ el: HTMLElement; row: string; group?: string; wasLink: boolean } | null>(null);

  useLayoutEffect(() => {
    const lost = last.current;
    const panel = panelRef.current;
    if (!open || !panel) {
      last.current = null;
      return;
    }
    if (!lost || lost.el.isConnected) return;
    last.current = null;
    // Focus the user has since moved elsewhere stays where it is.
    const active = document.activeElement;
    if (active && active !== document.body && active !== panel) return;
    const find = (selector: string) => panel.querySelector<HTMLElement>(selector);
    const link = find(`[data-flow-link="${lost.row}"]`);
    const toggle = find(`[data-flow-toggle="${lost.row}"]`);
    const target =
      (lost.wasLink ? link ?? toggle : toggle ?? link) ??
      (lost.group ? find(`[data-nav-group="${lost.group}"]`) : null) ??
      fallbackRef.current;
    target?.focus();
  });

  const onBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    // On a window switch the element stays document.activeElement.
    if (!event.relatedTarget && document.activeElement !== event.target) last.current = null;
  }, []);
  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    const el = event.target;
    const row = el.closest<HTMLElement>("[data-flow-row]")?.dataset.flowRow;
    last.current = row
      ? { el, row, group: el.closest<HTMLElement>("[data-flow-group]")?.dataset.flowGroup, wasLink: el.dataset.flowLink !== undefined }
      : null;
  }, []);
  return { onFocus, onBlur };
}

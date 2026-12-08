import { useCallback, useEffect, useRef, useState } from "react";
import { getComputedValueResults, type ComputedValueFilterParams } from "../api/computedValues";
import type { ComputedValueResult } from "../types";

/** Re-reads triggered within this window are coalesced into one request. */
export const COMPUTED_VALUE_REFRESH_MS = 250;
/**
 * The longest a coalesced re-read waits: a steady stream of changes (a bulk move, a busy board)
 * still reads at least this often instead of pushing the read back forever.
 */
export const COMPUTED_VALUE_REFRESH_MAX_WAIT_MS = 1000;
/** How long a recalculated number keeps its underline. */
export const COMPUTED_VALUE_CHANGED_MS = 2000;

const NO_CHANGES: ReadonlySet<string> = new Set();

/** The key of one lane's value in `changed`. */
export const computedValueKey = (definitionId: number, laneId: number) => `${definitionId}:${laneId}`;

export interface ComputedValueResultsState {
  /** By definition id. Null while the first read for the current filter is in flight. */
  results: ReadonlyMap<number, ComputedValueResult> | null;
  failed: boolean;
  retry: () => void;
  /**
   * Re-read soon (coalesced), with no render of its own: a socket event calls this, so the
   * board's own handling of the frame is not split across an extra render.
   */
  refresh: () => void;
  /** `computedValueKey`s whose number changed on the last re-read with the same filter. */
  changed: ReadonlySet<string>;
}

/**
 * The band's computed values (#1851), always from the server's `results` read
 * (never the browser-side preview Board settings uses).
 *
 * `filter`: undefined when no board filter is on; the shown or hidden card ids
 * while one is; null when the filtered read is impossible (too many cards on both
 * sides). Null reads the unfiltered numbers, and the caller must not show a
 * follow-the-filter value from them.
 *
 * `filterCriteria` identifies the filter itself (panel filters, Show chips, search
 * text), not the cards it matches. It is the cache key: a card created, archived or
 * moved under the same filter changes the id list, which re-reads with the old
 * numbers kept (and the changed underline), never a fall back to placeholders.
 *
 * `trigger` is anything that changes when the numbers may have changed (card,
 * lane, column, label or field state, a definition change, a socket reconnect).
 * Changes inside `COMPUTED_VALUE_REFRESH_MS` are coalesced (but a read waits at most
 * `COMPUTED_VALUE_REFRESH_MAX_WAIT_MS`), and a response is applied only when it
 * answers the most recent request for the current filter, so an older response
 * never overwrites a newer one and a superseded request's error is not a failure. A filter change shows placeholders until its read lands;
 * a re-read with the same filter keeps the old numbers until the new ones arrive.
 */
export function useComputedValueResults(
  boardId: number,
  enabled: boolean,
  filter: ComputedValueFilterParams | null | undefined,
  filterCriteria: string,
  trigger: unknown,
): ComputedValueResultsState {
  const filterKey = `${boardId}|${filter === undefined ? "none" : filter === null ? "unavailable" : `filter:${filterCriteria}`}`;
  // The ids are not part of the key, but a new list under the same filter must still re-read.
  const filterIds = filter ? ("cards" in filter ? `c${filter.cards.join(",")}` : `h${filter.hidden.join(",")}`) : "";
  const [state, setState] = useState<{ key: string; byId: Map<number, ComputedValueResult> } | null>(null);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState<ReadonlySet<string>>(NO_CHANGES);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const last = useRef<{ key: string; byId: Map<number, ComputedValueResult> } | null>(null);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  // The key the hook is showing now: a request made under another key is superseded.
  const keyRef = useRef(filterKey);
  keyRef.current = enabled ? filterKey : "";
  const pendingSince = useRef<number | null>(null);
  const changedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedule = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled) {
      schedule.current = () => {};
      pendingSince.current = null;
      return;
    }
    const run = () => {
      timer.current = null;
      pendingSince.current = null;
      const seq = ++latest.current;
      const key = filterKey;
      const current = () => seq === latest.current && key === keyRef.current;
      getComputedValueResults(boardId, filterRef.current ?? undefined)
        .then((list) => {
          if (!current()) return;
          const byId = new Map(list.map((r) => [r.id, r]));
          const prev = last.current;
          if (prev && prev.key === key) {
            const diff = new Set<string>();
            for (const r of list) {
              const old = prev.byId.get(r.id);
              if (!old) continue;
              for (const lane of r.lanes) {
                const before = old.lanes.find((l) => l.swimlane_id === lane.swimlane_id);
                if (before && before.value !== lane.value) diff.add(computedValueKey(r.id, lane.swimlane_id));
              }
            }
            if (diff.size > 0) {
              setChanged(diff);
              if (changedTimer.current) clearTimeout(changedTimer.current);
              changedTimer.current = setTimeout(() => setChanged(NO_CHANGES), COMPUTED_VALUE_CHANGED_MS);
            }
          }
          last.current = { key, byId };
          setState({ key, byId });
          setFailed(false);
        })
        .catch(() => {
          // A request made under another filter (or before a newer one) failing says nothing
          // about the numbers on screen now.
          if (current()) setFailed(true);
        });
    };
    // Trailing debounce with a maximum wait. `pendingSince` survives the effect re-running on a
    // new `trigger`, so a stream of changes cannot keep pushing the read back.
    schedule.current = () => {
      const now = Date.now();
      if (pendingSince.current === null) pendingSince.current = now;
      if (timer.current) clearTimeout(timer.current);
      const wait = Math.max(0, Math.min(COMPUTED_VALUE_REFRESH_MS, pendingSince.current + COMPUTED_VALUE_REFRESH_MAX_WAIT_MS - now));
      timer.current = setTimeout(run, wait);
    };
    schedule.current();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [boardId, enabled, filterKey, filterIds, trigger, attempt]);

  useEffect(() => () => { if (changedTimer.current) clearTimeout(changedTimer.current); }, []);

  const refresh = useCallback(() => schedule.current(), []);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  return {
    // A result read under another filter (or board) is never shown under this one.
    results: state && state.key === filterKey ? state.byId : null,
    failed,
    retry,
    refresh,
    changed,
  };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { getComputedValueResults, type ComputedValueFilterParams } from "../api/computedValues";
import type { ComputedValueResult } from "../types";

/** Re-reads triggered within this window are coalesced into one request. */
export const COMPUTED_VALUE_REFRESH_MS = 250;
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
 * `trigger` is anything that changes when the numbers may have changed (card,
 * lane, column, label or field state, a definition change, a socket reconnect).
 * Changes inside `COMPUTED_VALUE_REFRESH_MS` are coalesced, and a response is
 * applied only when it answers the most recent request, so an older response never
 * overwrites a newer one. A filter change shows placeholders until its read lands;
 * a re-read with the same filter keeps the old numbers until the new ones arrive.
 */
export function useComputedValueResults(
  boardId: number,
  enabled: boolean,
  filter: ComputedValueFilterParams | null | undefined,
  trigger: unknown,
): ComputedValueResultsState {
  const filterKey = `${boardId}|${filter === undefined ? "none" : filter === null ? "unavailable" : JSON.stringify(filter)}`;
  const [state, setState] = useState<{ key: string; byId: Map<number, ComputedValueResult> } | null>(null);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState<ReadonlySet<string>>(NO_CHANGES);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const last = useRef<{ key: string; byId: Map<number, ComputedValueResult> } | null>(null);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const changedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedule = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled) {
      schedule.current = () => {};
      return;
    }
    const run = () => {
      timer.current = null;
      const seq = ++latest.current;
      const key = filterKey;
      getComputedValueResults(boardId, filterRef.current ?? undefined)
        .then((list) => {
          if (seq !== latest.current) return;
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
          if (seq === latest.current) setFailed(true);
        });
    };
    schedule.current = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(run, COMPUTED_VALUE_REFRESH_MS);
    };
    schedule.current();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [boardId, enabled, filterKey, trigger, attempt]);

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

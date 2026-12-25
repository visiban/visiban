import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getComputedValueResults, type ComputedValueFilterParams } from "../api/computedValues";
import type { ComputedValueDefinition, ComputedValuePlacement, ComputedValueResult } from "../types";
import { computedValueGroupKey } from "../utils/computedValues";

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

export { computedValueGroupKey };

/**
 * The `version` of every definition, by id, as one string, so a memo compares by value.
 * The server hashes what a definition's number depends on (calculation, field, scope, filter
 * mode, grouping; not the label, position or placement) and puts the same hash on each result
 * (#3228). The hook shows a number only under the definition version it was computed for: a
 * rename keeps the number on screen, and a result that answers a newer edit than the definitions
 * this tab holds (another admin's edit, its `computed_value.updated` still on the way) waits for
 * them instead of showing a new number under the old label.
 *
 * A missing `version` reads as null on both sides (a server from before #3228, mid-upgrade, or a
 * test double that omits it), so such reads match each other and nothing else.
 */
const versionSignature = (definitions: readonly ComputedValueDefinition[] | null) =>
  JSON.stringify((definitions ?? []).map((d) => [d.id, d.version ?? null]));

type Stamped = { key: string; byId: Map<number, ComputedValueResult>; readAt: number };

export interface ComputedValueResultsState {
  /**
   * By definition id. Null while the first read for the current filter is in flight. A result
   * whose `version` is not its definition's current one is left out (its lanes show placeholders)
   * and is shown once the definitions catch up to it.
   */
  results: ReadonlyMap<number, ComputedValueResult> | null;
  failed: boolean;
  retry: () => void;
  /**
   * Re-read soon (coalesced), with no render of its own: a socket event calls this, so the
   * board's own handling of the frame is not split across an extra render.
   */
  refresh: () => void;
  /**
   * `computedValueKey`s whose number changed on the last re-read with the same filter and the
   * same definition version: a filter change or a definition edit is not a card change.
   */
  changed: ReadonlySet<string>;
  /**
   * When the request behind `results` was made (null with no results for this filter). The live lane
   * order compares it with the viewer's last own change, to tell whose change a re-read carries (#3486).
   */
  readAt: number | null;
}

/**
 * The band's computed values (#1851), always from the server's `results` read
 * (never the browser-side preview Board settings uses).
 *
 * `definitions`: the board's values; null while they load (or while the caller holds the read,
 * e.g. a search still in flight), which reads nothing and shows nothing. An empty list reads nothing.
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
  definitions: readonly ComputedValueDefinition[] | null,
  filter: ComputedValueFilterParams | null | undefined,
  filterCriteria: string,
  trigger: unknown,
  /** Which placement's definitions to read: the band's (default) or Summary's widgets (#2664). */
  placement: ComputedValuePlacement = "swimlane",
): ComputedValueResultsState {
  const enabled = definitions !== null && definitions.length > 0;
  // One string, so the memo below compares by value, not by array identity.
  const versionSig = useMemo(() => versionSignature(definitions), [definitions]);
  const filterKey = `${boardId}|${filter === undefined ? "none" : filter === null ? "unavailable" : `filter:${filterCriteria}`}`;
  // The ids are not part of the key, but a new list under the same filter must still re-read.
  const filterIds = filter ? ("cards" in filter ? `c${filter.cards.join(",")}` : `h${filter.hidden.join(",")}`) : "";
  const [state, setState] = useState<Stamped | null>(null);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState<ReadonlySet<string>>(NO_CHANGES);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const last = useRef<Stamped | null>(null);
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
      // A read still in flight from before this must not land after a quick re-enable (#2664).
      latest.current++;
      // Turned off (the other tab is open, or nothing to show): drop the cached numbers, so returning
      // shows placeholders until the one re-read lands and nothing is underlined as if it just changed.
      last.current = null;
      if (changedTimer.current) clearTimeout(changedTimer.current);
      setState(null);
      setFailed(false);
      setChanged(NO_CHANGES);
      return;
    }
    const run = () => {
      timer.current = null;
      pendingSince.current = null;
      const seq = ++latest.current;
      const readAt = Date.now();
      const key = filterKey;
      const current = () => seq === latest.current && key === keyRef.current;
      // Each instance reads one placement: a Summary widget never lands on a band, nor a band value on Summary (#2664).
      getComputedValueResults(boardId, filterRef.current ?? undefined, placement)
        .then((list) => {
          if (!current()) return;
          const byId = new Map(list.map((r) => [r.id, r]));
          const prev = last.current;
          if (prev && prev.key === key) {
            const diff = new Set<string>();
            const edited = new Set<number>();
            for (const r of list) {
              const old = prev.byId.get(r.id);
              if (!old) continue;
              // An edited definition (Sum to Maximum, follow to whole lane) is a new number, not a change.
              if (old.version !== r.version) { edited.add(r.id); continue; }
              if (placement === "summary") {
                // A widget's cells are its groups, keyed by kind and id or choice.
                const oldByKey = new Map((old.groups ?? []).map((g) => [computedValueGroupKey(r.id, g), g]));
                for (const g of r.groups ?? []) {
                  const k = computedValueGroupKey(r.id, g);
                  const before = oldByKey.get(k);
                  if (before && before.value !== g.value) diff.add(k);
                }
                continue;
              }
              for (const lane of r.lanes) {
                const before = old.lanes.find((l) => l.swimlane_id === lane.swimlane_id);
                if (before && before.value !== lane.value) diff.add(computedValueKey(r.id, lane.swimlane_id));
              }
            }
            if (diff.size > 0) {
              setChanged(diff);
              if (changedTimer.current) clearTimeout(changedTimer.current);
              changedTimer.current = setTimeout(() => setChanged(NO_CHANGES), COMPUTED_VALUE_CHANGED_MS);
            } else if (edited.size > 0) {
              // An underline still running from an earlier read must not land on the edited value's new number.
              setChanged((was) => {
                const kept = new Set([...was].filter((k) => !edited.has(Number(k.split(":")[0]))));
                return kept.size === was.size ? was : kept;
              });
            }
          } else {
            // A filter (or board) change: an underline from the previous filter's numbers is not about these.
            setChanged(NO_CHANGES);
          }
          last.current = { key, byId, readAt };
          setState({ key, byId, readAt });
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
  }, [boardId, enabled, filterKey, filterIds, trigger, attempt, placement]);

  useEffect(() => () => { if (changedTimer.current) clearTimeout(changedTimer.current); }, []);

  const refresh = useCallback(() => schedule.current(), []);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  // A result read under another filter (or board) is never shown under this one, and a definition's
  // number is shown only under the definition version it was computed for (older or newer).
  const results = useMemo(() => {
    if (!state || state.key !== filterKey) return null;
    const now = new Map(JSON.parse(versionSig) as [number, string | null][]);
    const entries = [...state.byId];
    if (entries.every(([id, r]) => (r.version ?? null) === now.get(id))) return state.byId;
    return new Map(entries.filter(([id, r]) => (r.version ?? null) === now.get(id)));
  }, [state, filterKey, versionSig]);

  return {
    results,
    failed,
    retry,
    refresh,
    changed,
    readAt: results === null ? null : state!.readAt,
  };
}

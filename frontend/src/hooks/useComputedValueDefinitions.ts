import { useCallback, useEffect, useRef, useState } from "react";
import { listComputedValues } from "../api/computedValues";
import type { ComputedValueDefinition } from "../types";

type Updater = (prev: ComputedValueDefinition[]) => ComputedValueDefinition[];

const byBandOrder = (list: ComputedValueDefinition[]) =>
  [...list].sort((a, b) => a.position - b.position || a.id - b.id);

export const upsertComputedValue = (def: ComputedValueDefinition): Updater => (prev) =>
  prev.some((d) => d.id === def.id) ? prev.map((d) => (d.id === def.id ? def : d)) : [...prev, def];

export const removeComputedValue = (id: number): Updater => (prev) => prev.filter((d) => d.id !== id);

/** The updater for a `computed_value.*` board event, or null for any other event. */
export function computedValueEventUpdater(event: string, data: unknown): Updater | null {
  if (event === "computed_value.created" || event === "computed_value.updated") {
    return upsertComputedValue(data as ComputedValueDefinition);
  }
  if (event === "computed_value.deleted") return removeComputedValue((data as { id: number }).id);
  if (event === "computed_value.reordered") {
    const next = (data as { computed_values: ComputedValueDefinition[] }).computed_values;
    return () => next;
  }
  return null;
}

export interface ComputedValueDefinitionsState {
  /** In band order. Null until the first successful read. */
  definitions: ComputedValueDefinition[] | null;
  failed: boolean;
  reload: () => void;
  /** Apply a local write or a socket event. */
  apply: (updater: Updater) => void;
}

/**
 * The board's computed value definitions (#1851), which `/full/` does not carry.
 * `reloadSignal` re-reads them (socket reconnect: missed events are not replayed).
 * Events that arrive while a read is in flight are replayed over its response,
 * so an older snapshot cannot undo them.
 */
export function useComputedValueDefinitions(
  boardId: number,
  enabled: boolean,
  reloadSignal = 0,
  /** Runs the state update of a re-read (never the first read), so the caller can say whose change it is (#3508). */
  applyReread: (update: () => void) => void = (update) => update(),
): ComputedValueDefinitionsState {
  const [state, setState] = useState<{ boardId: number; definitions: ComputedValueDefinition[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<Updater[] | null>(null);
  const applyRereadRef = useRef(applyReread);
  applyRereadRef.current = applyReread;
  const readBoardId = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    const queue: Updater[] = [];
    pending.current = queue;
    setFailed(false);
    listComputedValues(boardId)
      .then((list) => {
        if (stale) return;
        pending.current = null;
        const update = () => setState({ boardId, definitions: byBandOrder(queue.reduce((acc, u) => u(acc), list)) });
        const reread = readBoardId.current === boardId;
        readBoardId.current = boardId;
        if (reread) applyRereadRef.current(update); else update();
      })
      .catch(() => {
        if (stale) return;
        pending.current = null;
        setFailed(true);
      });
    return () => { stale = true; };
  }, [boardId, enabled, reloadSignal, attempt]);

  const apply = useCallback((updater: Updater) => {
    pending.current?.push(updater);
    setState((prev) => prev && { ...prev, definitions: byBandOrder(updater(prev.definitions)) });
  }, []);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  return {
    // Never another board's list while this board's read is in flight.
    definitions: state && state.boardId === boardId ? state.definitions : null,
    failed,
    reload,
    apply,
  };
}

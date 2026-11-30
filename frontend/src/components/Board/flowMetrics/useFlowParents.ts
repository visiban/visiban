import { useEffect, useState } from "react";
import { getFlowParents } from "../../../api/flowMetrics";
import type { FlowParents } from "../../../types";

/** The parent list's state: `failed` keeps the page working without the Parent entries. */
export type FlowParentsState =
  | { status: "loading" }
  | { status: "ready"; data: FlowParents }
  | { status: "failed" };

/**
 * The parents of this board's cards that the viewer can open (#2754), read once per board: the
 * Parent filter's choices, the "Break down by" entry, and whether a shared `a_parent` link names
 * a parent on this board. The server validates `parent_id` against the same set.
 */
export function useFlowParents(boardId: number): FlowParentsState {
  const [state, setState] = useState<{ boardId: number; value: FlowParentsState } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getFlowParents(boardId, { signal: controller.signal })
      .then((data) => setState({ boardId, value: { status: "ready", data } }))
      .catch(() => { if (!controller.signal.aborted) setState({ boardId, value: { status: "failed" } }); });
    return () => controller.abort();
  }, [boardId]);
  return state?.boardId === boardId ? state.value : { status: "loading" };
}

/** The entry's name: the parent boards' shared term, else "Parent"; undefined when no parent is visible. */
export function parentTermOf(state: FlowParentsState): string | undefined {
  return state.status === "ready" && state.data.parents.length > 0 ? state.data.term ?? "Parent" : undefined;
}

/** The lowercase plural for copy ("initiatives", else "parents"). */
export function parentPluralOf(state: FlowParentsState): string {
  return (state.status === "ready" ? state.data.term_plural ?? "Parents" : "Parents").toLowerCase();
}

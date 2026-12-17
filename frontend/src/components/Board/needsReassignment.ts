import { createContext, useContext } from "react";
import type { NeedsReassignmentReason } from "../../types";

/**
 * The Assignee filter's "Needs reassignment" value (#3203), next to `-1` = Unassigned. It rides
 * the same `assigneeIds` list, so URL params (`f_assignees`) and saved filters carry it unchanged.
 * Only a board admin is offered it; for anyone else (no cue map) it is ignored, never "match nothing".
 */
export const NEEDS_REASSIGNMENT_ASSIGNEE = -2;

export const NEEDS_REASSIGNMENT_LABEL = "Needs reassignment";

/** Card id -> reason for the board on screen; `null` unless the reader is a board admin. */
export const NeedsReassignmentContext = createContext<ReadonlyMap<number, NeedsReassignmentReason> | null>(null);

export function useNeedsReassignment(): ReadonlyMap<number, NeedsReassignmentReason> | null {
  return useContext(NeedsReassignmentContext);
}

/** The reason in words, for the card's accessible name and its tooltip. */
export function needsReassignmentReasonText(reason: NeedsReassignmentReason): string {
  return reason === "view_only" ? "assignee can only view this board" : "assignee no longer has access to this board";
}

/** Drop the Needs reassignment value from a filter sent to the server (the matrix endpoint does not know it). */
export function withoutNeedsReassignment(ids: number[]): number[] {
  return ids.includes(NEEDS_REASSIGNMENT_ASSIGNEE) ? ids.filter((id) => id !== NEEDS_REASSIGNMENT_ASSIGNEE) : ids;
}

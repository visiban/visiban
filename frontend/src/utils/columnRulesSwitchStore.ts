import { useSyncExternalStore } from "react";

/**
 * The open board's Show column rules switch (#3174), published by `BoardView` for the shell-level ⌘K
 * palette (`GlobalCommandPalette`), which sits outside the board view. `null` while no board is open and
 * for a board admin, who always sees the rules and gets no switch, so the palette omits the command. It is also
 * `null` off the Board tab's Cards view, where no column rules are drawn (#3534).
 * In memory only; the switch itself is saved on the account by `useColumnRulesSwitch`.
 */
export interface ColumnRulesSwitchSnapshot {
  boardId: number;
  checked: boolean;
  /** The board's "Always show column rules" lock decides; the switch has no effect. */
  locked: boolean;
}

let snapshot: ColumnRulesSwitchSnapshot | null = null;
const listeners = new Set<() => void>();

export function publishColumnRulesSwitch(next: ColumnRulesSwitchSnapshot | null): void {
  if (snapshot === next || (snapshot && next && snapshot.boardId === next.boardId && snapshot.checked === next.checked && snapshot.locked === next.locked)) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

// #3537: the board whose Filters panel is on screen (Board tab; Cards, Matrix or Relations), else null.
let filtersBoardId: number | null = null;

export function publishAdvancedFiltersBoard(boardId: number | null): void {
  if (filtersBoardId === boardId) return;
  filtersBoardId = boardId;
  for (const listener of listeners) listener();
}

function getFiltersBoardId(): number | null {
  return filtersBoardId;
}

/** The board ⌘K may offer its filter commands on; `null` where no Filters panel is drawn. */
export function useAdvancedFiltersBoardId(): number | null {
  return useSyncExternalStore(subscribe, getFiltersBoardId, getFiltersBoardId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ColumnRulesSwitchSnapshot | null {
  return snapshot;
}

export function useColumnRulesSwitchSnapshot(): ColumnRulesSwitchSnapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** ⌘K → BoardView: flip the viewer's own Show column rules switch. */
export const TOGGLE_COLUMN_RULES_EVENT = "visiban:toggle-column-rules";
/** ⌘K → BoardView: open Filters with Advanced expanded, as the "Matching any" chip does. */
export const OPEN_ADVANCED_FILTERS_EVENT = "visiban:open-advanced-filters";
/** The palette's reason when the board's lock decides. */
export const COLUMN_RULES_LOCKED_REASON = "This board always shows column rules";

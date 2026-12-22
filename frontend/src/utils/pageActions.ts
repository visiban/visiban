import { useSyncExternalStore } from "react";

/**
 * The current page's own commands, published by the page (Home) for the shell-level
 * ⌘K palette (`GlobalCommandPalette`), which sits outside it (#3024). In memory only,
 * following `boardPresets/activePresetStore`: the palette never checks the pathname.
 */
export interface PageAction {
  id: string;
  label: string;
  /** Set: the row is listed disabled with this reason, and `run` is not called. */
  disabledReason?: string;
  /** Set: the page is the board view (#3336). The palette lists these on a board and the others off it. */
  onBoard?: boolean;
  run: () => void;
}

const NONE: readonly PageAction[] = [];
let snapshot: readonly PageAction[] = NONE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Publishes the page's actions and returns the cleanup that withdraws them. */
export function publishPageActions(actions: readonly PageAction[]): () => void {
  snapshot = actions;
  emit();
  return () => {
    // A later publisher owns the store; its list must survive this page's unmount.
    if (snapshot !== actions) return;
    snapshot = NONE;
    emit();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPageActions(): readonly PageAction[] {
  return snapshot;
}

export function usePageActions(): readonly PageAction[] {
  return useSyncExternalStore(subscribe, getPageActions, getPageActions);
}

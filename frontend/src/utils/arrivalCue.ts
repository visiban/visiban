import { useSyncExternalStore } from "react";

/**
 * The arrival cue (#2892): when someone else moves a card, its face shows a ring and the word "Moved" for
 * `ARRIVAL_CUE_MS`. A module store, not a prop, so one card's cue re-renders only that card; the cue
 * never starts for the viewer's own moves (the caller decides).
 */
export const ARRIVAL_CUE_MS = 4000;
/** Remote moves inside this window are announced once ("3 cards were moved by others"), not one by one. */
export const ANNOUNCE_COALESCE_MS = 2000;

const active = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function markArrival(cardId: number, ms: number = ARRIVAL_CUE_MS): void {
  const prev = active.get(cardId);
  if (prev) clearTimeout(prev);
  active.set(cardId, setTimeout(() => { active.delete(cardId); emit(); }, ms));
  emit();
}

export function clearArrivals(): void {
  active.forEach((t) => clearTimeout(t));
  active.clear();
  emit();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** True while the card's arrival cue is live. */
export function useArrivalCue(cardId: number): boolean {
  return useSyncExternalStore(subscribe, () => active.has(cardId), () => false);
}

export interface RemoteMove { cardId: number; columnName: string; actorName: string }

/** The live-region text for a batch of remote moves. */
export function arrivalAnnouncement(batch: RemoteMove[]): string {
  if (batch.length === 1) return `Moved to ${batch[0].columnName} by ${batch[0].actorName}`;
  const actors = new Set(batch.map((m) => m.actorName));
  return `${batch.length} cards were moved${actors.size === 1 ? ` by ${batch[0].actorName}` : " by others"}`;
}

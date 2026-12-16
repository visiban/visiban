import { useSyncExternalStore } from "react";

/**
 * Whether the board onboarding tour is on screen (#3183). The one signal every first-meet tip reads, so a tip and
 * the tour never show at the same time: a tip renders nothing while this is true and shows once it turns false.
 *
 * Contract for tips (#3127's "Moved here" notes and any later one):
 * - Read `useOnboardingTourRunning()` and render nothing while it is true.
 * - Never mark a tip as seen while it is held back: it would be spent without ever being shown.
 *
 * A counter, not a boolean: React StrictMode mounts the tour twice in development, and a boolean would be cleared
 * by the first unmount while the second mount is still showing.
 */
let running = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Marks the tour as running; call the returned function when it leaves the screen. Safe to call the cleanup twice. */
export function markOnboardingTourRunning(): () => void {
  running += 1;
  emit();
  let cleared = false;
  return () => {
    if (cleared) return;
    cleared = true;
    running -= 1;
    emit();
  };
}

/** The current value, for code outside React. */
export function isOnboardingTourRunning(): boolean {
  return running > 0;
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** True while the onboarding tour is on screen. */
export function useOnboardingTourRunning(): boolean {
  return useSyncExternalStore(subscribe, isOnboardingTourRunning, () => false);
}

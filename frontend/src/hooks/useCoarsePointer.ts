import { useSyncExternalStore } from "react";

// A coarse primary pointer (touch). Structure that must differ on touch (#2843) follows this hook;
// pure sizing uses the `[@media(pointer:coarse)]:` Tailwind variant like the rest of the board.
const COARSE_POINTER_QUERY = "(pointer: coarse)";

// #3317: one module-level matchMedia listener shared by every subscriber (a Compact board mounts one per card),
// instead of one listener per component.
let mq: MediaQueryList | null = null;
const listeners = new Set<() => void>();

function query(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  // Cached only while someone subscribes; a bare read always asks the window (a test may swap matchMedia).
  return mq ?? window.matchMedia(COARSE_POINTER_QUERY);
}

const notify = () => { for (const l of listeners) l(); };

function subscribe(listener: () => void): () => void {
  const q = query();
  if (q && listeners.size === 0) mq = q;
  listeners.add(listener);
  if (q && listeners.size === 1) q.addEventListener("change", notify);
  return () => {
    listeners.delete(listener);
    if (q && listeners.size === 0) {
      q.removeEventListener("change", notify);
      // Drop the cached list once nobody listens, so a test (or a window) that swaps matchMedia is read afresh.
      mq = null;
    }
  };
}

const getSnapshot = (): boolean => query()?.matches ?? false;
const getServerSnapshot = (): boolean => false;

/** True while the primary pointer is coarse (touch). False where matchMedia is absent (jsdom). */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

import { useRef } from "react";

/**
 * The previous value for as long as the new one holds the same contents (#3373). A Set or Map derived
 * from the board's cards is rebuilt on every card event, and a new object with the same ids in it
 * still defeats every memoized cell and card that takes it as a prop.
 */
function useStable<T>(next: T, same: (a: T, b: T) => boolean): T {
  const ref = useRef(next);
  if (ref.current !== next && !same(ref.current, next)) ref.current = next;
  return ref.current;
}

function sameSet(a: ReadonlySet<unknown> | null, b: ReadonlySet<unknown> | null): boolean {
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

function sameMap(a: ReadonlyMap<unknown, unknown>, b: ReadonlyMap<unknown, unknown>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (!b.has(k) || !Object.is(v, b.get(k))) return false;
  return true;
}

export function useStableSet<T extends ReadonlySet<unknown> | null>(next: T): T {
  return useStable(next, sameSet);
}

/** Values are compared with `Object.is`, so this suits a map of scalars. */
export function useStableMap<T extends ReadonlyMap<unknown, unknown>>(next: T): T {
  return useStable(next, sameMap);
}

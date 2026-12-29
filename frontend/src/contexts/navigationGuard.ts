import { createContext, useContext, useEffect, useRef } from "react";

/** Where an in-app navigation is going; null when it is a history step whose target is not known yet. */
export type NavigationTarget = { pathname: string; search: string } | null;

/**
 * Asked before every in-app navigation. Return true to hold it: nothing happens until the guard
 * calls `proceed`, which runs the same navigation again (so clear the reason to hold it first).
 */
export type NavigationGuard = (to: NavigationTarget, proceed: () => void) => boolean;

/** Registers the page's guard; returns its cleanup. Null outside `NavigationGuardProvider`. */
export const NavigationGuardContext = createContext<((guard: NavigationGuard) => () => void) | null>(null);

/** Guards in-app navigation while the caller is mounted (#3614). Tab close and reload still need `beforeunload`. */
export function useNavigationGuard(guard: NavigationGuard): void {
  const register = useContext(NavigationGuardContext);
  const latest = useRef(guard);
  useEffect(() => { latest.current = guard; });
  useEffect(() => register?.((to, proceed) => latest.current(to, proceed)), [register]);
}

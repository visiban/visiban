import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { parsePath, useLocation, UNSAFE_NavigationContext as NavigationContext, type Navigator, type To } from "react-router-dom";
import { NavigationGuardContext, type NavigationGuard, type NavigationTarget } from "./navigationGuard";

const targetOf = (to: To): NavigationTarget => {
  const { pathname = window.location.pathname, search = "" } = typeof to === "string" ? parsePath(to) : to;
  return { pathname, search };
};

const historyIndex = (state: unknown): number | null => {
  const idx = (state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : null;
};

// Listens from module load, not from an effect: browsers run window listeners for `popstate` in the order they
// were added (capture doesn't jump the queue), and this one must run before the router's, added on first render.
let onPopState: ((e: PopStateEvent) => void) | null = null;
window.addEventListener("popstate", (e) => onPopState?.(e));

/**
 * Lets the current page hold an in-app navigation (#3614). WHY here and not in each link: react-router's
 * `useBlocker` needs a data router, which this app doesn't use, but every `<Link>`, `navigate()` and
 * `setSearchParams()` goes through the one navigator in the router's context. Wrapping it covers every
 * entry point, including ones added later. Browser Back and Forward skip the navigator, so they are
 * caught at `popstate`: by then the URL has moved, so a held step is undone with `history.go` and
 * the router never hears about it.
 *
 * `App` renders this, so `App`'s own navigations (sign-in and OAuth returns) are not guarded. A sign-out or an
 * expired session isn't a navigation: it unmounts the page, and its guard with it.
 */
export function NavigationGuardProvider({ children }: { children: ReactNode }) {
  const outer = useContext(NavigationContext);
  const { navigator } = outer;
  const location = useLocation();
  const guardRef = useRef<NavigationGuard | null>(null);

  const register = useCallback((guard: NavigationGuard) => {
    guardRef.current = guard;
    return () => { if (guardRef.current === guard) guardRef.current = null; };
  }, []);

  const value = useMemo(() => {
    const run = (to: NavigationTarget, go: () => void) => {
      if (!guardRef.current?.(to, () => run(to, go))) go();
    };
    // Object.create, not a spread: the history object's `location` and `action` are getters.
    const guarded = Object.assign(Object.create(navigator) as Navigator, {
      push: (...args: Parameters<Navigator["push"]>) => run(targetOf(args[0]), () => navigator.push(...args)),
      replace: (...args: Parameters<Navigator["replace"]>) => run(targetOf(args[0]), () => navigator.replace(...args)),
      go: (delta: number) => run(null, () => navigator.go(delta)),
    });
    return { ...outer, navigator: guarded };
  }, [outer, navigator]);

  // The history entry on screen, to tell how far a popstate moved.
  const indexRef = useRef<number | null>(null);
  useEffect(() => { indexRef.current = historyIndex(window.history.state); }, [location]);

  useLayoutEffect(() => {
    let undoing = false;
    const handler = (e: PopStateEvent) => {
      if (undoing) {
        undoing = false;
        e.stopImmediatePropagation();
        return;
      }
      const next = historyIndex(e.state);
      // An entry the router didn't write (a `#fragment` link) has no index, so the step can't be undone.
      if (next === null || indexRef.current === null || next === indexRef.current) return;
      const delta = next - indexRef.current;
      const held = guardRef.current?.(
        { pathname: window.location.pathname, search: window.location.search },
        () => window.history.go(delta),
      );
      if (!held) return;
      e.stopImmediatePropagation();
      undoing = true;
      window.history.go(-delta);
    };
    onPopState = handler;
    return () => { if (onPopState === handler) onPopState = null; };
  }, []);

  return (
    <NavigationGuardContext.Provider value={register}>
      <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
    </NavigationGuardContext.Provider>
  );
}

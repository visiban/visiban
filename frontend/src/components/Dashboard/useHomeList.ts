import { useCallback, useEffect, useRef, useState } from "react";

/** A capped Home list as the server sends it: the rows and the full total. */
export interface HomeListPage<T> {
  count: number;
  results: T[];
}

/**
 * The load, failure and Retry state of one Home list (#3138; shared by My cards and My checks,
 * #3497). It loads on mount and on Retry, with no live updates.
 *
 * Focus: Retry stays mounted while retrying, then goes away with the error. If it had focus, a
 * successful retry moves focus to the section (`sectionRef`, which needs `tabIndex={-1}`), so
 * focus never drops to the page.
 *
 * `fetcher` must be a stable reference (a module-level function): a new one loads the list again.
 */
export function useHomeList<T>(fetcher: () => Promise<HomeListPage<T>>) {
  const [page, setPage] = useState<HomeListPage<T> | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // True once a Retry has succeeded: a section that hides when empty stays to hold the focus.
  const [recovered, setRecovered] = useState(false);
  const retryRef = useRef<HTMLButtonElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const focusAfterRecovery = useRef(false);

  const load = useCallback((isRetry: boolean) => {
    let live = true;
    fetcher()
      .then((data) => {
        if (!live) return;
        setPage(data);
        setFailed(false);
        if (isRetry) setRecovered(true);
      })
      .catch(() => {
        if (live) setFailed(true);
      })
      .finally(() => {
        if (live) setRetrying(false);
      });
    return () => { live = false; };
  }, [fetcher]);

  useEffect(() => load(false), [load]);

  // Retry stays mounted while retrying; once the list is back, focus moves from it to the section.
  useEffect(() => {
    if (page && !failed && focusAfterRecovery.current) {
      focusAfterRecovery.current = false;
      sectionRef.current?.focus();
    }
  }, [page, failed]);

  const retry = () => {
    if (retrying) return;
    if (document.activeElement === retryRef.current) focusAfterRecovery.current = true;
    setRetrying(true);
    load(true);
  };

  return { page, failed, retrying, recovered, retry, retryRef, sectionRef };
}

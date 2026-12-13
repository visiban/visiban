import { useCallback, useEffect, useRef, useState } from "react";
import { getGroupMembersPaged } from "../../../api/groups";
import type { GroupMembership } from "../../../types";

const PAGE = 50;

/**
 * The Access tab's people, read from `members/paged` (#3034): the first page on
 * open, "Load more" appends, and `reload()` re-reads every row already loaded
 * (a role change, a socket frame) without dropping the user back to page one.
 * `total` is the server's count, which "Showing N of M" must use. `loading` is
 * true only until the first answer, so the table shows skeleton rows, never an
 * empty list.
 */
export function useAccessMembers(groupId: number, enabled: boolean) {
  const [rows, setRows] = useState<GroupMembership[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loaded = useRef(0);
  const seq = useRef(0);

  const read = useCallback((offset: number, size: number, append: boolean) => {
    const mine = ++seq.current;
    return getGroupMembersPaged(groupId, offset, size)
      .then((page) => {
        if (mine !== seq.current) return;
        setRows((prev) => (append ? [...prev, ...page.results] : page.results));
        loaded.current = (append ? loaded.current : 0) + page.results.length;
        setTotal(page.count);
        setFailed(false);
      })
      .catch(() => { if (mine === seq.current) setFailed(true); })
      .finally(() => { if (mine === seq.current) { setLoading(false); setLoadingMore(false); } });
  }, [groupId]);

  // Drops any read still in flight (a closed tab, another group).
  const invalidate = useCallback(() => { seq.current++; }, []);
  useEffect(() => {
    if (!enabled) return;
    setLoading(true);
    loaded.current = 0;
    void read(0, PAGE, false);
    return invalidate;
  }, [enabled, read, invalidate]);

  const loadMore = useCallback(() => { setLoadingMore(true); void read(loaded.current, PAGE, true); }, [read]);
  const reload = useCallback(() => read(0, Math.min(200, Math.max(PAGE, loaded.current)), false), [read]);
  return { rows, total, loading, loadingMore, failed, loadMore, reload };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { getGroupMembersPaged } from "../../../api/groups";
import type { GroupMembership } from "../../../types";

const PAGE = 50;
/** The server's `max_limit` for `members/paged`. */
const MAX_PAGE = 200;

/**
 * The Access tab's people, read from `members/paged` (#3034): the first page on
 * open, "Load more" appends, and `reload()` re-reads every row already loaded
 * (a role change, a socket frame) without dropping the user back to page one.
 * The server caps a page at 200, so a reload past that reads in pages of 200.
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
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    const want = Math.max(PAGE, loaded.current);
    try {
      const all: GroupMembership[] = [];
      let count = 0;
      for (let offset = 0; offset < want; offset += MAX_PAGE) {
        const page = await getGroupMembersPaged(groupId, offset, Math.min(MAX_PAGE, want - offset));
        if (mine !== seq.current) return;
        all.push(...page.results);
        count = page.count;
        if (page.results.length === 0) break;
      }
      setRows(all);
      loaded.current = all.length;
      setTotal(count);
      setFailed(false);
    } catch {
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [groupId]);
  // Retry of a failed first page: back to skeleton rows, then page one again.
  const retry = useCallback(() => { setLoading(true); setFailed(false); loaded.current = 0; void read(0, PAGE, false); }, [read]);
  return { rows, total, loading, loadingMore, failed, loadMore, reload, retry };
}

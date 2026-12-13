import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import type { Board, BoardFlowLink, Group, User } from "../types";
import { listAllGroups } from "../api/groups";
import { listAllBoards, listBoardFlows, listStarredBoards } from "../api/boards";
import { useRecentBoardsPref } from "./useRecentBoardsPref";
import type { ShellNavData } from "../contexts/ShellNavContext";

function boardIdFromPath(pathname: string): number | null {
  const match = pathname.match(/^\/boards\/(\d+)/);
  return match ? Number(match[1]) : null;
}

/**
 * Loads the shell's navigation data (#2473) and records board visits for the
 * Recent list. This moved here from the removed AppSidebar (#2473):
 * the drawer is mounted only while open, but visits must be recorded on every
 * board navigation, so the shell owns the recording.
 */
export function useLoadShellNavData(user: User, starVersion: number): ShellNavData {
  const { pathname } = useLocation();
  const [groups, setGroups] = useState<Group[]>([]);
  const [boards, setBoards] = useState<Board[]>([]);
  const [starredBoards, setStarredBoards] = useState<Board[]>([]);
  const [loading, setLoading] = useState(true);
  const { recentBoards, recordVisit, pruneByIds } = useRecentBoardsPref(user.id);
  // Latest board list and prune fn for the stable mutation callbacks below.
  const boardsRef = useRef<Board[]>([]);
  boardsRef.current = boards;
  const recordVisitRef = useRef(recordVisit);
  recordVisitRef.current = recordVisit;
  const pruneRef = useRef(pruneByIds);
  pruneRef.current = pruneByIds;

  // A failed load is its own state: without it an outage looks like "no groups"
  // and the Groups page would offer its first-run empty state.
  const [loadFailed, setLoadFailed] = useState(false);
  const loadNav = useCallback(() => {
    // Every page: the flow index drops pairs whose ends are missing from this
    // list, so page one alone would hide toggles for a viewer with >50 boards (#2643).
    return Promise.all([listAllGroups(), listAllBoards()])
      .then(([g, b]) => {
        setGroups(g);
        setBoards(b);
        setLoadFailed(false);
        // Drop Recent entries whose board is no longer accessible (deleted,
        // membership revoked, or stale storage from a reset instance).
        pruneRef.current(new Set(b.map((brd) => brd.id)));
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { void loadNav(); }, [loadNav]);
  const reloadNav = useCallback(() => {
    setLoading(true);
    setLoadFailed(false);
    void loadNav();
  }, [loadNav]);

  // Upstream/downstream pairs (#2643) load on their own: the drawer and
  // switcher work without them, so a slow or failed load only hides the
  // flow decoration. A reload keeps the last pairs on screen until it lands,
  // so toggles never flicker; only the first load shows "loading".
  const [flows, setFlows] = useState<BoardFlowLink[]>([]);
  const [flowsStatus, setFlowsStatus] = useState<"loading" | "loaded" | "failed">("loading");
  // Whether the pairs on screen came from the open drawer's poll (#2853):
  // only those changes are marked "Added now".
  const [flowsFromPoll, setFlowsFromPoll] = useState(false);
  const flowsSeq = useRef(0);
  const flowsPending = useRef(false);
  const flowsLoadedAt = useRef(0);
  // The last read started before the drawer last closed, until a later one
  // lands: that later read may bring what changed while the drawer was closed,
  // so a poll must not mark it. A reopen within 30s skips the read on open,
  // which makes the poll that read (#2871).
  const flowsSeqAtClose = useRef<number | null>(null);
  const flowsStatusRef = useRef(flowsStatus);
  flowsStatusRef.current = flowsStatus;
  // A drawer open refetches at most every 30s (perf-check, #2643): the pairs
  // are cheap but polling on every open adds up. Retry and a failed load
  // always fetch. "poll" (#2853) is the open drawer's quiet refresh: it runs
  // only over loaded pairs, never on top of a read in flight, and a failure
  // keeps the last pairs without a notice. No server-side cache: it would need invalidating on every
  // link, archive and membership change, and a stale entry could list a pair
  // the viewer may no longer see.
  const reloadFlows = useCallback((mode: boolean | "poll" | "closed" = false) => {
    if (mode === "closed") {
      flowsSeqAtClose.current = flowsSeq.current;
      return;
    }
    const poll = mode === "poll";
    if (poll && (flowsStatusRef.current !== "loaded" || flowsPending.current)) return;
    if (!mode && flowsStatusRef.current === "loaded" && Date.now() - flowsLoadedAt.current < 30_000) return;
    flowsPending.current = true;
    const seq = ++flowsSeq.current;
    setFlowsStatus((prev) => (prev === "failed" ? "loading" : prev));
    // Through a resolved promise so a throw (or a test's API mock without
    // this function) lands in the catch as a failed load, not a render error.
    Promise.resolve()
      .then(() => listBoardFlows())
      .then((links) => {
        if (seq !== flowsSeq.current) return;
        flowsPending.current = false;
        flowsLoadedAt.current = Date.now();
        setFlowsFromPoll(poll && flowsSeqAtClose.current === null);
        if (flowsSeqAtClose.current !== null && seq > flowsSeqAtClose.current) flowsSeqAtClose.current = null;
        setFlows(links);
        setFlowsStatus("loaded");
      })
      .catch(() => {
        if (seq !== flowsSeq.current) return;
        flowsPending.current = false;
        if (!poll) setFlowsStatus("failed");
      });
  }, []);
  useEffect(() => {
    reloadFlows();
  }, [reloadFlows]);

  // A pair can name a board someone else created or shared after the page
  // loaded (#2871), which the flow index would drop. Reread the lists once per
  // such id and add only what is new, so a local add or remove is never undone.
  // An id the list still lacks is not asked for again while pairs keep naming it.
  const askedBoardIds = useRef(new Set<number>());
  useEffect(() => {
    if (loading) return;
    const named = new Set(flows.flatMap((l) => [l.upstream, l.downstream]));
    for (const id of askedBoardIds.current) if (!named.has(id)) askedBoardIds.current.delete(id);
    const known = new Set(boardsRef.current.map((b) => b.id));
    const missing = [...named].filter((id) => !known.has(id) && !askedBoardIds.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) askedBoardIds.current.add(id);
    Promise.all([listAllGroups(), listAllBoards()])
      .then(([g, b]) => {
        setGroups((prev) => [...prev, ...g.filter((x) => !prev.some((p) => p.id === x.id))]);
        setBoards((prev) => [...prev, ...b.filter((x) => missing.includes(x.id) && !prev.some((p) => p.id === x.id))]);
      })
      // The next read of the pairs asks again.
      .catch(() => {
        for (const id of missing) askedBoardIds.current.delete(id);
      });
  }, [flows, loading]);

  useEffect(() => {
    listStarredBoards().then(setStarredBoards).catch(() => {});
  }, [starVersion]);

  // Record a visit whenever the route is a board this user can see. Re-runs
  // once the board list lands, so a deep link is recorded too.
  const activeBoardId = boardIdFromPath(pathname);
  useEffect(() => {
    if (activeBoardId === null) return;
    const board = boards.find((b) => b.id === activeBoardId);
    if (!board) return;
    const parentGroupName = board.group !== null
      ? groups.find((g) => g.id === board.group)?.name ?? board.group_name ?? undefined
      : undefined;
    recordVisit({ id: board.id, name: board.name, groupAncestors: parentGroupName ? [parentGroupName] : [] });
  // recordVisit is recreated each render; firing on it would loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recordVisit intentionally excluded, see comment above
  }, [activeBoardId, boards, groups]);

  const addBoard = useCallback((board: Board) => {
    setBoards((prev) => (prev.some((b) => b.id === board.id) ? prev : [board, ...prev]));
    // Record the visit now: the caller navigates straight into the new board.
    recordVisitRef.current({ id: board.id, name: board.name, groupAncestors: board.group_name ? [board.group_name] : [] });
  }, []);
  const removeBoard = useCallback((boardId: number) => {
    setBoards((prev) => prev.filter((b) => b.id !== boardId));
    setStarredBoards((prev) => prev.filter((b) => b.id !== boardId));
    pruneRef.current(new Set(boardsRef.current.filter((b) => b.id !== boardId).map((b) => b.id)));
  }, []);
  const addGroup = useCallback((group: Group) => {
    // Upsert: a rename on the group page replaces the listed row (#2478).
    setGroups((prev) => (prev.some((g) => g.id === group.id) ? prev.map((g) => (g.id === group.id ? { ...g, ...group } : g)) : [group, ...prev]));
  }, []);
  const removeGroup = useCallback((groupId: number) => {
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
  }, []);

  return { loading, loadFailed, reloadNav, groups, boards, starredBoards, recentBoards, addBoard, removeBoard, addGroup, removeGroup, flows, flowsStatus, flowsFromPoll, reloadFlows };
}

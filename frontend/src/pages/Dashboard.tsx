import axios from "axios";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getBoardAttentionCounts, listAllBoards, createBoard, deleteBoard, importBoard, starBoard, unstarBoard, getBoard } from "../api/boards";
import { updateDefaultBoard } from "../api/auth";
import { listAllGroups } from "../api/groups";
import Navbar from "../components/Layout/Navbar";
import OverflowMenu from "../components/Layout/OverflowMenu";
import CreateGroupModal from "../components/Group/CreateGroupModal";
import MoveBoardModal from "../components/Board/MoveBoardModal";
import CreateBoardModal from "../components/Board/CreateBoardModal";
import ImportBoardModal, { type ImportMeta } from "../components/Board/ImportBoardModal";
import { canDeleteBoard } from "../utils/canDeleteBoard";
import BoardDeleteImpactNotice from "../components/Board/BoardDeleteImpact";
import TrelloImportModal from "../components/Board/TrelloImportModal";
import OnboardingEmptyState from "../components/Dashboard/OnboardingEmptyState";
import ModalWrapper from "../components/shared/ModalWrapper";
import { StarGlyph } from "../components/Group/Browser/GroupTree";
import { MAX_RECENT_GROUPS, useRecentGroupsPref } from "../hooks/useRecentGroupsPref";
import { Button, CardHeading, FilterPill, ListRow, ListWell, OverviewLayout, PageHeading, SectionLabel, StatusPill } from "../components/Page";
import type { StatusTone } from "../components/Page";
import { HEALTH_STATUS_LABELS } from "../constants/healthStatus";
import type { Board, Group, ImportOptions, User } from "../types";
import { forSampleImport, hasImportSkips } from "../utils/importSummary";
import { DEMO_IMPORT_REASON, DEMO_NEW_BOARD_REASON, DEMO_NEW_GROUP_REASON, DEMO_STAR_REASON } from "../constants/demoCopy";
import { useInstanceFlags } from "../contexts/InstanceFlagsContext";
import { useShellNavData } from "../contexts/ShellNavContext";
import { useGroupImport } from "../hooks/useGroupImport";
import { healthReviewCue } from "../utils/healthStatus";
import { formatRelativeTime } from "../utils/date";
import { isImeComposing } from "../utils/imeComposition";
import { publishPageActions } from "../utils/pageActions";
import { useIsPhoneViewport, useIsStackedRail } from "../hooks/useIsPhoneViewport";
import StageBar from "../components/Dashboard/StageBar";
import SideListToggle from "../components/Dashboard/SideListToggle";
import MyCardsSection from "../components/Dashboard/MyCardsSection";
import MyChecksSection from "../components/Dashboard/MyChecksSection";
import { LimitMark } from "../components/Common/StatusIcons";
import SelectDropdown from "../components/Common/SelectDropdown";
import {
  COUNTS_LOADING, EMPTY_COPY, boardProvenanceCaption, boardSignals, countsAsOf, filterBoards, homeCounts, type HomeCounts, filterCounts, firstName, greeting, needsAttention, openedAgo,
  lastActivityAt, phoneSummary, recentTiles, sortBoards, stagesOverWipLimit, summarize, summaryClauses, type BoardFilter,
  ATTENTION_COUNTS_MAX_IDS,
  SIDE_LIST_CAP, STACKED_ATTENTION_CAP, capSideList,
} from "../components/Dashboard/homeModel";

interface Props {
  user: User;
  onLogout: () => void;
  onUserUpdated: (user: User) => void;
  /** Tells the shell to reload its Starred list after a star toggle (#2473). */
  onStarToggled?: () => void;
}

/** Counts for any number of boards: the endpoint takes at most ATTENTION_COUNTS_MAX_IDS per call. */
async function getAllAttentionCounts(ids: number[]) {
  const batches: number[][] = [];
  for (let i = 0; i < ids.length; i += ATTENTION_COUNTS_MAX_IDS) batches.push(ids.slice(i, i + ATTENTION_COUNTS_MAX_IDS));
  const responses = await Promise.all(batches.map((batch) => getBoardAttentionCounts(batch)));
  return { computed_at: responses[0].computed_at, results: responses.flatMap((r) => r.results) };
}

/** One Home "Your groups" row (#3029, artboard 11): 44 px, name, parent, board count and a flagged health word. */
function HomeGroupRow({ group, starred = false }: { group: Group; starred?: boolean }) {
  const health = group.effective_health_status;
  return (
    <li className="border-b border-line">
      <Link
        to={`/groups/${group.id}`}
        className="flex min-h-11 items-center gap-3 px-[18px] py-2 hover:bg-surface-hover transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        {/* Decorative: the Starred section label carries the meaning. */}
        {starred && <span className="shrink-0 text-warning"><StarGlyph filled /></span>}
        {/* The parent wraps as a unit under a long name, never "in" alone at a line end. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 break-words text-sm text-fg">{group.name}</span>
          {group.parent_name && <span className="min-w-0 break-words text-xs text-fg-secondary">in {group.parent_name}</span>}
        </span>
        <span className="shrink-0 whitespace-nowrap text-xs text-fg-secondary">
          {group.board_count} {group.board_count === 1 ? "board" : "boards"}
          {(health === "at_risk" || health === "off_track") && ` · ${HEALTH_STATUS_LABELS[health]}`}
        </span>
      </Link>
    </li>
  );
}

const FILTERS: { id: BoardFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "starred", label: "Starred" },
  { id: "personal", label: "Personal" },
  { id: "at_risk", label: "At risk" },
];

/** A board's status as a pill, or nothing: listings never show "No status" (health rule 3). */
function BoardStatusPill({ board }: { board: Board }) {
  const status = board.effective_health_status;
  if (!status) return null;
  return <StatusPill tone={status as StatusTone} label={HEALTH_STATUS_LABELS[status]} />;
}

/** "2 columns over WIP limit" (#471), or nothing. Read from the board list, so it does not wait for the live counts. */
function WipLine({ board, className = "" }: { board: Board; className?: string }) {
  const over = stagesOverWipLimit(board);
  if (over === 0) return null;
  const hard = board.enforce_wip_hard;
  return (
    <span className={`flex items-center gap-1 font-semibold max-sm:items-start sm:whitespace-nowrap ${hard ? "text-danger-on-tint" : "text-warning-on-tint"} ${className}`}>
      <span className="sr-only">, </span>
      <LimitMark hard={hard} size={12} className="max-sm:mt-0.5" />
      {over} {over === 1 ? "column" : "columns"} over WIP limit
      {hard && <span className="sr-only">, hard limit</span>}
    </span>
  );
}

/**
 * "5 stale · 3 blocked", live for every board (#3186), over the WIP line when a stage is over its
 * limit (#471). While the counts load, a placeholder the height of the text line, so the row does not
 * jump; if they failed, says so (the page line has the Retry). A board the counts do not cover (added
 * since they loaded) shows no counts.
 */
function SignalsText({ board, counts, className = "", wipClassName = "", skeletonWidth = "w-[104px]" }: { board: Board; counts: HomeCounts; className?: string; wipClassName?: string; skeletonWidth?: string }) {
  const s = boardSignals(board.id, counts);
  const pending = counts.status === "loading" || counts.status === "error";
  if (!pending && !s && stagesOverWipLimit(board) === 0) return null;
  return (
    <span className={`block text-fg-secondary tabular-nums ${className}`}>
      {counts.status === "loading" && (
        <span aria-hidden="true" data-testid="signals-skeleton" className={`flex h-4 items-center ${wipClassName}`}>
          <span className={`h-3 ${skeletonWidth} rounded bg-surface-active animate-pulse motion-reduce:animate-none`} />
        </span>
      )}
      {counts.status === "error" && <span className="text-fg-tertiary">Stale, blocked: couldn&apos;t load</span>}
      {!pending && s && (
        // Each count wraps whole, so a narrow phone breaks between them, never inside one.
        <><span className="whitespace-nowrap">{s.stale} stale</span><span aria-hidden="true"> · </span><span className="sr-only">, </span><span className="whitespace-nowrap">{s.blocked} blocked</span></>
      )}
      <WipLine board={board} className={wipClassName} />
    </span>
  );
}

/** Where the status came from ("set by hand"), as visible text: a tooltip or glyph is invisible on touch (#3028). */
function ProvenanceCaption({ board, className = "", separated = false }: { board: Board; className?: string; separated?: boolean }) {
  const text = boardProvenanceCaption(board);
  if (!text) return null;
  return (
    <span className={`text-xs ${className}`}>
      {/* On its own line under other stats, so no visible dot (it would start a wrapped line); readers still get the comma. */}
      {separated && <span className="sr-only">, </span>}
      {text}
    </span>
  );
}

export default function Dashboard({ user, onLogout, onUserUpdated, onStarToggled }: Props) {
  const demoMode = useInstanceFlags().demo_mode;
  const { recentBoards, addBoard: shellAddBoard, removeBoard: shellRemoveBoard, addGroup: shellAddGroup } = useShellNavData();
  const navigate = useNavigate();
  const [boards, setBoards] = useState<Board[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loadingBoards, setLoadingBoards] = useState(true);
  // Live stale and blocked counts (#3186): fetched after the board list, for the listed boards.
  const [liveCounts, setLiveCounts] = useState<HomeCounts>(COUNTS_LOADING);
  const [countsRetrying, setCountsRetrying] = useState(false);
  // Only the latest counts request may write state: a reload can overtake a slow one.
  const countsGenRef = useRef(0);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState("");
  const [movingBoard, setMovingBoard] = useState<Board | null>(null);
  const [importingBoard, setImportingBoard] = useState(false);
  const [trelloImporting, setTrelloImporting] = useState(false);
  const [joiningGroup, setJoiningGroup] = useState(false);
  const [joinToken, setJoinToken] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<BoardFilter>("all");
  // Side lists cap at SIDE_LIST_CAP rows until "Show all" (#2487).
  const [showAllGroups, setShowAllGroups] = useState(false);
  const [showAllAttention, setShowAllAttention] = useState(false);
  // Transient action failures (star, delete) never reuse the load-failure alert: they clear on the next action.
  const [actionError, setActionError] = useState<string | null>(null);

  // True when the initial boards or groups fetch rejected. Drives the error state
  // (with Retry) and keeps a failed load from masquerading as "no data" (#487).
  const [loadFailed, setLoadFailed] = useState(false);
  // True while a Retry round is in flight. The Retry button stays mounted (aria-disabled,
  // "Retrying…") so keyboard focus is not dropped to <body> (#1772, #1437).
  const [retrying, setRetrying] = useState(false);
  // Each load round takes the next generation; only the latest round may write state.
  // Retry is offered on the first rejection while the other fetch can still be pending, so
  // without this a late rejection or `finally` from round 1 could re-show the error or
  // clear a loading flag after the retry round succeeded (#487).
  const loadGenRef = useRef(0);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const countsRetryRef = useRef<HTMLButtonElement>(null);
  const focusAfterRecoveryRef = useRef(false);
  // The All boards section is the stable focus target after a retry recovers or a delete
  // confirms (#2204 class): the opener unmounts, so focus must not fall to <body>.
  const allBoardsRef = useRef<HTMLElement>(null);
  // Below lg the Groups card sits under every board, so New group moves to the page heading (#3024).
  // Needs attention also moves above All boards there (#3040).
  const stackedRail = useIsStackedRail();
  // Phone rows carry the stale and blocked text on their second line, desktop rows in a column (#3040).
  const isPhone = useIsPhoneViewport();
  const attentionCap = stackedRail ? STACKED_ATTENTION_CAP : SIDE_LIST_CAP;
  // Which Needs attention control has focus, as a selector. A removed node fires no React blur, so
  // this survives the section moving between columns.
  const attentionFocusRef = useRef<string | null>(null);
  // Takes focus when the Groups empty state, and the button that opened the dialog, are gone (#3024).
  const newGroupButtonRef = useRef<HTMLButtonElement>(null);

  // The All boards section, or the first-run heading when nothing is listed (deleting the last
  // board lands there): focus always has somewhere stable to go.
  const focusAnchor = (): HTMLElement | null => allBoardsRef.current ?? document.getElementById("first-run-heading");

  // Counts for the listed boards. Never the stored health snapshot: on failure the rows say so.
  // A counts Retry keeps the failed state until the round settles: "Retrying…" on the button is the
  // only in-flight signal, so the live region speaks once per outcome and Needs attention does not
  // unmount and remount.
  const loadCounts = useCallback((listed: Board[], keepState = false): Promise<boolean> => {
    const gen = ++countsGenRef.current;
    const ids = listed.map((b) => b.id);
    if (!keepState) setLiveCounts(COUNTS_LOADING);
    if (ids.length === 0) {
      setLiveCounts({ status: "ready", computedAt: new Date().toISOString(), byBoard: new Map() });
      return Promise.resolve(true);
    }
    // Started inside a promise, so even a synchronous throw lands in .catch below and can never
    // reach the board list's own .catch (a counts failure must not read as "Failed to load boards").
    return Promise.resolve()
      .then(() => getAllAttentionCounts(ids))
      .then((response) => {
        if (gen === countsGenRef.current) setLiveCounts(homeCounts(response));
        return true;
      })
      .catch(() => {
        if (gen === countsGenRef.current) setLiveCounts({ status: "error" });
        return false;
      });
  }, []);

  const loadAll = useCallback((isRetry = false) => {
    const gen = ++loadGenRef.current;
    const isCurrent = () => gen === loadGenRef.current;
    // A retry keeps the Retry button (loadFailed) mounted until the new round settles, but
    // clears the alert text: a repeat failure then writes the same string back as a real text
    // change, which is what makes a screen reader announce it again. The first load starts clean.
    setLoadError(null);
    if (!isRetry) setLoadFailed(false);
    setRetrying(isRetry);
    setLoadingBoards(true);
    setLoadingGroups(true);
    let failed = false;
    const fail = (message: string) => {
      if (!isCurrent()) return;
      failed = true;
      setLoadFailed(true);
      setLoadError(message);
      setRetrying(false);
    };
    const boardsRound = listAllBoards()
      .then((b) => {
        if (!isCurrent()) return;
        setBoards(b);
        void loadCounts(b);
      })
      .catch(() => fail("Failed to load boards."))
      .finally(() => { if (isCurrent()) setLoadingBoards(false); });
    const groupsRound = listAllGroups()
      .then((g) => { if (isCurrent()) setGroups(g); })
      .catch(() => fail("Failed to load groups."))
      .finally(() => { if (isCurrent()) setLoadingGroups(false); });
    void Promise.all([boardsRound, groupsRound]).then(() => {
      if (!isCurrent() || failed || !isRetry) return;
      // The retry recovered: the error and its Retry button unmount, so move focus that was
      // on Retry to the first section instead of letting it fall to <body>.
      if (document.activeElement === retryButtonRef.current) focusAfterRecoveryRef.current = true;
      setLoadFailed(false);
      setLoadError(null);
      setRetrying(false);
    });
  }, [loadCounts]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Retry for the counts alone: the button stays mounted ("Retrying…") so focus is not dropped,
  // and on success, when it unmounts, focus moves to All boards (#1772).
  const handleRetryCounts = () => {
    if (countsRetrying) return;
    setCountsRetrying(true);
    const hadFocus = document.activeElement === countsRetryRef.current;
    void loadCounts(boards, true).then((ok) => {
      setCountsRetrying(false);
      if (ok && hadFocus) focusAnchor()?.focus();
    });
  };

  // Focus that was on Retry moves to the first section once the recovered page has rendered:
  // the section may not exist until the error state clears.
  useEffect(() => {
    if (focusAfterRecoveryRef.current && !loadFailed && !loadingBoards && !loadingGroups) {
      focusAfterRecoveryRef.current = false;
      focusAnchor()?.focus();
    }
  });

  // Crossing lg (a tablet rotating) remounts Needs attention in the other column: put focus back on
  // the same row, else on its toggle (the shorter cap can drop the row), never leave it on <body>.
  useLayoutEffect(() => {
    const selector = attentionFocusRef.current;
    if (!selector) return;
    const target = document.querySelector<HTMLElement>(selector)
      ?? document.querySelector<HTMLElement>('[aria-controls="home-attention-list"]')
      ?? focusAnchor();
    target?.focus();
  }, [stackedRail]);

  const handleRetry = () => {
    if (retrying) return;
    loadAll(true);
  };

  const handleCreateBoard = async (name: string, template: string, swimlaneName: string, setAsDefault: boolean, exampleCards: boolean) => {
    const board = await createBoard({ name, template, swimlane_name: swimlaneName, example_cards: exampleCards });
    setBoards((prev) => [board, ...prev]);
    shellAddBoard(board);
    setCreatingBoard(false);
    if (setAsDefault) {
      // Best-effort: patch the default board preference. Failure is non-fatal.
      updateDefaultBoard(board.id)
        .then((updatedUser) => onUserUpdated(updatedUser))
        .catch(() => undefined);
    }
    // void: navigate() can return a Promise in React Router v7; fire-and-forget,
    // the board was already created and there is nothing to roll back.
    void navigate(`/boards/${board.id}`);
  };

  const handleDeleteBoard = async (boardId: number) => {
    setActionError(null);
    const removedIndex = boards.findIndex((b) => b.id === boardId);
    const removedBoard = removedIndex === -1 ? undefined : boards[removedIndex];
    setBoards((prev) => prev.filter((b) => b.id !== boardId));
    setConfirmDeleteId(null);
    setDeleteConfirmInput("");
    try {
      await deleteBoard(boardId);
      shellRemoveBoard(boardId);
    } catch {
      // The delete failed after the board was optimistically removed from the
      // list — refetch to reconcile with the server, and if that also fails,
      // re-insert only the board that failed to delete. Restoring a whole-list
      // snapshot here would silently overwrite any other mutation (rename,
      // star, a second delete) that succeeded while this call was in flight.
      try {
        const reloaded = await listAllBoards();
        setBoards(reloaded);
        void loadCounts(reloaded);
      } catch {
        if (removedBoard) {
          setBoards((prev) => {
            if (prev.some((b) => b.id === boardId)) return prev;
            const next = prev.slice();
            next.splice(Math.min(removedIndex, next.length), 0, removedBoard);
            return next;
          });
        }
      }
      setActionError("Failed to delete the board. Please try again.");
    }
  };

  // Optimistic star toggle; reverts just this board on failure so a concurrent change to
  // another row is never overwritten.
  const handleToggleStar = async (b: Board) => {
    const next = !b.is_starred;
    setActionError(null);
    setBoards((prev) => prev.map((x) => (x.id === b.id ? { ...x, is_starred: next } : x)));
    try {
      if (next) await starBoard(b.id); else await unstarBoard(b.id);
      onStarToggled?.();
    } catch {
      setBoards((prev) => prev.map((x) => (x.id === b.id ? { ...x, is_starred: !next } : x)));
      setActionError(`Failed to ${next ? "star" : "unstar"} the board. Please try again.`);
    }
  };

  // A move to Personal can end the viewer's own access to the board (they
  // administered its group but are not on the board). The move response does
  // not say so, so ask, and drop the row when the board is no longer found.
  const dropIfNoLongerReadable = async (b: Board) => {
    if (b.group !== null || b.owner.id === user.id) return;
    try {
      await getBoard(b.id);
    } catch (err) {
      if (!axios.isAxiosError(err) || err.response?.status !== 404) return;
      setBoards((prev) => prev.filter((x) => x.id !== b.id));
      shellRemoveBoard(b.id);
    }
  };

  const handleImportBoard = async (file: File, name?: string, options?: ImportOptions, meta?: ImportMeta) => {
    const board = options ? await importBoard(file, name, undefined, options) : await importBoard(file, name);
    shellAddBoard(board);
    setImportingBoard(false);
    // void: navigate() can return a Promise in React Router v7; fire-and-forget,
    // the board was already imported and there is nothing to roll back.
    // A selective import that left something out hands its summary to the
    // board page, which shows the skipped counts (#119) and any CSV import
    // warnings (#1526).
    const importSummary = meta?.sample ? forSampleImport(board.import_summary) : board.import_summary;
    if (hasImportSkips(importSummary)) {
      void navigate(`/boards/${board.id}`, { state: { importSummary } });
    } else {
      void navigate(`/boards/${board.id}`);
    }
  };

  const handleImportGroup = useGroupImport(useCallback(() => setImportingBoard(false), []));

  const isLoaded = !loadingBoards && !loadingGroups;
  const isEmpty = isLoaded && !loadFailed && boards.length === 0 && groups.length === 0;
  const listedGroups = useMemo(
    () => groups.filter((g) => !g.navigation_only).slice().sort((a, b) => a.name.localeCompare(b.name)),
    [groups],
  );
  // Home's Your groups card (#3029, artboard 11): Starred, then Recent.
  const { recentGroupIds, pruneByIds: pruneRecentGroups } = useRecentGroupsPref(user.id);
  const starredGroups = useMemo(() => listedGroups.filter((g) => g.is_starred), [listedGroups]);
  const recentGroups = useMemo(() => {
    const byId = new Map(listedGroups.map((g) => [g.id, g]));
    const visited = recentGroupIds.map((id) => byId.get(id)).filter((g): g is Group => g !== undefined);
    // Never empty (AC9b): before the first group visit, Recent lists the first groups by name.
    return visited.length > 0 ? visited : listedGroups.slice(0, MAX_RECENT_GROUPS);
  }, [listedGroups, recentGroupIds]);
  // Forget groups the user can no longer see, but only from a list that actually loaded.
  useEffect(() => {
    if (!loadingGroups && !loadFailed) pruneRecentGroups(new Set(groups.map((g) => g.id)));
  }, [groups, loadingGroups, loadFailed, pruneRecentGroups]);
  const counts = useMemo(() => filterCounts(boards), [boards]);
  const visibleBoards = useMemo(() => sortBoards(filterBoards(boards, filter)), [boards, filter]);
  const attention = useMemo(() => needsAttention(boards, groups, liveCounts), [boards, groups, liveCounts]);
  const tiles = useMemo(() => recentTiles(recentBoards, boards), [recentBoards, boards]);
  const summary = useMemo(() => summarize(boards, groups, liveCounts), [boards, groups, liveCounts]);
  const clauses = summaryClauses(summary);
  const phone = phoneSummary(summary);

  const requestNewBoard = () => { if (!demoMode) setCreatingBoard(true); };
  const requestImport = () => { if (!demoMode) setImportingBoard(true); };
  const requestNewGroup = () => { if (!demoMode) setShowCreateGroup(true); };
  const demoNewGroup = demoMode ? { "aria-disabled": true as const, "aria-label": `New group. ${DEMO_NEW_GROUP_REASON}`, title: DEMO_NEW_GROUP_REASON, className: "opacity-40 cursor-not-allowed" } : {};
  const demoNew = demoMode ? { "aria-disabled": true as const, "aria-label": `New board. ${DEMO_NEW_BOARD_REASON}`, title: DEMO_NEW_BOARD_REASON, className: "opacity-40 cursor-not-allowed" } : {};
  const demoCreateGroup = demoMode ? { ...demoNewGroup, "aria-label": `Create a group. ${DEMO_NEW_GROUP_REASON}` } : demoNewGroup;
  const demoImport = demoMode ? { "aria-disabled": true as const, "aria-label": `Import. ${DEMO_IMPORT_REASON}`, title: DEMO_IMPORT_REASON, className: "opacity-40 cursor-not-allowed" } : {};

  // #3024: the same three actions in ⌘K. While a Home dialog is open they are listed disabled
  // with the reason, so the palette never stacks a second one on it.
  const modalOpen = creatingBoard || importingBoard || trelloImporting || showCreateGroup
    || joiningGroup || movingBoard !== null || confirmDeleteId !== null;
  useEffect(() => {
    const action = (id: string, label: string, reason: string, open: (value: boolean) => void) => ({
      id,
      label,
      disabledReason: demoMode ? reason : modalOpen ? "Close the open dialog first" : undefined,
      run: () => { if (!demoMode && !modalOpen) open(true); },
    });
    return publishPageActions([
      action("new-board", "New board", DEMO_NEW_BOARD_REASON, setCreatingBoard),
      action("import-board", "Import board", DEMO_IMPORT_REASON, setImportingBoard),
      action("new-group", "New group", DEMO_NEW_GROUP_REASON, setShowCreateGroup),
    ]);
  }, [demoMode, modalOpen]);

  const handleJoinSubmit = () => {
    const raw = joinToken.trim();
    // Use split instead of a regex to avoid catastrophic backtracking on
    // adversarial input (ReDoS). Takes whatever follows the last /join/ segment,
    // or the whole string if the user pasted a bare token.
    const token = raw.split("/join/").pop() ?? raw;
    // void: navigate() can return a Promise in React Router v7; fire-and-forget,
    // there is nothing to roll back if the navigation itself rejects.
    if (token) void navigate(`/join/${token}`);
  };

  const renderBoardRow = (b: Board) => {
    const cue = healthReviewCue(b);
    const canDelete = canDeleteBoard({ ownerId: b.owner.id, userId: user.id, hasAllContentAccess: user.can_access_all_content === true });
    const group = b.group_name ?? null;
    return (
      <ListRow key={b.id} as="li" interactive>
        {/* ListRow is itself a flex row: without flex-1 this one is only as wide as its text. */}
        <div className="flex items-center gap-2 min-w-0 sm:flex-1">
          {/* The star is a row control on desktop; on phones it moves into the ⋯ menu. */}
          <button
            type="button"
            aria-pressed={b.is_starred}
            aria-label={`${b.is_starred ? "Unstar" : "Star"} ${b.name}${demoMode ? `. ${DEMO_STAR_REASON}` : ""}`}
            aria-disabled={demoMode ? true : undefined}
            title={demoMode ? DEMO_STAR_REASON : undefined}
            onClick={() => { if (!demoMode) void handleToggleStar(b); }}
            className={`${demoMode ? "opacity-40 cursor-not-allowed " : ""}max-sm:hidden shrink-0 h-9 w-9 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 inline-flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
          >
            <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 20 20" fill={b.is_starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.5">
              <path d="M10 2.5l2.3 4.7 5.2.8-3.8 3.6.9 5.1L10 14.2l-4.6 2.5.9-5.1L2.5 8l5.2-.8L10 2.5z" strokeLinejoin="round" />
            </svg>
          </button>
          {/* #2883: where the name would drop under 12rem (8ch on a phone), the columns move together to the line below it. */}
          <div className="flex flex-1 min-w-0 flex-wrap items-center gap-x-2">
            <button
              type="button"
              onClick={() => navigate(`/boards/${b.id}`)}
              className="group/name flex-1 min-w-[8ch] sm:min-w-[12rem] text-left rounded px-1 py-1 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              <span className="block break-words text-sm font-medium text-fg">{b.name}</span>
              {isPhone && <SignalsText board={b} counts={liveCounts} className="text-xs" skeletonWidth="w-24" />}
              {group && <span className="block break-words text-xs text-fg-tertiary">{group}</span>}
              {/* One line where hover can show the rest (title) and keyboard focus unclamps it;
                  a touch screen has neither, so there it wraps (#3024, #2747). */}
              {b.description && (
                <span className="block text-xs text-fg-tertiary max-sm:hidden">
                  <span title={b.description} className="break-words [@media(pointer:fine)]:line-clamp-1 [@media(pointer:fine)]:group-focus-visible/name:line-clamp-none">{b.description}</span>
                </span>
              )}
              {cue && <span className="block text-xs text-warning-on-tint">{cue.text}</span>}
            </button>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {/* Fixed widths from xl up, so these columns line up between rows (#3024). Below xl they
                  keep their natural widths: fixed ones squeeze the name to a few characters. */}
              {!isPhone && <SignalsText board={b} counts={liveCounts} className="shrink-0 xl:w-[176px] xl:whitespace-nowrap xl:text-right text-xs" wipClassName="xl:justify-end" />}
              {/* The stage bar is desktop only; phone rows show the counts under the name (#3040).
                  From xl the wrapper holds the column when a board has no stage bar. */}
              <div className="max-sm:hidden max-xl:empty:hidden shrink-0 xl:w-32">
                <StageBar board={b} className="w-32" />
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0 xl:w-36 xl:whitespace-nowrap">
                <BoardStatusPill board={b} />
                <ProvenanceCaption board={b} className="block w-0 min-w-full text-fg-tertiary text-right break-words whitespace-normal" />
                <span className="text-xs text-fg-tertiary">Updated {formatRelativeTime(lastActivityAt(b))}</span>
              </div>
            </div>
          </div>
          <OverflowMenu
            ariaLabel={`More actions for ${b.name}`}
            triggerClassName="shrink-0 h-9 w-9 max-sm:h-11 max-sm:w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 inline-flex items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            items={[
              { id: "star", label: b.is_starred ? "Unstar" : "Star", onSelect: () => { if (!demoMode) void handleToggleStar(b); }, ...(demoMode ? { disabled: true, disabledReason: DEMO_STAR_REASON } : {}) },
              { id: "move", label: "Move to group", onSelect: () => setMovingBoard(b) },
              ...(canDelete
                ? [{ id: "delete", label: "Delete", danger: true, separatorBefore: true, onSelect: () => { setConfirmDeleteId(b.id); setDeleteConfirmInput(""); } }]
                : []),
            ]}
          />
        </div>
      </ListRow>
    );
  };

  // First run keeps Import in onboarding only, so it is not offered twice (#3024). A failed
  // load is not first run, so Import stays there.
  const showImport = isLoaded && !isEmpty;
  // One Import at every width; on phones New board is the floating button instead.
  const headerActions = (
    <div className="flex items-center gap-2 max-sm:mr-1">
      {showImport && <Button variant="secondary" onClick={requestImport} {...demoImport}>Import</Button>}
      <Button variant="primary" onClick={requestNewBoard} {...demoNew} className={`max-sm:hidden ${demoMode ? demoNew.className : ""}`}>
        New board
      </Button>
    </div>
  );

  const skeleton = (
    <div data-testid="home-skeleton" role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">Loading boards</span>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => <div key={i} className="h-24 rounded-[10px] bg-surface-active animate-pulse motion-reduce:animate-none" />)}
      </div>
      {[0, 1, 2, 3].map((i) => <div key={i} className="h-16 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" />)}
    </div>
  );

  // One button, in one of two places.
  const newGroupButton = (
    <Button variant="secondary" buttonRef={newGroupButtonRef} onClick={requestNewGroup} {...demoNewGroup}>New group</Button>
  );

  const heading = isEmpty || !isLoaded ? undefined : (
    <PageHeading
      title={greeting(user)}
      actions={stackedRail ? newGroupButton : undefined}
      description={
        isLoaded && !loadFailed ? (
          <>
            <span className="max-sm:hidden">
              {clauses.lead}
              {clauses.atRisk && <> <span className="text-warning-on-tint font-semibold">{clauses.atRisk}</span></>}
              {clauses.signals && <> {clauses.signals}</>}
            </span>
            <span className="sm:hidden">{phone ?? clauses.lead}</span>
            {/* One freshness line for the page (#3186): when the live counts were computed, as an
                absolute time that never ticks. The only live region for the counts. */}
            {/* min-h-4 holds the line's height while loading, so "as of" arriving never moves the
                heading. No "Loading" text: the region speaks once, with the outcome. */}
            <span className="mt-1 flex min-h-4 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-tertiary">
              <span role="status" aria-atomic="true" data-testid="counts-freshness">
                {liveCounts.status === "error" && <span className="text-danger">Couldn&apos;t load stale and blocked counts.</span>}
                {liveCounts.status === "ready" && (
                  <>
                    {countsAsOf(liveCounts.computedAt, user)}
                    <span className="max-sm:hidden"> Auto health statuses update once a day.</span>
                  </>
                )}
              </span>
              {liveCounts.status === "error" || countsRetrying ? (
                <Button
                  variant="quiet"
                  buttonRef={countsRetryRef}
                  onClick={handleRetryCounts}
                  aria-disabled={countsRetrying ? true : undefined}
                  className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
                >
                  {countsRetrying ? "Retrying…" : "Retry"}
                </Button>
              ) : null}
            </span>
          </>
        ) : undefined
      }
    />
  );

  // One section, two places: the side column from lg, above All boards below it (#3040). A move in
  // the DOM, not CSS `order`, so reading and focus order match what is on screen.
  // Held until the counts settle, so it appears once, already in order, with nothing reordering (#3186).
  const attentionSection = isLoaded && !loadFailed && liveCounts.status !== "loading" && attention.length > 0 && (
    <section
      aria-labelledby="home-attention-heading"
      className="bg-surface border border-line rounded-[10px] p-[18px] "
      onFocus={(e) => {
        const key = e.target.getAttribute("data-attention-key");
        attentionFocusRef.current = key ? `[data-attention-key="${key}"]` : '[aria-controls="home-attention-list"]';
      }}
      onBlur={() => { attentionFocusRef.current = null; }}
    >
      <CardHeading as="h2" id="home-attention-heading">Needs attention</CardHeading>
      <p className="mt-1 text-xs text-fg-secondary">
        {liveCounts.status === "error"
          ? "Boards and subgroups overdue for review. Stale and blocked counts didn't load."
          : "Boards and subgroups with stale or blocked cards, or overdue for review, worst first"}
      </p>
      <ul id="home-attention-list" className="mt-3 flex flex-col gap-1">
        {capSideList(attention, showAllAttention, attentionCap).map((a) => (
          <li key={`${a.kind}-${a.id}`}>
            <button
              type="button"
              data-attention-key={`${a.kind}-${a.id}`}
              onClick={() => navigate(a.kind === "board" ? `/boards/${a.id}` : `/groups/${a.id}`)}
              className="w-full flex items-start gap-2 text-left rounded-lg px-2 py-2 hover:bg-surface-hover transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {/* Severity, not health status: decorative, the meta line carries the words. */}
              <span aria-hidden="true" data-severity={a.severity} className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${a.severity === "danger" ? "bg-danger" : "bg-warning"}`} />
              <span className="min-w-0">
                <span className="block break-words text-sm font-medium text-fg">{a.name}</span>
                <span className="block break-words text-xs text-fg-secondary">{a.meta}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <SideListToggle cap={attentionCap} total={attention.length} expanded={showAllAttention} onToggle={() => setShowAllAttention((v) => !v)} controls="home-attention-list" headingId="home-attention-heading" />
    </section>
  );

  const aside = isEmpty ? undefined : (
    <>
      <section aria-labelledby="home-groups-heading" className="flex flex-col overflow-hidden bg-surface border border-line rounded-[10px]">
        <div className="flex items-center justify-between gap-2 border-b border-line px-[18px] py-3">
          <CardHeading as="h2" id="home-groups-heading">Your groups</CardHeading>
          {/* The empty state carries its own button, so this one waits for a list (or a failed load). */}
          {!stackedRail && !loadingGroups && (listedGroups.length > 0 || loadFailed) && newGroupButton}
        </div>
        {loadingGroups ? (
          <div className="m-[18px] h-16 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" aria-hidden="true" />
        ) : listedGroups.length === 0 ? (
          <div className="px-[18px] pb-[18px]">
            {loadFailed ? <p className="mt-3 text-sm text-fg-secondary">Couldn't load groups.</p> : (
              <>
                <p data-testid="groups-empty" className="mt-3 text-sm text-fg-secondary">No groups yet. Create one to collaborate with others.</p>
                <Button variant="secondary" onClick={requestNewGroup} {...demoCreateGroup} className={`mt-3 ${demoCreateGroup.className ?? ""}`}>Create a group</Button>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="px-[18px] pt-3 pb-1"><SectionLabel id="home-groups-starred">Starred</SectionLabel></div>
            {starredGroups.length === 0 ? (
              <p data-testid="groups-starred-empty" className="border-b border-line px-[18px] pb-3 text-sm text-fg-secondary">Star a group to pin it here.</p>
            ) : (
              <>
                <ul id="home-groups-list" aria-labelledby="home-groups-starred">
                  {capSideList(starredGroups, showAllGroups).map((g) => <HomeGroupRow key={g.id} group={g} starred />)}
                </ul>
                {starredGroups.length > SIDE_LIST_CAP && (
                  <div className="border-b border-line px-[18px] pb-2">
                    <SideListToggle total={starredGroups.length} expanded={showAllGroups} onToggle={() => setShowAllGroups((v) => !v)} controls="home-groups-list" headingId="home-groups-starred" />
                  </div>
                )}
              </>
            )}
            <div className="px-[18px] pt-3 pb-1"><SectionLabel id="home-groups-recent">Recent</SectionLabel></div>
            <ul aria-labelledby="home-groups-recent" className="[&>li:last-child]:border-b-0">
              {recentGroups.map((g) => <HomeGroupRow key={g.id} group={g} />)}
            </ul>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line px-[18px] py-2">
              <span className="text-xs text-fg-secondary">{groups.length} {groups.length === 1 ? "group" : "groups"} you can see</span>
              <Link to="/groups" className="inline-flex min-h-11 items-center gap-1 text-sm text-info underline underline-offset-2 hover:text-info-on-tint focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">
                Browse all groups
                <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </Link>
            </div>
          </>
        )}
      </section>

      {!stackedRail && attentionSection}
    </>
  );

  return (
    <div className="h-full bg-sunken flex flex-col">
      <Navbar user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} primaryAction={headerActions} />

      <main className="flex-1 relative overflow-y-auto max-sm:pb-24">
        <OverviewLayout heading={heading} aside={aside}>
          {/* The alert is always mounted and only its text changes: a region that mounts together
              with its text is not reliably announced (#1435, #1437). Empty, it is `sr-only`: still in
              the accessibility tree, out of the flow, so the column gap adds no blank band (#3024). */}
          <div className={loadFailed ? "flex flex-wrap items-center gap-3" : "sr-only"}>
            <p
              id="dashboard-load-error"
              role="alert"
              aria-atomic="true"
              className={loadError ? "text-sm text-danger" : "sr-only"}
              data-testid="dashboard-load-error"
            >
              {loadError}
            </p>
            {/* Retry sits beside the alert, never inside it, and stays mounted while retrying (#1772). */}
            {loadFailed && (
              <Button
                variant="quiet"
                buttonRef={retryButtonRef}
                onClick={handleRetry}
                aria-disabled={retrying || undefined}
                aria-describedby="dashboard-load-error"
                className="aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
              >
                {retrying ? "Retrying…" : "Retry"}
              </Button>
            )}
          </div>

          {/* Always mounted so a failed star or delete is announced (#1435). */}
          <p role="status" aria-live="assertive" aria-atomic="true" className={actionError ? "text-sm text-danger" : "sr-only"} data-testid="dashboard-action-error">{actionError}</p>

          {!isLoaded && skeleton}

          {isEmpty && (
            <OnboardingEmptyState
              name={firstName(user)}
              onCreateBoard={requestNewBoard}
              onJoinGroup={() => setJoiningGroup(true)}
              onImport={requestImport}
              disabledReason={demoMode ? DEMO_NEW_BOARD_REASON : null}
              importDisabledReason={demoMode ? DEMO_IMPORT_REASON : null}
            />
          )}

          {isLoaded && !isEmpty && tiles.length > 0 && (
            <section aria-labelledby="home-jump-heading">
              <CardHeading as="h2" id="home-jump-heading">Jump back in</CardHeading>
              <p className="mt-0.5 text-xs text-fg-secondary">Recently opened on this device</p>
              <ul className="relative mt-3 flex gap-3 overflow-x-auto sm:grid sm:grid-cols-3 sm:overflow-visible">
                {tiles.map(({ board: b, entry }) => (
                  <li key={b.id} className="min-w-[240px] sm:min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => navigate(`/boards/${b.id}`)}
                      className="w-full h-full text-left bg-surface border border-line rounded-[10px] p-3 hover:bg-surface-hover transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="min-w-0">
                          <span className="block break-words text-xs text-fg-tertiary">{b.group_name ?? entry.groupAncestors?.[0] ?? "Personal"}</span>
                          <span className="block break-words text-sm font-medium text-fg">{b.name}</span>
                        </span>
                        <BoardStatusPill board={b} />
                      </span>
                      <StageBar board={b} className="mt-2" inButton />
                      <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
                        <span className="tabular-nums">Cards {b.card_count}</span>
                        <SignalsText board={b} counts={liveCounts} skeletonWidth="w-24" />
                      </span>
                      <ProvenanceCaption board={b} separated className="mt-1 block text-fg-tertiary" />
                      {openedAgo(entry.openedAt) && (
                        <span className="mt-1 block text-xs text-fg-tertiary">Opened {openedAgo(entry.openedAt)}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* My cards (#3138): in the main column at every width, after Jump back in, so it never moves
              in the DOM across lg. Hidden on first run, where Home leads with onboarding, and while the
              page's own load has failed, so the page shows one error and one Retry. */}
          {isLoaded && !isEmpty && !loadFailed && (
            <>
              {/* Same cap as Needs attention (5, 3 below lg): all are short lists above All boards. */}
              <MyCardsSection timezone={user.timezone ?? ""} dateFormat={user.date_format} cap={attentionCap} />
              {/* The checks the user owns on anyone's card (#3497). Hidden when there are none. */}
              <MyChecksSection dateFormat={user.date_format} cap={attentionCap} />
            </>
          )}

          {stackedRail && attentionSection}

          {isLoaded && !isEmpty && (
            <section ref={allBoardsRef} tabIndex={-1} aria-labelledby="home-boards-heading" className="focus:outline-none">
              <CardHeading as="h2" id="home-boards-heading">All boards</CardHeading>
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter boards">
                <div className="flex flex-wrap gap-2 max-sm:hidden">
                  {FILTERS.map((f) => (
                    <FilterPill key={f.id} label={f.label} count={counts[f.id]} selected={filter === f.id} onClick={() => setFilter(f.id)} />
                  ))}
                </div>
                <div className="sm:hidden w-full">
                  <SelectDropdown<BoardFilter>
                    ariaLabel="Filter boards"
                    sheetLabel="Filter boards"
                    value={filter}
                    onChange={setFilter}
                    options={FILTERS.map((f) => ({ value: f.id, label: `${f.label} (${counts[f.id]})` }))}
                    phoneSheet
                    className="w-full [&>button]:w-full [&>button]:min-h-11"
                  />
                </div>
              </div>
              <p role="status" className="sr-only">{`${visibleBoards.length} ${visibleBoards.length === 1 ? "board" : "boards"} shown`}</p>
              <div className="mt-3">
                {visibleBoards.length === 0 ? (
                  // A failed load never reads as "no boards" (#487): the error and Retry say so.
                  loadFailed && boards.length === 0 ? null : <p data-testid="boards-empty" className="rounded-[10px] border border-line bg-canvas px-4 py-8 text-center text-sm text-fg-secondary">
                    {EMPTY_COPY[filter]}
                  </p>
                ) : (
                  <>
                    <ListWell as="ul">{visibleBoards.map((visibleBoard) => renderBoardRow(visibleBoard))}</ListWell>
                  </>
                )}
              </div>
            </section>
          )}
        </OverviewLayout>
      </main>

      {!isEmpty && (
        <button
          type="button"
          onClick={requestNewBoard}
          {...(demoMode ? { "aria-disabled": true, "aria-label": `New board. ${DEMO_NEW_BOARD_REASON}`, title: DEMO_NEW_BOARD_REASON } : {})}
          className={`sm:hidden fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-30 h-12 px-5 rounded-full bg-button-primary text-on-primary text-sm font-medium shadow-xl focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${demoMode ? "opacity-40 cursor-not-allowed" : "hover:bg-button-primary-hover"}`}
        >
          New board
        </button>
      )}

      {creatingBoard && (
        <CreateBoardModal
          onConfirm={handleCreateBoard}
          onCancel={() => setCreatingBoard(false)}
          user={user}
          hasNoBoards={isLoaded && !loadFailed && boards.length === 0}
        />
      )}

      {importingBoard && (
        <ImportBoardModal
          onImport={handleImportBoard}
          onImportGroup={handleImportGroup}
          onCancel={() => setImportingBoard(false)}
          dateFormat={user.date_format}
          onSwitchToTrello={() => {
            setImportingBoard(false);
            setTrelloImporting(true);
          }}
        />
      )}

      {trelloImporting && (
        <TrelloImportModal
          onCancel={() => setTrelloImporting(false)}
          onImported={(b) => {
            setTrelloImporting(false);
            shellAddBoard(b);
            // void: navigate() can return a Promise in React Router v7; fire-and-forget,
            // the board was already imported and there is nothing to roll back.
            void navigate(`/boards/${b.id}`);
          }}
        />
      )}

      {movingBoard && (
        <MoveBoardModal
          board={movingBoard}
          onMoved={(updated) => {
            setBoards((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
            setMovingBoard(null);
            void dropIfNoLongerReadable(updated);
          }}
          onClose={() => setMovingBoard(null)}
        />
      )}

      {showCreateGroup && (
        <CreateGroupModal
          onCreated={(g) => { setGroups((prev) => [g, ...prev]); shellAddGroup(g); }}
          onClose={() => setShowCreateGroup(false)}
          restoreFocusTo={() => newGroupButtonRef.current}
        />
      )}

      <ModalWrapper
        open={joiningGroup}
        onClose={() => setJoiningGroup(false)}
        title="Join a group"
        maxWidth="max-w-sm"
        labelId="join-group-title"
      >
        <p className="text-fg-tertiary text-sm mb-4">Paste the invite link or token you received.</p>
        <input
          type="text"
          value={joinToken}
          onChange={(e) => setJoinToken(e.target.value)}
          placeholder="https://…/join/abc123 or abc123"
          aria-label="Invite link or token"
          className="w-full bg-surface border border-line text-fg-secondary text-sm rounded px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted mb-4"
          autoFocus
          onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) handleJoinSubmit(); }}
        />
        <div className="flex gap-3 justify-end">
          <button onClick={() => setJoiningGroup(false)} className="text-fg-secondary text-sm hover:text-fg hover:bg-surface-hover px-3 py-1.5 max-sm:min-h-11 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Cancel</button>
          <button onClick={handleJoinSubmit} className="max-sm:min-h-11 bg-button-primary hover:bg-button-primary-hover text-on-primary text-sm font-medium px-4 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Join</button>
        </div>
      </ModalWrapper>

      {confirmDeleteId !== null && (() => {
        const board = boards.find((b) => b.id === confirmDeleteId);
        // Card.board cascades, so archived cards are deleted with the board
        // even though card_count (#693) leaves them out. Gate typed-name
        // confirmation on both counts so a board holding only archived cards
        // cannot be deleted with a single click (#1289).
        const activeCount = board?.card_count ?? 0;
        const archivedCount = board?.archived_card_count ?? 0;
        const hasCards = activeCount + archivedCount > 0;
        const nameMatches = deleteConfirmInput === board?.name;
        const canDelete = !hasCards || nameMatches;
        return (
          <ModalWrapper
            open={true}
            onClose={() => { setConfirmDeleteId(null); setDeleteConfirmInput(""); }}
            title="Delete board?"
            maxWidth="max-w-sm"
            labelId="delete-board-title"
            restoreFocusTo={focusAnchor}
          >
            <p className="text-fg-tertiary text-sm mb-1 break-words">
              <span className="text-fg font-medium">{board?.name}</span> and all its data, including archived cards, will be permanently deleted.
            </p>
            <p className="text-danger text-sm mb-4">This cannot be undone.</p>
            <BoardDeleteImpactNotice boardId={confirmDeleteId} />
            {hasCards && (
              <div className="mb-4">
                <p className="text-fg-tertiary text-xs mb-2">
                  This board has{" "}
                  {activeCount > 0 && (
                    <span className="text-fg font-medium">{activeCount} card{activeCount !== 1 ? "s" : ""}</span>
                  )}
                  {activeCount > 0 && archivedCount > 0 && " and "}
                  {archivedCount > 0 && (
                    <span className="text-fg font-medium">{archivedCount} archived card{archivedCount !== 1 ? "s" : ""}</span>
                  )}
                  . Type the board name to confirm deletion.
                </p>
                <input
                  type="text"
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder={`Type "${board?.name}" to confirm`}
                  aria-label={`Type "${board?.name}" to confirm deletion`}
                  className="w-full bg-surface border border-line text-fg-secondary text-sm rounded px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
                  autoFocus
                />
              </div>
            )}
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => { setConfirmDeleteId(null); setDeleteConfirmInput(""); }}
                className="text-fg-secondary text-sm hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDeleteBoard(confirmDeleteId)}
                disabled={!canDelete}
                className="bg-danger-bg hover:bg-danger-bg-hover disabled:opacity-40 disabled:cursor-not-allowed text-on-danger text-sm font-medium px-4 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-danger-emphasis"
              >
                Delete
              </button>
            </div>
          </ModalWrapper>
        );
      })()}
    </div>
  );
}

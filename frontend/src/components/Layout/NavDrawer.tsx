import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Board, User } from "../../types";
import { userDisplayName } from "../../types";
import { StatusDot } from "../Page";
import type { SidebarTreeNode } from "../../utils/groupTree";
import { buildSidebarTree } from "../../utils/groupTree";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { shouldIgnoreGlobalShortcut, shouldIgnoreShortcut } from "../../utils/keyboard";
import { useNavDrawer, useShellNavData } from "../../contexts/ShellNavContext";
import { useTheme } from "../../context/ThemeContext";
import type { ThemePreference } from "../../context/ThemeContext";
import { docsUrl } from "../../help/docsUrl";
import { helpTopicForPath } from "../../help/pageTopic";
import { boardTone, buildFlowIndex, OPEN_DRAWER_ACCOUNT_EVENT, DOWNSTREAM_PREVIEW, homeGroupName, stepIndentRem } from "./shellNavModel";
import { pairKey, useAddedNow, useFlowFocusRestore, useFlowsPoll } from "./useLiveDownstream";
import { ArrowTurnIcon, CloseIcon, ExternalIcon, FolderIcon, GearIcon, HelpIcon, HomeIcon, LogoTile, MonitorIcon, MoonIcon, ShieldIcon, SignOutIcon, SunIcon } from "./shellIcons";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";


const ROW_BASE = "flex items-center gap-2.5 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-3 py-1 rounded-md text-sm transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const ROW = `${ROW_BASE} min-h-9`;
const ROW_IDLE = "text-fg-secondary hover:bg-surface-hover hover:text-fg";
const ROW_ACTIVE = "bg-surface-active text-fg font-medium";
// #3126: the account menu's theme buttons, for the drawer's phone account section (same order and names).
const THEME_CHOICES: { value: ThemePreference; label: string; icon: ReactNode }[] = [
  { value: "dark", label: "Dark", icon: <MoonIcon /> },
  { value: "light", label: "Light", icon: <SunIcon /> },
  { value: "system", label: "System", icon: <MonitorIcon /> },
];

// Which boards' downstream lists are open, and which show all rows, on this
// device (#2643). Browser storage can be blocked or empty: the drawer then
// starts every list closed and remembers changes for this page only.
const DOWNSTREAM_PREF_KEY = "visiban.navDownstream";
type DownstreamPref = { open: number[]; all: number[] };
function readDownstreamPref(): DownstreamPref {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DOWNSTREAM_PREF_KEY) ?? "null");
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []);
    const obj = (parsed ?? {}) as Record<string, unknown>;
    return { open: ids(obj.open), all: ids(obj.all) };
  } catch {
    return { open: [], all: [] };
  }
}
function writeDownstreamPref(pref: DownstreamPref) {
  try {
    localStorage.setItem(DOWNSTREAM_PREF_KEY, JSON.stringify(pref));
  } catch {
    // Storage blocked (private window): the state lasts until reload.
  }
}
const toggleId = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function countBoards(node: SidebarTreeNode): number {
  return node.boards.length + node.children.reduce((n, c) => n + countBoards(c), 0);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = `nav-drawer-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="py-2">
      <h2 id={id} className="px-3 pb-1 text-xs font-medium uppercase tracking-wide text-fg-tertiary">{title}</h2>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  );
}

function SkeletonRows() {
  return (
    <div data-testid="nav-drawer-skeleton" aria-hidden="true" className="flex flex-col gap-2 px-3 py-3">
      {[0, 1, 2, 3].map((i) => <div key={i} className="h-5 rounded bg-surface-active animate-pulse motion-reduce:animate-none" />)}
    </div>
  );
}

/**
 * The navigation drawer (#2473): a modal dialog opened from the header's menu
 * button or `[`, never a persistent sidebar (the owner's call, 2026-11-21,
 * reversing #106). Mounted only while open; focus moves in on open and goes
 * back to the menu button on close. The backdrop takes clicks but is hidden
 * from assistive tech; Escape and the X are the keyboard ways out.
 */
export default function NavDrawer({ user, onLogout }: { user: User; onLogout?: () => void }) {
  const singleKeys = useSingleKeyShortcuts();
  const drawer = useNavDrawer();
  const { loading, groups, boards, starredBoards, flows, flowsStatus, flowsFromPoll, reloadFlows } = useShellNavData();
  const { pathname } = useLocation();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const open = !!drawer?.open;

  // Opened with `[` from the page body, the trap has no opener: fall back to the menu button.
  useFocusTrap(panelRef, open, () => drawer?.menuButtonRef.current ?? null);
  // #3126: G then U on a phone board page (no account menu in that header) opens the drawer at its account section.
  const accountRef = useRef<HTMLLIElement>(null);
  const focusAccount = useRef(false);
  useEffect(() => {
    const onOpenAccount = () => {
      // Already open: the [open] effect will not run again, so focus the account section now.
      if (drawer?.open) { accountRef.current?.querySelector<HTMLElement>("a, button")?.focus(); return; }
      focusAccount.current = true;
      drawer?.setOpen(true);
    };
    window.addEventListener(OPEN_DRAWER_ACCOUNT_EVENT, onOpenAccount);
    return () => window.removeEventListener(OPEN_DRAWER_ACCOUNT_EVENT, onOpenAccount);
  }, [drawer]);
  useEffect(() => {
    if (!open) return;
    const account = focusAccount.current ? accountRef.current?.querySelector<HTMLElement>("a, button") : null;
    focusAccount.current = false;
    (account ?? closeRef.current)?.focus();
  }, [open]);
  const { preference, setPreference } = useTheme();

  // Focus goes back to the menu button after the drawer (and its focus trap)
  // unmounts; focusing it before then would be pulled back into the trap.
  const refocusMenu = useRef(false);
  const close = () => {
    refocusMenu.current = true;
    drawer?.setOpen(false);
  };
  useEffect(() => {
    if (!open && refocusMenu.current) {
      refocusMenu.current = false;
      drawer?.menuButtonRef.current?.focus();
    }
  });

  // `[` toggles the drawer on every signed-in page (the shell mounts this
  // component always). Typing contexts are ignored through the same helper
  // as `?` and `g u`.
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "[" || e.metaKey || e.ctrlKey || e.altKey || singleKeyShortcutBlocked(e)) return;
      // Opening uses the same guard as `?` and `g u`: never from a typing
      // context, an open popover (FilterPanel, the board overflow menu), or over
      // another modal. Closing only skips typing contexts, because the open
      // drawer is itself aria-modal and the shared guard would always refuse.
      if (drawer.open ? shouldIgnoreShortcut(e.target) : shouldIgnoreGlobalShortcut(e.target)) return;
      e.preventDefault();
      if (drawer.open) {
        refocusMenu.current = true;
        drawer.setOpen(false);
      } else {
        drawer.setOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer]);

  // Upstream -> downstream (#2643). Links change on other boards, so the
  // pairs are refetched each time the drawer opens and polled while it stays
  // open (#2853); until they land, the
  // drawer renders without toggles; on first load they appear (and feeding
  // boards gain a row under their group). A reload keeps the last pairs, so
  // later opens do not shift.
  const flowIndex = useMemo(() => buildFlowIndex(flows, boards), [flows, boards]);
  const [pref, setPref] = useState(readDownstreamPref);
  const updatePref = (next: DownstreamPref) => {
    setPref(next);
    writeDownstreamPref(next);
  };
  useEffect(() => {
    if (!open) return;
    reloadFlows?.();
    return () => reloadFlows?.("closed");
  }, [open, reloadFlows]);
  useFlowsPoll(open, reloadFlows);
  const addedNow = useAddedNow(open, flowIndex.down, !!flowsFromPoll);
  const focusTracking = useFlowFocusRestore(open, panelRef, closeRef);
  const [slowFlows, setSlowFlows] = useState(false);
  useEffect(() => {
    setSlowFlows(false);
    if (!open || flowsStatus !== "loading") return;
    const timer = setTimeout(() => setSlowFlows(true), 2000);
    return () => clearTimeout(timer);
  }, [open, flowsStatus]);

  useEscapeStack(() => {
    if (!open) return false;
    close();
  }, 20);

  // Close on navigation: a drawer link took the user somewhere.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    drawer?.setOpen(false);
  // drawer identity changes with its open state; only the route matters here.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above
  }, [pathname]);

  if (!drawer || !open) return null;

  const groupIds = new Set(groups.map((g) => g.id));
  // A board whose group the user can't see (direct board membership only) is listed as personal.
  const personalBoards = boards.filter((b) => b.group === null || !groupIds.has(b.group));
  const tree = buildSidebarTree(groups, boards);

  const boardLink = (b: Board, flowRow = false) => {
    const href = `/boards/${b.id}`;
    const current = pathname === href;
    return (
      <li key={b.id} data-flow-row={flowRow ? b.id : undefined}>
        <Link to={href} data-flow-link={flowRow ? b.id : undefined} aria-current={current ? "page" : undefined} className={`${ROW} ${current ? ROW_ACTIVE : ROW_IDLE}`}>
          <StatusDot tone={boardTone(b)} />
          <span className="min-w-0 flex-1 break-words">{b.name}</span>
        </Link>
      </li>
    );
  };

  // A board row with its downstream toggle and list (#2643). The toggle is a
  // separate button after the link (Tab reaches the link, then the toggle),
  // shown only with a count of at least one visible downstream board.
  const flowBoardRow = (b: Board, depth: number) => {
    const downs = flowIndex.down.get(b.id) ?? [];
    if (downs.length === 0) return boardLink(b, true);
    const href = `/boards/${b.id}`;
    const current = pathname === href;
    const listId = `nav-downstream-${b.id}`;
    const expanded = pref.open.includes(b.id);
    const showAll = pref.all.includes(b.id);
    const shown = showAll ? downs : downs.slice(0, DOWNSTREAM_PREVIEW);
    const indent = 0.75 + stepIndentRem(depth);
    const ownHome = homeGroupName(b, groups);
    return (
      <li key={b.id} data-flow-row={b.id}>
        <div className="flex items-center gap-1">
          <Link
            to={href}
            data-flow-link={b.id}
            aria-current={current ? "page" : undefined}
            className={`${ROW} flex-1 min-w-0 ${current ? ROW_ACTIVE : ROW_IDLE}`}
            style={depth > 0 ? { paddingLeft: `${indent}rem` } : undefined}
          >
            <StatusDot tone={boardTone(b)} />
            <span className="min-w-0 flex-1 break-words">{b.name}</span>
          </Link>
          <button
            type="button"
            data-flow-toggle={b.id}
            aria-expanded={expanded}
            aria-controls={listId}
            aria-label={`${plural(downs.length, "downstream board", "downstream boards")} of ${b.name}`}
            onClick={() => updatePref({ ...pref, open: toggleId(pref.open, b.id) })}
            className={`shrink-0 inline-flex items-center justify-center gap-1 h-7 min-w-10 px-1.5 max-sm:h-11 max-sm:w-[52px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 rounded-md border text-xs tabular-nums transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
              expanded ? "border-primary-soft bg-primary/15 text-info-on-tint" : "border-line-strong bg-surface text-fg-secondary hover:bg-surface-hover hover:text-fg"
            }`}
            data-testid={`nav-downstream-toggle-${b.id}`}
          >
            <ArrowTurnIcon className="w-3.5 h-3.5" />
            {downs.length}
          </button>
        </div>
        {expanded && (
          <div style={{ paddingLeft: `${indent - 0.25}rem` }}>
            <p aria-hidden="true" className="pl-3 pt-1 pb-0.5 text-xs text-fg-tertiary">
              Feeds {plural(downs.length, "board", "boards")}, from card links
            </p>
            <ul id={listId} aria-label={`Downstream of ${b.name}`} className="ml-2 pl-1 border-l border-dashed border-line-strong flex flex-col gap-0.5">
              {shown.map((d) => {
                const home = homeGroupName(d, groups);
                const dHref = `/boards/${d.id}`;
                const isNew = addedNow.has(pairKey(b.id, d.id));
                return (
                  <li key={d.id}>
                    <Link
                      to={dHref}
                      aria-current={pathname === dHref ? "page" : undefined}
                      className={`group ${ROW_BASE} min-h-[34px] [@media(pointer:coarse)]:min-h-11 gap-2 ${pathname === dHref ? ROW_ACTIVE : ROW_IDLE}${isNew ? " animate-row-slide-in motion-reduce:animate-none" : ""}`}
                    >
                      <ArrowTurnIcon className="w-3.5 h-3.5 text-fg-tertiary" />
                      <span className="min-w-[8ch] break-words">{d.name}</span>
                      {/* "Added now" takes the home group's place for 10s; the name keeps the group (#2853). */}
                      {isNew && (
                        <>
                          <span className="sr-only">, </span>
                          <span className={`ml-auto shrink-0 text-xs ${pathname === dHref ? "text-fg" : "text-info group-hover:text-info-on-tint"}`}>Added now</span>
                          {home !== ownHome && <span className="sr-only">, in {home}</span>}
                        </>
                      )}
                      {!isNew && home !== ownHome && (
                        <>
                          <span className="sr-only">, in </span>
                          <span className={`ml-auto min-w-[6ch] max-w-[84px] shrink-[999] break-words text-xs ${pathname === dHref ? "text-fg-secondary" : "text-fg-tertiary group-hover:text-fg-secondary"}`}>{home}</span>
                        </>
                      )}
                      {/* After the visible text, not an aria-label (WCAG 2.5.3, axe label-content-name-mismatch). */}
                      <span className="sr-only">, downstream of {b.name}</span>
                    </Link>
                  </li>
                );
              })}
              {downs.length > DOWNSTREAM_PREVIEW && (
                <li>
                  {/* Stays mounted, switching label, so focus never drops (#2487 rule). */}
                  <button
                    type="button"
                    aria-expanded={showAll}
                    aria-controls={listId}
                    onClick={() => updatePref({ ...pref, all: toggleId(pref.all, b.id) })}
                    aria-label={showAll ? `Show fewer downstream boards of ${b.name}` : `Show all ${downs.length} downstream boards of ${b.name}`}
                    className={`${ROW_BASE} min-h-[34px] [@media(pointer:coarse)]:min-h-11 w-full text-left text-fg-secondary hover:bg-surface-hover hover:text-fg`}
                  >
                    {showAll ? "Show fewer" : `Show all ${downs.length}`}
                  </button>
                </li>
              )}
            </ul>
          </div>
        )}
      </li>
    );
  };

  // In Groups the drawer lists groups, not their boards; a board that feeds
  // others is listed under its group so it has a row for its toggle (#2643).
  // With no links nothing is added, so the drawer renders as before.
  const upstreamIn = (node: SidebarTreeNode) => node.boards.filter((b) => (flowIndex.down.get(b.id)?.length ?? 0) > 0);

  const groupRows = (nodes: SidebarTreeNode[], depth: number): ReactNode[] =>
    nodes.flatMap((node) => {
      const href = `/groups/${node.group.id}`;
      const current = pathname === href;
      return [
        <li key={node.group.id}>
          <Link
            to={href}
            data-nav-group={node.group.id}
            aria-current={current ? "page" : undefined}
            className={`group ${ROW} ${current ? ROW_ACTIVE : ROW_IDLE}`}
            style={depth > 0 ? { paddingLeft: `${0.75 + stepIndentRem(depth)}rem` } : undefined}
          >
            <FolderIcon className="w-4 h-4 text-fg-tertiary" />
            <span className="min-w-0 flex-1 break-words">{node.group.name}</span>
            <span className="sr-only">, group, </span>
            <span className={`text-xs tabular-nums ${current ? "text-fg-secondary" : "text-fg-tertiary group-hover:text-fg-secondary"}`}>
              {countBoards(node)}<span className="sr-only">{countBoards(node) === 1 ? " board" : " boards"}</span>
            </span>
          </Link>
          {upstreamIn(node).length > 0 && (
            <ul data-flow-group={node.group.id} aria-label={`Boards in ${node.group.name} that feed other boards`} className="flex flex-col gap-0.5 pt-0.5">
              {upstreamIn(node).map((b) => flowBoardRow(b, depth + 1))}
            </ul>
          )}
        </li>,
        ...groupRows(node.children, depth + 1),
      ];
    });

  return (
    <>
      <div className="fixed inset-0 z-40 bg-backdrop/60" aria-hidden="true" onClick={close} data-testid="nav-drawer-backdrop" />
      <div
        ref={panelRef}
        {...focusTracking}
        role="dialog"
        aria-modal="true"
        aria-label="Main navigation"
        className="fixed inset-y-0 left-0 z-50 w-[300px] max-w-[calc(100vw-2rem)] bg-sunken border-r border-line shadow-xl flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
      >
        <div className="flex items-center gap-2.5 h-14 px-3 border-b border-line shrink-0">
          <LogoTile />
          <span className="flex-1 text-sm font-semibold text-fg">Visiban</span>
          <button
            ref={closeRef}
            type="button"
            onClick={close}
            aria-label="Close navigation"
            title="Close navigation"
            className="inline-flex items-center justify-center w-9 h-9 max-sm:w-11 max-sm:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 rounded-md text-fg-tertiary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            <CloseIcon />
          </button>
        </div>
        <nav aria-label="Main" className="flex-1 relative overflow-y-auto px-2 py-2">
          <ul className="flex flex-col gap-0.5 pb-1">
            <li>
              <Link to="/" aria-current={pathname === "/" ? "page" : undefined} className={`${ROW} ${pathname === "/" ? ROW_ACTIVE : ROW_IDLE}`}>
                <HomeIcon className="w-4 h-4 text-fg-tertiary" />
                <span className="flex-1">Home</span>
              </Link>
            </li>
            <li>
              <Link to="/groups" aria-current={pathname === "/groups" ? "page" : undefined} className={`${ROW} ${pathname === "/groups" ? ROW_ACTIVE : ROW_IDLE}`}>
                <FolderIcon className="w-4 h-4 text-fg-tertiary" />
                <span className="flex-1">All groups</span>
              </Link>
            </li>
          </ul>
          {loading ? (
            <SkeletonRows />
          ) : (
            <>
              {starredBoards.length > 0 && <Section title="Starred">{starredBoards.map((starredBoard) => boardLink(starredBoard))}</Section>}
              {tree.length > 0 && <Section title="Groups">{groupRows(tree, 0)}</Section>}
              {flowsStatus === "failed" && (
                <div className="flex items-center gap-2 px-3 py-2 text-xs text-fg-secondary">
                  <span className="flex-1">Downstream boards didn&rsquo;t load. Everything else works.</span>
                  <button
                    type="button"
                    onClick={() => reloadFlows?.(true)}
                    className="inline-flex items-center h-7 max-sm:h-11 [@media(pointer:coarse)]:h-11 px-2 rounded border border-line-strong bg-surface text-fg font-medium transition hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                  >
                    Retry
                  </button>
                </div>
              )}
              {/* Always mounted so the text is announced when it appears. */}
              <p role="status" className={flowsStatus === "loading" && slowFlows ? "px-3 py-2 text-xs text-fg-muted" : "sr-only"}>
                {flowsStatus === "loading" && slowFlows ? "Loading downstream boards…" : ""}
              </p>
              {personalBoards.length > 0 && <Section title="Personal boards">{personalBoards.map((personalBoard) => flowBoardRow(personalBoard, 0))}</Section>}
            </>
          )}
        </nav>
        <div className="border-t border-line px-2 py-2 shrink-0">
          <ul className="flex flex-col gap-0.5">
            {user.is_site_admin && (
              <li>
                <Link to="/admin" aria-current={pathname === "/admin" ? "page" : undefined} className={`${ROW} ${pathname === "/admin" ? ROW_ACTIVE : ROW_IDLE}`}>
                  <ShieldIcon className="w-4 h-4 text-fg-tertiary" />
                  <span className="flex-1">Site admin</span>
                </Link>
              </li>
            )}
            <li>
              <Link to="/settings" aria-current={pathname === "/settings" ? "page" : undefined} className={`${ROW} ${pathname === "/settings" ? ROW_ACTIVE : ROW_IDLE}`}>
                <GearIcon className="w-4 h-4 text-fg-tertiary" />
                <span className="flex-1">Settings</span>
              </Link>
            </li>
            {/* #3126 (epic #3121 decision 2): below 640px the account menu lives here, not in the board header. */}
            {onLogout && (
              // Everything the account menu holds that a phone can use: Help & docs, Theme and Sign out (Settings
              // and Site admin are the rows above; Keyboard shortcuts is left out, a phone has no keyboard).
              <li ref={accountRef} className="sm:hidden" data-testid="drawer-account">
                <p className="px-3 pt-2 pb-1 text-xs text-fg-tertiary break-words">Signed in as {userDisplayName(user) || user.username}</p>
                <a href={docsUrl(helpTopicForPath(pathname))} target="_blank" rel="noopener noreferrer" className={`${ROW} ${ROW_IDLE}`}>
                  <HelpIcon className="w-4 h-4 text-fg-tertiary" />
                  <span className="flex-1">Help &amp; docs</span>
                  <ExternalIcon className="w-3.5 h-3.5 text-fg-tertiary" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
                <div role="group" aria-label="Theme" data-testid="drawer-theme" className="flex items-center gap-2 px-3 min-h-11">
                  <span aria-hidden="true" className="flex-1 text-sm text-fg-secondary">Theme</span>
                  {THEME_CHOICES.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      aria-label={t.label}
                      aria-pressed={preference === t.value}
                      onClick={() => setPreference(t.value)}
                      className={`min-h-11 min-w-11 inline-flex items-center justify-center rounded-md transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${preference === t.value ? "bg-surface-active text-fg ring-1 ring-inset ring-line-emphasis" : "text-fg-tertiary hover:bg-surface-hover hover:text-fg"}`}
                    >
                      {t.icon}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => { drawer?.setOpen(false); onLogout(); }} className={`${ROW} ${ROW_IDLE} w-full text-left`}>
                  <SignOutIcon className="w-4 h-4 text-fg-tertiary" />
                  <span className="flex-1">Sign out</span>
                </button>
              </li>
            )}
          </ul>
          {/* No keyboard hint on a phone (#3126, as the sheets). */}
          {singleKeys && (
            <p className="px-3 pt-2 text-xs text-fg-tertiary max-sm:hidden">
              Press <kbd className="font-mono px-1 rounded border border-line-strong bg-surface">[</kbd> to toggle this drawer
            </p>
          )}
        </div>
      </div>
    </>
  );
}


import React, { useState, useEffect, useLayoutEffect, useRef, useId } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { User, Notification } from "../../types";
import { listNotifications, getUnreadCount, markAllRead, markRead } from "../../api/notifications";
import UserMenu from "./UserMenu";
import { formatShortcut } from "../../utils/platform";
import { useNavbarSearchLabel } from "../../hooks/useNavbarSearchLabel";
import { DEMO_MARK_READ_REASON } from "../../constants/demoCopy";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";
import ClippedName from "../Common/ClippedName";
import { useNavDrawer } from "../../contexts/ShellNavContext";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { OPEN_DRAWER_ACCOUNT_EVENT } from "./shellNavModel";
import { shouldIgnoreGlobalShortcut } from "../../utils/keyboard";
import { buttonClasses } from "../Page/buttonClasses";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { LogoTile, MenuIcon, SearchIcon } from "./shellIcons";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../../utils/singleKeyShortcuts";

interface BreadcrumbItem {
  label: string;
  href?: string;
  suffix?: React.ReactNode;
  render?: React.ReactNode;
}

interface Props {
  user: User;
  breadcrumb?: BreadcrumbItem[];
  /** The page has no board loaded (e.g. Unavailable on a board URL): search copy never promises cards. */
  searchBoardsOnly?: boolean;
  onLogout: () => void;
  onUserUpdated: (user: User) => void;
  /** The page's one primary action (for example New board), placed before notifications. */
  primaryAction?: React.ReactNode;
  /**
   * #3122 — the board header's own controls (Live, Activity, Board actions ⋮), drawn right after the board name,
   * star and health, before the centered search. Passing it also switches the search to the board widths: full
   * at 1180px and up, at most 240px from 900px, an icon below 900px.
   */
  afterBreadcrumb?: React.ReactNode;
  /**
   * #3126 — on a phone board page (with `afterBreadcrumb`), the empty slots BoardView portals Live and Activity into,
   * drawn on the header's second line around Notifications so the DOM order is the drawn order.
   */
  phoneHeaderSlots?: { live: React.ReactNode; activity: React.ReactNode };
  /** The root crumb's label; the board header reads "Boards /" (#3122). Defaults to "Home". */
  rootCrumbLabel?: string;
}

export default function Navbar({ user, breadcrumb, onLogout, primaryAction, searchBoardsOnly, afterBreadcrumb, phoneHeaderSlots, rootCrumbLabel = "Home" }: Props) {
  const singleKeys = useSingleKeyShortcuts();
  // Hosted demo (#1193): mark-read is not on DEMO_ALLOWED_WRITES.
  const demoMode = useInstanceFlags().demo_mode;
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [showBell, setShowBell] = useState(false);
  // A failed fetch must never read as "No notifications" (#3380).
  const [bellLoad, setBellLoad] = useState<"loading" | "error" | "ready">("loading");
  // #3448: a live region announces only text set after it is mounted. This sr-only region is mounted with the bell
  // (empty), and the loading line is written into it a tick after the panel opens, so the first open is announced.
  const [loadingAnnounce, setLoadingAnnounce] = useState("");
  const bellLoadGen = useRef(0);
  const bellButtonRef = useRef<HTMLButtonElement>(null);
  const bellPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!(showBell && bellLoad === "loading" && notifications.length === 0)) { setLoadingAnnounce(""); return; }
    const t = setTimeout(() => setLoadingAnnounce("Loading notifications…"), 50);
    return () => clearTimeout(t);
  }, [showBell, bellLoad, notifications.length]);
  useDropdownEscape(showBell, () => setShowBell(false), bellButtonRef);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const searchLabel = useNavbarSearchLabel(searchBoardsOnly);
  // #3126: on a phone a board page draws the two-line header, with no account menu (it is in the drawer).
  // A board page (`afterBreadcrumb` is the slot BoardView fills) uses the board scope, below 600px, so the header
  // flips at the same width as the toolbar and BoardView's `phoneSplit`; other pages keep the app scope (640px).
  // Every phone class on the header's parts follows the same split: with `afterBreadcrumb` they use `max-[599px]:`,
  // otherwise `max-sm:` (BoardSwitcher, in the board crumb, is board scope too), so at 600-639px a board page's
  // one-row header carries no phone styling (#3253).
  const boardPhone = useIsPhoneViewport("board");
  const phoneBoard = !!afterBreadcrumb && boardPhone;
  const phoneBoardRef = useRef(phoneBoard);
  phoneBoardRef.current = phoneBoard;
  // The phone board header has no account menu, so it closes here rather than reopening on the way back (#3630).
  useEffect(() => { if (phoneBoard) setUserMenuOpen(false); }, [phoneBoard]);
  const bellPanelId = useId();
  // The header carries the drawer's menu button (#2473); the shell shows its
  // fallback bar only while no header is registered.
  const drawer = useNavDrawer();
  const registerHeader = drawer?.registerHeader;
  // Layout effect: the shell hides its fallback bar before the first paint, never showing two menu buttons.
  useLayoutEffect(() => registerHeader?.(), [registerHeader]);

  // Poll the unread count every 30 s. Real-time push via UserConsumer is
  // deferred to 1.1 — the polling interval is intentional until then.
  useEffect(() => {
    const fetchCount = () => getUnreadCount().then(setUnreadCount).catch(() => {});
    // fetchCount's own .catch() above already swallows the rejection, so the
    // returned promise can never reject — safe to fire without awaiting.
    void fetchCount();
    // #3377: a hidden tab skips its tick, and one fetch on the way back
    // brings the count up to date without waiting for the next interval.
    const interval = setInterval(() => { if (!document.hidden) void fetchCount(); }, 30_000);
    const onVisibility = () => { if (!document.hidden) void fetchCount(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const loadNotifications = async () => {
    const gen = ++bellLoadGen.current;
    setBellLoad("loading");
    try {
      const data = await listNotifications();
      if (gen !== bellLoadGen.current) return;
      // #2081: the server leaves out (and marks read) rows whose board the
      // reader can no longer open, and annotates the rest `target_available:
      // true`, so it never emits `false` today. This client filter only guards
      // against a future server that lists such rows; it hides them, with no
      // tag. Only an explicit false hides: a server older than 1.3 omits the
      // field.
      setNotifications(data.filter((n) => n.target_available !== false));
      setBellLoad("ready");
    } catch {
      if (gen === bellLoadGen.current) setBellLoad("error");
    }
  };

  const openBell = () => {
    setShowBell((v) => !v);
    if (!showBell) void loadNotifications();
  };

  const retryNotifications = () => {
    // Retry unmounts while the request runs: keep focus inside the popover.
    bellPanelRef.current?.focus();
    void loadNotifications();
  };

  const handleMarkAll = async () => {
    if (demoMode) return;
    await markAllRead();
    setNotifications([]);
    setUnreadCount(0);
  };

  const handleClickNotification = async (n: Notification) => {
    // Hosted demo (#1193): clicking a notification is primarily a navigation
    // action — the visitor asked to see the related card, not to manage read
    // state — so the row itself stays a live link rather than becoming
    // aria-disabled, which would also block the one way into the card from
    // here. Marking it read is a background side effect of that click, not a
    // control the visitor reached for; DEMO_ALLOWED_WRITES refuses it either
    // way, so skip the request rather than let it 403 into the fallback
    // toast for something the visitor never asked to save. See the Mark all
    // read button below for the one explicit, standalone control here.
    if (!n.read && !demoMode) {
      await markRead([n.id]);
      setNotifications((prev) => prev.filter((x) => x.id !== n.id));
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    setShowBell(false);
    if (n.board_id) {
      // #863: a webhook_disabled notice opens the board's Webhooks settings.
      // The link names no subscription; the tab focuses the first Stopped row.
      // #3033: the needs-reassignment notice opens the queue filtered to its board.
      const url = n.action_type === "webhook_disabled"
        ? `/boards/${n.board_id}?settings=webhooks`
        : n.action_type === "needs_reassignment"
        ? `/needs-reassignment?board=${n.board_id}`
        : n.card_id
          // Only a mention recorded as coming from a comment opens the Comments and history tab (#2203).
          // A description mention, or one from before the source was recorded, stays on the
          // default tab. Same rule as the email link (notifications_email.card_link).
          ? `/boards/${n.board_id}?card=${n.card_id}${
              n.action_type === "mentioned" && n.mention_source === "comment" ? "&tab=comments" : ""
            }`
          : `/boards/${n.board_id}`;
      // Fire-and-forget: the declarative router resolves navigate() synchronously,
      // and any failure is handled by its own error boundary.
      void navigate(url);
    }
  };

  // Close on outside click
  useEffect(() => {
    if (!showBell) return;
    const handler = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setShowBell(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showBell]);

  // `g u` chord shortcut — opens the user menu (on a phone board page, the drawer's account section).
  // `g` primes the chord for 1 s; `u` commits. Typing contexts are ignored by
  // the same helper as `[` and `?` (#2473).
  useEffect(() => {
    let primedAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || singleKeyShortcutBlocked(e)) return;
      if (shouldIgnoreGlobalShortcut(e.target)) return;
      if (e.key === "g") {
        primedAt = Date.now();
        return;
      }
      if (e.key === "u" && primedAt && Date.now() - primedAt < 1000) {
        e.preventDefault();
        primedAt = 0;
        // A phone board page has no account menu in its header (#3126): open the drawer at its account section.
        if (phoneBoardRef.current) window.dispatchEvent(new CustomEvent(OPEN_DRAWER_ACCOUNT_EVENT));
        else setUserMenuOpen((v) => (v ? v : true));
        return;
      }
      primedAt = 0;
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const relativeTime = (iso: string) => {
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  };

  const crumbs: BreadcrumbItem[] = breadcrumb && breadcrumb.length > 0
    ? [{ label: rootCrumbLabel, href: "/" }, ...breadcrumb]
    : [{ label: "Home" }];

  const menuButton = (
drawer && (
          <button
            ref={drawer.menuButtonRef}
            data-focus-key="nav-menu"
            data-focus-fallback={phoneBoard ? "account-menu" : undefined}
            type="button"
            onClick={drawer.toggle}
            aria-label="Open navigation"
            aria-expanded={drawer.open}
            aria-keyshortcuts={singleKeys ? "[" : undefined}
            title={singleKeys ? "Menu  [" : "Menu"}
            className={`${phoneBoard ? "-ml-2 " : ""}inline-flex items-center gap-1.5 h-9 ${afterBreadcrumb ? "max-[599px]:h-11 max-[599px]:min-w-11" : "max-sm:h-11 max-sm:min-w-11"} [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 px-1.5 shrink-0 rounded-md border border-line-strong ${afterBreadcrumb ? "max-[599px]:border-transparent" : "max-sm:border-transparent"} text-fg-tertiary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis justify-center`}
          >
            <MenuIcon />
            <LogoTile className={`w-[26px] h-[26px] ${afterBreadcrumb ? "max-[599px]:hidden" : "max-sm:hidden"}`} />
          </button>
        )
  );
  const breadcrumbNav = (
        <nav aria-label="Breadcrumb" className={`flex items-center min-w-0 ${phoneBoard ? "flex-1" : afterBreadcrumb ? "" : "max-sm:flex-1"}`}>
          {crumbs.map((item, i) => {
            const isLast = i === crumbs.length - 1;
            // Phones (and a board header below 900px, #3122) show only the last crumb, so its star and health controls always fit
            // beside it and the name, not the controls, gives way (#2333). No clip on the nav:
            // it would cut the focus rings off every crumb control.
            // On a coarse pointer the short Home crumb never shrinks (its min-w-11 floor would
            // otherwise run under the next crumb); the longer group and board crumbs truncate (#3043).
            const body = item.render ? (
              item.render
            ) : item.href && !isLast ? (
              <ClippedName name={item.label} interactive>
                <Link
                  to={item.href}
                  className="text-sm text-fg-tertiary hover:text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded transition max-w-[12rem] truncate max-sm:inline-block max-sm:leading-[2.75rem] [@media(pointer:coarse)]:inline-block [@media(pointer:coarse)]:leading-[2.75rem] [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:text-center"
                >
                  {item.label}
                </Link>
              </ClippedName>
            ) : (
              <ClippedName name={item.label}>
                <span
                  className="text-sm text-fg font-semibold max-w-[18rem] truncate block"
                  aria-current={isLast ? "page" : undefined}
                >
                  {item.label}
                </span>
              </ClippedName>
            );
            return (
              <span key={i} className={`flex items-center ${isLast && phoneBoard ? "flex-1 " : ""}${i > 0 && !isLast && afterBreadcrumb ? "min-w-16 shrink-[100]" : "min-w-0"}${isLast ? "" : afterBreadcrumb ? " max-[899px]:hidden" : " max-sm:hidden"}${i === 0 && !isLast ? " [@media(pointer:coarse)]:shrink-0" : ""}`}>
                {i > 0 && <span className={`text-fg-faint mx-1.5 select-none ${afterBreadcrumb ? "max-[599px]:hidden" : "max-sm:hidden"}`} aria-hidden="true">/</span>}
                {/* The last crumb is the page's only h1 (#2473). */}
                {isLast ? <h1 className={`min-w-0 flex items-center text-sm${phoneBoard ? " flex-1 text-base" : ""}`}>{body}</h1> : body}
                {/* A phone board header draws the suffix (star, health) at the start of line 2 instead. */}
                {item.suffix && !(isLast && phoneBoard) && <span className={`flex items-center ${afterBreadcrumb ? "shrink-0" : "max-sm:shrink-0"}`}>{item.suffix}</span>}
              </span>
            );
          })}
        </nav>
  );
  const searchBox = (
        <div className={`flex-1 flex justify-center min-w-0 ${afterBreadcrumb ? "max-[599px]:flex-none" : "max-sm:flex-none"} [@media(pointer:coarse)]:min-w-12`}>
          {/* Global search entry (#852, #869). Dispatches visiban:open-palette
              which GlobalCommandPalette at the shell / board-page level
              listens for. The placeholder adapts per surface (see
              useNavbarSearchLabel) so the copy matches what the palette can
              actually do there. */}
          <button
            type="button"
            data-focus-key="search"
            onClick={() => window.dispatchEvent(new CustomEvent("visiban:open-palette"))}
            aria-label={searchLabel.ariaLabel}
            title={searchLabel.title}
            className={`flex items-center gap-2 px-3 text-sm text-fg-tertiary bg-surface border border-line-strong hover:border-line-emphasis rounded-md transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis h-[38px] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 w-full max-w-md justify-between ${afterBreadcrumb ? "max-[599px]:w-11 max-[599px]:h-11 max-[599px]:px-0 max-[599px]:justify-center max-[599px]:border-transparent max-[599px]:bg-transparent" : "max-sm:w-11 max-sm:h-11 max-sm:px-0 max-sm:justify-center max-sm:border-transparent max-sm:bg-transparent"}${afterBreadcrumb ? " min-[900px]:max-[1179px]:max-w-[240px] max-[899px]:w-11 max-[899px]:px-0 max-[899px]:justify-center" : ""}`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <SearchIcon />
              <span className={`max-sm:hidden truncate${afterBreadcrumb ? " max-[1179px]:hidden" : ""}`}>{searchLabel.placeholder}</span>
              {/* Board header at 900-1179px (#3122): the trigger is at most 240px and reads "Search". The aria-label
                  starts with "Search", so the visible text stays inside the accessible name (#2467). */}
              {afterBreadcrumb && <span aria-hidden="true" className="hidden min-[900px]:max-[1179px]:inline">Search</span>}
            </span>
            {/* The space keeps the placeholder and shortcut as separate words in the button's text, which the aria-label must contain (#2467). */}
            {" "}
            <kbd aria-hidden="true" className={`max-sm:hidden [@media(pointer:coarse)]:hidden text-xs font-mono px-1.5 rounded border border-line-strong bg-sunken text-fg-muted${afterBreadcrumb ? " max-[1179px]:hidden" : ""}`}>{formatShortcut({ mod: true, key: "K" })}</kbd>
          </button>
        </div>
  );
  const bell = (
          <div
            ref={bellRef}
            // Tabbing out closes the popover (#3380). A null relatedTarget (a click on nothing focusable)
            // is left to the outside-mousedown handler.
            onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setShowBell(false); }}
            className={`relative ${afterBreadcrumb ? "max-[599px]:static" : "max-sm:static"}`}
          >
            <button
              ref={bellButtonRef}
              type="button"
              onClick={openBell}
              aria-haspopup="dialog"
              aria-expanded={showBell}
              aria-controls={showBell ? bellPanelId : undefined}
              // The header is drawn anew across 600px; `useFocusAcrossLayoutSwap` finds the bell again (#3630).
              data-focus-key="notifications"
              className={`relative text-fg-secondary hover:text-fg transition p-1 ${afterBreadcrumb ? "max-[599px]:inline-flex max-[599px]:items-center max-[599px]:justify-center max-[599px]:min-h-11 max-[599px]:min-w-11" : "max-sm:inline-flex max-sm:items-center max-sm:justify-center max-sm:min-h-11 max-sm:min-w-11"} [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}
              aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
              title={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
            >
              <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M10 2a6 6 0 00-6 6v3l-1.293 1.293A1 1 0 003 14h14a1 1 0 00.707-1.707L16 11V8a6 6 0 00-6-6zM8 17a2 2 0 004 0H8z" />
              </svg>
              {unreadCount > 0 && (
                <span aria-hidden="true" className="absolute -top-1 -right-1 [@media(pointer:coarse)]:top-1.5 [@media(pointer:coarse)]:right-1.5 bg-danger-emphasis text-on-danger text-xs font-bold rounded-full min-w-[18px] h-[18px] px-0.5 flex items-center justify-center">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>
            {/* Phones (#2333): anchored to the header, not the bell, so the panel spans the
                header's width minus 1rem each side and opens just below it, whatever sits above. */}
            <div role="status" className="sr-only" data-testid="notifications-loading-status">{loadingAnnounce}</div>
            {showBell && (
              <div
                ref={bellPanelRef}
                id={bellPanelId}
                role="dialog"
                aria-label="Notifications"
                tabIndex={-1}
                className={`focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis absolute right-0 top-8 w-80 ${afterBreadcrumb ? "min-[600px]:[@media(pointer:coarse)]:top-12 max-[599px]:top-full max-[599px]:mt-1 max-[599px]:inset-x-4 max-[599px]:w-auto" : "sm:[@media(pointer:coarse)]:top-12 max-sm:top-full max-sm:mt-1 max-sm:inset-x-4 max-sm:w-auto"} bg-surface rounded-lg shadow-xl border border-line-strong z-50`}>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-xs font-semibold text-fg-secondary">Notifications</span>
                  {/* Hosted demo (#1193): mark-read is refused by the server
                      fence; sub-pattern (B) — a compact panel-header button,
                      reason folded into title + aria-label. */}
                  <button
                    onClick={handleMarkAll}
                    aria-disabled={demoMode ? true : undefined}
                    aria-label={demoMode ? `Mark all read. ${DEMO_MARK_READ_REASON}` : undefined}
                    title={demoMode ? `Mark all read. ${DEMO_MARK_READ_REASON}` : undefined}
                    className={`text-xs ${afterBreadcrumb ? "max-[599px]:min-h-11 max-[599px]:px-2" : "max-sm:min-h-11 max-sm:px-2"} [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:px-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded ${
                      demoMode ? "text-fg-muted opacity-40 cursor-not-allowed" : "text-info hover:text-info"
                    }`}
                  >
                    Mark all read
                  </button>
                </div>
                <div role="separator" className="mx-4">
                  <div className="h-px bg-sunken" />
                  <div className="h-px bg-surface-active/50" />
                </div>
                <div className="max-h-80 relative overflow-y-auto">
                  <div role="status">
                    {bellLoad === "loading" && notifications.length === 0 && (
                      <p aria-hidden="true" className="text-xs text-fg-tertiary text-center py-6">Loading notifications…</p>
                    )}
                    {bellLoad === "error" && (
                      <p className="text-xs text-danger text-center pt-6 px-3">Couldn't load notifications.</p>
                    )}
                    {bellLoad === "ready" && notifications.length === 0 && (
                      <p className="text-xs text-fg-tertiary text-center py-6">No notifications</p>
                    )}
                  </div>
                  {bellLoad === "error" && (
                    <div className="flex justify-center pt-2 pb-4">
                      <button type="button" onClick={retryNotifications} className={buttonClasses("quiet")}>
                        Retry
                      </button>
                    </div>
                  )}
                  {bellLoad !== "error" && notifications.map((n, i) => (
                    <React.Fragment key={n.id}>
                    {i > 0 && (
                      <div role="separator" className="mx-4">
                        <div className="h-px bg-sunken" />
                        <div className="h-px bg-surface-active/50" />
                      </div>
                    )}
                    <button
                      onClick={() => handleClickNotification(n)}
                      className={`w-full ${afterBreadcrumb ? "max-[599px]:min-h-11" : "max-sm:min-h-11"} text-left px-3 py-2.5 hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset`}
                    >
                      <p className="text-xs text-fg leading-snug">{n.verb}</p>
                      <p className="text-xs text-fg-tertiary mt-0.5">{relativeTime(n.created_at)}</p>
                      {n.board_id && !n.card_id && (
                        <p className="text-xs text-info mt-0.5">
                          {n.action_type === "webhook_disabled" ? "Open board settings →"
                            : n.action_type === "needs_reassignment" ? "Review cards →" : "View board →"}
                        </p>
                      )}
                    </button>
                    </React.Fragment>
                  ))}
                </div>
              </div>
            )}
          </div>
  );

  if (phoneBoard) {
    // #3126 (fixes #3079): a phone board header is two lines with 16px gutters, built in DOM order so Tab follows
    // the drawn order (shell-and-navigation § Phone toolbar sheets). Line 1: menu, the board name (the switcher,
    // wrapping to two lines), Search and Board actions ⋮ (the page's slot). Line 2: star and health, Live, a
    // spacer, Notifications and Activity. BoardView portals Live and Activity into the two line-2 slots. The
    // account menu is in the navigation drawer (epic #3121 decision 2); G then U opens the drawer there.
    return (
      <header role="banner" data-two-line="phone" className="relative shrink-0 bg-sunken border-b border-line flex flex-col px-4 py-1 pt-[max(0.25rem,env(safe-area-inset-top))] gap-y-0.5">
        <div data-testid="board-header-line1" className="flex items-center gap-x-1 min-w-0">
          {menuButton}
          {breadcrumbNav}
          {searchBox}
          {afterBreadcrumb}
        </div>
        <div data-testid="board-header-line2" className="flex items-center gap-x-1 min-w-0">
          {crumbs[crumbs.length - 1].suffix && <span data-testid="board-header-line2-start" className="flex items-center shrink-0 -ml-2">{crumbs[crumbs.length - 1].suffix}</span>}
          {phoneHeaderSlots?.live}
          <span aria-hidden="true" className="flex-1" />
          {bell}
          {phoneHeaderSlots?.activity}
        </div>
      </header>
    );
  }

  return (
    <>
      <header role="banner" className={`h-[calc(3.5rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] max-sm:relative bg-sunken border-b border-line flex items-center px-4 gap-3 ${afterBreadcrumb ? "max-[899px]:gap-1" : "max-sm:h-[calc(3rem+env(safe-area-inset-top))] max-sm:px-1 max-sm:gap-1"} shrink-0`}>
        {/* Menu button (#2473): opens the navigation drawer; replaces the old home logo link.
            Home is reached from the breadcrumb root and the drawer. */}
        {menuButton}
        {breadcrumbNav}
        {afterBreadcrumb}
        {searchBox}
        <div className={`flex items-center gap-3 ${afterBreadcrumb ? "" : "max-sm:gap-0"} shrink-0`}>
          {primaryAction}

          {/* Notification bell */}
          {bell}

          <UserMenu
            user={user}
            open={userMenuOpen}
            onOpenChange={setUserMenuOpen}
            onLogout={onLogout}
          />
        </div>
      </header>

    </>
  );
}

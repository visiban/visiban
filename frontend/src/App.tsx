import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { PeopleContext } from "./contexts/PeopleContext";
import { buildPeople } from "./utils/people";
import { createPortal } from "react-dom";
import { useEscapeStack } from "./hooks/useEscapeStack";
import { Routes, Route, Navigate, matchPath, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "./hooks/useAuth";
import { useInstanceFlagsState } from "./hooks/useInstanceFlagsState";
import { InstanceFlagsContext, useInstanceFlags } from "./contexts/InstanceFlagsContext";
import { BoardProvider, useBoardContext } from "./contexts/BoardContext";
import { LaneViewProvider } from "./contexts/LaneViewContext";
import { useLaneViewContext } from "./contexts/useLaneViewContext";
import { ToastProvider } from "./contexts/ToastContext";
import { useToast } from "./contexts/useToast";
import { NavDrawerContext, ShellNavDataContext } from "./contexts/ShellNavContext";
import type { NavDrawerValue } from "./contexts/ShellNavContext";
import { useLoadShellNavData } from "./hooks/useLoadShellNavData";
import { ThemeServerSync } from "./context/ThemeServerSync";
import { NavigationGuardProvider } from "./contexts/NavigationGuardProvider";
import LoginPage from "./components/Auth/LoginPage";
import ForceChangePasswordModal from "./components/Auth/ForceChangePasswordModal";
import ForceRenameUsernameModal from "./components/Auth/ForceRenameUsernameModal";
import ConnectProviderModal from "./components/Auth/ConnectProviderModal";
import Navbar from "./components/Layout/Navbar";
import NavDrawer from "./components/Layout/NavDrawer";
import BoardSwitcher from "./components/Layout/BoardSwitcher";
import ShortcutsHelpHost from "./components/Layout/ShortcutsHelpHost";
import { MenuIcon } from "./components/Layout/shellIcons";
import InlineBoardName from "./components/Board/InlineBoardName";
import SectionErrorBoundary from "./components/SectionErrorBoundary";
import { lazyChunk } from "./components/Common/lazyChunk";
import MoveBlockedToast, { MOVE_TOAST_KEY } from "./components/Board/MoveBlockedToast";
import { announceOwnCardSaved, type EntryFillTarget } from "./components/Board/entryResolve";
import EntryWarnToast from "./components/Board/EntryWarnToast";
import { canEditCardContent, canModifyOthersContentInDemo } from "./utils/cardContentAccess";
import EntryResolveDialog from "./components/Board/EntryResolveDialog";
import { updateCard as apiUpdateCard } from "./api/cards";
import type { EntryUnmetItem } from "./types";
import { overrideEligibility } from "./utils/forceOverride";
import { failureReason } from "./utils/moveFailure";
import { BoardSkeleton, BoardLoadError } from "./components/Board/BoardStates";
import ImportSkippedToast from "./components/Board/ImportSkippedToast";
import GlobalCommandPalette from "./components/Common/GlobalCommandPalette";
import HealthStatusControl from "./components/Common/HealthStatusControl";
import MaintenanceNotice from "./components/Common/MaintenanceNotice";
import DemoModeBar from "./components/Common/DemoModeBar";
import DemoWriteBlockedToast from "./components/Board/DemoWriteBlockedToast";
import Dashboard from "./pages/Dashboard";
import { WELCOME_PATH, rememberSignedOutPath, safeReturnPath } from "./utils/signInReturn";
import { isValidJoinToken } from "./api/joinToken";
import JoinPage from "./pages/JoinPage";
import ShareBoardPage from "./pages/ShareBoardPage";
import ConfirmEmailPage from "./pages/ConfirmEmailPage";
import WelcomePage from "./pages/WelcomePage";
import SignupWelcomeToast from "./components/Auth/SignupWelcomeToast";
import { isSignupReturn } from "./utils/signupWelcome";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import NeedsReassignmentPage from "./pages/NeedsReassignmentPage";
import NotFoundPage from "./pages/NotFoundPage";
import UnavailablePage from "./pages/UnavailablePage";
import { useDocumentTitle } from "./hooks/useDocumentTitle";
import type { HealthStatus, ImportSummary, User } from "./types";
import { getBoardHealthHistory, recomputeBoardHealth, setBoardHealthStatus, starBoard, unstarBoard } from "./api/boards";
import { applyHealthRecompute, boardHealthAuto, pickBoardHealth } from "./utils/healthStatus";
import { inviteKindOf, joinInvite } from "./api/inviteKinds";
import { DEMO_STAR_REASON } from "./constants/demoCopy";
import { PREVIEW_READ_ONLY_REASON } from "./utils/boardPreview";
import { BoardHeaderPhoneSlotsContext, BoardHeaderSlotContext } from "./components/Board/boardHeaderSlot";
import { useSingleKeyShortcuts } from "./utils/singleKeyShortcuts";

// #3374: routes and the board are fetched on first use, so the sign-in and share pages do not
// download the board, settings, admin, editor and markdown code. Dashboard stays eager: it is the landing page.
const BoardView = lazyChunk(() => import("./components/Board/BoardView"), { label: "the board" });
const GroupDetail = lazyChunk(() => import("./pages/GroupDetail"), { label: "the group page" });
const GroupsPage = lazyChunk(() => import("./pages/GroupsPage"), { label: "Groups" });
const SettingsPage = lazyChunk(() => import("./pages/SettingsPage"), { label: "Settings" });
const AdminPage = lazyChunk(() => import("./pages/AdminPage"), { label: "Admin" });

const MAIN_CONTENT_ID = "main-content";

/**
 * Puts focus on the main landmark after a shell notice that held it is dismissed (#1128).
 * Focusable only while focused: a permanent tabIndex would let any click on the page's empty space
 * take focus.
 */
function focusMainContent() {
  const main = document.getElementById(MAIN_CONTENT_ID);
  if (!main) return;
  main.tabIndex = -1;
  main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
  main.focus({ preventScroll: true });
}

export default function App() {
  const singleKeys = useSingleKeyShortcuts();
  const { user, loading: authLoading, sessionUnavailable, logout, updateUser } = useAuth();
  const { flags, loaded: flagsLoaded } = useInstanceFlagsState(user !== null);
  // Hold the shell until site-config settles (#1913) so the first paint already
  // knows about maintenance and demo mode: ThemeServerSync would otherwise fire
  // a demo-fenced PATCH before it learned the instance is a demo.
  const loading = authLoading || (user !== null && !flagsLoaded);
  const navigate = useNavigate();
  const [starVersion, setStarVersion] = useState(0);
  const handleStarToggled = useCallback(() => setStarVersion((v) => v + 1), []);
  // Navigation drawer (#2473): the only navigation surface, opened on demand
  // from the header's menu button or `[`. No persistent sidebar, no rail.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const toggleDrawer = useCallback(() => setDrawerOpen((v) => !v), []);
  // A mounted page header carries the menu button, so the fallback bar below
  // shows only while no header is registered (a route still loading).
  const [headerCount, setHeaderCount] = useState(0);
  const registerHeader = useCallback(() => {
    setHeaderCount((c) => c + 1);
    return () => setHeaderCount((c) => c - 1);
  }, []);
  const navDrawer = useMemo(
    () => ({ open: drawerOpen, setOpen: setDrawerOpen, toggle: toggleDrawer, menuButtonRef, registerHeader }),
    [drawerOpen, toggleDrawer, registerHeader],
  );
  // Prevent double-firing in React StrictMode when consuming pendingJoinToken.
  const oauthJoinFired = useRef(false);
  // Read inside the OAuth-return effect without making it re-run on every navigation.
  const pathnameRef = useRef("/");

  // OAuth return path: after an OAuth provider redirects back to the frontend root,
  // handleLogin is never called. If the user arrived via a group or board invite link and
  // clicked an OAuth button, JoinPage stored the raw token in pendingJoinToken before
  // the redirect. Consume it here so the user lands in the group instead of the
  // Dashboard. Also clean up any site invite token — it was for registration, which
  // has now completed (or the user already had an account).
  useEffect(() => {
    if (!user || oauthJoinFired.current) return;
    // Clean up site invite token on any successful OAuth login/signup.
    sessionStorage.removeItem("invite_token");
    const pendingToken = sessionStorage.getItem("pendingJoinToken");
    if (!pendingToken) {
      // #3341: an OAuth/OIDC sign-in lands on the root; go back to the link opened signed out.
      const stored = safeReturnPath(sessionStorage.getItem("returnTo"));
      sessionStorage.removeItem("returnTo");
      // /welcome (#1318) is the same return with one more step in it.
      if (stored && !stored.startsWith("/join/") && (pathnameRef.current === "/" || pathnameRef.current === WELCOME_PATH)) {
        oauthJoinFired.current = true;
        void navigate(stored, { replace: true });
      }
      return;
    }
    oauthJoinFired.current = true;
    sessionStorage.removeItem("pendingJoinToken");
    sessionStorage.removeItem("returnTo");
    // Drop a malformed stored token instead of sending it anywhere (the api
    // functions also enforce the allowlist; #2174).
    if (!isValidJoinToken(pendingToken)) return;
    // The prefix-to-API dispatch lives in api/inviteKinds (#1491), shared with
    // JoinPage. A site invite (vbnl_) only authorizes registration, so there
    // is nothing to redeem. On failure JoinPage shows the right state.
    if (!inviteKindOf(pendingToken).join) return;
    joinInvite(pendingToken)
      .then((outcome) => navigate(outcome.path, { state: outcome.state }))
      .catch(() => navigate(`/join/${pendingToken}`));
  }, [user, navigate]);

  // #3341: remember a link opened while signed out, so sign-in (password, OAuth return)
  // comes back to it with its query params instead of the default board.
  // Only a link opened before anyone signed in on this page load: a sign-out or an expired session
  // leaves the previous user's page in the URL for a moment, and remembering it would send the next
  // sign-in (maybe a different account on a shared browser) there. logout() and the expiry handler
  // clear returnTo, so this must not write it back.
  const location = useLocation();
  pathnameRef.current = location.pathname;
  // `?signed_up=1` on the URL this page was loaded with (#1318). Read on the first render: the
  // redirects to a remembered link, an invite or the default board drop the query before the
  // session has loaded far enough to show a toast.
  const [signupReturn, setSignupReturn] = useState(() => isSignupReturn(location.search));
  const hasBeenSignedInRef = useRef(false);
  useEffect(() => {
    if (user) hasBeenSignedInRef.current = true;
    else if (!authLoading && !hasBeenSignedInRef.current) rememberSignedOutPath(location);
    // Nobody is signed in, so this is not a sign-up's return: whoever signs in next is not new here.
    if (!user && !authLoading) setSignupReturn(false);
  }, [authLoading, user, location]);

  const handleLogin = (loggedInUser: User) => {
    updateUser(loggedInUser);
    const returnTo = sessionStorage.getItem("returnTo");
    if (returnTo) {
      sessionStorage.removeItem("returnTo");
      // JoinPage will handle auto-join when navigated to — clear pendingJoinToken
      // so the OAuth useEffect above does not also fire and double-join.
      if (returnTo.startsWith("/join/")) {
        sessionStorage.removeItem("pendingJoinToken");
      }
      // Guard: only navigate to in-app paths to prevent open-redirect via
      // sessionStorage manipulation (defense-in-depth; React Router v6 does not
      // follow external URLs but this makes the intent explicit).
      const safePath = safeReturnPath(returnTo) ?? "/";
      // navigate() is typed as void | Promise<void> for data-router mode; this
      // app uses the declarative <Routes> router, where it resolves
      // synchronously and any navigation failure is handled by React Router's
      // own error boundary, not by the caller.
      // Already on the link: stay put, so the board keeps its first-entry history key and its
      // "Opened from a link" line (#2711, #3341).
      if (safePath !== `${location.pathname}${location.search}${location.hash}`) void navigate(safePath);
      return;
    }
    // If the user has a default board set, navigate there directly instead of
    // landing on the board picker. The board access check in BoardView will
    // redirect back to "/" if the board is no longer accessible (deleted or
    // membership revoked), so there is no IDOR risk — we only use the ID to
    // construct the URL, not to bypass any authorization.
    if (loggedInUser.default_board_id) {
      void navigate(`/boards/${loggedInUser.default_board_id}`);
      return;
    }
    // Signing in at an unmatched URL deliberately keeps the URL, so the user
    // sees "Page not found" for it (#1740). /login is the exception: it has its
    // own authenticated route that redirects to the dashboard.
  };

  if (loading) {
    // The server can't check the session right now (#2143): it still exists,
    // so say so and keep retrying (useAuth) instead of showing the sign-in page.
    if (sessionUnavailable) {
      return (
        <div className="min-h-screen bg-sunken flex flex-col items-center justify-center gap-2 px-4 text-center">
          <div role="status" aria-live="polite" aria-atomic="true" className="flex items-center justify-center gap-2">
            <span className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" aria-hidden="true" />
            <span className="text-sm text-fg-secondary">Reconnecting to your session…</span>
          </div>
          <p className="text-xs text-fg-muted">The server can't check your session right now. You're still signed in; this page retries on its own.</p>
        </div>
      );
    }
    return (
      <div className="min-h-screen bg-sunken flex items-center justify-center">
        <span className="text-fg-tertiary">Loading…</span>
      </div>
    );
  }

  // While a forced password/username change is pending the backend answers 403
  // to every endpoint except the forced-flow ones, so the shell (sidebar,
  // navbar bell, Dashboard) must not mount behind the modal: each component
  // fetches once on mount, would latch its error state, and never refetch after
  // the change completes (#1460). Holding the shell back means it mounts fresh,
  // against a session that can read data, the moment the flag clears.
  const forcedChangePending = !!user && (user.must_change_password || user.must_change_username);

  return (
    <NavigationGuardProvider>
    <InstanceFlagsContext.Provider value={flags}>
    {/* One shared toast region for the whole app (#2060, #1438; frontend/CLAUDE.md § Toasts). */}
    <ToastProvider>
    {user?.must_change_password && (
      <ForceChangePasswordModal user={user} onChanged={updateUser} />
    )}
    {user && !user.must_change_password && user.must_change_username && (
      <ForceRenameUsernameModal user={user} onChanged={updateUser} />
    )}
    {/* One-time "Connect {Provider}?" after an OAuth email collision (#1314).
        Waits for any forced password/username change to be resolved first. */}
    {user && !user.must_change_password && !user.must_change_username && user.pending_connect_provider && (
      <ConnectProviderModal
        provider={user.pending_connect_provider}
        identity={user.pending_connect_identity ?? null}
        onDismissed={() => updateUser({ ...user, pending_connect_provider: null, pending_connect_identity: null })}
      />
    )}
    {/* Before the routes, so its URL cleanup runs before any redirect a page makes on mount. */}
    {signupReturn && user && !forcedChangePending && <SignupWelcomeToast user={user} />}
    <Routes>
      {/* Public — accessible regardless of auth */}
      <Route path="/join/:token" element={<Titled title="Join"><JoinPage user={user} onLogin={handleLogin} /></Titled>} />
      <Route path="/share/:token" element={<ShareBoardPage />} />
      <Route path="/confirm-email/:key" element={<Titled title="Confirm email"><ConfirmEmailPage isAuthenticated={!!user} isSiteAdmin={!!user?.is_site_admin} /></Titled>} />
      {/* updateUser, not handleLogin: the OAuth-return effect above then takes the person to the link or
          invite they started from, overriding this redirect home (#1318). */}
      <Route path={WELCOME_PATH} element={user ? <Navigate to="/" replace /> : <Titled title="Welcome"><WelcomePage onLogin={updateUser} /></Titled>} />
      <Route path="/forgot-password" element={<Titled title="Forgot password"><ForgotPasswordPage /></Titled>} />
      <Route path="/reset-password/:uid/:token" element={<Titled title="Reset password"><ResetPasswordPage /></Titled>} />

      {/* Auth-gated routes */}
      {user && forcedChangePending ? (
        <Route path="/*" element={<div className="min-h-screen bg-sunken" />} />
      ) : user ? (
        <>
          <Route path="/*" element={
              <SignedInShell user={user} starVersion={starVersion} navDrawer={navDrawer} onLogout={logout}>
                <ThemeServerSync user={user} onUserUpdated={updateUser} />
                <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
                  {/* Instance-wide maintenance notice (#783). First child of the
                      content column so it sits above every route and above the
                      mobile nav, outside any scroll container — it must never
                      scroll away. Spans the content column, not the viewport,
                      matching the other full-width banners. */}
                  <MaintenanceNotice flags={flags} user={user} onDismissed={focusMainContent} />
                  {/* Hosted-demo bar (#1179). Same slot convention as the
                      maintenance notice; the two are mutually exclusive
                      deployment states (one Helm values file), so no guard. */}
                  {flags.demo_mode && flags.demo_next_reset_at && (
                    <DemoModeBar nextResetAt={flags.demo_next_reset_at} />
                  )}
                  {/* Fallback for any demo refusal that still reaches the API
                      (#1179). Mounted at the shell, not beside the board-only
                      MoveBlockedToast, so a refusal on the dashboard or the
                      settings page explains itself too. It raises a toast in
                      the shared region and renders nothing itself. */}
                  {flags.demo_mode && <DemoWriteBlockedToast />}
                  {/* Fallback bar: only while no page header is mounted (a route
                      still loading), so there is always a way into the drawer. */}
                  {headerCount === 0 && (
                    <div data-testid="shell-fallback-bar" className="flex items-center gap-3 px-4 max-sm:px-1 h-[calc(3.5rem+env(safe-area-inset-top))] max-sm:h-[calc(3rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] bg-sunken border-b border-line shrink-0">
                      <button type="button"
                        // Set-only ref: this bar unmounts as a header mounts, and a
                        // plain ref would null the header's button on the way out.
                        ref={(el) => { if (el) menuButtonRef.current = el; }}
                        onClick={toggleDrawer}
                        className="inline-flex items-center justify-center h-9 w-9 max-sm:h-11 max-sm:w-11 rounded-md text-fg-tertiary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                        aria-label="Open navigation"
                        aria-expanded={drawerOpen}
                        aria-keyshortcuts={singleKeys ? "[" : undefined}
                        title={singleKeys ? "Menu  [" : "Menu"}
                      >
                        <MenuIcon />
                      </button>
                      <span className="text-sm font-semibold text-fg">Visiban</span>
                    </div>
                  )}
                  <main role="main" id={MAIN_CONTENT_ID} className="flex-1 flex flex-col min-h-0 overflow-hidden focus:outline-none">
                    {/* #3370: a render error in a page keeps the shell, drawer and menu button usable (the fallback
                        bar above returns once the page's header unmounts), offers Retry, and clears on a route change. */}
                    <SectionErrorBoundary section="This page" resetKey={location.pathname}>
                      <AuthenticatedRoutes user={user} onLogout={logout} onUserUpdated={updateUser} onStarToggled={handleStarToggled} />
                    </SectionErrorBoundary>
                  </main>
                </div>
              </SignedInShell>
          } />
        </>
      ) : (
        <Route path="*" element={<Titled title="Sign in"><LoginPage onLogin={handleLogin} /></Titled>} />
      )}
    </Routes>
    </ToastProvider>
    </InstanceFlagsContext.Provider>
    </NavigationGuardProvider>
  );
}

/** Titles a route whose page has no loaded name to show (#3382). */
function Titled({ title, children }: { title: string; children: React.ReactNode }) {
  useDocumentTitle(title);
  return <>{children}</>;
}

/**
 * The signed-in shell (#2473): one column under one header, plus the
 * navigation drawer and the keyboard shortcuts help, which every signed-in
 * route shares. Loads the drawer's and board switcher's data once.
 */
function SignedInShell({ user, starVersion, navDrawer, onLogout, children }: {
  user: User;
  onLogout: () => void;
  starVersion: number;
  navDrawer: NavDrawerValue;
  children: React.ReactNode;
}) {
  const navData = useLoadShellNavData(user, starVersion);
  return (
    <NavDrawerContext.Provider value={navDrawer}>
      <ShellNavDataContext.Provider value={navData}>
        <div className="flex h-screen overflow-hidden">
          {children}
          <NavDrawer user={user} onLogout={onLogout} />
          <ShortcutsHelpHost />
        </div>
      </ShellNavDataContext.Provider>
    </NavDrawerContext.Provider>
  );
}

function AuthenticatedRoutes({ user, onLogout, onUserUpdated, onStarToggled }: {
  user: User;
  onLogout: () => void;
  onUserUpdated: (user: User) => void;
  onStarToggled: () => void;
}) {
  const { pathname } = useLocation();
  // The shell-level palette covers every authenticated route EXCEPT board
  // routes. Board routes mount their own palette inside BoardProvider so
  // that instance can see board cards. Mutually exclusive by pathname so
  // only one ⌘K keydown listener is ever active. (#869)
  const showShellPalette = !matchPath("/boards/:id", pathname);
  return (
    <>
      {showShellPalette && <GlobalCommandPalette userId={user.id} />}
      <Routes>
        <Route path="/" element={<Titled title="Home"><Dashboard user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} onStarToggled={onStarToggled} /></Titled>} />
        <Route path="/groups" element={<Titled title="Groups"><GroupsPage user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} /></Titled>} />
        <Route path="/groups/:id" element={<GroupDetail user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} onStarToggled={onStarToggled} />} />
        <Route path="/boards/:id" element={<BoardProvider><LaneViewProvider><BoardPage user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} onStarToggled={onStarToggled} /></LaneViewProvider></BoardProvider>} />
        <Route path="/settings" element={<Titled title="Settings"><SettingsPage user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} /></Titled>} />
        <Route path="/admin" element={<Titled title="Admin"><AdminPage user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} /></Titled>} />
        <Route path="/needs-reassignment" element={<NeedsReassignmentPage user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} />} />
        {/* /login is a real URL (bookmarks, the demo's Cloudflare challenge);
            an already-signed-in visitor goes to the dashboard, not a 404. */}
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFoundPage user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} />} />
      </Routes>
    </>
  );
}

function BoardPage({ user, onLogout, onUserUpdated, onStarToggled }: {
  user: User;
  onLogout: () => void;
  onUserUpdated: (user: User) => void;
  onStarToggled: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { id: routeBoardId } = useParams<{ id: string }>();
  const { board, loading, error, unavailable, forceMoveCard, retryMoveCard, pendingMoveCardId, moveError, clearMoveError, entryWarning, clearEntryWarning, updateBoardSettings, mergeBoardState, reload, updateSwimlane, updateCard: applyCard } = useBoardContext();
  // #2705: the board is not drawn until My view is known (or given up on), so lanes never move after first paint.
  const laneViewWaiting = useLaneViewContext()?.waiting ?? false;
  // "Fill in and move" and the Warn toast's "Fill in" (#2571).
  const [entryResolve, setEntryResolve] = useState<{ mode: "move" | "warn"; cardId: number; columnName: string; unmet: EntryUnmetItem[]; target?: EntryFillTarget } | null>(null);
  // The refusal toast that follows a save whose retry another limit refused.
  const [valuesSaved, setValuesSaved] = useState(false);
  // The board's name only once the viewer's own request for this board has loaded it; the
  // unavailable page titles itself and must not be overwritten (#3382).
  useDocumentTitle(unavailable ? null : board && !error && String(board.id) === routeBoardId ? board.name : "Board");
  useEffect(() => { if (!moveError) setValuesSaved(false); }, [moveError]);
  // #3202: BoardView owns the Preview as… state and reports it here, because this page draws write
  // controls of its own outside BoardView (the header's star, health status and rename, and the move
  // toasts). Each one is refused while a preview is on. BoardView is keyed by board id and reports
  // false when it unmounts, so the flag never carries over to the next board.
  const [previewing, setPreviewing] = useState(false);
  // Viewers and collaborators cannot edit a card's fields, so they get no Fill in action.
  const canFillIn = !previewing && (board?.current_user_role === "member" || board?.current_user_role === "admin" || board?.current_user_role === "site_admin");
  // #3089: a member who did not create the card may move it but not fill it in.
  const demoMode = useInstanceFlags().demo_mode;
  const canFillCard = (cardId: number) => canFillIn && !!board && canEditCardContent(
    board.cards.find((c) => c.id === cardId), user.id, canModifyOthersContentInDemo(board, user.id, demoMode),
  );
  const resolveCard = entryResolve ? board?.cards.find((c) => c.id === entryResolve.cardId) : undefined;
  // "Fill in" in the card sheet's Move popover and the peek's Move form (#2571) opens the same dialog, for
  // the refused target column. The retry sends the surface's own `target`, not the toast's pending move.
  const { dismiss: dismissToast, notify: notifyToast } = useToast();
  const onEntryFillIn = canFillIn && retryMoveCard
    ? (t: EntryFillTarget) => { dismissToast(MOVE_TOAST_KEY); setEntryResolve({ mode: "move", cardId: t.cardId, columnName: t.columnName, unmet: t.unmet, target: t }); }
    : undefined;

  // Skipped-counts notice after a selective import (#119), handed over in the
  // navigation state by the import modal's caller. Captured once on mount and
  // then cleared from history, so a reload or Back does not show it again.
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(
    () => (location.state as { importSummary?: ImportSummary } | null)?.importSummary ?? null,
  );
  useEffect(() => {
    if ((location.state as { importSummary?: ImportSummary } | null)?.importSummary) {
      void navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
    }
  }, [location, navigate]);
  const dismissImportSummary = useCallback(() => setImportSummary(null), []);

  // The real role, ANDed with "not previewing" (#3202): every use below gates a write.
  const isAdmin = !previewing && (board?.current_user_role === "admin" || board?.current_user_role === "site_admin");
  // Hosted demo (#1193): board star/unstar is not on DEMO_ALLOWED_WRITES, so
  // the fallback toast was the visitor's only explanation. Refuse up front
  // like the other card/board controls in frontend/CLAUDE.md § Hosted demo
  // surfaces, rather than letting the click round-trip to a 403.

  const [renaming, setRenaming] = useState(false);
  // #3122: Board actions ⋮ → Rename board is the one rename path (the owner removed the pencil beside the
  // name, 2026-12-13); it turns the header name into the inline field.
  const startRename = useCallback(() => setRenaming(true), []);
  // After a rename closes (saved or canceled) focus goes to the board name, the switcher trigger, which is
  // what the inline field turns back into: the Board actions menu that started the rename has closed.
  const boardNameRef = useRef<HTMLButtonElement>(null);
  // A blur-commit (clicking or Tabbing elsewhere) must not steal focus back; InlineBoardName reports that.
  const restoreRenameFocus = useRef(false);
  const wasRenaming = useRef(false);
  useEffect(() => {
    if (wasRenaming.current && !renaming && restoreRenameFocus.current) boardNameRef.current?.focus();
    if (!renaming) restoreRenameFocus.current = false;
    wasRenaming.current = renaming;
  }, [renaming]);
  // #3122: BoardView portals Live, Activity and Board actions ⋮ into this header slot (see boardHeaderSlot.ts).
  const [boardHeaderSlot, setBoardHeaderSlot] = useState<HTMLDivElement | null>(null);
  // #3126: on a phone, Live and Activity sit on the header's second line, each in its own slot (DOM order = drawn order).
  const [phoneLiveSlot, setPhoneLiveSlot] = useState<HTMLDivElement | null>(null);
  const [phoneActivitySlot, setPhoneActivitySlot] = useState<HTMLDivElement | null>(null);
  const phoneSlots = useMemo(() => ({ live: phoneLiveSlot, activity: phoneActivitySlot }), [phoneLiveSlot, phoneActivitySlot]);
  const [isStarred, setIsStarred] = useState(false);
  const [starLoading, setStarLoading] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are specific fields; including the full board object causes spurious re-runs
  useEffect(() => { if (board) setIsStarred(board.is_starred); }, [board?.id, board?.is_starred]);

  const starOffReason = demoMode ? DEMO_STAR_REASON : previewing ? `${PREVIEW_READ_ONLY_REASON}.` : null;
  const handleStarToggle = async () => {
    // #3202: the star is the admin's own server row; a preview saves nothing, so it is refused up front.
    if (starLoading || !board || starOffReason) return;
    const prev = isStarred;
    setIsStarred(!prev);
    setStarLoading(true);
    try {
      if (prev) await unstarBoard(board.id); else await starBoard(board.id);
      onStarToggled();
    } catch { setIsStarred(prev); }
    finally { setStarLoading(false); }
  };

  // Health status (#1133). Not updateBoardSettings: that one is optimistic and
  // swallows failures, while the popover must show a failed save, and only the
  // server can resolve the new effective value and its source. Save and
  // Confirm both use the explicit POST health-status/ action (#2242): the only
  // write that records a note or a reconfirm.
  const boardId = board?.id;
  const handleHealthSave = useCallback(async (next: HealthStatus | null, note?: string | null) => {
    if (boardId === undefined) throw new Error("Board not loaded");
    const updated = await setBoardHealthStatus(boardId, { status: next, note: note ?? null });
    // Every health field by name (BOARD_HEALTH_FIELDS), incl. #2245's auto
    // fields: a hand-copied list here is the trap that dropped new fields.
    mergeBoardState(pickBoardHealth(updated));
    return updated;
  }, [boardId, mergeBoardState]);
  // Recompute now (#2245): the board's health and each lane's, by id.
  const handleHealthRecompute = useCallback(async () => {
    if (boardId === undefined) throw new Error("Board not loaded");
    applyHealthRecompute(await recomputeBoardHealth(boardId), mergeBoardState, updateSwimlane);
  }, [boardId, mergeBoardState, updateSwimlane]);
  const fetchBoardHealthHistory = useCallback(() => {
    if (boardId === undefined) return Promise.reject(new Error("Board not loaded"));
    return getBoardHealthHistory(boardId);
  }, [boardId]);

  const handleBack = () => {
    if (board?.group) {
      // See the navigate() comment in handleLogin above — fire-and-forget by design.
      void navigate(`/groups/${board.group}`);
    } else {
      void navigate("/");
    }
  };

  useEscapeStack(() => {
    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
    // navigate(-1) is referrer-based; fall back to semantic parent if there is
    // no history entry to go back to (e.g. board opened directly via URL).
    if (window.history.length > 1) { void navigate(-1); return; }
    handleBack();
  }, 0);

  const starButton = board ? (
    <button
      onClick={handleStarToggle}
      disabled={!starOffReason && starLoading}
      aria-disabled={starOffReason ? true : undefined}
      className={`text-sm ml-1.5 max-[599px]:inline-flex max-[599px]:items-center max-[599px]:justify-center max-[599px]:min-h-11 max-[599px]:min-w-11 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 transition rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
        starOffReason
          ? "text-fg-muted opacity-40 cursor-not-allowed"
          : isStarred ? "text-warning hover:text-warning" : "text-fg-muted hover:text-warning"
      }`}
      data-focus-key="star"
      title={starOffReason ? `Star board. ${starOffReason}` : "Star board"}
      // #3122: a toggle keeps one name and carries its state in aria-pressed, so a screen reader hears
      // "Star board, pressed" rather than a name that flips under the user's focus.
      aria-pressed={isStarred}
      aria-label={starOffReason ? `Star board. ${starOffReason}` : "Star board"}
    >
      {isStarred ? "★" : "☆"}
    </button>
  ) : null;

  // Deleted or access lost (#2041), at first load or mid-session: one page for
  // 404 and 403 alike. Declared after every hook above.
  if (unavailable) {
    // The shell palette is off on board routes (see showShellPalette), so this
    // early return must mount the board-route palette itself or "Search boards"
    // has no listener.
    return (
      <>
        <GlobalCommandPalette userId={user.id} />
        <UnavailablePage kind="board" user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} />
      </>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Board-scoped palette instance — mounts inside BoardProvider so it
          sees board cards/columns. Sits ABOVE BoardView so the palette is
          available on every sub-tab (Board/Summary/History/Analytics)
          without regressing to the #869 ghost-dialog bug. */}
      <GlobalCommandPalette userId={user.id} previewing={previewing} />
      <Navbar
        user={user}
        onLogout={onLogout}
        onUserUpdated={onUserUpdated}
        afterBreadcrumb={board ? <div ref={setBoardHeaderSlot} data-testid="board-header-actions" className="flex items-center gap-1 max-[899px]:gap-0.5 shrink-0 max-[599px]:-mr-2" /> : undefined}
        phoneHeaderSlots={board ? {
          live: <div ref={setPhoneLiveSlot} data-testid="board-header-live" className="flex items-center shrink-0" />,
          activity: <div ref={setPhoneActivitySlot} data-testid="board-header-activity" className="flex items-center shrink-0 -mr-2" />,
        } : undefined}
        rootCrumbLabel="Boards"
        breadcrumb={[
          ...(board?.group ? [{ label: board.group_name ?? "Group", href: `/groups/${board.group}` }] : []),
          {
            label: board?.name ?? "…",
            // The star stays as it is; the health control follows it (#1133).
            suffix: board ? (
              <>
                {starButton}
                <HealthStatusControl
                  className="ml-2 max-[599px]:ml-0 max-[599px]:!min-h-11 max-[599px]:!min-w-11 max-[599px]:justify-center [@media(pointer:coarse)]:!min-h-11 [@media(pointer:coarse)]:!min-w-11 [@media(pointer:coarse)]:justify-center"
                  collapseLabel
                  attachedMenu
                  phoneSheet
                  // #3253: the board header goes phone below 600px, so its pill, star and slot classes (`max-[599px]:`)
                  // and the health sheet follow the board scope with it.
                  phoneScope="board"
                  showUnsetToReaders
                  entityKind="board"
                  entityName={board.name}
                  parentName={board.group_name}
                  canEdit={isAdmin}
                  health_status={board.health_status}
                  effective_health_status={board.effective_health_status}
                  health_status_source={board.health_status_source}
                  health_status_changed_at={board.health_status_changed_at}
                  health_status_changed_by={board.health_status_changed_by}
                  health_status_note={board.health_status_note}
                  health_review_due_at={board.health_review_due_at}
                  health_status_origin={board.health_status_origin}
                  auto={boardHealthAuto(board)}
                  onRecompute={handleHealthRecompute}
                  onSave={handleHealthSave}
                  onConfirm={handleHealthSave}
                  fetchHistory={fetchBoardHealthHistory}
                  datePrefs={user}
                />
              </>
            ) : null,
            // The h1 holds the board switcher (#2473). Admins rename through
            // Board actions ⋮ → Rename board (#3122), which swaps in the inline editor.
            render: board ? (renaming && isAdmin ? (
              <InlineBoardName
                name={board.name}
                canEdit
                initialEditing
                onDone={(restoreFocus) => { restoreRenameFocus.current = restoreFocus; setRenaming(false); }}
                onSave={async (name) => {
                  // updateBoardSettings reloads and resolves with the error on a refusal; the name would otherwise snap back unexplained (#3365).
                  const err = await updateBoardSettings({ name });
                  if (err) notifyToast({ key: "board-settings-failed", variant: "danger", title: "Board not renamed", message: `${failureReason(err).replace(/^./, (c) => c.toUpperCase())}. The board was restored.` });
                }}
              />
            ) : <BoardSwitcher board={board} triggerRef={boardNameRef} />) : undefined,
          },
        ]}
      />
      <div className="flex-1 flex flex-col overflow-hidden bg-sunken relative">
        {/* Move refusals and the post-import notice raise toasts in the
            shared region, which stacks them by priority (#1438): the
            refusal sits nearest the anchor, the notice above it. */}
        {moveError && (
          <MoveBlockedToast
            error={moveError}
            eligibility={overrideEligibility({
              // #3202: no "Move anyway" on a refusal toast left over from before the preview started.
              role: previewing ? "viewer" : board?.current_user_role,
              userId: user.id,
              allowAssigneeOverride: board?.allow_assignee_override,
              card: board?.cards.find((c) => c.id === pendingMoveCardId),
            })}
            cardId={pendingMoveCardId}
            onForce={forceMoveCard}
            onDismiss={clearMoveError}
            fields={board?.custom_field_definitions}
            valuesSaved={valuesSaved}
            held={entryResolve !== null}
            onFillIn={retryMoveCard && moveError.code === "entry_requirements_unmet" && pendingMoveCardId != null && canFillCard(pendingMoveCardId)
              ? () => setEntryResolve({ mode: "move", cardId: pendingMoveCardId, columnName: moveError.column_name, unmet: moveError.unmet })
              : undefined}
          />
        )}
        {entryWarning && clearEntryWarning && (
          <EntryWarnToast
            key={entryWarning.seq}
            warning={entryWarning}
            onDismiss={clearEntryWarning}
            fields={board?.custom_field_definitions}
            canFill={canFillCard(entryWarning.cardId)}
            onFillIn={canFillIn ? (w) => setEntryResolve({ mode: "warn", cardId: w.cardId, columnName: w.columnName, unmet: w.unmet }) : undefined}
          />
        )}
        {/* Portaled (#2571): opened from the card sheet or the peek, it must paint above them (both z-50,
            later in the DOM than this host). */}
        {entryResolve && resolveCard && board && createPortal(
          <PeopleContext.Provider value={buildPeople(board.members, user.id)}>
          <EntryResolveDialog
            open
            card={resolveCard}
            columnName={entryResolve.columnName}
            unmet={entryResolve.unmet}
            definitions={board.custom_field_definitions}
            sets={board.custom_field_sets}
            eligibility={overrideEligibility({
              role: previewing ? "viewer" : board.current_user_role,
              userId: user.id,
              allowAssigneeOverride: board.allow_assignee_override,
              card: resolveCard,
            })}
            mode={entryResolve.mode}
            save={async (values) => {
              const saved = await apiUpdateCard(board.id, resolveCard.id, { custom_field_values: values });
              applyCard(saved);
              announceOwnCardSaved(saved);
            }}
            retry={entryResolve.target && retryMoveCard ? () => retryMoveCard(entryResolve.target) : retryMoveCard}
            onSurfaced={() => setValuesSaved(true)}
            onClose={() => setEntryResolve(null)}
          />
          </PeopleContext.Provider>,
          document.body,
        )}
        {importSummary && board && (
          <ImportSkippedToast summary={importSummary} onDismiss={dismissImportSummary} />
        )}
        {/* Only before the first board arrives: move-rollback and retry reloads
            set `loading` too, and must not cover or announce over a live board. */}
        {/* Also when the route id changed: the hook keeps the previous board until
            the new one lands, and that stale board must not mask the loading state. */}
        {!error && (!board || board.id !== Number(routeBoardId) || laneViewWaiting) && (loading || board) && <BoardSkeleton />}
        {error && <BoardLoadError onRetry={reload} />}
        {/* #2949: the hook keeps the previous board until the next one lands. Only the board the route names
            is drawn, so Open board (or any navigation) closes the previous board's card sheet at once and the
            loading skeleton is all that shows, whether or not a preview seeded the arrival. */}
        {board && board.id === Number(routeBoardId) && !laneViewWaiting && (
          // Keyed by board id (#1146): the /boards/:id route keeps this page
          // mounted when the id changes, so without the key every per-board
          // piece of BoardView state (the board-scoped localStorage hooks, the
          // active preset and its Undo notice, filters, scroll) would carry
          // over to the next board.
          <BoardHeaderSlotContext.Provider value={boardHeaderSlot}>
          <BoardHeaderPhoneSlotsContext.Provider value={phoneSlots}>
          <BoardView
            key={board.id}
            onBoardDeleted={handleBack}
            userTimezone={user.timezone ?? ""}
            userDateFormat={user.date_format ?? "MM/DD/YYYY"}
            userTimeFormat={user.time_format ?? "12h"}
            closeEditorOnEnter={user.close_editor_on_enter ?? true}
            currentUser={user}
            onUserUpdated={onUserUpdated}
            onEntryFillIn={onEntryFillIn}
            onRenameBoard={startRename}
            onPreviewingChange={setPreviewing}
          />
          </BoardHeaderPhoneSlotsContext.Provider>
          </BoardHeaderSlotContext.Provider>
        )}
      </div>
    </div>
  );
}

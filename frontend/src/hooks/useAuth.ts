import { useEffect, useState } from "react";
import { getCurrentUser, logout as apiLogout } from "../api/auth";
import { isSessionUnavailableError } from "../api/client";
import { retryAfterDelayMs } from "../api/retryAfter";
import { clearRecentBoardsPrefs } from "./useRecentBoardsPref";
import { clearGroupTreeCollapsePrefs } from "./useGroupTreeCollapse";
import { clearRecentGroupsPrefs } from "./useRecentGroupsPref";
import { clearBoardSeed } from "./boardSeed";
import { clearDescriptionDrafts } from "../components/Card/descriptionDraftGuard";
import { clearCommentDrafts } from "../components/Card/commentDraft";
import { clearFilterRecentPrefs } from "../utils/filterRecent";
import { stashDemoNextReset } from "../utils/demoReset";
import { WELCOME_PATH } from "../utils/signInReturn";
import type { User } from "../types";

// Bounds on the wait before re-reading the current user while the server
// can't check the session (#2143). The server's Retry-After decides within
// them; a missing or unreadable header falls back to the default.
export const SESSION_RETRY_DEFAULT_MS = 10_000;
/** Milliseconds to wait before retrying, from the 503's Retry-After (seconds). */
export function sessionRetryDelayMs(error: unknown): number {
  return retryAfterDelayMs(error, SESSION_RETRY_DEFAULT_MS);
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  // The bootstrap read answered "session can't be checked" (#2143): keep
  // loading (never show the sign-in page for a session that still exists)
  // and retry until the server answers either way.
  const [sessionUnavailable, setSessionUnavailable] = useState(false);

  useEffect(() => {
    let canceled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      getCurrentUser()
        .then((current) => {
          if (canceled) return;
          setUser(current);
          setSessionUnavailable(false);
          setLoading(false);
        })
        .catch((error: unknown) => {
          if (canceled) return;
          if (isSessionUnavailableError(error)) {
            setSessionUnavailable(true);
            retryTimer = setTimeout(load, sessionRetryDelayMs(error));
            return;
          }
          setUser(null);
          setSessionUnavailable(false);
          setLoading(false);
        });
    };
    load();
    return () => {
      canceled = true;
      clearTimeout(retryTimer);
    };
  }, []);

  useEffect(() => {
    const handleSessionExpired = () => {
      // Clear any pending invite-link state so a subsequent user on the same
      // tab doesn't inherit a stale join intent from the previous session.
      // Not on /welcome (#1318): nobody has signed in there yet, so the page's own
      // 401 ends no session. The invite or link belongs to the person finishing
      // the sign-up, and the silent sign-up path keeps it too.
      if (window.location.pathname !== WELCOME_PATH) {
        sessionStorage.removeItem("pendingJoinToken");
        sessionStorage.removeItem("returnTo");
      }
      // Recent boards hold board/group names; drop them so the next account on
      // this browser cannot read them (#1955).
      clearRecentBoardsPrefs();
      clearGroupTreeCollapsePrefs();
      clearRecentGroupsPrefs(); // #3029: ids of groups this account opened.
      clearFilterRecentPrefs(); // #2692: Recent filter values name members and labels.
      clearBoardSeed(); // #2749: the in-memory board handoff is per-user client state too.
      setUser(null);
    };
    window.addEventListener("auth:sessionExpired", handleSessionExpired);
    return () => window.removeEventListener("auth:sessionExpired", handleSessionExpired);
  }, []);

  const logout = async () => {
    await apiLogout();
    // A deliberate sign-out is not a reset; forget the instant so a later
    // auth failure in this tab cannot be misread as one.
    stashDemoNextReset(null);
    sessionStorage.removeItem("pendingJoinToken");
    sessionStorage.removeItem("returnTo");
    clearRecentBoardsPrefs();
    clearGroupTreeCollapsePrefs();
    clearRecentGroupsPrefs(); // #3029
    clearFilterRecentPrefs(); // #2692
    clearBoardSeed(); // #2749
    // #3128: description drafts kept for this tab. A session expiry keeps them: they are scoped by
    // user id, so only the same account, signing back in, gets its draft back.
    clearDescriptionDrafts();
    clearCommentDrafts(); // #3135, same scoping
    setUser(null);
  };

  return { user, loading, sessionUnavailable, logout, updateUser: setUser };
}

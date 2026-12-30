import { useEffect, useRef } from "react";

import { updateCurrentUser } from "../api/auth";
import { useInstanceFlags } from "../contexts/InstanceFlagsContext";
import type { User } from "../types";
import { STORAGE_KEY, themeSeededFromDefault, useTheme } from "./ThemeContext";

/**
 * Bridges the per-browser ThemeContext (localStorage-backed) with the
 * authenticated user's server-side theme preference.
 *
 * Precedence rules — deliberately designed to avoid clobbering an existing
 * user's locally chosen preference on first load after the #183 upgrade:
 *
 *  1. First authenticated load after upgrade: a sentinel ("user:prefs:theme-synced")
 *     is absent. If the local preference differs from the server value we PATCH
 *     the server with the local value, then set the sentinel. Rationale: users
 *     already have a deliberate localStorage choice that predates the server
 *     field. Ignoring it would silently overwrite their setting with the default.
 *
 *  2. Subsequent loads (sentinel present): the server is authoritative. If its
 *     value differs from the local mirror, we update localStorage (which the
 *     storage-event listener in other tabs picks up) and the context state.
 *
 *  3. On every in-session change via setPreference, we PATCH the server so the
 *     choice propagates to other devices. Write-on-change is acceptable — theme
 *     changes are extremely infrequent and the request is a single-field PATCH.
 *     Two quick changes go out in turn (updateCurrentUser, #3524), so the last
 *     one is what the next load reads.
 */
const SYNC_SENTINEL_KEY = "user:prefs:theme-synced";

export function ThemeServerSync({
  user,
  onUserUpdated,
}: {
  user: User;
  onUserUpdated: (u: User) => void;
}) {
  const { preference, setPreference } = useTheme();
  // #1913: instance flag from site-config, not the deprecated User.demo_mode.
  const { demo_mode: demoMode } = useInstanceFlags();
  // Track the last value we PATCHed (or observed as sync'd) so the in-session
  // branch below does not fire a spurious or duplicate PATCH. Seeded to the
  // initial preference on first render so the first commit is a no-op unless
  // the initial-sync branch explicitly decided to push a value.
  const lastServerPushRef = useRef<string | null>(preference);
  const didInitialSyncRef = useRef(false);

  // Single effect — combines initial sync (first run) and in-session propagation
  // (subsequent runs on preference change). Collapsing into one effect ensures
  // we never trigger the in-session PATCH on the same commit as the initial
  // sync, which was racy: both effects saw the pre-setPreference value.
  useEffect(() => {
    if (!didInitialSyncRef.current) {
      didInitialSyncRef.current = true;

      const serverTheme = user.theme ?? "system";
      let localTheme: typeof preference;
      let sentinel: string | null;
      try {
        localTheme =
          (localStorage.getItem(STORAGE_KEY) as typeof preference | null) ?? "system";
        sentinel = localStorage.getItem(SYNC_SENTINEL_KEY);
      } catch {
        // Storage unavailable: with no reliable local state or sentinel, skip
        // the initial sync rather than guess (the server value is untouched).
        return;
      }

      if (!sentinel && themeSeededFromDefault) {
        // No local theme existed (a fresh browser, or one upgrading from <=1.1
        // after the legacy-key migration was removed, #1859): "system" was only
        // seeded as a placeholder, so adopt the account's theme rather than
        // PATCH the placeholder over it on every device.
        try {
          localStorage.setItem(SYNC_SENTINEL_KEY, "1");
        } catch {
          // Non-fatal: the sync simply repeats on the next load.
        }
        if (serverTheme !== localTheme) {
          lastServerPushRef.current = serverTheme;
          setPreference(serverTheme);
        }
        return;
      }

      if (!sentinel) {
        // First load after upgrade. Local choice wins — push it to the server.
        try {
          localStorage.setItem(SYNC_SENTINEL_KEY, "1");
        } catch {
          // Non-fatal: the sync simply repeats on the next load.
        }
        // Hosted demo (#1193): PATCH /auth/user/ is not on DEMO_ALLOWED_WRITES,
        // so this would always 403 into DemoWriteBlockedToast for a save the
        // visitor never asked for — nothing here is a control they clicked.
        // The local theme still applies via ThemeContext/localStorage; skip
        // only the server round trip, same treatment as the onboarding tour's
        // completion save (seed_demo_data seeds the visitor's tour complete
        // so that save never fires at all; this one can't be avoided that way
        // since every visitor's browser starts with no sentinel).
        if (localTheme !== serverTheme && !demoMode) {
          lastServerPushRef.current = localTheme;
          updateCurrentUser({ theme: localTheme })
            .then((updated) => onUserUpdated(updated))
            .catch(() => {
              // Non-fatal: the local theme still applies; retry on next change.
            });
        }
        return;
      }

      // Subsequent loads: server wins.
      if (serverTheme !== localTheme) {
        lastServerPushRef.current = serverTheme;
        setPreference(serverTheme);
      }
      return;
    }

    // In-session change via setPreference — propagate to the server.
    if (lastServerPushRef.current === preference) return;
    lastServerPushRef.current = preference;
    // Hosted demo (#1193): same skip as the initial sync above — an in-session
    // theme toggle still applies locally, it just never reaches the server.
    if (!demoMode) {
      updateCurrentUser({ theme: preference })
        .then((updated) => onUserUpdated(updated))
        .catch(() => {
          // Swallow — the preference still applies locally. A retry will happen
          // the next time the user changes the setting.
        });
    }
    // user and setPreference are intentionally stable across renders — user
    // changes would re-fire a full sync that the current design does not cover.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- user/setPreference intentionally excluded, see comment above
  }, [preference, onUserUpdated]);

  return null;
}

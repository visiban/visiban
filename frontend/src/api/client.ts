import axios from "axios";
import { checkAndFlagDemoReset } from "../utils/demoReset";

const client = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? "http://localhost:8000",
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

client.interceptors.request.use((config) => {
  // `csrftoken_shared` is the name the server uses with CSRF_COOKIE_DOMAIN
  // (#3579), which is only for an API on another hostname. It wins only there,
  // so that on one hostname a neighbor's cookie on a parent domain never does.
  const split = new URL(config.baseURL || "", window.location.href).hostname !== window.location.hostname;
  const plain = document.cookie.match(/(?:^| )csrftoken=([^;]+)/)?.[1];
  // A changed CSRF_COOKIE_DOMAIN leaves two; Django reads the last one.
  const shared = [...document.cookie.matchAll(/(?:^| )csrftoken_shared=([^;]+)/g)].at(-1)?.[1];
  const csrfToken = split ? (shared ?? plain) : (plain ?? shared);
  if (csrfToken) config.headers["X-CSRFToken"] = csrfToken;
  if (config.data instanceof FormData) {
    delete config.headers["Content-Type"];
  }
  return config;
});

/** The `code` of the 503 the server answers when it can't read the session
 *  store (a cache-only session backend during a cache outage, #2143). */
export const SESSION_UNAVAILABLE_CODE = "session_unavailable";

/**
 * True for the server's "your session can't be checked right now" 503 (#2143).
 *
 * Not a sign-out: the session still exists and the cookie is kept, so the
 * caller should retry, never clear the user. Matched on the code, not on 503
 * alone, like the maintenance check below (a proxy also answers 503).
 */
export function isSessionUnavailableError(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  return (
    response?.status === 503 &&
    (response.data as { code?: string } | undefined)?.code === SESSION_UNAVAILABLE_CODE
  );
}

// When the backend signals that credentials are no longer valid, emit an event
// so that useAuth can clear the user and redirect to the login page.
// DRF returns 401 (NotAuthenticated) when no authenticator succeeds; a stale
// session after a password change is the most common real-world trigger.
// Only a 401: the session_unavailable 503 above means the session could not be
// *checked*, and signing the user out on it would turn a cache blip into a
// lost session (#2143).
/** Detail carried by the `auth:maintenanceBlocked` event (#783). */
export interface MaintenanceBlockedDetail {
  /** The operator's notice. Always non-empty — the server substitutes its own
   *  default for a blank message — so consumers need no fallback string. */
  message: string;
}

/** Detail carried by the `auth:demoWriteBlocked` event (#1179). */
export interface DemoWriteBlockedDetail {
  /** The server's refusal text (`detail`). */
  message: string;
}

client.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      // Hosted demo (#1179): if the scheduled reset has passed, this 401 is
      // the reset having wiped the session — flag the login-page notice
      // first. Same event either way; no new event type for this path.
      checkAndFlagDemoReset();
      window.dispatchEvent(new Event("auth:sessionExpired"));
    }
    // Hosted demo fence (#1179). The designed path never sends a refused
    // write — those controls are aria-disabled up front — so this is a
    // safety net for any surface that still does: announce it so the shell
    // can explain it instead of the write failing silently. Matched on the
    // `demo_read_only` code, never on 403 alone (403 is also a permission
    // denial, which must keep its own message).
    if (
      error.response?.status === 403 &&
      (error.response?.data as { code?: string } | undefined)?.code === "demo_read_only"
    ) {
      const data = error.response.data as { detail?: string };
      window.dispatchEvent(
        new CustomEvent<DemoWriteBlockedDetail>("auth:demoWriteBlocked", {
          detail: { message: data?.detail ?? "" },
        }),
      );
    }
    // The instance went into maintenance mode (#783) after this session
    // bootstrapped, so the cached current-user object still says it is off and
    // no banner is showing. Announce it here — the one place every write
    // funnels through — rather than teaching each caller to recognize a 503, so
    // a write rejected mid-session explains itself instead of silently rolling
    // back. Mirrors the auth:sessionExpired convention above.
    //
    // Matched on the `maintenance_mode` code and not on the 503 status alone:
    // a proxy or a genuinely overloaded backend also returns 503, and showing a
    // maintenance banner for those would be a lie.
    if (
      error.response?.status === 503 &&
      (error.response?.data as { code?: string } | undefined)?.code === "maintenance_mode"
    ) {
      const data = error.response.data as { detail?: string };
      window.dispatchEvent(
        new CustomEvent<MaintenanceBlockedDetail>("auth:maintenanceBlocked", {
          detail: { message: data?.detail ?? "" },
        }),
      );
    }
    return Promise.reject(error);
  },
);

export default client;

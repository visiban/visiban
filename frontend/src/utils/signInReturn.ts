/**
 * Where to send a user after sign-in (#3341).
 *
 * A link opened while signed out (a board with sort and filters in its query) is remembered under
 * the sessionStorage key `returnTo`, so every sign-in path (password, OAuth/OIDC return)
 * can come back to it, whether or not the user has a default board.
 */
export const RETURN_TO_KEY = "returnTo";

/** Where the backend sends a first provider sign-in that needs a human (#1318). */
export const WELCOME_PATH = "/welcome";

/** Routes a signed-out visitor can open without signing in, or that manage their own return. */
const NOT_REMEMBERED = ["/login", "/join/", "/share/", "/confirm-email/", "/forgot-password", "/reset-password/", WELCOME_PATH];

/**
 * Same-origin in-app paths only. A value such as `//evil.example`, `/\evil.example`, or
 * `https://evil.example` returns null, so a tampered sessionStorage entry can never act as an open redirect.
 */
export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  // Control characters (tab, newline) are stripped by URL parsers and can turn "/\t/host" into "//host".
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

/**
 * Remember the opened link for after sign-in. A newer link replaces an older one (sessionStorage survives
 * reloads in the tab), but never a `/join/` entry: JoinPage is the only other writer and manages its own.
 */
export function rememberSignedOutPath(loc: { pathname: string; search: string; hash: string }): void {
  const { pathname } = loc;
  if (pathname === "/" || NOT_REMEMBERED.some((p) => pathname.startsWith(p))) return;
  const path = safeReturnPath(`${pathname}${loc.search}${loc.hash}`);
  if (!path) return;
  try {
    const existing = sessionStorage.getItem(RETURN_TO_KEY);
    if (!existing?.startsWith("/join/")) sessionStorage.setItem(RETURN_TO_KEY, path);
  } catch {
    // Storage blocked: the link simply is not remembered.
  }
}

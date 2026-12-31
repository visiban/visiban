/**
 * Browser round trips to a sign-in provider (#1314).
 *
 * The backend starts each one and answers the provider's URL; the browser then
 * goes there with a real navigation, because the provider has to be visited.
 */
import { startConnectedAccount, startProviderReauthentication, startProviderSignIn } from "../api/auth";

/**
 * Start signing in with `provider`, signed out (#3655). `inviteToken` goes
 * along so that a new account can be created on an invite-only site. Rejects
 * like `startProviderConnect`; `stillWanted` works as in `startProviderReauth`.
 */
export async function startProviderLogin(
  provider: string,
  inviteToken: string | undefined,
  stillWanted: () => boolean,
): Promise<void> {
  const { authorization_url: authorizationUrl } = await startProviderSignIn(provider, inviteToken);
  if (!stillWanted()) return;
  navigateToProvider(authorizationUrl);
}

/**
 * Start connecting `provider` to the signed-in account.
 *
 * Asks the backend to start the round trip (#2233), then navigates the
 * browser to the provider URL it answers with a top-level GET. The start is a
 * CSRF-protected API write, never a GET link: connecting changes the account,
 * so it must not be triggerable by a cross-site link (the backend never
 * enables SOCIALACCOUNT_LOGIN_ON_GET). It used to be a hidden form POST to
 * allauth's login view, which Django refused when VITE_API_URL is another
 * origin and the SPA host sends `Referrer-Policy: same-origin` (the POST
 * carried `Origin: null`). The backend returns the browser to /settings with
 * `?connected=` or `?connect_error=`.
 *
 * For an account with a password, the backend first sends the browser to
 * allauth's password confirmation page, then its Continue page, and the user
 * goes through the provider a second time (no second Connect click). Those
 * pages are served by the backend, from `backend/templates/`.
 *
 * Rejects when the start fails (the caller shows the error) or when the
 * answer is not an http(s) URL, so a `javascript:` value is never navigated.
 */
export async function startProviderConnect(provider: string): Promise<void> {
  const { authorization_url: authorizationUrl } = await startConnectedAccount(provider);
  navigateToProvider(authorizationUrl);
}

/**
 * Sign in again with a connected `provider`, then come back to `returnTo`
 * (#2065). Nobody is signed out: the backend only records the fresh sign-in.
 * Rejects like `startProviderConnect`. `stillWanted` is asked once the backend
 * answers: false (the user canceled meanwhile) means don't navigate.
 */
export async function startProviderReauth(provider: string, returnTo: string, stillWanted: () => boolean): Promise<void> {
  const { authorization_url: authorizationUrl } = await startProviderReauthentication(provider, returnTo);
  if (!stillWanted()) return;
  navigateToProvider(authorizationUrl);
}

function navigateToProvider(authorizationUrl: string): void {
  const url = new URL(authorizationUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Refusing to navigate to a non-http(s) provider URL");
  }
  window.location.assign(url.href);
}

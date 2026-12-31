# ADR 0041: Provider sign-in starts through the API

| | |
|---|---|
| **Status** | Accepted, implemented in 1.3 (#3655). 2026-12-31. |
| **Date** | 2026-12-31 |
| **Issues** | #3655 (related: #2233, #2065) |

**The question:** The login page and invite links sent the browser to `/accounts/<provider>/login/`. Because `SOCIALACCOUNT_LOGIN_ON_GET` is off, allauth answers that link with a page that asks the person to press **Continue** before it goes to the provider. How can sign-in go straight to the provider while a plain link still can't start one?

**Options considered:**

- **A. Turn `SOCIALACCOUNT_LOGIN_ON_GET` on.** One setting, but then a link on any site starts a sign-in. Never.
- **B. Restyle the Continue page.** The extra step stays.
- **C. Start the sign-in through the API, as Connect account does** ([ADR 0033](0033-connect-account-via-api.md)). `POST /api/v1/auth/providers/{provider}/login/` runs allauth's `provider.redirect(process="login")` and returns the provider's URL. The web app then navigates there.

**Decision:** C. Four points differ from ADR 0033, because the caller is signed out:

- **The CSRF token is required of an anonymous caller.** The view authenticates nobody, so DRF would skip its CSRF check. The view makes the check itself, before the rate limit and before it touches the session. `GET /api/v1/auth/providers/`, which both pages load first, sets the cookie.
- **A token, not only a trusted origin.** Login and registration compare the origin alone ([Rule 30](../development/security-invariants-accounts.md)), because scripts post credentials there and read a token from the answer. A script has no use for this endpoint: only the browser whose session holds the state can finish. Django's CSRF check compares the origin as well, so a second check would add only a second error shape.
- **The rate limit opens when the cache is down.** `provider_sign_in` allows 20 starts a minute for each address. The other named limits refuse requests while the cache can't be reached, because they slow down guessing. A start proves nothing and grants nothing, and refusing it would lock out an admin who can only sign in with a provider.
- **No fallback for two hostnames.** When the web app and the API use two hostnames, the web app can read the CSRF cookie only with `CSRF_COOKIE_DOMAIN` (#3579). Every signed-in write already needs that setting there, so provider sign-in now needs it too.

The pending invite follows the sign-in that is starting: a start with an invite token stores it, and a start without one leaves none pending. The API start and allauth's own login URL share one function for this, `accounts/adapter.py` `set_pending_invite`. The answer never says whether an invite is good, because that would tell a signed-out caller which tokens exist. The callback decides, as before.

**Why:** it removes the extra page without giving up what the page is for, and it reuses the pattern, the callback and the registered callback URLs that already exist.

**Yes, but:** allauth's start at `/accounts/<provider>/login/` stays mounted, with its Continue page. The password confirmation before a connect leads there, and so do old bookmarks. Two tabs that start sign-ins with different invites share one session, so the last start wins. Generic OIDC fetches the provider's discovery document on every start, as it did before.

To go back, make the buttons in `frontend/src/components/Auth/ProviderButtons.tsx` links to allauth's URL again. The endpoint is additive and can stay.

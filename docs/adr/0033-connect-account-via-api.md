# ADR 0033: Connect account starts through the API

| | |
|---|---|
| **Status** | Accepted, implemented in 1.3 (#2233, split from #2045). 2026-12-13. |
| **Date** | 2026-12-13 |
| **Issues** | #2233, #2045 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** The Security tab's "Connect account" used to post a hidden form to `${VITE_API_URL}/accounts/<provider>/login/?process=connect`. When `VITE_API_URL` is another origin and the SPA host sends `Referrer-Policy: same-origin` (#1531), that cross-origin navigation POST carries `Origin: null`. `null` never matches a trusted origin, so Django's CSRF check refuses it with `403`. How should Connect work without depending on the SPA's referrer policy?

**Options considered:**

- **A. Relax the policy just before submitting** (a `<meta name="referrer">` changed at runtime). Frontend only, but it depends on every browser honoring a meta tag changed after load (unverified in Safari), and it weakens #1531 on exactly the page that holds account state.
- **B. Serve the SPA same-origin.** Already the default for Compose and Helm, so it is good documentation but not a fix for split-origin installs.
- **C. Start the connect server-side through an authenticated API call.** `POST /api/v1/auth/me/connected-accounts/{provider}/connect/` runs allauth's own `provider.redirect(process="connect")` and returns the provider URL. The SPA then navigates there with a top-level GET.
- **Trusting `null`.** Never. It would trust every sandboxed iframe, `data:` page and privacy-redirected request.

**Decision:** C. The start is an ordinary API write: CORS fetch, cookie session, `X-CSRFToken`, and a trusted `Origin`. A CORS request always sends its real `Origin`, whatever the referrer policy, so CSRF protection is unchanged. allauth still owns the state and PKCE verifier, which live in the caller's session exactly as with its login view. The callback, the recent-authentication check (#1710) and the connect-target rules in `SocialRegistrationAdapter.pre_social_login` run unchanged. No start token was added: the session already binds the round trip to the browser and user that began it, so a second consume-once secret would only duplicate allauth's state.

**Why:** it removes the dependency rather than working around it, keeps #1531's policy intact everywhere, and reuses allauth's start instead of re-implementing state handling.

**Yes, but:** the endpoint is session-only. A token caller is refused with `403`, because a token has no browser session to hold the state, and a leaked token must not be able to start adding a way into the account. The endpoint takes no `next` URL, so the flow always ends on `/settings` and there is nothing to redirect openly. allauth's form-POST start at `/accounts/<provider>/login/` is still mounted, for same-origin pages and the backend's own Continue page after reauthentication. Reverting means restoring the form submit in `frontend/src/utils/oauth.ts`. The endpoint is additive and can stay.

**Verification (#3146):** `frontend/e2e-real/connect-account.spec.ts` runs the whole flow in Chromium, Firefox and WebKit (Playwright's builds, not Safari itself) with the SPA and API on the same hostname and different ports, and `Referrer-Policy: same-origin` on the SPA. Two hostnames of one site need `CSRF_COOKIE_DOMAIN` (#3579), because otherwise the SPA cannot read the API's `csrftoken` cookie; `frontend/e2e-real/split-hostnames.spec.ts` covers that case.

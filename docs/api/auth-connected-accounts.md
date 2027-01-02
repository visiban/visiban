# Manage connected accounts

List, connect, re-authenticate and disconnect the sign-in providers on your own account.

**Why it matters:** disconnecting the wrong provider can cost you a way to sign in.

See [send the token](authentication.md#2-make-authenticated-requests), [Common errors](authentication.md#common-errors).

---

<a id="connected-accounts"></a>

## `GET /api/v1/auth/me/connected-accounts/`

List the sign-in providers the caller has connected. One row per provider configured on the instance, plus any provider the caller is still connected to that the operator has since removed. Added in 1.2.

**Permission:** Requires authentication. Only the caller's own accounts are listed.

**Response** `200 OK`

```json
[
  { "provider": "google", "connected": true, "email": "alice@gmail.com", "connected_at": "2026-09-30T12:00:00Z" },
  { "provider": "github", "connected": false, "email": null, "connected_at": null }
]
```

| Field | Type | Description |
|---|---|---|
| `provider` | string | `google`, `github`, `gitlab`, or `oidc`. |
| `connected` | boolean | Whether the caller has this provider connected. |
| `email` | string or null | The email the provider reported, when connected and known. |
| `connected_at` | string (ISO 8601) or null | When the provider was connected. |

**Yes, but:**

- **`email`:** `null` when not connected. Always present.
- **`connected_at`:**
    - `null` when not connected. Always present.
    - *Changed in 1.2: both `email` and `connected_at` are always present and nullable.*

Connecting is a browser round trip through the provider. The web app starts it with [`POST /api/v1/auth/me/connected-accounts/{provider}/connect/`](#connected-accounts-connect) (1.3) and then navigates to the provider URL it returns.

Posting a form (with the CSRF token) to `/accounts/<provider>/login/?process=connect` — `/accounts/oidc/oidc/login/?process=connect` for generic OIDC — still works from a page on the API's own origin. Either way the browser returns to `/settings` as described under [Auth error redirects](auth-login.md#auth-error-redirects).

For an account with a usable password, the callback first requires a recent authentication. That means a sign-in recorded by allauth's flows, or the `/accounts/reauthenticate/` page, within `ACCOUNT_REAUTHENTICATION_TIMEOUT` (default 300 seconds); a login through `POST /api/v1/auth/login/` does not count.

- Without one it redirects to `/accounts/reauthenticate/?next=/accounts/<provider>/login/?process=connect` (URL-encoded) and connects nothing. Once the password is confirmed, the browser returns to the provider's connect start to begin again.
- An identity already connected to the caller's account is not asked.
- An account without a usable password is not asked; its primary email address is sent a notice after the provider is connected.

*(1.3+)* The callback checks the session again when it saves the connection. If the session has ended since the callback started, or a forced password or username change has become due, nothing is connected and the browser goes to `FRONTEND_URL`.

Added in 1.2.

<a id="connected-accounts-connect"></a>

## `POST /api/v1/auth/me/connected-accounts/{provider}/connect/`

Start connecting a provider to the caller's account. Added in 1.3.

1. The backend runs allauth's connect start (`process=connect`) and stores the round trip's state, and its PKCE verifier when the provider uses PKCE, in the caller's session.
2. It returns the provider's authorization URL.
3. The client sends the browser there with a top-level GET.
4. The provider returns it to the backend's callback, which connects the identity to the session's user and redirects to `/settings` (see [Auth error redirects](auth-login.md#auth-error-redirects)).

This is an ordinary API write: same cookie session, same `X-CSRFToken` header and same trusted-origin check as every other `POST`.

- A client on another origin sends it as a CORS request, which always carries its real `Origin`.
- The SPA's `Referrer-Policy` doesn't affect it.
- A request whose `Origin` is `null` is refused by the CSRF check, as everywhere.

**Permission:** Requires authentication. **Interactive session only:** a request authenticated with a token (a personal access token, whatever its scopes, or the login API token) is refused with `403 Forbidden`.

The state lives in the session that started the round trip, so only that browser can finish it, and a leaked token can't start adding a way to sign in. Accounts with a forced password or username change pending are refused, like other API calls.

**Path parameter:** `provider`: `google`, `github`, `gitlab`, or `oidc`, and only when that provider is configured on the instance.

**Request body:** none. The request takes no `next` or redirect URL; the connect always ends on `/settings`.

**Response** `200 OK`

```json
{ "authorization_url": "https://github.com/login/oauth/authorize?client_id=...&redirect_uri=...&scope=...&response_type=code&state=..." }
```

| Field | Type | Description |
|---|---|---|
| `authorization_url` | string (URL) | The provider's authorization URL, built from the configured app. |

**Yes, but:** navigate the browser to it. Each call stores a new state; allauth keeps the 10 newest per session. *Changed in 1.3:* the round trip has to be finished within 10 minutes of this call.

The recent-authentication rule above still applies at the callback. An account with a usable password and no recent authentication is sent to `/accounts/reauthenticate/`. That page and the Continue page after it are served by the backend on its own origin, so the SPA's referrer policy doesn't affect them either.

| Status | Reason |
|---|---|
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | Authenticated with a token rather than an interactive session: `{"detail": "Connecting a sign-in provider is available from an interactive session only."}`. |
| `404 Not Found` | No such provider, or it isn't configured on this instance: `{"detail": "That sign-in provider isn't available."}` |
| `502 Bad Gateway` | The authorization URL couldn't be built (for example, the OIDC discovery document couldn't be fetched or is missing an endpoint): `{"detail": "Couldn't start connecting that account. Please try again."}` |

Limits and exceptions:

- **Token caller:** checked before the provider is looked up, so the answer is the same for every provider.
- **`403 Forbidden`:** also returned when the CSRF token or trusted origin check fails, or a forced change is pending.

<a id="connected-accounts-reauth"></a>

## `POST /api/v1/auth/me/connected-accounts/{provider}/reauth/`

Re-authenticate with a provider the caller's account is already connected to, then come back to a page in the web app. Added in 1.3. It is for actions that need a recent provider sign-in from an account without a password, such as [taking over a webhook](webhooks.md).

The backend starts an allauth round trip and returns the provider's authorization URL; send the browser there with a top-level `GET`.

- When the provider account that comes back is the one connected to the signed-in user, the authentication is recorded in this session.
- Nobody is signed out or in, no account is created and nothing is connected.
- The recorded authentication counts for the same window as a sign-in (`ACCOUNT_REAUTHENTICATION_TIMEOUT`, 300 seconds by default), and the action that needs it checks it again when you call it.

**Permission:** Requires authentication. **Interactive session only**, like the connect start above.

**Path parameter:** `provider`: a provider that is configured on the instance and connected to the caller's account.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `return_to` | string | yes | A path on the web app to come back to, such as `/boards/5?settings=webhooks`. |

**Yes, but:**

- **`return_to`:**
    - It must start with exactly one `/`, contain no backslash, `#`, space or control character, and be at most 512 characters.
    - Full URLs are refused. The browser returns to `FRONTEND_URL` followed by this path.

**Response** `200 OK`: `{ "authorization_url": "https://..." }`

If a different provider account comes back, nothing is recorded and the browser returns to `return_to` with `reauth_error=identity_mismatch` appended to the query string.

The callback doesn't return to `return_to` in every case:

| Situation | Where the browser goes |
|---|---|
| The session is no longer signed in | The `oauth_failed` [auth error redirect](auth-login.md#auth-error-redirects) |
| The account has since been deactivated or has a forced change pending | `FRONTEND_URL` |
| The user cancels at the provider | `return_to` with `reauth_error=canceled` |
| The provider reports an error | `return_to` with `reauth_error=failed` |
| The callback's sign-in state is missing or expired (*changed in 1.3:* it expires 10 minutes after the start) | The backend's own error page |

None of these records anything.

| Status | Reason |
|---|---|
| `400 Bad Request` | `{"return_to": ["Enter a path on this site, starting with a single slash."]}` |
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | Authenticated with a token rather than an interactive session: `{"detail": "Connecting a sign-in provider is available from an interactive session only."}`. |
| `404 Not Found` | The provider isn't configured, or isn't connected to this account: `{"detail": "That sign-in provider isn't connected to your account."}` |
| `429 Too Many Requests` | The general per-user API rate limit (5000 requests per hour by default) is used up |
| `502 Bad Gateway` | The authorization URL couldn't be built (for example, the OIDC discovery document couldn't be fetched or is missing an endpoint): `{"detail": "Couldn't start signing in with that provider. Please try again."}` |

Limits and exceptions:

- **Token caller:** the message is shared with the connect start. Checked before the provider is looked up.
- **`403 Forbidden`:** also returned when the CSRF token or trusted origin check fails, or a forced change is pending.

## `DELETE /api/v1/auth/me/connected-accounts/{provider}/`

Disconnect a provider from the caller's account. Added in 1.2.

**Permission:** Requires authentication. Only the caller's own accounts can be named. **Interactive session only** (1.2): a request authenticated with a token (a personal access token, whatever its scopes, or the login API token) is refused with `403 Forbidden`, so a leaked token cannot remove a way to sign in.

**Request body:** none.

**Response** `204 No Content` — no body. Re-fetch [`GET /api/v1/auth/me/connected-accounts/`](#connected-accounts) to show the new state.

| Status | Reason |
|---|---|
| `400 Bad Request` | Disconnecting would leave no way to sign in. `{"detail": "..."}` |
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | Authenticated with a token rather than an interactive session — `{"detail": "Disconnecting a sign-in provider is available from an interactive session only."}`. |
| `404 Not Found` | The caller has no account connected for that provider |

**Yes, but:**

- **No way to sign in:** that means no password and no other provider, or — with [email confirmation required](../administration/authentication.md#require-email-confirmation) — no verified email.
- **Token caller:** checked before the provider is looked up, so the answer is the same whether or not it is connected.

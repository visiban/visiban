# Authenticate API requests with a token

Log in once, then send the returned `key` as `Authorization: Token <key>` on every request:

```bash
curl -s -X POST http://localhost:8000/api/v1/auth/login/ \
  -H "Content-Type: application/json" \
  -d '{"username": "admin", "password": "your-password"}'
# {"key": "9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"}

curl -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" http://localhost:8000/api/v1/boards/
```

An unauthenticated request gets `401 Unauthorized`, and a leaked long-lived token stays valid until you revoke it.

**Yes, but:** for scripts, prefer a Personal Access Token (`vbn_` plus 40 hex characters) over a session token. Revoke one with `DELETE /api/v1/auth/tokens/{id}/`; a password change revokes them all.

See [Obtain a token](#1-obtain-a-token), [Personal Access Tokens](auth-tokens.md#personal-access-tokens), [Scopes](auth-tokens.md#scopes), [Session authentication](#session-authentication), [Common errors](#common-errors).

Visiban supports two authentication methods: **token** (recommended for scripts and API clients) and **session** (used by the browser SPA).

Token authentication covers two token types that share the same `Authorization: Token <value>` header scheme:

- **Session tokens** — tokens issued by `POST /api/v1/auth/login/`. They have no expiry time. Invalidated on logout or password change.
- **Personal Access Tokens (PATs)** — long-lived named tokens created through the API or profile settings. Format: `vbn_` followed by 40 hex characters (44 chars total). Invalidated individually via `DELETE /api/v1/auth/tokens/{id}/`, or all at once when the user's password is changed.

!!! note "Trailing slashes on `/api/v1/auth/` routes"
    The dj-rest-auth endpoints — `login/`, `logout/`, `user/`, `password/change/`, `password/reset/`, `password/reset/confirm/`, `registration/verify-email/` and `registration/resend-email/` — accept the path with or without the trailing slash, and both forms are served by the same view with the same rate limits, scope checks and side effects.

---

## Token authentication

Log in with a username or email and password to get an API token.

**Why it matters:** the token is permanent until you log out, it is revoked, or the password changes, so store it like a password.

### 1. Obtain a token

> **Changed in 1.2** — the `username` field (and the optional `email` field) now also accepts an account's email address.

Log in to get your API token. The token is permanent until you log out or it is revoked.

!!! note
    The `username` field takes either the account's exact-case username **or** its email address (matched case-insensitively). An optional `email` field is also accepted in place of `username`.

    - A username always wins: if the value is some account's username (usernames may contain `@`), it logs in as that account, never as another account whose email happens to match.
    - An email address shared by more than one active account logs into **none** of them — it fails with the same generic error as a wrong password. Those users can still log in by username. Deactivated accounts don't count toward the match.
    - Failed attempts by username and by email count toward one lockout for the account. A deliberate consequence: someone who already knows an account's username and has locked it out can tell whether a candidate email belongs to that same account, because it gets the "Too many failed login attempts" error instead of the generic one. This is the accepted cost of not letting an attacker double their guesses by switching identifiers, and it is still bounded by the per-IP rate.
    - Accounts created via the web registration form have auto-generated usernames (derived from the email address); either identifier works for them.
    - Usernames and emails are cross-checked so one account can't switch off another's email login (**changed in 1.2**):
        - A new or changed username can't equal another active account's email.
        - A new or changed email can't equal another active account's email or any account's username.
        - All of these are compared ignoring case and surrounding spaces.

        This applies to registration, [`PATCH /api/v1/auth/me/`](auth-profile.md#patch-apiv1authme), `POST /api/v1/auth/choose-username/`, and admin-created accounts.

        - Only a *change* is checked, so an account that already collides from before 1.2 can still save the rest of its profile.
        - Social/SSO signup whose IdP username collides gets a generated username instead of an error.
        - With [email confirmation required](../administration/authentication.md#require-email-confirmation), a profile email change is checked when it's confirmed rather than when it's requested, so the request itself doesn't reveal whether an address is in use. A colliding confirmation answers `409` (`email_in_use`) and the email isn't changed.
        - Rows that still collide, from before 1.2 or created outside the API, keep the rules above: the username wins, and a shared email logs into none of them.

=== "curl"
    ```bash
    curl -s -X POST http://localhost:8000/api/v1/auth/login/ \
      -H "Content-Type: application/json" \
      -d '{"username": "admin", "password": "your-password"}' \
      | python3 -m json.tool
    ```

=== "httpie"
    ```bash
    http POST http://localhost:8000/api/v1/auth/login/ \
      username=admin password=your-password
    ```

**Response**
```json
{
  "key": "9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"
}
```

Store the `key` value — this is your API token.

The request body:

| Field | Required | Description |
|---|---|---|
| `username` | One of `username` or `email` | Username or email address. |
| `email` | One of `username` or `email` | Email address. |
| `password` | Yes | Account password. |

No role or existing credential is needed. A body with no `password` returns `400` with `{"password": ["This field is required."]}`.

**Errors**

| Status | Cause |
|---|---|
| `400 Bad Request` | Wrong username/email or password — `{"non_field_errors": ["Unable to log in with provided credentials."]}`. |
| `400 Bad Request` | Locked out — `{"non_field_errors": ["Too many failed login attempts. Try again later."]}`. |
| `400 Bad Request` | The account's email address is not confirmed, with email confirmation required — `{"non_field_errors": ["E-mail is not verified."], "code": "email_unverified"}`. The `code` is *1.3+*. |
| `403 Forbidden` *(1.3+)* | `{"detail": "...", "code": "untrusted_origin"}`: a web page on an origin this instance does not trust sent the request. |
| `429 Too Many Requests` | Per-IP request-volume ceiling exceeded (`LoginRateThrottle`, 20/hour) |

**Yes, but:**

- **Wrong username/email or password:** the response is identical whether the identifier is unknown, ambiguous, or the password is wrong.
- **Email address not confirmed:** sent only when the password is right. *Changed in 1.3:* it also emails a confirmation link to the account's email address, at most one every 3 minutes and 5 an hour per address. Links sent earlier keep working. An account with no email gets no link. No other `400` here has a `code`. See [which address must be confirmed](../administration/authentication.md#which-address-must-be-confirmed).
- **Locked out:**
    - Either of two rates tripped:
        - the per-account rate (5 failed attempts / 5 min; failures by username and by email count together, and a lockout tripped through one identifier blocks the other). *Changed in 1.3:* the [Django admin sign-in page](../administration/django-admin.md#failed-sign-ins) counts in the same limit
        - the per-IP rate (10 failed attempts / min from that IP, across ANY accounts). *Changed in 1.3:* IPv6 addresses are counted per `/64` network.
    - Both return the same message, so the response does not say which (see [Rate limiting](../architecture/deployment.md#rate-limiting)).
    - While either is active the correct password is refused too, even for an account that never failed but shares an IP (e.g. behind a NAT) with one that tripped the per-IP rate.
    - The **per-account** lockout has two early-recovery paths: a successful password reset clears it, or a site admin clears it via `POST /api/v1/admin/users/{id}/clear-lockout/` (see [Admin API](admin-users.md#post-apiv1adminusersidclear-lockout)).
    - The **per-IP** rate has no early recovery and none is planned. It is shared across every account attempted from that IP, so clearing it on demand for one account would clear it for all and undermine the protection.
- **`untrusted_origin`** *(since 1.3)*:
    - A browser names the page's origin in the `Origin` header. It must be the API's own origin or one listed in `CSRF_TRUSTED_ORIGINS`, which defaults to `CORS_ALLOWED_ORIGINS`.
    - Scripts and native clients that send no `Origin`, `Sec-Fetch-Site` or `Referer` header are not affected.
    - The refusal does not count toward the sign-in limits. [Registration](auth-registration.md#post-apiv1authregistration) follows the same rule.
- **`429 Too Many Requests`:** this is a separate DRF throttle, independent of the two `login_failed` lockouts above.

---

### `POST /api/v1/auth/logout/`

Sign out: end the session and delete the account's login token.

**Who can call it:** anyone. With a session or the login token it acts on that account; without a credential it does nothing and still returns `200`.

*Changed in 1.3.* A [personal access token](auth-tokens.md#personal-access-tokens), whatever its scopes, is refused with `403 Forbidden` and nothing is deleted. To stop using an access token, [revoke it](auth-tokens.md#delete-apiv1authtokensid).

**Request:** no body.

```bash
curl -s -X POST http://localhost:8000/api/v1/auth/logout/ \
  -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"
```

**Response** `200 OK`

```json
{ "detail": "Successfully logged out." }
```

**Errors**

| Status | Cause |
|---|---|
| `401 Unauthorized` | The token sent is not valid (for example, already logged out). |
| `403 Forbidden` | The request was made with a personal access token *(1.3+)*. A browser session request without a valid CSRF token gets `403` too. |
| `405 Method Not Allowed` | Any method other than `POST`. |

**Yes, but:**

- An account has one login token, so logging out signs out every client that uses it.
- Logout does not revoke personal access tokens. To revoke one, use [`DELETE /api/v1/auth/tokens/{id}/`](auth-tokens.md#delete-apiv1authtokensid).

---

### 2. Make authenticated requests

Pass the token in the `Authorization` header using the `Token` scheme.

!!! note
    Visiban uses the prefix `Token`, not `Bearer`, for both session tokens and Personal Access Tokens. A PAT header looks like:
    `Authorization: Token vbn_0123456789abcdef0123456789abcdef01234567`

    The one exception is the [MCP server](mcp.md) at `/mcp`, which requires `Bearer` because the Model Context Protocol specification mandates it. The schemes are not interchangeable, but they resolve the same Personal Access Token records, so revoking a token revokes it for both.

=== "curl"
    ```bash
    # List boards
    curl -s http://localhost:8000/api/v1/boards/ \
      -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" \
      | python3 -m json.tool

    # Get full board state
    curl -s http://localhost:8000/api/v1/boards/1/full/ \
      -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"

    # Create a card (POST with JSON body)
    curl -s -X POST http://localhost:8000/api/v1/boards/1/cards/ \
      -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" \
      -H "Content-Type: application/json" \
      -d '{"title": "Fix bug", "column": 2, "swimlane": 1}'

    # Move a card
    curl -s -X POST http://localhost:8000/api/v1/boards/1/cards/42/move/ \
      -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" \
      -H "Content-Type: application/json" \
      -d '{"column_id": 3, "swimlane_id": 1, "position": 0}'
    ```

=== "httpie"
    ```bash
    # List boards
    http http://localhost:8000/api/v1/boards/ \
      "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"

    # Create a card
    http POST http://localhost:8000/api/v1/boards/1/cards/ \
      "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" \
      title="Fix bug" column:=2 swimlane:=1

    # Move a card
    http POST http://localhost:8000/api/v1/boards/1/cards/42/move/ \
      "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b" \
      column_id:=3 swimlane_id:=1 position:=0
    ```

=== "Python"
    ```python
    import requests

    BASE = "http://localhost:8000"
    TOKEN = "9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"
    headers = {"Authorization": f"Token {TOKEN}"}

    # List boards
    boards = requests.get(f"{BASE}/api/v1/boards/", headers=headers).json()

    # Move a card
    requests.post(
        f"{BASE}/api/v1/boards/1/cards/42/move/",
        headers=headers,
        json={"column_id": 3, "swimlane_id": 1, "position": 0},
    )
    ```

---

### 3. Log out / invalidate the token

```bash
curl -s -X POST http://localhost:8000/api/v1/auth/logout/ \
  -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"
```

This deletes the token server-side. Any further requests with it will receive `401 Unauthorized`.

---

## Session authentication

Cookie sessions for the browser SPA.

**Watch out:** every `POST`, `PATCH`, `PUT`, and `DELETE` needs the `X-CSRFToken` header. Scripts should use token auth instead.

The browser SPA uses cookie-based sessions with CSRF protection: every mutating request (`POST`, `PATCH`, `PUT`, `DELETE`) must include the `X-CSRFToken` header. Scripts and other non-browser clients should use token auth instead.

=== "curl"
    ```bash
    # Step 1 — log in and save cookies + extract CSRF token
    curl -s -c cookies.txt -X POST http://localhost:8000/api/v1/auth/login/ \
      -H "Content-Type: application/json" \
      -d '{"username": "admin", "password": "your-password"}'

    CSRF=$(grep csrftoken cookies.txt | awk '{print $7}')

    # Step 2 — use session cookie + CSRF token for mutating requests
    curl -s -b cookies.txt \
      -H "X-CSRFToken: $CSRF" \
      -H "Content-Type: application/json" \
      -X POST http://localhost:8000/api/v1/boards/ \
      -d '{"name": "My Board"}'
    ```

---

## Common errors

| Status | Cause | Fix |
|---|---|---|
| `401 Unauthorized` | Missing or invalid token | Check the `Authorization` header format: `Token <key>`. For PATs, ensure the full `vbn_...` value is used. |
| `403 Forbidden` | Valid token but insufficient role | Check the user's role on the board/group |
| `403 Forbidden` (CSRF) | Session auth without CSRF token | Include `X-CSRFToken` header, or switch to token auth |
| `429 Too Many Requests` | A DRF throttle scope was exhausted (rates per endpoint on each page; defaults in [Rate limits](index.md#rate-limits)) | Wait for the number of seconds in the `Retry-After` header, then retry |
| `403 Forbidden` (`must_change_password`) | Admin set a forced password-change flag on this account | Change the password via `POST /api/v1/auth/change-password/` (or `POST /api/v1/auth/password/change/`) to clear the flag; all other endpoints are blocked until then |
| `403 Forbidden` (`must_change_username`) | Account's auto-generated username collided during migration | Call `POST /api/v1/auth/choose-username/` — the response body is `{"detail": "You must choose a new username before continuing."}`; there is no `code` key, so check `must_change_username` on `GET /api/v1/auth/me/` |
| `404 Not Found` (PAT delete) | Token ID not found or belongs to another user | Verify the token ID from `GET /api/v1/auth/tokens/` |

---

## More tasks

<a id="personal-access-tokens"></a>
<a id="get-apiv1authtokens"></a>
<a id="post-apiv1authtokens"></a>
<a id="post-apiv1authws-ticket"></a>
<a id="get-apiv1authtokenspolicy"></a>
<a id="delete-apiv1authtokensid"></a>
<a id="scopes"></a>
<a id="non-hierarchical-by-design"></a>
<a id="resolution-order"></a>
<a id="error-semantics"></a>
<a id="tokens-cannot-mint-tokens"></a>
<a id="session-only-account-security-endpoints"></a>
<a id="legacy-tokens"></a>
<a id="scopes-never-widen-access"></a>

- [Access tokens](auth-tokens.md): create a Personal Access Token or WebSocket ticket, read the token lifetime policy and limit a token with scopes.

<a id="oauth-providers"></a>
<a id="get-apiv1authproviders"></a>
<a id="auth-error-redirects"></a>
<a id="forgot-password"></a>
<a id="post-apiv1authpasswordreset"></a>
<a id="post-apiv1authpasswordresetconfirm"></a>
<a id="change-password"></a>
<a id="post-apiv1authchange-password"></a>
<a id="rate-limits-for-password-change"></a>
<a id="api-token-on-password-change"></a>
<a id="post-apiv1authpasswordchange"></a>
<a id="choose-username"></a>
<a id="post-apiv1authchoose-username"></a>

- [Sign-in and passwords](auth-login.md): list OAuth providers, reset or change a password and choose a new username.

<a id="site-configuration"></a>
<a id="get-apiv1authsite-config"></a>
<a id="registration"></a>
<a id="post-apiv1authregistration"></a>
<a id="open-mode"></a>
<a id="an-address-that-is-already-in-use"></a>
<a id="invite-only-mode"></a>
<a id="post-apiv1authregistrationverify-email"></a>
<a id="get-accountsconfirm-emailkey"></a>
<a id="post-apiv1authregistrationresend-email"></a>

- [Registration and site config](auth-registration.md): register an account, confirm its email address and read the public instance settings.

<a id="user-search"></a>
<a id="get-apiv1userssearchquery"></a>
<a id="user-profile"></a>
<a id="frozen-instance-flags-on-authuser"></a>
<a id="get-apiv1authme"></a>
<a id="patch-apiv1authme"></a>
<a id="get-apiv1authuser-put-apiv1authuser-patch-apiv1authuser"></a>
<a id="get-apiv1authuser--put-apiv1authuser--patch-apiv1authuser"></a>
<a id="delete-apiv1authmepending-email"></a>
<a id="delete-apiv1authmepending-connect"></a>
<a id="post-apiv1authmenoticeskeydismiss"></a>
<a id="post-apiv1authmepending-emailresend"></a>

- [User profile](auth-profile.md): read and update the signed-in profile, change the email address, dismiss notices and search users.

<a id="connected-accounts"></a>
<a id="get-apiv1authmeconnected-accounts"></a>
<a id="connected-accounts-connect"></a>
<a id="post-apiv1authmeconnected-accountsproviderconnect"></a>
<a id="connected-accounts-reauth"></a>
<a id="post-apiv1authmeconnected-accountsproviderreauth"></a>
<a id="delete-apiv1authmeconnected-accountsprovider"></a>

- [Connected accounts](auth-connected-accounts.md): list, connect, re-authenticate and disconnect sign-in providers.

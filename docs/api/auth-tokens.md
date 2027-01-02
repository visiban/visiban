# Create and scope Personal Access Tokens

Create, list and revoke Personal Access Tokens, and limit what each one may do with scopes.

**Why it matters:** scripts and CI should use a token that can do only what they need.

See [send the token](authentication.md#2-make-authenticated-requests), [Common errors](authentication.md#common-errors).

---

## Personal Access Tokens

Personal Access Tokens (PATs) are named, long-lived tokens tied to a user account, for scripts, CI pipelines, and third-party integrations where a session login is impractical.

**Token format:** `vbn_` prefix + 40 hex characters, e.g. `vbn_0123456789abcdef0123456789abcdef01234567`.

A PAT keeps working for scripts and CI until it expires, you revoke it, or the password changes.

**Watch out:** The raw token is shown **once**, at creation; Visiban stores only a SHA-256 hash.

All of a user's PATs are revoked automatically when the password is changed or reset through the web interface, the API or the Django admin: the REST endpoints, allauth's pages under `/accounts/password/`, or an administrator setting it in the Django admin.

---

### `GET /api/v1/auth/tokens/`

List all Personal Access Tokens for the authenticated user.

**Permission:** Requires authentication.

**Response**

```json
[
  {
    "id": 1,
    "name": "CI deploy key",
    "prefix": "vbn_0123",
    "created_at": "2026-03-01T09:00:00Z",
    "last_used_at": "2026-03-24T14:22:00Z",
    "expires_at": "2027-03-01T09:00:00Z",
    "scopes": ["read", "write"]
  },
  {
    "id": 2,
    "name": "Local dev",
    "prefix": "vbn_9c1d",
    "created_at": "2026-03-10T11:30:00Z",
    "last_used_at": null,
    "expires_at": null,
    "scopes": null
  }
]
```

The response never includes the raw token value, only the first 8 characters (`prefix`) for identification.

**Response fields**

| Field | Type | Description |
|---|---|---|
| `id` | integer | Unique token ID. Used in `DELETE` requests. |
| `name` | string | Human-readable label given at creation (max 64 chars). |
| `prefix` | string | First 8 characters of the raw token — safe to display. |
| `created_at` | datetime | ISO 8601 UTC timestamp of when the token was created. |
| `last_used_at` | datetime \| null | ISO 8601 UTC timestamp of the most recent authenticated request, or `null` if never used. |
| `expires_at` | datetime \| null | ISO 8601 UTC expiry, or `null` if the token does not expire. |
| `scopes` | string[] \| null | The scopes this token carries. |

**Yes, but:**

- **`last_used_at`:** refreshed at most about once a minute, so accurate to roughly 60 seconds.
- **`scopes`:** `null` for a token created before 1.2 — see [Scopes](#scopes) below. Added in 1.2.

---

### `POST /api/v1/auth/tokens/`

Create a new Personal Access Token.

Since 1.2, a body that is not a JSON object, a non-string `name`, and an `expires_at` that is not a string, is not a real date (for example `2026-02-30T00:00:00Z`), or is any non-string value other than `null` (`0`, `false`, `[]`, `{}`) return `400 Bad Request` with `Invalid expires_at value.`. Only `null`, `""` or omitting the field means no expiry. An `expires_at` with no UTC offset is read as UTC.

**Permission:** Requires authentication. A user may have at most 10 active PATs.

An `mcp:read` or `mcp:write` scope is granted from an interactive session only (**changed in 1.3**): sign in to the web app and create the token in **Settings > Access tokens**. A request authenticated with a token (a pre-1.2 PAT or the login API token) can create a token with the other scopes.

Log in, then create the token with the returned `key`:

```bash
KEY=$(curl -s -X POST http://localhost:8000/api/v1/auth/login/ \
  -H "Content-Type: application/json" \
  -d '{"username": "admin", "password": "your-password"}' \
  | python3 -c 'import sys, json; print(json.load(sys.stdin)["key"])')

curl -s -X POST http://localhost:8000/api/v1/auth/tokens/ \
  -H "Authorization: Token $KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "CI deploy key", "scopes": ["read", "write"]}'
```

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | Yes | A label for the token (1–64 characters). |
| `expires_at` | datetime | No (required when the site sets a maximum lifetime, 1.3+) | ISO 8601 expiry. |
| `scopes` | string[] | No | Scopes to grant. |

**Yes, but:**

- **`expires_at`:**
    - Must be in the future and at most 1 year from now. Omit for a non-expiring token.
    - *(1.3+)* when a site admin sets a maximum token lifetime of N days ([`pat_max_lifetime_days`](admin-settings.md#get-apiv1adminsettings)), it is required and must fall on or before the UTC date N days from now. A date-only value such as `2026-12-31` is midnight UTC.
    - Read the limits from [`GET /api/v1/auth/tokens/policy/`](#get-apiv1authtokenspolicy).
- **`scopes`:** must be a non-empty subset of `read`, `write`, `admin`, `mcp:read`, `mcp:write`. Defaults to `["read", "write"]` when omitted. Added in 1.2.
    - *(1.3+)* `mcp:read` and `mcp:write` need an interactive session.

```json
{
  "name": "CI deploy key",
  "expires_at": "2027-03-01T09:00:00Z",
  "scopes": ["read", "write"]
}
```

**Response** `201 Created`

The response includes a one-time `token` field containing the raw `vbn_` value. **Store it immediately — it cannot be retrieved again.**

```json
{
  "id": 3,
  "name": "CI deploy key",
  "prefix": "vbn_0123",
  "token": "vbn_0123456789abcdef0123456789abcdef01234567",
  "created_at": "2026-03-24T15:00:00Z",
  "last_used_at": null,
  "expires_at": "2027-03-01T09:00:00Z",
  "scopes": ["read", "write"]
}
```

**Errors**

| Status | Reason |
|---|---|
| `400 Bad Request` | `name` missing, empty, or longer than 64 characters |
| `400 Bad Request` | `expires_at` is in the past |
| `400 Bad Request` | `expires_at` is more than 1 year from now |
| `400 Bad Request` | *(1.3+)* The site sets a maximum lifetime of N days and `expires_at` is missing or too late |
| `400 Bad Request` | User already has 10 active tokens |
| `400 Bad Request` | `scopes` contains an unrecognized value, or is an empty list |
| `401 Unauthorized` | Request is not authenticated, or the credential it was authenticated with is no longer valid (for example it was changed or revoked while the request was in flight); a retry with the current credential succeeds |
| `403 Forbidden` | The request was authenticated with a *scoped* PAT — scoped tokens cannot create tokens (see [Scopes](#scopes)) |
| `403 Forbidden` | *(1.3+)* `scopes` includes `mcp:read` or `mcp:write` and the request was authenticated with a token rather than an interactive session: `{"detail": "Creating a token with an MCP scope is available from an interactive session only."}` |

Limits and exceptions:

- **Site maximum lifetime:**
    - "missing" means `expires_at` is absent, `null` or `""`. The body is `{"detail": "This site requires access tokens to expire within N days. Choose an expiry date."}`.
    - "too late" means it falls after the UTC date N days from now. The body is `{"detail": "Token expiry cannot be more than N days from now on this site."}`.
    - Existing tokens are not affected.

---

### `POST /api/v1/auth/ws-ticket/`

Mint a short-lived, single-use ticket for a WebSocket handshake. Added in 1.2.

A browser WebSocket upgrade cannot carry an `Authorization` header, and the session cookie is `SameSite=Lax`, so it is not sent cross-origin. Token-authenticated clients (native, CLI, or a front end on another origin) exchange the credential they hold for a one-shot ticket here, then pass it as the `ticket` query parameter on the upgrade. See [WebSocket API → Ticket authentication](websocket-connecting.md#ticket-authentication-since-12).

**Permission:** Requires authentication. Accepts any supported credential — PAT, session token, or session cookie.

A *scoped* PAT must hold both `read` and `write` (**changed in 1.3**): minting a ticket is a `POST`, which needs `write` (see [Scopes](#scopes)), and the socket it opens delivers board and group events, which need `read`. A token with only one of the two cannot open a WebSocket. Legacy tokens (created before 1.2, `scopes` unset) keep full authority here as everywhere else.

**Request body:** none.

**Response** `201 Created`

The `ticket` is returned here and never again.

```json
{
  "ticket": "sW9qL2v8dYb1rKp4mNx7cT0zQe3fA6hJ5uV8iO1lP2g",
  "expires_at": "2026-09-14T10:15:30Z"
}
```

| Field | Type | Description |
|---|---|---|
| `ticket` | string | The credential to pass as `?ticket=` on the WebSocket upgrade. Single use. |
| `expires_at` | datetime | ISO 8601. 30 seconds after issuance. |

The ticket authenticates only: board and group membership is still enforced on every connection, so a non-member's ticket is closed with `4003`. The account-state checks that apply to REST and MCP (pending password or username change) also apply to board and group sockets, at connect and on every access re-check, with close code `4003`.

The ticket is bound to the credential that minted it (since 1.2).

- If that credential is revoked before the ticket is spent (the session logs out, the PAT is deleted or expires, or the session token is deleted), the handshake closes with `4001`. Since 1.3 your client receives the code, right after the connection opens; see [How a refused handshake reaches the client](websocket-connecting.md#how-a-refused-handshake-reaches-the-client).
- Once the socket is open, the server closes it with `4003` within the access re-check window after logout, password change, or credential revocation.

See [WebSocket API → Credential revocation](websocket-delivery.md#credential-revocation-since-12).

**Errors**

| Status | Reason |
|---|---|
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | The request was authenticated with a scoped PAT that does not hold both `read` and `write`. When `read` is missing (1.3+), the body is `{"detail": "This token does not carry the scope required for this endpoint."}` |
| `403 Forbidden` | The request was authenticated by a credential the server cannot re-validate later |
| `405 Method Not Allowed` | Any method other than `POST` |
| `429 Too Many Requests` | Per-user rate limit exceeded (60/minute in production) — back off rather than retrying immediately |

**Yes, but:**

- **Cannot re-validate:** such a credential cannot be bound to a ticket (`"This credential cannot be used to open a WebSocket."`). Session cookies, PATs, and session tokens are always accepted.

---

### `GET /api/v1/auth/tokens/policy/`

> **Added in 1.3**

The token lifetime policy that [`POST /api/v1/auth/tokens/`](#post-apiv1authtokens) enforces, so a client can show it before creating a token.

- Any signed-in user can read it, with the same gates as `GET /api/v1/auth/tokens/` (a scoped token needs no particular scope).
- Anonymous requests get `401`.
- It follows the 1.0 compatibility rules: fields may be added, never removed.

```json
{
  "max_lifetime_days": 90,
  "default_lifetime_days": 30,
  "hard_max_lifetime_days": 365,
  "max_tokens": 10
}
```

| Field | Type | Description |
|---|---|---|
| `max_lifetime_days` | integer\|null | Site maximum lifetime of a new token, in days. |
| `default_lifetime_days` | integer\|null | Expiry the token form pre-fills, in days from today. |
| `hard_max_lifetime_days` | integer | Built-in ceiling on any expiry, whatever the site policy says (`365`). |
| `max_tokens` | integer | Maximum number of tokens per account (`10`). |

**Yes, but:**

- **`max_lifetime_days`:** `null` (the default) means no site maximum: `expires_at` may be omitted.
- **`default_lifetime_days`:** `null` means none. The API never applies it: it is a form default only.

Site admins set the policy with [`PATCH /api/v1/admin/settings/`](admin-settings.md#patch-apiv1adminsettings).

### `DELETE /api/v1/auth/tokens/{id}/`

Revoke a Personal Access Token. The token is immediately invalidated and cannot be used for further requests.

**Permission:** Requires authentication. Users can only revoke their own tokens.

**Response** `204 No Content`

**Errors**

| Status | Reason |
|---|---|
| `403 Forbidden` | The request was authenticated with a *scoped* PAT — scoped tokens cannot revoke tokens |
| `404 Not Found` | Token does not exist, or belongs to a different user |

!!! note
    A missing token and another user's token both return `404 Not Found`, not `403 Forbidden`, which prevents user enumeration (IDOR prevention).

---

## Scopes

> **Added in 1.2**

Limit what each Personal Access Token may do.

**Watch out:** tokens created before 1.2 carry no scopes. They are refused once the operator turns on `PAT_REFUSE_LEGACY_TOKENS`.

Every Personal Access Token created from 1.2 onward carries an explicit scope list. A request is authorized only if the token holds **every** scope it requires.

| Scope | Required for |
|---|---|
| `read` | Any `GET`, `HEAD` or `OPTIONS` request to the REST API. A `HEAD` request is answered as the `GET` of the same URL, without a body |
| `write` | Any `POST`, `PUT`, `PATCH` or `DELETE` request to the REST API. `POST /api/v1/auth/ws-ticket/` and creating or emailing a board, group or site invite also need `read` (1.3+) |
| `admin` | Any request to `/api/v1/admin/*`, **in addition to** the verb scope above |
| `mcp:read` | Any request to the MCP transport at `/mcp` (see [MCP server](mcp.md)) |
| `mcp:write` | Required, **in addition to** `mcp:read`, to call an MCP write tool (`create_card`, `move_card`, `update_card`, `archive_card`, `block_card`, `unblock_card`, `set_dimension_plan`) |

### Non-hierarchical by design

No scope implies any other. Concretely:

- `admin` does not grant `read` or `write`
- `write` does not grant `read`
- neither `read` nor `write` grants `mcp:read`
- `mcp:read` does not grant `mcp:write`

Requirements **compose**. `GET /api/v1/admin/settings/` requires `{admin, read}`; `PATCH /api/v1/admin/settings/` requires `{admin, write}`.

```bash
# Fails with 403 — the token has `admin` but the request is also a read.
curl -s https://your-instance.example.com/api/v1/admin/settings/ \
  -H "Authorization: Token vbn_admin_scope_only"
# {"detail": "This token is missing the required scope: read."}
```

### Resolution order

For a request authenticated with a PAT:

1. If the token has **no scopes recorded** (`scopes: null` — created before 1.2), it is allowed anywhere on the REST API, unless the operator has set `PAT_REFUSE_LEGACY_TOKENS` (see [Legacy tokens](#legacy-tokens)). It is refused by `/mcp`.
2. If the token's scope list is **empty** (`[]`), every request is refused. An empty list is an explicit grant of nothing, not a wildcard.
3. Otherwise the token must hold every scope the endpoint requires, per the table above.

### Error semantics

A scope failure is **`403 Forbidden`**, never `401 Unauthorized`: the credential is valid, only its authority is insufficient, and re-authenticating will not change that. Do not retry a `403` with fresh credentials.

The `detail` message names the missing scope, except where an endpoint adds its own requirement: a [`ws-ticket`](#post-apiv1authws-ticket) or invite request without `read` gets a general message. It never echoes the scopes the token holds.

### Tokens cannot mint tokens

A scoped token cannot call `POST /api/v1/auth/tokens/` or `DELETE /api/v1/auth/tokens/{id}/`; otherwise a `read`-only token could issue itself an `admin` one. A scoped token **may** list tokens (`GET`) if it holds `read`.

Tokens created before 1.2 can still mint and revoke. Since 1.3 they, and the login API token, cannot grant an `mcp:read` or `mcp:write` scope: that takes an interactive session.

### Session-only account-security endpoints

A few account-security operations ignore token scopes: a request authenticated with a token credential (a personal access token of any scope, or the login API token) is refused with `403 Forbidden`. A `write` scope is not meant to carry authority over how the account is signed in to.

The rule applies per operation:

| Operation | When a token is refused |
|---|---|
| `DELETE /api/v1/auth/me/connected-accounts/{provider}/` | Always |
| `POST /api/v1/auth/me/connected-accounts/{provider}/connect/` | Always (1.3) |
| `POST /api/v1/auth/me/connected-accounts/{provider}/reauth/` | Always (1.3) |
| `POST /api/v1/auth/tokens/` | Only when `scopes` includes `mcp:read` or `mcp:write` (1.3); a scoped PAT is always refused |
| Setting a first password | Only for an account with no usable password |
| Changing the account email | Only when the request changes the address (sending the stored value back unchanged is accepted) |
| Changing the username | Only when the request changes it |

Two board operations follow the same rule and answer `403` with `code: "session_required"`: creating or rotating a [public share link](board-members.md#board-sharing) (1.3), and the session-only [webhook](webhooks.md) actions.

See [Connected accounts](auth-connected-accounts.md), [Change password](auth-login.md#change-password) and [`PATCH /api/v1/auth/me/`](auth-profile.md#patch-apiv1authme). Use the browser session for these.

### Legacy tokens

> **Added in 1.3**

Tokens created before 1.2 (`scopes: null`) are deprecated. The `Deprecation` value is an RFC 9745 date, the 1.2.0 GA (2026-10-31). Every REST response to a request authenticated with one carries:

```http
Deprecation: @1793404800
Link: <https://docs.visiban.com/features/personal-access-tokens/#tokens-created-before-12>; rel="deprecation"
```

There is no `Sunset` header: the cutoff is tied to a release, not a date. Each use is also logged on the server as `pat.legacy_token_used pat_id=<id> user_id=<id>`, at most once per token per hour; the token value is never logged.

When the operator sets `PAT_REFUSE_LEGACY_TOKENS=true`, a legacy token is refused on the REST API, the MCP server and an open WebSocket's credential re-check. REST answers `401 Unauthorized`:

```json
{"detail": "This token was created before scoped tokens and is no longer accepted. Create a new token with scopes."}
```

An expired legacy token, or one whose owner is inactive, keeps its own `401` message.

- The switch is off in 1.3.
- It is planned to turn on by default in 1.4.0, and setting it to `false` will keep legacy tokens working until 2.0.
- Site admins can list the remaining legacy tokens in **Admin → People → Legacy tokens** ([guide](../administration/admin-panel.md#legacy-tokens-section)) or with [`GET /api/v1/admin/legacy-tokens/`](admin-users.md#get-apiv1adminlegacy-tokens).

### Scopes never widen access

**Yes, but:** A scope only narrows what a token may do; board membership, role, and site-administrator checks still apply. An `admin`-scoped token on a non-site-admin account reaches no admin endpoint.

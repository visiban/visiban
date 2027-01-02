# Call the Visiban REST API

Send authenticated JSON requests to `/api/v1`; start with [Authentication](authentication.md).

```bash
curl -H "Authorization: Token $TOKEN" http://localhost:8000/api/v1/boards/
```

**Why it matters:** versioned REST endpoints live under the `/api/v1/` prefix. Most need a valid token or session, and an unauthenticated request gets `401`; the exceptions are public endpoints, such as the health probes, sign-in, and the public share-link board.

See the reference table below, [versioning policy](#versioning-policy), and [common conventions](#common-conventions) (errors, pagination, maintenance mode).

Visiban exposes a REST JSON API. All endpoints require an authenticated session unless noted otherwise.

**Base URL:** `http://localhost:8000/api/v1` (dev) or `https://<your-domain>/api/v1` (production)

| Reference | Description |
|---|---|
| [Authentication](authentication.md) | Login, logout, OAuth flows, session auth, Personal Access Tokens (PATs), WebSocket tickets |
| [Boards API](boards.md) | Boards, columns, swimlanes, labels, board member management, and board export/import (including Trello import, since 1.2) |
| [Cards API](cards.md) | Cards, move endpoint, comments, attachments, links, checklists, and activity |
| [Groups API](groups.md) | Groups, subgroups, group members, and invite links |
| [Notifications API](notifications.md) | List unread notifications, mark as read, and get unread count |
| [Admin API](admin.md) | Site settings, the instance-admin action log, users, and invite links — site admin only |
| [Issue Board Lens API](git-lens.md) | Read-only mirror of GitLab/GitHub issues and MRs onto a board, plus derived-pipeline columns — REST surface experimental; the WebSocket events and `git_lens_enabled` are [stable](git-lens.md#stable-contract-surfaces) |
| [MCP Server](mcp.md) | Model Context Protocol tools for AI agents to read and write boards |
| [WebSockets](websockets.md) | Full event reference and the ticket-authentication flow for the [WebSocket API](#websocket-api) below |
| [Change Feed](events.md) | Durable, resumable feed of board mutations — replay what you missed with a cursor instead of re-fetching (since 1.2) |
| [Webhooks](webhooks.md) | Board-admin-configured outbound webhooks: signed `POST` of each change-feed event, with signature verification examples (since 1.3) |
| [Health Checks](health.md) | Liveness and readiness probes for K8s / uptime monitoring |
| [Version API](version.md) | Running server version string |
| [OpenAPI Spec](openapi.md) | Machine-readable OpenAPI 3.0 spec, Swagger UI, and ReDoc |
| [API changes by release](changelog.md) | What each release added, changed and deprecated |

## WebSocket API

Visiban provides a WebSocket endpoint for real-time board updates. Clients connect per board and receive push events whenever board state changes.

### Connection

**URL pattern:** `ws://<host>/ws/boards/{board_id}/` (or `wss://` for TLS)

**Authentication:** session cookie, or a short-lived ticket (since 1.2). The browser SPA relies on the existing session cookie and needs no `Authorization` header.

Token-authenticated clients — native, CLI, or a front end on another origin — obtain a ticket from `POST /api/v1/auth/ws-ticket/` and pass it as `?ticket=`. See [WebSockets](websocket-connecting.md#ticket-authentication-since-12).

**Close codes:** since 1.3 a `4001` or `4003` sent at the handshake reaches the client as that code, right after the connection opens; a handshake `1011` reaches it as a refused upgrade (HTTP `403`). See [How a refused handshake reaches the client](websocket-connecting.md#how-a-refused-handshake-reaches-the-client).

| Code | Meaning |
|------|---------|
| `4001` | Not authenticated — no valid session, and no valid ticket |
| `4003` | Not a board member — the authenticated user does not have access to this board. |
| `4503` | Server error, retry (since 1.3) |
| `1011` | Internal error — retryable, handle it like `4503`. |

**Yes, but:**

- **`4003`:**
    - Since 1.2, it can also arrive mid-stream on an open connection, when access is lost, when the account has a pending password or username change, or when the connection's credential is revoked.
    - A later reconnect can succeed once a pending change is completed. See [Access re-check and eviction](websocket-delivery.md#access-re-check-and-eviction).
- **`4503`:** the server could not complete its mid-stream access re-check, for example during a database outage. It is not a loss of access: reconnect (the web app retries after a fixed 3-second delay; exponential backoff is tracked separately). See [Access re-check and eviction](websocket-delivery.md#access-re-check-and-eviction).
- **`1011`:** sent when the server fails unexpectedly after the handshake. Since 1.3 a failed mid-stream access re-check closes with `4503` instead.

### Message envelope

All messages from the server use the following shape:

```json
{ "event": "<event_type>", "data": {}, "event_id": 84213 }
```

`data` holds the serialized resource (card, column, swimlane, etc.) for the event. `event_id` (since 1.2) is the frame's id in the [change feed](events.md): use it to order and de-duplicate frames, never as a resume point: frames can arrive out of `event_id` order. Resume only from a feed cursor (see [How the two surfaces fit together](events.md#how-the-two-surfaces-fit-together)).

### Event types

Every event follows the `{ "event": "<event_type>", "data": { ... } }` envelope shown above. The full list of event types — board, column, swimlane, label, custom field, swimlane field, card, member, and Git Lens events — is maintained in the event pages indexed at [WebSockets → Event reference](websockets.md#event-reference).

---

## Versioning policy

All REST endpoints are served under the `/api/v1/` prefix, a literal path segment (not a header or query parameter).

- An unsupported version prefix (e.g. `/api/v2/`) returns `406 Not Acceptable` with `{"detail": "Unsupported API version. Use /api/v1/."}`, but only to an authenticated caller: an anonymous request gets `401`, and a personal access token needs the scope its HTTP method requires (see [Authentication](auth-tokens.md#scopes)).
- Any other unmatched `/api/v1/...` path returns `404` with `{"detail": "Not found."}` as JSON, with no authentication required.
- `GET /api/v1/` is the API root: it requires authentication (`401` when anonymous) and returns an empty JSON object `{}`, not an endpoint listing.

The `/api/v1/` surface is the stable 1.x contract. Breaking changes (field removals, type changes, endpoint removals) will be introduced under `/api/v2/` with at least one minor-release deprecation notice. Additive changes (new optional response fields, new optional request parameters, new endpoints) are non-breaking and may appear in any 1.x patch or minor release.

Operators and integrators may treat the `/api/v1/` surface as stable for the lifetime of all Visiban 1.x releases.

---

## Common conventions

- All endpoints return `application/json`, apart from the file downloads documented on their own pages. Endpoints have no HTML view (the [Swagger UI and ReDoc pages](openapi.md) are separate): an `Accept` header that allows only `text/html` gets `406 Not Acceptable`, and `?format=api` gets `404 Not Found` (board export still answers it with CSV)
- Write endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) require a valid CSRF token or use token-based auth
- Dates are ISO 8601 strings: `"2026-04-01"`
- Requests with no valid credentials (no session, or a missing, invalid, or expired token) return `401 Unauthorized` with a `WWW-Authenticate: Token` header. A credential that is valid but not allowed to perform the action returns `403 Forbidden`. Re-authenticating fixes a `401`; it never fixes a `403`
- Permission errors return `403 Forbidden`; missing resources return `404 Not Found`
- An account with a forced password or username change pending gets `403 Forbidden` with a body of only `{"detail": "You must change your password before continuing."}` or `{"detail": "You must choose a new username before continuing."}` (no `code`) on most authenticated endpoints, until it completes the change. See [Common errors](authentication.md#common-errors). These stay reachable:
    - the endpoints needed to clear or read the flag: `GET /auth/me/`, `GET`/`PUT`/`PATCH /auth/user/`, `POST /auth/change-password/`, `POST /auth/password/change/` and `POST /auth/choose-username/`
    - logout, the public sign-in, registration and password-reset routes, `site-config`, `providers`, invite previews, share links, health checks and the schema
- *(1.2+)* Board-scoped routes answer `404 Not Found` to a caller with no access to the board, the same as for a board that does not exist. `403 Forbidden` means the caller can see the board but their role is too low for the action

### Error responses

Many errors carry a machine-readable `code` next to the human-readable `detail`:

```json
{ "detail": "Query param 'days' must not exceed 365.", "code": "invalid_query_param" }
```

`code` is a stable string (for example `export_restricted`, `feature_disabled`, `invite_email_cap_reached`, `group_owner_protected`). When a response has a `code`, compare it rather than `detail`: the `detail` text is for people and may be reworded in any release.

Not every error has a `code`; each endpoint's page documents its error bodies. Validation errors on a request body are usually field-keyed (`{"<field>": [...]}`), but some hand-validated bodies answer `{"detail": "..."}` with no `code` instead, for example an invalid `role` on `PATCH /groups/{id}/members/{user_id}/` (`{"detail": "Must be one of: admin, member, collaborator, viewer"}`).

**Access changes that wait** *(1.3+)*. A request that changes who can reach something (board or group members, invites, a share link, a board's group, subgroups, ownership or account settings) checks the caller's role and account again right before it writes. A caller who lost the needed role or was deactivated while the request waited gets `403`, and nothing is written. Where the lost role is over a destination (a group to move a board or subgroup into), the answer is the `400` that endpoint gives for a group the caller may not use.

**Ids in URLs** *(1.3+)*. Ids in REST and WebSocket paths are read as the digits `0` to `9` only. An id written with any other digit characters answers `404`, like any other malformed id.

> **Added in 1.2**

**Bad query parameters.** The query parameters listed below answer a refused value (not an integer, out of range, not one of the allowed values, a cursor the server cannot use) with `400 Bad Request`, `{detail, code}` and `code: "invalid_query_param"`:

```json
{ "detail": "offset must not exceed 4611686018427387904.", "code": "invalid_query_param" }
```

This covers:

- `GET /boards/{id}/analytics/`: `days`, `from_date` and `to_date` (*added in 1.3*), `stalled_days`, `swimlane_id`, `label_id` and `parent_id` (`parent_id` *added in 1.3*), including a swimlane or label that is not on this board, or a `parent_id` that is not a [parent you can filter by](board-flow-metrics.md#flow-metric-parent-filter)
- `GET /boards/{id}/metrics/cycle-time/`, `.../throughput/`, `.../cumulative-flow/`, `.../wip-age/`, `.../dwell/`, `.../blocked/`, `.../attention/`, `.../swimlanes/`, `.../overview/` and `.../forecast/`:
    - `days`, `from_date`, `to_date`, `label_id` and `parent_id` (and `swimlane_id` on all but `swimlanes`), including a swimlane or label that is not on this board, or a `parent_id` that is not a [parent you can filter by](board-flow-metrics.md#flow-metric-parent-filter) (*added in 1.3*)
    - `period` on `throughput` and `overview`
    - `cards` and `by_date` on `forecast`: out of range, or not exactly one of the two (*added in 1.3*)
    - `date` on `cumulative-flow`, and `limit` there when `date` is sent (*added in 1.3*)
    - `group_by_field_id` on `swimlanes` (a swimlane field that is missing, on another board, not a dropdown or checkbox, or admin-only for a non-admin)
- `GET /boards/{id}/cards/`: `limit`
- `GET /boards/{id}/movements/`: `moved_after`, `moved_before`, `swimlane_id`, `to_column_id`, `moved_by_id` and `parent_id`
- `GET /boards/{id}/timeline/` (*added in 1.3*): `event_types`, `actor_id`, `swimlane_id`, `since`, `until`, `limit` and `cursor`
- `GET /boards/{id}/events/`: `after` and `limit`
- An `offset` above `2^62` on `GET /boards/{id}/movements/`, `GET /boards/{id}/cards/`, `GET /boards/{id}/cards/archived/` and `GET /boards/{id}/cards/{id}/timeline/`
- `GET /boards/{id}/cards/{id}/timeline/`: an unknown group in `event_types`.
- `GET /admin/action-log/`: `action`
- `GET /admin/board-invite-links/`: `status`
- `GET /cards/`: a `cursor` that cannot be decoded, or whose position is not a timestamp Postgres can store (not a valid date and time, or a UTC offset of 16 hours or more)
- A `search` containing a NUL (0x00) character on `GET /cards/`, `GET /admin/users/`, `GET /users/` and `/boards/{id}/cards/`, both the list and the card detail routes (`GET`, `PUT`, `PATCH`, `DELETE` on `/boards/{id}/cards/{id}/`), and an `exclude_type` containing one on `GET /boards/{id}/movements/`. The `detail` names the parameter: `"search must not contain NUL (0x00) characters."`
- Card filter parameters whose value fails the filter's type check, on `GET /boards/{id}/cards/` and `GET /cards/`. These also keep the field-keyed entry the board card list has answered with since 1.1, so a 1.1 client that reads it is unaffected:

```json
{ "assignee": ["Enter a number."], "detail": "assignee: Enter a number.", "code": "invalid_query_param" }
```

Branch on `code`, not on which parameter key is present.

Some parameters are clamped or ignored rather than refused; each endpoint's page says which.

**Request bodies.** Write endpoints accept `application/json`, `application/x-www-form-urlencoded` and `multipart/form-data` unless their page says otherwise (the board imports take `multipart/form-data` only).

A body that cannot be parsed answers `400 Bad Request` with `{"detail": "..."}` and no `code`. The exception is a `multipart/form-data` body too malformed for the ASGI server to read, which it refuses with a bare `400` (no body, no `Content-Type`) before the API runs ([OpenAPI schema](openapi.md)).

*(Changed in 1.3)* The JSON `400` includes a form body over one of the server's upload limits:

- more than 100 file parts
- more than 1000 fields
- for a `multipart/form-data` body, more than 2.5 MB of non-file form data

These are Django's `DATA_UPLOAD_MAX_NUMBER_FILES`, `DATA_UPLOAD_MAX_NUMBER_FIELDS` and `DATA_UPLOAD_MAX_MEMORY_SIZE` defaults. The `detail` names the limit, for example `"Multipart form parse error - The number of files exceeded settings.DATA_UPLOAD_MAX_NUMBER_FILES."`.

*(Changed in 1.3)* The same JSON `400` covers a JSON or urlencoded body over 2.5 MB in total and a request whose query string has more than 1000 parameters. Any operation can answer that `400`, so the [OpenAPI schema](openapi.md) documents a `400` on every operation.

*(Changed in 1.3)* A body over the reverse proxy's limit (35 MB in the bundled Compose nginx; the Helm chart derives it from the upload and import size caps) is refused by the proxy, which answers its own `413`, before it reaches the API.

*(Changed in 1.3)* The bundled proxies check credentials before they accept a large body. A request under `/api/` with a body of 1 MB or more, or a chunked one, gets the proxy's own `401` unless it carries a valid session or token. Outside `/api/`, a body over 1 MB gets a `413`, as it does on the board analytics routes under `/api/` (on Helm, only while `backend.analyticsProcess.enabled` is on, the default) (see [Large request bodies](../administration/limits-import.md#large-request-bodies)).

*(Changed in 1.3)* A `multipart/form-data` part whose RFC 2231 `filename*` names a codec Python cannot decode text with (`hex`, `base64`) is a `400` with `{"detail": "Multipart form parse error - unsupported charset in a part header."}` (Django 5.2.19 and later decode or ignore such a codec themselves).

### Rate limits

Requests are throttled per client with DRF throttles. A request over its limit answers `429 Too Many Requests` with `{"detail": "Request was throttled. Expected available in N seconds."}` and a `Retry-After` header (seconds); wait that long before retrying. The reverse proxy's `429` for [too many large uploads at once](../administration/limits-import.md#large-request-bodies) has no JSON body and no `Retry-After`.

Every endpoint counts against two defaults unless its page names a tighter scope:

| Scope | Default | Keyed on |
|---|---|---|
| `anon` | 300 requests/hour | Client IP, unauthenticated requests |
| `user` | 5000 requests/hour | Authenticated user, shared across every endpoint without its own scope |

Some endpoints have their own scope. This table lists every one; paths are under `/api/v1/`. A scope marked "alongside" counts against the default as well; every other scope replaces the default.

| Scope | Endpoints | Default | Keyed on |
|---|---|---|---|
| `login` | `POST auth/login/` | 20/hour | Client IP |
| `provider_sign_in` | `POST auth/providers/{provider}/login/` and the server pages `POST /accounts/{provider}/login/`, `POST /accounts/google/login/token/` and `POST /accounts/oidc/{provider_id}/logout/`, in one allowance *(since 1.3)* | 20/minute | Client IP. Not enforced while the cache is unreachable |
| `register` | `POST auth/registration/`, `POST auth/social-signup/` (1.3+) | 10/minute | Client IP. Registration counts anonymous requests only; `social-signup/` counts every request |
| `password_reset` | `POST auth/password/reset/` | 5/hour | Client IP |
| `password_reset_confirm` | `POST auth/password/reset/confirm/` | 10/hour | Client IP |
| `password_change` | `POST auth/change-password/`, `POST auth/password/change/` (alongside) | 10/hour | User, shared by the two |
| `choose_username` | `POST auth/choose-username/`; username and email changes on `PATCH auth/me/` and `PUT`/`PATCH auth/user/` (those two alongside) | 10/minute | User |
| `verify_email` | `POST auth/registration/verify-email/` | 20/hour | Client IP, anonymous requests only |
| `resend_email` | `POST auth/registration/resend-email/` | 10/hour | Client IP |
| `email_confirm_redirect` | The email-confirmation link redirect (not under `/api/v1/`) | 60/hour | Client IP, anonymous requests only |
| `socialaccount_signup_redirect` | The social-signup redirect (not under `/api/v1/`) | 60/hour | Client IP, anonymous requests only |
| `ws_ticket` | `POST auth/ws-ticket/` | 60/minute | User |
| `user_search` | `GET users/` | 30/minute | User |
| `join_group` | `GET`/`POST groups/join/{token}/` and `boards/join/{token}/` | 10/hour | Client IP |
| `share_link` | Public board share reads | 120/hour | Client IP |
| `share_link_token` | Public board share reads | 240/hour | Share token |
| `card_query` | `GET cards/`, `GET cards/mine/`, `GET cards/dimension-plans/mine/` *(the last two since 1.3)* | 120/minute | User, shared by the three |
| `board_import` | `POST boards/import/`, `POST boards/import/trello/?confirm=true`, `POST groups/import/` | 10/hour | User, shared by the three |
| `board_import_preview` | `POST boards/import/trello/` without `confirm` | 60/hour | User |
| `board_export` | `GET boards/{id}/export/`, `GET groups/{id}/export/` | 20/hour | User, shared by the two |
| `board_export_files` | `GET boards/{id}/export/` with attached files (counts against `board_export` too) | 5/hour | User |
| `attachment_upload` | `POST boards/{board_id}/cards/{id}/attachments/` (alongside) *(since 1.3)*; `ATTACHMENT_THROTTLE_UPLOAD_RATE` changes it | 120/hour | User |
| `card_link_write` | `POST`/`DELETE .../cards/{id}/parent/`, `POST .../cards/{id}/children/`, `DELETE .../cards/{id}/children/{child_id}/` (alongside) *(since 1.3)*; `CARD_LINK_THROTTLE_WRITE_RATE` changes it | 300/hour | User, shared by the four |
| `dimension_matrix` | `GET boards/{id}/dimension-matrix/` | 60/minute | User |
| `board_health_recompute` | `POST boards/{id}/health-recompute/` | 30/hour | User |
| `board_attention_counts` | `GET boards/attention-counts/` | 20/minute | User |
| `group_move_preview` | `GET groups/{id}/move-preview/` and `move-preview/people/` | 60/minute | User |
| `webhook_config` | Creating or re-pointing a board webhook (alongside) | 30/hour | User |
| `webhook_test` | A webhook test send (alongside) | 10/hour | User |
| `email_test` | `POST admin/email-settings/test/` | 5/hour | User |
| `invite_email_user` | Emailed invite links (alongside) | 10/hour | Sending user |
| `invite_email_group`, `invite_email_board` | Emailed invite links for one group or board (alongside) | 30/day | Group or board |
| `invite_email_global`, `invite_email_global_site` | Emailed invite links, instance-wide (group and board sends; site-admin sends) (alongside) | 200/day | Instance |

Each endpoint's page lists its own scope and rate. These are the production defaults; development (`DEBUG`) mode raises most of them to 9999/hour. Nothing here applies to [`/mcp`](mcp.md#rate-limiting), which has its own limiter.

**IPv6 clients** *(1.3+)*. Where a limit is keyed on the client IP, all addresses in one IPv6 /64 count as one client. IPv4 addresses, including IPv4-mapped IPv6 ones, count one by one.

**Cross-origin clients** *(1.3+)*. From an origin listed in `CORS_ALLOWED_ORIGINS`, browser code can read these response headers: `Retry-After`, `Content-Disposition` (the file name of a download), `X-Total-Count` and `X-Truncated`.

### Pagination

Most list endpoints return the **standard paginated envelope**. A client must read the list from `results`, not from the top level of the response:

```json
{
  "count": 123,
  "offset": 0,
  "page_size": 50,
  "results": []
}
```

| Query parameter | Default | Description |
|---|---|---|
| `offset` | `0` | Zero-based number of rows to skip |
| `page_size` | `50` | Rows per page. Values above `200` are clamped to `200` |

`count` is the total number of rows across all pages. The envelope carries **no** `next` or `previous` links: walk the list by increasing `offset` by `page_size` until `offset + page_size >= count`.

The following list endpoints use the standard envelope and accept `offset` and `page_size`:

- `GET /boards/`, `GET /groups/`
- `GET /boards/{id}/columns/`, `swimlanes/`, `labels/`, `custom-fields/`, `swimlane-custom-fields/`, `export-history/`, and `preview-history/` *(1.3+)*
- `GET /groups/{id}/descendant-boards/paged/` (see [Groups API](group-boards.md#get-apiv1groupsiddescendant-boardspaged))
- `GET /groups/{id}/members/paged/`, `subgroups/paged/` and `boards/paged/` *(1.3+)* (see [Groups API](groups.md))
- `GET /admin/users/`, `GET /admin/action-log/`, `GET /admin/legacy-tokens/` and `DELETE /admin/legacy-tokens/{id}/` *(1.3+)*, and `GET /admin/board-invite-links/` (see the [Admin API](admin.md))
- `GET /needs-reassignment/` *(1.3+)*, which adds a `boards` array beside `results` (see [Cards API](card-query.md#needs-reassignment-queue-since-13))

Some list endpoints deliberately **do not** use it. Check the endpoint's own page before parsing the response:

| Endpoint | Shape |
|---|---|
| `GET /cards/` | Cursor pagination: `{results, next_cursor}`. See [Cards API](card-query.md#get-apiv1cards) |
| `GET /cards/mine/` | `{count, results}`, no paging parameters: at most 50 rows *(since 1.3)*. See [Cards API](card-query.md#get-apiv1cardsmine) |
| `GET /cards/dimension-plans/mine/` | `{count, results}`, no paging parameters: at most 50 rows *(since 1.3)*. See [Cards API](card-query.md#get-apiv1cardsdimension-plansmine) |
| `GET /boards/{id}/cards/` | Bare array, capped at 200 rows, with `X-Total-Count` / `X-Truncated` headers and optional `limit` / `offset`. See [Cards API](card-crud.md#get-apiv1boardsboard_idcards) |
| `GET /boards/{id}/movements/` and `GET /boards/{id}/cards/archived/` | The standard envelope, but the page size is fixed at `50` and `page_size` is ignored; only `offset` pages |
| `GET /boards/{id}/cards/{card_id}/timeline/` | `limit` (default 50, max 200) and `offset`, with `next` / `previous` links. See [Cards API](card-history.md#timeline) |
| `GET /boards/{id}/timeline/` | Cursor pagination: `{results, next_cursor}` *(since 1.3)*. See [Board timeline](card-history.md#board-timeline) |
| `GET /boards/{id}/events/` | `{results, next_cursor}` cursor feed. See [Change Feed](events.md) |
| `GET /groups/{id}/descendant-boards/` | Bare JSON array, not paginated and **not bounded** |
| `GET /groups/{id}/members/`, `GET /groups/{id}/subgroups/`, `GET /groups/{id}/boards/` | Bare JSON array, not paginated and **not bounded**. See [Groups API](groups.md) |
| `GET /boards/{id}/cards/{card_id}/movements/`, `activities/`, `comments/`, `attachments/` | Bare JSON array of every row by default. See [Cards API](card-history.md#paging-a-cards-history-lists) |
| `GET /boards/{id}/cards/{card_id}/references/` | Bare JSON array, unpaginated. Since 1.3 |
| `GET /boards/{id}/invite-links/`, `GET /admin/invite-links/` | Bare JSON array: every pending invite plus at most the 50 most recent past ones |
| `GET /groups/{id}/invite-links/` and `GET /groups/{id}/labels/` | Bare JSON array, not paginated and not capped |
| Small, bounded lists (board saved filters; `GET /users/` (search, capped at 10 rows); sample boards and templates; notifications; personal access tokens; connected accounts; a card's checklist and relations) | Bare JSON array, not paginated |

**Yes, but:**

- **`GET /cards/mine/` and `GET /cards/dimension-plans/mine/`:** `count` is the full total.
- **`GET /boards/{id}/cards/`:**
    - A deliberate second pagination style: it keeps `limit` (not `page_size`) because the response has no envelope to carry a `count`, and the same `limit` / `total` / `truncated` vocabulary is what MCP `list_cards` exposes, so the two stay in step.
    - A negative or non-integer `offset` is `0`, like every other endpoint; a bad `limit` is a `400` with `{detail, code: "invalid_query_param"}`.
    - An `offset` above 2^62 is a `400` with `{detail, code: "invalid_query_param"}`.
- **`GET /boards/{id}/events/`:** `next_cursor` is an integer event id (pass it as `after`), and the deprecated `next` is also returned with the same value.
- **`GET /groups/{id}/descendant-boards/`:** it returns every board in the group's subtree that the caller can access, which for a top-level group can be the whole organization. Use `GET /groups/{id}/descendant-boards/paged/` for bounded pages.
- **Group `members`, `subgroups`, `boards`:**
    - `members` includes every inherited ancestor member, so a subgroup under a large root returns the root's whole membership, and `boards` can be every board in a flat organization.
    - Use the `/paged/` sibling of each (since 1.3: `members/paged/`, `subgroups/paged/`, `boards/paged/`) for `{count, offset, page_size, results}` pages.
- **Card history lists:** since 1.3, they take optional `limit` (max 200) and `offset`, and send `X-Total-Count` / `X-Truncated` headers on every response.
- **Card `references/`:** the card is capped at `REFERENCE_MAX_PER_CARD` links (default 100).
- **Board and site invite links:** since 1.3, `X-Total-Count` counts every invite and `X-Truncated` is `true` when older past ones were left out.
- **Group invite links:** they hold at most 5 active shareable links and 50 pending emailed invites per group, but also every consumed or expired link, so the list grows with use. Labels grow only as admins add them.
- **Group invite links and labels:** since 1.3, `GET /groups/{id}/invite-links/paged/` and `GET /groups/{id}/labels/paged/` return the same rows in the standard envelope.

### Ordering

The standard list endpoints accept `?ordering=<field>`, with a leading `-` for descending: `GET /api/v1/boards/` and `/groups/`, and the lists under `/api/v1/boards/{id}/` for `columns`, `swimlanes`, `labels`, `custom-fields`, `field-sets` and `swimlane-custom-fields`.

- Each endpoint's accepted fields are listed with it. Cards have their own parameter, documented under [board cards](card-crud.md#get-apiv1boardsboard_idcards) and [cross-board cards](card-query.md#get-apiv1cards).
- A value that is not listed (or not a field) is ignored, not an error, and the endpoint's default order applies.
- Several fields can be comma-separated (`?ordering=color,-name`).

The set is fixed per endpoint: a field added to a response later is not sortable unless this documentation lists it. Fields that work today stay accepted for all of 1.x.

That includes a few fields backed by a to-many relation (a column's `sub_columns`, `stage_tracks` and `entry_requirements`, a swimlane's `custom_field_values`, a field set's `swimlanes`, a group's `labels`). Sorting by one of these repeats a row once per related item, so a parent with two related rows is listed twice. They are kept only for backward compatibility; do not sort by them.

Lists that always return a fixed order (for example computed values) ignore the parameter.

### Maintenance mode (503)

> **Added in 1.2**

While a site admin has [maintenance mode](admin-settings.md#maintenance-mode) turned on, **any**
non-safe-method request (anything other than `GET`, `HEAD`, `OPTIONS`, `TRACE`) from a non-site-admin
caller — on any endpoint documented in this reference — is rejected with `503 Service Unavailable`:

```json
{ "code": "maintenance_mode", "detail": "Upgrading to 1.2 — back by 14:00 UTC." }
```

The response carries `Retry-After: 120` so clients back off rather than retry immediately.
`detail` is the operator's configured notice, or a built-in default when they left it blank.
Reads keep working, and site admins keep full read/write access regardless of how they
authenticate (session cookie or personal access token).

A small set of endpoints stay writable even during maintenance — mainly login, logout, the
password-reset/forced-change flows, the admin API itself, and the health probes. See
[Maintenance mode → endpoints that stay writable](admin-settings.md#maintenance-mode) for the exact list.
MCP write tools (`create_card`, `move_card`, `update_card`, `archive_card`, `block_card`, `unblock_card`, `set_dimension_plan`) return an equivalent
`{"error": {"code": "maintenance_mode", "detail": "..."}}` result instead of a 503 — see
[MCP Server](mcp.md#tool-errors).

### Session unavailable (503)

> **Added in 1.3**

When the server is configured to keep sessions only in the cache
(`SESSION_ENGINE` set to `django.contrib.sessions.backends.cache`) and that cache is
unavailable, a request that sends the session cookie can't be checked. Any endpoint that
authenticates with the session, or reads it, rejects such a request with
`503 Service Unavailable` instead of `401`. That is every endpoint in this reference,
public (`AllowAny`) ones included, except those that skip authentication altogether, such
as the [health probes](health.md) and the public share-link board, which answer as usual:

```json
{ "code": "session_unavailable", "detail": "Your session can't be checked right now. Try again in a moment." }
```

The response carries `Retry-After: 10`. The session is not ended: the response does not delete the session cookie, and the same cookie works again once the cache recovers. The web app keeps the user signed in and retries.

Match on the `session_unavailable` code, not on the `503` status alone, since a proxy or an overloaded backend also answers `503`.

A session that is absent or expired (the cache is healthy but doesn't have it) still answers `401` and deletes the cookie.

Which requests get the `503`:

- Requests authenticated with a personal access token are not affected.
- Nor are requests with an API token (`Authorization: Token` from `POST /auth/login/`) that send no session cookie, nor the `cached_db` and `db` session engines.
- An API token request that also sends the session cookie gets the `503`, because the session is checked before the API token.
- The browser pages under `/accounts/` and `/admin/` answer the same JSON `503`.

A page of the web app loaded during the outage keeps retrying until the cache answers; it does not fall back to the sign-in page.

### File storage unavailable (503)

> **Added in 1.3**

When the server keeps attachments in an S3-compatible bucket
([`MEDIA_STORAGE=s3`](../administration/configuration-env-vars.md)) and the bucket can't be
used, a request that needs a file answers `503 Service Unavailable`:

```json
{ "code": "storage_unavailable", "detail": "File storage is not available right now. Try again in a moment." }
```

- **Which requests:** uploading or downloading an attachment, exporting a board with files, and importing one.
- **Nothing is half done:** a refused upload adds no attachment, a refused import creates no board, and a refused export sends no archive.
- **If the bucket fails after an export started,** the download fails; it never ends as if it were complete.
- **Deleting** a card or an attachment still works. The file stays in the bucket until the operator runs `purge_orphaned_attachments --yes`.

Match on the `storage_unavailable` code, not on the `503` status alone. A file that is missing from the bucket is a `404`, not a `503`.

### Analytics refusals (`analytics_busy`, `analytics_timeout`, `analytics_too_large`)

<span class="vb-version" title="Added in 1.3">1.3+</span>

The Analytics endpoints (`summary`, `analytics`, [`dimension-matrix`](board-dimension-matrix.md) and every `metrics/*` except
[`metrics/parents`](board-flow-metrics.md#get-apiv1boardsidmetricsparents), see
[Boards](board-flow-metrics.md#flow-metrics)) are admitted through an operator-configurable
concurrency limit and size limit ([Analytics limits](../administration/limits-analytics.md#analytics-limits)).
These codes and settings follow the 1.0+ compatibility rules.

`dimension-matrix` reads no movement history, so it is never refused `analytics_too_large`.

A card's [`stage-history/`](card-history.md#get-apiv1boardsboard_idcardsidstage-history) takes no slot, so it
is never refused `analytics_busy`, but the size and time limits apply to the one card's history.

When no slot comes free within a few seconds (or the server already has its
limit of waiting requests, or you already have two Analytics requests running
or waiting, in which case the refusal is immediate):

```json
{ "code": "analytics_busy", "detail": "Analytics is busy on this server right now. Try again in a moment." }
```

with `503 Service Unavailable` and `Retry-After: 10`. Retry after that many
seconds. When the request needs more of the board's movement history than one request may hold:

```json
{ "code": "analytics_too_large", "detail": "This board has more history than this server is set up to analyze in one request. Ask your administrator to raise the server's analytics limit." }
```

with `422 Unprocessable Entity`. Retrying the same request does not help; an administrator raises `ANALYTICS_MAX_MOVEMENTS`.

A shorter `days` range helps only where the request's held history follows the range (most `metrics/*` charts). It does not help the `date` drill-down, which reads every card of the board whatever the range (only the few rows that decide where each card rests that day, counted against the same fixed ceiling as the settled pass).

The main movement-history load is refused up front, from a bounded count of its rows, before that history is read. Some later steps of a request are still counted as their rows are read, so they can be refused part-way through, after reading up to the limit.

A range longer than 90 days gets an earlier check still, on `analytics` and on the `metrics/*` range endpoints (`cycle-time`, `swimlanes`, `throughput`, `cumulative-flow` without `date`, `wip-age`, `dwell`, `attention`, `overview` and `forecast`, and also the MCP `board_flow_metrics`, `needs_attention` and `throughput_forecast` tools). The movements dated inside the range are counted first, and when they alone are over the limit the request is refused before its history is read. The exception is a range longer than 90 days with no `swimlane_id`, `label_id` or `parent_id`.

When an admitted request runs longer than the server allows (`ANALYTICS_MAX_SECONDS`,
45 seconds by default, counted from when it got its slot):

```json
{ "code": "analytics_timeout", "detail": "This analysis took longer than this server allows for one request. Try a shorter range, or ask your administrator to raise the server's analytics time limit." }
```

with `503 Service Unavailable` and no `Retry-After`: the same request would most
likely take as long again. A shorter `days` range, a filter, or an administrator
raising `ANALYTICS_MAX_SECONDS` helps.

All three bodies are always exactly
these: they never include counts, limits or queue positions. Match on `code`,
not on the status alone. A board you cannot access is still `404`, and a bad
parameter still `400`, whatever the limits.

### Actor fields ("who did it")

> **Settled in 1.2**

Resources that record which user did something use one of three shapes. Each is
deliberate, and none will be removed or renamed in 1.x:

| Shape | Where | Why |
|---|---|---|
| Nested `BoardUser` — `{ id, username, display_name, avatar_url }`, or `null` | `CardTimelineEntry.actor`, `CardActivity.actor`, `CardMovement.moved_by`, `BoardExportLog.actor`, `LensConnection.created_by`, and `BoardEvent.actor` on the [change feed](events.md) | The default for every board-scoped resource except invite links. |
| Integer id — `actor_id` / `created_by_id` | The [change feed](events.md) (`BoardEvent.actor_id`), the admin action log (alongside `actor_username`), and the `invite.created_by_id` of a [`member.added`](websocket-events-access.md#member-events) WebSocket payload, sent to `admin` and `site_admin` recipients only | The row is append-only and stores a plain column, not a foreign key. |
| Username string — `created_by_username` | Every invite-link row: site (`/admin/invite-links/`), group, board, and the site-admin board-invite list | One consistent convention across the whole invite family since 1.1. |

**Yes, but:**

- **Nested `BoardUser`:** for invite links, see the username row. `null` means there was no authenticated actor, the event is not attributed to a user, or the account has since been deleted.
- **Integer id:**
    - The change feed returns `created_by_id` inside `data` to the same roles (`admin` and `site_admin`).
    - Because the column is not a foreign key, the row can outlive the user. On the change feed it sits next to the nested `actor`; the id is kept for consumers that already join against the member list.
    - A broadcast payload carries ids only because it is built once for every subscriber; resolve `invite.created_by_id` against the member list.
- **Username string:** the rows are only ever rendered as a "created by …" label, and `null` means the creator's account was deleted or anonymized.


### URL path style

Path segments use `kebab-case` (e.g. `/auth/change-password/`, `/boards/<id>/saved-filters/`, `/boards/<id>/move-group/`). This is the canonical style and the convention you should rely on when writing new integrations.

One legacy endpoint still accepts a `snake_case` alias for backward compatibility:

| Canonical (use this) | Deprecated alias (2.0 removal) |
|---|---|
| `PATCH /boards/<id>/swimlanes/<id>/set-collapsed/` | `PATCH /boards/<id>/swimlanes/<id>/set_collapsed/` |

**Yes, but:** the snake_case path remains routable through every 1.x release. It will be removed in 2.0 after a full minor-release deprecation window. *(1.2+)* The OpenAPI schema marks the alias operation `deprecated: true`.

### Expanding foreign-key fields

Endpoints that return a foreign key as an integer id may support a nested companion field behind the `?expand=<name>` query parameter. The default shape is unchanged; `expand` adds a parallel `_detail` field holding a minimal nested object.

| Endpoint | Expandable field | Query | Default shape | Expanded shape |
|---|---|---|---|---|
| `GET /boards/` | `group` | `?expand=group` | `group_detail: null` | `group_detail: { id, name, parent, parent_name, ancestors }` |
| `GET /boards/<id>/` | `group` | `?expand=group` | `group_detail: null` | `group_detail: { id, name, parent, parent_name, ancestors }` |
| `GET /boards/<id>/full/` | `group` | `?expand=group` | `group_detail: null` | `group_detail: { id, name, parent, parent_name, ancestors }` |
| `GET /groups/<id>/boards/` | `group` | `?expand=group` | `group_detail: null` | `group_detail: { id, name, parent, parent_name, ancestors }` |

`group` is the only expansion implemented today. The parameter is parsed as a comma-separated list (e.g. `?expand=group,other`), so values can be combined as more expansions are added, but any value other than `group` is silently ignored. The original FK id fields (`group`, `group_name`) always remain in the response for backward compatibility.

The `ancestors` field on the expanded `group_detail` payload is root-first and excludes the group itself (already in `name`), which lets you render breadcrumbs without a follow-up request. Added in 1.1.

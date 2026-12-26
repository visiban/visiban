# API changes by release

What the REST, WebSocket and MCP APIs added, changed and deprecated in each release.

This page lists what an integration can see. The [project changelog](https://gitlab.com/visiban/visiban/-/blob/main/CHANGELOG.md) lists every change, and [Upgrading](../administration/upgrade.md) lists what an operator must do.

**Yes, but:** 1.x is backward compatible by policy (see [Versioning policy](index.md#versioning-policy)). The behavior changes below are the ones that can change a status code or a result your client already handles.

## 1.3 (unreleased)

1.3 is in pre-release, so this section can still change before 1.3.0.

### Added in 1.3

- **Cards:** [block and unblock](card-moves.md) with a reason; sub-columns with `gates_passed` on the move endpoint; `dimension_states` and dimension plans; cards waiting until a date.
- **Columns and swimlanes:** [entry requirements](board-columns.md) with a preview endpoint; per-swimlane `wip_limit` and `weight_limit`; a combined `PUT /api/v1/boards/{id}/columns/{col_id}/configuration/`; swimlane health history.
- **Linked boards:** [parent and child cards](card-relations.md) across boards, `POST .../cards/{id}/children/`, `default_child_board`, and `GET /api/v1/boards/{id}/children-view/`.
- **Across boards:** [`GET /api/v1/cards/mine/`](card-query.md), your open checks at `/api/v1/cards/dimension-plans/mine/`, and the needs-reassignment queue at `/api/v1/needs-reassignment/`.
- **Flow metrics:** [`metrics/*` endpoints](board-flow-metrics.md) on a board, the [dimension matrix](board-dimension-matrix.md), and [computed values](board-computed-values.md).
- **Comments:** authors can edit their own, and a comment can hold links and images (see [Card content](card-content.md)).
- **Integrations:** [outbound webhooks](webhooks.md) with secret rotation, and Python and TypeScript change-feed clients (experimental).
- **Import and export:** [group export and import](group-export-import.md), ZIP export with files, and [sample boards](board-crud.md) that import with their child board.
- **Groups:** paged `members/`, `boards/`, `subgroups/`, `labels/` and `invite-links/` lists, each under a `paged/` path.
- **Admin:** last sign-in and a `status` filter on the user list; revoke another user's legacy token.
- **MCP:** `board_flow_metrics` and `aging_cards`, plus sub-column support on `move_card` (see [MCP flow tools](mcp-flow-tools.md)).
- **Lists:** optional `limit` and `offset` on card `activities/`, `comments/`, `attachments/` and `movements/`.

### Changed in 1.3

- **Token scopes:** granting `mcp:read` or `mcp:write` needs an interactive session, and a scoped token needs both `read` and `write` to open a WebSocket. See [Access tokens](auth-tokens.md).
- **Invite links:** shareable group links always expire and can't grant `admin`; neither can emailed group invites.
- **Account changes:** changing your email needs `current_password`. Disconnecting a provider needs an interactive session.
- **All-content access:** only a superuser can grant it.
- **Group moves:** changing `parent` needs the group owner, an admin of a current parent group, or all-content access.
- **Board owner:** the member endpoints refuse to remove or demote the owner.
- **Validation order:** a caller below board admin now gets `403` before the body of a column, swimlane, label or field write is validated.
- **WebSockets:** a refused handshake now delivers its close code, and a failed access re-check closes with `4503` instead of `1011`. See [WebSockets](websocket-connecting.md).
- **Import size:** native imports accept 25 MB by default instead of 10 MB.
- **CSV export:** streamed, so the response has no `Content-Length`.
- **Browsers on another origin:** can read `Content-Disposition` and `Retry-After`.

### Deprecated in 1.3

- **`allowed_priorities`** on boards and groups. It was never enforced.
- **The `errors` object** on the `503` body of [`GET /api/health/readiness/`](health.md).

## 1.2

### Added in 1.2

- **Across boards:** [`GET /api/v1/cards/`](card-query.md), a paginated, filterable card query.
- **Change feed:** [`GET /api/v1/boards/{id}/events/`](events.md) with a resumable `after` cursor.
- **Cards:** [custom fields](board-custom-fields.md) on cards and swimlane rows, and [card relations](card-relations.md).
- **WebSockets:** single-use [tickets](websocket-connecting.md#ticket-authentication-since-12) from `POST /api/v1/auth/ws-ticket/`.
- **Tokens:** explicit [scopes](auth-tokens.md) on Personal Access Tokens.
- **Invites:** board invite links, shareable or emailed, at `/api/v1/boards/{id}/invite-links/`.
- **Import:** [Trello import](board-import-trello.md), [sample boards](board-crud.md), and options to leave parts of a file out.
- **Admin:** the [action log](admin-action-log.md) and a token lifetime policy.
- **Groups:** `GET /api/v1/groups/{id}/descendant-boards/paged/`.
- **MCP:** `board://` and `card://` [resources](mcp-resources.md).

### Changed in 1.2

- **Token default:** `POST /api/v1/auth/tokens/` without `scopes` creates a `read` and `write` token.
- **Passwords:** the 12-character minimum applies to every path that sets one, and `POST /api/v1/auth/password/change/` requires `old_password`.
- **Account changes:** changing a username, or canceling or resending an email change, needs an interactive session.
- **Positions:** a `PATCH` or `PUT` that changes `position` on a card, column, swimlane or checklist item returns `400`. Use the move and reorder endpoints.
- **Card moves:** a `PATCH` or `PUT` with a different `column` or `swimlane` is refused. Use the [move endpoint](card-moves.md).
- **Limits:** WIP and weight limits apply to every card write path except board import.
- **Reorder:** custom-field reorder endpoints are `POST` only.
- **Query errors:** refused query parameters answer `400` with `code: "invalid_query_param"`.
- **Email conflicts:** email verification answers `409` with `code: "email_in_use"`.

See [Upgrade to 1.2: API and behavior changes](../administration/upgrade/1.2-behavior.md) for the full list.

### Deprecated in 1.2

- **Personal Access Tokens with no scopes** (created before 1.2). Responses to one carry a `Deprecation` header.
- **`PATCH .../swimlanes/{id}/set_collapsed/`:** use `set-collapsed/`. Removal is planned for 2.0.
- **`share_token`** on `GET /api/v1/boards/{id}/full/`: read it from the [share-link response](board-members.md) when you create the link.
- **Instance flags on `GET /api/v1/auth/user/`:** read them from [`GET /api/v1/auth/site-config/`](auth-registration.md).

## 1.1

### Added in 1.1

- **Notifications:** each one carries a slim `actor` object.
- **Boards:** `?expand=group` adds `group_detail`, and public share links can expire.
- **Exports:** a per-board [export history](board-export.md).
- **Swimlanes:** `PATCH .../swimlanes/{id}/set-collapsed/`.

### Changed in 1.1

- **Exports:** CSV and JSON responses send `Cache-Control: no-store`.
- **Rate limits:** added for board imports, resend-verification email and public share tokens (see [Rate limits](index.md#rate-limits)).
- **Unsupported versions:** `/api/vN/` other than `v1` now requires authentication.
- **Notifications:** entries for boards you can no longer open are filtered out.

### Deprecated in 1.1

- **The `set_collapsed/` path** answers with `Deprecation: true` and a `Link` header naming its successor.

## 1.0

1.0 is the first release of the `/api/v1/` contract: authentication, boards, columns, swimlanes, labels, cards and card moves, comments, attachments, checklists, movement history, groups, notifications, board export, health and version endpoints, and the board WebSocket with its `{event, data}` envelope.

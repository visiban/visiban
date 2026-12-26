# API changes by release

What the REST, WebSocket and MCP APIs added, changed and deprecated in each release.

This page lists what an integration can see. The [project changelog](https://gitlab.com/visiban/visiban/-/blob/main/CHANGELOG.md) lists every change, and [Upgrading](../administration/upgrade.md) lists what an operator must do.

**Yes, but:** 1.x is backward compatible by policy (see [Versioning policy](index.md#versioning-policy)), and some releases still change behavior. The sections below pick out changes that can alter a status code or a result your client already handles. For the full lists, see [1.3 API and behavior changes](../administration/upgrade/1.3-behavior.md) and [1.2 API and behavior changes](../administration/upgrade/1.2-behavior.md).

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
- **Admin:** last sign-in and a `status` filter on the user list, a token lifetime policy, and revoking another user's legacy token.
- **MCP:** `board_flow_metrics` and `aging_cards`, plus sub-column support on `move_card` (see [MCP flow tools](mcp-flow-tools.md)).
- **Lists:** optional `limit` and `offset` on card `activities/`, `comments/`, `attachments/` and `movements/`.

### Changed in 1.3

- **Token scopes:** granting `mcp:read` or `mcp:write` needs an interactive session, and a scoped token needs both `read` and `write` to open a WebSocket. See [Access tokens](auth-tokens.md).
- **Superuser only:** granting all-content access, and `PATCH /api/v1/admin/email-settings/`.
- **Group moves:** changing `parent` needs admin of one of the group's current ancestors, or all-content access. Owning the group is not enough. Any admin of a top-level group can move it.
- **Groups:** deleting or transferring one needs an admin membership on it, and ownership can't go to a deactivated user (`400`).
- **Boards out of groups:** moving one needs group admin or all-content access (`403`).
- **Owners and group admins:** removing or demoting a board owner answers `400` `board_owner_protected`. A board role below the one an admin holds through the group answers `400` `group_admin_role_floor`.
- **Validation order:** a caller whose role is too low now gets `403`, not `400` with field errors, on board, column, swimlane, label and field writes, card create and move, and group ownership transfer.
- **Archived cards:** new comments, attachments, checklist items, relations, links and parent changes answer `404`. Deleting them still works.
- **Stricter input (`400`):** colors must be `#RRGGBB` or `#RGB`, reorder `order` takes JSON integers only, and `all` on mark-read and `is_moderator` refuse unrecognized values.
- **Card descriptions:** unsafe links, outside images and some raw HTML are refused with `400`.
- **Caps:** 1000 comments, 500 checklist items and 100 attachments per card (`400`), with [other attachment quotas](../administration/limits-attachments.md#attachment-limits).
- **Rate limits:** attachment uploads and card parent or child link writes answer `429` past their hourly limit.
- **Analytics:** can answer `503` `analytics_busy` or `analytics_timeout`, or `422` `analytics_too_large`.
- **Velocity and cycle time:** summary and analytics fields keep their names but [count differently](../administration/upgrade/1.3-behavior.md).
- **Stale cards:** age counts from column entry, so `is_stale` and stale counts can rise. A board's `staleness_threshold_days` of `0` is refused.
- **WIP limits:** a column limit of `0` now means no limit and is stored as `null`.
- **Cache-only sessions:** a cache outage answers `503` `session_unavailable` instead of `401`.
- **Readiness:** when only Valkey is down, the probe answers `200` `{"status": "degraded"}` instead of `503`.
- **WebSockets:** a refused handshake now delivers its close code, and a failed access re-check closes with `4503` instead of `1011`. See [WebSockets](websocket-connecting.md).
- **Import size:** native imports accept 25 MB by default instead of 10 MB.
- **CSV export:** streamed, so the response has no `Content-Length`. Formula-like text gets a leading apostrophe.
- **Browsers on another origin:** can read `Content-Disposition` and `Retry-After`.

### Deprecated in 1.3

- **`allowed_priorities`** on boards and groups. It was never enforced.
- **`is_required`** on card and swimlane field definitions. It was never enforced.
- **`board_id`** in the `lens_connection.removed` event: use `board_uid`.
- **Personal Access Tokens with no scopes** (created before 1.2). REST responses to one carry a `Deprecation` header. Refusing them is planned to be on by default in 1.4.0.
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
- **Admin:** the [action log](admin-action-log.md).
- **Groups:** `GET /api/v1/groups/{id}/descendant-boards/paged/`.
- **MCP:** `board://` and `card://` [resources](mcp-resources.md).

### Changed in 1.2

- **Token default:** `POST /api/v1/auth/tokens/` without `scopes` creates a `read` and `write` token. Tokens created before 1.2 are refused by the MCP server.
- **Board access:** a caller with no access to a board gets `404`, not `403`, on every board-scoped route. `DELETE` of a user who is not a member returns `404`.
- **Invite links:** shareable group links always expire, and group invites, shared or emailed, can't grant `admin`. Emailed invites are bound to their address.
- **Share links:** a link with no recorded enabling admin stops opening until it is turned on again.
- **Passwords:** the 12-character minimum applies to every path that sets one, and `POST /api/v1/auth/password/change/` requires `old_password`.
- **Account changes:** changing your email needs an interactive session and, if the account has a password, `current_password`. Changing a username, or canceling or resending an email change, needs an interactive session. So does disconnecting a provider.
- **Registration:** with mandatory email verification, an address already in use answers `201`, not `400`.
- **Groups:** placing a group or board under a group needs admin of the target. Nesting stops at 6 levels, and the owner and last admin can't be removed or demoted (`400`).
- **Positions:** a `PATCH` or `PUT` that changes `position` on a card, column, swimlane or checklist item returns `400`. Use the move and reorder endpoints.
- **Reorder:** column and swimlane `reorder/` need the complete `order` list, and custom-field reorder endpoints are `POST` only.
- **Card moves:** a `PATCH` or `PUT` with a different `column` or `swimlane` is refused. Use the [move endpoint](card-moves.md).
- **Limits:** WIP and weight limits apply to every card write path except board import.
- **Query errors:** refused query parameters answer `400` with `code: "invalid_query_param"`.
- **Email conflicts:** email verification answers `409` with `code: "email_in_use"`.
- **WebSockets:** the `Origin` header is checked, and `is_starred` is sent only to the user who made the change.
- **MCP:** tool errors set `isError`, and `assignee_email` is no longer accepted.

### Deprecated in 1.2

- **`Group.default_board_member_role`:** it never affected access.
- **`next`** on the change feed: use `next_cursor`.
- **`is_starred`** in `board.created` and `board.updated` events: use `board.star_changed`.
- **`share_token`** on `GET /api/v1/boards/{id}/full/`: read it from the [share-link response](board-members.md) when you create the link.
- **Instance flags on `GET /api/v1/auth/user/`:** read them from [`GET /api/v1/auth/site-config/`](auth-registration.md).

## 1.1

### Added in 1.1

- **Notifications:** each one carries a slim `actor` object.
- **Boards:** `?expand=group` adds `group_detail`, and public share links can expire.
- **Exports:** a per-board [export history](board-export.md).
- **Swimlanes:** `PATCH .../swimlanes/{id}/set-collapsed/`.

### Changed in 1.1

- **Reorder events:** the plural `columns.reordered` and `swimlanes.reordered` names are no longer sent. Listen for `column.reordered` and `swimlane.reordered`.
- **`board.star_changed`:** the payload carries `uid` instead of the integer `board_id`.
- **Exports:** CSV and JSON responses send `Cache-Control: no-store`.
- **Rate limits:** added for board imports, resend-verification email and public share tokens (see [Rate limits](index.md#rate-limits)).
- **Unsupported versions:** `/api/vN/` other than `v1` now requires authentication.
- **Notifications:** entries for boards you can no longer open are filtered out.

### Deprecated in 1.1

- **The `set_collapsed/` path** answers with `Deprecation: true` and a `Link` header naming its successor, `set-collapsed/`. Removal is planned for 2.0.

## 1.0

1.0 is the first release of the `/api/v1/` contract: authentication, boards, columns, swimlanes, labels, cards and card moves, comments, attachments, checklists, movement history, groups, notifications, board export, health and version endpoints, and the board WebSocket with its `{event, data}` envelope.

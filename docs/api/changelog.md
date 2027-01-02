# API changes by release

What the REST, WebSocket and MCP APIs added, changed and deprecated in each release.

This page lists what an integration can see. The [project changelog](https://gitlab.com/visiban/visiban/-/blob/main/CHANGELOG.md) lists every change, and [Upgrading](../administration/upgrade.md) lists what an operator must do.

**Yes, but:** 1.x is backward compatible by policy (see [Versioning policy](index.md#versioning-policy)), and some releases still change behavior. The sections below pick out changes that can alter a status code or a result your client already handles. For the full lists, see [1.3 API and behavior changes](../administration/upgrade/1.3-behavior.md) and [1.2 API and behavior changes](../administration/upgrade/1.2-behavior.md).

## 1.3 (unreleased)

1.3 is in pre-release, so this section can still change before 1.3.0.

### Added in 1.3

- **Cards:** [block and unblock](card-moves.md) with a reason; sub-columns with `gates_passed` and an optional [`gate_reason`](card-stages.md#move-gate_reason) on the move endpoint; `dimension_states` and dimension plans; cards waiting until a date.
- **Columns and swimlanes:** [entry requirements](board-columns.md) with a preview endpoint; per-swimlane `wip_limit` and `weight_limit`; a combined `PUT /api/v1/boards/{id}/columns/{col_id}/configuration/`; swimlane health history.
- **Linked boards:** [parent and child cards](card-relations.md) across boards, `POST .../cards/{id}/children/`, `default_child_board`, and `GET /api/v1/boards/{id}/children-view/`.
- **Relations:** [`GET /api/v1/boards/{id}/relations/`](card-relations.md#get-apiv1boardsidrelations-since-13) lists every relation on a board in one call.
- **Taking back a move:** the move endpoint and MCP `move_card` let you [take back your own last move](card-moves.md#taking-back-a-move) of a card within 5 minutes, past limits and entry requirements.
- **Across boards:** [`GET /api/v1/cards/mine/`](card-query.md), your open checks at `/api/v1/cards/dimension-plans/mine/`, and the needs-reassignment queue at [`/api/v1/needs-reassignment/`](card-query.md#needs-reassignment-queue-since-13), paged with `offset` and `page_size`.
- **Flow metrics:** [`metrics/*` endpoints](board-flow-metrics.md) on a board, the [dimension matrix](board-dimension-matrix.md), and [computed values](board-computed-values.md).
- **My view:** [`/api/v1/boards/{id}/lane-view/`](board-lane-view.md), your own swimlane order on a board, and `lane-order-summary/` for board admins.
- **Comments:** authors can edit their own, and a comment can hold links and images (see [Card content](card-content.md)).
- **Integrations:** [outbound webhooks](webhooks.md) with secret rotation, and Python and TypeScript change-feed clients (experimental).
- **Import and export:** [group export and import](group-export-import.md), ZIP export with files, and [sample boards](board-crud.md) that import with their child board.
- **Groups:** paged `members/`, `boards/`, `subgroups/`, `labels/` and `invite-links/` lists, each under a `paged/` path.
- **Group ownership:** [transfer-ownership](group-members.md#transfer-ownership) accepts an admin whose role comes from a parent group and adds them to the group as a direct admin, with `member.added` or `member.updated` on the [group channel](websocket-group-channel.md#group-channel-since-11). For the group owner, `members/` and `members/paged/` carry `is_active`.
- **Admin:** last sign-in and a `status` filter on the user list, a token lifetime policy, and revoking another user's legacy token.
- **MCP:** `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast` and `list_computed_values`, plus sub-column support on `move_card` (see [MCP flow tools](mcp-flow-tools.md)).
- **Provider sign-in:** [`POST /api/v1/auth/providers/{provider}/login/`](auth-login.md#post-apiv1authprovidersproviderlogin) returns the provider's URL, and `GET /api/v1/auth/providers/` now sets the CSRF cookie it needs.
- **Person fields:** custom field type `person` on cards and swimlanes, `value_type` on `custom_field_changed` activities, and `import_summary.skipped.person_values`. See [Person fields](board-custom-fields.md#person-fields-since-13).
- **Health and presets:** `health_status`, `effective_health_status` and `health_status_source` on boards and groups, and `default_preset` on [boards](board-crud.md).
- **Lists:** optional `limit` and `offset` on card `activities/`, `comments/`, `attachments/` and `movements/`.

### Changed in 1.3

- **MCP transport:** `GET /mcp` answers `405` (1.2 answered with an event stream that carried no messages), and `subscriptions/listen` is not served. See [Transport](mcp.md#transport).
- **WebSockets:** a handshake that carries an `Origin` header must match a listed origin or the server's own scheme, host and port; `ALLOWED_HOSTS` alone no longer accepts one. The server's own port is the one in `Host`; the bundled nginx and Helm chart send none. See [Connecting](websocket-connecting.md#connecting).
- **Token scopes:** granting `mcp:read` or `mcp:write` needs an interactive session, and a scoped token needs both `read` and `write` to open a WebSocket. See [Access tokens](auth-tokens.md).
- **Superuser only:** granting all-content access, and `PATCH /api/v1/admin/email-settings/`.
- **Group moves:** changing `parent` needs admin of a current ancestor that is also over the new parent, or of the top-level group when none is, or all-content access. Owning the group is not enough. Any admin of a top-level group can move it.
- **Groups:** deleting or transferring one needs an admin membership on it, and ownership can't go to a deactivated user (`400`).
- **Boards out of groups:** moving one needs group admin or all-content access (`403`).
- **Owners and group admins:** removing or demoting a board owner answers `400` `board_owner_protected`. A board role below the one an admin holds through the group answers `400` `group_admin_role_floor`.
- **Requests that wait:** a request to change members, roles, invites, a board's group or an account is checked again when its turn comes. A caller who lost the needed role or was deactivated in the meantime gets `403`, and nothing is written. See [1.3 behavior changes](../administration/upgrade/1.3-behavior.md).
- **Validation order:** a caller whose role is too low now gets `403`, not `400` with field errors, on board, column, swimlane, label and field writes, card create and move, and group ownership transfer.
- **Archived cards:** `POST` and `PATCH` on comments, attachments, checklist items, relations and links answer `404`, as do parent and Needed changes. Deleting them still works.
- **Email confirmation:** confirming the first address of an account with a blank `email` answers `409` `email_in_use` when another account uses it. See [verify-email](auth-registration.md#post-apiv1authregistrationverify-email).
- **Reactivating accounts:** `is_active: true` on an inactive account answers `409` `email_in_use` when another active account signs in with its email address or username, and `409` `account_changed` when either changed during the request. See [Manage users](admin-users.md#patch-apiv1adminusersid).
- **Required password change:** while `must_change_password` is set, a new password equal to the current one answers `400` on both change endpoints and on reset confirm. See [Change password](auth-login.md#change-password).
- **Stricter input (`400`):** colors must be `#RRGGBB` or `#RGB`, reorder `order` takes JSON integers only, and `all` on mark-read and `is_moderator` refuse unrecognized values.
- **Card descriptions:** unsafe links, outside images and some raw HTML are refused with `400`.
- **Caps:** 1000 comments, 500 checklist items and 100 attachments per card (`400`), with [other attachment quotas](../administration/limits-attachments.md#attachment-limits).
- **Rate limits:** attachment uploads and card parent or child link writes answer `429` past their hourly limit.
- **Attachment files:** an upload whose file name extension does not match its declared type, or has none, answers `400`. A download that is not shown as an image is sent as `application/octet-stream`, including files stored earlier. See [Attachments](card-content.md#attachments).
- **Analytics:** can answer `503` `analytics_busy` or `analytics_timeout`, or `422` `analytics_too_large`.
- **Velocity and cycle time:** summary and analytics fields keep their names but [count differently](../administration/upgrade/1.3-behavior.md).
- **Stale cards:** age counts from column entry, so `is_stale` and stale counts can rise. A board's `staleness_threshold_days` of `0` is refused.
- **WIP limits:** a column limit of `0` now means no limit and is stored as `null`.
- **Attachments in a bucket:** when the operator turned this on and the bucket is unavailable, uploads, downloads and export or import with files answer `503` `storage_unavailable`. See [File storage unavailable](index.md#file-storage-unavailable-503).
- **Cache-only sessions:** a cache outage answers `503` `session_unavailable` instead of `401`.
- **Readiness:** when only Valkey is down, the probe answers `200` `{"status": "degraded"}` instead of `503`.
- **WebSockets:** a refused handshake now delivers its close code, and a failed access re-check closes with `4503` instead of `1011`. See [WebSockets](websocket-connecting.md).
- **Import size:** native imports accept 25 MB by default instead of 10 MB.
- **CSV export:** streamed, so the response has no `Content-Length`. Formula-like text gets a leading apostrophe.
- **Sign-in and registration from a web page:** the page's origin must be the API's own or one in `CSRF_TRUSTED_ORIGINS`, or the answer is `403` `untrusted_origin`. Clients that send no browser headers are unchanged. See [Obtain a token](authentication.md#1-obtain-a-token).
- **Sign-in with mandatory email verification:** `POST /api/v1/auth/login/` and provider sign-ins ask for the account's own email address to be confirmed. Another confirmed address on the account doesn't count. The API answers `400` and emails a confirmation link; a provider sign-in redirects with `auth_error=email_unverified`. The API's `400`, and the `201` of a registration that needs confirming, carry `code` `email_unverified`. See [Obtain a token](authentication.md#1-obtain-a-token) and [which address must be confirmed](../administration/authentication.md#which-address-must-be-confirmed).
- **Password reset:** `POST /api/v1/auth/password/reset/` sends mail only to the account's own email address or another address confirmed on the account. The answer is unchanged. See [Forgot password](auth-login.md#forgot-password).
- **Password reset confirm:** a link sent to an account `email` that isn't confirmed removes the account's other addresses and disconnects its sign-in providers. The answer is unchanged.
- **Changing the account email:** when `PATCH /api/v1/auth/me/` or `/api/v1/auth/user/` sets `email` directly to an address the account hasn't confirmed, the account's other addresses are removed, confirmed or not. The answer is unchanged. See [User profile](auth-profile.md#user-profile).
- **Provider sign-up:** an address that only waits for confirmation on another account no longer answers `account_exists`; the account is created. See [Auth error redirects](auth-login.md#auth-error-redirects).
- **Email change links:** the link for a pending email change has its own limit, one every 3 minutes and 5 an hour for each address. See [`POST /api/v1/auth/me/pending-email/resend/`](auth-profile.md#post-apiv1authmepending-emailresend).
- **Requiring email confirmation:** `/api/v1/admin/settings/` gains `require_email_confirmation`, `email_confirmation_mode` and `email_confirmation_source`. New: `GET /api/v1/admin/settings/email-confirmation/` and `POST /api/v1/admin/settings/email-confirmation/send-link/`. The admin action log gains two actions and the source `email_link`. See [Email confirmation](admin-settings.md#email-confirmation).
- **Resending a confirmation link:** `POST /api/v1/auth/registration/resend-email/` ignores letter case and works for accounts an administrator created. An address is sent at most one link every 3 minutes and 5 an hour; the answer stays `200`. See [Registration](auth-registration.md#post-apiv1authregistrationresend-email).
- **Reactivated accounts:** a session from before the deactivation stays signed out (`401`). The user signs in again.
- **Subgroups:** moving a board out of one needs admin of a group that stays above the board, or of the top-level group when none does, as moving the subgroup does. Deleting one needs admin of the top-level group while it holds boards, else of any group above it. Otherwise `403`. See [Delete a group](group-crud.md#delete-apiv1groupsid) and [move-group](board-settings.md#post-apiv1boardsidmove-group).
- **Public share links:** creating or rotating one (`POST /api/v1/boards/{id}/share/`) needs a signed-in browser session. A token gets `403` `session_required`; it can still turn a link off with `DELETE`. See [Board sharing](board-members.md#board-sharing).
- **Invites:** creating or emailing a board, group or site invite with a scoped access token needs `read` as well as `write` (and `admin` for a site invite). Revoking one is unchanged. See [Scopes](auth-tokens.md#scopes).
- **Assigning people:** only a site admin can assign a user with all-content access who isn't on the board or is listed as a viewer. Anyone else gets `400` (`not_assignable` in bulk reassignment). Current assignees are kept. Member rows of `GET /api/v1/boards/{id}/full/` carry `is_active` for every reader, and `has_all_content_access` for site admins only. See [Who you can assign](card-crud.md#who-you-can-assign).
- **Group roles:** the highest role in a group chain applies to role fields, and a group admin is an admin of every board in the group. See [Current user role](group-crud.md#current-user-role-current_user_role).
- **Provider sign-in limit:** `POST /accounts/<provider>/login/`, `POST /accounts/google/login/token/` and `POST /accounts/oidc/<provider_id>/logout/` count toward the `provider_sign_in` limit and answer `429` above it. See [Rate limits](index.md#rate-limits).
- **Import with files:** with file uploads off, no file is stored and `import_summary.files.uploads_disabled` is `true`. An oversized zip entry list is refused with `archive_too_many_entries`. A server that cannot hold the files answers `503` `import_storage_unavailable`. See [Import with files](board-import.md#import-with-files-since-13).
- **Imports running at once:** the JSON, CSV, Trello and group imports answer `429` `import_busy` with `Retry-After: 60` when 4 are already running on the site, or 2 for the same account. See [Import boards](board-import.md#post-apiv1boardsimport).
- **Signing out:** `POST /api/v1/auth/logout/` refuses a personal access token with `403`. A session and the login token sign out as before. See [Log out](authentication.md#post-apiv1authlogout).
- **Browsers on another origin:** can read `Content-Disposition` and `Retry-After`.
- **Change feed:** answers `410 cursor_expired`, not an empty page, when events you could have read were pruned.
- **Invite-link list:** `GET /api/v1/admin/invite-links/` returns only the 50 most recent past links, plus every pending one.
- **Custom field values:** dates and numbers are stored in a canonical form, including values written earlier.
- **CSV import:** refuses a file with more than 100 columns or 1,000 distinct assignees.
- **Display names:** a new `display_name` (profile, or `name` on the Welcome step) with control characters or line breaks is refused with `400`.
- **Rate limits:** addresses in one IPv6 /64 count as one client, and `POST /api/v1/auth/password/reset/` sends a recipient at most 5 mails an hour (the response doesn't change).
- **Closed registration:** `POST /api/v1/auth/registration/` answers `403` without checking the submitted fields.
- **Ids in URLs:** read as the digits `0` to `9` only, in REST and WebSocket paths. An id in any other digit characters answers `404`.
- **JSON only:** API endpoints no longer render an HTML page. An `Accept` header that allows only `text/html` answers `406`, and `?format=api` answers `404` (board export still returns CSV for it). See [Common conventions](index.md#common-conventions).
- **Attachment downloads:** `/media/` responses send `Cache-Control: private, no-store`.

### Deprecated in 1.3

- **`allowed_priorities`** on boards and groups. It was never enforced. It stays until a major release.
- **`is_required`** on card and swimlane field definitions. It was never enforced.
- **`board_id`** in the `lens_connection.removed` event: use `board_uid`. It stays until a major release.
- **Personal Access Tokens with no scopes** (created before 1.2). REST responses to one carry a `Deprecation` header. Refusing them is planned to be on by default in 1.4.0; `PAT_REFUSE_LEGACY_TOKENS=false` will keep them working until 2.0.
- **The `errors` object** on the `503` body of [`GET /api/health/readiness/`](health.md). Planned removal: 2.0.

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
- **MCP:** the [MCP server](mcp.md) at `/mcp`, with board, column, swimlane and card tools, and `board://` and `card://` [resources](mcp-resources.md).
- **Issue Board Lens** (experimental): a [read-only board of GitHub or GitLab issues](git-lens.md).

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
- **Reorder:** column and swimlane `reorder/` need the complete `order` list.
- **Card moves:** a `PATCH` or `PUT` with a different `column` or `swimlane` is refused. Use the [move endpoint](card-moves.md).
- **Limits:** WIP and weight limits apply to every card write path except board import.
- **Resend verification email:** has its own rate limit.
- **Query errors:** refused query parameters answer `400` with `code: "invalid_query_param"`.
- **Deactivate user:** a `400` for a malformed `transfers` item returns `transfers` as an object keyed by item index, not an array.
- **OpenAPI schema:** component names changed for [`/auth/user/` and the sign-in responses](../administration/upgrade/1.2-behavior.md).
- **First password:** on an account without one, setting it without a recent provider sign-in answers `403` `recent_login_required`.
- **Email conflicts:** email verification answers `409` with `code: "email_in_use"`.
- **WebSockets:** the `Origin` header is checked, and `is_starred` is sent only to the user who made the change.

### Deprecated in 1.2

- **`Group.default_board_member_role`:** it never affected access.
- **`next`** on the change feed: use `next_cursor`.
- **`is_starred`** in `board.created` and `board.updated` events: use `board.star_changed`.
- **`share_token`** on `GET /api/v1/boards/{id}/full/`: read it from the [share-link response](board-members.md) when you create the link. Planned removal: 2.0.
- **Instance flags on `GET /api/v1/auth/user/`:** read them from [`GET /api/v1/auth/site-config/`](auth-registration.md).

## 1.1

### Added in 1.1

- **Notifications:** each one carries a slim `actor` object.
- **Boards:** `?expand=group` adds `group_detail`, and public share links can expire.
- **Exports:** a per-board [export history](board-export.md).
- **Swimlanes:** `PATCH .../swimlanes/{id}/set-collapsed/`.
- **WebSockets:** a group channel, `ws/groups/<id>/`, and the `board.star_changed` event, which carries the board's `uid`.
- **New rate limits:** login, board export, email verification and password-reset confirm (see [Rate limits](index.md#rate-limits)).

### Changed in 1.1

- **Reorder events:** the plural `columns.reordered` and `swimlanes.reordered` names are no longer sent. Listen for `column.reordered` and `swimlane.reordered`.
- **Exports:** CSV and JSON responses send `Cache-Control: no-store`.
- **Rate limits:** added for board imports and public share tokens (see [Rate limits](index.md#rate-limits)).
- **Unsupported versions:** `/api/vN/` other than `v1` now requires authentication.
- **Notifications:** entries for boards you can no longer open are filtered out.

### Deprecated in 1.1

- **The `set_collapsed/` path** answers with `Deprecation: true` and a `Link` header naming its successor, `set-collapsed/`. Removal is planned for 2.0.

## 1.0

1.0 is the first release of the `/api/v1/` contract: authentication, boards, columns, swimlanes, labels, cards and card moves, comments, attachments, checklists, movement history, groups, notifications, board export, health and version endpoints, and the board WebSocket with its `{event, data}` envelope.

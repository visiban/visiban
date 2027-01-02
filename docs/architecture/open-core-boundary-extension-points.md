# Open-core boundary: OSS extension points

The hooks, settings and seams an enterprise install registers against, and their status. Which features are OSS or Enterprise is on [Open-Core Boundary](open-core-boundary.md).

## OSS extension points — implementation status

| Extension point | Required by | Status |
|---|---|---|
| Analytics admission (`boards.services.analytics_admission.analytics_slot`) and the default movement budget on `flow_metrics.load_*` | Any enterprise analytics computed from `flow_metrics.load_*` (cross-period comparison, scheduled reports, set-of-boards forecasting) | ✅ Implemented in 1.3, **stable** |
| Card-detail extension sections (`boards.hooks.CARD_DETAIL_EXTENSIONS`) | Typed records an extension attaches to a card (an opportunity, a contract, an initiative's budget) | ✅ Implemented in 1.3, **experimental** |
| Parent-item naming (`Board.parent_name_singular`, `Board.parent_name_plural`) | What a parent-tier board calls its cards | ✅ Implemented in 1.3, **stable** |
| Enterprise URL extension point (`enterprise.urls.enterprise_urlpatterns`) | All enterprise URL registrations | ✅ Implemented in `visiban/urls.py` |
| Enterprise settings include (`enterprise.settings.*`) | All enterprise settings overrides | ✅ Implemented in `visiban/settings.py` |
| `extension_urlpatterns` module attribute (`visiban/urls.py`) | Pending-action gate: tells an extension's own routes from OSS routes (`visiban.middleware.oss_gated_view_names`, `accounts.E007`) | ✅ Implemented, **stable (1.0+ compatibility rules)** |
| `PENDING_ACTION_EXTRA_GATED_PREFIXES` setting (`visiban/settings.py`) | Extension packages that mount their own session-based HTML pages (for example `/sso/`) | ✅ Implemented, **stable** |
| `PENDING_ACTION_EXTRA_EXEMPT_VIEWS` setting (`visiban/settings.py`) | Extension views a user with a pending forced change must still reach (for example an SSO callback) | ✅ Implemented, **stable** |
| Email confirmation mode (`accounts.email_confirmation`) | Any extension code that asks whether email addresses must be confirmed, or fixes the mode from its settings | ✅ Implemented in 1.3, **stable** |
| `TicketAuthMiddleware` (`accounts/ws_auth.py`) | WebSocket routing, including `enterprise.routing.enterprise_websocket_urlpatterns` | ✅ Implemented, **stable** |
| `accounts.E001`–`E009`, `accounts.E011` and `accounts.W001`–`W005` system checks (`accounts/checks.py`) | Startup guard rails for the extension surface above | ✅ Implemented, **stable IDs** |
| Enterprise WebSocket routing extension point (`enterprise.routing.enterprise_websocket_urlpatterns`) | All enterprise WebSocket URL registrations | ✅ Implemented in `visiban/asgi.py` |
| `post_board_created/deleted/member_added/removed` signals | Enterprise audit log (enterprise #28) | Not yet implemented — tracked in #367 |
| Forecast service function (`boards.services.forecast.forecast_throughput(sample, target, window, seed)`, with `seed_for`) | Enterprise group and workspace forecasts, which call it with their own pooled sample (#1100) | ✅ Implemented in 1.3, **stable** — standard library only. The signature, the target types and the meaning of the percentiles are stable; the run count, the history floor and exact values may change in a minor release with a changelog entry. Pinned by `boards/tests/test_forecast_1100.py` |
| `VISIBAN_AUDIT_BACKEND` setting | Enterprise audit log | Not yet implemented — tracked in #367 |
| `post_card_created/moved/closed/updated` signals (superseded) | — | Superseded, will not be built: card lifecycle is covered by `CARD_MUTATION_HOOKS` (below) and every board event by the change feed (#1114) |
| `VISIBAN_WEBHOOK_BACKEND` setting (superseded) | — | Superseded, will not be built: webhooks are OSS (#863); the Enterprise operations layer (enterprise #44) consumes the change feed and `BOARD_EVENT_HOOKS` |
| `CARD_MUTATION_HOOKS` list (`boards/hooks.py`) | Automation rules (#463, enterprise #69) and any in-process reaction to card create/update/move/delete/archive/restore | ✅ Implemented — `boards/hooks.py`, fired on commit from `boards/services/cards.py` (handler exceptions are logged and swallowed; handlers cannot veto or roll back the write); pinned by `boards/tests/test_card_mutation_hooks.py` |
| Board change feed (`GET /api/v1/boards/{id}/events/`) | OSS webhooks (#863), Enterprise webhook operations (enterprise #44), any out-of-process consumer | ✅ Implemented — #1114, contract in [`docs/api/events.md`](../api/events.md) |
| `BOARD_EVENT_HOOKS` list (`boards/hooks.py`) | Enterprise webhook operations (enterprise #44) — wake signal for a queue-backed dispatcher | ✅ Implemented, **stable for 1.x, append-only** |
| `boards.services.feed.feed_queryset` / `serialize_feed_rows` | Any reader of the change feed outside the REST view: the OSS webhook dispatcher, the Enterprise webhook operations layer | ✅ Implemented |
| `webhooks.E001`–`E002` system checks (`webhooks/checks.py`) | Startup guard rails for outbound webhooks | ✅ Implemented, **stable IDs** |
| `VISIBAN_AUTOMATION_BACKEND` setting (superseded) | — | Superseded, will not be built: automation uses `CARD_MUTATION_HOOKS` and the change feed (#3263) |
| `MOVEMENT_EXPORT_BACKENDS` list (`boards/hooks.py`) | Enterprise delivery report export | ✅ Implemented in `boards/hooks.py` |
| `ANALYTICS_EXTENSIONS` list (`boards/hooks.py`) | Enterprise analytics panels | ✅ Implemented in `boards/hooks.py` |
| `TEMPLATE_PROVIDERS` list (`boards/hooks.py`) | External board-template registration by installed packages (#1115; tracked further in #504) | ✅ Implemented — `boards/hooks.py` + `boards/template_sync.py`, synced via `post_migrate` in `BoardsConfig.ready()` |
| `CUSTOM_FIELD_VALIDATORS` list (`boards/hooks.py`) | Enterprise per-type custom field validators, **card** values (#371) | ✅ Implemented — `boards/hooks.py`, applied at the serializer boundary |
| `SWIMLANE_CUSTOM_FIELD_VALIDATORS` list (`boards/hooks.py`) | Enterprise per-type custom field validators, **swimlane row** values | ✅ Implemented in `boards/hooks.py`, applied at the serializer boundary |
| `custom_field_value_changed` signal (`boards/signals.py`) | Enterprise custom field change audit trail, **card** values | ✅ Implemented in `boards/signals.py` |
| `swimlane_custom_field_value_changed` signal (`boards/signals.py`) | Enterprise custom field change audit trail, **swimlane row** values | ✅ Implemented in `boards/signals.py` |
| `post_notification_created` signal (`boards/signals.py`) | Enterprise channel delivery (enterprise #34) | ✅ Implemented in `boards/signals.py` |
| `GROUP_MOVE_GUARDS` list (`groups/hooks.py`) | Enterprise directory sync (SCIM): refuse moving a directory-managed group | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `GROUP_MANAGED_BY_PROVIDERS` list (`groups/hooks.py`) | Enterprise directory sync: the read-only `managed_by` label on a group | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `group_moved` signal (`groups/signals.py`) | Enterprise directory sync and audit | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `group_member_role_changed` signal (`groups/signals.py`) | Enterprise directory sync | ✅ Implemented in 1.3, **stable (1.0+ rules)** |
| `BaseSnapshotStorage` / `SNAPSHOT_STORAGE_BACKEND` | Enterprise S3 snapshots (enterprise #37) | Not yet implemented |
| `post_reminder_due` signal | Enterprise reminder delivery (enterprise #35) | Not yet implemented |

**Yes, but:**

- **Analytics admission:**
    - Call `with analytics_slot(user, board_id=..., endpoint=..., wait=False):` after authorizing the board and validating parameters.
    - Every `flow_metrics.load_*` call now counts its movement rows (`row_counter().count_rows(n, held=...)`): on the slot's ticket inside a slot, and outside one on a fresh counter for each read. A load makes several reads, so a call with no slot can hold about twice `settings.ANALYTICS_MAX_MOVEMENTS`.
    - Held rows count against that setting; streamed rows count against a fixed multiple of it.
    - Over budget, a load raises `AnalyticsTooLarge`. It renders as `422` `analytics_too_large` through DRF; `body()` is the MCP error shape.
    - Each counter also carries a deadline of `settings.ANALYTICS_MAX_SECONDS`. Inside a slot it is counted from admission and also bounds every query (on PostgreSQL through `statement_timeout`). Outside one, each read's fresh counter gets its own.
    - Any read that runs past the deadline raises `AnalyticsTimedOut` (renders as `503` `analytics_timeout`, no `Retry-After`), a scheduled report included.
    - Enterprise callers must expect both errors, and should take a slot so their reads share one ticket and count against `ANALYTICS_MAX_CONCURRENT` (`AnalyticsBusy`, `503`).
    - Inside a slot, a REST request whose client disconnects ends with `AnalyticsAbandoned`: let it propagate, as nobody receives the answer.
    - Pinned by `boards/tests/test_analytics_admission_2428.py` (`AbsentTicketTests`, and the `422` rendering in `AnalyticsGateViewTests`) and `boards/tests/test_analytics_request_bound.py` (the deadline, outside a slot too).
    - These codes and settings follow the 1.0+ compatibility rules.
- **Card-detail extension sections:**
    - The shape may change until the first real extension ships, then it is stable.
    - Object protocol: `id`, `min_role` (fail closed to admin), optional `group`, and `section(card, user, role) -> dict | None`.
    - Optional editing (#2452): `edit_min_role` (fail closed to admin, never below member), `update(card, user, role, values)`, and `"editable": True` per field. OSS owns the endpoint, the role and value checks, the history row and the live update; the extension stores the values.
    - `group` is `about`, `progress` or `connected` (default `about`): the Card-tab section the record renders in. Any other value drops the section uncalled.
    - Sections are filtered by role before the call (Security Invariants Rule 12), validated against a closed field set (text, number, date, choice), isolated per extension, and served only by `GET /boards/{b}/cards/{c}/extensions/` and the `PATCH` below it.
    - The `group` set and its default are pinned by `boards/tests/test_card_extension_group_2905.py` (`SectionGroupPinnedTests`, which also checks the browser parser's copy).
    - The slot is OSS; the domain records and their models are not. See [Card-detail extensions](../development/card-detail-extensions.md).
- **Parent-item naming:** plain terminology, no schema. Empty means "Parent" / "Parents". Not on the public share or MCP.
- **Enterprise URL extension point:** skipped only when the `enterprise` package or `enterprise.urls` is absent. Any other import failure inside the enterprise code is re-raised at startup (see below).
- **Enterprise settings include:**
    - Skipped only when the `enterprise` package or `enterprise.settings` is absent; any other import failure is re-raised at startup (see below).
    - Constraint: the include must not replace `ACCOUNT_PASSWORD_RESET_TOKEN_GENERATOR` with anything that is not `accounts.tokens.VisibanPasswordResetTokenGenerator` or a subclass of it (subclasses are accepted).
    - System check `accounts.E001` (Error) stops startup otherwise; `SILENCED_SYSTEM_CHECKS = ["accounts.E001"]` is the explicit opt-out.
- **`extension_urlpatterns` module attribute:**
    - It is a list holding the *same pattern objects* that are appended to `urlpatterns` from `enterprise.urls.enterprise_urlpatterns`; the gate matches them by object identity.
    - An extension must keep its routes in `enterprise_urlpatterns` and must not re-wrap, copy, or rebuild them (for example a new `path()`/`re_path()` around the same view) after that list is handed to OSS, or its routes are silently treated as OSS routes.
    - Pinned by `accounts/tests/test_forced_change_session_exemptions.py`. Identity rule: [Authorization entry points](../development/authorization-entry-points.md) and the [security invariants registry](../development/security-invariants.md).
- **`PENDING_ACTION_EXTRA_GATED_PREFIXES` setting:**
    - Tuple of path prefixes, each with a leading and trailing slash, that `PendingAccountActionMiddleware` gates like `/accounts/` and `/admin/`. Default `()`.
    - Validated by `accounts.E004`. See [Authorization entry points](../development/authorization-entry-points.md).
- **`PENDING_ACTION_EXTRA_EXEMPT_VIEWS` setting:**
    - Tuple of exact resolved view names; each must meet the admission rule in [Authorization entry points](../development/authorization-entry-points.md). Default `()`.
    - Validated by `accounts.E006`; a name that resolves to an OSS-gated view is rejected by `accounts.E007` and ignored at runtime.
- **Email confirmation mode (`accounts.email_confirmation`, #3647):**
    - `effective_email_verification() -> str` returns `"mandatory"`, `"optional"` or `"none"`; `email_confirmation_required() -> bool` is true for `mandatory`. Both names, signatures and the three values are stable.
    - The order is `ACCOUNT_EMAIL_VERIFICATION` when it is not `None`, then the site setting, then `optional`.
    - **Changed in 1.3:** `settings.ACCOUNT_EMAIL_VERIFICATION` is `None` when `EMAIL_VERIFICATION` is unset or blank. It used to be `"optional"`. An extension that reads the setting directly must call the function instead.
    - An enterprise settings include may still set `ACCOUNT_EMAIL_VERIFICATION`, and its value wins over the site setting. A value outside the three (or `None`) stops startup.
    - Don't read allauth's `app_settings.EMAIL_VERIFICATION`: outside a request it answers `mandatory`, without a database query.
    - Within a request the mode is read once and kept for that request. Outside one, each call queries the database.
    - The settings include must keep `ALLAUTH_SETTING_GETTER = "accounts.email_confirmation.allauth_setting"`, or chain to it. Without it allauth raises an error on the `None`.
    - Pinned by `accounts/tests/test_email_confirmation_mode_3647.py`.
- **`TicketAuthMiddleware`:**
    - Authenticates a WebSocket upgrade from a `?ticket=` parameter.
    - Must be nested *inside* `AuthMiddlewareStack` (`AuthMiddlewareStack(TicketAuthMiddleware(URLRouter(...)))`); see its docstring for why, and [WebSockets](../api/websockets.md) for the handshake.
- **`accounts` system checks:** IDs are never reused or renumbered, so `SILENCED_SYSTEM_CHECKS` entries keep working. The IDs are:
    - `E001`: reset-token generator lost the address binding.
    - `E002`: allauth by-code password reset enabled.
    - `W001`: session engine cannot support WebSocket credential revocation.
    - `E003`: `FRONTEND_URL` under a gated path.
    - `E004`: malformed `PENDING_ACTION_EXTRA_GATED_PREFIXES` entry.
    - `E005`: pending-action middleware missing from `MIDDLEWARE` or placed before `AuthenticationMiddleware`.
    - `E006`: malformed `PENDING_ACTION_EXTRA_EXEMPT_VIEWS` entry.
    - `E007`: exempt view that is OSS-gated.
    - `E008`: `changepassword` command no longer provided by `operator_commands`.
    - `E009`: the same for `createsuperuser` ([security invariants](../development/security-invariants-revocation.md#rule-3-anything-that-grants-access-declares-what-revokes-it) Rule 3).
    - `E011`: `HeadAsGetMiddleware` missing from `MIDDLEWARE` or placed after a middleware that reads the request method (since 1.3).
    - `W002`: wildcard `ALLOWED_HOSTS` with no public origin listed in `CORS_ALLOWED_ORIGINS` / `CSRF_TRUSTED_ORIGINS` and no exact public host in `ALLOWED_HOSTS` (WebSockets then depend on proxies forwarding `Host` unchanged).
    - `W003`: a certificate in the extra CA file has expired or isn't a CA certificate.
    - `W004`: allauth login by code enabled (unsupported).
    - `W005`: `CSRF_COOKIE_DOMAIN` is set and no trusted origin is under it.
- **Enterprise WebSocket routing extension point:**
    - Mirrors the HTTP URL extension point above. Skipped when the `enterprise` package or `enterprise.routing` is absent; any other import failure is re-raised at startup (see below).
    - Consumers registered here must refuse a handshake with `accounts.ws_auth.refuse_handshake(consumer, code)` (accept, then close at once with a 4000-4999 code), as the OSS consumers do. A close before accept reaches the client as HTTP 403 under Daphne, so its code is lost.
    - **Stable:** `refuse_handshake`'s signature and behavior are part of this extension point. See [Authorization entry points](../development/authorization-entry-points.md).
- **`BOARD_EVENT_HOOKS` list:**
    - Signature `(board_id: int, event_type: str, event_id: int) -> None`.
    - Fired once per persisted change-feed row from `boards.broadcast.persist_board_event` via `transaction.on_commit(..., robust=True)`, never on rollback.
    - Handler exceptions are logged (name, ids, exception class) and swallowed. It is synchronous, so no blocking I/O, and gives no ordering guarantee across rows.
    - Readers use `boards.services.feed.feed_queryset` / `serialize_feed_rows`, never raw `BoardEvent.data`.
    - OSS registers nothing. Pinned by `boards/tests/test_board_event_hooks.py`.
- **`feed_queryset` / `serialize_feed_rows`:** the change feed's two redaction layers (row exclusions, then per-reader field stripping) as one call each, shared with `GET /boards/{id}/events/`. Pass the reader's role and id; an external receiver reads as `role="viewer", reader_id=None`.
- **`webhooks` system checks:** `E001` is `WEBHOOKS_ENABLED` with `DEMO_MODE`; `E002` is an unusable `WEBHOOK_ALLOWED_PRIVATE_TARGETS` entry (a `/0`, a public range, or a never-admitted address).
- **`MOVEMENT_EXPORT_BACKENDS` list:**
    - Called from `GET /boards/{id}/movements/?export=<format>`: first registered backend only, after the export throttle and `export_min_role` gate, audited in `BoardExportLog`.
    - Every row carries `imported_from_username`: `NULL` = recorded on this board; a string (`""` if the source named nobody) = imported, `moved_by` is the importer, show it as "imported, originally \<name\>".
    - By default the queryset holds movements of live cards only (`card` is never `None`).
    - Since 1.3 a backend that sets `accepts_deleted_cards = True` on the callable also receives the retained history of hard-deleted cards, with `card=None` and the identity in `card_uid` / `card_title`; a backend without the attribute is unaffected.
- **`ANALYTICS_EXTENSIONS` list:**
    - Consumed by `boards/views/analytics.py` into the summary's `extension_panels`, rendered by the Summary tab (`SummaryView` / `ExtensionPanels`). Payload contract (additive-only): [`docs/api/board-analytics.md`](../api/board-analytics.md#extension-panel-payload).
    - Each callable declares `min_role` (`viewer` / `collaborator` / `member` / `admin` / `site_admin`). OSS filters on the caller's board role through `boards.permissions.analytics_extensions_for_role` before calling any panel.
    - An unset or invalid `min_role` means `admin` (fail closed, changed in 1.2).
    - The callable signature `(board, request) -> dict` is unchanged.
    - **Time limit** (*since 1.3*, #3617): panels run in list order in what is left of the summary's `ANALYTICS_MAX_SECONDS` after the core data is computed. The limit is for the whole request, not per panel.
        - A panel still running at the deadline is dropped when it returns, and later panels are dropped without being called. The core summary is still sent.
        - OSS does not interrupt a running panel. A query it starts past the deadline raises `AnalyticsTimedOut`, and on PostgreSQL a running statement is canceled. In a long loop, call `boards.services.analytics_admission.check_deadline()`.
        - Set your own timeout on anything else, such as an HTTP call: until the panel returns, it holds the response and an analytics slot.
        - Let `AnalyticsTimedOut` and `AnalyticsAbandoned` propagate.
        - A dropped panel is absent from `extension_panels`, and the server logs a warning with the callable's name and `time limit`.
        - Pinned by `boards/tests/test_analytics_panel_time_limit_3617.py`.
- **`SWIMLANE_CUSTOM_FIELD_VALIDATORS` list:** a separate list from the card one, not a widening of it: a validator registered against the card signature may read card-only attributes, so feeding it a swimlane definition could raise. A validator that is generic across both levels registers in both lists.
- **`custom_field_value_changed` signal:** sent from `boards/services/custom_fields.py`, once per changed value. Since 1.3 a dimension choice rename that updates its cards also sends it, once per card, archived cards included, all in one transaction. Not sent by bulk import; see [Board import](open-core-boundary.md#board-import-oss-vs-migration-wizard-enterprise).
- **`swimlane_custom_field_value_changed` signal:**
    - Sent from `boards/services/custom_fields.py`. Not sent by bulk import; see [Board import](open-core-boundary.md#board-import-oss-vs-migration-wizard-enterprise).
    - Separate from the card signal for the same reason as the validator list above: reusing it would mean sending `card=None` to receivers that guarantee a card.
- **`post_notification_created` signal:**
    - Sent from `boards/services/notifications.py`.
    - **Opposite dispatch convention to the two custom-field signals above:** sent *after* the enclosing transaction commits (via `transaction.on_commit`) and with `send_robust`, so a receiver that raises is logged and dropped and cannot roll back the notification it is reporting or fail the request.
    - When no transaction is open (both notification management commands, and the description-mention path), `on_commit` runs the callback immediately and synchronously, so a receiver doing network I/O owns its own timeout.
    - Kwargs: `notification`, `recipient`, `actor`, `context` (a per-`action_type` dict carrying detail that is not reachable from the row, such as the comment body or the from/to column names).
    - *Since 1.3* every context that carries `comment_body` also carries `comment_body_format` (`"plain"` or `"markdown"`). A `"markdown"` body may hold `![alt](attachment:<id>)` image references, which are card attachment ids and never file URLs. Pinned by `boards/tests/test_comment_body_format.py` (`SignalContextTests`).
- **`GROUP_MOVE_GUARDS` list:**
    - Signature `(group, new_parent, actor) -> None | str`.
    - Called by `groups.moves.reparent_group`, the only writer of `Group.parent` (pinned by `groups/tests/test_group_parent_writer_scan_3036.py`), after the moved group and the destination's ancestor chain are locked and the move rules are re-checked, before the write. It is called on every real move, a move to top level (`new_parent=None`) included.
    - `group` is the locked, reloaded row (`group.parent` is the current parent); `actor` is a `User` or `groups.moves.SYSTEM`, never `None`.
    - **Fail closed:** only `None` allows. A non-empty string of at most 200 characters refuses with that reason (REST: `403 {"detail": <reason>, "code": "group_move_refused"}`, shown to the actor as plain text, so it must not name anything the actor cannot see).
    - Any other value or any exception refuses with a fixed generic reason, and an exception is logged with the guard's qualified name, the group id and the exception class only.
    - Guards must not write (the parent is written by primary key, so mutating the arguments saves nothing) and must not do network IO: the chain rows stay locked while they run.
    - Pinned by `groups/tests/test_group_move_guards_3036.py`.
- **`GROUP_MANAGED_BY_PROVIDERS` list:**
    - Signature `(group_ids: Sequence[int]) -> Mapping[int, str]`; OSS stores nothing (no column).
    - A group list calls each provider once with every visible group's id, a single group with one id; navigation-only groups are never passed and render `null`.
    - The first provider with a label wins. A label is stripped and must be a non-empty string of at most 64 characters, else it is dropped and logged.
    - A provider that raises is logged and skipped, so the field is `null`: it is display-only, and enforcement belongs in `GROUP_MOVE_GUARDS`.
    - With no provider registered: no call, no query, always `null`.
    - Pinned by `groups/tests/test_group_managed_by_3036.py`.
- **`group_moved` signal:**
    - Kwargs may be added, never removed or renamed.
    - Sent by `groups.moves.reparent_group` after commit (`transaction.on_commit(..., robust=True)` then `send_robust`); a rollback, a refused move or an unchanged parent sends nothing.
    - Kwargs (plain values): `group_id`, `old_parent_id`, `new_parent_id` (`None` = top level), `actor_id` (`None` for a system move), `source` (`"api"` a person, through REST or the Django admin; `"system"`; `"extension"`), `history_entry_id` (the move's group History row) and `undo_of_entry_id` (the History row an undo reversed; `None` otherwise).
    - An undo is its own move and sends its own `group_moved`.
    - A failing receiver is logged (receiver name, group id, exception class; no payload) and dropped.
    - Receivers re-read state, defer their own IO (they run on the request thread), ignore their own `source` and must not log personal data.
    - Pinned by `groups/tests/test_group_signals_3036.py`.
- **`group_member_role_changed` signal:**
    - Same dispatch convention as `group_moved`.
    - Sent by `groups.services.set_member_role`, the only writer of an existing membership's role (pinned by the writer scan above), when the role actually changes: today `PATCH /groups/{id}/members/{user_id}/` and an ownership transfer that raises the new owner's direct role (any Django admin transfer; over REST, only for an admin of a parent group whose direct role here is lower).
    - **Not sent** when a member is added or removed (invite redemption, join, add, remove, or an ownership transfer that creates the new owner's direct membership).
    - Kwargs: `group_id`, `user_id`, `old_role`, `new_role`, `actor_id`, `source`, `history_entry_id` (the change's group History row).

### A broken enterprise install fails startup (#1753)

The three import sites above (`visiban/settings.py`, `visiban/urls.py`, `visiban/asgi.py`) catch only `ModuleNotFoundError`, and only when `visiban.enterprise_imports.enterprise_module_missing` says the missing module is the `enterprise` package itself or the module that site imports (`enterprise.settings`, `enterprise.urls`, `enterprise.routing`). An OSS-only install starts as before.

*Changed in 1.3:* the process now stops at startup with the error, rather than starting without its settings or routes, when an enterprise package:

- is missing its own dependency,
- imports a missing `enterprise.*` submodule of its own, or
- raises `ImportError: cannot import name ...`.

### Overriding `REST_FRAMEWORK` from the enterprise settings include

`visiban/settings.py` ends with `from enterprise.settings import *`, so assigning a new `REST_FRAMEWORK` dict **replaces** the OSS one rather than merging into it. An enterprise override must start from a copy of the OSS dict (or update individual keys in place) and keep every key OSS relies on, including those added in 1.2:

- `DEFAULT_FILTER_BACKENDS` must keep `visiban.filters.CodedDjangoFilterBackend` (#1832). It answers a malformed query parameter with `{detail, code: "invalid_query_param"}`. Falling back to the stock `DjangoFilterBackend` changes that 400 body, which is part of the API contract.
- `DEFAULT_THROTTLE_RATES` must keep every scope OSS defines (`user_search`, `card_query`, `board_import`, `invite_email_*`, `password_change`, and the rest). A view that names a scope missing from this dict fails with `ImproperlyConfigured` on its first throttled request. Add enterprise scopes by updating the dict, not by replacing it.
- `DEFAULT_THROTTLE_CLASSES` must stay in place. Dropping it removes the global anon/user limits from every view that does not name its own throttle classes (scoped throttles are attached per view).
- `NUM_PROXIES` keys every per-IP throttle and `visiban.utils.get_client_ip`. Dropping it falls back to DRF's default (`None`): DRF then keys throttles on the whole client-controlled `X-Forwarded-For` string, so a client can pick a fresh bucket per request and bypass per-IP throttles. `get_client_ip` also falls back to `REMOTE_ADDR`, so every client shares the proxy's address for the admin allowlist, allauth rate limits and the MCP pre-auth throttle.
- `DEFAULT_AUTHENTICATION_CLASSES` must keep `accounts.authentication.PATAuthentication` first, because it makes DRF answer authentication failures with 401 instead of 403.
    - `DEFAULT_PERMISSION_CLASSES` must keep `rest_framework.permissions.IsAuthenticated`, `MustNotHavePendingPasswordChange`, `MustNotHavePendingUsernameChange` and `accounts.permissions.TokenHasScope`.
    - `IsAuthenticated` matters most: both forced-change gates return `True` for anonymous requests, so it is the only thing blocking anonymous access on views that use the default permissions (for example `PendingEmailView`, `ConnectedAccountsView` and `ConnectedAccountDetailView`).
    - Dropping any of them silently removes the forced-change gate or personal access token scopes ([Security Invariants](../development/security-invariants.md)).
    - An extension authenticator that returns `(user, None)` is no longer treated as a session: setting a first password, changing the email address or username, and disconnecting a sign-in provider answer `403` for it, and so does minting a WebSocket ticket.
    - An extension authenticator must not subclass `SessionAuthentication` unless it authenticates from the cookie session.
- `DEFAULT_PARSER_CLASSES` must keep `visiban.parsers.StrictJSONParser` (a lone UTF-16 surrogate in a JSON body is a `400`, not a PostgreSQL encoding `500`), `visiban.parsers.LimitedFormParser` and `visiban.parsers.LimitedMultiPartParser`, in that order.
    - The two form parsers answer a form body over Django's upload limits with the documented JSON `400`: `DATA_UPLOAD_MAX_NUMBER_FILES` and `DATA_UPLOAD_MAX_NUMBER_FIELDS` for a multipart or urlencoded body, and `DATA_UPLOAD_MAX_MEMORY_SIZE` for a multipart body only (the same limits hit outside a parser are covered by `EXCEPTION_HANDLER`, below).
    - Dropping the key falls back to DRF's stock parsers, which let Django answer those bodies with an undocumented HTML `400`, and lets a lone UTF-16 surrogate in a JSON body reach PostgreSQL as an unhandled `500`.
    - The same holds for an enterprise view or `@action` that pins `parser_classes`: it must use the `visiban.parsers` classes, not DRF's `JSONParser`, `FormParser` or `MultiPartParser`.
- `DEFAULT_PAGINATION_CLASS` (`visiban.pagination.OffsetCountPagination`; the default page size of 50 is hardcoded there, `PAGE_SIZE` is not read), `DEFAULT_VERSIONING_CLASS`, `DEFAULT_VERSION`, `ALLOWED_VERSIONS` and `DEFAULT_SCHEMA_CLASS` are part of the public API contract.

- `MIDDLEWARE` must keep `visiban.middleware.HeadAsGetMiddleware`, after WhiteNoise and before any middleware that reads the request method (since 1.3).
    - It hands a `HEAD` request to everything after it as the `GET` of the same URL, extension views included ([Rule 29](../development/security-invariants-reads.md#rule-29-a-head-request-is-the-get-of-the-same-url)).
    - System check `accounts.E011` stops startup otherwise.

- `MIDDLEWARE` must keep `visiban.middleware.TrustedProxyMiddleware` first (since 1.3).
    - It removes `X-Forwarded-For` from a connection outside `TRUSTED_PROXY_RANGES`. Without it, DRF's throttles still read the header there.
    - It does nothing while that setting is unset. There is no system check for it.

- `MIDDLEWARE` must keep `visiban.middleware.UploadAccountMiddleware`, after `AuthenticationMiddleware` (since 1.3).
    - It names the account on `GET /api/v1/auth/me/`, which nginx uses to [limit large uploads per account](../administration/limits-import.md#large-request-bodies). Without it all accounts share one limit.
    - There is no system check for it.

- `MIDDLEWARE` must keep `visiban.middleware.SignInMethodsMiddleware`, before `CsrfViewMiddleware` (since 1.3).
    - allauth's views accept `GET`, `HEAD` and `POST`; any other method gets `405`. This includes extension subclasses of them and added providers built on allauth's view classes.
    - DRF views are not affected, even where one inherits from an allauth view.
    - There is no system check for it.

- `MIDDLEWARE` must keep `visiban.middleware.RequestCharsetMiddleware`, after `CorsMiddleware` and before anything reads `request.GET` or `request.POST`.
    - It answers a request whose `Content-Type` declares a denied charset (`utf-7`, `unicode-escape`, `raw-unicode-escape`, `punycode`, `idna`, `undefined`, or a non-text codec such as `hex`) with a JSON `400`; every other charset passes.
    - Dropping it (an enterprise settings include can replace `MIDDLEWARE` wholesale) lets `charset=utf-7` turn plain ASCII in a multipart field or file name (and, under WSGI, the query string) into a lone UTF-16 surrogate, which PostgreSQL rejects as an unhandled `500`.
    - There is no system check for it (unlike `accounts.E005`), so this bullet is the only guard.

- `MIDDLEWARE` must keep `visiban.middleware.SessionOutageMiddleware` immediately after `django.contrib.sessions.middleware.SessionMiddleware`, which keeps its own dotted path.
    - With `SESSION_ENGINE` set to `django.contrib.sessions.backends.cache` (or a subclass), it makes a cache outage answer the documented `503` with `code: "session_unavailable"` on requests that authenticate with or read the session, and keep the session cookie. For every other engine it does nothing.
    - Dropping it brings back the pre-1.3 behavior: a cache outage reads as no session, REST answers `401`, the web app signs the user out and the session cookie is deleted.
    - There is no system check for it, so this bullet is the only guard.

- `MIDDLEWARE` must keep `visiban.middleware.CsrfCookieDomainMiddleware`, after `django.middleware.csrf.CsrfViewMiddleware`, which reads the incoming CSRF cookie and writes the outgoing one (since 1.3).
    - With `CSRF_COOKIE_DOMAIN` set (or recently unset), it sends the CSRF cookie with `GET /api/v1/auth/user/`, so a session that began before the change can still write.
    - There is no system check for it.

- `MIDDLEWARE` must keep `accounts.middleware.LegacyTokenDeprecationMiddleware` (since 1.3). It has no ordering requirement; the shipped settings list it last.
    - It adds the `Deprecation` and `Link` headers to responses to a legacy (unscoped) personal access token.
    - There is no system check for it.

- `EXCEPTION_HANDLER` must stay `visiban.exceptions.api_exception_handler` (#2073), or an override must chain to it. It answers the upload-limit errors Django raises outside a parser (a query string over `DATA_UPLOAD_MAX_NUMBER_FIELDS`, a `request.body` read over `DATA_UPLOAD_MAX_MEMORY_SIZE`) with the documented JSON `400`; dropping it returns those to an HTML `400` on every view, enterprise ones included.

```python
# enterprise/settings/...
from visiban.settings import REST_FRAMEWORK  # noqa: F401

REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["my_enterprise_scope"] = "60/min"
```

!!! note "Verification scope (#1876)"
    The check that no enterprise `ANALYTICS_EXTENSIONS` panel lacks `min_role` covered only the `main` branch of `visiban/visiban-enterprise`, which held no panel registrations at the time. It says nothing about private forks or out-of-tree add-ons.

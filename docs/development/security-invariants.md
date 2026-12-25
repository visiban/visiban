# Check every surface before you call a security fix done
<a id="security-invariants-registry"></a>

Some security rules apply on more than one transport. This page lists each rule and every surface that must enforce it.

**Why it matters:** A fix on one transport (for example REST) is incomplete until every other surface that must enforce the same rule has been checked. A reviewer of a change that touches a rule can walk the whole row instead of only the surface in the diff.

The `security-review`, `rbac-check`, `completeness-check` and `architect` agents
read this page. For any diff that touches a listed rule, they verify every
surface in that rule's table and report a surface that doesn't enforce the rule
as a finding.

The `threat-model` skill (`.claude/skills/threat-model/SKILL.md`) is the
architecture-stage counterpart: it runs before `architect` on a feature that adds
an auth path, an authorization boundary change, external data ingress, an
OSS-to-enterprise extension point or an anonymous read surface, and walks this
registry's rows as part of its method. It reasons about design; the agents above
audit code.

## How to read a rule

Each rule has a statement, the reason it exists, and a table:

| Column | Meaning |
|---|---|
| Surface | The transport or flow through which the rule can be reached |
| Entry point | The file and function (or class) where a request on that surface starts |
| Enforced via | The code that applies the rule on that surface today |

Entry points use file and function names, not line numbers, so the table survives edits. Paths are relative to `backend/`.

Where a rule has a shared implementation, it lives in `visiban/authorization.py` and the "Enforced via" column names it. The exceptions are listed under "What it doesn't enumerate" below.

**What the tests enumerate.** `accounts/tests/test_auth_entry_points.py` enforces Rules 1 and 2. It discovers every routed REST and non-DRF view, every routed WebSocket consumer, the MCP transport, every invite-link model, and every function that looks an invite up by its token, and fails when one skips the shared function.

- It checks that each top-level path segment with a route is either gated by `PendingAccountActionMiddleware` or recorded as serving no session HTML.
- It checks that every route under the gated prefixes, Django admin views included, has a recorded forced-change decision (`gated` or `exempt: <reason>`) that the middleware keeps for each pending flag.
- It enumerates Rule 6 too, through `GroupPlacementEntryPointTests`: every function that writes `Board.group` must call the shared group-admin check or be allowlisted.
- It pins the registration and OAuth adapter call sites to the shared functions and to `registration_token_kind` (Rule 4 dispatch).

**What it doesn't enumerate.**

- Rule 3: the revocation table is a review checklist.
- Rule 5, Rule 9, Rule 10, Rule 13, Rule 14, Rule 15, Rule 16, Rule 17, Rule 18, Rule 25, Rule 26 and Rule 27: review checklists, pinned by the tests named under each.
- Locking: the concurrent tests for each consume-once path cover it.
- Rules 11 and 12 are enumerated by their own tests instead: `groups/tests/test_group_member_guards.py` `GroupMembershipEntryPointTests` (Rule 11) and `boards/tests/test_analytics_panel_min_role_1826.py` `AnalyticsExtensionsEntryPointTests` (Rule 12). Both rules also keep their shared function outside `visiban/authorization.py` (`groups/services.py` `lock_membership_for_removal_or_demotion` and `boards/permissions.py` `analytics_extensions_for_role`), an accepted deviation from step 5 of [How to add a rule](#how-to-add-a-rule).
- Rule 16 also keeps its shared function outside `visiban/authorization.py` (`accounts/models.py` `record_access_flag_changes`, beside the log model it writes), a deviation from the same step.
- Rule 18 also keeps its shared function outside `visiban/authorization.py` (`groups/views.py` `_is_owner_with_admin_membership`, beside the two group actions that call it), a deviation from the same step.
- Rule 22 is enumerated by its own test instead: `boards/tests/test_outbound_tls_coverage_3001.py` `OutboundTlsCoverageTests`. Its shared module is `visiban/tls_trust.py`, outside `visiban/authorization.py`, since it decides whom the server trusts rather than who may act, a deviation from the same step.
- Rule 21: a review checklist, pinned by the tests named under it. It keeps its shared function outside `visiban/authorization.py` (`boards/services/storage_budget.py` `storage_budget_refusal`), since it bounds storage rather than deciding who may act, a deviation from the same step.

**Go deeper:** [Authorization Entry Points](authorization-entry-points.md) says what each entry point calls and how that test finds them.

## Rule 1: Account-state gates apply to every transport

**Rule.** An account with a forced change pending (`must_change_password`,
`must_change_username`) or that's inactive is refused on every transport, not
only REST.

**Why.** The gates are easy to add as DRF permission classes and forget
everywhere else. A client that can't call REST shouldn't be able to read or
write the same data over MCP, a socket, an invite link or an import.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST | `visiban/settings.py` `REST_FRAMEWORK["DEFAULT_PERMISSION_CLASSES"]` | `visiban.permissions.MustNotHavePendingPasswordChange` and `MustNotHavePendingUsernameChange`, from the defaults |
| REST authentication | `accounts/authentication.py` `PATAuthentication`; DRF `SessionAuthentication` and `TokenAuthentication` (`DEFAULT_AUTHENTICATION_CLASSES`) | `resolve_personal_access_token` and DRF's classes refuse an inactive user |
| Login and session issuance | `accounts/views.py` `ThrottledLoginView`; `accounts/backends.py` `EmailBackend`; `accounts/adapter.py` `SocialRegistrationAdapter` | `ModelBackend` and `EmailBackend.authenticate` call `user_can_authenticate` (inactive users are refused); `ThrottledLoginView` mints the DRF `Token` only after authentication succeeds; for existing social accounts allauth's `respond_user_inactive` handles an inactive user |
| MCP | `mcp_server/auth.py` `BearerAuthMiddleware` | `_authenticate_and_authorize` calls `_enforce_account_state`, which calls `visiban.authorization.account_state_denial` and returns the gate's message and code |
| WebSocket ticket mint | `accounts/views.py` `WSTicketView` | Explicit `permission_classes`, plus a session check in `accounts/ws_auth.py` `credential_for_request` |
| WebSocket handshake | `accounts/ws_auth.py` `TicketAuthMiddleware`, `_resolve_ticket_user`, `HandshakeOutageMiddleware`; Channels `AuthMiddlewareStack` | `_resolve_ticket_user` and Django's auth backends refuse an inactive user |
| WebSocket (board) | `boards/consumers.py` `BoardConsumer.connect`, `_check_access` | `visiban.authorization.authorize_account` at connect and on the periodic re-check |
| WebSocket (group) | `groups/consumers.py` `GroupConsumer.connect`, `_check_access` | Same as the board consumer: same `connect` refusal through `refuse_handshake` and `authorize_account` call; periodic re-check runs `load_live_ws_user` |
| Invite link redemption | `boards/views/invites.py` `JoinBoardView`; `groups/views.py` `JoinGroupView`; the grant at email confirmation | Permission classes at join; an `is_active` check at the confirmation grant |
| Notification producers | Signals, daily commands, comment mentions, assignment and board invite (listed below) | Membership per producer; active status centrally in `boards/services/notifications.py` `create_notifications` |
| JSON, CSV and Trello import | `boards/views/import_export.py` `BoardImportExportMixin.import_board`, `import_trello` | Served by `BoardViewSet`, so its explicit permission list |
| OAuth signup and connect | `accounts/adapter.py` `SocialRegistrationAdapter.pre_social_login`, `save_user` | `visiban.authorization.principal_is_active` and `account_state_denial` |
| allauth session views | `/accounts/` (`visiban/urls.py`, allauth's urlconf and the project's overrides) | `visiban/middleware.py` `PendingAccountActionMiddleware` |
| Django admin | `/admin/` (`django.contrib.admin.site`); `accounts/admin.py` `VisibanUserAdmin`; `boards/admin.py` `BoardMembershipAdmin` | Django's `AdminSite` active-staff check and `PendingAccountActionMiddleware` |
| Django admin (email, login identity and API token models) | `accounts/admin.py` `SuperuserOnlyAdminMixin`; admins for allauth `EmailAddress`, `SocialAccount`, `SocialToken`, `SocialApp` and DRF `TokenProxy` | Each stock admin is re-registered with the mixin, so view, add, change, delete and the module entry are limited to active superusers regardless of the model permissions a staff account holds (`accounts/tests/test_admin_third_party_restrictions.py`) |
| Django admin (Sites) | `accounts/admin.py` `SuperuserOnlyAdminMixin`; admin for `django.contrib.sites` `Site` | The Sites admin is re-registered with the mixin, so view, add, change, delete and the module entry are limited to active superusers regardless of the model permissions a staff account holds (#1621; `accounts/tests/test_admin_sites_restrictions.py`) |
| Admin API | `accounts/admin_views.py` `AdminUserDetailView`, `AdminUserDeactivateView` | `_ADMIN_PERMISSIONS` |
| Outbound webhooks (API and dispatcher) | `webhooks/views.py` `WebhookSubscriptionViewSet`; `webhooks/dispatch.py` `_deliver` | `TokenHasScope` and the other default gates; `configurer_has_standing` at delivery |

**REST:**

- Each permission class delegates to its shared gate (`visiban.authorization.PENDING_PASSWORD_CHANGE`, `PENDING_USERNAME_CHANGE`).
- Documented exceptions declare their own `permission_classes` so a forced-change user can reach them: `CurrentUserView`, `ChangePasswordView`, `ChooseUsernameView`, `/auth/user/` and `/auth/password/change/` (`visiban/urls.py`).
- Every `/api/v1/auth/` route is registered explicitly and anchored in `visiban/urls.py`, matching both slash forms.
- So each resolves to an explicitly chosen view: the project's override, or a deliberately kept stock view (logout, resend-email).
- dj-rest-auth's urlconfs aren't included (`accounts/tests/test_auth_routes.py`).
- The OpenAPI schema views (`visiban/urls.py`) declare `IsAuthenticated, TokenHasScope`.
- `boards/views/boards.py` `BoardViewSet` and `accounts/views.py` `WSTicketView` declare an explicit list that includes both gates.

**REST authentication:**

- `resolve_personal_access_token` rejects a PAT whose user is inactive (`visiban.authorization.INACTIVE`).
- `SessionAuthentication` and DRF's `TokenAuthentication` check `user.is_active`.
- The session-only account rules require the accepting authenticator to be a `SessionAuthentication` (`accounts/credentials.py` `request_is_interactive_session`, #1839). Those rules are:
    - first password, email and username change, provider disconnect, provider connect start
    - a first password, and an email change on an account with no usable password, also need a recent provider sign-in recorded in that session (Rule 3 "Password change sources" and "Account email change", #1260, #1932)
- An extension authenticator that returns `(user, None)` is refused by these rules. It must not subclass `SessionAuthentication` unless it authenticates from the cookie session.
- A cache-only session outage (`SESSION_ENGINE` `django.contrib.sessions.backends.cache`) never authenticates anyone.
- In that outage the session store raises `visiban.sessions.SessionUnavailable` instead of reading as no session (`visiban/middleware.py` `SessionOutageMiddleware`, #2143; `accounts/tests/test_rest_session_outage.py`):
    - A request that sends a session cookie answers `503` on every endpoint that authenticates with or reads the session, public (`AllowAny`) ones included, and the session cookie is kept.
    - Views with `authentication_classes = []` that never read it, such as the health probes and the public share-link board, answer as usual.
    - An absent or expired session is still a `401`.

**WebSocket ticket mint:**

- The explicit `permission_classes` are `IsAuthenticated`, both pending-change gates and `TokenHasScope`.
- A scoped token needs `read` as well as `write`: the view declares `required_scopes = [SCOPE_READ]` on top of the `write` that `PATAuthentication` requires of any `POST` (#3348, `accounts/tests/test_pat_scopes.py` `WSTicketScopeTests`). The sockets accept no token directly, so this is where a token's scopes are checked for them.
- The ticket is bound to the login session only when `accounts/ws_auth.py` `credential_for_request` finds the request authenticated by a session (the positive check in `accounts/credentials.py` `request_is_interactive_session`, #1839).
- So an authenticator that returns no credential object, even on a request carrying a session cookie, gets a 403.

**WebSocket handshake:**

- `_resolve_ticket_user` refuses an inactive user at redemption (`visiban.authorization.INACTIVE`).
- `AuthMiddlewareStack` resolves the session user through Django's auth backends.
- A database or cache outage while the handshake is authenticated or a routed consumer's `connect()` runs (enterprise consumers included) is refused with `1011`, and the socket is never admitted.
- `HandshakeOutageMiddleware` does that refusal. It wraps `AuthMiddlewareStack` from outside (#2086, #2144; `accounts/tests/test_ws_handshake_outage.py`).

**WebSocket (board):**

- `connect` refuses an unauthenticated scope user or one with no recorded credential, then calls `visiban.authorization.authorize_account`.
- Every refusal goes through `accounts/ws_auth.py` `refuse_handshake` before the channel-layer join, the keepalive ping or any frame (`accounts/tests/test_ws_handshake_refusal.py`).
- `refuse_handshake` accepts, then closes at once with 4001/4003, so the code reaches a client under Daphne (#2145).
- The periodic re-check runs `accounts/ws_auth.py` `load_live_ws_user`, which calls `authorize_account` on a freshly loaded row.

**Invite link redemption:**

- Join: POST declares `IsAuthenticated`, both pending-change gates and `TokenHasScope`. GET is `AllowAny`.
- The grant at email confirmation (#1704) runs through `boards/invites.py` `redeem_reserved_board_invites` and `groups/invite_registration.py` `redeem_reserved_group_invites`.
- Grant at confirmation: an inactive account is granted nothing and keeps its reservation (`user.is_active` is checked before any invite is read).

**Notification producers:** the entry points.

- `boards/signals.py` `notify_on_card_moved`.
- `boards/management/commands/notify_stale_cards.py` and `boards/management/commands/notify_due_soon.py`.
- `boards/views/cards.py` comment mentions and watchers (`member_ids`).
- `boards/utils.py` `notify_new_mentions`.
- `boards/services/cards.py` assignment. The assignee is validated by `_get_assignable_member_ids` in `boards/serializers.py` before the write.
- The group-move undo restore, `groups/moves.py` `_restore_unassigned_cards`, is a caller of assignment too:
    - Its assignee is checked by `AccessSnapshot.reason` under the card lock (the check runs after `lock_card_for_write`).
    - It passes `notify_assignee=False`, so it creates no notification.
- `_notify_assigned_on_create` (#2211): opt-in `notify_assignee`. The recipient is re-checked against `_get_effective_member_ids`, active status and `notif_card_assigned` at send through `_assigned_notification_recipient`.
- `boards/services/notifications.py` `notify_checklist_item_assigned`, called from `boards/views/cards.py` checklist create/PATCH (#2196). The assignee is validated by the same `_get_assignable_member_ids` pool in `CardChecklistSerializer` before the write, and the recipient re-checked against `_get_effective_member_ids` at send.
- `boards/views/boards.py` board-invite (the recipient is the member just created).
- `boards/management/commands/notify_needs_reassignment.py` (#3033):
    - Recipients are re-derived at send as the board's current admins through `boards/services/reassignment.py` `AccessSnapshot.admin_ids`, active only.
    - The bell verb is a count, never titles, and digest titles come only from boards the recipient administers at send time.
    - The bell row is re-synced only when the daily job runs, so for up to 24 hours it can show a stale count.
    - An admin demoted in between keeps the count-only row until the next run, while the queue it links to is re-authorized on every read.

**Notification producers:** how the rule is enforced.

- The invariant is split. Membership is per producer: `boards/services/notifications.py` `create_notifications` has no central membership check.
- So each producer limits its recipients to `boards/utils.py` `_get_effective_member_ids` before creating a row.
- An assignee isn't evidence of current access. An author adding a producer re-checks membership there.
- Active status is central: `create_notifications` drops inactive recipients in one bulk query. Every producer inherits it, and no row or `post_notification_created` signal is produced for them (`boards/tests/test_notify_stale_cards.py`, `boards/tests/test_notifications.py`, `boards/tests/test_notification_inactive_recipients.py`).

**OAuth signup and connect:**

- Signup creates the account in the same flow. Existing-account matching in `_handle_email_collision` considers active users only (`visiban.authorization.principal_is_active`).
- A `process=connect` callback for an inactive account, or one with a forced change pending, is refused (`visiban.authorization.account_state_denial`) before anything is linked, with a redirect to the SPA.
- The SPA starts a connect with `accounts/views.py` `ConnectedAccountStartView` (`POST /api/v1/auth/me/connected-accounts/<provider>/connect/`, #2233):
    - authenticated, CSRF-checked, interactive session only (`request_is_interactive_session`)
    - refused for a forced change pending by the default permission classes
    - configured providers only, and no caller-supplied `next`
- allauth stores the state in that session, so only that browser and user can complete the callback (`accounts/tests/test_social_connect_start_2233.py`).

**allauth session views:**

- The middleware evaluates `visiban.authorization.account_state_denial` limited to `FORCED_CHANGE_GATES`.
- An authenticated account with a forced change pending is redirected to `FRONTEND_URL` on GET and HEAD and refused with 403 on any other method.
- Exceptions are decided on the resolved view, not the path, and are listed in `PENDING_ACTION_EXEMPT_VIEWS`:
    - logout
    - the password-reset pages
    - the email-confirmation redirect
    - static result pages
    - each installed provider's SSO login and callback (connect is refused by the adapter, row above)
- Every exception is a view an anonymous visitor reaches with the same effect, or one that applies the gate itself.
- `/accounts/password/change/` and `/accounts/password/set/` redirect to the SPA's Settings page.
- The four `/accounts/password/reset/` pages redirect to the SPA's `/forgot-password` and `/reset-password/<uid>/<token>` routes (`accounts.views.PasswordResetRedirectView` and its key subclasses, #1554), keeping allauth's URL names so the exemptions above still apply.
- A malformed key also redirects to `/forgot-password`, and the key redirect is `no-store` with `Referrer-Policy: no-referrer`.
- Prefixes in `PENDING_ACTION_EXTRA_GATED_PREFIXES` and view names in `PENDING_ACTION_EXTRA_EXEMPT_VIEWS` extend the gate and its exceptions. Both default empty; they are the extension point for an installed extension package.
- Malformed entries fail the `accounts.E004` and `accounts.E006` system checks.
- `accounts.E007` reports these, and the middleware ignores them at runtime (checks don't run under gunicorn/ASGI):
    - an exempt-view entry naming a view that can serve a path under `/accounts/` or `/admin/` (regex and converter mounts included; unboundable routes count)
    - an exempt-view entry naming an OSS view (not one from the root URLconf's `extension_urlpatterns`) under an extra gated prefix
- `accounts.E005` fails startup if `MIDDLEWARE` drops the middleware or places it before `AuthenticationMiddleware`.
- Unauthenticated requests pass, so sign-in works. Inactive accounts are refused by the auth backends and allauth's `respond_user_inactive`.

**Django admin:**

- Django's `AdminSite` requires an active staff user.
- `PendingAccountActionMiddleware` applies the forced-change gates to every admin view the same way as for `/accounts/`, with `/admin/logout/` the only exception.
- `/admin/password_change/` redirects to the SPA's Settings page.
- The Group admin (`accounts/admin.py` `SuperuserOnlyGroupAdmin`) is limited to active superusers for list, view, add, change, delete and app-index visibility (#1617; `accounts/tests/test_admin_group_restrictions.py`).
- The workspace group admin (`groups/admin.py` `GroupAdmin`) is likewise limited to active superusers and is read-only apart from its "Transfer ownership" action (`groups/tests/test_admin_transfer_ownership.py`).

**Outbound webhooks (API and dispatcher):**

- The viewset enumerates the default chain (`IsAuthenticated`, both pending-change gates, `TokenHasScope`).
- Delivery runs with no request, so the account state that matters is the owner's.
- `configurer_has_standing` calls `visiban.authorization.authorize_account` (inactive, or a forced password or username change pending) and refuses a NULL `configured_by`, disabling the subscription with `creator_lost_access` before anything is sent.
- Standing is checked once per run.
- A run also stops before its next delivery when the row was disabled, re-pointed, rotated or taken over since it was read (`_still_configured_as_read`) (#863).

## Rule 2: A deactivated, removed or demoted principal loses access

**Rule.** A principal who is deactivated, removed from a board or group, or
demoted loses access everywhere, including open connections and credentials
already issued. Access is re-derived from current state, not from state captured
when the credential was issued.

**Why.** Credentials outlive the decision that granted them. A cached role, an
open socket or a previously minted token keeps working unless the surface
re-checks.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST | `boards/permissions.py` `get_board_role`; `groups/models.py` `user_has_group_access`, `group_access_resolver` | Role resolved from current membership on every request |
| REST board list, detail, star, update/destroy, cross-board card query, Home's My checks and attention counts | `boards/views/_helpers.py` `get_accessible_boards_queryset` and its predicate `board_access_q`; `groups/models.py` `get_group_ids_for_board_access` | Group-derived access from current `GroupMembership` rows only |
| REST needs-reassignment queue, bulk assign and the in-board cue | `boards/views/reassignment.py` `administered_boards`, `bulk_assign`, `BoardNeedsReassignmentView` | `get_board_roles`, re-read on every request |
| REST authentication | `PATAuthentication`; DRF `SessionAuthentication`, `TokenAuthentication` | Each checks `user.is_active` on every request |
| Login and session issuance | `accounts/views.py` `ThrottledLoginView`; `accounts/backends.py` `EmailBackend` | `user_can_authenticate` refuses inactive users at login; allauth `respond_user_inactive` handles existing social accounts |
| Personal access tokens and DRF auth token | `accounts/admin_views.py` `AdminUserDeactivateView._revoke_invite_links` | Deletes the user's PATs and DRF auth `Token` |
| MCP | `mcp_server/auth.py` `BearerAuthMiddleware`; `mcp_server/tools.py` | `resolve_personal_access_token` rejects inactive users; tools import `get_board_role` and `get_board_roles` |
| WebSocket handshake | `accounts/ws_auth.py` `_resolve_ticket_user`; Channels `AuthMiddlewareStack` | Ticket redemption refuses an inactive user; the session handshake uses Django's auth backends; a handshake whose checks raise a database or cache outage is refused with `1011`, never admitted (`HandshakeOutageMiddleware`, #2144) |
| WebSocket (board) | `boards/consumers.py` `BoardConsumer` | Periodic and per-frame `_refresh_role`, plus eviction and `access_recheck` |
| WebSocket (group) | `groups/consumers.py` `GroupConsumer` | Periodic `_refresh_access`, plus `access_recheck` on a group move |
| Group move (re-parent), #3031 | `groups/views.py` `GroupViewSet.move` and PATCH `parent`, through `groups/moves.py` `reparent_group` | Live checks on REST and both consumers |
| Site invite links | `accounts/invite_utils.py` `validate_invite_token`, `site_invite_creator_admits`, `revoke_site_invite_links` | `visiban.authorization.invite_creator_is_valid` at redemption under the row lock |
| Public board share link | `boards/views/share.py` `ShareBoardView.get`; `boards/services/share_links.py` `share_enabler_has_standing`, `revoke_lapsed_share_links` | Enabler standing re-derived on every public read |
| Board invite links | `boards/views/invites.py` `JoinBoardView.get`, `JoinBoardView.post`; `boards/invites.py` `sender_is_board_admin` | `visiban.authorization.invite_creator_is_valid` at preview and at join |
| Group invite links | `groups/invite_registration.py` `_sender_still_admits`; `groups/views.py` `sender_is_group_admin` | `visiban.authorization.invite_creator_is_valid` at preview and redemption |
| JSON, CSV and Trello import | `boards/views/import_export.py` `BoardImportExportMixin` | Runs as an authenticated REST request, so role is read from current state |
| OAuth signup | `accounts/adapter.py` `SocialRegistrationAdapter` | `_handle_email_collision` considers active users only |
| Django admin | `boards/admin.py` `BoardMembershipAdmin` | `_BoardEventAdminMixin` emits the membership board events |
| Admin API | `accounts/admin_views.py` `AdminUserDetailView.patch`, `AdminUserDeactivateView.post` | Deactivation revokes PATs, the DRF auth token and pending invites in the same operation |
| Admin API (last active site admin) | `accounts/admin_views.py` `AdminUserDetailView.patch`, `AdminUserDeactivateView.post`; `lock_admin_accounts`, `site_admin_floor_refusal` | Demotion or deactivation first takes `lock_admin_accounts` |
| Superuser status change (model save) | `accounts/signals.py` `capture_prior_superuser_state`, `ensure_superuser_is_site_admin` | The model-save signals keep the derived flags consistent |
| Django admin (email, login identity and API token models) | `accounts/admin.py` `SuperuserOnlyAdminMixin` | The admins that can change another account's email addresses, social accounts or API tokens are limited to active superusers (#1618) |
| Django admin | `accounts/admin.py` `VisibanUserAdmin.save_model` | Calls `accounts/admin_views.py` `apply_access_loss_revocations`, the helper `AdminUserDetailView.patch` uses, in the same transaction as the save |
| Django admin (user form account guards) | `accounts/admin.py` `VisibanUserChangeForm`, `VisibanUserAdmin.save_model` | Form guards, repeated under one lock in `save_model` |
| Django admin (user delete) | `accounts/admin.py` `VisibanUserAdmin.delete_view`, `delete_model`, `delete_queryset`; `user_deletion_refusals` | Account guards judged again under three locks |
| Django admin (user form fields and visibility) | `accounts/admin.py` `VisibanUserAdmin.get_readonly_fields`, `get_queryset` | Read-only fields and hidden accounts for a non-superuser |
| Django admin (user password form) | `accounts/admin.py` `VisibanUserAdmin.user_change_password` | Refused for a non-superuser on a protected account |
| Writes to the user row from a request-start copy | `accounts/serializers.py` `UserSerializer.update` and the other writers listed below | Narrow `update_fields`, fresh locked reads and `row_version` |
| Django admin change forms for privilege-bearing records | `visiban/admin_row_version.py` `RowVersionFormMixin`, `RowVersionAdminMixin` | Only changed fields are written, checked against `row_version` |
| Outbound webhook subscriptions | `webhooks/dispatch.py` `_deliver`, `configurer_has_standing` | Standing re-derived on every dispatch run |
| REST notification inbox (list, unread count) | `boards/views/notifications.py` `_target_available_q`, `_accessible_unread_notifications`, `NotificationListView.get`, `NotificationUnreadCountView.get` | `board_access_q`, or `can_access_all_content` |

**REST:**

- `user_has_group_access` gates the group endpoints. `group_access_resolver` is its bulk form, used by `GroupSerializer` for the group list and retrieve.
- An ancestor group listed for navigation but not covered by the predicate is serialized navigation-only (`GroupSerializer._NAVIGATION_ONLY_EMPTY`).
- A `GroupSerializer` with no viewer in its context also renders navigation-only, and full-detail callers opt out with `full_group_access`.
- `groups/tests/test_group_serializer_context_guard.py` requires every construction to pass `context`.

**REST board list, detail, star, update/destroy, cross-board card query, Home's My checks and attention counts:**

- The queryset and predicate are used by `boards/views/boards.py` `BoardViewSet.get_queryset` and `BoardViewSet.attention_counts` (#3186, `test_revoked_access_drops_the_board_at_once`) and by `boards/views/card_query.py` `CardQueryViewSet`.
- Home's My checks (#3497, `CardQueryViewSet.dimension_plans_mine`) applies it in `boards/services/owned_dimension_plans.py` `owned_open_checks`, and checks the loaded rows against the same board ids. Removing a member does not clear the checks they own, so ownership alone never lists one (`boards/tests/test_my_checks_3497.py` `test_removed_member_loses_list_and_count`).
- `board_access_q` is applied by `groups/views.py` `GroupViewSet.boards` GET, `descendant_boards` and `descendant_boards_paged`.
- Group-derived board access is read from current `GroupMembership` rows only (the same source as `get_board_role`, with the same depth reach), so removing a membership ends access.

**REST needs-reassignment queue, bulk assign and the in-board cue:**

- The functions are `administered_boards` and `bulk_assign` (#3033), and `BoardNeedsReassignmentView` (#3203, experimental).
- Scope is the boards where `get_board_roles` resolves the caller's current role to admin or site admin, re-read on every request.
- A `board` filter (or the cue's board path) outside access is a 404 and a non-admin board a 403, and neither carries a card id or reason.
- The cue's card ids and reasons reach board admins only (owner ruling 2026-12-16: a per-card flag tells its reader that a teammate lost access or was deactivated).
- So they are served only from `GET /api/v1/boards/<id>/needs-reassignment/` and never from `CardSerializer`, `/full/`, broadcasts, the change feed, MCP `_serialize_card`, export or webhooks.
- Bulk assign re-reads the caller's role and everyone's access once per board, after the board and card locks are held.
- It compares each card's flagged assignee under its lock (`_assign_on_board`).
- Every view that serves a reason passes the caller's role per board (`reader_roles`).
- `AccessSnapshot.reason_for_reader()` gives any reader who is not a board admin or site admin, or whose role is unknown, only the reason the board's member list implies: deactivation and instance-wide access never change it (`boards/tests/test_reassignment_reader_reasons.py`).
- The group move preview count, over-cap count and stored keep-and-flag count follow the same rule (`groups/tests/test_group_move_reader_count_3271.py`). Numbers that report cards actually unassigned or restored are the count of writes.
- The flag itself is derived from current membership (`boards/services/reassignment.py`), never stored, so a removal or demotion is reflected at once (`boards/tests/test_reassignment_3033.py`).

**Personal access tokens and DRF auth token:**

- The DRF auth `Token` is deleted through `accounts/credentials.py` `revoke_auth_token`.
- It is invoked by `AdminUserDeactivateView.post` and by `AdminUserDetailView.patch` when `is_active` becomes false.

**WebSocket (board):**

- Periodic and per-frame re-check: `_refresh_role` calls `load_live_ws_user` (`authorize_account` on a fresh row, live credential) and `_lookup_role` resolves the current role with `get_board_role`.
- A denial closes with 4003. A check that raises drops the frame and closes with 4503 (reconnectable; #2142).
- A group removal also closes the removed user's board sockets at once. `groups/views.py` `_evict_lost_board_access` sends `member.removed`, from a `robust` post-commit callback, to each board in the group's subtree where the re-resolved role is now none.
- The subtree is read before the transaction and again after commit, and at most `BOARD_EVICTION_FANOUT_MAX` (500) boards are sent to. A board past the cap, or a failure in that callback, falls back to this re-check (#2624, `groups/tests/test_member_removed_eviction_2624.py`).
- A write that changes inherited access without removing a membership re-checks the affected sockets at once instead. Each of these calls `boards/broadcast.py` `request_access_recheck` after commit and before the write's own frames on those channels:
    - moving a group under another parent (`groups/moves.py` `reparent_group`, every board in the moved subtree, read under the move's lock and again after commit)
    - deleting a group (`groups/views.py` `GroupViewSet.destroy`, every board in the deleted subtree)
    - moving a board to another group (`boards/views/boards.py` `_schedule_board_access_recheck`, called by `move_group`, PATCH and `BoardAdmin`)
- `BoardConsumer.access_recheck` drops the cached verdict and runs this check after a 0 to `ACCESS_RECHECK_JITTER_SECONDS` wait (later frames on the socket wait behind it), closing with 4003 or 4503.
- Every affected board (one whose access the write can change) that the write records a frame on is asked first and never dropped (`first_board_ids`).
- Channels whose audience the write cannot change, such as the old and new parents' or groups' channels, are not asked.
- The other boards fill what is left of `ACCESS_RECHECK_FANOUT_MAX` (500) per write, past which this periodic re-check applies (#3062, `groups/tests/test_tree_change_access_recheck_3062.py`).

**WebSocket (group):**

- Periodic re-check: `_refresh_access` calls `load_live_ws_user`.
- `_has_access` uses `user_has_group_access`, the predicate REST group endpoints gate through.
- A denial closes with 4003. A check that raises drops the frame and closes with 4503 (reconnectable; #2142).
- Moving a group under another parent re-checks every socket on the moved subtree's group channels at once.
- `groups/moves.py` `reparent_group` calls `boards/broadcast.py` `request_access_recheck` after commit, before the move's `group.updated` frames.
- `GroupConsumer.access_recheck` drops the cached verdict and runs this check, so a subscriber who lost access is closed before that frame arrives (#3062, `groups/tests/test_tree_change_access_recheck_3062.py`).

**Group move (re-parent), #3031:**

- The previews are `move_preview` and `move_preview_people`.
- Access lost through a move is enforced live on REST (`get_accessible_group_ids` / board roles read the new chain).
- It is also enforced live on both consumers, which re-check access before forwarding any frame (`GroupConsumer.group_event`, `BoardConsumer.board_event`) and at the periodic re-check.
- The move's own `group.updated` goes to the moved group's channel.
- A `group.updated` also goes to the old and new parents' channels (#3081), and to the channel of each group strictly below the moved group that has subgroups (#3149).
- The parent frames carry the parent's own data, and each subtree frame carries the receiving group's own payload.
- The `parent_name` and `ancestors` in them are what the REST `GroupSerializer` already exposes unconditionally, and `GroupConsumer`'s access re-check runs before delivery, so it is not a leak.
- Before any of these frames, every socket on the moved subtree's group and board channels re-checks its access past the cache (`boards/broadcast.py` `request_access_recheck`, #3062).
- The channels that get one of the move's frames are asked first and never dropped by the cap, so a socket that lost access through the move is closed before such a frame arrives. Those frames are its `group.updated` frames, `invite_link.revoked`, lapsed share links and the cards "Unassign now" or an undo changes.
- A channel that gets no frame and falls past the `ACCESS_RECHECK_FANOUT_MAX` (500) cap is covered by the periodic re-check.
- The previews authorize exactly like the move (`_require_group_admin`, then `GroupSerializer.validate_parent`) before computing.
- "See who" lists only people on the moved group's roster and the two chains the actor administers.

**Site invite links:**

- The site rule is `site_invite_creator_admits`, which calls `sender_may_admit_accounts`: an active site admin.
- `invite_creator_is_valid` is evaluated at redemption under the row lock, for REST and OAuth signup alike, so a creator deactivated, deleted or demoted by any route stops admitting accounts.
- `revoke_site_invite_links` sets `revoked_at` on the creator's unused links in these cases:
    - on deactivation (`AdminUserDeactivateView.post`, `AdminUserDetailView.patch` with `is_active` false)
    - on user deletion (`accounts/signals.py` `revoke_site_invites_of_deleted_creator`, a `pre_delete` receiver covering every deletion path)
    - on loss of site admin: `AdminUserDetailView.patch` with `is_site_admin` false, `set_site_admin --revoke`, and a superuser-status change that removes the account's site-admin access
- `AdminUserDetailView.patch` and `set_site_admin --revoke` both refuse an account that's still a superuser, since superuser status implies site admin.
- The Django admin user form revokes on deactivation (`accounts/admin.py` `VisibanUserAdmin.save_model` through `accounts/admin_views.py` `apply_access_loss_revocations`).
- Because its superuser change keeps `is_site_admin` and `can_access_all_content` consistent (`accounts/signals.py`), it also revokes on loss of site-admin access.

**Public board share link:**

- The enabler recorded in `Board.share_enabled_by` must still be active and a board `admin` or `site_admin` on the board, re-derived on every public read.
- A link with no recorded enabler fails that check (#1939).
- The link is cleared on deactivation, deletion, demotion or removal of the enabler on the routes listed in Rule 3 (#1865).

**Board invite links:**

- The board rule is `sender_is_board_admin`.
- `_revoke_pending_board_invites` revokes on deactivation, including from the Django admin user form (`VisibanUserAdmin.save_model`).
- `boards/models.py` `revoke_board_invite_links_of_deleted_creator` (a `pre_delete` receiver covering every deletion path) revokes on user delete.

**Group invite links:** the other entry points.

- `groups/views.py` `_revoke_lapsed_admin_invite_links`.
- `groups/views.py` `_revoke_lapsed_subtree_invite_links` (re-parent, called from `groups/moves.py` `reparent_group`).
- `groups/models.py` `revoke_invite_links_of_deleted_creator` (user delete).
- `accounts/admin_views.py` `AdminUserDeactivateView._revoke_group_invite_links`.

**Group invite links:** how the rule is enforced.

- The group rule is `sender_is_group_admin`. At registration, `sender_may_admit_accounts` is also evaluated.
- Links are revoked when the sender is deactivated (including from the Django admin user form, `VisibanUserAdmin.save_model`), deleted, or their admin rights lapse (including by the group being re-parented).
- Links lapsed before #1513 are backfilled by migration `groups/0017`.
- Shareable admin links minted before #1727 are revoked by migration `groups/0023`, and `JoinGroupView` refuses any admin link (#1940, #2006).
- `_revoke_lapsed_admin_invite_links` is revocation housekeeping, not the access decision; see [advisory copies](authorization-entry-points.md#advisory-copies-of-the-creator-rule).

**Django admin (membership):**

- Membership changes made in the admin emit the `EVT_MEMBER_ADDED`, `EVT_MEMBER_UPDATED` and `EVT_MEMBER_REMOVED` board events through `_BoardEventAdminMixin`.
- A save writes only the fields the administrator changed and is refused when the form was rendered against an older state of the membership (see the Django admin change forms row below).

**Admin API (last active site admin):**

- The check applies to `is_site_admin` or `is_active` false.
- `lock_admin_accounts` locks the target, the actor and every active site-admin and superuser row, in one pk-ordered `FOR NO KEY UPDATE`.
- That is the lock set `VisibanUserAdmin.save_model` takes, so the API routes and the Django admin user form queue in one order.
- Under it the actor's standing is read again (still active and a site admin, else `403` with the permission check's `detail`).
- The target is refused when it is the last active site admin (`400`, the same `detail` the unlocked check returns).
- Changes are applied one at a time, each judged against the state the previous one committed (`accounts/tests/test_admin_site_admin_floor_1956.py`, whose interleaving cases run on PostgreSQL).
- A change that can't lower the count (granting, `must_change_password`) keeps the single-row `lock_user_row`.
- `set_site_admin --revoke` is the break-glass route and isn't guarded.

**Superuser status change (model save):**

- Superuser status, `is_site_admin` and `can_access_all_content` stay consistent.
- A stored `is_superuser` true to false change clears the other two and calls `apply_access_loss_revocations`.
- A save of a superuser that leaves either derived flag false sets both again (#1614).
- `AdminPatchUserSerializer` refuses clearing either flag on a superuser, rechecked on the locked row in `AdminUserDetailView.patch` (#1597, #1614).
- The Django admin user form is covered by the model-save signal, so a form save can't leave `can_access_all_content` cleared on a superuser (#1614).
- `VisibanUserAdmin.get_readonly_fields` makes `is_superuser` read-only for non-superusers (#1579).

**Django admin (user form account guards):**

- For every actor, superusers included, the form refuses deactivating the actor's own account or a board owner (`accounts/admin_views.py` `deactivation_refusal`, the helper `AdminUserDetailView.patch` also uses; #1577) and removing the actor's own superuser status (`demotion_refusal`).
- The last-active-site-admin refusal on deactivation, and the last-active-superuser and last-active-site-admin refusals on removing superuser status, are specific to the form.
- The API path doesn't use those branches: the API judges its own last-active-site-admin floor under the same lock set (see the "Admin API (last active site admin)" row).
- The guards run on an active-to-inactive or superuser-to-non-superuser transition only, so saving an already-inactive account isn't refused (an intentional difference from the API, which evaluates every `is_active=false` request).
- `save_model` repeats the checks under one pk-ordered lock on the target and the active site-admin and superuser rows.
- The shell and management commands are the only unguarded routes.
- In the admin API, a superuser account's `is_active`, `can_access_all_content` and `must_change_password` are changed by superusers only. The refusal is a `400` with a `detail`, re-checked on the locked row.
- That API guard is `accounts/admin_views.py` `superuser_target_refusal`, used by `AdminUserDetailView.patch`, `AdminUserDeactivateView.post` and `AdminUserClearLockoutView.post`, which clears the sign-in lockout.

**Django admin (user delete):** what is refused.

- The other functions are `guarded_delete_selected` (the `delete_selected` action), `_lock_and_check_admins` and `_lock_cards_then_targets`.
- A delete applies the account guards to every actor, superusers included: not the actor's own account, not a board owner, and not the last active site admin or last active superuser.
- The board-owner refusal exists because `Board.owner` is CASCADE, so the boards and their cards would go too. It shows a count, not board names (`accounts/admin_views.py` `deactivation_refusal`, #1616).
- The delete view and the bulk action refuse with an error message and delete nothing.
- A bulk delete is judged as a set, is all-or-nothing, and also refuses a selection that would remove every active site admin or superuser.
- The bulk action runs in one transaction so a refusal leaves no deletion log entries.
- A user who owns groups (`Group.owner` is CASCADE, so their groups, subgroups and memberships would go too) is refused until ownership is transferred, in the page check and again at step (3) below (the refusal shows a count).
- A non-superuser actor may delete only accounts that aren't another staff, superuser, site-admin or all-content account (`_is_protected_other_account`), judged on the locked rows at step (1) as well.
- The shell and management commands are the only unguarded routes.

**Django admin (user delete):** locking. `delete_model` and `delete_queryset` judge the rules again under three locks, in this order:

1. The targets, the actor and the active site-admin and superuser rows, one pk-ordered `FOR NO KEY UPDATE`. The flag-based rules and the actor's standing, including a target promoted or an actor demoted since the request started, are judged on these locked rows. `FOR NO KEY UPDATE` doesn't block the `FOR KEY SHARE` a card write or board insert takes on a user row.
2. Every card the delete will write (the owned boards' cards and the cards carrying a reference to a target), one pk-ordered `FOR UPDATE`.
3. The target rows, one pk-ordered `FOR UPDATE`, after which the refusals are judged again, so the owned-boards rule is checked against boards committed up to that point.

- The guard decisions are judged on locked rows and a board is never silently deleted by a delete that didn't check it.
- A board insert that has reached COMMIT before step (3) is seen by the re-check and the delete is refused.
- An insert still in flight takes its foreign-key lock on the owner only at COMMIT (the key is deferred), so it waits for the delete and then fails its foreign key.
- Cards are locked before the target rows, the order a card writer uses, for the cards snapshotted at step (2).
- The limit: a card that gains a reference to a target between steps (2) and (3) isn't locked, and the cascade's update of it can deadlock with a writer holding that card. PostgreSQL aborts one side, which can be the delete, and nothing is lost.
- Tables not scoped to a card (invite links, export log, group rows) aren't locked.

**Django admin (user form fields and visibility):** these limits apply to non-superuser staff only.

- `is_staff`, `is_superuser`, `groups` and `user_permissions` are read-only.
- `email`, `username`, `first_name`, `last_name` and `is_active` of a staff, superuser, site-admin or all-content account other than the actor's own are read-only.
- Superuser accounts aren't listed or editable.
- `get_fieldsets` (which adds the hidden `row_version`), `row_version` and `save_related` don't alter these field and visibility limits: read-only fields stay out of the form and of `row_version`, and `save_related` writes only many-to-many fields the form carries (#1622).

**Django admin (user password form):**

- The per-user password form is refused for a non-superuser when the target is a staff, superuser, site-admin or all-content account other than the actor's own.
- These limits apply to non-superuser staff only; superusers edit these fields and set these passwords.

**Writes to the user row from a request-start copy:** the writers.

- `accounts/serializers.py` `UserSerializer.update` (`/auth/me/`, `/auth/user/`).
- `accounts/views.py` `ChangePasswordView`, `TokenRevokingPasswordChangeView`.
- `VisibanPasswordResetConfirmSerializer.save`.
- `accounts/adapter.py` `RegistrationAdapter.set_password`, `SocialRegistrationAdapter.pre_social_login` (social-account connect).
- `accounts/admin.py` `VisibanUserAdmin.save_model`, `VisibanUserAdmin.save_related`, `VisibanUserChangeForm.clean`.

**Writes to the user row from a request-start copy:** account state isn't overwritten from a request-start copy.

- Profile updates save only the validated fields (`update_fields`).
- The two REST password-change routes re-read the row under `accounts/credentials.py` `lock_user_row` and save only `password`.
- Reset-confirm and allauth's password hook save only `password`.
- A social-account connect judges account state on a separate fresh read and hands allauth a fresh row with only `last_login` loaded (`_connect_target`), so allauth's save writes only that column (#1624).
- The Django admin change form takes the concrete fields that are unchanged at submit time from the row read under the lock.
- `VisibanUserAdmin.save_related` writes only the many-to-many fields (`groups`, `user_permissions`) the administrator changed.
- The form renders a hidden `row_version` (a keyed digest of the stored values of the fields it writes, groups and permissions included), and a submission made against an older state of the account is refused:
    - `VisibanUserChangeForm.clean` compares it with the row read when the submission arrives (form error).
    - `save_model` compares it again with the row and its groups and permissions read under the lock.
    - `save_related` re-reads the groups and permissions before writing them.
- A refusal at either of the last two steps rolls the save back and redirects to the change page with an error message.
- A submission without `row_version` skips the comparisons and still keeps the stored value of every field left alone (#1619, #1622, `accounts/tests/test_stale_user_row_writes.py`, `accounts/tests/test_admin_user_form_concurrent_edits.py`).

**Django admin change forms for privilege-bearing records:** the admins.

- `accounts/admin.py` `SuperuserOnlyGroupAdmin` (`GroupAdminForm`), `SiteSettingAdmin` (`SiteSettingAdminForm`), `VisibanUserAdmin`.
- `accounts/admin.py` `LockedRowVersionAdminMixin`: the admins for email addresses, social accounts, social apps, social tokens, API tokens and sites, whose digest is computed from stored values because those models carry no version column.
- `boards/admin.py` `BoardAdmin` (`BoardAdminForm`), `BoardMembershipAdmin` (`BoardMembershipAdminForm`).

**Django admin change forms for privilege-bearing records:** how saves work.

- A save writes only the fields the administrator changed (a record deleted after the form rendered is refused, not re-created).
- Every other concrete field is taken from the row read under the row lock (`keep_unchanged_fields`), and `save_related` writes only the many-to-many fields that changed (a group's `permissions`).
- Each change form renders a hidden `row_version`, a keyed digest of the stored values of the fields it writes (many-to-many included), and a submission made against an older state is refused:
    - The form's `clean` compares it with the row read when the submission arrives (form error).
    - `save_model` compares it again with the row read under the lock (`check_row_version`).
    - `save_related` re-reads the many-to-many values before writing them.
- A refusal under the lock rolls the save back, together with any board event and `transaction.on_commit` broadcast it queued, and redirects to the change page with an error message.
- `SiteSettingAdmin` takes the merged values and the audit snapshot from the same locked row, so the audit diff and the save describe the same transition.
- A submission without `row_version` skips the comparisons and still keeps the stored value of every field left alone.
- Extension point: a subclass that writes further fields extends the form's `row_version_fields`.
- Tests: #1622, #1642, `accounts/tests/test_admin_group_sitesetting_concurrent_edits.py`, `accounts/tests/test_admin_third_party_concurrent_edits.py`, `boards/tests/test_admin_board_concurrent_edits.py` (whose interleaving cases run on PostgreSQL).

**Outbound webhook subscriptions:**

- Standing is re-derived from current state on every dispatch run, never cached: `configured_by` must be active and `get_board_role` must be `admin` or `site_admin`.
- Demotion, removal (explicit or group-inherited), deactivation and account deletion (`SET_NULL`, which fails closed) each disable the subscription with `creator_lost_access` at its next run, and the board's admins are notified.
- The API is board-admin only on every action (`WebhookSubscriptionViewSet._board`) (#863).

**REST notification inbox (list, unread count):**

- A row on a board the recipient can no longer open (`board_access_q`, or `can_access_all_content`) is left out of both the list and the count, so its `board_name` and `card_title` stop being served when access ends (#987, #1959).
- The list also marks such rows read for a credential with write authority (#2081).
- Tests: `boards/tests/test_notifications.py`, `boards/tests/test_notification_target_available_2081.py`.

## Rule 3: Anything that grants access declares what revokes it

**Rule.** Every mechanism that grants access (socket, invite link, token,
session) has a stated revocation path covering the relevant events:
deactivation, role removal, password change, logout and creator removal. A new
grant mechanism lists those events in its docstring and in the table below
before it merges.

**Why.** A grant with no declared revocation is the source of the standing
access described in Rule 2.

| Grant | Entry point | Revoked by |
|---|---|---|
| Session | Django session (`SessionAuthentication`) | Logout, a password change (the session auth hash is an HMAC of the password hash), deactivation (`ModelBackend` refuses inactive users) |
| DRF auth `Token` | dj-rest-auth login via `accounts/views.py` `ThrottledLoginView`; `TokenAuthentication` | Logout, deactivation and every password change, reset or admin-set password |
| Personal access token | `accounts/models.py` `PersonalAccessToken`; `accounts/authentication.py` `resolve_personal_access_token` | Explicit delete, expiry, deactivation, and a password change or reset |
| Password change sources | `accounts/credentials.py` `finalize_password_change` | Clears `must_change_password` and deletes the user's PATs and DRF `Token` |
| Password reset | `accounts/views.py` `ThrottledPasswordResetConfirmView`; `accounts/serializers.py` `VisibanPasswordResetConfirmSerializer` | `accounts/credentials.py` `finalize_password_reset`, in the password save's transaction |
| Django admin password | `accounts/admin.py` `VisibanUserAdmin.user_change_password` (`/admin/accounts/user/<id>/password/`) | `require_password_change_after_admin_set`, or `finalize_password_change` for the actor's own account |
| Password and profile writes against a concurrent credential change | `accounts/views.py` `ChangePasswordView`, `TokenRevokingPasswordChangeView` and the other writers listed below | Writes use the stored record, read under a lock |
| Account email change | `accounts/serializers.py` `UserSerializer.validate_email` | Interactive session, `current_password` or a recent provider sign-in |
| Account address (allauth `EmailAddress` row) | Signup and social signup; allauth's `/accounts/email/` page; `accounts/email_change.py` `request_email_change` | `reconcile_addresses_after_email_write` and `withdraw_unconfirmed_addresses` |
| Sign-in provider connect | allauth's connect round trip, decided in `accounts/adapter.py` `SocialRegistrationAdapter.pre_social_login` | Disconnecting the provider (interactive session only) |
| Provider re-authentication | `accounts/views.py` `ProviderReauthStartView` | Only adds a `socialaccount` authentication record to the session |
| Account username change | `accounts/serializers.py` `UserSerializer.to_internal_value` (`_check_username_change_needs_session`) | `accounts/credentials.py` `username_change_requires_session` |
| Operator password reset | `operator_commands/management/commands/changepassword.py` | `accounts/credentials.py` `revoke_credentials_after_operator_reset` |
| Demo-site seed password | `boards/management/commands/seed_demo_data.py` `_ensure_demo_site_users` (`--demo-site`) | `revoke_auth_token` and PAT deletion with the password save |
| Command-line password set (action log) | `ensure_site_admin`, `provision_fuzz_token`, `changepassword` and `createsuperuser` commands (files below) | `AdminActionLog` entry in the password save's transaction |
| Admin API account creation (action log) | `accounts/admin_views.py` `AdminUsersView.post` (`POST /api/v1/admin/users/`) | `AdminActionLog` entry inside the view's transaction |
| Benchmark user password (action log exception) | `boards/management/commands/benchmark.py` (`bench_user`) | Explicit exception: no action log entry |
| Demo-site seed password (action log exception) | `boards/management/commands/seed_demo_data.py` `_ensure_demo_site_users` (`--demo-site`) | Explicit exception: no action log entry |
| WebSocket ticket | `accounts/ws_auth.py` `issue_ws_ticket`, `consume_ws_ticket`, `_resolve_ticket_user` | Single use and `WS_TICKET_TTL` expiry |
| Open WebSocket | `accounts/ws_auth.py` `ws_credential_is_live`, `load_live_ws_user` | Recorded credential no longer live, password changed since handshake (`auth_hash`), account inactive (4003 at the next re-check) |
| Public board share link | `boards/views/share.py` `ShareBoardView`; `boards/models.py` `Board.share_token_hash` | Clearing the link, its expiry, or loss of the enabler's standing |
| Site invite link | `accounts/invite_utils.py` `validate_invite_token`, `consume_invite_token` | `revoked_at`, `expires_at`, `used_at`; `site_invite_creator_admits` re-evaluated at redemption; `revoke_site_invite_links` for links a deactivated or demoted creator made |
| Board invite link | `boards/views/invites.py` `JoinBoardView`; `boards/invites.py` `redeem_reserved_board_invites` (grant at email confirmation, #1704); `boards/models.py` `BoardInviteLink` | `revoked_at`, `expires_at`, `used_at`; `sender_is_board_admin` re-evaluated at preview and join; at confirmation `board_link_registration_refusal` re-checks revocation, expiry, use, role and sender standing on the locked row and releases the reservation on a refusal |
| Group invite link | `groups/views.py` `JoinGroupView`; `groups/invite_registration.py` `redeem_reserved_group_invites` (grant at email confirmation, #1704); `groups/models.py` `GroupInviteLink` | `is_active`, `expires_at`, `used_at`; sender standing re-evaluated by `_sender_still_admits` and `sender_is_group_admin`; at confirmation `group_link_registration_refusal` re-checks revocation, expiry, use, role and sender standing on the locked row and releases the reservation on a refusal |
| OAuth pending invite | `accounts/adapter.py` `SocialRegistrationAdapter.is_open_for_signup` | Invalid or expired token clears `PENDING_INVITE_SESSION_KEY` |
| Grants edited in the Django admin (group permissions, board membership `role` and `is_moderator`, board `owner` and `group`, workspace group `owner`, site settings) | `accounts/admin.py` `SuperuserOnlyGroupAdmin`, `SiteSettingAdmin`; `boards/admin.py` `BoardMembershipAdmin`, `BoardAdmin`; `groups/admin.py` `GroupAdmin` | Changed-field-only saves and `row_version` (`visiban/admin_row_version.py`) |
| Outbound webhook subscription (board events delivered to a URL its owner chose) | `webhooks/views.py` `WebhookSubscriptionViewSet.create`, `partial_update` (`url`), `reenable`, `rotate` | Owner losing board-admin standing, disable, destroy, auto-disable or board deletion |

**DRF auth `Token`:**

- Logout: dj-rest-auth `LogoutView` deletes `request.user.auth_token`.
- Account deactivation: `AdminUserDeactivateView._revoke_invite_links`, also from `VisibanUserAdmin.save_model` through `apply_access_loss_revocations`.
- Every password change, reset and admin-set password: `accounts/credentials.py` `revoke_auth_token`, called from `finalize_password_change`, `require_password_change_after_admin_set` and `revoke_credentials_after_operator_reset`, so every caller in the next rows revokes it.
- On the REST change routes (`ChangePasswordView`, `TokenRevokingPasswordChangeView`) a request authenticated with the `Token` gets a replacement in the response's optional `key` field (`reissue_auth_token`, same transaction and user-row lock). A session caller stays signed in through `update_session_auth_hash`.
- `TokenAuthentication` checks `user.is_active` on each request.
- An open socket minted from it re-checks the key digest in `accounts/ws_auth.py` `_credential_ref_is_live`.
- Issuance at login (`ThrottledLoginView.login`) and those helpers are serialized on the user row (`accounts/credentials.py` `lock_user_row`).
- Login re-reads the row under the lock and issues the `Token` only while the stored password hash is the one the credentials were verified against and the account is active (`accounts/tests/test_credential_row_lock.py`).

**Personal access token:**

- Explicit delete: `PersonalAccessTokenDeleteView`, or a site admin deleting another user's legacy token through `AdminLegacyTokenRevokeView` (`DELETE /api/v1/admin/legacy-tokens/{id}/`, #3045).
- Expiry: `pat_is_expired`.
- Deactivation: `_revoke_invite_links`, also from `VisibanUserAdmin.save_model` through `apply_access_loss_revocations`.
- A password change or reset through the web interface, the API, the Django admin or the operator command line goes through the helpers in `accounts/credentials.py` (see the next rows), which delete all of the user's PATs.
- Token creation (`PersonalAccessTokenListCreateView.post`) and those helpers are serialized on the user row (`accounts/credentials.py` `lock_user_row`). Creation re-reads its credential under the lock (`accounts/tests/test_credential_row_lock.py`).
- Creation grants an `mcp:*` scope to an interactive session only (`accounts/credentials.py` `mcp_scopes_require_session`, #3349, `accounts/tests/test_pat_scopes.py` `McpScopeNeedsSessionTests`). A legacy token or the DRF `Token` can still create tokens with the other scopes, and a scoped token can create none (`PATAuthentication`).
- `PersonalAccessTokenListCreateView.post` is the only route that creates a token for a user. No route changes the scopes of an existing one, and `provision_fuzz_token` is an operator command.
- Creation also enforces the site token lifetime policy (`SiteSetting.pat_max_lifetime_days`, `accounts/serializers.py` `pat_expiry_policy_error`, #1572). The `provision_fuzz_token` command is exempt.

**Password change sources:** who calls `finalize_password_change`.

- `accounts/views.py` `ChangePasswordView` and `TokenRevokingPasswordChangeView`.
- `accounts/forms.py` `VisibanChangePasswordForm` and `VisibanSetPasswordForm`, which stay configured as allauth's change and set forms and finalize in the same transaction as the save wherever allauth's own views are mounted (an extension or test URLconf).
- `accounts/password_signals.py` receivers for allauth's `password_changed` and `password_set` signals, as an idempotent backstop.
- `accounts/adapter.py` `RegistrationAdapter.set_password` (the hook allauth's change, set and reset-from-key flows store the password through). The save and the finalize step share one transaction, so a failed finalize rolls the password back.
- `accounts/admin.py` `VisibanUserAdmin.user_change_password`, when staff set their own password.

**Password change sources:** what gets revoked, and the notice.

- When the account had no usable password before the write, `finalize_password_change(first_password=True)` sends the same after-commit notice to the account email and every verified address as the reset row below.
- That "before the write" state is read from the locked row before the save in `ChangePasswordView`, `TokenRevokingPasswordChangeView`, `VisibanSetPasswordForm` and `RegistrationAdapter.set_password`. The `password_set` signal means a first password by definition.
- `accounts/admin.py` `VisibanUserAdmin.user_change_password` passes it for the actor's own account, from the hash read under the lock before the form runs.
- The notice is sent once per user object, so a route that finalizes twice sends one (`accounts/tests/test_no_password_account_notices.py`).
- The operator command line is a separate row below.
- The two REST views reissue the `Token` to a caller that authenticated with it.
- The project routes `/accounts/password/change/`, `/accounts/password/set/` and the admin's own `/admin/password_change/` redirect to the SPA's Settings page (`AdminPasswordChangeRedirectView`).

**Password change sources:** first password needs an interactive session.

- On the two REST change routes, setting a first password on an account with no usable password requires an interactive session.
- `accounts/credentials.py` `first_password_requires_session` refuses any request that wasn't authenticated by a `SessionAuthentication` (see the shared session check below) with 403 before any write (#1609, #1839; `accounts/tests/test_password_change_auth_token.py`).

**Password change sources:** first password also needs a recent provider sign-in (#1260).

- On those same two routes, and only after that session check passes, the session must hold a recent provider sign-in to the account.
- `accounts/credentials.py` `first_password_requires_recent_login` (via `session_recently_signed_in_by_provider`) reads allauth's per-session authentication records, written into the session by allauth's social-login and social-signup flows at sign-in time.
- It does not read `User.last_login`, which is per user, so a fresh sign-in on another device would make an old copied cookie look recent.
- It passes only a `socialaccount` record within `ACCOUNT_REAUTHENTICATION_TIMEOUT` (allauth's default, 300 seconds) whose provider and uid are an identity linked to this account.
- That is the same window as the email-change and provider-connect rules, and the same check an email change on an account with no usable password uses (see the Account email change row, #1932).
- So a record written while the session was anonymous (for example by a provider sign-in that stopped part way) and kept when the session then signed in by another route, such as the REST login (Django keeps session data across a login), doesn't count for a different account.
- allauth's provider flow itself signs a signed-in user out before it writes a record, except on the re-authentication round trip (`ProviderReauthStartView`, #2065), which writes one and leaves the user signed in.
- allauth's `did_recently_authenticate` isn't used because it treats an account with no password or MFA as always recent.
- It fails closed: a session with no `socialaccount` record within the window is refused, including one signed in by a REST login, a password login or `force_login`, none of which writes one.
- allauth has always written the record on a provider sign-in, so a session that signed in through a provider shortly before #1260 shipped still passes inside the window.
- The rule raises the bar for a copied session cookie. It isn't a bound on a session holder who first connects a provider identity of their own, since that identity is already a lasting way in (connecting to an account with no usable password isn't recent-auth gated, see the provider-connect rule, and sends the owner a notice).
- An account with no usable password and no linked identity can never pass, and is pointed to password reset by the refusal message.
- The refusal is 403 `{"detail": ..., "code": "recent_login_required"}` before any write.
- It comes from `ChangePasswordView` (after the new-password strength check, under the row lock) and from `VisibanPasswordChangeSerializer.validate` (ahead of the set-password form's strength check), the same per-route ordering as the session check.
- The SPA's Settings page turns the code into a "sign in again" message (`accounts/tests/test_password_change_auth_token.py` `_FirstPasswordSessionOnlyCases`, `accounts/tests/test_first_password_recent_login.py`).

**Password change sources:** routes deliberately outside the first-password rule.

- Password reset (REST reset-confirm and allauth's reset-from-key, which the project routes redirect to the SPA) proves control of a verified mailbox instead. On an account with no usable password an address can only be added or changed with the same recent provider sign-in this rule requires (Account email change row, #1932).
- allauth's set page (`/accounts/password/set/`, with `VisibanSetPasswordForm` and `RegistrationAdapter.set_password` behind it) is redirected to the SPA by the project URLconf.
- The Django admin's password form (`VisibanUserAdmin.user_change_password`) is a staff surface that already sets other accounts' passwords with the `change_user` permission, so a stolen staff session is a broader problem than this rule addresses.
- The `changepassword` and `ensure_site_admin` operator commands need shell access.

**Password change sources:** the shared session check.

- `accounts/credentials.py` `request_is_interactive_session` is positive and is the one definition used by the first-password, email-change, username-change, provider-disconnect, provider-connect-start and provider-re-authentication-start rules.
- On a DRF request the authenticator that accepted it (`request.successful_authenticator`) must be a `SessionAuthentication` (or a subclass) and `request.auth` must be `None`.
- So an authenticator that returns `(user, None)`, a `force_authenticate`d request, and any token authenticator an extension adds are all refused without being listed.
- A request that isn't a DRF `Request` (including a DRF request's underlying `request._request`, onto which DRF copies `auth`) has no authenticator to inspect and is refused.
- The WebSocket ticket route uses the same predicate to decide whether a ticket is bound to the login session (`accounts/ws_auth.py` `credential_for_request`).
- An extension authenticator that returns `(user, None)` is therefore refused by these rules, and must not subclass `SessionAuthentication` unless it authenticates from the cookie session (`accounts/tests/test_interactive_session_check.py`).

**Password change sources:** limits and hash upgrades.

- allauth's change and set views are session-only and redirect to the SPA.
- Both REST change views are limited per user by the `password_change` throttle scope.
- A wrong current password consumes the account's allauth `login_failed` per-account bucket through `accounts/password_attempts.py` (`begin_current_password_check` / `current_password_accepted`, called from `ChangePasswordView` and `VisibanPasswordChangeSerializer`), so a locked-out account is refused here too.
- The shared demo account is exempt, as at login (`accounts/tests/test_password_change_attempt_limits.py`).
- Django's `check_password` hasher upgrade doesn't call any of these.
- `accounts/models.py` `User.check_password` and `acheck_password` write the upgraded hash only while the row still holds the hash it was derived from (a conditional `UPDATE` checked by row count).
- So every caller (`ModelBackend`, `EmailBackend`, the change-password and allauth flows) leaves a password set by another transaction in place, and the REST login re-check under `lock_user_row` then refuses the login (`accounts/tests/test_credential_row_lock.py`, #1601).

**Password reset:**

- allauth's `/accounts/password/reset/key/` page is redirected to the SPA by the project routes (#1554).
- `accounts/forms.py` `VisibanResetPasswordKeyForm` and the `password_reset` signal receiver stay as defense in depth for a URLconf that mounts allauth's view (`accounts/tests/allauth_reset_urls.py`).
- `validate` refuses a link when the account no longer has a verified address (`password_reset_still_allowed`).
- Both routes call `finalize_password_reset` in the same transaction as the password save, which clears `must_change_password` and deletes the user's PATs and DRF `Token`.
- When the account had no usable password before the reset (read from the locked row before the save), the account email and every verified address on the account (oldest first, at most ten) are sent a notice after commit, one message per address (`accounts/no_password_notices.py` `notify_verified_addresses_of_first_password`).
- `finalize_password_reset` passes the flag to `finalize_password_change`, which sends it once, and the `password_reset` signal backstop doesn't repeat it. A first password set by the signed-in user is covered by the Password change sources row.
- The REST `save` also clears the login lockout.
- The new password hash changes the session auth hash that sessions and open sockets compare.

**Django admin password:**

- When the stored hash changes on another user's account, `require_password_change_after_admin_set` sets `must_change_password` (when a usable password was set, not when password sign-in was disabled) and deletes the user's PATs and DRF `Token`.
- Their sessions end because the session auth hash changes.
- On the actor's own account: `finalize_password_change`.
- A user created through the admin with a usable password is created with `must_change_password` set (`VisibanUserAdmin.save_model`).
- The `ensure_site_admin` management command, when it sets a password on an existing account, uses the same helper under the user-row lock.

**Password and profile writes against a concurrent credential change:** the writers.

- `accounts/serializers.py` `VisibanPasswordChangeSerializer` (with the two change views).
- `UserSerializer.update` and `VisibanPasswordResetConfirmSerializer.save`.
- `accounts/adapter.py` `RegistrationAdapter.set_password`, `SocialRegistrationAdapter.pre_social_login` (social-account connect).
- `accounts/admin.py` `VisibanUserAdmin.save_model`, `VisibanUserAdmin.save_related`, `VisibanUserChangeForm.clean`.

**Password and profile writes against a concurrent credential change:** how each writes.

- The two REST change routes verify the current password against, and write the new hash to, the row read under `lock_user_row`. The first-password session requirement is evaluated against that same row.
- Profile updates, reset-confirm and allauth's password hook write only the columns they change.
- A social-account connect writes only `last_login`, from a fresh read.
- The Django admin change form takes the concrete fields that are unchanged at submit time from the row read under the lock, and writes only the many-to-many fields the administrator changed (`VisibanUserAdmin.save_related`).
- It refuses a submission made against an older state of the account, comparing the rendered `row_version` in `VisibanUserChangeForm.clean` and again under the row lock in `save_model` and `save_related` (#1619, #1622, `accounts/tests/test_stale_user_row_writes.py` and `accounts/tests/test_admin_user_form_concurrent_edits.py`, whose interleaving cases run on PostgreSQL).

**Account email change:** entry points.

- `UserSerializer.validate_email` is shared by `PATCH`/`PUT /api/v1/auth/user/` (dj-rest-auth `UserDetailsView` with `CurrentUserSerializer`) and `PATCH /api/v1/auth/me/` (`accounts/views.py` `CurrentUserView`).
- The pending-change request in `accounts/email_change.py` `request_email_change` is reached only from that serializer.

**Account email change:** interactive session.

- Changing the stored address, or requesting a change confirmed from the new mailbox under `EMAIL_VERIFICATION=mandatory`, requires an interactive session.
- `accounts/credentials.py` `email_change_requires_session` refuses any request that wasn't authenticated by a session (`request_is_interactive_session`, the same positive check as the first-password rule above) with 403 before anything is written, in every `EMAIL_VERIFICATION` mode.
- Omitting `email` or sending the stored value unchanged isn't a change, so token profile edits of other fields still apply (`accounts/tests/test_email_change_session_required.py`).

**Account email change:** account with a usable password.

- On a session, a change also needs the correct `current_password` in the same request (`accounts/credentials.py` `email_change_requires_current_password`).
- It is checked in `UserSerializer.to_internal_value` before any other email validation, so no "address taken" answer reaches a caller who hasn't given it.
- A missing or wrong value is a 400 `current_password` error with nothing written, in every `EMAIL_VERIFICATION` mode.
- A wrong value draws on the account's allauth `login_failed` budget through `accounts/password_attempts.py`, as at the password-change routes.
- The accepted password is verified against the stored account: `UserSerializer.update` re-reads the row under `accounts/credentials.py` `lock_user_row`, in the transaction that writes the change.
- It refuses with the same 400 `current_password` error when the stored password hash is no longer the one that was checked, as Personal Access Token creation does (`accounts/tests/test_email_change_locked_password.py`).

**Account email change:** account without a usable password.

- These accounts aren't asked for one, since they have no password to confirm and an owner who has lost the primary mailbox must still be able to recover the account.
- Instead, on a session, a change needs a recent provider sign-in to the account recorded in that session (`accounts/credentials.py` `email_change_requires_recent_login`, via `session_recently_signed_in_by_provider`).
- That is the check the first-password rule in the Password change sources row uses, with the same window and the same fail-closed reading (#1932).
- Without one the change is refused with 403 `{"detail": ..., "code": "recent_login_required"}` (the first-password rule's `code`, which the SPA's Settings page turns into a "sign in again" message).
- The refusal is in `UserSerializer.to_internal_value`, before any other email validation and with nothing written, in every `EMAIL_VERIFICATION` mode, including the pending-change request under `mandatory`.
- The stored value sent back unchanged isn't a change (`accounts/tests/test_email_change_recent_login.py`).
- Like the first-password rule it raises the bar for a copied session cookie and isn't a bound on a session holder who first connects a provider identity of their own (see the provider-connect row).

**Account email change:** notices to accounts without a usable password.

- An address added to or confirmed on the account is reported to the account's current email (never to the added address).
- That covers allauth's "Add" action (`email_added`), every route that confirms an address (`email_confirmed`: the REST verify-email endpoint, allauth's confirmation page, the `EmailAddress` admin's verify action) and the pending-change request under `mandatory`.
- The superuser-only `EmailAddress` admin add and change forms can save an address as verified without `email_confirmed`, so they send no notice. That's a deliberate exception for a trusted operator surface, and only the verify action notifies.
- The notice is `accounts/no_password_notices.py` `notify_primary_of_address_change`, deferred with `on_commit`. It is skipped when the confirmation moved `User.email`, since the previous-address notice below reaches that mailbox.
- It applies in every `EMAIL_VERIFICATION` mode (`accounts/tests/test_no_password_account_notices.py`).
- The reset gate (`accounts/forms.py` `_ResetLinkGateMixin`) is deliberately unchanged so `EMAIL_VERIFICATION=none` installs keep password reset (`accounts/tests/test_email_change_reauth.py`).

**Account email change:** the `/accounts/email/` page.

- `/accounts/email/` (`accounts/views.py` `VisibanEmailView`) is a Django view behind allauth's `login_required` and accepts sessions only.
- For an account with a usable password, its "Add" and "Make Primary" actions require a recent reauthentication, since an added address is one password reset looks accounts up by.
- `VisibanEmailView.post` raises allauth's `ReauthenticationRequired`, which `AccountMiddleware` turns into a redirect to `/accounts/reauthenticate/`.
- For an account with no usable password, which allauth would treat as always recently authenticated, the same two actions need the recent provider sign-in above (`session_recently_signed_in_by_provider`).
- Without one `VisibanEmailView.post` adds an error message and redirects back to the page with nothing added or changed (#1932, `accounts/tests/test_email_change_recent_login.py` `ManageEmailPageRecentLoginTests`).
- Its other actions (re-send verification, remove) add no address and aren't gated.
- "Recent" is allauth's own window, `ACCOUNT_REAUTHENTICATION_TIMEOUT` (left at its default, 300 seconds): a sign-in recorded by allauth's flows within that window counts. Those flows are its HTML password login, a social-provider login, a reset from key, or the reauthenticate page.
- A REST API login (`ThrottledLoginView`, how the SPA signs in) records none, so an SPA session is always asked.

**Account email change:** previous-address notice and other surfaces.

- Every committed change of `User.email` to a different address, whichever route made it, sends a notice to the previous address.
- That is `accounts/signals.py` `capture_prior_email` and `notify_previous_email`, deferred with `on_commit`; `accounts/email_change.py` `send_previous_address_notice`, which doesn't include the new address and never logs either.
- Editing an email in the Django admin (the staff-only, loopback-by-default surface, including the superuser-only `EmailAddress` admin) isn't gated by the current-password rule. It sends the previous-address notice only.
- Editing another account's email through the admin API is tracked in #215.
- Connecting a sign-in provider has its own row below.
- A site admin's edits to another account's email go through the Django admin only (`SuperuserOnlyAdminMixin`, Rule 2). The admin API PATCH serializer (`accounts/admin_views.py` `AdminPatchUserSerializer`) has no email field; the admin output serializer and the account-create serializer do carry it.

**Account email change:** the pending change.

- The pending-change request, withdrawal and resend (`accounts/email_change.py` `request_email_change`, `cancel_email_change`, `resend_email_change`) each re-read `pending_email_address` under `credentials.lock_user_row`.
- So concurrent requests for one account are serialized and can't leave an untracked unverified row behind (#1303, `accounts/tests/test_email_change_concurrent.py`, PostgreSQL only).
- Cancel is reached from `PendingEmailView.delete` and resend from `PendingEmailResendView.post` as well as from the serializer.
- Every writer of the change request takes the user row lock first and the `EmailAddress` rows second, including the confirm receiver (`apply_confirmed_email_change`, which takes its own `select_for_update` on the same user row), so the lock order has no cycle.
- `DELETE /api/v1/auth/me/pending-email/` (`PendingEmailView.delete`) and `POST /api/v1/auth/me/pending-email/resend/` (`PendingEmailResendView.post`) take no address and are interactive-session only too.
- Each refuses a non-session request (`request_is_interactive_session`) with the same 403 before looking up the pending change, so the answer doesn't reveal whether one exists (`accounts/tests/test_pending_email_actions.py` `PendingEmailSessionOnlyTests`).
- One deliberate exemption: a token `PATCH` that sends `email` equal to the stored address while a change is pending still withdraws it (`UserSerializer.update`). An unchanged email isn't a change under `email_change_requires_session`; it can only undo a pending change, never add or confirm an address.

**Account address (allauth `EmailAddress` row):**

- Password reset (`accounts/forms.py`), sign-in matching (`accounts/social_connect.py` `find_accounts_for_email`) and account notices read these rows.
- A move of `User.email` to another address, on any route that saves the column, is reconciled: the `post_save` receiver `notify_previous_email` (`accounts/signals.py`) calls `reconcile_addresses_after_email_write`.
- That deletes the previous primary row and any row for the previous address, makes the row for the new address the primary one, and withdraws a pending change (#3343).
- The new address always has a row, added unverified if there is none.
- Confirming a secondary address never changes `User.email` (#3446). `accounts/adapter.py` `RegistrationAdapter.confirm_email`, which every confirmation link goes through, calls `ensure_primary_row_for_account_email` to keep a primary row for the account email. An account with no email takes the first address it confirms (`accounts/tests/test_confirm_keeps_account_email_3446.py`).
- On `/accounts/email/`, the address matching `User.email` is removed only when it is the account's only address (`RegistrationAdapter.can_delete_email`, `accounts/tests/test_manage_email_remove.py`).
- allauth's by-code flows (login, password reset) are unsupported and off: `accounts.E002` refuses the password-reset one and `accounts.W004` warns about the login one.
- `apply_confirmed_email_change` and the already-confirmed branch of `request_email_change` delete the row they replace.
- allauth's "Make Primary" keeps the other address as a secondary the user manages, if it was confirmed.
- A confirmation that loses a race with a withdrawal can't put the row back (`refuse_recreated_address`, a `post_save` receiver on `EmailAddress`).
- A `QuerySet.update(email=...)` sends no signal, so it must call the helper itself. No code does this today (`accounts/tests/test_stale_email_addresses_3343.py`).
- Every password change, reset, administrator-set password and operator reset (`accounts/credentials.py` `finalize_password_change`, `require_password_change_after_admin_set`, `revoke_credentials_after_operator_reset`) calls `withdraw_unconfirmed_addresses`.
- That withdraws a pending email change and deletes every other unconfirmed secondary row. Confirmed addresses and the row for the account email stay (#3345, `accounts/tests/test_password_withdraws_unconfirmed_3345.py`).

**Sign-in provider connect:** routes.

- The round trip is started from Settings → Security and the post-login prompt through `accounts/views.py` `ConnectedAccountStartView` (`POST /api/v1/auth/me/connected-accounts/<provider>/connect/`), which runs allauth's `provider.redirect(process="connect")` in the caller's session (#2233).
- allauth's own `POST /accounts/<provider>/login/?process=connect` stays mounted.
- The decision is in `SocialRegistrationAdapter.pre_social_login` (`_require_recent_authentication`).
- The notice is `accounts/social_connect.py` `notify_provider_connected` (allauth's `social_account_added` signal) and `send_provider_connected_notice`.
- allauth's headless API isn't installed. The REST connect endpoint only starts the round trip (session only, CSRF-checked, configured providers, no `next`), and the callback runs this same gate.

**Sign-in provider connect:** recent authentication.

- A connected provider is a further way to sign in to the account, so adding one is gated like an email change.
- For an account with a usable password, a callback that would link a new provider identity requires a recent authentication (allauth's `did_recently_authenticate`, the same window as `/accounts/email/`: `ACCOUNT_REAUTHENTICATION_TIMEOUT`, default 300 seconds; a REST API login records none, so an SPA session is asked).
- Otherwise it redirects to `/accounts/reauthenticate/` with `next` set to the provider's connect start, links nothing, and keeps the pending-prompt identity binding for the retry.
- No connect state is stored for resumption, so an abandoned reauthentication leaves nothing a later one could complete.
- The check runs after the account-state refusal and applies whenever the provider identity has no stored `SocialAccount` row, including when allauth's email authentication matched the user by email.
- It's skipped for an identity already linked to the same account (nothing is added).
- An identity linked to another account is refused with `provider_already_connected`.
- `ACCOUNT_REAUTHENTICATION_REQUIRED` stays off, so allauth's other flows are unchanged.

**Sign-in provider connect:** no usable password, exceptions and revocation.

- An account without a usable password connects without being asked, and its primary address (the primary `EmailAddress` row, else `User.email`) is sent a fixed-text notice after commit.
- The notice has no provider, identity, name or link. It is skipped if a password was set before the send, and failures are logged by user id and exception type only.
- That notice reaches the account holder only while the primary address is theirs, so it relies on the account email change rules in the row above (the session requirement, the recent provider sign-in an account without a usable password needs, and the notice to the previous address).
- Attaching a provider in the Django admin (`SocialAccount`, superuser-only, Rule 2) is a deliberate exception: it's an operator action, not gated and sends no notice.
- Signing in with a provider (`process=login`) isn't affected.
- Revoked by disconnecting the provider (`DELETE /api/v1/auth/me/connected-accounts/<provider>/`, interactive session only).
- `ConnectedAccountDetailView.delete` refuses any request that wasn't authenticated by a session, via `request_is_interactive_session`, with 403 before the provider is looked up (#1794; `accounts/tests/test_social_connect.py`).
- A deactivated account can't sign in through it.
- Tests: `accounts/tests/test_social_connect_reauth.py`. The redirect without a recent authentication, the email-authentication match, the connect after one and the no-password notice are each run under `EMAIL_VERIFICATION` `none`, `optional` and `mandatory`.

**Provider re-authentication:**

- `POST /api/v1/auth/me/connected-accounts/<provider>/reauth/` (#2065): interactive session only, CSRF-checked, configured and already-linked providers only, `return_to` limited to a relative path by `accounts/social_connect.py` `safe_return_path`.
- The callback is decided in `accounts/adapter.py` `SocialRegistrationAdapter._record_reauthentication` (allauth `process=redirect` with the `visiban_reauth` marker).
- The record is added only when the identity that came back has a stored `SocialAccount` row for the signed-in, active user with no forced change pending.
- The round trip signs nobody in or out, creates and links nothing, and is not itself an authorization: each gate that needs a recent sign-in (`credentials.session_recently_signed_in_by_provider`) re-checks the record when called.
- The proof is the linked identity's session at the provider, not a fresh credential entry: no `prompt=login` or `max_age` is sent, so a live provider session completes silently, the same strength as signing out and in again.
- Tests: `accounts/tests/test_provider_reauth_2065.py`.

**Account username change:**

- The check is shared by `PATCH`/`PUT /api/v1/auth/user/` (dj-rest-auth `UserDetailsView` with `CurrentUserSerializer`), `PATCH /api/v1/auth/me/` (`accounts/views.py` `CurrentUserView`) and `POST /api/v1/auth/choose-username/` (`accounts/views.py` `ChooseUsernameView`).
- Changing the username requires an interactive session. `username_change_requires_session` refuses any request that wasn't authenticated by a session (`request_is_interactive_session`, the same positive check as the email rule above) with 403 before field validation and before anything is written, so the answer doesn't depend on whether the name is taken.
- `POST /auth/choose-username/` also refuses a token while `must_change_username` is set, even for the stored name, so a token can't dismiss a forced rename.
- Omitting `username` or sending the stored value unchanged isn't a change, so token profile edits of other fields still apply (`accounts/tests/test_username_change_session_required.py`).
- Out of scope: a site admin editing another user's account (`accounts/admin.py` protects identity fields in the Django admin; the admin REST API creates accounts but doesn't rename them) and identity-provider sign-up, which generates a username for a new account.

**Operator password reset:**

- The command replaces Django's `changepassword`. The app is listed before `django.contrib.auth` in `INSTALLED_APPS` so its command name wins.
- The save and `revoke_credentials_after_operator_reset` share one `transaction.atomic()` under `lock_user_row`: the user's PATs and DRF `Token` are deleted, and sessions end because the session auth hash changes.
- `must_change_password` is deliberately not set (the operator is usually the account owner, as in the first-boot recovery path).
- The `accounts.E008` (`changepassword`) and `accounts.E009` (`createsuperuser`) system checks, each silenceable on its own, fail startup if a settings include removes the app and Django's command takes over.
- The save also writes an `AdminActionLog` entry (`user.password_set`, source `cli`, no actor, metadata `target_id` and `target_username` only) in the same transaction, so a failed log write rolls the password back (`accounts/tests/test_cli_password_action_log.py`).
- The `ensure_site_admin` bootstrap deliberately differs: it sets `must_change_password`, because the password it generates is temporary and is written to a file (`docs/getting-started/first-boot.md`).
- Tests: `accounts/tests/test_management_commands.py`, `accounts/tests/test_forced_change_session_exemptions.py`.

**Demo-site seed password:**

- When the account already exists, the re-set takes `lock_user_row`, then deletes the user's PATs and DRF `Token` (`revoke_auth_token`) in the same `transaction.atomic()` as the password save (#1600).
- A new account has nothing to revoke.
- `must_change_password` is deliberately not set on any of the four accounts (the visitor account signs in with a published password; the seeder doesn't set it for the other three accounts either).
- So this surface doesn't use `require_password_change_after_admin_set`; it's an explicit exception to the forced-change step of the shared finalization and is guarded by `--demo-site` (`boards/tests/test_seed_demo_data.py`).

**Command-line password set (action log):** the commands.

- `accounts/management/commands/ensure_site_admin.py`.
- `accounts/management/commands/provision_fuzz_token.py` (`--set-random-password`).
- `operator_commands/management/commands/changepassword.py`.
- `operator_commands/management/commands/createsuperuser.py` (replaces Django's; wraps the `create_superuser` call). No entry is written when the account is created with an unusable password, since no password was set.

**Command-line password set (action log):** the entry.

- Each writes an `AdminActionLog` entry (`user.password_set`, source `cli`, no actor, metadata `target_id` and `target_username` only) in the same `transaction.atomic()` as the password save, so a failed log write rolls the password back.
- The password, its hash and the generated one-time password are never stored.
- Tests: `accounts/tests/test_cli_password_action_log.py`.

**Admin API account creation (action log):**

- Writes `user.password_set` (source `admin_api`, actor the acting admin, metadata `target_id` and `target_username` only) inside the view's `transaction.atomic()`, so a failed log write creates no account.
- Tests: `accounts/tests/test_admin_create_user_action_log_1801.py`.

**Benchmark user password (action log exception):**

- The command requires `DEBUG` and creates a throwaway account with a random password that's never shown or reused.
- Pinned by `boards/tests/test_benchmark_command.py` `test_bench_user_password_set_is_not_in_the_admin_action_log`.

**Demo-site seed password (action log exception):**

- `--demo-site` requires `DEMO_MODE=true`, and the hourly `--reset-database` empties every table including the action log (`docs/administration/demo-data.md`), so an entry wouldn't outlive the next reset.
- Pinned by `boards/tests/test_seed_demo_data.py` `test_demo_site_password_sets_are_not_in_the_admin_action_log`.

**WebSocket ticket:**

- A ticket is refused for an inactive user or a minting credential that's no longer live.
- A session-bound ticket is minted only for a request the positive session check accepts (`credential_for_request`, #1839), so an authenticator that returns no credential object gets no ticket.

**Public board share link:** lookup and fields.

- `ShareBoardView` resolves the link by `Board.share_token_hash` (the SHA-256 of the token, as invite links store theirs; `Board.hash_share_token`) and never by the stored token (#1880).
- The fields are `boards/models.py` `Board.share_token`, `share_token_hash`, `share_token_expires_at`, `share_enabled_by`.

**Public board share link:** clearing and expiry.

- Revocation is clearing `share_token` and `share_token_hash` on the board: every route below writes all of `Board.SHARE_LINK_CLEARED`.
- The view also requires a non-null `share_token` whose own hash is the stored hash, so a hash left behind, or a token changed without its hash (a previous-release backend during a rolling upgrade), can't keep a link alive (#1880).
- `boards/views/boards.py` `BoardViewSet.share` DELETE also clears `share_enabled_by`. A share POST replaces the token and hash together through `Board.issue_share_token`.
- `share_token_expires_at`: the view returns 410 once it has passed.

**Public board share link:** the enabler's standing (#1865).

- `BoardViewSet.share` POST records the caller in `share_enabled_by` after re-deriving its standing (a fresh read of the account and of the board) under the board row lock.
- The link lasts only while that account is active with an effective role of board `admin` or `site_admin` on the board (`boards/services/share_links.py` `share_enabler_has_standing`).
- Standing is re-derived from current state with `get_board_role` / `get_board_roles`, so an account still an admin another way keeps it.
- `revoke_lapsed_share_links` clears the token, expiry and enabler with a conditional `UPDATE` (same enabler, same token).
- It records `board.updated` and the admin-only `share_link.updated` (1.3+), both with no actor (Rule 8), in the transaction of the change.

**Public board share link:** the changes that sweep links.

- Deactivation (`accounts/admin_views.py` `AdminUserDeactivateView._revoke_invite_links`, so the deactivate endpoint, `AdminUserDetailView.patch` and `VisibanUserAdmin.save_model` through `apply_access_loss_revocations`).
- Loss of `is_site_admin` or `can_access_all_content` (`apply_access_loss_revocations`, also reached from the superuser-status signal; `set_site_admin --revoke`).
- A board role change, removal or direct add, since a direct membership outranks a group-derived role: `BoardViewSet.members` POST for an update or a create, `remove_member`; `boards/admin.py` `BoardMembershipAdmin.save_model` on change and add, `delete_model`, `delete_queryset`.
- A board owner or group change (`BoardAdmin.save_model`, `BoardViewSet.move_group`, `BoardViewSet.perform_update` when `group` changes).
- A group role change or removal (`groups/views.py` `GroupViewSet.update_member` PATCH and DELETE).
- Joining a group, since the nearest group role wins, so a lower role nearer the board lowers it: `JoinGroupView.post` and `groups/invite_registration.py` `_grant_membership` when a membership is created. Board invites never lower a role (`boards/invites.py` `_would_create_membership`).
- A group re-parent or delete, for the boards of the subtree (`groups/moves.py` `reparent_group` through `_revoke_lapsed_subtree_share_links`, `GroupViewSet.destroy`).
- User deletion clears the links the user enabled (`boards/models.py` `clear_share_links_of_deleted_enabler`, a `pre_delete` receiver, since `SET_NULL` alone would leave a link with no recorded enabler).

**Public board share link:** on read, and links with no recorded enabler.

- `ShareBoardView.get` re-checks the enabler's standing on every read, before the expiry check, and answers 404 and clears the link when it has lapsed.
- That covers any route not listed and a share POST racing a deactivation or a group role change, neither of which holds the board row.
- A link with a null `share_enabled_by` (enabled before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier)) has no standing (#1939).
- `share_enabler_has_standing(None, board)` is false, so the view answers it with the same 404 and clears it (`revoke_lapsed_share_links(board_ids=..., include_unrecorded=True)`, matching `share_enabled_by IS NULL` and the token).
- The access-change sweeps above leave such links to the view, and no enabler is inferred for them.
- `BoardFullSerializer._has_live_share_link` reports such a link as no link (`share_link_active` false, `share_token` and its expiry null).
- A share POST on such a board issues a new link that records the caller.
- Tests: `boards/tests/test_share_link.py` `ShareFieldsWithoutRecordedEnablerTests`, `boards/tests/test_share_link_enabler.py` (`assert_cleared` checks the hash on every route), `boards/tests/test_share_token_hash.py`.

**Grants edited in the Django admin:**

- `groups.admin.GroupAdmin` is superuser-only and read-only (no change form, so the row-version text below doesn't apply to it).
- Its one write, the "Transfer ownership" action, runs `groups.services.transfer_group_ownership` (shared with the REST endpoint) under row locks, and is recorded in the admin log.
- It is guarded by `expected_owner_id` (the owner recorded in the rendered confirm form, so a stale page is refused and moves nothing).
- A revocation committed by any route (the REST API, another admin form) isn't undone by a later save of a form rendered before it: the save writes only the fields the administrator changed, and a form whose `row_version` no longer matches the stored record is refused (`visiban/admin_row_version.py`).

**Outbound webhook subscription:**

- `create`, `partial_update` (`url`), `reenable` and `rotate` each re-stamp `configured_by` (session only, D4).
- Taking over after `creator_lost_access` also re-verifies the caller with the current password or a recent provider sign-in.
- Revoked by: the owner losing board-admin standing (checked every dispatch run, Rule 2); `disable` (`manual`); `destroy`; automatic disable after repeated failures, cursor expiry or an undecryptable secret; board deletion (CASCADE).
- Not exported with the board, not registered in the Django admin (#863).

**Outbound webhook subscription:** signing secrets.

- `rotate` with no overlap stops signing with the old secret at once and ends any open overlap.
- So does `end-overlap` (#2118), which keeps the current secret and issues none. It is session-only, and a run in progress drops the second signature at its next row (`dispatch._configured_state`).
- With `overlap_seconds` (at most seven days, a constant) the old secret, moved verbatim to `previous_secret_encrypted`, also signs until `previous_secret_expires_at` (#2054).
- That ends at the wall clock on every delivery (`get_previous_secret`, `previous_secret_active_until`), at a URL change, which clears both columns, and at three callers of one sweep (`sweep_expired_previous_secrets`, which clears disabled rows and a feature that is off too):
    - the dispatcher run, before its enabled gate
    - a board admin's request to that board's webhook endpoints (`WebhookSubscriptionViewSet._board`), that board only
    - the daily `sweep_webhook_secrets` job, every board, in the `run_scheduler` Compose sidecar and the Helm `sweepWebhookSecrets` CronJob (#2119)
- The expired ciphertext is never signed with either way, but it stays stored on an install that runs no dispatcher, no scheduler, and whose board admin never opens the webhook API.
- A rotation never revokes the receiver's trust in the old secret; the docs and the confirm copy say so.

## Rule 4: Consume-once tokens are consumed at the gate, under a lock

**Rule.** A single-use invite or token is claimed atomically
(`select_for_update()` or a conditional `UPDATE ... WHERE used_at IS NULL`
checked by row count) at the point of validation, not validated at one step and
redeemed best-effort at a later one. The gap between the two lets concurrent
requests both pass. Tests for these paths run concurrently and assert that two
simultaneous redemptions of one token yield exactly one success.

**Why.** See the "Secure code" section of the root `CLAUDE.md`, which holds the
canonical wording.

| Surface | Entry point | Enforced via |
|---|---|---|
| Site invite (registration) | `accounts/invite_utils.py` `validate_invite_token`, `consume_invite_token` | `select_for_update()` and a conditional `used_at IS NULL` update |
| Group invite (registration) | `groups/invite_registration.py` `validate_group_registration_token`, `redeem_group_registration_token` | `select_for_update()` after the group row lock; conditional `used_at` update |
| Board invite (join) | `boards/views/invites.py` `JoinBoardView.post` | `select_for_update()` on the link row, after the board row lock |
| Group invite (join) | `groups/views.py` `JoinGroupView.post` | `select_for_update()` on the link row, after the group row lock |
| Board invite (registration) | `boards/invites.py` `validate_board_registration_token`, `redeem_board_registration_token` | `select_for_update()` after the board row lock; conditional claim |
| Group and board invite (grant at email confirmation) | `visiban/invite_recipient.py` `grant_reserved_invites`; `redeem_reserved_board_invites`, `redeem_reserved_group_invites` | Row locks, rules re-applied, then a conditional update |
| Registration dispatch | `accounts/registration_tokens.py` `registration_token_kind` | Routes to the site, group or board validate and redeem functions above |
| Email and password signup | `accounts/views.py` `InviteRegisterView.post` | `transaction.atomic` through `registration_token_kind` |
| OAuth signup | `accounts/adapter.py` `SocialRegistrationAdapter.save_user`, `_redeem_invite` | Validate and redeem in one transaction |
| WebSocket ticket | `accounts/ws_auth.py` `consume_ws_ticket` | Single use decided by the return value of `cache.delete()` |
| JSON, CSV and Trello import | `boards/views/import_export.py` | No consume-once token on this surface |
| Admin actions | `accounts/admin_views.py` `AdminInviteLinkRevokeView.delete` | Revocation sets `revoked_at` on the link |
| Password reset link (REST) | `accounts/serializers.py` `VisibanPasswordResetConfirmSerializer.save` | Single use, decided under the user row lock (`reset_link_still_valid` on the locked row) |
| Password reset link (HTML) | `accounts/forms.py` `VisibanResetPasswordKeyForm.save` | Single use, decided under the user row lock; the page shows its invalid-link page for a link that no longer validates, and a submit that overlaps another is refused |
| Group move undo | `groups/views.py` `GroupViewSet.history_undo`, `groups/moves.py` `reparent_group(undo_of=...)` / `_consume_undo` | Conditional `UPDATE ... SET undone_at WHERE undone_at IS NULL`, checked by row count |

**Site invite (registration):**

- `select_for_update()` on validation; the conditional `used_at IS NULL` update is checked by row count.
- An emailed invite's recipient binding (`visiban/invite_recipient.py` `require_recipient`, #1703) is checked first in `consume_invite_token` on the locked row, so a mismatch consumes nothing.
- A bound invite redeemed without an account is refused.

**Group invite (registration):**

- `select_for_update()` on validation, after the group row lock (`lock_invite_group`, `FOR NO KEY UPDATE`, #1638) so a registration can't race a group delete.
- `redeem_group_registration_token` re-takes it and refuses a group deleted since validation. The conditional `used_at` update is checked by row count.
- An emailed invite's recipient binding (`visiban/invite_recipient.py` `require_recipient`, #1678) is checked on the locked row before the stamp, so a mismatch consumes nothing.
- A stored role outside the group membership roles is refused.
- Under `EMAIL_VERIFICATION=mandatory` with the invited address not yet verified (`grant_awaits_verification`, #1704), the stamp is replaced by a conditional reservation (`reserved_for` set where `used_at` and `reserved_for` are NULL and the link is active, checked by row count): no membership, no `used_at`, and a second sign-up that would wait is refused.
- A sign-up that doesn't wait claims the invite with one conditional update on `used_at IS NULL` that also clears any other account's `reserved_for`, checked by row count, so consume-once holds across a takeover.

**Board invite (join):**

- `select_for_update()` on the link row inside the request transaction, taken after the board row lock (`FOR NO KEY UPDATE`, #1631) so a join can't race a board delete.
- The emailed invite's recipient binding (`visiban/invite_recipient.py` `recipient_admits`, #1678) is checked on the locked row before `redeem`, so a mismatch (`403 invite_recipient_mismatch`) writes nothing.
- A reservation held for an account awaiting confirmation (#1704) isn't checked here: the join consumes the invite, and that account is granted nothing later.

**Group invite (join):**

- `select_for_update()` on the link row inside the request transaction, taken after the group row lock (`lock_invite_group`, `FOR NO KEY UPDATE`, #1638) so a join can't race a group delete.
- The recipient binding (`recipient_admits`, #1678) is checked on the locked row before the membership write and `used_at` stamp.
- A reservation held for an account awaiting confirmation (#1704) isn't checked here: the join consumes the invite, and that account is granted nothing later.

**Board invite (registration):**

- `select_for_update()` on validation, after the board row lock (`lock_invite_board`, #1631).
- The claim is a conditional update on `used_at IS NULL, revoked_at IS NULL` checked by row count. The recipient binding (`require_recipient`, #1678) is checked before the claim.
- Under `EMAIL_VERIFICATION=mandatory` with the invited address not yet verified (#1704), the claim sets `reserved_for` instead (also conditional on `reserved_for IS NULL`, checked by row count), granting nothing.
- A sign-up that doesn't wait claims the invite in the same conditional update that clears another account's `reserved_for`, checked by row count.

**Group and board invite (grant at email confirmation):** the redeem functions and locks.

- `grant_reserved_invites` is the allauth `email_confirmed` receiver. The redeem functions are `boards/invites.py` `redeem_reserved_board_invites` and `groups/invite_registration.py` `redeem_reserved_group_invites`.
- Each reserved invite is handled in its own transaction: board row lock then `select_for_update()` on the invite row.
- Group: group row lock, then the invite row. `GroupViewSet.destroy` locks the group row and its subgroups first, so a grant and a group delete queue whole (#1638).

**Group and board invite (grant at email confirmation):** checks and writes.

- The confirmed address must match the recipient binding (`confirmed_address_admits`), else nothing changes.
- The registration rules are re-applied on the locked row (revoked, used, expired, grantable role, sender standing, email invites enabled), and a refusal releases the reservation and grants nothing.
- Then a conditional update on `used_at IS NULL`, `reserved_for = <account>` (board: `revoked_at IS NULL`; group: `is_active`) is checked by row count before the membership write.
- Board grants go through `redeem`, which records `member.added` with `record_board_event` (published on commit). Group grants publish `member.added` with a robust `transaction.on_commit`.
- A failure on one invite is logged with ids only and rolled back without failing the confirmation or the other invites.

**Group and board invite (grant at email confirmation):** limits and recovery.

- The grant receiver is connected before the email-change receiver, so an error there can't leave the invite reserved after the address is verified.
- Only allauth's `email_confirmed` triggers the grant: an address marked verified without it leaves the invite reserved.
- The existing-account join paths above ignore a reservation and consume the invite, which is the recovery path.
- A reservation made before the site switched to CLOSED is still granted at confirmation.
- Concurrent confirmations, a confirmation racing a join, and two simultaneous takeovers each give one grant (`boards/tests/test_invite_grant_after_verification.py`, PostgreSQL).

**Email and password signup:**

- It runs in `transaction.atomic`, and validates and redeems through `registration_token_kind`.
- A submitted address that doesn't match an emailed site, group or board invite's binding (`InviteRegisterView.perform_create` through `signup_address_admits`, #1678, #1703) is refused with `400` after the form validates and before the account is created. Redemption re-checks it on the created account.
- Under `EMAIL_VERIFICATION=mandatory`, a group or board invite whose address isn't yet verified is reserved for the account and granted at confirmation (#1704, rows above). A site invite admits the account itself and is consumed at registration in every mode.
- In INVITE_ONLY mode (site, group and board invites) the signup confirmation mail is sent only after the transaction commits, never under the row locks registration holds (#1639).
- A send that fails after the commit is logged and the account stands (`201`), and the user asks again through `POST /api/v1/auth/registration/resend-email/` (`ResendEmailThrottle`). Under `EMAIL_VERIFICATION=mandatory` the `201` body still reads "Verification e-mail sent.".
- Open-mode signup holds no such lock and sends inline.

**OAuth signup:**

- A recipient-binding mismatch at redemption (#1678, #1703; site invites through `consume_invite_token`) rolls the account back and redirects with `auth_error=invite_recipient_mismatch`.
- Under `EMAIL_VERIFICATION=mandatory`, a group or board invite is granted at sign-up only when the provider reported the invited address as verified. Otherwise it's reserved and granted at confirmation (#1704).

**WebSocket ticket:**

- A redemption whose later checks can't complete (a cache or database outage, #2086) refuses the handshake with `1011` and leaves the claimed ticket spent.
- So single use never depends on whether those checks completed (`TicketAuthMiddleware`; `accounts/tests/test_ws_handshake_outage.py`).

**Group move undo:**

- The conditional update also requires the move's own actor, inside the 10 s window plus 5 s grace, still the group's latest move.
- It is taken after the pk-ordered group chain lock (chain first, then the History row) and inside the move's transaction, so a later authority or guard refusal rolls the claim back.
- A partial unique constraint on `undoes` backs it.
- Concurrent test: `groups/tests/test_group_history_3032.py` `ConcurrentUndoTests`.

## Rule 5: User references resolve against active users, and imports within the caller's scope

**Rule.** The instance user directory is intentionally open to signed-in users:
user search and member add by id resolve against active accounts on the
instance.

- The user object they return carries only `id`, `username`, `display_name` and `avatar_url`. Search matches only the fields it returns.
- On the member-add and member-removal routes listed below, an id that matches no user, an inactive user, or (for removal) an active user with no membership on the target gets the same response, status and body.
- Existing memberships of inactive users stay listed and editable; the active-user filter applies when a membership is created.
- The refusal to modify or remove a site admin's membership (for a caller who isn't a site admin) applies only to a membership that already exists on that board or group. A target with no membership gets the response any other target gets, whatever the target's site role (#1706).

Adding a site admin to a board is therefore an ordinary add:

- For a caller who isn't a site admin, the add and update response and the `member.added` and `member.updated` events it produces (live and in the change feed) omit `is_site_admin` for every target.
- `member.added` events from invite redemption keep their documented payload, which each subscriber receives according to their role. So a site-admin target and an ordinary one have the same shape.
- A new direct row never lowers a site admin's effective role: when the caller isn't a site admin and the target is a site admin with no direct row, the stored role is the higher of the requested role and the role the user already holds on the board. For any other target a direct row keeps its ordinary precedence over a group-inherited role.
- The add itself is visible to board admins and notifies the target.
- The add endpoint re-checks the refusal on the locked membership row, so a membership created while a request waited for the board lock is judged too.

The JSON import's `members` summary (#1441) keeps the same line: `unmatched`
deliberately does not distinguish a name that is not on the instance, an
inactive account, or one outside the importer's pool, so the counts are no
existence oracle. Pinned by
`boards/tests/test_member_export_import_1441.py`
`test_unmatched_counts_do_not_tell_outsiders_from_unknown_names`.

The board member list (`/full/` `members`) follows the same line (#1714). For a
reader who isn't a site admin (neither board role `site_admin` nor
`User.is_site_admin`):

- It lists the board's own members only (direct, group-inherited and the owner), not every all-content user on the instance.
- A board admin among those readers gets `is_site_admin` only on rows backed by a membership on this board: the rows the refusal above applies to, which the Members tab locks.
- Group-inherited and owner rows carry no flag for them, since a change to such a row is an ordinary add.

A site-admin reader gets the full roster and the flag on every row.
`site_admin_roster_visible` holds this rule.

`has_all_content_access` (#1301) is the exception to that line. It says whether
a member has `can_access_all_content`, which resolves to full access ahead of
any membership, so the Members tab can show effective access and withhold a role
picker that would change nothing.

- A board admin who is not a site admin needs it on group-inherited and owner rows and on the all-content-but-not-`is_site_admin` case too.
- So `get_members` sends it on every row to board admins and site admins (`site_admin_field_visible`) and to `site_admin_roster_visible` readers (an instance site admin on a lower board role).
- This discloses to a board admin which of the board's own members hold all-content access; it does not list anyone who is not already a member, and a reader below admin gets no key.

That omission is deliberate and has a visible consequence (#2172). For a reader
below admin, an all-content user whose explicit board row is `viewer` (or outside
the role enum) shows the stored role and is absent from the assignee pickers,
although `_get_assignable_member_ids` accepts them on the server.

This fails closed: nothing is refused. No "assignable" signal or other serializer
field is added for lower readers, because it would reveal instance-wide access to
them. Pinned by `backend/boards/tests/test_all_content_hidden_from_readers_2172.py`.

`site_admin_roster_visible(role, viewer_is_site_admin)` returns true when the
reader's board role is `site_admin` (which is what `can_access_all_content`
resolves to) or the reader has `User.is_site_admin`, so a reader with
instance-wide content access who isn't `is_site_admin` already gets the full
roster; the function is deliberately unchanged (#1717). The Members-tab lock
keys on the row being membership-backed (`id` not null) plus the flag, not on
which readers receive the flag. Pinned by
`test_all_content_reader_gets_full_roster` and
`SiteAdminRosterVisibleUnitTests.test_rule` in
`backend/boards/tests/test_member_site_admin_flag.py`.

Imports are narrower by design. When an import file names users as assignees,
the names resolve only against active users the importer can already see: the
importer, co-members of their boards and groups, and the target group (a site
admin or an all-content user matches every active user). A name outside that
pool is dropped, so a file can't assign work to an arbitrary account.

Two imports also write **board memberships**, both opt-in.

- With the Trello import's `add_matched_members`, every matched member, from that same pool and no other, becomes a member of the new board with the fixed role `member` (`execute_plan`). No other role can come from the file, and an unmatched or out-of-pool name gets no row.
- With the JSON import's `import_members` (#1441, `_import_members`), each `members` entry matched in that same pool gets the file's role capped at `member` (`_IMPORT_MEMBER_ROLE_CAP`, the invite ceiling), so a file can never grant `admin`, a moderator flag or a group or site role.
- In that JSON case there is no row for the importer, an all-content user, or someone whose group role on the new board is already that role or higher (the rule `invites._would_create_membership` applies).
- Unmatched, deactivated and out-of-pool names count alike in `import_summary.members.unmatched`, the non-oracle count. `skipped` may reflect all-content access, the same fact the assignable set already shows (#1716). `added_members` lists who got a row.

This is not a new authority: the importer is the new board's admin and could add the same people through the members endpoint. Like that endpoint, the import tells each person it added with a `board_invite` notification (#2122), unless that person turned `notif_board_invite` off (the members endpoint behaves the same).

The importer sees who was added in `import_summary.members.added_members`. It records no `member.added` event, because the board is created in the same transaction and no client can be subscribed to it yet.

Imported history rows (JSON movement `moved_by`, activity `actor`) and imported
comments (JSON comment `author`, Trello comment authors) aren't resolved at
all, inside the pool or out of it: each row is recorded under the importer and
keeps the source's name as text in `imported_from_username` (#1675, #1702),
which the timeline, comment list, History view and exports display.

Since 1.3 (#2897) the same holds for the file rows an import writes: a
`CardAttachment` from an archive import (`uploaded_by`) and a `CardReference`
from a JSON, archive or Trello import (`created_by`) are the importer's, with the
file's name in `imported_from_username`, even when that name matches a visible
user (pinned by `boards/tests/test_import_user_scope.py`
`ImportFileRowsUserScope2897Tests`).

A new import path that writes history rows, comments, attachments or references
applies the same rule rather than linking them to accounts.

Card assignees follow a separate scope (#1716). The assignable set for a board is its owner, users with `can_access_all_content`, and members whose resolved role isn't viewer.

- The set follows the same ladder as `get_board_role`: a user with an explicit board membership row is judged by that row alone (a viewer row, or a row whose role is outside the enum, excludes them even if a group would make them a member).
- A group-inherited role (nearest ancestor group, as in `get_board_role`) applies only to users with no explicit row. A viewer role alone never makes a user assignable.
- The effective member set used for notification recipients follows the same ladder, so an out-of-enum row grants no recipient status either.
- REST card create and update and the MCP `create_card` and `update_card` username lookup all use this set (`_get_assignable_member_ids`).
- So does Add child's server-chosen assignee (a swimlane's default team, #2211), through `boards/services/swimlane_team.py` `assignable_boards_by_member`, which applies the same ladder per member and re-checks that the member is active and a member of the board.
- The team is first filtered to people still listed as non-viewers on the parent (lane) board (`listed_team_ids`, the team write's own rule), because a stored team is not rewritten when a member is demoted or loses access without a removal, and because the JSON import (#2761) stores default-team rows for people it matched in the visible-user pool who are not (yet) on the new board.
- A request's `expected_assignee_id` that no longer matches the pick creates the child unassigned, never assigned to someone else.

Scope of this rule: the surfaces in the table below. Comment mentions are
validated against board membership by their own check (`boards/utils.py`,
`extract_mentions`) and aren't covered here.

**Why.** The uploader controls an import file, so it resolves against the
narrower pool and drops what it can't match. The directory lookups are open on
purpose (a board admin must be able to find anyone to add), so their invariant is
the status filter and the uniform response, not scope.

| Surface | Entry point | Enforced via |
|---|---|---|
| JSON import | `boards/views/import_export.py` `BoardImportExportMixin._import_json` | `_resolve_import_users`; history rows and comments recorded under the importer |
| Group import (#2972) | `boards/views/group_bundle.py` `import_group_bundle` | One `_resolve_import_users` call for every board of the file |
| CSV import | `boards/views/import_export.py` `BoardImportExportMixin._import_csv` | `_resolve_import_users` (assignee; CSV import writes no history rows) |
| Trello import | `boards/views/import_export.py` `BoardImportExportMixin.import_trello` | `boards/services/trello_import.py` `visible_users`, `match_members` |
| User search | `accounts/views.py` `UserSearchView` | Filters `is_active=True`; matches `username` and `display_name` only |
| Board member add or role change | `boards/views/boards.py` `BoardViewSet.members` | A new membership requires an active user; `role` must be within `BoardMembership.Role.values` |
| Group member role change | `groups/views.py` `GroupViewSet.update_member` (PATCH) | Same lookup and `404`; the site-admin refusal is evaluated after the membership lookup |
| Board and group member removal | `boards/views/boards.py` `BoardViewSet.remove_member`; `groups/views.py` `GroupViewSet.update_member` (DELETE) | Resolved through the membership row |
| Card assignee (REST) | `boards/serializers.py` `CardSerializer.__init__` (`assignee_id` queryset), `boards/views/cards.py`, `boards/views/_helpers.py` | `boards/utils.py` `_get_assignable_member_ids` |
| Checklist item assignee (REST) | `boards/serializers.py` `CardChecklistSerializer.__init__` (`assignee_id` queryset), `boards/views/cards.py` | Same `_get_assignable_member_ids` pool as the card assignee, empty without a board in context |
| Dimension plan owner (REST) | `boards/serializers.py` `DimensionPlanWriteSerializer.__init__` (`owner_id` queryset), `boards/views/cards.py` `CardViewSet.dimension_plan` | `_get_assignable_member_ids`, active only, `none()` without a board in context |
| Card assignee (MCP) | `mcp_server/tools.py` `create_card`, `update_card` | One shared username lookup within `_get_assignable_member_ids` |
| MCP | `mcp_server/tools.py` | No import tool; user references resolve through the caller's accessible boards |
| Board member list | `boards/serializers.py` `BoardFullSerializer.get_members` | `site_admin_roster_visible`, then `site_admin_field_visible` |
| Group member list | `groups/views.py` `GroupViewSet.members` | `user_is_group_admin` |

**JSON import:**

- `_resolve_import_users` covers assignee, checklist assignee and, since #2704, dimension plan owner and, since #2761, swimlane `default_team`.
- Unmatched `default_team` names are dropped and counted in `skipped.team_members`.
- `_imported_plan_owner_names` feeds the resolver and `_imported_dimension_plans` reads only its `user_map`, so an unmatched owner imports the plan Unassigned.
- History rows (movements, activities, blocks and, since #1102, gate transitions), since #1796 the retained `deleted_card_history` movements and activities (and, since #2413, its blocks and gate transitions), and comments use the importer plus `_imported_from_username`.
- Since #1441, with `import_members` only, `members` entries also go through `_resolve_import_users` and become board memberships (`_import_members`, roles capped at `member`, each person told with `board_invite` via `trello_import._notify_added_members`; pinned by `boards/tests/test_member_export_import_1441.py`).
- Card relations (#1448) are created by the importer between cards of the new board only (`_imported_relations`: indexes into the file's own `cards`), so no name or id in the file resolves to anything outside the import.

**Group import (#2972):**

- One call for every board of the file means one pool. History rows and comments are handled as for the JSON import.
- Links between the imported cards are recorded under the importer (`card_links.write_imported_links`) and name cards only by index into the file.
- Members are never imported.
- Tests: `boards/tests/test_group_bundle_2972.py`.

**CSV import:** `_resolve_import_users` covers the assignee. CSV import writes no history rows.

**Trello import:**

- With `add_matched_members` only, matched members become **board members with role `member`** (`execute_plan`, constant role) and get a `board_invite` notification (`_notify_added_members`, #2122). They are also card assignees and, since #2197, checklist item assignees.
- Unmatched or out-of-pool names get no membership and no assignment.
- Comments use the importer and keep the author name in `imported_from_username`. Trello import writes no movement or activity rows.
- Pinned by `boards/tests/test_trello_import.py` (`TrelloImportAddedMemberNoticeTests2122`).

**Board member add or role change:**

- An existing membership is updated as is (the site-admin refusal applies to it). A new one requires an active user, whatever the user's site role.
- Unknown and inactive ids answer the same `404`.
- The submitted `role` is also checked to be a string within `BoardMembership.Role.values`.
- A write that would give the board owner a stored role below `admin` is refused with `400` `board_owner_protected` (#1828).
- A write that would store a role below `admin` for a user whose group membership (nearest ancestor group, `boards/permissions.py` `group_derived_board_role`) already gives them `admin` is refused with `400` `group_admin_role_floor` for every caller (#1942). A request that leaves the stored role unchanged passes.
- A site-admin target added by a caller who is not one gets the silent #1706 floor, which stores at least the role the target's group gives on the board.

**Board member add or role change:** other writers of the same floor.

- Trello import skips a matched user who is already a group admin of the board.
- The JSON member import (`boards/views/import_export.py` `_import_members`) skips anyone whose group-derived role is equal or higher (`boards/tests/test_member_export_import_1441.py` `test_into_a_group_a_row_never_lowers_or_repeats_the_group_role`).
- Board invite redemption already never lowers an inherited role (`boards/invites.py` `_would_create_membership`).
- The MCP tools write no membership rows.
- The Django admin membership form (`boards/admin.py` `BoardMembershipAdminForm.clean`) applies the same floor as a form error on `role`.
- Pinned by `boards/tests/test_board_member_role_floor_1942.py`.

**Board and group member removal:**

- No membership answers the same `404` whatever the id is, and the site-admin refusal is evaluated after that lookup. An inactive user with a membership can be removed.
- The board owner's membership is refused with `400` `board_owner_protected` after the site-admin refusal (#1828), as the group owner's is (Rule 11).
- Accepted exception: the Django admin (`boards/admin.py` `BoardMembershipAdmin`) can still delete or lower the owner's row. The owner keeps admin through `Board.owner`, so only the roster is affected.

**Card assignee (REST):**

- `_get_assignable_member_ids` is the owner, `can_access_all_content` users, and members whose role resolves through the `get_board_role` ladder to a non-viewer role (#1716, #1866).
- Pinned by `boards/tests/test_viewer_assignee.py` (`MemberSetLadderTests`, which also compares both sets with `get_board_role`).

**Checklist item assignee (REST):** it fails closed (empty queryset) when the serializer has no board in context. Pinned by `boards/tests/test_checklist_assign_due_445.py`.

**Dimension plan owner (REST):**

- The pool is the same as the card assignee's, further filtered to `is_active=True`, and fails closed (`none()` queryset) when the serializer has no board in context (#1075).
- A stored owner is kept when the user later loses assignability, as an assignee is.
- Unlike card and checklist assignees, plan owners are not cleared by `clear_viewer_assignees` on a viewer demotion (the command reads `Card.assignee` and `CardChecklist.assignee` only), so a demoted owner stays until the owner is rewritten.
- A `PATCH` without `owner_id` keeps the stored owner without checking it again (#3479). A submitted `owner_id` is always checked, whatever the method, even when it repeats the stored one.
- Pinned by `boards/tests/test_dimension_plans_1922.py` (`DimensionPlanWriteTests`) and `boards/tests/test_dimension_plan_patch_3479.py`.

**Card assignee (MCP):** the username is matched case-insensitively, and anything outside the pool gets the uniform assignee error. Pinned through `update_card` by `mcp_server/tests/test_mcp_crud.py`.

**Board member list:**

- `site_admin_roster_visible` covers all-content rows, and `is_site_admin` on rows with no membership, for site-admin readers only. Then `site_admin_field_visible` also gates `is_site_admin`.
- `has_all_content_access` (#1301) goes on every row when `site_admin_field_visible` or `site_admin_roster_visible` holds.
- The other member-row surfaces (members POST response, `member.*` events, change feed) only ever carry a real membership row.

**Group member list:** `has_all_content_access` (#2075) goes on every row (direct and inherited) for group admin readers only, and the key is absent for other readers.

## Rule 6: Placing a board in a group needs group admin

**Rule.** Every API path that puts a board into a group requires the caller to
be an admin of that group or of an ancestor (or a site admin with all-content
access). The refusal shape differs by surface and is listed per row below.

**Why.** A board placed in a group is visible to its members and administered by
its admins, so the role needed must not depend on which endpoint is used.

| Surface | Entry point | Enforced via | Refusal |
|---|---|---|---|
| Create in group | `groups/views.py` `GroupViewSet.boards` (POST) | `_require_group_admin` | `404` for a group the caller can't see, `403` for a visible group they don't administer |
| Board `group` field | `boards/serializers.py` `BoardSerializer.validate_group` | `_require_group_admin` | One `400` (`{"group": [...]}`) for a missing, invisible or non-administered group |
| Move group | `boards/views/boards.py` `BoardViewSet.move_group` | `resolve_group_for_board_placement` | `404` for a missing, malformed or invisible group, `403` for a visible group they don't administer |
| JSON, CSV and Trello import | `boards/views/import_export.py` `_resolve_import_group` | `resolve_group_for_board_placement` | Same as move group |
| Group import (#2972) | `boards/views/group_bundle.py` `import_group_bundle` | No target can be named: the boards go into the group the same transaction creates for the importer (`GroupViewSet.perform_create`), locked and re-read by `_lock_import_group` before the first board | `400` `invalid_options` for any `group_id` |
| Django admin board form | `boards/admin.py` `BoardAdmin` / `BoardAdminForm` (`fields = "__all__"`, so `group` is editable) | Not covered by this rule | Staff-only surface; see the exception below |

**Leaving a group.** The same standing is needed to take a board out of the
group it is in, to no group or to another one: admin of the group being left or
of an ancestor, or all-content access. Board admin (or board owner) alone is not
enough, and owner standing is not added.

The guard is `groups.views.require_group_admin_to_leave`. It fails closed (an
anonymous caller, a missing user or a group that cannot be read is denied) and
reads the group being left again, from the locked board row where there is one.

| Surface | Entry point | Enforced via | Refusal |
|---|---|---|---|
| Board `group` field (`PATCH`/`PUT`) | `BoardSerializer._check_group_change` (validation, and again under the board lock through `recheck_group_under_lock`) | `require_group_admin_to_leave` | `403` |
| Move group | `BoardViewSet.move_group`, after the board row lock, against the group the locked row names | `require_group_admin_to_leave` | `403` |
| Imports, create in group, board create | Only place a new board; there is no group to leave | Not applicable | |
| Django admin board form | Staff-only, as above | Not covered by this rule | |
| Group delete | The board's group foreign key is set to null by the delete | Not applicable: deleting a group already needs owner plus admin standing on that group (Rule 18), which is stricter than the leave rule | |
| MCP and WebSocket consumers | No writer of `Board.group` | Not applicable | |
| Management commands and seed data | Operator tools, not request paths | Not covered by this rule | |

The group being left is read fresh, not locked, so a demotion that commits after
the check serializes as "leave first, then demotion", consistent with Rule 6's
"fresh read, not a wait" window.

Tests: `boards/tests/test_board_group_field_validation.py`
(`RequireGroupAdminToLeaveAbsentInputTests` builds the guard without its
inputs), `boards/tests/test_group_placement_roles.py`, and the
`GROUP_PLACEMENT_PINS` entries in `accounts/tests/test_auth_entry_points.py`.

Every API surface in the placement table judges the caller's group standing again
inside the write transaction, after taking the group row lock
(`groups.services.lock_group_for_board_placement`), as `PATCH`/`PUT` does
through `BoardSerializer.recheck_group_under_lock`.

- The second check reads the group and the caller's memberships again (`groups.views.require_group_admin_reread` for group board create, move group and the imports; `BoardSerializer._check_group_change` with `reread=True` for board create and `PATCH`/`PUT`).
- So a change to the caller's role or to the group's parent chain that committed since the first check refuses the placement.
- It is a fresh read, not a wait: the placement lock is `FOR KEY SHARE` and a role change or removal takes `FOR NO KEY UPDATE` (`groups/services.py`), which do not conflict.
- What remains is a change that commits after the second check. It serializes as "placement first, then the change", because the change reads nothing the placement writes.
- Closing that would need a share lock on the caller's membership rows, which is deliberately not taken (the same accepted window as `lock_group_for_child_write` in `groups/services.py`).
- `boards/tests/test_group_placement_recheck_under_lock_2115.py` covers each surface.

Exception: the Django admin board form is limited to staff accounts holding the
board model permissions and is a site-operator tool, not a group-scoped API, so
it's intentionally outside the enumeration. The API rows are covered per
surface: create in group by `groups/tests/test_groups.py`
`test_non_admin_cannot_create_board_in_group`, the board `group` field by
`boards/tests/test_board_group_field_validation.py`, and move group and the
imports by `boards/tests/test_group_placement_roles.py`. The entry-point test
(`GroupPlacementEntryPointTests`) checks every API surface in this table; the
Django admin row is the exception named above.

## Rule 7: Board-scoped routes answer 404 to callers with no access

**Rule.** A board-scoped route answers `404 Not Found` to a caller with no access
to the board, the same as for a board that doesn't exist. `403 Forbidden` is
reserved for a caller who can see the board but whose role is below the minimum
for the action.

**Why.** `BoardViewSet.retrieve`, MCP and media already answer `404` to
non-members. A nested route that answered differently would make the status code
depend on whether a board id exists.

| Surface | Entry point | Enforced via |
|---|---|---|
| Nested REST routes (members, cards, columns, swimlanes, labels, custom fields, analytics, export, invites, git lens) | `boards/views/_helpers.py` `get_board_for_user` | Raises `404` when the board is missing or the caller has no role on it; callers raise `403` for an insufficient role afterward |
| Board detail | `boards/views/boards.py` `BoardViewSet.get_queryset` | Queryset scoped to accessible boards (`get_accessible_boards_queryset`; a board is in it exactly when `get_board_role` returns a role), so `retrieve`, update, destroy and `star` answer `404` |
| Media | `boards/views/media.py` `ServeMediaView` | `404` for a non-member |
| Home attention counts (#3186) | `boards/views/boards.py` `BoardViewSet.attention_counts` (`GET /boards/attention-counts/?ids=`) | Requested ids intersected with `get_accessible_boards_queryset` |
| Home's My checks (#3497) | `boards/services/owned_dimension_plans.py` `owned_open_checks` (`GET /cards/dimension-plans/mine/`) | Plans filtered to boards in `get_accessible_boards_queryset` |
| MCP | `mcp_server/tools.py` | `404`-equivalent not-found result for inaccessible boards |
| Cross-board card links (#1104) | `boards/services/card_links.py` `resolve_card_for_user`; `boards/views/cards.py` `CardViewSet.child_detail` | A missing, malformed or inaccessible card id raises the same `NotFound` |

**Home attention counts (#3186):**

- This is not a board-scoped route, so no `404`: a hidden board and a missing one are both simply absent from a `200`.
- There is no status, error or timing difference; counting runs on allowed ids only.
- Tests: `boards/tests/test_home_attention_counts_3186.py` `test_boards_the_caller_cannot_open_are_left_out`.

**Home's My checks (#3497):**

- Not a board-scoped route either: a check you own on a board you cannot open is absent from a `200`, and `count` does not include it.
- Tests: `boards/tests/test_my_checks_3497.py` `MyChecksAccessTests`.

**Cross-board card links (#1104):** link and unlink.

- A card id from a request body that is missing, malformed, or on a board the caller has no role on raises the same `NotFound`, so the link lookup is not an oracle for cards on other boards.
- The parent-side unlink answers the same `404` for a child id not linked to the parent and for a child on a board the caller has no role on, and unlinks nothing.
- Tests: `boards/tests/test_card_parent_links.py` `test_missing_and_inaccessible_parent_ids_answer_identically`, `test_parent_side_unlink_without_child_board_role_is_the_missing_id_404`; `test_card_parent_field_1104.py` `test_every_unlinkable_board_is_the_same_404`.

**Cross-board card links (#1104):** the parent picker.

- `CardViewSet.parent_candidates` (`card_links.resolve_parent_board`) answers one `404` body for a `board` that does not exist, has no role or only a viewer/collaborator role for the caller, is not a parent board, or is the card's own board.
- It resolves the board through the same accessible-board set as `parent-boards/`, and every one of those cases runs the same one lookup and one role batch.

**Cross-board card links (#1104):** Add child and the default child board (#2208) use the same shape.

- `card_links.resolve_child_board` (`CardViewSet.children` POST) answers one identical `404` for a `board_id` that is missing, unopenable, below `member`, not a qualifying child tier, or the card's own board.
- `CardViewSet.child_board_options` (`child-board-options/`) lists only boards the caller can open at `member` or higher and says nothing about the rest.
- Its `unavailable` list (#2719, boards that fail the child-board rule, with a reason; likewise `default-child-board-options/` at `admin`) is filtered by the same role batch, so it never names a board the `boards` list could not (`boards/tests/test_child_board_unavailable_2719.py`).
- The `default_child_board` write refuses an unknown board and a board the caller does not administer with the single message `DEFAULT_CHILD_BOARD_NOT_ALLOWED_MSG`, so the refusal is not an oracle for a board's existence.

**Cross-board card links (#1104):** the Link existing picker (#2209).

- `CardViewSet.child_candidates` (`card_links.resolve_link_child_board`) answers one `404` body for a `board` that does not exist, has no role or only a viewer/collaborator role for the caller, is a parent tier board, is the card's own board, or is not the board the parent's children are already on.
- It runs the same lookup and role batch for each.
- Tests: `boards/tests/test_default_child_board_2208.py`; `boards/tests/test_children_view_2209.py` `ChildCandidateTests.test_every_board_refusal_is_one_404`.

**Cross-board card links (#1104):** the History parent filter (#2209, #2499).

- `BoardAnalyticsMixin.movements` `parent_id` (`boards/views/analytics.py`) answers a `parent_id` that is missing, or whose card is on a board the caller cannot open, with the same empty page as a parent with no children on this board.
- So the param never confirms that a hidden parent exists or has children here.
- Tests: `boards/tests/test_movements_parent_filter_2209.py`.

**Cross-board card links (#1104):** the analytics parent filter (#2754).

- It is `parent_id` on every `metrics/*` endpoint and on the heatmap's `analytics/`, both validated by `FlowMetricsQuerySerializer.validate_parent_id`; `AnalyticsFilterQuerySerializer` reuses that validator rather than adding a second check.
- A `parent_id` that is missing, hidden (with or without children on this board), not a parent, or a parent whose children are on another board gets one fixed `400` body, `parent_id: Not a parent on this board.`, which never echoes the id.
- The check is membership in the same visible-parent set (`flow_grouping.visible_parents`) that `metrics/parents/` lists, so its order cannot make it an oracle.
- A visible parent with no cards in the range answers `200`.
- Tests: `boards/tests/test_flow_parent_breakdown_2754.py` `ParentFilterTests.test_every_bad_parent_id_is_one_body`, `HeatmapParentFilterTests.test_every_bad_parent_id_is_the_one_body_and_never_names_a_hidden_parent`.

**Cross-board card links (#1104):** two tiers are per card since #2446.

- Turning a board's "can have children" setting off no longer requires it to have no parent links, so the board flag alone no longer says which cards are parents.
- `card_links.card_can_have_children` is the per-card rule (true on a flag-on board; on a flag-off board only for a card that already has a child link).
- The link write and Add child (`_check_link_rules_under_lock`, under the card locks they already take), the Add child chooser (`child_board_options_for_viewer`) and the Link existing picker (`child_candidates_for_viewer`) ask it instead of the board flag.
- A card with children is never offered or accepted as a child (`child_is_parent`), and a same-board link is refused (`link_not_allowed`).
- Every 404 shape above is unchanged, so a leftover parent widens no read.
- The REST and Django admin flips both go through `check_flag_flip`, which no longer refuses the off flip.
- A new child-write or picker path that reads `cards_can_have_children` instead of `card_can_have_children` is a violation.
- Tests: `boards/tests/test_leftover_parents_2446.py`.

## Rule 8: Per-recipient event fields are gated on every broadcast and replay surface

**Rule.** A board event is fanned out to every subscriber and stored once in the
change feed. The events and fields listed here are filtered per recipient on
each surface that delivers them:

- per-user events (`boards/permissions.py` `PER_USER_EVENTS`: `board.star_changed`,
  `saved_filter.created`, `saved_filter.deleted`; plus `group.star_changed` on the
  group channel) reach only the user named in `data.user_id`
  (`per_user_event_visible`). Writers persist them with `actor_id` set to that
  user, which is what the feed filters on;
- `is_moderator` on `member.added` / `member.updated` is shown to admin and
  site_admin recipients, and to any recipient on their own row
  (`moderator_field_visible`);
- `is_site_admin` on the same events, and `invite` on `member.added`, are shown
  to admin and site_admin recipients only (`site_admin_field_visible`,
  `invite_field_visible`);
- the thresholds of an admin-only swimlane field on the four
  `swimlane_custom_field.*` events that carry definitions are shown to admin and
  site_admin recipients only (Rule 28);
- `is_starred` (`ACTOR_SCOPED_FIELDS`) on `board.created`, `board.updated`,
  `group.created` and `group.updated` (`ACTOR_SCOPED_FIELD_EVENTS`) is the acting
  user's own value and is shown only to that user (`without_actor_scoped_fields`);
  "Where `is_starred` gets its actor" below has the detail;
- admin-only board fields (`ADMIN_ONLY_BOARD_FIELDS`) are dropped for every
  recipient (`without_admin_only_board_fields`);
- admin-only events (`boards/permissions.py` `ADMIN_ONLY_EVENTS`:
  `share_link.updated`, #1967) reach admin and site_admin recipients only
  (`admin_only_event_visible`):

    - The whole frame or row is withheld, not a field.
    - Their payloads use key names outside `ADMIN_ONLY_BOARD_FIELDS`, so that drop stays unconditional, and never carry the share token or the enabler.
    - `share_link.updated` rows are recorded with no actor;

- the `board.updated` that records a share link's enable, rotate, revoke or
  server-side clear is recorded with no actor (see "Share-link state events"
  below);
- the cross-board link events `card.children_changed`,
  `card.children_bulk_changed` (since #2500) and `card.parent_changed` (#1104)
  carry ids only (see "Cross-board link events" below);
- card-link lock order (recorded here beside the link-event residual, since
  both concern the same writes; see "Card-link lock order" below);
- admin-only swimlane custom field values are never in a broadcast payload, and
  change-feed swimlane rows are re-filtered at read time against the board's
  current shareable definitions:

    - `GET /boards/{id}/metrics/swimlanes/` hands out swimlane field values as each lane's `group`, so an admin-only field is not a valid `group_by_field_id` for a reader below admin.
    - admin and site_admin may group by it; anyone else gets the same `400` as for a missing field;

- an inherited health status's setter and note, `health_status_source.changed_by`
  and `.note` (#2250), are sent only to a reader the server authorized (see
  "Inherited health status detail" below).

**Where `is_starred` gets its actor:**

- The actor comes from the `actor_id` the broadcast helpers put on the channel-layer message beside the envelope (never on the wire), or from the feed row's `actor_id`.
- Writers of these events pass it, the Django-admin board writes and group ownership transfer included (there the value is a constant `false`, since no request context exists).
- The exception is the `board.updated` of a share link's enable, rotate, revoke or server-side clear, which has no actor (below).
- A frame or row without an actor omits the field for everyone.

**Share-link state events:**

- The routes are the share action, `_clear_lapsed` on every route that reaches it, and the deleted-enabler receiver.
- `boards/services/share_links.py` `record_share_state_board_updated` is the one writer for these rows.
- `actor_id` and `actor` are null on its feed row and in its webhook delivery, its channel-layer message has no `actor_id`, and `is_starred` is left out of the stored payload.
- A change to a board's group or owner that clears a link also records its own ordinary `board.updated`, which keeps its actor.
- Accepted residual (#2091, accepted-by @kellyhair, expires 2027-01-31): a limited residual is accepted with no code change and is to be re-decided or closed by that date.

**Cross-board link events:** what they carry.

- `card.children_changed` and `card.children_bulk_changed` go to the parent's board, `card.parent_changed` to the child's board.
- They carry ids only (`parent_id`, `parent_ids`, `card_ids`, and `reload` above the cap, #2416, #2500), so there is nothing in them to filter per field.
- Since #2443 they also carry `siblings: true` on a child-board frame listing the live children of one parent, all on that board, never the parent's id.
- The child's own card events are never fanned out to the parent's board.
- Every other detail of the other board is read over REST, through `boards/services/card_links.py` `children_for_viewer` and, for the card-face progress chip, `rollups_for_viewer` (#2210).
- Those resolve the reader's role on the child board on every request and return a count only when it resolves to none.
- The rollup (`Card.children_rollup`) is opt-in per read like `parent` and is never in a frame, feed row, webhook or `PublicBoardSerializer`.

**Cross-board link events:** the `siblings: true` frame.

- It is the one exception to "every subscriber of the receiving board": it groups card ids by their shared parent, which is the parent's information, so it is **gated per recipient** to subscribers who can open the PARENT's board.
- `card_links._announce_siblings` passes the parent's board id as `audience_board_id` beside the envelope, never on the wire.
- `BoardConsumer.board_event` forwards the frame only when `consumers.audience_role` resolves a role there, dropping it when the audience is absent or the check fails (`boards.permissions.audience_gate`).
- The resolved role, allow or deny, is cached per socket and per audience board for at most the socket's access re-check window (5 s plus up to 2 s of jitter).
- The cache is emptied whenever that re-check re-resolves, including the forced self-subject refresh; the lookup reuses the live user row the re-check loaded.
- A lost or newly granted parent role therefore takes effect within the same bound as the subscriber's own access, never later; a failed check is never cached (#2449).
- It is broadcast only, never written to the change feed, so no feed reader or webhook of the child board receives it.
- A reader who cannot open the parent sees a hidden parent with no sibling counts, so it has nothing to refresh. The frame is therefore not part of the residual below.
- Tests: `boards/tests/test_child_link_service_2449.py` `SiblingFrameAudienceTests`, `SiblingFrameAudienceCacheTests`; fan-out pin `boards/tests/test_query_counts.py` `WsAudienceRoleQueryCountTests`.

**Cross-board link events:** accepted residual (#2383).

- Owner sign-off 2026-11-17, epic #2206 decision H. The progress rollup that consumes both pings now exists server-side and in the card-face UI (#2210), and the residual stays accepted as recorded: the ping is how the UI knows to re-read, so it is the design, not a gap.
- Expires 2027-05-31; #2500 owns that re-decision and tracks the remaining unpinged triggers.
- The *timing* of these pings reaches every subscriber, change-feed reader and webhook of the receiving board, including readers who cannot open the other board.
- So a parent-board reader learns when a parent's children changed, and a child-board reader learns when a card's parent link changed, or when its parent was renamed, moved between columns or lanes, archived or restored.

What a parent-board reader can learn the timing of:

- Since #2210, also when a child moved between columns, was archived or restored, was blocked or unblocked, or gained or lost an open `blocks` relation, among them by its blocker being archived, restored or deleted.
- Since #2500, also when a Django-admin card edit changes a child's column or archived state, from `CardAdmin.save_model`.
- Since #2500, also, as one bounded `card.children_bulk_changed` per parent board from `card_links.announce_columns_children_changed`, when a child-board column's `is_done` is toggled or the first column changes or is deleted, from the REST column update, reorder and delete and the Django-admin `ColumnAdmin` save and delete.
- Since #2654, also when a live child's title or assignee changes, from `update_card`, `CardAdmin.save_model` and the `clear_viewer_assignees` command via `card_links.announce_child_shown_changed`.
- Since #2654, also, as one `card.children_bulk_changed {"parent_ids": []}` per parent board from `card_links.announce_child_board_shown_changed`, when a child board's name or WIP enforcement, or a column's name, color, WIP limit, `is_done`, existence or order, changes. So since #2654 the residual also covers the timing of these routine edits, not only rollup-changing writes, still with no content.
- Since #2850 and #2851 the same `card.children_changed` ping also goes out on a child's lane-only move or same-column reorder (`move_card`) and on deleting a user who is the assignee of live children (`card_links.announce_deleted_assignee_children`, a `pre_delete` receiver).
- Since #2849, `card_links.announce_child_board_counts_changed` sends `card.children_bulk_changed {"parent_ids": [], "recheck_after_s": N}` on any card create, column move, archive, restore or delete on a child board, at most once per child board per window. So the residual now includes the coarse timing (one bit per window) of any card write on a child board, still with no count, id or content.

**Cross-board link events:** parent writes and the child's `parent` field.

- `card.parent_changed` is also sent for parent writes, from `card_links.announce_parent_changed` in `update_card`, the move, `archive_card`, `unarchive_card` and `CardAdmin.save_model`.
- It is sent once per child board for a board, column or lane rename (`announce_parent_container_renamed`, #2416), from the REST updates and, since #2500, the Django-admin `BoardAdmin`, `ColumnAdmin` and `SwimlaneAdmin` saves alike.
- The child's own `parent` field (REST only) is resolved by `card_links.parents_for_viewer`, per request, and is `{"hidden": true}` with no other key when the reader has no role on the parent's board.
- It is omitted from every frame, feed row and webhook (`CardParentField` raises `SkipField` without `CARD_PARENTS_CONTEXT_KEY`, which only `/full/`, the card list, retrieve and `archived` set; `boards/tests/test_card_parent_field_1104.py`, `test_absent_input_guards_1075.py` `CardParentAbsentInputTests`).
- The residual is to be re-decided (gated per recipient, or closed) by its 2027-05-31 expiry under #2500, which owns the re-decision and tracks the remaining unpinged triggers.

**Cross-board link events:** the threat model's other three controls for these links are built (#2383).

- The four link writes (link, Add child, both unlinks) have their own per-user throttle scope, `card_link_write` (`boards/views/cards.py` `CardLinkWriteThrottle`, `boards/tests/test_card_link_hardening_2383.py`).
- The children read has a query-count case at the 100-child cap (`boards/tests/test_query_counts.py` `CardChildrenQueryCountTests`). The server-side rollup (`rollups_for_viewer`) exists now, and its cost is pinned by a query-count test in `boards/tests/test_card_children_rollup_2210.py`, while the perf-bench case is covered by !2006 / #2454.
- The MCP/export parity test pins Rule 10 (`boards/tests/test_card_link_transport_parity.py`).

**Card-link lock order:**

- The link writes take "both boards, then both cards, in pk order" (`boards/services/card_links.py` `_lock_endpoints`).
- Since #2383 the single-card paths that touch a link peer take the card and its peers in that pk order before their own card lock (`card_links.lock_card_and_link_peers`).
- Those paths are the REST card delete (`boards/services/cards.py` `delete_card`), the Django-admin card delete (`CardAdmin.delete_model`) and the Django-admin move of a card to another board, which unlinks it (`CardAdminForm.clean` and `CardAdmin._lock_cell_entry`).
- Tests: `boards/tests/test_card_link_hardening_2383.py` `LinkPeerLockOrderTests` (PostgreSQL only), which fail with the helper removed.
- Since #2409 every container delete takes its cards **and their link peers** in the one pk-ordered card statement of `services/cards.py` `lock_cards_for_cascade`, before `announce_cards_removal` inserts each peer's history row. Container deletes are the REST column, swimlane and board destroys, the Django-admin column, swimlane, board, user and bulk card deletes, and the seed `--wipe` through `delete_boards_locked`.
- Both lock takers read the peer set unlocked (`card_links.link_peer_pks`) and re-read it under the lock. A link committed in between is a mismatch, rolled back to a savepoint and retried.
- A set that keeps changing ends in a `409` (`container_changed`, or `links_changed` from the single-card helper) with nothing written.
- The single-card helper now locks the card itself even with no links, so no link can name it before the caller's own lock.
- Tests: `boards/tests/test_container_delete_link_peer_lock_2409.py` (PostgreSQL only), which fail with the change reverted. The #2409 lock-order residual is closed.

**Inherited health status detail:**

- The two fields are opt-in per serializer: they are filled only when the serializer context carries `HEALTH_SOURCE_DETAIL: True` (`groups/serializers.py`; the check is `is True`, so an empty context withholds, per #1075) and the requesting user has full access to the source group (`health_source_detail`).
- Both keys are always present and null otherwise.
- REST single-board reads (board retrieve, the caller's own PATCH/PUT response, and `/full/` in `boards/views/boards.py`) may carry the detail.
- REST lists (boards, groups, the group tree) and the dashboard never set the marker, so both are null.
- The WebSocket `board.updated` payload and change-feed replay are built without the marker, so both are always null.
- MCP is null, as it builds its payload by hand and hard-codes `None` for both keys (`mcp_server/tools.py`).
- Board export carries no health source at all.
- A new surface that serializes a board and wants the detail has to set the marker itself; none gets it by default.
- Tests: `boards/tests/test_health_source_detail_2250.py`.

An unknown recipient role or identity hides the field or the event.

**Why.** The writer has no recipient to filter for, and the change feed replays
stored payloads, so the gate has to run where the recipient is known. A gate on
one surface only leaves the same field readable through another.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board WebSocket | `boards/consumers.py` `BoardConsumer.board_event` | Per-user, admin-only and audience drops, then per-field stripping |
| Group WebSocket | `groups/consumers.py` `GroupConsumer.group_event` | Per-user drop, then `without_actor_scoped_fields` |
| Change feed | `boards/views/boards.py` `BoardViewSet.events`; `boards/services/feed.py` `feed_queryset`; `boards/serializers.py` `BoardEventSerializer.to_representation` | Row exclusions in the query, per-field stripping in the serializer |
| Snapshot cursor | `boards/views/boards.py` `BoardViewSet.full`; `boards/serializers.py` `BoardFullSerializer.get_event_cursor` | `event_cursor` is `reader_position` for the caller's role and id |
| Broadcast and persist (write time) | `boards/broadcast.py` `broadcast_board_event`, `record_board_event`, `persist_board_event`; `groups/broadcast.py` `broadcast_group_event` | `without_admin_only_board_fields`; `without_viewer_specific_group_fields` on every group event (drops `can_place_boards`, #1692); swimlane payloads built from the public `SwimlaneSerializer`; `actor_id` carried on the channel-layer message for the consumers' `without_actor_scoped_fields` |
| REST board and members | `boards/serializers.py` `BoardFullSerializer.get_members`, `get_swimlanes`; `BoardMembershipSerializer.to_representation` | `moderator_field_visible`, `site_admin_field_visible`, `SwimlaneAdminSerializer` |
| REST flow metrics | `boards/views/analytics.py` `SwimlaneComparisonQuerySerializer.validate_group_by_field_id` (`metrics/swimlanes/`) | The field lookup drops `is_admin_only` definitions below `ADMIN` |
| Board export | `boards/views/import_export.py` `BoardImportExportMixin.export` | Admin-only swimlane definitions and their values are included for admin exporters only |
| Group export (#2972) | `boards/views/group_bundle.py` `export_group_bundle` | Each board goes through the same `_json_export_document` with the caller's role on that board, so a caller who administers one board and not another gets admin-only data for the first only |
| Outbound webhooks | `webhooks/dispatch.py` `_deliver` | `feed_queryset` and `serialize_feed_rows` at the fixed reader `role="viewer", reader_id=None` |

**Board WebSocket:** in this order.

1. Per-user drop (`per_user_event_visible`).
2. After the access re-check, the admin-only event drop (`admin_only_event_visible` on `ADMIN_ONLY_EVENTS`).
3. The second-board audience drop (`audience_gate` against the message's `audience_board_id`).
4. `moderator_field_visible`, `site_admin_field_visible`, `invite_field_visible` on `MODERATOR_BEARING_EVENTS`, using the subscriber's re-resolved role.
5. `without_actor_scoped_fields` against the message's `actor_id`.

- The audience is resolved by `consumers.audience_role` on the live user row of the current access window, cached per socket and audience board for at most that window, and emptied at every access re-resolve (#2449).
- The `card.parent_changed` `siblings: true` frame is always gated and is dropped when the audience is absent or the check fails (#2443). It is never persisted, so the change feed has no row of it.

**Group WebSocket:**

- The per-user drop is over `GROUP_PER_USER_EVENTS` (derived from `PER_USER_EVENTS`).
- There's no `is_moderator`, `is_site_admin` or `invite` strip on this surface: the group channel's `member.added` carries a `GroupMembershipSerializer` row, which has none of those fields.

**Change feed:** rows and cursors.

- The view excludes other users' `PER_USER_EVENTS` rows, and `ADMIN_ONLY_EVENTS` rows for a reader below admin (`admin_only_event_visible`), in the page query.
- Every answer about a cursor goes through that same rule (`_hidden_from`); the functions are `_events_cursor_expired`, `prune_marks`, `cursor_row_visible` and `reader_resume_cursor`.
- The `410` retention check reads the per-type prune record through it, so a per-type mark expires a cursor only for a pruned row the reader could have seen, while type-blind records (`BoardEventPruneMark`) still count.
- The check that a cursor is one of the board's rows reads `feed_queryset` (`cursor_row_visible`), so an id the reader is not shown is answered as an id not on the board.
- The `410`'s `next_cursor` is `reader_resume_cursor` (the newest row the reader may see, or its visible prune mark), never the board-wide `resume_cursor`, so every cursor the feed hands a reader is a position that reader may see.
- It resumes without a `410` unless a later prune removes an event after it that the reader could have read, or the reader's role changes. Either costs one re-sync, never a skipped event (#2126).

**Change feed:** accepted residual and stripping.

- The visible mark includes the type-blind record (`BoardEventPruneMark.unrecorded_floor`, one below the lowest id of a board's first recorded prune, and the legacy `max_pruned_id` written only by #2058 main builds), which counts for every reader.
- So where every row pruned so far is of a type the reader is not shown and nothing newer is visible, the `410`'s `next_cursor` and the `410` boundary sit at that position.
- The value names no existing row, an id the reader is not shown and an off-board id still get the same answer, and the boundary is the same whether or not `next_cursor` is returned.
- The serializer applies the three member-field helpers with the reader's role, `without_admin_only_board_fields`, `without_actor_scoped_fields` against the row's `actor_id`, and the swimlane re-filter (`shareable_swimlane_field_ids`).
- `group.created` / `group.updated` aren't persisted, so the feed has no group rows.

**Snapshot cursor:**

- `/full/`'s `event_cursor` (#2089) is never `feed_horizon` or `resume_cursor`, whose board-wide id can be a row the reader is not shown.
- It is computed after the access check, and is `null` when the horizon is unknown, when the role changed before the board was read, and when the serializer is built without it.
- Accepted residual: a `null` cursor and the feed's `held_back: true` say that some write on the board was committing at that instant, possibly one the reader is not shown, with no id, type or actor.
- Pinned by `boards/tests/test_full_event_cursor_2089.py`.

**REST board and members:**

- On `/full/`, `site_admin_roster_visible` also applies (Rule 5). `SwimlaneAdminSerializer` is for admin and site_admin only.
- `BoardMembershipSerializer` strips both flags when no role can be resolved (#1075).
- The two `member.*` payload writers that want the unfiltered row (`boards/invites.py` `redeem`, `boards/admin.py` `BoardMembershipAdmin._payload`) opt in with `BROADCAST_PAYLOAD_CONTEXT_KEY`, and the consumer and feed rows above filter it.
- Pinned by `boards/tests/test_absent_input_guards_1075.py`.

**REST board and members:** a card's `parent` and a parent's `children_rollup`.

- A card's `parent` (#1104) is resolved per request by `card_links.parents_for_viewer`, for the reader the view names with `CARD_PARENTS_CONTEXT_KEY`.
- `CardParentField` raises `SkipField` when that key is absent, so the field is omitted from every WebSocket frame, feed row and webhook payload, and from the public share-link serializers (`boards/tests/test_card_parent_field_1104.py`, `boards/tests/test_card_link_transport_parity.py`).
- A parent's `children_rollup` (#2210) is the same shape: `CardChildrenRollupField` raises `SkipField` without `CARD_CHILDREN_ROLLUP_CONTEXT_KEY`.
- Only `/full/` and the card list and retrieve set that key, on a parent-tier board (not `archived`, the write responses, a frame, a feed row, a webhook or the share-link serializers).
- It is computed per reader by `card_links.rollups_for_viewer`, and the `card.children_changed` and `card.parent_changed` pings that tell the client to re-read it carry ids only (`boards/tests/test_card_children_rollup_2210.py` `RollupAbsentSurfaceTests`, `RollupReadTests`).

**REST flow metrics:**

- The lookup keeps them only when the request's role is `ADMIN` or `SITE_ADMIN`.
- A dropped field answers the same `400` as a field that does not exist, so the answer does not reveal it.
- Pinned by `boards/tests/test_flow_metrics.py` `SwimlaneComparisonTests` (`test_admin_only_field_cannot_be_grouped_by_non_admins`, `test_site_admin_may_group_by_an_admin_only_field`).

**Outbound webhooks:** delivery.

- It reads through `boards/services/feed.py` `feed_queryset` (row exclusions) and `serialize_feed_rows` (`BoardEventSerializer`, per-field stripping), the same two functions as the change feed.
- The reader is never the owner's role: no per-user row, no admin-only row, and every per-recipient field stripped.
- `cursor_expired` reads the prune record (`prune_marks`) as that same reader.
- `event_types` cannot name a per-user or admin-only type (`webhooks/models.py` `SUBSCRIBABLE_EVENT_TYPES`).
- Pinned by `webhooks/tests/test_dispatch.py` `RedactionParityTests` (#863).

**Outbound webhooks:** the reported cursor.

- The cursor returned to an admin (`last_delivered_event_id`, on every read, create and `reenable` response) is derived from the subscription's reader-scoped position, not the stored board-wide `cursor`.
- `webhooks/dispatch.py` `reported_cursor` (and `with_reported_cursor` for the list, one query) calls `boards/services/feed.py` `reader_position` at that same reader.
- That is the highest row or visible per-type prune mark at or below the stored value that `role="viewer", reader_id=None` may see, which every board admin's feed also shows, or the type-blind `max_pruned_id` at or below it, the same accepted residual as the change feed's `410` `next_cursor` (`unrecorded_floor` is not counted).
- The stored `cursor` (`latest_event_id` start point, tail advance) stays board-wide because it drives delivery, and nothing reads the reported value back, so deliveries are unchanged.
- Pinned by `webhooks/tests/test_api.py` and `webhooks/tests/test_dispatch.py` `ReportedCursorTests`, and `boards/tests/test_board_events.py` `ReaderPositionTests` (#2135).

Coverage:

- `boards/tests/test_event_payload_scoping.py`: per-user events on both channels and the feed, `invite`, swimlane re-filtering, and a check that every `*star_changed` and `saved_filter.*` event is in the per-user sets.
- `boards/tests/test_share_link_updated_event.py`: `share_link.updated` from every share-link writer, per recipient role on the socket and in the feed, and the payload never carrying the token.
- `boards/tests/test_share_state_event_actor.py`: the share-state `board.updated` has no actor on every writer, in the feed and on the socket.
- `boards/tests/test_actor_scoped_event_fields.py`: `is_starred` per recipient on both channels for each write path, and in the feed for every reader role.
- `boards/tests/test_card_parent_links.py` `LinkEventScopingTests`: the two link events are ids only on both boards, the fixed webhook reader sees no text from the other board, and a child card's events never reach the parent's board.
- `boards/tests/test_board_events.py` `ReadSideStrippingTests`, including the shared-helper identity check.
- `boards/tests/test_share_link.py` `ShareLinkActiveFieldTests`: `share_link_active` is in `ADMIN_ONLY_BOARD_FIELDS` and null below admin on `/full/`.
- `boards/tests/test_consumer_role_refresh.py` and `boards/tests/test_member_site_admin_flag.py`.

## Rule 9: Role writers validate against the model enum, and role readers fail closed

**Rule.** Every code path that stores a board or group role validates the
request-supplied value against the model's role enum (`Role.values`) before the
write, and rejects a non-string or out-of-set value. Every helper that resolves a
role from a stored row treats a value outside the enum as no role, not as a
role: `choices` isn't enforced on save, so the stored string can't be trusted
to be a member of the enum.

**Why.** Role comparisons treat an unknown string as meaningful (a ladder that
ranks known roles can rank an unknown one anywhere). Validation at the writer
keeps bad values out; the fail-closed reader bounds the damage of one that
arrives by any other route, any non-API write.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board member add or role change (REST) | `boards/views/boards.py` `BoardViewSet.members` | The submitted `role` must be a string within `BoardMembership.Role.values`, else `400`, before any row is written |
| Board member import (JSON import, `import_members` only) | `boards/views/import_export.py` `_imported_member_entries`, `_import_members` | An out-of-enum file role is skipped and counted, never written; accepted roles are capped at `member` |
| Group member role change (REST) | `groups/views.py` `GroupViewSet.update_member` (PATCH), writing through `groups/services.py` `set_member_role` | The submitted `role` must be within `GroupMembership.Role.values`, else `400`; `set_member_role`, the single writer of an existing group membership's role (#3036), repeats the check and raises on an out-of-enum value |
| Board invite links, link and email (REST) | `boards/serializers.py` `BoardInviteLinkCreateSerializer`, `BoardInviteLinkEmailSerializer`; `boards/models.py` `BoardInviteLink.generate` | A `ChoiceField` limited to the roles an invite may grant; `generate` repeats the check against `GRANTABLE_ROLES` (a subset of `Role.values`) |
| Group invite links, link and email (REST) | `groups/serializers.py` `GroupInviteLinkCreateSerializer`, `GroupInviteLinkEmailSerializer` | A `ChoiceField` over `GROUP_INVITE_LINK_ROLE_CHOICES` in both serializers |
| Invite redemption at registration | `boards/invites.py` `role_is_grantable`, `_would_create_membership`; `groups/invite_registration.py` `group_link_registration_refusal` | The stored link role must be in the grantable set (`GRANTABLE_ROLES`) or `GroupMembership.Role.values`, else the invite is refused as invalid |
| Group invite preview and redemption (REST) | `groups/views.py` `JoinGroupView.get`, `JoinGroupView.post` | The stored link role must be within `GroupMembership.Role.values`, else `404` |
| Board invite preview, join and grant at confirmation | `boards/views/invites.py` `JoinBoardView.get`, `.post` (both call `boards/invites.py` `unusable_code`); `boards/invites.py` `board_link_registration_refusal` (also the grant in `_grant_reserved_board_invite`) | `unusable_code` and `board_link_registration_refusal` treat a link whose role fails `role_is_grantable` (outside `BoardInviteLink.GRANTABLE_ROLES`) as `revoked` / `invite_invalid`, so nothing is written for it |
| Assignable and notification member sets | `boards/utils.py` `_get_effective_member_ids`, `_get_assignable_member_ids` | Follow the `get_board_role` ladder |
| Board roster on `/full/` | `boards/serializers.py` `BoardFullSerializer.get_members` | Group-inherited roles skip out-of-enum group roles; explicit rows are listed as stored |
| Board export threshold (REST) | `boards/views/import_export.py` `_effective_export_min_role`, `_can_export_at_min_role`; `boards/serializers.py` `BoardSerializer.export_min_role` | A stored value outside `Board.ExportMinRole.choices` is treated as `admin` |
| Board role resolution (all transports) | `boards/permissions.py` `get_board_role`, `get_board_roles` | An out-of-enum stored board role resolves to no access |
| Board list and card query scoping | `boards/views/_helpers.py` `get_accessible_boards_queryset`, `board_access_q`; `groups/views.py` `GroupViewSet.boards` GET, `_descendant_boards_queryset` | An out-of-enum board role admits no board through that membership |
| Group-derived board scoping | `groups/models.py` `get_group_ids_for_board_access` | Only in-enum group memberships contribute groups |
| Group access: REST nested routes, group list and retrieve | `groups/models.py` `user_has_group_access`, `group_access_resolver`, `get_accessible_group_ids` | Only in-enum memberships grant access or list a group |
| Group member roster | `groups/views.py` `GroupViewSet.members` | Out-of-enum inherited rows are skipped; direct rows are listed as stored |
| Group invite preview and join, consumed links | `groups/views.py` `_is_member` | Only an in-enum row counts as membership |
| Card comment, attachment and checklist writes (REST) | `boards/views/cards.py` `CardViewSet` comment, attachment, reference and checklist actions | The role must be in the allow-list `boards/services/cards.py` `ANNOTATION_ROLES` |
| Import user matching pool | `boards/services/trello_import.py` `visible_users` (Rule 5) | Only the importer's own board and group memberships within the enum make their co-members matchable (#1829) |
| Default board choice (REST) | `accounts/serializers.py` `UserSerializer` (`default_board_id`) | The choice is limited to boards where the user holds a membership within `BoardMembership.Role.values`; any other id is a `400` (#1829) |
| WebSocket (board) | `boards/consumers.py` `_lookup_role` | The role comes from `get_board_role`; the consumer accepts no role from a frame |
| WebSocket (group) | `groups/consumers.py` `_user_can_access_group_id`, `GroupConsumer._board_visible` | `user_has_group_access`, and `get_board_roles` for board frames |
| MCP | `mcp_server/tools.py` `_resolve_board` | Roles come from `get_board_role` and `get_board_roles`; no tool writes a membership role |

**Board member import:**

- A `role` outside `BoardMembership.Role.values` is skipped and counted.
- An accepted role is capped at `member` (an `admin` in the file imports as `member`), and only users in the importer's matching pool are added (#1441).
- Pinned by `boards/tests/test_member_export_import_1441.py` `test_hostile_file_is_matched_only_within_the_pool` and `test_round_trip_restores_pool_members_with_admin_capped`.

**Group invite links:**

- The choices are every role but `admin` (Rule 13), for a shareable link and for an emailed invite (#2006).
- `GroupInviteLink.generate` repeats the check against `GroupMembership.Role.values` (#2015).
- `role_refusal` is the one predicate the preview, join, registration and `status` share.

**Group invite preview and redemption (REST):**

- The role must also not be `admin` (Rule 13). The refusal is the same `404` as a revoked link (preview and join), before any membership is written or the invite consumed.
- It matches `group_link_registration_refusal` (#2015). Pinned by `groups/tests/test_join_group_role_validation_2015.py`.

**Assignable and notification member sets:**

- An explicit row is judged by that row alone, so a row outside `BoardMembership.Role.values` grants nothing and group membership doesn't re-admit it.
- A group role outside `GroupMembership.Role.values` is skipped and the nearest ancestor group decides.
- Pinned by `boards/tests/test_viewer_assignee.py` `MemberSetLadderTests` (#1866).

**Board roster on `/full/`:**

- Group-inherited roles use the same nearest-ancestor rule.
- Explicit rows are listed as stored, including out-of-enum ones, so admins can see and remove them. Those display differences are tracked in #1905.
- Pinned by `FullRosterLadderTests`.

**Board export threshold (REST):**

- `_can_export_at_min_role` is also used by the movement export in `boards/views/analytics.py`.
- The serializer field is a `ChoiceField` over `Board.ExportMinRole.choices`. The model field declares the same `choices`, so the admin form enforces them too, and migration 0086 maps any stored out-of-set value to `admin`.
- MCP has no export action.
- A stored `export_min_role` outside that set is treated as `admin` (owners and site admins still pass), not as `viewer`.
- Pinned by `boards/tests/test_export_controls.py` `ExportMinRoleUnrecognizedValueTests` (#1725).

**Board role resolution (all transports):**

- A stored board membership role outside `BoardMembership.Role.values` resolves to no access.
- A stored group role outside `GroupMembership.Role.values` is skipped in the ancestor walk (`_nearest_ancestor_role`).
- The moderator flag is honored only on a stored `member` or `admin` role (`boards/permissions.py` `can_modify_others_content`).
- A flag on a collaborator or viewer row is ignored, and the members endpoint (not the Django admin) clears it when that row is promoted to member or admin unless the request sets `is_moderator` (#1944).

**Board list and card query scoping:**

- `_descendant_boards_queryset` serves `descendant_boards` and `descendant_boards_paged`.
- As in `get_board_role`, such a membership isn't overridden by group membership. The board owner is admitted regardless.

**Group-derived board scoping:** `_access_memberships`, shared with the group access predicates below, keeps only roles within `GroupMembership.Role.values`.

**Group access (REST):**

- `user_has_group_access` is behind `groups/views.py` `_require_group_member`; `group_access_resolver` gives `navigation_only`; `get_accessible_group_ids` serves `GroupViewSet.get_queryset` and `resolve_group_for_board_placement`.
- Only memberships whose stored role is within `GroupMembership.Role.values` grant access or list a group (`_access_memberships`), so a row outside the enum grants no group route, list entry or channel, as it grants no board role.
- Group ownership alone isn't a rung: the owner holds a direct admin row (Rule 11) (#1829).
- Pinned by `groups/tests/test_group_role_fail_closed_1829.py`.

**Group member roster:**

- An inherited row whose stored role is outside the enum is skipped, and the nearest ancestor row within the enum is listed instead.
- Direct rows are listed as stored, including out-of-enum ones, so admins can see and remove them (#1829).

**Group invite preview and join, consumed links:** a member of the group may follow a consumed link of theirs without the creator check. Only a row within `GroupMembership.Role.values` counts as membership (#1829).

**Card comment, attachment and checklist writes (REST):**

- The actions are `CardViewSet.comments`, `delete_comment`, `edit_comment` (#3136), `attachments`, `delete_attachment`, `patch_attachment`, `references`, `reference_detail`, `checklist`, `checklist_item` and `checklist_reorder`.
- The allow-list is collaborator, member, admin and site admin. It is not merely other than viewer, so a role added later gets no write access until listed (#1829, as #875 did for `set_collapsed`).

**WebSocket (group), Rule 9:**

- `user_has_group_access` ignores a membership outside the enum.
- `board.created` and `board.updated` frames are forwarded only when `get_board_roles` resolves a role on that board for the subscriber, so an explicit board row outside the enum withholds them as on the board channel (#1829).
- The verdict is resolved over a batch of up to 200 of the group's boards, and the cache is still cleared at the access re-check.
- The consumer accepts no role from a frame.

Coverage:

- `boards/tests/test_members_role_validation.py`: writer rejection, stored out-of-enum board and group roles, bulk resolver, moderator flag.
- `boards/tests/test_moderator_flag_role_gate_1944.py`: a flagged collaborator or viewer cannot delete others' comments, attachments or checklist items; the promote path clears a stale flag, an explicit flag on promotion and an unchanged moderator member are kept.
- `groups/tests/test_groups.py`: `test_invalid_role_returns_400`, `test_all_valid_roles_are_accepted`, `test_invalid_invite_link_role_returns_400`.
- `boards/tests/test_group_derived_board_access.py` `StoredRoleTests`: board list, retrieve and card query.
- `groups/tests/test_group_role_fail_closed_1829.py`: group predicates, REST routes, list, roster, group WebSocket handshake and board frames.
- `boards/tests/test_card_annotation_roles_1829.py`: comment, attachment and checklist allow-list.
- `boards/tests/test_card_references.py` and `boards/tests/test_card_attachments.py`: link and file writes, #2890.
- `boards/tests/test_import_user_scope.py` `test_rows_with_an_unrecognized_role_do_not_widen_the_pool`.

Readers that still count a group membership outside the enum, accepted as
display or availability effects that grant nothing: the group `member_count`
(`groups/counts.py` `annotate_group_counts`, which counts the direct rows the
roster lists), and an invite join (`groups/views.py` `JoinGroupView.post`,
`groups/invite_registration.py`), whose `get_or_create` keeps such an existing
row instead of replacing it, so the user stays without access.

The group `member_preview` (`groups/serializers.py` `GroupSerializer.get_member_preview`,
`groups/counts.py` `prefetch_member_preview`) also reads direct membership rows
outside the enum, for group avatar previews (Home no longer draws them since #3029): at most five per group, the
public user shape only, blanked for a navigation-only group and when the
context carries neither `group_access` nor a request.

## Rule 10: A second transport is no broader than REST for the same role

**Rule.** Where a feature reaches the same data over a second transport
(WebSocket, MCP, change feed, export), its access predicate and its output
field set for a given role are no broader than the REST ones for that role.

The predicate is shared code where possible (one function called by every
transport) and the output is either built from the REST serializer or from an
explicit allow-list pinned by a test to the REST field set. A field REST omits
for a role is omitted on every other transport for that role.

**Why.** Hand-written shapes and copied predicates drift: a field added to one
serializer, or a rule tightened on one endpoint, doesn't reach a copy. A deny
list on the second transport fails open on the next field added; an allow-list
fails closed.

| Surface | Entry point | Enforced via |
|---|---|---|
| WebSocket (group) | `groups/consumers.py` `_user_can_access_group_id`, `GroupConsumer._board_visible` | `groups/models.py` `user_has_group_access`, and `get_board_roles` for board frames |
| WebSocket (board) | `boards/consumers.py` `BoardConsumer`, `_lookup_role` | Role from `boards/permissions.py` `get_board_role`, the helper REST uses |
| MCP (access) | `mcp_server/tools.py` `_resolve_board`, `list_boards` | `get_board_role`, `get_board_roles` and `get_accessible_boards_queryset` |
| MCP (output) | `mcp_server/tools.py` `board_snapshot`, `_serialize_user`, `_swimlanes_payload`, `_serialize_card` | Explicit allow-list shapes, not `BoardFullSerializer` |
| Change feed and board export | `boards/serializers.py` `BoardEventSerializer.to_representation`; `boards/views/import_export.py` `BoardImportExportMixin.export` | Rule 8 rows: per-reader field gating with the reader's role |
| Cross-board card links: children read (#1104) | `boards/services/card_links.py` `children_for_viewer` | Role on the child board resolved by `get_board_roles` on every call |
| Cross-board card links on MCP and export (#1104) | `mcp_server/tools.py` `_serialize_card`; `boards/views/import_export.py` | Links are absent from MCP and from single-board export and import |
| Cross-board card links in a group export and import (#2972, ADR 0020) | `groups/views.py` `GroupViewSet.export`, `import_group`; `boards/views/group_bundle.py` `export_group_bundle`, `resolve_links` | Group membership, each board's export gate, and Rule 8 field gating |
| Cross-board card links: analytics by parent (#2754) | `boards/services/flow_grouping.py` `visible_parents`, `parent_keys_by_card` | Parent data only from `card_links.parents_for_viewer`, on every call |
| Cross-board card links: upstream/downstream boards (#2643) | `boards/services/card_links.py` `board_flows_for_viewer`; `boards/views/boards.py` `BoardViewSet.flows` | Both ends filtered to `get_accessible_boards_queryset` |
| Home attention counts (#3186) | `boards/services/health_compute.py` `attention_counts_for_boards`; `boards/views/boards.py` `BoardViewSet.attention_counts` | The view passes only ids in `get_accessible_boards_queryset` |
| Cross-board card links: unlinked pairs (#2447) | `boards/models.py` `CardParentUnlink`; `boards/services/card_links.py` `remove_link`, `create_link` | Never read through the API |
| Public share link: computed values (#3224) | `boards/views/share.py` `ShareBoardView.get`; `boards/services/public_share.py` `public_computed_values` | Built only after the share gate, from an explicit allow-list |
| Outbound webhooks | `webhooks/dispatch.py` `_deliver`, `send_test` | A delivery is one change-feed row as a viewer reads it |
| Override reason (#1923) | `boards/services/cards.py` `record_overrides`; `CardActivity` `override_used` | Same exposure as `Card.blocked_reason` |

**WebSocket (group), Rule 10:**

- It calls `user_has_group_access`, the predicate REST `_require_group_member` uses, at connect and at every periodic re-check.
- A `board.created` or `board.updated` frame, which carries a full board, is forwarded only to a subscriber on whom `get_board_roles` resolves a role for that board, the same ladder as `get_board_role`, the predicate of REST board detail and `BoardConsumer` (#1829).
- The verdict is resolved over a batch of up to 200 of the group's boards and cached per board, and the cache is still cleared at the access re-check.
- `board.deleted` (identifiers only: `board_uid`, and `board_id` on a move-out) is accepted as ungated, since access can't be resolved for a deleted board and a client needs it to drop a listed row.

**WebSocket (board):**

- Per-recipient field gating is Rule 8.
- A frame gated to a second board (the #2443 sibling frame) is judged by the same ladder on that board, cached per socket for at most the access re-check window and emptied at every re-resolve, so it is never staler than the subscriber's own access (#2449).

**MCP (access):**

- `_resolve_board` takes the role from `get_board_role`, and a missing board and an inaccessible board are answered alike (Rule 7).
- `list_boards` starts from `boards/views/_helpers.py` `get_accessible_boards_queryset`, the queryset `BoardViewSet.get_queryset` uses.
- The role comes from the shared `get_board_roles`, and a board with no resolved role is omitted.
- `mcp_server/tests/test_mcp.py` covers the listing.

**MCP (output):**

- Web-session-only fields (share token, share-link expiry and `share_link_active`, capabilities, members, current role) are absent (`test_mcp.py` `test_web_only_fields_are_never_exposed`).
- Users carry only the REST user fields and no email.
- Admin-only swimlane fields are included for admin roles only.

**Cross-board card links: children read.**

- REST `GET .../cards/{id}/children/` calls `children_for_viewer`, and any other transport (MCP, export, the #2212 extension slot) must call it, or `rollups_for_viewer` for counts only, rather than query `CardParentLink`.
- `children_for_viewer` resolves the reader's role on the child board with `get_board_roles` on every call and returns a count only when there is none.
- Tests: `boards/tests/test_card_parent_links.py` `ChildrenReadTests`; `boards/tests/test_child_link_service_2449.py` `SiblingCountTests`.

The readers that do query `CardParentLink` directly, each allowed only for the reason given:

- `rollups_for_viewer` (#2210, the card-face progress rollup): it applies `get_board_roles` per viewer itself on every call and returns the count-only shape when the reader has no role on the child board (and for a missing or anonymous viewer). A new reader that queries the link table without doing the same is a violation.
- `parents_for_viewer`'s sibling count (#2443, `_sibling_counts`), under the same condition: it counts only over the child's own board, only when `get_board_roles` resolves a role there for the reader (else `null`), and never for a parent the reader cannot open.
- `BoardAnalyticsMixin.movements` (`boards/views/analytics.py`, #2209, #2499; `card__parent_link__parent_id`): allowed only because it resolves the parent's board and applies `get_board_roles` for the caller first and returns `qs.none()` when the caller has no role there. The no-oracle tests are in `boards/tests/test_movements_parent_filter_2209.py`.
- `children_view.children_view_for_viewer` (`boards/services/children_view.py`, REST `GET /boards/{id}/children-view/`, #2370), through `card_links.rollup_link_rows`: it resolves the reader's role on every child board with `get_board_roles` on every call and returns the count-only locked row (no state, time, board or title, and no effect on the row order, `folded` or the lane state counts) when there is none, and for a missing or anonymous viewer. Tests: `boards/tests/test_children_view_2370.py`.
- Two analytics-by-parent readers (#2754) also query the link table directly. They are the next two entries.
- `flow_grouping.visible_parents` (analytics-by-parent, #2754) reads every parent id on the board, hidden ones included, to pick one child per parent. This is allowed because only those child ids are used, as the input to `parents_for_viewer`, and every hidden entry is dropped before anything is returned.
- `flow_metrics._base_cards` (analytics-by-parent, #2754) filters cards on `parent_link__parent_id`:

    - This is allowed only because it receives an id that `FlowMetricsQuerySerializer.validate_parent_id` (also the validator of `analytics/`'s `AnalyticsFilterQuerySerializer`) has already found in `visible_parents` for the requesting user.
    - The function does no access check of its own, so a new caller must validate the same way.
    - Tests: `boards/tests/test_flow_parent_breakdown_2754.py`.
- `card_links.links_left_out_for_viewer` (#3512, `links_left_out` in the group and single-board export estimates) counts links with one end on an exported board:

    - This is allowed only because the other end must be on a board in `get_accessible_boards_queryset` for the caller, and because it returns one integer: no board, card or column. Links to a hidden board are not counted, and a missing or anonymous viewer gets 0.
    - The caller must have checked the export gate of every board it passes in. The number never goes into an exported file (ADR 0020).
    - Tests: `boards/tests/test_export_links_left_out_3512.py`.

**Cross-board card links: child-board column rules (#3218).**

- The visible branch of the children read and of Children mode (`children_view._page_rows`) also carries each child-board column's `entry_requirements` and `effective_staleness_threshold_days` and the board's `entry_requirement_fields` (uid and name of the fields those requirements name).
- They are built by `card_links.child_column_rules` only after the child-board role resolves: no more than that role reads on the child board's own `/full/`.
- The count-only branch carries none of it (`test_children_rules_line_3218.py`).

**Cross-board card links on MCP and export:**

- The MCP card shape has no parent or children keys, and a board file neither carries nor creates a link (Rule 5). A group export is the one exception (next row).
- The JSON export and import do carry `cards_can_have_children` and the parent names (#2454). Import writes them only on the new board, with `_clean_parent_name`, so `check_flag_flip` cannot be violated (no links, no `default_child_board` pointing at it).
- A change to `check_flag_flip` or `boards_defaulting_to` must still check that surface.
- Tests: `boards/tests/test_card_link_transport_parity.py` (#2383) asserts that no MCP card shape (`_serialize_card`, `card_detail`, `list_cards`, `board_snapshot`, `aging_cards`, `needs_attention`) and no JSON or CSV export of either board names a link, that none of them queries the link table beyond the #2371 planned-state predicate (a boolean EXISTS and the child's own release time keyed on the card, `PLANNED_CLOCK_SQL`; see Rule 19), and that importing an export carrying link keys creates no link. The MCP half runs only with `MCP_SERVER_ENABLED=true`.

**Cross-board card links in a group export and import:**

- Each board's own export gate is `_can_export_at_min_role`. A board the caller cannot see or export leaves no name, id, count or link in the file.
- Links are read only through `parents_for_viewer`, and written as indexes into the file (`boards/services/card_links.py` `write_imported_links` on import).
- Import looks up no existing card or board. `write_imported_links` raises if an end is not on a board the same import created.
- `CardParentUnlink` is neither exported nor imported.
- Tests: `boards/tests/test_card_link_transport_parity.py` `GroupBundleLinkParityTests` (links equal `children_for_viewer` per role), `boards/tests/test_group_bundle_2972.py`.

**Cross-board card links: analytics by parent.**

- The entry points are also `boards/views/analytics.py` `FlowMetricsQuerySerializer.validate_parent_id` and `metrics_parents`.
- The Parent breakdown (`group_by=parent`), the `parent_id` filter and `metrics/parents/` take parent data and visibility only from `parents_for_viewer`, the one parent read (the two direct link-table queries behind them are listed in the children-read row above), resolved for the requesting user on every call (no analytics cache).
- A parent on a board the caller cannot open gets no group key, no name, no count of its own: its children land in `excluded` (left out of the breakdown) with the cards that have none.
- So a hidden parent's output is identical to a board where it never existed, and two hidden-parent cards give the same envelope whether they share a parent or not.
- Ties are ranked over visible parents only, and `term` comes only from visible parent boards. With no user every parent is hidden (#1075).
- MCP has no parent data (not promised), and neither the heatmap CSV nor any export carries it (`analytics/` takes `parent_id` as a filter only, through the same validator).
- The page's **Cycle time by &lt;term&gt;** panel and Bottleneck parent line read only that grouping (the cycle-time `excluded_percentiles` is the ungrouped cards' percentiles, so a hidden parent's cards are pooled with the parentless ones).
- The Children tab's Analytics link is shown only when the children read is `visible`, so none of them adds a reader.
- Tests: `boards/tests/test_flow_parent_breakdown_2754.py` (`NoParentBarTests`, `HeatmapParentFilterTests`); `frontend/src/test/parentBreakdownPanel2754.test.tsx`.

**Cross-board card links: upstream/downstream boards.**

- The nav drawer's and board switcher's upstream/downstream pairs (`GET /boards/flows/`) are derived from `CardParentLink` on every call, never stored (#2207).
- Both ends of every pair are filtered in SQL to `get_accessible_boards_queryset`, the predicate `get_board_role` is pinned to, so a board the caller cannot open contributes no pair, id, name or count, and the drawer's toggle count is a count of visible boards only.
- The response carries board ids only; names come from the board list.
- No user, or an anonymous one, gets no pairs (#1075).
- MCP and export have no flows. A second transport must call `board_flows_for_viewer`.
- Tests: `boards/tests/test_board_flows_2643.py`.

**Home attention counts (#3186):**

- Live stale and blocked counts per board (`GET /boards/attention-counts/`) are computed on every call, never stored.
- `get_accessible_boards_queryset` is the predicate `get_board_role` is pinned to, so an out-of-enum stored role grants nothing (Rule 9).
- The service does no access check of its own, so a second transport (MCP, export) must filter the same way first.
- The response is ids and integers only. Tests: `boards/tests/test_home_attention_counts_3186.py`.

**Cross-board card links: unlinked pairs.**

- The table stores only a parent card id, a child card id and when the pair was unlinked, so an archived parent may take back a child it had (an Undo of Unlink).
- Nobody reads it through the API: it has no serializer, endpoint, export, import, change-feed row, event, webhook or MCP shape, and the Django admin does not register it.
- Its only readers are these two. A new reader of the table is a violation unless it is one of them:
    - the link write's archived-parent check, which runs after every role and board check and under the same card locks `remove_link` writes it under
    - the Link existing picker's `disabled_reason`, which is only built for a caller already resolved at `member` on both boards and only ever turns a `parent_archived` into `null`
- So it widens no per-viewer rule: every role check, the 404 shapes (Rule 7) and the link codes before `parent_archived` are unchanged, and Add child is always refused under an archived parent.
- Tests: `boards/tests/test_child_link_service_2449.py` `ArchivedParentRelinkTests`; `boards/tests/test_card_link_transport_parity.py` (no export, import or MCP shape reads or names it).

**Public share link: computed values.**

- The entry point also includes `public_share_cards` and `public_definitions` in `boards/services/public_share.py`, and `boards/serializers.py` `PublicComputedValueSerializer`, `PublicBoardSerializer.get_computed_values`.
- The anonymous viewer is narrower than the lowest role.
- Values are built (`build`) only after the share gate, inside the per-link body (one cache, one throttle budget, `Cache-Control: no-store`).
- Only definitions with `show_on_share_link=True` and `placement="swimlane"` are included.
- They are evaluated over `public_share_cards` (the helper `get_cards` also uses) with no shown or hidden set, so every value is whole lane whatever its filter mode, and the read takes no query parameter.
- No `groups`; an explicit allow-list `{uid, label, aggregate, number_format, lanes}`, not built from the authenticated serializers.
- The serializer serves `[]` without its context key and never evaluates.
- Tests: `boards/tests/test_share_computed_values_3224.py` (`WholeLaneOnlyTests`, `AllowListTests` key-set pins, `SwimlaneOnlyTests`, `GateTests`, `CardSetTests`, `AbsentInputTests`), `test_query_counts.py` `ShareComputedValuesQueryCountTests`.

**Outbound webhooks (Rule 10):**

- A delivery is one change-feed row as `GET /boards/{id}/events/` returns it to a viewer, so it is no broader than REST for the lowest board role. The test event carries ids only.
- Configuration is board-admin only and is not readable over any other transport; the URL is returned once, on create (#863).
- The admin-only `webhook.changed` frame (`webhooks/live.py`, #2057, in `ADMIN_ONLY_EVENTS`) is an invalidation with ids and codes only (`{id, status, reason_code, consecutive_failures, changed_by, at}`), never the URL, host, label or a secret. It is not written to the change feed and is not subscribable.

**Override reason (#1923):**

- The exposed values are the additive `override` object on `card.moved`, `card.created`, `card.unarchived` and the move/restore REST bodies, and `CardActivity` `override_used` `item_text` and `column_name` (#2571: the name of the column the override applied to, read through the same timeline readers).
- Every board reader, the change feed and outbound webhooks see it. It is never on `PublicCardSerializer` (a whitelist).
- `purge_card_history` deletes `CardOverride` rows with the card's history and nulls `override.reason` in feed payloads, and (since #2656) the card's `entry_override_reason`, the same text on every card payload (the board card list, the cross-board `/cards/` list, the single-card GET and the move/create bodies).
- The assigner on an assignee override (`CardActivity.assigned_by`, #2594) is exposed to the same readers in the `BoardUserSerializer` shape `actor` uses (MCP: `{username, display_name}`).
- It leaves with the activity row on purge, is `SET_NULL` when the account is deleted, and is never set from an import file.

Coverage: `mcp_server/tests/test_mcp.py` (`UserFieldParityTests`, which pins
user-bearing keys and card keys to the REST serializers for the lowest role, and
`test_web_only_fields_are_never_exposed`), `boards/tests/test_consumer_role_refresh.py`,
and the Rule 8 tests.

## Rule 11: A group keeps its owner as an admin member and at least one active admin

**Rule.** A group's owner keeps a membership with the `admin` role, and member
removal, demotion and user deletion are refused when they would leave the group
without an active admin.

- A request that would remove or demote the owner, or remove or demote the last active admin, is refused.
- Deactivated admins don't count. The admins' account rows are locked while they are counted, so their active flag can't change under the check.
- The owner leaves through ownership transfer or by deleting the group.
- Deactivating an account is never refused for being a group's last active admin; it queues with a member change on the same account row instead.
- A deactivation queued behind a removal or demotion still runs once that change commits, so it can leave the group with no active admin. A superuser's ownership transfer to an active member repairs the group.

**Why.** A group with no active admin is repaired through its owner (ownership transfer
or deletion) or, for a departed owner, by a superuser's ownership transfer. Both checks
are judged under the group row lock, so two concurrent requests that each change
a different admin can't both pass, and under the admins' account row locks, so a
member change and a deactivation of another admin queue in either order (#1814).

**Lock order.** Every path that takes more than one of these locks takes them in
this order, or it can deadlock against the member-change guard or the user
delete, which hold account rows while they wait for a group row:

1. account (`User`) rows, in pk order, in one statement (`FOR NO KEY UPDATE` or stronger);
2. group rows (in pk order when there are several);
3. group membership rows, in pk order.

A group writer that needs only `FOR KEY SHARE` on an account row (the foreign key
check of a membership or invite insert) isn't affected: nothing above conflicts
with it. The order is also recorded in `groups/services.py`, above
`lock_member_accounts`.

| Surface | Entry point | Enforced via |
|---|---|---|
| Group member role change and removal (REST) | `groups/views.py` `GroupViewSet.update_member` | `groups/services.py` `lock_membership_for_removal_or_demotion`; refused with `400` |
| Group ownership transfer (REST) | `groups/views.py` `GroupViewSet.transfer_ownership` | `groups/services.py` `transfer_group_ownership` with `require_active=True` |
| Group ownership transfer (Django admin) | `groups/admin.py` `GroupAdmin` transfer action | The same `transfer_group_ownership` function |
| User delete (Django admin: delete page, `delete_model`, `delete_queryset` and the **Delete selected users** action) | `accounts/admin.py` `VisibanUserAdmin.delete_view`, `delete_model`, `delete_queryset`, `guarded_delete_selected` | `user_deletion_refusals` |
| Account deactivation (admin API `PATCH`, the deactivate endpoint, the Django admin user form) | `accounts/admin_views.py` `AdminUserDetailView.patch`, `AdminUserDeactivateView.post`; `accounts/admin.py` `VisibanUserAdmin.save_model` | Not refused for being a group's last active admin |

**Group member role change and removal (REST):** the lock order is the account rows of the group's admins and of the target `FOR NO KEY UPDATE` (`lock_member_accounts`), then the group row `FOR NO KEY UPDATE`, then the admin rows and the target row in one pk-ordered statement.

**Group ownership transfer (REST):**

- The new owner must already be an admin, on an active account, and the previous owner stays an admin (#1828).
- The new owner's account row is locked first, then the group row `FOR UPDATE`, which queues with the member-change lock.

**User delete (Django admin):**

- `user_deletion_refusals` refuses deleting a group owner.
- It also refuses a delete that would leave a group the targets actively administer with no active admin outside the deleted set (`groups/services.py` `groups_left_without_admin`, counting with the shared `admin_minimum_q` / `counts_toward_admin_minimum` predicate).
- Under the delete's locks, `VisibanUserAdmin._lock_and_check_admins` locks the account rows of the targets and of those groups' other admins (`admin_accounts_of_groups_administered_by`), then takes those groups' rows `FOR NO KEY UPDATE` (`lock_groups_administered_by`).
- So the delete queues with a member change or ownership transfer on the same group, with a deactivation of another admin, and with a promotion of a target.

**Account deactivation:** each route locks the target's account row before it writes `is_active`, which queues with a member change or user delete that holds that row while it counts active admins. None takes a group row lock afterward.

The Django admin is the only route that deletes accounts, apart from the shell
and the `benchmark` management command's own fixture account: the admin API
and the site-admin panel deactivate instead, there's no self-service account
delete, and there's no OSS deprovisioning hook.
The `GroupMembership.user` cascade it runs isn't visible to
`GroupMembershipEntryPointTests`, which is why the row above names its own check.

Coverage:

- `groups/tests/test_group_member_guards.py`: owner and last-admin refusals on both methods, a demotion queued behind an ownership transfer, and `GroupMembershipEntryPointTests`, which scans the backend for a function that deletes or demotes a `GroupMembership` and requires it to call `lock_membership_for_removal_or_demotion` or be allowlisted with a reason.
- `accounts/tests/test_admin_user_delete_group_admin.py`: the user delete on the delete page and the bulk action, a set judged as a whole, an inactive admin not counted, the re-check under the locks, and on PostgreSQL a delete and a demotion queued on the group row in both orders.
- `groups/tests/test_group_admin_vs_deactivation_1814.py`: deactivation still succeeds for a last active admin, and on PostgreSQL a removal or demotion and a deactivation of the other admin queued in both orders, the user delete queued with a deactivation of the other admin, a promotion of an account being deleted queued behind the delete, and the account-before-group lock order of the guard and the ownership transfer.

Existing data: migration `groups/0022_restore_group_owner_admin_rows` gives
every group's owner a direct `admin` membership, promoting a non-admin row or
adding a missing one, so the owner half of the rule holds for every existing
group (`groups/tests/test_group_owner_admin_repair_1786.py`).

The owner's group access rests on that row alone: since #1829 no group access
predicate has an ownership rung (`get_accessible_group_ids` had one), so an
owner whose row is missing or carries a role outside the enum sees the group
like any non-member. A superuser repairs it with the Django admin transfer,
which offers only the group's other active members as the new owner; for a
group with no other member, someone with access to all content first adds
one through the API.

## Rule 12: Extension panels and card sections are filtered on the caller's role before they run

**Rule.** Every surface that renders `ANALYTICS_EXTENSIONS` panels or
`CARD_DETAIL_EXTENSIONS` sections (#2212) gets the entries to run from
`boards/permissions.py` (`analytics_extensions_for_role` or
`card_detail_extensions_for_role`, which share one filter, `_registered_for_role`),
passing the board role it authorized the request with. A panel whose declared
`min_role` ranks above that role (on the `boards/invites.py` `ROLE_RANK` ladder)
is never called. A missing, `None` or invalid `min_role` means `admin`, and a
`None` or unknown caller role gets no panels.

**Why.** Panels are enterprise or third-party code that OSS can't read, and the
surface that renders them (the board summary) is readable by viewers. Leaving the
role check to each panel meant one forgotten check exposed that panel's data to
every viewer, with nothing to notice it.

Filtering before the call also keeps a panel's queries and side effects from
running for a caller who may not see it. Failing closed on an undeclared value
means a new panel is admin-only until its author opts it in.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board summary (REST) | `boards/views/analytics.py` `BoardAnalyticsMixin.summary` | `analytics_extensions_for_role(role)` with the role from `get_board_for_user`, before any panel is called |
| Card extension sections (REST, #2212) | `boards/views/cards.py` `CardViewSet.extensions` → `boards/services/card_extensions.py` `sections_for_card` | `card_detail_extensions_for_role(role)` with the role from `get_board_for_user` (`404` without access, Rule 7), before any `section()` is called; absent card, user or role returns `[]` |

No other surface calls the panels: `BoardAnalyticsMixin.analytics`, MCP, the
WebSocket consumers, the public share link and board export don't render them.
A new surface that does is added to this table and calls the same function.

Coverage:

- `boards/tests/test_analytics_panel_min_role_1826.py`: the role matrix with call counts, owner, all-content access, group-inherited and overridden roles, non-member `404`, unset and invalid `min_role`, and `AnalyticsExtensionsEntryPointTests`, which scans the backend for any reference to `ANALYTICS_EXTENSIONS` outside `boards/hooks.py` and `boards/permissions.py`.
- `boards/tests/test_card_detail_extensions_2212.py` covers the card sections the same way (role matrix with call counts, fail-closed `min_role`, absent inputs, `404` parity, no other read calls an extension) plus `CardDetailExtensionsEntryPointTests`, the sibling scan for `CARD_DETAIL_EXTENSIONS`.

Card sections are never on MCP, export, the public share, the card payload or `/full/`.

## Rule 13: An invite never grants admin, and a shared link always expires

**Rule.** An invite link, shared or emailed, on a board or a group, can't grant
the `admin` role and has an expiry of at most 30 days. A request for `admin` or
for no expiry is refused with `400`, not narrowed.

- Binding an emailed invite to one address (#1678) doesn't make admin acceptable: a forwarded or misdirected email still mints a group admin (#2006).
- The limits are checked when a link is created.
- Group links created before the limits applied were handled once by migration `groups/0023` (#1940): unused shareable admin links were revoked and unused never-expiring ones were given a 7-day expiry.
- A legacy link already expiring more than 30 days out keeps its expiry, and `JoinGroupView` refuses any shareable admin link (#1727, #1940).
- An emailed group admin invite minted before #2006 isn't revoked by a migration; it's refused at preview, join and registration instead (it expires within 30 days).

**Why.** A shareable link is a bearer credential: it can be forwarded or pasted
anywhere, and whoever holds it gets its grant. A group admin is board admin on
every board in the group's subtree, so an admin link that never expires is a
standing, transferable grant of that whole subtree. Group admin is granted by changing a member's role, never by invite; expiry
bounds how long a leaked link is useful.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board invite link create (REST) | `boards/views/invites.py` `BoardInviteLinksMixin.invite_links` (POST) | `boards/serializers.py` `BoardInviteLinkCreateSerializer`: no `admin`, expiry required |
| Board emailed invite (REST) | `boards/views/invites.py` `BoardInviteLinksMixin.invite_link_send` | `boards/serializers.py` `BoardInviteLinkEmailSerializer`: no `admin`; `expiry_days` over `BOARD_INVITE_EXPIRY_DAYS`, default 7 |
| Group invite link create (REST) | `groups/views.py` `GroupViewSet.invite_links` (POST) | `groups/serializers.py` `GroupInviteLinkCreateSerializer`: no `admin`, expiry at most 30 days |
| Group emailed invite (REST) | `groups/views.py` `GroupViewSet.invite_link_send` | `groups/serializers.py` `GroupInviteLinkEmailSerializer`: no `admin`, expiry at most 30 days |
| Group admin invite redemption (REST) | `groups/views.py` `JoinGroupView.get` (preview), `JoinGroupView.post` (join) | Both refuse any link with role `admin`, with `404` |
| Group admin invite redemption (registration) | `groups/invite_registration.py` `group_link_registration_refusal` (validation, and the grant at email confirmation) | An `admin` role answers `invite_invalid`, so a pre-#2006 emailed admin invite can't create an account into the group either (#2006) |
| Changing an existing link | none | No route updates a board or group invite link |
| Seeded data | `boards/management/commands/seed_demo_data.py` (the demo group's link) | Created with the `member` role and a 30-day expiry, by the default seed only; `--demo-site` seeds no invite link (#3196) |
| MCP, WebSocket, import | none | No tool, consumer or import format creates an invite link |

**Board invite link create (REST):**

- `role` is a `ChoiceField` without `admin`; `expiry_days` is a required `ChoiceField` over `BOARD_INVITE_EXPIRY_DAYS` (1, 7, 30).
- `boards/models.py` `BoardInviteLink.generate` repeats the role check against `GRANTABLE_ROLES`.

**Group invite link create (REST):**

- `role` is over `GROUP_INVITE_LINK_ROLE_CHOICES` (no `admin`).
- `expiry_days` is an integer from 1 to `GROUP_INVITE_LINK_MAX_EXPIRY_DAYS` (30), default `GROUP_INVITE_LINK_DEFAULT_EXPIRY_DAYS` (7), `null` refused; the view always sets `expires_at`.
- `groups/models.py` `GroupInviteLink.generate` refuses `admin` on a shareable link (`delivery` `link`) for any other caller.

**Group emailed invite (REST):**

- `role` is over `GROUP_INVITE_LINK_ROLE_CHOICES` (no `admin`, #2006); `expiry_days` from 1 to `GROUP_INVITE_EMAIL_MAX_EXPIRY_DAYS` (30), default 7.
- `groups/models.py` `GroupInviteLink.generate` refuses `admin` for any delivery, and an emailed invite without an address.

**Group admin invite redemption (REST):**

- The refusal covers shareable and emailed links, with the same `404` as a revoked link, so one reactivated, written by a script or emailed before #2006 grants nothing (#1940, #2006).
- Migration `groups/0023` revokes the shareable ones that existed at upgrade.

**Changing an existing link:** the group routes are `GET`/`POST` `invite-links/` and `DELETE` `invite-links/{link_id}/`, and the board routes are the same; `PATCH` and `PUT` answer `405`. Neither model is registered in the Django admin.

Site invite links (`accounts/admin_views.py` `InviteLinkCreateSerializer`) are
not covered: they grant no board or group role, only registration, and only a
site admin creates them.

Coverage:

- `groups/tests/test_group_invite_link_limits_1727.py`:
    - admin refused on a shareable group link and in `generate`
    - emailed `admin` refused with `400` and nothing minted or sent, member still works
    - a pre-#2006 emailed admin invite refused at join, preview and registration
    - explicit `null`, over-30, zero and negative expiry refused, omitted expiry defaults to 7 days
    - `PATCH`/`PUT` answer `405`
    - a pre-existing shareable admin link is refused at join and preview with `404`
- `groups/tests/test_group_invite_legacy_link_revoke_1940.py` and `groups/tests/test_group_invite_legacy_link_revoke_executor_1940.py`: migration `groups/0023` revokes unused shareable admin links and caps never-expiring ones, directly and under `migrate`.
- `groups/tests/test_groups.py` (`test_all_invite_link_roles_can_be_created`).
- `boards/tests/test_board_invites.py` (the board create serializer).
- `boards/tests/test_seed_demo_data.py` (`test_demo_group_has_label_and_invite_link`).

## Rule 14: A card placement respects its column's and its swimlane's limits

**Gated stages (#1102).** A move that changes only `gates_passed` within one column is not a placement: it writes no `CardMovement` and checks no limit, on REST and MCP alike (`boards/tests/test_stages.py::MoveGateTests`).

A move into a new column checks limits exactly as before; the stage WIP limit covers every sub-column. The bulk move (`frontend/src/utils/cardActions.ts`, `moveCardsToColumn`) omits `gates_passed` for a plain target column, so its cards land at 0 on a new column, as before. It sends `gates_passed` only when the toolbar's chosen target is a sub-column stop of a split stage (`BulkActionToolbar`).

**Rule.** A write that puts a card into a cell, or grows a card inside one,
honors the target column's `wip_limit`/`weight_limit` and, since 1.3 (#1150),
the target swimlane's, on every transport.

- A soft limit (`block`, or a board flag) refuses the write with `409` unless a board admin or site admin passes `?force=true`, or, when the board's `allow_assignee_override` is on (default off, re-read at decision time), the card's assignee with role `member` passes it with an `override_reason` and did not assign the card to themselves (`assigned_by` set and not the caller; #1923).
- A hard WIP limit refuses every role and ignores `force`.
- When several limits trip, the strictest one is reported (hard before block; the column first when equal; an entry-requirements refusal is reported ahead of any soft WIP or weight limit and carries them in `also`), and one `force` covers every soft limit tripped.
- A swimlane limit applies only when the write adds to the swimlane's counted total (a move between two counted columns of one swimlane never trips it; a move into a counted column from an uncounted column of the same swimlane is checked).
- Archived cards never count.
- Board import is exempt by design: it restores a board as exported.

Since 1.3 (#1923) a column's **entry requirements** are one more constraint on a forward move across columns, a create and a restore (never a backward move, a lane-only move, a sub-column move or a weight update):

- `warn` never refuses and records the unmet list on the `CardMovement`.
- `block` refuses with `409 entry_requirements_unmet` unless an eligible actor forces it **with an `override_reason`** (required whenever an entry requirement is overridden).
- `hard` refuses every role.

**Why.** A limit enforced on one transport is not a limit. Before #1428 only
the move endpoint checked column limits, so a member could exceed even a hard
limit by creating or restoring a card; a swimlane limit checked on REST moves
alone would repeat that on MCP or in the admin.

The one implementation is `boards/services/cards.py` `enforce_column_limits`
(the name predates swimlane limits). It builds a list of `PlacementConstraint`
for the cell and evaluates it in one pass, locking the column row and then the
swimlane row `FOR NO KEY UPDATE` before counting (card -> column -> swimlane).
It lives in the service layer rather than `visiban/authorization.py`, an
accepted deviation from step 5 below, like Rules 11 and 12: it is a placement
invariant shared by the card service's own transitions, not an authorization
check.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST move | `boards/views/cards.py` `CardViewSet.move` | `boards/services/cards.py` `move_card` -> `_move_card_attempt`: `enforce_column_limits` |
| REST create | `boards/views/cards.py` `CardViewSet.create` | `create_card`: `enforce_column_limits(..., swimlane=swimlane, lock=False)` after the column lock, inside the create transaction (a refusal rolls the insert back) |
| REST Add child (#2208) | `boards/views/cards.py` `CardViewSet.children` (POST) | `create_card`: the same `enforce_column_limits` call as REST create |
| REST restore | `boards/views/cards.py` `CardViewSet.unarchive` | `unarchive_card`: `enforce_column_limits(..., swimlane=card.swimlane)` under the card lock |
| REST weight increase | `boards/views/cards.py` `CardViewSet.update` / `partial_update` | `update_card`: `enforce_column_limits(..., check_wip=False, swimlane=card.swimlane)` when `weight` goes up |
| Bulk move | `frontend/src/components/Board/BulkActionToolbar.tsx` `handleMove` | No server bulk endpoint: one REST move per card, so each is checked as above; a refusal is reported per card (`utils/moveFailure.ts` `LIMIT_CODES`) |
| MCP | `mcp_server/tools.py` `move_card`, `create_card` | The same service calls; no tool exposes `force` |
| Django admin card form | `boards/admin.py` `CardAdminForm.clean` | `enforce_column_limits` with `role=SITE_ADMIN, force=False` (no override in the admin) |
| Django admin swimlane form | `boards/admin.py` `SwimlaneAdminForm.clean` | `limit_column_ids` validated as the API does (a non-empty list of this board's column ids, stored sorted) |
| Weight limits switched, removed or restored (#2894) | `boards/views/boards.py` `BoardViewSet.weight_limits` -> `boards/services/weight_limits.py` `apply` | Board admin or site admin only (`_require_board_settings_admin`) |
| Swimlane settings (REST) | `boards/views/swimlanes.py` `SwimlaneViewSet.perform_create` / `perform_update` | Board admin or site admin only; `SwimlaneSerializer` validates the four fields (`wip_limit`/`weight_limit` at least 1, `limit_enforcement` `block`/`hard`/`null`, `limit_column_ids` this board's columns, one message for an unknown or foreign id); `_require_live_limit_columns` re-reads the ids under the board lock |
| Column delete | `boards/signals.py` `prune_swimlane_limit_columns` (`post_delete` on `Column`) | Removes the id from every swimlane of the board on every delete path (REST, admin delete and bulk delete), and records a `swimlane.updated` for each swimlane changed; an emptied list becomes `null` |
| JSON, CSV and Trello import; seed commands | `boards/views/import_export.py`, `boards/services/trello_import.py`, `boards/management/commands/` | Exempt by design: `bulk_create`, no limit check |
| WebSocket | none | No consumer writes cards |
| Force override: assignee basis (#1923) | `boards/services/cards.py` `_require_force` | Admins and site admins may force a Block limit; a `member` assignee only on the `assignee` basis |
| `assigned_by` freshness (#1923): known limitation | every assignee write path in this release; `boards/models.py` `clear_assigned_by_of_deleted_assignee` (user deletion) | Not enforced in code |
| MCP stays force-less (#1923) | `mcp_server/tools.py` `move_card`, `create_card`, `update_card` | No `force` or `override_reason` argument |
| Eligibility predicate fails closed (#1923) | `boards/services/cards.py` `_require_force` | One shared function that raises `ForceNotPermitted` |
| Entry requirements (#1923 MR B) | `boards/services/cards.py` `enforce_column_limits(..., check_entry=True)`; `boards/admin.py` `CardAdminForm.clean` | `EntryRequirementsConstraint`, evaluated first |
| Entry requirement writes (#1923 MR B) | `boards/views/columns.py` `ColumnViewSet.entry_requirements` (`PUT .../columns/{id}/entry-requirements/`) | Board admin or site admin only; board then column row lock; every field and set uid resolved on this board (a foreign uid is a 400); at most 10 per column; `PublicColumnSerializer` excludes `entry_enforcement` and `entry_requirements` by name |
| Column staleness writes (#2913) | `boards/views/columns.py` `ColumnViewSet.update` / `perform_update` / `perform_create`; `boards/admin.py` `ColumnAdmin.save_model` | Board admins and site admins only |
| Entry requirement save preview (#2649) | `boards/views/columns.py` `ColumnViewSet.entry_requirements_preview` (`POST .../columns/{id}/entry-requirements-preview/`) | Board admin or site admin only, like the PUT |

**REST move:**

- `enforce_column_limits(..., swimlane=target_swimlane, source=(card.column, card.swimlane_id), check_column=column_changed)` runs when the column or the swimlane changes.
- `force` comes from `?force=true`, authorized by `_require_force`.

**REST create:** the `enforce_column_limits` call takes `lock=False`, after the column lock.

**REST Add child (#2208):**

- The card goes into the target board's first column and first lane, so a hard WIP limit answers `409` `wip_hard_blocked` and a soft one `409` for every role (no `force` on this endpoint).
- The link is written in the same transaction.
- Test: `boards/tests/test_default_child_board_2208.py` `test_hard_wip_limit_of_the_first_column_applies`.

**MCP:**

- `create_card` uses `create_card_at_position` for a create with `position`. Since no tool exposes `force`, every soft limit is a refusal over MCP.
- `update_card` takes no `weight`, `column`, `swimlane` or `position`, so it cannot place or grow a card.

**Django admin card form:**

- `swimlane` is re-read from the database, `source` comes from the row read under `lock_card_row`, and `check_column=False` applies for a swimlane-only change.
- A separate column weight check runs when a swimlane change also raises the weight.
- Every refusal (`LIMIT_ERRORS`) is a form error.

**Weight limits switched, removed or restored (#2894):** the endpoint and writes.

- The route is `GET`/`POST .../boards/{id}/weight-limits/`. The role check runs before the body.
- It is one transaction with the board row locked first, then its columns and swimlanes by pk, and is audited in `BoardSettingChange`.
- `card_counts` and `remove` act only on the weight limits enforced now (409 `no_enforced_weight_limit` when there is none).
- While `weight_limits_suspended` is set with `enforce_weight_limits` off, `_swimlane_limit_modes` returns no weight mode even for a swimlane with its own `limit_enforcement` (its WIP mode is kept), so a swimlane's stored `weight_limit` is inactive.
- `restore` puts `enforce_weight_limits` back to the value `weight_limits_restore_enforcement` recorded before the switch, never on when it was off.
- A stale marker under an enforcing board switches nothing off (`_weight_limits_suspended`).

**Weight limits switched, removed or restored (#2894):** import.

- JSON import carries `enforce_weight_limits` and both markers through `boards/views/import_export.py` `_validate_import_parent_settings`.
- They are booleans only, `weight_limits_suspended` only with `enforce_weight_limits` false (an absent flag counts as its default, on), and `weight_limits_restore_enforcement` only with `weight_limits_suspended`; anything else is a 400.
- Tests: `boards/tests/test_weight_off_conversion.py`, `test_limit_enforcement_paths.py` `WeightLimitsSwitchedToCardCountsTests`, `mcp_server/tests/test_mcp_crud.py` `WeightLimitsSwitchedOverMcpTests`.

**JSON, CSV and Trello import; seed commands:** JSON import restores swimlane limits as exported (`limit_columns` by name, re-keyed to the new column ids).

**Force override: assignee basis (#1923).**

- `_require_force` is called once per placement by `_evaluate_constraints` from `enforce_column_limits` (move, create, restore, weight-raising PATCH).
- Board admins (`admin`) and site admins (`site_admin`) may pass `?force=true` past a Block WIP or weight limit.
- Since #1923 a card's assignee may too (`assignee` basis), only when `Board.allow_assignee_override` is on (default off, re-read in the transaction), the actor's role is `member`, the actor is the assignee, and `Card.assigned_by` is set and is not the actor, all read from the card row the caller locked.
- The basis requires a non-empty `override_reason` (400 `override_reason_required`); an admin/site-admin WIP or weight force may omit it.
- Every override writes one `CardOverride` row per kind plus an `override_used` `CardActivity`.
- Hard WIP stops every role. The Django admin keeps `force=False`. Import and seed are exempt.
- Flipping the switch, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits` or a swimlane's `limit_enforcement` writes a `BoardSettingChange` row (#2584).

**`assigned_by` freshness (#1923):**

- `Card.assigned_by` is only maintained by 1.3 code.
- An older instance (during a rolling deploy, or after a rollback) changes `assignee` without it, leaving an earlier assigner that can make a self-assignment look like someone else's.
- Operators turn `allow_assignee_override` on only once every instance runs 1.3, and after a rollback and roll-forward turn it off and reassign the affected cards first (`docs/administration/upgrade/1.3.md`).
- A new assignee write path must set or clear `assigned_by`.

**MCP stays force-less (#1923):** a Block limit acts as Hard over MCP for every role. Adding one later must go through `_require_force`, never a copy in `tools.py`.

**Eligibility predicate fails closed (#1923):**

- A missing or unresolved role, actor, card, board, assignee or `assigned_by`, a viewer or collaborator role, an ex-member (role `None`), or the switch off raises `ForceNotPermitted` (403 `code: force_not_permitted`).
- `reason: self_assigned` is sent only when the switch is on and the assignee assigned the card to themselves.
- Absent-input tests: `boards/tests/test_assignee_override_1923.py` `RequireForcePredicateTests`; the PostgreSQL race test there proves the read waits on the card lock.

**Entry requirements (#1923 MR B):**

- The callers are `move_card` (forward only), `create_card`, `unarchive_card` and the admin form.
- `EntryRequirementsConstraint` is evaluated first by `_evaluate_constraints`: its refusal is reported ahead of any soft WIP or weight limit and carries them in `also` (only a hard limit outranks it).
- Values are read by `boards/services/entry_requirements.py` `unmet_requirements` while the caller holds the card row lock.
- Warn never raises; Block needs `force` + reason through `_require_force`; Hard refuses all.
- MCP sends no `force`, so Block acts as Hard there. The admin form has no override (`LIMIT_ERRORS`). Import and seed are exempt, as above.
- Coverage: `boards/tests/test_entry_requirements_1923.py`.

**Column staleness writes (#2913):**

- The writers also include JSON import and board templates (`boards/views/import_export.py`, `boards/utils.py` `create_template_columns`).
- This is not a placement rule, but it decides which cards read as stale, so it is held to the same writers.
- `staleness_threshold_days` and `never_stale` are writable by board admins and site admins only: the viewset's role check runs before the body is validated, so a member gets `403` for any body (#2009).
- Values are validated in `ColumnSerializer` (`StalenessDaysField`, one parser, `boards/services/staleness.py` `parse_staleness_days`), so a bad value is a `400` with the #2913 AC-13 message, never a `500`.
- JSON import uses the same parser and refuses the file, and a template falls back to the board default.
- Every change writes one `BoardSettingChange` row (`column:<uid>:staleness`, encoded `""`, `14`, `never`, `never:14`) from the value read under the board and column locks, in the write's transaction, and recomputes auto health (`recompute_after_column_staleness_change`).
- The threshold is resolved only by `boards/services/staleness.py`. `PublicColumnSerializer` excludes all four staleness fields by name (Rule 10).
- Tests: `boards/tests/test_column_staleness_2916.py`.

**Entry requirement save preview (#2649):**

- The admin check is there because it reads card values across a whole column.
- The column is resolved on the URL's board (another board's column is a 404).
- The body goes through the PUT's `clean_requirements`, so field and set uids resolve on this board only.
- It returns counts and the source column's id and name, never a card or a value.

Coverage:

- `boards/tests/test_swimlane_limits.py`: every path above except MCP, modes and inheritance, strictest-wins, counted columns, archived cards, the query budget, the settings API, column-delete cleanup, import/export, the admin forms.
- `boards/tests/test_swimlane_limit_lock.py` (PostgreSQL): two moves into one swimlane through different columns queue; a swimlane reorder queues behind a move instead of deadlocking.
- `boards/tests/test_card_error_bodies.py`: the exact `409` bodies.
- `mcp_server/tests/test_mcp_crud.py` and `mcp_server/tests/test_error_codes.py` (MCP).
- For the column limits, `boards/tests/test_limit_enforcement_paths.py`.

## Rule 15: Outbound requests to user-supplied destinations go through `visiban/egress.py`

**Rule.** Any request the server makes to a host or URL that a user (not the
operator) supplied is validated and sent by `visiban/egress.py`: every resolved
address is classified and must be admitted, the connection is pinned to the
address that was checked, TLS is verified against the hostname, redirects are
not followed, and the caller sees only a fixed error code. Private and local
destinations are admitted only through the operator's
`WEBHOOK_ALLOWED_PRIVATE_TARGETS`, and loopback, link-local and metadata
addresses only by an exact single-address entry.

**Why.** A user-supplied destination makes the server a client on the user's
behalf, from inside the deployment's network. A check done only when the URL is
saved can be bypassed by a name that resolves differently later, a check of one
DNS record by a name with several, and a followed redirect by a public URL that
points elsewhere.

Error text derived from the connection would also tell the user which internal
names exist. One module keeps those properties in one place.

| Surface | Entry point | Enforced via |
|---|---|---|
| Webhook create and URL change (REST) | `webhooks/views.py` `WebhookSubscriptionViewSet.create`, `partial_update`; `webhooks/serializers.py` `validate_destination` | `egress.resolve_destination`: syntax, then every A/AAAA record classified (IPv4-mapped, 6to4, Teredo and NAT64 unwrapped); one neutral `url_not_allowed` for every address refusal, with the same status, body and timing (`webhooks/serializers.py` `validate_destination` holds each refusal until `refusal_floor_seconds()`) |
| Webhook test send (REST) | `webhooks/views.py` `WebhookSubscriptionViewSet.test`; `webhooks/dispatch.py` `send_test` | `egress.guarded_post`: re-resolves and re-checks, then pins the connection; returns a status or a fixed code |
| Webhook delivery (dispatcher) | `webhooks/dispatch.py` `post` | `egress.guarded_post`, after a per-host limit (`webhooks/host_limits.py`) |
| Webhook egress proxy (operator setting) | `visiban/settings.py` `WEBHOOK_EGRESS_PROXY`; `visiban/egress.py` `parse_proxy`, `_track_connections` | Env var only; the proxy changes the route, not the checks |
| Git Lens provider fetches | `git_lens/providers.py` `_provider_get` | Not a user-supplied destination, so it does not use `egress` |

**Webhook delivery (dispatcher):**

- `egress.guarded_post` runs on every delivery.
- Before it, a per-destination-host rate and concurrency limit (`webhooks/host_limits.py`, #2055) applies, keyed on a hash of `url_host` (never the host in a cache key or log line).
- The budget is per receiver and shared by every board, by design: one board using a host's whole budget delays other boards' webhooks to that host until the host's minute window has room, never fails them (accepted shared fate; operators raise `WEBHOOK_HOST_MAX_PER_MINUTE`).
- A cache outage falls back to a per-process counter that is module state keyed by host and minute window, so it holds across runs of one dispatcher process (not summed across processes), never to no limit.

**Webhook egress proxy (operator setting):**

- The env var is validated at startup (`http://host:port`, fixed-reason errors that never echo the value).
- `guarded_post` classifies and pins exactly as without the proxy, then opens a `CONNECT` tunnel to the checked IP and port (never the name), so a refused destination never reaches the proxy and the proxy has nothing to resolve.
- `HTTPS_PROXY` stays ignored.
- Unparsable at dispatch time fails closed (`connection_failed`), never direct (#2056; `webhooks/tests/test_egress_proxy_2056.py`).

**Git Lens provider fetches:**

- The GitHub host is fixed in code, and the GitLab host is operator-set only (`GIT_LENS_GITLAB_URL`, env, never a board setting).
- It is validated at boot and on every fetch by `git_lens/gitlab_url.py`: https, no userinfo, query, fragment, percent-escapes or dot segments.
- Board admins choose a repository path, which is URL-quoted into one segment.
- `_provider_get` refuses redirects and strips the optional instance token (`GIT_LENS_GITLAB_TOKEN`) from any GitLab URL outside that base's `/api/v4/` (#1645).
- It does not use `egress`: the operator is trusted to choose the host, and a LAN self-managed GitLab, the main reason for the setting, would be refused by address classification.

Coverage: `webhooks/tests/test_egress.py` (classifier table, allowlist rules,
every-record check, DNS rebinding, redirects not followed, a real TLS handshake
proving the pin and hostname verification, and `NoOtherOutboundCallTests`,
which fails on any other network call in the `webhooks` app),
`webhooks/tests/test_api.py` (`url_not_allowed` is one code with one message).

## Rule 16: Only a superuser grants all-content access, and access-flag changes are recorded

**Rule.** `can_access_all_content` is granted only by an active superuser, judged
on a fresh read of the actor when the target row is locked. A site admin who isn't
a superuser can revoke it from an account that isn't a superuser.

- Every actual change of `can_access_all_content` or `is_site_admin` writes an `AdminActionLog` row in the transaction that makes the change, through `accounts/models.py` `record_access_flag_changes`.
- A resubmitted value is neither a grant nor a log row, though a request from a site admin who isn't a superuser that names the flag on a superuser account is still refused (Rule 2's superuser target rule).
- In the Django admin, an all-content account is protected like a staff, superuser or site-admin account (`_is_protected_other_account`).

**Why.** The flag reads and writes every board and group, which is far more than
`is_site_admin` gives. If a site admin could set it, the two flags would not be
independent at all.

- Banning only a self-grant doesn't help, because a site admin can create another account and grant it there.
- A log alone doesn't help either, because it shows the access only after it was taken.
- The actor is read again because `request.user` was loaded when the request began, and it may have lost superuser status since.
- On the Admin API that read takes no lock on the actor's row: a demotion that commits between the read and the grant's commit orders after the grant, the same result as a grant made a moment earlier, and the log names the actor.
- Locking the actor after the target could deadlock against `VisibanUserAdmin.save_model`'s pk-ordered lock set.

| Surface | Entry point | Enforced via |
|---|---|---|
| Admin API | `accounts/admin_views.py` `AdminUserDetailView.patch` | Refusal on the locked row against a fresh actor read: `400` |
| Django admin (user form) | `accounts/admin.py` `VisibanUserAdmin.save_model`, `get_readonly_fields` | The form carries neither flag |
| Superuser status change (model save) | `accounts/signals.py` `capture_prior_superuser_state`, `ensure_superuser_is_site_admin` | Keeps both flags in step with `is_superuser` |
| Current-user API | `accounts/serializers.py` `CurrentUserSerializer` (`/auth/me/`, `/auth/user/`) | Both flags are in `read_only_fields`, so a user can't set them on their own account |
| Management commands | `accounts/management/commands/set_site_admin.py`; `accounts/management/commands/ensure_site_admin.py`; `operator_commands/management/commands/createsuperuser.py` | Outside the rule's threat model |
| Demo-site seed (action log exception) | `boards/management/commands/seed_demo_data.py` | Explicit exception, as for its password sets under Rule 3: `--demo-site` requires `DEMO_MODE=true`, and the hourly `--reset-database` empties the action log |
| Admin panel | `frontend/src/pages/AdminPage.tsx` `buildOverflowItems` | Convenience only: the Admin API row enforces the rule |
| MCP, OAuth signup and invite redemption | `mcp_server/tools.py`; `accounts/adapter.py` `SocialRegistrationAdapter`; `accounts/invite_utils.py` | Don't write either flag |

**Admin API:**

- The refusal runs on the row from `lock_user_row`, as a `400` with `can_access_all_content` and `detail`.
- `record_access_flag_changes` is called with source `admin_api` and the acting admin.
- No other admin API route writes either flag: `AdminPatchUserSerializer` is the only serializer that writes them (`AdminUserSerializer` only outputs them), and `AdminCreateUserSerializer` carries neither.

**Django admin (user form):**

- `is_superuser`, which implies both, is read-only for a non-superuser (`_SUPERUSER_ONLY_FIELDS`).
- `save_model` refuses a promotion under the row lock when a fresh read of the actor isn't an active superuser.
- `record_access_flag_changes` is called with source `django_admin` and the acting superuser.

**Superuser status change (model save):**

- It writes no log row: it has no actor, and the route that changed the status records the flags, so each change is recorded once.
- A superuser's flag cleared by a raw database write and restored by the next save is recorded only if that save came through a route in this table; during a `PATCH` on the admin API, that row names the `PATCH`'s actor.

**Management commands:** anyone who can run them has shell access, which is the real control. Each records `record_access_flag_changes` with source `cli` and no actor, in the transaction that makes the change.

**Admin panel:** **Grant all-content** is left out for an actor whose `is_superuser` is `false`.

Coverage:

- `accounts/tests/test_access_flag_grants_1830.py`: the refusal, fresh actor and locked-row cases; the log rows on each route; a failed log write rolling the change back on the admin API, `save_model`, `set_site_admin`, `ensure_site_admin` and `createsuperuser`; neither flag in the Django admin forms; `/auth/me/` and `/auth/user/` ignoring both flags.
- `accounts/tests/test_admin_staff_target_rules.py`: all-content accounts in the Django admin.

## Rule 17: Changing the outbound-mail configuration is superuser-only

**Rule.** Only an active superuser changes the instance's email settings. A site
admin who isn't a superuser, including one holding `can_access_all_content`,
can read them and send a test email, and nothing else. No route accepts
server overrides from a non-superuser.

**Why.** The settings are a higher-trust configuration than the rest of the site-admin surface, and the all-content flag is kept separate from it (Rule 16).

| Surface | Entry point | Enforced via |
|---|---|---|
| Admin API (change) | `accounts/admin_views.py` `AdminEmailSettingsView.patch` | `accounts/permissions.py` `IsSiteAdminReadOrSuperuserWrite`: any non-safe method needs an active superuser, else `403` |
| Admin API (read) | `AdminEmailSettingsView.get` | Any site admin (same permission class, safe methods) |
| Admin API (test send) | `accounts/admin_views.py` `AdminEmailTestView.post` | Site admin; own address, stored configuration |
| Mail host check | `visiban/mail.py` `smtp_host_refused`, `build_smtp_backend`; `accounts/admin_views.py` `SiteEmailSettingSerializer.validate` | Refused with `400` on save, and again at send and test time |
| Django admin | `accounts/admin.py` | Doesn't register `SiteEmailSetting` |
| Admin panel | `frontend/src/components/Admin/EmailSettingsSection.tsx` | Convenience only: the Admin API row enforces the rule |
| MCP, imports | `mcp_server/tools.py` | Don't write the settings |

**Admin API (test send):** it sends to the caller's own address through the stored configuration, and accepts no host, port or recipient from the body.

**Mail host check:**

- A host entered in the admin UI that is, or resolves to, a loopback, link-local, metadata or non-routable address (`visiban.egress.classify_ip` classes `sensitive` and `never`) is refused; at send and test time the code is `config_unusable`.
- RFC 1918 ranges stay allowed.
- Operator opt-out `SMTP_ALLOW_PRIVATE_HOSTS`; the environment configuration is never checked (#1878; `accounts/tests/test_smtp_host_check_1878.py`).

**Admin panel (email settings):** fields are disabled and Save is hidden when `is_superuser` isn't `true`.

Coverage: `accounts/tests/test_email_settings.py` `EmailSettingsSuperuserOnlyTests`.

## Rule 18: Deleting a group and transferring its ownership need an admin membership on that group

**Rule.** Deleting a group and transferring its ownership are refused unless the
caller owns the group and holds the `admin` role on that group's own membership
row.

- Ownership alone doesn't qualify, and neither does a membership on a descendant or an ancestor.
- A site admin with `can_access_all_content` may still delete a group.
- A group whose owner lost the admin row is repaired through the Rule 11 repair path (a superuser's ownership transfer), not through its owner.

**Why.** A well-formed group always gives its owner a direct admin row (Rule 11),
so the extra check changes nothing for well-formed data. It closes the case where
that row was removed by bad data: the owner's remaining access is then through a
membership elsewhere in the tree, and the two actions shouldn't be reachable on
the strength of the stale `owner` column.

| Surface | Entry point | Enforced via |
|---|---|---|
| Group delete (REST) | `groups/views.py` `GroupViewSet.destroy` | `_is_owner_with_admin_membership`, or `can_access_all_content`; refused with `403` |
| Group ownership transfer (REST) | `groups/views.py` `GroupViewSet.transfer_ownership` | `_is_owner_with_admin_membership`; refused with `403`. `transfer_group_ownership` then re-checks the owner under the group row lock |
| Group ownership transfer (Django admin) | `groups/admin.py` `GroupAdmin` transfer action | Superuser only; it is the repair path and doesn't use this check |

**Group delete (REST):** the `403` carries the same `{detail}` body as for a non-owner. The owner is checked again under the row lock.

Coverage: `groups/tests/test_group_owner_admin_membership_2114.py`.

## Rule 19: A planned child is released by a system write, not by a role on the child board

*Since 1.3 (#2371).* When a parent card reaches (or skips past) the column a
planned child is needed at, the child is released even if the person who moved
the parent holds no role on the child's board. The release is a system write
caused by the link:

- It sets `CardParentLink.planned_released_at` with a conditional update (claimed once) and writes one `planned_released` history row with no actor and no reference to the parent, its board, its column or the mover.
- It grants the mover no read or write on the child board, and the child board's readers learn only that the child is now needed (the accepted disclosure, as for `card.parent_changed`).

Changing Needed by hand is an ordinary write:

- It takes member on the child's board, plus member or higher on the parent's board to choose a column (the choices are its column names; the same `LINK_WRITE_ROLES` predicate Add child applies).
- So a parent-board viewer, or a reader who cannot open the parent, may only set Now.
- It locks the child and the parent card, pk-ordered, before reading the link (the link-write lock order), so a parent moving past the chosen column is judged after its move commits.

History rows that a parent-board action writes on the child (release, column
deleted) carry no actor.

| Surface | Entry point | Enforcement |
|---|---|---|
| REST and MCP move | `boards/services/cards.py` `_move_card_attempt` | Calls `planned_children.release_on_move` after the move, inside its transaction |
| Column delete | `boards/views/columns.py` `ColumnViewSet.perform_destroy` | `planned_children.clear_for_deleted_column` locks the still-planned link rows, releases them (`planned_released_at`, so the Stale clock restarts) and records "Needed: Now" with no actor, then `SET_NULL` |
| Manual Needed | `boards/views/cards.py` `CardViewSet.needed` | `planned_children.set_needed`: child-board role, parent-board role for a column |
| Django admin card save | `boards/admin.py` `CardAdmin.save_model` | a same-board column change calls `planned_children.release_on_move`, as a move does (the only column write outside `_move_card_attempt`) |
| Column delete | `boards/views/columns.py` `ColumnViewSet.perform_destroy` (history) | the `needed_changed` "column deleted" row has `actor=None`: the deleter is a parent-board admin |
| Manual Needed (lock) | `planned_children.set_needed` | `card_links.lock_card_and_link_peers` (child and parent, pk order) before the link read |
| Reads | `card_links.parents_for_viewer(planned=...)` | `needed_at_column(_name)` only with a role on the parent's board |
| Reads: the parent's Children tab (#2553) | `card_links.children_for_viewer` | Each row carries only `planned`, never `needed_at_column(_name)` |
| Reads: the parent's `children_rollup` (#2551) | `card_links.rollups_for_viewer` | Planned keys only for a viewer who can open the child board |
| Reads: Children mode (#2370) | `children_view.children_view_for_viewer` | Planned values only for rows whose child board the viewer can open |
| History / activity feed | `CardActivitySerializer` (`GET .../cards/{id}/activity/`) | Rows carry only a cause code and `planned`/`now` or the due date |
| WebSocket | `card.parent_changed` and `card.moved` | Ids only (`card_ids`), unchanged |
| Share link, export, MCP | `PublicCardSerializer`, `import_export.py` export, `mcp_server/tools.py` `_serialize_card` | take no planned context and omit all six planned fields (`planned`, `needed_now`, `needed_at_column`, `needed_at_column_name`, `planned_released_at`, `needed_now_reason`) |
| Group export and import (#2972) | `boards/views/group_bundle.py` | Export takes the planned values from `parents_for_viewer(planned=...)` |
| Django admin column save and delete (#2637) | `boards/admin.py` `ColumnAdmin.save_model`, `delete_model`, `delete_queryset` | The same helpers as REST |
| Column reorder (#2553) | `boards/views/columns.py` `ColumnViewSet.reorder` | `planned_children.release_on_reorder(board)` inside the reorder transaction |
| Share link: a planned child's date (#2553) | `frontend/src/pages/ShareBoardPage.tsx` | No change |
| Stale / Overdue parity (Rule 10) | `card_signals.planned_link_exists`; `serializers._annotate_is_stale` / `_row_is_stale` | Applied on every server surface that computes Stale, Overdue or Due soon |

**REST and MCP move:**

- It finds the pulled-child and parent-reached rows by the link rows in one query, never by the board's `cards_can_have_children` flag, so a leftover parent on a flag-off board (#2446) releases its planned children (Rule 7's per-card two-tier note).
- The query is skipped for a side the move's own `announce_parent_changed` / `announce_children_changed` read found empty, under the card's row lock.
- The target column's position and board are read in that query, under the move's column lock, never from the column object loaded before it (#2635), so a move queued behind a column reorder judges release by the committed order.
- Tests: `test_planned_release_column_paths_2635.py` `ParentMoveQueuedBehindReorderTests`.

**Reads (`parents_for_viewer`):**

- An absent viewer fails closed.
- `needed_now_reason` (`parent` / `cancelled`, from the same link row) goes to every reader of the child: it is the cause only, the same fact the hidden-parent wording "the parent moved on" already discloses, and names no parent, column or mover.

**Reads: the parent's Children tab (#2553):**

- `planned` is the child's own state, from the link row the read already joins.
- Rows exist only with a role on the child board, and an absent or anonymous viewer gets the hidden branch (no rows), failing closed.
- Tests: `test_planned_children_2371.py` `ChildrenReadPlannedTests`.

**Reads: the parent's `children_rollup` (#2551):**

- The keys are `planned_due_dates` (child data) and `needed_not_started` (names parent-board columns).
- A viewer without access, and an absent or anonymous one, gets the count-only `{visible: false, total}` with neither key, failing closed.
- Tests: `test_planned_children_2549.py` `PlannedRollupTests.test_hidden_child_board_gets_the_count_only` and `test_absent_viewer_fails_closed_without_planned_keys`.

**Reads: Children mode (#2370):**

- The route is REST `GET /boards/{id}/children-view/`.
- `planned` and `planned_only` (rows, lanes, `board_total`) and each child's `planned` are computed only for rows whose child board the viewer can open (`get_board_roles` on every call).
- A locked row gets `planned: null` and `planned_only: false`, its children reach no lane or board count, an absent or anonymous viewer gets every row locked, failing closed, and share links carry none of it.
- Tests: `test_children_view_2370.py` `ChildrenViewPlannedTests.test_planned_children_on_a_hidden_board_never_reach_any_count` and `ChildrenViewAccessTests.test_absent_viewer_fails_closed`.

**History / activity feed:**

- The rows are `planned_released` and `needed_changed`; the cause codes are `parent_reached`, `pulled`, `created`, `manual` and `column_deleted`.
- They carry no parent, board, column or person, except the actor of a manual or create write made on the child board itself.

**WebSocket:**

- `card.parent_changed` comes from `announce_parent_changed`, `clear_for_deleted_columns`, `release_on_reorder` and `set_needed`.
- Clients re-read the planned fields over REST, where they are gated per viewer. No planned field is added to any frame.

**Group export and import (#2972):**

- The export takes `needed_at_column` (by name) and `planned_released_at`, for a link whose two boards the caller exports, so the caller has a role on the parent's board.
- The import restores both as stored values, on new boards only: it is not a release, writes no history row and sends no frame.
- A column that is not on the parent's board drops the link.

**Django admin column save and delete (#2637):**

- A `position` or `board` change takes the reorder's locks (board row, then the board's columns `FOR UPDATE` in pk order) and calls `release_on_reorder` after the write.
- A delete calls `clear_for_deleted_column` (a bulk delete `clear_for_deleted_columns`, one pk-ordered link lock) before `SET_NULL`.
- A `board` re-point calls it with `detach=True`, since a Needed column off the parent's board can never be reached.
- Same actorless rows and ids-only pings.
- Tests: `test_planned_release_column_paths_2635.py` `AdminColumnWritesReleasePlannedTests`.

**Column reorder (#2553):**

- The release runs after the new positions are written, under the column locks (board row, then columns; the link rows last, as in the column delete).
- It releases each still-planned link whose Needed column is on the board and now sits at or before its parent's column, with the same actorless `planned_released` row as a parent move and a `card.parent_changed` ping (ids only) to each child board.
- The admin who reorders may hold no role on the child board, and gets none from it. A reorder that crosses nothing releases nothing.
- Tests: `test_planned_reorder_share_2553.py` `ReorderReleaseTests`.

**Share link: a planned child's date (#2553):**

- The share page prints the plain `due_date` and never derives Overdue, so a planned child cannot look overdue there.
- No planned field is added (the six above stay off the share link) and the date is not hidden. Rule 19 is unchanged.

**Stale / Overdue parity (Rule 10):**

- `card_signals.planned_link_exists` is the one predicate; `not_planned_q` negates it for `overdue_q` and `notify_due_soon`.
- `serializers._annotate_is_stale` / `_row_is_stale` hold the SQL and per-row Stale rule: planned never stale, released clock = max(last move, release).
- Owner decision (#2371): applied on every surface that computes Stale, Overdue or Due soon on the server, so `is_stale` and Overdue never differ between REST (with or without the planned context), the card query, the share link, `notify_stale_cards`, `notify_due_soon` and `health_compute.lane_counts`.
- On the share link, export and MCP the predicate is a boolean EXISTS plus the child's own release time keyed on the card, never a parent id or column (`test_card_link_transport_parity.py` `PLANNED_CLOCK_SQL` allows exactly that shape).
- Export and MCP emit no Stale or Overdue value.
- Tests: `test_planned_children_2371.py` `StaleOverdueParityTests`.

## Rule 20: Analytics replays are admitted through one gate on every transport

*Since 1.3 (#2428).* Every request that replays a board's history through
`flow_metrics.load_*` takes a slot from
`boards.services.analytics_admission.analytics_slot` first, on every
transport, and counts its movement rows against one budget: held rows against `ANALYTICS_MAX_MOVEMENTS`, rows a pass folds and drops against a fixed ceiling of `STREAMED_ROWS_MULTIPLE` times it.

The order is fixed: authorize the board (Rule 7's `404`), validate parameters
(`400`), then take the slot, so a refusal never answers for a board the caller
cannot see.

The slot:

- It is keyed on the user (`user.pk`, never the token).
- It is released in `try`/`finally` (also when putting the session setting back raises).
- It is counted in-process and never in the cache.
- An absent or anonymous user is never admitted. No caller is exempt, site admins included.

The deadline:

- An admitted request runs at most `ANALYTICS_MAX_SECONDS`: every query it starts inside the slot checks the deadline first and, on PostgreSQL, runs under a `statement_timeout` of the time left (never looser than the session's own).
- `Ticket.count_rows` reads the clock every `DEADLINE_CHECK_ROWS` rows; past the deadline the request ends with `AnalyticsTimedOut` and the same `finally` frees the slot.
- A REST request whose client disconnects ends at the same checks with `AnalyticsAbandoned` (#2846, `visiban/client_disconnect.py`).
- That signal is an addition, never the bound: with no signal (MCP, a direct caller) the deadline applies alone. Tests: `test_analytics_disconnect_2846.py`.
- A direct caller's fresh counter has a deadline too.

The refusal bodies (`analytics_busy` `503`, `analytics_timeout` `503`,
`analytics_too_large` `422`) and `Retry-After` are constant: no counts, limits or
queue positions.

| Surface | Entry point | Enforcement |
|---|---|---|
| REST | `boards/views/analytics.py` `BoardAnalyticsMixin`: `summary`, `analytics`, `metrics_cycle_time`, `metrics_swimlanes`, `metrics_throughput`, `metrics_cumulative_flow` (with and without `date`), `metrics_wip_age`, `metrics_dwell`, `metrics_blocked`, `metrics_attention`, `metrics_overview` | `_analytics_slot(request, board, "<action>")` after `get_board_for_user` and parameter validation; waits a bounded time, then `503` |
| MCP | `mcp_server/tools.py` `board_flow_metrics`, `aging_cards`, `needs_attention` | `analytics_slot(..., wait=False)` after `_resolve_board` and argument validation, inside the tool body; refusals through `_error_payload` |
| Direct service callers (enterprise, management commands) | `boards/services/flow_metrics.py` `_movement_rows`, `analytics_admission.row_counter` | With no active slot, each read gets its own fresh budget and deadline |

**Direct service callers:**

- With no active slot, each read (`_movement_rows`, `_deciding_rows`, `_attach_wait`, the block-row reads) gets its own fresh counter at `settings.ANALYTICS_MAX_MOVEMENTS` (and its streamed ceiling) and a deadline of `settings.ANALYTICS_MAX_SECONDS`.
- It raises `AnalyticsTooLarge` or `AnalyticsTimedOut`, never unlimited, so a call with no slot can hold about twice the budget across its reads.
- A direct caller should take `analytics_slot` so the reads share one ticket.
- Every loop over movement or gate-transition rows (`_movement_rows`, `_deciding_rows`, `_attach_wait`) calls `row_counter().count_rows(n, held=...)`, and so must any new loop over card history rows.

**Counted per process.** The counters are module globals, so they bound one
process.

- Since 1.3 the shipped proxies send the REST actions above to a second process (`ANALYTICS_PROCESS_ACTIONS` in `analytics_admission.py`, the analytics process), while MCP tools stay on the main one.
- A pod can therefore compute up to `2 × ANALYTICS_MAX_CONCURRENT` replays at once, and one user can hold `PER_USER_MAX_IN_FLIGHT` in each process. That is the intended bound: each process has its own memory and CPU, and each limit still holds inside it.
- A proxy without the route keeps everything in one process, as before.
- A new gated REST action must join `ANALYTICS_PROCESS_ACTIONS` and every proxy copy of its regex (`boards/tests/test_analytics_process_routing_2881.py` scans every non-test, non-`mcp_server` module under `backend/` for `analytics_slot` calls and fails until it does).

Tests: `boards/tests/test_analytics_admission_2428.py` (`CoveragePinTests`
fails when a REST analytics action that calls `flow_metrics.load_*` is not
gated, plus the busy, too-large, order, release and absent-input tests) and
`mcp_server/tests/test_mcp_flow.py` (`McpCoveragePinTests` fails when an MCP
tool that calls `flow_metrics.load_*` does not open `analytics_slot`;
`FlowToolsAdmissionTests` covers the refusals; both run only with
`MCP_SERVER_ENABLED=true`).

## Rule 21: Stored file bytes are admitted through the storage budget on every writer

*Since 1.3 (#2418).* Every write that stores file bytes a user supplied on a
card calls `boards/services/storage_budget.py` `storage_budget_refusal(board_id,
incoming_bytes)` inside the `transaction.atomic()` block that stores them, after
the card row lock and any per-card quota and before the insert, and stores
nothing when it returns a refusal.

One writer checks after its insert instead: the import with files creates its
board in the same transaction and checks last, just before COMMIT, with
`board_is_new=True` (#3355), so its file writes do not run under the instance
lock. A refusal rolls back the rows and its written files are removed.
It charges the sum of its rows' `size`, the unit the usage sums read, not the
bytes it wrote: rows that share one stored copy count once each (#3464).

- The refusal's `code` (`board_storage_quota_exceeded`, `instance_storage_quota_exceeded`) is the stable error code on every transport.
- The usage is read under transaction-scoped advisory locks (board, then instance; lock order card row -> board -> instance), so two writes to different cards cannot both take the last bytes.
- The helper fails closed: no board, a size that is not a non-negative int, or a call outside a transaction raises, with the budgets on or off.
- The refusal names the limit, never the usage.

Why it is a rule: the budget is only a bound if no writer skips it, and the next
file writers (paste or drop into a card, images in comments, import with files)
each add a new surface.

| Surface | Entry point | Enforcement |
|---|---|---|
| REST attachment upload | `boards/views/cards.py` `CardViewSet.attachments` (`POST`) | `storage_budget.storage_budget_refusal(board.id, file.size)` after `lock_card_for_write` and `_attachment_quota_error`; a refusal is `400` with `StorageBudgetRefusal.as_body()` |
| Board import with files (archive) | `boards/views/import_export.py` `BoardImportExportMixin._import_archive` / `_import_json`, `boards/services/board_archive.py` | Since #2897: after the per-card quotas, `board_archive.charge_daily_allowance` (per-user rolling 24 h, its own advisory lock), then, since #3355, `storage_budget_refusal(board.pk, stored_bytes, board_is_new=True)` once for the whole archive as the last step of `_write_json_board`, inside the import's `transaction.atomic()` and after the files are written and inserted, so the instance lock is held only until COMMIT; a refusal rolls the import back and the files already written are removed in `finally` |
| Board import (JSON, CSV, Trello) | `boards/views/import_export.py` `BoardImportExportMixin.import_board`, `import_trello` | Store no files: a JSON file's attachment entries without an archive are skipped, CSV and Trello create no `CardAttachment` rows |
| MCP | `mcp_server/tools.py` | No tool stores files today |
| Django admin | `boards/admin.py` `CardAttachmentAdmin` | Exempt: site admins only (staff-only, loopback-by-default surface), like the per-card caps (#2007, #2376) |
| Management commands | `boards/management/commands/seed_demo_data.py`, `benchmark.py` | Exempt: operator-run, no user-supplied bytes |
| Schemathesis fixtures | `schemathesis_hooks.py` | Exempt: test fixture data, never reachable from a request |
| Card move, copy and duplicate | `boards/views/cards.py`, `boards/services/cards.py` | Carry no attachment bytes between boards today |

**Board import with files (archive):**

- The call comes after the per-card quotas and `board_archive.charge_daily_allowance` (per-user rolling 24 h, its own advisory lock), as the last step of `_write_json_board` inside the import's `transaction.atomic()` and after the files are written and inserted, so the instance lock is held only until COMMIT (#3355).
- A refusal rolls the import back and the files already written are removed in `finally`.

**Card move, copy and duplicate:** a card never changes board, and copies do not copy files. A writer that moves or copies files to another board must charge the destination board through the helper.

Tests: `boards/tests/test_storage_budget_2418.py`:

- `CardAttachmentWriterEntryPointTests` scans backend source for every `CardAttachment` writer and fails, naming the file and this rule, when one outside the exempt list does not call `storage_budget_refusal` in the same function.
- Also: refusal codes, per-board and instance scope, order after the per-card quota, `0` off, lowered budgets keep files, absent-input and outside-transaction guards, and the PostgreSQL races for a board's and the site's last bytes.

`boards/tests/test_import_archive_concurrency_2897.py` (`ImportStorageBudgetConcurrencyTests`, #3355): an upload completes while an import writes its files, and two imports racing for the site's last bytes leave one board and only its files.

## Rule 22: Outbound TLS trust anchors are operator-only

*Since 1.3 (#3001).* The set of root CAs the server trusts for outbound TLS is
the public roots (certifi; the system store for SMTP) plus, optionally, the PEM
file named by the `OUTBOUND_TLS_EXTRA_CA_FILE` environment variable, read at
startup.

- Nothing else adds a root: no database row (`SiteSetting` or any other), admin screen, API field, MCP tool, import or request value.
- The extra roots are added, never put in the public roots' place, and every outbound TLS client the backend runs trusts them through `visiban/tls_trust.py`.
- Hostname verification is never relaxed to make a chain verify.

Why it is a rule: a root CA is a man-in-the-middle position over every outbound
credential (webhook secrets and payloads, the OIDC client secret and tokens, Git
provider tokens, SMTP credentials). If an application role could set one, a site
admin could read other users' tokens. Only the operator, who already holds every
one of those secrets, may.

| Surface | Entry point | Enforced via |
|---|---|---|
| Configuration | `visiban/settings.py` `OUTBOUND_TLS_EXTRA_CA_FILE` | Env var only; `tls_trust.validate_bundle` refuses a bad file at import |
| Webhook delivery and test sends | `visiban/egress.py` `guarded_post` | `tls_trust.client_context()`: a fresh context with certifi plus the extra roots, passed as `ssl_context`; the address pin, `server_hostname` and `assert_hostname` unchanged (Rule 15) |
| OIDC and social sign-in (token, user info, JWKS) | `accounts/adapter.py` `SocialRegistrationAdapter.get_requests_session` | `tls_trust.requests_kwargs()`: a per-request `verify=` that wins over `REQUESTS_CA_BUNDLE` |
| Git Lens provider fetches | `git_lens/providers.py` `_provider_get` | `tls_trust.requests_kwargs()` |
| SMTP | `visiban/mail.py` `ExtraCATrustSMTPBackend.ssl_context` (base of `VettedAddressSMTPBackend`), `build_smtp_backend` | `tls_trust.add_extra_roots()` on Django's context |
| Admin API, Django admin, MCP, imports | `accounts/admin_views.py`, `accounts/admin.py`, `mcp_server/tools.py`, `boards/views/import_export.py` | Write no trust anchor; MCP makes no outbound call |

**Configuration:**

- A missing, unreadable, key-bearing or unparsable file is refused with a fixed reason that never echoes the file.
- Helm mounts it read-only from an operator ConfigMap or Secret (`backend.outboundTls.extraCA`).

**SMTP:** an explicit `EMAIL_BACKEND` override builds its own context and is outside the rule (#3003).

Tests:

- `boards/tests/test_outbound_tls_coverage_3001.py`: `OutboundTlsCoverageTests` fails on any non-test HTTP or SMTP client call site outside the wired files, and on a wired file that stops calling `tls_trust`.
- `boards/tests/test_tls_trust_3001.py`: fixed-reason failures with a planted sentinel, settings-time failure in a subprocess, the unset path, a real `requests` handshake, the adapter, Git Lens and SMTP.
- `webhooks/tests/test_egress.py` `ExtraCATrustTests`: extra root delivered, additive to certifi, unrelated root and wrong hostname refused, unset pool kwargs unchanged.

## Rule 23: Account-state changes and site invite links are recorded on every admin route

*Since 1.3 (#1129).* Every actual change of a user's `is_active` and every site
invite link an administrator creates, emails or revokes writes an
`AdminActionLog` row in the transaction that makes the change, through
`accounts/models.py` `record_account_state_change`, `record_invite_link_created`
and `record_invite_link_revoked`.

- A resubmitted `is_active` value writes no row.
- A deactivation's revocation of the account's pending site invite links is counted in that row's `site_invite_links_revoked`, not logged link by link.
- So is the revocation that comes with losing site admin: the `user.site_admin_revoked` row carries the same count on the admin API, the Django admin and `set_site_admin --revoke` (a demotion that comes with a deactivation leaves the count to the deactivation row).
- The metadata names the account by id and username and a link by id; it never holds a token, a token prefix or an emailed link's recipient address.

Why: a deactivation locks someone out and an invite link lets anyone who holds it
join, so both must be attributable after the fact, and a log that stored the
token would itself be a way to redeem it.

| Surface | Entry point | Enforced via |
|---|---|---|
| Admin API | `accounts/admin_views.py` deactivate endpoint, `AdminUserDetailView.patch`; site invite create, send and revoke views | The helper runs in the request's transaction with source `admin_api` |
| Django admin | `accounts/admin.py` `VisibanUserAdmin.save_model` | `record_account_state_change` with source `django_admin`, diffed against the `is_active` read under the row lock |
| Management commands | none write `is_active` | Outside the threat model as for Rule 16 |
| MCP, WebSocket | `mcp_server/tools.py`, `accounts/ws_auth.py` | Write neither `is_active` nor an invite link |

**Admin API:** a failed log write rolls the change back. The revoke locks the link row (`select_for_update`) so two requests log one revocation.

The admin Users page's bulk actions (#3185) send one request per account to the deactivate endpoint and `AdminUserDetailView.patch`, so each account gets its own row through the routes above. Do not add a server-side bulk endpoint without listing it in this table and in Rule 2's.

Coverage: `accounts/tests/test_privilege_audit_1129.py`.

## Rule 24: A legacy personal access token is refused on every transport once the cutoff is on

*Since 1.3 (#1571).* A personal access token created before 1.2 (`scopes IS
NULL`) carries its owner's full authority.

With `PAT_REFUSE_LEGACY_TOKENS` on, every transport that accepts a personal
access token refuses it with the same plain `401`, not only REST; a second
transport that kept honoring it would keep the unscoped authority the cutoff
exists to end. With the setting off, REST marks the response
`Deprecation: @1793404800`.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST | `accounts/authentication.py` `resolve_personal_access_token` (called by `PATAuthentication`) | Refuses a token with unset scopes when the setting is on, after the expiry and inactive checks; with it off, logs the use and the deprecation middleware marks the response |
| WebSocket | `accounts/ws_auth.py` token re-check | Re-applies the refusal (`pat.scopes is None and legacy_tokens_refused()`), so a socket opened with a legacy token closes at its next re-check |
| MCP | `mcp_server/auth.py` | Resolves the token through `resolve_personal_access_token`, so the same refusal and message apply |
| Maintenance mode | `visiban/middleware.py` admin bypass | Resolves the token through `resolve_personal_access_token`, so a refused token cannot act as an admin during maintenance |

Coverage: `accounts/tests/test_legacy_token_sunset_1571.py`.

## Rule 25: A direct group role is never written below an inherited admin role

**Rule.** A direct `GroupMembership` role may not be written lower than an
`admin` role the same user inherits from an ancestor group (any ancestor within
the capped walk, not only the parent).

- Writing `admin`, or any role where no ancestor grants admin, is allowed.
- Re-saving a row's unchanged role is not a write.
- Existing rows are left as they are, and a move that leaves a direct role below a newly inherited admin is tolerated: the rule governs role writes, not the later context of a row.

**Why.** Group admin rights count an admin role anywhere in the chain
(`user_is_group_admin`), but board roles are nearest-wins (`get_board_role`).
A direct `viewer` row under an inherited `admin` would leave the person
administering the group while seeing its boards as a viewer: two answers to
"what is their role here", and the Access tab could not show one true effective
role. Lowering below an inherited `member`, `collaborator` or `viewer` stays
possible and is shown as "lowered here".

| Surface | Entry point | Enforced via |
|---|---|---|
| REST member role change | `groups/views.py` `GroupViewSet.update_member` (PATCH) | `groups/services.py` `set_member_role` calls `refuse_role_below_inherited_admin` before writing; the view answers `400` with `code: below_inherited_admin` |
| Ownership transfer (REST and Django admin) | `groups/services.py` `transfer_group_ownership` | Writes `admin` only, through `set_member_role` and the previous owner's admin row, so the rule cannot refuse it |
| Invite link join | `groups/views.py` `JoinGroupView.post` | Calls `refuse_role_below_inherited_admin` before `get_or_create`, when no membership exists yet; a refusal answers `400` with the same code and leaves the invite unconsumed |
| Invite-only registration and its confirmation grant | `groups/invite_registration.py` `_grant_membership` | Same check before `get_or_create`; a refusal raises `InviteTokenError` with the code, rolling back the claim |
| Group create | `groups/views.py` `GroupViewSet.perform_create` | Writes the creator's `admin` row only |
| Member add, JSON/CSV import, Trello import, MCP, Django admin | — | No path writes a group role (there is no direct member-add endpoint, imports place boards, not group memberships, and the Django admin has no membership inline) |
| Move (re-parent) | `groups/moves.py` `reparent_group` | Not a role write; deliberately not checked (see the rule) |

The shared check is `groups/services.py` `refuse_role_below_inherited_admin`,
outside `visiban/authorization.py` beside the role writer it guards, a deviation
from step 5 of [How to add a rule](#how-to-add-a-rule). It denies when an input
is absent (`ValueError`). The check reads the ancestor chain without locking
it, so an admin role granted on an ancestor concurrently with a demotion here
can let one demotion through; that outcome is the same one a move may leave and
is tolerated for the same reason.

Coverage: `groups/tests/test_group_access_roles_3034.py`, including
`MembershipCreatorScanTests`. Its AST scan walks every non-test, non-migration
backend module that mentions a membership and fails on a function not listed in
`KNOWN_MEMBERSHIP_CREATORS` (keyed by qualified name, `file:Class.method`, so two
functions of one name in a module cannot hide each other) that does any of these, by name:

- `create`, `get_or_create`, `update_or_create` or `bulk_create` on `GroupMembership` or a `memberships` related manager (not a board's)
- constructs `GroupMembership(...)` with a role
- calls `.update(role=...)` on such a queryset
- assigns `<...membership...>.role =` in a module that handles `GroupMembership`

It checks that the listed non-admin writers call the shared check. It is a
name-based guess: a role written through a variable not named like a membership,
or by raw SQL, is not seen, and Django admin writes are covered by the admin's own
tests, not this scan.

## Rule 26: Preview as… never resolves the subject's identity for content reads

*Since 1.3 (#3202).* A board admin's **Preview as…** describes how the board
renders for a member. It never reads as that member: the board's content stays
the admin's own read, rendered read-only (as a viewer).

- Only two of the subject's settings are read (`show_column_rules`, `advanced_filters_open`), and only into the descriptor.
- Nothing scoped to the subject's identity is resolved: cross-board links (`children_for_viewer`, `rollups_for_viewer`, `board_flows_for_viewer`), saved filters, stars, notifications and `PER_USER_EVENTS`.
- No session, token or WebSocket ticket is ever issued for the subject.
- A subject that can't be previewed (admin, owner, site admin, all-content user, deactivated, not on the board, the caller) answers one `404` (Rule 7).
- An absent subject is the explicit `default` sentinel, never the caller (#1075).

| Surface | Entry point | Enforced via |
|---|---|---|
| REST | `boards/views/boards.py` `BoardViewSet.preview`, `BoardViewSet.preview_history` | `boards/services/board_preview.py` `resolve_subject` and `build_descriptor` |
| WebSocket | `accounts/ws_auth.py` `issue_ws_ticket` | Mints a ticket for the authenticated caller only; the preview flow calls no ticket, session or token issuer, so the client keeps its own socket and its own `PER_USER_EVENTS` |
| MCP | `mcp_server/tools.py` | Not enforced by code today: no preview tool exists |

**REST:**

- There is one `SubjectNotPreviewable` → `404` for every refusal.
- `build_descriptor` reads the two settings off the subject row and returns plain values; the view serializes it with `BoardPreviewDescriptorSerializer` and never passes the subject as `request.user` or as a serializer context reader.
- Board admins and all-content users only (`PREVIEWER_ROLES`: `admin`, `site_admin`), `403` below admin, `404` without access.
- The refusals share status and body; their query counts differ (an inactive or privileged account is refused before the role lookup), which only a board admin could observe, about ids they can already see as members.

**MCP:** every tool resolves the token's own user. A preview tool added later must go through `resolve_subject` / `build_descriptor`, add a test, and update this row.

Tests: `boards/tests/test_board_preview_3202.py` (role × field, uniform `404`, absent input, no notification, activity or event written, history admin-only, the shared column-rules case table).

## Rule 27: Rich-text link and image rules hold on every writer

*Since 1.3 (#2896, #3268).* A comment stored as `markdown` and every card
`description` render links and images, so every writer holds them to the same
rules:

- A link target is `http`, `https` or `mailto`.
- An image source is `attachment:<id>` naming an inline upload (`source` `description` or `comment`) of the same card, or `attachment:missing`.
- A comment refuses reference-style links and definitions.
- A description accepts a definition only when its target is one a link may have (with no reference-style image beside one), so plain bracket text written through the API before 1.3 still saves.
- A comment holds no raw HTML outside code, and a description holds none of the tags that link to or load something.
- A writer that brings no files (an import) unmaps every `attachment:<id>` image to `attachment:missing`, so an id from another instance never comes to name a file uploaded here later.

Why it is a rule: the renderer's sanitizer is the last line, and each new writer
(an import format, an MCP tool) is a way around the serializer that the REST
rules alone do not cover.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST comment create and edit | `boards/views/cards.py` `CardViewSet.comments`, `comment_detail` | `boards/rich_text.py` `comment_body_errors` (through `CardCommentSerializer.validate` and the edit path); `400` on `body` |
| REST card create and update | `boards/views/cards.py` `CardViewSet` | `CardSerializer.validate_description` → `rich_text.description_body_errors`; an unchanged description is not re-checked |
| MCP | `mcp_server/tools.py` `create_card`, `update_card` | The same `CardSerializer`; no MCP tool writes comments today |
| JSON import | `boards/views/import_export.py` `BoardImportExportMixin.import_board` | `rich_text.imported_comment` and `rich_text.imported_description` |
| CSV import | `boards/views/import_export.py` `BoardImportExportMixin.import_board` | Descriptions: `rich_text.imported_description`; CSV carries no comments |
| Trello import | `boards/services/trello_import.py` plan builder, `import_trello` | Descriptions: `rich_text.imported_description` before the length cut; attachment links are written as `http(s)` Markdown links only |
| Card copy and duplicate | None today: no endpoint or MCP tool copies or duplicates a card | A future copy path must not carry `attachment:<id>` images verbatim without this rule's review: an id names a file of the source card, which the renderer and the same-card check do not resolve on the copy |

**JSON import:** both helpers unmap ids. A comment body that breaks the rules is stored as `plain`.

Imported descriptions are unmapped but not otherwise checked: a link or raw tag
the description rules refuse is kept as written and left to the renderer's
sanitizer (`rehype-sanitize` and `richUrlTransform`), as before 1.3.

Tests: `boards/tests/test_comment_body_format.py`, `boards/tests/test_description_rich_rules_3268.py`, `boards/tests/test_import_description_refs_3268.py`.

## Rule 28: An admin-only swimlane field's thresholds reach board admins only

*Since 1.3 (#2217).* A swimlane custom field's definition (name, type, choices,
the `is_admin_only` flag itself) reaches every board role: that is the 1.x
contract.

- Its values, when `is_admin_only` is true, reach `admin` and `site_admin` only, and so does its threshold config (`threshold_direction`, `threshold_warn`, `threshold_alert`, `threshold_warn_days`, `threshold_alert_days`).
- Every other reader gets the five keys with their "off" values, so the response shape does not depend on the role.
- An unknown role redacts, and so does a definition that does not say `is_admin_only: false`.

Why it is a rule: a threshold states what the admins consider a bad value for a
field whose values they chose not to share, and one definition reaches readers on
five transports, so a gate on one of them only moves the leak.

The shared implementation is `boards/permissions.py`
`without_admin_only_lane_thresholds` (one definition) and
`without_admin_only_lane_threshold_config` (an event payload of either shape).

| Surface | Entry point | Enforced via |
|---|---|---|
| REST list, retrieve and write responses | `boards/views/swimlane_custom_fields.py` `SwimlaneCustomFieldDefinitionViewSet` | `SwimlaneCustomFieldDefinitionSerializer.to_representation` with `context["role"]` |
| REST list ordering | the same viewset's `ordering_fields` | The threshold fields are not listed: sorting by them would reveal their order |
| REST full board | `boards/views/boards.py` `BoardViewSet.full` | The nested serializer, with the role the view puts in the context |
| Board WebSocket | `boards/consumers.py` `BoardConsumer.board_event` | The event helper with the subscriber's re-resolved role, after the access re-check, on `LANE_FIELD_DEFINITION_EVENTS` (`swimlane_custom_field.created`, `.updated`, `.reordered`, `.bulk_updated`) |
| Change feed | `boards/serializers.py` `BoardEventSerializer.to_representation` | The event helper with the reader's role and `shareable_swimlane_field_ids`: the field's current flag decides, so a row stored while the field was shared does not replay its thresholds |
| Outbound webhooks | `webhooks/dispatch.py` `_deliver` | The change feed's serializer at the fixed `viewer` role |
| Broadcast writers | `boards/views/swimlane_custom_fields.py` `perform_create`, `perform_update`, `reorder`; `boards/services/lane_field_tiers.py` `materialize` | Opt in to the unfiltered row with `BROADCAST_PAYLOAD_CONTEXT_KEY`, so admins' open tabs keep the config; the consumer and the feed redact it |
| Board and group export | `boards/views/import_export.py` `_json_export_document`, called by `BoardImportExportMixin.export` and `boards/views/group_bundle.py` `export_group_bundle` | An admin-only definition is left out of a non-admin's file whole |
| Public share link | `boards/views/share.py` | Carries no swimlane field definitions |
| MCP | `mcp_server/tools.py` | Returns no swimlane field definitions |

**REST list, retrieve and write responses:**

- `context["role"]` is set in `get_serializer_context`; writes are admin-only.
- The `reorder` response is the unfiltered event payload, after `_require_admin`.

A new surface that serializes a swimlane field definition (a bundle export, a
template, a copy) resolves the reader's role and calls the shared helper, or
leaves admin-only definitions out.

Tests: `boards/tests/test_swimlane_field_thresholds_2217.py` (role matrix on
every surface, absent role and absent flag) and `webhooks/tests/test_dispatch.py`
`RedactionParityTests`.

## How to add a rule

1. Write the rule as a statement of behavior, not an implementation: what must
   be true, on which principals, and why it's a rule.
2. Enumerate every surface that can reach the protected behavior. Start from this
   list and add any new transport: REST, MCP, WebSocket, invite links, JSON and
   CSV import, Trello import, OAuth signup, admin actions, personal access
   tokens.
3. For each surface, read the code and record the entry point (file and function
   or class, no line numbers) and the code that enforces the rule today. Don't
   record a surface as enforcing the rule from memory; open the file.
4. Add the new rule as its own section above, with a table in the same format.
5. If the rule has a shared implementation, put it in
   `backend/visiban/authorization.py` and extend
   `backend/accounts/tests/test_auth_entry_points.py` so the test discovers
   every surface in the rule's table (see
   [Authorization Entry Points](authorization-entry-points.md)). A surface listed
   here and not checked by the test, or the reverse, is a defect in one of the
   two.

    - Exception: Rule 5 already resolves every import format's names through one shared function, `boards/services/trello_import.py` `visible_users` (JSON and CSV reach it through `_resolve_import_users`), and every format enters through the one import mixin. With no second transport for a copy to drift on, it's intentionally outside the enumeration; `boards/tests/test_import_user_scope.py` covers it.
    - Rule 6 isn't in that position: its API surfaces are several call sites of a shared check (`_require_group_admin`, directly or through `resolve_group_for_board_placement`), so the test finds every function that writes `Board.group` and requires it to call the check or be allowlisted. The Django admin form is a separate, staff-only exception.
6. Keep gap tracking out of this page. A surface that needs work is an issue,
   not a row annotation.

When a change adds a new transport or entry point, add it to the table of every
rule that applies to it in the same change.

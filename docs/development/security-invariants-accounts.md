# Sign-in, invite and token rules

This page holds 7 rules of the [Security Invariants Registry](security-invariants.md): account-state gates, consume-once tokens, invite limits, account-change records, legacy tokens, where a session may be started from and which address a sign-in needs confirmed.

**Go deeper:** The registry lists every rule by name and says [how to read a rule](security-invariants.md#how-to-read-a-rule).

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
| OAuth signup and connect | `accounts/adapter.py` `SocialRegistrationAdapter.pre_social_login`, `is_auto_signup_allowed`, `create_account`; `accounts/views.py` `SocialSignupView` (the Welcome step, #1318) | `visiban.authorization.principal_is_active` and `account_state_denial` |
| Provider sign-in start | `accounts/views.py` `ProviderSignInStartView` (#3655) | No gate: the caller is signed out, and starting grants nothing. The account's state is checked at the callback, in the row above |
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
- So each resolves to the project's own view, never a stock dj-rest-auth one.
- Logout (`accounts/views.py` `LogoutView`) is open to anyone and ends the caller's own session and login token. It refuses a personal access token with `403` and deletes nothing, whatever the token's scopes (`accounts/tests/test_logout_credentials.py`).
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

- Signup creates the account in the same flow only when the provider verified the address (`is_auto_signup_allowed`; for any provider, `email_verified` as `true`, the boolean or the text). allauth's GitLab provider reads no such claim, so for a new GitLab identity in the `login` process `_read_gitlab_email_verification` reads `/oauth/userinfo` first and marks the address verified only when `sub` and `email` match the sign-in; any failure leaves it unverified (#3646, `accounts/tests/test_gitlab_email_verified_3646.py`). Existing-account matching in `_handle_email_collision` considers active users only (`visiban.authorization.principal_is_active`).
- Any other signup, invited or not, waits on the Welcome step (#1318). `SocialSignupView` (`/api/v1/auth/social-signup/`) is public and acts only on the attempt stashed in the caller's session:
    - no `authentication_classes`, so `POST` and `DELETE` call `SessionAuthentication().enforce_csrf` themselves
    - the provider and its account id come from the session, never from the request, and the submitted address is always saved unverified
    - the registration mode and invite (`require_signup_open`), the linked identity, and the username and address checks run again on submit
    - an address in use is answered as REST registration answers it (`validators.registration_email_in_use`, `answers_in_use_address_as_new`)
    - tests: `accounts/tests/test_social_signup_welcome.py`
- The provider callback applies the same address rule (`validators.registration_email_in_use`) in `_handle_email_collision`, before the account is created and again under the address lock. It covers the address the account would get as `User.email` and the one the provider is judged on. It applies when the provider verified the judged address, the only case in which the callback creates an account (`is_auto_signup_allowed`); otherwise the Welcome step applies the rule to the address entered there. An address that only this rule refuses (no account's email matches) redirects with `account_exists`, with no `provider` and no connect offered. Tests: `accounts/tests/test_unchanged_username_and_provider_address.py`
- Account creations for one email address run one after the other (#3555). `accounts/signup_lock.py` `lock_signup_email` takes a PostgreSQL transaction-level advisory lock per address, and the address check runs under it, in the transaction that inserts the account:
    - REST and invite registration (`InviteRegisterView.create`), the HTML form (`VisibanSignupView.post`), the provider callback and the Welcome step (`SocialRegistrationAdapter.create_account`), and `POST /api/v1/admin/users/`
    - a user's own email change takes the same lock and runs the address check again under it, with its usual answer: the profile API (`accounts/serializers.py` `UserSerializer.update`), a switch to an address the account has confirmed (`accounts/email_change.py` `request_email_change`), a confirmation link, for a pending change and for the first address of an account without one (`settle_confirmed_address`, #3629), and "Make Primary" on `/accounts/email/` (`VisibanEmailView._action_primary`)
    - a confirmation checks the address and writes the account in one short transaction, before allauth sends `email_confirmed`. An address in use answers `409` and writes nothing: a pending change stays pending, its link keeps working, and no receiver runs
    - a change of address on the Django admin user form runs the registration check (`validators.registration_email_in_use`, excluding the edited account: `email_collides_with_identifier`, plus an address another account has confirmed, active or not; the profile API and **Make Primary** apply the confirmed-elsewhere rule too) as a form error, and again under the address lock in `accounts/admin.py` `VisibanUserAdmin.save_model`, before the user rows are locked (#3638). A save that leaves the address alone is not checked. The form checks under `mandatory` verification too, because it writes `User.email` directly. The add-user page has no address field
    - reactivating an account applies the rule to the names it signs in with (`validators.reactivation_conflict`): refused while another active account has this email as its email or username, or this username as its email. An inactive holder never blocks, and only an inactive-to-active change is checked, so an account that already shares an address can still be edited
        - `PATCH /api/v1/admin/users/{id}/` (`AdminUserDetailView.patch`, `409` with `email_in_use`), which the web app also sends once per account for the bulk action
        - the Django admin user form: `VisibanUserChangeForm.clean` as a form error, and again in `VisibanUserAdmin.save_model`
        - the `PATCH` and the Django admin form lock the email and the username before the user row, and refuse when the locked row has other names than the ones locked. A new route that sets `is_active` does the same
        - `manage.py find_shared_email_accounts` lists active accounts that share an address
    - a username may be an address, so these routes lock it too, in the same `lock_signup_email` call as the address, and compare it with active accounts' emails under the lock (`validators.username_collides_with_email`):
        - registration (REST and HTML) and `POST /api/v1/admin/users/` lock the submitted username
        - a provider sign-up locks it in `SocialRegistrationAdapter.create_account`. The Welcome step answers `400` on `username` and keeps the pending sign-up; the callback drops the provider's username and allauth generates one
        - the Django admin add-user page: `VisibanUserCreationForm.clean_username` as a form error, and again in `VisibanUserAdmin.save_model`
        - a rename: `ChooseUsernameView`, `UserSerializer.update` and the Django admin user form (`VisibanUserChangeForm.clean_username` as a form error, and again in `VisibanUserAdmin.save_model`). A change of case is not compared. On the first two an unchanged username takes no lock and is not written, and the response shows the stored name
    - the operator commands (`createsuperuser`, `ensure_site_admin`) are exempt on purpose: they need shell access and are the recovery route, so an existing row must not refuse them
    - lock order: the address and the username, then the invite row or the user row. A new path that creates an account or changes its address or username takes this lock first
    - a second callback for a provider identity that was just linked, or one whose generated username was just taken, redirects with `oauth_failed`; signing in again works
    - tests: `accounts/tests/test_signup_address_lock_3555.py`, `accounts/tests/test_confirmation_settles_address_3629.py`, `accounts/tests/test_admin_user_email_in_use_3638.py`, `accounts/tests/test_reactivation_address_check.py`, `accounts/tests/test_oauth_signup_atomicity.py`
- A `process=connect` callback for an inactive account, or one with a forced change pending, is refused (`visiban.authorization.account_state_denial`) before anything is linked, with a redirect to the SPA.
- The SPA starts a sign-in with `accounts/views.py` `ProviderSignInStartView` (`POST /api/v1/auth/providers/<provider>/login/`, #3655, [ADR 0041](../adr/0041-provider-sign-in-via-api.md)):
    - public, with no `authentication_classes`, so `initial` calls `SessionAuthentication().enforce_csrf` itself
    - configured providers only, and nothing is read from the query string
    - the pending invite follows the sign-in that is starting (`accounts/adapter.py` `set_pending_invite`): a start without an invite token leaves none pending. allauth's own `POST /accounts/<provider>/login/` and `POST /accounts/google/login/token/` do the same through `accounts/middleware.py` `OAuthInviteTokenMiddleware`; the token sign-in once its double-submit cookie matches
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
| OAuth signup | `accounts/adapter.py` `SocialRegistrationAdapter.create_account`, `_redeem_invite` | Validate and redeem in one transaction |
| Welcome submit (provider signup) | `accounts/views.py` `SocialSignupView.post`; `accounts/adapter.py` `SocialRegistrationAdapter.create_account` | The unique `SocialAccount` (provider, uid) row, inserted in the account's transaction |
| WebSocket ticket | `accounts/ws_auth.py` `consume_ws_ticket` | Single use decided by the return value of `cache.delete()`, which counts only the current key (`visiban/cache_format.py` also deletes the key releases before 1.3 use) |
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
- With email confirmation required with the invited address not yet verified (`grant_awaits_verification`, #1704), the stamp is replaced by a conditional reservation (`reserved_for` set where `used_at` and `reserved_for` are NULL and the link is active, checked by row count): no membership, no `used_at`, and a second sign-up that would wait is refused.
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
- With email confirmation required with the invited address not yet verified (#1704), the claim sets `reserved_for` instead (also conditional on `reserved_for IS NULL`, checked by row count), granting nothing.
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
- With email confirmation required, a group or board invite whose address isn't yet verified is reserved for the account and granted at confirmation (#1704, rows above). A site invite admits the account itself and is consumed at registration in every mode.
- In OPEN and INVITE_ONLY mode the signup mail is sent only after the transaction commits, never under the address lock (#3555) or the invite row locks (#1639) registration holds.
- A send that fails after the commit is logged and the account stands (`201`), and the user asks again through `POST /api/v1/auth/registration/resend-email/` (`ResendEmailThrottle`). With email confirmation required the `201` body still reads "Verification e-mail sent.".

**OAuth signup:**

- A recipient-binding mismatch at redemption (#1678, #1703; site invites through `consume_invite_token`) rolls the account back and redirects with `auth_error=invite_recipient_mismatch`.
- With email confirmation required, a group or board invite is granted at sign-up only when the provider reported the invited address as verified. Otherwise it's reserved and granted at confirmation (#1704).

**Welcome submit:**

- The session stash (`accounts/social_signup.py`) isn't the claim: a cache-only session has no row to lock. Two submits of one attempt both reach `create_account`, and the unique identity row lets one commit.
- The other rolls back its user, address and invite redemption, and gets `410`. It leaves the session unmodified, because the first submit's sign-in replaced that session.
- A submit that loses only the username gets `400` and keeps its attempt and its invite.
- Concurrent test: `accounts/tests/test_social_signup_concurrency.py` (PostgreSQL).

**WebSocket ticket:**

- A redemption whose later checks can't complete (a cache or database outage, #2086) refuses the handshake with `1011` and leaves the claimed ticket spent.
- So single use never depends on whether those checks completed (`TicketAuthMiddleware`; `accounts/tests/test_ws_handshake_outage.py`).

**Group move undo:**

- The conditional update also requires the move's own actor, inside the 10 s window plus 5 s grace, still the group's latest move.
- It is taken after the pk-ordered group chain lock (chain first, then the History row) and inside the move's transaction, so a later authority or guard refusal rolls the claim back.
- A partial unique constraint on `undoes` backs it.
- Concurrent test: `groups/tests/test_group_history_3032.py` `ConcurrentUndoTests`.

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

**Creating an invite with a scoped access token:**

- Creating or emailing a board, group or site invite needs `read` on top of the `write` (site: and `admin`) the route already asks for.
- The six `POST` routes declare `required_scopes = INVITE_CREATE_SCOPES` (`accounts/permissions.py`), enforced by `TokenHasScope`. A new route that creates an invite must declare it too.
- Revoking an invite needs no `read`. Sessions, the login API token and tokens without scopes are unchanged (`accounts/tests/test_invite_create_scopes.py`).

Site invite links (`accounts/admin_views.py` `InviteLinkCreateSerializer`) are
not covered by the role and expiry rules: they grant no board or group role, only registration, and only a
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

## Rule 30: A web page starts a session only from a trusted origin

*Since 1.3 (#3603).* A request that signs the caller in, or registers an account
and signs it in, is accepted from a web page only when the page is on an origin
this instance trusts: the request's own host, or an entry in
`CSRF_TRUSTED_ORIGINS`.

Why: DRF checks the CSRF token only for a caller a session has already
authenticated, and a sign-in is anonymous. The rule compares origins and doesn't
ask for a token, because scripts and native clients post credentials to the same
endpoints and read the API token from the response.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST login | `accounts/views.py` `ThrottledLoginView` | `accounts/session_origin.py` `SessionStartOriginMixin` |
| REST registration, invites included | `accounts/views.py` `InviteRegisterView` | `SessionStartOriginMixin` |
| Welcome step of a provider sign-up | `accounts/views.py` `SocialSignupView` | The CSRF token on every write (`_enforce_csrf`) |
| Provider sign-in start (#3655) | `accounts/views.py` `ProviderSignInStartView` | The CSRF token, checked in `initial` before the throttle and the session; signs nobody in (`accounts/tests/test_provider_sign_in_start_3655.py`) |
| Provider sign-in start at allauth's own URL, and OIDC logout there | `POST /accounts/<provider>/login/`, `POST /accounts/oidc/<provider_id>/logout/` | Django's `CsrfViewMiddleware`, then the API start's per-address limit (`accounts/middleware.py` `ProviderStartLimitMiddleware`; `accounts/tests/test_provider_start_limit.py`) |
| allauth's pages and the Django admin's sign-in | `/accounts/`, `/admin/login/` | Django's `CsrfViewMiddleware` |
| Provider sign-in callback | allauth's OAuth and OIDC callbacks | The `state` value kept in the session that started the sign-in |
| Google one-tap callback | allauth's `LoginByTokenView` | Google posts it from its own origin; the view compares the `g_csrf_token` cookie and field. Counted by `ProviderStartLimitMiddleware` |
| Password reset, address confirmation | `ThrottledPasswordResetConfirmView`, `VerifyEmailView` | Start no session |
| MCP, personal access tokens | `mcp_server/auth.py` | Start no session |
| WebSocket handshake (uses a session, starts none) | `visiban/asgi.py` `OptionalOriginValidator` | `accounts/ws_origin.py` `origin_allowed`, which applies `origin_is_trusted` to the upgrade and also accepts `CORS_ALLOWED_ORIGINS` (`accounts/tests/test_ws_origin.py`) |

**Absent input:** a request with none of `Origin`, `Sec-Fetch-Site` and `Referer`
is allowed on purpose. Browsers put `Origin` on every `POST` and a page can't
remove it, so such a request was not sent by a page. An empty or `null` `Origin`
is refused.

A new route that signs an anonymous caller in uses the mixin, or records why it
doesn't need it in the test's list.

Coverage: `accounts/tests/test_session_origin_3603.py`, which finds every
anonymous `POST` route and compares the origin rule with Django's own.

## Rule 33: Every sign-in route asks for the account's own email to be confirmed

*Since 1.3 (#3649).* With email confirmation required, a sign-in succeeds only
when the account's own email (`User.email`) is a confirmed address of that
account, ignoring case. The refusal emails the confirmation link to that address.

Why: mail, notices and password resets go to the account email, so that is the
address the person has to have confirmed. The rule lives in one helper,
`accounts/sign_in_confirmation.py`, so every route gives the same answer.

Whether confirmation is required has one source too, `accounts/email_confirmation.py`
(#3647): the `EMAIL_VERIFICATION` environment variable when set, then
`SiteSetting.require_email_confirmation`, then `optional`.

- Call `email_confirmation_required()` or `effective_email_verification()`. Don't read
  `settings.ACCOUNT_EMAIL_VERIFICATION` (`None` when the variable is unset) or allauth's
  `app_settings.EMAIL_VERIFICATION` (`mandatory` outside a request, so that system
  checks never query the database).
- allauth and dj-rest-auth follow through `ALLAUTH_SETTING_GETTER`. A request reads the
  stored value once and keeps it, so a change cannot split one sign-up in two.
- A mistyped `EMAIL_VERIFICATION` stops startup.
- The stored value changes only through `accounts/email_confirmation_setting.py`:
  `change_refusal` for the admin API and the Django admin form (asked before the row
  lock and again on the locked row), and `turn_on_after_link`. A new writer calls one
  of them. Turning it on needs an administrator whose own address is confirmed, mail
  that can be delivered (`visiban.mail.account_mail_available`) and no demo mode.
- `turn_on_after_link` is called from `RegistrationAdapter.confirm_email` only, never
  from the `email_confirmed` signal, which provider and operator confirmations send
  too. It replaces a null and nothing else, for the site admin who asked for the link.
- A change of that admin's account email drops their request (`forget_link_request`, from the
  `User` save receiver after the commit), so a link to the new address confirms it and no more.
- `accounts/tests/test_email_confirmation_mode_3647.py` fails on any new raw read.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST login, the demo account included | `accounts/views.py` `ThrottledLoginView` | `accounts/serializers.py` `LoginSerializer.validate_email_verification_status` calls `sign_in_needs_confirmation` |
| allauth's sign-in page, by username or email | `/accounts/login/` | `accounts/adapter.py` `RegistrationAdapter.pre_login` calls `sign_in_needs_confirmation` |
| Returning provider sign-in: Google (one-tap included), GitHub, GitLab, OIDC, and an extension's allauth provider | allauth's callbacks | `RegistrationAdapter.pre_login`. Before it, `SocialRegistrationAdapter._confirm_account_email` confirms the account email when the linked provider reports that same address as verified |
| REST, HTML and provider sign-up, invites included | `InviteRegisterView`, `VisibanSignupView`, `SocialSignupView`, `SocialRegistrationAdapter` | allauth's own verification step: a new account's email is its confirmed address when it has one. `pre_login` leaves a sign-up alone, so its answer stays the same as for an address in use (#1877) |
| Accounts an administrator or a command created | `AdminUsersView.post`, `/admin/accounts/user/add/`, `createsuperuser`, `ensure_site_admin` | Nothing at creation, which starts no session: the address starts unconfirmed, and the first sign-in goes through a route above |
| Django admin's sign-in | `/admin/login/` | Exempt on purpose: staff can still reach the admin when no mail can be sent |
| Password reset, address confirmation, connecting a provider, provider re-authentication | `ThrottledPasswordResetConfirmView`, `VerifyEmailView`, `SocialRegistrationAdapter.pre_social_login` | Sign nobody in |
| MCP, WebSocket, personal access tokens, DRF token | `mcp_server/auth.py`, `accounts/ws_auth.py`, `accounts/authentication.py` | Accept credentials an earlier sign-in created; the address is not checked again |

**Absent input:** an account with a blank email is refused and no link is sent,
whatever other addresses it has. Otherwise the link is sent only after the
credentials were accepted, and a mail failure doesn't change the answer.

**Sending and confirming** (#3647):

- `accounts/confirmation_mail.py` holds the limits per address. A sign-in link has
  an allowance only accepted credentials spend. A link for an email change, or for an
  address added on `/accounts/email/`, has one only a signed-in person spends
  (`send_email_change_link`). What anyone can ask for (the resend
  endpoint, a registration for an address in use) shares a third. Each is one mail every
  3 minutes and 5 an hour, and the three together are the most an address gets, apart from
  the one mail a new account gets (`accounts/tests/test_email_change_link_limit.py`). A signed-in site
  admin asking for a link to their own address (`claim_admin_link`) counts as a sign-in. Don't send a
  link for one under the other's claim.
- `ResendConfirmationView` answers before it looks the address up, so every valid
  address gets one answer.
- `confirm_account_email` in `accounts/sign_in_confirmation.py` is the one way to
  confirm an account email without a link. Its callers are the provider sign-in above
  and `manage.py confirm_account_email`, which is written to the admin action log. It
  doesn't call `RegistrationAdapter.confirm_email`, so it never stands for a link
  somebody opened.

A new route that signs someone in goes through allauth's login flow, or calls the
helper itself.

Coverage: `accounts/tests/test_every_sign_up_path_3647.py` (one table row for each way an
account is created; add a row with a new one),
`accounts/tests/test_sign_in_confirmed_account_email_3649.py`,
`accounts/tests/test_confirmation_resend_3647.py`,
`accounts/tests/test_confirm_account_email_3647.py`,
`accounts/tests/test_require_email_confirmation_setting_3647.py`,
`accounts/tests/test_email_confirmation_turn_on_3647.py`, and the
call sites pinned in `accounts/tests/test_auth_entry_points.py`.

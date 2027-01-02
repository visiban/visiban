# Access revocation rules

This page holds 2 rules of the [Security Invariants Registry](security-invariants.md): what a deactivated, removed or demoted principal loses, and what revokes each grant.

**Go deeper:** The registry lists every rule by name and says [how to read a rule](security-invariants.md#how-to-read-a-rule).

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
| REST My view and the lane order summary (#2705) | `boards/views/boards.py` `BoardViewSet.lane_view`, `lane_view_seen`, `lane_order_summary` | `get_board_for_user` on every request; the row of a removed member stays but is neither served nor counted |
| REST authentication | `PATAuthentication`; DRF `SessionAuthentication`, `TokenAuthentication` | Each checks `user.is_active` on every request |
| Login and session issuance | `accounts/views.py` `ThrottledLoginView`; `accounts/backends.py` `EmailBackend` | `user_can_authenticate` refuses inactive users at login; allauth `respond_user_inactive` handles existing social accounts |
| Personal access tokens and DRF auth token | `accounts/admin_views.py` `AdminUserDeactivateView._revoke_invite_links` | Deletes the user's PATs and DRF auth `Token` |
| Sessions | `accounts/models.py` `User.save`, `AccountQuerySet.update` | A change of `is_active` gives the account a new `session_epoch`, part of the session auth hash, so earlier sessions stay signed out after a reactivation (#3604) |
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
- The cue's card ids and reasons reach board admins only (owner ruling 2026-12-16: a per-card flag tells its reader that a teammate lost access or was deactivated). Since 1.3 every board reader can see deactivation from `is_active` on member rows (#1392); the flag itself, and lost or reduced access, stay admin-only.
- So they are served only from `GET /api/v1/boards/<id>/needs-reassignment/` and never from `CardSerializer`, `/full/`, broadcasts, the change feed, MCP `_serialize_card`, export or webhooks.
- Bulk assign re-reads the caller's role and everyone's access once per board, after the board and card locks are held.
- It compares each card's flagged assignee under its lock (`_assign_on_board`).
- Every view that serves a reason passes the caller's role per board (`reader_roles`).
- A board admin reads the reason the board's member list implies, and `no_access` for a deactivated account. A site admin reads the full reason for everyone (`reader_role_for`). Bulk assign and the daily digest use the same view.
- `AccessSnapshot.reason_for_reader()` gives any reader who is not a board admin or site admin, or whose role is unknown, only the reason the board's member list implies: deactivation and instance-wide access never change it (`boards/tests/test_reassignment_reader_reasons.py`).
- The group move preview count, over-cap count and stored keep-and-flag count follow the same rule (`groups/tests/test_group_move_reader_count_3271.py`). "Unassign now" takes the same cards, by the actor's view of each assignee. Numbers that report cards actually unassigned or restored are the count of writes.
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
- For a reader who is not a site admin, the people, the counts and the link estimate go by the roles the member lists show, and so do the counts stored in History (`AccessDiff.listed_access`).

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
- A change that can't lower the count (granting, `must_change_password`) keeps the single-row `lock_user_row`. The actor's standing is read again under that lock too ([Rule 35](security-invariants-roles.md#rule-35-an-access-write-judges-the-caller-under-its-lock)).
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
- `save_model` repeats the checks under one pk-ordered lock on the target, the actor and the active site-admin and superuser rows, and reads the actor's staff access and permission again there.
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
| Session | Django session (`SessionAuthentication`) | Logout, a password change (the session auth hash is an HMAC of the password hash), deactivation (`ModelBackend` refuses inactive users, and `session_epoch` keeps earlier sessions signed out after a reactivation) |
| DRF auth `Token` | dj-rest-auth login via `accounts/views.py` `ThrottledLoginView`; `TokenAuthentication` | Logout, deactivation and every password change, reset or admin-set password |
| Personal access token | `accounts/models.py` `PersonalAccessToken`; `accounts/authentication.py` `resolve_personal_access_token` | Explicit delete, expiry, deactivation, and a password change or reset |
| Password change sources | `accounts/credentials.py` `finalize_password_change` | Clears `must_change_password` and deletes the user's PATs and DRF `Token` |
| Password reset | `accounts/views.py` `ThrottledPasswordResetConfirmView`; `accounts/serializers.py` `VisibanPasswordResetConfirmSerializer` | `accounts/credentials.py` `finalize_password_reset`, in the password save's transaction. Connected sign-in providers are kept, and the owner is told which ones; an account never confirmed or used loses them, and so does one reset through an account email not confirmed yet, along with its other addresses |
| Django admin password | `accounts/admin.py` `VisibanUserAdmin.user_change_password` (`/admin/accounts/user/<id>/password/`) | `require_password_change_after_admin_set`, or `finalize_password_change` for the actor's own account |
| Password and profile writes against a concurrent credential change | `accounts/views.py` `ChangePasswordView`, `TokenRevokingPasswordChangeView` and the other writers listed below | Writes use the stored record, read under a lock |
| Account email change | `accounts/serializers.py` `UserSerializer.validate_email` | Interactive session, `current_password` or a recent provider sign-in |
| Account address (allauth `EmailAddress` row) | Signup and social signup; allauth's `/accounts/email/` page; `accounts/email_change.py` `request_email_change` | `reconcile_addresses_after_email_write` and `withdraw_unconfirmed_addresses` |
| Sign-in provider connect | allauth's connect round trip, decided in `accounts/adapter.py` `SocialRegistrationAdapter.pre_social_login` | Disconnecting the provider (interactive session only). A password reset keeps it and names it in a notice to the owner, except on an account never confirmed or used, or after a reset through an account email not confirmed yet |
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
| OAuth pending invite | `accounts/adapter.py` `SocialRegistrationAdapter.require_signup_open`, `create_account` | Invalid or expired token clears `PENDING_INVITE_SESSION_KEY` |
| Pending social signup (#1318; a provider identity waiting on the Welcome step, belongs to no account) | `accounts/social_signup.py` `stash_social_signup`, `load_pending_social_signup` | Expires after 10 minutes. Cleared by any provider callback (failed and canceled ones included), any sign-in or sign-out in that session, `DELETE /api/v1/auth/social-signup/`, success, and a closed or invite refusal. Holds no provider token |
| Grants edited in the Django admin (group permissions, board membership `role` and `is_moderator`, board `owner` and `group`, workspace group `owner`, site settings) | `accounts/admin.py` `SuperuserOnlyGroupAdmin`, `SiteSettingAdmin`; `boards/admin.py` `BoardMembershipAdmin`, `BoardAdmin`; `groups/admin.py` `GroupAdmin` | Changed-field-only saves and `row_version` (`visiban/admin_row_version.py`) |
| Operational metrics token (`METRICS_TOKEN`; reads instance metrics only, belongs to no account) | `visiban/metrics_listener.py` `is_authorized`, `validate_token` | Changing the value and restarting the processes, or turning `METRICS_ENABLED` off. No account event revokes it. A missing, blank or short value authorizes nobody (`boards/tests/test_metrics_listener_1467.py`) |
| Outbound webhook subscription (board events delivered to a URL its owner chose) | `webhooks/views.py` `WebhookSubscriptionViewSet.create`, `partial_update` (`url`), `reenable`, `rotate` | Owner losing board-admin standing, disable, destroy, auto-disable or board deletion |

**Session:** deactivation and reactivation (#3604).

- `User._get_session_auth_hash` covers the password hash and `session_epoch`. While the epoch is null the hash is Django's own.
- `accounts/models.py` `User.save` and `AccountQuerySet.update` (so `bulk_update` too) write a new epoch in the same `UPDATE` that changes the stored `is_active`, in either direction. A write that leaves `is_active` as it was keeps the epoch.
- So every route is covered with no call of its own: `AdminUserDeactivateView.post`, `AdminUserDetailView.patch`, `VisibanUserAdmin.save_model`, and a script or extension that writes `is_active` with `save()`, `update()` or `bulk_update()`. Raw SQL and `bulk_create(update_conflicts=True)` with `is_active` in `update_fields` are not covered; they set `session_epoch` themselves.
- Sockets follow the same hash: `accounts/ws_auth.py` compares it at the handshake and at each re-check, whatever credential opened the socket.
- A reactivated user signs in again. The password is unchanged.
- Tests: `accounts/tests/test_sessions_end_on_deactivation_3604.py`.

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

**Password change sources:** a required change needs a different password.

- While `must_change_password` is set, a new password equal to the stored one is refused and nothing is written: the flag, the tokens and a reset link all stay as they were. An ordinary change may keep the same password.
- The rule is `accounts/credentials.py` `forced_change_repeats_password`, judged on the row read under `lock_user_row` before the save. The REST change routes and the change form verify the current password first; the Django admin form asks for none, and judges only a password it would go on to store.
- Callers: `ChangePasswordView`, `VisibanPasswordChangeSerializer.validate`, `VisibanPasswordResetConfirmSerializer.save`, `RegistrationAdapter.set_password` (every allauth form; the forms also answer it as a form error) and `VisibanUserAdmin.user_change_password` for the actor's own account.
- A site admin who clears the flag by `PATCH`, and the operator command line, are deliberate acts and are not checked.
- A new route that calls `finalize_password_change` asks this first (`accounts/tests/test_required_password_change.py`).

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
- allauth's own `did_recently_reauthenticate` isn't used because it never passes an account with no password, which is the account this rule is for.
- It fails closed: a session with no `socialaccount` record within the window is refused, including one signed in by a REST login, a password login or `force_login`, none of which writes one.
- allauth stores the user beside the records and returns none for anybody else. A record written by a release that pinned allauth 65.14.3 has no user, so someone who signed in just before the upgrade to 1.3 signs in again.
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
- A wrong current password consumes the account's allauth `login_failed` per-account bucket through `accounts/password_attempts.py` (`begin_current_password_check` / `current_password_accepted`, called from `ChangePasswordView` and `VisibanPasswordChangeSerializer`), so a locked-out account is refused here too. The "confirm your password" page draws on the same bucket through `accounts/adapter.py` `RegistrationAdapter.reauthenticate` (#3602).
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
- Connected sign-in providers (`SocialAccount` rows) are kept. When there are any, the account email and every verified address (the same recipients) are told their display names and that Settings, then Security, disconnects one. Never the provider account's id, username or email.
- Other confirmed addresses are kept too, apart from the exception below. When the account has more than one address a reset can be sent to, each message lists the others, masked (`masked_address`), and says that the `/accounts/email/` page removes one. The list isn't capped, unlike the recipients.
    - An account that already had a password gets both lists in one notice of its own (`notify_addresses_of_reset`); a first password set from a reset link puts them in the first-password notice, so there is one message per address.
    - It is sent once per reset, whichever of the REST serializer, allauth's form and the `password_reset` signal backstop finalizes it. A password change doesn't send it (`accounts/tests/test_reset_provider_notice.py`).
    - Exception (#3601): `disconnect_providers_of_unused_account` deletes them, with no notice, when email verification is mandatory, the account has never signed in and it has no verified address. These are allauth's own conditions. It runs in all three helpers named here (`accounts/tests/test_reset_unused_account_providers_3601.py`). An administrator who disables password sign-in leaves them in place.
    - Exception: a reset link sent to the account email (`User.email`) while that address isn't confirmed keeps only that address. `keep_only_unconfirmed_account_email` deletes every other `EmailAddress` row, confirmed or not, and the provider links, in every email verification mode. The providers' names are read before the removal and mailed to the account email (`notify_account_email_of_removed_providers`). The account email stays unconfirmed (`accounts/tests/test_reset_unconfirmed_account_email.py`).
        - `accounts/tokens.py` `link_went_to_account_email` tells where the link was sent, asked on the locked row before the save: a link to another confirmed address has that address in its hash. A reset through such an address removes nothing.
        - A route that can't tell the address counts as the account email (the `password_reset` signal backstop, when no project form finalized the reset). A new route that redeems a reset link passes `through_account_email`.
        - Operator and administrator passwords don't apply it.
    - An operator reset (`revoke_credentials_after_operator_reset`) and an administrator-set usable password (`require_password_change_after_admin_set`) send the same notice. The `changepassword` command also prints the display names.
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

- Changing the stored address, or requesting a change confirmed from the new mailbox with email confirmation required, requires an interactive session.
- `accounts/credentials.py` `email_change_requires_session` refuses any request that wasn't authenticated by a session (`request_is_interactive_session`, the same positive check as the first-password rule above) with 403 before anything is written, whether email confirmation is required or not.
- Omitting `email` or sending the stored value unchanged isn't a change, so token profile edits of other fields still apply (`accounts/tests/test_email_change_session_required.py`).

**Account email change:** account with a usable password.

- On a session, a change also needs the correct `current_password` in the same request (`accounts/credentials.py` `email_change_requires_current_password`).
- It is checked in `UserSerializer.to_internal_value` before any other email validation, so no "address taken" answer reaches a caller who hasn't given it.
- A missing or wrong value is a 400 `current_password` error with nothing written, whether email confirmation is required or not.
- A wrong value draws on the account's allauth `login_failed` budget through `accounts/password_attempts.py`, as at the password-change routes.
- The accepted password is verified against the stored account: `UserSerializer.update` re-reads the row under `accounts/credentials.py` `lock_user_row`, in the transaction that writes the change.
- It refuses with the same 400 `current_password` error when the stored password hash is no longer the one that was checked, as Personal Access Token creation does (`accounts/tests/test_email_change_locked_password.py`).

**Account email change:** account without a usable password.

- These accounts aren't asked for one, since they have no password to confirm and an owner who has lost the primary mailbox must still be able to recover the account.
- Instead, on a session, a change needs a recent provider sign-in to the account recorded in that session (`accounts/credentials.py` `email_change_requires_recent_login`, via `session_recently_signed_in_by_provider`).
- That is the check the first-password rule in the Password change sources row uses, with the same window and the same fail-closed reading (#1932).
- Without one the change is refused with 403 `{"detail": ..., "code": "recent_login_required"}` (the first-password rule's `code`, which the SPA's Settings page turns into a "sign in again" message).
- The refusal is in `UserSerializer.to_internal_value`, before any other email validation and with nothing written, whether email confirmation is required or not, including the pending-change request under `mandatory`.
- The stored value sent back unchanged isn't a change (`accounts/tests/test_email_change_recent_login.py`).
- Like the first-password rule it raises the bar for a copied session cookie and isn't a bound on a session holder who first connects a provider identity of their own (see the provider-connect row).

**Account email change:** notices to accounts without a usable password.

- An address added to or confirmed on the account is reported to the account's current email (never to the added address).
- That covers allauth's "Add" action (`email_added`), every route that confirms an address (`email_confirmed`: the REST verify-email endpoint, allauth's confirmation page, the `EmailAddress` admin's verify action) and the pending-change request under `mandatory`.
- The superuser-only `EmailAddress` admin add and change forms can save an address as verified without `email_confirmed`, so they send no notice. That's a deliberate exception for a trusted operator surface, and only the verify action notifies.
- The notice is `accounts/no_password_notices.py` `notify_primary_of_address_change`, deferred with `on_commit`. It is skipped when the confirmation moved `User.email`, since the previous-address notice below reaches that mailbox.
- It applies in every `EMAIL_VERIFICATION` mode (`accounts/tests/test_no_password_account_notices.py`).
- The reset gate (`accounts/forms.py` `_ResetLinkGateMixin`) is the same in every `EMAIL_VERIFICATION` mode: reset mail goes only to `User.email`, confirmed or not, or to an address confirmed on the account, compared without regard to letter case. `EMAIL_VERIFICATION=none` installs therefore keep password reset (`accounts/tests/test_email_change_reauth.py`, `accounts/tests/test_password_reset_addresses.py`).
- A reset mail that can't be sent is logged by exception class only, and the request answers as it does for an address no account uses (`_reset_mail_failure_logged`).
- Reset mail has an allowance per recipient (`accounts/confirmation_mail.py` `claim_reset_mail`), claimed in the same gate for both forms, and by allauth's notice for an address no account uses. A request over it answers like any other.
- A limit keyed on the client address counts an IPv6 /64 as one client (`visiban/utils.py` `rate_limit_ident`): DRF throttles take `NetworkIdentThrottleMixin`, the MCP failed-lookup limiter calls the helper, and allauth does the same itself. Allowlists and logs keep the exact address.

**Account email change:** the `/accounts/email/` page.

- `/accounts/email/` (`accounts/views.py` `VisibanEmailView`) is a Django view behind allauth's `login_required` and accepts sessions only.
- For an account with a usable password, its "Add" and "Make Primary" actions require a recent reauthentication, since an added address is one password reset accepts once it is confirmed.
- `VisibanEmailView.post` checks `accounts/credentials.py` `session_recently_authenticated` and otherwise raises allauth's `ReauthenticationRequired`, which `AccountMiddleware` turns into a redirect to `/accounts/reauthenticate/`.
- That page confirms the password only: `ACCOUNT_REAUTHENTICATION_METHODS` leaves allauth's emailed code out, so `/accounts/reauthenticate/code/` and its confirm page answer 403 to a signed-in user (`accounts/tests/test_recent_authentication_3599.py`).
- For an account with no usable password, which has nothing to confirm on that page, the same two actions need the recent provider sign-in above (`session_recently_signed_in_by_provider`).
- "Add" also needs the account's own email to be confirmed (`accounts/forms.py` `VisibanAddEmailForm`), in every `EMAIL_VERIFICATION` mode. An account with a blank email can add its first address. Changing the account email in Settings doesn't depend on it, so an account on an install without mail can still change its address (`accounts/tests/test_add_address_needs_confirmed_email.py`).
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
- Every writer of the change request takes the user row lock first and the `EmailAddress` rows second, including a confirmation link (`settle_confirmed_address`) and the confirm receiver (`apply_confirmed_email_change`), which each take their own `select_for_update` on the same user row, so the lock order has no cycle.
- `DELETE /api/v1/auth/me/pending-email/` (`PendingEmailView.delete`) and `POST /api/v1/auth/me/pending-email/resend/` (`PendingEmailResendView.post`) take no address and are interactive-session only too.
- Each refuses a non-session request (`request_is_interactive_session`) with the same 403 before looking up the pending change, so the answer doesn't reveal whether one exists (`accounts/tests/test_pending_email_actions.py` `PendingEmailSessionOnlyTests`).
- One deliberate exemption: a token `PATCH` that sends `email` equal to the stored address while a change is pending still withdraws it (`UserSerializer.update`). An unchanged email isn't a change under `email_change_requires_session`; it can only undo a pending change, never add or confirm an address.

**Account address (allauth `EmailAddress` row):**

- Password reset (`accounts/forms.py`), sign-in matching (`accounts/social_connect.py` `find_accounts_for_email`) and account notices read these rows.
- Sign-in matching (`find_accounts_for_email`) counts `User.email`, a primary row and a confirmed row. A row that only waits for confirmation, a pending email change included, is no match, so a first provider sign-up with that address creates the account and keeps the provider's confirmation (`accounts/email_confirmation.py` `only_confirmed_addresses_are_taken`). The waiting row can't be confirmed after that: `settle_confirmed_address` answers `409` (`accounts/tests/test_unconfirmed_address_match.py`).
- A move of `User.email` to another address, on any route that saves the column, is reconciled: the `post_save` receiver `notify_previous_email` (`accounts/signals.py`) calls `reconcile_addresses_after_email_write`.
- That deletes the previous primary row and any row for the previous address, makes the row for the new address the primary one, and withdraws a pending change (#3343).
- The new address always has a row, added unverified if there is none.
- When that row isn't confirmed, `keep_only_account_email` deletes every other row, confirmed or not. An account with an unconfirmed email gets no second address this way, as on the "Add" form (`accounts/forms.py` `VisibanAddEmailForm`). When the account had already confirmed the new address, or the email was cleared, the other rows stay (`accounts/tests/test_email_change_other_addresses.py`). The same holds when a primary row already had the new address before the write.
- Confirming a secondary address never changes `User.email` (#3446). `accounts/adapter.py` `RegistrationAdapter.confirm_email`, which every confirmation link goes through, calls `settle_confirmed_address` (#3629), which uses `ensure_primary_row_for_account_email` to keep a primary row for the account email. An account with no email takes the first address it confirms (`accounts/tests/test_confirm_keeps_account_email_3446.py`).
- On `/accounts/email/`, the address matching `User.email` is removed only when it is the account's only address (`RegistrationAdapter.can_delete_email`, `accounts/tests/test_manage_email_remove.py`).
- allauth's by-code flows (login, password reset) are unsupported and off: `accounts.E002` refuses the password-reset one and `accounts.W004` warns about the login one.
- A confirmed change (`_promote_tracked_address`) and the already-confirmed branch of `request_email_change` delete the row they replace.
- allauth's "Make Primary" keeps the other address as a secondary the user manages, if it was confirmed. When the address made primary isn't confirmed, which allauth allows only with no confirmed address on the account, `VisibanEmailView._action_primary` calls `keep_only_account_email` and `cancel_email_change` in the same transaction.
- A confirmation that loses a race with a withdrawal can't put the row back (`refuse_recreated_address`, a `post_save` receiver on `EmailAddress`).
- A `QuerySet.update(email=...)` sends no signal, so it must call the helper itself. No code does this today (`accounts/tests/test_stale_email_addresses_3343.py`).
- Every password change, reset, administrator-set password and operator reset (`accounts/credentials.py` `finalize_password_change`, `require_password_change_after_admin_set`, `revoke_credentials_after_operator_reset`) calls `withdraw_unconfirmed_addresses`.
- That withdraws a pending email change and deletes every other unconfirmed secondary row. Confirmed addresses and the row for the account email stay (#3345, `accounts/tests/test_password_withdraws_unconfirmed_3345.py`).
- A reset through an account email that isn't confirmed also deletes the confirmed secondary addresses (`accounts/email_change.py` `keep_only_account_email`; see "Password reset" above).

**Provider link and address writes:** the session is checked again when they are written.

- A request is authenticated when it starts. Each path in the table below then calls `accounts/credentials.py` `lock_session_user` in the transaction that writes: it locks the user row and compares the session's auth hash with the stored row. A password change or reset, or a deactivation, that committed in between refuses the write. Token creation and setting a first password have their own checks.
- It returns nothing for a missing session, hash or account, and the caller then writes nothing.

| Path | Where | Answer when the session has ended |
|---|---|---|
| Provider connect callback | `accounts/adapter.py` `_connect_for_current_session`, which also refuses a pending forced change | Redirect to the SPA |
| "Add" on `/accounts/email/` | `accounts/views.py` `VisibanEmailView.post` | Redirect to the page, which asks for a sign-in |
| "Make Primary" there | `VisibanEmailView._action_primary` | The same |
| Email change, direct or pending | `accounts/serializers.py` `UserSerializer.update` | `401`; with a password, `400` on `current_password` |

- Paths without a session to compare: a confirmation link (`settle_confirmed_address` re-reads the address row under the same lock, and a withdrawn row is not found), a provider sign-in that confirms the account's own email, and the superuser-only Django admin forms.
- Tests: `accounts/tests/test_session_rechecked_on_write.py`.

**Sign-in provider connect:** routes.

- The round trip is started from Settings → Security and the post-login prompt through `accounts/views.py` `ConnectedAccountStartView` (`POST /api/v1/auth/me/connected-accounts/<provider>/connect/`), which runs allauth's `provider.redirect(process="connect")` in the caller's session (#2233).
- allauth's own `POST /accounts/<provider>/login/?process=connect` stays mounted.
- The decision is in `SocialRegistrationAdapter.pre_social_login` (`_require_recent_authentication`).
- The notice is `accounts/social_connect.py` `notify_provider_connected` (allauth's `social_account_added` signal) and `send_provider_connected_notice`.
- allauth's headless API isn't installed. The REST connect endpoint only starts the round trip (session only, CSRF-checked, configured providers, no `next`), and the callback runs this same gate.

**Sign-in provider connect:** recent authentication.

- A connected provider is a further way to sign in to the account, so adding one is gated like an email change.
- For an account with a usable password, a callback that would link a new provider identity requires a recent authentication (`accounts/credentials.py` `session_recently_authenticated`, the same check and window as `/accounts/email/`: `ACCOUNT_REAUTHENTICATION_TIMEOUT`, default 300 seconds; a REST API login records none, so an SPA session is asked).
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

- `BoardViewSet.share` POST needs an interactive session (`request_is_interactive_session`, #3606), checked after the role; any other sign-in gets `403` `session_required`. DELETE only narrows access and accepts a `write` token. Coverage: `boards/tests/test_share_session_required_3606.py`.
- `BoardViewSet.share` POST records the caller in `share_enabled_by` after re-deriving its standing (a fresh read of the account and of the board) under the board row lock.
- The link lasts only while that account is active with an effective role of board `admin` or `site_admin` on the board (`boards/services/share_links.py` `share_enabler_has_standing`).
- Standing is re-derived from current state with `get_board_role` / `get_board_roles`, so an account still an admin another way keeps it.
- `revoke_lapsed_share_links` clears the token, expiry and enabler with a conditional `UPDATE` (same enabler, same token).
- It records `board.updated` and the admin-only `share_link.updated` (1.3+), both with no actor (Rule 8), in the transaction of the change.

**Public board share link:** the changes that sweep links.

- Deactivation (`accounts/admin_views.py` `AdminUserDeactivateView._revoke_invite_links`, so the deactivate endpoint, `AdminUserDetailView.patch` and `VisibanUserAdmin.save_model` through `apply_access_loss_revocations`).
- Loss of `is_site_admin` or `can_access_all_content` (`apply_access_loss_revocations`, also reached from the superuser-status signal; `set_site_admin --revoke`).
- A board role change or removal, and a direct add as a check only, since adding a row never takes an admin below admin: `BoardViewSet.members` POST for an update or a create, `remove_member`; `boards/admin.py` `BoardMembershipAdmin.save_model` on change and add, `delete_model`, `delete_queryset`.
- A board owner or group change (`BoardAdmin.save_model`, `BoardViewSet.move_group`, `BoardViewSet.perform_update` when `group` changes).
- A group role change or removal (`groups/views.py` `GroupViewSet.update_member` PATCH and DELETE).
- Joining a group, as a check only, since a new membership never lowers a role: `JoinGroupView.post` and `groups/invite_registration.py` `_grant_membership` when a membership is created. Board invites never lower a role (`boards/invites.py` `_would_create_membership`).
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

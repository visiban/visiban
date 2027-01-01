<a id="field-enforcement"></a>

# Which API constraint fields the server actually enforces

Some API fields read as rules: `wip_limit`, `allowed_priorities`, `default_board_member_role`, `is_required`. A client that reads one assumes the server enforces it.

Since 1.2 some of those clients are AI agents talking to the [MCP server](../features/mcp-server.md). An agent cannot notice that a rule is only advisory: it reads the schema and acts on it.

**Why it matters:** Don't assume a rule-like field is enforced. Check its class in [The three classes](#the-three-classes).

> **Added in 1.2** (#1077)

This page classifies every constraint-shaped field in the OSS models and serializers and records what each one binds.

## The three classes

| Class | Meaning |
|---|---|
| **Binding** | The server rejects or filters on it |
| **Advisory** | Stored and returned, and may shape a default or the UI, but no write is ever rejected for violating it |
| **Scaffold** | Stored and editable, but no code path reads it yet |

**Yes, but:**

- **Binding:** where a write path skips the check, the gap is listed below with a tracking issue.

A field that is not binding on every write path says so in its OpenAPI description, which starts with `Enforcement: binding`, `Enforcement: advisory`, or `Enforcement: scaffold`. The strings live in `backend/visiban/field_enforcement.py` and attach at the serializer layer. `backend/boards/tests/test_field_enforcement_schema.py` checks that every string starts with its token and pins it to every schema component that carries the field.

Out of scope: enterprise code, env-var settings, and plain values that don't read as rules, such as `name`, `color`, `position`, `card_density`, or `staleness_threshold_days`. `Board.show_wip_at_limit` is display-only, and its description already says so.

## Gaps and scaffolds

These fields are why this page exists. Each gap and scaffold has a tracking issue; the `Card.version` row and the board-import exemption of the WIP and weight rows are by design.

| Field | Class | What it promises | What actually happens | Tracking |
|---|---|---|---|---|
| `Column.wip_limit` | Binding (import exempt by design) | At most N active cards in the column | Checked on every API card write path that adds an active card to the column | — (by design) |
| `Column.weight_limit` | Binding (import exempt by design) | Column weight stays within budget | Same paths as `wip_limit`, plus raising a card's `weight` | — (by design) |
| `Column.policy` | Advisory (by design) | Entry criteria and a definition of done for the column | Stored, validated (shape only) and shown, never enforced | — (by design) |
| `Column.entry_enforcement` | Binding (import exempt by design) | How the column's [entry requirements](../features/entry-requirements.md) are enforced | `warn` (default), `block` or `hard` | — (by design) |
| `Column.class_wip_limits` | Binding (import exempt by design) | At most N active cards of a class of service in the column | Checked with the column's `wip_limit`, plus changing a card's class in place; a dropdown named by `Board.class_of_service_field` is the class (1.3+) |
| `Swimlane.wip_limit` | Binding (import exempt by design) | At most N active cards in the swimlane's counted columns | Checked on every API card write path that adds a card to the counted columns from outside them | — (by design) |
| `Swimlane.weight_limit` | Binding (import exempt by design) | The swimlane's counted weight stays within budget | Same paths as `Swimlane.wip_limit`, plus raising a card's `weight` | — (by design) |
| `Swimlane.limit_enforcement` | Binding | How the swimlane's own limits are enforced | `block` (admin override, or the card's assignee when enabled), `hard` (no override for the WIP limit), or `null` to inherit the board's three flags, as a column does | — (#1150) |
| `Swimlane.limit_column_ids` | Binding | Which columns count toward the swimlane's limits | Column ids of the board, or `null` | — |
| `Board.enforce_wip_limits` | Binding (import exempt by design) | Over-limit placement returns 409 | Applies to move, create, restore, and the Django admin; board admins (or the card's assignee, when enabled) can override with `?force=true` (no override in the Django admin) | — (by design, #1428) |
| `Board.enforce_wip_hard` | Binding (import exempt by design) | No role can exceed a WIP limit | No role can move, create, or restore a card past it, except to take back their own last move (see `Column.wip_limit` below) | — (by design) |
| `Board.enforce_weight_limits` | Binding (import exempt by design) | Over-budget placement returns 409 | Applies to move, create, restore, weight increases via PATCH, and the Django admin | — (by design) |
| `Board.allow_assignee_override` | Binding | A card's assignee may force past a Block limit | Default off, board-admin-only to change | — |
| `Board.allowed_priorities` | Scaffold, deprecated | Cards on this board use only the listed priorities | **Deprecated:** kept only for API compatibility | — (deprecated) |
| `Group.allowed_priorities` | Advisory, deprecated (#1429) | Restricts priorities on the group's boards | Copied onto `Board.allowed_priorities` when a board is created through `POST /groups/{id}/boards/`, where it is itself a scaffold | #1429 |
| `Group.default_board_member_role` | Scaffold, deprecated | Role group members get on new boards | **Deprecated:** kept only for API compatibility | — (deprecated) |
| `CustomFieldDefinition.is_required` | Scaffold, deprecated | A card must have a value | **Deprecated:** kept only for API compatibility | — (deprecated) |
| `SwimlaneCustomFieldDefinition.is_required` | Scaffold, deprecated | A swimlane must have a value | **Deprecated:** kept only for API compatibility | — (deprecated) |
| `Card.version` | Binding (opt-in, move only) | Optimistic concurrency guard | Checked only when a client sends it back as `version` on the move endpoint | — |

**Yes, but:**

- **`Column.wip_limit`:**
    - `null` or `0` is no limit: a write of `0` or less is stored as `null`, and a stored `0` is never enforced.
    - The checked paths are move, create (REST and MCP), restore from archive, and saving a card in the Django admin (`CardAdmin` form). One helper, `enforce_column_limits()` in `services/cards.py`, runs the check for all of them, so the `409` bodies and the override rules match.
    - A [move back](../api/card-moves.md#taking-back-a-move) (1.3+), which returns a card to where the same person's latest move took it from within 5 minutes, is **not** refused, in hard mode either. This holds for every limit and entry requirement in this table.
    - Board import (JSON, CSV, Trello) is **not** checked. It restores a board as exported, and the sample boards deliberately ship one over-WIP column each.
    - The operator seed commands (`seed_demo_data` including `--demo-site`, `seed_template_boards`, `benchmark`) write cards directly and are exempt the same way; they are not an API path.
- **`Column.weight_limit`:** raising `weight` is checked with PATCH (or in the Django admin). Lowering a weight, or editing any other field, is never blocked, even in a column already over its limits. Board import is not checked.
- **`Column.policy`:**
    - `mode: "confirm"` makes the web client ask the mover to tick the entry criteria after a drag-and-drop move into the column. It is a client-side acknowledgment, and API, MCP, the card-detail Move popover, bulk moves, an admin's forced move after a limit block, and import never see it.
    - The anonymous share-link payload leaves it out. The definition of done is display-only in card detail and never blocks a move out. Server-enforced entry checks are a separate feature, [Entry requirements](../features/entry-requirements.md).
- **`Column.entry_enforcement`:**
    - `warn` lets a move, create or restore through and records the unmet list on the movement.
    - `block` returns `409 entry_requirements_unmet` unless a board admin overrides it with a reason (or the card's assignee, when the board switch is on). `hard` returns the same 409 with no override.
    - It is checked on every API card write path that adds an active card to the column, including MCP, where block acts as hard. It is read-only on the column; set it with `PUT .../columns/{id}/entry-requirements/`. Board import restores it as exported and is not checked.
- **`Column.class_wip_limits`:** follows `Board.enforce_wip_limits` and `enforce_wip_hard`. A class change that leaves a limited class, or keeps it, is never refused. Limits written for a field that is no longer the board's class field are inactive.
- **`Swimlane.wip_limit`:**
    - It is checked by the same helper, `enforce_column_limits()`. The paths are move (from another swimlane, or from an uncounted column of this one), create (REST and MCP), restore from archive, and the Django admin card form.
    - A move between two counted columns of one swimlane never trips it. It is enforced per `Swimlane.limit_enforcement`. Board import restores it as exported and does not check it.
- **`Swimlane.weight_limit`:**
    - Raising `weight` is checked with PATCH (or in the Django admin) when the card's column counts. No hard mode: a board admin (or the card's assignee, when enabled) can override it with `?force=true`.
    - It is inactive while the board's weight limits are switched to card counts (`Board.weight_limits_suspended` with `enforce_weight_limits` off), even under the lane's own `limit_enforcement`. It stays stored, and is enforced again after a restore.
- **`Swimlane.limit_column_ids`:** `null` means every column not marked `is_done`. A column delete removes its id (an emptied list becomes `null`).
- **`Board.enforce_wip_hard`:** `?force=true` is ignored. Only board import can produce an over-limit column.
- **`Board.enforce_weight_limits`:** switching the weight limits to card counts turns it off and sets `weight_limits_suspended`. Turning it on again through any save ends that switch and turns the Weight card section back on. A restore puts back the value it had before the switch, never on when it was off.
- **`Board.allow_assignee_override`:** on every `?force=true` path, `_require_force()` re-reads it and admits the assignee only with role `member`, a required `override_reason`, and `assigned_by` set to somebody else. It never applies to a hard limit. Changes are recorded in `BoardSettingChange`.
- **`Board.allowed_priorities`:** it is flagged `deprecated: true` in the schema and will not be wired. It is validated as a list when written, then never read. Card create and update accept any priority, and no UI filters by it.
- **`Group.default_board_member_role`:** it is flagged `deprecated: true` in the schema and will not be wired. It is stored, editable in the group's Group settings → Board defaults, and never read. Group members' board access comes from their `GroupMembership.role` through `get_board_role()`.
- **`CustomFieldDefinition.is_required`:** it is flagged `deprecated: true` in the schema and never enforced in 1.x. A card create or update that leaves a required field empty is accepted, and no UI sets or shows the flag. To require a value before a card enters a column, use [Entry requirements](../features/entry-requirements.md) (the *is filled* condition).
- **`SwimlaneCustomFieldDefinition.is_required`:** it is flagged `deprecated: true` in the schema and never enforced in 1.x. A swimlane write that leaves a required field empty is accepted. Entry requirements apply to card fields only, so there is no replacement for swimlane fields.
- **`Card.version`:** PATCH and PUT do not accept or check it. This is by design, and the schema says so.

## Binding fields

Classified from a code review on 2026-10-04; see the tracking issues for known gaps. Each row names where the main check lives.

| Field | Enforced at | Notes |
|---|---|---|
| `Column.allow_card_creation` | `create_card()` in `boards/services/cards.py` (REST and MCP) | Board import creates cards directly |
| `Column.is_done` | Cycle-time and throughput analytics | Shapes metrics only |
| `BoardMembership.role` | `get_board_role()` / `get_board_roles()` in `boards/permissions.py`, shared by REST, WebSocket, and MCP | The per-action matrix is in [Roles & Permissions](../features/rbac/roles.md#permission-table) |
| `BoardMembership.is_moderator` | `can_modify_others_content()` in `boards/permissions.py`, called by the card service and the comment, attachment, and checklist views | Field visibility on `member.*` events is gated separately by `moderator_field_visible()` |
| `GroupMembership.role` | Inherited into board roles through `get_board_role()` (the highest role in the group chain wins; explicit board membership overrides, except for a group admin) | — |
| `Board.share_token_expires_at` | `boards/views/share.py` returns `410 Gone` after expiry | — |
| `CustomFieldDefinition.show_on_card` (max 2), `SwimlaneCustomFieldDefinition.show_on_row` (max 8) | Serializer validation | `show_on_row` is a legacy flag kept for the API contract |
| `SwimlaneCustomFieldDefinition.is_admin_only` | Read filter in `SwimlaneSerializer` / `SwimlaneAdminSerializer`, REST and broadcast payloads | — |
| `SiteSetting.registration_mode` | `RegistrationAdapter` and `SocialRegistrationAdapter.is_open_for_signup` in `accounts/adapter.py` | Covers password and social signup |
| `SiteSetting.uploads_enabled` | Card attachment upload (`boards/views/cards.py`), and the files of a board import with files (`boards/views/import_export.py`) | Scoped to attachments, as its description says |
| `SiteSetting.maintenance_mode` | `MaintenanceModeMiddleware`, plus `_require_maintenance_off()` for `/mcp` | — |
| `SiteSetting.maintenance_scheduled_start_at` | The same two, through `get_maintenance_state()` | Since 1.3 (#1128) |
| `SiteSetting.maintenance_expected_end_at` | None | Display only: an estimate, which never ends maintenance |
| `User.is_site_admin` | `IsSiteAdmin` in `accounts/permissions.py`, which gates `/api/admin/*` | Binding only for the admin surface |
| `User.is_superuser`, `User.is_staff` | Django built-ins | `is_staff` gates only the Django admin site |
| `User.can_access_all_content` | Board and group access helpers, WebSocket consumer, MCP tools | — |
| `User.notif_*`, `User.email_notif_*` | Notification dispatch (`boards/notifications_email.py`, `boards/signals.py`, the `notify_*` management commands) | — |
| `InviteLink.expires_at`, `single_use`, `revoked_at` | `accounts/invite_utils.py`, consumed atomically at registration | — |
| `GroupInviteLink.is_active`, `expires_at`, `single_use` | Group invite lookup and join in `groups/views.py` | — |
| `BoardInviteLink.expires_at`, `revoked_at` | `unusable_code()` in `boards/invites.py`, called by the board join preview and join (`410` with `code`), and `board_link_registration_refusal()` for sign-up | A pending invite whose sender is deleted or no longer a board admin is treated as revoked, without writing `revoked_at` |
| `BoardInviteLink.single_use` / `used_at` | Row lock plus `used_at` stamp at redemption | — |
| `BoardInviteLink.role` | `BoardInviteLink.generate()` refuses any role outside `GRANTABLE_ROLES` (member, collaborator, viewer); redemption refuses a stored role outside it | The serializer's choice field is a third, outer check |
| `PersonalAccessToken.expires_at`, `scopes` | `accounts/authentication.py` (REST) and `mcp_server/auth.py` (`mcp:*` scopes) | — |

**Yes, but:**

- **`Column.allow_card_creation`:** direct creation by board import is expected, because import builds the board. Creating a card in the Django admin is checked by `CardAdminForm`.
- **`Column.is_done`:** it is not a write rule and does not read as one.
- **`CustomFieldDefinition.show_on_card`, `SwimlaneCustomFieldDefinition.show_on_row`:** `show_on_row` has no effect on the board since 1.3, where the swimlane band shows fields by order.
- **`SiteSetting.uploads_enabled`:** board import (JSON, CSV, Trello) also takes a multipart file and does not consult it, since it stores no attachment. An import with files (a `.zip`) still imports the board, but stores none of its files.
- **`User.is_site_admin`:** it also exempts the user from the maintenance-mode write block. It does **not** grant board or group access (`boards/permissions.py` `get_board_role`); that is `can_access_all_content`.
- **`User.is_superuser`, `User.is_staff`:**
    - `is_staff` is not exposed by any API serializer. `is_superuser` is read-only on the admin users API (`AdminUserSerializer`) and on the caller's own `/auth/me/` and `/auth/user/` (`CurrentUserSerializer`).
    - `is_superuser`, `is_site_admin` and `can_access_all_content` are kept consistent when superuser status changes: granting superuser sets both derived flags, and removing it clears both (`accounts/signals.py`).
- **`BoardInviteLink.single_use` / `used_at`:**
    - The stamp is made in `JoinBoardView.post`, `redeem_board_registration_token()` and, at email confirmation, `redeem_reserved_board_invites()` (board row, then invite row, then the conditional claim). A database `CheckConstraint` requires that `used_at` is only set on a single-use invite.
    - The group equivalent `redeem_reserved_group_invites()` takes the group row, then the invite row, as do the group join and registration and, before its collector runs, the group delete.

## Fields that do not exist

- **`Column.automation_skip`** (named in #1077) was proposed in #201 and never landed. When it does, it must ship binding or with an `Enforcement: scaffold` description.

## Keeping this page true

- **New constraint-shaped field:** it ships binding on every path, or with an `Enforcement:` description in `backend/visiban/field_enforcement.py`, a row on this page, and a tracking issue.
- **Closing a gap:** update the description constant, this page, and the behavioral pin in `test_field_enforcement_schema.py` in the same MR. `WipEnforcementBehaviorTests` is the example: it pinned the WIP gap until #1428 closed it, and was inverted in the same change.
- **Put descriptions on the serializer, not the model.** A model `help_text` change generates an `AlterField` migration for a documentation-only change.

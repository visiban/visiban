# Write, limit and outbound rules

This page holds 9 rules of the [Security Invariants Registry](security-invariants.md): imports, card limits, storage budget, rich text, attachment downloads and file storage, outbound requests, TLS trust and mail settings.

**Go deeper:** The registry lists every rule by name and says [how to read a rule](security-invariants.md#how-to-read-a-rule).

## Rule 5: User references resolve against active users, and imports within the caller's scope

**Rule.** The instance user directory is intentionally open to signed-in users:
user search and member add by id resolve against active accounts on the
instance.

- The user object they return carries only `id`, `username`, `display_name` and `avatar_url`. Search matches only the fields it returns.
- On the member-add and member-removal routes listed below, an id that matches no user, an inactive user, or (for removal) an active user with no membership on the target gets the same response, status and body.
- Existing memberships of inactive users stay listed and editable; the active-user filter applies when a membership is created.
- The refusal to modify or remove a site admin's membership (for a caller who isn't a site admin) applies only to a membership that already exists on that board or group. A target with no membership gets the response any other target gets, whatever the target's site role (#1706).
- A group ownership transfer isn't held to that refusal. It only raises a site admin's direct row to `admin`, a role they already hold through a parent group, and only when the owner hands them the group (#3712).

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

`has_all_content_access` (#1301) follows the same line. It says whether a member
has `can_access_all_content`, which resolves to full access ahead of any
membership, so a site admin's Members tab can show effective access instead of a
role picker that would change nothing.

- `get_members` sends it on every row to `site_admin_roster_visible` readers, and to nobody else. A board admin who is not a site admin gets no key, like a reader below admin.
- The group member list sends it to group admins who are site admins (`reads_all_content_access`).
- For every other reader, an all-content user on the list reads as an ordinary account with the same listed role, in every answer: who may be assigned (`assignable_ids_for`), the Needs reassignment reasons (`reason_for_reader`), Add child's pick, the people and counts of a group move preview (`compute_access_diff`), and Preview as a member (`resolve_subject`). A new answer that depends on `can_access_all_content` follows this rule.
- So for those readers an all-content user whose explicit board row is `viewer` (or outside the role enum) shows the stored role, is absent from the assignee pickers, and is refused as an assignee (#2172). A current assignee is kept.
- Pinned by `backend/boards/tests/test_all_content_site_admins_only.py`, `backend/boards/tests/test_all_content_hidden_from_readers_2172.py` and `ReaderPeopleTests` in `backend/groups/tests/test_group_move_reader_count_3271.py`.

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
- In that JSON case there is no row for the importer, for an all-content user when the importer is a site admin or has all-content access, or for someone whose group role on the new board is already that role or higher (the rule `invites._would_create_membership` applies).
- Unmatched, deactivated and out-of-pool names count alike in `import_summary.members.unmatched`, the non-oracle count. `skipped` reflects all-content access only for such an importer. `added_members` lists who got a row.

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

- The set follows the same ladder as `get_board_role`: a user with an explicit board membership row is judged by that row (a viewer row, or a row whose role is outside the enum, excludes them even if a group would make them a member), except that a lower row doesn't limit an admin of the board's groups.
- A group-inherited role below admin (the highest in the group chain, as in `get_board_role`) applies only to users with no explicit row. A viewer role alone never makes a user assignable.
- The effective member set used for notification recipients follows the same ladder, so an out-of-enum row grants no recipient status either.
- What a caller may assign from that set is `assignable_ids_for(board, user, role)` in `boards/utils.py`. A site admin gets all of it. Anyone else, board admins included, and an absent user or role, gets the people whose listed role is assignable, whatever else their account can do. An account that isn't on the list is refused like any other id.
- REST card create and update, checklist items, dimension plan owners and the MCP username lookups all use it, and the serializers fall back to the narrowest set without it. Bulk assign and the undo of a group move apply the same rule through `reason_for_reader()` (`boards/tests/test_assignable_by_caller.py`).
- The person a card, item or plan already names is always accepted back. Anyone else must be an active account.
- Imports don't use `assignable_ids_for`. The new board lists only the importer and its group, so that rule would drop most names of a file. They use the importer's own pool (above) instead, for cards, checklist items and plans alike. An assignee without a role on the new board gains none, and shows under **Needs reassignment** there. Trello's matched members are added to the board as members, so they meet both rules.
- A JSON import with `import_members` leaves out an account with instance-wide access only when a site admin or a user with all-content access imports.
- So does Add child's server-chosen assignee (a swimlane's default team, #2211), through `boards/services/swimlane_team.py` `default_assignees`: an active member whom the caller may assign on the child board, or nobody. The chooser's `default_assignee_id` is the same pick, and the Edit swimlane warning (`team_access`) judges by the same rule.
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
| Group member list | `groups/views.py` `GroupViewSet.members`, `members_paged` | `user_is_group_admin`, then `reads_all_content_access` for `has_all_content_access` |

**JSON import:**

- `_resolve_import_users` covers assignee, checklist assignee and, since #2704, dimension plan owner and, since #2761, swimlane `default_team`.
- Unmatched `default_team` names are dropped and counted in `skipped.team_members`.
- Since #1392 it also covers person custom field values and the names in person history rows. An unmatched value is left unset and counted in `skipped.person_values`; a history row with an unmatched name stays plain text. A file can't name a person by id (`boards/tests/test_person_field_export_import_1392.py`).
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
- A write that would store a role below `admin` for a user whose group membership (highest role in the chain, `boards/permissions.py` `group_derived_board_role`) already gives them `admin` is refused with `400` `group_admin_role_floor` for every caller (#1942). A request that leaves the stored role unchanged passes.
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

**Person custom field (#1392):** `_normalize_custom_field_value` checks a card or swimlane person value with `boards/services/person_fields.py` `PersonPool`.

- The pool is the active accounts in the board's own member list, viewers included. Access to all content alone never counts, so the pool is the same for every caller and equals the rows every reader of `/full/` gets.
- Every refusal has one message, so it does not say whether an id exists, is deactivated or has all-content access.
- The value already stored on that card or swimlane passes without a check, since repeating it names nobody new. Without a pool (no board), only that value passes.
- A `CUSTOM_FIELD_VALIDATORS` or `SWIMLANE_CUSTOM_FIELD_VALIDATORS` replacement is checked against the same pool.
- MCP has no custom field write tool.
- Pinned by `boards/tests/test_person_field_1392.py`.

**Card assignee (MCP):** the username is matched case-insensitively, and anything outside the pool gets the uniform assignee error. Pinned through `update_card` by `mcp_server/tests/test_mcp_crud.py`.

**Board member list:**

- `site_admin_roster_visible` covers all-content rows, and `is_site_admin` on rows with no membership, for site-admin readers only. Then `site_admin_field_visible` also gates `is_site_admin`.
- `has_all_content_access` (#1301) goes on every row when `site_admin_roster_visible` holds, and no other reader gets the key (`boards/tests/test_all_content_site_admins_only.py`).
- `is_active`, which the assignee pickers use to leave out deactivated accounts, goes on every row for every board reader since #1392 ([ADR 0037](../adr/0037-person-custom-field.md), owner ruling 2027-01-01; `boards/tests/test_member_active_flag.py`). Why a card needs reassignment still goes to board admins only.
- The other member-row surfaces (members POST response, `member.*` events, change feed) only ever carry a real membership row.

**Group member list:** `has_all_content_access` (#2075) goes on every row (direct and inherited) for group admins who are site admins, and the key is absent for other readers. `is_site_admin` goes on direct rows for every group admin. For the group owner only, `is_active` goes on direct rows and inherited admin rows (#3671, #3712).

## Rule 14: A card placement respects its column's and its swimlane's limits

**Gated stages (#1102).** A move that changes only `gates_passed` within one column is not a placement: it writes no `CardMovement` and checks no limit, on REST and MCP alike (`boards/tests/test_stages.py::MoveGateTests`).

A move into a new column checks limits exactly as before; the stage WIP limit covers every sub-column. The bulk move (`frontend/src/utils/cardActions.ts`, `moveCardsToColumn`) omits `gates_passed` for a plain target column, so its cards land at 0 on a new column, as before. It sends `gates_passed` only when the toolbar's chosen target is a sub-column stop of a split stage (`BulkActionToolbar`).

**Rule.** A write that puts a card into a cell, or grows a card inside one,
honors the target column's `wip_limit`/`weight_limit` and, since 1.3 (#1150),
the target swimlane's, on every transport.

- A soft limit (`block`, or a board flag) refuses the write with `409` unless a board admin or site admin passes `?force=true`, or, when the board's `allow_assignee_override` is on (default off, re-read at decision time), the card's assignee with role `member` passes it with an `override_reason` and did not assign the card to themselves (`assigned_by` set and not the caller; #1923).
- A hard WIP limit refuses every role and ignores `force` (except a move back, below).
- When several limits trip, the strictest one is reported (hard before block; the column first when equal; an entry-requirements refusal is reported ahead of any soft WIP or weight limit and carries them in `also`), and one `force` covers every soft limit tripped.
- A swimlane limit applies only when the write adds to the swimlane's counted total (a move between two counted columns of one swimlane never trips it; a move into a counted column from an uncounted column of the same swimlane is checked).
- A **class of service limit** (#1103, ADR 0039) applies as well as the column's WIP limit, never instead of it, and follows the same board flags (off, block, hard). It counts the column's active cards of the card's class, in every swimlane. Only the board's current `class_of_service_field` counts: `boards/services/class_limits.py` `active_class_limits` is the one reader, and a malformed or outdated value is no limit. It is checked when the card enters the column **and when an edit changes the card's class in place**; without the second check a card could enter as one class and be relabeled past the limit. Leaving a class, saving the same class, and a move inside the column are never refused by it. It is reported after the column and the swimlane.
- Archived cards never count.
- Board import is exempt by design: it restores a board as exported.
- A **move back** (#3651) is exempt by design, from hard limits and entry requirements too: a move that returns a card to exactly the column and swimlane the actor's own latest movement of it, at most 5 minutes old, took it from. The server reads this from the card's history on every transport; the client asks for nothing and can claim nothing.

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
accepted deviation from step 5 of [How to add a rule](security-invariants.md#how-to-add-a-rule), like Rules 11 and 12: it is a placement
invariant shared by the card service's own transitions, not an authorization
check.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST move | `boards/views/cards.py` `CardViewSet.move` | `boards/services/cards.py` `move_card` -> `_move_card_attempt`: `enforce_column_limits` |
| Move back (#3651) | Every caller of `move_card` (REST move, MCP `move_card`) | `boards/services/cards.py` `_is_move_back`, under the card row lock, asked only once `enforce_column_limits` has refused the move: when it answers False, that answer stands |
| REST create | `boards/views/cards.py` `CardViewSet.create` | `create_card`: `enforce_column_limits(..., swimlane=swimlane, lock=False)` after the column lock, inside the create transaction (a refusal rolls the insert back) |
| REST Add child (#2208) | `boards/views/cards.py` `CardViewSet.children` (POST) | `create_card`: the same `enforce_column_limits` call as REST create |
| REST restore | `boards/views/cards.py` `CardViewSet.unarchive` | `unarchive_card`: `enforce_column_limits(..., swimlane=card.swimlane)` under the card lock |
| REST weight increase | `boards/views/cards.py` `CardViewSet.update` / `partial_update` | `update_card`: `enforce_column_limits(..., check_wip=False, swimlane=card.swimlane)` when `weight` goes up |
| REST class change (#1103) | `boards/views/cards.py` `CardViewSet.update` / `partial_update` | `update_card`: the class is read under the card lock before and after the write; when it changed, one `enforce_column_limits(..., check_wip=False, check_class=True)` call, shared with a weight increase, so one `force` covers both |
| Class limit settings (#1103) | `boards/views/boards.py` `BoardViewSet.perform_update`; `boards/services/column_config.py` `update_column_fields`; `boards/views/custom_fields.py` `perform_update` / `perform_destroy`; `boards/admin.py` | Board admin or site admin only; the class field is a dropdown on this board and every limit names one of its choices, checked again under the board lock |
| Bulk move | `frontend/src/components/Board/BulkActionToolbar.tsx` `handleMove` | No server bulk endpoint: one REST move per card, so each is checked as above; a refusal is reported per card (`utils/moveFailure.ts` `LIMIT_CODES`) |
| MCP | `mcp_server/tools.py` `move_card`, `create_card` | The same service calls; no tool exposes `force` |
| Django admin card form | `boards/admin.py` `CardAdminForm.clean` | `enforce_column_limits` with `role=SITE_ADMIN, force=False` (no override in the admin) |
| Django admin swimlane form | `boards/admin.py` `SwimlaneAdminForm.clean` | `limit_column_ids` validated as the API does (a non-empty list of this board's column ids, stored sorted) |
| Weight limits switched, removed or restored (#2894) | `boards/views/boards.py` `BoardViewSet.weight_limits` -> `boards/services/weight_limits.py` `apply` | Board admin or site admin only (`_require_board_settings_admin`) |
| Swimlane settings (REST) | `boards/views/swimlanes.py` `SwimlaneViewSet.perform_create` / `perform_update` | Board admin or site admin only; `SwimlaneSerializer` validates the four fields (`wip_limit`/`weight_limit` at least 1, `limit_enforcement` `block`/`hard`/`null`, `limit_column_ids` this board's columns, one message for an unknown or foreign id); `_require_live_limit_columns` re-reads the ids under the board lock |
| Column delete | `boards/signals.py` `prune_swimlane_limit_columns` (`post_delete` on `Column`) | Removes the id from every swimlane of the board on every delete path (REST, admin delete and bulk delete), and records a `swimlane.updated` for each swimlane changed; an emptied list becomes `null` |
| Example cards on a new board (#970) | `boards/services/example_cards.py` `add_example_cards`, from board create (`boards/views/boards.py`, `groups/views.py`) | Exempt by design: the board is being created in the same transaction and has no limits or entry requirements yet |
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

**Move back (#3651):**

- `_is_move_back` reads the card's latest `CardMovement`. No movement, another person's, an import row, an archive event, a null mover, column or swimlane, a card that has changed cell or sub-column since, another target, a card whose weight went up or whose class changed since, or a movement older than `MOVE_BACK_WINDOW` answers False, so every limit applies.
- Only the refusals listed in `_LIMIT_REFUSALS` can be passed. A new kind of limit error is refused to a move back too until it is added there.
- A move it lets in is marked `Moved back` in `CardMovement.notes`, and a marked movement cannot be reversed in turn. No API writes `notes`; an imported marker only withholds the exemption.
- Role, assignment, OCC, locks and gates run as on any move, and no `CardOverride` is written. A `force` the actor may use is not a refusal, so it is recorded with its reason as on any move, and a Warn still flags the card.
- The web app predicts the answer for its own moves (`frontend/src/utils/ownMoves.ts`), so it does not mark or hold back such a move. That is display only.
- Tests: `boards/tests/test_move_back_3651.py`.

Accepted consequences:

- A place filled while the card was away is not taken back, so several cards moved out, replaced and moved back within the window can leave a column that many cards over a hard limit. This can be repeated: each round needs a new move out and a new card in the freed place, and every step is in the history.
- A weight raised in the Django admin writes no weight activity, so the "got heavier" check misses it. Only staff can do this.
- A limit or entry requirement a board admin adds or tightens while the card is away does not stop its return.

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

- JSON import carries `enforce_weight_limits` and `weight_limits_suspended` through `boards/views/import_export.py` `_validate_import_parent_settings`.
- They are booleans only, `weight_limits_suspended` only with `enforce_weight_limits` false (an absent flag counts as its default, on); anything else is a 400.
- `weight_limits_restore_enforcement` is not in the file (#3611). A switched board imports with it on, so a restore there enforces every weight limit; a value in a 1.3 alpha's file is ignored.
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
- Operators turn `allow_assignee_override` on only once every instance runs 1.3, and after a rollback and roll-forward turn it off and reassign the affected cards first (`docs/administration/upgrade/1.3-deployment.md`).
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
| Attachments in a bucket (`MEDIA_STORAGE=s3`) | `visiban/media_storage.py` `build_client` | `verify=tls_trust.combined_bundle_path()`, or the public roots when unset; always explicit, so `AWS_CA_BUNDLE` cannot replace them |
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

## Rule 31: An attachment is never shown as anything but an image

A stored file is sent `inline` with its own type only when its name says it is a JPEG, PNG, GIF or WebP. Every other file is sent as `application/octet-stream` with an `attachment` disposition, and the header stays readable for any file name. Uploads also refuse a name whose extension does not match the declared type.

Why it is a rule: attachments are served from the application's own origin. The serving side cannot trust what a writer stored, and it cannot lean on a CSP header, which the X-Accel path does not keep.

| Surface | Entry point | Enforcement |
|---|---|---|
| Attachment download, every delivery mode (Django, X-Accel, S3) | `boards/views/media.py` `ServeMediaView.get` | Type and disposition decided from the stored name; `content_disposition_header`; the `X-Accel-Redirect` path is percent-encoded |
| REST attachment upload | `boards/views/cards.py` `CardViewSet.attachments` (`POST`) | `_validate_upload_mime` and `_extension_type_error` |
| Board import with files (archive) | `boards/views/import_export.py` | The type is `_type_for_filename`, the inverse of the upload's extension table, then `_validate_upload_mime`; a name with no allowed type is skipped |
| Django admin | `boards/admin.py` `CardAttachmentAdmin` | Staff only; no upload check, so the download rule is what applies |
| `seed_demo_data` | `boards/management/commands/seed_demo_data.py` | Fixed `.txt` names and contents |
| MCP | `mcp_server/tools.py` | No tool stores files today |

Tests: `boards/tests/test_attachment_headers_3594.py`, `boards/tests/test_serve_media_access.py`.

## Rule 34: Clients only ever receive `/media/` URLs for stored files

*Since 1.3 (#1466).* Attachments can be kept in an S3-compatible bucket. Every byte still goes through `ServeMediaView`, which checks board access first. No response, redirect, broadcast or log line names the bucket, its endpoint, a key or a credential, and nothing presigns a URL.

Why it is a rule: a presigned link works for whoever holds it until it expires, so removing someone from a board would no longer end their access. A bucket URL also skips the type and disposition of Rule 31.

- The endpoint, bucket and credentials come only from `MEDIA_S3_*` environment variables. Making one an admin setting or an API field would let whoever controls it redirect every file, or make the server send requests to an address they choose.
- New uploads get random object names, so two can never share one and their file names never reach a bucket log. Files moved by `copy_media_to_object_storage` keep their local key, which can contain the original file name.
- A failure becomes `MediaStorageUnavailable` with a fixed message. botocore's own text holds the endpoint and bucket, so only the error class and the S3 code are logged.

| Surface | Entry point | Enforcement |
|---|---|---|
| Attachment download | `boards/views/media.py` `ServeMediaView.get` | The access check runs first. With `MEDIA_STORAGE=s3` the view reads the whole object and sends it; names outside `attachments/` are `404` |
| `url` in the attachment list, upload and edit answers | `boards/serializers.py` `CardAttachmentSerializer.get_url` | `S3MediaStorage.url` returns `MEDIA_URL` plus the name |
| Django admin | `boards/admin.py` `CardAttachmentAdmin` | The file link is the same `S3MediaStorage.url` |
| REST errors (upload, download, export and import with files) | `visiban/exceptions.py` `api_exception_handler` | `MediaStorageUnavailable` becomes a fixed `503` body |
| Logs | `visiban/media_storage.py` `S3MediaStorage._translate` | Class and code only; `settings.LOGGING` silences `boto3`, `botocore`, `s3transfer` and `urllib3` |
| `copy_media_to_object_storage`, `purge_orphaned_attachments` | `boards/management/commands/` | Print counts, and file names only at `--verbosity 2`; never the bucket or endpoint |
| MCP | `mcp_server/tools.py` | No tool returns a file URL today |

Tests: `boards/tests/test_media_object_storage_1466.py`, `boards/tests/test_media_s3_settings_1466.py`.

# Role and membership rules

This page holds 9 rules of the [Security Invariants Registry](security-invariants.md): group placement and ownership, board access answers, role values, planned child release and when the caller of an access write is judged.

**Go deeper:** The registry lists every rule by name and says [how to read a rule](security-invariants.md#how-to-read-a-rule).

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

Leaving a **subgroup** also ends the access inherited from each group above it
that is neither the destination nor above it. The admins above the highest of
those decide, so the caller needs admin on a group that **stays** above the
board, or, when none stays (another tree, or no destination), on the top-level
group, which has no parent; or all-content access. Admin of a group in the
middle is not enough to take a board out of that group. Moving or deleting the
subgroup itself follows the same rule (Rule 18), written once as
`groups.models.user_may_end_group_access`. No destination (a personal board) is
the strictest case and the guard's default (#3605).

The guard is `groups.views.require_group_admin_to_leave`. It fails closed (an
anonymous caller, a missing user or a group that cannot be read is denied) and
reads the group being left again, from the locked board row where there is one.

| Surface | Entry point | Enforced via | Refusal |
|---|---|---|---|
| Board `group` field (`PATCH`/`PUT`) | `BoardSerializer._check_group_change` (validation, and again under the board lock through `recheck_group_under_lock`) | `require_group_admin_to_leave` | `403` |
| Move group | `BoardViewSet.move_group`, after the board row lock, against the group the locked row names | `require_group_admin_to_leave` | `403` |
| Imports, create in group, board create | Only place a new board; there is no group to leave | Not applicable | |
| Django admin board form | Staff-only, as above | Not covered by this rule | |
| Group delete | The board's group foreign key is set to null by the delete | Rule 18: owner plus admin standing on that group and, for a subgroup, admin on an ancestor; while its subtree holds boards, the leave rule with no destination | |
| MCP and WebSocket consumers | No writer of `Board.group` | Not applicable | |
| Management commands and seed data | Operator tools, not request paths | Not covered by this rule | |

The group being left is read fresh, not locked, so a demotion that commits after
the check serializes as "leave first, then demotion", consistent with Rule 6's
"fresh read, not a wait" window.

Tests: `boards/tests/test_board_group_field_validation.py`
(`RequireGroupAdminToLeaveAbsentInputTests` builds the guard without its
inputs), `boards/tests/test_group_placement_roles.py`,
`groups/tests/test_subgroup_parent_standing_3605.py`, and the
`GROUP_PLACEMENT_PINS` entries in `accounts/tests/test_auth_entry_points.py`.

Every API surface in the placement table judges the caller's group standing again
inside the write transaction, after taking the group row lock
(`groups.services.lock_group_for_board_placement`), as `PATCH`/`PUT` does
through `BoardSerializer.recheck_group_under_lock`.

- The second check reads the group and the caller's memberships again (`groups.views.require_group_admin_reread` for group board create, move group and the imports; `BoardSerializer._check_group_change` with `reread=True` for board create and `PATCH`/`PUT`).
- So a change to the caller's role or to the group's parent chain that committed since the first check refuses the placement.
- It is a fresh read, not a wait: the placement lock is `FOR KEY SHARE` and a role change or removal takes `FOR NO KEY UPDATE` (`groups/services.py`), which do not conflict.
- What remains is a change that commits after the second check. It serializes as "placement first, then the change", because the change reads nothing the placement writes.
- Closing that would need a share lock on the caller's membership rows, which is deliberately not taken (the same accepted window as in Rule 35).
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

- An explicit row is judged by that row, so a row outside `BoardMembership.Role.values` grants nothing and group membership doesn't re-admit it. The one exception is an admin of the board's groups, whom a lower valid row doesn't limit (`boards/permissions.py` `explicit_board_role`).
- The highest role in the group chain decides (`groups/roles.py` `highest_group_role`). A group role outside `GroupMembership.Role.values` is skipped.
- Pinned by `boards/tests/test_viewer_assignee.py` `MemberSetLadderTests` (#1866).

**Board roster on `/full/`:**

- Group-inherited roles use the same rule: the highest role in the chain, and admin for a group admin with a lower explicit row.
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
- A stored group role outside `GroupMembership.Role.values` is skipped in the ancestor walk (`highest_group_role`).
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

- An inherited row whose stored role is outside the enum is skipped, and the ancestor row with the highest role within the enum is listed instead.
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
- An admin role from an ancestor group counts (#3712). The transfer then writes that person's direct `admin` row in the same transaction, so the owner always holds one.
- The new owner's account row is locked first, then the group row `FOR UPDATE`, which queues with the member-change lock.
- For a new owner without a direct admin row, the ancestor rows are locked with the group in one pk-ordered statement, and the chain is read again from the locked rows. So a removal or demotion on the ancestor, or a move of an ancestor, can't end the role between the check and the write. An ancestor that isn't locked ends the chain, so an unresolved role is refused.
- Pinned by `groups/tests/test_transfer_to_inherited_admin_3712.py`.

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

## Rule 18: Deleting a group and transferring its ownership need an admin membership on that group

**Rule.** Deleting a group and transferring its ownership are refused unless the
caller owns the group and holds the `admin` role on that group's own membership
row.

- Ownership alone doesn't qualify, and neither does a membership on a descendant or an ancestor.
- Deleting a **subgroup** also needs admin above it, by the leave rule of Rule 6 (#3605). The boards of the subtree become personal, so while it holds any, that is admin on the top-level group. With none, admin on any ancestor is enough. Ownership transfer needs neither: the parent chain stays.
- A site admin with `can_access_all_content` may still delete a group.
- A group whose owner lost the admin row is repaired through the Rule 11 repair path (a superuser's ownership transfer), not through its owner.

**Why.** A well-formed group always gives its owner a direct admin row (Rule 11),
so the extra check changes nothing for well-formed data. It closes the case where
that row was removed by bad data: the owner's remaining access is then through a
membership elsewhere in the tree, and the two actions shouldn't be reachable on
the strength of the stale `owner` column.

| Surface | Entry point | Enforced via |
|---|---|---|
| Group delete (REST) | `groups/views.py` `GroupViewSet.destroy` | `_is_owner_with_admin_membership`, or `can_access_all_content`; then `_subgroup_delete_refusal` for a subgroup, before the lock for what any delete needs, and again on the row and the boards read under the subtree locks; refused with `403` |
| Group move (`parent`) | `groups/serializers.py` `check_parent_change` | `user_may_end_group_access` from the group to the new parent, the same predicate; an unknown parent counts as no destination; refused with `403` |
| Group ownership transfer (REST) | `groups/views.py` `GroupViewSet.transfer_ownership` | `_is_owner_with_admin_membership`; refused with `403`. `transfer_group_ownership` then re-checks the owner under the group row lock |
| Group ownership transfer (Django admin) | `groups/admin.py` `GroupAdmin` transfer action | Superuser only; it is the repair path and doesn't use this check |

**Group delete (REST):** the `403` carries the same `{detail}` body as for a non-owner. The owner is checked again under the row lock. An owner with no standing above a subgroup gets a `detail` that says so.

Coverage: `groups/tests/test_group_owner_admin_membership_2114.py` and
`groups/tests/test_subgroup_parent_standing_3605.py`.

## Rule 19: A planned child is released by a system write, not by a role on the child board

*Since 1.3 (#2371).* When a parent card reaches (or skips past) the column a
planned child is needed at, the child is released even if the person who moved
the parent holds no role on the child's board. The release is a system write
caused by the link:

- It sets `CardParentLink.planned_released_at` with a conditional update (claimed once) and writes one `planned_released` history row with no actor. Its values name no parent, board, column or mover. It stores only the id of the parent's `CardMovement` (`cause_movement_id`, #2551), resolved only by `planned_children.release_moves_for_viewer`, per viewer.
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
| History: timeline (#2551) | `boards/views/cards.py` `CardViewSet.timeline` | `planned_children.release_moves_for_viewer`: `parent_move` only with a role on the board the parent is on now, else `null` |
| History: activities | `CardActivitySerializer` (`GET .../cards/{id}/activities/`), MCP `_serialize_activity` | Rows carry only a cause code and `planned`/`now` or the due date; `cause_movement_id` is not listed |
| History: export and import (#2551) | `boards/views/import_export.py`, `boards/views/group_bundle.py` | `cause_movement_id` is never written to a file and never read from one |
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
- Their stored values carry no parent, board, column or person, except the actor of a manual or create write made on the child board itself.
- The parent's title, column or mover is never snapshotted on the child's row: it would reach readers who cannot open the parent, and outlive a purge of the parent's history.
- `cause_movement_id` is set only when a parent's move released the child. A column reorder and a Django admin column edit write no movement, so they set none.
- `release_moves_for_viewer` judges the role on every read (`get_board_roles`), and an absent or anonymous viewer gets nothing, failing closed.
- `parent_move` is `null` alike for a hidden parent, an older row, a reorder, a deleted or purged parent and a pull, so `null` never tells a reader that a parent is hidden.
- A new reader of `CardActivity` rows must not list `cause_movement_id`.
- Tests: `test_planned_release_parent_move_2551.py`.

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

## Rule 25: A direct group role is never written below an inherited admin role

**Rule.** A direct `GroupMembership` role may not be written lower than an
`admin` role the same user inherits from an ancestor group (any ancestor within
the capped walk, not only the parent).

- Writing `admin`, or any role where no ancestor grants admin, is allowed.
- Re-saving a row's unchanged role is not a write.
- Existing rows are left as they are, and a move that leaves a direct role below a newly inherited admin is tolerated: the rule governs role writes, not the later context of a row.

**Why.** The highest role in the chain is the one in effect, for the group and
for its boards, so a direct `viewer` row under an inherited `admin` would change
nothing. Refusing it tells the admin that the person was not limited. A row
below an inherited `member`, `collaborator` or `viewer` can be written; it has
no effect while the inherited role stands, and the Access tab says so.

**One lookup rule.** `groups/roles.py` `highest_group_role` is the only place
that picks a role out of a group chain. Every reader goes through it, or repeats
it in SQL where noted:

- Board roles: `boards/permissions.py` `get_board_role`, `get_board_roles`, `group_derived_board_role(s)`; `boards/utils.py` `_group_inherited_roles`; the `/full/` roster; `boards/services/reassignment.py` `AccessSnapshot`. The board socket, MCP, exports and webhooks use these.
- Group roles: `groups/models.py` `group_role_resolver`; `groups/services.py` `highest_inherited_role`; the members list; `groups/access_diff.py`; the subgroup frames in `groups/broadcast.py`.
- SQL: `groups/counts.py` `raising_direct_memberships` and the winner subquery in `GroupViewSet.members_paged`.
- Group admin checks (`user_is_group_admin` and its bulk forms) ask for an admin role anywhere in the chain, which is the same answer.

A new reader calls the helper and joins `groups/tests/test_role_lookup_consistency.py`,
which asks every lookup about one tree and compares the answers.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST member role change | `groups/views.py` `GroupViewSet.update_member` (PATCH) | `groups/services.py` `set_member_role` calls `refuse_role_below_inherited_admin` before writing; the view answers `400` with `code: below_inherited_admin` |
| Ownership transfer (REST and Django admin) | `groups/services.py` `transfer_group_ownership` | Writes `admin` only: through `set_member_role`, as a new direct row for an inherited admin (#3712), and as the previous owner's row. So the rule cannot refuse it |
| Invite link join | `groups/views.py` `JoinGroupView.post` | Calls `refuse_role_below_inherited_admin` before `get_or_create`, when no membership exists yet; a refusal answers `400` with the same code and leaves the invite unconsumed |
| Invite-only registration and its confirmation grant | `groups/invite_registration.py` `_grant_membership` | Same check before `get_or_create`; a refusal raises `InviteTokenError` with the code, rolling back the claim |
| Group create | `groups/views.py` `GroupViewSet.perform_create` | Writes the creator's `admin` row only |
| Member add, JSON/CSV import, Trello import, MCP, Django admin | — | No path writes a group role (there is no direct member-add endpoint, imports place boards, not group memberships, and the Django admin has no membership inline) |
| Move (re-parent) | `groups/moves.py` `reparent_group` | Not a role write; deliberately not checked (see the rule) |

The shared check is `groups/services.py` `refuse_role_below_inherited_admin`,
outside `visiban/authorization.py` beside the role writer it guards, a deviation
from step 5 of [How to add a rule](security-invariants.md#how-to-add-a-rule). It denies when an input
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

## Rule 35: An access write judges the caller under its lock

**Rule.** A write that changes a role, a membership, an owner, an invite, a share link,
a board's or subgroup's place or an account access flag, or that sets another
account's password or a sign-in record in the Django admin, reads the caller's standing
again from the database after it holds its row lock and before it writes. A caller who no
longer has the standing gets `403`, and nothing is written.

**Why.** The role checked when a request starts can be gone by the time its lock is
granted, because the change it waited for may be the one that took the role away.

- The account is read again too, not only the role. `request.user` carries the flags of the moment it was authenticated.
- The helpers refuse an absent, anonymous or inactive caller.
- The second check is a plain read. It locks no account or membership row, so the lock orders in Rule 11 and in [Lock order](service-layer-lock-order.md) don't change. A change to the caller that commits after that read is ordered after the write.
- The two routes that lock account rows first (`lock_admin_accounts`) include the actor's row in that one pk-ordered statement.
- Read paths are not affected.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board member add, role change and removal | `boards/views/boards.py` `BoardViewSet.members`, `remove_member` | `boards/views/_helpers.py` `require_board_admin_reread`. The site-admin target rule uses the account it returns |
| Board invite create, send and revoke | `boards/views/invites.py` `BoardInviteLinksMixin` | `require_board_admin_reread` |
| Board share link create, rotate and turn off | `BoardViewSet.share` (POST, DELETE) | `require_board_admin_reread` |
| Board group change | `BoardViewSet.move_group`; `perform_update` when `group` is sent | `require_board_admin_reread`, plus the group checks of Rule 6 |
| Board create in a group and imports | The placement surfaces of Rule 6 | `groups/views.py` `require_group_admin_reread`, or `BoardSerializer.recheck_group_under_lock` |
| Group member role change and removal | `groups/views.py` `GroupViewSet.update_member` | `_recheck_member_change`, which calls `require_group_admin_reread` and repeats the site-admin target rule |
| Group invite create, send and revoke | `GroupViewSet.invite_links`, `invite_link_send`, `revoke_invite_link` | `require_group_admin_reread` |
| Subgroup create | `GroupViewSet.perform_create` | Group admin on the parent chain reloaded under its lock |
| Group move and undo | `groups/moves.py` `reparent_group` | `check_parent_change` with the account read under the chain lock |
| Group ownership transfer (REST and Django admin) | `groups/services.py` `transfer_group_ownership` | `_require_transfer_actor`: an active account for the owner route, an active superuser for the admin route. An owner who changed meanwhile keeps the documented `400` |
| Group delete | `GroupViewSet.destroy` | The account, read again under the subtree locks (`_account_as_stored`): owner or all-content access, and standing above the group (Rule 18) |
| Board delete | `BoardViewSet.destroy` | `require_board_owner_reread` under the board lock: owner or all-content access |
| Admin API account changes | `accounts/admin_views.py` `AdminUserDetailView.patch`, `AdminUserDeactivateView.post`; account create | `current_site_admin` or `actor_standing_refusal` |
| Site invite create, send and revoke; board invite revoke by a site admin | `AdminInviteLinkListCreateView`, `AdminInviteLinkSendView`, `AdminInviteLinkRevokeView`, `AdminBoardInviteLinkRevokeView` | `actor_standing_refusal` |
| Site settings and email settings changes | `AdminSettingsView.patch`, `AdminEmailSettingsView.patch` | `actor_standing_refusal` under the settings row lock |
| Clearing a sign-in lockout | `AdminUserClearLockoutView.post` (takes no lock) | `current_site_admin`; the superuser target rule uses the account it returns |
| Django admin: site settings save | `accounts/admin.py` `SiteSettingAdmin.save_model` | `require_current_admin_actor` under the settings row lock |
| Django admin: account add, change and delete; board add, change and delete; board membership add, change and delete | `accounts/admin.py` `VisibanUserAdmin`; `boards/admin.py` `BoardAdmin`, `BoardMembershipAdmin` | `visiban/admin_actor.py` `require_current_admin_actor`, `admin_actor_may`: active, staff and the model permission. Staff status, permission groups and permissions also need a current superuser |
| Django admin: setting or disabling an account's password | `accounts/admin.py` `VisibanUserAdmin.user_change_password` | `require_current_admin_actor` under the target account's row lock. The protected-account rule uses the account it returns |
| Django admin: permission group save and delete | `accounts/admin.py` `SuperuserOnlyGroupAdmin`, `CurrentSuperuserDeleteMixin` | `require_current_superuser_actor`: `require_current_admin_actor`, and the account is still a superuser |
| Django admin: email addresses, provider accounts, apps and tokens, API tokens and sites: add, change, delete, and "mark as verified" | `accounts/admin.py` `LockedRowVersionAdminMixin.save_model`, `CurrentSuperuserDeleteMixin`, `EmailAddressVerifyMixin.make_verified` | `require_current_superuser_actor` under the record's row lock; "mark as verified" asks for each address |
| Joining by invite | `JoinBoardView`, `JoinGroupView` and the registration grants | The person joining needs no role; the sender is judged under the lock (Rule 2) |
| MCP and WebSocket | No tool or frame writes a role, a membership, an owner, an invite or an account flag | Not applicable |
| Django admin: cards, columns, swimlanes, labels, comments, checklists, attachments and notifications | `boards/admin.py` | Not covered: these pages write none of what this rule lists. Judged when the request starts |
| Management commands | Operator tools, no request user | Not covered by this rule |

Coverage:

- `boards/tests/test_board_access_write_order.py`, `groups/tests/test_group_access_write_order.py` and `accounts/tests/test_account_write_order.py`: on PostgreSQL, each write queued behind a change to its caller, and queued writes by a caller who still has the role. Everywhere, each helper without its input.
- `accounts/tests/test_auth_entry_points.py` `CALLER_REREAD_PINS` checks that each function above still calls its helper.

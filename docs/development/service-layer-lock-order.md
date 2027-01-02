# Service layer: lock order and concurrent writes

The order in which writers take row locks, and how writes race deletes. What a service function owns is on [Service Layer](service-layer.md).

## Lock order is a contract

Concurrent moves queue instead of deadlocking only because every caller takes the same locks in the same sequence. These rules are easy to undo by accident.

**Card and column locks (#1522, #1566, #1567, #1588):**

1. **Never lock card rows one statement at a time.** Locking the moved card and then its siblings deadlocked two moves out of one cell: each held its own card and wanted the other's. The source cell is known only after the card is read, so `move_card` reads it unlocked, locks the cells, and re-checks the card under the lock. It retries if a concurrent writer changed it, and returns `409` if that keeps happening.
2. **Lock columns after cards, in one pk-ordered statement.** Source and target columns lock together, before the `CardMovement` insert takes key-share locks on both.

    A column reorder holds `FOR UPDATE` on every column (`position` is part of a unique key) in the same pk order. A move that locked only its target column deadlocked against a reorder. For that reason the column lock is taken on every move, including a reorder within one cell.
3. **Use `FOR NO KEY UPDATE` for the column lock**, so that it does not block the key-share locks unrelated inserts take on the column (a card created in it, say). Under the current order a plain `FOR UPDATE` would not make two moves deadlock; the mode is pinned only by `test_move_locks_cards_then_columns_in_pk_order`.
4. **Re-read the cells' members once the columns are held (`_require_cells_locked`).** The card-row lock statement locks the rows of the snapshot it took before it waited.

    A card that a concurrent move commits into a cell during that wait is not locked, so the later compaction or shift `UPDATE` would lock it outside pk order and a third move could deadlock.

    Every service path that puts a card into a cell (`create_card`, `move_card` and the tools that call them) takes the column rows, so `move_card` retries if any cell member is unlocked.
5. **Django admin follows the same order (#1588).** `CardAdminForm.clean` locks the card row and re-reads it. It then locks the source and target columns in one pk-ordered statement whenever the card's column or swimlane changes (archived cards included) or a WIP/weight check runs. The check counts under that lock.
6. **`create_card` against a column reorder (#1566).** Fixed by taking the reorder's board-row lock `FOR NO KEY UPDATE`. The card insert's foreign-key check needs `FOR KEY SHARE` on the board row at commit, which a `FOR UPDATE` board lock blocks while the reorder waits on the column the create holds.
7. **The swimlane row comes last: card -> column -> swimlane.** A swimlane limit counts cards across columns, so the column lock cannot serialize two moves into one full swimlane through different columns.

    - When the target swimlane has a limit the placement is checked against, `enforce_column_limits` locks that swimlane row `FOR NO KEY UPDATE` after the column rows, and counts under it.
    - No path takes a card or column row after a swimlane row.
    - A move then needs `FOR KEY SHARE` on the board row for its `CardMovement` insert. So a writer that holds the board row and waits on a swimlane row must not hold the board row `FOR UPDATE`.
    - The swimlane reorder therefore takes it `FOR NO KEY UPDATE`; `FOR UPDATE` deadlocks with such a move (`test_swimlane_limit_lock.py` pins both).

8. **Stage track fields come after the column: card -> column -> field definitions.** Whether a field still has a stage track decides two things, and both reads span columns: whether its swimlane "not applicable" exceptions are deleted, and whether its Dimension switch may be turned off.

    So these writers lock the definition rows of the old and new track fields `FOR NO KEY UPDATE`, in one pk-ordered statement, before they read tracks (`services.stages.lock_track_fields`):

    - the stage save (`PUT .../stage/`), after its card and column locks
    - the REST and admin column deletes, after their cascade locks

    Related orders:

    - Turning the switch off locks the board row and then the same definition row.
    - Turning it on locks the board row, then every card with a hidden plan for the field (`services.custom_fields.lock_field_cards`, one pk-ordered statement, `FOR NO KEY UPDATE`), then the definition row (#3488). Cards after the definition could deadlock with a dimension plan write.
    - A save with `choice_renames` takes the same order; the cards are those holding an old choice name (#3489).
    - A save that changes the choices of a field with class limits (#1103) then locks the board's columns that hold limits (`services.class_limits.sync_limits_to_choices`), in one pk-ordered statement: board -> cards -> definition -> columns. The pk order is rule 2's: a card move and a column reorder lock columns without taking the board row first, so a save that locked them in board order deadlocked with a move on a reordered board. The stage and entry requirement saves lock a column before a definition, and cannot deadlock with it because all of them take the board row first.
    - The entry requirement save locks its fields in pk order too (board -> column -> fields).
    - A dimension plan write locks card -> field.

    None of these takes the board row after the field rows: the stage save holds a column row, and a column PATCH holds the board row and waits on the column, so a board lock there would close a cycle.

**Deleting a user from the Django admin (#1616):** locks go user, group, card, user, in three statements.

1. **Statement 1.**
    - Locks the targets, the acting administrator, the active site-admin and superuser rows, and the account rows of every admin of a group a target actively administers (`groups.services.admin_accounts_of_groups_administered_by`, #1814) `FOR NO KEY UPDATE`. That does not block the `FOR KEY SHARE` that card writes and board inserts take on a user row.
    - Then locks, `FOR NO KEY UPDATE` and in pk order, the rows of every group a target actively administers (`groups.services.lock_groups_administered_by`). Every group member removal, demotion, and ownership transfer takes this lock first, so for those groups the "keep an active group admin" refusal judges admin rows that nothing can alter before the delete commits.
    - The set is the groups the targets actively administer when statement 1 runs.
        - A promotion of a target, or an ownership transfer to one, locks the target's account row first, so it queues behind the delete and then finds the membership gone.
        - The other admins' account rows are held, so a deactivation of one of them queues too.
        - An account made a group admin after statement 1 is counted by the statement 3 re-check without its row held.
    - Account rows before group rows is the order every group writer that locks an account row follows (Rule 11 of `docs/development/security-invariants-roles.md`, and `groups/services.py` above `lock_member_accounts`). Any other group writer needs at most `FOR KEY SHARE` on a user row, which statement 1 does not block, so taking the group rows after the user rows cannot invert.
2. **Statement 2.** Locks the owned boards' rows `FOR NO KEY UPDATE`, then the cards the cascade will write (the owned boards' cards and every card carrying a reference to a target) `FOR UPDATE`, then the owned boards' entry columns (`lock_cards_for_cascade()` with `boards=` and `entry_columns=`, #1602). The board -> card -> column order matches every other container delete.
3. **Statement 3.** Locks the target rows `FOR UPDATE` and judges the refusals again, so a board committed by then is seen and the delete is refused.

**Yes, but:** the card set is a snapshot taken at statement 2, so a card that gains a reference to a target between statements 2 and 3 is not locked.

- The cascade's `SET NULL` update of it runs while the delete holds the user row `FOR UPDATE`. A writer holding that card, which needs `FOR KEY SHARE` on the user at commit, can deadlock with it.
- PostgreSQL aborts one side, which can be the delete; no data is lost.
- Apart from those group rows, tables not scoped to a card are not locked.

## Writes to an existing card vs. a hard delete (#1587)

- **Who:** `update_card`, `archive_card`, `unarchive_card` (before it takes the column row lock to pick a slot, and before its column limit check), `block_card` and `unblock_card` (#1149), `set_dimension_plan` (#2703), and the card-child writes in `CardViewSet` (comment, checklist item, and attachment create; checklist item edit and delete, which write an activity row) call `lock_card_for_write()` first in their transaction. It locks the card row `FOR NO KEY UPDATE` and raises `CardNotFound` (a `404`) if the row is already gone.
- **Relation create** gets the same answer from its pk-ordered lock on both cards.
- **`delete_card`** locks the row `FOR UPDATE` before Django collects its cascade, and re-checks `archived_at` under that lock so a card archived concurrently is still refused.
- **Why:** without them, a delete committing mid-write let `update_card`'s `save()` fall back to an `INSERT` that re-created the deleted card, made an archive or restore's `save(update_fields=...)` match no row (a `500`), or failed the child insert's deferred foreign-key check at commit (a `500`).
- **Order:** it is a card row, so it goes before any column row the transaction locks.
- **Stale instance (#1598):** `lock_card_for_write()` returns the row it locked, and `update_card` copies it onto the caller's pre-lock instance before `apply()`. `serializer.save()` writes every column of that instance, so without the re-read an archive or move committed between the caller's read and the lock was written back over: `archived_at` cleared and the card returned to its old cell with no `CardMovement` row. The archived guard and the `use_move_endpoint` cell check are re-run on the locked state.
- **Archive/unarchive:** both re-check `archived_at` on the locked row.
    - A card archived (or restored) by a concurrent request in that window gets the existing no-op answer (`200` with the card, no second `CardMovement` row, broadcast, or hook).
    - The `ARCHIVED`/`UNARCHIVED` movement row and the restore's column limit check use the card's cell as it is under the lock, not the cell a concurrent move took it out of.
    - Both also read the set of cards the card blocks under that lock, as `delete_card` does. So a `blocks` relation created while they waited still gets its peer a `card.updated` frame (relation create locks both cards, which conflicts with the card lock).

## The response render is a delete race too (#1585)

- **REST:** the view's render callbacks for `move_card`, `archive_card` and `unarchive_card` raise `CardNotFound` (`404`) when the card is gone by the time they re-read it, rather than leaking `Card.DoesNotExist` as a `500`. Inside the service's transaction that rolls the write back with no broadcast. For the renders that run after `archive_card`'s transaction (and the `unarchive_card` no-op) the write is already committed and the answer is still `404`, because a `200` would have to invent a payload for a card that no longer exists.
- **Django admin card-child hooks (comment, checklist)** cannot surface a DRF `NotFound`, so they differ:
    - `save_model` takes `lock_card_for_write()` on the parent card before inserting the row (as the REST endpoints do, #1587) and answers a Django `Http404` if the card is already gone. A card delete can no longer fail the deferred foreign-key check at commit with a `500`.
    - The delete hooks look the card up by id rather than through the lazy `obj.card`, and skip the `card.updated` broadcast for a vanished card.
    - `delete_queryset` refetches every card before recording any event, so a card vanishing part-way cannot leave a partial broadcast.
    - `CardAdmin.save_model` likewise skips the broadcast for a vanished card.

## Container deletes (column, swimlane, board)

**Cards first (#1599).** Deleting a column, swimlane, or board cascades to its cards and has the same race. `ColumnViewSet`, `SwimlaneViewSet`, and `BoardViewSet` call `lock_cards_for_cascade()` first in their delete transaction.

- It locks every card the delete will cascade to, archived ones included, `FOR UPDATE` in one statement ordered by pk, before Django collects the cascade.
- A child write that already holds a card lock commits first, so the cascade sees its new rows and removes them. A child write that arrives later waits, finds the card gone, and answers `404`. Without the lock, the container delete failed its own deferred foreign-key check at commit with a `500`.
- Card rows are locked before the container row, in pk order, like `move_card`'s card lock, so the two queue rather than deadlock.
- The statement locks `FOR UPDATE OF` the card table only, so a filter that joins (the user admin's `board__owner`) does not also lock board rows.
- **Link peers (#2409).** The statement also locks the cards' link peers (the parent and child cards they are linked to), on any board, in the same single pk-ordered `FOR UPDATE`, so a link writer holding a peer queues instead of deadlocking. A change to the peer set before the lock is held triggers the same savepoint retry as a changed card set, and the same `ContainerChanged` when every attempt loses. The single-card counterpart, `card_links.lock_card_and_link_peers`, answers `LinksChanged` (`code: links_changed`, a `ContainerChanged` subclass).

**Entry columns (#1602).** The card statement locks the rows of its snapshot, so on its own it did not cover a card that entered the container after it ran:

- A card `create_card` inserted into the container, or one `move_card` moved into an empty cell of it (no container card to wait on), could commit before the collector's card `DELETE`. The delete then failed the same deferred foreign-key check at commit with a `500`.
- The other order was a `500` too: a create that queued behind the delete found its column gone (`Column.DoesNotExist`), and a create or move into a deleted swimlane failed its own deferred check.
- Locking the container row before the cards would close it but inverts the card -> column order above. The fix keeps that order and reuses the guarantee `move_card`'s re-check (#1567) rests on: every path that puts a card into a cell (`create_card`, `move_card` and the tools that call them, and the Django admin card form through `lock_card_cell_entry`, #1588) holds that cell's column row `FOR NO KEY UPDATE` until it commits.
- The destroy paths therefore pass `lock_cards_for_cascade(cards, entry_columns=..., boards=...)` the column rows a card can enter through (the deleted column itself, or every column of the board for a swimlane or board delete) and the board row(s).
- After the cards, the helper locks those columns in one pk-ordered `FOR NO KEY UPDATE` statement, the same mode and order as `move_card`'s column lock. Once it holds them no card can enter the container, and any card that entered before has committed, so the helper re-reads the container's cards. If one is not among the rows it locked, it rolls back to a savepoint (which releases that attempt's row locks) and repeats.
- It does not lock the newcomer in a second statement: that would take a card row after a column row, and could deadlock with a move of that card that holds it and waits on the column.
- A container that gains a card on every one of three attempts raises `ContainerChanged`, which the REST views answer with `409` (`code: container_changed`) and nothing deleted.
- **Entry side:** `create_card` and `move_card` re-check their target column (from the locked rows) and swimlane once they hold the column row, and answer `404` (`ColumnNotFound` / `SwimlaneNotFound`) for a container deleted while they waited. The Django admin card form makes the same checks and refuses the save with a form error. `move_card` re-reads the swimlane only when the card changes swimlane: a container the card is already in has to lock the card first, so the card lock already answers that case.

**Board row first (#1604, #1566, #1631).** Holding the entry columns needs the board row taken first.

- Column create, swimlane create, and swimlane reorder lock the board row `FOR UPDATE`; column reorder locks it `FOR NO KEY UPDATE` (#1566). Each does so *before* any column or swimlane row.
- A board delete that held the board's columns and only reached the board row at its final `DELETE` deadlocked against a column reorder that held the board row and waited on a column (the shape #1604 describes, which the early column lock made easy to hit).
- So every container delete locks its board row(s) first, pk-ordered, `FOR NO KEY UPDATE`, before the cards. That covers the REST column, swimlane, and board views, and the column, swimlane, board, and user admins. The mode conflicts with every board-row lock above, so a structure write and a container delete on one board queue whole, in either order, in the same board -> column order.
- It does not conflict with the `FOR KEY SHARE` a card insert takes on the board at commit. `FOR UPDATE` would, and a `create_card` holding a column would then wait on the board while the delete waits on that column.
- **`lock_board_row_or_404`:** a request that queued behind a board delete finds the board gone and answers `404` through it. Every board-row lock site in the views uses it: column and swimlane create and reorder, card and swimlane custom-field definition create, label create, saved-filter create, star, member add and removal, the invite caps (shareable link create and emailed invite send), and the invite join (#1631).
- The invite-only registration path takes the same board lock through `boards.invites.lock_invite_board` and answers `invite_invalid` rather than `404`. Definition update and delete, label update and delete, and column and swimlane update take the board row `FOR NO KEY UPDATE` and then their own row through `lock_board_and_row_or_404`. The Django column admin raises `Http404` instead.
- The board lock also closes the case where a column is created mid-delete. The REST column create and the Django column admin (on add and on edit) take the board row first, so no column can appear in, or be re-pointed at, the board after the delete's column statement, and `entry_columns` covers every column a card can enter through.
- No path takes a board-row lock after a card or column lock in the same transaction.

## The full lock order

| Transaction | Lock order |
|---|---|
| Container delete (column, swimlane, board; REST and admin; user admin for owned boards) | board row(s) `FOR NO KEY UPDATE` -> container's cards `FOR UPDATE` (one pk-ordered statement) -> entry column rows `FOR NO KEY UPDATE` (one pk-ordered statement) -> the collector's `DELETE`s |
| Card entry (`create_card`, `move_card`, `create_card_at_position`, admin card form) | (board row) -> card rows -> column rows -> (swimlane row) |
| Card write and card delete | (board row) -> card row -> any column row -> (swimlane row) |
| Labels and custom-field definitions a card create or update names (REST, MCP, admin card form) | never row-locked; re-read after the board row `FOR SHARE` above |
| User deactivation with board transfer (`AdminUserDeactivateView`) | user row `FOR NO KEY UPDATE` -> owned board rows, `UPDATE` in pk order (#1632; was `FOR UPDATE`, which deadlocked with a card write's commit-time `FOR KEY SHARE` on the user) |
| Needs-reassignment bulk assign (`bulk_assign` -> `_assign_on_board`, #3354) | one transaction per board: board row `FOR SHARE` -> that board's named cards `FOR NO KEY UPDATE` (one pk-ordered statement) -> the `UPDATE`s. No transaction holds two boards |
| Group move "Unassign now" and its undo (`_unassign_cards`, `_restore_unassigned_cards` in `groups/moves.py`, #3031) | inside the group parent change transaction below, after its chain lock: every affected board row `FOR SHARE` (pk order) -> the cards `FOR NO KEY UPDATE` (one `lock_card_for_write` each, in card pk order across boards) -> the `UPDATE`s |
| Card and swimlane custom-field definition reorder | board row `FOR NO KEY UPDATE` -> the definition rows `FOR UPDATE` (one pk-ordered statement) -> `bulk_update` |
| Column reorder | board row `FOR NO KEY UPDATE` -> every column row `FOR UPDATE` (pk order) |
| Column or swimlane create, custom-field definition create, invite caps | board row `FOR UPDATE` -> its own rows |
| Swimlane reorder | board row `FOR NO KEY UPDATE` (#1150; was `FOR UPDATE`) -> the board's `BoardLaneView` rows it keeps up to date, one `UPDATE` (#2705) -> the swimlane rows, `bulk_update`. The view rows come first because a user delete also takes that user's before the swimlane rows it clears a reference on |
| Column delete's swimlane cleanup (`prune_swimlane_limit_columns`, #1150) | after the container delete's board -> cards -> column locks, an `UPDATE` of each swimlane row whose `limit_column_ids` named the column, then a `swimlane.updated` event for each (none when a board or user delete started the cascade) |
| Invite redemption (join view; invite-only registration, REST and OAuth) (#1631) | (registration only: signup address lock of the email and the username, `lock_signup_email`, #3555) -> board row `FOR NO KEY UPDATE` (`lock_board_row_or_404` / `lock_invite_board`) -> invite row `FOR UPDATE` (or the registration claim's conditional `used_at` `UPDATE`) -> membership and redemption inserts |
| A user's own email change: profile `PATCH`/`PUT` naming `email` (`UserSerializer.update`, `request_email_change`), a confirmation link, for a pending change or an account's first address (`settle_confirmed_address`, #3629), "Make Primary" (`VisibanEmailView._action_primary`) (#3555) | signup address lock of the new address (`lock_signup_email`) -> user row `FOR UPDATE` (`credentials.lock_user_row`) -> address check -> the user's `EmailAddress` rows and `User.email` |
| A user's own rename: `POST /api/v1/auth/choose-username/` (`ChooseUsernameView`) and profile `PATCH`/`PUT` naming `username` (`UserSerializer.update`) | signup address lock of the new username, in one `lock_signup_email` call with the new address when the request changes both -> user row `FOR UPDATE` (`credentials.lock_user_row`) -> `validators.username_collides_with_email` -> `UPDATE`. An unchanged username takes no lock |
| Creating an account on the Django admin add-user page (`VisibanUserAdmin.save_model`) | signup address lock of the username (`lock_signup_email`) -> `validators.username_collides_with_email` -> user `INSERT` |
| A change of address or username on the Django admin user form (`VisibanUserAdmin.save_model`, #3638) | signup address lock of the submitted address and username, in one call -> the administrator lock set, `FOR NO KEY UPDATE` in pk order (`lock_admin_accounts`) -> address and username checks -> user row and `EmailAddress` rows |
| Reactivating an account: `PATCH /api/v1/admin/users/{id}/` with `is_active: true` (`AdminUserDetailView.patch`) and the Django admin user form (`VisibanUserAdmin.save_model`) | signup address lock of the account's email and username, in one `lock_signup_email` call -> user row (`lock_user_row`, or the administrator lock set `lock_admin_accounts`; the API takes that set too when the same request demotes) -> comparison with the locked names -> `validators.reactivation_conflict` -> `UPDATE`. When the locked row has another email or username than the one locked, the request is refused and no second address is locked |
| Board invite grant at email confirmation (`redeem_reserved_board_invites`) | board row -> invite row -> claim -> inserts |
| Group delete (`GroupViewSet.destroy`) | group and subgroup rows `FOR UPDATE` -> the collector's `DELETE`s and `SET_NULL`s |
| Board placed in a group: move-group, board `PATCH`/`PUT` naming `group`, board create with a group, group board create (#1638); board imports into a group (JSON, CSV, Trello) and the board admin save (#1719) | target group row `FOR KEY SHARE` (`lock_group_for_board_placement`) -> board row `FOR NO KEY UPDATE` (or the board insert) |
| Group invite redemption (join view `JoinGroupView.post`; invite-only registration, REST and OAuth, `validate_group_registration_token` / `redeem_group_registration_token`) (#1638) | (registration only: signup address lock of the email and the username, `lock_signup_email`, #3555) -> group row `FOR NO KEY UPDATE` (`lock_invite_group`; the group id is read unlocked first) -> invite row `FOR UPDATE` (or the registration claim's conditional `used_at` `UPDATE`) -> membership insert |
| Group create under a parent and group parent change (`recheck_create_parent_under_lock`, `groups.moves.reparent_group`) | ancestor chain rows `FOR UPDATE` -> re-check -> `INSERT`/`UPDATE` |
| Other group writers (#1719): group label create and `PATCH`, group star | group row `FOR KEY SHARE` (`lock_group_for_child_write`) -> (label `PATCH`) that row `FOR NO KEY UPDATE` -> the `INSERT`/`UPDATE` |
| Group member role change and removal (`lock_membership_for_removal_or_demotion`) | account rows -> group row -> membership rows -> checks -> `UPDATE`/`DELETE` |
| Group row writers and invite writers: board-defaults `PATCH`, invite revoke; invite link create and the emailed-invite send (the caps) | group row -> (revoke) invite row -> `UPDATE`/`INSERT` |
| Board, column, swimlane, label and custom-field-definition UPDATE/DELETE writers | board row `FOR NO KEY UPDATE` -> (the written row) `FOR NO KEY UPDATE` -> the `UPDATE`/`DELETE` |

**Yes, but:**

- **Card entry:**
    - `create_card`, `create_card_at_position` and the admin card form take the board row `FOR SHARE` first.
    - The moved card and cell cards are locked in one pk-ordered statement, then the source and target column rows in one pk-ordered statement.
    - The target swimlane row is locked `FOR NO KEY UPDATE`, only when that swimlane has a limit the placement is checked against. `FOR KEY SHARE` on the board, column and swimlane comes only at commit.
    - `create_card_at_position` (the MCP `create_card` tool with `position`) takes the target cell's cards and column in that order *before* it calls `create_card` and then `move_card` in one transaction.
    - It re-reads the cell once it holds the column and retries from a savepoint if a card entered it; every lock the two calls take is then already held.
    - A bare transaction around the two calls would hold the column from the create and then lock the cell's cards in the move (a card after a column), which deadlocks with a concurrent move in that cell.
- **Card write and card delete:**
    - `update_card` and the admin card form take the board row `FOR SHARE` first.
    - The swimlane row is locked for a weight increase in a swimlane with a weight limit; restore (`unarchive_card`) takes the same card -> column -> swimlane order.
- **Labels and custom-field definitions:** their `FOR KEY SHARE` from the M2M and value rows' foreign keys comes only at commit.
- **A user's own email change:** the address lock comes before the user row. Invite redemption at registration holds the address lock while it inserts rows that reference the invite creator's user row (`FOR KEY SHARE`), so an email change that locked its user row first could deadlock with it.
    - A confirmation commits its email change before allauth sends `email_confirmed`. The invite grants that signal starts lock board and group rows, so they never run while the user row is held.
- **Board invite grant at email confirmation:**
    - The order is board row `FOR NO KEY UPDATE` (`lock_invite_board`) -> invite row `FOR UPDATE` -> conditional `used_at` claim -> membership and redemption inserts.
    - The group equivalent (`redeem_reserved_group_invites`) takes the group row `FOR NO KEY UPDATE` (`lock_invite_group`) -> invite row `FOR UPDATE`, the same order as the group invite redemptions.
- **Group delete:** one pk-ordered statement (`lock_group_subtree_for_delete`) locks the group row and every subgroup row; the subtree is walked again under the locks until it stops growing. The collector's `SET_NULL` covers memberships, invite rows, boards, then the group rows.
- **Group create under a parent and group parent change:**
    - The ancestor chain is locked in one pk-ordered statement; a parent change includes the moved group's own row in it.
    - The re-check reloads and checks the depth cap (and, for a parent change, the authority and cycle rules, then the `GROUP_MOVE_GUARDS`). A parent change writes `parent_id` by primary key. Only the ancestors read before the lock are locked.
- **Group member role change and removal:**
    - The account rows of the group's admins and of the target are locked `FOR NO KEY UPDATE` in one pk-ordered statement (`lock_member_accounts`).
    - The group row is `FOR NO KEY UPDATE`, which conflicts with the ownership transfer's `FOR UPDATE`, so the owner is read from the locked row.
    - The group's admin rows and the target's row are locked in one pk-ordered `FOR UPDATE` statement; the checks are the owner and last-active-admin checks.
- **Group row writers and invite writers:**
    - The group row is `FOR NO KEY UPDATE` (`lock_group_row`; the emailed-invite send keeps its `FOR UPDATE`), and a revoke takes the invite row `FOR UPDATE`.
    - Ownership transfer takes the new owner's account row `FOR NO KEY UPDATE` -> its group row `FOR UPDATE` -> membership row. When the new owner has no direct admin row, the group's ancestor rows join that lock in one pk-ordered statement, and their memberships on those ancestors join the membership lock (#3712). Group `PATCH` keeps the parent-change row above.
- **Board, column, swimlane, label and custom-field-definition writers:**
    - They are board `PATCH`/`PUT`, share link enable/revoke, move-group, member add/role change/removal, label create, saved-filter create and star (board row only), column `PATCH`/`PUT`, swimlane `PATCH`/`PUT` and set-collapsed, label `PATCH`/`DELETE`, and card and swimlane custom-field definition `PATCH`/`DELETE`.
    - `BoardAdmin`, `ColumnAdmin`, `SwimlaneAdmin` (and the label and membership admins) saves follow the same order.
    - The second lock applies to column, swimlane, label or definition writers. Custom-field definition update and delete are included, `FOR NO KEY UPDATE` through `lock_board_and_row_or_404`, not `FOR UPDATE`.

## Mail and invite-row rules

**No SMTP session runs under any of these locks.** A mail server with no `EMAIL_TIMEOUT` can hold a send open indefinitely, and every writer queued on the locked row waits with it.

- The invite-send view sends after its `atomic` block.
- Registration (`InviteRegisterView.create`) holds the signup address lock and, in invite-only mode, the invite's row locks across account creation, so in both modes allauth's signup confirmation mail is rendered there but sent from `transaction.on_commit` (`accounts/adapter.py` `account_mail_deferred_to_commit`, #1639). A registration that rolls back sends no mail.
- An email change sends its confirmation and notice mail from `transaction.on_commit`. "Make Primary" defers allauth's own mail with `account_mail_deferred_to_commit`.
- If the deferred send fails at registration, the account stands (`201`) and the user can ask for the mail again through `POST /api/v1/auth/registration/resend-email/` (`ResendEmailThrottle`, 10 per hour per IP).
- **Watch out:** with email confirmation required that `201` body still reads "Verification e-mail sent." when the send later fails.

**Board invites:** no path may lock a board row after it holds a board invite row in the same transaction. The board delete holds the board row and reaches the invite at its collector `DELETE`, so that order would deadlock against it. Invite revokes hold only the invite row and take no board lock (`BoardEvent.board_id` is a plain integer, not a foreign key).

## Group deletes and group writers

**Group invite rows (#1638).** The same rule holds for groups: no path may lock a group row after it holds a group invite row.

- **Before:** `GroupViewSet.destroy` called `group.delete()` with no lock. The collector read the group's memberships, waited on an invite row at its `DELETE`, and only reached the group row last.
    - A join, invite-only registration, or confirmation grant that held that invite row and inserted a `GroupMembership` under it made the delete fail its deferred foreign key at commit (a `500`).
    - A grant, which already took the group row first, deadlocked against it instead.
- **Now:** the delete locks the group row and its subgroups `FOR UPDATE` before the collector runs.
    - Subgroups are included because the delete cascades to them, and an invite on a subgroup races a parent delete the same way.
    - It is one pk-ordered statement, the order the parent-change writer locks a chain in, so the first statement cannot deadlock against a single re-parent.
    - The re-walk rounds that lock subgroups found afterwards take them after higher-pk rows are held, and can in theory still contend with a second re-parent in flight.
- Every redemption takes the group row `FOR NO KEY UPDATE` before the invite row, so a redemption and a delete queue whole.
    - A delete behind a redemption removes the new membership with the group (`204`).
    - A redemption behind a delete finds the group gone and answers `404` (join), `invite_invalid` (registration), or grants nothing (confirmation), with nothing written or broadcast.
- The delete re-reads the owner and parent from the locked row. A delete that queued behind an ownership transfer answers `403`, a second delete of the same group answers `404` without a second `group.deleted` event, and the event reaches the parent the group actually had.
- **Group -> board is the order for boards too.** The delete reaches a board in its subtree only at the collector's `SET_NULL`, and a board's `group` foreign key is deferred.
    - A move-group or group-changing `PATCH` that held the board row and asked for the target group only at commit deadlocked against the delete (a `500`). Any writer placing a board in a group being deleted failed that foreign key at commit (a `500`).
    - Each such writer now takes the target group row `FOR KEY SHARE` before the board row. That is the mode the foreign key check takes anyway, so it conflicts only with the delete and other `FOR UPDATE` holders of the group row.
    - A writer behind a delete answers `404` (move-group, group board create) or the serializer's unknown-group `400` (board create and `PATCH`/`PUT`).
- The consume-once claims are unchanged.
- **Tests:** `groups/tests/test_group_invite_vs_group_delete.py` (PostgreSQL deterministic interleavings, both orders, for join, subgroup join, registration, confirmation grant, move-group, board `PATCH`, board create and group board create, plus the subtree re-walk).

**Other group writers (#1719).** #1638 left some group writers out. Each inserted or updated a row pointing at the group (or the group row itself) with no group lock. Racing a delete of that group, they:

- failed the row's deferred foreign key at commit,
- raised from a row the delete had removed (`DoesNotExist` in the ownership transfer and the group `PATCH`, `DatabaseError` from the invite revoke's `save(update_fields=...)`), or
- had `save()` fall back to an `INSERT` when its `UPDATE` matched no row. That re-created a group label or a membership under the deleted group (a `500` at commit) or, for the board-defaults `PATCH`, silently re-created the deleted group itself, empty and with no members, and answered `200`.

Every other case was a `500`. Now every one of them locks the group row before it writes:

| Writer | Group-row lock |
|---|---|
| Label create or `PATCH`, star | `FOR KEY SHARE` (`lock_group_for_child_write`, the mode the foreign key check takes) |
| Board-defaults `PATCH` | `FOR NO KEY UPDATE` (`lock_group_row`), then reloads the row so `save()` cannot write a stale name back |
| Invite revoke | `FOR NO KEY UPDATE` (`lock_group_row`), ahead of the invite row as redemptions take them |
| Invite link create | `FOR NO KEY UPDATE`; it conflicts with itself, so it serializes its cap count without blocking the `FOR KEY SHARE` writers |
| Emailed-invite send | keeps the `FOR UPDATE` it already took for its cap |
| Member role change or removal | the admins' and the target's account rows `FOR NO KEY UPDATE` (#1814), then the group row `FOR NO KEY UPDATE`, then the membership rows; refuses to remove or demote the owner or the last active admin under those locks |
| Board imports into a group, board admin save | `lock_group_for_board_placement` before the board insert or the board row |

- The ownership transfer already locked the group row. The group `PATCH` and a subgroup create lock it with its ancestor chain (#1690). They now answer a row that is gone once they hold the lock: `404` for the transfer and the `PATCH`, and for a subgroup create the unknown-parent `400` in its documented `{"parent": [...]}` shape (it was a bare list).
- A label `PATCH` also locks its own row after the group row, so one queued behind a delete of that row answers `404` instead of re-creating it.
- A writer behind a delete answers `404` (the import's unknown-group answer; the admin raises `Http404`) with nothing written. A delete behind a writer waits for it and then cascades or detaches what it wrote.
- **Seed commands take no group lock.** Under `--reset-database`, `seed_demo_data` creates its demo group and the rows that point at it in one transaction. A plain run commits the group on its own first, so its owner and site admins could in principle see it before those rows are written, but nothing deletes the demo group concurrently in practice. `seed_template_boards` places no board in a group.
- **The caller, judged again:** a writer that changes who can reach the group or a board (a member, an invite, a subgroup, a board placement, a transfer) reads the caller's account and role again after it holds the group row, as plain reads that lock nothing more ([Rule 35](security-invariants-roles.md#rule-35-an-access-write-judges-the-caller-under-its-lock)). The label, star, health and board-defaults writers check only before the lock, so a demotion that commits in that window can still let one of those writes through. That's accepted because none of them gives anyone access.
- **Tests:** `groups/tests/test_group_writers_vs_group_delete.py` (PostgreSQL deterministic interleavings, both orders, for every writer above).

**Card admin delete:** takes no board or column lock, because a card delete has no container a card can enter.

## Board, column, and swimlane writers (#1602, #1631, #1632)

**The problem.** A container delete holds the board row from the start. A writer that went straight to its `UPDATE` queued behind the whole cascade and then found its row gone (the board `UPDATE` takes `FOR NO KEY UPDATE` on the board row itself, a column `UPDATE` on a column row the delete holds).

`serializer.save()` and a full `save()` fall back to an `INSERT` when the `UPDATE` matches no row. That re-created the deleted board with no columns or members, or tripped an `IntegrityError` the column view reported as a misleading `400`. `save(update_fields=...)` raised instead (a `500`).

**The fix.** Each writer takes the board row (`lock_board_row_or_404(board, no_key=True)`), and a column or swimlane writer then its own row (`lock_board_and_row_or_404`), before saving.

- A writer behind a delete answers `404` (the admin raises `Http404`, through `_lock_board_for_admin_save`) and writes nothing.
- `FOR NO KEY UPDATE` is the mode the `UPDATE` takes anyway, so it adds no new conflict, and it does not block a card insert's `FOR KEY SHARE`.
- Move-group saves with `update_fields`.
- Label create, saved-filter create, and star take the board row (`FOR NO KEY UPDATE`), so they queue with a board delete in both orders. A row committed between the delete's cascade read and its `DELETE` would otherwise fail the delete's deferred foreign key at commit, and a label created after the delete reported a misleading `400`.
- A column, swimlane, or board `DELETE` that queued behind another delete of the same object re-checks, once it holds the locks, that the board and the object still exist. It answers `404` without storing or broadcasting a second deletion event (`require_present_or_404`).
- The column, swimlane, label, and custom-field-definition `PATCH`/`PUT` reload the row under the lock before saving, like the board `PATCH`.
- Label and custom-field-definition writers take the same two locks (`lock_board_and_row_or_404` with the label or definition model). Their `PATCH`, queued behind a `DELETE` of the same row, updated no row and `save()` inserted it again under the same pk, re-creating the deleted label or definition. The `DELETE` takes the locks too, so a second delete or a delete after an update answers `404` rather than broadcasting twice.
- Member add and role change (`members`) and member removal (`remove_member`) take the board row, so they queue with each other and with a board delete and answer `404` once the board is gone, not a `500` from the deferred board foreign key at commit. A role change queued behind a removal re-creates the membership as a new add, which is the result of the two in sequence.
- The board `PATCH` reloads the board under the lock before saving. `save()` writes every column, and the snapshot read before the lock could overwrite fields another request changed (the share link fields, the group) while the `PATCH` queued, so the `PATCH` now applies only the fields the request sent.
- `move_group` reads the group the board is leaving from the locked row, so the `board.deleted` event reaches the group it actually left.
- `lock_board_and_row_or_404` also scopes the row to the board, so a pk from another board is `404`.

**Left as they were**, because they cannot re-create a deleted board, column, or swimlane:

- Column and swimlane reorders use `bulk_update`, which matches nothing once the rows are gone (the card and swimlane custom-field definition reorders now take the board row for #1632, below).
- The user-admin board transfer is a queryset `update()` (same).
- The board saved in group board create is created in that request.
- The invite link revoke already locks its row (`select_for_update`) and answers `404` once it is gone.
- Group membership role edits are not board-scoped and are not covered here.

**Invite redemption (#1631)** (the join view and invite-only registration, REST and OAuth) takes the board row `FOR NO KEY UPDATE` (`lock_board_row_or_404` in the join view, `lock_invite_board` on the registration path) before it locks the invite row. It reads the invite's board id unlocked first.

- A redemption that held only the invite row and inserted the membership and redemption rows under it made a board delete, waiting on that invite at its collector `DELETE`, fail its deferred foreign keys at commit. Locking the board after the invite would deadlock against it.
- A redemption queued behind a board delete answers `404` (join) or `invite_invalid` (registration) with nothing written or broadcast.
- The consume-once claim is unchanged, still taken under the invite row lock (or the conditional `used_at` update).
- The group side, a group invite redemption racing a group delete, is #1638 (above).

**Labels and definitions named by a card write (#1632).** A card create or update that names labels (`label_ids`) or custom-field definitions (`custom_field_values`) resolved them at validation, before its transaction. A label or definition `DELETE` committing in between left the M2M or value row it inserts pointing at a missing row: a `500` from the deferred foreign key at commit.

- `create_card` and `update_card` now take the board row `FOR SHARE` as the first lock of their transaction (`lock_board_for_card_write`), before the card row and any column row. `CardSerializer` re-reads the named rows under it; one already gone answers `400`, as a request naming an unknown id always did.
- Every label or definition deleter takes the board row `FOR NO KEY UPDATE` first. That covers the REST `DELETE`s and the label admin (single and bulk, through `lock_board_and_row_or_404`, `_lock_board_for_admin_save` and `_lock_boards_then_rows`), and container, board, and user deletes through `lock_cards_for_cascade(boards=...)`. It conflicts with `FOR SHARE`, so it either committed before the re-read or queues behind the whole card write and then cascades what it wrote.
- `FOR SHARE` does not conflict with itself or with `FOR KEY SHARE`: card writes on one board do not queue behind each other, and a card insert's commit-time `FOR KEY SHARE` on the board is unaffected. It does make a card create or update and a board-row writer (board `PATCH`, column reorder, label create, and the rest of the table) queue whole, in either order.
- **Watch out:** the cost runs both ways, and there is no lock timeout. A card create or update waits for every in-flight board-row writer on its board (star, saved-filter create, label create, member add, role change and removal, board `PATCH`, structure writes and reorders, and a column, swimlane, or board delete for its whole cascade), and those wait for in-flight card writes.
- **Why it is deadlock-free:** the board row is the card transaction's first lock; no path takes a board-row lock after a card or column lock; nothing in a card create or update writes the board row, so two `FOR SHARE` holders never upgrade into each other; and the label and definition rows are never row-locked by a card write, only read.
- **The remaining edge is the user row.** At commit a card write takes `FOR KEY SHARE` on the users its foreign keys name (activity actor, `created_by`, `assignee`), so any transaction that holds a user row `FOR UPDATE` and then locks or `UPDATE`s a board row closes a cycle with it.
    - The user deactivation endpoint did exactly that: it locked the user `FOR UPDATE` and then `UPDATE`d the boards it transfers, so deactivating a board owner with a card write of theirs in flight deadlocked (a `500`). It now locks the user `FOR NO KEY UPDATE`, which does not block `FOR KEY SHARE`, as the user admin delete already did (#1616), and transfers the boards in pk order.
    - Every other user-row `FOR UPDATE` holder (password, login, token, email change, `ensure_site_admin`, the demo seed's account reset) touches no board, card, or column row. Their invite link revocations lock invite link rows and append `BoardEvent` rows, which have no foreign key to the board.
    - The admin user `PATCH`, the user admin save, `set_site_admin`, and the superuser prior-state read take the weaker `FOR NO KEY UPDATE` instead, so the lock does not block a foreign-key check (`FOR KEY SHARE`) on that account while invite link revocations run.
    - The user admin delete locks its targets `FOR NO KEY UPDATE`, then the owned boards (so it queues behind a card write on one of them), and takes `FOR UPDATE` on the users only after that.
- **Abandoned first attempt:** locking the label and definition rows instead. It came after the column row on create but before it on a weight-raising update, so a create and an update naming the same label deadlocked.
- The Django admin card form takes the same lock (stored and submitted board, pk order) at the start of `clean()`, before the card and column rows, and re-reads the `labels` it chose. A label deleted meanwhile is a form error.
- The card and swimlane custom-field definition reorders take the board row `FOR NO KEY UPDATE` and then lock the definition rows in pk order. Before, `bulk_update` locked them in scan order with no board lock, and a card or swimlane write holding `FOR KEY SHARE` on one definition at commit while waiting on another could close a cycle with it.
- Swimlane create and update re-read their `custom_field_values` definitions after the board row (`_require_live_swimlane_definitions`). Before, a swimlane create racing a definition delete failed the value rows' foreign key at commit, which it reported as a misleading `400` name collision.
- **Seed `--wipe`** (`seed_demo_data`, `seed_template_boards`) deletes through `delete_boards_locked`, which takes the same locks as the board destroy view, because the demo cronjob runs them against a live instance. The helper resolves the board set to pks once, inside its transaction, and uses those pks for every lock statement and the final `DELETE`, so a board created with the same name between statements cannot be deleted unlocked.

## Django admin deletes (#1603, #1712)

The card, column, swimlane, and board admins, and the user admin (a user delete cascades to the boards they own and those boards' cards), take the same lock.

- Each `delete_model` and `delete_queryset` runs `lock_cards_for_cascade()` and the delete inside one `transaction.atomic()`. The outer transaction matters for bulk admin actions, which Django does not wrap, so a lock taken per object would be released before the delete.
- The column, swimlane, board, and user admins also pass `entry_columns` and `boards` (#1602), so a card created in, or moved into, the container mid-delete is covered, and the board row is taken first, as on the REST paths. The card admin passes neither: a card delete has no container a card can enter.
- The rare `ContainerChanged` after three lost attempts is caught at the view level (`ContainerChangedAdminMixin`), not in `delete_model` or `delete_queryset`, because Django prints its success message after those return. Nothing is deleted in either case:
    - A single delete shows the error and returns to the object's change page.
    - A bulk `delete_selected` runs in one transaction, so the deletion log entries Django writes before `delete_queryset` roll back too, and it returns to the changelist with the error.
- The `board.deleted` event, from the REST board `DELETE` and the board admin's single and bulk delete, reads the board's group from the locked row (#1712), so a move-group that commits while the delete queues does not leave it going to the group the board already left.

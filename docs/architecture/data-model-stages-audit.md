# Data model: stages and audit tables

Stage transitions, overrides, movement history and the other audit records. The full entity tree is on [Data Model](data-model.md).

## AdminActionLog

Append-only record of a fixed set of instance-wide admin actions (#1126):

- maintenance mode toggled, the maintenance notice changed, *(1.3+)* a maintenance window scheduled, changed or canceled
- registration mode changed, uploads toggled
- outbound-email configuration changes
- password events: set or disabled for another account in the Django admin, and passwords set by the `ensure_site_admin`, `changepassword` and `provision_fuzz_token` management commands (source `cli`)
- card-history purges (`card_history.purged`, written by the `purge_card_history` management command with the `--actor` superuser as actor; #1797)
- *(1.3+)* grants and revokes of `is_site_admin` and `can_access_all_content`, from the admin API, the Django admin and the `set_site_admin`, `ensure_site_admin` and `createsuperuser` commands (#1830)

`actor_id` and `actor_username` are plain columns, not a foreign key. A FK's `on_delete=SET_NULL` would let deleting a user erase who performed a privileged action, the one thing this table exists to answer.

There is deliberately no retention pruner; volume is a handful of rows a month. See [Open-core boundary § Audit log](open-core-boundary.md#audit-log-split) for why this stays in OSS rather than the enterprise compliance audit log.

## CardGateTransition

One crossing of a gate on a card in a gated stage (1.3+):

- `kind` is `pass` or `reopen`, with the `from_index` / `to_index` of `Card.gates_passed`.
- `cause` is `move` (the move endpoint), `stage_edited` (a stage save removed the card's own sub-column and it fell back) or `import`.
- A move that crosses gates links its row to the `CardMovement` through the nullable `movement` FK.
- Like movements, rows snapshot the card, board, column and sub-column names and UIDs so they survive deletion, and are purged by `purge_card_history`.
- A stage save that only re-indexes a card writes no row.

## CardOverride *(1.3+)*

One soft limit a card was placed past with `force`: one row per `kind` tripped (`wip`, `weight`, `class_wip`, `entry_requirements`; `stage_gates` is reserved).

- `trigger` is `move`, `create`, `restore`, `weight_update` or `class_update` (an edit that changed only the card's class of service); `actor_basis` is `admin`, `site_admin` or `assignee`.
- `reason` is free text, `unmet` holds ids and operators, never field values, and `assigned_by` snapshots the assignment that made an `assignee` basis eligible.
- Rows are append-only, keep the card's uid and title and survive a card delete; `purge_card_history` deletes them.

See [Force overrides](../api/card-stages.md#force-overrides-assignee-basis-reasons-and-audit-since-13).

## BoardSettingChange *(1.3+)*

One change to an audited board setting. The audited settings are:

- `allow_assignee_override`, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits`
- `weight_limits_suspended`
- `commitment_column_uid`
- `class_of_service_field` (the field's name)
- a card section switch (`card_sections.<key>`)
- a swimlane's `limit_enforcement` (`setting` is `swimlane:<uid>:limit_enforcement`)

**Weight-limits outcomes** (`POST /boards/{id}/weight-limits/`) also write:

- one `weight_limits` row naming the outcome (`weight` → `card_counts`, `card_counts` → `weight` for a restore, `<n>` → `removed`), and
- one row per column or swimlane limit they change (`column:<uid>:wip_limit`, `swimlane:<uid>:wip_limit`, `column:<uid>:weight_limit`, `swimlane:<uid>:weight_limit`).

**When rows are written.** `old_value` and `new_value` are strings (`true` / `false`, the enum value, a number, or empty for null). A board or swimlane created with a non-default value records it as a change from the default. Rows are written:

- on a change
- on import or create (a board's starting values)
- when the commitment column stops counting: deleted, marked done, or moved to another board in the Django admin, each as one row from the old uid to empty on the board it leaves (a column already done writes no second row)

**Column configuration** *(1.3)* is audited too, one row per setting named by the column's uid:

- `column:<uid>:is_done` (`true` / `false`)
- `column:<uid>:policy`
- `column:<uid>:last_sub_column_is_work` (`true` / `false`)
- `column:<uid>:class_wip_limits`
- `column:<uid>:entry_requirements`
- `column:<uid>:stage`

Values are at most 100 characters, so the list-valued ones are a readable summary plus an 8-character digest of the whole value:

| Setting | Example value |
|---|---|
| Policy | `advisory · entry 2 · done 3 · 1a2b3c4d` |
| Class limits | `field 12: Expedite 1, Fixed date 3` (the digest is added only when it does not fit) |
| Requirements | `warn · 2 requirements · 1a2b3c4d` |
| Stage | `Doing > Ready · checks: QA · 1 lane exception 1a2b3c4d` |

A stage value lists its sub-columns and tracks in order, then the count and digest of its tracks' lane exceptions. It is empty for a plain column with no tracks. Renaming a track's field is not a stage change; adding or removing a lane exception is.

Marking the commitment column done writes only the `commitment_column_uid` row above, not an `is_done` row beside it.

**Which paths record them.** Every write path does: the column configuration save, the column PATCH, the stage and entry-requirements PUTs, and the Django admin column save. So do the deletes that cascade into a column:

- a dimension field (its stage tracks, lane exceptions and entry requirements)
- a field set (its set-complete requirements)
- a swimlane, through the API or the Django admin (its lane exceptions)

Lane exceptions are keyed by swimlane and field, not by column, so editing them on one column writes a stage row for every other column that tracks an affected field. Rows go with the board.

## CardMovement

`CardMovement` also records the gate state of a move (1.3, #1102): `from_gates_passed`, `from_gates_open` and `to_gates_passed`, nullable smallints (null where that end is not a gated stage). `to_sub_column_name` (1.3, #3709) is the nullable name of the sub-column at `to_gates_passed` when the row was written, filled by `save()` and `bulk_create`. It is never backfilled or looked up by position for a row that lacks it, because the column's sub-columns may have changed since. `entry_unmet` (1.3, #1923) is the nullable JSON Warn record of an entry into a `warn` column: requirement and field uids, operators, operands and names, never a card's value; every reader serves it through `warn_record_items` (#2655).

`movement_type` distinguishes regular workflow moves from system events:

- `move` — a user moved the card between columns or swimlanes
- `archived` — the card was archived
- `unarchived` — the card was restored from the archive

History consumers can filter out system events to focus on workflow transitions.

## CardParentUnlink *(1.3+)*

One row per cross-board parent/child pair (`CardParentLink`) that was unlinked (#2447): `parent`, `child`, `unlinked_at`, unique on the pair. An archived parent gets no new children, but a child it had before may be linked back so an unlink can be undone; the link and unlink history rows store no reference to the other card, so this table is what answers "was this pair linked before".

- Written when a link is removed and deleted when the same pair is linked again, both under the link write's card locks, so a pair has at most one row and only while it is unlinked.
- Read only by the link write's archived-parent check and the Link existing picker. It has no API, export, import, event, webhook or MCP surface.
- Deleting either card removes the row (`CASCADE`).

## BoardEvent

An append-only, cursor-resumable feed of every committed board mutation (#1114), read via `GET /api/v1/boards/{id}/events/`.

- A row is written in the same transaction as its mutation, so a rolled-back write produces no event.
- `data` is the WebSocket broadcast payload verbatim, so a consumer can switch between polling and holding a socket open without reconciling two representations.
- `board_id` and `actor_id` are plain columns, not foreign keys, so deleting a board or user cannot rewrite history a consumer is mid-read of. `board.deleted` is itself an event this table must persist.
- The only rewrite of a stored row is `purge_card_history`'s redaction (since 1.3, #1816). It sets the card content values in a card event's `data` to `null`, keeping every key, and stamps the nullable `redacted_at` column. A redaction keeps the row so it leaves no gap in the id cursor.

This is the delivery source for OSS webhooks — see [Open-core boundary § Outgoing webhooks](open-core-boundary.md#outgoing-webhooks-oss-vs-webhook-operations-enterprise).

## BoardExportLog

Records a successful board export: actor, the role they held at export time, format, and row count.

- Only successful exports are logged, with one exception since 1.3: a streamed CSV download is recorded before its first byte is sent, so one that is interrupted partway is logged too, with the board's card count as `row_count`.
- A denied attempt never reached the data and is not logged.
- `actor` is `SET_NULL` so the row survives the user's later deactivation, and `role_at_export` is captured verbatim so a later role change doesn't rewrite history.

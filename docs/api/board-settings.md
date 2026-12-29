# Change, move and delete boards over the API

Update a board's settings, move it to a group, or delete it.

**Why it matters:** most settings here change behavior for everyone on the board, and the roles differ: a board admin can update or move a board (moving into or out of a group also needs group admin), but only the board owner or a user with `can_access_all_content` can delete it.

## `PUT /api/v1/boards/{id}/` / `PATCH /api/v1/boards/{id}/`
Update board fields. `PUT` and `PATCH` are both accepted, and every field is optional in either.

Requires board admin. *(1.3+)* A `group` change that takes the board out of its current group also needs admin of that group (`403` otherwise); see `group` on update below. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body from them gets no `400` field errors; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `description`, `staleness_threshold_days`, `stale_warning_pct`, `allowed_priorities`, `enforce_wip_limits`, `enforce_weight_limits`, `enforce_wip_hard`, `export_min_role`, `card_density`, `show_wip_at_limit`, `show_row_chip_field_names`, `always_show_column_rules` (1.3+), `lane_details_cap` (1.3+), `per_swimlane_field_order` (1.3+), `health_status` (1.3+), `health_review_days` (1.3+), `default_preset` (1.3+), `swimlane_rollup_field` (1.3+), `class_of_service_field` (1.3+), `commitment_column_uid` (1.3+), `time_zone` (1.3+), `cards_can_have_children` (1.3+), `default_child_board` (1.3+), `parent_name_singular` (1.3+), `parent_name_plural` (1.3+), `card_sections` (1.3+, see [below](#card-sections-since-13)), `group` (see below; since 1.2, changing it to a different group also requires admin of that group). The whole request requires board admin (or site admin); no field is editable by a non-admin, so even a one-field `description` PATCH from a non-admin gets `403 Forbidden`.

Field meanings and allowed values: [board object](board-crud.md#get-apiv1boardsid).

*(1.3+)* Sending `enforce_weight_limits: true` on a board whose weight limits were [switched to card counts](board-columns.md#weight-limits-since-13) also clears `weight_limits_suspended` and turns the `weight` [card section](#card-sections-since-13) back on, in the same write, so no weight limit is enforced while Weight is hidden.

*(1.3+)* Changing `name`, `enforce_wip_limits` or `enforce_wip_hard` (and, since 1.3, `staleness_threshold_days`) on a board that is a child board also sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it. This way Children view shows the new name, WIP enforcement and each column's rules line. See [WebSockets](websockets.md).

**`group` on update:** [`POST /api/v1/boards/{id}/move-group/`](#post-apiv1boardsidmove-group) is the preferred way to change it.

- **Target group:** since 1.2, setting `group` to a different group requires admin of that group or of one of its ancestor groups (or a site admin with all-content access). Otherwise, or if the group does not exist, the request returns `400` with `{"group": ["Unknown group, or you are not an admin of it."]}` and changes nothing.
- **When it is checked:** the check runs against the board's group when the update is applied. Sending the current `group` unchanged (for example in an echoing `PUT`) needs only board admin.
- **Leaving a group** *(1.3+)*: changing `group` away from the group the board is in, to `null` (a personal board) or to another group, also needs admin of the group being left (or one of its ancestors), or all-content access. Board admin alone is refused with `403`, and nothing changes. Leaving a subgroup needs admin above it: see [move-group](#post-apiv1boardsidmove-group).
- **A board you can no longer open:** a permitted change can end your own access, for example a move to a personal board when you are not a member of it. It still answers `200` with the board, here and on move-group. A later read of the board returns `404`.
- **Order of checks:** the target group is checked first. A request that fails both checks answers the `400` above, and the `403` applies only when the target is allowed (or `null`).
- **Events:** since 1.2, a `group` change made this way sends the same [group-channel events](websocket-group-channel.md#group-channel-since-11) as move-group: `board.deleted` to the old group and `board.created` to the new one.

### Card sections (since 1.3)

`card_sections` chooses which card sections the board uses. A response always carries all eight keys, and a key missing from the stored value reads as `true`.

```json
{
  "card_sections": {
    "priority": true,
    "due_date": true,
    "weight": false,
    "checklist": true,
    "child_cards": true,
    "relations": true,
    "pull_requests": false,
    "dimensions": true
  }
}
```

| Key | Type | Required on write | Section |
|---|---|---|---|
| `priority` | boolean | no | Priority |
| `due_date` | boolean | no | Due date |
| `weight` | boolean | no | Weight |
| `checklist` | boolean | no | Checklist |
| `child_cards` | boolean | no | Read-only mirror of `cards_can_have_children` |
| `relations` | boolean | no | Card relations |
| `pull_requests` | boolean | no | Pull requests and merge requests |
| `dimensions` | boolean | no | Checks (dimension fields) |

- **Display only.** Turning a section off hides it. It never deletes, refuses or rewrites a card value: the card API keeps returning and accepting every value, and export carries them.
- **Permission.** Every board member can read it. Only board admins (or site admins) can write it; anyone else gets `403 Forbidden`.
- **Writes.** `PATCH` and `PUT` accept any subset of the keys and merge it over the stored map, so keys you do not send keep their values. Omitting `card_sections` changes nothing.
- **`child_cards`.** It mirrors `cards_can_have_children`: it is always equal to it, never stored, and derived on read.
    - A write may send it only with that value.
    - A write whose `child_cards` equals the board's `cards_can_have_children` after the request (including a `cards_can_have_children` change in the same body) is accepted and ignored, so you can send back the map you read.
    - A different value is `400`; change `cards_can_have_children` instead.
- **Delivery.** It is on the board payloads, on `/full/` (read-only there) and on the `board.updated` [WebSocket event](websockets.md). It is not on the public share-link payload.
- **Audit.** Each switch that changes is recorded as a [board setting change](#allow_assignee_override-since-13) named `card_sections.<key>`. There is no `card_sections.child_cards` row; a change to `cards_can_have_children` is its own setting.
- **Dimensions and entry requirements.** While `dimensions` is off, the [entry requirements](board-columns.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13) save refuses a new `satisfied` requirement (see that endpoint), and turning `dimensions` off is refused while one exists (below).
- **Dimensions and column tracks.** While `dimensions` is off, saving a column (`PUT /api/v1/boards/{id}/columns/{col_id}/stage/`) refuses a track the column does not already have with `400` `{"tracks": ["Checks is off on this board, so a column can't show one. Turn Checks on in Board settings, Cards first."]}` and saves nothing.
    - Reordering or removing the tracks it already has is allowed.
    - Turning `dimensions` off is refused while any column on the board has a track (below).
    - Both checks read the switch under the board row lock.
    - A board created with `dimensions` off from a template whose columns track dimensions is created with `dimensions` on.

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"card_sections": ["card_sections ..."]}` | The value is not an object, has an unknown key, or has a value that is not a JSON boolean (`"true"`, `1` and `null` are refused). |
| `400 Bad Request` | `{"card_sections": ["child_cards mirrors cards_can_have_children and cannot be set here. Change cards_can_have_children (Board settings, Child cards) instead."]}` | `child_cards` is sent with a value that differs from the board's `cards_can_have_children` after the request |
| `400 Bad Request` | `{"card_sections": ["Checks cannot be turned off while an entry requirement on this board needs a check to be done. Change the entry requirements in Rules & limits first."]}` | The request turns `dimensions` off while a column on the board has an [entry requirement](board-columns.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13) with operator `satisfied` |
| `400 Bad Request` | `{"card_sections": ["Checks cannot be turned off while a column on this board shows a check. Remove it in Column settings first."]}` | The request turns `dimensions` off while a column on the board has a track |

**Yes, but:**

- **The three `child_cards` and `dimensions` errors:** nothing in the request is saved.
- **Stage-track error:** it applies when there is no `satisfied` entry requirement, which is reported first.

## `DELETE /api/v1/boards/{id}/`
Delete a board. Requires the board owner or a user with `can_access_all_content` (the `site_admin` role).

A board admin who is not the owner gets `403 Forbidden`; see the [role matrix](../features/rbac/roles.md). Deletes every card, **including archived cards** (see [`archived_card_count`](board-crud.md#get-apiv1boardsid)).

Since 1.2, if cards keep being created in, or moved into, the board while it is being deleted, or the cards' link peers keep changing, the delete gives up after a bounded number of internal retries and returns `409 Conflict` with `{"code": "container_changed", "detail": "Cards were added while this was being deleted. Please try again."}`. Nothing is deleted; retry the request.

**Requests that arrive during a delete:**

- A create or move that targets the board waits for the delete and then returns `404`.
- Other requests that write to the board also wait and then return `404` with nothing written: board `PATCH`/`PUT`, share link enable and revoke, move-group, column and swimlane create, update, reorder and set-collapsed, card and swimlane custom-field definition create, update and delete, label create, update and delete, saved-filter create, star and unstar, member add, role change and removal, and invite link create and send.
- A delete of a board, column or swimlane that waits behind another delete of the same object also waits and then returns `404`; the deletion event is sent once.
- A `PATCH` of a board that waits behind another write to the same board (for example a share link change or a move to a group) applies only the fields it sends. The fields it did not send keep the other request's committed values.
- While a column or swimlane is being deleted, an update of that column or swimlane waits and then returns `404`. Other column and swimlane requests wait for it and then proceed (a column reorder that still lists the deleted column returns `400`).

## `POST /api/v1/boards/{id}/move-group/`
Move board to a different group (or `null` for personal).

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`. A `group_id` that is not an integer or is out of range is `404`, as before.

**Minimum role:** Board owner, board admin, or site admin.

- **Moving into a group:** since 1.2, the caller must also be an admin of the target group or of one of its ancestor groups (or a site admin with all-content access), the same rule as [`POST /api/v1/groups/{id}/boards/`](groups.md).
- **Leaving a group** *(1.3+)*: moving a board out of the group it is in, to personal (`null`) or to another group, also needs admin of the group being left (or one of its ancestors), or all-content access; otherwise `403` and nothing changes.
- **Leaving a subgroup** *(1.3+)*: the admin role must be on a group that is above the board both before and after the move, or on an ancestor of that group. Admin of the target alone is not enough when the target is not above the board now, for example a sibling subgroup. When no group stays above it, because the target is personal or in another tree, it must be on the subgroup's top-level group. All-content access always qualifies; otherwise `403`. So admin of the subgroup itself is enough only for a move to a group inside it.

> **Added in 1.2**

A move-group, board `PATCH`/`PUT` that sets `group`, board create with a `group`, or [`POST /api/v1/groups/{id}/boards/`](groups.md) that arrives while the target group is being deleted waits for the delete to finish.

- Move-group and the group board create then answer `404`, as for an unknown group.
- Board create and `PATCH`/`PUT` answer `400` with `{"group": ["Unknown group, or you are not an admin of it."]}`, as for an unknown group.
- Nothing is written.

A group delete that arrives while such a request is in flight waits for it, then detaches the board from the group.

**Request** `{ "group_id": 5 }` or `{ "group_id": null }`. `group_id` is the only key read; omitting it is the same as `null` (move to personal).

**Response** `200 OK` with the updated board object.

**Errors**

| Status | Body | Condition |
|---|---|---|
| `403 Forbidden` | `{"detail": "..."}` | Caller is not board owner/admin, or can see the target group but is not an admin of it |
| `404 Not Found` | `{"detail": "..."}` | Target group does not exist or is not visible to the caller (both answer the same) |

**Yes, but:**

- **`403 Forbidden`:** *(1.3+)* also returned when the board is in a group and the caller is not an admin of that group (or one of its ancestors) and lacks all-content access, whether the target is personal or another group. Also returned when the board is in a subgroup and the caller is not an admin of a group that stays above the board or, when none does, of the subgroup's top-level group.

---

## Color values

> **Changed in 1.3**

`color` on columns, swimlanes, board labels, and [group labels](groups.md) is stored as text of up to 7 characters. Since 1.3 every write checks it:

- `#RRGGBB` is accepted as sent. The server does not change its case.
- `#RGB` is accepted and stored expanded, digit by digit: `#abc` is stored as `#aabbcc`.
- Anything else (`red`, `#12345`, `#GGGGGG`, an empty string) returns `400 Bad Request` with the error under `color`.
- A value equal to the one already stored is accepted unchanged. Rows saved before 1.3 can hold a non-hex color, and clients resend the current color when they rename a row; those edits keep working. Changing such a row to a different non-hex value is `400`.
- Responses are unchanged: no `pattern` is published for `color`, because existing rows may not match it.
- [JSON board import](board-import.md#post-apiv1boardsimport) does not fail on a non-hex color. It stores the default for that field (`#6B7280` for a column, `#3B82F6` for a swimlane, `#EAB308` for a label), expands `#RGB`, and counts each replacement in `import_summary.skipped.colors`. A color longer than 7 characters is still `400`.
- Board templates and Trello imports apply the same rule and fall back to the default.
- The Django admin forms for columns, swimlanes, and labels (superuser-only) apply the same rule: a non-hex color is refused with a field error, and an unchanged legacy value still saves.

<a id="allow_assignee_override-since-13-1923"></a>

## `allow_assignee_override` (since 1.3)

Boolean, default `false`. When `true`, a card's assignee (role `member`) may move it past a Block WIP or weight limit with `?force=true` and a required `override_reason`, unless they assigned the card to themselves.

Only board admins can change it. Not on the public share payload.

Every change to these settings is recorded in `BoardSettingChange` (actor, setting, old and new value), which is not pruned with the change feed:

- `allow_assignee_override`, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits`;
- `always_show_column_rules`;
- a swimlane's `limit_enforcement`;
- `commitment_column_uid`;
- `class_of_service_field` (the field's name; deleting the field writes a row too);
- each [card section](#card-sections-since-13) switch, as `card_sections.<key>`.

**Column configuration changes** are recorded there too, as `column:<column uid>:is_done`, `:policy`, `:last_sub_column_is_work`, `:class_wip_limits`, `:entry_requirements` and `:stage` (value formats in [the data model](../architecture/data-model-stages-audit.md#boardsettingchange-13)).

- Lane exceptions are part of a column's stage, and the deletes that cascade into a column write its rows too: a dimension field, a field set or a swimlane (through the API or the Django admin).
- Editing a column's lane exceptions also writes a `:stage` row for every other column that tracks an affected field.
- [`setting-changes`](board-health-events.md#get-apiv1boardsidsetting-changes) does not return these rows.

**Imports:** a board created by JSON import (which a duplicate also uses) starts with one row per audited setting the file set, including each swimlane's `limit_enforcement`, attributed to the importer (not labeled as an import or a duplicate), with the model default as the old value. Rows record the board's final state, after an import has turned Dimensions back on.

**Commitment column:** deleting it, marking it done, or (in the Django admin) moving it to another board writes a `commitment_column_uid` row on the board it leaves, from the old uid to an empty string, because the stored uid then reads as unset.

- A column that is already done has already written that row, so deleting it or moving it later writes no second one.
- The Django admin writes the same rows.
- Setting `is_done` back to `false` makes the stored uid read as set again. That writes a `column:<uid>:is_done` row, not a `commitment_column_uid` row, so the log shows the restoration as the column's own change.

# Card history and timeline

Read what happened to a card: its movements, time in each column, activity, and merged timeline. Since 1.3, read the same timeline for a [whole board](#board-timeline).

## History

### Paging a card's history lists

<span class="vb-version" title="Added in 1.3">1.3+</span>

`GET` on a card's `movements/`, `activities/`, `comments/` and `attachments/` returns a bare JSON array of **every** row on the card, as it always has. A long-lived card's activity log grows on every field edit, so each of the four also accepts optional paging parameters and always sends the card list's count headers. The body is the same bare array either way.

| Query param | Notes |
|---|---|
| `limit` | Maximum rows to return, at most 200 (larger values are clamped) |
| `offset` | Rows to skip (default `0`) |

**Yes, but:**

- **`limit`:** omit it for every row. A negative or non-integer value is a `400` with `{"detail": ..., "code": "invalid_query_param"}`.
- **`offset`:** a negative or non-integer value is treated as `0`; a value above 2^62 is a `400` (`invalid_query_param`).

| Response header | Notes |
|---|---|
| `X-Total-Count` | Number of rows on the card, ignoring `limit`/`offset` |
| `X-Truncated` | `true` when more rows exist after the returned ones, otherwise `false` |

Order is fixed with the row `id` as a tiebreaker (movements, activities and attachments newest first, comments oldest first), so offset paging neither skips nor repeats a row on an unchanged card. Access checks are unchanged: a card you cannot see is a `404` whatever the query string.

```
GET /api/v1/boards/4/cards/17/activities/?limit=200            -> X-Total-Count: 450, X-Truncated: true
GET /api/v1/boards/4/cards/17/activities/?limit=200&offset=400 -> X-Total-Count: 450, X-Truncated: false
```

### `GET /api/v1/boards/{board_id}/cards/{id}/movements/`
Movement history for a card, newest first, as a bare array. It returns every movement by default. Since 1.3, it accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`, like the other history lists (see [Paging a card's history lists](#paging-a-cards-history-lists)).

In addition to the FK and name fields, each record includes:

- `card_uid`, `card_title`, `from_column_uid`, `to_column_uid`, `from_swimlane_uid` and `to_swimlane_uid`.
- `imported_from_username`, since 1.2 (see the activities table below).
- `entry_unmet`, since 1.3: the [Warn record](card-moves.md#entry-requirements-since-13) list, or `null` on a movement that recorded none.
- `from_gates_passed`, `from_gates_open`, `to_gates_passed` and `to_sub_column_name`, since 1.3 (see [New read fields](card-stages.md#new-read-fields)).
- `card_deleted`, since 1.3: a boolean, never null, `true` when the card was hard-deleted.

When `card_deleted` is `true`, `card_uid` and `card_title` are the snapshot stored on the movement (the title as of that move), and the card endpoints answer `404` for that uid, so do not link to it. On a live card it is `false`. The field is additive and covered by the 1.0 compatibility promise.

UID fields are stable across column/swimlane renames and deletions. See [Stable UIDs](stable-uids.md).

### `GET /api/v1/boards/{board_id}/cards/{id}/stage-history/`
*Added in 1.3*. Every stay of the card in a column, oldest first, split where its swimlane changed, plus the times it was manually blocked.

**Minimum role: any board member (viewer and above).** No query parameters; not paginated. Archived cards are included.

Stays come from the same history replay as the board's [flow metrics](../features/flow-metrics.md). The figures can differ: this endpoint also lists a stay the movement log has no row for (before the first recorded move, or a current column nothing records the card entering), and it does not start a [planned child](../features/child-cards.md#planned-children)'s time at its release.

```json
{
  "segments": [
    {
      "column_uid": "9f2c4a7b1d3e8c05",
      "column_name": "In Progress",
      "swimlane_id": 1,
      "swimlane_name": "Acme Corp",
      "entered_at": "2026-04-02T09:00:00Z",
      "left_at": "2026-04-10T14:22:00Z",
      "measured": true,
      "restored": false
    },
    {
      "column_uid": "4b7e1a9c2f6d0853",
      "column_name": "Review",
      "swimlane_id": 1,
      "swimlane_name": "Acme Corp",
      "entered_at": "2026-04-10T14:22:00Z",
      "left_at": null,
      "measured": true,
      "restored": false
    }
  ],
  "blocked_spans": [
    { "started_at": "2026-04-11T08:00:00Z", "ended_at": null }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `segments[].column_uid` | string \| `null` | `null` once the column is deleted or when the record names no column |
| `segments[].column_name` | string | The current name, or the last recorded one of a deleted column |
| `segments[].swimlane_id` | integer \| `null` | `null` when the swimlane was deleted or when the history does not say which lane it was |
| `segments[].swimlane_name` | string | The current name, or the recorded one of a deleted swimlane |
| `segments[].entered_at` | string \| `null` | `null` only on a current stay with no recorded entry |
| `segments[].left_at` | string \| `null` | `null` while the card is still there |
| `segments[].measured` | boolean | `false` when the history does not say how long the stay was |
| `segments[].restored` | boolean | `true` where the history records a restore from the archive starting this stay |
| `blocked_spans[].started_at` | string | Manual blocks only, not [blocks relations](card-relations.md#relations-since-12) |
| `blocked_spans[].ended_at` | string \| `null` | `null` while the card is still blocked |

**Yes, but:**

- **`segments[].column_uid`:** for a deleted column, `column_name` keeps its last name. When the record names no column, `column_name` is `""`.
- **`segments[].column_name`:** `""` when unknown.
- **`segments[].swimlane_id`:** for a deleted swimlane, `swimlane_name` keeps its name. When the history does not say which lane it was, `swimlane_name` is `""`.
- **`segments[].swimlane_name`:** `""` when unknown.
- **`segments[].entered_at`:** such a stay means the card was moved or restored without a movement record (a direct database or Django admin edit). `left_at` is then also `null` and `measured` is `false`.
- **`segments[].left_at`:**
    - After an unrecorded move, the earlier stay is also left `null`, with `measured` `false`: the card is in the column of the **last** segment.
    - An archived card's last stay ends when it was archived; time in the archive belongs to no segment.
- **`segments[].measured`:** do not compute a duration from a stay that is `false`.
- **`segments[].restored`:** a lane split keeps it on the first part only.
- **`blocked_spans[].started_at`:** the reasons are in [`blocks/`](card-moves.md#get-apiv1boardsboard_idcardsidblocks).
- **`blocked_spans[].ended_at`:** on an archived card an open block ends at the archive.

A card with no recorded moves has one segment, from its `created_at`. Two segments in the same column, where one's `left_at` equals the next one's `entered_at` and the swimlane differs, are a lane change, not a return. In the same swimlane with `restored` `false`, they are a return: the card left the column without a movement record and was moved back.

**Errors:** `401` without authentication. `404` for a board you cannot open, a card that is not on it, or a deleted card. `422` when the card has more movements than the server's `ANALYTICS_MAX_MOVEMENTS`:

```json
{ "code": "analytics_too_large", "detail": "This board has more history than this server is set up to analyze in one request. Ask your administrator to raise the server's analytics limit." }
```

Reading a history that large can also hit `ANALYTICS_MAX_SECONDS` (`503` `analytics_timeout`). This endpoint takes no analytics slot, so it never answers `analytics_busy`. See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).

### `GET /api/v1/boards/{board_id}/cards/{id}/activities/`
Activity log: field changes, comments, attachments, checklist events and more. Newest first. Since 1.3, accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`; see [Paging a card's history lists](#paging-a-cards-history-lists).

Since 1.3 it also includes [link and file changes](card-content.md#link-and-file-history) and manual blocks:

| `event_type` | What it carries |
|---|---|
| `blocked` | The reason in `to_value` |
| `unblocked` | The cleared reason in `from_value` and the resolution in `to_value` |
| `block_category_changed` | The old and new category in `from_value` / `to_value`: `internal`, `external` or `""` for uncategorized (since 1.3) |
| `block_until_changed` | The old and new waiting date in `from_value` / `to_value` (ISO dates, `""` for none) and the reason in `item_text` (since 1.3) |

Since 1.3, an edit to a [card extension's section](card-relations.md#patch-apiv1boardsboard_idcardsidextensionsext_id) is listed as `extension_edited`. This history type is **experimental**, like the extension sections, and may change. `from_value` and `to_value` are `""`: it says who and when, and names no extension, field or value.

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `event_type` | string | |
| `from_value` | string | |
| `to_value` | string | |
| `actor` | object \| `null` | User who triggered the event, or `null` if that user has since been deleted |
| `created_at` | string | ISO 8601 timestamp |
| `imported_from_username` | string \| `null` | The username the import file named, on an entry created by a board import with history (*since 1.2*) |
| `item_text` | string \| `null` | *Since 1.3.* A snapshot of the text or name the entry is about |
| `assigned_by` | object \| `null` | The user who assigned the card when the override was made, on an `override_used` entry (*since 1.3*) |
| `column_name` | string \| `null` | The name of the column the override applied to, on an `override_used` entry (*since 1.3*) |
| `value_type` | string \| `null` | `"person"` when `from_value` and `to_value` are user ids (*since 1.3*) |

**Yes, but:**

- **`imported_from_username`:**
    - `null` unless the entry was created by a board import with history; then `actor` is the importing user. It is `""` when the file named nobody.
    - History imported by versions before 1.2 carries `null`, since the original name was not kept. See [Imported history](../features/card-history.md#imported-history).
- **`item_text`, checklist:** on `checklist_item_assigned` and `checklist_item_due_changed` entries it is the checklist item's text when the change was made, kept after the item is renamed or deleted.
- **`item_text`, custom field:** on `custom_field_changed` entries it is the custom field's name when the value changed, kept after the field is renamed or deleted.
- **`item_text`, dimension plan:** on `dimension_owner_changed`, `dimension_next_action_changed` and `dimension_target_date_changed` entries it is the dimension field's name.
- **`item_text`, links and files:** on the [link and file entries](card-content.md#link-and-file-history) it is the link's or file's title.
- **`item_text`, relations:** on `relation_added` and `relation_removed` entries it is the other card's title when the relation changed.
- **`item_text`, otherwise:** `null` on every other event type and on entries recorded before 1.3. Read-only.
- **`assigned_by`:**
    - Set when the entry's `from_value` is `assignee`, in the same shape as `actor`. It is a snapshot, so a later reassignment does not change it.
    - `null` on every other entry, on admin overrides, on imported entries and once that user is deleted. Read-only.
- **`value_type`:** set on `custom_field_changed` entries of a [person field](board-custom-fields.md#person-fields-since-13), and kept after the field is renamed or deleted. Look the ids up in the board's `members`. `null` means plain text.
- **`column_name`:**
    - For a move it is the destination; for a create, a restore or a weight edit, the column the card is in. It is snapshotted when the override was made, so a later rename does not change it.
    - `null` on every other entry and on entries recorded before it existed. Read-only.

```json
[
  {
    "id": 501,
    "event_type": "status_changed",
    "from_value": "To Do",
    "to_value": "In Progress",
    "actor": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
    "created_at": "2026-09-20T14:03:11Z",
    "imported_from_username": null,
    "item_text": null,
    "assigned_by": null,
    "column_name": null,
    "value_type": null
  }
]
```

---

## Timeline

### `GET /api/v1/boards/{board_id}/cards/{id}/timeline/`
Unified, paginated timeline that merges card movements, field-change activities and (since 1.3) gate transitions into a single chronological feed, sorted newest-first. **Minimum role: any board member (viewer and above).**

Use it for one list combining moves, comments, field edits, checklist events, attachments, and system events, instead of fetching `movements/` and `activities/` separately and merging client-side.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `limit` | integer | `50` | Page size, capped at `200` |
| `offset` | integer | `0` | Zero-based page offset |
| `event_types` | string | _(all)_ | Comma-separated filter groups |
| `include_counts` | boolean | `false` | *Added in 1.3*. `true` adds a [`counts`](#timeline-counts) object to the response |

**Yes, but:**

- **`limit`:** a negative value is treated as `0` and a non-integer value as the default. `count` is the real total even when the page is empty (`limit=0`).
- **`offset`:** a negative value is treated as `0`; a value above `2^62` returns `400` with `{"detail": "...", "code": "invalid_query_param"}`.
- **`event_types`:** valid values are `move`, `gate` (*added in 1.3*), `comment`, `field`, `checklist`, `attachment` and `system`. Omit it to include all event types.
- **`include_counts`:** any other value, or omitting it, leaves `counts` out and skips its aggregate queries (up to three; a group the page already counted is reused).

`event_types` group mapping:

| Group | Included `event_type` values |
|---|---|
| `move` | All `CardMovement` records |
| `gate` | *Added in 1.3*. `CardGateTransition` records with no `movement`: `gate_passed` and `gate_reopened`. See [Gate entries](#timeline-gate-entries) |
| `comment` | `comment_added`, and since 1.3 `comment_edited` and `comment_deleted` |
| `field` | `priority_change`, `weight_change`, `assignee_change`, `label_change`, `title_change`, `description_change`, `due_date_change`, and since 1.3 `next_action_change` (`from_value` and `to_value` are the old and new text), `blocked`, `unblocked`, `block_category_changed`, `block_until_changed`, `custom_field_changed` and the dimension plan edits `dimension_owner_changed`, `dimension_next_action_changed`, `dimension_target_date_changed`, and `extension_edited` |
| `checklist` | `checklist_item_added`, `checklist_item_checked`, `checklist_item_unchecked`, `checklist_item_deleted`, and since 1.3 `checklist_item_assigned`, `checklist_item_due_changed` |
| `attachment` | `attachment_added`, `attachment_deleted`, and since 1.3 `attachment_changed`, `reference_added`, `reference_removed`, `reference_changed` (see [Link and file history](card-content.md#link-and-file-history)) |
| `system` | `archived`, `reactivated`, and since 1.3 `parent_linked`, `parent_unlinked`, `child_linked`, `child_unlinked`, `children_removed_board_deleted`, `parent_removed_board_deleted`, `planned_released`, `needed_changed`, `relation_added` and `relation_removed` |

Limits and exceptions:

- **`comment`:** neither `comment_edited` nor `comment_deleted` stores the comment text: `from_value` and `to_value` are `""`.
- **`extension_edited`** (*since 1.3*, **experimental**): a [card extension's section](card-relations.md#patch-apiv1boardsboard_idcardsidextensionsext_id) was edited. It carries only the actor and the time: `from_value` and `to_value` are `""`, and nothing names the extension, the field or the value, because not everyone who reads the history may see the section.

A `relation_added` or `relation_removed` entry (*since 1.3*) is written on **both** cards of the [relation](card-relations.md#relations-since-12).

- `to_value` (added) or `from_value` (removed) is this card's side of it: `blocks`, `blocked_by` or `relates_to`.
- `item_text` is the other card's title when the entry was written, kept after that card is renamed or deleted.

A `planned_released` entry has `from_value` `parent_reached` (the parent reached or skipped past the column; no actor) or `pulled` (the child left To do early), and `to_value` the child's due date or `""`.

A `needed_changed` entry has `from_value` `created`, `manual` or `column_deleted` and `to_value` `planned` or `now`. `column_deleted` has no actor; it is also written when a site admin moves the Needed column to another board in the Django admin, which the parent can then never reach.

Neither entry's stored values name the parent, its board, its column or the person who moved the parent.

<a id="planned-released-parent-move"></a>
A `planned_released` entry's `data` also carries `parent_move` (*added in 1.3*), worked out for the caller on every read:

```json
"parent_move": {
  "card_id": 12,
  "title": "Hooli: pilot rollout",
  "board_id": 3,
  "column_name": "Proposal",
  "moved_by": { "id": 7, "username": "maya", "display_name": "Maya R.", "avatar_url": "" }
}
```

- It is an object only when the caller can open the board the parent is on now. `title` is the parent's current title; `column_name` is the column's name when the parent moved. `moved_by` is `null` once that account is deleted.
- Otherwise it is `null`: the caller cannot open the parent, the child was pulled early, a column reorder or a Django admin edit released it, the parent or its history was deleted, or the entry predates the field. The reasons are not told apart, and a client should not guess that a parent is hidden.
- Only the timeline carries it. `activities/`, MCP, exports, webhooks and WebSocket events do not.

An `unblocked` entry's `data` also carries `block_duration_seconds` (*added in 1.3*): how long the block it closed lasted, or `null` when no closed block matches (an imported entry whose block history was not imported).

<a id="timeline-gate-entries"></a>
**Gate entries** (*added in 1.3*). A card moving between the sub-columns of a column (see [Sub-columns and gate transitions](card-stages.md#gated-stages-and-gate-transitions-13-1102)) writes a `CardGateTransition` row per gate crossed, and no movement.

Those rows are `kind: "gate"` entries:

- `event_type` is `gate_passed` or `gate_reopened`.
- `data` has the same shape as the move response's `gate_transitions` items (`id`, `card_uid`, `card_title`, `column`, `column_name`, `column_uid`, `sub_column_name`, `sub_column_uid`, `kind`, `from_index`, `to_index`, `reason`, `cause`, `movement`, `actor` as a username, `created_at`, `imported_from_username`).
- `sub_column_name` is the sub-column the card reached.
- `reason` on a `gate_reopened` entry is the move's [`gate_reason`](card-stages.md#move-gate_reason), `""` when none was given.
- `cause` is `move` for a move between sub-columns, `stage_edited` when a stage-settings change moved the card (its sub-column was removed), or `import`.

A gate crossed as part of a column or lane move is **not** a separate entry: that move's entry carries it in `data.from_gates_passed`, `data.from_gates_open`, `data.to_gates_passed` and `data.to_sub_column_name` (also added in 1.3; `null` when neither column has sub-columns). It does not carry a `gate_reason`.

A card's creation entry in a column with sub-columns carries `to_gates_passed: 0` (*changed in 1.3*; creations recorded before the change keep `null`). So one move never shows as several entries.

Gate entries are included when `event_types` is omitted, because omitting it means every event type.

A client that names its groups (any list without `gate`) gets the same entries and `count` as before 1.3. A client that omits `event_types` and does not know `kind: "gate"` should skip those entries; the entry envelope is unchanged.

**Response**

```json
{
  "count": 84,
  "next": "https://your-instance.example.com/api/v1/boards/1/cards/42/timeline/?limit=50&offset=50",
  "previous": null,
  "results": [
    {
      "id": 317,
      "kind": "move",
      "ts": "2026-04-10T14:22:00Z",
      "actor": {
        "id": 7,
        "username": "alice",
        "display_name": "Alice Smith",
        "avatar_url": null
      },
      "event_type": "move",
      "data": {
        "id": 317,
        "from_column": 2,
        "from_column_name": "In Progress",
        "to_column": 3,
        "to_column_name": "Done",
        "from_swimlane": 1,
        "from_swimlane_name": "Acme Corp",
        "to_swimlane": 1,
        "to_swimlane_name": "Acme Corp",
        "moved_at": "2026-04-10T14:22:00Z",
        "movement_type": "move",
        "notes": "",
        "from_gates_passed": null,
        "from_gates_open": null,
        "to_gates_passed": null,
        "to_sub_column_name": null,
        "entry_unmet": null
      }
    },
    {
      "id": 58,
      "kind": "gate",
      "ts": "2026-04-09T16:40:00Z",
      "actor": {
        "id": 7,
        "username": "alice",
        "display_name": "Alice Smith",
        "avatar_url": null
      },
      "event_type": "gate_passed",
      "imported_from_username": null,
      "data": {
        "id": 58,
        "card_uid": "k3j9x2m1q8w4",
        "card_title": "Checkout redesign",
        "column": 2,
        "column_name": "In Progress",
        "column_uid": "c7n2p5r8t1v4",
        "sub_column_name": "Review",
        "sub_column_uid": "s4d8f2h6j9l3",
        "kind": "pass",
        "from_index": 0,
        "to_index": 1,
        "reason": "",
        "cause": "move",
        "movement": null,
        "actor": "alice",
        "created_at": "2026-04-09T16:40:00Z",
        "imported_from_username": null
      }
    },
    {
      "id": 204,
      "kind": "activity",
      "ts": "2026-04-09T10:05:00Z",
      "actor": {
        "id": 9,
        "username": "bob",
        "display_name": "Bob Jones",
        "avatar_url": null
      },
      "event_type": "priority_change",
      "data": {
        "event_type": "priority_change",
        "from_value": "medium",
        "to_value": "high"
      }
    }
  ]
}
```

<a id="timeline-counts"></a>
**`counts`** (*added in 1.3*; present only with `include_counts=true`)

```json
{
  "count": 12,
  "next": null,
  "previous": null,
  "results": [],
  "counts": { "move": 4, "gate": 0, "comment": 3, "field": 2, "checklist": 2, "attachment": 1, "system": 0 }
}
```

One integer per `event_types` group, always every key (`gate` was added in 1.3; a client should not assume a fixed key set).

The totals ignore `event_types`, so a filtered request still reports every group (the card sheet's History filter shows a count on each type, including the ones switched off). Their sum equals the unfiltered `count`.

Clients must treat `counts` as optional: a request without `include_counts=true`, or a server older than 1.3, omits it.

**`CardTimelineEntry` fields**

| Field | Type | Description |
|---|---|---|
| `id` | integer | Primary key of the underlying `CardMovement`, `CardActivity` or `CardGateTransition` record (unique within a `kind`, not across kinds) |
| `kind` | string | `"move"`, `"activity"` or (since 1.3) `"gate"` |
| `ts` | string | ISO 8601 timestamp |
| `actor` | object / null | User who triggered the event, as `{ id, username, display_name, avatar_url }` |
| `event_type` | string | Concrete event type (see group mapping table above) |
| `imported_from_username` | string / null | *Since 1.2.* The underlying record's `imported_from_username` |
| `data` | object | Raw fields from the underlying record |

Limits and exceptions:

- **`kind`:** `"move"` is for movement records, `"activity"` for field-change or system activity records, and `"gate"` for gate transitions with no movement. Skip a `kind` you do not know.
- **`ts`:** it is `moved_at` for movements, `created_at` for activities and gate transitions.
- **`actor`:** `null` for system-generated events.
- **`event_type`:** for `kind: "move"` entries this is the `movement_type` value (e.g. `"move"`, `"archived"`, `"unarchived"`).
- **`imported_from_username`:** `null` unless the record came from a board import with history.
- **`data`:** its shape differs by `kind`; see examples above.
- **`data`, `move` entries:** include column/swimlane FK IDs, names, timestamp, type, notes and, since 1.3, the gate position (`from_gates_passed`, `from_gates_open`, `to_gates_passed`), the entered sub-column's name (`to_sub_column_name`) and the Warn record `entry_unmet` (`null` when nothing was unmet).
- **`data`, `gate` entries:** carry the gate transition's REST shape (see [Gate entries](#timeline-gate-entries)).
- **`data`, `activity` entries:** include `event_type`, `from_value`, and `to_value`.
- **`data`, `item_text`:** since 1.3, `checklist_item_assigned`, `checklist_item_due_changed` and `custom_field_changed` entries also carry `item_text` (the activity's `item_text`). It is the field's name on `custom_field_changed` and the dimension's name on the dimension plan entries; `null` on entries recorded before 1.3.
- **`data`, `value_type`:** since 1.3, `custom_field_changed` entries also carry the activity's `value_type`.
- **`data`, `override_used`:** since 1.3 these entries carry `item_text` (the reason), `assigned_by` (the activity's `assigned_by` user object, `null` when there is none), and `column_name`.
- **`data`, `column_name`:** the name of the column the override applied to, `null` on entries recorded before it existed.
- **`data`, links and files:** since 1.3 the [link and file entries](card-content.md#link-and-file-history) also carry `item_text` (the link's or file's title).

**Errors**

| Status | Description |
|---|---|
| `400 Bad Request` | `event_types` names a group not in the allowed set — `{"detail": "Invalid event_types: ... Valid groups: ...", "code": "invalid_query_param"}` (`code` added in 1.2) |
| `400 Bad Request` | `offset` is above `2^62` — `{"detail": "offset must not exceed ...", "code": "invalid_query_param"}` |
| `404 Not Found` | Requesting user has no access to the board |
| `404 Not Found` | Card does not exist or does not belong to this board |

<a id="board-timeline"></a>
## Board timeline

### `GET /api/v1/boards/{id}/timeline/`
*Added in 1.3*. The [card timeline](#timeline) for every card on a board: moves, field changes, comments, checklist, file and link changes, blocks and gate transitions in one list, newest first. **Minimum role: any board member (viewer and above).**

It covers the board's whole recorded history, not only changes made since the upgrade.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `event_types` | string | _(all)_ | Comma-separated groups. An entry in any of them is included |
| `actor_id` | integer | _(all)_ | Only entries made by this user |
| `swimlane_id` | integer | _(all)_ | Only entries of cards that are in this swimlane **now** |
| `since` | date | _(none)_ | First day to include, `YYYY-MM-DD` |
| `until` | date | _(none)_ | Last day to include, `YYYY-MM-DD` |
| `limit` | integer | `50` | Entries per page, 1 to 200 |
| `cursor` | string | _(none)_ | The previous page's `next_cursor` |

**Yes, but:**

- **`event_types`:** takes the card timeline's [groups](#timeline), with the same meanings, plus two smaller ones:
    - `archive`: the archive and restore entries of `move`.
    - `block`: `blocked`, `unblocked`, `block_category_changed` and `block_until_changed`, from `field`.
    - Groups add up, so `move,archive` is the same as `move`.
- **`swimlane_id`:** the filter follows the card, not the entry: a card's older entries move with it to its new swimlane. Deleted cards are in no swimlane, so this filter leaves them out.
- **`since`, `until`:** days in the board's `time_zone` (UTC when it is `null`).
- **`limit`:** unlike the card timeline, a value outside 1 to 200 is a `400`, not clamped.

**Response**

```json
{
  "results": [
    {
      "id": 204,
      "kind": "activity",
      "ts": "2026-04-09T10:05:00Z",
      "actor": {
        "id": 7,
        "username": "alice",
        "display_name": "Alice Smith",
        "avatar_url": null
      },
      "event_type": "priority_change",
      "data": {
        "event_type": "priority_change",
        "from_value": "medium",
        "to_value": "high"
      },
      "imported_from_username": null,
      "card": {
        "id": 42,
        "uid": "k3j9x2m1q8w4",
        "title": "Checkout redesign",
        "archived": false,
        "deleted": false
      }
    }
  ],
  "next_cursor": "MTc3NTcyOTEwMDAwMDAwMC4yLjIwNA"
}
```

Each entry is the card timeline's entry, unchanged, plus `card`:

| Field | Type | Notes |
|---|---|---|
| `card.id` | integer \| `null` | `null` once the card is deleted |
| `card.uid` | string | Kept after the card is deleted |
| `card.title` | string | The current title. For a deleted card, the title recorded with that entry, so two entries can differ |
| `card.archived` | boolean | `true` while the card is archived |
| `card.deleted` | boolean | `true` when the card was permanently deleted |

**Paging.** Pass `next_cursor` as `cursor`, with the same filters, until it is `null`. There is no total count. The cursor is opaque: do not build or store one.

**Limits and exceptions:**

- **Deleted cards:** their moves stay listed. Their other entries do not.
- **Comments:** an entry says that a comment was added, edited or deleted, never its text.
- **Not a sync feed:** a change that commits late can appear above a page you already read. To follow a board's changes, use the [change feed](events.md).
- **Membership changes** are not included.
- **New kinds:** skip an entry whose `kind` or `event_type` you do not know.

**Errors:** `400` with `code: "invalid_query_param"` for a bad parameter, including a `cursor` this endpoint did not return. `404` for a board you cannot open.

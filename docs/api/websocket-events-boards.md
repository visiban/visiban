# WebSocket events: boards, columns, swimlanes and labels

Triggers and `data` shapes for board, saved filter, column, swimlane and label events, plus the `ping` keepalive.

**Why it matters:** board payloads never carry the share-link fields, so read those over REST.

## Event reference

!!! note "This table is enforced, not maintained by hand"
    Every name below is checked by CI against the event registries in the backend and the
    event handlers in the web client — a name missing from any of the three fails the
    build. If you are adding an event, see
    [WebSocket event contract](../development/websocket-event-contract.md).

### Board events

Board and group `board.*` event payloads never carry the share-link fields (`share_token`, `share_token_expires_at`, and from 1.2 `share_link_active`), and neither does the change feed. Board admins read them over REST from [`GET /api/v1/boards/{id}/full/`](boards.md) and from the share action response (`share_token` on `/full/` is deprecated since 1.2; the share action response is where the token is meant to be read). A change to the share link reaches admin sockets as [`share_link.updated`](websocket-events-access.md#share-link-events-since-13) (since 1.3), which carries the link's state but never the token.

| Event | Trigger | `data` shape |
|---|---|---|
| `board.created` | New board created (only emitted to subscribers already connected to the board channel) | Full `BoardSerializer` object. |
| `board.updated` | Board name, description, or settings changed; *(1.3+)* its owner or group changed (see below); *(1.3+)* its [example cards](board-crud.md#example-cards) were cleared (after one `card.deleted` per deleted card) | Full `BoardSerializer` object. |
| `board.deleted` | Board was deleted, with everything on it. | `{ "board_uid": <string> }` |
| `board.star_changed` | Board starred or unstarred. | `{ "uid": <string>, "user_id": <int>, "is_starred": <bool> }` |
| `saved_filter.created` | Saved filter created. | `{ "filter_id": <int>, "user_id": <int> }` |
| `saved_filter.deleted` | Saved filter deleted. | `{ "filter_id": <int>, "user_id": <int> }` |

**Yes, but:**

- **`board.created`, `is_starred`:** It is sent only to the sockets of the user who made the change (creator or importer), with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2).
- **`board.created`, Django admin:** On a board created in the Django admin there is no request, so the value that user receives is a constant `false`. Use `board.star_changed` for per-user star state.
- **`board.created`, imports:** On a Visiban JSON/CSV import ([`POST /api/v1/boards/import/`](boards.md#post-apiv1boardsimport)) it also carries `import_options`, with all five resolved booleans (`labels`, `cards`, `comments`, `checklist`, `history`; added in 1.2).
- **`board.created`, imported dates:** `import_options` also has `shift_dates_from` (a `YYYY-MM-DD` string; added in 1.2) when the import sent it or applied the file's `date_anchor` in its place, `shift_dates` when the import sent it, and `shift_dates_to` when it was sent and dates moved.
- **`board.created`, `import_options` scope:** The same payload goes to the group channel when the import sets `group_id`. `import_options` is absent on ordinary board creation, Trello imports, and group-move events.
- **`board.created`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.updated`, owner and group:** *(1.3+)* The owner changes by a [deactivation transfer](admin.md#post-apiv1adminusersiddeactivate). *(1.3+)* A board whose group was [deleted](groups.md#delete-apiv1groupsid) becomes a personal board.
- **`board.updated`, `is_starred`:** It is sent only to the sockets of the user who made the change, with that user's value; every other subscriber gets the payload without the `is_starred` key (since 1.2). A client merging the payload keeps its own value. Use `board.star_changed` for per-user star state.
- **`board.updated`, no `is_starred`:** A share link's enable, rotate, revoke or server-side clear has no acting user, so `is_starred` is omitted for every subscriber (see [Share link events](websocket-events-access.md#share-link-events-since-13)).
- **`board.updated`, Django admin:** On a board changed in the Django admin there is no request, so the value that user receives is a constant `false`.
- **`board.updated`, health:** *(1.3+)* An auto health computation (the nightly job or `POST .../health-recompute/`) sends it, with no acting user and so without `is_starred`, only when the board's `computed_health_status` changed. A lane pin change or lane delete on an auto board that changes the roll-up sends it too.
- **`board.updated`, health source:** *(1.3+)* `health_status_source.changed_by` and `health_status_source.note` are always `null` in this frame and in its change-feed replay: they depend on the reader's access to the source group, so only a single-board REST read carries them. A client merging the frame keeps the values it loaded while the source's `id` and `changed_at` are unchanged.
- **`board.updated`, `stage_counts`:** *(1.3+)* It includes [`stage_counts`](boards.md#get-apiv1boardsid) as of when the frame was sent. Card writes send no `board.updated`, so do not keep `stage_counts` current from these frames.
- **`board.deleted`:** No `card.deleted` or `column.deleted` frames are sent for the cascade; see [Deleting a container deletes its cards](websocket-events-cards.md#deleting-a-container-deletes-its-cards).
- **`board.star_changed`:** Per-user state: delivered only to the sockets of the user in `user_id` (the starring user's other tabs), never to other subscribers. Clients should still filter on `user_id === me`.
- **`saved_filter.created`:** The private `state_json` is intentionally not broadcast; only the creating user receives the full filter via the REST response.
- **`saved_filter.created` and `saved_filter.deleted`:** Per-user state: delivered only to the sockets of the user in `user_id`.

### Column events

| Event | Trigger | `data` shape |
|---|---|---|
| `column.created` | New column created | Full `ColumnSerializer` object |
| `column.updated` | Column renamed, recolored, or settings or [policy](../features/column-policies.md) (since 1.3) changed | Full `ColumnSerializer` object. |
| `column.deleted` | Column deleted, with every card in it (archived cards included). | `{ "column_uid": <string> }` |
| `column.reordered` | Column order changed (since 1.1) | `{ "columns": [<ColumnSerializer>, ...] }` — all columns in new order |

**Yes, but:**

- **`column.updated`, extra fields:** Since 1.3 it also carries `sub_columns` and `tracks`.
- **`column.updated`, `remapped`:** A stage save ([stage PUT](cards.md#put-apiv1boardsboard_idcolumnscolumn_idstage) or [configuration save](cards.md#put-apiv1boardsboard_idcolumnscolumn_idconfiguration)) that changed cards' `gates_passed` adds `remapped`, a list of `{ "id", "gates_passed", "version", "archived", "moved" }` for each such card, additive.
- **`column.updated`, `archived` and `moved`:** `archived` *(since 1.3)* is `true` for an archived card. `moved` *(since 1.3)* is `true` only when the card's own sub-column was removed, `false` for a card that was only re-indexed.
- **`column.deleted`:** No `card.deleted` frames are sent for those cards; see [Deleting a container deletes its cards](websocket-events-cards.md#deleting-a-container-deletes-its-cards).

### Swimlane events

| Event | Trigger | `data` shape |
|---|---|---|
| `swimlane.created` | New swimlane created | `SwimlaneSerializer` object (public fields only — `contact_email` and `notes` are omitted regardless of role) |
| `swimlane.updated` | Swimlane updated | `SwimlaneSerializer` object (same field rules as above). |
| `swimlane.deleted` | Swimlane deleted, with every card in it (archived cards included). | `{ "swimlane_uid": <string> }` |
| `swimlane.reordered` | Swimlane order changed (since 1.1) | `{ "swimlanes": [<SwimlaneSerializer>, ...] }` — all swimlanes in new order. |

**Yes, but:**

- **`swimlane.updated`, limits and health:** Since 1.3 the object also carries `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids`, and `health_status` (the lane's manual health status; a change to it arrives as this event), additive.
- **`swimlane.updated`, own field order:** *(1.3+)* Also `custom_field_order`, additive. When a board's `per_swimlane_field_order` is turned off, one event is sent for each swimlane whose own order that cleared, before `board.updated`.
- **`swimlane.updated`, computed health:** *(1.3+)* Also `effective_health_status`, `health_status_origin`, `computed_health_status`, `health_computed_at` and `health_computed_counts`.
- **`swimlane.updated`, auto health:** *(1.3+)* An auto health computation sends this event, with no acting user, for each lane whose computed status or counts changed (not when only `health_computed_at` moved).
- **`swimlane.updated`, column delete:** A column delete that removes the column from a swimlane's `limit_column_ids` sends a `swimlane.updated` for that swimlane (before `column.deleted`); a list left empty becomes `null`.
- **`swimlane.updated`, `not_applicable_field_ids`:** *(1.3+)* Also carried: the dimension fields marked not applicable for the lane, additive.
- **`swimlane.updated`, when those change:** One event is sent per affected lane when they are changed by a [stage save](cards.md#put-apiv1boardsboard_idcolumnscolumn_idstage) or *(since 1.3)* a [configuration save](cards.md#put-apiv1boardsboard_idcolumnscolumn_idconfiguration) (after `column.updated`).
- **`swimlane.updated`, leftover exceptions:** *(since 1.3)* It is also sent for a column delete that removes a field's last stage track (before `column.deleted`), and for turning `is_dimension` off for a field with leftover exceptions (after `custom_field.updated`).
- **`swimlane.deleted`:** No `card.deleted` frames are sent for those cards; see [Deleting a container deletes its cards](websocket-events-cards.md#deleting-a-container-deletes-its-cards).
- **`swimlane.reordered`, `board_order`:** *(1.3+)* A save from **Save as board order**, its Undo, a restore, or a lane moved by hand in the web app also carries `board_order`: `{ "reason": "sort" \| "undo" \| "restore" \| "manual", "sort_field", "card_filters": [...], "lanes_moved", "previous_order": [<id>, ...], "actor_name", "actor_id" }`.
- **`swimlane.reordered`, actor:** `actor_name` is the name stored when the event was written; `actor_id` is the acting user's ID.
- **`swimlane.reordered`, sort fields:** `sort_field` is `null` and `card_filters` is `[]` unless `reason` is `sort`. *(1.3+)* A `sort` save also records `sort_field` as `null` when its primary or **then by** key is an admin-only lane field.
- **`swimlane.reordered`, no `board_order`:** A reorder that sends no `board_order` omits the key (see [reorder](boards.md#post-apiv1boardsidswimlanesreorder)).

<a id="reorder-payloads"></a>

!!! note "The 1.0 plural reorder events were dropped in 1.1"
    The plural event names `columns.reordered` and `swimlanes.reordered`, emitted in 1.0, were dropped in 1.1. Only the singular forms are emitted: subscribe to `column.reordered` and `swimlane.reordered`.

!!! note
    `contact_email` and `notes` are intentionally omitted from WebSocket swimlane payloads to prevent viewer-role clients from receiving PII that the REST API would withhold. Admins who need these fields should re-fetch the swimlane via REST after receiving an update event.

### Label events

| Event | Trigger | `data` shape |
|---|---|---|
| `label.created` | New label created | Full `LabelSerializer` object |
| `label.updated` | Label renamed or recolored | Full `LabelSerializer` object |
| `label.deleted` | Label deleted. | `{ "label_uid": <string> }` |

**Yes, but:**

- **`label.deleted`:** A `computed_value.updated` follows for each computed value scoped to the label, with `scope_label: null` (since 1.3).

### Keepalive

| Event | Trigger | `data` shape |
|---|---|---|
| `ping` | Server keepalive, sent every 30 seconds | `{}` |

**Watch out:** Clients must silently ignore `ping` events. The keepalive prevents NATs and reverse proxies from dropping idle connections.

Since 1.2, the server runs the [access re-check](websocket-delivery.md#access-re-check-and-eviction) before each ping, so a socket can close with `4003` where a ping would otherwise have been sent. Do not treat unknown event types as errors.

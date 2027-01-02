# Create and read boards over the API

List, create, read and star boards, and start from a sample board.

**Why it matters:** `/full/` returns the whole board in one call, and some fields depend on your role.

## Boards

### `GET /api/v1/boards/`
List all boards accessible to the current user.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `description`, `owner`, `group`, `staleness_threshold_days`, `stale_warning_pct`, `allowed_priorities`, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits`, `allow_assignee_override`, `export_min_role`, `card_density`, `show_wip_at_limit`, `always_show_column_rules`, `show_row_chip_field_names`, `lane_details_cap`, `created_at`, `updated_at`, `health_status`, `health_status_changed_at`, `health_status_changed_by`, `health_status_note`, `default_preset`, `health_review_days`, `health_auto_enabled`, `health_off_track_cards`, `computed_health_status`, `health_computed_at`, `health_computed_counts`, `swimlane_rollup_field`, `commitment_column_uid`, `time_zone`, `cards_can_have_children`, `default_child_board`, `parent_name_singular`, `parent_name_plural`, `weight_limits_suspended`. Any other value is ignored and the default order applies.

**Query parameters**

| Parameter | Description |
|---|---|
| `?starred=true` | Return only boards the requesting user has starred |
| `?expand=group` | Populate `group_detail` on each board with a `GroupBrief` object |
| `?offset=<n>` | Zero-based row offset (default `0`) |
| `?page_size=<n>` | Rows per page (default `50`, max `200`) |

**Yes, but:**

- **`?expand=group`:**
    - See `GET /api/v1/boards/{id}/full/` for the `GroupBrief` shape.
    - Without this parameter `group_detail` is `null`.
    - It triggers a one-query ancestor bulk-fetch, so it is safe to use on list responses.

**Response** — the standard [paginated envelope](index.md#pagination): `{ "count", "offset", "page_size", "results": [ ...boards ] }`. Read the boards from `results`; the response is not a bare array.

### `POST /api/v1/boards/`

> **Changed in 1.2**

Create a board.

**Request**

| Field | Required | Description |
|---|---|---|
| `name` | ✓ | Board name |
| `description` | | Board description (default: `""`) |
| `template` | | Template slug to use for column layout (default: `"simple_kanban"`) |
| `swimlane_name` | | Name for the first swimlane |
| `group` | | Integer group ID that assigns the board to this group at creation time |
| `card_sections` | | [Card section switches](board-settings.md#card-sections-since-13) *(1.3+)* |
| `example_cards` | | `true` adds [example cards](#example-cards) to the new board *(1.3+)*. Boolean, default `false`. Write-only |

**Yes, but:**

- **`template`:**
    - See [`GET /api/v1/boards/templates/`](board-templates.md#get-apiv1boardstemplates) for available slugs.
    - Omit it (or send `""`/`null`) for the default.
    - A non-blank slug that matches no active template returns `400` (see **Errors**).
- **`swimlane_name`:**
    - Omit it (or send blank) and the board gets **no** swimlane; no template supplies a default.
    - By contrast, [`POST /groups/{id}/boards/`](groups.md#boards), defaults an omitted value to `"General"`.
- **`group`:**
    - Since 1.2 the caller must be an admin of the group or of one of its ancestor groups (or a site admin with all-content access), the same rule as [`POST /groups/{id}/boards/`](groups.md#boards).
    - `null` or omitted creates a personal board.
- **`card_sections`:** any subset of the eight keys is accepted; the rest are `true`.
- **`example_cards`:**
    - With no `swimlane_name`, the board also gets a `"General"` swimlane, because a card needs one.
    - A template with no columns (`blank`) gets no example cards, and `example_card_uids` stays `null`.
    - Ignored on `PUT` and `PATCH`.

Since 1.2, a non-string `swimlane_name` returns `400 Bad Request` with the error keyed to `swimlane_name`.

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"code": "unknown_template", "detail": "Unknown board template: '...'."}` (both plain strings) | `template` was sent as a non-blank value that doesn't match an active template's slug |
| `400 Bad Request` | `{"group": ["Unknown group, or you are not an admin of it."]}` | `group` names a group that does not exist or that the caller does not administer |
| `400 Bad Request` | `{"card_sections": ["card_sections ..."]}` | *(1.3+)* `card_sections` is not an object, has an unknown key, or has a value that is not a boolean. |

Limits and exceptions:

- **`unknown_template`:** *(Changed in 1.2)* a stale or mistyped `template` answers this `400` and creates no board. This is deliberately distinct from a per-field validation error.
- **Unknown `group`:** a group that does not exist and one the caller does not administer return the same body.

**Who can call it:** any signed-in user; you become the board's admin. A token needs the `write` scope. Without a valid credential the answer is `401`, and `403` without the scope. `name` is at most 255 characters; a missing one returns `400` with `{"name": ["This field is required."]}`.

**Response** `201 Created`

```json
{
  "id": 1, "uid": "650b5ae6864c130b", "name": "Customer onboarding", "description": "",
  "owner": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
  "group": null, "group_name": null, "group_detail": null, "member_count": 1, "card_count": 0,
  "archived_card_count": 0,
  "stage_counts": [
    {
      "uid": "b0fd9f3ace2c1205", "name": "Backlog", "color": "#6B7280", "wip_limit": null,
      "card_count": 0
    },
    {
      "uid": "ae239a785fa9240e", "name": "To Do", "color": "#3B82F6", "wip_limit": null,
      "card_count": 0
    },
    {
      "uid": "6722ec48e7118083", "name": "Doing", "color": "#F59E0B", "wip_limit": null,
      "card_count": 0
    },
    {
      "uid": "4bc1236df2f66c0f", "name": "Review", "color": "#8B5CF6", "wip_limit": null,
      "card_count": 0
    },
    {
      "uid": "32e7032bafbcb2e0", "name": "Done", "color": "#10B981", "wip_limit": null,
      "card_count": 0
    }
  ],
  "staleness_threshold_days": 7, "stale_warning_pct": 50, "allowed_priorities": [],
  "enforce_wip_limits": true, "enforce_wip_hard": false, "enforce_weight_limits": true,
  "allow_assignee_override": false, "export_min_role": "viewer", "card_density": "comfortable",
  "show_wip_at_limit": false, "always_show_column_rules": false,
  "show_row_chip_field_names": true, "lane_details_cap": 6, "per_swimlane_field_order": false,
  "created_at": "2026-12-23T21:52:56.401988Z", "updated_at": "2026-12-23T21:52:56.401994Z",
  "last_activity_at": "2026-12-23T21:52:56.401994Z", "is_starred": false, "health_status": null,
  "effective_health_status": null, "health_status_source": null,
  "health_status_changed_at": null, "health_status_changed_by": null, "health_status_note": null,
  "default_preset": null, "health_review_days": null, "health_review_due_at": null,
  "health_auto_enabled": false, "health_off_track_cards": 3, "computed_health_status": null,
  "health_computed_at": null, "health_computed_counts": null, "health_status_origin": null,
  "swimlane_rollup_field": null, "class_of_service_field": null, "commitment_column_uid": null, "time_zone": null,
  "cards_can_have_children": false, "default_child_board": null, "parent_name_singular": "",
  "parent_name_plural": "",
  "card_sections": {
    "priority": true, "due_date": true, "weight": true, "checklist": true, "relations": true,
    "pull_requests": true, "dimensions": true, "child_cards": false
  },
  "weight_limits_suspended": false,
  "example_card_uids": null
}
```

### `GET /api/v1/boards/{id}/`
Get board summary. Response includes:

| Field | Type | Description |
|---|---|---|
| `id`, `uid` | integer, string | Database ID and stable 16-char hex UID |
| `name`, `description` | string | Board name and description |
| `owner` | object | Owner user object |
| `group`, `group_name` | integer / null, string / null | Group ID and name (null for personal boards) |
| `group_detail` | object / null | `GroupBrief` object when `?expand=group` is appended to the request; `null` otherwise |
| `member_count` | integer | Number of direct board members |
| `card_count` | integer | Number of active (non-archived) cards |
| `archived_card_count` | integer | Number of archived cards. Added in 1.2 |
| `stage_counts` | array | *(1.3+)* Read-only. Live cards per stage, in board order |
| `staleness_threshold_days` | integer | Days a card may sit in a column before it is stale, for columns with no threshold of their own (default: 7) |
| `allowed_priorities` | array / null | **Deprecated.** Has no effect and is kept only for API compatibility |
| `enforce_wip_limits` | boolean | When `true`, moving, creating, or restoring a card into a column at its WIP limit returns `409 Conflict` (default: `true` for new boards) |
| `enforce_wip_hard` | boolean | When `true`, WIP limits on card move, create, and restore cannot be overridden by any role (default: `false`) |
| `enforce_weight_limits` | boolean | When `true`, a change that would take a column over its weight limit returns `409 Conflict` (default: `true` for new boards) |
| `weight_limits_suspended` | boolean | *(1.3+)* Read-only. `true` after the board's weight limits were [switched to card counts](board-columns.md#weight-limits-since-13) |
| `example_card_uids` | array / null | *(1.3+)* Read-only. Uids of the board's [example cards](#example-cards); `null` when it has none or they were cleared |
| `export_min_role` | string | Minimum role required to export this board: `"viewer"`, `"collaborator"`, `"member"` or `"admin"` (default: `"viewer"`; Added in 1.1) |
| `card_density` | string | Per-board card layout density: `"comfortable"`, `"standard"` or `"dense"`. Added in 1.1 |
| `show_wip_at_limit` | boolean | When `true`, a swimlane row's WIP line shows a calm `at limit` reading at the limit (default: `false`; Added in 1.2) |
| `always_show_column_rules` | boolean | When `true`, everyone on the board sees each column's rules all the time (default `false`; Added in 1.3) |
| `show_row_chip_field_names` | boolean | When `true` (the default), pinned swimlane field chips in a row's header band show `Field name: value` (Added in 1.2) |
| `lane_details_cap` | integer | The most swimlane fields a lane's details hold: one of `4`, `6`, `9`, `12`, `16` (default `6`; *Since 1.3*) |
| `per_swimlane_field_order` | boolean | When `true`, a swimlane can list its fields in its own order (default `false`; *Since 1.3*) |
| `stale_warning_pct` | integer | Percentage (0--100) of `staleness_threshold_days` a card has used before the warning step |
| `is_starred` | boolean | Whether the requesting user has starred this board |
| `created_at`, `updated_at` | string | ISO 8601 timestamps |
| `last_activity_at` | string / null | *(1.3+)* Read-only. When the board last changed, cards included |
| `health_status` | string / null | The board's own health status: `"on_track"`, `"at_risk"`, `"off_track"` or `null` (default: `null`; Added in 1.3) |
| `effective_health_status` | string / null | Read-only. The health status that applies to the board. Added in 1.3 |
| `health_status_source` | object / null | Read-only `{ "id", "name", "changed_at", "changed_by", "note" }` of the group that supplies `effective_health_status` (Added in 1.3) |
| `health_status_changed_at` | string / null | Read-only time the board's own `health_status` was last set or confirmed (ISO 8601; Added in 1.3) |
| `health_status_changed_by` | object / null | Read-only. Who last set or confirmed it, in the `owner` shape. Added in 1.3 |
| `health_status_note` | string / null | Read-only note given with the last set or confirm (at most 280 characters), or `null` (Added in 1.3) |
| `health_review_days` | integer / null | "Review status every N days": `1` to `365`, or `null` for off (default: `null`; Added in 1.3) |
| `health_review_due_at` | string / null | Read-only. When the status shown is due for review (ISO 8601). Added in 1.3 |
| `default_preset` | string / null | The [board preset](../features/filtering.md#board-presets) members see until they pick one themselves. Added in 1.3 |
| `health_auto_enabled` | boolean | *(1.3+)* Compute this board's [health status](../features/health-status.md) from its lanes' cards (default `false`) |
| `health_off_track_cards` | integer | *(1.3+)* Auto health threshold: the **absolute count** of flagged cards in one lane that makes it `off_track` |
| `computed_health_status` | string / null | Read-only *(1.3+)*. The board's computed status |
| `health_computed_at` | string / null | Read-only *(1.3+)*. When the auto status was last computed, whether or not it changed |
| `health_computed_counts` | object / null | Read-only *(1.3+)*. `{ "open", "overdue", "stale", "blocked", "flagged" }`, summed over the board's lanes |
| `health_status_origin` | string / null | Read-only *(1.3+)*. Where `effective_health_status` comes from: `manual`, `computed`, `inherited` or `null` |
| `swimlane_rollup_field` | integer / null | Id of a card number field that each swimlane band sums; `null` for no rollup (default: `null`; Added in 1.3) |
| `class_of_service_field` | integer / null | Id of the dropdown card field whose choices are the board's classes of service; `null` for none (default: `null`; Added in 1.3) |
| `commitment_column_uid` | string / null | The board's commitment point, a column `uid` (default: `null`). Added in 1.3 |
| `time_zone` | string / null | The time zone the board's flow metrics date their days and ISO weeks in (default: `null`, which is UTC; Added in 1.3) |
| `cards_can_have_children` | boolean | Whether cards on this board can have child cards on another board (default `false`; Added in 1.3) |
| `parent_name_singular` | string | What a parent card on this board is called, for example `"Initiative"` (Stable from 1.3) |
| `parent_name_plural` | string | The plural, for example `"Initiatives"`; empty means "Parents". Stable from 1.3 |
| `default_child_board` | integer \| null | Id of the board where **Add child** on this board's cards creates the new child card (default `null`; Added in 1.3) |
| `card_sections` | object | *(1.3+)* Which card sections the board shows: eight boolean keys, all `true` by default |

**Yes, but:**

- **`group_detail`:** the `GroupBrief` shape is `{ id, name, parent, parent_name, ancestors }`. `parent` is the parent group FK ID (or `null`), and `ancestors` is a root-first `[{ id, name }]` chain.
- **`member_count`:**
    - Reported as the true total for every viewer, including non-owner members, on list, retrieve and the `board.created` / `board.updated` payloads. `card_count` and `archived_card_count` are likewise true totals for every viewer.
    - *Changed in 1.2* for a direct member who is not the owner, on `GET /api/v1/boards/`.
- **`archived_card_count`:**
    - Reported separately because `card_count` excludes archived cards, yet `DELETE /api/v1/boards/{id}/` deletes them too. Clients that confirm a board delete should treat `card_count + archived_card_count` as the number of cards at stake.
    - Also present on `GET /api/v1/boards/`, `GET /api/v1/groups/{id}/boards/`, and `/full/`.
- **`stage_counts`:**
    - One `{ uid, name, color, card_count, wip_limit }` entry per column. Columns with no cards are included, so the first and last entries are the board's first and last stage. A board with no columns gets `[]`.
    - A stage is a column, and cards in a column's sub-columns count toward that column. Archived cards are left out, so the counts sum to `card_count`.
    - `wip_limit` (integer or `null`) is the column's own limit. `null` and `0` both mean no limit, and a stage is over it when `card_count` is greater, not equal.
    - Present on list, retrieve, `GET /api/v1/groups/{id}/boards/`, `descendant-boards/` and `descendant-boards/paged/`, create, update and import responses, and the `board.created` / `board.updated` payloads. It is not on `/full/`, which returns the columns and cards themselves. A list resolves every board's counts in one query.
    - The counts are a snapshot taken when the response or frame is built. Card creates, moves and archives send card events, not `board.updated`, so re-fetch the list rather than keeping `stage_counts` current from WebSocket frames.
    - A board created from a template starts with one zero-count entry per template column. The home page draws its stage bar, and its "over WIP limit" line, from this field.
- **`staleness_threshold_days`:**
    - Must be between 1 and 36500 (100 years). A larger value returns `400 Bad Request` keyed to the field, and `0` returns `400` with `Use 1 day or more.` *(1.3+)*.
    - A column's `0` says `Use 1 day or more. To turn staleness off here, choose Never goes stale.`, because only a column has that control.
    - A `0` stored before 1.3 still reads back as `0` and is treated as `1`; the next write must send 1 or more. Changes are listed by [`setting-changes`](board-health-events.md#get-apiv1boardsidsetting-changes).
- **`allowed_priorities`:**
    - Marked `deprecated: true` in the OpenAPI schema. It is still accepted on write and returned unchanged, but not enforced: card create and update accept any priority regardless of this list (scaffold, see [Field Enforcement](../architecture/field-enforcement.md)).
    - It will be removed only in a future major release. Duplicate entries are silently de-duplicated (order of first occurrence is kept), and a submitted list longer than 100 entries is rejected with `400 Bad Request`.
- **`enforce_wip_limits`:** board admins (or the card's assignee, when enabled) can override with `?force=true`. Board import is not checked (by design). Create and restore are checked since 1.2.
- **`enforce_wip_hard`:** when `true`, all users are blocked. It is active regardless of `enforce_wip_limits`. The one exception is [taking back your own move](card-moves.md#taking-back-a-move) (since 1.3).

    Board import is not checked (by design). Create and restore are checked since 1.2.

- **`enforce_weight_limits`:**
    - Covers moving, creating, or restoring a card, and raising a card's `weight` with PATCH. Lowering a weight is never blocked.
    - Board admins (or the card's assignee, when enabled) can override with `?force=true`. Board import is not checked (by design). Create, restore, and PATCH are checked since 1.2.
- **`weight_limits_suspended`:**
    - The limits are kept but inactive, including on a swimlane with its own `limit_enforcement`. Also on `/full/`. Not writable.
    - Cleared by the `restore` action, and by turning `enforce_weight_limits` on with `PATCH`, which also turns the `weight` [card section](board-settings.md#card-sections-since-13) back on in the same write.
- **`export_min_role`:**
    - Owners and site admins always bypass. Only an admin can write it; sending any other value (including `"site_admin"` or `"owner"`) returns `400 Bad Request`. A stored value outside this set is treated as `"admin"` by the export gate.
    - Limits only the export action and its file formats. It does not restrict ordinary reads (`/cards/`, `/full/`, `/api/v1/cards/`, timeline, MCP), which follow board membership.
- **`card_density`:**
    - The default is `"comfortable"` for new boards; existing boards on upgrade are migrated to `"dense"` to preserve their pre-1.1 visual.
    - Drives how much metadata renders on the card face; see the [Card density](../features/cards-display.md#card-density) feature doc. Admin-only when writing; sending any other value returns `400 Bad Request`.
- **`show_wip_at_limit`:**
    - The reading shows once the row's card count exactly equals its `wip_limit`. The expanded column header ignores it, and the collapsed column strip shows a calm `=` cue at the limit.
    - Purely ambient; it does not affect move enforcement. Admin-only when writing. See the [At-limit WIP indicator](../features/board-column-limits.md#at-limit-wip-indicator) feature doc.
- **`always_show_column_rules`:**
    - Column rules are entry requirements and stale thresholds. They show whatever each person's own [`show_column_rules`](authentication.md#get-apiv1authme) says.
    - Display only, because rules are in every payload either way. Admin-only when writing, and every change is audited.

        It is on `GET /boards/{id}/full/` too, and rides `board.updated`. See [`always_show_column_rules`](board-columns.md#always_show_column_rules-since-13).

- **`show_row_chip_field_names`:**
    - When `false`, the chips show the value alone. The name stays in the chip's tooltip, for screen readers, and, when the lane has more than two fields, in the row's field grid.
    - Checkbox fields always show their name, and card-face chips are unaffected. Display only.

        Admin-only when writing. See [Hiding field names on row chips](../features/swimlane-fields.md#hiding-field-names-on-row-chips).

- **`lane_details_cap`:**
    - The details are behind the band's **Details** toggle (**Show N more** on a phone). Admin-only when writing.
    - Changing it materializes the board's [band visibility](board-swimlanes.md#band-visibility-since-13). Lowering it below the number of `"details"` fields is a `400` keyed `lane_details_cap`.
    - Announced with `board.updated`. It is exported and imported with the board JSON; an older export without it imports as `6`.
- **`per_swimlane_field_order`:**
    - Each swimlane's order is its [`custom_field_order`](board-swimlanes.md#swimlanes). It applies to the lane details and Edit swimlane; the band always uses the board order. Admin-only when writing.
    - Changing it to `false` clears every swimlane's own order in the same write. That sends one `swimlane.updated` for each swimlane that had one, then `board.updated`. It cannot be undone by turning the setting on again.
    - It is exported and imported with the board JSON; an older export without it imports as `false`.
- **`stale_warning_pct`:** it sets where the Near band begins in the analytics heatmap (cells below it are uncolored) and the yellow step of the card aging tint. `0` turns the warning step off.
- **`updated_at`:** the last edit of the board itself (its name and settings); card changes do not move it.
- **`last_activity_at`:**
    - The later of `updated_at` and the newest edit of a card that is not archived. Archiving the most recently edited card can therefore move it back.
    - Present wherever `stage_counts` is, and a snapshot in the same way: card events do not carry it. Treat `null` like a missing field and use `updated_at`.
- **`health_status`:** `null` means inherit from the nearest group above the board that sets one. Admin-only when writing; any other value (including `""`) returns `400 Bad Request`. See [Health Status](../features/health-status.md).
- **`effective_health_status`:**
    - `health_status` when set, otherwise the `health_status` of the nearest ancestor group that sets one, walking up from the board's group through at most six groups; `null` when none does.
    - Computed on every read, so a group change applies to every board that does not set its own value.
- **`health_status_source`:**
    - `null` when `health_status` is set on the board itself or when nothing applies. `changed_at` (1.3+) is when that group's own status was last set, or `null`.
    - *(1.3+)* `changed_by` (the `owner` shape, or `null`) and `note` (string or `null`) are the group's setter and note.
    - `changed_by` and `note` are filled only on a single-board read (`GET /boards/{id}/`, `/full/` and the caller's own board write response). They are filled only for a caller with full access to the source group: a member of that group or of an ancestor group, or a caller with `can_access_all_content`.
    - `changed_by` and `note` are `null` for everyone else (board-only members, members of a descendant group, a group owner who is not a member). They are always `null` in board lists, the dashboard, group board lists, `board.updated` events, MCP and exports. The keys are always present; there is no marker for "withheld".
- **`health_status_changed_at`:** `null` if never recorded (including a status set before 1.3's history existed).
- **`health_status_changed_by`:** the shape is `{ "id", "username", "display_name", "avatar_url" }`. `null` for a removed account, an automatic change or no recorded change.
- **`health_status_note`:** at most 280 characters.
- **`health_review_days`:** once the board's status is older than this since it was last set or confirmed, clients show it as not reviewed. Admin-only when writing; `0`, `366` or a non-integer returns `400 Bad Request`.

    Read-only on `/full/`. See [Ask for a review every N days](../features/health-status.md#ask-for-a-review-every-n-days).

- **`health_review_due_at`:**
    - `health_status_changed_at` + `health_review_days` when the board sets its own status. When it is inherited, it is the source group's `changed_at` + that group's `health_review_days` (the board's own setting does not apply).
    - `null` when that setting is off, nothing applies, or the change time was never recorded. Past it, the status is not reviewed; `POST .../health-status/` with the same value (a confirm) moves it forward.
    - A fixed time rather than an age, so a cached payload stays correct. For an inherited value it is published to every reader of the board, like `health_status_source`, even when the source group is one the reader can only navigate to.
- **`default_preset`:**
    - `"classic"` (the board's own density and no overlay; it renders the redesigned board) or `"default"`, or `null` for no board default (default: `null`). Presets are defined by the web client in 1.3; this field stores only the id.
    - A member's own choice and a `?preset=` link take precedence over it. Admin-only when writing; any other value (including `""`) returns `400 Bad Request`.
    - On every board payload, including `/full/` (read-only there), the group board lists and the `board.created` / `board.updated` [WebSocket events](websockets.md).
- **`health_auto_enabled`:**
    - With `false`, health status is not computed. Board admins write it (`403` otherwise).
    - Turning it on computes at once, in the same request. Turning it off clears every computed value (`computed_health_status`, `health_computed_at`, `health_computed_counts` on the board and its lanes) and records a `computed` history row when a computed value existed.
- **`health_off_track_cards`:**
    - An absolute count, not a share of the lane's open cards. Default `3`, `1` to `1000` (`400` otherwise). Changing it on an auto board recomputes at once.
    - A card is flagged when it is open (not archived, not in a Done column) and overdue, stale or blocked; it counts once whatever signals it has. A card waiting until a date is not stale or blocked for this until that date, unless an active blocking card blocks it.
    - A lane with at least 1 flagged card computes `at_risk`; with at least this many, `off_track`; otherwise `on_track`; with no open cards, `null`. This meaning is fixed from 1.3; a different rule would be a new field.
- **`computed_health_status`:** the worst of the board's lanes' effective statuses (a lane's pin, else its computed value; lanes with none are ignored). It is readable while the board's own pin (`health_status`) overrides it. `null` when auto health is off, never computed, or no lane has a status.
- **`health_computed_at`:** `null` means never computed (auto off, or the scheduled job has not run: see [scheduled jobs](../administration/scheduled-jobs.md)).
- **`health_computed_counts`:** `null` when never computed. Home does not read it for its stale and blocked counts; it uses the live [`GET /api/v1/boards/attention-counts/`](board-parents.md#get-apiv1boardsattention-counts) (1.3+), which works with auto health on or off.
- **`health_status_origin`:**
    - `manual` is this board's own pin, `computed` is auto health, `inherited` is a group (`health_status_source` names it), and `null` is no status.
    - Precedence is pin, then computed (auto on), then the nearest group. A computed value has no review cue: `health_review_due_at` is `null` while the origin is `computed`.
- **`swimlane_rollup_field`:**
    - Must be one of this board's card [number fields](board-custom-fields.md#get-apiv1boardsidcustom-fields). Each swimlane band sums its values over the lane's cards that are not in a done column, shown as `{total} open`.
    - A non-number field returns `400 Bad Request` (`swimlane_rollup_field must be a number field.`). An id that is not one of this board's fields returns the same `400` as an id that does not exist. `""`, booleans and fractions are `400` too; send `null` to clear.
    - Not accepted with a non-null value on create (a new board has no fields yet). Deleting the field sets it to `null`. Retyping the field away from number keeps the id, and clients hide the rollup until the field is a number again.
    - Sending the board's current value back unchanged (for example in an echoing `PUT` of the `GET` body) is accepted even if the field has since been retyped away from number. Naming a different non-number field is still `400`.
    - Clients compute the total from the `/full/` card values, which every member can read. Admin-only when writing.
    - On the board payloads (list, retrieve, create, update), `/full/` (read-only there) and the `board.updated` [WebSocket event](websockets.md); not on the public share-link payload. See [Swimlane rollup](../features/swimlanes.md#swimlane-rollup).
- **`class_of_service_field`:**
    - Must be one of this board's dropdown [card fields](board-custom-fields.md#get-apiv1boardsidcustom-fields). Each column can then limit how many cards of a class it holds: see [Class limits](board-columns.md#class-limits-since-13).
    - A card has no class field of its own. Its class is its value for this field in `custom_field_values`. `priority` is separate and does not change.
    - A field of another type returns `400 Bad Request` (`class_of_service_field must be a dropdown field.`). An id that is not one of this board's fields returns the same `400` as an id that does not exist. `""`, booleans and fractions are `400` too; send `null` to clear.
    - Not accepted with a non-null value on create (a new board has no fields yet). Deleting the field sets it to `null`. Sending the current value back unchanged is accepted even if the field has since been retyped.
    - Naming another field makes the limits written for the previous one inactive. Naming the previous one again restores them.
    - Admin-only when writing, and every change is recorded in `BoardSettingChange`. On the board payloads and `/full/` (read-only there) and the `board.updated` [WebSocket event](websockets.md); not on the public share-link payload.
- **`commitment_column_uid`:**
    - The `uid` of a column of this board that is not a done column, where [cycle time and age](../features/flow-metrics.md#flow-metric-definitions) start. `null` keeps the default definitions: the first move out of the column a card was created in.
    - A done column or another board's column returns `400 Bad Request`; send `null` to clear. Not accepted with a non-null value on create (a new board has no columns yet).
    - Sending the current value back unchanged is accepted even if that column has since been deleted or marked done; such a value reads as unset.
    - Changing it re-measures the board's history and the `definition` the [metrics endpoints](board-flow-metrics.md) return for cycle time and age. Every change is recorded in `BoardSettingChange` (since 1.3).
    - Admin-only when writing. On the board payloads and `/full/` (read-only there); not on the public share-link payload.
- **`time_zone`:**
    - An [IANA time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), for example `America/Los_Angeles`, used by [flow metrics](../features/flow-metrics.md#flow-metric-definitions). `null` means UTC.
    - It moves the throughput and cumulative-flow buckets, `from_date`/`to_date`, the cumulative-flow `date` drill-down, the [movements](board-analytics.md#get-apiv1boardsidmovements) `moved_after`/`moved_before` days and "today". Durations and the rolling `days=N` sample window are elapsed time and do not change.
    - Must be a name in the server's tz database, spelled exactly (case matters); anything else returns `400 Bad Request`. Send `null` or `""` to clear (stored as `null`). `UTC` is stored as sent and counts exactly as `null` does.
    - Changing it re-buckets the board's past; no card data changes. Admin-only when writing. On the board payloads and `/full/` (read-only there); not on the public share-link payload.
- **`cards_can_have_children`:**
    - `true` lets every card on the board get children; `false` is an ordinary board. The two-tier rule is per card, not per board (since 1.3): a card is never both a parent and a child, and a board with the setting off may still hold leftover parent cards that keep their children.
    - Readable by every board member; admin-only when writing (a non-admin `PATCH` is `403`).
    - Turning it **on** is refused with `400` (keyed `cards_can_have_children`), here and in the Django admin, while cards on this board are children of cards on another board, and while another board names this one as its `default_child_board`.
    - Turning it **off** is never refused: cards that already have children keep them and stay parents until their last child is unlinked. Turning it off clears this board's own `default_child_board` in the same write.
    - [`GET /boards/{id}/children-setting-blockers/`](board-parents.md#children-setting-blockers-since-13) lists the reasons. On the board payloads and `/full/` (read-only there), and on the `board.updated` [WebSocket event](websockets.md) and change feed; not on the public share-link payload.
- **`parent_name_singular`:**
    - Empty (the default) means the client says "Parent". Stripped; at most 24 characters; control, format (bidi, zero-width) and surrogate characters are refused with `400`. Admin-only when writing.
    - The character and length rules are enforced on API writes and JSON import (ORM and migration writes skip them; the Django admin shows the field read-only).
    - Shown on the child side of a link (`board_parent_name_singular` on [`parent`](cards.md#parent-on-a-card)). On the board payloads and `/full/` (read-only there) and `board.updated`; not on the public share-link payload or MCP.
- **`parent_name_plural`:**
    - Same rules as `parent_name_singular`; each falls back on its own. Shown in the parent picker's helper line through `GET /boards/{id}/parent-boards/`.
    - The character and length rules are enforced on API writes and JSON import (ORM and migration writes skip them; the Django admin shows the field read-only).
- **`default_child_board`:**
    - The child card goes in that board's first column and first lane; `null` asks each time. It is a preference, not a link: setting, changing or clearing it never touches an existing parent/child link, and a parent whose children are already on another board keeps them there (one child board per parent).
    - **setting** it needs board admin on both boards, this board's `cards_can_have_children` on, and a target whose `cards_can_have_children` is off, that has a swimlane, and whose first column allows card creation.
    - An unknown id, a board you cannot open or do not administer, and a board that does not qualify all get the same `400` (`{"default_child_board": ["Unknown board, or not a board you administer that can take child cards."]}`).
    - Re-sending the current value is a no-op, and **clearing** it (`null`) needs admin on this board only. Refused on `POST /boards/` (set it after creating the board). When the target board is deleted it becomes `null`.
    - Id only, never a name. On the board payloads and `/full/` (read-only there), and on `board.updated`; not on the public share-link payload. Read-only in the Django admin.
- **`card_sections`:** display only. Readable by every board member; admin-only when writing. See [Card sections](board-settings.md#card-sections-since-13).

The health fields are on every board payload: list, retrieve, create and update responses, `/full/`, [`GET /api/v1/groups/{id}/boards/`](groups.md#get-apiv1groupsidboards), `descendant-boards/` and its paged form, and the `board.created` / `board.updated` [WebSocket events](websockets.md). A list resolves every row's inherited value from one ancestor lookup for the whole page.

### `GET /api/v1/boards/{id}/full/`
Full board state: columns, swimlanes, cards, labels, members, `current_user_role`, and `capabilities`. All objects include their `uid` field.

- **`share_token`:** the board's public share UUID, returned only to `admin` and `site_admin` role members. It is `null` when no share link exists; lower roles always get `null`.
- **`share_token_expires_at`:** ISO-8601 timestamp of the share link's expiry, or `null` for no expiry. Admin-only, mirroring `share_token` visibility. Added in 1.1.
- **`capabilities`:** boolean feature flags for enterprise-registered extension points (all `false` in OSS). The keys are additive-only (never removed or renamed), and a client should treat an absent key as `false`.
- **Current `capabilities` keys:** `movement_export` (`true` when an enterprise movement-export backend is registered; gates the export UI on the movements view).

*(1.2+)* `share_link_active` is `true` when the board has a share link set and `false` when it has none, for `admin` and `site_admin` role members; lower roles get `null`. Use this field to tell whether a link exists.

- A link past its `share_token_expires_at` still reads `true` until it is rotated or revoked (its public page answers `410 Gone`).
- A link with no recorded enabler reads `false`, and `share_token` and `share_token_expires_at` read `null`, since such a link does not resolve; turning sharing on issues a new link. That means a link enabled before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier).

!!! warning "Deprecated: `share_token` on board reads"
    `share_token` in this response is **deprecated since 1.2** and will be removed in 2.0, together with the stored token. Until then it keeps its name, type and admin-only visibility and is still populated for a link that can resolve, so existing clients keep working (a link with no recorded enabler reads `null`, as described above).

    New clients should read the token only from the [`POST /api/v1/boards/{id}/share/`](board-members.md#post-apiv1boardsidshare) response, which returns it when a link is created or rotated. Show it to the admin then, and use `share_link_active` to tell whether a link is set.

    The Visiban web app works this way from 1.2: it shows the link once, right after it is created, and offers **Rotate link** for a link created earlier.

*(1.3+)* The payload carries [`card_sections`](board-settings.md#card-sections-since-13), with all eight keys, for every board role. It is read-only here; write it with `PATCH /api/v1/boards/{id}/`. Cards in the payload keep every value whether or not its section is shown.

`cards` lists active cards only. Since 1.2, the payload also carries `archived_card_count` (integer) — the number of archived cards that `cards` omits but that a board delete would remove.

Since 1.2, each card in the payload also carries `external_ref` (`{ provider, ref, url }` or `null`) — see [External ref](cards.md#external-ref-since-12).

Since 1.2, also includes `custom_field_definitions` (the board's card custom field schema) and `swimlane_custom_field_definitions` (the board's [swimlane custom field](board-swimlanes.md#swimlane-custom-fields-since-12) schema) — both read-only lists, available to every board role. Definition schemas disclose nothing a board reader does not already have; which of a swimlane's *values* a given role may read is decided per-definition by `is_admin_only`, not by this field.

*(1.3+)* `cards_can_have_children_blocked` (boolean) is `true` when [turning `cards_can_have_children` on](#get-apiv1boardsid) would be refused right now.

- It does not say why. A board admin reads the reasons from [`children-setting-blockers`](board-parents.md#children-setting-blockers-since-13).
- It is `false` while `cards_can_have_children` is on.
- Only `/full/` carries it, and no event does. A client that needs the current value reads `/full/` again.

*(1.3+)* `event_cursor` (integer or `null`) is this snapshot's position on the board's [change feed](events.md), for the caller's role.

- Pass it as `after` to [`GET /api/v1/boards/{id}/events/`](board-health-events.md#get-apiv1boardsidevents) to receive everything committed after the snapshot, including what was committed before your WebSocket joined. `0` is a valid cursor.
- `null` means no position could be proved safe, usually because a write to the board was still committing (two readers probing at the same instant can also cause it): fetch `/full/` again after a short delay.
- While a write is in flight, every `/full/` probes up to 3 times, 20 ms apart, adding up to 2 queries and about 40 ms.

**`members` is the effective roster, not membership rows.** It lists everyone who can act on the board: direct members, members inherited from the board's group (and its ancestors), and the board owner.

- **All-content users:** for a site-admin requester (board role `site_admin`, or an instance site admin) it also lists every user with all-content access who holds no other role on the board, so they appear in @mention autocomplete and member management. For every other requester it lists the board's own members only (since 1.2). Mentioning a user with all-content access by typing their `@username` notifies them either way.
- **`id` and `role`:** only direct members have a `BoardMembership` row on the board, so for the other rows `id` is `null`. All-content rows carry `role: "site_admin"`, which is not a membership role.
- **Schema component:** in the OpenAPI schema this is the `EffectiveBoardMember` component (role enum `EffectiveBoardRoleEnum`). It is distinct from the strict `BoardMembership` component returned by `POST /api/v1/boards/{id}/members/`, whose `id` is never `null` and whose `role` never includes `site_admin`.
- **`BoardFull`:** since 1.2 the schema documents `/full/` as its own `BoardFull` component. The response body is the same as under `Board`, its earlier schema name.

**`?expand=group`:** populates `group_detail` with a `GroupBrief` object: `id`, `name`, `parent` (parent group FK ID or `null`), `parent_name` (or `null`), and `ancestors` (root-first `[{ id, name }]`). Without it, `group_detail` is `null`.

**Who can call it:** any board role, viewers included. No request body.

```bash
curl -s http://localhost:8000/api/v1/boards/1/full/ \
  -H "Authorization: Token $KEY"
```

**Response** `200 OK`

```json
{
  "id": 1, "uid": "650b5ae6864c130b", "name": "Customer onboarding", "description": "",
  "owner": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
  "group": null, "group_name": null, "group_detail": null,
  "columns": [
    {
      "id": 1, "uid": "b0fd9f3ace2c1205", "name": "Backlog", "position": 0, "color": "#6B7280",
      "wip_limit": null, "weight_limit": null, "allow_card_creation": true, "is_done": false,
      "policy": null, "sub_columns": [], "tracks": [], "entry_enforcement": null,
      "entry_requirements": [], "staleness_threshold_days": null, "never_stale": false,
      "effective_staleness_threshold_days": 7, "staleness_source": "board"
    }
  ],
  "swimlanes": [
    {
      "id": 1, "uid": "0e0f96e66bbfd481", "name": "Acme Corp", "contact_email": "", "notes": "",
      "position": 0, "color": "#6B7280", "is_collapsed": false,
      "created_at": "2026-12-23T21:52:56.403615Z", "custom_field_values": [], "wip_limit": null,
      "weight_limit": null, "limit_enforcement": null, "limit_column_ids": null,
      "custom_field_order": null,
      "health_status": null, "effective_health_status": null, "health_status_origin": null,
      "computed_health_status": null, "health_computed_at": null, "health_computed_counts": null,
      "not_applicable_field_ids": [], "default_team": [], "default_team_members": [],
      "health_status_changed_at": null, "health_status_changed_by": null,
      "health_status_note": null, "health_review_due_at": null
    }
  ],
  "cards": [
    {
      "id": 1, "uid": "6d229b9960e77ae8", "column": 1, "swimlane": 1, "title": "Fix login bug",
      "description": "", "priority": "high", "assignee": null,
      "labels": [{"id": 1, "uid": "f9ffb681e4e064bb", "name": "Bug", "color": "#EF4444"}],
      "due_date": "2027-01-15", "weight": 2, "position": 0,
      "created_by": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
      "created_at": "2026-12-23T21:52:56.514826Z", "updated_at": "2026-12-23T21:52:56.514836Z",
      "last_moved_at": "2026-12-23T21:52:56.516147Z", "last_move_is_creation": true,
      "column_entered_at": "2026-12-23T21:52:56.516147Z", "attachment_count": 0,
      "reference_count": 0, "checklist_total": 1, "checklist_done": 0,
      "checklist_open_due_dates": [], "checklist_open_assignee_ids": [], "is_stale": false,
      "archived_at": null, "version": 1, "custom_field_values": [], "dimension_plans": [],
      "dimension_states": [], "blocker_count": 0, "external_ref": null, "assigned_by": null,
      "is_blocked": false, "blocked_at": null, "blocked_reason": "", "blocked_until": null,
      "entry_override_at": null, "entry_override_reason": "", "gates_passed": 0, "parent": null,
      "planned": false, "needed_now": false, "needed_at_column": null,
      "needed_at_column_name": null, "planned_released_at": null, "needed_now_reason": null,
      "next_action": ""
    }
  ],
  "labels": [{"id": 1, "uid": "f9ffb681e4e064bb", "name": "Bug", "color": "#EF4444"}],
  "members": [
    {
      "id": 1,
      "user": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
      "role": "admin", "joined_at": "2026-12-23T21:52:56.402530Z", "is_moderator": false,
      "is_site_admin": false, "is_active": true
    }
  ],
  "custom_field_definitions": [
    {
      "id": 1, "uid": "7e18d43e64d3a69e", "name": "Array Type", "field_type": "dropdown",
      "choices": ["raid6", "raid10"], "position": 0, "show_on_card": true, "is_required": false,
      "help_text": "", "number_prefix": "", "number_suffix": "", "number_decimals": null,
      "choice_colors": {}, "number_style": "plain", "threshold_direction": "",
      "threshold_warn": null, "threshold_alert": null, "threshold_warn_days": null,
      "threshold_alert_days": null, "threshold_low_alert": null, "threshold_low_warn": null,
      "threshold_high_warn": null, "threshold_high_alert": null, "threshold_warn_date": null,
      "threshold_alert_date": null, "created_at": "2026-12-23T21:52:56.480260Z",
      "has_values": false, "is_dimension": false, "choice_resolutions": {}, "field_set": null
    }
  ],
  "swimlane_custom_field_definitions": [], "staleness_threshold_days": 7,
  "stale_warning_pct": 50, "allowed_priorities": [], "enforce_wip_limits": true,
  "enforce_wip_hard": false, "enforce_weight_limits": true, "allow_assignee_override": false,
  "export_min_role": "viewer", "card_density": "comfortable", "show_wip_at_limit": false,
  "always_show_column_rules": false, "show_row_chip_field_names": true, "lane_details_cap": 6, "per_swimlane_field_order": false,
  "created_at": "2026-12-23T21:52:56.401988Z", "updated_at": "2026-12-23T21:52:56.401994Z",
  "current_user_role": "admin", "is_starred": false, "share_token": null,
  "share_token_expires_at": null, "capabilities": {"movement_export": false},
  "archived_card_count": 0, "share_link_active": false, "event_cursor": 7, "health_status": null,
  "effective_health_status": null, "health_status_source": null,
  "health_status_changed_at": null, "health_status_changed_by": null, "health_status_note": null,
  "default_preset": null, "health_review_days": null, "health_review_due_at": null,
  "health_auto_enabled": false, "health_off_track_cards": 3, "computed_health_status": null,
  "health_computed_at": null, "health_computed_counts": null, "health_status_origin": null,
  "swimlane_rollup_field": null, "class_of_service_field": null, "commitment_column_uid": null, "time_zone": null,
  "cards_can_have_children": false, "default_child_board": null, "parent_name_singular": "",
  "parent_name_plural": "", "custom_field_sets": [],
  "card_sections": {
    "priority": true, "due_date": true, "weight": true, "checklist": true, "relations": true,
    "pull_requests": true, "dimensions": true, "child_cards": false
  },
  "weight_limits_suspended": false, "cards_can_have_children_blocked": false,
  "example_card_uids": null
}
```

This example is for a board admin, with each list cut to its first entry.

**Errors**

| Status | Cause |
|---|---|
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | The token lacks the `read` scope. |
| `404 Not Found` | The board does not exist or you have no access to it. |

### `POST /api/v1/boards/{id}/star/`
Star (favorite) a board. Takes no body. Returns `200 OK` with the updated board object, whether or not it was already starred.

**Permissions:** requires authentication and board access (any role). Sends `board.star_changed` to the requesting user's own WebSocket sessions only.

### `DELETE /api/v1/boards/{id}/star/`
Unstar a board. Returns `200 OK` with the updated board object (`is_starred: false`), the same as `POST`, not `204 No Content`.

Sends `board.star_changed` to the requesting user's own WebSocket sessions only.

**Permissions:** requires authentication and board access (any role).

### `GET /api/v1/boards/?starred=true`
List only boards the requesting user has starred.

<a id="example-cards"></a>

## Example cards (since 1.3)

A board created with `"example_cards": true` starts with up to three cards that teach moving, opening and archiving a card.

- **Where they go:** the first column, a middle column and the first done column (the last column when none is done). A board with two columns gets two of them in the first; a board with one column gets two cards, without the move example.
- **What they carry:** a title and a description. They have no assignee and no due date, and creating them writes no history and sends no `card.created` event, webhook or notification.
- **How to find them:** `example_card_uids` on the board lists them, on every board payload, `/full/` and `board.updated`. A listed card may since have been archived or deleted.

### `POST /api/v1/boards/{id}/clear-example-cards/`

Deletes the board's example cards, archived ones included, and sets `example_card_uids` to `null`, so they never come back. Takes no body.

**Response** `200 OK`

```json
{
  "deleted_card_uids": ["9b2f4c1d7e60a835", "1c7d90be42f6a318"],
  "kept_card_uids": ["e4a06f5b38d2c971"]
}
```

**Yes, but:**

- **`kept_card_uids`:** an example someone put their own work in is kept and becomes an ordinary card. That is one with a changed title, description, assignee, date, next action, label, priority, weight or field value, or with a block, comment, attachment, checklist item, link, relation, parent or child card, or dimension plan. An edit that was later undone still counts. Moving, opening, archiving or restoring an example does not keep it.
- **Nothing to clear:** both lists are empty, and nothing is written or broadcast. Calling it again is safe.
- **Left out of both lists:** an example that was already deleted, or that is now on another board.
- **History:** the movements and activity of a deleted example stay, as for any deleted card.

**Permissions:** board admin. A token needs the `write` scope. Sends `card.deleted` for each deleted card, then one `board.updated`.

**Errors**

| Status | Cause |
|---|---|
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | You are not an admin of the board, or the token lacks the `write` scope. |
| `404 Not Found` | The board does not exist or you have no access to it. |

## Sample boards

> **Added in 1.2**

Read-only endpoints behind the sample gallery on the Import Board screen: **Set up for a job** lists the samples with a `recipe`, and **Other samples** the rest. They need the same access as importing (authentication, no pending password or username change) and, for a personal access token, the `read` scope. All of them set `Cache-Control: private, max-age=3600`.

The files ship in the backend image, so a sample always matches the same release's importer. To use one, fetch it and post it to [`POST /api/v1/boards/import/`](board-import.md#post-apiv1boardsimport) like any other export file; group access and the import rate limit are enforced there.

### `GET /api/v1/boards/samples/`
List the sample boards in gallery order.

```json
[
  {
    "id": "sales_overlay",
    "title": "Sales Territory (Overlay)",
    "description": "See which accounts have coverage gaps under an enterprise overlay sales model.",
    "swimlane_theme": "account",
    "card_count": 131,
    "includes": ["labels", "checklists", "comments", "history"],
    "order": 2,
    "schema_version": 2,
    "date_anchor": "2026-03-15",
    "child_sample_id": "deal_support",
    "recipe": null
  }
]
```

| Field | Description |
|---|---|
| `id` | Stable identifier, `[a-z0-9_]+`. Never renamed; use it for `GET /boards/samples/{id}/`. |
| `title` | Display name. An import without a `name` is titled `Imported: <title>`. |
| `description` | One line on what the board is for. |
| `swimlane_theme` | What a swimlane stands for on this board, e.g. `account`, `region`. |
| `card_count` | Active cards. Archived cards in the file are not counted. |
| `includes` | Any of `labels`, `checklists`, `comments`, `history`, derived from the file's contents. |
| `order` | Gallery order. Unique; the list is sorted by it. |
| `schema_version` | The export schema version of the file. |
| `date_anchor` | The day the board's dates are measured from |
| `child_sample_id` | *(1.3+)* The sample whose board holds this board's child cards, or `null`. When it is set, [`GET /boards/samples/{id}/bundle/`](#get-apiv1boardssamplesidbundle) returns the two boards linked. |
| `recipe` | *(1.3+)* Set when the sample is a [ready setup for one job](../getting-started/sample-boards.md#recipes), or `null`. An object with `job` (string), `uses` and `leaves_out` (lists of strings: what the setup uses and what it deliberately leaves out). |

**Yes, but:**

- **`date_anchor`:**
    - The sample file carries the same value as a top-level `date_anchor`, so importing the file with no options already dates the board around today (see [Date shifting](board-import.md#date-shifting)).
    - Sending it as the import option [`shift_dates_from`](board-import.md#import-options) does the same explicitly.

### `GET /api/v1/boards/samples/{id}/`
Return one sample as the raw Visiban JSON export (`Content-Type: application/json`), with a strong `ETag`. Send it back in `If-None-Match` to get `304 Not Modified` with no body.

The bundled nginx (Compose and the Helm frontend) gzips `application/json` for clients that send `Accept-Encoding: gzip`, so a fetch is roughly 10-140 KB on the wire against 0.1-2 MB raw. A deployment behind a different proxy gets the raw size unless that proxy compresses.

| Status | When |
|---|---|
| `401 Unauthorized` | Not authenticated. |
| `403 Forbidden` | The account has a pending password or username change, or the token lacks the `read` scope. |
| `404 Not Found` | `id` is not in the shipped manifest. |

The file holds one board and no links to other boards, so it imports the same way whether or not the sample has a child board.

### `GET /api/v1/boards/samples/{id}/bundle/`

*(1.3+)* Return a sample together with its child board, as one [group export](group-export-import.md) (`Content-Type: application/json`), with a strong `ETag` and the same `304 Not Modified` behavior as above. Post it to [`POST /api/v1/groups/import/`](group-export-import.md#group-import) to create a new group with both boards and their cards linked.

`boards[0]` is the sample itself and `boards[1]` its child board. Each is the file from `GET /boards/samples/{id}/`, plus the history entries about the links. The file also carries the links and makes `boards[1]` the default child board of `boards[0]`.

A pair is 0.7-2.2 MB raw. The responses are those of `GET /boards/samples/{id}/`, with one more reason for a `404`:

| Status | When |
|---|---|
| `404 Not Found` | `id` is not in the shipped manifest, or its `child_sample_id` is `null`. |

---

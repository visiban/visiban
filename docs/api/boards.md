# Create and manage boards over the API

Create a board with `POST /api/v1/boards/` and a `name`; it answers `201`. Every other call here hangs off the returned board id.

```bash
curl -X POST -H "Authorization: Token $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Sales Pipeline"}' http://localhost:8000/api/v1/boards/
```

Omit `template` for the `simple_kanban` layout; omit `swimlane_name` for no swimlane. List boards with `GET /api/v1/boards/`.

**Go deeper:** [Boards](#boards), [Templates](#templates), [Export & Import](#export-import), [Members](#members), [Board invites](#board-invites), [Board sharing](#board-sharing), [Columns](#columns), [Swimlanes](#swimlanes), [Labels](#labels), [Custom fields](#custom-fields-since-12), [Children mode](#children-mode-since-13), [Public share endpoint](#public-share-endpoint).

**Why it matters:** columns, swimlanes, labels, membership, and sharing all enforce board roles, so check the role a call needs before you script it.

**The big picture:** everything you do with a board short of the cards inside it (see [Cards API](cards.md)).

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
| `card_sections` | | [Card section switches](#card-sections-since-13) *(1.3+)* |

**Yes, but:**

- **`template`:**
    - See `GET /api/v1/boards/templates/` for available slugs.
    - Omit it (or send `""`/`null`) for the default.
    - A non-blank slug that matches no active template returns `400` (see **Errors**).
- **`swimlane_name`:**
    - Omit it (or send blank) and the board gets **no** swimlane; no template supplies a default.
    - By contrast, [`POST /groups/{id}/boards/`](groups.md#boards), defaults an omitted value to `"General"`.
- **`group`:**
    - Since 1.2 the caller must be an admin of the group or of one of its ancestor groups (or a site admin with all-content access), the same rule as [`POST /groups/{id}/boards/`](groups.md#boards).
    - `null` or omitted creates a personal board.
- **`card_sections`:** any subset of the eight keys is accepted; the rest are `true`.

Since 1.2, a non-string `swimlane_name` returns `400 Bad Request` with the error keyed to `swimlane_name` (it returned `500` before).

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"code": "unknown_template", "detail": "Unknown board template: '...'."}` (both plain strings) | `template` was sent as a non-blank value that doesn't match an active template's slug |
| `400 Bad Request` | `{"group": ["Unknown group, or you are not an admin of it."]}` | `group` names a group that does not exist or that the caller does not administer |
| `400 Bad Request` | `{"card_sections": ["card_sections ..."]}` | *(1.3+)* `card_sections` is not an object, has an unknown key, or has a value that is not a boolean. |

**Yes, but:**

- **`unknown_template`:** this is deliberately distinct from a per-field validation error.
- **Unknown `group`:** a group that does not exist and one the caller does not administer return the same body.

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
| `weight_limits_suspended` | boolean | *(1.3+)* Read-only. `true` after the board's weight limits were [switched to card counts](#weight-limits-since-13) |
| `export_min_role` | string | Minimum role required to export this board: `"viewer"`, `"collaborator"`, `"member"` or `"admin"` (default: `"viewer"`; Added in 1.1) |
| `card_density` | string | Per-board card layout density: `"comfortable"`, `"standard"` or `"dense"`. Added in 1.1 |
| `show_wip_at_limit` | boolean | When `true`, a swimlane row's WIP line shows a calm `at limit` reading at the limit (default: `false`; Added in 1.2) |
| `always_show_column_rules` | boolean | When `true`, everyone on the board sees each column's rules all the time (default `false`; Added in 1.3) |
| `show_row_chip_field_names` | boolean | When `true` (the default), pinned swimlane field chips in a row's header band show `Field name: value` (Added in 1.2) |
| `lane_details_cap` | integer | The most swimlane fields a lane's details hold: one of `4`, `6`, `9`, `12`, `16` (default `6`; *Since 1.3*) |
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
    - *changed in 1.2.* Before 1.2, a direct member who was not the owner saw `1` on `GET /api/v1/boards/`.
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
    - A `0` stored before 1.3 still reads back as `0` and is treated as `1`; the next write must send 1 or more. Changes are listed by [`setting-changes`](#get-apiv1boardsidsetting-changes).
- **`allowed_priorities`:**
    - Marked `deprecated: true` in the OpenAPI schema. It is still accepted on write and returned unchanged, but not enforced: card create and update accept any priority regardless of this list (scaffold, see [Field Enforcement](../architecture/field-enforcement.md)).
    - It will be removed only in a future major release. Duplicate entries are silently de-duplicated (order of first occurrence is kept), and a submitted list longer than 100 entries is rejected with `400 Bad Request`.
- **`enforce_wip_limits`:** board admins (or the card's assignee, when enabled) can override with `?force=true`. Board import is not checked (by design). Create and restore are checked since 1.2.
- **`enforce_wip_hard`:** when `true`, all users are blocked. It is active regardless of `enforce_wip_limits`.

    Board import is not checked (by design). Create and restore are checked since 1.2.

- **`enforce_weight_limits`:**
    - Covers moving, creating, or restoring a card, and raising a card's `weight` with PATCH. Lowering a weight is never blocked.
    - Board admins (or the card's assignee, when enabled) can override with `?force=true`. Board import is not checked (by design). Create, restore, and PATCH are checked since 1.2.
- **`weight_limits_suspended`:**
    - The limits are kept but inactive, including on a swimlane with its own `limit_enforcement`. Also on `/full/`. Not writable.
    - Cleared by the `restore` action, and by turning `enforce_weight_limits` on with `PATCH`, which also turns the `weight` [card section](#card-sections-since-13) back on in the same write.
- **`export_min_role`:**
    - Owners and site admins always bypass. Only an admin can write it; sending any other value (including `"site_admin"` or `"owner"`) returns `400 Bad Request`. A stored value outside this set is treated as `"admin"` by the export gate.
    - Limits only the export action and its file formats. It does not restrict ordinary reads (`/cards/`, `/full/`, `/api/v1/cards/`, timeline, MCP), which follow board membership.
- **`card_density`:**
    - The default is `"comfortable"` for new boards; existing boards on upgrade are migrated to `"dense"` to preserve their pre-1.1 visual.
    - Drives how much metadata renders on the card face; see the [Card density](../features/cards.md#card-density) feature doc. Admin-only when writing; sending any other value returns `400 Bad Request`.
- **`show_wip_at_limit`:**
    - The reading shows once the row's card count exactly equals its `wip_limit`. The expanded column header ignores it, and the collapsed column strip shows a calm `=` cue at the limit.
    - Purely ambient; it does not affect move enforcement. Admin-only when writing. See the [At-limit WIP indicator](../features/board.md#at-limit-wip-indicator) feature doc.
- **`always_show_column_rules`:**
    - Column rules are entry requirements and stale thresholds. They show whatever each person's own [`show_column_rules`](authentication.md#get-apiv1authme) says.
    - Display only, because rules are in every payload either way. Admin-only when writing, and every change is audited.

        It is on `GET /boards/{id}/full/` too, and rides `board.updated`. See [below](#always_show_column_rules-since-13-3174).

- **`show_row_chip_field_names`:**
    - When `false`, the chips show the value alone. The name stays in the chip's tooltip, for screen readers, and, when the lane has more than two fields, in the row's field grid.
    - Checkbox fields always show their name, and card-face chips are unaffected. Display only.

        Admin-only when writing. See [Hiding field names on row chips](../features/swimlane-fields.md#hiding-field-names-on-row-chips).

- **`lane_details_cap`:**
    - The details are behind the band's **Details** toggle (**Show N more** on a phone). Admin-only when writing.
    - Changing it materializes the board's [band visibility](#band-visibility-since-13). Lowering it below the number of `"details"` fields is a `400` keyed `lane_details_cap`.
    - Announced with `board.updated`. It is exported and imported with the board JSON; an older export without it imports as `6`.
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
    - `false` is exactly the behavior before 1.3. Board admins write it (`403` otherwise).
    - Turning it on computes at once, in the same request. Turning it off clears every computed value (`computed_health_status`, `health_computed_at`, `health_computed_counts` on the board and its lanes) and records a `computed` history row when a computed value existed.
- **`health_off_track_cards`:**
    - An absolute count, not a share of the lane's open cards. Default `3`, `1` to `1000` (`400` otherwise). Changing it on an auto board recomputes at once.
    - A card is flagged when it is open (not archived, not in a Done column) and overdue, stale or blocked; it counts once whatever signals it has. A card waiting until a date is not stale or blocked for this until that date, unless an active blocking card blocks it.
    - A lane with at least 1 flagged card computes `at_risk`; with at least this many, `off_track`; otherwise `on_track`; with no open cards, `null`. This meaning is fixed from 1.3; a different rule would be a new field.
- **`computed_health_status`:** the worst of the board's lanes' effective statuses (a lane's pin, else its computed value; lanes with none are ignored). It is readable while the board's own pin (`health_status`) overrides it. `null` when auto health is off, never computed, or no lane has a status.
- **`health_computed_at`:** `null` means never computed (auto off, or the scheduled job has not run: see [scheduled jobs](../administration/scheduled-jobs.md)).
- **`health_computed_counts`:** `null` when never computed. Home no longer reads it for its stale and blocked counts; it uses the live [`GET /api/v1/boards/attention-counts/`](#get-apiv1boardsattention-counts) (1.3+), which works with auto health on or off.
- **`health_status_origin`:**
    - `manual` is this board's own pin, `computed` is auto health, `inherited` is a group (`health_status_source` names it), and `null` is no status.
    - Precedence is pin, then computed (auto on), then the nearest group. A computed value has no review cue: `health_review_due_at` is `null` while the origin is `computed`.
- **`swimlane_rollup_field`:**
    - Must be one of this board's card [number fields](#get-apiv1boardsidcustom-fields). Each swimlane band sums its values over the lane's cards that are not in a done column, shown as `{total} open`.
    - A non-number field returns `400 Bad Request` (`swimlane_rollup_field must be a number field.`). An id that is not one of this board's fields returns the same `400` as an id that does not exist. `""`, booleans and fractions are `400` too; send `null` to clear.
    - Not accepted with a non-null value on create (a new board has no fields yet). Deleting the field sets it to `null`. Retyping the field away from number keeps the id, and clients hide the rollup until the field is a number again.
    - Sending the board's current value back unchanged (for example in an echoing `PUT` of the `GET` body) is accepted even if the field has since been retyped away from number. Naming a different non-number field is still `400`.
    - Clients compute the total from the `/full/` card values, which every member can read. Admin-only when writing.
    - On the board payloads (list, retrieve, create, update), `/full/` (read-only there) and the `board.updated` [WebSocket event](websockets.md); not on the public share-link payload. See [Swimlane rollup](../features/swimlanes.md#swimlane-rollup).
- **`commitment_column_uid`:**
    - The `uid` of a column of this board that is not a done column, where [cycle time and age](../features/flow-metrics.md#flow-metric-definitions) start. `null` keeps the default definitions: the first move out of the column a card was created in.
    - A done column or another board's column returns `400 Bad Request`; send `null` to clear. Not accepted with a non-null value on create (a new board has no columns yet).
    - Sending the current value back unchanged is accepted even if that column has since been deleted or marked done; such a value reads as unset.
    - Changing it re-measures the board's history and the `definition` the [metrics endpoints](../features/analytics.md) return for cycle time and age. Every change is recorded in `BoardSettingChange` (since 1.3).
    - Admin-only when writing. On the board payloads and `/full/` (read-only there); not on the public share-link payload.
- **`time_zone`:**
    - An [IANA time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), for example `America/Los_Angeles`, used by [flow metrics](../features/flow-metrics.md#flow-metric-definitions). `null` is the rule every board had before.
    - It moves the throughput and cumulative-flow buckets, `from_date`/`to_date`, the cumulative-flow `date` drill-down, the [movements](#get-apiv1boardsidmovements) `moved_after`/`moved_before` days and "today". Durations and the rolling `days=N` sample window are elapsed time and do not change.
    - Must be a name in the server's tz database, spelled exactly (case matters); anything else returns `400 Bad Request`. Send `null` or `""` to clear (stored as `null`). `UTC` is stored as sent and counts exactly as `null` does.
    - Changing it re-buckets the board's past; no card data changes. Admin-only when writing. On the board payloads and `/full/` (read-only there); not on the public share-link payload.
- **`cards_can_have_children`:**
    - `true` lets every card on the board get children; `false` is an ordinary board. The two-tier rule is per card, not per board (since 1.3): a card is never both a parent and a child, and a board with the setting off may still hold leftover parent cards that keep their children.
    - Readable by every board member; admin-only when writing (a non-admin `PATCH` is `403`).
    - Turning it **on** is refused with `400` (keyed `cards_can_have_children`), here and in the Django admin, while cards on this board are children of cards on another board, and while another board names this one as its `default_child_board`.
    - Turning it **off** is never refused: cards that already have children keep them and stay parents until their last child is unlinked. Turning it off clears this board's own `default_child_board` in the same write.
    - [`GET /boards/{id}/children-setting-blockers/`](#children-setting-blockers-since-13) lists the reasons. On the board payloads and `/full/` (read-only there), and on the `board.updated` [WebSocket event](websockets.md) and change feed; not on the public share-link payload.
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
- **`card_sections`:** display only. Readable by every board member; admin-only when writing. See [Card sections](#card-sections-since-13).

The health fields are on every board payload: list, retrieve, create and update responses, `/full/`, [`GET /api/v1/groups/{id}/boards/`](groups.md#get-apiv1groupsidboards), `descendant-boards/` and its paged form, and the `board.created` / `board.updated` [WebSocket events](websockets.md). A list resolves every row's inherited value from one ancestor lookup for the whole page.

### `PUT /api/v1/boards/{id}/` / `PATCH /api/v1/boards/{id}/`
Update board fields. `PUT` and `PATCH` are both accepted, and every field is optional in either.

Requires board admin. *(1.3+)* A `group` change that takes the board out of its current group also needs admin of that group (`403` otherwise); see `group` on update below. *(1.3+)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `description`, `staleness_threshold_days`, `stale_warning_pct`, `allowed_priorities`, `enforce_wip_limits`, `enforce_weight_limits`, `enforce_wip_hard`, `export_min_role`, `card_density`, `show_wip_at_limit`, `show_row_chip_field_names`, `always_show_column_rules` (1.3+), `lane_details_cap` (1.3+), `health_status` (1.3+), `health_review_days` (1.3+), `default_preset` (1.3+), `swimlane_rollup_field` (1.3+), `commitment_column_uid` (1.3+), `time_zone` (1.3+), `cards_can_have_children` (1.3+), `default_child_board` (1.3+), `parent_name_singular` (1.3+), `parent_name_plural` (1.3+), `card_sections` (1.3+, see [below](#card-sections-since-13)), `group` (see below; since 1.2, changing it to a different group also requires admin of that group). The whole request requires board admin (or site admin); no field is editable by a non-admin, so even a one-field `description` PATCH from a non-admin gets `403 Forbidden`.

*(1.3+, #2894)* Sending `enforce_weight_limits: true` on a board whose weight limits were [switched to card counts](#weight-limits-since-13) also clears `weight_limits_suspended` and turns the `weight` [card section](#card-sections-since-13) back on, in the same write, so no weight limit is enforced while Weight is hidden.

*(1.3+, #2654)* Changing `name`, `enforce_wip_limits` or `enforce_wip_hard` (and, since #3244, `staleness_threshold_days`) on a board that is a child board also sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it, so Children mode shows the new name, WIP enforcement and each column's rules line. See [WebSockets](websockets.md).

**`group` on update:** [`POST /api/v1/boards/{id}/move-group/`](#post-apiv1boardsidmove-group) is the preferred way to change it.

- **Target group:** since 1.2, setting `group` to a different group requires admin of that group or of one of its ancestor groups (or a site admin with all-content access). Otherwise, or if the group does not exist, the request returns `400` with `{"group": ["Unknown group, or you are not an admin of it."]}` and changes nothing.
- **When it is checked:** the check runs against the board's group when the update is applied. Sending the current `group` unchanged (for example in an echoing `PUT`) needs only board admin.
- **Leaving a group** *(1.3+)*: changing `group` away from the group the board is in, to `null` (a personal board) or to another group, also needs admin of the group being left (or one of its ancestors), or all-content access. Board admin alone is refused with `403`, and nothing changes.
- **Order of checks:** the target group is checked first. A request that fails both checks answers the `400` above, and the `403` applies only when the target is allowed (or `null`). Before 1.3, `null` needed only board admin.
- **Events:** since 1.2, a `group` change made this way sends the same [group-channel events](websockets.md#group-channel-since-11) as move-group: `board.deleted` to the old group and `board.created` to the new one.

#### Card sections (since 1.3)

*(#2891)* `card_sections` chooses which card sections the board uses. A response always carries all eight keys, and a key missing from the stored value reads as `true`.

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
| `dimensions` | boolean | no | Dimensions |

- **Display only.** Turning a section off hides it. It never deletes, refuses or rewrites a card value: the card API keeps returning and accepting every value, and export carries them.
- **Permission.** Every board member can read it. Only board admins (or site admins) can write it; anyone else gets `403 Forbidden`.
- **Writes.** `PATCH` and `PUT` accept any subset of the keys and merge it over the stored map, so keys you do not send keep their values. Omitting `card_sections` changes nothing.
- **`child_cards`.** It mirrors `cards_can_have_children`: it is always equal to it, never stored, and derived on read.
    - A write may send it only with that value.
    - A write whose `child_cards` equals the board's `cards_can_have_children` after the request (including a `cards_can_have_children` change in the same body) is accepted and ignored, so you can send back the map you read.
    - A different value is `400`; change `cards_can_have_children` instead.
- **Delivery.** It is on the board payloads, on `/full/` (read-only there) and on the `board.updated` [WebSocket event](websockets.md). It is not on the public share-link payload.
- **Audit.** Each switch that changes is recorded as a [board setting change](#allow_assignee_override-since-13-1923) named `card_sections.<key>`. There is no `card_sections.child_cards` row; a change to `cards_can_have_children` is its own setting.
- **Dimensions and entry requirements.** While `dimensions` is off, the [entry requirements](#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923) save refuses a new `satisfied` requirement (see that endpoint), and turning `dimensions` off is refused while one exists (below).
- **Dimensions and stage tracks.** While `dimensions` is off, the stage save (`PUT /api/v1/boards/{id}/columns/{col_id}/stage/`) refuses a track the stage does not already have with `400` `{"tracks": ["Dimensions is off on this board, so a stage can't track a dimension. Turn Dimensions on in Board settings, Cards first."]}` and saves nothing.
    - Reordering or removing the tracks it already has is allowed.
    - Turning `dimensions` off is refused while any stage on the board has a track (below).
    - Both checks read the switch under the board row lock.
    - A board created with `dimensions` off from a template whose stages track dimensions is created with `dimensions` on.

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"card_sections": ["card_sections ..."]}` | The value is not an object, has an unknown key, or has a value that is not a JSON boolean (`"true"`, `1` and `null` are refused). |
| `400 Bad Request` | `{"card_sections": ["child_cards mirrors cards_can_have_children and cannot be set here. Change cards_can_have_children (Board settings, Child cards) instead."]}` | `child_cards` is sent with a value that differs from the board's `cards_can_have_children` after the request |
| `400 Bad Request` | `{"card_sections": ["Dimensions cannot be turned off while an entry requirement on this board needs a dimension to be done. Change the entry requirements in Rules & limits first."]}` | The request turns `dimensions` off while a column on the board has an [entry requirement](#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923) with operator `satisfied` |
| `400 Bad Request` | `{"card_sections": ["Dimensions cannot be turned off while a stage on this board tracks a dimension. Remove the stage tracks in the stage settings first."]}` | The request turns `dimensions` off while a column on the board has a stage track |

**Yes, but:**

- **The three `child_cards` and `dimensions` errors:** nothing in the request is saved.
- **Stage-track error:** it applies when there is no `satisfied` entry requirement, which is reported first.

### `DELETE /api/v1/boards/{id}/`
Delete a board. Requires the board owner or a user with `can_access_all_content` (the `site_admin` role).

A board admin who is not the owner gets `403 Forbidden`; see the [role matrix](../features/rbac/roles.md). Deletes every card, **including archived cards** (see `archived_card_count` above).

Since 1.2, if cards keep being created in, or moved into, the board while it is being deleted, or the cards' link peers keep changing, the delete gives up after a bounded number of internal retries and returns `409 Conflict` with `{"code": "container_changed", "detail": "Cards were added while this was being deleted. Please try again."}`. Nothing is deleted; retry the request.

**Requests that arrive during a delete:**

- A create or move that targets the board waits for the delete and then returns `404`.
- Other requests that write to the board also wait and then return `404` with nothing written: board `PATCH`/`PUT`, share link enable and revoke, move-group, column and swimlane create, update, reorder and set-collapsed, card and swimlane custom-field definition create, update and delete, label create, update and delete, saved-filter create, star and unstar, member add, role change and removal, and invite link create and send.
- A delete of a board, column or swimlane that waits behind another delete of the same object also waits and then returns `404`; the deletion event is sent once.
- A `PATCH` of a board that waits behind another write to the same board (for example a share link change or a move to a group) applies only the fields it sends. The fields it did not send keep the other request's committed values.
- While a column or swimlane is being deleted, an update of that column or swimlane waits and then returns `404`. Other column and swimlane requests wait for it and then proceed (a column reorder that still lists the deleted column returns `400`).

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

    New clients should read the token only from the [`POST /api/v1/boards/{id}/share/`](#post-apiv1boardsidshare) response, which returns it when a link is created or rotated. Show it to the admin then, and use `share_link_active` to tell whether a link is set.

    The Visiban web app works this way from 1.2: it shows the link once, right after it is created, and offers **Rotate link** for a link created earlier.

*(1.3+, #2891)* The payload carries [`card_sections`](#card-sections-since-13), with all eight keys, for every board role. It is read-only here; write it with `PATCH /api/v1/boards/{id}/`. Cards in the payload keep every value whether or not its section is shown.

`cards` lists active cards only. Since 1.2, the payload also carries `archived_card_count` (integer) — the number of archived cards that `cards` omits but that a board delete would remove (#1289).

Since 1.2, each card in the payload also carries `external_ref` (`{ provider, ref, url }` or `null`) — see [External ref](cards.md#external-ref-since-12).

Since 1.2, also includes `custom_field_definitions` (the board's card custom field schema) and `swimlane_custom_field_definitions` (the board's [swimlane custom field](#swimlane-custom-fields-since-12) schema) — both read-only lists, available to every board role. Definition schemas disclose nothing a board reader does not already have; which of a swimlane's *values* a given role may read is decided per-definition by `is_admin_only`, not by this field.

*(1.3+)* `event_cursor` (integer or `null`) is this snapshot's position on the board's [change feed](events.md), for the caller's role.

- Pass it as `after` to [`GET /api/v1/boards/{id}/events/`](#get-apiv1boardsidevents) to receive everything committed after the snapshot, including what was committed before your WebSocket joined. `0` is a valid cursor.
- `null` means no position could be proved safe, usually because a write to the board was still committing (two readers probing at the same instant can also cause it): fetch `/full/` again after a short delay.
- While a write is in flight, every `/full/` probes up to 3 times, 20 ms apart, adding up to 2 queries and about 40 ms.

**`members` is the effective roster, not membership rows.** It lists everyone who can act on the board: direct members, members inherited from the board's group (and its ancestors), and the board owner.

- **All-content users:** for a site-admin requester (board role `site_admin`, or an instance site admin) it also lists every user with all-content access who holds no other role on the board, so they appear in @mention autocomplete and member management. For every other requester it lists the board's own members only (since 1.2). Mentioning a user with all-content access by typing their `@username` notifies them either way.
- **`id` and `role`:** only direct members have a `BoardMembership` row on the board, so for the other rows `id` is `null`. All-content rows carry `role: "site_admin"`, which is not a membership role.
- **Schema component:** in the OpenAPI schema this is the `EffectiveBoardMember` component (role enum `EffectiveBoardRoleEnum`). It is distinct from the strict `BoardMembership` component returned by `POST /api/v1/boards/{id}/members/`, whose `id` is never `null` and whose `role` never includes `site_admin`.
- **`BoardFull`:** since 1.2 the schema documents `/full/` as its own `BoardFull` component; before that it was documented as `Board`. This was a schema-only correction that did not change the response body.

**`?expand=group`:** populates `group_detail` with a `GroupBrief` object: `id`, `name`, `parent` (parent group FK ID or `null`), `parent_name` (or `null`), and `ancestors` (root-first `[{ id, name }]`). Without it, `group_detail` is `null`.

### `GET /api/v1/boards/{id}/events/`
Board change feed: committed board mutations in ascending `id` order, so a consumer can resume after a dropped WebSocket instead of re-fetching `/full/`. Added in 1.2.

**Query parameters:** `after` (cursor — a feed row `id`, never a WebSocket frame's `event_id`; default `0`) and `limit` (`1`–`500`, default `100`). Both are validated, not clamped; an out-of-range or malformed value returns `400`.

**Response:** `{ "results": [{ id, event, data, actor_id, actor, created_at }, ...], "next_cursor": <int|null>, "next": <int|null>, "held_back": <bool> }`.

- `next_cursor` is the cursor for the following page (pass it as `after`), or `null` when the caller is caught up (or the page is `held_back`, below).
- `next` is a deprecated duplicate with the same value; use `next_cursor`.
- `held_back` (1.3+) is `true` when a write to the board was still committing (or, rarely, when another reader probed at the same instant): the page is empty although newer events may exist, so read again after a short delay with the same `after`.
- `actor` (since 1.2) is the acting user as a nullable nested `BoardUser` object (`id`, `username`, `display_name`, `avatar_url`), alongside the unchanged integer `actor_id`; see [Change Feed](events.md).

**Permissions:** any board role, the same gate as `/full/` and the WebSocket handshake — the feed replays events the caller could already have streamed. `is_moderator` is stripped from `member.*` payloads for roles below `admin`, exactly as the WebSocket consumer strips it — except on the row belonging to the reader themselves, which always carries the field (#1191).

**`410 Gone`:** an event after the cursor that the caller could have read has aged out of the retention window (`BOARD_EVENT_RETENTION_DAYS`, default 30 days) and been pruned. Re-sync via `/full/`, then resume with the body's `next_cursor` as `after` (1.3+).

- A cursor whose own event was pruned, with nothing the caller could have read pruned after it, is not expired (1.3+). See [When a cursor expires](events.md#errors) for the exact rule and for boards not pruned since the upgrade.
- The `detail` text's "newest event id" means a row `id` of this feed, never a WebSocket frame's `event_id`.

```json
{
  "detail": "This cursor can no longer be resumed — events after it may have been pruned by the retention window. Re-sync the board state and resume from the newest event id you see after that.",
  "code": "cursor_expired",
  "resync_url": "https://your-instance.example.com/api/v1/boards/1/full/",
  "next_cursor": 84213
}
```

See [Change Feed](events.md) for the full contract, retention, and the reconnect flow.

### `POST /api/v1/boards/{id}/health-status/`

*(1.3+)* Set or confirm the board's own health status. This is the explicit action behind the editor's **Save** and **Confirm status**: it always records a history row, even when `status` equals the current value (a *reconfirm*, which refreshes `health_status_changed_at`), and it is the only write that stores a note.

A `PATCH`/`PUT` of `health_status` (and a create, or a Django admin edit) records a row only when the value changes, with no note. Board admin only (`403 Forbidden` otherwise; `404 Not Found` for a board you cannot see).

| Field | Type | Description |
|---|---|---|
| `status` | string / null | Required: `"on_track"`, `"at_risk"` or `"off_track"`, or `null` to clear the board's own value (inherit) |
| `note` | string / null | Optional reason, at most 280 characters (`400` if longer) |

**Yes, but:**

- **`status`:** clearing when nothing is set here returns `400` (`{"status": ["Nothing set here to confirm."]}`).
- **`note`:** surrounding whitespace is trimmed, line breaks become spaces, and an empty note is stored as `null`.

**Response `200 OK`:** the board, with the same fields as a `PATCH` response. Sends `board.updated`, like any board edit.

### `POST /api/v1/boards/{id}/health-recompute/`

*(1.3+)* "Recompute now": runs the auto health computation for this board at once, the same code path as the nightly `compute_health_status` job. Takes no body.

- **Who:** board admins and site admins only (`403` for other roles); a non-member gets `404`.
- **Errors:** `409` with `{"detail": "...", "code": "health_auto_disabled"}` when `health_auto_enabled` is `false`, and `429` after 30 calls per user per hour (throttle scope `board_health_recompute`).
- **Effects:** always advances `health_computed_at`. A status change is recorded in the [health history](#get-apiv1boardsidhealth-history) as `kind: "computed"` with no user, and broadcast as `swimlane.updated` (each changed lane) and `board.updated` (board status changed), with no acting user.

`200 OK`:

```json
{"board": {"id": 1, "computed_health_status": "at_risk", "health_computed_at": "2026-11-15T02:00:04Z", "...": "..."}, "swimlanes": [{"id": 4, "computed_health_status": "at_risk", "...": "..."}]}
```

`board` is the board as `GET /boards/{id}/` returns it; `swimlanes` are the board's lanes as `GET .../swimlanes/` returns them. "Today" for overdue is the date in the instance time zone (`INSTANCE_TIMEZONE`, UTC by default; see [Instance time zone](../administration/configuration.md#instance-time-zone)), so for a team far from that zone a card can turn overdue a few hours early or late. This endpoint and its fields follow the 1.0+ API stability rules: fields may be added, never removed or retyped.

### `GET /api/v1/boards/{id}/setting-changes/`

*(1.3+; stable)* The board's audited setting changes, newest first, paginated like other lists (query params `offset` and `page_size`, default 50, max 200; response `{count, offset, page_size, results}`). `group` is required and today takes one value, `staleness`: the board default `staleness_threshold_days` and every column's staleness setting.

Any other or a missing `group` is `400` (`invalid_query_param`). Board admins and site admins only: other members get `403`, non-members `404`.

| Field | Type | Description |
|---|---|---|
| `id` | integer | Row id |
| `setting` | string | `staleness_threshold_days`, or `column:<column uid>:staleness` |
| `column_uid` | string or null | The column's uid; `null` for the board default |
| `column_name` | string or null | The column's current name; `null` for the board default or a deleted column |
| `old_value`, `new_value` | string | The value before and after the change |
| `changed_at` | datetime | When the value took effect |
| `changed_by` | object or null | `{id, username, display_name, avatar_url}`; `null` for a removed account or a system change |

**Yes, but:**

- **`old_value`, `new_value`:**
    - A board value is the number of days.
    - A column value is `""` (board default), `"14"` (custom days), `"never"` (never stale) or `"never:14"` (never stale, 14 days kept).

### `GET /api/v1/boards/{id}/health-history/`

*(1.3+, #2242)* The board's own health status changes, newest first, at most 20 per request. When `has_more` is `true`, repeat the request with `?offset=20`, `?offset=40`, and so on to reach older changes (optional; default 0). Any board role (viewer and up) may read; anyone else gets `404 Not Found`.

```json
{
  "results": [
    {"from_status": "on_track", "to_status": "at_risk", "changed_by": {"id": 3, "username": "priya", "display_name": "Priya", "avatar_url": ""}, "changed_at": "2026-11-14T10:00:00Z", "note": "vendor slipped API delivery"}
  ],
  "has_more": false
}
```

A row whose `from_status` equals `to_status` is a reconfirm. A `null` status means "nothing set here" (inherit). `changed_by` is `null` for a removed account or an automatic change.

*(1.3+)* Each row also has `kind` (`manual` for a person's set or confirm, `computed` for an auto health change, which has no user) and `reason` (why a computed change happened, e.g. `"Auto: 1 lane off track (Acme)"`; `null` on manual rows).

`has_more` is `true` when older changes exist. They are kept (they are deleted only with the board) but this endpoint does not page past the 20 most recent.

History is never imported or exported. These endpoints and fields follow the 1.0+ API stability rules: fields may be added, never removed or retyped.

### `POST /api/v1/boards/{id}/star/`
Star (favorite) a board. Takes no body. Returns `200 OK` with the updated board object, whether or not it was already starred.

**Permissions:** requires authentication and board access (any role). Sends `board.star_changed` to the requesting user's own WebSocket sessions only (#1677).

### `DELETE /api/v1/boards/{id}/star/`
Unstar a board. Returns `200 OK` with the updated board object (`is_starred: false`), the same as `POST`, not `204 No Content`.

The OpenAPI schema documented a bodiless `204` until 1.2; the endpoint has always answered `200` with the board. Sends `board.star_changed` to the requesting user's own WebSocket sessions only.

**Permissions:** requires authentication and board access (any role).

### `GET /api/v1/boards/?starred=true`
List only boards the requesting user has starred.

### `POST /api/v1/boards/{id}/move-group/`
Move board to a different group (or `null` for personal).

Since 1.2, a request body that is not a JSON object returns `400 Bad Request` (it returned `500` before). A `group_id` that is not an integer or is out of range is `404`, as before.

**Minimum role:** Board owner, board admin, or site admin.

- **Moving into a group:** since 1.2, the caller must also be an admin of the target group or of one of its ancestor groups (or a site admin with all-content access), the same rule as [`POST /api/v1/groups/{id}/boards/`](groups.md).
- **Leaving a group** *(1.3+)*: moving a board out of the group it is in, to personal (`null`) or to another group, also needs admin of the group being left (or one of its ancestors), or all-content access; otherwise `403` and nothing changes. Before 1.3, moving to personal needed only the board role above.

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
| `404 Not Found` | `{"detail": "..."}` | Target group does not exist or is not visible to the caller (both answer the same; before 1.2 a group the caller was not a member of returned `403`) |

**Yes, but:**

- **`403 Forbidden`:** *(1.3+)* also returned when the board is in a group and the caller is not an admin of that group (or one of its ancestors) and lacks all-content access, whether the target is personal or another group.

---

## Sample boards

> **Added in 1.2**

Read-only endpoints behind the **Start from a sample** gallery on the Import Board screen. They need the same access as importing (authentication, no pending password or username change) and, for a personal access token, the `read` scope. Both set `Cache-Control: private, max-age=3600`.

The files ship in the backend image, so a sample always matches the same release's importer. To use one, fetch it and post it to [`POST /api/v1/boards/import/`](#post-apiv1boardsimport) like any other export file; group access and the import rate limit are enforced there.

### `GET /api/v1/boards/samples/`
List the sample boards in gallery order.

```json
[
  {
    "id": "sales_overlay",
    "title": "Sales Overlay",
    "description": "See which accounts have coverage gaps under an enterprise overlay sales model.",
    "swimlane_theme": "account",
    "card_count": 42,
    "includes": ["labels", "checklists", "comments", "history"],
    "order": 1,
    "schema_version": 2,
    "date_anchor": "2026-03-15"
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

**Yes, but:**

- **`date_anchor`:**
    - The sample file carries the same value as a top-level `date_anchor`, so importing the file with no options already dates the board around today (see [Date shifting](#date-shifting)).
    - Sending it as the import option [`shift_dates_from`](#import-options) does the same explicitly.

### `GET /api/v1/boards/samples/{id}/`
Return one sample as the raw Visiban JSON export (`Content-Type: application/json`), with a strong `ETag`. Send it back in `If-None-Match` to get `304 Not Modified` with no body.

The bundled nginx (Compose and the Helm frontend) gzips `application/json` for clients that send `Accept-Encoding: gzip`, so a fetch is roughly 30-60 KB on the wire against 265-560 KB raw. A deployment behind a different proxy gets the raw size unless that proxy compresses.

| Status | When |
|---|---|
| `401 Unauthorized` | Not authenticated. |
| `403 Forbidden` | The account has a pending password or username change, or the token lacks the `read` scope. |
| `404 Not Found` | `id` is not in the shipped manifest. |

---

## Templates

### `GET /api/v1/boards/templates/`
List all active board templates. Requires authentication. Used by the board creation modal to populate the template picker.

This endpoint and board creation (`POST /api/v1/boards/`, `POST /api/v1/groups/{id}/boards/`) read the same `BoardTemplate` table, so a template's listed columns are exactly the columns a new board gets (#1115).

**Response**
```json
[
  {
    "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "name": "Sales Pipeline",
    "slug": "sales_pipeline",
    "description": "Track deals through your sales stages.",
    "icon": "chart-up",
    "lane_label": "Account",
    "lane_placeholder": "e.g. Acme Corp",
    "columns_json": [
      { "name": "Prospect", "color": "#6B7280", "position": 0 },
      { "name": "Qualified", "color": "#3B82F6", "position": 1 },
      { "name": "Discovery", "color": "#8B5CF6", "position": 2 },
      { "name": "Demo", "color": "#F59E0B", "position": 3 },
      { "name": "Proposal Sent", "color": "#F97316", "position": 4 },
      { "name": "Negotiation", "color": "#EF4444", "position": 5 },
      { "name": "Closed Won", "color": "#10B981", "position": 6, "is_done": true },
      { "name": "Closed Lost", "color": "#9CA3AF", "position": 7, "is_done": true }
    ],
    "sort_order": 1
  },
  ...
]
```

| Field | Description |
|---|---|
| `id` | UUID — not an integer |
| `slug` | Stable identifier (used by integrations) — snake_case, e.g. `sales_pipeline`, `simple_kanban` |
| `lane_label` | Label for the "first swimlane" step in board creation (e.g. "Account", "Project") |
| `lane_placeholder` | Placeholder text shown in the swimlane name input |
| `columns_json` | Native JSON array of column objects that will be created: `{name, color, position}` |

**Yes, but:**

- **`columns_json`:**
    - A template's terminal column(s) (e.g. "Done", "Closed Won") also carry `is_done: true`. The key is omitted (not `false`) on every other column.
    - Since 1.3 a column may also carry a [`policy`](#column-policy-since-13), applied to the new column; a malformed one is dropped rather than failing board creation.
    - Since 1.3 a column may also carry `staleness_threshold_days` and `never_stale`, with the [column rules](#column-staleness-since-13); an invalid value falls back to the default (board threshold, `false`).
    - Since 1.3 a column may also carry `sub_columns` and `tracks`, lists of names; each track becomes a [dimension](../features/dimension-fields.md#dimension-fields-13) dropdown field, shared by name across columns.
    - A template creates no cards, so it carries no card content such as [dimension plans](cards.md#dimension-plans-since-13) (see [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)).

Available templates: **Sales Pipeline**, **Customer Support**, **Customer Success**, **Simple Kanban**, **Product Roadmap**, **Project Delivery**, **Content Production**, **Hiring & Recruiting**, **Legal & Compliance**, **Infrastructure & DevOps**, **Blank Board**.

**Registering additional templates.** Any installed package (not just enterprise) can register templates, with no OSS code change or migration, via `boards.hooks.TEMPLATE_PROVIDERS` — see that module for the callable signature and conflict policy (new slugs only; the sync never overwrites an existing built-in or provider-registered row). See [`docs/architecture/open-core-boundary.md`](../architecture/open-core-boundary.md) for the OSS extension-point conventions.

### `GET /api/v1/boards/{id}/summary/`
Board health summary: per-swimlane card counts, stage distribution, and velocity. Uses a fixed number of queries regardless of board size. *Changed in 1.3* (#448): velocity and cycle time replay the history of the cards that entered a done column in the last 30 days, so the cost grows with recent completions rather than with the board's whole history (before, this was SQL aggregates only).

**Errors:** besides `404` for a board you cannot access, `503` `analytics_busy` (with `Retry-After: 10`), `503` `analytics_timeout` (no `Retry-After`) and `422` `analytics_too_large`. *Added in 1.3* (#2428). See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).

**Response shape:**

```json
{
  "swimlanes": [
    {
      "id": 1,
      "name": "Acme Corp",
      "color": "#3B82F6",
      "total_cards": 5,
      "active_cards": 3,
      "done_30d": 4,
      "avg_cycle_days": 6.5,
      "stage_distribution": { "Backlog": 2, "In Progress": 3, "Done": 0 },
      "velocity_7d": 1,
      "velocity_30d": 4,
      "blocked_cards": 1
    }
  ],
  "extension_panels": []
}
```

| Field | Type | Description |
|---|---|---|
| `id`, `name`, `color` | — | Swimlane identifier, name, and color |
| `total_cards` | integer | Total active (non-archived) cards in this swimlane |
| `active_cards` | integer | Cards in this swimlane that are not in a done column |
| `done_30d` | integer | Cards whose first entry into a done column fell in the last 30 days, archived since or not |
| `avg_cycle_days` | float\|null | Mean [cycle time](../adr/0014-flow-metric-definitions.md) in days of the cards whose first entry into a done column fell in the last 30 days; `null` if there are none |
| `stage_distribution` | object | Card count per column for this swimlane (all columns, including zero counts) |
| `velocity_7d` | integer | Cards whose first entry into a done column fell in the last 7 days, archived since or not (counts cards, not moves; *changed in 1.3*, #448) |
| `velocity_30d` | integer | The same over the last 30 days |
| `blocked_cards` | integer | Active cards in this swimlane that are blocked now, manually or by an active `blocks` relation (*Added in 1.3*) |
| `extension_panels` | array | `[]` in OSS |

**Yes, but:**

- **`avg_cycle_days`:**
    - Cards archived since are included, and the value is rounded to one decimal.
    - *changed in 1.3*: before, it started at a card's first movement of any kind, so it measured lead time, and it left out archived cards.
- **`done_30d`:**
    - It is the same value as `velocity_30d`.
    - *Changed in 1.3*: it counts cards rather than moves, and includes cards archived since.
- **`blocked_cards`:**
    - Active cards are those not archived and not in a done column, the cards `active_cards` counts.
    - Blocked means the card's [`is_blocked`](cards.md#block-and-unblock-since-13).
    - It is counted in the same grouped query as the per-column card counts behind `stage_distribution`, so it adds no query.
- **`extension_panels`:**
    - It holds panels registered through the `ANALYTICS_EXTENSIONS` hook, limited to those whose `min_role` the caller meets (see [Panel visibility by role](#panel-visibility-by-role)).
    - The web UI renders them in the Summary tab below the swimlane table.
    - See [Extension panel payload](#extension-panel-payload).

#### Extension panel payload

> **Added in 1.2** (#1770)

Each `extension_panels` entry comes from an `ANALYTICS_EXTENSIONS` callable (`boards/hooks.py`), normalized by the API encoder: tuples become lists, date, time and UUID values become strings, and `Decimal` values become numbers. The web UI renders three panel types, `stats`, `table` and (since 1.3) `series`.

The shape is a public contract: existing types only gain optional fields, and an incompatible shape gets a new `type` name. There is no version field.

| Field | Required | Rule |
|---|---|---|
| `id` | yes | String, 1-100 characters, unique per response (the first valid panel with an id wins; a later duplicate is skipped, but renders if the earlier one was malformed) |
| `title` | yes | String, 1-120 characters |
| `type` | yes, to render | `"stats"`, `"table"` or `"series"` |
| `description` | no | String, up to 500 characters |
| `data` | yes | Shape depends on `type`, below |

**Yes, but:**

- **`type`:** a panel with a missing or unknown `type` (including legacy `{id, title, data}` panels) is returned by the API but has no renderer and is skipped.

`stats` data: `{"items": [{"label": ..., "value": ..., "hint": ...}]}`

- 1-24 items; `label` is a string of 1-80 characters; `value` is a string of up to 200 characters, a finite number, or `null` (rendered as `—`); `hint` is an optional string of up to 200 characters.

`table` data: `{"columns": [{"key": ..., "label": ..., "align": ...}], "rows": [{...}]}`

- 1-12 columns; `key` is a string of 1-64 characters, unique within the panel, and not `__proto__`, `constructor` or `prototype` (a panel using one of those keys is skipped); `label` is a string of 1-80 characters; `align` is `"left"` (default) or `"right"`.
- 0-200 rows. Each row is an object keyed by column `key`; every cell is a string of up to 200 characters, a finite number, or `null`.

    A missing key renders as `null`. Zero rows renders `No data.`

`series` data (a line chart; added in 1.3, #1774): `{"labels": [...], "series": [{"label": ..., "values": [...]}]}`

- 1-60 `labels`, each a string of 1-40 characters, naming the points left to right (dates, weeks or any text). They are shared by every series.
- 1-4 `series`; each `label` is a string of 1-80 characters. `values` has exactly one entry per label, in the same order, each a finite number with an absolute value of at most 1e15, or `null` (a gap in the line, shown as `—` in the table). A `values` array of a different length skips the panel.
- The web UI draws every series in the chart hue, told apart by dash pattern and mark shape in payload order, with a legend, and a direct label at each line's last point when the chart is at least 360px wide (on narrower screens the legend alone names the series). It also gives a text summary and a Chart | Table switch, so the same numbers are available as a table. No color, dash, shape or axis setting comes from the payload.

Rendering rules:

- At most 20 panels are rendered; extras are skipped. Unknown fields are ignored at every level.
- A `null` optional field (`description`, `hint`, `align`) is treated as absent, so a Python `None` is fine; omitting the key is still preferred.
- Any other violation (wrong type, a value over a limit, `NaN` or infinity, a boolean or object cell) skips the whole panel. Panels are never truncated.

    Skipped panels log one browser console warning that names the panel id (or its index when the id is missing, empty, not a string, or over 100 characters) and the reason, never the title or data. Panels over the 20-panel cap log a single summary warning.

- The backend also validates each panel before responding: a panel that is not an object, or that contains `NaN`, infinity or a value that cannot be serialized to JSON, (including a string with a lone surrogate) is dropped by the API, with a server warning that names the callable and the exception type but never the panel contents or exception text, so a bad panel does not fail the summary response. The frontend skips any panel that still breaks the rules above.
- Panels supply text and numbers only. Every string renders as plain text: there is no HTML, Markdown, link, class, color, or style support. A URL in a string is shown as text, not as a link.

Example:

```json
{
  "id": "delivery-risk",
  "title": "Delivery risk",
  "type": "stats",
  "data": { "items": [{ "label": "Blocked cards", "value": 4, "hint": "since Monday" }] }
}
```

A `series` panel:

```json
{
  "id": "risk-trend",
  "title": "Blocked cards per week",
  "type": "series",
  "data": {
    "labels": ["Nov 3", "Nov 10", "Nov 17"],
    "series": [
      { "label": "Blocked", "values": [4, 6, 3] },
      { "label": "Forecast", "values": [null, null, 5] }
    ]
  }
}
```

#### Panel visibility by role

> **Changed in 1.2** (#1826)

The summary goes to every member who can read the board, viewers included, so each `ANALYTICS_EXTENSIONS` callable sets a `min_role` attribute naming the lowest board role that may see its panel:

```python
def delivery_risk(board, request):
    return {"id": "delivery-risk", "title": "Delivery risk", "type": "stats", "data": {...}}

delivery_risk.min_role = "viewer"
ANALYTICS_EXTENSIONS.append(delivery_risk)
```

| `min_role` | Panel is shown to |
|---|---|
| `"viewer"` | Every member who can read the board |
| `"collaborator"` | Collaborators, members, admins |
| `"member"` | Members and admins |
| `"admin"` | Board admins, including the owner |
| `"site_admin"` | Users with all-content access only |

- The summary resolves the caller's board role the way it authorizes the request (all-content access, then owner, then explicit membership, then the nearest group membership) and drops every panel above that role **before calling any panel**. A dropped panel's callable is never invoked.
- **Fail closed:** a callable with no `min_role` (or `None`) is admin-only, and so is one with an invalid value (unknown, miscased or not a string), which also logs a server warning naming the callable. Panels registered before 1.2 are therefore admin-only until their author sets `min_role`.
- A callable class can set `min_role` as a class attribute. For a bound method, set it on the function in the class body; a bound method object does not accept new attributes.
- A panel can still narrow its output by checking `request.user`, but needn't gate access itself.
- A dropped panel leaves no trace: it is absent from `extension_panels`, as if none were registered.

---

### `GET /api/v1/boards/{id}/analytics/`
Time-in-stage heatmap derived from `CardMovement` records.

**Errors:** besides `400` for a bad query parameter, `404` for a board you cannot access, `503` `analytics_busy` (with `Retry-After: 10`), `503` `analytics_timeout` (no `Retry-After`) and `422` `analytics_too_large`. *Added in 1.3*.

With a window over 90 days (`days`, or a `from_date`/`to_date` range) and no `swimlane_id`, `label_id` or `parent_id`, the movements dated inside the range are counted first, and a request whose in-range movements alone exceed `ANALYTICS_MAX_MOVEMENTS` (for example `days=365` on a board with years of busy history) is refused `422` `analytics_too_large` before its history is read. See [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large).

**Query parameters:**

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `days` | integer | `30` | Must be a positive integer (`≥ 1`, `≤ 365`) |
| `from_date` | date (`YYYY-MM-DD`) | 90 days ending at `to_date` | First day of the range, inclusive (*Added in 1.3*) |
| `to_date` | date (`YYYY-MM-DD`) | Today in the board's time zone | Last day, inclusive, in the board's time zone (*Added in 1.3*) |
| `stalled_days` | integer | each column's effective threshold | Overrides the board setting for stalled-card detection in this request only |
| `swimlane_id` | integer | none | Only cards currently in this swimlane, as on the [flow metrics](#flow-metrics) endpoints |
| `label_id` | integer | none | Only cards currently carrying this label. Combines with `swimlane_id` (both must match). |
| `parent_id` | integer | none | Only the current children of this parent card, as on the [flow metrics](#flow-metrics) endpoints (*Added in 1.3*) |
| `exclude_external_blocks` | boolean | `false` | `true` leaves blocks categorized `external` out of the blocked figures (*Added in 1.3*) |
| `limit` | integer or `all` | `all` | Caps the `swimlanes` rows, then the stalled cards, at this many (*Added in 1.3*) |

**Yes, but:**

- **`limit`, rows:** *(1.3)* it keeps the swimlanes with the most stalled cards, then the most `high`, then `warning` cells (Current and In period both count), then the most cells with data, in board order. Ties keep board order, and the response gains `swimlanes_total` (the rows before the cut).
- **`limit`, stalled cards:** it then caps the stalled cards of **the swimlanes shown, together** at this many, keeping the longest-unmoved cards. Each swimlane's list keeps its usual order and gains `stalled_cards_total` (its count before the cut).
- **`limit`, medians:** *(1.3)* it then keeps the two `*_sub_column_medians` maps on at most 100 of the rows shown, the rows this cut ranks first, and empties them (`{}`, the keys stay) on the rest, so a gated board's response stays under 1 MiB at `limit=300` on 1,000 swimlanes.
- **`limit`, added fields:** with `limit` the response also gains `sampled` (`true` when any cut dropped something), `sub_column_medians_truncated` and `sub_column_medians_row_limit`. Without it, or with `all`, the response is unchanged.
- **`limit`, unchanged values:** a kept row is exactly the row the uncapped response has (besides `stalled_cards`, and besides its two sub-column median maps, which are `{}` past `sub_column_medians_row_limit`). `board_medians` and `blocked` are computed from every swimlane.
- **`from_date`:**
    - The day is read in the board's [`time_zone`](#boards) (UTC when it is `null`), as on the [flow metrics](#flow-metrics) endpoints.
    - Sending `from_date` or `to_date` replaces the rolling `days` window.
- **`to_date`:** a range holds at most 366 days.
- **`stalled_days`:**
    - It applies when provided, and must be a positive integer (`≥ 1`, `≤ 90`).
    - Returns `400` if non-integer, `≤ 0`, or `> 90`.
    - When given, it replaces the threshold of every column except never-stale ones.
    - Omit to use each column's effective threshold (1.3+).
- **`swimlane_id`:** it narrows the dwell, velocity, stalled-card and `blocked` sections together; `swimlanes` lists only that swimlane.
- **`exclude_external_blocks`:**
    - The blocked figures are blocked time, blocked reasons, `blocked_share`, wip-age `blocked_days` and the `blocked` reason of `attention`.
    - Uncategorized and `internal` blocks still count.
    - Age and cycle time are unchanged.
    - Accepts `true`/`false`; any other value is `400` with `code: invalid_query_param`.
- **`limit`:** see [Capped lists](#flow-metric-limit).
- **`days`:**
    - Returns `400` if non-integer, `≤ 0`, or `> 365`. An empty `days=` counts as absent (`30`), as on the [flow metrics](#flow-metrics) endpoints (*changed in 1.3*: it returned `400`).
    - The default stays `30` here while `metrics/*` default to `90`, so existing callers' numbers do not move; send `days` explicitly to compare the two. Cannot be combined with `from_date` or `to_date`.
- **`parent_id`:**
    - So the Analytics page's **How work flows** Table view and **Export CSV** follow its Parent filter. It combines with the other two.
    - Any id that is not a parent of this board's cards that you can open (missing, on a board you cannot open, not a parent, or a parent whose children are on another board) returns the one `400` `parent_id: Not a parent on this board.`, which never echoes the id.

A `swimlane_id` or `label_id` that is not on this board, including one that belongs to another board, returns the same `400` as one that does not exist. A `parent_id` that is not a parent you can filter by gets the [parent filter](#flow-metric-parent-filter)'s one fixed `400`. Without any of the three parameters the filtering is unchanged.

Before 1.3 a `parent_id` sent here was ignored like any unknown parameter. Since 1.3 (#2754) it narrows the response, validated by the same check as on `metrics/*`.

Before 1.3 `from_date` and `to_date` were ignored on this endpoint too, like any unknown parameter. Since 1.3 (#3105) they set the window, and a non-empty `days` sent together with `from_date` or `to_date` returns `400` where it used to return `200`.

**Date range** (`from_date`, `to_date`, *added in 1.3*). Either may be sent alone.

With a range, the window used by the period figures runs from the start of `from_date` to the end of `to_date`, or to now if that is earlier. A visit or block still open at the end of a past window is cut off there, and `deal_velocity_days` counts only cards whose most recent movement falls inside the window. Stalled cards and current dwell (`age_*`) are always as of now.

Each of these is a `400` with `code: "invalid_query_param"` and the given `detail`:

- A range sent with a non-empty `days`: `Send either days or from_date/to_date, not both.`
- `from_date` after `to_date` (after filling in a missing end): `from_date must not be after to_date.`
- More than 366 days: `The date range must not exceed 366 days.`
- A date before 1970-01-01 or after 9000-01-01: `from_date: Date is out of range.` (or `to_date: ...`)

> **Added in 1.2** (`swimlane_id`, `label_id` and `parent_id`: 1.3)

An invalid `days`, `stalled_days`, `from_date` or `to_date` returns `400 Bad Request` with `{"detail": "...", "code": "invalid_query_param"}` (before 1.2 the body had `detail` only), the API-wide shape for a bad query parameter — see [Error responses](index.md#error-responses).

**Response shape:**

```json
{
  "days": 30,
  "columns": ["Backlog", "In Progress", "Done"],
  "done_columns": ["Done"],
  "board_medians": { "Backlog": 2.0, "In Progress": 5.5 },
  "stalled_threshold_days": 7,
  "staleness_threshold_days": 7,
  "stale_warning_pct": 75,
  "column_stale_threshold_days": { "Backlog": 14, "In Progress": 7, "Done": null },
  "threshold_changes": [
    { "column_name": "In Progress", "changed_at": "2026-12-01T09:30:00Z", "old_value": "", "new_value": "7" }
  ],
  "threshold_changes_total": 1,
  "age_excluded_incomplete_history": 2,
  "swimlanes": [
    {
      "id": 1,
      "name": "Acme Corp",
      "avg_days_per_column": { "Backlog": 1.5, "In Progress": 8.0 },
      "is_outlier": { "Backlog": false, "In Progress": true },
      "age_avg_days_per_column": { "Backlog": 2.1, "In Progress": 9.3 },
      "age_is_outlier": { "Backlog": false, "In Progress": true },
      "throughput_avg_days_per_column": { "Backlog": 1.2, "In Progress": 7.5 },
      "throughput_card_count_per_column": { "Backlog": 4, "In Progress": 2 },
      "throughput_is_outlier": { "Backlog": false, "In Progress": true },
      "age_is_warning": { "Backlog": false, "In Progress": false },
      "throughput_is_warning": { "Backlog": false, "In Progress": false },
      "age_heat_level": { "Backlog": "ok", "In Progress": "high" },
      "throughput_heat_level": { "Backlog": "ok", "In Progress": "high" },
      "throughput_wait_avg_days_per_column": { "In Progress": 3.1 },
      "age_wait_avg_days_per_column": { "In Progress": 3.8 },
      "throughput_work_avg_days_per_column": { "In Progress": 4.4 },
      "age_work_avg_days_per_column": { "In Progress": 5.5 },
      "throughput_sub_column_medians": { "In Progress": { "9f2c4a1b7d3e5f60": { "median_days": 4.1, "sample_size": 7 } } },
      "age_sub_column_medians": { "In Progress": { "9f2c4a1b7d3e5f60": { "median_days": null, "sample_size": 3 } } },
      "deal_velocity_days": 12.3,
      "stalled_cards": [
        { "id": 42, "uid": "3a9f1c2d7e4b8a05", "title": "Fix login bug", "days_since_move": 14, "days_since_move_exact": 14.6, "column_age_days": 12.3 }
      ]
    }
  ],
  "sub_columns": { "In Progress": [{ "sub_column_uid": "9f2c4a1b7d3e5f60", "name": "Doing", "is_wait": false }, { "sub_column_uid": "1c7e0b4a9d2f8a35", "name": "Ready", "is_wait": true }] },
  "blocked": {
    "total": { "days": 3.5, "seconds": 302400, "blocks": 2 },
    "days_per_column": { "Backlog": 0.0, "In Progress": 3.5, "Done": 0.0 },
    "seconds_per_column": { "Backlog": 0, "In Progress": 302400, "Done": 0 },
    "blocks_per_column": { "Backlog": 0, "In Progress": 2, "Done": 0 },
    "top_reasons": [
      { "reason": "Waiting on customer", "count": 2, "total_days": 3.5, "total_seconds": 302400 }
    ],
    "reason_count": 1
  }
}
```

**Response fields:**

| Field | Type | Description |
|---|---|---|
| `days` | integer | The window used for the query, mirrored from the `days` query parameter |
| `columns` | list[str] | All column names on the board in position order, including done columns |
| `done_columns` | list[str] | Column names where `is_done=True` |
| `board_medians` | object | Median dwell time in days per active column, keyed by column name |
| `stalled_threshold_days` | integer | Effective threshold used for stalled-card detection in this response |
| `staleness_threshold_days` | integer | The board's configured staleness threshold in days |
| `stale_warning_pct` | integer | The board's warning percentage (0–100). Controls where the heatmap's Near band begins. |
| `column_stale_threshold_days` | object | Column name to its effective stale threshold in days (*Added in 1.3*) |
| `threshold_changes` | array | Staleness threshold changes inside the requested range for the board default and the columns shown (*Added in 1.3*) |
| `threshold_changes_total` | integer | How many changes there were in the range (*Added in 1.3*) |
| `age_excluded_incomplete_history` | integer | How many cards under the same filters have a current stay that Age mode (`age_*`) cannot measure (*Added in 1.3*) |
| `sub_columns` | object | Current sub-columns, keyed by column name, for each column with two or more sub-columns that is not done (*Added in 1.3*) |
| `swimlanes[].avg_days_per_column` | object | **Deprecated:** period-filtered average dwell time per active column (clamped entry) |
| `swimlanes[].is_outlier` | object | Whether `avg_days_per_column` for each active column meets or exceeds `staleness_threshold_days`. Done columns are omitted. |
| `swimlanes[].age_avg_days_per_column` | object | Current dwell of the cards **presently sitting** in each active column, averaged per column |
| `swimlanes[].age_is_outlier` | object | Whether `age_avg_days_per_column` for each active column meets or exceeds `staleness_threshold_days`. |
| `swimlanes[].throughput_avg_days_per_column` | object | Average completed dwell: visits to each active column that **closed** during the period window, at their full length |
| `swimlanes[].throughput_card_count_per_column` | object | Number of visits behind that average. `0` means no visit closed. |
| `swimlanes[].throughput_is_outlier` | object | Whether `throughput_avg_days_per_column` for each active column meets or exceeds `staleness_threshold_days`. |
| `swimlanes[].age_is_warning` | object | Whether the unrounded `age_avg_days_per_column` mean for each active column is in the warning (yellow) band (*Added in 1.3*) |
| `swimlanes[].throughput_is_warning` | object | *Added in 1.3* (#2306). The same warning-band flag for the unrounded `throughput_avg_days_per_column` mean. |
| `swimlanes[].age_heat_level` | object | The heatmap tier of each active column's unrounded `age_avg_days_per_column` mean: `"high"`, `"warning"`, `"ok"` or `null` (*Added in 1.3*) |
| `swimlanes[].throughput_heat_level` | object | *Added in 1.3* (#2331). The same tier for the unrounded `throughput_avg_days_per_column` mean. |
| `swimlanes[].throughput_wait_avg_days_per_column` | object | The mean time the period's visits spent in the stage's last sub-column, the wait time (*Added in 1.3*) |
| `swimlanes[].age_wait_avg_days_per_column` | object | The same wait mean beside `age_avg_days_per_column` (*Added in 1.3*) |
| `swimlanes[].throughput_work_avg_days_per_column` | object | *Added in 1.3*. The mean work time (every sub-column before the last) |
| `swimlanes[].age_work_avg_days_per_column` | object | The same work-time mean for current dwell (*Added in 1.3*) |
| `swimlanes[].throughput_sub_column_medians` | object | *Added in 1.3*. Column name, then `sub_column_uid`, to `{median_days, sample_size}` |
| `swimlanes[].age_sub_column_medians` | object | The same shape for current dwell (*Added in 1.3*) |
| `swimlanes[].deal_velocity_days` | number or null | Average days from a card's first movement ever to its most recent movement; `null` when there is no velocity data |
| `blocked` | object | Manual blocked time inside the window, by the column each block started in (*Added in 1.3*) |
| `blocked.total` | object | `{days, seconds, blocks}` for every block in the window, including blocks in columns that no longer exist, which no per-column entry holds. |
| `blocked.days_per_column` | object | Blocked days per column, keyed by column name, to one decimal |
| `blocked.seconds_per_column` | object | The same blocked time in whole seconds, for durations under a day. |
| `blocked.blocks_per_column` | object | Number of blocks overlapping the window per column. |
| `blocked.top_reasons` | array | Up to 10 `{reason, count, total_days, total_seconds}`, most frequent first (ties: more blocked time first) |
| `blocked.reason_count` | integer | How many distinct reasons there were before `top_reasons` was cut to 10 (*Added in 1.3*) |
| `swimlanes[].stalled_cards` | array | Cards that have been in their current column longer than that column's stale threshold |
| `swimlanes_total` | integer | The swimlane rows before `limit` cut `swimlanes` (*New in 1.3*) |
| `sampled` | boolean | `true` when a cut dropped something, `false` when everything fit (*New in 1.3*) |
| `sub_column_medians_truncated` | boolean | `true` when the sub-column medians were emptied on the swimlane rows past `sub_column_medians_row_limit` (*New in 1.3*) |
| `sub_column_medians_row_limit` | integer | How many rows keep their sub-column medians (currently `100`) (*New in 1.3*) |
| `swimlanes[].stalled_cards_total` | integer | *New in 1.3* (#2429). Only with `limit`: that swimlane's stalled cards before the cut. |

**Yes, but:**

- **`age_excluded_incomplete_history`:**
    - What cannot be measured is an open stay with missing or broken history, or a card restored from the archive outside the app with no record of it. These cards add nothing to the `age_*` maps.
    - Only cards that are not archived and not now in a done column count, so the number does not depend on `days`, `from_date` or `to_date`. A card with no recorded movement at all (imported without history) is not counted, and neither is a planned child.
    - The MCP [`aging_cards`](mcp.md#aging_cards) tool's `excluded_incomplete_history` applies the same history rules but not this current-card restriction. The two numbers can differ when a card's history disagrees with where the card is now (the tool takes no `parent_id`).
- **`days`, response field:** with `from_date`/`to_date`, it is the number of days in the range, both ends included (*1.3*).
- **`columns`:** preserved for backward compatibility; consumers that need only active columns should subtract `done_columns`.
- **`done_columns`:**
    - These columns are excluded from the dwell-time heatmap.
    - The `avg_days_per_column`, `is_outlier`, and `board_medians` dicts contain keys only for active (non-done) columns.
- **`board_medians`:**
    - Done columns are omitted.
    - It is preserved for backward compatibility; prefer `age_avg_days_per_column` for current-dwell snapshots.
- **`stalled_threshold_days`:** it equals `staleness_threshold_days` when `stalled_days` is not provided, or the supplied `stalled_days` value otherwise.
- **`staleness_threshold_days`:**
    - It is used for heatmap outlier coloring (`is_outlier`, `age_is_outlier`, `throughput_is_outlier`).
    - It always reflects the board setting regardless of any `stalled_days` override.
- **`column_stale_threshold_days`:**
    - The value is the column's own threshold, else the board's `staleness_threshold_days`; `null` for a done or never-stale column.
    - The heatmap colors each column against its entry.
- **`threshold_changes`:**
    - Listed newest first, at most 3.
    - Each is `{ "column_name", "changed_at", "old_value", "new_value" }`; `column_name` is `null` for the board default.
    - Values are encoded as in [`setting-changes`](#get-apiv1boardsidsetting-changes).
    - No actor is included: use `setting-changes` (admins) for who.
- **`threshold_changes_total`:** it lets a client show "and N more" past the 3 listed.
- **`swimlanes[].avg_days_per_column`:** kept for backward compatibility; prefer `throughput_avg_days_per_column` instead.
- **`swimlanes[].age_wait_avg_days_per_column`:**
    - It follows the same rule: visits with a gate record only.
    - `{}` on a board with no gated stage.
- **`swimlanes[].age_work_avg_days_per_column`:** it is taken over the same visits as `age_wait_avg_days_per_column`, with the same keys and `null` rule.
- **`swimlanes[].age_sub_column_medians`:** it is the time the cards in the column now have spent in each sub-column so far in this visit, sub-columns they have already left included.
- **`blocked` window:** the window is `days`, or `from_date`/`to_date`.
- **`blocked.days_per_column`:** every column (done columns included) has a key, with zeros.
- **`blocked.top_reasons`:**
    - Reasons that differ only in case or spacing are one entry, shown with the newest spelling.
    - It includes blocks in a column that no longer exists.
- **`blocked.reason_count`:**
    - It is the same as `metrics/blocked`'s `reason_count`.
    - More than `top_reasons` holds means reasons were left out.
- **`swimlanes_total`:**
    - Present only with `limit`.
    - More than `swimlanes` holds means rows were left out.
- **`sampled`:**
    - Present only with `limit`.
    - A cut may drop a swimlane row from `swimlanes`, a card from a swimlane's `stalled_cards`, or (*1.3*) the sub-column medians of a row.
- **`sub_column_medians_truncated`:**
    - Present only with `limit`.
    - The emptied maps are `throughput_sub_column_medians` and `age_sub_column_medians`, so an empty map on a row of a gated board may mean cut, not no samples.
    - Without `limit` no row is emptied.
- **`sub_column_medians_row_limit`:**
    - Present only with `limit`.
    - The rows are chosen by the same ranking as the `limit` row cut.
- **`swimlanes[].age_avg_days_per_column`:**
    - Current dwell, not age, whatever the field name says: it is measured over each card's open [visit](../adr/0014-flow-metric-definitions.md). Cards in done columns are excluded. `null` when the column has no currently-dwelling cards.
    - *changed in 1.3*: a swimlane-only move no longer resets a card's time, and a card whose column changed without a movement is left out. A restore still starts a new visit.
- **`swimlanes[].throughput_avg_days_per_column`:**
    - Cards still dwelling are excluded. `null` when no visit closed during the window.
    - *changed in 1.3*: a swimlane-only move no longer splits a visit, an archive closes one and a restore opens a new one (so the archived period is not dwell), and a visit keeps its true start however long ago it began.
- **`swimlanes[].age_is_warning`:** the warning band is at or above `stale_warning_pct` percent of `staleness_threshold_days`, and below the threshold (a threshold of 0 counts as 1 day). Always `false` when `stale_warning_pct` is `0` (the band is off) or `100` (the band is empty). Absent from older servers.
- **`swimlanes[].age_heat_level`:**
    - `"high"` when the mean divided by the threshold is at least 1, `"warning"` in the warning band, `"ok"` below it, `null` when the cell has no mean. Absent from older servers.
    - A threshold of `0` counts as 1 day for every tier, so at threshold `0` a 0.96-day mean (served as `1.0`) is `"ok"` even though `age_is_outlier` is `true`.
- **`swimlanes[].throughput_wait_avg_days_per_column`:**
    - Keyed only by stages that have sub-columns; `{}` on a board with no gated stage.
    - The mean is over visits with a gate record only, while `throughput_avg_days_per_column` counts every visit. On a board with history from before the stage had sub-columns the two cover different visits and are not a subtraction pair: the wait mean can exceed the dwell mean.
- **`swimlanes[].throughput_work_avg_days_per_column`:**
    - Covers the same visits as `throughput_wait_avg_days_per_column`, keyed by column name, only for stages that have sub-columns; `{}` on a board with no gated stage.
    - The two add up (before rounding) to the mean time of the visits with a gate record, which need not equal `throughput_avg_days_per_column`. `null` when the swimlane has no such visit in that stage.
- **`swimlanes[].throughput_sub_column_medians`:**
    - The median of the total time this swimlane's In period visits spent in that sub-column, with the same samples as `sub_columns[]` on [`metrics/dwell`](#get-apiv1boardsidmetricsdwell). A visit with no sub-column record, and one that spent no time there, is no sample.
    - `median_days` is in days to one decimal, `null` under 5 samples. A sub-column with no sample, and a column with none, has no entry, so `{}` on a board with no split column. The medians need not add up to the column's time.
- **`swimlanes[].deal_velocity_days`:**
    - The average is over this swimlane's cards whose most recent movement falls in the period (for a past date range, on or before its end too). Cards count whether or not they reached a done column.
    - A card whose only movement is its creation has not moved and is left out (*changed in 1.3*: it counted as 0.0 days).
- **`blocked`:**
    - A block counts for the part of it inside the window. An open block runs to now, or to the card's archive time while the card is archived (after a restore it runs to now again, archived period included).
    - Every end is clipped to now (and to the end of a past date range), so an imported block with future timestamps adds nothing beyond now.
    - *changed in 1.3*: a block never counts while the card is in a done column, whether or not the card was unblocked. A card reopened while still blocked counts again from the reopen, a block set in a done column counts from when the card leaves it, and a move between two done columns does not end the time in done. A block split this way is still one block in `blocks` and in each reason's `count`.
    - This is how every Analytics blocked-time figure is computed (`metrics/blocked`, `blocked_days`, the MCP tools), and the card's block record stays open.
    - An open block whose card was hard-deleted is left out. A closed block of a hard-deleted card still counts up to its unblock, although that card's movements are not in the heatmap. Relation blocks are not timed.
- **`swimlanes[].stalled_cards`:**
    - *(1.3+)* before, the list held cards not moved for longer than `stalled_threshold_days`. Each entry is `{ "id", "uid", "title", "days_since_move", "days_since_move_exact" }`.
    - `days_since_move` is whole days, floored (a card unmoved 7.9 days reads `7`). `days_since_move_exact` (*new in 1.3*) is the same span rounded to 0.1, matching the Needs attention list.
    - `column_age_days` (*new in 1.3*) is the days since the card entered its current column (or since its release, for a card released from planned, if that is later), rounded to 0.1. It is what is compared against the column's threshold.
    - A [planned child](../features/child-cards.md#planned-children) is never listed, and a released one counts from its release if that is later than its last move (*new in 1.3*).
- **`sub_columns`:**
    - They are in board order, each `{sub_column_uid, name, is_wait}` (`is_wait` marks the last).
    - `{}` on a board with no such column, and also when the request (after `swimlane_id`, `label_id` and `parent_id`) selects no card that is live outside a done column, was archived within the window or moved within it; the two `*_sub_column_medians` maps are then `{}` too.

*Changed in 1.3* (#448): columns are matched by identity, never by name. A column deleted and recreated under the same name no longer inherits the old column's visits, done flag or blocked time.

A cell is flagged as an outlier (`is_outlier: true`) when its per-swimlane average meets or exceeds the board's `staleness_threshold_days`.

- **Unrounded averages:** the comparison uses the unrounded average, so a cell served as `7.0` (6.96 days) is not an outlier against a 7-day threshold (*changed in 1.3*). The same holds for `age_is_outlier` and `throughput_is_outlier`.
- **Warning flags:** `age_is_warning` and `throughput_is_warning` compare the unrounded average too, so a cell served as `7.0` (6.96 days) is not yellow against a 7-day warning boundary (*added in 1.3*).
- **Whole tier:** the heatmap takes each cell's whole tier from `age_heat_level` / `throughput_heat_level` (*added in 1.3*), which apply the 1-day floor at a threshold of `0` (accepted by the API) to red as well, where `is_outlier` is `true` for every cell.
- **Color-coding:** the heatmap uses `staleness_threshold_days` and `stale_warning_pct` to determine the Near and Stale tiers (cells under the warning boundary are uncolored); see [Analytics — Color-coding](../features/analytics.md#color-coding).
- **Done columns:** excluded from dwell-time calculations entirely. Cards that have moved into a done column are considered complete and do not accumulate further dwell time in the heatmap.
- **Archived and active cards:** archived cards contribute their dwell time up to the archive timestamp; active cards accumulate dwell time until they move again. Cards are excluded from stalled detection once archived.

CSV export: the `Export CSV` button on the Analytics view is shown only to board admins and site admins. The browser builds the file from this response, so there is no export endpoint, the board's `export_min_role` setting does not apply, and no export-history row is written.

---

### Flow metrics

<span class="vb-version" title="Added in 1.3">1.3+</span>

`GET /api/v1/boards/{id}/metrics/cycle-time/`, `.../throughput/`, `.../cumulative-flow/`, `.../wip-age/`, `.../dwell/`, `.../blocked/`, `.../attention/` and [`.../swimlanes/`](#get-apiv1boardsidmetricsswimlanes) and `.../overview/` (nine endpoints, plus the [parent list](#get-apiv1boardsidmetricsparents) behind the `parent_id` filter) return flow numbers for the [Analytics](../features/analytics.md#flow-metrics) tab, for any board member, viewers included. Every number follows the [flow metric definitions](../adr/0014-flow-metric-definitions.md), and each response quotes its definition in `definition`. The swimlane comparison's own numbers (blocked share, the rolling median, status and trend) are defined in [Swimlane comparison](../adr/0014-flow-metric-definitions.md#swimlane-comparison-2266).

**Query parameters** (`days`, `from_date`, `to_date`, `label_id` and `parent_id` on all nine; `swimlane_id` on all but `swimlanes`):

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `days` | integer | `90` | Rolling range, `1`-`365`. Cannot be combined with `from_date` or `to_date`. |
| `from_date` | date | 90 days ending at `to_date` | First day of the range, inclusive, in the board's [`time_zone`](#boards) (UTC when it is `null`). |
| `to_date` | date | Today in the board's time zone | Last day, inclusive, in the board's time zone |
| `swimlane_id` | integer | none | Cards now in this swimlane of this board. |
| `label_id` | integer | none | Cards now carrying this label of this board. |
| `parent_id` | integer | none | Only cards whose current parent is this card (*Added in 1.3*) |
| `group_by` | `swimlane`, `label`, `custom_field` or `parent` (`parent` *added in 1.3*) | none | Break the numbers down (see [Breakdowns](#flow-metric-breakdowns)) |
| `group_by_field_id` | integer | none | A dropdown or checkbox custom field of this board |
| `exclude_external_blocks` | boolean | `false` | `true` leaves blocks categorized `external` out of the blocked figures (*Added in 1.3*) |
| `limit` | integer or `all` | `all` | Cap each per-card list at this many entries, `1` or more (*Added in 1.3*) |

**Yes, but:**

- **`to_date`:** a range holds at most 366 days.
- **`parent_id`:**
    - It must be a parent of this board's cards, on a board you can open (see the [parent list](#get-apiv1boardsidmetricsparents)); see [the parent filter](#flow-metric-parent-filter).
    - It combines with the other filters (all must match).
- **`group_by`:** it applies on cycle-time, throughput, wip-age, dwell and overview, and is ignored elsewhere.
- **`group_by_field_id`:**
    - On cycle-time, throughput, wip-age, dwell and overview it names a card field, is required with `group_by=custom_field` and is refused with any other `group_by`.
    - On `metrics/swimlanes` it names a swimlane field and is honored on its own, with no `group_by`.
    - It is ignored on the other endpoints.
- **`exclude_external_blocks`:**
    - The blocked figures are blocked time, blocked reasons, `blocked_share`, wip-age `blocked_days` and the `blocked` reason of `attention`.
    - Uncategorized and `internal` blocks still count.
    - Age and cycle time are unchanged.
    - Accepts `true`/`false`; any other value is `400` with `code: invalid_query_param`.
- **`limit`:**
    - It applies on cycle-time, throughput, wip-age, attention, overview and, *since 1.3*, the [cumulative-flow `date` drill-down](#flow-metric-day-cards).
    - It is ignored elsewhere, whatever its value.
    - See [Capped lists](#flow-metric-limit).

A bad value, or a swimlane or label that is not on this board, returns `400` with `{"detail": "...", "code": "invalid_query_param"}`. A `group_by_field_id` that does not exist, is on another board, or is not a dropdown or checkbox field of the right kind (card field, or swimlane field on `metrics/swimlanes`) gets one and the same `400` (`group_by_field_id: Not a dropdown or checkbox card field on this board.`, or `... swimlane field ...` on `metrics/swimlanes`), so the answer says nothing about the field. A board you cannot access returns `404`.

<a id="flow-metric-parent-filter"></a>
**Parent filter** (`parent_id`, *added in 1.3*, #2754). A `parent_id` that is a positive integer but not a parent you can filter by always returns one fixed `400`, whether the card does not exist, is on a board you cannot open, is not a parent, or is a parent only of another board's cards. The id is never echoed:

```json
{ "detail": "parent_id: Not a parent on this board.", "code": "invalid_query_param" }
```

A non-integer, or a value below `1`, is also a `400` with `code: "invalid_query_param"`. A parent you can open, archived ones included, with no matching cards in the range returns `200` with empty results. This differs from [`movements/`](#get-apiv1boardsidmovements), whose `parent_id` returns an empty page instead.

**Analytics limits** (*added in 1.3*). These nine endpoints, [`summary`](#get-apiv1boardsidsummary) and [`analytics`](#get-apiv1boardsidanalytics) can also return:

- `503` `analytics_busy` (with `Retry-After: 10`) when no analytics slot comes free in time;
- `503` `analytics_timeout` (no `Retry-After`) when an admitted request runs past `ANALYTICS_MAX_SECONDS`;
- `422` `analytics_too_large` when the request needs more of the board's movement history than one request may hold (`ANALYTICS_MAX_MOVEMENTS`).

On `cumulative-flow` and `overview` the cards that rest outside the range are read one at a time and count against a fixed ceiling of four times that setting instead, so an old board's standard range is not refused for its age. The `date` drill-down reads every card of the board whatever the range, and counts each card's few deciding rows against that same ceiling, so a shorter range does not help there.

All three bodies are constant; see [Analytics refusals](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large). These codes and settings follow the 1.0+ compatibility rules.

<a id="flow-metric-limit"></a>
**Capped lists** (`limit`, *added in 1.3*). A per-card list grows with the board: on a board with 12,000 cards in flight, `wip-age` alone is several megabytes. `limit` is an optional cap on each per-card list.

- **Taken by:** `cycle-time`, `throughput`, `wip-age`, `attention`, `overview`, [`analytics`](#get-apiv1boardsidanalytics) and, with `date` only (*added in 1.3*), [`cumulative-flow`](#flow-metric-day-cards).
- **Value:** a positive integer, or `all` for no cap. **Without `limit`, or with `limit=all`, every response is exactly what it was before this parameter existed**, so an existing API or MCP client sees no change.
- **Empty:** an empty `limit=` counts as absent and returns the uncapped response too, except on the cumulative-flow `date` drill-down, which refuses it.
- **Anything else:** `400` (`code: invalid_query_param`, `limit: Must be a positive integer or "all".`).

Every number a response states (`sample_size`, `percentiles`, `cycle_time_percentiles`, `wip_count`, `count`, `total`, `median`, the grouping aggregates) is still computed from the whole set. Only the lists shrink, and on `analytics` the two sub-column median maps of the rows past `sub_column_medians_row_limit`, which are emptied (`{}`):

| Endpoint | What `limit` cuts | Added with `limit` |
|---|---|---|
| `cycle-time` | `samples`, downsampled | `samples_total`, `sampled` |
| `wip-age` | `samples`, downsampled the same way: the oldest are always kept | `samples_total`, `past_p85_count` (samples older than the cycle-time p85, strict `>`), each column's `sample_count` and `past_p85_count`, `sampled` |
| `throughput` | each period's `card_uids` (and `by_group[].card_uids`) to the first `limit`; `count` is never cut | `sampled` |
| `attention` | `items` to the first `limit`, in their usual order: cards in progress first, oldest first, then the rest by days without movement, so a card not in progress is cut before any card in progress | `items_total`, `sampled` |
| `overview` | each section as its own endpoint does, with extra cuts under an integer `limit` | as above, per section |
| [`cumulative-flow` with `date`](#flow-metric-day-cards) (#2779) | each `columns[]` entry's `card_uids` to the first `limit` | each entry's `card_uids_total`, `sampled` |
| [`analytics`](#get-apiv1boardsidanalytics) | the `swimlanes` rows to `limit`, then the shown rows' `stalled_cards`, then the two `*_sub_column_medians` maps | `swimlanes_total`, each row's `stalled_cards_total`, `sampled`, `sub_column_medians_truncated`, `sub_column_medians_row_limit` |

**Yes, but:**

- **`overview`, WIP samples:** when an integer `limit` is sent, `wip_age.samples` is cut to at most 170 (*changed in 1.3*: with the per-card split a full list of 300 would pass 1 MiB on the test fixture), so with more samples than that `limit=300` returns at most 170 and `sampled: true`.
- **`overview`, card lists:** with an integer `limit`, the four card lists (`wip_age.samples`, `cycle_time.samples` with `cycle_time.lead_time.samples`, each `throughput` period's `card_uids` and `by_group[].card_uids`, and `attention.items`) are cut further, each to a byte budget, so the whole response stays under 1 MiB, except a board whose columns alone fill it; see the size budget.
- **`overview`, flow days:** *changed in 1.3*: `cumulative_flow.days` is thinned too, see the size budget below.
- **`overview`, no cap:** without `limit`, or with `limit=all`, nothing is cut. Use each section's own endpoint for more.
- **`cycle-time`:**
    - The `limit / 4` longest cycle times are always kept, the rest an even spread over the others in their usual order (by completion).
    - The same cut applies to `lead_time.samples`, with `lead_time.samples_total` and `lead_time.sampled`.
    - Top-level `sampled` and `samples_total` describe `samples` only; `lead_time.sampled` describes the lead list (*1.3*).
- **`analytics`:**
    - The most stalled and hottest `swimlanes` rows are kept, in board order.
    - The `stalled_cards` cap is across the shown rows together, and the longest-unmoved are kept.
    - The medians maps are emptied (`{}`) on the shown rows past the first 100 the cut ranks.

`sampled` is `true` when a list was actually cut (by `limit`, or on `overview` also by its [size budget](#flow-metric-overview-budget), *1.3*), `false` when it fit. `cards` names exactly the cards the cut lists still name, `throughput`'s `by_group[].card_uids` included.

Downsampling is deterministic: the same board and query give the same samples. The Analytics page sends `limit=300`, its day drawer included. `dwell`, `swimlanes`, `blocked` and `cumulative-flow` without `date` have no per-card list to cap and ignore `limit` like any unknown parameter, whatever its value.

Response sizes quoted for `limit` are raw JSON bytes. The shipped nginx and Helm frontend configurations gzip `application/json`, so a browser behind them receives much less; daphne itself and the development Vite proxy do not compress, so a development or direct-to-backend client receives the raw size.

<a id="flow-metric-breakdowns"></a>
**Breakdowns** (`group_by`). The new parameters follow the 1.0+ compatibility rules.

Without `group_by` every response is exactly what it was before this parameter existed. With it, the response is the same plus:

- a top-level `grouping`: `{by, field_id, excluded, overlapping, groups}`.
    - `overlapping` (*new in 1.3*) is `true` when at least one of the board's cards in the range counts in two or more groups, which only label grouping can do, so the group sizes can add up to more than an endpoint's ungrouped total; `false` otherwise.
    - The `overlapping` flag reflects label overlap across the cards active in the range, not only the ones that endpoint counts; a card finished before the range does not set it.
    - Each group is `{key, name, member_keys, ...}` with the endpoint's own aggregates: cycle-time `{sample_size, percentiles, lead_time: {sample_size, percentiles}}` (`lead_time` *added in 1.3*), throughput `{total, median}`, wip-age `{sample_size}`, dwell `{sample_size, columns}` (the same per-column shape and order as the top-level `columns`);
- on each cycle-time and wip-age sample, `group_keys`: the card's keys, `[]` when it has none; on each throughput sample, `by_group`: one `{key, count, card_uids}` per entry of `grouping.groups`, in the same order, zeros included. Throughput's `started` and wip-age's `cycle_time_percentiles` stay board-level. Dwell has no samples.

Keys are strings: the swimlane or label id, the dropdown choice text, or `"true"`/`"false"` for a checkbox. `name` is the swimlane, label or choice text, and `null` for a checkbox value. Label and custom-field groups use each card's **current** labels and field value, as the filters do.

**Parent groups** (*added in 1.3*) use each card's current parent: the key is the parent card id as a string, `name` is its title, `field_id` is `null`, `group_by_field_id` is refused, and ties in the ranking go by title, then id.

**Swimlane groups** are dated by the sample (*changed in 1.3*):

- cycle-time samples and throughput completions count under the swimlane the card was in at its first completion;
- a dwell visit counts under the swimlane the card was in when it left the column (the one in effect just before the move that ended the visit, even when that move also changed swimlane);
- a wip-age sample counts under the card's current swimlane.

Each sample is in exactly one swimlane group, so `overlapping` stays `false`. A sample whose swimlane was deleted, or an imported movement whose swimlane name matched none on the board, counts in `excluded`. The `swimlane_id` filter still selects the cards now in that swimlane, and `cards[].swimlane` stays current.

**Ranking:** groups are ranked by how many of their cards are active in the range (started and not yet done, first completed in the range or on one of its bucketed days, or with a visit that closed in the range), so all four endpoints list the same groups in the same order.

- Ties go by swimlane position, label name, choice order, or `true` before `false`.
- A group with no active card is left out; a listed group may still have size `0` on one endpoint.
- With more than five groups, the five first are named and the rest collapse into one last group with `key` and `name` `null` and every collapsed key in `member_keys`.
- A group's index in `groups` is its chart color, and Other is always last.
- With `group_by=parent` only, every group also carries `archived` (boolean): `true` when that parent card is archived, and `false` on the Other group.

**Percentiles:** group percentiles follow the same sample-size rule as the board's. The cycle-time `grouping` (also in the `cycle_time` block of `metrics/overview/`) also carries `excluded_percentiles` (*added in 1.3*), `{p50, p85, p95}` in days, each a number or `null`: the percentiles of the samples counted in `excluded`, under the same rule. A client can use it to draw the cards in no group ("No initiative" on the Analytics page) as a bar of its own.

`excluded` counts, in the endpoint's own unit (completed cards, completions, cards in progress, visits), what belongs to no group: a card with no value for the field, a dropdown value that is no longer one of the choices, or a checkbox value other than `"true"`/`"false"`. A checkbox that was never set has no stored value, so on a new checkbox field most cards count as excluded.

For parent groups, `excluded` holds the cards with no parent together with the cards whose parent is on a board you cannot open. The two are not told apart, so `excluded` and the groups can differ between callers.

For swimlane, parent and custom-field groups, the group sizes plus `excluded` equal the ungrouped number. For labels a card counts once in each named label group it carries, and at most once in Other, so the group sizes sum to the ungrouped number, minus `excluded`, plus, for each sample that has a group, the number of distinct groups its card lands in minus one.

**How a range applies.** A duration sample belongs to the range its completion falls in. Bucketed outputs (throughput, cumulative flow) report only whole days and whole ISO weeks, dated in the board's `time_zone` (UTC when it is `null`, 1.3+ #2051), and today, which is still running, is never a bucket. WIP age is a snapshot: the range moves only its `cycle_time_percentiles`.

**Percentiles** are nearest-rank, in days at full precision (round for display). A percentile is `null` when its sample is too small: `p50` needs 5 values, `p85` needs 7 and `p95` needs 20. Clients draw nothing for a `null`, and never recompute it.

**`cards`.** The responses name cards by `uid`.

`cards` lists each one they name, as `{uid, id, title, archived, assignee, swimlane}`, so a client can show a card's title and owner, including an archived card's, without another request. `swimlane` *(added in 1.3)* is the card's current swimlane, as `{id, name}`; every card has one. For its transitions, use [`GET /api/v1/boards/{board_id}/cards/{id}/movements/`](cards.md) with that `id`.

#### `GET /api/v1/boards/{id}/metrics/cycle-time/`

```json
{
  "definition": "the time from a card's first move out of ...",
  "sample_size": 34,
  "excluded_incomplete_history": 2,
  "percentiles": { "p50": 4.21, "p85": 8.14, "p95": 12.6 },
  "wait_share": 0.31,
  "wait_part_days": 1.31,
  "samples": [
    {
      "card_uid": "3a9f1c2d7e4b8a05",
      "value_days": 8.14,
      "wait_days": 2.5,
      "work_days": 5.64,
      "start": "2026-06-01T09:00:00Z",
      "end": "2026-06-09T12:21:36Z",
      "reopened": false
    }
  ],
  "cards": [
    {
      "uid": "3a9f1c2d7e4b8a05", "id": 42, "title": "Fix login", "archived": false, "assignee": null,
      "swimlane": { "id": 7, "name": "Platform" }
    }
  ]
}
```

`excluded_incomplete_history` counts the cards left out only because their history is missing, broken or misdated. `reopened` is `true` when the card was reopened after this completion; its number does not change.

*Added in 1.3* (#2750, additive): the response, and the `cycle_time` block of `metrics/overview/`, says how much of a typical cycle is waiting. Each sample's `wait_days` (*added in 1.3*, #2360) is its time in the last sub-column of stages that have sub-columns, and `work_days` is `value_days` minus `wait_days`. `lead_time` and the `grouping` groups do not carry `wait_share` or `wait_part_days`.

| Field | Type | Description |
|---|---|---|
| `wait_share` | number or null | Sum of `wait_days` divided by the sum of `value_days` over the samples (before any `limit` cut) with no gated-stage visit lacking a sub-column record, `0` to `1`, rounded to 3 decimals |
| `wait_part_days` | number or null | `percentiles.p50` times the share, rounded to 2 decimals |

**Yes, but:**

- **`wait_part_days`:** it is not the median of `wait_days`.

Both are `null` on a board with no sub-columns, when the request selected no cards, while `percentiles.p50` is withheld, with fewer than 5 samples in the share (the percentile floor), and when their total time is zero. A cycle that spent time in a gated stage with no sub-column record is left out of the share; its `wait_days` still counts that time as 0.

*Added in 1.3* (#2756). The response, and the `cycle_time` block of `metrics/overview/`, also carries a `lead_time` object for the same cards' lead time, with the same range, filters, sample-size rule, `limit` and `group_by` as cycle time:

```json
"lead_time": {
  "definition": "the time from when a card was created to its first entry into a done column. A card created in a done column has no lead time.",
  "sample_size": 41,
  "excluded_incomplete_history": 1,
  "percentiles": { "p50": 6.3, "p85": 11.9, "p95": 17.2 },
  "samples": [
    { "card_uid": "3a9f1c2d7e4b8a05", "value_days": 9.4, "start": "2026-05-31T08:00:00Z", "end": "2026-06-09T12:21:36Z", "reopened": false, "group_keys": ["7"] }
  ]
}
```

`group_keys` is present only with `group_by`. `samples_total` and `sampled` appear only with `limit`.

`cards` also names cards that appear only in `lead_time.samples`. With `group_by`, each `grouping.groups[]` entry gains `lead_time: {sample_size, percentiles}`. Top-level `sampled` and `samples_total` describe `samples` only; `lead_time.sampled` and `lead_time.samples_total` describe `lead_time.samples`.

*Added in 1.3*. A [planned child](../features/child-cards.md#planned-children) does not count its planned time: dwell (Current and In period), WIP age samples and `past_p85` leave it out, and a released child is measured from its release.

WIP counts are unchanged. The deprecated heatmap fields on `analytics/` (`avg_days_per_column`, `is_outlier`, `board_medians`) are frozen and still count a planned child's time; only their stalled cards follow the rule. A blocked planned child is still listed under Needs attention as `blocked`, never as stalled or past p85.

#### `GET /api/v1/boards/{id}/metrics/throughput/`

Adds an optional `period`, `week` (the default) or `day`.

```json
{
  "definition": "the number of cards whose first entry into a done column falls in a period.",
  "period": "week",
  "total": 9,
  "completed_in_range": 11,
  "median": 2,
  "samples": [
    { "start": "2026-06-01", "count": 3, "card_uids": ["3a9f1c2d7e4b8a05"], "started": 4 }
  ],
  "cards": []
}
```

`median` is the nearest-rank p50 of the period counts, zero periods included, and `null` under five whole periods. `start` is the period's first day, in the board's time zone (UTC by default).

`total` sums the whole periods only. With `period=week` a range holds only the Monday-to-Sunday weeks that fit inside it: the partial week at the start of the range and the one at its end (today's, for a rolling range) are both left out, so a 30-day range covers 21 or 28 days of completions.

`completed_in_range` *(added in 1.3)* counts every first completion in the range itself, the same `[start, end)` window a cycle-time sample belongs to (for `days`, from exactly `days` × 24 hours ago to now), so it equals `total` only when the range is whole weeks. It is always the ungrouped number.

It counts *every* card whose first entry into a done column falls in the range, including one that went straight to done and one with incomplete history. Cycle time needs a start, so those cards have no cycle-time sample, and `completed_in_range` can therefore exceed `cycle_time.sample_size`.

`started` *(added in 1.3)* counts the cards whose cycle started in the period: their first move out of the column they were created in, to a column that is not done (or, on a board with a [commitment point](../features/flow-metrics.md#flow-metric-definitions), its first arrival at or past it). Archived cards count, as in `count`.

A reopen is not a start. A card with no creation movement, such as one imported without its history, can finish but never starts, so on an imported board `started` under-reports next to `count`.

#### `GET /api/v1/boards/{id}/metrics/swimlanes/`

<span class="vb-version" title="Added in 1.3">1.3+</span>

One row per swimlane for the Swimlanes tab of Analytics, plus the board median for the same filters. Any board member, viewers included, as for `metrics/cycle-time/`.

It takes `days`, `from_date`, `to_date`, `label_id` and `parent_id` (*added in 1.3*) as above and no `swimlane_id` (a stray one is ignored). One optional parameter:

| Parameter | Type | Default | Constraint |
|---|---|---|---|
| `group_by_field_id` | integer | none | A dropdown or checkbox **swimlane** custom field of this board ("Group lanes by") |

**Yes, but:**

- **`group_by_field_id`:**
    - An admin-only field is accepted only for board admins.
    - Any other id is a 400 (`invalid_query_param`).

Response (cycle time is the same measure as `metrics/cycle-time/`; every number is computed on the server). A card counts under the swimlane it was in at the time (*changed in 1.3*):

- `finished`, `median_days`, `p85_days` and `rolling_median` use the swimlane at the card's first completion;
- `in_progress` uses its current swimlane;
- `blocked_share` splits each in-progress second across the swimlanes the card was in.

Counts follow the swimlane at their moment and `blocked_share` the swimlane the time was spent in, so a card moved into done and into another swimlane in one move is `finished` in the new swimlane and blocked in the one it left. A completion in a swimlane since deleted is in `board` and in no row. The `summary` endpoint's per-swimlane velocity and `avg_cycle_days` stay on each card's current swimlane.

- `definition`, `board` `{finished, median_days, p85_days, split_work_days, split_wait_days, split_finished}`, and the two thresholds `status_threshold_pct` (20) and `status_min_finished` (10).
- `swimlanes`: every swimlane in position order, empty ones included, each `{id, name, position, group, finished, in_progress, median_days, p85_days, blocked_share, rolling_median, status, trend, split_work_days, split_wait_days, split_finished}`.
    - `median_days` is `null` below 5 finished cards; `p85_days` is `null` below 7.
    - `blocked_share` is the fraction (0 to 1) of the swimlane's in-progress time inside the period that its cards were blocked, with overlapping blocks counted once; a reopened card's time after the reopen counts too, from the reopen to its next completion (or archive, or now), so blocked share covers the same in-progress time as age and `in_progress` (*changed in 1.3*, #2297; before, the window ended at the first completion), and time a block spent in a done column never counts (#2775); `null` when no card was in progress.
    - `rolling_median` has eight `{at, median_days, sample_size}` points. Each is the median of the cards finished in a window half as long as the period, ending at `at`; the first window ends at the middle of the period and the last at its end, or at now when the period ends later (a `to_date` of today ends at tomorrow's midnight). A window with fewer than 5 cards has `median_days: null`.
    - `split_work_days`, `split_wait_days`, `split_finished` (*added in 1.3*, #2751; also on `board`): the work/wait split of In-period visits to gated stages (stages with sub-columns), each attributed to the swimlane the card left the column from. `split_work_days` and `split_wait_days` are floats, `null` on a board with no gated stage, with no card in the range, or with fewer than 5 cards. `split_finished` is the number of cards behind them (distinct cards with such a visit), `null` with no gated stage or no card in the range.
    - `status` is `slower`, `in_line` or `faster` against the board median: more than 20% above or below, and only with at least 10 finished cards. Otherwise `null`.
    - `trend` is `{direction, first_days, last_days}` comparing the first and last rolling medians with the same 20% rule (`slower`, `steady`, `faster`). `null` with fewer than 5 finished cards or when either end point is withheld.
- `grouping`: `null`, or with `group_by_field_id`, `{field_id, field_name, field_type, groups: [{key, name}]}` in the field's order; each swimlane's `group` is its value, `null` when it has none.

Nothing here compares with an earlier period. The response shape is additive and stable from 1.3.

#### `GET /api/v1/boards/{id}/metrics/cumulative-flow/`

```json
{
  "definition": "for each day, the number of cards in each column at the end of that day.",
  "columns": [
    {
      "column_uid": "col0000001", "column_name": "Doing", "is_done": false,
      "start_count": 4, "end_count": 6, "entered": 14, "left": 12,
      "entered_per_week": 1.1, "left_per_week": 0.94
    },
    { "column_uid": "col0000002", "column_name": "Done", "is_done": true, "...": "..." },
    { "column_uid": null, "column_name": null, "is_done": false, "...": "..." }
  ],
  "days": [
    { "date": "2026-06-01", "counts": { "col0000001": 4, "col0000002": 7, "null": 0 } }
  ],
  "bottleneck_column_uid": "col0000001",
  "completed": 9,
  "completed_per_week": 0.71
}
```

The last column, `column_uid: null`, is one band for every deleted column; in `counts` it is the key `"null"`. `bottleneck_column_uid` is the current column that is not done whose count grew the most from the first day to the last (the earlier column wins a tie).

The first not-done (intake) column is excluded. It is `null` when no column grew or only one column is not done.

Each column also carries its flow across the range *(added in 1.3, #2260)*, the done columns and the `null` band included:

| Field | Meaning |
|---|---|
| `start_count`, `end_count` | Its count at the end of the first and the last day |
| `entered`, `left` | How many times a card entered or left it after the first day and up to the end of the last |
| `entered_per_week`, `left_per_week` | `entered × 7 ÷ (days − 1)` and the same for `left`, unrounded |

**Yes, but:**

- **`entered`, `left`:**
    - So `end_count - start_count == entered - left` always. A card that moves out and back the same day counts both ways.
    - Archiving a card outside a done column leaves the column; restoring it enters it again.
- **`start_count`, `end_count`:** `null` when the range has no whole day.
- **`entered_per_week`, `left_per_week`:** `null` with fewer than two whole days.

The response also carries the done band's rate *(added in 1.3, #2307)*:

| Field | Meaning |
|---|---|
| `completed` | Cards whose first completion falls in the same window as `entered` |
| `completed_per_week` | `completed × 7 ÷ (days − 1)`, unrounded |

**Yes, but:**

- **`completed`:**
    - First completion means first entry into a done column, the [throughput](../adr/0014-flow-metric-definitions.md) definition.
    - A card that moves from one done column to another, or finishes again after a reopen, counts once, so this is not the sum of the done columns' `entered`.
- **`completed_per_week`:**
    - It is a mean over the range, not throughput's weekly median.
    - `null` with fewer than two whole days.

Only inside the [Overview](#flow-metric-overview-budget) with an integer `limit` *(added in 1.3, #2873)*, when `days` had to be thinned to keep the response under 1 MiB, the section also carries:

| Field | Type | Meaning |
|---|---|---|
| `sampled` | boolean | `true`: `days` holds fewer, evenly spaced days, always including the first and last |
| `days_total` | integer | The number of days before the thinning |

**Yes, but:**

- **`sampled`:** it is absent when nothing was thinned (and always absent from this endpoint's own response).
- **`days_total`:**
    - Present only with `sampled`.
    - Every other figure in the section counts all of the days.

<a id="flow-metric-day-cards"></a>
Add `date=YYYY-MM-DD`, a day before today in the board's time zone (UTC by default), for the cards behind that day's counts instead. A later day returns `400` with `date must be a whole <zone> day before today.`, where `<zone>` is the board's `time_zone` or `UTC`:

```json
{
  "definition": "for each day, the number of cards in each column at the end of that day.",
  "date": "2026-06-01",
  "columns": [
    { "column_uid": "col0000001", "card_uids": ["3a9f1c2d7e4b8a05"] },
    { "column_uid": null, "card_uids": [] }
  ],
  "cards": [
    {
      "uid": "3a9f1c2d7e4b8a05", "id": 42, "title": "Fix login redirect", "archived": false,
      "assignee": null, "swimlane": { "id": 3, "name": "Platform" }
    }
  ]
}
```

The drill-down also takes `limit` *(added in 1.3)*: a positive integer, or `all` (the default) for every card. It is honored only together with `date`; without `date` it is ignored, whatever its value.

Without `limit`, or with `limit=all`, the response is the one above, unchanged. With an integer, the response also has:

| Field | Type | Meaning |
|---|---|---|
| `columns[].card_uids` | array of strings | At most `limit` uids: the first ones in ascending card `id` order, so the same board and query keep the same cards. |
| `columns[].card_uids_total` | integer | The band's card count before the cut. On every entry, the `null` band included. |
| `sampled` | boolean | `true` when any band was cut. |

`cards` then describes only the listed uids. With `date`, a `limit` that is `0`, negative, not an integer, blank or too large for the database returns `400` with `code: "invalid_query_param"` and a `detail` starting `limit: `.

For example, `?date=2026-06-01&limit=1`:

```json
{
  "definition": "for each day, the number of cards in each column at the end of that day.",
  "date": "2026-06-01",
  "columns": [
    { "column_uid": "col0000001", "card_uids": ["3a9f1c2d7e4b8a05"], "card_uids_total": 4 },
    { "column_uid": null, "card_uids": [], "card_uids_total": 0 }
  ],
  "cards": [
    {
      "uid": "3a9f1c2d7e4b8a05", "id": 42, "title": "Fix login redirect", "archived": false,
      "assignee": null, "swimlane": { "id": 3, "name": "Platform" }
    }
  ],
  "sampled": true
}
```

#### `GET /api/v1/boards/{id}/metrics/wip-age/`

```json
{
  "definition": "how long an in-progress card has been in progress: ...",
  "sample_size": 12,
  "excluded_incomplete_history": 1,
  "cycle_time_percentiles": { "p50": 4.21, "p85": 8.14, "p95": null },
  "columns": [{ "column_uid": "col0000001", "column_name": "Doing", "wip_count": 14 }],
  "samples": [
    {
      "card_uid": "3a9f1c2d7e4b8a05",
      "column_uid": "col0000001",
      "value_days": 15.4,
      "start": "2026-06-01T09:00:00Z",
      "dwell_by_column": [
        {
          "column_uid": "col0000001", "value_days": 12.2,
          "work_days": 8.0, "wait_days": 3.5, "unrecorded_days": 0.7,
          "sub_columns": [
            { "sub_column_uid": "sub0000001", "is_wait": false, "value_days": 8.0, "blocked_days": 1.0 },
            { "sub_column_uid": "sub0000002", "is_wait": true, "value_days": 3.5, "blocked_days": 0.0 }
          ]
        },
        { "column_uid": null, "value_days": 3.2 }
      ],
      "is_blocked": true,
      "blocked_days": 1.5
    }
  ],
  "cards": []
}
```

`columns` lists the columns that are not done, in position order.

- `wip_count` *(added in 1.3)* is every card not archived in the column now, under the same swimlane, label and parent filters: the count the column header holds against its WIP limit. It includes cards that have not started yet and cards without complete history, which have no sample, so it can be larger than the column's samples.
- `samples` run in that order, oldest first within a column.
- `dwell_by_column` sums the card's measured visits per column, clipped to the age clock so the values sum to `value_days`, in order of first entry, with deleted columns as `column_uid: null`.
- `is_blocked` is the card's state now, manual or by a relation.
- `blocked_days` is its manual blocked time since its age started. It is reported beside age and never subtracted from it.

**Age** starts no earlier than the card's latest reopen, so no time in a done column falls in it: a block left on from before a reopen counts from the reopen. A card without complete history has no age and counts in `excluded_incomplete_history`. An age as a whole carries no work/wait split: it spans every column the card has been in.

**Gated stages** *(added in 1.3)*: for a gated stage (a column with sub-columns) the `dwell_by_column` entry also carries the split of that column's share, in the same endpoint and in the `wip_age` section of `metrics/overview/`.

- `work_days` is the card's time in the sub-columns before the last, and `wait_days` its time in the last sub-column. Both are over the visits that have a sub-column record and clipped to the age window, each a number or `null`.
- `unrecorded_days` is `value_days` minus work minus wait, the time in visits without a record.
- `sub_columns` lists the stage's current sub-columns in board order as `{sub_column_uid, is_wait, value_days, blocked_days}`. `blocked_days` is the block overlap with each stay inside the age window and is never subtracted from `value_days`.
- A sub-column with no time and no blocked time for this card is omitted, so the list can be shorter than the stage's sub-columns and a card that never held a sub-column has no row for it. The omission never changes `work_days`, `wait_days` or `unrecorded_days`, which count every sub-column.
- A card with a record but no time or blocked time in any sub-column has `sub_columns: []` with `work_days` and `wait_days` of `0`.
- When no visit has a record, `work_days` and `wait_days` are `null` (never zero) and `sub_columns` is `[]`.
- The four keys are absent on ungated columns and on the `column_uid: null` entry. No new parameter or permission.

The mean wait time in a gated stage's last sub-column, over visits with a gate record, is the analytics heatmap's `swimlanes[].age_wait_avg_days_per_column`. The split for finished work is on the cycle-time samples and the dwell columns.

#### `GET /api/v1/boards/{id}/metrics/dwell/`

*Added in 1.3 (#2260).* Completed dwell time per column: the visits that closed in the range, each at its full length.

```json
{
  "definition": "how long a card stayed in one column, ...",
  "sample_size": 41,
  "excluded_incomplete_history": 0,
  "columns": [
    {
      "column_uid": "col0000001", "column_name": "Doing", "sample_size": 18,
      "percentiles": { "p50": 2.3, "p85": 6.1, "p95": null },
      "work_percentiles": { "p50": 1.4, "p85": 3.2, "p95": null },
      "wait_percentiles": { "p50": 0.8, "p85": 2.1, "p95": null },
      "wait_share": 0.4,
      "work_part_days": 1.38,
      "wait_part_days": 0.92,
      "split_sample_size": 15
    }
  ]
}
```

`columns` lists the columns that are not done, in position order, each with its own sample size and percentiles under the same sample-size rule. The individual visits are not returned.

*Added in 1.3*: each column also carries `work_percentiles` and `wait_percentiles`, the same percentiles for the time before and in the stage's last sub-column. Both are `null` for a stage with no sub-columns. They are also `null` for every stage when the request selected no cards (for example a swimlane filter that matches nothing), because the stage's gates are not read in that case.

*Added in 1.3* (#2750, additive): each column also splits its median into a work part and a wait part. Unlike the medians in `work_percentiles` and `wait_percentiles`, the two parts add up to `percentiles.p50` (within rounding).

| Field | Type | Description |
|---|---|---|
| `wait_share` | number or null | Sum of wait time divided by the sum of time over the visits with a sub-column record, `0` to `1`, rounded to 3 decimals |
| `work_part_days` | number or null | `percentiles.p50` minus `wait_part_days`, rounded to 2 decimals |
| `wait_part_days` | number or null | `percentiles.p50` times the share, rounded to 2 decimals |
| `split_sample_size` | integer or null | How many of the column's visits have a sub-column record, which is the sample of the split |

**Yes, but:**

- **`split_sample_size`:** it can be smaller than `sample_size`, and `0`.

All four are `null` for a stage with no sub-columns, and for every stage when the request selected no cards. The first three are also `null` while `percentiles.p50` is withheld, when fewer than 5 visits have a sub-column record (`split_sample_size` < 5, the same floor as the percentiles), and when the recorded visits have no time to split.

*Added in 1.3* (#2752, additive): each column of a gated stage also carries `sub_columns`, one entry per current sub-column in board order. The key is absent (not `null`) for a stage with no sub-columns. The same `columns` shape is returned in the dwell section of `metrics/overview/` and in each `grouping` group's `columns`.

```json
"sub_columns": [
  {
    "sub_column_uid": "s4d8f2h6j9l3", "name": "Doing", "is_wait": false,
    "current_count": 3, "start_count": 2, "end_count": 4,
    "sample_size": 12, "percentiles": { "p50": 1.4, "p85": 3.2, "p95": null },
    "blocked_days": 0.8
  },
  {
    "sub_column_uid": "s7k1m5p9q2w6", "name": "Ready to pull", "is_wait": true,
    "current_count": 5, "start_count": 1, "end_count": 5,
    "sample_size": 9, "percentiles": { "p50": 0.8, "p85": 2.1, "p95": null },
    "blocked_days": 0.5
  }
]
```

| Field | Type | Description |
|---|---|---|
| `sub_column_uid` | string | Stable identifier of the sub-column |
| `name` | string | Sub-column name |
| `is_wait` | boolean | `true` for the stage's last sub-column, counted as wait time (#1102) |
| `current_count` | integer | Cards not archived in this sub-column now |
| `start_count` | integer or null | Cards here at the end of the range's first day, as cumulative flow's `start_count`; `null` when the range has no whole day yet (as cumulative flow), and then `null` in every entry |
| `end_count` | integer or null | Cards here at the end of the range's last day, never past now; `null` as for `start_count` |
| `sample_size` | integer | Closed visits in the range that spent time in this sub-column |
| `percentiles` | object | `{p50, p85, p95}` of the time those visits spent in this sub-column, in days, under the same sample-size rule; each is `null` when the sample is too small |
| `blocked_days` | number | Blocked time in this sub-column inside the range, in days, unrounded (*Added in 1.3*) |

**Yes, but:**

- **`blocked_days`:**
    - It is never subtracted from any time.
    - A block counts in the sub-column the card was in while blocked, so in the last sub-column it is wait and before it work.

Counts read every card, as WIP and cumulative flow do. Percentiles are per sub-column medians of that sub-column's own time, so they need not add up to the stage's percentiles.

**Visits with no gate record** (the entering move predates gate recording, 1.3, or came before the stage had sub-columns, and no gate changed during it) have no recorded sub-column:

- They are left out of every field but `current_count`, of the stage's `work_percentiles` and `wait_percentiles`, and of the heatmap's `throughput_wait_avg_days_per_column` and `age_wait_avg_days_per_column` means.
- They still count in the stage's `percentiles`.
- They are also left out of `wait_share` and `split_sample_size` and of the heatmap's work means.
- A cycle-time sample counts such a visit's time as work, and the cycle-time `wait_share` leaves that cycle out.
- A card created directly in a gated stage has a gate record (its creation movement's `to_gates_passed` is `0`), so that visit is not left out (*changed in 1.3*; creations recorded before the change are not rewritten).

**Released planned children:** for a released [planned child](../features/child-cards.md#planned-children), `percentiles` and `sample_size` of a sub-column leave out its planned time, as the column's do: a sub-column it left before its release has no sample from that visit.

`current_count` and `blocked_days` are not clipped. `blocked_days` reads the range's block rows (as `metrics/blocked/`): `metrics/overview/` reads them once for both sections, and `metrics/dwell/` on a board with a gated stage makes one more query for them.

#### `GET /api/v1/boards/{id}/metrics/blocked/`

*Added in 1.3 (#2260).* Blocked time inside the range, under the same filters as every other metric.

```json
{
  "definition": "the time cards spent blocked, reported as its own metric: ...",
  "total": { "days": 12.75, "blocks": 9 },
  "blocked_now": 3,
  "columns": [
    { "column_uid": "col0000001", "column_name": "Doing", "days": 8.5, "blocks": 6 }
  ],
  "reasons": [
    { "reason": "Waiting on vendor", "days": 7.25, "blocks": 4 }
  ],
  "reason_count": 5
}
```

- `total` holds every block in the range, including blocks in a column that was since deleted, which no `columns` entry holds.
- `columns` lists every current column in position order, by the column the card was in when it was blocked.
- `reasons` lists the top ten reasons by days, then blocks, then name. Reasons that differ only in capitals or spacing are one reason, shown with its newest spelling. `reason_count` is how many distinct reasons there were before the cap.
- `blocked_now` is the cards, not archived and not in a done column, that are blocked now, manually or by a relation.
- Days are unrounded. A block counts for its part inside the range: an open block runs to now, or to the card's archive while it is archived, and every end stops at the end of the range. A block never counts while the card is in a done column, and counts again from a reopen (#2775, as in the [`analytics/` `blocked` object](#get-apiv1boardsidanalytics)).

The `blocked` object on [`GET /api/v1/boards/{id}/analytics/`](#get-apiv1boardsidanalytics) keeps its own shape, rounded and keyed by column name.

#### `GET /api/v1/boards/{id}/metrics/attention/`

*Added in 1.3 (#2260).* The cards that need attention now. The range moves only `cycle_time_percentiles`, as on `wip-age`.

```json
{
  "definition": "the cards, not archived and not in a done column, that are blocked, ...",
  "stalled_threshold_days": 7,
  "waiting_excluded": 1,
  "cycle_time_percentiles": { "p50": 4.21, "p85": 8.14, "p95": null },
  "items": [
    {
      "card_uid": "3a9f1c2d7e4b8a05", "column_uid": "col0000001", "swimlane_id": 3,
      "age_days": 15.4, "blocked_days": 6.1, "unmoved_days": 9.2, "column_age_days": 9.2, "stale_threshold_days": 7, "reasons": ["blocked", "past_p85", "stalled"],
      "block_reason": "waiting on security review"
    }
  ],
  "cards": []
}
```

- Each card not archived and not in a done column appears once, with every reason that applies, in this order:
    - `blocked`: manually or by a relation.
    - `past_p85`: in progress, and its age is greater than `cycle_time_percentiles.p85`; never when that is `null`.
    - `stalled` (*1.3+*): it entered its current column more than that column's stale threshold ago, so swimlane moves and reorders do not reset it. Before 1.3, its last movement of any kind was more than `stalled_threshold_days` ago.
    - A [planned child](../features/child-cards.md#planned-children) is never `stalled`, and a released one counts from the later of its column entry and its release (*new in 1.3*).
- `waiting_excluded` (*added in 1.3, #1842*) is how many cards were left out because they are [waiting until a date](cards.md#waiting-until-since-13) that has not come. A waiting card that an active relation also blocks is listed, as `blocked`, with a `null` `block_reason`.
- `block_reason` (*added in 1.3, #2281*) is the text of the card's manual block, trimmed of surrounding whitespace, when `reasons` includes `blocked`. It is `null` when the card is not blocked, when it is blocked only by a relation (which has no text), and when its block has no reason or only whitespace; it is never an empty string. It is free text a board member wrote, so render it as text, never as HTML.
- `age_days` is `null` for a card that is not in progress, such as one that has not left its first column or has incomplete history. `unmoved_days` counts from the card's last movement, or from its `created_at` when it has none, so it is never `null` and an old card with no history can be `stalled`. For a released planned child it counts from its release when that is later than its last movement (*new in 1.3*, #2554).
- `column_age_days` (*added in 1.3, #2917*) is the days since the card entered its current column, else since its last move, else its creation (a released planned child from its release), rounded to 0.1. `stale_threshold_days` is that column's effective stale threshold in days, `null` for a never-stale column; a card is `stalled` when `column_age_days` exceeds it. Both are additive.
- `blocked_days` (*added in 1.3*) is the card's manual blocked time since its age started, the same figure as its `metrics/wip-age/` sample's `blocked_days`.
    - Every block is summed (a card blocked, unblocked and blocked again counts each block), an open block runs to now, and no time in a done column falls in the age window.
    - It is reported beside `age_days` and never subtracted from it; no reason, percentile or sort order reads it.
    - It is `null` exactly when `age_days` is `null`, and `0` for a card in progress that was never blocked.
    - `metrics/overview/` reads the block rows once for its `wip_age` and `attention` sections, so the field adds no query there; `metrics/attention/` on its own makes one query for it.
- Items run oldest first by `age_days`, then by `unmoved_days`, `null` `age_days` last, then by card.

It differs from the `stalled_cards` list on the analytics endpoint in two ways: a movement dated in the future is ignored, and a card is judged by the column it is in now, so a card whose last movement went into a done column but that is no longer in one is still listed. A card with no movement is judged the same way in both, from its creation date.

#### `GET /api/v1/boards/{id}/metrics/overview/`

*Added in 1.3.* Every chart of the Analytics overview in one response, computed from **one** load of the board's history.

Calling `cycle-time`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked` and `attention` separately loads and replays that history seven times, which on a board with years of archived work holds several copies of it in the server process at once; the Analytics page uses this endpoint instead. The single-metric endpoints are unchanged and still answer on their own.

**Query parameters:**

- the [shared filters](#flow-metrics) (`days`, or `from_date`/`to_date`, plus `swimlane_id`, `label_id`, `parent_id`);
- `group_by` and `group_by_field_id` as on the four breakdown endpoints;
- `period` (`day` or `week`, default `week`) as on `throughput`;
- `limit` (see [Capped lists](#flow-metric-limit)), which caps each section's lists as its own endpoint does.

With an integer `limit`, `wip_age.samples` is also cut to at most 170 (*changed in 1.3*) and each section's card list is cut to a byte budget (*changed in 1.3*, below). Without `limit`, or with `limit=all`, nothing is cut.

A bad value gets the same `400` (`code: invalid_query_param`) as on those endpoints. The cumulative-flow `date` drill-down is not taken here; use `metrics/cumulative-flow/?date=` for it.

```json
{
  "cycle_time": { "definition": "...", "sample_size": 12, "percentiles": { "p50": 4.2, "p85": 8.1, "p95": null }, "samples": [], "cards": [] },
  "throughput": { "definition": "...", "period": "week", "total": 12, "samples": [], "cards": [] },
  "cumulative_flow": { "definition": "...", "columns": [], "days": [], "bottleneck_column_uid": null },
  "wip_age": { "definition": "...", "sample_size": 3, "samples": [], "cards": [] },
  "dwell": { "definition": "...", "sample_size": 20, "columns": [] },
  "blocked": { "definition": "...", "total": { "days": 3.5, "blocks": 2 }, "blocked_now": 1, "columns": [], "reasons": [], "reason_count": 2 },
  "attention": { "definition": "...", "stalled_threshold_days": 7, "items": [], "cards": [] }
}
```

- Each section is exactly the response its own endpoint returns for the same query string (shortened above), except that with an integer `limit` its card list can be shorter, with `sampled: true` (the 170 cap on `wip_age.samples` and the [size budget](#flow-metric-overview-budget)); `cumulative_flow.days` can likewise be thinned, with `sampled: true` and `days_total` on `cumulative_flow` (#2873). `group_by` breaks down `cycle_time`, `throughput`, `wip_age` and `dwell`, and `period` buckets `throughput`; the other sections ignore both, as their endpoints do.
- The request succeeds or fails as a whole: there is no partial response.
- `metrics/swimlanes` is not included; the Swimlanes view calls it on its own.

<a id="flow-metric-overview-budget"></a>
**Size budget** (*changed in 1.3*). With an integer `limit`, the Overview cuts its card lists so that long card titles, swimlane names and user names cannot take it past 1 MiB (see the known limit below).

**Why a row count is not enough:** with 500-character emoji card titles, a 255-character emoji swimlane name and the longest user fields, one card's row in a `cards` list is about 4.2 KB. Each of the four sections that list cards passed 1 MiB on its own at `limit=300` (with 170 WIP-age samples and the other card lists nearly empty, the whole response was 1,455,667 B).

**What is measured:** the server measures the JSON response as it will send it, including an indented one (`Accept: application/json; indent=4`). The browsable API's HTML page is not held to the budget.

**Cumulative-flow days are thinned first** (*changed in 1.3*). The three sections with no per-card list (`cumulative_flow`, `dwell`, `blocked`) hold no card content, but `cumulative_flow.days` grows with columns times days (one count per column per day, up to 366 days). When the response does not fit:

- The Overview first keeps fewer, evenly spaced `cumulative_flow.days`. The first and last day always stay, and at least two, so the chart's start and end are unchanged.
- The section gains `sampled: true` and `days_total` (the days before the thinning), present only when it thinned.
- `columns` (`start_count`, `end_count`, `entered`, `left`, the per-week rates), `bottleneck_column_uid`, `completed` and `completed_per_week` are computed from every day and do not change. The web app says "Showing N of M days" under the chart.
- The card lists keep at least 256 KiB for themselves; the cumulative flow takes the rest of the room. If the card lists' own uncuttable parts (`columns`, `grouping`, per-period counts) are larger than that, the days are thinned further, down to two.
- `dwell` and `blocked` are never cut.

**How the card lists are cut:**

- Each list section also carries bytes no row cut removes (`wip_age.columns`, one entry per column, and each section's counts and shell), so each keeps at least its emptied size.
- The room left after those and the three aggregate sections, less a 16 KiB margin, is shared by the four sections that list cards: `wip_age` 40%, `cycle_time` 25%, `throughput` 20%, `attention` 15%. Room a small section does not use goes to the others.
- A section over its budget keeps the most rows per list that fit, chosen the same way as the `limit` cut: `wip_age.samples`, `cycle_time.samples` and `cycle_time.lead_time.samples` are downsampled (the largest quarter by value, at least one, then an even spread over the rest), while each `throughput` period's `card_uids` (and `by_group[].card_uids`) and `attention.items` keep their first entries.
- The two cycle-time lists share one row count, as do all the `throughput` lists; if not even one row fits, the lists are empty.
- The section's `cards` is rebuilt to match, and it says so with `sampled: true` (`cycle_time.sampled` and `cycle_time.lead_time.sampled` each describe their own list).
- Every count, percentile and total (`samples_total`, `items_total`, each period's `count`) is still computed from the whole set.

**By the numbers:** on the worst-case test fixture the response is 1,017,885 B and keeps 47 WIP-age samples, 56 cycle-time and lead-time samples, 46 throughput cards and 27 attention items. With ordinary titles nothing is cut.

**Known limit** (*accepted in 1.3*): the budget is held by cutting card lists and cumulative-flow days, never by dropping a column, a column's counts or a field.

- A board still passes 1 MiB when its columns, with `cumulative_flow.days` thinned to two, reach the budget (1 MiB less the 16 KiB margin).
- That is about 0.6 KB per column across the per-column sections `cumulative_flow.columns`, `dwell.columns`, `blocked.columns` and `wip_age.columns` and two days of counts with short column names, more with long ones, so roughly a thousand to two thousand columns. The four card-list sections count at their emptied size.
- The response is then a `200` over 1 MiB, with every column and its counts, `cumulative_flow.days` thinned to the first and last day (`sampled: true`, `days_total`), the card lists left as `limit` cut them (not emptied, since no cut could bring it under the budget), and `dwell` and `blocked` whole.
- Below that point the lists are cut to fit as described above and the response stays under 1 MiB.
- This is accepted rather than fixed: a board's column count is not capped, and no per-column entry is cut or summarized, because either would remove response data. Use each section's own endpoint for such a board if one response is too large for the client.

**Permissions:** any board member (`viewer` and above), as on every `metrics/*` endpoint.

#### `GET /api/v1/boards/{id}/metrics/parents/`

*Added in 1.3 (#2754).* The parents of this board's cards that you can open: the choices for the [`parent_id` filter](#flow-metric-parent-filter), and whether `group_by=parent` has anything to show.

**Permissions:** any board member (`viewer` and above). A board you cannot access returns `404`. A parent on a board you cannot open is left out, never named or counted, so two members can get different lists.

**Query parameters:** none. The response is not paginated. The endpoint replays no history, so the [analytics limits](index.md#analytics-refusals-analytics_busy-analytics_timeout-analytics_too_large) (`analytics_busy`, `analytics_timeout`, `analytics_too_large`) do not apply to it.

```json
{
  "term": "Initiative",
  "term_plural": "Initiatives",
  "parents": [
    { "id": 118, "title": "Self-serve onboarding", "archived": false, "card_count": 6 },
    { "id": 97, "title": "Billing migration", "archived": true, "card_count": 2 }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `term` | string or null | The parent boards' singular name for a parent, when every listed parent's board sets the same one; otherwise `null`, including when the list is empty (say "Parent"). |
| `term_plural` | string or null | The same for the plural name, decided separately; `null` means say "Parents". |
| `parents` | array | Unarchived parents first, then archived ones, each group ordered by title |
| `parents[].id` | integer | The parent card's id: the value for `parent_id`. |
| `parents[].title` | string | The parent card's title. |
| `parents[].archived` | boolean | Whether the parent card is archived. |
| `parents[].card_count` | integer | That parent's live (unarchived) children on this board, whatever the range or other filters. |

**Yes, but:**

- **`parents`:** `[]` when there is none you can open.

### `GET /api/v1/boards/{id}/movements/`
Board-level movement history for all cards, sorted newest first.

**Permissions:** any board member (`viewer` and above).

**Pagination:** the standard [envelope](index.md#pagination), but the page size is fixed at 50 results and `page_size` is ignored. Use `offset` to page through results.

**Query parameters:**

| Parameter | Type | Description |
|---|---|---|
| `swimlane_id` | integer | Filter by the card's current swimlane |
| `to_column_id` | integer | Filter by destination column |
| `moved_by_id` | integer | Filter by the user who performed the move |
| `moved_after` | ISO date | Include movements on or after this date (e.g. `2026-01-01`), a day in the board's `time_zone` (UTC when `null`) |
| `moved_before` | ISO date | Include movements on or before this date, a day in the board's `time_zone` (UTC when `null`) |
| `parent_id` | integer | Only movements of cards whose parent is this card (*Added in 1.3*) |
| `exclude_type` | comma-separated string | Exclude movement types (e.g. `archived,unarchived` hides system events) |
| `offset` | integer | Pagination offset (default: `0`) |
| `export` | string | An export format (for example `csv`) |

**Yes, but:**

- **`parent_id`:**
    - A parent you cannot open (or that does not exist) returns an empty page, the same answer as a parent with no children on this board.
    - A non-integer returns `400` with `code: "invalid_query_param"`.
- **`exclude_type`:** *Changed in 1.3*: a value containing a NUL (0x00) character returns `400` with `{"detail": "exclude_type must not contain NUL (0x00) characters.", "code": "invalid_query_param"}`.
- **`offset`:**
    - A negative value is treated as `0`.
    - A value above `2^62` returns `400` with `{"detail": "...", "code": "invalid_query_param"}`.
- **`export`:**
    - It is served only when an enterprise movement export backend is registered (the board's `capabilities.movement_export` is `true`).
    - Without one it is ignored and the JSON page is returned.
    - It is in the OpenAPI schema since 1.3; the parameter is older.

`export_min_role` also applies to movement exports requested with `?export=<format>`: a caller below the threshold receives the same `403` with `code: "export_restricted"` as the board export, and each successful export is recorded in the [export history](#get-apiv1boardsidexport-history). Movement exports share the board export rate limit (20 exports/hour per authenticated user, scope `board_export`; `429 Too Many Requests` when exceeded). Ordinary movement reads are not rate limited by it.

*Changed in 1.3 (#2788):* `moved_after` and `moved_before` are days in the board's [`time_zone`](#get-apiv1boardsid), the same days the flow metrics bucket in, so a move the cumulative-flow `date` drill-down lists on a day is in this list filtered to that day. On a board in `Pacific/Auckland`, a move at 09:00 local time on 2 June (21:00 UTC on 1 June) matches `moved_after=2026-06-02&moved_before=2026-06-02`. A board whose `time_zone` is `null` keeps UTC days, as before.

With neither `moved_after` nor `moved_before`, the full history is returned (no default date cutoff). Results are always paginated to `page_size: 50`, so a missing date window can't cause a runaway query.

*(1.2+)* These return `400 Bad Request` with `{"detail": "...", "code": "invalid_query_param"}`:

- a `moved_after` or `moved_before` that is not a valid date (`YYYY-MM-DD`);
- a `swimlane_id`, `to_column_id` or `moved_by_id` that is not an integer, or is outside the signed 64-bit range.

For an id the detail reads `<param> must be an integer.` (*changed in 1.3*: it said "a positive integer", which `0` and negative ids never had to be). Earlier releases answered `500` for non-integer ids and unparseable dates; an id outside the signed 64-bit range matched nothing or errored, depending on the database. Values that were accepted before, such as an id of `0` (which matches nothing), are still accepted.

**Response**
```json
{
  "count": 142,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 1089,
      "card_title": "Fix login bug",
      "card_uid": "a1b2c3d4e5f60001",
      "from_column": 2,
      "from_column_name": "In Progress",
      "from_column_uid": "c0l0abc123456701",
      "to_column": 3,
      "to_column_name": "Done",
      "to_column_uid": "c0l0abc123456702",
      "from_swimlane": 1,
      "from_swimlane_name": "Acme Corp",
      "from_swimlane_uid": "sw1mabcdef123401",
      "to_swimlane": 1,
      "to_swimlane_name": "Acme Corp",
      "to_swimlane_uid": "sw1mabcdef123401",
      "moved_by": { "id": 3, "username": "alice", "display_name": "Alice Smith", "avatar_url": null },
      "moved_at": "2026-03-25T14:30:00Z",
      "movement_type": "move",
      "notes": "",
      "from_gates_passed": null,
      "from_gates_open": null,
      "to_gates_passed": null,
      "entry_unmet": null,
      "imported_from_username": null,
      "card_deleted": false
    }
  ]
}
```

Each result object fields:

| Field | Type | Description |
|---|---|---|
| `id` | integer | Movement record ID |
| `card_title` | string | The card's current title |
| `card_uid` | string | Card stable 16-char hex UID — still the original card's UID after the card is hard-deleted |
| `from_column`, `to_column` | integer / null | Column FK IDs (may be `null` if column was deleted) |
| `from_column_name`, `to_column_name` | string | Denormalized column names (preserved after deletion) |
| `from_column_uid`, `to_column_uid` | string | Denormalized column UIDs |
| `from_swimlane`, `to_swimlane` | integer / null | Swimlane FK IDs (may be `null` if swimlane was deleted) |
| `from_swimlane_name`, `to_swimlane_name` | string | Denormalized swimlane names |
| `from_swimlane_uid`, `to_swimlane_uid` | string | Denormalized swimlane UIDs |
| `moved_by` | object | User who performed the move — `{ id, username, display_name, avatar_url }` |
| `moved_at` | string | ISO 8601 timestamp |
| `movement_type` | string | One of `move`, `archived`, `unarchived` |
| `notes` | string | Optional notes recorded at move time |
| `from_gates_passed`, `from_gates_open`, `to_gates_passed` | integer / null | The [gate position](cards.md#new-read-fields) at each end of the movement (*Added in 1.3*) |
| `entry_unmet` | array / null | *Added in 1.3* (#2655). The [Warn record](cards.md#entry-requirements-since-13-1923) of unmet entry requirements, or `null` |
| `card_deleted` | boolean | Read-only, never `null`: `true` when the card was hard-deleted (*Added in 1.3*) |
| `imported_from_username` | string / null | `null` unless the record was created by a board import with history (*Since 1.2*) |

**Yes, but:**

- **`card_title`:** for a card that was hard-deleted, it is the title recorded on the movement (since 1.2; as of the upgrade or import for older rows).
- **`from_gates_passed`, `from_gates_open`, `to_gates_passed`:**
    - `null` where that end's column is not a gated stage.
    - A card's creation movement in a gated stage has `to_gates_passed: 0` (*changed in 1.3*; earlier rows keep `null`).
- **`card_deleted`:**
    - When `true`, `card_uid`/`card_title` are the snapshot stored on the movement and the card endpoints answer `404`.
    - `false` on a live card.
- **`imported_from_username`:**
    - For an imported record, `moved_by` is the importing user and this is the username the import file named (`""` when it named nobody).
    - History imported by earlier versions carries `null`, since the original name was not kept.
    - See [Imported history](../features/card-history.md#imported-history).

**Errors:** `404 Not Found` if the board does not exist or the caller has no access to it.

---

## Saved Filters

Saved filters are per-user filter presets on a board. Any board member (including viewers) can save and restore their own. Filters are private: no user can see or modify another's.

### `GET /api/v1/boards/{id}/saved-filters/`
List all saved filters belonging to the requesting user on this board.

**Response**
```json
[
  {
    "id": 1,
    "name": "My urgent cards",
    "state_json": { "priorities": ["urgent", "high"], "assigneeIds": [3] },
    "state_version": 1,
    "created_at": "2026-03-20T10:00:00Z"
  }
]
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Filter preset ID |
| `name` | string | User-defined name (unique per user per board, max 100 characters) |
| `state_json` | object | Filter state — see [shape](#state_json-shape) below |
| `state_version` | integer | Schema version of `state_json` (currently `1`; rows predating v1.1 backfill to `1`) |
| `created_at` | string | ISO 8601 timestamp |

### `POST /api/v1/boards/{id}/saved-filters/`
Create a new saved filter preset.

**Request**

| Field | Required | Description |
|---|---|---|
| `name` | ✓ | Filter name (max 100 characters, unique per user per board) |
| `state_json` | ✓ | Filter state object — see [shape](#state_json-shape) below |
| `state_version` |  | Schema version the client is writing (integer from 1 to 32767; defaults to `1`) |

**Yes, but:**

- **`state_version`:** clients should send `1`; the server accepts higher values unchanged so a mixed-version deploy does not lose the user's save.

#### `state_json` shape

The server rejects unknown top-level keys and type-checks each known key, but does not validate values semantically (the frontend must confirm, for example, that an `assigneeId` is a real user):

| Key | Type | Notes |
|---|---|---|
| `search` | string | Free-text search term |
| `assigneeIds` | integer[] | User IDs to include |
| `labelIds` | integer[] | Label IDs to include |
| `priorities` | string[] | Subset of `low`, `medium`, `high`, `urgent` |
| `dueDate` | string \| null | One of `overdue`, `today`, `this_week`, `none`, or `null` for "no filter" |
| `dueRange` | object | The Due date Custom range: `{from?, to?}` (*Added in 1.3*) |
| `blockedOnly` | boolean | `true` shows only blocked cards (manual or relation) (*Added in 1.3*) |
| `customFields` | object | Custom-field filter values keyed by numeric field id (digit string), at most 50 entries |
| `cardJoin` | string | How the card filters combine: `"and"` (every active filter must match) or `"or"` (any one may match) (*Added in 1.3*) |
| `labelJoin` | string | How the picked `labelIds` combine within the Label filter: `"and"` (a card must have all of them) or `"or"` (any one) (*Added in 1.3*) |
| `visibleCustomFieldFilterIds` | integer[] | IDs of custom-field filters shown in the filter bar, at most 50 |
| `laneFilter` | object | Rules that hide swimlanes by swimlane field values: `{items: [...]}` (*Added in 1.3*) |
| `subColumnIds` | integer[] | Show only cards in these sub-columns (*Added in 1.3*) |
| `trackStates` | string[] | Show only cards with at least one track on their own stage in one of these states: `done`, `open`, `not_applicable` (*Added in 1.3*) |
| `parentFilter` | string \| integer | The Parent filter on a child board: `"any"`, `"none"` or a parent card's id (*Added in 1.3*) |
| `parentLaneFilter` | integer | The Parent lane filter on a child board: a lane id on a parent board (a positive integer) (*Added in 1.3*) |
| `plannedFilter` | string | The Planned filter on a child board: `"hide"` (leave planned children out) or `"only"` (only planned children) (*Added in 1.3*) |
| `entryFilter` | string | The Entry requirements filter: `"unmet"` or `"overridden"` (*Added in 1.3*) |

**Yes, but:**

- **`dueRange`, bounds:** each is a calendar date `YYYY-MM-DD`, both inclusive. Either key may be left out for an open range; no other key is accepted.
- **`dueRange`, bad bound:** a bound that is not a real date (`2026-02-30`, `20260301`, an empty string) is a `400` with `state_json.dueRange must be an object with optional "from" and "to" dates (YYYY-MM-DD).`
- **`dueRange`, matching:** the server does not order the bounds: a `from` after `to` is saved and matches nothing. Matched in the browser on each card's `due_date`.
- **`dueRange`, separate key:** it is separate from `dueDate` so a client that predates it reads a saved range as no due-date filter.
- **`customFields`, value shapes:** each value is `{kind: "text", query}`, `{kind: "number" | "date", equals}` (strings), or `{kind: "choice" | "multi_choice", values}` (at most 50 strings). Strings are capped at 500 characters.
- **`customFields`, number ranges:** *added in 1.3*: a `number` value may also carry `op`, one of `eq` (the default when absent), `between`, `empty` or `not_empty`, and `min` / `max` strings. A `between` needs a non-blank `min` or `max`. One empty bound means "at least" or "at most", both bounds are inclusive, and `min` greater than `max` is accepted (it matches no card).
- **`customFields`, number `equals`:** every number value still carries `equals`, and it must be `""` for any op other than `eq`. An unknown `op` returns `400`.
- **`customFields`, number `equals` rule:** *changed in 1.3*: a non-empty `equals` with `between`, `empty` or `not_empty` is a `400` with `state_json.customFields number equals must be empty unless op is eq.`, so an older client never reads a range as an exact match. An entry a 1.3 alpha stored against this rule still lists unchanged.
- **`customFields`, other ops:** *added in 1.3*: `date`, `text`, `choice` and `multi_choice` values may carry an `op` too, and absent `op` keeps the legacy meaning (a saved entry stays valid).
- **`customFields`, legacy key:** a non-legacy `op` must carry the legacy key empty (`equals: ""`, `query: ""`, `values: []`) so an older client reads it as inactive, not as a wrong filter. A `date`, `text`, `choice` or `multi_choice` entry that sets `equals`, `query` or `values` together with a non-legacy `op` is a `400` with a plain-string `detail`. The `number` entry follows the same rule (above).
- **`dueRange`, absent:** optional; absent means no range.
- **`blockedOnly`:** absent means `false`.
- **`cardJoin`:**
    - Optional; absent means `"and"`.
    - Any other value (including a non-string) is a `400` with `state_json.cardJoin must be "and" or "or".`
- **`laneFilter`:** absent means no lane filter.
- **`subColumnIds`:**
    - The ids come from a column's `sub_columns`; at most 50 integers.
    - Absent means no sub-column filter.
- **`trackStates`:** absent means no track-state filter.
- **`plannedFilter`:**
    - Optional; absent means Any.
    - It is matched in the browser on each card's own `planned` field, so it names no column.
    - Any other value is a `400`.
- **`entryFilter`:**
    - `"unmet"` shows cards that don't meet their column's entry requirements in their lane; `"overridden"` shows those overridden into their current column.
    - Optional; absent means Any.
    - It is matched in the browser.
    - Any other value (including a non-string) is a `400` with `state_json.entryFilter must be "unmet" or "overridden".`
- **`customFields`, `date`:** `{kind, equals, op?, min?, max?, preset?}`. `op` is `eq` (the default), `between` (needs a non-blank `min` or `max`), `before` (needs `max`), `after` (needs `min`), `empty`, `not_empty` or `relative` (needs `preset`, one of `overdue`, `today`, `next_7`, `last_30`).
- **`customFields`, `text`:** `{kind, query, op?, operand?}`. `op` is `contains` (the default), `exact`, `starts` (both need a non-blank `operand`), `empty` or `not_empty`.
- **`customFields`, `choice`:** `{kind, values, op?, operands?}`. `op` is `in` (the default), `not_in` (needs at least 1 operand), `empty` or `not_empty`.
- **`customFields`, `multi_choice`:** `{kind, values, op?, operands?}`. `op` is `any` (the default), `all`, `none` (both need at least 1 operand), `empty` or `not_empty`.
- **`customFields`, limits and errors:** `operands` has at most 50 strings; `min`, `max`, `operand` and `preset` are strings of at most 500 characters. An unknown `op`, a missing required operand or bound, or an unknown `preset` is a `400` with a plain-string `detail`.
- **`customFields`, dimension fields:** *added in 1.3*: a `choice` value, used for a dimension field, may also carry `resolutions` (distinct strings from `open`, `not_set`, `done`, `not_applicable`), `unassigned` (boolean) and `stale` (boolean), all optional. A `{kind, values}` entry saved earlier stays valid. Unknown keys on a `choice` or `multi_choice` entry are ignored, as before 1.3, and so are these three keys on a `multi_choice` entry.
- **`laneFilter`, size:** at most 20 items and 50 rules in all. A group is `{kind: "group", id, join, rules: [rule, ...]}`; groups do not nest.
- **`laneFilter`, rule shape:** `{kind: "rule", id, join, field, op, value?, values?, min?, max?}`. `id` is a non-negative integer, and `join` is `"and"` or `"or"` (ignored on the first).

    `value` / `min` / `max` are strings of at most 500 characters. Unknown keys are rejected.

- **`laneFilter`, `field`:** a swimlane field id, `null` (not chosen yet), or one of the built-ins below.
- **`laneFilter`, `"name"` and `"contact_email"`:** *added in 1.3*: the lane's built-in name and contact email, matched as text; they take no `between`, `min` or `max`.
- **`laneFilter`, `"lane"`:** *added in 1.3*: one swimlane by id. It takes `is` / `is_not` with a `value` that is the swimlane id as a string of at most 10 ASCII digits no larger than 2147483647, for example `"42"` (a JSON number is rejected), and no `values`, `min` or `max`.

    An absent or `""` `value` is accepted as a rule not finished yet. A client drops a rule on a swimlane the board no longer has, and a client that predates `"lane"` rules drops every one.

- **`laneFilter`, `"health_status"`:** *added in 1.3*: the lane's effective health status. It takes `is` / `is_not` with a `value` of `on_track`, `at_risk` or `off_track`, or `is_set` / `is_empty` with no `value`, `min` or `max`. Any other op or value is rejected, except that an absent or `""` `value` on `is` / `is_not` is accepted as a rule not finished yet, which the client ignores.
- **`laneFilter`, `op`:** one of `is`, `is_not`, `between`, `contains` (*added in 1.3*, for text and URL fields), `is_set` and `is_empty` (*added in 1.3*, valid only on `health_status`), `not_contains` and `wildcard` (*added in 1.3*, text and URL fields: a case-insensitive negative substring match, and a match of any part of the value where `*` is any run of characters and `?` one character). The op list only grows; a client drops a rule whose op it does not know.
- **`laneFilter`, text ops:** a `contains`, `not_contains` or `wildcard` rule must carry a `value` string (empty while the user has not typed yet) and no `min` or `max`.
- **`laneFilter`, checkbox and multi-select:** *added in 1.3*: a rule on a **checkbox** swimlane field uses `is` with a `value` of `"true"` or `"false"` (a lane with no stored value counts as `"false"`). A rule on a **multi-select** field uses `is` or `is_not` with a `value` holding one entry.

    The server checks the shape and not the field's type, and neither type takes `is_set` or `is_empty`. A client that does not know these types treats such a rule as unusable and ignores it.

- **`laneFilter`, several entries:** *added in 1.3*: a multi-select rule may instead name several entries in `values`, a list of 1 to 100 non-empty strings (the most choices a multi-select field may have) of at most 500 characters each. `is` matches a lane holding any of them and `is_not` a lane holding none of them; a lane with no value fails `is` and passes `is_not`.
- **`laneFilter`, `values` rules:** `values` is valid only with `is` or `is_not` on a swimlane field id (not a built-in or `null`) and never together with `value`, `min` or `max`; any other use is a `400`. As with `value` on a custom field, the server does not check entries against the field's choices; an entry no lane holds matches nothing.
- **`laneFilter`, older clients:** clients write a one-entry rule as `value`, so a single-value rule keeps its shape, and `value` is never removed. A client that predates `values` reads only `value`, so it sees a `values` rule as unfinished and ignores it rather than applying part of it.
- **`laneFilter`, `hideUnmatched`:** *added in 1.3*: an optional boolean beside `items` that hides lanes with no matching card while a card filter is active. It is a setting, not a rule, so `{items: [], hideUnmatched: true}` is valid.
- **`labelJoin`:**
    - Optional; absent means `"and"`, so filters saved earlier keep their results. Matched in the browser.
    - Any other value (including a non-string) is a `400` with `state_json.labelJoin must be "and" or "or".`
- **`parentFilter`:**
    - `"any"` is cards with a parent, `"none"` is cards without one, and an id is a positive integer. Absent means any card.
    - The server checks the shape only; the client matches it on each card's `parent`, so an id that names a card the viewer cannot open matches nothing.
- **`parentLaneFilter`:**
    - The server checks the shape only; the client matches it on each card's `parent.swimlane_id`, so a lane of a parent the viewer cannot open matches nothing.
    - Absent means any card. Any other value is a `400`.

All keys are optional. The total serialized size of `state_json` must not exceed 64 KB. String values (`search`, custom-field `query`, `equals`, `min`, `max`, `operand`, `preset`, `values` and `operands` entries, and lane-rule `value`, `values` entries, `min`, and `max`) must not contain NUL (0x00) characters; they return `400`.

**Compatibility:** the number `op`, `min` and `max` keys are additive and follow the 1.0+ API stability rules: the op list only grows, and `equals` is never removed or retyped.

A client released before 1.3 reads only `equals`, so it treats a range, "is empty" or "has a value" entry (whose `equals` is `""`) as no filter on that field. It keeps the `op`, `min` and `max` keys when it saves a preset again, unless the user edits that field's filter in the old client, which rewrites the entry as `equals` only.

**Dimension filter keys (#2653, *Added in 1.3*):** a `choice` entry may carry `resolutions`, `unassigned` and `stale` next to `values`:

```json
{
  "state_json": {
    "customFields": {
      "12": {
        "kind": "choice",
        "values": ["Platform"],
        "resolutions": ["open", "not_set"],
        "unassigned": true,
        "stale": false
      }
    }
  }
}
```

| Key | Type | Description |
|---|---|---|
| `resolutions` | string[] | Distinct values from `open`, `not_set`, `done`, `not_applicable` (at most 4) |
| `unassigned` | boolean | Narrows to cards that are open or not set and have no plan owner |
| `stale` | boolean | Narrows to cards whose dimension is open or not set and unchanged for the board's `staleness_threshold_days` or more |

The server checks shape only and does not check the keys against the field. The client applies them to dimension fields.

Matching is client-side: `resolutions` and the exact `values` are OR-ed, then `unassigned` and `stale` narrow the result. Additive, so older `{kind, values}` entries and clients are unaffected.

**Due date Custom range (#2742, *Added in 1.3*):** `dueRange` is optional and additive. The client writes `dueDate: null` alongside it; the server does not enforce that pairing.

```json
{
  "state_json": {
    "dueDate": null,
    "dueRange": { "from": "2026-03-01", "to": "2026-03-31" }
  }
}
```

`{"from": "2026-03-01"}` (no end) and `{"to": "2026-03-31"}` (no start) are valid. A malformed `dueRange` returns `400` with the message given in the `dueRange` row above. A filter saved without `dueRange` reads back unchanged.

**Errors:** `400 Bad Request` with the error body `{"detail": "..."}` if:

- name is empty or exceeds 100 characters;
- a filter with the same name already exists for this user on this board;
- `state_json` contains unknown keys or wrong-typed values;
- `state_version` is not an integer between 1 and 32767;
- (since 1.3) a `choice` entry's `resolutions` is not a list of distinct values from `open`, `not_set`, `done`, `not_applicable`, or `unassigned` / `stale` is not a boolean;
- (since 1.3) a `laneFilter` rule on `"lane"` uses an op other than `is` / `is_not`, carries `values`, `min` or `max`, or has a `value` that is neither `""` nor a swimlane id as described for `laneFilter` above. The server does not check that the id names a swimlane on the board.

### `DELETE /api/v1/boards/{id}/saved-filters/{filter_id}/`
Delete a saved filter preset. Only its owner can delete it; deleting another user's filter returns `404 Not Found`.

---

## Export & Import

### `GET /api/v1/boards/{id}/export/`
Export the board. CSV is the default; append `?format=json` for a JSON dump. `?format=csv` returns the same CSV bytes as omitting `format` whenever `Accept` is absent or allows `application/json` or `*/*`.

- Under `format=csv` and `format=json`, error responses (`401`, `403`, `404`, `406`, `429`) are JSON.
- `Accept: text/csv` alone returns `406 Not Acceptable` on the CSV paths, with or without `format`, because no renderer serves `text/csv`. Send `*/*` or omit `Accept`.
- With `format` omitted and a browser `Accept` (`text/html`), or with `format=api`, errors render as HTML from the browsable API.

**Query parameters**

| Parameter | Values | Default | Description |
|---|---|---|---|
| `format` | `csv`, `json`, `zip` | `csv` | Response format; `zip` is <span class="vb-version" title="Added in 1.3">1.3+</span> |

**Yes, but:**

- **`format`:**
    - Other values such as `xml` return `404 Not Found` from the API's format negotiation.
    - `csv` is accepted since 1.2; earlier versions returned `404` for it, so omit `format` to target older servers.
    - Omit it, or send `csv`, for CSV; send `json` for the JSON dump.
    - Send `zip` for the [export with files](#get-apiv1boardsidexportformatzip).

Both formats are file downloads (`Content-Disposition: attachment`): CSV as `text/csv`, JSON as `application/json`.

The suggested filename is `<board-slug>-<YYYYMMDD>-<HHMM>.<csv|json>`, for example `my-board-20261120-1430.json` (`board` when the name has no slug characters). The date and time are the moment of export in the caller's profile timezone, or UTC when the profile has none or it is not a valid zone. Before this change the name carried only the server date (`my-board-2026-11-20.json`); do not parse it, since the filename is a suggestion for the browser.

**Rate limit:** 20 exports/hour per authenticated user (scope: `board_export`). Exceeding the limit returns `429 Too Many Requests`.

Requires board membership; a caller with no access gets `404 Not Found`, as for a missing board. A member whose role is below the board's `export_min_role` gets `403 Forbidden` with body `{"detail": "...", "code": "export_restricted", "min_role": "<threshold>"}`. Owners and site admins always bypass the threshold.

**CSV columns:** `Card ID`, `Title`, `Description`, `Column`, `Swimlane`, `Priority`, `Assignee`, `Labels`, `Due Date`, `Weight`, `Created At`, `Created By`, `Last Moved At`, `Movement Count`, `Movement History`, then the custom field columns below, then `Sub-column`, then `References` last

`Sub-column` <span class="vb-version" title="Added in 1.3">1.3+</span> is the name of the [sub-column](../features/sub-columns.md) the card sits in, and empty when its column has none. It comes after every other column, so no earlier column moves. The CSV importer ignores it and creates no sub-columns, so a board imported from CSV has none; use the JSON export to keep sub-columns and each card's position in them.

`References` <span class="vb-version" title="Added in 1.3">1.3+</span> (#2897) is the card's references in panel order, each as `<title> <<url>>` (the bare URL when the title is empty or equals the URL), joined with `; `, and formula-sanitized as one cell. It is the last column, so no earlier column moves. The CSV importer ignores it, like `Sub-column`; use the JSON export or the export with files to keep references.

`Movement History` is a semicolon-separated list of pipe-delimited records: `<timestamp>|<from_column>|<to_column>|<moved_by>`. Since 1.2, a record created by a board import with history has `<moved_by>` followed by ` (imported, originally <name>)`, or ` (imported)` when the import file named nobody.

Any `|`, `;` or line break in that source name is written as a space, so the record keeps its four parts. Since 1.3, when a column has been deleted, `<from_column>` and `<to_column>` come from the movement's saved column-name snapshot instead of being empty.

Since 1.2, one column is **appended** per [custom field](#custom-fields-since-12) on the board, in display order, headed `Custom: <field name>`. The fixed columns keep their positions, so index-based consumers are unaffected, and the prefix keeps a field named `Title` from colliding with a built-in header. A [multi-select](#multi-select-fields) value is written as its entries joined with `"; "`.

Also since 1.2, one column is appended per [swimlane custom field](#swimlane-custom-fields-since-12), after the `Custom: ` block, headed `Swimlane Custom: <field name>`. A row field's value repeats on every card row of its swimlane, so the CSV stays one row per card.

The distinct `Swimlane Custom: ` prefix (rather than reusing `Custom: `) is required: a card field and a row field may share a `name`, and a shared prefix would produce identical headers. A field with `is_admin_only: true` produces no column for an exporter below `admin`, so its existence is not disclosed (the rule `contact_email`/`notes` already follow in this export).

A [dimension](../features/dimension-fields.md#dimension-fields-13)'s value is an ordinary `Custom: <field name>` column. Its [plan](cards.md#dimension-plans-since-13) (owner, next action, target date) has no column, by decision (#2715; see [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)). The JSON export carries plans.

### `GET /api/v1/boards/{id}/export/?format=json`
Export the board as JSON (`application/json`). Same permissions as the CSV variant: board membership and the `export_min_role` threshold. Owners and site admins always bypass.

**Rate limit:** 20 exports/hour per authenticated user (scope: `board_export`). Exceeding the limit returns `429 Too Many Requests`.

**Response shape:**

The top-level `schema_version` is always `2` in every export since 1.0.0-rc.11, so in every 1.x release. The importer reads versions 0 (pre-1.0, no field present), 1, and 2. Version 2 adds `archived_at` per card, `movement_type`, movement `notes`, and comment `created_at`.

Version history (owner rule, #2973): a key that is removed, renamed, becomes required or changes meaning bumps `schema_version`; an additive key that an older importer ignores and a newer one defaults stays in the current version. Every earlier version stays importable, and the test suite imports a fixture file of each (`backend/boards/tests/fixtures/board_export_v<N>.json`).

| `schema_version` | Written by | Change |
|---|---|---|
| 0 | pre-1.0 releases before 1.0.0-rc.9 | No `schema_version` key. |
| 1 | pre-1.0 only: `seed_template_boards --export` and the seed files of 1.0.0-rc.9 and rc.10 | Board, columns, swimlanes, labels and cards, with assignees and activity |
| 2 | 1.0.0-rc.11 and later, so every 1.x release including 1.0.0 | Adds `archived_at` per card, `movement_type`, movement `notes` and comment `created_at` |

**Yes, but:**

- **Version 1:** no released 1.x version writes it.
- **Version 2:** every later key is additive within 2.

Since 1.3 the payload also carries these keys, after the staleness keys:

- `allowed_priorities` (list of priority values, deprecated like the board field);
- `enforce_wip_limits`, `enforce_wip_hard`;
- `card_density` (`comfortable`, `standard` or `dense`);
- `show_wip_at_limit` and `show_row_chip_field_names`, then `always_show_column_rules` (since 1.3).

The staleness keys are `staleness_threshold_days` (1 to 36500 with a stored `0` kept) and `stale_warning_pct` (0 to 100); see the Staleness paragraph under [Export and import](#export-and-import). The additions are additive: `schema_version` stays `2`.

Import restores them, validated as the board `PATCH` validates them: a value out of range or of the wrong type fails the import with `400` naming the key, and an absent or `null` key keeps the default, which is how an earlier export imports. `export_min_role` is never exported, and an import ignores it if a file carries it: the imported board starts at the default. See [What a JSON backup carries](../features/export-import.md#what-a-json-backup-carries).

Each card also carries `movements` (`{from_column, to_column, from_swimlane, to_swimlane, moved_by, moved_at, notes, movement_type}`, one per `CardMovement`) and `activities` (`{event_type, from_value, to_value, actor, created_at}`, one per `CardActivity`) arrays, mirroring the [movements](cards.md#history) and [activities](cards.md#history) endpoints. `moved_by`/`actor` are usernames, not user objects, and `null` once the acting user is deleted. All keys added below are additive; `schema_version` stays `2`.

- **`imported_from_username`** (since 1.2): on both movements and activities; `null` for history recorded on the board, and the source username for a row that came from an earlier import. Each card's `comments` (`{author, body, created_at}`) carry it too since 1.2, with the same meaning.
- **`edited_at`** (since 1.3): on each comment, `null` if never edited. On import a missing `edited_at` is `null`; a present one must be `null` or a string naming a real date or time, otherwise the import fails with `400`.
- **`body_format`** (since 1.3): on each comment, `"plain"` or `"markdown"`. On import a missing or `null` `body_format` is `"plain"` and any other value than those two fails the import with `400`. A `"markdown"` body that breaks the [rich comment rules](cards.md#rich-comments) is kept word for word but stored as `"plain"`, so nothing in it renders.
- **`item_text`** (since 1.3): on each activity; `null` except as follows. It holds the checklist item's text on `checklist_item_assigned` and `checklist_item_due_changed` entries, the custom field's name on `custom_field_changed` entries and on the dimension plan entries, and the other card's title on `relation_added` and `relation_removed` entries. On import a missing `item_text` is `null`; a present one must be `null` or a string of at most 500 characters, otherwise the import fails with `400`.
- **`assigned_by`** (since 1.3): on each activity, the username of who assigned the card on an assignee `override_used` entry, `null` otherwise. Import ignores it: like `actor`, history is not attributed to an account on the file's word, so an imported override entry names no assigner.
- **`column_name`** (since 1.3): on each activity, the name of the column the override applied to (a move's destination, otherwise the card's own column) on an `override_used` entry, `null` otherwise. Import restores it on `override_used` entries only; a present value must be `null` or a string of at most 255 characters, otherwise the import fails with `400`.
- **Deleted columns and swimlanes** (since 1.3): a movement whose column or swimlane was deleted carries its recorded name instead of `null`.

On import with `history` on, every movement and activity entry is recorded under the importing user and keeps the file's time. Its source name is kept as text in `imported_from_username`: the entry's own value when the file has one (a re-exported import), otherwise its `moved_by` / `actor`, or `""`.

Only `assignee` is resolved to an account; source names never are. `imported_from_username` must be a string or `null`, at most 150 characters, with no NUL characters.

Since 1.2, import also restores each card's `created_at` from the file, whatever the `history` option. It is used when it is not in the future and, with `history` on, not later than the card's first imported history entry (movement, activity or comment).

Otherwise, or when the field is absent or unusable, the card is dated to the import. A bad `created_at` does not reject the file.

Comments (with `comments` on) work the same way since 1.2: each is posted under the importing user, keeps the file's `created_at`, and keeps its source name in `imported_from_username`: the comment's own value when the file has one, otherwise its `author` (a string; any other value is ignored, as before), or `""`. An `author` is never resolved to an account, and one over 150 characters is cut to 150. The same `imported_from_username` validation applies.

Since 1.2 the payload also carries the board's `custom_fields` schema and each card's `custom_field_values`, keyed by field name. Both are **additive**: `schema_version` stays `2`. JSON import restores both (see [Custom fields on import](#custom-fields-on-import)).

Since 1.3 each card also carries `custom_field_values_changed_at`, keyed the same way: when each value last changed, as an ISO 8601 timestamp or `null` when unknown. JSON import restores it with the value, so a moved board keeps each dimension's age in state; a missing, malformed or future time imports as `null`.

A file without the key imports every value with `null`. CSV export and import do not carry it.

Since 1.3 each card also carries `dimension_plans`: `{ "<dimension name>": { "owner": "<username>" | null, "next_action": "<text>", "target_date": "YYYY-MM-DD" | null } }`, one entry per planned [dimension](../features/dimension-fields.md#dimension-fields-13). Additive; `schema_version` stays `2`.

JSON import restores plans with the `cards` option, recorded as updated by the importer:

- The owner resolves like a card's `assignee` (only users the importer can already see); an owner that does not resolve imports as `null` (Unassigned).
- An entry naming no imported dimension field, or whose `next_action` is not a string of at most 200 characters, is dropped. A `target_date` that is not `YYYY-MM-DD` imports as `null`, and an entry left empty is not stored.
- Each entry counts toward the 50,000-row limit, a card's map holds at most 30 entries (`400` `limit_exceeded` over it), and each `owner` counts toward the 1,000 distinct-username limit and must be at most 150 characters.

CSV export and import do not carry plans, and board templates carry none, by decision (see [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)): a CSV import creates no dimension field for a plan to attach to, and a template creates no cards. JSON is the format that carries plans.

Also since 1.2, each card carries `external_ref` (`{ provider, ref, url }`, or `null` when unset). On import it is restored after validation against the same rules as the card API; invalid entries are silently dropped. CSV export and import do not carry it.

Since 1.3, each card also carries its [manual blocked state](cards.md#block-and-unblock-since-13):

- `blocked_at` (ISO 8601 or `null`);
- `blocked_reason` (`""` when not blocked);
- `blocked_until`: the waiting date or `null`; dropped on import without a `blocked_at`, and cut to 90 days from today when later;
- `blocks`, the full block history oldest first: `{blocked_at, blocked_by, reason, unblocked_at, unblocked_by, resolution, column, imported_from_username, category}`. `category` (*added in 1.3*) is `internal`, `external` or `null`, and a file without it imports uncategorized. `blocked_by`/`unblocked_by` are usernames, and `column` is the name of the column the block started in.

Additive: `schema_version` stays `2`, and an importer that predates these keys ignores them. The `blocked` and `unblocked` activity entries ride in `activities` as usual.

**On import:**

- The card's current block (`blocked_at`/`blocked_reason`) is restored whatever the `history` option, as card state like `archived_at`.
- The closed entries of `blocks` are restored only with `history` on, attributed to the importing user with the file's `blocked_by` kept in `imported_from_username`, keeping their times and resolution.
- An open entry in `blocks` is not restored as such: the card's own `blocked_at` decides whether it is blocked, so the card and its open block cannot disagree.
- The current block's `category` is taken from the file's last open `blocks` entry whatever the `history` option.
- An entry without a valid `blocked_at`, or that ends before it starts, is dropped.
- A reason is required, as on the [block endpoint](cards.md#block-and-unblock-since-13): a card with `blocked_at` but a missing or blank `blocked_reason`, or a `blocks` entry with a `blocked_at` but no reason, makes the import fail with `400` naming the card and entry, rather than importing a block with no reason. Reasons and resolutions are trimmed.
- `blocks` is capped at 1000 entries per card and its text values at 500 characters. CSV export and import do not carry it.

Also since 1.2, each swimlane object carries `custom_field_values` (keyed by [swimlane custom field](#swimlane-custom-fields-since-12) name), and a top-level `swimlane_custom_fields` array carries that schema. These are separate keys from the card-level pair because they are independent per-board sets on different objects.

Both are additive, and JSON import restores them. A definition with `is_admin_only: true`, and any value under it, is omitted for a caller below `admin`, the same gate this export applies to a swimlane's `contact_email` and `notes`.

Since 1.3, a top-level `deleted_card_history` array, after `cards`, carries the retained history of hard-deleted cards: their movements (since 1.2) and activities (since 1.3). There is one entry per deleted card, ordered by its first record: `{card_uid, card_title, movements, activities, blocks, gate_transitions}`.

- `card_uid` is the deleted card's UID, `card_title` the newest title recorded on its rows, and the four lists have exactly the shape of a card's own lists, oldest first.
- `blocks` and `gate_transitions` (since 1.3) are the deleted card's retained [block](cards.md#block-and-unblock-since-13) and gate transition records; a gate transition's `movement_index` points into the same entry's `movements`.
- A block that was still open when the card was deleted is exported open (`unblocked_at: null`).
- A movement whose column or swimlane was deleted too carries the name recorded with it instead of `null`.
- The array is empty when no card was hard-deleted. Additive: `schema_version` stays `2`, and an importer that predates the key ignores it.

It is readable by whoever may export the board, under the same `export_min_role` gate: Board History already shows these movements to every member. The CSV export does not carry it, by decision (see [Decision record](../adr/0017-csv-deleted-card-history.md#csv-deleted-card-history)): a CSV row is a card and the CSV importer would create a card from it. JSON is the export for the complete history.

On JSON import with `history` on, each entry's movements, activities, blocks and gate transitions are restored as the new board's retained history of a deleted card: no card, the entry's `card_uid` and `card_title`, attributed to the importing user with the file's `moved_by` / `actor` / `blocked_by` kept in `imported_from_username`, like every other history entry.

- Unlike a live card's list, an open block is restored open, because a deleted card has no `blocked_at` of its own to decide it; as on the source board, it does not count toward blocked time.
- Blocks without a usable `blocked_at` or that end before they start, and gate transitions with an unknown `kind`, are dropped, as on a live card.
- With `history` off they are skipped and counted in `import_summary.skipped.movements` / `activities` / `blocks` / `gate_transitions`.
- Entries are validated like a card's lists (same per-entry caps, text limits, timestamp rule and block `reason` rule, and they count toward the 50,000-row and 1,000-username limits). An entry without `blocks` or `gate_transitions` (a file from an earlier 1.3 build or before) imports as before.
- `card_uid` must be `""` or 16 lowercase hex characters, `card_title` at most 500 characters, and the array holds at most 10,000 entries. A malformed entry makes the import fail with `400` naming it.

Since 1.3, a top-level `relations` array, last in the payload, carries the board's [card relations](cards.md#relations-since-12): `{from, kind, to}`, where `kind` is `blocks` ("`from` blocks `to`") or `relates_to` (symmetric, written lower card id first), and `from` / `to` are **0-based indexes into this file's `cards` array**.

A card in the file has no other key: it carries no id or UID, and a title (even with its swimlane) need not be unique, while the importer creates the cards in file order, so an index names the same card in the file and on the new board. This follows the file's existing cross-reference, a gate transition's `movement_index`.

- A tool that reorders, inserts or removes entries of `cards` must rewrite `relations` to match.
- Cards are in `position` order, ties by card id, so the indexes are reproducible.
- Additive: `schema_version` stays `2`, the key follows the 1.x compatibility rules like every other export key, and an importer that predates it ignores it. It is `[]` when the board has no relations.
- Archived cards are in `cards`, so relations to them are kept.

On JSON import, relations are restored after the cards are created, with the `cards` option (with `cards` off they are counted in `import_summary.skipped.relations`), under the importing user. A file without `relations` imports without relations.

- `relations` must be an array (otherwise `400`) of at most 10,000 entries (`400` with code `limit_exceeded`), and each entry counts toward the 50,000-row limit.
- Its entries are lenient, like `external_ref`: an entry that is not an object, has an unknown `kind`, names an index that is not an integer or is outside `cards`, or relates a card to itself is dropped, not fatal.
- So is any entry the [relations API](cards.md#relations-since-12) would refuse: a duplicate, the reverse of a `relates_to` already listed, and the second half of a direct `blocks` cycle (A blocks B and B blocks A; the first listed is kept).
- Dropped entries are not counted in `skipped`.

<a id="board-members-in-the-json-export"></a>

Since 1.3 (#1441), a top-level `members` array, after `relations`, lists the board's direct members as `{"username": ..., "role": ...}`, sorted by username, where `role` is `admin`, `member`, `collaborator` or `viewer`. It carries what `/full/` `members` already shows every reader of the board, so every role that may export gets it: no email, no moderator or site-admin flag, and only direct memberships of active accounts (not access through a group, the owner's implied access or all-content access). Additive: `schema_version` stays `2` and an importer that predates it ignores it.

On JSON import the list is ignored unless the import option `import_members` is `true` (below). With it, each entry is matched by username, case-insensitively, against the same pool as assignees (Rule 5: the importer, people who share a board or group with them, and the target group; any active account for a site admin or an all-content user), never by email.

- A matched person is added with the file's role, except that `admin` is added as `member`: an import never grants admin, so promote people afterwards under **Members**.
- No membership is written for the importer (who stays the board's admin), for a person with all-content access, or, when importing into a group, for a person whose group role already gives them that role or higher on the board.
- Each person added gets the same `board_invite` notification as an ordinary member add, with the same opt-out.
- `members` must be an array whether or not the option is on (otherwise `400`). With the option on it may hold at most 1,000 entries (otherwise `400` with code `limit_exceeded`); off, its length is not limited, because nothing reads it.
- Its entries are lenient: one that is not an object, has no username, names a role outside the four, or repeats an earlier username is skipped and counted.

The design and its threat model: [Decision record](../adr/0021-member-export-import.md#member-export-import) (proposed, owner sign-off pending).

`import_summary.notices` (since 1.3, #2973, JSON import only) is an array of strings: facts about the restore that lost nothing from the file. It currently holds one entry, that the board's export restriction (`export_min_role`) was reset to the default because a file does not carry it. Unlike `warnings`, it is present on every JSON import; clients should ignore unknown entries.

Both export formats read the card rows in chunks of 500 (since 1.3): the cards and their related rows (movements, comments and the rest) are fetched from the database one chunk at a time rather than for the whole board at once.

- **CSV** (since 1.3): the response is also streamed, one chunk of cards at a time, so the memory used to build it is bounded by the chunk rather than the board (bytes a slow client has not yet read still wait in the reverse proxy's or server's buffer). The bytes are the same as before; the response has no `Content-Length` header.
- **JSON:** not streamed and stays whole by decision. Its document is built in memory before the response is sent (the `relations` indexes and `deleted_card_history` depend on every card having been read), so only its database rows are bounded by the chunk, and `relations` is read in one pass.
- **`deleted_card_history`:** each record type is read in chunks of 500 the same way (since 1.3), so a type with 500 rows or more adds the same id-list and per-chunk queries; the section's entries are still built whole.
- **Query count:** a board of fewer than 500 cards reads its cards in the same queries as before chunking. One of 500 cards or more adds one query for the ordered list of card ids and, per further chunk, one card query plus one per related collection.
- **Concurrent changes:** no snapshot is held across chunks, but cards come in the order of that id list, so no card appears twice and a card that exists throughout the export is never skipped, even if cards move meanwhile. A card deleted while the export runs may be left out, and one deleted after it was exported is not also listed in `deleted_card_history`.
- **Size:** there is no size limit, so a board that exported before still exports.

Because the CSV is streamed, an error after the first chunk (a database outage, for example) cannot change the `200` status already sent. The server logs `CSV export of board <id> failed after the response started` and stops without terminating the body, so the download stays unfinished until the client or reverse proxy times it out, and fails. Treat a CSV download that did not complete as incomplete.

A reverse proxy must speak HTTP/1.1 to the backend to detect a response cut off by a server restart. The bundled nginx (1.30) does by default, while with HTTP/1.0 upstream, a streamed body ends when the connection closes and a partial file can look complete (set `proxy_http_version 1.1` on an older nginx). An error in the first chunk is still a `500`.

Since 1.3 (#1101), each column object also carries its [policy](#column-policy-since-13) (`null` when it has none). Additive: `schema_version` stays `2`, and JSON import restores it after checking it like the column API does.

Since 1.3, the payload also carries the board's `parent_name_singular`, `parent_name_plural` and `cards_can_have_children`. Additive: `schema_version` stays `2`.

- JSON import restores them on the new board, applying the same rules as a `PATCH` (names are trimmed, at most 24 characters, and refused with `400` if they contain control, zero-width or bidi characters; `cards_can_have_children` must be a boolean).
- A file without the keys imports with the defaults (empty names, flag off). See [Export & import](../features/export-import.md#export-import).
- CSV import and export carry no board settings and are unchanged.
- Parent/child links, planned children (`needed_at_column`, `planned_released_at`), the removed-link record and `default_child_board` are not in a single board's export, so an imported board with the flag on starts with no links. [A group's export](groups.md#group-export) carries them between its boards (see [Decision record](../adr/0020-parent-links-export-import.md#parent-links-export-import)).

Since 1.3 (#2761), the payload also carries these board settings, all additive (`schema_version` stays `2`; a file without the keys imports with the defaults):

| Key | Carried as | On import |
|---|---|---|
| `time_zone` | IANA name or `null` | Must be a tz database name, as on `PATCH` |
| `default_preset` | `"classic"`, `"default"` or `null` | Anything else is `400`. |
| `commitment_column` | the column's **name** or `null` | Re-keyed to the new column's uid |
| `swimlane_rollup_field` | the custom field's **name** or `null` | Re-keyed to the new field |
| `health_status`, `health_status_note` | the manual pin and its note | Same rules as `POST health-status/` |
| `health_review_days` | `1` to `365` or `null` | Otherwise `400`. |
| `health_auto_enabled`, `health_off_track_cards` | boolean, `1` to `1000` | Otherwise `400` |

**Yes, but:**

- **`time_zone`:** `""` or `null` is UTC; any other value that is not a tz database name is `400`.
- **`commitment_column`:**
    - A name that is not one of the file's columns, or names a done column (the `PATCH` refuses it), is left unset and counted in `import_summary.skipped.board_settings`.
    - A name that resolves is recorded in `BoardSettingChange` with the importer as actor (since 1.3).
- **`swimlane_rollup_field`:** a name that is not a number field of the file's `custom_fields` is left unset and counted in `skipped.board_settings`.
- **`health_status`, `health_status_note`:**
    - The note is whitespace-flattened and at most 280 characters (`400` otherwise), and is dropped when `health_status` is `null`.
    - The pin is attributed to the importing user and time; no health history is imported.
- **`health_auto_enabled`, `health_off_track_cards`:** with auto health on, the computed status is calculated once the cards exist.

Each swimlane also carries `default_team`, the usernames of its [default team](../features/export-import.md#export-import) in team order, limited to people still listed as active, non-viewer members of the board. Every board role that may export sees it, because the swimlane read already shows the team to every role.

- On import, usernames are matched case-insensitively against the same pool as assignees (people the importer shares a board or group with); an unmatched name is dropped and counted in `import_summary.skipped.team_members`.
- A list over 50 names, a name over 150 characters, or a non-list, is `400`. The names count toward the 1,000 distinct-username limit of the import.
- A matched person who is not (yet) a member of the new board is stored but inert until they are added, since readers that act on the team (pre-assignment, the chooser, the Edit swimlane warning) filter it by the board's member list. The swimlane's `default_team` field still lists the stored person, as it does for a member who was later demoted.

**Computed values (since 1.3).** The export carries a top-level `computed_values` array, before `cards`, with the board's [computed value definitions](#computed-values-since-13) in position order, swimlane values and Summary widgets alike: `{label, aggregate, field, card_scope, scope_label, scope_columns, filter_mode, placement, group_by, group_field, show_on_share_link}`.

- `group_by` and `group_field` are since 1.3, as is `show_on_share_link`, a boolean. Import honors only a real `true` on a swimlane value; a file written without the key imports with it `false`.
- `field` and `group_field` are card custom field **names**, `scope_label` a label name and `scope_columns` a list of column names (each `null` or `[]` when unused).
- The file carries no ids, and the numbers are not exported.
- Additive: `schema_version` stays `2`, a file without the key (or with `null`) imports with no computed values, and an older importer ignores it.

On JSON import every name is matched only against the fields, labels and columns of the file itself, as created on the new board; other keys such as ids are ignored. The rules:

- `400` for any of these:
    - a value that is not a list, or an entry that is not an object;
    - an unknown `aggregate`, `card_scope`, `filter_mode`, `placement` or `group_by`;
    - a `label` that is not a string or `null`, contains a NUL character or is over 24 characters after trimming;
    - a `field`, `scope_label` or `group_field` that is not a non-empty string or `null`;
    - a `scope_columns` that is not a list of at most 50 strings;
    - a missing `field` when `aggregate` is not `count`;
    - a `group_by` other than `"swimlane"` on a `"swimlane"` placement;
    - a missing `group_field` when `group_by` is `"field"`.
- More than 8 entries of one `placement` (or more than 16 in all) is `400` with code `limit_exceeded`.
- An entry whose `field` is not a number field of the file's `custom_fields` is skipped, with a line in `import_summary.warnings`. So is an entry with `group_by: "field"` whose `group_field` is not a dropdown field of the file's `custom_fields` (for example a widget whose field was retyped before the export).
- A `scope_label` that was not imported (including when the `labels` option is off) or a `scope_columns` name that is not a column of the file is dropped with a warning. The definition is kept, and counts only what is left: nothing, if no label or column is left.
- An empty `label` is derived as on create, and an omitted `aggregate`, `card_scope`, `filter_mode`, `placement` or `group_by` takes the create default (`sum`, `all`, `follow`, `swimlane`, `swimlane`), so a file from before #2664 imports as swimlane values. `group_field` is ignored unless `group_by` is `"field"`.

Since 1.3, the payload also carries the board's [`card_sections`](#card-sections-since-13), with all eight keys. Additive: `schema_version` stays `2`.

- JSON import validates it as a `PATCH` does: an unknown key, a non-boolean value or a non-object is `400` (code `invalid_import`). Keys missing from the file's object, and a file without `card_sections` (or with `null`), import as `true`.
- Export writes `child_cards` as the board's `cards_can_have_children`. Import ignores the file's `child_cards`, whatever its value, and never fails because of it.
- Card values are exported whatever the switches say.
- A file with `dimensions` off and an entry requirement with operator `satisfied`, or a stage track, imports with `dimensions` turned back **on** and a warning in `import_summary.warnings`, rather than being refused.
- CSV import and export do not carry it.

Since 1.3, the payload also carries `enforce_weight_limits`, `weight_limits_suspended` and `weight_limits_restore_enforcement` (booleans), so a board whose [weight limits were switched to card counts](#weight-limits-since-13) imports switched and can still be restored. Additive: `schema_version` stays `2`, and a file without them (or with `null`) imports with weight limits enforced and not switched, as before.

JSON import refuses (`400`, code `invalid_import`) a non-boolean value, `weight_limits_suspended: true` unless `enforce_weight_limits` is `false`, and `weight_limits_restore_enforcement: true` unless `weight_limits_suspended` is `true`. CSV import and export do not carry them.

Not exported: health history, the setting-change log and the override log. A duplicate made through export and import carries the same settings; `skipped.team_members` and `skipped.board_settings` are additive keys on `import_summary.skipped`.

Since 1.3, each swimlane object also carries its [limits](#swimlane-limits-since-13): `wip_limit`, `weight_limit`, `limit_enforcement`, and `limit_columns`, the names of the columns that count (or `null` for the default, every column not marked done). Names, not ids, because the file keys columns by name and an import creates new ids.

All four are additive (`schema_version` stays `2`), and JSON import restores them without enforcing them. A `limit_columns` name that is not one of the file's columns, an empty list, a limit below `1`, or a `limit_enforcement` other than `"block"`, `"hard"` or `null` is a `400`.

Since 1.3 (#1102, #1921), the export carries [gated stages](cards.md#gated-stages-and-gate-transitions-13-1102) and dimension fields, all additive (`schema_version` stays `2`; an older file without the keys imports as a plain board):

- Each column carries `sub_columns` (the ordered sub-column names; `[]` for a plain column) and `tracks` (the names of the dimension fields bound to the stage, in order). Each swimlane carries `not_applicable_tracks`, the names of the dimension fields the lane is exempt from. Each `custom_fields` entry carries `is_dimension` and `choice_resolutions` (choice name to `satisfied` or `not_applicable`).
- Each card carries `gates_passed` (its sub-column index, `0` to the column's sub-column count minus one; larger or non-integer values are a `400`) and `gate_transitions`, its gate history oldest first (`{kind, from_index, to_index, column, sub_column, reason, cause, actor, created_at, imported_from_username, movement_index}`). `movement_index` is the position of the movement that caused the transition in the same card's `movements` array, or `null`.
- Each movement carries `from_gates_passed`, `from_gates_open` and `to_gates_passed` (integers `0` to `4`, or `null` for a move that did not touch a gated stage; anything else is a `400`). A card creation in a gated stage counts as touching it and carries `to_gates_passed: 0` (since 1.3, #2822); creations recorded before that change export `null`.
- Since #2655, each movement also carries `entry_unmet`, the [Warn record](cards.md#entry-requirements-since-13-1923) of a move into a Warn column with unmet entry requirements (`null` otherwise). It is informational: its uids name the source board's requirements, so import ignores the key.

On import, `gates_passed` is restored whatever the `history` option. `gate_transitions` are restored only with `history` on, attributed to the importing user with the file's `actor` kept in `imported_from_username`; an unknown `kind` is skipped and an unknown `cause` becomes `import`. A transition is re-linked to its movement through `movement_index`; a `null`, absent or out-of-range index leaves the link empty, because the file has no other safe key.

Since 1.3, each card also carries `next_action`, its typed [Next action](cards.md#cards) (`""` when none). Additive: `schema_version` stays `2`, an older file without the key imports as `""`, and a value longer than 200 characters, `null`, a list, or an object is a `400` (a number or `true`/`false` is stored as its text, like the other text values under "Malformed values in a JSON file" below).

Surrounding whitespace is trimmed on import. A `next_action_change` activity travels in `activities` like any other.

Since 1.3 (#2243), each swimlane object also carries its [lane health status](../features/health-status.md#lane-status), `health_status` (`"on_track"`, `"at_risk"`, `"off_track"` or `null` for no status), as the last key. Additive: `schema_version` stays `2`, an older file without the key imports as `null`, and any other value is a `400`.

Since 1.3, these lists and keys have a stated order, so it no longer depends on how the database returns rows.

- The top-level `labels` array and each card's `labels` share one order: by label name, compared by Unicode code point (so uppercase `Z` sorts before lowercase `a`).
- The keys of each card's `custom_field_values`, `custom_field_values_changed_at` and `dimension_plans` follow the field definitions' display order.
- Each card's `comments` and `activities` are oldest first and its `checklist` is in checklist order. Entries that tie come out the same way on every export of an unchanged board.

This applies to the JSON export and is not a promise that two export files are byte-identical.

```json
{
  "schema_version": 2,
  "name": "Sales Pipeline",
  "description": "",
  "time_zone": "America/Los_Angeles",
  "commitment_column": "Backlog",
  "swimlane_rollup_field": null,
  "default_preset": null,
  "health_status": null,
  "health_status_note": null,
  "health_review_days": null,
  "health_auto_enabled": false,
  "health_off_track_cards": 3,
  "staleness_threshold_days": 7,
  "stale_warning_pct": 50,
  "allowed_priorities": ["low", "medium", "high"],
  "enforce_wip_limits": true,
  "enforce_wip_hard": false,
  "card_density": "standard",
  "show_wip_at_limit": true,
  "show_row_chip_field_names": false,
  "always_show_column_rules": false,
  "card_sections": { "priority": true, "due_date": true, "weight": true, "checklist": true, "child_cards": true, "relations": true, "pull_requests": false, "dimensions": true },
  "columns": [{ "name": "Backlog", "position": 0, "color": "#64748B", "wip_limit": null, "weight_limit": null, "allow_card_creation": true, "staleness_threshold_days": null, "never_stale": false, "sub_columns": [], "tracks": [] }],
  "swimlanes": [
    {
      "name": "Acme Corp",
      "position": 0,
      "color": "#3B82F6",
      "contact_email": "",
      "notes": "",
      "custom_field_values": { "Account Tier": "Enterprise" },
      "wip_limit": 3,
      "weight_limit": null,
      "limit_enforcement": null,
      "limit_columns": null,
      "default_team": ["alice"],
      "not_applicable_tracks": []
    }
  ],
  "labels": [{ "name": "Bug", "color": "#EF4444" }],
  "custom_fields": [
    { "name": "Array Type", "field_type": "dropdown", "choices": ["raid6", "raid10"], "position": 0, "show_on_card": true, "is_required": false, "help_text": "", "number_prefix": "", "number_suffix": "", "number_decimals": null, "number_style": "plain", "choice_colors": { "raid10": "green" }, "is_dimension": false, "choice_resolutions": {} }
  ],
  "swimlane_custom_fields": [
    { "name": "Account Tier", "field_type": "dropdown", "choices": ["Startup", "Growth", "Enterprise"], "position": 0, "show_on_row": true, "is_admin_only": true, "is_required": false, "help_text": "", "number_prefix": "", "number_suffix": "", "number_decimals": null, "number_style": "plain", "choice_colors": {} }
  ],
  "cards": [
    {
      "title": "Fix login bug",
      "description": "",
      "next_action": "Reproduce on staging",
      "column": "Backlog",
      "swimlane": "Acme Corp",
      "priority": "high",
      "assignee": "alice",
      "labels": ["Bug"],
      "due_date": "2026-04-01",
      "weight": 2,
      "position": 0,
      "created_at": "2026-03-01T10:00:00Z",
      "created_by": "alice",
      "archived_at": null,
      "custom_field_values": { "Array Type": "raid10" },
      "external_ref": { "provider": "gitlab", "ref": "acme/webapp!45", "url": "https://gitlab.com/acme/webapp/-/merge_requests/45" },
      "comments": [{ "author": "bob", "body": "On it.", "created_at": "2026-03-02T09:00:00Z", "edited_at": null, "body_format": "plain", "imported_from_username": null }],
      "checklist": [{ "text": "Write tests", "is_checked": false, "assignee": "bob", "due_date": "2026-04-02" }],
      "movements": [
        { "from_column": null, "to_column": "Backlog", "from_swimlane": null, "to_swimlane": "Acme Corp", "moved_by": "alice", "moved_at": "2026-03-01T10:00:00Z", "notes": "", "movement_type": "move", "imported_from_username": null, "from_gates_passed": null, "from_gates_open": null, "to_gates_passed": null, "entry_unmet": null }
      ],
      "gates_passed": 0,
      "gate_transitions": [],
      "activities": [
        { "event_type": "priority_change", "from_value": "medium", "to_value": "high", "actor": "alice", "created_at": "2026-03-01T11:00:00Z", "imported_from_username": null }
      ]
    }
  ]
}
```

**Per-card `references` and `attachments`** <span class="vb-version" title="Added in 1.3">1.3+</span> (#2897). Additive keys on every card: `schema_version` stays `2`, an older importer ignores them, and a file without them imports as before.

```json
"references": [
  { "url": "https://example.com/spec", "title": "Spec", "description": "", "pinned_at": null, "created_by": "alice", "imported_from_username": null }
],
"attachments": [
  { "id": 311, "filename": "diagram.png", "title": "Diagram", "description": "", "pinned_at": null, "source": "upload", "size": 48213, "content_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "uploaded_by": "alice", "imported_from_username": null }
]
```

| Field | Type | Description |
|---|---|---|
| `references[].url` | string | The link. |
| `references[].title`, `description` | string | Display title and note; may be empty. |
| `references[].pinned_at` | string or null | ISO 8601 timestamp when pinned, else `null`. |
| `references[].created_by`, `imported_from_username` | string or null | Username of the creator, and the original name kept by an earlier import. |
| `attachments[].id` | integer | Source id |
| `attachments[].filename`, `title`, `description` | string | File name, display title and note. |
| `attachments[].pinned_at` | string or null | ISO 8601 timestamp when pinned, else `null`. |
| `attachments[].source` | string | `upload`, `paste`, `description` or `comment` |
| `attachments[].size` | integer | Bytes. |
| `attachments[].content_sha256` | string | Lowercase SHA-256 of the bytes; names the archive member `files/<sha256>` in an export with files. |
| `attachments[].uploaded_by`, `imported_from_username` | string or null | Username of the uploader, and the original name kept by an earlier import. |

**Yes, but:**

- **`attachments[].id`:** it exists so inline `attachment:<id>` images in descriptions and comments can be rewritten on import.
- **`attachments[].source`:** see [Import with files](#import-with-files-since-13) for how an import treats `description` and `comment`.

The JSON export lists files but does not carry their bytes; a plain import shows an inline image of one in a comment as "File not included". Use the zip below to carry the bytes.

### `GET /api/v1/boards/{id}/export/?format=zip`
<span class="vb-version" title="Added in 1.3">1.3+</span> (#2897) Export the board with its card files as a zip, streamed (`application/zip`, `Content-Disposition: attachment; filename="<board-slug>-<YYYYMMDD>-<HHMM>.zip"`, `Cache-Control: no-store`). The archive holds `board.json` (the JSON export above), `manifest.json` (`format_version` `1`, and for each file its `sha256` and `size`) and `files/<sha256>`, one member per distinct file. For the user-facing description and the archive format guarantees see [Export and import](../features/export-import.md#export-with-files).

**Permission:** the same gate as the other formats: board membership and the `export_min_role` threshold (`403` with `code: "export_restricted"`; owners and site admins bypass; no access is `404`).

**Rate limit:** 5 exports with files/hour per authenticated user (scope: `board_export_files`), in addition to `board_export` (20/hour). Exceeding either returns `429 Too Many Requests`. The size estimate below counts toward neither.

**Errors**

| Status | `code` | When |
|---|---|---|
| `401` | | Not authenticated. |
| `403` | `export_restricted` | The caller's role is below `export_min_role`. |
| `403` | `export_files_demo` | Demo mode: export with files is not available. |
| `404` | | No access to the board. |
| `400` | `export_too_large` | The export is over the size or entry limit |
| `429` | | `board_export_files` or `board_export` rate limit. |

**Yes, but:**

- **`export_too_large`:**
    - The size limit is exceeded when the files plus `board.json` plus the zip's per-entry overhead (256 bytes an entry) exceed the smaller of 1 GiB and `IMPORT_ARCHIVE_MAX_BYTES`.
    - The entry limit is exceeded when the archive would exceed `IMPORT_ARCHIVE_MAX_ENTRIES`.
    - The export is refused whole, never truncated; export without files or remove files from cards.

The export is recorded in [export history](#get-apiv1boardsidexport-history) before the first byte is sent, with `export_format: "zip"`. A file whose stored copy is missing or unreadable is listed in `board.json` but not carried, and is not counted in the log's `file_count` or `file_bytes`; the import shows it as "File not included". If reading a file fails after the download started, the response is never ended as if it were complete: the client sees a failed download.

#### `?format=zip&estimate=true`
Returns the size of the board's files without building an archive, so a client can warn before a download. Same permission, demo and `export_min_role` gates as the export; not rate limited and not recorded in export history.

```json
{ "file_count": 12, "file_bytes": 48213907, "max_bytes": 1073741824 }
```

| Field | Type | Description |
|---|---|---|
| `file_count` | integer | Number of distinct card files on the board: files with the same content are counted once, as the archive stores them once. |
| `file_bytes` | integer | Total bytes of those files plus the zip's per-entry overhead (256 bytes per file, 512 and 22 more for the archive itself) |
| `max_bytes` | integer | The largest an export with files may be: the smaller of 1 GiB and `IMPORT_ARCHIVE_MAX_BYTES`. |

**Yes, but:**

- **`file_bytes`:**
    - It is approximate: the export's `max_bytes` check also adds `board.json`, and leaves out a file whose stored copy is missing.
    - A file uploaded before 1.3 that is attached more than once may be counted once per card, so for those the figure is an upper bound.

### `GET /api/v1/boards/{id}/export-history/`
Return recent successful board exports for audit. Requires board `admin` or `site_admin`; the owner always resolves to `admin`.

A `member`, `collaborator`, or `viewer` gets `403 Forbidden` with body `{"detail": "Export history is restricted to board admins."}`. Failed exports (permission denied, rate limited) are not logged.

A CSV export is recorded before its first byte is sent (since 1.3, #2585), because a download that is cut off has still delivered data: its `row_count` is the board's card count until the download completes, then the number of rows sent. So an interrupted CSV download appears in this list.

**Query parameters:** `offset` (default `0`) and `page_size` (default `50`, max `200`).

**Response** (paginated — the standard [envelope](index.md#pagination) with `count`, `offset`, `page_size`, `results`; ordered newest-first. There are no `next` / `previous` links.)

```json
{
  "count": 12,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 42,
      "actor": { "id": 1, "username": "alice", "display_name": "Alice", "avatar_url": "" },
      "actor_role_label": "member",
      "export_format": "csv",
      "row_count": 128,
      "created_at": "2026-04-22T14:31:02Z",
      "files_included": false,
      "file_count": null,
      "file_bytes": null
    }
  ]
}
```

| Field | Description |
|---|---|
| `actor` | The user who performed the export, or `null` if the user has since been deleted. |
| `actor_role_label` | Role the actor held at the moment of export |
| `export_format` | The format or kind of export |
| `row_count` | Number of rows exported: cards for a board export, movements for a movement-history export (`movements_<format>`). |
| `created_at` | ISO 8601 timestamp. |
| `files_included` | Boolean, since 1.3 (#2897). `true` for an export with files. |
| `file_count` | Integer or `null` (since 1.3) |
| `file_bytes` | Integer or `null`, since 1.3. Bytes of those files; `null` for every other export. |

**Yes, but:**

- **`actor_role_label`:**
    - One of `"viewer"`, `"collaborator"`, `"member"`, `"admin"`, `"owner"`, `"site_admin"`.
    - It is captured at write time, not recomputed on read.
    - It is distinct from `Board.export_min_role`, which only accepts the lower four values.
- **`export_format`:**
    - `"csv"`, `"json"` or (since 1.3) `"zip"` for board exports.
    - `"group"` (since 1.3) when the board was part of a [group export](groups.md#group-export).
    - `"movements_<format>"` (lowercased, at most 20 characters) for movement history exports, which the web UI renders as `Movements (<FORMAT>)`.
- **`file_count`:** the distinct files in the archive; `null` for every other export.

### `POST /api/v1/boards/{id}/preview/`

*(Experimental in 1.3; listed in `scripts/compat-baseline/experimental.json`, so the shape may change in a minor release. See [Preview as a member](../features/preview-as-a-member.md).)*

Describe how the board renders for one member, without reading as them. The response carries only the subject's role and two view settings.

The board's content stays the caller's own read, which the 1.3 client renders read-only; it is never read as the subject. The 1.3 client reports `show_column_rules` and `deciding_layer` in its banner and does not yet apply `show_column_rules` or `advanced_open` to the board.

**Permission:** board admins (the owner counts as admin) and site admins with all-content access. Any other board member gets `403 Forbidden`; a caller with no access to the board gets `404 Not Found`.

**Request body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `subject` | integer or `"default"` | optional | The user id of the member to preview, or `"default"` for a member with default settings |

**Yes, but:**

- **`subject`:** absent or `null` means `"default"`, never the caller.

```json
{ "subject": 42 }
```

**Response** `201 Created`:

```json
{
  "subject": { "id": 42, "username": "sam", "display_name": "Sam Rivera", "avatar_url": "" },
  "subject_kind": "member",
  "effective_role": "collaborator",
  "can_move_others": false,
  "can_assign": false,
  "show_column_rules": true,
  "deciding_layer": "own_switch",
  "advanced_open": null
}
```

| Field | Type | Description |
|---|---|---|
| `subject` | object or null | `{id, username, display_name, avatar_url}`; `null` when `subject_kind` is `"default"`. |
| `subject_kind` | string | `"member"` or `"default"`. |
| `effective_role` | string | The lower of the caller's role and the subject's role (`"default"` counts as `member`): `viewer`, `collaborator`, `member`, `admin` or `site_admin`. |
| `can_move_others` | boolean | Whether the previewed person can move cards other people created and that are assigned to someone else |
| `can_assign` | boolean | Whether the previewed person can assign cards other people created |
| `show_column_rules` | boolean | Whether column rules show for the subject. |
| `deciding_layer` | string | Which layer decided `show_column_rules`: `"board_lock"` (the board's `always_show_column_rules`), `"own_switch"` (the subject's own switch) or `"site_default"`. |
| `advanced_open` | boolean or null | Whether the subject keeps the advanced filters open; `null` when not set, and always `null` for `"default"`. |

**Yes, but:**

- **`can_move_others`:**
    - This is the server's ownership rule: `true` for a `member` with the moderator flag (and for admins).
    - `false` for a plain `member` (who moves only cards they created, unassigned cards and cards assigned to them), for `collaborator` and `viewer`, and for the `"default"` sentinel.
- **`can_assign`:**
    - It follows the same rule as `can_move_others`.
    - A plain `member` assigns only cards they created.

**Errors:**

| Status | When |
|---|---|
| `400` | The body is not a JSON object, or `subject` is a string other than `"default"`, a boolean, a float, a list or an object. |
| `401` | Not authenticated. |
| `403` | The caller's role on the board is below admin. |
| `404` | The caller cannot access the board, or the subject cannot be previewed |

**Yes, but:**

- **`404`:** one identical `404` covers any subject that cannot be previewed: an admin, the owner, a site admin, a user with all-content access, a deactivated account, a user who is not on the board, a user id that does not exist, or the caller. The response never says which.

**Side effect:** each start is recorded in [`preview-history`](#get-apiv1boardsidpreview-history), deduplicated per actor, board and subject for 15 minutes. No notification, event or webhook is sent, so the subject is not told.

### `GET /api/v1/boards/{id}/preview-history/`

*(Experimental in 1.3, #3202.)* Who started a Preview as… on this board, of whom, and when, newest first. Paginated with the standard [envelope](index.md#pagination) (`count`, `offset`, `page_size`, `results`; query params `offset` and `page_size`, as for [`setting-changes`](#get-apiv1boardsidsetting-changes)).

**Permission:** board admins and site admins with all-content access only. Other members get `403 Forbidden`; non-members get `404 Not Found`.

```json
{
  "count": 1,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 7,
      "actor": { "id": 1, "username": "alice", "display_name": "Alice", "avatar_url": "" },
      "subject": { "id": 42, "username": "sam", "display_name": "Sam Rivera", "avatar_url": "" },
      "subject_kind": "member",
      "created_at": "2026-12-17T14:31:02Z"
    }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Row id |
| `actor` | object or null | The admin who started the preview; `null` if that account was deleted. |
| `subject` | object or null | The previewed member; `null` when `subject_kind` is `"default"` or the account was deleted. |
| `subject_kind` | string | `"member"` or `"default"` |
| `created_at` | datetime | When the preview started (the first start inside a 15-minute window). |

Rows are pruned by `python manage.py prune_board_preview_logs` (default 90 days; `--days N`, `--dry-run`).

### `POST /api/v1/boards/import/`
Import a board from a Visiban JSON or CSV export file. Accepts `multipart/form-data` with a `file` field and optional `name` (board name override), `group_id` (place the board in a group), and `options` (choose what to import) fields. Creates a new board atomically.

**Permission:** authenticated user. When `group_id` is set, since 1.2 the caller must be an admin of that group or of one of its ancestor groups (or a site admin with all-content access), the same rule as `POST /api/v1/groups/{id}/boards/`. A group the caller can see but does not administer returns `403 Forbidden`; a group that does not exist or is not visible returns `404 Not Found`.

**Rate limit:** 10 imports/hour per authenticated user (scope: `board_import`). Exceeding the limit returns `429 Too Many Requests`.

**Import limits:** per import, JSON or CSV:

- up to 5,000 cards (500 before 1.3; the same as the [Trello importer](#post-apiv1boardsimporttrello));
- 50 columns;
- 100 swimlanes;
- for CSV, 5,000 data rows.

Payloads exceeding these limits return `400 Bad Request` with code `limit_exceeded` and a `detail` that names the limit, for example `Import contains 5001 cards, which exceeds the limit of 5000.`

**File size:** the file itself is capped at the larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES`, 25 MB by default (before 1.3, `MAX_UPLOAD_SIZE_BYTES` alone, 10 MB). The current value is `board_import_max_bytes` on [`GET /api/v1/auth/site-config/`](authentication.md#get-apiv1authsite-config).

**Long histories:** a board with a long history reaches the row limit below before either of those. A JSON export with typical history (a few movements, activity entries, comments and checklist items per card, about 5.5 KB and 17.5 rows per card) writes 50,000 rows at about 2,850 cards and fills 25 MB at about 4,700. A card with no history exports to about 750 bytes, so 5,000 of them fit easily.

Since 1.3 a CSV import is also held to the 50,000-row limit and the 1,000-label limit below (`400` with code `limit_exceeded`).

- **Header width:** the header line may have at most 100 columns, counting unnamed ones (a trailing comma adds one), or the import is refused with `400` and code `limit_exceeded` before any row is read. A board's own CSV export has at most 77. A CSV from another tool with a wider header is refused too, even if it imported before; remove the columns you do not need and import again.
- **Rows:** a file with more than 5,000 rows is refused without the rest being read, so the message says "more than 5000 rows" rather than the exact count.
- **Assignees:** since 1.3 the `Assignee` cells may name at most 1,000 distinct usernames (capitalization ignored; `400` `limit_exceeded` over it), as in a JSON import. An `Assignee` longer than 150 characters cannot match an account and imports the card unassigned.

A CSV import's row count is:

- 3 for the board;
- one per column, swimlane, distinct label name and custom field definition;
- one per non-empty swimlane custom value per lane;
- per row: 1 for the card, 2 for the generated weight and label activity entries, one per label reference in the `Labels` cell (repeats included) and one per non-empty `Custom: ` cell.

A JSON import also caps its child collections (#1507). The caps sit well above a real board, but are hard limits: a file over any of them, including a board's own export, is refused with `400 Bad Request`.

| Collection | Limit |
|---|---|
| `labels` (board label definitions) | 1,000 |
| Label names on one card (`cards[].labels`) | 1,000 |
| `comments` per card | 1,000 |
| `checklist` items per card | 500 |
| `movements` per card | 2,000 |
| `activities` per card | 5,000 |
| `members` entries (only when `import_members` is on) | 1,000 |
| Distinct usernames referenced | 1,000 |
| `dimension_plans` entries per card (one per possible dimension field) | 30 |
| Rows written by the whole import (see below) | 50,000 |
| JSON objects and arrays in the whole file, counted before it is parsed (since 1.3) | 500,000 |
| Commas between JSON values in the whole file, counted before it is parsed (since 1.3) | 2,000,000 |
| Memory for the file's text, estimated before it is parsed (since 1.3) | 256 MB |

**Yes, but:**

- **Distinct usernames referenced:**
    - They are card and checklist item `assignee`, dimension plan `owner`, swimlane `default_team` names, movement `moved_by`, activity and gate transition `actor`, block `blocked_by` and `unblocked_by` (including those in `deleted_card_history`), and `members` names when `import_members` is on.
    - Capitalization is ignored.
    - Since 1.3 plan owners and `default_team` names count whatever the import options, so a file that names more than 1,000 people across all of these is refused even if it imported before.
- **Memory for the file's text:**
    - A `.json` file within the 25 MB default limit never reaches it.
    - A `board.json` in a `.zip` can, from about 50 MB, if it contains emoji.

The whole-import limit caps every row the import inserts. It is counted from the file before anything is written, regardless of the import options, so no import writes more than 50,000 rows. It counts:

- 3 for the board itself (the board, your membership, and its `board.created` event);
- one per column, swimlane, label, and custom field definition;
- one per swimlane custom field value;
- one per `members` entry when `import_members` is on;
- for each card: 1 for the card, 1 for its MR/PR link, one per custom field value, one per comment, movement, activity, and label name, two per checklist item (the item and its "checklist item added" entry), and 2 for the "label added" and "weight changed" entries the importer may add.

**Malformed values in a JSON file** return `400 Bad Request` naming the item and key, and nothing is created. Since 1.2 (#1507) this covers:

- Column and swimlane `position`, card `weight` and `position`, and column `wip_limit` and `weight_limit` must be integers from 0 to 2,147,483,647. Only `wip_limit` and `weight_limit` may be `null`. *(1.3+, #3245)* A column `wip_limit` of `0` is accepted and stored as `null` (no limit).
- Card positions are renumbered `0` to `n-1` inside each column and swimlane cell in `position` order, with ties broken by file order, so a file's absolute `position` values and any gaps between them are not preserved. A CSV import does the same in row order.
- Column positions must be unique. A column with no `position` takes its index in the list, so an explicit position can collide with another column's default. Swimlane positions may repeat.
- Text values must not be `null`, a list, or an object, and must not contain NUL characters. This covers column, swimlane, and label `color`; swimlane `contact_email` and `notes`; board and card `description`; card `next_action`; comment `body`; checklist `text`; movement `notes`; activity `from_value` and `to_value`.
    - A plain number or `true`/`false` is stored as its text (`5` → `"5"`, `true` → `"True"`), as in earlier releases.
    - The exception is `color` on columns, swimlanes, and labels, which must be hex (since 1.3): a number or boolean there is replaced by the default and counted in `import_summary.skipped.colors`.
    - `NaN` and `Infinity` are refused. A key left out takes its default.
- Text values stored in a limited column must fit it: column and swimlane `name` (255), label `name` (50), `color` (7), `contact_email` (254), card `title` (500), card `next_action` (200), checklist `text` (500), movement `notes` (500), the column and swimlane names in a movement (255), the `name` form field (255), usernames in `assignee`, checklist item `assignee`, dimension plan `owner`, swimlane `default_team`, `moved_by`, and `actor` (150), and `imported_from_username` on movements, activities, and comments (150).
- Column `is_done` and `allow_card_creation`, and checklist `is_checked`, must be `true` or `false`.
- Since 1.3, a column `policy` must be `null` or follow the same rules as the [column API](#column-policy-since-13); it is stored normalized (criteria trimmed, an empty policy as `null`).
- Dates and timestamps (`due_date`, `archived_at`, and comment, movement, and activity timestamps) must be strings that name a real date or time; a number such as `20200101`, an impossible value such as `2024-02-30` or `T25:00:00`, or a time whose UTC equivalent falls outside years 1–9999 (such as `9999-12-31T23:59:59-12:00`) is rejected.
- A file that cannot be parsed, including one with an integer literal of more than 4,300 digits or nesting too deep to parse, returns `{"detail": "The uploaded file is not valid JSON."}`.

Error messages quote only a short, truncated part of any file value. A value that passes these checks but cannot be stored returns `400` with `{"detail": "The import file contains a value that cannot be stored."}`. Every exported file imports unchanged within the caps above; a board too large for them must be split before re-import.

**Request** (`multipart/form-data`)

| Field | Required | Description |
|---|---|---|
| `file` | ✓ | The JSON or CSV export file, or (since 1.3) a `.zip` [export with files](#import-with-files-since-13) |
| `name` | | Board name to use, exactly as given |
| `group_id` | | Place the imported board into this group. Requires group admin. |
| `options` | | A JSON object, sent as a string, choosing what to import |

**Yes, but:**

- **`file`:**
    - A zip is a name ending in `.zip` or a content type containing `zip`, and is checked first.
    - Otherwise treated as JSON if its name ends in `.json` **or** its content type contains `json`; otherwise as CSV if its name ends in `.csv` or its content type contains `csv`; anything else is rejected.
    - JSON is checked first, so a `.csv` file sent with a JSON content type is parsed as JSON.
- **`name`:**
    - No prefix and no duplicate suffix is added.
    - When omitted, the board is named by the rule in [Default board name](#default-board-name).
- **`options`:** omit it to import everything; see [Import options](#import-options).

#### Import with files (since 1.3)

<span class="vb-version" title="Added in 1.3">1.3+</span> Send the `.zip` from [`?format=zip`](#get-apiv1boardsidexportformatzip) as `file`.

- `name`, `group_id` and `options` work as for JSON, the same permission and the `board_import` rate limit apply, and the board is created atomically from `board.json`.
- Card files are stored through the same checks as an attachment upload.
- An entry whose `source` is `description` or `comment` also gets the [inline image handling](cards.md#attachments) of an upload: the stored bytes, `size` and `content_sha256` are those of the cleaned image.
- If it cannot be an inline image, or is past the [limit on inline images per import](../administration/limits.md#import-with-files), it is imported with its bytes unchanged and `source` `upload`, an `attachment:<id>` image of it becomes `attachment:missing`, and `import_summary.warnings` gives the count. The import does not fail for it.
- Every byte is verified against the manifest and its SHA-256 name before anything is written.

Limits and their environment variables are in [Limits](../administration/limits.md#import-with-files); the archive format is in [Export and import](../features/export-import.md#import).

A refusal returns `{"detail": "...", "code": "<code>"}`. `400` unless noted.

| `code` | When |
|---|---|
| `archive_too_large` | The archive is over `IMPORT_ARCHIVE_MAX_BYTES` (ceiling 256 MiB). |
| `archive_too_many_entries` | More entries than `IMPORT_ARCHIVE_MAX_ENTRIES` (ceiling 5,000). |
| `archive_file_too_large` | One file is over `MAX_UPLOAD_SIZE_BYTES`. |
| `archive_uncompressed_too_large` | The members add up to more than 1 GiB uncompressed. |
| `archive_compression_ratio` | A member is compressed more than 100:1. |
| `archive_board_json_too_large` | `board.json` is over 64 MiB. |
| `archive_unsafe_entry` | A symlink, encrypted, duplicate, directory or unlisted entry. |
| `archive_checksum_mismatch` | A file's bytes do not match its SHA-256 name or its manifest size. |
| `archive_invalid` | Not a readable zip, or not a board archive (`manifest.json` or `board.json` missing or invalid). |
| `archive_file_refused` | A file the attachment upload would refuse (content that does not match its type, per-card quota) |
| `board_storage_quota_exceeded`, `instance_storage_quota_exceeded` | The files would exceed the board or instance [storage quota](../administration/limits.md). |
| `import_daily_limit` | The importer's rolling 24-hour `IMPORT_USER_DAILY_BYTES` allowance is used up |
| `import_busy` | `429 Too Many Requests` with `Retry-After: 60`: the instance already runs its maximum of concurrent archive imports. |

**Yes, but:**

- **`archive_file_refused`:** a file whose name does not map to an allowed type (no extension, an unknown one) is left out, not refused, and counted in `files.unsupported`.
- **`import_daily_limit`:**
    - The allowance defaults to 1 GiB; `0` turns it off.
    - Try again later or import without files.

Errors in `board.json` itself return the JSON import errors above (`invalid_import`, `limit_exceeded`, ...). A refused import creates no board and keeps no files.

The `201` response's `import_summary` gains a `files` object <span class="vb-version" title="Added in 1.3">1.3+</span>, present when the import came from an archive or when any file or reference was skipped, and absent otherwise:

```json
"files": { "imported": 11, "skipped": 1, "unsupported": 0, "bytes": 48213907, "references_skipped": 0 }
```

| Field | Type | Description |
|---|---|---|
| `imported` | integer | Files stored on the new board. |
| `skipped` | integer | Files listed in `board.json` that the archive does not carry |
| `unsupported` | integer | Files the archive carries whose filename maps to no allowed type (no extension, an unknown one) |
| `bytes` | integer | Bytes stored. |
| `references_skipped` | integer | Card references not imported (an entry that is invalid, or over the per-card caps). |

**Yes, but:**

- **`skipped`:**
    - For a plain JSON import, it counts every listed file.
    - Their inline places in comments show "File not included".
- **`unsupported`:**
    - They are left out and shown like `skipped`.
    - Always `0` for a plain JSON import.

#### Default board name

> **Changed in 1.2** (#1446) — earlier releases named a JSON import after the file's `name` verbatim and every CSV import `Imported Board`. API callers that relied on the old default should send `name` explicitly.

Without a `name` field, both formats name the new board `Imported: <name>`:

- **JSON** — `<name>` is the `name` field in the file. An unpaired UTF-16 surrogate in it (`"\ud800"`, which PostgreSQL cannot store) is replaced with U+FFFD in the default name.
- **CSV** — a CSV carries no board name, so `<name>` is the uploaded filename without its extension (`Q3 plan.csv` → `Imported: Q3 plan`). An empty filename stem falls back to `Board`.

If a board with that exact name exists, the lowest unused number is appended: `Imported: Roadmap - 1`, then `- 2`, and so on. A gap left by a deleted or renamed board is reused first.

Only boards where the new board lands count: the target group's boards when `group_id` is set, otherwise every ungrouped board you can access (the boards under **All boards** with the **Personal** filter on Home). The name is truncated to the 255-character limit so the prefix and number always fit.

**Yes, but:** names are not unique, so two simultaneous imports can occasionally get the same name.

#### Import options

> **Added in 1.2**

Board structure (name, columns, swimlanes) is always imported. Every option is an optional boolean that defaults to `true`:

| Key | Imports | Formats |
|---|---|---|
| `cards` | Cards | JSON, CSV |
| `labels` | Label definitions, the labels on cards, and the "label added" activity entries the importer records for them | JSON, CSV |
| `comments` | Card comments. Requires `cards`. | JSON |
| `checklist` | Card checklist items | JSON |
| `history` | Card movements and activity | JSON |

**Yes, but:**

- **`cards`:**
    - JSON: cards come with their assignees, due dates, weights, and MR/PR links, plus the "weight changed" activity entry for a non-default weight when `history` is on.
    - CSV: title, description, priority, weight, due date, and assignee, with no MR/PR link.
    - The CSV assignee is the `Assignee` username, matched case-insensitively; blank or unknown usernames import unassigned.
- **`checklist`:**
    - It includes the "checklist item added" activity entries the importer records for the items.
    - Requires `cards`.
- **`history`:**
    - It covers card movements, the card `activities` from the file, and the "weight changed" activity entry the importer records for a non-default weight.
    - Requires `cards`.

The importer writes its own "label added", "checklist item added" and "weight changed" entries only for history the file does not already record. With `history` on, a card whose `activities` already contain that event type keeps the file's entries (original timestamp and source name, recorded under the importing user) and gets no synthetic copy, so re-importing an export does not double its history.

Three more options are not include flags. They move the file's dates (see [Date shifting](#date-shifting)):

| Key | Type | Effect |
|---|---|---|
| `shift_dates_from` | `YYYY-MM-DD` string, JSON only, optional | The day to move dates *from*: every date in the file moves by the whole days between this date and the target day |
| `shift_dates` | boolean, JSON only, optional, default `true` | `false` turns all shifting off |
| `shift_dates_to` | `YYYY-MM-DD` string, JSON only, optional, default today (UTC) | The day to move dates *to*: the shifted board is dated around this day instead of today |

**Yes, but:**

- **`shift_dates_from`, target day:** `shift_dates_to`, default today.
- **`shift_dates_from`, what moves:** card due dates; checklist item due dates (since 1.3); `date` custom field values on cards and swimlanes; the timestamps on cards (including a blocked card's `blocked_at` and its `blocked_until` date), comments, movements and activities; and the old and new values of due-date-change history entries (card and checklist item) and of `date` custom field changes, and the due date a `planned_released` entry records.
- **`shift_dates_from`, also moved since 1.3:** block history entries (`blocks[].blocked_at` / `unblocked_at`, so block durations are unchanged) and the history of deleted cards (`deleted_card_history`: movements, activities, blocks and gate transitions) by the same offset.
- **`shift_dates_from`, dimensions (since 1.3):** each card's dimension plan target dates (`dimension_plans[*].target_date`), its per-field value change times (`custom_field_values_changed_at`) and the old and new values of dimension target date history entries.
- **`shift_dates_from`, spacing and anchors:** spacing between dates is preserved. When the option is absent, a file's own top-level `date_anchor` is used in its place; a file without one is not shifted.
- **`shift_dates_from`, limits:** must not be in the future or more than 10 years ago. Used by the sample gallery with a sample's `date_anchor`. When given, it is echoed in `import_summary.options_applied` and the `board.created` event's `import_options`.
- **`shift_dates_to`:**
    - Used only when dates shift (an explicit `shift_dates_from` or the file's `date_anchor`); otherwise ignored. It may be earlier than the source date, which moves dates back.
    - Must not be in the future (UTC) or more than 10 years ago, so imported history never lands after the moment of import.
    - Added in 1.2. Echoed in `options_applied` and `import_options` when sent and applied.
- **`shift_dates`:**
    - With `false`, the file's dates are imported exactly as written, its `date_anchor` is not read, and `shift_dates_to` is ignored.
    - Sending `false` with `shift_dates_from` is a contradiction and is rejected.
    - Added in 1.2. Echoed in `options_applied` when sent.

One more option is JSON only and is not an include flag either:

| Key | Type | Effect |
|---|---|---|
| `import_members` | boolean, JSON only, optional, default `false` | *Added in 1.3*. Adds the file's [`members`](#board-members-in-the-json-export) to the new board |

**Yes, but:**

- **`import_members`, matching:** members are matched by username among the people the importer can see, roles capped at `member`; reported in `import_summary.members`. Echoed in `options_applied` and `import_options` when sent.
- **`import_members`, CSV:** a CSV import refuses it as an unknown option.
- **`import_members`, limit:** the member names count toward the same 1000 distinct-username cap as the file's other names (`400` `limit_exceeded` over it); with the option off they are not resolved and do not count.
- **`import_members`, dialog:** the import dialog offers it as "Include board members" for a JSON file that lists members.

One more option is CSV only and is not an include flag either:

| Key | Type | Effect |
|---|---|---|
| `infer_field_types` | boolean, CSV only, optional, default `false` | Types each `Custom:` and `Swimlane Custom:` column from its cells instead of creating a `text` field (*Added in 1.3*) |

**Yes, but:**

- **The three date options:** a CSV import rejects all three as unknown options: dates in a CSV are always imported as written.
- **`infer_field_types`:**
    - See [Custom fields in a CSV import](#custom-fields-in-a-csv-import).
    - Echoed in `options_applied` and `import_options` when sent.
    - A JSON import refuses it as an unknown option, since a JSON file carries each field's type.

#### Date shifting

> **Added in 1.2** (#1452; the file's own anchor, `shift_dates` and `shift_dates_to` since #1949)

The shipped [sample boards](../getting-started/sample-boards.md) are generated around a fixed day, so imported as written most cards would be overdue. Each sample file carries that day as a top-level `"date_anchor": "YYYY-MM-DD"` key. The importer resolves the shift like this:

1. `shift_dates` is `false`: nothing moves.
2. Otherwise the source day is `shift_dates_from` when sent. An explicit option always wins over the file.
3. Otherwise it is the file's `date_anchor`, when the file has one.
4. With no source day, nothing moves. A file without `date_anchor`, which includes every board export, imports exactly as in earlier releases.

Dates then move by the whole days from the source day to `shift_dates_to`, or to today's UTC date when it is not sent. The importer, not the web client, reads the anchor, so the import dialog, a `curl` upload, and any API client get the same board from the same file. When the file's anchor was used, `options_applied.shift_dates_from` reports it.

Only a string counts as an anchor: a `date_anchor` that is `null`, a number, a list, or an object is ignored, and the file imports unshifted. A string `date_anchor` the importer would use is validated like `shift_dates_from`.

One that is not a real `YYYY-MM-DD` date, or is out of range, returns `400 Bad Request`, for example `The file's 'date_anchor' is invalid: date_anchor cannot be in the future. Send the import option shift_dates as false to import its dates as written.` With `shift_dates: false`, or an explicit `shift_dates_from`, the key is not read.

```bash
# A downloaded sample, dated around today (no options needed)
curl -X POST https://visiban.example.com/api/v1/boards/import/ \
  -H "Authorization: Token $TOKEN" -F file=@sales_overlay.json

# The same file dated around 1 June 2026, or with its dates as written
curl ... -F file=@sales_overlay.json -F 'options={"shift_dates_to": "2026-06-01"}'
curl ... -F file=@sales_overlay.json -F 'options={"shift_dates": false}'
```

An omitted `comments`, `checklist`, or `history` follows `cards`, so `{"cards": false}` alone imports structure and labels only. An explicit contradiction such as `{"cards": false, "comments": true}` is rejected.

An invalid `options` field returns `400 Bad Request` before anything is created, with one of these `detail` messages:

| `detail` | When |
|---|---|
| `'options' is not valid JSON.` | The field does not parse as JSON. |
| `'options' must be a JSON object.` | It parses, but not to an object (for example `[]` or `true`). |
| `Invalid 'options': Unknown import option(s): x.` | A key other than the five above, `shift_dates_from`, `shift_dates`, `shift_dates_to` and `import_members` — or, for a CSV file, other than `labels`, `cards` and `infer_field_types`. |
| `Invalid 'options': 'shift_dates_from': shift_dates_from cannot be in the future.` | The date is after today (UTC). |
| `Invalid 'options': 'shift_dates_from': shift_dates_from cannot be more than 10 years ago.` | The date is more than 10 years back. |
| `Invalid 'options': 'shift_dates_from': Date has wrong format. Use one of these formats instead: YYYY-MM-DD.` | The value is not a `YYYY-MM-DD` string (`null` reads `This field may not be null.`). |
| `Invalid 'options': 'shift_dates_to': shift_dates_to cannot be in the future.` | The target day is after today (UTC) |
| `Invalid 'options': Import option shift_dates_from requires 'shift_dates'.` | `shift_dates_from` was sent with `shift_dates: false`. |
| `Invalid 'options': Import option(s) comments require 'cards'.` | A dependent is explicitly `true` while `cards` is `false`. |
| `Invalid 'options': 'labels': Must be a valid boolean.` | A value is not a JSON boolean (the key named is the offending one; `null` reads `'labels': This field may not be null.`). |

**Yes, but:**

- **`shift_dates_to` messages:** the same three messages as for `shift_dates_from` apply, naming `shift_dates_to`.

```bash
curl -X POST https://visiban.example.com/api/v1/boards/import/ \
  -H "Authorization: Token $TOKEN" \
  -F file=@board.json \
  -F 'options={"labels": false, "history": false}'
```

#### Custom fields on import

> **Added in 1.2**

A JSON file's `custom_fields` and `swimlane_custom_fields` definitions are restored with the board's structure, in list order, whatever the `options`.

Each is validated as the [custom field](#custom-fields-since-12) and [swimlane custom field](#swimlane-custom-fields-since-12) APIs validate a new definition, and the per-board limits apply to the whole list: at most 30 card fields (2 shown on the card) and 30 swimlane fields (15 before 1.3; the band shows 2 and the lane details up to 16), with unique names.

A failing definition returns `400 Bad Request` and creates nothing, for example
`'custom_fields' entry at index 1: 'choices': …` or `Duplicate swimlane_custom_fields names: Owner`.

Values (`custom_field_values` on each card and swimlane, keyed by field name) go through the same normalizer as `PATCH`. A value naming no imported field, or one its field's type refuses, is dropped and the import proceeds.

Card values follow the `cards` option; swimlane values are structure and always import. Values exported by Visiban are already in stored form and round-trip unchanged.

#### Custom fields in a CSV import

> **Added in 1.2**

A CSV import reads the `Custom: <name>` and `Swimlane Custom: <name>` columns the CSV
export writes, so card and swimlane field values survive a CSV round trip.

- **Every field becomes a `text` field by default.** A CSV carries no field type, so a
  number, date, dropdown or checkbox column imports as text, and dropdown choices, number
  formatting and pin settings are not restored. **JSON is the lossless format** for field
  definitions; use it when types matter. A multi-select cell such as `UI; DB` is stored as
  that plain text, not parsed into entries.
- **Opt-in type inference** (*added in 1.3*, #1527). With the import option
  `infer_field_types: true`, a column becomes a `number`, `checkbox` or `date` field when
  it has at least three non-empty cells and **every** non-empty cell has that type's
  exported shape:
    - `checkbox`: exactly `true` or `false` (lowercase);
    - `number`: a plain decimal such as `5`, `-8` or `13.50`, with no `+`, exponent, digit
      grouping or leading zero, so identifiers like `007` and ZIP codes like `02134` stay text;
    - `date`: a real calendar date written `YYYY-MM-DD`.

  Anything else keeps the column text: one cell that does not fit (`n/a`, `1/2`,
  `2026-02-30`, a formula the export left as `1+1`), or fewer than three values. A
  swimlane column counts one value per swimlane, not one per card row, because the export
  repeats a lane's value on every row. `url`, `dropdown` and `multi_select` are never
  inferred.

  The inference changes a field's type, never a value: every typed cell is
  stored exactly as written. A field's type cannot be changed once it holds values, so a
  column typed wrongly cannot be fixed after the import; that is why the option is off by
  default.

  The response lists every typed column in
  `import_summary.inferred_field_types`, for example
  `[{"column": "Custom: Points", "field_type": "number"}]` (empty when nothing was typed;
  absent when the option was not `true`).

- **Cells are stored exactly as exported.** The export removes leading formula characters
  (`=`, `+`, `-`, `@`, tab, carriage return) from text values so a spreadsheet cannot run
  them, and that removal is irreversible: a text value `=1+1` is exported, and re-imported,
  as `1+1`. The importer does not un-escape and does not sanitize.
    - Number and checkbox values are written as stored, so a number such as `-5` keeps its
      sign, and with `infer_field_types` a number field's negative values come back as numbers.
    - A text field's `-5` is exported as `5`, so it can come back as a number field holding `5`.
- **Definitions** are created in header order, subject to the same limits as a JSON file:
  at most 30 card fields and 30 swimlane fields, unique names, validated as the field APIs
  validate them. A violation returns `400 Bad Request` and creates nothing, as does the
  same custom header appearing twice (`Duplicate custom field CSV headers: Custom: Region`).

    A card field and a swimlane field may share a name. A header with an empty name
  (`Custom: `) is skipped with a warning.
- **Swimlane values** are repeated on every card row of the lane in the export, so the
  importer takes the first non-empty cell per lane and field; a later, different value is
  ignored and reported once as a warning. Swimlane values import whatever the `cards`
  option says; card values follow it.
- **No dimensions and no plans.** A CSV does not say a field was a
  [dimension](../features/dimension-fields.md#dimension-fields-13), so a dimension's column
  imports as an ordinary field, and no [dimension plan](cards.md#dimension-plans-since-13)
  is created. A header the importer does not know, such as a hand-added plan column, is
  ignored (#2715, decided; see
  [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)).
  Use JSON to keep dimensions and their plans.
- **Blank cells** create no value. A value longer than 500 characters, one containing a NUL
  (`\x00`) byte, or one an extension validator refuses, is dropped with a warning and the import proceeds.

<a id="csv-cell-limits"></a>

**Cell limits (since 1.2).** The importer checks every row before creating anything.

A violation returns `400 Bad Request` as `Row N: <field> ...` and creates nothing. N counts data rows from 2 (the first data row is row 2), so it can differ from the physical line number when a quoted cell spans several lines. Echoed values are truncated.

Only cells the import writes are checked: with `cards` set to `false` the `Title`, `Description`, `Assignee` and `Weight` cells are skipped, and with `labels` set to `false` so is `Labels`. Ignored columns (`Priority`, `Card ID`, unknown headers and so on) are never checked.

| Field | Limit |
|---|---|
| `Title` | At most 500 characters |
| `Column`, `Swimlane` | At most 255 characters |
| `Labels` | Each comma-separated label at most 50 characters |
| `Weight` | An integer from -2147483648 to 2147483647 (a non-numeric value still imports as `1`) |
| `Due Date` | A real calendar date; `2020-02-30` is refused like any other invalid date |
| `Title`, `Description`, `Assignee`, `Column`, `Swimlane`, `Labels` | No NUL (`\x00`) bytes (`Custom:` cells keep the drop-with-warning rule above) |
| `name` form field | At most 255 characters and no NUL bytes, as for a JSON import |

The response gains `import_summary.warnings`, a list of strings (always present on a CSV
import, `[]` when nothing was dropped). It holds at most 20 entries followed by one
`…and N more` entry. A JSON import returns the key only when something was skipped or dropped (for example an entry requirement or a computed value), or when an [import with files](#import-with-files-since-13) added a file as an ordinary attachment because it could not be shown inline, with the same cap.

```json
"import_summary": {
  "options_applied": { "...": "..." },
  "skipped": { "...": "..." },
  "warnings": ["Swimlane 'East' field 'Owner' has conflicting values; kept 'Avery'."]
}
```

**Response** `201 Created`

Returns the new board in the shape of `GET /api/v1/boards/{id}/`, plus an `import_summary` object (the `BoardImportResponse` component in the OpenAPI document).

*Changed in 1.3 (#1903):* the body also carries `board` (the same board again) and `summary` (the same object as `import_summary`), so it has the same four keys as the [Trello import](#post-apiv1boardsimporttrello) and one client can read either. Nothing was removed: the board's fields stay at the top level. New clients should read `board` and `summary`.

```json
{
  "id": 512,
  "uid": "bd_1a2b3c4d5e6f7890",
  "name": "Imported: Roadmap",
  "owner": { "id": 7, "username": "alice", "display_name": "Alice" },
  "group": null,
  "created_at": "2026-04-21T14:02:11Z",
  "updated_at": "2026-04-21T14:02:11Z",
  "import_summary": {
    "options_applied": { "labels": false, "cards": true, "comments": true, "checklist": true, "history": false },
    "skipped": {
      "cards": 0,
      "comments": 0,
      "checklist_items": 0,
      "label_refs": 4,
      "movements": 12,
      "activities": 30,
      "colors": 0,
      "assignees": 0,
      "team_members": 0,
      "board_settings": 0
    }
  },
  "board": { "id": 512, "uid": "bd_1a2b3c4d5e6f7890", "name": "Imported: Roadmap", "...": "same fields as above" },
  "summary": { "options_applied": { "...": "same object as import_summary" }, "skipped": { "...": "" } }
}
```

#### Import summary

> **Added in 1.2**

| Field | Description |
|---|---|
| `import_summary.options_applied` | All five options as resolved, including dependents that followed `cards` |
| `import_summary.members` | What happened to the file's `members` entries |
| `import_summary.skipped.*` | How many items in the file the chosen options left out |

**Yes, but:**

- **`import_summary.members`, counts:** `in_file` (entries in `members`), `added` (people added), `unmatched` (names that matched no active account the importer can see; not on the server, deactivated and outside the pool count alike), `role_capped` (added as `member` because the file said `admin`) and `skipped` (malformed, unknown role, repeated, the importer, or already holding that role or higher).
- **`import_summary.members`, `added_members`:** a list of `{username, role}` for each person given a membership, with the role actually granted after the cap, sorted by username. Usernames are local to one instance, so check `added_members` after restoring onto another instance or after a rename.
- **`import_summary.skipped.*`, base keys:** `cards`, `comments`, `checklist_items`, `label_refs` (label references on cards), `movements`, and `activities`.
- **`import_summary.skipped.*`, added since 1.3:** `blocks` and `gate_transitions` (block and gate history of live and deleted cards, with `history` off; a blocked card's current block is card state and is written either way, so it is not counted) and `relations` (card relations, with `cards` off). The three are additive keys, `0` on a CSV import.
- **`import_summary.skipped.*`, names (since 1.3):** `team_members` (swimlane default-team usernames that matched no user the importer can see) and `board_settings` (a `commitment_column` or `swimlane_rollup_field` name the file does not define, or that is not allowed) are also counted; both are `0` on a CSV import. `board_settings` also counts each swimlane `not_applicable_tracks` entry naming a dimension that no column in the file tracks, which is dropped.
- **`import_summary.skipped.*`, `colors` (since 1.3):** different from the above: it counts column, swimlane, and label colors that were not hex and were replaced by the default (see [Color values](#color-values)).
- **`import_summary.skipped.*`, `assignees` (since 1.3):** also different: it counts card `assignee` and checklist item `assignee` names (CSV: the `Assignee` cell) that matched no user the importer can see, so that card or item was imported unassigned. Each reference counts, not each distinct name, and cards and checklist items are counted only when imported (`cards` on, and `checklist` on for items).
- **`import_summary.skipped.*`, not counted:** items the importer drops regardless of options (a label name with no definition, an activity with an unknown event type).
- **`import_summary.skipped.*`, with no options:** all are `0` when no options are sent, except `colors` and `assignees`, which can be non-zero with default options.
- **`import_summary.options_applied`:**
    - Also `shift_dates_from` (a `YYYY-MM-DD` string) when it was sent or the file's `date_anchor` was used in its place, `shift_dates` when it was sent, and `shift_dates_to` when it was sent and dates moved.
    - On a JSON import, `import_members` when it was sent; on a CSV import, `infer_field_types` when it was sent. A CSV import reports `comments`, `checklist`, and `history` equal to `cards`.
- **`import_summary.members`, presence:** JSON import with `import_members: true` only; absent otherwise.

The `board.created` event for the new board carries the resolved options as an additional `import_options` field.

**Errors**

Since 1.3 (#1903) every error body is `{"detail": "...", "code": "..."}` (the `ImportError` component). `detail` is for people and may be reworded; branch on `code`. See [Import error codes](#import-error-codes).

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "...", "code": "..."}` | The file or the `options` are invalid (causes below) |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided.", "code": "not_authenticated"}` | Caller is not authenticated. |
| `403 Forbidden` | `{"detail": "...", "code": "permission_denied"}` | `group_id` was supplied for a group the caller can see but is not an admin of (since 1.2) |
| `404 Not Found` | `{"detail": "...", "code": "not_found"}` | `group_id` does not match a group that exists and is visible to the caller |
| `429 Too Many Requests` | `{"detail": "...", "code": "throttled"}` | The `board_import` rate limit was exceeded. |

**Yes, but:**

- **`400 Bad Request`, file:** the file is missing, empty, has an unsupported extension, exceeds the import size limit, is not valid JSON/CSV, or references columns/swimlanes that fail validation.
- **`400 Bad Request`, size:** the code is `file_too_large`. The limit is the larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES`, default 25 MB, reported as `board_import_max_bytes` on [`site-config`](authentication.md#get-apiv1authsite-config). Before 1.3 it was `MAX_UPLOAD_SIZE_BYTES` alone, default 10 MB.
- **`400 Bad Request`, `options`:** also returned when `options` is not valid JSON, is not an object, has an unknown key, has a non-boolean value, sets `comments`, `checklist`, or `history` to `true` with `cards` set to `false`, or (for a CSV file) has any key other than `labels`, `cards` and `infer_field_types`.
- **`400 Bad Request`, CSV:** a CSV file also returns `400` for a cell over the [CSV cell limits](#csv-cell-limits), a NUL byte, or an impossible `Due Date`.
- **`404 Not Found`:** *(1.2+)* also returned, with nothing created, when the group is deleted while the import runs. A group delete that arrives while an import into it is in flight waits for it and then detaches the new board from the group.

#### Import error codes

> **Added in 1.3** (#1903). Both import endpoints use these. A code is never renamed or removed; new ones may be added, so treat an unknown code like `invalid_import`.

| `code` | Status | Meaning |
|---|---|---|
| `no_file` | `400` | No `file` part in the upload. |
| `file_too_large` | `400` native, `413` Trello | The file is over the size limit. |
| `unsupported_format` | `400` | Native import only: neither a `.json` nor a `.csv` file. |
| `invalid_file` | `400` | The file cannot be read as its format: not UTF-8, not valid JSON or CSV, an empty CSV, nested too deeply, or JSON that is not an export (not an object; for Trello, no `lists` and `cards`). |
| `limit_exceeded` | `400` | A count cap is exceeded |
| `invalid_options` | `400` | `options` (native) or `mapping` (Trello) is invalid. |
| `invalid_name` | `400` | `name` is invalid (too long, a NUL character, or not a string). |
| `invalid_mode` | `400` | Trello only: not exactly one of `?dry_run=true` and `?confirm=true`. |
| `file_mismatch` | `400` | Trello only: on `confirm`, `file_sha256` does not match the uploaded file. |
| `group_bundle` | `400` | Native import only: the file is a [group export](groups.md#group-import), or has a `bundle` or `bundle_version` key |
| `invalid_import` | `400` | Any other problem with the file's contents: a missing field, a wrong type, a reference to an undefined column or swimlane, a value that cannot be stored, or, on Trello `confirm`, no lists to import. |

**Yes, but:**

- **`limit_exceeded`:**
    - For a native file: cards, columns, swimlanes, labels, rows, distinct usernames, `members` entries (with `import_members`), relations, CSV header columns, `dimension_plans` entries, a per-card child list, or (since 1.3, JSON only) the JSON objects and arrays, the commas between values or the memory for the text of the file.
    - For a Trello file: lists, cards, labels, members, actions, checklists, attachments, comments, a per-card list, or the JSON objects and arrays or the commas between values in the file.
- **`group_bundle`:** import such a file with `POST /api/v1/groups/import/`.

Errors raised before or around the importer carry the framework's code for them instead, for example `not_authenticated` or `authentication_failed` (`401`), `permission_denied` (`403`), `not_found` (`404`), `unsupported_media_type` (`415`), `throttled` (`429`), and `parse_error` (`400`, a malformed multipart body). One `400` has no `code`: a request in a charset other than UTF-8 is refused before it reaches the API (`{"detail": "Unsupported request charset. Use UTF-8."}`), on every endpoint.

### `POST /api/v1/boards/import/trello/`

> **Added in 1.2** (#456)

Import a Trello JSON export (Trello: **Menu → Print, export, and share → Export as JSON**) into a new board. The flow is stateless and has two steps: call with `?dry_run=true` for a preview of exactly what will be created, then re-upload the same file with `?confirm=true` to create the board. Both modes run the same parsing and mapping code, so the preview is what the import does.

The import is **synchronous**: the board exists when the `201` returns, bounded by the upload size cap, the count caps below, and the rate limits. Imported content sends no notifications (no @mention, assignment, or card-moved) and records no movement history for imported cards.

**Permission:** authenticated user. When `group_id` is set, the caller must be an admin of that group or of one of its ancestor groups (or a site admin with all-content access) in **both** modes, so a preview cannot be used to probe a group the caller could not import into. The caller becomes the board's owner and admin.

**Query parameters** — specify exactly one:

| Parameter | Description |
|---|---|
| `dry_run=true` | Parse and plan only. Returns `200 OK` with the preview. Creates nothing. |
| `confirm=true` | Create the board. Returns `201 Created`. |

Sending neither, or both, returns `400 Bad Request` (`"Specify exactly one of ?dry_run=true or ?confirm=true."`).

**Request** (`multipart/form-data`)

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | file | yes | The Trello JSON export. Maximum size is `IMPORT_MAX_SIZE_BYTES` (default 25 MB). |
| `name` | string | no | Board name |
| `group_id` | integer | no | Place the imported board into this group |
| `mapping` | string (JSON) | no | JSON-encoded object of mapping options, described below |
| `file_sha256` | string | no | On `confirm`, the `file_sha256` returned by the preview |

**Yes, but:**

- **`name`:**
    - Defaults to the Trello board's name.
    - Maximum 255 characters.
    - Only used on `confirm`.
- **`group_id`:**
    - Requires group admin.
    - It also widens the pool used for [member matching](#member-matching).
- **`mapping`:**
    - Omitted or blank means all defaults.
    - Send the same `mapping` on `dry_run` and `confirm`.
- **`file_sha256`:** if present and it does not match the uploaded file, the request is rejected with `400`, so a different file cannot be swapped in between preview and confirm.

**`mapping` options** — unknown keys return `400`.

An export, or a `mapping`, that contains an unpaired UTF-16 surrogate (`"\ud800"`, valid JSON that PostgreSQL cannot store) returns `400` naming the surrogate's code point.

| Key | Type | Default | Description |
|---|---|---|---|
| `swimlane_label_ids` | string[] | `[]` | Trello label ids to turn into swimlanes, in the order given |
| `default_swimlane_name` | string | `"Unassigned"` | Name of the swimlane for cards that have no mapped label |
| `include_archived_lists` | boolean | `false` | Import archived (closed) lists as columns, and their cards as archived cards. |
| `add_matched_members` | boolean | `false` | Add [matched members](#member-matching) to the board and assign them to their cards. |

**Yes, but:**

- **`swimlane_label_ids`:**
    - The ids come from `mapping.labels[].trello_id` in the preview.
    - Only named labels are eligible (`swimlane_eligible: true`).
- **`default_swimlane_name`:** it must be non-empty and must not equal the name of a label mapped to a swimlane.

**Mapping rules**

- **Lists to columns**, ordered by Trello position and renumbered densely from 0. Archived lists are skipped unless `include_archived_lists` is `true`; their cards are then imported as archived cards.

    Without that option, cards in archived lists are skipped. Cards that reference a list missing from the export are skipped.

- **Labels** keep their names. Trello color names are converted to hex (`#RRGGBB`); an unnamed label is named after its color. A duplicate name gets a `" (2)"` suffix (then `(3)`, and so on).
- **Labels to swimlanes** for the labels listed in `swimlane_label_ids`. A card goes to the swimlane of the first mapped label in **the card's own label order**; any other mapped labels stay as ordinary labels. Cards with no mapped label go to the default swimlane.
- **Checklists** are flattened into one checklist per card. When a card has several checklists, each item's text is prefixed with its checklist name. Since 1.3 (#2197) a checklist item keeps its Trello due date (`due`, converted to a UTC date like a card's; an unreadable one is left empty and counted in `invalid_due_dates`) and its member (`idMember`), matched like card members below.
- **Comments** are imported with their original timestamps.
- **Archived cards** (closed in Trello) are imported archived.
- **Attachments** are not copied. Each attachment is appended to the card description as a link, and only `http` and `https` URLs are kept. Uploaded files are reported under `unmappable` as `attachment_files`.
- **Due dates** are converted to a UTC date.

#### Member matching

A Trello member matches a Visiban user when the Trello **username** equals the Visiban username exactly, ignoring case. Display and full names are never used.

Matching considers only users the caller can already see: co-members of the caller's boards and groups, and members and owner of the target group. Site admins can match any active user.

This stops a crafted file from probing whether a username exists. The response reports only a **count** of matches, never which accounts.

- `add_matched_members: false` (default): matched users are not added to the board and cards are left unassigned.
- `add_matched_members: true`: matched users are added to the board with the `member` role and assigned to their cards (the first matched Trello member on each card) and, since 1.3, to their checklist items.
    - Since 1.3 each added user gets a `board_invite` notification, as an add through the [members endpoint](#members) does, unless they turned board invite notifications off; assigning cards or checklist items still sends none.
    - No `member.added` change-feed event is recorded for them: the board is new in the same request, and its `board.created` event carries the member count.
- A checklist item whose member did not match, or any checklist item when `add_matched_members` is `false`, imports unassigned (#2197).

Since 1.2 (#1702), with either setting, every comment is authored by the importer and keeps its Trello time. The Trello author's display name is kept as text in the comment's `imported_from_username` (at most 150 characters, line breaks collapsed), never matched to an account, and the body starts with the plain-text line `(imported from Trello)`. Earlier versions authored a matched member's comments as that member when `add_matched_members` was `true`, and put the author's name in the body (`Full Name (imported from Trello):`) otherwise; comments imported then are unchanged.

Unmatched members are listed in the preview by their Trello name (from the uploader's own file).

**Import limits.** Exports over any of these caps return `400 Bad Request`:

| Item | Cap |
|---|---|
| Lists | 50 |
| Cards | 5,000 |
| Labels | 200 |
| Checklist items | 20,000 |
| Comments | 20,000 |
| Members | 1,000 |
| Actions (Trello activity entries, including comments) | 50,000 |
| Attachments (all cards) | 20,000 |
| Label or member references on one card | 500 |
| JSON objects and arrays in the file | 1,000,000 |
| Commas between JSON values in the file (since 1.3) | 2,000,000 |

**Rate limits**

| Mode | Scope | Limit |
|---|---|---|
| `dry_run=true` | `board_import_preview` | 60/hour per authenticated user |
| `confirm=true` | `board_import` | 10/hour per authenticated user, **shared** with [`POST /api/v1/boards/import/`](#post-apiv1boardsimport) |

Exceeding either limit returns `429 Too Many Requests`. Previews are throttled separately, so re-previewing while you adjust the mapping does not use up the import budget.

**Response** `200 OK` (`dry_run=true`) — the preview:

```json
{
  "source": "trello",
  "file_sha256": "9f2b6c1d0a7e4f38b5c9d2e1a4f7083c6b5d9e2f1a0c8b7d6e5f4a3b2c1d0e9f",
  "board": { "name": "Website Relaunch", "description": "Q4 marketing site rebuild" },
  "counts": {
    "lists": 5,
    "lists_archived": 1,
    "cards": 42,
    "cards_archived": 6,
    "labels": 8,
    "checklists": 7,
    "checklist_items": 31,
    "comments": 58,
    "attachments": 9,
    "members": 4
  },
  "result": {
    "columns": 4,
    "swimlanes": 3,
    "labels": 8,
    "cards": 37,
    "cards_archived": 2,
    "checklist_items": 28,
    "comments": 52
  },
  "mapping": {
    "columns": [
      { "trello_id": "64f1a2b3c4d5e6f708192a3b", "name": "Backlog", "position": 0, "card_count": 12, "archived": false },
      { "trello_id": "64f1a2b3c4d5e6f708192a3c", "name": "Old ideas", "position": null, "card_count": 5, "archived": true }
    ],
    "labels": [
      {
        "trello_id": "64f1a2b3c4d5e6f708192a40",
        "name": "Design",
        "color": "#9F8FEF",
        "original_color": "purple",
        "card_count": 14,
        "swimlane_eligible": true
      }
    ],
    "swimlanes": [
      { "name": "Design", "label_id": "64f1a2b3c4d5e6f708192a40" },
      { "name": "Unassigned", "label_id": null }
    ],
    "default_swimlane": "Unassigned"
  },
  "members": {
    "total": 4,
    "matched": 2,
    "unmatched": [
      { "trello_id": "5a1b2c3d4e5f6a7b8c9d0e1f", "full_name": "Priya Nair" },
      { "trello_id": "5a1b2c3d4e5f6a7b8c9d0e20", "full_name": "Tom Becker" }
    ]
  },
  "options": {
    "swimlane_label_ids": ["64f1a2b3c4d5e6f708192a40"],
    "default_swimlane_name": "Unassigned",
    "include_archived_lists": false,
    "add_matched_members": false
  },
  "warnings": [
    {
      "code": "archived_lists_skipped",
      "message": "Archived lists and their cards will be skipped. Turn on “Include archived lists” to import them.",
      "count": 1
    },
    {
      "code": "matched_members_not_added",
      "message": "Matched members will not be added to the board and assignees are left empty.",
      "count": 2
    }
  ],
  "unmappable": [
    { "kind": "attachment_files", "count": 9 },
    { "kind": "power_up_data", "count": 3 }
  ]
}
```

In `mapping.columns`, `position` is `null` for a list that will not be imported (an archived list while `include_archived_lists` is `false`). `mapping.columns[].name` and `mapping.labels[].name` are the final names after de-duplication.

`counts` describes the Trello file; `result` describes what will be created.

**`warnings`** — each entry is `{code, message, count}` and is only present when `count` is greater than zero. Codes:

| Code | Meaning |
|---|---|
| `archived_lists_skipped` | Archived lists (and their cards) will be skipped; `include_archived_lists` is `false`. |
| `cards_in_archived_lists_skipped` | Cards in archived lists will be skipped. |
| `cards_missing_list` | Cards referencing a list that is not in the export will be skipped. |
| `multiple_swimlane_labels` | Cards with more than one swimlane label go to the swimlane of their first such label. |
| `checklists_flattened` | Cards with several named checklists get one combined checklist with prefixed item text. |
| `invalid_due_dates` | Due dates that could not be read will be left empty. |
| `descriptions_truncated` | Card descriptions longer than 50,000 characters (including the appended attachment links) will be shortened to 50,000. |
| `comments_truncated` | Comments longer than 10,000 characters (including the `(imported from Trello)` line) will be shortened to 10,000. |
| `unknown_labels` | Label references missing from the export will be ignored. |
| `comments_may_be_incomplete` | The export hit Trello's 1,000-action limit, so older comments may be missing. |
| `matched_members_not_added` | Members matched but `add_matched_members` is `false`. Only present when `false`. |
| `unmatched_members` | Members with no matching Visiban user are not assigned to cards or checklist items. |

**`unmappable`** — Trello data that has no Visiban equivalent and is dropped. Each entry is `{kind, count}`, present only when the count is greater than zero. Kinds:

| Kind | Meaning |
|---|---|
| `attachment_files` | Attachments (only a link is preserved in the card description; file contents are not copied). |
| `custom_fields` | Trello custom field definitions and per-card values. |
| `power_up_data` | Power-Up data on the board or on cards. |
| `start_dates` | Card start dates. |
| `stickers` | Card stickers. |

**Response** `201 Created` (`confirm=true`)

The board comes back as `board`, with a `summary`. `board` has the shape of `GET /api/v1/boards/{id}/`; `summary` repeats the preview's `counts`, `result`, `warnings`, and `unmappable`. The OpenAPI document names these `TrelloImportPreview` (the `dry_run=true` 200) and `TrelloImportConfirm` (this 201).

*Changed in 1.3:* the body also carries the native import's envelope: the board's fields at the top level and the summary again as `import_summary`, so both imports return the same four keys (`board`, `summary`, `import_summary`, and the board's fields). Nothing was removed.

The summary's contents still differ by source: a Trello summary has `counts`, `result`, `warnings` (objects) and `unmappable`; a native one has `options_applied`, `skipped` and `warnings` (strings; always for CSV, and for JSON only when there is something to report, such as a skipped entry requirement or a file added as an ordinary attachment, since 1.3). Error bodies carry a `code` (see [Import error codes](#import-error-codes)).

```json
{
  "board": {
    "id": 513,
    "uid": "bd_7c1e9a4b2d6f8035",
    "name": "Website Relaunch",
    "owner": { "id": 7, "username": "alice", "display_name": "Alice" },
    "group": null,
    "created_at": "2026-09-26T14:02:11Z",
    "updated_at": "2026-09-26T14:02:11Z"
  },
  "summary": {
    "counts": {
      "lists": 5, "lists_archived": 1, "cards": 42, "cards_archived": 6, "labels": 8,
      "checklists": 7, "checklist_items": 31, "comments": 58, "attachments": 9, "members": 4
    },
    "result": {
      "columns": 4, "swimlanes": 3, "labels": 8, "cards": 37,
      "cards_archived": 2, "checklist_items": 28, "comments": 52
    },
    "warnings": [
      {
        "code": "archived_lists_skipped",
        "message": "Archived lists and their cards will be skipped. Turn on “Include archived lists” to import them.",
        "count": 1
      }
    ],
    "unmappable": [
      { "kind": "attachment_files", "count": 9 }
    ]
  },
  "import_summary": { "counts": { "...": "same object as summary" } },
  "id": 513,
  "uid": "bd_7c1e9a4b2d6f8035",
  "name": "Website Relaunch",
  "...": "the rest of the board's fields, as under board"
}
```

Creating the board broadcasts `board.created` on the same channels as the native import.

**Errors**

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "...", "code": "..."}` | The request, the file or the `mapping` is invalid (causes below) |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided.", "code": "not_authenticated"}` | Caller is not authenticated. |
| `403 Forbidden` | `{"detail": "...", "code": "permission_denied"}` | `group_id` was supplied for a group the caller can see but is not an admin of (since 1.2), or the account has a pending password or username change |
| `404 Not Found` | `{"detail": "...", "code": "not_found"}` | `group_id` does not match a group that exists and is visible to the caller |
| `413 Content Too Large` | `{"detail": "File too large. The maximum size for a Trello import is 25 MB.", "code": "file_too_large"}` | The file is larger than `IMPORT_MAX_SIZE_BYTES` |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ...", "code": "throttled"}` | Rate limit exceeded; see **Rate limits** above. |

**Yes, but:**

- **`400 Bad Request`, request and file:** neither or both of `dry_run` / `confirm` given; `file` missing; the file is not valid UTF-8 JSON or is nested too deeply; it is not a Trello export (`lists` and `cards` are required); a schema or type error (the message names the offending field); or an [import cap](#post-apiv1boardsimporttrello) is exceeded.
- **`400 Bad Request`, `mapping`:** `mapping` is not a JSON object, has an unknown key, has a wrong type, lists a label that is not a named label in the export, or uses a `default_swimlane_name` that collides with a mapped label.
- **`400 Bad Request`, on `confirm`:** `file_sha256` does not match the uploaded file, or there are no lists to import (for example, every list is archived and `include_archived_lists` is `false`).
- **`404 Not Found`:** *(1.2+)* also returned, with nothing created, when the group is deleted while the import runs. A group delete that arrives while an import into it is in flight waits for it and then detaches the new board from the group.
- **`413 Content Too Large`:** the native import endpoint returns `400` for an oversized file.

---

## Members

### `POST /api/v1/boards/{id}/members/`
Add or update a board member. Requires board admin: a caller with no access gets `404`, a member below admin gets `403`. Cannot modify a site admin's existing board membership (the same restriction as `DELETE` below); a site admin with no membership on the board is added like any other active user.

For a caller who is not a site admin, the response (and the `member.added` / `member.updated` event) omits `is_site_admin` for every target. `is_site_admin` is therefore optional here (not in the OpenAPI `required` list): a site-admin caller gets it, others do not.

When the target is a site admin with no direct membership, the stored role is the higher of the requested role and the role the user already holds through a group, so the new membership never lowers it. Any other user's new direct membership keeps its ordinary precedence over a group-inherited role.

*(1.3+, #1942)* A request that would store a role below `admin` for a user who is already an admin of the board through its group (or a parent group) returns `400 Bad Request` with `"code": "group_admin_role_floor"` and writes nothing. Branch on `code`. Raising the stored role to `admin`, or a request that leaves the stored role as it is, is accepted, and removing a direct membership returns the user to their group role.

*(1.3+, #1828)* A request that would give the board owner a stored role below `admin` returns `400 Bad Request` and writes nothing, for every caller including site admins:

```json
{"detail": "The board owner's membership cannot be removed or demoted. The owner keeps admin access to the board while they own it.", "code": "board_owner_protected"}
```

Branch on `code`, not on `detail`, which may be reworded. That covers naming a lower `role` for the owner, and adding an owner who has no membership row without `role` (a new row defaults to `member`).

Setting the owner to `admin` is accepted, and so is a request that names no `role` for an owner who already has a row (it keeps the stored role, so it is not a demotion). Before 1.3 these requests succeeded, but changed nothing the owner could do: the owner holds `admin` through board ownership whatever the row says. The other `400`s from this endpoint carry `detail` only.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request` (it returned `500` before). Since 1.2 a `user_id` that is present but not an integer, or is beyond the 64-bit integer range, is a `400` too: a non-integer value used to answer `404` and an out-of-range one `500`. An omitted `user_id` still answers `404`.

**Request** `{ "user_id": 42, "role": "member", "is_moderator": true }`

| Field | Required | Description |
|---|---|---|
| `user_id` | ✓ | ID of the user to add or update |
| `role` | | Role to assign |
| `is_moderator` | | Boolean. Grants content-moderation rights (delete/archive others' content) |

**Yes, but:**

- **`role`:**
    - Before 1.2 an omitted `role` reset an existing member to `"member"`.
    - When omitted, a new membership gets `"member"` and an existing membership keeps its current role.
    - A request that only sets `is_moderator: true` on a collaborator or viewer, with no `role`, returns `400 Bad Request`, the same as sending that role explicitly.
    - Valid: `admin`, `member`, `collaborator`, `viewer`. Any other value, or a non-string, returns `400 Bad Request` with `{"detail": "Role must be one of: ..."}`.
- **`is_moderator`:**
    - Only valid for `member` and `admin` roles; setting `true` on a collaborator or viewer returns `400 Bad Request`.
    - Automatically cleared when demoting to collaborator or viewer. Also cleared when a collaborator or viewer is promoted to member or admin without an explicit `is_moderator` in the request (an explicit value wins; role edits made in the Django admin do not clear it).
- **`user_id`:**
    - A new membership needs an active user: an id that matches no user and an id that matches an inactive user both return the same `404 Not Found`.
    - A user who already has a membership can have the role updated whatever their status.

**Visibility of `is_moderator` in board responses (since 1.1; self-row exception since 1.2):** the `is_moderator` field is included in the `members` array of `GET /api/v1/boards/{id}/full/` for `admin` and `site_admin` requesters, on every row.

- A lower-role requester (`member`, `collaborator`, `viewer`) receives the field only on the row belonging to themselves, so a member promoted to moderator can see their own entitlement. Every other row omits it.
- This endpoint's own response always carries the field, since it requires board admin.
- The `member.added` / `member.updated` WebSocket broadcast and the [change feed](events.md) apply the identical self-row rule per recipient: the subscriber's/reader's own row always carries the field, every other non-admin-visible row omits it.

**Member row `role` and assignability (since 1.3):** in the `members` array of `GET /api/v1/boards/{id}/full/`, the board owner's row has `role: "admin"`, the role the board grants them, even when they hold an explicit membership with a lower stored role; that row keeps its membership `id`.

- *(1.3+)* The members endpoints refuse to remove or demote the owner's membership (see below), so such a row can only be raised back to `admin`. Before 1.3 such a row showed the stored role.
- A row whose stored role is not one of `admin`, `member`, `collaborator` or `viewer` is listed as stored, so an admin can find and remove it; it grants no access, and the server refuses that user as a card assignee.
- A client building an assignee picker should offer only rows with `role` `admin`, `member`, `collaborator` or `site_admin`, plus any row with `has_all_content_access: true`. The Visiban web app does this in every assignee picker since 1.3. What the server enforces is unchanged.

**`has_all_content_access` on member rows (since 1.3):** for a board `admin` or `site_admin` requester (board role `site_admin`, or an instance site admin on any board role), each row in the `members` array of `GET /api/v1/boards/{id}/full/` carries a boolean `has_all_content_access`.

- It is `true` when the member has `can_access_all_content`, which always resolves to full access ahead of any explicit membership. A row can therefore carry a stored `role` such as `viewer` while the member still has full access; use this field, not `role`, to tell.
- It is present on every row the requester receives (direct, group-inherited and owner rows), and rows with `role: "site_admin"` are always `true`. Requesters below `admin` omit the key.
- It does not widen who is listed: the all-content users with no role on the board still appear only for a site-admin requester. It is never added to the nested `user` object.

**`is_site_admin` on member rows (since 1.2):** each row in the `members` array of `GET /api/v1/boards/{id}/full/` carries a boolean `is_site_admin`, the member's instance-level site-admin flag, the same flag this endpoint and `DELETE` below check.

- **Who receives it:** the field is present only for `admin` and `site_admin` requesters, subscribers and readers, and there is no self-row exception (read your own flag from `/api/v1/auth/me/`).
- **Events:** the response of this endpoint and the `member.added` / `member.updated` events this endpoint produces (WebSocket broadcast and [change feed](events.md)) carry it only when the caller who made the change is a site admin. The payload is built once, so subscribers of any role do not receive it otherwise; a client re-reads the board to get the flag. A `member.added` event from invite redemption keeps its documented payload, which subscribers receive according to their role.
- **How to use it:** use it, not `role`, to decide whether a row can be edited: `role: "site_admin"` means the member has `can_access_all_content`, which is a separate flag.
- **On `/full/`:** a board admin who is not a site admin receives it only on rows backed by a membership on this board (`id` not `null`), which are the only rows this endpoint refuses to change for them; group-inherited and owner rows omit it for that requester (since 1.2). A site-admin requester (board role `site_admin`, or an instance site admin) receives it on every row.
- It is never added to the nested `user` object.

### `DELETE /api/v1/boards/{id}/members/{user_id}/`
Remove a member. Requires board admin.

Cannot remove a site admin who is a member of the board. Returns `204` when the membership is removed.

*(1.3+)* Removing the board owner's membership returns `400 Bad Request` with the same `{detail, code}` body as `POST` above (`code` `board_owner_protected`) and writes nothing, for every caller including the owner and site admins. Before 1.3 it answered `204` but the owner kept admin access through board ownership and only disappeared from the roster. The owner leaves a board by deleting it.

If the user has no membership on the board, the response is the same `404 Not Found` (status and body) whether the id is unknown, belongs to an inactive user, or belongs to an active user who is not a member. An inactive user who has a membership can be removed.

---

## Board invites

> **Added in 1.2**

A board admin can email a **single-use invite** to someone who may not have an account yet, or create a **shareable invite link** to paste anywhere.

- The invite token (`vbnb_` prefix) travels only in the email, or, for a shareable link, in the create response, once; it is never returned again. Only its first 8 characters (`prefix`) are shown.
- The address it was sent to is not stored. *(1.2+)* An emailed invite stores a keyed fingerprint of that address instead, and redeeming it requires an account with that address (see `POST /api/v1/boards/join/{token}/` below).

    The fingerprint is never returned by any endpoint or event. Shareable links have no fingerprint.

- Invites grant `member`, `collaborator` or `viewer`: never `admin`, and never the moderator flag. A board invite never adds anyone to the board's group.

### `GET /api/v1/boards/{id}/invite-links/`
List the board's invites, newest first, as a bare array (not paginated). Requires board admin (an admin of the board, the owner, an admin of the board's group, or a site admin with all-content access). Returns **every pending invite plus at most the 50 most recent past ones** (used, expired or revoked); older history is not returned.

*(1.3+)* The `X-Total-Count` response header gives the board's invite count including the ones left out, and `X-Truncated` is `true` when older past invites were left out (`false` otherwise). A caller with no access to the board, or for a board that does not exist, gets `404`, an unauthenticated request `401`, the same as the members endpoints.

| Field | Description |
|---|---|
| `id`, `prefix`, `name` | Identity. `name` is empty for emailed invites, and optional for shareable links. |
| `role` | `member`, `collaborator` or `viewer`. |
| `delivery` | `email` for emailed invites, `link` for shareable links. |
| `created_at`, `created_by_username` | When and by whom it was sent |
| `expires_at`, `is_expired`, `single_use`, `used_at` | Lifetime. |
| `status` | `pending`, `used`, `expired` or `revoked` (precedence revoked > used > expired) |
| `can_register` | Advisory: whether a new person could create an account from this invite under the site's **current** registration mode |
| `use_count` | How many **distinct people** have redeemed the invite *(1.2)* |

**Yes, but:**

- **`status`, inactive sender:** a pending invite whose sender's account was deleted, or who is no longer an admin of the board, is reported as `revoked` (the join endpoints refuse it the same way) although nobody revoked it explicitly. It frees its slot in the cap for its kind: the 50 pending emailed invites, or the 5 active shareable links.
- **`status`, reversal:** this is **not written** to the invite: if the sender regains board admin, the invite reads as `pending` and can be redeemed again (until it expires). To make it permanent, revoke it with `DELETE` below, which accepts it because it was never actually revoked.
- **`can_register`:**
    - It is computed when you read it, so it changes if the mode or the sender's site-admin status changes.
    - Always `false` when `status` is not `pending`, and always `false` for a shareable link unless the site is `open`.
- **`created_by_username`:** `null` when the sender's account was deleted.
- **`use_count`:**
    - The first redemption by each account counts once, and following the link again later does not add to it.
    - A multi-use shareable link never sets `used_at`, so this is its only usage signal.

**Example response**

```json
[
  {
    "id": 42,
    "prefix": "vbnb_3f9",
    "name": "",
    "role": "collaborator",
    "delivery": "email",
    "created_at": "2026-10-06T14:02:11.512Z",
    "created_by_username": "alice",
    "expires_at": "2026-10-13T14:02:11.498Z",
    "is_expired": false,
    "single_use": true,
    "used_at": null,
    "status": "pending",
    "can_register": true,
    "use_count": 0
  },
  {
    "id": 37,
    "prefix": "vbnb_c07",
    "name": "",
    "role": "viewer",
    "delivery": "email",
    "created_at": "2026-10-02T09:15:40.003Z",
    "created_by_username": null,
    "expires_at": "2026-11-01T09:15:39.990Z",
    "is_expired": false,
    "single_use": true,
    "used_at": null,
    "status": "revoked",
    "can_register": false,
    "use_count": 0
  }
]
```

The second invite was sent by an account that has since been deleted, so it lists as `revoked` even though `DELETE` was never called.

### `POST /api/v1/boards/{id}/invite-links/`
> **Added in 1.2**

Create a **shareable invite link** (`delivery: "link"`). Requires board admin, with the list's permission matrix: `403` for a caller who can see the board but is not a board admin, `404` for a missing board or no access, `401` unauthenticated.

**Request** `{ "role": "viewer", "expiry_days": 7, "single_use": false, "name": "Contractors" }`

| Field | Required | Description |
|---|---|---|
| `expiry_days` | ✓ | `1`, `7` or `30` |
| `role` | | `member` (default), `collaborator` or `viewer`. `admin` is refused with `400`. |
| `single_use` | | `false` (default) or `true` |
| `name` | | Up to 100 characters, to tell links apart |

**Yes, but:**

- **`expiry_days`:**
    - **Required:** a shareable board link always expires, so there is no "never" option.
    - *(1.2+)* Group links always expire too, with `expiry_days` defaulting to `7`; see [Groups](groups.md#post-apiv1groupsidinvite-links).
    - Missing, `null` or any other value is refused with `400`.
- **`single_use`:**
    - With `false`, anyone holding the link can join until it expires or is revoked.
    - With `true`, the first redemption consumes it.
- **`name`:** leading and trailing whitespace is trimmed; the default is empty.

**Response** `201 Created`: the list row above plus `token`, the raw `vbnb_` token. **This is the only time the token is returned**; only its SHA-256 hash is stored. The join URL is `<site>/join/<token>`.

The field is named `token` here and on the [group invite-link create response](groups.md#post-apiv1groupsidinvite-links), but `raw_token` on the [site invite-link create response](admin.md#post-apiv1admininvite-links). The names differ for historical reasons and are frozen by the 1.0 contract: no rename before a major version. A consistent alias is planned for the next major version; until then each endpoint keeps its name.

(`can_register: true` in the example below is for an `open` site; on an `invite_only` or `closed` site it is `false` for every shareable link.)

```json
{
  "id": 51,
  "prefix": "vbnb_8a2",
  "name": "Contractors",
  "role": "viewer",
  "delivery": "link",
  "created_at": "2026-10-07T09:30:00.120Z",
  "created_by_username": "alice",
  "expires_at": "2026-10-14T09:30:00.101Z",
  "is_expired": false,
  "single_use": false,
  "used_at": null,
  "status": "pending",
  "can_register": true,
  "use_count": 0,
  "token": "vbnb_8a2c0f…"
}
```

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | field errors (example below) | Missing or invalid `expiry_days`, invalid `role`, a non-boolean `single_use`, or a `name` over 100 characters. |
| `400 Bad Request` | `{"detail": "Maximum of 5 active invite links reached. Revoke a link to create a new one."}` | The board already has **5 active shareable links** |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided."}` | No credentials. |
| `403 Forbidden` | `{"detail": "You must be a board admin to manage invites."}` | The caller can see the board but is not a board admin |
| `404 Not Found` | `{"detail": "..."}` | No such board. |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ..."}`, `Retry-After` header | The caller's standard per-user API budget (DRF `user` scope, 5000 requests/hour, shared with every other authenticated endpoint) is spent. |

**Yes, but:**

- **Active links:**
    - Active means pending: not revoked, not consumed, not expired, and its creator is still a board admin.
    - Emailed invites have their own cap and never count.
- **`403 Forbidden`:** a caller with no access to the board gets `404`.

Example field-error body, for `{"role": "admin", "single_use": "maybe"}`:

```json
{
  "role": ["\"admin\" is not a valid choice."],
  "expiry_days": ["This field is required."],
  "single_use": ["Must be a valid boolean."]
}
```

The cap is checked under a lock on the board row, so concurrent requests cannot exceed it. Creation is throttled only by the standard per-user API rate (the DRF `user` scope, 5000 requests/hour per account), like group link creation; the cap bounds what a burst can mint. It publishes `invite_link.created` on the board channel, like a send.

**Who can join with a shareable link** depends on the site's registration mode:

| Mode | New account from the link | Existing account |
|---|---|---|
| `open` | Yes — the person signs up, then the SPA's follow-up join redeems the link. | Joins. |
| `invite_only` | **Never**, whoever created the link | Joins. |
| `closed` | Never. | Joins. |

**Yes, but:**

- **`invite_only`:** only an emailed single-use invite sent by a site admin admits a new account (see [Authentication](authentication.md#invite-only-mode)).

A multi-use link increments `use_count` once per person who redeems it and never sets `used_at`; a single-use link is consumed by its first redemption. Redemption follows the access rules under `POST /api/v1/boards/join/{token}/` below: it never changes an existing membership and never grants the board's group.

### `POST /api/v1/boards/{id}/invite-links/send/`
Email one invite. Requires board admin. Same contract as the [group send endpoint](groups.md): the response is identical whether the address belongs to a member, another user, or nobody, and the email is always sent.

**Request** `{ "email": "sam@example.com", "role": "collaborator", "expiry_days": 30 }`

| Field | Required | Description |
|---|---|---|
| `email` | ✓ | One address. Whitespace, display names and lists are refused. |
| `role` | | `member` (default), `collaborator` or `viewer`. `admin` is refused with `400`. |
| `expiry_days` | | `1`, `7` (default) or `30`. Any other value is refused with `400`. |

**Responses**

| Status | Body | When |
|---|---|---|
| `202 Accepted` | `{"detail": "Invite sent", "sent_to": "...", "delivery": "console"?}` | Sent. `delivery: "console"` only in development, when mail is printed to the server console. |
| `400 Bad Request` | field errors, or `{"code": "invite_email_cap_reached", "detail": "..."}` | Invalid input, or the board already has 50 pending emailed invites (invites from a deleted sender or one who is no longer a board admin do not count). |
| `403 Forbidden` | `{"code": "invite_email_disabled", ...}` or `{"detail": "..."}` | Email invites are switched off, or the caller can see the board but is not a board admin |
| `429 Too Many Requests` | `Retry-After` header | A send budget is spent |
| `502 Bad Gateway` | `{"code": "<smtp code>", "detail": "..."}` | The mail server refused the message |

**Yes, but:**

- **`403 Forbidden`:**
    - Email invites are switched off with `INVITE_EMAIL_ENABLED=false`, or on a demo instance.
    - A caller with no access to the board gets `404`.
- **`429 Too Many Requests`:**
    - The budgets are per sender (`invite_email_user`, 10/hour), per board (`invite_email_board`, 30/day, shared by every admin of the board) and instance-wide (`invite_email_global`, 200/day, shared with group invites).
    - Refused requests spend no budget.
- **`502 Bad Gateway`:** the invite is revoked automatically and the budget refunded, so you can retry once mail works.

### `DELETE /api/v1/boards/{id}/invite-links/{link_id}/`
Revoke a pending invite, emailed or shareable. Requires board admin; any board admin may revoke any admin's invite. Sets `revoked_at` and `revoked_by`.

| Status | Body | When |
|---|---|---|
| `204 No Content` | — | Revoked. Revoking an expired invite is allowed. |
| `400 Bad Request` | `{"detail": "This invite has already been used and cannot be revoked."}` | The invite was consumed; its "used" record is kept. |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided."}` | No credentials. |
| `403 Forbidden` | `{"detail": "You must be a board admin to manage invites."}` | The caller can see the board but is not a board admin |
| `404 Not Found` | `{"detail": "No BoardInviteLink matches the given query."}` | No such invite, an invite that belongs to another board, or one already revoked. |

**Yes, but:**

- **`403 Forbidden`:** a caller with no access to the board gets `404`.

The [site-admin board-invite revoke](admin.md#delete-apiv1adminboard-invite-linksid) behaves identically: `204` on success, `400` for a used invite, `404` for an unknown or already-revoked one.

The exception in the invite family is the site invite-link revoke, [`DELETE /api/v1/admin/invite-links/{id}/`](admin.md#delete-apiv1admininvite-linksid), which keeps its 1.1 contract (`200` with the revoked link, `400` on a repeat revoke) for all of 1.x (#1912).

Creating, sending and revoking publish `invite_link.created` / `invite_link.revoked` on the board's [WebSocket channel](websockets.md#invite-events-since-12) with just `{ "id": <int> }`.

### `GET /api/v1/boards/join/{token}/`
Public preview of an invite — no authentication. Returns `{ "board_id", "board_name", "role", "can_register" }`.

The **board name is disclosed to anyone holding the token**, deliberately and as in the group join preview (#801): the token is a 160-bit capability, so its holder may see what it grants before signing in. `can_register` is the same advisory bit as on the list.

| Status | Body | When |
|---|---|---|
| `404 Not Found` | `{"detail": "Not found."}` | No such token. |
| `410 Gone` | `{"code": "used" \| "expired" \| "revoked", "detail": "..."}` | A known invite that can no longer be used |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ..."}`, `Retry-After` header | The per-IP `join_group` budget (10/hour) is spent — shared with the group join endpoints and with `POST` below. |

**Yes, but:**

- **`410 Gone`:**
    - `revoked` also covers an invite whose sender has since been deactivated or is no longer an admin of the board.
    - A used invite still answers `200` to someone who already has access to the board.

### `POST /api/v1/boards/join/{token}/`
Redeem an invite as the signed-in user. Returns `{ "board_id", "board_name", "role", "created" }` — `201` when a membership was created, `200` otherwise. Same `404` / `410` / `429` responses as the preview, plus:

| Status | When |
|---|---|
| `401 Unauthorized` | No credentials. |
| `403 Forbidden` | `{"detail": "..."}` with no `code`: the account must change its password or username first (`must_change_password` / `must_change_username`), a personal access token lacks the `write` scope, or a session request fails the CSRF check. |
| `403 Forbidden` | *(1.2+)* `{"code": "invite_recipient_mismatch", "detail": "This invite was sent to a different email address. ..."}`: an emailed invite, and none of the caller's addresses is the one it was sent to |

**Yes, but:**

- **`403 Forbidden`, which addresses count:** under `EMAIL_VERIFICATION=mandatory` only verified addresses count; under `optional` or `none` the account's `email` counts too. Matching ignores case and surrounding spaces.
- **`403 Forbidden`, effect:** nothing is written and the invite is not consumed. The response never names the invited address.
- **`403 Forbidden`, not checked:** shareable links and emailed invites sent before upgrading to this version are not checked. A consumed invite followed again by the person who redeemed it is not checked either.

Redeeming depends on the access you already have, because an explicit board membership **replaces** any role inherited from the board's group rather than adding to it:

- **No access** → you become a board member with the invite's role (`created: true`).
- **Only a group-inherited role ranked below the invite's** (for example a group viewer redeeming a member invite) → an explicit membership with the invite's role is created (`created: true`).
- **An equal or higher inherited role, an explicit board membership of any role, board ownership or all-content access** → nothing changes (`created: false`). A group admin who redeems a viewer invite is **not** downgraded to viewer.

A redeemed single-use invite is consumed either way. Redeeming it again as the person who already has access returns `200` with nothing changed (`created` reports whether this invite created your membership, `true` after signing up from it); anyone else gets `410 {"code": "used"}`. When a membership is created, the board's `member.added` event carries an extra `invite: { "id", "created_by_id" }` key for `admin` and `site_admin` recipients, on the WebSocket and in the [change feed](events.md); other recipients get the event without it.

> **Added in 1.2**

A join that arrives while the board is being deleted waits for the delete to finish and then answers `404`, with nothing written (#1631).

Both join endpoints share the per-IP `join_group` throttle (10/hour) with the [group join endpoints](groups.md): board and group join attempts from one address draw from one budget.

Signing up with a board invite on an invite-only site is covered in [Authentication](authentication.md#invite-only-mode).

Site admins can list and revoke every board's invites with the [admin board invite endpoints](admin.md#board-invites).

---

## Board sharing

### `POST /api/v1/boards/{id}/share/`
Generate (or regenerate) a public share token for the board. Requires board admin.

If a token exists, this call invalidates it immediately and returns a new UUID, so existing share links stop working. This is how a link is **rotated**.

*(1.2+, #1935)* This response is where clients should read the token: show it (or `share_url`) to the admin now. The `share_token` field on [`GET /api/v1/boards/{id}/full/`](#get-apiv1boardsidfull) is deprecated and will be removed in 2.0; to tell later whether a link is set, read `share_link_active` there.

**Permissions:** board `admin` or `site_admin` only.

**Request (optional)**
```json
{
  "expires_in_days": 7
}
```

`expires_in_days` is optional. Allowed values: `7`, `30`, `90`, or `null`.

Omitting it or sending `null` creates a link that never expires; this API default is part of the 1.x contract and does not change. Any other integer returns `400 Bad Request`. New in 1.1.

*(1.2+, #1865)* The **Sharing** tab in board settings pre-selects **30 days** and sends it explicitly; choosing **Never** sends `null`. Clients calling the API directly keep the "never expires" default unless they send a value.

*(1.2+)* The link records the admin who enabled it, and lasts only while that account keeps the standing that let it enable sharing on this board: active, and a board `admin` or `site_admin` there (by membership, ownership, group role, or all-content access).

The token and its expiry are cleared when any of these happens:

- the account is deactivated or deleted;
- it is demoted below board admin (including by being added to the board directly with a lower role, which takes precedence over a group role);
- it is removed from the board or from the group that made it an admin;
- it loses that group role because it joined a nearer group with a lower role;
- the board's group is changed (`PATCH`/`PUT` with `group`, or move-group);
- a group is moved or deleted;
- the account loses all-content access.

A `board.updated` event is then sent, plus *(1.3+)* the admin-only [`share_link.updated`](websockets.md#share-link-events-since-13) event with `active: false`. An account that is still an admin of the board another way keeps the link.

Links enabled before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier) record no enabler and do not resolve from the upgrade on; a `POST` here issues a new link that records the caller. No response body or event payload includes the enabler.

**Response**
```json
{
  "share_token": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "share_url": "https://your-instance.example.com/api/share/3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "share_token_expires_at": "2026-04-28T17:30:00+00:00",
  "share_token_issued_at": "2026-04-21T17:30:00+00:00"
}
```

`share_token_expires_at` is `null` when no TTL was requested.

*(1.3+)* `share_token_issued_at` is when this link was issued. It is additive.

Besides `board.updated`, a successful call sends the admin-only [`share_link.updated`](websockets.md#share-link-events-since-13) WebSocket event with `active: true`, the new expiry, and `issued_at` set to this same `share_token_issued_at`, so other admin sessions see the change and the caller can tell its own change from a later rotation by someone else. The event never carries the token. `DELETE` below sends it with `active: false`.

The `board.updated` recorded with a share link's enable, rotate, revoke or server-side clear is a system event: `actor_id` and `actor` are `null` on its [change feed](events.md) row, and its payload has no `is_starred`.

**Errors:** `403 Forbidden` if the caller can see the board but is not a board admin, including a caller whose admin role was removed while the request was waiting on a concurrent change to the board; `404 Not Found` if the caller has no access to it. `400 Bad Request` if `expires_in_days` is not one of the allowed values.

### `DELETE /api/v1/boards/{id}/share/`
Revoke the board's public share token. Requires board admin.

Existing share links immediately return `404 Not Found`. The token and any TTL are cleared.

**Permissions:** board `admin` or `site_admin` only.

**Response**
```json
{
  "share_token": null,
  "share_url": null,
  "share_token_expires_at": null,
  "share_token_issued_at": null
}
```

**Errors:** `403 Forbidden` if the caller can see the board but is not a board admin; `404 Not Found` if the caller has no access to it.

---

## Columns

Column objects include a read-only `uid`, a stable 16-character hex identifier that survives rename and reorder. Any `uid` sent in a request body is ignored.

### `GET /api/v1/boards/{id}/columns/`
List all columns on the board in position order. Available to all board members.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)).

Accepted fields: `id`, `uid`, `name`, `position`, `color`, `wip_limit`, `weight_limit`, `allow_card_creation`, `is_done`, `policy`, `sub_columns`, `stage_tracks`, `entry_enforcement`, `entry_requirements`, `staleness_threshold_days`, `never_stale`. Sorting by `sub_columns`, `stage_tracks` or `entry_requirements` repeats a column once per related row (a column with two sub-columns appears twice); these fields are kept only for backward compatibility. Any other value is ignored and the default order applies.

Paginated: the standard [envelope](index.md#pagination) `{ "count", "offset", "page_size", "results" }`, with `?offset` and `?page_size` (default `50`, max `200`).

### `GET /api/v1/boards/{id}/columns/{col_id}/`
Get a single column. Available to all board members.

### `POST /api/v1/boards/{id}/columns/`
Create a column. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Review", "color": "#8B5CF6", "wip_limit": 3, "weight_limit": null, "allow_card_creation": false, "is_done": false }`

Column objects returned by all endpoints include the following fields:

| Field | Type | Description |
|---|---|---|
| `id`, `uid` | integer, string | Database ID and stable 16-char hex UID (read-only) |
| `name` | string | Column name |
| `position` | integer | Display order (0-based); update via `reorder/` only |
| `color` | string | Hex color code, `#RRGGBB` |
| `wip_limit` | integer / null | Maximum number of cards; `null` means unlimited (binding on every API card write path except board import; see note) |
| `weight_limit` | integer / null | Maximum total card weight; `null` means unlimited (binding on every API card write path except board import; see note) |
| `allow_card_creation` | boolean | When `false`, new cards cannot be created directly in this column |
| `is_done` | boolean | When `true`, marks this column as a "done" stage used for cycle-time and throughput metrics (default: `false`) |
| `policy` | object / null | The column's written [policy](../features/column-policies.md), or `null` for none (Since 1.3) |
| `staleness_threshold_days` | integer / null | Days in this column before a card in it is stale, from 1 to 36500 (*Added in 1.3*) |
| `never_stale` | boolean | When `true`, cards in this column are never stale, default `false` (*Added in 1.3*) |
| `effective_staleness_threshold_days` | integer / null | Read-only threshold that applies to cards in this column, in days (*Added in 1.3*) |
| `staleness_source` | string | Read-only source of the effective threshold (*Added in 1.3*) |

**Yes, but:**

- **`wip_limit`, zero and negative** *(1.3+)*: `0` also means no limit. A REST write (create or `PATCH`) of `0` or a negative value is stored and returned as `null`; JSON import accepts `0` and stores it as `null`, but rejects a negative value with `400`.
- **`wip_limit`, upgrade:** the upgrade migration `boards.0179` rewrites a `0` stored before 1.3 to `null`. A pod still on the previous release during a rolling deploy can briefly write a `0`, which is read as no limit.
- **`color`:**
    - Since 1.3 a written value must be hex: `#RGB` is accepted and stored expanded (`#abc` becomes `#aabbcc`, case kept), and anything else is `400`.
    - A value equal to the stored one is accepted as is, so rows saved before 1.3 with a non-hex color still load and can be renamed. See [Color values](#color-values).
- **`staleness_threshold_days`:**
    - `null` uses the board's `staleness_threshold_days`. The value is kept while `never_stale` is `true`.
    - A string of whole digits is accepted (`"14"`); `""` or whitespace stores `null`. Board admins and site admins only. Left out of the anonymous share-link payload.
- **`position`:**
    - A `PATCH`/`PUT` that changes `position` returns `400 Bad Request` (since 1.2).
    - Echoing the current value back is accepted.
- **`policy`:**
    - The shape is `{"v": 1, "entry": [...], "done": [...], "mode": "advisory"}` (or `"confirm"`).
    - Readable by every board member; only board admins can write it.
    - Left out of the anonymous share-link payload (`GET /api/share/{token}/`), whose columns carry every other field listed here.
    - See [Column policy](#column-policy-since-13).
- **`never_stale`:**
    - Board admins and site admins only.
    - Left out of the anonymous share-link payload.
- **`effective_staleness_threshold_days`:** `null` means cards in the column are never stale; read `staleness_source` for why.
- **`staleness_source`:**
    - The values are `done` (a done column), `never` (`never_stale` is `true`), `column` (the column's own `staleness_threshold_days`) or `board` (the board's), checked in that order.
    - The values are frozen at GA; new ones may be added, so treat an unknown value as "not stale-aware".

> When `allow_card_creation` is `false`, posting a new card to that column returns `400 Bad Request` with `{"column": "Card creation is not allowed in this column."}`.
>
> WIP and weight limits are enforced when `enforce_wip_limits` or `enforce_weight_limits` is enabled on the board. A card move, create, or restore into an over-limit column (or a PATCH raising a card's `weight` past the weight limit) returns `409 Conflict`; see the move endpoint in the [Cards API](cards.md) for the full error schema and the `?force=true` admin override. When enforcement is disabled, limits are displayed but not enforced.
>
> *(1.3+)* A column `wip_limit` of `0` is never a limit: a REST write of `0` or a negative value is stored as `null` (JSON import converts `0` the same way and rejects a negative with `400`), and a `0` stored before 1.3 is not enforced.
>
> Since 1.2 (#1428) limits are checked on every API card write path except board import (REST, MCP, and the Django admin), not just the move endpoint. Board import and the operator seed commands are exempt by design: import restores a board as exported, so an imported column can hold more than its limit — see [Field Enforcement](../architecture/field-enforcement.md).

### `PUT /api/v1/boards/{id}/columns/{col_id}/` / `PATCH /api/v1/boards/{id}/columns/{col_id}/`
Update a column. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `color`, `wip_limit` (integer or `null`), `weight_limit` (integer or `null`), `allow_card_creation` (boolean), `is_done` (boolean), `policy` (object or `null`, since 1.3), `staleness_threshold_days` (integer or `null`, since 1.3), `never_stale` (boolean, since 1.3)

`PUT` and `PATCH` are both accepted. `PATCH` changes only the fields you send.

`PUT` requires `name`, as on create (`400` with `{"name": ["This field is required."]}` without it); any other writable field you leave out keeps its current value, it is not reset to its default. To change one field without resending the name, use `PATCH`.

*(since 1.3, #3116)* To save these fields together with the column's stage and track fields, all or nothing, use [`PUT .../columns/{col_id}/configuration/`](cards.md#put-apiv1boardsboard_idcolumnscolumn_idconfiguration).

#### Column staleness (since 1.3)

`staleness_threshold_days` and `never_stale` set how long a card may sit in this column before it is stale; `effective_staleness_threshold_days` and `staleness_source` report the result.

Only board admins and site admins can write them: a member `PATCH` is `403`, checked before the body. A done column may store both fields; they apply if it stops being done. Both fields are additive; MCP `list_columns` is unchanged.

The effective threshold is applied everywhere: `is_stale` (board, card, card query and share payloads), board health's stale count, the stale digest, Needs attention and the heatmap.

```json
{ "staleness_threshold_days": 14, "never_stale": false, "effective_staleness_threshold_days": 14, "staleness_source": "column" }
```

An invalid `staleness_threshold_days` returns `400` keyed to the field, with one of these messages:

| Input | Message |
|---|---|
| `0` | `Use 1 day or more. To turn staleness off here, choose Never goes stale.` |
| a negative number | `Enter a whole number of days, like 14.` |
| above 36500 | `At most 36500 days (100 years).` |
| words, booleans, other types | `Enter a whole number of days, like 14.` |
| `1.5` | `Whole days only.` |

Every change writes a board setting-change row named `column:<column uid>:staleness`, with the old and new values encoded as `""` (board default), `"14"`, `"never"` or `"never:14"`. The board's own `staleness_threshold_days` is audited the same way. A column change broadcasts the existing `column.updated` event, with the new fields; there is no new event.

#### Column policy (since 1.3)

`policy` holds a column's entry criteria and definition of done (#1101). It is advisory: no card move, create or restore is ever refused because of it.

| Key | Type | Rules |
|---|---|---|
| `v` | integer | Required. Always `1`. |
| `entry` | array of strings | Entry criteria, in display order |
| `done` | array of strings | Definition of done, same rules. Default `[]`. |
| `mode` | string | `"advisory"` (default) or `"confirm"` |

**Yes, but:**

- **`entry`:** up to 8, each non-blank and at most 200 characters after trimming; default `[]`.
- **`mode`:**
    - `"confirm"` asks the web app to list the entry criteria for the mover to confirm after a drag-and-drop move into the column.
    - The server never checks it.

A criterion containing a control character (including NUL or a line break) is refused too. Any other key, a wrong `v`, or a value breaking these rules returns `400` with a `policy` error.

Criteria are stored trimmed, and a policy whose two lists are both empty is stored as `null`. Send `"policy": null` to remove it. Leaving `policy` out of a `PUT` keeps the current value.

```json
{ "policy": { "v": 1, "entry": ["Has an owner"], "done": ["Reviewed", "Docs updated"], "mode": "confirm" } }
```

The `column.updated` socket event carries the column with its `policy`, like every other field.

*(1.3+, #2968)* Setting `is_done` to `true` on the board's commitment column (or deleting it) also writes a `BoardSettingChange` row for `commitment_column_uid`, old uid to an empty string, because the stored uid then reads as unset; see [Board setting changes](#allow_assignee_override-since-13-1923). *(since 1.3, #3117)* Every other `is_done` change writes a `column:<column uid>:is_done` row (the commitment column being marked done writes only the `commitment_column_uid` row), and a `policy` change writes a `column:<column uid>:policy` row.

*(1.3+)* A change of `is_done` also sends `card.children_bulk_changed` to each parent board whose cards have live children in this column, so their child progress refreshes; nothing is sent when `is_done` is unchanged.

*(1.3+)* Creating a child board's column, or changing its `name`, `color` or `wip_limit` (or `staleness_threshold_days` or `never_stale`), sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on that board (folded into the `is_done` frame when one is sent), so Children mode shows the change.

An `is_done` change when no linked child sits in that column sends the same frame with the empty `parent_ids` list, because Children mode shows `is_done` per column. See [WebSockets](websockets.md).

### `DELETE /api/v1/boards/{id}/columns/{col_id}/`
Delete a column. Requires board admin.

*(1.3+, #2832)* Swimlane not-applicable exceptions for a dimension that only this column tracked are deleted with it, and each affected lane emits `swimlane.updated`.

Since 1.2, if cards keep being created in, or moved into, the column during the delete, or the cards' link peers keep changing, it gives up after a bounded number of internal retries and returns `409 Conflict` with `{"code": "container_changed", "detail": "Cards were added while this was being deleted. Please try again."}`. Nothing is deleted; retry (#1602). A create or move targeting the column mid-delete waits for the delete, then returns `404`.

*(1.3+, #2500)* Deleting the first column also sends `card.children_bulk_changed` to each parent board whose cards have live children in the column that becomes first (the deleted column's own children are deleted with it); deleting any other column sends none. *(1.3+, #2654)* Deleting any column of a child board also sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it, so Children mode drops the column. See [WebSockets](websockets.md).

### `POST /api/v1/boards/{id}/columns/reorder/`
Reorder columns. Requires board admin.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request` (it returned `500` before). Since 1.2 an entry beyond the 64-bit integer range is a `400` (it returned `500` before).

Since 1.3 (#2863), every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400` (they were read as ids before), and so is `1e999` (it returned `500`).

**Request** `{ "order": [3, 1, 4, 2] }`. `order` must be **exactly** this board's current column IDs: every column once, no duplicates, no ID from another board.

A partial list, a duplicate, a foreign ID, or (on a board that has columns) an empty list is rejected with `400` and body `{"order": ["..."]}`, never partially applied. *(Since 1.2, same
rule as checklist-item reorder.)*

*(1.3+, #2553)* A reorder also releases each [planned child](../features/child-cards.md#planned-child) whose Needed column now sits at or before its parent's current column, as if the parent had reached it, and sends `card.parent_changed` (card ids only) to each affected child board.

*(1.3+, #2500)* A reorder that changes which column is first sends the same `card.children_bulk_changed` to each parent board whose cards have live children in the old or new first column; a reorder that keeps the first column sends no listed ids. *(1.3+, #2654)* Any reorder of a child board's columns sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it (none when the frame above already went there), so Children mode shows the new order. See [WebSockets](websockets.md).

---

### `PUT /api/v1/boards/{id}/columns/{col_id}/entry-requirements/` (since 1.3, #1923)

Replace a column's entry requirements. **Board admin or site admin only**
(`403` otherwise).

Replace-all: the `requirements` list becomes the column's
whole list, in order (at most 10). Emits `column.updated`. *(since 1.3, #3117)* A save that changes the requirements or `entry_enforcement` writes a `column:<column uid>:entry_requirements` [board setting-change row](#allow_assignee_override-since-13-1923).

```json
{
  "entry_enforcement": "block",
  "requirements": [
    {"field_uid": "a1b2c3", "operator": "gt", "operand": "50000"},
    {"field_set_uid": "d4e5f6", "operator": "set_complete"}
  ]
}
```

| Field | Notes |
|---|---|
| `entry_enforcement` | Optional `warn`, `block`, `hard` or `null` |
| `requirements[].field_uid` / `field_set_uid` | Exactly one, on this board. A set takes only `set_complete`. |
| `requirements[].operator` | The comparison to apply, listed below |
| `requirements[].operand` | Required for `gt`, `gte`, `lt`, `lte`, `min_count`; refused otherwise. |

**Yes, but:**

- **`entry_enforcement`:**
    - When omitted, a column's first requirements start in `warn` and a column that already has requirements keeps its current mode (including `null`).
    - `null` keeps the rows but stops evaluating them.
    - An empty list always sets `null`.
- **`requirements[].operator`:**
    - `filled` applies to any type but checkbox.
    - `gt` / `gte` / `lt` / `lte` apply to a number: is more than, is at least, is less than, is at most the operand; `lt` and `lte` are the upper bounds.
    - `min_count` applies to multi-select, a whole number of at least 1.
    - `satisfied` applies to a dimension.
    - `set_complete` applies to a field set.
    - Checkbox fields can't be required.

Returns the column. `ColumnSerializer` gains two read-only fields:
`entry_enforcement` and `entry_requirements` (`[{uid, field_uid, field_set_uid,
operator, operand, position}]`; `operand` is a decimal string or `null`).

A
column `PATCH` cannot write them. The public share endpoint omits both.

*(1.3+, #3244)* A save that changes a child board column's requirements or mode also sends one
`card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked
to a live child on that board, so the Children Move dialog's rules line refreshes. A save that
changes nothing sends none.

While any column on the board has a `satisfied` requirement, the `dimensions` [card section](#card-sections-since-13) cannot be turned off (`400`).

In the other direction, while `dimensions` is off a save that adds a `satisfied` requirement, or changes one into `satisfied`, is `400` with `{"requirements": {"<index>": "Dimensions is off on this board, so a requirement that a dimension is satisfied can't be added. Turn Dimensions on in Board settings, Cards first."}}` and nothing is saved.

A `satisfied` requirement the column already has on the same field is kept on a re-save. Both checks read the switch under the board row lock, so a concurrent switch-off and requirement save cannot both succeed.

**Field sets, dry run.** `DELETE .../field-sets/{id}/?dry_run=true`
and `PATCH .../field-sets/{id}/?dry_run=true` validate, write nothing, and
return `{"affected_requirements": [{requirement_uid, column_uid, column_name,
operator, field_uid, field_name, field_set_name}]}`: the requirements whose
lane scope would widen to every lane. A `PATCH` reports them for a membership
change and for a `scope` change from `swimlanes` to `all`; a scope change also
lists the set's own `set_complete` requirements (`field_uid` and `field_name`
`null`, `field_set_name` set), because the set survives it. A delete does not
list them, since they are deleted with the set.

### `POST /api/v1/boards/{id}/columns/{col_id}/entry-requirements-preview/` (since 1.3, #2649)

A dry run of the PUT above: it takes the same body (`entry_enforcement` and
`requirements`, as in the PUT's field table), validates it the same way and
saves nothing. Board admins and site admins only. The settings editor uses it for its "N cards in {column} do not meet these
requirements today" line and its "Save and block entry?" confirm.

Entry is checked on a forward move, so the cards counted are the active
(unarchived) cards of the column just before this one in board order, each
evaluated in its own swimlane with the same lane scoping as a move.

```json
{"source_column": {"id": 11, "name": "Discovery"}, "cards": 12, "newly_blocked": 4}
```

| Field | Meaning |
|---|---|
| `source_column` | The column just before this one, or `null` for the first column (then both counts are 0). |
| `cards` | Cards in `source_column` that do not meet the proposed requirements |
| `newly_blocked` | Of those, the cards a proposed `block` or `hard` mode would refuse that the saved requirements let in today |

**Yes, but:**

- **`cards`:** 0 when the proposed mode is off (`null`) or the list is empty.
- **`newly_blocked`:**
    - "Let in today" means the saved mode is off or `warn`, or the card meets the saved rows.
    - Always 0 for a `warn` or off proposal.

The query count does not grow with the number of cards, except one value query per 1,000
cards counted. It takes no row locks and runs in no transaction: nothing is written.

| Status | When |
|---|---|
| `400` | The body is invalid, with the same field errors as the PUT, or is not a JSON object. |
| `401` | Not authenticated. |
| `403` | The caller can see the board but is not a board or site admin, or uses a personal access token without write access (this is a `POST`, although it saves nothing). |
| `404` | The board does not exist or the caller has no access to it, or the column is not on this board. |

## Weight limits (since 1.3)

> **Added in 1.3** (#2894)

Turning weight off on a board that has weight limits would otherwise leave limits nobody can see. These endpoints show what each limit would become as a card-count limit and apply the switch in one write.

Board admins only (and site admins); a member or viewer gets `403`, a non-member `404`. The permission check runs before the body is read.

### `GET /api/v1/boards/{id}/weight-limits/`

The weight limits the offered outcome acts on, each with its card-count proposal: the ones enforced now (what `card_counts` and `remove` act on), or, while the limits are switched to card counts, the ones `restore` enforces again. A stored weight limit that is not enforced (a column's, or a swimlane's that inherits the board flags, while `enforce_weight_limits` is off) is informational and not listed.

```json
{
  "limits": [
    {
      "kind": "column",
      "uid": "a1b2c3d4e5f60718",
      "name": "In progress",
      "weight_limit": 20,
      "wip_limit": null,
      "average_weight": 3.5,
      "average_source": "own",
      "proposed_wip_limit": 6,
      "keeps_wip_limit": false,
      "card_count_enforced": true,
      "card_count_hard": false
    }
  ],
  "active": true,
  "restorable": false
}
```

| Field | Type | Description |
|---|---|---|
| `limits[].kind` | string | `"column"` or `"swimlane"` |
| `limits[].uid`, `limits[].name` | string | The column's or swimlane's uid and name |
| `limits[].weight_limit` | integer | The weight limit |
| `limits[].wip_limit` | integer / null | The existing card-count limit |
| `limits[].average_weight` | number / null | Average weight of the open cards with weight above 0 that the limit counts, to one decimal; `null` when the board has none |
| `limits[].average_source` | string | `"own"` (this column's or lane's cards), `"board"` (none here, so the board's average) or `"none"` (no weighted card on the board, so an average of 1) |
| `limits[].proposed_wip_limit` | integer | `ceil(weight_limit / average)`, at least `1` |
| `limits[].keeps_wip_limit` | boolean | `true` when a `wip_limit` is already set; `card_counts` keeps it |
| `limits[].card_count_enforced` | boolean | `true` when the row's card-count limit is enforced |
| `limits[].card_count_hard` | boolean | `true` when that card-count limit is hard (`enforce_wip_hard`, or a swimlane whose own `limit_enforcement` is `hard`): a forced move refuses it even for an admin, where the weight limit could be overridden |
| `active` | boolean | Whether any weight limit is enforced now (a swimlane with its own `limit_enforcement` counts, even with `enforce_weight_limits` off) |
| `restorable` | boolean | Whether the limits were switched to card counts and `restore` enforces at least one of them again |

**Yes, but:**

- **`limits[].card_count_enforced`:**
    - That limit is the `proposed_wip_limit` that `card_counts` sets, or the `wip_limit` it keeps.
    - Enforced means a column on a board with `enforce_wip_limits` or `enforce_wip_hard` on, a swimlane with its own `limit_enforcement`, or a swimlane inheriting such a board.
    - `false` means it is informational: `card_counts` never turns WIP enforcement on, so nothing refuses a move by it.

### `POST /api/v1/boards/{id}/weight-limits/`

One atomic write, recorded in the board's setting changes.

**Request** `{ "action": "card_counts" }`

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | string | yes | `card_counts`, `remove` or `restore` (below) |

**Yes, but:**

- **`action`, scope:** `card_counts` and `remove` act only on the weight limits enforced now.
- **`action`, `card_counts`:** the weight limits are kept but inactive (`enforce_weight_limits` off, `weight_limits_suspended` on, swimlanes with their own `limit_enforcement` included), the Weight [card section](#card-sections-since-13) is turned off, and each enforced column or swimlane limit with no `wip_limit` gets its `proposed_wip_limit`.
- **`action`, `remove`:** the enforced weight limits are cleared (cannot be restored; card weights are kept), any earlier switch to card counts is ended (`weight_limits_suspended` off), and the Weight section is turned off.
- **`action`, `restore`:** only after `card_counts`. The suspension ends, `enforce_weight_limits` goes back to the value it had before the switch (it stays off if it was off, and then only swimlanes with their own `limit_enforcement` enforce their weight limit again), the Weight section goes back on, and the card-count limits are kept (a restore never overwrites them, including any edited since the switch).
- **`action`, WIP:** `card_counts` never changes WIP enforcement: see `card_count_enforced` and `card_count_hard`.

**Response** `200`

```json
{
  "action": "card_counts",
  "limits": [ { "kind": "column", "uid": "a1b2c3d4e5f60718", "name": "In progress", "weight_limit": 20, "wip_limit": null, "average_weight": 3.5, "average_source": "own", "proposed_wip_limit": 6, "keeps_wip_limit": false, "card_count_enforced": true, "card_count_hard": false } ],
  "board": { "id": 12, "enforce_weight_limits": false, "weight_limits_suspended": true, "card_sections": { "weight": false } }
}
```

`limits` are the limits the action acted on, as they were before it. `board` is the board object (abbreviated here).

| Status | Reason |
|---|---|
| `400` | `action` missing or not one of the three values |
| `401` | Not authenticated |
| `403` | Not a board admin |
| `404` | Board not found or not visible to you |
| `409` | `{"code": "nothing_to_restore", "detail": "..."}`: `restore` without a prior `card_counts`, or with no kept weight limit that the restore would enforce |
| `409` | `{"code": "no_enforced_weight_limit", "detail": "..."}`: `card_counts` or `remove` when no weight limit is enforced; nothing changes |

Broadcasts `board.updated`, plus `column.updated` and `swimlane.updated` for each row whose limits changed ([WebSockets](websockets.md)). *(1.3+, #3245)* The `card_counts` action that changes a column also sends `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board linked to this board, the [Children mode](#get-apiv1boardsidchildren-view) re-read ping; `remove` and `restore` send none.

## Swimlanes

Swimlane objects include a `uid` field — stable across renames, read-only.

**Role-gated fields:** `contact_email` and `notes` are only included in responses for `admin` and `site_admin` role members. `member`, `collaborator`, and `viewer` roles receive swimlane objects without those fields. This applies to the swimlane list endpoint, `GET /api/v1/boards/{id}/full/`, and WebSocket broadcast events.

**`custom_field_values` visibility (since 1.2):** unlike `contact_email`/`notes`, a row's custom field values are gated **per definition**, not per role. Every board role receives `custom_field_values`, but an entry appears only if its [definition](#swimlane-custom-fields-since-12) has `is_admin_only: false` (the default is `true`).

Board admins and site admins see every value. A share-link visitor (`GET /api/share/{token}/`) never receives `custom_field_values`; see [Public share endpoint](#public-share-endpoint).

### `GET /api/v1/boards/{id}/swimlanes/`
List all swimlanes on the board in position order. Available to all board members. `admin` and `site_admin` roles see `contact_email` and `notes`; all other roles receive swimlane objects without those fields.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `contact_email`, `notes`, `position`, `color`, `is_collapsed`, `created_at`, `custom_field_values`, `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids`, `health_status`, `computed_health_status`, `health_computed_at`, `health_computed_counts`, `default_team`, `health_status_changed_at`, `health_status_changed_by`, `health_status_note`.

`contact_email` and `notes` are accepted for `admin` and `site_admin` only; for any other role they are ignored, like the fields themselves are omitted from the payload. Sorting by `custom_field_values` repeats a swimlane once per stored value; it is kept only for backward compatibility. Any other value is ignored and the default order applies.

Paginated: the standard [envelope](index.md#pagination) `{ "count", "offset", "page_size", "results" }`, with `?offset` and `?page_size` (default `50`, max `200`).

### `GET /api/v1/boards/{id}/swimlanes/{swimlane_id}/`
Get a single swimlane. Same role-gated field rules as the list endpoint.

### `POST /api/v1/boards/{id}/swimlanes/`
Create a swimlane. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Acme Corp", "contact_email": "", "color": "#3B82F6" }`

> Swimlane names are unique per board. Creating a swimlane with a name that already exists on the same board returns `400 Bad Request`.

Swimlane response objects include the following fields:

| Field | Type | Description |
|---|---|---|
| `id`, `uid` | integer, string | Database ID and stable 16-char hex UID (read-only) |
| `name` | string | Swimlane name |
| `position` | integer | Display order (0-based); update via `reorder/` only |
| `color` | string | Hex color code, `#RRGGBB` |
| `is_collapsed` | boolean | Whether the swimlane row is collapsed in the board view |
| `created_at` | string | ISO 8601 timestamp of swimlane creation |
| `contact_email` | string | Admin-only — contact email for this swimlane (empty string if unset) |
| `notes` | string | Admin-only — internal notes (empty string if unset) |
| `custom_field_values` | array | `[{ "field_definition": <id>, "value": "<string>" }, ...]` (Since 1.2) |
| `wip_limit` | integer or null | Maximum number of active cards in the swimlane's counted columns (Since 1.3) |
| `weight_limit` | integer or null | Maximum total weight of active cards in the counted columns (Since 1.3) |
| `limit_enforcement` | string or null | Since 1.3. `"block"`, `"hard"` or `null` (the default) to inherit the board's enforcement settings |
| `health_status` | string or null | Since 1.3. The lane's manual [health status](../features/health-status.md#lane-status): `on_track`, `at_risk`, `off_track`, or `null` (the default) |
| `effective_health_status` | string or null | Read-only lane status shown (since 1.3) |
| `health_status_origin` | string or null | Read-only, since 1.3 (#2245). `manual` (the pin), `computed`, or `null`. |
| `computed_health_status` | string or null | Read-only result of the auto health rule for this lane, from its own open cards (since 1.3) |
| `health_computed_at` | string or null | Read-only, since 1.3 (#2245). When the lane was last computed; `null` = never. |
| `health_computed_counts` | object or null | Read-only `{ "open", "overdue", "stale", "blocked", "flagged" }` behind `computed_health_status` (since 1.3) |
| `health_status_changed_at` | string or null | Read-only time the lane's pin was last set or confirmed (ISO 8601, since 1.3) |
| `health_status_changed_by` | object or null | Read-only board member who last set or confirmed the pin (since 1.3) |
| `health_status_note` | string or null | Read-only note given with the last set or confirm (at most 280 characters), or `null` (since 1.3) |
| `health_review_due_at` | string or null | Read-only time the lane's pin is due for review (ISO 8601, since 1.3) |
| `limit_column_ids` | array of integers or null | Ids of the board's columns whose cards count toward the swimlane's limits, sorted (Since 1.3) |
| `default_team` | array of integers | Since 1.3. User ids of the swimlane's default team, in team order |
| `default_team_members` | array of objects | Read-only copy of the same team as `[{"id": <int>, "is_active": <bool>}]`, in team order (Since 1.3) |

**Yes, but:**

- **`limit_enforcement`, `"block"`:** refused with `409`; board admins (or the card's assignee, when enabled) can override with `?force=true`.
- **`limit_enforcement`, `"hard"`:** the WIP limit admits no override for any role; the weight limit stays a block.
- **`limit_enforcement`, `null`:** inherits the board's `enforce_wip_limits`, `enforce_wip_hard` and `enforce_weight_limits`, exactly as a column does. A write of `""` is accepted and stored as `null`, so it is never returned.
- **`limit_enforcement`, own value:** a swimlane with its own `limit_enforcement` enforces its `weight_limit` even when `enforce_weight_limits` is off, unless the board's `weight_limits_suspended` is `true` and `enforce_weight_limits` is `false` (*since 1.3*): then its weight limit is not enforced (its WIP limit still is).
- **`health_status`, inheritance:** `null` means no status; it never inherits the board's value.
- **`health_status`, roll-up:** on a board with `health_auto_enabled` *(1.3+)* the board's `computed_health_status` is the worst of its lanes' effective statuses, so a lane's pin does roll up there (a pin change or a lane delete re-derives the board's value at once); with auto health off it does not.
- **`health_status`, permissions:** every member reads it; only board admins and site admins write it (`403` for other roles, before the body is validated). Any other value returns `400` with `{"health_status": [...]}`. Not on the public share-link payload.
- **`default_team`, order:** people kept on a save keep their place; new people are appended.
- **`default_team`, pre-assignment:** the web app pre-assigns the first eligible member to cards created in the lane (it sends `assignee_id`; `POST .../cards/` never defaults it), and Add child pre-assigns from the parent's lane (see [Add child](cards.md)).
- **`default_team`, permissions and limits:** every member reads it; board admins write it. At most 50 ids, each an active, non-viewer person listed in the board's member list (owner, explicit members, group-inherited members). Any other id (unknown, not listed on this board, a viewer, inactive) returns `400` with one message.
- **`default_team`, removal:** removing a member from the board removes them from its lane teams. That sends `member.removed`, not `swimlane.updated`, so a client holding a lane's `default_team` drops ids missing from the board's member list rather than waiting for a lane event (the web app does).
- **`default_team`, share link:** not on the public share-link payload.
- **`position`:**
    - A `PATCH`/`PUT` that changes `position` returns `400 Bad Request` (since 1.2).
    - Echoing the current value back is accepted.
- **`custom_field_values`:**
    - One entry per [swimlane custom field](#swimlane-custom-fields-since-12) definition that has a value **and** is visible to the requesting role (see the `custom_field_values` visibility note above).
    - Values are always strings; numbers as written, dates as `YYYY-MM-DD`, checkboxes as `"true"`/`"false"`.
- **`wip_limit`:**
    - `null` (the default) means no limit; the minimum is `1`.
    - Every board role receives it.
    - See [Swimlane limits](#swimlane-limits-since-13).
- **`weight_limit`:** `null` means no limit; minimum `1`.
- **`effective_health_status`:**
    - It is the pin (`health_status`) if set, else `computed_health_status`, else `null`.
    - A lane never inherits from its board.
- **`computed_health_status`:**
    - See `health_off_track_cards` on the board for the rule; it is readable while pinned.
    - `null` when the board's auto health is off, never computed, or the lane had no open cards.
- **`health_computed_counts`:** not on the public share-link payload, like the other health fields.
- **`health_status_changed_at`:** `null` if never recorded.
- **`health_status_changed_by`:** `null` for a removed account or no recorded change.
- **`health_review_due_at`:**
    - It is `health_status_changed_at` + the board's `health_review_days`.
    - Manual pins only (including on auto boards).
    - `null` for a computed value, when `health_review_days` is off, or when no change time was recorded.
    - A confirm moves it forward.
- **`limit_column_ids`:**
    - `null` (the default) means every column whose `is_done` is `false`.
    - An empty list is refused with `400`.
    - Deleting a column removes its id; a list left empty becomes `null`.
- **`default_team_members`:**
    - `is_active: false` marks a deactivated person: never pre-assigned, and a `default_team` write that still lists them returns `400` until they are removed.
    - Not on the public share-link payload.
- **`color`:**
    - Since 1.3 a written value must be hex: `#RGB` is accepted and stored expanded (`#abc` becomes `#aabbcc`, case kept), and anything else is `400`.
    - A value equal to the stored one is accepted as is, so rows saved before 1.3 with a non-hex color still load and can be renamed. See [Color values](#color-values).

`contact_email` and `notes` are only returned to `admin` and `site_admin` role members (see role-gated fields note above).

### `POST /api/v1/boards/{board_id}/swimlanes/{id}/health-status/`

*(1.3+)* Set or confirm a lane's health status, the lane counterpart of [`POST /boards/{id}/health-status/`](#post-apiv1boardsidhealth-status).

- It always records a history row, even when `status` equals the current value (a *reconfirm*, which refreshes `health_status_changed_at` and `health_review_due_at`), and it is the only write that stores a note.
- A `PATCH`/`PUT` of the lane's `health_status` (and a create with a pin) records a row only when the value changes, with no note.
- Board admin or site admin only: other roles get `403 Forbidden`, checked before the body is validated; `404 Not Found` for a board or lane you cannot see.
- Sends `swimlane.updated`.

| Field | Type | Description |
|---|---|---|
| `status` | string / null | Required: `"on_track"`, `"at_risk"` or `"off_track"`, or `null` to clear the pin |
| `note` | string / null | Optional note, at most 280 characters (`400` if longer) |

**Yes, but:**

- **`status`:** clearing when no pin is set returns `400` (`{"status": ["Nothing set here to confirm."]}`).
- **`note`:** whitespace is trimmed and an empty note is stored as `null`.

**Response `200 OK`:** the lane, as `GET /boards/{board_id}/swimlanes/{id}/` returns it (the admin shape, with `contact_email` and `notes`).

### `GET /api/v1/boards/{board_id}/swimlanes/{id}/health-history/`

*(1.3+)* The lane's health status changes, newest first, at most 20 per request. When `has_more` is `true`, repeat with `?offset=20`, `?offset=40`, and so on (optional; default 0). Any board role (viewer and up) may read; anyone else gets `404 Not Found`.

Same shape as the [board history](#get-apiv1boardsidhealth-history): `{"results": [{"from_status", "to_status", "changed_by", "changed_at", "note", "kind", "reason"}], "has_more": false}`. A row whose `from_status` equals `to_status` is a reconfirm; `kind: "computed"` rows (auto health) have no user.

History is never imported or exported. These endpoints and fields follow the 1.0+ API stability rules.

### `PUT /api/v1/boards/{id}/swimlanes/{swimlane_id}/` / `PATCH /api/v1/boards/{id}/swimlanes/{swimlane_id}/`
Update a swimlane. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `color`, `is_collapsed`, `contact_email`, `notes`, `custom_field_values` (since 1.2), `wip_limit`, `weight_limit`, `limit_enforcement`, `limit_column_ids`, `health_status` (since 1.3), `default_team` (since 1.3)

A `limit_column_ids` entry that is not a column of this board, whether it exists on another board or not at all, returns `400 Bad Request` with the same message either way. So does one deleted while the request was in flight.

`PUT` and `PATCH` are both accepted. `PATCH` changes only the fields you send. `PUT` requires `name`; any other writable field you leave out keeps its current value, it is not reset to its default.

> Swimlane names are unique per board. Renaming a swimlane to a name that already exists on the same board returns `400 Bad Request`.

`custom_field_values` writes work with `PUT` and `PATCH` alike. Send only the entries you want to change; a swimlane custom field not named keeps its value. Send `{"field_definition": <id>, "value": ""}` to clear (and delete) a value.

At most one entry per `field_definition` per request; a `field_definition` id from another board is rejected with `400 Bad Request`. Writes here are admin-only, so an admin may write an `is_admin_only` field's value; that is expected, not an escalation. There is no separate values endpoint.

!!! note
    The `PUT`/`PATCH` HTTP response always includes `contact_email`, `notes`, and every
    `custom_field_values` entry regardless of `is_admin_only` — the caller is the admin who
    just wrote it. The `swimlane.updated` WebSocket broadcast, however, is always built from
    the **public** swimlane shape, for every connected client — including the admin who made
    the change.

    `contact_email`, `notes`, and any `is_admin_only` value are absent from that
    frame for everyone; an admin sees the change on their next REST fetch, not in real time.
    See [WebSockets](websockets.md#swimlane-field-events-since-12) for the full contract.

### Swimlane limits (since 1.3)

> **Added in 1.3** (#1150)

A swimlane can carry its own `wip_limit` and `weight_limit`, enforced on the same card write paths as a column's: a move, a card create, a restore from archive, and (weight only) a `PATCH` that raises a card's `weight`. Only cards in the swimlane's counted columns (`limit_column_ids`) count, and archived cards never do.

- **When a move is checked.** Only when it adds to the swimlane's counted total: the card enters a counted column of the swimlane from another swimlane, from an uncounted column of the same swimlane, or from nowhere (create, restore). A move between two counted columns of one swimlane, or a reorder, never trips the swimlane's limit, exactly as a swimlane-only move never trips a column's.
- **Errors.** `409` with `swimlane_wip_limit_exceeded`, `swimlane_wip_hard_blocked` or `swimlane_weight_limit_exceeded`. The bodies are the column codes' bodies plus `swimlane_name`; `column_name` names the target cell's column, and `current_count` / `current_weight` / `wip_limit` / `weight_limit` are the swimlane's. See [Cards — Move](cards.md#post-apiv1boardsboard_idcardsidmove).
- **Several limits at once.** When the column and the swimlane (or WIP and weight) both trip, the response names the strictest one: a hard limit before a soft one, and the column before the swimlane when they are equally strict. A board that never sets a swimlane limit gets exactly the bodies it got before 1.3. One `?force=true` from a board admin overrides every soft limit the move trips; it never overrides a hard one.
- **Import and export.** The JSON export carries `wip_limit`, `weight_limit`, `limit_enforcement` and `limit_columns` (column **names**, or `null`) per swimlane, and the JSON import restores them. Import never enforces a limit, so an imported swimlane can be over its limit.

### `DELETE /api/v1/boards/{id}/swimlanes/{swimlane_id}/`
Delete a swimlane. Requires board admin.

Since 1.2, if cards keep being created in, or moved into, the swimlane during the delete, or the cards' link peers keep changing, it gives up after a bounded number of internal retries and returns `409 Conflict` with `{"code": "container_changed", "detail": "Cards were added while this was being deleted. Please try again."}`. Nothing is deleted; retry (#1602). A create or move targeting the swimlane mid-delete waits for the delete, then returns `404`.

### `PATCH /api/v1/boards/{id}/swimlanes/{swimlane_id}/set-collapsed/`
Toggle a swimlane's default collapsed state. Requires admin or site admin; members, collaborators, and viewers are rejected.

This sets the board-wide default for all users: a board structure preference, not a per-user setting.

**Minimum role:** admin or site admin

**Request**
```json
{ "is_collapsed": true }
```

**Response** — updated swimlane object (same shape as `GET /api/v1/boards/{id}/swimlanes/{swimlane_id}/`)

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"is_collapsed": "This field must be a boolean."}` | `is_collapsed` was not a boolean |
| `403 Forbidden` | `{"detail": "..."}` | Caller is a member, collaborator, or viewer |

A `swimlane.updated` WebSocket event is broadcast to all connected board clients on success.

!!! note
    The deprecated snake_case alias `set_collapsed` (with underscore) is retained for 1.x backward compatibility and emits the same response. A successful (`2xx`) response from it additionally includes the following headers; an error response (`400`, `403`, `404`) does not:

    - `Deprecation: true` — signals that this URL path is deprecated (RFC 8594).
    - `Link: <canonical-url>; rel="successor-version"` — points to the canonical kebab-case path (RFC 8288).

    Prefer the kebab-case form `set-collapsed`. The underscore alias will be removed in 2.0. *(1.2+)* The OpenAPI schema marks the alias operation `deprecated: true`; the canonical `set-collapsed` operation is not deprecated.

### `POST /api/v1/boards/{id}/swimlanes/reorder/`
Reorder swimlanes. Requires board admin.

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`, and since 1.2 so does an entry beyond the 64-bit integer range (each returned `500` before).

Since 1.3 (#2863), every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400` (they were read as ids before), and so is `1e999` (it returned `500`).

**Request** `{ "order": [2, 1, 3] }`. `order` must be **exactly** this board's current swimlane IDs: every swimlane once, no duplicates, no ID from another board.

A partial list, a duplicate, a foreign ID, or (on a board that has swimlanes) an empty list is rejected with `400` and body `{"order": "..."}`, never partially applied. *(Since 1.2, same rule
as checklist-item reorder.)*

*(1.3+, #2699)* Two optional body fields back **Save as board order**. A request that sends neither behaves exactly as before, and the response is the reordered list either way.

| Field | Type | Meaning |
|---|---|---|
| `expected_order` | list of integers, optional | The board order (every swimlane ID, in position order) the client built its preview from |
| `board_order` | object, optional | Why the order changed. An invalid value is a `400` and nothing is written |

**Yes, but:**

- **`board_order`, shapes:** `{"reason": "sort", "sort_field": "Card count", "card_filters": ["Label: Renewal"]}`, `{"reason": "undo"}`, `{"reason": "restore"}`, or *(1.3+)* `{"reason": "manual"}` for a lane moved by hand (drag or keyboard) so Activity lists the move.
- **`board_order`, `sort_field`:** required for `sort` and may be `null` *(1.3+)*: the web app sends `null` when the sort's primary or **then by** key is an admin-only lane field, and Activity then reads "sorted by a field".
- **`board_order`, `card_filters`:** lists the card filters that shaped a card-based sort key (at most 20, each at most 200 characters). Every board member and webhook receives these strings in the event, so the web app sends generic text for a filter that names a card or lane on another board.
- **`expected_order`:** when it no longer matches the stored order, nothing is written and the response is `409`.

Sending `null` for `card_filters` is the same as leaving it out. For `reason: "sort"`, the `sort_field` key must be present *(1.3+)*: leaving it out is a `400`, while `null` is accepted and recorded as `null`.

A non-null `sort_field` and each `card_filters` entry must be non-blank strings with no NUL character, and surrounding whitespace is trimmed. `sort_field` and `card_filters` are read only when `reason` is `sort`; for every other reason they are ignored and recorded as `null` and `[]`.

When `board_order` is sent, the `swimlane.reordered` event (WebSocket frame and [change feed](events.md) row) gains a `board_order` object: the three fields above, plus `lanes_moved` (lanes whose place changed), `previous_order` (the IDs in the order they had before), `actor_name` and `actor_id`.

- `actor_name` is the acting user's display name (or username) **stored in the payload when the event is written**: it is what the name was then, and a later rename does not change it on older rows.
- `actor_id` is that user's ID (the same value as the change feed row's `actor_id`), so a client can tell its own change from a teammate's without comparing names.

**Conflict** `409 Conflict`:

```json
{
  "code": "board_order_changed",
  "detail": "The board order changed since this preview was built.",
  "changed_by": "Dana Okafor",
  "swimlanes": [<SwimlaneSerializer>, ...]
}
```

`changed_by` is the display name (or username) of whoever last created, deleted or reordered a lane, or `null` when none is recorded. `swimlanes` is the current order, for rebuilding the preview. The `expected_order` comparison runs before `order` is checked, so a stale preview gets this `409` even if `order` no longer lists the current lanes (for example, one was added or deleted).

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"order": "..."}` | `order` is not exactly this board's swimlane IDs |
| `400 Bad Request` | `{"expected_order": "..."}` | `expected_order` is not a list of JSON integers |
| `400 Bad Request` | `{"board_order": "..."}` | `board_order` is not an object, `reason` is unknown, or (for `sort`) `sort_field` is missing or invalid, or `card_filters` is invalid |
| `401 Unauthorized` | `{"detail": "..."}` | Not authenticated |
| `403 Forbidden` | `{"detail": "..."}` | Caller is below board admin |
| `404 Not Found` | `{"detail": "..."}` | No such board, or the caller cannot access it |
| `409 Conflict` | see above | `expected_order` is stale; nothing is written |

---

## Labels

Label objects include a `uid` field — stable across renames, read-only.

### `GET /api/v1/boards/{id}/labels/`
List board labels. Available to all board members.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `color`. Any other value is ignored and the default order applies.

Paginated: the standard [envelope](index.md#pagination) `{ "count", "offset", "page_size", "results" }`, with `?offset` and `?page_size` (default `50`, max `200`).

### `GET /api/v1/boards/{id}/labels/{label_id}/`
Get a single label. Available to all board members.

### `POST /api/v1/boards/{id}/labels/`
Create a label. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Bug", "color": "#EF4444" }`

### `PUT /api/v1/boards/{id}/labels/{label_id}/` / `PATCH /api/v1/boards/{id}/labels/{label_id}/`
Update a label. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `color` (hex, see [Color values](#color-values))

`PUT` and `PATCH` are both accepted. `PATCH` changes only the fields you send. `PUT` requires `name`; a `color` you leave out keeps its current value.

### `DELETE /api/v1/boards/{id}/labels/{label_id}/`
Delete a label. Requires board admin.

---

## Custom fields (since 1.2)

Typed, per-board metadata fields that cards can carry: a label is an untyped tag, a custom field is a named key with a type. A board's definitions also come back on `GET /api/v1/boards/{id}/full/` as `custom_field_definitions`, so a client has the schema on board load. Card **values** are read and written through the [card endpoints](cards.md), not here.

Definition objects include a `uid` field — stable across renames, read-only.

**Limits:** at most **30** definitions per board. Pins come from two separate pools
*(changed in 1.3, #1922)*: at most **2** non-dimension fields with `show_on_card: true`,
and at most **3** [dimension](../features/dimension-fields.md#dimension-fields-13) fields (`is_dimension: true`) with
`show_on_card: true`. A pinned dimension never takes one of the 2 generic slots.

A write past either cap is a `400` on `show_on_card`: `"At most 2 custom fields can be shown on the
card face."` for the generic pool, `"Up to 3 dimensions show on the card. Unpin one to pin
another."` for the dimension pool. Turning `is_dimension` on for a pinned field moves it
into the dimension pool and is refused the same way when that pool is full. A JSON board
import counts the two pools the same way.

| Field | Type | Read-only | Description |
|---|---|---|---|
| `id` | integer | yes | Database primary key |
| `uid` | string | yes | Stable 16-character hex UID |
| `name` | string | no | Field name; unique within the board |
| `field_type` | string | no\* | One of `"text"`, `"number"`, `"date"`, `"dropdown"`, `"checkbox"`, `"url"` (see [URL fields](#url-fields)), `"multi_select"` (see [Multi-select fields](#multi-select-fields)) |
| `choices` | string[] | no | Permitted values; required and non-empty (at most 100, unique) for `"dropdown"` and `"multi_select"`, rejected for every other type |
| `position` | integer | yes | Display order; set on create and changed only via `reorder/` |
| `show_on_card` | boolean | no | Pin the field to the card face |
| `is_required` | boolean | no | **Deprecated.** Has no effect and is kept only for API compatibility |
| `help_text` | string | no | Hint shown next to the input |
| `number_prefix` | string | no | Display-only text before a number value; `""` (default) for none (*Since 1.2*) |
| `number_suffix` | string | no | Display-only text after a number value; `""` (default) for none (*Since 1.2*) |
| `number_decimals` | integer \| null | no | Fixed decimal places (0–10) for display; `null` (default) shows the number as typed (*Since 1.2*) |
| `number_style` | string | no | Format preset: `"plain"` (default), `"percent"` or `"currency"` (*Since 1.3*) |
| `choice_colors` | object | no | Display-only `{choice: color}` map; `{}` (default) for none (*Since 1.2*) |
| `threshold_direction` | string | no | `""` (default, off), `"above"` or `"below"` (*Since 1.3*) |
| `threshold_warn` | number \| null | no | *Since 1.3.* Warning threshold; `null` (default) for none. `"number"` fields only |
| `threshold_alert` | number \| null | no | *Since 1.3.* Alert threshold; `null` (default) for none. `"number"` fields only |
| `threshold_warn_days` | integer \| null | no | Warning threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `threshold_alert_days` | integer \| null | no | Alert threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `created_at` | string | yes | ISO 8601 creation timestamp |
| `has_values` | boolean | yes | `true` when at least one card, archived cards included, holds a value for this field (*Since 1.3*) |
| `is_dimension` | boolean | no | Marks a `"dropdown"` field as a [dimension](../features/dimension-fields.md#dimension-fields-13); `false` by default (*Since 1.3*) |
| `choice_resolutions` | object | no | `{choice: resolution}` map, each `"open"`, `"satisfied"` or `"not_applicable"` (*Since 1.3*) |

**Yes, but:**

- **`is_required`:**
    - Marked `deprecated: true` in the OpenAPI schema. Still accepted on write and returned unchanged, but never enforced in 1.x: a card write that leaves the field empty is accepted.
    - To require a value before a card enters a column, use [entry requirements](#put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923). Removed only in a future major release.
- **`show_on_card`:** max 2 non-dimension fields per board, plus a separate max of 3 dimensions (*1.3+*); see **Limits** above.
- **`number_prefix`:** `"number"` fields only; see [Number formatting](#number-formatting).
- **`number_suffix`, `number_decimals`:** `"number"` fields only.
- **`number_style`:**
    - Display-only; non-plain on `"number"` fields only, and it must agree with the prefix, suffix and decimals; see [Number format presets](#number-format-presets-since-13).
    - Returned on every response; a create without it is `"plain"`.
- **`choice_colors`:**
    - Each color is a palette key or a `#RRGGBB` hex (*hex since 1.3*).
    - `"dropdown"` and `"multi_select"` fields only; see [Choice colors](#choice-colors).
- **`threshold_direction`:** `"number"` and `"date"` fields only; see [Threshold marking](#threshold-marking).
- **`threshold_warn_days`, `threshold_alert_days`:** `"date"` fields only.
- **`has_values`:** while it is `true`, `field_type` cannot be changed.
- **`is_dimension`:** refused on any other type, and cannot be turned off while the field is a stage track or a swimlane marks it not applicable.
- **`choice_resolutions`:**
    - A choice with no entry is open.
    - Dimensions only: a non-empty map on another field is a `400`, and entries for removed choices are dropped.

\* `field_type` is writable only while the definition has zero values (`has_values` is `false`) — see the `PATCH`
errors below.

#### URL fields

A `"url"` field stores a web address, on card and swimlane custom fields alike. Like every type it is text-backed: the value is the stored string.

- **Validated on write**, through the same rule as a card's
  [external ref](cards.md#external-ref-since-12) URL: the value must be an absolute
  `http://` or `https://` URL with a host. Any other scheme (`javascript:`, `data:`,
  `ftp:`, `mailto:` — matched case-insensitively), a missing scheme (`example.com`),
  embedded whitespace or control characters, a backslash, a percent-encoded host,
  credentials (`user:pass@`), or an invalid port is rejected with `400 Bad Request`.
- **At most 500 characters**, the cap that applies to every custom field value. A longer
  URL is rejected, never truncated.
- **Stored as sent** (after trimming surrounding whitespace) — the scheme's case and the
  rest of the URL are not rewritten. The API does not add a missing `https://`; the web
  UI does that before it sends the value.
- `choices` is rejected for a `"url"` field, as for every type that cannot carry choices
  (anything but `"dropdown"` and `"multi_select"`).
- **Clients that do not recognize `"url"`** should render the value as plain text (it is always a string). A client that renders a link must still check the scheme at render time and use `rel="noopener noreferrer"`.
- Enterprise `CUSTOM_FIELD_VALIDATORS` hooks receive `"url"` as the `field_type` and run
  after this validation.

#### Multi-select fields

> **Added in 1.2**

A `"multi_select"` field holds any number of the definition's `choices`, on card and swimlane custom fields alike. It is text-backed like every type: **the `value` on the wire is still a string**, a JSON array encoded as a string, never a JSON array.

```json
{ "field_definition": 14, "value": "[\"web\",\"ios\"]" }
```

- **Canonical form.** The stored (and returned) string is compact JSON (`["web","ios"]`, no
  spaces, non-ASCII characters unescaped), **deduplicated**, with entries that are current
  choices **in `choices` order**, followed by any orphaned entries (see below). Resubmitting
  the same set in a different order is therefore not a change: the stored row is not
  rewritten and no `custom_field_value_changed` /
  `swimlane_custom_field_value_changed` signal fires.
- **Accepted on write** — any of: an array of strings (`"value": ["ios", "web"]`); the JSON
  array string a read returned (so echoing a payload back is a no-op); a plain string, read
  as a single entry (`"value": "web"`). `""`, `null` and `[]` (or an array of blank
  strings) clear the field. Surrounding whitespace on each entry is trimmed.
- **Every entry must be a current choice — or already stored on that card or swimlane.**
  Anything else is a `400`: `'<entry>' is not a choice for '<name>'.` A non-string entry
  (or a nested array) is a `400`: `Each value of '<name>' must be a string.` An object, a
  boolean, or an entry containing NUL (`\u0000`) is also a `400`.
- **At most 500 characters, measured on the canonical string.** Over the cap is a `400`,
  never a truncation: `'<name>' value is longer than 500 characters.` The same message is
  returned, without parsing, for an array of more than 500 entries or a JSON array string
  longer than 2,000 characters.
- **Permissions** are those of the owner's other writes: a card value needs board member
  or above and is subject to the same ownership gate as any card edit; a swimlane value
  can be written by board admins only.
- **Orphans are kept.** Renaming or removing a choice never rewrites stored values: an
  entry that is no longer a choice stays in the value, is returned as stored, and may be
  kept (or dropped) on later writes to that same card or swimlane. It cannot be added
  anywhere it is not already stored. Clients should render an orphaned entry like any
  other value.
- `field_type` follows the same freeze rule as every type — it cannot change once any value
  exists — so there is no conversion path to or from `"dropdown"`.
- **Clients that do not recognize `"multi_select"`** should render the value as plain text;
  it is always a string.
- **Export.** The JSON export carries the stored string unchanged. The CSV export writes the
  entries joined with `"; "` (`web; ios`), each entry formula-sanitized like every other CSV
  cell.
- **Extension points.** Enterprise `CUSTOM_FIELD_VALIDATORS` /
  `SWIMLANE_CUSTOM_FIELD_VALIDATORS` hooks receive `field_type == "multi_select"` and the
  canonical string (for example `'["web","ios"]'`), never a list; a hook that rewrites the
  value must return a string of the same shape. A rewritten value is re-canonicalized and
  re-checked against the 500-character cap; one that is not a JSON array of strings is
  refused with a `400`. The `custom_field_value_changed` and
  `swimlane_custom_field_value_changed` signals send `old_value`/`new_value` as the
  canonical strings — the whole set, not a per-entry diff.

#### Number formatting

> **Added in 1.2**

Three optional, **display-only** settings on a `"number"` definition, on card and swimlane custom fields alike. They change how a client renders a value, never the value: on the wire, in exports, and in filters it stays the plain number string the user entered.

```json
{ "name": "Budget", "field_type": "number", "number_prefix": "$", "number_suffix": " USD", "number_decimals": 2 }
```

| Field | Type | Default | Rule |
|---|---|---|---|
| `number_prefix` | string | `""` | At most 10 characters, stored exactly as sent (spaces are **not** trimmed, so `"$ "` is a valid prefix) |
| `number_suffix` | string | `""` | At most 10 characters, stored exactly as sent (`" h"`). |
| `number_decimals` | integer or `null` | `null` | `0`–`10` inclusive. `null` means "render the number as typed". |

- **All three are optional** on create and `PATCH`; omitted, they keep their defaults (or
  current values), which reproduce the pre-1.2 rendering exactly. Existing clients that
  ignore them are unaffected.
- **Only on a number field.** On any other `field_type`, a non-default value is a
  `400 Bad Request` keyed by the offending field:
  `{"number_prefix": ["Number format options can only be set on a number field."]}`.
  Sending the defaults (`""`, `""`, `null`) is always accepted, so a client may send all
  three keys for every type. A `PATCH` is checked against the definition's stored type
  when `field_type` is not in the body.
- **Changing the type clears them.** When a definition with no values is retyped away from
  `"number"`, all three are reset to their defaults in the same write. Sending a
  non-default format in the same request as the retype is a `400`.
- **Other `400`s:** `number_decimals` below 0 (`Ensure this value is greater than or equal
  to 0.`), above 10 (`Ensure this value is less than or equal to 10.`), or not an integer
  (`A valid integer is required.`); a prefix or suffix over 10 characters (`Ensure this
  field has no more than 10 characters.`), containing NUL (`Null characters are not
  allowed.`), or `null` (`This field may not be null.`).
- **Rendering (the web UI's rule, recommended for other clients):** a value that does not
  parse as a finite number is shown raw.
    - With `number_decimals` `null`, the number is shown with its digits **as typed**, plus
      thousands grouping for a plain decimal (`"33000"` → `$33,000`; *changed in 1.3*); a
      `+`-signed or exponent form stays as typed (`"+5"` → `$+5`, `"1e3"` → `$1e3`).
    - With it set, round to that many places, half away from zero, with thousands grouping
      (`1e3` → `1,000`, `"1.005"` at 2 → `1.01`).
    - Round the decimal string itself, not a binary float: the web UI keeps every digit,
      including beyond 2^53 (*changed in 1.3*). Computed values are a different case: the API
      returns them as a JSON number, so a total beyond 2^53 reaches a JavaScript client
      already rounded.
    - Then add the prefix and suffix verbatim, with a minus sign **before** the prefix (`-$5.00`).
- **Export.** The JSON export's `custom_fields` and `swimlane_custom_fields` entries carry
  the three keys (additive — `schema_version` is unchanged); card and swimlane values stay
  the raw number string in both JSON and CSV.
- **Events.** `custom_field.created` / `custom_field.updated` and
  `swimlane_custom_field.created` / `swimlane_custom_field.updated` carry the full
  definition, so the three fields arrive with them.

#### Number format presets (since 1.3)

> **Added in 1.3** (#3017)

An optional `number_style` on a `"number"` definition, on card and swimlane custom fields alike, records which preset filled the prefix, suffix and decimals. It is **display-only**: renderers read `number_prefix`, `number_suffix` and `number_decimals`, and the stored value is never rescaled (a percent field stores `"25"` for 25%).

```json
{ "name": "Win rate", "field_type": "number", "number_style": "percent", "number_prefix": "", "number_suffix": "%", "number_decimals": 1 }
```

| `number_style` | Requires |
|---|---|
| `"plain"` (default) | Nothing: free prefix, suffix and decimals (every pre-1.3 field, including legacy `%`-suffix fields, stays `plain`) |
| `"percent"` | `number_prefix` `""` and `number_suffix` `"%"`. |
| `"currency"` | `number_prefix` `"$"`, `number_suffix` `""`, and `number_decimals` `0` or `2`. |

- **Optional.** Omitted on create it is `"plain"`; omitted on `PATCH`/`PUT` it keeps its stored value. It is returned in every definition response, in the board `/full/` definitions, and in the `custom_field.created` / `custom_field.updated` and `swimlane_custom_field.created` / `swimlane_custom_field.updated` events.
- **Checked against the resulting values.** On `PATCH` each rule uses the submitted value, else the stored one, so changing only `number_suffix` on a percent field to `"x"` is a `400`. Each failure is keyed on the offending option, for example `{"number_suffix": ["A percent field's suffix must be '%'."]}`, `{"number_prefix": ["A currency field's prefix must be '$'."]}`, `{"number_suffix": ["A currency field has no suffix."]}`, `{"number_decimals": ["A currency field shows 0 or 2 decimal places."]}` and `{"number_prefix": ["A percent field has no prefix."]}`.
- **Only on a number field.** A non-plain value on any other `field_type` is a `400` keyed `number_style`: `Number format options can only be set on a number field.` An invalid choice is the standard `"..." is not a valid choice.` `400`. Sending `"plain"` is always accepted.
- **Changing the type clears it.** Retyping a definition away from `"number"` resets `number_style` to `"plain"` along with the other format options.
- **Export / import.** The JSON export's `custom_fields` and `swimlane_custom_fields` entries carry `number_style` (additive; `schema_version` stays `2`). A file without the key imports as `"plain"`.

#### Threshold marking

> **Added in 1.3**

Optional, **display-only** thresholds on a card custom field, or a [swimlane custom field](#swimlane-custom-fields-since-12), of type `"number"` or `"date"`. A client marks a value once it reaches a threshold; the value itself never changes.

The rules are the same for both, except that an admin-only swimlane field's thresholds are [shown to board admins only](#thresholds-on-admin-only-fields-since-13). These are new fields on an existing endpoint: they are **stable and additive**, and a client that ignores them is unaffected.

```json
{ "name": "Spend", "field_type": "number", "threshold_direction": "above", "threshold_warn": 5000, "threshold_alert": 6000 }
{ "name": "Renewal", "field_type": "date", "threshold_direction": "below", "threshold_warn_days": 14, "threshold_alert_days": 0 }
```

| Field | Type | Default | Rule |
|---|---|---|---|
| `threshold_direction` | string | `""` | `""` (off), `"above"` or `"below"`. |
| `threshold_warn`, `threshold_alert` | number or `null` | `null` | `"number"` fields only. Finite, between `-1e15` and `1e15`. |
| `threshold_warn_days`, `threshold_alert_days` | integer or `null` | `null` | A signed day offset from today on `"date"` fields only, between `-3650` and `3650` (`-3` is three days ago) |

- **All five are optional** on create and `PATCH`. Omitted keys keep their current values
  (or the defaults on create). A `PATCH` is checked against the stored values for any key
  it does not send, and against the stored type when `field_type` is not in the body.
- **Direction and values go together.** With `threshold_direction` `""`, every threshold
  must be `null` (`400` keyed `threshold_direction`). With a direction set, at least one
  threshold of the field's type is required (`400` keyed `threshold_warn` or
  `threshold_warn_days`). Turning thresholds off therefore means sending `""` and the
  `null`s together.
- **Ordering.** When both are set, the alert threshold must be strictly beyond the warning
  in the direction: above, `alert > warn`; below, `alert < warn`. Otherwise `400` keyed
  `threshold_alert` / `threshold_alert_days`. Changing only the direction re-checks the
  stored pair.
- **Wrong type.** A non-null number threshold on a `"date"` field, a day threshold on a
  `"number"` field, or any non-default threshold on another type is a `400` keyed by the
  offending field. Sending the defaults (`""` and `null`s) is always accepted.
- **Changing the type clears them.** Retyping a definition (possible only while it has no
  values) resets all five to their defaults unless the same request sets thresholds valid
  for the new type.
- **Other `400`s:** `NaN` or infinity (`A valid number is required.`), a value out of
  range (`Ensure this value is less than or equal to …`), a non-integer day offset
  (`A valid integer is required.`), an unknown direction (`"sideways" is not a valid choice.`).
  Errors are plain field-keyed lists, like [number formatting](#number-formatting).
- **Evaluation (the web UI's rule, recommended for other clients):** boundaries are
  **inclusive**. `"above"` marks a value at or over a threshold, `"below"` one at or under
  it, and the alert level wins over the warning.

    A number value is compared as a finite
  number (`"1e3"`, `"+5"`, `"1.50"` all parse); one that does not parse is not marked. A
  date value is compared by its day offset from **today in the viewer's timezone** (the
  same "today" as due dates); a value that is not a calendar date is not marked.
- **Export and import.** The JSON export's `custom_fields` and, since #2217,
  `swimlane_custom_fields` entries carry the five keys (additive — `schema_version` is
  unchanged), and import validates them with the same rules. An older server ignores
  them on import. A non-admin's export leaves out an admin-only swimlane definition
  entirely, so its thresholds never leave in a file.
- **Board `/full/`.** `custom_field_definitions` and `swimlane_custom_field_definitions`
  carry the five keys; an admin-only swimlane field's read as off below `admin`.
- **Events.** `custom_field.created` / `custom_field.updated` and the
  `swimlane_custom_field.*` [events](websockets.md#custom-field-events-since-12) carry the
  full definition, so the five fields arrive with them.

#### Choice colors

> **Added in 1.2** · **Changed in 1.3:** a value may also be a custom `#RRGGBB` hex (#2096).

An optional, **display-only** color per choice on a `"dropdown"` or `"multi_select"` definition, on card and swimlane custom fields alike. `choices` stays a plain list of strings; the colors live in a separate map keyed by choice text. Values are never touched.

```json
{ "name": "Severity", "field_type": "dropdown", "choices": ["Low", "High"], "choice_colors": { "High": "red", "Low": "#2F855A" } }
```

- **Shape.** An object mapping a choice (its text, exactly as in `choices`) to a palette
  key or a hex color. Default `{}`. A choice with no entry has no explicit color; the web UI renders it
  with its automatic dot, the same as before 1.2.
- **A palette key or a hex color.** The palette keys are `slate`, `blue`, `green`,
  `amber`, `red`, `violet`, `pink`, `teal` (case-sensitive: `RED` is refused); the client
  owns how each key looks in light and dark themes.
    - *Since 1.3*, a value may instead be a custom `#RRGGBB` hex. The server accepts either
      case and **stores and returns it upper-case** (`#2f855a` reads back as `#2F855A`), so
      every response matches the schema pattern `^#[0-9A-F]{6}$`.
    - `#RGB`, CSS names and `rgb()` are refused. The web UI derives a legible text and tint
      pair for any hex in both themes, so a near-white or near-black custom color stays
      readable.
- **Optional** on create and `PATCH`; omitted, the map keeps its default (or current
  value). Sending `{}` is always accepted, for every `field_type`.
- **Stale keys are pruned, not refused.** On every write, entries whose key is not one of
  the definition's current `choices` (after the choices in the same request are applied,
  or the stored ones when `choices` is not sent) are dropped silently.
    - Keys are matched after trimming surrounding whitespace, like `choices`.
    - So **renaming or removing a choice drops its color**: the choice text is the key, and a
      color is not carried over to a renamed choice.
    - A `PATCH` that only changes `choices` prunes the stored map the same way.
- **Changing the type clears it.** When a definition is retyped away from `"dropdown"` /
  `"multi_select"`, the map is reset to `{}` in the same write. Retyping between
  `"dropdown"` and `"multi_select"` keeps it.
- **Errors** — all `400 Bad Request`, keyed by `choice_colors`:

    | Cause | Message |
    |---|---|
    | A non-empty map on any other `field_type` (judged against the stored type when the body does not change it) | `Choice colors can only be set on a dropdown or multi-select field.` |
    | Not an object (a list, string, number, boolean) | `Choice colors must be an object mapping a choice to a color.` |
    | `null` | `This field may not be null.` |
    | More than 100 entries (the per-field choice cap) | `At most 100 choice colors are allowed.` |
    | A key containing NUL (`\u0000`) | `Choice color keys must be choice names without NUL (0x00) characters.` |
    | A value that is neither a palette key nor a `#RRGGBB` hex (other case of a key, `#RGB`, a CSS name, a non-string) | `Choice colors must be one of: slate, blue, green, amber, red, violet, pink, teal, or a hex color as #RRGGBB.` |

- **Rendering (the web UI's rule, recommended for other clients):** a value whose choice
  has a known color key or a hex renders as a tinted badge **with its text label** — color
  never carries meaning alone. A value that is no longer a choice (an orphan), or a value
  the client does not recognize (a key added by a newer server), renders neutral, label
  shown. A client built before 1.3 that only knows palette keys renders a hex choice
  neutral the same way.
- **Export.** The JSON export's `custom_fields` and `swimlane_custom_fields` entries carry
  `choice_colors` (additive: `schema_version` is unchanged; `choices` is unchanged). Card
  and swimlane values are unchanged in JSON and CSV.
    - A non-admin exporter does not receive an `is_admin_only` swimlane definition at all,
      colors included.
    - Exports from before 1.3 import into 1.3 unchanged.
    - An export that carries a hex choice color, imported into a server older than 1.3, is
      refused with a `400` for the **whole import** (that server validates `choice_colors`
      as palette keys only); remove the hex entries, or upgrade the target server first.
    - During a rolling upgrade to 1.3, a pre-1.3 server process that handles a write to a
      definition holding a hex color drops that entry (it re-filters the stored map against
      palette keys); re-pick the color once the upgrade completes.
- **Events.** `custom_field.created` / `custom_field.updated` and
  `swimlane_custom_field.created` / `swimlane_custom_field.updated` carry the full
  definition, so `choice_colors` arrives with them (an additive field).

### `GET /api/v1/boards/{id}/custom-fields/`
List the board's custom field definitions in `position` order. Available to **all board members, including viewers**, who need the schema to read the values they already see. Paginated with the project-wide offset pagination.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `field_type`, `choices_json`, `position`, `show_on_card`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `choice_colors`, `number_style`, `threshold_direction`, `threshold_warn`, `threshold_alert`, `threshold_warn_days`, `threshold_alert_days`, `created_at`, `is_dimension`, `choice_resolutions`, `field_set`. Any other value is ignored and the default order applies.

### `GET /api/v1/boards/{id}/custom-fields/{field_id}/`
Get a single definition. Available to all board members.

### `POST /api/v1/boards/{id}/custom-fields/`

Create a definition. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Array Type", "field_type": "dropdown", "choices": ["raid6", "raid10"], "show_on_card": true }`

A number field may also carry display-only formatting — see [Number formatting](#number-formatting):
`{ "name": "Budget", "field_type": "number", "number_prefix": "$", "number_suffix": " USD", "number_decimals": 2 }`

A dropdown or multi-select field may also color its choices — see [Choice colors](#choice-colors):
`{ "name": "Severity", "field_type": "dropdown", "choices": ["Low", "High"], "choice_colors": { "High": "red" } }`

`position` is server-assigned (appended to the end) and ignored if supplied.

**Errors:**

- `400 Bad Request` if any of these holds:
    - the name is blank or already used on this board;
    - a dropdown or multi-select has no choices, or a type that cannot carry choices supplies them;
    - a non-number type supplies a [number format](#number-formatting) option;
    - a number format option or `number_style` is out of range or inconsistent (see [Number format presets](#number-format-presets-since-13));
    - `choice_colors` is malformed or set on a type without choices (see [Choice colors](#choice-colors));
    - the board already has 30 definitions;
    - a pin with `show_on_card` would exceed its pool (a third non-dimension field or a fourth dimension; see **Limits** under [Custom fields](#custom-fields-since-12)).

### `PATCH /api/v1/boards/{id}/custom-fields/{field_id}/` / `PUT /api/v1/boards/{id}/custom-fields/{field_id}/`
Update a definition. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `field_type`, `choices`, `show_on_card`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `number_style`, `choice_colors`

`PATCH` and `PUT` are both accepted. `PATCH` changes only the fields you send and is the one to use for a rename or a single-option change.

`PUT` requires `name`; any other writable field you leave out keeps its current value, it is not reset to its default. Every rule and error below applies to both.

> Removing (or renaming) a choice on a dropdown or multi-select does **not** rewrite cards
> that already hold it: the stored value keeps reading back. A dropdown value that is no
> longer a choice can no longer be written again; a multi-select entry that is no longer a
> choice may be re-written on the same card (kept alongside other edits) but not added
> anywhere else — see [Multi-select fields](#multi-select-fields).

> **Since 1.2:** `field_type` is frozen once any card holds a value for the field, because a stale `CustomFieldValue` is never revalidated or migrated against a new type and a change would corrupt it silently. Delete and recreate the field to change its type once it has values.
>
> A field with zero values may still change type freely. This release has no `text` → `dropdown` (or any other) conversion path.

**Errors:**

- `400 Bad Request` if `field_type` is changed on a definition that already has at least
  one `CustomFieldValue`.
- `400 Bad Request` for a [number format](#number-formatting) option on a non-number field
  (judged against the stored `field_type` when the body does not change it), or out of
  range.
- `400 Bad Request` with a `choice_colors` key for a malformed map, a value that is neither a palette key nor `#RRGGBB` hex,
  or a non-empty map on a type without choices — see [Choice colors](#choice-colors).
  Renaming or removing a choice prunes its color; retyping away from a choice type clears
  the map.
- `400 Bad Request` with an `is_dimension` key when `is_dimension: false` is sent for a
  [dimension](../features/dimension-fields.md#turn-a-dimension-off) that a stage still depends
  on: it is one of the stage's tracks, or *(since 1.3)* a column's
  [entry requirement](cards.md#entry-requirements-since-13-1923) uses `satisfied` on it.
    - The requirement message names those columns, for example `"Entry requirements on Build,
      Release need this dimension to be done. Change them in Rules & limits first, then turn
      off dimension."` The field and its requirements are left unchanged: change or remove the
      requirement first.
    - *(since 1.3)* A swimlane not-applicable exception left on a field that no stage tracks no
      longer refuses the change; it is deleted with the flag, and the lane emits `swimlane.updated`.
    - An `is_dimension` value equal to the stored one is never refused.

*(1.3+, #3244)* Renaming a field that a column's entry requirement names, on a child board, sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it, so the Children Move dialog's rules line shows the new name. A rename of a field no requirement names sends none.

### `DELETE /api/v1/boards/{id}/custom-fields/{field_id}/`
Delete a definition. Requires board admin.

*(1.3+)* On a child board, deleting a field an entry requirement names sends the same Children mode frame as a rename. **Every card's value for that field is deleted
with it.** *(since 1.3)* So is every [computed value](#computed-values-since-13) that reads the field or, since #2664, groups by it.

### `POST /api/v1/boards/{id}/custom-fields/reorder/`
Reorder definitions. Requires board admin.

`POST` only, like the column and swimlane reorder actions; since 1.2 `PUT` returns `405 Method Not Allowed`. (`PUT` was accepted briefly in the 1.2 pre-releases and never shipped in a GA release.)

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`, and since 1.2 so does an entry beyond the 64-bit integer range (each returned `500` before).

Since 1.3 (#2863), every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400` (they were read as ids before), and so is `1e999` (it returned `500`).

**Request** `{ "order": [3, 1, 2] }` — custom field IDs in the new order. IDs belonging to
another board are ignored.

**Response** the full list in the new order.

---

## Field sets (since 1.3)

A field set groups some of a board's [card custom fields](#custom-fields-since-12) into a
named, collapsible block on the card detail (#2570). It is display only: a set has no values
of its own, does not count against the 30-field cap, and enforces nothing.

A field is in at
most one set; a field in no set shows under **Other fields**. The board's sets are also
returned on `GET /api/v1/boards/{id}/full/` as `custom_field_sets`, and each card field
definition carries a read-only `field_set` (the set's `id`, or `null`).

**Limit:** at most **10** sets per board. A create past the cap returns `400` with
`{"detail": "This board has reached its 10-set limit. Delete a set to add a new one."}`.

**Set object**

| Field | Type | Notes |
|---|---|---|
| `id` | integer | Read-only |
| `uid` | string | Stable across renames, read-only |
| `name` | string | 1–100 characters, unique per board |
| `description` | string \| null | Optional, at most 120 characters; blank is stored as `null` |
| `position` | integer | Read-only; change it with `reorder` |
| `default_size` | `"collapsed"` \| `"summary"` \| `"expanded"` | How the block opens for a viewer with no saved choice. Default `"summary"` |
| `scope` | `"all"` \| `"swimlanes"` | `"all"` shows the set on every card. Default `"all"` |
| `swimlanes` | integer[] | Swimlane ids on this board the set applies to |
| `field_ids` | integer[] | Card custom field ids on this board, returned in board field order |
| `created_at` | datetime | Read-only |

**Yes, but:**

- **`swimlanes`:**
    - Required (at least one) when `scope` is `"swimlanes"`; cleared when `scope` is `"all"`.
    - A deleted swimlane drops out of every set.
- **`field_ids`:**
    - On write it **replaces** the membership: a listed field moves here from any other set, and a field left out returns to Other fields.
    - Omit it to leave membership unchanged.

### `GET /api/v1/boards/{id}/field-sets/`
List the board's sets in position order. Any role with access to the board. Not paginated.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)).

Accepted fields: `id`, `uid`, `name`, `description`, `position`, `default_size`, `scope`, `swimlanes`, `created_at`. Sorting by `swimlanes` repeats a field set once per swimlane it applies to; it is kept only for backward compatibility. Any other value is ignored and the default order applies.

### `POST /api/v1/boards/{id}/field-sets/`
Create a set, appended to the end. Requires board admin (a lower role gets `403`, checked
before the body is validated). `400` for a duplicate name, an id in `field_ids` or
`swimlanes` that is not on this board, `scope: "swimlanes"` with no lanes, or the set cap.

### `GET`, `PATCH`, `PUT`, `DELETE /api/v1/boards/{id}/field-sets/{set_id}/`
Read any role; write board admin. A set id from another board is a `404`.

**Delete**
ungroups the set's fields; it never deletes a field or a value. *(1.3+, #3244)* On a
child board, deleting a set a `set_complete` requirement names sends one
`card.children_bulk_changed` `{ "parent_ids": [] }` to each linked parent board, so the
Children Move dialog's rules line shows the changed requirement count. A rename sends
none: the line never shows a set's name.

### `POST /api/v1/boards/{id}/field-sets/reorder/`
Requires board admin. **Request** `{ "order": [3, 1, 2] }`.

Ids on another board are ignored;
sets not listed keep their relative order after the listed ones. **Response** the full list.

Since 1.3 (#2863), every entry must be a JSON integer: a digit string such as `"12"` is a `400`, as are
`1.5`, `true` and `1e999`.

### `POST /api/v1/boards/{id}/field-sets/copy/`
A one-time copy of a set from another board, with no link between the two. Requires board
admin on this board and read access (any role) to the source board; a source board you
cannot read is a `404`, as is a `source_set` that is not on `source_board`.

**Request** `{ "source_board": 7, "source_set": 12, "name": "MEDDIC" }` (`name` optional,
defaults to the source set's name; a name already used here becomes "{name} (copy)").

Each source field, in order, either reuses this board's field of the same name and type
when that field is in no set, or is created. A created field whose name is taken here is
named "{name} (copied)".

Copied fields carry the type, choices, colors, number format,
thresholds, help text and dimension settings, never `show_on_card` and never values. The
copy carries the set's `description` and `default_size`; `scope` is always `"all"`, because
swimlanes are per board.

`400` when the created fields would pass the 30-field cap ("Copying
adds {k} fields; this board has room for {r}. ...") or the set cap. **Response** `201` with
the new set.

### Export and import
The JSON export carries `field_sets`, each with `name`, `description`, `position`,
`default_size`, `scope`, `fields` (custom field names) and `swimlanes` (swimlane names).
`schema_version` stays `2`; an older importer ignores the key.

Import validates the list as
the API does (cap, names, one set per field) and returns `400` naming the bad entry. A
lane-scoped set whose lane list is empty (its last swimlane was deleted) stays
`scope: "swimlanes"` with no lanes, so a round-trip does not change where it shows.

**Entry requirements (since 1.3).** Each column in the JSON export also carries
`entry_enforcement` (`null`, `"warn"`, `"block"` or `"hard"`) and `entry_requirements`, an
array in position order of `{field, field_set, operator, operand}`.

A requirement names its target by custom field name (`field`) or field set name
(`field_set`), never both, so the file carries no ids. `operand` is a decimal string, or
`null` for the operators that take none.

The top level gains `allow_assignee_override` (the board's "let a card's assignee move
it anyway" switch). All three keys are additive: `schema_version` stays `2`, an older
importer ignores them, and a file without them imports with enforcement off and the switch
off.

**Staleness (since 1.3).** The export carries the board's `staleness_threshold_days` and `stale_warning_pct`, and each column carries `staleness_threshold_days` (integer or `null`) and `never_stale`. All are additive: `schema_version` stays `2`, an older importer ignores them, and a file without them imports with the defaults (7 days, 50%, every column on the board default, `never_stale` `false`).

**On import:**

- The board threshold is validated like the column field above (whole days, 1 to 36500) but is optional (`null` counts as absent and gets the default).
- Its `0` message is the board's own, `Use 1 day or more.`, without the `Never goes stale` advice, because a board has no such control; its other messages match the column's.
- An integer `0` is the exception: it is kept as `0`, so a board exported with a stored pre-1.3 `0` always re-imports.
- `stale_warning_pct` must be a whole number from 0 to 100. A column's `staleness_threshold_days` may also be `null`, and `never_stale` must be `true` or `false`.
- A bad value is a `400` naming the item.

On import, a malformed entry (an unknown `operator`, both or neither target, an operand the
operator ignores or lacks, more than 10 entries, an unknown mode, a non-boolean switch) is a
`400` naming the column.

A `field` or `field_set` that matches nothing in the same file is
skipped, and `import_summary.warnings` lists each skip (the key is present only when
something was skipped). A column left with no requirement imports with `entry_enforcement`
`null`.

Imports are exempt from enforcement, so a card that sits past an unmet Block column
imports where it was. The override log (`CardOverride`) is not exported or imported.

---

## Swimlane custom fields (since 1.2)

Typed, per-board metadata fields that **swimlane rows** can carry — the row-level
counterpart to [Custom fields](#custom-fields-since-12) above. A swimlane represents an
entity (an account, a customer, a project), and this is the typed alternative to stuffing
everything into `notes` as unstructured prose.

A board's definitions are also returned on
`GET /api/v1/boards/{id}/full/` as `swimlane_custom_field_definitions`, so a client has the
schema on board load. Row **values** are read and written through the
[swimlane endpoints](#swimlanes) as `custom_field_values`, not here — this section covers
the schema only.

Card custom fields and swimlane custom fields are independent per-board sets with
independent name uniqueness: a card field and a row field may share the same `name` on the
same board.

Definition objects include a `uid` field — stable across renames, read-only.

**Limits:** at most **30** definitions per board *(changed in 1.3)*, and at most **8** with `show_on_row:
true` (the flag has no effect on the board since 1.3). The caps are set separately from the card-level field's 30/2; do not assume they track each other.

| Field | Type | Read-only | Description |
|---|---|---|---|
| `id` | integer | yes | Database primary key |
| `uid` | string | yes | Stable 16-character hex UID |
| `name` | string | no | Field name; unique within the board's swimlane fields (a card field may reuse the same name) |
| `field_type` | string | no | One of `"text"`, `"number"`, `"date"`, `"dropdown"`, `"checkbox"`, `"url"`, `"multi_select"` |
| `choices` | string[] | no | Permitted values; required, non-empty (at most 100, unique) for `"dropdown"` and `"multi_select"`, rejected for every other type |
| `position` | integer | yes | Display order; set on create and changed only via `reorder/` |
| `show_on_row` | boolean | no | Legacy pin flag |
| `is_admin_only` | boolean | no | When `true` (the default), this field's **values** are served only to `admin` and `site_admin` role members |
| `is_required` | boolean | no | **Deprecated:** has no effect and is kept only for API compatibility |
| `help_text` | string | no | Hint shown next to the input |
| `number_prefix` | string | no | Display-only text before a number value; `""` (default) for none (*Since 1.2*) |
| `number_suffix` | string | no | Display-only text after a number value; `""` (default) for none (*Since 1.2*) |
| `number_decimals` | integer \| null | no | Fixed decimal places (0–10) for display; `null` (default) shows the number as typed (*Since 1.2*) |
| `number_style` | string | no | Format preset: `"plain"` (default), `"percent"` or `"currency"` (*Since 1.3*) |
| `choice_colors` | object | no | Display-only `{choice: color}` map; `{}` (default) for none (*Since 1.2*) |
| `band_visibility` | string \| null | no | Where the field shows on a lane band: `"band"`, `"details"`, `"hidden"`, or `null` (derived from position) (*Since 1.3*) |
| `threshold_direction` | string | no | `""` (default, off), `"above"` or `"below"` (*Since 1.3*) |
| `threshold_warn` | number \| null | no | *Since 1.3 (#2217).* Warning threshold; `null` (default) for none. `"number"` fields only |
| `threshold_alert` | number \| null | no | *Since 1.3 (#2217).* Alert threshold; `null` (default) for none. `"number"` fields only |
| `threshold_warn_days` | integer \| null | no | Warning threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `threshold_alert_days` | integer \| null | no | Alert threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `created_at` | string | yes | ISO 8601 creation timestamp |

**Yes, but:**

- **`field_type`:**
    - See [URL fields](#url-fields) and [Multi-select fields](#multi-select-fields).
    - Immutable once any swimlane holds a value for this definition; see **Errors** below.
- **`show_on_row`:**
    - It has no effect on the board since 1.3 (the swimlane band shows fields by order).
    - Max 8 per board.
- **`is_admin_only`:**
    - The values are omitted entirely from share-link payloads.
    - It does not affect who can read the *definition*, except its [thresholds](#thresholds-on-admin-only-fields-since-13); see [Swimlanes](#swimlanes) for the values visibility rule.
- **`is_required`:**
    - Marked `deprecated: true` in the OpenAPI schema.
    - Still accepted on write and returned unchanged, but never enforced in 1.x: a swimlane write that leaves the field empty is accepted.
    - Removed only in a future major release.
- **`number_prefix`:** `"number"` fields only; see [Number formatting](#number-formatting).
- **`number_suffix`, `number_decimals`:** `"number"` fields only.
- **`number_style`:**
    - Display-only; non-plain on `"number"` fields only, and it must agree with the prefix, suffix and decimals; see [Number format presets](#number-format-presets-since-13).
    - Returned on every response; a create without it is `"plain"`.
- **`choice_colors`:**
    - Each color is a palette key or a `#RRGGBB` hex (*hex since 1.3*).
    - `"dropdown"` and `"multi_select"` fields only; see [Choice colors](#choice-colors).
- **`band_visibility`:** see [Band visibility](#band-visibility-since-13).
- **`threshold_direction`:**
    - `"number"` and `"date"` fields only.
    - The five threshold fields follow [Threshold marking](#threshold-marking).
    - On an `is_admin_only` field a caller below `admin` reads them as off: see [Thresholds on admin-only fields](#thresholds-on-admin-only-fields-since-13).
- **`threshold_warn_days`, `threshold_alert_days`:** `"date"` fields only.

#### Band visibility (since 1.3)

`band_visibility` says where a swimlane field shows on each lane band (#2439):

- `"band"`: on the band. **At most 6** per board.

    A client may show fewer when the screen is narrow; that never changes the stored value. The web app shows 2 to 6 by board width, and 2 on a phone.

- `"details"`: behind the band's **Details** toggle (**Show N more** on a phone). At most the board's [`lane_details_cap`](#get-apiv1boardsid) (4, 6, 9, 12 or 16; default 6).
- `"hidden"`: off the band and out of the details count; listed last in the lane details under **Hidden on band**. Still filterable and exported.
- `null`: derived from position. Every field created before 1.3 is `null` until the board's first tier write.
    - A board whose fields are all `null` resolves at read time: the first two by position are `"band"`, the rest `"details"`, and its effective `lane_details_cap` is the smallest of 4, 6, 9, 12 and 16 that holds every field past the first two, never below the stored value; only fields past 2 + 16 are `"hidden"`.
    - The stored `lane_details_cap` keeps its value until that first write, so a client resolves the effective cap itself (`effectiveLaneDetailsCap` in the web app).
    - PATCHing `band_visibility: null` is allowed, including on a board that already has tiers: it means "derive from position", and on such a board the resolver treats a `null` field as `"details"` while there is room, else `"hidden"`, never `"band"`. Send an explicit tier to put a field on the band.

**Materialization.** The first write that affects tiers (a `band_visibility` PATCH or create, or a `lane_details_cap` change on the board) writes an explicit tier to every `null` field on the board, in one transaction under the board row lock.

- **Tiers written:** those it resolved to at read time (above): the first two by position become `"band"`, the next ones up to the grown cap `"details"`, and the rest `"hidden"`.
- **Cap:** when the grown cap is above the stored one it is saved too and sent as `board.updated` after commit; a cap only grows this way, never shrinks.
- **Events:** the changed fields are announced, after that `board.updated`, as one `swimlane_custom_field.bulk_updated` event carrying all of them *(1.3+)*, then each with its own `swimlane_custom_field.updated` event. See [WebSocket events](websockets.md#swimlane-field-events-since-12).
- **Applying them:** apply the bulk event in one step. A client that applies the per-row events one at a time resolves a board with tiers on some fields and `null` on others after each, and where the grown cap only just holds the Details fields that can show the last field as `"hidden"` until its own event arrives.
- **Too low a cap:** a `lane_details_cap` PATCH below the number of fields that resolve to Details is a `400`, on a board without tiers too.

After that, `reorder/` changes positions only and never moves a field between tiers; deleting a field does not refill its slot. A `null` field on a board that already has tiers (one created by an older server during an upgrade) is never `"band"`: it counts as `"details"` while there is room, else `"hidden"`.

A create is a tier write: it materializes a board without tiers first (#2658), and the new field always gets an explicit tier. One that sends no `band_visibility` gets `"band"` while the board has fewer than two fields and all of them are `"band"` (an empty board's first two fields), else `"details"`, or `"hidden"` when the details are full, so an older client never gets a `400` for leaving it out. A board import keeps `null` fields `null`; they resolve as above.

**Errors** (`400`, keyed `band_visibility`): `"The band holds 6 fields. Move one to Details first."` for a seventh band field, and `"Lane details hold N fields. Move one to Hidden first, or raise the limit."` past the cap.

**Mixed versions:** a server without #2663 rejects a JSON import with 3 or more `"band"` fields, and during a rolling deploy its pods answer `400` to a tier PATCH on a board that already has 3 or more. A browser tab loaded before the upgrade shows two Band fields until it is reloaded.

**Stability:** `band_visibility` and `lane_details_cap` follow the 1.0 API rules: the values are only ever added to, `null` stays a valid value, and the field is never required on write.

#### Thresholds on admin-only fields (since 1.3)

Every board role can read a swimlane field's definition, but the thresholds of a field with `is_admin_only: true` follow its **values**: only callers with the `admin` or `site_admin` role see them (#2217). Everyone else gets the same five keys with their "off" values (`""` and `null`), so the shape never depends on the role, and a client can't tell "off" from "withheld".

- **Where it applies:** the list and single reads below, `GET /boards/{id}/full/`, the [WebSocket events](websockets.md#custom-field-events-since-12), the [change feed](events.md) and webhooks (which read as a viewer). A JSON export by a non-admin leaves the whole admin-only definition out.
- **Change feed:** the field's **current** `is_admin_only` decides, so an event recorded while the field was shared no longer shows its thresholds once the field is admin-only or deleted.
- **Sorting:** `?ordering=` ignores the threshold fields on this endpoint.

### `GET /api/v1/boards/{id}/swimlane-custom-fields/`
List the board's swimlane custom field definitions, in `position` order. Available to **all
board members, including viewers** — a reader needs the schema to make sense of the values
they can already see.

This lists the schema regardless of `is_admin_only`; it is the
*values* and [thresholds](#thresholds-on-admin-only-fields-since-13) that are withheld from
non-admins, not the field's existence. Paginated with the
project-wide offset pagination.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `field_type`, `choices_json`, `position`, `show_on_row`, `is_admin_only`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `choice_colors`, `number_style`, `band_visibility`, `created_at`. Any other value, the threshold fields included, is ignored and the default order applies.

### `GET /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/`
Get a single definition. Available to all board members. A definition `id` belonging to
another board returns `404 Not Found`.

### `POST /api/v1/boards/{id}/swimlane-custom-fields/`
Create a definition. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Request** `{ "name": "Account Tier", "field_type": "dropdown", "choices": ["Startup", "Growth", "Enterprise"], "show_on_row": true, "is_admin_only": true }`

A number field may also carry display-only formatting — see [Number formatting](#number-formatting):
`{ "name": "ARR", "field_type": "number", "number_prefix": "$", "number_suffix": "", "number_decimals": 0 }`

A dropdown or multi-select field may also color its choices — see [Choice colors](#choice-colors):
`{ "name": "Account Tier", "field_type": "dropdown", "choices": ["Startup", "Enterprise"], "choice_colors": { "Enterprise": "violet" } }`

`position` is server-assigned (appended to the end) and ignored if supplied.

**Errors:**
- `400 Bad Request` if the name is blank or already used on this board's swimlane fields, a
  dropdown or multi-select has no choices, a type that cannot carry choices supplies them,
  a non-number type supplies a [number format](#number-formatting) option, a number format
  option or `number_style` is out of range or inconsistent (see [Number format presets](#number-format-presets-since-13)), `choice_colors` is malformed or set on a type without choices
  (see [Choice colors](#choice-colors)), the board already has 30
  swimlane field definitions, or a ninth field is pinned with `show_on_row`.

### `PATCH /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/` / `PUT /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/`
Update a definition. Requires board admin. *(1.3+, #2009)* A caller below admin gets `403` before the body is validated, so an invalid body no longer answers `400` with the field errors for them; a caller with no access to the board still gets `404`.

**Writable fields:** `name`, `field_type`, `choices`, `show_on_row`, `is_admin_only`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `number_style`, `choice_colors`, `band_visibility` (1.3+; see [Band visibility](#band-visibility-since-13)), `threshold_direction`, `threshold_warn`, `threshold_alert`, `threshold_warn_days`, `threshold_alert_days` (1.3+; see [Threshold marking](#threshold-marking))

`PATCH` and `PUT` are both accepted. `PATCH` changes only the fields you send.

`PUT` requires `name`; any other writable field you leave out keeps its current value, it is not reset to its default. Every rule and error below applies to both.

**Errors:**
- `400 Bad Request` with a `field_type` key if the request changes `field_type` and at
  least one swimlane already holds a value for this definition. A definition with zero
  values stays freely editable. There is no `text` → `dropdown` (or other) conversion path —
  clear the field's values first, or create a new definition.
- `400 Bad Request` with a `name` key if the new name collides with another swimlane field
  on this board.
- `400 Bad Request` keyed by the offending field for a [number format](#number-formatting)
  option on a non-number field, or out of range. Retyping a definition away from
  `"number"` clears its format options.
- `400 Bad Request` with a `choice_colors` key for a malformed map, a value that is neither a palette key nor `#RRGGBB` hex,
  or a non-empty map on a type without choices — see [Choice colors](#choice-colors).
  Renaming or removing a choice prunes its color; retyping away from a choice type clears
  the map.
- `400 Bad Request` keyed by the offending threshold field for a pair that breaks a
  [threshold rule](#threshold-marking) (wrong type, direction without a value, alert not
  beyond the warning).

> Removing (or renaming) a choice on a dropdown or multi-select does **not** rewrite rows
> that already hold it: the stored value keeps reading back. A dropdown value that is no
> longer a choice can no longer be written again; a multi-select entry that is no longer a
> choice may be re-written on the same swimlane but not added anywhere else — see
> [Multi-select fields](#multi-select-fields).

### `DELETE /api/v1/boards/{id}/swimlane-custom-fields/{field_id}/`
Delete a definition. Requires board admin. **Every swimlane's value for that field is
deleted with it.**

### `POST /api/v1/boards/{id}/swimlane-custom-fields/reorder/`
Reorder definitions. Requires board admin.

`POST` only, like the column, swimlane, and card-custom-field reorder actions; since 1.2 `PUT` returns `405 Method Not Allowed`. (`PUT` was accepted briefly in the 1.2 pre-releases and never shipped in a GA release.)

Since 1.2, a request body that is not a JSON object returns `400 Bad Request`, and since 1.2 so does an entry beyond the 64-bit integer range (each returned `500` before).

Since 1.3 (#2863), every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400` (they were read as ids before), and so is `1e999` (it returned `500`).

**Request** `{ "order": [5, 3, 4] }`: swimlane custom field IDs in the new order. IDs from another board are silently ignored, neither reordered nor exposed.

**Response** the full list in the new order.

---

## Computed values (since 1.3)

Per-board definitions of a number the swimlane band shows for each row: an aggregate (sum, average, minimum, maximum, count) of a card number custom field over the cards in that swimlane.

*(1.3+)* A definition can instead be a **Summary widget** (`placement: "summary"`), grouped by swimlane, by column, or by the choices of a dropdown field (`group_by`). The Summary tab shows them above its table to members and viewers, never on share links (a swimlane value can opt in with `show_on_share_link`, below); see [Summary widgets](../features/computed-values.md#summary-widgets).

These routes follow the 1.0+ compatibility rules from 1.3.0 GA (they may change before GA). The server computes every value; clients read definitions from the CRUD routes and numbers from `results/`.

Results are not part of `GET /api/v1/boards/{id}/full/`. For the user-facing behavior see [Computed values](../features/computed-values.md).

**Permissions:** any role with access to the board (viewers included) reads. Writes (create, update, delete, reorder) need board admin, owner or site admin; any lower role gets `403` before the body is validated, so an invalid body does not answer `400` for them.

A board the caller cannot read answers `404` on every route, and a definition id from another board is a `404`. An unauthenticated request gets `401`.

**Limits:** at most **8** swimlane values and, separately, at most **8** Summary widgets per board. `placement` is fixed when a definition is created, so a definition cannot move between the two caps.

The list is unpaginated (at most 16 rows) and always in position order; `?ordering=` is ignored, here and in the published schema. Both placements share one position space: `reorder/` may list the definitions of one placement only, and the others keep their relative order after them.

| Field | Type | Read-only | Description |
|---|---|---|---|
| `id` | integer | yes | Database primary key |
| `uid` | string | yes | Stable 16-character UID |
| `position` | integer | yes | Band order; set on create (appended) and changed only via `reorder/` |
| `label` | string | no | Label on the band, at most 24 characters |
| `aggregate` | string | no | `"sum"` (default), `"average"`, `"min"`, `"max"` or `"count"` |
| `field` | integer \| null | no | Id of a **number** custom field on this board |
| `card_scope` | string | no | `"all"` (default), `"open"` (cards not in a done column), `"label"` or `"columns"` |
| `scope_label` | integer \| null | no | Label id on this board |
| `scope_column_ids` | integer[] | no | Column ids on this board, at most 50 |
| `filter_mode` | string | no | `"follow"` (default; counts only the shown cards while a board filter is on) or `"whole_lane"` (always counts every card in the lane) |
| `placement` | string | no | `"swimlane"` (default; the band) or `"summary"` (a Summary widget) |
| `group_by` | string | no | What `groups` in `results/` is broken down by: `"swimlane"` (default), `"column"` or `"field"` |
| `group_field` | integer \| null | no | Id of a **dropdown** custom field on this board |
| `show_on_share_link` | boolean | no | Optional, default `false` |
| `version` | string | yes | A 16-character hex hash of what the value's number depends on |
| `created_at` | string | yes | ISO 8601 creation timestamp |
| `updated_at` | string | yes | ISO 8601 last-update timestamp |

**Yes, but:**

- **`version`:**
    - *since 1.3*: it covers `aggregate`, `field`, `card_scope`, `scope_label`, `scope_column_ids` (as a set), `filter_mode`, `group_by` and `group_field`. Not the label, position, placement, `show_on_share_link` or timestamps, so a rename keeps it.
    - Each entry of [`results/`](#get-apiv1boardsidcomputed-valuesresults) carries the `version` it was computed for; show a result only under a definition with the same `version`. Compare it as an opaque string: how it is computed may change.
- **`label`:** empty or blank derives one on the server, e.g. `"Seats total"`, `"Average Seats"`, `"Lowest Seats"`, `"Highest Seats"`, `"Seats count"` (`"Card count"` with no field).
- **`field`:**
    - Required unless `aggregate` is `"count"`.
    - With `"count"` and no field, counts cards.
- **`scope_label`:**
    - Required when `card_scope` is `"label"`.
    - Reset to `null` when the scope changes to another value.
- **`scope_column_ids`:**
    - At least one is required when `card_scope` is `"columns"`.
    - Reset to `[]` when the scope changes to another value.
- **`placement`:**
    - Set on create only: a `PATCH` or `PUT` with a different value is a `400` (`{"placement": ["The placement cannot change. Remove this value and add a new one."]}`).
    - Sending the current value is accepted.
- **`group_by`:**
    - `"column"` is the column, not its sub-columns; `"field"` is the choices of `group_field`.
    - A `"swimlane"` placement only accepts `"swimlane"` (`400` otherwise).
- **`group_field`:**
    - Required when `group_by` is `"field"`; reset to `null` for any other `group_by`.
    - The field type is checked only when the request sends `group_field`: a field retyped later keeps the widget, whose `groups` is then empty.
    - Deleting the field deletes the widget and sends `computed_value.deleted`.
- **`show_on_share_link`:**
    - `true` shows the value's per-lane numbers to share-link visitors in the `computed_values` key of [`GET /api/share/{token}/`](#get-apisharetoken).
    - Only a swimlane value can opt in: `true` on a `placement: "summary"` widget is a `400` (`{"show_on_share_link": ["Summary widgets are not shown on share links."]}`).

```json
{
  "id": 12,
  "uid": "3a9f1c2d7e4b8a05",
  "position": 0,
  "label": "Seats total",
  "aggregate": "sum",
  "field": 31,
  "card_scope": "open",
  "scope_label": null,
  "scope_column_ids": [],
  "filter_mode": "follow",
  "placement": "swimlane",
  "group_by": "swimlane",
  "group_field": null,
  "show_on_share_link": false,
  "version": "5f0c2e9a41d7b386",
  "created_at": "2026-11-20T14:02:11.482913Z",
  "updated_at": "2026-11-20T14:02:11.482913Z"
}
```

### `GET /api/v1/boards/{id}/computed-values/`
List the board's definitions in position order. Any board role.

Returns a plain JSON array of the objects above (no pagination envelope). Optional `?placement=swimlane` or `?placement=summary` lists one placement; omitted lists both. Any other value is a `400` (`{"placement": "Expected one of: swimlane, summary."}`).

### `GET /api/v1/boards/{id}/computed-values/{value_id}/`
Get one definition. Any board role. `404` for an id on another board.

### `POST /api/v1/boards/{id}/computed-values/`
Create a definition. Board admin or above. Returns `201` with the object above.

**Request** `{ "aggregate": "sum", "field": 31, "card_scope": "label", "scope_label": 7, "filter_mode": "whole_lane" }`

A Summary widget grouped by a dropdown field *(#2664)*: `{ "placement": "summary", "aggregate": "count", "group_by": "field", "group_field": 33 }`

All fields are optional except as noted in the table (`field` for any aggregate but `"count"`, `scope_label` / `scope_column_ids` for their scopes). `position` is server-assigned and ignored if supplied.

**Errors:**

- `400 Bad Request` if any of these holds:
    - `field` is missing for a non-count aggregate, is not on this board (the same `Invalid pk` error as an id that does not exist, so no other board's ids can be probed), or is not a number field (`"Only number fields can be aggregated."`);
    - `group_by` is not `"swimlane"` on a swimlane placement (`{"group_by": ["Swimlane values are always grouped by swimlane."]}`);
    - `group_field` is missing for a `"field"` grouping (`{"group_field": ["Choose a dropdown field to group by."]}`), not on this board (the same `Invalid pk` error) or not a dropdown field (`"Only dropdown fields can group values."`);
    - `scope_label` is missing for a `"label"` scope or not on this board;
    - `scope_column_ids` is empty for a `"columns"` scope or names a column not on this board;
    - `label` is over 24 characters;
    - the board is at the cap of the definition's placement: `{"detail": "This board has 8 of 8 swimlane values, the most allowed. Remove one to add another."}` or `{"detail": "This board has 8 of 8 Summary widgets, the most allowed. Remove one to add another."}`.
- A field or label deleted while the request was in flight answers the same `400` as an id that does not exist.
- `400 Bad Request` *(since #3224)* if `show_on_share_link` is `true` on a Summary widget (`{"show_on_share_link": ["Summary widgets are not shown on share links."]}`).
- `403 Forbidden` below board admin; `404 Not Found` without access to the board.

### `PATCH /api/v1/boards/{id}/computed-values/{value_id}/` / `PUT /api/v1/boards/{id}/computed-values/{value_id}/`
Update a definition. Board admin or above. Writable fields are the ones marked not read-only above.

`PATCH` changes only the fields you send; `PUT` is also accepted and leaves any field it omits unchanged. The same rules and `400` errors as create apply, checked against the merged result. `403` below admin, `404` for an unknown id or a board without access.

### `DELETE /api/v1/boards/{id}/computed-values/{value_id}/`
Delete a definition. Board admin or above.

Returns `204`. Deleting the number custom field a definition reads, or the dropdown field it groups by, deletes the definition too, and sends `computed_value.deleted` for it.

### `POST /api/v1/boards/{id}/computed-values/reorder/`
Reorder definitions. Board admin or above. `POST` only.

**Request** `{ "order": [14, 12, 13] }`: definition ids in the new order. Ids from another board are ignored; ids the body leaves out keep their relative order after the listed ones. A body that is not a JSON object, an `order` that is not a list, or an entry that is not an integer in range is a `400`.

**Response** the full list in the new order (plain array).

### `GET /api/v1/boards/{id}/computed-values/results/`
Every definition's value for every swimlane of the board, computed on the server over unarchived cards, in position order. Any board role.

| Query parameter | Description |
|---|---|
| `cards` | Optional. Comma-separated ids of the cards a board filter shows, at most 1000 |
| `hidden` | Optional comma-separated ids of the cards a board filter hides, at most 1000 |
| `placement` | Optional `swimlane` or `summary`: only that placement's definitions |

**Yes, but:**

- **`hidden`:** use whichever list is shorter.
- **`placement`:**
    - Omitted: both placements.
    - Any other value is a `400` (`{"placement": "Expected one of: swimlane, summary."}`).

Send at most one of the two. Definitions with `filter_mode: "follow"` then count only the shown cards and return `"shown_only": true`; `"whole_lane"` definitions ignore the list.

Ids that are not unarchived cards of this board match nothing. With neither parameter every definition counts every card in scope.

*(since #3228)* Each entry carries `version`: the definition [`version`](#computed-values-since-13) its numbers were computed for. A client whose definition list is behind an edit (its `computed_value.updated` not yet received) gets a `version` that differs from the one it holds; hold that entry back until the definitions catch up, rather than showing the new number under the old label.

```json
[
  {
    "id": 12,
    "uid": "3a9f1c2d7e4b8a05",
    "version": "5f0c2e9a41d7b386",
    "shown_only": false,
    "lanes": [
      {"swimlane_id": 4, "value": 870, "cards": 9, "without_number": 1},
      {"swimlane_id": 5, "value": null, "cards": 0, "without_number": 0}
    ],
    "group_by": "swimlane",
    "groups": [
      {"kind": "swimlane", "id": 4, "choice": null, "value": 870, "cards": 9, "without_number": 1},
      {"kind": "swimlane", "id": 5, "choice": null, "value": null, "cards": 0, "without_number": 0}
    ]
  }
]
```

Every result carries `lanes` (one entry per swimlane, whatever the definition's `group_by`) and `group_by` and `groups`.

`groups` follows `group_by`:

- every swimlane, or every column, in board order and always present, even at zero cards;
- or every choice of the dropdown field in the field's order, even at zero cards, then `"other"` (stored values that are no longer one of the field's choices) and `"none"` (no value or a blank one), each only when it has cards.

`groups` is `[]` when a `"field"` grouping's field is no longer a dropdown. Grouping by swimlane gives the same numbers as `lanes`, filter included.

| Group field | Type | Description |
|---|---|---|
| `kind` | string | `"swimlane"`, `"column"`, `"choice"`, `"other"` or `"none"` |
| `id` | integer \| null | The swimlane or column id; `null` for the other kinds |
| `choice` | string \| null | The dropdown choice; `null` for the other kinds |
| `value` | number \| null | As for a lane |
| `cards` | integer | Cards in scope in this group |
| `without_number` | integer | As for a lane |

| Lane field | Type | Description |
|---|---|---|
| `swimlane_id` | integer | The swimlane |
| `value` | number \| null | The aggregate, or `null` when no card in scope has a number (shown as an em dash) |
| `cards` | integer | Cards in scope in this swimlane |
| `without_number` | integer | Cards in scope with no numeric value for the field; left out of the aggregate |

**Yes, but:**

- **`value`:** a count is never `null`.

**Errors:** `400 Bad Request` if both `cards` and `hidden` are sent (`{"detail": "Send cards or hidden, not both."}`), more than 1000 ids are sent, an entry is not a card id, or `placement` is not a placement; `404` without access to the board.

**WebSocket:** definition changes arrive as `computed_value.*` events ([reference](websockets.md#computed-value-events-since-13)); the numbers do not, so re-read `results/` on card and swimlane events.

---

## Parent boards (since 1.3)

### `GET /api/v1/boards/{id}/parent-boards/`

Since 1.3; follows the 1.0+ compatibility rules from 1.3 GA (it may change before
GA). The boards whose cards this board's cards can take as a parent (#1104):
boards whose cards can have children and on which you are `member` or `admin`,
ordered by name, uncapped.

`member` or higher on this board (`403` below it,
`404` without access). On a board whose cards can have children: `{"results": []}`.

```json
{"results": [{"id": 12, "name": "Portfolio", "parent_name_singular": "Initiative", "parent_name_plural": "Initiatives"}]}
```

`parent_name_singular` and `parent_name_plural` (#2212) are that board's raw names; empty means it set none.

Cards on `GET .../full/` carry a `parent` key; see
[Cards: `parent` on a card](cards.md#parent-on-a-card).

### `GET /api/v1/boards/flows/`

> **Added in 1.3** (#2643); follows the 1.0+ compatibility rules from 1.3 GA (it may change before GA).

The upstream to downstream board pairs, for the nav drawer and board switcher. A board's downstream boards are the boards its cards' children live on.

**Minimum role:** any authenticated user; there is no board role to check because the result only ever names boards the caller can already open. Not paginated: the response is one object, not a `results` envelope. No query parameters.

```json
{
  "links": [
    {"upstream": 12, "downstream": 14},
    {"upstream": 12, "downstream": 19},
    {"upstream": 14, "downstream": 19}
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `links` | array | Pairs sorted by `upstream`, then `downstream` |
| `links[].upstream` | integer | Board id of the board holding the parent card. |
| `links[].downstream` | integer | Board id of the board holding the child card. |

**Yes, but:**

- **`links`:** empty (`{"links": []}`) when the caller can open no linked boards.

- A pair is listed while at least one non-archived parent card on `upstream` has a non-archived child card on `downstream`. A child in a done column does not end the link; archiving or unlinking the last such pair does. Each pair appears once, however many cards link the two boards.
- A parent and child on the same board is never a pair.
- Derived from card links on every call, never stored, so it is always current.
- Only pairs where the caller can open **both** boards are returned. A board the caller cannot open contributes nothing: no id and no count.
- Ids only. Board names come from [`GET /api/v1/boards/`](#get-apiv1boards).

**Errors**

| Status | Body | Condition |
|---|---|---|
| `401 Unauthorized` | `{"detail": "..."}` with a `WWW-Authenticate` header | Not authenticated |

### `GET /api/v1/boards/attention-counts/`

> **Added in 1.3** (#3186); follows the 1.0+ compatibility rules from 1.3 GA (it may change before GA).

Live stale and blocked card counts for several boards in one call, for Home's board rows. **Minimum role:** any authenticated user, with the same access gate as other board reads: a board you cannot open, or that does not exist, is left out of `results` with no error. Not paginated: the response is one object with a `results` array.

| Query parameter | Type | Required | Description |
|---|---|---|---|
| `ids` | string | yes | Comma-separated board ids, for example `1,2,3` |

**Yes, but:**

- **`ids`:**
    - At most 200 distinct ids; repeats are dropped.
    - Missing or empty is a `400`, never "every board".

```json
{
  "computed_at": "2026-12-16T17:55:12.481Z",
  "results": [
    {"board": 12, "stale": 3, "blocked": 1},
    {"board": 14, "stale": 0, "blocked": 0}
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `computed_at` | string | When the counts were computed (ISO 8601). |
| `results` | array | One entry per accessible board asked for, in the order of `ids` (first occurrence of a repeated id). |
| `results[].board` | integer | Board id. |
| `results[].stale` | integer | Open cards past their column's staleness threshold |
| `results[].blocked` | integer | Open cards blocked by hand or by an active blocking card on the same board |

**Yes, but:**

- **`results[].stale`:**
    - Counted from column entry (or, for a card released from planned, from its release if that is later). A card waiting until a date is not stale until that date.
    - The same rule as the `stale` count in [`health_computed_counts`](#get-apiv1boardsid) and as a card's `is_stale` outside done columns.

- An open card is one that is not archived and not in a done column.
- A board with no open cards returns `"stale": 0, "blocked": 0`.
- Computed on every request, whether or not the board has auto health on. Nothing is stored.
- A card waiting until a date is not counted in `results[].blocked` until that date, unless an active blocking card blocks it.

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"ids": ["Pass one or more board ids, separated by commas."]}` | `ids` missing or empty |
| `400 Bad Request` | `{"ids": ["Every entry must be a board id."]}` | An entry is not an integer, or is out of range |
| `400 Bad Request` | `{"ids": ["At most 200 board ids."]}` | More than 200 distinct ids |
| `401 Unauthorized` | `{"detail": "..."}` with a `WWW-Authenticate` header | Not authenticated |
| `429 Too Many Requests` | `{"detail": "..."}` with a `Retry-After` header | Throttle scope `board_attention_counts`: 20 requests per minute per user in production |

## Children mode (since 1.3)

### `GET /api/v1/boards/{id}/children-view/`

Since 1.3 (#2370); follows the 1.0+ compatibility rules from 1.3 GA (it may
change before GA). All work in progress on a board whose cards can have
children, by lane and parent, computed for you. It backs the Board tab's
Children mode.

Any role on the board; `404` without access. A board whose
cards cannot have children answers `400` with `code: "children_not_enabled"`.
Not available on [share links](#public-share-endpoint), which carry none of
this.

*(1.3+)* Children mode refreshes over the socket for most edits. Re-read this endpoint on either of these events:

- `card.children_changed`: a child's title or assignee change.
- `card.children_bulk_changed` `{ "parent_ids": [] }`: a child board's name, WIP enforcement or column change (name, color, WIP limit, `is_done`, added, deleted, reordered), sent to this board.

The same events also cover:

- *(1.3+)* any change to a child-board column's rules line: its stale rule (the column's or the board default), its entry requirements, or the rename or delete of a custom field, or delete of a field set, a requirement names;
- *(1.3+)* a child moved to another swimlane or to another position in its column, and a user deletion that clears a child's assignee (`card.children_changed`).

**Column card counts** *(1.3+)*: `child_boards[].columns[].card_count` changed by any card created, moved to another column, archived, restored or deleted on the child board sends `card.children_bulk_changed` `{ "parent_ids": [], "recheck_after_s": 10 }`, at most once per child board per 10 seconds.

Re-read again after `recheck_after_s`, and once more that long after you load or reconnect, because a window already open sends nothing. A client that does both is at most one 10-second window plus its own re-read delay behind (the web app: about 15 seconds). See [WebSockets](websockets.md).

`in_progress` (on a row, a lane and `board_total`) is `todo + doing + blocked`: children planned for a later parent column (#2551) are neither to do nor in progress, so a parent with only planned work has `in_progress` `0` and is `folded`. Planned children are counted on their own in `planned` (since 1.3, #2370), and `planned_only` marks the folded parents whose remaining open work is all planned. Lane and `board_total` values are the sums of the visible rows.

**Query parameters** (all optional)

| Name | Meaning |
|---|---|
| `lane` | A lane id of this board |
| `cursor` | The previous page's `next_cursor`. |
| `done` | `true` (or `1`) also lists done children in `rows[].children` |
| `counts_only` | `true` (or `1`) returns only the counts (Since 1.3) |

**Yes, but:**

- **`lane`:**
    - Only that lane's parent rows are returned; `lanes` still covers every lane.
    - A lane of another board, or an unknown id, is `404`.
- **`done`:**
    - `false` (or `0`) is the default.
    - Counts always include done children.
- **`counts_only`:**
    - `board_total` and `lanes` come as usual, with `rows` and `child_boards` empty and `next_cursor` `null`, and `cursor` ignored.
    - It skips the page's reads; the Board tab's Children lane action uses it.
    - `false` (or `0`) is the default.

A malformed `lane`, `cursor`, `done` or `counts_only` is `400` with `code: "invalid_query_param"`.

```json
{"board_total": {"in_progress": 4, "total": 5, "blocked": 2, "hidden": 4,
                 "planned": 0},
 "lanes": [{"id": 3, "name": "Acme Corp", "position": 0, "parents": 2,
            "child_boards": 1, "total": 5, "in_progress": 4, "done": 1,
            "doing": 1, "todo": 1, "blocked": 2, "waiting": 0, "hidden": 4, "folded": 0,
            "planned": 0, "planned_only": 0,
            "last_moved_at": "2026-11-20T10:00:00Z"}],
 "rows": [{"id": 40, "title": "Analytics module", "swimlane_id": 3,
           "column_id": 9, "column_name": "Proposal", "assignee": null,
           "rollup": {"visible": true, "total": 5, "done": 1, "doing": 1,
                      "todo": 1, "blocked": 2,
                      "last_moved_at": "2026-11-20T10:00:00Z"},
           "in_progress": 4, "folded": false, "planned": 0,
           "planned_only": false, "child_board_id": 7,
           "children": [{"id": 51, "title": "Pen-test scoping call",
                         "column_id": 30, "swimlane_id": 12, "position": 3,
                         "state": "blocked", "assignee": null,
                         "blocked": true,
                         "blocked_at": "2026-11-14T09:00:00Z",
                         "blocked_reason": "IdP access",
                         "planned": false}]},
          {"id": 41, "title": "Data migration", "swimlane_id": 3,
           "column_id": 9, "column_name": "Proposal", "assignee": null,
           "rollup": {"visible": false, "total": 4},
           "in_progress": null, "folded": false, "planned": null,
           "planned_only": false, "child_board_id": null,
           "children": []}],
 "child_boards": [{"id": 7, "name": "Delivery", "role": "member",
                   "enforce_wip_limits": false, "enforce_wip_hard": false,
                   "columns": [{"id": 30, "name": "Doing", "color": "#3B82F6",
                                "wip_limit": 5, "is_done": false,
                                "card_count": 9,
                                "effective_staleness_threshold_days": 14,
                                "entry_requirements": [{"uid": "er_8f2c", "field_uid": "fd_41ab",
                                                        "field_set_uid": null, "operator": "filled",
                                                        "operand": null, "position": 0}]}],
                   "entry_requirement_fields": [{"uid": "fd_41ab", "name": "Design link"}]}],
 "next_cursor": null}
```

The example lists one of row 40's four not-done children, for brevity.

| Field | Meaning |
|---|---|
| `board_total` | `in_progress`, `total`, `blocked`, `hidden` and `planned` summed over every lane. |
| `lanes[]` | Every lane of the board, in lane order, with its rollup counts |
| `rows[]` | The parent rows of the lane |
| `rows[].children[]` | Not-done children, plus done ones with `done=true`, ordered by column then position |
| `child_boards[]` | The distinct child boards, with their columns |
| `next_cursor` | Opaque cursor: send it back as `cursor` for the next page |

**Yes, but:**

- **`lanes[]`, identity and rows:** `id`, `name`, `position`; `parents` (parent rows, locked rows included); `child_boards` (distinct child boards you can open).
- **`lanes[]`, counts:** `total` (live children you can open); `in_progress` (`todo + doing + blocked`); `done`, `doing`, `todo`, `blocked`; `waiting` (since 1.3: how many of `blocked` [wait until a date](cards.md#waiting-until-since-13)); `hidden` (live children on boards you can't open); `folded` (parents you can open with nothing in progress).
- **`lanes[]`, planned:** `planned` (children planned for a later parent stage) is a bucket of its own, so `total` is `done + doing + todo + blocked + planned` and `planned` is never in `in_progress`. `planned_only` counts, of `folded`, parents with nothing in progress and at least one planned child.
- **`lanes[]`, `last_moved_at`:** the most recent move of any child you can open under the lane, `null` when none; a hidden child's move never changes it.
- **`rows[].children[]`, fields:** `id`, `title`, `column_id`, `swimlane_id`, `position`, `state` (`todo`, `doing`, `blocked` or `done`), `assignee` (or `null`), `blocked`.
- **`rows[].children[]`, block fields:** `blocked_at` (the manual block's start, else `null`), `blocked_reason` (since 1.3: the manual block's reason; `null` without a manual block, or when it has no reason; a block by relation has none), `blocked_until` (since 1.3: the manual block's waiting date, else `null`).
- **`rows[].children[]`, `planned`:** planned for a later parent stage; never `true` for a done or blocked child, which beat planned. `state` is still the column state, `todo` or `doing`.
- **`rows[]`:**
    - Fields: `id`, `title`, `swimlane_id`, `column_id`, `column_name` (the parent's own), `assignee` (or `null`), `rollup` (the card's `children_rollup` shape), `child_board_id` and `children[]`.
    - `in_progress` is `null` on a locked row. `planned` counts planned children, never in `in_progress`, and is `null` on a locked row. `child_board_id` is `null` on a locked row.
    - `folded` is always `false` on a locked row. `planned_only` means nothing in progress and at least one planned child, so also `folded`; it is always `false` on a locked row.
- **`child_boards[]`:**
    - Each has `id`, `name`, `role` (your role there: `admin`, `member`, `collaborator`, `viewer` or `site_admin`), `enforce_wip_limits`, `enforce_wip_hard`, `columns[]` and `entry_requirement_fields`.
    - `columns[]` is `id`, `name`, `color`, `wip_limit` or `null`, `is_done`, `card_count`. Since 1.3 also `entry_requirements`, the board read's column shape (`uid`, `field_uid`, `field_set_uid`, `operator`, `operand`, `position`), and `effective_staleness_threshold_days`, an integer or `null` for never stale or a done column, as on the board read.
    - `entry_requirement_fields` (since 1.3) is `[{uid, name}]`, only the custom fields those requirements name. These feed the Children Move dialog's rules line.
- **`next_cursor`:**
    - `null` on the last page.
    - Don't parse it; its format may change.

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"detail": "...", "code": "invalid_query_param"}` | `lane` is not a numeric id, `done` or `counts_only` is not `true`, `false`, `1` or `0`, or `cursor` is not a cursor this endpoint issued |
| `400 Bad Request` | `{"detail": "...", "code": "children_not_enabled"}` | This board's `cards_can_have_children` is `false` |
| `401 Unauthorized` | `{"detail": "..."}` | Not authenticated |
| `404 Not Found` | `{"detail": "..."}` | No such board, no access, or `lane` is not a lane of this board |

- **Rows.** One per live parent card with at least one live child, 20 per
  page. Rows with blocked children come first, then the most recent child
  move; parents with nothing in progress (`folded`, which includes the
  parents with only planned work, `planned_only`) come last in their lane.
  Without `lane`, rows run lane by lane, in lane order.
- **States.** The same partition as a card's
  [`children_rollup`](cards.md#parent-and-children-since-13): blocked (a
  manual block or an open blocking relation, in any column) overrides the
  column, then done (a done column), then planned (Needed set and not
  released), then to do (the child board's first column), else doing.
    - A planned child is counted in `total` but not in `todo`, and its moves do not
      set `last_moved_at`; the row rollup does not carry the `planned` keys (the
      row's own `planned` does).
    - "In progress" is to do, doing and blocked. Archived parents and children are not counted.
- **Children you can't open.** A parent whose child board you can't open is a
  locked row: `rollup` is `{"visible": false, "total"}`, `in_progress` and
  `child_board_id` are `null`, and `children` is empty. Its children count
  only in the lane's and the board's `hidden`, never in `total`, the states or
  `folded`, and never change the row order. No title, board, column or state
  of theirs is sent.
- **Child boards.** `child_boards` describes each board you can open that the
  page's rows use: your `role` there and its columns, each `card_count`
  counting the whole column. A parent reads only the board of its first live
  link.
- **Cost.** The number of queries does not grow with lanes, parents or
  children.

### `GET /api/v1/boards/{id}/dimension-matrix/`

!!! info "Since 1.3 (#2652)"

The dimension matrix read: one row per live card on the board, one cell per
[dimension field](../features/dimension-fields.md#dimension-fields-13). Sorting, filtering, the
header counts and the group totals are all computed on the server, over every
card that matches the filters, so the order on page 1 and page 11 agrees and a
count never covers only the loaded page.

**Minimum role:** any role on the board, viewer included. Not available on
share links. Read-only: it adds no event type, since `card.updated` carries
everything a loaded row needs to be patched.

**Query parameters** (all optional). A parameter that is present must be valid:
an empty or malformed value is a `400`, never "no filter".

| Name | Meaning |
|---|---|
| `dims` | Comma list of dimension field ids |
| `sort` | `<field_id>:age`, `<field_id>:state`, `attention` or `sitting`. Default: board order |
| `group` | `none` (default), `column` or `lane` |
| `seg` | Repeatable, one per field: `<field_id>:<resolution>[,<resolution>]` |
| `unassigned` | Comma list of dimension field ids: keep cards whose dimension is open or not set and whose plan has no owner. |
| `stale` | Comma list of dimension field ids: keep cards whose dimension is open or not set and unchanged for the board's `staleness_threshold_days` (a set value ages from its `changed_at`; an unknown `changed_at` or an unset value ages from `column_entered_at`). |
| `outstanding` | `true` or `false` (default) (*Added in 1.3*) |
| `column`, `lane`, `label` | Comma lists of ids, at most 100 per parameter |
| `label_match` | `any` (default) or `all` (*Added in 1.3*) |
| `assignee` | Comma list of user ids; `none` matches unassigned cards. |
| `priority` | Comma list of `low`, `medium`, `high`, `urgent`. |
| `due` | *Added in 1.3*. `overdue`, `today`, `this_week` or `none` (no due date) |
| `due_from`, `due_to` | Inclusive `YYYY-MM-DD` bounds on the due date (*Added in 1.3*) |
| `blocked` | `true` or `false` (default); `1` and `0` are accepted too (*Added in 1.3*) |
| `planned` | `hide` or `only`. *Added in 1.3* (#3075). Hides planned children, or keeps only them. |
| `join` | `and` (default) or `or` (*Added in 1.3*) |
| `search` | Title or description contains this text (case-insensitive). |
| `cursor` | The previous page's `next_cursor`, sent with the same other parameters. |
| `page_size` | Rows per page, `1` to `200` (default `50`). |

**Yes, but:**

- **`sort`:**
    - `<field_id>:age` is oldest in its state first (a card with no evidence of age last); `<field_id>:state` is not set, open, done, not applicable.
    - `attention` is most dimensions needing attention first; `sitting` is longest since the card's most recent dimension change first (no evidence of age last).
    - Every sort breaks ties on board order (column, lane, card position, id), so the cursor never skips or repeats a card.
- **`due`:**
    - `overdue` is due before today in the instance time zone, on an open card in a column that is not Done, planned children excluded (the shared overdue rule). `this_week` is today and the next 6 days, instance time zone.
    - A client that wants "today" in the viewer's time zone sends `due_from` / `due_to` instead, as the web app does.
- **`dims`:**
    - The ids set the cells in `rows[].dimensions` and the keys of `counts`, in this order.
    - Default: every dimension field of the board, in field order.
- **`group`:** with a group, rows are ordered by group first and `groups` is filled.
- **`seg`:**
    - Resolutions are from `open`, `not_set`, `done`, `not_applicable`.
    - It keeps cards whose cell has one of them.
    - This is the [Resolution filter](../features/dimension-fields.md#dimension-filters), so a link means the same in Cards and Matrix.
    - The same field twice is a `400`.
- **`outstanding`:**
    - `true` keeps cards with at least one shown dimension (those in `dims`) open or not set, the cards with an outstanding check.
    - `counts`, `groups` and `total` cover the narrowed set.
    - Any other value is a `400`.
- **`column`, `lane`, `label`:**
    - `label` keeps a card with any of the labels (all of them with `label_match=all`).
    - `lane` keeps cards in the listed lanes; an id that matches no lane (such as `0`) matches no card.
- **`label_match`:** `all` keeps a card that carries every label in `label`, the Filter panel's default.
- **`due_from`, `due_to`:**
    - Either bound is optional (the Filter panel's Custom range).
    - With `due`, both apply.
- **`blocked`:** `true` keeps blocked cards: a manual block, or a `blocks` relation from a card still on the board.
- **`join`:**
    - With `or` a card matches when any one of `assignee`, `label`, `priority`, the due filters (one together), `blocked`, `planned`, or one field's `seg`/`unassigned`/`stale` filters (one per field; all of that field's filters must pass) matches.
    - `search`, `column`, `lane` and `outstanding` always narrow.

Every field id in `dims`, `sort`, `seg`, `unassigned` and `stale` must be a
dimension field of this board: an unknown id, a non-dimension field or another
board's field is a `400`, not ignored. `seg`, `unassigned` and `stale` may name
a field that is not in `dims`: it still filters the cards, but gets no cell and
no `counts` entry. A `cursor` longer than 512 characters is a `400`.

A `due`, `blocked`, `planned`, `join` or `label_match` value outside its list, or
a `due_from` or `due_to` that is not a real `YYYY-MM-DD` date (an empty value
included for all of these), is a `400` `invalid_query_param`. The `detail` names
the parameter, for example `planned must be one of ['hide', 'only'].` or
`due_from must be a date (YYYY-MM-DD).`.

An empty `column`, `lane` or `label`
list, a non-numeric id, or more than 100 ids is also a `400`, with
`lane must be a list of ids.` (naming the parameter). These filters add no
queries, so the query count stays flat.

**Cursor pages (*since 1.3*, #2745).** A request with a `cursor` reads the order,
`counts`, `groups` and `total` that your own first page computed, plus fresh cells for
its own rows. Page 1 (no `cursor`) always recomputes from current data.

- **Scope:** the snapshot is per user and role, and keyed on every parameter except
  `page_size` and `cursor`. Nobody else's request reads it.
- **Freshness:** a write that broadcasts a board event discards it, so the next page
  recomputes. A change that does not (a write outside the board's event stream) and
  time-based filters such as `Stale` and the `due` presets can lag by up to
  `DIMENSION_MATRIX_CACHE_TTL_SECONDS` (default `120`; `0` turns the cache off).
- **Consistency:** pages can reflect the matched set as of page 1. A card archived or
  deleted since then drops out of the page; `total` can then exceed the rows you
  receive.
- **Unchanged:** response shape and cursor semantics. A failure reading or writing
  the snapshot falls back to a full recompute. A full Valkey outage still fails the
  endpoint's own rate limit closed with a `500`; see
  [If Valkey goes down](../administration/sizing.md#if-valkey-goes-down).

**Response `200 OK`**

```json
{
  "dims": [12, 13],
  "rows": [
    {
      "id": 501,
      "title": "Acme rollout",
      "column": 3,
      "swimlane": 7,
      "assignee": 42,
      "priority": "high",
      "due_date": "2026-12-15",
      "is_blocked": false,
      "column_entered_at": "2026-11-20T09:00:00Z",
      "needs_attention": 1,
      "sitting_days": 8,
      "child_count": null,
      "dimensions": {
        "12": {
          "value": "Pending",
          "resolution": "open",
          "changed_at": "2026-11-20T09:00:00Z",
          "owner_id": 42,
          "target_date": "2026-11-25",
          "needs_attention": true,
          "lane_rule": false,
          "blocks_column_id": 4
        },
        "13": {
          "value": "Approved",
          "resolution": "not_applicable",
          "changed_at": null,
          "owner_id": null,
          "target_date": null,
          "needs_attention": false,
          "lane_rule": true,
          "blocks_column_id": null
        }
      }
    }
  ],
  "counts": {
    "12": {"open": 12, "done": 20, "na": 5, "unset": 3},
    "13": {"open": 4, "done": 30, "na": 6, "unset": 0}
  },
  "groups": [],
  "total": 40,
  "next_cursor": "WzMsMyw..."
}
```

| Field | Meaning |
|---|---|
| `dims` | The field ids the cells and counts cover, in order. |
| `rows[]` | The page of cards |
| `rows[].dimensions[id]` | The card's state on one dimension field |
| `counts[id]` | `open`, `done`, `na`, `unset` over every card that matches the filters, not just the page |
| `groups[]` | Empty with `group=none`. Otherwise every column (or lane) in board order |
| `total` | Cards matching the filters. |
| `next_cursor` | Opaque cursor: send it back as `cursor` for the next page |

**Yes, but:**

- **`rows[]`:**
    - Fields: `id`, `title`, `column`, `swimlane`, `assignee` (a user id or `null`), `priority`, `due_date`, `is_blocked` (a manual block) and `dimensions` (keyed by field id).
    - `column_entered_at` is `null` in a done column or with no recorded visit. `needs_attention` is how many of the board's dimension fields need attention.
    - `sitting_days` is whole days since the most recent dimension change, else since `column_entered_at`; `null` with neither. `child_count` is live children, `null` unless the board's cards can have children.
- **`rows[].dimensions[id]`:**
    - `value` is the card's own choice (`null` when unset; kept under a lane exception). `resolution` is `open`, `not_set`, `done` or `not_applicable`.
    - `changed_at` is when the value last changed (`null` when unknown or unset). `owner_id` and `target_date` come from the [dimension plan](cards.md#dimension-plans-since-13).
    - `needs_attention` is open or not set, and the plan's target date has passed. `lane_rule` means the card's lane marks this dimension not applicable, so `resolution` is `not_applicable`.
    - `blocks_column_id`, when open or not set, is the nearest later column whose [entry requirements](cards.md#entry-requirements-since-13-1923) this cell does not meet in the card's lane, else `null`.
- **`counts[id]`:**
    - It ignores that field's own `seg` filter (so the header can show every segment), but applies every other filter.
    - With `join=or` (*1.3*) the same holds: a card counts in its own segment of that field when it would match with that field's `seg` letting its state through.
- **`groups[]`:**
    - Each has `key` (its id), `total` (matching cards in it) and `not_ready` (matching cards that do not meet a dimension entry requirement of the next column).
    - Column groups add `next_column_id` (`null` for the last column) and, *added in 1.3*, `not_ready_field_ids` (the shown dimensions, in `dims` order, whose entry requirement for the next column a matching card in the group does not meet).
    - Lane groups add `not_applicable_field_ids` (the dimensions the lane marks not applicable).
- **`next_cursor`:**
    - `null` on the last page.
    - A cursor from a request with a different `sort` or `group` is a `400` or reads from a different position.

A swimlane's not-applicable exception wins over the card's value: the cell
reads `not_applicable` with `lane_rule: true` and counts as `na`. A value whose
choice has no mapped resolution, or a choice since removed, is `open`.

**Errors**

| Status | Body | Condition |
|---|---|---|
| `400 Bad Request` | `{"detail": "...", "code": "invalid_query_param"}` | A request the endpoint cannot accept, listed below |
| `401 Unauthorized` | `{"detail": "..."}` | Not authenticated |
| `404 Not Found` | `{"detail": "..."}` | No such board, or no access |
| `429 Too Many Requests` | `{"detail": "Request was throttled. ...", "code": "throttled"}`, `Retry-After` header | Throttle scope `dimension_matrix` |

**Yes, but:**

- **`400 Bad Request`:**
    - A malformed or empty parameter.
    - An unknown `sort`, `group` or resolution.
    - The same field twice in `seg`.
    - A field id that is not a dimension field of this board.
    - `page_size` outside 1 to 200.
    - A `search` with a NUL character.
    - A `cursor` this endpoint did not issue.
- **`429 Too Many Requests`:**
    - The limit is 60 requests per minute per user in production.
    - Cursor pages count too.

**Cost.** A fixed number of queries whatever the page size or card count: the
board and your role, the dimension fields, columns, lanes, lane exceptions,
entry requirements, cards, dimension values and plans (plus one child count
query on a board whose cards can have children). The whole filtered set is
ordered and counted in memory, so the work grows with the board's live cards
times its dimension fields. A cursor page served from a snapshot reads only its own
rows' values and plans.

## Public share endpoint

### `GET /api/share/{token}/`
Returns a read-only board payload identified by its UUID share token. No authentication is required.

**Authentication:** none required (public endpoint).

**Rate limiting:** 120 requests/hour per IP, plus a 240 requests/hour per-token limit as defense in depth against CGNAT/proxy-pool abuse of a single link. Exceeding either returns `429 Too Many Requests`.

**Caching** *(1.3+, #1965)*: the response body is cached for up to 15 seconds (`SHARE_BOARD_CACHE_TTL_SECONDS`; `0` disables it), so a write that does not broadcast a board event, and time-based fields such as `is_stale`, can lag by up to that window. Revocation, rotation, expiry and enabler deactivation are checked on every request, before the cache, and are never delayed. Suited to read-heavy boards that are shared widely.

**Response headers** *(since #3224)*: every response from this endpoint (`200`, `404`, `410`) carries `Cache-Control: no-store`, so a browser or shared proxy does not keep a copy of the board.

**Planned children:** the payload carries no planned field. The share page shows a card's plain `due_date` and never works out Overdue, so a planned child cannot look overdue there.

**Errors:**

- `404 Not Found` if the token is invalid, has been revoked, or does not exist.
    - *(1.2+)* Also when the admin who enabled the link is no longer active or no longer an admin of the board; the link is cleared on that read and does not come back if the account regains admin. This is checked before the expiry, so such a link answers `404` even after its expiry has passed.
    - *(1.2+)* Also when the link has no recorded enabler (enabled before the enabler was recorded, for example under 1.1, or 1.2.0-beta.3 and earlier), with the same response; the link is cleared on that read.
- `410 Gone` if the token's TTL has elapsed (an admin set an expiry at enable time and it has passed). The token is *not* auto-rotated: an admin must disable and re-enable sharing for a fresh link.

    Body: `{"detail": "This share link has expired."}`. Added in 1.1.

**Response**
```json
{
  "uid": "a1b2c3d4e5f60001",
  "name": "Sales Pipeline",
  "columns": [
    {
      "id": 1,
      "uid": "c0l0abc123456701",
      "name": "Backlog",
      "position": 0,
      "color": "#64748B",
      "wip_limit": null,
      "weight_limit": null,
      "allow_card_creation": true,
      "is_done": false
    }
  ],
  "swimlanes": [
    { "id": 1, "uid": "sw1mabcdef123401", "name": "Acme Corp", "position": 0, "color": "#3B82F6", "is_collapsed": false, "created_at": "2026-03-01T10:00:00Z" }
  ],
  "cards": [
    {
      "uid": "crd0abc123456701",
      "column": 1,
      "swimlane": 1,
      "title": "Fix login bug",
      "priority": "high",
      "assignee": { "display_name": "Alice" },
      "labels": [{ "id": 3, "name": "Bug", "color": "#EF4444" }],
      "due_date": "2026-04-01",
      "weight": 2,
      "position": 0,
      "last_moved_at": "2026-03-25T14:30:00Z",
      "checklist_total": 3,
      "checklist_done": 1,
      "is_stale": false,
      "blocker_count": 1
    }
  ],
  "labels": [
    { "id": 3, "name": "Bug", "color": "#EF4444" }
  ],
  "card_sections": { "priority": true, "due_date": true, "weight": false, "checklist": true, "child_cards": false, "relations": true, "pull_requests": true, "dimensions": true },
  "computed_values": [
    {
      "uid": "3a9f1c2d7e4b8a05",
      "label": "Seats total",
      "aggregate": "sum",
      "number_format": { "number_prefix": "$", "number_suffix": "", "number_decimals": 0 },
      "lanes": [
        { "swimlane_id": 12, "value": 450, "cards": 3, "without_number": 0 }
      ]
    }
  ]
}
```

Response fields:

| Field | Type | Description |
|---|---|---|
| `uid` | string | Board stable 16-char hex UID |
| `name` | string | Board name |
| `columns` | array | Column objects; includes `is_done` flag (see Columns section) |
| `swimlanes` | array | Swimlane objects; `contact_email`, `notes`, and `custom_field_values` (since 1.2) are never included — a structural omission, not an `is_admin_only` filter, since the visitor is unauthenticated |
| `cards` | array | Active (non-archived) card objects |
| `labels` | array | Label objects |
| `card_sections` | object | The board's [card section switches](#card-sections-since-13), all eight keys, read-only *(1.3+)* |
| `computed_values` | array | The [computed values](#computed-values-since-13) an admin opted in with `show_on_share_link`, in definition position order; `[]` when none are |

**Yes, but:**

- **`computed_values`, entries:** each has `uid` (string), `label` (string), `aggregate` (`"sum"`, `"average"`, `"min"`, `"max"` or `"count"`), `number_format` and `lanes`.
- **`computed_values`, `number_format`:** `{number_prefix, number_suffix, number_decimals}`, with `number_decimals` an integer or `null`; `null` for a count of cards.
- **`computed_values`, `lanes`:** one `{swimlane_id, value, cards, without_number}` per swimlane (`value` is a number or `null`). Every value counts the whole lane: the endpoint takes no filter or query parameter.
- **`computed_values`, excluded:** Summary widgets never appear, and the entries carry no `groups`, field names or ids. The field is additive and stable under the 1.0+ rules.
- **`columns`:** `policy` (since 1.3) is never included, a structural omission, as for swimlane contact details.
- **`card_sections`:**
    - The share page hides a section that is off (the priority stripe, the due date, the checklist count, the weight).
    - Display only: the cards still carry every stored value.

Public card objects use `uid` as the identifier and carry no database `id`. `assignee` holds `display_name` only (email, username, and avatar are omitted), or `null` for an unassigned card. Comments and checklist item text are excluded; only the `checklist_total` and `checklist_done` counts appear.

**`is_stale`** follows the same rule as on the authenticated card (see [Cards](cards.md)): `true` when the card has been in its current column longer than that column's effective stale threshold.

- *(1.3+)* The threshold is `effective_staleness_threshold_days`: the column's own days or the board's `staleness_threshold_days`; never for a never-stale column.
- Age counts from when the card entered its current column, or from its release for a card released from planned if that is later. Swimlane moves, sub-column moves and reorders do not reset it; leaving and re-entering a column does. A card with no history counts from its creation.
- Before 1.3 it counted from the last move of any kind, so `is_stale` and stale counts can rise after the upgrade.
- A Done-column card is judged on its last move against the board's `staleness_threshold_days`, so it can be `true`; clients decide display. The stale-card notification digest, by contrast, skips Done-column cards.

`gates_passed` (since 1.3, #1102) is the card's sub-column index in a gated stage, read-only, matching the `sub_columns` the public column objects carry.

`blocker_count` (since 1.2) is the number of active cards blocking this one — see [Card relations](cards.md#relations-since-12). The count is included, but the relation list is not: relations are same-board only, so every blocker is a card this payload already carries, whereas the relation rows themselves carry the creating user and a timestamp that this payload deliberately excludes.

## Color values

> **Changed in 1.3**

`color` on columns, swimlanes, board labels, and [group labels](groups.md) is stored as text of up to 7 characters. Since 1.3 every write checks it:

- `#RRGGBB` is accepted as sent. The server does not change its case.
- `#RGB` is accepted and stored expanded, digit by digit: `#abc` is stored as `#aabbcc`.
- Anything else (`red`, `#12345`, `#GGGGGG`, an empty string) returns `400 Bad Request` with the error under `color`.
- A value equal to the one already stored is accepted unchanged. Rows saved before 1.3 can hold a non-hex color, and clients resend the current color when they rename a row; those edits keep working. Changing such a row to a different non-hex value is `400`.
- Responses are unchanged: no `pattern` is published for `color`, because existing rows may not match it.
- [JSON board import](#post-apiv1boardsimport) does not fail on a non-hex color. It stores the default for that field (`#6B7280` for a column, `#3B82F6` for a swimlane, `#EAB308` for a label), expands `#RGB`, and counts each replacement in `import_summary.skipped.colors`. A color longer than 7 characters is still `400`.
- Board templates and Trello imports apply the same rule and fall back to the default.
- The Django admin forms for columns, swimlanes, and labels (superuser-only) apply the same rule: a non-hex color is refused with a field error, and an unchanged legacy value still saves.

### Children setting blockers (since 1.3)

`GET /api/v1/boards/{id}/children-setting-blockers/` — what stands in the way of changing `cards_can_have_children`, for the Board settings Rules page (#2208). **Minimum role:** board admin (or site admin); a member gets `403`, a user who cannot open the board `404`.

```json
{
  "child_cards": 4,
  "parent_cards": 0,
  "default_of": [
    {"hidden": false, "id": 12, "name": "Pipeline", "can_change": true},
    {"hidden": true}
  ]
}
```

- `child_cards`: cards on this board that are children of cards on another board. Turning the setting **on** is refused while this is above 0.
- `parent_cards`: cards on this board that have children (archived children count).
    - Since 1.3 turning the setting **off** is not refused while this is above 0: these cards become leftover parents. Each keeps its children, its `children_rollup` and the right to get more children (Add child, Link existing), while no other card on the board can get children.

        A leftover parent stops being one when its last child link is removed. The web app asks first with a confirm that quotes this count.

- `default_of`: the boards whose `default_child_board` is this board. Turning the setting **on** is refused while it is not empty. A board you cannot open is `{"hidden": true}`, with no id or name; `can_change` is true when you administer that board.

### Default child board options (since 1.3)

`GET /api/v1/boards/{board_id}/swimlanes/{id}/default-team-access/`: default team members who can't be assigned on a child board this lane feeds (#2211, since 1.3), for the Edit Swimlane warning. **Minimum role:** admin (`403` below it; `404` without access to the board). Read-only.

```json
{"members": [{"id": 12, "boards": [{"id": 7, "name": "Delivery"}], "hidden_count": 0}]}
```

The child boards are the boards this lane's parent cards already have children on, plus the board's `default_child_board`. One entry per team member who can't be assigned on at least one of them; members with access everywhere are omitted, as are members no longer listed as non-viewers on this lane's board (they are never pre-assigned). `boards` names only boards you can open; the others are counted in `hidden_count`.

`GET /api/v1/boards/{id}/default-child-board-options/` — the boards you may pick as this board's `default_child_board`, for the Board settings Rules select (#2208). **Minimum role:** board admin (or site admin); a member gets `403`, a user who cannot open the board `404`.

```json
{"boards": [{"id": 7, "name": "Delivery"}], "boards_total": 1,
 "unavailable": [{"id": 12, "name": "Backlog", "reason": "no_swimlane"}],
 "unavailable_total": 1}
```

Only boards where you are admin, whose cards cannot have children, that have a swimlane, and whose first column allows card creation are listed: the same rule the `PATCH` applies, so the select never offers a board the write would refuse.

- **Cap:** at most **100** boards are listed, by name (`CHILD_BOARD_OPTIONS_LIMIT`, since 1.3); `boards_total` counts every qualifying board.
- **`unavailable`** (since 1.3): lists the boards you administer whose cards cannot have children but that cannot be a default child board yet, as `{"id", "name", "reason"}`, by name, at most 100.
- **`reason`:** `no_column` (no columns), `no_swimlane` (no swimlanes) or `first_column_closed` (its first column does not allow card creation).
- **`unavailable_total`** (since 1.3): counts every such board; when it is greater than the length of `unavailable` the list was cut.
- **Never listed:** boards whose cards can have children, and this board itself.
- **Current value:** this board's current `default_child_board`, when it qualifies for you, is always listed: past the first 100 it takes the last slot.

The read costs the same number of queries however many boards qualify (pinned in `boards/tests/test_query_counts.py`).

### Delete impact (since 1.3)

`GET /api/v1/boards/{id}/delete-impact/` — what deleting this board does to [parent/child card links](cards.md#parent-and-children-since-13) on other boards, for the delete confirm (#2208). **Minimum role:** the delete's own gate, the board owner or a user with access to all content (`can_access_all_content`); anyone else gets `403` (or `404` without access).

```json
{"child_cards": 14, "parent_boards": [{"id": 3, "name": "Pipeline"}], "hidden_parent_boards": false, "parent_cards": 0}
```

- `child_cards`: this board's cards that are children of cards on other boards. Their parents lose them, and each parent records one `children_removed_board_deleted` history row whose `to_value` is how many it lost.
- `parent_boards`: the boards those parents are on that you can open, by name. `hidden_parent_boards` is true when some are on boards you cannot open; those are never named or counted per board.
- `parent_cards`: this board's cards that have children on other boards. The children stay as ordinary cards and record `parent_removed_board_deleted`.

Deleting a board also clears `default_child_board` on every board that named it, and each of those boards gets a `board.updated` event.


## `always_show_column_rules` (since 1.3, #3174)

Boolean, default `false`. The board lock for column rules: when `true`, everyone on the board sees each column's rules (its entry requirements and stale threshold) all the time. When `false`, each person's own [`show_column_rules`](authentication.md#get-apiv1authme) decides, and a person who has not chosen sees a column's rules when a card is headed into it.

- Only board admins can change it, through `PATCH /api/v1/boards/{id}/` (or `POST /api/v1/boards/` when creating); members, collaborators and viewers get `403`.
- Display only: it changes no rule, and column rules are in every role's payload whatever it says.
- It is on `GET /boards/{id}/` and `/full/`, and on the `board.updated` event, so members pick up a change live.
- Every change is recorded as a [board setting change](#allow_assignee_override-since-13-1923).
- Carried by JSON export and import. Not on the public share payload.

## `allow_assignee_override` (since 1.3, #1923)

Boolean, default `false`. When `true`, a card's assignee (role `member`) may move it past a Block WIP or weight limit with `?force=true` and a required `override_reason`, unless they assigned the card to themselves.

Only board admins can change it. Not on the public share payload.

Every change to these settings is recorded in `BoardSettingChange` (actor, setting, old and new value), which is not pruned with the change feed:

- `allow_assignee_override`, `enforce_wip_limits`, `enforce_wip_hard`, `enforce_weight_limits`;
- `always_show_column_rules` (since 1.3);
- a swimlane's `limit_enforcement`;
- `commitment_column_uid` (since 1.3);
- (since 1.3) each [card section](#card-sections-since-13) switch, as `card_sections.<key>`.

**Column configuration changes** *(since 1.3)* are recorded there too, as `column:<column uid>:is_done`, `:policy`, `:entry_requirements` and `:stage` (value formats in [the data model](../architecture/data-model.md#boardsettingchange-13)).

- Lane exceptions are part of a column's stage, and the deletes that cascade into a column write its rows too: a dimension field, a field set or a swimlane (through the API or the Django admin).
- Editing a column's lane exceptions also writes a `:stage` row for every other column that tracks an affected field.
- [`setting-changes`](#get-apiv1boardsidsetting-changes) does not return these rows.

**Imports:** a board created by JSON import (which a duplicate also uses) starts with one row per audited setting the file set, including each swimlane's `limit_enforcement`, attributed to the importer (not labeled as an import or a duplicate), with the model default as the old value. Rows record the board's final state, after an import has turned Dimensions back on.

**Commitment column:** deleting it, marking it done, or (in the Django admin) moving it to another board writes a `commitment_column_uid` row on the board it leaves, from the old uid to an empty string, because the stored uid then reads as unset.

- A column that is already done has already written that row, so deleting it or moving it later writes no second one.
- The Django admin writes the same rows.
- Setting `is_done` back to `false` makes the stored uid read as set again. That writes a `column:<uid>:is_done` row *(since 1.3)*, not a `commitment_column_uid` row, so the log shows the restoration as the column's own change.

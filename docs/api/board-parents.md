# Parent boards and children view

Read parent boards, flows, attention counts and the children view, and check the settings that link boards together.

**Why it matters:** parent and child links cross boards, so changing or deleting one board can affect another.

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
- Ids only. Board names come from [`GET /api/v1/boards/`](board-crud.md#get-apiv1boards).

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
    - The same rule as the `stale` count in [`health_computed_counts`](board-crud.md#get-apiv1boardsid) and as a card's `is_stale` outside done columns.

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

<a id="children-mode-since-13"></a>

## Children view (since 1.3)

### `GET /api/v1/boards/{id}/children-view/`

Since 1.3 (#2370); follows the 1.0+ compatibility rules from 1.3 GA (it may
change before GA). All work in progress on a board whose cards can have
children, by lane and parent, computed for you. It backs the Board tab's
Children view.

Any role on the board; `404` without access. A board whose
cards cannot have children answers `400` with `code: "children_not_enabled"`.
Not available on [share links](board-members.md#public-share-endpoint), which carry none of
this.

*(1.3+)* Children view refreshes over the socket for most edits. Re-read this endpoint on either of these events:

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
                                "entry_enforcement": "block",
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
- **`lanes[]`, planned:** `planned` (children planned for a later parent column) is a bucket of its own, so `total` is `done + doing + todo + blocked + planned` and `planned` is never in `in_progress`. `planned_only` counts, of `folded`, parents with nothing in progress and at least one planned child.
- **`lanes[]`, `last_moved_at`:** the most recent move of any child you can open under the lane, `null` when none; a hidden child's move never changes it.
- **`rows[].children[]`, fields:** `id`, `title`, `column_id`, `swimlane_id`, `position`, `state` (`todo`, `doing`, `blocked` or `done`), `assignee` (or `null`), `blocked`.
- **`rows[].children[]`, block fields:** `blocked_at` (the manual block's start, else `null`), `blocked_reason` (since 1.3: the manual block's reason; `null` without a manual block, or when it has no reason; a block by relation has none), `blocked_until` (since 1.3: the manual block's waiting date, else `null`).
- **`rows[].children[]`, `planned`:** planned for a later parent column; never `true` for a done or blocked child, which beat planned. `state` is still the column state, `todo` or `doing`.
- **`rows[]`:**
    - Fields: `id`, `title`, `swimlane_id`, `column_id`, `column_name` (the parent's own), `assignee` (or `null`), `rollup` (the card's `children_rollup` shape), `child_board_id` and `children[]`.
    - `in_progress` is `null` on a locked row. `planned` counts planned children, never in `in_progress`, and is `null` on a locked row. `child_board_id` is `null` on a locked row.
    - `folded` is always `false` on a locked row. `planned_only` means nothing in progress and at least one planned child, so also `folded`; it is always `false` on a locked row.
- **`child_boards[]`:**
    - Each has `id`, `name`, `role` (your role there: `admin`, `member`, `collaborator`, `viewer` or `site_admin`), `enforce_wip_limits`, `enforce_wip_hard`, `columns[]` and `entry_requirement_fields`.
    - `columns[]` is `id`, `name`, `color`, `wip_limit` or `null`, `is_done`, `card_count`. Since 1.3 also `entry_requirements`, the board read's column shape (`uid`, `field_uid`, `field_set_uid`, `operator`, `operand`, `position`), `entry_enforcement` (`warn`, `block`, `hard`, or `null` when those requirements are turned off: still listed, never checked), and `effective_staleness_threshold_days`, an integer or `null` for never stale or a done column, as on the board read.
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

## Children setting blockers (since 1.3)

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

## Default team access warning (since 1.3)

`GET /api/v1/boards/{board_id}/swimlanes/{id}/default-team-access/`: default team members who can't be assigned on a child board this lane feeds (#2211, since 1.3), for the Edit Swimlane warning. **Minimum role:** admin (`403` below it; `404` without access to the board). Read-only.

```json
{"members": [{"id": 12, "boards": [{"id": 7, "name": "Delivery"}], "hidden_count": 0}]}
```

The child boards are the boards this lane's parent cards already have children on, plus the board's `default_child_board`. One entry per team member who can't be assigned on at least one of them; members with access everywhere are omitted, as are members no longer listed as non-viewers on this lane's board (they are never pre-assigned). `boards` names only boards you can open; the others are counted in `hidden_count`.

## Default child board options (since 1.3)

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

## Delete impact (since 1.3)

`GET /api/v1/boards/{id}/delete-impact/` — what deleting this board does to [parent/child card links](cards.md#parent-and-children-since-13) on other boards, for the delete confirm (#2208). **Minimum role:** the delete's own gate, the board owner or a user with access to all content (`can_access_all_content`); anyone else gets `403` (or `404` without access).

```json
{"child_cards": 14, "parent_boards": [{"id": 3, "name": "Pipeline"}], "hidden_parent_boards": false, "parent_cards": 0}
```

- `child_cards`: this board's cards that are children of cards on other boards. Their parents lose them, and each parent records one `children_removed_board_deleted` history row whose `to_value` is how many it lost.
- `parent_boards`: the boards those parents are on that you can open, by name. `hidden_parent_boards` is true when some are on boards you cannot open; those are never named or counted per board.
- `parent_cards`: this board's cards that have children on other boards. The children stay as ordinary cards and record `parent_removed_board_deleted`.

Deleting a board also clears `default_child_board` on every board that named it, and each of those boards gets a `board.updated` event.

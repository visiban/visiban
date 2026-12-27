# Card relations, parents, and children

Connect cards on one board that block or relate to each other, and break a card down into child cards on another board.

## Relations (since 1.2)

Typed links between two cards **on the same board**. The board stores one
canonical direction per relation and derives the inverse at read time, so
"A blocks B" and "B is blocked by A" are the same row read from two ends —
they cannot drift apart.

Relation types:

| `relation_type` | Meaning | Symmetric |
|---|---|---|
| `blocks` | The card this row was created from blocks the other card | no |
| `relates_to` | The two cards are associated, with no ordering implied | yes |

`relates_to` is stored in a canonical order (lower card id first), so adding
the same pair from either end is the same relation and the second attempt is
rejected as a duplicate.

Cross-board relations are not supported. A `to_card` on another board is
rejected with `400` and the response discloses nothing about that card.

### `GET /api/v1/boards/{board_id}/cards/{id}/relations/`

List this card's relations, each resolved to **this card's** point of view.
Any board role may read.

Ordered: `blocked_by` first, then `blocks`, then `relates_to`; oldest first
within each group.

**Response**

```json
[
  {
    "id": 42,
    "relation_type": "blocks",
    "direction": "blocked_by",
    "card": {
      "id": 88,
      "uid": "9f2c1a7b3d4e5f60",
      "title": "Provision the staging cluster",
      "column": 2,
      "archived": false
    },
    "created_at": "2026-09-15T11:02:31Z"
  }
]
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Relation PK — pass to the delete endpoint |
| `relation_type` | string (enum) | `blocks` or `relates_to` — the **stored** type, identical from both ends of the relation |
| `direction` | string (enum) | `blocks`, `blocked_by`, or `relates_to` — the type as read from the card in the URL |
| `card` | object | The card at the other end — `{ id, uid, title, column, archived }` |
| `created_at` | string | ISO 8601 timestamp of when the relation was created |

!!! warning "Read `direction`, not `relation_type`"
    `relation_type` is the stored type and does not change with the viewer. From
    the blocked card's side a row reads `relation_type: "blocks"` with
    `direction: "blocked_by"`; a client that reads `relation_type` alone gets
    the wrong sentence. Always render from `direction`.

    Since 1.3 both
    fields are published as enums in the OpenAPI schema (`RelationTypeEnum`,
    `DirectionEnum`); the wire values have not changed.

`card.archived` is `true` when the linked card has been archived. Such a
relation is still listed so it can be found and removed, but an archived
blocker does **not** count toward `blocker_count`.

### `POST /api/v1/boards/{board_id}/cards/{id}/relations/`

Link this card to another card on the same board. **Minimum role: Member.**

Returns `404 Not Found` if the card in the URL was deleted concurrently, or is archived (*since 1.3*); nothing is saved. A relation can be removed from an archived card.

One tier stricter than the checklist and comment endpoints, which admit
collaborators: a relation changes how a *different* card reads for everyone on
the board, and collaborators have read-only access to card state.

**Request** `{ "to_card": 88, "direction": "blocked_by" }`

| Field | Type | Description |
|---|---|---|
| `to_card` | integer | PK of the card at the other end, on this board and not archived |
| `direction` | string | `blocks`, `blocked_by`, or `relates_to` — stated from the point of view of the card in the URL. |

The request names a **direction**, not a storage layout: `blocked_by` records
"the other card blocks this one", so a client never needs to know which end is
stored as `from_card`.

Returns `201` with the same object shape as the list endpoint, resolved to the
card in the URL.

**Rejected with `400`.** The body is `{"code": "<code>", "detail": "<message>"}`
— both plain strings, the same shape as `feature_disabled` and
`export_restricted` — so a client branches on `body.code === "<code>"` rather
than string-matching the message. (1.2.0-beta.1 returned both values as
single-item lists; that was normalized before 1.2.0.)

| `code` | Condition |
|---|---|
| `self_relation` | `to_card` is the card in the URL (also enforced by a database check constraint) |
| `cross_board` | `to_card` is on another board, or does not exist — deliberately the same answer either way, so the endpoint cannot be used to probe for cards on boards the caller cannot see |
| `archived_card` | `to_card` is archived |
| `relation_exists` | The same relation already exists, including the same fact stated from the other end |
| `relation_cycle` | `to_card` already blocks this card — two cards cannot block each other |

An unknown `direction` is rejected as an ordinary field error on `direction`.

Cycles longer than two hops (A → B → C → A) are **not** detected and are
permitted.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/relations/{relation_id}/`

Remove a relation. **Minimum role: Member.** Returns `204`.

The relation must involve the card in the URL at one end or the other; a
relation between two unrelated cards returns `404`. Either end may delete —
both cards display the relation, so the permission to unlink is the same from
both sides. There is no per-creator restriction: a member can already edit both
endpoint cards, so `created_by` is recorded for attribution, not authorization.

### `GET /api/v1/boards/{id}/relations/` (since 1.3)

List every relation between two live cards of this board, in one call. Any
board role may read. [Relations view](../features/card-relations.md#relations-view) is drawn from it.

```json
{
  "results": [
    { "id": 42, "relation_type": "blocks", "from_card": 88, "to_card": 91 }
  ],
  "total": 1,
  "truncated": false
}
```

| Field | Type | Description |
|---|---|---|
| `results[].id` | integer | Relation PK |
| `results[].relation_type` | string (enum) | `blocks` or `relates_to` |
| `results[].from_card` | integer | Card PK. For `blocks`, the card that blocks |
| `results[].to_card` | integer | Card PK. For `blocks`, the blocked card |
| `total` | integer | How many relations match, also past the limit |
| `truncated` | boolean | `true` when `results` holds fewer rows than `total` |

- **Direction.** For `relates_to`, which card is `from_card` is storage order
  and means nothing.
- **Order.** `blocks` rows first, then `relates_to`; newest first within each.
- **Limit.** At most 500 rows. There is no query parameter for it, and the
  number may rise in a later release, so read `truncated` rather than counting
  rows.
- **Archived cards.** A relation with an archived card at either end is left
  out, the same rule as `blocker_count`. The per-card list above still shows it.
- **Cards.** Rows carry ids only. Read titles and columns from
  [`GET /api/v1/boards/{id}/full/`](board-crud.md#get-apiv1boardsidfull).

A board that does not exist and one you cannot open both answer `404`. Share
links and MCP do not carry this list.

### Real-time

Adding or removing a relation also writes a `relation_added` or `relation_removed` [history](card-history.md#history) entry on each of the two cards (since 1.3), and publishes **two** `card.updated` events on the
board channel — one per card at each end — because both cards' relation lists,
and the blocked card's `blocker_count`, change together. Each event carries a
complete card payload. See [WebSockets](websockets.md).

---

## Parent and children (since 1.3)

A card on a board whose cards can have children (`cards_can_have_children`,
see [Boards](boards.md)) can be the **parent** of cards on another board, its
**children**. Relations stay same-board; this link is the cross-board
one. The rules:

- **Two tiers.** The parent is on a board with `cards_can_have_children: true`,
  the child on a board with `false`. A child is never a parent.
- **One parent per child, one child board per parent.** All of a parent's
  children are on one board, and a parent has at most 100 children.
- **Roles.** Linking needs `member` or higher on **both** boards. Either end
  may unlink with `member` or higher on its own board; the child's side does
  not need to be able to open the parent.
- **No oracle.** A `parent_id` that does not exist and one on a board you
  cannot open both answer the same `404`.
- **Moves.** A card moved to another board in the Django admin loses its links.
  Deleting either card deletes the link.
- Links are not exported or imported with a single board; a [group export](groups.md#group-export)
  is the exception and carries the links between the boards it holds. The
  [public share link](boards.md) shows none of this.
- **Rate limit.** The four link writes below (link, Add child, child-side
  unlink, parent-side unlink) share a per-user limit, the `card_link_write` throttle
  scope (default 300 per hour, `CARD_LINK_THROTTLE_WRITE_RATE`), on top of the
  general per-user API limit. Over it, a write gets `429 Too Many Requests`
  with a `Retry-After` header and changes nothing. Reading children does not
  count against it.

### `POST /api/v1/boards/{board_id}/cards/{id}/parent/`

Link this card (the child) to a parent. Body: `{"parent_id": <int>}`.
`201` returns `{"parent_id", "child_id"}`.

Returns `404 Not Found` if this card is archived; nothing is saved.

Refusals are `400` with a `code`:

| `code` | Meaning |
|---|---|
| `link_not_allowed` | That parent may not get children, or this card cannot take that parent |
| `self_link` | `parent_id` is this card |
| `link_exists` | Already linked to that parent |
| `already_has_parent` | This card has another parent; unlink it first |
| `children_on_other_board` | That parent's children are on another board |
| `children_limit` | That parent has 100 children |
| `parent_archived` | That parent is archived: restore it first |
| `child_is_parent` / `parent_is_child` | Would make a third tier: this card has children of its own (for example a leftover parent), or the parent is itself a child |

**Yes, but:**

- **`link_not_allowed`, the parent:** returned when its board is not a parent board and the card is not a leftover parent (a card that still has children on a board whose setting was turned off).
- **`link_not_allowed`, this card:** also returned when this card's board is a parent board, or the parent is on this card's own board.
- **`link_not_allowed`, Undo:** a card that was linked to that parent and then unlinked may be linked back (Undo).
- **`parent_archived`, order:** it is checked after `link_exists`, so re-saving a link the card already has still answers `link_exists`. Archiving or restoring a parent never removes its existing links.
- **`parent_archived`:** one exception: a card that was linked to that parent and then unlinked may be linked back while it is archived, so an unlink can be undone. A card never linked to it is refused.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/parent/`

Remove this card's parent link. `204`, or `404` when it has none. Allowed on an archived card.

The server remembers the pair for the Undo exception under `parent_archived`
above. That record has no API, export or event of its own; linking the pair again
clears it, and deleting either card removes it.

The Board tab's Children view reads every parent's rollup and children on a board at once through [`GET /boards/{id}/children-view/`](boards.md#children-mode-since-13).

### `GET /api/v1/boards/{board_id}/cards/{id}/children/`

This parent's children, computed for you. Any role on the parent's board.
Query: `offset` (pages of 50).

```json
{"count": 2, "visible": true, "offset": 0, "limit": 50,
 "results": [{"id": 51, "title": "Pen-test scoping call", "board_id": 7,
              "column_id": 30, "column_name": "Doing", "swimlane_id": 12,
              "swimlane_name": "General", "archived": false,
              "position": 3, "assignee": null, "blocked": true,
              "blocked_at": "2026-11-14T09:00:00+00:00"}],
 "board": {"id": 7, "name": "Delivery", "role": "member",
           "columns": [{"id": 30, "name": "Doing", "color": "#3B82F6",
                        "wip_limit": 5, "is_done": false, "card_count": 4,
                        "effective_staleness_threshold_days": 14,
                        "entry_enforcement": "block",
                        "entry_requirements": [{"uid": "er_8f2c", "field_uid": "fd_41ab",
                                                "field_set_uid": null, "operator": "filled",
                                                "operand": null, "position": 0}]}],
           "entry_requirement_fields": [{"uid": "fd_41ab", "name": "Design link"}]}}
```

When you cannot open the child board, `visible` is `false`, `results` is empty
and only `count` is given: no title, board, column or id, and no `board` key.

Each row also carries:

- `position`.
- `assignee` (or `null`).
- `blocked`: a manual block or an active same-board blocking relation, the card face's predicate.
- `blocked_at`: the manual block's start, else `null`.
- `blocked_until`: its waiting date, else `null`.

On a visible read with children, `board` describes the child board for the
Children tab. Its `role` is **your** role there (it alone decides whether you
may move a child), and each column's `card_count` counts the whole column,
not just this parent's children. A parent with no children has no `board`.

*Also:* each row carries the child board's card face: `priority`, `due_date` (or `null`) and `labels` (`[{id, name, color}]`).

`board` carries that board's WIP mode, `enforce_wip_limits` and `enforce_wip_hard`, so a client can disable exactly the moves the move endpoint would refuse you. It also carries `allow_assignee_override`, with each row's `assigned_by`, the user id that assigned it or `null`. None of this is sent when `visible` is `false`.

Each row also carries `planned` (boolean): `true` while
the child is planned for a later parent column and not yet released, so its
`due_date` is inactive and it is neither Overdue nor Due soon. It is the
child's own state, the same value as the card read's `planned`; the Needed
column is not sent here. Like the other row fields, it is not sent when
`visible` is `false`.

*Since 1.3:* `board` and its columns carry what the Children Move
dialog's per-column rules line ("Needs Design link · WIP limit 5 · Stale after
14 days") needs. All four additions are optional and read-only, and, like the
rest of `board`, are sent only on the visible branch (you hold a role on the
child board).

| Field | Type | Description |
|---|---|---|
| `board.columns[].entry_requirements` | array | The column's entry requirements |
| `board.columns[].entry_enforcement` | string / null | `warn`, `block` or `hard`; `null` when the requirements are off |
| `board.columns[].effective_staleness_threshold_days` | integer / null | Days a card may sit in this column before it is stale |
| `board.entry_requirement_fields` | array | `[{uid, name}]` |

**Yes, but:**

- **`board.columns[].entry_requirements`:** the same shape as the column's `entry_requirements` on the board read: `uid`, `field_uid`, `field_set_uid`, `operator`, `operand`, `position`. Empty when the column has none.
- **`board.columns[].entry_enforcement`:** the same value as on the board read. `null` means the column checks nothing, even when `entry_requirements` lists some: a column whose requirements are turned off keeps them saved.
- **`board.columns[].effective_staleness_threshold_days`:** the column's own days, else the board's. It means the same as on the board read; `null` means never stale, or a done column.
- **`board.entry_requirement_fields`:** only the custom fields those requirements name, so a client can print "Needs Design link" without a second read.

### `POST /api/v1/boards/{board_id}/cards/{id}/children/`

**Add child**: create a new card on another board and link it under
this card, in one request and one transaction. Body:
`{"board_id": <int>, "title": "<text>", "apply_default_team": <bool, optional>, "expected_assignee_id": <int or null, optional>, "needed_at_column": <int or null, optional>, "due_date": "<YYYY-MM-DD> or null, optional"}`. The card goes in that board's first
column (which must allow card creation) and first lane, and that cell's WIP
and weight limits apply as for any create.

`201` returns the new card, as
`POST .../cards/` does.

- **Roles:** `member` or higher on both boards. A viewer or collaborator on
  this card's board gets `403` before the body is read.
- **Target:** a `board_id` that does not exist, one you cannot open, one where
  you are below `member`, one whose cards can have children, one with no
  swimlane or no column, one whose first column does not allow card creation, and this card's own board all answer the
  same `404`.
- **Rules:** the same `400` codes as linking (`link_not_allowed`,
  `parent_is_child`, `parent_archived`, `children_on_other_board`, `children_limit`), decided
  under the same locks.

    An archived parent always refuses Add child: the exception for a previously
    unlinked card never applies to a new one. A parent's children always stay on
    one board, so once it has a child, Add child only accepts that board.

    A blank or missing `title` is `400` (keyed `title`). Nothing is created when
    it is refused.
- **Default team**: the child is assigned the first member,
  in team order, of the [default team](boards.md) of the lane this card is in.
    - That member must be active, still a listed non-viewer member of this card's board, and
      assignable on the target board. The target board's own lanes are not consulted.
    - Nobody qualifying leaves the child unassigned.
    - `"apply_default_team": false` skips this; a non-boolean value is `400`
      (keyed `apply_default_team`). The default is `true`.
    - The pre-assigned member gets the usual `assigned` notification once, under
      the same rules as `notify_assignee` on `POST .../cards/`.
- **Expected assignee**: `expected_assignee_id` is the
  person the client showed as pre-assigned (the target board's
  `default_assignee_id` from `child-board-options`), or `null` when it showed
  nobody.

    When it is sent, the default team's pick is applied only if it is still that
    person; otherwise the child is created unassigned, never assigned to someone
    else. Omitted, the current pick is applied. Anything other than an integer or
    `null` is `400` (keyed `expected_assignee_id`).
- **Limits:** a hard WIP or weight limit on the target cell answers `409`
  (`wip_hard_blocked`, `wip_limit_exceeded`, `weight_limit_exceeded`, and the
  `swimlane_*` forms), with the same body as `POST .../cards/`.
- **Events:** `card.created` on the child's board, plus the same ids-only
  `card.children_changed` and `card.parent_changed` pings as a link.

### `GET /api/v1/boards/{board_id}/cards/{id}/extensions/`

**Experimental**: the shape may change before it is declared stable
(planned once the first real extension ships). To edit a section, see
[`PATCH .../extensions/{ext_id}/`](#patch-apiv1boardsboard_idcardsidextensionsext_id).

These are the card-detail extension sections for this card: records an in-process extension
registered in `CARD_DETAIL_EXTENSIONS` attaches to the card, rendered in the
card's Card tab. See [Card-detail extensions](../development/card-detail-extensions.md).

**Minimum role:** any role on this card's board. Each extension declares its own
`min_role` (missing or invalid means `admin`); one above your role is never
called.

`404` without access to the board, or when the card is not on it (one
body for both).

Always `200` otherwise, with `{"sections": []}` when nothing is
registered or visible to you.

```json
{"sections": [
  {"id": "contracts", "title": "Contract", "group": "about",
   "fields": [
     {"key": "value", "label": "Value", "type": "number", "value": 12000, "display": "$12,000"},
     {"key": "stage", "label": "Stage", "type": "choice", "value": "Signed", "choices": ["Draft", "Signed"], "editable": true},
     {"key": "renews", "label": "Renews", "type": "date", "value": "2027-03-01"},
     {"key": "owner", "label": "Owner", "type": "text", "value": null}
   ]}
]}
```

| Key | Rule |
|---|---|
| `sections` | At most 10; one per extension, in registration order. |
| `id` | The extension's id (`^[a-z][a-z0-9_-]{0,63}$`), stamped by the server. |
| `title` | 1 to 120 characters. |
| `group` | Always sent: the Card-tab section the record renders in, `about`, `progress` or `connected` |
| `fields` | 1 to 30, unique `key` (`^[a-z][a-z0-9_]{0,63}$`). |
| `label` | 1 to 80 characters. |
| `type` | `text` (string, at most 500 characters), `number` (finite), `date` (`YYYY-MM-DD`) or `choice` (one of `choices`, at most 50 of at most 80 characters). |
| `value` | Typed as above, or `null` (not set). |
| `display` | Optional preformatted read string, at most 200 characters, shown instead of `value`. |
| `editable` | *(#2452)* `true` when you may edit this field on this card; otherwise the key is omitted, never `false`. |

Limits and exceptions:

- **`group`:** it is the extension's optional `group` attribute, `about` when it declares none. An extension with any other value is left out. A client that meets an unknown value drops that section.
- **`editable`:** it depends on you and on the card, so do not cache it across users. A field is never editable on an archived card, or when its value is a text with a line break or a tab, or an integer beyond 2^53 - 1.

**Watch out:** Values, labels and titles are plain text: clients must not render them as HTML.
The server drops a section that breaks any rule whole (it is never truncated),
and an extension that raises is left out while the others still render. Never
on the card payload, `/full/`, the card list, MCP, export or the public share.

### `PATCH /api/v1/boards/{board_id}/cards/{id}/extensions/{ext_id}/`

*Since 1.3 (#2452).* **Experimental**, like the read above. Edits one section's fields.

**Minimum role:** the extension's own `edit_min_role`, never below `member` and
never below its `min_role`. As for the card itself, a `member` may edit only on a card they
created; a moderator, `admin` or site admin on any. Send it for fields the
read marked `editable: true`.

```json
{"values": {"stage": "Signed", "renews": null}}
```

- `values`: 1 to 30 field keys with their new values. Send only what changes; `null` or `""` clears a field. Text is trimmed.
- The last write wins, per field. There is no version to send and no `409`; the card's own `version` does not change.

`200` returns the section as you now see it, or `null` when the edit made it disappear for you:

```json
{"section": {"id": "contracts", "title": "Contract", "group": "about", "fields": [
  {"key": "stage", "label": "Stage", "type": "choice", "value": "Signed", "choices": ["Draft", "Signed"], "editable": true}
]}}
```

A request that changes nothing also returns `200`, and records and sends nothing.

| Status | Body | When |
|---|---|---|
| `400` | `{"values": ["Send an object of field values."]}` | The body has no `values` object, or it has no keys or more than 30 |
| `400` | `{"values": {"<key>": ["..."]}}` | One message per refused field (below); nothing is saved |
| `400` | `{"values": ["This value was not accepted."]}` | The extension refused the values. Its own reason is never sent |
| `401` | `{"detail": "..."}` | You are not authenticated |
| `403` | `{"detail": "You can't edit this section."}` | You are below the edit role, or the section is read-only |
| `403` | `{"detail": "You can only edit cards you created."}` | You are a member and somebody else created the card |
| `404` | `{"detail": "No Board matches the given query."}` | No such board, or you cannot open it |
| `404` | `{"detail": "No Card matches the given query."}` | No such card on this board, an archived card, or no such section for you. An extension above your role and one that does not exist read the same |
| `429` | `{"detail": "..."}` | Over the general per-user API limit. Has a `Retry-After` header |
| `503` | `{"detail": "This section could not be saved. Please try again.", "code": "extension_failed"}` | The extension failed. Nothing was saved |

The `403` checks run before the archived check, so on an archived card someone who may not edit the section gets `403`. A read-only [personal access token](auth-tokens.md) also gets `403`.

Field messages: "Choose one of the listed options.", "Enter a number.", "Enter a date as YYYY-MM-DD.",
"Use at most 500 characters on one line." and, for a key that is unknown or not editable for you,
"This field can't be edited."

A successful change writes one [`extension_edited`](card-history.md#timeline)
history row, which says who and when and nothing else, and sends
[`card.extension_changed`](websocket-events-cards.md) to subscribers at or above the extension's `min_role`.

### `GET /api/v1/boards/{board_id}/cards/{id}/child-board-options/`

Where Add child may put a new child of this card, computed for you.
Any role on this card's board.

```json
{"fixed_board": null,
 "default": {"id": 7, "name": "Delivery"},
 "can_set_default": true,
 "boards": [{"id": 7, "name": "Delivery", "can_set_default": true}],
 "boards_total": 1,
 "disabled_reason": null,
 "unavailable": [{"id": 12, "name": "Backlog", "reason": "no_swimlane"}],
 "unavailable_total": 1}
```

- `fixed_board`: the board this card's children are already on, as
  `{"hidden": false, "id", "name", "can_add"}`, or `{"hidden": true}` when you
  cannot open it (Add child is then unavailable to you). `can_add` is false when
  you are below `member` there, it has no swimlane or no column, or its first
  column no longer allows card creation: Add child would be refused, so the dialog disables it. `null` when it has no children.
- `default`: the board's [`default_child_board`](boards.md), only when you are
  `member` or higher there and it still qualifies; otherwise `null`, and the
  client asks which board to use.
- `boards`: every board where you are `member` or higher whose cards cannot
  have children, that has a swimlane, and whose first column allows card
  creation, by name.

    `can_set_default` is true when you administer both boards. At most **100**
    boards are listed (`CHILD_BOARD_OPTIONS_LIMIT`);
    `boards_total` is how many qualify in all, so a client can say "showing 100
    of N".

    `default` is resolved over every qualifying board and is always one of the
    listed `boards`: when it sorts past the first 100 it takes the last slot, so
    a client can preselect it.
- `can_set_default` (top level): you administer this card's board.
- `unavailable`: the boards where you are `member` or higher
  whose cards cannot have children but that cannot take a child yet, so the
  dialog can show them disabled instead of dropping them.
    - Each is `{"id", "name", "reason"}`, by name, at most **100**.
    - `reason` is the first failing check: `no_column` (the board has no
      columns), `no_swimlane` (it has no swimlanes) or `first_column_closed`
      (its first column does not allow card creation).
    - A board whose cards can have children and this card's own board are never
      listed; boards where you are below `member` are not named. Empty when
      unauthenticated.
    - Every reason is about creating a card: the link write
      (`POST .../cards/{id}/parent/`, Link existing) checks none of them, so a
      client may offer a `first_column_closed` board for linking.
- `unavailable_total`: how many boards fail the rule in all.
  `unavailable` holds at most 100 of them; when `unavailable_total` is greater
  than its length the list was cut, so a client can say "Showing 100 of N".
  `0` when unauthenticated.
- `disabled_reason`: `"parent_archived"` when this card is
  archived, since Add child refuses an archived parent with that code; else `null`.
- `default_team`: the default team of this card's lane, as
  `{"swimlane": {"id", "name"}, "member_ids": [...]}` (active members still
  listed as non-viewers on this card's board, team order), or `null` when the
  lane has no such member. Each `boards` entry, and a
  visible `fixed_board`, then also carries `default_assignee_id`: who Add child
  would assign there (`null` when nobody on the team can be assigned there).

Empty lists and `null`s when this card's board cannot have children.

- **Needed**: `needed_at_column` omitted or `null` is
  "Needed: Now", as before. A column id plans the child for when this card
  reaches that column: it must be a column on this card's board after the
  one this card is in, else `400` keyed `needed_at_column` (also for a
  non-integer). See [Planned children](#planned-children-since-13).
- **Due date**: `due_date` omitted or `null` stores no
  date, as before. Otherwise a `YYYY-MM-DD` date (the same rule as a card
  edit's `due_date`), else `400` keyed `due_date` and nothing is created. On a
  planned child the date is stored but inactive until the child is released.

### `POST /api/v1/boards/{board_id}/cards/{id}/needed/`

*Since 1.3.* Change a child card's **Needed**.

Body:
`{"needed_at_column": <int or null>}` (required). `null` is Now; a column id
plans the child again.

`200` returns
`{"needed_at_column", "planned", "planned_released_at"}`.

- **Roles:** `member` or higher on this card's board (`403` below that). `404` if this card is archived; nothing is saved.
- **A column** also needs `member` or higher on the parent's board (a viewer there may only set Now), must come after the
  parent's current column, and the card must be in its board's first column.
  Every refusal is `400` keyed `needed_at_column` and names no column.
- A card with no parent, or a missing key, is `400`. The card's due date is
  kept. A change records a `needed_changed` history row; a no-op records none.
- **Events:** a change sends `card.parent_changed` `{card_ids}` on this card's board and,
  `card.children_changed` `{parent_id}` on the parent's board. A no-op sends neither.

#### Planned children (since 1.3)

On the reads that carry `parent` (`/full/`, the card list, retrieve and
`archived/`), every card also carries:

| Field | Type | Meaning |
|---|---|---|
| `planned` | bool | Needed is a later parent column and the child is not yet released |
| `needed_now` | bool | Released, and still in its board's first column with no move since |
| `needed_at_column` | int or null | The parent board's column; `null` for Now and whenever you cannot open the parent's board. |
| `needed_at_column_name` | string or null | That column's name, under the same rule. |
| `planned_released_at` | datetime or null | When the child stopped being planned |
| `needed_now_reason` | `"parent"`, `"cancelled"` or null | Why a `needed_now` child was released |

**Yes, but:**

- **`planned`:**
    - Its `due_date` is inactive: not Overdue, Due soon or Stale.
    - `is_stale` applies this rule on every read (board, card, card query, share link) whether or not these fields are present.
- **`needed_now`:** released means the parent reached or skipped past the column, its column was deleted, or Needed was set to Now by hand. `needed_now_reason` says which.
- **`planned_released_at`:** the release time (a parent pull counts as a release). Stale restarts from it. An already released child keeps its first value.
- **`needed_now_reason`:** `null` whenever `needed_now` is false. `parent` means the parent reached or skipped past the Needed column.
- **`needed_now_reason`, `cancelled`:** the plan was called off (its column was deleted, or Needed was set to Now by hand, which also turns an earlier `parent` into `cancelled`; deleting the Needed column of an already released link does the same, and writes no history row).
- **`needed_now_reason`, visibility:** it carries the cause only, never the parent, its column or who moved it, so every reader gets it, including one who cannot open the parent's board.

Like `parent`, they are absent from write responses, `card.*` event payloads,
webhooks, MCP, a single board's export and share links (a
[group export](groups.md#group-export) carries the plan itself). A release by the parent sends no new
event type: the parent's move already sends `card.parent_changed` to the
child board, and clients re-read. History rows: `planned_released`
(`from_value` `parent_reached` or `pulled`, `to_value` the due date now
counting, blank for none; no actor when the parent's move caused it; the
timeline adds [`parent_move`](card-history.md#planned-released-parent-move)
for a caller who can open the parent) and
`needed_changed` (`from_value` `created`, `manual` or `column_deleted`;
`to_value` `planned` or `now`).

### `DELETE /api/v1/boards/{board_id}/cards/{id}/children/{child_id}/`

Unlink one child from this parent. `member` or higher on the parent's board,
and a role on the child's board. A child id that is not linked to this parent,
or one on a board you cannot open, answers the same `404`.

### `parent` on a card

Since 1.3; follows the 1.0+ compatibility rules from 1.3 GA (it may change before GA).
A read-only key on the card object, resolved for the caller:

- `null`: the card has no parent.
- `{"hidden": true}` and no other key: the parent is on a board you cannot open.
- Otherwise `{"hidden": false, "id", "title", "board_id", "board_name", "column_id",
  "column_name", "swimlane_id", "swimlane_name", "archived"}`. An archived parent
  is shown with `archived: true`.

    The visible shape also carries `board_parent_name_singular`: what
    the parent's board calls its cards (for example `"Initiative"`), raw. An empty
    string means the board set no name and the client says "Parent". It is never
    on the hidden shape.

    The visible shape also carries `siblings_total` and
    `siblings_done`, for "2 of 5 siblings done":

    - They count how many live (unarchived) children the parent has **on this
      card's board**, this card included while it is live (an archived child read
      through `GET .../cards/archived/` is not counted), and how many of them are
      done.
    - Done means what it means in the parent's `children_rollup`: in a done column
      and not blocked (a manual block, or an open `blocks` relation from a live
      card on the same board), so a blocked child in a done column is not counted
      as done.
    - They are computed for the caller, only over this card's own board, and are
      `null` when you hold no role there.
    - Both are at most 100, the children cap.
    - A hidden parent carries no sibling data: which cards share a parent you
      cannot open is that parent's information.
    - Reading them costs one grouped query per request, however many cards or
      parents.

    The live refresh follows the same rule: the `card.parent_changed` frame with
    `siblings: true` that says these counts changed is sent only to subscribers
    who can open the parent's board, and it is not in the change feed or webhooks
    (see [WebSockets](websockets.md)). A socket that missed one re-reads `parent`
    on its reconnect resync.

`parent` is **present** on `GET .../full/`, the per-board card list
`GET /api/v1/boards/{board_id}/cards/`, `GET .../cards/{id}/` and
`GET .../cards/archived/`.

It is **absent** (the key is left out, not `null`)
from the cross-board `GET /api/v1/cards/` query, write responses, and every event payload, change-feed row and webhook,
because those are not computed for one reader.

Keep the last value read: the
board store replaces a card wholesale on `card.updated`, so a client must carry
`parent` over from its previous copy, or every edit of a child blanks its parent
line. Refetch on `card.parent_changed`.

#### `children_rollup` (since 1.3)

On a board with `cards_can_have_children`, each card carries `children_rollup`,
the progress of its children **computed for the caller**:

```json
{"visible": true, "total": 5, "done": 2, "doing": 1, "todo": 1, "blocked": 1,
 "last_moved_at": "2026-11-19T14:02:00Z",
 "planned": 0, "planned_due_dates": [], "needed_not_started": [], "waiting": 0}
```

The states partition `total`:

- `blocked`: a child that is blocked (a manual block or an open `blocks` relation, the same rule as `is_blocked`), whatever its column.
- Otherwise `done` when its column has `is_done`, `todo` when it is in the child board's first column, else `doing`.
- A planned child is its own bucket, below.

Archived children are not counted. `last_moved_at` is the latest movement of any counted child,
or `null`. A card with no children reads `total: 0`.

*Since 1.3.* `waiting` is how many of `blocked` are blocked only by a
manual block whose [waiting date](card-moves.md#waiting-until-since-13) has not come. Their
moves do not feed `last_moved_at`.

*Since 1.3.* A [planned child](#planned-children-since-13) that is not
blocked or done counts in `planned`, not `todo`, and its moves never feed
`last_moved_at`, so a parent whose remaining work is all planned does not read
as "not started" or idle.

- `planned_due_dates` lists the planned children's stored dates (`YYYY-MM-DD`, sorted; compare with today yourself, as the board does for "1 planned date has passed").
- `needed_not_started` is `[{"column_name", "count"}]`, in column order: children the parent released by reaching their Needed column that have not moved since. The column is on the parent's own board.

Older clients that ignore the three keys read `todo` without planned children.

When the caller cannot open the child board, the rollup is
`{"visible": false, "total": N}` and nothing else (none of the planned keys): no state, time, title,
board or id (an accepted count-only disclosure).

`children_rollup` is **present** on `GET .../full/`, the per-board card list and
`GET .../cards/{id}/`, on cards of a parent-tier board only. It is **absent**
from every other board's cards, `archived/`, the cross-board `GET /api/v1/cards/`,
write responses, every event payload, change-feed row and webhook, and share
links. Refetch the card on `card.children_changed` or `card.children_bulk_changed`, and carry the last value
over when a frame replaces the card, as for `parent`.

### `GET /api/v1/boards/{board_id}/cards/{id}/parent-candidates/?board=&search=`

Since 1.3 (same stability note). Up to 20 cards on the parent board `board` that
this card could be linked to, for the parent picker.

- `member` or higher on both boards (403 on this board below it); `404` when the card is not on `{board_id}` or you cannot open that board.
- `board` is required and must be an integer (`400` when absent or not an integer). A `board` that does not exist, that you have no role or only a viewer or collaborator role on, that is not a parent board, or that is this card's own board answers one identical `404`.
- `search` (at most 200 characters, else `400`) matches the title. Fewer than 2 characters returns `{"results": []}`, unless it is all digits, which also matches the card id exactly and lists that card first.
- Archived cards are not listed. A card on a parent board gets `{"results": []}`.

Each row: `{id, title, column_id, column_name, swimlane_id, swimlane_name,
assignee, disabled_reason, children_board_name}`. `disabled_reason` is
`children_on_other_board`, `children_limit` or `null`, the same codes as the link
write's `400`. `children_board_name` is that other board's name only when you can
open it.

Rate-limited by the `card_query` scope (`120/min`), shared with the
cross-board card query `GET /api/v1/cards/`: debounce the picker's search.

Three `400`s, each the [bad query parameter](index.md#error-responses) body
with `detail` and `code: "invalid_query_param"`:

- `board` missing, not an integer, negative, or longer than 18 digits: also keyed `board`, as in
  `{"board": ["A valid integer is required."], "detail": "board: A valid integer is required.", "code": "invalid_query_param"}`.
- `search` over 200 characters: also keyed `search`.
- `search` containing a NUL (0x00) character:
  `{"detail": "search must not contain NUL (0x00) characters.", "code": "invalid_query_param"}`.

Branch on `code`.

### `GET /api/v1/boards/{board_id}/cards/{id}/child-candidates/?board=&search=`

*Since 1.3.* **Link existing**: up to 20 cards on child board `board`
that could be linked under this parent card.

It is the parent-side mirror of
`parent-candidates`, with the same parameters, the same `search` rules
(two characters, or an all-digit card id, which sorts first), the same coded
`400` bodies, and the same `card_query` rate limit. Minimum role: member on
this card's board (`403` below it) and member on `board`.

`board` must be a board you can open as a member or above, whose cards cannot
have children, other than this card's board, and, once this card has
children, the board they are on. Every other value is one `404`, identical to
an unknown board.

```json
{"results": [{"id": 51, "title": "Pen-test scoping call", "column_id": 30,
              "column_name": "To do", "swimlane_id": 12, "swimlane_name": "General",
              "assignee": null, "disabled_reason": "already_has_parent",
              "parent_title": null}]}
```

`disabled_reason` is one of these, in this precedence, else `null`:

- `link_exists`: already this card's child.
- `child_is_parent`: the candidate has children of its own, so it would become a third tier (since 1.3, when the candidate board's setting was turned off while its cards had children).
- `already_has_parent`: another card's child.
- `parent_archived`: this card is archived; not for a card that was linked to this card and then unlinked, which may be linked back.
- `children_limit`: this card has 100 children.

The values are an open set: a client shows an unknown value as unavailable.
The picker also answers for a leftover parent, the same as for a card on a parent board. `parent_title` names the other parent only
when you can open its board.

Link a row with `POST
/api/v1/boards/{child_board_id}/cards/{child_id}/parent/ {"parent_id": id}` on
the child's board, so the child board's role authorizes it.

### History and real-time

Both cards record `parent_linked` / `child_linked` (and `parent_unlinked` /
`child_unlinked`) in their [history](card-history.md#history), with `from_value` and
`to_value` blank: a history row never names the other card, not even by id.

When the other end's whole board is deleted, the surviving card records
`children_removed_board_deleted` instead (on a parent; `to_value` is how many
children it lost, as a number) or `parent_removed_board_deleted` (on a child,
values blank). Neither stores the deleted board's name, so every reader sees
"N children removed: their board was deleted".

Each link change publishes `card.children_changed {parent_id}` on the
parent's board and `card.parent_changed {card_ids}` on the child's board, both
ids only.

- `card.parent_changed` is also sent when a parent is renamed, moved to another column or lane, archived or restored, or when its board, column or lane is renamed (one frame per child board; a Django-admin rename sends it too).
- `card.children_changed` is also sent when a child changes a rollup state.
- `card.children_bulk_changed {parent_ids}` is sent when a child-board column's `is_done` is toggled or the first column changes (REST column update and reorder, and the Django admin alike), one frame per parent board, and only when a live linked child is affected.
- Since 1.3 `card.children_changed` is also sent when a live child's title or assignee changes.
- Since 1.3 `card.children_bulk_changed {parent_ids: []}` is sent when a child board's name, WIP enforcement or columns change (it names no parent; re-read Children view). That includes a column's stale rule, its entry requirements, or the name of a field they name or the delete of a field set they name.

See [WebSockets](websockets.md).

# WebSocket events: cards

Card events, the `override`, `entry_unmet` and `sibling_positions` fields, and what deleting a container sends.

### Card events

| Event | Trigger | `data` shape |
|---|---|---|
| `card.created` | New card created | Full [card object](card-crud.md#get-apiv1boardsboard_idcardsid) |
| `card.updated` | A card's content changed (see below) | Full card object |
| `card.deleted` | Card deleted | `{ "card_uid": <string> }` |
| `card.moved` | Card moved to a different column or swimlane, or reordered within its cell | `{ "card": <card>, "movement": <movement>, "sibling_positions": [{ "id", "position", "version" }, ...] }`; `movement` is shaped as in [movement history](card-history.md#get-apiv1boardsboard_idcardsidmovements) |
| `card.archived` | Card archived | `{ "card_uid": <string> }` |
| `card.unarchived` | Card restored from archive | Full card object |
| `card.children_changed` | Since 1.3: something changed about a child of a parent card on this board | `{ "parent_id": <int> }`, ids only |
| `card.parent_changed` | Since 1.3: these cards' parent link or sibling counts changed | `{ "card_ids": [<int>, ...] }`, ids only |
| `card.children_bulk_changed` | Since 1.3: one change on a child board affected what its parents' boards show | `{ "parent_ids": [<int>, ...] }`, ids only |
| `card.bulk_updated` | Since 1.3: one write changed more cards on this board than it is worth a `card.updated` frame each, or brought back hidden dimension plans | `{ "card_ids": [], "reload": true }`, ids only |
| `card.extension_changed` | Since 1.3: a card extension's section was edited on this card | `{ "card_id": <int> }`, id only |

**Yes, but:**

**`card.updated`**

- **`card.updated`, triggers:** Card fields edited, comment added/deleted, attachment added/deleted (including through the Django admin, since 1.3), or checklist changed.
- **`card.updated`, links:** A [link](cards.md#links-references-since-13) added/edited/removed or a file's title, description or pin edited (since 1.3).
- **`card.updated`, assignees:** A stale card or checklist item assignee cleared by the `clear_viewer_assignees` command (since 1.3).
- **`card.updated`, relations and blocking:** A [relation](cards.md#relations-since-12) added/removed, or the card [blocked or unblocked](cards.md#block-and-unblock-since-13) (since 1.3).

**`card.moved`**

- **`card.moved`, `movement`:** The object also carries `card_uid` and `card_title` so board-level consumers can identify the card without a second fetch.
- **`card.moved`, `card_deleted`:** Since 1.3 `movement` also carries `card_deleted`, a boolean that is `false` for a live card (always so in a `card.moved` frame, since the card exists).
- **`card.moved`, `to_sub_column_name`:** Since 1.3 `movement` also carries `to_sub_column_name`, the [name of the sub-column](card-stages.md#new-read-fields) the card entered, as of the move, or `null`.
- **`card.moved`, no `movement`:** A reorder within the same column and swimlane sends no `movement` key. A move inside a column with sub-columns (since 1.3) also sends no `movement` key.
- **`card.moved`, gates:** The `card` object carries `gates_passed`, and a move that passes or reopens gates adds a `gate_transitions` array (one entry per gate crossed, additive). A `reopen` entry's `reason` is the mover's optional text.
- **`card.moved`, `sibling_positions`:** *(since 1.3)* It lists the other cards the move renumbered; see [the note below](#sibling-positions-on-cardmoved-since-13).

**`card.children_changed`**

- **`card.children_changed`, linking:** A child was linked to or unlinked from a parent card on this board (including a child moved off its board in the Django admin), or deleted.
- **`card.children_changed`, child state:** A child was moved to another column, archived or restored, blocked or unblocked, or gained or lost an open `blocks` relation (including by its blocker being archived, restored or deleted).
- **`card.children_changed`, Needed:** A child's Needed being changed by hand (`POST .../cards/{id}/needed/`) sends it too.
- **`card.children_changed`, admin edits:** A Django-admin card edit that changes a child's column or archived state sends it too.
- **`card.children_changed`, title or assignee:** A change to a live child's title or assignee (REST, MCP or the Django admin) sends it too, because Children view and the parent's Children tab show both.
- **`card.children_changed`, lane or position:** A move of a child to another swimlane, or to another position in its column, sends it too (Children view shows each child's lane and lists children in position order).
- **`card.children_changed`, deleted user:** Deleting a user sends it for each live child that user was the assignee of, with the same 100-parent `reload` bound as `card.children_bulk_changed`.
- **`card.children_changed`, many parents:** The same bound applies when a card that blocks children of more than 100 parents on one board is archived, restored or deleted.
- **`card.children_changed`, scope:** It is not sent for any other card field. It is sent on the **parent's** board only, one per parent.
- **`card.children_changed`, refetch:** Refetch the parent card (`GET .../cards/{parent_id}/`, whose [`children_rollup`](cards.md#children_rollup-since-13) is computed for the reader) or [`GET .../cards/{parent_id}/children/`](cards.md#parent-and-children-since-13). The payload never carries a count, state, title or board from the child board.

**`card.parent_changed`**

- **`card.parent_changed`, link and parent:** These cards' parent link was made or removed, or their parent was renamed, moved to another column or lane, archived or restored (not sent for a reorder within one cell).
- **`card.parent_changed`, released child:** A column reorder released a planned child whose Needed column now sits at or before the parent's.
- **`card.parent_changed`, rename:** The parent's board, column or lane was renamed, through the REST API or the Django admin. A rename sends **one** frame per child board, however many parents it touches.
- **`card.parent_changed`, scope:** Sent on the **child's** board only; refetch the cards to read the new `parent`.
- **`card.parent_changed`, rename `reload`:** A rename that touches more than 100 children on one board sends `{ "card_ids": [], "reload": true }` instead: re-read the board. `reload` is present only then.
- **`card.parent_changed`, sibling `reload`:** The same reload also replaces the `siblings` frames below when one write (a card blocking many others, archived, restored or deleted) would send them for more than 100 parents to one child board. It is sent only to subscribers who can open the parent's board, as the `siblings` frames are.
- **`card.parent_changed`, `siblings`:** `{ "card_ids": [...], "siblings": true }` (at most 100 ids) says the listed cards are the live children of ONE parent and their sibling counts (`parent.siblings_total`, `parent.siblings_done`) changed. `siblings` is present only then.
- **`card.parent_changed`, `siblings` triggers:** It is sent when one of them is moved to another column, archived, restored, blocked, unblocked, gains or loses a `blocks` relation, is deleted, or a child is linked to or unlinked from that parent (the linked or unlinked card gets its own frame).
- **`card.parent_changed`, reading siblings:** A client may read one listed card and apply its `parent` to all of them; reading each is equally right.
- **`card.parent_changed`, privacy:** The `siblings` frame never carries the parent's title, board, column or id. It is sent only to subscribers who can also open the parent's board (a reader who cannot sees the parent hidden, with no sibling counts to refresh).
- **`card.parent_changed`, access changes:** The server checks that per socket and reuses the answer within the socket's [access re-check](websocket-delivery.md#access-re-check-and-eviction) window, so gaining or losing access to the parent's board changes delivery within the same bound, at most about 7 seconds.
- **`card.parent_changed`, not replayed:** The `siblings` frame carries no `event_id`, and is not in the change feed or webhook deliveries: a client that misses one, for example while disconnected, re-reads `parent` on its reconnect resync.
- **`card.parent_changed`, `is_done`:** Toggling a child-board column's `is_done` sends no `siblings` frame: it refreshes through the board's own `column.updated` event, which the web client answers with a board re-read when the board has linked children.
- **`card.parent_changed`, column reorder:** Reordering columns does not change the counts, but a reorder that puts a planned child's Needed column at or before its parent's column releases that child and sends it a plain `{ "card_ids": [...] }` frame (no `siblings`).

**`card.children_bulk_changed`: parent rollups**

A child board here is a board whose cards are linked as children of cards on this board.

- **`card.children_bulk_changed`, rollups:** A column on a child board re-bucketed many children at once in their parents' [`children_rollup`](cards.md#children_rollup-since-13).
- **`card.children_bulk_changed`, causes:** Its `is_done` was toggled, or a column reorder (or a Django-admin column edit or add, or a column moved to another board there) changed which column is first, or the first column was deleted (the next column's children re-bucket).
- **`card.children_bulk_changed`, scope:** Sent on the **parent's** board only, **one** frame per parent board however many parents or children the column holds, and only when a live linked child is in an affected column.
- **`card.children_bulk_changed`, no parent ids:** An unchanged `is_done`, a reorder that keeps the first column, or a column with no linked children sends no frame that lists parent ids (an `is_done` change in such a column still sends the empty-list frame described next).

**`card.children_bulk_changed`: Children view**

- **`card.children_bulk_changed`, board and columns:** It is also sent, as `{ "parent_ids": [] }`, when a change to the child board alters what this board's Children view shows about it but no parent's rollup: the child board's name or WIP enforcement (`enforce_wip_limits`, `enforce_wip_hard`) changed, or one of its columns was added, deleted or reordered, or had its name, color, WIP limit or `is_done` changed.
- **`card.children_bulk_changed`, rules line:** The same frame covers everything a column's rules line in the Children Move dialog shows: the child board's `staleness_threshold_days`, a column's `staleness_threshold_days` or `never_stale`, an entry-requirements save that changes them, and the rename or delete of a custom field, or the delete of a field set, a requirement names.
- **`card.children_bulk_changed`, rules line delivery:** That frame goes to every parent board with a live parent linked to a live child on the child board, once per write, and is folded into the `parent_ids` frame above when the same write sends one.
- **`card.children_bulk_changed`, card counts:** Column card counts that change because any card was created, moved to another column, archived, restored or deleted on the child board (including cards deleted with their swimlane or column, and the same writes in the Django admin) send `{ "parent_ids": [], "recheck_after_s": 10 }`.
- **`card.children_bulk_changed`, throttle:** That counts frame is **throttled**: at most one such frame per child board per 10 seconds, on the first write of the window (one ping per write would re-run the Children view read on every parent board for every card write).
- **`card.children_bulk_changed`, `recheck_after_s`:** Writes later in the window send nothing; `recheck_after_s` tells the client to re-read once more when the window ends.
- **`card.children_bulk_changed`, connecting:** A client that connects or reconnects while a window is open receives nothing for it, so it should also re-read once, 10 seconds later. Counts are then at most one window plus the client's re-read delay late (the web app: about 15 seconds).
- **`card.children_bulk_changed`, compatibility:** Additive: `card.children_changed` keeps its `{parent_id}` shape, and a client that does not handle this event only misses the live refresh until its next read.

**`card.children_bulk_changed`: what to re-read**

- **`card.children_bulk_changed`, ids:** Refetch each listed parent you show, as for `card.children_changed`.
- **`card.children_bulk_changed`, empty list:** An empty list with no `reload` names no parent to refetch: re-read Children view if it is open, and the Children tab of an open parent card, which shows the child board's column names.
- **`card.children_bulk_changed`, counts frame:** With `recheck_after_s` (additive), re-read Children view again that many seconds later. The counts frame does not need a Children tab re-read, as the tab shows no column counts. A client that ignores the field re-reads once and can show counts up to one window old.
- **`card.children_bulk_changed`, `reload`:** Above 100 parents on one board it sends `{ "parent_ids": [], "reload": true }` instead: re-read the board. `reload` is present only then. The same bound applies to a bulk title or assignee change (`clear_viewer_assignees`) touching more than 100 parents on one board.
- **`card.children_bulk_changed`, privacy:** It never carries a count, state, title, column or board from the child board.

**`card.bulk_updated`**

- **`card.bulk_updated`, senders:** There are three.
    - Turning a field's `is_dimension` on again when a card that is not archived has a hidden [dimension plan](../features/dimension-fields.md#turn-a-dimension-off) for it: one frame after `custom_field.updated`, whatever the number of cards.
    - A [choice rename](board-custom-fields.md#renaming-a-dimensions-choice) that updated **more than 100** cards that are not archived: one frame after `custom_field.updated`. With 100 or fewer, each card gets a `card.updated` instead. If the same save turns `is_dimension` on, there is one frame whatever the number of cards.
    - A card that is archived, restored or deleted (through the REST API, MCP or the Django admin, singly or with its column, swimlane or board) while it actively blocks **more than 100** cards on one board.
- **`card.bulk_updated`, replaces frames:** For the blocking card, that board gets this **one** frame **instead of** a `card.updated` per blocked card. At 100 or fewer the per-card `card.updated` frames are sent exactly as before and this event is not.
- **`card.bulk_updated`, delivery:** One frame per board, and one change-feed row and webhook delivery, whatever the number of cards.
- **`card.bulk_updated`, clients:** Additive: a client that does not handle it (it ignores unknown events, as it should) keeps showing the old `blocker_count`, blocked indicator, choice name or missing dimension plans on those cards until its next resync or board read. Subscribe to `card.bulk_updated` as well as `card.updated` if you track `blocker_count`, custom field values or dimension plans.
- **`card.bulk_updated`, payload:** Re-read the board (`GET /api/v1/boards/{id}/full/`), as for `card.parent_changed` with `reload`. `card_ids` is always empty and `reload` always `true` in this release; treat any frame of this event as a reload. It never carries card fields.

**`card.extension_changed`**

- **`card.extension_changed`, clients:** If that card is open, re-read [`GET /boards/{id}/cards/{card_id}/extensions/`](card-relations.md#get-apiv1boardsboard_idcardsidextensions). Ignore it for any other card: nothing on the board or the card object changed.
- **`card.extension_changed`, who receives it:** Only subscribers whose board role is at or above the extension's `min_role`, so the frame tells nobody below that role anything. The card's history, which every reader of the card sees, still shows that an extension was edited, and by whom. An extension may still hide its section from you, and then the re-read shows no change. The frame never names the extension, a field or a value.
- **`card.extension_changed`, delivery:** Frame only, with no `event_id`. It is never written to the [change feed](events.md) and no [webhook](webhooks.md) delivers it, so re-read the sections after a reconnect.
- **`card.extension_changed`, own edits:** The editor's own sockets receive it too.
- **`card.extension_changed`, stability:** The event name is frozen, like every WebSocket event name. The extension sections it tells you to re-read are experimental, like [their endpoints](card-relations.md#get-apiv1boardsboard_idcardsidextensions).

!!! note "Entry override fields on card objects (since 1.3)"

    Card objects in `card.*` frames have the same shape as REST card objects, so
    they carry the additive, read-only `entry_override_at` (ISO 8601 or `null`) and
    `entry_override_reason` (`""` when `entry_override_at` is `null`) from 1.3; see
    the card response field table in [cards.md](cards.md). Clients that do not know them ignore
    them. Anonymous share-link payloads do not carry them.

!!! note "Manual blocked state rides on `card.updated` (since 1.3)"

    Blocking and unblocking a card publish `card.updated`, not a new event
    type. The card object carries four additive fields: `is_blocked` (manual or
    relation block), `blocked_at`, `blocked_reason` and `blocked_until` (the
    waiting date; changing it publishes `card.updated` too, but reaching it
    publishes nothing).

    No field was removed or renamed, so a client that does not know them keeps
    working and ignores them. The change feed records the same
    `card.updated` row.

In the [change feed](events.md), a row for one of these events can later be
redacted by an operator's card-history purge: same keys, with the card's content
values set to `null` (since 1.3; see [Redacted card events](events.md#redacted-card-events)).
Live frames are never redacted.

These shapes are the same whichever writer made the change: the REST API or the
[MCP](mcp.md) write tools. *Fixed in 1.2: a card created, moved or updated
through MCP sent the MCP tool's own return shape in `card.created`, `card.moved`
and `card.updated`, which clients could not apply.*

!!! note "One change can publish several card frames (since 1.2)"

    A relation change alters two cards, so adding or removing one publishes
    **two** `card.updated` frames — one per card at each end — rather than a
    single frame describing the relation. Each carries a complete card.

    For the same reason, archiving, restoring or deleting a card also publishes
    a `card.updated` frame for every card it was actively blocking, alongside
    that card's own `card.archived` / `card.unarchived` / `card.deleted` frame.

    - **Why:** an archived blocker stops counting toward its targets'
      `blocker_count`, and without those frames a client would keep rendering a
      blocked indicator for a blocker that is no longer on the board.
    - **Which writers:** this holds whichever way the card is archived or
      restored: through the REST API, the MCP `archive_card` tool, or by editing
      its archived date in the Django admin.
    - **Bound (since 1.3):** when the card was blocking more than 100 cards on
      one board, that board gets one `card.bulk_updated`
      `{ "card_ids": [], "reload": true }` frame instead of the per-card
      `card.updated` frames, and the client re-reads the board.
    - **Containers:** deleting a column, swimlane or board does the same for the
      cards its deleted cards were blocking (see
      [Deleting a container deletes its cards](#deleting-a-container-deletes-its-cards)).

    A client that applies `card.updated` by replacing the card with that id
    needs no special handling for either case.

### `override` on card placement events (since 1.3)

`card.moved`, `card.created` and `card.unarchived` carry an additive top-level `override` object, present only when the placement overrode a Block WIP limit, weight limit, class limit or entry requirement (`kinds` may include `entry_requirements`). Every other payload is unchanged.

```json
{ "kinds": ["wip"], "actor_basis": "assignee", "actor": { "id": 1, "username": "ada" }, "reason": "Customer deadline" }
```

`actor_basis` is `admin`, `site_admin` or `assignee`. `reason` is `""` when an admin gave none. It is visible to every subscriber, viewers included, and appears in the [change feed](events.md) and in webhook deliveries.

### `entry_unmet` on card placement events (since 1.3)

`card.moved`, `card.created` and `card.unarchived` carry an additive top-level `entry_unmet` list, present only when the card entered a Warn column with an unmet [entry requirement](cards.md#entry-requirements-since-13-1923). Every other payload is unchanged.

It appears in the [change feed](events.md) and in webhook deliveries. The `card.moved` payload's `movement` object also carries the same list as `entry_unmet` (`null` when nothing was unmet), because it is the REST movement shape.

```json
[{ "requirement_uid": "…", "operator": "filled", "operand": null, "field_uid": "…", "field_name": "Amount", "field_set_uid": null, "field_set_name": null }]
```

It names the requirement and field, and never contains a card's values.

### Sibling positions on `card.moved` (since 1.3)

A move renumbers other cards. Leaving a cell closes the gap the card left
(the `position` of every active card after it in the source cell drops by
one), and entering a cell, or a reorder within one, makes room (the `position`
of every card at or after the target position rises by one).

The frame also carries `sibling_positions`: one entry for every
**active** (not archived) card in the move's source and target cells whose
`position` the move changed, sorted by `id`:

```json
{
  "event": "card.moved",
  "data": {
    "card": { "id": 101, "column": 3, "swimlane": 2, "position": 1, "version": 5, "...": "..." },
    "movement": { "...": "..." },
    "sibling_positions": [
      { "id": 98,  "position": 0, "version": 2 },
      { "id": 104, "position": 2, "version": 7 }
    ]
  }
}
```

- `id` and `position` are the sibling's id and its position after the move.
  The moved card is never listed; its position is in `card`.
- `version` is the sibling's own `version`, which a position shift does not
  increment. A client that holds a copy of that card with a **higher**
  `version` has a later change to it (a move or an edit) and should skip the
  entry, by the same rule as [card versions](websocket-delivery.md#delivery-guarantees).
- Only the source and target cells are covered, so the list is bounded by the
  size of those two cells. It is empty when the move shifted nothing (for
  example, a card moved to the end of an empty cell). The key is always present
  on frames from a 1.3 or later server.
- Apply an entry by setting that card's `position`, then sort the cell by
  `position`. Do not renumber the cell yourself: a reorder within one cell
  leaves a gap where the card was, and only the server's numbers match what a
  later `/full/` read returns.
- If the moved `card` in a frame is older than the copy you hold, skip the
  frame's `sibling_positions` too: a later change to that card has already
  reached you, and if it was another move in the same cell, its frame sent
  newer positions for the same siblings at the same sibling `version`.
- `version` cannot order two moves of *different* cards in one cell: both
  send the same siblings at the same `version`. Use the frame's `event_id`
  instead:

    - Two moves that set the same card's position are ordered by `event_id` in
      commit order, because the later move locks that card's row before it
      writes its change-feed row.
    - Remember, per card, the highest `event_id` whose frame set its position
      (as a sibling entry or as the moved card), and skip a sibling entry, or
      the moved card's `position`, from a frame with a lower `event_id`.
    - Keep it per card: moves in unrelated cells are not ordered against each
      other, so a frame for one cell must not block another cell's entries.
    - Keep it when you replace the board from `/full/`: a frame you applied
      while that request was in flight can be newer than a frame for the same
      card delivered after the response, and clearing would let the late frame
      move the card back.
    - `event_id` only grows and card ids are not reused, so a kept entry never
      blocks a newer frame.
    - A frame with no `event_id` (from a server before the change feed) cannot
      be compared, so apply it.

The Visiban web app applies these rules. An HTTP response has no
`event_id`, so a response that lands after a later frame can still put an
older position on screen until the next frame for that card or the next full
refresh; the same holds for a `card.updated` frame at an equal `version`.

The field is additive. A client written for 1.2 ignores it and behaves as
before. A 1.3 client must accept a frame without it (from an older server
during a rolling upgrade, or a [change feed](events.md) row written before the
upgrade) and apply the card alone.

The REST response to `POST /api/v1/boards/{id}/cards/{id}/move/` does not carry
the field; the mover's own client receives it on its socket like every other
subscriber. Archived cards are left out because no client shows them in a cell;
a restored card's `card.unarchived` frame carries its current position.

A `card.moved` frame carries the same `card` and `movement` as the [move response](cards.md#post-apiv1boardsboard_idcardsidmove):

The example shows only four fields of `card`; the frame carries the whole card object.

```json
{
  "event": "card.moved",
  "data": {
    "card": { "id": 101, "uid": "3a9f1c2d7e4b8a05", "column": 3, "swimlane": 2 },
    "movement": {
      "id": 42,
      "card_uid": "3a9f1c2d7e4b8a05", "card_title": "Fix login bug",
      "from_column": 2, "from_column_name": "To Do", "from_column_uid": "a1b2c3d4e5f60718",
      "to_column": 3,   "to_column_name": "Doing",  "to_column_uid": "9f8e7d6c5b4a3210",
      "moved_by": { "id": 7, "username": "alice" },
      "moved_at": "2026-03-15T09:41:22Z",
      "notes": "",
      "card_deleted": false
    }
  }
}
```

### Deleting a container deletes its cards

A card belongs to exactly one column and one swimlane. Deleting a column,
swimlane, or board deletes every card in it, archived cards included, along with
their comments, checklist items, attachments, movements, and relations.

The server announces the container, not each card:

- A column delete publishes one `column.deleted`, a swimlane delete one
  `swimlane.deleted`, and a board delete one `board.deleted`.
- There is no `card.deleted` frame for a card that went with its container, and
  none for the archived ones either.
- The same holds for a delete made in the Django admin, and for the
  [change feed](events.md), which records the same single delete event.
- Cards *outside* the container whose `blocker_count` the delete lowered also
  get a `card.updated` frame each (or, since 1.3, one `card.bulk_updated` for a
  board with more than 100 of them); see "Cards that survive the delete" below.

Since 1.3, a deleted card's parent/child links go with it, and the surviving end
of each link is told the same way as for a single card delete:

- A parent on another board whose child was deleted records the unlink in its
  history and its board gets one `card.children_changed` per parent.
- Children on another board whose parent was deleted record the unlink and
  their board gets one `card.parent_changed` listing them.
- A deleted child's surviving siblings get one `card.parent_changed` with
  `siblings: true` per parent, so their sibling counts refresh (sent only to
  subscribers who can open that parent's board, and not in the change feed).

Every frame carries ids only. This covers every container delete, REST and
Django admin alike, so deleting a child board leaves each parent a history
entry, and deleting a parent board leaves its children as ordinary cards with a
history entry. A link whose two ends are both deleted gets no frame.

A client that keeps cards locally must therefore treat a container delete as
the delete of its cards:

- On `column.deleted`, drop every card whose `column` is the deleted column's
  `id`. The frame carries only `column_uid`, so look the column up by `uid` in
  the state you already hold (from `/full/` or an earlier `column.created`) to
  find its `id`. Do this before removing the column itself.
- On `swimlane.deleted`, do the same with each card's `swimlane`.
- On `board.deleted`, discard the board's state; nothing on it remains.

This is the contract, not a gap that later releases will fill with per-card
frames: a column of thousands of cards is one delete frame, not thousands.

Deleting a user account in the Django admin does not delete cards: an account
that still owns boards cannot be deleted until its boards are transferred, and
a card's `created_by` and `assignee` are cleared, not cascaded. Since 1.3 that
delete, single or bulk, sends:

- One `card.updated` frame for each card carrying a reference to the deleted
  user, on the card's board and carrying the card after the clear. References
  are the card's `created_by` or `assignee`, and also the author of a comment,
  the creator of a checklist item, the uploader of an attachment, or the creator
  of a relation or block record on it, so an open card detail refetches and
  stops showing the deleted user.
- A `member.removed` frame on every board the user was a member of, directly or
  through a group or one of its ancestors.
- A `member.removed` frame on the [group channel](websocket-group-channel.md#group-channel-since-11) of
  each group the user belonged to and of every subgroup below it (a subgroup's
  members panel lists members inherited from its ancestors).

**Cards that survive the delete (since 1.2).** A card outside the deleted
container can be blocked by a card inside it. Its row survives but its
`blocker_count` drops, so the delete is followed by one `card.updated` frame
for each such card, carrying the count after the delete — the same frame
[deleting a single card](#card-events) sends for the cards it blocked.

- Only surviving cards get one: a blocked card deleted by the same cascade gets
  none.
- Deleting an archived blocker sends none, because an archived card does not
  count toward `blocker_count`.
- A container with no blocking relations to surviving cards still publishes
  exactly its one delete frame.
- The same applies to a delete made in the Django admin, single or bulk,
  including a card delete, and the change feed records a `card.updated` row for
  each of these frames.
- Since 1.3, when more than 100 such cards are on one board, that board gets one
  `card.bulk_updated` `{ "card_ids": [], "reload": true }` frame (and one feed
  row) instead of their `card.updated` frames: re-read the board.
- A card on another board (the Django admin can move a card, with its
  relations, to another board) gets its frame on its own board's channel, never
  on the deleted container's.

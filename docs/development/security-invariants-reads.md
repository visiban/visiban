# Read and transport rules

This page holds 8 rules of the [Security Invariants Registry](security-invariants.md): per-recipient fields, second transports, extension panels, analytics admission, preview, admin-only thresholds, request methods and request logs.

**Go deeper:** The registry lists every rule by name and says [how to read a rule](security-invariants.md#how-to-read-a-rule).

## Rule 8: Per-recipient event fields are gated on every broadcast and replay surface

**Rule.** A board event is fanned out to every subscriber and stored once in the
change feed. The events and fields listed here are filtered per recipient on
each surface that delivers them:

- per-user events (`boards/permissions.py` `PER_USER_EVENTS`: `board.star_changed`,
  `saved_filter.created`, `saved_filter.deleted`; plus `group.star_changed` on the
  group channel) reach only the user named in `data.user_id`
  (`per_user_event_visible`). Writers persist them with `actor_id` set to that
  user, which is what the feed filters on;
- `is_moderator` on `member.added` / `member.updated` is shown to admin and
  site_admin recipients, and to any recipient on their own row
  (`moderator_field_visible`);
- `is_site_admin` on the same events, and `invite` on `member.added`, are shown
  to admin and site_admin recipients only (`site_admin_field_visible`,
  `invite_field_visible`);
- the thresholds of an admin-only swimlane field on the four
  `swimlane_custom_field.*` events that carry definitions are shown to admin and
  site_admin recipients only (Rule 28);
- `is_starred` (`ACTOR_SCOPED_FIELDS`) on `board.created`, `board.updated`,
  `group.created` and `group.updated` (`ACTOR_SCOPED_FIELD_EVENTS`) is the acting
  user's own value and is shown only to that user (`without_actor_scoped_fields`);
  "Where `is_starred` gets its actor" below has the detail;
- admin-only board fields (`ADMIN_ONLY_BOARD_FIELDS`) are dropped for every
  recipient (`without_admin_only_board_fields`);
- admin-only events (`boards/permissions.py` `ADMIN_ONLY_EVENTS`:
  `share_link.updated`, #1967) reach admin and site_admin recipients only
  (`admin_only_event_visible`):

    - The whole frame or row is withheld, not a field.
    - Their payloads use key names outside `ADMIN_ONLY_BOARD_FIELDS`, so that drop stays unconditional, and never carry the share token or the enabler.
    - `share_link.updated` rows are recorded with no actor;

- role-gated events (`boards/permissions.py` `ROLE_GATED_EVENTS`:
  `card.extension_changed`, #2452) reach only subscribers at or above the
  `audience_min_role` published beside the envelope (`role_audience_visible`):

    - An absent or malformed audience drops the frame for everyone.
    - The payload is the card's id: no extension id, field or value.
    - Broadcast only. No change-feed row is written and `webhooks/models.py` does not offer the type, since neither surface can judge an extension's role;

- the `board.updated` that records a share link's enable, rotate, revoke or
  server-side clear is recorded with no actor (see "Share-link state events"
  below);
- the cross-board link events `card.children_changed`,
  `card.children_bulk_changed` (since #2500) and `card.parent_changed` (#1104)
  carry ids only (see "Cross-board link events" below);
- card-link lock order (recorded here beside the link-event residual, since
  both concern the same writes; see "Card-link lock order" below);
- admin-only swimlane custom field values are never in a broadcast payload, and
  change-feed swimlane rows are re-filtered at read time against the board's
  current shareable definitions:

    - `GET /boards/{id}/metrics/swimlanes/` hands out swimlane field values as each lane's `group`, so an admin-only field is not a valid `group_by_field_id` for a reader below admin.
    - admin and site_admin may group by it; anyone else gets the same `400` as for a missing field;

- an inherited health status's setter and note, `health_status_source.changed_by`
  and `.note` (#2250), are sent only to a reader the server authorized (see
  "Inherited health status detail" below).

**Where `is_starred` gets its actor:**

- The actor comes from the `actor_id` the broadcast helpers put on the channel-layer message beside the envelope (never on the wire), or from the feed row's `actor_id`.
- Writers of these events pass it, the Django-admin board writes and group ownership transfer included (there the value is a constant `false`, since no request context exists).
- The exception is the `board.updated` of a share link's enable, rotate, revoke or server-side clear, which has no actor (below).
- A frame or row without an actor omits the field for everyone.

**Share-link state events:**

- The routes are the share action, `_clear_lapsed` on every route that reaches it, and the deleted-enabler receiver.
- `boards/services/share_links.py` `record_share_state_board_updated` is the one writer for these rows.
- `actor_id` and `actor` are null on its feed row and in its webhook delivery, its channel-layer message has no `actor_id`, and `is_starred` is left out of the stored payload.
- A change to a board's group or owner that clears a link also records its own ordinary `board.updated`, which keeps its actor.
- Accepted residual (#2091, accepted-by @kellyhair, expires 2027-01-31): a limited residual is accepted with no code change and is to be re-decided or closed by that date.

**Cross-board link events:** what they carry.

- `card.children_changed` and `card.children_bulk_changed` go to the parent's board, `card.parent_changed` to the child's board.
- They carry ids only (`parent_id`, `parent_ids`, `card_ids`, and `reload` above the cap, #2416, #2500), so there is nothing in them to filter per field.
- Since #2443 they also carry `siblings: true` on a child-board frame listing the live children of one parent, all on that board, never the parent's id.
- The child's own card events are never fanned out to the parent's board.
- Every other detail of the other board is read over REST, through `boards/services/card_links.py` `children_for_viewer` and, for the card-face progress chip, `rollups_for_viewer` (#2210).
- Those resolve the reader's role on the child board on every request and return a count only when it resolves to none.
- The rollup (`Card.children_rollup`) is opt-in per read like `parent` and is never in a frame, feed row, webhook or `PublicBoardSerializer`.

**Cross-board link events:** the `siblings: true` frame.

- It is the one exception to "every subscriber of the receiving board": it groups card ids by their shared parent, which is the parent's information, so it is **gated per recipient** to subscribers who can open the PARENT's board.
- `card_links._announce_siblings` passes the parent's board id as `audience_board_id` beside the envelope, never on the wire.
- `BoardConsumer.board_event` forwards the frame only when `consumers.audience_role` resolves a role there, dropping it when the audience is absent or the check fails (`boards.permissions.audience_gate`).
- The resolved role, allow or deny, is cached per socket and per audience board for at most the socket's access re-check window (5 s plus up to 2 s of jitter).
- The cache is emptied whenever that re-check re-resolves, including the forced self-subject refresh; the lookup reuses the live user row the re-check loaded.
- A lost or newly granted parent role therefore takes effect within the same bound as the subscriber's own access, never later; a failed check is never cached (#2449).
- It is broadcast only, never written to the change feed, so no feed reader or webhook of the child board receives it.
- A reader who cannot open the parent sees a hidden parent with no sibling counts, so it has nothing to refresh. The frame is therefore not part of the residual below.
- Tests: `boards/tests/test_child_link_service_2449.py` `SiblingFrameAudienceTests`, `SiblingFrameAudienceCacheTests`; fan-out pin `boards/tests/test_query_counts.py` `WsAudienceRoleQueryCountTests`.

**Cross-board link events:** accepted residual (#2383).

- Owner sign-off 2026-11-17, epic #2206 decision H. The progress rollup that consumes both pings now exists server-side and in the card-face UI (#2210), and the residual stays accepted as recorded: the ping is how the UI knows to re-read, so it is the design, not a gap.
- Expires 2027-05-31; #2500 owns that re-decision and tracks the remaining unpinged triggers.
- The *timing* of these pings reaches every subscriber, change-feed reader and webhook of the receiving board, including readers who cannot open the other board.
- So a parent-board reader learns when a parent's children changed, and a child-board reader learns when a card's parent link changed, or when its parent was renamed, moved between columns or lanes, archived or restored.

What a parent-board reader can learn the timing of:

- Since #2210, also when a child moved between columns, was archived or restored, was blocked or unblocked, or gained or lost an open `blocks` relation, among them by its blocker being archived, restored or deleted.
- Since #2500, also when a Django-admin card edit changes a child's column or archived state, from `CardAdmin.save_model`.
- Since #2500, also, as one bounded `card.children_bulk_changed` per parent board from `card_links.announce_columns_children_changed`, when a child-board column's `is_done` is toggled or the first column changes or is deleted, from the REST column update, reorder and delete and the Django-admin `ColumnAdmin` save and delete.
- Since #2654, also when a live child's title or assignee changes, from `update_card`, `CardAdmin.save_model` and the `clear_viewer_assignees` command via `card_links.announce_child_shown_changed`.
- Since #2654, also, as one `card.children_bulk_changed {"parent_ids": []}` per parent board from `card_links.announce_child_board_shown_changed`, when a child board's name or WIP enforcement, or a column's name, color, WIP limit, `is_done`, existence or order, changes. So since #2654 the residual also covers the timing of these routine edits, not only rollup-changing writes, still with no content.
- Since #2850 and #2851 the same `card.children_changed` ping also goes out on a child's lane-only move or same-column reorder (`move_card`) and on deleting a user who is the assignee of live children (`card_links.announce_deleted_assignee_children`, a `pre_delete` receiver).
- Since #2849, `card_links.announce_child_board_counts_changed` sends `card.children_bulk_changed {"parent_ids": [], "recheck_after_s": N}` on any card create, column move, archive, restore or delete on a child board, at most once per child board per window. So the residual now includes the coarse timing (one bit per window) of any card write on a child board, still with no count, id or content.

**Cross-board link events:** parent writes and the child's `parent` field.

- `card.parent_changed` is also sent for parent writes, from `card_links.announce_parent_changed` in `update_card`, the move, `archive_card`, `unarchive_card` and `CardAdmin.save_model`.
- It is sent once per child board for a board, column or lane rename (`announce_parent_container_renamed`, #2416), from the REST updates and, since #2500, the Django-admin `BoardAdmin`, `ColumnAdmin` and `SwimlaneAdmin` saves alike.
- The child's own `parent` field (REST only) is resolved by `card_links.parents_for_viewer`, per request, and is `{"hidden": true}` with no other key when the reader has no role on the parent's board.
- It is omitted from every frame, feed row and webhook (`CardParentField` raises `SkipField` without `CARD_PARENTS_CONTEXT_KEY`, which only `/full/`, the card list, retrieve and `archived` set; `boards/tests/test_card_parent_field_1104.py`, `test_absent_input_guards_1075.py` `CardParentAbsentInputTests`).
- The residual is to be re-decided (gated per recipient, or closed) by its 2027-05-31 expiry under #2500, which owns the re-decision and tracks the remaining unpinged triggers.

**Cross-board link events:** the threat model's other three controls for these links are built (#2383).

- The four link writes (link, Add child, both unlinks) have their own per-user throttle scope, `card_link_write` (`boards/views/cards.py` `CardLinkWriteThrottle`, `boards/tests/test_card_link_hardening_2383.py`).
- The children read has a query-count case at the 100-child cap (`boards/tests/test_query_counts.py` `CardChildrenQueryCountTests`). The server-side rollup (`rollups_for_viewer`) exists now, and its cost is pinned by a query-count test in `boards/tests/test_card_children_rollup_2210.py`, while the perf-bench case is covered by !2006 / #2454.
- The MCP/export parity test pins Rule 10 (`boards/tests/test_card_link_transport_parity.py`).

**Card-link lock order:**

- The link writes take "both boards, then both cards, in pk order" (`boards/services/card_links.py` `_lock_endpoints`).
- Since #2383 the single-card paths that touch a link peer take the card and its peers in that pk order before their own card lock (`card_links.lock_card_and_link_peers`).
- Those paths are the REST card delete (`boards/services/cards.py` `delete_card`), the Django-admin card delete (`CardAdmin.delete_model`) and the Django-admin move of a card to another board, which unlinks it (`CardAdminForm.clean` and `CardAdmin._lock_cell_entry`).
- Tests: `boards/tests/test_card_link_hardening_2383.py` `LinkPeerLockOrderTests` (PostgreSQL only), which fail with the helper removed.
- Since #2409 every container delete takes its cards **and their link peers** in the one pk-ordered card statement of `services/cards.py` `lock_cards_for_cascade`, before `announce_cards_removal` inserts each peer's history row. Container deletes are the REST column, swimlane and board destroys, the Django-admin column, swimlane, board, user and bulk card deletes, and the seed `--wipe` through `delete_boards_locked`.
- Both lock takers read the peer set unlocked (`card_links.link_peer_pks`) and re-read it under the lock. A link committed in between is a mismatch, rolled back to a savepoint and retried.
- A set that keeps changing ends in a `409` (`container_changed`, or `links_changed` from the single-card helper) with nothing written.
- The single-card helper now locks the card itself even with no links, so no link can name it before the caller's own lock.
- Tests: `boards/tests/test_container_delete_link_peer_lock_2409.py` (PostgreSQL only), which fail with the change reverted. The #2409 lock-order residual is closed.

**Inherited health status detail:**

- The two fields are opt-in per serializer: they are filled only when the serializer context carries `HEALTH_SOURCE_DETAIL: True` (`groups/serializers.py`; the check is `is True`, so an empty context withholds, per #1075) and the requesting user has full access to the source group (`health_source_detail`).
- Both keys are always present and null otherwise.
- REST single-board reads (board retrieve, the caller's own PATCH/PUT response, and `/full/` in `boards/views/boards.py`) may carry the detail.
- REST lists (boards, groups, the group tree) and the dashboard never set the marker, so both are null.
- The WebSocket `board.updated` payload and change-feed replay are built without the marker, so both are always null.
- MCP is null, as it builds its payload by hand and hard-codes `None` for both keys (`mcp_server/tools.py`).
- Board export carries no health source at all.
- A new surface that serializes a board and wants the detail has to set the marker itself; none gets it by default.
- Tests: `boards/tests/test_health_source_detail_2250.py`.

An unknown recipient role or identity hides the field or the event.

**Why.** The writer has no recipient to filter for, and the change feed replays
stored payloads, so the gate has to run where the recipient is known. A gate on
one surface only leaves the same field readable through another.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board WebSocket | `boards/consumers.py` `BoardConsumer.board_event` | Per-user, admin-only and audience drops, then per-field stripping |
| Group WebSocket | `groups/consumers.py` `GroupConsumer.group_event` | Per-user drop, then `without_actor_scoped_fields` |
| Change feed | `boards/views/boards.py` `BoardViewSet.events`; `boards/services/feed.py` `feed_queryset`; `boards/serializers.py` `BoardEventSerializer.to_representation` | Row exclusions in the query, per-field stripping in the serializer |
| Snapshot cursor | `boards/views/boards.py` `BoardViewSet.full`; `boards/serializers.py` `BoardFullSerializer.get_event_cursor` | `event_cursor` is `reader_position` for the caller's role and id |
| Broadcast and persist (write time) | `boards/broadcast.py` `broadcast_board_event`, `record_board_event`, `persist_board_event`; `groups/broadcast.py` `broadcast_group_event` | `without_admin_only_board_fields`; `without_viewer_specific_group_fields` on every group event (drops `can_place_boards`, #1692); swimlane payloads built from the public `SwimlaneSerializer`; `actor_id` carried on the channel-layer message for the consumers' `without_actor_scoped_fields` |
| REST board and members | `boards/serializers.py` `BoardFullSerializer.get_members`, `get_swimlanes`; `BoardMembershipSerializer.to_representation` | `moderator_field_visible`, `site_admin_field_visible`, `SwimlaneAdminSerializer` |
| REST flow metrics | `boards/views/analytics.py` `SwimlaneComparisonQuerySerializer.validate_group_by_field_id` (`metrics/swimlanes/`) | The field lookup drops `is_admin_only` definitions below `ADMIN` |
| Board export | `boards/views/import_export.py` `BoardImportExportMixin.export` | Admin-only swimlane definitions and their values are included for admin exporters only |
| Group export (#2972) | `boards/views/group_bundle.py` `export_group_bundle` | Each board goes through the same `_json_export_document` with the caller's role on that board, so a caller who administers one board and not another gets admin-only data for the first only |
| Outbound webhooks | `webhooks/dispatch.py` `_deliver` | `feed_queryset` and `serialize_feed_rows` at the fixed reader `role="viewer", reader_id=None` |

**Board WebSocket:** in this order.

1. Per-user drop (`per_user_event_visible`).
2. After the access re-check, the admin-only event drop (`admin_only_event_visible` on `ADMIN_ONLY_EVENTS`).
3. The second-board audience drop (`audience_gate` against the message's `audience_board_id`).
4. The role audience drop (`role_audience_visible` against the message's `audience_min_role`), on the re-resolved role (#2452).
5. `moderator_field_visible`, `site_admin_field_visible`, `invite_field_visible` on `MODERATOR_BEARING_EVENTS`, using the subscriber's re-resolved role.
6. `without_actor_scoped_fields` against the message's `actor_id`.

- The audience is resolved by `consumers.audience_role` on the live user row of the current access window, cached per socket and audience board for at most that window, and emptied at every access re-resolve (#2449).
- The `card.parent_changed` `siblings: true` frame is always gated and is dropped when the audience is absent or the check fails (#2443). It is never persisted, so the change feed has no row of it.

**Group WebSocket:**

- The per-user drop is over `GROUP_PER_USER_EVENTS` (derived from `PER_USER_EVENTS`).
- There's no `is_moderator`, `is_site_admin` or `invite` strip on this surface: the group channel's `member.added` carries a `GroupMembershipSerializer` row, which has none of those fields.

**Change feed:** rows and cursors.

- The view excludes other users' `PER_USER_EVENTS` rows, and `ADMIN_ONLY_EVENTS` rows for a reader below admin (`admin_only_event_visible`), in the page query.
- Every answer about a cursor goes through that same rule (`_hidden_from`); the functions are `_events_cursor_expired`, `prune_marks`, `cursor_row_visible` and `reader_resume_cursor`.
- The `410` retention check reads the per-type prune record through it, so a per-type mark expires a cursor only for a pruned row the reader could have seen, while type-blind records (`BoardEventPruneMark`) still count.
- The check that a cursor is one of the board's rows reads `feed_queryset` (`cursor_row_visible`), so an id the reader is not shown is answered as an id not on the board.
- The `410`'s `next_cursor` is `reader_resume_cursor` (the newest row the reader may see, or its visible prune mark), never the board-wide `resume_cursor`, so every cursor the feed hands a reader is a position that reader may see.
- It resumes without a `410` unless a later prune removes an event after it that the reader could have read, or the reader's role changes. Either costs one re-sync, never a skipped event (#2126).

**Change feed:** accepted residual and stripping.

- The visible mark includes the type-blind record (`BoardEventPruneMark.unrecorded_floor`, one below the lowest id of a board's first recorded prune, and the legacy `max_pruned_id` written only by #2058 main builds), which counts for every reader.
- So where every row pruned so far is of a type the reader is not shown and nothing newer is visible, the `410`'s `next_cursor` and the `410` boundary sit at that position.
- The value names no existing row, an id the reader is not shown and an off-board id still get the same answer, and the boundary is the same whether or not `next_cursor` is returned.
- The serializer applies the three member-field helpers with the reader's role, `without_admin_only_board_fields`, `without_actor_scoped_fields` against the row's `actor_id`, and the swimlane re-filter (`shareable_swimlane_field_ids`).
- `group.created` / `group.updated` aren't persisted, so the feed has no group rows.

**Snapshot cursor:**

- `/full/`'s `event_cursor` (#2089) is never `feed_horizon` or `resume_cursor`, whose board-wide id can be a row the reader is not shown.
- It is computed after the access check, and is `null` when the horizon is unknown, when the role changed before the board was read, and when the serializer is built without it.
- Accepted residual: a `null` cursor and the feed's `held_back: true` say that some write on the board was committing at that instant, possibly one the reader is not shown, with no id, type or actor.
- Pinned by `boards/tests/test_full_event_cursor_2089.py`.

**REST board and members:**

- On `/full/`, `site_admin_roster_visible` also applies (Rule 5). `SwimlaneAdminSerializer` is for admin and site_admin only.
- `BoardMembershipSerializer` strips both flags when no role can be resolved (#1075).
- The two `member.*` payload writers that want the unfiltered row (`boards/invites.py` `redeem`, `boards/admin.py` `BoardMembershipAdmin._payload`) opt in with `BROADCAST_PAYLOAD_CONTEXT_KEY`, and the consumer and feed rows above filter it.
- Pinned by `boards/tests/test_absent_input_guards_1075.py`.

**REST board and members:** a card's `parent` and a parent's `children_rollup`.

- A card's `parent` (#1104) is resolved per request by `card_links.parents_for_viewer`, for the reader the view names with `CARD_PARENTS_CONTEXT_KEY`.
- `CardParentField` raises `SkipField` when that key is absent, so the field is omitted from every WebSocket frame, feed row and webhook payload, and from the public share-link serializers (`boards/tests/test_card_parent_field_1104.py`, `boards/tests/test_card_link_transport_parity.py`).
- A parent's `children_rollup` (#2210) is the same shape: `CardChildrenRollupField` raises `SkipField` without `CARD_CHILDREN_ROLLUP_CONTEXT_KEY`.
- Only `/full/` and the card list and retrieve set that key, on a parent-tier board (not `archived`, the write responses, a frame, a feed row, a webhook or the share-link serializers).
- It is computed per reader by `card_links.rollups_for_viewer`, and the `card.children_changed` and `card.parent_changed` pings that tell the client to re-read it carry ids only (`boards/tests/test_card_children_rollup_2210.py` `RollupAbsentSurfaceTests`, `RollupReadTests`).

**REST flow metrics:**

- The lookup keeps them only when the request's role is `ADMIN` or `SITE_ADMIN`.
- A dropped field answers the same `400` as a field that does not exist, so the answer does not reveal it.
- Pinned by `boards/tests/test_flow_metrics.py` `SwimlaneComparisonTests` (`test_admin_only_field_cannot_be_grouped_by_non_admins`, `test_site_admin_may_group_by_an_admin_only_field`).

**Outbound webhooks:** delivery.

- It reads through `boards/services/feed.py` `feed_queryset` (row exclusions) and `serialize_feed_rows` (`BoardEventSerializer`, per-field stripping), the same two functions as the change feed.
- The reader is never the owner's role: no per-user row, no admin-only row, and every per-recipient field stripped.
- `cursor_expired` reads the prune record (`prune_marks`) as that same reader.
- `event_types` cannot name a per-user or admin-only type (`webhooks/models.py` `SUBSCRIBABLE_EVENT_TYPES`).
- Pinned by `webhooks/tests/test_dispatch.py` `RedactionParityTests` (#863).

**Outbound webhooks:** the reported cursor.

- The cursor returned to an admin (`last_delivered_event_id`, on every read, create and `reenable` response) is derived from the subscription's reader-scoped position, not the stored board-wide `cursor`.
- `webhooks/dispatch.py` `reported_cursor` (and `with_reported_cursor` for the list, one query) calls `boards/services/feed.py` `reader_position` at that same reader.
- That is the highest row or visible per-type prune mark at or below the stored value that `role="viewer", reader_id=None` may see, which every board admin's feed also shows, or the type-blind `max_pruned_id` at or below it, the same accepted residual as the change feed's `410` `next_cursor` (`unrecorded_floor` is not counted).
- The stored `cursor` (`latest_event_id` start point, tail advance) stays board-wide because it drives delivery, and nothing reads the reported value back, so deliveries are unchanged.
- Pinned by `webhooks/tests/test_api.py` and `webhooks/tests/test_dispatch.py` `ReportedCursorTests`, and `boards/tests/test_board_events.py` `ReaderPositionTests` (#2135).

Coverage:

- `boards/tests/test_event_payload_scoping.py`: per-user events on both channels and the feed, `invite`, swimlane re-filtering, and a check that every `*star_changed` and `saved_filter.*` event is in the per-user sets.
- `boards/tests/test_share_link_updated_event.py`: `share_link.updated` from every share-link writer, per recipient role on the socket and in the feed, and the payload never carrying the token.
- `boards/tests/test_share_state_event_actor.py`: the share-state `board.updated` has no actor on every writer, in the feed and on the socket.
- `boards/tests/test_actor_scoped_event_fields.py`: `is_starred` per recipient on both channels for each write path, and in the feed for every reader role.
- `boards/tests/test_card_parent_links.py` `LinkEventScopingTests`: the two link events are ids only on both boards, the fixed webhook reader sees no text from the other board, and a child card's events never reach the parent's board.
- `boards/tests/test_board_events.py` `ReadSideStrippingTests`, including the shared-helper identity check.
- `boards/tests/test_share_link.py` `ShareLinkActiveFieldTests`: `share_link_active` is in `ADMIN_ONLY_BOARD_FIELDS` and null below admin on `/full/`.
- `boards/tests/test_consumer_role_refresh.py` and `boards/tests/test_member_site_admin_flag.py`.

## Rule 10: A second transport is no broader than REST for the same role

**Rule.** Where a feature reaches the same data over a second transport
(WebSocket, MCP, change feed, export), its access predicate and its output
field set for a given role are no broader than the REST ones for that role.

The predicate is shared code where possible (one function called by every
transport) and the output is either built from the REST serializer or from an
explicit allow-list pinned by a test to the REST field set. A field REST omits
for a role is omitted on every other transport for that role.

**Why.** Hand-written shapes and copied predicates drift: a field added to one
serializer, or a rule tightened on one endpoint, doesn't reach a copy. A deny
list on the second transport fails open on the next field added; an allow-list
fails closed.

| Surface | Entry point | Enforced via |
|---|---|---|
| WebSocket (group) | `groups/consumers.py` `_user_can_access_group_id`, `GroupConsumer._board_visible` | `groups/models.py` `user_has_group_access`, and `get_board_roles` for board frames |
| WebSocket (board) | `boards/consumers.py` `BoardConsumer`, `_lookup_role` | Role from `boards/permissions.py` `get_board_role`, the helper REST uses |
| MCP (access) | `mcp_server/tools.py` `_resolve_board`, `list_boards` | `get_board_role`, `get_board_roles` and `get_accessible_boards_queryset` |
| MCP (output) | `mcp_server/tools.py` `board_snapshot`, `_serialize_user`, `_swimlanes_payload`, `_serialize_card` | Explicit allow-list shapes, not `BoardFullSerializer` |
| Change feed and board export | `boards/serializers.py` `BoardEventSerializer.to_representation`; `boards/views/import_export.py` `BoardImportExportMixin.export` | Rule 8 rows: per-reader field gating with the reader's role |
| Cross-board card links: children read (#1104) | `boards/services/card_links.py` `children_for_viewer` | Role on the child board resolved by `get_board_roles` on every call |
| Cross-board card links on MCP and export (#1104) | `mcp_server/tools.py` `_serialize_card`; `boards/views/import_export.py` | Links are absent from MCP and from single-board export and import |
| Cross-board card links in a group export and import (#2972, ADR 0020) | `groups/views.py` `GroupViewSet.export`, `import_group`; `boards/views/group_bundle.py` `export_group_bundle`, `resolve_links` | Group membership, each board's export gate, and Rule 8 field gating |
| Cross-board card links: analytics by parent (#2754) | `boards/services/flow_grouping.py` `visible_parents`, `parent_keys_by_card` | Parent data only from `card_links.parents_for_viewer`, on every call |
| Cross-board card links: upstream/downstream boards (#2643) | `boards/services/card_links.py` `board_flows_for_viewer`; `boards/views/boards.py` `BoardViewSet.flows` | Both ends filtered to `get_accessible_boards_queryset` |
| Home attention counts (#3186) | `boards/services/health_compute.py` `attention_counts_for_boards`; `boards/views/boards.py` `BoardViewSet.attention_counts` | The view passes only ids in `get_accessible_boards_queryset` |
| Cross-board card links: unlinked pairs (#2447) | `boards/models.py` `CardParentUnlink`; `boards/services/card_links.py` `remove_link`, `create_link` | Never read through the API |
| Public share link: computed values (#3224) | `boards/views/share.py` `ShareBoardView.get`; `boards/services/public_share.py` `public_computed_values` | Built only after the share gate, from an explicit allow-list |
| Board relations read (#1387) | `boards/services/board_relations.py` `relations_for_board`; `boards/views/boards.py` `BoardViewSet.relations` | Any role on the board; both ends same-board and live; ids only. Absent from share links and MCP |
| Outbound webhooks | `webhooks/dispatch.py` `_deliver`, `send_test` | A delivery is one change-feed row as a viewer reads it |
| Board timeline (#446) | `boards/views/analytics.py` `BoardAnalyticsMixin.timeline`; `boards/services/timeline.py` `board_timeline_page` | Any board role, as each card's timeline. Entries come from `build_entries`, which the card timeline also uses; a deleted card shows its movements only. Tests: `boards/tests/test_board_timeline_446.py` |
| My view, a user's own lane order (#2705) | `boards/services/lane_view.py`; `boards/views/boards.py` `BoardViewSet.lane_view` | REST only, keyed on `request.user`. No event, webhook, MCP tool or export carries it; admins read a count from `lane_order_summary` |
| Override reason (#1923) | `boards/services/cards.py` `record_overrides`; `CardActivity` `override_used` | Same exposure as `Card.blocked_reason` |

**WebSocket (group), Rule 10:**

- It calls `user_has_group_access`, the predicate REST `_require_group_member` uses, at connect and at every periodic re-check.
- A `board.created` or `board.updated` frame, which carries a full board, is forwarded only to a subscriber on whom `get_board_roles` resolves a role for that board, the same ladder as `get_board_role`, the predicate of REST board detail and `BoardConsumer` (#1829).
- The verdict is resolved over a batch of up to 200 of the group's boards and cached per board, and the cache is still cleared at the access re-check.
- `board.deleted` (identifiers only: `board_uid`, and `board_id` on a move-out) is accepted as ungated, since access can't be resolved for a deleted board and a client needs it to drop a listed row.

**WebSocket (board):**

- Per-recipient field gating is Rule 8.
- A frame gated to a second board (the #2443 sibling frame) is judged by the same ladder on that board, cached per socket for at most the access re-check window and emptied at every re-resolve, so it is never staler than the subscriber's own access (#2449).

**MCP (access):**

- `_resolve_board` takes the role from `get_board_role`, and a missing board and an inaccessible board are answered alike (Rule 7).
- `list_boards` starts from `boards/views/_helpers.py` `get_accessible_boards_queryset`, the queryset `BoardViewSet.get_queryset` uses.
- The role comes from the shared `get_board_roles`, and a board with no resolved role is omitted.
- `mcp_server/tests/test_mcp.py` covers the listing.

**MCP (output):**

- Web-session-only fields (share token, share-link expiry and `share_link_active`, capabilities, members, current role) are absent (`test_mcp.py` `test_web_only_fields_are_never_exposed`).
- Users carry only the REST user fields and no email.
- Admin-only swimlane fields are included for admin roles only.

**Cross-board card links: children read.**

- REST `GET .../cards/{id}/children/` calls `children_for_viewer`, and any other transport (MCP, export, the #2212 extension slot) must call it, or `rollups_for_viewer` for counts only, rather than query `CardParentLink`.
- `children_for_viewer` resolves the reader's role on the child board with `get_board_roles` on every call and returns a count only when there is none.
- Tests: `boards/tests/test_card_parent_links.py` `ChildrenReadTests`; `boards/tests/test_child_link_service_2449.py` `SiblingCountTests`.

The readers that do query `CardParentLink` directly, each allowed only for the reason given:

- `rollups_for_viewer` (#2210, the card-face progress rollup): it applies `get_board_roles` per viewer itself on every call and returns the count-only shape when the reader has no role on the child board (and for a missing or anonymous viewer). A new reader that queries the link table without doing the same is a violation.
- `parents_for_viewer`'s sibling count (#2443, `_sibling_counts`), under the same condition: it counts only over the child's own board, only when `get_board_roles` resolves a role there for the reader (else `null`), and never for a parent the reader cannot open.
- `BoardAnalyticsMixin.movements` (`boards/views/analytics.py`, #2209, #2499; `card__parent_link__parent_id`): allowed only because it resolves the parent's board and applies `get_board_roles` for the caller first and returns `qs.none()` when the caller has no role there. The no-oracle tests are in `boards/tests/test_movements_parent_filter_2209.py`.
- `children_view.children_view_for_viewer` (`boards/services/children_view.py`, REST `GET /boards/{id}/children-view/`, #2370), through `card_links.rollup_link_rows`: it resolves the reader's role on every child board with `get_board_roles` on every call and returns the count-only locked row (no state, time, board or title, and no effect on the row order, `folded` or the lane state counts) when there is none, and for a missing or anonymous viewer. Tests: `boards/tests/test_children_view_2370.py`.
- Two analytics-by-parent readers (#2754) also query the link table directly. They are the next two entries.
- `flow_grouping.visible_parents` (analytics-by-parent, #2754) reads every parent id on the board, hidden ones included, to pick one child per parent. This is allowed because only those child ids are used, as the input to `parents_for_viewer`, and every hidden entry is dropped before anything is returned.
- `flow_metrics._base_cards` (analytics-by-parent, #2754) filters cards on `parent_link__parent_id`:

    - This is allowed only because it receives an id that `FlowMetricsQuerySerializer.validate_parent_id` (also the validator of `analytics/`'s `AnalyticsFilterQuerySerializer`) has already found in `visible_parents` for the requesting user.
    - The function does no access check of its own, so a new caller must validate the same way.
    - Tests: `boards/tests/test_flow_parent_breakdown_2754.py`.
- `card_links.links_left_out_for_viewer` (#3512, `links_left_out` in the group and single-board export estimates) counts links with one end on an exported board:

    - This is allowed only because the other end must be on a board in `get_accessible_boards_queryset` for the caller, and because it returns one integer: no board, card or column. Links to a hidden board are not counted, and a missing or anonymous viewer gets 0.
    - The caller must have checked the export gate of every board it passes in. The number never goes into an exported file (ADR 0020).
    - Tests: `boards/tests/test_export_links_left_out_3512.py`.
- `card_links.turning_on_refused` (#3502, `cards_can_have_children_blocked` in `/full/`) counts links whose child is on the board and checks `boards_defaulting_to`:

    - This is allowed only because it returns one boolean for both reasons, so every board role can read it. It names no board or card and says neither which reason applies nor how many links there are. The reasons stay on the board-admin read `children-setting-blockers`.
    - A caller who sees no child card on the board, archived ones included, can infer that some other board sends its new child cards here, but not which one.
    - Tests: `boards/tests/test_child_cards_blocked_3502.py`.

**Class of service settings on a share link (#1103).** `PublicColumnSerializer` excludes `class_wip_limits` by name, and `PublicBoardSerializer` lists its own fields and does not list `class_of_service_field`: a visitor sees no class limit and not which field is the class. MCP `list_columns` serves the limits that apply, to the board roles REST serves them to. Tests: `boards/tests/test_class_limits_settings_1103.py::ReadSurfaceTests`.

**Cross-board card links: child-board column rules (#3218).**

- The visible branch of the children read and of Children mode (`children_view._page_rows`) also carries each child-board column's `entry_requirements` and `effective_staleness_threshold_days` and the board's `entry_requirement_fields` (uid and name of the fields those requirements name).
- They are built by `card_links.child_column_rules` only after the child-board role resolves: no more than that role reads on the child board's own `/full/`.
- The count-only branch carries none of it (`test_children_rules_line_3218.py`).

**Cross-board card links on MCP and export:**

- The MCP card shape has no parent or children keys, and a board file neither carries nor creates a link (Rule 5). A group export is the one exception (next row).
- The JSON export and import do carry `cards_can_have_children` and the parent names (#2454). Import writes them only on the new board, with `_clean_parent_name`, so `check_flag_flip` cannot be violated (no links, no `default_child_board` pointing at it).
- A change to `check_flag_flip` or `boards_defaulting_to` must still check that surface.
- Tests: `boards/tests/test_card_link_transport_parity.py` (#2383) asserts that no MCP card shape (`_serialize_card`, `card_detail`, `list_cards`, `board_snapshot`, `aging_cards`, `needs_attention`) and no JSON or CSV export of either board names a link, that none of them queries the link table beyond the #2371 planned-state predicate (a boolean EXISTS and the child's own release time keyed on the card, `PLANNED_CLOCK_SQL`; see Rule 19), and that importing an export carrying link keys creates no link. The MCP half runs only with `MCP_SERVER_ENABLED=true`.

**Cross-board card links in a group export and import:**

- Each board's own export gate is `_can_export_at_min_role`. A board the caller cannot see or export leaves no name, id, count or link in the file.
- Links are read only through `parents_for_viewer`, and written as indexes into the file (`boards/services/card_links.py` `write_imported_links` on import).
- Import looks up no existing card or board. `write_imported_links` raises if an end is not on a board the same import created.
- `CardParentUnlink` is neither exported nor imported.
- Tests: `boards/tests/test_card_link_transport_parity.py` `GroupBundleLinkParityTests` (links equal `children_for_viewer` per role), `boards/tests/test_group_bundle_2972.py`.

**Cross-board card links: analytics by parent.**

- The entry points are also `boards/views/analytics.py` `FlowMetricsQuerySerializer.validate_parent_id` and `metrics_parents`.
- The Parent breakdown (`group_by=parent`), the `parent_id` filter and `metrics/parents/` take parent data and visibility only from `parents_for_viewer`, the one parent read (the two direct link-table queries behind them are listed in the children-read row above), resolved for the requesting user on every call (no analytics cache).
- A parent on a board the caller cannot open gets no group key, no name, no count of its own: its children land in `excluded` (left out of the breakdown) with the cards that have none.
- So a hidden parent's output is identical to a board where it never existed, and two hidden-parent cards give the same envelope whether they share a parent or not.
- Ties are ranked over visible parents only, and `term` comes only from visible parent boards. With no user every parent is hidden (#1075).
- MCP has no parent data (not promised), and neither the heatmap CSV nor any export carries it (`analytics/` takes `parent_id` as a filter only, through the same validator).
- The page's **Cycle time by &lt;term&gt;** panel and Bottleneck parent line read only that grouping (the cycle-time `excluded_percentiles` is the ungrouped cards' percentiles, so a hidden parent's cards are pooled with the parentless ones).
- The Children tab's Analytics link is shown only when the children read is `visible`, so none of them adds a reader.
- Tests: `boards/tests/test_flow_parent_breakdown_2754.py` (`NoParentBarTests`, `HeatmapParentFilterTests`); `frontend/src/test/parentBreakdownPanel2754.test.tsx`.

**Cross-board card links: upstream/downstream boards.**

- The nav drawer's and board switcher's upstream/downstream pairs (`GET /boards/flows/`) are derived from `CardParentLink` on every call, never stored (#2207).
- Both ends of every pair are filtered in SQL to `get_accessible_boards_queryset`, the predicate `get_board_role` is pinned to, so a board the caller cannot open contributes no pair, id, name or count, and the drawer's toggle count is a count of visible boards only.
- The response carries board ids only; names come from the board list.
- No user, or an anonymous one, gets no pairs (#1075).
- MCP and export have no flows. A second transport must call `board_flows_for_viewer`.
- Tests: `boards/tests/test_board_flows_2643.py`.

**Home attention counts (#3186):**

- Live stale and blocked counts per board (`GET /boards/attention-counts/`) are computed on every call, never stored.
- `get_accessible_boards_queryset` is the predicate `get_board_role` is pinned to, so an out-of-enum stored role grants nothing (Rule 9).
- The service does no access check of its own, so a second transport (MCP, export) must filter the same way first.
- The response is ids and integers only. Tests: `boards/tests/test_home_attention_counts_3186.py`.

**Cross-board card links: unlinked pairs.**

- The table stores only a parent card id, a child card id and when the pair was unlinked, so an archived parent may take back a child it had (an Undo of Unlink).
- Nobody reads it through the API: it has no serializer, endpoint, export, import, change-feed row, event, webhook or MCP shape, and the Django admin does not register it.
- Its only readers are these two. A new reader of the table is a violation unless it is one of them:
    - the link write's archived-parent check, which runs after every role and board check and under the same card locks `remove_link` writes it under
    - the Link existing picker's `disabled_reason`, which is only built for a caller already resolved at `member` on both boards and only ever turns a `parent_archived` into `null`
- So it widens no per-viewer rule: every role check, the 404 shapes (Rule 7) and the link codes before `parent_archived` are unchanged, and Add child is always refused under an archived parent.
- Tests: `boards/tests/test_child_link_service_2449.py` `ArchivedParentRelinkTests`; `boards/tests/test_card_link_transport_parity.py` (no export, import or MCP shape reads or names it).

**Public share link: computed values.**

- The entry point also includes `public_share_cards` and `public_definitions` in `boards/services/public_share.py`, and `boards/serializers.py` `PublicComputedValueSerializer`, `PublicBoardSerializer.get_computed_values`.
- The anonymous viewer is narrower than the lowest role.
- Values are built (`build`) only after the share gate, inside the per-link body (one cache, one throttle budget, `Cache-Control: no-store`).
- Only definitions with `show_on_share_link=True` and `placement="swimlane"` are included.
- They are evaluated over `public_share_cards` (the helper `get_cards` also uses) with no shown or hidden set, so every value is whole lane whatever its filter mode, and the read takes no query parameter.
- No `groups`; an explicit allow-list `{uid, label, aggregate, number_format, lanes}`, not built from the authenticated serializers.
- The serializer serves `[]` without its context key and never evaluates.
- Tests: `boards/tests/test_share_computed_values_3224.py` (`WholeLaneOnlyTests`, `AllowListTests` key-set pins, `SwimlaneOnlyTests`, `GateTests`, `CardSetTests`, `AbsentInputTests`), `test_query_counts.py` `ShareComputedValuesQueryCountTests`.

**Outbound webhooks (Rule 10):**

- A delivery is one change-feed row as `GET /boards/{id}/events/` returns it to a viewer, so it is no broader than REST for the lowest board role. The test event carries ids only.
- Configuration is board-admin only and is not readable over any other transport; the URL is returned once, on create (#863).
- The admin-only `webhook.changed` frame (`webhooks/live.py`, #2057, in `ADMIN_ONLY_EVENTS`) is an invalidation with ids and codes only (`{id, status, reason_code, consecutive_failures, changed_by, at}`), never the URL, host, label or a secret. It is not written to the change feed and is not subscribable.

**Override reason (#1923):**

- The exposed values are the additive `override` object on `card.moved`, `card.created`, `card.unarchived` and the move/restore REST bodies, and `CardActivity` `override_used` `item_text` and `column_name` (#2571: the name of the column the override applied to, read through the same timeline readers).
- Every board reader, the change feed and outbound webhooks see it. It is never on `PublicCardSerializer` (a whitelist).
- `purge_card_history` deletes `CardOverride` rows with the card's history and nulls `override.reason` in feed payloads, and (since #2656) the card's `entry_override_reason`, the same text on every card payload (the board card list, the cross-board `/cards/` list, the single-card GET and the move/create bodies).
- The assigner on an assignee override (`CardActivity.assigned_by`, #2594) is exposed to the same readers in the `BoardUserSerializer` shape `actor` uses (MCP: `{username, display_name}`).
- It leaves with the activity row on purge, is `SET_NULL` when the account is deleted, and is never set from an import file.

**Reason for moving back a sub-column (#1102):**

- The move's optional `gate_reason` (REST and MCP `move_card`, one validator, `clean_gate_reason`) is `reason` on the `gate_transitions` rows it reopens: the move bodies, `card.moved`, the timelines (only for a move back that kept its swimlane), the change feed, outbound webhooks and the JSON export.
- Every board reader sees it. It is never on the share view, which carries no gate transition.
- `purge_card_history` deletes the rows and nulls `reason` and `card_title` in the feed's `gate_transitions`.
- Tests: `boards/tests/test_stages.py` (`MoveGateTests`), `test_purge_card_history_feed.py`, `mcp_server/tests/test_mcp_crud.py`.

Coverage: `mcp_server/tests/test_mcp.py` (`UserFieldParityTests`, which pins
user-bearing keys and card keys to the REST serializers for the lowest role, and
`test_web_only_fields_are_never_exposed`), `boards/tests/test_consumer_role_refresh.py`,
and the Rule 8 tests.

## Rule 12: Extension panels and card sections are filtered on the caller's role before they run

**Rule.** Every surface that renders `ANALYTICS_EXTENSIONS` panels or
`CARD_DETAIL_EXTENSIONS` sections (#2212) gets the entries to run from
`boards/permissions.py` (`analytics_extensions_for_role` or
`card_detail_extensions_for_role`, which share one filter, `_registered_for_role`),
passing the board role it authorized the request with. A panel whose declared
`min_role` ranks above that role (on the `boards/invites.py` `ROLE_RANK` ladder)
is never called. A missing, `None` or invalid `min_role` means `admin`, and a
`None` or unknown caller role gets no panels.

**Why.** Panels are enterprise or third-party code that OSS can't read, and the
surface that renders them (the board summary) is readable by viewers. Leaving the
role check to each panel meant one forgotten check exposed that panel's data to
every viewer, with nothing to notice it.

Filtering before the call also keeps a panel's queries and side effects from
running for a caller who may not see it. Failing closed on an undeclared value
means a new panel is admin-only until its author opts it in.

| Surface | Entry point | Enforced via |
|---|---|---|
| Board summary (REST) | `boards/views/analytics.py` `BoardAnalyticsMixin.summary` | `analytics_extensions_for_role(role)` with the role from `get_board_for_user`, before any panel is called |
| Card extension sections (REST, #2212) | `boards/views/cards.py` `CardViewSet.extensions` → `boards/services/card_extensions.py` `sections_for_card` | `card_detail_extensions_for_role(role)` with the role from `get_board_for_user` (`404` without access, Rule 7), before any `section()` is called; absent card, user or role returns `[]` |
| Card extension edit (REST, #2452) | `boards/views/cards.py` `CardViewSet.update_extension` → `boards/services/card_extensions.py` `update_section` | The same walk as the read (`_registered`), so an extension the caller cannot see is the same `404` as an unknown one; then `card_detail_extension_editable_for_role` and the own-content rule (`403`), all before `update()` is called; absent card, user or role is a `404` |
| Card extension live update (WebSocket, #2452) | `card.extension_changed`, sent by `update_section`, filtered in `boards/consumers.py` `BoardConsumer.board_event` | `role_audience_visible` against the extension's `min_role`; the frame names the card only (Rule 8) |
| Card extension history row (#2452) | `CardActivity` `extension_edited`, written by `update_section` | Read by every role on the board, so it stores who and when only |

No other surface calls the panels: `BoardAnalyticsMixin.analytics`, MCP, the
WebSocket consumers, the public share link and board export don't render them.
A new surface that does is added to this table and calls the same function.

Coverage:

- `boards/tests/test_analytics_panel_min_role_1826.py`: the role matrix with call counts, owner, all-content access, group-inherited and overridden roles, non-member `404`, unset and invalid `min_role`, and `AnalyticsExtensionsEntryPointTests`, which scans the backend for any reference to `ANALYTICS_EXTENSIONS` outside `boards/hooks.py` and `boards/permissions.py`.
- `boards/tests/test_card_detail_extensions_2212.py` covers the card sections the same way (role matrix with call counts, fail-closed `min_role`, absent inputs, `404` parity, no other read calls an extension) plus `CardDetailExtensionsEntryPointTests`, the sibling scan for `CARD_DETAIL_EXTENSIONS`.

- `boards/tests/test_card_extension_edit_2452.py`: the edit's role matrix against every `edit_min_role`, the one `404` body, absent inputs, rollback, and the frame's audience.

**Card extension edit:**

- `edit_min_role` missing, `None` or invalid means `admin`; below member is raised to member; it is never below `min_role`; one that raises means nobody.
- The history row names no extension, field or value. `section()` may narrow by user and an extension may be uninstalled, so OSS cannot tell later who was allowed to see it. An extension that needs an audit trail keeps its own.
- Exception text from an extension's `section()` or `update()` never reaches a response or a log, a validation error's included. An extension's own failing `on_commit` callback is logged.
- There is no MCP edit tool.

Card sections are never on MCP, export, the public share, the card payload or `/full/`.

## Rule 20: Analytics replays are admitted through one gate on every transport

*Since 1.3 (#2428).* Every request that replays a board's history through
`flow_metrics.load_*` takes a slot from
`boards.services.analytics_admission.analytics_slot` first, on every
transport, and counts its movement rows against one budget: held rows against `ANALYTICS_MAX_MOVEMENTS`, rows a pass folds and drops against a fixed ceiling of `STREAMED_ROWS_MULTIPLE` times it.

The order is fixed: authorize the board (Rule 7's `404`), validate parameters
(`400`), then take the slot, so a refusal never answers for a board the caller
cannot see.

The slot:

- It is keyed on the user (`user.pk`, never the token).
- It is released in `try`/`finally` (also when putting the session setting back raises).
- It is counted in-process and never in the cache.
- An absent or anonymous user is never admitted. No caller is exempt, site admins included.

The deadline:

- An admitted request runs at most `ANALYTICS_MAX_SECONDS`: every query it starts inside the slot checks the deadline first and, on PostgreSQL, runs under a `statement_timeout` of the time left (never looser than the session's own).
- `Ticket.count_rows` reads the clock every `DEADLINE_CHECK_ROWS` rows; past the deadline the request ends with `AnalyticsTimedOut` and the same `finally` frees the slot.
- A REST request whose client disconnects ends at the same checks with `AnalyticsAbandoned` (#2846, `visiban/client_disconnect.py`).
- That signal is an addition, never the bound: with no signal (MCP, a direct caller) the deadline applies alone. Tests: `test_analytics_disconnect_2846.py`.
- A direct caller's fresh counter has a deadline too.
- The summary's extension panels are optional work (#3617): past the deadline they are dropped, and the core data, which must itself be on time, is still sent. `Ticket.allow_finish` gives that last step `FINISH_SECONDS`; nothing else extends a deadline. Tests: `test_analytics_panel_time_limit_3617.py`.

The refusal bodies (`analytics_busy` `503`, `analytics_timeout` `503`,
`analytics_too_large` `422`) and `Retry-After` are constant: no counts, limits or
queue positions.

| Surface | Entry point | Enforcement |
|---|---|---|
| REST | `boards/views/analytics.py` `BoardAnalyticsMixin`: `summary`, `analytics`, `metrics_cycle_time`, `metrics_swimlanes`, `metrics_throughput`, `metrics_cumulative_flow` (with and without `date`), `metrics_wip_age`, `metrics_dwell`, `metrics_blocked`, `metrics_attention`, `metrics_overview`, `metrics_forecast` | `_analytics_slot(request, board, "<action>")` after `get_board_for_user` and parameter validation; waits a bounded time, then `503` |
| REST | `boards/views/boards.py` `BoardViewSet.dimension_matrix` (#3607) | The same `_analytics_slot` after `get_board_for_user` and parameter validation (the cursor included). It reads no movement rows, so the slot and the deadline bound it, not the row budget. Tests: `boards/tests/test_dimension_matrix_limits_3607.py` |
| MCP | `mcp_server/tools.py` `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast` | `analytics_slot(..., wait=False)` after `_resolve_board` and argument validation, inside the tool body; refusals through `_error_payload` |
| Direct service callers (enterprise, management commands) | `boards/services/flow_metrics.py` `_movement_rows`, `analytics_admission.row_counter` | With no active slot, each read gets its own fresh budget and deadline |

**Direct service callers:**

- With no active slot, each read (`_movement_rows`, `_deciding_rows`, `_attach_wait`, the block-row reads) gets its own fresh counter at `settings.ANALYTICS_MAX_MOVEMENTS` (and its streamed ceiling) and a deadline of `settings.ANALYTICS_MAX_SECONDS`.
- It raises `AnalyticsTooLarge` or `AnalyticsTimedOut`, never unlimited, so a call with no slot can hold about twice the budget across its reads.
- A direct caller should take `analytics_slot` so the reads share one ticket.
- Every loop over movement or gate-transition rows (`_movement_rows`, `_deciding_rows`, `_attach_wait`) calls `row_counter().count_rows(n, held=...)`, and so must any new loop over card history rows.

**Counted per process.** The counters are module globals, so they bound one
process.

- Since 1.3 the shipped proxies send the REST actions above to a second process (`ANALYTICS_PROCESS_ACTIONS` in `analytics_admission.py`, the analytics process), while MCP tools stay on the main one.
- A pod can therefore compute up to `2 × ANALYTICS_MAX_CONCURRENT` replays at once, and one user can hold `PER_USER_MAX_IN_FLIGHT` in each process. That is the intended bound: each process has its own memory and CPU, and each limit still holds inside it.
- A proxy without the route keeps everything in one process, as before.
- A new gated REST action must join `ANALYTICS_PROCESS_ACTIONS` and every proxy copy of its regex (`boards/tests/test_analytics_process_routing_2881.py` scans every non-test, non-`mcp_server` module under `backend/` for `analytics_slot` calls and fails until it does).

Tests: `boards/tests/test_analytics_admission_2428.py` (`CoveragePinTests`
fails when a REST analytics action that calls `flow_metrics.load_*` is not
gated, plus the busy, too-large, order, release and absent-input tests) and
`mcp_server/tests/test_mcp_flow.py` (`McpCoveragePinTests` fails when an MCP
tool that calls `flow_metrics.load_*` does not open `analytics_slot`;
`FlowToolsAdmissionTests` covers the refusals; both run only with
`MCP_SERVER_ENABLED=true`).

## Rule 26: Preview as… never resolves the subject's identity for content reads

*Since 1.3 (#3202).* A board admin's **Preview as…** describes how the board
renders for a member. It never reads as that member: the board's content stays
the admin's own read, rendered read-only (as a viewer).

- Only two of the subject's settings are read (`show_column_rules`, `advanced_filters_open`), and only into the descriptor.
- Nothing scoped to the subject's identity is resolved: cross-board links (`children_for_viewer`, `rollups_for_viewer`, `board_flows_for_viewer`), saved filters, stars, notifications and `PER_USER_EVENTS`.
- No session, token or WebSocket ticket is ever issued for the subject.
- A subject that can't be previewed (admin, owner, site admin, deactivated, not on the board, the caller) answers one `404` (Rule 7).
- An all-content user answers that `404` to a caller who reads all-content access (`reads_all_content_access`). For every other caller their role on the member list decides, and `resolve_subject` clears the flag on the in-memory subject so the descriptor goes no further than that role (Rule 13).
- An absent subject is the explicit `default` sentinel, never the caller (#1075).

| Surface | Entry point | Enforced via |
|---|---|---|
| REST | `boards/views/boards.py` `BoardViewSet.preview`, `BoardViewSet.preview_history` | `boards/services/board_preview.py` `resolve_subject` and `build_descriptor` |
| WebSocket | `accounts/ws_auth.py` `issue_ws_ticket` | Mints a ticket for the authenticated caller only; the preview flow calls no ticket, session or token issuer, so the client keeps its own socket and its own `PER_USER_EVENTS` |
| MCP | `mcp_server/tools.py` | Not enforced by code today: no preview tool exists |

**REST:**

- There is one `SubjectNotPreviewable` → `404` for every refusal.
- `build_descriptor` reads the two settings off the subject row and returns plain values; the view serializes it with `BoardPreviewDescriptorSerializer` and never passes the subject as `request.user` or as a serializer context reader.
- Board admins and all-content users only (`PREVIEWER_ROLES`: `admin`, `site_admin`), `403` below admin, `404` without access.
- The refusals share status and body; their query counts differ (an inactive account, a site admin or the owner is refused before the role lookup), which only a board admin could observe, about ids they can already see as members.

**MCP:** every tool resolves the token's own user. A preview tool added later must go through `resolve_subject` / `build_descriptor`, add a test, and update this row.

Tests: `boards/tests/test_board_preview_3202.py` (role × field, uniform `404`, absent input, no notification, activity or event written, history admin-only, the shared column-rules case table).

## Rule 28: An admin-only swimlane field's thresholds reach board admins only

*Since 1.3 (#2217).* A swimlane custom field's definition (name, type, choices,
the `is_admin_only` flag itself) reaches every board role: that is the 1.x
contract.

- Its values, when `is_admin_only` is true, reach `admin` and `site_admin` only, and so does its threshold config (`threshold_direction`, `threshold_warn`, `threshold_alert`, `threshold_warn_days`, `threshold_alert_days`, and since #2219 `threshold_low_alert`, `threshold_low_warn`, `threshold_high_warn`, `threshold_high_alert`, `threshold_warn_date`, `threshold_alert_date`).
- The list is `THRESHOLD_DEFAULTS` in `boards/models.py`: a new threshold column goes there, or every gate below passes it on.
- Every other reader gets the eleven keys with their "off" values, so the response shape does not depend on the role.
- An unknown role redacts, and so does a definition that does not say `is_admin_only: false`.

Why it is a rule: a threshold states what the admins consider a bad value for a
field whose values they chose not to share, and one definition reaches readers on
five transports, so a gate on one of them only moves the leak.

The shared implementation is `boards/permissions.py`
`without_admin_only_lane_thresholds` (one definition) and
`without_admin_only_lane_threshold_config` (an event payload of either shape).

| Surface | Entry point | Enforced via |
|---|---|---|
| REST list, retrieve and write responses | `boards/views/swimlane_custom_fields.py` `SwimlaneCustomFieldDefinitionViewSet` | `SwimlaneCustomFieldDefinitionSerializer.to_representation` with `context["role"]` |
| REST list ordering | the same viewset's `ordering_fields` | The threshold fields are not listed: sorting by them would reveal their order |
| REST full board | `boards/views/boards.py` `BoardViewSet.full` | The nested serializer, with the role the view puts in the context |
| Board WebSocket | `boards/consumers.py` `BoardConsumer.board_event` | The event helper with the subscriber's re-resolved role, after the access re-check, on `LANE_FIELD_DEFINITION_EVENTS` (`swimlane_custom_field.created`, `.updated`, `.reordered`, `.bulk_updated`) |
| Change feed | `boards/serializers.py` `BoardEventSerializer.to_representation` | The event helper with the reader's role and `shareable_swimlane_field_ids`: the field's current flag decides, so a row stored while the field was shared does not replay its thresholds |
| Outbound webhooks | `webhooks/dispatch.py` `_deliver` | The change feed's serializer at the fixed `viewer` role |
| Broadcast writers | `boards/views/swimlane_custom_fields.py` `perform_create`, `perform_update`, `reorder`; `boards/services/lane_field_tiers.py` `materialize` | Opt in to the unfiltered row with `BROADCAST_PAYLOAD_CONTEXT_KEY`, so admins' open tabs keep the config; the consumer and the feed redact it |
| Board and group export | `boards/views/import_export.py` `_json_export_sections`, read by `_write_json_export` (`BoardImportExportMixin.export`) and `_json_export_document` (`boards/views/group_bundle.py` `export_group_bundle`) | An admin-only definition is left out of a non-admin's file whole |
| Public share link | `boards/views/share.py` | Carries no swimlane field definitions |
| My view sort (#2705) | `boards/services/lane_view.py` `_fields` | Carries no thresholds. An admin-only field is refused as a sort below admin, with the same `400` as a missing field; its name is not stored in the row, and is not returned after a demotion |
| MCP | `mcp_server/tools.py` | Returns no swimlane field definitions |

**REST list, retrieve and write responses:**

- `context["role"]` is set in `get_serializer_context`; writes are admin-only.
- The `reorder` response is the unfiltered event payload, after `_require_admin`.

A new surface that serializes a swimlane field definition (a bundle export, a
template, a copy) resolves the reader's role and calls the shared helper, or
leaves admin-only definitions out.

Tests: `boards/tests/test_swimlane_field_thresholds_2217.py` (role matrix on
every surface, absent role and absent flag) and `webhooks/tests/test_dispatch.py`
`RedactionParityTests`.

## Rule 29: A HEAD request is the GET of the same URL

*Since 1.3.* A `HEAD` request runs the code a `GET` runs, needs what the `GET`
needs, answers with the same status and headers, and changes nothing a `GET`
would not change. This holds for every credential (session, personal access
token, API auth token) and in demo and maintenance mode. On a REST endpoint,
`OPTIONS` answers with a description and doesn't run the handler.

Why it is a rule: HTTP defines HEAD as a GET without a body, so views and
permission checks need one read method.

The shared implementation is `visiban/middleware.py` `HeadAsGetMiddleware`. It
sits ahead of every middleware that reads the method, so no view opts in and
none can opt out.

| Surface | Entry point | Enforced via |
|---|---|---|
| REST, extension routes included | Every view the URLconf routes to | `HeadAsGetMiddleware`; the view, its permission classes and `accounts/authentication.py` `baseline_scopes_for` see `GET` |
| Plain Django views (allauth pages, the Django admin, media, health probes) | Every view the URLconf routes to | `HeadAsGetMiddleware` |
| Demo and maintenance mode | `visiban/middleware.py` `DemoModeMiddleware`, `MaintenanceModeMiddleware` | Run after `HeadAsGetMiddleware` |
| `OPTIONS` on REST | DRF `APIView.options` | Answers with the endpoint's metadata; the handler does not run |
| Static files | WhiteNoise, ahead of `HeadAsGetMiddleware` | Serves files only |
| MCP | `mcp_server/asgi_mount.py` | Outside Django. A tool call is a JSON-RPC `POST`; `OPTIONS` answers the CORS preflight |
| WebSocket | `visiban/asgi.py` | No request method; the consumers accept no writes |

- `accounts.E011` fails startup if `MIDDLEWARE` drops the middleware or places it after one that reads the method.
- A view tests `request.method == "GET"` for the read and needs no `HEAD` case. A `head` method defined on a view is not called.
- The body of a streaming response runs after the middleware has returned, so it must not branch on the method.

Tests: `boards/tests/test_head_requests.py` walks the URLconf and compares `HEAD` with `GET`.

## Rule 32: A request log holds a route-shaped path, never the URL as sent

*Since 1.2.1 and 1.3.* A request line, and a log record from a request logger,
holds a route-shaped path. A path segment is written as sent only when it is a
fixed word or a plain integer id. Any other segment is `*`, or the rest of the
path is cut to `*`. The query string and the referrer are left out. When no path
can be worked out, none is written.

Why it is a rule: some URLs carry a credential (share links, invite links,
email-confirmation and password-reset keys, WebSocket tickets). Logs are read
and copied by more people than may use those credentials.

The shared implementation for the backend is `visiban/request_log.py`
(`route_shape`, `shape_text`). `BoardsConfig.ready()` in `boards/apps.py` calls
`install()`, so it covers every way of starting a process that loads Django.
nginx can't call it, so each nginx config has its own map and log format. The
nginx paths below are relative to the repository root.

| Surface | Entry point | Enforced via |
|---|---|---|
| Daphne access log, HTTP and WebSocket lines, the analytics process and MCP included | `daphne/server.py` `Server.log_action` (Daphne package) | `visiban/request_log.py` `_wrap_log_action`: passes on only `ACTION_FIELDS`, with the path through `route_shape` |
| `runserver` request lines | The same `Server.log_action`; `django.server` for the WSGI development server | `_wrap_log_action`; `RequestPathFilter` |
| Django, Channels and Daphne request loggers, tracebacks included | The loggers named in `visiban/request_log.py` `REQUEST_LOGGERS` | `RequestPathFilter` |
| JSON log format (`LOG_FORMAT=json`) | `visiban/log_format.py` `JsonFormatter.format` | A request is written as its method and URL pattern; a traceback from any logger goes through `shape_text` |
| nginx, Compose with TLS | `nginx/app.conf.template`, every `server` block | `map $visiban_log_path`, `log_format visiban`, `access_log`; `error_log` at `emerg` |
| nginx, Compose over HTTP | `nginx/app-http.conf.template` | The same |
| nginx, frontend image | `frontend/nginx.default.conf` | The same |
| nginx, Helm | `helm/visiban/templates/frontend-configmap.yaml` | The same |

- A new route needs no entry in the backend. A new first path segment, or a new one directly under `/api/`, `/api/v1/` or `/ws/`, needs one in the map of all four nginx configs; until then nginx writes `/*` for it.
- A new logger that writes a request path is added to `REQUEST_LOGGERS`, or writes `route_shape(path)` itself.
- A new server, proxy or nginx `server` block that ships with Visiban uses the same format.
- nginx error lines quote the request and the referrer in a fixed format, so a `server` block writes them only at `emerg`.

Tests: `boards/tests/test_request_log.py` covers the shaping, the filter, the
JSON traceback, every route with a parameter and a real Daphne process.
`boards/tests/test_request_log_nginx.py` checks that the four configs agree and
runs their map against every route. `scripts/check-nginx-security-headers.sh
--runtime` reads the log of a running nginx, and section 4h of
`scripts/helm-structure-check.sh` checks the rendered chart.

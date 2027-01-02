# Export boards as JSON or ZIP over the API

Download a board as JSON, or as a ZIP with its files.

**Why it matters:** JSON and ZIP carry far more than CSV when you import again, so check what each one carries.

## `GET /api/v1/boards/{id}/export/?format=json`
Export the board as JSON (`application/json`). Same permissions as CSV: board membership and the `export_min_role` threshold, which owners and site admins always bypass.

**Rate limit:** 20 exports/hour per authenticated user (scope: `board_export`). Exceeding the limit returns `429 Too Many Requests`.

**Response shape:**

The top-level `schema_version` is always `2` in every export since 1.0.0-rc.11, so in every 1.x release. The importer reads versions 0 (pre-1.0, no field present), 1, and 2. Version 2 adds `archived_at` per card, `movement_type`, movement `notes`, and comment `created_at`.

Version history: a key that is removed, renamed, becomes required or changes meaning bumps `schema_version`; an additive key that an older importer ignores and a newer one defaults stays in the current version. Every earlier version stays importable.

| `schema_version` | Written by | Change |
|---|---|---|
| 0 | pre-1.0 releases before 1.0.0-rc.9 | No `schema_version` key. |
| 1 | pre-1.0 only: `seed_template_boards --export` and the seed files of 1.0.0-rc.9 and rc.10 | Board, columns, swimlanes, labels and cards, with assignees and activity |
| 2 | 1.0.0-rc.11 and later, so every 1.x release including 1.0.0 | Adds `archived_at` per card, `movement_type`, movement `notes` and comment `created_at` |

**Yes, but:**

- **Version 1:** no released 1.x version writes it.
- **Version 2:** every later key is additive within 2.

Since 1.3 the payload also carries the staleness keys, followed by these keys:

- `allowed_priorities` (list of priority values, deprecated like the board field);
- `enforce_wip_limits`, `enforce_wip_hard`;
- `card_density` (`comfortable`, `standard` or `dense`);
- `show_wip_at_limit` and `show_row_chip_field_names`, then `always_show_column_rules` (since 1.3);
- `per_swimlane_field_order` (since 1.3), and on each swimlane `custom_field_order`: that swimlane's own field order as swimlane field **names**, or `null`. A non-admin's file leaves out the names of admin-only fields. Import drops a name the file does not define, and ignores the orders unless `per_swimlane_field_order` is `true`.

The staleness keys are `staleness_threshold_days` (1 to 36500 with a stored `0` kept) and `stale_warning_pct` (0 to 100); see the Staleness paragraph under [Export and import](board-custom-fields.md#export-and-import). That section also covers what the export carries for entry requirements, `allow_assignee_override` and column staleness. The additions are additive: `schema_version` stays `2`.

Import restores them, validated as the board `PATCH` validates them: a value out of range or of the wrong type fails the import with `400` naming the key, and an absent or `null` key keeps the default, which is how an earlier export imports. `export_min_role` is never exported, and an import ignores it if a file carries it: the imported board starts at the default. See [What a JSON backup carries](../features/export-import.md#what-a-json-backup-carries).

Each card also carries `movements` (`{from_column, to_column, from_swimlane, to_swimlane, moved_by, moved_at, notes, movement_type}`, one per `CardMovement`) and `activities` (`{event_type, from_value, to_value, actor, created_at}`, one per `CardActivity`) arrays, mirroring the [movements](cards.md#history) and [activities](cards.md#history) endpoints. `moved_by`/`actor` are usernames, not user objects, and `null` once the acting user is deleted. All keys added below are additive; `schema_version` stays `2`.

- **`imported_from_username`** (since 1.2): on both movements and activities; `null` for history recorded on the board, and the source username for a row that came from an earlier import. Each card's `comments` (`{author, body, created_at}`) carry it too, with the same meaning.
- **`edited_at`** (since 1.3): on each comment, `null` if never edited. On import a missing `edited_at` is `null`; a present one must be `null` or a string naming a real date or time, otherwise the import fails with `400`.
- **`body_format`** (since 1.3): on each comment, `"plain"` or `"markdown"`. On import a missing or `null` `body_format` is `"plain"` and any other value than those two fails the import with `400`. A `"markdown"` body that breaks the [rich comment rules](cards.md#rich-comments) is kept word for word but stored as `"plain"`, so nothing in it renders.
- **`item_text`** (since 1.3): on each activity; `null` except as follows. It holds the checklist item's text on `checklist_item_assigned` and `checklist_item_due_changed` entries, the custom field's name on `custom_field_changed` entries and on the dimension plan entries, and the other card's title on `relation_added` and `relation_removed` entries. On import a missing `item_text` is `null`; a present one must be `null` or a string of at most 500 characters, otherwise the import fails with `400`.
- **`assigned_by`** (since 1.3): on each activity, the username of who assigned the card on an assignee `override_used` entry, `null` otherwise. Import ignores it: like `actor`, history is not attributed to an account on the file's word, so an imported override entry names no assigner.
- **`column_name`** (since 1.3): on each activity, the name of the column the override applied to (a move's destination, otherwise the card's own column) on an `override_used` entry, `null` otherwise. Import restores it on `override_used` entries only; a present value must be `null` or a string of at most 255 characters, otherwise the import fails with `400`.
- **`value_type`** (since 1.3): on each activity, `"person"` on a `custom_field_changed` entry of a [person field](board-custom-fields.md#person-fields-since-13), whose `from_value` and `to_value` are then usernames; `null` otherwise. On import it must be `null` or a string, otherwise the import fails with `400`.
- **Deleted columns and swimlanes** (since 1.3): a movement whose column or swimlane was deleted carries its recorded name instead of `null`.

On import with `history` on, every movement and activity entry is recorded under the importing user and keeps the file's time. Its source name is kept as text in `imported_from_username`: the entry's own value when the file has one (a re-exported import), otherwise its `moved_by` / `actor`, or `""`.

Only `assignee` is resolved to an account; source names never are. `imported_from_username` must be a string or `null`, at most 150 characters, with no NUL characters.

Since 1.2, import also restores each card's `created_at`, whatever the `history` option, if it is not in the future and, with `history` on, not later than the card's first imported history entry (movement, activity or comment).

Otherwise, or when the field is absent or unusable, the card is dated to the import. A bad `created_at` does not reject the file.

Comments (with `comments` on) work the same way since 1.2: each is posted under the importing user, keeps the file's `created_at`, and keeps its source name in `imported_from_username`: the comment's own value when the file has one, otherwise its `author` (a string; any other value is ignored), or `""`. An `author` is never resolved to an account, and one over 150 characters is cut to 150. The same `imported_from_username` validation applies.

Since 1.2 the payload also carries the board's `custom_fields` schema and each card's `custom_field_values`, keyed by field name. Both are **additive**: `schema_version` stays `2`. JSON import restores both (see [Custom fields on import](board-import.md#custom-fields-on-import)).

Since 1.3, the value of a [person field](board-custom-fields.md#person-fields-since-13) is the person's username, on cards and swimlanes. Ids differ between servers, so the file never carries one. A person who has left the board or been deactivated is still written as their username, although the app shows them as "Former member", so that an import can match them again. Only a deleted account is written as `Former member`. A release before 1.3 refuses a file that defines a person field.

Since 1.3 each card also carries `custom_field_values_changed_at`, keyed the same way: when each value last changed, as an ISO 8601 timestamp or `null` when unknown. JSON import restores it with the value, so a moved board keeps each dimension's age in state; a missing, malformed or future time imports as `null`.

A file without the key imports every value with `null`. CSV export and import do not carry it.

Since 1.3 each card also carries `dimension_plans`: `{ "<dimension name>": { "owner": "<username>" | null, "next_action": "<text>", "target_date": "YYYY-MM-DD" | null } }`, one entry per planned [dimension](../features/dimension-fields.md#dimension-fields-13). Additive; `schema_version` stays `2`. Plans [hidden](../features/dimension-fields.md#turn-a-dimension-off) because the field's `is_dimension` is off are not exported: turn it on first to include them.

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

Also since 1.2, each swimlane object carries `custom_field_values` (keyed by [swimlane custom field](board-swimlanes.md#swimlane-custom-fields-since-12) name), and a top-level `swimlane_custom_fields` array carries that schema. They are separate from the card-level keys because they are independent per-board sets on different objects.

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
- Entries are validated like a card's lists (same per-entry caps, text limits, timestamp rule and block `reason` rule, and they count toward the 50,000-row and 1,000-username limits). An entry without `blocks` or `gate_transitions` (a file from an earlier 1.3 build or before) still imports.
- `card_uid` must be `""` or 16 lowercase hex characters, `card_title` at most 500 characters, and the array holds at most 10,000 entries. A malformed entry makes the import fail with `400` naming it.

Since 1.3, a top-level `relations` array, last in the payload, carries the board's [card relations](cards.md#relations-since-12): `{from, kind, to}`, where `kind` is `blocks` ("`from` blocks `to`") or `relates_to` (symmetric, written lower card id first), and `from` / `to` are **0-based indexes into this file's `cards` array**.

A card in the file has no other key (no id or UID, and titles need not be unique, even within a swimlane), but the importer creates cards in file order, so an index names the same card on the new board. This follows the file's other cross-reference, a gate transition's `movement_index`.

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

Since 1.3, a top-level `members` array, after `relations`, lists the board's direct members as `{"username": ..., "role": ...}`, sorted by username, where `role` is `admin`, `member`, `collaborator` or `viewer`. It carries what `/full/` `members` already shows every reader of the board, so every role that may export gets it: no email, no moderator or site-admin flag, and only direct memberships of active accounts (not access through a group, the owner's implied access or all-content access). Additive: `schema_version` stays `2` and an importer that predates it ignores it.

On JSON import the list is ignored unless the import option `import_members` is `true` (see [Import options](board-import.md#import-options)). With it, each entry is matched by username, case-insensitively, against the same pool as assignees (Rule 5: the importer, people who share a board or group with them, and the target group; any active account for a site admin or an all-content user), never by email.

- A matched person is added with the file's role, except that `admin` is added as `member`: an import never grants admin, so promote people afterwards under **Members**.
- No membership is written for the importer (who stays the board's admin), for a person with all-content access when a site admin or a user with all-content access imports, or, when importing into a group, for a person whose group role already gives them that role or higher on the board.
- Each person added gets the same `board_invite` notification as an ordinary member add, with the same opt-out.
- `members` must be an array whether or not the option is on (otherwise `400`). With the option on it may hold at most 1,000 entries (otherwise `400` with code `limit_exceeded`); off, its length is not limited, because nothing reads it.
- Its entries are lenient: one that is not an object, has no username, names a role outside the four, or repeats an earlier username is skipped and counted.

The design and its threat model: [Decision record](../adr/0021-member-export-import.md#member-export-import) (accepted 2026-12-26).

`import_summary.notices` (since 1.3, JSON import only) is an array of strings: facts about the restore that lost nothing from the file. It currently holds one entry, that the board's export restriction (`export_min_role`) was reset to the default because a file does not carry it. Unlike `warnings`, it is present on every JSON import; clients should ignore unknown entries.

Since 1.3 both export formats fetch cards and their related rows (movements, comments and the rest) from the database in chunks of 500, not the whole board at once.

- **CSV** (since 1.3): the response is also streamed, one chunk of cards at a time, so the memory used to build it is bounded by the chunk rather than the board (bytes a slow client has not yet read still wait in the reverse proxy's or server's buffer). The response has no `Content-Length` header.
- **JSON** (since 1.3): the document is written one card at a time to a temporary file on the server, and the response starts only when the file is complete. The cards held in memory at once are bounded by the chunk rather than the board (the card id list, `relations`, `members` and the other sections are still held whole), and an error on any card is still an error status, never a cut-off `200`. A larger export is on disk while it is built and sent, and that file is removed when the export ends. The response carries `Content-Length`, so a download that stops early is seen as incomplete. `board.json` in an [export with files](#get-apiv1boardsidexportformatzip) is written the same way.
- **`deleted_card_history`** (since 1.3): four queries when every record type has fewer than 500 rows. With more, one light query per record type reads the row ids first, and the entries are then read and written in groups of cards that together hold about 500 rows.
- **Query count:** a board of 500 cards or more adds one query for the ordered list of card ids and, per further chunk, one card query plus one per related collection.
- **Concurrent changes:** no snapshot is held across chunks, but cards come in the order of that id list, so no card appears twice and a card that exists throughout the export is never skipped, even if cards move meanwhile. A card deleted while the export runs may be left out, and one deleted after it was exported is not also listed in `deleted_card_history`.
- **Size:** there is no size limit, so a board that exported before still exports.

A streamed CSV cannot change the `200` already sent if an error (a database outage, for example) follows the first chunk. The server logs `CSV export of board <id> failed after the response started` and stops without terminating the body, so the download stays unfinished until the client or reverse proxy times it out, and fails. Treat a CSV download that did not complete as incomplete.

A reverse proxy must speak HTTP/1.1 to the backend to detect a response cut off by a server restart. The bundled nginx (1.30) does by default, while with HTTP/1.0 upstream, a streamed body ends when the connection closes and a partial file can look complete (set `proxy_http_version 1.1` on an older nginx). An error in the first chunk is still a `500`.

Since 1.3, each column object also carries its [policy](board-columns.md#column-policy-since-13) (`null` when it has none). Additive: `schema_version` stays `2`, and JSON import restores it after checking it like the column API does.

Since 1.3, the payload also carries the board's `parent_name_singular`, `parent_name_plural` and `cards_can_have_children`. Additive: `schema_version` stays `2`.

- JSON import restores them on the new board, applying the same rules as a `PATCH` (names are trimmed, at most 24 characters, and refused with `400` if they contain control, zero-width or bidi characters; `cards_can_have_children` must be a boolean).
- A file without the keys imports with the defaults (empty names, flag off). See [Export & import](../features/export-import.md#export-import).
- CSV import and export carry no board settings and are unchanged.
- Parent/child links, planned children (`needed_at_column`, `planned_released_at`), the removed-link record and `default_child_board` are not in a single board's export, so an imported board with the flag on starts with no links. [A group's export](groups.md#group-export) carries them between its boards (see [Decision record](../adr/0020-parent-links-export-import.md#parent-links-export-import)).

Since 1.3, the payload also carries these board settings, all additive (`schema_version` stays `2`; a file without the keys imports with the defaults):

| Key | Carried as | On import |
|---|---|---|
| `time_zone` | IANA name or `null` | Must be a tz database name, as on `PATCH` |
| `default_preset` | `"classic"`, `"default"` or `null` | Anything else is `400`. |
| `commitment_column` | the column's **name** or `null` | Re-keyed to the new column's uid |
| `swimlane_rollup_field` | the custom field's **name** or `null` | Re-keyed to the new field |
| `class_of_service_field` | the custom field's **name** or `null` | Re-keyed to the new field |
| `health_status`, `health_status_note` | the manual pin and its note | Same rules as `POST health-status/` |
| `health_review_days` | `1` to `365` or `null` | Otherwise `400`. |
| `health_auto_enabled`, `health_off_track_cards` | boolean, `1` to `1000` | Otherwise `400` |

Limits and exceptions:

- **`time_zone`:** `""` or `null` is UTC; any other value that is not a tz database name is `400`.
- **`commitment_column`:**
    - A name that is not one of the file's columns, or names a done column (the `PATCH` refuses it), is left unset and counted in `import_summary.skipped.board_settings`.
    - A name that resolves is recorded in `BoardSettingChange` with the importer as actor (since 1.3).
- **`swimlane_rollup_field`:** a name that is not a number field of the file's `custom_fields` is left unset and counted in `skipped.board_settings`.
- **`class_of_service_field`:** a name that is not a dropdown field of the file's `custom_fields` is left unset and counted in `skipped.board_settings`, and so is each column `class_wip_limits` entry that is not one of its choices.
- **`health_status`, `health_status_note`:**
    - The note is whitespace-flattened and at most 280 characters (`400` otherwise), and is dropped when `health_status` is `null`.
    - The pin is attributed to the importing user and time; no health history is imported.
- **`health_auto_enabled`, `health_off_track_cards`:** with auto health on, the computed status is calculated once the cards exist.

Each swimlane also carries `default_team`, the usernames of its [default team](../features/export-import.md#export-import) in team order, limited to people still listed as active, non-viewer members of the board. Every board role that may export sees it, because the swimlane read already shows the team to every role.

- On import, usernames are matched case-insensitively against the same pool as assignees (people the importer shares a board or group with); an unmatched name is dropped and counted in `import_summary.skipped.team_members`.
- A list over 50 names, a name over 150 characters, or a non-list, is `400`. The names count toward the 1,000 distinct-username limit of the import.
- A matched person who is not (yet) a member of the new board is stored but inert until they are added, since readers that act on the team (pre-assignment, the chooser, the Edit swimlane warning) filter it by the board's member list. The swimlane's `default_team` field still lists the stored person, as it does for a member who was later demoted.

**Computed values (since 1.3).** The export carries a top-level `computed_values` array, before `cards`, with the board's [computed value definitions](board-computed-values.md#computed-values-since-13) in position order, swimlane values and Summary widgets alike: `{label, aggregate, field, card_scope, scope_label, scope_columns, filter_mode, placement, group_by, group_field, show_on_share_link}`.

- `group_by` and `group_field` are since 1.3, as is `show_on_share_link`, a boolean. Import honors only a real `true` on a swimlane value; a file written without the key imports with it `false`.
- `field` and `group_field` are card custom field **names**, `scope_label` a label name and `scope_columns` a list of column names (each `null` or `[]` when unused).
- The file carries no ids, and the numbers are not exported.
- Additive: `schema_version` stays `2`, a file without the key (or with `null`) imports with no computed values, and an older importer ignores it.

JSON import matches every name only against the file's own fields, labels and columns, as created on the new board; other keys such as ids are ignored. The rules:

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
- An empty `label` is derived as on create, and an omitted `aggregate`, `card_scope`, `filter_mode`, `placement` or `group_by` takes the create default (`sum`, `all`, `follow`, `swimlane`, `swimlane`), so an older file without `group_by` imports as swimlane values. `group_field` is ignored unless `group_by` is `"field"`.

Since 1.3, the payload also carries the board's [`card_sections`](board-settings.md#card-sections-since-13), with all eight keys. Additive: `schema_version` stays `2`.

- JSON import validates it as a `PATCH` does: an unknown key, a non-boolean value or a non-object is `400` (code `invalid_import`). Keys missing from the file's object, and a file without `card_sections` (or with `null`), import as `true`.
- Export writes `child_cards` as the board's `cards_can_have_children`. Import ignores the file's `child_cards`, whatever its value, and never fails because of it.
- Card values are exported whatever the switches say.
- A file with `dimensions` off and an entry requirement with operator `satisfied`, or a stage track, imports with `dimensions` turned back **on** and a warning in `import_summary.warnings`, rather than being refused.
- CSV import and export do not carry it.

Since 1.3, the payload also carries `enforce_weight_limits` and `weight_limits_suspended` (booleans), so a board whose [weight limits were switched to card counts](board-columns.md#weight-limits-since-13) imports switched and can still be restored. Additive: `schema_version` stays `2`, and a file without them (or with `null`) imports with weight limits enforced and not switched.

JSON import refuses (`400`, code `invalid_import`) a non-boolean value, and `weight_limits_suspended: true` unless `enforce_weight_limits` is `false`. CSV import and export do not carry them.

- **Restore after an import:** restoring the weight limits on an imported board turns `enforce_weight_limits` on, so every column and swimlane weight limit is enforced again. The file does not say whether only a swimlane's own limit was enforced before the switch.
- **Files from a 1.3 alpha:** they also hold `weight_limits_restore_enforcement`. Import ignores it, whatever its value. `schema_version` stays `2`: no stable release wrote that key.

Not exported: health history, the setting-change log and the override log. A duplicate made through export and import carries the same settings; `skipped.team_members` and `skipped.board_settings` are additive keys on `import_summary.skipped`.

Since 1.3, each swimlane object also carries its [limits](board-swimlanes.md#swimlane-limits-since-13): `wip_limit`, `weight_limit`, `limit_enforcement`, and `limit_columns`, the names of the columns that count (or `null` for the default, every column not marked done). Names, not ids, because the file keys columns by name and an import creates new ids.

All four are additive (`schema_version` stays `2`); JSON import restores them without enforcing them. A `limit_columns` name that is not one of the file's columns, an empty list, a limit below `1`, or a `limit_enforcement` other than `"block"`, `"hard"` or `null` is a `400`.

Since 1.3, the export carries [sub-columns and tracks](cards.md#gated-stages-and-gate-transitions-13-1102) and dimension fields, all additive (`schema_version` stays `2`; an older file without the keys imports as a plain board):

- Each column carries `sub_columns` (the ordered sub-column names; `[]` for a plain column) and `tracks` (the names of the dimension fields bound to the stage, in order). Each swimlane carries `not_applicable_tracks`, the names of the dimension fields the lane is exempt from. Each `custom_fields` entry carries `is_dimension` and `choice_resolutions` (choice name to `satisfied` or `not_applicable`).
- Each card carries `gates_passed` (its sub-column index, `0` to the column's sub-column count minus one; larger or non-integer values are a `400`) and `gate_transitions`, its gate history oldest first (`{kind, from_index, to_index, column, sub_column, reason, cause, actor, created_at, imported_from_username, movement_index}`). `movement_index` is the position of the movement that caused the transition in the same card's `movements` array, or `null`.
- Each movement carries `from_gates_passed`, `from_gates_open` and `to_gates_passed` (integers `0` to `4`, or `null` for a move that did not touch a column with sub-columns; anything else is a `400`). A card creation in a column with sub-columns counts as touching it and carries `to_gates_passed: 0` (since 1.3); creations recorded before that change export `null`.
- Since 1.3, each movement also carries `to_sub_column`, the name of the sub-column it entered as of the move (not its current name), or `null`. Import keeps it as text, only beside a `to_gates_passed`. A file without it imports, and that history shows the position. A name over 100 characters or one that is not text is a `400`.
- Since 1.3, each movement also carries `entry_unmet`, the [Warn record](cards.md#entry-requirements-since-13-1923) of a move into a Warn column with unmet entry requirements (`null` otherwise). It is informational: its uids name the source board's requirements, so import ignores the key.

On import, `gates_passed` is restored whatever the `history` option. `gate_transitions` are restored only with `history` on, attributed to the importing user with the file's `actor` kept in `imported_from_username`; an unknown `kind` is skipped and an unknown `cause` becomes `import`. A transition is re-linked to its movement through `movement_index`; a `null`, absent or out-of-range index leaves the link empty, because the file has no other safe key.

Since 1.3, each card also carries `next_action`, its typed [Next action](cards.md#cards) (`""` when none). Additive: `schema_version` stays `2`, an older file without the key imports as `""`, and a value longer than 200 characters, `null`, a list, or an object is a `400` (a number or `true`/`false` is stored as its text, like the other text values under "Malformed values in a JSON file" on [Import boards](board-import.md#post-apiv1boardsimport)).

Surrounding whitespace is trimmed on import. A `next_action_change` activity travels in `activities` like any other.

Since 1.3, each swimlane object also carries its [lane health status](../features/health-status.md#lane-status), `health_status` (`"on_track"`, `"at_risk"`, `"off_track"` or `null` for no status), as the last key. Additive: `schema_version` stays `2`, an older file without the key imports as `null`, and any other value is a `400`.

Since 1.3, these lists and keys have a stated order, so it does not depend on how the database returns rows.

- The top-level `labels` array and each card's `labels` share one order: by label name, compared by Unicode code point (so uppercase `Z` sorts before lowercase `a`).
- The keys of each card's `custom_field_values`, `custom_field_values_changed_at` and `dimension_plans` follow the field definitions' display order.
- Each card's `comments` and `activities` are oldest first and its `checklist` is in checklist order. Entries that tie come out the same way on every export of an unchanged board.

This covers the JSON export and does not promise byte-identical files.

```json
{
  "schema_version": 2,
  "name": "Sales Pipeline",
  "description": "",
  "time_zone": "America/Los_Angeles",
  "commitment_column": "Backlog",
  "swimlane_rollup_field": null,
  "class_of_service_field": null,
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
  "per_swimlane_field_order": false,
  "card_sections": { "priority": true, "due_date": true, "weight": true, "checklist": true, "child_cards": true, "relations": true, "pull_requests": false, "dimensions": true },
  "columns": [{ "name": "Backlog", "position": 0, "color": "#64748B", "wip_limit": null, "weight_limit": null, "allow_card_creation": true, "staleness_threshold_days": null, "never_stale": false, "last_sub_column_is_work": false, "class_wip_limits": null, "sub_columns": [], "tracks": [] }],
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
      "not_applicable_tracks": [],
      "custom_field_order": null
    }
  ],
  "labels": [{ "name": "Bug", "color": "#EF4444" }],
  "custom_fields": [
    { "name": "Array Type", "field_type": "dropdown", "choices": ["raid6", "raid10"], "position": 0, "show_on_card": true, "is_required": false, "help_text": "", "number_prefix": "", "number_suffix": "", "number_decimals": null, "number_style": "plain", "choice_colors": { "raid10": "green" }, "threshold_direction": "", "threshold_warn": null, "threshold_alert": null, "threshold_warn_days": null, "threshold_alert_days": null, "threshold_low_alert": null, "threshold_low_warn": null, "threshold_high_warn": null, "threshold_high_alert": null, "threshold_warn_date": null, "threshold_alert_date": null, "is_dimension": false, "choice_resolutions": {} }
  ],
  "swimlane_custom_fields": [
    { "name": "Account Tier", "field_type": "dropdown", "choices": ["Startup", "Growth", "Enterprise"], "position": 0, "show_on_row": true, "is_admin_only": true, "is_required": false, "help_text": "", "number_prefix": "", "number_suffix": "", "number_decimals": null, "number_style": "plain", "choice_colors": {}, "threshold_direction": "", "threshold_warn": null, "threshold_alert": null, "threshold_warn_days": null, "threshold_alert_days": null, "threshold_low_alert": null, "threshold_low_warn": null, "threshold_high_warn": null, "threshold_high_alert": null, "threshold_warn_date": null, "threshold_alert_date": null }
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
        { "from_column": null, "to_column": "Backlog", "from_swimlane": null, "to_swimlane": "Acme Corp", "moved_by": "alice", "moved_at": "2026-03-01T10:00:00Z", "notes": "", "movement_type": "move", "imported_from_username": null, "from_gates_passed": null, "from_gates_open": null, "to_gates_passed": null, "to_sub_column": null, "entry_unmet": null }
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

**Per-card `references` and `attachments`** *(1.3+)*. Additive keys on every card: `schema_version` stays `2`, an older importer ignores them, and a file without them still imports.

```json
{
  "references": [
    { "url": "https://example.com/spec", "title": "Spec", "description": "", "pinned_at": null, "created_by": "alice", "imported_from_username": null }
  ],
  "attachments": [
    { "id": 311, "filename": "diagram.png", "title": "Diagram", "description": "", "pinned_at": null, "source": "upload", "size": 48213, "content_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "uploaded_by": "alice", "imported_from_username": null }
  ]
}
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

Limits and exceptions:

- **`attachments[].id`:** it exists so inline `attachment:<id>` images in descriptions and comments can be rewritten on import.
- **`attachments[].source`:** see [Import with files](board-import.md#import-with-files-since-13) for how an import treats `description` and `comment`.

The JSON export lists files but does not carry their bytes; a plain import shows an inline image of one in a comment or a card description as "File not included". Use the zip below to carry the bytes.

## `GET /api/v1/boards/{id}/export/?format=zip`
<span class="vb-version" title="Added in 1.3">1.3+</span>

Export the board with its card files as a zip, streamed (`application/zip`, `Content-Disposition: attachment; filename="<board-slug>-<YYYYMMDD>-<HHMM>.zip"`, `Cache-Control: no-store`). The archive holds `board.json` (the JSON export above), `manifest.json` (`format_version` `1`, and for each file its `sha256` and `size`) and `files/<sha256>`, one member per distinct file. For the user-facing description and the archive format guarantees see [Export and import](../features/export-import.md#export-with-files).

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
| `503` | `storage_unavailable` | The server keeps files in a bucket and [file storage is unavailable](index.md#file-storage-unavailable-503). Nothing is sent. |

**Yes, but:**

- **`export_too_large`:**
    - The size limit is exceeded when the files plus `board.json` plus the zip's per-entry overhead (256 bytes an entry) exceed the smaller of 1 GiB and `IMPORT_ARCHIVE_MAX_BYTES`.
    - The entry limit is exceeded when the archive would exceed `IMPORT_ARCHIVE_MAX_ENTRIES`.
    - The export is refused whole, never truncated; export without files or remove files from cards.

The export is recorded in [export history](board-export.md#get-apiv1boardsidexport-history) before the first byte is sent, with `export_format: "zip"`. A file whose stored copy is missing or unreadable is listed in `board.json` but not carried, and is not counted in the log's `file_count` or `file_bytes`; the import shows it as "File not included". If reading a file fails after the download started, the response is never ended as if it were complete: the client sees a failed download.

### `?format=zip&estimate=true`
Returns the size of the board's files and what the export leaves out, without building an archive, so a client can warn before downloading. Same permission, demo and `export_min_role` gates as the export. It is not recorded in export history and spends no `board_export` or `board_export_files` budget, but it counts toward the default per-user API limit (`user` scope), because it runs link counts.

```json
{ "file_count": 12, "file_bytes": 48213907, "max_bytes": 1073741824, "links_left_out": 3, "can_export_group": true }
```

| Field | Type | Description |
|---|---|---|
| `file_count` | integer | Number of distinct card files on the board: files with the same content are counted once, as the archive stores them once. |
| `file_bytes` | integer | Total bytes of those files plus the zip's per-entry overhead (256 bytes per file, 512 and 22 more for the archive itself) |
| `max_bytes` | integer | The largest an export with files may be: the smaller of 1 GiB and `IMPORT_ARCHIVE_MAX_BYTES`. |
| `links_left_out` | integer | Parent/child links between this board's cards and cards on other boards you can open. No format of a single-board export carries them. |
| `can_export_group` | boolean or null | Whether you may use the [group's export](group-export-import.md), which keeps links between its boards. The group export's size limits still apply, so it can refuse a large group. `null` when the board is not directly in a group. |

**Yes, but:**

- **`file_bytes`:**
    - It is approximate: the export's `max_bytes` check also adds `board.json`, and leaves out a file whose stored copy is missing.
    - A file uploaded before 1.3 that is attached more than once may be counted once per card, so for those the figure is an upper bound.
- **`links_left_out`:** links to a board you can't open are lost too, but are not counted. Links of archived cards and planned children are counted. The number is only in this response, never in the file.

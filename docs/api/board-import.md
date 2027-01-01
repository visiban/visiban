# Import boards over the API

Create a board from a JSON, ZIP or CSV file.

**Why it matters:** an import can drop or change values, so read the import summary it returns.

## `POST /api/v1/boards/import/`
Creates a new board, atomically, from a Visiban JSON or CSV export file sent as `multipart/form-data`: a `file` field and optional `name` (board name override), `group_id` (place the board in a group), and `options` (choose what to import).

**Permission:** authenticated user. Since 1.2, `group_id` requires admin of that group or an ancestor (or a site admin with all-content access), as for `POST /api/v1/groups/{id}/boards/`: a visible group you don't administer is `403 Forbidden`, a missing or invisible one `404 Not Found`.

**Rate limit:** 10 imports/hour per authenticated user (scope: `board_import`). Exceeding the limit returns `429 Too Many Requests`.

**Imports running at once** *(since 1.3)*: the site runs up to 4 JSON, CSV, Trello and group imports at the same time, counted together and across all users, Trello previews included. One account runs at most 2 of them at the same time. A further one is answered `429` with code `import_busy` and `Retry-After: 60` before its file is read; it still counts toward the rate limit. Zip imports have their own limit of 2 (see [Import with files](#import-with-files-since-13)).

**Import limits:** per import, JSON or CSV:

- up to 5,000 cards (*raised in 1.3*; the same as the [Trello importer](board-import-trello.md#post-apiv1boardsimporttrello));
- 50 columns;
- 100 swimlanes;
- for CSV, 5,000 data rows.

Payloads exceeding these limits return `400 Bad Request` with code `limit_exceeded` and a `detail` that names the limit, for example `Import contains 5001 cards, which exceeds the limit of 5000.`

**File size:** the file itself is capped at the larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES`, 25 MB by default (*changed in 1.3*). The current value is `board_import_max_bytes` on [`GET /api/v1/auth/site-config/`](authentication.md#get-apiv1authsite-config).

**Long histories** hit the row limit below before either of those. With typical history (a few movements, activity entries, comments and checklist items per card, about 5.5 KB and 17.5 rows per card), a JSON export writes 50,000 rows at about 2,850 cards and fills 25 MB at about 4,700. A card with no history exports to about 750 bytes, so 5,000 of them fit easily.

Since 1.3 a CSV import is also held to the 50,000-row limit and the 1,000-label limit below (`400` with code `limit_exceeded`).

- **Header width:** the header line may have at most 100 columns, counting unnamed ones (a trailing comma adds one), or the import is refused with `400` and code `limit_exceeded` before any row is read. A board's own CSV export has at most 78. A CSV from another tool with a wider header is refused too, even if it imported before; remove the columns you do not need and import again.
- **Rows:** a file with more than 5,000 rows is refused without the rest being read, so the message says "more than 5000 rows" rather than the exact count.
- **Assignees:** since 1.3 the `Assignee` cells may name at most 1,000 distinct usernames (capitalization ignored; `400` `limit_exceeded` over it), as in a JSON import. An `Assignee` longer than 150 characters cannot match an account and imports the card unassigned.

A CSV import's row count is:

- 3 for the board;
- one per column, swimlane, distinct label name and custom field definition;
- one per non-empty swimlane custom value per lane;
- per row: 1 for the card, 2 for the generated weight and label activity entries, one per label reference in the `Labels` cell (repeats included) and one per non-empty `Custom: ` cell.

A JSON import also caps its child collections. The caps sit well above a real board but are hard: a file over any of them, even a board's own export, is a `400 Bad Request`.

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

The whole-import limit is counted from the file before anything is written, whatever the import options, so no import writes more than 50,000 rows. It counts:

- 3 for the board itself (the board, your membership, and its `board.created` event);
- one per column, swimlane, label, and custom field definition;
- one per swimlane custom field value;
- one per `members` entry when `import_members` is on;
- for each card: 1 for the card, 1 for its MR/PR link, one per custom field value, one per comment, movement, activity, and label name, two per checklist item (the item and its "checklist item added" entry), and 2 for the "label added" and "weight changed" entries the importer may add.

**Malformed values in a JSON file** return `400 Bad Request` naming the item and key, and nothing is created. Since 1.2 this covers:

- Column and swimlane `position`, card `weight` and `position`, and column `wip_limit` and `weight_limit` must be integers from 0 to 2,147,483,647. Only `wip_limit` and `weight_limit` may be `null`. *(1.3+)* The one exception is a negative card `weight`, which older exports can hold: JSON and CSV imports store it as `0` and say how many in `import_summary.warnings`. *(1.3+)* A column `wip_limit` of `0` is accepted and stored as `null` (no limit).
- Card positions are renumbered `0` to `n-1` inside each column and swimlane cell in `position` order, with ties broken by file order, so a file's absolute `position` values and any gaps between them are not preserved. A CSV import does the same in row order.
- Column positions must be unique. A column with no `position` takes its index in the list, so an explicit position can collide with another column's default. Swimlane positions may repeat.
- Text values must not be `null`, a list, or an object, and must not contain NUL characters. This covers column, swimlane, and label `color`; swimlane `contact_email` and `notes`; board and card `description`; card `next_action`; comment `body`; checklist `text`; movement `notes`; activity `from_value` and `to_value`.
    - A plain number or `true`/`false` is stored as its text (`5` → `"5"`, `true` → `"True"`).
    - The exception is `color` on columns, swimlanes, and labels, which must be hex (since 1.3): a number or boolean there is replaced by the default and counted in `import_summary.skipped.colors`.
    - `NaN` and `Infinity` are refused. A key left out takes its default.
- Text values stored in a limited column must fit it: column and swimlane `name` (255), label `name` (50), `color` (7), `contact_email` (254), card `title` (500), card `next_action` (200), checklist `text` (500), movement `notes` (500), the column and swimlane names in a movement (255), the `name` form field (255), usernames in `assignee`, checklist item `assignee`, dimension plan `owner`, swimlane `default_team`, `moved_by`, and `actor` (150), and `imported_from_username` on movements, activities, and comments (150).
- Column `is_done` and `allow_card_creation`, and checklist `is_checked`, must be `true` or `false`.
- Since 1.3, a column `policy` must be `null` or follow the same rules as the [column API](board-columns.md#column-policy-since-13); it is stored normalized (criteria trimmed, an empty policy as `null`).
- Dates and timestamps (`due_date`, `archived_at`, and comment, movement, and activity timestamps) must be strings that name a real date or time; a number such as `20200101`, an impossible value such as `2024-02-30` or `T25:00:00`, or a time whose UTC equivalent falls outside years 1–9999 (such as `9999-12-31T23:59:59-12:00`) is rejected.
- A file that cannot be parsed, including one with an integer literal of more than 4,300 digits or nesting too deep to parse, returns `{"detail": "The uploaded file is not valid JSON."}`.

Error messages quote only a truncated part of a file value. A value that passes these checks but cannot be stored returns `400` with `{"detail": "The import file contains a value that cannot be stored."}`. Every exported file imports unchanged within the caps above; a board too large for them must be split before re-import.

**Request** (`multipart/form-data`)

| Field | Required | Description |
|---|---|---|
| `file` | ✓ | The JSON or CSV export file, or (since 1.3) a `.zip` [export with files](#import-with-files-since-13) |
| `name` | | Board name to use, exactly as given |
| `group_id` | | Place the imported board into this group. Requires group admin. |
| `options` | | A JSON object, sent as a string, choosing what to import |

Limits and exceptions:

- **`file`:**
    - A zip is a name ending in `.zip` or a content type containing `zip`, and is checked first.
    - Otherwise treated as JSON if its name ends in `.json` **or** its content type contains `json`; otherwise as CSV if its name ends in `.csv` or its content type contains `csv`; anything else is rejected.
    - JSON is checked first, so a `.csv` file sent with a JSON content type is parsed as JSON.
- **`name`:**
    - No prefix and no duplicate suffix is added.
    - When omitted, the board is named by the rule in [Default board name](#default-board-name).
- **`options`:** omit it to import everything; see [Import options](#import-options).

### Import with files (since 1.3)

Send the `.zip` from [`?format=zip`](board-export-json.md#get-apiv1boardsidexportformatzip) as `file`.

- `name`, `group_id` and `options` work as for JSON, the same permission and the `board_import` rate limit apply, and the board is created atomically from `board.json`.
- Card files are stored through the same checks as an attachment upload.
- With file uploads turned off in [Site admin](admin-settings.md), no file is stored, for site admins too. The board is still imported: `import_summary.files.skipped` counts the files and `import_summary.files.uploads_disabled` is `true`. The key is absent otherwise. The file type and per-card limits are not applied to files that are not stored.
- An entry whose `source` is `description` or `comment` also gets the [inline image handling](cards.md#attachments) of an upload: the stored bytes, `size` and `content_sha256` are those of the cleaned image.
- If it cannot be an inline image, or is past the [limit on inline images per import](../administration/limits-import.md#import-with-files), it is imported with its bytes unchanged and `source` `upload`, an `attachment:<id>` image of it becomes `attachment:missing`, and `import_summary.warnings` gives the count. The import does not fail for it.
- Every byte is verified against the manifest and its SHA-256 name before anything is written.

Limits and their environment variables are in [Limits](../administration/limits-import.md#import-with-files); the archive format is in [Export and import](../features/export-import.md#import).

A refusal returns `{"detail": "...", "code": "<code>"}`. `400` unless noted.

| `code` | When |
|---|---|
| `archive_too_large` | The archive is over `IMPORT_ARCHIVE_MAX_BYTES` (ceiling 256 MiB). |
| `archive_too_many_entries` | More entries than `IMPORT_ARCHIVE_MAX_ENTRIES` (ceiling 5,000), or a list of entries too large for that limit: over 400 bytes per allowed entry (2,000,000 bytes at 5,000), and never less than 64 KiB. |
| `archive_file_too_large` | One file is over `MAX_UPLOAD_SIZE_BYTES`. |
| `archive_uncompressed_too_large` | The members add up to more than 1 GiB uncompressed. |
| `archive_compression_ratio` | A member is compressed more than 100:1. |
| `archive_board_json_too_large` | `board.json` is over 64 MiB. |
| `archive_unsafe_entry` | A symlink, encrypted, duplicate, directory or unlisted entry. |
| `archive_checksum_mismatch` | A file's bytes do not match its SHA-256 name or its manifest size. |
| `archive_invalid` | Not a readable zip, or not a board archive (`manifest.json` or `board.json` missing or invalid). |
| `archive_file_refused` | A file the attachment upload would refuse (content that does not match its type, per-card quota) |
| `board_storage_quota_exceeded`, `instance_storage_quota_exceeded` | The files would exceed the board or instance [storage budget](../administration/limits-attachments.md#storage-budgets). A file attached to several cards counts once for each card, although one copy is stored, so the charge can be larger than the archive's files. |
| `import_daily_limit` | The importer's rolling 24-hour `IMPORT_USER_DAILY_BYTES` allowance is used up |
| `import_busy` | `429 Too Many Requests` with `Retry-After: 60`: the instance already runs its maximum of concurrent archive imports. |
| `import_storage_unavailable` | `503 Service Unavailable` with `Retry-After: 60`: the server could not hold the archive's files (disk full or no free file handle). |
| `storage_unavailable` | `503 Service Unavailable`: the server keeps files in a bucket and [file storage is unavailable](index.md#file-storage-unavailable-503). |

**Yes, but:**

- **`archive_file_refused`:** a file whose name does not end in an [accepted extension](card-content.md#post-apiv1boardsboard_idcardsidattachments) is left out, not refused, and counted in `files.unsupported`.
- **`import_daily_limit`:**
    - The allowance defaults to 1 GiB; `0` turns it off.
    - Try again later or import without files.

Errors in `board.json` itself return the JSON import errors above (`invalid_import`, `limit_exceeded`, ...). A refused import creates no board and keeps no files.

The `201` response's `import_summary` gains a `files` object, present when the import came from an archive or when any file or reference was skipped, and absent otherwise:

```json
{
  "files": { "imported": 11, "skipped": 1, "unsupported": 0, "bytes": 48213907, "references_skipped": 0 }
}
```

| Field | Type | Description |
|---|---|---|
| `imported` | integer | Files stored on the new board. |
| `skipped` | integer | Files listed in `board.json` that the archive does not carry |
| `unsupported` | integer | Files the archive carries whose name does not end in an accepted extension |
| `bytes` | integer | Bytes stored. |
| `references_skipped` | integer | Card references not imported (an entry that is invalid, or over the per-card caps). |

Limits and exceptions:

- **`skipped`:**
    - For a plain JSON import, it counts every listed file.
    - Their inline places in comments and card descriptions show "File not included".
- **`unsupported`:**
    - The accepted extensions are those of an [upload](card-content.md#post-apiv1boardsboard_idcardsidattachments), ignoring case. A name with no extension is not accepted.
    - They are left out and shown like `skipped`.
    - Always `0` for a plain JSON import.

### Default board name

> **Changed in 1.2** — the default board name changed. API callers that relied on the old default should send `name` explicitly.

Without a `name` field, both formats name the new board `Imported: <name>`:

- **JSON** — `<name>` is the `name` field in the file. An unpaired UTF-16 surrogate in it (`"\ud800"`, which PostgreSQL cannot store) is replaced with U+FFFD in the default name.
- **CSV** — a CSV carries no board name, so `<name>` is the uploaded filename without its extension (`Q3 plan.csv` → `Imported: Q3 plan`). An empty filename stem falls back to `Board`.

If a board with that exact name exists, the lowest unused number is appended: `Imported: Roadmap - 1`, then `- 2`, and so on. A gap left by a deleted or renamed board is reused first.

Only boards where the new board lands count: the target group's boards when `group_id` is set, otherwise every ungrouped board you can access (the boards under **All boards** with the **Personal** filter on Home). The name is truncated to the 255-character limit so the prefix and number always fit.

**Yes, but:** names are not unique, so two simultaneous imports can occasionally get the same name.

### Import options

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
    - CSV: title, description, priority, weight, due date, assignee, and (1.3+) [whether the card is archived](#archived-cards-in-a-csv-import), with no MR/PR link.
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

Limits and exceptions:

- **`shift_dates_from`, target day:** `shift_dates_to`, default today.
- **`shift_dates_from`, what moves:** card due dates; checklist item due dates (since 1.3); `date` custom field values on cards and swimlanes; the timestamps on cards (including a blocked card's `blocked_at` and its `blocked_until` date), comments, movements and activities; and the old and new values of due-date-change history entries (card and checklist item) and of `date` custom field changes, and the due date a `planned_released` entry records.
- **`shift_dates_from`, also moved since 1.3:** block history entries (`blocks[].blocked_at` / `unblocked_at`, so block durations are unchanged) and the history of deleted cards (`deleted_card_history`: movements, activities, blocks and gate transitions) by the same offset.
- **`shift_dates_from`, dimensions (since 1.3):** each card's dimension plan target dates (`dimension_plans[*].target_date`), its per-field value change times (`custom_field_values_changed_at`) and the old and new values of dimension target date history entries.
- **`shift_dates_from`, spacing and anchors:** spacing between dates is preserved. When the option is absent, a file's own top-level `date_anchor` is used in its place; a file without one is not shifted.
- **`shift_dates_from`, limits:** must not be in the future or more than 10 years ago. Used by the sample gallery with a sample's `date_anchor`. When given, it is echoed in `import_summary.options_applied` and the `board.created` event's `import_options`.
- **`shift_dates_to`:**
    - Used only when dates shift (an explicit `shift_dates_from` or the file's `date_anchor`); otherwise ignored. It may be earlier than the source date, which moves dates back.
    - Must not be in the future (UTC) or more than 10 years ago, so imported history never lands after the moment of import.
    - Echoed in `options_applied` and `import_options` when sent and applied.
- **`shift_dates`:**
    - With `false`, the file's dates are imported exactly as written, its `date_anchor` is not read, and `shift_dates_to` is ignored.
    - Sending `false` with `shift_dates_from` is a contradiction and is rejected.
    - Echoed in `options_applied` when sent.

One more option is JSON only and is not an include flag either:

| Key | Type | Effect |
|---|---|---|
| `import_members` | boolean, JSON only, optional, default `false` | *Added in 1.3*. Adds the file's [`members`](board-export-json.md#board-members-in-the-json-export) to the new board |

Limits and exceptions:

- **`import_members`, matching:** members are matched by username among the people the importer can see, roles capped at `member`; reported in `import_summary.members`. Echoed in `options_applied` and `import_options` when sent.
- **`import_members`, CSV:** a CSV import refuses it as an unknown option.
- **`import_members`, limit:** the member names count toward the same 1000 distinct-username cap as the file's other names (`400` `limit_exceeded` over it); with the option off they are not resolved and do not count.
- **`import_members`, dialog:** the import dialog offers it as "Include board members" for a JSON file that lists members.

One more option is CSV only and is not an include flag either:

| Key | Type | Effect |
|---|---|---|
| `infer_field_types` | boolean, CSV only, optional, default `false` | Types each `Custom:` and `Swimlane Custom:` column from its cells instead of creating a `text` field (*Added in 1.3*) |

Limits and exceptions:

- **The three date options:** a CSV import rejects all three as unknown options: dates in a CSV are always imported as written.
- **`infer_field_types`:**
    - See [Custom fields in a CSV import](#custom-fields-in-a-csv-import).
    - Echoed in `options_applied` and `import_options` when sent.
    - A JSON import refuses it as an unknown option, since a JSON file carries each field's type.

### Date shifting

> **Added in 1.2** (including the file's own anchor, `shift_dates` and `shift_dates_to`)

The shipped [sample boards](../getting-started/sample-boards.md) are generated around a fixed day, so imported as written most cards would be overdue. Each sample file carries that day as a top-level `"date_anchor": "YYYY-MM-DD"` key. The importer resolves the shift like this:

1. `shift_dates` is `false`: nothing moves.
2. Otherwise the source day is `shift_dates_from` when sent. An explicit option always wins over the file.
3. Otherwise it is the file's `date_anchor`, when the file has one.
4. With no source day, nothing moves. A file without `date_anchor`, which includes every board export, imports with no dates moved.

Dates then move by whole days from the source day to `shift_dates_to`, default today's UTC date. The importer, not the web client, reads the anchor, so the import dialog, `curl` and any API client get the same board from the same file. A used file anchor is reported in `options_applied.shift_dates_from`.

Only a string is an anchor: `null`, a number, a list or an object is ignored and the file imports unshifted. A string the importer would use is validated like `shift_dates_from`.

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

### Custom fields on import

> **Added in 1.2**

The JSON import rules for entry requirements, staleness and `allow_assignee_override` are under [Export and import](board-custom-fields.md#export-and-import).

A JSON file's `custom_fields` and `swimlane_custom_fields` definitions are restored with the board's structure, in list order, whatever the `options`.

Each is validated like a new definition by the [custom field](board-custom-fields.md#custom-fields-since-12) and [swimlane custom field](board-swimlanes.md#swimlane-custom-fields-since-12) APIs, and per-board limits apply to the whole list: at most 30 card fields (2 shown on the card) and 30 swimlane fields (*raised in 1.3*; the band shows 2 and the lane details up to 16), with unique names.

A failing definition returns `400 Bad Request` and creates nothing, for example
`'custom_fields' entry at index 1: 'choices': …` or `Duplicate swimlane_custom_fields names: Owner`.

Values (`custom_field_values` on each card and swimlane, keyed by field name) go through the `PATCH` normalizer. A value naming no imported field, or refused by its field's type, is dropped and the import proceeds.

Card values follow the `cards` option; swimlane values are structure and always import. Values exported by Visiban are already in stored form and round-trip unchanged.

Since 1.3, a [person field](board-custom-fields.md#person-fields-since-13) value is a username, matched like a card's `assignee`: case-insensitively, among the active people the importer can already see.

- **No match:** the field is left unset and counted in `import_summary.skipped.person_values`.
- **A match who isn't on the new board** is stored and reads "Former member" until they are added.
- **History:** a `custom_field_changed` activity with `value_type: "person"` is matched the same way. If either name has no match, both stay as plain text and the marker is dropped.
- **An id or an email** in the file never matches.

*(1.3+)* A JSON file also restores each swimlane's own field order:

- The board key `per_swimlane_field_order` must be `true` or `false`. A missing or `null` key imports as `false`.
- Each swimlane's `custom_field_order` is a list of swimlane field names, or `null`. A value that is not a list of non-empty names, repeats a name, or has more than 30 entries returns `400 Bad Request`.
- A name the file does not define is dropped. Orders are ignored unless `per_swimlane_field_order` is `true`.

### Archived cards in a CSV import

> **Added in 1.3**

An optional `Archived` column (any case) says which cards are archived. `true`, `yes` or `1`, in any case, imports the card archived, dated at the time of the import. `false`, `no`, `0`, a blank cell or no column imports it live. Any other value also imports the card live and adds a message to `import_summary.warnings`. An archived card still counts toward the per-import card and row limits. The column is not read when the `cards` option is off.

### Custom fields in a CSV import

> **Added in 1.2**

A CSV import reads the `Custom: <name>` and `Swimlane Custom: <name>` columns the CSV
export writes, so card and swimlane field values survive a CSV round trip.

- **Every field becomes a `text` field by default.** A CSV carries no field type, so a
  number, date, dropdown or checkbox column imports as text, and dropdown choices, number
  formatting and pin settings are not restored. **JSON is the lossless format** for field
  definitions; use it when types matter. A multi-select cell such as `UI; DB` is stored as
  that plain text, not parsed into entries.
- **Opt-in type inference** (*added in 1.3*). With the import option
  `infer_field_types: true`, a column becomes a `number`, `checkbox` or `date` field when
  it has at least three non-empty cells and **every** non-empty cell has that type's
  exported shape:
    - `checkbox`: exactly `true` or `false` (lowercase);
    - `number`: a plain decimal such as `5`, `-8` or `13.50`, with no `+`, exponent, digit
      grouping or leading zero, so identifiers like `007` and ZIP codes like `02134` stay text;
    - `date`: a real calendar date written `YYYY-MM-DD`.

  Anything else keeps the column text: one cell that does not fit (`n/a`, `1/2`,
  `2026-02-30`, a formula such as `=4`), or fewer than three values. A
  swimlane column counts one value per swimlane, not one per card row, because the export
  repeats a lane's value on every row. `url`, `dropdown`, `multi_select` and
  `person` are never inferred, so a person column comes back as text usernames.

  Inference changes a field's type, never a value: typed cells are stored as written.
  A field's type cannot change once it holds values, so a wrongly typed column cannot be
  fixed after import; hence off by default.

  The response lists every typed column in
  `import_summary.inferred_field_types`, for example
  `[{"column": "Custom: Points", "field_type": "number"}]` (empty when nothing was typed;
  absent when the option was not `true`).

- <a id="csv-formula-escaping"></a>**Formula escaping is undone.** *Changed in 1.3.*
  This applies to every cell, not only custom fields. A cell whose first character is an
  apostrophe, where one or more apostrophes are followed by `=`, `+`, `-`, `@`, a tab or a
  carriage return, loses one apostrophe: `'-5` imports as `-5`, and `''=x` as `'=x`. Every
  other cell keeps its apostrophes, so `'hello` and `-5` stay as they are. Surrounding
  whitespace is trimmed, except a tab or carriage return that followed the removed
  apostrophe. A cell with whitespace in front of the apostrophe is not unescaped: ` '-5`
  imports as `'-5`. This reverses the
  [export's escaping](board-export.md#csv-formula-escaping).
    - A CSV carries no version marker, so the same rule applies to hand-written files and to
      files from other tools. To keep a literal apostrophe in front of a formula character,
      write two.
    - A file exported before 1.3 already had the leading characters removed, and they cannot
      be recovered. It imports as before, except a value that began with an apostrophe
      followed by one of those characters, which now loses the apostrophe.
    - The importer does not sanitize: a formula is stored as text, and is escaped again on
      the next export.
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
  ignored (decided; see
  [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)).
  Use JSON to keep dimensions and their plans.
- **Blank cells** create no value. A value longer than 500 characters, one containing a NUL
  (`\x00`) byte, or one an extension validator refuses, is dropped with a warning and the import proceeds.

<a id="csv-cell-limits"></a>

**Cell limits.** The importer checks every row before creating anything.

A violation returns `400 Bad Request` as `Row N: <field> ...` and creates nothing. N counts data rows from 2 (the first data row is row 2), so it can differ from the physical line number when a quoted cell spans several lines. Echoed values are truncated.

Only written cells are checked: `cards: false` skips `Title`, `Description`, `Assignee` and `Weight`, and `labels: false` skips `Labels`. Ignored columns (`Priority`, `Card ID`, unknown headers and so on) are never checked.

| Field | Limit |
|---|---|
| `Title` | At most 500 characters |
| `Column`, `Swimlane` | At most 255 characters |
| `Labels` | Each comma-separated label at most 50 characters |
| `Weight` | An integer from -2147483648 to 2147483647 (a non-numeric value still imports as `1`; since 1.3 a negative one imports as `0`, with a warning) |
| `Due Date` | A real calendar date; `2020-02-30` is refused like any other invalid date |
| `Title`, `Description`, `Assignee`, `Column`, `Swimlane`, `Labels` | No NUL (`\x00`) bytes (`Custom:` cells keep the drop-with-warning rule above) |
| `name` form field | At most 255 characters and no NUL bytes, as for a JSON import |

The response gains `import_summary.warnings`, a list of strings (always present on a CSV
import, `[]` when nothing was dropped). It holds at most 20 entries followed by one
`…and N more` entry. A JSON import returns the key only when something was skipped or dropped (for example an entry requirement or a computed value), or when an [import with files](#import-with-files-since-13) added a file as an ordinary attachment because it could not be shown inline, with the same cap.

```json
{
  "import_summary": {
    "options_applied": { "...": "..." },
    "skipped": { "...": "..." },
    "warnings": ["Swimlane 'East' field 'Owner' has conflicting values; kept 'Avery'."]
  }
}
```

**Response** `201 Created`

The new board, shaped like `GET /api/v1/boards/{id}/`, plus an `import_summary` object (the `BoardImportResponse` component in the OpenAPI document).

*Changed in 1.3:* the body also carries `board` (the same board again) and `summary` (the same object as `import_summary`), so it has the same four keys as the [Trello import](board-import-trello.md#post-apiv1boardsimporttrello) and one client can read either. The board's fields stay at the top level; new clients should read `board` and `summary`.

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
      "board_settings": 0,
      "person_values": 0
    }
  },
  "board": { "id": 512, "uid": "bd_1a2b3c4d5e6f7890", "name": "Imported: Roadmap", "...": "same fields as above" },
  "summary": { "options_applied": { "...": "same object as import_summary" }, "skipped": { "...": "" } }
}
```

### Import summary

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
- **`import_summary.skipped.*`, names (since 1.3):** `team_members` (swimlane default-team usernames that matched no user the importer can see) and `board_settings` (a `commitment_column`, `swimlane_rollup_field` or `class_of_service_field` name the file does not define, or that is not allowed) are also counted; both are `0` on a CSV import. `board_settings` also counts each swimlane `not_applicable_tracks` entry naming a dimension that no column in the file tracks, which is dropped, and each column `class_wip_limits` entry that is not a choice of the class of service field.
- **`import_summary.skipped.*`, `person_values` (since 1.3):** person field values, on cards and swimlanes, whose username matched no user the importer can see, so the field was left unset. `0` on a CSV import.
- **`import_summary.skipped.*`, `colors` (since 1.3):** different from the above: it counts column, swimlane, and label colors that were not hex and were replaced by the default (see [Color values](board-settings.md#color-values)).
- **`import_summary.skipped.*`, `assignees` (since 1.3):** also different: it counts card `assignee` and checklist item `assignee` names (CSV: the `Assignee` cell) that matched no user the importer can see, so that card or item was imported unassigned. Each reference counts, not each distinct name, and cards and checklist items are counted only when imported (`cards` on, and `checklist` on for items).
- **`import_summary.skipped.*`, not counted:** items the importer drops regardless of options (a label name with no definition, an activity with an unknown event type).
- **`import_summary.skipped.*`, with no options:** all are `0` when no options are sent, except `colors` and `assignees`, which can be non-zero with default options.
- **`import_summary.options_applied`:**
    - Also `shift_dates_from` (a `YYYY-MM-DD` string) when it was sent or the file's `date_anchor` was used in its place, `shift_dates` when it was sent, and `shift_dates_to` when it was sent and dates moved.
    - On a JSON import, `import_members` when it was sent; on a CSV import, `infer_field_types` when it was sent. A CSV import reports `comments`, `checklist`, and `history` equal to `cards`.
- **`import_summary.members`, presence:** JSON import with `import_members: true` only; absent otherwise.

The `board.created` event for the new board carries the resolved options as an additional `import_options` field.

**Errors**

Since 1.3 every error body is `{"detail": "...", "code": "..."}` (the `ImportError` component). `detail` is for people and may be reworded; branch on `code`. See [Import error codes](#import-error-codes).

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "...", "code": "..."}` | The file or the `options` are invalid (causes below) |
| `401 Unauthorized` | `{"detail": "Authentication credentials were not provided.", "code": "not_authenticated"}` | Caller is not authenticated. |
| `403 Forbidden` | `{"detail": "...", "code": "permission_denied"}` | `group_id` was supplied for a group the caller can see but is not an admin of (since 1.2) |
| `404 Not Found` | `{"detail": "...", "code": "not_found"}` | `group_id` does not match a group that exists and is visible to the caller |
| `429 Too Many Requests` | `{"detail": "...", "code": "throttled"}` | The `board_import` rate limit was exceeded. |
| `429 Too Many Requests` | `{"detail": "...", "code": "import_busy"}` | Too many imports are [running at once](#post-apiv1boardsimport), on the site or for your account. Retry after `Retry-After`. |
| `503 Service Unavailable` | `{"detail": "...", "code": "import_storage_unavailable"}` | *(Zip imports only)* The server could not hold the [archive's files](#import-with-files-since-13). Retry after `Retry-After` (60 seconds). |

Limits and exceptions:

- **`400 Bad Request`, file:** the file is missing, empty, has an unsupported extension, exceeds the import size limit, is not valid JSON/CSV, or references columns/swimlanes that fail validation.
- **`400 Bad Request`, size:** the code is `file_too_large`. The limit is the larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES`, default 25 MB, reported as `board_import_max_bytes` on [`site-config`](authentication.md#get-apiv1authsite-config). *Changed in 1.3.*
- **`400 Bad Request`, `options`:** also returned when `options` is not valid JSON, is not an object, has an unknown key, has a non-boolean value, sets `comments`, `checklist`, or `history` to `true` with `cards` set to `false`, or (for a CSV file) has any key other than `labels`, `cards` and `infer_field_types`.
- **`400 Bad Request`, CSV:** a CSV file also returns `400` for a cell over the [CSV cell limits](#csv-cell-limits), a NUL byte, or an impossible `Due Date`.
- **`404 Not Found`:** *(1.2+)* also returned, with nothing created, when the group is deleted while the import runs. A group delete that arrives while an import into it is in flight waits for it and then detaches the new board from the group.

### Import error codes

> **Added in 1.3**. Both import endpoints use these. A code is never renamed or removed; new ones may be added, so treat an unknown code like `invalid_import`.

| `code` | Status | Meaning |
|---|---|---|
| `no_file` | `400` | No `file` part in the upload. |
| `file_too_large` | `400` native, `413` Trello | The file is over the size limit. |
| `unsupported_format` | `400` | Native import only: neither a `.json` nor a `.csv` file. |
| `invalid_file` | `400` | The file cannot be read as its format: not UTF-8, not valid JSON or CSV, an empty CSV, nested too deeply, or JSON that is not an export (not an object; for Trello, no `lists` and `cards`). |
| `limit_exceeded` | `400` | A count cap is exceeded |
| `invalid_options` | `400` | `options` (native) or `mapping` (Trello) is invalid. |
| `invalid_name` | `400` | `name` is invalid (too long, a NUL character, or not a string). |
| `import_busy` | `429` | Too many imports are running on the site or for your account. Retry after `Retry-After`. |
| `invalid_mode` | `400` | Trello only: not exactly one of `?dry_run=true` and `?confirm=true`. |
| `file_mismatch` | `400` | Trello only: on `confirm`, `file_sha256` does not match the uploaded file. |
| `group_bundle` | `400` | Native import only: the file is a [group export](groups.md#group-import), or has a `bundle` or `bundle_version` key |
| `invalid_import` | `400` | Any other problem with the file's contents: a missing field, a wrong type, a reference to an undefined column or swimlane, a value that cannot be stored, or, on Trello `confirm`, no lists to import. |

**Yes, but:**

- **`limit_exceeded`:**
    - For a native file: cards, columns, swimlanes, labels, rows, distinct usernames, `members` entries (with `import_members`), relations, CSV header columns, `dimension_plans` entries, a per-card child list, or (JSON only) the JSON objects and arrays, the commas between values or the memory for the text of the file.
    - For a Trello file: lists, cards, labels, members, actions, checklists, attachments, comments, a per-card list, or the JSON objects and arrays or the commas between values in the file.
- **`group_bundle`:** import such a file with `POST /api/v1/groups/import/`.

Errors raised before or around the importer carry framework codes instead, for example `not_authenticated` or `authentication_failed` (`401`), `permission_denied` (`403`), `not_found` (`404`), `unsupported_media_type` (`415`), `throttled` (`429`), and `parse_error` (`400`, a malformed multipart body). One `400` has no `code`: a request in a charset other than UTF-8 is refused before it reaches the API (`{"detail": "Unsupported request charset. Use UTF-8."}`), on every endpoint.

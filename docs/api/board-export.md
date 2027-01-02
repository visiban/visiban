# Export boards over the API

Download a board as CSV, read the export history, and preview how the board renders for a member.

**Why it matters:** an export carries board data out of the instance, so check who may run it.

## Export & Import

For how the CSV is streamed and how to detect a cut-off CSV download, see [the JSON export section](board-export-json.md#get-apiv1boardsidexportformatjson).

### `GET /api/v1/boards/{id}/export/`
Export the board. CSV is the default; append `?format=json` for a JSON dump. `?format=csv` returns the same CSV bytes as omitting `format` whenever `Accept` is absent or allows `application/json` or `*/*`.

- Under `format=csv` and `format=json`, error responses (`401`, `403`, `404`, `406`, `429`) are JSON.
- `Accept: text/csv` alone returns `406 Not Acceptable` on the CSV paths, with or without `format`, because no renderer serves `text/csv`. Send `*/*` or omit `Accept`.
- With `format` omitted and a browser `Accept` (`text/html`), or with `format=api`, errors render as HTML from the browsable API.

**Query parameters**

| Parameter | Values | Default | Description |
|---|---|---|---|
| `format` | `csv`, `json`, `zip` | `csv` | Response format; `zip` *(1.3+)* |

**Yes, but:**

- **`format`:**
    - Other values such as `xml` return `404 Not Found` from the API's format negotiation.
    - `csv` is accepted since 1.2; earlier versions returned `404` for it, so omit `format` to target older servers.
    - Omit it, or send `csv`, for CSV; send `json` for the JSON dump.
    - Send `zip` for the [export with files](board-export-json.md#get-apiv1boardsidexportformatzip).

Both formats are file downloads (`Content-Disposition: attachment`): CSV as `text/csv`, JSON as `application/json`.

The suggested filename is `<board-slug>-<YYYYMMDD>-<HHMM>.<csv|json>`, for example `my-board-20261120-1430.json` (`board` when the name has no slug characters). The date and time are the moment of export in the caller's profile timezone, or UTC when the profile has none or it is not a valid zone. Do not parse it: the filename is only a suggestion for the browser.

**Rate limit:** 20 exports/hour per authenticated user (scope: `board_export`). Exceeding the limit returns `429 Too Many Requests`.

Requires board membership; a caller with no access gets `404 Not Found`, as for a missing board. A member whose role is below the board's `export_min_role` gets `403 Forbidden` with body `{"detail": "...", "code": "export_restricted", "min_role": "<threshold>"}`. Owners and site admins always bypass the threshold.

<a id="csv-formula-escaping"></a>**Formula escaping.** *Changed in 1.3.* A spreadsheet runs a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return as a formula. A text cell that starts with one of these, or with one or more apostrophes followed by one of them, is written with one extra apostrophe (`'`) in front: `-5 degrees` is written `'-5 degrees`, and `'=x` is written `''=x`. No character is removed, and the [CSV importer](board-import.md#csv-formula-escaping) takes the apostrophe off again. A spreadsheet or script that reads the file sees the apostrophe. Number and checkbox custom field values are written as stored. `Movement History` starts with a timestamp, so the names inside it are not escaped.

**CSV columns:** `Card ID`, `Title`, `Description`, `Column`, `Swimlane`, `Priority`, `Assignee`, `Labels`, `Due Date`, `Weight`, `Created At`, `Created By`, `Last Moved At`, `Movement Count`, `Movement History`, then the custom field columns below, then `Sub-column`, then `References`, then `Archived` last

`Sub-column` *(1.3+)* is the name of the [sub-column](../features/sub-columns.md) the card sits in, and empty when its column has none. It comes after every other column, so no earlier column moves. The CSV importer ignores it and creates no sub-columns, so a board imported from CSV has none; use the JSON export to keep sub-columns and each card's position in them.

`References` *(1.3+)* is the card's references in panel order, each as `<title> <<url>>` (the bare URL when the title is empty or equals the URL), joined with `; `, and [formula-escaped](#csv-formula-escaping) as one cell. It comes after `Sub-column`, so no earlier column moves. The CSV importer ignores it, like `Sub-column`; use the JSON export or the export with files to keep references.

`Archived` *(1.3+)* is `true` for an [archived card](../features/cards-actions.md) and `false` otherwise. It is the last column, so no earlier column moves. The [CSV importer](board-import.md#archived-cards-in-a-csv-import) reads it, so archived cards stay archived through a round trip. The archive date is not carried.

`Movement History` is a semicolon-separated list of pipe-delimited records: `<timestamp>|<from_column>|<to_column>|<moved_by>`. Since 1.2, a record created by a board import with history has `<moved_by>` followed by ` (imported, originally <name>)`, or ` (imported)` when the import file named nobody.

Any `|`, `;` or line break in that source name is written as a space, so the record keeps its four parts. Since 1.3, when a column has been deleted, `<from_column>` and `<to_column>` come from the movement's saved column-name snapshot instead of being empty.

Since 1.2, one column is **appended** per [custom field](board-custom-fields.md#custom-fields-since-12) on the board, in display order, headed `Custom: <field name>`. The fixed columns keep their positions, so index-based consumers are unaffected, and the prefix keeps a field named `Title` from colliding with a built-in header. A [multi-select](board-custom-fields.md#multi-select-fields) value is written as its entries joined with `"; "`, and a [person](board-custom-fields.md#person-fields-since-13) as their username (`Former member` once the account is deleted).

Also since 1.2, one column is appended per [swimlane custom field](board-swimlanes.md#swimlane-custom-fields-since-12), after the `Custom: ` block, headed `Swimlane Custom: <field name>`. A row field's value repeats on every card row of its swimlane, so the CSV stays one row per card.

The distinct `Swimlane Custom: ` prefix (rather than reusing `Custom: `) is required: a card field and a row field may share a `name`, and a shared prefix would produce identical headers. A field with `is_admin_only: true` produces no column for an exporter below `admin`, so its existence is not disclosed (the rule `contact_email`/`notes` already follow in this export).

A [dimension](../features/dimension-fields.md#dimension-fields-13)'s value is an ordinary `Custom: <field name>` column. Its [plan](cards.md#dimension-plans-since-13) (owner, next action, target date) has no column, by decision (see [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)). The JSON export carries plans.

### `GET /api/v1/boards/{id}/export-history/`
Return recent successful board exports for audit. Requires board `admin` or `site_admin`; the owner always resolves to `admin`.

A `member`, `collaborator`, or `viewer` gets `403 Forbidden` with body `{"detail": "Export history is restricted to board admins."}`. Failed exports (permission denied, rate limited) are not logged.

A CSV export is recorded before its first byte is sent (since 1.3), because a download that is cut off has still delivered data. The export's `row_count` is the board's card count until the download completes, then the number of rows sent. So an interrupted CSV download appears in this list.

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
| `files_included` | Boolean, since 1.3. `true` for an export with files. |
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

*(Experimental in 1.3, so the shape may change in a minor release. See [Preview as a member](../features/preview-as-a-member.md).)*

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

Limits and exceptions:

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

Limits and exceptions:

- **`404`:** one identical `404` covers any subject that cannot be previewed: an admin, the owner, a site admin, a deactivated account, a user who is not on the board, a user id that does not exist, or the caller. The response never says which. A user with all-content access gets this `404` when the caller is a site admin or has all-content access; for every other caller their role on the member list decides, and one who is not on the list gets the `404`.

**Side effect:** each start is recorded in [`preview-history`](#get-apiv1boardsidpreview-history), deduplicated per actor, board and subject for 15 minutes. No notification, event or webhook is sent, so the subject is not told.

### `GET /api/v1/boards/{id}/preview-history/`

*(Experimental in 1.3.)* Who started a Preview as… on this board, of whom, and when, newest first. Paginated with the standard [envelope](index.md#pagination) (`count`, `offset`, `page_size`, `results`; query params `offset` and `page_size`, as for [`setting-changes`](board-health-events.md#get-apiv1boardsidsetting-changes)).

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

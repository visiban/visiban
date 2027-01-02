# Export and import groups

Download a group as a file and import it again.

**Why it matters:** this copies the boards directly in a group, with the links between them, in one file instead of one board at a time.

<a id="group-export"></a>
## `GET /api/v1/groups/{id}/export/`

*(1.3+)* Export every board directly in the group, with the [parent/child links](cards.md#parent-and-children-since-13) between them, as one JSON file. Boards in subgroups are not included.

**Permission:** group member (any role, inherited included).

- A group you can't see answers `404`; a group you see only as an ancestor of yours (navigation-only) answers `403`.
- Each board must also pass its own export restriction (`export_min_role`). A board that does not is left out, with every link to it.

**Rate limit:** throttle scope `board_export`, the same counter as a [board export](boards.md#export-import) (20/hour per user), so a group export counts once however many boards it holds.

- `?estimate=true` is not counted against it; it is held to the default per-user rate limit instead.
- Exceeding either returns `429` (no `code`).
- If the cache is unreachable the limit is lifted rather than answered with an error.

| Parameter | Type | Description |
|---|---|---|
| `estimate` | boolean | `true` returns which boards the export would include and how many links it leaves out, instead of the file |

**Yes, but:**

- **`estimate`:** not counted against the export limit (the default per-user limit still applies), and not logged.

The file is `<group-name>-<YYYYMMDD-HHMM>.json`:

```json
{
  "bundle": "visiban-group",
  "bundle_version": 1,
  "group": { "name": "Delivery group", "description": "" },
  "boards": [ { "schema_version": 2, "name": "Initiatives" }, { "schema_version": 2, "name": "Delivery" } ],
  "default_child_boards": [ { "board": 0, "child_board": 1 } ],
  "links": [
    { "parent": [0, 4], "child": [1, 0], "needed_at_column": "Build", "planned_released_at": null }
  ]
}
```

| Field | Description |
|---|---|
| `boards` | Each entry is that board's own [JSON export](boards.md#export-import), unchanged (shortened above) |
| `default_child_boards` | Indexes into `boards`. |
| `links[].parent`, `links[].child` | `[board index, card index]`: a position in `boards`, then in that board's `cards`. |
| `links[].needed_at_column` | Name of a column on the parent's board for a [planned child](../features/child-cards.md), or `null`. |
| `links[].planned_released_at` | When a planned child was released, or `null`. |

Limits and exceptions:

- **`boards`:** admin-only swimlane data is included only where you are a board admin.

With `?estimate=true`:

```json
{ "max_boards": 20, "boards": [ { "id": 7, "name": "Delivery", "included": true } ], "links_left_out": 3 }
```

It lists the boards you hold a role on. `included` is `false` for one its export restriction leaves out: the entry still shows that board's `id` and `name`, because you need a role on a board to see its name, and the file itself carries nothing of it.

`links_left_out` is the number of parent/child links the file will not hold: links with one end on an included board and the other on a board that is not in the file. That is a board in another group, in a subgroup or in no group, or one with `included: false`.

Limits and exceptions:

- **Links to a board you can't open are not counted**, although they are left out too. The number is therefore a minimum, and `0` does not prove that no link is lost.
- Links of archived cards and planned children count, because the file would otherwise carry them. A link between two boards that are both left out does not.
- The number is only in this response. The file never says that something was left out.

The export writes one entry with `export_format` `group` to each exported board's [export history](boards.md#export-import).

**Error responses** (`{"detail", "code"}`):

| Status | `code` | When |
|---|---|---|
| `400` | `nothing_to_export` | The group has no board you can see. |
| `400` | `export_too_large` | More than 20 boards, or over a limit the import has (see below). |
| `400` | `export_not_importable` | A board could not be imported again; `detail` names it |
| `403` | `export_restricted` | You can see boards, but may export none of them. |
| `403` | none | You see the group only as an ancestor of one of yours. |
| `404` | none | The group does not exist or you can't see it. |
| `429` | none | Rate limited. |

Limits and exceptions:

- **`export_not_importable`:** one example is a board with no column.

<a id="group-import"></a>
## `POST /api/v1/groups/import/`

*(1.3+)* Create a new top-level group, owned by you, from a group export. All boards are created or none is. No existing group, board or card is read or changed.

**Permission:** any signed-in user, as for `POST /groups/`. Not available in the demo.

**Rate limit:** throttle scope `board_import`, the same counter as a [board import](boards.md#export-import) (10/hour per user), counted once per request. Exceeding it returns `429` with `code: "throttled"`.

`multipart/form-data`:

| Field | Required | Description |
|---|---|---|
| `file` | Yes | A `.json` group export. |
| `name` | No | Name of the new group. Default: `Imported: <name in the file>`. |

`group_id` and `options` are not supported, and a value for either is refused.

Boards keep their names from the file; a repeated name gets ` - 1`, ` - 2` and so on. Assignees, dimension plan owners and default teams are matched as in a board import. Members are not imported.

A board that carries a `date_anchor` (the [sample boards](board-crud.md#sample-boards) do; an export never does) has its dates moved to today, as in a [board import](board-import.md#date-shifting). `links[].planned_released_at` moves with the child's board. Without an anchor nothing moves.

A link is dropped and counted, never repaired, if it is malformed, names a column its parent's board does not have, or breaks a link rule: the two cards are on different boards, the child's board does not allow children (`cards_can_have_children` is `false`), a child has one parent, a parent's children are on one board, a parent has at most 100, and a card is never both a parent and a child. When two entries conflict, the first one listed is kept. A default child board that the API would refuse is dropped the same way.

The parent's board may have `cards_can_have_children` set to `false`. Such a board keeps the children its cards already had, so the import keeps those links too. The setting itself is not changed. On the imported board, as through the API, only cards that came back with children can get more. The board setting no longer keeps a card from being both a parent and a child, so that rule is checked per card: an entry is dropped and counted in `skipped.parent_links` if its parent is already a child in an earlier entry, or its child is already a parent. An entry whose two cards are on the same board is dropped as well.

**Response:** `201 Created`

```json
{
  "group": { "id": 31, "name": "Imported: Delivery group" },
  "boards": [ { "id": 88, "name": "Initiatives" }, { "id": 89, "name": "Delivery" } ],
  "import_summary": {
    "skipped": { "assignees": 1, "parent_links": 0, "default_child_boards": 0 },
    "links_imported": 5,
    "notices": [ "Members were not imported. Add people to the group to give them access to its boards." ],
    "warnings": [],
    "files": { "imported": 0, "skipped": 2, "unsupported": 0, "bytes": 0, "references_skipped": 0 }
  }
}
```

`group` is the full group, as in the group list, and `skipped` has every key of a [board import](boards.md#import-summary) added up over the boards, plus the two shown last (both shortened above). `warnings` start with the board's name. `files.skipped` counts files the boards list, which a group export does not carry.

**Limits:** 20 boards; 50,000 rows and 1,000 different usernames across the file, where each link and each default child board is a row; 5,000 cards on each board; the board import's file size limit.

**Error responses:** `{"detail", "code"}` with the [board import's codes](boards.md#import-error-codes), and:

| Status | `code` | When |
|---|---|---|
| `400` | `not_a_bundle` | The file is not a group export, for example a single board's. |
| `400` | `unsupported_bundle_version` | The file's `bundle_version` is one this server does not read. |
| `400` | `invalid_options` | `group_id` or `options` was sent. |
| `429` | `throttled` | The `board_import` rate limit is spent. |
| `429` | `import_busy` | Too many imports are [running at once](board-import.md#post-apiv1boardsimport) on the site or for your account. Retry after `Retry-After` (60 seconds). |

A problem in one board is reported as `Board at index 1: ...` with that board's code.

**Broadcasts:** `group.created` for the group and one `board.created` for each board.

**Stability:** both endpoints and the file format are new in 1.3. From 1.3.0 on they follow the same compatibility rules as the rest of the API; they may still change in a 1.3 pre-release.

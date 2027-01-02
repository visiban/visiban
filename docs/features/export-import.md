# Export and import boards

Download a board as CSV, JSON or a zip with its files, or a group of boards as one file. Create a board or a group from a file.

**Why it matters:** it is how you back up a board, analyze it elsewhere, or move it to another instance.

## Export & import

### Export

Choose **Export board** in the board header's **Board actions ⋮** menu (or press `⌘⇧E` / `Ctrl+Shift+E`), or use **Board settings → Export**:

- **JSON** (recommended) — full board structure including columns, swimlanes, labels, and cards with comments, checklists, assignee, movement history (the card's Comments and history tab), and activity log. Use JSON for backups, migrations, and any situation where full card history must be preserved.
- **CSV** — one row per card with columns for ID, title, description, column, swimlane, priority, assignee, labels, due date, weight, dates, and movement history. Since 1.3 the column **Sub-column** names the [sub-column](sub-columns.md) a card is in (empty for a column without any), the column **References** lists the card's references as `title <url>`, separated by `; `, and the last column, **Archived**, is `true` for an archived card.
    - CSV import reads **Archived**, so archived cards stay archived. It ignores **Sub-column** and **References**.
    - Importing a CSV does not restore the done column, limits, sub-columns, blocked status or column order. Use JSON for a full copy.
    - CSV import creates no references. CSV import also restores no movement history or activity log.
    - Use CSV when you need the data in a spreadsheet.
- **Include files (zip)** <span class="vb-version" title="Added in 1.3">1.3+</span> — the JSON export plus every attachment file, as one `.zip`. Tick **Include files (zip)** in the export dialog, which shows how many files and how much data that is.
    - Use it to move a board with its screenshots and documents to another instance. See [Export with files](#export-with-files).

!!! note "A single-board export has no parent/child links"
    A link joins two boards, so a board's own JSON export carries its parent and child names and the **Cards on this board can have children** setting, but not the links, planned children or the board set in **Where new child cards go**. To keep them, [export the group](#export-a-group-of-boards) that holds both boards.

    When the board has such links, the export dialog and **Board settings → Export** say so before you download (1.3+). They count only links to boards you can open, so a link to a board you can't see is left out without a notice. In demo mode neither place shows the notice, because the size estimate it comes from is turned off there. The export itself still works.

    [Card relations](card-relations.md) (blocks and relates to) and pull or merge request links are always exported.

<span class="vb-version" title="Added in 1.1">1.1+</span>

By default, any board member can export. Under **Board settings → Export → Export permission**, admins can restrict it per board to collaborators, members or admins only; owners and site admins always bypass it. If you change it twice in a row, the last choice wins; if a change can't be saved, the control goes back to the choice that is in force (1.3+). This threshold (the `export_min_role` board setting) limits only the export action and file formats, not what members can read on the board.

Below the threshold, **Export board** is not in the menu and direct API calls return `403 export_restricted`. The export endpoints are:

- `GET /api/v1/boards/{id}/export/` — CSV
- `GET /api/v1/boards/{id}/export/?format=json` — JSON
- `GET /api/v1/boards/{id}/export/?format=zip` — JSON with files (1.3+); `&estimate=true` returns the file count and size instead, and how many parent/child links the export leaves out

#### Export audit history

Every successful export is recorded in an audit log capturing:

- the actor, and the role they held at export time
- the format: `csv` / `json` / `zip`, `group` for a [group export](#export-a-group-of-boards) (which adds one entry to each board in the file, shown as "Group export"), or `movements_<format>` for movement-history exports, shown as "Movements (CSV)"
- whether files were included and, if so, how many and how many bytes (1.3+)
- the number of rows exported (cards for a board export, movements for a movement export)

Admins can review the log under **Board Settings → Export → Export history**, or via `GET /api/v1/boards/{id}/export-history/` (admin-only). Failed exports (permission denied, rate limited) are not logged. A CSV download that is interrupted partway is still listed, because part of the board was delivered; its row count is then the board's card count.

This per-board log is a data-exfiltration safeguard for board admins, part of the open-source core. It is intentionally distinct from the site-wide, compliance-oriented **audit log** planned for Visiban Enterprise (not available yet), which would record administrative activity across the instance.

#### Export with files

<span class="vb-version" title="Added in 1.3">1.3+</span>

An export with files is a `.zip` holding `board.json` (the same JSON export, with each card's references and file details), `manifest.json` (`format_version`, and the size and SHA-256 of each file) and one `files/<sha256>` entry per distinct file. It is streamed as it is built, one piece at a time, so the server does not hold the whole archive in memory. A file whose stored copy is missing from the server is listed but not carried, so the import shows "File not included" in its place.

- **Who:** anyone who may export the board (the same **Export permission**). It has its own rate limit, 5 exports with files per hour per user, on top of the board export limit.
- **Size cap:** at most 1 GiB of files, or the site's import limit for archives (`IMPORT_ARCHIVE_MAX_BYTES`, 256 MiB by default) if that is smaller, so every export can be imported again. A larger board is refused with `400 export_too_large` and a message naming the cap; the file is never cut short. Export the JSON without files instead, or remove large attachments.
- **File types:** importing keeps every file whose name ends in an extension that can be [uploaded](../api/card-content.md#post-apiv1boardsboard_idcardsidattachments). A file with any other name is left out and counted in the import summary. A file whose content does not match its extension stops the import, with a message naming the file.
- **Demo:** the public demo refuses an export with files (`403 export_files_demo`).

**Archive format stability:** `format_version` 1 is the format Visiban 1.3 writes.

- It changes only additively: a later release may add entries or keys that 1.3 ignores, and every later release imports a version 1 archive.
- A file with a newer `format_version` than the server knows is refused (`archive_invalid`) rather than half imported.
- `board.json` inside follows the [JSON schema versions](#schema-versions).

#### Export a group of boards

<span class="vb-version" title="Added in 1.3">1.3+</span>

Export boards that work together, such as a parent board and its [children's board](child-cards.md), as one file and import them with the links between their cards.

Open the group, choose **Export group** in the **Group actions ⋮** menu, check the list of boards and click **Export**. The list also shows the boards an export restriction leaves out.

If cards in the file have parent/child links to boards that won't be in it, the dialog says how many links will be left out. That covers a board in another group, in a subgroup or in no group, and one left out by its export restriction. Links to boards you can't open are left out too, but are not counted. The file itself never says that anything was left out.

To import, click **Import** on Home, on the [Groups page](groups.md#the-groups-page) or on a group page and choose the file. Visiban recognizes a group export and creates a new top-level group.

Name it, or leave the name blank for "Imported: " plus the name in the file. Keep the page open until the import finishes; the new group then opens with a notice of what was restored.

In the API:

- `GET /api/v1/groups/{id}/export/` downloads one `.json` file with every board directly in the group that you may export. Add `?estimate=true` to see first which boards that is and how many links to other boards are left out; it also lists a board you hold a role on whose export is restricted, marked as not included (you can already see its name), and the file leaves it out entirely.
- `POST /api/v1/groups/import/` creates a new group from that file.

**What comes back:** each board as in its own JSON export, plus parent/child links, planned children (the column they are needed at and when they were released), links of archived cards, and each board's **Where new child cards go** choice.

Links also come back from a board where **Cards on this board can have children** was turned off while cards still had children. The setting stays off and, as on the original, only the cards that came back with children can get more.

**What is left out:**

- boards in subgroups: export each subgroup on its own (an export that includes subgroups is tracked in [#3440](https://gitlab.com/visiban/visiban/-/issues/3440));
- boards you can't see, which are not mentioned anywhere, and boards whose export restriction stops you. Links to a board that is left out are left out too;
- files: cards show "File not included". Use [Export with files](#export-with-files) for a single board (a group export with files is tracked in [#3438](https://gitlab.com/visiban/visiban/-/issues/3438));
- members, the group's own settings (role defaults, shared labels, health status, parent group) and the record of removed links. The importer owns the new group and adds people to it (importing with members, or into an existing group, is tracked in [#3439](https://gitlab.com/visiban/visiban/-/issues/3439)). A large group can take close to the time limit to export.

**Who can use it:** any member of the group can export; any signed-in user can import, as for creating a group. Importing never changes an existing group or board. If one board in the file can't be imported, nothing is.

**Limits:** 20 boards, and across all of them the limits of a single import: 50,000 rows, 1,000 different usernames and the import file size. Each board can have 5,000 cards.

An export over a limit is refused, so every file can be imported. A group export or import counts once toward your hourly board export or import limit.

**Import** recognizes both kinds of file. In the API each has its own endpoint, and each refuses the other's file with a message. For the file format and error codes, see [the groups API](../api/group-export-import.md#group-export).

#### Computed values in a JSON export

<span class="vb-version" title="Added in 1.3">1.3+</span>

A JSON export also carries the board's [computed values](computed-values.md) (their definitions, not the numbers), and a JSON import restores them against the new board's fields, labels and columns by name. CSV carries none. Field details: [Boards API](../api/board-export-json.md#get-apiv1boardsidexportformatjson).

- Summary widgets (computed values grouped by swimlane, column or a dropdown field's choices) are carried too, with the dropdown field by name. A widget whose dropdown field is not in the file, or is not a dropdown there, is skipped and the import notice says so.
- A file from before widgets existed imports its values as swimlane values.
- An import may hold at most 8 swimlane values and 8 Summary widgets.
- If you leave **Labels** out of an import, a computed value scoped to a label is kept but counts no cards until an admin picks a label, and the import notice says so.

#### Board settings in a JSON export

<span class="vb-version" title="Added in 1.3">1.3+</span>

A JSON export also carries these board settings, and a JSON import (and so a duplicate made by exporting and importing) restores them:

- time zone, commitment column, swimlane rollup field and default view preset
- health settings (the manual status and its note, "Review status every N days", and auto health with its threshold)
- **Enforce weight limits**, and whether the weight limits were [switched to card counts](board-card-sections.md#turning-weight-off-on-a-board-with-weight-limits) (so an imported board keeps them switched and can restore them)
- each swimlane's default team
- the staleness settings: the board's **Stale after** days and its heatmap warning percentage, and each column's own staleness days and **Never stale** switch

Columns and fields are matched by name. CSV carries no board settings. Field details: [Boards API](../api/board-export-json.md#get-apiv1boardsidexportformatjson).

**What doesn't come across as is:**

- A commitment column or rollup field the file does not define is left unset, and a default-team person the importer cannot see (someone they share no board or group with) is left off the team; both are counted in the notice shown after the import.
- The health pin is attributed to the person importing, and health history, the setting-change log and the override log are not carried.
- A file from before 1.3 imports with the defaults (7 days, 50%, and every column following the board).
- A column's staleness days must be whole days from 1 to 36500, or the import is refused with the same message as the column setting.
- The board's own **Stale after** days accepts 0 as exported (the board setting accepts it, so a valid export re-imports); any other value outside 1 to 36500 is refused.

#### What a JSON backup carries

A JSON export backs up one board's configuration and cards. Since 1.3 a test checks every board and card model field against a registry, so no new setting is left out unnoticed.

**Carried:**

- **Board:** the board's name, description and settings (time zone, commitment column, health pin and its settings, card sections, weight and WIP enforcement, assignee override, parent names, default view, swimlane rollup field, class of service field, lane details cap, and since 1.3 the staleness threshold and stale warning percentage, allowed priorities, `enforce_wip_limits`, `enforce_wip_hard`, card density, the WIP-at-limit indicator and row chip field names, and the "always show column rules" lock)
- **Columns:** with their limits (since 1.3 also the [class limits](board-column-limits.md#class-of-service-limits) that apply), policies, staleness days and **Never stale** switch, sub-columns, what the last sub-column counts as, checks and entry requirements
- **Swimlanes:** with their limits, health pin, team, fields and check exceptions
- **Definitions:** labels; card and swimlane custom fields, checks and field sets; computed values
- **Cards:** with their fields, check plans, checklist, comments, blocks, relations, pull request link, movement, activity and gate history
- **Deleted cards:** their retained history

**Not carried, by design:**

- who may export the board (`export_min_role`): the export restriction is not in the file, so an imported board starts at the default (anyone with read access can export). The import notice tells you so ("The export restriction was reset to the default..."); set it again under **Board settings → Export**;
- invites, share links, the owner and the group: the importer becomes the owner;
- members, unless asked for: the file lists the board's members by username and role (never an email), but an import adds no one unless you tick **Include board members** in the import dialog (off by default, and shown only when the JSON file lists members) or an API client sends the import option `import_members` (1.3+).
    - Then only people the importer can already see (as for assignees) are added, an admin comes back as a member, and each person added is notified unless they turned off board invite notifications.
    - Usernames are matched on this instance: on another instance, or after someone was renamed, a name may belong to a different person, so check the note shown after the import (the API's `import_summary.members.added_members`), which lists who was added and with which role.
    - See [Board members in the JSON export](../api/board-export-json.md#board-members-in-the-json-export);
- ids and UIDs (an import mints new ones), and records of this server's own activity: the change feed, export log, notifications, saved filters, health and setting-change history, and the entry-requirement override log (who used an override, attributed to this server's users);
- whether a swimlane is collapsed: view state, so an imported board opens expanded.

**Carried since 1.3:** each card's references (URL, title, description, pin) and its file details (name, title, description, pin, source, size, checksum). The files themselves are only in an [export with files](#export-with-files); a JSON import of a file that lists them shows "File not included" in their place in comments and descriptions.

**Only in a [group export](#export-a-group-of-boards)** (1.3+)**:** parent/child links, planned children and the board set in **Where new child cards go**, which name cards and boards on another board. A single-board file never carries them (decided; see [Technology Decisions](../adr/0020-parent-links-export-import.md#parent-links-export-import)). The record of removed links is in neither.

#### Schema versions

`schema_version` changes only when a key is removed, renamed, becomes required or changes meaning. Keys an older importer ignores and a newer one defaults when absent stay in the current version. Every earlier version stays importable; the test suite imports a file of each.

| `schema_version` | Written by | Change |
|---|---|---|
| 0 | pre-1.0 releases before 1.0.0-rc.9 | No `schema_version` key. |
| 1 | pre-1.0 only: `seed_template_boards --export` and the seed files of 1.0.0-rc.9 and rc.10 | Board, columns, swimlanes, labels and cards, with assignees and activity |
| 2 | 1.0.0-rc.11 and later, so every 1.x release including 1.0.0 | Adds `archived_at` per card, `movement_type`, movement `notes` and comment `created_at` |

**Yes, but:**

- **Version 1:** no released 1.x version writes it.
- **Version 2:** every key added since (custom fields, history, 1.3 settings) is additive within version 2.
- **Band and fixed-date [thresholds](custom-fields.md#threshold-marking) and the 1.3 betas:** a 1.3 pre-release from before they were added refuses a file in which a field uses one, and imports nothing. 1.2 ignores all thresholds and imports the file. To import into such a pre-release, turn those thresholds off before you export.

A [group export](#export-a-group-of-boards) has its own `bundle_version` (1). Each board inside it keeps its `schema_version`. A server refuses a group export with a `bundle_version` it does not know.

### Import

Click **Import** on Home or the [Groups page](groups.md#the-groups-page) to create a new board from a previously exported Visiban JSON or CSV file, or (1.3+) a `.zip` export with files. A [group export](#export-a-group-of-boards) opens from the same button and creates a new group.

The import atomically creates a new board with its structure (columns, swimlanes, labels) and cards. CSV headers are matched ignoring case, and `due_date` works as well as `Due Date`, so files from other tools need no hand editing.

**JSON import** restores full card history:

- Assignee (matched by username; cards whose assignee username is not found in this instance are imported unassigned)
- Movement history — every column transition appears in the card's **Comments and history** tab
- Activity log — assignee changes, label changes, priority changes, due-date changes, checklist events, and comments all appear in the activity feed
- Imported history keeps its original times and is recorded under your name, the person who ran the import.
    - The username the file gave for each movement and activity entry is kept as text, and the card's **Comments and history** tab and the board's **History** view show it next to your name, for example "by Kelly · imported, originally alice" — so imported entries can always be told apart from history recorded on this board.
    - The name is not matched to an account on this instance. See [Imported history](card-history.md#imported-history).
- Card creation date — each card keeps the `created_at` from the file, so it is dated before its own history. If the file has none, or the date is in the future or later than the card's first movement, activity, or comment, the card is dated to the import instead. Files without the field import as before.
- Comments — posted under your name with their original times. The comment's `author` from the file is kept as text the same way and shown after the time in the card's comment list ("imported, originally alice").
- Custom fields — the board's card and swimlane custom field definitions, with their number formatting, thresholds and choice colors, and every card's and swimlane's values. A value the field's type would refuse is skipped; the rest of the import goes ahead

!!! note "Importing a single board does not restore parent/child links"
    A board's own JSON file does not carry parent/child links, planned children or the board set in **Where new child cards go**. To back up a parent/child setup, [export its group](#export-a-group-of-boards) instead. From a single-board file:

    - An imported **parent board** keeps the child-cards setting and the parent item names, but every parent has no children. Rollups are empty, planned children are gone and **Where new child cards go** is unset.
    - An imported **children's board** comes back with no parent: its cards are plain cards.

    Import always creates a new board, so the originals are untouched.

    To reconnect cards, use **Add child** or link them from the card. [Card relations](card-relations.md) and pull or merge request links are restored. For the API side, see [Board export and import](../api/board-export-json.md#get-apiv1boardsidexportformatjson).

**Import with files** <span class="vb-version" title="Added in 1.3">1.3+</span>: choose the `.zip` of an [export with files](#export-with-files). Each file is checked like an upload (type, size, the card's and site's storage limits) before anything is stored.

- Each file gets a new name on this server, and is recorded under your name with the original uploader kept as text ("imported, originally alice"), like comments. Inline images in descriptions and comments point at the new files.
- A file that the archive marks as added to a description or comment gets the same type check and metadata handling as an upload there, so photo location and camera details are removed.
- If such a file cannot be an inline image (not a PNG, JPEG, WebP or GIF, unreadable, over 40 megapixels, or past the [limit on inline images per import](../administration/limits-import.md#import-with-files)), it is imported as an ordinary attachment with its bytes unchanged, an image of it in a comment or a description shows "File not included", and the import summary's warnings give the count. The rest of the import is not affected.
- If file uploads are [turned off](feature-toggles.md) on the site, the board is imported without any of the files, and the notice says why. This applies to site admins too.
- A file the archive lists but does not carry is skipped, and an inline image of it in a comment or a description shows "File not included".
- A file whose name does not map to a type the site accepts (no extension, or an unknown one) is left out the same way.

The notice after the import counts each kind in its own sentence: "3 files were not in this export; their places show “File not included”." and "1 file had a type that cannot be imported; its place shows “File not included”." With file uploads off, the first sentence reads "3 files were not imported because file uploads are turned off on this site; their places show “File not included”." instead.

A JSON import (no files) keeps references and shows "File not included" for every inline image in a comment or a description. A reference whose address is not an `http` or `https` link, or that is over the per-card limit, is left out and counted in the notice. Archive imports run inside the request with fixed limits; see [Import limits](../administration/limits-import.md#import-with-files).

A CSV export puts an apostrophe in front of text that a spreadsheet would run as a formula, such as `-5 degrees` or `@bob please`, and CSV import takes it off again, so the text comes back whole <span class="vb-version" title="Changed in 1.3">1.3+</span>. In a file you write by hand, the apostrophe is removed only when it is the first character of the cell, with no space in front of it. See [formula escaping](../api/board-export.md#csv-formula-escaping).

**CSV import** creates cards with their current field values only. Movement history and activity log are not restored. A CSV carries no files; an inline image in a description shows "File not included".

<span class="vb-version" title="Changed in 1.3">1.3+</span> A card whose **Archived** cell is `true`, `yes` or `1` is imported archived, dated at the time of the import. A file without the column imports every card live, as before. A value that is not recognized imports the card live, with a warning.

A CSV has one row per card and nothing about the board itself, so the new board has no done column, limits, sub-columns or blocks. Columns and swimlanes are created in the order they first appear in the file, which is not the board's order, and one with no cards is left out. Use a JSON file for a full copy.

Custom field columns (`Custom: <name>` and `Swimlane Custom: <name>`) are restored with their values, but a CSV does not say what type a field was, so each becomes a text field. Use a JSON file to keep number, date, checkbox, dropdown and multi-select fields.

Since 1.3, an API client can send the import option `infer_field_types` to turn a column into a number, checkbox or date field when every value in it already looks like one; the import dialog does not offer it. See [Custom fields in a CSV import](../api/board-import.md#custom-fields-in-a-csv-import).

A [check](dimension-fields.md) comes back as an ordinary field, and check plans are not carried in either direction (decided); use a JSON file to keep them.

**Board name:** the new board is named **Imported: &lt;name&gt;**, where the name is the board name stored in a JSON file, or the filename without its extension for a CSV file (for example, `Q3 plan.csv` becomes **Imported: Q3 plan**).

- If a board with that name already exists in the same place (the group you import into, or — without a group — any board you can access that is not in a group, as listed under **All boards** with the **Personal** filter), a number is added: **Imported: Q3 plan - 1**, then **- 2**, and so on.
- To choose the name yourself, type it in **Board name** when importing; it is used exactly as typed.

#### Choosing what to import

<span class="vb-version" title="Added in 1.2">1.2+</span>

After you pick a file, an **Include** list lets you leave parts out. Board structure (name, columns, swimlanes and, from JSON, custom field definitions) is always imported. Swimlane custom field values come with the structure; card custom field values come with **Cards**.

| Option | What it covers | Formats |
|---|---|---|
| **Cards** | Cards | JSON, CSV |
| **Comments** | Card comments | JSON |
| **Checklist items** | Card checklist items | JSON |
| **Card history** | Movements, imported activity entries, and the "weight changed" entry recorded for a card with a non-default weight | JSON |
| **Labels** | Label definitions and the labels on cards | JSON, CSV |

**Yes, but:**

- **Cards:** from JSON, cards come with their assignees and due dates. From CSV: title, description, priority, weight, due date, and assignee.

Comments, checklist items, and card history belong to cards: unchecking **Cards** turns them off too, and checking it again restores your earlier choices.

- Leaving **Labels** out also leaves out the "label added" activity entries the import would otherwise record; the same applies to checklist items ("checklist item added"), and leaving **Card history** out also leaves out the "weight changed" entry recorded for a card with a non-default weight.
- The import records those three entries itself only when the file has no history of its own for them: a card whose imported history already includes a label, checklist or weight change keeps the original entries, with their original times and source names, and gets no second copy.
- A line under the list shows what will be imported, for example "Importing: structure, cards, labels". Everything is included by default ("Importing: everything"), so an import where you change nothing behaves exactly as before.

**Skipped-items notice:** when an import leaves out cards or anything on them, the new board opens with a short notice counting what was skipped, for example "Board imported. Skipped: 12 cards, 30 comments, 4 card labels."

The notice also counts person field values whose user matched nobody you can see.

- It counts cards, comments, checklist items, labels on cards, and history entries (movements, activity entries, and block and gate history together), and card relations. Label definitions that no card uses are not counted, so leaving **Labels** out of a file whose labels are unused shows no notice.
- It also reports **unmatched assignees** in a sentence of their own, before the skipped list, for example "Board imported. 2 assignees didn't match a user and were left unassigned."
    - A card or checklist item whose assignee is not someone you already share a board or group with (or who has no account here) is still imported, unassigned, and each one is counted, in JSON and CSV imports alike.
    - A notice that reports them stays open until you dismiss it, so you can note what to reassign by hand.
- The notice closes by itself after a few seconds, and stays open while you hover over it or focus it.
- CSV imports can also report warnings: a column skipped because its field name is empty, a custom-field value that was too long, contained an unsupported character or was refused for its field type, a swimlane whose values conflicted (one value is kept), or an **Archived** value that was not recognized (the card is imported as not archived). They are listed in the same notice (at most 20, then "…and N more").
- A notice that lists warnings stays open until you dismiss it, and the list can be scrolled and focused with the keyboard. A CSV import with no warnings shows the notice exactly as before, or none at all.

#### Dates on import

<span class="vb-version" title="Added in 1.2">1.2+</span>

A JSON file can carry a top-level `date_anchor`: the day its dates were made around. Every [sample board](../getting-started/sample-boards.md) file has one, whether you pick the sample in the import dialog or choose a downloaded sample file.

Such a file is dated around the day you import it, so the board does not open mostly overdue: due dates, date custom fields, card creation, comments (including edit times) and history move forward together, keeping their spacing. A board you exported yourself has no `date_anchor`; its dates import as written.

When the file has an anchor, a **Dates** section appears below **Include**:

- **Move dates to today** is checked by default. Uncheck it to import the dates exactly as written.
- **Adjust dates** opens a **Date the board around** field set to today. Pick an earlier day to date the board around that day instead.
    - A day after today is refused with "Pick today or an earlier day." The day is sent only when you change it.

The line under the checkbox says which applies, for example "Dated around 06/01/2026 instead of today." API callers use the `shift_dates` and `shift_dates_to` import options; see [Date shifting](../api/board-import.md#date-shifting).

!!! tip "Coming from Trello?"
    Use **Import a Trello export** instead. See [Import from Trello](trello-import.md).

!!! warning "Import limits"
    To prevent runaway server load, imports are rejected if the file exceeds any of these limits:

    | Resource | Limit |
    |----------|-------|
    | Cards | 5,000 |
    | Columns | 50 |
    | Swimlanes | 100 |
    | File size | 25 MB by default; your administrator can change it |

    A JSON export carries movement history, activity, comments and checklists, so a board with long history hits another limit first: with typical history, the 50,000 rows an import may write at about 2,850 cards, and the default 25 MB file at about 4,700. 5,000 cards fit with little history.

    The import dialog shows your server's file size limit and refuses a larger file before uploading it. The error names the limit that was hit. Administrators: see [Import limits](../administration/limits-import.md#import-limits).

    A JSON import also limits labels, comments, checklist items, movements, and activity entries per card, the number of distinct usernames, and the total number of rows the import writes (50,000).

    Since 1.3 a CSV import is also limited to 1,000 distinct label names, 1,000 distinct usernames in the `Assignee` column, 50,000 rows written and 100 header columns. A CSV with more than 100 header columns is refused, including one from another tool that imported before: remove the columns you do not need and import again; each label reference and each non-empty `Custom:` cell counts. See the [import limits in the API reference](../api/board-import.md#post-apiv1boardsimport) for every cap.

    Most Visiban exports fit, but a very large or long-lived board's export can be refused like any other file. If a board from Visiban or another tool exceeds a card, row or file size limit, split it into smaller boards before importing; for a CSV refused for header width, remove unneeded columns instead.

!!! note "JSON vs CSV import fidelity"
JSON imports restore movement history and activity log (under the importing user, source username kept as text) and assignees (matched by username). CSV imports restore current field values only, including **Assignee** (matched by username, case-insensitively), with no history or activity log.

- A blank Assignee, or a username that does not exist on this instance, imports the card unassigned.
- As with JSON, a username matches only an active account you can already see — you, people who share a board or group with you, or members of the group you import into (site administrators and users with all-content access match any active account).
- Deactivated accounts never match, and any other name imports the card unassigned.

- `POST /api/v1/boards/import/` — multipart file upload

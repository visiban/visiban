# ADR 0018: Custom field types on CSV import

<a id="csv-custom-field-type-inference"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-16 (owner sign-off, #1527); implemented as recommended (option F, opt-in inference) on 2026-12-12. The owner's ruling is recorded as a dated note under this record, never as a silent rewrite. |
| **Date** | 2026-12-16 |
| **Issues** | #1527 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** since #1449, CSV import restores the `Custom: ` and `Swimlane Custom: ` columns the export writes, but every field it creates is `text`. Should the importer infer types, carry the type in the file some other way, or stay text-only?

**Where the question came from:** the open question in #1449, resolved there as text-only for safety, with #1527 to revisit it. No user has reported the loss. No persona panel was run for this record.

## Constraints read in the code

- **A field's type is frozen once it holds a value** (`validate_field_type`, `backend/boards/serializers.py`, #1121). A field the importer types wrongly cannot be switched back to `text` after the import; the only remedy is to delete the field and its values, or delete the board and import again. This is the constraint that decides the default below.
- **The CSV header names are a 1.x contract.** External consumers parse `Custom: <name>` exactly, so a type cannot go into the header.
- **The export's formula sanitizing is irreversible for text** (`_sanitize_csv_field`): a text value `-5` is exported as `5`. A number field's canonical value is exported unsanitized (`_csv_custom_field_cell`, #1449), so `-5` keeps its sign. **Superseded by #3420:** the export now prefixes an apostrophe and the importer removes it, so text values round-trip whole.
- **The number normalizer keeps a plain ASCII number as typed** (`canonical_number_text`, #2218), and the date normalizer stores `YYYY-MM-DD`. So a cell that is already in that shape is stored byte-for-byte under the typed field.

## Options

**A. Stay text-only.** No change. Safe; every type, choice list and pin setting is lost on a CSV round trip, and JSON stays the only way to keep them.

**B. Header suffix** (`Custom: Points [number]`). Not viable: it renames every typed column, which breaks every consumer that parses the 1.x headers, and a field genuinely named `Points [number]` becomes ambiguous.

**C. Sidecar type row** (a second header row, or a marker row of types). Not viable: it is a row that is not a card. Every earlier importer (this one included) either fails the file or creates a card from it, and every consumer that counts or pivots rows breaks. The same reasoning ruled out option C of [Deleted-card history in the CSV export](0017-csv-deleted-card-history.md#csv-deleted-card-history).

**D. A new trailing metadata column** carrying a type map (for example JSON on every row). Additive in principle, but it puts machine metadata into the format people open in a spreadsheet, repeated on every row, and goes stale the moment someone adds or renames a column in the sheet. It would restore types only for files Visiban itself exported, which is the case JSON already covers losslessly. Not recommended: the cost lands on every CSV export for a round trip that already has a lossless format.

**E. Conservative inference, on by default.** Types a column from its cells. Works for CSVs from other tools as well as Visiban's own. But it changes what an existing CSV imports as, and, because of the type freeze above, a column of numeric-looking identifiers (ticket numbers, years, part numbers) typed as `number` would refuse the next non-numeric value with no way back. That is the silent mistyping #1527 warns about.

**F. Conservative inference, opt-in** (`infer_field_types`, default `false`). The same rule as E, only when the client asks for it, and every typed column is reported in the response.

## Recommendation (implemented)

> **RECOMMENDATION (implementer proposal, not a decision): option F.** The import is unchanged by default; an API client can opt in to inference that only ever changes a field's type, never a value.

The rule (`_infer_csv_field_type`, `backend/boards/views/import_export.py`):

- at least 3 non-empty cells; a swimlane column counts one value per lane, because the export repeats a lane's value on every card row;
- every non-empty cell must match: `true`/`false` exactly (checkbox); a plain decimal with no `+`, exponent, grouping or leading zero (number), so `007`, `02134`, `1e3` and `1,000` stay text; a real `YYYY-MM-DD` date (date);
- one cell that does not fit keeps the whole column text, so nothing is dropped;
- `url`, `dropdown` and `multi_select` are never inferred: a link reads fine as text, and choices inferred from the values seen would guess at a vocabulary the file does not carry;
- formula sanitizing: a number field's `-5` round-trips as a number; a formula cell (`=4`) is not a number, so its column stays text. Since #3420 a text value such as `-5` comes back whole and can be inferred as a number.

The response carries `import_summary.inferred_field_types` (`[{column, field_type}]`, present whenever the option was `true`), so the user is told exactly what was typed.

Why F over A: it costs nothing when unused, keeps every earlier CSV importing exactly as before, and gives API users a way to get typed fields from spreadsheets and other tools that A never can. Why F over E: the type freeze makes a wrong guess unrecoverable, so the person importing should make the call. Why not D: JSON already round-trips types losslessly.

*What would change this:* a real report that users need typed fields from CSV in the web import dialog (then add a toggle there, still off by default), or a decision to let a field's type change from a typed type back to `text` while it holds values (which would make E safe enough to consider as the default).

## Dated notes

- 2026-12-16: owner accepted the recommended option (F, opt-in inference); #1527 closed. The `1527` changelog fragment carries no "owner sign-off pending" text, so none was removed.

To reverse it (back to A): remove the `infer_field_types` option from `CSVImportOptionsSerializer` and `ImportOptionsAppliedSerializer`, the `inferred_field_types` summary key and its TypeScript types, the inference block in `_import_csv`, and the docs paragraphs in `docs/api/board-import.md` and `docs/features/export-import.md`. Removing a request option is a breaking change once released, so decide before 1.3.0 ships.

> **Note (2026-12-22, #3405):** the finished "If the owner approves" checklist was removed from this record. Git history has it.

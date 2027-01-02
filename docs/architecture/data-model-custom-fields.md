# Data model: custom fields

How custom field definitions and values are stored. The full entity tree is on [Data Model](data-model.md).

## CustomFieldDefinition / CustomFieldValue

Per-board typed metadata on cards (#371); a `Label` is an untyped tag. A `CustomFieldDefinition` is the board-scoped schema: a name, a `field_type` of `text` / `number` / `date` / `dropdown` / `checkbox` / `url` / `multi_select` / `person`, and for dropdowns and multi-selects a `choices_json` list. A `CustomFieldValue` is one card's value for one definition, unique per `(card, field_definition)`.

Three decisions worth knowing before changing either model:

- **One untyped `value` text column, not a column per type.** Typed columns mean sparse
  nulls and a schema migration every time a type is added. Casting and validation live at
  the serializer boundary instead, and every value is normalized to a canonical string
  (ISO dates, `"true"` / `"false"`) so equality comparisons need not know the type.

    The `url` type is the proof: it added a validation branch, not a column, and so
  did `multi_select` (#1391), which stores a canonical JSON array *string* (deduplicated,
  in choice order — `boards/custom_field_types.py`) in the same column. `person` (#1392,
  [ADR 0037](../adr/0037-person-custom-field.md)) stores a user id as text, so the database
  does not enforce the reference and a value outlives the person's access. History rows
  mark such values with `CardActivity.value_type`. Typed
  columns are deferred to the enterprise analytics work that would actually need SUM/AVG.
- **EAV with a cap of 30 definitions per board** (and 2 pinned to the card face). The
  `/full/` endpoint reads every card and every value, so an uncapped field count is a
  Cartesian blow-up; 500 cards × 30 fields is 15,000 value rows, which the prefetch loads
  in one query. Neither cap is expressible as a database constraint — both are counts over
  a board's rows — so they are enforced in the serializer, under a board row lock on write.
- **Clearing a field deletes its row** rather than storing `""`, so "unset" has exactly one
  representation.

`is_required` exists as a column but is **deprecated and never enforced in 1.x** (#1433):
enforcing it would make previously valid card writes fail. Column entry requirements
(`ColumnEntryRequirement`, #1923) are the per-column rule. See the
[decision record](../adr/0032-custom-field-is-required-deprecated.md#custom-field-is-required-is-deprecated-not-enforced).

Both definition models also carry three display-only number-format columns (#1391): `number_prefix` and `number_suffix` (`varchar(10)`, default `""`) and `number_decimals` (`smallint` with a `>= 0` check, nullable; `NULL` = "as typed", the API caps it at 10).

- They live on the *definition*, not the value. The value stays the plain number string, so exports, filtering and the value index are unaffected.
- They mean something only when `field_type` is `number`. The serializer rejects them on any other type and resets them when a definition is retyped away from `number` (migration `0065`).
- `number_style` (migration `0163`; `varchar(10)`, `plain` | `percent` | `currency`, default and `db_default` `plain`, no index) records the editor preset that filled the three columns.
    - It is intent metadata only: renderers read prefix, suffix and decimals, and the stored value is never rescaled (a percent field stores `"25"` for 25%).
    - The serializer keeps it consistent: `percent` needs prefix `""` and suffix `%`; `currency` needs prefix `$`, suffix `""` and decimals 0 or 2; any other combination is a 400.
    - Every pre-0163 row, including a legacy `%`-suffix field, is `plain`.
    - The derived-field engine is the planned reader of `percent` (as `value / 100`).

Both definition models also carry display-only threshold columns (#1122, migration `0101`; swimlane fields #2217, migration `0185`): `threshold_direction` (`varchar(5)`, database default `""` = off, else `above` / `below` / `band`), `threshold_warn` and `threshold_alert` (`double precision`, nullable; number fields), and `threshold_warn_days` and `threshold_alert_days` (`smallint`, nullable; date fields, a signed day offset from today).

Migration `0198` (#2219) adds six nullable columns to each model: `threshold_low_alert`, `threshold_low_warn`, `threshold_high_warn` and `threshold_high_alert` (`double precision`; the bounds of a `band`, number fields), and `threshold_warn_date` and `threshold_alert_date` (`date`; a fixed date the value is compared with, used with `above` / `below`).

- **Columns of their own:** a band or a fixed date leaves the older value columns null. A client that only knows those finds no threshold and shows no mark, rather than a wrong one.

- Like the number format, they live on the definition and never touch a value. The card face and the lane band mark a value that reaches a threshold with a shape and bold weight, never a color.
- Every rule (direction and values together, strict warn/alert ordering, bounds, the wrong-type 400 and the reset on retype) is enforced in the serializer, not by a database constraint, like the rest of this table. Typed day columns rather than reusing the number pair keep each column's meaning independent of `field_type`.
- On an `is_admin_only` swimlane field the threshold columns are served to board admins only, like the field's values; the rest of the definition reaches every role. See [Rule 28](../development/security-invariants-reads.md#rule-28-an-admin-only-swimlane-fields-thresholds-reach-board-admins-only).

Both definition models also carry `choice_colors` (`jsonb`, `NOT NULL`, default `'{}'`, #1391, migration `0066`): a `{choice text: palette key or hex}` map giving dropdown and multi-select choices an optional display color.

- It is a separate column rather than objects inside `choices_json`, so `choices` stays the plain string list every client, export and template already reads.
- Values are palette *keys* (`slate`, `blue`, `green`, `amber`, `red`, `violet`, `pink`, `teal`; `CHOICE_COLOR_KEYS` in `boards/custom_field_types.py`) or, since 1.3 (#2096, superseding #1391's "never hex"), a custom `#RRGGBB` hex stored upper-case. The frontend owns light/dark rendering: a key has a recorded pair, and a hex gets one derived by the contrast helper. Widening the accepted values needed no migration.
- The serializer prunes keys that are no longer choices on every write (renaming a choice drops its color) and clears the map when a definition is retyped away from a choice type.

The same shape exists for swimlanes: `SwimlaneCustomFieldDefinition` / `SwimlaneCustomFieldValue`, capped at 30 definitions (*raised in 1.3*) and 3 pinned per board. A swimlane typically represents an account or project, so it carries fewer, richer fields than a card.

It is a separate pair of tables rather than a `target_type` discriminator, so existing 1.0 response shapes (`BoardFullSerializer`, the CSV export header, the per-board cap count) never filter for scope. `is_admin_only` (default `true`) restricts a row field's values to board admins, reusing the `SwimlaneSerializer` / `SwimlaneAdminSerializer` split.

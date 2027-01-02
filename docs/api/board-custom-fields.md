# Board labels and custom fields

Manage labels, card custom fields and field sets.

## Labels

Label objects include a `uid` field — stable across renames, read-only.

### `GET /api/v1/boards/{id}/labels/`
List board labels. Available to all board members.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `color`. Any other value is ignored and the default order applies.

Paginated: the standard [envelope](index.md#pagination) `{ "count", "offset", "page_size", "results" }`, with `?offset` and `?page_size` (default `50`, max `200`).

### `GET /api/v1/boards/{id}/labels/{label_id}/`
Get a single label. Available to all board members.

### `POST /api/v1/boards/{id}/labels/`
Create a label. Requires board admin. *(1.3+)* Below admin is `403` before the body is validated (no `400` field errors); no board access is `404`.

**Request** `{ "name": "Bug", "color": "#EF4444" }`

**Request fields**

| Field | Required | Description |
|---|---|---|
| `name` | Yes | At most 50 characters, unique on the board. |
| `color` | No | `#RRGGBB` or `#RGB`. |

**Response** `201 Created`

```json
{"id": 1, "uid": "f9ffb681e4e064bb", "name": "Bug", "color": "#EF4444"}
```

**Errors**

| Status | Cause |
|---|---|
| `400 Bad Request` | `name` missing or already used (`{"name": ["A label with this name already exists on this board."]}`), or `color` is not hex. |
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | The token lacks the `write` scope, or your board role is below admin. |
| `404 Not Found` | The board does not exist or you have no access to it. |

### `PUT /api/v1/boards/{id}/labels/{label_id}/` / `PATCH /api/v1/boards/{id}/labels/{label_id}/`
Update a label. Requires board admin. *(1.3+)* Below admin is `403` before the body is validated (no `400` field errors); no board access is `404`.

**Writable fields:** `name`, `color` (hex, see [Color values](board-settings.md#color-values))

`PUT` and `PATCH` are both accepted. `PATCH` changes only the fields you send. `PUT` requires `name`; a `color` you leave out keeps its current value.

### `DELETE /api/v1/boards/{id}/labels/{label_id}/`
Delete a label. Requires board admin.

---

## Custom fields (since 1.2)

Typed, per-board fields that cards can carry: a label is an untyped tag, a custom field is a named key with a type. `GET /api/v1/boards/{id}/full/` also returns the definitions as `custom_field_definitions`. Card **values** are read and written through the [card endpoints](cards.md), not here.

Definition objects include a `uid` field — stable across renames, read-only.

**Limits:** at most **30** definitions per board. Pins come from two separate pools
*(changed in 1.3)*: at most **2** non-dimension fields with `show_on_card: true`,
and at most **3** [dimension](../features/dimension-fields.md#dimension-fields-13) fields (`is_dimension: true`) with
`show_on_card: true`. A pinned dimension never takes one of the 2 generic slots.

A write past either cap is a `400` on `show_on_card`: `"At most 2 custom fields can be shown on the
card face."` for the generic pool, `"Up to 3 checks can be pinned to the card. Unpin one to pin
another."` for the dimension pool. Turning `is_dimension` on for a pinned field moves it
into the dimension pool and is refused the same way when that pool is full. A JSON board
import counts the two pools the same way.

| Field | Type | Read-only | Description |
|---|---|---|---|
| `id` | integer | yes | Database primary key |
| `uid` | string | yes | Stable 16-character hex UID |
| `name` | string | no | Field name; unique within the board |
| `field_type` | string | no\* | One of `"text"`, `"number"`, `"date"`, `"dropdown"`, `"checkbox"`, `"url"` (see [URL fields](#url-fields)), `"multi_select"` (see [Multi-select fields](#multi-select-fields)), `"person"` (since 1.3, see [Person fields](#person-fields-since-13)) |
| `choices` | string[] | no | Permitted values; required and non-empty (at most 100, unique) for `"dropdown"` and `"multi_select"`, rejected for every other type |
| `position` | integer | yes | Display order; set on create and changed only via `reorder/` |
| `show_on_card` | boolean | no | Pin the field to the card face |
| `is_required` | boolean | no | **Deprecated.** Has no effect and is kept only for API compatibility |
| `help_text` | string | no | Hint shown next to the input |
| `number_prefix` | string | no | Display-only text before a number value; `""` (default) for none |
| `number_suffix` | string | no | Display-only text after a number value; `""` (default) for none |
| `number_decimals` | integer \| null | no | Fixed decimal places (0–10) for display; `null` (default) shows the number as typed |
| `number_style` | string | no | Format preset: `"plain"` (default), `"percent"` or `"currency"` (*Since 1.3*) |
| `choice_colors` | object | no | Display-only `{choice: color}` map; `{}` (default) for none |
| `threshold_direction` | string | no | `""` (default, off), `"above"`, `"below"` or `"band"` (*Since 1.3*) |
| `threshold_warn` | number \| null | no | *Since 1.3.* Warning threshold; `null` (default) for none. `"number"` fields only |
| `threshold_alert` | number \| null | no | *Since 1.3.* Alert threshold; `null` (default) for none. `"number"` fields only |
| `threshold_warn_days` | integer \| null | no | Warning threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `threshold_alert_days` | integer \| null | no | Alert threshold as a signed day offset from today; `null` (default) for none (*Since 1.3*) |
| `threshold_low_alert`, `threshold_low_warn` | number \| null | no | *Since 1.3.* The low side of a `"band"`; `null` (default) for none. `"number"` fields only |
| `threshold_high_warn`, `threshold_high_alert` | number \| null | no | *Since 1.3.* The high side of a `"band"`; `null` (default) for none. `"number"` fields only |
| `threshold_warn_date`, `threshold_alert_date` | string \| null | no | *Since 1.3.* Warning and alert threshold as a fixed `YYYY-MM-DD` date; `null` (default) for none. `"date"` fields only |
| `created_at` | string | yes | ISO 8601 creation timestamp |
| `has_values` | boolean | yes | `true` when at least one card, archived cards included, holds a value for this field (*Since 1.3*) |
| `is_dimension` | boolean | no | Marks a `"dropdown"` field as a [dimension](../features/dimension-fields.md#dimension-fields-13); `false` by default (*Since 1.3*) |
| `choice_resolutions` | object | no | `{choice: resolution}` map, each `"open"`, `"satisfied"` or `"not_applicable"` (*Since 1.3*) |
| `choice_renames` | object | write-only | `{old choice: new choice}`: update the cards holding the old name in the same save. Never returned; see [Renaming a dimension's choice](#renaming-a-dimensions-choice) (*Since 1.3*) |

**Yes, but:**

- **`is_required`:**
    - Marked `deprecated: true` in the OpenAPI schema. Still accepted on write and returned unchanged, but never enforced in 1.x: a card write that leaves the field empty is accepted.
    - To require a value before a card enters a column, use [entry requirements](board-columns.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13). Removed only in a future major release.
- **`show_on_card`:** max 2 non-dimension fields per board, plus a separate max of 3 dimensions (*1.3+*); see **Limits** above.
- **`number_prefix`:** `"number"` fields only; see [Number formatting](#number-formatting).
- **`number_suffix`, `number_decimals`:** `"number"` fields only.
- **`number_style`:**
    - Display-only; non-plain on `"number"` fields only, and it must agree with the prefix, suffix and decimals; see [Number format presets](#number-format-presets-since-13).
    - Returned on every response; a create without it is `"plain"`.
- **`choice_colors`:**
    - Each color is a palette key or a `#RRGGBB` hex (*hex since 1.3*).
    - `"dropdown"` and `"multi_select"` fields only; see [Choice colors](#choice-colors).
- **`threshold_direction`:** `"number"` and `"date"` fields only, and `"band"` on `"number"` fields only; see [Threshold marking](#threshold-marking).
- **`threshold_warn_days`, `threshold_alert_days`:** `"date"` fields only, like the two fixed dates.
- **`has_values`:** while it is `true`, `field_type` cannot be changed.
- **`is_dimension`:** refused on any other type, and cannot be turned off while the field is a column track or a swimlane marks it not applicable.
- **`choice_resolutions`:**
    - A choice with no entry is open.
    - Dimensions only: a non-empty map on another field is a `400`, and entries for removed choices are dropped.

\* `field_type` is writable only while the definition has zero values (`has_values` is `false`) — see the `PATCH`
errors below.

### URL fields

A `"url"` field stores a web address, on card and swimlane fields. Like every type it is text-backed: the value is the stored string.

- **Validated on write** like a card's
  [external ref](cards.md#external-ref-since-12) URL: it must be an absolute
  `http://` or `https://` URL with a host. Any other scheme (`javascript:`, `data:`,
  `ftp:`, `mailto:` — matched case-insensitively), a missing scheme (`example.com`),
  embedded whitespace or control characters, a backslash, a percent-encoded host,
  credentials (`user:pass@`), or an invalid port is rejected with `400 Bad Request`.
- **At most 500 characters**, the cap that applies to every custom field value. A longer
  URL is rejected, never truncated.
- **Stored as sent** (after trimming surrounding whitespace) — the scheme's case and the
  rest of the URL are not rewritten. The API does not add a missing `https://`; the web
  UI does that before it sends the value.
- `choices` is rejected for a `"url"` field, as for every type that cannot carry choices
  (anything but `"dropdown"` and `"multi_select"`).
- **Clients that do not recognize `"url"`** should render the value as plain text (it is always a string). A client that renders a link must still check the scheme at render time and use `rel="noopener noreferrer"`.
- Enterprise `CUSTOM_FIELD_VALIDATORS` hooks receive `"url"` as the `field_type` and run
  after this validation.

### Multi-select fields

A `"multi_select"` field holds any number of the definition's `choices`, on card and swimlane fields. **The `value` on the wire is still a string**: a JSON array encoded as a string, never a JSON array.

```json
{ "field_definition": 14, "value": "[\"web\",\"ios\"]" }
```

- **Canonical form.** The stored and returned string is compact JSON (`["web","ios"]`, no
  spaces, non-ASCII unescaped), **deduplicated**, current choices **in `choices` order**, then
  any orphaned entries (see below). So reordering the same set is not a change: the row is not
  rewritten and no `custom_field_value_changed` /
  `swimlane_custom_field_value_changed` signal fires.
- **Accepted on write** — any of: an array of strings (`"value": ["ios", "web"]`); the JSON
  array string a read returned (so echoing a payload back is a no-op); a plain string, read
  as a single entry (`"value": "web"`). `""`, `null` and `[]` (or an array of blank
  strings) clear the field. Surrounding whitespace on each entry is trimmed.
- **Every entry must be a current choice — or already stored on that card or swimlane.**
  Anything else is a `400`: `'<entry>' is not a choice for '<name>'.` A non-string entry
  (or a nested array) is a `400`: `Each value of '<name>' must be a string.` An object, a
  boolean, or an entry containing NUL (`\u0000`) is also a `400`.
- **At most 500 characters, measured on the canonical string.** Over the cap is a `400`,
  never a truncation: `'<name>' value is longer than 500 characters.` The same message is
  returned, without parsing, for an array of more than 500 entries or a JSON array string
  longer than 2,000 characters.
- **Permissions** follow the owner's other writes: a card value needs board member or
  above, under the same ownership gate as any card edit; a swimlane value needs board admin.
- **Orphans are kept.** Renaming or removing a choice never rewrites stored values: the
  old entry is returned as stored and may be kept or dropped on later writes to that card or
  swimlane. It cannot be added anywhere it is not already stored. Render it like any other
  value.
- `field_type` follows the same freeze rule as every type — it cannot change once any value
  exists — so there is no conversion path to or from `"dropdown"`.
- **Clients that do not recognize `"multi_select"`** should render the value as plain text;
  it is always a string.
- **Export.** The JSON export carries the stored string unchanged. The CSV export writes the
  entries joined with `"; "` (`web; ios`), [formula-escaped](board-export.md#csv-formula-escaping)
  as one cell like every other CSV cell.
- **Extension points.** Enterprise `CUSTOM_FIELD_VALIDATORS` /
  `SWIMLANE_CUSTOM_FIELD_VALIDATORS` hooks receive `field_type == "multi_select"` and the
  canonical string (for example `'["web","ios"]'`), never a list. A rewriting hook must return
  the same shape; its value is re-canonicalized and re-checked against the 500-character cap,
  and anything but a JSON array of strings is a `400`. The `custom_field_value_changed` and
  `swimlane_custom_field_value_changed` signals send `old_value`/`new_value` as the
  canonical strings — the whole set, not a per-entry diff.

### Person fields (since 1.3)

A `"person"` field names one person, on card and swimlane fields. The `value` on the wire is that user's id as a string of decimal digits:

```json
{ "field_definition": 21, "value": "42" }
```

- **Who can be named:** an active account in the board's member list: the owner, a direct member or a member through the board's groups, viewers included. Access to all content alone does not count.
- **Anyone else** is a `400` with one message, whether the id is unknown, deactivated or not on the board: `'<name>' must be the id of an active member of this board.` A username or an email is refused the same way.
- **Repeating the stored value is accepted** even if that person has since left, so a client can send back what it read. They can't be set anywhere else.
- **A write may send the id as a number.** It is read back as a string. `""` and `null` clear the field.
- **The value stays** when the person leaves the board, is deactivated or has their account deleted. Group moves that unassign cards don't touch it.

**Showing a name:** look the id up in `members` of `GET /api/v1/boards/{id}/full/`.

- Show the name when that row has a board role (`admin`, `member`, `collaborator` or `viewer`) and `is_active` is not `false`. Otherwise show "Former member".
- A row with `role: "site_admin"` reaches site admins only and can't be named, so treat it as "Former member" too.
- Values, events and webhooks never carry the name, so a rename needs no update.

**Yes, but:**

- **Nobody is notified** when a person field is set or changed.
- **Filtering is up to the client.** There is no server-side filter on custom field values.
- **Admin-only swimlane fields** work as for every type: values go to board admins only and are left out of events.
- **Entry requirements** accept `filled` only. A former member counts as filled.
- **The type can't change** to or from `"person"` once a value exists, so text never becomes a person.
- **Clients that do not recognize `"person"`** should render the value as plain text, which is a number.
- **Exports carry the username,** never the id. See [Custom fields on import](board-import.md#custom-fields-on-import).
- **Extension points:** `CUSTOM_FIELD_VALIDATORS` and `SWIMLANE_CUSTOM_FIELD_VALIDATORS` hooks receive the id string. A replacement must be `""` or the id of an active member of the board. The change signals send the id strings.

### Number formatting

Three optional, **display-only** settings on a card or swimlane `"number"` definition. They change rendering, never the value: on the wire, in exports and in filters it stays the plain number string the user entered.

```json
{ "name": "Budget", "field_type": "number", "number_prefix": "$", "number_suffix": " USD", "number_decimals": 2 }
```

| Field | Type | Default | Rule |
|---|---|---|---|
| `number_prefix` | string | `""` | At most 10 characters, stored exactly as sent (spaces are **not** trimmed, so `"$ "` is a valid prefix) |
| `number_suffix` | string | `""` | At most 10 characters, stored exactly as sent (`" h"`). |
| `number_decimals` | integer or `null` | `null` | `0`–`10` inclusive. `null` means "render the number as typed". |

- **All three are optional** on create and `PATCH`; omitted, they keep their defaults (or
  current values), which reproduce the pre-1.2 rendering exactly, so clients that ignore them
  are unaffected.
- **Only on a number field.** On any other `field_type`, a non-default value is a
  `400 Bad Request` keyed by the offending field:
  `{"number_prefix": ["Number format options can only be set on a number field."]}`.
  Sending the defaults (`""`, `""`, `null`) is always accepted, so a client may send all
  three keys for every type. A `PATCH` is checked against the definition's stored type
  when `field_type` is not in the body.
- **Changing the type clears them.** When a definition with no values is retyped away from
  `"number"`, all three are reset to their defaults in the same write. Sending a
  non-default format in the same request as the retype is a `400`.
- **Other `400`s:** `number_decimals` below 0 (`Ensure this value is greater than or equal
  to 0.`), above 10 (`Ensure this value is less than or equal to 10.`), or not an integer
  (`A valid integer is required.`); a prefix or suffix over 10 characters (`Ensure this
  field has no more than 10 characters.`), containing NUL (`Null characters are not
  allowed.`), or `null` (`This field may not be null.`).
- **Rendering (the web UI's rule, recommended for other clients):** a value that does not
  parse as a finite number is shown raw.
    - With `number_decimals` `null`, the number is shown with its digits **as typed**, plus
      thousands grouping for a plain decimal (`"33000"` → `$33,000`; *changed in 1.3*); a
      `+`-signed or exponent form stays as typed (`"+5"` → `$+5`, `"1e3"` → `$1e3`).
    - With it set, round to that many places, half away from zero, with thousands grouping
      (`1e3` → `1,000`, `"1.005"` at 2 → `1.01`).
    - Round the decimal string itself, not a binary float: the web UI keeps every digit,
      including beyond 2^53 (*changed in 1.3*). Computed values are a different case: the API
      returns them as a JSON number, so a total beyond 2^53 reaches a JavaScript client
      already rounded.
    - Then add the prefix and suffix verbatim, with a minus sign **before** the prefix (`-$5.00`).
- **Export.** The JSON export's `custom_fields` and `swimlane_custom_fields` entries carry
  the three keys (additive — `schema_version` is unchanged); card and swimlane values stay
  the raw number string in both JSON and CSV.
- **Events.** `custom_field.created` / `custom_field.updated` and
  `swimlane_custom_field.created` / `swimlane_custom_field.updated` carry the full
  definition, so the three fields arrive with them.

### Number format presets (since 1.3)

Optional `number_style` on a card or swimlane `"number"` definition records which preset filled the prefix, suffix and decimals. It is **display-only**: renderers read `number_prefix`, `number_suffix` and `number_decimals`, and the stored value is never rescaled (a percent field stores `"25"` for 25%).

```json
{ "name": "Win rate", "field_type": "number", "number_style": "percent", "number_prefix": "", "number_suffix": "%", "number_decimals": 1 }
```

| `number_style` | Requires |
|---|---|
| `"plain"` (default) | Nothing: free prefix, suffix and decimals (every pre-1.3 field, including legacy `%`-suffix fields, stays `plain`) |
| `"percent"` | `number_prefix` `""` and `number_suffix` `"%"`. |
| `"currency"` | `number_prefix` `"$"`, `number_suffix` `""`, and `number_decimals` `0` or `2`. |

- **Optional.** Omitted on create it is `"plain"`; omitted on `PATCH`/`PUT` it keeps its stored value. It is returned in every definition response, in the board `/full/` definitions, and in the `custom_field.created` / `custom_field.updated` and `swimlane_custom_field.created` / `swimlane_custom_field.updated` events.
- **Checked against the resulting values.** On `PATCH` each rule uses the submitted value, else the stored one, so changing only `number_suffix` on a percent field to `"x"` is a `400`. Each failure is keyed on the offending option, for example `{"number_suffix": ["A percent field's suffix must be '%'."]}`, `{"number_prefix": ["A currency field's prefix must be '$'."]}`, `{"number_suffix": ["A currency field has no suffix."]}`, `{"number_decimals": ["A currency field shows 0 or 2 decimal places."]}` and `{"number_prefix": ["A percent field has no prefix."]}`.
- **Only on a number field.** A non-plain value on any other `field_type` is a `400` keyed `number_style`: `Number format options can only be set on a number field.` An invalid choice is the standard `"..." is not a valid choice.` `400`. Sending `"plain"` is always accepted.
- **Changing the type clears it.** Retyping a definition away from `"number"` resets `number_style` to `"plain"` along with the other format options.
- **Export / import.** The JSON export's `custom_fields` and `swimlane_custom_fields` entries carry `number_style` (additive; `schema_version` stays `2`). A file without the key imports as `"plain"`.

### Threshold marking

> **Added in 1.3**

Optional, **display-only** thresholds on a card or [swimlane custom field](board-swimlanes.md#swimlane-custom-fields-since-12), of type `"number"` or `"date"`. A client marks a value that reaches a threshold; the value never changes.

Both follow the same rules, except that an admin-only swimlane field's thresholds are [shown to board admins only](board-swimlanes.md#thresholds-on-admin-only-fields-since-13). The fields are **stable and additive**; a client that ignores them is unaffected.

```json
{ "name": "Spend", "field_type": "number", "threshold_direction": "above", "threshold_warn": 5000, "threshold_alert": 6000 }
{ "name": "Renewal", "field_type": "date", "threshold_direction": "below", "threshold_warn_days": 14, "threshold_alert_days": 0 }
{ "name": "Stock", "field_type": "number", "threshold_direction": "band", "threshold_low_alert": 5, "threshold_low_warn": 10, "threshold_high_warn": 90, "threshold_high_alert": 95 }
{ "name": "Delivery", "field_type": "date", "threshold_direction": "above", "threshold_warn_date": "2027-03-01", "threshold_alert_date": "2027-04-01" }
```

| Field | Type | Default | Rule |
|---|---|---|---|
| `threshold_direction` | string | `""` | `""` (off), `"above"`, `"below"`, or `"band"` (too low or too high; `"number"` fields only). |
| `threshold_warn`, `threshold_alert` | number or `null` | `null` | `"number"` fields only. Finite, between `-1e15` and `1e15`. |
| `threshold_warn_days`, `threshold_alert_days` | integer or `null` | `null` | A signed day offset from today on `"date"` fields only, between `-3650` and `3650` (`-3` is three days ago) |
| `threshold_low_alert`, `threshold_low_warn`, `threshold_high_warn`, `threshold_high_alert` | number or `null` | `null` | The bounds of a `"band"`, same limits as `threshold_warn`. |
| `threshold_warn_date`, `threshold_alert_date` | `YYYY-MM-DD` string or `null` | `null` | A fixed date on `"date"` fields only, used with `"above"` or `"below"`. |

- **All of them are optional** on create and `PATCH`. Omitted keys keep their current values
  (or the defaults on create). A `PATCH` is checked against the stored values for any key
  it does not send, and against the stored type when `field_type` is not in the body.
- **Band.** At least one low and one high threshold are required (`400` keyed
  `threshold_low_warn` or `threshold_high_warn`, whichever side is empty). The ones you set
  must strictly increase: low alert, low warning, high warning, high alert. Otherwise `400`
  keyed by the higher one of the pair. `threshold_warn` and `threshold_alert` must be `null`,
  stored values included (`400` keyed by the field): to change a one-sided threshold to a band,
  send them as `null`.
  There is no band for date fields (`400` keyed `threshold_direction`).
- **Fixed dates.** A `"date"` field uses day offsets or fixed dates, never both (`400` keyed
  by the date). Stored day offsets count, so to change a field to fixed dates, send both day
  offsets as `null`; sending a day offset clears stored dates. A fixed date is compared with the **field's value**, not with today: `"above"`
  `2027-03-01` marks a card whose date is March 1, 2027 or later, whatever day it is now.
- **Clients that send only the five older keys** (`threshold_direction`, `threshold_warn`,
  `threshold_alert` and the two day offsets) keep working. Sending back the values they read
  changes nothing. Turning thresholds off, or setting a one-sided threshold or a day offset,
  clears a stored band or fixed date that the request does not mention. A band or a fixed date
  never uses an older key, so such a client shows no mark for it.
- **Direction and values go together.** With `threshold_direction` `""`, every threshold
  must be `null` (`400` keyed `threshold_direction`). With `"above"` or `"below"`, at least
  one threshold of the field's type is required (`400` keyed `threshold_warn` or
  `threshold_warn_days`). Turning thresholds off therefore means sending `""` together with
  a `null` for each stored `threshold_warn`, `threshold_alert` or day offset; a stored band or
  fixed date that the request does not mention is cleared.
- **Ordering.** When both are set, the alert threshold must be strictly beyond the warning
  in the direction: above, `alert > warn`; below, `alert < warn`. Otherwise `400` keyed
  `threshold_alert` / `threshold_alert_days` / `threshold_alert_date`. Changing only the direction re-checks the
  stored pair.
- **Wrong type or direction.** A non-null number threshold on a `"date"` field, a day or date
  threshold on a `"number"` field, a low or high threshold with `"above"` or `"below"`, or any
  non-default threshold on another type is a `400` keyed by the offending field. Sending the defaults (`""` and `null`s) is always accepted.
- **Changing the type clears them.** Retyping a definition (possible only while it has no
  values) resets them all to their defaults unless the same request sets thresholds valid
  for the new type.
- **Other `400`s:** `NaN` or infinity (`A valid number is required.`), a value out of
  range (`Ensure this value is less than or equal to …`), a non-integer day offset
  (`A valid integer is required.`), a malformed date, an unknown direction (`"sideways" is not a valid choice.`).
  Errors are plain field-keyed lists, like [number formatting](#number-formatting).
- **Evaluation (the web UI's rule, recommended for other clients):** boundaries are
  **inclusive**. `"above"` marks a value at or over a threshold, `"below"` one at or under
  it, and the alert level wins over the warning. `"band"` marks a value at or under a low
  threshold or at or over a high one.

    A number value is compared as a finite
  number (`"1e3"`, `"+5"`, `"1.50"` all parse); one that does not parse is not marked. A
  date value is compared by its day offset from **today in the viewer's timezone** (the
  same "today" as due dates), or directly with a fixed date, which gives the same result in
  every timezone; a value that is not a calendar date is not marked.
- **Export and import.** The JSON export's `custom_fields` and
  `swimlane_custom_fields` entries carry every threshold key (additive; `schema_version` is
  unchanged), and import validates them with the same rules. A file without the keys
  imports with thresholds off. A 1.2 server ignores them on import; a 1.3 pre-release from
  before bands and fixed dates refuses a file in which a field uses one (`400`, nothing is
  imported). A non-admin's export leaves out an admin-only swimlane definition
  entirely, so its thresholds never leave in a file.
- **Board `/full/`.** `custom_field_definitions` and `swimlane_custom_field_definitions`
  carry every threshold key; an admin-only swimlane field's read as off below `admin`.
- **Events.** `custom_field.created` / `custom_field.updated` and the
  `swimlane_custom_field.*` [events](websocket-events-fields.md#custom-field-events-since-12) carry the
  full definition, so the threshold fields arrive with them.

### Choice colors

> **Changed in 1.3:** a value may also be a custom `#RRGGBB` hex.

An optional, **display-only** color per choice on a card or swimlane `"dropdown"` or `"multi_select"` definition. `choices` stays a plain list of strings; colors live in a separate map keyed by choice text. Values are never touched.

```json
{ "name": "Severity", "field_type": "dropdown", "choices": ["Low", "High"], "choice_colors": { "High": "red", "Low": "#2F855A" } }
```

- **Shape.** An object mapping a choice (its text, exactly as in `choices`) to a palette
  key or a hex color. Default `{}`. A choice with no entry has no explicit color; the web UI renders it
  with its automatic dot.
- **A palette key or a hex color.** The palette keys are `slate`, `blue`, `green`,
  `amber`, `red`, `violet`, `pink`, `teal` (case-sensitive: `RED` is refused); the client
  owns how each key looks in light and dark themes.
    - *Since 1.3*, a value may instead be a custom `#RRGGBB` hex. The server accepts either
      case and **stores and returns it upper-case** (`#2f855a` reads back as `#2F855A`), so
      every response matches the schema pattern `^#[0-9A-F]{6}$`.
    - `#RGB`, CSS names and `rgb()` are refused. The web UI derives a legible text and tint
      pair for any hex in both themes, so a near-white or near-black custom color stays
      readable.
- **Optional** on create and `PATCH`; omitted, the map keeps its default (or current
  value). Sending `{}` is always accepted, for every `field_type`.
- **Stale keys are pruned, not refused.** On every write, entries whose key is not one of
  the definition's current `choices` (after the choices in the same request are applied,
  or the stored ones when `choices` is not sent) are dropped silently.
    - Keys are matched after trimming surrounding whitespace, like `choices`.
    - So **renaming or removing a choice drops its color**: the choice text is the key, and a
      color is not carried over to a renamed choice.
    - A `PATCH` that only changes `choices` prunes the stored map the same way.
- **Changing the type clears it.** When a definition is retyped away from `"dropdown"` /
  `"multi_select"`, the map is reset to `{}` in the same write. Retyping between
  `"dropdown"` and `"multi_select"` keeps it.
- **Errors** — all `400 Bad Request`, keyed by `choice_colors`:

    | Cause | Message |
    |---|---|
    | A non-empty map on any other `field_type` (judged against the stored type when the body does not change it) | `Choice colors can only be set on a dropdown or multi-select field.` |
    | Not an object (a list, string, number, boolean) | `Choice colors must be an object mapping a choice to a color.` |
    | `null` | `This field may not be null.` |
    | More than 100 entries (the per-field choice cap) | `At most 100 choice colors are allowed.` |
    | A key containing NUL (`\u0000`) | `Choice color keys must be choice names without NUL (0x00) characters.` |
    | A value that is neither a palette key nor a `#RRGGBB` hex (other case of a key, `#RGB`, a CSS name, a non-string) | `Choice colors must be one of: slate, blue, green, amber, red, violet, pink, teal, or a hex color as #RRGGBB.` |

- **Rendering (the web UI's rule, recommended for other clients):** a value whose choice
  has a known color key or a hex renders as a tinted badge **with its text label** — color
  never carries meaning alone. A value that is no longer a choice (an orphan), or a value
  the client does not recognize (a key added by a newer server), renders neutral, label
  shown. A client built before 1.3 that only knows palette keys renders a hex choice
  neutral the same way.
- **Export.** The JSON export's `custom_fields` and `swimlane_custom_fields` entries carry
  `choice_colors` (additive: `schema_version` is unchanged; `choices` is unchanged). Card
  and swimlane values are unchanged in JSON and CSV.
    - A non-admin exporter does not receive an `is_admin_only` swimlane definition at all,
      colors included.
    - Exports from before 1.3 import into 1.3 unchanged.
    - An export that carries a hex choice color, imported into a server older than 1.3, is
      refused with a `400` for the **whole import** (that server validates `choice_colors`
      as palette keys only); remove the hex entries, or upgrade the target server first.
    - During a rolling upgrade to 1.3, a pre-1.3 server process that handles a write to a
      definition holding a hex color drops that entry (it re-filters the stored map against
      palette keys); re-pick the color once the upgrade completes.
- **Events.** `custom_field.created` / `custom_field.updated` and
  `swimlane_custom_field.created` / `swimlane_custom_field.updated` carry the full
  definition, so `choice_colors` arrives with them (an additive field).

### `GET /api/v1/boards/{id}/custom-fields/`
Lists definitions in `position` order. Available to **all board members, including viewers**, who need the schema to read values. Paginated with the project-wide offset pagination.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)). Accepted fields: `id`, `uid`, `name`, `field_type`, `choices_json`, `position`, `show_on_card`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `choice_colors`, `number_style`, `threshold_direction`, `threshold_warn`, `threshold_alert`, `threshold_warn_days`, `threshold_alert_days`, `created_at`, `is_dimension`, `choice_resolutions`, `field_set`. Any other value is ignored and the default order applies.

### `GET /api/v1/boards/{id}/custom-fields/{field_id}/`
Get a single definition. Available to all board members.

### `POST /api/v1/boards/{id}/custom-fields/`

Create a definition. Requires board admin. *(1.3+)* Below admin is `403` before the body is validated (no `400` field errors); no board access is `404`.

**Request** `{ "name": "Array Type", "field_type": "dropdown", "choices": ["raid6", "raid10"], "show_on_card": true }`

A number field may also carry display-only formatting — see [Number formatting](#number-formatting):
`{ "name": "Budget", "field_type": "number", "number_prefix": "$", "number_suffix": " USD", "number_decimals": 2 }`

A dropdown or multi-select field may also color its choices — see [Choice colors](#choice-colors):
`{ "name": "Severity", "field_type": "dropdown", "choices": ["Low", "High"], "choice_colors": { "High": "red" } }`

`position` is server-assigned (appended to the end) and ignored if supplied.

**Errors:**

- `400 Bad Request` if any of these holds:
    - the name is blank or already used on this board;
    - a dropdown or multi-select has no choices, or a type that cannot carry choices supplies them;
    - a non-number type supplies a [number format](#number-formatting) option;
    - a number format option or `number_style` is out of range or inconsistent (see [Number format presets](#number-format-presets-since-13));
    - `choice_colors` is malformed or set on a type without choices (see [Choice colors](#choice-colors));
    - the board already has 30 definitions;
    - a pin with `show_on_card` would exceed its pool (a third non-dimension field or a fourth dimension; see **Limits** under [Custom fields](#custom-fields-since-12)).

**Request fields**

| Field | Required | Description |
|---|---|---|
| `name` | Yes | At most 100 characters, unique on the board. |
| `field_type` | No | Default `text`; see [Custom fields](#custom-fields-since-12). |
| `choices` | For dropdown and multi-select | List of strings. |
| `show_on_card`, `is_required`, `is_dimension` | No | Booleans. |
| `help_text` | No | At most 255 characters. |

**Response** `201 Created`

```json
{
  "id": 1, "uid": "7e18d43e64d3a69e", "name": "Array Type", "field_type": "dropdown",
  "choices": ["raid6", "raid10"], "position": 0, "show_on_card": true, "is_required": false,
  "help_text": "", "number_prefix": "", "number_suffix": "", "number_decimals": null,
  "choice_colors": {}, "number_style": "plain", "threshold_direction": "",
  "threshold_warn": null, "threshold_alert": null, "threshold_warn_days": null,
  "threshold_alert_days": null, "threshold_low_alert": null, "threshold_low_warn": null,
  "threshold_high_warn": null, "threshold_high_alert": null, "threshold_warn_date": null,
  "threshold_alert_date": null, "created_at": "2026-12-23T21:52:56.480260Z", "has_values": false,
  "is_dimension": false, "choice_resolutions": {}, "field_set": null
}
```

Besides the `400` cases above, this endpoint answers `401` (no valid credential), `403` (below admin, or a token without the `write` scope) and `404` (no access to the board).

### `PATCH /api/v1/boards/{id}/custom-fields/{field_id}/` / `PUT /api/v1/boards/{id}/custom-fields/{field_id}/`
Update a definition. Requires board admin. *(1.3+)* Below admin is `403` before the body is validated (no `400` field errors); no board access is `404`.

**Writable fields:** `name`, `field_type`, `choices`, `show_on_card`, `is_required`, `help_text`, `number_prefix`, `number_suffix`, `number_decimals`, `number_style`, `choice_colors`, `is_dimension`, `choice_resolutions`, `choice_renames`, and the `threshold_*` fields

`PATCH` and `PUT` are both accepted. `PATCH` changes only the fields you send and is the one to use for a rename or a single-option change.

`PUT` requires `name`; any other writable field you leave out keeps its current value, it is not reset to its default. Every rule and error below applies to both.

> Removing (or renaming) a choice on a dropdown or multi-select does **not** rewrite cards
> that already hold it: the stored value keeps reading back. A dropdown value that is no
> longer a choice can no longer be written again; a multi-select entry that is no longer a
> choice may be re-written on the same card (kept alongside other edits) but not added
> anywhere else — see [Multi-select fields](#multi-select-fields). The one exception is
> `choice_renames` on a dimension or the board's class of service field, below.

> `field_type` is frozen once any card holds a value for the field, because a stale `CustomFieldValue` is never revalidated or migrated, so a change would corrupt it silently. To change it, delete and recreate the field.
>
> A field with zero values may change type freely. This release has no `text` → `dropdown` (or any other) conversion path.

**Errors:**

- `400 Bad Request` if `field_type` changes on a definition with at least one `CustomFieldValue`.
- `400 Bad Request` for a [number format](#number-formatting) option out of range, or on a
  non-number field (judged against the stored `field_type` when the body does not change it).
- `400 Bad Request` with a `choice_colors` key for a malformed map, a value that is neither a
  palette key nor `#RRGGBB` hex, or a non-empty map on a type without choices; see
  [Choice colors](#choice-colors) (which also covers pruning and clearing).
- `400 Bad Request` with a `choice_renames` key for a map that cannot be applied; see [Renaming a dimension's choice](#renaming-a-dimensions-choice).
- `400 Bad Request` with an `is_dimension` key when `is_dimension: false` is sent for a
  [dimension](../features/dimension-fields.md#turn-a-dimension-off) that a column still depends
  on: it is one of the column's tracks, or *(since 1.3)* a column's
  [entry requirement](cards.md#entry-requirements-since-13-1923) uses `satisfied` on it.
    - The requirement message names those columns, for example `"Entry requirements on Build,
      Release need this check to be done. Change them in Rules & limits first, then turn
      this off."` The field and its requirements are left unchanged: change or remove the
      requirement first.
    - *(since 1.3)* A swimlane not-applicable exception left on a field that no column tracks no
      longer refuses the change; it is deleted with the flag, and the lane emits `swimlane.updated`.
    - An `is_dimension` value equal to the stored one is never refused.

*(since 1.3)* **`is_dimension` and card plans:** turning it off hides every card's [`dimension_plans`](card-crud.md#get-apiv1boardsboard_idcardsid) entry for the field and keeps it; turning it on again brings the entries back unchanged.

- **Turning off** clears `choice_resolutions`, writes no card history and changes no card's `version`. No `card.*` event is sent for the hidden plans.
- **Turning on** with plans to bring back adds 1 to the `version` of each card holding one, archived cards included, and leaves its `updated_at`. After `custom_field.updated`, one [`card.bulk_updated`](websocket-events-cards.md) `{ "card_ids": [], "reload": true }` is sent if any of those cards is not archived, whatever their number: re-read the board. `choice_resolutions` is not restored; send it in the same request.

*(1.3+)* Renaming a field that a column's entry requirement names, on a child board, sends one `card.children_bulk_changed` `{ "parent_ids": [] }` to each parent board with a live parent linked to a live child on it, so the Children Move dialog's rules line shows the new name. A rename of a field no requirement names sends none.

#### Renaming a dimension's choice

> **Added in 1.3**

A card stores its choice by name, so on a [dimension](../features/dimension-fields.md#rename-a-choice) a card left on an old name reads as open. Send `choice_renames`, `{old name: new name}`, with the new `choices` to update those cards in the same save:

```json
{ "choices": ["Pending", "Signed off"], "choice_renames": { "Approved": "Signed off" } }
```

- **Which fields:** a dimension, or the board's [class of service field](board-columns.md#class-limits-since-13). On the class field, each column's limit for the old name moves to the new one in the same save.
- **Optional and write-only.** Without it, or with `{}`, no card changes. It is never in a response or an event.
- **All entries apply at once**, so a swap (`{ "A": "B", "B": "A" }`) or a chain is safe. Names are trimmed, and an entry whose names are equal is ignored.
- **Each card holding an old name**, archived cards included, gets the new value, a `custom_field_changed` history entry, a new `updated_at` and 1 added to its `version`. `value_changed_at` is kept: a rename is not a change of state.
- **`choice_resolutions`** follows the rename when you do not send it. If you send it, use the new names. **`choice_colors`** does not follow, because a color is keyed by the choice's name on every field that has choices and no card value depends on it: send the color under the new name to keep it.
- **Saved filters** that name the old choice are not changed, because filters in use live in each person's browser, beyond the server's reach, and changing only the saved ones would leave the two different. An "is any of" filter on the old name no longer matches the updated cards, and an "is none of" filter no longer excludes them. Tracked in [#3500](https://gitlab.com/visiban/visiban/-/issues/3500).
- **Events:** `custom_field.updated`, then a `card.updated` for each updated card that is not archived, or one [`card.bulk_updated`](websocket-events-cards.md) reload above 100 such cards or when the same save turns `is_dimension` on.
- **Errors:** all `400 Bad Request` keyed by `choice_renames`, and nothing is written:

    | Cause | Message |
    |---|---|
    | Not an object | `Choice renames must be an object mapping an old choice name to its new name.` |
    | `null` | `This field may not be null.` |
    | More than 100 entries | `At most 100 choice renames are allowed.` |
    | A name that is not a string, is blank, or contains NUL (`\u0000`) | `Choice renames must use non-empty choice names without NUL (0x00) characters.` |
    | The same old name twice after trimming | `"A" is renamed more than once.` |
    | A create, or no `choices` in the body | `Choice renames need the new choice list in the same request, on an existing field.` |
    | The field is neither a dimension after the save nor the board's class of service field | `Choice renames can only be used on a check or the board's class of service field.` |
    | An old name that is not a stored choice, for example because another admin changed the list | `This field's choices have changed. Reload and try again.` |
    | A new name that is not in the submitted `choices` | `"X" is not in the new choice list.` |
    | Two old names with one new name | `Two choices can't be renamed to the same name.` |
    | A new name that is a stored choice you are not renaming too | `"X" is already a choice on this field. Rename it too, or pick another name.` |

### `GET /api/v1/boards/{id}/custom-fields/{field_id}/choice-usage/`

> **Added in 1.3**

How many cards hold each choice of a `"dropdown"` field. Requires board admin.

**Response `200 OK`:**

```json
{ "choices": [ { "choice": "Approved", "cards": 12, "archived_cards": 3 }, { "choice": "Pending", "cards": 0, "archived_cards": 0 } ] }
```

- One entry per current choice, in `choices` order, zeros included. Values that are no longer a choice are not counted.
- `cards` does not include archived cards; `archived_cards` counts only those.

**Errors:** `403 Forbidden` below board admin; `404 Not Found` without access to the board, for a field on another board, or for a field that is not a `"dropdown"`.

### `DELETE /api/v1/boards/{id}/custom-fields/{field_id}/`
Delete a definition. Requires board admin.

*(1.3+)* Deleting the board's [class of service field](board-columns.md#class-limits-since-13) sets `class_of_service_field` to `null`, so no class limit applies afterward.

*(1.3+)* On a child board, deleting a field an entry requirement names sends the same Children view frame as a rename. **Every card's value for that field is deleted
with it.** So is every card's [dimension plan](card-moves.md#dimension-plans-since-13) for it, including one hidden while `is_dimension` is off; no card history is written. So is every [computed value](board-computed-values.md#computed-values-since-13) that reads the field or, since 1.3, groups by it.

It also deletes every [entry requirement](../features/entry-requirements.md) that names the field. Add `?dry_run=true` first to see which; see below.

**Response** `204 No Content`.

### Entry requirements a change touches (since 1.3)

A field can be required by a column's [entry requirements](board-columns.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13). Deleting the field or cutting its choices is never refused for that, and the requirement is never rewritten (turning a check off while a column needs it done is still a `400`). Ask first with `?dry_run=true`, or read the warnings after the save.

**`DELETE .../custom-fields/{field_id}/?dry_run=true`** deletes nothing and returns `200` with the requirements the delete would remove, in column order.

**`PATCH` or `PUT .../custom-fields/{field_id}/?dry_run=true`** validates the body as a save would (same `400`s), saves nothing and returns `200` with the requirements the edit would touch. That is every requirement on the field when the edit drops a choice, and otherwise only those it makes impossible to meet. A choice renamed without `choice_renames` counts as dropped.

Both return this shape, and need board admin like the write itself:

```json
{
  "affected_requirements": [
    {
      "requirement_uid": "r8Kq2mXw",
      "column_uid": "c3Vn9pLt",
      "column_name": "Proposal",
      "operator": "min_count",
      "operand": "3",
      "field_uid": "f7Hd4sQz",
      "field_name": "Tags",
      "field_set_name": null,
      "entry_enforcement": "block",
      "problem": "too_few_choices"
    }
  ]
}
```

- `entry_enforcement` is the column's mode; `null` means its requirements are saved but off.
- `problem` says why no card could be filled in to meet the requirement, or is `null` when one still can: `too_few_choices`, `no_done_choice` (no choice of the check resolves to `satisfied` or `not_applicable`) or `field_type` (the field's type does not take the operator). It is always `null` in a delete's list.
- A field set's `set_complete` requirement is not listed for a field in the set: it stays, without that field.

**A saved `PATCH` or `PUT`** returns the definition plus `entry_requirement_warnings`: the same items, for every requirement on the field that no card can meet after the save. It is `[]` when there are none. The key is only on this response, not on reads or the `custom_field.updated` event.

### `POST /api/v1/boards/{id}/custom-fields/reorder/`
Reorder definitions. Requires board admin.

`POST` only, like the column and swimlane reorder actions; `PUT` returns `405 Method Not Allowed`.

A request body that is not a JSON object returns `400 Bad Request`, and so does an entry beyond the 64-bit integer range.

Since 1.3, every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400`, and so is `1e999`.

**Request** `{ "order": [3, 1, 2] }` — custom field IDs in the new order. IDs belonging to
another board are ignored.

**Response** the full list in the new order.

---

## Field sets (since 1.3)

A field set groups some [card custom fields](#custom-fields-since-12) into a named,
collapsible block on the card detail. It is display only: no values of its own, no share of
the 30-field cap, and no enforcement.

A field is in at most one set; fields in none show under **Other fields**. Sets are also
returned on `GET /api/v1/boards/{id}/full/` as `custom_field_sets`, and each card field
definition carries a read-only `field_set` (the set's `id`, or `null`).

**Limit:** at most **10** sets per board. A create past the cap returns `400` with
`{"detail": "This board has reached its 10-set limit. Delete a set to add a new one."}`.

**Set object**

| Field | Type | Notes |
|---|---|---|
| `id` | integer | Read-only |
| `uid` | string | Stable across renames, read-only |
| `name` | string | 1–100 characters, unique per board |
| `description` | string \| null | Optional, at most 120 characters; blank is stored as `null` |
| `position` | integer | Read-only; change it with `reorder` |
| `default_size` | `"collapsed"` \| `"summary"` \| `"expanded"` | How the block opens for a viewer with no saved choice. Default `"summary"` |
| `scope` | `"all"` \| `"swimlanes"` | `"all"` shows the set on every card. Default `"all"` |
| `swimlanes` | integer[] | Swimlane ids on this board the set applies to |
| `field_ids` | integer[] | Card custom field ids on this board, returned in board field order |
| `created_at` | datetime | Read-only |

**Yes, but:**

- **`swimlanes`:**
    - Required (at least one) when `scope` is `"swimlanes"`; cleared when `scope` is `"all"`.
    - A deleted swimlane drops out of every set.
- **`field_ids`:**
    - On write it **replaces** the membership: a listed field moves here from any other set, and a field left out returns to Other fields.
    - Omit it to leave membership unchanged.

### `GET /api/v1/boards/{id}/field-sets/`
List the board's sets in position order. Any role with access to the board. Not paginated.

**Ordering.** `?ordering=<field>` sorts the list; prefix `-` for descending (see [Ordering](index.md#ordering)).

Accepted fields: `id`, `uid`, `name`, `description`, `position`, `default_size`, `scope`, `swimlanes`, `created_at`. Sorting by `swimlanes` repeats a field set once per swimlane it applies to; it is kept only for backward compatibility. Any other value is ignored and the default order applies.

### `POST /api/v1/boards/{id}/field-sets/`
Create a set, appended to the end. Requires board admin (a lower role gets `403`, checked
before the body is validated). `400` for a duplicate name, an id in `field_ids` or
`swimlanes` that is not on this board, `scope: "swimlanes"` with no lanes, or the set cap.

### `GET`, `PATCH`, `PUT`, `DELETE /api/v1/boards/{id}/field-sets/{set_id}/`
Read any role; write board admin. A set id from another board is a `404`.

**Delete**
ungroups the set's fields; it never deletes a field or a value. On a
child board, deleting a set a `set_complete` requirement names sends one
`card.children_bulk_changed` `{ "parent_ids": [] }` to each linked parent board, so the
Children Move dialog's rules line shows the changed requirement count. A rename sends
none: the line never shows a set's name.

`DELETE .../field-sets/{set_id}/?dry_run=true` (board admin) deletes nothing and returns
`200` with `affected_requirements`, the requirements on the set's fields that would then
apply in every swimlane, and `removed_requirements`, the set's own `set_complete`
requirements, which are deleted with it. Items in both lists have the
`requirement_uid`, `column_uid`, `column_name`, `operator`, `field_uid`, `field_name` and
`field_set_name` keys; `field_uid` and `field_name` are `null` on a `set_complete` item.

### `POST /api/v1/boards/{id}/field-sets/reorder/`
Requires board admin. **Request** `{ "order": [3, 1, 2] }`.

Ids on another board are ignored;
sets not listed keep their relative order after the listed ones. **Response** the full list.

Every entry must be a JSON integer: a digit string such as `"12"` is a `400`, as are
`1.5`, `true` and `1e999`.

### `POST /api/v1/boards/{id}/field-sets/copy/`
A one-time, unlinked copy of a set from another board. Requires board admin on this board and
read access (any role) to the source; an unreadable source board is a `404`, as is a
`source_set` not on `source_board`.

**Request** `{ "source_board": 7, "source_set": 12, "name": "MEDDIC" }` (`name` optional,
defaults to the source set's name; a name already used here becomes "{name} (copy)").

Each source field, in order, either reuses this board's field of the same name and type
when that field is in no set, or is created. A created field whose name is taken here is
named "{name} (copied)".

Copied fields carry the type, choices, colors, number format,
thresholds, help text and dimension settings, never `show_on_card` and never values. The
copy carries the set's `description` and `default_size`; `scope` is always `"all"`, because
swimlanes are per board.

`400` when the created fields would pass the 30-field cap ("Copying
adds {k} fields; this board has room for {r}. ...") or the set cap. **Response** `201` with
the new set.

### Export and import
The JSON export carries `field_sets`, each with `name`, `description`, `position`,
`default_size`, `scope`, `fields` (custom field names) and `swimlanes` (swimlane names).
`schema_version` stays `2`; an older importer ignores the key.

Import validates the list as
the API does (cap, names, one set per field) and returns `400` naming the bad entry. A
lane-scoped set whose lane list is empty (its last swimlane was deleted) stays
`scope: "swimlanes"` with no lanes, so a round-trip does not change where it shows.

**Entry requirements.** Each column in the JSON export also carries
`entry_enforcement` (`null`, `"warn"`, `"block"` or `"hard"`) and `entry_requirements`, an
array in position order of `{field, field_set, operator, operand}`.

A requirement names its target by custom field name (`field`) or field set name
(`field_set`), never both, so the file carries no ids. `operand` is a decimal string, or
`null` where the operator takes none.

The top level gains `allow_assignee_override` (the "let a card's assignee move it anyway"
switch). All three keys are additive: `schema_version` stays `2`, older importers ignore
them, and a file without them imports with enforcement and the switch off.

**Last sub-column.** Each column carries [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13) (`true` or `false`; anything else is a `400`). It is additive: `schema_version` stays `2`, an older importer ignores it, and a file without it imports as `false` (waiting). A group export carries it too.

**Class of service.** The top level carries [`class_of_service_field`](board-crud.md) as the field's name or `null`, and each column carries `class_wip_limits` as `{class name: limit}` or `null`, only the limits that apply. Both are additive: `schema_version` stays `2`, an older importer ignores them, and a file without them imports with no classes. An import restores the limits and does not enforce them. A field that is not a dropdown in the file, or a class it does not have, is skipped and counted in `import_summary.skipped.board_settings`; a limit that is not a whole number of at least 1 is a `400`.

**Staleness.** The export carries the board's `staleness_threshold_days` and `stale_warning_pct`, and each column carries `staleness_threshold_days` (integer or `null`) and `never_stale`. All are additive: `schema_version` stays `2`, an older importer ignores them, and a file without them imports with the defaults (7 days, 50%, every column on the board default, `never_stale` `false`).

**On import:**

- The board threshold is validated like the [column field](board-columns.md#column-staleness-since-13) (whole days, 1 to 36500) but is optional (`null` counts as absent and gets the default).
- Its `0` message is the board's own, `Use 1 day or more.`, without the `Never goes stale` advice, because a board has no such control; its other messages match the column's.
- An integer `0` is the exception: it is kept as `0`, so a board exported with a stored pre-1.3 `0` always re-imports.
- `stale_warning_pct` must be a whole number from 0 to 100. A column's `staleness_threshold_days` may also be `null`, and `never_stale` must be `true` or `false`.
- A bad value is a `400` naming the item.

On import, a malformed entry (an unknown `operator`, both or neither target, an operand the
operator ignores or lacks, more than 10 entries, an unknown mode, a non-boolean switch) is a
`400` naming the column.

A `field` or `field_set` that matches nothing in the same file is
skipped, and `import_summary.warnings` lists each skip (the key is present only when
something was skipped). A column left with no requirement imports with `entry_enforcement`
`null`.

Imports are exempt from enforcement, so a card that sits past an unmet Block column
imports where it was. The override log (`CardOverride`) is not exported or imported.

---

# WebSocket events: fields and computed values

Events for custom fields, field sets, swimlane fields and computed values.

### Custom field events (since 1.2)

Schema changes only. A change to a card's **values** arrives as `card.updated`, whose
payload carries the card's `custom_field_values`. Since 1.3 it also carries `dimension_states` (when each dimension's value last changed), like every card payload.

| Event | Trigger | `data` shape |
|---|---|---|
| `custom_field.created` | New custom field definition created | Full [custom field definition object](board-custom-fields.md#get-apiv1boardsidcustom-fields) |
| `custom_field.updated` | Any change to the definition: name, type, choices, pinning, help text, number format, choice colors, or thresholds (since 1.3). | Full custom field definition object |
| `custom_field.deleted` | Definition deleted (and every card value with it). | `{ "custom_field_uid": <string> }` |
| `custom_field.reordered` | Definition order changed | `{ "custom_fields": [<custom_field_definition>, ...] }` — all definitions in new order |

**Yes, but:**

- **`custom_field.updated`:** The payload is the full definition after the change, with no previous values.
- **`custom_field.updated`, `is_dimension`:** *(since 1.3)* When it changes, cards change too (turning it off hides their dimension plans; turning it on adds `dimension_states` and brings back any hidden plans): re-read the board. Plans coming back, or a choice rename in the same save, also send one `card.bulk_updated`. Turning it off sends no `card.*` event.
- **`custom_field.deleted`, roll-up field:** When it was the board's `swimlane_rollup_field`, a `board.updated` with `swimlane_rollup_field: null` follows it (since 1.3).
- **`custom_field.deleted`, class of service:** When it was the board's `class_of_service_field`, a `board.updated` with `class_of_service_field: null` follows it (since 1.3).
- **`custom_field.updated`, class of service:** When a choice with a [class limit](board-columns.md#class-limits-since-13) is renamed or removed (or the field's type changes away from `dropdown`), a `column.updated` follows for each column whose `class_wip_limits` changed (since 1.3).
- **`custom_field.deleted`, computed values:** A `computed_value.deleted` follows for each computed value that read the field (since 1.3) or grouped by it (since 1.3).

### Field set events (since 1.3)

A [field set](boards.md#field-sets-since-13) groups card custom fields for display.
Every set write is broadcast after its transaction commits.

| Event | When | Payload |
|---|---|---|
| `field_set.created` | Set created, including by a copy from another board (the copy's new fields arrive first as `custom_field.created`) | Full [field set object](boards.md#field-sets-since-13) |
| `field_set.updated` | Set renamed, re-described, resized, re-scoped or its fields changed. | Full field set object |
| `field_set.deleted` | Set deleted; its fields are ungrouped, never deleted | `{ "field_set_uid": <string> }` |
| `field_set.reordered` | Set order changed | `{ "field_sets": [<field_set>, ...] }` — all sets in new order |

**Yes, but:**

- **`field_set.updated`:** When a write moves a field out of another set, that set's `field_set.updated` follows.

### Swimlane field events (since 1.2)

Schema changes only, and a separate set from the [card-level events](websocket-events-cards.md#card-events) — swimlane
(row) fields are an independent per-board schema. A change to a swimlane's **values**
arrives as `swimlane.updated`, whose payload carries the swimlane's
`custom_field_values`.

| Event | Trigger | `data` shape |
|---|---|---|
| `swimlane_custom_field.created` | New swimlane field definition created | Full [swimlane field definition object](board-swimlanes.md#get-apiv1boardsidswimlane-custom-fields) |
| `swimlane_custom_field.updated` | Definition renamed, retyped, or its choices/pinning/visibility/number format/choice colors/thresholds (1.3+) changed | Full swimlane field definition object |
| `swimlane_custom_field.deleted` | Definition deleted (and every swimlane value with it) | `{ "swimlane_custom_field_uid": <string> }` |
| `swimlane_custom_field.reordered` | Definition order changed | `{ "swimlane_custom_fields": [<swimlane_field_definition>, ...] }` — all definitions in new order |
| `swimlane_custom_field.bulk_updated` | *(1.3+)* One write changed several definitions at once. | `{ "swimlane_custom_fields": [<swimlane_field_definition>, ...] }` |

**Yes, but:**

- **`swimlane_custom_field.bulk_updated`, when:** Today that is the first write that sets lane field tiers on a board whose fields have none (a `band_visibility` change, a new field, or a `lane_details_cap` change), which gives every field its tier.
- **`swimlane_custom_field.bulk_updated`, payload:** Only the definitions that changed, in position order. Replace each by `id`, all in one step.
- **`swimlane_custom_field.bulk_updated`, per-row events:** The same rows then follow as one `swimlane_custom_field.updated` each, for clients that predate this event; a client that applied this event can apply them again with no change.
- **`swimlane_custom_field.bulk_updated`, older clients:** Applying only those per-row events, one at a time, can show a field as hidden on the lane band for one frame.

*(1.3+)* The four `swimlane_custom_field.*` events that carry definitions include the five [threshold fields](boards.md#threshold-marking). For a definition with `is_admin_only: true` they are reset to `""` and `null` for every subscriber below `admin`; admins and site admins receive the real values.

### Computed value events (since 1.3)

Definition changes only. A computed value's **numbers** are not sent on the
socket: they change whenever a card's value, column, swimlane or archive state changes,
so re-read [`GET /api/v1/boards/{id}/computed-values/results/`](../features/computed-values.md#api)
on the card and swimlane events you already handle.

| Event | Trigger | `data` shape |
|---|---|---|
| `computed_value.created` | Admin added a computed value | Full [computed value definition object](board-computed-values.md#get-apiv1boardsidcomputed-values) |
| `computed_value.updated` | Admin changed a computed value's label, calculation, field, card scope, filter behavior, grouping or share-link visibility (`show_on_share_link`) | Full computed value definition object |
| `computed_value.deleted` | Admin removed a computed value | `{ "id": <int>, "uid": <string> }` |
| `computed_value.reordered` | Position order changed (one position space for swimlane values and Summary widgets) | `{ "computed_values": [<computed_value_definition>, ...] }`, all definitions in new order |

Deleting one field or label also affects computed values:

- **Number or dropdown field:** Deleting the number field a computed value reads, or the dropdown field it groups by, deletes the computed value too. It sends one `computed_value.deleted` per computed value after `custom_field.deleted`.
- **Scope label:** Deleting the label a computed value is scoped to clears its `scope_label` and sends one `computed_value.updated` per computed value after `label.deleted`.

Definitions carry `placement` (`swimlane` or `summary`): a client that draws the band keeps only `swimlane` ones. These events follow the 1.0+ compatibility rules from 1.3.0 GA.

The definition objects carry `version` *(since 1.3)*, and each `results/` entry carries the
`version` it was computed for. A results read can land before the `computed_value.updated` it
follows from: show a result only under a definition with the same `version`, and hold it until
the event (or a definitions re-read) brings the definition up to it.

!!! warning "Admin-only values never travel over the board channel"
    A board's WebSocket group holds every role at once, so every `swimlane.updated`
    payload is built from the **public** swimlane serializer. A field defined with
    `is_admin_only` (the default) is therefore absent from that payload for everyone,
    admins included — an admin sees the new value on their next REST fetch, not in
    real time. This is the same behavior `contact_email` and `notes` have always had,
    for the same reason.

    A client that keeps swimlane state locally must therefore **merge** this payload
    rather than replace with it, or an admin's own copy of the row loses its
    admin-only values on any unrelated edit.

    The [change feed](events.md#fields-that-depend-on-who-is-reading) applies the
    same rule to stored rows at read time: `swimlane.created`, `swimlane.updated`
    and `swimlane.reordered` rows replay only the values of fields that are
    shareable **now**. A field marked `is_admin_only` (or deleted) after a row was
    written is absent from that row on every later read.

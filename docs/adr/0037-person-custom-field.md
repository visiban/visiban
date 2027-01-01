# ADR 0037: A person custom field type

| | |
|---|---|
| **Status** | Accepted 2027-01-01 (owner sign-off, #1392), as written. The owner's ruling is recorded as a dated note under this record. |
| **Date** | 2026-12-26 |
| **Issues** | #1392 (related: #1391, #1390, #1309, #2211) |

**The question:** fields such as AE, SA and property manager are text today, so they can't be filtered by "me" and they drift from real user names. Should card and swimlane custom fields gain a `person` type that references a user, and how should it behave? #1392 asks for a record before any code. No real user report is cited there.

**Ruling (2027-01-01):** the owner accepted every recommendation below as written. That includes the one open point: every board reader gets `is_active` on every board member entry, not admins only. Why a card needs reassignment still goes to board admins only, as ruled on 2026-12-16.

**Notes from building it:**

- **Who counts as listed:** the member rows with a board role. An owner, member or group member who also has all-content access has such a row for every reader, so nothing new says who has that access. Someone with all-content access alone is listed for site admins only, with role `site_admin`, can't be named in a field, and reads "Former member" if they left the board.
- **Export `schema_version` stays 2.** A new type is additive, as `url` and `multi_select` were. An older release refuses a file that defines a `person` field whatever the version says, because the version only logs a warning there. A higher number would change nothing for it.
- **A deleted account** has no username, so its value is exported as the text `Former member`, which no username can match.

## What the code does today

All of this was read from the code; nothing was run.

- **One type enum for both owners.** `SwimlaneCustomFieldDefinition.FieldType` is `CustomFieldDefinition.FieldType`, in `backend/boards/models.py`.
- **One text column holds every value.** `CustomFieldValue.value` and `SwimlaneCustomFieldValue.value` are text, and a row exists only when there is a value. `_normalize_custom_field_value` in `backend/boards/serializers.py` validates by type.
- **One edit path.** `boards/services/custom_fields.py` diffs old and new, fires the `custom_field_value_changed` and `swimlane_custom_field_value_changed` signals, and writes `CUSTOM_FIELD_CHANGED` card activity rows with the raw old and new strings and the field's name at that time (`item_text`), but not its id or type. Import writes value rows directly, without the signals.
- **Thin read shape.** A card value is `{field_definition, value}` (`CustomFieldValueSerializer`).
- **Removal leaves references in place.** A card keeps its assignee when the person loses access, unless a group move is told to unassign (`card_assignment: "unassign"`). `boards/services/reassignment.py` derives the flag on read and stores nothing. A swimlane default team is different: removing a person from the board prunes it (`boards/services/swimlane_team.py`).
- **Admin-only swimlane fields.** `SwimlaneCustomFieldDefinition.is_admin_only` defaults to true, and values never reach other roles.
- **Public share pages** serialize cards from an allow list (`PublicCardSerializer`) that has no custom field values.
- **Import maps users by username.** `_resolve_import_users` (`boards/views/import_export.py`) matches case-insensitively against only the people the importer can already see; an unmatched assignee imports as unassigned.

## Decision

Every point below was written as a **recommendation** and accepted on 2027-01-01.

### Storage and referential integrity

Store the user's id as a decimal string in the existing `value` column. The value tables need no migration beyond the enum choice; card history needs one nullable column (see [Export and import](#export-and-import)).

- **On write,** the user must be active and in the board's member list (owner, explicit members and group-inherited members). Viewers count, because naming someone isn't assigning them work. Instance-wide access alone doesn't count.
- **Echoes pass.** A write that repeats the stored id is accepted even if that person has since left, as `multi_select` does for stored values. Otherwise a client that sends back what it read gets a `400`.
- **On removal or deactivation,** keep the value. The record of who the AE was survives, and it comes back if access does. A deleted account leaves an id that resolves to nobody. A group move's unassign option does not touch person fields.
- **Display** "Former member" when the id isn't an active board member. Show the display name only, never email.

**Yes, but:** the database can't enforce the reference, and every surface that shows a value has to resolve it.

### WebSocket payload

No new event and no change to existing keys. `card.updated` and `swimlane.updated` carry the id string as the value, except admin-only swimlane values, which `swimlane.updated` omits, as today. Names are not embedded, so a rename never leaves stale names in payloads.

The client resolves ids against the board's `members`. That list doesn't say whether an account is deactivated, so add an `is_active` boolean to each member entry (additive). Deactivation sends no member event today, so open boards update on their next load.

**Decided 2027-01-01: every reader gets it.** This tells every board reader that an account is deactivated. A 2026-12-16 ruling keeps the needs-reassignment reason to board admins for that reason, though a swimlane's `default_team_members` already sends `is_active` to all readers. The alternative is to send `is_active` to admins only; everyone else then sees "Former member" only for people who left the member list.

An older client shows the raw value as #1392 asks, which is a number, not a name.

### Notifications

None in the first version: setting or changing a person field notifies nobody. A card field change still appears in card history; swimlane values have no history.

A later, opt-in notification would be its own issue. It must never tell a non-admin that they were named in an admin-only swimlane field.

### Filtering

Filtering stays in the browser, like other custom fields. The operators are **is any of**, **is none of**, **is empty** and **is not empty**, plus a **Me** choice.

- **Store "Me" as a token,** not an id, so a saved filter or shared link means the viewer. Keep the legacy key empty, so an older client sees an inactive filter, never a wrong one.
- **Card fields** are one filter row each and follow the [#1309](https://gitlab.com/visiban/visiban/-/issues/1309) And/Or join like any other.
- **"My accounts"** is a lane filter on a swimlane person field equal to Me. It hides lanes and stays separate from the card join.

**Yes, but:** filtering adds no server query, so API users who want "my accounts" filter on their own side.

### Admin-only swimlane fields

The flag applies unchanged, including its default of true. Values stay with board admins, events and feed rows omit them as today, and the filter isn't offered to anyone else.

**Yes, but:** an AE who isn't a board admin can't use "my accounts" on a default field. The field form should say so when the type is `person`, and the admin decides whether to share it.

### Export and import

Files carry the **username**, never the id, because ids differ between instances. That covers card and swimlane values, and the old and new values of activity rows.

- Import resolves names with `_resolve_import_users`, as for assignees.
- An unmatched name in a card or swimlane value leaves the field unset and is counted in the import's `skipped` report.
- A matched person who isn't a member of the new board is stored and shows as "Former member" until added.
- Export writes the username of a named person who has left the board or been deactivated, where the app shows "Former member"; only a deleted account exports as `Former member`. Accepted, so that an import can match them again.
- CSV export writes the username. CSV import doesn't create `person` fields by type inference ([ADR 0018](0018-csv-custom-field-type-inference.md)).
- An older release can't read the new type, so the implementer decides whether the export `schema_version` must rise. Every earlier version must stay importable.

History rows need a type marker first. A row holds only the field's name when it was written, so after a rename, or a delete and recreate with another type, nothing says that "42" is a person id.

- **Recommended:** an additive, nullable type column on `CardActivity`, set to `person` when the row is written and carried in the export. No backfill is needed, because no person rows exist yet.
- **Not recommended:** saving the display name in the row instead. It needs no column, but the name stays after the person leaves or is renamed, and history rows are append-only, so it can't be corrected. Import can't match it to a username either.
- **On import,** if either name in a history row is unmatched, both stay as the usernames in the file, as plain text with no marker.

## What an implementer must test

- A non-member, a deactivated account and an unknown id are rejected on create and update, for cards and swimlanes. A guard with no board in context rejects (#1075).
- A viewer is accepted. An unchanged value for a former member is accepted.
- Removing and re-adding a member, deactivating them and deleting the account: the value stays and reads "Former member", then the name again where access returns.
- Retyping a field to or from `person` never turns arbitrary text into a user reference.
- Broadcasts for both owners, the added `is_active`, and admin-only redaction in events, the change feed and webhooks.
- No email or other personal data beyond the username in exports, none in any payload, and no custom values on public share pages.
- Filters: each operator, Me for two different viewers, both joins, saved filters and shared links, and an unknown token.
- Export and import round trips: matched, unmatched, outside the visible pool, and a file from an earlier release.
- History and export after the field is renamed, or deleted and recreated as text.
- Schema fuzz fixtures (#1125), OpenAPI, the TypeScript `CustomFieldType` union, and `tsc`.

## If the owner prefers another option

- **A nullable user foreign key on both value tables.** Gains database integrity and joins. Costs two new columns, concurrent index builds, a second representation of "value", and a choice between clearing on account deletion and keeping the history.
- **Clear values on removal,** like default teams. No "Former member" state, but past ownership is lost and each removal writes and broadcasts across many cards.
- **Members who can be assigned only** (no viewers). Change the validation set and the tests.
- **Notify on set.** Needs recipient checks, a preference and an admin-only rule before the type ships.
- **Keep text fields.** No change.

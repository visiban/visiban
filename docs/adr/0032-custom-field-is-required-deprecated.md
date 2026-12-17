# ADR 0032: Custom field `is_required` is deprecated, not enforced

<a id="custom-field-is-required-is-deprecated-not-enforced"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-16 (owner sign-off, #1433); implemented as recommended (deprecate both flags in place, no enforcement) on 2026-12-12. The owner's ruling is recorded as a dated note under this record, never as a silent rewrite. |
| **Date** | 2026-12-16 |
| **Issues** | #1433 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** `CustomFieldDefinition.is_required` and `SwimlaneCustomFieldDefinition.is_required` have been stored, editable through the API, and never enforced since 1.2. [Field Enforcement](../architecture/field-enforcement.md) (#1077) lists each scaffold with a tracking issue that either wires it or retires it. Which one, under the 1.x API contract?

**Facts checked:**

- **No code path reads the flag.** It is in both definition serializers, the JSON export and import, the field-set library copy (`_COPIED_DEFINITION_ATTRS`), the sample boards and the seed data. No card or swimlane write checks it, the MCP tools do not expose it, and no Django admin form shows it.
- **No screen sets or shows it.** The web client sends `is_required` only in test fixtures, and card detail deliberately shows no required marker. So a board can hold `true` only from an API client, an import, or a field copied from such a board.
- **Since 1.3, column [Entry requirements](../features/entry-requirements.md) (#1923) do the job for card fields, and do it better.** The *is filled* condition requires a card field before a card enters a column. It is set per column, so a field can be optional in Backlog and required in Review, and it can warn, block with an override reason on record, or hard-block. A card-wide `is_required` could only make a field required everywhere, from the moment a card is created.
- **Enforcing it now would break existing installs.** Any board where an API client or import set `is_required: true` accepts card and swimlane writes that leave the field empty today. Enforcing would turn those writes into `400`s for API clients, MCP agents and the web client, which has no required marker to warn the user first.
- **Swimlane fields have no Entry requirements equivalent.** Requirements gate cards entering columns; a swimlane does not move.

**Decision:** retire both flags by deprecating them in place. They stay in every serializer, are still accepted, stored and returned, and are copied, exported and imported unchanged. The OpenAPI schema marks them `deprecated: true`, and their descriptions (`visiban/field_enforcement.py`) say they have no effect, will not be enforced in any 1.x release, and point card fields to Entry requirements. The model `help_text` is left alone, because changing it would emit an `AlterField` migration for a documentation-only change. The same pattern was used for `allowed_priorities` (#1429) and `default_board_member_role` (#1430).

**Why:** Entry requirements already cover the need for card fields, per column and with an override record. A second, cruder rule would duplicate that, and enforcing it would break writes that 1.x clients make today. The 1.x contract forbids removing the field, so deprecation is as far as retiring can go before 2.0.

**Yes, but:** a team that wants a swimlane field to be required has no rule for it. Nobody has asked for one; if someone does, it gets its own issue and design, not this flag. Removing the flag is a 2.0 change.

**If the owner prefers enforcement instead:** it has to be opt-in to stay non-breaking, for example a per-board switch that is off by default, and it would need a required marker in card detail and the Edit Swimlane modal, so that the web client does not hit `400`s it cannot explain. That is a new feature with its own `ux-design` pass. Reverting this change means dropping `deprecate_fields` from both serializers and restoring the scaffold descriptions.

**2026-12-16:** owner accepted the recommended option (deprecate in place); #1433 closed.

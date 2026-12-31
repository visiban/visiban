# ADR 0019: Dimension plans in board templates and the CSV

<a id="dimension-plans-templates-csv"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-16 (owner sign-off, #2715); implemented as recommended (option A for both questions: no plan content in templates, no plan columns in the CSV) on 2026-12-12. The owner's ruling is recorded as a dated note under this record, never as a silent rewrite. |
| **Date** | 2026-12-16 |
| **Issues** | #2715 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** #2704 carries a card's dimension plans (owner, next action, target date) through the JSON export and import. Should board templates carry plan content, and should the CSV export and import carry plans as columns?

**Where the question came from:** #2704, which left both surfaces undecided. No user has asked for either. The owner's 2026-12-07 comment on #2715 adds input from a simulated persona panel, which is not user research: the planned recipe boards (#2978) and group-level defaults (#2889, #2572), all open for 1.4, want a template to carry entry rules, check definitions, and a next action plus a target-date offset. If question 1 is answered no, #2978 recipes have to be sample boards, not group templates.

## What the code does today

- **A template creates no cards.** `BoardTemplate` stores `columns_json` and the first-swimlane label and placeholder only (`backend/boards/models.py`). `create_template_columns` (`backend/boards/utils.py`) creates columns, their policies and staleness, and, since #1921, sub-columns and stage `tracks`. Each track becomes a dimension dropdown field. So a template can create dimension *fields*, but no card, and a plan belongs to a card. The issue cites `backend/boards/services/templates.py`, which does not exist; the seed data is `backend/boards/templates.py`.
- **No per-field default plan exists.** `CustomFieldDefinition` has no default owner, next action or target-date offset, and nothing creates a plan when a card is created or enters a stage. A plan is written only by the card sheet, `PUT .../dimension-plans/{field}/`, the MCP `set_dimension_plan` tool and JSON import.
- **A sample board already carries plans.** The sample gallery is a JSON import with a `date_anchor`, so a sample's plans come in with their next actions, and their target dates shifted by the same offset as the rest of the board (#2704). An owner the importer cannot see imports as Unassigned. A sample board therefore already gets "next action plus a target-date offset, never an owner".
- **A CSV import cannot recreate a dimension.** It creates every `Custom: ` column as a plain field: no `is_dimension`, no choices, and `text` unless `infer_field_types` types it as number, checkbox or date, never dropdown (#1527, [Custom field types on CSV import](0018-csv-custom-field-type-inference.md#csv-custom-field-type-inference)). A plan needs a dimension field (`_imported_dimension_plans` drops an entry whose field is not one). *Pinned by* `backend/boards/tests/test_dimension_plans_templates_csv_2715.py`.
- **The CSV header names are a 1.x contract**, and the CSV is one row per card ([Deleted-card history in the CSV export](0017-csv-deleted-card-history.md#csv-deleted-card-history)).

## Question 1: templates

**A. No plan content in templates, documented.** Holds until templates carry cards, or until a per-field default plan exists that a template track could carry.

**B. Next action plus a target-date offset per template track, never an owner** (#2704's likely answer). For example, an object form of a track, `{"name": "Security", "next_action": "...", "target_offset_days": 10}`. With no cards it has nothing to apply to, so it needs a new per-field default plan first: a model change, a rule for when the default applies (card creation, entry to the stage), and an answer to what "offset from" means. That is a feature, not a template change.

**Recommendation: A.** B cannot be built as a template change alone, and the input in the owner's comment is about 1.4 work (#2978, #2889, #2572) that has not been designed. Recipe boards can ship as sample boards today and keep their plans, because the JSON import already carries them with shifted target dates.

## Question 2: CSV

**A. No plan columns, documented.** JSON is the lossless format for plans, as it is for field types (#1527) and deleted-card history (#2414).

**B. An additive column group per dimension field** (for example `Plan: Security Owner`, `Plan: Security Next Action`, `Plan: Security Target Date`, after the `Swimlane Custom: ` columns). Additive and importer-tolerant in principle: today's importer ignores headers it does not know (*pinned*). But it is export-only in practice. A CSV import creates no dimension, so the plan columns would have nothing to attach to unless the CSV also learned to carry field types and the dimension flag, which #1527 rejected. It also adds three columns per dimension, up to the per-board field cap, to every export, and a new header contract to keep stable.

**Recommendation: A.** B would add a public column contract for data that cannot round-trip through CSV, and JSON already round-trips it.

## What would reopen it

- **Question 1:** templates that create cards, or a per-field default plan (next action plus a target-date offset). Either is the condition under which #2978 recipes as group templates, or #2889 and #2572 group defaults, would need template plan content. Then a track's object form above is the additive shape to start from, still never an owner.
- **Question 2:** a real report that users need plans in a spreadsheet and cannot use the JSON export, or a CSV that carries field types and the dimension flag.

## Dated notes

- 2026-12-16: owner accepted the recommended option (A for both questions); #2715 closed.

The docs already state both answers (`docs/features/dimension-fields.md`, `docs/api/board-export-json.md` under the JSON export's `dimension_plans`, `docs/features/export-import.md`, `docs/api/board-templates.md`); none of them says "proposed" any more. To reverse either answer, build it as its own issue: question 1 needs the per-field default plan first; question 2 needs the column contract in `docs/api/board-export.md`, formula sanitizing of the next action, and import behavior.

> **Note (2026-12-22, #3405):** the finished "If the owner approves" checklist was removed from this record. Git history has it.

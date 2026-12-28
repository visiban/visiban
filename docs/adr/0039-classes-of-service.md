# ADR 0039: Classes of service are a dropdown custom field with per-column limits

| | |
|---|---|
| **Status** | Accepted (2026-12-26, #1103) |
| **Date** | 2026-12-26 |
| **Issues** | #1103 (related: #371 custom fields, #1150 swimlane limits, #1923 overrides, #3489 choice renames) |

**The question:** How does a board say that some work is Expedite and some is Standard, and keep the urgent work small? The Kanban method calls these classes of service. #1103 came from a roadmap review, not from a user report, and asked for a board-level class list and a new `class_of_service` field on every card.

## What the code does today

Read from the code, not measured.

- A dropdown custom field (`CustomFieldDefinition`) is already a board-defined single choice on a card. It has choice colors, a pinned card chip, a filter, history with the old value, the new value and the actor, webhooks, JSON and CSV carry, and choice usage counts.
- `Card.priority` is a separate fixed list. It orders and marks cards and has no limit. It is part of the 1.x API.
- `enforce_column_limits` in `boards/services/cards.py` is the one function that refuses a placement. It builds a list of constraints for the target cell and checks them in one pass.
- Nothing can limit "at most one Expedite card in this column".

## Options

- **A. A `ClassOfService` model and a `Card.class_of_service` foreign key.** What the issue asked for. It rebuilds everything the dropdown has, and adds a column and a constraint to `cards`.
- **B. The board names one of its dropdown fields as its class field, and a column can limit each choice.** The only new part is the limit.
- **C. A pinned expedite lane.** A lane stands for a customer or a team. A lane that stands for a class would corrupt lane health, derived counts and lane limits.

## Decision

**B**, ruled by the owner on 2026-12-26.

- `Board.class_of_service_field` names a dropdown on the board, or is null. Null is the default, so an existing board sees no change.
- `Column.class_wip_limits` is null or `{"field": <definition id>, "limits": {"Expedite": 1}}`. The limits apply only while `field` is the board's class field. Switching the class field makes the old limits inert, and switching back restores them. `active_class_limits` in `boards/services/class_limits.py` is the one place that decides this.
- **A class limit applies as well as the column's WIP limit.** An Expedite card can be stopped by a full column. Exempting it would make the column's WIP number untrue.
- **The board's WIP enforcement decides how strict it is:** off (the limits are only shown), block, or hard. There is no separate switch.
- **Changing a card's class in place is checked when it adds to a limited class.** Otherwise anyone could move a card in as Standard and relabel it. Leaving a class, or saving the same class, is never refused.
- A card with no class is never counted and never refused by a class limit. A move that stays in its column is never refused by one either.
- When several limits trip, hard is reported before block, then column, swimlane, class. One override covers every soft limit and records each kind.
- Priority and class stay separate. Priority orders work; a class sets a limit. Nothing links them.

**Yes, but:** the API has no `card.class_of_service`. A client reads the class from the card's `custom_field_values`, using the board's `class_of_service_field`. One card can also be Expedite with a low priority, and nothing points that out.

## Not decided here

A pinned expedite lane, sorting a cell by class, a class that does not count toward the column's WIP limit, analytics by class, and carrying class limits in board templates. What became of each is in [Dated notes](#dated-notes).

## If the owner prefers another option

A first-class field (A) can still be added later: an additive nullable card field, filled from the dropdown's values, with the limits re-keyed. `class_of_service_field` and `class_wip_limits` are in the 1.x API from the release that ships them, so they would stay and be kept in step.

## Dated notes

**2026-12-27** (owner decisions, #1103, which closes with them):

- **Analytics by class: built.** Break down by the class field shows cycle time per class. It uses each card's current class, because class history is not read.
- **Pinned expedite lane: moved to #3566.**
- **Carrying class limits in board templates: declined.** Templates are built in, users cannot create them, they do not even carry `wip_limit`, and JSON import already carries class limits. Reopen when templates carry `wip_limit`, or when a template provider asks.
- **Sorting a cell by class: declined.** A cell sorts by a stored position that everyone shares, so a class sort would move a dropped card away from where it was dropped. Reopen with a written rule for what a drag does.
- **A class that does not count toward the column's WIP limit: declined.** Exempting a class makes the column's number untrue. Reopen with a real report that the workaround (a column limit one higher and an Expedite limit of 1) is not enough.
- **Ready-made Class field:** it offers Expedite, Fixed date and Standard (not Intangible), and a card with no choice has no class rather than defaulting to Standard. Tracked as #3573.

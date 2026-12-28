"""OpenAPI descriptions for constraint-shaped fields that do not bind everywhere (#1077).

A field whose name reads as a rule (``wip_limit``, ``allowed_priorities``,
``default_board_member_role``) is a promise to every API client, and since 1.2
that includes AI agents talking to the MCP server. If the server does not keep
the promise on every write path, the schema has to say so, because nothing else
an agent reads will.

Every string here starts with ``Enforcement: <class>`` so a client (or a test)
can tell the three classes apart without parsing prose:

* ``binding`` -- enforced, but the description names the paths it covers
  because at least one write path skips it (each gap has a tracking issue,
  or is a documented by-design exemption such as board import for the
  WIP/weight limits, #1428).
* ``advisory`` -- stored and surfaced, but no write is ever rejected for
  violating it.
* ``scaffold`` -- stored and editable, but no code path consumes it yet.

The full classification, including the fields that are binding everywhere, lives
in ``docs/architecture/field-enforcement.md``. Update both together.

These strings are attached at the **serializer** layer, never as model
``help_text``: a model ``help_text`` change emits an ``AlterField`` migration
for what is a documentation-only change.
"""

# -- Column ------------------------------------------------------------------

COLUMN_WIP_LIMIT = (
    "Enforcement: binding on every API card write path except board import. "
    "Maximum number of active (non-archived) cards in this column; null means "
    "unlimited. A write of 0 or less is stored as null (no limit), and a stored 0 "
    "is never enforced. Moving a card into the column, creating a card in it, and "
    "restoring an archived card into it return 409 at the limit when the "
    "board's enforce_wip_limits or enforce_wip_hard is on. Board import (JSON, "
    "CSV, Trello) restores a board as exported and is not checked, so an "
    "imported column can hold more cards than wip_limit."
)

COLUMN_WEIGHT_LIMIT = (
    "Enforcement: binding on every API card write path except board import. "
    "Maximum total weight of active (non-archived) cards in this column; null "
    "means unlimited. Moving or restoring a card into the column, creating a "
    "card in it, and raising a card's weight with PATCH return 409 when the "
    "total would exceed it and the board's enforce_weight_limits is on. "
    "Lowering a weight is never blocked. Board import is not checked."
)

COLUMN_POLICY = (
    "Enforcement: advisory -- the column's written policy (#1101): "
    '{"v": 1, "entry": [...], "done": [...], "mode": "advisory" | "confirm"}, '
    "or null for none. entry and done hold up to 8 criteria each, every one a "
    "non-blank string of at most 200 characters; unknown keys are rejected, "
    "and a policy with both lists empty is stored as null. No card write is "
    "ever rejected because of it: mode \"confirm\" only asks the web client to "
    "have the mover tick the entry criteria before a drag-and-drop move into "
    "the column, and API, MCP and import moves never see it. The definition "
    "of done is shown in card detail and never blocks moving a card out."
)

COLUMN_ENTRY_ENFORCEMENT = (
    "Enforcement: binding on every API card write path except board import. "
    "How the column's entry requirements (#1923) are enforced when a card "
    "moves into it, is created in it, or is restored into it: warn (the "
    "default) lets the write through and records the unmet list on the "
    "movement, block returns 409 entry_requirements_unmet unless a board "
    "admin, or the card's assignee when the board allows it, overrides it "
    "with a reason, and hard returns the same 409 with no "
    "override. Read-only here; change it with PUT "
    ".../columns/{id}/entry-requirements/. MCP has no override, so block acts "
    "as hard there. Board import restores a board as exported and is not "
    "checked."
)

COLUMN_CLASS_WIP_LIMITS = (
    "Enforcement: binding on every API card write path except board import. "
    "Most active cards of each class of service this column holds, over all "
    "swimlanes (#1103): null, or {field, limits}, where field is the id of the "
    "board's class_of_service_field and limits maps a choice of that field to a "
    "whole number. Applied only while field is still the board's class field. "
    "Checked as well as wip_limit, never instead of it, when a card enters the "
    "column and when an edit changes its class: 409 class_wip_limit_exceeded "
    "when enforce_wip_limits is on (a board admin can override with "
    "?force=true), or class_wip_hard_blocked with no override when "
    "enforce_wip_hard is on. With both off it is shown and not enforced. A "
    "limit of null, 0 or below is dropped, and an empty map is stored as null. "
    "Board import restores a board as exported and is not checked."
)

# -- Swimlane (#1150) --------------------------------------------------------

SWIMLANE_WIP_LIMIT = (
    "Enforcement: binding on every API card write path except board import. "
    "Maximum number of active (non-archived) cards in this swimlane's counted "
    "columns (limit_column_ids); null means unlimited, and the minimum is 1. "
    "Moving a card into a counted column of the swimlane from outside that "
    "set (another swimlane, or an uncounted column of this one), creating a "
    "card there, and restoring an archived card there return 409 "
    "(swimlane_wip_limit_exceeded, or swimlane_wip_hard_blocked in hard mode) "
    "at the limit when limit_enforcement, or the board flags it inherits, "
    "enforce it. A move between two counted columns of one swimlane never "
    "trips it. Board import restores a board as exported and is not checked."
)

SWIMLANE_WEIGHT_LIMIT = (
    "Enforcement: binding on every API card write path except board import. "
    "Maximum total weight of active cards in this swimlane's counted columns; "
    "null means unlimited, and the minimum is 1. Checked on the same "
    "placements as wip_limit, and when PATCH raises the weight of a card in a "
    "counted column (409 swimlane_weight_limit_exceeded). Weight has no hard "
    "mode: a board admin can always override with ?force=true. Board import "
    "is not checked."
    " While the board's weight limits are switched to card counts "
    "(weight_limits_suspended true with enforce_weight_limits off) it is "
    "stored but inactive, even under the swimlane's own limit_enforcement, "
    "until they are restored."
    " The card's assignee can also override a Block limit (never a hard "
    "one) when the board's allow_assignee_override is on and they did not "
    "assign the card to themselves."
)

SWIMLANE_LIMIT_ENFORCEMENT = (
    "Enforcement: binding -- selects how this swimlane's own wip_limit and "
    "weight_limit are enforced. `block`: refused with 409, board admins can "
    "override with ?force=true. `hard`: the WIP limit admits no override for "
    "any role (the weight limit stays a block). null (the default): inherit "
    "the board's enforce_wip_limits, enforce_wip_hard and "
    "enforce_weight_limits, exactly as a column does."
    " While the board's weight limits are switched to card counts "
    "(weight_limits_suspended true with enforce_weight_limits off), a "
    "lane's own mode keeps its WIP part but its weight limit is inactive."
    " The card's assignee can also override a Block limit (never a hard "
    "one) when the board's allow_assignee_override is on and they did not "
    "assign the card to themselves."
)

SWIMLANE_LIMIT_COLUMN_IDS = (
    "Enforcement: binding -- which columns' cards count toward this "
    "swimlane's wip_limit and weight_limit, as column ids of this board. "
    "null (the default) means every column that is not marked is_done. An "
    "empty list is refused. Deleting a column removes its id here; a list "
    "left empty becomes null."
)

# -- Board -------------------------------------------------------------------

BOARD_ENFORCE_WIP_LIMITS = (
    "Enforcement: binding on every API card write path except board import. When "
    "true, moving, creating or restoring a card into a column at or over its "
    "wip_limit is blocked with 409; board admins can override with "
    "?force=true. Board import is not checked."
    " The card's assignee can also override a Block limit (never a hard "
    "one) when the board's allow_assignee_override is on and they did not "
    "assign the card to themselves."
)

BOARD_ENFORCE_WIP_HARD = (
    "Enforcement: binding on every API card write path except board import. When "
    "true, WIP limits become a hard stop for every role, including board "
    "admins, on card move, create and restore; no override is possible. "
    "Active regardless of enforce_wip_limits. Board import restores a board as "
    "exported and is not checked."
)

BOARD_ENFORCE_WEIGHT_LIMITS = (
    "Enforcement: binding on every API card write path except board import. When "
    "true, moving, creating or restoring a card, or raising its weight with "
    "PATCH, so that a column would exceed its weight_limit is blocked with "
    "409; board admins can override with ?force=true. Board import is not "
    "checked."
    " The card's assignee can also override a Block limit (never a hard "
    "one) when the board's allow_assignee_override is on and they did not "
    "assign the card to themselves."
)

BOARD_ALLOWED_PRIORITIES = (
    "Enforcement: scaffold -- stored and returned, but not enforced. "
    "Deprecated (#1429): this field has no effect and is kept only for API "
    "compatibility. Card create and update accept any priority regardless of "
    "this list, and no client filters the priority picker by it."
)

# -- Card --------------------------------------------------------------------

CARD_VERSION = (
    "Enforcement: binding only when a client sends it back as `version` on the "
    "card move endpoint (409 version_conflict on mismatch). PATCH/PUT do not "
    "accept or check it. Optimistic concurrency counter; increments when the "
    "card's fields are updated, it is blocked or unblocked, or it is moved, and "
    "on every Django admin save "
    "of the card (not on an API or MCP archive or restore, or on comment, "
    "attachment, checklist or relation changes), and never decreases."
)

# -- Custom field definitions ------------------------------------------------
# Deprecated (#1433): kept for API compatibility (the 1.x contract forbids
# removing a serializer field), never enforced in 1.x. The model help_text is
# left alone (changing it would emit an AlterField migration); the serializers
# carry these strings and ``deprecate_fields``.

CUSTOM_FIELD_IS_REQUIRED = (
    "Enforcement: scaffold -- stored and returned, but not enforced. "
    "Deprecated (#1433): this flag has no effect, is kept only for API "
    "compatibility, and will not be enforced in any 1.x release. A card write "
    "that leaves this field empty is accepted. To require a value before a "
    "card enters a column, use the column's entry requirements (the "
    "\"is filled\" condition, #1923), which can warn or block per column."
)

SWIMLANE_CUSTOM_FIELD_IS_REQUIRED = (
    "Enforcement: scaffold -- stored and returned, but not enforced. "
    "Deprecated (#1433): this flag has no effect, is kept only for API "
    "compatibility, and will not be enforced in any 1.x release. A swimlane "
    "write that leaves this field empty is accepted."
)

# -- Group -------------------------------------------------------------------

GROUP_ALLOWED_PRIORITIES = (
    "Enforcement: advisory -- copied onto a board's allowed_priorities when the "
    "board is created through the group's boards endpoint, and not consulted "
    "afterwards. Deprecated (#1429): the board-level field it seeds is "
    "deprecated and not enforced, so this does not restrict card priorities. "
    "Kept only for API compatibility."
)

GROUP_DEFAULT_BOARD_MEMBER_ROLE = (
    "Enforcement: scaffold -- stored and editable, but no code path reads it. "
    "Deprecated (#1430): this field has no effect and is kept only for API "
    "compatibility. Group members get their group membership role on every "
    "group board, not this value."
)

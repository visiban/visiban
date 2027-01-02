"""What a JSON board backup carries, field by field (#2973).

``test_export_import_parity_2973`` walks every model of the ``boards`` app and
fails when a concrete field (or many-to-many) is neither in ``EXPORTED`` nor in
``EXEMPT``, when a model is in neither ``EXPORTED_MODELS`` nor
``EXEMPT_MODELS``, or when an entry names a field that no longer exists. So a
new field or model added without a decision about the backup fails CI here.
Models of other apps that link to a Board or Card are classified in
``EXEMPT_FOREIGN_MODELS``.

Adding a field to a board- or card-scoped model:

- carried by the export: add it to the exporter (``boards/views/import_export.py``)
  and the importer, then to ``EXPORTED`` with the key it is written under;
- not carried: add it to ``EXEMPT`` with one of the categories below and a reason.

Categories (``EXEMPT``):

- ``derived``: recomputed from other carried data (list order, snapshots of
  names already in the entry, cached computations).
- ``instance-specific``: meaningful only on the server that wrote it (ids,
  uids minted on import, timestamps of this server's own writes, users,
  groups, memberships, share tokens, audit records attributed to this
  server's users).
- ``transport-excluded``: deliberately never carried; the reason must cite an
  issue (``#NNNN``) or a design pointer (``design: <doc>``).
- ``pending``: should be carried and is not yet; the reason must cite the open
  issue that will carry it as ``SUPPRESSED-UNTIL(#NNNN)``, so CI's
  ``suppressions-check`` (``scripts/check-suppression-issues.sh``, which scans
  ``backend``) fails once that issue closes and the entry is still here. Remove
  the entry when that lands.
"""

DERIVED = "derived"
INSTANCE = "instance-specific"
EXCLUDED = "transport-excluded"
PENDING = "pending"
CATEGORIES = (DERIVED, INSTANCE, EXCLUDED, PENDING)

_ID = (INSTANCE, "database id of this server")
_UID = (INSTANCE, "an import mints new uids")
_BOARD_FK = (INSTANCE, "the board the import creates")
_CARD_FK = (INSTANCE, "nested under its card in the file")
_CREATED = (INSTANCE, "this server's write time")
_ORDER = (DERIVED, "list order in the file")
_SNAPSHOT = (DERIVED, "snapshot of the card's uid/title; the entry is nested under its card")

# Models a backup does not carry at all: (category, reason).
EXEMPT_MODELS = {
    "BoardTemplate": (INSTANCE, "site-wide template catalog, not a board's data"),
    "BoardMembership": (INSTANCE, "members are users of this server; the importer becomes the owner (Rule 5). The file lists direct members as `members` (username, role), restored only with the opt-in import_members, within the importer's pool (#1441)"),
    "BoardInviteLink": (INSTANCE, "invite secrets of this server"),
    "BoardInviteRedemption": (INSTANCE, "audit of this server's invites"),
    "BoardFavorite": (INSTANCE, "a user's own star"),
    "Notification": (INSTANCE, "per-user inbox of this server"),
    "SavedFilter": (INSTANCE, "a user's own saved view"),
    "BoardLaneView": (INSTANCE, "a user's own lane order (#2705)"),
    "BoardExportLog": (INSTANCE, "audit of this server's exports"),
    "ImportByteCharge": (INSTANCE, "per-user archive import allowance of this server (#2897)"),
    "BoardPreviewLog": (INSTANCE, "Preview as… history of this server's admins, pruned by an opt-in scheduled job (#3202)"),
    "BoardEvent": (INSTANCE, "this server's change feed, pruned on a schedule"),
    "BoardEventPruneMark": (INSTANCE, "change-feed pruning bookkeeping"),
    "BoardEventPruneTypeMark": (INSTANCE, "change-feed pruning bookkeeping"),
    "BoardHealthChange": (INSTANCE, "health history is attributed to this server's users; the pin is carried (#2761)"),
    "SwimlaneHealthChange": (INSTANCE, "health history is attributed to this server's users; the pin and its note are carried (#2248)"),
    "BoardSettingChange": (INSTANCE, "setting audit attributed to this server's users (#2584)"),
    "CardOverride": (
        INSTANCE,
        "entry-requirement override audit (#1923) attributed to this server's users, like "
        "BoardSettingChange; the override log is not carried (docs/features/export-import.md)",
    ),
    "CardAttachment": (
        EXCLUDED,
        "carried by the ?format=zip archive, not the JSON this parity test imports; the archive round trip is "
        "tested in test_import_archive.py (design: docs/features/export-import.md)",
    ),
    "CardParentLink": (
        EXCLUDED,
        "a link joins two boards, so a single-board file never carries one; a group export does "
        "(design: docs/adr/0020-parent-links-export-import.md; test_group_bundle_2972.py)",
    ),
    "CardParentUnlink": (
        EXCLUDED,
        "never exported or imported, by a group export either: it is the only exception to "
        "'no new child under an archived parent' (design: docs/adr/0020-parent-links-export-import.md, constraint 5)",
    ),
}

# Models of OTHER apps with a concrete FK or OneToOne to Board or Card, keyed
# "app_label.Model": (category, reason). They are not part of a board's backup
# (the guard classifies them so a new cross-app link is a decision, not an
# accident); a model that is not here fails the coverage test.
EXEMPT_FOREIGN_MODELS = {
    "webhooks.WebhookSubscription": (
        INSTANCE, "endpoint URLs and signing secrets of this server; the importer re-creates none",
    ),
    # Installed only with GIT_LENS_ENABLED; the guard tolerates its absence.
    "git_lens.LensConnection": (INSTANCE, "a provider connection and its credentials on this server (#1338)"),
    "accounts.User": (INSTANCE, "a user's own default_board pointer, an account setting of this server"),
}

# Model -> {field: key it is written under}. The key is relative to the
# model's entry in the file; "<root>" entries are top-level keys.
EXPORTED = {
    "Board": {
        "name": "name", "description": "description",
        "staleness_threshold_days": "staleness_threshold_days",
        "stale_warning_pct": "stale_warning_pct",
        "allowed_priorities": "allowed_priorities",
        "enforce_wip_limits": "enforce_wip_limits", "enforce_wip_hard": "enforce_wip_hard",
        "enforce_weight_limits": "enforce_weight_limits",
        "weight_limits_suspended": "weight_limits_suspended",
        "allow_assignee_override": "allow_assignee_override",
        "card_density": "card_density", "show_wip_at_limit": "show_wip_at_limit",
        "show_row_chip_field_names": "show_row_chip_field_names",
        "always_show_column_rules": "always_show_column_rules",  # #3174
        "lane_details_cap": "lane_details_cap",
        "per_swimlane_field_order": "per_swimlane_field_order",  # #1456
        "health_status": "health_status", "health_status_note": "health_status_note",
        "health_review_days": "health_review_days", "health_auto_enabled": "health_auto_enabled",
        "health_off_track_cards": "health_off_track_cards",
        "commitment_column_uid": "commitment_column", "time_zone": "time_zone",
        "cards_can_have_children": "cards_can_have_children", "card_sections": "card_sections",
        "parent_name_singular": "parent_name_singular", "parent_name_plural": "parent_name_plural",
        "default_preset": "default_preset", "swimlane_rollup_field": "swimlane_rollup_field",
        "class_of_service_field": "class_of_service_field",  # #1103
    },
    "Column": {
        "name": "name", "position": "position", "color": "color", "wip_limit": "wip_limit",
        "weight_limit": "weight_limit", "allow_card_creation": "allow_card_creation",
        "is_done": "is_done", "policy": "policy", "entry_enforcement": "entry_enforcement",
        "staleness_threshold_days": "staleness_threshold_days", "never_stale": "never_stale",  # #2913
        "last_sub_column_is_work": "last_sub_column_is_work",  # #3493
        "class_wip_limits": "class_wip_limits",  # #1103
    },
    "SubColumn": {"name": "sub_columns"},
    "StageTrack": {"field_definition": "tracks"},
    "ColumnEntryRequirement": {
        "field_definition": "field", "field_set": "field_set", "operator": "operator", "operand": "operand",
    },
    "Swimlane": {
        "name": "name", "contact_email": "contact_email", "notes": "notes", "position": "position",
        "color": "color", "wip_limit": "wip_limit", "weight_limit": "weight_limit",
        "limit_enforcement": "limit_enforcement", "limit_column_ids": "limit_columns",
        "health_status": "health_status", "default_team": "default_team",
        "custom_field_order": "custom_field_order",  # #1456
    },
    "SwimlaneTeamMember": {"user": "default_team"},
    "SwimlaneTrackException": {"field_definition": "not_applicable_tracks"},
    "SwimlaneCustomFieldDefinition": {
        "name": "name", "field_type": "field_type", "choices_json": "choices", "position": "position",
        "show_on_row": "show_on_row", "is_admin_only": "is_admin_only", "is_required": "is_required",
        "band_visibility": "band_visibility", "help_text": "help_text", "number_prefix": "number_prefix",
        "number_suffix": "number_suffix", "number_decimals": "number_decimals", "choice_colors": "choice_colors",
        "number_style": "number_style",
        "threshold_direction": "threshold_direction", "threshold_warn": "threshold_warn",
        "threshold_alert": "threshold_alert", "threshold_warn_days": "threshold_warn_days",
        "threshold_alert_days": "threshold_alert_days",
        "threshold_low_alert": "threshold_low_alert", "threshold_low_warn": "threshold_low_warn",
        "threshold_high_warn": "threshold_high_warn", "threshold_high_alert": "threshold_high_alert",
        "threshold_warn_date": "threshold_warn_date", "threshold_alert_date": "threshold_alert_date",
    },
    "SwimlaneCustomFieldValue": {"value": "custom_field_values"},
    "Label": {"name": "name", "color": "color"},
    "CustomFieldSet": {
        "name": "name", "description": "description", "position": "position",
        "default_size": "default_size", "scope": "scope", "swimlanes": "swimlanes",
    },
    "CustomFieldDefinition": {
        "name": "name", "field_type": "field_type", "choices_json": "choices", "position": "position",
        "show_on_card": "show_on_card", "is_required": "is_required", "help_text": "help_text",
        "number_prefix": "number_prefix", "number_suffix": "number_suffix",
        "number_decimals": "number_decimals", "number_style": "number_style", "choice_colors": "choice_colors",
        "threshold_direction": "threshold_direction", "threshold_warn": "threshold_warn",
        "threshold_alert": "threshold_alert", "threshold_warn_days": "threshold_warn_days",
        "threshold_alert_days": "threshold_alert_days",
        "threshold_low_alert": "threshold_low_alert", "threshold_low_warn": "threshold_low_warn",
        "threshold_high_warn": "threshold_high_warn", "threshold_high_alert": "threshold_high_alert",
        "threshold_warn_date": "threshold_warn_date", "threshold_alert_date": "threshold_alert_date",
        "is_dimension": "is_dimension",
        "choice_resolutions": "choice_resolutions", "field_set": "fields",
    },
    "ComputedValueDefinition": {
        "label": "label", "aggregate": "aggregate", "field": "field", "card_scope": "card_scope",
        "scope_label": "scope_label", "scope_column_ids": "scope_columns",
        "filter_mode": "filter_mode", "placement": "placement",
        "group_by": "group_by", "group_field": "group_field",  # #2664
        "show_on_share_link": "show_on_share_link",  # #3224
    },
    "Card": {
        "column": "column", "swimlane": "swimlane", "title": "title", "description": "description",
        "priority": "priority", "assignee": "assignee", "due_date": "due_date", "weight": "weight",
        "position": "position", "created_by": "created_by", "created_at": "created_at",
        "archived_at": "archived_at", "next_action": "next_action", "blocked_at": "blocked_at",
        "blocked_reason": "blocked_reason", "blocked_until": "blocked_until", "gates_passed": "gates_passed", "labels": "labels",
    },
    "CustomFieldValue": {"value": "custom_field_values", "value_changed_at": "custom_field_values_changed_at"},
    "CardDimensionPlan": {"owner": "owner", "next_action": "next_action", "target_date": "target_date"},
    "CardExternalRef": {"provider": "provider", "ref": "ref", "url": "url"},
    "CardChecklist": {"text": "text", "is_checked": "is_checked", "assignee": "assignee", "due_date": "due_date"},
    "CardComment": {
        "author": "author", "body": "body", "created_at": "created_at",
        "imported_from_username": "imported_from_username",
        # #3136: when the author last edited it; null if never.
        "edited_at": "edited_at",
        # #2896: "plain" or "markdown"; absent imports as plain.
        "body_format": "body_format",
    },
    "CardReference": {
        "url": "url", "title": "title", "description": "description", "pinned_at": "pinned_at",
        "created_by": "created_by", "imported_from_username": "imported_from_username",
    },
    "CardRelation": {"from_card": "from", "to_card": "to", "relation_type": "kind"},
    "CardMovement": {
        "from_column_name": "from_column", "to_column_name": "to_column",
        "from_swimlane_name": "from_swimlane", "to_swimlane_name": "to_swimlane",
        "moved_by": "moved_by", "moved_at": "moved_at", "notes": "notes", "movement_type": "movement_type",
        "imported_from_username": "imported_from_username", "from_gates_passed": "from_gates_passed",
        "from_gates_open": "from_gates_open", "to_gates_passed": "to_gates_passed",
        "to_sub_column_name": "to_sub_column",
        "entry_unmet": "entry_unmet",
    },
    "CardActivity": {
        "event_type": "event_type", "from_value": "from_value", "to_value": "to_value", "actor": "actor",
        "created_at": "created_at", "imported_from_username": "imported_from_username",
        "item_text": "item_text", "assigned_by": "assigned_by", "column_name": "column_name",
        "value_type": "value_type",
    },
    "CardBlock": {
        "blocked_at": "blocked_at", "blocked_by": "blocked_by", "reason": "reason",
        "unblocked_at": "unblocked_at", "unblocked_by": "unblocked_by", "resolution": "resolution",
        "column_name": "column", "imported_from_username": "imported_from_username",
        "category": "category",
    },
    "CardGateTransition": {
        "kind": "kind", "from_index": "from_index", "to_index": "to_index", "column_name": "column",
        "sub_column_name": "sub_column", "reason": "reason", "cause": "cause", "actor": "actor",
        "created_at": "created_at", "imported_from_username": "imported_from_username",
        "movement": "movement_index",
    },
}

# EXPORTED keys an import deliberately does not restore: (model, field) ->
# reason. The round-trip test asserts each comes back at its default rather
# than as the file's value.
EXPORT_ONLY = {
    ("CardActivity", "assigned_by"): (
        "history is not attributed to an account on the file's word (#2594, docs/api/board-export-json.md)"
    ),
    ("CardMovement", "entry_unmet"): "its uids name the source board's requirements (#2655)",
}

# (model, field) -> (category, reason). ``id`` is exempt everywhere (below).
EXEMPT = {
    ("Board", "uid"): _UID,
    ("Board", "owner"): (INSTANCE, "the importer becomes the owner (Rule 5)"),
    ("Board", "group"): (INSTANCE, "groups are this server's; the importer files the board"),
    ("Board", "members"): (INSTANCE, "members are this server's users (Rule 5); listed as `members`, restored only on request (#1441)"),
    ("Board", "share_token"): (INSTANCE, "share link secret of this server"),
    ("Board", "share_token_hash"): (INSTANCE, "share link secret of this server"),
    ("Board", "share_token_expires_at"): (INSTANCE, "share link of this server"),
    ("Board", "share_enabled_by"): (INSTANCE, "share link of this server"),
    ("Board", "export_min_role"): (
        EXCLUDED,
        "not carried: the restriction is reset to the default on restore, and the import notice "
        "says so and points to Board settings > Export (#2973; "
        "design: docs/features/export-import.md#what-a-json-backup-carries)",
    ),
    ("Board", "weight_limits_restore_enforcement"): (
        EXCLUDED, "internal to the weight-limit switch; an import of a switched board sets it (#3611)",
    ),
    ("Board", "health_status_changed_at"): (INSTANCE, "the pin is attributed to the importer (#2242)"),
    ("Board", "health_status_changed_by"): (INSTANCE, "the pin is attributed to the importer (#2242)"),
    ("Board", "computed_health_status"): (DERIVED, "recomputed by the health job"),
    ("Board", "health_computed_at"): (DERIVED, "recomputed by the health job"),
    ("Board", "health_computed_counts"): (DERIVED, "recomputed by the health job"),
    ("Board", "default_child_board"): (
        EXCLUDED, "names another board, so only a group export carries it (design: docs/adr/0020-parent-links-export-import.md; test_group_bundle_2972.py)",
    ),
    ("Board", "example_card_uids"): (INSTANCE, "names this server's card uids, which an import mints anew; the cards import as ordinary cards (#970)"),
    ("Board", "created_at"): _CREATED,
    ("Board", "updated_at"): _CREATED,
    ("Column", "uid"): _UID,
    ("Column", "board"): _BOARD_FK,
    ("SubColumn", "uid"): _UID,
    ("SubColumn", "column"): (DERIVED, "nested under its column"),
    ("SubColumn", "position"): _ORDER,
    ("StageTrack", "column"): (DERIVED, "nested under its column"),
    ("StageTrack", "position"): _ORDER,
    ("ColumnEntryRequirement", "uid"): _UID,
    ("ColumnEntryRequirement", "column"): (DERIVED, "nested under its column"),
    ("ColumnEntryRequirement", "position"): _ORDER,
    ("ColumnEntryRequirement", "created_at"): _CREATED,
    ("Swimlane", "uid"): _UID,
    ("Swimlane", "board"): _BOARD_FK,
    ("Swimlane", "is_collapsed"): (
        EXCLUDED, "view state, not configuration: an imported board opens expanded (design: "
        "docs/features/export-import.md#what-a-json-backup-carries)",
    ),
    ("Swimlane", "created_at"): _CREATED,
    ("Swimlane", "health_status_note"): (
        INSTANCE, "the note belongs to a pin attributed to a user of this server; it is never exported (#2248)"
    ),
    ("Swimlane", "health_status_changed_at"): (INSTANCE, "the pin is attributed to the importer (#2248)"),
    ("Swimlane", "health_status_changed_by"): (INSTANCE, "the pin is attributed to the importer (#2248)"),
    ("Swimlane", "computed_health_status"): (DERIVED, "recomputed by the health job"),
    ("Swimlane", "health_computed_at"): (DERIVED, "recomputed by the health job"),
    ("Swimlane", "health_computed_counts"): (DERIVED, "recomputed by the health job"),
    ("SwimlaneTeamMember", "swimlane"): (DERIVED, "nested under its swimlane"),
    ("SwimlaneTeamMember", "created_at"): _CREATED,
    ("SwimlaneTrackException", "swimlane"): (DERIVED, "nested under its swimlane"),
    ("SwimlaneTrackException", "created_by"): (INSTANCE, "a user of this server"),
    ("SwimlaneTrackException", "created_at"): _CREATED,
    ("SwimlaneCustomFieldDefinition", "uid"): _UID,
    ("SwimlaneCustomFieldDefinition", "board"): _BOARD_FK,
    ("SwimlaneCustomFieldDefinition", "created_at"): _CREATED,
    ("SwimlaneCustomFieldValue", "swimlane"): (DERIVED, "nested under its swimlane"),
    ("SwimlaneCustomFieldValue", "field_definition"): (DERIVED, "keyed by the field's name"),
    ("Label", "uid"): _UID,
    ("Label", "board"): _BOARD_FK,
    ("CustomFieldSet", "uid"): _UID,
    ("CustomFieldSet", "board"): _BOARD_FK,
    ("CustomFieldSet", "created_at"): _CREATED,
    ("CustomFieldDefinition", "uid"): _UID,
    ("CustomFieldDefinition", "board"): _BOARD_FK,
    ("CustomFieldDefinition", "created_at"): _CREATED,
    ("ComputedValueDefinition", "uid"): _UID,
    ("ComputedValueDefinition", "board"): _BOARD_FK,
    ("ComputedValueDefinition", "position"): _ORDER,
    ("ComputedValueDefinition", "created_at"): _CREATED,
    ("ComputedValueDefinition", "updated_at"): _CREATED,
    ("Card", "uid"): _UID,
    ("Card", "board"): _BOARD_FK,
    ("Card", "assigned_by"): (INSTANCE, "assignment provenance is a user of this server (#1923)"),
    ("Card", "updated_at"): _CREATED,
    ("Card", "version"): (INSTANCE, "this server's optimistic-concurrency counter"),
    ("Card", "mentioned_user_ids"): (INSTANCE, "ids of this server's users"),
    ("CustomFieldValue", "card"): _CARD_FK,
    ("CustomFieldValue", "field_definition"): (DERIVED, "keyed by the field's name"),
    ("CardDimensionPlan", "card"): _CARD_FK,
    ("CardDimensionPlan", "field_definition"): (DERIVED, "keyed by the dimension's name"),
    ("CardDimensionPlan", "updated_at"): _CREATED,
    ("CardDimensionPlan", "updated_by"): (INSTANCE, "a user of this server"),
    ("CardExternalRef", "card"): _CARD_FK,
    ("CardExternalRef", "created_at"): _CREATED,
    ("CardExternalRef", "updated_at"): _CREATED,
    ("CardChecklist", "card"): _CARD_FK,
    ("CardChecklist", "position"): _ORDER,
    ("CardChecklist", "created_by"): (INSTANCE, "a user of this server; the importer creates the items"),
    ("CardReference", "card"): _CARD_FK,
    ("CardReference", "position"): _ORDER,
    ("CardReference", "created_at"): _CREATED,
    ("CardReference", "updated_at"): _CREATED,
    ("CardComment", "card"): _CARD_FK,
    ("CardComment", "updated_at"): _CREATED,
    ("CardRelation", "created_by"): (INSTANCE, "a user of this server"),
    ("CardRelation", "created_at"): _CREATED,
    ("CardMovement", "card"): _CARD_FK,
    ("CardMovement", "board"): _BOARD_FK,
    ("CardMovement", "card_uid"): _SNAPSHOT,
    ("CardMovement", "card_title"): _SNAPSHOT,
    ("CardMovement", "from_column"): (DERIVED, "resolved from the column name"),
    ("CardMovement", "to_column"): (DERIVED, "resolved from the column name"),
    ("CardMovement", "from_swimlane"): (DERIVED, "resolved from the swimlane name"),
    ("CardMovement", "to_swimlane"): (DERIVED, "resolved from the swimlane name"),
    ("CardMovement", "from_column_uid"): _UID,
    ("CardMovement", "to_column_uid"): _UID,
    ("CardMovement", "from_swimlane_uid"): _UID,
    ("CardMovement", "to_swimlane_uid"): _UID,
    ("CardActivity", "card"): _CARD_FK,
    ("CardActivity", "board"): _BOARD_FK,
    ("CardActivity", "card_uid"): _SNAPSHOT,
    ("CardActivity", "card_title"): _SNAPSHOT,
    ("CardActivity", "cause_movement_id"): (
        INSTANCE, "the id of another card's move, shown per viewer only (Rule 19, #2551); an import ignores the key"
    ),
    ("CardBlock", "card"): _CARD_FK,
    ("CardBlock", "board"): _BOARD_FK,
    ("CardBlock", "card_uid"): _SNAPSHOT,
    ("CardBlock", "card_title"): _SNAPSHOT,
    ("CardBlock", "column"): (DERIVED, "resolved from the column name"),
    ("CardBlock", "column_uid"): _UID,
    ("CardGateTransition", "card"): _CARD_FK,
    ("CardGateTransition", "board"): _BOARD_FK,
    ("CardGateTransition", "card_uid"): _SNAPSHOT,
    ("CardGateTransition", "card_title"): _SNAPSHOT,
    ("CardGateTransition", "column"): (DERIVED, "resolved from the column name"),
    ("CardGateTransition", "column_uid"): _UID,
    ("CardGateTransition", "sub_column_uid"): _UID,
}

"""Export/import parity guard (#2973).

Fails when a field or model of the ``boards`` app is added without a decision
about the JSON backup, when a carried setting does not survive export ->
import -> export, when the exported key set changes without the schema
snapshot (and, for a removal or rename, the ``schema_version``) changing, and
when a file of an earlier released schema version stops importing.

The registry is ``boards/tests/export_parity_registry.py``. To accept an
additive key, regenerate the snapshot::

    UPDATE_EXPORT_SCHEMA_SNAPSHOT=1 pytest boards/tests/test_export_import_parity_2973.py
"""

import copy
import io
import json
import os
import re
from pathlib import Path

import pytest
from django.apps import apps
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardPresetId, Card
from boards.tests import export_parity_registry as reg
from boards.views.import_export import IMPORT_EXPORT_ROLE_RESET_NOTICE

FIXTURES = Path(__file__).parent / "fixtures"
SNAPSHOT = FIXTURES / "board_export_schema_keys.json"
SAMPLE = Path(__file__).resolve().parents[1] / "sample_boards" / "product_roadmap.json"
IMPORTER = Path(__file__).resolve().parents[1] / "views" / "import_export.py"
EXPORTER_VERSION = 2

# Dicts keyed by a user-chosen name (a field, a choice): their keys are data,
# not schema, so the snapshot records them as "*".
_NAME_KEYED = {
    "custom_field_values", "custom_field_values_changed_at", "choice_colors",
    "choice_resolutions", "dimension_plans", "class_wip_limits",
}
# Where each model's entry sits in the file ("" = the top level).
ENTRY_PATH = {
    "Board": "", "Column": "columns[]", "SubColumn": "columns[]", "StageTrack": "columns[]",
    "ColumnEntryRequirement": "columns[].entry_requirements[]", "Swimlane": "swimlanes[]",
    "SwimlaneTeamMember": "swimlanes[]", "SwimlaneTrackException": "swimlanes[]",
    "SwimlaneCustomFieldDefinition": "swimlane_custom_fields[]", "SwimlaneCustomFieldValue": "swimlanes[]",
    "Label": "labels[]", "CustomFieldSet": "field_sets[]", "CustomFieldDefinition": "custom_fields[]",
    "ComputedValueDefinition": "computed_values[]", "Card": "cards[]", "CustomFieldValue": "cards[]",
    "CardDimensionPlan": "cards[].dimension_plans.*", "CardExternalRef": "cards[].external_ref",
    "CardChecklist": "cards[].checklist[]", "CardComment": "cards[].comments[]", "CardRelation": "relations[]",
    "CardReference": "cards[].references[]",
    "CardMovement": "cards[].movements[]", "CardActivity": "cards[].activities[]",
    "CardBlock": "cards[].blocks[]", "CardGateTransition": "cards[].gate_transitions[]",
}
# A key that sits outside its model's entry (field_set membership is listed on the set).
_PATH_OVERRIDE = {("CustomFieldDefinition", "field_set"): "field_sets[].fields"}

# Board settings: a non-default value for every EXPORTED Board field, so the
# truth test cannot pass on defaults. Names resolve against BASE_PAYLOAD.
BOARD_SETTINGS = {
    "description": "Parity board",
    "staleness_threshold_days": 21,
    "stale_warning_pct": 80,
    "allowed_priorities": ["high", "urgent"],
    "enforce_wip_limits": False,
    "enforce_wip_hard": True,
    "enforce_weight_limits": False,
    "weight_limits_suspended": True,
    "allow_assignee_override": True,
    "card_density": "dense",
    "show_wip_at_limit": True,
    "show_row_chip_field_names": False,
    "always_show_column_rules": True,
    "lane_details_cap": 12,
    "per_swimlane_field_order": True,
    "health_status": "at_risk",
    "health_status_note": "Vendor slip",
    "health_review_days": 14,
    "health_auto_enabled": True,
    "health_off_track_cards": 9,
    "commitment_column": "Doing",
    "time_zone": "Europe/Berlin",
    "cards_can_have_children": True,
    "card_sections": {
        "checklist": False, "child_cards": True, "dimensions": True, "due_date": True,
        "priority": False, "pull_requests": True, "relations": True, "weight": False,
    },
    "parent_name_singular": "Epic",
    "parent_name_plural": "Epics",
    "default_preset": sorted(BoardPresetId.values)[-1],
    "swimlane_rollup_field": "Estimate",
    "class_of_service_field": "Design review",  # #1103
}

# The round-trip fixture (#2973). Every EXPORTED key of every model is set to
# a non-default value in at least one entry
# (``FixtureCoverageTests.test_fixture_sets_every_exported_key_to_a_non_default``),
# so a key the importer drops, or the exporter writes as a constant, cannot
# pass the round trip by being the default on both sides. The username is the
# importer's own, the one user an import can resolve.
_ME = "parity2973"
# A username of the server that wrote the file, kept as provenance (#1702).
_SRC = "source-user-2973"
BASE_PAYLOAD = {
    "schema_version": EXPORTER_VERSION,
    "name": "Parity 2973",
    "columns": [
        {
            "name": "To do", "position": 0, "color": "#64748b", "weight_limit": 20, "allow_card_creation": True,
            "policy": {"v": 1, "entry": ["Estimate is in"], "done": ["Reviewed"], "mode": "confirm"},
            "staleness_threshold_days": 14,
        },
        {
            "name": "Doing", "position": 1, "wip_limit": 3, "sub_columns": ["Build", "Review"],
            "last_sub_column_is_work": True, "class_wip_limits": {"In review": 2},  # #1103
            "entry_enforcement": "block", "tracks": ["Design review"],
            "entry_requirements": [
                {"field": "Estimate", "field_set": None, "operator": "gte", "operand": "2"},
                {"field": None, "field_set": "Planning", "operator": "set_complete", "operand": None},
            ],
        },
        {"name": "Done", "position": 2, "is_done": True, "allow_card_creation": False, "never_stale": True},
    ],
    "swimlanes": [
        {
            "name": "Lane", "position": 0, "contact_email": "lane-2973@example.com", "notes": "Lane notes",
            "color": "#22c55e", "wip_limit": 5, "weight_limit": 30, "limit_enforcement": "hard",
            "limit_columns": ["Doing"], "health_status": "at_risk", "default_team": [_ME],
            "not_applicable_tracks": ["Design review"], "custom_field_values": {"Tier": "Gold"},
            "custom_field_order": ["Budget", "Tier"],
        },
        {"name": "Other", "position": 1},
    ],
    "labels": [{"name": "Risk", "color": "#ef4444"}],
    "swimlane_custom_fields": [
        {
            "name": "Tier", "field_type": "dropdown", "choices": ["Gold", "Silver"], "position": 0,
            "show_on_row": True, "is_admin_only": False, "is_required": True, "band_visibility": "details",
            "help_text": "Service tier", "choice_colors": {"Gold": "#EAB308"},
        },
        {
            "name": "Budget", "field_type": "number", "position": 1, "number_prefix": "$",
            "number_suffix": "k", "number_decimals": 1, "threshold_direction": "above",
            "threshold_warn": 5.5, "threshold_alert": 8.5,
        },
        # A percent field takes no prefix and the suffix "%".
        {"name": "Share", "field_type": "number", "position": 2, "number_style": "percent", "number_suffix": "%"},
        {
            "name": "Renewal", "field_type": "date", "position": 3, "threshold_direction": "below",
            "threshold_warn_days": 30, "threshold_alert_days": 7,
        },
        {
            "name": "Headroom", "field_type": "number", "position": 4, "threshold_direction": "band",
            "threshold_low_alert": 2.5, "threshold_low_warn": 4.5,
            "threshold_high_warn": 80.5, "threshold_high_alert": 95.5,
        },
        {
            "name": "Contract end", "field_type": "date", "position": 5, "threshold_direction": "above",
            "threshold_warn_date": "2027-03-31", "threshold_alert_date": "2027-06-30",
        },
    ],
    "custom_fields": [
        {
            "name": "Estimate", "field_type": "number", "position": 0, "show_on_card": True,
            "is_required": True, "help_text": "Points", "number_prefix": "~", "number_suffix": "pt",
            "number_decimals": 1, "threshold_direction": "above",
            "threshold_warn": 5.5, "threshold_alert": 8.5,
        },
        {
            "name": "Due by", "field_type": "date", "position": 1, "threshold_direction": "below",
            "threshold_warn_days": 3, "threshold_alert_days": 1,
        },
        {
            "name": "Design review", "field_type": "dropdown", "position": 2, "is_dimension": True,
            "choices": ["Not needed", "In review", "Approved"], "choice_colors": {"Approved": "#22C55E"},
            "choice_resolutions": {"Not needed": "not_applicable", "In review": "open", "Approved": "satisfied"},
        },
        {"name": "Confidence", "field_type": "number", "position": 3, "number_style": "percent", "number_suffix": "%"},
        {
            "name": "Headroom", "field_type": "number", "position": 4, "threshold_direction": "band",
            "threshold_low_alert": 2.5, "threshold_low_warn": 4.5,
            "threshold_high_warn": 80.5, "threshold_high_alert": 95.5,
        },
        {
            "name": "Contract end", "field_type": "date", "position": 5, "threshold_direction": "above",
            "threshold_warn_date": "2027-03-31", "threshold_alert_date": "2027-06-30",
        },
    ],
    # Sections the product roadmap sample leaves empty, so the snapshot
    # and the registry check see their keys.
    "field_sets": [{"name": "Intake", "position": 0, "fields": ["Due by"]}, {
        "name": "Planning", "description": "Plan fields", "position": 1, "default_size": "expanded",
        "scope": "swimlanes", "fields": ["Estimate"], "swimlanes": ["Lane"],
    }],
    "computed_values": [
        {
            "label": "Total estimate", "aggregate": "max", "field": "Estimate", "card_scope": "label",
            "scope_label": "Risk", "scope_columns": [], "filter_mode": "whole_lane", "placement": "summary",
            "group_by": "field", "group_field": "Design review",
        },
        {
            "label": "Doing estimate", "aggregate": "sum", "field": "Estimate", "card_scope": "columns",
            "scope_label": None, "scope_columns": ["Doing"], "filter_mode": "follow", "placement": "swimlane",
            "show_on_share_link": True,
        },
    ],
    "cards": [
        {
            "title": "One", "column": "Doing", "swimlane": "Lane", "position": 0, "gates_passed": 1,
            "description": "Card body", "priority": "high", "assignee": _ME, "created_by": _ME,
            "due_date": "2026-12-01", "weight": 5, "next_action": "Ping the vendor",
            "blocked_at": "2026-11-04T09:00:00+00:00", "blocked_reason": "Vendor", "blocked_until": "2026-11-20", "labels": ["Risk"],
            "created_at": "2026-11-01T09:00:00+00:00",
            "custom_field_values": {"Estimate": "3", "Design review": "In review"},
            "custom_field_values_changed_at": {
                "Estimate": "2026-11-05T09:00:00+00:00", "Design review": "2026-11-06T09:00:00+00:00",
            },
            "dimension_plans": {
                "Design review": {"owner": _ME, "next_action": "Book the review", "target_date": "2026-12-15"},
            },
            "external_ref": {"provider": "gitlab", "ref": "!12", "url": "https://gitlab.example.com/a/b/-/merge_requests/12"},
            "references": [{
                "url": "https://example.com/spec", "title": "Spec", "description": "The written spec",
                "pinned_at": "2026-11-03T09:00:00+00:00", "created_by": _ME, "imported_from_username": _SRC,
            }],
            "checklist": [{"text": "Spec", "is_checked": True, "assignee": _ME, "due_date": "2026-11-20"}],
            "comments": [
                {"author": _ME, "body": "Looks fine", "created_at": "2026-11-02T10:00:00+00:00",
                 "edited_at": "2026-11-02T10:05:00+00:00",
                 "body_format": "markdown"},
                {"author": None, "body": "Earlier", "created_at": "2026-11-01T10:00:00+00:00",
                 "imported_from_username": _SRC},
            ],
            "movements": [{
                "from_column": "To do", "to_column": "Doing", "from_swimlane": "Other", "to_swimlane": "Lane",
                "moved_by": _ME, "moved_at": "2026-11-02T09:00:00+00:00", "notes": "Started",
                "movement_type": "move", "from_gates_passed": 0, "from_gates_open": 1, "to_gates_passed": 1,
                "to_sub_column": "Was Review",
                "entry_unmet": ["Estimate"],
            }, {
                "from_column": "To do", "to_column": "To do", "from_swimlane": "Other", "to_swimlane": "Other",
                "moved_by": None, "moved_at": "2026-11-02T12:00:00+00:00", "notes": "", "movement_type": "move",
                "imported_from_username": _SRC,
            }],
            "activities": [{
                "event_type": "custom_field_changed", "from_value": "1", "to_value": "3", "actor": _ME,
                "created_at": "2026-11-05T09:00:00+00:00", "item_text": "Estimate",
            }, {
                "event_type": "custom_field_changed", "from_value": "", "to_value": _ME, "actor": _ME,
                "created_at": "2026-11-05T10:00:00+00:00", "item_text": "AE", "value_type": "person",
            }, {
                "event_type": "override_used", "from_value": "", "to_value": "entry_requirements",
                "actor": _ME, "created_at": "2026-11-02T09:00:00+00:00", "column_name": "Doing",
                "assigned_by": _ME,
            }, {
                "event_type": "priority_change", "from_value": "low", "to_value": "high", "actor": None,
                "created_at": "2026-11-01T11:00:00+00:00", "imported_from_username": _SRC,
            }],
            "blocks": [{
                "blocked_at": "2026-11-03T09:00:00+00:00", "blocked_by": _ME, "reason": "Waiting",
                "unblocked_at": "2026-11-03T12:00:00+00:00", "unblocked_by": _ME, "resolution": "Answered",
                "column": "Doing", "category": "external",
            }, {
                "blocked_at": "2026-11-01T09:00:00+00:00", "blocked_by": None, "reason": "Earlier",
                "unblocked_at": "2026-11-01T10:00:00+00:00", "unblocked_by": None, "resolution": "",
                "column": "To do", "imported_from_username": _SRC, "category": None,
            }],
            "gate_transitions": [{
                "kind": "pass", "from_index": 0, "to_index": 1, "column": "Doing", "sub_column": "Build",
                "reason": "Built", "cause": "move", "actor": _ME, "created_at": "2026-11-03T09:00:00+00:00",
                "imported_from_username": None, "movement_index": 0,
            }, {
                "kind": "reopen", "from_index": 1, "to_index": 0, "column": "Doing", "sub_column": None,
                "reason": "", "cause": "stage_edited", "actor": None, "created_at": "2026-11-04T09:00:00+00:00",
                "imported_from_username": _SRC, "movement_index": None,
            }],
        },
        {
            "title": "Two", "column": "Doing", "swimlane": "Lane", "position": 1, "priority": "low",
            "created_at": "2026-11-01T09:00:00+00:00", "archived_at": "2026-11-10T09:00:00+00:00",
            "movements": [{
                "from_column": "Doing", "to_column": "Doing", "from_swimlane": "Lane", "to_swimlane": "Lane",
                "moved_by": _ME, "moved_at": "2026-11-10T09:00:00+00:00", "notes": "", "movement_type": "archived",
            }],
        },
    ],
    "relations": [{"from": 0, "kind": "blocks", "to": 1}],
}


def _key_paths(obj, path="", out=None):
    out = set() if out is None else out
    if isinstance(obj, dict):
        if not obj:
            out.add(path + ".{}" if path else "{}")
        for key, value in obj.items():
            leaf = key if not path else f"{path}.{key}"
            if key in _NAME_KEYED and isinstance(value, dict):
                out.add(leaf)
                for inner in value.values():
                    _key_paths(inner, leaf + ".*", out)
            else:
                _key_paths(value, leaf, out)
    elif isinstance(obj, list):
        out.add(path + "[]")
        for item in obj:
            _key_paths(item, path + "[]", out)
    else:
        out.add(path)
    return out


def _model_fields(model):
    return {f.name for f in model._meta.concrete_fields} | {f.name for f in model._meta.many_to_many}


def _values_at(doc, path):
    """Every value at ``path`` ("cards[].blocks[].reason", "cards[].dimension_plans.*.owner")."""
    nodes = [doc]
    for part in path.split("."):
        nxt = []
        for node in nodes:
            if part == "*":
                nxt.extend(node.values() if isinstance(node, dict) else [])
                continue
            name, many = (part[:-2], True) if part.endswith("[]") else (part, False)
            if not isinstance(node, dict) or name not in node:
                continue
            value = node[name]
            if many:
                nxt.extend(value if isinstance(value, list) else [])
            else:
                nxt.append(value)
        nodes = nxt
    return nodes


def _exported_paths():
    """``(model, field, file path)`` for every EXPORTED key of every model."""
    for name, exported in reg.EXPORTED.items():
        for field_name, key in exported.items():
            path = _PATH_OVERRIDE.get((name, field_name))
            if path is None:
                prefix = ENTRY_PATH[name]
                path = f"{prefix}.{key}" if prefix else key
            yield name, field_name, path


def _field_default(model_name, field_name):
    field = apps.get_model("boards", model_name)._meta.get_field(field_name)
    if field.many_to_many:
        return []
    return None if field.is_relation else field.get_default()


def _is_default(value, default):
    return value is None or value == default or value in ("", [], {})


def _canon(value):
    return json.dumps(value, sort_keys=True)


_HISTORY_ACTOR = {
    "activities": "actor", "movements": "moved_by", "comments": "author", "blocks": "blocked_by",
    "gate_transitions": "actor",
}


def _same_user_provenance_as_recorded(export):
    """Read ``imported_from_username`` equal to the row's own actor as ``null``.

    A row the first import recorded on the board (the history it adds for the
    card's weight, labels and checklist, ``null``) is, on the next import, a row
    imported from that same user (#1702). The row is the same; only its
    provenance moved one hop.
    """
    for card in export.get("cards", []):
        for section, actor_key in _HISTORY_ACTOR.items():
            for row in card.get(section) or []:
                if row.get("imported_from_username") == row.get(actor_key):
                    row["imported_from_username"] = None


def _refuse_snapshot_write(snapshot, keys, exporter_version):
    """The reason an ``UPDATE_EXPORT_SCHEMA_SNAPSHOT=1`` write is refused, or ``None``.

    A key removal with the version unchanged is exactly what the snapshot
    exists to stop (owner rule, 2026-12-07), so regenerating must not be a way
    around it: only additions may be accepted by rewriting the file.
    """
    removed = set(snapshot["keys"]) - set(keys)
    if removed and snapshot["schema_version"] == exporter_version:
        return (
            f"refusing to rewrite the snapshot: {sorted(removed)} were removed or renamed with "
            f"schema_version still {exporter_version}; bump it and add a board_export_v<N>.json fixture"
        )
    return None


def _unclassified_fields(model, exported, exempt):
    """Fields of ``model`` that are neither exported nor exempt (the coverage rule itself)."""
    return _model_fields(model) - {"id"} - set(exported) - set(exempt)


def _marker(issue):
    """A ``SUPPRESSED-UNTIL`` marker for a fixture string, built so the literal never appears here.

    scripts/check-suppression-issues.sh greps the whole backend for the marker and
    fails main once the cited issue closes. A fixture is not a suppression, so it
    must not read as one: a literal ``#2973`` fixture turned main red the moment
    #2973 merged.
    """
    return "SUPPRESSED-UNTIL(#" + f"{issue})"


def _exemption_errors(category, reason):
    """Why an exemption entry is not acceptable; empty when it is."""
    errors = []
    if category not in reg.CATEGORIES:
        errors.append(f"unknown category {category!r}")
    if not reason.strip():
        errors.append("empty reason")
    if category == reg.PENDING:
        # The marker makes suppressions-check fail once the cited issue closes
        # with the entry still here (#2973).
        if not re.search(r"SUPPRESSED-UNTIL\(#\d+\)", reason):
            errors.append("a pending entry cites the open issue that will carry it as SUPPRESSED-UNTIL(#NNNN)")
        if "#2973" in reason:
            errors.append("#2973 is closed by the parity guard itself; cite the issue that carries it")
    if category == reg.EXCLUDED and not re.search(r"#\d+|design: \S+", reason):
        errors.append("an exclusion cites an issue or a design doc")
    return errors


def _foreign_models():
    """Models of any app but ``boards`` with a concrete FK/OneToOne to Board or Card, as ``app.Model``."""
    found = set()
    for model in apps.get_models():
        if model._meta.app_label == "boards":
            continue
        for f in model._meta.get_fields():
            if f.concrete and f.is_relation and not f.auto_created and f.related_model in (Board, Card):
                found.add(model._meta.label)
    return found


def _unclassified_foreign(found, registry):
    return set(found) - set(registry)


class _Client(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="parity2973", password="pw-2973.x")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _import(self, payload):
        cache.clear()  # the import endpoint is throttled
        upload = io.BytesIO(json.dumps(payload).encode())
        upload.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content[:2000])
        return Board.objects.get(pk=resp.data["id"])

    def _export(self, board):
        resp = self.client.get(f"/api/v1/boards/{board.pk}/export/", {"format": "json"})
        self.assertEqual(resp.status_code, 200)
        body = b"".join(resp.streaming_content) if resp.streaming else resp.content
        return json.loads(body)


class RegistryCoverageTests(TestCase):
    """Every field of every boards model has a backup decision (#2973)."""

    def test_every_model_is_classified(self):
        models = {m.__name__ for m in apps.get_app_config("boards").get_models()}
        unclassified = models - set(reg.EXPORTED) - set(reg.EXEMPT_MODELS)
        self.assertEqual(unclassified, set(), "add the model to EXPORTED or EXEMPT_MODELS in export_parity_registry.py")
        self.assertEqual(set(reg.EXPORTED) & set(reg.EXEMPT_MODELS), set())
        self.assertEqual((set(reg.EXPORTED) | set(reg.EXEMPT_MODELS)) - models, set(), "stale model entry")

    def test_every_field_is_exported_or_exempt_exactly_once(self):
        for name, exported in reg.EXPORTED.items():
            model = apps.get_model("boards", name)
            fields = _model_fields(model) - {"id"}
            exempt = {f for (m, f) in reg.EXEMPT if m == name}
            with self.subTest(model=name):
                self.assertEqual(
                    _unclassified_fields(model, exported, exempt), set(),
                    f"{name}: add each new field to EXPORTED (and the exporter/importer) or EXEMPT with a reason",
                )
                self.assertEqual(set(exported) & exempt, set(), f"{name}: both exported and exempt")
                self.assertEqual((set(exported) | exempt) - fields, set(), f"{name}: stale registry entry")
        for (name, _field) in reg.EXEMPT:
            self.assertIn(name, reg.EXPORTED, f"EXEMPT names {name}, which is not an exported model")

    def test_exemptions_carry_a_category_reason_and_pointer(self):
        entries = (
            list(reg.EXEMPT.items())
            + [((m, None), v) for m, v in reg.EXEMPT_MODELS.items()]
            + [((m, None), v) for m, v in reg.EXEMPT_FOREIGN_MODELS.items()]
        )
        for key, (category, reason) in entries:
            with self.subTest(entry=key):
                self.assertEqual(_exemption_errors(category, reason), [])

    def test_pending_reason_check_refuses_a_bare_citation(self):
        # Absent-input case (#1075): the helper the check above uses refuses a
        # PENDING reason without the marker, or citing #2973.
        self.assertTrue(_exemption_errors(reg.PENDING, "override records: #2973 follow-up"))
        self.assertTrue(_exemption_errors(reg.PENDING, f"card links: {_marker(2973)}"))
        self.assertTrue(_exemption_errors(reg.EXCLUDED, "nobody knows why"))
        self.assertTrue(_exemption_errors("made-up", "a reason"))
        self.assertTrue(_exemption_errors(reg.INSTANCE, "  "))
        self.assertEqual(_exemption_errors(reg.PENDING, f"card links: {_marker(2897)}"), [])

    def test_fixtures_here_carry_no_literal_suppression_marker(self):
        # The suppressions-check scan reads this file too; a literal marker in a
        # fixture fails main when its issue closes, as #2973's did.
        source = Path(__file__).read_text()
        self.assertEqual(re.findall(r"SUPPRESSED-UNTIL\(#[0-9]*\)", source), [])
        # ...while the helper still builds a marker the registry check accepts.
        self.assertRegex(_marker(2897), r"^SUPPRESSED-UNTIL\(#2897\)$")

    def test_every_foreign_model_linking_to_a_board_or_card_is_classified(self):
        found = _foreign_models()
        self.assertIn("webhooks.WebhookSubscription", found)  # the walk sees other apps
        self.assertEqual(
            _unclassified_foreign(found, reg.EXEMPT_FOREIGN_MODELS), set(),
            "a model outside boards now links to a Board or Card: add it to EXEMPT_FOREIGN_MODELS",
        )
        # An optional app (git_lens, GIT_LENS_ENABLED) may be absent from this run.
        stale = {m for m in set(reg.EXEMPT_FOREIGN_MODELS) - found if apps.is_installed(m.split(".")[0])}
        self.assertEqual(stale, set(), "stale foreign-model entry")

    def test_an_absent_foreign_registry_entry_fails(self):
        # Absent-input case (#1075): dropping an entry must surface the model.
        trimmed = {k: v for k, v in reg.EXEMPT_FOREIGN_MODELS.items() if k != "webhooks.WebhookSubscription"}
        self.assertEqual(_unclassified_foreign(_foreign_models(), trimmed), {"webhooks.WebhookSubscription"})

    @pytest.mark.repo_files
    def test_suppression_script_scans_the_registry(self):
        script = (Path(__file__).resolve().parents[3] / "scripts" / "check-suppression-issues.sh").read_text()
        scan = re.search(r'^SCAN_PATHS="([^"]*)"', script, re.M)
        self.assertIsNotNone(scan)
        self.assertIn("backend", scan.group(1).split())

    def test_guard_fails_on_an_unclassified_field(self):
        # Absent-input case (#1075): the coverage helper must name a field the
        # registry does not.
        exported = dict(reg.EXPORTED["Board"])
        exported.pop("staleness_threshold_days")
        exempt = {f for (m, f) in reg.EXEMPT if m == "Board"}
        self.assertEqual(_unclassified_fields(Board, exported, exempt), {"staleness_threshold_days"})


class BoardSettingsRoundTripTests(_Client):
    """Every carried Board setting survives export -> import -> export (#2973)."""

    def _payload(self):
        return {**copy.deepcopy(BASE_PAYLOAD), **copy.deepcopy(BOARD_SETTINGS)}

    def test_fixture_sets_every_exported_key_to_a_non_default(self):
        # Every model, not just Board: a key left at its default in the
        # fixture round-trips whether or not the importer reads it.
        self.assertEqual(set(BOARD_SETTINGS) | {"name"}, set(reg.EXPORTED["Board"].values()))
        payload = self._payload()
        for name, field_name, path in _exported_paths():
            default = _field_default(name, field_name)
            with self.subTest(model=name, field=field_name, path=path):
                values = _values_at(payload, path)
                self.assertTrue(
                    any(not _is_default(v, default) for v in values),
                    f"{path}: set a non-default value in BASE_PAYLOAD; a default value proves nothing",
                )

    def test_every_non_default_value_survives_the_import(self):
        payload = self._payload()
        exported = self._export(self._import(payload))
        for name, field_name, path in _exported_paths():
            default = _field_default(name, field_name)
            out = {_canon(v) for v in _values_at(exported, path)}
            for value in _values_at(payload, path):
                if _is_default(value, default) or path == "name":
                    continue
                with self.subTest(model=name, field=field_name, value=value):
                    if (name, field_name) in reg.EXPORT_ONLY:
                        # Documented as ignored on import: the import must not
                        # restore it on the file's word.
                        self.assertEqual(out, {_canon(default)}, f"{path}: export-only, the import restored it")
                    else:
                        self.assertIn(_canon(value), out, f"{path}: the import dropped or changed it")

    def test_allowed_priorities_are_deduplicated_in_order(self):
        # Same as the board PATCH (BoardSerializer.validate_allowed_priorities).
        board = self._import({**copy.deepcopy(BASE_PAYLOAD), "allowed_priorities": ["high", "low", "high"]})
        self.assertEqual(board.allowed_priorities, ["high", "low"])
        board = self._import({**copy.deepcopy(BASE_PAYLOAD), "allowed_priorities": ["high", "high"]})
        self.assertEqual(board.allowed_priorities, ["high"])

    def test_import_stores_and_export_returns_every_setting(self):
        board = self._import(self._payload())
        exported = self._export(board)
        for key, value in BOARD_SETTINGS.items():
            with self.subTest(key=key):
                self.assertEqual(exported[key], value)
        self.assertEqual(board.staleness_threshold_days, 21)
        self.assertEqual(board.allowed_priorities, ["high", "urgent"])
        self.assertEqual(board.card_density, "dense")
        self.assertEqual(board.commitment_column_uid, board.columns.get(name="Doing").uid)

    def test_export_import_export_is_stable(self):
        self.maxDiff = None
        first = self._export(self._import(self._payload()))
        second = self._export(self._import(first))
        for export in (first, second):
            export.pop("name")  # an import may suffix the name
            _same_user_provenance_as_recorded(export)
        self.assertEqual(first, second)

    def test_a_file_cannot_set_export_min_role(self):
        board = self._import({**self._payload(), "export_min_role": "admin"})
        self.assertEqual(board.export_min_role, Board._meta.get_field("export_min_role").default)

    def test_absent_keys_keep_the_defaults(self):
        board = self._import(copy.deepcopy(BASE_PAYLOAD))
        for field_name in (
            "staleness_threshold_days", "stale_warning_pct", "allowed_priorities", "enforce_wip_limits",
            "enforce_wip_hard", "card_density", "show_wip_at_limit", "show_row_chip_field_names",
        ):
            with self.subTest(field=field_name):
                self.assertEqual(getattr(board, field_name), Board._meta.get_field(field_name).get_default())

    def test_invalid_values_are_refused(self):
        for key, value in (
            ("staleness_threshold_days", -1), ("staleness_threshold_days", 10**9),
            # A digit string ("7") is accepted: the import follows the column
            # setting's AC-13 parser (#2913).
            ("staleness_threshold_days", True), ("staleness_threshold_days", "abc"),
            ("stale_warning_pct", 101), ("stale_warning_pct", 2.5),
            ("allowed_priorities", "high"), ("allowed_priorities", ["critical"]),
            ("allowed_priorities", [["high"]]), ("allowed_priorities", ["high"] * 101),
            ("card_density", "roomy"), ("card_density", ["dense"]),
            ("enforce_wip_limits", "false"), ("enforce_wip_hard", 1),
            ("show_wip_at_limit", 0), ("show_row_chip_field_names", "yes"),
        ):
            with self.subTest(key=key, value=value):
                cache.clear()
                upload = io.BytesIO(json.dumps({**copy.deepcopy(BASE_PAYLOAD), key: value}).encode())
                upload.name = "board.json"
                resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
                self.assertEqual(resp.status_code, 400, resp.content[:300])
                self.assertIn(key, resp.data["detail"])


class SampleRoundTripTests(_Client):
    """A real, rich 1.3 board (the product roadmap sample: dimensions with plans, blocks, references, relations) round-trips."""

    def test_sample_board_export_import_export_is_stable(self):
        first = self._export(self._import(json.loads(SAMPLE.read_text())))
        second = self._export(self._import(first))
        for export in (first, second):
            export.pop("name")
            # ``relates_to`` is symmetric and stored lower card id first, so
            # its from/to order follows the new ids; the relation is the same.
            export["relations"] = sorted(
                (
                    {**r, "from": min(r["from"], r["to"]), "to": max(r["from"], r["to"])}
                    if r["kind"] == "relates_to" else r
                    for r in export["relations"]
                ),
                key=lambda r: (r["from"], r["kind"], r["to"]),
            )
        self.maxDiff = 5000
        self.assertEqual(first, second)


class SchemaSnapshotTests(_Client):
    """The exported key set only changes on purpose (owner rule, 2026-12-07)."""

    def _current_keys(self):
        board_settings = {**copy.deepcopy(BASE_PAYLOAD), **copy.deepcopy(BOARD_SETTINGS)}
        keys = _key_paths(self._export(self._import(board_settings)))
        keys |= _key_paths(self._export(self._import(json.loads(SAMPLE.read_text()))))
        return keys

    def test_schema_keys_match_the_snapshot(self):
        keys = self._current_keys()
        if os.environ.get("UPDATE_EXPORT_SCHEMA_SNAPSHOT") == "1":
            refusal = _refuse_snapshot_write(json.loads(SNAPSHOT.read_text()), keys, EXPORTER_VERSION)
            if refusal:
                self.fail(refusal)
            SNAPSHOT.write_text(json.dumps(
                {"schema_version": EXPORTER_VERSION, "keys": sorted(keys)}, indent=2,
            ) + "\n")
        snapshot = json.loads(SNAPSHOT.read_text())
        removed = set(snapshot["keys"]) - keys
        added = keys - set(snapshot["keys"])
        if snapshot["schema_version"] == EXPORTER_VERSION:
            self.assertEqual(
                removed, set(),
                "an exported key was removed or renamed: bump schema_version, add a "
                "board_export_v<N>.json fixture, and keep the importer reading the old shape",
            )
        self.assertEqual(
            added, set(),
            "new exported keys: if additive (old importers ignore them, the importer defaults "
            "them), regenerate the snapshot with UPDATE_EXPORT_SCHEMA_SNAPSHOT=1; if a key "
            "changes meaning, bump schema_version",
        )
        self.assertEqual(snapshot["schema_version"], EXPORTER_VERSION)

    def test_regenerating_cannot_accept_a_removed_key(self):
        # A removed key with UPDATE_EXPORT_SCHEMA_SNAPSHOT=1 and the version
        # unchanged still fails; an added key, or a removal with a bump, may
        # be written.
        snapshot = {"schema_version": EXPORTER_VERSION, "keys": ["name", "gone"]}
        self.assertIn("gone", _refuse_snapshot_write(snapshot, {"name"}, EXPORTER_VERSION))
        self.assertIsNone(_refuse_snapshot_write(snapshot, {"name", "gone", "new"}, EXPORTER_VERSION))
        self.assertIsNone(_refuse_snapshot_write(snapshot, {"name"}, EXPORTER_VERSION + 1))

    def test_every_exported_registry_key_is_in_the_export(self):
        keys = set(json.loads(SNAPSHOT.read_text())["keys"])
        for name, exported in reg.EXPORTED.items():
            for field_name, key in exported.items():
                base = _PATH_OVERRIDE.get((name, field_name))
                if base is None:
                    prefix = ENTRY_PATH[name]
                    base = f"{prefix}.{key}" if prefix else key
                with self.subTest(model=name, field=field_name):
                    self.assertTrue(
                        any(k == base or k.startswith(base + ".") or k.startswith(base + "[]") for k in keys),
                        f"{base} is registered as exported but is not in the export",
                    )

    def test_exporter_and_importer_versions_and_fixtures_agree(self):
        self.assertIn('"schema_version": %d,' % EXPORTER_VERSION, IMPORTER.read_text())
        supported = re.search(r"_SUPPORTED_SCHEMA_VERSION = (\d+)", IMPORTER.read_text())
        self.assertEqual(int(supported.group(1)), EXPORTER_VERSION)
        versions = sorted(
            int(m.group(1)) for p in FIXTURES.glob("board_export_v*.json")
            if (m := re.fullmatch(r"board_export_v(\d+)\.json", p.name))
        )
        self.assertEqual(versions, list(range(0, EXPORTER_VERSION + 1)), "one fixture per released version")


class EarlierVersionsImportTests(_Client):
    """Every released schema version stays importable (owner rule, 2026-12-07)."""

    def test_v0_file_without_a_schema_version_imports_with_defaults(self):
        data = json.loads((FIXTURES / "board_export_v0.json").read_text())
        self.assertNotIn("schema_version", data)
        board = self._import(data)
        self.assertEqual(board.columns.count(), 2)
        self.assertEqual(board.cards.count(), 1)
        self.assertEqual(board.staleness_threshold_days, 7)
        self.assertTrue(board.enforce_wip_limits)

    def test_v1_file_imports_with_defaults(self):
        board = self._import(json.loads((FIXTURES / "board_export_v1.json").read_text()))
        self.assertEqual(board.columns.count(), 3)
        self.assertEqual(board.cards.count(), 2)
        self.assertEqual(board.staleness_threshold_days, 7)
        self.assertTrue(board.enforce_wip_limits)

    def test_v2_file_from_120_imports_with_its_settings_and_13_defaults(self):
        data = json.loads((FIXTURES / "board_export_v2.json").read_text())
        board = self._import(data)
        self.assertEqual(board.columns.count(), len(data["columns"]))
        self.assertEqual(board.cards.count(), len(data["cards"]))
        self.assertEqual(board.columns.get(name="Doing").wip_limit, 3)
        # Keys 1.2.0 did not write keep their defaults.
        self.assertEqual(board.staleness_threshold_days, 7)
        self.assertEqual(board.card_density, "comfortable")
        self.assertIsNone(board.time_zone)

    def test_v2_file_from_120_imports_without_file_keys_and_reports_no_files(self):
        # #2897 adds per-card ``references`` and ``attachments`` to schema 2
        # additively; a 1.2.0 file has neither and its summary keeps its shape.
        data = json.loads((FIXTURES / "board_export_v2.json").read_text())
        for card in data["cards"]:
            self.assertNotIn("references", card)
            self.assertNotIn("attachments", card)
        cache.clear()
        upload = io.BytesIO(json.dumps(data).encode())
        upload.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertNotIn("files", resp.data["import_summary"])


class ImportNoticeTests(_Client):
    """A restore says the export restriction was reset (#2973)."""

    def test_import_summary_carries_the_export_restriction_notice(self):
        cache.clear()
        upload = io.BytesIO(json.dumps(copy.deepcopy(BASE_PAYLOAD)).encode())
        upload.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201)
        notices = resp.data["import_summary"]["notices"]
        self.assertEqual(notices, [IMPORT_EXPORT_ROLE_RESET_NOTICE])
        self.assertIn("reset", notices[0])
        self.assertIn("Board settings", notices[0])
        self.assertEqual(resp.data["summary"]["notices"], notices)
        # It is not a warning: nothing was lost from the file.
        self.assertNotIn("warnings", resp.data["import_summary"])
        board = Board.objects.get(pk=resp.data["id"])
        self.assertEqual(board.export_min_role, Board._meta.get_field("export_min_role").get_default())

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

from django.apps import apps
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardPresetId
from boards.tests import export_parity_registry as reg

FIXTURES = Path(__file__).parent / "fixtures"
SNAPSHOT = FIXTURES / "board_export_schema_keys.json"
SAMPLE = Path(__file__).resolve().parents[1] / "sample_boards" / "product_roadmap.json"
IMPORTER = Path(__file__).resolve().parents[1] / "views" / "import_export.py"
EXPORTER_VERSION = 2

# Dicts keyed by a user-chosen name (a field, a choice): their keys are data,
# not schema, so the snapshot records them as "*".
_NAME_KEYED = {
    "custom_field_values", "custom_field_values_changed_at", "choice_colors",
    "choice_resolutions", "dimension_plans",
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
    "weight_limits_restore_enforcement": True,
    "allow_assignee_override": True,
    "card_density": "dense",
    "show_wip_at_limit": True,
    "show_row_chip_field_names": False,
    "lane_details_cap": 12,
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
}

BASE_PAYLOAD = {
    "schema_version": EXPORTER_VERSION,
    "name": "Parity 2973",
    "columns": [
        {"name": "To do", "position": 0},
        {
            "name": "Doing", "position": 1, "wip_limit": 3, "sub_columns": ["Build", "Review"],
            "entry_enforcement": "warn",
            "entry_requirements": [{"field": "Estimate", "field_set": None, "operator": "filled", "operand": None}],
        },
        {"name": "Done", "position": 2, "is_done": True},
    ],
    "swimlanes": [{"name": "Lane", "position": 0}],
    "labels": [{"name": "Risk", "color": "#ef4444"}],
    "custom_fields": [{"name": "Estimate", "field_type": "number", "position": 0}],
    # Sections the product roadmap sample leaves empty, so the snapshot
    # and the registry check see their keys.
    "field_sets": [{
        "name": "Planning", "description": "Plan fields", "position": 0, "default_size": "summary",
        "scope": "swimlanes", "fields": ["Estimate"], "swimlanes": ["Lane"],
    }],
    "computed_values": [{
        "label": "Total estimate", "aggregate": "sum", "field": "Estimate", "card_scope": "label",
        "scope_label": "Risk", "scope_columns": [], "filter_mode": "follow", "placement": "swimlane",
    }],
    "cards": [{
        "title": "One", "column": "Doing", "swimlane": "Lane", "position": 0, "gates_passed": 1,
        "created_at": "2026-11-01T09:00:00+00:00",
        "custom_field_values": {"Estimate": 3},
        "movements": [{
            "from_column": "To do", "to_column": "Doing", "from_swimlane": "Lane", "to_swimlane": "Lane",
            "moved_at": "2026-11-02T09:00:00+00:00", "notes": "", "movement_type": "move",
        }],
        "gate_transitions": [{
            "kind": "pass", "from_index": 0, "to_index": 1, "column": "Doing", "sub_column": "Build",
            "reason": "", "cause": "move", "actor": None, "created_at": "2026-11-03T09:00:00+00:00",
            "imported_from_username": None, "movement_index": 0,
        }],
    }],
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
                    fields - set(exported) - exempt, set(),
                    f"{name}: add each new field to EXPORTED (and the exporter/importer) or EXEMPT with a reason",
                )
                self.assertEqual(set(exported) & exempt, set(), f"{name}: both exported and exempt")
                self.assertEqual((set(exported) | exempt) - fields, set(), f"{name}: stale registry entry")
        for (name, _field) in reg.EXEMPT:
            self.assertIn(name, reg.EXPORTED, f"EXEMPT names {name}, which is not an exported model")

    def test_exemptions_carry_a_category_reason_and_pointer(self):
        entries = list(reg.EXEMPT.items()) + [((m, None), v) for m, v in reg.EXEMPT_MODELS.items()]
        for key, (category, reason) in entries:
            with self.subTest(entry=key):
                self.assertIn(category, reg.CATEGORIES)
                self.assertTrue(reason.strip())
                if category == reg.PENDING:
                    self.assertRegex(reason, r"#\d+", "a pending entry cites the open issue that will carry it")
                if category == reg.EXCLUDED:
                    self.assertRegex(reason, r"#\d+|design: \S+", "an exclusion cites an issue or a design doc")

    def test_guard_fails_on_an_unclassified_field(self):
        # Absent-input case (#1075): a field the registry does not name must
        # make the coverage check fail, not pass.
        exported = dict(reg.EXPORTED["Board"])
        exported.pop("staleness_threshold_days")
        fields = _model_fields(Board) - {"id"}
        exempt = {f for (m, f) in reg.EXEMPT if m == "Board"}
        self.assertEqual(fields - set(exported) - exempt, {"staleness_threshold_days"})


class BoardSettingsRoundTripTests(_Client):
    """Every carried Board setting survives export -> import -> export (#2973)."""

    def _payload(self):
        return {**copy.deepcopy(BASE_PAYLOAD), **copy.deepcopy(BOARD_SETTINGS)}

    def test_fixture_sets_every_exported_board_field_to_a_non_default(self):
        exported = reg.EXPORTED["Board"]
        self.assertEqual(set(BOARD_SETTINGS) | {"name"}, set(exported.values()))
        for field_name, key in exported.items():
            if key == "name":
                continue
            field = Board._meta.get_field(field_name)
            default = field.get_default() if not field.is_relation else None
            with self.subTest(field=field_name):
                self.assertNotEqual(BOARD_SETTINGS[key], default, "a default value proves nothing")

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
        first = self._export(self._import(self._payload()))
        second = self._export(self._import(first))
        for export in (first, second):
            export.pop("name")  # an import may suffix the name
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
            ("staleness_threshold_days", True), ("staleness_threshold_days", "7"),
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
        self.assertEqual(versions, list(range(1, EXPORTER_VERSION + 1)), "one fixture per released version")


class EarlierVersionsImportTests(_Client):
    """Every released schema version stays importable (owner rule, 2026-12-07)."""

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

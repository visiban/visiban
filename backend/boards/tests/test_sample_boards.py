"""Integrity checks for the committed ``backend/boards/sample_boards/*.json`` templates.

The JSON files and ``manifest.json`` live inside the backend package so the
backend image ships them (#1452); the CSVs are repo-only in ``sample-boards/``.
The files are exported from the demo board specs by ``manage.py
export_sample_boards`` (#2774); these tests fail if a re-export (or a hand
edit) reintroduces cards that contradict their column, or extra card-creation
columns — and, since #1447, if a committed file drifts from the specs
(``SampleBoardDriftTests``), or if importing a sample through the real
endpoint loses any of what it carries.
"""

import collections
import hashlib
import io
import json
import re
from pathlib import Path
from unittest import mock

import pytest
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, CardActivity, CardBlock, CardComment, CardDimensionPlan, CardExternalRef, CardMovement,
    CardRelation, CustomFieldDefinition, CustomFieldValue, SwimlaneCustomFieldDefinition,
    SwimlaneCustomFieldValue,
)
from boards.views.import_export import BoardImportThrottle

SAMPLE_DIR = Path(__file__).resolve().parents[1] / "sample_boards"
CSV_DIR = Path(__file__).resolve().parents[3] / "sample-boards"
REPO_ROOT = Path(__file__).resolve().parents[3]
MANIFEST = json.loads((SAMPLE_DIR / "manifest.json").read_text(encoding="utf-8"))
TEMPLATES = sorted(p for p in SAMPLE_DIR.glob("*.json") if p.name != "manifest.json")

# Every CardActivity type the JSON format can carry. Links and files are the
# exception: the format has no attachment or card-link (CardReference, #2890)
# payload until #2897, so a sample entry would describe a file or link the
# imported card does not have.
CARRIED_EVENT_TYPES = {
    e.value for e in CardActivity.EventType
} - {
    CardActivity.EventType.ATTACHMENT_ADDED, CardActivity.EventType.ATTACHMENT_DELETED,
    CardActivity.EventType.ATTACHMENT_CHANGED,
    CardActivity.EventType.REFERENCE_ADDED, CardActivity.EventType.REFERENCE_REMOVED,
    CardActivity.EventType.REFERENCE_CHANGED,
    # Parent/child link events (#1104) record a cross-board parent/child link. A sample is
    # one board, so a link entry would name a card on a board that is not in
    # the file. The board-deleted removals (#2208) are the same: each one
    # records a link to a card on another board that was deleted.
    CardActivity.EventType.PARENT_LINKED, CardActivity.EventType.PARENT_UNLINKED,
    CardActivity.EventType.CHILD_LINKED, CardActivity.EventType.CHILD_UNLINKED,
    CardActivity.EventType.PARENT_REMOVED_BOARD_DELETED,
    CardActivity.EventType.CHILDREN_REMOVED_BOARD_DELETED,
    # Planned-child events (#2371) exist only on a card with a cross-board parent
    # link (Needed is a column of the PARENT's board), and the importer cannot
    # create links, so a sample entry would describe a state the import can't
    # reproduce.
    CardActivity.EventType.PLANNED_RELEASED, CardActivity.EventType.NEEDED_CHANGED,
}

# (title regex, columns the card may legitimately sit in) per template.
STAGE_EXPECTATIONS = {
    "customer_success": [
        (r"-- (Kickoff|Onboarding)", {"Onboarding"}),
        (r"-- Adoption", {"Adoption"}),
        (r"-- Healthy", {"Healthy"}),
        (r"-- Expansion", {"Expansion"}),
        (r"-- Renewal", {"Renewal"}),
        (r"-- Churned", {"Churned"}),
    ],
    "hiring_recruiting": [
        (r"^Phone screen", {"Phone Screen"}),
        (r"^Technical screen", {"Technical Screen"}),
        (r"^Panel interview", {"Interview"}),
        (r"^Reference check", {"Reference Check"}),
        (r"^Offer", {"Offer Extended", "Hired"}),
    ],
}


class SampleBoardIntegrityTests(SimpleTestCase):
    def test_templates_found(self):
        self.assertEqual([p.stem for p in TEMPLATES], sorted(e["id"] for e in MANIFEST))
        self.assertIn("sales_overlay", [p.stem for p in TEMPLATES])

    def test_only_first_column_allows_card_creation(self):
        for path in TEMPLATES:
            data = json.loads(path.read_text(encoding="utf-8"))
            creatable = [c["name"] for c in data["columns"] if c.get("allow_card_creation")]
            self.assertEqual(creatable, [data["columns"][0]["name"]], path.name)

    def test_every_card_references_a_real_column_and_swimlane(self):
        for path in TEMPLATES:
            data = json.loads(path.read_text(encoding="utf-8"))
            cols = {c["name"] for c in data["columns"]}
            lanes = {s["name"] for s in data["swimlanes"]}
            for card in data["cards"]:
                self.assertIn(card["column"], cols, f"{path.name}: {card['title']}")
                self.assertIn(card["swimlane"], lanes, f"{path.name}: {card['title']}")
                self.assertEqual(card["movements"][-1]["to_column"], card["column"], card["title"])

    def test_stage_titles_sit_in_their_stage_column(self):
        for slug, rules in STAGE_EXPECTATIONS.items():
            data = json.loads((SAMPLE_DIR / f"{slug}.json").read_text(encoding="utf-8"))
            for card in data["cards"]:
                for rx, allowed in rules:
                    if re.search(rx, card["title"], re.IGNORECASE):
                        self.assertIn(card["column"], allowed, f"{slug}: {card['title']}")
                        break


def _load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def data_anchor(path):
    """The manifest's ``date_anchor`` for a sample file."""
    return next(e["date_anchor"] for e in MANIFEST if e["file"] == path.name)


class SampleManifestTests(SimpleTestCase):
    """The manifest is what the in-app gallery and the docs are built from (#1452)."""

    def test_manifest_matches_the_files_on_disk(self):
        self.assertEqual(sorted(e["file"] for e in MANIFEST), sorted(p.name for p in TEMPLATES))
        self.assertEqual({p.name for p in SAMPLE_DIR.iterdir()}, {*(p.name for p in TEMPLATES), "manifest.json"})

    def test_entries_are_complete_and_ordered(self):
        keys = {"id", "title", "description", "swimlane_theme", "card_count", "includes",
                "file", "order", "sha256", "schema_version", "date_anchor"}
        for e in MANIFEST:
            self.assertEqual(set(e), keys, e["id"])
            self.assertRegex(e["id"], r"^[a-z0-9_]+$")
            self.assertEqual(e["file"], f"{e['id']}.json")
        orders = [e["order"] for e in MANIFEST]
        self.assertEqual(orders, sorted(set(orders)), "order must be unique and the manifest sorted by it")
        self.assertEqual(len({e["id"] for e in MANIFEST}), len(MANIFEST))

    def test_sha256_matches_the_file_bytes(self):
        for e in MANIFEST:
            digest = hashlib.sha256((SAMPLE_DIR / e["file"]).read_bytes()).hexdigest()
            self.assertEqual(e["sha256"], digest, e["id"])

    def test_derived_fields_match_the_file_contents(self):
        for e in MANIFEST:
            data = _load(SAMPLE_DIR / e["file"])
            cards = data["cards"]
            with self.subTest(e["id"]):
                self.assertEqual(e["card_count"], sum(1 for c in cards if not c.get("archived_at")))
                self.assertEqual(e["schema_version"], data["schema_version"])
                self.assertEqual(e["title"], data["name"])
                self.assertEqual("labels" in e["includes"], any(c["labels"] for c in cards))
                self.assertEqual("checklists" in e["includes"], any(c["checklist"] for c in cards))
                self.assertEqual("comments" in e["includes"], any(c["comments"] for c in cards))
                self.assertEqual("history" in e["includes"], any(len(c["movements"]) > 1 for c in cards))

    def test_import_names_carry_no_template_prefix(self):
        for p in TEMPLATES:
            self.assertFalse(_load(p)["name"].startswith("Template:"), p.name)

    def test_samples_ship_inside_the_backend_build_context(self):
        """Compose, CI and Helm build the backend image with ``backend/`` as context."""
        backend = REPO_ROOT / "backend"
        self.assertTrue(SAMPLE_DIR.is_relative_to(backend))
        ignored = (backend / ".dockerignore").read_text(encoding="utf-8").splitlines()
        self.assertFalse(any(line.strip() in {"sample_boards", "sample_boards/", "*.json"} for line in ignored))


class SampleBoardFeatureCoverageTests(SimpleTestCase):
    """The samples exist to show the product off; these pin what they show."""

    def test_every_template_carries_the_1_2_board_features(self):
        for path in TEMPLATES:
            data = _load(path)
            with self.subTest(path.name):
                self.assertGreaterEqual(len(data["custom_fields"]), 6)
                self.assertGreaterEqual(len(data["swimlane_custom_fields"]), 3)
                self.assertTrue(any(c["wip_limit"] for c in data["columns"]))
                self.assertTrue(any(c.get("archived_at") for c in data["cards"]))
                self.assertTrue(all(cm.get("created_at") for c in data["cards"] for cm in c["comments"]))
                self.assertTrue(any(m["notes"] for c in data["cards"] for m in c["movements"]))
                self.assertTrue(any(f["is_admin_only"] for f in data["swimlane_custom_fields"]))
                for lane in data["swimlanes"]:
                    self.assertTrue(lane["custom_field_values"], lane["name"])
                    self.assertEqual(lane["contact_email"], "", lane["name"])

    def test_every_board_shows_exactly_one_column_over_its_wip_limit(self):
        """Enough to show the over-limit flag, not so many the board reads as broken."""
        for path in TEMPLATES:
            data = _load(path)
            live = collections.Counter(c["column"] for c in data["cards"] if not c.get("archived_at"))
            over = [c["name"] for c in data["columns"] if c["wip_limit"] and live[c["name"]] > c["wip_limit"]]
            self.assertEqual(len(over), 1, (path.name, over))
            self.assertTrue(any(c.get("weight_limit") for c in data["columns"]), path.name)

    def test_every_board_has_an_active_blocker_and_valid_relations(self):
        """#1448: relations by index into ``cards``, at least one open dependency per board."""
        for path in TEMPLATES:
            data = _load(path)
            cards = data["cards"]
            done = {c["name"] for c in data["columns"] if c.get("is_done")}
            with self.subTest(path.name):
                self.assertTrue(data["relations"])
                for rel in data["relations"]:
                    self.assertEqual(list(rel), ["from", "kind", "to"])
                    self.assertIn(rel["kind"], ("blocks", "relates_to"))
                    self.assertNotEqual(rel["from"], rel["to"])
                    for end in (rel["from"], rel["to"]):
                        self.assertFalse(cards[end].get("archived_at"))
                    if rel["kind"] == "relates_to":
                        self.assertLess(rel["from"], rel["to"])

                def active(i):
                    return cards[i]["column"] not in done and not cards[i].get("archived_at")

                self.assertTrue(any(
                    r["kind"] == "blocks" and active(r["from"]) and active(r["to"]) for r in data["relations"]
                ))

    def test_samples_together_use_every_field_type_and_event_type(self):
        field_types, event_types = set(), set()
        for path in TEMPLATES:
            data = _load(path)
            field_types |= {f["field_type"] for f in data["custom_fields"] + data["swimlane_custom_fields"]}
            event_types |= {a["event_type"] for c in data["cards"] for a in c["activities"]}
        self.assertEqual(field_types, {t.value for t in CustomFieldDefinition.FieldType})
        self.assertEqual(event_types, CARRIED_EVENT_TYPES)

    def test_block_history_is_consistent_with_the_block_activities(self):
        """#2061: the samples carry one closed and one open block, and each
        card's `blocks`, `blocked_at` and blocked/unblocked activities agree."""
        closed = opened = 0
        for path in TEMPLATES:
            for card in _load(path)["cards"]:
                acts = [a for a in card["activities"] if a["event_type"] in ("blocked", "unblocked")]
                blocks = card.get("blocks", [])
                self.assertEqual(
                    [a["created_at"] for a in acts if a["event_type"] == "blocked"],
                    [b["blocked_at"] for b in blocks], (path.name, card["title"]),
                )
                self.assertEqual(
                    [a["created_at"] for a in acts if a["event_type"] == "unblocked"],
                    [b["unblocked_at"] for b in blocks if b["unblocked_at"]], (path.name, card["title"]),
                )
                open_blocks = [b for b in blocks if not b["unblocked_at"]]
                for b in blocks:
                    if b["unblocked_at"]:
                        self.assertLess(b["blocked_at"], b["unblocked_at"], card["title"])
                if open_blocks:
                    self.assertEqual(open_blocks[0]["reason"], card["blocked_reason"], card["title"])
                    # The importer opens the CardBlock from the card's own blocked_at.
                    self.assertEqual(open_blocks[0]["blocked_at"], card["blocked_at"], card["title"])
                    blocked_acts = [a["created_at"] for a in acts if a["event_type"] == "blocked"]
                    self.assertEqual(blocked_acts[-1], card["blocked_at"], card["title"])
                self.assertEqual(bool(card.get("blocked_at")), bool(open_blocks), card["title"])
                self.assertLessEqual(len(open_blocks), 1)
                closed += len(blocks) - len(open_blocks)
                opened += len(open_blocks)
        self.assertGreaterEqual(closed, 1)
        self.assertGreaterEqual(opened, 1)

    def test_newest_event_is_a_day_before_the_anchor(self):
        """An import moves the anchor (noon) to noon on the import day. With
        every event at least a day before it, an import at any hour dates
        nothing in the future (#1889)."""
        import datetime

        for path in TEMPLATES:
            data = _load(path)
            anchor = datetime.datetime.fromisoformat(f"{data_anchor(path)}T12:00:00+00:00")
            stamps = [
                datetime.datetime.fromisoformat(ts)
                for c in data["cards"]
                for ts in [c.get("created_at"), c.get("archived_at"), c.get("blocked_at")]
                + [t for b in c.get("blocks", []) for t in (b["blocked_at"], b["unblocked_at"])]
                + [m["moved_at"] for m in c["movements"]]
                + [a["created_at"] for a in c["activities"]]
                + [cm["created_at"] for cm in c["comments"]]
                if ts
            ]
            self.assertLessEqual(max(stamps), anchor - datetime.timedelta(days=1), path.name)

    def test_sales_overlay_uses_every_card_field_type_and_fifteen_row_fields(self):
        data = _load(SAMPLE_DIR / "sales_overlay.json")
        self.assertEqual(
            {f["field_type"] for f in data["custom_fields"]},
            {t.value for t in CustomFieldDefinition.FieldType},
        )
        lane_fields = data["swimlane_custom_fields"]
        # 15 was the per-board maximum until #2438 raised it to 30; the board stays at 15.
        self.assertEqual(len(lane_fields), 15)
        self.assertLessEqual(len(lane_fields), SwimlaneCustomFieldDefinition.MAX_PER_BOARD)
        self.assertEqual(
            sum(f["show_on_row"] for f in lane_fields), SwimlaneCustomFieldDefinition.MAX_PINNED_PER_BOARD,
        )
        # AD first (#1416); Coverage second so it survives the Comfortable 3-chip row cap (#1417).
        self.assertEqual([f["name"] for f in lane_fields][:3], ["AD", "Coverage", "AE"])
        coverage = {s["name"]: s["custom_field_values"]["Coverage"] for s in data["swimlanes"]}
        self.assertEqual(collections.Counter(coverage.values()), {"Full": 8, "Partial": 1, "Gap": 1})

    def test_sales_overlay_org_shape(self):
        """Each AE reports to one AD, and each overlay AE always pairs with the same overlay SA."""
        lanes = [s["custom_field_values"] for s in _load(SAMPLE_DIR / "sales_overlay.json")["swimlanes"]]
        ad_of = collections.defaultdict(set)
        osa_of = collections.defaultdict(set)
        svc_of = collections.defaultdict(set)
        for v in lanes:
            ad_of[v["AE"]].add(v["AD"])
            svc_of[v["AD"]].add(v["SVC"])
            if v["OAE"] != "Unassigned":
                osa_of[v["OAE"]].add(v["OSA"])
        self.assertTrue(all(len(ads) == 1 for ads in ad_of.values()), ad_of)
        self.assertTrue(all(len(osas) == 1 for osas in osa_of.values()), osa_of)
        self.assertTrue(all(len(svcs) == 1 for svcs in svc_of.values()), svc_of)


class SampleBoardImportTests(TestCase):
    """Import every sample through the real endpoint and count what landed.

    The counts compare against the file, so a value the API refuses, a field
    the importer stops restoring, or a doubled history entry fails here
    rather than as a quietly thinner demo board.
    """

    def setUp(self):
        # Eleven imports in one test would trip the 10/hour import throttle.
        patcher = mock.patch.object(BoardImportThrottle, "allow_request", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = APIClient()
        self.user = User.objects.create_user(username="importer", password="pass")
        for i in range(1, 6):
            User.objects.create_user(username=f"demo{i}", password="pass")
        self.client.force_authenticate(self.user)

    def _import(self, path, options=None):
        f = io.BytesIO(path.read_bytes())
        f.name = path.name
        payload = {"file": f}
        if options is not None:
            payload["options"] = json.dumps(options)
        resp = self.client.post("/api/v1/boards/import/", payload, format="multipart")
        self.assertEqual(resp.status_code, 201, (path.name, getattr(resp, "data", None)))
        return Board.objects.get(pk=resp.data["id"])

    @pytest.mark.slow
    def test_every_sample_imports_without_losing_anything(self):
        for path in TEMPLATES:
            data = _load(path)
            with self.subTest(path.name):
                board = self._import(path)
                cards = data["cards"]
                self.assertEqual(
                    CustomFieldDefinition.objects.filter(board=board).count(), len(data["custom_fields"]),
                )
                self.assertEqual(
                    SwimlaneCustomFieldDefinition.objects.filter(board=board).count(),
                    len(data["swimlane_custom_fields"]),
                )
                self.assertEqual(
                    CustomFieldValue.objects.filter(card__board=board).count(),
                    sum(len(c["custom_field_values"]) for c in cards),
                )
                self.assertEqual(
                    SwimlaneCustomFieldValue.objects.filter(swimlane__board=board).count(),
                    sum(len(s["custom_field_values"]) for s in data["swimlanes"]),
                )
                self.assertEqual(
                    CardDimensionPlan.objects.filter(card__board=board).count(),
                    sum(len(c.get("dimension_plans", {})) for c in cards),
                )
                self.assertEqual(
                    CardExternalRef.objects.filter(card__board=board).count(),
                    sum(1 for c in cards if c.get("external_ref")),
                )
                self.assertEqual(
                    CardComment.objects.filter(card__board=board).count(),
                    sum(len(c["comments"]) for c in cards),
                )
                self.assertEqual(
                    CardMovement.objects.filter(card__board=board).count(),
                    sum(len(c["movements"]) for c in cards),
                )
                self.assertEqual(
                    board.cards.filter(archived_at__isnull=False).count(),
                    sum(1 for c in cards if c.get("archived_at")),
                )
                self.assertEqual(
                    CardBlock.objects.filter(board=board).count(), sum(len(c.get("blocks", [])) for c in cards),
                )
                self.assertEqual(
                    board.cards.filter(blocked_at__isnull=False).count(),
                    sum(1 for c in cards if c.get("blocked_at")),
                )
                # Relations (#1448): none dropped, each between the same cards.
                titles = [c["title"] for c in cards]
                self.assertEqual(
                    sorted(
                        (r.from_card.title, r.relation_type, r.to_card.title)
                        for r in CardRelation.objects.filter(from_card__board=board).select_related(
                            "from_card", "to_card",
                        )
                    ),
                    sorted((titles[r["from"]], r["kind"], titles[r["to"]]) for r in data["relations"]),
                )
                # Exactly the file's history: no synthetic label / checklist /
                # weight entries stacked on top of the recorded ones.
                self.assertEqual(
                    CardActivity.objects.filter(card__board=board).count(),
                    sum(len(c["activities"]) for c in cards),
                )

    def test_imported_blocks_keep_the_sample_name_beside_the_importer(self):
        path = SAMPLE_DIR / "simple_kanban.json"
        board = self._import(path)
        # The three hand-placed blocks (#2061); the #2759 history cards carry more.
        names = sorted(
            b["blocked_by"] for c in _load(path)["cards"] for b in c.get("blocks", [])
            if " -- finished item " not in c["title"]
        )
        self.assertEqual(len(names), 3)
        self.assertEqual(
            sorted(CardBlock.objects.filter(board=board).exclude(card_title__contains=" -- finished item ")
                   .values_list("imported_from_username", flat=True)),
            names,
        )

    def test_imported_values_are_stored_as_written(self):
        path = SAMPLE_DIR / "sales_overlay.json"
        data = _load(path)
        # Unshifted, so date-typed values compare with the file (#1949: the
        # file's own date_anchor shifts an import that sends no options).
        board = self._import(path, {"shift_dates": False})
        lane = data["swimlanes"][0]
        stored = {
            v.field_definition.name: v.value
            for v in SwimlaneCustomFieldValue.objects.filter(
                swimlane__board=board, swimlane__name=lane["name"],
            ).select_related("field_definition")
        }
        self.assertEqual(stored, lane["custom_field_values"])
        card = data["cards"][0]
        stored = {
            v.field_definition.name: v.value
            for v in CustomFieldValue.objects.filter(
                card__board=board, card__title=card["title"],
            ).select_related("field_definition")
        }
        self.assertEqual(stored, card["custom_field_values"])


class SampleBoardHistoryTests(TestCase):
    """#1889: every sample card's history accounts for its state once imported.

    Imported the way the gallery and the hosted demo import them (dates
    shifted from the manifest's ``date_anchor`` to today), by a user who
    shares a board with the samples' cast, so each assignee resolves to an
    account, as on the demo. History rows are credited to the importer with
    the file's names kept as provenance, which the reconciler is told
    (``imported=True``).
    """

    def setUp(self):
        patcher = mock.patch.object(BoardImportThrottle, "allow_request", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User.objects.create_user(username="importer", password="pass")
        cast = Board.objects.create(name="Team", owner=self.user)
        cast.memberships.create(user=self.user, role="admin")
        for i in range(1, 6):
            cast.memberships.create(user=User.objects.create_user(username=f"demo{i}", password="pass"), role="member")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @pytest.mark.slow
    def test_every_sample_card_is_fully_explained_by_its_history(self):
        from boards.tests.history_reconciliation import board_history_problems

        for entry in MANIFEST:
            with self.subTest(entry["id"]):
                f = io.BytesIO((SAMPLE_DIR / entry["file"]).read_bytes())
                f.name = entry["file"]
                resp = self.client.post(
                    "/api/v1/boards/import/",
                    {"file": f, "options": json.dumps({"shift_dates_from": entry["date_anchor"]})},
                    format="multipart",
                )
                self.assertEqual(resp.status_code, 201, getattr(resp, "data", None))
                board = Board.objects.get(pk=resp.data["id"])
                self.assertEqual(board_history_problems(board, imported=True), {})

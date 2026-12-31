"""#2978: six samples are recipes, a board set up for one job, and say what they use and leave out."""

import io
import json
import re
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from boards.management.commands import _sample_export as sample_export
from boards.management.commands._demo_site_data import BOARDS
from boards.models import Board, Card
from boards.services import sample_boards
from boards.views.import_export import BoardImportThrottle

User = get_user_model()
LIST_URL = "/api/v1/boards/samples/"

#: Recipe sample -> its job, in gallery order.
RECIPES = {
    "software_development": "Engineering flow",
    "sales_pipeline": "Sales pipeline",
    "legal_compliance": "Compliance review",
    "product_launch": "Release readiness",
    "customer_implementation": "Customer onboarding",
    "deal_desk": "Procurement and work intake",
}


def _sample(sample_id):
    return json.loads(sample_boards.get_sample(sample_id)[1])


def _column(data, name):
    return next(c for c in data["columns"] if c["name"] == name)


def _on_board(data):
    return [c for c in data["cards"] if not c["archived_at"]]


class RecipeListTests(TestCase):
    def test_the_list_carries_each_recipe_and_null_for_every_other_sample(self):
        client = APIClient()
        client.force_authenticate(User.objects.create_user(username="gallery", password="pass"))
        listed = client.get(LIST_URL).json()
        self.assertTrue(all("recipe" in s for s in listed))
        self.assertEqual([(s["id"], s["recipe"]["job"]) for s in listed if s["recipe"]], list(RECIPES.items()))
        for sample in listed:
            if sample["recipe"] is None:
                continue
            with self.subTest(sample["id"]):
                self.assertEqual(set(sample["recipe"]), {"job", "uses", "leaves_out"})
                for part in ("uses", "leaves_out"):
                    self.assertGreaterEqual(len(sample["recipe"][part]), 2)
                    for line in sample["recipe"][part]:
                        self.assertTrue(line and line == line.strip() and not line.endswith("."), line)


class RecipeSpecTests(SimpleTestCase):
    def test_a_recipe_with_a_part_missing_empty_or_unknown_fails_the_export(self):
        full = {"job": "J", "uses": ["a"], "leaves_out": ["b"]}
        gallery = {"id": "x", "order": 1, "title": "X", "summary": "s", "swimlane_theme": "t", "highlights": "h"}

        def specs(recipe):
            return [{"name": "X", "gallery": {**gallery, "recipe": recipe}}]

        self.assertEqual(len(sample_export.gallery_specs(specs(full))), 1)
        for bad in ({}, {"job": "J", "uses": ["a"]}, {**full, "uses": []}, {**full, "job": ""}, {**full, "note": "n"}):
            with self.subTest(bad), self.assertRaisesMessage(ValueError, "a recipe needs"):
                sample_export.gallery_specs(specs(bad))

    def test_the_committed_manifest_holds_the_recipes_of_the_specs(self):
        specs = {b["gallery"]["id"]: b["gallery"].get("recipe") for b in BOARDS}
        self.assertEqual({s["id"]: s["recipe"] for s in sample_boards.list_samples()}, specs)

    @pytest.mark.repo_files
    def test_every_recipe_has_a_section_in_the_docs(self):
        page = sample_export.DOCS_PAGE.read_text(encoding="utf-8")
        recipes = page[page.index("## Recipes"):]
        recipes = recipes[:recipes.index("\n## ", 1)]
        titles = {s["id"]: s["title"] for s in sample_boards.list_samples()}
        for sample_id, job in RECIPES.items():
            section = re.search(rf"^### {re.escape(job)}\n(.*?)(?=^### |\Z)", recipes, re.M | re.S)
            self.assertIsNotNone(section, job)
            self.assertIn(titles[sample_id], section[1])


class RecipesShowWhatTheySayTests(SimpleTestCase):
    """What ``uses`` promises is on the board (the committed file)."""

    def test_sales_pipeline(self):
        column = _column(_sample("sales_pipeline"), "Negotiation")
        self.assertEqual(column["entry_enforcement"], "block")
        self.assertEqual({r["field"] for r in column["entry_requirements"]}, {"Deal value", "Expected close"})
        self.assertEqual(column["tracks"], ["Security questionnaire"])
        self.assertEqual(sample_boards.get_entry("sales_pipeline")["bundle"]["child"], "deal_desk")

    def test_customer_onboarding(self):
        data = _sample("customer_implementation")
        self.assertEqual(
            {c["name"]: c["tracks"] for c in data["columns"] if c["tracks"]},
            {"Kickoff": ["Scope agreed"], "Build": ["Data received"], "UAT": ["Customer sign-off"]},
        )
        fields = {"Delivery lead", "Customer contact", "Contract signed"}
        self.assertEqual({f["name"] for f in data["swimlane_custom_fields"]}, fields)
        for lane in data["swimlanes"]:
            self.assertEqual(set(lane["custom_field_values"]), fields, lane["name"])
        self.assertIsNone(sample_boards.get_entry("customer_implementation")["bundle"])

    def test_release_readiness_has_a_check_per_sign_off_and_ships_nothing_with_one_open(self):
        data = _sample("product_launch")
        checks = _column(data, "Sign-offs")["tracks"]
        self.assertEqual(checks, ["QA sign-off", "Security sign-off", "Docs sign-off", "Support sign-off"])
        ready = _column(data, "Ready to ship")
        self.assertEqual(ready["entry_enforcement"], "block")
        self.assertEqual([(r["field"], r["operator"]) for r in ready["entry_requirements"]], [(c, "satisfied") for c in checks])
        for card in _on_board(data):
            if card["column"] in ("Ready to ship", "Launched"):
                self.assertNotIn("Waiting", card["custom_field_values"].values(), card["title"])
        self.assertEqual(sample_boards.get_entry("product_launch")["bundle"]["child"], "software_development")

    def test_an_open_sign_off_agrees_with_the_engineering_work_the_release_waits_for(self):
        """QA waits for the load test and security for the threat model, so neither child card is done."""
        launch = {c["title"]: c for c in _on_board(_sample("product_launch"))}
        work = {c["title"]: c for c in _on_board(_sample("software_development"))}
        for release, check, child in (
            ("Live boards for 500 people", "QA sign-off", "Load test the card move endpoint at 500 concurrent users"),
            ("Share a board by link", "Security sign-off", "Threat model for the new sharing feature"),
        ):
            self.assertEqual(launch[release]["custom_field_values"][check], "Waiting")
            self.assertNotEqual(work[child]["column"], "Done")

    def test_work_intake_stays_minimal(self):
        data = _sample("deal_desk")
        self.assertEqual(len(data["columns"]), 4)
        self.assertEqual([t for c in data["columns"] for t in c["tracks"]], ["Finance approval"])
        self.assertTrue(any(c["checklist"] for c in _on_board(data)))
        self.assertFalse(data["field_sets"])
        self.assertFalse([c for c in data["columns"] if c["entry_requirements"] or c["sub_columns"]])

    def test_compliance_review_enforces_the_document_and_shows_its_overrides(self):
        data = _sample("legal_compliance")
        approved = _column(data, "Approved")
        self.assertEqual(approved["entry_enforcement"], "block")
        self.assertEqual([(r["field"], r["operator"]) for r in approved["entry_requirements"]], [("Document", "filled")])
        for card in _on_board(data):
            if "Approved" in {m["to_column"] for m in card["movements"]}:
                self.assertTrue(card["custom_field_values"].get("Document"), card["title"])
        # The override record stays on the demo; the history entry with its reason is in the file.
        rows = [
            (card, a) for card in _on_board(data) for a in card["activities"] if a["event_type"] == "override_used"
        ]
        self.assertEqual(len(rows), 2)
        for card, row in rows:
            self.assertEqual((card["column"], row["column_name"]), ("Under Review", "Under Review"))
            self.assertTrue(row["item_text"])

    def test_engineering_flow(self):
        data = _sample("software_development")
        self.assertEqual(
            [s if isinstance(s, str) else s["name"] for s in _column(data, "In Review")["sub_columns"]],
            ["Code review", "Changes requested", "Approved to merge"],
        )
        self.assertTrue(_column(data, "In Progress")["wip_limit"] and _column(data, "In Review")["wip_limit"])
        self.assertEqual(_column(data, "Testing")["entry_enforcement"], "block")


class _RecipeImportCase(TestCase):
    def setUp(self):
        patcher = mock.patch.object(BoardImportThrottle, "allow_request", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _import(self, sample_id):
        # As the gallery does: fetch the file, then post it to the ordinary import.
        file = io.BytesIO(self.client.get(f"{LIST_URL}{sample_id}/").content)
        file.name = f"{sample_id}.json"
        resp = self.client.post(
            "/api/v1/boards/import/", {"file": file, "options": json.dumps({"shift_dates": False})}, format="multipart",
        )
        self.assertEqual(resp.status_code, 201, getattr(resp, "data", None))
        return Board.objects.get(pk=resp.json()["id"])

    #: What each part of an export says about the setup; the rest is who did it and when, which an import credits
    #: to the person importing.
    BOARD_KEYS = ("columns", "labels", "custom_fields", "field_sets", "swimlane_custom_fields", "health_status",
                  "health_status_note", "cards_can_have_children")
    CARD_KEYS = ("title", "description", "column", "swimlane", "priority", "labels", "due_date", "weight", "gates_passed",
                 "custom_field_values", "blocked_reason")

    def _setup(self, data):
        lanes = [{k: s[k] for k in ("name", "color", "notes", "wip_limit", "custom_field_values")} for s in data["swimlanes"]]
        cards = [
            {**{k: c[k] for k in self.CARD_KEYS}, "checklist": [(i["text"], i["is_checked"]) for i in c["checklist"]],
             "comments": len(c["comments"]), "moves": [m["to_column"] for m in c["movements"]]}
            for c in data["cards"]
        ]
        # By title: an export may list the cards in another order. ``relates_to`` has no direction.
        titles = [c["title"] for c in data["cards"]]
        relations = sorted(
            (r["kind"], *(ends if r["kind"] == "blocks" else sorted(ends)))
            for r in data["relations"] for ends in [(titles[r["from"]], titles[r["to"]])]
        )
        return {**{k: data[k] for k in self.BOARD_KEYS}, "swimlanes": lanes, "cards": cards, "relations": relations}

    def _check_round_trip(self, sample_id):
        board = self._import(sample_id)
        resp = self.client.get(f"/api/v1/boards/{board.pk}/export/", {"format": "json"})
        self.assertEqual(resp.status_code, 200)
        body = b"".join(resp.streaming_content) if getattr(resp, "streaming", False) else resp.content
        before, after = self._setup(_sample(sample_id)), self._setup(json.loads(body))
        for key, value in before.items():
            with self.subTest(sample_id, key=key):
                if key == "cards":
                    by_title = {c["title"]: c for c in after[key]}
                    self.assertEqual(len(after[key]), len(value))
                    for card in value:
                        self.assertEqual(by_title[card["title"]], card)
                else:
                    self.assertEqual(after[key], value)


class RecipeRoundTripTests(_RecipeImportCase):
    """Import a recipe, export the board, and the setup is the one in the file."""

    def test_the_smallest_recipe_round_trips(self):
        self._check_round_trip("deal_desk")

    @pytest.mark.slow
    def test_every_recipe_round_trips(self):
        for sample_id in RECIPES:
            self._check_round_trip(sample_id)

    def test_an_imported_release_board_refuses_a_release_with_an_open_sign_off(self):
        board = self._import("product_launch")
        ready = board.columns.get(name="Ready to ship")

        def move(title):
            card = Card.objects.get(board=board, title=title)
            resp = self.client.post(
                f"/api/v1/boards/{board.pk}/cards/{card.pk}/move/",
                {"column_id": ready.pk, "swimlane_id": card.swimlane_id, "position": 0}, format="json",
            )
            card.refresh_from_db()
            return resp.status_code, card.column.name

        self.assertEqual(move("Share a board by link"), (409, "Sign-offs"))
        self.assertEqual(move("Card updates in team chat channels"), (200, "Ready to ship"))

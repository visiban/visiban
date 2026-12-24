"""#3507: the demo site's boards and the import dialog's sample boards are one list.

The fast classes read the board specs and the committed sample files (which
``SampleBoardDriftTests`` holds to the specs). The slow ones seed the demo site
and export the samples for real.
"""

import collections
import datetime
import json
import re
from io import StringIO
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.core.management import CommandError, call_command
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from boards.management.commands import _demo_site_connected as connected
from boards.management.commands import _sample_export as sample_export
from boards.management.commands._analytics_history import HISTORY_TITLE_MARK
from boards.management.commands._demo_site_data import BOARDS
from boards.management.commands._demo_site_structure import NA, OK, OPEN, STRUCTURE, Pick, apply_structure
from boards.management.commands.seed_demo_data import Command as SeedCommand
from boards.models import (
    Board, Card, CardMovement, CardParentLink, Column, ColumnEntryRequirement, CustomFieldDefinition, Swimlane,
)

MANIFEST = json.loads((sample_export.SAMPLE_DIR / sample_export.MANIFEST_NAME).read_text(encoding="utf-8"))
ID_BY_NAME = {spec["name"]: spec["gallery"]["id"] for spec in BOARDS}
SPECS = {spec["name"]: spec for spec in BOARDS}

#: The one board that stays plain on purpose (owner decision on #3507).
PLAIN = "Simple Kanban"

#: Ids are a public API contract: the import endpoint takes them.
FIRST_TWELVE_IDS = (
    "software_development", "sales_overlay", "simple_kanban", "sales_pipeline", "product_roadmap", "customer_support",
    "customer_success", "project_delivery", "content_production", "hiring_recruiting", "infra_devops", "legal_compliance",
)

_DEMO_SETTINGS = {
    "DEBUG": True, "DEMO_MODE": True, "DEMO_LOGIN_USERNAME": "visitor", "DEMO_LOGIN_PASSWORD": "test-visitor-pw-1",
    "DEMO_ADMIN_PASSWORD": "test-admin-pw-1", "DEMO_MEMBER_PASSWORD": "test-member-pw-1",
}


def _sample(name):
    return json.loads((sample_export.SAMPLE_DIR / f"{ID_BY_NAME[name]}.json").read_text(encoding="utf-8"))


def _active(data):
    return [c for c in data["cards"] if not c["archived_at"]]


class OneListOfBoardsTests(SimpleTestCase):
    def test_every_demo_board_is_a_sample_of_the_same_name(self):
        for spec in BOARDS:
            self.assertIn("gallery", spec, spec["name"])
            self.assertEqual(spec["gallery"]["title"], spec["name"])
        names = [spec["name"] for spec in BOARDS]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(sorted(e["title"] for e in MANIFEST), sorted(names))
        self.assertEqual(len(MANIFEST), 22)
        for entry in MANIFEST:
            self.assertEqual(ID_BY_NAME[entry["title"]], entry["id"])

    def test_the_first_twelve_ids_still_resolve_and_the_new_ones_follow_them(self):
        from boards.services import sample_boards

        for sample_id in FIRST_TWELVE_IDS:
            self.assertIsNotNone(sample_boards.get_entry(sample_id), sample_id)
        self.assertEqual([e["order"] for e in MANIFEST], list(range(1, 23)))
        self.assertEqual({e["id"] for e in MANIFEST[:12]}, set(FIRST_TWELVE_IDS))


class StructureOnEverySampleTests(SimpleTestCase):
    """Every sample but Simple Kanban shows the 1.3 structure, and it agrees with the cards."""

    def test_sub_columns_a_check_field_sets_and_health(self):
        for name in SPECS:
            data = _sample(name)
            with self.subTest(name):
                split = [c for c in data["columns"] if c["sub_columns"]]
                checks = [t for c in data["columns"] for t in c["tracks"]]
                if name == PLAIN:
                    self.assertEqual((split, checks, data["field_sets"], data["health_status"]), ([], [], [], None))
                    continue
                self.assertTrue(split)
                self.assertTrue(all(2 <= len(c["sub_columns"]) <= 4 for c in split))
                self.assertTrue(checks)
                self.assertGreaterEqual(len(data["field_sets"]), 2)
                self.assertTrue(data["health_status"])
                self.assertTrue(data["health_status_note"])
                fields = {f["name"] for f in data["custom_fields"]}
                grouped = [f for s in data["field_sets"] for f in s["fields"]]
                self.assertEqual(len(grouped), len(set(grouped)))
                self.assertLessEqual(set(grouped), fields)

    def test_every_sub_column_holds_a_card(self):
        for name in SPECS:
            data = _sample(name)
            held = collections.Counter((c["column"], c["gates_passed"]) for c in _active(data))
            for column in data["columns"]:
                for i, sub in enumerate(column["sub_columns"]):
                    self.assertTrue(held[(column["name"], i)], f"{name} / {column['name']} / {sub}")

    def test_each_check_shows_more_than_one_state_on_its_stage(self):
        for name in STRUCTURE:
            data = _sample(name)
            resolutions = {f["name"]: f["choice_resolutions"] for f in data["custom_fields"] if f["is_dimension"]}
            for column in data["columns"]:
                for check in column["tracks"]:
                    states = collections.Counter(
                        resolutions[check][c["custom_field_values"][check]]
                        for c in _active(data) if c["column"] == column["name"]
                    )
                    with self.subTest(name, check=check):
                        self.assertIn("open", states)
                        # Cutover of Rollout Waves holds two cards; every other stage shows all three.
                        self.assertEqual(len(states), 2 if name == "Rollout Waves" else 3)

    def test_a_check_agrees_with_where_the_card_is(self):
        """Nothing before the stage has an answer yet, and nothing past it is still waiting for one."""
        for name, structure in STRUCTURE.items():
            data = _sample(name)
            position = {c["name"]: c["position"] for c in data["columns"]}
            for check in structure["checks"]:
                resolutions = next(f["choice_resolutions"] for f in data["custom_fields"] if f["name"] == check["name"])
                stage = position[check["column"]]
                last_sub = {c["name"]: len(c["sub_columns"]) - 1 for c in data["columns"] if c["sub_columns"]}
                for card in _active(data):
                    value = card["custom_field_values"].get(check["name"])
                    where = f"{name} / {card['column']} / {card['title']}"
                    if position[card["column"]] < stage and not check.get("existing"):
                        self.assertIsNone(value, where)
                    if position[card["column"]] > stage:
                        self.assertNotEqual(resolutions.get(value), "open", where)
                    if card["column"] == check["column"] and resolutions[value] == "open" and card["column"] in last_sub:
                        self.assertLess(card["gates_passed"], last_sub[card["column"]], where)

    def test_checks_agree_with_the_fields_they_depend_on(self):
        def values(name, column):
            return [(c["title"], c["custom_field_values"]) for c in _active(_sample(name)) if c["column"] == column]

        for title, v in values("Team Board", "Review"):
            self.assertEqual(v["Design sign-off"] == "Not needed", v.get("Needs design") != "true", title)
        for title, v in values("Infrastructure & DevOps", "Change Window"):
            self.assertEqual(v["Change approval"] == "Standard change", v["Requires downtime"] == "false", title)
        for title, v in values("Project Delivery", "Milestone Review"):
            self.assertEqual(v["Budget approval"] == "Not needed", not v.get("Budget"), title)
        for title, v in values("Customer Success", "Renewal"):
            self.assertEqual(v["Executive review"] == "Requested", float(v["Health score"]) < 30, title)

    def test_health_notes_state_facts_about_the_cards(self):
        today = sample_export.SAMPLE_DATE_ANCHOR.date().isoformat()

        def facts(name, column, over=True):
            data = _sample(name)
            cards = [c for c in _active(data) if c["column"] == column]
            limit = next(c["wip_limit"] for c in data["columns"] if c["name"] == column)
            if over:
                self.assertGreater(len(cards), limit, name)
            return data["health_status_note"], cards, limit

        def waiting(name, column, check, value):
            return sum(c["custom_field_values"].get(check) == value for c in _active(_sample(name)) if c["column"] == column)

        for name, column, check_column, check, value, words, n in (
            ("Software Development", "In Progress", "In Review", "Security review", "In review", "three changes in review", 3),
            ("Legal & Compliance", "Under Review", "Under Review", "Privacy review", "In review", "three matters", 3),
            ("Team Board", "Doing", "Review", "Design sign-off", "Pending", "two items in review", 2),
            ("Sales Pipeline", "Negotiation", "Negotiation", "Security questionnaire", "In progress", "three security", 3),
            ("Customer Support", "Escalated", "Escalated", "Customer updated", "Due", "four customers", 4),
            ("Customer Success", "Renewal", "Renewal", "Executive review", "Requested", "four renewals score below 30", 4),
            ("Content Production", "Internal Review", "Final Approval", "Legal check", "With legal", "three pieces", 3),
            ("Infrastructure & DevOps", "Change Window", "Change Window", "Change approval", "Awaiting approval", "three changes", 3),
        ):
            with self.subTest(name):
                note, _cards, _limit = facts(name, column)
                self.assertIn(column, note)
                self.assertIn(words, note)
                self.assertEqual(waiting(name, check_column, check, value), n)

        # Four different customers, not four tickets of one.
        due = [c["swimlane"] for c in _active(_sample("Customer Support")) if c["custom_field_values"].get("Customer updated") == "Due"]
        self.assertEqual(len(set(due)), 4)

        note, cards, _limit = facts("Project Delivery", "Execution")
        self.assertIn("fourteen of its cards are past due", note)
        self.assertEqual(sum(1 for c in cards if c["due_date"] and c["due_date"] < today), 14)

        note, cards, _limit = facts("Hiring & Recruiting", "Interview")
        self.assertIn("most panels still wait on scorecards", note)
        panel = [c["custom_field_values"]["Scorecards"] for c in cards if c["title"].startswith("Panel")]
        self.assertGreater(panel.count("Waiting"), len(panel) / 2)

        note, cards, limit = facts("Product Roadmap", "Beta")
        self.assertIn("Beta is one over its limit", note)
        self.assertEqual(len(cards), limit + 1)
        self.assertIn("Twelve features are in build", note)
        self.assertEqual(sum(c["column"] == "In Build" for c in _active(_sample("Product Roadmap"))), 12)

        _note, cards, limit = facts("Content Production", "Internal Review")
        self.assertEqual(len(cards), limit + 1)

    def test_lane_health_notes_state_facts_about_the_lane(self):
        # Lane health history is not exported, so the notes are read from the structure.
        anchor = sample_export.SAMPLE_DATE_ANCHOR
        words = {"Four": 4, "Five": 5, "Six": 6}
        checked = 0
        for name, structure in STRUCTURE.items():
            data = _sample(name)
            done = {c["name"] for c in data["columns"] if c["is_done"]}
            lanes = {s["name"] for s in data["swimlanes"]}
            for lane, rows in structure.get("lane_health", {}).items():
                self.assertIn(lane, lanes)
                note = rows[-1][3] or ""
                cards = [c for c in _active(data) if c["swimlane"] == lane and c["column"] not in done]
                with self.subTest(name, lane=lane):
                    past_due = re.match(r"(\w+) open items are past due", note)
                    if past_due:
                        checked += 1
                        n = sum(1 for c in cards if c["due_date"] and c["due_date"] < anchor.date().isoformat())
                        self.assertEqual(n, words[past_due[1]])
                    urgent = re.search(r"four are urgent|Six open tickets are urgent", note)
                    if urgent:
                        checked += 1
                        self.assertEqual(sum(c["priority"] == "urgent" for c in cards), 4 if "four" in urgent[0] else 6)
                    if "waited more than two weeks" in note:
                        checked += 1
                        for c in cards:
                            last = datetime.datetime.fromisoformat(c["movements"][-1]["moved_at"])
                            self.assertLessEqual((anchor - last).days, 14, c["title"])
        self.assertGreaterEqual(checked, 7)

    def test_structure_wording_names_no_retired_or_commercial_term(self):
        for name, structure in STRUCTURE.items():
            words = json.dumps({
                k: v for k, v in structure.items() if k in ("sub_columns", "field_sets", "health", "lane_health")
            }) + " ".join(c["help"] for c in structure["checks"] if "help" in c)
            for banned in ("pric", "per seat", "seats", "plan tier", "subscription", "dimension", " track "):
                self.assertNotIn(banned, words.lower(), name)


class StructureRulesTests(SimpleTestCase):
    """The structure module refuses a spec that would seed something wrong."""

    def _spec(self):
        return {
            "name": "B", "columns": [("Doing", "", False), ("Done", "", True)],
            "cards": [(t, "", 0, 0, "low", None, (), [], 1, None) for t in ("Alpha", "Beta", "Alphabet")],
            "card_fields": [], "card_field_values": {},
        }

    def _structure(self, here, **extra):
        return {
            "sub_columns": {"Doing": ["One", "Two"]},
            "checks": [{"name": "C", "column": "Doing", "choices": ("n/a", "open", "ok"), "help": "", "here": here, "past": None}],
            "field_sets": [], "entry_requirements": {}, "health": ("on_track", ""), **extra,
        }

    def test_a_title_that_matches_no_card_or_two_raises(self):
        for start in ("Gamma", "Alph"):
            with self.assertRaisesMessage(ValueError, repr(start)):
                apply_structure(self._spec(), self._structure(Pick(NA, {OPEN: (start,)})))

    def test_an_open_check_in_the_last_sub_column_raises(self):
        with self.assertRaisesMessage(ValueError, "open check"):
            apply_structure(self._spec(), self._structure(
                Pick(NA, {OPEN: ("Beta",)}), placement={"Doing": Pick(0, {1: ("Beta",)})},
            ))

    def test_an_empty_sub_column_raises(self):
        with self.assertRaisesMessage(ValueError, "holds no card"):
            apply_structure(self._spec(), self._structure(Pick(OK), placement={"Doing": Pick(0)}))

    def test_values_and_placement_land_in_the_spec(self):
        spec = self._spec()
        apply_structure(spec, self._structure(Pick(NA, {OPEN: ("Beta",)})))
        self.assertEqual(spec["card_field_values"]["Beta"]["C"], "open")
        self.assertEqual(spec["structure"]["placement"], {"Doing": {"Alpha": 0, "Beta": 0, "Alphabet": 1}})


class SampleIsTheBoardLessItsLinksTests(SimpleTestCase):
    """What a single-board file leaves out, on the committed files (#3507)."""

    def test_no_link_file_or_reference_row(self):
        left_out = {e.value for e in sample_export.NOT_CARRIED_EVENT_TYPES}
        for name in SPECS:
            seen = {a["event_type"] for c in _sample(name)["cards"] for a in c["activities"]}
            self.assertFalse(seen & left_out, name)

    def test_a_warn_record_keeps_its_names_and_no_uid(self):
        records = 0
        for name in SPECS:
            for card in _sample(name)["cards"]:
                for movement in card["movements"]:
                    for item in movement["entry_unmet"] or ():
                        records += 1
                        self.assertTrue(item["field_name"] or item["field_set_name"])
                        self.assertEqual([item[k] for k in ("requirement_uid", "field_uid", "field_set_uid")], [None] * 3)
        self.assertGreater(records, 20)

    def test_only_the_generic_cast_appears(self):
        for name in SPECS:
            sample_id = ID_BY_NAME[name]
            text = (sample_export.SAMPLE_DIR / f"{sample_id}.json").read_text(encoding="utf-8")
            text += (sample_export.CSV_DIR / f"{sample_id}.csv").read_text(encoding="utf-8")
            self.assertLessEqual(set(re.findall(r"\bdemo\d+\b", text)), {"demo1", "demo2", "demo3"}, name)
            self.assertIsNone(re.search(r'"(admin|visitor|maya|jordan)"|@(admin|visitor|maya|jordan)\b', text), name)


@override_settings(**_DEMO_SETTINGS)
@pytest.mark.slow
class DemoSiteEqualsTheSamplesTests(TestCase):
    """The seeded demo site, held against the committed samples."""

    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo_data", demo_site=True, stdout=StringIO())

    def test_the_site_holds_the_samples_boards_and_nothing_else(self):
        self.assertEqual(
            sorted(Board.objects.values_list("name", flat=True)), sorted(e["title"] for e in MANIFEST),
        )

    def test_each_board_shows_what_its_sample_imports(self):
        cast = {**sample_export.PERSONA_TO_SAMPLE_USER, None: None}
        for name in SPECS:
            data = _sample(name)
            with self.subTest(name):
                board = Board.objects.get(name=name)
                cards = board.cards.select_related("column", "swimlane", "assignee").prefetch_related(
                    "custom_field_values__field_definition",
                )
                dates = {f["name"] for f in data["custom_fields"] if f["field_type"] == "date"}

                def shown(values):
                    # A date counts from the day of the seed; whether there is one must agree.
                    return {k: (bool(v) if k in dates else v) for k, v in values.items()}

                self.assertEqual(
                    {
                        c.title: (
                            c.column.name, c.swimlane.name, c.gates_passed, c.priority, c.weight,
                            cast[c.assignee.username if c.assignee else None], c.archived_at is None,
                            shown({v.field_definition.name: v.value for v in c.custom_field_values.all()}),
                        ) for c in cards
                    },
                    {
                        c["title"]: (
                            c["column"], c["swimlane"], c["gates_passed"], c["priority"], c["weight"], c["assignee"],
                            c["archived_at"] is None, shown(c["custom_field_values"]),
                        ) for c in data["cards"]
                    },
                )
                self.assertEqual(
                    [
                        (c.name, c.wip_limit, c.weight_limit, list(c.sub_columns.order_by("position").values_list("name", flat=True)),
                         c.entry_enforcement, c.entry_requirements.count())
                        for c in board.columns.order_by("position")
                    ],
                    [
                        (c["name"], c["wip_limit"], c["weight_limit"], c["sub_columns"], c["entry_enforcement"], len(c["entry_requirements"]))
                        for c in data["columns"]
                    ],
                )
                self.assertEqual((board.health_status, board.health_status_note or ""), (data["health_status"], data["health_status_note"] or ""))
                self.assertEqual(board.description, data["description"])
                self.assertEqual(board.cards_can_have_children, data["cards_can_have_children"])


@override_settings(**_DEMO_SETTINGS)
@pytest.mark.slow
class ConnectedPairsAreSkippedCleanlyTests(TestCase):
    """A pair is linked when both its boards are new, whatever happened to the others."""

    def _seed(self, *names):
        from boards.management.commands.seed_demo_data import Command

        command = Command(stdout=StringIO())
        users = command._ensure_demo_site_users()
        return command._seed_demo_site_boards([SPECS[n] for n in names], users, sample_export.SAMPLE_DATE_ANCHOR)

    def test_a_pair_is_linked_without_the_flagship_boards(self):
        self._seed(connected.ROADMAP, connected.DEVELOPMENT)
        self.assertEqual(
            CardParentLink.objects.count(), sum(1 for row in connected.LINKS if row[0] == connected.ROADMAP),
        )
        self.assertEqual(Board.objects.get(name=connected.ROADMAP).default_child_board.name, connected.DEVELOPMENT)

    def test_a_parent_without_its_child_board_gets_no_link_and_no_children_setting(self):
        self._seed(connected.PIPELINE)
        self.assertFalse(CardParentLink.objects.exists())
        board = Board.objects.get(name=connected.PIPELINE)
        self.assertIsNone(board.default_child_board)
        self.assertFalse(board.cards_can_have_children)


class EntryRecordRulesTests(TestCase):
    """_record_unmet_entries: a Warn column leaves a record, a Block column fails the seed."""

    def setUp(self):
        owner = get_user_model().objects.create_user(username="seeder3507", password="x")
        self.board = Board.objects.create(name="Entry records", owner=owner)
        start = Column.objects.create(board=self.board, name="Start", position=0)
        self.gated = Column.objects.create(board=self.board, name="Gated", position=1)
        lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.field = CustomFieldDefinition.objects.create(board=self.board, name="Spec", field_type="text")
        ColumnEntryRequirement.objects.create(column=self.gated, field_definition=self.field)
        self.card = Card.objects.create(
            board=self.board, column=self.gated, swimlane=lane, title="No spec yet", created_by=owner,
        )
        self.move = CardMovement.objects.create(
            card=self.card, from_column=start, to_column=self.gated, from_swimlane=lane, to_swimlane=lane,
            moved_by=owner,
        )

    def _record(self, enforcement):
        Column.objects.filter(pk=self.gated.pk).update(entry_enforcement=enforcement)
        self.gated.refresh_from_db()
        SeedCommand._record_unmet_entries(self.board, [self.gated], {self.card.title: self.card})
        self.move.refresh_from_db()

    def test_a_warn_column_records_what_was_missing_on_the_move(self):
        self._record(Column.EntryEnforcement.WARN)
        self.assertIn("Spec", json.dumps(self.move.entry_unmet))

    def test_a_card_that_does_not_meet_a_block_column_fails_the_seed(self):
        with self.assertRaisesMessage(CommandError, "does not meet a blocking requirement"):
            self._record(Column.EntryEnforcement.BLOCK)
        self.move.refresh_from_db()
        self.assertFalse(self.move.entry_unmet)

    def test_a_card_with_no_move_into_its_column_fails_the_seed(self):
        CardMovement.objects.filter(pk=self.move.pk).update(to_column=self.move.from_column)
        with self.assertRaisesMessage(CommandError, "has no move into its column"):
            self._record(Column.EntryEnforcement.WARN)


@pytest.mark.slow
class ExportDoesNotDependOnTheClockTests(TestCase):
    def test_an_export_at_another_time_writes_the_committed_bytes(self):
        """The files are dated from the anchor, so neither the day nor the hour of the export shows."""
        now = datetime.datetime(2027, 2, 3, 23, 41, 7, 123456, tzinfo=datetime.timezone.utc)
        self.assertNotEqual(now.date(), timezone.now().date())
        with mock.patch("django.utils.timezone.now", return_value=now):
            outputs = sample_export.expected_outputs(BOARDS)
        self.assertEqual(sample_export.drifted_paths(outputs), [])

    def test_the_history_mark_is_what_archived_cards_carry(self):
        for name in SPECS:
            for card in _sample(name)["cards"]:
                self.assertEqual(bool(card["archived_at"]), HISTORY_TITLE_MARK in card["title"], card["title"])

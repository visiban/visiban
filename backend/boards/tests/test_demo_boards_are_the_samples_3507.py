"""#3507: the demo site's boards and the import dialog's sample boards are one list.

The fast classes read the board specs and the committed sample files (which
``SampleBoardDriftTests`` holds to the specs). The slow ones seed the demo site
and export the samples for real.
"""

import collections
import copy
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
from boards.management.commands._demo_site_data import _STRUCTURE, BOARDS
from boards.management.commands._demo_site_structure import NA, OK, OPEN, STRUCTURE, Pick, apply_structure
from boards.management.commands.seed_demo_data import Command as SeedCommand
from boards.models import (
    Board, Card, CardMovement, CardOverride, CardParentLink, Column, ColumnEntryRequirement,
    CustomFieldDefinition, CustomFieldValue, Swimlane,
)

MANIFEST = json.loads((sample_export.SAMPLE_DIR / sample_export.MANIFEST_NAME).read_text(encoding="utf-8"))
ID_BY_NAME = {spec["name"]: spec["gallery"]["id"] for spec in BOARDS}
SPECS = {spec["name"]: spec for spec in BOARDS}

#: The one board that stays plain on purpose (owner decision on #3507).
PLAIN = "Simple Kanban"

#: Four plain columns, a WIP limit and a health status, and nothing else of the 1.3 structure (#3529).
FOUR_COLUMNS = (connected.DEAL_SUPPORT, connected.DEAL_DESK)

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


def _sub_column(data, card):
    subs = next(c["sub_columns"] for c in data["columns"] if c["name"] == card["column"])
    return subs[card["gates_passed"]] if subs else None


#: Columns past a check's stage where no card has an answer: a lost deal or a
#: refusal keeps the blank it had, and a matter sent back for clarification has none yet.
UNANSWERED = {
    connected.OVERLAY: ("Lost",), "Sales Pipeline": ("Closed Lost",), "Customer Success": ("Churned",),
    "Hiring & Recruiting": ("Rejected",), "Legal & Compliance": ("Needs Clarification", "Denied"),
}

#: Boards where some cards past the stage passed the check and some never needed it.
#: Sales Territory's check has no "not needed" answer.
BOTH_ANSWERS_PAST_THE_STAGE = (
    connected.OVERLAY, "Software Team", "Property Management", "Construction", "Content Moderation",
    "Logistics Exceptions", "Customer Implementation",
)


def _says(card):
    """Everything a card says in words, lowercase."""
    return " ".join([
        card["title"], card["description"], *(c["body"] for c in card["comments"]), *(i["text"] for i in card["checklist"]),
    ]).lower()


def _past_due(card):
    return bool(card["due_date"]) and card["due_date"] < sample_export.SAMPLE_DATE_ANCHOR.date().isoformat()


_DATE = re.compile(r"\b\d{4}-\d\d-\d\d(T[\d:.]+(\+\d\d:\d\d|Z)?)?")


def _undated(value):
    """``value`` with every date replaced by a mark: the demo counts from today, a sample from its anchor."""
    if isinstance(value, dict):
        return {k: _undated(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_undated(v) for v in value]
    return _DATE.sub("<date>", value) if isinstance(value, str) else value


class OneListOfBoardsTests(SimpleTestCase):
    def test_every_demo_board_is_a_sample_of_the_same_name(self):
        for spec in BOARDS:
            self.assertIn("gallery", spec, spec["name"])
            self.assertEqual(spec["gallery"]["title"], spec["name"])
        names = [spec["name"] for spec in BOARDS]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(sorted(e["title"] for e in MANIFEST), sorted(names))
        self.assertEqual(len(MANIFEST), 24)
        for entry in MANIFEST:
            self.assertEqual(ID_BY_NAME[entry["title"]], entry["id"])

    def test_the_first_twelve_ids_still_resolve_and_the_new_ones_follow_them(self):
        from boards.services import sample_boards

        for sample_id in FIRST_TWELVE_IDS:
            self.assertIsNotNone(sample_boards.get_entry(sample_id), sample_id)
        self.assertEqual([e["order"] for e in MANIFEST], list(range(1, 25)))
        self.assertEqual({e["id"] for e in MANIFEST[:12]}, set(FIRST_TWELVE_IDS))


class StructureOnEverySampleTests(SimpleTestCase):
    """Every sample but Simple Kanban, Deal Support and Deal Desk shows the 1.3 structure, and it agrees with the cards."""

    def test_sub_columns_a_check_field_sets_and_health(self):
        for name in SPECS:
            data = _sample(name)
            with self.subTest(name):
                split = [c for c in data["columns"] if c["sub_columns"]]
                checks = [t for c in data["columns"] for t in c["tracks"]]
                if name == PLAIN:
                    self.assertEqual((split, checks, data["field_sets"], data["health_status"]), ([], [], [], None))
                    continue
                if name in FOUR_COLUMNS:
                    self.assertEqual((split, checks, data["field_sets"], data["health_status"]), ([], [], [], "at_risk"))
                    continue
                self.assertTrue(split)
                self.assertTrue(all(2 <= len(c["sub_columns"]) <= 4 for c in split))
                self.assertTrue(checks)
                self.assertGreaterEqual(len(data["field_sets"]), 2)
                self.assertTrue(data["health_status"])
                self.assertTrue(data["health_status_note"])
                self.assertTrue([c for c in data["columns"] if c["entry_requirements"]])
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
        """On every board: no answer before the stage, one on it, and past it one that waits for nothing."""
        for name in SPECS:
            data = _sample(name)
            position = {c["name"]: c["position"] for c in data["columns"]}
            last_sub = {c["name"]: len(c["sub_columns"]) - 1 for c in data["columns"] if c["sub_columns"]}
            early = {c["name"] for c in STRUCTURE.get(name, {}).get("checks", ()) if c.get("existing")}
            for check in {t for c in data["columns"] for t in c["tracks"]}:
                resolutions = next(f["choice_resolutions"] for f in data["custom_fields"] if f["name"] == check)
                stages = {c["name"]: c["position"] for c in data["columns"] if check in c["tracks"]}
                past = set()
                for card in _active(data):
                    column, state = card["column"], resolutions.get(card["custom_field_values"].get(check))
                    where = f"{name} / {column} / {card['title']}"
                    if position[column] < min(stages.values()):
                        if check not in early:
                            self.assertIsNone(state, where)
                    elif column in UNANSWERED.get(name, ()):
                        self.assertIsNone(state, where)
                    elif position[column] > max(stages.values()):
                        self.assertIn(state, ("satisfied", "not_applicable"), where)
                        past.add(state)
                        if check not in early:
                            self.assertTrue([m for m in card["movements"] if m["to_column"] in stages], where)
                    else:
                        self.assertIsNotNone(state, where)
                        if state == "open" and column in last_sub:
                            self.assertLess(card["gates_passed"], last_sub[column], where)
                if name in BOTH_ANSWERS_PAST_THE_STAGE:
                    with self.subTest(name, check=check):
                        self.assertEqual(past, {"satisfied", "not_applicable"})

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

        read = set()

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
                read.add(name)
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

        data = _sample("Rollout Waves")
        self.assertEqual(
            data["health_status_note"],
            "Wave 2 waits on one office's firewall change, and Wave 3's scanner integration is slipping.",
        )
        for lane in ("Wave 2: Regional offices", "Wave 3: Distribution centers"):
            self._assert_lane_note_rests_on_its_card(data, lane)

        # A note nobody counts fails here.
        self.assertEqual(
            read | {"Project Delivery", "Hiring & Recruiting", "Product Roadmap", "Rollout Waves"}, set(STRUCTURE),
        )

    #: The lane notes of Rollout Waves, with the card each rests on and what that card says.
    ROLLOUT_NOTES = {
        "Wave 1: Pilot sites": (
            "Live; the data reconciliation is the last open sign-off", "Pilot data reconciliation", "Stabilizing", "historical invoices",
        ),
        "Wave 2: Regional offices": (
            "One office waits on a firewall change", "Regional network checks", "Cutover", "one office still needs a firewall change",
        ),
        "Wave 3: Distribution centers": (
            "The scanner integration is slipping", "Scanner integration", "Preparing", "has not shipped the driver update",
        ),
        "Wave 4: Remote locations": (
            "Site surveys are under way", "Remote connectivity survey", "Preparing", "chase the missing replies",
        ),
    }

    def _assert_lane_note_rests_on_its_card(self, data, lane):
        _note, title, column, words = self.ROLLOUT_NOTES[lane]
        cards = [c for c in _active(data) if c["swimlane"] == lane]
        card = next(c for c in cards if c["title"] == title)
        self.assertEqual(card["column"], column, title)
        self.assertIn(words, _says(card))
        if title == "Pilot data reconciliation":
            self.assertEqual(next(c["column"] for c in cards if c["title"] == "Pilot site go-live"), "Complete")
            self.assertEqual([c["title"] for c in cards if any(not i["is_checked"] for i in c["checklist"])], [title])
        elif title == "Remote connectivity survey":
            self.assertEqual({i["is_checked"] for i in card["checklist"]}, {True, False})
        else:
            self.assertEqual(card["custom_field_values"]["Waiting on"], "Third party", title)
        if title == "Regional network checks":
            self.assertEqual(card["custom_field_values"]["Site readiness"], "Outstanding")

    def test_the_showcase_boards_health_notes_state_facts_too(self):
        """Every count in a ``_STRUCTURE`` board's note is counted here, so a wrong one fails."""
        boards = {name: _sample(name) for name in _STRUCTURE}
        note = {name: data["health_status_note"] for name, data in boards.items()}
        cards = {
            name: [c for c in _active(data) if not next(x["is_done"] for x in data["columns"] if x["name"] == c["column"])]
            for name, data in boards.items()
        }

        def over(name, column):
            limit = next(c["wip_limit"] for c in boards[name]["columns"] if c["name"] == column)
            return sum(c["column"] == column for c in cards[name]) - limit

        name = "Software Team"
        self.assertEqual(note[name], "Seven open items for release 1.4 are past due, and In Progress is two over its limit.")
        self.assertEqual(sum(_past_due(c) and c["custom_field_values"].get("Target release") == "1.4" for c in cards[name]), 7)
        self.assertEqual(over(name, "In Progress"), 2)

        name = "Property Management"
        self.assertEqual(note[name], "Two properties have repairs waiting on parts, and In Progress is two over its limit.")
        self.assertEqual(len({c["swimlane"] for c in cards[name] if _sub_column(boards[name], c) == "Awaiting parts"}), 2)
        self.assertEqual(over(name, "In Progress"), 2)

        name = "Construction"
        self.assertEqual(note[name], "Elm Street is behind: the amended permit for its footings is past due.")
        permit = next(c for c in cards[name] if c["title"] == "Permit amendment for revised footings")
        self.assertTrue(permit["swimlane"].startswith("Elm Street") and _past_due(permit))

        name = "Sales Territory"
        self.assertEqual(note[name], "Pinecrest has three open items past due, more than any other account.")
        late = collections.Counter(c["swimlane"] for c in cards[name] if _past_due(c)).most_common(2)
        self.assertEqual(late[0], ("Pinecrest Manufacturing", 3))
        self.assertLess(late[1][1], 3)

        name = "Content Moderation"
        self.assertEqual(note[name], "In Review is two over its limit of 12, and four escalations wait on legal review.")
        self.assertEqual(over(name, "In Review"), 2)
        self.assertEqual(sum(c["column"] == "In Review" for c in cards[name]), 14)
        self.assertEqual(
            sum(c["column"] == "Escalated" and c["custom_field_values"]["Legal review"] == "Pending" for c in cards[name]), 4,
        )

        name = "Logistics Exceptions"
        self.assertEqual(note[name], "SHP-25390 is temperature-controlled and has four exceptions waiting on the carrier.")
        self.assertEqual(sum(c["swimlane"] == "SHP-25390" and c["column"] == "Awaiting Carrier" for c in cards[name]), 4)
        self.assertTrue(any(c["swimlane"] == "SHP-25390" and "emperature" in c["title"] for c in cards[name]))

        name = "Customer Implementation"
        self.assertEqual(note[name], "Two implementations wait on the customer: data-sharing terms and a cutover window.")
        waiting = " ".join(
            " ".join([c["blocked_reason"], c["title"], c["description"], *(x["body"] for x in c["comments"])]) for c in cards[name]
        ).lower()
        for words in ("data-sharing terms", "cutover window"):
            self.assertIn(words, waiting)

        name = "Platform Program"
        self.assertEqual(note[name], "Three initiatives are in delivery; Operational readiness still needs its design doc.")
        self.assertEqual(sum(c["column"] == "In Delivery" for c in cards[name]), 3)
        ready = next(c for c in cards[name] if c["title"] == "Operational readiness")
        self.assertNotIn("Design doc", ready["custom_field_values"])
        self.assertEqual(set(note), set(boards))

    def test_the_showcase_lanes_health_notes_state_facts_too(self):
        """The latest note of every lane, with the card (or the count) it rests on."""
        def cards(name, lane):
            return [c for c in _active(_sample(name)) if c["swimlane"] == lane]

        rests_on = {
            ("Software Team", "API"): ("Cursor pagination is in review", "Paginate movement history", "cursor pagination"),
            ("Software Team", "Infrastructure"): (
                "Nightly backups upload and the restore drill is booked", "Automated database backups to S3", "restore",
            ),
            ("Sales Territory", "Brightwater Health"): ("The pilot environment is ready", "Radiology department pilot", "pilot environment"),
            ("Sales Territory", "Kestrel Aerospace"): ("Three more engineering teams want in", "Engineering org expansion", "three more"),
            ("Sales Territory", "Pinecrest Manufacturing"): ("Our champion moved to another role", None, "champion"),
            ("Logistics Exceptions", "SHP-25102"): ("The customer chose a replacement shipment", "Pallet damaged at cross-dock", "replacement"),
            ("Logistics Exceptions", "SHP-25544"): (
                "The delivery is past due: the store was closed on arrival", "Consignee closed on arrival", "closed",
            ),
        }
        counted = {
            ("Content Moderation", "Comments"): "No report in review has waited a week",
            ("Content Moderation", "Live streams"): "Four reports are escalated, two of them past due",
        }
        notes = {
            (name, lane): rows[-1][3]
            for name, structure in _STRUCTURE.items() for lane, rows in structure.get("lane_health", {}).items()
        }
        self.assertEqual(notes, {**{k: v[0] for k, v in rests_on.items()}, **counted})
        for (name, lane), (_note, title, words) in rests_on.items():
            found = [c for c in cards(name, lane) if title in (None, c["title"]) and words in _says(c)]
            self.assertTrue(found, f"{name} / {lane}: no card says {words!r}")
        self.assertTrue(_past_due(next(
            c for c in cards("Logistics Exceptions", "SHP-25544") if c["title"] == "Consignee closed on arrival"
        )))
        anchor = sample_export.SAMPLE_DATE_ANCHOR
        for card in cards("Content Moderation", "Comments"):
            if card["column"] == "In Review":
                self.assertLess((anchor - datetime.datetime.fromisoformat(card["movements"][-1]["moved_at"])).days, 7, card["title"])
        escalated = [c for c in cards("Content Moderation", "Live streams") if c["column"] == "Escalated"]
        self.assertEqual((len(escalated), sum(map(_past_due, escalated))), (4, 2))

    def test_the_overlay_lanes_health_notes_state_facts_too(self):
        data = _sample(connected.OVERLAY)
        done = {c["name"] for c in data["columns"] if c["is_done"]}
        rows = connected.OVERLAY_STRUCTURE["lane_health"]
        copper = next(s for s in data["swimlanes"] if s["name"] == "Copperline Telecom")
        self.assertEqual(rows["Copperline Telecom"][-1][3], "Nine open deals against a limit of five")
        self.assertEqual(copper["wip_limit"], 5)
        self.assertEqual(sum(c["swimlane"] == copper["name"] and c["column"] not in done for c in _active(data)), 9)
        self.assertIn("redlines on the telemetry deal", rows["Granite Peak Energy"][-1][3])
        deal = next(c for c in _active(data) if c["title"] == "Grid telemetry observability")
        self.assertEqual(deal["swimlane"], "Granite Peak Energy")
        self.assertEqual(deal["custom_field_values"]["Legal review"], "Redlines out")
        self.assertEqual(_sub_column(data, deal), "Legal review")
        self.assertIn("redlines", deal["custom_field_values"]["Next step"].lower())
        self.assertTrue(any("redlines" in c["body"] for c in deal["comments"]))

    def test_the_overlays_checks_agree_with_the_deals_own_words(self):
        """Redlines, a questionnaire or an unticked review on a card mean its check is open (#3507)."""
        data = _sample(connected.OVERLAY)
        cards = _active(data)
        for column, check in (("Validate", "Security review"), ("Commercial", "Legal review")):
            self.assertEqual(
                {c["title"]: (c["gates_passed"], c["custom_field_values"][check]) for c in cards if c["column"] == column},
                connected.OVERLAY_DEALS[column],
            )
        self.assertEqual(sum(map(len, connected.OVERLAY_DEALS.values())), 17)
        for card in cards:
            values = card["custom_field_values"]
            security, legal = values.get("Security review"), values.get("Legal review")
            words = " ".join([values.get("Next step") or "", card["blocked_reason"] or "", *(c["body"] for c in card["comments"])]).lower()
            with self.subTest(card["title"]):
                if legal:
                    self.assertEqual("redlines" in words, legal == "Redlines out")
                    if legal == "Redlines out":
                        self.assertEqual(_sub_column(data, card), "Legal review")
                if security and "security questionnaire" in words:
                    self.assertEqual(security, "In progress")
                for item in card["checklist"]:
                    answer = values.get(item["text"]) if item["text"] in connected._RESOLUTIONS else None
                    if answer:
                        self.assertEqual(connected._RESOLUTIONS[item["text"]][answer], "satisfied" if item["is_checked"] else "open")

    def test_lane_health_notes_state_facts_about_the_lane(self):
        """Lane health history is not exported, so the latest note is read from the structure. One no rule here reads fails."""
        anchor = sample_export.SAMPLE_DATE_ANCHOR
        words = {"Four": 4, "Five": 5, "Six": 6, "four": 4}
        checked = 0
        for name, structure in STRUCTURE.items():
            data = _sample(name)
            done = {c["name"] for c in data["columns"] if c["is_done"]}
            lanes = {s["name"] for s in data["swimlanes"]}
            for lane, rows in structure.get("lane_health", {}).items():
                self.assertIn(lane, lanes)
                note = rows[-1][3]
                if note is None:
                    continue
                cards = [c for c in _active(data) if c["swimlane"] == lane and c["column"] not in done]
                past_due = re.fullmatch(r"(\w+) open items are past due(?: and (\w+) are urgent| against a legal deadline)?", note)
                urgent = re.fullmatch(r"(\w+) open tickets are urgent", note)
                with self.subTest(name, lane=lane):
                    checked += 1
                    if name == "Rollout Waves":
                        self.assertEqual(note, self.ROLLOUT_NOTES[lane][0])
                        self._assert_lane_note_rests_on_its_card(data, lane)
                    elif past_due:
                        self.assertEqual(sum(map(_past_due, cards)), words[past_due[1]])
                        if past_due[2]:
                            self.assertEqual(sum(c["priority"] == "urgent" for c in cards), words[past_due[2]])
                    elif urgent:
                        self.assertEqual(sum(c["priority"] == "urgent" for c in cards), words[urgent[1]])
                    elif re.fullmatch(r"No open (ticket|item) has waited more than two weeks", note):
                        for c in cards:
                            last = datetime.datetime.fromisoformat(c["movements"][-1]["moved_at"])
                            self.assertLessEqual((anchor - last).days, 14, c["title"])
                    else:
                        self.fail(f"No test reads this note: {note!r}")
        self.assertEqual(checked, 10)

    def test_structure_wording_names_no_retired_or_commercial_term(self):
        for name, structure in STRUCTURE.items():
            words = json.dumps({
                k: v for k, v in structure.items() if k in ("sub_columns", "field_sets", "health", "lane_health")
            }) + " ".join(c["help"] for c in structure["checks"] if "help" in c)
            for banned in ("pric", "per seat", "seats", "plan tier", "subscription", "dimension", " track "):
                self.assertNotIn(banned, words.lower(), name)


class LinkedCardsAgreeTests(SimpleTestCase):
    """A child card's progress makes sense under its parent (#3507)."""

    #: The boards whose cards are deals; their child cards are the help a deal asks for (#3529).
    SALES = (connected.OVERLAY, connected.PIPELINE)

    #: The parent's stage at which its children's work goes on. A deal has none: it needs help at any open stage.
    UNDER_WAY = {connected.PROGRAM_BOARD_NAME: "In Delivery", connected.ROADMAP: "In Build"}

    def test_every_pair(self):
        data = {name: _sample(name) for name in set(connected.DEFAULT_CHILD_BOARDS) | set(connected.DEFAULT_CHILD_BOARDS.values())}
        card = {(name, c["title"]): c for name, d in data.items() for c in _active(d)}
        order = {name: [c["name"] for c in d["columns"]] for name, d in data.items()}
        done = {name: {c["name"] for c in d["columns"] if c["is_done"]} for name, d in data.items()}

        def reached(c, column):
            return min(m["moved_at"] for m in c["movements"] if m["to_column"] == column)

        for parent_board, parent_title, child_board, child_title, needed, state in connected.LINKS:
            parent, child = card[parent_board, parent_title], card[child_board, child_title]
            at = order[parent_board].index(parent["column"])
            under_way = order[parent_board].index(self.UNDER_WAY[parent_board]) if parent_board in self.UNDER_WAY else None
            started = [m["moved_at"] for m in child["movements"][1:] if m["movement_type"] == "move"]
            untouched = order[child_board].index(child["column"]) == 0
            with self.subTest(parent=parent_title, child=child_title):
                if parent_board in self.SALES:
                    # Nobody asks for help on a deal that does not exist yet.
                    self.assertGreater(child["created_at"], parent["created_at"])
                if state in ("planned", "relinked"):
                    self.assertTrue(untouched)
                    self.assertLess(at, order[parent_board].index(needed))
                elif state == "released":
                    self.assertGreaterEqual(at, order[parent_board].index(needed))
                    self.assertGreater(min(started, default="9"), reached(parent, needed))
                elif parent_board in self.SALES:
                    # Help starts while the deal is open, so what a won deal needed was done before it closed (#3529).
                    if parent["column"] in done[parent_board]:
                        self.assertEqual(parent["column"], {"Sales Pipeline": "Closed Won"}.get(parent_board, "Won"))
                        self.assertIn(child["column"], done[child_board])
                        self.assertLess(max(started), reached(parent, parent["column"]))
                    elif order[parent_board][at + 1] in done[parent_board]:
                        # About to close: what it still needs is picked up, or planned for after the close.
                        self.assertFalse(untouched)
                    elif at == 0:
                        self.assertNotIn(child["column"], done[child_board])
                elif parent["column"] in done[parent_board]:
                    self.assertIn(child["column"], done[child_board])
                    self.assertLessEqual(max(started), reached(parent, parent["column"]))
                elif at < under_way:
                    self.assertLessEqual(order[child_board].index(child["column"]), 1)
                elif at > under_way or _sub_column(data[parent_board], parent) == "Rollout":
                    self.assertFalse(untouched)

    def test_open_deals_have_help_in_several_stages_some_of_it_blocked_or_planned(self):
        for board in self.SALES:
            data, child_data = _sample(board), _sample(connected.DEFAULT_CHILD_BOARDS[board])
            child = {c["title"]: c for c in _active(child_data)}
            done = {c["name"] for c in data["columns"] if c["is_done"]}
            stage = {c["title"]: c["column"] for c in _active(data)}
            rows = [row for row in connected.LINKS if row[0] == board and stage[row[1]] not in done]
            with self.subTest(board):
                self.assertGreaterEqual(len({stage[row[1]] for row in rows}), 3)
                self.assertTrue(any(child[row[3]]["blocked_at"] for row in rows))
                self.assertTrue(any(row[5] == "planned" for row in rows))
                self.assertEqual({c["name"] for c in child_data["columns"]}, {child[row[3]]["column"] for row in rows})
        self.assertEqual(collections.Counter(row[5] for row in connected.LINKS if row[5] in ("relinked", "released")),
                         {"relinked": 1, "released": 1})

    #: Child board: its columns, then its lanes (#3529).
    SHAPE = {
        connected.DEAL_SUPPORT: (
            ["Requested", "Assigned", "In progress", "Done"],
            ["Solutions engineering", "Overlay specialists", "Legal and deal desk", "Services", "Executive sponsors"],
        ),
        connected.DEAL_DESK: (
            ["Submitted", "In review", "Needs changes", "Approved"], ["Pricing", "Contract terms", "Security review"],
        ),
        connected.DEVELOPMENT: (
            ["Backlog", "Ready", "In Progress", "In Review", "Testing", "Done"],
            ["Web App", "Mobile", "API", "Platform", "Infrastructure", "Quality", "Security", "Developer Docs"],
        ),
        connected.SOFTWARE: (["Backlog", "In Progress", "Review", "Rollout", "Done"], ["Web app", "API", "Infrastructure"]),
    }

    def test_the_child_boards_have_the_columns_and_lanes_of_the_design(self):
        self.assertEqual(set(self.SHAPE), set(connected.DEFAULT_CHILD_BOARDS.values()))
        for name, (columns, lanes) in self.SHAPE.items():
            with self.subTest(name):
                data = _sample(name)
                self.assertEqual([c["name"] for c in data["columns"]], columns)
                self.assertEqual([c["name"] for c in data["columns"] if c["is_done"]], columns[-1:])
                self.assertEqual([s["name"] for s in data["swimlanes"]], lanes)

    #: The two boards whose lanes were wrong: (parent lane, child lane) of every linked pair, by child (#3529).
    LANES = {
        "Webhook retry with exponential backoff": ("Integrations", "API"),
        "Manual replay of failed webhook deliveries": ("Integrations", "API"),
        "Offline queue for card edits on flaky connections": ("Mobile App", "Mobile"),
        "Enforce API key scopes on every endpoint": ("Compliance & Security", "API"),
        "Typed client SDK for the analytics endpoints": ("Analytics", "Platform"),
        "Add curl examples to the analytics endpoint pages": ("Analytics", "Developer Docs"),
        "Tablet split view remembers its divider position": ("Mobile App", "Mobile"),
        "Audit log writer shared by every service": ("Compliance & Security", "Platform"),
        "Collect audit log evidence for the SOC 2 auditor": ("Compliance & Security", "Security"),
        "Store saved filter views per board in the API": ("Search & Discovery", "API"),
        "Add CSP headers to the web app": ("Compliance & Security", "Security"),
        "Push notification for cards assigned to me": ("Collaboration", "Mobile"),
        "Keyboard shortcut that opens the command palette": ("Core Platform", "Web App"),
        "Upgrade PostgreSQL 15 to 16": ("Reliability", "Infrastructure"),
        "Automated database backups to S3": ("Reliability", "Infrastructure"),
        "Add health check for the load balancer": ("Reliability", "API"),
        "Cache board summary: swimlane settings": ("Performance", "API"),
        "Profile slow query: board header": ("Performance", "API"),
        "Reduce frontend bundle below 200 KB gzipped": ("Performance", "Web app"),
        "Write the on-call runbook": ("Reliability", "Infrastructure"),
        "Set up preview environments for merge requests": ("Reliability", "Infrastructure"),
        "Tighten validation: attachments": ("Security", "API"),
        "Add audit log entry: board header": ("Security", "API"),
    }

    def test_linked_cards_sit_in_the_lane_of_the_team_that_does_the_work(self):
        lane = {(name, c["title"]): c["swimlane"] for name in SPECS for c in _active(_sample(name))}
        found = {
            child: (lane[parent_board, parent], lane[child_board, child])
            for parent_board, parent, child_board, child, *_rest in connected.LINKS if parent_board not in self.SALES
        }
        self.assertEqual(found, self.LANES)

    #: The lane of every child of a deal: the kind of help, or of paperwork, it asks for (#3529).
    SALES_LANES = {
        "Walk Harborview's architects through the core ledger design": "Overlay specialists",
        "Line up a tier-one bank reference for Harborview's deputy CIO": "Executive sponsors",
        "Answer Harborview's core ledger security questionnaire": "Solutions engineering",
        "Draft Harborview's core ledger contract terms": "Legal and deal desk",
        "Assign an overlay AE to Bluefin's claims automation deal": "Overlay specialists",
        "Prepare Bluefin's claims proof of concept readout": "Solutions engineering",
        "Approve a three-year ramp for Evergreen's clinical platform": "Legal and deal desk",
        "Scope services for Evergreen's four new hospitals": "Services",
        "Settle final terms with Evergreen's procurement team": "Legal and deal desk",
        "Assign an overlay AE and SA to Keystone's warehouse evaluation": "Overlay specialists",
        "Write a competitive brief for Keystone's warehouse evaluation": "Solutions engineering",
        "Turn Granite Peak's data residency redlines": "Legal and deal desk",
        "Agree two-region terms with Granite Peak's infrastructure team": "Overlay specialists",
        "Get our CRO on a call with Keystone's VP Operations": "Executive sponsors",
        "Draft Keystone's base platform renewal proposal": "Legal and deal desk",
        "Find an underwriting reference customer for Bluefin": "Executive sponsors",
        "Brief our VP for Bluefin's underwriting alignment call": "Executive sponsors",
        "Run Altair's fab yield architecture workshop": "Overlay specialists",
        "Check our state cooperative listing for Orion's fare platform": "Overlay specialists",
        "Connect Copperline's third NOC to the proof of value": "Solutions engineering",
        "Prepare Copperline's NOC readout for their SVP": "Solutions engineering",
        "Draft Copperline's NOC consolidation proposal": "Legal and deal desk",
        "Draft slides for Orion's public board meeting": "Solutions engineering",
        "Clear Orion's board meeting slides for public release": "Legal and deal desk",
        "Answer Halcyon's data residency question for the safety data lake": "Overlay specialists",
        "Book a security specialist for Copperline's 5G core assessment": "Overlay specialists",
        "Name a delivery lead for Halcyon's compliance reporting": "Services",
        "Demo the dashboards to Evergreen's population health team": "Solutions engineering",
        "Compile Harborview's branch analytics usage review": "Services",
        "Run the load test for Summit Retail's store inventory sync": "Solutions engineering",
        "Explain the sepsis model's false positives to Evergreen's clinicians": "Overlay specialists",
        "Quote the overlay engagement for Keystone's cross-dock pilot": "Legal and deal desk",
        "Approve a 200-store discount for Atlas Retail Group": "Pricing",
        "Agree one contract for all Atlas Retail Group stores": "Contract terms",
        "Approve a volume discount for Brightwave Systems": "Pricing",
        "Answer Brightwave Systems' security questionnaire": "Security review",
        "Answer Summit Financial's security questionnaire": "Security review",
        "Agree multi-year terms with Summit Financial": "Contract terms",
        "Settle the flagged contract clause with Avon Insurance": "Contract terms",
        "Answer Avon Insurance's security questionnaire": "Security review",
        "Approve a multi-year discount for Jeddah Retail": "Pricing",
        "Answer Cirrus Cloud's security questionnaire": "Security review",
        "Approve a prepayment discount for Cirrus Cloud": "Pricing",
        "Answer Coral Coast Health's security questionnaire": "Security review",
        "Agree a data residency clause with Coral Coast Health": "Contract terms",
        "Approve a 200-user discount for Iberian Software": "Pricing",
        "Review Iberian Software's license terms": "Contract terms",
        "Approve a competitive discount for Outback Mining": "Pricing",
        "Review the liability cap Outback Mining asked for": "Contract terms",
        "Draft Acme Corp's annual license contract": "Contract terms",
        "Approve a three-year discount for Celtic Insurance": "Pricing",
        "Answer Celtic Insurance's security questionnaire": "Security review",
        "Approve a package discount for Nordic Finance Group": "Pricing",
        "Review Frankfurt Finance's data processing agreement": "Contract terms",
        "Review Vanguard Logistics' renewal and expansion terms": "Contract terms",
        "Approve a renewal discount for Vanguard Logistics": "Pricing",
    }

    def test_a_deals_child_cards_sit_in_the_lane_of_the_help_they_ask_for(self):
        lane = {(name, c["title"]): c["swimlane"] for name in SPECS for c in _active(_sample(name))}
        found = {
            child: lane[child_board, child]
            for parent_board, _parent, child_board, child, *_rest in connected.LINKS if parent_board in self.SALES
        }
        self.assertEqual(found, self.SALES_LANES)

    #: The territory of every pipeline deal that waits for paperwork (#3529).
    DEAL_LANES = {
        "Atlas Retail Group -- 200-Store Operations Deal": "Japan & Korea",
        "Brightwave Systems -- 300-Seat Migration from Jira": "EMEA",
        "Summit Financial -- Compliance Workflow Package": "UK & Ireland",
        "Avon Insurance -- Claims Processing Board": "UK & Ireland",
        "Jeddah Retail -- 200-Store Operations License": "Middle East",
        "Cirrus Cloud -- DevOps Pipeline Board License": "Southeast Asia",
        "Coral Coast Health -- Patient Journey Board": "Middle East",
        "Iberian Software -- Platform Migration 200 Users": "EMEA",
        "Outback Mining -- Safety Incident Board": "ANZ",
        "Acme Corp -- Annual Platform License": "North America",
        "Celtic Insurance -- Claims Processing Board": "UK & Ireland",
        "Nordic Finance Group -- SOC 2 Compliance Package": "Nordics",
        "Frankfurt Finance -- Compliance Workflow Deal": "DACH",
        "Vanguard Logistics -- 150-Seat Renewal + Expansion": "DACH",
    }

    def test_a_deal_that_waits_for_paperwork_sits_in_its_own_territory(self):
        data = _sample(connected.PIPELINE)
        parents = {row[1] for row in connected.LINKS if row[0] == connected.PIPELINE}
        deals = {c["title"]: c for c in _active(data) if c["title"] in parents}
        self.assertEqual({title: c["swimlane"] for title, c in deals.items()}, self.DEAL_LANES)
        lanes = {s["name"] for s in data["swimlanes"]}
        for title, card in deals.items():
            with self.subTest(title):
                # A description that names a territory names the card's own.
                self.assertLessEqual({lane for lane in lanes if lane in card["description"]}, {card["swimlane"]})

    def test_a_parent_waits_on_somebody_else(self):
        """The one child its parent's own assignee holds is paperwork that was sent back to the rep (#3529)."""
        cards = {(name, c["title"]): c for name in SPECS for c in _active(_sample(name))}
        for parent_board, parent_title, child_board, child_title, *_rest in connected.LINKS:
            parent, child = cards[parent_board, parent_title], cards[child_board, child_title]
            with self.subTest(parent=parent_title, child=child_title):
                if (child_board, child["column"]) == (connected.DEAL_DESK, "Needs changes"):
                    self.assertIsNotNone(child["assignee"])
                    self.assertEqual(child["assignee"], parent["assignee"])
                elif child["assignee"]:
                    self.assertNotEqual(child["assignee"], parent["assignee"])

    #: (parent board, parent, how its comment starts, child): the comment that raises the need for a child.
    RAISED_BY = (
        (connected.OVERLAY, "Core ledger modernization", "Deputy CIO wants a reference", "Line up a tier-one bank reference for Harborview's deputy CIO"),
        (connected.OVERLAY, "Claims automation proof of concept", "Requesting an OAE", "Assign an overlay AE to Bluefin's claims automation deal"),
        (connected.OVERLAY, "Warehouse automation competitive eval", "No overlay AE or SA", "Assign an overlay AE and SA to Keystone's warehouse evaluation"),
        (connected.OVERLAY, "Underwriting workflow expansion", "Underwriting leadership wants a reference", "Find an underwriting reference customer for Bluefin"),
        (connected.OVERLAY, "Pharmacovigilance data lake", "Compliance flagged", "Answer Halcyon's data residency question for the safety data lake"),
        (connected.PIPELINE, "Avon Insurance -- Claims Processing Board", "Legal review flagged", "Settle the flagged contract clause with Avon Insurance"),
        (connected.PIPELINE, "Frankfurt Finance -- Compliance Workflow Deal", "Legal review flagged", "Review Frankfurt Finance's data processing agreement"),
        (connected.OVERLAY, "Contract renewal at risk", "Asked our CRO", "Get our CRO on a call with Keystone's VP Operations"),
        (connected.OVERLAY, "Store inventory integration", "Load test scheduled", "Run the load test for Summit Retail's store inventory sync"),
    )
    #: The same, for the comment that reports a child as done.
    REPORTED_BY = (
        (connected.OVERLAY, "Pharmacovigilance data lake", "Residency response accepted", "Answer Halcyon's data residency question for the safety data lake"),
        (connected.OVERLAY, "NOC consolidation observability", "Firewall change landed", "Connect Copperline's third NOC to the proof of value"),
        (connected.OVERLAY, "Clinical data platform expansion", "Services scoping done", "Scope services for Evergreen's four new hospitals"),
    )

    def test_a_deals_comments_and_its_childrens_dates_tell_one_story(self):
        cards = {(name, c["title"]): c for name in SPECS for c in _active(_sample(name))}

        def written(board, parent, start):
            return next(c["created_at"] for c in cards[board, parent]["comments"] if c["body"].startswith(start))

        for board, parent, start, child in self.RAISED_BY:
            with self.subTest(child=child, comment=start):
                self.assertLessEqual(written(board, parent, start), cards[connected.DEFAULT_CHILD_BOARDS[board], child]["created_at"])
        for board, parent, start, child in self.REPORTED_BY:
            with self.subTest(child=child, comment=start):
                done = cards[connected.DEFAULT_CHILD_BOARDS[board], child]["movements"][-1]["moved_at"]
                self.assertGreaterEqual(written(board, parent, start), done)
        # The firewall change let the last NOC in, so it was not connected while the deal still said two of three.
        self.assertLess(
            written(connected.OVERLAY, "NOC consolidation observability", "Proof of value is live on two of three"),
            cards[connected.DEAL_SUPPORT, "Connect Copperline's third NOC to the proof of value"]["movements"][-1]["moved_at"],
        )

    def test_what_is_rolling_out_is_in_the_current_release(self):
        rollout = [c for c in _active(_sample(connected.SOFTWARE)) if c["column"] == "Rollout"]
        self.assertTrue(rollout)
        self.assertEqual({c["custom_field_values"].get("Target release") for c in rollout}, {"1.4"})

    def test_a_child_is_in_rollout_under_an_initiative_that_has_not_shipped(self):
        program, team = _sample(connected.PROGRAM_BOARD_NAME), _sample(connected.SOFTWARE)
        stage = {c["title"]: c["column"] for c in _active(program)}
        column = {c["title"]: c["column"] for c in _active(team)}
        parents = [row[1] for row in connected.LINKS if row[2] == connected.SOFTWARE and column[row[3]] == "Rollout"]
        self.assertTrue(parents)
        self.assertNotIn("Shipped", {stage[p] for p in parents})

    def test_an_initiative_or_feature_under_way_has_a_child_under_way(self):
        for board in (connected.PROGRAM_BOARD_NAME, connected.ROADMAP):
            data, child_data = _sample(board), _sample(connected.DEFAULT_CHILD_BOARDS[board])
            first = child_data["columns"][0]["name"]
            column = {c["title"]: c["column"] for c in _active(child_data)}
            for card in _active(data):
                children = [row[3] for row in connected.LINKS if row[:2] == (board, card["title"]) and row[5] is None]
                if children and card["column"] == self.UNDER_WAY[board]:
                    self.assertTrue(any(column[t] != first for t in children), card["title"])


class _SalesChildBoardTests:
    """What Deal Support and Deal Desk have in common: every card is for one deal and says whose (#3529)."""

    BOARD = PARENT = ""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.data = _sample(cls.BOARD)
        cls.cards = {c["title"]: c for c in _active(cls.data)}

    def _customer(self, deal):
        raise NotImplementedError

    def test_every_card_belongs_to_one_deal_and_names_its_customer(self):
        rows = {row[3]: row for row in connected.LINKS if row[2] == self.BOARD}
        self.assertEqual(len(rows), sum(row[2] == self.BOARD for row in connected.LINKS))
        self.assertEqual(set(rows), set(self.cards))
        self.assertEqual({c["swimlane"] for c in self.cards.values()}, {s["name"] for s in self.data["swimlanes"]})
        for title, card in self.cards.items():
            with self.subTest(title):
                self.assertEqual(rows[title][0], self.PARENT)
                customer = self._customer(rows[title][1])
                self.assertEqual(card["custom_field_values"]["Customer"], customer)
                self.assertIn(customer.split()[0], title)
                self.assertTrue(card["description"])

    def test_an_open_block_started_in_the_column_the_card_is_in(self):
        blocked = [c for c in self.cards.values() if c["blocked_at"]]
        self.assertTrue(blocked)
        for card in blocked:
            with self.subTest(card["title"]):
                self.assertGreater(card["blocked_at"], card["movements"][-1]["moved_at"])

    def _in(self, column):
        return [c for c in self.cards.values() if c["column"] == column]

    def _limit(self, column):
        return next(c["wip_limit"] for c in self.data["columns"] if c["name"] == column)


class DealSupportTests(_SalesChildBoardTests, SimpleTestCase):
    """The child board of the overlay: who has my request? (#3529)"""

    BOARD, PARENT = connected.DEAL_SUPPORT, connected.OVERLAY

    def _customer(self, deal):
        return next(c["swimlane"] for c in _active(_sample(connected.OVERLAY)) if c["title"] == deal)

    def test_a_request_has_an_assignee_exactly_when_somebody_picked_it_up(self):
        for card in self.cards.values():
            with self.subTest(card["title"]):
                self.assertEqual(card["assignee"] is None, card["column"] == "Requested")

    def test_nobody_is_assigned_before_the_request_leaves_requested(self):
        """Archived cards too: their history is written by a second generator (#3529)."""
        archived = set()
        for card in self.data["cards"]:
            assigned = [a["created_at"] for a in card["activities"] if a["event_type"] == "assignee_change"]
            if not assigned:
                continue
            left = [m["moved_at"] for m in card["movements"] if m["from_column"] == "Requested"]
            with self.subTest(card["title"]):
                self.assertTrue(left)
                self.assertGreaterEqual(min(assigned), min(left))
            archived.add(bool(card["archived_at"]))
        self.assertEqual(archived, {True, False})

    def test_an_unfilled_overlay_role_is_a_request_nobody_has(self):
        """The overlay's own coverage gaps: a deal that says it has no AE or SA has its request in Requested."""
        for title in (
            "Assign an overlay AE to Bluefin's claims automation deal",
            "Assign an overlay AE and SA to Keystone's warehouse evaluation",
        ):
            self.assertEqual((self.cards[title]["column"], self.cards[title]["swimlane"]), ("Requested", "Overlay specialists"))

    def test_waiting_on_a_customer_is_the_blocked_flag_with_a_reason(self):
        blocked = [c for c in self.cards.values() if c["blocked_at"]]
        self.assertEqual(len(blocked), 2)
        self.assertTrue(all(c["blocked_reason"] and c["column"] == "In progress" for c in blocked))

    def test_its_health_note_states_facts(self):
        self.assertEqual(
            self.data["health_status_note"],
            "In progress is two over its limit, two requests for an overlay specialist have waited more than a week, "
            "and two wait on the customer.",
        )
        self.assertEqual(len(self._in("In progress")), self._limit("In progress") + 2)
        anchor = sample_export.SAMPLE_DATE_ANCHOR
        waiting = [
            c for c in self._in("Requested") if c["swimlane"] == "Overlay specialists"
            and (anchor - datetime.datetime.fromisoformat(c["created_at"])).days >= 7
        ]
        self.assertEqual(len(waiting), 2)


class DealDeskTests(_SalesChildBoardTests, SimpleTestCase):
    """The child board of the pipeline: who is holding the paperwork? (#3529)"""

    BOARD, PARENT = connected.DEAL_DESK, connected.PIPELINE

    def _customer(self, deal):
        return deal.split(" -- ")[0]

    def test_every_card_that_needs_changes_says_what_to_change(self):
        cards = self._in("Needs changes")
        self.assertTrue(cards)
        for card in cards:
            with self.subTest(card["title"]):
                self.assertTrue(any(c["body"].startswith("Sent back: ") for c in card["comments"]))

    def test_an_approved_request_was_sent_back_only_if_its_comment_says_why(self):
        sent_back = 0
        for card in self._in("Approved"):
            with self.subTest(card["title"]):
                stay = [m["moved_at"] for m in card["movements"] if "Needs changes" in (m["from_column"], m["to_column"])]
                written = [c["created_at"] for c in card["comments"] if c["body"].startswith("Sent back: ")]
                self.assertEqual(len(stay), 2 * len(written))
                if written:
                    sent_back += 1
                    self.assertTrue(stay[0] <= written[0] < stay[1])
        self.assertEqual(sent_back, len(SPECS[self.BOARD]["rework"]["cards"]))

    def test_most_finished_requests_were_approved_the_first_time(self):
        finished = [c for c in self.data["cards"] if c["archived_at"]]
        sent_back = [c for c in finished if any(m["to_column"] == "Needs changes" for m in c["movements"])]
        self.assertGreater(len(sent_back), 0)
        self.assertLess(len(sent_back), len(finished) / 2)

    def test_somebody_is_reviewing_what_is_in_review(self):
        self.assertTrue(all(c["assignee"] for c in self.cards.values() if c["column"] != "Submitted"))

    def test_questionnaires_agree_with_the_deals_own_check(self):
        """An approved questionnaire was returned to the buyer; one under way is In progress on the deal."""
        deals = {c["title"]: c["custom_field_values"].get("Security questionnaire") for c in _active(_sample(connected.PIPELINE))}
        expected = {"Approved": "Returned", "Submitted": None}
        rows = [row for row in connected.LINKS if row[2] == self.BOARD and "questionnaire" in row[3]]
        self.assertTrue(rows)
        for row in rows:
            with self.subTest(row[3]):
                self.assertEqual(self.cards[row[3]]["swimlane"], "Security review")
                self.assertEqual(deals[row[1]], expected.get(self.cards[row[3]]["column"], "In progress"))

    def test_its_health_note_states_facts(self):
        self.assertEqual(
            self.data["health_status_note"],
            "In review is one over its limit, four requests are back with the rep for changes, and one waits on a customer's counsel.",
        )
        self.assertEqual(len(self._in("In review")), self._limit("In review") + 1)
        self.assertEqual(len(self._in("Needs changes")), 4)
        self.assertEqual(["counsel" in c["blocked_reason"] for c in self.cards.values() if c["blocked_at"]], [True])


class FieldValuesArePlausibleTests(SimpleTestCase):
    """Values vary by card and agree with the card's column and subject (#3507)."""

    def _values(self, name, field):
        out = collections.defaultdict(list)
        for card in _active(_sample(name)):
            if card["custom_field_values"].get(field) is not None:
                out[card["column"]].append(card["custom_field_values"][field])
        return out

    def test_an_open_deal_is_not_closed_and_gets_likelier_by_stage(self):
        forecast, chance = self._values("Sales Pipeline", "Forecast"), self._values("Sales Pipeline", "Win probability")
        means = []
        for column in ("Prospect", "Qualified", "Discovery", "Demo", "Proposal Sent", "Negotiation"):
            values = [float(v) for v in chance[column]]
            self.assertGreater(len(set(values)), 2, column)
            self.assertLess(max(values), 100, column)
            self.assertNotIn("Closed won", forecast[column])
            means.append(sum(values) / len(values))
        self.assertEqual(means, sorted(means))
        self.assertEqual(set(forecast["Closed Won"]), {"Closed won"})
        stages = self._values("Sales Territory", "Stage")
        for column, values in stages.items():
            self.assertEqual("Closed won" in values, column == "Done", column)

    def test_project_progress_differs_from_card_to_card(self):
        done = self._values("Project Delivery", "Percent complete")
        means = []
        for column in ("Planning", "Kickoff", "Execution", "Milestone Review", "Wrap-up", "Retro"):
            values = [float(v) for v in done[column]]
            if column not in ("Planning", "Retro"):
                self.assertGreater(len(set(values)), 2, column)
                self.assertTrue(0 < min(values) and max(values) < 100, column)
            means.append(sum(values) / len(values))
        self.assertEqual(means, sorted(means))

    def test_a_generated_cards_values_follow_from_its_subject(self):
        from boards.management.commands import _demo_site_fill as fill

        for card in _active(_sample("Logistics Exceptions")):
            subject = card["title"].split(": ")[0]
            if subject in fill._EXCEPTIONS:
                self.assertEqual(card["custom_field_values"]["Exception type"], fill._EXCEPTIONS[subject], card["title"])
                self.assertIn(card["swimlane"], card["custom_field_values"]["Tracking link"])
        for card in _active(_sample("Property Management")):
            subject, _, place = card["title"].partition(": ")
            if subject in fill._REPAIRS:
                values = card["custom_field_values"]
                self.assertEqual(values["Unit"].lower(), place.removeprefix("unit ").lower())
                self.assertIn(values.get("Vendor"), (None, fill._REPAIRS[subject][0]))
        for card in _active(_sample("Sales Territory")):
            self.assertGreaterEqual(float(card["custom_field_values"].get("Deal value", 24000)), 24000, card["title"])
        for card in _active(_sample("Customer Implementation")):
            environment = card["custom_field_values"].get("Environment")
            self.assertEqual(environment == "Production", card["column"] == "Live", card["title"])

    def test_a_card_stands_in_the_sub_column_its_own_words_put_it_in(self):
        for name, title, sub in (
            ("Property Management", "Rooftop condenser making grinding noise", "Awaiting parts"),
            ("Property Management", "Kitchen sink leaking under cabinet", "Awaiting parts"),
            ("Software Team", "Paginate movement history", "Code review"),
            ("Construction", "Soil compaction testing", "Inspection"),
            ("Sales Territory", "Proposal for the APAC plants", "Proposal out"),
            ("Logistics Exceptions", "Pallet damaged at cross-dock", "Contact carrier"),
        ):
            data = _sample(name)
            card = next(c for c in data["cards"] if c["title"] == title)
            self.assertTrue(_sub_column(data, card).lower().startswith(sub.lower()), (title, _sub_column(data, card)))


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

    def test_every_entry_into_a_warn_column_carries_what_the_card_lacks(self):
        """Also on a card that has moved on, on every board (#3507)."""
        moved_on = 0
        for name in SPECS:
            data = _sample(name)
            fields_of = {s["name"]: s["fields"] for s in data["field_sets"]}
            for column in data["columns"]:
                filled = [r["field"] for r in column["entry_requirements"] if r["operator"] == "filled"]
                sets = [r["field_set"] for r in column["entry_requirements"] if r["operator"] == "set_complete"]
                for card in _active(data):
                    entries = [m for m in card["movements"] if m["movement_type"] == "move" and m["to_column"] == column["name"]]
                    if not entries:
                        continue
                    values = card["custom_field_values"]
                    lacks = {f for f in filled if values.get(f) in (None, "", [])}
                    lacks |= {s for s in sets if any(values.get(f) in (None, "", []) for f in fields_of[s])}
                    recorded = {i["field_name"] or i["field_set_name"] for i in entries[-1]["entry_unmet"] or ()}
                    where = f"{name} / {column['name']} / {card['title']}"
                    if column["entry_enforcement"] == "block":
                        # The one forced card; its override record is not in a sample.
                        self.assertEqual(bool(lacks), name == connected.OVERLAY and bool(lacks) and card["column"] == "Commercial", where)
                        self.assertFalse(recorded, where)
                    else:
                        self.assertEqual(recorded, lacks, where)
                        moved_on += bool(recorded) and card["column"] != column["name"]
        self.assertGreater(moved_on, 20)

    def test_every_check_answer_has_its_history_row(self):
        """One ``custom_field_changed`` per answer, as the API writes it, at the value's own time (#3507)."""
        rows, others = 0, set()
        for name in SPECS:
            data = _sample(name)
            stages = collections.defaultdict(set)
            for column in data["columns"]:
                for check in column["tracks"]:
                    stages[check].add(column["name"])
            for card in _active(data):
                changes = [a for a in card["activities"] if a["event_type"] == "custom_field_changed"]
                others |= {(name, card["title"], a["item_text"]) for a in changes if a["item_text"] not in stages}
                changes = [a for a in changes if a["item_text"] in stages]
                values = card["custom_field_values"]
                where = f"{name} / {card['title']}"
                self.assertEqual(
                    sorted((a["item_text"], a["from_value"], a["to_value"]) for a in changes),
                    sorted((f, "", v) for f, v in values.items() if f in stages), where,
                )
                moves = card["movements"]
                for row in changes:
                    rows += 1
                    self.assertEqual(row["created_at"], card["custom_field_values_changed_at"][row["item_text"]], where)
                    self.assertTrue(row["actor"], where)
                    at = next((i for i, m in enumerate(moves) if m["to_column"] in stages[row["item_text"]]), len(moves) - 1)
                    self.assertGreaterEqual(row["created_at"], moves[at]["moved_at"], where)
                    if at + 1 < len(moves):
                        self.assertLessEqual(row["created_at"], moves[at + 1]["moved_at"], where)
        self.assertGreater(rows, 300)
        # Any other field's row is one somebody wrote out for a card.
        self.assertEqual(others, {
            (connected.ROADMAP, "Admin audit log with search and export", "RICE score"),
            *((connected.OVERLAY, title, "Forecast") for title in (
                "Core ledger modernization", "Grid telemetry observability", "Clinical data platform expansion",
                "Security analytics add-on",
            )),
            (connected.OVERLAY, "Grid telemetry observability", "Deal value"),
        })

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
        """The demo board, exported as a sample is, is the committed file but for the dates.

        Every key of the file is compared: lanes with their notes, colors, limits
        and values, labels, field definitions and sets, checks, requirements,
        relations, and each card with its values, checklist, comments and history.
        ``_undated`` keeps whether there is a date and drops which one.
        """
        admin = get_user_model().objects.get(username="admin")
        for name in SPECS:
            sample = _undated(_sample(name))
            json_bytes = sample_export.sample_parts(Board.objects.get(name=name), admin).json_bytes
            shown = _undated(json.loads(json_bytes))
            self.assertEqual(sorted(shown), sorted(sample), name)
            for key in sample:
                with self.subTest(name, key=key):
                    if key == "cards":
                        self.assertEqual([c["title"] for c in shown[key]], [c["title"] for c in sample[key]])
                        for ours, theirs in zip(shown[key], sample[key]):
                            self.assertEqual(ours, theirs, theirs["title"])
                    else:
                        self.assertEqual(shown[key], sample[key])


class TheComparisonSeesEveryDifferenceTests(SimpleTestCase):
    """What ``_undated`` drops is dates only: each of these edits to a file still shows (#3507)."""

    def test_each_kind_of_edit_shows(self):
        def lane(key, value):
            return lambda d: d["swimlanes"][0].update({key: value})

        def on_card(key, value):
            return lambda d: next(c for c in d["cards"] if c[key]).update({key: value})

        edits = {
            "lane notes": lane("notes", "Something else"), "lane color": lane("color", "#000000"), "lane limit": lane("wip_limit", 99),
            "lane values": lane("custom_field_values", {}), "added lane": lambda d: d["swimlanes"].append(dict(d["swimlanes"][0], name="New")),
            "labels": lambda d: d["labels"].clear(), "relations": lambda d: d["relations"].clear(),
            "field sets": lambda d: d["field_sets"].clear(), "card labels": on_card("labels", []),
            "checklist": on_card("checklist", []), "comments": on_card("comments", []), "a due date": on_card("due_date", None),
            "checks": lambda d: next(c for c in d["columns"] if c["tracks"]).update(tracks=[]),
            "field help": lambda d: d["custom_fields"][0].update(help_text="Something else"),
            "field choices": lambda d: next(f for f in d["custom_fields"] if f["choices"])["choices"].append("New"),
            "requirement": lambda d: next(c for c in d["columns"] if c["entry_requirements"])["entry_requirements"].clear(),
            "card value": lambda d: next(c for c in d["cards"] if c["custom_field_values"])["custom_field_values"].popitem(),
        }
        for name in ("Software Team", "Sales Pipeline"):
            sample = _sample(name)
            for what, edit in edits.items():
                with self.subTest(name, edit=what):
                    edited = copy.deepcopy(sample)
                    edit(edited)
                    self.assertNotEqual(_undated(edited), _undated(sample))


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

    def test_the_pipeline_and_its_deal_desk_are_linked_without_the_overlay(self):
        self._seed(connected.PIPELINE, connected.DEAL_DESK)
        rows = {row[3] for row in connected.LINKS if row[0] == connected.PIPELINE}
        self.assertEqual(set(CardParentLink.objects.values_list("child__title", flat=True)), rows)
        self.assertEqual(Board.objects.get(name=connected.PIPELINE).default_child_board.name, connected.DEAL_DESK)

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

    def test_a_card_that_has_moved_on_keeps_its_record_but_is_not_judged_on_a_number(self):
        later = Column.objects.create(board=self.board, name="Later", position=2)
        chance = CustomFieldDefinition.objects.create(board=self.board, name="Chance", field_type="number", position=1)
        ColumnEntryRequirement.objects.create(
            column=self.gated, field_definition=chance, operator=ColumnEntryRequirement.Operator.GTE, operand=75, position=1,
        )
        CustomFieldValue.objects.create(card=self.card, field_definition=chance, value="0")
        CardMovement.objects.create(
            card=self.card, from_column=self.gated, to_column=later, from_swimlane=self.card.swimlane,
            to_swimlane=self.card.swimlane, moved_by=self.card.created_by,
        )
        Card.objects.filter(pk=self.card.pk).update(column=later)
        self.card.refresh_from_db()
        self._record(Column.EntryEnforcement.WARN)
        self.assertEqual([i["field_name"] for i in self.move.entry_unmet], ["Spec"])

    def test_a_card_forced_into_a_block_column_is_left_to_its_override(self):
        CardOverride.objects.create(
            board=self.board, card=self.card, column=self.gated, movement=self.move, actor=self.card.created_by,
            actor_basis=CardOverride.ActorBasis.ADMIN, kind=CardOverride.Kind.ENTRY_REQUIREMENTS, reason="Agreed", unmet=[],
        )
        self._record(Column.EntryEnforcement.BLOCK)
        self.assertFalse(self.move.entry_unmet)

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

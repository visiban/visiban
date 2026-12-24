"""A column can count its last sub-column as work instead of waiting (#3493).

``fixtures/flow_split_golden_3493.json`` holds what every reader of the work and
wait split answered BEFORE the setting existed (written on main at 7f5346a7a).
It is the proof that a column nobody changed reports the same numbers, so do not
regenerate it to make a test here pass. A response may grow new keys (additive
API changes): every key and value in the fixture must still be there.
"""
import copy
import datetime
import json
from pathlib import Path
from unittest import mock

from accounts.models import User
from boards.admin import ColumnAdmin
from boards.models import (
    Board, BoardMembership, BoardSettingChange, BoardTemplate, Card, CardBlock, CardGateTransition, CardMovement,
    Column, SubColumn, Swimlane,
)
from boards.serializers import ColumnSerializer, PublicColumnSerializer
from boards.services import flow_metrics as fm
from boards.sub_column_split import wait_sub_column_index
from boards.utils import create_template_columns
from django.contrib.admin.sites import AdminSite
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import RequestFactory, SimpleTestCase, TestCase
from django.test.utils import CaptureQueriesContext
from groups.models import Group, GroupMembership
from mcp_server import tools
from mcp_server.context import reset_current_user, set_current_user
from rest_framework.test import APIClient

GOLDEN = Path(__file__).parent / "fixtures" / "flow_split_golden_3493.json"
DAY = datetime.timedelta(days=1)
NOW = datetime.datetime(2026, 6, 17, 15, 0, tzinfo=datetime.timezone.utc)
# Explicit ids and uids, so a whole response compares equal on any database.
PK = 3493000

# Prose, not a number: the definitions a response quotes may be reworded.
IGNORED_KEYS = {"definition", "definitions"}

ENDPOINTS = {
    "analytics": ("analytics/", {"days": 90}),
    "overview": ("metrics/overview/", {"days": 90}),
    "cycle_time": ("metrics/cycle-time/", {"days": 90}),
    "swimlanes": ("metrics/swimlanes/", {"days": 90}),
    "dwell": ("metrics/dwell/", {"days": 90}),
}


def strip_prose(value):
    if isinstance(value, dict):
        return {k: strip_prose(v) for k, v in value.items() if k not in IGNORED_KEYS}
    if isinstance(value, list):
        return [strip_prose(v) for v in value]
    return value


class SplitBoard:
    """Two split columns (Build, Publish), one plain one (Verify), and every kind of visit."""

    def setUp(self):
        clock = mock.patch("django.utils.timezone.now", return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)
        self.user = User.objects.create_user(pk=PK, username="split3493", password="pw")
        self.board = Board.objects.create(
            pk=PK, uid="board3493", name="Split", owner=self.user, time_zone="UTC",
        )
        BoardMembership.objects.create(board=self.board, user=self.user, role="admin")
        self.backlog, self.build, self.publish, self.verify, self.done = (
            Column.objects.create(
                pk=PK + i, uid=f"col3493{i}", board=self.board, name=name, position=i, is_done=name == "Done",
            )
            for i, name in enumerate(["Backlog", "Build", "Publish", "Verify", "Done"])
        )
        self.build_subs = self._subs(self.build, 0, ["Doing", "Review", "Ready"])
        self.publish_subs = self._subs(self.publish, 10, ["Draft", "Edit", "Live"])
        self.lanes = [
            Swimlane.objects.create(pk=PK + i, uid=f"lane3493{i}", board=self.board, name=f"Lane {i}", position=i)
            for i in range(2)
        ]
        self.card_count = 0
        self._history()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _subs(self, column, offset, names):
        return [
            SubColumn.objects.create(pk=PK + offset + i, uid=f"sub3493{offset + i}", column=column, position=i, name=n)
            for i, n in enumerate(names)
        ]

    def _card(self, column, lane=0, gates=0):
        self.card_count += 1
        n = self.card_count
        return Card.objects.create(
            pk=PK + n, uid=f"card3493{n}", board=self.board, column=column, swimlane=self.lanes[lane],
            title=f"Card {n}", created_by=self.user, gates_passed=gates,
        )

    def _move(self, card, src, dst, at, to_gates=None):
        mv = CardMovement.objects.create(
            card=card, board=self.board, from_column=src, to_column=dst, moved_by=self.user, to_gates_passed=to_gates,
        )
        CardMovement.objects.filter(pk=mv.pk).update(moved_at=at)

    def _gate(self, card, column, from_index, to_index, at):
        sub = SubColumn.objects.get(column=column, position=to_index)
        CardGateTransition.objects.create(
            card=card, board=self.board, column=column, column_uid=column.uid, column_name=column.name,
            sub_column_uid=sub.uid, sub_column_name=sub.name, kind="pass" if to_index > from_index else "reopen",
            from_index=from_index, to_index=to_index, created_at=at,
        )

    def _stay(self, card, src, column, at, steps, recorded=True):
        """Enter ``column`` at ``at``, then spend each ``(gate index, days)`` of ``steps``. Returns when it leaves."""
        self._move(card, src, column, at, to_gates=steps[0][0] if recorded else None)
        for i, (index, days) in enumerate(steps):
            if i and recorded:
                self._gate(card, column, steps[i - 1][0], index, at)
            at += days * DAY
        return at

    def _through(self, start, build, publish, verify=1, lane=0, recorded=True):
        """Backlog, Build, Publish, Verify, Done."""
        card = self._card(self.done, lane=lane)
        self._move(card, None, self.backlog, start - DAY)
        at = self._stay(card, self.backlog, self.build, start, build, recorded)
        at = self._stay(card, self.build, self.publish, at, publish, recorded)
        self._move(card, self.publish, self.verify, at)
        self._move(card, self.verify, self.done, at + verify * DAY)
        return card

    def _history(self):
        start = NOW - 60 * DAY
        for i in range(6):  # enough finished cards that no percentile, share or lane split is withheld
            self._through(
                start + i * DAY, [(0, 1 + i % 3), (1, 1), (2, 2)], [(0, 1), (1, 1 + i % 2), (2, 3)], lane=i % 2,
            )
        for i in range(5):
            self._through(start + i * DAY, [(0, 2), (2, 1)], [(0, 1), (2, 2)], lane=i % 2)
        # Leaves each split column before its last sub-column.
        self._through(start, [(0, 1), (1, 2)], [(0, 2)])
        # Goes back from the last sub-column, then reaches it again.
        self._through(start, [(0, 1), (2, 1), (0, 1), (2, 2)], [(0, 1), (2, 1), (1, 1), (2, 1)])
        # From before sub-columns were recorded: no gate evidence at all.
        self._through(start, [(0, 3)], [(0, 4)], recorded=False)
        # Blocked while in Publish's last sub-column.
        blocked = self._through(start, [(0, 1), (2, 1)], [(0, 1), (2, 4)])
        CardBlock.objects.create(
            card=blocked, board=self.board, reason="Vendor", blocked_at=start + 4 * DAY, unblocked_at=start + 6 * DAY,
            blocked_by=self.user, unblocked_by=self.user, column=self.publish, column_name="Publish",
            column_uid=self.publish.uid,
        )
        # Open, and far past the 85th percentile: one in each last sub-column, one in a plain column.
        for column, src in ((self.build, self.backlog), (self.publish, self.backlog)):
            card = self._card(column, gates=2)
            self._move(card, None, self.backlog, NOW - 41 * DAY)
            self._stay(card, src, column, NOW - 40 * DAY, [(0, 5), (2, 35)])
        card = self._card(self.verify)
        self._move(card, None, self.verify, NOW - 30 * DAY)

    def mcp(self, tool, **kwargs):
        token = set_current_user(self.user)
        try:
            return json.loads(json.dumps(getattr(tools, tool)(board_id=self.board.id, **kwargs), default=str))
        finally:
            reset_current_user(token)

    def report(self):
        """Every reader of the split, as a client receives it."""
        out = {}
        for name, (path, params) in ENDPOINTS.items():
            resp = self.client.get(f"/api/v1/boards/{self.board.pk}/{path}", params)
            self.assertEqual(resp.status_code, 200, resp.content)
            out[name] = resp.json()
        out["mcp_aging_cards"] = self.mcp("aging_cards")
        out["mcp_board_flow_metrics"] = self.mcp("board_flow_metrics", window_days=90)
        return strip_prose(out)


class GoldenNumbersTests(SplitBoard, TestCase):
    maxDiff = 4000

    def assertHolds(self, golden, actual, path="report"):
        """``actual`` has every key and value of ``golden``; new keys are allowed, new list items are not."""
        if isinstance(golden, dict):
            self.assertIsInstance(actual, dict, path)
            for key, value in golden.items():
                self.assertIn(key, actual, path)
                self.assertHolds(value, actual[key], f"{path}.{key}")
        elif isinstance(golden, list):
            self.assertIsInstance(actual, list, path)
            self.assertEqual(len(golden), len(actual), path)
            for i, value in enumerate(golden):
                self.assertHolds(value, actual[i], f"{path}[{i}]")
        elif isinstance(golden, float) or isinstance(actual, float):
            self.assertIsNotNone(actual, path)
            self.assertAlmostEqual(golden, actual, places=9, msg=path)
        else:
            self.assertEqual(golden, actual, path)

    def test_the_fixture_covers_the_split(self):
        """The fixture is worth comparing with: every kind of split number is in it and is not zero or withheld."""
        golden = json.loads(GOLDEN.read_text())
        dwell = {c["column_uid"]: c for c in golden["dwell"]["columns"]}
        for column in (self.build, self.publish):
            self.assertGreater(dwell[column.uid]["wait_share"], 0)
            self.assertGreater(dwell[column.uid]["wait_percentiles"]["p50"], 0)
            self.assertEqual([s["is_wait"] for s in dwell[column.uid]["sub_columns"]], [False, False, True])
        self.assertIsNone(dwell[self.verify.uid]["wait_share"])
        self.assertGreater(golden["cycle_time"]["wait_share"], 0)
        self.assertGreater(golden["mcp_board_flow_metrics"]["split_wait_days"], 0)
        self.assertEqual(
            {c["column"]["uid"]: (c["sub_column"] or {}).get("is_wait") for c in golden["mcp_aging_cards"]["cards"]},
            {self.build.uid: True, self.publish.uid: True, self.verify.uid: None},
        )

    def test_columns_nobody_changed_report_the_numbers_they_did_before(self):
        self.assertHolds(json.loads(GOLDEN.read_text()), self.report())


class LastStepIsWorkTests(GoldenNumbersTests):
    """Publish counts its last sub-column as work; Build and Verify stay as they were."""

    # The parent's tests are its own; this class only borrows the helpers.
    test_the_fixture_covers_the_split = None
    test_columns_nobody_changed_report_the_numbers_they_did_before = None

    def setUp(self):
        super().setUp()
        self.golden = json.loads(GOLDEN.read_text())

    def set_work(self, value, column=None):
        Column.objects.filter(pk=(column or self.publish).pk).update(last_sub_column_is_work=value)

    @staticmethod
    def by_uid(columns):
        return {c["column_uid"]: c for c in columns}

    def test_dwell_counts_all_of_the_column_as_work_and_leaves_the_others_alone(self):
        self.set_work(True)
        dwell, golden = self.report()["dwell"], self.golden["dwell"]
        before, after = self.by_uid(golden["columns"]), self.by_uid(dwell["columns"])
        for column in (self.backlog, self.build, self.verify):
            self.assertHolds(before[column.uid], after[column.uid])
        was, now = before[self.publish.uid], after[self.publish.uid]
        self.assertEqual([s["is_wait"] for s in now["sub_columns"]], [False, False, False])
        self.assertEqual((now["wait_share"], now["wait_part_days"]), (0.0, 0.0))
        self.assertAlmostEqual(now["work_part_days"], round(now["percentiles"]["p50"], 2))
        self.assertEqual({v for v in now["wait_percentiles"].values() if v is not None}, {0.0})
        # The whole visit is the same time, and so is each sub-column's own time.
        self.assertEqual(now["percentiles"], was["percentiles"])
        self.assertEqual(now["split_sample_size"], was["split_sample_size"])
        strip = [{k: v for k, v in s.items() if k != "is_wait"} for s in now["sub_columns"]]
        self.assertHolds([{k: v for k, v in s.items() if k != "is_wait"} for s in was["sub_columns"]], strip)

    def test_dwell_samples_are_all_work_and_an_unrecorded_visit_stays_unknown(self):
        def samples():
            flow = fm.load_board_flow(self.board, now=NOW)
            found = fm.completed_dwell(flow, fm.rolling_range(90, now=NOW, zone=datetime.timezone.utc))["samples"]
            return {(s["card_uid"], s["column_uid"]): s for s in found}

        was = samples()
        self.set_work(True)
        now = samples()
        self.assertEqual(set(was), set(now))
        unknown = 0
        for k, sample in now.items():
            self.assertAlmostEqual(sample["value_days"], was[k]["value_days"])
            if k[1] != self.publish.uid:
                self.assertHolds(was[k], sample)
            elif was[k]["wait_days"] is None:
                unknown += 1
                self.assertIsNone(sample["wait_days"])
                self.assertIsNone(sample["work_days"])
            else:
                self.assertEqual(sample["wait_days"], 0.0)
                self.assertAlmostEqual(sample["work_days"], sample["value_days"])
        self.assertEqual(unknown, 1)

    def test_every_other_reader_moves_the_same_time_from_wait_to_work(self):
        self.set_work(True)
        report, golden = self.report(), self.golden
        # The heatmap: Publish's wait mean and tag, Build's unchanged.
        subs = report["analytics"]["sub_columns"]
        self.assertEqual([s["is_wait"] for s in subs["Publish"]], [False, False, False])
        self.assertEqual([s["is_wait"] for s in subs["Build"]], [False, False, True])
        for lane, before in zip(report["analytics"]["swimlanes"], golden["analytics"]["swimlanes"]):
            for key in ("throughput_wait_avg_days_per_column", "age_wait_avg_days_per_column"):
                self.assertHolds(
                    {k: 0 if k == "Publish" and v is not None else v for k, v in before[key].items()}, lane[key],
                )
        self.assertGreater(
            sum(b["throughput_wait_avg_days_per_column"]["Publish"] for b in golden["analytics"]["swimlanes"]), 0,
        )
        # Cycle time: the same cycles, less wait, and wait plus work is still the cycle.
        was = {s["card_uid"]: s for s in golden["cycle_time"]["samples"]}
        for sample in report["cycle_time"]["samples"]:
            before = was[sample["card_uid"]]
            self.assertAlmostEqual(sample["value_days"], before["value_days"])
            self.assertAlmostEqual(sample["wait_days"] + sample["work_days"], sample["value_days"])
            self.assertLessEqual(sample["wait_days"], before["wait_days"])
        self.assertEqual(report["cycle_time"]["percentiles"], golden["cycle_time"]["percentiles"])
        self.assertLess(report["cycle_time"]["wait_share"], golden["cycle_time"]["wait_share"])
        # The swimlane and MCP splits share one sum: what left wait went to work.
        for r, g in (
            (report["mcp_board_flow_metrics"], golden["mcp_board_flow_metrics"]),
            *zip(report["swimlanes"]["swimlanes"], golden["swimlanes"]["swimlanes"]),
        ):
            self.assertLess(r["split_wait_days"], g["split_wait_days"])
            self.assertAlmostEqual(
                r["split_wait_days"] + r["split_work_days"], g["split_wait_days"] + g["split_work_days"], places=1,
            )
            self.assertEqual(r["split_finished"], g["split_finished"])
        self.assertEqual(
            {c["column"]["uid"]: (c["sub_column"] or {}).get("is_wait") for c in report["mcp_aging_cards"]["cards"]},
            {self.build.uid: True, self.publish.uid: False, self.verify.uid: None},
        )

    def test_the_overview_counts_an_open_card_in_the_last_step_as_working(self):
        self.set_work(True)

        def splits(report):
            """Every gated per-column entry a card carries, anywhere in the overview."""
            found = {}

            def walk(value, card):
                if isinstance(value, dict):
                    card = value.get("card_uid", card)
                    if "unrecorded_days" in value:
                        found.setdefault((card, value["column_uid"]), value)
                    for v in value.values():
                        walk(v, card)
                elif isinstance(value, list):
                    for v in value:
                        walk(v, card)

            walk(report["overview"], None)
            return found

        was, now = splits(self.golden), splits(self.report())
        self.assertEqual(set(was), set(now))
        mine = [k for k in now if k[1] == self.publish.uid]
        self.assertTrue(mine)
        for k in now:
            if k not in mine:
                self.assertHolds(was[k], now[k])
        for k in mine:
            self.assertEqual(now[k]["wait_days"], 0.0)
            self.assertAlmostEqual(now[k]["work_days"], was[k]["work_days"] + was[k]["wait_days"])
            self.assertAlmostEqual(now[k]["unrecorded_days"], was[k]["unrecorded_days"])
            self.assertFalse(any(s["is_wait"] for s in now[k]["sub_columns"]))

    def test_setting_it_back_restores_every_number(self):
        """Nothing is stored: the split is worked out on read, so past reports follow the setting both ways."""
        self.set_work(True)
        self.report()
        self.set_work(False)
        self.assertHolds(self.golden, self.report())

    def test_a_plain_column_ignores_it(self):
        self.set_work(True, self.verify)
        self.assertHolds(self.golden, self.report())

    def test_the_setting_follows_the_last_position(self):
        """Reordered, added after or removed: whichever sub-column is last now takes the setting."""
        def tags():
            report = self.report()
            columns = self.by_uid(report["dwell"]["columns"])
            return [(s["name"], s["is_wait"]) for s in columns[self.publish.uid]["sub_columns"]]

        SubColumn.objects.create(column=self.publish, position=3, name="Announce", uid="sub349313")
        self.assertEqual(tags()[-2:], [("Live", False), ("Announce", True)])
        self.set_work(True)
        self.assertEqual(tags()[-2:], [("Live", False), ("Announce", False)])
        SubColumn.objects.filter(uid="sub349313").delete()
        self.assertEqual([w for _, w in tags()], [False, False, False])
        self.set_work(False)
        SubColumn.objects.filter(pk=self.publish_subs[2].pk).update(position=9)
        SubColumn.objects.filter(pk=self.publish_subs[1].pk).update(position=2)
        SubColumn.objects.filter(pk=self.publish_subs[2].pk).update(position=1)
        self.assertEqual(tags(), [("Draft", False), ("Live", False), ("Edit", True)])

    def test_it_costs_no_query(self):
        def count(call):
            with CaptureQueriesContext(connection) as ctx:
                call()
            return len(ctx)

        def dwell():
            return self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/dwell/", {"days": 90})

        def counts():
            return [count(dwell), count(lambda: self.mcp("aging_cards")), count(lambda: self.mcp("list_columns"))]

        self.report()  # warm every cache first
        off = counts()
        self.set_work(True)
        self.assertEqual(counts(), off)
        self.assertEqual(
            {c["name"]: c["last_sub_column_is_work"] for c in self.mcp("list_columns")},
            {"Backlog": False, "Build": False, "Publish": True, "Verify": False, "Done": False},
        )
        # Nor one per column: more split columns, each with the setting on, cost the same.
        for i in range(3):
            column = Column.objects.create(
                board=self.board, name=f"More {i}", position=10 + i, last_sub_column_is_work=True,
            )
            for position, name in enumerate(["One", "Two"]):
                SubColumn.objects.create(column=column, position=position, name=name)
        self.assertEqual(counts(), off)


class WaitSubColumnIndexTests(SimpleTestCase):
    def test_the_rule(self):
        for count, waits in ((0, None), (1, None), (2, 1), (4, 3)):
            with self.subTest(count=count):
                self.assertEqual(wait_sub_column_index(count, False), waits)
                self.assertIsNone(wait_sub_column_index(count, True))


class SettingTests(TestCase):
    """Who can write the setting, what is recorded, and what carries it."""

    def setUp(self):
        self.admin = User.objects.create_user(username="admin3493", password="pw")
        self.member = User.objects.create_user(username="member3493", password="pw")
        self.board = Board.objects.create(name="B3493", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        BoardMembership.objects.create(board=self.board, user=self.member, role="member")
        self.column = Column.objects.create(board=self.board, name="Publish", position=0)
        for i, name in enumerate(["Draft", "Live"]):
            SubColumn.objects.create(column=self.column, position=i, name=name)
        Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.url = f"/api/v1/boards/{self.board.pk}/columns/{self.column.pk}/"

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def stored(self):
        return Column.objects.get(pk=self.column.pk).last_sub_column_is_work

    def audit(self, column=None):
        rows = BoardSettingChange.objects.filter(
            setting=f"column:{(column or self.column).uid}:last_sub_column_is_work",
        ).order_by("pk")
        return [(r.old_value, r.new_value, r.actor_id) for r in rows]

    def test_patch_saves_it_and_records_each_change_once(self):
        client = self.client_for(self.admin)
        self.assertIs(client.get(self.url).json()["last_sub_column_is_work"], False)
        resp = client.patch(self.url, {"last_sub_column_is_work": True}, format="json")
        self.assertEqual((resp.status_code, resp.json()["last_sub_column_is_work"]), (200, True))
        self.assertTrue(self.stored())
        client.patch(self.url, {"last_sub_column_is_work": True}, format="json")
        client.patch(self.url, {"name": "Release"}, format="json")
        self.assertEqual(self.audit(), [("false", "true", self.admin.pk)])

    def test_configuration_save_writes_it_and_a_stale_base_is_a_409(self):
        client = self.client_for(self.admin)
        url = f"{self.url}configuration/"
        body = {"column": {"last_sub_column_is_work": True}, "base": {"column": {"last_sub_column_is_work": False}}}
        resp = client.put(url, body, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertTrue(self.stored())
        self.assertEqual(self.audit(), [("false", "true", self.admin.pk)])
        body["column"]["last_sub_column_is_work"] = False
        resp = client.put(url, body, format="json")
        self.assertEqual(resp.status_code, 409)
        self.assertIs(resp.json()["conflicts"]["column"]["last_sub_column_is_work"]["current"], True)
        self.assertTrue(self.stored())

    def test_only_a_board_admin_may_write_it(self):
        callers = [(self.member, 403), (User.objects.create_user(username="out3493", password="pw"), 404)]
        for role in ("collaborator", "viewer"):
            user = User.objects.create_user(username=f"{role}3493", password="pw")
            BoardMembership.objects.create(board=self.board, user=user, role=role)
            callers.append((user, 403))
        columns = f"/api/v1/boards/{self.board.pk}/columns/"
        value = {"last_sub_column_is_work": True}
        for user, status in callers:
            for method, url, body in (
                ("post", columns, {"name": "New", **value}),
                ("patch", self.url, value),
                ("put", self.url, {"name": "Publish", **value}),
                ("put", f"{self.url}configuration/", {"column": value}),
            ):
                with self.subTest(user=user.username, method=method, url=url):
                    resp = getattr(self.client_for(user), method)(url, body, format="json")
                    self.assertEqual(resp.status_code, status, resp.content)
        self.assertFalse(self.stored())
        self.assertEqual(self.board.columns.count(), 1)
        site_admin = User.objects.create_superuser(username="site3493", password="pw", email="site3493@x.test")
        self.assertEqual(self.client_for(site_admin).patch(self.url, value, format="json").status_code, 200)
        self.assertTrue(self.stored())

    def test_a_value_that_is_not_a_boolean_is_refused(self):
        for value in (None, "sometimes", 7):
            with self.subTest(value=value):
                resp = self.client_for(self.admin).patch(self.url, {"last_sub_column_is_work": value}, format="json")
                self.assertEqual(resp.status_code, 400)
                self.assertIn("last_sub_column_is_work", json.dumps(resp.json()))

    def test_a_column_with_no_sub_columns_stores_it(self):
        plain = Column.objects.create(board=self.board, name="Plain", position=1)
        url = f"/api/v1/boards/{self.board.pk}/columns/{plain.pk}/"
        resp = self.client_for(self.admin).patch(url, {"last_sub_column_is_work": True}, format="json")
        self.assertEqual((resp.status_code, resp.json()["last_sub_column_is_work"]), (200, True))

    def test_django_admin_adds_and_changes_a_column(self):
        """The admin builds its audit snapshot by hand; a key it misses breaks every save there."""
        staff = User.objects.create_superuser(username="staff3493", password="pw", email="s3493@x.test")
        request = RequestFactory().post("/")
        request.user = staff
        model_admin = ColumnAdmin(Column, AdminSite())
        self.assertIn("last_sub_column_is_work", model_admin.get_form(request, self.column).base_fields)
        added = Column(board=self.board, name="Added", position=5, last_sub_column_is_work=True)
        model_admin.save_model(request, added, form=None, change=False)
        self.assertEqual(self.audit(added), [])
        column = Column.objects.get(pk=self.column.pk)
        column.last_sub_column_is_work = True
        model_admin.save_model(request, column, form=None, change=True)
        model_admin.save_model(request, Column.objects.get(pk=self.column.pk), form=None, change=True)
        self.assertEqual(self.audit(), [("false", "true", staff.pk)])

    def test_the_share_link_never_carries_it(self):
        self.assertIn("last_sub_column_is_work", ColumnSerializer(self.column).data)
        self.assertNotIn("last_sub_column_is_work", PublicColumnSerializer(self.column).data)

    def export(self):
        resp = self.client_for(self.admin).get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200, resp.content)
        return json.loads(resp.content)

    def import_file(self, data):
        upload = SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json")
        return self.client_for(self.admin).post("/api/v1/boards/import/", {"file": upload}, format="multipart")

    def test_json_round_trip_and_older_files(self):
        Column.objects.filter(pk=self.column.pk).update(last_sub_column_is_work=True)
        data = self.export()
        self.assertIs(data["columns"][0]["last_sub_column_is_work"], True)
        for edit, status, expected in (
            (lambda c: None, 201, True),
            (lambda c: c.pop("last_sub_column_is_work"), 201, False),
            (lambda c: c.update(last_sub_column_is_work="yes"), 400, None),
        ):
            file = copy.deepcopy(data)
            edit(file["columns"][0])
            with self.subTest(expected=expected):
                last = Board.objects.order_by("-pk").first().pk
                resp = self.import_file(file)
                self.assertEqual(resp.status_code, status, resp.content)
                if expected is not None:
                    column = Column.objects.get(board__pk__gt=last, name="Publish")
                    self.assertIs(column.last_sub_column_is_work, expected)

    def test_group_bundle_round_trip_keeps_it(self):
        Column.objects.filter(pk=self.column.pk).update(last_sub_column_is_work=True)
        group = Group.objects.create(name="Bundle 3493", owner=self.admin)
        GroupMembership.objects.create(group=group, user=self.admin, role=GroupMembership.Role.ADMIN)
        Board.objects.filter(pk=self.board.pk).update(group=group)
        client = self.client_for(self.admin)
        exported = client.get(f"/api/v1/groups/{group.pk}/export/")
        self.assertEqual(exported.status_code, 200, exported.content)
        upload = SimpleUploadedFile("group.json", exported.content, content_type="application/json")
        resp = client.post("/api/v1/groups/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        copied = Column.objects.exclude(board=self.board).get(name="Publish")
        self.assertTrue(copied.last_sub_column_is_work)

    def test_a_template_sets_it_only_with_a_real_true(self):
        template = BoardTemplate.objects.create(
            name="T3493", slug="t-3493", description="d",
            columns_json=[
                {"name": "A", "last_sub_column_is_work": True}, {"name": "B", "last_sub_column_is_work": "yes"},
                {"name": "C"},
            ],
        )
        board = Board.objects.create(name="From template", owner=self.admin)
        create_template_columns(board, template, actor=self.admin)
        self.assertEqual(
            {c.name: c.last_sub_column_is_work for c in board.columns.all()}, {"A": True, "B": False, "C": False},
        )

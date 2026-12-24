"""A column can count its last sub-column as work instead of waiting (#3493).

``fixtures/flow_split_golden_3493.json`` holds what every reader of the work and
wait split answered BEFORE the setting existed (written on main at 7f5346a7a).
It is the proof that a column nobody changed reports the same numbers, so do not
regenerate it to make a test here pass. A response may grow new keys (additive
API changes): every key and value in the fixture must still be there.
"""
import datetime
import json
from pathlib import Path
from unittest import mock

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardBlock, CardGateTransition, CardMovement, Column, SubColumn, Swimlane,
)
from django.test import TestCase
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

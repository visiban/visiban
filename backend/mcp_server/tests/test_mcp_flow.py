"""Tests for the MCP flow-metrics tools, board_flow_metrics and aging_cards (#1151).

The numbers come from the #448 flow service; these tests pin that the tools
call it with the same inputs as the REST analytics endpoints (so the two agree),
that they validate and authorize at the boundary, and that the payload and the
query count do not grow with the board.

Time is frozen by patching ``django.utils.timezone.now``: the tools and the REST
views both read the wall clock, and a drift of a second would turn the exact
percentile assertions into flakes.
"""
import datetime
import inspect
import re
from unittest import mock

import pytest
from django.conf import settings

if not settings.MCP_SERVER_ENABLED:  # pragma: no cover - exercised only in the flagged CI job
    pytest.skip(
        "MCP server disabled; set MCP_SERVER_ENABLED=true to run these.",
        allow_module_level=True,
    )


from django.core.cache import cache
from django.db import connection
from django.test import SimpleTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import SCOPE_MCP_READ, SCOPE_READ, PersonalAccessToken, User
from boards.models import Board, BoardMembership, Card, CardBlock, CardParentLink, Column, Label, Swimlane
from boards.services import flow_metrics
from boards.tests.test_flow_metrics import FlowFixture
from boards.tests.test_flow_range_narrowing_2425 import AgedBoardMixin, _full_range_load
from mcp_server import tools
from mcp_server.context import reset_current_user, set_current_user

from .test_mcp import McpTestCase, _parse_sse


class McpFlowFixture(FlowFixture):
    """The flow service's board and history builder, called through the tool functions."""

    def setUp(self):
        super().setUp()
        self._clock = mock.patch("django.utils.timezone.now", return_value=self.now)
        self._clock.start()
        self.addCleanup(self._clock.stop)

    def call(self, tool, user=None, **arguments):
        token = set_current_user(user or self.user)
        try:
            return getattr(tools, tool)(**arguments)
        finally:
            reset_current_user(token)

    def member(self, role, name=None):
        user = User.objects.create_user(username=name or f"flow_{role}", password="pw")
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user

    def seed_completed(self):
        """Seven cards done in the last week with cycle times of 1..7 days (lane A: 1-4, lane B: 5-7).

        Each was created 25 days ago in Backlog, moved to Doing ``i + 2`` days ago and
        done 2 days ago, so it also leaves a closed Doing visit of ``i`` days and a
        closed Backlog visit of ``23 - i`` days.
        """
        for i in range(1, 8):
            lane = self.lane if i <= 4 else self.other_lane
            self.path(self.backlog, 25, self.doing, i + 2, self.done, 2, lane=lane)


class BoardFlowMetricsTests(McpFlowFixture):
    def test_numbers_on_a_seeded_board(self):
        self.seed_completed()
        # Two cards in progress, one blocked for a day (a manual block still open).
        self.path(self.backlog, 12, self.doing, 10)
        blocked = self.path(self.backlog, 12, self.review, 3)
        CardBlock.objects.create(
            card=blocked, board=self.board, column=self.review, reason="Waiting", blocked_at=self.ago(1),
        )
        Card.objects.filter(pk=blocked.pk).update(blocked_at=self.ago(1))

        result = self.call("board_flow_metrics", board_id=self.board.id)

        self.assertNotIn("error", result)
        self.assertEqual((result["window_days"], result["swimlane_id"]), (90, None))
        cycle = result["cycle_time"]
        self.assertEqual(cycle["sample_size"], 7)
        self.assertEqual(cycle["percentiles"]["p50"], 4)
        self.assertEqual(cycle["percentiles"]["p85"], 6)
        self.assertIsNone(cycle["percentiles"]["p95"])  # needs 20 samples
        wip = {c["column_name"]: c for c in result["wip"]["columns"]}
        self.assertEqual({k: v["count"] for k, v in wip.items()}, {"Backlog": 0, "Doing": 1, "Review": 1})
        self.assertEqual(wip["Doing"]["column_id"], self.doing.id)
        self.assertEqual(wip["Doing"]["column_uid"], self.doing.uid)
        self.assertEqual(result["throughput"]["period"], "week")
        self.assertEqual(result["throughput"]["total"], sum(w["count"] for w in result["throughput"]["weeks"]))
        blocked = result["blocked_summary"]
        self.assertEqual((blocked["total"]["blocks"], blocked["blocked_now"]), (1, 1))
        self.assertAlmostEqual(next(c for c in blocked["columns"] if c["column_name"] == "Review")["days"], 1)

    def test_blocked_summary_ranks_reasons_by_time_like_the_rest_endpoint(self):
        # #2297: "blocked_summary" is metrics/blocked, ranked by time and not by block count.
        card = self.path(self.backlog, 20, self.doing, 15)
        for start, end in ((10, 9.5), (9, 8.5)):
            CardBlock.objects.create(
                card=card, board=self.board, column=self.doing, reason="Often", blocked_at=self.ago(start),
                unblocked_at=self.ago(end),
            )
        CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, reason="Long", blocked_at=self.ago(8),
            unblocked_at=self.ago(3),
        )
        result = self.call("board_flow_metrics", board_id=self.board.id)
        summary = result["blocked_summary"]
        self.assertEqual([r["reason"] for r in summary["reasons"]], ["Long", "Often"])
        client = APIClient()
        client.force_authenticate(self.user)
        rest = client.get(f"/api/v1/boards/{self.board.id}/metrics/blocked/", {"days": 90})
        self.assertEqual(rest.status_code, 200, rest.content)
        self.assertEqual(summary["reasons"], rest.json()["reasons"])
        self.assertEqual(summary["total"]["blocks"], rest.json()["total"]["blocks"])

    def test_matches_the_rest_endpoints_for_the_same_inputs(self):
        self.seed_completed()
        client = APIClient()
        client.force_authenticate(self.user)
        for swimlane in (None, self.lane):
            with self.subTest(swimlane=swimlane and swimlane.name):
                params = {"days": 30}
                kwargs = {}
                if swimlane:
                    params["swimlane_id"] = swimlane.id
                    kwargs["swimlane_id"] = swimlane.id
                base = f"/api/v1/boards/{self.board.pk}/metrics"
                rest_cycle = client.get(f"{base}/cycle-time/", params).json()
                rest_throughput = client.get(f"{base}/throughput/", {**params, "period": "week"}).json()
                rest_wip = client.get(f"{base}/wip-age/", params).json()

                result = self.call("board_flow_metrics", board_id=self.board.id, window_days=30, **kwargs)

                self.assertEqual(result["cycle_time"]["percentiles"], rest_cycle["percentiles"])
                self.assertEqual(result["cycle_time"]["sample_size"], rest_cycle["sample_size"])
                self.assertEqual(result["throughput"]["total"], rest_throughput["total"])
                self.assertEqual(result["throughput"]["median"], rest_throughput["median"])
                self.assertEqual(
                    [(w["start"], w["count"]) for w in result["throughput"]["weeks"]],
                    [(s["start"], s["count"]) for s in rest_throughput["samples"]],
                )
                self.assertEqual(
                    {c["column_uid"] for c in result["wip"]["columns"]},
                    {c["column_uid"] for c in rest_wip["columns"]},
                )

    def test_a_board_time_zone_dates_the_tool_like_the_rest_endpoint(self):
        """#2051: one board, one set of days, for an agent and a person alike."""
        import zoneinfo

        self.seed_completed()
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Kiritimati")
        client = APIClient()
        client.force_authenticate(self.user)
        rest = client.get(
            f"/api/v1/boards/{self.board.pk}/metrics/throughput/", {"days": 30, "period": "week"},
        ).json()
        with mock.patch.object(flow_metrics, "rolling_range", wraps=flow_metrics.rolling_range) as spy:
            result = self.call("board_flow_metrics", board_id=self.board.id, window_days=30)
        self.assertEqual(spy.call_args.kwargs["zone"], zoneinfo.ZoneInfo("Pacific/Kiritimati"))
        self.assertEqual(
            [(w["start"], w["count"]) for w in result["throughput"]["weeks"]],
            [(s["start"], s["count"]) for s in rest["samples"]],
        )
        with mock.patch.object(flow_metrics, "rolling_range", wraps=flow_metrics.rolling_range) as spy:
            self.call("aging_cards", board_id=self.board.id)
        self.assertEqual(spy.call_args.kwargs["zone"], zoneinfo.ZoneInfo("Pacific/Kiritimati"))

    def test_blocked_time_has_one_key_and_one_read_of_the_blocks(self):
        # Two reads would charge the same rows twice against the size limit (#2775, #2428).
        # One shape only (#3610): the REST metrics/blocked one, never the /analytics/ block too.
        with mock.patch.object(flow_metrics, "_block_spans", wraps=flow_metrics._block_spans) as spy:
            result = self.call("board_flow_metrics", board_id=self.board.id)
        self.assertEqual(spy.call_count, 1)
        self.assertNotIn("blocked", result)
        self.assertIn("blocked_summary", result)

    def test_payload_keys_are_a_subset_of_rest_and_carry_no_per_card_lists(self):
        self.seed_completed()
        result = self.call("board_flow_metrics", board_id=self.board.id)
        self.assertLessEqual(
            set(result["cycle_time"]), {"definition", "sample_size", "excluded_incomplete_history", "percentiles", "samples", "cards"},
        )
        self.assertNotIn("samples", result["cycle_time"])
        self.assertNotIn("cards", result["cycle_time"])
        for week in result["throughput"]["weeks"]:
            self.assertEqual(set(week), {"start", "count"})
        for column in result["wip"]["columns"]:
            self.assertNotIn("card_uids", column)

    def test_swimlane_cut_changes_the_numbers(self):
        self.seed_completed()
        everything = self.call("board_flow_metrics", board_id=self.board.id)
        lane_a = self.call("board_flow_metrics", board_id=self.board.id, swimlane_id=self.lane.id)
        lane_b = self.call("board_flow_metrics", board_id=self.board.id, swimlane_id=self.other_lane.id)
        self.assertEqual(
            (everything["cycle_time"]["sample_size"], lane_a["cycle_time"]["sample_size"], lane_b["cycle_time"]["sample_size"]),
            (7, 4, 3),
        )
        self.assertEqual(lane_a["swimlane_id"], self.lane.id)

    def test_window_bounds_which_completions_count(self):
        self.seed_completed()
        # Completions were 2 days ago; a 1-day window sees none of them.
        self.assertEqual(
            self.call("board_flow_metrics", board_id=self.board.id, window_days=1)["cycle_time"]["sample_size"], 0,
        )

    def test_blocked_time_uses_the_requested_window(self):
        card = self.path(self.backlog, 30, self.doing, 25)
        CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, reason="Old",
            blocked_at=self.ago(20), unblocked_at=self.ago(15),
        )
        short = self.call("board_flow_metrics", board_id=self.board.id, window_days=10)
        longer = self.call("board_flow_metrics", board_id=self.board.id, window_days=30)
        self.assertEqual(short["blocked_summary"]["total"]["blocks"], 0)
        self.assertEqual(longer["blocked_summary"]["total"]["blocks"], 1)
        self.assertAlmostEqual(longer["blocked_summary"]["total"]["days"], 5)

    def test_default_window_is_ninety_days(self):
        self.seed_completed()
        # A completion 60 days ago is inside the default window and outside 30 days.
        self.path(self.backlog, 70, self.doing, 65, self.done, 60)
        default = self.call("board_flow_metrics", board_id=self.board.id)
        self.assertEqual(default["window_days"], 90)
        self.assertEqual(default["cycle_time"]["sample_size"], 8)
        self.assertEqual(
            self.call("board_flow_metrics", board_id=self.board.id, window_days=30)["cycle_time"]["sample_size"], 7,
        )
        self.assertIsNotNone(default["throughput"]["median"])  # twelve whole weeks

    def test_empty_board_is_all_nulls_and_zeros(self):
        result = self.call("board_flow_metrics", board_id=self.board.id)
        self.assertEqual(result["cycle_time"]["sample_size"], 0)
        self.assertEqual(result["cycle_time"]["percentiles"], {"p50": None, "p85": None, "p95": None})
        self.assertEqual(result["throughput"]["total"], 0)
        self.assertEqual(result["throughput"]["median"], 0)  # twelve whole weeks of zero
        self.assertTrue(all(c["count"] == 0 for c in result["wip"]["columns"]))
        self.assertEqual(result["blocked_summary"]["total"]["blocks"], 0)

    def test_bad_arguments_are_validation_errors(self):
        for field, value in (
            ("window_days", 0), ("window_days", -3), ("window_days", 366), ("window_days", True),
            ("swimlane_id", 0), ("swimlane_id", 2**40), ("swimlane_id", self.lane.id + 10_000),
        ):
            with self.subTest(field=field, value=value):
                result = self.call("board_flow_metrics", board_id=self.board.id, **{field: value})
                self.assertEqual(result["error"]["code"], "validation_error")
                self.assertIn(field, result["error"]["errors"])

    def test_a_swimlane_of_another_board_is_refused_like_a_missing_one(self):
        other = Board.objects.create(name="Elsewhere", owner=self.user)
        BoardMembership.objects.create(board=other, user=self.user, role="admin")
        foreign = Swimlane.objects.create(board=other, name="Foreign", position=0)
        result = self.call("board_flow_metrics", board_id=self.board.id, swimlane_id=foreign.id)
        missing = self.call("board_flow_metrics", board_id=self.board.id, swimlane_id=foreign.id + 10_000)
        self.assertEqual(result, missing)
        self.assertEqual(result["error"]["code"], "validation_error")
        self.assertNotIn("cycle_time", result)

    def test_viewer_may_read_and_non_member_gets_the_not_found_of_a_missing_board(self):
        viewer = self.member("viewer")
        self.assertNotIn("error", self.call("board_flow_metrics", user=viewer, board_id=self.board.id))

        outsider = User.objects.create_user(username="flow_outsider", password="pw")
        denied = self.call("board_flow_metrics", user=outsider, board_id=self.board.id)
        missing = self.call("board_flow_metrics", user=outsider, board_id=self.board.id + 10_000)
        self.assertEqual(denied["error"]["code"], "board_not_found")
        self.assertEqual(denied, missing)

    def test_every_board_role_may_read(self):
        for role in ("member", "collaborator", "viewer"):
            with self.subTest(role=role):
                user = self.member(role)
                self.assertNotIn("error", self.call("board_flow_metrics", user=user, board_id=self.board.id))
                self.assertNotIn("error", self.call("aging_cards", user=user, board_id=self.board.id))

    def test_a_non_member_with_bad_arguments_still_gets_board_not_found(self):
        # The board is authorized before any argument is looked at, so a probe of
        # swimlane ids or bad values cannot reveal anything to an outsider.
        outsider = User.objects.create_user(username="flow_prober", password="pw")
        for swimlane_id in (self.lane.id, self.lane.id + 10_000):
            denied = self.call(
                "board_flow_metrics", user=outsider, board_id=self.board.id,
                window_days=0, swimlane_id=swimlane_id,
            )
            self.assertEqual(denied["error"]["code"], "board_not_found")
        denied = self.call("aging_cards", user=outsider, board_id=self.board.id, percentile=100)
        self.assertEqual(denied["error"]["code"], "board_not_found")

    def test_query_count_does_not_grow_with_the_cards(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.call("board_flow_metrics", board_id=self.board.id)
            return len(ctx.captured_queries)

        self.path(self.backlog, 12, self.doing, 10)
        few = count()
        for _ in range(12):
            self.path(self.backlog, 25, self.doing, 5, self.done, 2)
            self.path(self.backlog, 12, self.review, 3)
        self.assertEqual(count(), few)


class BoardFlowMetricsAgedTests(AgedBoardMixin, McpFlowFixture):
    """On a board with years of archived history, the tool loads only the range's cards (#2445)."""

    def test_aged_board_matches_the_whole_history_load_for_every_window_and_lane(self):
        self.aged_board()
        for window_days in (1, 7, 30, 90, 365):
            for swimlane_id in (None, self.other_lane.id):
                with self.subTest(window_days=window_days, swimlane_id=swimlane_id):
                    narrowed = self.call(
                        "board_flow_metrics", board_id=self.board.id, window_days=window_days,
                        swimlane_id=swimlane_id,
                    )
                    with mock.patch.object(flow_metrics, "load_range_flow", _full_range_load):
                        full = self.call(
                            "board_flow_metrics", board_id=self.board.id, window_days=window_days,
                            swimlane_id=swimlane_id,
                        )
                    self.assertNotIn("error", narrowed)
                    self.assertEqual(narrowed, full)

    def test_old_archived_history_is_not_loaded(self):
        """A tool reverting to ``load_board_flow`` would still match, so pin the narrowed load itself."""
        self.aged_board()
        full_count = len(flow_metrics.load_board_flow(self.board, now=self.now).cards)
        loaded = []

        def spy(*args, _real=flow_metrics.load_range_flow, **kwargs):
            flow = _real(*args, **kwargs)
            loaded.append(len(flow.cards))
            return flow

        with (
            mock.patch.object(flow_metrics, "load_range_flow", side_effect=spy) as patched,
            mock.patch.object(flow_metrics, "load_board_flow", wraps=flow_metrics.load_board_flow) as whole,
        ):
            self.call("board_flow_metrics", board_id=self.board.id, window_days=90)
        self.assertEqual(patched.call_count, 1)
        # load_range_flow itself goes through load_board_flow, always narrowed.
        self.assertTrue(all(call.kwargs.get("cards_matching") is not None for call in whole.call_args_list))
        self.assertLess(loaded[0], full_count / 3)


class AgingCardsTests(McpFlowFixture):
    def seed_aging(self):
        """Doing p85 is 7 days and Backlog p85 is 21; Review has no history.

        The archived card closes a 19-day Doing visit and a 20-day Backlog visit inside the
        history window, which is why Doing has eight samples (1..7 and 19), not seven.
        """
        self.seed_completed()
        self.assignee = User.objects.create_user(username="aging_owner", password="pw")
        self.slow = self.path(self.backlog, 12, self.doing, 10)
        Card.objects.filter(pk=self.slow.pk).update(assignee=self.assignee)
        self.blocked = self.path(self.backlog, 12, self.doing, 8, lane=self.other_lane)
        Card.objects.filter(pk=self.blocked.pk).update(blocked_at=self.ago(1))
        self.fresh = self.path(self.backlog, 12, self.doing, 5)
        self.stuck_backlog = self.path(self.backlog, 33)
        self.in_review = self.path(self.backlog, 20, self.review, 15)  # no Review history: no threshold
        self.archived = self.path(self.backlog, 40, self.doing, 20, archived=1)

    def test_flags_only_cards_past_their_columns_threshold_worst_first(self):
        self.seed_aging()
        result = self.call("aging_cards", board_id=self.board.id)

        self.assertNotIn("error", result)
        self.assertEqual((result["percentile"], result["history_days"]), (85, 90))
        # Ratio to the column's threshold, descending: 33/21, 10/7, 8/7.
        self.assertEqual([c["id"] for c in result["cards"]], [self.stuck_backlog.id, self.slow.id, self.blocked.id])
        self.assertEqual((result["total"], result["truncated"]), (3, False))
        first = result["cards"][1]
        self.assertAlmostEqual(first["value_days"], 10)
        self.assertNotIn("age_days", first)  # ADR #1532: never a field called age
        self.assertAlmostEqual(first["threshold_days"], 7)
        self.assertEqual(first["uid"], self.slow.uid)
        self.assertEqual(first["column"], {"id": self.doing.id, "uid": self.doing.uid, "name": "Doing"})
        self.assertEqual(first["swimlane"], {"id": self.lane.id, "name": "Lane"})
        self.assertEqual(first["assignee"], {"username": "aging_owner", "display_name": self.assignee.display_name})
        self.assertFalse(first["blocked"])
        by_id = {c["id"]: c for c in result["cards"]}
        self.assertTrue(by_id[self.blocked.id]["blocked"])
        self.assertEqual(by_id[self.blocked.id]["swimlane"]["name"], "Other")
        self.assertIsNone(by_id[self.blocked.id]["assignee"])

    def test_worst_first_is_by_ratio_to_threshold_not_by_absolute_age(self):
        self.seed_completed()  # Doing p85 is 6 days, Backlog p85 is 21
        older = self.path(self.backlog, 22)  # 22 days, ratio ~1.05
        relatively_worse = self.path(self.backlog, 12, self.doing, 9)  # 9 days, ratio 1.5
        result = self.call("aging_cards", board_id=self.board.id)
        self.assertEqual([c["id"] for c in result["cards"]], [relatively_worse.id, older.id])

    def test_history_covers_ninety_days_not_thirty(self):
        self.seed_completed()
        # Five 20-day Doing stays that closed 60 days ago: only a 90-day history sees them.
        for _ in range(5):
            self.path(self.backlog, 85, self.doing, 80, self.done, 60)
        doing = next(
            c for c in self.call("aging_cards", board_id=self.board.id)["columns"] if c["column_name"] == "Doing"
        )
        self.assertEqual(doing["sample_size"], 12)
        self.assertAlmostEqual(doing["threshold_days"], 20)

    def test_columns_explain_a_null_threshold(self):
        self.seed_aging()
        columns = {c["column_name"]: c for c in self.call("aging_cards", board_id=self.board.id)["columns"]}
        self.assertEqual(set(columns), {"Backlog", "Doing", "Review"})  # done columns never appear
        self.assertAlmostEqual(columns["Doing"]["threshold_days"], 7)
        self.assertEqual(columns["Doing"]["sample_size"], 8)
        self.assertIsNone(columns["Review"]["threshold_days"])
        self.assertEqual(columns["Review"]["sample_size"], 0)
        self.assertEqual(columns["Doing"]["column_id"], self.doing.id)

    def test_lower_percentile_flags_more_cards(self):
        self.seed_aging()
        p50 = self.call("aging_cards", board_id=self.board.id, percentile=50)
        self.assertIn(self.fresh.id, [c["id"] for c in p50["cards"]])  # 5 days > Doing p50 of 4
        self.assertNotIn(self.fresh.id, [c["id"] for c in self.call("aging_cards", board_id=self.board.id)["cards"]])

    def test_archived_and_done_cards_are_never_flagged(self):
        self.seed_aging()
        ids = [c["id"] for c in self.call("aging_cards", board_id=self.board.id, percentile=1)["cards"]]
        self.assertNotIn(self.archived.id, ids)
        done_ids = set(Card.objects.filter(column__is_done=True).values_list("id", flat=True))
        self.assertFalse(done_ids & set(ids))

    def test_result_is_capped_and_says_so(self):
        self.seed_aging()
        with mock.patch.object(tools, "_AGING_MAX_ROWS", 2):
            result = self.call("aging_cards", board_id=self.board.id)
        self.assertEqual((len(result["cards"]), result["total"], result["truncated"], result["limit"]), (2, 3, True, 2))
        self.assertEqual([c["id"] for c in result["cards"]], [self.stuck_backlog.id, self.slow.id])

    def test_a_planned_child_is_never_aging(self):
        """#2755: a planned child waits for its parent on purpose, so it is not aging; its twin is."""
        self.seed_completed()
        planned = self.path(self.backlog, 33)
        twin = self.path(self.backlog, 33)
        parent = self.card(self.review, created=1, title="Parent")
        CardParentLink.objects.create(parent=parent, child=planned, needed_at_column=self.doing)
        ids = [c["id"] for c in self.call("aging_cards", board_id=self.board.id)["cards"]]
        self.assertIn(twin.id, ids)
        self.assertNotIn(planned.id, ids)

    def test_empty_board(self):
        result = self.call("aging_cards", board_id=self.board.id)
        self.assertEqual((result["cards"], result["total"], result["truncated"]), ([], 0, False))
        self.assertTrue(all(c["threshold_days"] is None for c in result["columns"]))

    def test_bad_percentile_is_a_validation_error(self):
        for value in (0, 100, -1, True):
            with self.subTest(value=value):
                result = self.call("aging_cards", board_id=self.board.id, percentile=value)
                self.assertEqual(result["error"]["code"], "validation_error")
                self.assertIn("percentile", result["error"]["errors"])

    def test_viewer_may_read_and_non_member_gets_the_not_found_of_a_missing_board(self):
        self.assertNotIn("error", self.call("aging_cards", user=self.member("viewer"), board_id=self.board.id))
        outsider = User.objects.create_user(username="aging_outsider", password="pw")
        denied = self.call("aging_cards", user=outsider, board_id=self.board.id)
        self.assertEqual(denied["error"]["code"], "board_not_found")
        self.assertEqual(denied, self.call("aging_cards", user=outsider, board_id=self.board.id + 10_000))

    def test_query_count_does_not_grow_with_the_cards(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.call("aging_cards", board_id=self.board.id)
            return len(ctx.captured_queries)

        self.seed_aging()
        few = count()
        for i in range(10):
            card = self.path(self.backlog, 12, self.doing, 9 + i)
            owner = User.objects.create_user(username=f"aging_owner_{i}", password="pw")
            Card.objects.filter(pk=card.pk).update(assignee=owner)
            self.path(self.backlog, 40, lane=self.other_lane)
        self.assertEqual(count(), few)


    def test_counts_restored_without_record_cards_under_the_same_filters(self):
        label = Label.objects.create(board=self.board, name="Bug")

        def counts():
            return [
                self.call("aging_cards", board_id=self.board.id, **filters)["excluded_incomplete_history"]
                for filters in ({}, {"swimlane_id": self.other_lane.id}, {"label_id": label.id})
            ]

        measured = self.path(self.backlog, 20, self.doing, 10)
        self.card(self.doing, created=10)  # no recorded movement: not this count
        self.assertEqual(counts(), [0, 0, 0])

        # Archived, then restored around the service: no unarchived movement. One in
        # each lane; only the first is labeled. The 100-day-old archive is outside
        # the history window, so the loader's live-card term has to pick it up.
        labeled = self.path(self.backlog, 20, self.doing, 10, archived=5)
        other = self.path(self.backlog, 130, self.doing, 120, archived=100, lane=self.other_lane)
        Card.objects.filter(pk__in=[labeled.pk, other.pk]).update(archived_at=None)
        labeled.labels.add(label)

        self.assertEqual(counts(), [2, 1, 1])
        listed = {c["id"] for c in self.call("aging_cards", board_id=self.board.id, percentile=1)["cards"]}
        self.assertFalse(listed & {labeled.id, other.id, measured.id})


class LabelFilterAndAttentionTests(McpFlowFixture):
    """``label_id`` on both flow tools, the swimlane and label cut on ``aging_cards``, and ``needs_attention`` (#2789).

    Each is pinned to the REST endpoint that computes the same number, so the
    tool reuses the REST path rather than re-implementing it.
    """

    def setUp(self):
        super().setUp()
        self.label = Label.objects.create(board=self.board, name="Bug")
        self.client_ = APIClient()
        self.client_.force_authenticate(self.user)

    def rest(self, path, params):
        response = self.client_.get(f"/api/v1/boards/{self.board.pk}/metrics/{path}/", params)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def label_cards(self, *cards):
        for card in cards:
            card.labels.add(self.label)

    def test_label_cut_matches_the_rest_endpoints(self):
        self.seed_completed()
        self.label_cards(*Card.objects.filter(board=self.board).order_by("id")[:3])
        result = self.call("board_flow_metrics", board_id=self.board.id, window_days=30, label_id=self.label.id)
        rest_cycle = self.rest("cycle-time", {"days": 30, "label_id": self.label.id})
        rest_throughput = self.rest("throughput", {"days": 30, "label_id": self.label.id, "period": "week"})
        self.assertEqual(result["label_id"], self.label.id)
        self.assertEqual(result["cycle_time"]["sample_size"], 3)
        self.assertEqual(result["cycle_time"]["sample_size"], rest_cycle["sample_size"])
        self.assertEqual(result["cycle_time"]["percentiles"], rest_cycle["percentiles"])
        self.assertEqual(result["throughput"]["total"], rest_throughput["total"])
        unfiltered = self.call("board_flow_metrics", board_id=self.board.id, window_days=30)
        self.assertIsNone(unfiltered["label_id"])
        self.assertEqual(unfiltered["cycle_time"]["sample_size"], 7)

    def test_a_label_of_another_board_is_refused_like_a_missing_one(self):
        other = Board.objects.create(name="Elsewhere", owner=self.user)
        BoardMembership.objects.create(board=other, user=self.user, role="admin")
        foreign = Label.objects.create(board=other, name="Foreign")
        for tool in ("board_flow_metrics", "aging_cards", "needs_attention"):
            with self.subTest(tool=tool):
                result = self.call(tool, board_id=self.board.id, label_id=foreign.id)
                missing = self.call(tool, board_id=self.board.id, label_id=foreign.id + 10_000)
                self.assertEqual(result, missing)
                self.assertEqual(result["error"]["code"], "validation_error")
                self.assertIn("label_id", result["error"]["errors"])
                for bad in (0, 2**40, True):
                    bad_result = self.call(tool, board_id=self.board.id, label_id=bad)
                    self.assertIn("label_id", bad_result["error"]["errors"])

    def test_aging_cards_cut_reads_threshold_and_list_from_the_same_cards(self):
        self.seed_completed()
        slow = self.path(self.backlog, 12, self.doing, 10)
        other_lane_slow = self.path(self.backlog, 12, self.doing, 10, lane=self.other_lane)
        everything = self.call("aging_cards", board_id=self.board.id)
        self.assertEqual({c["id"] for c in everything["cards"]}, {slow.id, other_lane_slow.id})
        self.assertIsNone(everything["swimlane_id"])
        self.assertIsNone(everything["label_id"])

        # The label cut: only labeled cards are listed, and the thresholds read only labeled history.
        self.label_cards(*Card.objects.filter(board=self.board).exclude(pk=other_lane_slow.pk))
        labeled = self.call("aging_cards", board_id=self.board.id, label_id=self.label.id)
        self.assertEqual([c["id"] for c in labeled["cards"]], [slow.id])
        self.assertEqual(labeled["label_id"], self.label.id)
        doing = next(c for c in labeled["columns"] if c["column_uid"] == self.doing.uid)
        self.assertEqual(doing["sample_size"], 7)

        # The swimlane cut: lane B has three finished Doing stays, under the
        # sample-size rule, so its threshold is null and nothing is flagged.
        lane_b = self.call("aging_cards", board_id=self.board.id, swimlane_id=self.other_lane.id)
        self.assertEqual(lane_b["swimlane_id"], self.other_lane.id)
        doing_b = next(c for c in lane_b["columns"] if c["column_uid"] == self.doing.uid)
        self.assertEqual(doing_b["sample_size"], 3)
        self.assertEqual(lane_b["cards"], [])

    def test_aging_cards_refuses_a_swimlane_of_another_board(self):
        result = self.call("aging_cards", board_id=self.board.id, swimlane_id=self.lane.id + 10_000)
        self.assertEqual(result["error"]["code"], "validation_error")
        self.assertIn("swimlane_id", result["error"]["errors"])

    def seed_attention(self):
        self.seed_completed()
        self.owner = User.objects.create_user(username="attn_owner", password="pw", email="owner@example.com")
        self.slow = self.path(self.backlog, 30, self.doing, 20)
        Card.objects.filter(pk=self.slow.pk).update(assignee=self.owner)
        self.blocked = self.path(self.backlog, 12, self.doing, 2, lane=self.other_lane)
        Card.objects.filter(pk=self.blocked.pk).update(blocked_at=self.ago(1))
        self.label_cards(self.slow)

    def test_needs_attention_equals_the_rest_response(self):
        self.seed_attention()
        for filters in ({}, {"label_id": self.label.id}, {"swimlane_id": self.other_lane.id}):
            with self.subTest(filters=filters):
                result = self.call("needs_attention", board_id=self.board.id, window_days=30, **filters)
                rest = self.rest("attention", {"days": 30, "limit": 100, **filters})
                self.assertEqual(result["items"], rest["items"])
                self.assertEqual(result["cycle_time_percentiles"], rest["cycle_time_percentiles"])
                self.assertEqual(result["stalled_threshold_days"], rest["stalled_threshold_days"])
                self.assertEqual(result["items_total"], rest["items_total"])
                self.assertEqual(
                    [{k: v for k, v in c.items() if k != "assignee"} for c in result["cards"]],
                    [{k: v for k, v in c.items() if k != "assignee"} for c in rest["cards"]],
                )
        everything = self.call("needs_attention", board_id=self.board.id)
        self.assertEqual({item["card_uid"] for item in everything["items"]}, {self.slow.uid, self.blocked.uid})
        labeled = self.call("needs_attention", board_id=self.board.id, label_id=self.label.id)
        self.assertEqual([item["card_uid"] for item in labeled["items"]], [self.slow.uid])

    def test_needs_attention_assignee_is_the_mcp_user_shape(self):
        self.seed_attention()
        result = self.call("needs_attention", board_id=self.board.id)
        owner = next(c for c in result["cards"] if c["id"] == self.slow.id)["assignee"]
        self.assertEqual(owner, {"username": "attn_owner", "display_name": self.owner.display_name})
        self.assertNotIn("owner@example.com", str(result))
        unassigned = next(c for c in result["cards"] if c["id"] == self.blocked.id)
        self.assertIsNone(unassigned["assignee"])

    def test_needs_attention_limit_cuts_the_list_and_says_so(self):
        self.seed_attention()
        result = self.call("needs_attention", board_id=self.board.id, limit=1)
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["items_total"], 2)
        self.assertTrue(result["sampled"])
        self.assertEqual(len(result["cards"]), 1)
        for bad in (0, 101, True, "5"):
            with self.subTest(limit=bad):
                refused = self.call("needs_attention", board_id=self.board.id, limit=bad)
                self.assertIn("limit", refused["error"]["errors"])
        # A direct caller's None is the cap (#1075 absent input): the cut fields stay in the payload.
        capped = self.call("needs_attention", board_id=self.board.id, limit=None)
        self.assertEqual(capped["items_total"], 2)
        self.assertFalse(capped["sampled"])
        bad_window = self.call("needs_attention", board_id=self.board.id, window_days=366)
        self.assertIn("window_days", bad_window["error"]["errors"])

    def test_needs_attention_access_matches_the_other_flow_tools(self):
        for role in ("member", "collaborator", "viewer"):
            with self.subTest(role=role):
                self.assertNotIn("error", self.call("needs_attention", user=self.member(role), board_id=self.board.id))
        outsider = User.objects.create_user(username="attn_outsider", password="pw")
        denied = self.call("needs_attention", user=outsider, board_id=self.board.id, label_id=self.label.id, limit=0)
        missing = self.call("needs_attention", user=outsider, board_id=self.board.id + 10_000)
        self.assertEqual(denied["error"]["code"], "board_not_found")
        self.assertEqual(denied, missing)


    # from_date/to_date (#2789): pinned to the REST endpoints for the same range.
    def dates(self, start_days_ago, end_days_ago):
        today = timezone.now().date()
        return {
            "from_date": (today - datetime.timedelta(days=start_days_ago)).isoformat(),
            "to_date": (today - datetime.timedelta(days=end_days_ago)).isoformat(),
        }

    def test_date_range_matches_the_rest_endpoints(self):
        self.seed_attention()
        dates = self.dates(40, 1)
        result = self.call("board_flow_metrics", board_id=self.board.id, label_id=self.label.id, **dates)
        rest = self.rest("cycle-time", {"label_id": self.label.id, **dates})
        self.assertEqual(result["cycle_time"]["sample_size"], rest["sample_size"])
        self.assertEqual(result["cycle_time"]["percentiles"], rest["percentiles"])
        self.assertIsNone(result["window_days"])
        self.assertEqual((result["from_date"], result["to_date"]), (dates["from_date"], dates["to_date"]))
        attention = self.call("needs_attention", board_id=self.board.id, **dates)
        rest_attention = self.rest("attention", {"limit": 100, **dates})
        self.assertEqual(attention["items"], rest_attention["items"])
        self.assertEqual(attention["items_total"], rest_attention["items_total"])

    def test_rolling_window_echoes_no_dates_and_keeps_the_default(self):
        for tool in ("board_flow_metrics", "needs_attention"):
            with self.subTest(tool=tool):
                result = self.call(tool, board_id=self.board.id)
                self.assertEqual(result["window_days"], 90)
                self.assertIsNone(result["from_date"])
                self.assertIsNone(result["to_date"])

    def test_one_open_end_is_filled_like_rest(self):
        only_from = self.dates(10, 0)["from_date"]
        result = self.call("board_flow_metrics", board_id=self.board.id, from_date=only_from)
        self.assertEqual(result["from_date"], only_from)
        self.assertEqual(result["to_date"], timezone.now().astimezone(flow_metrics.zone_of(self.board)).date().isoformat())
        only_to = self.dates(0, 5)["to_date"]
        result = self.call("needs_attention", board_id=self.board.id, to_date=only_to)
        self.assertEqual(result["to_date"], only_to)

    def test_invalid_ranges_are_refused(self):
        good = self.dates(10, 1)
        cases = {
            "both window and dates": ({"window_days": 30, **good}, "window_days"),
            "reversed": ({"from_date": good["to_date"], "to_date": good["from_date"]}, "from_date"),
            "too long": ({"from_date": "2020-01-01", "to_date": "2026-01-01"}, "to_date"),
            "not a date": ({"from_date": "yesterday"}, "from_date"),
            "iso week date (REST accepts, MCP does not)": ({"from_date": "2026-W01-1"}, "from_date"),
            "compact iso (REST accepts, MCP does not)": ({"from_date": "20260101"}, "from_date"),
            "not a string": ({"to_date": 20260101}, "to_date"),
            "out of bounds": ({"from_date": "1900-01-01", "to_date": "1900-02-01"}, "from_date"),
        }
        for tool in ("board_flow_metrics", "needs_attention"):
            for name, (args, field) in cases.items():
                with self.subTest(tool=tool, case=name):
                    result = self.call(tool, board_id=self.board.id, **args)
                    self.assertIn(field, result["error"]["errors"])

    def test_an_oversized_window_is_a_validation_error_not_a_crash(self):
        for tool in ("board_flow_metrics", "needs_attention"):
            for bad in (10**12, 0, 366, True):
                with self.subTest(tool=tool, window_days=bad):
                    result = self.call(tool, board_id=self.board.id, window_days=bad)
                    self.assertIn("window_days", result["error"]["errors"])

    def test_a_366_day_range_is_the_largest_accepted(self):
        today = timezone.now().date()
        ok = self.call(
            "board_flow_metrics", board_id=self.board.id,
            from_date=(today - datetime.timedelta(days=365)).isoformat(), to_date=today.isoformat(),
        )
        self.assertNotIn("error", ok)
        over = self.call(
            "board_flow_metrics", board_id=self.board.id,
            from_date=(today - datetime.timedelta(days=366)).isoformat(), to_date=today.isoformat(),
        )
        self.assertIn("to_date", over["error"]["errors"])

    def test_date_range_keeps_the_board_access_check(self):
        outsider = User.objects.create_user(username="range_outsider", password="pw")
        for tool in ("board_flow_metrics", "needs_attention"):
            with self.subTest(tool=tool):
                denied = self.call(tool, user=outsider, board_id=self.board.id, **self.dates(5, 1))
                self.assertIn("error", denied)
                self.assertNotIn("from_date", denied)


class FlowToolsTransportTests(McpTestCase):
    """Through the real transport: registration, scope, and the compute throttle."""

    def setUp(self):
        super().setUp()
        self.board = Board.objects.create(name="Transport", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role="admin")
        Column.objects.create(board=self.board, name="Backlog", position=0)
        Swimlane.objects.create(board=self.board, name="General", position=0)

    def _result(self, body):
        payload = _parse_sse(body)
        self.assertNotIn("error", payload, payload)
        return payload["result"]

    def test_both_tools_work_with_an_mcp_read_token(self):
        for name, args in (("board_flow_metrics", {}), ("aging_cards", {}), ("needs_attention", {})):
            with self.subTest(tool=name):
                status, body = self._tools_call(name, self.raw_token, {"board_id": self.board.id, **args})
                self.assertEqual(status, 200)
                result = self._result(body)
                self.assertFalse(result["isError"])
                self.assertNotIn("error", result["structuredContent"]["result"])

    def test_date_range_is_advertised_and_reaches_the_tool(self):
        # The transport wiring, not ``tools.*`` directly: a server.py that dropped from_date would fail here.
        _, body = self.client_.post({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, token=self.raw_token)
        listed = {t["name"]: t for t in _parse_sse(body)["result"]["tools"]}
        for name in ("board_flow_metrics", "needs_attention"):
            with self.subTest(tool=name):
                self.assertIn("from_date", listed[name]["inputSchema"]["properties"])
                self.assertIn("to_date", listed[name]["inputSchema"]["properties"])
                # window_days defaults to null in the schema; the description says what null means.
                self.assertIn("null", listed[name]["description"])
        status, body = self._tools_call(
            "board_flow_metrics", self.raw_token,
            {"board_id": self.board.id, "from_date": "2026-01-01", "to_date": "2026-01-31"},
        )
        result = self._result(body)["structuredContent"]["result"]
        self.assertNotIn("error", result)
        self.assertEqual((result["from_date"], result["to_date"]), ("2026-01-01", "2026-01-31"))
        _, body = self._tools_call(
            "needs_attention", self.raw_token, {"board_id": self.board.id, "from_date": "2026-01-01", "to_date": "2026-01-31"},
        )
        result = self._result(body)["structuredContent"]["result"]
        self.assertNotIn("error", result)
        self.assertEqual((result["from_date"], result["to_date"]), ("2026-01-01", "2026-01-31"))

    def test_a_domain_error_is_an_error_result(self):
        status, body = self._tools_call("aging_cards", self.raw_token, {"board_id": self.board.id, "percentile": 100})
        result = self._result(body)
        self.assertTrue(result["isError"])
        self.assertEqual(result["structuredContent"]["result"]["error"]["code"], "validation_error")

    def test_a_token_without_mcp_read_is_refused_at_the_transport(self):
        _, raw = PersonalAccessToken.generate(self.user, "rest-only", scopes=[SCOPE_READ])
        for name in ("board_flow_metrics", "aging_cards"):
            status, _ = self._tools_call(name, raw, {"board_id": self.board.id})
            self.assertIn(status, (401, 403), name)

    def test_non_member_cannot_read_the_board(self):
        other = User.objects.create_user(username="flow_transport_other", password="pw")
        _, raw = PersonalAccessToken.generate(other, "mcp", scopes=[SCOPE_MCP_READ])
        for name in ("board_flow_metrics", "aging_cards"):
            status, body = self._tools_call(name, raw, {"board_id": self.board.id})
            self.assertEqual(status, 200)
            self.assertEqual(self._result(body)["structuredContent"]["result"]["error"]["code"], "board_not_found")

    def test_both_tools_spend_the_compute_bucket(self):
        for name in ("board_flow_metrics", "aging_cards", "needs_attention", "throughput_forecast"):
            with self.subTest(tool=name), override_settings(
                MCP_THROTTLE_READ_RATE="9999/min", MCP_THROTTLE_COMPUTE_RATE="1/min",
            ):
                cache.clear()
                args = {"board_id": self.board.id, **({"cards": 5} if name == "throughput_forecast" else {})}
                _, body = self._tools_call(name, self.raw_token, args)
                self.assertNotIn("error", self._result(body)["structuredContent"]["result"])
                _, body = self._tools_call(name, self.raw_token, args)
                self.assertEqual(self._result(body)["structuredContent"]["result"]["error"]["code"], "throttled")



class McpCoveragePinTests(SimpleTestCase):
    """Every MCP tool that replays a board's history opens the analytics gate (#2428)."""

    LOAD_CALL = re.compile(r"flow_metrics\.load_|_load_flow\(|_load_range_flow\(")

    def test_every_tool_that_loads_flow_history_opens_a_slot(self):
        loaders = {
            name: inspect.getsource(member)
            for name, member in vars(tools).items()
            if inspect.isfunction(member) and member.__module__ == tools.__name__
            and self.LOAD_CALL.search(inspect.getsource(member))
        }
        self.assertTrue(loaders, "the pin found no tool that loads flow history; it is stale")
        # A helper that loads is covered only through its callers, so those must hold the slot too.
        for name in list(loaders):
            for other, member in vars(tools).items():
                if inspect.isfunction(member) and member.__module__ == tools.__name__ and other != name \
                        and re.search(rf"\b{re.escape(name)}\(", inspect.getsource(member)):
                    loaders.setdefault(other, inspect.getsource(member))
        for name, source in loaders.items():
            with self.subTest(tool=name):
                self.assertIn("analytics_slot(", source, "a tool that replays history must take analytics_slot")


@override_settings(ANALYTICS_MAX_CONCURRENT=1)
class FlowToolsAdmissionTests(McpFlowFixture):
    """The flow tools are admitted through the analytics gate and never wait for it (#2428)."""

    TOOLS = (("board_flow_metrics", {}), ("aging_cards", {}), ("throughput_forecast", {"cards": 5}))

    def setUp(self):
        super().setUp()
        self.seed_completed()

    def tearDown(self):
        from boards.services import analytics_admission

        self.assertEqual(analytics_admission.occupancy(), (0, 0, {}))

    def test_busy_is_a_coded_error_without_waiting(self):
        from boards.services import analytics_admission

        other = self.member("viewer", name="flow_2428_other")
        real_admit = analytics_admission._admit
        with analytics_admission.analytics_slot(other, board_id=self.board.pk, endpoint="test"):
            for tool, extra in self.TOOLS:
                with self.subTest(tool=tool), mock.patch.object(
                    analytics_admission, "_admit", side_effect=real_admit,
                ) as admit:
                    result = self.call(tool, board_id=self.board.pk, **extra)
                    self.assertEqual(result, {"error": analytics_admission.AnalyticsBusy().body()})
                    self.assertIs(admit.call_args.args[1], False)

    def test_too_large_is_a_coded_error(self):
        from boards.services import analytics_admission

        with override_settings(ANALYTICS_MAX_MOVEMENTS=1):
            for tool, extra in self.TOOLS:
                with self.subTest(tool=tool):
                    result = self.call(tool, board_id=self.board.pk, **extra)
                    self.assertEqual(result, {"error": analytics_admission.AnalyticsTooLarge().body()})

    def test_over_the_time_bound_is_a_coded_error(self):
        from boards.services import analytics_admission

        # A zero budget puts the deadline at admission: the first query is refused.
        with mock.patch.object(analytics_admission, "time_budget", return_value=0):
            for tool, extra in self.TOOLS:
                with self.subTest(tool=tool):
                    result = self.call(tool, board_id=self.board.pk, **extra)
                    self.assertEqual(result, {"error": analytics_admission.AnalyticsTimedOut().body()})
        self.assertEqual(analytics_admission.occupancy(), (0, 0, {}))

    @override_settings(ANALYTICS_MAX_CONCURRENT=5)
    def test_every_token_of_one_user_shares_the_per_user_cap(self):
        # The key is user.pk, and every PAT of a user resolves to the same user,
        # so two tokens cannot double one user's in-flight allowance.
        from boards.services import analytics_admission

        twin = User.objects.get(pk=self.user.pk)
        with analytics_admission.analytics_slot(self.user, board_id=self.board.pk, endpoint="test"):
            with analytics_admission.analytics_slot(twin, board_id=self.board.pk, endpoint="test"):
                result = self.call("board_flow_metrics", user=twin, board_id=self.board.pk)
                self.assertEqual(result["error"]["code"], "analytics_busy")
                other = self.member("viewer", name="flow_2428_free")
                self.assertNotIn("error", self.call("board_flow_metrics", user=other, board_id=self.board.pk))

    def test_unknown_board_is_board_not_found_even_when_busy(self):
        from boards.services import analytics_admission

        other = self.member("viewer", name="flow_2428_other")
        with analytics_admission.analytics_slot(other, board_id=self.board.pk, endpoint="test"):
            self.assertEqual(self.call("board_flow_metrics", board_id=999_999)["error"]["code"], "board_not_found")

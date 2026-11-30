"""The overview computes what its sections share once, and returns the same bytes (#2784)."""
import datetime
import gc
import weakref
from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext

from boards.models import Card
from boards.services import flow_grouping
from boards.services import flow_metrics as fm
from boards.tests.test_flow_metrics import EndpointFixture
from boards.tests.test_flow_range_narrowing_2425 import AgedBoardMixin

VARIANTS = (
    {}, {"group_by": "swimlane"}, {"group_by": "label"}, {"limit": "2", "group_by": "swimlane"},
    {"days": "365"},
)


class _Forgetful(dict):
    """A ``BoardFlow.memo`` that never finds anything: the computation without sharing."""

    def __contains__(self, key):
        return False

    def get(self, key, default=None):
        return default

    def setdefault(self, key, default=None):
        self[key] = default
        return default


class OverviewMemoTests(AgedBoardMixin, EndpointFixture):
    def setUp(self):
        super().setUp()
        self.now = datetime.datetime(2026, 11, 18, 12, 0, tzinfo=datetime.timezone.utc)
        self.aged_board()
        Card.objects.filter(board=self.board).update(assignee=self.user_for_assignment())
        self.loaded = []

    def user_for_assignment(self):
        return self.board.memberships.select_related("user").first().user

    def get(self, params, memo_class=dict):
        def spy(*args, _real=fm.load_cumulative_flow, **kwargs):
            flow = _real(*args, **kwargs)
            flow.memo = memo_class()
            self.loaded.append(flow)
            return flow

        with (
            mock.patch("django.utils.timezone.now", return_value=self.now),
            mock.patch.object(fm, "load_cumulative_flow", side_effect=spy),
        ):
            resp = self.client.get(self.url("overview"), params)
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.content

    def test_sharing_does_not_change_a_byte_of_the_response(self):
        for params in VARIANTS:
            with self.subTest(params=params):
                self.assertEqual(self.get(params), self.get(params, _Forgetful))

    def test_cycle_time_runs_once_per_request(self):
        for params in ({}, {"group_by": "label"}, {"group_by": "swimlane"}):
            with self.subTest(params=params), mock.patch.object(fm, "_cycle_time", wraps=fm._cycle_time) as runs:
                self.get(params)
                # A group's own sub-flow is a different set of cards; the
                # request's flow is computed once for all three sections.
                self.assertEqual([c.args[0] is self.loaded[-1] for c in runs.call_args_list].count(True), 1)

    def test_one_ranking_and_one_grouped_flow_per_anchor(self):
        for by, instances in (("label", 1), ("swimlane", 3)):
            with (
                self.subTest(by=by),
                mock.patch.object(flow_grouping, "_rank_groups", wraps=flow_grouping._rank_groups) as ranks,
                mock.patch.object(
                    flow_grouping.GroupedFlow, "__init__", autospec=True,
                    side_effect=flow_grouping.GroupedFlow.__init__,
                ) as built,
            ):
                self.get({"group_by": by})
                self.assertEqual(ranks.call_count, 1)
                self.assertEqual(built.call_count, instances)

    def test_blocked_relations_and_assignees_are_read_once(self):
        with CaptureQueriesContext(connection) as ctx:
            self.get({})
        sql = [q["sql"] for q in ctx.captured_queries]
        self.assertEqual(len([s for s in sql if 'FROM "card_relations"' in s]), 1, sql)
        # The request's own authentication reads one user by id; the assignees are read by ``IN``.
        self.assertEqual(len([s for s in sql if '"users"."id" IN' in s]), 1, sql)

    def test_a_grouped_sub_flow_has_its_own_memo_and_callers_get_copies(self):
        flow = fm.load_board_flow(self.board, now=self.now)
        flow_range = fm.rolling_range(365, now=self.now, zone=fm.zone_of(self.board))
        first = fm.cycle_time(flow, flow_range)
        self.assertGreater(first["sample_size"], 0)
        first["samples"][0]["group_keys"] = ["x"]
        first["samples"].clear()
        again = fm.cycle_time(flow, flow_range)
        self.assertEqual(len(again["samples"]), again["sample_size"])
        self.assertNotIn("group_keys", again["samples"][0])
        empty = flow_grouping.dataclasses.replace(flow, cards=[])
        self.assertEqual(empty.memo, {})
        self.assertEqual(fm.cycle_time(empty, flow_range)["sample_size"], 0)

    def test_a_grouped_flow_is_freed_without_the_cyclic_collector(self):
        flow = fm.load_board_flow(self.board, now=self.now)
        flow_range = fm.rolling_range(365, now=self.now, zone=fm.zone_of(self.board))
        grouping = flow_grouping.load_grouping(self.board, flow, "label")
        flow_grouping.grouped_flow(flow, flow_range, grouping, flow_grouping.CURRENT)
        alive = weakref.ref(flow)
        gc.disable()
        self.addCleanup(gc.enable)
        del flow
        self.assertIsNone(alive())

    def test_blocked_card_ids_reads_a_card_the_first_call_did_not_cover(self):
        flow = fm.load_board_flow(self.board, now=self.now)
        live = fm._live_wip(flow)
        done = next(c for c in flow.cards if c not in live)
        Card.objects.filter(pk=done.id).update(blocked_at=self.now)
        done.blocked_at = self.now
        fm.blocked_card_ids(flow, live[:1])
        self.assertEqual(fm.blocked_card_ids(flow, [done]), {done.id})

    def test_card_directory_keeps_the_flow_order_whatever_order_it_is_asked_in(self):
        flow = fm.load_board_flow(self.board, now=self.now)
        uids = [card.uid for card in flow.cards]
        self.assertGreater(len(uids), 1)
        self.assertEqual([c["uid"] for c in fm.card_directory(flow, uids[::-1])], uids)

    def test_blocked_card_ids_returns_only_the_subset_asked_for(self):
        flow = fm.load_board_flow(self.board, now=self.now)
        first, second = fm._live_wip(flow)[:2]
        Card.objects.filter(pk__in=[first.id, second.id]).update(blocked_at=self.now)
        first.blocked_at = second.blocked_at = self.now
        self.assertEqual(fm.blocked_card_ids(flow, [first, second]), {first.id, second.id})
        self.assertEqual(fm.blocked_card_ids(flow, [first]), {first.id})

"""Analytics correctness gaps (#2788, items a, c, d and e).

(a) History's ``moved_after``/``moved_before`` read days in the board's
    ``time_zone`` (UTC when null), the days the flow metrics bucket in.
(c) A card whose ``archived_at`` was cleared without an ``unarchived``
    movement has no open visit; Current dwell counts it in
    ``excluded_incomplete_history`` instead of dropping it silently.
(d) The combinations nothing pinned: the commitment point with a reopen, with
    ``group_by``, with ``metrics/swimlanes`` (MCP: mcp_server/tests/
    test_mcp_analytics_2788.py); a filter with the same-dimension breakdown; and
    the three query serializers built without context (#1075).
(e) The additive alignments: an empty ``days=`` on ``analytics/``, its
    ``blocked.reason_count``, the ``movements`` id-filter message and schema.
"""
import datetime

from drf_spectacular.generators import SchemaGenerator
from rest_framework.test import APIClient

from boards.models import (
    Board, Card, CardBlock, CustomFieldDefinition, Label, Swimlane, SwimlaneCustomFieldDefinition,
)
from boards.services import flow_metrics as fm
from boards.tests.test_flow_commitment_point import CommitmentFixture
from boards.tests.test_flow_metrics import ARCHIVED, UNARCHIVED, EndpointFixture, FlowFixture
from boards.views.analytics import (
    AnalyticsFilterQuerySerializer,
    GroupedFlowMetricsQuerySerializer,
    SwimlaneComparisonQuerySerializer,
    _local_day_start,
)

UTC = datetime.timezone.utc


class MovementsDayFilterZoneTests(FlowFixture):
    """A move at 09:00 on 2 June in Auckland is 21:00 on 1 June in UTC."""

    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.card_ = self.card(self.backlog, created=100)
        mv = self.row(self.card_, self.backlog, self.doing, 0)
        # 2026-06-02 09:00 NZST (UTC+12) == 2026-06-01 21:00 UTC.
        self.moved_at = datetime.datetime(2026, 6, 1, 21, 0, tzinfo=UTC)
        type(mv).objects.filter(pk=mv.pk).update(moved_at=self.moved_at)

    def _ids(self, **params):
        r = self.client.get(f"/api/v1/boards/{self.board.pk}/movements/", params)
        self.assertEqual(r.status_code, 200, r.content)
        return [m["id"] for m in r.json()["results"] if m["to_column"] == self.doing.pk]

    def test_a_board_zone_reads_its_local_day(self):
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Auckland")
        self.assertEqual(len(self._ids(moved_after="2026-06-02", moved_before="2026-06-02")), 1)
        self.assertEqual(self._ids(moved_after="2026-06-01", moved_before="2026-06-01"), [])
        # Only moved_after / only moved_before keep the same edges.
        self.assertEqual(len(self._ids(moved_after="2026-06-02")), 1)
        self.assertEqual(self._ids(moved_after="2026-06-03"), [])
        self.assertEqual(len(self._ids(moved_before="2026-06-02")), 1)
        self.assertEqual(self._ids(moved_before="2026-06-01"), [])

    def test_the_drill_and_history_agree_on_the_day(self):
        """The cumulative-flow day the move lands on is the History day that lists it."""
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Auckland")
        self.board.refresh_from_db()
        local_day = self.moved_at.astimezone(fm.zone_of(self.board)).date()
        self.assertEqual(local_day, datetime.date(2026, 6, 2))
        iso = local_day.isoformat()
        self.assertEqual(len(self._ids(moved_after=iso, moved_before=iso)), 1)

    def test_a_null_zone_keeps_utc_days(self):
        self.assertEqual(len(self._ids(moved_after="2026-06-01", moved_before="2026-06-01")), 1)
        self.assertEqual(self._ids(moved_after="2026-06-02", moved_before="2026-06-02"), [])

    def test_day_start_is_built_from_the_wall_clock(self):
        auckland = fm.zone_of(Board(time_zone="Pacific/Auckland"))
        self.assertEqual(
            _local_day_start(datetime.date(2026, 6, 2), auckland), datetime.datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        )
        # NZDT (UTC+13) in January.
        self.assertEqual(
            _local_day_start(datetime.date(2026, 1, 2), auckland), datetime.datetime(2026, 1, 1, 11, 0, tzinfo=UTC),
        )
        self.assertEqual(_local_day_start(datetime.date(2026, 6, 2), UTC), datetime.datetime(2026, 6, 2, tzinfo=UTC))
        # Out of range near date.min: no bound, which matches every row.
        self.assertIsNone(_local_day_start(datetime.date.min, auckland))

    def test_extreme_dates_still_answer_200(self):
        Board.objects.filter(pk=self.board.pk).update(time_zone="Pacific/Auckland")
        self.assertEqual(len(self._ids(moved_after="0001-01-01", moved_before="9999-12-31")), 1)
        Board.objects.filter(pk=self.board.pk).update(time_zone="America/Los_Angeles")
        self.assertEqual(len(self._ids(moved_after="0001-01-01", moved_before="9999-12-31")), 1)


class RestoredWithoutRecordTests(FlowFixture):
    def test_a_card_unarchived_without_a_movement_counts_as_excluded(self):
        twin = self.path(self.backlog, 20, self.doing, 10)
        card = self.path(self.backlog, 20, self.doing, 10, archived=5)
        # Restored around the service: archived_at cleared, no unarchived row.
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        dwell = fm.current_dwell(self.flow())
        samples = self.by_card(dwell)
        self.assertIn(twin.uid, samples)
        self.assertNotIn(card.uid, samples)
        self.assertEqual(dwell["excluded_incomplete_history"], 1)

    def test_a_recorded_restore_is_sampled_and_not_excluded(self):
        card = self.path(self.backlog, 20, self.doing, 10, archived=5)
        self.row(card, self.doing, self.doing, 2, UNARCHIVED)
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        dwell = fm.current_dwell(self.flow())
        self.assertIn(card.uid, self.by_card(dwell))
        self.assertEqual(dwell["excluded_incomplete_history"], 0)

    def test_archived_done_and_historyless_cards_are_unchanged(self):
        self.path(self.backlog, 20, self.doing, 10, archived=5)  # still archived
        done = self.path(self.backlog, 20, self.done, 10, archived=5)
        Card.objects.filter(pk=done.pk).update(archived_at=None)  # in done: no dwell
        self.card(self.doing, created=10)  # imported, no history
        self.assertEqual(fm.current_dwell(self.flow())["excluded_incomplete_history"], 0)

    def test_an_archive_row_on_a_live_card_is_the_case_regardless_of_kind(self):
        card = self.path(self.backlog, 20, self.doing, 10)
        self.row(card, self.doing, self.doing, 3, ARCHIVED)
        self.assertEqual(fm.current_dwell(self.flow())["excluded_incomplete_history"], 1)


class HeatmapAgeExcludedTests(EndpointFixture):
    """The heatmap's Age mode reports the cards current dwell leaves out (#2834)."""

    def heatmap(self, **params):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", params)
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.json()

    def test_a_restored_card_without_a_record_is_counted_like_mcp_aging_cards(self):
        self.path(self.backlog, 20, self.doing, 10)
        card = self.path(self.backlog, 20, self.doing, 10, archived=5)
        self.assertEqual(self.heatmap()["age_excluded_incomplete_history"], 0)
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        self.assertEqual(self.heatmap()["age_excluded_incomplete_history"], 1)
        # The same count, under the same filters, as current_dwell (and so MCP aging_cards, #2828).
        self.assertEqual(fm.current_dwell(fm.load_board_flow(self.board, now=self.now))["excluded_incomplete_history"], 1)

    def test_the_count_follows_the_swimlane_filter(self):
        card = self.path(self.backlog, 20, self.doing, 10, archived=5)
        Card.objects.filter(pk=card.pk).update(archived_at=None)
        self.assertEqual(self.heatmap(swimlane_id=self.lane.id)["age_excluded_incomplete_history"], 1)
        self.assertEqual(self.heatmap(swimlane_id=self.other_lane.id)["age_excluded_incomplete_history"], 0)

# ── (d) Untested combinations ────────────────────────────────────────────────


class CommitmentReopenTests(CommitmentFixture):
    """A reopened card keeps its first commitment and first completion (#2050 x reopen)."""

    def test_cycle_time_ends_at_the_first_completion(self):
        card = self.path(self.backlog, 30, self.review, 25, self.done, 20, self.review, 15, self.done, 10)
        self.commit_at(self.review)
        self.assertAlmostEqual(self.cycle()[card.uid], 5.0)

    def test_a_reopened_card_ages_from_when_it_left_done(self):
        card = self.path(self.backlog, 30, self.review, 25, self.done, 20, self.review, 15)
        self.commit_at(self.review)
        self.assertAlmostEqual(self.ages()[card.uid], 15.0)


class CommitmentEndpointTests(EndpointFixture):
    """The commitment point through ``group_by`` and ``metrics/swimlanes`` (#2788 d)."""

    def setUp(self):
        super().setUp()
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=self.review.uid)
        # Seven cards per lane: 10 days in progress by the default rule, 5 from Review.
        for lane in (self.lane, self.other_lane):
            for _ in range(7):
                self.path(self.backlog, 30, self.doing, 20, self.review, 15, self.done, 10, lane=lane)

    def get(self, metric, **params):
        resp = self.client.get(self.url(metric), params)
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp.json()

    def test_group_by_reads_the_commitment_point(self):
        plain = self.get("cycle-time")
        grouped = self.get("cycle-time", group_by="swimlane")
        self.assertEqual(grouped["definition"], fm.COMMITMENT_DEFINITIONS["cycle_time"])
        self.assertEqual({s["value_days"] for s in grouped["samples"]}, {5.0})
        groups = {g["key"]: g for g in grouped["grouping"]["groups"]}
        self.assertEqual(set(groups), {str(self.lane.id), str(self.other_lane.id)})
        for group in groups.values():
            self.assertEqual(group["sample_size"], 7)
            self.assertEqual(group["percentiles"]["p50"], plain["percentiles"]["p50"])

    def test_swimlane_comparison_reads_the_commitment_point(self):
        body = self.get("swimlanes")
        self.assertEqual(body["board"]["median_days"], 5.0)
        for row in body["swimlanes"]:
            self.assertEqual((row["finished"], row["median_days"]), (7, 5.0), row)
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=None)
        self.assertEqual(self.get("swimlanes")["board"]["median_days"], 10.0)


class SameDimensionFilterTests(EndpointFixture):
    """A ``label_id`` filter with ``group_by=label`` (the swimlane pair is pinned in test_flow_metrics)."""

    def test_label_filter_with_label_grouping_keeps_only_the_filtered_cards(self):
        picked = Label.objects.create(board=self.board, name="picked")
        also = Label.objects.create(board=self.board, name="also")
        elsewhere = Label.objects.create(board=self.board, name="elsewhere")
        for _ in range(3):
            self.path(self.backlog, 20, self.doing, 10).labels.add(picked)
        self.path(self.backlog, 20, self.doing, 10).labels.add(picked, also)
        for _ in range(4):
            self.path(self.backlog, 20, self.doing, 10).labels.add(elsewhere)
        resp = self.client.get(self.url("wip-age"), {"label_id": picked.id, "group_by": "label"})
        self.assertEqual(resp.status_code, 200, resp.content)
        groups = {g["key"]: g["sample_size"] for g in resp.json()["grouping"]["groups"]}
        # Every filtered card is in the filter's own group; a co-label still groups
        # the one card that carries it; a label only on filtered-out cards is absent.
        self.assertEqual(groups, {str(picked.id): 4, str(also.id): 1})


# ── (d) Absent-context construction (#1075 rule) ─────────────────────────────


class AnalyticsQuerySerializerAbsentContextTests(EndpointFixture):
    """Built without ``context``, each serializer raises rather than skip a board check."""

    def test_filter_serializer_without_a_board_raises(self):
        for data in ({"swimlane_id": self.lane.id}, {"label_id": 1}):
            with self.subTest(data=data), self.assertRaises(KeyError):
                AnalyticsFilterQuerySerializer(data=data).is_valid()

    def test_filter_serializer_with_a_board_checks_ownership(self):
        other = Board.objects.create(name="Other", owner=self.user)
        foreign = Swimlane.objects.create(board=other, name="Foreign", position=0)
        ok = AnalyticsFilterQuerySerializer(data={"swimlane_id": self.lane.id}, context={"board": self.board})
        self.assertTrue(ok.is_valid(), ok.errors)
        bad = AnalyticsFilterQuerySerializer(data={"swimlane_id": foreign.id}, context={"board": self.board})
        self.assertFalse(bad.is_valid())

    def test_grouped_serializer_without_a_board_raises(self):
        field = CustomFieldDefinition.objects.create(
            board=self.board, name="Team", position=0, field_type=CustomFieldDefinition.FieldType.DROPDOWN,
        )
        for data in (
            {"group_by": "custom_field", "group_by_field_id": field.id},
            {"swimlane_id": self.lane.id},
            {"from_date": "2026-06-01"},
        ):
            with self.subTest(data=data), self.assertRaises(KeyError):
                GroupedFlowMetricsQuerySerializer(data=data).is_valid()
        populated = GroupedFlowMetricsQuerySerializer(
            data={"group_by": "custom_field", "group_by_field_id": field.id}, context={"board": self.board},
        )
        self.assertTrue(populated.is_valid(), populated.errors)

    def test_swimlane_comparison_without_a_role_raises(self):
        field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Tier", position=0,
            field_type=SwimlaneCustomFieldDefinition.FieldType.DROPDOWN, is_admin_only=True,
        )
        data = {"group_by_field_id": field.id}
        with self.assertRaises(KeyError):
            SwimlaneComparisonQuerySerializer(data=data).is_valid()
        # A board but no role: the admin-only filter cannot be decided, so it raises.
        with self.assertRaises(KeyError):
            SwimlaneComparisonQuerySerializer(data=data, context={"board": self.board}).is_valid()
        member = SwimlaneComparisonQuerySerializer(data=data, context={"board": self.board, "role": "member"})
        self.assertFalse(member.is_valid())
        admin = SwimlaneComparisonQuerySerializer(data=data, context={"board": self.board, "role": "admin"})
        self.assertTrue(admin.is_valid(), admin.errors)


# ── (e) Additive alignments ──────────────────────────────────────────────────


class AnalyticsAlignmentTests(EndpointFixture):
    def analytics(self, query=""):
        return self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/{query}")

    def test_an_empty_days_reads_as_absent(self):
        resp = self.analytics("?days=")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["days"], 30)
        self.assertEqual(self.analytics().json()["days"], 30)

    def test_blocked_reason_count_reports_reasons_past_the_cut(self):
        card = self.path(self.backlog, 20, self.doing, 15)
        for n in range(fm.TOP_BLOCK_REASONS + 3):
            CardBlock.objects.create(
                card=card, board=self.board, column=self.doing, reason=f"Reason {n}",
                blocked_at=self.ago(10 - n * 0.1), unblocked_at=self.ago(9.95 - n * 0.1),
            )
        blocked = self.analytics().json()["blocked"]
        self.assertEqual(len(blocked["top_reasons"]), fm.TOP_BLOCK_REASONS)
        self.assertEqual(blocked["reason_count"], fm.TOP_BLOCK_REASONS + 3)

    def test_an_empty_board_has_a_zero_reason_count(self):
        blocked = self.analytics().json()["blocked"]
        self.assertEqual((blocked["top_reasons"], blocked["reason_count"]), ([], 0))

    def test_movements_id_filters_say_integer_and_still_accept_zero(self):
        url = f"/api/v1/boards/{self.board.pk}/movements/"
        for param in ("swimlane_id", "to_column_id", "moved_by_id", "parent_id"):
            with self.subTest(param=param):
                resp = self.client.get(url, {param: "abc"})
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertEqual(resp.json()["detail"], f"{param} must be an integer.")
        # Unchanged: 0 and negatives are integers that match nothing, never a 400.
        self.assertEqual(self.client.get(url, {"swimlane_id": "0"}).status_code, 200)
        self.assertEqual(self.client.get(url, {"moved_by_id": "-3"}).status_code, 200)

    def test_movements_schema_documents_export(self):
        schema = SchemaGenerator().get_schema(request=None, public=True)
        operation = schema["paths"]["/api/v1/boards/{id}/movements/"]["get"]
        self.assertIn("export", {p["name"] for p in operation["parameters"]})
        self.assertTrue({"400", "403", "429"} <= set(operation["responses"]))
        analytics = schema["paths"]["/api/v1/boards/{id}/analytics/"]["get"]
        self.assertIn("200", analytics["responses"])

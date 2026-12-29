"""Computed values: per-board aggregates over a card number field (#1851).

Grouped by what can break:

* ``ComputedValueEvaluationTests`` — each aggregate, empty swimlane, unset and
  non-numeric values, archived cards, card scopes, shown cards ("follow the
  filter") and whole-lane scope.
* ``ComputedValueCrudTests`` — create, default label, validation, reorder, cap.
* ``ComputedValueRbacTests`` — member and viewer read-only, outsider 404,
  cross-board ids.
* ``ComputedValueAbsentInputTests`` — guards that deny when their input is
  absent (#1075).
* ``ComputedValueBroadcastTests`` — every definition write sends its event
  after commit, in the ``{event, data}`` shape.
* ``ComputedValueQueryCountTests`` — the results read is a fixed query count.
"""

from unittest.mock import patch

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import serializers as drf_serializers
from rest_framework.test import APIClient

from boards.models import (
    Board, BoardMembership, ComputedValueDefinition, CustomFieldDefinition, CustomFieldValue, Label,
)
from boards.serializers import ComputedValueDefinitionSerializer
from boards.services import computed_values
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane, _make_user,
)

A = ComputedValueDefinition.Aggregate
S = ComputedValueDefinition.CardScope
F = CustomFieldDefinition.FieldType


class ComputedValueTestBase(TestCase):
    def setUp(self):
        self._patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = self._patcher.start()
        self.addCleanup(self._patcher.stop)
        self.admin = _make_user("cv_admin")
        self.board = _make_board(self.admin, name="CV Board")
        self.todo = _make_column(self.board, "Todo", 0)
        self.done = _make_column(self.board, "Done", 1, is_done=True)
        self.north = _make_swimlane(self.board, "North", 0)
        self.south = _make_swimlane(self.board, "South", 1)
        self.empty = _make_swimlane(self.board, "Empty", 2)
        self.seats = CustomFieldDefinition.objects.create(
            board=self.board, name="Seats", field_type=F.NUMBER, position=0,
        )
        self.notes = CustomFieldDefinition.objects.create(
            board=self.board, name="Notes", field_type=F.TEXT, position=1,
        )
        self.member = _make_user("cv_member")
        _make_membership(self.board, self.member, role=BoardMembership.Role.MEMBER)
        self.viewer = _make_user("cv_viewer")
        _make_membership(self.board, self.viewer, role=BoardMembership.Role.VIEWER)
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.base = f"/api/v1/boards/{self.board.id}/computed-values/"

    def card(self, lane, seats=None, column=None, **kwargs):
        card = _make_card(column or self.todo, lane, **kwargs)
        if seats is not None:
            CustomFieldValue.objects.create(
                card=card, field_definition=self.seats, value=str(seats),
            )
        return card

    def define(self, aggregate=A.SUM, field="seats", **kwargs):
        field_obj = self.seats if field == "seats" else field
        position = ComputedValueDefinition.objects.filter(board=self.board).count()
        return ComputedValueDefinition.objects.create(
            board=self.board, aggregate=aggregate, field=field_obj,
            position=position, label=kwargs.pop("label", "x"), **kwargs,
        )

    def results(self, user=None, **params):
        if user is not None:
            self.client.force_authenticate(user)
        return self.client.get(self.base + "results/", params)

    def lane(self, response, definition, swimlane):
        for result in response.data:
            if result["id"] == definition.id:
                return next(entry for entry in result["lanes"] if entry["swimlane_id"] == swimlane.id)
        raise AssertionError("definition missing from results")


class ComputedValueEvaluationTests(ComputedValueTestBase):
    def setUp(self):
        super().setUp()
        self.c1 = self.card(self.north, 10)
        self.c2 = self.card(self.north, "2.5")
        self.c3 = self.card(self.north)  # unset
        self.c4 = self.card(self.south, 7)

    def test_each_aggregate(self):
        expected = {A.SUM: 12.5, A.AVERAGE: 6.25, A.MIN: 2.5, A.MAX: 10, A.COUNT: 2}
        defs = {agg: self.define(agg) for agg in expected}
        response = self.results()
        self.assertEqual(response.status_code, 200)
        for agg, value in expected.items():
            entry = self.lane(response, defs[agg], self.north)
            self.assertEqual(entry["value"], value, agg)
            self.assertEqual(entry["cards"], 3)
            self.assertEqual(entry["without_number"], 1)

    def test_whole_numbers_are_ints(self):
        d = self.define(A.SUM)
        self.assertEqual(self.lane(self.results(), d, self.south)["value"], 7)
        self.assertIsInstance(self.lane(self.results(), d, self.south)["value"], int)

    def test_empty_swimlane_is_null_but_count_is_zero(self):
        total, count = self.define(A.SUM), self.define(A.COUNT)
        response = self.results()
        self.assertIsNone(self.lane(response, total, self.empty)["value"])
        self.assertEqual(self.lane(response, count, self.empty)["value"], 0)

    def test_non_numeric_value_is_skipped_and_counted(self):
        CustomFieldValue.objects.filter(card=self.c4).update(value="seven")
        d = self.define(A.SUM)
        entry = self.lane(self.results(), d, self.south)
        self.assertIsNone(entry["value"])
        self.assertEqual(entry["without_number"], 1)

    def test_field_retyped_away_from_number_counts_no_numbers(self):
        d = self.define(A.SUM)
        CustomFieldDefinition.objects.filter(pk=self.seats.pk).update(field_type=F.TEXT)
        self.assertIsNone(self.lane(self.results(), d, self.north)["value"])

    def test_archived_cards_are_excluded(self):
        self.c1.archived_at = timezone.now()
        self.c1.save(update_fields=["archived_at"])
        d = self.define(A.SUM)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 2.5)
        # Also assert on results that depend on the card query itself, so the
        # card query's own archived filter is proven (not only the value query's).
        count_all = self.define(A.COUNT, field=None)
        count_numbers = self.define(A.COUNT)
        results = self.results()
        self.assertEqual(self.lane(results, count_all, self.north)["value"], 2)
        self.assertEqual(self.lane(results, count_numbers, self.north)["value"], 1)

    def test_count_without_field_counts_cards(self):
        d = self.define(A.COUNT, field=None)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 3)

    def test_open_scope_skips_done_columns(self):
        self.card(self.north, 100, column=self.done)
        d = self.define(A.SUM, card_scope=S.OPEN)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 12.5)

    def test_label_scope(self):
        urgent = Label.objects.create(board=self.board, name="urgent")
        self.c1.labels.add(urgent)
        d = self.define(A.SUM, card_scope=S.LABEL, scope_label=urgent)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 10)

    def test_columns_scope(self):
        self.card(self.north, 100, column=self.done)
        d = self.define(A.SUM, card_scope=S.COLUMNS, scope_column_ids=[self.done.id])
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 100)

    def test_follow_filter_counts_shown_cards_only(self):
        d = self.define(A.SUM)
        response = self.results(cards=f"{self.c1.id},{self.c4.id}")
        self.assertEqual(self.lane(response, d, self.north)["value"], 10)
        self.assertTrue(response.data[0]["shown_only"])

    def test_hidden_is_the_complement_of_cards(self):
        d = self.define(A.SUM)
        response = self.results(hidden=str(self.c1.id))
        self.assertEqual(self.lane(response, d, self.north)["value"], 2.5)

    def test_whole_lane_ignores_shown_cards(self):
        d = self.define(A.SUM, filter_mode=ComputedValueDefinition.FilterMode.WHOLE_LANE)
        response = self.results(cards=str(self.c1.id))
        self.assertEqual(self.lane(response, d, self.north)["value"], 12.5)
        self.assertFalse(response.data[0]["shown_only"])

    def test_shown_ids_from_another_board_match_nothing(self):
        other = _make_board(self.admin, name="Other")
        lane = _make_swimlane(other, "L", 0)
        foreign = _make_card(_make_column(other, "C", 0), lane)
        d = self.define(A.COUNT, field=None)
        response = self.results(cards=str(foreign.id))
        self.assertEqual(self.lane(response, d, self.north)["value"], 0)

    def test_bad_card_ids_are_400(self):
        self.define()
        self.assertEqual(self.results(cards="1,x").status_code, 400)
        self.assertEqual(self.results(cards="1", hidden="2").status_code, 400)
        too_many = ",".join(str(i) for i in range(1, 1002))
        self.assertEqual(self.results(cards=too_many).status_code, 400)
        self.assertEqual(self.results(hidden=too_many).status_code, 400)

    def test_exactly_the_id_limit_is_one_request(self):
        """#2859: the client falls back only past 1,000 ids on both sides, so 1,000 must be served."""
        self.define()
        at_limit = ",".join(str(i) for i in range(1, 1001))
        self.assertEqual(self.results(cards=at_limit).status_code, 200)
        self.assertEqual(self.results(hidden=at_limit).status_code, 200)

    def test_no_definitions_is_an_empty_list(self):
        self.assertEqual(self.results().data, [])

    def test_parse_number(self):
        self.assertEqual(computed_values.parse_number(" 3.50 "), computed_values.Decimal("3.50"))
        for raw in (None, "", "abc", "NaN", "Infinity"):
            self.assertIsNone(computed_values.parse_number(raw), raw)

    def test_parse_number_bound_is_ten_to_the_fifteenth(self):
        D = computed_values.Decimal
        self.assertEqual(computed_values.parse_number("9.9e14"), D("9.9e14"))
        self.assertEqual(computed_values.parse_number("-9.9e14"), D("-9.9e14"))
        for raw in ("1e15", "9.9e15", "-1e15", "1e999999999"):
            self.assertIsNone(computed_values.parse_number(raw), raw)


class ComputedValueCrudTests(ComputedValueTestBase):
    def test_create_derives_label_and_appends(self):
        self.define(label="First")
        response = self.client.post(
            self.base, {"aggregate": "sum", "field": self.seats.id}, format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["label"], "Seats total")
        self.assertEqual(response.data["position"], 1)
        self.assertEqual(response.data["filter_mode"], "follow")
        self.assertEqual(response.data["placement"], "swimlane")

    def test_label_is_capped_at_24(self):
        response = self.client.post(
            self.base, {"aggregate": "sum", "field": self.seats.id, "label": "x" * 25},
            format="json",
        )
        self.assertEqual(response.status_code, 400)

    def test_non_number_field_is_rejected(self):
        response = self.client.post(
            self.base, {"aggregate": "sum", "field": self.notes.id}, format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("field", response.data)

    def test_sum_without_field_is_rejected_count_without_field_is_not(self):
        self.assertEqual(self.client.post(self.base, {"aggregate": "sum"}, format="json").status_code, 400)
        response = self.client.post(self.base, {"aggregate": "count"}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["label"], "Card count")

    def test_scope_requires_its_input(self):
        r1 = self.client.post(
            self.base, {"aggregate": "count", "card_scope": "label"}, format="json",
        )
        r2 = self.client.post(
            self.base, {"aggregate": "count", "card_scope": "columns"}, format="json",
        )
        self.assertEqual((r1.status_code, r2.status_code), (400, 400))

    def test_cap_of_eight(self):
        for _ in range(ComputedValueDefinition.MAX_PER_BOARD):
            self.define()
        response = self.client.post(
            self.base, {"aggregate": "sum", "field": self.seats.id}, format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("8 of 8", str(response.data))

    def test_update_and_delete(self):
        d = self.define()
        response = self.client.patch(f"{self.base}{d.id}/", {"aggregate": "max", "label": ""}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["label"], "Highest Seats")
        self.assertEqual(self.client.delete(f"{self.base}{d.id}/").status_code, 204)
        self.assertFalse(ComputedValueDefinition.objects.filter(pk=d.pk).exists())

    def test_reorder(self):
        a, b, c = self.define(), self.define(), self.define()
        response = self.client.post(self.base + "reorder/", {"order": [c.id, a.id]}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["id"] for row in response.data], [c.id, a.id, b.id])
        self.assertEqual([row["id"] for row in self.client.get(self.base).data], [c.id, a.id, b.id])

    def test_deleting_the_field_deletes_the_definition(self):
        d = self.define()
        self.seats.delete()
        self.assertFalse(ComputedValueDefinition.objects.filter(pk=d.pk).exists())

    def test_deleting_the_scope_label_keeps_the_definition_and_counts_nothing(self):
        label = Label.objects.create(board=self.board, name="vip")
        card = self.card(self.north, 5)
        card.labels.add(label)
        d = self.define(A.COUNT, field=None, card_scope=S.LABEL, scope_label=label)
        label.delete()
        d.refresh_from_db()
        self.assertIsNone(d.scope_label_id)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 0)


class ComputedValueRbacTests(ComputedValueTestBase):
    def test_member_and_viewer_read_but_cannot_write(self):
        d = self.define()
        for user in (self.member, self.viewer):
            self.client.force_authenticate(user)
            self.assertEqual(self.client.get(self.base).status_code, 200)
            self.assertEqual(self.client.get(self.base + "results/").status_code, 200)
            body = {"aggregate": "sum", "field": self.seats.id}
            self.assertEqual(self.client.post(self.base, body, format="json").status_code, 403)
            # Invalid body still 403, not 400 (#2009).
            self.assertEqual(self.client.post(self.base, {}, format="json").status_code, 403)
            self.assertEqual(
                self.client.patch(f"{self.base}{d.id}/", {"label": "y"}, format="json").status_code, 403,
            )
            self.assertEqual(self.client.delete(f"{self.base}{d.id}/").status_code, 403)
            self.assertEqual(
                self.client.post(self.base + "reorder/", {"order": [d.id]}, format="json").status_code, 403,
            )

    def test_site_admin_without_membership_can_write(self):
        site_admin = _make_user("cv_site_admin", is_staff=True, is_superuser=True)
        self.assertFalse(BoardMembership.objects.filter(board=self.board, user=site_admin).exists())
        self.client.force_authenticate(site_admin)
        response = self.client.post(self.base, {"aggregate": "count"}, format="json")
        self.assertEqual(response.status_code, 201, response.data)

    def test_owner_without_membership_row_can_write(self):
        owner = _make_user("cv_owner_no_row")
        board = Board.objects.create(name="Owner board", owner=owner)
        self.assertFalse(BoardMembership.objects.filter(board=board, user=owner).exists())
        self.client.force_authenticate(owner)
        response = self.client.post(
            f"/api/v1/boards/{board.id}/computed-values/", {"aggregate": "count"}, format="json",
        )
        self.assertEqual(response.status_code, 201, response.data)

    def test_put_admin_succeeds_and_keeps_omitted_fields_member_denied(self):
        d = self.define(A.SUM, label="Keep me")
        url = f"{self.base}{d.id}/"
        self.client.force_authenticate(self.member)
        self.assertEqual(
            self.client.put(url, {"aggregate": "max"}, format="json").status_code, 403,
        )
        site_admin = _make_user("cv_site_admin_put", is_staff=True, is_superuser=True)
        self.client.force_authenticate(site_admin)
        response = self.client.put(url, {"aggregate": "max"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        d.refresh_from_db()
        self.assertEqual(d.aggregate, A.MAX)
        self.assertEqual(d.label, "Keep me")
        self.assertEqual(d.field_id, self.seats.id)

    def test_scope_column_id_out_of_database_range_is_400(self):
        for bad in (2**64, -1):
            response = self.client.post(
                self.base,
                {"aggregate": "count", "card_scope": "columns", "scope_column_ids": [bad]},
                format="json",
            )
            self.assertEqual(response.status_code, 400, bad)
            self.assertIn("scope_column_ids", response.data)

    def test_outsider_gets_404(self):
        d = self.define()
        self.client.force_authenticate(_make_user("cv_outsider"))
        self.assertEqual(self.client.get(self.base).status_code, 404)
        self.assertEqual(self.client.get(self.base + "results/").status_code, 404)
        self.assertEqual(self.client.get(f"{self.base}{d.id}/").status_code, 404)

    def test_anonymous_is_rejected(self):
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(self.base + "results/").status_code, (401, 403))

    def test_definition_from_another_board_is_404(self):
        other = _make_board(self.admin, name="Other")
        foreign = ComputedValueDefinition.objects.create(board=other, aggregate=A.COUNT)
        self.assertEqual(self.client.get(f"{self.base}{foreign.id}/").status_code, 404)
        self.assertEqual(self.client.delete(f"{self.base}{foreign.id}/").status_code, 404)
        self.assertTrue(ComputedValueDefinition.objects.filter(pk=foreign.pk).exists())

    def test_ids_from_another_board_are_rejected(self):
        other = _make_board(self.admin, name="Other")
        field = CustomFieldDefinition.objects.create(board=other, name="Seats", field_type=F.NUMBER)
        label = Label.objects.create(board=other, name="vip")
        column = _make_column(other, "C", 0)
        for body in (
            {"aggregate": "sum", "field": field.id},
            {"aggregate": "count", "card_scope": "label", "scope_label": label.id},
            {"aggregate": "count", "card_scope": "columns", "scope_column_ids": [column.id]},
        ):
            self.assertEqual(self.client.post(self.base, body, format="json").status_code, 400, body)

    def test_reorder_ignores_foreign_ids(self):
        other = _make_board(self.admin, name="Other")
        foreign = ComputedValueDefinition.objects.create(board=other, aggregate=A.COUNT, position=5)
        mine = self.define()
        response = self.client.post(self.base + "reorder/", {"order": [foreign.id, mine.id]}, format="json")
        self.assertEqual([row["id"] for row in response.data], [mine.id])
        foreign.refresh_from_db()
        self.assertEqual(foreign.position, 5)


class ComputedValueAbsentInputTests(ComputedValueTestBase):
    """#1075: a guard whose input is absent denies, never passes."""

    def test_serializer_without_board_context_is_invalid(self):
        serializer = ComputedValueDefinitionSerializer(
            data={"aggregate": "count"}, context={},
        )
        self.assertFalse(serializer.is_valid())

    def test_serializer_with_board_context_is_valid(self):
        serializer = ComputedValueDefinitionSerializer(
            data={"aggregate": "count"}, context={"board": self.board},
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)

    def test_label_scope_without_label_counts_nothing(self):
        self.card(self.north, 5)
        d = self.define(A.COUNT, field=None, card_scope=S.LABEL, scope_label=None)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 0)

    def test_columns_scope_without_columns_counts_nothing(self):
        self.card(self.north, 5)
        d = self.define(A.COUNT, field=None, card_scope=S.COLUMNS, scope_column_ids=[])
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 0)

    def test_unknown_scope_counts_nothing(self):
        self.card(self.north, 5)
        d = self.define(A.COUNT, field=None)
        ComputedValueDefinition.objects.filter(pk=d.pk).update(card_scope="future")
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 0)

    def test_require_admin_denies_a_missing_role(self):
        from boards.views.computed_values import ComputedValueDefinitionViewSet

        view = ComputedValueDefinitionViewSet()
        view._cached_board_role = (self.board, None)
        with self.assertRaises(Exception) as ctx:
            view._require_admin()
        self.assertEqual(ctx.exception.__class__.__name__, "PermissionDenied")

    def test_drf_validation_error_type(self):
        serializer = ComputedValueDefinitionSerializer(data={"aggregate": "count"}, context={})
        with self.assertRaises(drf_serializers.ValidationError):
            serializer.is_valid(raise_exception=True)


class ComputedValueBroadcastTests(ComputedValueTestBase):
    def events(self):
        return [call.args[1] for call in self.broadcast.call_args_list]

    def test_each_write_broadcasts_after_commit(self):
        with self.captureOnCommitCallbacks(execute=True):
            created = self.client.post(
                self.base, {"aggregate": "sum", "field": self.seats.id}, format="json",
            ).data
        self.assertEqual(self.events(), ["computed_value.created"])
        self.assertEqual(self.broadcast.call_args.args[2]["id"], created["id"])
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.patch(f"{self.base}{created['id']}/", {"label": "Seats"}, format="json")
            self.assertEqual(resp.status_code, 200)
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(self.base + "reorder/", {"order": [created["id"]]}, format="json")
            self.assertEqual(resp.status_code, 200)
        self.assertEqual(self.broadcast.call_args.args[2]["computed_values"][0]["id"], created["id"])
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.delete(f"{self.base}{created['id']}/")
            self.assertEqual(resp.status_code, 204)
        self.assertEqual(self.events(), [
            "computed_value.created", "computed_value.updated",
            "computed_value.reordered", "computed_value.deleted",
        ])
        self.assertEqual(self.broadcast.call_args.args[2], {"id": created["id"], "uid": created["uid"]})

    def test_nothing_is_sent_before_commit(self):
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            resp = self.client.post(self.base, {"aggregate": "count"}, format="json")
            self.assertEqual(resp.status_code, 201)
        self.assertEqual(self.broadcast.call_count, 0)
        self.assertTrue(callbacks)

    def test_rejected_write_sends_nothing(self):
        self.client.force_authenticate(self.member)
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(self.base, {"aggregate": "count"}, format="json")
            self.assertEqual(resp.status_code, 403)
        self.assertEqual(self.broadcast.call_count, 0)


class ComputedValueQueryCountTests(ComputedValueTestBase):
    def _count(self):
        with CaptureQueriesContext(connection) as ctx:
            self.assertEqual(self.results().status_code, 200)
        return len(ctx.captured_queries)

    def test_results_query_count_is_flat_in_definitions_and_cards(self):
        label = Label.objects.create(board=self.board, name="vip")
        self.define(A.SUM)
        self.define(A.COUNT, field=None, card_scope=S.LABEL, scope_label=label)
        self.define(A.MAX, card_scope=S.OPEN)
        self.card(self.north, 1)
        baseline = self._count()
        for _ in range(5):
            self.define(A.AVERAGE, card_scope=S.OPEN)
        for i in range(20):
            self.card(self.south if i % 2 else self.north, i)
        self.assertEqual(self._count(), baseline)


class ComputedValueHardeningTests(ComputedValueTestBase):
    """Gate findings on the first pass: bounded numbers, cascade frames, no oracle."""

    def test_huge_or_tiny_exponents_count_as_no_number(self):
        for raw in ("1e999999999", "9e999999", "1e400", "1e16", "1e-31"):
            self.card(self.north, raw)
        self.card(self.north, 5)
        d, top = self.define(A.SUM), self.define(A.MAX)
        response = self.results()
        self.assertEqual(response.status_code, 200)
        entry = self.lane(response, d, self.north)
        self.assertEqual(entry["value"], 5)
        self.assertEqual(entry["without_number"], 5)
        self.assertEqual(self.lane(response, top, self.north)["value"], 5)

    def test_largest_allowed_values_sum_exactly(self):
        for _ in range(3):
            self.card(self.north, "999999999999999")
        d = self.define(A.SUM)
        self.assertEqual(self.lane(self.results(), d, self.north)["value"], 2999999999999997)

    def test_foreign_and_missing_ids_give_the_same_error(self):
        other = _make_board(self.admin, name="Other")
        foreign = CustomFieldDefinition.objects.create(board=other, name="Seats", field_type=F.NUMBER)
        missing = foreign.pk + 1000
        r1 = self.client.post(self.base, {"aggregate": "sum", "field": foreign.pk}, format="json")
        r2 = self.client.post(self.base, {"aggregate": "sum", "field": missing}, format="json")
        self.assertEqual(r1.status_code, 400)
        self.assertEqual(
            str(r1.data["field"][0]).replace(str(foreign.pk), "N"),
            str(r2.data["field"][0]).replace(str(missing), "N"),
        )

    def test_field_delete_sends_computed_value_deleted(self):
        d = self.define()
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete(f"/api/v1/boards/{self.board.id}/custom-fields/{self.seats.id}/")
        self.assertEqual(response.status_code, 204)
        sent = [(c.args[1], c.args[2]) for c in self.broadcast.call_args_list]
        self.assertIn(("computed_value.deleted", {"id": d.id, "uid": d.uid}), sent)

    def test_label_delete_sends_computed_value_updated(self):
        label = Label.objects.create(board=self.board, name="vip")
        d = self.define(A.COUNT, field=None, card_scope=S.LABEL, scope_label=label)
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete(f"/api/v1/boards/{self.board.id}/labels/{label.id}/")
        self.assertEqual(response.status_code, 204)
        updated = [c.args[2] for c in self.broadcast.call_args_list if c.args[1] == "computed_value.updated"]
        self.assertEqual(len(updated), 1)
        self.assertEqual(updated[0]["id"], d.id)
        self.assertIsNone(updated[0]["scope_label"])


class ComputedValueReorderShapeTests(ComputedValueTestBase):
    """Reorder accepts only JSON integers in the database id range (#1851)."""

    def test_non_integer_or_out_of_range_entries_are_400(self):
        d = self.define()
        bodies = {
            "1e999": '{"order": [1e999]}',  # JSON parses this to infinity
            "1.5": '{"order": [1.5]}',
            "true": '{"order": [true]}',
            "string digits": '{"order": ["%d"]}' % d.id,
            "2**64": '{"order": [%d]}' % 2 ** 64,
            "-1": '{"order": [-1]}',
        }
        for name, body in bodies.items():
            with self.subTest(name):
                response = self.client.post(
                    self.base + "reorder/", body, content_type="application/json",
                )
                self.assertEqual(response.status_code, 400, response.content)
                self.assertEqual(
                    response.data, {"order": ["Every entry must be a computed value id."]},
                )

    def test_valid_permutation_is_200(self):
        a, b = self.define(), self.define()
        response = self.client.post(
            self.base + "reorder/", f'{{"order": [{b.id}, {a.id}]}}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["id"] for row in response.data], [b.id, a.id])


class ComputedValueReferenceDeletedUnderLockTests(ComputedValueTestBase):
    """The field or label the body names is deleted between validation and the
    board lock (#1851). A concurrent delete holds the board lock and commits in
    that gap; here the delete runs at the lock call instead, which reproduces
    the same state deterministically (SQLite has no row locks)."""

    def _delete_at_lock(self, helper, obj):
        real = getattr(__import__("boards.views.computed_values", fromlist=[helper]), helper)

        def delete_then_lock(*args, **kwargs):
            obj.delete()
            return real(*args, **kwargs)

        return patch(f"boards.views.computed_values.{helper}", side_effect=delete_then_lock)

    def test_create_with_a_field_deleted_meanwhile_is_400(self):
        with self._delete_at_lock("lock_board_row_or_404", self.seats):
            response = self.client.post(
                self.base, {"aggregate": "sum", "field": self.seats.pk}, format="json",
            )
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("object does not exist", str(response.data["field"][0]))
        self.assertFalse(ComputedValueDefinition.objects.filter(board=self.board).exists())

    def test_create_with_a_label_deleted_meanwhile_is_400(self):
        label = Label.objects.create(board=self.board, name="vip")
        with self._delete_at_lock("lock_board_row_or_404", label):
            response = self.client.post(
                self.base,
                {"aggregate": "count", "card_scope": "label", "scope_label": label.pk},
                format="json",
            )
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("object does not exist", str(response.data["scope_label"][0]))
        self.assertFalse(ComputedValueDefinition.objects.filter(board=self.board).exists())

    def test_update_to_a_field_deleted_meanwhile_is_400(self):
        d = self.define()
        budget = CustomFieldDefinition.objects.create(
            board=self.board, name="Budget", field_type=F.NUMBER, position=2,
        )
        with self._delete_at_lock("lock_board_and_row_or_404", budget):
            response = self.client.patch(f"{self.base}{d.id}/", {"field": budget.pk}, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("object does not exist", str(response.data["field"][0]))
        d.refresh_from_db()
        self.assertEqual(d.field_id, self.seats.pk)

    def test_update_to_a_label_deleted_meanwhile_is_400(self):
        d = self.define(A.COUNT, field=None)
        label = Label.objects.create(board=self.board, name="vip")
        with self._delete_at_lock("lock_board_and_row_or_404", label):
            response = self.client.patch(
                f"{self.base}{d.id}/", {"card_scope": "label", "scope_label": label.pk},
                format="json",
            )
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("object does not exist", str(response.data["scope_label"][0]))

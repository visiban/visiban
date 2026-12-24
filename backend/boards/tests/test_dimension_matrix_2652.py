"""The dimension matrix read endpoint (#2652)."""
from datetime import date, datetime, timedelta
from unittest.mock import patch

import jsonschema

from django.db import connection
from django.http import QueryDict
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from drf_spectacular.generators import SchemaGenerator
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardDimensionPlan, CardParentLink, CardRelation, Column, ColumnEntryRequirement,
    CustomFieldDefinition, Label,
    CustomFieldSet, CustomFieldValue, Swimlane, SwimlaneTrackException,
)
from boards.serializers import DimensionMatrixSerializer
from boards.services import dimension_matrix
from boards.tests.conftest import _make_board
from boards.tests.test_move_schema_contract import _openapi3_nullable_to_jsonschema
from visiban.exceptions import CodedValidationError


class _Base(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(username="admin2652", password="pass")
        self.client.force_authenticate(self.admin)
        self.board = _make_board(self.admin, staleness_threshold_days=5)
        self.todo = Column.objects.create(board=self.board, name="To do", position=0)
        # A requirement only counts on a column with a mode (#3519).
        self.demo = Column.objects.create(board=self.board, name="Demo", position=1, entry_enforcement="block")
        self.done = Column.objects.create(board=self.board, name="Done", position=2)
        self.lane = Swimlane.objects.create(board=self.board, name="A", position=0)
        self.lane_b = Swimlane.objects.create(board=self.board, name="B", position=1)
        self.sec = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown",
            choices_json=["Pending", "Approved", "Skip"], is_dimension=True,
            choice_resolutions={"Approved": "satisfied", "Skip": "not_applicable"}, position=0,
        )
        self.fit = CustomFieldDefinition.objects.create(
            board=self.board, name="Fit", field_type="dropdown",
            choices_json=["No", "Yes"], is_dimension=True, choice_resolutions={"Yes": "satisfied"}, position=1,
        )
        self.plain = CustomFieldDefinition.objects.create(
            board=self.board, name="Notes", field_type="text", position=2,
        )
        self.url = f"/api/v1/boards/{self.board.pk}/dimension-matrix/"
        self._pos = 0

    def card(self, title, *, column=None, lane=None, **values):
        self._pos += 1
        card = Card.objects.create(
            board=self.board, column=column or self.todo, swimlane=lane or self.lane, title=title,
            created_by=self.admin, position=self._pos,
        )
        for field, (value, changed) in values.items():
            CustomFieldValue.objects.create(
                card=card, field_definition=getattr(self, field), value=value, value_changed_at=changed,
            )
        return card

    def get(self, **params):
        return self.client.get(self.url, params)

    def ids(self, resp):
        return [r["id"] for r in resp.data["rows"]]


class DimensionMatrixAccessTests(_Base):
    def test_viewer_can_read(self):
        viewer = User.objects.create_user(username="viewer2652", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        self.card("A")
        self.client.force_authenticate(viewer)
        resp = self.get()
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["total"], 1)

    def test_non_member_is_404(self):
        outsider = User.objects.create_user(username="out2652", password="pass")
        self.client.force_authenticate(outsider)
        self.assertEqual(self.get().status_code, 404)

    def test_anonymous_is_refused(self):
        self.client.force_authenticate(None)
        self.assertIn(self.get().status_code, (401, 403))

    def test_post_is_not_allowed(self):
        self.assertEqual(self.client.post(self.url, {}).status_code, 405)


class DimensionMatrixShapeTests(_Base):
    def test_cells_resolutions_and_lane_exception(self):
        changed = timezone.now() - timedelta(days=2)
        a = self.card("Approved", sec=("Approved", changed))
        b = self.card("Pending", sec=("Pending", None))
        c = self.card("Skip", sec=("Skip", None))
        d = self.card("Unset")
        e = self.card("Lane NA", lane=self.lane_b, sec=("Pending", None))
        SwimlaneTrackException.objects.create(swimlane=self.lane_b, field_definition=self.sec)
        # The lane rule wins over a passed target: a lane-N/A cell never needs attention (#2617).
        CardDimensionPlan.objects.create(
            card=e, field_definition=self.sec, target_date=timezone.localdate() - timedelta(days=3),
        )
        resp = self.get()
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertTrue(DimensionMatrixSerializer(data=resp.data).is_valid())
        self.assertEqual(resp.data["dims"], [self.sec.pk, self.fit.pk])
        cells = {r["id"]: r["dimensions"][str(self.sec.pk)] for r in resp.data["rows"]}
        self.assertEqual(cells[a.pk]["resolution"], "done")
        self.assertIsNotNone(cells[a.pk]["changed_at"])
        self.assertEqual(cells[b.pk]["resolution"], "open")
        self.assertEqual(cells[c.pk]["resolution"], "not_applicable")
        self.assertEqual(cells[d.pk]["resolution"], "not_set")
        self.assertIsNone(cells[d.pk]["value"])
        # The lane exception wins and keeps the card's own value.
        self.assertEqual(cells[e.pk]["resolution"], "not_applicable")
        self.assertTrue(cells[e.pk]["lane_rule"])
        self.assertEqual(cells[e.pk]["value"], "Pending")
        self.assertFalse(cells[e.pk]["needs_attention"])
        self.assertEqual(
            {r["id"]: r["needs_attention"] for r in resp.data["rows"]}[e.pk], 0,
        )
        self.assertEqual(
            resp.data["counts"][str(self.sec.pk)], {"open": 1, "done": 1, "na": 2, "unset": 1},
        )
        self.assertEqual(resp.data["counts"][str(self.fit.pk)]["unset"], 5)
        row = resp.data["rows"][0]
        self.assertIsNone(row["child_count"])  # board cards cannot have children
        self.assertNotIn(str(self.plain.pk), row["dimensions"])

    def test_needs_attention_and_plan_fields(self):
        owner = User.objects.create_user(username="own2652", password="pass")
        late = self.card("Late", sec=("Pending", None))
        done = self.card("Done late", sec=("Approved", None))
        past = timezone.localdate() - timedelta(days=1)
        CardDimensionPlan.objects.create(card=late, field_definition=self.sec, owner=owner, target_date=past)
        CardDimensionPlan.objects.create(card=late, field_definition=self.fit, target_date=past)
        CardDimensionPlan.objects.create(card=done, field_definition=self.sec, target_date=past)
        rows = {r["id"]: r for r in self.get().data["rows"]}
        cell = rows[late.pk]["dimensions"][str(self.sec.pk)]
        self.assertEqual(cell["owner_id"], owner.pk)
        self.assertEqual(cell["target_date"], past.isoformat())
        self.assertTrue(cell["needs_attention"])
        self.assertEqual(rows[late.pk]["needs_attention"], 2)  # open + not set, both past target
        self.assertEqual(rows[done.pk]["needs_attention"], 0)

    def test_dims_limits_and_orders_output(self):
        self.card("A")
        resp = self.get(dims=f"{self.fit.pk},{self.sec.pk}")
        self.assertEqual(resp.data["dims"], [self.fit.pk, self.sec.pk])
        self.assertEqual(list(resp.data["counts"]), [str(self.fit.pk), str(self.sec.pk)])

    def test_entry_requirement_blocks_and_not_ready_groups(self):
        ColumnEntryRequirement.objects.create(
            column=self.demo, field_definition=self.fit, operator="satisfied",
        )
        ready = self.card("Ready", fit=("Yes", None))
        blocked = self.card("Blocked", fit=("No", None))
        self.card("Other lane NA", lane=self.lane_b)
        SwimlaneTrackException.objects.create(swimlane=self.lane_b, field_definition=self.fit)
        resp = self.get(group="column")
        rows = {r["id"]: r for r in resp.data["rows"]}
        self.assertEqual(rows[blocked.pk]["dimensions"][str(self.fit.pk)]["blocks_column_id"], self.demo.pk)
        self.assertIsNone(rows[ready.pk]["dimensions"][str(self.fit.pk)]["blocks_column_id"])
        groups = {g["key"]: g for g in resp.data["groups"]}
        self.assertEqual(groups[self.todo.pk], {"key": self.todo.pk, "total": 3, "not_ready": 1,
                                                "not_ready_field_ids": [self.fit.pk],
                                                "next_column_id": self.demo.pk})
        # #2746: a group with nothing not ready names no dimension; hiding the dimension drops the name.
        self.assertEqual(groups[self.demo.pk]["not_ready_field_ids"], [])
        hidden = {g["key"]: g for g in self.get(group="column", dims=self.sec.pk).data["groups"]}
        self.assertEqual(hidden[self.todo.pk]["not_ready_field_ids"], [])
        self.assertEqual(groups[self.done.pk]["next_column_id"], None)
        lanes = {g["key"]: g for g in self.get(group="lane").data["groups"]}
        self.assertEqual(lanes[self.lane_b.pk]["not_applicable_field_ids"], [self.fit.pk])
        self.assertEqual(lanes[self.lane.pk]["total"], 2)


    def _rule_mode_read(self, mode):
        """``(blocks_column_id, To do group)`` for one To do card that fails Demo's rule under ``mode``."""
        Column.objects.filter(pk=self.demo.pk).update(entry_enforcement=mode)
        resp = self.get(group="column")
        self.assertEqual(resp.status_code, 200)
        cell = resp.data["rows"][0]["dimensions"][str(self.fit.pk)]
        return cell["blocks_column_id"], next(g for g in resp.data["groups"] if g["key"] == self.todo.pk)

    def test_only_a_rule_that_blocks_locks_the_cell(self):
        # A Warn column lets the card in, so nothing is locked; the card is still not ready for it.
        # A rule that is turned off keeps its rows but is never evaluated: no lock, nothing counted.
        ColumnEntryRequirement.objects.create(column=self.demo, field_definition=self.fit, operator="satisfied")
        self.card("Open", fit=("No", None))
        for mode, locks, not_ready in (
            ("block", self.demo.pk, 1), ("hard", self.demo.pk, 1), ("warn", None, 1), (None, None, 0),
        ):
            with self.subTest(mode=mode):
                blocks, group = self._rule_mode_read(mode)
                self.assertEqual(blocks, locks)
                self.assertEqual(group["not_ready"], not_ready)
                self.assertEqual(group["not_ready_field_ids"], [self.fit.pk] if not_ready else [])
                lanes = {g["key"]: g for g in self.get(group="lane").data["groups"]}
                self.assertEqual(lanes[self.lane.pk]["not_ready"], not_ready)

    def test_a_warning_or_off_column_does_not_hide_a_later_one_that_blocks(self):
        Column.objects.filter(pk=self.done.pk).update(entry_enforcement="block")
        for column in (self.demo, self.done):
            ColumnEntryRequirement.objects.create(column=column, field_definition=self.fit, operator="satisfied")
        self.card("Open", fit=("No", None))
        for mode, expected in (("warn", self.done.pk), (None, self.done.pk), ("block", self.demo.pk)):
            with self.subTest(mode=mode):
                self.assertEqual(self._rule_mode_read(mode)[0], expected)

    def test_lane_scoped_entry_requirement_only_blocks_its_lanes(self):
        # A SWIMLANES-scope field set limited to lane A: the requirement it
        # carries gates lane A cards only; a lane B card is never blocked or
        # counted as not ready (#1923, #1924).
        field_set = CustomFieldSet.objects.create(
            board=self.board, name="Lane A set", scope=CustomFieldSet.Scope.SWIMLANES,
        )
        field_set.swimlanes.add(self.lane)
        self.fit.field_set = field_set
        self.fit.save()
        ColumnEntryRequirement.objects.create(column=self.demo, field_definition=self.fit, operator="satisfied")
        in_lane = self.card("Lane A", fit=("No", None))
        other = self.card("Lane B", lane=self.lane_b, fit=("No", None))
        resp = self.get(group="column")
        rows = {r["id"]: r for r in resp.data["rows"]}
        key = str(self.fit.pk)
        self.assertEqual(rows[in_lane.pk]["dimensions"][key]["blocks_column_id"], self.demo.pk)
        self.assertIsNone(rows[other.pk]["dimensions"][key]["blocks_column_id"])
        groups = {g["key"]: g for g in resp.data["groups"]}
        self.assertEqual(groups[self.todo.pk]["total"], 2)
        self.assertEqual(groups[self.todo.pk]["not_ready"], 1)


class DimensionMatrixInstanceTimezoneTests(_Base):
    """A plan is overdue on the instance's date, not the UTC one (#3419)."""

    def attention(self, zone, instant, target):
        with override_settings(INSTANCE_TIMEZONE=zone), patch(
            "django.utils.timezone.now", return_value=datetime.fromisoformat(instant)
        ):
            card = self.card("A")
            CardDimensionPlan.objects.create(card=card, field_definition=self.sec, target_date=target)
            resp = self.get()
        self.assertEqual(resp.status_code, 200, resp.data)
        return resp.data["rows"][0]["needs_attention"]

    def test_west_of_utc_target_is_not_passed_until_the_local_day_ends(self):
        self.assertEqual(
            self.attention("America/Los_Angeles", "2026-12-22T02:00:00+00:00", date(2026, 12, 21)), 0
        )

    def test_east_of_utc_target_is_passed_when_the_local_day_has_ended(self):
        self.assertEqual(
            self.attention("Pacific/Auckland", "2026-12-21T23:00:00+00:00", date(2026, 12, 21)), 1
        )


class DimensionMatrixFilterTests(_Base):
    def test_seg_filters_rows_and_counts_ignore_own_seg(self):
        self.card("Open", sec=("Pending", None), fit=("Yes", None))
        approved = self.card("Done", sec=("Approved", None), fit=("Yes", None))
        self.card("Done, fit no", sec=("Approved", None), fit=("No", None))
        resp = self.get(seg=[f"{self.sec.pk}:done", f"{self.fit.pk}:done"])
        self.assertEqual(self.ids(resp), [approved.pk])
        self.assertEqual(resp.data["total"], 1)
        # sec counts ignore the sec seg but keep the fit seg (two cards with fit done).
        self.assertEqual(resp.data["counts"][str(self.sec.pk)], {"open": 1, "done": 1, "na": 0, "unset": 0})
        self.assertEqual(resp.data["counts"][str(self.fit.pk)], {"open": 1, "done": 1, "na": 0, "unset": 0})

    def test_seg_accepts_several_resolutions(self):
        self.card("Open", sec=("Pending", None))
        self.card("Unset")
        self.card("Done", sec=("Approved", None))
        self.assertEqual(self.get(seg=f"{self.sec.pk}:open,not_set").data["total"], 2)

    def test_unassigned_and_stale(self):
        owner = User.objects.create_user(username="own2652b", password="pass")
        old = timezone.now() - timedelta(days=10)
        owned = self.card("Owned", sec=("Pending", old))
        CardDimensionPlan.objects.create(card=owned, field_definition=self.sec, owner=owner)
        free_old = self.card("Free old", sec=("Pending", old))
        self.card("Free new", sec=("Pending", timezone.now()))
        self.card("Done old", sec=("Approved", old))
        self.assertEqual(
            sorted(self.ids(self.get(unassigned=self.sec.pk))),
            sorted([free_old.pk, Card.objects.get(title="Free new").pk]),
        )
        self.assertEqual(sorted(self.ids(self.get(stale=self.sec.pk))), sorted([owned.pk, free_old.pk]))
        self.assertEqual(self.ids(self.get(stale=self.sec.pk, unassigned=self.sec.pk)), [free_old.pk])

    def test_outstanding_keeps_cards_with_a_shown_dimension_open_or_not_set(self):
        # #2746: "cards with an outstanding check" is judged on the SHOWN dimensions only.
        ready = self.card("Ready", sec=("Approved", None), fit=("Yes", None))
        open_fit = self.card("Open fit", sec=("Approved", None), fit=("No", None))
        unset = self.card("Unset")
        resp = self.get(outstanding="true")
        self.assertEqual(sorted(self.ids(resp)), sorted([open_fit.pk, unset.pk]))
        self.assertEqual(resp.data["total"], 2)
        self.assertEqual(resp.data["counts"][str(self.sec.pk)], {"open": 0, "done": 1, "na": 0, "unset": 1})
        # Hiding the failing dimension (dims) removes its card from the outstanding set.
        self.assertEqual(self.ids(self.get(outstanding="1", dims=self.sec.pk)), [unset.pk])
        self.assertNotIn(ready.pk, self.ids(self.get(outstanding="true")))
        self.assertEqual(self.get(outstanding="false").data["total"], 3)

    def test_outstanding_rejects_other_values(self):
        resp = self.get(outstanding="maybe")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["code"], "invalid_query_param")

    def test_board_filters(self):
        a = self.card("Alpha", column=self.demo)
        self.card("Beta", lane=self.lane_b)
        self.assertEqual(self.ids(self.get(column=self.demo.pk)), [a.pk])
        self.assertEqual(self.get(lane=self.lane_b.pk).data["total"], 1)
        self.assertEqual(self.ids(self.get(search="alp")), [a.pk])
        self.assertEqual(self.get(assignee="none").data["total"], 2)
        self.assertEqual(self.get(priority="urgent").data["total"], 0)


class DimensionMatrixSortAndPagingTests(_Base):
    def test_sort_age_oldest_first_and_stable_across_pages(self):
        now = timezone.now()
        cards = [self.card(f"C{i}", sec=("Pending", now - timedelta(days=i % 3))) for i in range(7)]
        full = self.ids(self.get(sort=f"{self.sec.pk}:age"))
        expected = sorted(cards, key=lambda c: (-(cards.index(c) % 3), c.position))
        self.assertEqual(full, [c.pk for c in expected])
        walked, cursor = [], None
        for _ in range(10):
            params = {"sort": f"{self.sec.pk}:age", "page_size": 2}
            if cursor:
                params["cursor"] = cursor
            resp = self.get(**params)
            walked += self.ids(resp)
            self.assertEqual(resp.data["total"], 7)
            cursor = resp.data["next_cursor"]
            if cursor is None:
                break
        self.assertEqual(walked, full)

    def test_sort_state_attention_sitting(self):
        now = timezone.now()
        done = self.card("Done", sec=("Approved", now - timedelta(days=1)))
        unset = self.card("Unset")
        open_ = self.card("Open", sec=("Pending", now - timedelta(days=9)))
        self.assertEqual(self.ids(self.get(sort=f"{self.sec.pk}:state")), [unset.pk, open_.pk, done.pk])
        CardDimensionPlan.objects.create(
            card=unset, field_definition=self.sec, target_date=timezone.localdate() - timedelta(days=1),
        )
        self.assertEqual(self.ids(self.get(sort="attention"))[0], unset.pk)
        resp = self.get(sort="sitting")
        # Longest since the last change first; a card with no evidence of age last.
        self.assertEqual(self.ids(resp), [open_.pk, done.pk, unset.pk])
        self.assertEqual(resp.data["rows"][0]["sitting_days"], 9)
        self.assertIsNone(resp.data["rows"][2]["sitting_days"])

    def test_group_orders_by_group_first(self):
        b = self.card("B", lane=self.lane_b)
        a = self.card("A", column=self.demo)
        self.assertEqual(self.ids(self.get(group="lane")), [a.pk, b.pk])
        self.assertEqual(self.ids(self.get(group="column")), [b.pk, a.pk])


class DimensionMatrixZeroThresholdTests(_Base):
    def test_stored_zero_board_threshold_reads_as_one_day(self):
        # A row saved before #3022 can hold 0; read raw it marked every cell
        # stale, even one changed a moment ago.
        Board.objects.filter(pk=self.board.pk).update(staleness_threshold_days=0)
        fresh = self.card("Fresh", sec=("Pending", timezone.now()))
        old = self.card("Old", sec=("Pending", timezone.now() - timedelta(days=3)))
        self.assertEqual(self.ids(self.get(stale=self.sec.pk)), [old.pk])
        self.assertNotIn(fresh.pk, self.ids(self.get(stale=self.sec.pk)))


class DimensionMatrixValidationTests(_Base):
    def assert_400(self, **params):
        resp = self.get(**params)
        self.assertEqual(resp.status_code, 400, (params, resp.data))
        self.assertEqual(resp.data["code"], "invalid_query_param")

    def test_unknown_field_ids_are_400_not_ignored(self):
        for unknown in (999999, self.plain.pk):  # no such field; a field that is not a dimension
            self.assert_400(dims=unknown)
            self.assert_400(sort=f"{unknown}:age")
            self.assert_400(seg=f"{unknown}:open")
            self.assert_400(unassigned=unknown)
            self.assert_400(stale=unknown)

    def test_other_board_dimension_is_400(self):
        other = _make_board(self.admin, name="Other")
        dim = CustomFieldDefinition.objects.create(
            board=other, name="X", field_type="dropdown", choices_json=["a"], is_dimension=True,
        )
        self.assert_400(sort=f"{dim.pk}:state")

    def test_malformed_params_are_400(self):
        for params in (
            {"seg": ""}, {"seg": f"{self.sec.pk}"}, {"seg": f"{self.sec.pk}:maybe"},
            {"seg": [f"{self.sec.pk}:open", f"{self.sec.pk}:done"]},
            {"sort": "nonsense"}, {"sort": f"{self.sec.pk}:size"}, {"group": "label"},
            {"dims": ""}, {"column": ""}, {"column": "x"}, {"assignee": "me"}, {"priority": "huge"},
            {"page_size": "0"}, {"page_size": "201"}, {"page_size": "-1"},
            {"cursor": "!!"}, {"cursor": "WzFd"},  # [1]: wrong length
            {"search": "a\x00"},
        ):
            self.assert_400(**params)


class DimensionMatrixInputBoundTests(_Base):
    """#1075 absent/short-input guards, named individually, plus the #2652 caps."""

    def test_empty_column_param_is_400(self):
        resp = self.get(column="")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["code"], "invalid_query_param")

    def test_cursor_of_wrong_length_is_400(self):
        resp = self.get(cursor="WzFd")  # [1]; a default-sort key is longer
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["code"], "invalid_query_param")

    def test_cursor_from_another_sort_with_the_same_length_is_accepted_and_only_positions(self):
        # Current behavior, documented: a cursor is not bound to the sort that
        # issued it. A same-length cursor from `sort=state` is accepted under
        # `sort=attention` (both keys have one middle element); it only
        # positions the caller inside rows they may already read.
        for i in range(4):
            self.card(f"C{i}", sec=("Pending", timezone.now()))
        issued = self.get(sort=f"{self.sec.pk}:state", page_size=1).data["next_cursor"]
        resp = self.get(sort="attention", cursor=issued)
        self.assertEqual(resp.status_code, 200)

    def test_search_over_200_chars_is_400(self):
        ok = self.get(search="a" * 200)
        self.assertEqual(ok.status_code, 200)
        resp = self.get(search="a" * 201)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["code"], "invalid_query_param")

    def test_throttled_429_past_the_rate(self):
        from unittest.mock import patch

        from django.core.cache import cache

        from boards.views.boards import DimensionMatrixThrottle

        cache.clear()  # throttle history is keyed by user pk, which TestCase reuses
        with patch.object(DimensionMatrixThrottle, "get_rate", return_value="2/min"):
            self.assertEqual(self.get().status_code, 200)
            self.assertEqual(self.get().status_code, 200)
            self.assertEqual(self.get().status_code, 429)

    def test_values_are_loaded_only_for_the_filtered_cards(self):
        hit = self.card("hit", sec=("Pending", timezone.now()))
        self.card("miss", sec=("Approved", timezone.now()))
        with CaptureQueriesContext(connection) as ctx:
            resp = self.get(search="hit")
        self.assertEqual(self.ids(resp), [hit.pk])
        value_sql = [q["sql"] for q in ctx.captured_queries if "custom_field_values" in q["sql"].lower()]
        self.assertTrue(value_sql)
        # Only the filtered card's pk is in the IN clause: the other card's values are never read.
        self.assertTrue(all(f'"card_id" IN ({hit.pk})' in q for q in value_sql), value_sql)


class DimensionMatrixAbsentInputGuardTests(TestCase):
    """#1075: the field-id guards resolve against the board's dimension set.
    With that set absent (a board with no dimension fields), every field id is
    refused, never treated as "no filter"."""

    def test_no_dimensions_refuses_every_field_id(self):
        for query in ("sort=1:age", "seg=1:open", "dims=1", "unassigned=1", "stale=1"):
            with self.assertRaises(CodedValidationError):
                dimension_matrix.parse_params(QueryDict(query), dims=[])

    def test_no_dimensions_and_no_field_params_is_an_empty_matrix_request(self):
        parsed = dimension_matrix.parse_params(QueryDict(""), dims=[])
        self.assertEqual(parsed["dims"], [])
        self.assertEqual(parsed["seg"], {})


class DimensionMatrixQueryCountTests(_Base):
    def _count(self, **params):
        with CaptureQueriesContext(connection) as ctx:
            resp = self.get(**params)
        self.assertEqual(resp.status_code, 200)
        return len(ctx.captured_queries)

    def test_query_count_is_flat_in_cards_and_page_size(self):
        ColumnEntryRequirement.objects.create(column=self.demo, field_definition=self.fit, operator="satisfied")
        SwimlaneTrackException.objects.create(swimlane=self.lane_b, field_definition=self.sec)
        params = {"group": "column", "sort": f"{self.sec.pk}:age"}
        self.card("seed", sec=("Pending", timezone.now()))
        small = self._count(page_size=1, **params)
        # Board + role (1), dimension fields, columns, lanes, lane exceptions,
        # entry requirements, cards, dimension values, plans: 9, whatever the
        # page size or the number of cards (#1886 query-count guard).
        self.assertEqual(small, 9)
        for i in range(30):
            card = self.card(f"N{i}", lane=self.lane_b if i % 2 else self.lane, sec=("Pending", timezone.now()),
                             fit=("No", None))
            CardDimensionPlan.objects.create(card=card, field_definition=self.sec, target_date=timezone.localdate())
        self.assertEqual(self._count(page_size=200, **params), small)
        self.assertEqual(self._count(page_size=1, **params), small)

    def test_parent_board_adds_one_child_count_query(self):
        self.board.cards_can_have_children = True
        self.board.save(update_fields=["cards_can_have_children"])
        self.card("P")
        self.assertEqual(self._count(), 10)
        self.assertEqual(self.get().data["rows"][0]["child_count"], 0)


class DimensionMatrixFilterParity3075Tests(_Base):
    """#3075 — the rest of the Filter panel: due date, blocked, planned, label match and the join."""

    def test_label_match_all_and_absent_stays_any(self):
        bug = Label.objects.create(board=self.board, name="Bug", color="#f00")
        ui = Label.objects.create(board=self.board, name="UI", color="#0f0")
        both = self.card("Both")
        both.labels.add(bug, ui)
        one = self.card("One")
        one.labels.add(bug)
        self.card("None")
        ids = f"{bug.pk},{ui.pk}"
        self.assertEqual(self.ids(self.get(label=ids)), [both.pk, one.pk])  # absent: any (API unchanged)
        self.assertEqual(self.ids(self.get(label=ids, label_match="any")), [both.pk, one.pk])
        self.assertEqual(self.ids(self.get(label=ids, label_match="all")), [both.pk])

    def test_due_presets_and_range(self):
        from boards.card_signals import signal_today

        today = signal_today()
        past = self.card("Past")
        past_done = self.card("Past, done", column=self.done)
        self.done.is_done = True
        self.done.save(update_fields=["is_done"])
        due_today = self.card("Today")
        later = self.card("In 3 days")
        far = self.card("In 30 days")
        nodue = self.card("No due")
        last_day = self.card("In 6 days")
        next_week = self.card("In 7 days")
        for c, d in ((past, -2), (past_done, -2), (due_today, 0), (later, 3), (far, 30), (last_day, 6), (next_week, 7)):
            c.due_date = today + timedelta(days=d)
            c.save(update_fields=["due_date"])
        self.assertEqual(self.ids(self.get(due="overdue")), [past.pk])
        self.assertEqual(self.ids(self.get(due="today")), [due_today.pk])
        self.assertEqual(self.ids(self.get(due="this_week")), [due_today.pk, later.pk, last_day.pk])
        self.assertEqual(self.ids(self.get(due="none")), [nodue.pk])
        r = self.get(due_from=(today + timedelta(days=1)).isoformat(), due_to=(today + timedelta(days=30)).isoformat())
        self.assertEqual(self.ids(r), [later.pk, far.pk, last_day.pk, next_week.pk])
        self.assertEqual(self.ids(self.get(due_to=today.isoformat())), [past.pk, due_today.pk, past_done.pk])

    def test_blocked_manual_and_by_relation(self):
        manual = self.card("Manual")
        manual.blocked_at = timezone.now()
        manual.save(update_fields=["blocked_at"])
        blocker = self.card("Blocker")
        by_rel = self.card("By relation")
        CardRelation.objects.create(from_card=blocker, to_card=by_rel, relation_type=CardRelation.Type.BLOCKS)
        self.assertEqual(self.ids(self.get(blocked="true")), [manual.pk, by_rel.pk])
        self.assertEqual(len(self.ids(self.get(blocked="false"))), 3)

    def test_planned_hide_and_only(self):
        parent = self.card("Parent")
        child = self.card("Planned child")
        CardParentLink.objects.create(parent=parent, child=child, needed_at_column=self.demo)
        self.assertEqual(self.ids(self.get(planned="only")), [child.pk])
        self.assertEqual(self.ids(self.get(planned="hide")), [parent.pk])

    def test_join_or_across_card_dimensions_and_fields(self):
        urgent = self.card("Urgent")
        urgent.priority = "urgent"
        urgent.save(update_fields=["priority"])
        sec_done = self.card("Sec done", sec=("Approved", None))
        neither = self.card("Neither", sec=("Pending", None))
        seg = f"{self.sec.pk}:done"
        self.assertEqual(self.ids(self.get(priority="urgent", seg=seg)), [])
        r = self.get(priority="urgent", seg=seg, join="or")
        self.assertEqual(self.ids(r), [urgent.pk, sec_done.pk])
        self.assertEqual(r.data["total"], 2)
        # Card dimensions only, and field dimensions only, each under or.
        self.assertEqual(self.ids(self.get(priority="urgent", blocked="true", join="or")), [urgent.pk])
        owner = User.objects.create_user(username="own3075", password="pass")
        for c in (sec_done, neither):
            CardDimensionPlan.objects.create(card=c, field_definition=self.fit, owner=owner)
        # Sec done OR Fit unassigned: "Neither" has a Fit owner and Sec pending, so it fails both.
        r = self.get(seg=seg, unassigned=str(self.fit.pk), join="or")
        self.assertEqual(self.ids(r), [urgent.pk, sec_done.pk])
        # Search still narrows under or.
        self.assertEqual(self.ids(self.get(priority="urgent", seg=seg, join="or", search="Sec")), [sec_done.pk])

    def test_join_or_counts_still_ignore_the_fields_own_seg(self):
        urgent = self.card("Urgent", sec=("Pending", None))
        urgent.priority = "urgent"
        urgent.save(update_fields=["priority"])
        self.card("Sec done", sec=("Approved", None))
        self.card("Pending", sec=("Pending", None))
        self.card("Skipped", sec=("Skip", None))
        r = self.get(priority="urgent", seg=f"{self.sec.pk}:done", join="or")
        self.assertEqual(r.data["total"], 2)
        # Every Security segment shows what selecting it would add, as under join=and.
        self.assertEqual(r.data["counts"][str(self.sec.pk)], {"open": 2, "done": 1, "na": 1, "unset": 0})
        # Fit has no seg of its own: only the matching cards count.
        self.assertEqual(r.data["counts"][str(self.fit.pk)], {"open": 0, "done": 0, "na": 0, "unset": 2})
        # Sec's Unassigned filter still applies to its own counts under or.
        owner = User.objects.create_user(username="own3075c", password="pass")
        pending = Card.objects.get(board=self.board, title="Pending")
        CardDimensionPlan.objects.create(card=pending, field_definition=self.sec, owner=owner)
        r = self.get(priority="urgent", seg=f"{self.sec.pk}:done", unassigned=str(self.sec.pk), join="or")
        self.assertEqual(r.data["counts"][str(self.sec.pk)]["open"], 1)

    def test_other_boards_lane_and_label_ids_match_nothing(self):
        other = _make_board(self.admin)
        other_lane = Swimlane.objects.create(board=other, name="X", position=0)
        other_label = Label.objects.create(board=other, name="Theirs", color="#00f")
        mine = Label.objects.create(board=self.board, name="Mine", color="#f00")
        tagged = self.card("Tagged")
        tagged.labels.add(mine)
        self.card("Plain")
        self.assertEqual(self.ids(self.get(lane=str(other_lane.pk))), [])
        for match in ("any", "all"):
            with self.subTest(label_match=match):
                self.assertEqual(self.ids(self.get(label=str(other_label.pk), label_match=match)), [])
        self.assertEqual(self.ids(self.get(label=str(other_label.pk), join="or", priority="urgent")), [])
        both = f"{mine.pk},{other_label.pk}"
        self.assertEqual(self.ids(self.get(label=both, label_match="any")), [tagged.pk])
        self.assertEqual(self.ids(self.get(label=both, label_match="all")), [])

    def test_query_count_flat_with_and_join(self):
        bug = Label.objects.create(board=self.board, name="Bug", color="#f00")
        ui = Label.objects.create(board=self.board, name="UI", color="#0f0")
        params = {"due": "overdue", "blocked": "true", "planned": "hide", "label": f"{bug.pk},{ui.pk}",
                  "label_match": "all", "lane": f"{self.lane.pk},{self.lane_b.pk}"}

        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(self.get(**params).status_code, 200)
            return len(ctx.captured_queries)

        self.card("seed")
        small = count()
        for i in range(20):
            self.card(f"N{i}").labels.add(bug, ui)
        self.assertEqual(count(), small)

    def test_invalid_values_are_400(self):
        for params in ({"due": "soon"}, {"due": ""}, {"due_from": "2026-13-01"}, {"due_to": "tomorrow"},
                       {"due_from": ""}, {"blocked": "yes"}, {"planned": "any"}, {"join": "xor"},
                       {"label_match": "every"}):
            with self.subTest(params=params):
                r = self.get(**params)
                self.assertEqual(r.status_code, 400)
                self.assertEqual(r.data["code"], "invalid_query_param")

    def test_query_count_flat_with_every_new_filter(self):
        bug = Label.objects.create(board=self.board, name="Bug", color="#f00")
        params = {"due": "this_week", "due_from": "2026-01-01", "blocked": "true", "planned": "hide",
                  "label": str(bug.pk), "label_match": "all", "priority": "medium", "join": "or",
                  "seg": f"{self.sec.pk}:open"}

        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(self.get(**params).status_code, 200)
            return len(ctx.captured_queries)

        self.card("seed", sec=("Pending", timezone.now()))
        small = count()
        # Same 9 as the unfiltered read: every filter is part of the one cards query.
        self.assertEqual(small, 9)
        for i in range(20):
            self.card(f"N{i}", sec=("Pending", timezone.now())).labels.add(bug)
        self.assertEqual(count(), small)


class DimensionMatrixSchemaTests(_Base):
    """A live response matches the published OpenAPI schema (the #1924 contract)."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.schema = SchemaGenerator().get_schema(request=None, public=True)

    def _validate(self, status_code, body):
        op = self.schema["paths"]["/api/v1/boards/{id}/dimension-matrix/"]["get"]
        fragment = op["responses"][str(status_code)]["content"]["application/json"]["schema"]
        jsonschema.validate(
            instance=body,
            schema=_openapi3_nullable_to_jsonschema({**fragment, "components": self.schema["components"]}),
        )

    def test_live_responses_match_the_published_schema(self):
        owner = User.objects.create_user(username="own2652s", password="pass")
        card = self.card("A", sec=("Pending", timezone.now()))
        self.card("B", lane=self.lane_b)
        CardDimensionPlan.objects.create(
            card=card, field_definition=self.sec, owner=owner, target_date=timezone.localdate(),
        )
        ColumnEntryRequirement.objects.create(column=self.demo, field_definition=self.sec, operator="satisfied")
        for group in ("none", "column", "lane"):
            self._validate(200, self.get(group=group, page_size=1).json())
        self._validate(400, self.get(sort="nope").json())

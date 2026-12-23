"""#2916 (#2913 MR-A): per-column staleness fields, the resolver and the audit.

* ``boards.services.staleness``: the one rule, its call without a column
  (#1075), and the SQL/Python parity of ``StaleRule``.
* The AC-13 validation messages at 0, 1, 36500, 36501 and non-integers.
* ``ColumnSerializer`` fields, the member 403, and the public exclusion
  (security-invariants Rule 10).
* ``BoardSettingChange`` rows for a column (view and admin) and the board
  default, and the auto-health recompute on a column change.
* JSON export/import and user board templates carry the fields.

``is_stale`` itself is unchanged in this MR (MR-B switches the consumers).
"""

import datetime
import json
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import RequestFactory, TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.admin import ColumnAdmin
from boards.models import (
    MAX_STALENESS_THRESHOLD_DAYS, Board, BoardMembership, BoardSettingChange, BoardTemplate, Card,
    Column, Swimlane,
)
from boards.serializers import ColumnSerializer, PublicColumnSerializer
from boards import models as models_module
from boards.services import staleness as st
from boards.services.setting_changes import AUDITED_BOARD_SETTINGS, column_staleness_value, encode_column_staleness
from boards.utils import create_template_columns

R = BoardMembership.Role
NEW_FIELDS = (
    "staleness_threshold_days", "never_stale", "effective_staleness_threshold_days", "staleness_source",
)
RECOMPUTE = "boards.services.health_compute.compute_board_health"


class _Fixture(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="st2916_admin", password="pass")
        self.member = User.objects.create_user(username="st2916_member", password="pass")
        self.board = Board.objects.create(name="Stale 2916", owner=self.admin, staleness_threshold_days=7)
        BoardMembership.objects.create(board=self.board, user=self.admin, role=R.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.member, role=R.MEMBER)
        self.col = Column.objects.create(board=self.board, name="Doing", position=0)
        Swimlane.objects.create(board=self.board, name="Lane", position=0)

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def patch_col(self, user, body, column=None):
        column = column or self.col
        return self.client_for(user).patch(
            f"/api/v1/boards/{self.board.pk}/columns/{column.pk}/", body, format="json",
        )


class ResolverTests(TestCase):
    def setUp(self):
        owner = User.objects.create_user(username="st2916_r", password="pass")
        self.board = Board.objects.create(name="R", owner=owner, staleness_threshold_days=7)

    def col(self, **kw):
        return Column(board=self.board, name="c", **kw)

    def test_board_default(self):
        c = self.col()
        self.assertEqual(st.column_stale_days(c), 7)
        self.assertEqual(st.effective_stale_threshold(c), 7)
        self.assertEqual(st.staleness_source(c), "board")

    def test_column_days(self):
        c = self.col(staleness_threshold_days=14)
        self.assertEqual(st.column_stale_days(c), 14)
        self.assertEqual(st.staleness_source(c), "column")

    def test_never_wins_over_kept_days(self):
        c = self.col(staleness_threshold_days=14, never_stale=True)
        self.assertIsNone(st.column_stale_days(c))
        self.assertIsNone(st.effective_stale_threshold(c))
        self.assertEqual(st.staleness_source(c), "never")

    def test_done_ignored_by_api_rule_but_not_effective(self):
        # column_stale_days keeps a done column stale-able (#1845) on the board
        # value, whatever the column stores (#2913 AC-3, "against the board
        # value, exactly as today"); effective_stale_threshold says never.
        c = self.col(is_done=True, staleness_threshold_days=3)
        self.assertEqual(st.column_stale_days(c), self.board.staleness_threshold_days)
        self.assertEqual(st.column_stale_days(self.col(is_done=True, never_stale=True)), self.board.staleness_threshold_days)
        self.assertIsNone(st.effective_stale_threshold(c))
        self.assertEqual(st.staleness_source(c), "done")
        self.assertEqual(st.staleness_source(self.col(is_done=True, never_stale=True)), "done")

    def test_every_function_raises_without_a_column(self):
        # #1075: an absent column must never fall back to the board default.
        for fn in (st.column_stale_days, st.effective_stale_threshold, st.staleness_source):
            with self.subTest(fn=fn.__name__), self.assertRaises(ValueError):
                fn(None)
        with self.assertRaises(ValueError):
            st.StaleRule.for_board(None, timezone.now())

    def test_max_matches_model(self):
        self.assertEqual(st.MAX_DAYS, MAX_STALENESS_THRESHOLD_DAYS)
        self.assertEqual(set(st.STALENESS_SOURCES), {"board", "column", "never", "done"})


class StaleRuleParityTests(TestCase):
    """The SQL ``CASE`` and the Python twin agree over one fixture matrix."""

    def setUp(self):
        owner = User.objects.create_user(username="st2916_p", password="pass")
        self.board = Board.objects.create(name="P", owner=owner, staleness_threshold_days=7)
        lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        variants = [
            {}, {"staleness_threshold_days": 2}, {"staleness_threshold_days": 30},
            {"never_stale": True}, {"never_stale": True, "staleness_threshold_days": 2},
            {"is_done": True}, {"is_done": True, "staleness_threshold_days": 2},
        ]
        self.now = timezone.now()
        for i, kw in enumerate(variants):
            column = Column.objects.create(board=self.board, name=f"C{i}", position=i, **kw)
            for j, age in enumerate((0, 1, 3, 6, 8, 29, 31, 400)):
                card = Card.objects.create(
                    board=self.board, column=column, swimlane=lane, title=f"{i}-{age}",
                    created_by=owner, position=j,
                )
                Card.objects.filter(pk=card.pk).update(
                    created_at=self.now - datetime.timedelta(days=age, hours=1),
                )

    def test_sql_and_python_agree(self):
        for skip_done in (False, True):
            rule = st.StaleRule.for_board(self.board, self.now, skip_done=skip_done)
            rows = Card.objects.filter(board=self.board).annotate(
                _stale=rule.is_stale_expression("created_at"),
            )
            seen = {True: 0, False: 0}
            for card in rows:
                with self.subTest(skip_done=skip_done, card=card.title):
                    self.assertEqual(card._stale, rule.is_stale(card, card.created_at))
                seen[card._stale] += 1
            # The matrix is not degenerate: both answers occur.
            self.assertTrue(seen[True] and seen[False], seen)

    def test_cutoffs_follow_the_resolver(self):
        rule = st.StaleRule.for_board(self.board, self.now)
        by_name = {c.name: c for c in self.board.columns.all()}
        self.assertEqual(rule.cutoff_for(by_name["C0"].pk), self.now - datetime.timedelta(days=7))
        self.assertEqual(rule.cutoff_for(by_name["C1"].pk), self.now - datetime.timedelta(days=2))
        self.assertIsNone(rule.cutoff_for(by_name["C3"].pk))
        # C6 is a done column: the API rule reads the board value (#2913 AC-3).
        self.assertEqual(rule.cutoff_for(by_name["C6"].pk), self.now - datetime.timedelta(days=7))
        done_rule = st.StaleRule.for_board(self.board, self.now, skip_done=True)
        self.assertIsNone(done_rule.cutoff_for(by_name["C6"].pk))

    def test_null_clock_is_never_stale(self):
        rule = st.StaleRule.for_board(self.board, self.now)
        card = Card.objects.filter(board=self.board).first()
        self.assertFalse(rule.is_stale(card, None))


class ValidationTests(TestCase):
    def test_column_model_zero_message_is_the_column_one(self):
        """The column's Django admin runs ``full_clean``: its 0 gets the column's own advice (#3061)."""
        from django.core.exceptions import ValidationError
        col = Column(name="C", staleness_threshold_days=0)
        with self.assertRaises(ValidationError) as ctx:
            col.full_clean(exclude=["board", "uid"])
        self.assertEqual(ctx.exception.message_dict["staleness_threshold_days"], [st.MSG_ZERO])

    def test_accepted(self):
        for value, expected in ((1, 1), (36500, 36500), ("14", 14), (" 14 ", 14), (2.0, 2), ("2.0", 2)):
            with self.subTest(value=value):
                self.assertEqual(st.parse_staleness_days(value, allow_empty=True), expected)

    def test_empty(self):
        for value in (None, "", "   "):
            with self.subTest(value=value):
                self.assertIsNone(st.parse_staleness_days(value, allow_empty=True))
                with self.assertRaisesMessage(st.StalenessDaysError, st.MSG_REQUIRED):
                    st.parse_staleness_days(value, allow_empty=False)

    def test_rejected_with_the_ac13_messages(self):
        cases = (
            (0, st.MSG_ZERO), ("0", st.MSG_ZERO), (36501, st.MSG_TOO_MANY), (-3, st.MSG_NEGATIVE),
            ("-3", st.MSG_NEGATIVE), ("1.5", st.MSG_PART_OF_DAY), (1.5, st.MSG_PART_OF_DAY),
            ("ten", st.MSG_NOT_A_NUMBER), ("1 4", st.MSG_NOT_A_NUMBER), (True, st.MSG_NOT_A_NUMBER),
            ([3], st.MSG_NOT_A_NUMBER), ("١٤", st.MSG_NOT_A_NUMBER),
            # Past Python's 4300-digit int() limit: a 400, never a 500.
            ("9" * 5000, st.MSG_TOO_MANY), ("-" + "9" * 5000, st.MSG_NEGATIVE),
            ("9" * 5000 + ".5", st.MSG_PART_OF_DAY), ("000014", None),
        )
        for value, message in cases:
            if message is None:
                self.assertEqual(st.parse_staleness_days(value, allow_empty=True), 14)
                continue
            with self.subTest(value=value[:20] if isinstance(value, str) else value), \
                    self.assertRaisesMessage(st.StalenessDaysError, message):
                st.parse_staleness_days(value, allow_empty=True)


class ColumnApiTests(_Fixture):
    def test_read_fields(self):
        data = self.client_for(self.member).get(
            f"/api/v1/boards/{self.board.pk}/columns/{self.col.pk}/",
        ).json()
        self.assertIsNone(data["staleness_threshold_days"])
        self.assertFalse(data["never_stale"])
        self.assertEqual(data["effective_staleness_threshold_days"], 7)
        self.assertEqual(data["staleness_source"], "board")

    def test_admin_writes_and_reads_resolved_values(self):
        resp = self.patch_col(self.admin, {"staleness_threshold_days": 14})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.data["effective_staleness_threshold_days"], 14)
        self.assertEqual(resp.data["staleness_source"], "column")
        resp = self.patch_col(self.admin, {"never_stale": True})
        self.assertIsNone(resp.data["effective_staleness_threshold_days"])
        self.assertEqual(resp.data["staleness_source"], "never")
        self.col.refresh_from_db()
        self.assertEqual(self.col.staleness_threshold_days, 14)  # kept while never_stale
        resp = self.patch_col(self.admin, {"never_stale": False, "staleness_threshold_days": ""})
        self.assertEqual(resp.data["staleness_source"], "board")

    def test_done_column_may_store_values(self):
        done = Column.objects.create(board=self.board, name="Done", position=1, is_done=True)
        resp = self.patch_col(self.admin, {"staleness_threshold_days": 5, "never_stale": True}, column=done)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.data["staleness_source"], "done")
        done.refresh_from_db()
        self.assertEqual((done.staleness_threshold_days, done.never_stale), (5, True))

    def test_member_write_is_403(self):
        for body in ({"staleness_threshold_days": 3}, {"never_stale": True}, {"staleness_threshold_days": 0}):
            with self.subTest(body=body):
                self.assertEqual(self.patch_col(self.member, body).status_code, 403)
        self.col.refresh_from_db()
        self.assertEqual((self.col.staleness_threshold_days, self.col.never_stale), (None, False))

    def test_board_default_zero_has_its_own_message(self):
        # #3061: the board default has no "Never goes stale" control, so its zero message differs.
        with self.assertRaises(st.StalenessDaysError) as ctx:
            st.parse_staleness_days(0, allow_empty=False, board_default=True)
        self.assertEqual(str(ctx.exception), st.MSG_ZERO_BOARD)
        with self.assertRaises(st.StalenessDaysError) as ctx:
            st.parse_staleness_days("0", allow_empty=False, board_default=True)
        self.assertEqual(str(ctx.exception), st.MSG_ZERO_BOARD)
        self.assertNotEqual(st.MSG_ZERO_BOARD, st.MSG_ZERO)

    def test_bad_values_are_400_with_the_messages(self):
        for value, message in (
            (0, st.MSG_ZERO), (36501, st.MSG_TOO_MANY), ("1.5", st.MSG_PART_OF_DAY),
            ("abc", st.MSG_NOT_A_NUMBER), (-1, st.MSG_NEGATIVE), ("9" * 5000, st.MSG_TOO_MANY),
        ):
            with self.subTest(value=str(value)[:20]):
                resp = self.patch_col(self.admin, {"staleness_threshold_days": value})
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertEqual(resp.data["staleness_threshold_days"], [message])
        for value in (1, 36500):
            with self.subTest(value=value):
                self.assertEqual(self.patch_col(self.admin, {"staleness_threshold_days": value}).status_code, 200)

    def test_read_only_fields_ignore_writes(self):
        res = self.patch_col(self.admin, {"effective_staleness_threshold_days": 99, "staleness_source": "column"})
        self.assertEqual(res.status_code, 200)
        self.col.refresh_from_db()
        self.assertIsNone(self.col.staleness_threshold_days)

    def test_public_serializer_excludes_all_four(self):
        # security-invariants Rule 10: the share link never carries the team's rules.
        public = PublicColumnSerializer(self.col).data
        for name in NEW_FIELDS:
            with self.subTest(field=name):
                self.assertIn(name, ColumnSerializer(self.col).data)
                self.assertNotIn(name, public)


class AuditTests(_Fixture):
    def rows(self):
        return list(
            BoardSettingChange.objects.filter(setting=f"column:{self.col.uid}:staleness")
            .order_by("created_at", "id").values_list("old_value", "new_value")
        )

    def test_encoding(self):
        self.assertEqual(encode_column_staleness(never_stale=False, days=None), "")
        self.assertEqual(encode_column_staleness(never_stale=False, days=14), "14")
        self.assertEqual(encode_column_staleness(never_stale=True, days=None), "never")
        self.assertEqual(encode_column_staleness(never_stale=True, days=14), "never:14")

    def test_patch_writes_one_row_per_encoded_change(self):
        self.patch_col(self.admin, {"staleness_threshold_days": 14})
        self.patch_col(self.admin, {"never_stale": True})
        self.patch_col(self.admin, {"name": "Renamed"})  # no staleness change: no row
        self.patch_col(self.admin, {"never_stale": True, "staleness_threshold_days": 14})  # same value
        self.patch_col(self.admin, {"never_stale": False, "staleness_threshold_days": None})
        self.assertEqual(self.rows(), [("", "14"), ("14", "never:14"), ("never:14", "")])
        row = BoardSettingChange.objects.filter(setting__startswith="column:").first()
        self.assertEqual((row.board_id, row.actor_id), (self.board.pk, self.admin.pk))

    def test_create_with_days_is_audited_against_the_default(self):
        resp = self.client_for(self.admin).post(
            f"/api/v1/boards/{self.board.pk}/columns/",
            {"name": "New", "staleness_threshold_days": 4}, format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        uid = resp.data["uid"]
        self.assertEqual(
            list(BoardSettingChange.objects.filter(setting=f"column:{uid}:staleness").values_list("old_value", "new_value")),
            [("", "4")],
        )

    def test_board_default_is_audited(self):
        self.assertIn("staleness_threshold_days", AUDITED_BOARD_SETTINGS)
        resp = self.client_for(self.admin).patch(
            f"/api/v1/boards/{self.board.pk}/", {"staleness_threshold_days": 10}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(
            list(BoardSettingChange.objects.filter(setting="staleness_threshold_days").values_list("old_value", "new_value")),
            [("7", "10")],
        )

    def test_admin_save_model_records_and_recomputes(self):
        staff = User.objects.create_superuser(username="st2916_staff", password="pass", email="s@x.test")
        request = RequestFactory().post("/")
        request.user = staff
        Board.objects.filter(pk=self.board.pk).update(health_auto_enabled=True)
        column = Column.objects.get(pk=self.col.pk)
        column.never_stale = True
        with patch(RECOMPUTE) as recompute:
            ColumnAdmin(Column, AdminSite()).save_model(request, column, form=None, change=True)
            # Unchanged second save: no row, no recompute.
            ColumnAdmin(Column, AdminSite()).save_model(request, column, form=None, change=True)
        self.assertEqual(self.rows(), [("", "never")])
        recompute.assert_called_once_with(self.board.pk)


class HealthRecomputeTests(_Fixture):
    def test_patch_recomputes_only_on_a_staleness_change(self):
        Board.objects.filter(pk=self.board.pk).update(health_auto_enabled=True)
        with patch(RECOMPUTE) as recompute:
            self.patch_col(self.admin, {"name": "Renamed"})
            recompute.assert_not_called()
            self.patch_col(self.admin, {"staleness_threshold_days": 3})
        recompute.assert_called_once_with(self.board.pk)

    def test_recompute_is_a_noop_when_auto_health_is_off(self):
        with patch("boards.services.health_compute.lane_counts") as counts:
            self.assertEqual(self.patch_col(self.admin, {"staleness_threshold_days": 3}).status_code, 200)
        counts.assert_not_called()

    def test_recompute_runs_for_real_on_an_auto_board(self):
        Board.objects.filter(pk=self.board.pk).update(health_auto_enabled=True)
        self.assertEqual(self.patch_col(self.admin, {"staleness_threshold_days": 3}).status_code, 200)
        self.board.refresh_from_db()
        self.assertIsNotNone(self.board.health_computed_at)


class ExportImportTests(_Fixture):
    URL = "/api/v1/boards/import/"

    def _import(self, data):
        cache.clear()
        body = {"file": SimpleUploadedFile("b.json", json.dumps(data).encode(), "application/json")}
        return self.client_for(self.admin).post(self.URL, body, format="multipart")

    def _export(self):
        return self.client_for(self.admin).get(f"/api/v1/boards/{self.board.pk}/export/?format=json").json()

    def test_round_trip(self):
        Board.objects.filter(pk=self.board.pk).update(staleness_threshold_days=12, stale_warning_pct=40)
        Column.objects.filter(pk=self.col.pk).update(staleness_threshold_days=5, never_stale=True)
        Column.objects.create(board=self.board, name="Plain", position=1)
        data = self._export()
        self.assertEqual((data["staleness_threshold_days"], data["stale_warning_pct"]), (12, 40))
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get(pk=resp.data["id"])
        self.assertEqual((board.staleness_threshold_days, board.stale_warning_pct), (12, 40))
        cols = {c.name: (c.staleness_threshold_days, c.never_stale) for c in board.columns.all()}
        self.assertEqual(cols, {"Doing": (5, True), "Plain": (None, False)})

    def test_board_stored_at_zero_round_trips(self):
        # The board API accepts 0 (max-only validator); the resolver uses it
        # as-is (cutoff = now, so every card is stale at once; the heatmap
        # floors it to 1 day). Import keeps it instead of refusing the file.
        Board.objects.filter(pk=self.board.pk).update(staleness_threshold_days=0)
        data = self._export()
        self.assertEqual(data["staleness_threshold_days"], 0)
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Board.objects.get(pk=resp.data["id"]).staleness_threshold_days, 0)

    def test_board_threshold_null_is_absent_and_false_is_refused(self):
        data = self._export()
        data["staleness_threshold_days"] = None
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Board.objects.get(pk=resp.data["id"]).staleness_threshold_days, 7)
        data["staleness_threshold_days"] = False
        self.assertEqual(self._import(data).status_code, 400)

    def test_import_audits_each_column_with_its_own_staleness(self):
        Column.objects.filter(pk=self.col.pk).update(staleness_threshold_days=5)
        Column.objects.create(board=self.board, name="Never", position=1, never_stale=True)
        Column.objects.create(board=self.board, name="Plain", position=2)
        resp = self._import(self._export())
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get(pk=resp.data["id"])
        rows = {
            c.name: list(BoardSettingChange.objects.filter(board=board, setting=f"column:{c.uid}:staleness"))
            for c in board.columns.all()
        }
        self.assertEqual([(r.old_value, r.new_value, r.actor_id) for r in rows["Doing"]], [("", "5", self.admin.pk)])
        self.assertEqual([r.new_value for r in rows["Never"]], [column_staleness_value(board.columns.get(name="Never"))])
        self.assertEqual(rows["Plain"], [])

    def test_file_without_the_keys_gets_defaults(self):
        data = self._export()
        for key in ("staleness_threshold_days", "stale_warning_pct"):
            data.pop(key)
        for col in data["columns"]:
            col.pop("staleness_threshold_days")
            col.pop("never_stale")
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get(pk=resp.data["id"])
        self.assertEqual((board.staleness_threshold_days, board.stale_warning_pct), (7, 50))
        self.assertEqual(board.columns.get().staleness_threshold_days, None)

    def test_invalid_values_are_400(self):
        cases = (
            ({"staleness_threshold_days": -1}, None, st.MSG_NEGATIVE),
            ({"staleness_threshold_days": "0"}, None, st.MSG_ZERO_BOARD),
            ({"staleness_threshold_days": 36501}, None, st.MSG_TOO_MANY),
            ({"stale_warning_pct": 101}, None, "stale_warning_pct"),
            ({}, {"staleness_threshold_days": 1.5}, st.MSG_PART_OF_DAY),
            ({}, {"staleness_threshold_days": 0}, st.MSG_ZERO),
            ({}, {"never_stale": "yes"}, "never_stale"),
            ({}, {"never_stale": None}, "never_stale"),
            ({"staleness_threshold_days": "9" * 5000}, None, st.MSG_TOO_MANY),
            ({}, {"staleness_threshold_days": "9" * 5000}, st.MSG_TOO_MANY),
        )
        for board_over, col_over, needle in cases:
            with self.subTest(board=board_over, col=col_over):
                data = self._export()
                data.update(board_over)
                if col_over:
                    data["columns"][0].update(col_over)
                resp = self._import(data)
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn(needle, resp.data["detail"])
                if needle == st.MSG_ZERO_BOARD:
                    # "Use 1 day or more." is a substring of the column's zero message, so
                    # also prove the board-only wording (#3061): no "Never goes stale" control.
                    self.assertNotIn("Never goes stale", resp.data["detail"])


class TemplateTests(TestCase):
    def test_user_template_carries_both_fields_and_drops_bad_values(self):
        owner = User.objects.create_user(username="st2916_t", password="pass")
        board = Board.objects.create(name="T", owner=owner)
        template = BoardTemplate.objects.create(
            name="T", slug="t-2916", description="d",
            columns_json=[
                {"name": "A", "staleness_threshold_days": 9},
                {"name": "B", "never_stale": True},
                {"name": "C", "staleness_threshold_days": 0, "never_stale": "yes"},
                {"name": "E", "staleness_threshold_days": "9" * 5000},
                {"name": "D"},
            ],
        )
        create_template_columns(board, template)
        cols = {c.name: (c.staleness_threshold_days, c.never_stale) for c in board.columns.all()}
        self.assertEqual(cols, {"A": (9, False), "B": (None, True), "C": (None, False), "D": (None, False), "E": (None, False)})

    def test_template_columns_are_audited_only_with_their_own_staleness(self):
        owner = User.objects.create_user(username="st2916_t2", password="pass")
        board = Board.objects.create(name="T2", owner=owner)
        template = BoardTemplate.objects.create(
            name="T2", slug="t2-2916", description="d",
            columns_json=[{"name": "A", "staleness_threshold_days": 9}, {"name": "B", "never_stale": True}, {"name": "D"}],
        )
        create_template_columns(board, template, actor=owner)
        rows = {
            c.name: list(BoardSettingChange.objects.filter(board=board, setting=f"column:{c.uid}:staleness"))
            for c in board.columns.all()
        }
        self.assertEqual([(r.old_value, r.new_value, r.actor_id) for r in rows["A"]], [("", "9", owner.pk)])
        self.assertEqual(len(rows["B"]), 1)
        self.assertEqual(rows["D"], [])

    def test_rest_board_create_audits_template_staleness_with_the_actor(self):
        """``perform_create`` passes ``actor=`` so the row names who created the board."""
        creator = User.objects.create_user(username="st2916_t3", password="pass")
        BoardTemplate.objects.create(
            name="T3", slug="t3-2916", description="d",
            columns_json=[{"name": "A", "staleness_threshold_days": 9}],
        )
        resp = self.client_for(creator).post(
            "/api/v1/boards/", {"name": "Via REST", "template": "t3-2916"}, format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        col = Column.objects.get(board_id=resp.json()["id"], name="A")
        rows = BoardSettingChange.objects.filter(board_id=col.board_id, setting=f"column:{col.uid}:staleness")
        self.assertEqual([(r.new_value, r.actor_id) for r in rows], [("9", creator.pk)])

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client


class StalenessMessageWordingParityTests(TestCase):
    """#3056: the client (``columnStalenessSettings.test.tsx`` table ``M``) and the server say the
    same words. The other tests use ``st.MSG_*``, so a backend-only reword stays green there; these
    literals go red and force the frontend table to follow."""

    def test_message_literals(self):
        self.assertEqual(st.MSG_REQUIRED, "Enter a number of days.")
        self.assertEqual(st.MSG_ZERO, "Use 1 day or more. To turn staleness off here, choose Never goes stale.")
        self.assertEqual(st.MSG_ZERO_BOARD, "Use 1 day or more.")
        self.assertEqual(st.MSG_ZERO_BOARD, models_module.MSG_ZERO_BOARD)
        self.assertEqual(st.MSG_ZERO, models_module.MSG_ZERO_COLUMN)
        self.assertEqual(st.MSG_TOO_MANY, "At most 36500 days (100 years).")
        self.assertEqual(st.MSG_NOT_A_NUMBER, "Enter a whole number of days, like 14.")
        self.assertEqual(st.MSG_NEGATIVE, "Enter a whole number of days, like 14.")
        self.assertEqual(st.MSG_PART_OF_DAY, "Whole days only.")

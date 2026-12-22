"""Lane health status history, confirm action and review cue (#2248).

Mirrors the board's #2242/#2244 tests for a swimlane pin:

* the explicit set-or-confirm action (``POST .../swimlanes/{id}/health-status/``)
  is the only writer of a note or a same-value (reconfirm) row; PATCH, create
  and the Django admin record only a change;
* the history read (``GET .../health-history/``) is open to every board role,
  the confirm to board admins only (checked before the body), and a lane of
  another board is a 404 for both;
* the lane review cue uses the board's ``health_review_days`` and applies to
  manual pins only, including a pin on an auto board, never a computed value;
* computed (#2245) lane changes are recorded without touching the pin's
  last-change columns;
* lane reads (list, ``/full/``, the broadcast) cost a constant number of
  queries with distinct setters, and every broadcast site carries the cue;
* import and export never carry the history or attribution.
"""
import datetime

from django.db import connection
from django.test import RequestFactory, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, Column, Swimlane, SwimlaneHealthChange
from boards.tests.test_swimlane_health_status import _capture_frames

Role = BoardMembership.Role
NEW_LANE_FIELDS = ("health_status_changed_at", "health_status_changed_by", "health_status_note", "health_review_due_at")


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


class _Base(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="lh_admin", password="pw", display_name="Priya")
        self.board = Board.objects.create(name="LB", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role=Role.ADMIN)
        self.lane = Swimlane.objects.create(board=self.board, name="Acme", position=0)
        self.base = f"/api/v1/boards/{self.board.pk}/swimlanes/{self.lane.pk}/"

    def _member(self, role):
        self._n = getattr(self, "_n", 0) + 1
        user = User.objects.create_user(username=f"lhm_{role}_{self._n}", password="pw")
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user

    def _post(self, body, user=None, base=None):
        return _client(user or self.admin).post(f"{base or self.base}health-status/", body, format="json")

    def _history(self, user=None, base=None):
        return _client(user or self.admin).get(f"{base or self.base}health-history/")


class LaneHealthHistoryTests(_Base):
    def test_confirm_records_from_to_by_note_and_read_fields(self):
        r = self._post({"status": "at_risk", "note": "Vendor slipped"})
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["health_status"], "at_risk")
        self.assertEqual(body["health_status_note"], "Vendor slipped")
        self.assertEqual(body["health_status_changed_by"]["id"], self.admin.pk)
        self.assertIsNotNone(body["health_status_changed_at"])
        change = SwimlaneHealthChange.objects.get(swimlane=self.lane)
        self.assertEqual((change.from_status, change.to_status, change.note), (None, "at_risk", "Vendor slipped"))
        self.assertEqual(change.changed_by, self.admin)
        self.assertEqual(change.kind, "manual")

    def test_reconfirm_only_through_the_action(self):
        self._post({"status": "at_risk"})
        first = Swimlane.objects.get(pk=self.lane.pk).health_status_changed_at
        # PATCH with the same value: no row, no clock move.
        r = _client(self.admin).patch(self.base, {"health_status": "at_risk"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(SwimlaneHealthChange.objects.filter(swimlane=self.lane).count(), 1)
        self.assertEqual(Swimlane.objects.get(pk=self.lane.pk).health_status_changed_at, first)
        # POST with the same value: a from == to row, the clock moves.
        r = self._post({"status": "at_risk", "note": "Still slipping"})
        self.assertEqual(r.status_code, 200, r.content)
        rows = list(SwimlaneHealthChange.objects.filter(swimlane=self.lane).order_by("id"))
        self.assertEqual(len(rows), 2)
        self.assertEqual((rows[1].from_status, rows[1].to_status), ("at_risk", "at_risk"))
        self.assertGreaterEqual(Swimlane.objects.get(pk=self.lane.pk).health_status_changed_at, first)

    def test_patch_change_records_without_note_and_ignores_a_note_field(self):
        r = _client(self.admin).patch(
            self.base, {"health_status": "off_track", "health_status_note": "forged"}, format="json",
        )
        self.assertEqual(r.status_code, 200, r.content)
        change = SwimlaneHealthChange.objects.get(swimlane=self.lane)
        self.assertEqual((change.from_status, change.to_status, change.note), (None, "off_track", None))
        self.assertIsNone(r.json()["health_status_note"])
        self.assertEqual(r.json()["health_status_changed_by"]["id"], self.admin.pk)

    def test_create_with_pin_records_from_nothing_and_without_pin_records_nothing(self):
        url = f"/api/v1/boards/{self.board.pk}/swimlanes/"
        r = _client(self.admin).post(url, {"name": "Beta", "health_status": "on_track"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        change = SwimlaneHealthChange.objects.get(swimlane_id=r.json()["id"])
        self.assertEqual((change.from_status, change.to_status), (None, "on_track"))
        r = _client(self.admin).post(url, {"name": "Gamma"}, format="json")
        self.assertFalse(SwimlaneHealthChange.objects.filter(swimlane_id=r.json()["id"]).exists())

    def test_clear_records_null_and_empty_clear_is_400(self):
        r = self._post({"status": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("status", r.json())
        self._post({"status": "at_risk"})
        r = self._post({"status": None})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(r.json()["health_status"])
        last = SwimlaneHealthChange.objects.filter(swimlane=self.lane).order_by("-id").first()
        self.assertEqual((last.from_status, last.to_status), ("at_risk", None))

    def test_roles_read_history_only_admins_confirm_and_outsiders_get_404(self):
        self._post({"status": "at_risk", "note": "n1"})
        for role in (Role.MEMBER, Role.COLLABORATOR, Role.VIEWER):
            user = self._member(role)
            # 403 even for an invalid body: the role check runs first (#2009).
            self.assertEqual(self._post({"status": "nope"}, user=user).status_code, 403, role)
            self.assertEqual(self._post({"status": "on_track"}, user=user).status_code, 403, role)
            r = self._history(user=user)
            self.assertEqual(r.status_code, 200, role)
            self.assertEqual(r.json()["results"][0]["note"], "n1")
        outsider = User.objects.create_user(username="lh_out", password="pw")
        self.assertEqual(self._post({"status": "on_track"}, user=outsider).status_code, 404)
        self.assertEqual(self._history(user=outsider).status_code, 404)
        self.assertEqual(APIClient().get(f"{self.base}health-history/").status_code, 401)
        self.assertEqual(APIClient().post(f"{self.base}health-status/", {"status": "on_track"}).status_code, 401)

    def test_lane_of_another_board_is_404_for_both(self):
        """IDOR: a lane id from board A through board B's URL."""
        other = Board.objects.create(name="Other", owner=self.admin)
        BoardMembership.objects.create(board=other, user=self.admin, role=Role.ADMIN)
        base = f"/api/v1/boards/{other.pk}/swimlanes/{self.lane.pk}/"
        self.assertEqual(self._post({"status": "on_track"}, base=base).status_code, 404)
        self.assertEqual(self._history(base=base).status_code, 404)
        self.assertFalse(SwimlaneHealthChange.objects.exists())

    def test_pending_password_change_is_refused(self):
        User.objects.filter(pk=self.admin.pk).update(must_change_password=True)
        self.admin.refresh_from_db()
        self.assertEqual(self._post({"status": "on_track"}).status_code, 403)
        self.assertEqual(self._history().status_code, 403)

    def test_history_newest_first_with_has_more(self):
        for i in range(21):
            self._post({"status": "at_risk" if i % 2 else "on_track"})
        body = self._history().json()
        self.assertEqual(len(body["results"]), 20)
        self.assertTrue(body["has_more"])
        stamps = [row["changed_at"] for row in body["results"]]
        self.assertEqual(stamps, sorted(stamps, reverse=True))
        older = _client(self.admin).get(f"{self.base}health-history/?offset=20").json()
        self.assertEqual(len(older["results"]), 1)
        self.assertFalse(older["has_more"])

    def test_confirm_broadcasts_swimlane_updated_with_the_new_fields(self):
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            resp = self._post({"status": "at_risk", "note": "n"})
            self.assertEqual(resp.status_code, 200)
        lane_frames = [f for f in frames if f["event"] == "swimlane.updated"]
        self.assertEqual(len(lane_frames), 1)
        data = lane_frames[0]["data"]
        self.assertEqual(data["health_status_note"], "n")
        self.assertEqual(data["health_status_changed_by"]["id"], self.admin.pk)
        # Public serializer: no admin-only lane fields on the broadcast.
        self.assertNotIn("contact_email", data)

    def test_deleting_the_setter_keeps_history_with_null_user(self):
        setter = self._member(Role.ADMIN)
        self._post({"status": "at_risk"}, user=setter)
        setter.delete()
        change = SwimlaneHealthChange.objects.get(swimlane=self.lane)
        self.assertIsNone(change.changed_by)
        self.assertIsNone(Swimlane.objects.get(pk=self.lane.pk).health_status_changed_by)

    def test_public_share_serializer_has_no_history_fields(self):
        from boards.serializers import PublicSwimlaneSerializer

        data = PublicSwimlaneSerializer(self.lane).data
        for name in NEW_LANE_FIELDS:
            self.assertNotIn(name, data)

    def test_django_admin_save_records_a_changed_pin_only(self):
        from django.contrib.admin.sites import AdminSite

        from boards.admin import SwimlaneAdmin

        site_admin = User.objects.create_superuser(username="lh_su", password="pw", email="su@example.test")
        model_admin = SwimlaneAdmin(Swimlane, AdminSite())
        request = RequestFactory().post("/")
        request.user = site_admin
        lane = Swimlane.objects.get(pk=self.lane.pk)
        lane.health_status = "off_track"
        with self.captureOnCommitCallbacks(execute=True):
            model_admin._lock_for_save(lane, True)
            model_admin.save_model(request, lane, None, True)
        change = SwimlaneHealthChange.objects.get(swimlane=self.lane)
        self.assertEqual((change.from_status, change.to_status, change.changed_by), (None, "off_track", site_admin))
        lane = Swimlane.objects.get(pk=self.lane.pk)
        model_admin._lock_for_save(lane, True)
        model_admin.save_model(request, lane, None, True)
        self.assertEqual(SwimlaneHealthChange.objects.filter(swimlane=self.lane).count(), 1)
        self.assertIn("health_status_changed_by", model_admin.readonly_fields)


class LaneReviewCueTests(_Base):
    def _lane_json(self, user=None):
        r = _client(user or self.admin).get(self.base)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def test_due_at_is_changed_at_plus_board_days_and_null_when_off(self):
        self._post({"status": "at_risk"})
        self.assertIsNone(self._lane_json()["health_review_due_at"])
        Board.objects.filter(pk=self.board.pk).update(health_review_days=7)
        lane = Swimlane.objects.get(pk=self.lane.pk)
        body = self._lane_json(self._member(Role.VIEWER))
        due = datetime.datetime.fromisoformat(body["health_review_due_at"].replace("Z", "+00:00"))
        self.assertEqual(due, lane.health_status_changed_at + datetime.timedelta(days=7))

    def test_past_threshold_then_reconfirm_moves_it_forward(self):
        Board.objects.filter(pk=self.board.pk).update(health_review_days=1)
        self._post({"status": "at_risk"})
        Swimlane.objects.filter(pk=self.lane.pk).update(
            health_status_changed_at=timezone.now() - datetime.timedelta(days=5),
        )
        old_due = self._lane_json()["health_review_due_at"]
        self._post({"status": "at_risk"})
        self.assertGreater(self._lane_json()["health_review_due_at"], old_due)

    def test_pin_without_recorded_change_gets_no_cue(self):
        Board.objects.filter(pk=self.board.pk).update(health_review_days=1)
        Swimlane.objects.filter(pk=self.lane.pk).update(health_status="at_risk")
        self.assertIsNone(self._lane_json()["health_review_due_at"])

    def test_pin_on_an_auto_board_gets_the_cue_and_a_computed_value_does_not(self):
        Board.objects.filter(pk=self.board.pk).update(health_review_days=1, health_auto_enabled=True)
        then = timezone.now() - datetime.timedelta(days=3)
        Swimlane.objects.filter(pk=self.lane.pk).update(computed_health_status="off_track", health_computed_at=then)
        body = self._lane_json()
        self.assertEqual(body["health_status_origin"], "computed")
        self.assertIsNone(body["health_review_due_at"])
        self._post({"status": "at_risk"})
        Swimlane.objects.filter(pk=self.lane.pk).update(health_status_changed_at=then)
        body = self._lane_json()
        self.assertEqual(body["health_status_origin"], "manual")
        self.assertIsNotNone(body["health_review_due_at"])

    def test_serializer_without_board_gives_no_cue(self):
        """Absent input: a lane serialized with no loaded board and no context board."""
        from boards.serializers import SwimlaneSerializer

        Board.objects.filter(pk=self.board.pk).update(health_review_days=1)
        self._post({"status": "at_risk"})
        bare = Swimlane.objects.only("id", "board_id", "health_status", "health_status_changed_at").get(pk=self.lane.pk)
        self.assertIsNone(SwimlaneSerializer(bare).data["health_review_due_at"])
        self.assertIsNone(SwimlaneSerializer(bare, context={}).data["health_review_due_at"])
        # A context board that is not the lane's board is ignored.
        other = Board.objects.create(name="O", owner=self.admin, health_review_days=1)
        self.assertIsNone(SwimlaneSerializer(bare, context={"board": other}).data["health_review_due_at"])
        board = Board.objects.get(pk=self.board.pk)
        self.assertIsNotNone(SwimlaneSerializer(bare, context={"board": board}).data["health_review_due_at"])

    def test_board_review_days_change_rebroadcasts_pinned_lanes_only(self):
        """The cue is computed from the board setting, so a change re-sends pinned lanes."""
        unpinned = Swimlane.objects.create(board=self.board, name="Free", position=1)
        pinned2 = Swimlane.objects.create(board=self.board, name="Pin2", position=2)
        self._post({"status": "at_risk"})
        self._post({"status": "on_track"}, base=f"/api/v1/boards/{self.board.pk}/swimlanes/{pinned2.pk}/")
        board_url = f"/api/v1/boards/{self.board.pk}/"

        def patch(days):
            with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
                r = _client(self.admin).patch(board_url, {"health_review_days": days}, format="json")
            self.assertEqual(r.status_code, 200, r.content)
            return {f["data"]["id"]: f["data"] for f in frames if f["event"] == "swimlane.updated"}

        updates = patch(7)
        self.assertEqual(set(updates), {self.lane.pk, pinned2.pk})
        self.assertNotIn(unpinned.pk, updates)
        for lane in (self.lane, pinned2):
            changed_at = Swimlane.objects.get(pk=lane.pk).health_status_changed_at
            due = datetime.datetime.fromisoformat(updates[lane.pk]["health_review_due_at"].replace("Z", "+00:00"))
            self.assertEqual(due, changed_at + datetime.timedelta(days=7))
        updates = patch(1)
        self.assertEqual(set(updates), {self.lane.pk, pinned2.pk})
        # An unrelated board PATCH re-sends nothing.
        self.assertEqual(patch(1), {})
        updates = patch(None)
        self.assertEqual(set(updates), {self.lane.pk, pinned2.pk})
        self.assertTrue(all(u["health_review_due_at"] is None for u in updates.values()))

    def test_every_broadcast_site_carries_the_cue(self):
        """One check per lane read site that feeds a swimlane.updated payload."""
        from boards.serializers import SwimlaneSerializer
        from boards.services import health_compute, stages
        from boards.views.swimlanes import _refetch_swimlane

        Board.objects.filter(pk=self.board.pk).update(health_review_days=3)
        self._post({"status": "at_risk"})
        self.assertIsNotNone(SwimlaneSerializer(_refetch_swimlane(self.lane)).data["health_review_due_at"])
        for sender in (
            lambda: health_compute._send_lane_updates(self.board.pk, [self.lane.pk]),
            lambda: stages.record_lane_updates(self.board.pk, [self.lane.pk], self.admin.pk),
        ):
            with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
                sender()
            data = [f["data"] for f in frames if f["event"] == "swimlane.updated"]
            self.assertEqual(len(data), 1)
            self.assertIsNotNone(data[0]["health_review_due_at"])
            self.assertEqual(data[0]["health_status_changed_by"]["id"], self.admin.pk)
        # Collapse (its own refetch).
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            r = _client(self.admin).patch(f"{self.base}set-collapsed/", {"is_collapsed": True}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        data = [f["data"] for f in frames if f["event"] == "swimlane.updated"]
        self.assertEqual(len(data), 1)
        self.assertIsNotNone(data[0]["health_review_due_at"])
        # Reorder: the response rows and the swimlane.reordered frame carry it.
        other = Swimlane.objects.create(board=self.board, name="Other", position=1)
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            r = _client(self.admin).post(
                f"/api/v1/boards/{self.board.pk}/swimlanes/reorder/",
                {"order": [other.pk, self.lane.pk]}, format="json",
            )
        self.assertEqual(r.status_code, 200, r.content)
        pinned = next(row for row in r.json() if row["id"] == self.lane.pk)
        self.assertIsNotNone(pinned["health_review_due_at"])
        reordered = [f["data"] for f in frames if f["event"] == "swimlane.reordered"]
        self.assertEqual(len(reordered), 1)
        framed = next(row for row in reordered[0]["swimlanes"] if row["id"] == self.lane.pk)
        self.assertIsNotNone(framed["health_review_due_at"])
        # Custom field write that broadcasts lanes (a dimension delete's cascade).
        from boards.views.custom_fields import CustomFieldDefinitionViewSet

        request = RequestFactory().delete("/")
        request.user = self.admin
        view = CustomFieldDefinitionViewSet()
        view.request = request
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            view._broadcast_tracks_removed(self.board.pk, [], [self.lane.pk])
        data = [f["data"] for f in frames if f["event"] == "swimlane.updated"]
        self.assertEqual(len(data), 1)
        self.assertIsNotNone(data[0]["health_review_due_at"])
        full = _client(self.admin).get(f"/api/v1/boards/{self.board.pk}/full/").json()
        lane = next(lane for lane in full["swimlanes"] if lane["id"] == self.lane.pk)
        self.assertIsNotNone(lane["health_review_due_at"])
        listed = _client(self.admin).get(f"/api/v1/boards/{self.board.pk}/swimlanes/").json()
        rows = listed["results"] if isinstance(listed, dict) else listed
        self.assertIsNotNone(next(r for r in rows if r["id"] == self.lane.pk)["health_review_due_at"])


class AdminReviewDaysResendTests(_Base):
    def test_admin_save_resends_pinned_lanes_only(self):
        from django.contrib import admin as dj_admin

        from boards.admin import BoardAdmin

        self._post({"status": "at_risk"})
        unpinned = Swimlane.objects.create(board=self.board, name="Free", position=1)
        staff = User.objects.create_superuser(username="lh_root", password="pw")
        request = RequestFactory().post("/")
        request.user = staff
        model_admin = BoardAdmin(Board, dj_admin.site)
        board = Board.objects.get(pk=self.board.pk)
        board.health_review_days = 5
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            model_admin.save_model(request, board, None, True)
        lane_ids = [f["data"]["id"] for f in frames if f["event"] == "swimlane.updated"]
        self.assertEqual(lane_ids, [self.lane.pk])
        self.assertNotIn(unpinned.pk, lane_ids)
        # An unrelated admin edit does not re-send.
        board = Board.objects.get(pk=self.board.pk)
        board.name = "Renamed"
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            model_admin.save_model(request, board, None, True)
        self.assertFalse([f for f in frames if f["event"] == "swimlane.updated"])


class LaneComputedHistoryTests(_Base):
    def test_computed_change_records_a_row_and_leaves_the_pin_columns(self):
        from boards.services.health_compute import clear_computed_health, compute_board_health

        Board.objects.filter(pk=self.board.pk).update(health_auto_enabled=True, health_off_track_cards=1)
        self._post({"status": "on_track", "note": "pinned"})
        pin = Swimlane.objects.get(pk=self.lane.pk)
        column = Column.objects.create(board=self.board, name="Doing", position=0)
        Card.objects.create(
            board=self.board, column=column, swimlane=self.lane, title="late",
            due_date=timezone.now().date() - datetime.timedelta(days=2), position=0,
        )
        compute_board_health(self.board.pk)
        rows = SwimlaneHealthChange.objects.filter(swimlane=self.lane, kind="computed")
        self.assertEqual(rows.count(), 1)
        row = rows.get()
        self.assertIsNone(row.changed_by)
        self.assertTrue(row.reason.startswith("Auto:"))
        self.assertIsNone(row.from_status)
        # A second run with the same status writes no row.
        compute_board_health(self.board.pk)
        self.assertEqual(rows.count(), 1)
        lane = Swimlane.objects.get(pk=self.lane.pk)
        self.assertEqual(
            (lane.health_status_changed_at, lane.health_status_note, lane.health_status_changed_by_id),
            (pin.health_status_changed_at, "pinned", self.admin.pk),
        )
        # Auto turned off: a clear is a computed change too.
        board = Board.objects.get(pk=self.board.pk)
        clear_computed_health(board)
        last = SwimlaneHealthChange.objects.filter(swimlane=self.lane).order_by("-id").first()
        self.assertEqual((last.kind, last.to_status, last.reason), ("computed", None, "Auto health status turned off"))


class LaneQueryCountTests(TestCase):
    """Distinct setters must not add queries per lane (select_related at every read site)."""

    def _build(self, n):
        admin = User.objects.create_user(username=f"lq_admin{n}", password="pw")
        board = Board.objects.create(name=f"Q{n}", owner=admin, health_review_days=7)
        BoardMembership.objects.create(board=board, user=admin, role=Role.ADMIN)
        for i in range(n):
            setter = User.objects.create_user(username=f"lq{n}_{i}", password="pw")
            Swimlane.objects.create(
                board=board, name=f"L{i}", position=i, health_status="at_risk",
                health_status_changed_by=setter, health_status_changed_at=timezone.now(),
            )
        return admin, board

    def _counts(self, admin, board):
        counts = {}
        for url in (f"/api/v1/boards/{board.pk}/swimlanes/", f"/api/v1/boards/{board.pk}/full/",
                    f"/api/v1/boards/{board.pk}/"):
            with CaptureQueriesContext(connection) as ctx:
                r = _client(admin).get(url)
            self.assertEqual(r.status_code, 200, url)
            counts[url.rsplit(str(board.pk), 1)[-1] or "detail"] = len(ctx.captured_queries)
        from boards.services.health_compute import _send_lane_updates

        lane_ids = list(board.swimlanes.values_list("pk", flat=True))
        with CaptureQueriesContext(connection) as ctx, _capture_frames():
            _send_lane_updates(board.pk, lane_ids)
        counts["broadcast"] = len(ctx.captured_queries)
        return counts

    def test_constant_queries_one_vs_ten_lanes(self):
        one, ten = self._counts(*self._build(1)), self._counts(*self._build(10))
        # One swimlane.updated per lane is one change-feed row each, and
        # nothing else per lane: no setter or board fetch.
        self.assertEqual(ten.pop("broadcast") - one.pop("broadcast"), 9)
        self.assertEqual(one, ten)


class LaneImportExportTests(_Base):
    def test_export_carries_no_attribution_and_import_restores_no_history(self):
        import json

        Column.objects.create(board=self.board, name="To Do", position=0)
        Swimlane.objects.create(board=self.board, name="Free lane", position=99)
        self._post({"status": "at_risk", "note": "secret-note-7319.58"})
        r = _client(self.admin).get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(r.status_code, 200)
        raw = b"".join(r.streaming_content) if getattr(r, "streaming", False) else r.content
        text = raw.decode()
        self.assertNotIn("secret-note-7319.58", text)
        self.assertNotIn("health_status_changed", text)
        payload = json.loads(text)
        from django.core.files.uploadedfile import SimpleUploadedFile

        upload = SimpleUploadedFile("b.json", json.dumps(payload).encode(), content_type="application/json")
        r = _client(self.admin).post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(r.status_code, 201, r.content)
        new_id = r.json()["id"]
        lanes = Swimlane.objects.filter(board_id=new_id)
        self.assertTrue(lanes.exists())
        self.assertFalse(SwimlaneHealthChange.objects.filter(swimlane__in=lanes).exists())
        # An imported pin is credited to the importer (as a board's is) and so
        # gets the review cue, but writes no history row (#2248).
        pinned = lanes.get(name=self.lane.name)
        self.assertIsNotNone(pinned.health_status_changed_at)
        self.assertEqual(pinned.health_status_changed_by_id, self.admin.pk)
        # Absent input: a lane with no status gets no credit and no review clock.
        free = lanes.get(name="Free lane")
        self.assertIsNone(free.health_status)
        self.assertIsNone(free.health_status_changed_at)
        self.assertIsNone(free.health_status_changed_by_id)


class AdminHealthHistoryInlineTests(_Base):
    """The read-only lane health history inline on the swimlane admin page (#3052)."""

    def setUp(self):
        super().setUp()
        from django.contrib import admin as dj_admin
        from boards.admin import SwimlaneHealthChangeInline

        self.inline = SwimlaneHealthChangeInline(Swimlane, dj_admin.site)
        self.staff = User.objects.create_superuser(username="lh_staff", password="pw", email="s@example.com")
        self.request = RequestFactory().get("/")
        self.request.user = self.staff
        now = timezone.now()
        for n, (frm, to) in enumerate([(None, "at_risk"), ("at_risk", "on_track")]):
            SwimlaneHealthChange.objects.create(
                swimlane=self.lane, from_status=frm, to_status=to, changed_by=self.admin,
                changed_at=now - datetime.timedelta(days=5 - n),
            )

    def test_is_read_only_even_for_a_superuser(self):
        self.assertFalse(self.inline.has_add_permission(self.request, self.lane))
        self.assertFalse(self.inline.has_change_permission(self.request, self.lane))
        self.assertFalse(self.inline.has_delete_permission(self.request, self.lane))
        self.assertTrue(set(self.inline.fields) <= set(self.inline.readonly_fields))

    def test_lists_newest_first_with_one_query(self):
        with CaptureQueriesContext(connection) as ctx:
            rows = list(self.inline.get_queryset(self.request).filter(swimlane=self.lane))
            names = [r.changed_by.display_name for r in rows]
        self.assertEqual([r.to_status for r in rows], ["on_track", "at_risk"])
        self.assertEqual(names, ["Priya", "Priya"])
        self.assertEqual(len(ctx), 1)

    # The manifest storage has no entries without collectstatic.
    @override_settings(STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    })
    def test_change_page_renders_the_history(self):
        client = self.client_class()
        client.force_login(self.staff)
        r = client.get(f"/admin/boards/swimlane/{self.lane.pk}/change/")
        self.assertEqual(r.status_code, 200)
        self.assertContains(r, "Health history")
        self.assertContains(r, "on_track")

    @override_settings(STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    })
    def test_posting_the_change_form_records_exactly_one_row_per_real_change(self):
        """The inline is read-only, so a POST with its management form must not
        touch existing rows, and a real status change adds exactly one (#3052)."""
        client = self.client_class()
        client.force_login(self.staff)
        url = f"/admin/boards/swimlane/{self.lane.pk}/change/"
        existing = list(SwimlaneHealthChange.objects.filter(swimlane=self.lane).order_by("id").values())
        n = len(existing)
        self.assertEqual(n, 2)

        def post(**overrides):
            r = client.get(url)
            self.assertEqual(r.status_code, 200)
            data = {}
            for name in r.context["adminform"].form.fields:
                value = r.context["adminform"].form[name].value()
                if value is None or value is False:
                    continue
                data[name] = value
            prefix = r.context["inline_admin_formsets"][0].formset.prefix
            data.update({
                f"{prefix}-TOTAL_FORMS": str(n), f"{prefix}-INITIAL_FORMS": str(n),
                f"{prefix}-MIN_NUM_FORMS": "0", f"{prefix}-MAX_NUM_FORMS": "1000",
            })
            data.update(overrides)
            resp = client.post(url, data)
            self.assertEqual(resp.status_code, 302, getattr(resp, "context", None) and resp.context["errors"])

        rows = SwimlaneHealthChange.objects.filter(swimlane=self.lane)
        post(health_status="at_risk")
        self.assertEqual(rows.count(), n + 1)
        self.assertEqual(list(rows.order_by("id").values())[:n], existing)
        newest = rows.order_by("-id").first()
        self.assertEqual(newest.to_status, "at_risk")
        self.assertEqual(newest.changed_by_id, self.staff.pk)
        # An unchanged re-save records nothing.
        n += 1  # the formset now lists the new row too
        post(health_status="at_risk")
        self.assertEqual(rows.count(), n)

"""Threshold marks on swimlane custom fields (#2217).

An admin-only swimlane field's definition reaches every board role (1.x
contract), but its thresholds follow its values: board admins and site admins
only. These tests walk every surface that can carry a definition: the REST list
and retrieve, ``/full/``, the board socket, the change feed, webhooks (the feed
at a fixed viewer role) and the JSON export.
"""
import json
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from boards.models import (
    THRESHOLD_DEFAULTS, Board, BoardEvent, CustomFieldDefinition,
    SwimlaneCustomFieldDefinition,
)
from boards.permissions import (
    LANE_FIELD_DEFINITION_EVENTS,
    without_admin_only_lane_threshold_config,
    without_admin_only_lane_thresholds,
)
from boards.serializers import (
    BROADCAST_PAYLOAD_CONTEXT_KEY, BoardEventSerializer, SwimlaneCustomFieldDefinitionSerializer,
)
from boards.services.feed import serialize_feed_rows
from boards.tests.conftest import (
    _make_board, _make_column, _make_membership, _make_swimlane, _make_user,
)
from boards.tests.test_event_payload_scoping import _board_consumer, _deliver
from webhooks.dispatch import WEBHOOK_READER_ROLE

#: Never pure digits (#2866): an autoincrement id could match it by accident.
SENTINEL = 7319.58
CONFIG = {
    **THRESHOLD_DEFAULTS,
    "threshold_direction": "above", "threshold_warn": SENTINEL, "threshold_alert": 9001.25,
}
#: #2219: the two newer shapes, which live in columns of their own.
BAND_CONFIG = {
    **THRESHOLD_DEFAULTS, "threshold_direction": "band",
    "threshold_low_alert": -6204.37, "threshold_low_warn": -5108.29,
    "threshold_high_warn": SENTINEL, "threshold_high_alert": 9001.25,
}
FIXED_DATE_CONFIG = {
    **THRESHOLD_DEFAULTS, "threshold_direction": "above",
    "threshold_warn_date": "2031-07-19", "threshold_alert_date": "2031-08-23",
}
#: Every key set at once. No field can hold this; the redaction must not care.
EVERY_KEY = {
    **BAND_CONFIG, **{k: v for k, v in FIXED_DATE_CONFIG.items() if k.endswith("_date")},
    "threshold_warn": 4417.63, "threshold_alert": 4418.64,
    "threshold_warn_days": 31, "threshold_alert_days": 32,
}
SEES_CONFIG = {
    "viewer": False, "collaborator": False, "member": False, "admin": True, "site_admin": True,
}


def _config(row):
    return {key: row[key] for key in THRESHOLD_DEFAULTS}


class LaneThresholdBase(TestCase):
    #: The admin-only field's type and thresholds. The transport classes run
    #: again with the other shapes (see the bottom of the file).
    field_type = "number"
    config = CONFIG

    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.owner = _make_user("lt_owner")
        self.board = _make_board(self.owner, name="Lane thresholds")
        self.lane = _make_swimlane(self.board, "Acme", 0)
        self.users = {"admin": self.owner}
        for role in ("viewer", "collaborator", "member"):
            self.users[role] = _make_user(f"lt_{role}")
            _make_membership(self.board, self.users[role], role)
        self.users["site_admin"] = _make_user("lt_site_admin", can_access_all_content=True)
        self.secret = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Margin", field_type=self.field_type, position=0,
            is_admin_only=True, **self.config,
        )
        self.shared = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Seats", field_type="number", position=1,
            # Its own alert, so no value of the admin-only field is in its row.
            is_admin_only=False, **{**CONFIG, "threshold_warn": 12.5, "threshold_alert": 3307.5},
        )
        self.base = f"/api/v1/boards/{self.board.pk}/swimlane-custom-fields/"

    def client_for(self, role):
        client = APIClient()
        client.force_authenticate(user=self.users[role])
        return client

    def write_all_four_events(self):
        """Drive every definition writer over HTTP; return its frames by event type."""
        BoardEvent.objects.filter(board_id=self.board.pk).delete()
        admin = self.client_for("admin")
        # A tier write on an unset board materializes it: bulk_updated + updated.
        changed = admin.patch(f"{self.base}{self.secret.pk}/", {"band_visibility": "band"}, format="json")
        self.assertEqual(changed.status_code, 200, changed.data)
        created = admin.post(
            self.base, {"name": "New", "field_type": self.field_type, "is_admin_only": True, **self.config},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        ids = list(SwimlaneCustomFieldDefinition.objects.filter(board=self.board).values_list("pk", flat=True))
        reordered = admin.post(f"{self.base}reorder/", {"order": ids[::-1]}, format="json")
        self.assertEqual(reordered.status_code, 200, reordered.data)
        self.assertEqual(_config(next(r for r in reordered.data if r["id"] == self.secret.pk)), self.config)
        frames = {e.event: e.data for e in BoardEvent.objects.filter(board_id=self.board.pk)}
        self.assertLessEqual(set(LANE_FIELD_DEFINITION_EVENTS), set(frames))
        return {event: frames[event] for event in LANE_FIELD_DEFINITION_EVENTS}

    def assert_sentinels(self, payload, *, visible):
        text = json.dumps(payload)
        for key, value in self.config.items():
            if value is not None and key != "threshold_direction":
                self.assertEqual(str(value) in text, visible, key)

    def assert_event_rows(self, data, *, visible):
        rows = data.get("swimlane_custom_fields", [data])
        secret_rows = [row for row in rows if row["is_admin_only"]]
        self.assertTrue(secret_rows)
        for row in secret_rows:
            self.assertEqual(_config(row), self.config if visible else THRESHOLD_DEFAULTS)
            self.assertIn(row["name"], ("Margin", "New"))  # the rest of the definition stays
        for row in rows:
            if row["name"] == "Seats":
                self.assertEqual(row["threshold_warn"], 12.5)


class SocketTests(LaneThresholdBase):
    def test_every_definition_event_by_role(self):
        for event, data in self.write_all_four_events().items():
            for role, visible in SEES_CONFIG.items():
                with self.subTest(event=event, role=role):
                    consumer = _board_consumer(self.board, self.users[role], role)
                    sent = _deliver(consumer, "board_event", {"event": event, "data": data})
                    self.assert_event_rows(sent["data"], visible=visible)
                    self.assert_sentinels(sent, visible=visible)

    def test_a_frame_without_the_flag_is_redacted(self):
        frame = {"event": "swimlane_custom_field.updated", "data": {"id": 1, "name": "M", **self.config}}
        sent = _deliver(_board_consumer(self.board, self.users["member"], "member"), "board_event", frame)
        self.assertEqual(_config(sent["data"]), THRESHOLD_DEFAULTS)

    def test_a_deleted_frame_and_malformed_frames_pass_through(self):
        consumer = _board_consumer(self.board, self.users["viewer"], "viewer")
        for frame in (
            {"event": "swimlane_custom_field.deleted", "data": {"swimlane_custom_field_uid": "u"}},
            {"event": "swimlane_custom_field.reordered", "data": {"swimlane_custom_fields": ["x", None]}},
        ):
            self.assertEqual(_deliver(consumer, "board_event", frame), frame)


class FeedTests(LaneThresholdBase):
    def feed(self, role):
        resp = self.client_for(role).get(f"/api/v1/boards/{self.board.pk}/events/")
        self.assertEqual(resp.status_code, 200, resp.data)
        return {row["event"]: row["data"] for row in resp.data["results"]}

    def test_every_definition_event_by_role(self):
        self.write_all_four_events()
        for role, visible in SEES_CONFIG.items():
            rows = self.feed(role)
            for event in LANE_FIELD_DEFINITION_EVENTS:
                with self.subTest(event=event, role=role):
                    self.assert_event_rows(rows[event], visible=visible)

    def test_row_stored_while_shared_is_redacted_once_the_field_is_admin_only(self):
        """The row's own flag says shared; the field's current flag decides."""
        self.client_for("admin").patch(
            f"{self.base}{self.shared.pk}/", {"field_type": self.field_type, **self.config}, format="json",
        )
        stored = BoardEvent.objects.filter(event="swimlane_custom_field.updated").latest("id")
        self.assertIs(stored.data["is_admin_only"], False)
        for role in SEES_CONFIG:
            self.assertEqual(_config(self.feed(role)[stored.event]), self.config, role)
        SwimlaneCustomFieldDefinition.objects.filter(pk=self.shared.pk).update(is_admin_only=True)
        for role, visible in SEES_CONFIG.items():
            with self.subTest(role=role):
                row = self.feed(role)[stored.event]
                self.assertEqual(_config(row), self.config if visible else THRESHOLD_DEFAULTS)
                self.assertEqual(row["name"], "Seats")
        self.shared.delete()
        self.assertEqual(_config(self.feed("viewer")[stored.event]), THRESHOLD_DEFAULTS)

    def test_webhook_reader_gets_no_admin_only_thresholds(self):
        self.write_all_four_events()
        rows = BoardEvent.objects.filter(board_id=self.board.pk, event__in=LANE_FIELD_DEFINITION_EVENTS)
        delivered = serialize_feed_rows(self.board.pk, rows, role=WEBHOOK_READER_ROLE, reader_id=None)
        self.assertEqual({row["event"] for row in delivered}, set(LANE_FIELD_DEFINITION_EVENTS))
        for row in delivered:
            # Materializing the tiers also sends one row for the shared field.
            if row["data"].get("name") != "Seats":
                with self.subTest(event=row["event"]):
                    self.assert_event_rows(row["data"], visible=False)
        self.assert_sentinels(delivered, visible=False)


class RestTests(LaneThresholdBase):
    def test_list_retrieve_and_full_by_role(self):
        for role, visible in SEES_CONFIG.items():
            client = self.client_for(role)
            listed = client.get(self.base).data
            listed = listed["results"] if isinstance(listed, dict) else listed
            full = client.get(f"/api/v1/boards/{self.board.pk}/full/").data
            by_surface = {
                "list": {r["id"]: r for r in listed},
                "retrieve": {
                    pk: client.get(f"{self.base}{pk}/").data for pk in (self.secret.pk, self.shared.pk)
                },
                "full": {r["id"]: r for r in full["swimlane_custom_field_definitions"]},
            }
            for surface, rows in by_surface.items():
                with self.subTest(role=role, surface=surface):
                    secret = rows[self.secret.pk]
                    self.assertEqual(_config(secret), self.config if visible else THRESHOLD_DEFAULTS)
                    # Only the thresholds are withheld (1.x contract).
                    self.assertEqual((secret["name"], secret["is_admin_only"]), ("Margin", True))
                    self.assertEqual(rows[self.shared.pk]["threshold_warn"], 12.5)

    def test_ordering_by_a_threshold_has_no_effect(self):
        """Sorting by it would reveal an admin-only field's thresholds by position."""
        def ids(query):
            data = self.client_for("viewer").get(f"{self.base}{query}").data
            return [r["id"] for r in (data["results"] if isinstance(data, dict) else data)]

        for key in THRESHOLD_DEFAULTS:
            with self.subTest(key=key):
                self.assertEqual(ids(f"?ordering={key}"), ids(""))
                self.assertEqual(ids(f"?ordering=-{key}"), ids(""))
        self.assertNotEqual(ids("?ordering=-name"), ids("?ordering=name"))


class AbsentInputTests(LaneThresholdBase):
    """#1075: the guard built without its input shows less, never more."""

    def test_absent_role_redacts_and_the_broadcast_marker_does_not(self):
        self.assertEqual(
            _config(SwimlaneCustomFieldDefinitionSerializer(self.secret).data), THRESHOLD_DEFAULTS,
        )
        self.assertEqual(
            _config(SwimlaneCustomFieldDefinitionSerializer(
                self.secret, context={BROADCAST_PAYLOAD_CONTEXT_KEY: True},
            ).data), self.config,
        )
        self.assertEqual(
            SwimlaneCustomFieldDefinitionSerializer(self.shared).data["threshold_warn"], 12.5,
        )

    def test_feed_row_without_role_or_shareable_ids_redacts(self):
        row = BoardEvent.objects.create(
            board_id=self.board.pk, event="swimlane_custom_field.updated",
            data={"id": self.shared.pk, "is_admin_only": False, **self.config},
        )
        ids = frozenset({self.shared.pk})
        no_ids = BoardEventSerializer(row, context={"role": "viewer"}).data["data"]
        self.assertEqual(_config(no_ids), THRESHOLD_DEFAULTS)
        no_role_admin_only = {**row.data, "is_admin_only": True}
        row.data = no_role_admin_only
        no_role = BoardEventSerializer(row, context={"shareable_swimlane_field_ids": ids}).data["data"]
        self.assertEqual(_config(no_role), THRESHOLD_DEFAULTS)


class RedactionHelperTests(SimpleTestCase):
    def test_flag_must_say_shared(self):
        for flag in ({}, {"is_admin_only": None}, {"is_admin_only": 0}, {"is_admin_only": True}):
            with self.subTest(flag=flag):
                out = without_admin_only_lane_thresholds({"id": 1, **flag, **EVERY_KEY}, "member")
                self.assertEqual(_config(out), THRESHOLD_DEFAULTS)
        shared = {"id": 1, "is_admin_only": False, **CONFIG}
        self.assertIs(without_admin_only_lane_thresholds(shared, None), shared)

    def test_malformed_stored_ids_redact_without_raising(self):
        for pk in ([1], {"id": 1}, True, "1", None):
            with self.subTest(pk=pk):
                out = without_admin_only_lane_thresholds(
                    {"id": pk, "is_admin_only": False, **EVERY_KEY}, "viewer", shareable_ids=frozenset({1}),
                )
                self.assertEqual(_config(out), THRESHOLD_DEFAULTS)

    def test_a_row_from_before_the_feature_gains_no_keys(self):
        old = {"id": 1, "name": "M", "is_admin_only": True}
        self.assertEqual(without_admin_only_lane_thresholds(old, "viewer"), old)

    def test_other_events_are_untouched(self):
        data = {"is_admin_only": True, **CONFIG}
        self.assertIs(without_admin_only_lane_threshold_config("custom_field.updated", data, None), data)

    def test_the_input_is_not_mutated(self):
        data = {"swimlane_custom_fields": [{"id": 1, "is_admin_only": True, **CONFIG}]}
        without_admin_only_lane_threshold_config("swimlane_custom_field.reordered", data, "viewer")
        self.assertEqual(data["swimlane_custom_fields"][0]["threshold_warn"], SENTINEL)

    def test_both_models_declare_the_same_columns(self):
        for name in THRESHOLD_DEFAULTS:
            card = CustomFieldDefinition._meta.get_field(name).deconstruct()[1:]
            lane = SwimlaneCustomFieldDefinition._meta.get_field(name).deconstruct()[1:]
            self.assertEqual(card, lane, name)


class ValidationTests(LaneThresholdBase):
    def _patch(self, field, body, role="admin"):
        return self.client_for(role).patch(f"{self.base}{field.pk}/", body, format="json")

    def test_a_pair_is_checked_against_the_stored_half(self):
        resp = self._patch(self.shared, {"threshold_warn": 9001.25})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("threshold_alert", resp.data)
        self.assertEqual(self._patch(self.shared, {"threshold_warn": 40}).data["threshold_warn"], 40)

    def test_off_needs_empty_values_and_a_direction_needs_one(self):
        self.assertIn("threshold_direction", self._patch(self.shared, {"threshold_direction": ""}).data)
        off = self._patch(self.shared, dict(THRESHOLD_DEFAULTS))
        self.assertEqual((off.status_code, _config(off.data)), (200, THRESHOLD_DEFAULTS))
        self.assertIn("threshold_warn", self._patch(self.shared, {"threshold_direction": "below"}).data)

    def test_types(self):
        admin = self.client_for("admin")
        date = admin.post(self.base, {
            "name": "Renewal", "field_type": "date", "threshold_direction": "below",
            "threshold_warn_days": 30, "threshold_alert_days": 7,
        }, format="json")
        self.assertEqual((date.status_code, date.data["threshold_warn_days"]), (201, 30), date.data)
        for body, key in (
            ({"name": "A", "field_type": "text", "threshold_direction": "above"}, "threshold_direction"),
            ({"name": "B", "field_type": "date", "threshold_direction": "above", "threshold_warn": 1}, "threshold_warn"),
            ({"name": "C", "field_type": "number", "threshold_direction": "above", "threshold_warn_days": 1}, "threshold_warn_days"),
        ):
            with self.subTest(body=body):
                resp = admin.post(self.base, body, format="json")
                self.assertEqual(resp.status_code, 400)
                self.assertIn(key, resp.data)

    def test_an_older_client_leaves_them_alone(self):
        created = self.client_for("admin").post(self.base, {"name": "Old", "field_type": "number"}, format="json")
        self.assertEqual((created.status_code, _config(created.data)), (201, THRESHOLD_DEFAULTS))
        self._patch(self.shared, {"name": "Renamed"})
        self.shared.refresh_from_db()
        self.assertEqual(self.shared.threshold_warn, 12.5)

    def test_only_admins_write(self):
        for role in ("viewer", "collaborator", "member"):
            self.assertEqual(self._patch(self.shared, {"threshold_warn": 1}, role).status_code, 403, role)


class ExportImportTests(LaneThresholdBase):
    def setUp(self):
        super().setUp()
        _make_column(self.board, "To do", 0)
        Board.objects.filter(pk=self.board.pk).update(export_min_role="viewer")

    def export(self, role):
        resp = self.client_for(role).get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        return json.loads(resp.content if not resp.streaming else b"".join(resp.streaming_content))

    def do_import(self, data):
        from django.core.files.uploadedfile import SimpleUploadedFile

        resp = self.client_for("admin").post("/api/v1/boards/import/", {
            "file": SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json"),
        }, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.data)
        new = Board.objects.exclude(pk=self.board.pk).latest("id")
        return {d.name: d for d in new.swimlane_custom_field_definitions.all()}

    def test_round_trip_keeps_the_config(self):
        data = self.export("admin")
        self.assertEqual(data["schema_version"], 2)
        rows = self.do_import(data)
        margin = SwimlaneCustomFieldDefinitionSerializer(rows["Margin"], context={"role": "admin"}).data
        self.assertEqual(_config(margin), self.config)
        self.assertEqual(rows["Seats"].threshold_warn, 12.5)

    def test_a_file_from_before_thresholds_imports_with_them_off(self):
        data = self.export("admin")
        for row in data["swimlane_custom_fields"]:
            for key in THRESHOLD_DEFAULTS:
                del row[key]
        for row in self.do_import(data).values():
            self.assertEqual({k: getattr(row, k) for k in THRESHOLD_DEFAULTS}, THRESHOLD_DEFAULTS)

    def test_a_non_admin_export_carries_no_admin_only_definition(self):
        data = self.export("member")
        self.assertEqual([r["name"] for r in data["swimlane_custom_fields"]], ["Seats"])
        self.assert_sentinels({**data, "exported_at": None}, visible=False)


# #2219: every transport again with the newer shapes. Their values live in
# columns the one-sided config never sets, so the runs above cannot show a leak
# of them.

class BandSocketTests(SocketTests):
    config = BAND_CONFIG


class BandFeedTests(FeedTests):
    config = BAND_CONFIG


class BandRestTests(RestTests):
    config = BAND_CONFIG


class BandAbsentInputTests(AbsentInputTests):
    config = BAND_CONFIG


class BandExportImportTests(ExportImportTests):
    config = BAND_CONFIG


class FixedDateSocketTests(SocketTests):
    field_type, config = "date", FIXED_DATE_CONFIG


class FixedDateFeedTests(FeedTests):
    field_type, config = "date", FIXED_DATE_CONFIG


class FixedDateRestTests(RestTests):
    field_type, config = "date", FIXED_DATE_CONFIG


class FixedDateAbsentInputTests(AbsentInputTests):
    field_type, config = "date", FIXED_DATE_CONFIG


class FixedDateExportImportTests(ExportImportTests):
    field_type, config = "date", FIXED_DATE_CONFIG

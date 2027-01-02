"""Band and fixed-date thresholds on custom field definitions (#2219).

Both definition models share one validator, so every case here runs against the
card field and the swimlane field endpoint. Who may read an admin-only swimlane
field's thresholds is covered in ``test_swimlane_field_thresholds_2217.py``,
which runs each transport with these shapes too.
"""
import json
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase
from rest_framework import serializers
from rest_framework.test import APIClient

from boards.models import (
    THRESHOLD_DEFAULTS, Board, CustomFieldDefinition, SwimlaneCustomFieldDefinition,
)
from boards.serializers import (
    THRESHOLD_BAND_KEYS, THRESHOLD_DATE_KEYS, THRESHOLD_FIXED_DATE_KEYS, THRESHOLD_NUMBER_KEYS,
    validate_thresholds,
)
from boards.tests.conftest import _make_board, _make_column, _make_swimlane, _make_user

#: The keys a client from before #2219 knows and sends.
OLD_KEYS = ("threshold_direction", *THRESHOLD_NUMBER_KEYS, *THRESHOLD_DATE_KEYS)
NEW_KEYS = (*THRESHOLD_BAND_KEYS, *THRESHOLD_FIXED_DATE_KEYS)
OLD_CLIENT_OFF = {key: THRESHOLD_DEFAULTS[key] for key in OLD_KEYS}

BAND = {
    "threshold_direction": "band", "threshold_low_alert": 5, "threshold_low_warn": 10,
    "threshold_high_warn": 90, "threshold_high_alert": 95,
}
FIXED = {
    "threshold_direction": "above",
    "threshold_warn_date": "2027-03-01", "threshold_alert_date": "2027-04-01",
}


def _band(**bounds):
    return {"threshold_direction": "band", **{f"threshold_{k}": v for k, v in bounds.items()}}


def _config(row):
    return {key: row[key] for key in THRESHOLD_DEFAULTS}


class ThresholdShapeBase:
    """Drives one definition endpoint; a subclass names it."""

    path = model = None

    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.admin = _make_user("t2219_admin")
        self.board = _make_board(self.admin, name="Shapes")
        _make_column(self.board, "To do", 0)
        _make_swimlane(self.board, "Lane", 0)
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.url = f"/api/v1/boards/{self.board.pk}/{self.path}/"
        self.count = 0

    def create(self, field_type="number", **body):
        self.count += 1
        return self.client.post(
            self.url, {"name": f"F{self.count}", "field_type": field_type, **body}, format="json",
        )

    def patch(self, pk, **body):
        return self.client.patch(f"{self.url}{pk}/", body, format="json")

    def made(self, field_type="number", **body):
        resp = self.create(field_type, **body)
        self.assertEqual(resp.status_code, 201, resp.data)
        return resp.data["id"]

    def assert_refused(self, resp, *keys, message=None):
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(set(resp.data), set(keys))
        if message:
            self.assertEqual([str(m) for m in resp.data[keys[0]]], [message])

    def assert_config(self, resp, expected):
        """The response holds *expected* and nothing else, and so does the row."""
        self.assertIn(resp.status_code, (200, 201), resp.data)
        want = {**THRESHOLD_DEFAULTS, **expected}
        self.assertEqual(_config(resp.data), want)
        again = self.client.get(f"{self.url}{resp.data['id']}/")
        self.assertEqual(_config(again.data), want)

    # -- band -------------------------------------------------------------

    def test_band_round_trip_and_optional_inner_or_outer_bounds(self):
        for body in (
            BAND,
            _band(low_warn=1, high_warn=2),
            _band(low_alert=1, high_alert=2),
            _band(low_alert=-3.5, high_warn=0),
            _band(low_warn=0, high_warn=1, high_alert=2),
        ):
            with self.subTest(body=body):
                self.assert_config(self.create(**body), body)

    def test_band_needs_both_sides(self):
        message = "Set a low and a high threshold, or use above or below."
        self.assert_refused(
            self.create(**_band(high_warn=1, high_alert=2)), "threshold_low_warn", message=message)
        self.assert_refused(self.create(**_band(low_alert=1)), "threshold_high_warn", message=message)
        self.assert_refused(self.create(**_band()), "threshold_low_warn", "threshold_high_warn")

    def test_band_bounds_must_strictly_increase(self):
        cases = [
            (dict(low_alert=10, low_warn=10, high_warn=90), "low_warn",
             "The low warning threshold must be above the low alert threshold."),
            (dict(low_alert=11, low_warn=10, high_warn=90), "low_warn", None),
            (dict(low_warn=10, high_warn=10), "high_warn",
             "The high warning threshold must be above the low warning threshold."),
            (dict(low_warn=10, high_warn=90, high_alert=90), "high_alert",
             "The high alert threshold must be above the high warning threshold."),
            # With a bound left out, the next one that is set is compared.
            (dict(low_alert=10, high_warn=10), "high_warn",
             "The high warning threshold must be above the low alert threshold."),
            (dict(low_warn=10, high_alert=9), "high_alert",
             "The high alert threshold must be above the low warning threshold."),
            (dict(low_alert=10, high_alert=10), "high_alert", None),
        ]
        for bounds, key, message in cases:
            with self.subTest(bounds=bounds):
                self.assert_refused(self.create(**_band(**bounds)), f"threshold_{key}", message=message)

    def test_band_value_limits(self):
        for key in THRESHOLD_BAND_KEYS:
            for bad in ("nan", "inf", "-Infinity", 1e16, -1e16, "lots"):
                with self.subTest(key=key, bad=bad):
                    self.assert_refused(self.create(**{**BAND, key: bad}), key)

    def test_band_refuses_the_one_sided_values(self):
        for key in THRESHOLD_NUMBER_KEYS:
            with self.subTest(key=key):
                self.assert_refused(
                    self.create(**BAND, **{key: 50}), key,
                    message="Clear this threshold: a band uses the low and high thresholds.")
        # A stored one is not cleared by a switch either: it is refused, as
        # every #1122 rule refuses a stored value that no longer fits.
        pk = self.made(threshold_direction="above", threshold_warn=50)
        self.assert_refused(self.patch(pk, **BAND), "threshold_warn")
        self.assert_config(self.patch(pk, **BAND, threshold_warn=None), BAND)

    def test_band_is_for_number_fields_only(self):
        for body in (_band(), BAND):
            with self.subTest(body=body):
                self.assert_refused(
                    self.create("date", **body), "threshold_direction",
                    message="A band can only be set on a number field.")
        self.assert_refused(self.create("text", **_band()), "threshold_direction")

    def test_patching_one_band_bound_is_checked_against_the_stored_ones(self):
        pk = self.made(**BAND)
        self.assert_refused(self.patch(pk, threshold_low_warn=90), "threshold_high_warn")
        self.assert_refused(self.patch(pk, threshold_high_alert=90), "threshold_high_alert")
        self.assert_config(self.patch(pk, threshold_low_warn=12), {**BAND, "threshold_low_warn": 12})
        self.assert_config(
            self.patch(pk, threshold_low_alert=None),
            {**BAND, "threshold_low_warn": 12, "threshold_low_alert": None})
        self.assert_refused(self.patch(pk, threshold_low_warn=None), "threshold_low_warn")

    # -- fixed dates --------------------------------------------------------

    def test_fixed_dates_round_trip(self):
        for body in (
            FIXED,
            {"threshold_direction": "below", "threshold_warn_date": "2027-04-01",
             "threshold_alert_date": "2027-03-01"},
            {"threshold_direction": "above", "threshold_warn_date": "2027-04-01"},
            {"threshold_direction": "below", "threshold_alert_date": "2024-02-29"},
        ):
            with self.subTest(body=body):
                self.assert_config(self.create("date", **body), body)

    def test_fixed_dates_must_be_strictly_ordered(self):
        for direction, warn, alert in (
            ("above", "2027-03-01", "2027-03-01"), ("above", "2027-03-02", "2027-03-01"),
            ("below", "2027-03-01", "2027-03-01"), ("below", "2027-03-01", "2027-03-02"),
        ):
            with self.subTest(direction=direction, warn=warn, alert=alert):
                self.assert_refused(
                    self.create("date", threshold_direction=direction,
                                threshold_warn_date=warn, threshold_alert_date=alert),
                    "threshold_alert_date",
                    message=f"The alert threshold must be {direction} the warning threshold.")
        pk = self.made("date", **FIXED)
        self.assert_refused(self.patch(pk, threshold_warn_date="2027-04-01"), "threshold_alert_date")
        self.assert_refused(self.patch(pk, threshold_direction="below"), "threshold_alert_date")

    def test_days_and_fixed_dates_do_not_mix(self):
        message = "Use days from today or fixed dates, not both."
        for body, key in (
            ({"threshold_warn_days": 3, "threshold_warn_date": "2027-03-01"}, "threshold_warn_date"),
            ({"threshold_warn_days": 3, "threshold_alert_date": "2027-03-01"}, "threshold_alert_date"),
            ({"threshold_alert_days": 0, "threshold_warn_date": "2027-03-01"}, "threshold_warn_date"),
        ):
            with self.subTest(body=body):
                self.assert_refused(
                    self.create("date", threshold_direction="above", **body), key, message=message)
        # Dates onto stored days: the days must be cleared in the same request.
        pk = self.made("date", threshold_direction="above", threshold_warn_days=3)
        self.assert_refused(self.patch(pk, threshold_warn_date="2027-03-01"), "threshold_warn_date")
        self.assert_config(self.patch(pk, **FIXED, threshold_warn_days=None), FIXED)

    def test_malformed_dates_are_refused(self):
        for key in THRESHOLD_FIXED_DATE_KEYS:
            for bad in ("2027-02-30", "soon", "", 20270301, "2027-03-01T10:00:00Z", ["2027-03-01"]):
                with self.subTest(key=key, bad=bad):
                    self.assert_refused(
                        self.create("date", threshold_direction="above", **{key: bad}), key)

    def test_a_direction_still_needs_a_value(self):
        self.assert_refused(self.create("date", threshold_direction="above"), "threshold_warn_days")
        pk = self.made("date", **FIXED)
        self.assert_refused(
            self.patch(pk, threshold_warn_date=None, threshold_alert_date=None), "threshold_warn_days")

    # -- wrong shape or type -------------------------------------------------

    def test_a_submitted_value_with_thresholds_off_is_refused(self):
        for key in THRESHOLD_BAND_KEYS:
            self.assert_refused(
                self.create(**{key: 1}), "threshold_direction",
                message="Choose a direction (above, below or band), or clear the threshold values.")
        for key in THRESHOLD_FIXED_DATE_KEYS:
            self.assert_refused(
                self.create("date", **{key: "2027-03-01"}), "threshold_direction",
                message="Choose a direction (above or below), or clear the threshold values.")
        # A value sent together with "off" is refused on a stored band too.
        pk = self.made(**BAND)
        self.assert_refused(
            self.patch(pk, threshold_direction="", threshold_low_warn=1), "threshold_direction")

    def test_a_submitted_value_of_another_shape_or_type_is_refused(self):
        for key in THRESHOLD_BAND_KEYS:
            with self.subTest(key=key):
                self.assert_refused(
                    self.create(threshold_direction="above", threshold_warn=1, **{key: 1}), key,
                    message="This threshold needs the band direction.")
                self.assert_refused(
                    self.create("date", threshold_direction="above", threshold_warn_days=1, **{key: 1}), key,
                    message="This threshold does not apply to a date field.")
                self.assert_refused(self.create("text", **{key: 1}), key)
        for key in THRESHOLD_FIXED_DATE_KEYS:
            with self.subTest(key=key):
                self.assert_refused(
                    self.create(**BAND, **{key: "2027-03-01"}), key,
                    message="This threshold does not apply to a number field.")
                self.assert_refused(self.create("text", **{key: "2027-03-01"}), key)

    def test_nulls_are_accepted_on_any_type(self):
        for field_type in ("number", "date", "text"):
            self.assert_config(self.create(field_type, **THRESHOLD_DEFAULTS), {})

    def test_retype_clears_every_key(self):
        pk = self.made(**BAND)
        self.assert_config(self.patch(pk, field_type="date"), {})
        self.assert_config(self.patch(pk, **FIXED), FIXED)
        self.assert_config(self.patch(pk, field_type="number"), {})
        self.assert_config(self.patch(pk, **BAND), BAND)
        # Retyping and setting the new type's thresholds in one request.
        self.assert_config(self.patch(pk, field_type="date", **FIXED), FIXED)
        self.assert_config(self.patch(pk, field_type="text"), {})

    # -- clients from before #2219 --------------------------------------------

    def test_old_client_turns_a_new_shape_off(self):
        for field_type, body in (("number", BAND), ("date", FIXED)):
            with self.subTest(field_type=field_type):
                pk = self.made(field_type, **body)
                self.assert_config(self.patch(pk, **OLD_CLIENT_OFF), {})
                pk = self.made(field_type, **body)
                self.assert_config(self.patch(pk, threshold_direction=""), {})

    def test_lone_off_is_still_refused_over_stored_one_sided_values(self):
        """The #1122 behavior: only the new keys give way to a lone ``""``."""
        for field_type, key in (("number", "threshold_warn"), ("date", "threshold_warn_days")):
            pk = self.made(field_type, threshold_direction="above", **{key: 3})
            self.assert_refused(self.patch(pk, threshold_direction=""), "threshold_direction")

    def test_old_client_replaces_a_new_shape_with_a_one_sided_one(self):
        above = {"threshold_direction": "above", "threshold_warn": 50.0, "threshold_alert": 60.0}
        self.assert_config(self.patch(self.made(**BAND), **{**OLD_CLIENT_OFF, **above}), above)
        days = {"threshold_direction": "below", "threshold_warn_days": 14, "threshold_alert_days": 0}
        self.assert_config(self.patch(self.made("date", **FIXED), **{**OLD_CLIENT_OFF, **days}), days)
        # A single day offset displaces both stored dates.
        self.assert_config(
            self.patch(self.made("date", **FIXED), threshold_warn_days=0),
            {"threshold_direction": "above", "threshold_warn_days": 0})

    def test_old_client_that_sends_back_what_it_read_changes_nothing(self):
        for field_type, body in (("number", BAND), ("date", FIXED)):
            with self.subTest(field_type=field_type):
                pk = self.made(field_type, **body)
                read = self.client.get(f"{self.url}{pk}/").data
                echo = {key: read[key] for key in OLD_KEYS}
                # Nothing of a new shape sits where such a client would use it.
                self.assertEqual({v for k, v in echo.items() if k != "threshold_direction"}, {None})
                self.assert_config(self.patch(pk, **echo), body)
                self.assert_config(self.patch(pk, name=f"Renamed {pk}"), body)

    def test_any_write_heals_a_row_an_older_instance_changed(self):
        """Mid-deploy, an instance without the new columns can change the
        direction or the type and leave the new values behind."""
        cases = (
            ("number", BAND, {"threshold_direction": ""}, {}),
            ("number", BAND, {"threshold_direction": "above", "threshold_warn": 7.0}, None),
            ("date", FIXED, {"threshold_direction": ""}, {}),
            ("number", BAND, {"threshold_direction": "", "field_type": "date"}, {}),
            ("number", BAND, {"threshold_direction": "", "field_type": "text"}, {}),
            # Both stored day offsets and stored fixed dates: the dates give way.
            ("date", FIXED, {"threshold_warn_days": 3},
             {"threshold_direction": "above", "threshold_warn_days": 3}),
        )
        for field_type, body, left_behind, expected in cases:
            with self.subTest(left_behind=left_behind):
                pk = self.made(field_type, **body)
                self.model.objects.filter(pk=pk).update(**left_behind)
                self.assert_config(
                    self.patch(pk, name=f"Healed {pk}"), left_behind if expected is None else expected)

    # -- export of stale rows ----------------------------------------------

    def export(self):
        raw = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(raw.status_code, 200)
        return json.loads(b"".join(raw.streaming_content) if raw.streaming else raw.content)

    def post_import(self, data):
        return self.client.post("/api/v1/boards/import/", {
            "file": SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json"),
        }, format="multipart")

    def imported(self, data):
        resp = self.post_import(data)
        self.assertEqual(resp.status_code, 201, resp.data)
        rows = self.client.get(f"/api/v1/boards/{resp.data['id']}/{self.path}/").data
        return [_config(row) for row in (rows["results"] if isinstance(rows, dict) else rows)]

    def test_export_of_a_row_an_older_instance_changed_still_imports(self):
        """The export writes only the values that fit the row's shape, so import accepts it."""
        above = {"threshold_direction": "above", "threshold_warn": 7.0}
        cases = (
            ("number", BAND, {"threshold_direction": ""}, {}),
            ("number", BAND, above, above),
            ("date", FIXED, {"threshold_direction": ""}, {}),
            ("date", FIXED, {"threshold_warn_days": 3},
             {"threshold_direction": "above", "threshold_warn_days": 3}),
            # An empty field retyped there keeps its dates on what is now a number field.
            ("date", FIXED, {"field_type": "number", **above}, above),
        )
        for field_type, body, left_behind, expected in cases:
            with self.subTest(left_behind=left_behind):
                self.model.objects.all().delete()
                pk = self.made(field_type, **body)
                self.model.objects.filter(pk=pk).update(**left_behind)
                data = self.export()
                want = [{**THRESHOLD_DEFAULTS, **expected}]
                self.assertEqual([_config(row) for row in data[self.export_key]], want)
                self.assertEqual(self.imported(data), want)

    def test_healthy_band_and_fixed_date_round_trip(self):
        self.made(**BAND)
        self.made("date", **FIXED)
        want = [{**THRESHOLD_DEFAULTS, **body} for body in (BAND, FIXED)]
        data = self.export()
        self.assertEqual([_config(row) for row in data[self.export_key]], want)
        self.assertEqual(self.imported(data), want)


class CardFieldShapeTests(ThresholdShapeBase, TestCase):
    path, model = "custom-fields", CustomFieldDefinition
    export_key = "custom_fields"

    def test_export_import_round_trip_and_a_file_without_the_keys(self):
        self.made(**BAND)
        self.made("date", **FIXED)
        self.made(threshold_direction="above", threshold_warn=3)
        raw = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(raw.status_code, 200)
        data = json.loads(b"".join(raw.streaming_content) if raw.streaming else raw.content)
        self.assertEqual(data["schema_version"], 2)
        expected = [
            {**THRESHOLD_DEFAULTS, **body}
            for body in (BAND, FIXED, {"threshold_direction": "above", "threshold_warn": 3})
        ]
        self.assertEqual([_config(row) for row in data["custom_fields"]], expected)
        self.assertEqual(self.imported(data), expected)
        # A file from before #2219 has only the five older keys.
        data["custom_fields"] = data["custom_fields"][2:]
        for key in NEW_KEYS:
            del data["custom_fields"][0][key]
        self.assertEqual(self.imported(data), expected[2:])

    def test_import_refuses_an_invalid_band(self):
        self.made(**BAND)
        raw = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        data = json.loads(b"".join(raw.streaming_content) if raw.streaming else raw.content)
        data["custom_fields"][0]["threshold_low_warn"] = 99
        self.assertEqual(self.post_import(data).status_code, 400)
        self.assertEqual(Board.objects.count(), 1)


class SwimlaneFieldShapeTests(ThresholdShapeBase, TestCase):
    path, model = "swimlane-custom-fields", SwimlaneCustomFieldDefinition
    export_key = "swimlane_custom_fields"


class ValidatorTests(SimpleTestCase):
    def test_non_finite_band_bounds_are_refused_without_the_serializer_field(self):
        """DRF's FloatField refuses these first; the validator has its own check."""
        for key in THRESHOLD_BAND_KEYS:
            for bad in (float("nan"), float("inf")):
                with self.subTest(key=key, bad=bad), self.assertRaises(serializers.ValidationError) as ctx:
                    validate_thresholds({**BAND, key: bad}, None, "number")
                self.assertEqual(set(ctx.exception.detail), {key})

    def test_every_key_is_written_for_every_type(self):
        """The view saves *attrs*, so a key left out would keep its old value."""
        for field_type in CustomFieldDefinition.FieldType.values:
            attrs = {}
            validate_thresholds(attrs, None, field_type)
            self.assertEqual(attrs, THRESHOLD_DEFAULTS, field_type)

    def test_the_key_groups_cover_every_column(self):
        self.assertEqual({*OLD_KEYS, *NEW_KEYS}, set(THRESHOLD_DEFAULTS))

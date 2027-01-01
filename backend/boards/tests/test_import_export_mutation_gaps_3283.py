"""Exact messages, boundaries and constants of ``views/import_export.py`` (#3277, #3283).

No database: helpers are called directly, with unsaved model instances.
"""

import hashlib
import io
import json
from types import SimpleNamespace
from unittest import mock

from django.test import SimpleTestCase

from accounts.models import User
from groups.models import HEALTH_NOTE_MAX_LENGTH
from groups.serializers import HEALTH_REVIEW_DAYS_MAX

from boards.models import (
    Board,
    BoardMembership,
    BoardPresetId,
    ComputedValueDefinition,
    CustomFieldDefinition,
)
from boards.serializers import SwimlaneAdminSerializer
from boards.views import import_export as ie

SETTINGS = ie._validate_import_board_settings


class BoardSettingsErrorTests(SimpleTestCase):
    def test_refused_values_have_the_exact_message(self):
        presets = str(sorted(BoardPresetId.values))
        health = {"health_status": "on_track"}
        days = f"'health_review_days' must be a whole number from 1 to {HEALTH_REVIEW_DAYS_MAX}, or null."
        cards = "'health_off_track_cards' must be a whole number from 1 to 1000."
        rows = [
            ({"time_zone": 1}, "'time_zone' must be a string."),
            (
                {"time_zone": "Mars/Base"},
                "'time_zone' must be an IANA time zone name such as America/Los_Angeles, or null for UTC.",
            ),
            (
                {"default_preset": "nope"},
                f"'default_preset' must be one of: {presets}, or null.",
            ),
            (
                {"health_status": "bad"},
                '\'health_status\' must be null, "on_track", "at_risk" or "off_track".',
            ),
            (
                {**health, "health_status_note": "a\x00b"},
                "'health_status_note' must be a string without NUL characters.",
            ),
            (
                {**health, "health_status_note": "a" * (HEALTH_NOTE_MAX_LENGTH + 1)},
                f"'health_status_note' must be at most {HEALTH_NOTE_MAX_LENGTH} characters.",
            ),
            ({"health_review_days": 0}, days),
            ({"health_review_days": HEALTH_REVIEW_DAYS_MAX + 1}, days),
            (
                {"health_auto_enabled": "yes"},
                "'health_auto_enabled' must be true or false.",
            ),
            ({"health_off_track_cards": 0}, cards),
            ({"health_off_track_cards": 1001}, cards),
            (
                {"commitment_column": 1},
                "'commitment_column' must be a column or field name, or null.",
            ),
        ]
        for data, message in rows:
            with self.subTest(data=data):
                self.assertEqual(SETTINGS(data), (None, None, message))

    def test_bounds_are_inclusive(self):
        rows = [
            ({"health_review_days": 1}, {"health_review_days": 1}),
            (
                {"health_review_days": HEALTH_REVIEW_DAYS_MAX},
                {"health_review_days": HEALTH_REVIEW_DAYS_MAX},
            ),
            ({"health_off_track_cards": 1}, {"health_off_track_cards": 1}),
            ({"health_off_track_cards": 1000}, {"health_off_track_cards": 1000}),
            (
                {
                    "health_status": "on_track",
                    "health_status_note": "a" * HEALTH_NOTE_MAX_LENGTH,
                },
                {
                    "health_status": "on_track",
                    "health_status_note": "a" * HEALTH_NOTE_MAX_LENGTH,
                },
            ),
        ]
        for data, kwargs in rows:
            with self.subTest(data=data):
                self.assertEqual(SETTINGS(data), (kwargs, {}, None))

    def test_empty_staleness_threshold_is_refused(self):
        kwargs, refs, error = SETTINGS({"staleness_threshold_days": ""})
        self.assertIsNone(kwargs)
        self.assertTrue(error.startswith("'staleness_threshold_days': "), error)


class SmallHelperTests(SimpleTestCase):
    def test_default_team_messages(self):
        cap = SwimlaneAdminSerializer.MAX_DEFAULT_TEAM
        rows = [
            ("x", "must be a list of usernames"),
            (["a"] * (cap + 1), f"has more than {cap} entries"),
            (["a" * 151], "has a username longer than 150 characters"),
            (["a" * 150], None),
        ]
        for value, message in rows:
            with self.subTest(value=str(value)[:30]):
                self.assertEqual(ie._default_team_error(value), message)

    def test_csv_custom_field_cell_keeps_only_canonical_checkbox_values(self):
        types = CustomFieldDefinition.FieldType
        rows = [
            (types.CHECKBOX, "true", "true"),
            (types.CHECKBOX, "false", "false"),
            (types.CHECKBOX, "=1+1", "'=1+1"),
            (types.TEXT, "=1+1", "'=1+1"),
            (types.NUMBER, "-5", "-5"),
        ]
        for field_type, value, cell in rows:
            with self.subTest(field_type=field_type, value=value):
                definition = CustomFieldDefinition(field_type=field_type)
                self.assertEqual(ie._csv_custom_field_cell(definition, value), cell)

    def test_export_timestamp_uses_the_users_zone(self):
        now = ie.datetime.datetime(2026, 1, 1, 0, 30, tzinfo=ie.datetime.timezone.utc)
        user = mock.Mock(timezone="Asia/Tokyo")
        with mock.patch.object(ie.django_timezone, "now", return_value=now):
            self.assertEqual(ie._export_timestamp(user), "20260101-0930")
            self.assertEqual(
                ie._export_timestamp(mock.Mock(timezone="")), "20260101-0030"
            )

    def test_export_timestamp_without_a_timezone_attribute_asks_for_utc(self):
        with mock.patch.object(
            ie.zoneinfo, "ZoneInfo", wraps=ie.zoneinfo.ZoneInfo
        ) as zone:
            ie._export_timestamp(object())
        zone.assert_called_once_with("UTC")

    def test_unescape_removes_one_apostrophe(self):
        for cell, value in (("'=a", "=a"), ("''+a", "'+a"), ("'a", "'a")):
            with self.subTest(cell=cell):
                self.assertEqual(ie._unescape_csv_field(cell), value)

    def test_reenabled_warnings(self):
        self.assertEqual(
            ie.DIMENSIONS_REENABLED_WARNING,
            "Checks was turned back on for this board: an entry requirement in the "
            "file needs a check to be done, and it can't be met with Checks off.",
        )
        self.assertEqual(
            ie.DIMENSIONS_REENABLED_FOR_TRACKS_WARNING,
            "Checks was turned back on for this board: a column in the file shows a "
            "check, and it can't be shown with Checks off.",
        )

    def test_import_limits(self):
        self.assertEqual(ie._IMPORT_MAX_JSON_CONTAINERS, 500_000)
        self.assertEqual(ie._IMPORT_MAX_JSON_SEPARATORS, 2_000_000)
        self.assertEqual(ie._IMPORT_MAX_JSON_TEXT_BYTES, 268_435_456)
        self.assertEqual(ie._IMPORT_MAX_CSV_COLUMNS, 100)
        self.assertEqual(ie._IMPORT_MAX_FILE_ENTRIES_PER_CARD, 1000)


class LoadJsonUploadRefusalTests(SimpleTestCase):
    def _refusal(self, too_many, too_long):
        with (
            mock.patch.object(ie, "exceeds_json_limits", return_value=too_many),
            mock.patch.object(ie, "exceeds_text_limit", return_value=too_long),
        ):
            data, response = ie._load_json_upload(io.BytesIO(b"{}"))
        self.assertIsNone(data)
        self.assertEqual(response.status_code, 400)
        return response.data

    def test_too_many_values(self):
        self.assertEqual(
            self._refusal(True, False),
            {
                "detail": "The file holds more than 500,000 JSON objects and arrays, "
                "or more than 2,000,000 commas between values. Split the board and import the parts.",
                "code": ie.ImportErrorCode.LIMIT_EXCEEDED,
            },
        )

    def test_too_much_text(self):
        self.assertEqual(
            self._refusal(False, True),
            {
                "detail": "The file's text would take more than 256 MB of memory to read. "
                "Split the board and import the parts.",
                "code": ie.ImportErrorCode.LIMIT_EXCEEDED,
            },
        )


class ComputedValuesErrorTests(SimpleTestCase):
    def test_exact_messages(self):
        where = "Computed value at index 0"
        entry = {"aggregate": "count"}
        columns = ComputedValueDefinition.MAX_SCOPE_COLUMNS
        total = (
            ComputedValueDefinition.MAX_PER_BOARD
            + ComputedValueDefinition.MAX_SUMMARY_PER_BOARD
        )
        rows = [
            ("x", "'computed_values' must be a list"),
            (
                [entry] * (total + 1),
                f"Import contains {total + 1} computed values, which exceeds the limit of {total}.",
            ),
            (["x"], f"{where} must be an object"),
            ([{"aggregate": "nope"}], f"{where}: unknown 'aggregate' 'nope'"),
            (
                [{**entry, "filter_mode": "nope"}],
                f"{where}: unknown 'filter_mode' 'nope'",
            ),
            (
                [{**entry, "scope_columns": "x"}],
                f"{where}: 'scope_columns' must be a list of at most {columns} column names",
            ),
            (
                [{"aggregate": "sum"}],
                f"{where}: a number 'field' is required unless 'aggregate' is \"count\"",
            ),
            (
                [{**entry, "placement": "summary", "group_by": "field"}],
                f"{where}: a dropdown 'group_field' is required when 'group_by' is \"field\"",
            ),
        ]
        for value, message in rows:
            with self.subTest(value=str(value)[:60]):
                self.assertEqual(ie._computed_values_error(value), message)

    def test_label_length(self):
        long = "a" * (ComputedValueDefinition.LABEL_MAX_LENGTH + 1)
        error = ie._computed_values_error([{"aggregate": "count", "label": long}])
        self.assertTrue(error.startswith("Computed value at index 0: 'label' "), error)
        fits = "a" * ComputedValueDefinition.LABEL_MAX_LENGTH
        self.assertIsNone(
            ie._computed_values_error([{"aggregate": "count", "label": fits}])
        )

    def test_scope_columns_cap_is_inclusive(self):
        names = ["c"] * ComputedValueDefinition.MAX_SCOPE_COLUMNS
        self.assertIsNone(
            ie._computed_values_error([{"aggregate": "count", "scope_columns": names}])
        )


class ImportComputedValuesTests(SimpleTestCase):
    def _import(self, entry):
        with mock.patch.object(
            ComputedValueDefinition.objects, "bulk_create"
        ) as create:
            warnings = ie._import_computed_values(Board(), [entry], {}, {}, {})
        return warnings, create.call_args.args[0]

    def test_exact_warnings(self):
        rows = [
            (
                {"field": "f"},
                "Skipped a computed value: 'f' is not a number field in this file.",
            ),
            (
                {"aggregate": "count", "card_scope": "label", "scope_label": "l"},
                "A computed value imports with no label: 'l' was not imported. "
                "It counts no cards until an admin picks a label.",
            ),
            (
                {"aggregate": "count", "card_scope": "columns", "scope_columns": ["c"]},
                "A computed value imports without a column: 'c' is not a column in this file.",
            ),
        ]
        for entry, message in rows:
            with self.subTest(entry=entry):
                self.assertEqual(self._import(entry)[0], [message])

    def test_absent_label_takes_the_default(self):
        _, created = self._import({"aggregate": "count"})
        self.assertEqual(
            created[0].label,
            ie.default_computed_value_label(
                ComputedValueDefinition.Aggregate.COUNT, None
            ),
        )


NO_ROWS = {"columns": [], "swimlanes": [], "cards": []}


class ImportValueErrorTests(SimpleTestCase):
    def test_usernames_over_the_cap_through_member_names(self):
        names = frozenset(str(i) for i in range(1001))
        self.assertEqual(
            ie._validate_json_import_values(NO_ROWS, member_names=names),
            "Import references more than 1000 distinct usernames.",
        )

    def test_members_are_capped_unless_the_caller_turns_it_off(self):
        self.assertEqual(
            ie._members_error([{}] * 1001),
            "'members' has 1001 entries; the limit is 1000",
        )
        self.assertIsNone(ie._members_error([{}] * 1001, capped=False))

    def test_the_error_names_the_refused_key(self):
        rows = [
            (
                {"columns": [{"name": "a", "last_sub_column_is_work": "x"}]},
                "last_sub_column_is_work",
            ),
            ({"cards": [{"next_action": "a" * 100_000}]}, "next_action"),
            (
                {"cards": [{"dimension_plans": {"d": {"owner": "a" * 151}}}]},
                "dimension_plans owner",
            ),
        ]
        for data, key in rows:
            with self.subTest(key=key):
                self.assertIn(
                    f"'{key}'",
                    str(ie._validate_json_import_values({**NO_ROWS, **data})),
                )

    def test_plan_defaults_are_empty(self):
        required = [f.name for f in ie.dataclasses.fields(ie.JsonImportPlan)][:9]
        plan = ie.JsonImportPlan(**dict.fromkeys(required))
        self.assertEqual(
            (plan.shift_days, plan.skipped, plan.file_plan, plan.files_skipped),
            (0, {}, {}, 0),
        )
        self.assertEqual(
            (plan.files_unsupported, plan.stored_bytes, plan.files_not_inline),
            (0, 0, 0),
        )


class ImportRowTests(SimpleTestCase):
    def test_every_refused_reference_is_counted(self):
        self.assertEqual(
            ie._imported_references(1, [{"url": None}, {"url": None}], None), ([], 2)
        )

    def _members(self, entries, group=None, group_roles=None):
        importer = User(pk=1, username="importer")
        other = User(pk=2, username="other")
        counts = {"unmatched": 0, "skipped": 0, "role_capped": 0, "added": 0}
        with (
            mock.patch.object(BoardMembership.objects, "bulk_create") as create,
            mock.patch.object(ie._trello, "_notify_added_members"),
            mock.patch.object(
                ie, "group_derived_board_roles", return_value=group_roles or {}
            ),
        ):
            ie._import_members(
                Board(pk=1),
                importer,
                group,
                entries,
                {"importer": importer, "other": other},
                counts,
            )
        return counts, [row.user.username for row in create.call_args.args[0]]

    def test_members_after_the_importer_are_still_added(self):
        counts, added = self._members([("importer", "member"), ("other", "viewer")])
        self.assertEqual((counts["skipped"], added), (1, ["other"]))

    def test_the_open_block_gives_the_category_not_a_later_closed_one(self):
        card = mock.Mock(
            blocked_at=ie.datetime.datetime(2026, 1, 1, tzinfo=ie.datetime.timezone.utc)
        )
        blocks = [
            {"blocked_at": "2026-01-01T00:00:00Z", "category": "open"},
            {
                "blocked_at": "2025-01-01T00:00:00Z",
                "unblocked_at": "2025-01-02T00:00:00Z",
                "category": "closed",
            },
        ]
        with (
            mock.patch.object(ie, "_imported_block_row"),
            mock.patch.object(ie, "_imported_block_category") as category,
        ):
            ie._imported_card_blocks(card, {"blocks": blocks}, {}, None, False)
        self.assertEqual(category.call_args.args[0], blocks[0])


class PlanRefusalTests(SimpleTestCase):
    def _detail(self, card):
        data = {
            "schema_version": 1,
            "name": "b",
            "columns": [{"name": "c"}],
            "swimlanes": [{"name": "s"}],
        }
        data["cards"] = [{"title": "t", "column": "c", "swimlane": "s", **card}]
        options = dict.fromkeys(("cards", "history"), True)
        return ie._plan_json_import(data, options, None).data["detail"]

    def test_invalid_blocked_until(self):
        self.assertEqual(
            self._detail({"blocked_until": "x"}),
            "Card at index 0: invalid blocked_until: 'x'",
        )

    def test_invalid_comment_edit_time(self):
        self.assertEqual(
            self._detail({"comments": [{"body": "x", "edited_at": "x"}]}),
            "Card at index 0, comment at index 0: invalid 'edited_at': 'x'",
        )


class ExportShapeTests(SimpleTestCase):
    def test_export_named_tuples_have_these_names_and_fields(self):
        self.assertEqual(ie.ExportSources.__name__, "ExportSources")
        self.assertEqual(
            ie.ExportSources._fields,
            (
                "cards",
                "custom_field_definitions",
                "swimlane_field_definitions",
                "swimlane_values_by_name",
                "custom_values_by_name",
                "dimension_plans_by_name",
                "custom_values_changed_at_by_name",
                "person_names",
            ),
        )
        self.assertEqual(ie.JsonExportDocument.__name__, "JsonExportDocument")
        self.assertEqual(
            ie.JsonExportDocument._fields, ("payload", "card_index", "files")
        )

    def test_prefetched_reads_the_prefetch_cache_first(self):
        obj = mock.Mock(_prefetched_objects_cache={"labels": ["cached"]})
        obj.labels.all.return_value = ["queried"]
        self.assertEqual(ie._prefetched(obj, "labels"), ["cached"])

    def test_a_file_without_a_stored_hash_is_read_in_64_kib_chunks(self):
        att = mock.MagicMock(content_sha256="", size=2)
        fh = att.file.open.return_value.__enter__.return_value
        fh.read.side_effect = [b"ab", b""]
        entry = ie._attachment_export_entry(att, True, {})
        self.assertEqual(entry["content_sha256"], hashlib.sha256(b"ab").hexdigest())
        self.assertEqual(fh.read.call_args_list, [mock.call(65536)] * 2)

    def test_members_that_were_not_asked_for_are_none_skipped(self):
        plan = SimpleNamespace(options={}, data={})
        self.assertEqual(ie._json_import_members(plan), ([], 0))


class ExportFileSizeTests(SimpleTestCase):
    """The buffer sizes of the spooled JSON export (#3357)."""

    def test_sizes(self):
        self.assertEqual(ie._EXPORT_SPOOL_MEMORY_BYTES, 1_048_576)
        self.assertEqual(ie._EXPORT_SEND_BYTES, 65_536)
        self.assertEqual(ie._JSON_EXPORT_WRITE_CHARS, 65_536)


class EstimateThrottleOutageTests(SimpleTestCase):
    def test_a_cache_outage_is_logged_by_name_and_lets_the_estimate_through(self):
        outage = ie.CACHE_OUTAGE_ERRORS[0]("down")
        request = SimpleNamespace(query_params={"format": "zip", "estimate": "true"})
        with (
            mock.patch.object(ie.UserRateThrottle, "allow_request", side_effect=outage),
            mock.patch.object(ie, "log_cache_outage") as log,
        ):
            self.assertIs(ie.BoardExportThrottle().allow_request(request, None), True)
        log.assert_called_once_with("the board export estimate throttle", outage)


class ReleaseExportCardTests(SimpleTestCase):
    def test_every_cycle_back_to_the_card_is_cut(self):
        attachment = SimpleNamespace(file="field file", kept=1)
        parked = ie._PARKED_SWIMLANE_CUSTOM_FIELD_VALUES
        swimlane = SimpleNamespace(kept=1, **{parked: ["rows"]})
        card = SimpleNamespace(
            _state=SimpleNamespace(fields_cache={"swimlane": swimlane}),
            kept=1,
        )
        setattr(card, ie._export_attr("attachments"), [attachment])
        setattr(card, ie._export_attr("comments"), ["row"])
        ie._release_export_card(card)
        self.assertEqual(vars(attachment), {"kept": 1})
        self.assertEqual(vars(swimlane), {"kept": 1})
        self.assertEqual(set(vars(card)), {"_state", "kept"})
        self.assertEqual(card._state.fields_cache, {})


class JsonExportResponseTests(SimpleTestCase):
    def _respond(self, data, request=None):
        spool = io.BytesIO()
        spool.write(data)
        request = SimpleNamespace(_request=request)
        return spool, ie._json_file_response(request, SimpleNamespace(pk=7), spool)

    def test_a_file_of_exactly_the_memory_limit_is_sent_whole(self):
        with mock.patch.object(ie, "_EXPORT_SPOOL_MEMORY_BYTES", 4):
            spool, response = self._respond(b"abcd")
        self.assertFalse(response.streaming)
        self.assertEqual(response.content, b"abcd")
        self.assertTrue(spool.closed)

    def test_a_larger_file_is_streamed_with_its_length_and_type(self):
        with mock.patch.object(ie, "_EXPORT_SPOOL_MEMORY_BYTES", 4):
            spool, response = self._respond(b"abcde")
        self.assertTrue(response.streaming)
        self.assertEqual(response["Content-Type"], "application/json")
        self.assertEqual(response["Content-Length"], "5")
        self.assertEqual(b"".join(response.streaming_content), b"abcde")
        self.assertFalse(spool.closed)

    def test_under_asgi_the_stream_is_named_for_the_log(self):
        async def body():
            yield b""

        asgi = mock.Mock(spec=ie.ASGIRequest)
        with (
            mock.patch.object(ie, "_EXPORT_SPOOL_MEMORY_BYTES", 4),
            mock.patch.object(ie, "_stream_under_asgi", return_value=body()) as stream,
        ):
            _, response = self._respond(b"abcde", request=asgi)
        chunks, board_pk, what = stream.call_args.args
        self.assertEqual((board_pk, what), (7, "JSON export"))
        self.assertEqual(next(chunks), b"abcde")
        self.assertTrue(response.is_async)

    def test_the_response_is_swapped_for_an_empty_one_only_once_the_client_left(self):
        signal = mock.Mock()
        for gone, left in ((None, False), (False, False), (True, True)):
            with self.subTest(gone=gone):
                signal.is_set.return_value = gone
                found = None if gone is None else signal
                spool, response = io.BytesIO(), object()
                with mock.patch.object(ie, "disconnect_signal", return_value=found):
                    result = ie._unless_client_left(response, spool)
                self.assertEqual(result is not response, left)
                self.assertEqual(spool.closed, left)


class JsonExportWritingTests(SimpleTestCase):
    def test_nested_values_are_indented_to_their_depth(self):
        document = {"object": {"a": [1]}, "items": [{"b": 2}], "none": []}
        self.assertEqual(
            "".join(ie._json_export_text(document.items())),
            json.dumps(document, indent=2, ensure_ascii=False),
        )

    def test_text_is_written_once_it_reaches_the_write_size(self):
        out = mock.Mock()
        with (
            mock.patch.object(ie, "_JSON_EXPORT_WRITE_CHARS", 4),
            mock.patch.object(ie, "_json_export_sections", return_value=[]),
            mock.patch.object(
                ie,
                "_json_export_text",
                return_value=["abc", "d", "e", "fgh", "i", "j", "k"],
            ),
        ):
            ie._write_json_export(None, "admin", out)
        self.assertEqual(
            [c.args[0] for c in out.write.call_args_list],
            [b"abcd", b"efgh", b"ijk"],
        )

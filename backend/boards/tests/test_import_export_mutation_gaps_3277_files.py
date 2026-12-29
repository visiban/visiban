"""Mutation gaps in the export/import-with-files code and the 1.3 validators (#3277).

The survivors of a local run over the lines of ``boards/views/import_export.py``
added since 2026-12-06 (#2897 and the settings, member and computed-value
validators). The feature suites assert that a bad file is refused; these pin the
exact message, the boundary, the counts and the exported keys.
"""

import datetime
import hashlib
import io
import json
from collections import Counter
from types import SimpleNamespace
from unittest import mock

from django.test import SimpleTestCase, override_settings

from accounts.models import User
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile

from boards.models import (
    Board, BoardMembership, Card, CardAttachment, CardReference, ComputedValueDefinition,
)
from boards.services import board_archive
from boards.tests.test_import_archive import IMPORT_URL, _Base, _board_json, _card, _zip
from boards.views import import_export as ie

PNG = b"\x89PNG\r\n\x1a\n" + b"pixels-3277" * 20
SHA = hashlib.sha256(PNG).hexdigest()
USERNAME_MAX = User._meta.get_field("username").max_length


def _request(**params):
    return SimpleNamespace(query_params=params)


class FilesEstimateFlagTests(SimpleTestCase):
    def test_needs_both_the_zip_format_and_the_estimate_flag(self):
        self.assertTrue(ie._is_files_estimate(_request(format="zip", estimate="true")))
        self.assertFalse(ie._is_files_estimate(_request(format="zip")))
        self.assertFalse(ie._is_files_estimate(_request(format="json", estimate="true")))


class BoardSettingMessageTests(SimpleTestCase):
    def _behavior(self, data):
        return ie._validate_import_board_behavior(data)[1]

    def test_priority_density_and_boolean_messages(self):
        self.assertEqual(
            self._behavior({"allowed_priorities": "high"}),
            "'allowed_priorities' must be a list of priority values: "
            + str(sorted(p for p, _ in ie.Card.Priority.choices)) + ".",
        )
        self.assertEqual(
            self._behavior({"card_density": "tiny"}),
            "'card_density' must be one of: ['comfortable', 'dense', 'standard'].",
        )
        self.assertEqual(
            self._behavior({"enforce_wip_hard": 1}), "'enforce_wip_hard' must be true or false."
        )

    def test_weight_limit_messages(self):
        def error(data):
            return ie._validate_import_parent_settings(data)[1]

        self.assertEqual(
            error({"enforce_weight_limits": "no"}), "'enforce_weight_limits' must be true or false."
        )
        self.assertEqual(
            error({"weight_limits_suspended": True}),
            "'weight_limits_suspended' is true only with 'enforce_weight_limits' false.",
        )

    def test_a_switched_board_imports_with_a_full_restore(self):
        # #3611: the marker is set from the switch and never read from the file.
        marker = "weight_limits_restore_enforcement"
        switched = {"enforce_weight_limits": False, "weight_limits_suspended": True}
        for given in ({}, {marker: False}, {marker: True}, {marker: "yes"}, {marker: None}):
            out, reason = ie._validate_import_parent_settings({**switched, **given})
            self.assertIsNone(reason, given)
            self.assertIs(out[marker], True, given)
            out, reason = ie._validate_import_parent_settings(given)
            self.assertIsNone(reason, given)
            self.assertNotIn(marker, out, given)

    def test_staleness_and_warning_percentage(self):
        def result(data):
            return ie._validate_import_board_settings(data)

        self.assertTrue(
            result({"staleness_threshold_days": -1})[2].startswith("'staleness_threshold_days': ")
        )
        for ok in (0, 100):
            self.assertEqual(result({"stale_warning_pct": ok})[0]["stale_warning_pct"], ok)
        for bad in (-1, 101, True, "5"):
            self.assertEqual(
                result({"stale_warning_pct": bad})[2],
                "'stale_warning_pct' must be a whole number from 0 to 100.",
            )


class FieldCheckTests(SimpleTestCase):
    def test_simple_checkers(self):
        self.assertIsNone(ie._nullable_str(None))
        self.assertIsNone(ie._nullable_str("a"))
        self.assertEqual(ie._nullable_str(1), "must be a string")
        self.assertIsNone(ie._sha256_error(None))
        self.assertIsNone(ie._sha256_error(SHA))
        self.assertEqual(ie._sha256_error(SHA.upper()), "must be a lowercase hex SHA-256")
        self.assertIsNone(ie._attachment_source_error(None))
        self.assertIsNone(ie._attachment_source_error(CardAttachment.Source.values[0]))
        self.assertEqual(ie._attachment_source_error("nope"), "is not a known source")
        self.assertEqual(ie._attachment_source_error([]), "is not a known source")

    def test_comment_body_format_message_lists_the_values(self):
        self.assertIsNone(ie._comment_body_format_error(None))
        self.assertEqual(
            ie._comment_body_format_error("html"),
            "must be one of " + ", ".join(ie.CardComment.BodyFormat.values),
        )

    def test_staleness_days_message_keeps_the_parser_reason(self):
        self.assertTrue(ie._staleness_days_error(0).startswith("is invalid: "))

    def test_members_shape_and_cap(self):
        cap = ie._IMPORT_MAX_MEMBERS
        self.assertEqual(ie._members_error({}, True), "'members' must be a list")
        self.assertIsNone(ie._members_error([{}] * cap, True))
        self.assertIsNone(ie._members_error([{}] * (cap + 1), False))
        self.assertEqual(
            ie._members_error([{}] * (cap + 1), True),
            f"'members' has {cap + 1} entries; the limit is {cap}",
        )

    def test_member_entries_bound_and_count_skips(self):
        longest = "a" * USERNAME_MAX
        entries, skipped = ie._imported_member_entries([
            {"username": longest, "role": "member"},
            {"username": longest + "a", "role": "member"},
            {"username": "Bo", "role": "member"},
            {"username": "bo", "role": "viewer"},
        ])
        self.assertEqual(entries, [(longest, "member"), ("bo", "member")])
        self.assertEqual(skipped, 2)


class CardFilesShapeTests(SimpleTestCase):
    WHERE = "Card at index 0"

    def _error(self, card):
        return ie._card_files_error(card, self.WHERE)

    def test_list_shape_and_entry_cap(self):
        cap = ie._IMPORT_MAX_FILE_ENTRIES_PER_CARD
        for key in ("references", "attachments"):
            self.assertEqual(self._error({key: {}}), f"{self.WHERE}: '{key}' must be a list")
            self.assertIsNone(self._error({key: [{}] * cap}))
            self.assertEqual(
                self._error({key: [{}] * (cap + 1)}),
                f"{self.WHERE}: '{key}' has {cap + 1} entries; the limit is {cap}",
            )

    def test_entry_location_and_pinned_at(self):
        for key, label in (("references", "reference"), ("attachments", "attachment")):
            where = f"{self.WHERE}, {label} at index 1"
            self.assertEqual(self._error({key: [{}, 5]}), f"{where}: must be an object")
            self.assertEqual(
                self._error({key: [{}, {"pinned_at": "soon"}]}),
                f"{where}: 'pinned_at' must be an ISO 8601 timestamp",
            )

    def test_every_declared_key_is_checked(self):
        keys = {
            "references": ("url", "title", "description", "created_by", "imported_from_username"),
            "attachments": (
                "id", "filename", "title", "description", "source", "size", "content_sha256",
                "uploaded_by", "imported_from_username",
            ),
        }
        for group, names in keys.items():
            for name in names:
                with self.subTest(group=group, key=name):
                    error = self._error({group: [{name: ["not", "valid"]}]})
                    self.assertIsNotNone(error)
                    self.assertIn(name, error)

    def test_nullable_keys_accept_null(self):
        self.assertIsNone(self._error({"attachments": [{
            "title": None, "source": None, "content_sha256": None, "uploaded_by": None,
        }]}))


class ComputedValueRuleTests(SimpleTestCase):
    def test_dropdown_names_must_be_non_empty(self):
        for key in ("field", "scope_label", "group_field"):
            with self.subTest(key=key):
                self.assertEqual(
                    ie._computed_values_error([{"aggregate": "count", key: " "}]),
                    f"Computed value at index 0: '{key}' must be a non-empty name or null",
                )

    def test_group_by_is_an_enum_and_swimlane_values_group_by_swimlane(self):
        self.assertIn(
            "unknown 'group_by'",
            ie._computed_values_error([{"aggregate": "count", "group_by": "nope"}]),
        )
        self.assertEqual(
            ie._computed_values_error(
                [{"aggregate": "count", "placement": "swimlane", "group_by": "field"}]
            ),
            "Computed value at index 0: swimlane values must have 'group_by' \"swimlane\"",
        )

    def test_per_placement_cap_counts_entries_that_omit_the_placement(self):
        cap = ComputedValueDefinition.MAX_PER_BOARD
        entries = [{"aggregate": "count"}] * (cap + 1)
        self.assertEqual(
            ie._computed_values_error(entries),
            f"Import contains {cap + 1} swimlane computed values, which exceeds the limit of {cap}.",
        )


class _FakeArchive:
    def __init__(self, files):
        self.files = files
        self.derived = set()

    def open_file(self, sha, content_type):
        fh = io.BytesIO(self.files[sha])
        fh.name, fh.size, fh.content_type = "shot.png", len(self.files[sha]), content_type
        return fh

    def file_size(self, sha):
        return len(self.files[sha])


def _file(**extra):
    return {"filename": "shot.png", "content_sha256": SHA, **extra}


@override_settings(ATTACHMENT_MAX_PER_CARD=2, ATTACHMENT_MAX_BYTES_PER_CARD=2 * len(PNG))
class PlanImportFilesTests(SimpleTestCase):
    def setUp(self):
        self.archive = _FakeArchive({SHA: PNG})

    def test_counts_missing_and_unsupported_files_apart(self):
        card = {"attachments": [
            _file(content_sha256="0" * 64), _file(filename="run.exe"), _file(),
        ]}
        plan, skipped, unsupported, stored, _ = ie._plan_import_files([card], self.archive)
        self.assertEqual((skipped, unsupported, stored), (1, 1, len(PNG)))
        self.assertEqual(plan, {id(card): [(card["attachments"][2], SHA, "shot.png", CardAttachment.Source.UPLOAD)]})

    def test_a_plain_json_import_skips_every_file(self):
        card = {"attachments": [_file(), _file()]}
        self.assertEqual(ie._plan_import_files([card], None), ({}, 2, 0, 0, 0))

    def test_an_entry_without_a_filename_has_no_allowed_type(self):
        plan, skipped, unsupported, _, _ = ie._plan_import_files(
            [{"attachments": [_file(filename=None)]}], self.archive
        )
        self.assertEqual((plan, skipped, unsupported), ({}, 0, 1))

    def _refusal(self, cards):
        with self.assertRaises(board_archive.ArchiveRefusal) as ctx:
            ie._plan_import_files(cards, self.archive)
        return ctx.exception

    def test_both_quotas_are_inclusive_and_refuse_one_over(self):
        ie._plan_import_files([{"attachments": [_file(), _file()]}], self.archive)
        message = "Card at index 1 has more files than a card may hold on this site."
        three = [{}, {"attachments": [_file()] * 3}]
        with override_settings(ATTACHMENT_MAX_BYTES_PER_CARD=0):
            self.assertEqual(self._refusal(three).detail, message)
        with override_settings(ATTACHMENT_MAX_PER_CARD=0):
            self.assertEqual(self._refusal(three).detail, message)
        with override_settings(ATTACHMENT_MAX_PER_CARD=0, ATTACHMENT_MAX_BYTES_PER_CARD=0):
            ie._plan_import_files(three, self.archive)

    def test_a_refused_file_names_the_card_and_file(self):
        self.archive.files[SHA] = b"not a png"
        refusal = self._refusal([{"attachments": [_file()]}])
        self.assertTrue(
            refusal.detail.startswith("Card at index 0: file 'shot.png' is refused: "),
            refusal.detail,
        )


class ImportedReferenceTests(SimpleTestCase):
    URL = "https://example.com/spec"

    def test_title_falls_back_to_the_url_and_is_cut(self):
        long_url = "https://example.com/" + "a" * 300
        rows, skipped = ie._imported_references(1, [{"url": long_url}], None)
        self.assertEqual((rows[0].title, rows[0].description, skipped), (long_url[:200], "", 0))

    @override_settings(REFERENCE_MAX_PER_CARD=2)
    def test_refused_and_over_quota_urls_are_counted(self):
        entries = [{"url": "javascript:alert(1)"}] + [{"url": self.URL}] * 4
        rows, skipped = ie._imported_references(1, entries, None)
        self.assertEqual((len(rows), skipped), (2, 3))
        self.assertIsInstance(rows[0], CardReference)
        self.assertEqual([r.position for r in rows], [0, 1])

    @override_settings(REFERENCE_MAX_PER_CARD=0)
    def test_no_cap_keeps_every_url(self):
        rows, skipped = ie._imported_references(1, [{"url": self.URL}] * 3, None)
        self.assertEqual((len(rows), skipped), (3, 0))


class AttachmentExportEntryTests(SimpleTestCase):
    def _attachment(self, exists):
        pinned = datetime.datetime(2026, 12, 1, 10, tzinfo=datetime.timezone.utc)
        file = SimpleNamespace(
            name="cards/shot.png",
            storage=SimpleNamespace(exists=lambda name: exists, open=lambda name, mode: (name, mode)),
        )
        return SimpleNamespace(
            pk=7, file=file, content_sha256=SHA, filename="shot.png", title="Shot",
            description="bug", pinned_at=pinned, source="paste", size=12,
            uploaded_by=SimpleNamespace(username="alice"), imported_from_username="bob",
        )

    def test_every_key_is_exported(self):
        files = {}
        att = self._attachment(exists=True)
        self.assertEqual(ie._attachment_export_entry(att, True, files), {
            "id": 7, "filename": "shot.png", "title": "Shot", "description": "bug",
            "pinned_at": "2026-12-01T10:00:00+00:00", "source": "paste", "size": 12,
            "content_sha256": SHA, "uploaded_by": "alice", "imported_from_username": "bob",
        })
        [(sha, (size, opener))] = files.items()
        self.assertEqual((sha, size), (SHA, 12))
        self.assertEqual(opener(), ("cards/shot.png", "rb"))

    def test_a_missing_stored_file_is_listed_not_carried_and_logged(self):
        files = {}
        with self.assertLogs(ie.logger, "WARNING") as logs:
            ie._attachment_export_entry(self._attachment(exists=False), True, files)
        self.assertEqual(files, {})
        self.assertEqual(
            logs.records[0].msg,
            "Export with files: attachment %s has no readable stored file; not carried",
        )


class RowCountTests(SimpleTestCase):
    def test_references_and_attachments_add_to_the_row_bound(self):
        bare = ie._card_rows({})
        self.assertEqual(ie._card_rows({"references": [{}] * 3}), bare + 3)
        self.assertEqual(ie._card_rows({"attachments": [{}] * 5}), bare + 5)

    def test_csv_counts_one_lane_value_per_lane_and_field(self):
        field = ie._CSV_LANE_FIELD_PREFIX + "Owner"
        names = ["Swimlane", "Labels", field]
        row = {"Swimlane": "A", "Labels": "", field: "x"}
        total, labels = ie._csv_import_rows([row, dict(row), {**row, "Swimlane": "B"}], names, 1, 2)
        # 3 + columns + swimlanes + lane fields, 3 per card row, 2 distinct lane values.
        self.assertEqual((total, labels), (3 + 1 + 2 + 1 + 9 + 2, set()))


class MemberRoleBoundaryTests(_Base):
    def test_a_role_at_the_cap_is_not_counted_as_capped(self):
        board = Board.objects.create(name="B", owner=self.user)
        other = User.objects.create_user(username="other", password="pass")
        counts = Counter()
        with mock.patch.object(ie._trello, "_notify_added_members") as notify:
            ie._import_members(
                board, self.user, None, [("other", ie._IMPORT_MEMBER_ROLE_CAP)], {"other": other}, counts
            )
        self.assertEqual((counts["added"], counts["role_capped"]), (1, 0))
        self.assertEqual(notify.call_args.kwargs["source"], "a Visiban export")


class ArchiveRouteTests(_Base):
    def _post(self, name, content_type, data=None, **extra):
        upload = SimpleUploadedFile(name, data or _zip(), content_type=content_type)
        return self.client.post(IMPORT_URL, {"file": upload, **extra}, format="multipart")

    def test_the_zip_suffix_or_the_zip_content_type_selects_the_archive_import(self):
        self.assertEqual(self._post("BOARD.ZIP", "application/octet-stream").status_code, 201)
        self.assertEqual(self._post("board.bin", "application/zip").status_code, 201)

    def test_bad_options_on_an_archive_are_refused(self):
        resp = self._post("board.zip", "application/zip", options="not json")
        self.assertEqual((resp.status_code, resp.json()["code"]), (400, "invalid_options"))

    def test_an_archive_refusal_carries_its_detail(self):
        resp = self._post("board.zip", "application/zip", data=b"not a zip")
        self.assertEqual(resp.status_code, 400)
        self.assertTrue(resp.json()["detail"])

    def _json_import(self, card):
        data = json.dumps(_board_json([card])).encode()
        return self._post("board.json", "application/json", data=data)

    def test_comment_edited_before_it_was_posted(self):
        comment = {"text": "a", "created_at": "2026-12-02T10:00:00+00:00"}
        early = {**comment, "edited_at": "2026-12-01T10:00:00+00:00"}
        resp = self._json_import(_card(comments=[comment, early]))
        self.assertEqual(
            resp.json()["detail"],
            "Card at index 0, comment at index 1: 'edited_at' is earlier than 'created_at'",
        )
        same = {**comment, "edited_at": comment["created_at"]}
        self.assertEqual(self._json_import(_card(comments=[same])).status_code, 201)

    def test_an_unparseable_edited_at_is_named(self):
        resp = self._json_import(_card(comments=[{"text": "a", "edited_at": "soon"}]))
        self.assertIn("'edited_at'", resp.json()["detail"])

    def test_a_json_import_reports_no_imported_files(self):
        resp = self._json_import(_card(attachments=[{"filename": "a.png"}]))
        self.assertEqual(resp.json()["import_summary"]["files"]["imported"], 0)
        self.assertEqual(Card.objects.count(), 1)


class ExportArchiveEdgeTests(_Base):
    def setUp(self):
        super().setUp()
        self.board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = self.board.columns.create(name="To Do", position=0)
        lane = self.board.swimlanes.create(name="Default", position=0)
        self.card = Card.objects.create(
            board=self.board, column=col, swimlane=lane, title="C", created_by=self.user
        )
        self.url = f"/api/v1/boards/{self.board.pk}/export/?format=zip"

    def _attach(self):
        return CardAttachment.objects.create(
            card=self.card, file=ContentFile(PNG, name="a.png"), filename="a.png",
            size=len(PNG), uploaded_by=self.user,
        )

    def test_the_stream_is_a_named_uncached_attachment(self):
        resp = self.client.get(self.url)
        self.assertRegex(resp["Content-Disposition"], r'^attachment; filename="[^"X]+\.zip"$')
        self.assertEqual(resp["Cache-Control"], "no-store")

    def test_the_entry_cap_is_inclusive_and_the_refusal_says_why(self):
        self._attach()
        with mock.patch.object(board_archive, "archive_max_entries", return_value=3):
            self.assertEqual(self.client.get(self.url).status_code, 200)
        cap = board_archive.export_files_max_bytes()
        with mock.patch.object(board_archive, "archive_max_entries", return_value=2):
            resp = self.client.get(self.url)
        self.assertEqual(
            resp.json()["detail"],
            f"This board's files come to more than the {board_archive.format_bytes(cap)} an export with "
            "files may hold. Export without files, or remove files from its cards.",
        )

    @override_settings(DEMO_MODE=True)
    def test_the_demo_refusal_message(self):
        self.assertEqual(
            self.client.get(self.url).json()["detail"],
            "Export with files is not available in the demo.",
        )

    def test_rows_without_a_hash_are_each_counted_in_the_estimate(self):
        self._attach()
        self._attach()
        est = self.client.get(self.url + "&estimate=true").json()
        self.assertEqual(est["file_count"], 2)

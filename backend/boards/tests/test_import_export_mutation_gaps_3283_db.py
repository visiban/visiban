"""Exact results of import and export in ``views/import_export.py`` (#3277, #3283).

These need a database; the tests that do not are in
``test_import_export_mutation_gaps_3283.py``.
"""

import io
import json
import shutil
import tempfile
from types import SimpleNamespace
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework.response import Response

from accounts.models import User
from boards.models import (
    Board,
    BoardMembership,
    Card,
    CardAttachment,
    CardMovement,
    CardReference,
    Column,
    Swimlane,
)
from boards.services import board_archive
from boards.tests.test_export_relations_history_2413 import _at, _Fixture
from boards.tests.test_import_archive import (
    IMPORT_URL,
    PNG,
    _Base,
    _board_json,
    _card,
    _png_card,
    _zip,
)
from boards.views import import_export as ie
from groups.models import Group, GroupMembership


class JsonImportTests(_Base):
    def test_a_minimal_board_imports_with_exact_defaults_and_counts(self):
        bad = [{"url": "javascript:alert(1)"}]
        data = _board_json(
            [_card(references=bad), _card(title="Two", position=1, references=bad)]
        )
        data.update(
            commitment_column="Nope",
            swimlane_rollup_field="Nope",
            health_auto_enabled=True,
        )
        upload = SimpleUploadedFile(
            "b.json", json.dumps(data).encode(), content_type="application/json"
        )
        with mock.patch(
            "boards.services.health_compute.compute_board_health"
        ) as compute:
            resp = self.client.post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get()
        compute.assert_called_once_with(board.pk, broadcast_board=False)
        summary = resp.json()["import_summary"]
        self.assertEqual(summary["skipped"]["board_settings"], 2)
        self.assertEqual(summary["files"]["references_skipped"], 2)
        self.assertEqual({c.next_action for c in Card.objects.all()}, {""})
        self.assertFalse(Column.objects.get().never_stale)

    def test_the_members_cap_holds_when_members_are_asked_for(self):
        data = {**_board_json(), "members": [{}] * 1001}
        upload = SimpleUploadedFile(
            "b.json", json.dumps(data).encode(), content_type="application/json"
        )
        resp = self.client.post(
            IMPORT_URL,
            {"file": upload, "options": json.dumps({"import_members": True})},
            format="multipart",
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(
            resp.json()["detail"], "'members' has 1001 entries; the limit is 1000"
        )

    def test_an_attachment_without_a_description_stores_an_empty_one(self):
        card = _png_card()
        del card["attachments"][0]["description"]
        resp = self.post_zip(_zip(_board_json([card]), files=[PNG]))
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(CardAttachment.objects.get().description, "")


class ArchiveEntryTests(_Base):
    def test_the_json_importer_gets_the_board_as_board_json(self):
        names = []

        def fake(view, request, file, options, archive=None):
            names.append(file.name)
            return Response(status=400)

        with mock.patch.object(ie.BoardImportExportMixin, "_import_json", fake):
            self.post_zip(_zip())
        self.assertEqual(names, ["board.json"])

    def test_only_a_busy_refusal_says_when_to_retry(self):
        rows = [(429, "60"), (400, None)]
        for status_code, retry_after in rows:
            refusal = board_archive.ArchiveRefusal("import_busy", "no", status_code)
            with mock.patch.object(
                board_archive.ImportArchive, "validate", side_effect=refusal
            ):
                resp = self.post_zip(_zip())
            self.assertEqual(resp.status_code, status_code, resp.content)
            self.assertEqual(resp.headers.get("Retry-After"), retry_after)

    def test_bad_options_are_named_in_detail(self):
        upload = SimpleUploadedFile("b.zip", _zip(), content_type="application/zip")
        resp = self.client.post(
            IMPORT_URL, {"file": upload, "options": "nope"}, format="multipart"
        )
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertEqual(set(resp.json()), {"detail", "code"})


class CsvImportTests(_Base):
    def _csv(self, text, options=None):
        data = {"file": SimpleUploadedFile("b.csv", text.encode(), "text/csv")}
        if options:
            data["options"] = json.dumps(options)
        resp = self.client.post(IMPORT_URL, data, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        return resp.json()

    def test_a_username_of_the_longest_length_is_assigned(self):
        limit = User._meta.get_field("username").max_length
        self.user.username = "u" * limit
        self.user.save(update_fields=["username"])
        self._csv(
            f"Title,Column,Swimlane,Assignee\nOne,To Do,Default,{self.user.username}\n"
        )
        self.assertEqual(Card.objects.get().assignee, self.user)

    def test_a_lane_without_a_value_does_not_change_the_inferred_type(self):
        body = self._csv(
            "Title,Column,Swimlane,Swimlane Custom: Budget,Swimlane Custom: Team\n"
            + "".join(f"{n},To Do,L{n},{n},\n" for n in range(1, 6))
            + "Six,To Do,L6,,Blue\n",
            {"infer_field_types": True},
        )
        self.assertEqual(
            body["import_summary"]["inferred_field_types"],
            [{"column": "Swimlane Custom: Budget", "field_type": "number"}],
        )


class MemberRoleTests(_Base):
    def test_a_group_role_equal_to_the_file_role_adds_no_row(self):
        member = User.objects.create_user(username="bo", password="pass")
        group = Group.objects.create(name="G", owner=self.user)
        GroupMembership.objects.create(
            group=group, user=member, role=GroupMembership.Role.MEMBER
        )
        board = Board.objects.create(name="B", owner=self.user, group=group)
        counts = {"unmatched": 0, "skipped": 0, "role_capped": 0, "added_members": []}
        ie._import_members(
            board,
            self.user,
            group,
            [("bo", BoardMembership.Role.MEMBER)],
            {"bo": member},
            counts,
        )
        self.assertEqual((counts["skipped"], counts["added"]), (1, 0))
        self.assertFalse(BoardMembership.objects.filter(board=board).exists())


class ExportTests(_Base):
    def setUp(self):
        super().setUp()
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(
            board=self.board, user=self.user, role=BoardMembership.Role.ADMIN
        )
        self.card = Card.objects.create(
            board=self.board,
            column=Column.objects.create(board=self.board, name="To Do", position=0),
            swimlane=Swimlane.objects.create(board=self.board, name="S", position=0),
            title="C",
            created_by=self.user,
        )

    def test_references_are_listed_by_position(self):
        for position, title in ((2, "second"), (1, "first")):
            CardReference.objects.create(
                card=self.card,
                url="https://example.com/x",
                title=title,
                position=position,
                created_by=self.user,
            )
        payload = ie._json_export_document(self.board, "admin").payload
        self.assertEqual(
            [r["title"] for r in payload["cards"][0]["references"]], ["first", "second"]
        )

    def test_a_document_carries_no_files_unless_asked(self):
        CardAttachment.objects.create(
            card=self.card,
            file=SimpleUploadedFile("a.png", PNG),
            filename="a.png",
            size=len(PNG),
            content_sha256="a" * 64,
            uploaded_by=self.user,
        )
        self.assertEqual(ie._json_export_document(self.board, "admin").files, {})

    def test_an_archive_of_exactly_the_cap_is_allowed(self):
        cap = len(b"{}") + ie._zip_overhead(0)
        view = ie.BoardImportExportMixin()
        request = SimpleNamespace(_request=None, user=self.user)
        with mock.patch.object(ie._archive, "export_files_max_bytes", return_value=cap):
            resp = view._export_archive(
                request, self.board, "admin", io.BytesIO(b"{}"), {}, "b", "s", 0
            )
        self.assertEqual(resp.status_code, 200)


class JsonExportDefaultsAndPagingTests(_Fixture):
    """The written JSON export and the paged deleted-card history (#3357)."""

    def setUp(self):
        super().setUp()
        media_root = tempfile.mkdtemp(prefix="wt3283-")
        self.addCleanup(shutil.rmtree, media_root, ignore_errors=True)
        media = override_settings(MEDIA_ROOT=media_root)
        media.enable()
        self.addCleanup(media.disable)

    def test_no_files_are_gathered_unless_asked(self):
        card = self._card("One", self.todo, self.lane_a, 0)
        CardAttachment.objects.create(
            card=card,
            file=SimpleUploadedFile("a.png", PNG),
            filename="a.png",
            size=len(PNG),
            content_sha256="a" * 64,
            uploaded_by=self.owner,
        )
        self.assertEqual(
            ie._write_json_export(self.board, "admin", io.BytesIO()), (1, {})
        )
        files = {}
        for _, value in ie._json_export_sections(self.board, "admin", {}, files):
            if not isinstance(value, (str, int, list, dict, type(None))):
                list(value)
        self.assertEqual(files, {})

    def _deleted(self, *uids):
        for minutes, uid in enumerate(uids):
            row = CardMovement.objects.create(
                board=self.board,
                card=None,
                card_uid=uid,
                card_title=uid,
                from_column=self.todo,
                to_column=self.doing,
            )
            CardMovement.objects.filter(pk=row.pk).update(moved_at=_at(minutes))

    def test_a_live_card_does_not_end_the_paged_read(self):
        self._deleted("live", "a", "b")
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 2):
            entries = list(ie._deleted_card_history_export(self.board, {"live"}))
        self.assertEqual([e["card_uid"] for e in entries], ["a", "b"])

    def test_cards_are_read_in_groups_of_at_least_the_chunk_of_rows(self):
        uids = [f"gone-{n}" for n in range(7)]
        self._deleted(*uids)
        with (
            mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 3),
            mock.patch.object(
                ie, "_deleted_history_rows", wraps=ie._deleted_history_rows
            ) as read,
        ):
            entries = list(ie._deleted_card_history_export(self.board))
        self.assertEqual([e["card_uid"] for e in entries], uids)
        self.assertEqual([len(c.args[1]) for c in read.call_args_list], [3, 3, 1])

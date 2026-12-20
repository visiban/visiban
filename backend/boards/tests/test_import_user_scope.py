"""Imported usernames resolve only against users visible to the importer (#1434)."""
import io
import json

from django.core.cache import cache
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardActivity, CardMovement
from groups.models import Group, GroupMembership

URL = "/api/v1/boards/import/"


def _file(data):
    f = io.BytesIO(json.dumps(data).encode("utf-8"))
    f.name = "board.json"
    return f


def _payload(card_count=1, assignee="seen", mover="seen", actor="seen"):
    cards = []
    for i in range(card_count):
        cards.append({
            "title": f"Card {i}", "column": "To Do", "swimlane": "General",
            "assignee": assignee, "position": i,
            "movements": [{"from_column": "To Do", "to_column": "To Do", "moved_by": mover}],
            "activities": [{"event_type": "weight_change", "from_value": "1", "to_value": "2", "actor": actor}],
        })
    return {
        "name": "Scoped",
        "columns": [{"name": "To Do", "position": 0}],
        "swimlanes": [{"name": "General", "position": 0}],
        "labels": [],
        "cards": cards,
    }


class ImportUserScopeTests(TestCase):
    def setUp(self):
        cache.clear()
        self.importer = User.objects.create_user(username="importer", password="x")
        self.seen = User.objects.create_user(username="seen", password="x")
        self.hidden = User.objects.create_user(username="hidden", password="x")
        board = Board.objects.create(name="Shared", owner=self.importer)
        for u in (self.importer, self.seen):
            BoardMembership.objects.create(board=board, user=u, role=BoardMembership.Role.MEMBER)
        self.client = APIClient()
        self.client.force_authenticate(self.importer)

    def _import(self, data, **extra):
        cache.clear()
        resp = self.client.post(URL, {"file": _file(data), **extra}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        return Board.objects.get(pk=resp.data["id"])

    def test_visible_user_is_linked_as_assignee_and_named_on_history(self):
        # A visible user is linked as the assignee; history rows stay the
        # importer's and keep the file's name as text (#1675).
        board = self._import(_payload())
        card = Card.objects.get(board=board)
        self.assertEqual(card.assignee, self.seen)
        mv = CardMovement.objects.get(card=card)
        act = CardActivity.objects.get(card=card)
        self.assertEqual(mv.moved_by, self.importer)
        self.assertEqual(act.actor, self.importer)
        self.assertEqual(mv.imported_from_username, "seen")
        self.assertEqual(act.imported_from_username, "seen")

    def test_unseen_user_is_not_linked_as_assignee_or_actor(self):
        board = self._import(_payload(assignee="hidden", mover="hidden", actor="hidden"))
        card = Card.objects.get(board=board)
        self.assertIsNone(card.assignee)
        self.assertEqual(CardMovement.objects.get(card=card).moved_by, self.importer)
        self.assertEqual(CardActivity.objects.get(card=card).actor, self.importer)

    def test_group_peers_require_importer_group_membership(self):
        # Group co-members are visible through the importer's own membership
        # in that group, not through other group attributes.
        from boards.services.trello_import import visible_users

        group = Group.objects.create(name="Owned", owner=self.importer)
        GroupMembership.objects.create(group=group, user=self.hidden, role=GroupMembership.Role.MEMBER)
        self.assertNotIn(self.hidden, visible_users(self.importer))
        card = Card.objects.get(board=self._import(_payload(assignee="hidden")))
        self.assertIsNone(card.assignee)

        GroupMembership.objects.create(group=group, user=self.importer, role=GroupMembership.Role.ADMIN)
        self.assertIn(self.hidden, visible_users(self.importer))

    def test_rows_with_an_unrecognized_role_do_not_widen_the_pool(self):
        # A stored role outside the enum grants no access to the board or
        # group (get_board_role, user_has_group_access), so its co-members are
        # not the importer's peers either (#1829).
        from boards.services.trello_import import visible_users

        group = Group.objects.create(name="Odd", owner=self.hidden)
        GroupMembership.objects.create(group=group, user=self.hidden, role=GroupMembership.Role.ADMIN)
        odd_group_row = GroupMembership.objects.create(group=group, user=self.importer, role="auditor")
        board = Board.objects.create(name="Odd board", owner=self.hidden)
        BoardMembership.objects.create(board=board, user=self.hidden, role=BoardMembership.Role.ADMIN)
        odd_board_row = BoardMembership.objects.create(board=board, user=self.importer, role="auditor")
        self.assertNotIn(self.hidden, visible_users(self.importer))

        GroupMembership.objects.filter(pk=odd_group_row.pk).update(role=GroupMembership.Role.VIEWER)
        self.assertIn(self.hidden, visible_users(self.importer))
        GroupMembership.objects.filter(pk=odd_group_row.pk).delete()
        BoardMembership.objects.filter(pk=odd_board_row.pk).update(role=BoardMembership.Role.VIEWER)
        self.assertIn(self.hidden, visible_users(self.importer))

    def test_unseen_user_and_nonexistent_user_get_the_same_result(self):
        a = Card.objects.get(board=self._import(_payload(assignee="hidden")))
        b = Card.objects.get(board=self._import(_payload(assignee="no-such-user")))
        self.assertIsNone(a.assignee)
        self.assertIsNone(b.assignee)

    def test_inactive_user_sharing_a_board_is_not_linked(self):
        self.seen.is_active = False
        self.seen.save(update_fields=["is_active"])
        card = Card.objects.get(board=self._import(_payload()))
        self.assertIsNone(card.assignee)
        self.assertEqual(CardMovement.objects.get(card=card).moved_by, self.importer)
        self.assertEqual(CardActivity.objects.get(card=card).actor, self.importer)

    def test_group_peer_is_visible_and_target_group_owner_is_visible(self):
        group = Group.objects.create(name="G", owner=self.hidden)
        GroupMembership.objects.create(group=group, user=self.importer, role=GroupMembership.Role.ADMIN)
        board = self._import(_payload(assignee="hidden"), group_id=group.pk)
        self.assertEqual(Card.objects.get(board=board).assignee, self.hidden)

    def test_csv_assignee_is_scoped_too(self):
        csv_text = "Title,Column,Swimlane,Assignee\nA,To Do,General,hidden\nB,To Do,General,seen\n"
        f = io.BytesIO(csv_text.encode("utf-8"))
        f.name = "b.csv"
        resp = self.client.post(URL, {"file": f, "name": "C"}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        got = {c.title: c.assignee for c in Card.objects.filter(board_id=resp.data["id"])}
        self.assertIsNone(got["A"])
        self.assertEqual(got["B"], self.seen)

    def test_lookup_query_count_does_not_grow_with_cards(self):
        def count_user_selects(n):
            cache.clear()
            with CaptureQueriesContext(connection) as ctx:
                resp = self.client.post(
                    URL, {"file": _file(_payload(card_count=n))}, format="multipart"
                )
            self.assertEqual(resp.status_code, 201, resp.content)
            return sum(
                1 for q in ctx.captured_queries
                if q["sql"].lstrip().upper().startswith("SELECT")
                and 'FROM "users"' in q["sql"] and "LOWER(" in q["sql"].upper()
            )

        self.assertEqual(count_user_selects(1), count_user_selects(8))
        self.assertEqual(count_user_selects(8), 1)

    def test_csv_lookup_query_count_does_not_grow_with_rows(self):
        def count_user_selects(n):
            rows = "".join(f"Card {i},To Do,General,seen\n" for i in range(n))
            f = io.BytesIO(("Title,Column,Swimlane,Assignee\n" + rows).encode("utf-8"))
            f.name = "b.csv"
            cache.clear()
            with CaptureQueriesContext(connection) as ctx:
                resp = self.client.post(URL, {"file": f, "name": "C"}, format="multipart")
            self.assertEqual(resp.status_code, 201, resp.content)
            return sum(
                1 for q in ctx.captured_queries
                if q["sql"].lstrip().upper().startswith("SELECT")
                and 'FROM "users"' in q["sql"] and "LOWER(" in q["sql"].upper()
            )

        self.assertEqual(count_user_selects(1), count_user_selects(8))
        self.assertEqual(count_user_selects(8), 1)


class ImportFileRowsUserScope2897Tests(TestCase):
    """#2897: attachment and reference rows an import creates belong to the importer.

    Invariant 5 (docs/development/security-invariants.md): ``uploaded_by`` and
    ``created_by`` are the importer, even when the file names a user who exists
    here and is visible; the file's username is kept only as text in
    ``imported_from_username``.
    """

    def setUp(self):
        import shutil
        import tempfile

        from django.test import override_settings

        cache.clear()
        media = tempfile.mkdtemp(prefix="wt2897-scope-")
        self.addCleanup(shutil.rmtree, media, ignore_errors=True)
        override = override_settings(MEDIA_ROOT=media)
        override.enable()
        self.addCleanup(override.disable)
        self.importer = User.objects.create_user(username="importer", password="x")
        self.seen = User.objects.create_user(username="seen", password="x")
        board = Board.objects.create(name="Shared", owner=self.importer)
        for u in (self.importer, self.seen):
            BoardMembership.objects.create(board=board, user=u, role=BoardMembership.Role.MEMBER)
        self.client = APIClient()
        self.client.force_authenticate(self.importer)

    def _card(self, with_file):
        from boards.tests.test_import_archive import PNG, PNG_SHA

        card = {
            "title": "Files", "column": "To Do", "swimlane": "General",
            "references": [
                {"url": "https://example.com/a", "title": "A", "created_by": "seen"},
                {"url": "https://example.com/b", "title": "B", "created_by": "hidden-elsewhere"},
            ],
        }
        if with_file:
            card["attachments"] = [{
                "id": 3, "filename": "shot.png", "size": len(PNG), "content_sha256": PNG_SHA,
                "uploaded_by": "seen",
            }]
        data = _payload(card_count=0)
        data["schema_version"] = 2
        data["cards"] = [card]
        return data

    def test_archive_import_rows_belong_to_the_importer(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        from boards.models import CardAttachment, CardReference
        from boards.tests.test_import_archive import PNG, _zip

        upload = SimpleUploadedFile("b.zip", _zip(self._card(with_file=True), files=[PNG]), content_type="application/zip")
        resp = self.client.post(URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        att = CardAttachment.objects.get()
        self.assertEqual(att.uploaded_by, self.importer)
        self.assertEqual(att.imported_from_username, "seen")
        refs = list(CardReference.objects.order_by("position"))
        self.assertEqual([r.created_by for r in refs], [self.importer, self.importer])
        self.assertEqual([r.imported_from_username for r in refs], ["seen", "hidden-elsewhere"])

    def test_json_import_references_belong_to_the_importer_and_files_are_skipped(self):
        from boards.models import CardAttachment, CardReference

        resp = self.client.post(URL, {"file": _file(self._card(with_file=True))}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertFalse(CardAttachment.objects.exists())
        self.assertEqual(resp.data["import_summary"]["files"]["skipped"], 1)
        self.assertEqual(
            list(CardReference.objects.values_list("created_by", "imported_from_username").order_by("position")),
            [(self.importer.pk, "seen"), (self.importer.pk, "hidden-elsewhere")],
        )

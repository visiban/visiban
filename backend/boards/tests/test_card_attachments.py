"""File details on a card's attachments (#2890) and attachment history (#1909).

* Upload accepts optional ``title``, ``description`` and ``source``.
* ``PATCH .../attachments/{id}/`` edits title, description and pin; ``url`` is refused.
* Same ownership rule as delete for edits; any annotation role may pin.
* Upload, edit, pin and delete each write a ``CardActivity`` row and record
  ``card.updated``.
"""

import hashlib
import shutil
import tempfile
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards import broadcast as _broadcast
from boards.models import Board, BoardMembership, Card, CardActivity, CardAttachment, Column, Swimlane

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 92


def _png(name="shot.png"):
    return SimpleUploadedFile(name, PNG, content_type="image/png")


class AttachmentDetailsTests(TestCase):
    def setUp(self):
        cache.clear()
        tmp = tempfile.mkdtemp(prefix="visiban-2890-")
        self.addCleanup(shutil.rmtree, tmp, True)
        override = override_settings(MEDIA_ROOT=tmp)
        override.enable()
        self.addCleanup(override.disable)
        self.owner = User.objects.create_user(username="att2890-owner", password="pass")
        self.collab = User.objects.create_user(username="att2890-collab", password="pass")
        self.collab2 = User.objects.create_user(username="att2890-collab2", password="pass")
        self.viewer = User.objects.create_user(username="att2890-viewer", password="pass")
        self.board = Board.objects.create(name="B", owner=self.owner)
        for user, role in (
            (self.owner, BoardMembership.Role.ADMIN),
            (self.collab, BoardMembership.Role.COLLABORATOR),
            (self.collab2, BoardMembership.Role.COLLABORATOR),
            (self.viewer, BoardMembership.Role.VIEWER),
        ):
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        col = Column.objects.create(board=self.board, name="A", position=0)
        swim = Swimlane.objects.create(board=self.board, name="G", position=0)
        self.card = Card.objects.create(
            board=self.board, column=col, swimlane=swim, title="C", created_by=self.owner, position=0,
        )
        self.url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/attachments/"
        self.client = APIClient()

    def as_(self, user):
        self.client.force_authenticate(user)
        return self.client

    def upload(self, user=None, **extra):
        return self.as_(user or self.collab).post(self.url, {"file": _png(), **extra}, format="multipart")

    def rows(self, event_type):
        return list(CardActivity.objects.filter(card=self.card, event_type=event_type).order_by("pk"))

    def test_plain_upload_keeps_the_old_shape_plus_new_keys(self):
        resp = self.upload()
        self.assertEqual(resp.status_code, 201, resp.data)
        for key in ("id", "filename", "size", "url", "uploaded_by", "uploaded_at"):
            self.assertIn(key, resp.data)
        self.assertIsNone(resp.data["title"])
        self.assertEqual(resp.data["description"], "")
        self.assertIsNone(resp.data["pinned_at"])
        self.assertEqual(resp.data["source"], "upload")
        att = CardAttachment.objects.get(pk=resp.data["id"])
        self.assertEqual(att.content_sha256, hashlib.sha256(PNG).hexdigest())
        self.assertNotIn("content_sha256", resp.data)
        self.assertEqual(
            [(r.item_text, r.to_value) for r in self.rows(CardActivity.EventType.ATTACHMENT_ADDED)],
            [("shot.png", "shot.png")],
        )

    def test_upload_with_details(self):
        resp = self.upload(title="Login error", description="From the report", source="paste")
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual((resp.data["title"], resp.data["description"], resp.data["source"]),
                         ("Login error", "From the report", "paste"))
        self.assertEqual(self.rows(CardActivity.EventType.ATTACHMENT_ADDED)[0].item_text, "Login error")

    def test_upload_refuses_a_bad_source_or_long_title(self):
        self.assertEqual(self.upload(source="ftp").status_code, 400)
        self.assertEqual(self.upload(title="x" * 201).status_code, 400)
        self.assertFalse(CardAttachment.objects.exists())

    def test_patch_title_description_and_pin(self):
        att = self.upload().data
        detail = f"{self.url}{att['id']}/"
        with mock.patch("boards.views.cards._broadcast.record_board_event") as record:
            resp = self.as_(self.collab).patch(detail, {"title": "Login", "description": "d", "pinned": True}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual((resp.data["title"], resp.data["description"]), ("Login", "d"))
        self.assertIsNotNone(resp.data["pinned_at"])
        self.assertEqual([c.args[1] for c in record.call_args_list], [_broadcast.EVT_CARD_UPDATED])
        changed = self.rows(CardActivity.EventType.ATTACHMENT_CHANGED)
        self.assertEqual(
            [(r.from_value, r.to_value) for r in changed],
            [("title: ", "title: Login"), ("description: ", "description: d"), ("pinned: no", "pinned: yes")],
        )
        # Clearing the title, or setting it to the file name, stores no title.
        resp = self.as_(self.collab).patch(detail, {"title": "shot.png"}, format="json")
        self.assertIsNone(resp.data["title"])

    def test_a_blank_title_clears_the_file_title(self):
        att = self.upload(title="Login").data
        detail = f"{self.url}{att['id']}/"
        for blank in ("", "   "):
            CardAttachment.objects.filter(pk=att["id"]).update(title="Login")
            resp = self.as_(self.collab).patch(detail, {"title": blank}, format="json")
            self.assertEqual(resp.status_code, 200, resp.data)
            self.assertIsNone(resp.data["title"])
            self.assertIsNone(CardAttachment.objects.get(pk=att["id"]).title)

    def test_an_ownerless_file_counts_as_someone_elses(self):
        att = self.upload().data
        CardAttachment.objects.filter(pk=att["id"]).update(uploaded_by=None)
        detail = f"{self.url}{att['id']}/"
        self.assertEqual(self.as_(self.collab).patch(detail, {"title": "x"}, format="json").status_code, 403)
        self.assertEqual(self.as_(self.collab).delete(detail).status_code, 403)
        self.assertEqual(self.as_(self.collab).patch(detail, {"pinned": True}, format="json").status_code, 200)
        self.assertEqual(self.as_(self.owner).patch(detail, {"title": "x"}, format="json").status_code, 200)

    def test_a_plain_member_needs_the_moderator_flag_for_someone_elses_file(self):
        att = self.upload().data
        detail = f"{self.url}{att['id']}/"
        member = User.objects.create_user(username="att2890-member", password="pass")
        membership = BoardMembership.objects.create(board=self.board, user=member, role=BoardMembership.Role.MEMBER)
        self.assertEqual(self.as_(member).patch(detail, {"title": "x"}, format="json").status_code, 403)
        membership.is_moderator = True
        membership.save(update_fields=["is_moderator"])
        self.assertEqual(self.as_(member).patch(detail, {"title": "x"}, format="json").status_code, 200)

    def test_patch_refuses_url(self):
        att = self.upload().data
        resp = self.as_(self.collab).patch(f"{self.url}{att['id']}/", {"url": "https://example.com/"}, format="json")
        self.assertEqual(resp.status_code, 400)

    def test_patch_permissions(self):
        att = self.upload().data
        detail = f"{self.url}{att['id']}/"
        self.assertEqual(self.as_(self.viewer).patch(detail, {"pinned": True}, format="json").status_code, 403)
        self.assertEqual(self.as_(self.collab2).patch(detail, {"title": "x"}, format="json").status_code, 403)
        self.assertEqual(self.as_(self.collab2).patch(detail, {"pinned": True}, format="json").status_code, 200)
        self.assertEqual(self.as_(self.owner).patch(detail, {"title": "Admin"}, format="json").status_code, 200)
        stranger = User.objects.create_user(username="att2890-stranger", password="pass")
        self.assertEqual(self.as_(stranger).patch(detail, {"pinned": False}, format="json").status_code, 404)

    def test_delete_writes_history(self):
        att = self.upload(title="Evidence").data
        self.assertEqual(self.as_(self.collab).delete(f"{self.url}{att['id']}/").status_code, 204)
        self.assertEqual(
            [(r.item_text, r.from_value) for r in self.rows(CardActivity.EventType.ATTACHMENT_DELETED)],
            [("Evidence", "Evidence")],
        )

    def test_list_order_is_unchanged(self):
        first = self.upload().data
        second = self.upload().data
        self.as_(self.collab).patch(f"{self.url}{first['id']}/", {"pinned": True}, format="json")
        ids = [a["id"] for a in self.as_(self.viewer).get(self.url).data]
        self.assertEqual(ids, [second["id"], first["id"]])

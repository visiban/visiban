"""ADR-0022 option C (#1957): an archived card takes no new or edited comments,
attachments, checklist items or relations (404); removing them still works.

Also pins the absent-input branch (#1075): the guard denies when the card row
cannot be read, and the active-card behavior is unchanged.
"""
import shutil
import tempfile

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import transaction
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardAttachment, CardChecklist, CardComment, CardRelation, Column, Swimlane,
)
from boards.services import cards as card_services
from boards.services.errors import CardNotFound

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 92


def _png():
    return SimpleUploadedFile("shot.png", PNG, content_type="image/png")


class ArchivedCardAnnotationWriteTests(TestCase):
    def setUp(self):
        cache.clear()
        tmp = tempfile.mkdtemp(prefix="visiban-1957-")
        self.addCleanup(shutil.rmtree, tmp, True)
        override = override_settings(MEDIA_ROOT=tmp)
        override.enable()
        self.addCleanup(override.disable)
        self.admin = User.objects.create_user(username="a1957-admin", password="pw")
        self.member = User.objects.create_user(username="a1957-member", password="pw")
        self.collab = User.objects.create_user(username="a1957-collab", password="pw")
        self.board = Board.objects.create(name="B", owner=self.admin)
        for user, role in (
            (self.admin, "admin"), (self.member, "member"), (self.collab, "collaborator"),
        ):
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        col = Column.objects.create(board=self.board, name="A", position=0)
        swim = Swimlane.objects.create(board=self.board, name="G", position=0)
        mk = lambda title, pos: Card.objects.create(  # noqa: E731
            board=self.board, column=col, swimlane=swim, title=title, created_by=self.admin, position=pos,
        )
        self.card = mk("Subject", 0)
        self.other = mk("Other", 1)
        self.live = mk("Live", 2)
        self.base = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}"
        self.live_base = f"/api/v1/boards/{self.board.pk}/cards/{self.live.pk}"
        self.client = APIClient()

    def as_(self, user):
        self.client.force_authenticate(user)
        return self.client

    def archive(self):
        Card.objects.filter(pk=self.card.pk).update(archived_at=timezone.now())

    def _roles(self, *names):
        users = {"admin": self.admin, "member": self.member, "collaborator": self.collab}
        return [(n, users[n]) for n in names]

    # Every annotation role is checked, as the ADR 0022 test plan asks: the
    # guard sits behind the role gate, so a role-specific path would show here.
    # Each role acts on items it authored, so the delete assertion tests the
    # archived-card rule and not the ownership rule.
    # -- comments ----------------------------------------------------------
    def test_comment_create_and_edit_404_delete_allowed(self):
        self.archive()
        for role, user in self._roles("admin", "member", "collaborator"):
            with self.subTest(role=role):
                comment = CardComment.objects.create(card=self.card, author=user, body="old")
                before = CardComment.objects.filter(card=self.card).count()
                c = self.as_(user)
                self.assertEqual(c.post(f"{self.base}/comments/", {"body": "new"}, format="json").status_code, 404)
                self.assertEqual(
                    c.patch(f"{self.base}/comments/{comment.pk}/", {"body": "edit"}, format="json").status_code, 404,
                )
                comment.refresh_from_db()
                self.assertEqual(comment.body, "old")
                self.assertEqual(CardComment.objects.filter(card=self.card).count(), before)
                self.assertEqual(c.delete(f"{self.base}/comments/{comment.pk}/").status_code, 204)

    # -- attachments -------------------------------------------------------
    def test_attachment_create_and_edit_404_delete_allowed(self):
        self.archive()
        for role, user in self._roles("admin", "member", "collaborator"):
            with self.subTest(role=role):
                att = CardAttachment.objects.create(
                    card=self.card, file=f"attachments/a1957-{role}.png", filename="a.png", size=1, uploaded_by=user,
                )
                before = CardAttachment.objects.filter(card=self.card).count()
                c = self.as_(user)
                self.assertEqual(
                    c.post(f"{self.base}/attachments/", {"file": _png()}, format="multipart").status_code, 404,
                )
                self.assertEqual(
                    c.patch(f"{self.base}/attachments/{att.pk}/", {"title": "t"}, format="json").status_code, 404,
                )
                att.refresh_from_db()
                self.assertIsNone(att.title)
                self.assertEqual(CardAttachment.objects.filter(card=self.card).count(), before)
                self.assertEqual(c.delete(f"{self.base}/attachments/{att.pk}/").status_code, 204)

    # -- checklist ---------------------------------------------------------
    def test_checklist_create_edit_reorder_404_delete_allowed(self):
        self.archive()
        for role, user in self._roles("admin", "member", "collaborator"):
            with self.subTest(role=role):
                a = CardChecklist.objects.create(card=self.card, text="a", position=0, created_by=user)
                b = CardChecklist.objects.create(card=self.card, text="b", position=1, created_by=user)
                c = self.as_(user)
                self.assertEqual(c.post(f"{self.base}/checklist/", {"text": "x"}, format="json").status_code, 404)
                self.assertEqual(
                    c.patch(f"{self.base}/checklist/{a.pk}/", {"is_checked": True}, format="json").status_code, 404,
                )
                self.assertEqual(
                    c.post(f"{self.base}/checklist/reorder/", {"order": [b.pk, a.pk]}, format="json").status_code, 404,
                )
                a.refresh_from_db()
                b.refresh_from_db()
                self.assertEqual((a.is_checked, a.position, b.position), (False, 0, 1))
                self.assertEqual(CardChecklist.objects.filter(card=self.card).count(), 2)
                self.assertEqual(c.delete(f"{self.base}/checklist/{a.pk}/").status_code, 204)
                self.assertEqual(c.delete(f"{self.base}/checklist/{b.pk}/").status_code, 204)

    # -- relations ---------------------------------------------------------
    def test_relation_create_404_delete_allowed(self):
        self.archive()
        for role, user in self._roles("admin", "member"):
            with self.subTest(role=role):
                rel = CardRelation.objects.create(
                    from_card=self.card, to_card=self.other, relation_type="blocks", created_by=user,
                )
                c = self.as_(user)
                resp = c.post(
                    f"{self.base}/relations/", {"to_card": self.live.pk, "direction": "blocks"}, format="json",
                )
                self.assertEqual(resp.status_code, 404)
                self.assertEqual(CardRelation.objects.count(), 1)
                self.assertEqual(c.delete(f"{self.base}/relations/{rel.pk}/").status_code, 204)

    # -- active cards unchanged -------------------------------------------
    def test_active_card_writes_unchanged(self):
        self.archive()  # a different card is archived; the live one must still work
        c = self.as_(self.member)
        self.assertEqual(c.post(f"{self.live_base}/comments/", {"body": "hi"}, format="json").status_code, 201)
        self.assertEqual(c.post(f"{self.live_base}/attachments/", {"file": _png()}, format="multipart").status_code, 201)
        resp = c.post(f"{self.live_base}/checklist/", {"text": "x"}, format="json")
        self.assertEqual(resp.status_code, 201)
        self.assertEqual(
            c.patch(f"{self.live_base}/checklist/{resp.data['id']}/", {"is_checked": True}, format="json").status_code, 200,
        )
        self.assertEqual(
            c.post(f"{self.live_base}/checklist/reorder/", {"order": [resp.data["id"]]}, format="json").status_code, 200,
        )
        self.assertEqual(
            c.post(
                f"{self.live_base}/relations/", {"to_card": self.other.pk, "direction": "blocks"}, format="json",
            ).status_code,
            201,
        )

    def test_unarchived_again_accepts_writes(self):
        self.archive()
        Card.objects.filter(pk=self.card.pk).update(archived_at=None)
        resp = self.as_(self.member).post(f"{self.base}/comments/", {"body": "back"}, format="json")
        self.assertEqual(resp.status_code, 201)

    # -- absent input (#1075) ---------------------------------------------
    def test_guard_denies_when_card_row_is_absent(self):
        with transaction.atomic(), self.assertRaises(CardNotFound):
            card_services.lock_card_for_annotation_write(999_999_999)

    def test_guard_denies_archived_and_passes_active_in_service(self):
        self.archive()
        with transaction.atomic(), self.assertRaises(CardNotFound):
            card_services.lock_card_for_annotation_write(self.card.pk)
        with transaction.atomic():
            self.assertEqual(card_services.lock_card_for_annotation_write(self.live.pk).pk, self.live.pk)

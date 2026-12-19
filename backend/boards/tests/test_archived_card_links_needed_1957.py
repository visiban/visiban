"""ADR-0022 option C (#1957), second half: an archived card cannot be linked to
a parent, have its Needed changed, or gain / edit a card link ("reference");
removing a parent link, a child link or a card link still works.

Also pins that the guard reads ``archived_at`` under the lock rather than from
the handler's earlier lookup (an archive that commits in between is refused),
and drives the relation view's locked-rows branch without PostgreSQL.
"""
from unittest.mock import MagicMock, patch

from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardParentLink, CardReference, CardRelation, Column, Swimlane,
)
from boards.services import card_links, cards as card_services

SHEET = "https://docs.google.com/spreadsheets/d/abc/edit"
Role = BoardMembership.Role


class _Fixture(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user(username="l1957-owner", password="pw")
        self.maya = User.objects.create_user(username="l1957-maya", password="pw")
        self.boss = User.objects.create_user(username="l1957-boss", password="pw")
        self.collab = User.objects.create_user(username="l1957-collab", password="pw")
        self.pboard = Board.objects.create(name="P", owner=self.owner, cards_can_have_children=True)
        self.cboard = Board.objects.create(name="C", owner=self.owner)
        for board in (self.pboard, self.cboard):
            BoardMembership.objects.create(board=board, user=self.maya, role=Role.MEMBER)
            BoardMembership.objects.create(board=board, user=self.boss, role=Role.ADMIN)
        BoardMembership.objects.create(board=self.cboard, user=self.collab, role=Role.COLLABORATOR)
        pcol = Column.objects.create(board=self.pboard, name="Lead", position=0)
        self.later = Column.objects.create(board=self.pboard, name="Won", position=1)
        plane = Swimlane.objects.create(board=self.pboard, name="G", position=0)
        ccol = Column.objects.create(board=self.cboard, name="To do", position=0)
        clane = Swimlane.objects.create(board=self.cboard, name="T", position=0)
        self.parent = Card.objects.create(board=self.pboard, column=pcol, swimlane=plane, title="Parent")
        self.child = Card.objects.create(board=self.cboard, column=ccol, swimlane=clane, title="Child")
        self.live = Card.objects.create(board=self.cboard, column=ccol, swimlane=clane, title="Live", position=1)
        self.client = APIClient()
        self.client.force_authenticate(self.maya)

    def roles(self, *names):
        """(name, user) pairs; each ADR 0022 write is checked for every role that may make it."""
        users = {"admin": self.boss, "member": self.maya, "collaborator": self.collab}
        return [(n, users[n]) for n in names]

    def url(self, card, tail):
        return f"/api/v1/boards/{card.board_id}/cards/{card.pk}/{tail}"

    def archive(self, card=None):
        Card.objects.filter(pk=(card or self.child).pk).update(archived_at=timezone.now())


class ArchivedParentLinkTests(_Fixture):
    def link(self, card=None):
        return self.client.post(self.url(card or self.child, "parent/"), {"parent_id": self.parent.pk}, format="json")

    def test_link_archived_child_404(self):
        self.archive()
        for role, user in self.roles("admin", "member"):
            with self.subTest(role=role):
                self.client.force_authenticate(user)
                self.assertEqual(self.link().status_code, 404)
                self.assertFalse(CardParentLink.objects.exists())

    def test_active_child_links_unchanged(self):
        self.archive()  # a different card
        self.assertEqual(self.link(self.live).status_code, 201)

    def test_remove_parent_link_still_allowed(self):
        CardParentLink.objects.create(parent=self.parent, child=self.child)
        self.archive()
        self.assertEqual(self.client.delete(self.url(self.child, "parent/")).status_code, 204)
        self.assertFalse(CardParentLink.objects.exists())

    def test_guard_reads_archived_at_under_the_lock(self):
        real = card_links._lock_endpoints
        pk = self.child.pk

        def racing(*args, **kwargs):
            Card.objects.filter(pk=pk).update(archived_at=timezone.now())
            return real(*args, **kwargs)

        with patch("boards.services.card_links._lock_endpoints", side_effect=racing):
            resp = self.link()
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(CardParentLink.objects.exists())


class ArchivedNeededTests(_Fixture):
    def setUp(self):
        super().setUp()
        CardParentLink.objects.create(parent=self.parent, child=self.child)

    def needed(self, value, card=None):
        return self.client.post(
            self.url(card or self.child, "needed/"), {"needed_at_column": value}, format="json",
        )

    def test_set_needed_on_archived_card_404(self):
        self.archive()
        for role, user in self.roles("admin", "member"):
            with self.subTest(role=role):
                self.client.force_authenticate(user)
                self.assertEqual(self.needed(self.later.pk).status_code, 404)
                self.assertEqual(self.needed(None).status_code, 404)
                self.assertIsNone(CardParentLink.objects.get(child=self.child).needed_at_column_id)

    def test_active_card_needed_unchanged(self):
        r = self.needed(self.later.pk)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["needed_at_column"], self.later.pk)

    def test_removals_still_allowed_on_archived_child(self):
        self.archive()
        self.assertEqual(self.client.delete(self.url(self.child, "parent/")).status_code, 204)

    def test_parent_side_unlink_still_allowed_when_child_archived(self):
        self.archive()
        resp = self.client.delete(self.url(self.parent, f"children/{self.child.pk}/"))
        self.assertEqual(resp.status_code, 204, resp.content)

    def test_guard_reads_archived_at_under_the_lock(self):
        real = card_services.lock_card_row
        pk = self.child.pk

        def racing(card_id):
            Card.objects.filter(pk=pk).update(archived_at=timezone.now())
            return real(card_id)

        with patch("boards.services.cards.lock_card_row", side_effect=racing):
            resp = self.needed(self.later.pk)
        self.assertEqual(resp.status_code, 404)
        self.assertIsNone(CardParentLink.objects.get(child=self.child).needed_at_column_id)


class ArchivedReferenceTests(_Fixture):
    def setUp(self):
        super().setUp()
        self.base = self.url(self.child, "references/")

    def test_create_and_edit_404_delete_allowed(self):
        self.archive()
        for role, user in self.roles("admin", "member", "collaborator"):
            with self.subTest(role=role):
                self.client.force_authenticate(user)
                ref = CardReference.objects.create(card=self.child, url=SHEET, title="old", created_by=user, position=0)
                resp = self.client.post(self.base, {"url": SHEET, "title": "new"}, format="json")
                self.assertEqual(resp.status_code, 404)
                resp = self.client.patch(f"{self.base}{ref.pk}/", {"title": "edit"}, format="json")
                self.assertEqual(resp.status_code, 404)
                ref.refresh_from_db()
                self.assertEqual(ref.title, "old")
                self.assertEqual(CardReference.objects.filter(card=self.child).count(), 1)
                self.assertEqual(self.client.delete(f"{self.base}{ref.pk}/").status_code, 204)

    def test_active_card_references_unchanged(self):
        self.archive()  # a different card
        base = self.url(self.live, "references/")
        resp = self.client.post(base, {"url": SHEET, "title": "t"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        resp = self.client.patch(f"{base}{resp.data['id']}/", {"title": "t2"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)

    def test_guard_reads_archived_at_under_the_lock(self):
        real = card_services.lock_card_for_write
        pk = self.child.pk

        def racing(card_id):
            Card.objects.filter(pk=pk).update(archived_at=timezone.now())
            return real(card_id)

        with patch("boards.services.cards.lock_card_for_write", side_effect=racing):
            resp = self.client.post(self.base, {"url": SHEET, "title": "new"}, format="json")
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(CardReference.objects.exists())


class ArchivedCommentLockRaceTests(_Fixture):
    def test_comment_create_guard_reads_archived_at_under_the_lock(self):
        real = card_services.lock_card_for_write
        pk = self.child.pk

        def racing(card_id):
            Card.objects.filter(pk=pk).update(archived_at=timezone.now())
            return real(card_id)

        with patch("boards.services.cards.lock_card_for_write", side_effect=racing):
            resp = self.client.post(self.url(self.child, "comments/"), {"body": "hi"}, format="json")
        self.assertEqual(resp.status_code, 404)
        self.assertEqual(self.child.comments.count(), 0)


class RelationLockedRowsBranchTests(_Fixture):
    """The ``locked_rows`` branch of the relation view only runs where the
    backend has row locks; here the capability flag is forced on (SQLite
    ignores the ``FOR UPDATE`` clause itself) so the branch is covered."""

    def post(self, card):
        fake = MagicMock()
        fake.features.has_select_for_update = True
        with patch("boards.views.cards.connection", fake):
            return self.client.post(
                self.url(card, "relations/"), {"to_card": self.other.pk, "direction": "blocks"}, format="json",
            )

    def setUp(self):
        super().setUp()
        self.other = self.live

    def test_archived_row_under_lock_404(self):
        self.archive()
        self.assertEqual(self.post(self.child).status_code, 404)
        self.assertFalse(CardRelation.objects.exists())

    def test_missing_row_404(self):
        # A card deleted after the lookup: the locked read no longer has it.
        real_filter = Card.objects.filter

        with patch("boards.views.cards.Card.objects") as mgr:
            mgr.select_for_update.return_value.filter.return_value.order_by.return_value.values_list.return_value = []
            mgr.filter = real_filter
            mgr.select_related = Card.objects.select_related
            mgr.all = Card.objects.all
            mgr.get = Card.objects.get
            resp = self.post(self.child)
        self.assertEqual(resp.status_code, 404)

    def test_active_row_under_lock_creates(self):
        resp = self.post(self.child)
        self.assertEqual(resp.status_code, 201, getattr(resp, "data", None))
        self.assertEqual(CardRelation.objects.count(), 1)

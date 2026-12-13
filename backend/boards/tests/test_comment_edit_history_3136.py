"""Editing your own comment (#3136) and the new history rows (#3137).

* ``CommentEditTests`` — PATCH on a comment: author only, the posting role
  rule, ``edited_at``, the ``comment_edited`` row, the broadcast, and
  notifications for newly mentioned users only.
* ``CommentDeleteHistoryTests`` — ``comment_deleted`` stores no body.
* ``RelationHistoryTests`` — ``relation_added`` / ``relation_removed`` on
  both cards, told from each card's side.
* ``TimelineGroupTests`` — the History filter groups carry the new types.
* ``ExportImportTests`` — ``edited_at`` and the relation ``item_text`` survive
  a JSON round trip.
"""

import io
import json
from unittest.mock import patch

from django.core.cache import cache
from rest_framework.test import APIClient

from django.test import TestCase

from boards.models import (
    Board, BoardMembership, CardActivity, CardComment, CardRelation, Notification,
)
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane, _make_user,
)

ET = CardActivity.EventType
# Not a pure digit string (#2866): it must never match an id or timestamp.
SECRET_BODY = "secret-words-3136 x7319.58"


class _Base(TestCase):
    def setUp(self):
        self.owner = _make_user("c3136_owner")
        self.board = _make_board(self.owner)
        self.col = _make_column(self.board)
        self.lane = _make_swimlane(self.board)
        self.card = _make_card(self.col, self.lane, title="Card A")
        self.author = _make_user("c3136_author")
        _make_membership(self.board, self.author, "member")
        self.client = APIClient()
        self.client.force_authenticate(self.author)
        patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = patcher.start()
        self.addCleanup(patcher.stop)

    def _url(self, comment, card=None):
        card = card or self.card
        return f"/api/v1/boards/{card.board_id}/cards/{card.id}/comments/{comment.id}/"

    def _comment(self, body="Hello wrold", author=None):
        return CardComment.objects.create(card=self.card, author=author or self.author, body=body)

    def _rows(self, event_type, card=None):
        return list(CardActivity.objects.filter(card=card or self.card, event_type=event_type))


class CommentEditTests(_Base):
    def test_author_edits_body_sets_edited_at_and_records_history(self):
        comment = self._comment()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.patch(self._url(comment), {"body": "Hello world"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.data["body"], "Hello world")
        self.assertIsNotNone(resp.data["edited_at"])
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Hello world")
        self.assertIsNotNone(comment.edited_at)
        rows = self._rows(ET.COMMENT_EDITED)
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0].actor, rows[0].from_value, rows[0].to_value), (self.author, "", ""))
        events = [c.args[1] for c in self.broadcast.call_args_list]
        self.assertIn("card.updated", events)

    def test_new_comment_reads_as_never_edited(self):
        resp = self.client.post(
            f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/", {"body": "Hi"}, format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertIsNone(resp.data["edited_at"])

    def test_unchanged_body_is_a_no_op(self):
        comment = self._comment()
        resp = self.client.patch(self._url(comment), {"body": comment.body}, format="json")
        self.assertEqual(resp.status_code, 200)
        comment.refresh_from_db()
        self.assertIsNone(comment.edited_at)
        self.assertEqual(self._rows(ET.COMMENT_EDITED), [])

    def test_blank_or_missing_body_is_400(self):
        comment = self._comment()
        for payload in ({"body": ""}, {}):
            resp = self.client.patch(self._url(comment), payload, format="json")
            self.assertEqual(resp.status_code, 400, payload)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Hello wrold")

    def test_other_member_cannot_edit(self):
        comment = self._comment()
        other = _make_user("c3136_other")
        _make_membership(self.board, other, "member")
        self.client.force_authenticate(other)
        resp = self.client.patch(self._url(comment), {"body": "Hijacked"}, format="json")
        self.assertEqual(resp.status_code, 403)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Hello wrold")
        self.assertEqual(self._rows(ET.COMMENT_EDITED), [])

    def test_moderator_and_admin_cannot_edit_someone_elses_comment(self):
        comment = self._comment()
        mod = _make_user("c3136_mod")
        membership = _make_membership(self.board, mod, "member")
        membership.is_moderator = True
        membership.save(update_fields=["is_moderator"])
        for user in (mod, self.owner):
            self.client.force_authenticate(user)
            resp = self.client.patch(self._url(comment), {"body": "Reworded"}, format="json")
            self.assertEqual(resp.status_code, 403, user.username)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Hello wrold")

    def test_collaborator_may_edit_own_viewer_may_not(self):
        comment = self._comment()
        membership = BoardMembership.objects.get(board=self.board, user=self.author)
        membership.role = BoardMembership.Role.COLLABORATOR
        membership.save(update_fields=["role"])
        resp = self.client.patch(self._url(comment), {"body": "Collab fix"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        membership.role = BoardMembership.Role.VIEWER
        membership.save(update_fields=["role"])
        resp = self.client.patch(self._url(comment), {"body": "Viewer fix"}, format="json")
        self.assertEqual(resp.status_code, 403)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Collab fix")

    def test_comment_without_author_is_editable_by_nobody(self):
        """Absent input (#1075): a deleted author's comment denies, never matches."""
        comment = self._comment()
        CardComment.objects.filter(pk=comment.pk).update(author=None)
        for user in (self.author, self.owner):
            self.client.force_authenticate(user)
            resp = self.client.patch(self._url(comment), {"body": "Claimed"}, format="json")
            self.assertEqual(resp.status_code, 403, user.username)

    def test_non_member_and_wrong_card_are_refused(self):
        comment = self._comment()
        stranger = _make_user("c3136_stranger")
        self.client.force_authenticate(stranger)
        resp = self.client.patch(self._url(comment), {"body": "x"}, format="json")
        # 404, never 403: a non-member learns nothing about the board.
        self.assertEqual(resp.status_code, 404)
        # The author, through a different card on the same board: 404 (IDOR).
        self.client.force_authenticate(self.author)
        other_card = _make_card(self.col, self.lane, title="Card B", position=1)
        resp = self.client.patch(self._url(comment, card=other_card), {"body": "x"}, format="json")
        self.assertEqual(resp.status_code, 404)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Hello wrold")

    def test_only_newly_mentioned_users_are_notified(self):
        bob = _make_user("c3136_bob")
        carol = _make_user("c3136_carol")
        outsider = _make_user("c3136_outsider")
        for u in (bob, carol):
            _make_membership(self.board, u, "member")
        # The card's creator watches it; an edit must not re-notify watchers.
        comment = self._comment(body="Ping @c3136_bob")
        before = Notification.objects.count()
        resp = self.client.patch(
            self._url(comment),
            {"body": "Ping @c3136_bob and @c3136_carol and @c3136_outsider and @c3136_author"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        new = list(Notification.objects.order_by("pk")[before:])
        self.assertEqual([(n.recipient, n.action_type) for n in new], [(carol, Notification.ActionType.MENTIONED)])
        self.assertEqual(new[0].mention_source, Notification.MentionSource.COMMENT)
        self.assertNotIn(outsider, [n.recipient for n in new])

    def test_get_lists_edited_at(self):
        comment = self._comment()
        self.client.patch(self._url(comment), {"body": "Fixed"}, format="json")
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/comments/")
        self.assertEqual(resp.status_code, 200)
        self.assertIsNotNone(resp.data[0]["edited_at"])


class CommentDeleteHistoryTests(_Base):
    def test_delete_records_a_row_without_the_body(self):
        comment = self._comment(body=SECRET_BODY)
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.delete(self._url(comment))
        self.assertEqual(resp.status_code, 204)
        rows = self._rows(ET.COMMENT_DELETED)
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual((row.actor, row.from_value, row.to_value, row.item_text), (self.author, "", "", None))
        timeline = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/timeline/")
        self.assertNotIn(SECRET_BODY, timeline.content.decode())

    def test_refused_delete_records_nothing(self):
        comment = self._comment()
        other = _make_user("c3136_other2")
        _make_membership(self.board, other, "member")
        self.client.force_authenticate(other)
        self.assertEqual(self.client.delete(self._url(comment)).status_code, 403)
        self.assertEqual(self._rows(ET.COMMENT_DELETED), [])


class RelationHistoryTests(_Base):
    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.owner)
        self.card_b = _make_card(self.col, self.lane, title="Card B", position=1)

    def _rel_url(self, card, pk=None):
        base = f"/api/v1/boards/{self.board.id}/cards/{card.id}/relations/"
        return base if pk is None else f"{base}{pk}/"

    def _sides(self, event_type):
        return sorted(
            (r.card.title, r.from_value, r.to_value, r.item_text, r.actor.username)
            for r in CardActivity.objects.filter(event_type=event_type).select_related("card", "actor")
        )

    def test_blocks_added_and_removed_on_both_cards(self):
        resp = self.client.post(self._rel_url(self.card), {"to_card": self.card_b.id, "direction": "blocks"},
                                format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(self._sides(ET.RELATION_ADDED), [
            ("Card A", "", "blocks", "Card B", "c3136_owner"),
            ("Card B", "", "blocked_by", "Card A", "c3136_owner"),
        ])
        # Removed from the other end; the rows still read from each card's side.
        resp = self.client.delete(self._rel_url(self.card_b, resp.data["id"]))
        self.assertEqual(resp.status_code, 204)
        self.assertEqual(self._sides(ET.RELATION_REMOVED), [
            ("Card A", "blocks", "", "Card B", "c3136_owner"),
            ("Card B", "blocked_by", "", "Card A", "c3136_owner"),
        ])

    def test_blocked_by_request_is_stored_from_the_blockers_side(self):
        resp = self.client.post(self._rel_url(self.card), {"to_card": self.card_b.id, "direction": "blocked_by"},
                                format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(self._sides(ET.RELATION_ADDED), [
            ("Card A", "", "blocked_by", "Card B", "c3136_owner"),
            ("Card B", "", "blocks", "Card A", "c3136_owner"),
        ])

    def test_relates_to_reads_the_same_from_both_ends(self):
        resp = self.client.post(self._rel_url(self.card_b), {"to_card": self.card.id, "direction": "relates_to"},
                                format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual([s[2] for s in self._sides(ET.RELATION_ADDED)], ["relates_to", "relates_to"])

    def test_collaborator_cannot_relate_and_writes_no_history(self):
        collab = _make_user("c3136_collab")
        _make_membership(self.board, collab, "collaborator")
        rel = CardRelation.objects.create(from_card=self.card, to_card=self.card_b, relation_type="blocks")
        self.client.force_authenticate(collab)
        resp = self.client.post(self._rel_url(self.card), {"to_card": self.card_b.id, "direction": "relates_to"},
                                format="json")
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(self.client.delete(self._rel_url(self.card, rel.pk)).status_code, 403)
        self.assertEqual(self._sides(ET.RELATION_ADDED) + self._sides(ET.RELATION_REMOVED), [])

    def test_refused_relation_writes_no_history(self):
        CardRelation.objects.create(from_card=self.card, to_card=self.card_b, relation_type="blocks")
        resp = self.client.post(self._rel_url(self.card), {"to_card": self.card_b.id, "direction": "blocks"},
                                format="json")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(self._sides(ET.RELATION_ADDED), [])


class TimelineGroupTests(_Base):
    def test_new_types_are_in_their_groups(self):
        for et in (ET.COMMENT_EDITED, ET.COMMENT_DELETED, ET.RELATION_ADDED, ET.RELATION_REMOVED):
            CardActivity.objects.create(card=self.card, event_type=et, actor=self.author,
                                        item_text="Card B" if "relation" in et else None,
                                        to_value="blocks" if et == ET.RELATION_ADDED else "")
        url = f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/timeline/"

        def types(group):
            resp = self.client.get(url, {"event_types": group})
            self.assertEqual(resp.status_code, 200, resp.content)
            return {r["event_type"] for r in resp.data["results"]}

        self.assertEqual(types("comment"), {"comment_edited", "comment_deleted"})
        self.assertEqual(types("system"), {"relation_added", "relation_removed"})
        resp = self.client.get(url, {"event_types": "system"})
        added = next(r for r in resp.data["results"] if r["event_type"] == "relation_added")
        self.assertEqual(added["data"]["item_text"], "Card B")


class ExportImportTests(_Base):
    def test_round_trip_keeps_edited_at_and_relation_item_text(self):
        self.client.force_authenticate(self.owner)
        comment = self._comment()
        self.client.force_authenticate(self.author)
        self.client.patch(self._url(comment), {"body": "Fixed"}, format="json")
        self.client.force_authenticate(self.owner)
        card_b = _make_card(self.col, self.lane, title="Card B", position=1)
        self.client.post(f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/relations/",
                         {"to_card": card_b.id, "direction": "blocks"}, format="json")
        cache.clear()
        exported = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        card = next(c for c in exported["cards"] if c["title"] == "Card A")
        self.assertIsNotNone(card["comments"][0]["edited_at"])
        self.assertIn(("relation_added", "blocks", "Card B"),
                      [(a["event_type"], a["to_value"], a.get("item_text")) for a in card["activities"]])
        cache.clear()
        upload = io.BytesIO(json.dumps(exported).encode())
        upload.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.content)
        imported = Board.objects.get(pk=resp.data["id"])
        self.assertIsNotNone(CardComment.objects.get(card__board=imported, card__title="Card A").edited_at)
        row = CardActivity.objects.get(card__board=imported, card__title="Card A", event_type=ET.RELATION_ADDED)
        self.assertEqual((row.to_value, row.item_text), ("blocks", "Card B"))

    def test_malformed_edited_at_is_a_400(self):
        cache.clear()
        self.client.force_authenticate(self.owner)
        exported = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        exported["cards"][0]["comments"] = [{"author": "x", "body": "b", "edited_at": "not-a-date"}]
        cache.clear()
        upload = io.BytesIO(json.dumps(exported).encode())
        upload.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn("edited_at", resp.content.decode())


class RelationCascadeHistoryTests(_Base):
    """A card removed with its relations still tells the card left behind (#3137)."""

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.owner)
        self.col2 = _make_column(self.board, name="Col 2", order=1)
        self.b1 = _make_card(self.col2, self.lane, title="Gone one", position=0)
        self.b2 = _make_card(self.col2, self.lane, title="Gone two", position=1)
        self.keep = _make_card(self.col, self.lane, title="Keeper", position=1)

    def _removed(self, card):
        return sorted(
            (r.from_value, r.to_value, r.item_text, r.actor.username)
            for r in CardActivity.objects.filter(card=card, event_type=ET.RELATION_REMOVED).select_related("actor")
        )

    def test_single_card_delete_writes_the_survivors_row(self):
        CardRelation.objects.create(from_card=self.card, to_card=self.b1, relation_type="blocks")
        CardRelation.objects.create(from_card=self.b1, to_card=self.keep, relation_type="relates_to")
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.delete(f"/api/v1/boards/{self.board.id}/cards/{self.b1.id}/")
        self.assertEqual(resp.status_code, 204, resp.content)
        # Card A was blocked-by-nothing: it blocked the deleted card, so it reads "blocks".
        self.assertEqual(self._removed(self.card), [("blocks", "", "Gone one", "c3136_owner")])
        self.assertEqual(self._removed(self.keep), [("relates_to", "", "Gone one", "c3136_owner")])

    def test_blocked_by_survivor_reads_from_its_own_side(self):
        CardRelation.objects.create(from_card=self.b1, to_card=self.card, relation_type="blocks")
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f"/api/v1/boards/{self.board.id}/cards/{self.b1.id}/")
        self.assertEqual(self._removed(self.card), [("blocked_by", "", "Gone one", "c3136_owner")])

    def test_column_delete_writes_one_row_per_surviving_end_and_skips_doomed_pairs(self):
        CardRelation.objects.create(from_card=self.card, to_card=self.b1, relation_type="blocks")
        CardRelation.objects.create(from_card=self.b2, to_card=self.card, relation_type="blocks")
        CardRelation.objects.create(from_card=self.b1, to_card=self.keep, relation_type="relates_to")
        CardRelation.objects.create(from_card=self.b1, to_card=self.b2, relation_type="blocks")
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.delete(f"/api/v1/boards/{self.board.id}/columns/{self.col2.id}/")
        self.assertEqual(resp.status_code, 204, resp.content)
        self.assertEqual(
            self._removed(self.card),
            [("blocked_by", "", "Gone two", "c3136_owner"), ("blocks", "", "Gone one", "c3136_owner")],
        )
        self.assertEqual(self._removed(self.keep), [("relates_to", "", "Gone one", "c3136_owner")])
        # The relation between the two removed cards leaves nothing to read it.
        self.assertEqual(CardActivity.objects.filter(event_type=ET.RELATION_REMOVED).count(), 3)

    def test_a_column_with_many_relations_tells_each_survivor_once(self):
        for i in range(6):
            other = _make_card(self.col2, self.lane, title=f"Gone {i}", position=10 + i)
            CardRelation.objects.create(from_card=self.card, to_card=other, relation_type="blocks")
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f"/api/v1/boards/{self.board.id}/columns/{self.col2.id}/")
        self.assertEqual(
            CardActivity.objects.filter(card=self.card, event_type=ET.RELATION_REMOVED).count(), 6
        )


class CommentAndRelationRaceTests(_Base):
    """State changing between the pre-lock check and the locked re-read (#3136, #3137)."""

    def _hook_lock(self, action):
        """Run ``action`` once, just before the card lock is taken."""
        from boards.services import cards as card_services

        real = card_services.lock_card_for_write
        fired = []

        def wrapper(card_id):
            if not fired:
                fired.append(1)
                action()
            return real(card_id)

        return patch.object(card_services, "lock_card_for_write", side_effect=wrapper)

    def test_author_removed_before_the_lock_is_refused_not_edited(self):
        comment = self._comment()
        with self._hook_lock(lambda: CardComment.objects.filter(pk=comment.pk).update(author=None)):
            resp = self.client.patch(self._url(comment), {"body": "new words"}, format="json")
        self.assertEqual(resp.status_code, 403, resp.content)
        comment.refresh_from_db()
        self.assertEqual(comment.body, "Hello wrold")
        self.assertIsNone(comment.edited_at)
        self.assertEqual(self._rows(ET.COMMENT_EDITED), [])

    def test_author_reassigned_before_the_lock_is_refused(self):
        comment = self._comment()
        with self._hook_lock(lambda: CardComment.objects.filter(pk=comment.pk).update(author=self.owner)):
            resp = self.client.patch(self._url(comment), {"body": "new words"}, format="json")
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertEqual(self._rows(ET.COMMENT_EDITED), [])

    def test_edit_racing_a_delete_answers_404_and_writes_nothing(self):
        comment = self._comment()
        with self._hook_lock(lambda: CardComment.objects.filter(pk=comment.pk).delete()):
            resp = self.client.patch(self._url(comment), {"body": "new words"}, format="json")
        self.assertEqual(resp.status_code, 404, resp.content)
        self.assertEqual(self._rows(ET.COMMENT_EDITED), [])

    def test_second_relation_delete_is_404_with_no_second_pair_or_broadcast(self):
        from django.db.models.query import QuerySet

        card_b = _make_card(self.col, self.lane, title="Card B", position=1)
        self.client.force_authenticate(self.owner)
        relation = CardRelation.objects.create(from_card=self.card, to_card=card_b, relation_type="blocks")
        url = f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/relations/{relation.id}/"
        real = QuerySet.select_for_update
        fired = []

        def racing(qs, *args, **kwargs):
            # The rival delete commits after this request found the row.
            if not fired:
                fired.append(1)
                CardRelation.objects.filter(pk=relation.pk).delete()
            return real(qs, *args, **kwargs)

        self.broadcast.reset_mock()
        with patch.object(QuerySet, "select_for_update", autospec=True, side_effect=racing):
            with self.captureOnCommitCallbacks(execute=True):
                resp = self.client.delete(url)
        self.assertEqual(resp.status_code, 404, resp.content)
        self.assertEqual(CardActivity.objects.filter(event_type=ET.RELATION_REMOVED).count(), 0)
        self.broadcast.assert_not_called()


class EditedBeforeCreatedImportTests(_Base):
    def test_edited_at_earlier_than_created_at_is_a_400(self):
        cache.clear()
        self.client.force_authenticate(self.owner)
        exported = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        exported["cards"][0]["comments"] = [{
            "author": "x", "body": "b",
            "created_at": "2026-01-02T09:00:00+00:00", "edited_at": "2026-01-02T08:00:00+00:00",
        }]
        cache.clear()
        upload = io.BytesIO(json.dumps(exported).encode())
        upload.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertIn("edited_at", resp.content.decode())

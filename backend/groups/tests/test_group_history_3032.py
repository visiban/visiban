"""Group History and the undo window for moves (#3032)."""
import datetime
import io
import json
import threading
from unittest import skipUnless
from unittest.mock import patch

from django.db import connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Card, CardActivity, Notification
from boards.services.errors import NotPermitted
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.tests.test_reassignment_3033 import _board, _card
from groups.models import Group, GroupHistoryEntry, GroupHistoryEvent, GroupMembership, GroupMoveUnassignment
from groups import hooks
from groups.moves import SYSTEM, reparent_group
from groups.serializers import GroupHistoryEntrySerializer
from groups.services import set_member_role

ADMIN = GroupMembership.Role.ADMIN
MEMBER = GroupMembership.Role.MEMBER


def _client(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


class _Tree:
    """Root -> {Platform, Backend}; Team under Platform. ``mover`` admins Root."""

    def build(self):
        self.mover = User.objects.create_user(username="mover", password="pw")
        self.other_admin = User.objects.create_user(username="other_admin", password="pw")
        self.member = User.objects.create_user(username="plain_member", password="pw")
        self.root = Group.objects.create(name="Root", owner=self.mover)
        GroupMembership.objects.create(group=self.root, user=self.mover, role=ADMIN)
        GroupMembership.objects.create(group=self.root, user=self.other_admin, role=ADMIN)
        self.platform = Group.objects.create(name="Platform", owner=self.mover, parent=self.root)
        self.backend = Group.objects.create(name="Backend", owner=self.mover, parent=self.root)
        self.team = Group.objects.create(name="Team", owner=self.mover, parent=self.platform)
        GroupMembership.objects.create(group=self.team, user=self.member, role=MEMBER)

    def move(self, group, parent, user=None):
        return _client(user or self.mover).patch(
            f"/api/v1/groups/{group.pk}/", {"parent": parent.pk if parent else None}, format="json",
        )

    def undo(self, entry, user=None):
        return _client(user or self.mover).post(f"/api/v1/groups/{entry.group_id}/history/{entry.pk}/undo/")


class HistoryWriteTests(_Tree, TestCase):
    def setUp(self):
        self.build()

    def test_move_writes_one_row_in_the_move_transaction(self):
        Group.objects.create(name="Sub", owner=self.mover, parent=self.team)
        _board("B1", self.mover, group=self.team)
        r = self.move(self.team, self.backend)
        self.assertEqual(r.status_code, 200, r.content)
        entry = GroupHistoryEntry.objects.get()
        self.assertEqual(entry.event, GroupHistoryEvent.MOVED)
        self.assertEqual((entry.group_id, entry.from_parent_id, entry.to_parent_id),
                         (self.team.pk, self.platform.pk, self.backend.pk))
        self.assertEqual((entry.actor_id, entry.source), (self.mover.pk, "api"))
        self.assertEqual((entry.groups_moved, entry.boards_moved), (2, 1))
        self.assertIsNone(entry.access_lost)

    def test_refused_move_writes_nothing(self):
        r = self.move(self.team, self.team)
        self.assertEqual(r.status_code, 400)
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_same_parent_writes_nothing(self):
        reparent_group(self.team, self.platform, actor=self.mover, source="api")
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_system_move_has_no_actor(self):
        reparent_group(self.team, None, actor=SYSTEM, source="system")
        entry = GroupHistoryEntry.objects.get()
        self.assertIsNone(entry.actor_id)
        self.assertIsNone(entry.to_parent_id)

    def test_role_change_writes_a_row(self):
        m = GroupMembership.objects.get(group=self.team, user=self.member)
        set_member_role(m, ADMIN, actor=self.mover, source="api")
        entry = GroupHistoryEntry.objects.get()
        self.assertEqual(entry.event, GroupHistoryEvent.ROLE_CHANGED)
        self.assertEqual((entry.subject_user_id, entry.from_role, entry.to_role), (self.member.pk, MEMBER, ADMIN))

    def test_unchanged_role_writes_nothing(self):
        m = GroupMembership.objects.get(group=self.team, user=self.member)
        set_member_role(m, MEMBER, actor=self.mover, source="api")
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_rows_are_deleted_with_the_group(self):
        res = self.move(self.team, self.backend)
        self.assertEqual(res.status_code, 200)
        self.team.delete()
        self.assertFalse(GroupHistoryEntry.objects.exists())


class HistoryReadTests(_Tree, TestCase):
    def setUp(self):
        self.build()
        res = self.move(self.team, self.backend)
        self.assertEqual(res.status_code, 200)

    def test_admin_lists_rows_newest_first(self):
        m = GroupMembership.objects.get(group=self.team, user=self.member)
        set_member_role(m, ADMIN, actor=self.mover, source="api")
        r = _client(self.mover).get(f"/api/v1/groups/{self.team.pk}/history/")
        self.assertEqual(r.status_code, 200, r.content)
        events = [row["event"] for row in r.data["results"]]
        self.assertEqual(events, ["group.role_changed", "group.moved"])
        self.assertFalse(r.data["has_more"])
        moved = r.data["results"][1]
        self.assertEqual(moved["from_parent"], {"id": self.platform.pk, "name": "Platform", "visible": True})
        self.assertEqual(moved["actor"]["username"], "mover")
        self.assertIsNotNone(moved["undo_deadline"])

    def test_old_and_new_parent_both_list_the_move(self):
        for parent in (self.platform, self.backend):
            r = _client(self.mover).get(f"/api/v1/groups/{parent.pk}/history/")
            self.assertEqual([row["group"]["id"] for row in r.data["results"]], [self.team.pk])

    def test_member_who_is_not_admin_is_refused(self):
        r = _client(self.member).get(f"/api/v1/groups/{self.team.pk}/history/")
        self.assertEqual(r.status_code, 403)

    def test_anonymous_is_refused(self):
        r = APIClient().get(f"/api/v1/groups/{self.team.pk}/history/")
        self.assertIn(r.status_code, (401, 403))

    def test_parent_the_viewer_cannot_see_is_not_named(self):
        # A Backend-only admin sees the move in, but not the old parent's name.
        viewer = User.objects.create_user(username="backend_admin", password="pw")
        GroupMembership.objects.create(group=self.backend, user=viewer, role=ADMIN)
        r = _client(viewer).get(f"/api/v1/groups/{self.team.pk}/history/")
        self.assertEqual(r.status_code, 200, r.content)
        row = r.data["results"][0]
        self.assertEqual(row["from_parent"], {"id": None, "name": None, "visible": False})
        self.assertEqual(row["to_parent"]["name"], "Backend")
        self.assertIsNone(row["undo_deadline"])  # not the actor

    def test_absent_context_names_nothing_and_offers_no_undo(self):
        entry = GroupHistoryEntry.objects.get()
        data = GroupHistoryEntrySerializer(entry).data
        self.assertEqual(data["from_parent"], {"id": None, "name": None, "visible": False})
        self.assertEqual(data["group"], {"id": None, "name": None, "visible": False})
        self.assertIsNone(data["undo_deadline"])

    def test_no_undo_is_offered_without_a_viewer_to_check(self):
        self.move(self.team, self.backend)
        entry = GroupHistoryEntry.objects.get()
        data = GroupHistoryEntrySerializer(
            entry, context={"viewer_id": self.mover.pk, "latest_move_ids": {entry.pk}},
        ).data
        self.assertIsNone(data["undo_deadline"])

    def test_undo_is_offered_only_with_the_standing_to_move_back(self):
        self.move(self.team, self.backend)
        entry = GroupHistoryEntry.objects.get()
        GroupMembership.objects.filter(group=self.root, user=self.mover).delete()
        GroupMembership.objects.create(group=self.backend, user=self.mover, role=ADMIN)
        r = _client(self.mover).get(f"/api/v1/groups/{self.team.pk}/history/")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(r.json()["results"][0]["undo_deadline"])
        self.assertEqual(self.undo(entry).status_code, 403)

    def test_no_history_key_in_the_group_detail(self):
        r = _client(self.mover).get(f"/api/v1/groups/{self.team.pk}/")
        self.assertNotIn("history", r.data)


class UndoTests(_Tree, TestCase):
    def setUp(self):
        self.build()
        self.move(self.team, self.backend)
        self.entry = GroupHistoryEntry.objects.get()

    def test_actor_undoes_within_the_window(self):
        r = self.undo(self.entry)
        self.assertEqual(r.status_code, 201, r.content)
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.platform.pk)
        self.entry.refresh_from_db()
        self.assertIsNotNone(self.entry.undone_at)
        undo_row = GroupHistoryEntry.objects.get(undoes=self.entry)
        self.assertEqual((undo_row.from_parent_id, undo_row.to_parent_id), (self.backend.pk, self.platform.pk))
        self.assertEqual(r.data["undoes"], self.entry.pk)

    def test_second_undo_is_refused_used(self):
        self.assertEqual(self.undo(self.entry).status_code, 201)
        r = self.undo(self.entry)
        self.assertEqual((r.status_code, r.data["code"]), (409, "undo_used"))

    def test_other_admin_cannot_undo(self):
        r = self.undo(self.entry, user=self.other_admin)
        self.assertEqual((r.status_code, r.data["code"]), (403, "undo_not_actor"))
        self.entry.refresh_from_db()
        self.assertIsNone(self.entry.undone_at)

    def test_non_admin_cannot_undo(self):
        r = self.undo(self.entry, user=self.member)
        self.assertEqual(r.status_code, 403)

    def test_anonymous_cannot_undo(self):
        r = APIClient().post(f"/api/v1/groups/{self.team.pk}/history/{self.entry.pk}/undo/")
        self.assertIn(r.status_code, (401, 403))
        self.entry.refresh_from_db()
        self.assertIsNone(self.entry.undone_at)

    def test_system_move_cannot_be_undone(self):
        reparent_group(self.team, self.root, actor=SYSTEM, source="system")
        system_entry = GroupHistoryEntry.objects.latest("id")
        r = self.undo(system_entry)
        self.assertEqual((r.status_code, r.data["code"]), (403, "undo_not_actor"))

    def test_undo_when_parent_already_restored_keeps_the_claim(self):
        # A parent changed back without a History row: 409, and nothing consumed.
        Group.objects.filter(pk=self.team.pk).update(parent=self.platform)
        r = self.undo(self.entry)
        self.assertEqual((r.status_code, r.data["code"]), (409, "undo_superseded"))
        self.entry.refresh_from_db()
        self.assertIsNone(self.entry.undone_at)

    def test_expired_window_is_refused(self):
        GroupHistoryEntry.objects.filter(pk=self.entry.pk).update(
            created_at=timezone.now() - datetime.timedelta(seconds=16),
        )
        r = self.undo(self.entry)
        self.assertEqual((r.status_code, r.data["code"]), (409, "undo_expired"))
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.backend.pk)

    def test_inside_the_grace_is_accepted(self):
        GroupHistoryEntry.objects.filter(pk=self.entry.pk).update(
            created_at=timezone.now() - datetime.timedelta(seconds=13),
        )
        self.assertEqual(self.undo(self.entry).status_code, 201)

    def test_superseded_by_a_newer_move(self):
        self.move(self.team, self.root)
        r = self.undo(self.entry)
        self.assertEqual((r.status_code, r.data["code"]), (409, "undo_superseded"))

    def test_authority_is_rechecked_and_a_refusal_rolls_back_the_claim(self):
        # The mover lost admin over the old parent since: undo is a full move.
        GroupMembership.objects.filter(group=self.root, user=self.mover).delete()
        GroupMembership.objects.create(group=self.backend, user=self.mover, role=ADMIN)
        r = self.undo(self.entry)
        # Going back leaves the whole tree, so it needs its top-level group's admins (#3605).
        self.assertEqual(r.status_code, 403)
        self.entry.refresh_from_db()
        self.assertIsNone(self.entry.undone_at)
        self.assertFalse(GroupHistoryEntry.objects.filter(undoes=self.entry).exists())

    def test_unknown_entry_is_404(self):
        r = _client(self.mover).post(f"/api/v1/groups/{self.platform.pk}/history/{self.entry.pk}/undo/")
        self.assertEqual(r.status_code, 404)

    def test_deleted_old_parent_is_refused(self):
        other = Group.objects.create(name="Gone", owner=self.mover, parent=self.root)
        self.move(self.backend, other)  # keep Backend alive; move Team from Gone below
        self.move(self.team, other)
        entry = GroupHistoryEntry.objects.filter(group=self.team).latest("id")
        GroupHistoryEntry.objects.filter(pk=entry.pk).update(from_parent_id=987654)
        r = self.undo(entry)
        self.assertEqual((r.status_code, r.data["code"]), (409, "undo_parent_gone"))

    def test_undo_restores_unassigned_cards_by_compare_and_set(self):
        board = _board("Board", self.mover, group=self.platform)
        restored = _card(board, "restored")
        taken = _card(board, "taken")
        other = User.objects.create_user(username="someone", password="pw")
        GroupMembership.objects.create(group=self.platform, user=self.member, role=MEMBER)
        self.entry.card_assignment = GroupHistoryEntry.CardAssignment.UNASSIGN
        self.entry.save(update_fields=["card_assignment"])
        GroupMoveUnassignment.objects.create(entry=self.entry, card_id=restored.pk, previous_assignee=self.member)
        GroupMoveUnassignment.objects.create(entry=self.entry, card_id=taken.pk, previous_assignee=self.member)
        Card.objects.filter(pk=taken.pk).update(assignee=other)
        version = Card.objects.get(pk=restored.pk).version
        with patch("boards.broadcast.broadcast_board_event") as sent, self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.undo(self.entry).status_code, 201)
        updated = [c for c in sent.call_args_list if c.args[1] == "card.updated"]
        self.assertEqual([c.args[2]["id"] for c in updated], [restored.pk])
        self.assertEqual(Card.objects.get(pk=restored.pk).version, version + 1)
        restored.refresh_from_db()
        taken.refresh_from_db()
        self.assertEqual(restored.assignee_id, self.member.pk)
        self.assertEqual(taken.assignee_id, other.pk)
        self.assertTrue(CardActivity.objects.filter(
            card=restored, event_type=CardActivity.EventType.ASSIGNEE_CHANGE,
        ).exists())

    def test_undo_does_not_restore_an_assignee_who_is_not_assignable(self):
        board = _board("Board", self.mover, group=self.platform)
        card = _card(board, "c")
        outsider = User.objects.create_user(username="outsider", password="pw")
        self.entry.card_assignment = GroupHistoryEntry.CardAssignment.UNASSIGN
        self.entry.save(update_fields=["card_assignment"])
        GroupMoveUnassignment.objects.create(entry=self.entry, card_id=card.pk, previous_assignee=outsider)
        self.assertEqual(self.undo(self.entry).status_code, 201)
        card.refresh_from_db()
        self.assertIsNone(card.assignee_id)


    def _unassigned_by_the_move(self, *titles):
        board = _board("Board", self.mover, group=self.platform)
        GroupMembership.objects.create(group=self.platform, user=self.member, role=MEMBER)
        self.entry.card_assignment = GroupHistoryEntry.CardAssignment.UNASSIGN
        self.entry.save(update_fields=["card_assignment"])
        cards = [_card(board, t) for t in titles]
        for card in cards:
            GroupMoveUnassignment.objects.create(entry=self.entry, card_id=card.pk, previous_assignee=self.member)
        return cards

    def test_undo_skips_a_card_deleted_since_the_move(self):
        # card_id is a plain integer, not a CASCADE FK (it would add a query to
        # every card delete), so the row outlives the card and undo must skip it.
        gone, kept = self._unassigned_by_the_move("gone", "kept")
        gone_pk = gone.pk
        gone.delete()
        self.assertTrue(GroupMoveUnassignment.objects.filter(card_id=gone_pk).exists())
        r = self.undo(self.entry)
        self.assertEqual(r.status_code, 201)
        kept.refresh_from_db()
        self.assertEqual(kept.assignee_id, self.member.pk)
        self.assertFalse(Card.objects.filter(pk=gone_pk).exists())

    def test_undo_does_not_restore_an_archived_card(self):
        (card,) = self._unassigned_by_the_move("archived")
        Card.objects.filter(pk=card.pk).update(archived_at=timezone.now())
        self.assertEqual(self.undo(self.entry).status_code, 201)
        card.refresh_from_db()
        self.assertIsNone(card.assignee_id)

    def test_restore_has_the_side_effects_of_a_manual_reassignment(self):
        """The restore is update_card's assignee write, as the Reassign flow's per-card assign is."""
        (card,) = self._unassigned_by_the_move("restored")
        Card.objects.filter(pk=card.pk).update(updated_at=timezone.now() - datetime.timedelta(days=1))
        before = Card.objects.get(pk=card.pk)
        with patch("boards.services.cards._fire_hooks") as hooks_fired, \
                patch("boards.broadcast.broadcast_board_event") as sent, \
                self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.undo(self.entry).status_code, 201)
        card.refresh_from_db()
        self.assertEqual((card.assignee_id, card.assigned_by_id), (self.member.pk, self.mover.pk))
        self.assertEqual(card.version, before.version + 1)
        self.assertGreater(card.updated_at, before.updated_at)
        activity = CardActivity.objects.get(card=card, event_type=CardActivity.EventType.ASSIGNEE_CHANGE)
        self.assertEqual(
            (activity.from_value, activity.to_value, activity.actor_id),
            ("Unassigned", self.member.username, self.mover.pk),
        )
        # A restore never notifies per card, as the unassignment it undoes did not.
        self.assertFalse(Notification.objects.filter(recipient=self.member, card=card).exists())
        hooks_fired.assert_any_call("card.updated", card.pk, card.board_id, self.mover.pk)
        self.assertEqual(
            [c.args[2]["id"] for c in sent.call_args_list if c.args[1] == "card.updated"], [card.pk],
        )

    def test_cards_affected_counts_only_the_cards_restored(self):
        restored, skipped = self._unassigned_by_the_move("restored", "skipped")
        Card.objects.filter(pk=skipped.pk).update(archived_at=timezone.now())
        r = self.undo(self.entry)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.data["cards_affected"], 1)
        self.assertEqual(GroupHistoryEntry.objects.get(undoes=self.entry).cards_affected, 1)
        restored.refresh_from_db()
        self.assertEqual(restored.assignee_id, self.member.pk)

    def test_undoing_an_undo_does_not_unassign_the_cards_the_first_undo_restored(self):
        (card,) = self._unassigned_by_the_move("kept")
        self.assertEqual(self.undo(self.entry).status_code, 201)
        undo_row = GroupHistoryEntry.objects.get(undoes=self.entry)
        r = self.undo(undo_row)
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIsNone(r.data["cards_affected"])
        card.refresh_from_db()
        self.assertEqual(card.assignee_id, self.member.pk)

    def test_restore_is_skipped_where_the_actor_cannot_assign(self):
        (card,) = self._unassigned_by_the_move("refused")
        with patch("boards.services.cards.update_card", side_effect=NotPermitted("no")):
            self.assertEqual(self.undo(self.entry).status_code, 201)
        card.refresh_from_db()
        self.assertIsNone(card.assignee_id)

    def test_an_undo_can_itself_be_undone_and_is_reauthorized(self):
        """The undo row is the actor's latest move, so it is undoable in turn, with every check re-run."""
        self.assertEqual(self.undo(self.entry).status_code, 201)
        undo_row = GroupHistoryEntry.objects.get(undoes=self.entry)
        r = self.undo(undo_row, user=self.other_admin)
        self.assertEqual((r.status_code, r.data["code"]), (403, "undo_not_actor"))
        r = self.undo(undo_row)
        self.assertEqual(r.status_code, 201, r.content)
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.backend.pk)
        self.assertEqual(GroupHistoryEntry.objects.get(undoes=undo_row).to_parent_id, self.backend.pk)
        # The original move stays consumed: it is no longer the latest, and was used.
        r = self.undo(self.entry)
        self.assertEqual((r.status_code, r.data["code"]), (409, "undo_used"))


class HistoryNotInBoardExportImportTests(_Tree, TestCase):
    """History rows are never exported with a board, and an import ignores any it is handed."""

    HISTORY_KEYS = {"history", "group_history", "undone_at", "undoes", "groups_moved", "boards_moved"}

    def setUp(self):
        self.build()
        self.board = _board("Exported", self.mover, group=self.team)
        self.move(self.team, self.backend)
        self.assertEqual(GroupHistoryEntry.objects.count(), 1)

    def _keys(self, node):
        if isinstance(node, dict):
            for k, v in node.items():
                yield k
                yield from self._keys(v)
        elif isinstance(node, list):
            for v in node:
                yield from self._keys(v)

    def test_board_export_has_no_history_data(self):
        r = _client(self.mover).get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(r.status_code, 200)
        data = json.loads(r.content)
        self.assertEqual(set(self._keys(data)) & self.HISTORY_KEYS, set())

    def test_board_import_ignores_a_supplied_history_key(self):
        data = json.loads(_client(self.mover).get(f"/api/v1/boards/{self.board.pk}/export/?format=json").content)
        entry = GroupHistoryEntry.objects.get()
        data["history"] = [{"id": entry.pk, "event": "moved", "undone_at": None, "undoes": entry.pk}]
        data["group_history"] = data["history"]
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        with patch("boards.broadcast.broadcast_board_event"):
            r = _client(self.mover).post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(list(GroupHistoryEntry.objects.values_list("pk", flat=True)), [entry.pk])
        entry.refresh_from_db()
        self.assertIsNone(entry.undone_at)


@skipUnless(connection.vendor == "postgresql", "interleaving needs separate PostgreSQL connections")
class RestoreLockOrderTests(_Tree, TransactionTestCase):
    """The restore takes each card's row lock (after the group chain) and re-checks under it."""

    def test_restore_waits_on_an_in_flight_card_write_then_compares_and_sets(self):
        from boards.services.cards import lock_board_for_card_write, lock_card_for_write

        self.build()
        self.move(self.team, self.backend)
        entry = GroupHistoryEntry.objects.get()
        board = _board("Board", self.mover, group=self.platform)
        card = _card(board, "contended")
        GroupMembership.objects.create(group=self.platform, user=self.member, role=MEMBER)
        other = User.objects.create_user(username="assigned_meanwhile", password="pw")
        GroupMembership.objects.create(group=self.platform, user=other, role=MEMBER)
        entry.card_assignment = GroupHistoryEntry.CardAssignment.UNASSIGN
        entry.save(update_fields=["card_assignment"])
        GroupMoveUnassignment.objects.create(entry=entry, card_id=card.pk, previous_assignee=self.member)
        holding, release = threading.Event(), threading.Event()
        out = {}

        def card_write():
            # Board FOR SHARE, then the card, as update_card does; assigns
            # someone else and commits only once the undo is queued.
            try:
                with transaction.atomic():
                    lock_board_for_card_write(board.pk)
                    lock_card_for_write(card.pk)
                    Card.objects.filter(pk=card.pk).update(assignee=other)
                    holding.set()
                    release.wait(10)
            finally:
                connections.close_all()

        def undo():
            try:
                out["undo"] = self.undo(entry).status_code
            finally:
                connections.close_all()

        first = threading.Thread(target=card_write, name="in-flight-card-write")
        first.start()
        self.assertTrue(holding.wait(10))
        second = threading.Thread(target=undo, name="undo")
        second.start()
        try:
            assert_blocked_on_lock(self, second, "the restore must wait on the in-flight card write's row lock")
            # The undo already holds the group chain: it moved the group back
            # and is queued on the card, never the other way round.
        finally:
            release.set()
            first.join(10)
            second.join(10)
        self.assertEqual(out, {"undo": 201})
        card.refresh_from_db()
        self.assertEqual(card.assignee_id, other.pk)
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.platform.pk)


@skipUnless(connection.vendor == "postgresql", "interleaving needs separate PostgreSQL connections")
class ConcurrentUndoTests(_Tree, TransactionTestCase):
    """Two simultaneous undos of one move: exactly one succeeds (consume-once)."""

    def test_exactly_one_undo_succeeds(self):
        self.build()
        self.move(self.team, self.backend)
        entry = GroupHistoryEntry.objects.get()
        barrier = threading.Barrier(2)
        codes = []

        def worker():
            try:
                c = _client(self.mover)
                barrier.wait(timeout=10)
                r = c.post(f"/api/v1/groups/{self.team.pk}/history/{entry.pk}/undo/")
                codes.append((r.status_code, r.data.get("code") if r.status_code == 409 else None))
            finally:
                connections.close_all()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        # The loser must be refused by the consume-once claim itself
        # (undo_used). Without the claim it still gets a 409, but as
        # undo_superseded, from the parent already being back.
        self.assertEqual(sorted(codes, key=lambda c: c[0]), [(201, None), (409, "undo_used")])
        self.assertEqual(GroupHistoryEntry.objects.filter(undoes=entry).count(), 1)


@skipUnless(connection.vendor == "postgresql", "interleaving needs separate PostgreSQL connections")
class UndoAgainstConcurrentMoveTests(_Tree, TransactionTestCase):
    """An undo queues on the group chain lock behind an in-flight move, then re-checks under it."""

    def test_undo_waits_for_the_in_flight_move_then_is_superseded(self):
        self.build()
        self.move(self.team, self.backend)
        entry = GroupHistoryEntry.objects.get()
        in_guard, release = threading.Event(), threading.Event()
        out = {}

        def slow_guard(group, new_parent, actor):
            if group.pk == self.team.pk:
                in_guard.set()
                release.wait(10)

        def newer_move():
            try:
                with transaction.atomic():
                    reparent_group(self.team, self.root, actor=self.mover, source="api")
                out["move"] = "moved"
            except Exception as exc:  # noqa: BLE001 - recorded for the assertion
                out["move"] = type(exc).__name__
            finally:
                connections.close_all()

        def undo():
            try:
                out["undo"] = self.undo(entry).json().get("code")
            finally:
                connections.close_all()

        with patch.object(hooks, "GROUP_MOVE_GUARDS", [slow_guard]):
            first = threading.Thread(target=newer_move, name="in-flight-move")
            first.start()
            self.assertTrue(in_guard.wait(10))
            second = threading.Thread(target=undo, name="undo")
            second.start()
            try:
                assert_blocked_on_lock(self, second, "the undo must wait on the in-flight move's chain lock")
            finally:
                release.set()
                first.join(10)
                second.join(10)

        self.assertEqual(out, {"move": "moved", "undo": "undo_superseded"})
        self.assertEqual(GroupHistoryEntry.objects.filter(undoes=entry).count(), 0)
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.root.pk)

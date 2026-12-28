"""Example cards on a first board and Clear examples (#970).

Creation is opt-in on both create endpoints; Clear deletes the untouched
examples once, keeps any that hold someone's own work, and is admin only.
"""

import threading
from unittest import skipUnless
from unittest.mock import patch

from django.db import connection, connections
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from accounts.models import User
from boards import broadcast as _broadcast
from boards import hooks
from boards.models import (
    Board,
    BoardMembership,
    BoardTemplate,
    Card,
    CardActivity,
    CardChecklist,
    CardComment,
    CardMovement,
    CardRelation,
    Column,
    Label,
    Notification,
    Swimlane,
)
from boards.services import cards as card_services
from boards.services.example_cards import ARCHIVE, MOVE, OPEN, add_example_cards, clear_example_cards
from boards.tests.lock_wait import assert_blocked_on_lock
from groups.models import Group, GroupMembership

HOLD_TIMEOUT = 10.0


def _clear_url(board):
    return f"/api/v1/boards/{board.pk}/clear-example-cards/"


def _example_board(owner):
    board = Board.objects.create(name="B", owner=owner)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    for i, name in enumerate(("To Do", "Doing", "Done")):
        Column.objects.create(board=board, name=name, position=i, is_done=name == "Done")
    Swimlane.objects.create(board=board, name="General", position=0)
    add_example_cards(board, actor=owner)
    return board


class _HookRecorder:
    def record_hooks(self):
        self.hook_events = []

        def handler(event, card_id, board_id, actor_id):
            self.hook_events.append((event, card_id, board_id, actor_id))

        hooks.CARD_MUTATION_HOOKS.append(handler)
        self.addCleanup(hooks.CARD_MUTATION_HOOKS.remove, handler)


class ExampleCardsCreateTests(_HookRecorder, APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="maria970", password="pass")
        self.client.force_authenticate(self.user)
        self.group = Group.objects.create(name="Team", owner=self.user)
        GroupMembership.objects.create(group=self.group, user=self.user, role=GroupMembership.Role.ADMIN)
        self.urls = ("/api/v1/boards/", f"/api/v1/groups/{self.group.pk}/boards/")
        self.record_hooks()

    def _create(self, url, **body):
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(url, {"name": "First", **body}, format="json")
        self.assertEqual(resp.status_code, 201, resp.data)
        return resp, Board.objects.get(pk=resp.data["id"])

    def test_flag_adds_one_card_in_the_first_a_middle_and_the_done_column(self):
        for url in self.urls:
            with self.subTest(url=url):
                resp, board = self._create(url, example_cards=True)
                cards = list(board.cards.order_by("pk"))
                self.assertEqual(
                    [(c.title, c.description, c.column.name, c.position) for c in cards],
                    [(*MOVE, "Backlog", 0), (*OPEN, "Doing", 0), (*ARCHIVE, "Done", 0)],
                )
                self.assertEqual({c.swimlane.name for c in cards}, {"General"})
                for card in cards:
                    self.assertIsNone(card.assignee_id)
                    self.assertIsNone(card.due_date)
                    self.assertEqual(card.created_by, self.user)
                self.assertEqual(board.example_card_uids, [c.uid for c in cards])
                self.assertEqual(resp.data["example_card_uids"], board.example_card_uids)
                self.assertNotIn("example_cards", resp.data)
                self.assertEqual(resp.data["card_count"], 3)

    def test_example_cards_leave_no_history_hook_or_notification(self):
        for url in self.urls:
            self._create(url, example_cards=True)
        self.assertEqual(Card.objects.count(), 6)
        self.assertFalse(CardMovement.objects.exists())
        self.assertFalse(CardActivity.objects.exists())
        self.assertFalse(Notification.objects.exists())
        self.assertEqual(self.hook_events, [])

    def test_default_and_false_add_nothing(self):
        for url in self.urls:
            for body in ({}, {"example_cards": False}):
                with self.subTest(url=url, body=body):
                    resp, board = self._create(url, **body)
                    self.assertEqual(board.cards.count(), 0)
                    self.assertIsNone(board.example_card_uids)
                    self.assertIsNone(resp.data["example_card_uids"])

    def test_without_the_flag_the_missing_lane_default_is_unchanged(self):
        _, board = self._create(self.urls[0])
        self.assertFalse(board.swimlanes.exists())
        _, grouped = self._create(self.urls[1])
        self.assertEqual([s.name for s in grouped.swimlanes.all()], ["General"])

    def test_a_named_lane_is_used(self):
        for url in self.urls:
            with self.subTest(url=url):
                _, board = self._create(url, example_cards=True, swimlane_name="Acme")
                self.assertEqual([s.name for s in board.swimlanes.all()], ["Acme"])
                self.assertEqual(board.cards.filter(swimlane__name="Acme").count(), 3)

    def test_a_bad_flag_is_a_400_and_creates_no_board(self):
        for url in self.urls:
            for value in ("maybe", None):
                with self.subTest(url=url, value=value):
                    resp = self.client.post(url, {"name": "X", "example_cards": value}, format="json")
                    self.assertEqual(resp.status_code, 400)
                    self.assertIn("example_cards", resp.data)
        self.assertFalse(Board.objects.exists())

    def test_blank_template_has_no_cell_so_no_examples(self):
        BoardTemplate.objects.get_or_create(
            slug="blank", defaults={"name": "Blank", "columns_json": [], "is_active": True},
        )
        for url in self.urls:
            with self.subTest(url=url):
                _, board = self._create(url, example_cards=True, template="blank")
                self.assertFalse(board.columns.exists())
                self.assertFalse(board.cards.exists())
                self.assertIsNone(board.example_card_uids)
                self.assertEqual([s.name for s in board.swimlanes.all()], ["General"])

    def test_every_payload_carries_the_marker(self):
        with patch("boards.broadcast.broadcast_board_event") as sent:
            _, board = self._create(self.urls[0], example_cards=True)
        uids = board.example_card_uids
        [created] = [c for c in sent.call_args_list if c.args[1] == _broadcast.EVT_BOARD_CREATED]
        self.assertEqual(created.args[2]["example_card_uids"], uids)
        self.assertEqual(self.client.get(f"/api/v1/boards/{board.pk}/").data["example_card_uids"], uids)
        self.assertEqual(self.client.get("/api/v1/boards/").data["results"][0]["example_card_uids"], uids)
        self.assertEqual(self.client.get(f"/api/v1/boards/{board.pk}/full/").data["example_card_uids"], uids)

    def test_an_update_ignores_both_fields(self):
        _, board = self._create(self.urls[0], example_cards=True)
        uids = board.example_card_uids
        for method in (self.client.patch, self.client.put):
            resp = method(
                f"/api/v1/boards/{board.pk}/",
                {"name": "Renamed", "example_cards": True, "example_card_uids": ["x"]}, format="json",
            )
            self.assertEqual(resp.status_code, 200, resp.data)
            self.assertEqual(resp.data["example_card_uids"], uids)
        self.assertEqual(board.cards.count(), 3)


class ExampleCardsLayoutTests(APITestCase):
    """Which column each example lands in, for boards of other shapes."""

    def setUp(self):
        self.user = User.objects.create_user(username="layout970", password="pass")

    def _layout(self, columns, lane=True):
        board = Board.objects.create(name="B", owner=self.user)
        for i, (name, done) in enumerate(columns):
            Column.objects.create(board=board, name=name, position=i, is_done=done)
        if lane:
            Swimlane.objects.create(board=board, name="G", position=0)
        add_example_cards(board, actor=self.user)
        board.refresh_from_db()
        return board, [(c.title, c.column.name, c.position) for c in board.cards.order_by("pk")]

    def test_three_columns_get_one_each(self):
        _, cards = self._layout([("A", False), ("B", False), ("C", True)])
        self.assertEqual(cards, [(MOVE[0], "A", 0), (OPEN[0], "B", 0), (ARCHIVE[0], "C", 0)])

    def test_the_first_done_column_wins(self):
        _, cards = self._layout([("A", False), ("B", False), ("Won", True), ("Lost", True)])
        self.assertEqual([c[1] for c in cards], ["A", "B", "Won"])

    def test_without_a_done_column_the_last_one_is_used(self):
        _, cards = self._layout([("A", False), ("B", False), ("C", False), ("D", False)])
        self.assertEqual([c[1] for c in cards], ["A", "C", "D"])

    def test_two_columns_stack_the_open_example_in_the_first(self):
        _, cards = self._layout([("A", False), ("B", True)])
        self.assertEqual(cards, [(MOVE[0], "A", 0), (OPEN[0], "A", 1), (ARCHIVE[0], "B", 0)])

    def test_one_column_leaves_the_move_example_out(self):
        board, cards = self._layout([("A", False)])
        self.assertEqual(cards, [(OPEN[0], "A", 0), (ARCHIVE[0], "A", 1)])
        self.assertEqual(len(board.example_card_uids), 2)

    def test_no_lane_leaves_the_board_unmarked(self):
        board, cards = self._layout([("A", False)], lane=False)
        self.assertEqual(cards, [])
        self.assertIsNone(board.example_card_uids)


class ClearExampleCardsTests(_HookRecorder, APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="admin970", password="pass")
        self.client.force_authenticate(self.user)
        self._fresh_board()
        self.record_hooks()

    def _fresh_board(self):
        self.board = _example_board(self.user)
        self.uids = list(self.board.example_card_uids)
        self.move, self.open, self.archive = self.board.cards.order_by("pk")

    def _card_url(self, card, tail=""):
        return f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/{tail}"

    def _post(self, card, tail, body=None):
        resp = self.client.post(self._card_url(card, tail), body, format="json")
        self.assertIn(resp.status_code, (200, 201), resp.data)
        return resp

    def _clear(self, deleted, kept):
        with patch("boards.broadcast.broadcast_board_event") as sent:
            with self.captureOnCommitCallbacks(execute=True):
                resp = self.client.post(_clear_url(self.board))
                sent.assert_not_called()  # everything waits for the commit
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data, {"deleted_card_uids": deleted, "kept_card_uids": kept})
        self.board.refresh_from_db()
        self.assertIsNone(self.board.example_card_uids)
        self.assertEqual(set(self.board.cards.values_list("uid", flat=True)), set(kept))
        return [(c.args[1], c.args[2]) for c in sent.call_args_list]

    def test_clear_deletes_every_example_and_tells_the_board(self):
        pks = [self.move.pk, self.open.pk, self.archive.pk]
        events = self._clear(self.uids, [])
        self.assertEqual(
            events[:3], [(_broadcast.EVT_CARD_DELETED, {"card_uid": uid}) for uid in self.uids],
        )
        self.assertEqual([e[0] for e in events[3:]], [_broadcast.EVT_BOARD_UPDATED])
        self.assertIsNone(events[3][1]["example_card_uids"])
        self.assertEqual(events[3][1]["card_count"], 0)
        self.assertEqual(self.hook_events, [("card.deleted", pk, self.board.pk, self.user.pk) for pk in pks])

    def test_clear_leaves_other_cards_alone(self):
        mine = Card.objects.create(
            board=self.board, column=self.move.column, swimlane=self.move.swimlane,
            title=MOVE[0], description=MOVE[1], created_by=self.user, position=5,
        )
        resp = self.client.post(_clear_url(self.board))
        self.assertEqual(resp.data["deleted_card_uids"], self.uids)
        self.assertEqual(list(self.board.cards.all()), [mine])

    def test_second_clear_is_an_empty_200_with_no_event(self):
        self._clear(self.uids, [])
        updated_at = self.board.updated_at
        self.assertEqual(self._clear([], []), [])
        self.assertEqual(self.board.updated_at, updated_at)

    # -- the lessons themselves never keep a card -------------------------------

    def test_move_then_clear_deletes_the_card(self):
        lane = Swimlane.objects.create(board=self.board, name="Second", position=1)
        doing = self.board.columns.get(name="Doing")
        self._post(self.move, "move/", {"column_id": doing.pk, "swimlane_id": self.move.swimlane_id, "position": 0})
        self._post(self.move, "move/", {"column_id": doing.pk, "swimlane_id": self.move.swimlane_id, "position": 1})
        self._post(self.move, "move/", {"column_id": doing.pk, "swimlane_id": lane.pk, "position": 0})
        self.move.refresh_from_db()
        self.assertEqual((self.move.column_id, self.move.swimlane_id), (doing.pk, lane.pk))
        moves = CardMovement.objects.count()
        self.assertGreaterEqual(moves, 2)
        self._clear(self.uids, [])
        self.assertEqual(CardMovement.objects.count(), moves)  # append-only: they stay

    def test_a_forced_move_past_a_limit_then_clear_deletes_the_card(self):
        doing = self.board.columns.get(name="Doing")
        Column.objects.filter(pk=doing.pk).update(wip_limit=1)
        resp = self.client.post(
            self._card_url(self.move, "move/?force=true"),
            {"column_id": doing.pk, "swimlane_id": self.move.swimlane_id, "position": 0}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(
            list(CardActivity.objects.values_list("event_type", flat=True)), [CardActivity.EventType.OVERRIDE_USED],
        )
        self._clear(self.uids, [])

    def test_archive_then_clear_deletes_the_card(self):
        self._post(self.archive, "archive/")
        self.hook_events.clear()
        events = self._clear(self.uids, [])
        self.assertEqual([e[1] for e in events[:3]], [{"card_uid": uid} for uid in self.uids])
        self.assertEqual([e[0] for e in self.hook_events], ["card.deleted"] * 3)

    def test_archive_restore_and_open_then_clear_deletes_the_card(self):
        self._post(self.archive, "archive/")
        self._post(self.archive, "unarchive/")
        self.assertEqual(self.client.get(self._card_url(self.open)).status_code, 200)
        self._clear(self.uids, [])

    # -- someone's own work does --------------------------------------------------

    def test_an_edit_through_the_api_keeps_the_card(self):
        for body in (
            {"title": "Call the supplier"}, {"description": "Real notes"}, {"due_date": "2027-01-15"},
            {"assignee_id": self.user.pk}, {"next_action": "Send the quote"}, {"priority": "high"},
            {"weight": 3},
        ):
            with self.subTest(body=body):
                resp = self.client.patch(self._card_url(self.open), body, format="json")
                self.assertEqual(resp.status_code, 200, resp.data)
                self._clear([self.move.uid, self.archive.uid], [self.open.uid])
                self._fresh_board()

    def test_a_label_keeps_the_card(self):
        label = Label.objects.create(board=self.board, name="Urgent", color="#EF4444")
        self.open.labels.add(label)
        self._clear([self.move.uid, self.archive.uid], [self.open.uid])

    def test_a_comment_keeps_the_card(self):
        self._post(self.move, "comments/", {"body": "Real work"})
        self._clear([self.open.uid, self.archive.uid], [self.move.uid])
        self.assertEqual(CardComment.objects.get().card, self.move)

    def test_attachment_activity_keeps_the_card(self):
        CardActivity.objects.create(
            card=self.open, event_type=CardActivity.EventType.ATTACHMENT_ADDED, actor=self.user,
        )
        self._clear([self.move.uid, self.archive.uid], [self.open.uid])

    def test_rows_without_activity_keep_the_card(self):
        """A checklist item or relation whose activity is missing (an admin
        write, or ``purge_card_history`` on a live card)."""
        CardChecklist.objects.create(card=self.move, text="Step", position=0)
        other = Card.objects.create(
            board=self.board, column=self.open.column, swimlane=self.open.swimlane, title="Mine", position=3,
        )
        CardRelation.objects.create(
            from_card=other, to_card=self.open, relation_type=CardRelation.Type.BLOCKS, created_by=self.user,
        )
        resp = self.client.post(_clear_url(self.board))
        self.assertEqual(resp.data, {
            "deleted_card_uids": [self.archive.uid], "kept_card_uids": [self.move.uid, self.open.uid],
        })

    def test_values_changed_without_activity_keep_the_card(self):
        for change in ({"title": "Edited in the admin"}, {"priority": "low"}, {"due_date": "2027-01-15"}):
            with self.subTest(change=change):
                Card.objects.filter(pk=self.open.pk).update(**change)
                self._clear([self.move.uid, self.archive.uid], [self.open.uid])
                self._fresh_board()

    def test_an_archived_card_with_work_in_it_is_kept_archived(self):
        Card.objects.filter(pk=self.archive.pk).update(description="Notes", archived_at=timezone.now())
        self._clear([self.move.uid, self.open.uid], [self.archive.uid])
        self.archive.refresh_from_db()
        self.assertIsNotNone(self.archive.archived_at)

    # -- boundaries ---------------------------------------------------------------

    def test_examples_already_deleted_are_not_reported_but_the_mark_goes(self):
        Card.objects.all().delete()
        events = self._clear([], [])
        self.assertEqual([e[0] for e in events], [_broadcast.EVT_BOARD_UPDATED])

    def test_a_card_on_another_board_is_never_deleted(self):
        Card.objects.filter(pk=self.move.pk).update(board=_example_board(self.user))
        self._clear([self.open.uid, self.archive.uid], [])
        self.assertTrue(Card.objects.filter(pk=self.move.pk).exists())

    def test_roles(self):
        """Below admin is a 403, outside the board a 404, anonymous a 401; none writes."""
        for role in ("viewer", "collaborator", "member"):
            with self.subTest(role=role):
                user = User.objects.create_user(username=f"{role}970", password="pass")
                BoardMembership.objects.create(board=self.board, user=user, role=role)
                self.client.force_authenticate(user)
                self.assertEqual(self.client.post(_clear_url(self.board)).status_code, 403)
        self.client.force_authenticate(User.objects.create_user(username="outsider970", password="pass"))
        self.assertEqual(self.client.post(_clear_url(self.board)).status_code, 404)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.post(_clear_url(self.board)).status_code, 401)
        self.board.refresh_from_db()
        self.assertEqual(self.board.example_card_uids, self.uids)
        self.assertEqual(self.board.cards.count(), 3)

    def test_the_service_refuses_a_non_admin_with_no_role_supplied(self):
        """The absent-role branch: an archived example is deleted without ``delete_card``."""
        self._post(self.archive, "archive/")
        member = User.objects.create_user(username="svcmember970", password="pass")
        BoardMembership.objects.create(board=self.board, user=member, role="member")
        outsider = User.objects.create_user(username="svcoutsider970", password="pass")
        for actor, role in ((member, None), (outsider, None), (None, None), (member, "admin")):
            with self.subTest(actor=actor, role=role):
                board = Board.objects.get(pk=self.board.pk)
                with self.assertRaises(card_services.NotPermitted):
                    clear_example_cards(board, actor=actor, role=role)
        self.board.refresh_from_db()
        self.assertEqual(self.board.example_card_uids, self.uids)
        self.assertEqual(self.board.cards.count(), 3)

    def test_an_admin_who_does_not_own_the_board_can_clear(self):
        admin = User.objects.create_user(username="coadmin970", password="pass")
        BoardMembership.objects.create(board=self.board, user=admin, role=BoardMembership.Role.ADMIN)
        self.client.force_authenticate(admin)
        self._clear(self.uids, [])

    def test_a_failure_rolls_everything_back(self):
        with patch("boards.views.boards.BoardViewSet._persist_and_broadcast_board_updated", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.client.post(_clear_url(self.board))
        self.board.refresh_from_db()
        self.assertEqual(self.board.example_card_uids, self.uids)
        self.assertEqual(self.board.cards.count(), 3)

    def test_an_unmarked_board_returns_before_any_query(self):
        board = Board.objects.create(name="Never had any", owner=self.user)
        with self.assertNumQueries(0):
            self.assertEqual(clear_example_cards(board, actor=self.user), ([], []))


@skipUnless(connection.vendor == "postgresql", "row locks need PostgreSQL")
class ClearExampleCardsConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="race970", password="pass")
        self.board = _example_board(self.user)
        self.uids = list(self.board.example_card_uids)
        self.results = {}

    def _thread(self, name, url, body=None):
        def request():
            try:
                client = APIClient()
                client.force_authenticate(self.user)
                resp = client.post(url, body, format="json")
                self.results[name] = (resp.status_code, resp.data)
            finally:
                connections.close_all()  # release the thread's own connection

        return threading.Thread(target=request, name=name)

    def _race(self, attribute, holder, waiter, msg):
        """Pause ``holder`` right after it calls ``cards.<attribute>`` (which
        takes its row lock), prove ``waiter`` waits on a lock, let both finish."""
        real = getattr(card_services, attribute)
        reached, release = threading.Event(), threading.Event()

        def held(*args, **kwargs):
            result = real(*args, **kwargs)
            if threading.current_thread() is holder:
                reached.set()
                release.wait(HOLD_TIMEOUT)
            return result

        with patch.object(card_services, attribute, side_effect=held):
            holder.start()
            try:
                self.assertTrue(reached.wait(HOLD_TIMEOUT))
                waiter.start()
                assert_blocked_on_lock(self, waiter, msg)
            finally:
                release.set()
                holder.join(HOLD_TIMEOUT)
                if waiter.ident:
                    waiter.join(HOLD_TIMEOUT)

    def test_two_clears_at_once_delete_the_cards_once(self):
        first, second = (self._thread(n, _clear_url(self.board)) for n in ("first", "second"))
        self._race("lock_cards_for_cascade", first, second, "the second clear did not wait on the board row")
        self.assertEqual(self.results["first"], (200, {"deleted_card_uids": self.uids, "kept_card_uids": []}))
        self.assertEqual(self.results["second"], (200, {"deleted_card_uids": [], "kept_card_uids": []}))
        self.assertFalse(Card.objects.exists())

    def test_a_comment_in_flight_is_seen_and_keeps_its_card(self):
        card = self.board.cards.order_by("pk").first()
        comment = self._thread(
            "comment", f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/comments/", {"body": "Real work"},
        )
        clear = self._thread("clear", _clear_url(self.board))
        self._race("lock_card_for_write", comment, clear, "the clear did not wait on the card row")
        self.assertEqual(self.results["comment"][0], 201)
        self.assertEqual(
            self.results["clear"], (200, {"deleted_card_uids": self.uids[1:], "kept_card_uids": [card.uid]}),
        )

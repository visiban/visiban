"""Bulk assign does its board-level work once per board, not once per card (#3354)."""

import threading
from unittest import mock, skipUnless

from django.core.cache import cache
from django.db import connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from boards import hooks
from boards.models import Board, BoardMembership, Card, CardActivity, Column, Notification, Swimlane
from boards.services import cards as card_services
from boards.tests.lock_wait import assert_blocked_on_lock

ASSIGN_URL = "/api/v1/needs-reassignment/assign/"
R = BoardMembership.Role
# Pinned: update_card's own writes, plus the notification for an assign.
PER_CARD_UNASSIGN = 10
PER_CARD_ASSIGN = 13


class _Fixture:
    def setUp(self):
        cache.clear()
        SiteSetting.get()
        self.admin = User.objects.create_user(username="cost_admin", password="pass")
        self.new = User.objects.create_user(username="cost_new", password="pass")
        self.gone = User.objects.create_user(username="cost_gone", password="pass")
        self.boards = [self._board(f"B{i}") for i in range(2)]
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def _board(self, name):
        board = Board.objects.create(name=name, owner=self.admin)
        BoardMembership.objects.create(board=board, user=self.admin, role=R.ADMIN)
        BoardMembership.objects.create(board=board, user=self.new, role=R.MEMBER)
        Column.objects.create(board=board, name="Todo", position=0)
        Swimlane.objects.create(board=board, name="Lane", position=0)
        return board

    def cards(self, board, n):
        start = Card.objects.filter(board=board).count()
        return [
            Card.objects.create(
                board=board, column=board.columns.first(), swimlane=board.swimlanes.first(),
                title=f"{board.name}-{start + i}", created_by=self.admin, assignee=self.gone, position=start + i,
            )
            for i in range(n)
        ]

    def assign(self, cards, assignee):
        res = self.client.post(
            ASSIGN_URL,
            {"card_ids": [getattr(c, "pk", c) for c in cards], "assignee_id": assignee and assignee.pk},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        return {r["card_id"]: r["code"] or r["status"] for r in res.data["results"]}


class BulkAssignCostTests(_Fixture, TestCase):
    def measure(self, n, assignee):
        cards = self.cards(self.boards[0], n)
        with mock.patch("boards.broadcast.broadcast_board_event"), CaptureQueriesContext(connection) as ctx:
            with self.captureOnCommitCallbacks(execute=True):
                self.assertEqual(set(self.assign(cards, assignee).values()), {"assigned"})
        return len(ctx)

    def test_cost_per_card(self):
        # Before #3354: 35 queries per unassigned card and 42 per assigned one.
        for assignee, ceiling in ((None, PER_CARD_UNASSIGN), (self.new, PER_CARD_ASSIGN)):
            with self.subTest(assignee=assignee):
                small, large = self.measure(5, assignee), self.measure(20, assignee)
                self.assertLessEqual((large - small) / 15, ceiling)

    def test_board_level_reads_happen_once_per_board(self):
        cards = self.cards(self.boards[0], 4) + self.cards(self.boards[1], 3)
        from boards.views import reassignment as views

        with mock.patch.object(views, "AccessSnapshot", wraps=views.AccessSnapshot) as snapshots, \
                mock.patch.object(views, "render_card_payloads", wraps=views.render_card_payloads) as render:
            self.assign(cards, self.new)
        # One pre-check over both boards, then one per board under its lock.
        self.assertEqual(snapshots.call_count, 3)
        self.assertEqual([c.args[0].pk for c in render.call_args_list], [b.pk for b in self.boards])

    def test_results_keep_the_request_order_across_boards(self):
        a, b = self.cards(self.boards[0], 2), self.cards(self.boards[1], 2)
        Card.objects.filter(pk=a[1].pk).update(assignee=self.new)
        order = [b[1], a[1], 999999, a[0], b[0]]
        res = self.assign(order, self.new)
        self.assertEqual(list(res), [getattr(c, "pk", c) for c in order])
        self.assertEqual(list(res.values()), ["assigned", "not_flagged", "not_found", "assigned", "assigned"])

    def test_each_card_keeps_its_own_history_frame_and_notice(self):
        cards = self.cards(self.boards[0], 3) + self.cards(self.boards[1], 1)
        order = []

        def hook(event, card_id, board_id, actor_id):
            order.append(("hook", card_id))

        with mock.patch.object(hooks, "CARD_MUTATION_HOOKS", [hook]), mock.patch(
            "boards.broadcast.broadcast_board_event",
            side_effect=lambda board_id, event, data, **kw: order.append((event, data.get("id"))),
        ), mock.patch(
            "boards.services.notifications.dispatch_created_notifications",
            side_effect=lambda created, context: order.append(("notify", created[0].card_id, context)),
        ), self.captureOnCommitCallbacks(execute=True):
            self.assign(cards, self.new)
        frames = [e for e in order if e[0] == "card.updated"]
        self.assertEqual(sorted(pk for _, pk in frames), [c.pk for c in cards])
        notices = [e for e in order if e[0] == "notify"]
        self.assertEqual([pk for _, pk, _ in notices], [c.pk for c in cards])
        self.assertEqual(notices[0][2], {"previous_assignee_name": "cost_gone"})
        self.assertEqual(sorted(e[1] for e in order if e[0] == "hook"), [c.pk for c in cards])
        # On one board every frame goes out first; then each card's hooks and notice.
        first_board = {c.pk for c in cards[:3]}
        kinds = [e[0] for e in order if e[1] in first_board and e[0] in ("card.updated", "hook", "notify")]
        self.assertEqual(kinds, ["card.updated"] * 3 + ["hook", "notify"] * 3)
        self.assertEqual(Notification.objects.filter(recipient=self.new).count(), 4)
        for card in cards:
            version = card.version
            card.refresh_from_db()
            self.assertEqual((card.assignee, card.assigned_by, card.version), (self.new, self.admin, version + 1))
            act = CardActivity.objects.get(card=card, event_type=CardActivity.EventType.ASSIGNEE_CHANGE)
            self.assertEqual((act.actor, act.from_value, act.to_value), (self.admin, "cost_gone", "cost_new"))

    def test_changes_made_before_the_lock_are_seen_on_every_card(self):
        """Membership, role and assignee are read again under the board lock."""
        from boards.views import reassignment as views

        real = views.card_services.lock_board_for_card_write
        board = self.boards[0]

        def give_back_access():
            BoardMembership.objects.create(board=board, user=self.gone, role=R.MEMBER)

        def demote_caller():
            Board.objects.filter(pk=board.pk).update(owner=self.gone)
            BoardMembership.objects.filter(board=board, user=self.admin).update(role=R.MEMBER)

        def remove_caller():
            Board.objects.filter(pk=board.pk).update(owner=self.gone)
            BoardMembership.objects.filter(board=board, user=self.admin).delete()

        def remove_new_assignee():
            BoardMembership.objects.filter(board=board, user=self.new).delete()

        def archive():
            from django.utils import timezone
            Card.objects.filter(board=board).update(archived_at=timezone.now())

        for change, code in (
            (remove_new_assignee, "not_assignable"), (give_back_access, "not_flagged"),
            (archive, "not_found"), (demote_caller, "forbidden"), (remove_caller, "forbidden"),
        ):
            with self.subTest(change=change.__name__):
                Card.objects.all().delete()
                BoardMembership.objects.filter(user=self.gone).delete()
                BoardMembership.objects.update_or_create(board=board, user=self.new, defaults={"role": R.MEMBER})
                Board.objects.filter(pk=board.pk).update(owner=self.admin)
                BoardMembership.objects.update_or_create(board=board, user=self.admin, defaults={"role": R.ADMIN})
                cards = self.cards(board, 2)
                pending = [change]

                def lock(board_id, pending=pending):
                    if pending:
                        pending.pop()()
                    return real(board_id)

                with mock.patch.object(views.card_services, "lock_board_for_card_write", side_effect=lock):
                    self.assertEqual(self.assign(cards, self.new), {c.pk: code for c in cards})
                self.assertFalse(CardActivity.objects.filter(card__in=cards).exists())

    def test_an_error_on_one_board_keeps_the_boards_already_done(self):
        a, b = self.cards(self.boards[0], 1), self.cards(self.boards[1], 2)
        real = card_services.update_card

        def fail_on_last(**kwargs):
            if kwargs["card"].pk == b[1].pk:
                raise RuntimeError("boom")
            return real(**kwargs)

        with mock.patch.object(card_services, "update_card", side_effect=fail_on_last):
            with self.assertRaises(RuntimeError):
                self.assign(a + b, self.new)
        owners = [Card.objects.get(pk=c.pk).assignee for c in a + b]
        self.assertEqual(owners, [self.new, self.gone, self.gone])


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class BulkAssignLockTests(_Fixture, TransactionTestCase):
    def test_a_reassign_that_commits_first_is_not_overwritten(self):
        cards = self.cards(self.boards[0], 3)
        results = {}

        def bulk():
            try:
                results.update(self.assign(cards, self.new))
            finally:
                connections.close_all()

        thread = threading.Thread(target=bulk, name="bulk")
        with transaction.atomic():
            Card.objects.filter(pk=cards[1].pk).update(assignee=self.admin)
            thread.start()
            assert_blocked_on_lock(self, thread, "bulk assign did not wait for the card lock")
        thread.join(10)
        self.assertEqual(results, {cards[0].pk: "assigned", cards[1].pk: "not_flagged", cards[2].pk: "assigned"})
        self.assertEqual(Card.objects.get(pk=cards[1].pk).assignee, self.admin)

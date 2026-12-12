"""Card history follow-ups (#1831).

- Every movement carries ``card_deleted`` (additive, never null): ``false``
  for a live card, ``true`` once the card was hard-deleted and ``card_uid`` /
  ``card_title`` come from the row's snapshot. It reads the ``card_id``
  column only, so it adds no query.
- Moving a card to another board in the Django admin keeps the decided
  behavior (history moves with the card) and now says so with a warning.
"""

from django.contrib import admin as django_admin
from django.contrib.messages import get_messages
from django.contrib.messages.storage.fallback import FallbackStorage
from django.contrib.sessions.middleware import SessionMiddleware
from django.test import RequestFactory
from django.test.utils import CaptureQueriesContext
from django.db import connection

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardActivity, CardBlock, CardGateTransition, CardMovement, Column, Swimlane,
)
from boards.serializers import CardMovementSerializer
from boards.tests.test_card_movement_retention import PW, _BoardFixture


class CardDeletedFlagTests(_BoardFixture):
    def test_live_card_movement_is_not_deleted(self):
        card = self._card("Alive")
        resp = self._move(card, self.col_done)
        self.assertIs(resp.data["movement"]["card_deleted"], False)
        row = self._history()["results"][0]
        self.assertIs(row["card_deleted"], False)
        card_rows = self.client.get(
            f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/movements/",
        ).data
        self.assertIs(card_rows[0]["card_deleted"], False)

    def test_deleted_card_movement_is_flagged_and_keeps_its_snapshot(self):
        card = self._card("Terminate J. Smith")
        self._move(card, self.col_done)
        Card.objects.filter(pk=card.pk).update(title="HR item")
        uid = card.uid
        self._delete_card(card)
        row = self._history()["results"][0]
        self.assertIs(row["card_deleted"], True)
        # Decided in #1831: the per-move snapshot is kept after delete.
        self.assertEqual((row["card_uid"], row["card_title"]), (uid, "Terminate J. Smith"))
        # The flag is honest: the card endpoints no longer serve that card.
        self.assertEqual(
            self.client.get(f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/").status_code, 404,
        )

    def test_flag_never_reads_the_card_relation(self):
        card = self._card()
        self._move(card, self.col_done)
        mv = CardMovement.objects.get(card=card)  # no select_related("card")
        field = CardMovementSerializer().fields["card_deleted"]
        with CaptureQueriesContext(connection) as ctx:
            self.assertIs(field.to_representation(mv), False)
        self.assertEqual(len(ctx.captured_queries), 0)
        mv.card_id = None
        self.assertIs(field.to_representation(mv), True)

    def test_flag_is_read_only(self):
        self.assertTrue(CardMovementSerializer().fields["card_deleted"].read_only)


class AdminBoardMoveWarningTests(_BoardFixture):
    def setUp(self):
        super().setUp()
        self.root = User.objects.create_superuser(username="root1831", password=PW)
        self.other = Board.objects.create(name="Destination 1831", owner=self.owner)
        BoardMembership.objects.create(board=self.other, user=self.owner, role="admin")
        self.other_col = Column.objects.create(board=self.other, name="Inbox", position=0)
        self.other_swim = Swimlane.objects.create(board=self.other, name="Main", position=0)

    def _request(self):
        request = RequestFactory().post("/admin/boards/card/")
        SessionMiddleware(lambda r: None).process_request(request)
        request.session.save()
        request.user = self.root
        request._messages = FallbackStorage(request)
        return request

    def _admin_save(self, card, **changes):
        model_admin = django_admin.site.get_model_admin(Card)
        obj = Card.objects.get(pk=card.pk)
        for name, value in changes.items():
            setattr(obj, name, value)
        request = self._request()
        model_admin.save_model(request, obj, form=None, change=True)
        return [(m.level_tag, str(m)) for m in get_messages(request)]

    def test_board_change_moves_history_and_warns(self):
        card = self._card("Travels")
        self._move(card, self.col_done)
        source = card.board
        CardActivity.objects.create(
            card=card, board=source, event_type="priority_change", from_value="low", to_value="high",
        )
        CardBlock.objects.create(card=card, board=source, reason="Waiting on legal")
        CardGateTransition.objects.create(card=card, board=source, kind="pass", from_index=0, to_index=1)
        moving = sum(
            model.objects.filter(card=card).exclude(board=self.other).count()
            for model in (CardMovement, CardActivity, CardBlock, CardGateTransition)
        )
        msgs = self._admin_save(
            card, board=self.other, column=self.other_col, swimlane=self.other_swim,
        )
        # Every history model follows the card; the warning counts them all.
        for model in (CardMovement, CardActivity, CardBlock, CardGateTransition):
            with self.subTest(model=model.__name__):
                self.assertTrue(model.objects.filter(card=card).exists())
                self.assertFalse(model.objects.filter(card=card).exclude(board=self.other).exists())
        warnings = [text for level, text in msgs if level == "warning"]
        self.assertEqual(len(warnings), 1, msgs)
        self.assertIn("Destination 1831", warnings[0])
        self.assertIn(f"({moving} entries:", warnings[0])
        self.assertIn("blocks and gate transitions", warnings[0])
        self.assertIn("movement notes and block and gate reasons", warnings[0])

    def test_same_board_save_does_not_warn(self):
        card = self._card("Stays")
        self._move(card, self.col_done)
        msgs = self._admin_save(card, title="Stays, renamed")
        self.assertEqual([t for level, t in msgs if level == "warning"], [])

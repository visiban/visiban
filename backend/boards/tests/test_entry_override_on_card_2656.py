"""#2656: ``entry_override_at`` / ``entry_override_reason`` on the card payload.

The card face shows "Overridden · N unmet" from ``entry_override_at``: the
newest entry-requirements ``CardOverride`` written during the card's current
visit to its column. It rides ``_card_queryset`` as a subquery annotation, so it must add
no query, and it must never reach a share-link (public) payload.
"""

import datetime
from unittest.mock import patch

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from boards.models import Card, CardMovement, CardOverride
from boards.serializers import (
    CardSerializer, PublicCardSerializer, PublicColumnSerializer, _card_queryset,
)

from .test_entry_requirements_1923 import PATCH_BROADCAST, _Fixture


class EntryOverrideFieldTests(_Fixture):
    def _overridden_move(self, reason="Customer signed"):
        self._require("block")
        resp = self._move(self.admin, force=True, reason=reason)
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp

    def _card_from_list(self, card=None):
        resp = self._client(self.member).get(f"/api/v1/boards/{self.board.pk}/cards/")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        rows = body["results"] if isinstance(body, dict) else body
        return next(c for c in rows if c["id"] == (card or self.card).pk)

    def test_null_and_blank_without_an_override(self):
        row = self._card_from_list()
        self.assertIsNone(row["entry_override_at"])
        self.assertEqual(row["entry_override_reason"], "")

    def test_set_after_a_forced_move_and_returned_by_the_move(self):
        resp = self._overridden_move()
        self.assertIsNotNone(resp.json()["card"]["entry_override_at"])
        self.assertEqual(resp.json()["card"]["entry_override_reason"], "Customer signed")
        row = self._card_from_list()
        override = CardOverride.objects.get(card=self.card, kind="entry_requirements")
        self.assertIsNotNone(row["entry_override_at"])
        self.assertEqual(row["entry_override_reason"], "Customer signed")
        self.assertTrue(row["entry_override_at"].startswith(override.created_at.date().isoformat()))

    def test_cards_query_endpoint_carries_the_override(self):
        """The cross-board /cards/ list keeps its own serializer; parity checks only the name."""
        self._overridden_move("Customer signed")
        resp = self._client(self.member).get("/api/v1/cards/")
        self.assertEqual(resp.status_code, 200, resp.content)
        row = next(c for c in resp.json()["results"] if c["id"] == self.card.pk)
        self.assertIsNotNone(row["entry_override_at"])
        self.assertEqual(row["entry_override_reason"], "Customer signed")

    def test_an_override_for_another_column_does_not_show(self):
        self._overridden_move()
        Card.objects.filter(pk=self.card.pk).update(column=self.src)
        row = self._card_from_list()
        self.assertIsNone(row["entry_override_at"])
        self.assertEqual(row["entry_override_reason"], "")

    def _warn_back_in(self):
        """Out to src, then back into dst without force: Warn lets the still
        unmet card in and writes no override."""
        self.assertEqual(self._move(self.admin, column=self.src).status_code, 200)
        self.dst.entry_enforcement = "warn"
        self.dst.save(update_fields=["entry_enforcement"])
        resp = self._move(self.member)
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp

    def test_an_earlier_visits_override_does_not_show_after_a_plain_reentry(self):
        """broadcast-check on !2656: forced in, out, back in without force must
        not read the first visit's override."""
        self._overridden_move("first visit")
        resp = self._warn_back_in()
        self.assertIsNone(resp.json()["card"]["entry_override_at"])
        row = self._card_from_list()
        self.assertIsNone(row["entry_override_at"])
        self.assertEqual(row["entry_override_reason"], "")
        # The unannotated fallback reads the same bound.
        self.assertEqual(
            CardSerializer(Card.objects.get(pk=self.card.pk)).data["entry_override_at"], None,
        )

    def test_a_forced_reentry_shows_the_new_override(self):
        self._overridden_move("first visit")
        self.assertEqual(self._move(self.admin, column=self.src).status_code, 200)
        resp = self._move(self.admin, force=True, reason="second visit")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["card"]["entry_override_reason"], "second visit")
        row = self._card_from_list()
        self.assertEqual(row["entry_override_reason"], "second visit")
        newest = CardOverride.objects.filter(card=self.card, kind="entry_requirements").first()
        self.assertEqual(newest.reason, "second visit")
        self.assertTrue(row["entry_override_at"].startswith(newest.created_at.date().isoformat()))

    def test_a_wip_override_is_not_an_entry_override(self):
        CardOverride.objects.create(
            card=self.card, board=self.board, column=self.src, kind="wip", trigger="move",
            actor_basis="admin", reason="WIP",
        )
        self.assertIsNone(self._card_from_list()["entry_override_at"])

    def test_the_newest_override_wins(self):
        self._overridden_move("first")
        CardOverride.objects.create(
            card=self.card, board=self.board, column=self.dst, kind="entry_requirements",
            trigger="move", actor_basis="admin", reason="second",
        )
        self.assertEqual(self._card_from_list()["entry_override_reason"], "second")

    def test_an_unannotated_card_falls_back_to_one_query(self):
        self._overridden_move()
        card = Card.objects.get(pk=self.card.pk)
        with CaptureQueriesContext(connection) as ctx:
            data = CardSerializer(card).data
        self.assertIsNotNone(data["entry_override_at"])
        self.assertEqual(sum("card_overrides" in q["sql"] for q in ctx.captured_queries), 1)

    def test_annotation_adds_no_query(self):
        """0 extra queries: the override is read from the main SELECT, and the
        count does not grow with the number of overridden cards."""
        self._overridden_move()
        extra = [
            Card.objects.create(
                board=self.board, column=self.dst, swimlane=self.lane, title=f"C{i}",
                created_by=self.admin, position=i + 1,
            ) for i in range(3)
        ]
        for card in extra:
            # A creation movement opens each card's visit to dst; the override
            # is bound to that visit.
            CardMovement.objects.create(
                card=card, to_column=self.dst, to_column_name=self.dst.name,
                to_column_uid=self.dst.uid, to_swimlane=self.lane, moved_by=self.admin,
            )
            CardOverride.objects.create(
                card=card, board=self.board, column=self.dst, kind="entry_requirements",
                trigger="move", actor_basis="admin", reason="r",
            )
        cards = list(_card_queryset(Card.objects.filter(board=self.board)))
        with CaptureQueriesContext(connection) as ctx:
            data = CardSerializer(cards, many=True).data
        self.assertEqual(sum(1 for d in data if d["entry_override_at"]), 4)
        self.assertFalse(
            [q["sql"] for q in ctx.captured_queries if "card_overrides" in q["sql"]],
        )

        def count(qs):
            with CaptureQueriesContext(connection) as c:
                list(_card_queryset(qs))
            return len(c.captured_queries)

        self.assertEqual(
            count(Card.objects.filter(pk=self.card.pk)),
            count(Card.objects.filter(board=self.board)),
        )


    def test_the_card_read_inlines_the_visit_subquery_once(self):
        """#3064: the override's visit bound does not reuse ``_open_visit_start()``.

        Every reference to ``_open_visit_start()`` inlines its whole movement
        subquery (the visit events, their column-key joins and the
        ``earlier`` EXISTS) into the card read's SELECT, and Django resolves
        and compiles each copy on every request. Bounding the override's
        ``at`` and ``reason`` with it made three copies (``_column_entered_at``
        holds the first), most of the card search's median drift on the
        nightly load test. The query count did not move, which is why this
        pins the SQL shape: one visit subquery, and ``card_movements`` read 3
        times for the last move, 2 for that subquery and 1 for the override's
        "no visit event since" EXISTS.
        """
        sql = str(_card_queryset(Card.objects.filter(board=self.board)).query)
        self.assertEqual(sql.count('AS "_visit_start"'), 1, sql)
        self.assertEqual(sql.count('FROM "card_movements"'), 3 + 2 + 1, sql)
        self.assertEqual(sql.count('FROM "card_overrides"'), 2, sql)

    def test_a_newer_reason_from_an_earlier_visit_never_shows(self):
        """The unbounded reason subquery is safe only because ``at`` is NULL
        whenever this visit has no override (#3064)."""
        self._overridden_move("first visit")
        resp = self._warn_back_in()
        self.assertEqual(resp.status_code, 200, resp.content)
        cards = list(_card_queryset(Card.objects.filter(pk=self.card.pk)))
        self.assertIsNone(cards[0]._entry_override_at)
        self.assertEqual(cards[0]._entry_override_reason, "first visit")
        data = CardSerializer(cards[0]).data
        self.assertIsNone(data["entry_override_at"])
        self.assertEqual(data["entry_override_reason"], "")

class EntryOverrideVisitBoundTests(_Fixture):
    """#3064: the visit bound reads "no visit event since the override" in
    place of "created at or after ``_open_visit_start()``". Each case pins
    the old definition's answer, so the two must agree on all of them."""

    _overridden_move = EntryOverrideFieldTests._overridden_move

    def _archive(self):
        url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/archive/"
        with patch(PATCH_BROADCAST):
            resp = self._client(self.admin).post(url)
        self.assertEqual(resp.status_code, 200, resp.content)

    def _restore(self, *, force=False, reason=None):
        url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/unarchive/"
        url += "?force=true" if force else ""
        body = {} if reason is None else {"override_reason": reason}
        with patch(PATCH_BROADCAST):
            resp = self._client(self.admin).post(url, body, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp

    def _override(self):
        cards = list(_card_queryset(Card.objects.filter(pk=self.card.pk)))
        data = CardSerializer(cards[0]).data
        # The unannotated fallback runs the same expression for itself.
        fallback = CardSerializer(Card.objects.get(pk=self.card.pk)).data
        self.assertEqual(
            (fallback["entry_override_at"], fallback["entry_override_reason"]),
            (data["entry_override_at"], data["entry_override_reason"]),
        )
        return data["entry_override_at"], data["entry_override_reason"]

    def test_a_swimlane_only_move_keeps_the_override(self):
        """A same-column move is no visit event (it does not reset dwell)."""
        self._overridden_move("first")
        resp = self._move(self.admin, lane=self.other_lane)
        self.assertEqual(resp.status_code, 200, resp.content)
        at, reason = self._override()
        self.assertIsNotNone(at)
        self.assertEqual(reason, "first")

    def test_archive_and_a_plain_restore_drop_the_override(self):
        self._overridden_move("before archive")
        self._archive()
        self.assertEqual(self._override(), (None, ""))
        self.dst.entry_enforcement = "warn"
        self.dst.save(update_fields=["entry_enforcement"])
        self._restore()
        self.assertEqual(self._override(), (None, ""))

    def test_a_forced_restore_shows_its_own_override(self):
        self._overridden_move("before archive")
        self._archive()
        self._restore(force=True, reason="restored")
        at, reason = self._override()
        self.assertIsNotNone(at)
        self.assertEqual(reason, "restored")

    def test_a_future_dated_move_out_does_not_end_the_visit(self):
        """Rows dated after now are ignored (an import can write them), as
        ``_open_visit_start`` ignores them."""
        self._overridden_move("current")
        row = CardMovement.objects.create(
            card=self.card, from_column=self.dst, from_column_name=self.dst.name,
            from_column_uid=self.dst.uid, to_column=self.src, to_column_name=self.src.name,
            to_column_uid=self.src.uid, from_swimlane=self.lane, to_swimlane=self.lane,
            moved_by=self.admin,
        )
        CardMovement.objects.filter(pk=row.pk).update(
            moved_at=timezone.now() + datetime.timedelta(days=1),
        )
        self.assertEqual(self._override()[1], "current")

    def test_a_past_move_out_and_back_after_the_override_ends_the_visit(self):
        """The same two rows dated in the past: out and back in, by hand."""
        self._overridden_move("first visit")
        for src, dst in ((self.dst, self.src), (self.src, self.dst)):
            CardMovement.objects.create(
                card=self.card, from_column=src, from_column_name=src.name,
                from_column_uid=src.uid, to_column=dst, to_column_name=dst.name,
                to_column_uid=dst.uid, from_swimlane=self.lane, to_swimlane=self.lane,
                moved_by=self.admin,
            )
        self.assertEqual(self._override(), (None, ""))

    def test_an_override_stamped_at_its_moves_instant_shows(self):
        """Equal timestamps: the opening move is not "after" its override."""
        self._overridden_move("same instant")
        move = CardMovement.objects.filter(card=self.card).latest("moved_at", "id")
        CardOverride.objects.filter(card=self.card).update(created_at=move.moved_at)
        self.assertEqual(self._override()[1], "same instant")


class EntryOverridePublicExposureTests(_Fixture):
    def test_share_serializers_never_carry_entry_fields(self):
        self._require("block")
        resp = self._move(self.admin, force=True, reason="secret reason")
        self.assertEqual(resp.status_code, 200, resp.content)
        card = _card_queryset(Card.objects.filter(pk=self.card.pk)).get()
        public = PublicCardSerializer(card).data
        self.assertNotIn("entry_override_at", public)
        self.assertNotIn("entry_override_reason", public)
        self.assertNotIn("secret reason", str(public))
        column = PublicColumnSerializer(self.dst).data
        for key in ("entry_enforcement", "entry_requirements", "entry_override_at"):
            self.assertNotIn(key, column)


class EntryOverrideOnCreateTests(_Fixture):
    def _create(self, user, **extra):
        body = {"title": "New", "column": self.dst.pk, "swimlane": self.lane.pk, **extra}
        url = f"/api/v1/boards/{self.board.pk}/cards/"
        with patch("boards.broadcast.broadcast_board_event"):
            return self._client(user).post(url, body, format="json")

    def test_plain_create_reports_no_override(self):
        resp = self._create(self.member)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertIsNone(resp.json()["entry_override_at"])
        self.assertEqual(resp.json()["entry_override_reason"], "")

    def test_forced_create_reports_the_override_it_wrote(self):
        self._require("block")
        url = f"/api/v1/boards/{self.board.pk}/cards/?force=true"
        with patch("boards.broadcast.broadcast_board_event"):
            resp = self._client(self.admin).post(url, {
                "title": "New", "column": self.dst.pk, "swimlane": self.lane.pk,
                "override_reason": "Signed",
            }, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertIsNotNone(resp.json()["entry_override_at"])
        self.assertEqual(resp.json()["entry_override_reason"], "Signed")

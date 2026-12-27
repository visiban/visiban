"""#446: ``GET /boards/{id}/timeline/``, the board's merged activity feed.

Pins the merge order and cursor paging across the three sources, every filter,
who can read it, what a deleted card still shows, that a linked card on another
board stays hidden, that an entry equals the card timeline's, and a constant
query count.
"""
import base64
import datetime
import json

from django.db import connection
from django.test import SimpleTestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import PersonalAccessToken, User
from boards.models import (
    Board, BoardMembership, Card, CardActivity, CardBlock, CardGateTransition, CardMovement, CardParentLink,
    Column, Swimlane,
)
from boards.services import timeline as service
from boards.tests.test_stages import _StageBase
from groups.models import Group, GroupMembership

T0 = datetime.datetime(2026, 5, 10, 12, 0, tzinfo=datetime.timezone.utc)


class _BoardTimelineBase(_StageBase):
    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/timeline/"
        self.lane2 = Swimlane.objects.create(board=self.board, name="Lane 2", position=1)
        self.other_user = User.objects.create_user(username="other446", password="pw", email="other446@example.com")
        BoardMembership.objects.create(board=self.board, user=self.other_user, role="member")
        self.card2 = Card.objects.create(
            board=self.board, column=self.plain, swimlane=self.lane2, title="Second", created_by=self.user,
        )

    def get(self, params=None, client=None):
        resp = (client or self.client).get(self.url, params or {})
        self.assertEqual(resp.status_code, 200, getattr(resp, "data", None))
        return resp.json()

    def keys(self, params=None):
        return [(e["kind"], e["id"]) for e in self.get(params)["results"]]

    def movement(self, at=T0, card=None, by=None, movement_type="move"):
        row = CardMovement.objects.create(
            card=card or self.card, from_column=self.plain, from_column_name="Backlog",
            to_column=self.done, to_column_name="Done", moved_by=by or self.user, movement_type=movement_type,
        )
        CardMovement.objects.filter(pk=row.pk).update(moved_at=at)
        return "move", row.pk

    def activity(self, event_type="priority_change", at=T0, card=None, by=None, **extra):
        row = CardActivity.objects.create(
            card=card or self.card, event_type=event_type, actor=by or self.user, **extra,
        )
        CardActivity.objects.filter(pk=row.pk).update(created_at=at)
        return "activity", row.pk

    def gate(self, at=T0, card=None, by=None, **extra):
        row = CardGateTransition(
            card=card or self.card, column=self.stage, column_name="Build", kind="pass", from_index=0, to_index=1,
            actor=by or self.user, created_at=at, **extra,
        )
        row.save()
        return "gate", row.pk

    def walk(self, limit, params=None, between=None):
        """Every key over all pages; ``between(page_number)`` runs after each page."""
        seen, cursor, page = [], None, 0
        while True:
            body = self.get({**(params or {}), "limit": limit, **({"cursor": cursor} if cursor else {})})
            seen += [(e["kind"], e["id"]) for e in body["results"]]
            cursor = body["next_cursor"]
            page += 1
            if cursor is None:
                return seen
            self.assertLess(page, 100, "paging does not end")
            if between:
                between(page)


class OrderAndPagingTests(_BoardTimelineBase):
    def _tied_rows(self):
        """Three rows of each source at one instant, with one older and one newer row."""
        older = self.activity(at=T0 - datetime.timedelta(hours=1))
        newer = self.gate(at=T0 + datetime.timedelta(hours=1))
        moves = [self.movement() for _ in range(3)]
        gates = [self.gate() for _ in range(3)]
        activities = [self.activity() for _ in range(3)]
        return [newer, *moves[::-1], *gates[::-1], *activities[::-1], older]

    def test_newest_first_then_source_then_newest_id(self):
        expected = self._tied_rows()
        self.assertEqual(self.keys(), expected)

    def test_every_page_size_walks_ties_without_repeat_or_skip(self):
        expected = self._tied_rows()
        for limit in (1, 2, 3, 4, 7, len(expected)):
            with self.subTest(limit=limit):
                self.assertEqual(self.walk(limit), expected)

    def test_next_cursor_is_null_on_an_exactly_full_last_page(self):
        self.movement()
        self.gate()
        self.assertIsNone(self.get({"limit": 2})["next_cursor"])
        self.assertIsNotNone(self.get({"limit": 1})["next_cursor"])

    def test_the_cursor_survives_its_row_being_purged(self):
        expected = self._tied_rows()

        def purge(page):
            kind, pk = expected[page - 1]
            model = {"move": CardMovement, "gate": CardGateTransition, "activity": CardActivity}[kind]
            model.objects.filter(pk=pk)._raw_delete("default")

        self.assertEqual(self.walk(1, between=purge), expected)

    def test_a_row_written_after_page_one_does_not_shift_page_two(self):
        expected = self._tied_rows()
        self.assertEqual(
            self.walk(4, between=lambda page: self.movement(at=T0 + datetime.timedelta(days=page))), expected,
        )

    def test_empty_board(self):
        self.assertEqual(self.get(), {"results": [], "next_cursor": None})

    def test_a_gate_crossed_by_a_move_is_not_listed_twice(self):
        move = self.movement()
        self.gate(movement_id=move[1])
        self.assertEqual(self.keys(), [move])


class FilterTests(_BoardTimelineBase):
    def test_event_type_groups_and_their_union(self):
        rows = {
            "move": self.movement(),
            "archived": self.movement(movement_type="archived"),
            "unarchived": self.movement(movement_type="unarchived"),
            "gate": self.gate(),
            "comment": self.activity("comment_added"),
            "priority": self.activity("priority_change"),
            "blocked": self.activity("blocked", to_value="vendor"),
            "unblocked": self.activity("unblocked"),
            "category": self.activity("block_category_changed"),
            "until": self.activity("block_until_changed"),
            "checklist": self.activity("checklist_item_added"),
            "attachment": self.activity("reference_added"),
            "system": self.activity("override_used"),
        }
        block = ["blocked", "unblocked", "category", "until"]
        for param, names in {
            "move": ["move", "archived", "unarchived"],
            "archive": ["archived", "unarchived"],
            "move,archive": ["move", "archived", "unarchived"],
            "gate": ["gate"],
            "comment": ["comment"],
            "block": block,
            "field": ["priority", *block],
            "field,block": ["priority", *block],
            "checklist": ["checklist"],
            "attachment": ["attachment"],
            "system": ["system"],
            "archive, comment": ["archived", "unarchived", "comment"],
            "": list(rows),
        }.items():
            with self.subTest(event_types=param):
                self.assertCountEqual(self.keys({"event_types": param}), [rows[n] for n in names])

    def test_block_group_is_part_of_field(self):
        self.assertLessEqual(set(service.BLOCK_EVENT_TYPES), set(service.ACTIVITY_GROUPS["field"]))

    def test_actor(self):
        mine = [self.movement(), self.gate(), self.activity()]
        theirs = [f(by=self.other_user) for f in (self.movement, self.gate, self.activity)]
        self.assertEqual(self.keys({"actor_id": self.other_user.pk}), theirs)
        self.assertEqual(self.keys({"actor_id": self.user.pk}), mine)
        self.assertEqual(self.keys({"actor_id": 0}), [])

    def test_swimlane_is_the_cards_current_one(self):
        first = [self.movement(), self.gate(), self.activity()]
        second = [f(card=self.card2) for f in (self.movement, self.gate, self.activity)]
        self.assertEqual(self.keys({"swimlane_id": self.lane2.pk}), second)
        Card.objects.filter(pk=self.card.pk).update(swimlane=self.lane2)
        self.assertEqual(self.keys({"swimlane_id": self.lane.pk}), [])
        self.assertCountEqual(self.keys({"swimlane_id": self.lane2.pk}), first + second)

    def test_day_bounds_are_inclusive_days_in_the_boards_zone(self):
        """May 10 in Tokyo is 15:00Z on the 9th up to, not including, 15:00Z on the 10th."""
        Board.objects.filter(pk=self.board.pk).update(time_zone="Asia/Tokyo")
        start = datetime.datetime(2026, 5, 9, 15, 0, tzinfo=datetime.timezone.utc)
        second = datetime.timedelta(seconds=1)
        for make in (self.movement, self.gate, self.activity):
            with self.subTest(make=make.__name__):
                before = make(at=start - second)
                first = make(at=start)
                last = make(at=start + datetime.timedelta(days=1) - second)
                after = make(at=start + datetime.timedelta(days=1))
                kinds = {"event_types": {"movement": "move", "activity": "field"}.get(make.__name__, "gate")}
                self.assertEqual(self.keys({**kinds, "since": "2026-05-10", "until": "2026-05-10"}), [last, first])
                self.assertEqual(self.keys({**kinds, "since": "2026-05-10"}), [after, last, first])
                self.assertEqual(self.keys({**kinds, "until": "2026-05-10"}), [last, first, before])

    def test_extreme_days_are_accepted(self):
        row = self.movement()
        self.assertEqual(self.keys({"since": "0001-01-01", "until": "9999-12-31"}), [row])

    def test_filters_combine_and_page(self):
        expected = [
            f(card=self.card2, by=self.other_user) for f in (self.movement, self.gate, self.activity)
        ]
        self.movement(card=self.card2)
        self.activity(by=self.other_user)
        self.assertEqual(
            self.walk(1, {"actor_id": self.other_user.pk, "swimlane_id": self.lane2.pk}), expected,
        )

    def test_bad_parameters_are_coded_400s(self):
        token = service.encode_cursor(service.Cursor(T0, 1, 5))
        for params, needle in (
            ({"event_types": "move,bogus"}, "bogus"),
            ({"actor_id": "x"}, "actor_id"),
            ({"actor_id": str(2**63)}, "actor_id"),
            ({"swimlane_id": "1.5"}, "swimlane_id"),
            ({"since": "yesterday"}, "since"),
            ({"until": "2026-02-30"}, "until"),
            ({"limit": "x"}, "limit"),
            ({"limit": "0"}, "limit"),
            ({"limit": "-1"}, "limit"),
            ({"limit": "201"}, "limit"),
            ({"cursor": "nope"}, "cursor"),
            ({"cursor": token + "="}, "cursor"),
            ({"cursor": "\x00"}, "cursor"),
        ):
            with self.subTest(params=params):
                resp = self.client.get(self.url, params)
                self.assertEqual(resp.status_code, 400, resp.data)
                self.assertEqual(resp.json()["code"], "invalid_query_param")
                self.assertIn(needle, resp.json()["detail"])
        self.get({"limit": 200, "cursor": token})


class CursorTokenTests(SimpleTestCase):
    def _token(self, body):
        return base64.urlsafe_b64encode(body.encode()).decode().rstrip("=")

    def test_round_trip(self):
        for ts in (T0, T0.replace(microsecond=123456), datetime.datetime(1969, 12, 31, tzinfo=datetime.timezone.utc)):
            cursor = service.Cursor(ts, 2, 2**63 - 1)
            self.assertEqual(service.decode_cursor(service.encode_cursor(cursor)), cursor)

    def test_anything_else_is_refused(self):
        for token in (
            "", "a", "é", "x" * 65, self._token("1.1"), self._token("1.3.1"), self._token("1.1.0"),
            self._token("01.1.1"), self._token("-0.1.1"), self._token("1.1.-1"), self._token(f"1.1.{2**63}"),
            self._token("999999999999999999.1.1"), self._token("1.1.1\n"), self._token("\u0661.1.1"),
        ):
            with self.subTest(token=token), self.assertRaises(service.InvalidCursor):
                service.decode_cursor(token)


class AccessTests(_BoardTimelineBase):
    def _client(self, user):
        client = APIClient()
        if user:
            client.force_authenticate(user)
        return client

    def test_viewer_reads_what_an_admin_reads(self):
        self.movement()
        self.activity("override_used", item_text="because")
        self.activity("blocked", to_value="vendor")
        viewer = User.objects.create_user(username="viewer446", password="pw")
        BoardMembership.objects.create(board=self.board, user=viewer, role="viewer")
        self.assertEqual(self.get(client=self._client(viewer)), self.get())

    def test_non_member_404_and_anonymous_refused(self):
        self.movement()
        stranger = self._client(User.objects.create_user(username="stranger446", password="pw"))
        refused = stranger.get(self.url)
        missing = stranger.get("/api/v1/boards/999999999/timeline/")
        self.assertEqual((refused.status_code, missing.status_code), (404, 404))
        # Refused before the parameters are read, and never told apart from a board that is not there.
        self.assertEqual(refused.json(), missing.json())
        self.assertEqual(stranger.get(self.url, {"cursor": "nope"}).status_code, 404)
        self.assertIn(self._client(None).get(self.url).status_code, (401, 403))

    def test_a_role_from_the_boards_group_reads_it(self):
        group = Group.objects.create(name="G446", owner=self.user)
        Board.objects.filter(pk=self.board.pk).update(group=group)
        member = User.objects.create_user(username="group446", password="pw")
        self.assertEqual(self._client(member).get(self.url).status_code, 404)
        GroupMembership.objects.create(group=group, user=member, role=GroupMembership.Role.VIEWER)
        self.movement()
        self.assertEqual(len(self.get(client=self._client(member))["results"]), 1)

    def test_the_shared_account_and_token_gates_apply(self):
        pending = User.objects.create_user(username="pending446", password="pw")
        pending.must_change_password = True
        pending.save(update_fields=["must_change_password"])
        BoardMembership.objects.create(board=self.board, user=pending, role="admin")
        self.assertEqual(self._client(pending).get(self.url).status_code, 403)
        for scopes, status in ((["read"], 200), ([], 403)):
            _, raw = PersonalAccessToken.generate(self.user, "t", scopes=scopes)
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
            self.assertEqual(client.get(self.url).status_code, status, scopes)

    def test_read_only(self):
        for method in ("post", "put", "patch", "delete"):
            self.assertEqual(getattr(self.client, method)(self.url).status_code, 405, method)

    def test_a_move_row_left_behind_by_a_card_now_on_another_board_is_hidden(self):
        """Nothing in the app leaves one; a script that re-homes a card could."""
        row = self.movement()
        board = Board.objects.create(name="Elsewhere", owner=self.user)
        Card.objects.filter(pk=self.card.pk).update(board=board, title="Secret")
        self.assertTrue(CardMovement.objects.filter(pk=row[1], board=self.board).exists())
        self.assertEqual(self.keys(), [])

    def test_other_boards_rows_never_appear(self):
        board = Board.objects.create(name="Elsewhere", owner=self.user)
        column = Column.objects.create(board=board, name="X", position=0)
        lane = Swimlane.objects.create(board=board, name="Y", position=0)
        card = Card.objects.create(board=board, column=column, swimlane=lane, title="Secret", created_by=self.user)
        foreign = [f(card=card) for f in (self.movement, self.gate, self.activity)]
        own = self.movement()
        # A hard-deleted card's movement has no card to scope by, only its own board.
        gone = Card.objects.create(board=board, column=column, swimlane=lane, title="Gone", created_by=self.user)
        _, orphan = self.movement(card=gone)
        gone.delete()
        self.assertTrue(CardMovement.objects.filter(pk=orphan, board=board, card__isnull=True).exists())
        for params in ({}, {"actor_id": self.user.pk}, {"since": "2026-01-01"}):
            self.assertEqual(self.keys(params), [own])
        self.assertEqual(self.keys({"swimlane_id": lane.pk}), [])
        # The same when rows without a board turn the card-join branch on.
        CardMovement.objects.filter(pk__in=[own[1], foreign[0][1]]).update(board=None)
        CardActivity.objects.filter(pk=foreign[2][1]).update(board=None)
        self.assertEqual(self.keys(), [own])

    def test_actor_carries_no_email(self):
        self.activity(by=self.other_user)
        body = self.get()
        self.assertEqual(body["results"][0]["actor"]["username"], "other446")
        self.assertNotIn("other446@example.com", json.dumps(body))

    def test_a_link_to_a_card_on_another_board_names_nothing(self):
        board = Board.objects.create(name="Hidden board", owner=self.other_user)
        column = Column.objects.create(board=board, name="X", position=0)
        lane = Swimlane.objects.create(board=board, name="Y", position=0)
        hidden = Card.objects.create(
            board=board, column=column, swimlane=lane, title="Hidden parent", created_by=self.other_user,
        )
        CardParentLink.objects.create(parent=hidden, child=self.card, created_by=self.user)
        self.activity("parent_linked")
        body = self.get()
        self.assertEqual(body["results"][0]["event_type"], "parent_linked")
        for secret in ("Hidden", hidden.uid):
            self.assertNotIn(secret, json.dumps(body))


class EntryTests(_BoardTimelineBase):
    def _seed_block(self):
        CardBlock.objects.create(
            card=self.card, board=self.board, blocked_at=T0 - datetime.timedelta(hours=2),
            unblocked_at=T0 - datetime.timedelta(seconds=1), reason="vendor",
        )

    def test_entries_equal_the_card_timelines(self):
        self._seed_block()
        self.movement(movement_type="archived")
        self.movement()
        self.gate(reason="ready")
        self.activity("unblocked", from_value="vendor")
        self.activity("comment_added")
        self.activity("checklist_item_assigned", item_text="Call", to_value="x")
        self.activity("override_used", item_text="r", column_name="Build", assigned_by=self.other_user)
        board_entries = self.get()["results"]
        card_entries = self.client.get(
            f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/timeline/",
        ).json()["results"]
        self.assertEqual(len(board_entries), 7)
        card = {"id": self.card.pk, "uid": self.card.uid, "title": "C", "archived": False, "deleted": False}
        self.assertEqual(board_entries, [{**e, "card": card} for e in card_entries])
        unblocked = next(e for e in board_entries if e["event_type"] == "unblocked")
        self.assertEqual(unblocked["data"]["block_duration_seconds"], 7199)

    def test_block_durations_do_not_mix_cards(self):
        self._seed_block()
        self.activity("unblocked", card=self.card2)
        self.assertIsNone(self.get()["results"][0]["data"]["block_duration_seconds"])

    def test_a_live_card_shows_its_current_title_and_archive_state(self):
        self.movement()
        Card.objects.filter(pk=self.card.pk).update(title="Renamed", archived_at=timezone.now())
        card = self.get()["results"][0]["card"]
        self.assertEqual((card["title"], card["archived"], card["deleted"]), ("Renamed", True, False))

    def test_a_deleted_card_keeps_its_moves_only(self):
        move = self.movement()
        self.gate()
        self.activity("title_change", from_value="old", to_value="new")
        uid = self.card.uid
        self.card.delete()
        (entry,) = self.get()["results"]
        self.assertEqual((entry["kind"], entry["id"]), move)
        self.assertEqual(entry["card"], {"id": None, "uid": uid, "title": "C", "archived": False, "deleted": True})
        self.assertEqual(self.keys({"swimlane_id": self.lane.pk}), [])

    def test_rows_an_older_release_wrote_without_a_board_are_included(self):
        move, activity = self.movement(), self.activity()
        CardMovement.objects.update(board=None)
        CardActivity.objects.update(board=None)
        self.assertEqual(self.keys(), [move, activity])


class QueryCountTests(_BoardTimelineBase):
    def _count(self, limit):
        with CaptureQueriesContext(connection) as ctx:
            body = self.get({"limit": limit})
        self.assertEqual(len(body["results"]), limit)
        self.assertEqual({e["kind"] for e in body["results"]}, {"move", "gate", "activity"})
        return len(ctx)

    def test_constant_in_page_size(self):
        cards = [self.card, self.card2]
        for i in range(40):
            at = T0 - datetime.timedelta(minutes=i)
            by = [self.user, self.other_user][i % 2]
            self.movement(at=at, card=cards[i % 2], by=by)
            self.gate(at=at, card=cards[i % 2], by=by)
            self.activity("unblocked", at=at, card=cards[i % 2], by=by)
        with CaptureQueriesContext(connection) as access:
            # Refused right after the access check, so this counts that check alone.
            self.client.get(self.url, {"limit": "0"})
        small = self._count(10)
        self.assertEqual(small, self._count(100))
        self.assertLessEqual(small - len(access), 9)

"""GET /api/v1/cards/dimension-plans/mine/ — the caller's open checks across boards (#3497).

Covers which checks are listed (the matrix's open rule, whoever the card is
assigned to), what is left out, the access rule (a check on a board the caller
cannot open is never listed or counted), order, the cap with a full ``count``,
the absent-input guards (#1075), the row shape and a flat query count.
"""
import datetime
from unittest import mock

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from accounts.authentication import SCOPE_READ
from accounts.models import PersonalAccessToken, User
from boards.models import (
    Board, BoardMembership, Card, CardDimensionPlan, Column, CustomFieldDefinition,
    CustomFieldValue, Swimlane, SwimlaneTrackException,
)
from boards.services import owned_dimension_plans
from boards.services.owned_dimension_plans import MY_DIMENSION_PLANS_LIMIT

URL = "/api/v1/cards/dimension-plans/mine/"
MINE_URL = "/api/v1/cards/mine/"
CHOICES = ["In review", "Approved", "Waived", "Odd"]
RESOLUTIONS = {"In review": "open", "Approved": "satisfied", "Waived": "not_applicable"}


def _board(owner, name="Board", group=None, **kw):
    board = Board.objects.create(name=name, owner=owner, group=group, **kw)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    board.todo = Column.objects.create(board=board, name="To do", position=0, allow_card_creation=True)
    board.done = Column.objects.create(board=board, name="Done", position=1, is_done=True)
    board.lane = Swimlane.objects.create(board=board, name="General", position=0)
    return board


def _dim(board, name="Security", position=0):
    return CustomFieldDefinition.objects.create(
        board=board, name=name, field_type=CustomFieldDefinition.FieldType.DROPDOWN, choices_json=CHOICES,
        position=position, is_dimension=True, choice_resolutions=RESOLUTIONS,
    )


def _card(board, title="Card", column=None, **kw):
    kw.setdefault("swimlane", board.lane)
    return Card.objects.create(
        board=board, column=column or board.todo, created_by=board.owner, title=title, position=0, **kw,
    )


def _check(card, field, owner, value=None, target=None, next_action=""):
    if value is not None:
        CustomFieldValue.objects.create(card=card, field_definition=field, value=value)
    return CardDimensionPlan.objects.create(
        card=card, field_definition=field, owner=owner, target_date=target, next_action=next_action,
    )


def _titles(r):
    return [row["card"]["title"] for row in r.data["results"]]


class _Base(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="x")
        self.sam = User.objects.create_user(username="sam", password="x")
        self.board = _board(self.owner, name="Design")
        BoardMembership.objects.create(board=self.board, user=self.sam, role=BoardMembership.Role.MEMBER)
        self.security = _dim(self.board)
        self.client = APIClient()
        self.client.force_authenticate(self.sam)

    def assertListed(self, titles, user=None):
        """Exactly these cards' checks are listed, and ``count`` agrees."""
        if user is not None:
            self.client.force_authenticate(user)
        r = self.client.get(URL)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(_titles(r), titles)
        self.assertEqual(r.data["count"], len(titles))
        return r


class MyChecksListedTests(_Base):
    def test_row_shape(self):
        """The whole public row: no plan id, owner or assignee."""
        card = _card(self.board, "Ship it", assignee=self.owner)
        _check(card, self.security, self.sam, "In review", datetime.date(2030, 1, 2), "Chase legal")
        r = self.assertListed(["Ship it"])
        self.assertEqual(set(r.data), {"count", "results"})
        self.assertEqual(r.json()["results"][0], {
            "field": {"id": self.security.pk, "name": "Security"},
            "value": "In review",
            "next_action": "Chase legal",
            "target_date": "2030-01-02",
            "card": {"id": card.pk, "uid": card.uid, "title": "Ship it"},
            "board": {"id": self.board.pk, "uid": self.board.uid, "name": "Design"},
            "column": {"id": self.board.todo.pk, "name": "To do"},
        })

    def test_listed_whoever_the_card_is_assigned_to(self):
        for title, assignee in (("Theirs", self.owner), ("Nobody's", None), ("Mine", self.sam)):
            _check(_card(self.board, title, assignee=assignee), self.security, self.sam, "In review")
        self.assertListed(["Theirs", "Nobody's", "Mine"])

    def test_not_set_is_open_and_reads_null(self):
        _check(_card(self.board, "Unset"), self.security, self.sam)
        # No writer stores "", but the matrix reads it as not set, so this does too.
        _check(_card(self.board, "Blank"), self.security, self.sam, "")
        r = self.assertListed(["Unset", "Blank"])
        self.assertEqual([row["value"] for row in r.data["results"]], [None, None])

    def test_unmapped_choice_is_open(self):
        _check(_card(self.board, "Odd one"), self.security, self.sam, "Odd")
        r = self.assertListed(["Odd one"])
        self.assertEqual(r.data["results"][0]["value"], "Odd")

    def test_two_checks_on_one_card_are_two_rows(self):
        legal = _dim(self.board, "Legal", position=1)
        card = _card(self.board, "Both")
        _check(card, legal, self.sam)
        _check(card, self.security, self.sam)
        r = self.assertListed(["Both", "Both"])
        self.assertEqual([row["field"]["name"] for row in r.data["results"]], ["Security", "Legal"])


class MyChecksLeftOutTests(_Base):
    def setUp(self):
        super().setUp()
        _check(_card(self.board, "Open"), self.security, self.sam, "In review")

    def test_done_and_not_applicable_values(self):
        _check(_card(self.board, "Approved"), self.security, self.sam, "Approved")
        _check(_card(self.board, "Waived"), self.security, self.sam, "Waived")
        self.assertListed(["Open"])

    def test_not_applicable_by_swimlane(self):
        exempt = Swimlane.objects.create(board=self.board, name="Internal", position=1)
        SwimlaneTrackException.objects.create(swimlane=exempt, field_definition=self.security)
        legal = _dim(self.board, "Legal", position=1)
        card = _card(self.board, "Exempt", swimlane=exempt)
        _check(card, self.security, self.sam, "In review")
        self.assertListed(["Open"])
        # The exception is per dimension: another one on the same card still counts.
        _check(card, legal, self.sam)
        self.assertListed(["Open", "Exempt"])

    def test_archived_card_and_done_column(self):
        _check(_card(self.board, "Archived", archived_at=timezone.now()), self.security, self.sam)
        _check(_card(self.board, "Finished", column=self.board.done), self.security, self.sam)
        self.assertListed(["Open"])

    def test_other_peoples_and_unowned_checks(self):
        _check(_card(self.board, "Owner's", assignee=self.sam), self.security, self.owner, "In review")
        _check(_card(self.board, "Unowned", assignee=self.sam), self.security, None, next_action="Ask")
        self.assertListed(["Open"])

    def test_board_that_hides_its_dimensions_section(self):
        Board.objects.filter(pk=self.board.pk).update(card_sections={"dimensions": False})
        self.assertListed([])
        # A stored map without the key means on, as everywhere else.
        Board.objects.filter(pk=self.board.pk).update(card_sections={"files": False})
        self.assertListed(["Open"])

    def test_field_that_is_no_longer_a_dimension(self):
        CustomFieldDefinition.objects.filter(pk=self.security.pk).update(is_dimension=False)
        self.assertListed([])


class MyChecksAccessTests(_Base):
    def test_board_the_owner_was_never_a_member_of(self):
        """IDOR: owner_id alone never admits a check."""
        private = _board(self.owner, name="Private")
        _check(_card(private, "Not yours"), _dim(private), self.sam)
        self.assertListed([])

    def test_removed_member_loses_list_and_count(self):
        _check(_card(self.board, "Mine"), self.security, self.sam)
        self.assertListed(["Mine"])
        BoardMembership.objects.filter(board=self.board, user=self.sam).delete()
        self.assertListed([])

    def test_field_of_another_board_is_not_named(self):
        """A plan whose field is on a board the caller cannot open, as after a
        card is moved in the Django admin, does not leak that field's name."""
        private = _board(self.owner, name="Private")
        _check(_card(self.board, "Moved here"), _dim(private, "Secret audit"), self.sam)
        self.assertListed([])

    def test_viewer(self):
        vic = User.objects.create_user(username="vic", password="x")
        BoardMembership.objects.create(board=self.board, user=vic, role=BoardMembership.Role.VIEWER)
        _check(_card(self.board, "Viewer's"), self.security, vic)
        _check(_card(self.board, "Sam's"), self.security, self.sam)
        self.assertListed(["Viewer's"], user=vic)

    def test_unknown_stored_role_grants_nothing(self):
        """Fails closed like get_board_role (Rule 9): a row with a bad role is no access."""
        _check(_card(self.board, "Mine"), self.security, self.sam)
        BoardMembership.objects.filter(board=self.board, user=self.sam).update(role="bogus")
        self.assertListed([])

    def test_group_member_and_descendant_group_member(self):
        from groups.models import Group, GroupMembership

        parent = Group.objects.create(name="P", owner=self.owner)
        child = Group.objects.create(name="C", owner=self.owner, parent=parent)
        board = _board(self.owner, name="Parent board", group=parent)
        field = _dim(board)
        direct = User.objects.create_user(username="direct", password="x")
        below = User.objects.create_user(username="below", password="x")
        GroupMembership.objects.create(group=parent, user=direct, role="member")
        GroupMembership.objects.create(group=child, user=below, role="member")
        _check(_card(board, "Direct's"), field, direct)
        _check(_card(board, "Below's"), field, below)
        self.assertListed(["Direct's"], user=direct)
        # Access flows down the tree, never up.
        self.assertListed([], user=below)

    def test_all_content_user(self):
        auditor = User.objects.create_user(username="auditor", password="x", can_access_all_content=True)
        _check(_card(self.board, "Anywhere"), self.security, auditor)
        self.assertListed(["Anywhere"], user=auditor)

    def test_query_parameters_are_ignored(self):
        _check(_card(self.board, "Owner's"), self.security, self.owner)
        _check(_card(self.board, "Mine"), self.security, self.sam)
        r = self.client.get(URL, {
            "owner": self.owner.pk, "assignee": self.owner.pk, "board": 0, "page_size": 0, "include_archived": "true",
        })
        self.assertEqual(_titles(r), ["Mine"])
        self.assertEqual(r.data["count"], 1)

    def test_row_that_changes_between_the_two_reads_is_dropped(self):
        """The full read is a later statement, so it checks every condition again."""
        elsewhere = _board(self.owner, name="Elsewhere")

        def move(card, plan, *, with_field):
            Card.objects.filter(pk=card.pk).update(
                board=elsewhere, column=elsewhere.todo, swimlane=elsewhere.lane)
            if with_field:
                CustomFieldDefinition.objects.filter(pk=plan.field_definition_id).update(board=elsewhere)

        changes = {
            "archived": lambda c, p: Card.objects.filter(pk=c.pk).update(archived_at=timezone.now()),
            "done": lambda c, p: Card.objects.filter(pk=c.pk).update(column=self.board.done),
            # With the field moved too, only the access check can drop the row.
            "moved": lambda c, p: move(c, p, with_field=True),
            "moved without its field": lambda c, p: move(c, p, with_field=False),
            "reassigned": lambda c, p: CardDimensionPlan.objects.filter(pk=p.pk).update(owner=self.owner),
            "no longer a dimension": lambda c, p: CustomFieldDefinition.objects.filter(
                pk=p.field_definition_id).update(is_dimension=False),
            "deleted": lambda c, p: CardDimensionPlan.objects.filter(pk=p.pk).delete(),
        }
        _check(_card(self.board, "Stays"), self.security, self.sam)
        real = owned_dimension_plans._candidates
        for position, (name, change) in enumerate(changes.items(), start=1):
            with self.subTest(name):
                card = _card(self.board, name)
                plan = _check(card, _dim(self.board, name, position=position), self.sam)

                def read_then_change(*args, change=change, card=card, plan=plan):
                    rows = real(*args)
                    self.assertIn(plan.pk, [row[0] for row in rows])
                    change(card, plan)
                    return rows

                with mock.patch.object(owned_dimension_plans, "_candidates", read_then_change):
                    self.assertListed(["Stays"])


class MyChecksOrderAndCapTests(_Base):
    def test_soonest_target_first_no_date_last(self):
        for title, day in (("None", None), ("Later", 9), ("Sooner", 1)):
            _check(_card(self.board, title), self.security, self.sam,
                   target=day and datetime.date(2030, 1, day))
        self.assertListed(["Sooner", "Later", "None"])

    def test_ties_go_by_card_then_field_position(self):
        first_by_position = _dim(self.board, "Legal", position=5)
        CustomFieldDefinition.objects.filter(pk=self.security.pk).update(position=6)
        a, b = _card(self.board, "A"), _card(self.board, "B")
        day = datetime.date(2030, 1, 1)
        for card in (b, a):
            for field in (self.security, first_by_position):
                _check(card, field, self.sam, target=day)
        r = self.assertListed(["A", "A", "B", "B"])
        self.assertEqual([row["field"]["name"] for row in r.data["results"]], ["Legal", "Security"] * 2)

    def test_cap_holds_and_done_checks_never_use_it_up(self):
        """More done checks than the cap, all dated before the open ones: a
        LIMIT applied before the open rule would return an empty page."""
        extra = 3
        total = MY_DIMENSION_PLANS_LIMIT + extra
        cards = Card.objects.bulk_create([
            Card(board=self.board, column=self.board.todo, swimlane=self.board.lane, created_by=self.owner,
                 title=f"{'done' if i < total else 'open'}{i}", position=i)
            for i in range(total * 2)
        ])
        CustomFieldValue.objects.bulk_create([
            CustomFieldValue(card=c, field_definition=self.security, value="Approved" if i < total else "In review")
            for i, c in enumerate(cards)
        ])
        CardDimensionPlan.objects.bulk_create([
            CardDimensionPlan(card=c, field_definition=self.security, owner=self.sam,
                              target_date=datetime.date(2030, 1, 1) + datetime.timedelta(days=i))
            for i, c in enumerate(cards)
        ])
        r = self.client.get(URL)
        self.assertEqual(r.data["count"], total)
        self.assertEqual(_titles(r), [f"open{i}" for i in range(total, total + MY_DIMENSION_PLANS_LIMIT)])


class MyChecksAbsentInputGuardTests(_Base):
    """#1075: without a usable principal the endpoint denies, never lists."""

    def setUp(self):
        super().setUp()
        _check(_card(self.board, "Mine"), self.security, self.sam)

    def _token(self, scopes):
        _, raw = PersonalAccessToken.generate(self.sam, "t", scopes=scopes)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        return client.get(URL)

    def test_anonymous_is_refused(self):
        r = APIClient().get(URL)
        self.assertIn(r.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertNotIn("results", r.data)

    def test_pending_forced_changes_are_refused(self):
        for flag in ("must_change_password", "must_change_username"):
            with self.subTest(flag):
                User.objects.filter(pk=self.sam.pk).update(
                    **{"must_change_password": False, "must_change_username": False, flag: True})
                client = APIClient()
                client.force_authenticate(User.objects.get(pk=self.sam.pk))
                self.assertEqual(client.get(URL).status_code, status.HTTP_403_FORBIDDEN)

    def test_token_with_read_lists_and_without_it_is_refused(self):
        r = self._token([SCOPE_READ])
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(_titles(r), ["Mine"])
        r = self._token([])
        self.assertIn(r.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_writes_are_not_allowed(self):
        for method in ("post", "put", "patch", "delete"):
            self.assertEqual(getattr(self.client, method)(URL).status_code, status.HTTP_405_METHOD_NOT_ALLOWED)


class MyChecksNeighborTests(_Base):
    def test_cards_mine_is_unchanged(self):
        """An owned check adds nothing to /cards/mine/: not a row, not a key, not the count."""
        mine = _card(self.board, "Assigned", assignee=self.sam)
        before = self.client.get(MINE_URL).json()
        _check(mine, self.security, self.sam, "In review")
        _check(_card(self.board, "Only my check", assignee=self.owner), self.security, self.sam)
        after = self.client.get(MINE_URL).json()
        self.assertEqual(after, before)
        self.assertEqual(after["count"], 1)

    def test_query_count_is_flat(self):
        """The same for one check on one board as for many on five, each with its own fields."""
        def count():
            self.client.get(URL)  # warm per-process caches out of the measurement
            with CaptureQueriesContext(connection) as ctx:
                r = self.client.get(URL)
            self.assertEqual(r.status_code, status.HTTP_200_OK)
            return len(ctx.captured_queries), r.data["count"]

        _check(_card(self.board, "One"), self.security, self.sam)
        small, _ = count()
        for b in range(4):
            board = _board(self.sam, name=f"B{b}")
            fields = [_dim(board, f"F{b}{i}", position=i) for i in range(b + 1)]
            for i in range(3):
                card = _card(board, f"{b}-{i}")
                for field in fields:
                    _check(card, field, self.sam, "In review")
        large, rows = count()
        self.assertEqual(rows, 1 + 3 * (1 + 2 + 3 + 4))
        self.assertEqual(small, large)
        self.assertLessEqual(large, 5)

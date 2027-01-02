"""``can_access_all_content`` is read by site admins only, on the member list and everywhere else.

Two people are listed on the board with the same role, and only one of them
holds all-content access. A reader who is not a site admin gets the same answer
for both, board admins included.
"""
import json

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardEvent, BoardMembership, Card, CardChecklist, Column, CustomFieldDefinition, Swimlane,
)
from boards.permissions import reads_all_content_access
from boards.serializers import BoardFullSerializer
from groups.models import Group, GroupMembership

KEY = "has_all_content_access"
R = BoardMembership.Role


def _api(user):
    api = APIClient()
    api.force_authenticate(user)
    return api


class _Board:
    def build(self):
        user = User.objects.create_user
        self.owner = user(username="sao_owner", password="pw")
        self.group = Group.objects.create(name="G", owner=self.owner)
        GroupMembership.objects.create(group=self.group, user=self.owner, role="admin")
        self.board = Board.objects.create(name="B", owner=self.owner, group=self.group)
        self.admin = user(username="sao_admin", password="pw")
        self.member = user(username="sao_member", password="pw")
        BoardMembership.objects.create(board=self.board, user=self.admin, role=R.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.member, role=R.MEMBER)
        # The pairs: same listed role, only the first of each has the access.
        self.pairs = {}
        for source in ("row", "odd", "group"):
            pair = [
                user(username=f"sao_{source}_{kind}", password="pw", can_access_all_content=kind == "wide")
                for kind in ("wide", "twin")
            ]
            for person in pair:
                if source == "group":
                    GroupMembership.objects.create(group=self.group, user=person, role="viewer")
                else:
                    BoardMembership.objects.create(
                        board=self.board, user=person, role=R.VIEWER if source == "row" else "legacy",
                    )
            self.pairs[source] = pair
        self.content_admin = user(username="sao_content", password="pw", can_access_all_content=True)
        self.panel_admin = user(username="sao_panel", password="pw", is_site_admin=True)
        BoardMembership.objects.create(board=self.board, user=self.panel_admin, role=R.MEMBER)
        self.column = Column.objects.create(board=self.board, name="C", position=0, allow_card_creation=True)
        self.lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        self.field = CustomFieldDefinition.objects.create(
            board=self.board, name="Team", field_type="text", is_dimension=True,
        )

    def card(self, assignee=None):
        return Card.objects.create(
            board=self.board, column=self.column, swimlane=self.lane, title="T", created_by=self.member,
            assignee=assignee, position=self.board.cards.count(),
        )

    def rows(self, reader):
        resp = _api(reader).get(f"/api/v1/boards/{self.board.pk}/full/")
        self.assertEqual(resp.status_code, 200, resp.content)
        return {m["user"]["id"]: m for m in resp.json()["members"]}


class MemberListTests(_Board, TestCase):
    def setUp(self):
        self.build()

    def test_site_admins_get_the_key_on_every_row(self):
        wide = {self.content_admin.pk, *(pair[0].pk for pair in self.pairs.values())}
        for reader in (self.content_admin, self.panel_admin):
            with self.subTest(reader=reader.username):
                rows = self.rows(reader)
                self.assertEqual({pk for pk, row in rows.items() if row[KEY]}, wide)
                self.assertTrue(all("is_active" in row for row in rows.values()))

    def test_every_other_reader_gets_no_key(self):
        for reader in (self.owner, self.admin, self.member, self.pairs["row"][1]):
            with self.subTest(reader=reader.username):
                rows = self.rows(reader)
                self.assertEqual([pk for pk, row in rows.items() if KEY in row], [])
                self.assertNotIn(self.content_admin.pk, rows)
                self.assertNotIn("site_admin", {row["role"] for row in rows.values()})

    def test_board_admins_keep_the_deactivated_flag(self):
        for reader in (self.owner, self.admin):
            self.assertTrue(all("is_active" in row for row in self.rows(reader).values()))

    def test_rows_of_a_pair_differ_only_by_who_they_are(self):
        for reader in (self.owner, self.admin, self.member):
            rows = self.rows(reader)
            for source, pair in self.pairs.items():
                with self.subTest(reader=reader.username, source=source):
                    wide, twin = (
                        {k: v for k, v in rows[p.pk].items() if k not in ("id", "user", "joined_at")} for p in pair
                    )
                    self.assertEqual(wide, twin)

    def test_an_absent_reader_or_role_gets_no_key(self):
        from boards.views._helpers import get_board_for_user

        board, _ = get_board_for_user(self.board.pk, self.owner)
        for context in ({}, {"request": None}, {"role": None}, {"role": "not-a-role"}):
            with self.subTest(context=context):
                rows = BoardFullSerializer(board, context=dict(context)).get_members(board)
                self.assertTrue(rows)
                self.assertEqual([r for r in rows if KEY in r], [])
                # is_active is for every reader, so an absent one gets it too (#1392, ADR 0037).
                self.assertTrue(all("is_active" in r for r in rows))

    def test_who_may_be_told(self):
        self.assertTrue(reads_all_content_access(self.content_admin))
        self.assertTrue(reads_all_content_access(self.panel_admin))
        for user in (self.owner, self.admin, None, object()):
            self.assertFalse(reads_all_content_access(user))


class MemberWriteTests(_Board, TestCase):
    """The add and update answer, the event it stores and the change feed never carry the key."""

    def setUp(self):
        self.build()

    def test_response_event_and_feed(self):
        wide, _ = self.pairs["row"]
        for caller in (self.admin, self.content_admin, self.panel_admin):
            if caller is self.panel_admin:
                BoardMembership.objects.filter(board=self.board, user=caller).update(role=R.ADMIN)
            for target, role in ((wide, R.VIEWER), (self.pairs["group"][0], R.MEMBER)):
                with self.subTest(caller=caller.username, target=target.username):
                    resp = _api(caller).post(
                        f"/api/v1/boards/{self.board.pk}/members/", {"user_id": target.pk, "role": role}, format="json",
                    )
                    self.assertIn(resp.status_code, (200, 201), resp.content)
                    self.assertNotIn(KEY, resp.json())
        events = BoardEvent.objects.filter(board_id=self.board.pk, event__startswith="member.")
        self.assertEqual(events.count(), 6)
        self.assertNotIn(KEY, json.dumps(list(events.values_list("data", flat=True))))
        for reader in (self.admin, self.content_admin):
            feed = _api(reader).get(f"/api/v1/boards/{self.board.pk}/events/", {"after": 0})
            self.assertEqual(feed.status_code, 200, feed.content)
            self.assertIn("member.updated", feed.content.decode())
            self.assertNotIn(KEY, feed.content.decode())


class AssigneeTests(_Board, TestCase):
    """Every path that takes an assignee answers the same for both people of a pair."""

    def setUp(self):
        self.build()

    def writes(self, caller, target):
        card = self.card()
        item = CardChecklist.objects.create(card=card, text="i", position=0, created_by=self.member)
        cards = f"/api/v1/boards/{self.board.pk}/cards/"
        new = {"title": "N", "column": self.column.pk, "swimlane": self.lane.pk}
        flagged = self.card(assignee=User.objects.get_or_create(username="sao_stranger")[0])
        calls = {
            "create": ("post", cards, {**new, "assignee_id": target.pk}),
            "update": ("patch", f"{cards}{card.pk}/", {"assignee_id": target.pk}),
            "item create": ("post", f"{cards}{card.pk}/checklist/", {"text": "x", "assignee_id": target.pk}),
            "item update": ("patch", f"{cards}{card.pk}/checklist/{item.pk}/", {"assignee_id": target.pk}),
            "plan": ("patch", f"{cards}{card.pk}/dimension-plans/{self.field.pk}/", {"owner_id": target.pk}),
        }
        out = {}
        for name, (method, path, body) in calls.items():
            resp = getattr(_api(caller), method)(path, body, format="json")
            out[name] = (resp.status_code, resp.content.decode().replace(str(target.pk), "ID") if resp.status_code == 400 else "")
        resp = _api(caller).post(
            "/api/v1/needs-reassignment/assign/", {"card_ids": [flagged.pk], "assignee_id": target.pk}, format="json",
        )
        out["bulk"] = (resp.status_code, [r["code"] for r in resp.json()["results"]] if resp.status_code == 200 else "")
        return out

    def test_writes_judge_the_listed_role(self):
        for caller in (self.owner, self.admin, self.member):
            for source, (wide, twin) in self.pairs.items():
                with self.subTest(caller=caller.username, source=source):
                    got = self.writes(caller, wide)
                    self.assertEqual(got, self.writes(caller, twin))
                    self.assertEqual({got[k][0] for k in got if k != "bulk"}, {400})

    def test_a_site_admin_still_assigns_them(self):
        for source, (wide, twin) in self.pairs.items():
            with self.subTest(source=source):
                got = self.writes(self.content_admin, wide)
                self.assertLessEqual({code for code, _ in got.values()}, {200, 201}, got)
                self.assertEqual(got["bulk"], (200, [None]))
                self.assertEqual(self.writes(self.content_admin, twin)["update"][0], 400)

    def test_the_cue_and_the_queue_flag_both_alike(self):
        held = {p.pk: self.card(assignee=p).pk for pair in self.pairs.values() for p in pair}
        for path in (f"/api/v1/boards/{self.board.pk}/needs-reassignment/", "/api/v1/needs-reassignment/"):
            body = _api(self.admin).get(path).json()
            reasons = {r.get("card_id") or r["card"]["id"]: r["reason"] for r in body.get("cards") or body["results"]}
            for source, (wide, twin) in self.pairs.items():
                with self.subTest(path=path, source=source):
                    self.assertIsNotNone(reasons.get(held[twin.pk]))
                    self.assertEqual(reasons.get(held[wide.pk]), reasons[held[twin.pk]])

    def test_whoever_is_assigned_already_is_kept(self):
        wide = self.pairs["row"][0]
        card = self.card(assignee=wide)
        resp = _api(self.admin).patch(
            f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/", {"title": "New", "assignee_id": wide.pk}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        card.refresh_from_db()
        self.assertEqual((card.title, card.assignee_id), ("New", wide.pk))

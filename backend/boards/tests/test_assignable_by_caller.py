"""Who a caller may assign follows the member list that caller is shown.

A site admin may assign any assignable account. Anyone else may assign only
people on the board's member list. Whoever a card or item already has is kept.
"""
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardChecklist, CardDimensionPlan, Column, CustomFieldDefinition, Swimlane,
)
from boards.services.reassignment import reader_role_for
from boards.utils import assignable_ids_for

R = BoardMembership.Role


class AssignableByCallerTests(TestCase):
    def setUp(self):
        def user(name, role=None, **extra):
            u = User.objects.create_user(username=name, password="pw", **extra)
            if role:
                BoardMembership.objects.create(board=self.board, user=u, role=role)
            return u

        owner = User.objects.create_user(username="ab_owner", password="pw")
        self.board = Board.objects.create(name="B", owner=owner)
        self.admin = user("ab_admin", R.ADMIN)
        self.member = user("ab_member", R.MEMBER)
        self.site_admin = user("ab_site", is_site_admin=True, can_access_all_content=True)
        # On the instance, not on the board.
        self.wide = user("ab_wide", can_access_all_content=True)
        self.stranger = user("ab_stranger")
        # On the board with a viewer row.
        self.wide_viewer = user("ab_wide_viewer", R.VIEWER, can_access_all_content=True)
        self.column = Column.objects.create(board=self.board, name="C", position=0, allow_card_creation=True)
        self.lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        self.field = CustomFieldDefinition.objects.create(
            board=self.board, name="Team", field_type="text", is_dimension=True,
        )

    def card(self, assignee=None, title="Card"):
        return Card.objects.create(
            board=self.board, column=self.column, swimlane=self.lane, title=title,
            created_by=self.member, assignee=assignee, position=self.board.cards.count(),
        )

    def call(self, user, method, path, body):
        api = APIClient()
        api.force_authenticate(user)
        resp = getattr(api, method)(f"/api/v1/boards/{self.board.pk}/{path}", body, format="json")
        return resp

    def writes(self, user, target):
        """``{path: (status, body without the target's id)}`` of every write naming *target*."""
        card = self.card()
        item = CardChecklist.objects.create(card=card, text="i", position=0, created_by=self.member)
        base = {"title": "New", "column": self.column.pk, "swimlane": self.lane.pk}
        calls = {
            "card create": ("post", "cards/", {**base, "assignee_id": target.pk}),
            "card update": ("patch", f"cards/{card.pk}/", {"assignee_id": target.pk}),
            "item create": ("post", f"cards/{card.pk}/checklist/", {"text": "x", "assignee_id": target.pk}),
            "item update": ("patch", f"cards/{card.pk}/checklist/{item.pk}/", {"assignee_id": target.pk}),
            "plan": ("patch", f"cards/{card.pk}/dimension-plans/{self.field.pk}/", {"owner_id": target.pk}),
        }
        out = {}
        for name, call in calls.items():
            resp = self.call(user, *call)
            out[name] = (resp.status_code, resp.content.decode().replace(str(target.pk), "ID"))
        return out

    def test_accounts_off_the_board_get_one_answer_unless_the_caller_is_a_site_admin(self):
        for caller in (self.admin, self.member):
            with self.subTest(caller=caller.username):
                wide, stranger = self.writes(caller, self.wide), self.writes(caller, self.stranger)
                self.assertEqual(wide, stranger)
                self.assertEqual({code for code, _ in wide.values()}, {400})

    def test_a_site_admin_may_assign_any_assignable_account(self):
        codes = {name: code for name, (code, _) in self.writes(self.site_admin, self.wide).items()}
        self.assertTrue(all(code in (200, 201) for code in codes.values()), codes)
        self.assertEqual({code for code, _ in self.writes(self.site_admin, self.stranger).values()}, {400})

    def test_people_on_the_board_are_assignable(self):
        for caller, target in ((self.member, self.admin), (self.admin, self.member), (self.admin, self.wide_viewer)):
            with self.subTest(caller=caller.username, target=target.username):
                codes = {code for code, _ in self.writes(caller, target).values()}
                self.assertLessEqual(codes, {200, 201})
        # A member is shown a viewer row.
        self.assertEqual({code for code, _ in self.writes(self.member, self.wide_viewer).values()}, {400})

    def test_whoever_is_assigned_already_is_kept(self):
        for person in (self.wide, self.stranger):
            with self.subTest(person=person.username):
                card = self.card(assignee=person)
                item = CardChecklist.objects.create(
                    card=card, text="i", position=0, created_by=self.member, assignee=person,
                )
                CardDimensionPlan.objects.create(card=card, field_definition=self.field, owner=person)
                for path, body in (
                    (f"cards/{card.pk}/", {"title": "Renamed"}),
                    (f"cards/{card.pk}/", {"title": "Again", "assignee_id": person.pk}),
                    (f"cards/{card.pk}/checklist/{item.pk}/", {"text": "t", "assignee_id": person.pk}),
                    (f"cards/{card.pk}/dimension-plans/{self.field.pk}/", {"next_action": "n", "owner_id": person.pk}),
                ):
                    resp = self.call(self.member, "patch", path, body)
                    self.assertEqual(resp.status_code, 200, (path, resp.content))
                card.refresh_from_db()
                item.refresh_from_db()
                self.assertEqual((card.assignee_id, item.assignee_id), (person.pk, person.pk))

    def cue(self, user):
        return {
            r["card_id"]: r["reason"]
            for r in self.call(user, "get", "needs-reassignment/", None).json()["cards"]
        }

    def bulk(self, user, cards, target):
        api = APIClient()
        api.force_authenticate(user)
        resp = api.post(
            "/api/v1/needs-reassignment/assign/",
            {"card_ids": [c.pk for c in cards], "assignee_id": target.pk}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        return [r["code"] for r in resp.json()["results"]]

    def test_the_cue_and_the_bulk_assign_agree(self):
        held = {p.username: self.card(assignee=p) for p in (self.wide, self.stranger, self.wide_viewer)}
        wide, stranger, listed = held.values()
        self.assertEqual(self.cue(self.admin), {wide.pk: "no_access", stranger.pk: "no_access"})
        self.assertEqual(self.cue(self.site_admin), {stranger.pk: "no_access"})
        for target in (self.wide, self.stranger):
            self.assertEqual(self.bulk(self.admin, [wide, stranger], target), ["not_assignable"] * 2)
        self.assertEqual(self.bulk(self.site_admin, [wide, stranger], self.wide), ["not_flagged", None])
        # A card the admin's list shows can be reassigned from it.
        self.assertEqual(self.bulk(self.admin, [wide, listed], self.member), [None, "not_flagged"])

    def test_an_absent_caller_or_role_gets_the_narrowest_set(self):
        narrow = {self.board.owner_id, self.admin.pk, self.member.pk}
        for user, role in ((None, R.ADMIN), (None, None), (self.admin, None), (None, "site_admin"), (self.member, "x")):
            with self.subTest(user=user, role=role):
                self.assertEqual(assignable_ids_for(self.board, user, role), narrow)
        self.assertEqual(reader_role_for(None, "admin"), "admin")
        self.assertIsNone(reader_role_for(self.site_admin, None))

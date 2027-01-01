"""Who a caller may assign follows the member list that caller is shown.

A site admin may assign any assignable account. Anyone else may assign only
people on the board's member list. Whoever a card or item already has is kept.
"""
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardChecklist, CardDimensionPlan, Column, CustomFieldDefinition, Swimlane,
    SwimlaneTeamMember,
)
from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED
from boards.services.reassignment import AccessSnapshot, reader_role_for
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
        for caller, target in ((self.member, self.admin), (self.admin, self.member), (self.site_admin, self.wide_viewer)):
            with self.subTest(caller=caller.username, target=target.username):
                codes = {code for code, _ in self.writes(caller, target).values()}
                self.assertLessEqual(codes, {200, 201})
        # Everyone else is shown a viewer row, and it is judged as one.
        for caller in (self.member, self.admin):
            self.assertEqual({code for code, _ in self.writes(caller, self.wide_viewer).values()}, {400})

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

    def test_a_deactivated_account_is_not_assignable(self):
        gone = User.objects.create_user(username="ab_gone", password="pw", is_active=False)
        BoardMembership.objects.create(board=self.board, user=gone, role=R.MEMBER)
        for caller in (self.member, self.admin, self.site_admin):
            with self.subTest(caller=caller.username):
                writes = self.writes(caller, gone)
                self.assertEqual({code for code, _ in writes.values()}, {400}, writes)
                self.assertEqual(writes, self.writes(caller, self.stranger))
        # A card that has them keeps them.
        card = self.card(assignee=gone)
        resp = self.call(self.member, "patch", f"cards/{card.pk}/", {"title": "T", "assignee_id": gone.pk})
        self.assertEqual(resp.status_code, 200, resp.content)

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
        self.assertEqual(
            self.cue(self.admin), {wide.pk: "no_access", stranger.pk: "no_access", listed.pk: "view_only"},
        )
        self.assertEqual(self.cue(self.site_admin), {stranger.pk: "no_access"})
        for target in (self.wide, self.stranger, self.wide_viewer):
            self.assertEqual(self.bulk(self.admin, [wide, stranger], target), ["not_assignable"] * 2)
        self.assertEqual(self.bulk(self.site_admin, [wide, stranger], self.wide), ["not_flagged", None])
        # A card the admin's list shows can be reassigned from it.
        self.assertEqual(self.bulk(self.admin, [wide, listed], self.member), [None, None])

    def test_an_absent_caller_or_role_gets_the_narrowest_set(self):
        narrow = {self.board.owner_id, self.admin.pk, self.member.pk}
        for user, role in ((None, R.ADMIN), (None, None), (self.admin, None), (None, "site_admin"), (self.member, "x")):
            with self.subTest(user=user, role=role):
                self.assertEqual(assignable_ids_for(self.board, user, role), narrow)
        self.assertEqual(assignable_ids_for(self.board, self.site_admin, None), narrow)
        self.assertEqual(reader_role_for(None, "admin"), "admin")
        self.assertIsNone(reader_role_for(self.site_admin, None))

    def test_the_reader_role_agrees_with_the_assignable_set(self):
        plain = User.objects.create_user(username="ab_plain_site", password="pw", is_site_admin=True)
        board = Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).get(pk=self.board.pk)
        people = {u.pk for u in User.objects.all()}
        snapshot = AccessSnapshot([board], user_ids=people)
        for user in (plain, self.site_admin, self.admin):
            for role in (*R.values, "site_admin", None):
                with self.subTest(user=user.username, role=role):
                    reader = reader_role_for(user, role)
                    self.assertEqual(
                        {pk for pk in people if snapshot.reason_for_reader(board.pk, pk, reader) is None},
                        assignable_ids_for(board, user, role),
                    )


class AddChildAssigneeTests(TestCase):
    """Add child fills in someone the caller may assign on the child board, or nobody."""

    def setUp(self):
        self.owner = User.objects.create_user(username="ac_owner", password="pw")
        self.member = User.objects.create_user(username="ac_member", password="pw")
        self.admin = User.objects.create_user(username="ac_admin", password="pw")
        self.site_admin = User.objects.create_user(
            username="ac_site", password="pw", is_site_admin=True, can_access_all_content=True,
        )
        self.wide = User.objects.create_user(username="ac_wide", password="pw", can_access_all_content=True)
        self.wide_viewer = User.objects.create_user(username="ac_wv", password="pw", can_access_all_content=True)
        self.parent = Board.objects.create(name="Parent", owner=self.owner, cards_can_have_children=True)
        self.child = Board.objects.create(name="Child", owner=self.owner)
        for board in (self.parent, self.child):
            Column.objects.create(board=board, name="C", position=0, allow_card_creation=True)
            Swimlane.objects.create(board=board, name="L", position=0)
            BoardMembership.objects.create(board=board, user=self.member, role=R.MEMBER)
            BoardMembership.objects.create(board=board, user=self.admin, role=R.ADMIN)
        self.lane = self.parent.swimlanes.get()
        for user in (self.wide, self.wide_viewer):
            BoardMembership.objects.create(board=self.parent, user=user, role=R.MEMBER)
        BoardMembership.objects.create(board=self.child, user=self.wide_viewer, role=R.VIEWER)
        self.card = Card.objects.create(
            board=self.parent, column=self.parent.columns.get(), swimlane=self.lane, title="P",
            created_by=self.owner, position=0,
        )

    def team(self, *users):
        SwimlaneTeamMember.objects.filter(swimlane=self.lane).delete()
        for user in users:
            SwimlaneTeamMember.objects.create(swimlane=self.lane, user=user)

    def picks(self, caller):
        """``(the chooser's pick, the assignee Add child sets)``."""
        api = APIClient()
        api.force_authenticate(caller)
        url = f"/api/v1/boards/{self.parent.pk}/cards/{self.card.pk}/"
        options = api.get(f"{url}child-board-options/").json()
        offered = {b["id"]: b["default_assignee_id"] for b in options["boards"]}
        before = set(self.child.cards.values_list("pk", flat=True))
        resp = api.post(f"{url}children/", {"board_id": self.child.pk, "title": "c"}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        made = self.child.cards.exclude(pk__in=before).get()
        # With a child there, the board is also the fixed one.
        fixed = api.get(f"{url}child-board-options/").json()["fixed_board"]
        self.assertEqual(fixed["default_assignee_id"], made.assignee_id)
        made.delete()
        return offered[self.child.pk], made.assignee_id

    def test_the_pick_is_someone_the_caller_may_assign(self):
        cases = [
            # Not on the child board's member list.
            ((self.wide,), {self.member: None, self.admin: None, self.site_admin: self.wide}),
            # Listed there with a viewer row.
            ((self.wide_viewer,), {self.member: None, self.admin: None, self.site_admin: self.wide_viewer}),
            # The next member the caller may assign is taken.
            ((self.wide, self.member), {self.member: self.member, self.admin: self.member, self.site_admin: self.wide}),
        ]
        for team, expected in cases:
            self.team(*team)
            for caller, pick in expected.items():
                with self.subTest(team=[u.username for u in team], caller=caller.username):
                    pk = pick.pk if pick else None
                    self.assertEqual(self.picks(caller), (pk, pk))

    def test_a_site_admin_with_an_ordinary_board_role_gets_the_full_pick(self):
        caller = User.objects.create_user(username="ac_plain_site", password="pw", is_site_admin=True)
        for board in (self.parent, self.child):
            BoardMembership.objects.create(board=board, user=caller, role=R.MEMBER)
        self.team(self.wide)
        self.assertEqual(self.picks(caller), (self.wide.pk, self.wide.pk))

    def warned(self, caller):
        """``{user id: names of the child boards the lane's warning lists}``."""
        api = APIClient()
        api.force_authenticate(caller)
        resp = api.get(f"/api/v1/boards/{self.parent.pk}/swimlanes/{self.lane.pk}/default-team-access/")
        self.assertEqual(resp.status_code, 200, resp.content)
        return {m["id"]: [b["name"] for b in m["boards"]] for m in resp.json()["members"]}

    def test_the_lane_warning_follows_the_same_rule(self):
        Board.objects.filter(pk=self.parent.pk).update(default_child_board=self.child)
        plain = User.objects.create_user(username="ac_plain", password="pw")
        gone = User.objects.create_user(username="ac_gone", password="pw", is_active=False)
        for user in (plain, gone):
            BoardMembership.objects.create(board=self.parent, user=user, role=R.MEMBER)
        BoardMembership.objects.create(board=self.child, user=gone, role=R.MEMBER)
        self.team(self.wide, plain, self.member, gone)
        # Neither is on the child board, so a board admin reads the same for both.
        self.assertEqual(self.warned(self.admin), {u.pk: ["Child"] for u in (self.wide, plain, gone)})
        self.assertEqual(self.warned(self.site_admin), {u.pk: ["Child"] for u in (plain, gone)})

    def test_the_lane_warning_costs_the_same_for_a_larger_team(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        Board.objects.filter(pk=self.parent.pk).update(default_child_board=self.child)

        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.warned(self.admin)
            return len(ctx)

        self.team(self.member)
        before = count()
        more = [User.objects.create_user(username=f"ac_more{i}", password="pw") for i in range(4)]
        for user in more:
            BoardMembership.objects.create(board=self.parent, user=user, role=R.MEMBER)
        self.team(self.member, self.wide, *more)
        self.assertEqual(count(), before)

    def test_an_absent_caller_or_role_gets_the_narrowest_pick(self):
        from boards.services.swimlane_team import default_assignee_id

        self.team(self.wide, self.wide_viewer)
        for kwargs in ({}, {"caller": self.site_admin}, {"role": "site_admin"}, {"caller": None, "role": R.ADMIN}):
            with self.subTest(kwargs=kwargs):
                self.assertIsNone(default_assignee_id(self.lane, self.child, **kwargs))
        self.assertEqual(
            default_assignee_id(self.lane, self.child, caller=self.site_admin, role="site_admin"), self.wide.pk,
        )

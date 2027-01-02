"""A member update answers and broadcasts the role in effect, as the member list shows it."""
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardEvent, BoardMembership
from groups.models import Group, GroupMembership

R = BoardMembership.Role


class MemberUpdateEffectiveRoleTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="er_owner", password="pw")
        self.target = User.objects.create_user(username="er_target", password="pw")
        root = Group.objects.create(name="Root", owner=self.owner)
        self.group = Group.objects.create(name="Team", owner=self.owner, parent=root)
        self.board = Board.objects.create(name="B", owner=self.owner, group=self.group)
        self.row = BoardMembership.objects.create(board=self.board, user=self.target, role=R.MEMBER)
        self.root_row = GroupMembership.objects.create(group=root, user=self.target, role=GroupMembership.Role.ADMIN)

    def update(self, **body):
        api = APIClient()
        api.force_authenticate(self.owner)
        resp = api.post(f"/api/v1/boards/{self.board.pk}/members/", {"user_id": self.target.pk, **body}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        event = BoardEvent.objects.filter(board_id=self.board.pk).latest("pk")
        listed = {
            m["user"]["id"]: m["role"] for m in api.get(f"/api/v1/boards/{self.board.pk}/full/").json()["members"]
        }
        self.row.refresh_from_db()
        return resp.json()["role"], event.data["role"], listed[self.target.pk], self.row.role

    def test_a_group_admins_lower_row_reads_admin(self):
        self.assertEqual(self.update(is_moderator=True), ("admin", "admin", "admin", "member"))
        # The stored role sent back is not a change, and is answered the same way.
        self.assertEqual(self.update(role="member"), ("admin", "admin", "admin", "member"))

    def test_a_lower_row_still_decides_over_a_lower_group_role(self):
        self.root_row.role = GroupMembership.Role.VIEWER
        self.root_row.save(update_fields=["role"])
        self.assertEqual(self.update(is_moderator=True), ("member", "member", "member", "member"))

    def test_a_board_without_a_group(self):
        Board.objects.filter(pk=self.board.pk).update(group=None)
        self.assertEqual(self.update(is_moderator=True), ("member", "member", "member", "member"))

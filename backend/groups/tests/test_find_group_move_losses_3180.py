"""``find_group_move_losses`` lists who loses the group-move right (#3180)."""

import json
from io import StringIO

from django.core.management import call_command
from django.test import TestCase
from rest_framework.exceptions import PermissionDenied

from accounts.models import User
from groups.management.commands.find_group_move_losses import find_losses
from groups.models import Group, GroupMembership
from groups.serializers import check_parent_change

ADMIN = GroupMembership.Role.ADMIN
MEMBER = GroupMembership.Role.MEMBER


def _user(name, **extra):
    return User.objects.create_user(username=name, password="pw-3180-x!", email=f"{name}@example.com", **extra)


def _group(name, owner, parent=None, admins=()):
    group = Group.objects.create(name=name, owner=owner, parent=parent)
    GroupMembership.objects.get_or_create(group=group, user=owner, defaults={"role": ADMIN})
    for user in admins:
        GroupMembership.objects.update_or_create(group=group, user=user, defaults={"role": ADMIN})
    return group


class FindGroupMoveLossesTests(TestCase):
    def setUp(self):
        self.top_admin = _user("top_admin")
        self.sub_owner = _user("sub_owner")  # owns the subgroup, no admin on the parent
        self.co_admin = _user("co_admin")  # direct admin of the subgroup only
        self.root_owner = _user("root_owner")  # owns the subgroup AND admins its parent
        self.viewer = _user("just_member")
        self.all_content = _user("all_content", can_access_all_content=True)
        self.top = _group("Top", self.top_admin)
        # Affected: owner and a direct admin lack admin on the parent chain.
        self.affected = _group("Affected", self.sub_owner, parent=self.top, admins=[self.co_admin])
        GroupMembership.objects.create(group=self.affected, user=self.viewer, role=MEMBER)
        # Unaffected: its owner also admins the parent.
        GroupMembership.objects.create(group=self.top, user=self.root_owner, role=ADMIN)
        self.safe = _group("Safe", self.root_owner, parent=self.top)
        # All-content admin of a subgroup keeps the right.
        self.bypass = _group("Bypass", self.all_content, parent=self.top)

    def test_lists_owner_and_direct_admin_without_parent_admin(self):
        results = find_losses()
        self.assertEqual([r["group_id"] for r in results], [self.affected.id])
        users = {u["user_id"]: u for u in results[0]["users"]}
        self.assertEqual(set(users), {self.sub_owner.id, self.co_admin.id})
        self.assertTrue(users[self.sub_owner.id]["is_owner"])
        self.assertFalse(users[self.co_admin.id]["is_owner"])
        self.assertEqual(results[0]["parent_id"], self.top.id)

    def test_matches_the_real_permission_rule(self):
        """Every listed person is refused by the rule, every other candidate passes."""
        for user in (self.sub_owner, self.co_admin):
            with self.assertRaises(PermissionDenied):
                check_parent_change(None, Group.objects.get(pk=self.affected.pk), user)
        for group, user in ((self.safe, self.root_owner), (self.bypass, self.all_content)):
            check_parent_change(None, Group.objects.get(pk=group.pk), user)

    def test_top_level_group_is_never_listed(self):
        self.assertNotIn(self.top.id, [r["group_id"] for r in find_losses()])

    def test_member_without_admin_role_is_not_listed(self):
        ids = {u["user_id"] for r in find_losses() for u in r["users"]}
        self.assertNotIn(self.viewer.id, ids)

    def test_inactive_user_is_skipped(self):
        User.objects.filter(pk=self.co_admin.pk).update(is_active=False)
        ids = {u["user_id"] for r in find_losses() for u in r["users"]}
        self.assertEqual(ids, {self.sub_owner.id})

    def test_admin_of_the_direct_parent_is_unaffected(self):
        """Admin on the current parent keeps the right."""
        GroupMembership.objects.create(group=self.top, user=self.sub_owner, role=ADMIN)
        self.assertEqual([u["user_id"] for u in find_losses()[0]["users"]], [self.co_admin.id])

    def test_admin_only_on_the_grandparent_is_unaffected(self):
        """Admin on any ancestor, here two levels up, keeps the right (3 levels)."""
        grand_admin = _user("grand_admin")
        GroupMembership.objects.create(group=self.top, user=grand_admin, role=ADMIN)
        child = _group("Child", self.sub_owner, parent=self.affected, admins=[grand_admin])
        listed = {u["user_id"] for r in find_losses() if r["group_id"] == child.id for u in r["users"]}
        self.assertNotIn(grand_admin.id, listed)
        check_parent_change(None, Group.objects.get(pk=child.pk), grand_admin)

    def test_an_admin_in_between_is_listed_with_the_group_they_may_move_it_within(self):
        child = _group("Child", self.co_admin, parent=self.affected)
        leaf = _group("Leaf", self.co_admin, parent=child)
        rows = {r["group_id"]: {u["user_id"]: u for u in r["users"]} for r in find_losses()}
        affected = {"id": self.affected.id, "name": "Affected"}
        # sub_owner administers Affected, which is above both; co_admin does too.
        for group in (child, leaf):
            self.assertEqual(rows[group.id][self.sub_owner.id]["moves_within"], affected)
            self.assertEqual(rows[group.id][self.co_admin.id]["moves_within"], affected)
            self.assertNotIn(self.top_admin.id, rows[group.id])
        self.assertIsNone(rows[self.affected.id][self.sub_owner.id]["moves_within"])
        # The API answers the same: inside Affected yes, out of the tree no.
        fresh = Group.objects.get(pk=leaf.pk)
        check_parent_change(self.affected, fresh, self.sub_owner)
        with self.assertRaises(PermissionDenied):
            check_parent_change(self.top, fresh, self.sub_owner)
        out = StringIO()
        call_command("find_group_move_losses", stdout=out)
        self.assertIn(f"sub_owner (admin, may still move it within group {self.affected.id} 'Affected')", out.getvalue())

    def test_active_owner_without_admin_membership_is_listed(self):
        """Over-report direction: the owner is listed; the API denies them anyway."""
        GroupMembership.objects.filter(group=self.affected, user=self.sub_owner).delete()
        users = {u["user_id"]: u for r in find_losses() for u in r["users"]}
        self.assertIn(self.sub_owner.id, users)
        self.assertTrue(users[self.sub_owner.id]["is_owner"])
        with self.assertRaises(PermissionDenied):
            check_parent_change(None, Group.objects.get(pk=self.affected.pk), self.sub_owner)

    def test_inactive_owner_without_admin_membership_is_not_listed(self):
        GroupMembership.objects.filter(group=self.affected, user=self.sub_owner).delete()
        User.objects.filter(pk=self.sub_owner.pk).update(is_active=False)
        ids = {u["user_id"] for r in find_losses() for u in r["users"]}
        self.assertNotIn(self.sub_owner.id, ids)
        self.assertEqual(ids, {self.co_admin.id})

    def test_empty_database_and_flat_hierarchy(self):
        Group.objects.filter(parent__isnull=False).delete()
        self.assertEqual(find_losses(), [])

    def test_command_text_and_json_without_emails_and_read_only(self):
        before = (Group.objects.count(), GroupMembership.objects.count())
        out = StringIO()
        call_command("find_group_move_losses", stdout=out)
        text = out.getvalue()
        self.assertIn("sub_owner (owner)", text)
        self.assertIn("co_admin (admin)", text)
        self.assertIn("1 group(s) affected.", text)
        self.assertNotIn("@example.com", text)
        out = StringIO()
        call_command("find_group_move_losses", "--format", "json", stdout=out)
        data = json.loads(out.getvalue())
        self.assertEqual(data[0]["group_id"], self.affected.id)
        self.assertNotIn("@example.com", out.getvalue())
        self.assertEqual((Group.objects.count(), GroupMembership.objects.count()), before)

    def test_command_reports_none_when_nobody_loses_the_right(self):
        Group.objects.filter(pk=self.affected.pk).delete()
        out = StringIO()
        call_command("find_group_move_losses", stdout=out)
        self.assertIn("No group has a person", out.getvalue())

    def test_absent_actor_is_refused_by_the_shared_rule(self):
        """The rule this command mirrors denies when its input (the actor) is absent."""
        with self.assertRaises(PermissionDenied):
            check_parent_change(None, Group.objects.get(pk=self.affected.pk), None)

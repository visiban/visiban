"""A direct group role is never written below an inherited admin role (#3034).

Covers every writer of ``GroupMembership.role`` that can store a role below
admin (member role change, invite redemption by join and by the registration
and confirmation grants). The shared check denies when an input is absent.
"""

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from groups.invite_registration import InviteTokenError, _grant_membership
from groups.models import Group, GroupInviteLink, GroupMembership
from groups.services import BELOW_INHERITED_ADMIN_CODE, refuse_role_below_inherited_admin

Role = GroupMembership.Role


class _Tree(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner3034", password="x")
        self.alice = User.objects.create_user(username="alice3034", password="x")
        self.bob = User.objects.create_user(username="bob3034", password="x")
        self.root = Group.objects.create(name="Acme 3034", owner=self.owner)
        self.eng = Group.objects.create(name="Engineering 3034", owner=self.owner, parent=self.root)
        self.team = Group.objects.create(name="Platform 3034", owner=self.owner, parent=self.eng)
        GroupMembership.objects.create(group=self.root, user=self.owner, role=Role.ADMIN)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _role(self, group, user):
        return GroupMembership.objects.get(group=group, user=user).role


class RoleBelowInheritedAdminTests(_Tree):
    """The rule on each writer of a group role."""

    def setUp(self):
        super().setUp()
        GroupMembership.objects.create(group=self.root, user=self.alice, role=Role.ADMIN)
        GroupMembership.objects.create(group=self.team, user=self.alice, role=Role.ADMIN)
        # A second admin on Platform, so the last-admin rule never answers first.
        GroupMembership.objects.create(group=self.team, user=self.owner, role=Role.ADMIN)

    def _patch(self, group, user, role):
        return self.client.patch(
            f"/api/v1/groups/{group.pk}/members/{user.pk}/", {"role": role}, format="json",
        )

    def test_member_patch_below_inherited_admin_is_refused(self):
        response = self._patch(self.team, self.alice, Role.VIEWER)
        self.assertEqual(response.status_code, 400, response.content)
        self.assertEqual(response.json()["code"], BELOW_INHERITED_ADMIN_CODE)
        self.assertIn("Acme 3034", response.json()["detail"])
        self.assertEqual(self._role(self.team, self.alice), Role.ADMIN)

    def test_grandparent_admin_counts(self):
        # The nearest admin may be any ancestor, not only the parent.
        GroupMembership.objects.create(group=self.eng, user=self.bob, role=Role.VIEWER)
        GroupMembership.objects.create(group=self.root, user=self.bob, role=Role.ADMIN)
        GroupMembership.objects.create(group=self.team, user=self.bob, role=Role.ADMIN)
        response = self._patch(self.team, self.bob, Role.MEMBER)
        self.assertEqual(response.status_code, 400, response.content)

    def test_lowering_below_a_non_admin_inherited_role_is_allowed(self):
        # Nearest-wins lowering stays possible below member, collaborator or viewer.
        GroupMembership.objects.create(group=self.root, user=self.bob, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.team, user=self.bob, role=Role.MEMBER)
        response = self._patch(self.team, self.bob, Role.VIEWER)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self._role(self.team, self.bob), Role.VIEWER)

    def test_a_row_stored_below_can_be_saved_unchanged_raised_or_removed(self):
        # Rows stored before this rule are left as they are, and the person
        # (still a group admin through the parent) can repair their own.
        client = APIClient()
        client.force_authenticate(self.alice)
        url = f"/api/v1/groups/{self.eng.pk}/members/{self.alice.pk}/"
        GroupMembership.objects.create(group=self.eng, user=self.owner, role=Role.ADMIN)
        row = GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.VIEWER)
        self.assertEqual(self._patch(self.eng, self.alice, Role.VIEWER).status_code, 200)
        self.assertEqual(self._role(self.eng, self.alice), Role.VIEWER)
        self.assertEqual(client.patch(url, {"role": Role.ADMIN}, format="json").status_code, 200)
        self.assertEqual(self._role(self.eng, self.alice), Role.ADMIN)
        GroupMembership.objects.filter(pk=row.pk).update(role=Role.VIEWER)
        self.assertEqual(client.delete(url).status_code, 204)

    def test_the_parent_role_itself_can_still_be_lowered(self):
        # Control: an admin of the parent decides about roles there.
        GroupMembership.objects.filter(group=self.team, user=self.alice).delete()
        response = self._patch(self.root, self.alice, Role.VIEWER)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self._role(self.root, self.alice), Role.VIEWER)

    def test_join_below_inherited_admin_is_refused_and_leaves_invite_unconsumed(self):
        link, token = GroupInviteLink.generate(
            group=self.eng, created_by=self.owner, role=Role.MEMBER, single_use=True,
        )
        client = APIClient()
        client.force_authenticate(self.alice)
        response = client.post(f"/api/v1/groups/join/{token}/")
        self.assertEqual(response.status_code, 400, response.content)
        self.assertEqual(response.json()["code"], BELOW_INHERITED_ADMIN_CODE)
        self.assertFalse(GroupMembership.objects.filter(group=self.eng, user=self.alice).exists())
        link.refresh_from_db()
        self.assertIsNone(link.used_at)

    def test_join_without_inherited_admin_still_works(self):
        _link, token = GroupInviteLink.generate(group=self.eng, created_by=self.owner, role=Role.MEMBER)
        client = APIClient()
        client.force_authenticate(self.bob)
        response = client.post(f"/api/v1/groups/join/{token}/")
        self.assertIn(response.status_code, (200, 201), response.content)
        self.assertEqual(self._role(self.eng, self.bob), Role.MEMBER)

    def test_registration_grant_below_inherited_admin_is_refused(self):
        link, _token = GroupInviteLink.generate(group=self.eng, created_by=self.owner, role=Role.VIEWER)
        with self.assertRaises(InviteTokenError):
            _grant_membership(link, self.alice)
        self.assertFalse(GroupMembership.objects.filter(group=self.eng, user=self.alice).exists())

    def test_confirmation_grant_below_inherited_admin_rolls_back_and_keeps_the_invite(self):
        # The emailed-invite grant runs after the invite is claimed, in one
        # transaction: the refusal must undo the claim, not strand a used invite.
        from datetime import timedelta

        from allauth.account.models import EmailAddress
        from django.utils import timezone

        from groups.invite_registration import redeem_reserved_group_invites
        from boards.tests.invite_fixtures import generate_invite

        # A site admin's emailed invite is the kind registration honors.
        User.objects.filter(pk=self.owner.pk).update(is_site_admin=True)
        email = "alice3034@example.org"
        self.alice.email = email
        self.alice.save(update_fields=["email"])
        # The save above added the row, unconfirmed (#3343).
        address = EmailAddress.objects.get(user=self.alice, email=email, primary=True)
        address.set_verified()
        link, _raw = generate_invite(
            GroupInviteLink, group=self.eng, created_by=self.owner, role=Role.VIEWER,
            expires_at=timezone.now() + timedelta(days=7), single_use=True,
            delivery=GroupInviteLink.Delivery.EMAIL, recipient_email=email,
        )
        GroupInviteLink.objects.filter(pk=link.pk).update(reserved_for=self.alice)

        # The grant raises the floor refusal after the claim; the receiver logs it.
        with self.assertLogs("groups.invite_registration", level="ERROR") as logs:
            granted = redeem_reserved_group_invites(self.alice, address)

        self.assertIn("cannot be lower than admin", "\n".join(logs.output))
        self.assertEqual(granted, 0)
        self.assertFalse(GroupMembership.objects.filter(group=self.eng, user=self.alice).exists())
        link.refresh_from_db()
        self.assertIsNone(link.used_at)
        self.assertEqual(link.reserved_for_id, self.alice.pk)

    def test_admin_role_is_never_refused(self):
        refuse_role_below_inherited_admin(self.team.pk, self.alice.pk, Role.ADMIN)

    def test_absent_input_denies(self):
        # #1075: a missing group, user or role raises instead of passing.
        for args in (
            (None, self.alice.pk, Role.VIEWER),
            (self.team.pk, None, Role.VIEWER),
            (self.team.pk, self.alice.pk, None),
            (self.team.pk, self.alice.pk, ""),
        ):
            with self.subTest(args=args), self.assertRaises(ValueError):
                refuse_role_below_inherited_admin(*args)

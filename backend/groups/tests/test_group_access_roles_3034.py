"""Direct vs inherited group roles (#3034).

- Security invariants Rule 25: a direct group role may not be written below an
  admin role inherited from an ancestor, on every writer of
  ``GroupMembership.role`` (member role change, invite redemption by join and
  by the registration grant), and the shared check denies when an input is
  absent.
- The members rows carry ``inherited_from_group`` and ``inherited_role`` on
  both REST lists and the inherited ``member.updated`` frame, with one key set.
- ``GroupSerializer.custom_direct_count`` counts only direct rows that raise a
  person above the highest role they inherit from an ancestor membership.
"""

import ast
from pathlib import Path
from unittest import mock

from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from groups import broadcast as group_broadcast
from groups.invite_registration import InviteTokenError, _grant_membership
from groups.models import Group, GroupInviteLink, GroupMembership
from groups.moves import SYSTEM
from groups.services import (
    BELOW_INHERITED_ADMIN_CODE,
    MembershipChangeRefused,
    refuse_role_below_inherited_admin,
    set_member_role,
)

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
    """Rule 25 on each writer."""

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
        # A row under an inherited member, collaborator or viewer role can be
        # lowered (the highest role still applies); only an inherited admin refuses.
        GroupMembership.objects.create(group=self.root, user=self.bob, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.team, user=self.bob, role=Role.MEMBER)
        response = self._patch(self.team, self.bob, Role.VIEWER)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self._role(self.team, self.bob), Role.VIEWER)

    def test_set_member_role_refuses_and_writes_nothing(self):
        membership = GroupMembership.objects.get(group=self.team, user=self.alice)
        with self.assertRaises(MembershipChangeRefused) as ctx:
            set_member_role(membership, Role.MEMBER, actor=SYSTEM, source="api")
        self.assertEqual(ctx.exception.code, BELOW_INHERITED_ADMIN_CODE)
        self.assertEqual(self._role(self.team, self.alice), Role.ADMIN)

    def test_unchanged_legacy_row_can_be_saved(self):
        # Existing rows are left as they are: re-saving the same role is not a write.
        legacy = GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.VIEWER)
        set_member_role(legacy, Role.VIEWER, actor=SYSTEM, source="api")
        self.assertEqual(self._role(self.eng, self.alice), Role.VIEWER)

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


class MemberRowSourceFieldTests(_Tree):
    def setUp(self):
        super().setUp()
        # Alice: viewer on Engineering, direct member on Platform (raised here).
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.VIEWER)
        GroupMembership.objects.create(group=self.team, user=self.alice, role=Role.MEMBER)
        # Bob: member on Engineering, direct viewer on Platform (below it).
        GroupMembership.objects.create(group=self.eng, user=self.bob, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.team, user=self.bob, role=Role.VIEWER)

    def _rows(self, url):
        response = self.client.get(url)
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        rows = body["results"] if isinstance(body, dict) else body
        return {r["user"]["id"]: r for r in rows}

    def _check(self, rows):
        alice, bob, owner = rows[self.alice.pk], rows[self.bob.pk], rows[self.owner.pk]
        self.assertEqual((alice["role"], alice["inherited_role"]), (Role.MEMBER, Role.VIEWER))
        self.assertIsNone(alice["inherited_from_group"])
        self.assertEqual((bob["role"], bob["inherited_role"]), (Role.VIEWER, Role.MEMBER))
        self.assertTrue(owner["is_inherited"])
        self.assertEqual(owner["inherited_from"], "Acme 3034")
        self.assertEqual(owner["inherited_from_group"], {"id": self.root.pk, "name": "Acme 3034"})
        self.assertIsNone(owner["inherited_role"])

    def test_members_list(self):
        self._check(self._rows(f"/api/v1/groups/{self.team.pk}/members/"))

    def test_members_paged(self):
        self._check(self._rows(f"/api/v1/groups/{self.team.pk}/members/paged/"))

    def test_direct_row_with_nothing_inherited_has_null_inherited_role(self):
        rows = self._rows(f"/api/v1/groups/{self.root.pk}/members/")
        self.assertIsNone(rows[self.owner.pk]["inherited_role"])

    def test_websocket_inherited_row_has_the_rest_keys(self):
        # Read as a non-admin, whose REST row has no admin-only keys, the same
        # audience as the broadcast frame.
        self.client.force_authenticate(self.alice)
        rest_row = self._rows(f"/api/v1/groups/{self.team.pk}/members/")[self.owner.pk]
        sent = []
        with mock.patch.object(
            group_broadcast, "broadcast_group_event", side_effect=lambda gid, evt, row, **kw: sent.append(row),
        ):
            group_broadcast._send_inherited_rows(
                self.root.pk, self.owner.pk, [(self.team.pk, self.root.pk, "Acme 3034")],
                {self.root.pk: (Role.ADMIN, None)},
            )
        self.assertEqual(len(sent), 1)
        self.assertEqual(set(sent[0]), set(rest_row))
        self.assertEqual(sent[0]["inherited_from_group"], rest_row["inherited_from_group"])

    def test_websocket_direct_frames_have_the_rest_keys(self):
        # member.added / the role-change member.updated build a direct row; it
        # carries the same keys and the same inherited_role as the REST row.
        from groups.serializers import direct_member_frame

        mine = GroupMembership.objects.get(group=self.team, user=self.alice)
        rest_row = self._rows(f"/api/v1/groups/{self.team.pk}/members/")[self.alice.pk]
        frame = direct_member_frame(mine)
        admin_only = {"has_all_content_access", "is_site_admin"}
        # For the group owner only (#3671, #3712), so a frame, which every
        # member receives, never carries them.
        owner_only = {"is_active", "inherited_role_group"}
        self.assertEqual(owner_only & set(frame), set())
        self.assertEqual(set(frame) - admin_only, set(rest_row) - admin_only - owner_only)
        self.assertEqual(frame["inherited_role"], Role.VIEWER)  # nearest: Engineering
        self.assertEqual(frame["inherited_role"], rest_row["inherited_role"])
        self.assertIsNone(frame["inherited_from_group"])
        self.assertFalse(frame["is_inherited"])

    def test_websocket_direct_frame_with_nothing_inherited(self):
        from groups.serializers import direct_member_frame

        frame = direct_member_frame(GroupMembership.objects.get(group=self.root, user=self.owner))
        self.assertIsNone(frame["inherited_role"])


class CustomDirectCountTests(_Tree):
    def _queries(self, url, params=None):
        with CaptureQueriesContext(connection) as ctx:
            response = self.client.get(url, params or {})
        self.assertEqual(response.status_code, 200, response.content)
        return len(ctx.captured_queries), response.json()

    def test_group_list_query_count_same_for_2_and_10_groups(self):
        def build(n):
            Group.objects.filter(name__startswith="P-").delete()
            for i in range(n):
                root = Group.objects.create(name=f"P-{i}", owner=self.owner)
                GroupMembership.objects.create(group=root, user=self.owner, role=Role.ADMIN)
                Group.objects.create(name=f"P-{i}-sub", owner=self.owner, parent=root)

        build(1)
        small, small_body = self._queries("/api/v1/groups/", {"page_size": 100})
        build(5)
        large, large_body = self._queries("/api/v1/groups/", {"page_size": 100})
        self.assertGreater(len(large_body["results"]), len(small_body["results"]) + 5)
        self.assertEqual(small, large)

    def test_root_groups_report_zero_custom_direct(self):
        # Short-circuited by the Case on parent_id, never a wrong number.
        GroupMembership.objects.create(group=self.root, user=self.alice, role=Role.ADMIN)
        self.assertEqual(self._counts()[self.root.pk], 0)

    def test_members_paged_query_count_does_not_grow_with_members(self):
        url = f"/api/v1/groups/{self.team.pk}/members/paged/"

        def add(n):
            GroupMembership.objects.filter(user__username__startswith="m3034-").delete()
            for i in range(n):
                u, _ = User.objects.get_or_create(username=f"m3034-{i}")
                GroupMembership.objects.create(group=self.team, user=u, role=Role.MEMBER)

        add(2)
        small, small_body = self._queries(url, {"page_size": 50})
        add(12)
        large, large_body = self._queries(url, {"page_size": 50})
        self.assertGreater(len(large_body["results"]), len(small_body["results"]) + 5)
        self.assertEqual(small, large)

    def _counts(self):
        response = self.client.get("/api/v1/groups/")
        self.assertEqual(response.status_code, 200, response.content)
        return {g["id"]: g["custom_direct_count"] for g in response.json()["results"]}

    def test_repeating_rows_do_not_count(self):
        # The owner's direct admin row on a subgroup repeats an inherited admin.
        GroupMembership.objects.create(group=self.eng, user=self.owner, role=Role.ADMIN)
        self.assertEqual(self._counts()[self.eng.pk], 0)

    def test_only_raising_rows_count(self):
        GroupMembership.objects.create(group=self.root, user=self.alice, role=Role.VIEWER)
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.MEMBER)  # raises
        GroupMembership.objects.create(group=self.root, user=self.bob, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.eng, user=self.bob, role=Role.VIEWER)  # lowers
        carol = User.objects.create_user(username="carol3034", password="x")
        GroupMembership.objects.create(group=self.eng, user=carol, role=Role.VIEWER)  # nothing inherited
        counts = self._counts()
        self.assertEqual(counts[self.eng.pk], 2)
        self.assertEqual(counts[self.team.pk], 0)

    def test_the_highest_ancestor_role_decides(self):
        # Grandparent admin, parent viewer: a direct member on the leaf raises
        # nobody, since admin is what boards inherit.
        GroupMembership.objects.create(group=self.root, user=self.alice, role=Role.ADMIN)
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.VIEWER)
        GroupMembership.objects.create(group=self.team, user=self.alice, role=Role.MEMBER)
        self.assertEqual(self._counts()[self.team.pk], 0)
        GroupMembership.objects.filter(group=self.root, user=self.alice).update(role=Role.COLLABORATOR)
        self.assertEqual(self._counts()[self.team.pk], 1)

    def test_retrieve_and_fallback_agree(self):
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.MEMBER)
        response = self.client.get(f"/api/v1/groups/{self.eng.pk}/")
        self.assertEqual(response.json()["custom_direct_count"], 1)
        from groups.serializers import GroupSerializer, full_group_access
        data = GroupSerializer(self.eng, context={"group_access": full_group_access}).data
        self.assertEqual(data["custom_direct_count"], 1)

    def test_navigation_only_group_reports_zero(self):
        GroupMembership.objects.create(group=self.eng, user=self.bob, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.root, user=self.alice, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.root, user=User.objects.create_user(
            username="dave3034", password="x"), role=Role.VIEWER)
        self.client.force_authenticate(self.bob)
        # Bob sees Acme only to navigate to Engineering.
        self.assertEqual(self._counts()[self.root.pk], 0)


class DescendantDirectRowBroadcastTests(_Tree):
    """A role change refreshes the user's direct rows below the group, deferred on commit (#3034)."""

    def test_role_change_sends_member_updated_for_descendant_direct_rows(self):
        GroupMembership.objects.create(group=self.root, user=self.alice, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.MEMBER)
        GroupMembership.objects.create(group=self.team, user=self.alice, role=Role.ADMIN)
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                response = self.client.patch(
                    f"/api/v1/groups/{self.root.pk}/members/{self.alice.pk}/", {"role": Role.VIEWER}, format="json",
                )
                self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(sent.call_count, 0, "nothing is sent before commit")
            for callback in callbacks:
                callback()
        frames = {c.args[0]: c.args[2] for c in sent.call_args_list if c.args[1] == "member.updated"}
        # Own channel, then the descendants' direct rows (eng, team); both are frames
        # built by direct_member_frame, so they carry the source keys.
        self.assertIn(self.eng.pk, frames)
        self.assertIn(self.team.pk, frames)
        team_frame = frames[self.team.pk]
        self.assertFalse(team_frame["is_inherited"])
        self.assertEqual(team_frame["role"], Role.ADMIN)
        # The highest ancestor role is Engineering's (member), unchanged by the root's change.
        self.assertEqual(team_frame["inherited_role"], Role.MEMBER)
        self.assertEqual(frames[self.eng.pk]["inherited_role"], Role.VIEWER)

    def test_group_without_subgroups_sends_no_descendant_frames(self):
        GroupMembership.objects.create(group=self.team, user=self.alice, role=Role.MEMBER)
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            group_broadcast.broadcast_member_descendant_direct_rows(self.team.pk, self.alice.pk)
        # No descendant rows; only Platform's parent, which lists Platform's
        # own count (#3081).
        self.assertEqual([c.args[:2] for c in sent.call_args_list], [(self.eng.pk, "group.updated")])


class EveryWriterRefreshesDescendantDirectRowsTests(_Tree):
    """Each writer of an ancestor membership refreshes the user's direct rows below it (#3034).

    Alice holds a direct row on Platform, below Engineering, so any change to
    her membership on Engineering can change that row's ``inherited_role``.
    """

    def setUp(self):
        super().setUp()
        GroupMembership.objects.create(group=self.team, user=self.alice, role=Role.ADMIN)

    def _team_frames(self, sent):
        return [
            c.args[2] for c in sent.call_args_list
            if c.args[0] == self.team.pk and c.args[1] == "member.updated" and not c.args[2]["is_inherited"]
        ]

    def _run(self, action):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                action()
            self.assertEqual(sent.call_count, 0, "nothing is sent before commit")
            for callback in callbacks:
                callback()
        return self._team_frames(sent)

    def test_join(self):
        _link, token = GroupInviteLink.generate(group=self.eng, created_by=self.owner, role=Role.MEMBER)
        client = APIClient()
        client.force_authenticate(self.alice)
        frames = self._run(lambda: self.assertEqual(client.post(f"/api/v1/groups/join/{token}/").status_code, 201))
        self.assertEqual([f["inherited_role"] for f in frames], [Role.MEMBER])

    def test_registration_grant(self):
        link, _token = GroupInviteLink.generate(group=self.eng, created_by=self.owner, role=Role.MEMBER)
        frames = self._run(lambda: _grant_membership(link, self.alice))
        self.assertEqual([f["inherited_role"] for f in frames], [Role.MEMBER])

    def test_member_removal(self):
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.MEMBER)
        frames = self._run(lambda: self.assertEqual(
            self.client.delete(f"/api/v1/groups/{self.eng.pk}/members/{self.alice.pk}/").status_code, 204,
        ))
        # Engineering no longer holds her, so the row has nothing inherited from it.
        self.assertEqual([f["inherited_role"] for f in frames], [None])

    def test_ownership_transfer_rest(self):
        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.ADMIN)
        self.eng.owner = self.owner
        self.eng.save()
        GroupMembership.objects.get_or_create(group=self.eng, user=self.owner, defaults={"role": Role.ADMIN})
        frames = self._run(lambda: self.assertEqual(
            self.client.post(
                f"/api/v1/groups/{self.eng.pk}/transfer-ownership/",
                {"new_owner_id": self.alice.pk, "confirmation": self.eng.name},
            ).status_code,
            200,
        ))
        self.assertTrue(frames, "the new owner's direct row below is refreshed")
        self.assertEqual({f["inherited_role"] for f in frames}, {Role.ADMIN})

    def test_ownership_transfer_django_admin(self):
        from django.contrib.admin.sites import AdminSite

        from groups.admin import GroupAdmin

        GroupMembership.objects.create(group=self.eng, user=self.alice, role=Role.ADMIN)
        model_admin = GroupAdmin(Group, AdminSite())
        frames = self._run(
            lambda: model_admin._broadcast_after_commit(
                self.eng.pk, actor_id=self.owner.pk, member_ids=(self.alice.pk,),
            ),
        )
        self.assertEqual({f["inherited_role"] for f in frames}, {Role.ADMIN})


BACKEND = Path(__file__).resolve().parents[2]
_CREATE_METHODS = {"create", "get_or_create", "update_or_create"}  # bulk_create is handled apart
# Every function that creates a GroupMembership with a role. Each either writes
# admin (never below an inherited admin) or calls
# ``refuse_role_below_inherited_admin`` first (Rule 25).
KNOWN_MEMBERSHIP_CREATORS = {
    "groups/views.py:GroupViewSet.perform_create": "the creator's admin row",
    "groups/views.py:JoinGroupView.post": "JoinGroupView: checked before get_or_create",
    "groups/invite_registration.py:_grant_membership": "checked before get_or_create",
    "groups/services.py:transfer_group_ownership": "admin rows only: the previous owner's, and an inherited admin's who becomes owner (#3712)",
    "boards/management/commands/seed_demo_data.py:Command._create_demo_group": "demo data on a fresh tree",
    "boards/management/commands/seed_demo_data.py:Command._seed_demo_site_groups": "demo-site seed: admin ADMIN, others MEMBER on a tree it creates (#3196)",
    "boards/management/commands/_load_test_fixtures.py:seed_move_preview_group": "load-test seed on a fresh group it creates (#3148)",
    "groups/services.py:set_member_role": "the one role writer (`.role =`): calls refuse_role_below_inherited_admin",
    "factories.py:GroupFactory._add_owner_membership": "test factory: the owner's admin row",
}
CHECKED = {
    "groups/services.py:set_member_role",
    "groups/views.py:JoinGroupView.post",
    "groups/invite_registration.py:_grant_membership",
}


def _writes_role(node, imports_group_membership):
    """Whether one AST node writes a group membership's role (best effort, by name).

    Covers: ``GroupMembership.objects.create / get_or_create / update_or_create /
    bulk_create``, a ``GroupMembership(...)`` constructed with a role,
    related-manager writes (``group.memberships.create(...)``), a queryset
    ``.update(role=...)`` on a membership queryset, and ``<x>membership<y>.role = ...``
    assignment (followed by a save somewhere). It cannot see a role written
    through a variable that is not named like a membership.
    """
    if isinstance(node, ast.Call):
        text = ast.unparse(node)
        keys = {k.arg for k in node.keywords}
        if isinstance(node.func, ast.Name) and node.func.id == "GroupMembership":
            return "role" in keys
        if isinstance(node.func, ast.Attribute):
            receiver = ast.unparse(node.func.value)
            # ``board.memberships`` is the board's own related manager, not a group role writer.
            on_memberships = "GroupMembership" in receiver or (
                imports_group_membership and "memberships" in receiver.lower() and "board" not in receiver.lower()
            )
            if node.func.attr in _CREATE_METHODS and on_memberships:
                return "role" in keys or "'role'" in text
            if node.func.attr == "bulk_create" and on_memberships:
                return True
            if node.func.attr == "update" and "role" in keys and on_memberships:
                return True
    if isinstance(node, (ast.Assign, ast.AugAssign, ast.AnnAssign)):
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        # A name-based guess, so only in a module that handles GroupMembership at all.
        return imports_group_membership and any(
            isinstance(t, ast.Attribute) and t.attr == "role" and "membership" in ast.unparse(t.value).lower()
            for t in targets
        )
    return False


def _qualified_functions(node, prefix=""):
    """Yield ``(qualified_name, function_node)`` for every function, nested ones included.

    Keyed ``Class.method`` / ``outer.inner`` so two functions of one name in a
    module (a ``post`` on another view placed before ``JoinGroupView.post``)
    cannot hide each other behind one ``file:name`` key.
    """
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            name = f"{prefix}{child.name}"
            if not isinstance(child, ast.ClassDef):
                yield name, child
            yield from _qualified_functions(child, f"{name}.")
        else:
            yield from _qualified_functions(child, prefix)


def _membership_creators():
    found = {}
    for path in BACKEND.rglob("*.py"):
        rel = path.relative_to(BACKEND).as_posix()
        if "/tests/" in f"/{rel}" or "/migrations/" in rel or rel.startswith(("venv", ".venv")):
            continue
        text = path.read_text(encoding="utf-8")
        if "embership" not in text:
            continue
        has_group_membership = "GroupMembership" in text
        tree = ast.parse(text)
        for qualname, fn in _qualified_functions(tree):
            src = ast.get_source_segment(text, fn) or ""
            if any(_writes_role(node, has_group_membership) for node in ast.walk(fn)):
                found[f"{rel}:{qualname}"] = src
    return found


class MembershipCreatorScanTests(SimpleTestCase):
    """A new writer that creates a membership with a role must be added here on purpose."""

    def test_creators_are_known(self):
        found = _membership_creators()
        self.assertEqual(sorted(set(found) - set(KNOWN_MEMBERSHIP_CREATORS)), [],
                         "a new GroupMembership role writer must call refuse_role_below_inherited_admin")
        self.assertEqual(sorted(set(KNOWN_MEMBERSHIP_CREATORS) - set(found)), [], "stale entry")

    def test_checked_creators_call_the_guard(self):
        found = _membership_creators()
        for key in CHECKED:
            with self.subTest(key=key):
                self.assertIn("refuse_role_below_inherited_admin(", found[key])

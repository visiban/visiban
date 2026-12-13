"""A group move refreshes its old and new parent's pages live (#3081).

Each parent lists the moved group among its subgroups (with its "Custom
(+N direct)" count) and shows the move in its History tab, so each gets one
``group.updated`` carrying its own payload, after commit. After a member
role change, each descendant whose "Custom" count #3070 refreshes has its
parent sent a ``group.updated`` of its own as well, and so does the parent
of the group whose membership changed. The page refetches its subgroups and
its History tab on ``group.updated``.
"""
from unittest import mock

from django.core.cache import cache
from django.test import TestCase

from groups import broadcast as group_broadcast
from groups.tests.test_group_move_ui_3031 import _client, _Tree


def _updated(sent):
    return {c.args[0]: c.args[2] for c in sent.call_args_list if c.args[1] == "group.updated"}


class MoveParentFramesTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()

    def _run(self, fn):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                r = fn()
            self.assertEqual(sent.call_count, 0, "nothing is sent before commit")
            for cb in callbacks:
                cb()
        return r, sent

    def test_move_sends_group_updated_to_old_and_new_parent_on_commit(self):
        r, sent = self._run(lambda: self.move(self.backend.pk))
        self.assertEqual(r.status_code, 200, r.content)
        frames = _updated(sent)
        self.assertIn(self.platform.pk, frames)
        self.assertIn(self.backend.pk, frames)
        self.assertIn(self.team.pk, frames)
        # Each parent's own payload, with its new subgroup count.
        self.assertEqual(frames[self.platform.pk]["id"], self.platform.pk)
        self.assertEqual(frames[self.platform.pk]["subgroup_count"], 0)
        self.assertEqual(frames[self.backend.pk]["subgroup_count"], 1)
        self.assertNotIn(self.root.pk, frames)
        # No acting user's star rides a shared channel frame (built with a
        # constant False, like #3070's; broadcast_group_event strips the
        # viewer role fields).
        self.assertIs(frames[self.backend.pk]["is_starred"], False)

    def test_move_to_top_level_sends_only_the_old_parent(self):
        r, sent = self._run(lambda: self.move(None))
        self.assertEqual(r.status_code, 200, r.content)
        frames = _updated(sent)
        self.assertIn(self.platform.pk, frames)
        self.assertNotIn(self.backend.pk, frames)

    def test_patch_parent_and_undo_send_the_parent_frames_too(self):
        r, sent = self._run(lambda: _client(self.mover).patch(
            f"/api/v1/groups/{self.team.pk}/", {"parent": self.backend.pk}, format="json",
        ))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue({self.platform.pk, self.backend.pk} <= set(_updated(sent)))

        r = self.move(self.platform.pk)
        entry_id = r.json()["history_entry_id"]
        r, sent = self._run(lambda: _client(self.mover).post(
            f"/api/v1/groups/{self.team.pk}/history/{entry_id}/undo/",
        ))
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue({self.platform.pk, self.backend.pk} <= set(_updated(sent)))

    def test_refused_move_sends_nothing(self):
        r, sent = self._run(lambda: self.move(self.platform.pk))  # already its parent
        self.assertEqual(r.status_code, 400, r.content)
        self.assertEqual(_updated(sent), {})


class ParentFramesHelperTests(TestCase):
    def test_no_parent_on_either_side_sends_nothing(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch("groups.broadcast._descendant_group_frames") as frames:
            group_broadcast.broadcast_move_parents_updated(None, None)
        frames.assert_not_called()
        sent.assert_not_called()

    def test_frame_build_failure_is_logged_and_swallowed(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch("groups.broadcast._descendant_group_frames", side_effect=RuntimeError("boom")), \
                self.assertLogs("groups.broadcast", level="WARNING") as logs:
            group_broadcast.broadcast_move_parents_updated(1, 2, actor_id=3)
        sent.assert_not_called()
        self.assertIn("RuntimeError", logs.output[0])
        self.assertNotIn("boom", logs.output[0])

    def test_same_parent_id_on_both_sides_is_one_frame(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch("groups.broadcast._descendant_group_frames", return_value=[(5, {"id": 5})]) as frames:
            group_broadcast.broadcast_move_parents_updated(5, 5, actor_id=9)
        frames.assert_called_once_with([5])
        sent.assert_called_once_with(5, "group.updated", {"id": 5}, actor_id=9)


class RoleChangeParentFramesTests(TestCase):
    """A role change refreshes the parent of each descendant whose Custom count changed (#3081)."""

    def test_parents_of_changed_descendants_get_group_updated_within_the_cap(self):
        from accounts.models import User
        from groups.models import Group, GroupMembership

        owner = User.objects.create_user(username="o3081", password="pw")
        alice = User.objects.create_user(username="a3081", password="pw")
        root = Group.objects.create(name="R3081", owner=owner)
        GroupMembership.objects.create(group=root, user=owner, role="admin")
        GroupMembership.objects.create(group=root, user=alice, role="admin")
        eng = Group.objects.create(name="E3081", owner=owner, parent=root)
        team = Group.objects.create(name="T3081", owner=owner, parent=eng)
        ops = Group.objects.create(name="O3081", owner=owner, parent=root)
        quiet = Group.objects.create(name="Q3081", owner=owner, parent=ops)
        GroupMembership.objects.create(group=team, user=alice, role="member")
        GroupMembership.objects.create(group=ops, user=alice, role="member")
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=True):
                r = _client(owner).patch(f"/api/v1/groups/{root.pk}/members/{alice.pk}/", {"role": "viewer"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        frames = _updated(sent)
        # Team and Ops changed; Eng is Team's parent, Root is Ops's parent.
        self.assertTrue({team.pk, ops.pk, eng.pk, root.pk} <= set(frames), sorted(frames))
        self.assertNotIn(quiet.pk, frames)
        self.assertEqual(sum(1 for c in sent.call_args_list if c.args[:2] == (eng.pk, "group.updated")), 1)
        # The cap counts the parents too.
        with mock.patch("groups.broadcast.broadcast_group_event") as capped, \
                mock.patch.object(group_broadcast, "INHERITED_ROW_FANOUT_MAX", 2):
            group_broadcast.broadcast_member_descendant_direct_rows(root.pk, alice.pk)
        self.assertEqual(set(_updated(capped)), {team.pk, ops.pk})


class OwnMembershipParentFramesTests(TestCase):
    """A member change on a subgroup refreshes that subgroup's parent (#3081).

    The change is on the subgroup's own membership, so its own "Custom (+N
    direct)" count can change, and its parent lists it with that count. The
    parent gets one ``group.updated`` with its own payload, after commit,
    through every writer, even when the subgroup has no subgroups of its own.
    """

    def setUp(self):
        from accounts.models import User
        from groups.models import Group, GroupMembership

        cache.clear()
        self.owner = User.objects.create_user(username="o3081own", password="pw")
        self.alice = User.objects.create_user(username="a3081own", password="pw")
        self.root = Group.objects.create(name="Root 3081own", owner=self.owner)
        GroupMembership.objects.create(group=self.root, user=self.owner, role="admin")
        GroupMembership.objects.create(group=self.root, user=self.alice, role="viewer")
        # A leaf: no subgroups below it.
        self.team = Group.objects.create(name="Team 3081own", owner=self.owner, parent=self.root)

    def _run(self, fn):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                r = fn()
            self.assertEqual(sent.call_count, 0, "nothing is sent before commit")
            for cb in callbacks:
                cb()
        return r, sent

    def _root_frames(self, sent):
        return [c.args[2] for c in sent.call_args_list if c.args[:2] == (self.root.pk, "group.updated")]

    def _custom_count_on_root(self, team_id):
        listing = _client(self.owner).get(f"/api/v1/groups/{self.root.pk}/subgroups/").data
        rows = listing if isinstance(listing, list) else listing["results"]
        return next(g["custom_direct_count"] for g in rows if g["id"] == team_id)

    def test_leaf_role_change_refreshes_the_parent(self):
        from groups.models import GroupMembership

        GroupMembership.objects.create(group=self.team, user=self.alice, role="viewer")
        before = self._custom_count_on_root(self.team.pk)
        r, sent = self._run(lambda: _client(self.owner).patch(
            f"/api/v1/groups/{self.team.pk}/members/{self.alice.pk}/", {"role": "admin"}, format="json",
        ))
        self.assertEqual(r.status_code, 200, r.content)
        # The listing the frame refreshes did change ...
        self.assertNotEqual(self._custom_count_on_root(self.team.pk), before)
        # ... and Root gets exactly one frame, carrying its own payload.
        frames = self._root_frames(sent)
        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0]["id"], self.root.pk)
        self.assertIs(frames[0]["is_starred"], False)

    def test_join_refreshes_the_parent(self):
        from rest_framework.test import APIClient

        from groups.models import GroupInviteLink

        _link, token = GroupInviteLink.generate(group=self.team, created_by=self.owner, role="member")
        client = APIClient()
        client.force_authenticate(self.alice)
        r, sent = self._run(lambda: client.post(f"/api/v1/groups/join/{token}/"))
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(len(self._root_frames(sent)), 1)

    def test_registration_grant_refreshes_the_parent(self):
        from groups.invite_registration import _grant_membership
        from groups.models import GroupInviteLink

        link, _token = GroupInviteLink.generate(group=self.team, created_by=self.owner, role="member")
        _r, sent = self._run(lambda: _grant_membership(link, self.alice))
        self.assertEqual(len(self._root_frames(sent)), 1)

    def test_removal_refreshes_the_parent(self):
        from groups.models import GroupMembership

        # The owner stays Team's admin, so the last-admin rule never answers.
        GroupMembership.objects.create(group=self.team, user=self.owner, role="admin")
        GroupMembership.objects.create(group=self.team, user=self.alice, role="member")
        r, sent = self._run(lambda: _client(self.owner).delete(
            f"/api/v1/groups/{self.team.pk}/members/{self.alice.pk}/",
        ))
        self.assertEqual(r.status_code, 204, r.content)
        self.assertEqual(len(self._root_frames(sent)), 1)

    def test_ownership_transfer_refreshes_the_parent(self):
        from groups.models import GroupMembership

        GroupMembership.objects.create(group=self.team, user=self.owner, role="admin")
        GroupMembership.objects.create(group=self.team, user=self.alice, role="admin")
        r, sent = self._run(lambda: _client(self.owner).post(
            f"/api/v1/groups/{self.team.pk}/transfer-ownership/",
            {"new_owner_id": self.alice.pk, "confirmation": self.team.name},
        ))
        self.assertEqual(r.status_code, 200, r.content)
        # One per user the transfer re-roles (the new and the previous owner),
        # like the descendants' parents; each carries Root's own payload.
        frames = self._root_frames(sent)
        self.assertTrue(frames)
        self.assertEqual({f["id"] for f in frames}, {self.root.pk})

    def test_top_level_group_sends_no_parent_frame(self):
        from groups.models import GroupMembership

        r, sent = self._run(lambda: _client(self.owner).patch(
            f"/api/v1/groups/{self.root.pk}/members/{self.alice.pk}/", {"role": "member"}, format="json",
        ))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([c.args[0] for c in sent.call_args_list if c.args[1] == "group.updated"], [])
        # Directly, too: no parent, no subgroups, nothing sent and no error.
        GroupMembership.objects.filter(group=self.root, user=self.alice).update(role="viewer")
        with mock.patch("groups.broadcast.broadcast_group_event") as direct, \
                mock.patch.object(group_broadcast.logger, "warning") as warned:
            group_broadcast.broadcast_member_descendant_direct_rows(self.root.pk, self.alice.pk)
        direct.assert_not_called()
        warned.assert_not_called()

    def test_subgroup_with_subgroups_refreshes_both_parents_once_each(self):
        from groups.models import Group, GroupMembership

        GroupMembership.objects.create(group=self.team, user=self.alice, role="viewer")
        # Team -> Squad, where Alice holds a direct row (so Team, Squad's
        # parent, gets the descendant parent frame as well).
        squad = Group.objects.create(name="Squad 3081own", owner=self.owner, parent=self.team)
        GroupMembership.objects.create(group=squad, user=self.alice, role="member")
        r, sent = self._run(lambda: _client(self.owner).patch(
            f"/api/v1/groups/{self.team.pk}/members/{self.alice.pk}/", {"role": "admin"}, format="json",
        ))
        self.assertEqual(r.status_code, 200, r.content)
        updated = [c.args[0] for c in sent.call_args_list if c.args[1] == "group.updated"]
        # Root (Team's parent), Team (Squad's parent), Squad (its own count):
        # one frame per channel.
        self.assertEqual(sorted(updated), sorted([self.root.pk, self.team.pk, squad.pk]))

    def test_cap_keeps_the_own_parent_first(self):
        from groups.models import Group, GroupMembership

        GroupMembership.objects.create(group=self.team, user=self.alice, role="viewer")
        squad = Group.objects.create(name="Squad cap 3081own", owner=self.owner, parent=self.team)
        GroupMembership.objects.create(group=squad, user=self.alice, role="member")
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch.object(group_broadcast, "INHERITED_ROW_FANOUT_MAX", 1):
            group_broadcast.broadcast_member_descendant_direct_rows(self.team.pk, self.alice.pk)
        self.assertEqual(set(_updated(sent)), {self.root.pk})

"""A move refreshes every group in the moved subtree that lists subgroup counts (#3149).

A move changes the inheritance chain of every group below the moved one, so
each one's ``custom_direct_count`` can change, and a group with subgroups
lists those counts in its "Subgroups below" list. Each such group gets one
``group.updated`` with its own payload, after commit, within the 500-frame
cap, with the old and new parent counted first. Tree from the issue's probe:
R > A > M > C > D and R > B; U is an admin on A and a direct member on D.
After M moves to B, C's listing of D goes from 0 to 1.
"""
from unittest import mock

from django.core.cache import cache
from django.test import TestCase

from accounts.models import User
from groups import broadcast as group_broadcast
from groups.models import Group, GroupMembership
from groups.tests.test_group_move_ui_3031 import _client


def _updated(sent):
    return {c.args[0]: c.args[2] for c in sent.call_args_list if c.args[1] == "group.updated"}


class MovedSubtreeFramesTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user(username="o3149", password="pw")
        self.u = User.objects.create_user(username="u3149", password="pw")
        self.r = Group.objects.create(name="R3149", owner=self.owner)
        GroupMembership.objects.create(group=self.r, user=self.owner, role="admin")
        self.a = Group.objects.create(name="A3149", owner=self.owner, parent=self.r)
        self.b = Group.objects.create(name="B3149", owner=self.owner, parent=self.r)
        self.m = Group.objects.create(name="M3149", owner=self.owner, parent=self.a)
        self.c = Group.objects.create(name="C3149", owner=self.owner, parent=self.m)
        self.d = Group.objects.create(name="D3149", owner=self.owner, parent=self.c)
        # A second leaf beside C: a subtree group with no subgroups lists no
        # count, so it gets no frame.
        self.leaf = Group.objects.create(name="L3149", owner=self.owner, parent=self.m)
        GroupMembership.objects.create(group=self.a, user=self.u, role="admin")
        GroupMembership.objects.create(group=self.d, user=self.u, role="member")

    def _move(self, parent):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                r = _client(self.owner).post(f"/api/v1/groups/{self.m.pk}/move/", {"parent": parent}, format="json")
            self.assertEqual(sent.call_count, 0, "nothing is sent before commit")
            for cb in callbacks:
                cb()
        self.assertEqual(r.status_code, 200, r.content)
        return sent

    def _listed_count(self, group, child):
        r = _client(self.owner).get(f"/api/v1/groups/{group.pk}/subgroups/")
        self.assertEqual(r.status_code, 200, r.content)
        rows = r.json()
        rows = rows["results"] if isinstance(rows, dict) else rows
        return next(row["custom_direct_count"] for row in rows if row["id"] == child.pk)

    def test_group_two_levels_below_the_moved_group_gets_group_updated(self):
        self.assertEqual(self._listed_count(self.c, self.d), 0)
        sent = self._move(self.b.pk)
        frames = _updated(sent)
        # The count C lists for D really changed, and C was told.
        self.assertEqual(self._listed_count(self.c, self.d), 1)
        self.assertIn(self.c.pk, frames)
        self.assertEqual(frames[self.c.pk]["id"], self.c.pk)
        self.assertIs(frames[self.c.pk]["is_starred"], False)
        # The parents and the moved group keep their frames (#3081, #3031).
        self.assertTrue({self.a.pk, self.b.pk, self.m.pk} <= set(frames), sorted(frames))
        # A subtree group without subgroups lists no count: no frame.
        self.assertNotIn(self.d.pk, frames)
        self.assertNotIn(self.leaf.pk, frames)
        self.assertNotIn(self.r.pk, frames)
        # One frame per group.
        self.assertEqual(sum(1 for c in sent.call_args_list if c.args[:2] == (self.c.pk, "group.updated")), 1)

    def test_patch_parent_and_undo_refresh_the_subtree_too(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=True):
                r = _client(self.owner).patch(f"/api/v1/groups/{self.m.pk}/", {"parent": self.b.pk}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIn(self.c.pk, _updated(sent))

        r = _client(self.owner).post(f"/api/v1/groups/{self.m.pk}/move/", {"parent": self.a.pk}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        entry_id = r.json()["history_entry_id"]
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=True):
                r = _client(self.owner).post(f"/api/v1/groups/{self.m.pk}/history/{entry_id}/undo/")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIn(self.c.pk, _updated(sent))

    def test_cap_keeps_the_parents_before_the_subtree(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch.object(group_broadcast, "INHERITED_ROW_FANOUT_MAX", 2):
            group_broadcast.broadcast_move_parents_updated(self.a.pk, self.b.pk, moved_group_id=self.m.pk)
        self.assertEqual(set(_updated(sent)), {self.a.pk, self.b.pk})
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch.object(group_broadcast, "INHERITED_ROW_FANOUT_MAX", 3):
            group_broadcast.broadcast_move_parents_updated(self.a.pk, self.b.pk, moved_group_id=self.m.pk)
        self.assertEqual(set(_updated(sent)), {self.a.pk, self.b.pk, self.c.pk})

    def test_frames_are_sent_parents_first_then_by_depth(self):
        # Give the deeper group a lower pk than a parent: send order must
        # still follow the documented order, not pk order.
        e = Group.objects.create(name="E3149", owner=self.owner, parent=self.d)
        Group.objects.create(name="F3149", owner=self.owner, parent=e)
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            group_broadcast.broadcast_move_parents_updated(self.b.pk, self.a.pk, moved_group_id=self.m.pk)
        order = [c.args[0] for c in sent.call_args_list if c.args[1] == "group.updated"]
        self.assertEqual(order, [self.a.pk, self.b.pk, self.c.pk, self.d.pk, e.pk])

    def test_reaching_the_cap_is_logged(self):
        with mock.patch("groups.broadcast.broadcast_group_event"), \
                mock.patch.object(group_broadcast, "INHERITED_ROW_FANOUT_MAX", 2), \
                self.assertLogs("groups.broadcast", level="WARNING") as logs:
            group_broadcast.broadcast_move_parents_updated(self.a.pk, self.b.pk, moved_group_id=self.m.pk)
        self.assertIn("capped", logs.output[0])

    def test_subtree_listing_is_ordered_by_depth_and_skips_leaves(self):
        e = Group.objects.create(name="E3149", owner=self.owner, parent=self.d)
        Group.objects.create(name="F3149", owner=self.owner, parent=e)
        listing = group_broadcast._moved_subtree_listing_groups(self.m.pk)
        self.assertEqual(listing, [self.c.pk, self.d.pk, e.pk])
        self.assertEqual(group_broadcast._moved_subtree_listing_groups(self.leaf.pk), [])

    def test_subtree_walk_failure_is_logged_and_swallowed(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent, \
                mock.patch("groups.broadcast._moved_subtree_listing_groups", side_effect=RuntimeError("boom")), \
                self.assertLogs("groups.broadcast", level="WARNING") as logs:
            group_broadcast.broadcast_move_parents_updated(self.a.pk, self.b.pk, moved_group_id=self.m.pk)
        # The parents' frames do not depend on the walk, so they still go out.
        self.assertEqual(set(_updated(sent)), {self.a.pk, self.b.pk})
        self.assertIn("RuntimeError", logs.output[0])
        self.assertNotIn("boom", logs.output[0])

    def test_top_level_both_sides_with_subtree_still_refreshes_it(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            group_broadcast.broadcast_move_parents_updated(None, None, moved_group_id=self.m.pk)
        self.assertEqual(set(_updated(sent)), {self.c.pk})

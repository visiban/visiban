"""Move a group from the UI: the access-impact preview and the move action (#3031),
and the descendants' ``group.updated`` after a member role change (#3070)."""
import threading
from unittest import mock, skipUnless

from django.core.cache import cache
from django.db import connection, connections
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import CardActivity
from boards.models import BoardMembership
from boards.services.reassignment import ALL_READERS_UNREDACTED, cards_needing_reassignment
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.tests.test_reassignment_3033 import _board, _card, _loaded
from groups import access_diff, hooks
from groups.access_diff import compute_access_diff
from groups.models import Group, GroupHistoryEntry, GroupMembership, GroupMoveUnassignment
from groups.serializers import _PARENT_CHAIN_RELATED

ADMIN = GroupMembership.Role.ADMIN
MEMBER = GroupMembership.Role.MEMBER
VIEWER = GroupMembership.Role.VIEWER


def _client(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


class _Tree:
    """Root -> {Platform, Backend}; Team under Platform; a board on Team.

    ``mover`` admins Root. ``plat`` is a member through Platform only (loses
    access when Team moves to Backend); ``back`` through Backend only (gains);
    ``both`` is a Platform viewer and a Backend member (role changes);
    ``member`` holds a direct row on Team (travels, unchanged).
    """

    def build(self):
        u = User.objects.create_user
        self.mover = u(username="mover", password="pw")
        self.plat = u(username="plat", password="pw", display_name="Plat")
        self.back = u(username="back", password="pw", display_name="Back")
        self.both = u(username="both", password="pw")
        self.member = u(username="member", password="pw")
        self.outsider = u(username="outsider", password="pw")
        self.root = Group.objects.create(name="Root", owner=self.mover)
        GroupMembership.objects.create(group=self.root, user=self.mover, role=ADMIN)
        self.platform = Group.objects.create(name="Platform", owner=self.mover, parent=self.root)
        self.backend = Group.objects.create(name="Backend", owner=self.mover, parent=self.root)
        self.team = Group.objects.create(name="Team", owner=self.mover, parent=self.platform)
        GroupMembership.objects.create(group=self.platform, user=self.plat, role=MEMBER)
        GroupMembership.objects.create(group=self.backend, user=self.back, role=MEMBER)
        GroupMembership.objects.create(group=self.platform, user=self.both, role=VIEWER)
        GroupMembership.objects.create(group=self.backend, user=self.both, role=MEMBER)
        GroupMembership.objects.create(group=self.team, user=self.member, role=MEMBER)
        self.board = _board("Team board", self.mover, group=self.team)
        self.plat_card = _card(self.board, "Plat's", assignee=self.plat)
        self.member_card = _card(self.board, "Member's", assignee=self.member)
        self.hidden = Group.objects.create(name="Hidden", owner=self.outsider)
        GroupMembership.objects.create(group=self.hidden, user=self.outsider, role=ADMIN)

    def preview(self, parent, user=None, **extra):
        params = {} if parent is _MISSING else {"parent": parent}
        params.update(extra)
        return _client(user or self.mover).get(f"/api/v1/groups/{self.team.pk}/move-preview/", params)

    def move(self, parent, user=None, **body):
        return _client(user or self.mover).post(
            f"/api/v1/groups/{self.team.pk}/move/", {"parent": parent, **body}, format="json",
        )


_MISSING = object()


class MovePreviewTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()

    def test_counts(self):
        r = self.preview(self.backend.pk)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["access"], {"lost": 1, "gained": 1, "role_changed": 1, "unchanged": 2})
        self.assertEqual(body["moves"], {"groups": 1, "boards": 1, "direct_members": 1})
        self.assertEqual(body["cards_assigned_to_losers"], 1)
        self.assertEqual([p["name"] for p in body["new_path"]], ["Root", "Backend"])
        self.assertIsNone(body["guard_refusal"])
        self.assertEqual(body["subgroups_at_max_depth"], 0)
        self.assertEqual(body["unassign_max"], access_diff.UNASSIGN_MAX_CARDS)

    def test_preview_writes_nothing(self):
        self.preview(self.backend.pk)
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.platform.pk)
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_top_level(self):
        body = self.preview("top").json()
        self.assertEqual(body["new_path"], [])
        # plat, both and mover inherit from the old chain only; member's row travels.
        self.assertEqual(body["access"]["lost"], 3)
        self.assertEqual(body["access"]["unchanged"], 1)

    def test_missing_parent_is_400_not_top_level(self):
        r = self.preview(_MISSING)
        self.assertEqual(r.status_code, 400)
        self.assertIn("parent", r.json())

    def test_invisible_target_gets_the_patch_answer(self):
        preview = self.preview(self.hidden.pk)
        patch = _client(self.mover).patch(f"/api/v1/groups/{self.team.pk}/", {"parent": self.hidden.pk}, format="json")
        unknown = self.preview(999999)
        self.assertEqual(preview.status_code, 400)
        self.assertEqual(preview.content, patch.content)
        self.assertEqual(preview.content, unknown.content)

    def test_non_admin_is_refused_before_any_computation(self):
        with mock.patch.object(access_diff, "compute_access_diff") as compute:
            r = self.preview(self.backend.pk, user=self.member)
        self.assertEqual(r.status_code, 403)
        compute.assert_not_called()

    def test_already_its_parent(self):
        r = self.preview(self.platform.pk)
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["parent"], ["This group is already there."])

    def test_cycle_is_400(self):
        r = _client(self.mover).get(f"/api/v1/groups/{self.platform.pk}/move-preview/", {"parent": self.team.pk})
        self.assertEqual(r.status_code, 400)

    def test_guard_refusal_is_surfaced(self):
        with mock.patch.object(hooks, "GROUP_MOVE_GUARDS", [lambda g, p, a: "Synced from the directory."]):
            body = self.preview(self.backend.pk).json()
        self.assertEqual(body["guard_refusal"], {"detail": "Synced from the directory.", "code": "group_move_refused"})

    def test_level_six_warning(self):
        node = self.team
        for i in range(2):
            node = Group.objects.create(name=f"Sub{i}", owner=self.mover, parent=node)
        deep = self.backend
        for i in range(2):
            deep = Group.objects.create(name=f"Deep{i}", owner=self.mover, parent=deep)
        # Team lands on level 5 (Root, Backend, Deep0, Deep1, Team); Sub0 on 6, Sub1 would be 7.
        r = self.preview(deep.pk)
        self.assertEqual(r.status_code, 400)
        r = self.preview(self.backend.pk)
        self.assertEqual(r.json()["subgroups_at_max_depth"], 0)
        Group.objects.filter(parent=self.team).delete()
        Group.objects.create(name="Leaf", owner=self.mover, parent=self.team)
        self.assertEqual(self.preview(deep.pk).json()["subgroups_at_max_depth"], 1)

    def test_people_lists_each_change_paginated(self):
        url = f"/api/v1/groups/{self.team.pk}/move-preview/people/"
        c = _client(self.mover)
        lost = c.get(url, {"parent": self.backend.pk, "change": "lost"}).json()
        self.assertEqual([u["id"] for u in lost["results"]], [self.plat.pk])
        self.assertEqual(lost["count"], 1)
        gained = c.get(url, {"parent": self.backend.pk, "change": "gained"}).json()
        self.assertEqual([u["id"] for u in gained["results"]], [self.back.pk])
        changed = c.get(url, {"parent": self.backend.pk, "change": "role_changed"}).json()
        self.assertEqual([u["id"] for u in changed["results"]], [self.both.pk])
        unchanged = c.get(url, {"parent": self.backend.pk, "change": "unchanged"}).json()
        self.assertEqual({u["id"] for u in unchanged["results"]}, {self.mover.pk, self.member.pk})
        self.assertEqual(unchanged["count"], 2)
        self.assertNotIn("email", lost["results"][0])
        self.assertEqual(c.get(url, {"parent": self.backend.pk, "change": "all"}).status_code, 400)
        self.assertEqual(c.get(url, {"parent": self.hidden.pk, "change": "lost"}).status_code, 400)
        self.assertEqual(_client(self.member).get(url, {"parent": self.backend.pk, "change": "lost"}).status_code, 403)

    def test_people_authorizes_before_it_validates_change(self):
        # A caller who may not move the group learns nothing from the change
        # parameter: 403 whatever it says, never the 400 that names the values.
        url = f"/api/v1/groups/{self.team.pk}/move-preview/people/"
        r = _client(self.member).get(url, {"parent": self.backend.pk, "change": "bogus"})
        self.assertEqual(r.status_code, 403, r.content)

    def test_all_content_user_on_the_old_chain_is_not_lost(self):
        site_admin = User.objects.create_user(username="siteadmin", password="pw")
        User.objects.filter(pk=site_admin.pk).update(is_site_admin=True, can_access_all_content=True)
        GroupMembership.objects.create(group=self.platform, user=site_admin, role=MEMBER)
        diff = compute_access_diff(self.team, self.backend)
        self.assertNotIn(site_admin.pk, diff.lost_user_ids)
        self.assertEqual(diff.lost_user_ids, frozenset({self.plat.pk}))
        reader = User.objects.create_user(username="reader", password="pw", can_access_all_content=True)
        self.assertEqual(self.preview(self.backend.pk, user=reader).json()["access"]["lost"], 1)
        # A group admin who is not a site admin gets the count by listed role.
        self.assertEqual(self.preview(self.backend.pk).json()["access"]["lost"], 2)

    def test_links_revoked_counts_an_old_chain_admins_invite_and_share_links(self):
        import uuid

        from boards.models import Board
        from groups.models import GroupInviteLink

        padmin = User.objects.create_user(username="padmin", password="pw")
        GroupMembership.objects.create(group=self.platform, user=padmin, role=ADMIN)
        GroupInviteLink.objects.create(
            group=self.team, created_by=padmin, token_hash="h3031-links-1", prefix="vbng_x",
            role="member", delivery="link", is_active=True,
        )
        Board.objects.filter(pk=self.board.pk).update(share_token=uuid.uuid4(), share_enabled_by=padmin)
        self.assertEqual(self.preview(self.backend.pk).json()["links_revoked"], {"invite": 1, "share": 1})
        # At top level mover lapses too, and mover's own board-admin row must not
        # hide padmin's link: a share link stands on its enabler's role only.
        self.assertTrue(BoardMembership.objects.filter(board=self.board, user=self.mover, role="admin").exists())
        self.assertEqual(self.preview("top").json()["links_revoked"], {"invite": 1, "share": 1})
        # The enabler's own board-admin row keeps the link.
        BoardMembership.objects.create(board=self.board, user=padmin, role="admin")
        self.assertEqual(self.preview(self.backend.pk).json()["links_revoked"], {"invite": 1, "share": 0})

    def test_throttled_per_user(self):
        from groups.views import GroupMovePreviewThrottle

        with mock.patch.object(GroupMovePreviewThrottle, "get_rate", return_value="2/min"):
            codes = [self.preview(self.backend.pk).status_code for _ in range(3)]
        self.assertEqual(codes, [200, 200, 429])

    def test_query_count_does_not_grow_with_people_or_cards(self):
        self.preview(self.backend.pk)
        cache.clear()
        from django.db import connection as conn
        from django.test.utils import CaptureQueriesContext

        with CaptureQueriesContext(conn) as small:
            self.preview(self.backend.pk)
        for i in range(5):
            extra = User.objects.create_user(username=f"p{i}", password="pw")
            GroupMembership.objects.create(group=self.platform, user=extra, role=MEMBER)
            _card(self.board, f"c{i}", assignee=extra)
        cache.clear()
        with CaptureQueriesContext(conn) as big:
            self.preview(self.backend.pk)
        self.assertEqual(len(big), len(small))


class MoveActionTests(_Tree, TestCase):
    def setUp(self):
        cache.clear()
        self.build()

    def test_keep_flag_moves_and_records_counts(self):
        r = self.move(self.backend.pk)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.backend.pk)
        entry = GroupHistoryEntry.objects.get(pk=body["history_entry_id"])
        self.assertEqual(entry.card_assignment, "keep_flag")
        self.assertEqual((entry.access_lost, entry.access_gained, entry.access_changed, entry.cards_affected),
                         (1, 1, 1, 1))
        self.assertEqual(body["group"]["id"], self.team.pk)
        self.assertIsNotNone(body["undo_expires_at"])
        self.assertEqual(body["cards_unassigned"], 0)
        self.plat_card.refresh_from_db()
        self.assertEqual(self.plat_card.assignee_id, self.plat.pk)

    def test_unassign_now_unassigns_records_and_undo_restores(self):
        with self.captureOnCommitCallbacks(execute=True):
            r = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["cards_unassigned"], 1)
        self.plat_card.refresh_from_db()
        self.member_card.refresh_from_db()
        self.assertIsNone(self.plat_card.assignee_id)
        self.assertEqual(self.member_card.assignee_id, self.member.pk)
        entry = GroupHistoryEntry.objects.get()
        self.assertEqual(entry.cards_affected, 1)
        row = GroupMoveUnassignment.objects.get()
        self.assertEqual((row.entry_id, row.card_id, row.previous_assignee_id),
                         (entry.pk, self.plat_card.pk, self.plat.pk))
        self.assertTrue(CardActivity.objects.filter(card=self.plat_card).exists())
        # The undo moves Team back under Platform, where plat is assignable again.
        undo = _client(self.mover).post(f"/api/v1/groups/{self.team.pk}/history/{entry.pk}/undo/")
        self.assertEqual(undo.status_code, 201, undo.content)
        self.plat_card.refresh_from_db()
        self.assertEqual(self.plat_card.assignee_id, self.plat.pk)

    def test_unassign_rejudges_each_card_under_the_lock(self):
        # The diff is computed before the lock; a card whose assignee is still
        # assignable after the move (here member's, whose direct row travels)
        # must stay assigned and leave no undo row.
        import dataclasses

        real = compute_access_diff

        def padded(group, new_parent, **kwargs):
            diff = real(group, new_parent, **kwargs)
            return dataclasses.replace(diff, unassign_card_ids=(*diff.unassign_card_ids, self.member_card.pk))

        with mock.patch.object(access_diff, "compute_access_diff", side_effect=padded):
            with self.captureOnCommitCallbacks(execute=True):
                r = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["cards_unassigned"], 1)
        self.member_card.refresh_from_db()
        self.plat_card.refresh_from_db()
        self.assertEqual(self.member_card.assignee_id, self.member.pk)
        self.assertIsNone(self.plat_card.assignee_id)
        self.assertFalse(GroupMoveUnassignment.objects.filter(card_id=self.member_card.pk).exists())
        self.assertEqual(GroupMoveUnassignment.objects.count(), 1)

    def test_unassign_over_cap_is_refused_with_the_count(self):
        with mock.patch.object(access_diff, "UNASSIGN_MAX_CARDS", 0):
            r = self.move(self.backend.pk, card_assignment="unassign")
        self.assertEqual(r.status_code, 400)
        self.assertEqual((r.json()["code"], r.json()["count"], r.json()["max"]), ("unassign_over_cap", 1, 0))
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.platform.pk)
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_client_sent_diff_is_ignored(self):
        r = self.move(
            self.backend.pk, card_assignment="unassign",
            unassign_card_ids=[self.member_card.pk], access={"lost": 0},
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.member_card.refresh_from_db()
        self.assertEqual(self.member_card.assignee_id, self.member.pk)
        self.assertEqual(GroupHistoryEntry.objects.get().access_lost, 1)

    def test_missing_parent_is_400(self):
        r = _client(self.mover).post(f"/api/v1/groups/{self.team.pk}/move/", {}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("parent", r.json())

    def test_bad_card_assignment_is_400(self):
        self.assertEqual(self.move(self.backend.pk, card_assignment="delete").status_code, 400)

    def test_same_parent_is_400(self):
        self.assertEqual(self.move(self.platform.pk).status_code, 400)
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_non_admin_and_invisible_target(self):
        self.assertEqual(self.move(self.backend.pk, user=self.member).status_code, 403)
        hidden = self.move(self.hidden.pk)
        unknown = self.move(999999)
        self.assertEqual(hidden.status_code, 400)
        self.assertEqual(hidden.content, unknown.content)

    def test_guard_refusal_envelope(self):
        with mock.patch.object(hooks, "GROUP_MOVE_GUARDS", [lambda g, p, a: "No."]):
            r = self.move(self.backend.pk)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json(), {"detail": "No.", "code": "group_move_refused"})

    def test_broadcasts_group_updated_on_commit(self):
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                resp = self.move(self.backend.pk)
                self.assertEqual(resp.status_code, 200)
            self.assertEqual(sent.call_count, 0)
            for cb in callbacks:
                cb()
        self.assertIn((self.team.pk, "group.updated"), [(c.args[0], c.args[1]) for c in sent.call_args_list])

    def test_preview_matches_the_post_move_queue(self):
        """Parity with #3033: the unassign set is what the move newly flags."""
        _card(self.board, "already", assignee=self.outsider)
        before = {f.card_id for f in cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED)}
        team = Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=self.team.pk)
        target = Group.objects.select_related(*_PARENT_CHAIN_RELATED).get(pk=self.backend.pk)
        predicted = set(compute_access_diff(team, target).unassign_card_ids)
        self.move(self.backend.pk)
        after = {f.card_id for f in cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED)}
        self.assertEqual(predicted, after - before)
        self.assertEqual(predicted, {self.plat_card.pk})

    def test_explicit_board_row_keeps_the_card(self):
        BoardMembership.objects.create(board=self.board, user=self.plat, role=BoardMembership.Role.MEMBER)
        self.assertEqual(self.preview(self.backend.pk).json()["cards_assigned_to_losers"], 0)


@skipUnless(connection.vendor == "postgresql", "interleaving needs separate PostgreSQL connections")
class ConcurrentMoveTests(_Tree, TransactionTestCase):
    """AC7: the move re-checks under the lock; a second move queues behind the first."""

    def test_second_move_waits_then_rechecks_against_the_new_parent(self):
        self.build()
        in_guard, release = threading.Event(), threading.Event()
        out = {}

        def slow_guard(group, new_parent, actor):
            if new_parent is not None and new_parent.pk == self.backend.pk:
                in_guard.set()
                release.wait(10)

        def run(name, parent):
            try:
                out[name] = self.move(parent).status_code
            finally:
                connections.close_all()

        with mock.patch.object(hooks, "GROUP_MOVE_GUARDS", [slow_guard]):
            first = threading.Thread(target=run, args=("first", self.backend.pk))
            first.start()
            self.assertTrue(in_guard.wait(10))
            second = threading.Thread(target=run, args=("second", self.backend.pk))
            second.start()
            try:
                assert_blocked_on_lock(self, second, "the second move must wait on the chain lock")
            finally:
                release.set()
                first.join(10)
                second.join(10)
        # The second re-reads the locked row: Team is already under Backend, so it is not a move.
        self.assertEqual(out, {"first": 200, "second": 400})
        self.assertEqual(GroupHistoryEntry.objects.count(), 1)


class DescendantCustomCountTests(TestCase):
    """#3070: a role change on a parent refreshes each affected descendant's group.updated."""

    def test_role_change_sends_group_updated_to_descendants_with_a_direct_row(self):
        owner = User.objects.create_user(username="owner", password="pw")
        alice = User.objects.create_user(username="alice", password="pw")
        root = Group.objects.create(name="Root", owner=owner)
        GroupMembership.objects.create(group=root, user=owner, role=ADMIN)
        eng = Group.objects.create(name="Eng", owner=owner, parent=root)
        team = Group.objects.create(name="Team", owner=owner, parent=eng)
        quiet = Group.objects.create(name="Quiet", owner=owner, parent=root)
        GroupMembership.objects.create(group=root, user=alice, role=ADMIN)
        GroupMembership.objects.create(group=team, user=alice, role=MEMBER)
        team_count = lambda frames: frames[team.pk]["custom_direct_count"]  # noqa: E731
        with mock.patch("groups.broadcast.broadcast_group_event") as sent:
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                r = _client(owner).patch(f"/api/v1/groups/{root.pk}/members/{alice.pk}/", {"role": VIEWER}, format="json")
                self.assertEqual(r.status_code, 200, r.content)
            self.assertEqual(sent.call_count, 0, "nothing is sent before commit")
            for cb in callbacks:
                cb()
        frames = {c.args[0]: c.args[2] for c in sent.call_args_list if c.args[1] == "group.updated"}
        # Alice's member row on Team now raises her above the viewer role she inherits.
        self.assertEqual(team_count(frames), 1)
        # Eng lists Team among its subgroups with that count, so it gets its
        # own group.updated too (#3081); it holds no row for Alice itself.
        self.assertEqual(frames[eng.pk]["id"], eng.pk)
        self.assertNotIn(quiet.pk, frames)
        self.assertEqual(
            sum(1 for c in sent.call_args_list if c.args[:2] == (team.pk, "group.updated")), 1,
        )


class MoveAuthorityTests(_Tree, TestCase):
    """The owner rule (2026-12-12) on all three routes, plus absent inputs and no-access callers."""

    def setUp(self):
        cache.clear()
        self.build()
        # Admin of Team (direct) and of the target Backend, but not of Team's
        # current parent chain (Platform, Root): may not move Team.
        self.team_admin = User.objects.create_user(username="teamadmin", password="pw")
        GroupMembership.objects.create(group=self.team, user=self.team_admin, role=ADMIN)
        GroupMembership.objects.create(group=self.backend, user=self.team_admin, role=ADMIN)

    def _people(self, user, **params):
        return _client(user).get(f"/api/v1/groups/{self.team.pk}/move-preview/people/", params)

    def test_group_admin_without_parent_chain_admin_is_refused_everywhere(self):
        preview = self.preview(self.backend.pk, user=self.team_admin)
        people = self._people(self.team_admin, parent=self.backend.pk, change="lost")
        move = self.move(self.backend.pk, user=self.team_admin)
        for r in (preview, people, move):
            self.assertEqual(r.status_code, 403, r.content)
        self.team.refresh_from_db()
        self.assertEqual(self.team.parent_id, self.platform.pk)
        self.assertFalse(GroupHistoryEntry.objects.exists())

    def test_top_level_group_admin_may_preview_its_own_group(self):
        top = Group.objects.create(name="Top", owner=self.team_admin)
        GroupMembership.objects.create(group=top, user=self.team_admin, role=ADMIN)
        r = _client(self.team_admin).get(f"/api/v1/groups/{top.pk}/move-preview/", {"parent": self.backend.pk})
        self.assertEqual(r.status_code, 200, r.content)

    def test_people_without_change_or_parent_is_400(self):
        no_change = self._people(self.mover, parent=self.backend.pk)
        no_parent = self._people(self.mover, change="lost")
        self.assertEqual(no_change.status_code, 400, no_change.content)
        self.assertEqual(no_parent.status_code, 400, no_parent.content)

    def test_non_member_gets_404_and_anonymous_401_on_every_route(self):
        routes = [
            ("get", f"/api/v1/groups/{self.team.pk}/move-preview/", {"parent": self.backend.pk}),
            ("get", f"/api/v1/groups/{self.team.pk}/move-preview/people/", {"parent": self.backend.pk, "change": "lost"}),
            ("post", f"/api/v1/groups/{self.team.pk}/move/", {"parent": self.backend.pk}),
        ]
        for method, url, data in routes:
            r = getattr(_client(self.outsider), method)(url, data, format="json") if method == "post" else _client(self.outsider).get(url, data)
            self.assertEqual(r.status_code, 404, (url, r.content))
            anon = getattr(APIClient(), method)(url, data)
            self.assertIn(anon.status_code, (401, 403), (url, anon.content))


class DescendantFramesQueryTests(TestCase):
    """#3070 perf: the descendant group.updated payloads cost the same queries for 2 groups or 6."""

    def _count_for(self, n):
        from django.db import connection as conn
        from django.test.utils import CaptureQueriesContext

        from groups.broadcast import _descendant_group_frames

        owner = User.objects.create_user(username=f"o{n}", password="pw")
        root = Group.objects.create(name=f"R{n}", owner=owner)
        mid = Group.objects.create(name=f"M{n}", owner=owner, parent=root)
        ids = []
        for i in range(n):
            g = Group.objects.create(name=f"G{n}-{i}", owner=owner, parent=mid)
            GroupMembership.objects.create(group=g, user=owner, role=MEMBER)
            ids.append(g.pk)
        with CaptureQueriesContext(conn) as ctx:
            frames = _descendant_group_frames(ids)
        self.assertEqual([gid for gid, _ in frames], ids)
        self.assertTrue(all("custom_direct_count" in p for _, p in frames))
        return len(ctx.captured_queries)

    def test_query_count_is_constant_in_the_number_of_groups(self):
        self.assertEqual(self._count_for(2), self._count_for(6))

"""``group_moved`` and ``group_member_role_changed`` (#3036).

Both are sent after commit (``on_commit`` + ``send_robust``) from the writer
that made the change, with plain ids and a ``source``; a rollback sends
nothing, and a failing receiver is logged without its payload.
"""

from unittest.mock import patch

from django.db import transaction
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from groups import hooks
from groups.models import Group, GroupMembership
from groups.models import GroupHistoryEntry
from groups.moves import SYSTEM, reparent_group
from groups.services import set_member_role, transfer_group_ownership
from groups.signals import group_member_role_changed, group_moved

ADMIN = GroupMembership.Role.ADMIN
MEMBER = GroupMembership.Role.MEMBER
LEAK_SENTINEL = "leak-7319.58-sentinel"


class _Receiver:
    def __init__(self, signal):
        self.calls = []
        self.signal = signal

    def __call__(self, sender, signal, **kwargs):
        self.calls.append(kwargs)

    def __enter__(self):
        self.signal.connect(self, weak=False)
        return self

    def __exit__(self, *exc):
        self.signal.disconnect(self)


class GroupMovedSignalTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="mover", password="pw")
        self.root = Group.objects.create(name="Root", owner=self.user)
        self.target = Group.objects.create(name="Target", owner=self.user)
        for g in (self.root, self.target):
            GroupMembership.objects.create(group=g, user=self.user, role=ADMIN)
        self.group = Group.objects.create(name="Team", owner=self.user, parent=self.root)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_sent_after_commit_only_with_plain_kwargs(self):
        with _Receiver(group_moved) as rx, self.captureOnCommitCallbacks(execute=False) as callbacks:
            r = self.client.patch(f"/api/v1/groups/{self.group.pk}/", {"parent": self.target.pk}, format="json")
            self.assertEqual(r.status_code, 200, r.content)
            self.assertEqual(rx.calls, [])
        with _Receiver(group_moved) as rx:
            for cb in callbacks:
                cb()
        self.assertEqual(rx.calls, [{
            "group_id": self.group.pk,
            "old_parent_id": self.root.pk,
            "new_parent_id": self.target.pk,
            "actor_id": self.user.pk,
            "source": "api",
            "history_entry_id": GroupHistoryEntry.objects.get(group=self.group, event="group.moved").pk,
            "undo_of_entry_id": None,
        }])

    def test_move_to_top_level_by_system(self):
        with _Receiver(group_moved) as rx, self.captureOnCommitCallbacks(execute=True):
            reparent_group(self.group, None, actor=SYSTEM, source="system")
        self.assertEqual(len(rx.calls), 1)
        self.assertEqual(
            (rx.calls[0]["new_parent_id"], rx.calls[0]["actor_id"], rx.calls[0]["source"]), (None, None, "system"),
        )

    def test_rollback_sends_nothing(self):
        with _Receiver(group_moved) as rx, self.captureOnCommitCallbacks(execute=True) as callbacks:
            with self.assertRaises(RuntimeError), transaction.atomic():
                reparent_group(self.group, self.target, actor=self.user, source="api")
                raise RuntimeError("roll back")
        self.assertEqual(callbacks, [])
        self.assertEqual(rx.calls, [])
        self.group.refresh_from_db()
        self.assertEqual(self.group.parent_id, self.root.pk)

    def test_refused_or_unchanged_move_sends_nothing(self):
        with _Receiver(group_moved) as rx, self.captureOnCommitCallbacks(execute=True):
            with patch.object(hooks, "GROUP_MOVE_GUARDS", [lambda g, p, a: "No."]):
                res = self.client.patch(f"/api/v1/groups/{self.group.pk}/", {"parent": self.target.pk}, format="json")
                self.assertEqual(res.status_code, 403, res.content)
            res = self.client.patch(f"/api/v1/groups/{self.group.pk}/", {"parent": self.root.pk}, format="json")
            self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(rx.calls, [])

    def test_failing_receiver_is_logged_without_payload_and_others_still_run(self):
        def broken(sender, **kwargs):
            raise ValueError(LEAK_SENTINEL)

        group_moved.connect(broken, weak=False)
        try:
            with _Receiver(group_moved) as rx, self.assertLogs("groups.signals", level="ERROR") as logs, \
                    self.captureOnCommitCallbacks(execute=True):
                reparent_group(self.group, self.target, actor=self.user, source="api")
        finally:
            group_moved.disconnect(broken)
        self.assertEqual(len(rx.calls), 1)
        log = "\n".join(logs.output)
        self.assertIn("ValueError", log)
        self.assertIn("broken", log)
        self.assertNotIn(LEAK_SENTINEL, log)


class GroupMemberRoleChangedSignalTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pw")
        self.member = User.objects.create_user(username="member", password="pw")
        self.group = Group.objects.create(name="Team", owner=self.owner)
        GroupMembership.objects.create(group=self.group, user=self.owner, role=ADMIN)
        self.membership = GroupMembership.objects.create(group=self.group, user=self.member, role=MEMBER)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _patch_role(self, role):
        return self.client.patch(
            f"/api/v1/groups/{self.group.pk}/members/{self.member.pk}/", {"role": role}, format="json",
        )

    def test_role_change_endpoint_sends_after_commit(self):
        with _Receiver(group_member_role_changed) as rx, self.captureOnCommitCallbacks(execute=False) as callbacks:
            r = self._patch_role(ADMIN)
            self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(rx.calls, [])
        with _Receiver(group_member_role_changed) as rx:
            for cb in callbacks:
                cb()
        self.assertEqual(rx.calls, [{
            "group_id": self.group.pk,
            "user_id": self.member.pk,
            "old_role": MEMBER,
            "new_role": ADMIN,
            "actor_id": self.owner.pk,
            "source": "api",
            "history_entry_id": GroupHistoryEntry.objects.get(group=self.group, event="group.role_changed").pk,
        }])

    def test_same_role_sends_nothing(self):
        with _Receiver(group_member_role_changed) as rx, self.captureOnCommitCallbacks(execute=True):
            r = self._patch_role(MEMBER)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(rx.calls, [])

    def test_ownership_transfer_promotion_sends(self):
        # The administrator route acts for a superuser only.
        type(self.owner).objects.filter(pk=self.owner.pk).update(is_superuser=True)
        with _Receiver(group_member_role_changed) as rx, self.captureOnCommitCallbacks(execute=True):
            transfer_group_ownership(
                self.group.pk, self.member.pk, require_admin_role=False, require_active=True, actor=self.owner,
            )
        self.assertEqual(
            [(c["user_id"], c["old_role"], c["new_role"]) for c in rx.calls], [(self.member.pk, MEMBER, ADMIN)],
        )

    def test_rollback_sends_nothing(self):
        with _Receiver(group_member_role_changed) as rx, self.captureOnCommitCallbacks(execute=True) as callbacks:
            with self.assertRaises(RuntimeError), transaction.atomic():
                set_member_role(self.membership, ADMIN, actor=self.owner, source="api")
                raise RuntimeError("roll back")
        self.assertEqual((callbacks, rx.calls), ([], []))

    def test_absent_actor_unknown_source_and_role_are_refused(self):
        for kwargs in (
            {"new_role": ADMIN, "actor": None, "source": "api"},
            {"new_role": ADMIN, "actor": SYSTEM, "source": "scim"},
            {"new_role": "owner", "actor": SYSTEM, "source": "system"},
        ):
            with self.subTest(**{k: str(v) for k, v in kwargs.items()}), self.assertRaises(ValueError):
                set_member_role(self.membership, **kwargs)
        self.membership.refresh_from_db()
        self.assertEqual(self.membership.role, MEMBER)

    def test_system_actor_reports_no_actor_id(self):
        with _Receiver(group_member_role_changed) as rx, self.captureOnCommitCallbacks(execute=True):
            set_member_role(self.membership, ADMIN, actor=SYSTEM, source="system")
        self.assertEqual((rx.calls[0]["actor_id"], rx.calls[0]["source"]), (None, "system"))

"""``GROUP_MOVE_GUARDS`` and the single writer ``reparent_group`` (#3036).

Pins the guard contract in ``groups/hooks.py``: only ``None`` allows a move,
every other return value and every exception refuses it (fail closed), the
exception text never reaches the client or the log, guards see the locked,
reloaded rows and the actor, and a guard that mutates its arguments cannot
change what is saved.
"""

import threading
from unittest.mock import patch

from django.db import connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.tests.lock_wait import assert_blocked_on_lock
from groups import hooks
from groups.models import Group, GroupMembership
from groups.moves import GENERIC_REFUSAL, MAX_REASON_LENGTH, SYSTEM, GroupMoveRefused, reparent_group

ADMIN = GroupMembership.Role.ADMIN
SECRET = "directory-sync-token-7319.58"


def guards(*fns):
    return patch.object(hooks, "GROUP_MOVE_GUARDS", list(fns))


class GroupMoveGuardTests(TestCase):
    def setUp(self):
        self.mover = User.objects.create_user(username="mover", password="pw")
        self.root = Group.objects.create(name="Root", owner=self.mover)
        self.target = Group.objects.create(name="Target", owner=self.mover)
        for g in (self.root, self.target):
            GroupMembership.objects.create(group=g, user=self.mover, role=ADMIN)
        self.group = Group.objects.create(name="Team", owner=self.mover, parent=self.root)
        self.client = APIClient()
        self.client.force_authenticate(self.mover)

    def _patch(self, body):
        return self.client.patch(f"/api/v1/groups/{self.group.pk}/", body, format="json")

    def _parent_id(self):
        self.group.refresh_from_db()
        return self.group.parent_id

    def test_registry_is_an_empty_list(self):
        # Enterprise appends in place; a tuple or a rebinding drops registrations.
        self.assertIsInstance(hooks.GROUP_MOVE_GUARDS, list)
        self.assertIsInstance(hooks.GROUP_MANAGED_BY_PROVIDERS, list)

    def test_no_guards_moves_as_before(self):
        with guards():
            r = self._patch({"parent": self.target.pk})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertEqual(self._parent_id(), self.target.pk)

    def test_refusal_answers_403_with_the_reason_and_code(self):
        with guards(lambda g, p, a: None, lambda g, p, a: "Managed by your directory."):
            r = self._patch({"parent": self.target.pk})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(r.json(), {"detail": "Managed by your directory.", "code": "group_move_refused"})
        self.assertEqual(self._parent_id(), self.root.pk)

    def test_refusal_rolls_back_the_rest_of_the_request(self):
        with guards(lambda g, p, a: "No."):
            r = self._patch({"parent": self.target.pk, "name": "Renamed"})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.group.refresh_from_db()
        self.assertEqual((self.group.name, self.group.parent_id), ("Team", self.root.pk))

    def test_guard_exception_fails_closed_without_leaking_its_message(self):
        def broken(group, new_parent, actor):
            raise RuntimeError(SECRET)

        with guards(broken), self.assertLogs("groups.moves", level="ERROR") as logs:
            r = self._patch({"parent": self.target.pk})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(r.json(), {"detail": GENERIC_REFUSAL, "code": "group_move_refused"})
        self.assertNotIn(SECRET, r.content.decode())
        log = "\n".join(logs.output)
        self.assertIn("RuntimeError", log)
        self.assertIn("broken", log)
        self.assertNotIn(SECRET, log)
        self.assertEqual(self._parent_id(), self.root.pk)

    def test_invalid_refusals_fail_closed_with_the_generic_reason(self):
        for value in (True, {}, {"x": 1}, 1, "", "   ", ["no"], "x" * (MAX_REASON_LENGTH + 1)):
            with self.subTest(value=repr(value)[:20]), guards(lambda g, p, a, v=value: v):
                r = self._patch({"parent": self.target.pk})
                self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
                self.assertEqual(r.json()["detail"], GENERIC_REFUSAL)
                self.assertEqual(self._parent_id(), self.root.pk)

    def test_reason_at_the_cap_is_shown(self):
        reason = "r" * MAX_REASON_LENGTH
        with guards(lambda g, p, a: reason):
            r = self._patch({"parent": self.target.pk})
        self.assertEqual(r.json()["detail"], reason)

    def test_guard_sees_the_locked_rows_and_the_actor(self):
        seen = []

        def spy(group, new_parent, actor):
            seen.append((group.pk, group.parent_id, getattr(new_parent, "pk", None), actor))

        with guards(spy):
            self._patch({"parent": self.target.pk})
        self.assertEqual(seen, [(self.group.pk, self.root.pk, self.target.pk, self.mover)])

    def test_guard_gets_the_reloaded_row_not_the_callers_stale_instance(self):
        root2 = Group.objects.create(name="Root2", owner=self.mover)
        GroupMembership.objects.create(group=root2, user=self.mover, role=ADMIN)
        stale = Group.objects.get(pk=self.group.pk)
        Group.objects.filter(pk=stale.pk).update(parent=root2)
        seen = []
        with guards(lambda g, p, a: seen.append((g, g.parent_id))):
            result = reparent_group(stale, self.target, actor=self.mover, source="api")
        self.assertTrue(result.moved)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][1], root2.pk)
        self.assertIsNot(seen[0][0], stale)

    def test_guard_runs_on_a_move_to_top_level(self):
        seen = []
        with guards(lambda g, p, a: seen.append(p) or "Not to top level."):
            r = self._patch({"parent": None})
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(seen, [None])
        self.assertEqual(self._parent_id(), self.root.pk)

    def test_guard_is_not_called_when_the_parent_does_not_change(self):
        seen = []
        with guards(lambda g, p, a: seen.append(1) or "No."):
            r = self._patch({"parent": self.root.pk, "name": "Renamed"})
            r2 = self._patch({"name": "Again"})
        self.assertEqual((r.status_code, r2.status_code), (200, 200))
        self.assertEqual(seen, [])

    def test_guard_mutating_its_arguments_changes_nothing_saved(self):
        def meddler(group, new_parent, actor):
            group.name = "Hijacked"
            group.parent = None
            group.parent_id = None
            new_parent.name = "Hijacked too"

        with guards(meddler):
            r = self._patch({"parent": self.target.pk})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.group.refresh_from_db()
        self.target.refresh_from_db()
        self.assertEqual((self.group.name, self.group.parent_id), ("Team", self.target.pk))
        self.assertEqual(self.target.name, "Target")

    def test_rule_failures_answer_before_any_guard(self):
        seen = []
        with guards(lambda g, p, a: seen.append(1)):
            r = self._patch({"parent": self.group.pk})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(seen, [])

    # --- the service itself -------------------------------------------------

    def test_absent_actor_is_refused(self):
        with self.assertRaises(ValueError):
            reparent_group(self.group, self.target, actor=None, source="api")
        self.assertEqual(self._parent_id(), self.root.pk)

    def test_unknown_source_is_refused(self):
        with self.assertRaises(ValueError):
            reparent_group(self.group, self.target, actor=self.mover, source="scim")

    def test_system_actor_reaches_the_guard_and_skips_authority_rules(self):
        seen = []
        with guards(lambda g, p, a: seen.append(a)):
            result = reparent_group(self.group, None, actor=SYSTEM, source="system")
        self.assertEqual(seen, [SYSTEM])
        self.assertTrue(result.moved)
        self.assertIsNone(self._parent_id())

    def test_system_actor_still_gets_the_structural_rules(self):
        from rest_framework.exceptions import ValidationError

        child = Group.objects.create(name="Child", owner=self.mover, parent=self.group)
        with self.assertRaises(ValidationError):
            reparent_group(self.group, child, actor=SYSTEM, source="system")

    def test_service_refusal_raises_group_move_refused(self):
        with guards(lambda g, p, a: "No."), self.assertRaises(GroupMoveRefused) as ctx:
            reparent_group(self.group, self.target, actor=self.mover, source="api")
        self.assertEqual((ctx.exception.reason, ctx.exception.code), ("No.", "group_move_refused"))

    def test_unchanged_parent_is_not_a_move(self):
        result = reparent_group(self.group, self.root, actor=self.mover, source="api")
        self.assertFalse(result.moved)


class GroupMoveGuardUnderLockTests(TransactionTestCase):
    """A guard runs while the chain rows are locked; a racing move waits, then re-checks.

    PostgreSQL only: SQLite has no row locks.
    """

    def setUp(self):
        if connection.vendor == "sqlite":
            self.skipTest("Requires PostgreSQL row locks.")
        self.user = User.objects.create_user(username="racer", password="pw")
        self.x = Group.objects.create(name="X", owner=self.user)
        self.y = Group.objects.create(name="Y", owner=self.user)
        for g in (self.x, self.y):
            GroupMembership.objects.create(group=g, user=self.user, role=ADMIN)

    def test_racing_move_waits_for_the_guarded_move_then_sees_its_result(self):
        in_guard, release = threading.Event(), threading.Event()
        results = {}

        def slow_guard(group, new_parent, actor):
            if group.pk == self.x.pk:
                in_guard.set()
                release.wait(10)

        def move(key, group, parent):
            try:
                with transaction.atomic():
                    reparent_group(group, parent, actor=self.user, source="api")
                results[key] = "moved"
            except Exception as exc:  # noqa: BLE001 - recorded for the assertion
                results[key] = type(exc).__name__
            finally:
                connections.close_all()

        with guards(slow_guard):
            first = threading.Thread(target=move, args=("x_under_y", self.x, self.y), name="guarded")
            first.start()
            self.assertTrue(in_guard.wait(10))
            second = threading.Thread(target=move, args=("y_under_x", self.y, self.x), name="racer")
            second.start()
            try:
                assert_blocked_on_lock(self, second, "the racing move must wait on the guarded move's chain lock")
            finally:
                release.set()
                first.join(10)
                second.join(10)

        # The racer re-checked under the lock against the committed move: a cycle.
        self.assertEqual(results, {"x_under_y": "moved", "y_under_x": "ValidationError"})
        self.x.refresh_from_db()
        self.y.refresh_from_db()
        self.assertEqual((self.x.parent_id, self.y.parent_id), (self.y.pk, None))


class CheckParentChangeAbsentActorTests(TestCase):
    """The move rules deny when there is no actor to judge (#1075)."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner3036", password="pw")
        self.root = Group.objects.create(name="Root", owner=self.owner)
        self.group = Group.objects.create(name="Team", owner=self.owner, parent=self.root)

    def test_missing_anonymous_or_lookalike_actor_is_refused(self):
        from django.contrib.auth.models import AnonymousUser
        from rest_framework.exceptions import PermissionDenied

        from groups.serializers import check_parent_change

        class Lookalike:
            pk = None
            is_authenticated = False
            can_access_all_content = True

        for actor in (None, AnonymousUser(), Lookalike()):
            with self.subTest(actor=type(actor).__name__), self.assertRaises(PermissionDenied):
                check_parent_change(None, self.group, actor)

    def test_serializer_without_a_request_is_refused(self):
        from rest_framework.exceptions import PermissionDenied

        from groups.serializers import GroupSerializer

        with self.assertRaises(PermissionDenied):
            GroupSerializer(self.group, context={})._check_parent_change(None, self.group)

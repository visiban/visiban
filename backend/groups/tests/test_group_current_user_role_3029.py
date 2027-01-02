"""``current_user_role`` and ``current_user_role_source`` on group payloads (#3029).

The Groups browser draws a solid Admin chip for a direct role and a dashed one
for an inherited role, and the detail panel names where access comes from.
The role is the highest membership in the capped parent chain (the rule boards
inherit); the source names the ancestor holding it, null when it is direct.
"""
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from groups.broadcast import without_viewer_specific_group_fields
from groups.models import Group, GroupMembership, group_role_resolver
from groups.serializers import GroupSerializer, full_group_access

Role = GroupMembership.Role


class CurrentUserRoleTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="gowner3029", password="x")
        self.user = User.objects.create_user(username="viewer3029", password="x")
        self.parent = Group.objects.create(name="Parent", owner=self.owner)
        self.sub = Group.objects.create(name="Sub", owner=self.owner, parent=self.parent)
        self.leaf = Group.objects.create(name="Leaf", owner=self.owner, parent=self.sub)
        GroupMembership.objects.create(group=self.parent, user=self.owner, role=Role.ADMIN)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _join(self, group, role):
        GroupMembership.objects.update_or_create(group=group, user=self.user, defaults={"role": role})

    def _list(self):
        response = self.client.get("/api/v1/groups/")
        self.assertEqual(response.status_code, 200, response.content)
        return {
            g["id"]: (g["current_user_role"], g["current_user_role_source"])
            for g in response.json()["results"]
        }

    def test_direct_role_has_no_source(self):
        self._join(self.parent, Role.ADMIN)
        rows = self._list()
        self.assertEqual(rows[self.parent.id], ("admin", None))

    def test_inherited_role_names_its_source(self):
        self._join(self.parent, Role.ADMIN)
        rows = self._list()
        source = {"id": self.parent.id, "name": "Parent"}
        self.assertEqual(rows[self.sub.id], ("admin", source))
        self.assertEqual(rows[self.leaf.id], ("admin", source))

    def test_highest_membership_wins(self):
        self._join(self.parent, Role.ADMIN)
        self._join(self.sub, Role.VIEWER)
        rows = self._list()
        source = {"id": self.parent.id, "name": "Parent"}
        self.assertEqual(rows[self.sub.id], ("admin", source))
        self.assertEqual(rows[self.leaf.id], ("admin", source))

    def test_navigation_only_ancestor_is_null(self):
        self._join(self.sub, Role.MEMBER)
        response = self.client.get("/api/v1/groups/")
        parent = next(g for g in response.json()["results"] if g["id"] == self.parent.id)
        self.assertTrue(parent["navigation_only"])
        self.assertIsNone(parent["current_user_role"])
        self.assertIsNone(parent["current_user_role_source"])

    def test_all_content_user_is_site_admin(self):
        self.user.can_access_all_content = True
        self.user.save(update_fields=["can_access_all_content"])
        rows = self._list()
        self.assertEqual(rows[self.sub.id], ("site_admin", None))

    def test_retrieve_and_subgroups_carry_fields(self):
        self._join(self.parent, Role.COLLABORATOR)
        detail = self.client.get(f"/api/v1/groups/{self.sub.id}/").json()
        self.assertEqual(detail["current_user_role"], "collaborator")
        self.assertEqual(detail["current_user_role_source"], {"id": self.parent.id, "name": "Parent"})
        subs = self.client.get(f"/api/v1/groups/{self.parent.id}/subgroups/").json()
        self.assertEqual(subs[0]["current_user_role"], "collaborator")

    def test_out_of_set_stored_role_is_ignored(self):
        # choices is not enforced on save; such a row grants nothing (Rule 9).
        GroupMembership.objects.create(group=self.parent, user=self.user, role="superuser")
        role_of = group_role_resolver(self.user)
        self.assertEqual(role_of(self.sub), (None, None))

    # -- absent input (#1075) -------------------------------------------------

    def test_serializer_without_context_reports_no_role(self):
        self._join(self.parent, Role.ADMIN)
        data = GroupSerializer(self.sub).data
        self.assertIsNone(data["current_user_role"])
        self.assertIsNone(data["current_user_role_source"])

    def test_full_access_context_without_viewer_reports_no_role(self):
        # The broadcast and Django admin paths pass full_group_access and no request.
        self._join(self.parent, Role.ADMIN)
        data = GroupSerializer(self.sub, context={"group_access": full_group_access}).data
        self.assertFalse(data["navigation_only"])
        self.assertIsNone(data["current_user_role"])
        self.assertIsNone(data["current_user_role_source"])

    def test_broadcast_strip_drops_both_fields(self):
        payload = {"id": 1, "current_user_role": "admin", "current_user_role_source": None, "name": "x"}
        self.assertEqual(without_viewer_specific_group_fields(payload), {"id": 1, "name": "x"})

    # -- perf (AC11) ----------------------------------------------------------

    def test_list_query_count_same_for_10_and_70_groups(self):
        # A direct membership on a root; the tree under it grows from 10 groups
        # to 70 across six levels, so only the row count changes.
        root = Group.objects.create(name="Root", owner=self.owner)
        self._join(root, Role.ADMIN)

        def build(n):
            # A six-level chain first, so the accessible-id down-walk runs the
            # same number of levels for both sizes; the rest spread across it.
            Group.objects.filter(name__startswith="T-").delete()
            chain = [root]
            for i in range(5):
                chain.append(Group.objects.create(name=f"T-chain-{i}", owner=self.owner, parent=chain[-1]))
            for i in range(n - 6):
                Group.objects.create(name=f"T-{i}", owner=self.owner, parent=chain[i % 5])

        def count():
            with CaptureQueriesContext(connection) as ctx:
                response = self.client.get("/api/v1/groups/", {"page_size": 200})
            self.assertEqual(response.status_code, 200)
            return len(ctx.captured_queries), len(response.json()["results"])

        build(10)
        small, small_rows = count()
        build(70)
        large, large_rows = count()
        self.assertGreater(large_rows, small_rows + 50)
        self.assertEqual(small, large)

    def _build_children(self, parent, n):
        Group.objects.filter(name__startswith="C-").delete()
        for i in range(n):
            # Every child carries its own subgroup so the per-row counts and
            # the role walk run for each row, not just for empty leaves.
            child = Group.objects.create(name=f"C-{i}", owner=self.owner, parent=parent)
            Group.objects.create(name=f"C-{i}-x", owner=self.owner, parent=child)

    def _count(self, url, params=None):
        with CaptureQueriesContext(connection) as ctx:
            response = self.client.get(url, params or {})
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        rows = body["results"] if isinstance(body, dict) else body
        self.assertTrue(all("current_user_role" in r for r in rows))
        return len(ctx.captured_queries), len(rows)

    def test_subgroups_query_count_same_for_3_and_30_children(self):
        self._join(self.parent, Role.MEMBER)
        url = f"/api/v1/groups/{self.parent.id}/subgroups/"
        self._build_children(self.parent, 3)
        small, small_rows = self._count(url)
        self._build_children(self.parent, 30)
        large, large_rows = self._count(url)
        self.assertGreater(large_rows, small_rows + 20)
        self.assertEqual(small, large)

    def test_subgroups_paged_query_count_same_for_3_and_30_children(self):
        self._join(self.parent, Role.MEMBER)
        url = f"/api/v1/groups/{self.parent.id}/subgroups/paged/"
        self._build_children(self.parent, 3)
        small, small_rows = self._count(url, {"page_size": 50})
        self._build_children(self.parent, 30)
        large, large_rows = self._count(url, {"page_size": 50})
        self.assertGreater(large_rows, small_rows + 20)
        self.assertEqual(small, large)

    # -- absent input: anonymous viewer (#1075) -------------------------------

    def test_anonymous_request_user_reports_no_role(self):
        from django.contrib.auth.models import AnonymousUser
        from rest_framework.test import APIRequestFactory

        self._join(self.parent, Role.ADMIN)
        request = APIRequestFactory().get("/api/v1/groups/")
        request.user = AnonymousUser()
        data = GroupSerializer(
            self.sub, context={"request": request, "group_access": full_group_access},
        ).data
        self.assertIsNone(data["current_user_role"])
        self.assertIsNone(data["current_user_role_source"])

    def test_anonymous_resolver_grants_no_role(self):
        from django.contrib.auth.models import AnonymousUser

        self._join(self.parent, Role.ADMIN)
        self.assertEqual(group_role_resolver(AnonymousUser())(self.sub), (None, None))
        self.assertEqual(group_role_resolver(None)(self.sub), (None, None))

    def test_anonymous_list_is_rejected(self):
        response = APIClient().get("/api/v1/groups/")
        self.assertIn(response.status_code, (401, 403))

    # -- broadcast-only serializations skip the role query --------------------

    def test_rename_builds_role_once_for_the_response_not_the_frame(self):
        from unittest.mock import patch

        self._join(self.parent, Role.ADMIN)
        with patch("groups.serializers.group_role_resolver", wraps=group_role_resolver) as spy:
            with self.captureOnCommitCallbacks(execute=False):
                response = self.client.patch(
                    f"/api/v1/groups/{self.sub.id}/", {"name": "Sub2"}, format="json",
                )
        self.assertEqual(response.status_code, 200, response.content)
        # The response still carries the role (the update serializer's context).
        self.assertEqual(response.json()["current_user_role"], "admin")
        # One resolver for the response; the broadcast-only re-serialization
        # passes _NO_GROUP_ROLE and builds none.
        self.assertEqual(spy.call_count, 1)

    def test_health_status_action_response_keeps_role(self):
        self._join(self.parent, Role.ADMIN)
        response = self.client.post(
            f"/api/v1/groups/{self.sub.id}/health-status/", {"status": "at_risk"}, format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["current_user_role"], "admin")
        self.assertEqual(response.json()["current_user_role_source"], {"id": self.parent.id, "name": "Parent"})

    # -- schema ---------------------------------------------------------------

    def test_group_serializer_keeps_its_schema_deprecations(self):
        # The role-source schema serializer once sat between the
        # deprecate_fields decorator and GroupSerializer, so the decorator
        # flagged the wrong class and the Group schema lost both deprecations.
        from groups.serializers import GroupRoleSourceSerializer

        annotation = getattr(GroupSerializer, "_spectacular_annotation", {})
        self.assertEqual(
            set(annotation.get("deprecate_fields", [])), {"default_board_member_role", "allowed_priorities"},
        )
        self.assertNotIn("deprecate_fields", getattr(GroupRoleSourceSerializer, "_spectacular_annotation", {}))

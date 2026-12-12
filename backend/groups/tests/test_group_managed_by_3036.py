"""The read-only ``managed_by`` group field and its provider hook (#3036)."""

from collections.abc import Mapping
from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from groups import hooks
from groups.managed_by import MAX_LABEL_LENGTH, resolve_managed_by
from groups.models import Group, GroupMembership
from groups.serializers import GroupSerializer

ADMIN = GroupMembership.Role.ADMIN
LEAK_SENTINEL = "leak-7319.58-sentinel"


def providers(*fns):
    return patch.object(hooks, "GROUP_MANAGED_BY_PROVIDERS", list(fns))


class ManagedByFieldTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="admin", password="pw")
        self.root = Group.objects.create(name="Root", owner=self.user)
        self.a = Group.objects.create(name="A", owner=self.user, parent=self.root)
        self.b = Group.objects.create(name="B", owner=self.user, parent=self.root)
        for g in (self.a, self.b):
            GroupMembership.objects.create(group=g, user=self.user, role=ADMIN)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _list(self):
        r = self.client.get("/api/v1/groups/")
        self.assertEqual(r.status_code, 200, r.content)
        rows = r.json()
        rows = rows["results"] if isinstance(rows, dict) else rows
        return {row["id"]: row for row in rows}

    def test_null_without_providers(self):
        rows = self._list()
        self.assertTrue(all(row["managed_by"] is None for row in rows.values()))
        self.assertIsNone(self.client.get(f"/api/v1/groups/{self.a.pk}/").json()["managed_by"])

    def test_list_calls_each_provider_once_with_every_visible_group(self):
        calls = []

        def provider(ids):
            calls.append(sorted(ids))
            return {self.a.pk: "  Okta  "}

        with providers(provider):
            rows = self._list()
        self.assertEqual(rows[self.a.pk]["managed_by"], "Okta")
        self.assertIsNone(rows[self.b.pk]["managed_by"])
        # Root is navigation-only for this user: never passed, always null.
        self.assertEqual(calls, [sorted([self.a.pk, self.b.pk])])
        self.assertIsNone(rows[self.root.pk]["managed_by"])

    def test_subgroup_endpoints_call_each_provider_once(self):
        child = Group.objects.create(name="Child", owner=self.user, parent=self.a)
        GroupMembership.objects.create(group=child, user=self.user, role=ADMIN)
        for path in ("subgroups/", "subgroups/paged/"):
            calls = []

            def provider(ids, calls=calls):
                calls.append(sorted(ids))
                return {child.pk: "Okta"}

            with self.subTest(path=path), providers(provider):
                r = self.client.get(f"/api/v1/groups/{self.a.pk}/{path}")
                self.assertEqual(r.status_code, 200, r.content)
                rows = r.json()
                rows = rows["results"] if isinstance(rows, dict) else rows
                self.assertEqual([row["managed_by"] for row in rows], ["Okta"])
                self.assertEqual(calls, [[child.pk]])

    def test_navigation_only_group_is_null_even_when_a_provider_names_it(self):
        with providers(lambda ids: {self.root.pk: "Okta"}):
            data = GroupSerializer(self.root, context={"group_access": lambda g: False}).data
        self.assertTrue(data["navigation_only"])
        self.assertIsNone(data["managed_by"])

    def test_serializer_without_context_withholds_it(self):
        # No viewer to judge (#1075): navigation-only, so null.
        with providers(lambda ids: {self.a.pk: "Okta"}):
            self.assertIsNone(GroupSerializer(self.a).data["managed_by"])

    def test_detail_resolves_one_group(self):
        with providers(lambda ids: {gid: "Entra" for gid in ids}):
            r = self.client.get(f"/api/v1/groups/{self.a.pk}/")
        self.assertEqual(r.json()["managed_by"], "Entra")

    def test_patch_and_create_ignore_managed_by(self):
        r = self.client.patch(f"/api/v1/groups/{self.a.pk}/", {"managed_by": "Forged", "name": "A2"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(r.json()["managed_by"])
        r = self.client.post("/api/v1/groups/", {"name": "New", "managed_by": "Forged"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertIsNone(r.json()["managed_by"])
        self.assertIsNone(self.client.get(f"/api/v1/groups/{r.json()['id']}/").json()["managed_by"])

    def test_no_provider_costs_no_query(self):
        with self.assertNumQueries(0):
            self.assertEqual(resolve_managed_by([self.a.pk, self.b.pk]), {})


class ResolveManagedByTests(TestCase):
    def test_first_valid_label_wins(self):
        with providers(lambda ids: {1: None, 2: "First"}, lambda ids: {1: "Second", 2: "Ignored"}):
            self.assertEqual(resolve_managed_by([1, 2]), {1: "Second", 2: "First"})

    def test_later_providers_only_get_unresolved_ids(self):
        seen = []
        with providers(lambda ids: {1: "One"}, lambda ids: seen.append(ids) or {}):
            resolve_managed_by([1, 2, 2])
        self.assertEqual(seen, [(2,)])

    def test_provider_error_becomes_null_and_is_logged_without_message(self):
        def broken(ids):
            raise RuntimeError("secret-7319.58")

        with providers(broken, lambda ids: {2: "Okta"}), self.assertLogs("groups.managed_by", "ERROR") as logs:
            self.assertEqual(resolve_managed_by([1, 2]), {2: "Okta"})
        self.assertIn("RuntimeError", logs.output[0])
        self.assertNotIn("secret-7319.58", "\n".join(logs.output))

    def test_invalid_labels_are_dropped(self):
        bad = {1: 7, 2: "", 3: "   ", 4: "x" * (MAX_LABEL_LENGTH + 1), 5: ["Okta"]}
        with providers(lambda ids: bad), self.assertLogs("groups.managed_by", "WARNING"):
            self.assertEqual(resolve_managed_by(list(bad)), {})
        with providers(lambda ids: {1: "x" * MAX_LABEL_LENGTH}):
            self.assertEqual(resolve_managed_by([1]), {1: "x" * MAX_LABEL_LENGTH})

    def test_non_mapping_result_is_ignored(self):
        with providers(lambda ids: [(1, "Okta")]), self.assertLogs("groups.managed_by", "ERROR"):
            self.assertEqual(resolve_managed_by([1]), {})

    def test_mapping_whose_reads_raise_is_a_provider_error(self):
        class Exploding(Mapping):
            def __getitem__(self, key):
                raise RuntimeError(LEAK_SENTINEL)

            def get(self, key, default=None):
                raise RuntimeError(LEAK_SENTINEL)

            def __iter__(self):
                return iter(())

            def __len__(self):
                return 0

        with providers(lambda ids: Exploding()), self.assertLogs("groups.managed_by", "ERROR") as logs:
            self.assertEqual(resolve_managed_by([1]), {})
        self.assertIn("RuntimeError", logs.output[0])
        self.assertNotIn(LEAK_SENTINEL, "\n".join(logs.output))

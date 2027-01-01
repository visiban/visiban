"""The group members list flags all-content members for group admins who are site admins (#2075)."""

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from groups.models import Group, GroupMembership

ADMIN = GroupMembership.Role.ADMIN
MEMBER = GroupMembership.Role.MEMBER
VIEWER = GroupMembership.Role.VIEWER


class MembersAllContentFlagTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="g2075admin", password="pw")
        self.plain = User.objects.create_user(username="g2075member", password="pw")
        self.ac = User.objects.create_user(username="g2075ac", password="pw")
        self.ac.can_access_all_content = True
        self.ac.save(update_fields=["can_access_all_content"])
        # Reads the key through User.is_site_admin, with an ordinary admin row.
        self.site_admin = User.objects.create_user(username="g2075site", password="pw", is_site_admin=True)
        self.parent = Group.objects.create(name="Parent", owner=self.admin)
        self.child = Group.objects.create(name="Child", owner=self.admin, parent=self.parent)
        for g in (self.parent, self.child):
            GroupMembership.objects.create(group=g, user=self.admin, role=ADMIN)
        GroupMembership.objects.create(group=self.child, user=self.site_admin, role=ADMIN)
        GroupMembership.objects.create(group=self.child, user=self.plain, role=MEMBER)
        GroupMembership.objects.create(group=self.child, user=self.ac, role=VIEWER)
        GroupMembership.objects.create(group=self.parent, user=User.objects.create_user(username="g2075inh", password="pw"), role=VIEWER)
        # An all-content member listed only through the parent group.
        self.inh_ac = User.objects.create_user(username="g2075inhac", password="pw")
        self.inh_ac.can_access_all_content = True
        self.inh_ac.save(update_fields=["can_access_all_content"])
        GroupMembership.objects.create(group=self.parent, user=self.inh_ac, role=VIEWER)

    def _rows(self, reader):
        c = APIClient()
        c.force_authenticate(reader)
        r = c.get(f"/api/v1/groups/{self.child.pk}/members/")
        self.assertEqual(r.status_code, 200)
        rows = {row["user"]["username"]: row for row in r.json()}
        paged = c.get(f"/api/v1/groups/{self.child.pk}/members/paged/")
        self.assertEqual(paged.status_code, 200)
        self.assertEqual({row["user"]["username"]: row for row in paged.json()["results"]}, rows)
        return rows

    def test_site_admin_reader_sees_flag_on_every_row_and_stored_role_kept(self):
        rows = self._rows(self.site_admin)
        self.assertIs(rows["g2075ac"]["has_all_content_access"], True)
        self.assertEqual(rows["g2075ac"]["role"], "viewer")
        self.assertIs(rows["g2075member"]["has_all_content_access"], False)
        self.assertTrue(rows["g2075inh"]["is_inherited"])
        self.assertIs(rows["g2075inh"]["has_all_content_access"], False)
        self.assertTrue(rows["g2075inhac"]["is_inherited"])
        self.assertIs(rows["g2075inhac"]["has_all_content_access"], True)

    def test_group_admin_reader_gets_the_stored_roles_and_no_flag(self):
        rows = self._rows(self.admin)
        self.assertEqual([name for name, row in rows.items() if "has_all_content_access" in row], [])
        for name in ("g2075ac", "g2075inhac", "g2075inh"):
            self.assertEqual(rows[name]["role"], "viewer")
        # The member-controls lock signal stays, on direct rows.
        self.assertIs(rows["g2075site"]["is_site_admin"], True)
        self.assertIs(rows["g2075ac"]["is_site_admin"], False)
        self.assertNotIn("is_site_admin", rows["g2075inhac"])

    def test_site_admin_who_is_not_a_group_admin_gets_no_flag(self):
        GroupMembership.objects.filter(user=self.site_admin).update(role=MEMBER)
        for row in self._rows(self.site_admin).values():
            self.assertNotIn("has_all_content_access", row)

    def test_non_admin_reader_gets_no_flag(self):
        for row in self._rows(self.plain).values():
            self.assertNotIn("has_all_content_access", row)

    def test_inherited_only_admin_and_viewer_readers(self):
        # A site admin who is admin on the parent only (no direct row on the
        # child) sees the flag; a viewer does not.
        inh_admin = User.objects.create_user(username="g2075inhadmin", password="pw", is_site_admin=True)
        GroupMembership.objects.create(group=self.parent, user=inh_admin, role=ADMIN)
        for row in self._rows(inh_admin).values():
            self.assertIn("has_all_content_access", row)
        self.assertIn("has_all_content_access", self._rows(self.ac)["g2075ac"])
        viewer = User.objects.create_user(username="g2075viewer", password="pw")
        GroupMembership.objects.create(group=self.child, user=viewer, role=VIEWER)
        for row in self._rows(viewer).values():
            self.assertNotIn("has_all_content_access", row)

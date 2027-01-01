"""Tests for group transfer_ownership endpoint — all paths (#402, #694)."""
from unittest.mock import patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from groups.models import Group, GroupMembership


def _make_group(owner, name="Group"):
    group = Group.objects.create(name=name, owner=owner)
    GroupMembership.objects.create(group=group, user=owner, role=GroupMembership.Role.ADMIN)
    return group


class TransferOwnershipTests(TestCase):
    """Covers #402: transfer_ownership endpoint — success, non-member, non-owner, self."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.admin_member = User.objects.create_user(username="admin_member", password="pass")
        self.regular_member = User.objects.create_user(username="regular_member", password="pass")
        self.outsider = User.objects.create_user(username="outsider", password="pass")
        self.group = _make_group(self.owner, "Transfer Group")
        GroupMembership.objects.create(
            group=self.group, user=self.admin_member, role=GroupMembership.Role.ADMIN
        )
        GroupMembership.objects.create(
            group=self.group, user=self.regular_member, role=GroupMembership.Role.MEMBER
        )
        self.client = APIClient()
        self.url = f"/api/v1/groups/{self.group.id}/transfer-ownership/"

    def test_successful_transfer(self):
        """Owner transfers ownership to an admin member with correct confirmation."""
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.admin_member.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.admin_member.id)
        # Previous owner should remain as admin member
        self.assertTrue(
            GroupMembership.objects.filter(
                group=self.group, user=self.owner, role=GroupMembership.Role.ADMIN
            ).exists()
        )

    def test_transfer_to_deactivated_admin_fails(self):
        """A deactivated admin cannot be made owner over REST (#1828).

        The Django admin transfer already required an active account; the REST
        route did not, so the owner could hand the group to an account that
        cannot sign in, leaving it repairable only by a superuser.
        """
        self.admin_member.is_active = False
        self.admin_member.save(update_fields=["is_active"])
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.admin_member.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json(), {"detail": "New owner must be an active user."})
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)

    def test_transfer_to_non_member_fails(self):
        """Transferring to a user who is not a group member must fail."""
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.outsider.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)

    def test_transfer_to_non_admin_member_fails(self):
        """Transferring to a member who is not an admin must fail."""
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.regular_member.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)

    def test_transfer_by_non_owner_fails(self):
        """A non-owner (even an admin member) cannot transfer ownership."""
        self.client.force_authenticate(self.admin_member)
        r = self.client.post(self.url, {
            "new_owner_id": self.admin_member.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)

    def test_transfer_to_self_is_noop_or_error(self):
        """Transferring ownership to yourself succeeds and leaves the owner as is."""
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.owner.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)

    def test_wrong_confirmation_fails(self):
        """Incorrect confirmation text must be rejected."""
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.admin_member.id,
            "confirmation": "wrong name",
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)

    def test_unauthenticated_request_rejected(self):
        """Unauthenticated users cannot call transfer-ownership."""
        anon = APIClient()
        r = anon.post(self.url, {
            "new_owner_id": self.admin_member.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    @patch("groups.broadcast.broadcast_group_event")
    @patch("groups.views.transaction.on_commit", side_effect=lambda fn: fn())
    def test_broadcast_fired_after_successful_transfer(self, _mock_on_commit, mock_broadcast):
        """A group.updated broadcast must be emitted on the group channel (#694).

        transaction.on_commit() is patched to fire immediately because TestCase wraps
        each test in a savepoint rather than a real transaction, so on_commit callbacks
        would never execute without the patch.
        """
        self.client.force_authenticate(self.owner)
        r = self.client.post(self.url, {
            "new_owner_id": self.admin_member.id,
            "confirmation": self.group.name,
        })
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        mock_broadcast.assert_called_once()
        gid_arg, event_arg, data_arg = mock_broadcast.call_args.args
        self.assertEqual(gid_arg, self.group.id)
        self.assertEqual(event_arg, "group.updated")
        self.assertEqual(data_arg["id"], self.group.id)
        self.assertEqual(data_arg["owner"]["id"], self.admin_member.id)

    @patch("boards.broadcast.broadcast_board_event")
    @patch("groups.broadcast.broadcast_group_event")
    def test_no_broadcast_on_failed_transfer(self, mock_group, mock_board):
        """No broadcast on either channel when the transfer is rejected."""
        self.client.force_authenticate(self.owner)
        rejected = {
            "wrong confirmation": {"new_owner_id": self.admin_member.id, "confirmation": "wrong"},
            # Refused by the service, inside the view's transaction.
            "not a member": {"new_owner_id": 999999, "confirmation": self.group.name},
        }
        for label, body in rejected.items():
            with self.subTest(label), self.captureOnCommitCallbacks(execute=True):
                r = self.client.post(self.url, body)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        mock_group.assert_not_called()
        mock_board.assert_not_called()


class TransferOwnershipNonObjectBodyTests(TestCase):
    """A JSON body that isn't an object must 400, never 500 (#1120).

    `transfer_ownership` reads `request.data.get("new_owner_id")` etc.
    without first checking the parsed body is a mapping. A body that's valid
    JSON but not a JSON *object* — a bare number, string, array, `null`, or
    bool — made every `.get()` call raise `AttributeError`, uncaught, as an
    unhandled 500. Found by the `backend-schema-fuzz` CI job's negative-data
    fuzzing (same class as CardViewSet.move's fix).
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.group = _make_group(self.owner, "Group")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        self.url = f"/api/v1/groups/{self.group.id}/transfer-ownership/"

    def _post_raw_json(self, body):
        import json
        return self.client.post(self.url, data=json.dumps(body), content_type="application/json")

    def test_bare_number_body_400s(self):
        resp = self._post_raw_json(-9464115)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_bare_array_body_400s(self):
        resp = self._post_raw_json([1, 2, 3])
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_null_body_400s(self):
        resp = self._post_raw_json(None)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)


class TransferOwnershipInLockTests(TestCase):
    """The owner is re-checked under the group row lock."""

    def test_owner_changed_after_view_check_returns_400(self):
        from groups import services as group_services

        owner = User.objects.create_user(username="lk_owner", password="pass")
        heir = User.objects.create_user(username="lk_heir", password="pass")
        other = User.objects.create_user(username="lk_other", password="pass")
        group = _make_group(owner, "Lock Group")
        for u in (heir, other):
            GroupMembership.objects.create(group=group, user=u, role=GroupMembership.Role.ADMIN)
        real = group_services.transfer_group_ownership

        def owner_moves_first(group_id, *args, **kwargs):
            # Another transfer commits between the view's owner check and the lock.
            Group.objects.filter(pk=group_id).update(owner=other)
            return real(group_id, *args, **kwargs)

        client = APIClient()
        client.force_authenticate(owner)
        with patch("groups.services.transfer_group_ownership", side_effect=owner_moves_first):
            r = client.post(
                f"/api/v1/groups/{group.id}/transfer-ownership/",
                {"new_owner_id": heir.id, "confirmation": group.name},
            )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json()["detail"], "Only the group owner can transfer ownership.")
        group.refresh_from_db()
        self.assertEqual(group.owner_id, other.id)


class TransferOwnershipSubgroupTests(TestCase):
    """#3671: on a subgroup, only a direct active admin can receive ownership.

    The owner's picker is built from the members list, so the list has to carry
    what the transfer rule reads: ``is_inherited``, ``role`` and ``is_active``.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.direct_admin = User.objects.create_user(username="direct_admin", password="pass")
        self.inherited_admin = User.objects.create_user(username="inherited_admin", password="pass")
        self.direct_member = User.objects.create_user(username="direct_member", password="pass")
        self.outsider = User.objects.create_user(username="outsider", password="pass")
        self.parent = _make_group(self.owner, "Parent")
        GroupMembership.objects.create(
            group=self.parent, user=self.inherited_admin, role=GroupMembership.Role.ADMIN
        )
        self.group = Group.objects.create(name="Child", owner=self.owner, parent=self.parent)
        for user, role in (
            (self.owner, GroupMembership.Role.ADMIN),
            (self.direct_admin, GroupMembership.Role.ADMIN),
            (self.direct_member, GroupMembership.Role.MEMBER),
        ):
            GroupMembership.objects.create(group=self.group, user=user, role=role)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        self.url = f"/api/v1/groups/{self.group.id}/transfer-ownership/"

    def _transfer(self, user):
        return self.client.post(self.url, {"new_owner_id": user.id, "confirmation": "Child"})

    def test_direct_admin_accepted(self):
        self.assertEqual(self._transfer(self.direct_admin).status_code, status.HTTP_200_OK)

    def test_inherited_admin_non_admin_and_outsider_refused(self):
        for user, detail in (
            (self.inherited_admin, "New owner must already be a group member."),
            (self.direct_member, "New owner must be an admin of this group."),
            (self.outsider, "New owner must already be a group member."),
        ):
            with self.subTest(user=user.username):
                r = self._transfer(user)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(r.data["detail"], detail)
        self.group.refresh_from_db()
        self.assertEqual(self.group.owner_id, self.owner.id)
        self.assertFalse(
            GroupMembership.objects.filter(group=self.group, user=self.inherited_admin).exists()
        )

    def test_inherited_admin_has_no_invite_route_to_a_direct_admin_row(self):
        """The picker's hint promises no shortcut: no invite grants admin, and a
        lower-role invite is refused below the inherited admin role (Rule 25)."""
        links = f"/api/v1/groups/{self.group.id}/invite-links/"
        r = self.client.post(links, {"role": "admin"})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        token = self.client.post(links, {"role": "member"}).data["token"]
        self.client.force_authenticate(self.inherited_admin)
        r = self.client.post(f"/api/v1/groups/join/{token}/")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.data["code"], "below_inherited_admin")

    def _rows(self, path="members"):
        data = self.client.get(f"/api/v1/groups/{self.group.id}/{path}/").data
        rows = data["results"] if path == "members/paged" else data
        return {row["user"]["username"]: row for row in rows}

    def test_owner_sees_account_state_on_direct_rows_only(self):
        self.direct_admin.is_active = False
        self.direct_admin.save(update_fields=["is_active"])
        for path in ("members", "members/paged"):
            with self.subTest(path=path):
                rows = self._rows(path)
                self.assertIs(rows["direct_admin"]["is_active"], False)
                self.assertIs(rows["owner"]["is_active"], True)
                self.assertTrue(rows["inherited_admin"]["is_inherited"])
                self.assertNotIn("is_active", rows["inherited_admin"])

    def test_other_readers_do_not_see_account_state(self):
        for reader in (self.direct_admin, self.direct_member, self.inherited_admin):
            self.client.force_authenticate(reader)
            for path in ("members", "members/paged"):
                with self.subTest(reader=reader.username, path=path):
                    for row in self._rows(path).values():
                        self.assertNotIn("is_active", row)

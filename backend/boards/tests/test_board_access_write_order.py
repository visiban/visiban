"""A write that changes who can reach a board judges the caller under its lock.

Member add, role change and removal, board invites, the share link and a board's
group are written after the board row lock is granted. The caller's role is read
again at that point (``boards.views._helpers.require_board_admin_reread``,
security invariants Rule 35), so a write that waited behind a change to the
caller's own role is answered on the role they have now.

The ordering cases need PostgreSQL. The others run everywhere.
"""

from types import SimpleNamespace
from unittest import mock, skipUnless

from django.contrib import admin
from django.contrib.auth.models import AnonymousUser, Permission
from django.core.exceptions import PermissionDenied as DjangoPermissionDenied
from django.db import connection, transaction
from django.test import TestCase, TransactionTestCase
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from boards.models import Board, BoardInviteLink, BoardMembership
from boards.tests.lock_wait import run_queued_behind
from boards.views._helpers import require_board_admin_reread, require_board_owner_reread
from groups.models import Group, GroupMembership

_Role = BoardMembership.Role


def _client(user):
    client = APIClient()
    # A fresh instance per request, as authentication loads one.
    client.force_authenticate(User.objects.get(pk=user.pk))
    return client


class _BoardData:
    def setUp(self):
        super().setUp()
        SiteSetting.get()
        self.owner = User.objects.create_user(username="wo_owner", password="pw")
        self.admin = User.objects.create_user(username="wo_admin", password="pw")
        self.member = User.objects.create_user(username="wo_member", password="pw")
        self.newcomer = User.objects.create_user(username="wo_new", password="pw")
        self.board = Board.objects.create(name="Order", owner=self.owner)
        for user, role in ((self.owner, "admin"), (self.admin, "admin"), (self.member, "member")):
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        self.url = f"/api/v1/boards/{self.board.pk}/"

    def role_of(self, user):
        return (
            BoardMembership.objects.filter(board=self.board, user=user)
            .values_list("role", flat=True).first()
        )

    def set_role(self, actor, user, role):
        return _client(actor).post(f"{self.url}members/", {"user_id": user.pk, "role": role}, format="json")

    def remove(self, actor, user):
        return _client(actor).delete(f"{self.url}members/{user.pk}/")


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class QueuedBoardAccessWriteTests(_BoardData, TransactionTestCase):
    def after_removal(self, write):
        """``write`` queued behind the removal of ``self.admin``, its caller."""
        first, second = run_queued_behind(self, lambda: self.remove(self.owner, self.admin), write)
        self.assertEqual(first.status_code, 204, getattr(first, "data", None))
        self.assertEqual(second.status_code, 403, getattr(second, "data", None))
        self.assertEqual(list(second.data), ["detail"])
        self.assertIsNone(self.role_of(self.admin))
        return second

    def test_board_delete_behind_an_owner_change(self):
        def change_owner():
            Board.objects.select_for_update().get(pk=self.board.pk)
            return Board.objects.filter(pk=self.board.pk).update(owner=self.admin)

        _, second = run_queued_behind(self, change_owner, lambda: _client(self.owner).delete(self.url))
        self.assertEqual(second.status_code, 403, getattr(second, "data", None))
        self.assertTrue(Board.objects.filter(pk=self.board.pk).exists())

    def test_board_delete_behind_a_change_to_all_content_access(self):
        everywhere = User.objects.create_user(username="wo_all", password="pw")
        User.objects.filter(pk=everywhere.pk).update(can_access_all_content=True)

        def withdraw():
            Board.objects.select_for_update().get(pk=self.board.pk)
            return User.objects.filter(pk=everywhere.pk).update(can_access_all_content=False)

        _, second = run_queued_behind(self, withdraw, lambda: _client(everywhere).delete(self.url))
        self.assertEqual(second.status_code, 403, getattr(second, "data", None))
        self.assertTrue(Board.objects.filter(pk=self.board.pk).exists())

    def test_own_membership_write_behind_a_removal(self):
        self.after_removal(lambda: self.set_role(self.admin, self.admin, "admin"))

    def test_own_membership_write_behind_a_demotion(self):
        first, second = run_queued_behind(
            self,
            lambda: self.set_role(self.owner, self.admin, "viewer"),
            lambda: self.set_role(self.admin, self.admin, "admin"),
        )
        self.assertEqual((first.status_code, second.status_code), (200, 403))
        self.assertEqual(self.role_of(self.admin), _Role.VIEWER)

    def test_member_add_behind_a_removal(self):
        self.after_removal(lambda: self.set_role(self.admin, self.newcomer, "admin"))
        self.assertIsNone(self.role_of(self.newcomer))

    def test_member_removal_behind_a_removal(self):
        self.after_removal(lambda: self.remove(self.admin, self.member))
        self.assertEqual(self.role_of(self.member), _Role.MEMBER)

    def test_invite_link_create_behind_a_removal(self):
        self.after_removal(lambda: _client(self.admin).post(
            f"{self.url}invite-links/",
            {"name": "x", "role": "member", "expiry_days": 7}, format="json",
        ))
        self.assertFalse(BoardInviteLink.objects.exists())

    def test_share_link_turn_off_behind_a_removal(self):
        self.board.issue_share_token()
        self.board.save(update_fields=Board.SHARE_LINK_FIELDS)
        self.after_removal(lambda: _client(self.admin).delete(f"{self.url}share/"))
        self.board.refresh_from_db()
        self.assertIsNotNone(self.board.share_token)

    def test_invite_send_behind_a_removal(self):
        with mock.patch("visiban.invite_email.invite_email_enabled", return_value=True):
            self.after_removal(lambda: _client(self.admin).post(
                f"{self.url}invite-links/send/",
                {"email": "someone@example.com", "role": "member", "expiry_days": 7}, format="json",
            ))
        self.assertFalse(BoardInviteLink.objects.exists())

    def test_group_change_behind_a_removal(self):
        group = Group.objects.create(name="G", owner=self.admin)
        GroupMembership.objects.create(group=group, user=self.admin, role="admin")
        for label, write in (
            ("move-group", lambda: _client(self.admin).post(
                f"{self.url}move-group/", {"group_id": group.pk}, format="json")),
            ("patch", lambda: _client(self.admin).patch(self.url, {"group": group.pk}, format="json")),
        ):
            with self.subTest(label):
                BoardMembership.objects.update_or_create(
                    board=self.board, user=self.admin, defaults={"role": "admin"})
                self.after_removal(write)
                self.board.refresh_from_db()
                self.assertIsNone(self.board.group_id)

    def test_write_behind_a_removal_from_the_board_group(self):
        """An admin through the board's group, removed from it by a write that holds the board row."""
        group = Group.objects.create(name="G", owner=self.owner)
        GroupMembership.objects.create(group=group, user=self.owner, role="admin")
        GroupMembership.objects.create(group=group, user=self.newcomer, role="admin")
        Board.objects.filter(pk=self.board.pk).update(group=group)

        def leave():
            Board.objects.select_for_update(no_key=True).get(pk=self.board.pk)
            return GroupMembership.objects.filter(group=group, user=self.newcomer).delete()

        _, second = run_queued_behind(
            self, leave, lambda: self.set_role(self.newcomer, self.newcomer, "admin"))
        self.assertEqual(second.status_code, 403)
        self.assertIsNone(self.role_of(self.newcomer))

    def test_account_change_committed_while_waiting(self):
        def deactivate():
            Board.objects.select_for_update(no_key=True).get(pk=self.board.pk)
            return User.objects.filter(pk=self.admin.pk).update(is_active=False)

        _, second = run_queued_behind(
            self, deactivate, lambda: self.set_role(self.admin, self.newcomer, "admin"))
        self.assertEqual(second.status_code, 403)
        self.assertIsNone(self.role_of(self.newcomer))

    def test_site_admin_rule_uses_the_current_flag(self):
        """A board admin who stops being a site admin no longer changes a site admin's row."""
        User.objects.filter(pk__in=[self.admin.pk, self.member.pk]).update(is_site_admin=True)
        for label, write in (
            ("role", lambda: self.set_role(self.admin, self.member, "viewer")),
            ("remove", lambda: self.remove(self.admin, self.member)),
        ):
            with self.subTest(label):
                User.objects.filter(pk=self.admin.pk).update(is_site_admin=True)

                def demote():
                    Board.objects.select_for_update(no_key=True).get(pk=self.board.pk)
                    return User.objects.filter(pk=self.admin.pk).update(is_site_admin=False)

                _, second = run_queued_behind(self, demote, write)
                self.assertEqual(second.status_code, 403)
                self.assertEqual(self.role_of(self.member), _Role.MEMBER)

    def test_queued_writes_by_a_current_admin_still_apply(self):
        first, second = run_queued_behind(
            self,
            lambda: self.set_role(self.owner, self.member, "viewer"),
            lambda: self.set_role(self.admin, self.newcomer, "member"),
        )
        self.assertEqual((first.status_code, second.status_code), (200, 201))
        first, second = run_queued_behind(
            self,
            lambda: self.set_role(self.owner, self.newcomer, "viewer"),
            lambda: self.remove(self.admin, self.member),
        )
        self.assertEqual((first.status_code, second.status_code), (200, 204))
        self.assertEqual(self.role_of(self.newcomer), _Role.VIEWER)
        self.assertIsNone(self.role_of(self.member))


    def test_create_in_a_group_behind_a_change_to_the_account(self):
        group = Group.objects.create(name="G", owner=self.owner)
        everywhere = User.objects.create_user(username="wo_all", password="pw")
        for change in ({"can_access_all_content": False}, {"is_active": False}):
            with self.subTest(**change):
                User.objects.filter(pk=everywhere.pk).update(can_access_all_content=True, is_active=True)

                def apply():
                    Group.objects.select_for_update().get(pk=group.pk)
                    return User.objects.filter(pk=everywhere.pk).update(**change)

                _, second = run_queued_behind(self, apply, lambda: _client(everywhere).post(
                    "/api/v1/boards/", {"name": "Late", "group": group.pk}, format="json"))
                self.assertEqual(second.status_code, 400, getattr(second, "data", None))
                self.assertEqual(list(second.data), ["group"])
                self.assertFalse(Board.objects.filter(name="Late").exists())

    def test_django_admin_board_add_and_delete_behind_a_change_to_the_account(self):
        group = Group.objects.create(name="G", owner=self.owner)
        staff = User.objects.create_user(username="wo_staff", password="pw", is_staff=True)
        staff.user_permissions.set(Permission.objects.filter(codename__in=["add_board", "delete_board"]))
        boards = admin.site._registry[Board]
        rows = Board.objects.filter(pk=self.board.pk)
        new = Board(name="Late", owner=self.owner, group=group)
        writes = (
            ("add", group, lambda r: boards.save_model(r, new, None, False)),
            ("delete", self.board, lambda r: boards.delete_model(r, rows.get())),
            ("bulk delete", self.board, lambda r: boards.delete_queryset(r, rows)),
        )
        for label, row, write in writes:
            with self.subTest(label):
                User.objects.filter(pk=staff.pk).update(is_staff=True)
                request = SimpleNamespace(user=User.objects.get(pk=staff.pk))

                def change():
                    type(row).objects.select_for_update().get(pk=row.pk)
                    return User.objects.filter(pk=staff.pk).update(is_staff=False)

                def attempt():
                    try:
                        with transaction.atomic():  # as the admin's change view runs it
                            write(request)
                    except DjangoPermissionDenied:
                        return "refused"
                    return "saved"

                _, second = run_queued_behind(self, change, attempt)
                self.assertEqual(second, "refused")
        self.assertEqual(list(Board.objects.values_list("name", flat=True)), ["Order"])


class CreateInGroupRereadTests(_BoardData, TestCase):
    def test_the_stored_account_decides(self):
        """The account changes after the serializer's check and before the one under the lock."""
        from boards.views import boards as board_views

        group = Group.objects.create(name="G", owner=self.owner)
        everywhere = User.objects.create_user(username="wo_all", password="pw")
        real = board_views.lock_group_for_board_placement
        for change, status in (
            ({"can_access_all_content": False}, 400), ({"is_active": False}, 400), ({}, 201),
        ):
            with self.subTest(**change):
                User.objects.filter(pk=everywhere.pk).update(can_access_all_content=True, is_active=True)

                def then_changed(pk):
                    if change:
                        User.objects.filter(pk=everywhere.pk).update(**change)
                    return real(pk)

                client = _client(everywhere)
                with mock.patch.object(
                    board_views, "lock_group_for_board_placement", side_effect=then_changed
                ) as lock:
                    response = client.post(
                        "/api/v1/boards/", {"name": "Late", "group": group.pk}, format="json")
                lock.assert_called_once()
                self.assertEqual(response.status_code, status, response.data)
                self.assertEqual(Board.objects.filter(name="Late").exists(), status == 201)


class RequireBoardAdminRereadTests(_BoardData, TestCase):
    def test_returns_the_stored_account_and_role(self):
        account, role = require_board_admin_reread(self.admin, self.board)
        self.assertEqual((account.pk, role), (self.admin.pk, _Role.ADMIN))
        self.assertIsNot(account, self.admin)

    def test_absent_or_anonymous_caller_is_refused(self):
        for user in (None, AnonymousUser(), User()):
            with self.subTest(user=type(user).__name__), self.assertRaises(PermissionDenied):
                require_board_admin_reread(user, self.board)

    def test_reads_the_rows_not_the_instances(self):
        everywhere = User.objects.create_user(username="wo_all", password="pw")
        everywhere.can_access_all_content = True  # on the instance only
        with self.assertRaises(PermissionDenied):
            require_board_admin_reread(everywhere, self.board)
        User.objects.filter(pk=self.admin.pk).update(is_active=False)
        with self.assertRaises(PermissionDenied):
            require_board_admin_reread(self.admin, self.board)

    def test_delete_check_refuses_an_absent_caller_and_a_non_owner(self):
        for user in (None, AnonymousUser(), User(), self.admin):
            with self.subTest(user=getattr(user, "username", None)), self.assertRaises(PermissionDenied):
                require_board_owner_reread(user, self.board)
        require_board_owner_reread(self.owner, self.board)

    def test_deleted_board_is_a_404(self):
        board = Board.objects.get(pk=self.board.pk)
        Board.objects.filter(pk=self.board.pk).delete()
        with self.assertRaises(NotFound):
            require_board_admin_reread(self.admin, board)

    def test_invite_revoke_judges_the_caller_again(self):
        link, _raw = BoardInviteLink.generate(
            board=self.board, created_by=self.owner, name="x", role="member", single_use=False,
            expires_at=None, delivery=BoardInviteLink.Delivery.LINK,
        )
        client = _client(self.admin)
        from boards.views import invites

        real = invites._require_board_admin

        def then_removed(pk, user):
            board = real(pk, user)
            BoardMembership.objects.filter(board=board, user=user).delete()
            return board

        with mock.patch.object(invites, "_require_board_admin", side_effect=then_removed):
            response = client.delete(f"{self.url}invite-links/{link.pk}/")
        self.assertEqual(response.status_code, 403)
        link.refresh_from_db()
        self.assertIsNone(link.revoked_at)


class ShareTurnOffRereadTests(_BoardData, TestCase):
    def test_a_deactivated_account_cannot_turn_the_link_off(self):
        self.board.issue_share_token()
        self.board.save(update_fields=Board.SHARE_LINK_FIELDS)
        client = _client(self.admin)
        User.objects.filter(pk=self.admin.pk).update(is_active=False)
        response = client.delete(f"{self.url}share/")
        self.assertEqual(response.status_code, 403, getattr(response, "data", None))
        self.board.refresh_from_db()
        self.assertIsNotNone(self.board.share_token)


class DjangoAdminActorTests(_BoardData, TestCase):
    """The Django admin's board and membership writes judge the stored account."""

    def setUp(self):
        super().setUp()
        self.staff = User.objects.create_user(username="wo_staff", password="pw", is_staff=True)
        self.staff.user_permissions.set(Permission.objects.filter(
            content_type__app_label="boards",
            codename__in=["add_boardmembership", "change_boardmembership", "delete_boardmembership", "change_board",
                          "add_board", "delete_board"],
        ))
        self.request = SimpleNamespace(user=User.objects.get(pk=self.staff.pk))
        self.memberships = admin.site._registry[BoardMembership]
        self.boards = admin.site._registry[Board]
        self.row = BoardMembership.objects.get(board=self.board, user=self.member)

    def _writes(self):
        self.row.role = "admin"
        board = Board.objects.get(pk=self.board.pk)
        board.owner = self.staff
        new = BoardMembership(board=self.board, user=self.newcomer, role="admin")
        rows = BoardMembership.objects.filter(pk=self.row.pk)
        return (
            ("change", lambda: self.memberships.save_model(self.request, self.row, None, True)),
            ("add", lambda: self.memberships.save_model(self.request, new, None, False)),
            ("delete", lambda: self.memberships.delete_model(self.request, self.row)),
            ("bulk delete", lambda: self.memberships.delete_queryset(self.request, rows)),
            ("owner", lambda: self.boards.save_model(self.request, board, None, True)),
            ("board add", lambda: self.boards.save_model(
                self.request, Board(name="New", owner=self.owner), None, False)),
            ("board delete", lambda: self.boards.delete_model(self.request, board)),
            ("board bulk delete", lambda: self.boards.delete_queryset(
                self.request, Board.objects.filter(pk=self.board.pk))),
        )

    def _assert_all_refused(self):
        for label, write in self._writes():
            with self.subTest(label), self.assertRaises(DjangoPermissionDenied):
                write()
        self.assertEqual(self.role_of(self.member), _Role.MEMBER)
        self.assertIsNone(self.role_of(self.newcomer))
        self.board.refresh_from_db()
        self.assertEqual(self.board.owner_id, self.owner.pk)

    def test_account_that_lost_staff_access_is_refused(self):
        for flag in ("is_active", "is_staff"):
            User.objects.filter(pk=self.staff.pk).update(is_active=True, is_staff=True)
            User.objects.filter(pk=self.staff.pk).update(**{flag: False})
            with self.subTest(flag):
                self._assert_all_refused()

    def test_account_that_lost_the_permission_is_refused(self):
        self.staff.user_permissions.clear()
        self._assert_all_refused()

    def test_current_staff_account_still_saves(self):
        self.row.role = "admin"
        self.memberships.save_model(self.request, self.row, None, True)
        self.assertEqual(self.role_of(self.member), _Role.ADMIN)

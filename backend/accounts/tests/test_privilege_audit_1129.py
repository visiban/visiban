"""Account deactivation/reactivation and site invite links are audit-logged (#1129).

The access-flag half of #1129 shipped in #1830 (``test_access_flag_grants_1830``).
This module covers the rest: ``user.deactivated`` / ``user.reactivated`` on every
admin route that changes ``is_active``, and ``invite_link.created`` /
``invite_link.revoked`` on the site invite create, email-send and revoke views.

Same rules as the other action-log tests: the row shares the change's
transaction (a failed write rolls the change back), a resubmitted value writes
nothing, and the metadata carries ids only: no email, no token, no prefix.
"""
import smtplib
import threading
from io import StringIO
from unittest import mock, skipUnless

from django.contrib import admin as django_admin
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection, connections
from django.test import RequestFactory, TestCase, TransactionTestCase, override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from accounts.admin import VisibanUserAdmin
from accounts.models import AdminActionLog, InviteLink, User
from accounts.tests.test_admin_access_revocation import _form_data

Action = AdminActionLog.Action
PW = "auditpass1129!"
RECIPIENT = "Audit.Hire1129@Example.org"
STATE_ACTIONS = (Action.USER_DEACTIVATED, Action.USER_REACTIVATED)
INVITE_ACTIONS = (Action.INVITE_LINK_CREATED, Action.INVITE_LINK_REVOKED)


def _site_admin(name):
    user = User.objects.create_user(username=name, password=PW)
    User.objects.filter(pk=user.pk).update(is_site_admin=True)
    return User.objects.get(pk=user.pk)


def _rows(actions):
    return list(AdminActionLog.objects.filter(action__in=actions).order_by("id"))


def _failing_write(actions):
    """Patch ``record`` to fail on *actions* only, leaving other rows alone."""
    real_record = AdminActionLog.record

    def record(*, action, **kwargs):
        if action in actions:
            raise RuntimeError("log down")
        return real_record(action=action, **kwargs)

    return mock.patch.object(AdminActionLog, "record", side_effect=record)


class _Base(TestCase):
    def setUp(self):
        self.admin = _site_admin("admin_1129")
        # A second active site admin keeps the site-admin floor satisfied.
        self.other_admin = _site_admin("admin2_1129")
        self.target = User.objects.create_user(
            username="target_1129", email="target_1129@example.com", password=PW
        )
        self.client_api = APIClient()
        self.client_api.force_authenticate(self.admin)

    def assert_state_row(self, row, action, *, source, actor=None, revoked=None):
        actor = actor or self.admin
        self.assertEqual(row.action, action)
        self.assertEqual(row.source, source)
        self.assertEqual(row.actor_id, actor.pk)
        self.assertEqual(row.actor_username, actor.username)
        expected = {"target_id": self.target.pk, "target_username": self.target.username}
        if revoked is not None:
            expected["site_invite_links_revoked"] = revoked
        self.assertEqual(row.metadata, expected)
        self.assertNotIn(self.target.email, str(row.metadata))


class AdminApiAccountStateTests(_Base):
    def _patch(self, payload, client=None):
        return (client or self.client_api).patch(
            f"/api/v1/admin/users/{self.target.pk}/", payload, format="json"
        )

    def _deactivate(self, client=None):
        return (client or self.client_api).post(
            f"/api/v1/admin/users/{self.target.pk}/deactivate/", {}, format="json"
        )

    def test_patch_deactivation_is_recorded_with_the_revoked_invite_count(self):
        # A site admin's pending links are revoked with the deactivation and
        # counted on its row, not logged one row each.
        User.objects.filter(pk=self.target.pk).update(is_site_admin=True)
        InviteLink.generate(created_by=self.target)
        InviteLink.generate(created_by=self.target)
        r = self._patch({"is_active": False})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        (row,) = _rows(STATE_ACTIONS)
        self.assert_state_row(
            row, Action.USER_DEACTIVATED, source=AdminActionLog.Source.ADMIN_API, revoked=2
        )
        self.assertEqual(_rows(INVITE_ACTIONS), [])

    def test_patch_reactivation_is_recorded(self):
        User.objects.filter(pk=self.target.pk).update(is_active=False)
        r = self._patch({"is_active": True})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        (row,) = _rows(STATE_ACTIONS)
        self.assert_state_row(row, Action.USER_REACTIVATED, source=AdminActionLog.Source.ADMIN_API)

    def test_patch_resubmitting_the_stored_value_writes_nothing(self):
        self.assertEqual(self._patch({"is_active": True}).status_code, status.HTTP_200_OK)
        User.objects.filter(pk=self.target.pk).update(is_active=False)
        self.assertEqual(self._patch({"is_active": False}).status_code, status.HTTP_200_OK)
        self.assertEqual(_rows(STATE_ACTIONS), [])

    def test_patch_failed_log_write_rolls_the_deactivation_back(self):
        InviteLink.generate(created_by=self.target)
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(self.admin)
        with _failing_write(STATE_ACTIONS):
            r = self._patch({"is_active": False}, client=client)
        self.assertEqual(r.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_active)
        self.assertTrue(
            InviteLink.objects.filter(created_by=self.target, revoked_at__isnull=True).exists()
        )

    def test_patch_failed_log_write_rolls_the_reactivation_back(self):
        User.objects.filter(pk=self.target.pk).update(is_active=False)
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(self.admin)
        with _failing_write(STATE_ACTIONS):
            r = self._patch({"is_active": True}, client=client)
        self.assertEqual(r.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.target.refresh_from_db()
        self.assertFalse(self.target.is_active)

    def test_deactivate_endpoint_is_recorded_once(self):
        r = self._deactivate()
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        (row,) = _rows(STATE_ACTIONS)
        self.assert_state_row(
            row, Action.USER_DEACTIVATED, source=AdminActionLog.Source.ADMIN_API, revoked=0
        )

    def test_deactivate_endpoint_repeat_is_refused_and_writes_nothing(self):
        self._deactivate()
        self.assertEqual(self._deactivate().status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(len(_rows(STATE_ACTIONS)), 1)

    def test_deactivate_endpoint_failed_log_write_rolls_the_deactivation_back(self):
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(self.admin)
        with _failing_write(STATE_ACTIONS):
            r = self._deactivate(client=client)
        self.assertEqual(r.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_active)

    def test_action_log_endpoint_filters_on_the_new_actions(self):
        self._deactivate()
        r = self.client_api.get("/api/v1/admin/action-log/", {"action": "user.deactivated"})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertEqual(r.json()["count"], 1)
        self.assertEqual(r.json()["results"][0]["actor_username"], self.admin.username)


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class DjangoAdminAccountStateTests(_Base):
    def setUp(self):
        super().setUp()
        self.root = User.objects.create_superuser(
            username="root_1129", email="root_1129@example.com", password=PW
        )
        self.client.force_login(self.root)

    def _post(self, **overrides):
        self.target.refresh_from_db()
        return self.client.post(
            reverse("admin:accounts_user_change", args=[self.target.pk]),
            _form_data(self.target, **overrides),
        )

    def test_deactivation_and_reactivation_are_recorded(self):
        self.assertEqual(self._post(is_active="").status_code, 302)
        self.assertEqual(self._post(is_active="on").status_code, 302)
        deactivated, reactivated = _rows(STATE_ACTIONS)
        source = AdminActionLog.Source.DJANGO_ADMIN
        self.assert_state_row(
            deactivated, Action.USER_DEACTIVATED, source=source, actor=self.root, revoked=0
        )
        self.assert_state_row(reactivated, Action.USER_REACTIVATED, source=source, actor=self.root)

    def test_edit_that_leaves_is_active_alone_writes_nothing(self):
        self.assertEqual(self._post(first_name="Renamed").status_code, 302)
        self.assertEqual(_rows(STATE_ACTIONS), [])

    def test_failed_log_write_rolls_the_deactivation_back(self):
        # Called directly: the admin view's own exception handling is not the
        # point, the transaction around save_model is.
        model_admin = VisibanUserAdmin(User, django_admin.site)
        request = RequestFactory().post("/")
        request.user = self.root
        self.target.is_active = False
        with _failing_write(STATE_ACTIONS), self.assertRaises(RuntimeError):
            model_admin.save_model(request, self.target, form=None, change=True)
        self.target.refresh_from_db()
        self.assertTrue(self.target.is_active)


@override_settings(INVITE_EMAIL_ENABLED=True, DEMO_MODE=False, FRONTEND_URL="https://kanban.acme.test")
class SiteInviteLinkAuditTests(_Base):
    LIST = "/api/v1/admin/invite-links/"
    SEND = "/api/v1/admin/invite-links/send/"

    def setUp(self):
        super().setUp()
        cache.clear()
        self.addCleanup(cache.clear)

    def assert_no_secret(self, row, *, raw_token=None):
        text = str(row.metadata)
        self.assertNotIn("vbnl_", text)
        self.assertNotIn(RECIPIENT.lower(), text.lower())
        if raw_token:
            self.assertNotIn(raw_token, text)

    def test_link_creation_is_recorded_without_the_token(self):
        r = self.client_api.post(self.LIST, {"expires_in_days": 7, "single_use": True}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.content)
        (row,) = _rows(INVITE_ACTIONS)
        link = InviteLink.objects.get(pk=r.json()["id"])
        self.assertEqual(row.action, Action.INVITE_LINK_CREATED)
        self.assertEqual(row.actor_id, self.admin.pk)
        self.assertEqual(row.source, AdminActionLog.Source.ADMIN_API)
        self.assertEqual(
            row.metadata,
            {
                "invite_id": link.pk,
                "delivery": "link",
                "single_use": True,
                "expires_at": link.expires_at.isoformat(),
            },
        )
        self.assert_no_secret(row, raw_token=r.json()["raw_token"])

    def test_failed_log_write_leaves_no_link(self):
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(self.admin)
        with _failing_write(INVITE_ACTIONS):
            r = client.post(self.LIST, {}, format="json")
        self.assertEqual(r.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertFalse(InviteLink.objects.exists())

    def test_emailed_invite_is_recorded_without_the_address(self):
        r = self.client_api.post(self.SEND, {"email": RECIPIENT}, format="json")
        self.assertEqual(r.status_code, status.HTTP_202_ACCEPTED, r.content)
        (row,) = _rows(INVITE_ACTIONS)
        self.assertEqual(row.action, Action.INVITE_LINK_CREATED)
        self.assertEqual(row.metadata["delivery"], "email")
        self.assertTrue(row.metadata["single_use"])
        self.assert_no_secret(row)

    def test_emailed_invite_failed_log_write_sends_nothing(self):
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(self.admin)
        with _failing_write(INVITE_ACTIONS), mock.patch(
            "visiban.invite_email.send_invite_message"
        ) as send:
            r = client.post(self.SEND, {"email": RECIPIENT}, format="json")
        self.assertEqual(r.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        send.assert_not_called()
        self.assertFalse(InviteLink.objects.exists())

    def test_failed_send_records_the_creation_and_the_revocation(self):
        with mock.patch(
            "django.core.mail.backends.locmem.EmailBackend.send_messages",
            side_effect=smtplib.SMTPAuthenticationError(535, b"nope"),
        ):
            r = self.client_api.post(self.SEND, {"email": RECIPIENT}, format="json")
        self.assertEqual(r.status_code, status.HTTP_502_BAD_GATEWAY, r.content)
        created, revoked = _rows(INVITE_ACTIONS)
        link = InviteLink.objects.get()
        self.assertEqual(created.action, Action.INVITE_LINK_CREATED)
        self.assertEqual(revoked.action, Action.INVITE_LINK_REVOKED)
        self.assertEqual(
            revoked.metadata, {"invite_id": link.pk, "delivery": "email", "reason": "email_failed"}
        )
        self.assert_no_secret(revoked)

    def test_revoke_is_recorded_once(self):
        link, _ = InviteLink.generate(created_by=self.other_admin)
        r = self.client_api.delete(f"{self.LIST}{link.pk}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.assertEqual(
            self.client_api.delete(f"{self.LIST}{link.pk}/").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        (row,) = _rows(INVITE_ACTIONS)
        self.assertEqual(row.action, Action.INVITE_LINK_REVOKED)
        self.assertEqual(row.actor_id, self.admin.pk)
        self.assertEqual(row.metadata, {"invite_id": link.pk, "delivery": "link", "reason": "admin"})

    def test_revoke_failed_log_write_rolls_the_revoke_back(self):
        link, _ = InviteLink.generate(created_by=self.admin)
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(self.admin)
        with _failing_write(INVITE_ACTIONS):
            r = client.delete(f"{self.LIST}{link.pk}/")
        self.assertEqual(r.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        link.refresh_from_db()
        self.assertIsNone(link.revoked_at)

    def test_revoke_of_a_missing_link_writes_nothing(self):
        self.assertEqual(
            self.client_api.delete(f"{self.LIST}999999/").status_code, status.HTTP_404_NOT_FOUND
        )
        self.assertEqual(_rows(INVITE_ACTIONS), [])


SITE_ADMIN_REVOKED = (Action.USER_SITE_ADMIN_REVOKED,)


class SiteAdminDemotionCountTests(_Base):
    """A demotion's row carries how many site invite links it revoked (#1129)."""

    def setUp(self):
        super().setUp()
        User.objects.filter(pk=self.target.pk).update(is_site_admin=True)
        InviteLink.generate(created_by=self.target)
        InviteLink.generate(created_by=self.target)

    def _assert_row(self, source):
        (row,) = _rows(SITE_ADMIN_REVOKED)
        self.assertEqual(row.source, source)
        self.assertEqual(
            row.metadata,
            {
                "target_id": self.target.pk,
                "target_username": self.target.username,
                "site_invite_links_revoked": 2,
            },
        )
        self.assertNotIn(self.target.email, str(row.metadata))

    def test_patch_demotion_records_the_count(self):
        r = self.client_api.patch(
            f"/api/v1/admin/users/{self.target.pk}/", {"is_site_admin": False}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self._assert_row(AdminActionLog.Source.ADMIN_API)

    def test_command_demotion_records_the_count(self):
        call_command("set_site_admin", self.target.username, "--revoke", stdout=StringIO())
        self._assert_row(AdminActionLog.Source.CLI)

    def test_django_admin_superuser_demotion_records_the_count(self):
        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        root = User.objects.create_superuser(
            username="root2_1129", email="root2_1129@example.com", password=PW
        )
        self.client.force_login(root)
        self.target.refresh_from_db()
        r = self.client.post(
            reverse("admin:accounts_user_change", args=[self.target.pk]),
            _form_data(self.target, is_superuser=""),
        )
        self.assertEqual(r.status_code, 302)
        self._assert_row(AdminActionLog.Source.DJANGO_ADMIN)

    def _assert_counted_once(self, source):
        # The demotion rides along with a deactivation: the user.deactivated
        # row owns the count, so the demotion row must not repeat it.
        (deactivated,) = _rows((Action.USER_DEACTIVATED,))
        self.assertEqual(deactivated.source, source)
        self.assertEqual(deactivated.metadata["site_invite_links_revoked"], 2)
        (demoted,) = _rows(SITE_ADMIN_REVOKED)
        self.assertNotIn("site_invite_links_revoked", demoted.metadata)

    def test_patch_deactivation_with_demotion_counts_once(self):
        r = self.client_api.patch(
            f"/api/v1/admin/users/{self.target.pk}/",
            {"is_active": False, "is_site_admin": False},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self._assert_counted_once(AdminActionLog.Source.ADMIN_API)

    def test_django_admin_deactivation_with_demotion_counts_once(self):
        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        root = User.objects.create_superuser(
            username="root3_1129", email="root3_1129@example.com", password=PW
        )
        self.client.force_login(root)
        self.target.refresh_from_db()
        r = self.client.post(
            reverse("admin:accounts_user_change", args=[self.target.pk]),
            _form_data(self.target, is_superuser="", is_active=""),
        )
        self.assertEqual(r.status_code, 302)
        self._assert_counted_once(AdminActionLog.Source.DJANGO_ADMIN)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ConcurrentInviteRevokeTests(TransactionTestCase):
    """Two simultaneous revokes of one link log one revocation (Rule 23)."""

    def test_two_concurrent_revokes_log_once(self):
        admin = _site_admin("admin_conc_1129")
        link, _ = InviteLink.generate(created_by=admin)
        url = f"/api/v1/admin/invite-links/{link.pk}/"
        barrier = threading.Barrier(2)
        codes = []

        def worker():
            try:
                client = APIClient()
                client.force_authenticate(admin)
                barrier.wait(timeout=10)
                codes.append(client.delete(url).status_code)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)
        self.assertEqual(sorted(codes), [status.HTTP_200_OK, status.HTTP_400_BAD_REQUEST])
        (row,) = _rows((Action.INVITE_LINK_REVOKED,))
        self.assertEqual(row.metadata["invite_id"], link.pk)

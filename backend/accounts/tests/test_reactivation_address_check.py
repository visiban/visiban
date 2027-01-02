"""Reactivating an account applies the address rule that sign-up applies.

The admin API and the Django admin user form refuse to make an account active
while another active account signs in with its email or username. The check
runs under the signup address lock; the PostgreSQL tests hold that lock and
prove that the requests wait for it before they lock the user row.
"""
import json
import threading
from io import StringIO
from unittest import mock

from django.contrib.admin.sites import site as admin_site
from django.contrib.auth.models import Permission
from django.contrib.messages import get_messages
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection, transaction
from django.db import connections as _conns
from django.db.models import Q
from django.test import Client, RequestFactory, TestCase, TransactionTestCase
from django.urls import reverse

from accounts.admin import ReactivationRefused, STALE_SAVE_MESSAGE, VisibanUserAdmin
from accounts.admin_views import REACTIVATION_RETRY_MESSAGE
from accounts.models import AdminActionLog, SiteSetting, User
from accounts.signup_lock import lock_signup_email
from accounts.tests.social_signup_helpers import provider_settings, set_mode
from accounts.tests.test_admin_user_form_concurrent_edits import PW, _PLAIN_STATIC, _form_data
from accounts.tests.test_signup_address_lock_3555 import PASSWORD
from accounts.validators import reactivation_conflict, reactivation_conflict_message
from boards.tests.lock_wait import assert_blocked_on_lock

ADDRESS = "maya@example.com"
WAIT = 20


class _Fixtures:
    def make_fixtures(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.root = User.objects.create_superuser(
            username="root", email="root@example.com", password=PW
        )
        self.target = User.objects.create_user(
            username="former", email=ADDRESS, password=PW, is_active=False
        )

    def holder(self, username="holder", email=ADDRESS, **extra):
        return User.objects.create_user(username=username, email=email, password=PW, **extra)

    def _client(self, user=None):
        client = Client()
        client.force_login(user or self.root)
        return client

    def patch(self, body=None, client=None):
        return (client or self._client()).patch(
            f"/api/v1/admin/users/{self.target.pk}/",
            json.dumps(body or {"is_active": True}), content_type="application/json",
        )

    def admin_url(self):
        return reverse("admin:accounts_user_change", args=[self.target.pk])

    def admin_post(self, client=None, **overrides):
        data = _form_data(self.target, **{"is_active": "on", **overrides})
        return (client or self._client()).post(self.admin_url(), data)

    def is_active(self):
        return User.objects.values_list("is_active", flat=True).get(pk=self.target.pk)


class ReactivationConflictTests(TestCase):
    def _user(self, username, email, **extra):
        return User.objects.create_user(username=username, email=email, **extra)

    def test_each_way_two_accounts_can_share_a_sign_in_name(self):
        target = self._user("former@example.com", ADDRESS, is_active=False)
        for username, email in (
            ("same_email", ADDRESS.upper()),
            (ADDRESS.upper(), "other@example.com"),
            ("email_is_username", "Former@Example.com"),
        ):
            with self.subTest(username=username):
                other = self._user(username, email)
                self.assertEqual(reactivation_conflict(target), other)
                User.objects.filter(pk=other.pk).update(is_active=False)
                self.assertIsNone(reactivation_conflict(target))

    def test_a_blank_email_matches_nothing(self):
        self._user("blank", "")
        self.assertIsNone(reactivation_conflict(self._user("former", "", is_active=False)))

    def test_a_blank_username_matches_nothing(self):
        self._user("blank", "")
        self.assertIsNone(reactivation_conflict(User(pk=0, username="", email="")))

    def test_a_blank_email_still_compares_the_username(self):
        other = self._user("other", ADDRESS)
        self.assertEqual(reactivation_conflict(self._user(ADDRESS, "", is_active=False)), other)

    def test_the_account_itself_is_not_a_conflict(self):
        self.assertIsNone(reactivation_conflict(self._user(ADDRESS, ADDRESS)))


class AdminApiTests(_Fixtures, TestCase):
    def setUp(self):
        self.make_fixtures()

    def assert_refused(self, holder, body=None):
        response = self.patch(body)
        self.assertEqual(response.status_code, 409, response.content)
        self.assertEqual(
            response.json(),
            {"detail": reactivation_conflict_message(holder), "code": "email_in_use"},
        )
        self.assertIn(holder.username, response.json()["detail"])
        self.assertNotIn(ADDRESS, response.json()["detail"].lower())
        self.assertFalse(self.is_active())
        self.assertFalse(AdminActionLog.objects.filter(metadata__target_id=self.target.pk).exists())

    def test_an_address_in_use_is_refused(self):
        self.assert_refused(self.holder())

    def test_case_does_not_matter(self):
        self.assert_refused(self.holder(email="MAYA@Example.COM"))

    def test_nothing_else_in_the_request_is_applied(self):
        self.assert_refused(self.holder(), {"is_active": True, "must_change_password": True})
        self.target.refresh_from_db()
        self.assertFalse(self.target.must_change_password)

    def test_no_conflict_reactivates(self):
        response = self.patch()
        self.assertEqual((response.status_code, response.json()["is_active"]), (200, True))
        self.assertTrue(self.is_active())

    def test_an_inactive_holder_does_not_block(self):
        self.holder(is_active=False)
        self.assertEqual(self.patch().status_code, 200)

    def test_accounts_without_an_address_do_not_block_each_other(self):
        User.objects.filter(pk=self.target.pk).update(email="")
        self.holder(email="")
        self.assertEqual(self.patch().status_code, 200)

    def test_an_active_account_that_shares_an_address_can_still_be_edited(self):
        User.objects.filter(pk=self.target.pk).update(is_active=True)
        self.holder()
        response = self.patch({"is_active": True, "must_change_password": True})
        self.assertEqual(response.status_code, 200, response.content)

    def test_a_superuser_account_keeps_its_own_refusal(self):
        User.objects.filter(pk=self.target.pk).update(is_superuser=True)
        self.holder()
        site_admin = self.holder(username="site", email="site@example.com", is_site_admin=True)
        response = self.patch(client=self._client(site_admin))
        self.assertEqual(response.status_code, 400, response.content)
        self.assertNotIn("holder", response.json()["detail"])

    def test_resolving_the_conflict_makes_the_retry_work(self):
        holder = self.holder()
        self.assert_refused(holder)
        User.objects.filter(pk=holder.pk).update(is_active=False)
        self.assertEqual(self.patch().status_code, 200)

    def test_a_name_changed_before_the_row_was_locked_asks_for_a_retry(self):
        for change in ({"email": "moved@example.com"}, {"username": "moved"}):
            with self.subTest(change=change):
                def change_row(*names, change=change):
                    User.objects.filter(pk=self.target.pk).update(**change)

                with mock.patch("accounts.admin_views.lock_signup_email", change_row):
                    response = self.patch()
                self.assertEqual(response.status_code, 409)
                self.assertEqual(
                    response.json(),
                    {"detail": REACTIVATION_RETRY_MESSAGE, "code": "account_changed"},
                )
                self.assertFalse(self.is_active())
        self.assertEqual(self.patch().status_code, 200)


@_PLAIN_STATIC
class DjangoAdminTests(_Fixtures, TestCase):
    def setUp(self):
        self.make_fixtures()

    def assert_form_error(self, response, message):
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.context["adminform"].form.non_field_errors(), [message]
        )
        self.assertFalse(self.is_active())

    def test_an_address_in_use_is_refused(self):
        holder = self.holder(email=ADDRESS.upper())
        self.assert_form_error(self.admin_post(), reactivation_conflict_message(holder))

    def test_no_conflict_reactivates(self):
        self.assertEqual(self.admin_post().status_code, 302)
        self.assertTrue(self.is_active())

    def test_a_new_address_in_the_same_save_resolves_it(self):
        self.holder()
        self.assertEqual(self.admin_post(email="free@example.com").status_code, 302)
        self.assertTrue(self.is_active())

    def test_an_inactive_account_that_shares_an_address_can_still_be_edited(self):
        self.holder()
        self.assertEqual(self.admin_post(is_active="", first_name="Ada").status_code, 302)
        self.target.refresh_from_db()
        self.assertEqual((self.target.first_name, self.target.is_active), ("Ada", False))

    def _staff(self):
        staff = self.holder(username="staff", email="staff@example.com", is_staff=True)
        staff.user_permissions.add(
            *Permission.objects.filter(codename__in=["change_user", "view_user"])
        )
        return staff

    def test_staff_are_not_told_the_name_of_an_account_they_cannot_see(self):
        holder = self.holder(is_superuser=True)
        self.assert_form_error(
            self.admin_post(client=self._client(self._staff())),
            reactivation_conflict_message(holder, name_account=False),
        )

    def test_a_save_without_a_form_is_checked_too(self):
        self.holder()
        request = RequestFactory().post(self.admin_url())
        request.user = self.root
        self.target.is_active = True
        with self.assertRaises(ReactivationRefused):
            VisibanUserAdmin(User, admin_site).save_model(
                request, self.target, form=None, change=True
            )
        self.assertFalse(self.is_active())

    def _post_while(self, change, **overrides):
        """Submit the form and run *change* where the save takes the address lock."""
        with mock.patch("accounts.admin.lock_signup_email", lambda *names: change()):
            return self.admin_post(**overrides)

    def _assert_sent_back(self, response, message):
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], self.admin_url())
        self.assertEqual([str(m) for m in get_messages(response.wsgi_request)], [message])

    def test_an_account_that_took_the_address_after_the_form_check_is_seen(self):
        made = []
        response = self._post_while(lambda: made.append(self.holder()))
        # The save's transaction rolls back with the refusal, the holder made in it too.
        self._assert_sent_back(response, reactivation_conflict_message(made[0]))
        self.assertFalse(self.is_active())

    def test_a_name_changed_before_the_row_was_locked_asks_for_a_retry(self):
        response = self._post_while(
            lambda: User.objects.filter(pk=self.target.pk).update(email="moved@example.com")
        )
        self._assert_sent_back(response, STALE_SAVE_MESSAGE)
        self.assertFalse(self.is_active())


@provider_settings
@_PLAIN_STATIC
class AddressLockTests(_Fixtures, TransactionTestCase):
    def setUp(self):
        if connection.vendor != "postgresql":
            self.skipTest("Advisory locks need PostgreSQL.")
        self.make_fixtures()
        set_mode(SiteSetting.RegistrationMode.OPEN)

    def _start(self, request):
        result = {}

        def run():
            try:
                result["response"] = request()
            finally:
                _conns.close_all()

        thread = threading.Thread(target=run)
        thread.start()
        return thread, result

    def _join(self, thread):
        thread.join(WAIT)
        self.assertFalse(thread.is_alive())

    def _run_while_the_address_is_taken(self, request):
        with transaction.atomic():
            lock_signup_email(ADDRESS.upper())
            thread, result = self._start(request)
            assert_blocked_on_lock(self, thread, "the reactivation did not wait for the address")
            # Lock order: the waiting request holds no lock on the user's row.
            User.objects.select_for_update(nowait=True).get(pk=self.target.pk)
            self.holder()
        self._join(thread)
        self.assertFalse(self.is_active())
        return result["response"]

    def test_the_admin_api_waits_for_the_address(self):
        client = self._client()
        response = self._run_while_the_address_is_taken(lambda: self.patch(client=client))
        self.assertEqual((response.status_code, response.json()["code"]), (409, "email_in_use"))

    def test_the_django_admin_waits_for_the_address(self):
        client = self._client()
        response = self._run_while_the_address_is_taken(lambda: self.admin_post(client=client))
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], self.admin_url())

    def _race(self, *requests):
        """Queue every request on the address, release it, and return the responses."""
        with transaction.atomic():
            lock_signup_email(ADDRESS)
            running = [self._start(request) for request in requests]
            for thread, _result in running:
                assert_blocked_on_lock(self, thread, "a request did not wait for the address")
        for thread, _result in running:
            self._join(thread)
        active = User.objects.filter(Q(email__iexact=ADDRESS) | Q(username__iexact=ADDRESS), is_active=True)
        self.assertEqual(active.count(), 1)
        return [result["response"].status_code for _thread, result in running]

    def test_a_registration_and_a_reactivation_give_one_success(self):
        self._race_a_registration({"username": "maya", "email": ADDRESS})

    def test_a_registration_with_the_address_as_username_gives_one_success(self):
        self._race_a_registration({"username": ADDRESS, "email": "other@example.com"})

    def _race_a_registration(self, names):
        client = self._client()
        body = {**names, "password1": PASSWORD, "password2": PASSWORD}
        codes = self._race(
            lambda: Client().post(
                "/api/v1/auth/registration/", json.dumps(body), content_type="application/json"
            ),
            lambda: self.patch(client=client),
        )
        self.assertIn(codes, ([201, 409], [400, 200]))

    def test_two_reactivations_for_one_address_give_one_success(self):
        second = self.holder(username="former_two", is_active=False)
        clients = [self._client(), self._client()]

        def reactivate(client, pk):
            return client.patch(
                f"/api/v1/admin/users/{pk}/", json.dumps({"is_active": True}),
                content_type="application/json",
            )

        codes = self._race(
            lambda: reactivate(clients[0], self.target.pk),
            lambda: reactivate(clients[1], second.pk),
        )
        self.assertEqual(sorted(codes), [200, 409])


class FindSharedEmailAccountsTests(TestCase):
    def _run(self, *args):
        out = StringIO()
        call_command("find_shared_email_accounts", *args, stdout=out)
        return out.getvalue()

    def _user(self, username, email, **extra):
        return User.objects.create_user(username=username, email=email, **extra)

    def test_lists_active_accounts_by_id_and_username_only(self):
        first = self._user("one", ADDRESS)
        second = self._user("two", ADDRESS.upper())
        self._user("gone", ADDRESS, is_active=False)
        self._user("alone", "alone@example.com")
        for number in (1, 2):
            self._user(f"blank{number}", "")
        output = self._run("--format", "json")
        self.assertEqual(json.loads(output), [{"users": [
            {"user_id": first.pk, "username": "one"}, {"user_id": second.pk, "username": "two"},
        ]}])
        text = self._run()
        self.assertIn(f"user {first.pk} one", text)
        self.assertIn("1 shared address(es).", text)
        for printed in (output, text):
            self.assertNotIn("@", printed)

    def test_says_so_when_there_are_none(self):
        self._user("alone", ADDRESS)
        self._user("gone", ADDRESS, is_active=False)
        self.assertIn("No active accounts share an email address.", self._run())
        self.assertEqual(json.loads(self._run("--format", "json")), [])

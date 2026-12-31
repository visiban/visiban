"""Reactivating an account applies the address rule that sign-up applies.

The admin API and the Django admin user form refuse to make an account active
while another active account signs in with its email or username. The check
runs under the signup address lock; the PostgreSQL tests hold that lock and
prove that the requests wait for it before they lock the user row.

A username may be an address, so provider sign-ups and renames lock the username
as well and compare it with active accounts' emails under the lock.
"""
import json
import threading
from io import StringIO
from unittest import mock

from allauth.socialaccount.models import SocialAccount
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
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient
from accounts.tests.social_signup_helpers import API, callback, gitlab_payload, set_mode
from accounts.tests.test_admin_user_form_concurrent_edits import PW, _PLAIN_STATIC, _form_data
from accounts.tests.test_social_signup_welcome import PASSWORD, welcome_settings
from accounts.validators import (
    USERNAME_TAKEN_MESSAGE,
    reactivation_conflict,
    reactivation_conflict_message,
)
from boards.tests.lock_wait import assert_blocked_on_lock

ADDRESS = "maya@example.com"
FREE = "free@example.com"
ME = "/api/v1/auth/me/"
CHOOSE_USERNAME = "/api/v1/auth/choose-username/"
WAIT = 20


def _post_json(client, url, body):
    return client.post(url, json.dumps(body), content_type="application/json")


def _patch_json(client, url, body):
    return client.patch(url, json.dumps(body), content_type="application/json")


def _welcome_body(client, **names):
    """Reach the Welcome step with *client* and return a submit body."""
    callback(client, "gitlab", gitlab_payload(email=FREE))
    return {"signup_id": client.get(API).json()["signup_id"], "name": "Maya", "email": FREE, **names}


def _provider_callback(client, login):
    """A callback that signs up without the Welcome step, with *login* as the provider's username."""
    emails = [{"email": FREE, "primary": True, "verified": True}]
    return callback(client, "github", {"id": 1, "login": login, "name": "Maya", "email": FREE, "emails": emails})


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


    def test_a_rename_to_an_active_accounts_address_is_refused(self):
        self.holder()
        response = self.admin_post(is_active="", username=ADDRESS.upper())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.context["adminform"].form.errors.get("username"), [USERNAME_TAKEN_MESSAGE]
        )
        self.target.refresh_from_db()
        self.assertEqual(self.target.username, "former")

    def test_a_rename_is_checked_again_under_the_lock(self):
        response = self._post_while(
            lambda: self.holder(email=FREE), is_active="", username=FREE
        )
        self._assert_sent_back(response, USERNAME_TAKEN_MESSAGE)
        self.target.refresh_from_db()
        self.assertEqual(self.target.username, "former")

    def test_only_a_change_of_a_name_or_of_active_takes_the_lock(self):
        with mock.patch("accounts.admin.lock_signup_email") as lock:
            self.assertEqual(self.admin_post(is_active="", first_name="Ada").status_code, 302)
            lock.assert_not_called()
            self.assertEqual(self.admin_post(is_active="", username=FREE).status_code, 302)
            lock.assert_called_once_with(ADDRESS, FREE)

    def test_an_unchanged_username_that_is_an_address_in_use_still_saves(self):
        User.objects.filter(pk=self.target.pk).update(username=FREE)
        self.target.refresh_from_db()
        self.holder(email=FREE)
        self.assertEqual(self.admin_post(is_active="", first_name="Ada").status_code, 302)
        self.target.refresh_from_db()
        self.assertEqual(self.target.first_name, "Ada")
        self.assertEqual(self.admin_post(is_active="", username=FREE.upper()).status_code, 302)
        self.target.refresh_from_db()
        self.assertEqual(self.target.username, FREE.upper())

    def add_post(self, username):
        # PW is shorter than the length the password validators ask of a new one.
        password = "Str0ng-new-pass-for-add!"
        data = {
            "username": username, "usable_password": "true",
            "password1": password, "password2": password,
        }
        return self._client().post(reverse("admin:accounts_user_add"), data)

    def test_adding_a_username_that_is_an_active_accounts_address_is_refused(self):
        self.holder()
        before = User.objects.count()
        response = self.add_post(ADDRESS.upper())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.context["adminform"].form.errors.get("username"), [USERNAME_TAKEN_MESSAGE]
        )
        self.assertEqual(User.objects.count(), before)

    def test_an_added_username_is_checked_again_under_the_lock(self):
        locked = []

        def take(*names):
            locked.append(names)
            self.holder(email=FREE.upper())

        with mock.patch("accounts.admin.lock_signup_email", take):
            response = self.add_post(FREE)
        self.assertEqual(locked, [(FREE,)])
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], reverse("admin:accounts_user_add"))
        self.assertEqual(
            [str(m) for m in get_messages(response.wsgi_request)], [USERNAME_TAKEN_MESSAGE]
        )
        self.assertFalse(User.objects.filter(username=FREE).exists())
        self.assertFalse(AdminActionLog.objects.exists())

    def test_a_free_username_can_be_added(self):
        self.assertEqual(self.add_post(FREE).status_code, 302)
        self.assertTrue(User.objects.filter(username=FREE).exists())


@welcome_settings
class UsernameUnderTheLockTests(_Fixtures, TestCase):
    """The account with ADDRESS becomes active where the request takes the lock."""

    def setUp(self):
        self.make_fixtures()
        set_mode(SiteSetting.RegistrationMode.OPEN)
        self.locked = []

    def _while_reactivated(self, request):
        def lock(*names):
            self.locked.append(names)
            User.objects.filter(pk=self.target.pk).update(is_active=True)

        with mock.patch("accounts.signup_lock.lock_signup_email", lock):
            return request()

    def _member(self, username="lee"):
        user = self.holder(username=username, email="lee@example.com")
        client = PasswordConfirmingAPIClient(password=PW)
        client.force_login(user)
        return user, client

    def test_the_welcome_step_refuses_the_username_and_can_be_sent_again(self):
        body = _welcome_body(self.client, username=ADDRESS)
        before = User.objects.count()
        response = self._while_reactivated(lambda: _post_json(self.client, API, body))
        self.assertEqual(
            (response.status_code, response.json()), (400, {"username": [USERNAME_TAKEN_MESSAGE]})
        )
        self.assertEqual(len(self.locked), 1)
        self.assertIn(ADDRESS, self.locked[0])
        self.assertEqual(User.objects.count(), before)
        self.assertFalse(SocialAccount.objects.exists())
        response = _post_json(self.client, API, {**body, "username": "maya"})
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(SocialAccount.objects.get().user.username, "maya")

    def test_the_provider_callback_generates_another_username(self):
        response = self._while_reactivated(lambda: _provider_callback(self.client, ADDRESS))
        self.assertIn("signed_up=1", response["Location"])
        user = SocialAccount.objects.get().user
        self.assertEqual(user.email, FREE)
        self.assertTrue(user.username)
        self.assertNotIn("@", user.username)
        self.assertEqual(len(self.locked), 1)
        self.assertIn(ADDRESS, self.locked[0])

    def test_the_provider_callback_keeps_a_free_username(self):
        _provider_callback(self.client, "maya")
        self.assertEqual(SocialAccount.objects.get().user.username, "maya")

    def test_choose_username(self):
        user, client = self._member()
        User.objects.filter(pk=user.pk).update(must_change_username=True)
        response = self._while_reactivated(
            lambda: client.post(CHOOSE_USERNAME, {"username": ADDRESS}, format="json")
        )
        self.assertEqual(
            (response.status_code, response.json()), (400, {"detail": USERNAME_TAKEN_MESSAGE})
        )
        self.assertEqual(self.locked, [(ADDRESS,)])
        user.refresh_from_db()
        self.assertEqual((user.username, user.must_change_username), ("lee", True))

    def test_profile(self):
        user, client = self._member()
        for extra, email in (({}, None), ({"email": FREE}, FREE)):
            with self.subTest(extra=extra):
                self.locked.clear()
                User.objects.filter(pk=self.target.pk).update(is_active=False)
                response = self._while_reactivated(lambda extra=extra: client.patch(
                    ME, {"username": ADDRESS, "display_name": "Lee Two", **extra}, format="json"
                ))
                self.assertEqual(
                    (response.status_code, response.json()),
                    (400, {"username": [USERNAME_TAKEN_MESSAGE]}),
                )
                # Both names go in one call.
                self.assertEqual(self.locked, [(email, ADDRESS)])
                user.refresh_from_db()
                self.assertEqual((user.username, user.email), ("lee", "lee@example.com"))
                self.assertNotEqual(user.display_name, "Lee Two")

    def test_an_unchanged_username_takes_no_lock(self):
        _user, client = self._member()
        for request in (
            lambda: client.post(CHOOSE_USERNAME, {"username": "lee"}, format="json"),
            lambda: client.patch(ME, {"username": "lee", "display_name": "Lee Two"}, format="json"),
        ):
            self.assertEqual(self._while_reactivated(request).status_code, 200)
        self.assertEqual(self.locked, [])

    def test_a_change_of_case_is_not_compared(self):
        user, client = self._member(username=ADDRESS)
        for request in (
            lambda: client.post(CHOOSE_USERNAME, {"username": ADDRESS.upper()}, format="json"),
            lambda: client.patch(ME, {"username": ADDRESS.title()}, format="json"),
        ):
            response = self._while_reactivated(request)
            self.assertEqual(response.status_code, 200, response.content)
        user.refresh_from_db()
        self.assertEqual(user.username, ADDRESS.title())


@welcome_settings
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

    def test_a_welcome_step_and_a_reactivation_give_one_success(self):
        admin, client = self._client(), Client()
        body = _welcome_body(client, username=ADDRESS)
        codes = self._race(
            lambda: _post_json(client, API, body), lambda: self.patch(client=admin)
        )
        self.assertIn(codes, ([201, 409], [400, 200]))

    def test_a_rename_and_a_reactivation_give_one_success(self):
        for number, (send, url) in enumerate(((_post_json, CHOOSE_USERNAME), (_patch_json, ME))):
            with self.subTest(url=url):
                User.objects.filter(pk=self.target.pk).update(is_active=False)
                User.objects.filter(username__iexact=ADDRESS).delete()
                user = self.holder(username=f"lee{number}", email=f"lee{number}@example.com")
                client, admin = self._client(user), self._client()
                codes = self._race(
                    lambda: send(client, url, {"username": ADDRESS}),
                    lambda: self.patch(client=admin),
                )
                self.assertIn(codes, ([200, 409], [400, 200]))

    def _run_while_reactivated(self, request, row=None):
        """Make the target active while *request* waits; *row* is a user it may not have locked."""
        with transaction.atomic():
            lock_signup_email(ADDRESS.upper())
            thread, result = self._start(request)
            assert_blocked_on_lock(self, thread, "the request did not wait for the username")
            if row is not None:
                User.objects.select_for_update(nowait=True).get(pk=row.pk)
            User.objects.filter(pk=self.target.pk).update(is_active=True)
        self._join(thread)
        self.assertFalse(User.objects.filter(username__iexact=ADDRESS).exists())
        return result["response"]

    def test_a_rename_waits_before_it_locks_the_user_row(self):
        user = self.holder(username="lee", email="lee@example.com")
        admin = self._client()
        admin_url = reverse("admin:accounts_user_change", args=[user.pk])
        admin_body = _form_data(user, username=ADDRESS)
        for name, request, code in (
            ("choose", lambda c: _post_json(c, CHOOSE_USERNAME, {"username": ADDRESS}), 400),
            ("profile", lambda c: _patch_json(c, ME, {"username": ADDRESS}), 400),
            ("admin", lambda c: admin.post(admin_url, admin_body), 302),
        ):
            with self.subTest(name=name):
                User.objects.filter(pk=self.target.pk).update(is_active=False)
                client = self._client(user)
                response = self._run_while_reactivated(lambda: request(client), row=user)
                self.assertEqual(response.status_code, code, response.content)

    def test_a_provider_callback_waits_for_its_username(self):
        response = self._run_while_reactivated(lambda: _provider_callback(Client(), ADDRESS))
        self.assertIn("signed_up=1", response["Location"])
        self.assertEqual(SocialAccount.objects.get().user.email, FREE)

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

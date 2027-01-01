"""Django admin user edits check that a new email address is not in use (#3638).

The change form answers with the profile API's "already in use" message, and
``VisibanUserAdmin.save_model`` repeats the check under the signup lock. The
PostgreSQL tests hold that lock, start an admin save, prove that it waits, give
the address to another account and release.
"""
import threading

from allauth.account.models import EmailAddress
from django.contrib.admin.sites import site as admin_site
from django.contrib.messages import get_messages
from django.db import connection, transaction
from django.db import connections as _conns
from django.test import Client, RequestFactory, TestCase, TransactionTestCase
from django.urls import reverse

from accounts.admin import EmailAddressTaken, VisibanUserAdmin
from accounts.models import User
from accounts.signup_lock import lock_signup_email
from accounts.tests.test_admin_user_form_concurrent_edits import PW, _PLAIN_STATIC, _form_data
from accounts.validators import EMAIL_TAKEN_MESSAGE
from boards.tests.lock_wait import assert_blocked_on_lock

ADDRESS = "maya@example.com"
OWN = "target3638@example.com"
WAIT = 20


class _Fixtures:
    def make_fixtures(self):
        self.root = User.objects.create_superuser(
            username="root_3638", email="root3638@example.com", password=PW
        )
        self.target = User.objects.create_user(username="target_3638", email=OWN, password=PW)

    def change_url(self):
        return reverse("admin:accounts_user_change", args=[self.target.pk])

    def post(self, **overrides):
        client = Client()
        client.force_login(self.root)
        return client.post(self.change_url(), _form_data(self.target, **overrides))

    def stored_email(self):
        return User.objects.values_list("email", flat=True).get(pk=self.target.pk)


@_PLAIN_STATIC
class AdminUserEmailInUseTests(_Fixtures, TestCase):
    def setUp(self):
        self.make_fixtures()

    def _holder(self, **extra):
        return User.objects.create_user(username="holder_3638", email=ADDRESS, password=PW, **extra)

    def assert_refused(self, response):
        self.assertEqual(response.status_code, 200)
        self.assertIn(
            EMAIL_TAKEN_MESSAGE, response.context["adminform"].form.errors.get("email", [])
        )
        self.assertEqual(self.stored_email(), OWN)

    def test_an_address_another_account_uses_is_refused(self):
        self._holder()
        self.assert_refused(self.post(email=ADDRESS))

    def test_case_does_not_matter(self):
        self._holder()
        self.assert_refused(self.post(email=ADDRESS.upper()))

    def test_another_accounts_username_is_refused(self):
        User.objects.create_user(username=ADDRESS, email="other@example.com", password=PW)
        self.assert_refused(self.post(email=ADDRESS))

    def test_an_address_only_an_inactive_account_uses_saves(self):
        self._holder(is_active=False)
        self.assertEqual(self.post(email=ADDRESS).status_code, 302)
        self.assertEqual(self.stored_email(), ADDRESS)

    def _confirmed_secondary(self, **extra):
        holder = User.objects.create_user(
            username="second_3638", email="second3638@example.com", password=PW, **extra
        )
        EmailAddress.objects.create(user=holder, email=ADDRESS, verified=True)

    def test_an_address_another_account_has_confirmed_is_refused(self):
        self._confirmed_secondary()
        self.assert_refused(self.post(email=ADDRESS.upper()))

    def test_a_confirmed_address_of_an_inactive_account_is_refused(self):
        self._confirmed_secondary(is_active=False)
        self.assert_refused(self.post(email=ADDRESS))

    def test_the_accounts_own_confirmed_address_saves(self):
        EmailAddress.objects.create(user=self.target, email=ADDRESS, verified=True)
        self.assertEqual(self.post(email=ADDRESS).status_code, 302)
        self.assertEqual(self.stored_email(), ADDRESS)

    def test_a_save_without_a_form_checks_confirmed_addresses_too(self):
        self._confirmed_secondary()
        request = RequestFactory().post(self.change_url())
        request.user = self.root
        self.target.email = ADDRESS
        with self.assertRaises(EmailAddressTaken):
            VisibanUserAdmin(User, admin_site).save_model(
                request, self.target, form=None, change=True
            )
        self.assertEqual(self.stored_email(), OWN)

    def test_a_free_address_saves(self):
        self.assertEqual(self.post(email=ADDRESS).status_code, 302)
        self.assertEqual(self.stored_email(), ADDRESS)

    def test_an_unchanged_duplicate_address_still_saves(self):
        User.objects.create_user(username="twin_3638", email=OWN, password=PW)
        self.assertEqual(self.post(first_name="Ada").status_code, 302)
        self.assertEqual(User.objects.get(pk=self.target.pk).first_name, "Ada")

    def test_a_change_of_case_on_a_duplicate_address_saves(self):
        User.objects.create_user(username="twin_3638", email=OWN, password=PW)
        self.assertEqual(self.post(email=OWN.upper()).status_code, 302)
        # The model lowercases the domain part on a form save.
        self.assertEqual(self.stored_email(), "TARGET3638@example.com")

    def test_the_address_can_be_cleared(self):
        User.objects.create_user(username="blank_3638", email="", password=PW)
        self.assertEqual(self.post(email="").status_code, 302)
        self.assertEqual(self.stored_email(), "")

    def test_the_add_page_has_no_address_field(self):
        """A new account gets its address on the change form, which checks it."""
        client = Client()
        client.force_login(self.root)
        response = client.get(reverse("admin:accounts_user_add"))
        self.assertNotIn("email", response.context["adminform"].form.fields)

    def test_a_save_without_a_form_is_checked_too(self):
        self._holder()
        request = RequestFactory().post(self.change_url())
        request.user = self.root
        self.target.email = ADDRESS
        with self.assertRaises(EmailAddressTaken):
            VisibanUserAdmin(User, admin_site).save_model(
                request, self.target, form=None, change=True
            )
        self.assertEqual(self.stored_email(), OWN)


@_PLAIN_STATIC
class AdminUserEmailAddressLockTests(_Fixtures, TransactionTestCase):
    def setUp(self):
        if connection.vendor != "postgresql":
            self.skipTest("Advisory locks need PostgreSQL.")
        self.make_fixtures()

    def test_the_save_waits_for_the_address_before_it_locks_the_user_row(self):
        client = Client()
        client.force_login(self.root)
        data = _form_data(self.target, email=ADDRESS)
        result = {}

        def run():
            try:
                result["response"] = client.post(self.change_url(), data)
            finally:
                _conns.close_all()

        thread = threading.Thread(target=run)
        with transaction.atomic():
            lock_signup_email(ADDRESS.upper())
            thread.start()
            assert_blocked_on_lock(self, thread, "the save did not wait for the address")
            # Lock order: the waiting save holds no lock on the user's row.
            User.objects.select_for_update(nowait=True).get(pk=self.target.pk)
            User.objects.create_user(username="earlier_3638", email=ADDRESS, password=PW)
        thread.join(WAIT)
        self.assertFalse(thread.is_alive())

        response = result["response"]
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], self.change_url())
        self.assertEqual(
            [str(m) for m in get_messages(response.wsgi_request)], [EMAIL_TAKEN_MESSAGE]
        )
        self.assertEqual(self.stored_email(), OWN)

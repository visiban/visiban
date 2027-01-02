"""The HTML sign-up form and REST registration treat addresses in use alike.

Each mode refuses the addresses that are in use and accepts one that only waits
for confirmation on another account.
"""

from allauth.account.models import EmailAddress
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings

User = get_user_model()

PASSWORD = "Xk9!vQ2#mLpw7Zr"
ACCOUNT_EMAIL = "holder@example.com"
PRIMARY = "primary@example.com"
CONFIRMED = "confirmed@example.com"
WAITING = "waiting@example.com"


# Registration mail is sent inline rather than on a thread.
@override_settings(NOTIFICATION_EMAIL_ASYNC=False)
class SignupFormAddressRuleTests(TestCase):
    def setUp(self):
        cache.clear()  # throttle buckets and the cached registration mode
        self.addCleanup(cache.clear)
        holder = User.objects.create_user(username="holder", email=ACCOUNT_EMAIL, password=PASSWORD)
        main = User.objects.create_user(username="main", email=PRIMARY, password=PASSWORD)
        EmailAddress.objects.create(user=main, email=PRIMARY, verified=True, primary=True)
        EmailAddress.objects.create(user=holder, email=CONFIRMED, verified=True)
        EmailAddress.objects.create(user=holder, email=WAITING, verified=False)

    def _signup(self, email):
        mail.outbox.clear()
        with self.captureOnCommitCallbacks(execute=True):
            return Client().post(
                "/accounts/signup/", {"email": email, "password1": PASSWORD, "password2": PASSWORD}
            )

    def _assert_waiting_address_is_used(self):
        users = User.objects.count()
        response = self._signup(WAITING)
        self.assertEqual(response.status_code, 302)
        self.assertEqual(User.objects.count(), users + 1)
        row = EmailAddress.objects.get(user=User.objects.get(email=WAITING))
        self.assertEqual((row.email, row.primary, row.verified), (WAITING, True, False))

    def _assert_form_error_for_addresses_in_use(self):
        users = User.objects.count()
        for email in (ACCOUNT_EMAIL, PRIMARY, CONFIRMED):
            with self.subTest(email=email):
                self.assertEqual(self._signup(email).status_code, 200)
                self.assertEqual(User.objects.count(), users)

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
    def test_optional(self):
        self._assert_form_error_for_addresses_in_use()
        self._assert_waiting_address_is_used()

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="none")
    def test_none(self):
        self._assert_form_error_for_addresses_in_use()
        self._assert_waiting_address_is_used()

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
    def test_mandatory(self):
        users = User.objects.count()
        for email in (ACCOUNT_EMAIL, PRIMARY, CONFIRMED):
            with self.subTest(email=email):
                # Answered like a new address; the address gets the notice.
                self.assertEqual(self._signup(email).status_code, 302)
                self.assertEqual(User.objects.count(), users)
                self.assertEqual([m.to for m in mail.outbox], [[email]])
                self.assertNotIn("/confirm-email/", mail.outbox[0].body)
        self._assert_waiting_address_is_used()
        self.assertTrue(any("/confirm-email/" in m.body for m in mail.outbox))


    def test_rest_registration_lists_a_waiting_address(self):
        for mode in ("optional", "none", "mandatory"):
            with self.subTest(mode=mode), override_settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                cache.clear()
                with self.captureOnCommitCallbacks(execute=True):
                    response = Client().post(
                        "/api/v1/auth/registration/",
                        {"email": WAITING, "password1": PASSWORD, "password2": PASSWORD},
                    )
                self.assertLess(response.status_code, 300, response.content)
                user = User.objects.get(email=WAITING)
                row = EmailAddress.objects.get(user=user)
                self.assertEqual((row.email, row.primary, row.verified), (WAITING, True, False))
                user.delete()

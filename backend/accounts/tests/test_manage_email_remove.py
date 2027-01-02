"""The account email's address stays while the account has others."""
from allauth.account.models import EmailAddress, EmailConfirmationHMAC
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from accounts.tests.email_change_helpers import PasswordConfirmingAPIClient, reauthenticate

PASSWORD = "Fixture pass, not real 1!"
ACCOUNT = "owner@example.com"
SECOND = "second@example.com"


@override_settings(ACCOUNT_EMAIL_VERIFICATION="optional")
class RemoveAddressOptionalTests(TestCase):
    # The change takes effect with the new address unconfirmed, so no other stays.
    after_profile_change = {SECOND}

    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(
            username="ann_remove", email=ACCOUNT, password=PASSWORD
        )

    def _add(self, email, **kwargs):
        return EmailAddress.objects.create(user=self.user, email=email, **kwargs)

    def _remove(self, email):
        self.client.force_login(self.user)
        reauthenticate(self.client, PASSWORD)
        self.client.post("/accounts/email/", {"action_remove": "", "email": email})
        self.user.refresh_from_db()

    def _addresses(self):
        return set(EmailAddress.objects.filter(user=self.user).values_list("email", flat=True))

    def test_account_email_stays_while_there_are_others(self):
        self._add(ACCOUNT)
        self._add(SECOND, verified=True)
        self._remove(ACCOUNT)
        self.assertEqual(self.user.email, ACCOUNT)
        self.assertEqual(self._addresses(), {ACCOUNT, SECOND})

    def test_match_ignores_case(self):
        User.objects.filter(pk=self.user.pk).update(email="Owner@Example.com")
        self._add(ACCOUNT)
        self._add(SECOND, verified=True)
        self._remove(ACCOUNT)
        self.assertEqual(self.user.email, "Owner@Example.com")
        self.assertEqual(self._addresses(), {ACCOUNT, SECOND})

    def test_another_address_can_be_removed(self):
        self._add(ACCOUNT)
        self._add(SECOND)
        self._remove(SECOND)
        self.assertEqual(self._addresses(), {ACCOUNT})

    def test_only_address_can_be_removed(self):
        self._add(ACCOUNT)
        self._remove(ACCOUNT)
        self.assertEqual(self._addresses(), set())

    def test_blank_account_email_protects_no_address(self):
        User.objects.filter(pk=self.user.pk).update(email="")
        self._add(ACCOUNT)
        self._add(SECOND)
        self._remove(ACCOUNT)
        self.assertEqual(self._addresses(), {SECOND})

    def test_profile_change_still_removes_the_previous_address(self):
        self._add(ACCOUNT, primary=True, verified=True)
        self._add("third@example.com")
        client = PasswordConfirmingAPIClient(password=PASSWORD)
        client.force_login(self.user)
        response = client.patch("/api/v1/auth/me/", {"email": SECOND}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        if response.json().get("pending_email"):
            address = EmailAddress.objects.get(user=self.user, email=SECOND)
            response = APIClient().post(
                "/api/v1/auth/registration/verify-email/",
                {"key": EmailConfirmationHMAC(address).key},
                format="json",
            )
            self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, SECOND)
        self.assertEqual(self._addresses(), self.after_profile_change)


@override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatory")
class RemoveAddressMandatoryTests(RemoveAddressOptionalTests):
    # The change waits for its link, so the new address is confirmed.
    after_profile_change = {SECOND, "third@example.com"}

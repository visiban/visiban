"""Links for an email change have a limit per address of their own."""
import re

from allauth.account.models import EmailAddress
from django.core import mail
from django.test import Client, override_settings
from rest_framework.test import APIClient

from accounts import confirmation_mail
from accounts.models import User
from accounts.tests.email_change_helpers import reauthenticate
from accounts.tests.test_confirmation_resend_3647 import PASSWORD, VERIFY, ResendTestCase

ME = "/api/v1/auth/me/"
PENDING_RESEND = "/api/v1/auth/me/pending-email/resend/"
NEW = "new.change@example.org"


class EmailChangeLinkTestCase(ResendTestCase):
    def setUp(self):
        super().setUp()
        self.row(verified=True)
        self.client = APIClient()
        self.client.force_login(self.user)

    def change(self, email=NEW):
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.patch(ME, {"email": email, "current_password": PASSWORD}, format="json")
        self.assertEqual(response.status_code, 200, response.content)

    def links(self, email=NEW):
        """Confirmation links mailed to *email*."""
        return [m for m in mail.outbox if m.to == [email] and "/confirm-email/" in m.body]


class EmailChangeLinkLimitTests(EmailChangeLinkTestCase):
    def test_the_link_is_sent_after_a_registration_for_the_address(self):
        self.register(NEW)
        self.assertEqual(len(self.links()), 1)  # the new account's own mail
        self.change()
        self.assertEqual(len(self.links()), 2)

    def test_the_link_is_sent_after_a_registration_in_use_and_resend_requests(self):
        User.objects.create_user(username="holder", email=NEW, password=PASSWORD)
        self.register(NEW)  # in use: allauth's "already exists" mail
        self.resend(NEW)
        mail.outbox.clear()
        self.change()
        self.assertEqual(len(self.links()), 1)
        self.assertEqual(self.client.post(PENDING_RESEND).status_code, 429)
        self.pass_time(181)
        self.assertEqual(self.client.post(PENDING_RESEND).status_code, 200)
        self.assertEqual(len(self.links()), 2)

    def test_the_link_confirms_the_change(self):
        self.change()
        key = re.search(r"/confirm-email/([\w:\-]+)", self.links()[0].body).group(1)
        self.assertEqual(APIClient().post(VERIFY, {"key": key}, format="json").status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, NEW)

    @override_settings(ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN=0)
    def test_the_hourly_allowance(self):
        self.change()
        for _ in range(confirmation_mail.LINKS_PER_HOUR - 1):
            self.assertEqual(self.client.post(PENDING_RESEND).status_code, 200)
        self.assertEqual(self.client.post(PENDING_RESEND).status_code, 429)
        self.assertEqual(len(self.links()), confirmation_mail.LINKS_PER_HOUR)

    @override_settings(ACCOUNT_EMAIL_CONFIRMATION_COOLDOWN=0)
    def test_each_kind_has_its_own_allowance_and_together_they_have_a_cap(self):
        many = range(confirmation_mail.LINKS_PER_HOUR + 3)
        claims = (
            confirmation_mail.claim_email_change_link,
            confirmation_mail.claim_resend,
            confirmation_mail.claim_sign_in_link,
        )
        for claim in claims:
            with self.subTest(claim.__name__):
                self.assertEqual(sum(claim(NEW) for _ in many), confirmation_mail.LINKS_PER_HOUR)
        self.assertEqual(sum(claim(NEW.upper()) for claim in claims for _ in many), 0)
        self.assertTrue(confirmation_mail.claim_email_change_link("someone.else@example.org"))


class ManageEmailPageTests(EmailChangeLinkTestCase):
    def setUp(self):
        super().setUp()
        self.page = Client()
        self.page.force_login(self.user)
        reauthenticate(self.page, PASSWORD)

    def post(self, action, email=NEW):
        with self.captureOnCommitCallbacks(execute=True):
            response = self.page.post("/accounts/email/", {"email": email, action: ""})
        self.assertEqual(response.status_code, 302)

    def test_an_added_address_gets_its_link_after_a_registration(self):
        self.register(NEW)
        mail.outbox.clear()
        self.post("action_add")
        self.assertTrue(EmailAddress.objects.filter(user=self.user, email=NEW, verified=False).exists())
        self.assertEqual(len(self.links()), 1)

    def test_sending_again_shares_the_limit_with_adding(self):
        self.post("action_add")
        self.post("action_send")
        self.assertEqual(len(self.links()), 1)
        self.pass_time(181)
        self.post("action_send")
        self.assertEqual(len(self.links()), 2)

    def test_an_address_that_is_not_on_the_account_is_sent_nothing(self):
        for email in ("other@example.org", "not an address"):
            with self.subTest(email):
                self.post("action_send", email)
        self.assertEqual(mail.outbox, [])

    def test_the_page_says_whether_a_mail_went_out(self):
        self.post("action_add")
        self.assertContains(self.page.get("/accounts/email/"), f"Confirmation email sent to {NEW}")
        self.post("action_send")
        self.assertNotContains(self.page.get("/accounts/email/"), "Confirmation email sent to")

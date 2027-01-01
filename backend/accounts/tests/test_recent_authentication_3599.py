"""What counts as a recent authentication for an account with a password (#3599).

``credentials.session_recently_authenticated`` decides it for the add and make
primary actions on ``/accounts/email/`` and for connecting a sign-in provider.
"""

import re
import time
from types import SimpleNamespace

from allauth.account.internal.flows.login import AUTHENTICATION_METHODS_SESSION_KEY
from allauth.account.models import EmailAddress
from django.contrib.auth.models import AnonymousUser
from django.core import mail
from django.test import Client, TestCase, override_settings

from accounts.credentials import session_recently_authenticated
from accounts.models import User
from accounts.tests.provider_sign_in_helpers import write_authentication_records

PASSWORD = "testpassword123"  # gitleaks:allow -- test-only fixture password, not a credential
NEW = "kim@new.example"


def _with_records(user_id, *records):
    session = {}
    write_authentication_records(session, user_id, list(records))
    return SimpleNamespace(session=session)


class SessionRecentlyAuthenticatedTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="kim", email="kim@old.example", password=PASSWORD)

    def test_any_recent_method_counts(self):
        for method in ("password", "socialaccount"):
            with self.subTest(method=method):
                request = _with_records(self.user.pk, {"method": method, "at": time.time()})
                self.assertTrue(session_recently_authenticated(request, self.user))

    def test_window_follows_reauthentication_timeout(self):
        request = _with_records(self.user.pk, {"method": "password", "at": time.time() - 301})
        self.assertFalse(session_recently_authenticated(request, self.user))
        with override_settings(ACCOUNT_REAUTHENTICATION_TIMEOUT=600):
            self.assertTrue(session_recently_authenticated(request, self.user))

    def test_another_users_record_does_not_count(self):
        request = _with_records(self.user.pk + 1, {"method": "password", "at": time.time()})
        self.assertFalse(session_recently_authenticated(request, self.user))

    def test_missing_or_malformed_input_is_not_recent(self):
        recent = {"method": "password", "at": time.time()}
        no_owner = SimpleNamespace(session={AUTHENTICATION_METHODS_SESSION_KEY: [recent]})
        cases = {
            "no session attribute": (SimpleNamespace(), self.user),
            "session is None": (SimpleNamespace(session=None), self.user),
            "no user": (_with_records(self.user.pk, recent), None),
            "anonymous": (_with_records(self.user.pk, recent), AnonymousUser()),
            "no records": (SimpleNamespace(session={}), self.user),
            "records without a user": (no_owner, self.user),
            "malformed": (_with_records(self.user.pk, "junk", {}, {"at": "now"}), self.user),
        }
        for name, (request, user) in cases.items():
            with self.subTest(name):
                self.assertFalse(session_recently_authenticated(request, user))


class ReauthenticatePageTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="kim", email="kim@old.example", password=PASSWORD)
        EmailAddress.objects.update_or_create(
            user=self.user, email=self.user.email, defaults={"verified": True, "primary": True}
        )

    def test_a_fresh_password_sign_in_is_not_asked_again(self):
        client = Client()
        client.post("/accounts/login/", {"login": "kim", "password": PASSWORD})
        self.assertEqual(client.session["_auth_user_id"], str(self.user.pk))
        response = client.post("/accounts/email/", {"email": NEW, "action_add": ""})
        self.assertNotIn("/accounts/reauthenticate/", response.get("Location", ""))
        self.assertTrue(EmailAddress.objects.filter(user=self.user, email=NEW).exists())

    def test_the_page_asks_for_the_password_and_offers_no_emailed_code(self):
        client = Client()
        client.force_login(self.user)
        page = client.get("/accounts/reauthenticate/")
        self.assertContains(page, 'name="password"')
        self.assertNotContains(page, "/accounts/reauthenticate/code/")
        # The username hint for password managers: labeled, hidden, and never submitted.
        html = page.content.decode()
        [hint] = [tag for tag in re.findall(r"<input\b[^>]*>", html) if 'autocomplete="username"' in tag]
        self.assertRegex(hint, r"\sreadonly\s+hidden>")
        self.assertNotRegex(hint, r"\sname=")
        hint_id = re.search(r'\sid="([^"]+)"', hint).group(1)
        self.assertEqual(html.count(f'id="{hint_id}"'), 1)
        self.assertIn(f'<label for="{hint_id}" hidden>', html)
        # The page styles give every label a display, which must not un-hide this one.
        self.assertIn("label[hidden] { display:none !important; }", html)

    def test_the_emailed_code_pages_are_off(self):
        client = Client()
        client.force_login(self.user)
        for path in ("/accounts/reauthenticate/code/", "/accounts/reauthenticate/code/confirm/"):
            for method in ("get", "post"):
                with self.subTest(path=path, method=method):
                    response = getattr(client, method)(path, {"email": self.user.email})
                    self.assertEqual(response.status_code, 403)
        self.assertEqual(mail.outbox, [])

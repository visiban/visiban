"""Every sign-in route asks for the account's own email to be confirmed (#3649).

Under ``EMAIL_VERIFICATION=mandatory`` the login API, ``/accounts/login/`` and
every provider apply one rule (``accounts.sign_in_confirmation``): the account
email (``User.email``) must be a confirmed address of the account. A refusal
sends the confirmation link to that address. ``/admin/login/`` is Django's own
view and is exempt for staff.
"""
import re
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers import registry
from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider
from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from accounts.models import User
from accounts.serializers import LoginSerializer
from accounts.sign_in_confirmation import account_email_is_confirmed, sign_in_needs_confirmation
from accounts.tests.test_admin_user_form_concurrent_edits import _form_data
from accounts.tests.social_signup_helpers import FRONTEND, PROVIDERS, callback

API_LOGIN = "/api/v1/auth/login/"
HTML_LOGIN = "/accounts/login/"
ADMIN_LOGIN = "/admin/login/"
VERIFY = "/api/v1/auth/registration/verify-email/"
REGISTER = "/api/v1/auth/registration/"
PASSWORD = "Pw-3649.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential
ACCOUNT_EMAIL = "current3649@example.com"
OTHER_EMAIL = "other3649@example.com"
REFUSED = f"{FRONTEND}?auth_error=email_unverified"
UID = "3649"

# What each provider reports for a returning sign-in. The provider confirms the
# other address, which says nothing about the account email.
CALLBACKS = {
    "google": {"sub": UID, "name": "Kim", "email": OTHER_EMAIL, "email_verified": True},
    "github": {
        "id": UID, "login": "kim3649", "name": "Kim", "email": OTHER_EMAIL,
        "emails": [{"email": OTHER_EMAIL, "primary": True, "verified": True}],
    },
    "gitlab": {"id": UID, "username": "kim3649", "email": OTHER_EMAIL, "name": "Kim"},
    "oidc": {"userinfo": {
        "sub": UID, "preferred_username": "kim3649", "email": OTHER_EMAIL, "email_verified": True,
    }},
}


@override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION="mandatory",
)
class SignInTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="kim3649", email=ACCOUNT_EMAIL, password=PASSWORD)
        for provider in CALLBACKS:
            SocialAccount.objects.create(user=self.user, provider=provider, uid=UID)

    def addresses(self, *, account=None, other=None):
        """Write the account's rows: each address confirmed, unconfirmed or (None) absent."""
        EmailAddress.objects.filter(user=self.user).delete()
        for email, verified, primary in ((ACCOUNT_EMAIL, account, True), (OTHER_EMAIL, other, False)):
            if verified is not None:
                EmailAddress.objects.create(user=self.user, email=email, verified=verified, primary=primary)

    def routes(self):
        """(name, sign in, is the login API) for every route that asks for the confirmation."""
        def api(**credentials):
            return lambda client: client.post(
                API_LOGIN, {"password": PASSWORD, **credentials}, content_type="application/json"
            )

        def html(identifier):
            return lambda client: client.post(HTML_LOGIN, {"login": identifier, "password": PASSWORD})

        def provider(name):
            def sign_in(client):
                # The OIDC app is installed only when its environment variables are set.
                with mock.patch.dict(registry.provider_map, {OpenIDConnectProvider.id: OpenIDConnectProvider}):
                    return callback(client, name, CALLBACKS[name])
            return sign_in

        email = User.objects.get(pk=self.user.pk).email
        yield "api username", api(username="kim3649"), True
        yield "html username", html("kim3649"), False
        if email.strip():
            yield "api email", api(email=email), True
            yield "html email", html(email), False
        for name in CALLBACKS:
            yield name, provider(name), False

    def assertRefused(self, client, response, is_api):
        if is_api:
            self.assertEqual(response.status_code, 400, response.content)
            self.assertEqual(
                response.json(),
                {"non_field_errors": ["E-mail is not verified."], "code": "email_unverified"},
            )
            # Nothing but the body says anything: no queued message, no session.
            self.assertEqual(list(response.cookies), [])
        else:
            self.assertEqual(response.status_code, 302)
            self.assertEqual(response["Location"], REFUSED)
        self.assertNotIn("_auth_user_id", client.session)
        self.assertFalse(Token.objects.filter(user=self.user).exists())
        self.assertIsNone(User.objects.get(pk=self.user.pk).last_login)

    def assertSignedIn(self, client, response, is_api):
        self.assertEqual(response.status_code, 200 if is_api else 302, response.content[:300])
        self.assertEqual(client.session["_auth_user_id"], str(self.user.pk))
        if is_api:
            self.assertIn("key", response.json())

    def each_route(self, check, **rows):
        """Sign in on every route from a clean start and hand each response to *check*.

        New browser, no cooldown, no mail, and the *rows* written again (see ``addresses``).
        """
        for name, sign_in, is_api in self.routes():
            with self.subTest(route=name, rows=rows):
                self.addresses(**rows)
                cache.clear()
                mail.outbox.clear()
                client = Client()
                check(client, sign_in(client), is_api)

    def assertMailed(self, *recipients):
        self.assertEqual([[to.lower() for to in m.to] for m in mail.outbox], [[r] for r in recipients])


class MandatoryTests(SignInTestCase):
    def assertRefusedWithLink(self, client, response, is_api):
        self.assertRefused(client, response, is_api)
        self.assertMailed(ACCOUNT_EMAIL)
        self.assertIn("/confirm-email/", mail.outbox[0].body)

    def assertRefusedWithoutMail(self, client, response, is_api):
        self.assertRefused(client, response, is_api)
        self.assertMailed()

    def test_an_unconfirmed_account_email_is_refused_and_mailed_a_link_on_every_route(self):
        self.each_route(self.assertRefusedWithLink, account=False, other=True)

    def test_an_account_email_without_an_address_row_is_refused_and_mailed_a_link(self):
        self.each_route(self.assertRefusedWithLink, other=True)

    def test_an_account_with_no_confirmed_address_is_refused_and_mailed_a_link(self):
        self.each_route(self.assertRefusedWithLink, account=False)

    def test_the_link_confirms_the_account_email_and_the_next_sign_in_works(self):
        # A primary row for the other address, as an edit outside the app leaves
        # it, and an account email with capital letters.
        account_email = ACCOUNT_EMAIL.title()
        User.objects.filter(pk=self.user.pk).update(email=account_email)
        for name, sign_in, is_api in self.routes():
            with self.subTest(route=name):
                EmailAddress.objects.filter(user=self.user).delete()
                EmailAddress.objects.create(user=self.user, email=OTHER_EMAIL, verified=True, primary=True)
                cache.clear()
                mail.outbox.clear()
                sign_in(Client())
                key = re.search(r"/confirm-email/([\w:\-]+)", mail.outbox[0].body).group(1)
                confirmed = APIClient().post(VERIFY, {"key": key}, format="json")
                self.assertEqual(confirmed.status_code, 200, confirmed.content)
                self.assertEqual(User.objects.get(pk=self.user.pk).email, account_email)
                client = Client()
                self.assertSignedIn(client, sign_in(client), is_api)
                User.objects.filter(pk=self.user.pk).update(last_login=None)

    def test_a_confirmed_account_email_signs_in(self):
        def check(client, response, is_api):
            self.assertSignedIn(client, response, is_api)
            self.assertMailed()

        self.each_route(check, account=True, other=False)

    def test_letter_case_does_not_matter(self):
        User.objects.filter(pk=self.user.pk).update(email=ACCOUNT_EMAIL.title())
        self.each_route(self.assertSignedIn, account=True)

    def test_a_mixed_case_account_email_without_a_row_is_mailed_a_link(self):
        User.objects.filter(pk=self.user.pk).update(email=ACCOUNT_EMAIL.title())
        self.each_route(self.assertRefusedWithLink, other=True)
        self.assertEqual(EmailAddress.objects.filter(user=self.user, email=ACCOUNT_EMAIL).count(), 1)

    def test_another_accounts_confirmed_address_does_not_count(self):
        other = User.objects.create_user(username="lee3649", email="lee3649@example.com", password=PASSWORD)
        EmailAddress.objects.create(user=other, email=ACCOUNT_EMAIL, verified=True)
        self.each_route(self.assertRefused, other=True)

    def test_a_blank_account_email_is_refused_without_mail(self):
        # Absent input fails closed (#1075). There is no account email to write to.
        for blank in ("", "  "):
            User.objects.filter(pk=self.user.pk).update(email=blank)
            for other in (True, False):
                self.each_route(self.assertRefusedWithoutMail, other=other)

    def test_a_blank_account_email_with_no_address_at_all_is_refused_without_mail(self):
        User.objects.filter(pk=self.user.pk).update(email="")
        self.each_route(self.assertRefusedWithoutMail)

    def test_routes_share_one_cooldown_per_address(self):
        self.addresses(account=False, other=True)
        for name, sign_in, is_api in self.routes():
            with self.subTest(route=name):
                client = Client()
                self.assertRefused(client, sign_in(client), is_api)
        self.assertMailed(ACCOUNT_EMAIL)

    def test_wrong_credentials_send_nothing(self):
        self.addresses(account=False, other=True)
        for identifier in ("kim3649", ACCOUNT_EMAIL):
            with self.subTest(identifier=identifier):
                api = Client().post(
                    API_LOGIN, {"username": identifier, "password": "wrong"}, content_type="application/json"
                )
                self.assertEqual(
                    api.json(), {"non_field_errors": ["Unable to log in with provided credentials."]}
                )
                html = Client().post(HTML_LOGIN, {"login": identifier, "password": "wrong"})
                self.assertEqual(html.status_code, 200)
        self.assertEqual(mail.outbox, [])

    def test_an_inactive_account_is_sent_nothing(self):
        def check(client, response, is_api):
            self.assertNotEqual(response.headers.get("Location"), REFUSED)
            self.assertNotIn("_auth_user_id", client.session)
            self.assertMailed()

        User.objects.filter(pk=self.user.pk).update(is_active=False)
        self.each_route(check, account=False, other=True)

    def test_a_mail_failure_gives_the_same_refusal_and_logs_no_address(self):
        self.addresses(account=False, other=True)
        for name, sign_in, is_api in self.routes():
            with self.subTest(route=name):
                cache.clear()
                client = Client()
                with mock.patch(
                    "django.core.mail.message.EmailMessage.send", side_effect=OSError(ACCOUNT_EMAIL)
                ) as send, self.assertLogs("accounts.sign_in_confirmation", "WARNING") as logs:
                    response = sign_in(client)
                self.assertTrue(send.called)
                self.assertRefused(client, response, is_api)
                self.assertNotIn(ACCOUNT_EMAIL, "".join(logs.output))


@override_settings(STORAGES={
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
})
class ConfirmedOnAnotherAccountTests(SignInTestCase):
    def _sign_in(self):
        return Client().post(
            API_LOGIN, {"username": "kim3649", "password": PASSWORD}, content_type="application/json"
        )

    def _follow_link(self):
        key = re.search(r"/confirm-email/([\w:\-]+)", mail.outbox[-1].body).group(1)
        return APIClient().post(VERIFY, {"key": key}, format="json")

    def test_a_different_address_set_by_an_administrator_can_be_confirmed(self):
        other = User.objects.create_user(username="lee3649", email="lee3649@example.com", password=PASSWORD)
        EmailAddress.objects.create(user=other, email=ACCOUNT_EMAIL, verified=True)
        self.addresses()
        self.assertEqual(self._sign_in().status_code, 400)
        self.assertEqual(self._follow_link().status_code, 409)
        self.assertEqual(self._sign_in().status_code, 400)

        free = "free3649@example.com"
        root = User.objects.create_superuser("root3649", "root3649@example.com", PASSWORD)
        admin = Client()
        admin.force_login(root)
        url = reverse("admin:accounts_user_change", args=[self.user.pk])
        self.user.refresh_from_db()
        response = admin.post(url, _form_data(self.user, email=free))
        self.assertEqual(response.status_code, 302)

        cache.clear()
        mail.outbox.clear()
        self.assertEqual(self._sign_in().status_code, 400)
        self.assertMailed(free)
        self.assertEqual(self._follow_link().status_code, 200)
        self.assertEqual(self._sign_in().status_code, 200)

    def test_the_address_can_be_confirmed_once_removed_from_the_other_account(self):
        other = User.objects.create_user(username="lee3649", email="lee3649@example.com", password=PASSWORD)
        row = EmailAddress.objects.create(user=other, email=ACCOUNT_EMAIL, verified=True)
        self.addresses()
        self.assertEqual(self._sign_in().status_code, 400)
        self.assertEqual(self._follow_link().status_code, 409)

        root = User.objects.create_superuser("root3649", "root3649@example.com", PASSWORD)
        admin = Client()
        admin.force_login(root)
        url = reverse("admin:account_emailaddress_delete", args=[row.pk])
        self.assertEqual(admin.post(url, {"post": "yes"}).status_code, 302)
        self.assertFalse(EmailAddress.objects.filter(pk=row.pk).exists())

        cache.clear()
        mail.outbox.clear()
        self.assertEqual(self._sign_in().status_code, 400)
        self.assertEqual(self._follow_link().status_code, 200)
        self.assertEqual(self._sign_in().status_code, 200)


class OtherModeTests(SignInTestCase):
    def test_optional_and_none_do_not_ask(self):
        def check(client, response, is_api):
            self.assertSignedIn(client, response, is_api)
            self.assertMailed()

        for mode in ("optional", "none"):
            with self.settings(ACCOUNT_EMAIL_VERIFICATION=mode):
                self.each_route(check, account=False, other=True)


# A refusal renders the admin login page; the hashed manifest exists only after collectstatic.
@override_settings(STORAGES={
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
})
class StaffAdminTests(SignInTestCase):
    def test_the_django_admin_sign_in_is_exempt_for_staff(self):
        self.addresses(account=False)
        User.objects.filter(pk=self.user.pk).update(is_staff=True)
        response = self.client.post(f"{ADMIN_LOGIN}?next=/admin/", {"username": "kim3649", "password": PASSWORD})
        self.assertRedirects(response, "/admin/", fetch_redirect_response=False)
        self.assertEqual(self.client.session["_auth_user_id"], str(self.user.pk))
        self.assertEqual(mail.outbox, [])

    def test_everyone_else_is_refused_there(self):
        self.addresses(account=True)
        response = self.client.post(f"{ADMIN_LOGIN}?next=/admin/", {"username": "kim3649", "password": PASSWORD})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("_auth_user_id", self.client.session)


class SignUpTests(SignInTestCase):
    """A sign-up keeps its answer, for a new address and for one already in use (#1877)."""

    def _parts(self, response):
        return (
            response.status_code, response.get("Location"), response.content if response.status_code == 201 else None,
            sorted(response.cookies),
        )

    def test_new_and_in_use_addresses_get_the_same_answer(self):
        self.addresses(account=False, other=True)

        def api(email, client):
            return client.post(
                REGISTER, {"email": email, "password1": PASSWORD, "password2": PASSWORD},
                content_type="application/json",
            )

        def html(email, client):
            return client.post("/accounts/signup/", {"email": email, "password1": PASSWORD, "password2": PASSWORD})

        for name, sign_up in (("api", api), ("html", html)):
            with self.subTest(route=name):
                cache.clear()
                new_client, used_client = Client(), Client()
                with self.captureOnCommitCallbacks(execute=True):
                    new = sign_up(f"{name}-new3649@example.com", new_client)
                with self.captureOnCommitCallbacks(execute=True):
                    used = sign_up(ACCOUNT_EMAIL, used_client)
                self.assertIn(new.status_code, (201, 302))
                self.assertEqual(self._parts(new), self._parts(used))
                self.assertNotIn("_auth_user_id", new_client.session)
                self.assertIn("account_login", new_client.session)
                self.assertIn("account_login", used_client.session)

    def test_a_provider_sign_up_with_a_confirmed_address_is_signed_in(self):
        payload = {
            "id": 9001, "login": "new3649", "name": "New", "email": "public3649@example.com",
            "emails": [
                {"email": "public3649@example.com", "primary": False, "verified": False},
                {"email": "main3649@example.com", "primary": True, "verified": True},
            ],
        }
        client = Client()
        with self.captureOnCommitCallbacks(execute=True):
            callback(client, "github", payload)
        user = User.objects.get(email="main3649@example.com")
        self.assertEqual(client.session["_auth_user_id"], str(user.pk))
        self.assertFalse([m for m in mail.outbox if "/confirm-email/" in m.body])
        # And so is the next sign-in.
        client = Client()
        callback(client, "github", payload)
        self.assertEqual(client.session["_auth_user_id"], str(user.pk))


class PredicateTests(SignInTestCase):
    def test_absent_input_needs_confirmation(self):
        self.addresses(account=True)
        for email in ("", "  ", None):
            with self.subTest(email=email):
                self.user.email = email
                self.assertFalse(account_email_is_confirmed(self.user))
                self.assertTrue(sign_in_needs_confirmation(self.user))

    def test_the_login_api_refuses_without_a_request_in_its_context(self):
        self.addresses(account=False)
        with self.assertRaises(KeyError):
            LoginSerializer(context={}).validate_email_verification_status(self.user)

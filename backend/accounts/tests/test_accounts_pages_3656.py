"""The server-rendered pages under ``/accounts/`` (#3656).

Every page allauth still renders is drawn with the project's centered card from
``backend/templates/``, self-contained and with a way back to the app, which
may be on another origin.
"""
import html
import re
import tempfile
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.providers.google.provider import GoogleProvider
from django.conf import settings
from django.core.cache import cache
from django.test import TestCase, override_settings

from accounts.models import SiteSetting, User
from accounts.tests.email_change_helpers import reauthenticate
from accounts.tests.test_accounts_url_methods_3564 import ALL_ACCOUNTS_URLS

APP = "https://app.example.org"
SETTINGS_SECURITY = f"{APP}/settings?tab=security"
SETTINGS_PROFILE = f"{APP}/settings?tab=profile"
PASSWORD = "Pw-pages.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential
EMAIL = "kim.card@example.com"
OTHER_EMAIL = "kim.card.other@example.com"
HOSTILE = '<img src=x onerror="alert(1)">'
TEMPLATES_DIR = settings.BASE_DIR / "templates"
PROVIDERS = {
    name: {"APP": {"client_id": f"{name}-id", "secret": f"{name}-secret"}}
    for name in ("google", "github", "gitlab")
}

REDIRECT = "redirect"
REFUSED = "refused"
# The inventory: what a GET of each URL under /accounts/ does. A value that is
# a tuple names the template for (signed out, signed in).
INVENTORY = {
    "/accounts/3rdparty/": REDIRECT,
    "/accounts/3rdparty/login/cancelled/": "socialaccount/login_cancelled.html",
    "/accounts/3rdparty/login/error/": "socialaccount/authentication_error.html",
    "/accounts/3rdparty/signup/": REDIRECT,
    "/accounts/confirm-email/": "account/verification_sent.html",
    "/accounts/confirm-email/abc123/": REDIRECT,
    "/accounts/email/": (REDIRECT, "account/email.html"),
    "/accounts/github/login/": "socialaccount/login.html",
    "/accounts/github/login/callback/": "socialaccount/authentication_error.html",
    "/accounts/gitlab/login/": "socialaccount/login.html",
    "/accounts/gitlab/login/callback/": "socialaccount/authentication_error.html",
    "/accounts/google/login/": "socialaccount/login.html",
    "/accounts/google/login/callback/": "socialaccount/authentication_error.html",
    "/accounts/google/login/token/": "socialaccount/authentication_error.html",
    "/accounts/inactive/": "account/account_inactive.html",
    "/accounts/login/": ("account/login.html", REDIRECT),
    "/accounts/login/code/confirm/": REDIRECT,
    "/accounts/logout/": (REDIRECT, "account/logout.html"),
    "/accounts/password/change/": REDIRECT,
    "/accounts/password/reset/": REDIRECT,
    "/accounts/password/reset/done/": REDIRECT,
    "/accounts/password/reset/key/.+/": REDIRECT,
    "/accounts/password/reset/key/1-abc123/": REDIRECT,
    "/accounts/password/reset/key/done/": REDIRECT,
    "/accounts/password/set/": REDIRECT,
    "/accounts/reauthenticate/": (REDIRECT, "account/reauthenticate.html"),
    "/accounts/reauthenticate/code/": (REDIRECT, REFUSED),
    "/accounts/reauthenticate/code/confirm/": (REDIRECT, REFUSED),
    "/accounts/signup/": ("account/signup.html", REDIRECT),
    "/accounts/social/connections/": REDIRECT,
    "/accounts/social/login/cancelled/": REDIRECT,
    "/accounts/social/login/error/": REDIRECT,
    "/accounts/social/signup/": REDIRECT,
}


@override_settings(
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=APP,
    LOGIN_REDIRECT_URL=APP,
    # No collected static files: a page must not depend on the manifest.
    STATIC_ROOT=tempfile.gettempdir() + "/visiban-3656-no-static",
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
    },
    DEBUG=False,
)
class PageTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        site = SiteSetting.get()
        site.registration_mode = SiteSetting.RegistrationMode.OPEN
        site.save()
        self.user = User.objects.create_user(username="kimcard", email=EMAIL, password=PASSWORD)
        EmailAddress.objects.create(user=self.user, email=EMAIL, verified=True, primary=True)

    def page(self, response, status=200, heading=None):
        """Check the card every page shares and return its markup."""
        self.assertEqual(response.status_code, status)
        body = response.content.decode()
        self.assertIn('data-layout="centered"', body)
        self.assertIn('<html lang="en">', body)
        self.assertIn('alt="Visiban"', body)
        headings = [" ".join(html.unescape(h).split()) for h in re.findall(r"<h1>(.*?)</h1>", body, re.S)]
        self.assertEqual(len(headings), 1, headings)
        if heading:
            self.assertEqual(headings[0], heading)
        title = " ".join(html.unescape(re.search(r"<title>(.*?)</title>", body, re.S)[1]).split())
        self.assertTrue(title.endswith("- Visiban"), title)
        for unwanted in ("Menu:", "<script", " style=", "<link rel=\"stylesheet\""):
            self.assertNotIn(unwanted, body)
        # Self-contained: the only external addresses are links and forms.
        self.assertIsNone(re.search(r'src="(?!data:)', body))
        for form in re.findall(r"<form\b.*?</form>", body, re.S):
            self.assertIn('name="csrfmiddlewaretoken"', form)
        return body

    def links(self, body):
        return {
            " ".join(html.unescape(text).split()): html.unescape(href)
            for href, text in re.findall(r'<a class="btn [^"]*" href="([^"]*)">(.*?)</a>', body, re.S)
        }

    def sign_in(self):
        self.client.force_login(self.user)


class InventoryTests(PageTestCase):
    def test_every_url_is_in_the_inventory(self):
        """A URL allauth adds under /accounts/ has to be styled or redirected here."""
        urls = {url for url in ALL_ACCOUNTS_URLS if "/oidc/" not in url}
        self.assertEqual(urls, set(INVENTORY))

    def test_each_url_does_what_the_inventory_says(self):
        for url, expected in INVENTORY.items():
            for signed_in in (False, True):
                with self.subTest(url=url, signed_in=signed_in):
                    self.client.logout()
                    cache.clear()
                    if signed_in:
                        self.sign_in()
                    want = expected[signed_in] if isinstance(expected, tuple) else expected
                    response = self.client.get(url)
                    if want == REDIRECT:
                        self.assertIn(response.status_code, (301, 302))
                    elif want == REFUSED:
                        self.assertIn(response.status_code, (403, 405))
                    else:
                        status = 401 if want.endswith("authentication_error.html") else 200
                        self.page(response, status)
                        template = response.templates[0]
                        self.assertEqual(template.name, want)
                        self.assertEqual(template.origin.name, str(TEMPLATES_DIR / want))


class PageContentTests(PageTestCase):
    def test_reauthenticate(self):
        self.sign_in()
        body = self.page(self.client.get("/accounts/reauthenticate/?next=/accounts/email/"), heading="Confirm your password")
        self.assertEqual(self.links(body), {"Cancel": SETTINGS_SECURITY})
        self.assertIn('autocomplete="username" value="kimcard" readonly hidden', body)
        self.assertIn('name="next" value="/accounts/email/"', body)
        self.assertNotIn("autofocus", body)

    def test_reauthenticate_with_a_wrong_password(self):
        self.sign_in()
        body = self.page(self.client.post("/accounts/reauthenticate/", {"password": "wrong-guess-1"}))
        self.assertIn("<title>Error: Confirm your password - Visiban</title>", " ".join(body.split()))
        self.assertIn('aria-invalid="true" aria-describedby="id_password_error"', " ".join(body.split()))
        self.assertIn('id="id_password_error"', body)
        self.assertEqual(body.count("autofocus"), 1)
        self.assertNotIn("wrong-guess-1", body)

    def test_continue_page_signed_out(self):
        body = self.page(self.client.get("/accounts/google/login/"), heading="Continue with Google")
        self.assertIn("Continue to Google</button>", body)
        self.assertEqual(self.links(body), {"Back to sign in": f"{APP}/"})

    def test_continue_page_connecting(self):
        self.sign_in()
        body = self.page(self.client.get("/accounts/google/login/?process=connect"), heading="Connect Google")
        self.assertEqual(self.links(body), {"Cancel": SETTINGS_SECURITY})
        body = self.page(self.client.get("/accounts/google/login/"), heading="Continue with Google")
        self.assertEqual(self.links(body), {"Back to settings": SETTINGS_SECURITY})

    def test_canceled(self):
        url = "/accounts/3rdparty/login/cancelled/"
        body = self.page(self.client.get(url), heading="Sign-in canceled")
        self.assertEqual(self.links(body), {"Back to sign in": f"{APP}/"})
        self.sign_in()
        body = self.page(self.client.get(url), heading="Canceled")
        self.assertIn("still signed in", body)
        self.assertEqual(self.links(body), {"Back to settings": SETTINGS_SECURITY})

    def test_error_names_the_provider_and_hides_the_code(self):
        url = "/accounts/github/login/callback/?error=server_error"
        body = self.page(self.client.get(url), 401, "Couldn't sign you in")
        self.assertIn("The sign-in with GitHub", body)
        self.assertEqual(self.links(body), {"Back to sign in": f"{APP}/"})
        self.assertNotIn("server_error", body)
        self.assertNotIn("unknown", body)
        self.sign_in()
        body = self.page(self.client.get(url), 401, "Couldn't finish with GitHub")
        self.assertEqual(self.links(body), {"Back to settings": SETTINGS_SECURITY})

    def test_error_without_a_provider(self):
        url = "/accounts/3rdparty/login/error/"
        self.assertIn("The sign-in with the provider", self.page(self.client.get(url), 401))
        self.sign_in()
        self.page(self.client.get(url), 401, "Couldn't finish connecting")

    def test_sign_in(self):
        body = self.page(self.client.get("/accounts/login/?next=/accounts/email/"), heading="Sign in to Visiban")
        self.assertIn("Username or email", body)
        self.assertIn(">Remember me</label>", body)
        self.assertIn('autocomplete="username"', body)
        self.assertIn('name="next" value="/accounts/email/"', body)
        links = self.links(body)
        self.assertEqual(links["Back to Visiban"], f"{APP}/")
        for provider in ("google", "github", "gitlab"):
            self.assertIn(f"/accounts/{provider}/login/?process=login&next=%2Faccounts%2Femail%2F", body.replace("&amp;", "&"))
        self.assertEqual(len([text for text in links if text.startswith("Continue with")]), 3)

    @override_settings(SOCIALACCOUNT_PROVIDERS={"google": {"APP": {"client_id": "", "secret": ""}}})
    def test_sign_in_offers_no_unconfigured_provider(self):
        body = self.page(self.client.get("/accounts/login/"))
        self.assertNotIn("Continue with", body)
        self.assertNotIn('class="or"', body)

    def test_sign_in_with_a_wrong_password(self):
        body = self.page(self.client.post("/accounts/login/", {"login": "kimcard", "password": "wrong-guess-1"}))
        self.assertIn("Error: Sign in to Visiban", " ".join(body.split()))
        self.assertIn('value="kimcard"', body)
        self.assertIn('<div class="alert alert-error" tabindex="-1" autofocus>', body)
        self.assertEqual(body.count("autofocus"), 1)
        self.assertNotIn("wrong-guess-1", body)

    def test_sign_up_with_mismatched_passwords(self):
        body = self.page(self.client.get("/accounts/signup/"), heading="Create your account")
        self.assertEqual(self.links(body), {"Back to sign in": f"{APP}/"})
        self.assertIn('<label for="id_email">Email address</label>', body)
        response = self.client.post(
            "/accounts/signup/", {"email": "new.card@example.com", "password1": PASSWORD, "password2": "x" + PASSWORD}
        )
        body = " ".join(self.page(response, heading="Create your account").split())
        self.assertIn('aria-invalid="true" aria-describedby="id_password2_error" autofocus', body)
        self.assertEqual(body.count("autofocus"), 1)
        self.assertNotIn(PASSWORD, body)

    def test_sign_out(self):
        self.sign_in()
        body = self.page(self.client.get("/accounts/logout/"), heading="Sign out of Visiban?")
        self.assertIn('action="/accounts/logout/"', body)
        self.assertEqual(self.links(body), {"Cancel": f"{APP}/"})

    def test_inactive_and_verification_sent(self):
        for url, heading in (
            ("/accounts/inactive/", "Account deactivated"),
            ("/accounts/confirm-email/", "Check your email"),
        ):
            with self.subTest(url=url):
                body = self.page(self.client.get(url), heading=heading)
                self.assertEqual(self.links(body), {"Back to sign in": f"{APP}/"})

    @override_settings(ACCOUNT_RATE_LIMITS={"reauthenticate": "1/m/user"})
    def test_too_many_attempts(self):
        self.sign_in()
        self.client.post("/accounts/reauthenticate/", {"password": "wrong-guess-1"})
        response = self.client.post("/accounts/reauthenticate/", {"password": "wrong-guess-2"})
        body = self.page(response, 429, "Too many attempts")
        self.assertEqual(self.links(body), {"Back to settings": SETTINGS_SECURITY})

    def test_connections_redirects_to_settings(self):
        self.sign_in()
        for response in (self.client.get("/accounts/3rdparty/"), self.client.post("/accounts/3rdparty/", {"account": 1})):
            self.assertEqual((response.status_code, response["Location"]), (302, SETTINGS_SECURITY))


class UntrustedTextTests(PageTestCase):
    def test_a_provider_name_is_escaped(self):
        with mock.patch.object(GoogleProvider, "name", HOSTILE):
            for signed_in in (False, True):
                if signed_in:
                    self.sign_in()
                for url in (
                    "/accounts/google/login/",
                    "/accounts/google/login/?process=connect",
                    "/accounts/google/login/callback/?error=server_error",
                ):
                    with self.subTest(url=url, signed_in=signed_in):
                        body = self.client.get(url).content.decode()
                        self.assertNotIn(HOSTILE, body)
                        self.assertIn("&lt;img src=x", body)
            self.client.logout()
            body = self.client.get("/accounts/login/").content.decode()
            self.assertNotIn(HOSTILE, body)
            self.assertIn("&lt;img src=x", body)

    def test_an_email_address_is_escaped(self):
        self.sign_in()
        EmailAddress.objects.create(user=self.user, email='"><b>x@example.com')
        body = self.page(self.client.get("/accounts/email/"))
        self.assertNotIn("<b>x@example.com", body)
        self.assertIn("&lt;b&gt;x@example.com", body)


class EmailPageTests(PageTestCase):
    URL = "/accounts/email/"

    def setUp(self):
        super().setUp()
        self.sign_in()
        reauthenticate(self.client, PASSWORD)

    def act(self, action, email):
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(self.URL, {"email": email, action: ""}, follow=True)
        return self.page(response, heading="Email addresses")

    def assertMessage(self, body, level, text):
        box = re.search(r'<div class="alert alert-(\w+)" tabindex="-1" autofocus>(.*?)</div>', body, re.S)
        self.assertEqual(box[1], level)
        self.assertIn(text, box[2])

    def test_the_page(self):
        EmailAddress.objects.create(user=self.user, email=OTHER_EMAIL)
        body = self.page(self.client.get(self.URL), heading="Email addresses")
        self.assertEqual(self.links(body), {"Back to settings": SETTINGS_PROFILE})
        for badge in ("Primary", "Verified", "Not verified"):
            self.assertIn(f">{badge}</span>", body)
        for action in ("action_primary", "action_send", "action_remove"):
            # Only the second address, which is not primary, has any action.
            self.assertEqual(body.count(f'name="{action}"'), 1, action)
        self.assertIn(f'Make primary<span class="sr-only">, {OTHER_EMAIL}</span>', body)
        self.assertIn(f"Remove {OTHER_EMAIL} from your account?", body)
        self.assertIn('<label for="id_email">Email address</label>', body)

    def test_the_actions(self):
        self.assertMessage(self.act("action_add", OTHER_EMAIL), "info", OTHER_EMAIL)
        cache.clear()
        self.assertMessage(self.act("action_send", OTHER_EMAIL), "info", OTHER_EMAIL)
        EmailAddress.objects.filter(email=OTHER_EMAIL).update(verified=True)
        self.assertMessage(self.act("action_primary", OTHER_EMAIL), "success", "rimary")
        self.assertMessage(self.act("action_remove", EMAIL), "success", EMAIL)
        self.assertEqual(list(EmailAddress.objects.values_list("email", flat=True)), [OTHER_EMAIL])

    def test_an_invalid_address(self):
        body = " ".join(self.act("action_add", "not-an-address").split())
        self.assertIn('aria-invalid="true" aria-describedby="id_email_error" autofocus', body)
        self.assertIn("<title>Error: Email addresses - Visiban</title>", body)

    def test_no_address(self):
        EmailAddress.objects.all().delete()
        # allauth recreates a row for the account's own address when it has one.
        User.objects.filter(pk=self.user.pk).update(email="")
        self.assertIn("You have no email address yet.", self.page(self.client.get(self.URL)))


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    },
)
class TemplateIsolationTests(TestCase):
    """DIRS wins over every app, so these names must never appear there."""

    def test_no_site_wide_or_admin_template(self):
        reserved = {"base.html", "base_site.html", "403.html", "403_csrf.html", "404.html", "500.html"}
        found = [p.relative_to(TEMPLATES_DIR).as_posix() for p in TEMPLATES_DIR.rglob("*") if p.is_file()]
        self.assertTrue(found)
        self.assertEqual([p for p in found if p.startswith(("admin/", "registration/")) or p in reserved], [])

    def test_the_admin_sign_in_page_is_django_s(self):
        response = self.client.get("/admin/login/")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(b'data-layout="centered"', response.content)

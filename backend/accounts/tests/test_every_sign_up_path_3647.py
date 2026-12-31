"""No way of creating an account signs an unconfirmed address in (#3647).

Confirmation is required by the *stored* site setting throughout, with
``EMAIL_VERIFICATION`` unset. Each row of a table is one way an account comes
to exist: password sign-up (API and the server's own page), the three invite
kinds, a first sign-in with each provider (direct, and through the Welcome
step), and accounts an administrator or a command created.

Every row is judged the same way (``assertNoAccess`` / ``assertAccess``): by
what the browser can do *afterwards*, not only by the answer it was given.
"""
import json
import os
import re
from collections import namedtuple
from datetime import timedelta
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock
from urllib.parse import unquote

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers import registry
from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider
from django.contrib.sessions.models import Session
from django.core import mail
from django.core.cache import cache
from django.core.management import call_command
from django.test import Client, TestCase, override_settings
from django.utils import timezone
from rest_framework.authtoken.models import Token

from accounts import email_confirmation
from accounts.adapter import PENDING_INVITE_SESSION_KEY, SocialRegistrationAdapter
from accounts.models import InviteLink, PersonalAccessToken, SiteSetting, User
from accounts.sign_in_confirmation import account_email_is_confirmed
from accounts.tests.social_signup_helpers import API as WELCOME_API
from accounts.tests.social_signup_helpers import FRONTEND, PROVIDERS, WELCOME, callback, make_admin
from accounts.tests.test_provider_sign_in_start_3655 import OIDC_DISCOVERY
from boards.models import Board, BoardInviteLink, BoardMembership
from boards.tests.invite_fixtures import generate_invite
from groups.models import Group, GroupInviteLink, GroupMembership

Mode = SiteSetting.RegistrationMode
REGISTER = "/api/v1/auth/registration/"
VERIFY = "/api/v1/auth/registration/verify-email/"
API_LOGIN = "/api/v1/auth/login/"
HTML_LOGIN = "/accounts/login/"
HTML_SIGNUP = "/accounts/signup/"
ME = "/api/v1/auth/me/"
PASSWORD = "Pw-3647.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential
REFUSED = f"{FRONTEND}?auth_error=email_unverified"
PROVIDER_IDS = ("google", "github", "gitlab", "oidc")
INVITE_KINDS = ("site", "group", "board")

# One finished attempt: the browser it was made in, its last answer, the
# address, how the person signs in later, and whether their invite was granted.
Attempt = namedtuple("Attempt", "client response email sign_in joined", defaults=(None,))


def provider_payload(provider, email, uid, *, verified, extra_verified=None):
    """What *provider* reports; *extra_verified* is a second address GitHub vouches for."""
    if provider == "github":
        emails = [{"email": email, "primary": True, "verified": verified}]
        if extra_verified:
            emails.append({"email": extra_verified, "primary": False, "verified": True})
        return {"id": uid, "login": f"gh{uid}", "name": "Kim", "email": email, "emails": emails}
    if provider == "gitlab":
        return {"id": uid, "username": f"gl{uid}", "email": email, "name": "Kim"}
    claims = {"sub": uid, "name": "Kim", "email": email, "email_verified": verified}
    return claims if provider == "google" else {"userinfo": claims}


@override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION=None,
    NOTIFICATION_EMAIL_ASYNC=False,
    # The Django admin's sign-in page renders without a collectstatic manifest.
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    },
)
class SignUpPathTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.count = 0
        # The OIDC provider is registered only when its environment variables are set.
        registered = mock.patch.dict(registry.provider_map, {OpenIDConnectProvider.id: OpenIDConnectProvider})
        registered.start()
        self.addCleanup(registered.stop)
        # GitLab says whether an address is verified in a second call.
        self.gitlab_verified = False

        def read_gitlab(adapter, request, sociallogin):
            if self.gitlab_verified and sociallogin.account.provider == "gitlab":
                sociallogin.email_addresses[0].verified = True

        gitlab = mock.patch.object(SocialRegistrationAdapter, "_read_gitlab_email_verification", read_gitlab)
        gitlab.start()
        self.addCleanup(gitlab.stop)
        self.configure()

    def configure(self, *, mode=Mode.OPEN, required=True):
        setting = SiteSetting.get()
        setting.registration_mode = mode
        setting.require_email_confirmation = required
        setting.save()
        cache.clear()

    def new_person(self):
        """A fresh address and provider account id, so rows of a table can't meet."""
        cache.clear()
        mail.outbox.clear()
        self.count += 1
        return f"person{self.count}.3647@example.com", str(364700 + self.count)

    # -- ways in ---------------------------------------------------------------

    def post_json(self, client, url, body):
        with self.captureOnCommitCallbacks(execute=True):
            return client.post(url, json.dumps(body), content_type="application/json")

    def password_sign_in(self, email):
        """The login API, the server's sign-in page and, for contrast, the Django admin's."""
        def sign_in(client):
            username = User.objects.get(email__iexact=email).username
            response = self.post_json(client, API_LOGIN, {"username": username, "password": PASSWORD})
            if response.status_code != 200:
                self.assertEqual(response.status_code, 400, response.content[:300])
                self.assertEqual(response.json()["code"], "email_unverified")
                with self.captureOnCommitCallbacks(execute=True):
                    client.post(HTML_LOGIN, {"login": username, "password": PASSWORD})
                    client.post("/admin/login/", {"username": username, "password": PASSWORD})
            return response
        return sign_in

    def api_sign_up(self, client=None, *, raw=None):
        client = client or Client()
        email, _uid = self.new_person()
        body = {"email": email, "password1": PASSWORD, "password2": PASSWORD}
        if raw:
            body["invite_token"] = raw
        response = self.post_json(client, REGISTER, body)
        self.assertEqual(response.status_code, 201, response.content[:300])
        return Attempt(client, response, email, self.password_sign_in(email))

    def html_sign_up(self):
        client = Client()
        email, _uid = self.new_person()
        with self.captureOnCommitCallbacks(execute=True):
            response = client.post(HTML_SIGNUP, {"email": email, "password1": PASSWORD, "password2": PASSWORD})
        self.assertEqual(response.status_code, 302, response.content[:300])
        return Attempt(client, response, email, self.password_sign_in(email))

    def hold_invite(self, client, provider, raw):
        """Start the sign-in as the web app does (#3655), carrying *raw* when there is one."""
        discovery = mock.Mock(status_code=200)
        discovery.json.return_value = OIDC_DISCOVERY
        # The test URLconf has no route for the OIDC callback, so its URL is given.
        with mock.patch("requests.Session.get", return_value=discovery), mock.patch(
            "allauth.socialaccount.providers.openid_connect.views."
            "OpenIDConnectOAuth2Adapter.get_callback_url",
            return_value="https://app.example.com/accounts/oidc/oidc/login/callback/",
        ):
            response = self.post_json(
                client,
                f"/api/v1/auth/providers/{provider}/login/",
                {"invite_token": raw} if raw else {},
            )
        self.assertEqual(response.status_code, 200, response.content[:300])
        self.assertIn("authorization_url", response.json())
        self.assertEqual(client.session.get(PENDING_INVITE_SESSION_KEY), raw)

    def provider_sign_in(self, provider, payload):
        def sign_in(client):
            with self.captureOnCommitCallbacks(execute=True):
                return callback(client, provider, payload)
        return sign_in

    def direct_sign_up(self, provider, *, raw=None):
        """A first sign-in with an address the provider vouches for."""
        client = Client()
        email, uid = self.new_person()
        self.gitlab_verified = True
        self.hold_invite(client, provider, raw)
        sign_in = self.provider_sign_in(provider, provider_payload(provider, email, uid, verified=True))
        response = sign_in(client)
        self.assertEqual(response["Location"], f"{FRONTEND}/?signed_up=1")
        return Attempt(client, response, email, sign_in)

    def reach_welcome(self, provider, *, raw=None, extra_verified=None):
        """A first sign-in the provider doesn't vouch for: no account, and a form to finish."""
        client = Client()
        email, uid = self.new_person()
        self.gitlab_verified = False
        self.hold_invite(client, provider, raw)
        payload = provider_payload(provider, email, uid, verified=False, extra_verified=extra_verified)
        sign_in = self.provider_sign_in(provider, payload)
        self.assertEqual(sign_in(client)["Location"], WELCOME)
        self.assertFalse(User.objects.filter(email=email).exists())
        self.assertAnonymous(client)
        return client, email, uid, sign_in

    def submit_welcome(self, client, email, uid):
        pending = client.get(WELCOME_API).json()
        response = self.post_json(client, WELCOME_API, {
            "signup_id": pending["signup_id"], "name": "Kim", "username": f"kim{uid}", "email": email,
        })
        self.assertEqual(response.status_code, 201, response.content[:300])
        return response

    def welcome_sign_up(self, provider, *, raw=None, extra_verified=None):
        client, email, uid, sign_in = self.reach_welcome(provider, raw=raw, extra_verified=extra_verified)
        response = self.submit_welcome(client, email, uid)
        return Attempt(client, response, email, sign_in)

    def invite(self, kind):
        """An emailed invite, as a raw token and a check that *email* joined."""
        sender = make_admin(f"sender{kind}{self.count}")
        if kind == "site":
            return InviteLink.generate(created_by=sender, single_use=True)[1], None
        common = {"created_by": sender, "expires_at": timezone.now() + timedelta(days=7), "single_use": True}
        # new_person() names the next address, so the invite can be sent to it.
        recipient = f"person{self.count + 1}.3647@example.com"
        if kind == "group":
            group = Group.objects.create(name=f"Team {self.count}", owner=sender)
            GroupMembership.objects.create(group=group, user=sender, role=GroupMembership.Role.ADMIN)
            _link, raw = generate_invite(
                GroupInviteLink, group=group, role=GroupInviteLink.Role.MEMBER,
                delivery=GroupInviteLink.Delivery.EMAIL, recipient_email=recipient, **common,
            )
            return raw, lambda email: GroupMembership.objects.filter(group=group, user__email=email).exists()
        board = Board.objects.create(name=f"Board {self.count}", owner=sender)
        BoardMembership.objects.create(board=board, user=sender, role=BoardMembership.Role.ADMIN)
        _link, raw = generate_invite(
            BoardInviteLink, board=board, role="member", delivery="email", recipient_email=recipient, **common,
        )
        return raw, lambda email: BoardMembership.objects.filter(board=board, user__email=email).exists()

    # -- judging ---------------------------------------------------------------

    def assertAnonymous(self, client):
        self.assertNotIn("_auth_user_id", client.session)
        for method, url in (
            ("get", ME), ("get", "/api/v1/boards/"), ("post", "/api/v1/auth/ws-ticket/"),
            ("post", "/api/v1/auth/tokens/"),
        ):
            answer = getattr(client, method)(url)
            self.assertIn(answer.status_code, (401, 403), f"{method} {url}: {answer.content[:200]}")

    def assertNoAccess(self, attempt):
        """The account exists, and nothing this install holds or answered lets anybody in as it."""
        user = User.objects.get(email__iexact=attempt.email)
        self.assertFalse(account_email_is_confirmed(user))
        self.assertAnonymous(attempt.client)
        self.assertNotIn(b'"key"', attempt.response.content)
        self.assertFalse(Token.objects.filter(user=user).exists())
        self.assertFalse(PersonalAccessToken.objects.filter(user=user).exists())
        owners = {session.get_decoded().get("_auth_user_id") for session in Session.objects.all()}
        self.assertNotIn(str(user.pk), owners)

    def assertAccess(self, client, email):
        answer = client.get(ME)
        self.assertEqual(answer.status_code, 200, answer.content[:300])
        self.assertEqual(answer.json()["email"].lower(), email.lower())

    def follow_link(self, email):
        """Open the confirmation link mailed to *email*, from another browser."""
        bodies = [message.body for message in mail.outbox if message.to == [email]]
        keys = [found.group(1) for body in bodies if (found := re.search(r"/confirm-email/([^/\s]+)", body))]
        self.assertTrue(keys, f"no confirmation link was mailed to the new account: {len(bodies)} messages")
        answer = self.post_json(Client(), VERIFY, {"key": unquote(keys[-1])})
        self.assertEqual(answer.status_code, 200, answer.content[:300])

    def assertConfirmedByLinkOnly(self, attempt):
        """No access now or at a later sign-in; access after the mailed link."""
        self.assertNoAccess(attempt)
        later = Client()
        refused = attempt.sign_in(later)
        self.assertNoAccess(attempt._replace(client=later, response=refused))
        if refused.status_code == 302:
            self.assertEqual(refused["Location"], REFUSED)
        if attempt.joined:
            self.assertFalse(attempt.joined(attempt.email), "joined before the address was confirmed")

        self.follow_link(attempt.email)
        # Following the link signs nobody in, here or in the first browser.
        self.assertAnonymous(attempt.client)
        self.assertAnonymous(later)
        if attempt.joined:
            self.assertTrue(attempt.joined(attempt.email))
        accepted = attempt.sign_in(later)
        self.assertAccess(later, attempt.email)
        if accepted.status_code == 200:
            answer = Client().get(ME, HTTP_AUTHORIZATION=f"Token {accepted.json()['key']}")
            self.assertEqual(answer.status_code, 200)


class EverySignUpPathTests(SignUpPathTestCase):
    def invited(self, sign_up, kind):
        """*sign_up* with an invite of *kind*, where only an invite admits a new account."""
        def run():
            self.configure(mode=Mode.INVITE_ONLY)
            raw, joined = self.invite(kind)
            return sign_up(raw=raw)._replace(joined=joined)
        return run

    def provider_paths(self, sign_up):
        paths = {}
        for provider in PROVIDER_IDS:
            def run(*, raw=None, _provider=provider):
                return sign_up(_provider, raw=raw)
            paths[provider] = run
            for kind in INVITE_KINDS:
                paths[f"{provider}, {kind} invite"] = self.invited(run, kind)
        return paths

    def walk(self, paths, judge):
        for name, run in paths.items():
            with self.subTest(path=name):
                self.configure()
                judge(run())

    def test_a_password_sign_up_waits_for_the_link(self):
        self.walk({
            "API": self.api_sign_up,
            "server page": self.html_sign_up,
            **{f"API, {kind} invite": self.invited(self.api_sign_up, kind) for kind in INVITE_KINDS},
        }, self.assertConfirmedByLinkOnly)

    def test_a_provider_sign_up_through_welcome_waits_for_the_link(self):
        self.walk(self.provider_paths(self.welcome_sign_up), self.assertConfirmedByLinkOnly)

    def test_another_address_the_provider_verified_does_not_stand_in(self):
        """GitHub vouches for a second address, not for the one the account gets."""
        self.assertConfirmedByLinkOnly(
            self.welcome_sign_up("github", extra_verified="second.3647@example.com")
        )

    def test_a_provider_sign_up_with_a_verified_address_gets_in(self):
        def judge(attempt):
            self.assertAccess(attempt.client, attempt.email)
            user = User.objects.get(email=attempt.email)
            self.assertTrue(account_email_is_confirmed(user))
            self.assertFalse(Token.objects.filter(user=user).exists())
            if attempt.joined:
                self.assertTrue(attempt.joined(attempt.email))
            later = Client()
            attempt.sign_in(later)
            self.assertAccess(later, attempt.email)
            self.assertFalse([m for m in mail.outbox if "/confirm-email/" in m.body])

        self.walk(self.provider_paths(self.direct_sign_up), judge)

    def test_a_provider_that_later_verifies_the_address_confirms_it(self):
        for provider in PROVIDER_IDS:
            with self.subTest(provider=provider):
                attempt = self.welcome_sign_up(provider)
                self.assertNoAccess(attempt)
                uid = SocialAccount.objects.get(user__email=attempt.email).uid
                self.gitlab_verified = True
                later = Client()
                self.provider_sign_in(
                    provider, provider_payload(provider, attempt.email, uid, verified=True)
                )(later)
                self.assertAccess(later, attempt.email)


class CreatedForSomeoneTests(SignUpPathTestCase):
    """Accounts made by an administrator or a command: nobody has proven their address."""

    def added_in_django_admin(self, **changes):
        email, uid = self.new_person()
        operator = User.objects.create_superuser(username=f"root{uid}", email=f"root{uid}@example.com", password="p")
        admin = Client()
        admin.force_login(operator)
        response = admin.post("/admin/accounts/user/add/", {
            "username": f"added{uid}", "password1": PASSWORD, "password2": PASSWORD, "usable_password": "true",
        })
        self.assertEqual(response.status_code, 302, response.content[:300])
        user = User.objects.get(username=f"added{uid}")
        if changes.get("email", True):
            # The add form has no address; the change form, which the admin is sent to next, does.
            user.email = email
            user.save()
        return Attempt(Client(), response, email, self.password_sign_in(email)), user

    def added_in_site_admin(self, *, force_password_reset):
        """Site admin → Users: the one creation route that takes the address and the password together."""
        email, uid = self.new_person()
        admin = Client()
        admin.force_login(make_admin(f"siteadmin{uid}"))
        response = self.post_json(admin, "/api/v1/admin/users/", {
            "username": f"made{uid}", "email": email, "password": PASSWORD,
            "force_password_reset": force_password_reset,
        })
        self.assertEqual(response.status_code, 201, response.content[:300])
        return Attempt(Client(), response, email, self.password_sign_in(email))

    def created_by_createsuperuser(self):
        email, uid = self.new_person()
        with mock.patch.dict(os.environ, {"DJANGO_SUPERUSER_PASSWORD": PASSWORD}):
            call_command(
                "createsuperuser", username=f"super{uid}", email=email, interactive=False, stdout=StringIO()
            )
        return User.objects.get(username=f"super{uid}"), email

    def created_by_ensure_site_admin(self):
        email, uid = self.new_person()
        User.objects.filter(is_site_admin=True).update(is_site_admin=False)
        environment = {"DJANGO_SUPERUSER_USERNAME": f"first{uid}", "DJANGO_SUPERUSER_EMAIL": email}
        with TemporaryDirectory() as directory:
            path = Path(directory) / "password"
            with mock.patch.dict(os.environ, environment), mock.patch(
                "accounts.management.commands.ensure_site_admin._PASSWORD_FILE", str(path)
            ):
                call_command("ensure_site_admin", stdout=StringIO())
            generated = path.read_text().strip()
        user = User.objects.get(username=f"first{uid}")
        self.assertTrue(user.check_password(generated))
        user.set_password(PASSWORD)
        user.save()
        return user, email

    def api_attempt(self, user, email):
        """Sign in as staff through the API only: the Django admin's own page admits staff."""
        def sign_in(client):
            return self.post_json(client, API_LOGIN, {"username": user.username, "password": PASSWORD})

        client = Client()
        return Attempt(client, sign_in(client), email, sign_in)

    def test_an_account_added_in_the_django_admin_waits_for_the_link(self):
        attempt, _user = self.added_in_django_admin()
        # Its first refused sign-in is what mails the link.
        self.assertConfirmedByLinkOnly(attempt)

    def test_an_account_a_site_admin_added_waits_for_the_link(self):
        for forced in (True, False):
            with self.subTest(force_password_reset=forced):
                self.assertConfirmedByLinkOnly(self.added_in_site_admin(force_password_reset=forced))

    def test_an_account_added_without_an_address_is_refused(self):
        _attempt, user = self.added_in_django_admin(email=False)
        client = Client()
        response = self.post_json(client, API_LOGIN, {"username": user.username, "password": PASSWORD})
        self.assertEqual(response.status_code, 400)
        self.assertAnonymous(client)
        self.assertFalse(Token.objects.filter(user=user).exists())
        self.assertEqual(mail.outbox, [])

    def test_an_account_a_command_created_waits_for_the_link_or_the_operator(self):
        for name, create in (
            ("createsuperuser", self.created_by_createsuperuser),
            ("ensure_site_admin", self.created_by_ensure_site_admin),
        ):
            with self.subTest(command=name, confirmed_by="link"):
                self.assertConfirmedByLinkOnly(self.api_attempt(*create()))
            with self.subTest(command=name, confirmed_by="confirm_account_email"):
                user, email = create()
                attempt = self.api_attempt(user, email)
                self.assertNoAccess(attempt)
                call_command("confirm_account_email", user.username, stdout=StringIO())
                attempt.sign_in(attempt.client)
                self.assertAccess(attempt.client, email)

    def test_the_django_admin_page_admits_staff_and_nobody_else(self):
        """The documented exception: the first admin's way in when no mail can be sent."""
        user, email = self.created_by_createsuperuser()
        client = Client()
        client.post("/admin/login/", {"username": user.username, "password": PASSWORD})
        self.assertAccess(client, email)
        self.assertFalse(Token.objects.filter(user=user).exists())
        User.objects.filter(pk=user.pk).update(is_staff=False, is_superuser=False)
        client = Client()
        client.post("/admin/login/", {"username": user.username, "password": PASSWORD})
        self.assertAnonymous(client)


class ToggleDuringSignUpTests(SignUpPathTestCase):
    """The setting changes right after a sign-up first reads it.

    The sign-up finishes under the mode it started with: turning the setting
    off part-way hands out nothing, and turning it on applies from the next
    sign-in. ``test_email_confirmation_mode_3647.py`` covers the API's answers.
    """

    def run_while_changing(self, sign_up, *, start):
        self.configure(required=start)
        read = email_confirmation.stored_email_verification
        reads = []

        def read_then_change():
            mode = read()
            if not reads:
                SiteSetting.objects.update(require_email_confirmation=not start)
            reads.append(mode)
            return mode

        with mock.patch.object(email_confirmation, "stored_email_verification", read_then_change):
            attempt = sign_up()
        self.assertEqual(SiteSetting.objects.get().require_email_confirmation, not start)
        self.assertEqual(len(reads), 1, "one request must read the setting once")
        return attempt

    def paths(self):
        def welcome():
            # The Welcome page's own GET reads the setting too, so change it during the submit.
            with mock.patch.object(email_confirmation, "stored_email_verification", self.unchanged):
                client, email, uid, sign_in = self.reach_welcome("google")
                signup_id = client.get(WELCOME_API).json()["signup_id"]
            response = self.post_json(client, WELCOME_API, {
                "signup_id": signup_id, "name": "Kim", "username": f"kim{uid}", "email": email,
            })
            self.assertEqual(response.status_code, 201, response.content[:300])
            return Attempt(client, response, email, sign_in)

        return {"API": self.api_sign_up, "server page": self.html_sign_up, "Welcome": welcome}

    def setUp(self):
        super().setUp()
        self.unchanged = email_confirmation.stored_email_verification

    def test_turned_off_part_way_hands_out_nothing(self):
        for name, sign_up in self.paths().items():
            with self.subTest(path=name):
                self.assertNoAccess(self.run_while_changing(sign_up, start=True))

    def test_turned_on_part_way_applies_from_the_next_sign_in(self):
        for name, sign_up in self.paths().items():
            with self.subTest(path=name):
                attempt = self.run_while_changing(sign_up, start=False)
                self.assertAccess(attempt.client, attempt.email)
                self.assertFalse(EmailAddress.objects.get(email=attempt.email).verified)
                later = Client()
                attempt.sign_in(later)
                self.assertAnonymous(later)

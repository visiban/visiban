"""Confirming an account email without a link: a returning provider sign-in and the command (#3647)."""
import json
from datetime import timedelta
from io import StringIO
from unittest import mock

import requests
from allauth.account.models import EmailAddress
from allauth.account.signals import email_confirmed
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers import registry
from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider
from django.core import mail
from django.core.cache import cache
from django.core.management import CommandError, call_command
from django.http import Http404
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from accounts.adapter import SocialRegistrationAdapter
from accounts.models import AdminActionLog, SiteSetting, User
from accounts.sign_in_confirmation import account_email_is_confirmed, confirm_account_email
from accounts.tests.social_signup_helpers import FRONTEND, PROVIDERS, callback, make_admin
from boards.tests.invite_fixtures import generate_invite
from groups.models import Group, GroupInviteLink, GroupMembership
from visiban.invite_recipient import address_matches

EMAIL = "kim3647@example.com"
OTHER = "other3647@example.com"
UID = "3647"
TOKEN = "not-a-real-token"
REFUSED = f"{FRONTEND}?auth_error=email_unverified"


def payload(provider, email=EMAIL, verified=True):
    if provider == "google":
        return {"sub": UID, "name": "Kim", "email": email, "email_verified": verified}
    if provider == "github":
        return {
            "id": UID, "login": "kim3647", "name": "Kim", "email": email,
            "emails": [{"email": email, "primary": True, "verified": verified}],
        }
    if provider == "gitlab":
        return {"id": UID, "username": "kim3647", "email": email, "name": "Kim"}
    return {"userinfo": {
        "sub": UID, "preferred_username": "kim3647", "email": email, "email_verified": verified,
    }}


@override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION="mandatory",
    NOTIFICATION_EMAIL_ASYNC=False,
)
class ConfirmTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="kim3647", email=EMAIL, password="p")

    def assertConfirmed(self, expected=True):
        self.assertIs(account_email_is_confirmed(User.objects.get(pk=self.user.pk)), expected)

    def reserve_group_invite(self):
        """An emailed invite the account redeemed at sign-up, waiting for its address."""
        sender = make_admin("sender3647")
        group = Group.objects.create(name="Platform", owner=sender)
        GroupMembership.objects.create(group=group, user=sender, role=GroupMembership.Role.ADMIN)
        link, _raw = generate_invite(
            GroupInviteLink,
            group=group, created_by=sender, role=GroupInviteLink.Role.MEMBER,
            expires_at=timezone.now() + timedelta(days=7), single_use=True,
            delivery=GroupInviteLink.Delivery.EMAIL, recipient_email=EMAIL,
        )
        self.assertTrue(address_matches(link.recipient_hash, [EMAIL]))
        GroupInviteLink.objects.filter(pk=link.pk).update(reserved_for=self.user)
        return group


class ProviderTests(ConfirmTestCase):
    def setUp(self):
        super().setUp()
        for provider in ("google", "github", "gitlab", "oidc"):
            SocialAccount.objects.create(user=self.user, provider=provider, uid=UID)
        self.userinfo = {"sub": UID, "email": EMAIL, "email_verified": True}
        self.requests = []

        def answer(session, method, url, **kwargs):
            self.requests.append(url)
            response = requests.Response()
            response.status_code = 200
            response._content = json.dumps(self.userinfo).encode()
            return response

        patcher = mock.patch.object(requests.Session, "request", autospec=True, side_effect=answer)
        patcher.start()
        self.addCleanup(patcher.stop)

    def sign_in(self, provider, body, **params):
        client = Client()
        with mock.patch.dict(registry.provider_map, {OpenIDConnectProvider.id: OpenIDConnectProvider}):
            response = callback(client, provider, body, **params)
        return client, response

    def assertSignedIn(self, client):
        self.assertEqual(client.session.get("_auth_user_id"), str(self.user.pk))
        self.assertEqual(mail.outbox, [])

    def assertRefused(self, client, response):
        self.assertEqual(response["Location"], REFUSED)
        self.assertNotIn("_auth_user_id", client.session)
        self.assertConfirmed(False)

    def test_a_verified_matching_address_confirms_the_account_email(self):
        for provider in ("google", "github", "oidc"):
            for email in (EMAIL, EMAIL.upper()):
                with self.subTest(provider=provider, email=email):
                    EmailAddress.objects.all().delete()
                    client, _ = self.sign_in(provider, payload(provider, email))
                    self.assertSignedIn(client)
                    self.assertConfirmed()
        self.assertEqual(self.requests, [])

    def test_an_unconfirmed_row_is_the_one_confirmed(self):
        row = EmailAddress.objects.create(user=self.user, email=EMAIL, primary=True)
        self.sign_in("google", payload("google"))
        row.refresh_from_db()
        self.assertTrue(row.verified)
        self.assertEqual(EmailAddress.objects.count(), 1)

    def test_gitlab_is_confirmed_by_its_userinfo(self):
        client, _ = self.sign_in("gitlab", payload("gitlab"), token=TOKEN)
        self.assertSignedIn(client)
        self.assertConfirmed()
        self.assertEqual(len(self.requests), 1)
        # Confirmed now, so the next sign-in asks GitLab nothing.
        self.sign_in("gitlab", payload("gitlab"), token=TOKEN)
        self.assertEqual(len(self.requests), 1)

    def test_gitlab_without_a_matching_verified_claim_is_refused(self):
        for change in ({"email_verified": False}, {"email": OTHER}, {"sub": "1"}, {"email_verified": None}):
            with self.subTest(change=change):
                cache.clear()
                claims = {"sub": UID, "email": EMAIL, "email_verified": True, **change}
                self.userinfo = claims
                self.assertRefused(*self.sign_in("gitlab", payload("gitlab"), token=TOKEN))

    def test_gitlab_is_not_asked_without_a_token_or_a_matching_address(self):
        self.assertRefused(*self.sign_in("gitlab", payload("gitlab")))
        self.assertRefused(*self.sign_in("gitlab", payload("gitlab", OTHER), token=TOKEN))
        self.assertEqual(self.requests, [])

    def test_an_unverified_or_different_address_is_refused(self):
        for provider in ("google", "github", "oidc"):
            for email, verified in ((EMAIL, False), (OTHER, True), (None, True)):
                with self.subTest(provider=provider, email=email, verified=verified):
                    body = payload(provider, email, verified)
                    if email is None and provider == "github":
                        body["emails"] = []
                    self.assertRefused(*self.sign_in(provider, body))

    def test_a_blank_account_email_is_refused(self):
        User.objects.filter(pk=self.user.pk).update(email="")
        self.assertRefused(*self.sign_in("google", payload("google")))

    def test_an_address_confirmed_on_another_account_is_refused(self):
        other = User.objects.create_user(username="lee3647", email=OTHER, password="p")
        EmailAddress.objects.create(user=other, email=EMAIL, verified=True)
        self.assertRefused(*self.sign_in("google", payload("google")))

    def test_an_inactive_account_is_not_confirmed(self):
        User.objects.filter(pk=self.user.pk).update(is_active=False)
        client, _ = self.sign_in("google", payload("google"))
        self.assertNotIn("_auth_user_id", client.session)
        self.assertConfirmed(False)

    def test_nothing_is_written_when_confirmation_is_not_required(self):
        with override_settings(ACCOUNT_EMAIL_VERIFICATION="optional"):
            client, _ = self.sign_in("google", payload("google"))
        self.assertSignedIn(client)
        self.assertFalse(EmailAddress.objects.exists())

    def test_only_a_sign_in_with_a_linked_identity_counts(self):
        adapter = SocialRegistrationAdapter()
        verified = mock.Mock(email=EMAIL, verified=True)
        stored = SocialAccount.objects.get(provider="google")
        unsaved = SocialAccount(user=self.user, provider="google", uid=UID)
        someone = User.objects.create_user(username="lee3647", email=OTHER, password="p")
        elsewhere = SocialAccount.objects.create(user=someone, provider="google", uid="1")
        for name, user, account, addresses in (
            ("matched by email only", self.user, unsaved, [verified]),
            ("another account's identity", self.user, elsewhere, [verified]),
            ("no account", None, stored, [verified]),
            ("no addresses", self.user, stored, None),
        ):
            with self.subTest(name), mock.patch(
                "accounts.sign_in_confirmation.confirm_account_email"
            ) as confirm:
                adapter._confirm_account_email(
                    None, mock.Mock(user=user, account=account, email_addresses=addresses)
                )
                confirm.assert_not_called()
        for process in ("connect", "redirect", None):
            with self.subTest(process=process), mock.patch.object(
                SocialRegistrationAdapter, "_confirm_account_email"
            ) as confirm:
                request = mock.Mock(session={}, user=self.user)
                login = mock.Mock(
                    user=self.user, account=stored, email_addresses=[verified], is_existing=True,
                    state={"process": process},
                )
                adapter.pre_social_login(request, login)
                confirm.assert_not_called()

    def test_a_reserved_invite_is_granted(self):
        group = self.reserve_group_invite()
        self.sign_in("google", payload("google"))
        self.assertTrue(GroupMembership.objects.filter(group=group, user=self.user).exists())


class HelperTests(ConfirmTestCase):
    def test_it_does_not_count_as_a_followed_link_or_change_the_setting(self):
        with mock.patch("accounts.adapter.RegistrationAdapter.confirm_email") as confirm_email:
            self.assertTrue(confirm_account_email(self.user))
        confirm_email.assert_not_called()
        self.assertFalse(
            SiteSetting.objects.filter(require_email_confirmation__isnull=False).exists()
        )

    def test_nothing_to_confirm(self):
        received = mock.Mock()
        email_confirmed.connect(received)
        self.addCleanup(email_confirmed.disconnect, received)
        blank = User.objects.create_user(username="blank3647", email="", password="p")
        moved = User.objects.get(pk=self.user.pk)
        moved.email = OTHER
        gone = User(pk=987654, email=EMAIL)
        for name, user in (
            ("blank", blank), ("another address", moved), ("deleted", gone), ("unsaved", User(email=EMAIL)),
        ):
            with self.subTest(name):
                self.assertFalse(confirm_account_email(user))
        with mock.patch("accounts.email_change.settle_confirmed_address", side_effect=Http404):
            self.assertFalse(confirm_account_email(self.user))
        received.assert_not_called()
        self.assertTrue(confirm_account_email(self.user))
        self.assertFalse(confirm_account_email(self.user))
        self.assertEqual(received.call_count, 1)

    def test_a_failure_in_the_same_transaction_undoes_the_confirmation(self):
        with self.assertRaises(RuntimeError):
            confirm_account_email(self.user, on_confirmed=mock.Mock(side_effect=RuntimeError))
        self.assertConfirmed(False)


class CommandTests(ConfirmTestCase):
    def run_command(self, username="kim3647"):
        out = StringIO()
        call_command("confirm_account_email", username, stdout=out)
        return out.getvalue()

    def test_it_confirms_and_writes_the_admin_log(self):
        output = self.run_command("KIM3647")
        self.assertNotIn(EMAIL, output)
        self.assertConfirmed()
        [row] = AdminActionLog.objects.all()
        self.assertEqual(row.action, "user.email_confirmed")
        self.assertEqual(row.source, AdminActionLog.Source.CLI)
        self.assertIsNone(row.actor_id)
        self.assertEqual(row.metadata, {"target_id": self.user.pk, "target_username": "kim3647"})
        # Again: nothing changes and nothing is logged.
        self.assertIn("already confirmed", self.run_command())
        self.assertEqual(AdminActionLog.objects.count(), 1)

    def test_a_reserved_invite_is_granted(self):
        group = self.reserve_group_invite()
        self.run_command()
        self.assertTrue(GroupMembership.objects.filter(group=group, user=self.user).exists())

    def test_refusals_write_nothing(self):
        User.objects.create_user(username="blank3647", email="", password="p")
        other = User.objects.create_user(username="lee3647", email=OTHER, password="p")
        EmailAddress.objects.create(user=other, email=EMAIL, verified=True)
        for username in ("nobody3647", "blank3647", "kim3647"):
            with self.subTest(username=username), self.assertRaises(CommandError) as raised:
                self.run_command(username)
            self.assertNotIn(EMAIL, str(raised.exception))
        self.assertConfirmed(False)
        self.assertFalse(AdminActionLog.objects.exists())

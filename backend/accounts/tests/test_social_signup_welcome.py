"""The Welcome step of a first sign-in with a provider (#1318)."""
import json
import time
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from allauth.socialaccount.providers import registry
from allauth.socialaccount.providers.openid_connect.provider import OpenIDConnectProvider
from django.core import mail
from django.core.cache import cache
from django.test import Client, RequestFactory, SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from accounts.adapter import PENDING_INVITE_SESSION_KEY, SocialRegistrationAdapter
from accounts.models import InviteLink, InviteLinkRedemption, SiteSetting, User
from accounts.social_connect import PENDING_CONNECT_SESSION_KEY
from accounts.social_signup import (
    PENDING_SOCIAL_SIGNUP_SESSION_KEY as STASH,
    clear_pending_social_signup,
    load_pending_social_signup,
)
from accounts.tests.social_signup_helpers import (
    API, FRONTEND, PROVIDERS, WELCOME, callback, gitlab_payload, set_mode, site_invite,
)
from visiban.invite_recipient import REGISTRATION_MISMATCH_DETAIL

Mode = SiteSetting.RegistrationMode
IN_USE = {"email": ["User is already registered with this e-mail address."]}
PASSWORD = "Correct-horse-battery-9"

welcome_settings = override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION="optional",
)


@welcome_settings
class WelcomeTestCase(TestCase):
    def setUp(self):
        cache.clear()
        set_mode(Mode.OPEN)
        mail.outbox.clear()
        # allauth registers a provider only when its app is installed, and the
        # OIDC one is installed only when its environment variables are set.
        registered = mock.patch.dict(registry.provider_map, {OpenIDConnectProvider.id: OpenIDConnectProvider})
        registered.start()
        self.addCleanup(registered.stop)

    def start(self, client=None, **payload):
        """Reach the Welcome step; returns its GET body."""
        client = client or self.client
        response = callback(client, "gitlab", gitlab_payload(**payload))
        self.assertRedirects(response, WELCOME, fetch_redirect_response=False)
        return client.get(API).json()

    def submit(self, pending, client=None, **overrides):
        body = {
            "signup_id": pending["signup_id"], "name": "Maya Reyes",
            "username": "maya", "email": "maya@example.com", **overrides,
        }
        with self.captureOnCommitCallbacks(execute=True):
            return (client or self.client).post(API, json.dumps(body), content_type="application/json")

    def hold_invite(self, raw, client=None):
        client = client or self.client
        session = client.session
        session[PENDING_INVITE_SESSION_KEY] = raw
        session.save()
        client.cookies["sessionid"] = session.session_key

    def assertExpired(self, response):
        self.assertEqual(response.status_code, 410, response.content)
        self.assertEqual(
            response.json(), {"code": "signup_expired", "detail": "This sign-up has expired. Start again."}
        )


class TriggerTests(WelcomeTestCase):
    ADDRESS = "new@example.com"

    def _github(self, emails, email=None):
        return {"id": 1, "login": "newbie", "name": "New Bie", "email": email, "emails": emails}

    def _google(self, **claims):
        return {"sub": "1", "name": "New Bie", **claims}

    def _oidc(self, **claims):
        return {"userinfo": {"sub": "1", "preferred_username": "newbie", **claims}}

    def cases(self):
        good = {"email": self.ADDRESS}
        primary = {"email": self.ADDRESS, "primary": True}
        return {
            "silent": [
                ("google", self._google(**good, email_verified=True)),
                ("github", self._github([{**primary, "verified": True}])),
                ("github", self._github([
                    {"email": "old@example.com", "primary": False, "verified": False},
                    {**primary, "verified": True},
                ])),
                ("oidc", self._oidc(**good, email_verified=True)),
                ("oidc", self._oidc(**good, email_verified="true")),
            ],
            "welcome": [
                ("google", self._google(**good, email_verified=False)),
                ("google", self._google(**good)),
                ("google", self._google()),
                ("github", self._github([])),
                ("github", self._github([{**primary, "verified": False}])),
                ("github", self._github([
                    {**primary, "verified": False},
                    {"email": "other@example.com", "primary": False, "verified": True},
                ])),
                ("gitlab", gitlab_payload()),
                ("gitlab", gitlab_payload(email=None)),
                ("oidc", self._oidc(**good)),
                ("oidc", self._oidc()),
                *[
                    ("oidc", self._oidc(**good, email_verified=value))
                    for value in (False, None, "false", "yes", 1)
                ],
            ],
        }

    def _run(self, provider, payload, mode, raw=None):
        client = Client()
        if raw:
            self.hold_invite(raw, client)
        response = callback(client, provider, payload)
        return client, response["Location"]

    def test_only_a_verified_address_signs_up_silently(self):
        for mode in (Mode.OPEN, Mode.INVITE_ONLY):
            set_mode(mode)
            raw = site_invite(single_use=False)[1] if mode == Mode.INVITE_ONLY else None
            for expected, cases in self.cases().items():
                for provider, payload in cases:
                    with self.subTest(mode=mode, provider=provider, payload=payload):
                        InviteLinkRedemption.objects.all().delete()  # one per address and link
                        client, location = self._run(provider, payload, mode, raw)
                        created = SocialAccount.objects.filter(provider=provider).first()
                        if expected == "silent":
                            self.assertEqual(location, f"{FRONTEND}/?signed_up=1")
                            self.assertTrue(
                                EmailAddress.objects.filter(
                                    user=created.user, email=self.ADDRESS, verified=True, primary=True
                                ).exists()
                            )
                            self.assertIn("_auth_user_id", client.session)
                            self.assertNotIn(STASH, client.session)
                            created.user.delete()
                        else:
                            self.assertEqual(location, WELCOME)
                            self.assertIsNone(created)
                            self.assertIn(STASH, client.session)
                            self.assertNotIn("_auth_user_id", client.session)

    def test_an_unrecognized_flag_on_a_secondary_address_is_saved_unverified(self):
        payload = self._github([
            {"email": self.ADDRESS, "primary": True, "verified": True},
            {"email": "second@example.com", "primary": False, "verified": 1},
        ])
        callback(self.client, "github", payload)
        self.assertTrue(EmailAddress.objects.get(email=self.ADDRESS).verified)
        self.assertFalse(EmailAddress.objects.get(email="second@example.com").verified)

    def test_mode_and_invite_refusals_come_first(self):
        set_mode(Mode.CLOSED)
        _, location = self._run("gitlab", gitlab_payload(), Mode.CLOSED)
        self.assertEqual(location, f"{FRONTEND}?auth_error=signup_closed")
        set_mode(Mode.INVITE_ONLY)
        client, location = self._run("gitlab", gitlab_payload(), Mode.INVITE_ONLY)
        self.assertEqual(location, f"{FRONTEND}?auth_error=invite_required")
        self.assertNotIn(STASH, client.session)
        _, location = self._run("gitlab", gitlab_payload(), Mode.INVITE_ONLY, raw="vbnl_unknown")
        self.assertEqual(location, f"{FRONTEND}?auth_error=invite_invalid")

    def test_a_collision_and_a_linked_identity_come_first(self):
        user = User.objects.create_user(username="holder", password="p", email="maya@example.com")
        _, location = self._run("gitlab", gitlab_payload(), Mode.OPEN)
        self.assertEqual(location, f"{FRONTEND}?auth_error=account_exists&provider=gitlab")
        SocialAccount.objects.create(user=user, provider="gitlab", uid="7", extra_data={})
        client, location = self._run("gitlab", gitlab_payload(), Mode.OPEN)
        self.assertNotIn("welcome", location)
        self.assertEqual(client.session["_auth_user_id"], str(user.pk))

    def test_a_requested_destination_is_kept_on_the_silent_path(self):
        response = callback(
            self.client, "google", self._google(email=self.ADDRESS, email_verified=True), next="/boards/3"
        )
        self.assertEqual(response["Location"], "/boards/3")


class StashTests(WelcomeTestCase):
    def test_get_returns_only_the_callers_own_claims(self):
        body = self.start()
        self.assertEqual(
            {k: v for k, v in body.items() if k != "signup_id"},
            {
                "provider": "gitlab", "name": "Maya Reyes", "username": "maya",
                "email": "maya@example.com", "email_verification": "optional",
            },
        )
        response = self.client.get(API)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertIn("csrftoken", response.cookies)

    def test_username_suggestion_is_free(self):
        User.objects.create_user(username="maya", password="p", email="taken@example.com")
        suggested = self.start()["username"]
        self.assertTrue(suggested.startswith("maya"))
        self.assertFalse(User.objects.filter(username__iexact=suggested).exists())

    def test_email_verification_setting_is_reported(self):
        for value in ("none", "mandatory"):
            with self.subTest(value=value), self.settings(ACCOUNT_EMAIL_VERIFICATION=value):
                self.assertEqual(self.start()["email_verification"], value)

    def test_no_provider_token_or_verified_flag_is_stored(self):
        from allauth.socialaccount.adapter import get_adapter
        from allauth.socialaccount.models import SocialToken

        from accounts.social_signup import stash_social_signup

        request = RequestFactory().get("/")
        request.session = {}
        login = get_adapter().get_provider(request, "gitlab").sociallogin_from_response(request, gitlab_payload())
        login.token = SocialToken(token="provider-secret", token_secret="refresh-secret")
        login.state = {"process": "login", "next": "/x", "data": {"k": "v"}}
        stash_social_signup(request, login, "maya@example.com")
        stored = request.session[STASH]
        text = json.dumps(stored)
        self.assertNotIn("provider-secret", text)
        self.assertNotIn("refresh-secret", text)
        self.assertEqual(stored["login"]["email_addresses"], [])
        self.assertEqual(stored["login"]["state"], {"process": "login"})
        self.assertEqual(stored["login"]["user"]["email"], "")

    def test_nothing_pending_is_410(self):
        self.assertExpired(self.client.get(API))
        self.assertExpired(self.submit({"signup_id": "x"}))
        self.assertEqual(self.client.delete(API).status_code, 204)

    def test_expiry(self):
        pending = self.start()
        with mock.patch("accounts.social_signup.time.time", return_value=time.time() + 601):
            self.assertExpired(self.submit(pending))
        self.assertNotIn(STASH, self.client.session)
        self.assertExpired(self.client.get(API))

    def test_wrong_signup_id_is_410_and_keeps_the_stash(self):
        pending = self.start()
        for value in ("wrong", "", None, 5, ["a"], "é"):
            with self.subTest(value=repr(value)):
                cache.clear()
                self.assertExpired(self.submit(pending, signup_id=value))
        self.assertExpired(self.client.post(API, "[1]", content_type="application/json"))
        self.assertEqual(self.submit(pending).status_code, 201)

    def test_a_newer_callback_replaces_it(self):
        first = self.start()
        second = self.start(uid=8, username="other", email="other@example.com")
        self.assertExpired(self.submit(first))
        self.assertEqual(
            self.submit(second, username="other", email="other@example.com").status_code, 201
        )
        self.assertEqual(SocialAccount.objects.get().uid, "8")

    def test_a_newer_silent_or_refused_callback_clears_it(self):
        pending = self.start()
        User.objects.create_user(username="holder", password="p", email="held@example.com")
        callback(self.client, "gitlab", gitlab_payload(uid=9, email="held@example.com"))
        self.assertExpired(self.submit(pending))

    def test_a_failed_or_canceled_callback_clears_it(self):
        pending = self.start()
        # GitLab's own callback URL with an error and no state: a real failed sign-in.
        self.client.get("/accounts/gitlab/login/callback/", {"error": "access_denied"})
        self.assertNotIn(STASH, self.client.session)
        self.assertExpired(self.submit(pending))

    def test_delete_drops_it(self):
        pending = self.start()
        self.assertEqual(self.client.delete(API).status_code, 204)
        self.assertExpired(self.submit(pending))

    def test_another_users_sign_in_or_sign_out_clears_it(self):
        other = User.objects.create_user(username="other", password=PASSWORD, email="other@example.com")
        pending = self.start()
        self.client.force_login(other)
        self.assertNotIn(STASH, self.client.session)
        self.assertExpired(self.submit(pending))

        session = self.client.session
        session[STASH] = {"signup_id": "left-behind"}
        session.save()
        self.client.post("/api/v1/auth/logout/")
        self.assertNotIn(STASH, self.client.session)

    def test_a_used_attempt_is_410_even_if_the_stash_survived(self):
        pending = self.start()
        stash = self.client.session[STASH]
        self.assertEqual(self.submit(pending).status_code, 201)
        replay = Client()
        replay.get(API)
        session = replay.session
        session[STASH] = stash
        session.save()
        replay.cookies["sessionid"] = session.session_key
        self.assertExpired(replay.get(API))
        self.assertExpired(self.submit(pending, client=replay, username="second", email="second@example.com"))
        self.assertEqual(SocialAccount.objects.count(), 1)

    def test_provider_removed_since_the_callback_is_410(self):
        pending = self.start()
        providers = {k: v for k, v in PROVIDERS.items() if k != "gitlab"}
        with self.settings(SOCIALACCOUNT_PROVIDERS=providers):
            self.assertExpired(self.submit(pending))


class StashAbsentInputTests(SimpleTestCase):
    """A stash missing any part is no stash (#1075)."""

    def _load(self, data):
        request = RequestFactory().get("/")
        request.session = {} if data is None else {STASH: data}
        return load_pending_social_signup(request), request.session

    def test_incomplete_stash_is_dropped(self):
        full = {"signup_id": "a", "expires_at": time.time() + 60, "email": "", "login": {}}
        cases = [None, "text", {}, full]
        cases += [{k: v for k, v in full.items() if k != missing} for missing in full]
        cases += [{**full, "expires_at": "soon"}, {**full, "signup_id": ""}, {**full, "login": None}]
        cases += [{**full, "login": login} for login in ("text", 5, {"account": None}, {"account": {}, "user": 3})]
        for data in cases:
            with self.subTest(data=data):
                pending, session = self._load(data)
                self.assertIsNone(pending)
                self.assertNotIn(STASH, session)

    def test_clearing_without_a_session_is_a_no_op(self):
        clear_pending_social_signup(RequestFactory().get("/"))
        clear_pending_social_signup(None)


class SubmitTests(WelcomeTestCase):
    def test_creates_the_account_and_signs_in(self):
        response = self.submit(self.start(), name="Maya R.", username="maya.r", email="maya.r@example.com")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json(), {"status": "signed_in"})
        self.assertIn("no-store", response["Cache-Control"])
        user = User.objects.get(username="maya.r")
        self.assertEqual((user.display_name, user.email), ("Maya R.", "maya.r@example.com"))
        self.assertFalse(user.has_usable_password())
        self.assertEqual(SocialAccount.objects.get(user=user).uid, "7")
        address = EmailAddress.objects.get(user=user)
        self.assertEqual((address.email, address.verified, address.primary), ("maya.r@example.com", False, True))
        self.assertEqual(self.client.session["_auth_user_id"], str(user.pk))
        self.assertNotIn(STASH, self.client.session)
        self.assertEqual([m.to for m in mail.outbox], [["maya.r@example.com"]])

    def test_no_mail_when_verification_is_off(self):
        with self.settings(ACCOUNT_EMAIL_VERIFICATION="none"):
            response = self.submit(self.start())
        self.assertEqual(response.json(), {"status": "signed_in"})
        self.assertEqual(mail.outbox, [])

    def test_mandatory_creates_the_account_but_signs_nobody_in(self):
        with self.settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            response = self.submit(self.start())
            self.assertEqual(response.status_code, 201)
            self.assertEqual(response.json(), {"status": "verify_email"})
            self.assertNotIn("_auth_user_id", self.client.session)
            self.assertNotIn(STASH, self.client.session)
            self.assertTrue(User.objects.filter(username="maya").exists())
            self.assertEqual(len(mail.outbox), 1)
            # Coming back before confirming goes to the SPA, not a blank page.
            back = callback(self.client, "gitlab", gitlab_payload())
            self.assertEqual(back["Location"], f"{FRONTEND}?auth_error=email_unverified")
            self.assertNotIn("_auth_user_id", self.client.session)

    def test_a_mail_failure_still_answers_201(self):
        for value, result in (("optional", "signed_in"), ("mandatory", "verify_email")):
            with self.subTest(value=value), self.settings(ACCOUNT_EMAIL_VERIFICATION=value):
                cache.clear()
                client = Client()
                payload = {"uid": 100 if value == "optional" else 101, "username": value,
                           "email": f"{value}@example.com"}
                pending = self.start(client, **payload)
                with mock.patch(
                    "django.core.mail.message.EmailMessage.send", side_effect=OSError("smtp down")
                ) as send, self.assertLogs("accounts.adapter", "WARNING"):
                    response = self.submit(
                        pending, client, username=value, email=payload["email"]
                    )
                self.assertTrue(send.called)
                self.assertEqual((response.status_code, response.json()), (201, {"status": result}))

    def test_the_typed_address_is_stored_lowercase(self):
        response = self.submit(self.start(), email="Maya.Reyes@Example.COM")
        self.assertEqual(response.status_code, 201, response.content)
        user = User.objects.get(username="maya")
        self.assertEqual(user.email, "maya.reyes@example.com")
        self.assertEqual(
            list(EmailAddress.objects.filter(user=user).values_list("email", "verified")),
            [("maya.reyes@example.com", False)],
        )

    def test_submitted_provider_fields_are_ignored(self):
        response = self.submit(
            self.start(), provider="google", uid="1", verified=True, email_verified=True,
            token="t", is_site_admin=True,
        )
        self.assertEqual(response.status_code, 201)
        account = SocialAccount.objects.get()
        self.assertEqual((account.provider, account.uid), ("gitlab", "7"))
        self.assertFalse(EmailAddress.objects.get(user=account.user).verified)
        self.assertFalse(account.user.is_site_admin)

    def test_field_errors_keep_the_attempt(self):
        pending = self.start()
        User.objects.create_user(username="taken", password="p", email="t@example.com")
        for field, value in (
            ("name", ""), ("name", "x" * 151), ("username", ""), ("username", "a b"),
            ("username", "TAKEN"), ("username", "t@example.com"), ("email", ""), ("email", "nope"),
        ):
            with self.subTest(field=field, value=value):
                cache.clear()
                response = self.submit(pending, **{field: value})
                self.assertEqual(response.status_code, 400)
                self.assertEqual(list(response.json()), [field])
        self.assertEqual(self.submit(pending).status_code, 201)

    def test_missing_fields_are_all_reported(self):
        pending = self.start()
        response = self.client.post(
            API, json.dumps({"signup_id": pending["signup_id"]}), content_type="application/json"
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(set(response.json()), {"name", "username", "email"})

    def test_writes_need_a_csrf_token(self):
        client = Client(enforce_csrf_checks=True)
        callback(client, "gitlab", gitlab_payload())
        got = client.get(API)
        body = json.dumps({
            "signup_id": got.json()["signup_id"], "name": "M", "username": "maya", "email": "maya@example.com",
        })
        self.assertEqual(client.post(API, body, content_type="application/json").status_code, 403)
        self.assertEqual(client.delete(API).status_code, 403)
        self.assertFalse(User.objects.filter(username="maya").exists())
        response = client.post(
            API, body, content_type="application/json", headers={"x-csrftoken": got.cookies["csrftoken"].value}
        )
        self.assertEqual(response.status_code, 201)

    def test_submit_shares_the_registration_throttle(self):
        from accounts.views import RegisterAnonThrottle, SocialSignupView

        view = SocialSignupView()
        for method, shared in (("POST", True), ("GET", False), ("DELETE", False)):
            view.request = RequestFactory().generic(method, API)
            kinds = [type(t) for t in view.get_throttles()]
            self.assertEqual(kinds == [RegisterAnonThrottle], shared, method)


class ModeAndInviteTests(WelcomeTestCase):
    def test_closed_since_the_callback(self):
        pending = self.start()
        set_mode(Mode.CLOSED)
        response = self.submit(pending)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json(), {"code": "signup_closed", "detail": "Registration is closed."})
        self.assertFalse(User.objects.filter(username="maya").exists())
        self.assertNotIn(STASH, self.client.session)

    def test_invite_dead_since_the_callback(self):
        link, raw = site_invite()
        set_mode(Mode.INVITE_ONLY)
        past = timezone.now() - timezone.timedelta(days=1)
        for change, code in (
            ({"revoked_at": past}, "invite_invalid"),
            ({"used_at": past}, "invite_invalid"),
            ({"expires_at": past}, "invite_expired"),
        ):
            with self.subTest(change=change):
                cache.clear()
                InviteLink.objects.filter(pk=link.pk).update(revoked_at=None, used_at=None, expires_at=None)
                client = Client()
                self.hold_invite(raw, client)
                pending = self.start(client)
                InviteLink.objects.filter(pk=link.pk).update(**change)
                response = self.submit(pending, client)
                self.assertEqual((response.status_code, response.json()["code"]), (403, code))
                self.assertFalse(User.objects.filter(username="maya").exists())
                self.assertExpired(client.get(API))

    def test_switched_to_invite_only_since_the_callback(self):
        pending = self.start()
        set_mode(Mode.INVITE_ONLY)
        response = self.submit(pending)
        self.assertEqual((response.status_code, response.json()["code"]), (403, "invite_required"))

    def test_invite_is_redeemed_once_with_the_account(self):
        link, raw = site_invite()
        set_mode(Mode.INVITE_ONLY)
        self.hold_invite(raw)
        self.assertEqual(self.submit(self.start()).status_code, 201)
        link.refresh_from_db()
        self.assertIsNotNone(link.used_at)
        self.assertEqual(link.use_count, 1)
        self.assertNotIn(PENDING_INVITE_SESSION_KEY, self.client.session)

    def test_loser_of_a_double_submit_refused_by_the_spent_invite_gets_410(self):
        _, raw = site_invite()
        set_mode(Mode.INVITE_ONLY)
        self.hold_invite(raw)
        pending = self.start()
        session_key = self.client.cookies["sessionid"].value

        def browser(**kwargs):
            client = Client(**kwargs)
            client.cookies["sessionid"] = session_key
            return client

        real = SocialRegistrationAdapter.require_signup_open
        winner = []

        def after_the_winner(request):
            # The loser has read the stash; the winner now runs start to finish.
            if not winner:
                winner.append(None)
                winner[0] = self.submit(pending, browser())
            return real(request)

        loser = browser(raise_request_exception=False)
        with mock.patch.object(SocialRegistrationAdapter, "require_signup_open", staticmethod(after_the_winner)):
            response = self.submit(pending, loser, username="two", email="two@example.com")
        self.assertEqual(winner[0].status_code, 201, winner[0].content)
        self.assertExpired(response)
        self.assertEqual(SocialAccount.objects.count(), 1)

    def test_bound_invite_with_another_address_can_be_corrected(self):
        from visiban.invite_recipient import hash_recipient

        link, raw = site_invite()
        InviteLink.objects.filter(pk=link.pk).update(recipient_hash=hash_recipient("maya@example.com"))
        set_mode(Mode.INVITE_ONLY)
        self.hold_invite(raw)
        pending = self.start()
        response = self.submit(pending, email="someone@example.com")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json(), {"email": [REGISTRATION_MISMATCH_DETAIL], "code": "invite_recipient_mismatch"}
        )
        link.refresh_from_db()
        self.assertIsNone(link.used_at)
        self.assertEqual(self.submit(pending).status_code, 201)


class AddressInUseTests(WelcomeTestCase):
    def rest(self, email):
        cache.clear()
        with self.captureOnCommitCallbacks(execute=True):
            return Client().post("/api/v1/auth/registration/", {
                "email": email, "password1": PASSWORD, "password2": PASSWORD,
            })

    def holders(self):
        active = User.objects.create_user(username="holder", password="p", email="held@example.com")
        inactive = User.objects.create_user(username="gone", password="p", email="other-gone@example.com")
        EmailAddress.objects.create(user=inactive, email="gone@example.com", verified=True)
        User.objects.filter(pk=inactive.pk).update(is_active=False)
        return active, inactive

    def test_optional_answers_like_rest_and_offers_to_connect(self):
        active, _ = self.holders()
        for email, connect in (("held@example.com", True), ("gone@example.com", False)):
            with self.subTest(email=email):
                cache.clear()
                # A fresh browser each time: a session cookie left by the other
                # case would hide a difference between the two answers.
                client = Client()
                pending = self.start(client)
                response = self.submit(pending, client, email=email)
                self.assertEqual((response.status_code, response.json()), (400, IN_USE))
                self.assertIn("sessionid", response.cookies)
                rest = self.rest(email)
                self.assertEqual((rest.status_code, rest.json()), (400, IN_USE))
                stash = client.session.get(PENDING_CONNECT_SESSION_KEY)
                self.assertEqual(stash is not None, connect)
                if connect:
                    self.assertEqual(
                        (stash["provider"], stash["uid"], stash["identity"], stash["user_ids"]),
                        ("gitlab", "7", "maya", [active.pk]),
                    )
        self.assertEqual(SocialAccount.objects.count(), 0)
        self.assertEqual(mail.outbox, [])
        # Another address still works.
        self.assertEqual(self.submit(pending, client).status_code, 201)

    def test_an_inactive_match_drops_an_earlier_connect_offer(self):
        self.holders()
        pending = self.start()
        self.assertEqual(self.submit(pending, email="held@example.com").status_code, 400)
        self.assertIn(PENDING_CONNECT_SESSION_KEY, self.client.session)
        self.assertEqual(self.submit(pending, email="gone@example.com").status_code, 400)
        self.assertNotIn(PENDING_CONNECT_SESSION_KEY, self.client.session)

    def test_the_connect_offer_always_names_the_provider_account(self):
        self.holders()
        for payload, name in (
            ({"id": 7, "username": None, "email": None, "name": "Maya Reyes"}, "Maya Reyes"),
            ({"id": 7, "username": None, "email": None, "name": None}, "7"),
        ):
            with self.subTest(name=name):
                cache.clear()
                callback(self.client, "gitlab", payload)
                pending = self.client.get(API).json()
                self.submit(pending, email="held@example.com")
                self.assertEqual(self.client.session[PENDING_CONNECT_SESSION_KEY]["identity"], name)

    def test_mandatory_answers_like_a_new_account(self):
        self.holders()
        link, raw = site_invite()
        set_mode(Mode.INVITE_ONLY)
        with self.settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            users = User.objects.count()
            for number, email in enumerate(("held@example.com", "gone@example.com")):
                with self.subTest(email=email):
                    cache.clear()
                    mail.outbox.clear()
                    client = Client()
                    self.hold_invite(raw, client)
                    pending = self.start(client, uid=50 + number)
                    response = self.submit(pending, client, email=email)
                    self.assertEqual((response.status_code, response.json()), (201, {"status": "verify_email"}))
                    self.assertEqual([m.to for m in mail.outbox], [[email]])
                    self.assertNotIn("confirm-email", mail.outbox[0].body)
                    self.assertNotIn(PENDING_CONNECT_SESSION_KEY, client.session)
                    self.assertNotIn("_auth_user_id", client.session)
                    self.assertEqual(client.session[PENDING_INVITE_SESSION_KEY], raw)
                    self.assertExpired(client.get(API))
            self.assertEqual(User.objects.count(), users)
            self.assertEqual(SocialAccount.objects.count(), 0)
            link.refresh_from_db()
            self.assertIsNone(link.used_at)

    def test_mandatory_mail_failure_does_not_tell_the_two_apart(self):
        self.holders()
        with self.settings(ACCOUNT_EMAIL_VERIFICATION="mandatory"):
            pending = self.start()
            with mock.patch("django.core.mail.message.EmailMessage.send", side_effect=OSError("down")):
                response = self.submit(pending, email="held@example.com")
        self.assertEqual((response.status_code, response.json()), (201, {"status": "verify_email"}))

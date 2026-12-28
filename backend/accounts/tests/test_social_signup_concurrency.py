"""Parallel Welcome submits create one account per identity, and per username (#1318)."""
import json
import threading
from unittest import mock

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.core.cache import cache
from django.db import connection
from django.db import connections as _conns
from django.test import Client, TransactionTestCase

from accounts.adapter import PENDING_INVITE_SESSION_KEY, SocialRegistrationAdapter
from accounts.models import SiteSetting, User
from accounts.tests.social_signup_helpers import API, callback, gitlab_payload, set_mode, site_invite
from accounts.tests.test_social_signup_welcome import welcome_settings


@welcome_settings
class ConcurrentWelcomeSubmitTests(TransactionTestCase):
    def setUp(self):
        if connection.vendor == "sqlite":
            self.skipTest("SQLite serializes writers; this test requires PostgreSQL.")
        cache.clear()
        self.addCleanup(set_mode, SiteSetting.RegistrationMode.OPEN)
        self.link, raw = site_invite(single_use=False)
        set_mode(SiteSetting.RegistrationMode.INVITE_ONLY)
        self.raw = raw

    def start(self, **payload):
        client = Client()
        session = client.session
        session[PENDING_INVITE_SESSION_KEY] = self.raw
        session.save()
        client.cookies["sessionid"] = session.session_key
        callback(client, "gitlab", gitlab_payload(**payload))
        return client, client.get(API).json()["signup_id"]

    def race(self, submissions):
        """Submit (session key, body) pairs so that both pass every check first."""
        real = SocialRegistrationAdapter.create_account
        barrier = threading.Barrier(len(submissions), timeout=20)
        responses = [None] * len(submissions)

        # Patched once around the race: mock.patch is process-wide.
        def together(adapter, *args, **kwargs):
            barrier.wait()
            return real(adapter, *args, **kwargs)

        def submit(index, key, body):
            try:
                client = Client(raise_request_exception=False)
                client.cookies["sessionid"] = key
                responses[index] = client.post(API, json.dumps(body), content_type="application/json")
            finally:
                _conns.close_all()

        threads = [
            threading.Thread(target=submit, args=(i, key, body)) for i, (key, body) in enumerate(submissions)
        ]
        with mock.patch.object(SocialRegistrationAdapter, "create_account", together):
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        return responses

    @staticmethod
    def body(signup_id, username, email):
        return {"signup_id": signup_id, "name": "Maya", "username": username, "email": email}

    def test_double_submit_creates_one_account(self):
        for uid, second in ((1, ("first1", "first1@example.com")), (2, ("edited2", "edited2@example.com"))):
            with self.subTest(second=second):
                client, signup_id = self.start(uid=uid, email=None)
                key = client.cookies["sessionid"].value
                first = (f"first{uid}", f"first{uid}@example.com")
                before = User.objects.count()
                responses = self.race([
                    (key, self.body(signup_id, *first)), (key, self.body(signup_id, *second)),
                ])
                by_status = {r.status_code: r for r in responses}
                self.assertEqual(sorted(by_status), [201, 410], [r.content for r in responses])
                self.assertEqual(by_status[410].json()["code"], "signup_expired")
                # The loser must not touch the session the winner replaced.
                self.assertNotIn("sessionid", by_status[410].cookies)
                self.assertEqual(User.objects.count(), before + 1)
                account = SocialAccount.objects.get(uid=str(uid))
                self.assertEqual(EmailAddress.objects.filter(user=account.user).count(), 1)
                self.link.refresh_from_db()
                self.assertEqual(self.link.use_count, uid)

    def test_two_identities_racing_for_one_username(self):
        a, a_id = self.start(uid=11, email=None)
        b, b_id = self.start(uid=12, email=None)
        responses = self.race([
            (a.cookies["sessionid"].value, self.body(a_id, "wanted", "a@example.com")),
            (b.cookies["sessionid"].value, self.body(b_id, "wanted", "b@example.com")),
        ])
        self.assertEqual(sorted(r.status_code for r in responses), [201, 400], [r.content for r in responses])
        loser = next(i for i, r in enumerate(responses) if r.status_code == 400)
        self.assertEqual(responses[loser].json(), {"username": ["That username is already taken."]})
        self.assertEqual(User.objects.filter(username="wanted").count(), 1)
        self.assertEqual(SocialAccount.objects.count(), 1)

        # The loser keeps its attempt and its invite, and can pick another name.
        client, signup_id = ((a, a_id), (b, b_id))[loser]
        response = client.post(
            API, json.dumps(self.body(signup_id, "another", "c@example.com")), content_type="application/json"
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.link.refresh_from_db()
        self.assertEqual(self.link.use_count, 2)

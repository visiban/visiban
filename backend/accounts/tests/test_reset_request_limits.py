"""Per-address limits count an IPv6 /64 as one client; reset mail is capped per recipient."""

from unittest.mock import patch

from allauth.account.models import EmailAddress
from django.contrib.auth.models import AnonymousUser
from django.core import mail
from django.core.cache import cache
from django.test import RequestFactory, SimpleTestCase, TestCase
from django.urls import get_resolver
from rest_framework.throttling import AnonRateThrottle, SimpleRateThrottle, UserRateThrottle

from accounts.confirmation_mail import LINKS_PER_HOUR, claim_resend
from accounts.models import User
from mcp_server.throttling import PreAuthFailureLimiter
from visiban.cache_outage import FailOpenUserRateThrottle
from visiban.utils import get_client_ip, rate_limit_ident

RESET_URL = "/api/v1/auth/password/reset/"
SAME_NETWORK = ("2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff")
OTHER_NETWORK = "2001:db8:1:3::1"


def _project_address_throttles():
    """Every throttle class of this project that can key on the client address."""
    get_resolver().url_patterns  # import every view module

    def walk(cls):
        for sub in cls.__subclasses__():
            yield sub
            yield from walk(sub)

    for cls in set(walk(SimpleRateThrottle)):
        if cls.__module__.startswith("rest_framework") or "tests" in cls.__module__:
            continue
        # A per-user throttle sees anonymous requests only when it is a default.
        if issubclass(cls, UserRateThrottle) and not issubclass(cls, FailOpenUserRateThrottle):
            continue
        yield cls


class RateLimitIdentTests(SimpleTestCase):
    def test_forms(self):
        for given, expected in [
            (SAME_NETWORK[0], "2001:db8:1:2::"),
            (SAME_NETWORK[1], "2001:db8:1:2::"),
            (OTHER_NETWORK, "2001:db8:1:3::"),
            ("fe80::1%eth0", "fe80::"),
            ("::ffff:192.0.2.7", "192.0.2.7"),
            ("192.0.2.7", "192.0.2.7"),
            ("unknown", "unknown"),
            ("", ""),
            (None, None),
        ]:
            with self.subTest(given=given):
                self.assertEqual(rate_limit_ident(given), expected)

    def test_the_exact_address_is_kept_for_allowlists_and_logs(self):
        request = RequestFactory().get("/", REMOTE_ADDR=SAME_NETWORK[1])
        self.assertEqual(get_client_ip(request), SAME_NETWORK[1])

    def test_every_address_throttle_counts_a_network_once(self):
        def key(cls, address):
            request = RequestFactory().post("/", REMOTE_ADDR=address)
            request.user = AnonymousUser()
            view = type("View", (), {"kwargs": {"token": "00000000-0000-0000-0000-000000000001"}})()
            throttle = cls.__new__(cls)
            throttle.group_id = throttle.board_id = 1
            return throttle.get_cache_key(request, view)

        classes = list(_project_address_throttles())
        names = {cls.__name__ for cls in classes}
        self.assertTrue(
            {"PasswordResetThrottle", "ShareLinkThrottle", "JoinGroupRateThrottle",
             "RegisterAnonThrottle", "FailOpenAnonRateThrottle", "LoginRateThrottle"} <= names
        )
        self.assertTrue(any(issubclass(cls, AnonRateThrottle) for cls in classes))
        for cls in classes:
            with self.subTest(cls=cls.__name__):
                self.assertEqual(key(cls, SAME_NETWORK[0]), key(cls, SAME_NETWORK[1]))

    def test_mcp_failed_lookups_count_a_network_once(self):
        cache.clear()
        self.addCleanup(cache.clear)
        limiter = PreAuthFailureLimiter("MCP_TEST_PREAUTH_RATE", "2/min")
        limiter.record_failure(SAME_NETWORK[0])
        limiter.record_failure(SAME_NETWORK[1])
        self.assertIsNotNone(limiter.blocked(SAME_NETWORK[0]))
        self.assertIsNone(limiter.blocked(OTHER_NETWORK))


class ResetRecipientCapTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        user = User.objects.create_user(
            username="keyed", email="keyed@one.example", password="pass12345678"
        )
        EmailAddress.objects.create(user=user, email=user.email, verified=True, primary=True)

    def _ask(self, count, email="keyed@one.example"):
        answers = []
        for index in range(count):
            # A new network each time, so only the recipient limit can apply.
            response = self.client.post(
                RESET_URL, {"email": email}, REMOTE_ADDR=f"2001:db8:{index}::1"
            )
            answers.append((response.status_code, response.json()))
        return answers

    def test_cap_keeps_the_answer(self):
        answers = self._ask(LINKS_PER_HOUR + 3)
        self.assertEqual(answers, [answers[0]] * len(answers))
        self.assertEqual(answers[0][0], 200)
        self.assertEqual(len(mail.outbox), LINKS_PER_HOUR)
        self.assertEqual(self._ask(1, "nobody@one.example"), answers[:1])

    def test_letter_case_shares_the_cap(self):
        self._ask(LINKS_PER_HOUR)
        self._ask(2, "KEYED@one.example")
        self.assertEqual(len(mail.outbox), LINKS_PER_HOUR)

    def test_reset_and_resend_allowances_are_separate(self):
        self._ask(LINKS_PER_HOUR)
        self.assertTrue(claim_resend("keyed@one.example"))

    def test_one_network_meets_the_address_limit(self):
        rates = {**SimpleRateThrottle.THROTTLE_RATES, "password_reset": "2/hour"}
        with patch.object(SimpleRateThrottle, "THROTTLE_RATES", rates):
            codes = [
                self.client.post(
                    RESET_URL, {"email": "nobody@one.example"}, REMOTE_ADDR=f"2001:db8:1:2::{n}"
                ).status_code
                for n in (1, 2, 3)
            ]
        self.assertEqual(codes, [200, 200, 429])

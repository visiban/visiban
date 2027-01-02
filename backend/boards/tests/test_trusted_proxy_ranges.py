"""``TRUSTED_PROXY_RANGES``: whose ``X-Forwarded-For`` the backend reads."""
import os
import subprocess
import sys
from types import SimpleNamespace

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase, override_settings
from rest_framework.throttling import AnonRateThrottle

from mcp_server.throttling import PreAuthFailureLimiter
from visiban.middleware import AdminIPRestrictionMiddleware, TrustedProxyMiddleware
from visiban.utils import get_client_ip, parse_trusted_proxy_ranges

CLIENT = "203.0.113.5"
PROXY = "10.42.0.7"
NEIGHBOR = "10.99.0.7"
RANGES = parse_trusted_proxy_ranges("10.42.0.0/16, fd00::/64")


class ParseTests(SimpleTestCase):
    def test_unset_or_blank_is_none(self):
        for raw in (None, "", "  "):
            self.assertIsNone(parse_trusted_proxy_ranges(raw))

    def test_addresses_and_ranges(self):
        self.assertEqual([str(n) for n in parse_trusted_proxy_ranges("10.0.0.1, fd00::/64")], ["10.0.0.1/32", "fd00::/64"])

    def test_anything_else_is_refused(self):
        for raw in (",", "10.0.0.0/8,", "nginx", "10.0.0.5/24", "10.0.0.0/33", "10.0.0.1;10.0.0.2"):
            with self.subTest(raw=raw), self.assertRaises(ImproperlyConfigured):
                parse_trusted_proxy_ranges(raw)

    def test_a_malformed_value_stops_the_boot(self):
        env = {
            "PATH": os.environ.get("PATH", ""),
            "DEBUG": "true",
            "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
            "DATABASE_URL": "sqlite:///dev.db",
            "TRUSTED_PROXY_RANGES": "nginx",
        }
        result = subprocess.run(
            [sys.executable, "-c", "import visiban.settings"],
            env=env, cwd=settings.BASE_DIR, capture_output=True, text=True, timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TRUSTED_PROXY_RANGES='nginx'", result.stderr)


class TrustedPeerTests(SimpleTestCase):
    def _addresses(self, peer):
        """The client address as the helper, DRF and the MCP limiter see it."""
        meta = {"HTTP_X_FORWARDED_FOR": CLIENT}
        scope = {"headers": [(b"x-forwarded-for", CLIENT.encode())]}
        if peer is not None:
            meta["REMOTE_ADDR"] = peer
            scope["client"] = (peer, 1234)
        helper = get_client_ip(SimpleNamespace(META=dict(meta)))
        request = RequestFactory().get("/")
        request.META.pop("REMOTE_ADDR")
        request.META.update(meta)
        seen = []
        TrustedProxyMiddleware(lambda r: seen.append(AnonRateThrottle().get_ident(r)) or HttpResponse())(request)
        return helper, seen[0], PreAuthFailureLimiter.client_ip(scope)

    def test_unset_reads_the_header_from_every_peer(self):
        self.assertIsNone(settings.TRUSTED_PROXY_RANGES)
        for peer in (PROXY, NEIGHBOR, None):
            self.assertEqual(self._addresses(peer), (CLIENT,) * 3)

    @override_settings(TRUSTED_PROXY_RANGES=RANGES)
    def test_a_listed_peer_is_believed(self):
        for peer in (PROXY, f"::ffff:{PROXY}", "fd00::7"):
            with self.subTest(peer=peer):
                self.assertEqual(self._addresses(peer), (CLIENT,) * 3)

    @override_settings(TRUSTED_PROXY_RANGES=RANGES)
    def test_any_other_peer_is_the_client_itself(self):
        for peer in (NEIGHBOR, f"::ffff:{NEIGHBOR}", "fd01::7"):
            with self.subTest(peer=peer):
                self.assertEqual(self._addresses(peer), (peer,) * 3)

    @override_settings(TRUSTED_PROXY_RANGES=RANGES)
    def test_a_peer_without_a_readable_address_is_not_believed(self):
        self.assertEqual(self._addresses(None), ("unknown", None, "unknown"))
        self.assertEqual(self._addresses("not-an-address"), ("not-an-address",) * 3)

    @override_settings(TRUSTED_PROXY_RANGES=())
    def test_an_empty_list_believes_nobody(self):
        self.assertEqual(self._addresses(PROXY), (PROXY,) * 3)


@override_settings(DEBUG=False)
class AdminAllowlistTests(SimpleTestCase):
    def _status(self, peer):
        request = RequestFactory().get("/admin/", REMOTE_ADDR=peer, HTTP_X_FORWARDED_FOR="127.0.0.1")
        return AdminIPRestrictionMiddleware(lambda _: HttpResponse())(request).status_code

    def test_the_allowlist_follows_the_setting(self):
        self.assertEqual(self._status(NEIGHBOR), 200)
        with override_settings(TRUSTED_PROXY_RANGES=RANGES):
            self.assertEqual(self._status(NEIGHBOR), 403)
            self.assertEqual(self._status(PROXY), 200)

    def test_the_middleware_runs_before_anything_reads_the_header(self):
        self.assertEqual(settings.MIDDLEWARE[0], "visiban.middleware.TrustedProxyMiddleware")

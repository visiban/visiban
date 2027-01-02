"""Origin validation on WebSocket handshakes through the real ASGI stack."""
import asyncio

from channels.testing import WebsocketCommunicator
from django.core.cache import cache
from django.conf import settings
from django.test import SimpleTestCase, TransactionTestCase, override_settings

from accounts.models import User
from accounts.ws_origin import origin_allowed
from accounts.tests.ws_helpers import handshake, login_session, session_ticket
from boards.models import Board, BoardMembership


def _connect(path, origin=None):
    from visiban import asgi

    headers = [(b"origin", origin.encode())] if origin else []

    async def run():
        comm = WebsocketCommunicator(asgi.application, path, headers=headers)
        connected, detail = await handshake(comm)
        if connected:
            await comm.disconnect()
        return connected, detail

    return asyncio.run(run())


@override_settings(
    ALLOWED_HOSTS=["app.example.com"],
    CORS_ALLOWED_ORIGINS=["https://app.example.com", "http://localhost:5173"],
    CSRF_TRUSTED_ORIGINS=["https://app.example.com"],
)
class WSOriginValidationTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="origin_user", password="pass")
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(
            board=self.board, user=self.user, role=BoardMembership.Role.ADMIN
        )

    def _path(self):
        ticket, _ = session_ticket(self.user)
        return f"/ws/boards/{self.board.id}/?ticket={ticket}"

    def test_mismatched_origin_is_refused(self):
        ok, _ = _connect(self._path(), origin="https://evil.example.org")
        self.assertFalse(ok)

    def test_sibling_subdomain_origin_is_refused(self):
        ok, _ = _connect(self._path(), origin="https://user.app.example.com")
        self.assertFalse(ok)

    def test_null_origin_is_refused(self):
        ok, _ = _connect(self._path(), origin="null")
        self.assertFalse(ok)

    def test_missing_origin_with_valid_ticket_is_accepted(self):
        ok, _ = _connect(self._path())
        self.assertTrue(ok)

    def test_configured_spa_origin_is_accepted(self):
        ok, _ = _connect(self._path(), origin="https://app.example.com")
        self.assertTrue(ok)

    def test_dev_origin_from_cors_list_is_accepted(self):
        ok, _ = _connect(self._path(), origin="http://localhost:5173")
        self.assertTrue(ok)

    def test_allowed_hosts_alone_does_not_accept_an_origin(self):
        ok, _ = _connect(self._path(), origin="http://app.example.com")
        self.assertFalse(ok)


def _connect_raw(path, headers):
    from visiban import asgi

    async def run():
        comm = WebsocketCommunicator(asgi.application, path, headers=headers)
        connected, detail = await handshake(comm)
        if connected:
            await comm.disconnect()
        return connected, detail

    return asyncio.run(run())


@override_settings(
    ALLOWED_HOSTS=["app.example.com"],
    CORS_ALLOWED_ORIGINS=["https://app.example.com"],
    CSRF_TRUSTED_ORIGINS=["https://app.example.com"],
)
class WSOriginEdgeCaseTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="origin_edge", password="pass")
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(
            board=self.board, user=self.user, role=BoardMembership.Role.ADMIN
        )

    def _ticket_path(self):
        ticket, _ = session_ticket(self.user)
        return f"/ws/boards/{self.board.id}/?ticket={ticket}"

    def _assert_refused_without_consuming(self, headers):
        path = self._ticket_path()
        ok, code = _connect_raw(path, headers)
        self.assertFalse(ok)
        self.assertEqual(code, 403)
        # The ticket was not spent: the same URL still connects without Origin.
        ok, _ = _connect_raw(path, [])
        self.assertTrue(ok)

    def test_mismatched_origin_closes_403_and_keeps_ticket(self):
        self._assert_refused_without_consuming([(b"origin", b"https://evil.example.org")])

    def test_userinfo_origin_refused(self):
        self._assert_refused_without_consuming([(b"origin", b"https://x@app.example.com")])

    def test_origin_with_path_refused(self):
        self._assert_refused_without_consuming([(b"origin", b"https://app.example.com/x")])

    def test_duplicate_origin_headers_refused(self):
        self._assert_refused_without_consuming(
            [(b"origin", b"https://app.example.com"), (b"origin", b"https://app.example.com")]
        )

    def test_other_port_on_the_same_hostname_is_refused(self):
        for origin in (b"https://app.example.com:8443", b"http://app.example.com:8080"):
            self._assert_refused_without_consuming(
                [(b"host", b"app.example.com"), (b"origin", origin)]
            )

    def test_missing_origin_with_session_cookie_is_accepted(self):
        """Pinned: no Origin falls through to auth (session cookie works)."""
        key = login_session(self.user)
        cookie = f"{settings.SESSION_COOKIE_NAME}={key}".encode()
        ok, _ = _connect_raw(f"/ws/boards/{self.board.id}/", [(b"cookie", cookie)])
        self.assertTrue(ok)

    @override_settings(ALLOWED_HOSTS=[".example.com"])
    def test_leading_dot_allowed_hosts_is_not_applied(self):
        """A leading-dot ALLOWED_HOSTS entry no longer matches an Origin host (#1697)."""
        self._assert_refused_without_consuming([(b"origin", b"https://user.example.com")])

    @override_settings(ALLOWED_HOSTS=["*"])
    def test_wildcard_allowed_hosts_is_not_applied(self):
        """'*' no longer matches an Origin host (#1697)."""
        self._assert_refused_without_consuming([(b"origin", b"https://anything.test")])

    @override_settings(ALLOWED_HOSTS=["*.example.com"])
    def test_embedded_wildcard_allowed_hosts_is_not_applied(self):
        self._assert_refused_without_consuming([(b"origin", b"https://*.example.com")])

    @override_settings(
        ALLOWED_HOSTS=["*"],
        CORS_ALLOWED_ORIGINS=["https://boards.example.org"],
        CSRF_TRUSTED_ORIGINS=[],
    )
    def test_wildcard_install_with_listed_origin_connects(self):
        ok, _ = _connect_raw(self._ticket_path(), [(b"origin", b"https://boards.example.org")])
        self.assertTrue(ok)
        self._assert_refused_without_consuming([(b"origin", b"https://other.example.org")])

    @override_settings(
        ALLOWED_HOSTS=["*"], CORS_ALLOWED_ORIGINS=[], CSRF_TRUSTED_ORIGINS=["https://csrf.example.org"]
    )
    def test_wildcard_install_with_csrf_origin_connects(self):
        ok, _ = _connect_raw(self._ticket_path(), [(b"origin", b"https://csrf.example.org")])
        self.assertTrue(ok)

    def test_uppercase_listed_origin_matches(self):
        ok, _ = _connect_raw(self._ticket_path(), [(b"origin", b"HTTPS://APP.EXAMPLE.COM")])
        self.assertTrue(ok)

    @override_settings(ALLOWED_HOSTS=["", "app.example.com"])
    def test_empty_allowed_hosts_entry_is_ignored(self):
        self._assert_refused_without_consuming([(b"origin", b"https://other.example.org")])

    @override_settings(
        ALLOWED_HOSTS=["[.example.com]", "[*]"], CORS_ALLOWED_ORIGINS=[], CSRF_TRUSTED_ORIGINS=[]
    )
    def test_bracketed_pattern_entries_are_not_applied(self):
        self._assert_refused_without_consuming([(b"origin", b"https://user.example.com")])
        self._assert_refused_without_consuming([(b"origin", b"https://anything.test")])


@override_settings(
    ALLOWED_HOSTS=["app.example.com", "other.example.com", "localhost", "[::1]"],
    CORS_ALLOWED_ORIGINS=[],
    CSRF_TRUSTED_ORIGINS=[],
)
class WSOwnOriginTests(TransactionTestCase):
    """The handshake's own origin (its ``Host`` and scheme), with nothing listed."""

    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="origin_own", password="pass")
        self.board = Board.objects.create(name="B", owner=self.user)
        BoardMembership.objects.create(
            board=self.board, user=self.user, role=BoardMembership.Role.ADMIN
        )

    def _connects(self, origin, host, proto=None, scheme="ws", cookie=True):
        headers = [(b"origin", origin.encode())]
        if host is not None:
            headers.append((b"host", host.encode()))
        if proto is not None:
            headers.append((b"x-forwarded-proto", proto.encode()))
        path = f"/ws/boards/{self.board.id}/"
        if cookie:
            key = login_session(self.user)
            headers.append((b"cookie", f"{settings.SESSION_COOKIE_NAME}={key}".encode()))
        else:
            ticket, _ = session_ticket(self.user)
            path += f"?ticket={ticket}"

        async def run():
            from visiban import asgi

            comm = WebsocketCommunicator(asgi.application, path, headers=headers)
            comm.scope["scheme"] = scheme
            connected, _ = await handshake(comm)
            if connected:
                await comm.disconnect()
            return connected

        return asyncio.run(run())

    def assertConnects(self, *args, **kwargs):
        self.assertTrue(self._connects(*args, **kwargs), (args, kwargs))

    def assertRefused(self, *args, **kwargs):
        self.assertFalse(self._connects(*args, **kwargs), (args, kwargs))

    def test_tls_ended_at_a_proxy_that_says_so(self):
        self.assertConnects("https://app.example.com", "app.example.com", proto="https")
        self.assertConnects("https://app.example.com", "app.example.com", proto="https, http")
        self.assertConnects("https://app.example.com", "app.example.com", proto="wss")

    def test_tls_ended_at_a_proxy_that_does_not_say_so(self):
        self.assertConnects("https://app.example.com", "app.example.com")
        # The bundled nginx reports its own scheme unless told to trust the proxy.
        self.assertConnects("https://app.example.com", "app.example.com", proto="http")

    def test_tls_ended_by_the_server_itself(self):
        self.assertConnects("https://app.example.com", "app.example.com", scheme="wss")
        self.assertRefused("http://app.example.com", "app.example.com", scheme="wss")

    def test_plain_http(self):
        self.assertConnects("http://app.example.com", "app.example.com", proto="http")
        self.assertConnects("http://app.example.com", "app.example.com")

    def test_http_page_is_refused_for_an_https_handshake(self):
        self.assertRefused("http://app.example.com", "app.example.com", proto="https")
        self.assertRefused("http://app.example.com", "app.example.com", proto="wss")

    def test_non_default_port_forwarded_in_host(self):
        self.assertConnects("https://app.example.com:8443", "app.example.com:8443", proto="https")

    def test_different_port_is_refused(self):
        self.assertRefused("https://app.example.com:8443", "app.example.com", proto="https")
        self.assertRefused("https://app.example.com", "app.example.com:8443", proto="https")
        self.assertRefused("http://app.example.com:8081", "app.example.com:8080")

    def test_host_without_its_port_needs_the_origin_listed(self):
        origin = "https://app.example.com:8443"
        with override_settings(CSRF_TRUSTED_ORIGINS=[origin]):
            self.assertConnects(origin, "app.example.com", proto="https")
        with override_settings(CORS_ALLOWED_ORIGINS=[origin]):
            self.assertConnects(origin, "app.example.com", proto="https")

    def test_csrf_wildcard_origin_matches_as_it_does_for_http(self):
        with override_settings(CSRF_TRUSTED_ORIGINS=["https://*.example.com"]):
            self.assertConnects("https://app.example.com", "backend.internal")
            self.assertRefused("http://app.example.com", "backend.internal")

    def test_second_allowed_host_connects_on_its_own_origin_only(self):
        self.assertConnects("https://other.example.com", "other.example.com", proto="https")
        self.assertRefused("https://other.example.com", "app.example.com", proto="https")

    def test_ipv6_literal(self):
        self.assertConnects("http://[::1]:5173", "[::1]:5173")
        self.assertRefused("http://[::1]:5174", "[::1]:5173")

    def test_vite_dev_server_needs_its_listed_origin(self):
        origin = "http://localhost:5173"
        self.assertRefused(origin, "localhost:8000")
        with override_settings(CORS_ALLOWED_ORIGINS=[origin]):
            self.assertConnects(origin, "localhost:8000")

    @override_settings(DEBUG=True, ALLOWED_HOSTS=[])
    def test_debug_follows_the_same_rule(self):
        self.assertConnects("http://localhost:8000", "localhost:8000")
        self.assertRefused("http://localhost:5174", "localhost:8000")

    def test_host_outside_allowed_hosts_is_refused(self):
        self.assertRefused("https://evil.example.org", "evil.example.org", proto="https")

    @override_settings(ALLOWED_HOSTS=["*"])
    def test_wildcard_install_accepts_its_own_origin_only(self):
        self.assertConnects("https://boards.example.org", "boards.example.org", proto="https")
        self.assertRefused("https://user.example.org", "boards.example.org", proto="https")

    @override_settings(ALLOWED_HOSTS=["*"])
    def test_without_a_host_header_there_is_no_own_origin(self):
        self.assertRefused("http://unknown:0", None)
        self.assertRefused("https://app.example.com", None)

    def test_ticket_handshake_follows_the_same_rule(self):
        self.assertConnects("https://app.example.com", "app.example.com", cookie=False)
        self.assertRefused("https://app.example.com:8443", "app.example.com", cookie=False)


class MalformedOriginTests(SimpleTestCase):
    def test_an_unreadable_origin_is_refused(self):
        scope = {"type": "websocket", "path": "/ws/", "headers": [(b"host", b"testserver")]}
        for origin in ("http://[abc", "http://abc]", "https://[::1", "//["):
            with self.subTest(origin=origin):
                self.assertFalse(origin_allowed(origin, scope))

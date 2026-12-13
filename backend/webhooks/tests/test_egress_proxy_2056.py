"""WEBHOOK_EGRESS_PROXY: deliver through an operator's CONNECT proxy (#2056).

The contract these tests pin:

- unset, delivery is direct exactly as before, and ``HTTPS_PROXY`` is still
  ignored (opting in takes the new setting, never an ambient variable);
- set, the connection goes to the proxy and opens a ``CONNECT`` tunnel to the
  destination address that was checked, never to its name, with TLS to the
  receiver verified end to end inside the tunnel;
- a destination the address rules refuse never reaches the proxy;
- a malformed proxy URL stops startup, and its password never reaches a
  message, a log line or the receiver.

Every socket is on 127.0.0.1; nothing here touches the network.
"""

import base64
import ipaddress
import json
import logging
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time
from unittest.mock import patch

from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase, override_settings

from boards.tests.tls_ca import self_signed as _self_signed
from visiban import egress
from visiban.egress import EgressError, EgressProxy, parse_allowlist, parse_proxy
from webhooks import dispatch
from webhooks.tests.test_egress import _OneShotServer

# Never a pure digit string (CLAUDE.md, #2866): a leak check must not match an id.
PROXY_PASSWORD = "pr0xy-s3cret.7319"  # gitleaks:allow (planted leak-check sentinel)
LOOPBACK = parse_allowlist("127.0.0.1/32")


def _resolving(*addrs):
    return patch.object(egress, "_resolve", return_value=[ipaddress.ip_address(a) for a in addrs])


def _read_head(conn) -> bytes:
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = conn.recv(4096)
        if not chunk:
            break
        data += chunk
    return data


def _pipe(src, dst):
    try:
        while True:
            chunk = src.recv(65536)
            if not chunk:
                break
            dst.sendall(chunk)
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


class _FakeConnectProxy:
    """A minimal ``CONNECT`` proxy on 127.0.0.1.

    Records each request head. With a 200 *reply* it connects to the requested
    ``host:port`` and pipes bytes both ways; with any other reply it answers and
    closes without connecting anywhere.
    """

    def __init__(self, reply=b"HTTP/1.1 200 Connection established"):
        self.reply = reply
        self.heads = []
        self.connections = 0
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(5)
        self.sock.settimeout(5)
        self.port = self.sock.getsockname()[1]
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            self.connections += 1
            threading.Thread(target=self._handle, args=(conn,), daemon=True).start()

    def _handle(self, conn):
        upstream = None
        try:
            conn.settimeout(5)
            head = _read_head(conn).decode("latin-1")
            self.heads.append(head)
            if not self.reply.startswith(b"HTTP/1.1 200"):
                conn.sendall(self.reply + b"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                return
            target = head.split(" ", 2)[1]
            host, _, port = target.rpartition(":")
            upstream = socket.create_connection((host.strip("[]"), int(port)), timeout=5)
            conn.sendall(self.reply + b"\r\n\r\n")
            back = threading.Thread(target=_pipe, args=(upstream, conn), daemon=True)
            back.start()
            _pipe(conn, upstream)
            back.join(5)
        except OSError:
            pass
        finally:
            for s in (conn, upstream):
                if s is not None:
                    try:
                        s.close()
                    except OSError:
                        pass

    def close(self):
        self.sock.close()


class _CaptureAll(logging.Handler):
    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.messages = []

    def emit(self, record):
        self.messages.append(record.getMessage())


# ─── Parsing ──────────────────────────────────────────────────────────────────


class ParseProxyTests(SimpleTestCase):
    def test_empty_is_no_proxy(self):
        for value in (None, "", "   "):
            with self.subTest(value=value):
                self.assertIsNone(parse_proxy(value))

    def test_accepts_host_and_port(self):
        for value, host, port in (
            ("http://proxy.internal:3128", "proxy.internal", 3128),
            ("HTTP://Proxy.Internal:8080/", "proxy.internal", 8080),
            ("http://10.0.0.8:3128", "10.0.0.8", 3128),
            ("http://[fd00::8]:3128", "fd00::8", 3128),
        ):
            with self.subTest(value=value):
                proxy = parse_proxy(value)
                self.assertEqual((proxy.host, proxy.port, proxy.headers), (host, port, ()))

    def test_userinfo_becomes_basic_proxy_authorization(self):
        # Split so the secret scanner does not read the line as a password in a URL.
        proxy = parse_proxy(
            "http://svc%40corp:"
            "p%3Ass@proxy.internal:3128"
        )
        headers = dict(proxy.headers)
        self.assertEqual(list(headers), ["Proxy-Authorization"])
        self.assertEqual(headers["Proxy-Authorization"], "Basic " + base64.b64encode(b"svc@corp:p:ss").decode())

    def test_refused_values_name_a_fixed_reason_never_the_value(self):
        for value, reason in (
            (f"https://u:{PROXY_PASSWORD}@proxy.internal:3128", egress.PROXY_REASON_SCHEME),
            (f"socks5://u:{PROXY_PASSWORD}@proxy.internal:1080", egress.PROXY_REASON_SCHEME),
            (f"u:{PROXY_PASSWORD}@proxy.internal:3128", egress.PROXY_REASON_SCHEME),
            (f"http://u:{PROXY_PASSWORD}@proxy.internal", egress.PROXY_REASON_PORT),
            (f"http://u:{PROXY_PASSWORD}@proxy.internal:3128/path", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@proxy.internal:3128/?x=1", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@proxy.internal:3128/#frag", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@proxy internal:3128", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@proxy.internal:0", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@proxy.internal:99999", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@:3128", egress.PROXY_REASON_FORMAT),
            (f"http://u:{PROXY_PASSWORD}@[fe80::1%25eth0]:3128", egress.PROXY_REASON_FORMAT),
        ):
            with self.subTest(value=value.replace(PROXY_PASSWORD, "***")):
                with self.assertRaises(ImproperlyConfigured) as ctx:
                    parse_proxy(value)
                self.assertEqual(str(ctx.exception), f"WEBHOOK_EGRESS_PROXY: {reason}")
                self.assertNotIn(PROXY_PASSWORD, str(ctx.exception))

    def test_repr_hides_the_credential(self):
        proxy = parse_proxy(f"http://u:{PROXY_PASSWORD}@proxy.internal:3128")
        encoded = base64.b64encode(f"u:{PROXY_PASSWORD}".encode()).decode()
        self.assertNotIn(encoded, repr(proxy))
        self.assertNotIn(PROXY_PASSWORD, repr(proxy))
        self.assertIn("proxy.internal", repr(proxy))


# ─── Delivery through the proxy ───────────────────────────────────────────────


class TunnelTests(SimpleTestCase):
    def _proxy(self, **kw):
        proxy = _FakeConnectProxy(**kw)
        self.addCleanup(proxy.close)
        return proxy

    def _server(self, **kw):
        server = _OneShotServer(**kw)
        self.addCleanup(server.close)
        return server

    def test_https_tunnels_to_the_checked_ip_and_verifies_the_name(self):
        cert, key = _self_signed("webhook.test")
        server = self._server(tls=(cert, key))
        proxy = self._proxy()
        config = parse_proxy(f"http://svc:{PROXY_PASSWORD}@127.0.0.1:{proxy.port}")
        with _resolving("127.0.0.1"):
            status = egress.guarded_post(
                f"https://webhook.test:{server.port}/hook?a=1",
                b"{}",
                {"Content-Type": "application/json"},
                allowlist=LOOPBACK,
                ca_certs=cert,
                proxy=config,
            )
        self.assertEqual(status, 204)
        self.assertEqual(len(proxy.heads), 1)
        connect = proxy.heads[0]
        # The tunnel goes to the address that was checked, never to the name.
        self.assertRegex(connect, rf"^CONNECT 127\.0\.0\.1:{server.port} HTTP/1\.[01]\r\n")
        self.assertNotIn("webhook.test", connect)
        self.assertIn("Proxy-Authorization: Basic ", connect)
        # TLS to the receiver is end to end: SNI and hostname verification as direct.
        self.assertEqual(server.sni, ["webhook.test"])
        self.assertIn("POST /hook?a=1 HTTP/1.1", server.heads[0])
        self.assertIn(f"Host: webhook.test:{server.port}", server.heads[0])
        # The proxy credential is for the proxy only.
        self.assertNotIn("Proxy-Authorization", server.heads[0])

    def test_wrong_certificate_through_the_tunnel_is_still_refused(self):
        cert, key = _self_signed("other.test")
        server = self._server(tls=(cert, key))
        proxy = self._proxy()
        with _resolving("127.0.0.1"), self.assertRaises(EgressError) as ctx:
            egress.guarded_post(
                f"https://webhook.test:{server.port}/",
                b"{}",
                {},
                allowlist=LOOPBACK,
                ca_certs=cert,
                proxy=parse_proxy(f"http://127.0.0.1:{proxy.port}"),
            )
        self.assertEqual(ctx.exception.code, egress.TLS_ERROR)
        self.assertEqual(len(proxy.heads), 1)

    def test_http_destination_is_tunneled_not_forwarded(self):
        server = self._server()
        proxy = self._proxy()
        with _resolving("127.0.0.1"):
            status = egress.guarded_post(
                f"http://hook.test:{server.port}/x?token=abc",
                b"{}",
                {},
                allowlist=LOOPBACK,
                proxy=parse_proxy(f"http://127.0.0.1:{proxy.port}"),
            )
        self.assertEqual(status, 204)
        self.assertRegex(proxy.heads[0], rf"^CONNECT 127\.0\.0\.1:{server.port} HTTP/1\.[01]\r\n")
        # Origin-form inside the tunnel: the proxy never gets the URL on a request line.
        self.assertNotIn("token=abc", proxy.heads[0])
        self.assertIn("POST /x?token=abc HTTP/1.1", server.heads[0])

    def test_redirects_are_still_not_followed(self):
        server = self._server(
            status_line=b"HTTP/1.1 302 Found",
            extra_headers=b"Location: http://169.254.169.254/latest/meta-data/\r\n",
        )
        proxy = self._proxy()
        with _resolving("127.0.0.1"):
            status = egress.guarded_post(
                f"http://hook.test:{server.port}/",
                b"{}",
                {},
                allowlist=LOOPBACK,
                proxy=parse_proxy(f"http://127.0.0.1:{proxy.port}"),
            )
        self.assertEqual(status, 302)
        self.assertEqual(server.connections, 1)
        self.assertEqual(len(proxy.heads), 1)

    def test_refused_destinations_never_reach_the_proxy(self):
        proxy = self._proxy()
        config = parse_proxy(f"http://127.0.0.1:{proxy.port}")
        for addr in ("10.0.0.5", "127.0.0.1", "169.254.169.254", "::ffff:127.0.0.1", "100.100.100.200"):
            with self.subTest(addr=addr), _resolving(addr), self.assertRaises(EgressError) as ctx:
                egress.guarded_post("https://hooks.example.com/x", b"{}", {}, proxy=config)
            self.assertEqual(ctx.exception.code, egress.CONNECTION_FAILED)
        with self.assertRaises(EgressError):
            egress.guarded_post("https://169.254.169.254/latest/", b"{}", {}, proxy=config)
        self.assertEqual(proxy.connections, 0)

    def test_connect_names_the_resolved_public_address_so_the_proxy_never_resolves(self):
        # The proxy refuses, so nothing leaves the machine; what matters is what
        # it was asked for: the pinned address, not a name it would look up.
        proxy = self._proxy(reply=b"HTTP/1.1 403 Forbidden")
        with _resolving("93.184.216.34"), self.assertRaises(EgressError) as ctx:
            egress.guarded_post(
                "https://rebind.example.com/hook",
                b"{}",
                {},
                proxy=parse_proxy(f"http://127.0.0.1:{proxy.port}"),
            )
        self.assertEqual(ctx.exception.code, egress.CONNECTION_FAILED)
        self.assertRegex(proxy.heads[0], r"^CONNECT 93\.184\.216\.34:443 HTTP/1\.[01]\r\n")
        self.assertNotIn("rebind.example.com", proxy.heads[0])

    def test_ipv6_destination_is_bracketed_in_connect(self):
        proxy = self._proxy(reply=b"HTTP/1.1 403 Forbidden")
        with _resolving("2606:2800:220:1:248:1893:25c8:1946"), self.assertRaises(EgressError):
            egress.guarded_post(
                "https://v6.example.com/hook", b"{}", {}, proxy=parse_proxy(f"http://127.0.0.1:{proxy.port}")
            )
        self.assertRegex(
            proxy.heads[0], r"^CONNECT \[2606:2800:220:1:248:1893:25c8:1946\]:443 HTTP/1\.[01]\r\n"
        )

    def test_a_reconnect_after_close_still_tunnels_to_the_checked_address(self):
        # urllib3's close() resets the tunnel, and by then ``host`` names the
        # proxy; a second connect must not CONNECT to the proxy's own address.
        proxy = self._proxy(reply=b"HTTP/1.1 403 Forbidden")
        pool = egress.urllib3.HTTPConnectionPool("127.0.0.1", port=8443, timeout=3, retries=False, maxsize=1)
        self.addCleanup(pool.close)
        egress._track_connections(pool, parse_proxy(f"http://127.0.0.1:{proxy.port}"))
        conn = pool._new_conn()
        for _ in range(2):
            with self.assertRaises(OSError):
                conn.connect()
            conn.close()
        self.assertEqual(len(proxy.heads), 2)
        for head in proxy.heads:
            self.assertRegex(head, r"^CONNECT 127\.0\.0\.1:8443 HTTP/1\.[01]\r\n")

    def test_proxy_auth_refusal_is_connection_failed_and_logs_no_credential(self):
        proxy = self._proxy(reply=b"HTTP/1.1 407 Proxy Authentication Required")
        capture = _CaptureAll()
        root = logging.getLogger()
        old_level = root.level
        root.addHandler(capture)
        root.setLevel(logging.DEBUG)
        try:
            with _resolving("127.0.0.1"), self.assertRaises(EgressError) as ctx:
                egress.guarded_post(
                    "https://webhook.test:8443/s3cr3tpath",
                    b"{}",
                    {},
                    allowlist=LOOPBACK,
                    proxy=parse_proxy(f"http://svc:{PROXY_PASSWORD}@127.0.0.1:{proxy.port}"),
                )
        finally:
            root.removeHandler(capture)
            root.setLevel(old_level)
        self.assertEqual(ctx.exception.code, egress.CONNECTION_FAILED)
        self.assertEqual(str(ctx.exception), egress.CONNECTION_FAILED)
        encoded = base64.b64encode(f"svc:{PROXY_PASSWORD}".encode()).decode()
        leaked = [m for m in capture.messages if PROXY_PASSWORD in m or encoded in m or "s3cr3tpath" in m]
        self.assertEqual(leaked, [])

    def test_unreachable_proxy_is_connection_failed(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        with _resolving("127.0.0.1"), self.assertRaises(EgressError) as ctx:
            egress.guarded_post(
                "https://webhook.test:8443/",
                b"{}",
                {},
                allowlist=LOOPBACK,
                proxy=parse_proxy(f"http://127.0.0.1:{port}"),
            )
        self.assertEqual(ctx.exception.code, egress.CONNECTION_FAILED)

    def test_without_the_setting_https_proxy_is_still_ignored(self):
        server = self._server()
        proxy = self._proxy()
        address = f"http://127.0.0.1:{proxy.port}"
        with patch.dict(os.environ, {"HTTPS_PROXY": address, "HTTP_PROXY": address, "https_proxy": address}), _resolving(
            "127.0.0.1"
        ):
            status = egress.guarded_post(f"http://hook.test:{server.port}/", b"{}", {}, allowlist=LOOPBACK)
        self.assertEqual(status, 204)
        self.assertEqual(proxy.connections, 0)
        self.assertEqual(server.connections, 1)


# ─── The dispatcher reads the setting ─────────────────────────────────────────


class StalledProxyTests(SimpleTestCase):
    """A proxy that stalls during tunnel setup fails closed, in bounded time (#2056)."""

    def _stalling_proxy(self, trickle):
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        sock.listen(5)
        sock.settimeout(0.2)
        stop = threading.Event()

        def handle(conn):
            conn.settimeout(0.2)
            try:
                if trickle:
                    # A valid status line first, so the client is committed to
                    # reading headers, which then never end. Without it
                    # http.client rejects the reply at once and the deadline
                    # is never exercised.
                    conn.recv(4096)
                    conn.sendall(b"HTTP/1.1 200 Connection established\r\n")
                while not stop.is_set():
                    if trickle:
                        conn.sendall(b"X-Slow: 1\r\n")
                        stop.wait(0.3)
                    else:
                        stop.wait(0.1)
            except OSError:
                pass
            finally:
                conn.close()

        def serve():
            while not stop.is_set():
                try:
                    conn, _ = sock.accept()
                except socket.timeout:
                    continue
                except OSError:
                    return
                threading.Thread(target=handle, args=(conn,), daemon=True).start()

        threading.Thread(target=serve, daemon=True).start()

        def close():
            stop.set()
            sock.close()

        self.addCleanup(close)
        return sock.getsockname()[1]

    def _post(self, url, port, **timeouts):
        """Run guarded_post on a thread with a hard test-level bound; return (code, elapsed)."""
        result = {}

        def run():
            started = time.monotonic()
            try:
                with _resolving("127.0.0.1"):
                    egress.guarded_post(
                        url, b"{}", {}, allowlist=LOOPBACK,
                        proxy=parse_proxy(f"http://127.0.0.1:{port}"), **timeouts,
                    )
                result["code"] = None
            except EgressError as exc:
                result["code"] = exc.code
            result["elapsed"] = time.monotonic() - started

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        thread.join(4)
        self.assertFalse(thread.is_alive(), "delivery hung past the test-level bound")
        return result["code"], result["elapsed"]

    def test_proxy_that_never_answers_fails_closed(self):
        port = self._stalling_proxy(trickle=False)
        # Outcome names differ by scheme today: an https destination reports
        # `timeout`, an http one `connection_failed` (the tunnel setup error is
        # not classified as a timeout there). Pinned as-is; both fail closed.
        code, elapsed = self._post("https://hook.test:9/x", port, connect_timeout=0.5, total_timeout=1)
        self.assertIn(code, (egress.TIMEOUT, egress.CONNECTION_FAILED))
        self.assertLess(elapsed, 3)
        code, elapsed = self._post("http://hook.test:9/x", port, connect_timeout=0.5, total_timeout=1)
        self.assertIn(code, (egress.TIMEOUT, egress.CONNECTION_FAILED))
        self.assertLess(elapsed, 3)

    def test_proxy_that_trickles_headers_is_cut_off_by_the_deadline(self):
        port = self._stalling_proxy(trickle=True)
        code, elapsed = self._post("https://hook.test:9/x", port, connect_timeout=2, total_timeout=1)
        # Only the wall-clock deadline ends this: every read succeeds in time.
        self.assertEqual(code, egress.TIMEOUT)
        # total_timeout + 1s grace, plus slack.
        self.assertGreaterEqual(elapsed, 1.5)
        self.assertLess(elapsed, 3.5)


class DispatchProxySettingTests(SimpleTestCase):
    URL = "https://hooks.example.com/x"

    def _post(self):
        with patch.object(egress, "guarded_post", return_value=204) as guarded:
            result = dispatch.post(self.URL, b"{}", {})
        return result, guarded

    @override_settings(WEBHOOK_EGRESS_PROXY="")
    def test_unset_delivers_directly(self):
        result, guarded = self._post()
        self.assertEqual(result, (204, None))
        self.assertIsNone(guarded.call_args.kwargs["proxy"])

    @override_settings(WEBHOOK_EGRESS_PROXY="http://proxy.internal:3128")
    def test_set_passes_the_parsed_proxy(self):
        result, guarded = self._post()
        self.assertEqual(result, (204, None))
        self.assertEqual(guarded.call_args.kwargs["proxy"], EgressProxy(host="proxy.internal", port=3128))

    @override_settings(WEBHOOK_EGRESS_PROXY="https://proxy.internal:3128")
    def test_a_bad_value_fails_closed_never_direct(self):
        result, guarded = self._post()
        self.assertEqual(result, (None, egress.CONNECTION_FAILED))
        guarded.assert_not_called()


# ─── Startup validation ───────────────────────────────────────────────────────


class StartupValidationTests(SimpleTestCase):
    """settings.py refuses a bad value; evaluated in a subprocess like #3001's."""

    databases = []

    _SCRIPT = (
        "import json, os\n"
        "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'visiban.settings')\n"
        "import django\n"
        "django.setup()\n"
        "from django.conf import settings\n"
        "print(json.dumps({'value': settings.WEBHOOK_EGRESS_PROXY}))\n"
    )

    def _eval(self, value=None):
        env = {
            "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
            "DATABASE_URL": "sqlite:///dev.db",
            "DEBUG": "true",
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": str(pathlib.Path(__file__).resolve().parents[2]),
        }
        if value is not None:
            env["WEBHOOK_EGRESS_PROXY"] = value
        return subprocess.run(
            [sys.executable, "-c", self._SCRIPT], env=env, capture_output=True, text=True, timeout=60
        )

    def test_unset_is_empty_and_a_valid_value_loads(self):
        for value, expected in ((None, ""), ("http://proxy.internal:3128", "http://proxy.internal:3128")):
            with self.subTest(value=value):
                result = self._eval(value)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout.strip().splitlines()[-1]), {"value": expected})

    def test_bad_value_stops_startup_without_echoing_the_password(self):
        result = self._eval(f"https://svc:{PROXY_PASSWORD}@proxy.internal:3128")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("WEBHOOK_EGRESS_PROXY: the scheme must be http://", result.stderr)
        self.assertNotIn(PROXY_PASSWORD, result.stderr)
        self.assertNotIn(PROXY_PASSWORD, result.stdout)

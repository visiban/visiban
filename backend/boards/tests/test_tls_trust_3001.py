"""OUTBOUND_TLS_EXTRA_CA_FILE: extra roots for outbound TLS (#3001).

Webhook egress is covered in ``webhooks/tests/test_egress.py``
``ExtraCATrustTests``; this file covers the bundle itself, the settings-time
failure, the system check and the other clients (allauth, Git Lens, SMTP).
"""

import functools
import json
import os
import pathlib
import ssl
import subprocess
import sys
import tempfile
from unittest import mock

import certifi
import requests
from django.core.exceptions import ImproperlyConfigured
from django.core.mail.backends.smtp import EmailBackend as SMTPEmailBackend
from django.test import SimpleTestCase, TestCase, override_settings

from accounts.adapter import SocialRegistrationAdapter
from accounts.checks import check_outbound_tls_extra_ca
from boards.tests.tls_ca import issue, make_ca, private_key_pem
from visiban import mail, tls_trust
from webhooks.tests.test_egress import _OneShotServer

# Planted in bad files to prove their contents never reach a message. Letters,
# not digits (#2866).
SENTINEL = "QuokkaSentinelZebraPlum"


def _write(data: bytes) -> str:
    fd, path = tempfile.mkstemp(prefix="visiban-3001-", suffix=".pem")
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    return path


class ValidateBundleTests(SimpleTestCase):
    def _assert_refused(self, path, reason):
        with self.assertRaises(ImproperlyConfigured) as ctx:
            tls_trust.validate_bundle(path)
        message = str(ctx.exception)
        self.assertEqual(message, f"OUTBOUND_TLS_EXTRA_CA_FILE={path}: {reason}")
        self.assertNotIn(SENTINEL, message)
        self.assertNotIn("BEGIN", message)

    def test_missing_file(self):
        self._assert_refused("/nonexistent/visiban-3001/ca.pem", tls_trust.REASON_UNREADABLE)

    def test_directory(self):
        self._assert_refused(tempfile.mkdtemp(prefix="visiban-3001-"), tls_trust.REASON_UNREADABLE)

    def test_no_certificate(self):
        self._assert_refused(_write(f"{SENTINEL}\n".encode()), tls_trust.REASON_NO_CERTIFICATE)

    def test_private_key_is_refused_even_next_to_a_certificate(self):
        path = _write(make_ca().pem + private_key_pem() + f"# {SENTINEL}\n".encode())
        self._assert_refused(path, tls_trust.REASON_PRIVATE_KEY)

    def test_unparsable_certificate(self):
        bad = f"-----BEGIN CERTIFICATE-----\n{SENTINEL}\n-----END CERTIFICATE-----\n".encode()
        self._assert_refused(_write(make_ca().pem + bad), tls_trust.REASON_UNPARSABLE)

    def test_several_roots_parse(self):
        first, second = make_ca("Root One"), make_ca("Root Two")
        certs = tls_trust.validate_bundle(_write(b"comment line\n" + first.pem + second.pem))
        self.assertEqual([c.subject for c in certs], [first.certificate.subject, second.certificate.subject])


class ClientContextTests(SimpleTestCase):
    def test_client_context_verifies_certificates_and_hostnames(self):
        root = make_ca("Client Context Root")
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path):
            context = tls_trust.client_context()
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertIs(context.check_hostname, True)

    def test_client_context_sets_cert_required_even_if_urllib3_default_drifts(self):
        # The test above passes on urllib3's own default; this one makes the
        # explicit CERT_REQUIRED in client_context() load-bearing by handing it
        # a context that starts at CERT_NONE.
        weak = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        weak.check_hostname = False
        weak.verify_mode = ssl.CERT_NONE
        root = make_ca("Client Context Drift Root")
        with (
            override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path),
            mock.patch("urllib3.util.ssl_.create_urllib3_context", return_value=weak),
        ):
            context = tls_trust.client_context()
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)


class UnsetTests(SimpleTestCase):
    """Unset (or empty), every client keeps its previous behavior."""

    @override_settings(OUTBOUND_TLS_EXTRA_CA_FILE="")
    def test_everything_is_a_no_op(self):
        self.assertIsNone(tls_trust.extra_ca_path())
        self.assertEqual(tls_trust.requests_kwargs(), {})
        self.assertIsNone(tls_trust.client_context())
        context = ssl.create_default_context()
        before = context.cert_store_stats()
        self.assertIs(tls_trust.add_extra_roots(context), context)
        self.assertEqual(context.cert_store_stats(), before)

    def test_absent_setting_attribute_is_unset(self):
        with override_settings():
            from django.conf import settings

            del settings.OUTBOUND_TLS_EXTRA_CA_FILE
            self.assertIsNone(tls_trust.extra_ca_path())
            self.assertEqual(tls_trust.requests_kwargs(), {})


class CombinedBundleTests(SimpleTestCase):
    def test_log_line_has_count_and_fingerprints_never_pem(self):
        root = make_ca()
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path), self.assertLogs(
            "visiban.tls_trust", "INFO"
        ) as logs:
            tls_trust.requests_kwargs()
        output = "\n".join(logs.output)
        self.assertIn("1 extra CA certificate", output)
        self.assertIn(tls_trust.fingerprint(root.certificate), output)
        self.assertNotIn("BEGIN CERTIFICATE", output)
        self.assertNotIn(root.pem.decode().splitlines()[1], output)

    def test_bundle_is_built_once_and_holds_certifi_plus_the_extra_root(self):
        root = make_ca()
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path):
            first = tls_trust.requests_kwargs()["verify"]
            self.assertEqual(tls_trust.requests_kwargs()["verify"], first)
        data = pathlib.Path(first).read_bytes()
        self.assertTrue(data.startswith(pathlib.Path(certifi.where()).read_bytes().rstrip(b"\n")))
        self.assertIn(root.pem.strip(), data)
        self.assertEqual(os.stat(first).st_mode & 0o077, 0)


    def test_only_the_writing_process_removes_the_bundle(self):
        path = _write(b"bundle")
        tls_trust._remove(path, os.getpid() + 1)  # a forked worker exiting
        self.assertTrue(os.path.exists(path))
        tls_trust._remove(path, os.getpid())
        self.assertFalse(os.path.exists(path))


class RequestsHandshakeTests(SimpleTestCase):
    """A real ``requests`` handshake against a local TLS server."""

    def _get(self, ca, **kwargs):
        server = _OneShotServer(tls=issue(ca, "localhost"))
        self.addCleanup(server.close)
        session = requests.Session()
        session.trust_env = False  # no proxy or CA bundle from the developer's environment
        return session.get(f"https://localhost:{server.port}/", timeout=5, **kwargs)

    def test_extra_root_verifies(self):
        root = make_ca()
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path):
            self.assertEqual(self._get(root, **tls_trust.requests_kwargs()).status_code, 204)

    def test_public_root_still_verifies_with_the_setting_on(self):
        public_root, proxy_root = make_ca("Stand-in Public Root"), make_ca("Inspecting Proxy Root")
        with mock.patch.object(certifi, "where", return_value=public_root.cert_path), override_settings(
            OUTBOUND_TLS_EXTRA_CA_FILE=proxy_root.cert_path
        ):
            self.assertEqual(self._get(public_root, **tls_trust.requests_kwargs()).status_code, 204)

    def test_unrelated_root_is_refused(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=make_ca().cert_path), self.assertRaises(
            requests.exceptions.SSLError
        ):
            self._get(make_ca("Unrelated Root"), **tls_trust.requests_kwargs())


class SettingsStartupTests(SimpleTestCase):
    """A bad path stops settings import (daphne never runs system checks).

    Evaluated in a subprocess, as in ``accounts/tests/test_disable_throttling_1569.py``.
    """

    databases = []

    _SCRIPT = (
        "import json, os\n"
        "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'visiban.settings')\n"
        "import django\n"
        "django.setup()\n"
        "from django.conf import settings\n"
        "print(json.dumps({'value': settings.OUTBOUND_TLS_EXTRA_CA_FILE}))\n"
    )

    def _eval(self, value=None):
        env = {
            "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
            "DATABASE_URL": "sqlite:///dev.db",
            # CI leaves DEBUG unset, and settings refuse the default localhost CORS
            # origin when DEBUG is False; this test is about the CA setting, not CORS.
            "DEBUG": "true",
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": str(pathlib.Path(__file__).resolve().parents[2]),
        }
        if value is not None:
            env["OUTBOUND_TLS_EXTRA_CA_FILE"] = value
        return subprocess.run(
            [sys.executable, "-c", self._SCRIPT], env=env, capture_output=True, text=True, timeout=60
        )

    def test_unset_is_empty(self):
        result = self._eval()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout.strip().splitlines()[-1]), {"value": ""})

    def test_valid_file_loads(self):
        path = make_ca().cert_path
        result = self._eval(path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout.strip().splitlines()[-1]), {"value": path})

    def test_missing_file_fails_startup_naming_the_setting(self):
        result = self._eval("/nonexistent/visiban-3001/ca.pem")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("OUTBOUND_TLS_EXTRA_CA_FILE=/nonexistent/visiban-3001/ca.pem: file is missing", result.stderr)

    def test_private_key_fails_startup_without_echoing_the_file(self):
        result = self._eval(_write(private_key_pem() + f"{SENTINEL}\n".encode()))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("contains a private key", result.stderr)
        self.assertNotIn(SENTINEL, result.stderr)
        self.assertNotIn("PRIVATE KEY-----", result.stderr)


class SystemCheckTests(SimpleTestCase):
    def test_unset_reports_nothing(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=""):
            self.assertEqual(check_outbound_tls_extra_ca(None), [])

    def test_good_root_reports_nothing(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=make_ca().cert_path):
            self.assertEqual(check_outbound_tls_extra_ca(None), [])

    def test_expired_and_non_ca_certificates_warn_by_fingerprint(self):
        expired, leaf = make_ca("Expired Root", expired=True), make_ca("Not A CA", ca=False)
        path = _write(expired.pem + leaf.pem)
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=path):
            results = check_outbound_tls_extra_ca(None)
        self.assertEqual([r.id for r in results], ["accounts.W003", "accounts.W003"])
        self.assertIn(tls_trust.fingerprint(expired.certificate), results[0].msg)
        self.assertIn("expired", results[0].msg)
        self.assertIn(tls_trust.fingerprint(leaf.certificate), results[1].msg)
        self.assertIn("not a CA", results[1].msg)

    def test_file_gone_after_startup_is_an_error(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE="/nonexistent/visiban-3001/ca.pem"):
            results = check_outbound_tls_extra_ca(None)
        self.assertEqual([r.id for r in results], ["accounts.E010"])


class _Captured(Exception):
    pass


class AllauthSessionTests(SimpleTestCase):
    """allauth's token, userinfo and JWKS requests all go through this session."""

    def _send_kwargs(self, session):
        captured = {}

        def send(adapter, request, **kwargs):
            captured.update(kwargs)
            raise _Captured

        with mock.patch.object(requests.adapters.HTTPAdapter, "send", send), self.assertRaises(_Captured):
            session.get("https://idp.example.com/.well-known/jwks.json")
        return captured

    def test_session_carries_verify_and_timeout(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=make_ca().cert_path):
            combined = tls_trust.requests_kwargs()["verify"]
            kwargs = self._send_kwargs(SocialRegistrationAdapter().get_requests_session())
        self.assertEqual(kwargs["verify"], combined)
        self.assertIsNotNone(kwargs["timeout"])

    def test_setting_wins_over_requests_ca_bundle(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=make_ca().cert_path), mock.patch.dict(
            os.environ, {"REQUESTS_CA_BUNDLE": "/etc/visiban-3001/other.pem"}
        ):
            combined = tls_trust.requests_kwargs()["verify"]
            kwargs = self._send_kwargs(SocialRegistrationAdapter().get_requests_session())
        self.assertEqual(kwargs["verify"], combined)

    def test_unset_is_allauths_session(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=""):
            session = SocialRegistrationAdapter().get_requests_session()
        self.assertIsInstance(session.request, functools.partial)
        self.assertEqual(set(session.request.keywords), {"timeout"})
        self.assertNotIsInstance(session.request.func, functools.partial)


class GitLensTests(TestCase):
    def _call_kwargs(self):
        from git_lens import providers

        with mock.patch.object(providers.requests, "get") as get:
            get.return_value = mock.Mock(status_code=200)
            providers._provider_get(
                "https://api.github.com/repos/a/b",
                headers={},
                params={},
                raise_for=lambda resp: None,
                provider="github",
                kind="repo",
                repo="a/b",
            )
        return get.call_args.kwargs

    def test_verify_only_when_set(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=""):
            self.assertNotIn("verify", self._call_kwargs())
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=make_ca().cert_path):
            kwargs = self._call_kwargs()
            self.assertEqual(kwargs["verify"], tls_trust.requests_kwargs()["verify"])
        self.assertIs(kwargs["allow_redirects"], False)


def _subjects(context):
    return [dict(x[0] for x in c["subject"]).get("commonName") for c in context.get_ca_certs()]


class SmtpContextTests(TestCase):
    def test_extra_root_is_added_to_djangos_context(self):
        root = make_ca("Inspecting Proxy Root")
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path):
            context = mail.ExtraCATrustSMTPBackend(host="smtp.example.com").ssl_context
        self.assertIn("Inspecting Proxy Root", _subjects(context))
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(context.check_hostname)

    def test_vetted_address_backend_also_trusts_the_extra_root(self):
        root = make_ca("Inspecting Proxy Root")
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=root.cert_path):
            context = mail.VettedAddressSMTPBackend(host="smtp.example.com").ssl_context
        self.assertIn("Inspecting Proxy Root", _subjects(context))

    def test_unset_context_is_djangos(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=""):
            ours = mail.VettedAddressSMTPBackend(host="smtp.example.com").ssl_context
        django = SMTPEmailBackend(host="smtp.example.com").ssl_context
        self.assertEqual(ours.get_ca_certs(), django.get_ca_certs())
        self.assertEqual(ours.cert_store_stats(), django.cert_store_stats())
        self.assertEqual(ours.verify_mode, django.verify_mode)

    @override_settings(EMAIL_HOST="smtp.real.test", DEFAULT_FROM_EMAIL="noreply@visiban.test")
    def test_env_configuration_backend_class(self):
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=""):
            self.assertIs(type(mail.build_smtp_backend(mail.env_email_config())), SMTPEmailBackend)
        with override_settings(OUTBOUND_TLS_EXTRA_CA_FILE=make_ca().cert_path):
            self.assertIs(type(mail.build_smtp_backend(mail.env_email_config())), mail.ExtraCATrustSMTPBackend)

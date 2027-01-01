"""Every outbound TLS client trusts OUTBOUND_TLS_EXTRA_CA_FILE (#3001).

Security invariant "Outbound TLS trust anchors are operator-only"
(``docs/development/security-invariants.md``). This guard fails on any
non-test call site of an HTTP or SMTP client outside the files that are wired
to ``visiban.tls_trust``. A new client means: wire it to ``tls_trust``, add it
to ``WIRED`` and add a row to the rule's table.
"""

import pathlib
import re

from django.test import SimpleTestCase

BACKEND = pathlib.Path(__file__).resolve().parents[2]

CLIENT_CALL = re.compile(
    r"\brequests\.(?:get|post|put|patch|delete|head|options|request|Session)\("
    r"|\burllib3\.\w*(?:Pool|request|PoolManager|ProxyManager)\w*\("
    r"|\bsmtplib\.\w+"
    r"|\bhttpx\b|\baiohttp\b|\bhttp\.client\b|\burllib\.request\b|\burlopen\("
    r"|\bssl\.create_default_context\(|\bwrap_socket\("
    r"|\bboto3\.(?:client|resource|session|Session)\b"
)

# File -> the tls_trust function it must call. Each is the only client in its file.
WIRED = {
    "visiban/egress.py": "client_context(",  # webhook egress (urllib3, IP-pinned)
    "git_lens/providers.py": "tls_trust.requests_kwargs(",  # Git Lens provider API
    "visiban/mail.py": "tls_trust.add_extra_roots(",  # SMTP (smtplib via Django)
    "visiban/media_storage.py": "tls_trust.combined_bundle_path(",  # attachments in S3 (boto3, #1466)
    "visiban/tls_trust.py": "",  # the module itself
}

# Wired file -> the exact number of CLIENT_CALL lines it may hold (counted the same way as the
# scan below). Wiring a file must not exempt it: a second client added next to the wired one
# would otherwise pass. Raise a count only after wiring the new call site to tls_trust.
WIRED_CALL_COUNTS = {
    "visiban/egress.py": 3,  # two pool constructors + the pinned urlopen
    "git_lens/providers.py": 1,  # the one requests.get in _provider_get
    "visiban/mail.py": 7,  # SMTP subclasses + exception-class references
    "visiban/media_storage.py": 1,  # the one client factory
    "visiban/tls_trust.py": 1,  # the ssl.create_default_context() validity probe
}

# allauth's own clients go through this adapter's session, which carries verify=.
ALLAUTH_ADAPTER = ("accounts/adapter.py", "tls_trust.requests_kwargs(")

# Any import of a network client module, however it is spelled later
# (`from requests import post`, `import smtplib as s`). File -> why it may.
CLIENT_IMPORT = re.compile(
    r"^\s*(?:from|import)\s+(?:requests|httpx|aiohttp|urllib3|smtplib|imaplib|poplib|ftplib|"
    r"http\.client|urllib\.request|boto3|botocore|s3transfer)\b"
)
EXCEPTION_CLASSES_ONLY = {
    "git_lens/views.py": "catches provider fetch errors",
    "accounts/adapter.py": "catches GitLab userinfo errors; sends through get_requests_session() (#3646)",
}
IMPORT_ALLOWED = {
    **{rel: "wired" for rel in WIRED},
    **EXCEPTION_CLASSES_ONLY,
}

SKIP_PARTS = {"tests", "migrations", ".venv", "node_modules", "__pycache__"}


def _client_call_lines(text):
    """Lines of ``text`` that hold an outbound client call (comments stripped)."""
    return [
        (lineno, line)
        for lineno, line in enumerate(text.splitlines(), 1)
        if CLIENT_CALL.search(line.split("#", 1)[0])
    ]


def _source_files():
    for path in BACKEND.rglob("*.py"):
        rel = path.relative_to(BACKEND)
        if SKIP_PARTS.intersection(rel.parts) or rel.name.startswith("test_") or rel.name == "conftest.py":
            continue
        yield rel, path


class OutboundTlsCoverageTests(SimpleTestCase):
    def test_no_outbound_client_outside_the_wired_files(self):
        offenders = []
        for rel, path in _source_files():
            hits = _client_call_lines(path.read_text(errors="replace"))
            allowed = WIRED_CALL_COUNTS.get(rel.as_posix(), 0)
            if rel.as_posix() in WIRED_CALL_COUNTS and len(hits) == allowed:
                continue
            if rel.as_posix() in WIRED_CALL_COUNTS:
                offenders.append(f"{rel}: {len(hits)} client call lines, pinned at {allowed}")
            for lineno, line in hits if rel.as_posix() not in WIRED_CALL_COUNTS else []:
                offenders.append(f"{rel}:{lineno}: {line.strip()}")
        self.assertEqual(
            offenders,
            [],
            "An outbound TLS client must trust OUTBOUND_TLS_EXTRA_CA_FILE through visiban.tls_trust "
            "(#3001); wire it, then add it to WIRED and to the security-invariants rule table.",
        )

    def test_no_client_module_imported_outside_the_allowlist(self):
        offenders = []
        for rel, path in _source_files():
            if rel.as_posix() in IMPORT_ALLOWED:
                continue
            for lineno, line in enumerate(path.read_text(errors="replace").splitlines(), 1):
                if CLIENT_IMPORT.search(line):
                    offenders.append(f"{rel}:{lineno}: {line.strip()}")
        self.assertEqual(
            offenders,
            [],
            "A new network client import must be wired to visiban.tls_trust (#3001) and added to WIRED.",
        )

    def test_allowlisted_imports_are_exception_classes_only(self):
        for rel in EXCEPTION_CLASSES_ONLY:
            with self.subTest(file=rel):
                source = (BACKEND / rel).read_text()
                # The allowlist skips the whole file, so pin the one import it is for: another
                # client module, an alias or a `from requests import` would hide a call.
                imports = [line.strip() for line in source.splitlines() if CLIENT_IMPORT.search(line)]
                self.assertEqual(imports, ["import requests"])
                uses = set(re.findall(r"\brequests\.(\w+)", source))
                self.assertTrue(uses <= {"RequestException", "ConnectionError", "Timeout", "HTTPError"}, uses)

    def test_wired_files_still_call_tls_trust(self):
        for rel, needle in [*WIRED.items(), ALLAUTH_ADAPTER]:
            source = (BACKEND / rel).read_text()
            self.assertIn(needle, source, rel)

    def test_the_scan_is_not_vacuous(self):
        scanned = {rel.as_posix() for rel, _ in _source_files()}
        self.assertGreater(len(scanned), 100)
        self.assertTrue({"visiban/settings.py", "accounts/adapter.py", "webhooks/dispatch.py"} <= scanned)

    def test_the_scan_sees_a_client_call(self):
        # The pattern itself must match the shapes it is meant to catch.
        for sample in (
            "resp = requests.post(url, json=body)",
            "pool = urllib3.PoolManager()",
            "server = smtplib.SMTP(host)",
            "client = httpx.Client()",
            "ctx = ssl.create_default_context()",
            'client = boto3.client("s3")',
        ):
            self.assertRegex(sample, CLIENT_CALL)
        for sample in ("from requests import post", "import smtplib as s", "from urllib3 import PoolManager"):
            self.assertRegex(sample, CLIENT_IMPORT)

    def test_a_second_call_in_a_wired_file_is_counted(self):
        one = "resp = requests.get(url)\n"
        two = one + "other = requests.post(url)\n"
        self.assertEqual(len(_client_call_lines(one)), 1)
        self.assertEqual(len(_client_call_lines(two)), 2)
        self.assertEqual(len(_client_call_lines("# requests.get(url)\n")), 0)

    def test_wired_call_counts_cover_every_wired_file(self):
        self.assertEqual(set(WIRED_CALL_COUNTS), set(WIRED))

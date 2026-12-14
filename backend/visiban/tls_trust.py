"""Extra trust anchors for outbound TLS, supplied by the operator (#3001).

A TLS-inspecting egress proxy (Zscaler, Netskope, Palo Alto decryption and the
like) re-signs outbound HTTPS with a corporate root. ``OUTBOUND_TLS_EXTRA_CA_FILE``
names a PEM file of such roots. They are **added to** the public roots
(certifi), never put in their place, so a destination the proxy does not
inspect still verifies. Every outbound TLS client the backend runs uses them:

- webhook egress (``visiban.egress.guarded_post``) through :func:`client_context`
- allauth (OIDC / social login) and Git Lens through :func:`requests_kwargs`
- SMTP (``visiban.mail``), which adds the extra file to Django's own context
  (system store plus the extra roots; see the docs for that asymmetry)

The trust anchor is operator-only by design: an environment variable naming a
file that is read at startup. Nothing here reads a database row, a request or an
API field. Whoever controls this file can read every outbound credential, so it
must never become runtime-configurable (security invariant "Outbound TLS trust
anchors are operator-only", ``docs/development/security-invariants.md``).

No ``django.conf`` import at module level: ``settings.py`` imports
:func:`validate_bundle` while settings are still being built.
"""

from __future__ import annotations

import atexit
import contextlib
import datetime
import functools
import logging
import os
import re
import ssl
import tempfile
import threading

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from django.core.exceptions import ImproperlyConfigured

SETTING = "OUTBOUND_TLS_EXTRA_CA_FILE"

logger = logging.getLogger("visiban.tls_trust")

_PEM_CERTIFICATE = re.compile(rb"-----BEGIN CERTIFICATE-----\r?\n.*?-----END CERTIFICATE-----", re.S)
_PRIVATE_KEY = re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")

# Fixed reasons only. The file's contents never reach a message or a log line:
# an operator who pointed the setting at the wrong file (a key, a secret) must
# not see it echoed into a crash-looping pod's log.
REASON_UNREADABLE = "file is missing or unreadable"
REASON_NO_CERTIFICATE = "contains no PEM certificate"
REASON_PRIVATE_KEY = "contains a private key; it must hold CA certificates only"
REASON_UNPARSABLE = "a certificate could not be parsed"


def _fail(path: str, reason: str) -> ImproperlyConfigured:
    return ImproperlyConfigured(f"{SETTING}={path}: {reason}")


def _read_certificates(path: str) -> tuple[list[bytes], list[x509.Certificate]]:
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        raise _fail(path, REASON_UNREADABLE) from None
    if _PRIVATE_KEY.search(data):
        raise _fail(path, REASON_PRIVATE_KEY)
    blocks = _PEM_CERTIFICATE.findall(data)
    if not blocks:
        raise _fail(path, REASON_NO_CERTIFICATE)
    certificates = []
    for block in blocks:
        try:
            certificates.append(x509.load_pem_x509_certificate(block))
        except ValueError:
            raise _fail(path, REASON_UNPARSABLE) from None
    # OpenSSL must accept the same blocks, or the failure would only surface at
    # the first outbound call instead of at startup.
    try:
        ssl.create_default_context().load_verify_locations(cadata=b"\n".join(blocks).decode("ascii"))
    except (ssl.SSLError, ValueError, UnicodeDecodeError):
        raise _fail(path, REASON_UNPARSABLE) from None
    return blocks, certificates


def validate_bundle(path: str) -> list[x509.Certificate]:
    """Parse the extra-CA file, or raise ``ImproperlyConfigured``.

    Called from ``settings.py`` when the setting is set, so a missing or bad
    file stops the process at startup (daphne never runs system checks).
    """
    return _read_certificates(path)[1]


def fingerprint(certificate: x509.Certificate) -> str:
    """SHA-256 fingerprint, colon-separated hex (public data)."""
    return certificate.fingerprint(hashes.SHA256()).hex(":").upper()


def extra_ca_path() -> str | None:
    """The configured file, or ``None`` when unset (an empty value is unset)."""
    from django.conf import settings

    return getattr(settings, SETTING, "") or None


def _certifi_where() -> str | None:
    try:
        import certifi
    except ImportError:  # pragma: no cover - certifi ships with requests
        return None
    return certifi.where()


_BUILD_LOCK = threading.Lock()


def _combined_bundle(path: str, certifi_path: str | None) -> str:
    # Locked so two threads racing on first use build (and log) one bundle.
    with _BUILD_LOCK:
        return _build_combined_bundle(path, certifi_path)


@functools.lru_cache(maxsize=4)
def _build_combined_bundle(path: str, certifi_path: str | None) -> str:
    """Write certifi plus the extra roots to one private temp file, once per process.

    Keyed by both paths so a test that patches ``certifi.where`` gets its own
    bundle. The file lives in the temp dir (an ``emptyDir`` at ``/tmp`` under
    Helm's ``readOnlyRootFilesystem``) and is created ``0600`` by ``mkstemp``.
    """
    blocks, certificates = _read_certificates(path)
    public = b""
    if certifi_path:
        with open(certifi_path, "rb") as fh:
            public = fh.read()
    fd, combined = tempfile.mkstemp(prefix="visiban-outbound-ca-", suffix=".pem")
    with os.fdopen(fd, "wb") as fh:
        fh.write(public.rstrip(b"\n") + b"\n" + b"\n".join(blocks) + b"\n")
    atexit.register(_remove, combined, os.getpid())
    logger.info(
        "Outbound TLS trusts %d extra CA certificate(s) from %s in addition to the public roots; "
        "SHA-256 fingerprints: %s",
        len(certificates),
        SETTING,
        ", ".join(fingerprint(c) for c in certificates),
    )
    return combined


def _remove(path: str, owner_pid: int) -> None:
    # A forked worker inherits the atexit hook; only the process that wrote the
    # file removes it, so a worker exiting never deletes its parent's bundle.
    if os.getpid() != owner_pid:
        return
    with contextlib.suppress(OSError):
        os.unlink(path)


def combined_bundle_path() -> str | None:
    """certifi plus the extra roots as one PEM file, or ``None`` when unset."""
    path = extra_ca_path()
    if path is None:
        return None
    return _combined_bundle(path, _certifi_where())


def requests_kwargs() -> dict:
    """Keyword arguments for a ``requests`` call: ``{}`` when the setting is unset.

    An explicit ``verify=`` path wins over ``REQUESTS_CA_BUNDLE`` (``requests``
    only consults the environment when ``verify`` is ``True``), which is why the
    session is never given ``session.verify`` instead.
    """
    combined = combined_bundle_path()
    return {} if combined is None else {"verify": combined}


def client_context() -> ssl.SSLContext | None:
    """A fresh verifying client context with certifi plus the extra roots.

    ``None`` when the setting is unset, so the caller keeps its own path. A new
    context per call: urllib3 turns ``check_hostname`` off on the context it is
    given when ``assert_hostname`` is set (it matches the name itself), so a
    shared one would carry that state between pools.
    """
    combined = combined_bundle_path()
    if combined is None:
        return None
    from urllib3.util.ssl_ import create_urllib3_context

    # urllib3 defaults to CERT_REQUIRED + check_hostname; set it explicitly so
    # verification never depends on that default.
    context = create_urllib3_context()
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(cafile=combined)
    return context


def add_extra_roots(context: ssl.SSLContext) -> ssl.SSLContext:
    """Add the extra roots to an existing context (SMTP); unchanged when unset."""
    path = extra_ca_path()
    if path is not None:
        context.load_verify_locations(cadata=b"\n".join(_read_certificates(path)[0]).decode("ascii"))
    return context


def bundle_warnings(path: str, *, now: datetime.datetime | None = None) -> list[str]:
    """Human-readable problems with certificates that parsed (system-check input).

    An expired root or one that is not a CA does not stop startup, but it will
    not anchor a chain, which is almost certainly not what the operator meant.
    Messages name the fingerprint, never the PEM.
    """
    now = now or datetime.datetime.now(datetime.timezone.utc)
    problems = []
    for certificate in validate_bundle(path):
        fp = fingerprint(certificate)
        if certificate.not_valid_after_utc < now:
            problems.append(f"certificate {fp} has expired")
        try:
            is_ca = certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
        except x509.ExtensionNotFound:
            is_ca = False
        if not is_ca:
            problems.append(f"certificate {fp} is not a CA certificate (no CA:TRUE)")
    return problems

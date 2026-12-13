"""Guarded outbound HTTP to user-supplied destinations (#863).

Why this module exists
----------------------
Visiban's other outbound calls go to hosts an operator chose (SMTP) or to
fixed provider APIs (the Git Lens: GitHub, and a GitLab host the operator sets with GIT_LENS_GITLAB_URL). A webhook URL is different: any board
admin types it, and the request is made from inside the deployment's network.
Without a guard, that one text field reaches whatever the backend can reach:
the cloud metadata service, the database, an admin panel bound to localhost.

Every outbound request to a user-supplied destination therefore goes through
this module and nowhere else (security-invariants Rule 15). The guard has three
parts, and each one closes a gap the others leave open:

1. **Classify every resolved address.** :func:`classify_ip` sorts an address
   into ``global``, ``private``, ``sensitive`` or ``never``, after unwrapping
   the IPv6 forms that embed an IPv4 address (IPv4-mapped, 6to4, Teredo,
   NAT64). Unwrapping matters because ``::ffff:127.0.0.1`` is loopback with a
   different spelling. Python's ``is_global`` is not enough on its own: it
   reports multicast ``224.0.0.0/4`` and the NAT64 prefix as global.
2. **Check every record, then pin one.** :func:`resolve_destination` resolves
   all A and AAAA records and refuses the URL if *any* of them is not
   admitted, because a resolver may hand a later connection any one of them.
   :func:`guarded_post` then connects to the address it checked, not to the
   name, so a second lookup at connect time cannot return a different answer
   (DNS rebinding). TLS still verifies the certificate against the hostname:
   SNI and ``assert_hostname`` are set to the name while the socket goes to
   the pinned address.
3. **Never follow anything.** No redirects, no retries, no proxy environment
   variables (urllib3 reads none), a bounded timeout, and only the status line
   is read. A 3xx is reported as an HTTP error, not followed.

Through an operator's egress proxy (#2056)
------------------------------------------
``WEBHOOK_EGRESS_PROXY`` (see :func:`parse_proxy`) sends every delivery
through an explicit ``http://`` proxy instead of straight to the receiver. It
is opt-in and separate from ``HTTPS_PROXY``, which is still ignored: an install
that happens to export a proxy for other tools keeps delivering directly, as it
did before. The three parts above all still run, in the same order, before the
proxy is contacted. The connection then opens a ``CONNECT`` tunnel **to the
checked IP address and port**, never to the hostname, so the proxy has nothing
to resolve and DNS rebinding through the proxy's resolver is not possible. TLS
to the receiver runs end to end inside the tunnel with the same SNI and
hostname verification as a direct connection. ``http://`` destinations (only
ever allowlisted private ones) are tunneled the same way rather than forwarded
in absolute form, so the request line never carries the URL to the proxy. The
proxy's own address is the operator's choice and is not classified: it is
usually on a private network.

What the operator can open
--------------------------
``WEBHOOK_ALLOWED_PRIVATE_TARGETS`` (see :func:`parse_allowlist`) admits
specific LAN destinations such as a self-hosted n8n. Hostname and CIDR entries
admit ``private`` addresses (RFC 1918, CGNAT, IPv6 ULA). ``sensitive``
addresses (loopback, link-local, known cloud metadata endpoints) are admitted
only by an exact single-address entry, so a broad ``10.0.0.0/8`` entry cannot
open the metadata service by accident. ``never`` addresses are never admitted.

Error codes are deliberately coarse
-----------------------------------
The caller sees one of a handful of fixed codes, never exception text: an
exception message from a failed connection carries the host and sometimes the
path, which for a Slack or Zapier URL is the credential. At save time every
"you may not send there" outcome is the single code ``url_not_allowed``, so
the save endpoint does not tell a caller which internal names resolve.
"""

from __future__ import annotations

import base64
import dataclasses
import ipaddress
import socket
import ssl
import threading
import urllib.parse

import urllib3
from django.core.exceptions import ImproperlyConfigured
from urllib3.exceptions import (
    ConnectTimeoutError,
    HTTPError as Urllib3HTTPError,
    NewConnectionError,
    ReadTimeoutError,
    SSLError as Urllib3SSLError,
)

from visiban.tls_trust import client_context

# ─── Error codes (public: they reach the API as `code` / `last_error_code`) ───

INVALID_URL = "invalid_url"
URL_NOT_ALLOWED = "url_not_allowed"
CONNECTION_FAILED = "connection_failed"
TLS_ERROR = "tls_error"
TIMEOUT = "timeout"
HTTP_ERROR = "http_error"

MAX_URL_LENGTH = 2048

# ─── Address classification ──────────────────────────────────────────────────

GLOBAL = "global"
PRIVATE = "private"
SENSITIVE = "sensitive"
NEVER = "never"

_PRIVATE_NETWORKS = tuple(
    ipaddress.ip_network(n)
    for n in (
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "100.64.0.0/10",  # CGNAT (RFC 6598)
        "fc00::/7",  # IPv6 unique local (RFC 4193)
        # IPv6 site-local, deprecated by RFC 3879 but still routed internally
        # where it survives. Python calls it global, so list it explicitly.
        "fec0::/10",
    )
)

_SENSITIVE_NETWORKS = tuple(
    ipaddress.ip_network(n)
    for n in (
        "127.0.0.0/8",
        "::1/128",
        "169.254.0.0/16",
        "fe80::/10",
    )
)

# Cloud metadata and host-agent endpoints. Some sit inside a private or even a
# global range (Alibaba's is CGNAT, AWS's IPv6 one is ULA, Azure's is global),
# so they are matched by exact address before the range checks run.
_METADATA_ADDRESSES = frozenset(
    ipaddress.ip_address(a)
    for a in (
        "169.254.169.254",  # AWS, GCP, Azure, OCI, DigitalOcean
        "169.254.170.2",  # AWS ECS task metadata
        "fd00:ec2::254",  # AWS IPv6 metadata
        "100.100.100.200",  # Alibaba Cloud
        "168.63.129.16",  # Azure WireServer
    )
)

_NAT64_WELL_KNOWN = ipaddress.ip_network("64:ff9b::/96")
# RFC 8215 local-use NAT64. Its embedding of the IPv4 address depends on the
# operator's prefix length, so it cannot be unwrapped reliably: refuse it.
_NAT64_LOCAL = ipaddress.ip_network("64:ff9b:1::/48")


def _unwrap(ip: ipaddress.IPv4Address | ipaddress.IPv6Address):
    """Return the IPv4 addresses embedded in *ip*, or ``None`` if it embeds none.

    Teredo embeds two (server and client); both must pass.
    """
    if ip.version != 6:
        return None
    if ip.ipv4_mapped is not None:
        return [ip.ipv4_mapped]
    if ip.sixtofour is not None:
        return [ip.sixtofour]
    if ip.teredo is not None:
        return list(ip.teredo)
    if ip in _NAT64_WELL_KNOWN:
        return [ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)]
    return None


_RANK = {GLOBAL: 0, PRIVATE: 1, SENSITIVE: 2, NEVER: 3}


def classify_ip(value) -> str:
    """Return ``global``, ``private``, ``sensitive`` or ``never`` for an address.

    *value* is a string or an ``ipaddress`` object. An unparsable value is
    ``never``. An address that embeds IPv4 addresses gets the most restrictive
    class of the addresses it embeds, and never less restrictive than its own.
    """
    try:
        ip = value if isinstance(value, (ipaddress.IPv4Address, ipaddress.IPv6Address)) else ipaddress.ip_address(str(value).split("%", 1)[0])
    except ValueError:
        return NEVER
    if ip in _NAT64_LOCAL:
        return NEVER
    embedded = _unwrap(ip)
    if embedded is not None:
        return max((_classify_plain(e) for e in embedded), key=_RANK.__getitem__)
    return _classify_plain(ip)


def _classify_plain(ip) -> str:
    if ip in _METADATA_ADDRESSES:
        return SENSITIVE
    if any(ip in net for net in _SENSITIVE_NETWORKS):
        return SENSITIVE
    if any(ip in net for net in _PRIVATE_NETWORKS):
        return PRIVATE
    if ip.is_multicast or ip.is_unspecified or ip.is_reserved:
        return NEVER
    if ip.is_global:
        return GLOBAL
    # Everything left is special-purpose and not globally reachable:
    # 0.0.0.0/8, documentation, benchmarking, IETF protocol assignments,
    # discard-only, and the like. None of it is a legitimate webhook target.
    return NEVER


# ─── Operator allowlist ──────────────────────────────────────────────────────


class AllowlistError(ValueError):
    """An entry in ``WEBHOOK_ALLOWED_PRIVATE_TARGETS`` is unusable."""


@dataclasses.dataclass(frozen=True)
class Allowlist:
    hosts: frozenset = frozenset()
    networks: tuple = ()

    def __bool__(self):
        return bool(self.hosts or self.networks)


EMPTY_ALLOWLIST = Allowlist()


def parse_allowlist(raw) -> Allowlist:
    """Parse ``WEBHOOK_ALLOWED_PRIVATE_TARGETS`` into an :class:`Allowlist`.

    *raw* is a comma-separated string (or an iterable of entries). Each entry
    is an exact hostname, an IP address, or a CIDR. Raises
    :class:`AllowlistError` for an entry that would open something it must
    not: a ``/0``, a range that contains any address outside the private and
    sensitive ranges (a global range adds nothing and widens the meaning of
    "allowlisted" for ``http``), or a ``never`` address. ``visiban.checks``
    turns that into a system check error so a bad value fails at startup.
    """
    if raw is None:
        return EMPTY_ALLOWLIST
    entries = raw.split(",") if isinstance(raw, str) else list(raw)
    hosts = set()
    networks = []
    for entry in entries:
        entry = str(entry).strip()
        if not entry:
            continue
        candidate = entry[1:-1] if entry.startswith("[") and entry.endswith("]") else entry
        try:
            net = ipaddress.ip_network(candidate, strict=False)
        except ValueError:
            net = None
        if net is not None:
            if net.prefixlen == 0:
                raise AllowlistError(f"{entry!r}: a /0 entry admits everything")
            single = net.prefixlen == net.max_prefixlen
            if single:
                if classify_ip(net.network_address) not in (PRIVATE, SENSITIVE):
                    raise AllowlistError(
                        f"{entry!r}: only private, loopback, link-local or metadata "
                        "addresses can be allowlisted"
                    )
            elif not any(net.subnet_of(r) for r in _PRIVATE_NETWORKS + _SENSITIVE_NETWORKS if r.version == net.version):
                raise AllowlistError(
                    f"{entry!r}: the range is not entirely inside a private, loopback "
                    "or link-local range"
                )
            networks.append(net)
            continue
        host = _normalize_host(entry)
        if host is None:
            raise AllowlistError(f"{entry!r}: not a hostname, IP address or CIDR")
        hosts.add(host)
    return Allowlist(hosts=frozenset(hosts), networks=tuple(networks))


def _normalize_host(host: str) -> str | None:
    host = host.strip().rstrip(".").lower()
    if not host or len(host) > 253:
        return None
    try:
        ascii_host = host.encode("idna").decode("ascii")
    except UnicodeError:
        return None
    labels = ascii_host.split(".")
    for label in labels:
        if not label or len(label) > 63:
            return None
        if not all(c.isalnum() or c in "-_" for c in label):
            return None
    return ascii_host


def _admitted(ip, category: str, host: str, allowlist: Allowlist) -> bool:
    if category == GLOBAL:
        return True
    if category == NEVER:
        return False
    if category == SENSITIVE:
        # Only an exact single-address entry opens loopback, link-local or a
        # metadata address. A hostname or a range never does.
        return any(
            net.prefixlen == net.max_prefixlen and ip in net for net in allowlist.networks
        )
    # PRIVATE
    if host in allowlist.hosts:
        return True
    return any(ip in net for net in allowlist.networks if net.version == ip.version)


# ─── URL validation and resolution ───────────────────────────────────────────


# ``invalid_url`` sub-reasons. Each is decided from the URL text alone, with
# no DNS lookup, so naming it tells a caller nothing about the network.
REASON_HTTP = "http"  # http:// with no operator allowlist at all
REASON_CREDS = "creds"  # a user name or password in the address
REASON_FORMAT = "format"  # anything else that is not a usable https address


class EgressError(Exception):
    """A destination was refused or a delivery failed.

    ``code`` (and, for ``invalid_url``, ``reason``) is the ONLY thing a caller
    may store or return. The exception message is fixed text, never derived
    from the URL or an underlying exception.
    """

    def __init__(self, code: str, reason: str | None = None):
        super().__init__(code)
        self.code = code
        self.reason = reason


def _call_with_deadline(fn, timeout: float, on_timeout=None):
    """Run *fn* on a daemon thread and give up after *timeout* seconds.

    Returns its result or re-raises its exception. On a timeout raises
    ``EgressError(timeout)`` and abandons the thread: neither
    ``socket.getaddrinfo`` nor a per-read socket timeout bounds the WALL clock
    (a resolver or a receiver that answers one byte at a time resets the clock
    on every read). The caller is free at the deadline either way. A receiver
    that keeps sending would keep the thread alive indefinitely, so *on_timeout*
    is how a caller ends it, by closing what the thread is blocked on. Without
    one the thread ends when its per-operation timeouts fire.
    """
    box = {}

    def run():
        try:
            box["value"] = fn()
        except BaseException as exc:  # noqa: BLE001 — re-raised on the caller's thread
            box["error"] = exc

    thread = threading.Thread(target=run, name="visiban-egress", daemon=True)
    thread.start()
    thread.join(timeout)
    if thread.is_alive():
        if on_timeout is not None:
            on_timeout()
        raise EgressError(TIMEOUT)
    if "error" in box:
        raise box["error"]
    return box.get("value")


def _track_connections(pool, proxy: "EgressProxy | None" = None) -> list:
    """Record the connections *pool* opens, so a deadline can abort them.

    ``pool.close()`` only closes idle connections; one in use by a blocked
    thread is checked out of the pool and out of its reach.

    With *proxy* (#2056), each connection's socket goes to the proxy and a
    ``CONNECT`` tunnel is opened to the address the pool was built with, which
    is the checked IP, never a name. Everything the connection does after the
    tunnel is up (TLS, SNI, hostname verification, the request) is what it
    would do on a direct socket to that address.
    """
    opened = []

    class Tracked(pool.ConnectionCls):
        def connect(self):
            opened.append(self)
            if proxy is not None:
                # Remember the checked address once: urllib3 resets the tunnel
                # on close(), and by then ``host`` names the proxy, so a
                # reconnect must never tunnel to the proxy's own address.
                if not hasattr(self, "_visiban_tunnel_target"):
                    self._visiban_tunnel_target = (self.host, self.port)
                target_host, target_port = self._visiban_tunnel_target
                self.host = proxy.host
                self.port = proxy.port
                self.set_tunnel(target_host, target_port, headers=dict(proxy.headers))
            super().connect()

    pool.ConnectionCls = Tracked
    return opened


def _abort_connections(connections) -> None:
    """Shut the sockets down, which wakes a thread blocked reading from them."""
    for conn in connections:
        sock = getattr(conn, "sock", None)
        if sock is None:
            continue
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass  # Already closed: the thread is on its way out.


@dataclasses.dataclass(frozen=True)
class Destination:
    scheme: str
    host: str  # normalized hostname, or the IP literal without brackets
    port: int
    target: str  # path + query, what goes on the request line
    is_ip_literal: bool


def parse_url(url, allowlist: "Allowlist | None" = None) -> Destination:
    """Validate the syntax of a webhook URL. Raises ``EgressError(invalid_url)``.

    The error carries a ``reason``: ``creds`` for userinfo, ``http`` for an
    http:// address when the operator allowlist is empty (it can then never be
    allowed), ``format`` for everything else. None needs DNS.

    Refuses: anything but ``https`` / ``http``, userinfo, a missing or
    malformed host, a bad port, whitespace or control characters, and URLs
    longer than :data:`MAX_URL_LENGTH`. The fragment is dropped (it is never
    sent). Whether ``http`` or a low port is acceptable depends on the
    allowlist and is decided in :func:`resolve_destination`.
    """
    def bad(reason=REASON_FORMAT):
        return EgressError(INVALID_URL, reason)

    if not isinstance(url, str) or not url or len(url) > MAX_URL_LENGTH:
        raise bad()
    if any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in url):
        raise bad()
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port
    except ValueError:
        raise bad() from None
    scheme = parts.scheme.lower()
    if scheme not in ("https", "http"):
        raise bad()
    if "@" in parts.netloc or parts.username is not None or parts.password is not None:
        raise bad(REASON_CREDS)
    raw_host = parts.hostname
    # A zone id ("fe80::1%eth0") names a local interface; never valid here.
    if not raw_host or "%" in raw_host:
        raise bad()
    try:
        ipaddress.ip_address(raw_host)
        host, is_ip = raw_host, True
    except ValueError:
        if ":" in raw_host:
            raise bad() from None
        host, is_ip = _normalize_host(raw_host), False
        if host is None:
            raise bad()
    if port is None:
        port = 443 if scheme == "https" else 80
    if not 1 <= port <= 65535:
        raise bad()
    if scheme == "http" and allowlist is not None and not allowlist:
        raise bad(REASON_HTTP)
    target = parts.path or "/"
    if parts.query:
        target = f"{target}?{parts.query}"
    return Destination(scheme=scheme, host=host, port=port, target=target, is_ip_literal=is_ip)


def _resolve(host: str, port: int) -> list:
    """Every address *host* resolves to. Patched in tests; raises OSError."""
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    seen = []
    for family, _type, _proto, _canon, sockaddr in infos:
        if family not in (socket.AF_INET, socket.AF_INET6):
            continue
        ip = ipaddress.ip_address(str(sockaddr[0]).split("%", 1)[0])
        if ip not in seen:
            seen.append(ip)
    return seen


def resolve_destination(url, allowlist: Allowlist = EMPTY_ALLOWLIST, *, dns_timeout: float = 3.0):
    """Validate *url* and resolve it to admitted addresses.

    Returns ``(destination, addresses)``. Raises ``EgressError(invalid_url)``
    for a syntax problem and ``EgressError(url_not_allowed)`` for every other
    refusal: the name does not resolve, any record is not admitted, ``http``
    to a destination that is not allowlisted, or a port below 1024 other than
    443 to a destination that is not allowlisted.
    """
    dest = parse_url(url, allowlist)
    if dest.is_ip_literal:
        addresses = [ipaddress.ip_address(dest.host)]
    else:
        try:
            # Wall-clock bound: getaddrinfo has no timeout of its own.
            addresses = _call_with_deadline(lambda: _resolve(dest.host, dest.port), dns_timeout)
        except (EgressError, OSError, UnicodeError, ValueError):
            raise EgressError(URL_NOT_ALLOWED) from None
    if not addresses:
        raise EgressError(URL_NOT_ALLOWED)
    categories = [classify_ip(ip) for ip in addresses]
    for ip, category in zip(addresses, categories):
        if not _admitted(ip, category, dest.host, allowlist):
            raise EgressError(URL_NOT_ALLOWED)
    # "Allowlisted" for the http and port rules: the hostname is listed, or
    # every address is a non-global one that a listed entry admitted.
    allowlisted = dest.host in allowlist.hosts or all(c != GLOBAL for c in categories)
    if dest.scheme == "http" and not allowlisted:
        raise EgressError(URL_NOT_ALLOWED)
    if dest.port < 1024 and dest.port != 443 and not allowlisted:
        raise EgressError(URL_NOT_ALLOWED)
    return dest, addresses


def masked_url(url) -> str:
    """``host/…/last4`` for a stored URL: its host and its last four characters.

    The masked form the API returns after creation (the path or query is often
    the credential). A URL with no path beyond ``/`` shows only the host. An
    unparsable value yields ``""``.
    """
    try:
        dest = parse_url(url)
    except EgressError:
        return ""
    host = f"[{dest.host}]" if ":" in dest.host else dest.host
    rest = dest.target.rstrip("/")  # path + query, fragment already dropped
    if not rest:
        return host
    # A slash in the tail adds nothing and reads as a second separator.
    return f"{host}/…/{rest[-4:].lstrip('/')}"


# ─── Operator egress proxy (#2056) ───────────────────────────────────────────

PROXY_SETTING = "WEBHOOK_EGRESS_PROXY"

# Fixed reasons only. The value is never echoed into a message or a log line:
# it may carry a proxy password in its userinfo.
PROXY_REASON_SCHEME = (
    "the scheme must be http://; the webhook's own TLS runs end to end inside the "
    "CONNECT tunnel, and an https:// (TLS to the proxy) proxy is not supported"
)
PROXY_REASON_PORT = "name the proxy's port explicitly, as in http://proxy.internal:3128"
PROXY_REASON_FORMAT = "not a usable proxy address; use http://host:port with no path, query or fragment"


@dataclasses.dataclass(frozen=True)
class EgressProxy:
    """A parsed ``WEBHOOK_EGRESS_PROXY``: where to open the CONNECT tunnel.

    ``headers`` holds ``Proxy-Authorization`` when the URL had userinfo. It is
    kept out of ``repr`` so the credential cannot reach a log line or a test
    failure message by way of this object.
    """

    host: str
    port: int
    headers: tuple = dataclasses.field(default=(), repr=False)


def parse_proxy(raw) -> EgressProxy | None:
    """Parse ``WEBHOOK_EGRESS_PROXY``. Empty or unset is ``None`` (no proxy).

    Raises ``ImproperlyConfigured`` naming the setting and a fixed reason, never
    the value. Accepted: ``http://[user[:password]@]host:port[/]``. The port is
    required (a proxy on port 80 is rare, and a forgotten port would otherwise
    surface only as ``connection_failed`` on every delivery). A user name and
    password, percent-encoded as in any URL, become a ``Proxy-Authorization:
    Basic`` header on the CONNECT request only; they never reach the receiver.
    """
    if raw is None:
        return None
    raw = str(raw).strip()
    if not raw:
        return None

    def bad(reason=PROXY_REASON_FORMAT):
        return ImproperlyConfigured(f"{PROXY_SETTING}: {reason}")

    if len(raw) > MAX_URL_LENGTH or any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in raw):
        raise bad()
    try:
        parts = urllib.parse.urlsplit(raw)
        port = parts.port
    except ValueError:
        raise bad() from None
    if parts.scheme.lower() != "http":
        raise bad(PROXY_REASON_SCHEME)
    if parts.path not in ("", "/") or parts.query or parts.fragment or raw.endswith(("?", "#")):
        raise bad()
    raw_host = parts.hostname
    if not raw_host or "%" in raw_host:
        raise bad()
    try:
        ipaddress.ip_address(raw_host)
        host = raw_host
    except ValueError:
        if ":" in raw_host:
            raise bad() from None
        host = _normalize_host(raw_host)
        if host is None:
            raise bad()
    if port is None:
        raise bad(PROXY_REASON_PORT)
    if not 1 <= port <= 65535:
        raise bad()
    headers = ()
    if parts.username is not None:
        user = urllib.parse.unquote(parts.username)
        password = urllib.parse.unquote(parts.password or "")
        token = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
        headers = (("Proxy-Authorization", f"Basic {token}"),)
    return EgressProxy(host=host, port=port, headers=headers)


def configured_proxy() -> EgressProxy | None:
    """The proxy from settings, or ``None``. Raises ``ImproperlyConfigured``."""
    from django.conf import settings

    return parse_proxy(getattr(settings, PROXY_SETTING, ""))


# ─── The one outbound call ───────────────────────────────────────────────────


def _ca_certs():
    try:
        import certifi
    except ImportError:  # pragma: no cover - certifi ships with requests
        return None
    return certifi.where()


def guarded_post(
    url,
    body: bytes,
    headers: dict,
    *,
    allowlist: Allowlist = EMPTY_ALLOWLIST,
    connect_timeout: float = 3.0,
    total_timeout: float = 10.0,
    ca_certs: str | None = None,
    proxy: EgressProxy | None = None,
) -> int:
    """POST *body* to *url* and return the HTTP status code.

    The destination is re-validated and re-resolved on every call, then the
    connection is pinned to the first admitted address. Raises
    :class:`EgressError` with ``connection_failed`` (refused destination,
    failed lookup, refused or reset connection), ``tls_error`` or ``timeout``.
    Any status code is returned as-is, 3xx included; the caller decides what
    counts as success. The response body is never read.

    *ca_certs* overrides the CA bundle; it exists for the TLS pinning test.
    Without it, ``OUTBOUND_TLS_EXTRA_CA_FILE`` (when set) adds the operator's
    extra roots to certifi (#3001).

    *proxy* (``WEBHOOK_EGRESS_PROXY``, #2056) tunnels the connection through an
    operator's ``http://`` proxy with ``CONNECT`` to the checked address. The
    destination check, the pin and TLS verification are the same with or
    without it; a refused destination never reaches the proxy. A proxy that
    refuses the tunnel (403, 407) or cannot be reached is ``connection_failed``.
    """
    try:
        dest, addresses = resolve_destination(url, allowlist, dns_timeout=connect_timeout)
    except EgressError:
        raise EgressError(CONNECTION_FAILED) from None
    ip = str(addresses[0])
    default_port = 443 if dest.scheme == "https" else 80
    host_header = f"[{dest.host}]" if ":" in dest.host else dest.host
    if dest.port != default_port:
        host_header = f"{host_header}:{dest.port}"
    send_headers = {k: v for k, v in headers.items() if k.lower() != "host"}
    send_headers["Host"] = host_header
    timeout = urllib3.Timeout(connect=connect_timeout, total=total_timeout)
    if dest.scheme == "https":
        trust = {"ca_certs": ca_certs or _ca_certs()}
        if ca_certs is None:
            # OUTBOUND_TLS_EXTRA_CA_FILE (#3001): certifi plus the operator's
            # extra roots. Unset, ``client_context`` is None and the pool is
            # built exactly as before. Hostname checking, SNI and the IP pin
            # below are unchanged either way.
            extra_context = client_context()
            if extra_context is not None:
                trust = {"ca_certs": None, "ssl_context": extra_context}
        pool = urllib3.HTTPSConnectionPool(
            ip,
            port=dest.port,
            timeout=timeout,
            retries=False,
            maxsize=1,
            cert_reqs=ssl.CERT_REQUIRED,
            **trust,
            # SNI and certificate verification use the NAME, while the socket
            # goes to the address checked above (DNS rebinding defense).
            server_hostname=None if dest.is_ip_literal else dest.host,
            assert_hostname=dest.host,
        )
    else:
        pool = urllib3.HTTPConnectionPool(
            ip, port=dest.port, timeout=timeout, retries=False, maxsize=1,
        )
    connections = _track_connections(pool, proxy)

    def exchange():
        response = pool.urlopen(
            "POST",
            dest.target,
            body=body,
            headers=send_headers,
            retries=False,
            redirect=False,
            preload_content=False,
            assert_same_host=False,
        )
        status = int(response.status)
        response.close()
        return status

    try:
        # urllib3's total timeout bounds each socket operation, not the whole
        # exchange; the deadline caps it (one second of grace for the close).
        return _call_with_deadline(exchange, total_timeout + 1, on_timeout=lambda: _abort_connections(connections))
    except EgressError:
        raise
    except Urllib3SSLError:
        raise EgressError(TLS_ERROR) from None
    except NewConnectionError:
        # Checked before the timeout classes: urllib3 makes it a subclass of
        # ConnectTimeoutError, but a refused connection is not a timeout.
        raise EgressError(CONNECTION_FAILED) from None
    except (ConnectTimeoutError, ReadTimeoutError, socket.timeout, TimeoutError):
        raise EgressError(TIMEOUT) from None
    except (Urllib3HTTPError, OSError, ValueError):
        raise EgressError(CONNECTION_FAILED) from None
    finally:
        pool.close()

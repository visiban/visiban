import os
import re
import sys
import warnings
import zoneinfo
from urllib.parse import quote, urlparse
import environ
from django.core.exceptions import ImproperlyConfigured
from pathlib import Path

from accounts.email_confirmation import parse_email_verification as _parse_email_verification
from visiban import metrics_listener as _metrics_listener
from visiban.cookie_domain import DEFAULT_CSRF_COOKIE_NAME as _DEFAULT_CSRF_COOKIE_NAME
from visiban.cookie_domain import SHARED_CSRF_COOKIE_NAME as _SHARED_CSRF_COOKIE_NAME
from visiban.cookie_domain import parse_csrf_cookie_domain as _parse_csrf_cookie_domain
from visiban.log_format import apply_log_format, validate_log_format
from visiban.utils import normalize_app_version

# Env var rename helpers (#1873). Kept under their historical private names:
# scripts/check-api-compat.py recognizes calls to `_warn_deprecated_env_alias`
# and `_env_alias_name` in this file, and tests import them from here.
from visiban.env_aliases import env_alias_name as _env_alias_name
from visiban.env_aliases import warn_deprecated_env_alias as _warn_deprecated_env_alias


def _validate_redis_url(name: str, url: str) -> None:
    """Raise if `url` can't be parsed into a host, without echoing it (it carries the password).

    A password containing "/", "?", "#" or "[" / "]" spliced raw into the URL
    (docker-compose.prod.yml builds these from REDIS_PASSWORD) moves the host
    into the path. Nothing fails without this check — the backend just boots
    pointing at no host and every WebSocket and cache call fails later, far
    from the cause. Extracted from the settings body so it can be unit-tested
    directly instead of only via a subprocess settings reload (#987).
    """
    try:
        # urlparse itself raises on "[" / "]" in the netloc (it validates
        # them as an IPv6 literal) and its message quotes the bracketed
        # text — part of the password — so it must sit inside the try too.
        parsed = urlparse(url)
        parsed.port  # noqa: B018 — raises ValueError on a malformed port
        # An empty netloc (redis:///0) is a valid "default host" URL; a
        # netloc that yields no hostname is the broken-password case.
        bad = (
            parsed.scheme in ("redis", "rediss")
            and bool(parsed.netloc)
            and not parsed.hostname
        )
    except ValueError:
        bad = True
    if bad:
        raise ImproperlyConfigured(
            f"{name} could not be parsed into a host. If its password contains "
            "any of / ? # % [ ] or a space, percent-encode them, or generate the "
            "password with `openssl rand -hex 32`."
        )


def _apply_url_password(name: str, url: str, password: str, var: str) -> str:
    """Percent-encode `password` into `url`'s netloc; return `url` unchanged when it is empty.

    Fed by `var` (REDIS_URL_PASSWORD, or DATABASE_URL_PASSWORD, #1910), which the Helm chart sets from a Secret when
    valkey.auth.enabled is true (#1211), or for an external instance when
    externalRedis.existingSecret is set (#1361). The chart cannot encode the
    password itself when it comes from an operator-managed Secret — Helm
    never sees that Secret's contents, and Kubernetes' $(VAR) env expansion
    does no URL-encoding — so a "/" or "@" spliced in raw would split the URL
    (the #1229 class `_validate_redis_url` exists to catch). Encoding it here
    is correct for ANY password, and redis-py decodes it back on connect.

    A URL that already carries a password is refused only when
    `var` is ALSO set — never on its own. A credentialed URL
    with no `var` is how every Compose install and every
    pre-#1361 external-Redis Helm install connects, so it must keep working
    unchanged (the early return below). With both set there are two password
    sources for one connection; silently picking one would hide a
    misconfiguration (e.g. a rotated Secret that never takes effect because
    a stale URL password wins), so it fails loudly instead.

    A URL with a username but no password (``redis://visiban@host``, a
    Redis 6+ ACL user, as on managed services) is NOT two sources: the
    username stays in the URL and the password is added to it.

    Like `_validate_redis_url`, nothing here ever echoes the URL or the
    password.
    """
    if not password:
        return url
    try:
        parsed = urlparse(url)
    except ValueError:
        # Its message can quote part of the URL; see _validate_redis_url.
        parsed = None
    if parsed is None or not parsed.netloc:
        raise ImproperlyConfigured(
            f"{var} is set, but {name} has no host to apply it to."
        )
    # rpartition: the host part never contains "@", so the LAST one ends the
    # userinfo even if a (mis-encoded) username contains another.
    userinfo, at, hostport = parsed.netloc.rpartition("@")
    if at and ":" in userinfo:
        raise ImproperlyConfigured(
            f"{var} is set, but {name} already carries a password. "
            "Set the password in one place only."
        )
    # userinfo is "" without an "@", else the URL's own (already encoded) username.
    netloc = f"{userinfo}:{quote(password, safe='')}@{hostport}"
    return parsed._replace(netloc=netloc).geturl()


def _apply_redis_password(name: str, url: str, password: str) -> str:
    """Apply REDIS_URL_PASSWORD to a Redis URL; see `_apply_url_password`."""
    return _apply_url_password(name, url, password, "REDIS_URL_PASSWORD")


def _apply_database_password(url: str, password: str) -> str:
    """Apply DATABASE_URL_PASSWORD to DATABASE_URL; see `_apply_url_password` (#1910).

    The Helm chart sets DATABASE_URL_PASSWORD from the Secret named by
    postgresql.auth.existingSecret and renders DATABASE_URL without a password,
    so the password the bundled PostgreSQL was initialized with is the one the
    backend uses. When the operator supplies a complete database-url via
    secret.existingSecret the chart does not set the variable; if both reach
    the process anyway, the credentialed URL is refused rather than one source
    silently winning. Unset (Compose, every pre-#1910 install) is a no-op.
    """
    return _apply_url_password("DATABASE_URL", url, password, "DATABASE_URL_PASSWORD")


_DB_URL_ERROR = (
    "DATABASE_URL could not be parsed. If its password contains any of "
    "/ ? # % [ ] or a space, percent-encode them, or generate the password "
    "with `openssl rand -hex 32`."
)


def _load_database_url(url: str) -> dict:
    """Parse DATABASE_URL, raising ImproperlyConfigured rather than echoing a bad password.

    Same failure class as the Redis URLs above, but louder: a "/" in the
    password (docker-compose.prod.yml splices DB_PASSWORD in raw) makes the
    parser read the text before it as the port, and its ValueError quotes
    that text — a fragment of the database password, printed to the
    container log. Re-raised without the original message (`from None` also
    drops the chained traceback).

    The warnings are captured and never re-emitted: for a URL with no usable
    scheme, django-environ does not raise but warns "Engine not recognized
    from url: {config}" — the parsed dict, PASSWORD included — and returns
    {}. Extracted from the settings body so it can be unit-tested directly
    instead of only via a subprocess settings reload (#987).
    """
    try:
        with warnings.catch_warnings(record=True):
            warnings.simplefilter("always")
            db_config = environ.Env.db_url_config(url)
    except ValueError:
        raise ImproperlyConfigured(_DB_URL_ERROR) from None
    if not db_config.get("ENGINE"):
        raise ImproperlyConfigured(_DB_URL_ERROR)
    return db_config


def _apply_database_pool(db_config: dict, enabled: bool, min_size: int, max_size: int) -> dict:
    """Opt in to Django's native psycopg 3 connection pool (#1958).

    Why this exists: without it every HTTP request opens and closes its own
    PostgreSQL connection (django-environ sets no CONN_MAX_AGE). The usual
    fix, CONN_MAX_AGE > 0, suits ASGI poorly -- Django opens per-thread
    connections that are not reliably closed, and Channels WebSocket
    consumers share one DB thread per process. A psycopg pool is shared by
    all threads in the process and bounds connection count at max_size.

    Django requires CONN_MAX_AGE = 0 alongside OPTIONS["pool"]. The pool is
    per process, so the worst-case server connections are
    max_size x workers x replicas; keep that under PostgreSQL's
    max_connections.

    A no-op (with a warning that never includes connection details) for any
    engine but PostgreSQL, e.g. the SQLite test database.
    """
    if not enabled:
        return db_config
    if "postgresql" not in db_config.get("ENGINE", ""):
        warnings.warn("DATABASE_POOL is only supported with PostgreSQL; ignoring it.", stacklevel=2)
        return db_config
    if min_size < 1 or max_size < min_size:
        raise ImproperlyConfigured(
            "DATABASE_POOL_MIN_SIZE must be >= 1 and DATABASE_POOL_MAX_SIZE must be >= DATABASE_POOL_MIN_SIZE."
        )
    db_config["CONN_MAX_AGE"] = 0
    # Without this Django passes check=None to the pool, so a connection that
    # died (PostgreSQL restart, failover) is handed out and fails the request.
    db_config["CONN_HEALTH_CHECKS"] = True
    db_config["OPTIONS"] = {**db_config.get("OPTIONS", {}), "pool": {"min_size": min_size, "max_size": max_size}}
    return db_config


# Defaults for REDIS_CACHE_SOCKET_CONNECT_TIMEOUT / REDIS_CACHE_SOCKET_TIMEOUT
# (seconds). Both sit well under the 1-second Kubernetes default probe timeout,
# because the readiness view makes one cache round-trip; see
# _redis_cache_options.
REDIS_CACHE_SOCKET_CONNECT_TIMEOUT_DEFAULT = 0.5
REDIS_CACHE_SOCKET_TIMEOUT_DEFAULT = 0.5


def _redis_cache_options(connect_timeout: float, socket_timeout: float) -> dict:
    """Build the ``CACHES["default"]["OPTIONS"]`` that bound every cache call (#1465).

    Why this exists: redis-py's socket timeouts default to None, i.e. block
    for as long as the kernel lets a connect or a read hang. A Valkey that
    REFUSES connections fails fast, but one that is black-holed (a dropped
    route, a firewall drop, a node that vanished without a RST) blocked every
    ``cache.get`` for over 6 seconds when measured, and up to the OS connect
    timeout in general. That defeats the #1465 outage handling twice over:
    the throttles and SiteSetting reads in visiban/cache_outage.py and
    accounts.models only degrade when redis-py RAISES, and the readiness
    probe (1-second default timeout under Kubernetes) timed out instead of
    reporting ``degraded``. With a bounded socket, a black hole raises
    ``redis.exceptions.TimeoutError`` (one of CACHE_OUTAGE_ERRORS) after the
    timeout.

    Applies to the Django cache only, not the Channels layer: channels_redis
    holds blocking reads open on purpose (BZPOPMIN for up to its
    ``brpop_timeout``), so a sub-second socket timeout there would cut off
    healthy WebSocket receive loops. A Channels outage does not touch REST
    traffic or readiness.

    redis-py 5.x does not retry by default, so one cache call costs at most
    one timeout. Values must be positive: zero would mean "no wait" to the
    kernel and None (unbounded) is the bug this function exists to remove.
    """
    if connect_timeout <= 0 or socket_timeout <= 0:
        raise ImproperlyConfigured(
            "REDIS_CACHE_SOCKET_CONNECT_TIMEOUT and REDIS_CACHE_SOCKET_TIMEOUT must be positive numbers of seconds."
        )
    return {"socket_connect_timeout": connect_timeout, "socket_timeout": socket_timeout}


# Detect when running under `manage.py test` or pytest so we can substitute
# fast in-process backends for Redis-backed services. This avoids requiring a
# running Redis instance just to run the test suite locally.
_TESTING = (
    (len(sys.argv) > 1 and sys.argv[1] == "test")
    or "pytest" in sys.modules
)

BASE_DIR = Path(__file__).resolve().parent.parent

env = environ.Env(
    DEBUG=(bool, False),
)
_env_file = BASE_DIR / ".env"
if _env_file.exists():
    environ.Env.read_env(_env_file)


def _secret_env(name, default=None):
    """Read a secret-backed env var verbatim, bypassing django-environ's proxy rule.

    ``env()`` treats a value starting with ``$`` as a reference to another
    variable and silently substitutes that variable's value (or ""), mangling
    any secret that merely begins with ``$`` (#1362; same class as #1211's
    REDIS_URL_PASSWORD). Reading ``os.environ`` directly uses the value as-is.
    With no default a missing variable raises, matching ``env()``.
    """
    try:
        return os.environ[name]
    except KeyError:
        if default is None:
            raise ImproperlyConfigured(f"Set the {name} environment variable") from None
        return default


SECRET_KEY = _secret_env("DJANGO_SECRET_KEY")
DEBUG = env("DEBUG")

# Reject placeholder secret keys in production. This guard fires at startup so a
# misconfigured deploy fails immediately rather than running silently with a known
# weak key that could allow session forgery or cookie tampering.
_INSECURE_SECRET_KEYS = {"change-me-in-production", ""}
if not DEBUG and SECRET_KEY in _INSECURE_SECRET_KEYS:
    raise ImproperlyConfigured(
        "DJANGO_SECRET_KEY must be set to a secure random value. "
        'Generate one with: python -c "import secrets; print(secrets.token_hex(50))"'
    )
ALLOWED_HOSTS = env.list("ALLOWED_HOSTS", default=["localhost", "127.0.0.1"])

# Django system-check IDs the operator has deliberately accepted (#1698), e.g.
# "accounts.W001,accounts.W002". The check hints tell operators to silence an
# accepted warning via SILENCED_SYSTEM_CHECKS, which Compose/Helm installs
# could not do without editing code. Default empty so no check is silenced
# unless asked. Entries are stripped so "a, b" works; blanks are dropped so a
# trailing comma or an empty Helm value cannot add a "" entry.
SILENCED_SYSTEM_CHECKS = [c.strip() for c in env.list("SILENCED_SYSTEM_CHECKS", default=[]) if c.strip()]

# Resolve OIDC env vars early so INSTALLED_APPS and SOCIALACCOUNT_PROVIDERS
# both reference the same computed flag instead of calling env() twice.
_OIDC_CLIENT_ID = _secret_env("OIDC_CLIENT_ID", default="")
# OIDC_CLIENT_SECRET is the canonical name (consistent with GOOGLE_CLIENT_SECRET,
# GITHUB_CLIENT_SECRET, etc.).
_OIDC_CLIENT_SECRET = _secret_env("OIDC_CLIENT_SECRET", default="")
# Warn operators still setting the pre-1.1 alias: the old name is no longer
# read, so an unrenamed OIDC_SECRET silently deactivates SSO (#894, #1047).
_warn_deprecated_env_alias("OIDC_SECRET", "OIDC_CLIENT_SECRET", removed=True)
_OIDC_SERVER_URL = env("OIDC_SERVER_URL", default="")
# True when all three OIDC env vars are present. The provider app is only
# registered in INSTALLED_APPS and SOCIALACCOUNT_PROVIDERS when this is True
# so that allauth does not attempt discovery with an empty server_url.
_OIDC_ENABLED = bool(_OIDC_CLIENT_ID and _OIDC_CLIENT_SECRET and _OIDC_SERVER_URL)

# Issue Board Lens (experiment) — render a public GitHub/GitLab repo's issues as
# a read-only Visiban board. Off by default so operators who don't use it never
# expose the surface area; the app and its routes stay dormant when False.
GIT_LENS_ENABLED = env.bool("GIT_LENS_ENABLED", default=False)
# How many 100-issue pages one lens fetch may read (#1580). The default of 3 keeps
# the historical 300-issue cap; git_lens.providers clamps the value to 1-10 so a
# typo can neither disable the lens nor make one fetch unbounded. Raising it scales
# the per-fetch outbound-call bound and the fetch lock TTL with it (git_lens.views).
# Read as a string on purpose: env.int would refuse to boot on a non-number, and
# clamp_max_pages turns any unusable value into the default instead.
GIT_LENS_MAX_PAGES = env.str("GIT_LENS_MAX_PAGES", default="3")
# Optional instance-level GitLab token and self-managed base URL (#1645). Unset,
# the lens reads gitlab.com anonymously exactly as before. The token should be a
# read_api token for a dedicated service account; git_lens.providers sends it only
# to GIT_LENS_GITLAB_URL's host, and only for projects that are public. The URL is
# env-only (never a board setting) so no board admin can choose where the token
# goes, and a bad value refuses to boot rather than surfacing later as a 502.
GIT_LENS_GITLAB_TOKEN = env.str("GIT_LENS_GITLAB_TOKEN", default="")
# Instance-wide ceiling on GitLab lens fetches in token mode (#3147): at most this
# many fetches per 5-minute window across every user and repository, while
# GIT_LENS_GITLAB_TOKEN is set. Each fetch is at most 9 outbound calls. 0 (the
# default) means no instance ceiling, only the per-user budgets, as before. It
# bounds what the whole instance can charge to the token's rate bucket, which on
# gitlab.com Free may be shared with the operator's own top-level group.
GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET = env.int("GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET", default=0)
if GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET < 0:
    raise ImproperlyConfigured("GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET must be 0 (off) or a positive integer.")
from git_lens.gitlab_url import InvalidGitLabURL as _InvalidGitLabURL  # noqa: E402
from git_lens.gitlab_url import normalize_gitlab_base_url as _normalize_gitlab_base_url  # noqa: E402

try:
    GIT_LENS_GITLAB_URL = _normalize_gitlab_base_url(env.str("GIT_LENS_GITLAB_URL", default=""))
except _InvalidGitLabURL as _exc:
    raise ImproperlyConfigured(str(_exc)) from None

# MCP (Model Context Protocol) server — exposes Visiban boards to AI agents
# over the Streamable HTTP transport at /mcp (#511). Off by default: it is a
# new network-reachable transport, and an install that upgrades should not
# acquire that surface without opting in. When False the ASGI mount is skipped
# entirely, so /mcp does not exist and the MCP SDK is never imported.
MCP_SERVER_ENABLED = env.bool("MCP_SERVER_ENABLED", default=False)

# Refuse personal access tokens created before 1.2 (scopes IS NULL) with a 401,
# on REST and MCP alike (#1571). Off in 1.3, the notice release; the default is
# planned to flip to on in 1.4.0, and setting it to false will keep the old
# behavior until 2.0. See docs/features/personal-access-tokens.md.
PAT_REFUSE_LEGACY_TOKENS = env.bool("PAT_REFUSE_LEGACY_TOKENS", default=False)

# Operational metrics for Prometheus (#1467), served by visiban/metrics_listener.py
# on a port of their own. Off by default: no listener, and prometheus_client is
# never imported. On without a usable token refuses to start. The autostart flag
# is not an env var: tests import visiban.asgi and must never bind a port.
METRICS_ENABLED = _metrics_listener.parse_enabled(env.str("METRICS_ENABLED", default="false"))
METRICS_TOKEN = _metrics_listener.validate_token(_secret_env("METRICS_TOKEN", default=""), METRICS_ENABLED)
METRICS_PORT = _metrics_listener.parse_port(env.str("METRICS_PORT", default="9464"), METRICS_ENABLED)
METRICS_LISTENER_AUTOSTART = not _TESTING

# gc.freeze() after startup in visiban/asgi.py and visiban/wsgi.py (#3008): moves
# the ~190,000 objects created at import out of every full garbage collection, the
# ~35-60ms pause behind the nightly load test's card_search tail. Off under the
# test runner, because many tests import visiban.asgi and freezing would pin that
# process's heap; on everywhere else. The env var overrides either default.
GC_FREEZE_AFTER_STARTUP = env.bool("GC_FREEZE_AFTER_STARTUP", default=not _TESTING)

# Host allowlist for the MCP transport's DNS-rebinding protection. Defaults to
# ALLOWED_HOSTS; set this explicitly when ALLOWED_HOSTS is "*", which cannot
# serve as a rebinding allowlist (see mcp_server/server.py).
MCP_ALLOWED_HOSTS = env.list("MCP_ALLOWED_HOSTS", default=[])

INSTALLED_APPS = [
    # Must precede django.contrib.auth: its management commands (changepassword)
    # replace the built-in ones, and the first app providing a name wins.
    "operator_commands",
    "daphne",
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.sites",
    "django.contrib.postgres",
    # Third-party
    "channels",
    "rest_framework",
    "rest_framework.authtoken",
    "corsheaders",
    "django_filters",
    "allauth",
    "allauth.account",
    "allauth.socialaccount",
    "allauth.socialaccount.providers.google",
    "allauth.socialaccount.providers.github",
    "allauth.socialaccount.providers.gitlab",
    # openid_connect is only registered when all three OIDC env vars are set
    # (_OIDC_ENABLED, computed above). Registering the app without a valid
    # configuration causes allauth startup errors on discovery, so the guard
    # here keeps INSTALLED_APPS in sync with SOCIALACCOUNT_PROVIDERS below.
    *([
        "allauth.socialaccount.providers.openid_connect",
    ] if _OIDC_ENABLED else []),
    "dj_rest_auth",
    "dj_rest_auth.registration",
    "drf_spectacular",
    # Local
    "accounts",
    "boards",
    "groups",
    # Outbound webhooks (#863). Always installed (tables exist on every
    # install); WEBHOOKS_ENABLED gates it at runtime.
    "webhooks",
    # Issue Board Lens — only registered when the experiment flag is on, mirroring
    # the OIDC conditional-app pattern above so dormant code loads no tables/routes.
    *(["git_lens"] if GIT_LENS_ENABLED else []),
    # MCP server — registered only when the flag is on, mirroring the
    # conditional-app pattern above. The app holds no models (MCP callers
    # authenticate with accounts.PersonalAccessToken), so it adds no tables.
    *(["mcp_server"] if MCP_SERVER_ENABLED else []),
]

MIDDLEWARE = [
    # Drops X-Forwarded-For from a peer outside TRUSTED_PROXY_RANGES. First, so
    # nothing below reads it.
    "visiban.middleware.TrustedProxyMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    # Hands HEAD to everything below as the GET of the same URL. Before any
    # middleware that reads request.method (accounts.E011), after WhiteNoise,
    # which answers HEAD for static files itself.
    "visiban.middleware.HeadAsGetMiddleware",
    # Refuses a charset (utf-7) that decodes to a lone surrogate (#2120). After
    # Security/CORS so the 400 carries their headers; before anything reads GET/POST.
    "visiban.middleware.RequestCharsetMiddleware",
    # Restrict /admin/ to loopback (or DJANGO_ADMIN_ALLOWED_IPS) in production.
    # Placed early so the check runs before session/auth processing.
    "visiban.middleware.AdminIPRestrictionMiddleware",
    # Hosted-demo write fence (#1179). Deliberately EARLIER than
    # MaintenanceModeMiddleware and ahead of session/auth/CSRF: it refuses
    # everyone (a site admin included), so it needs no request.user, and its
    # process_view hook — where the allowlist decision is made, because it
    # needs the resolved view_name — then runs before CsrfViewMiddleware's, so
    # a refused request does no session, CSRF or database work. A no-op unless
    # DEMO_MODE is on. See visiban/demo.py.
    "visiban.middleware.DemoModeMiddleware",
    # allauth's sign-in views accept GET, HEAD and POST only. Before
    # CsrfViewMiddleware, so other methods get the 405.
    "visiban.middleware.SignInMethodsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    # Immediately after SessionMiddleware: with the cache-only session engine,
    # a cache outage answers a retryable 503 and keeps the session cookie,
    # instead of reading as "no session" (a 401 that signs the web app user
    # out and deletes the cookie). A no-op for every other engine. See
    # visiban/sessions.py (#2143).
    "visiban.middleware.SessionOutageMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    # Names the account on the answer nginx asks for before a large upload.
    # After AuthenticationMiddleware: it reads request.user.
    "visiban.middleware.UploadAccountMiddleware",
    # A no-op unless CSRF_COOKIE_DOMAIN is, or recently was, set (#3579).
    "visiban.middleware.CsrfCookieDomainMiddleware",
    # Instance-wide read-only mode (#783). Must come AFTER
    # AuthenticationMiddleware, because the site-admin exemption reads
    # request.user, and is placed ahead of the allauth/session bookkeeping
    # below so a request that is about to be rejected does not first do that
    # work.
    #
    # Note that during maintenance a write that would also have failed CSRF
    # gets 503 rather than 403: CSRF is enforced in CsrfViewMiddleware's
    # process_view hook, which runs after every middleware's pre-view phase,
    # and this middleware short-circuits before that. Harmless — both are
    # refusals — but do not "fix" the ordering on the assumption that moving
    # this earlier or later changes it. It does not.
    "visiban.middleware.MaintenanceModeMiddleware",
    # Forced password/username change gate for the session-based HTML
    # surfaces, /accounts/ (allauth) and /admin/ (#1551). Needs request.user,
    # so it comes after AuthenticationMiddleware; the accounts.E005 system
    # check fails startup if a later include drops or reorders it (#1561).
    "visiban.middleware.PendingAccountActionMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "allauth.account.middleware.AccountMiddleware",
    # The per-address limit on provider sign-ins started at allauth's own login
    # URL, shared with the API's start. After CsrfViewMiddleware, so a refused
    # request spends nothing, and before the invite middleware below.
    "accounts.middleware.ProviderStartLimitMiddleware",
    # Carry an invite token into a provider sign-in started at allauth's own
    # login URL, so the SocialRegistrationAdapter can validate it on the
    # callback. After CsrfViewMiddleware: a refused request starts nothing.
    "accounts.middleware.OAuthInviteTokenMiddleware",
    # Deprecation and Link headers on responses to a pre-1.2 (unscoped) personal
    # access token (#1571). Only reads a flag PATAuthentication sets.
    "accounts.middleware.LegacyTokenDeprecationMiddleware",
]

ROOT_URLCONF = "visiban.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        # Visiban's own allauth pages and 429.html (#3656). DIRS rather than an
        # app's templates/ because allauth is listed before the project's apps.
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "visiban.wsgi.application"
ASGI_APPLICATION = "visiban.asgi.application"

if _TESTING:
    # Use in-process backends when running the test suite so that a local Redis
    # instance is not required. Tests that specifically need to verify broadcast
    # or cache behaviour still work correctly because InMemoryChannelLayer and
    # LocMemCache implement the same interfaces as the Redis-backed versions.
    CHANNEL_LAYERS = {
        "default": {
            "BACKEND": "channels.layers.InMemoryChannelLayer",
        },
    }
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        }
    }
else:
    _REDIS_URL = env("REDIS_URL", default="redis://localhost:6379/0")
    _REDIS_CACHE_URL = env("REDIS_CACHE_URL", default="redis://localhost:6379/1")
    # Helm's bundled Valkey with valkey.auth.enabled (#1211), or an external
    # instance with externalRedis.existingSecret (#1361): the password arrives
    # separately and is percent-encoded into both URLs here. Unset everywhere
    # else (Compose, and Helm installs that keep the password in
    # externalRedis.url, embed it in the URLs themselves).
    # os.environ, NOT env(): django-environ treats a value starting with "$"
    # as a reference to another variable and substitutes it (an unset one
    # becomes ""), so a password like "$Sekrit" was silently dropped and the
    # backend connected without one. The password must be read verbatim.
    _REDIS_URL_PASSWORD = os.environ.get("REDIS_URL_PASSWORD", "")  # pragma: no cover - this whole `else` branch only runs outside the test suite
    _REDIS_URL = _apply_redis_password("REDIS_URL", _REDIS_URL, _REDIS_URL_PASSWORD)  # pragma: no cover - see above; _apply_redis_password itself is covered directly in test_connection_url_guard.py
    _REDIS_CACHE_URL = _apply_redis_password("REDIS_CACHE_URL", _REDIS_CACHE_URL, _REDIS_URL_PASSWORD)  # pragma: no cover - see above
    # Fail at startup on an unparseable host, and never echo the URL: it
    # carries the password. See _validate_redis_url's docstring above.
    for _name, _url in (("REDIS_URL", _REDIS_URL), ("REDIS_CACHE_URL", _REDIS_CACHE_URL)):
        _validate_redis_url(_name, _url)
    CHANNEL_LAYERS = {
        "default": {
            "BACKEND": "channels_redis.core.RedisChannelLayer",
            "CONFIG": {
                "hosts": [_REDIS_URL],
            },
        },
    }
    # Cache — uses REDIS_CACHE_URL (db 1 by default) to keep it separate from
    # Channels (db 0). Set REDIS_CACHE_URL explicitly if your Redis host differs
    # from REDIS_URL or you want to use the same DB (which is fine for dev).
    CACHES = {
        "default": {
            # Django's RedisCache storing JSON; see visiban/cache_format.py.
            "BACKEND": "visiban.cache_format.JSONRedisCache",
            "LOCATION": _REDIS_CACHE_URL,
            # Bounded sockets so a black-holed Valkey raises instead of
            # hanging every request (#1465); see _redis_cache_options.
            "OPTIONS": _redis_cache_options(
                env.float("REDIS_CACHE_SOCKET_CONNECT_TIMEOUT", default=REDIS_CACHE_SOCKET_CONNECT_TIMEOUT_DEFAULT),
                env.float("REDIS_CACHE_SOCKET_TIMEOUT", default=REDIS_CACHE_SOCKET_TIMEOUT_DEFAULT),
            ),
        }
    }

# Same failure class as the Redis URLs above, but louder — see
# _load_database_url's docstring above.
# os.environ, NOT env(), for the password: django-environ would substitute a
# value starting with "$" (see REDIS_URL_PASSWORD above).
_DEFAULT_DB = _load_database_url(
    _apply_database_password(env("DATABASE_URL"), os.environ.get("DATABASE_URL_PASSWORD", ""))
)
# Opt-in PostgreSQL connection pool, off by default so existing installs keep
# their per-request connections (#1958). See _apply_database_pool.
_DEFAULT_DB = _apply_database_pool(
    _DEFAULT_DB,
    env.bool("DATABASE_POOL", default=False),
    env.int("DATABASE_POOL_MIN_SIZE", default=2),
    env.int("DATABASE_POOL_MAX_SIZE", default=10),
)

DATABASES = {
    "default": _DEFAULT_DB,
}

AUTH_USER_MODEL = "accounts.User"

# The single source of truth for Visiban's password-length policy (#1258).
# Enforced through MinimumLengthValidator below, so it applies to EVERY path
# that runs AUTH_PASSWORD_VALIDATORS: registration and invite-accept (allauth's
# clean_password), password-reset confirm and dj-rest-auth's password/change/
# (Django's SetPasswordForm), /auth/change-password/, admin-created accounts,
# the Django admin's set-password form and createsuperuser. Before #1258 the
# validator ran with Django's default of 8, so only the endpoints that also
# hard-coded 12 enforced the documented policy. Validators run only when a
# password is *set* — existing accounts with a shorter password still log in
# and are asked for 12+ characters only the next time they change it.
PASSWORD_MIN_LENGTH = 12

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
        "OPTIONS": {"min_length": PASSWORD_MIN_LENGTH},
    },
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

# The zone that decides what "today" is for date-based card signals (overdue,
# due soon, auto health; #2312). Separate from TIME_ZONE on purpose: Django's
# TIME_ZONE also drives timestamp rendering and the scheduler, and changing its
# meaning would shift existing installs. Default UTC keeps today's behavior.
# An unknown zone fails at startup rather than silently falling back to UTC,
# which would leave an operator believing their zone was applied.
INSTANCE_TIMEZONE = env("INSTANCE_TIMEZONE", default="UTC").strip() or "UTC"
try:
    zoneinfo.ZoneInfo(INSTANCE_TIMEZONE)
except (zoneinfo.ZoneInfoNotFoundError, ValueError) as _tz_exc:
    raise ImproperlyConfigured(
        f"INSTANCE_TIMEZONE={INSTANCE_TIMEZONE!r} is not a valid IANA time zone "
        "name (for example 'UTC', 'America/Los_Angeles', 'Asia/Tokyo')."
    ) from _tz_exc

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"


def _validate_media_s3(
    *, required: bool, bucket: str, region: str, endpoint_url: str, access_key_id: str, secret_access_key: str
) -> dict:
    """Check the ``MEDIA_S3_*`` values and return them as settings (#1466).

    Every message names the variable and never its value: an endpoint can hold
    a password someone typed into it, and a key pasted into the wrong variable
    must not be echoed into a crash-looping pod's log.

    The values are checked whenever a bucket is set, not only when attachments
    are served from it, so ``copy_media_to_object_storage`` can run before the
    switch. No network call is made: an object store that is down must not stop
    Visiban from starting.
    """
    if not bucket:
        if required:
            raise ImproperlyConfigured("MEDIA_S3_BUCKET is required when MEDIA_STORAGE is s3.")
        return {
            "MEDIA_S3_BUCKET": "", "MEDIA_S3_REGION": "", "MEDIA_S3_ENDPOINT_URL": "",
            "MEDIA_S3_ACCESS_KEY_ID": "", "MEDIA_S3_SECRET_ACCESS_KEY": "",
        }
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{1,253}[A-Za-z0-9]", bucket):
        raise ImproperlyConfigured("MEDIA_S3_BUCKET must be a bucket name only, not a URL, an ARN or a path.")
    if endpoint_url:
        try:
            parts = urlparse(endpoint_url)
            valid = (
                parts.scheme in ("http", "https")
                and bool(parts.hostname)
                and "@" not in parts.netloc
                and not re.search(r"[?#\s\x00-\x1f\x7f]", endpoint_url)
                and (parts.port is None or parts.port > 0)
            )
        except ValueError:
            valid = False
        if not valid:
            raise ImproperlyConfigured(
                "MEDIA_S3_ENDPOINT_URL must be an http:// or https:// URL with a host and no user name, "
                "password, query or fragment."
            )
    elif not region:
        raise ImproperlyConfigured("MEDIA_S3_REGION is required when MEDIA_S3_ENDPOINT_URL is not set.")
    region = region or "us-east-1"
    if not re.fullmatch(r"[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?", region):
        raise ImproperlyConfigured("MEDIA_S3_REGION must be a region name such as us-east-1.")
    if bool(access_key_id) != bool(secret_access_key):
        raise ImproperlyConfigured(
            "Set both MEDIA_S3_ACCESS_KEY_ID and MEDIA_S3_SECRET_ACCESS_KEY, or neither to use the "
            "AWS default credential chain."
        )
    for name, value in (
        ("MEDIA_S3_ACCESS_KEY_ID", access_key_id), ("MEDIA_S3_SECRET_ACCESS_KEY", secret_access_key),
    ):
        # A trailing newline in a mounted secret would otherwise fail on every request.
        if re.search(r"[\s\x00-\x1f\x7f]", value):
            raise ImproperlyConfigured(f"{name} must not contain spaces or line breaks.")
    return {
        "MEDIA_S3_BUCKET": bucket, "MEDIA_S3_REGION": region, "MEDIA_S3_ENDPOINT_URL": endpoint_url,
        "MEDIA_S3_ACCESS_KEY_ID": access_key_id, "MEDIA_S3_SECRET_ACCESS_KEY": secret_access_key,
    }


# Where card attachments are stored (#1466, ADR 0035): the local media directory,
# or one S3-compatible bucket shared by every replica. Matched exactly, because
# scripts/backup.sh compares the same variable to decide whether to skip media.
MEDIA_STORAGE = env("MEDIA_STORAGE", default="") or "local"
if MEDIA_STORAGE not in ("local", "s3"):
    raise ImproperlyConfigured("MEDIA_STORAGE must be local or s3.")
_media_s3 = _validate_media_s3(
    required=MEDIA_STORAGE == "s3",
    bucket=env("MEDIA_S3_BUCKET", default=""),
    region=env("MEDIA_S3_REGION", default=""),
    endpoint_url=env("MEDIA_S3_ENDPOINT_URL", default=""),
    access_key_id=_secret_env("MEDIA_S3_ACCESS_KEY_ID", default=""),
    secret_access_key=_secret_env("MEDIA_S3_SECRET_ACCESS_KEY", default=""),
)
MEDIA_S3_BUCKET = _media_s3["MEDIA_S3_BUCKET"]
MEDIA_S3_REGION = _media_s3["MEDIA_S3_REGION"]
MEDIA_S3_ENDPOINT_URL = _media_s3["MEDIA_S3_ENDPOINT_URL"]
MEDIA_S3_ACCESS_KEY_ID = _media_s3["MEDIA_S3_ACCESS_KEY_ID"]
MEDIA_S3_SECRET_ACCESS_KEY = _media_s3["MEDIA_S3_SECRET_ACCESS_KEY"]

STORAGES = {
    "default": {
        "BACKEND": (
            "visiban.media_storage.S3MediaStorage"
            if MEDIA_STORAGE == "s3"
            else "django.core.files.storage.FileSystemStorage"
        ),
    },
    "staticfiles": {
        "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
    },
}
WHITENOISE_USE_FINDERS = DEBUG  # serve un-collected files in development only

MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"

# Maximum upload size. Operators can override via MAX_UPLOAD_SIZE_BYTES env var.
MAX_UPLOAD_SIZE = env.int("MAX_UPLOAD_SIZE_BYTES", default=10 * 1024 * 1024)

# Per-card attachment quotas (#2007). Before 1.3 the only limits were
# MAX_UPLOAD_SIZE per file and the generic `user` throttle, so one collaborator
# could fill the media volume for every board on the instance. The defaults are
# deliberately generous so an existing install keeps working: 100 files and
# 1 GiB per card (at the default 10 MB file cap the count is reached first; the
# byte quota starts to matter once MAX_UPLOAD_SIZE_BYTES is raised). 0 turns a
# quota off. Enforced under the card row lock in CardViewSet.attachments, so two
# concurrent uploads cannot both take the last slot.
ATTACHMENT_MAX_PER_CARD = env.int("ATTACHMENT_MAX_PER_CARD", default=100)
ATTACHMENT_MAX_BYTES_PER_CARD = env.int("ATTACHMENT_MAX_BYTES_PER_CARD", default=1024 * 1024 * 1024)
if ATTACHMENT_MAX_PER_CARD < 0 or ATTACHMENT_MAX_BYTES_PER_CARD < 0:
    raise ImproperlyConfigured(
        "ATTACHMENT_MAX_PER_CARD and ATTACHMENT_MAX_BYTES_PER_CARD must be 0 (no limit) or a positive number."
    )

# Per-board and instance-wide byte budgets for stored card files (#2418). The
# per-card quotas above bound one card; these bound what one board, and the
# whole site, may store, so files spread over many cards cannot fill the media
# volume either. Both default to 0 (no limit): an existing install keeps
# working until the operator sizes them to its volume. Only file bytes count
# (text content is bounded per row and per card). Enforced by
# boards.services.storage_budget under advisory locks, so two uploads racing
# for a board's or the site's last bytes cannot both succeed.
ATTACHMENT_MAX_BYTES_PER_BOARD = env.int("ATTACHMENT_MAX_BYTES_PER_BOARD", default=0)
ATTACHMENT_MAX_BYTES_PER_INSTANCE = env.int("ATTACHMENT_MAX_BYTES_PER_INSTANCE", default=0)
if ATTACHMENT_MAX_BYTES_PER_BOARD < 0 or ATTACHMENT_MAX_BYTES_PER_INSTANCE < 0:
    raise ImproperlyConfigured(
        "ATTACHMENT_MAX_BYTES_PER_BOARD and ATTACHMENT_MAX_BYTES_PER_INSTANCE must be 0 (no limit) or a positive number."
    )

# Analytics limits (#2428): every flow/analytics request is admitted through
# boards.services.analytics_admission. ANALYTICS_MAX_CONCURRENT is how many
# run at once in one server process; ANALYTICS_MAX_MOVEMENTS is how many
# movement rows one request may hold in memory before it is refused with
# `analytics_too_large` (rows a pass folds and drops card by card count
# against a fixed multiple of it, analytics_admission.STREAMED_ROWS_MULTIPLE). Size a pod as: baseline memory + ANALYTICS_MAX_CONCURRENT
# x one request's peak at ANALYTICS_MAX_MOVEMENTS < the pod's memory limit
# (docs/administration/limits-analytics.md). Unlike the ATTACHMENT_MAX_* quotas,
# 0 is not "no limit": there is no off switch, and 0, a negative number or a
# non-integer stops startup. Blank keeps the default. ANALYTICS_MAX_SECONDS
# bounds how long one admitted request runs (deadline checks between queries
# and row chunks, and a PostgreSQL statement_timeout of the time left); past
# it the request is refused with `analytics_timeout` and its slot freed.
from visiban.analytics_limits import (  # noqa: E402
    DEFAULT_ANALYTICS_MAX_CONCURRENT as _DEFAULT_ANALYTICS_MAX_CONCURRENT,
    DEFAULT_ANALYTICS_MAX_MOVEMENTS as _DEFAULT_ANALYTICS_MAX_MOVEMENTS,
    DEFAULT_ANALYTICS_MAX_SECONDS as _DEFAULT_ANALYTICS_MAX_SECONDS,
    parse_positive_int as _parse_positive_int,
)

ANALYTICS_MAX_CONCURRENT = _parse_positive_int(
    os.environ.get("ANALYTICS_MAX_CONCURRENT"), name="ANALYTICS_MAX_CONCURRENT",
    default=_DEFAULT_ANALYTICS_MAX_CONCURRENT,
)
ANALYTICS_MAX_MOVEMENTS = _parse_positive_int(
    os.environ.get("ANALYTICS_MAX_MOVEMENTS"), name="ANALYTICS_MAX_MOVEMENTS",
    default=_DEFAULT_ANALYTICS_MAX_MOVEMENTS,
)
ANALYTICS_MAX_SECONDS = _parse_positive_int(
    os.environ.get("ANALYTICS_MAX_SECONDS"), name="ANALYTICS_MAX_SECONDS",
    default=_DEFAULT_ANALYTICS_MAX_SECONDS,
)

# Per-card caps on comments and checklist items (#2376), the follow-up to the
# attachment quotas above: without them one member (or a leaked token) could
# grow a single card's comments or checklist without bound, and with it the
# card detail response and every change-feed row that copies the card. The
# defaults are far above normal use so an existing install keeps working; 0
# turns a cap off. Only new rows are refused (a card already over a cap keeps
# what it has). Enforced under the card row lock in CardViewSet.comments and
# CardViewSet.checklist, so two concurrent creates cannot both take the last
# slot. Board import is not capped: it fills a board it is creating, and
# Django admin adds are not capped either (site admins only).
COMMENT_MAX_PER_CARD = env.int("COMMENT_MAX_PER_CARD", default=1000)
CHECKLIST_MAX_ITEMS_PER_CARD = env.int("CHECKLIST_MAX_ITEMS_PER_CARD", default=500)
if COMMENT_MAX_PER_CARD < 0 or CHECKLIST_MAX_ITEMS_PER_CARD < 0:
    raise ImproperlyConfigured(
        "COMMENT_MAX_PER_CARD and CHECKLIST_MAX_ITEMS_PER_CARD must be 0 (no limit) or a positive number."
    )

# Per-card cap on links (``CardReference``, #2890). Same rules as the two caps
# above: 0 turns it off, only new links are refused, and it is enforced under
# the card row lock in CardViewSet.references.
REFERENCE_MAX_PER_CARD = env.int("REFERENCE_MAX_PER_CARD", default=100)
if REFERENCE_MAX_PER_CARD < 0:
    raise ImproperlyConfigured("REFERENCE_MAX_PER_CARD must be 0 (no limit) or a positive number.")

# Rate of the `attachment_upload` throttle scope (#2007): attachment uploads per
# user, on top of the general `user` scope. Empty keeps the built-in default
# (120/hour, or the DEBUG ceiling in development). Parsed strictly at startup,
# like DEMO_THROTTLE_USER_RATE: DRF would otherwise crash on a malformed value
# at request time, or read "100/fortnight" as 100 per day.
from visiban.demo import parse_demo_user_throttle_rate as _parse_throttle_rate  # noqa: E402

_ATTACHMENT_UPLOAD_RATE = _parse_throttle_rate(
    os.environ.get("ATTACHMENT_THROTTLE_UPLOAD_RATE"), name="ATTACHMENT_THROTTLE_UPLOAD_RATE"
)

# Rate of the `card_link_write` throttle scope (#2383): parent/child link
# creates and unlinks per user, on top of the general `user` scope. Empty keeps
# the built-in default (300/hour, or the DEBUG ceiling in development); parsed
# strictly at startup like ATTACHMENT_THROTTLE_UPLOAD_RATE above.
_CARD_LINK_WRITE_RATE = _parse_throttle_rate(
    os.environ.get("CARD_LINK_THROTTLE_WRITE_RATE"), name="CARD_LINK_THROTTLE_WRITE_RATE"
)

# Maximum Trello JSON export accepted by POST /api/v1/boards/import/trello/ (#456),
# in bytes. Separate from MAX_UPLOAD_SIZE because Trello exports of large boards
# routinely exceed the 10 MB attachment cap. The import runs synchronously, so
# per-import count caps in boards/services/trello_import.py bound the work, not
# this value alone. Reverse proxies must allow bodies at least this large.
# The env var is IMPORT_MAX_SIZE_BYTES, named like its MAX_UPLOAD_SIZE_BYTES
# sibling (#1873). VISIBAN_IMPORT_MAX_SIZE shipped in 1.2 pre-releases and stays
# a working deprecated alias. The Django setting keeps its original name so
# code and override_settings() callers are unaffected.
_warn_deprecated_env_alias("VISIBAN_IMPORT_MAX_SIZE", "IMPORT_MAX_SIZE_BYTES")
VISIBAN_IMPORT_MAX_SIZE = env.int(
    _env_alias_name("IMPORT_MAX_SIZE_BYTES", "VISIBAN_IMPORT_MAX_SIZE"), default=25 * 1024 * 1024
)

# Board import with files, a .zip archive (#2897; owner rulings on #2887,
# 2026-12-19). Each value is clamped at read time by
# boards.services.board_archive to a hard ceiling in code that the env cannot
# raise: 256 MiB and 5,000 entries. The per-file cap is MAX_UPLOAD_SIZE; the
# 1 GiB uncompressed total, the 100:1 compression ratio, the 64 MiB board.json
# and the 2 concurrent archive imports per instance are fixed. Reverse
# proxies must allow bodies this large on the import path (nginx/ and Helm).
IMPORT_ARCHIVE_MAX_BYTES = env.int("IMPORT_ARCHIVE_MAX_BYTES", default=256 * 1024 * 1024)
IMPORT_ARCHIVE_MAX_ENTRIES = env.int("IMPORT_ARCHIVE_MAX_ENTRIES", default=5000)
# Per-user rolling 24-hour allowance of file bytes archive imports may store.
# A per-board budget cannot bound repeated imports into new boards. 0 = off.
IMPORT_USER_DAILY_BYTES = env.int("IMPORT_USER_DAILY_BYTES", default=1024 * 1024 * 1024)
if IMPORT_ARCHIVE_MAX_BYTES <= 0 or IMPORT_ARCHIVE_MAX_ENTRIES <= 0 or IMPORT_USER_DAILY_BYTES < 0:
    raise ImproperlyConfigured(
        "IMPORT_ARCHIVE_MAX_BYTES and IMPORT_ARCHIVE_MAX_ENTRIES must be positive; "
        "IMPORT_USER_DAILY_BYTES must be 0 (off) or positive."
    )

# X-Accel-Redirect (Nginx sendfile) for media downloads. Default: enabled in
# production, disabled in development. Operators on platforms that don't mount
# the media volume on Nginx (e.g. the Helm chart, where only the backend mounts
# the media PVC so RWO storage classes work in HA) can disable it explicitly to
# have Django stream the file body via FileResponse.
USE_X_ACCEL_REDIRECT = env.bool("USE_X_ACCEL_REDIRECT", default=not DEBUG)

# Board change feed (#1114) — how long an event stays readable by
# GET /api/v1/boards/<id>/events/. Enforced by `manage.py prune_board_events`,
# which an operator schedules; nothing expires on its own, so raising this only
# takes effect for events the pruner has not already removed. A consumer gets
# 410 and re-syncs via /full/ only when an event after its cursor that it could
# have read was pruned (#2058, #2079); a cursor whose own row aged out with
# nothing of that kind pruned after it keeps reading.
BOARD_EVENT_RETENTION_DAYS = env.int("BOARD_EVENT_RETENTION_DAYS", default=30)

# How long, in seconds, the anonymous share-link board body is cached (#1965).
# 0 turns the cache off. boards/services/share_cache.py also tolerates a bad
# value at read time, so a settings override cannot fail a public request.
SHARE_BOARD_CACHE_TTL_SECONDS = env.int("SHARE_BOARD_CACHE_TTL_SECONDS", default=15)

# How long, in seconds, a dimension matrix cursor-page snapshot is kept (#2745):
# "Show 50 more" pages slice the ordered result page 1 computed instead of
# recomputing every card x dimension. Page 1 never reads it, and every board
# write invalidates it. 0 turns the cache off (every page recomputes);
# boards/services/dimension_matrix.py tolerates a bad value at read time.
DIMENSION_MATRIX_CACHE_TTL_SECONDS = env.int("DIMENSION_MATRIX_CACHE_TTL_SECONDS", default=120)

# Outbound webhooks (#863) — docs/administration/limits-webhooks.md#webhooks.
# Off by default. When on, board admins can register signed outbound POSTs for
# their board's change feed; `manage.py dispatch_webhooks` delivers them.
# Refused while DEMO_MODE is on (system check webhooks.E001).
WEBHOOKS_ENABLED = env.bool("WEBHOOKS_ENABLED", default=False)
# Operator opt-out for the mail host check on the admin-UI SMTP settings (#1878).
# False refuses a host that is or resolves to loopback, link-local or metadata
# addresses. Set true if the relay runs on this host. The environment-configured
# EMAIL_HOST is never checked.
SMTP_ALLOW_PRIVATE_HOSTS = env.bool("SMTP_ALLOW_PRIVATE_HOSTS", default=False)

# Private/LAN destinations a webhook may target, comma-separated exact
# hostnames, IPs or CIDRs. Empty (default) admits public addresses only.
# Hostname and CIDR entries admit RFC 1918 / CGNAT / ULA addresses; loopback,
# link-local and cloud-metadata addresses need an exact single-address entry.
# A /0 or a public range is a startup error (webhooks.E002). See visiban/egress.py.
WEBHOOK_ALLOWED_PRIVATE_TARGETS = env("WEBHOOK_ALLOWED_PRIVATE_TARGETS", default="")
# Operator egress proxy for webhook delivery (#2056): http://[user:pass@]host:port.
# Empty (default) delivers directly, as before; HTTPS_PROXY is never read for
# webhooks. When set, every delivery opens a CONNECT tunnel through it to the
# already-checked destination IP, so the address rules above still decide where
# a webhook may go. A malformed value stops startup here (daphne never runs
# system checks); the message names a fixed reason, never the value, which may
# hold a password.
WEBHOOK_EGRESS_PROXY = env("WEBHOOK_EGRESS_PROXY", default="").strip()
if WEBHOOK_EGRESS_PROXY:
    from visiban.egress import parse_proxy as _parse_webhook_egress_proxy

    _parse_webhook_egress_proxy(WEBHOOK_EGRESS_PROXY)
WEBHOOK_CONNECT_TIMEOUT_SECONDS = env.float("WEBHOOK_CONNECT_TIMEOUT_SECONDS", default=3.0)
WEBHOOK_TIMEOUT_SECONDS = env.float("WEBHOOK_TIMEOUT_SECONDS", default=10.0)
WEBHOOK_MAX_PER_BOARD = env.int("WEBHOOK_MAX_PER_BOARD", default=10)
WEBHOOK_MAX_PER_USER = env.int("WEBHOOK_MAX_PER_USER", default=25)
WEBHOOK_MAX_TOTAL = env.int("WEBHOOK_MAX_TOTAL", default=1000)
WEBHOOK_MAX_EVENTS_PER_RUN = env.int("WEBHOOK_MAX_EVENTS_PER_RUN", default=100)
WEBHOOK_RUN_BUDGET_SECONDS = env.float("WEBHOOK_RUN_BUDGET_SECONDS", default=50.0)
# Longest one webhook keeps the dispatcher in one turn, plus the request already
# in flight, so a slow receiver yields its turn (#3353) and gets another once
# the others have had theirs. At least one event is attempted per turn. 0 turns
# the cap off.
WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS = env.float("WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS", default=15.0)
WEBHOOK_BACKOFF_BASE_SECONDS = env.int("WEBHOOK_BACKOFF_BASE_SECONDS", default=30)
WEBHOOK_BACKOFF_MAX_SECONDS = env.int("WEBHOOK_BACKOFF_MAX_SECONDS", default=3600)
WEBHOOK_DISABLE_AFTER_FAILURES = env.int("WEBHOOK_DISABLE_AFTER_FAILURES", default=20)
WEBHOOK_DISABLE_AFTER_HOURS = env.float("WEBHOOK_DISABLE_AFTER_HOURS", default=24.0)
# Rows newer than this are left for the next run. Only a delay since #2053: the
# dispatcher's reads stop at the feed's commit-safe horizon, so a row whose
# transaction commits after a later-numbered row is never skipped, whatever
# this value is.
WEBHOOK_SETTLE_SECONDS = env.int("WEBHOOK_SETTLE_SECONDS", default=10)
# Every url_not_allowed refusal takes at least this long, so its timing does not
# reveal which address rule matched. Unset = WEBHOOK_CONNECT_TIMEOUT_SECONDS
# (the DNS deadline), which makes every refusal take the same time.
WEBHOOK_REFUSAL_FLOOR_SECONDS = env.float("WEBHOOK_REFUSAL_FLOOR_SECONDS", default=None)
WEBHOOK_DISPATCHER_STALE_SECONDS = env.int("WEBHOOK_DISPATCHER_STALE_SECONDS", default=300)
# Per destination host, across every board's webhooks (#2055): deliveries per
# minute and requests in flight at once, summed over every dispatcher through
# the shared cache (per process without one). 0 turns that limit off. A host
# at its limit waits for a later run; it is not a failed delivery.
WEBHOOK_HOST_MAX_PER_MINUTE = env.int("WEBHOOK_HOST_MAX_PER_MINUTE", default=120)
WEBHOOK_HOST_MAX_CONCURRENCY = env.int("WEBHOOK_HOST_MAX_CONCURRENCY", default=2)

# In-app notifications (#1158) — how long a row in `notifications` is kept,
# read or unread. Enforced by `manage.py prune_notifications`, which only runs
# when an operator schedules it (host cron, the Compose `scheduler` profile, or
# the Helm `scheduledJobs.pruneNotifications` CronJob) — an install that never
# schedules it keeps every notification, exactly as before 1.2. The command
# refuses windows under 14 days: notification rows double as the "already sent"
# record for notify_due_soon / notify_stale_cards, so a too-short window would
# make those commands re-notify (and re-email) the same card.
NOTIFICATION_RETENTION_DAYS = env.int("NOTIFICATION_RETENTION_DAYS", default=90)

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

SITE_ID = 1

# Trusted reverse-proxy depth (#1180). Strictly parsed: a typo refuses to boot
# rather than silently collapsing every visitor into one throttle bucket (or
# letting clients choose their own). Unset keeps the pre-#1180 value of 1.
from visiban.utils import parse_num_proxies as _parse_num_proxies  # noqa: E402
from visiban.utils import parse_trusted_proxy_ranges as _parse_trusted_proxy_ranges  # noqa: E402

_NUM_PROXIES = _parse_num_proxies(os.environ.get("NUM_PROXIES"))

# Peers whose X-Forwarded-For is read, as ip_network objects; None (unset) is
# every peer. See peer_may_forward in visiban/utils.py.
TRUSTED_PROXY_RANGES = _parse_trusted_proxy_ranges(os.environ.get("TRUSTED_PROXY_RANGES"))

# DRF
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        # PAT must be first so authenticate_header() returns "Token", which causes
        # DRF to emit 401 (not 403) for authentication failures on all views.
        "accounts.authentication.PATAuthentication",
        "rest_framework.authentication.SessionAuthentication",
        "rest_framework.authentication.TokenAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
        # Block all API access for accounts with a forced password-change pending.
        # Views that must remain accessible (ChangePasswordView) opt out by declaring
        # their own explicit permission_classes without this class. All other views
        # must NOT override permission_classes with [IsAuthenticated] alone.
        "visiban.permissions.MustNotHavePendingPasswordChange",
        "visiban.permissions.MustNotHavePendingUsernameChange",
        # Per-view scope requirements for personal access tokens (#1110). The
        # read/write/admin baseline is NOT here — it runs in PATAuthentication,
        # because the views below almost all override permission_classes and a
        # baseline declared here would be evaluated on nearly no endpoint.
        "accounts.permissions.TokenHasScope",
    ],
    "DEFAULT_FILTER_BACKENDS": [
        # DjangoFilterBackend plus the bad-query-param ``detail``/``code`` on
        # its 400 (#1832); see visiban/filters.py.
        "visiban.filters.CodedDjangoFilterBackend",
        "rest_framework.filters.OrderingFilter",
    ],
    # DRF's default list and order (so the same media types are accepted, and
    # JSON stays the schema's first request content type), with the form
    # parsers swapped for subclasses that turn Django's upload-limit errors
    # (DATA_UPLOAD_MAX_NUMBER_FILES/_FIELDS, DATA_UPLOAD_MAX_MEMORY_SIZE) into
    # a JSON ParseError rather than Django's HTML 400 (#2072), and the JSON parser
    # swapped for one that refuses a lone UTF-16 surrogate (#2085). A view that pins
    # parser_classes must use visiban.parsers too.
    # JSON only. Views that serve another format add their own renderer class.
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": [
        "visiban.parsers.StrictJSONParser",
        "visiban.parsers.LimitedFormParser",
        "visiban.parsers.LimitedMultiPartParser",
    ],
    # Upload-limit errors raised outside a parser become a JSON 400 (#2073).
    "EXCEPTION_HANDLER": "visiban.exceptions.api_exception_handler",
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_PAGINATION_CLASS": "visiban.pagination.OffsetCountPagination",
    "PAGE_SIZE": 50,
    # Versioning — all API endpoints are served under /api/v1/.
    # Adding the infrastructure at 1.0 gives clients an upgrade path for v2
    # without requiring a flag day or a second URL structure.
    "DEFAULT_VERSIONING_CLASS": "rest_framework.versioning.URLPathVersioning",
    "DEFAULT_VERSION": "v1",
    "ALLOWED_VERSIONS": ["v1"],
    # How many reverse proxies in front of Django append to X-Forwarded-For.
    # DRF keys every per-IP throttle on the entry this many hops from the right,
    # and visiban.utils.get_client_ip (admin allowlist, allauth rate limits)
    # reads the same value. Default 1 = the bundled nginx alone. A deployment
    # behind another proxy layer (the public demo's Cloudflare Tunnel, #1180)
    # must raise it, or every visitor shares the tunnel's address and one
    # client exhausts the login/anon throttles for everyone. Raising it past
    # the real chain lets a client pick its own bucket via a spoofed header.
    "NUM_PROXIES": _NUM_PROXIES,
    # DRF's AnonRateThrottle/UserRateThrottle, except that a Valkey/Redis
    # outage lets the request through instead of turning it into a 500
    # (#1465). Named-scope security throttles still fail closed; see
    # visiban/cache_outage.py for the per-consumer decision.
    "DEFAULT_THROTTLE_CLASSES": [
        "visiban.cache_outage.FailOpenAnonRateThrottle",
        "visiban.cache_outage.FailOpenUserRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        # In development (DEBUG) most scopes are raised to 9999/hour per scope: a
        # finite budget, not unlimited (share_link/share_link_token have no bypass).
        # VISIBAN_DISABLE_THROTTLING (below) is the CI-only full bypass.
        # In production use sane but generous limits; polling endpoints
        # (notifications, version) fire every 15–30 s so a single active
        # user easily makes 500+ authenticated requests per hour.
        "anon": "9999/hour" if DEBUG else "300/hour",
        "user": "9999/hour" if DEBUG else "5000/hour",
        # Tighter limit for user-search: protects against enumeration attacks
        # while still comfortably supporting interactive autocomplete use.
        "user_search": "9999/hour" if DEBUG else "30/min",
        # Cross-board card query (#1112): the first bulk-read endpoint that can
        # return a member's entire accessible-card corpus (across every board
        # they belong to) in a handful of ?search=/paged requests, unlike every
        # other card read which is scoped to one board. Generous enough for a
        # UI polling for incremental sync, tight enough to bound scraping.
        "card_query": "9999/hour" if DEBUG else "120/min",
        # Group move preview (#3031): each read walks the moved subtree and
        # both parent chains; shared by move-preview and move-preview/people.
        "group_move_preview": "9999/hour" if DEBUG else "60/min",
        # Home's live stale and blocked counts (#3186): each read counts every
        # open card of up to 200 boards. Home sends one per load or Retry.
        "board_attention_counts": "9999/hour" if DEBUG else "20/min",
        # Invite-link redemption: low ceiling prevents token brute-force scanning.
        "join_group": "9999/hour" if DEBUG else "10/hour",
        # Registration: prevents invite token brute-force and mass account creation.
        "register": "9999/hour" if DEBUG else "10/min",
        # Password reset: prevents the reset flow from being used for bulk email sends.
        "password_reset": "9999/hour" if DEBUG else "5/hour",
        # Password reset confirm: prevents automated token-stuffing against the confirm endpoint.
        "password_reset_confirm": "9999/hour" if DEBUG else "10/hour",
        # WebSocket ticket issuance (#1109): one ticket is spent per connection
        # attempt, so a client reconnecting after a network blip legitimately
        # bursts here. Generous enough to absorb a reconnect storm, low enough
        # to bound a script farming tickets.
        "ws_ticket": "9999/hour" if DEBUG else "60/min",
        # Public board share-link reads: generous per-IP cap to limit scraping.
        "share_link": "120/hour",
        # Per-token cap (#988): bounds brute-force enumeration of share tokens
        # regardless of source IP (CGNAT, residential proxy pool).  UUID
        # entropy already makes brute force impractical; this is defense in
        # depth to bound abusive traffic against a single discovered token.
        "share_link_token": "240/hour",
        # Choose-username: prevents username enumeration via "already taken" probing.
        "choose_username": "9999/hour" if DEBUG else "10/min",
        # Board import: each import can create up to 5,000 cards and 50,000 rows (#3164); cap prevents DB flooding.
        "board_import": "9999/hour" if DEBUG else "10/hour",
        # Trello import previews (#456): the wizard re-previews on every mapping
        # change, so previews get their own looser budget; confirmed Trello
        # imports share "board_import" above.
        "board_import_preview": "9999/hour" if DEBUG else "60/hour",
        # Board export: responses can be tens of MB; cap prevents programmatic hammering.
        "board_export": "9999/hour" if DEBUG else "20/hour",
        # Export with files (#2897): its own, tighter scope on top of
        # board_export, since each download can read up to 1 GiB of files.
        "board_export_files": "9999/hour" if DEBUG else "5/hour",
        # Auto health "Recompute now" (#2245): reads every open card of a board.
        "board_health_recompute": "9999/hour" if DEBUG else "30/hour",
        # Dimension matrix read (#2652): reads every live card of a board per call.
        "dimension_matrix": "9999/min" if DEBUG else "60/min",
        # Email verification: HMAC keys are not brute-forceable; scope exists for
        # operator-level observability and consistency with the rest of the auth surface.
        "verify_email": "9999/hour" if DEBUG else "20/hour",
        # Resend verification email (#1552): each call can send a message, so
        # the ceiling sits between password_reset and verify_email. The limits
        # per address are in accounts/confirmation_mail.py (#3647).
        "resend_email": "9999/hour" if DEBUG else "10/hour",
        # Login: defense-in-depth ceiling applied alongside the allauth
        # ACCOUNT_RATE_LIMITS gate below — itself two rates: 10 failed
        # attempts/min per IP, and 5 failed attempts/5 min per account (#1199).
        # This throttle is a separate, SPA/API-only per-IP layer, not "on top
        # of" a single per-IP allauth gate as previously described here — see
        # ACCOUNT_RATE_LIMITS's own comment for why allauth's per-IP rate is
        # still needed independently (it is what protects allauth's own HTML
        # login view, which this throttle does not wrap at all).
        # 20/hour matches the verify_email pattern and prevents an attacker from
        # rotating across many usernames within the global anon throttle (#924).
        "login": "9999/hour" if DEBUG else "20/hour",
        # Starting a provider sign-in (#3655), through the API or at allauth's
        # own /accounts/<provider>/login/ (accounts.middleware.
        # ProviderStartLimitMiddleware), in one allowance: each start can fetch
        # the OIDC discovery document. Open during a cache outage, unlike the other
        # named scopes (accounts.views.ProviderSignInThrottle).
        "provider_sign_in": "9999/hour" if DEBUG else "20/min",
        # Email-confirm SPA redirect: no token validation happens at this endpoint,
        # so the ceiling is generous — the limit exists to prevent log flooding and
        # cache-layer exhaustion, not token enumeration (#754).
        "email_confirm_redirect": "9999/hour" if DEBUG else "60/hour",
        # Socialaccount-signup SPA redirect (#1321): same rationale as
        # email_confirm_redirect above — no DB access happens here, so the
        # ceiling bounds log/cache noise, not token enumeration.
        "socialaccount_signup_redirect": "9999/hour" if DEBUG else "60/hour",
        # Admin SMTP test send (#306): each call opens an outbound SMTP
        # connection to an operator-supplied host, so the ceiling bounds both
        # mail-relay abuse and use of the endpoint as a network probe. Keyed on
        # the user, and the endpoint is site-admin-only on top of this.
        "email_test": "9999/hour" if DEBUG else "5/hour",
        # Emailed invite links (#731): every call sends one message from the
        # instance's own trusted sender to an address the caller typed, so the
        # endpoint is a spam vector if unbounded. Three layers: per sending
        # user, per group (keyed on the group id, so several admins of one group
        # share a budget), and an instance-wide ceiling — one for group sends,
        # one for site-admin sends. Counts are per cache backend: multi-worker
        # deployments need the shared Valkey/Redis cache for them to hold.
        "invite_email_user": "9999/hour" if DEBUG else "10/hour",
        "invite_email_group": "9999/hour" if DEBUG else "30/day",
        # Per board (#1444), the board counterpart of invite_email_group. Board
        # sends draw from the same non-site instance ceiling as group sends.
        "invite_email_board": "9999/hour" if DEBUG else "30/day",
        "invite_email_global": "9999/hour" if DEBUG else "200/day",
        # Separate instance-wide ceiling for site-admin invite emails: any
        # self-registered user can become a group admin, so sharing the group
        # ceiling would let one of them make every site-admin invite 429.
        "invite_email_global_site": "9999/hour" if DEBUG else "200/day",
        # Password change (#1673): per user, shared by both change endpoints.
        # DRF scopes only support s/m/h/d periods, so "5 per 15 minutes" is
        # expressed as two layers: the allauth "login_failed" lockout (5 failed
        # attempts / 5 min per account, shared with login) is the tight
        # control, and this 10/hour scope is the backstop on request volume.
        "password_change": "9999/hour" if DEBUG else "10/hour",
        # Outbound webhooks (#863). Creating or re-pointing a webhook resolves
        # a user-supplied hostname, and a test send opens an outbound
        # connection, so both are bounded per user to keep the endpoints from
        # serving as a network probe.
        "webhook_config": "9999/hour" if DEBUG else "30/hour",
        "webhook_test": "9999/hour" if DEBUG else "10/hour",
        # Card attachment uploads (#2007): each one can write MAX_UPLOAD_SIZE
        # bytes to the shared media volume, so the generic `user` scope alone
        # allowed ~50 GB/hour per account. 120/hour (1.2 GB/hour at the default
        # file cap) still covers dragging in a large batch of files.
        # ATTACHMENT_THROTTLE_UPLOAD_RATE overrides it, DEBUG included.
        "attachment_upload": _ATTACHMENT_UPLOAD_RATE or ("9999/hour" if DEBUG else "120/hour"),
        # Cross-board parent/child link writes (#2383): creating or removing a
        # link writes two history rows and pings two boards, and every later
        # move of a linked child changes what its parent's children read
        # returns, so the generic `user` scope alone let one account churn
        # links thousands of times an hour. 300/hour (5 a minute) still fills
        # a parent to its 100-child cap three times over in an hour.
        # CARD_LINK_THROTTLE_WRITE_RATE overrides it, DEBUG included.
        "card_link_write": _CARD_LINK_WRITE_RATE or ("9999/hour" if DEBUG else "300/hour"),
    },
}

# MCP per-token rate limits (#1177). DRF's DEFAULT_THROTTLE_RATES above never
# apply to /mcp: the MCP server is mounted in-process at the ASGI level and
# calls tool functions directly, not through a DRF view (see
# mcp_server/asgi_mount.py's module docstring). These are consumed by
# mcp_server.throttling.McpTokenBucket, keyed on the presented personal access
# token's own primary key (never IP, never the raw token value) and reusing
# this same cache backend so limits hold across daphne workers. Two stacked
# buckets:
#   - MCP_THROTTLE_READ_RATE: the baseline applied to EVERY tool/resource call.
#   - MCP_THROTTLE_COMPUTE_RATE: an ADDITIONAL, tighter cap opted into per-tool
#     for expensive reads (list_cards, board_snapshot, board_flow_metrics,
#     aging_cards, needs_attention, throughput_forecast, list_computed_values) — a call to one of
#     those spends a unit from both buckets, not one or the other.
# Deliberately no DEBUG-time bypass (unlike DEFAULT_THROTTLE_RATES above): a
# runaway loop in an agent under local development is exactly the case the
# compute bucket exists to catch, and MCP has no interactive-user polling
# pattern to accommodate the way the REST "user" scope does.
MCP_THROTTLE_READ_RATE = env("MCP_THROTTLE_READ_RATE", default="300/min")
MCP_THROTTLE_COMPUTE_RATE = env("MCP_THROTTLE_COMPUTE_RATE", default="30/min")
# Per-client-IP cap on FAILED token lookups, checked before the PAT lookup
# (#1679). The token buckets above cannot see a caller who never presents a
# valid token; only failures spend this budget, but once an IP is over budget
# ALL requests from it (valid too) are refused until the window slides, so
# agents sharing an IP with a failing client are affected. The budget is
# approximate (concurrent/multi-replica failures can exceed it or lose
# counts). IP resolution honors NUM_PROXIES.
MCP_THROTTLE_PREAUTH_RATE = env("MCP_THROTTLE_PREAUTH_RATE", default="30/min")

SPECTACULAR_SETTINGS = {
    "TITLE": "Visiban API",
    "DESCRIPTION": "REST API for Visiban, an open-source Kanban board with a swimlane for every customer, project or workstream, and every move on record. Full OpenAPI 3.0 spec.",
    "VERSION": "dev",  # overwritten from APP_VERSION below (#1977)
    "LICENSE": {"name": "Apache 2.0", "url": "https://www.apache.org/licenses/LICENSE-2.0"},
    "CONTACT": {"name": "Visiban", "url": "https://visiban.com"},
    "SERVE_INCLUDE_SCHEMA": False,  # exclude the schema endpoints themselves from the schema
    "COMPONENT_SPLIT_REQUEST": True,  # separate request/response schemas for write endpoints
    # One name for the health-status choice set (#1133): health_status and
    # effective_health_status share it, and without an override the enum hook
    # names it after whichever property it meets first.
    # DisabledReasonEnum (#1104): the parent picker's `disabled_reason` reuses the
    # field name, and without this pin the collision renamed the published
    # webhook component to a hash-suffixed name, breaking generated clients.
    "ENUM_NAME_OVERRIDES": {
        "HealthStatusEnum": "groups.models.HealthStatus",
        "DisabledReasonEnum": "webhooks.serializers._DISABLED_REASONS",
    },
    # Documents the 401/403/404/429 error envelope on every operation that
    # doesn't already declare one, so backend-schema-fuzz's
    # response_schema_conformance check has something to validate against
    # instead of silently skipping undocumented error responses (#1080).
    "POSTPROCESSING_HOOKS": [
        # Must run before postprocess_schema_enums — see the hook's docstring (#1137).
        "visiban.schema_hooks.pin_named_enums",
        "drf_spectacular.hooks.postprocess_schema_enums",
        "visiban.schema_hooks.add_standard_error_responses",
        "visiban.schema_hooks.require_declared_request_bodies",
        "visiban.schema_hooks.mark_deprecated_fields",
        "visiban.schema_hooks.unrequire_omittable_response_properties",
    ],
}

# CORS
CORS_ALLOWED_ORIGINS = env.list("CORS_ALLOWED_ORIGINS", default=["http://localhost:5173"])
CORS_ALLOW_CREDENTIALS = True
# Response headers a cross-origin client may read. Browsers hide non-safelisted
# headers from cross-origin JS unless exposed; GET /boards/{id}/cards/ signals
# its count and truncation in these (#1724), downloads name the file in
# Content-Disposition, and throttled responses give the wait in Retry-After
# (#3444).
CORS_EXPOSE_HEADERS = ["X-Total-Count", "X-Truncated", "Content-Disposition", "Retry-After"]

# Guard: refuse to start in production if CORS_ALLOWED_ORIGINS contains a
# localhost or loopback origin. Developers sometimes leave the default env value
# in place when deploying; this raises loud-and-early rather than silently
# shipping a misconfiguration that allows cross-origin requests from any local
# browser tab.
if not DEBUG:
    for _origin in CORS_ALLOWED_ORIGINS:
        if "localhost" in _origin or "127.0.0.1" in _origin:
            raise ImproperlyConfigured(
                f"CORS_ALLOWED_ORIGINS contains a localhost origin ({_origin}) in production "
                "(DEBUG=False). Set CORS_ALLOWED_ORIGINS to your public domain(s) before starting."
            )
else:
    # In development, log the active CORS origins at startup so they are visible
    # in `docker compose logs backend`. New users accessing from a LAN IP or
    # hostname often miss that CORS_ALLOWED_ORIGINS must match the exact origin
    # the browser uses; this makes the current value easy to spot and fix.
    import logging as _logging

    _logging.getLogger("django.security").warning(
        "CORS allowed origins (dev): %s  —  "
        "If API calls fail from a different address, update CORS_ALLOWED_ORIGINS in .env",
        ", ".join(CORS_ALLOWED_ORIGINS),
    )

# CSRF — defaults to CORS_ALLOWED_ORIGINS so that a single env var covers both.
# Override with CSRF_TRUSTED_ORIGINS if the two sets of origins must differ.
CSRF_TRUSTED_ORIGINS = env.list("CSRF_TRUSTED_ORIGINS", default=CORS_ALLOWED_ORIGINS)
CSRF_COOKIE_SAMESITE = "Lax"
CSRF_COOKIE_HTTPONLY = False  # Must be False so JS can read it
# Optional (#3579): set only when the web app and the API are on two hostnames,
# to the parent domain they share, so the app's script can read the token. Every
# subdomain of it can then read or overwrite the token. Unset keeps the cookie
# host-only. SESSION_COOKIE_DOMAIN is deliberately left unset: the browser already
# sends the API host's session cookie on the app's requests (same site), and no
# script reads it, so widening it would only hand sessions to other subdomains.
CSRF_COOKIE_DOMAIN = _parse_csrf_cookie_domain(env("CSRF_COOKIE_DOMAIN", default=""))
CSRF_COOKIE_NAME = (
    _SHARED_CSRF_COOKIE_NAME if CSRF_COOKIE_DOMAIN else _DEFAULT_CSRF_COOKIE_NAME
)
SESSION_COOKIE_SAMESITE = "Lax"
# Allow operators running behind their own TLS terminator (or on an air-gapped
# network) to disable secure cookie flags so plain-HTTP deployments work.
# Default: secure in production (not DEBUG), insecure only when explicitly opted out.
_FORCE_INSECURE_COOKIES = env.bool("FORCE_INSECURE_COOKIES", default=False)
SESSION_COOKIE_SECURE = not DEBUG and not _FORCE_INSECURE_COOKIES
CSRF_COOKIE_SECURE = not DEBUG and not _FORCE_INSECURE_COOKIES

if _FORCE_INSECURE_COOKIES and not DEBUG:
    import logging as _logging

    # Block the contradictory case: insecure cookies + HTTPS origins.
    # This catches the scenario where an operator tested with TLS_MODE=none,
    # then switched to letsencrypt but forgot to remove FORCE_INSECURE_COOKIES.
    _https_origins = [o for o in CORS_ALLOWED_ORIGINS if o.startswith("https://")]
    if _https_origins:
        raise ImproperlyConfigured(
            "FORCE_INSECURE_COOKIES=true but CORS_ALLOWED_ORIGINS contains HTTPS "
            f"origins ({', '.join(_https_origins)}). This combination weakens "
            "security — cookies would be sent without the Secure flag despite TLS "
            "being available. Either remove FORCE_INSECURE_COOKIES or change "
            "CORS_ALLOWED_ORIGINS to http:// origins."
        )

    _logging.getLogger("django.security").warning(
        "\u26a0\ufe0f  FORCE_INSECURE_COOKIES is enabled in production. "
        "Session and CSRF cookies will be sent over plain HTTP. "
        "Do NOT use this setting when the application is reachable from the public internet."
    )

# Tell Django that the X-Forwarded-Proto header (set by Nginx) is the
# authoritative indicator of HTTPS. Required for request.is_secure() to
# return True behind the Nginx reverse proxy.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
# HTTP security headers — opt-in Django SecurityMiddleware settings.
# HSTS tells browsers to always use HTTPS; env override allows operators to
# set 0 during initial deployment before they have verified HTTPS is stable.
# When FORCE_INSECURE_COOKIES is set, default HSTS to 0 to avoid locking
# browsers into HTTPS for a deployment that may not have TLS at all.
_HSTS_DEFAULT = 0 if (DEBUG or _FORCE_INSECURE_COOKIES) else 31536000
SECURE_HSTS_SECONDS = env.int("SECURE_HSTS_SECONDS", default=_HSTS_DEFAULT)
# includeSubDomains prevents protocol-downgrade cookie theft on subdomains.
# PRELOAD is intentionally left off — operators must opt in by submitting their
# domain to the browser preload list; enabling it server-side alone has no effect
# but can surprise operators who later want to remove the domain from HSTS.
SECURE_HSTS_INCLUDE_SUBDOMAINS = not DEBUG and not _FORCE_INSECURE_COOKIES
SECURE_CONTENT_TYPE_NOSNIFF = not DEBUG
X_FRAME_OPTIONS = "DENY"
# "same-origin" (#1531): share and invite tokens travel in URLs, so no Referer
# may leave for another origin (strict-origin-when-cross-origin still sent the
# bare origin cross-origin). Same-origin requests keep the full Referer, which
# CsrfViewMiddleware needs on HTTPS when Origin is absent. nginx sends the same
# value; keep them in agreement.
SECURE_REFERRER_POLICY = "same-origin"

# django-allauth
# Django messages (the admin's, and allauth's /accounts/email/ page) are kept
# in the session.
MESSAGE_STORAGE = "visiban.message_storage.MessageStorage"

ACCOUNT_ADAPTER = "accounts.adapter.RegistrationAdapter"
SOCIALACCOUNT_ADAPTER = "accounts.adapter.SocialRegistrationAdapter"
# HTML signup form (/accounts/signup/) with the #1221/#1312 email collision
# check — see accounts.forms.VisibanSignupForm for why this lives on the
# form, not on RegistrationAdapter.clean_email.
#
# reset_password: allauth's own HTML reset-request page applies the same
# rule as the REST endpoint for who gets a link (#1314) — see
# accounts.forms._ResetLinkGateMixin.
#
# reset_password_from_key: allauth's own HTML reset page
# (/accounts/password/reset/key/<uid>-<key>/) redeems the very same uid/token
# pair the SPA's reset email carries, so it must apply the same use-time
# re-check as the REST confirm endpoint (#1314) — see
# accounts.forms.password_reset_still_allowed.
ACCOUNT_FORMS = {
    "signup": "accounts.forms.VisibanSignupForm",
    "add_email": "accounts.forms.VisibanAddEmailForm",
    "reset_password": "accounts.forms.VisibanResetPasswordForm",
    "reset_password_from_key": "accounts.forms.VisibanResetPasswordKeyForm",
    # Set the password and apply accounts.credentials' follow-up in one
    # transaction (#1551).
    "change_password": "accounts.forms.VisibanChangePasswordForm",
    "set_password": "accounts.forms.VisibanSetPasswordForm",
}
# One reset-token generator for every reset entry point — both request forms
# and both redemption paths (the REST confirm endpoint and allauth's HTML
# key page) read allauth's default_token_generator, which is built from this.
# It binds a password-less account's link to the verified address it was sent
# to (#1337); for accounts with a password it is identical to allauth's
# default, so their outstanding links are unaffected. See
# accounts.tokens.VisibanPasswordResetTokenGenerator. The enterprise settings
# include below runs after this line; system check accounts.E001
# (accounts/checks.py) fails startup if anything replaces it.
#
# allauth's by-code reset flow (ACCOUNT_PASSWORD_RESET_BY_CODE_ENABLED) ignores
# token_generator and bypasses both the #1314 reset-link gate and this binding,
# so it is unsupported unless that flow is separately hardened; system check
# accounts.E002 fails startup if it is turned on.
ACCOUNT_PASSWORD_RESET_TOKEN_GENERATOR = "accounts.tokens.VisibanPasswordResetTokenGenerator"
# EMAIL_VERIFICATION is the canonical env var name (added in 1.0).
# Warn operators still setting the pre-1.1 ACCOUNT_EMAIL_VERIFICATION alias —
# it is no longer read, so it silently has no effect (#894, #1047).
_warn_deprecated_env_alias("ACCOUNT_EMAIL_VERIFICATION", "EMAIL_VERIFICATION", removed=True)
# None (unset or blank) means the "Require email confirmation" site setting
# decides (#3647). Read the mode with accounts.email_confirmation, never from
# here; allauth and dj-rest-auth go through the getter below.
ACCOUNT_EMAIL_VERIFICATION = _parse_email_verification(
    env("EMAIL_VERIFICATION", default=""), name="EMAIL_VERIFICATION"
)
ALLAUTH_SETTING_GETTER = "accounts.email_confirmation.allauth_setting"
ACCOUNT_LOGIN_METHODS = {"username", "email"}
# Password login accepts a username or an email address (#1206) — the SPA form
# has always said "Username or email". ModelBackend stays first and stays listed:
# existing sessions record it as their backend, so dropping it would log every
# user out on upgrade. EmailBackend only handles identifiers that are not a
# username and fails closed on an email shared by several accounts — see
# accounts/backends.py. An enterprise settings include that replaces this list
# must keep both entries to keep email login working. The setting is process-
# global, so Django admin's /admin/login/ also accepts an email — intended, and no
# permission change: the password is still required and both backends share
# ModelBackend's permission logic.
AUTHENTICATION_BACKENDS = [
    "django.contrib.auth.backends.ModelBackend",
    "accounts.backends.EmailBackend",
]
ACCOUNT_SIGNUP_FIELDS = ["email*", "password1*", "password2*"]
# The public origin of the SPA. Read into a setting of its own (#356) as well as
# the two allauth redirect settings below, because outbound mail needs to build
# absolute links and a Django setting is the only thing a mail helper can read.
#
# This is a fix, not just an addition: ``accounts/forms.py`` has always done
# ``getattr(settings, "FRONTEND_URL", "http://localhost:5173")`` to build
# password-reset links, and until now no setting existed under that name — so the
# getattr *always* took the fallback and every production reset link pointed at
# localhost:5173. Its own test suite masked that by injecting the setting with
# ``@override_settings``. The env var is unchanged, so no install has to
# reconfigure anything.
FRONTEND_URL = env("FRONTEND_URL", default="http://localhost:5173")
LOGIN_REDIRECT_URL = FRONTEND_URL
# Extra path prefixes (e.g. "/sso/") that PendingAccountActionMiddleware gates
# like /accounts/ and /admin/ (#1551). Extension point for an installed
# extension package that mounts its own session-based HTML pages; each entry
# needs a leading and trailing slash (system check accounts.E004).
PENDING_ACTION_EXTRA_GATED_PREFIXES = ()
# Extra views under a gated prefix that a user with a pending forced change may
# still reach (#1561), by exact resolved view name (e.g. "saml_acs"). Same
# extension point; each entry must meet the admission rule in
# docs/development/authorization-entry-points.md (system check accounts.E006
# rejects malformed names). Views under /accounts/ and /admin/, and OSS views
# under an extra gated prefix above, cannot be exempted here: accounts.E007
# reports such a name, and the middleware ignores it at runtime (checks do not
# run under gunicorn/ASGI). An extension's own views are the ones it adds
# through the extension point in visiban/urls.py (extension_urlpatterns, #1593).
PENDING_ACTION_EXTRA_EXEMPT_VIEWS = ()
ACCOUNT_LOGOUT_REDIRECT_URL = FRONTEND_URL
# Guard against operator misconfiguration: a value like "//evil.com" would produce
# a protocol-relative open redirect in confirmation emails. Fail fast at startup
# rather than silently sending broken or exploitable links to users.
if not DEBUG and not (
    LOGIN_REDIRECT_URL.startswith("http://") or LOGIN_REDIRECT_URL.startswith("https://")
):
    raise ImproperlyConfigured(
        f"FRONTEND_URL must start with http:// or https://. Got: {LOGIN_REDIRECT_URL!r}. "
        "Set FRONTEND_URL to your public frontend origin before starting."
    )
# Explicit login rate limits — locks in brute-force protection independent of
# allauth version defaults. Two comma-separated rates (allauth's own
# multi-rate syntax, confirmed against allauth.core.internal.ratelimit
# .parse_rates in 65.23.4 — ALL listed rates must allow a request through, so
# this is "AND", not "first match wins"):
#   - "10/m/ip"     — per-IP: 10 failed logins/minute from any one IP, across
#                     ANY number of accounts. This is the ONLY rate limit on
#                     allauth's own HTML login view (/accounts/login/, live —
#                     it is not behind ThrottledLoginView/LoginRateThrottle,
#                     which only wraps the SPA's /api/v1/auth/login/), so
#                     without it an attacker gets unlimited cross-account
#                     credential stuffing from a single IP there (a right/wrong
#                     password oracle: wrong -> 200 re-render, right -> 302).
#                     A prior version of this setting was a single "5/300s"
#                     rate, which allauth parses as per-IP by default (no "/key"
#                     suffix) — so it accidentally provided this same per-IP
#                     protection under a different number, until #1199 changed
#                     it to "5/300s/key" and silently dropped the per-IP layer.
#                     This is allauth's own upstream default value for this rate
#                     (see allauth.account.app_settings.RATE_LIMITS).
#   - "5/300s/key"  — per-account: 5 failed attempts / 5 minutes, keyed on the
#                     account (the "/key" suffix — omitting it
#                     defaults to "/ip", which is NOT a per-account limit despite
#                     what an earlier version of this comment claimed). This is
#                     the only defense against a distributed attacker spreading
#                     failed attempts across many source IPs at one account —
#                     see accounts.serializers.LoginSerializer for why it never
#                     engaged at all on the SPA login endpoint before #1199.
# See accounts/views.py's LoginRateThrottle for the separate, SPA-only per-IP
# throttle that sits alongside (not instead of) the per-IP rate here.
ACCOUNT_RATE_LIMITS = {
    "login_failed": "10/m/ip,5/300s/key",
}
# /accounts/reauthenticate/ confirms the current password. allauth would also
# offer an emailed sign-in code there; Visiban does not support allauth's
# by-code flows (see accounts.checks), so only the password is offered.
ACCOUNT_REAUTHENTICATION_METHODS = ("password",)

SOCIALACCOUNT_PROVIDERS = {
    "google": {
        "SCOPE": ["profile", "email"],
        "AUTH_PARAMS": {"access_type": "online"},
        "APP": {
            "client_id": _secret_env("GOOGLE_CLIENT_ID", default=""),
            "secret": _secret_env("GOOGLE_CLIENT_SECRET", default=""),
        },
    },
    "github": {
        "SCOPE": ["read:user", "user:email"],
        "APP": {
            "client_id": _secret_env("GITHUB_CLIENT_ID", default=""),
            "secret": _secret_env("GITHUB_CLIENT_SECRET", default=""),
        },
    },
    "gitlab": {
        "SCOPE": ["read_user", "openid", "email"],
        "APP": {
            "client_id": _secret_env("GITLAB_CLIENT_ID", default=""),
            "secret": _secret_env("GITLAB_CLIENT_SECRET", default=""),
        },
    },
    # Generic OIDC — only populated when all three env vars are set so that
    # allauth does not attempt to discover endpoints with an empty server_url.
    # OIDC_SERVER_URL must be the issuer URL (e.g. https://idp.example.com/realms/my-realm).
    # allauth appends /.well-known/openid-configuration automatically.
    **({
        "openid_connect": {
            "APPS": [
                {
                    "provider_id": "oidc",
                    "name": env("OIDC_PROVIDER_NAME", default="SSO"),
                    "client_id": _OIDC_CLIENT_ID,
                    "secret": _OIDC_CLIENT_SECRET,
                    "settings": {
                        "server_url": _OIDC_SERVER_URL,
                    },
                }
            ],
        },
    } if _OIDC_ENABLED else {}),
}

# dj-rest-auth
REST_AUTH = {
    "USE_JWT": False,
    "SESSION_LOGIN": True,
    # CurrentUserSerializer is a strict superset of UserSerializer (adds the
    # read-only uploads_enabled / git_lens_enabled instance-flag fields). The SPA
    # bootstraps its current-user object from this endpoint (GET /auth/user/) and
    # writes profile edits back through it (PATCH), so the flags must live here or
    # they never reach — and get clobbered out of — the in-memory user. The flags
    # stay off the *embedded* UserSerializer used for assignees/authors/members in
    # board and card payloads, so this adds no per-row cost to those responses.
    "USER_DETAILS_SERIALIZER": "accounts.serializers.CurrentUserSerializer",
    # allauth 65.x SIGNUP_FIELDS causes USERNAME_REQUIRED to return None, which DRF
    # normalises to required=True. Use a custom serializer that sets required=False
    # explicitly so email-only registration works without a username field.
    "REGISTER_SERIALIZER": "accounts.serializers.RegistrationSerializer",
    # Use our custom serializer so the reset email link points at the frontend
    # SPA rather than reversing 'password_reset_confirm' (a Django built-in URL
    # name that Visiban does not register).
    "PASSWORD_RESET_SERIALIZER": "accounts.serializers.VisibanPasswordResetSerializer",
    # dj-rest-auth's default PasswordResetConfirmSerializer.save() never clears
    # allauth's login_failed lockout bucket — only allauth's own reset flow
    # does that, and this endpoint doesn't go through it. Our subclass clears
    # the lockout (both the username and email keys) after a successful reset
    # so a locked-out user can log back in immediately instead of waiting out
    # the window (#1203).
    "PASSWORD_RESET_CONFIRM_SERIALIZER": "accounts.serializers.VisibanPasswordResetConfirmSerializer",
    # dj-rest-auth's default LoginSerializer.authenticate() calls Django's bare
    # authenticate(), bypassing allauth's ratelimit-consuming adapter entirely —
    # the per-account login_failed lockout below never fired on this endpoint
    # (#1199). Our subclass routes through get_adapter().authenticate() instead.
    "LOGIN_SERIALIZER": "accounts.serializers.LoginSerializer",
    # dj-rest-auth defaults this to False, which pops old_password from the
    # password-change serializer entirely: POST /api/v1/auth/password/change/
    # changed the password for any authenticated caller — session or PAT —
    # without proving knowledge of the current one (#1257). Our serializer below
    # enforces the check regardless of this flag; setting it too keeps any other
    # consumer of dj-rest-auth's settings consistent with that.
    "OLD_PASSWORD_FIELD_ENABLED": True,
    "PASSWORD_CHANGE_SERIALIZER": "accounts.serializers.VisibanPasswordChangeSerializer",
}

# APP_VERSION is set as the v-prefixed image tag operators pin in .env
# (e.g. "v1.1.0", matching the tags CI publishes to GHCR -- #1174), but
# GET /api/v1/version/ promises callers bare semver (docs/api/version.md).
# Normalize here so the API contract holds regardless of which form is set.
APP_VERSION = normalize_app_version(env("APP_VERSION", default="dev"))

# The OpenAPI info.version tracks the running release (#1977). It was a
# hardcoded literal that went stale on every release; deriving it from
# APP_VERSION means it can never drift from /api/v1/version/. SPECTACULAR_SETTINGS
# is defined far above APP_VERSION, hence the late assignment.
# `or "dev"`: an empty/"v"-only APP_VERSION normalizes to "" and an empty
# info.version is invalid; APP_VERSION itself is left untouched (1.0 contract).
SPECTACULAR_SETTINGS["VERSION"] = APP_VERSION or "dev"

# ── Hosted demo mode (#1034) ─────────────────────────────────────────────────
# Opt-in: DEMO_MODE defaults to False so existing installs are unchanged. When
# on, the public /api/v1/auth/site-config/ endpoint publishes the demo login
# credentials so the login page can show them — that publication is the whole
# point of a public demo, so ONLY ever enable this on a throwaway instance with
# its own database (see docs/administration/demo-mode.md; the supported deploy
# is the Helm chart's `demo:` mode, #1180). The credentials come from env,
# never from source; the seeder (`seed_demo_data --demo-site`) reads the same
# variables so what is published always matches what was seeded.
#
# #1179: DEMO_MODE also arms visiban.middleware.DemoModeMiddleware, the
# deny-by-default write fence, so it is parsed strictly — `DEMO_MODE=ture`
# refuses to boot instead of silently disabling the fence (env.bool would read
# it as False) while the login page still publishes a credential.
from visiban.demo import parse_demo_mode as _parse_demo_mode  # noqa: E402
from visiban.demo import parse_demo_reset_schedule as _parse_demo_reset_schedule  # noqa: E402
from visiban.demo import DEFAULT_DEMO_RESET_SCHEDULE  # noqa: E402

DEMO_MODE = _parse_demo_mode(os.environ.get("DEMO_MODE"))
# The PUBLISHED account (#1179): a non-admin "visitor", MEMBER on every seeded
# board. Before #1179 this was the site admin; these variables are unreleased
# (post-v1.1.0), so changing their meaning breaks no install.
DEMO_LOGIN_USERNAME = env("DEMO_LOGIN_USERNAME", default="visitor")
DEMO_LOGIN_PASSWORD = env("DEMO_LOGIN_PASSWORD", default="")
# The demo site admin's own password. Never published — the fence refuses
# every admin write anyway, but the credential that is printed on the login
# page must not be one that holds site-wide authority.
DEMO_ADMIN_PASSWORD = _secret_env("DEMO_ADMIN_PASSWORD", default="")
# Password for the two seeded member accounts. Not published anywhere.
DEMO_MEMBER_PASSWORD = _secret_env("DEMO_MEMBER_PASSWORD", default="")
# Cron expression of the demo reset (#1180 renders the CronJob and this value
# from one Helm value). Drives `demo_next_reset_at`, the countdown the login
# page and the in-app demo bar show. Validated at boot only while DEMO_MODE is
# on: a schedule the backend cannot evaluate would publish a wrong countdown.
#
# UNSET and SET-BUT-EMPTY mean different things, deliberately (#1180). Unset
# keeps the hourly default, so a demo run outside the chart behaves as it did
# in #1179. Empty means "no reset is scheduled": the Helm chart renders it
# empty when `demo.reset.enabled` is false, and the login page and demo bar
# must then promise no reset at all rather than an hourly one that never runs
# (TruePPM ADR-1197 D9). `os.environ.get`, not `env()`, because the default
# must apply only when the variable is absent.
_raw_demo_reset_schedule = os.environ.get("DEMO_RESET_SCHEDULE")
DEMO_RESET_SCHEDULE = (
    DEFAULT_DEMO_RESET_SCHEDULE if _raw_demo_reset_schedule is None else _raw_demo_reset_schedule.strip()
)
if DEMO_MODE:
    if DEMO_RESET_SCHEDULE:
        _parse_demo_reset_schedule(DEMO_RESET_SCHEDULE)
elif os.environ.get("DEMO_LOGIN_USERNAME") or os.environ.get("DEMO_LOGIN_PASSWORD"):
    # A warning, not a crash: a leftover variable on a real install publishes
    # nothing (SiteConfigView gates on DEMO_MODE), but it usually means the
    # operator believes the fence is armed when it is not.
    import logging as _logging  # noqa: E402

    _logging.getLogger("visiban.demo").warning(
        "DEMO_LOGIN_USERNAME/DEMO_LOGIN_PASSWORD is set but DEMO_MODE is off: "
        "the demo write fence is NOT armed and no credential is published."
    )

# #1180: the `user` throttle re-aimed for the demo's one shared account (see
# visiban.demo.parse_demo_user_throttle_rate for why). Applied only while
# DEMO_MODE is on, so a leftover variable cannot loosen a real install's limits.
from visiban.demo import parse_demo_user_throttle_rate as _parse_demo_user_throttle_rate  # noqa: E402

# DEMO_THROTTLE_USER_RATE follows the <FEATURE>_THROTTLE_<SCOPE>_RATE form of
# the MCP_THROTTLE_*_RATE family and mirrors the chart's demo.throttle.userRate
# key (#1873). DEMO_USER_THROTTLE_RATE shipped in 1.2 pre-releases and stays a
# working deprecated alias.
_warn_deprecated_env_alias("DEMO_USER_THROTTLE_RATE", "DEMO_THROTTLE_USER_RATE")
_DEMO_USER_THROTTLE_RATE_VAR = _env_alias_name("DEMO_THROTTLE_USER_RATE", "DEMO_USER_THROTTLE_RATE")
_DEMO_USER_THROTTLE_RATE = _parse_demo_user_throttle_rate(
    os.environ.get(_DEMO_USER_THROTTLE_RATE_VAR), name=_DEMO_USER_THROTTLE_RATE_VAR
)
if DEMO_MODE and _DEMO_USER_THROTTLE_RATE:
    REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["user"] = _DEMO_USER_THROTTLE_RATE

# #1569: CI-only throttle switch for backend-schema-fuzz. The fuzz job runs with
# DEBUG=True, but the DEBUG bypass above is only "9999/hour", not unlimited, and
# the share_link/share_link_token scopes have no bypass at all. A 20k-request
# run from one token/IP exhausts those budgets, after which later cases are
# answered by the DRF throttle (429) instead of the view under test, which
# overstates coverage. Off by default and honored ONLY with DEBUG=True so a
# production install can neither trip it by accident nor be loosened by it; a
# deliberate misconfiguration fails loudly at startup instead of silently.
VISIBAN_DISABLE_THROTTLING = env.bool("VISIBAN_DISABLE_THROTTLING", default=False)
if VISIBAN_DISABLE_THROTTLING:
    if not DEBUG:
        raise ImproperlyConfigured(
            "VISIBAN_DISABLE_THROTTLING is only honored with DEBUG=True (it exists for the "
            "CI schema-fuzz job). Unset it on this install."
        )
    REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"] = {
        _scope: "1000000/second" for _scope in REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]
    }
    # allauth's failed-login lockout is a separate limiter; on the API it answers
    # 400 (see accounts.serializers.LoginSerializer), which would hide the login
    # view from the fuzzer once the fuzz account trips it.
    ACCOUNT_RATE_LIMITS = {"login_failed": False}

# #1338: CI-only provider stub for the backend-schema-fuzz-git-lens job. With it
# on, git_lens.providers answers every outbound GitHub/GitLab request from a
# fixed in-process fixture (git_lens/fuzz_stub.py) instead of the network, so the
# fuzzer can drive GET /git-lens/board/{id}/ without outbound calls or upstream
# rate limits. Same contract as VISIBAN_DISABLE_THROTTLING above: off by
# default, and honored ONLY with DEBUG=True and outside DEMO_MODE. A production
# or public-demo install that sets it refuses to start rather than silently
# serving fixture issues on a real board. fuzz_stub.enabled() re-checks DEBUG and
# DEMO_MODE at the call site, so a settings override that skips this block still fails closed.
VISIBAN_GIT_LENS_STUB_PROVIDERS = env.bool("VISIBAN_GIT_LENS_STUB_PROVIDERS", default=False)
if VISIBAN_GIT_LENS_STUB_PROVIDERS and (not DEBUG or DEMO_MODE):
    raise ImproperlyConfigured(
        "VISIBAN_GIT_LENS_STUB_PROVIDERS is only honored with DEBUG=True and DEMO_MODE off "
        "(it exists for the CI schema-fuzz job). Unset it on this install."
    )

# Extra trust anchors for outbound TLS (#3001): a PEM file of roots (a
# TLS-inspecting proxy's, for example) ADDED to the public ones for webhooks,
# OIDC/social login, Git Lens and SMTP. Operator-only by design: an env var
# naming a file, never a database setting or an API field. A missing or
# unparsable file stops startup here (daphne never runs system checks); the
# message names the setting and a fixed reason, never the file's contents.
OUTBOUND_TLS_EXTRA_CA_FILE = env("OUTBOUND_TLS_EXTRA_CA_FILE", default="").strip()
if OUTBOUND_TLS_EXTRA_CA_FILE:
    from visiban.tls_trust import validate_bundle as _validate_outbound_tls_extra_ca

    _validate_outbound_tls_extra_ca(OUTBOUND_TLS_EXTRA_CA_FILE)

# Email backend — console in development (prints to stdout), SMTP in production.
# Set EMAIL_BACKEND explicitly to override (e.g. for testing or third-party relay).
# Whether the operator pinned EMAIL_BACKEND explicitly. Load-bearing for #306:
# an explicit value is honored verbatim and suppresses DB-backed configuration
# entirely, so an install pointing at a third-party relay keeps that relay and
# a development install keeps the console backend. Only when the variable is
# unset does the DB-aware backend take over.
EMAIL_BACKEND_EXPLICIT = env("EMAIL_BACKEND", default="") != ""
EMAIL_BACKEND = env("EMAIL_BACKEND", default="visiban.mail.DatabaseAwareEmailBackend")
EMAIL_HOST = env("EMAIL_HOST", default="localhost")
EMAIL_PORT = env.int("EMAIL_PORT", default=587)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = _secret_env("EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = env.bool("EMAIL_USE_TLS", default=True)
# Added in 1.2 alongside #306 so the environment and the database express the
# same set of settings. Purely additive, and both defaults reproduce exactly what
# these knobs implicitly did before they existed.
EMAIL_USE_SSL = env.bool("EMAIL_USE_SSL", default=False)
# default=None, NOT 10: EMAIL_TIMEOUT is a pre-existing Django setting whose
# global default is None (no explicit socket timeout). This file simply never
# set it before, so every env-configured install ran without one. Defaulting to
# 10 here would impose a hard timeout they never had and break greylisting
# relays and slow Exchange front-ends — a behavior change for existing installs,
# which CLAUDE.md forbids. The DB-backed path has its own default of 10, which
# is new configuration and therefore free to choose.
EMAIL_TIMEOUT = env.int("EMAIL_TIMEOUT", default=None)
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", default="noreply@example.com")

# --- Notification email (#356) -------------------------------------------------
# Global off switch for outbound *notification* email. Transactional account mail
# (password reset, email confirmation) is deliberately NOT covered: an operator
# who silences notifications must not also lock users out of account recovery.
# Default True so configuring SMTP is the only step needed to turn the feature
# on; per-user preferences default to off, so a fresh upgrade still sends nothing
# until somebody opts in.
NOTIFICATION_EMAIL_ENABLED = env.bool("NOTIFICATION_EMAIL_ENABLED", default=True)

# Emailed invite links (#731): lets group and site admins send an invite link
# straight to an address instead of copying it. Default on — it only does
# anything when an admin uses it, and outbound mail must already be configured.
# Forced off under DEMO_MODE: a public demo must never send mail to an address a
# visitor typed. (The send views re-check DEMO_MODE at request time as well, so
# this holds even when settings are overridden after import.)
INVITE_EMAIL_ENABLED = env.bool("INVITE_EMAIL_ENABLED", default=True) and not DEMO_MODE

# Socket timeout floor, in seconds, for notification email only.
#
# Why this exists rather than changing EMAIL_TIMEOUT: notification mail is sent
# from the request path (via transaction.on_commit, which runs inline when no
# atomic block is open), so a blackholed SMTP port would otherwise hang a worker
# on every card assignment or move for as long as the OS default takes. But
# EMAIL_TIMEOUT defaults to None on purpose — see the note above — and raising
# that default would change behavior for existing installs' account mail, which
# CLAUDE.md forbids. So the floor is scoped to this one sender: it applies only
# when the resolved configuration expresses no timeout of its own, and an
# operator who did set EMAIL_TIMEOUT (or the admin-UI timeout) keeps their value.
NOTIFICATION_EMAIL_TIMEOUT = env.int("NOTIFICATION_EMAIL_TIMEOUT", default=10)

# Send notification mail from a short-lived daemon thread rather than inline.
#
# Default True because the alternative puts an SMTP session on the request path:
# notification mail is dispatched from transaction.on_commit, which runs inline
# once the atomic block exits, so a card assignment or move would block on it.
# NOTIFICATION_EMAIL_TIMEOUT does not bound that — smtplib applies a timeout per
# socket operation, so a tarpitting relay can spend it again at connect, EHLO,
# STARTTLS, AUTH and every message's DATA.
#
# The trade is that delivery becomes explicitly best-effort: a worker recycling
# mid-send drops that batch. That is the same bargain the rest of this feature
# makes — a notification email is only useful promptly, and the OSS core does not
# take a dependency on a task queue to get one out.
#
# Set False to send inline: tests that assert on mail.outbox deterministically.
# One-shot management commands do not need it: notify_due_soon, notify_stale_cards
# and dispatch_webhooks wait up to 30 seconds for in-flight mail before exiting.
NOTIFICATION_EMAIL_ASYNC = env.bool("NOTIFICATION_EMAIL_ASYNC", default=True)

# Optional dedicated key for secrets encrypted at rest (#306). When unset, the
# key is derived from SECRET_KEY — see visiban/crypto.py for why that is the
# default rather than a mandatory variable. Validated eagerly so a malformed
# value fails at boot rather than at the first password save.
SECRET_ENCRYPTION_KEY = _secret_env("VISIBAN_SECRET_ENCRYPTION_KEY", default="")
if SECRET_ENCRYPTION_KEY:
    import base64 as _b64

    try:
        if len(_b64.urlsafe_b64decode(SECRET_ENCRYPTION_KEY.encode())) != 32:
            raise ValueError
    except Exception:
        raise ImproperlyConfigured(
            "VISIBAN_SECRET_ENCRYPTION_KEY must be 32 bytes of urlsafe base64. "
            'Generate one with: python -c "import base64,os; '
            'print(base64.urlsafe_b64encode(os.urandom(32)).decode())"'
        )

# Sender-address placeholder check.
#
# This was an import-time `raise ImproperlyConfigured` until #306. It had to be
# demoted, because it made the feature it now guards unreachable: on a fresh
# production install (DEBUG=False → SMTP backend, DEFAULT_FROM_EMAIL unset →
# the example.com default) Django refused to start, so an operator intending to
# configure SMTP entirely from the admin UI could never reach that UI. Verified
# empirically against this tree before changing it.
#
# No protection is lost. "Never send from a placeholder address" is enforced
# where a send actually happens: visiban.mail._checked() wraps EVERY return path
# out of resolve_email_config() — the env ones included — and the admin
# serializer's validate() rejects it on save as well. That also covers the
# database-configured sender the import-time check could not see.
#
# The env path is the one that matters, and it is easy to get wrong: an operator
# who configures a real relay via EMAIL_HOST/EMAIL_HOST_USER but forgets
# DEFAULT_FROM_EMAIL would otherwise send live password-reset mail from a domain
# they do not control, fail SPF/DMARC, and lose account recovery silently. If
# you ever add a new return path to the resolver, wrap it in _checked().
#
# This is a relaxation at boot, so no install that boots today stops booting.
if not DEBUG and "example.com" in DEFAULT_FROM_EMAIL:
    import logging as _logging

    _logging.getLogger(__name__).warning(
        "DEFAULT_FROM_EMAIL is still set to the example.com placeholder. "
        "Outbound mail will be refused until you set DEFAULT_FROM_EMAIL, or "
        "configure a sender address in Admin → Settings → Email."
    )

# "text" (default) or "json": one JSON object per line for everything that goes
# through Python logging (#1467). Applied to LOGGING at the end of this file.
LOG_FORMAT = validate_log_format(env.str("LOG_FORMAT", default="text"))

# Log auth failures (401/403) at WARNING so operators can detect brute-force
# attempts and misconfigured clients. Previously these were suppressed, hiding
# legitimate security signals alongside the benign initial session check.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
        },
    },
    "loggers": {
        "django.request": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        # Issue Board Lens outbound-call log (#1061): one INFO line per GitHub/
        # GitLab HTTP request, so admins can see the feature's upstream traffic.
        # Configured explicitly because the root logger is unconfigured here and
        # would otherwise drop INFO. Silent in practice unless GIT_LENS_ENABLED is
        # on (nothing emits to it otherwise). Set GIT_LENS_OUTBOUND_LOG_LEVEL=WARNING
        # to quiet it; the admin usage counters are unaffected.
        # The "git_lens" parent carries the startup line that says whether the lens
        # reads GitLab with the instance token or anonymously (#1645). Without this
        # entry its effective level is WARNING and that INFO line is dropped.
        "git_lens": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
        "git_lens.outbound": {
            "handlers": ["console"],
            "level": env("GIT_LENS_OUTBOUND_LOG_LEVEL", default="INFO"),
            "propagate": False,
        },
        # Outbound webhooks (#863): the configuration audit trail (one line per
        # create, URL change, rotate, re-enable, disable, delete, test) and
        # delivery failures. Ids and fixed codes only, never a URL or secret.
        # Configured explicitly for the same reason as git_lens.outbound.
        "webhooks": {
            "handlers": ["console"],
            "level": env("WEBHOOK_LOG_LEVEL", default="INFO"),
            "propagate": False,
        },
        # Analytics admission (#2428): one line per request with its outcome,
        # INFO when served and WARNING when refused or failed (#2780). Ids,
        # counts and fixed codes only. Configured explicitly for the same reason
        # as git_lens.outbound.
        "boards.services.analytics_admission": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
        # boto3 logs requests, the bucket, the endpoint and file keys (#1466). The
        # failures that matter are logged by visiban.media_storage, with codes.
        # Silent unless MEDIA_STORAGE is s3: nothing else imports it.
        **{
            name: {"handlers": ["console"], "level": "CRITICAL", "propagate": False}
            for name in ("boto3", "botocore", "s3transfer")
        },
        # urllib3's connection logs print the request URL, at DEBUG and at
        # WARNING, and for a Slack or Zapier webhook the URL is the credential.
        # Pinned above both so no receiver response or root-level override can
        # expose it. Delivery failures are logged by "webhooks", with codes.
        "urllib3": {
            "handlers": ["console"],
            "level": "ERROR",
            "propagate": False,
        },
    },
}

# Serializer live-query fallbacks (#1731, visiban/query_fallbacks.py): raise in
# the test suite so a test that drives a new unannotated list caller fails, warn
# under DEBUG, and do nothing in production. Not an env var: it changes no
# production behavior and operators have no reason to set it.
SERIALIZER_FALLBACK_GUARD = "raise" if _TESTING else ("warn" if DEBUG else "off")

# Enterprise settings include — the enterprise package may override or extend
# any setting defined above (e.g. INSTALLED_APPS, MIDDLEWARE, REST_FRAMEWORK,
# AUTHENTICATION_BACKENDS). If the enterprise package (or its settings
# module) is not installed, this block is skipped and the OSS defaults are
# used as-is. A broken enterprise install (a missing dependency, a bad import)
# is re-raised, not skipped, so its settings cannot vanish silently (#1753).
from visiban.enterprise_imports import enterprise_module_missing  # noqa: E402

try:
    from enterprise.settings import *  # type: ignore[import]  # noqa: F401,F403
except ModuleNotFoundError as exc:
    if not enterprise_module_missing(exc, "enterprise.settings"):
        raise

# Checked again after the enterprise import, which may set it: a mistyped value
# stops startup whoever set it.
ACCOUNT_EMAIL_VERIFICATION = _parse_email_verification(ACCOUNT_EMAIL_VERIFICATION)

# After the enterprise import, so a replaced LOGGING still gets the operator's
# chosen format. With LOG_FORMAT=text this returns LOGGING itself.
LOGGING = apply_log_format(LOGGING, LOG_FORMAT)

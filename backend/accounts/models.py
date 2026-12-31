import hashlib
import logging
import secrets
from datetime import timedelta

from asgiref.sync import sync_to_async
from django.contrib.auth.hashers import acheck_password, check_password
from django.contrib.auth.models import AbstractUser, UserManager
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.core.validators import MaxLengthValidator, MaxValueValidator, MinValueValidator
from django.db import models, transaction
from django.db.models import Case, F, Q, UniqueConstraint, Value, When
from django.db.models.functions import Lower, Upper
from django.utils import timezone
from django.utils.crypto import salted_hmac

logger = logging.getLogger(__name__)

PAT_PREFIX = "vbn_"
PAT_MAX_PER_USER = 10
# The built-in ceiling on a new token's expiry, which applies whatever the site
# policy says. The site maximum (SiteSetting.pat_max_lifetime_days, #1572) can
# only tighten it, so it is also the upper bound of both policy settings.
PAT_HARD_MAX_LIFETIME_DAYS = 365

# ---------------------------------------------------------------------------
# Personal Access Token scopes (#1110)
# ---------------------------------------------------------------------------
# The vocabulary is STRICTLY NON-HIERARCHICAL: no scope implies any other.
# `admin` does not grant `read` or `write`, `write` does not grant `read`, and
# nothing at all grants `mcp:read` / `mcp:write`. This is deliberate — a
# hierarchy is what turns a least-privilege credential back into a full-
# authority one the first time someone adds a convenience implication.
SCOPE_READ = "read"
SCOPE_WRITE = "write"
SCOPE_ADMIN = "admin"
SCOPE_MCP_READ = "mcp:read"
SCOPE_MCP_WRITE = "mcp:write"

PAT_SCOPES = (
    SCOPE_READ,
    SCOPE_WRITE,
    SCOPE_ADMIN,
    SCOPE_MCP_READ,
    SCOPE_MCP_WRITE,
)

# Scopes that a legacy (scopes IS NULL) token may never satisfy, no matter how
# much REST authority it carries.
MCP_SCOPES = frozenset({SCOPE_MCP_READ, SCOPE_MCP_WRITE})

# Applied when POST /api/v1/auth/tokens/ omits `scopes`. Reproduces today's
# non-admin REST behavior so existing integrations keep working, while making
# `admin` and the `mcp:*` surface opt-in. A write path must never persist NULL
# — NULL is reachable only by tokens that predate this field.
PAT_DEFAULT_SCOPES = [SCOPE_READ, SCOPE_WRITE]

INVITE_LINK_PREFIX = "vbnl_"
# Emailed links (#731) are capped separately from MAX_ACTIVE_INVITE_LINKS so a
# batch of emailed invites cannot crowd out the admin's shareable links. Higher
# because each one is single-use and addressed to one person.
MAX_PENDING_EMAILED_INVITE_LINKS = 200
MAX_ACTIVE_INVITE_LINKS = 50  # Soft cap per instance — prevents token flood from a compromised admin

# Shared by models.py and adapter.py — defined here to avoid circular imports.
REGISTRATION_MODE_CACHE_KEY = "site_setting_registration_mode"
REGISTRATION_MODE_CACHE_TTL = 60  # seconds

UPLOADS_ENABLED_CACHE_KEY = "site_setting_uploads_enabled"
UPLOADS_ENABLED_CACHE_TTL = 60  # seconds

# Single source of truth for the notice length cap, shared by the model
# validator and the admin serializer so the two can never disagree.
MAINTENANCE_MESSAGE_MAX_LENGTH = 1000

# Runtime docs base URL for in-app help links (#2604). Shared by the model
# validator and the admin serializer so the two can never disagree.
DOCS_BASE_URL_MAX_LENGTH = 500


def validate_docs_base_url(value):
    """Reject anything but a plain http(s) base URL for the in-app help links (#2604).

    Why this is stricter than ``URLValidator``: the value is served on the
    anonymous site-config endpoint and lands verbatim in an ``href`` on every
    page, so it is checked for what it is used as, not for "is a URL".

    - http(s) only: ``javascript:``, ``data:`` and the rest would run or render
      in the app's origin when a help link is clicked.
    - No user:password: the endpoint is public, so credentials embedded in the
      URL would be published to every visitor.
    - No query or fragment: the client appends ``/<page path>#<anchor>``, which
      a query or fragment in the base would swallow.
    - Single-label hosts (``http://docs:8080``) are allowed, unlike
      ``URLValidator``: an air-gapped mirror is exactly where they occur.
    """
    from urllib.parse import urlsplit

    if value in (None, ""):
        return
    text = str(value)
    message = "Enter an http:// or https:// address, such as https://docs.example.internal/visiban."
    # A backslash is refused too: browsers read it as "/" in an http(s) URL and
    # urlsplit does not, so "http://good.example\\.evil.example" would pass with
    # one host here and open another in the browser.
    if (
        "\\" in text
        or any(ch.isspace() for ch in text)
        or any(ord(ch) < 32 or ord(ch) == 127 for ch in text)
    ):
        raise ValidationError(message, code="invalid")
    try:
        parts = urlsplit(text)
        # Accessing .port validates it (raises ValueError when out of range or not numeric).
        parts.port  # noqa: B018
    except ValueError:
        raise ValidationError(message, code="invalid")
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ValidationError(message, code="invalid")
    if parts.username is not None or parts.password is not None:
        raise ValidationError(
            "Leave the user name and password out of the address: it is shown to everyone.",
            code="credentials",
        )
    if parts.query or parts.fragment or text.endswith(("?", "#")):
        raise ValidationError(
            "Leave out the ? and # parts: help links add their own page and section.",
            code="query",
        )

# The pre-1.3 key. It holds a 2-tuple ``(active, message)`` that 1.2 pods unpack,
# so during a rolling upgrade nothing here may ever write another shape to it (an
# old pod would answer every request with a 500). This release only evicts it, so
# an old pod still sees a change at once.
MAINTENANCE_CACHE_KEY = "site_setting_maintenance"
# The raw stored facts (#1128): ``(mode, message, scheduled_start, expected_end)``.
MAINTENANCE_FACTS_CACHE_KEY = "site_setting_maintenance_facts"
MAINTENANCE_CACHE_TTL = 60  # seconds

# Shown to users when maintenance mode is on and the operator left the message
# blank. Kept here (not in the middleware) so the API 503 body and the SPA
# banner can never drift apart.
DEFAULT_MAINTENANCE_MESSAGE = (
    "Visiban is in maintenance mode. You can still read boards and cards, "
    "but changes are temporarily disabled. Please try again shortly."
)


def _cached_site_setting_read(key):
    """Read a SiteSetting projection from the cache; ``None`` on a miss OR an outage.

    WHY an outage is a miss here (#1465): these projections exist only to save
    one ``SiteSetting`` query, and maintenance mode is read by middleware on
    every request. Raising on a Valkey/Redis outage would turn every request
    into a 500 while the readiness probe (deliberately) keeps routing traffic
    to the pod. Falling through to the database returns the correct, current
    value, so nothing is weakened; the cost is one query per request until the
    cache answers. Only connection/timeout errors are absorbed.
    """
    from visiban.cache_outage import CACHE_OUTAGE_ERRORS, log_cache_outage

    try:
        return cache.get(key)
    except CACHE_OUTAGE_ERRORS as exc:
        log_cache_outage("the SiteSetting cache", exc)
        return None


def _cache_site_setting_value(key, value, ttl):
    """Best-effort store of a SiteSetting projection; an outage skips it (#1465)."""
    from visiban.cache_outage import CACHE_OUTAGE_ERRORS, log_cache_outage

    try:
        cache.set(key, value, ttl)
    except CACHE_OUTAGE_ERRORS as exc:
        log_cache_outage("the SiteSetting cache", exc)


def get_registration_mode() -> str:
    """Return registration_mode, using a short-lived cache to avoid a DB hit on every request."""
    mode = _cached_site_setting_read(REGISTRATION_MODE_CACHE_KEY)
    if mode is None:
        mode = SiteSetting.get().registration_mode
        _cache_site_setting_value(REGISTRATION_MODE_CACHE_KEY, mode, REGISTRATION_MODE_CACHE_TTL)
    return mode


def invalidate_registration_mode_cache():
    """Evict the cached registration_mode so the next read hits the DB."""
    cache.delete(REGISTRATION_MODE_CACHE_KEY)


def get_uploads_enabled() -> bool:
    """Return whether file uploads are enabled, using a short-lived cache to
    avoid a DB hit on every attachment request."""
    cached = _cached_site_setting_read(UPLOADS_ENABLED_CACHE_KEY)
    if cached is not None:
        return cached
    value = SiteSetting.get().uploads_enabled
    _cache_site_setting_value(UPLOADS_ENABLED_CACHE_KEY, value, UPLOADS_ENABLED_CACHE_TTL)
    return value


def invalidate_uploads_enabled_cache():
    """Evict the cached uploads_enabled so the next read hits the DB."""
    cache.delete(UPLOADS_ENABLED_CACHE_KEY)


def maintenance_active(mode, start, now) -> bool:
    """Whether writes are blocked at ``now``: turned on by hand, or a window has begun.

    The one definition of "in maintenance" (#1128). A scheduled window activates by
    this comparison alone; nothing writes a flag at the start time, so there is no
    job that can fail to run. The expected end is not an input on purpose: it is an
    estimate shown to people, and only an operator ends maintenance.
    """
    return bool(mode) or (start is not None and start <= now)


MAINTENANCE_MAX_DAYS_AHEAD = 366
MAINTENANCE_TOO_FAR_MESSAGE = "Date must be within 366 days from now."


def maintenance_window_errors(start, end, *, previous_start, now) -> dict:
    """Field errors for a window that would be stored, empty when it is valid (#1128).

    ``previous_start`` is the stored start. Only a start that differs from it has to
    be in the future, so the expected end of a window already under way can still be
    changed. Shared by the admin API and the Django admin form.
    """
    # Upper bound: the dates are public before the window starts, and an absurd year
    # would also overflow date math downstream. A year out is far beyond any real plan.
    limit = now + timedelta(days=MAINTENANCE_MAX_DAYS_AHEAD)
    if start is not None and start != previous_start and start <= now:
        return {"maintenance_scheduled_start_at": "Start must be in the future."}
    if start is not None and start != previous_start and start > limit:
        return {"maintenance_scheduled_start_at": MAINTENANCE_TOO_FAR_MESSAGE}
    if end is not None and start is None:
        return {"maintenance_expected_end_at": "An expected end needs a scheduled start."}
    if end is not None and end <= start:
        return {"maintenance_expected_end_at": "End must be after the start."}
    if end is not None and end > limit:
        return {"maintenance_expected_end_at": MAINTENANCE_TOO_FAR_MESSAGE}
    return {}


def get_maintenance_state() -> tuple[bool, str]:
    """Return ``(active, message)`` for instance-wide maintenance mode.

    WHY this is cached: ``MaintenanceModeMiddleware`` consults this on *every*
    request, not just writes. An uncached read would add one ``SiteSetting``
    query to every single request the instance serves — a permanent,
    always-on cost paid by the 99.99% of installs that never turn maintenance
    mode on. The 60s TTL is the ceiling only when nothing writes; the real
    propagation path is ``SiteSetting.save()`` → ``invalidate_maintenance_mode_cache()``,
    which is instant because production runs a shared Valkey/Redis cache, so
    every worker sees the flip at once. That is what satisfies the issue's
    "no restart required" requirement.

    The tuple is cached as a unit rather than as two keys so a reader can never
    observe a half-updated state (mode flipped on, message still the old one).

    What is cached is the stored facts, never the answer (#1128): ``active`` is
    worked out against the clock on every call, so a scheduled window begins at its
    start time and not when an entry cached before it expires.
    """
    facts = _cached_site_setting_read(MAINTENANCE_FACTS_CACHE_KEY)
    if facts is None:
        setting = SiteSetting.get()
        facts = (
            setting.maintenance_mode,
            setting.maintenance_message,
            setting.maintenance_scheduled_start_at,
            setting.maintenance_expected_end_at,
        )
        _cache_site_setting_value(MAINTENANCE_FACTS_CACHE_KEY, facts, MAINTENANCE_CACHE_TTL)
    mode, message, start, _expected_end = facts
    return maintenance_active(mode, start, timezone.now()), message


def get_maintenance_message(message: str = "") -> str:
    """Return the operator's notice, falling back to the built-in default."""
    return message.strip() or DEFAULT_MAINTENANCE_MESSAGE


def invalidate_maintenance_mode_cache():
    """Evict the cached maintenance state so the next read hits the DB.

    Both keys: the older one is what 1.2 pods still read during a rolling upgrade.
    """
    cache.delete(MAINTENANCE_FACTS_CACHE_KEY)
    cache.delete(MAINTENANCE_CACHE_KEY)


QUIET_DEFAULTS_UPGRADED_AT_CACHE_KEY = "site_setting_quiet_defaults_upgraded_at"
QUIET_DEFAULTS_UPGRADED_AT_CACHE_TTL = 60  # seconds
# Cached in place of a null timestamp, because ``None`` from the cache means a miss.
_NOT_RECORDED = ""


def get_quiet_defaults_upgraded_at():
    """Return ``SiteSetting.quiet_defaults_upgraded_at`` (or ``None``), cached.

    WHY this is cached: every ``GET /auth/user/`` and ``/auth/me/`` reads it to
    work out ``dismissed_notices`` (#3174), and the SPA fetches that on every
    page load. ``SiteSetting.get()`` is an uncached ``get_or_create``, so an
    uncached read would add a query to the identity fetch for a value that is
    written once, by a migration.
    """
    cached = _cached_site_setting_read(QUIET_DEFAULTS_UPGRADED_AT_CACHE_KEY)
    if cached is not None:
        return None if cached == _NOT_RECORDED else cached
    value = SiteSetting.get().quiet_defaults_upgraded_at
    _cache_site_setting_value(
        QUIET_DEFAULTS_UPGRADED_AT_CACHE_KEY,
        _NOT_RECORDED if value is None else value,
        QUIET_DEFAULTS_UPGRADED_AT_CACHE_TTL,
    )
    return value


def invalidate_quiet_defaults_upgraded_at_cache():
    """Evict the cached upgrade marker so the next read hits the DB."""
    cache.delete(QUIET_DEFAULTS_UPGRADED_AT_CACHE_KEY)


def _invalidate_site_setting_caches():
    """Evict every cached projection of the SiteSetting singleton.

    Never raises. A cache eviction is a propagation optimization, not part of
    the write: the setting is already durable in the database, and the worst
    consequence of a failed eviction is that workers keep serving the previous
    value until the 60s TTL expires.

    Letting the exception out would be strictly worse, and since #1126 it would
    be dangerous. This now runs inside ``AdminSettingsView.patch``'s (and the
    management command's) transaction, so an unhandled cache error would roll
    the setting change back — meaning a Valkey/Redis outage could stop an
    operator turning maintenance mode ON, at exactly the moment a cache outage
    makes them want to. Degrading to a 60s propagation delay is the right trade;
    refusing the write is not.
    """
    for invalidate in (
        invalidate_registration_mode_cache,
        invalidate_uploads_enabled_cache,
        invalidate_maintenance_mode_cache,
        invalidate_quiet_defaults_upgraded_at_cache,
    ):
        try:
            invalidate()
        except Exception:
            # No setting values in the log line — only the failure itself.
            logger.warning(
                "SiteSetting cache eviction failed (%s); workers may serve the "
                "previous value until the TTL expires",
                invalidate.__name__,
                exc_info=True,
            )


class SiteSetting(models.Model):
    """Singleton model for instance-wide configuration. Always access via SiteSetting.get()."""

    class RegistrationMode(models.TextChoices):
        OPEN = "open", "Open — anyone can register"
        INVITE_ONLY = "invite_only", "Invite-only — only users with a valid invite link can register"
        CLOSED = "closed", "Closed — self-registration is disabled; admins create accounts manually"

    registration_mode = models.CharField(
        max_length=16,
        choices=RegistrationMode.choices,
        default=RegistrationMode.OPEN,
        help_text="Controls who can self-register. 'open' = anyone; 'invite_only' = valid invite link required; 'closed' = admin-created accounts only.",
    )
    uploads_enabled = models.BooleanField(
        default=True,
        help_text="When False, attachment uploads are disabled for all users.",
    )
    # Defaults to False so that an existing install upgrading to this release
    # behaves exactly as it did before — the 503 write-block is unreachable
    # until an operator deliberately turns it on. Both columns are defaulted
    # (never NOT NULL without a default) per the zero-downtime migration rule.
    maintenance_mode = models.BooleanField(
        default=False,
        db_default=False,
        help_text="When True, non-admin write requests are rejected with 503 and all users see a maintenance notice.",
    )
    # The 1000-character cap is also declared on the admin serializer, which is
    # where API input is validated. It is repeated here as a model validator
    # because the serializer is not the only write path: the Django admin form
    # (accounts/admin.py SiteSettingAdminForm) declares no length check of its
    # own, and management commands and shell sessions write the field directly.
    # Without this, those paths could store an unbounded notice that then
    # lands in every 503 body on the instance.
    maintenance_message = models.TextField(
        blank=True,
        default="",
        db_default="",
        validators=[MaxLengthValidator(MAINTENANCE_MESSAGE_MAX_LENGTH)],
        help_text="Plain-text notice shown to users while maintenance mode is active. Blank uses the built-in default.",
    )
    # A maintenance window announced in advance (#1128). ``maintenance_mode`` above
    # keeps meaning "turned on by hand"; whether maintenance is in effect is
    # maintenance_active(). Named for what was planned, not for what happened: there
    # is no "started at" column, because the start time passing IS the start. Both
    # nullable with no index: a zero-downtime AddField.
    maintenance_scheduled_start_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            "When a scheduled maintenance window begins and non-admin writes stop (UTC). While a "
            "window is active the maintenance mode box stays unticked; clear this start to end "
            "it. Blank means no window."
        ),
    )
    maintenance_expected_end_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            "When the scheduled window is expected to be over (UTC). An estimate shown to people: "
            "it never turns maintenance off. Needs a scheduled start."
        ),
    )
    # Personal access token lifetime policy (#1572). Both nullable, and null is
    # today's behavior: no site maximum (a token may omit expires_at and never
    # expire; the built-in PAT_HARD_MAX_LIFETIME_DAYS cap still applies to an
    # expiry that is given) and no default. They govern token CREATION only:
    # existing tokens keep the expiry they were issued with. The validators
    # repeat the serializer's bounds for the Django admin path, as
    # maintenance_message does; clean() adds the default <= max rule there.
    pat_max_lifetime_days = models.PositiveSmallIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(PAT_HARD_MAX_LIFETIME_DAYS)],
        help_text=(
            "Maximum lifetime of a new personal access token, in days (1-365). When set, every "
            "new token must have an expiry within this many days. Blank means no site maximum. "
            "Existing tokens are not affected."
        ),
    )
    pat_default_lifetime_days = models.PositiveSmallIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(PAT_HARD_MAX_LIFETIME_DAYS)],
        help_text=(
            "Expiry pre-filled when someone creates a personal access token, in days from today "
            "(1-365, at most the maximum). Blank means no expiry is pre-filled."
        ),
    )

    # Runtime docs base URL for the in-app help links (#2604). Null is the
    # default and today's behavior: the SPA uses its build-time
    # VITE_DOCS_BASE_URL, else docs.visiban.com. It exists so an air-gapped
    # operator on the stock release image (where the build arg cannot be set)
    # can point help at an internal mirror. Nullable, no index: a zero-downtime
    # AddField. The validator repeats the serializer's for the Django admin
    # path, as maintenance_message does.
    docs_base_url = models.CharField(
        max_length=DOCS_BASE_URL_MAX_LENGTH,
        null=True,
        blank=True,
        validators=[validate_docs_base_url],
        help_text=(
            "Base address of the documentation the in-app help links open, http:// or https:// "
            "only. Used as given, with no version added. Blank uses the build-time setting, "
            "else docs.visiban.com."
        ),
    )

    # When this install took the "quiet defaults" release (#3174). Set once by
    # the data step of accounts migration 0043 and never written by the API.
    # People who joined before it get a one-time "what changed" line; people who
    # joined at or after it never saw the old behavior and do not. Null means
    # the marker was never recorded, which the eligibility check treats as "no
    # upgrade line for anyone" (fail closed: a stray upgrade message is worse
    # than a missing one). Nullable, no index: a zero-downtime AddField.
    quiet_defaults_upgraded_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            "When this install upgraded to the release that quieted board defaults (#3174). "
            "Set by a migration; accounts that joined before it see a one-time upgrade note."
        ),
    )

    # Whether people must confirm their email address before signing in (#3647).
    # Read it with accounts.email_confirmation, which lets the
    # EMAIL_VERIFICATION environment variable win. Three states: null is "never
    # decided", which only a new install has (migration 0053 stores False on an
    # existing one) and which behaves as False. A write path that does not mean
    # to decide must leave null alone. Nullable, no index: a zero-downtime AddField.
    require_email_confirmation = models.BooleanField(
        null=True,
        blank=True,
        default=None,
        help_text=(
            "Whether people must confirm their email address before signing in. The "
            "EMAIL_VERIFICATION environment variable wins when set. Null means never decided, "
            "which behaves as False."
        ),
    )
    # The id of the user who asked for confirmation to be turned on. A plain id
    # rather than a foreign key: it is a note about a past request, and deleting
    # that user must neither fail nor touch this row.
    email_confirmation_requested_by = models.BigIntegerField(
        null=True,
        blank=True,
        help_text="Id of the user who asked to require email confirmation. Set by the server.",
    )

    class Meta:
        db_table = "site_settings"

    def clean(self):
        super().clean()
        # A default the maximum would refuse would pre-fill a value the create
        # request then fails on. Checked here for the Django admin form; the
        # admin API serializer checks the same rule against the merged state.
        if (
            self.pat_max_lifetime_days is not None
            and self.pat_default_lifetime_days is not None
            and self.pat_default_lifetime_days > self.pat_max_lifetime_days
        ):
            raise ValidationError({
                "pat_default_lifetime_days": "The default expiry cannot be longer than the maximum lifetime.",
            })

    def maintenance_in_effect(self, now=None) -> bool:
        """Whether this row says writes are blocked at ``now`` (default: the current time)."""
        return maintenance_active(
            self.maintenance_mode,
            self.maintenance_scheduled_start_at,
            timezone.now() if now is None else now,
        )

    def end_maintenance(self) -> list[str]:
        """Turn maintenance off and drop any window; return the fields to save (#1128).

        The one "off" for the admin API, the management command and Django admin.
        Clearing ``maintenance_mode`` alone would leave an active window blocking
        writes, and a future one would switch maintenance back on later, after an
        operator had said "off".
        """
        self.maintenance_mode = False
        self.maintenance_scheduled_start_at = None
        self.maintenance_expected_end_at = None
        return [
            "maintenance_mode",
            "maintenance_scheduled_start_at",
            "maintenance_expected_end_at",
        ]

    def save(self, *args, **kwargs):
        # Enforce singleton: the row always has pk=1.
        self.pk = 1
        super().save(*args, **kwargs)
        # Invalidate caches so the new values take effect immediately without
        # waiting for the TTL to expire.
        #
        # Done TWICE, deliberately (#1126). The immediate eviction is the
        # original behavior and is what makes the new value visible to any
        # reader in this same process — including a test, which runs inside a
        # transaction that never commits.
        #
        # The repeat at commit time closes a race that only exists once the
        # caller wraps this in a transaction, which AdminSettingsView.patch now
        # does so the setting and its audit rows land together: evicting a key
        # mid-transaction lets another worker read the still-old *committed* row
        # and repopulate the cache with a stale value, which would then survive
        # until the 60s TTL expired — precisely the "no restart required"
        # guarantee get_maintenance_state() exists to provide. Evicting again
        # after commit means the next reader repopulates from the new row.
        #
        # cache.delete is idempotent, so the second eviction costs a round trip
        # and nothing else. Under autocommit both fire back to back.
        _invalidate_site_setting_caches()
        transaction.on_commit(_invalidate_site_setting_caches)

    @classmethod
    def get(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj

    @property
    def require_invite_for_registration(self):
        """Backward-compat shim: returns True when registration is not open."""
        return self.registration_mode != self.RegistrationMode.OPEN


class SiteEmailSetting(models.Model):
    """Singleton holding DB-backed outbound SMTP configuration (#306).

    Always access via ``SiteEmailSetting.get()``.

    Why this is a separate model and not fields on ``SiteSetting``
    -------------------------------------------------------------
    The reason is already written down in this file. The comment on
    ``AUDITED_SITE_SETTING_FIELDS`` below warns that the day a ``SiteSetting``
    field holds an SMTP password or an OIDC client secret, a generic loop would
    copy that value verbatim into the audit log, and the rows are never
    rewritten.

    That day is this model. Keeping the secret in its own table makes "this
    column is never diffed into the audit log" a structural property rather
    than a discipline that every future edit of ``SiteSettingSerializer`` and
    ``record_site_setting_changes`` has to remember.

    The read patterns also differ sharply: ``SiteSetting`` is read on nearly
    every request through cached projections (``MaintenanceModeMiddleware``
    alone calls ``get_maintenance_state()`` per request), whereas this row is
    read only when mail is actually sent. It therefore has **no cache layer**
    on purpose — a 60s TTL here would be machinery with nothing to do.

    Precedence: all-or-nothing, never a field-level merge
    ----------------------------------------------------
    ``config_source`` alone decides whether env vars or this row configure
    outbound mail. Fields are never merged across the two sources. A merge is
    exactly how a half-filled row silently breaks mail — host from the DB,
    password from the env — and it produces states no operator can describe in
    a support ticket.

    The serializer refuses to set ``config_source='database'`` unless
    :meth:`db_config_is_complete` passes, so the realistic "admin saved host and
    port, then got interrupted" case leaves a harmless draft row with
    ``config_source`` still ``env``: existing env configuration keeps working,
    untouched. See ``visiban.mail.resolve_email_config``.
    """

    class ConfigSource(models.TextChoices):
        ENV = "env", "Environment variables"
        DATABASE = "database", "Stored in this admin UI"

    # Defaults to ENV so an existing install upgrading to this release behaves
    # exactly as it did before: the DB row materializes empty and is ignored
    # until an operator deliberately switches the source over.
    config_source = models.CharField(
        max_length=16,
        choices=ConfigSource.choices,
        default=ConfigSource.ENV,
        help_text=(
            "Which source configures outbound mail: 'env' uses the EMAIL_* "
            "environment variables, 'database' uses the fields on this row. "
            "Never a field-level merge of the two."
        ),
    )
    host = models.CharField(
        max_length=255,
        blank=True,
        default="",
        help_text="SMTP server hostname.",
    )
    port = models.PositiveIntegerField(
        default=587,
        help_text="SMTP server port. 587 for STARTTLS, 465 for implicit SSL, 25 for unencrypted.",
    )
    username = models.CharField(
        max_length=255,
        blank=True,
        default="",
        help_text="SMTP authentication username. Blank means the relay accepts unauthenticated mail.",
    )
    # Ciphertext, never plaintext. Format and key derivation live in
    # visiban.crypto; the value is written only through set_password() and read
    # only through get_password().
    password_ciphertext = models.TextField(
        blank=True,
        default="",
        help_text=(
            "SMTP password, encrypted at rest (see visiban.crypto). Never "
            "returned by the API and never written to the audit log."
        ),
    )
    use_tls = models.BooleanField(
        default=True,
        help_text="Use STARTTLS. Mutually exclusive with use_ssl.",
    )
    use_ssl = models.BooleanField(
        default=False,
        help_text="Use implicit TLS/SSL. Mutually exclusive with use_tls.",
    )
    from_email = models.CharField(
        max_length=255,
        blank=True,
        default="",
        help_text="Envelope sender for all outbound mail when config_source is 'database'.",
    )
    timeout = models.PositiveIntegerField(
        default=10,
        help_text="Socket timeout in seconds for SMTP connections.",
    )

    class Meta:
        db_table = "site_email_settings"

    def save(self, *args, **kwargs):
        # Enforce singleton: the row always has pk=1. Deliberately duplicated
        # from SiteSetting.save() rather than factored into a shared base — at
        # two instances the bodies already diverge (SiteSetting does a
        # double cache invalidation this model has no need for), and a base
        # class would have to grow hooks for a difference that is only eight
        # lines of duplication.
        self.pk = 1
        super().save(*args, **kwargs)

    @classmethod
    def get(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj

    def set_password(self, plaintext: str) -> None:
        """Encrypt and store the SMTP password. Empty string clears it."""
        from visiban.crypto import encrypt_secret

        self.password_ciphertext = encrypt_secret(plaintext)

    def get_password(self) -> str:
        """Decrypt the stored SMTP password.

        Raises ``visiban.crypto.SecretDecryptionError`` when the instance
        encryption key has changed since the password was stored.
        """
        from visiban.crypto import decrypt_secret

        return decrypt_secret(self.password_ciphertext)

    @property
    def password_set(self) -> bool:
        return bool(self.password_ciphertext)

    @property
    def password_decryptable(self) -> bool:
        """False when the encryption key changed and the password is lost.

        Cheap: compares a stored key fingerprint, performing no decryption, so
        it is safe to call on the admin GET path.
        """
        from visiban.crypto import secret_is_decryptable

        return secret_is_decryptable(self.password_ciphertext)

    def db_config_is_complete(self) -> bool:
        """Whether this row holds enough to actually send mail.

        A password is required only when a username is set: unauthenticated
        relays (a local Postfix, an SES VPC endpoint) are a real deployment
        shape, and demanding a password there would block a valid configuration.
        """
        if not self.host or not self.from_email:
            return False
        if self.username and not self.password_ciphertext:
            return False
        return True


def _session_epoch_after(is_active):
    """The ``session_epoch`` to store with *is_active*, as an UPDATE expression.

    A new value when the stored ``is_active`` differs from the one being
    written, in either direction; the stored value otherwise. The database
    makes the comparison inside the same UPDATE, so it needs no extra read and
    no lock, and an instance loaded earlier cannot write an old epoch back.
    """
    return Case(
        When(~Q(is_active=is_active), then=Value(secrets.token_hex(16))),
        default=F("session_epoch"),
    )


class AccountQuerySet(models.QuerySet):
    def update(self, **kwargs):
        # Accounts can be switched off and on without ``User.save()``: a script
        # or an extension may call ``update()`` or ``bulk_update()`` (#3604).
        # ``bulk_create(update_conflicts=True)`` does not come through here; a
        # caller that updates ``is_active`` that way sets ``session_epoch`` too.
        if "is_active" in kwargs and "session_epoch" not in kwargs:
            kwargs["session_epoch"] = _session_epoch_after(kwargs["is_active"])
        return super().update(**kwargs)

    update.alters_data = True


class AccountManager(UserManager.from_queryset(AccountQuerySet)):
    """Django's ``UserManager`` over ``AccountQuerySet``."""


class User(AbstractUser):
    """Extended user model. django-allauth handles OAuth linkage."""

    objects = AccountManager()

    class Theme(models.TextChoices):
        SYSTEM = "system", "Follow operating system preference"
        DARK = "dark", "Always dark"
        LIGHT = "light", "Always light"

    # Uses blank=True (empty string) rather than null=True as the "no avatar"
    # sentinel.  The 1.0 API contract is: absent avatar → "".  Changing this
    # to null=True post-1.0 would be a breaking serializer change.
    avatar_url = models.URLField(blank=True)
    display_name = models.CharField(max_length=150, blank=True)
    is_site_admin = models.BooleanField(default=False)
    # For a superuser this is always true: the post_save signal in
    # accounts/signals.py re-grants it, and the admin API refuses to clear it.
    # It is independent of is_site_admin only for non-superusers.
    can_access_all_content = models.BooleanField(
        default=False,
        help_text="Grants read/write access to all boards and groups on this instance regardless of membership. Always true for a superuser; independent of is_site_admin for other users.",
    )
    must_change_password = models.BooleanField(default=False)
    must_change_username = models.BooleanField(default=False)
    timezone = models.CharField(max_length=64, blank=True, default="")
    # --- In-app notification preferences ---------------------------------
    notif_card_assigned = models.BooleanField(default=True)
    notif_mentioned = models.BooleanField(default=True)
    notif_due_soon = models.BooleanField(default=False)
    notif_card_moved = models.BooleanField(default=False)
    notif_comment_added = models.BooleanField(default=False)
    notif_board_invite = models.BooleanField(default=True)
    # Split out of notif_due_soon in 1.2 (#356). Staleness and "due within 24h"
    # are different events with different audiences, and one flag could not mean
    # both: the settings UI labeled notif_due_soon "24h warning before a card you
    # own is due" while the only thing it actually gated was the staleness scan.
    # Existing values are copied across in the migration, so no user's effective
    # staleness setting changes.
    # The email_notif_* and notif_stale fields carry ``db_default`` as well as
    # ``default``: AddField drops the column default on PostgreSQL, so an old pod
    # inserting a User mid-rolling-deploy would otherwise hit NOT NULL (#1661).
    notif_stale = models.BooleanField(default=False, db_default=False)

    # --- Email notification preferences (#356) ----------------------------
    # Outbound email for the in-app events above that support it (four from #356,
    # plus comment_added from #1295), opted into per event per user.
    #
    # All of them default to False, and that is the whole safety story for the
    # feature: an existing install that upgrades and already has SMTP configured
    # must not suddenly start mailing every member of every board. Nothing is
    # sent until a user turns one of these on for themselves. The asymmetry with
    # notif_card_assigned (in-app, default True) is deliberate — an in-app badge
    # a user can ignore is not the same commitment as mail in their inbox.
    #
    # Email rides on the in-app notification: the row is what triggers delivery,
    # so an email preference is inert while its in-app counterpart is off. The
    # settings UI disables it and says so.
    email_notif_card_assigned = models.BooleanField(default=False, db_default=False)
    email_notif_mentioned = models.BooleanField(default=False, db_default=False)
    email_notif_due_soon = models.BooleanField(default=False, db_default=False)
    email_notif_card_moved = models.BooleanField(default=False, db_default=False)
    # Added by #1295 for the #1277 COMMENT_ADDED notification. Same default-False
    # rule as the four above, for the same reason: an upgrade must not start
    # mailing card watchers about every comment.
    email_notif_comment_added = models.BooleanField(default=False, db_default=False)
    date_format = models.CharField(max_length=16, blank=True, default="MM/DD/YYYY")
    time_format = models.CharField(max_length=4, blank=True, default="12h")
    number_locale = models.CharField(max_length=16, blank=True, default="en-US")
    close_editor_on_enter = models.BooleanField(default=True)
    has_completed_tour = models.BooleanField(default=False)
    theme = models.CharField(
        max_length=8,
        choices=Theme.choices,
        default=Theme.SYSTEM,
        blank=True,
    )
    # --- Quiet defaults (#3174, #3176) ---------------------------------------
    # Whether this person sees a board's column rules (entry requirements and
    # stale thresholds) all the time. Deliberately tri-state rather than a
    # boolean plus a separate "has chosen" flag, which could drift apart:
    #   None  = has not chosen; follows the default, which is "show a column's
    #           rules when a card is headed into it". There is no site-wide
    #           setting for that default yet (deferred by the owner, 2026-12-16);
    #           when one ships, None follows it instead.
    #   True  = always show.
    #   False = show only when relevant (a card is headed in).
    # Presentation only: column rules stay in every role's payload whatever
    # this says, and a board's ``always_show_column_rules`` lock wins over it.
    # Nullable, so the AddField is metadata-only and needs no db_default.
    show_column_rules = models.BooleanField(null=True, blank=True, default=None)
    # Whether the board Filters panel opens with its Advanced section expanded
    # (#3176). Stored on the account rather than in localStorage because the
    # spec asks for it to follow the person across devices. Tri-state like
    # ``show_column_rules`` above (#3204):
    #   None  = has not chosen. Advanced starts closed, and the client may seed
    #           it open once (#3199: a saved filter or Recent row uses a field
    #           that moved behind Advanced). Seeding runs only while this is
    #           None, so it happens once per account, not once per browser.
    #   True / False = the person's choice (or the seed's write); never
    #           re-seeded on any browser.
    # Nullable, so an old pod's INSERT that omits the column gets NULL and
    # needs no ``db_default`` (#1661).
    advanced_filters_open = models.BooleanField(null=True, blank=True, default=None)
    # The board to open automatically after login. SET_NULL so that deleting a
    # board never cascades to deleting the user. The frontend verifies access
    # before redirecting to prevent an IDOR leak via a stale FK.
    default_board = models.ForeignKey(
        "boards.Board",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    # #1273: the allauth EmailAddress row created (or adopted) by a self-service
    # email change awaiting confirmation under EMAIL_VERIFICATION=mandatory.
    # Tracked explicitly rather than inferred from "unverified and non-primary",
    # because social signup and allauth's own /accounts/email/ page create rows
    # of that shape that are not change requests. SET_NULL: if allauth removes
    # the row the pending change is simply gone. db_index=False because the
    # index is declared in Meta.indexes and built concurrently (migration 0032).
    pending_email_address = models.ForeignKey(
        "account.EmailAddress",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
        db_index=False,
    )

    # --- Sessions end when the account is deactivated (#3604) ---------------
    # Part of the session auth hash, next to the password. ``save()`` and
    # ``AccountQuerySet.update()`` give it a new value whenever the stored
    # ``is_active`` changes, so a session signed in before a deactivation does
    # not match after a reactivation, whichever route made either change. That
    # is the mechanism a password change already uses to end sessions, so REST,
    # the server-rendered pages and open WebSockets follow it with no code of
    # their own, on every session engine and without a scan of the sessions.
    # Changing it on reactivation as well covers accounts deactivated before
    # this column existed. Null: never deactivated or reactivated since then,
    # and the hash is Django's own, so an upgrade signs nobody out. Not a
    # secret (the hash is keyed by SECRET_KEY) and never served by the API.
    session_epoch = models.CharField(max_length=32, null=True, blank=True, editable=False)

    def _get_session_auth_hash(self, secret=None):
        """Django's session auth hash, with ``session_epoch`` once it is set.

        Overrides the private method because it is the one both public ones
        (``get_session_auth_hash`` and ``get_session_auth_fallback_hash``)
        call, so the epoch also counts under a ``SECRET_KEY_FALLBACKS`` key.
        """
        password_hash = super()._get_session_auth_hash(secret=secret)
        if self.session_epoch is None:
            return password_hash
        return salted_hmac(
            "accounts.models.User.session_epoch",
            f"{self.session_epoch}:{password_hash}",
            secret=secret,
            algorithm="sha256",
        ).hexdigest()

    def save(self, *args, **kwargs):
        update_fields = kwargs.get("update_fields")
        # A full save of an instance loaded without ``is_active`` leaves that
        # column out, and reading it here would add it to the save.
        writes_is_active = (
            "is_active" not in self.get_deferred_fields()
            if update_fields is None
            else "is_active" in update_fields
        )
        if self.pk is None or self._state.adding or not writes_is_active:
            return super().save(*args, **kwargs)
        self.session_epoch = _session_epoch_after(self.is_active)
        if update_fields is not None:
            kwargs["update_fields"] = {*update_fields, "session_epoch"}
        try:
            return super().save(*args, **kwargs)
        finally:
            # The attribute holds an expression, not the stored value. Without
            # it the field is deferred and is read again when next used.
            self.__dict__.pop("session_epoch", None)

    # --- Login-time password hash upgrade (#1601) ---------------------------
    # Django's check_password() rewrites the stored hash when it was made with a
    # hasher or work factor that is no longer the preferred one. Its stock
    # setter saves unconditionally. These overrides make that write
    # conditional on the row still holding the hash the upgrade was derived
    # from, so a password set, reset or change committed by another transaction
    # is never replaced by an upgraded copy of the hash it superseded. Every
    # caller (ModelBackend, EmailBackend, the change-password and allauth
    # flows) goes through these methods, so the rule holds in one place.

    def _upgrade_password_hash(self, raw_password, stored_hash):
        self.set_password(raw_password)
        # A hash upgrade is not a password change.
        self._password = None
        updated = type(self)._default_manager.filter(pk=self.pk, password=stored_hash).update(
            password=self.password
        )
        if not updated:
            # The row moved on: keep the instance on the hash it was read with,
            # so callers that compare it with a fresh read (the login re-check
            # under lock_user_row) see that the row changed.
            self.password = stored_hash

    def check_password(self, raw_password):
        stored_hash = self.password

        def setter(raw_password):
            self._upgrade_password_hash(raw_password, stored_hash)

        return check_password(raw_password, stored_hash, setter)

    async def acheck_password(self, raw_password):
        stored_hash = self.password

        async def setter(raw_password):
            await sync_to_async(self._upgrade_password_hash)(raw_password, stored_hash)

        return await acheck_password(raw_password, stored_hash, setter)

    class Meta:
        db_table = "users"
        constraints = [
            UniqueConstraint(Lower("username"), name="unique_username_ci"),
        ]
        indexes = [
            # Partial index covering only the tiny set of site-admin users.
            # BoardFullSerializer.get_members() filters by can_access_all_content=True
            # on every /full/ request; without this index the query scans the full
            # user table even though virtually all rows have the field False.
            models.Index(
                fields=["can_access_all_content"],
                name="user_can_access_all_idx",
                condition=models.Q(can_access_all_content=True),
            ),
            # Serves the SET_NULL lookup Django runs whenever an EmailAddress is
            # deleted. Partial: only accounts with a change in flight have a value.
            models.Index(
                fields=["pending_email_address"],
                name="user_pending_email_addr_idx",
                condition=models.Q(pending_email_address__isnull=False),
            ),
            # #1222: serves the email-login resolution path
            # (accounts.backends.resolve_login_user), which does
            # ``email__iexact=identifier``. On PostgreSQL Django's ``iexact``
            # lookup compiles to ``UPPER(email) = UPPER(%s)`` (see
            # DatabaseOperations.lookup_cast in
            # django/db/backends/postgresql/operations.py), NOT
            # ``LOWER(email) = ...`` — a ``Lower(email)`` index would never be
            # selected by the planner for this query. The expression here must
            # match that compilation exactly, verified via EXPLAIN rather than
            # assumed (see the migration and its test for the confirmation).
            # Built concurrently (migration 0033) since ``users`` is a
            # populated table.
            models.Index(Upper("email"), name="user_email_upper_idx"),
        ]


class UserNoticeDismissal(models.Model):
    """One one-time notice this person has dismissed (#3174).

    Why a child table and not a boolean per message on ``User``: the identity
    payload is pinned (#1664) and every release would add more columns to it.
    Why not a JSON list on ``User``: two tabs dismissing different notices at
    once would each write back the list they read, and one dismissal would be
    lost. Here each dismissal is its own row and the write is an idempotent
    insert, so concurrent dismissals cannot overwrite each other.

    ``key`` is a closed set. A new notice adds a ``Key`` value (additive); a
    value is never removed or renamed, because the frontend keys its messages
    on it and the list is published on ``/auth/me/`` as ``dismissed_notices``.
    """

    class Key(models.TextChoices):
        TIP_SUB_COLUMNS = "tip_sub_columns", "First-meet tip: sub-columns"
        TIP_TRACKS = "tip_tracks", "First-meet tip: tracks"
        TIP_ENTRY_REQUIREMENTS = "tip_entry_requirements", "First-meet tip: entry requirements"
        UPGRADE_LINE = "upgrade_line", "One-time upgrade note"
        UPGRADE_LINE_ADMIN = "upgrade_line_admin", "One-time upgrade note for board admins"
        MOVED_BOARD_ACTIONS = "moved_board_actions", "One-time note: board actions moved"
        MOVED_VIEW = "moved_view", "One-time note: show-as modes moved"
        TIP_COMPACT_MARKS = "tip_compact_marks", "One-time note: marks on compact cards"
        TIP_CHILD_CARDS = "tip_child_cards", "One-time line: child cards pointer"
        TIP_DIMENSIONS = "tip_dimensions", "First-meet tip: dimensions"
        TIP_CHILD_CARDS_USE = "tip_child_cards_use", "First-meet tip: child cards on a card"

    # The notices that only make sense to someone who used Visiban before the
    # quiet-defaults release; see ``dismissed_notice_keys``. The "Moved here"
    # notes (#3127) describe the toolbar of that same release, so only people
    # who knew the old toolbar are eligible for them too.
    UPGRADE_KEYS = (Key.UPGRADE_LINE, Key.UPGRADE_LINE_ADMIN, Key.MOVED_BOARD_ACTIONS, Key.MOVED_VIEW)

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="notice_dismissals")
    key = models.CharField(max_length=32, choices=Key.choices)
    dismissed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "user_notice_dismissals"
        constraints = [
            UniqueConstraint(fields=["user", "key"], name="user_notice_dismissal_unique"),
        ]

    def __str__(self):
        return f"{self.user_id}:{self.key}"


def dismissed_notice_keys(user) -> list[str]:
    """The notice keys ``user`` should not be shown, sorted (#3174).

    The rows the person dismissed, plus every ``UPGRADE_KEYS`` notice (the
    upgrade notes and the "Moved here" notes) whenever the person is not
    eligible for them. Eligible means the install recorded when it took
    the quiet-defaults release (``SiteSetting.quiet_defaults_upgraded_at``) and
    the account was created before that: only those people ever saw the old
    behavior the note describes. A null marker makes nobody eligible (fail
    closed: no stray upgrade message on an install whose history is unknown).

    Computed on the server so every client agrees, and so a new account never
    needs a per-user write to suppress a note it should never see. One query
    for the rows; the marker is a cached read.
    """
    keys = set(user.notice_dismissals.values_list("key", flat=True))
    upgraded_at = get_quiet_defaults_upgraded_at()
    joined = getattr(user, "date_joined", None)
    if upgraded_at is None or joined is None or joined >= upgraded_at:
        keys.update(str(k) for k in UserNoticeDismissal.UPGRADE_KEYS)
    return sorted(keys)


class PersonalAccessToken(models.Model):
    """Named, revocable API token for a user.

    The raw token value is generated once and never stored — only a SHA-256
    hash is persisted. On every authenticated request the hash of the
    Authorization header value is compared against this column.

    Invariants:
    - A user may hold at most PAT_MAX_PER_USER (10) active tokens.
    - All tokens for a user are deleted when their password is changed or
      reset through the web interface, the API or the Django admin (the
      helpers in ``accounts.credentials``; registry Rule 3 lists the callers),
      so that a compromised account cannot retain API access after a
      credential reset.
    - expires_at is nullable; null means the token never expires.
    - scopes is nullable; null means "legacy" (see the field comment).
    """

    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name="personal_access_tokens",
    )
    name = models.CharField(max_length=64)
    # First 8 chars of the raw token ("vbn_XXXX") — safe for display.
    prefix = models.CharField(max_length=8)
    token_hash = models.CharField(max_length=64, unique=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    # Allow-list of scopes this token carries. THREE distinct states — note that
    # the empty-list meaning is the INVERSE of the other list-valued JSONFields
    # in this codebase (Board.allowed_priorities, Group.allowed_priorities,
    # where [] means "no restriction"):
    #   None  — "legacy": issued before #1110, carries the owner's full REST
    #           authority exactly as before, but can never satisfy an mcp:*
    #           requirement. Reachable only by pre-existing rows; no write path
    #           may persist None.
    #   []    — NO authority at all. Denied everywhere. Not "unrestricted".
    #   [...] — exactly the listed scopes, with no implication between them.
    scopes = models.JSONField(null=True, blank=True, default=None)
    # The scope requirement this token actually satisfied on its most recent
    # request ("legacy" for an unscoped token). Recorded rather than a constant
    # so the audit trail shows the authority that was exercised, not the
    # authority that was configured. Written in the same UPDATE as last_used_at
    # — the PAT hot path must not gain a second write.
    last_used_scope = models.CharField(max_length=64, null=True, blank=True)

    class Meta:
        db_table = "personal_access_tokens"
        ordering = ["-created_at"]

    @classmethod
    def generate(cls, user, name, expires_at=None, scopes=None):
        """Create a new token, persist the hash, return (instance, raw_token).

        The raw_token is the only time the plain-text value is available — the
        caller must return it to the user exactly once and never again.

        `scopes=None` creates a legacy, unscoped token. Every API write path
        passes an explicit list; the default exists so that pre-#1110 callers
        (and the tests that assert pre-#1110 behavior) keep working unchanged.
        """
        raw = PAT_PREFIX + secrets.token_hex(20)  # "vbn_" + 40 hex chars
        token_hash = hashlib.sha256(raw.encode()).hexdigest()
        prefix = raw[:8]
        instance = cls.objects.create(
            user=user,
            name=name,
            prefix=prefix,
            token_hash=token_hash,
            expires_at=expires_at,
            scopes=scopes,
        )
        return instance, raw

    @property
    def is_legacy(self) -> bool:
        """True for tokens issued before scopes existed (scopes IS NULL).

        Deliberately distinguishes None from [] — an empty list is an explicit
        grant of nothing, not an absent grant.
        """
        return self.scopes is None


class InviteLink(models.Model):
    """Site-wide registration invite link.

    The raw token is generated once and never stored — only a SHA-256 hash is
    persisted. The raw value is returned exactly once at creation.

    Invariants:
    - At most MAX_ACTIVE_INVITE_LINKS (50) non-expired, non-revoked, non-used
      links may be active at once (enforced at the view layer).
    - single_use links are consumed atomically via select_for_update() at
      registration time to prevent race-condition double-use.
    - A link admits accounts only while its creator is an active site admin:
      validate_invite_token re-checks the creator at redemption
      (accounts.invite_utils.site_invite_creator_admits), and the admin list
      and caps apply the same rule.
    - A creator's pending links are revoked (revoked_at set) when the creator
      is deactivated through the admin API, or loses site admin through the
      admin API or ``set_site_admin --revoke``
      (accounts.invite_utils.revoke_site_invite_links).
    """

    VALID_TTL_DAYS = (1, 7, 30)  # Choices offered in the UI; None = never expires.

    class Delivery(models.TextChoices):
        LINK = "link"
        EMAIL = "email"

    token_hash = models.CharField(max_length=64, unique=True, db_index=True)
    # First 8 chars of the raw token ("vbnl_XXX") — safe for display.
    prefix = models.CharField(max_length=8)
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name="created_invite_links",
    )
    expires_at = models.DateTimeField(null=True, blank=True)
    single_use = models.BooleanField(default=False)
    used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    # Defense-in-depth audit counter: incremented on every successful
    # consumption, even for multi-use links. If a multi-use link is leaked,
    # this gives operators visibility into how widely it was used before
    # they revoked it.
    use_count = models.PositiveIntegerField(default=0)
    # How the link reached its recipient (#731): "link" links are copied by an
    # admin and count against MAX_ACTIVE_INVITE_LINKS; "email" links are sent
    # straight to one address by the send endpoint and are capped separately
    # (MAX_PENDING_EMAILED_INVITE_LINKS). The plaintext address is never stored;
    # see recipient_hash below.
    delivery = models.CharField(
        max_length=8, choices=Delivery.choices, default=Delivery.LINK,
        # db_default keeps the column default in the database after AddField
        # (Django drops a plain default), so a pre-#731 pod still running
        # during a rolling deploy can INSERT without hitting NOT NULL.
        db_default=Delivery.LINK,
    )
    # Keyed hash of the address an emailed invite was sent to (#1703; see
    # visiban/invite_recipient.py). Redemption compares it with the redeeming
    # account's addresses. NULL for shareable links and for emailed invites
    # minted before #1703, which redeem as they always have. Never serialized.
    recipient_hash = models.CharField(max_length=64, null=True, blank=True, editable=False)

    class Meta:
        db_table = "invite_links"
        ordering = ["-created_at"]

    @classmethod
    def generate(
        cls, created_by, expires_at=None, single_use=False, delivery=None, recipient_email=None,
    ):
        """Create a new link, persist the hash, return (instance, raw_token).

        The raw_token is the only time the plain-text value is available — the
        caller must return it to the user exactly once and never again.

        ``recipient_email`` (the send-invite endpoint's address) binds the
        invite to that address (#1703); only its keyed hash is stored.
        """
        from visiban.invite_recipient import hash_recipient

        delivery = delivery or cls.Delivery.LINK
        recipient_hash = hash_recipient(recipient_email)
        # An emailed invite is always bound to its address (#1703): minting one
        # without an address would silently create an invite anyone can use.
        if delivery == cls.Delivery.EMAIL and recipient_hash is None:
            raise ValueError("An emailed site invite needs a recipient_email.")
        raw = INVITE_LINK_PREFIX + secrets.token_hex(20)  # "vbnl_" + 40 hex chars
        token_hash = hashlib.sha256(raw.encode()).hexdigest()
        prefix = raw[:8]
        instance = cls.objects.create(
            created_by=created_by,
            token_hash=token_hash,
            prefix=prefix,
            expires_at=expires_at,
            single_use=single_use,
            delivery=delivery,
            recipient_hash=recipient_hash,
        )
        return instance, raw

    @property
    def status(self):
        """Return human-readable status: pending / used / expired / revoked."""
        if self.revoked_at:
            return "revoked"
        if self.used_at:
            return "used"
        if self.expires_at and self.expires_at < timezone.now():
            return "expired"
        return "pending"

    @property
    def is_valid(self):
        return self.status == "pending"


class InviteLinkRedemption(models.Model):
    """Per-email record of a multi-use invite link redemption (#925).

    A multi-use invite link (``InviteLink.single_use=False``) can otherwise be
    redeemed multiple times by the same email — defeating the "one invite per
    person" expectation when the link leaks.  Storing a SHA-256 hash of the
    normalised email (lowercase + strip; no Gmail dot/plus collapsing — that
    would silently break legitimate aliasing) and enforcing a unique constraint
    on ``(invite_link, email_hash)`` blocks repeat redemptions while keeping
    audit data hash-only for privacy.

    Hash-only storage is irreversible: operators investigating "who redeemed
    this link" see only hashes.  This is intentional; the trade-off is that
    debugging requires the original email to recompute the hash.

    Single-use links do not need this table — the existing ``used_at`` flag
    already gates re-use.
    """

    invite_link = models.ForeignKey(
        InviteLink,
        on_delete=models.CASCADE,
        related_name="redemptions",
    )
    email_hash = models.CharField(max_length=64)
    redeemed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "invite_link_redemptions"
        unique_together = [("invite_link", "email_hash")]
        indexes = [
            models.Index(
                fields=["invite_link", "redeemed_at"],
                name="invite_redm_invite__idx",
            ),
        ]


# ---------------------------------------------------------------------------
# Admin action audit log (#1126)
# ---------------------------------------------------------------------------

# The SiteSetting fields captured by snapshot_site_setting(), so the three write
# paths (admin API, management command, Django admin) all diff the same set.
# A new operator-set SiteSetting field belongs here AND needs its own branch in
# record_site_setting_changes() below.
#
# This tuple is consumed ONLY by snapshot_site_setting(). record_site_setting_changes()
# does NOT loop over it — it is a hand-written branch per field, and that
# is deliberate: each field needs its own decision about what is safe to persist
# into an append-only, queryable table, and about which action name describes it.
# Do not "simplify" those branches into a loop over this tuple. The values
# persisted today are enums, booleans, small integers, the admin's own notice
# text and the public docs address (served to anonymous visitors, and refused
# with embedded credentials by validate_docs_base_url); the day a field holds an
# SMTP password or an OIDC client secret, a generic loop would copy that value
# verbatim into the audit log, and the rows are never rewritten.
AUDITED_SITE_SETTING_FIELDS = (
    "maintenance_mode",
    "maintenance_message",
    "maintenance_scheduled_start_at",
    "maintenance_expected_end_at",
    "registration_mode",
    "uploads_enabled",
    "pat_max_lifetime_days",
    "pat_default_lifetime_days",
    "docs_base_url",
    "require_email_confirmation",
)


def snapshot_site_setting(setting) -> dict:
    """Capture the audited fields of ``setting`` before it is mutated.

    Returned as a plain dict rather than a model copy so a caller can hold it
    across a ``save()`` without carrying a second instance that might itself be
    written back by accident.
    """
    return {field: getattr(setting, field) for field in AUDITED_SITE_SETTING_FIELDS}


class AdminActionLog(models.Model):
    """Append-only record of admin control-plane actions (#1126, #1555).

    Why this exists
    ---------------
    ``SiteSetting`` carries instance-wide switches any site admin can flip —
    maintenance mode most consequentially, since it takes write access away
    from everyone at once. Before this table the only trace of such a flip was
    the singleton row's own state: it showed the *current* value and nothing
    about who set it or when. On an instance with more than one site admin
    that makes "who put us into maintenance, and when did it end?" unanswerable
    during a retrospective, which is the question an incident review opens with.

    Scope — deliberately narrow
    ---------------------------
    This is a record of a fixed, enumerable set of admin control-plane actions,
    not a general-purpose audit-log product. Configurable retention, arbitrary
    per-object diffing, SIEM export and compliance reporting are explicitly out
    of scope and belong to the enterprise edition (see
    ``docs/architecture/open-core-boundary.md``). What is here is the same shape
    ``BoardExportLog`` (#842) already established for a board-scoped action,
    lifted to instance scope.

    Why ``actor_id`` is a plain integer and not a ForeignKey
    -------------------------------------------------------
    Same reasoning as ``boards.BoardEvent``: this table is append-only, and a
    ForeignKey would quietly break that. ``on_delete=SET_NULL`` lets deleting a
    user rewrite who did what — and *who* is this table's entire reason to
    exist, so the one edit a FK would permit is the one that must not happen.
    Nothing is given up: the actor is rendered from local columns, so a page of
    rows cannot N+1 on a join, and no code ever traverses the relation.

    Why ``actor_username`` outlives the account
    -------------------------------------------
    ``actor_id`` alone degrades to a dangling integer once the account is gone,
    which answers "who" with a number nobody can resolve. The username is
    therefore snapshotted at write time and kept verbatim.

    This is a deliberate divergence from how the rest of the codebase treats a
    departed user: invite links and group ownership report ``null`` for an
    anonymized creator (see ``docs/api/group-invites.md``), and that is correct for a
    convenience attribution field. It is not correct for a security audit
    record of a privileged instance-wide action — a retrospective that cannot
    name the actor has no value. The retention consequence is real and is
    documented for operators in ``docs/api/admin-action-log.md``; do not "fix" this to
    match the anonymization pattern without replacing it with something that
    still answers the question.

    Retention
    ---------
    There is deliberately no pruner. ``BoardEvent`` has one because it records
    every board mutation; this table records deliberate admin actions (instance
    settings, administrator-set account passwords, operator card-history
    purges, ``card_history.purged``, access-flag changes, account deactivation
    and reactivation, account emails an operator confirmed, and site invite link creation and revocation) and grows slowly, so a retention job would be machinery with
    nothing to do. Retention *policy* tooling is an enterprise concern per the
    open-core boundary — if volume ever justifies pruning (e.g. once #785 adds
    impersonation events), that is the point to revisit, not before.

    Known gap
    ---------
    ``SiteSetting`` can also be written directly from ``manage.py shell`` or any
    other raw ORM caller. Those writes are structurally unauditable here: the
    only choke point that sees all of them is ``SiteSetting.save()``, which has
    no actor to record. Every deliberate operator path (admin API, the
    ``maintenance_mode`` command, Django admin) is instrumented; a raw ORM write
    is not. An empty log therefore means "no audited path made this change",
    not "nothing happened".

    The same holds for account state and site invite links (#1129): a
    ``User.is_active`` or ``InviteLink`` write from the shell, a data migration
    or any raw ORM caller has no actor and records nothing. The audited paths
    are the admin API, the Django admin user form and the management commands
    named on each action.
    """

    class Action(models.TextChoices):
        """Vocabulary for ``action``, as ``<subject>.<verb>`` (matching the
        WebSocket event-name convention used elsewhere in the project).

        Deliberately NOT passed to the field as ``choices=``. Django emits no
        database constraint from ``choices`` — only a Python-level validator and
        a migration on every enum edit — so declaring it here and validating at
        the serializer boundary costs nothing and keeps history verbatim, the
        same trade ``BoardExportLog.role_at_export`` and ``BoardEvent.event``
        already make. Adding #785's impersonation action is then an enum
        addition, not a schema change.
        """

        MAINTENANCE_MODE_ENABLED = "maintenance_mode.enabled", "Maintenance mode enabled"
        MAINTENANCE_MODE_DISABLED = "maintenance_mode.disabled", "Maintenance mode disabled"
        MAINTENANCE_MESSAGE_CHANGED = "maintenance_message.changed", "Maintenance notice changed"
        # A maintenance window planned in advance (#1128): the same instance
        # toggle, set ahead of time. Nothing is recorded when a window starts by
        # itself, since no one acts then; the later "disabled" row names the start.
        MAINTENANCE_WINDOW_SCHEDULED = "maintenance_window.scheduled", "Maintenance window scheduled"
        MAINTENANCE_WINDOW_CHANGED = "maintenance_window.changed", "Maintenance window changed"
        MAINTENANCE_WINDOW_CANCELED = "maintenance_window.canceled", "Maintenance window canceled"
        REGISTRATION_MODE_CHANGED = "registration_mode.changed", "Registration mode changed"
        UPLOADS_ENABLED = "uploads_enabled.enabled", "File uploads enabled"
        UPLOADS_DISABLED = "uploads_enabled.disabled", "File uploads disabled"
        # Personal access token lifetime policy (#1572). Metadata is
        # {"from": days|null, "to": days|null}; null means unset.
        PAT_MAX_LIFETIME_CHANGED = "pat_max_lifetime.changed", "Token maximum lifetime changed"
        PAT_DEFAULT_LIFETIME_CHANGED = "pat_default_lifetime.changed", "Token default expiry changed"
        # Runtime docs base URL for the in-app help links (#2604). Metadata is
        # {"from": url|null, "to": url|null}; null means unset.
        DOCS_BASE_URL_CHANGED = "docs_base_url.changed", "Docs address changed"
        # The "Require email confirmation" setting (#3647). Metadata is
        # {"from": bool|null, "to": bool|null}; null means nobody had decided.
        EMAIL_CONFIRMATION_ENABLED = (
            "require_email_confirmation.enabled",
            "Email confirmation required",
        )
        EMAIL_CONFIRMATION_DISABLED = (
            "require_email_confirmation.disabled",
            "Email confirmation not required",
        )
        # Outbound email configuration (#306). Host, port and the TLS flags are
        # not secrets and carry from/to so a retrospective can read the actual
        # transition. The username and password deliberately do NOT: SMTP
        # usernames are routinely email addresses, which CLAUDE.md forbids
        # logging, and for the password the marker IS the record.
        EMAIL_SOURCE_CHANGED = "email_settings.source_changed", "Email config source changed"
        EMAIL_SERVER_CHANGED = "email_settings.server_changed", "Email server changed"
        EMAIL_FROM_CHANGED = "email_settings.from_email_changed", "Email sender address changed"
        EMAIL_USERNAME_CHANGED = "email_settings.username_changed", "Email username changed"
        EMAIL_PASSWORD_CHANGED = "email_settings.password_changed", "Email password changed"
        EMAIL_TEST_SENT = "email_settings.test_sent", "Test email sent"
        # Django admin sets or disables another account's password (#1555);
        # the ensure_site_admin, changepassword and provision_fuzz_token
        # commands, createsuperuser (cli) and the admin users API (admin_api)
        # record USER_PASSWORD_SET (#1699, #1801).
        # The metadata names the target account only; the password and its
        # hash are never recorded.
        USER_PASSWORD_SET = "user.password_set", "User password set by an administrator"
        USER_PASSWORD_DISABLED = (
            "user.password_disabled",
            "User password sign-in disabled by an administrator",
        )
        # The purge_card_history command (#1797) deleted retained CardMovement
        # rows, which is otherwise append-only. The metadata records the
        # selector and the deleted count; the purged titles and notes are never
        # recorded, since erasing them is the point.
        CARD_HISTORY_PURGED = "card_history.purged", "Card movement history purged"
        # The two instance-wide access flags changed on an account (#1830), by
        # record_access_flag_changes. The metadata names the target account.
        USER_SITE_ADMIN_GRANTED = "user.site_admin_granted", "Site admin granted"
        USER_SITE_ADMIN_REVOKED = "user.site_admin_revoked", "Site admin revoked"
        USER_ALL_CONTENT_GRANTED = "user.all_content_granted", "All-content access granted"
        USER_ALL_CONTENT_REVOKED = "user.all_content_revoked", "All-content access revoked"
        # An account deactivated or reactivated by an administrator (#1129), by
        # record_account_state_change. The metadata names the target account;
        # a deactivation also counts the pending site invite links it revoked
        # (one row per deactivation, never one per link).
        USER_DEACTIVATED = "user.deactivated", "User deactivated"
        USER_REACTIVATED = "user.reactivated", "User reactivated"
        # A site invite link created (shareable or emailed) or revoked by an
        # administrator (#1129), by record_invite_link_created and
        # record_invite_link_revoked. The metadata names the link by id only:
        # never its token, prefix or recipient address. Board and group invites
        # are board/group lifecycle, not instance control plane, and are not
        # recorded here (docs/architecture/open-core-boundary.md).
        INVITE_LINK_CREATED = "invite_link.created", "Site invite link created"
        INVITE_LINK_REVOKED = "invite_link.revoked", "Site invite link revoked"
        # An operator confirmed an account's email address without a link, with
        # the confirm_account_email command (#3647), by
        # record_account_email_confirmed. The metadata names the target
        # account: never the address.
        USER_EMAIL_CONFIRMED = "user.email_confirmed", "Email address confirmed by an administrator"
        # A site admin revoked another user's legacy (pre-1.2, unscoped)
        # personal access token (#3045), by record_legacy_token_revoked. The
        # metadata names the token by id and display prefix and its owner by id
        # and username: never the token value or its hash.
        LEGACY_TOKEN_REVOKED = "legacy_token.revoked", "Legacy token revoked"

    class Source(models.TextChoices):
        """Which operator path performed the action."""

        ADMIN_API = "admin_api", "Admin REST API"
        DJANGO_ADMIN = "django_admin", "Django admin site"
        CLI = "cli", "Management command"
        # Not a request to change anything: an administrator opened the
        # confirmation link they had asked for (#3647).
        EMAIL_LINK = "email_link", "Confirmation link opened by an administrator"

    action = models.CharField(
        max_length=64,
        help_text=(
            "What happened, as '<subject>.<verb>'. One of: maintenance_mode.enabled, "
            "maintenance_mode.disabled, maintenance_message.changed, "
            "registration_mode.changed, uploads_enabled.enabled, uploads_enabled.disabled, "
            "email_settings.source_changed, email_settings.server_changed, "
            "email_settings.from_email_changed, email_settings.username_changed, "
            "email_settings.password_changed, email_settings.test_sent. "
            "Validated at the serializer boundary, not by a column constraint."
        ),
    )
    actor_id = models.BigIntegerField(
        null=True,
        blank=True,
        help_text=(
            "User who performed the action; NULL when there was no authenticated "
            "actor (e.g. a management command). Deliberately not a ForeignKey — "
            "see the model docstring."
        ),
    )
    actor_username = models.CharField(
        max_length=150,
        blank=True,
        default="",
        help_text=(
            "Username captured at write time so the actor stays identifiable after "
            "the account is deleted. Blank when there was no authenticated actor."
        ),
    )
    source = models.CharField(
        max_length=20,
        default=Source.ADMIN_API,
        help_text="Operator path used: admin_api, django_admin, or cli.",
    )
    metadata = models.JSONField(
        default=dict,
        blank=True,
        help_text=(
            "Action-specific detail — e.g. {'from': ..., 'to': ...} for a changed "
            "value. Keys are additive-only: never remove or repurpose one, since "
            "existing rows are never rewritten."
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "admin_action_logs"
        # The `-id` tiebreak is load-bearing, not decoration: a single PATCH that
        # both enables maintenance mode and edits the notice writes two rows with
        # the same auto_now_add timestamp. Ordering on created_at alone leaves
        # their relative order undefined, which lets an offset-paginated read
        # drop or repeat one across a page boundary.
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["-created_at"], name="aal_created_idx"),
            models.Index(fields=["action", "-created_at"], name="aal_action_created_idx"),
        ]

    def __str__(self):
        return f"{self.action} by {self.actor_username or '<system>'} @ {self.created_at}"

    @classmethod
    def record(cls, *, action, source, actor=None, metadata=None):
        """Append one audit row.

        ``actor`` is a ``User`` or ``None``; only its pk and username are read,
        so an ``AnonymousUser`` degrades to the no-actor case rather than raising.
        """
        username = getattr(actor, "username", "") or ""
        return cls.objects.create(
            action=action,
            actor_id=getattr(actor, "pk", None),
            actor_username=username[:150],
            source=source,
            metadata=metadata or {},
        )


def record_access_flag_changes(
    *, prior, target, actor=None, source, site_invite_links_revoked=None
) -> list:
    """Append a row for each instance-wide access flag that changed on *target* (#1830).

    ``prior`` holds the stored ``is_site_admin`` and ``can_access_all_content``
    values read before the change (``admin_views.access_state``, under the row
    lock); *target* holds the saved values. The two are diffed rather than taken
    from the submitted fields so that a resubmitted value writes nothing, and so
    that a flag derived from superuser status (``accounts/signals.py``) is
    recorded once, by the route that changed the status and knows who did it. The
    signal itself has no actor and deliberately records nothing.

    Callers invoke this in the transaction that saves the change, so a
    rolled-back change leaves no row claiming it happened. Only the target's id
    and username are stored, plus, on a ``user.site_admin_revoked`` row, the
    ``site_invite_links_revoked`` count when the caller passes one (the number
    of pending site invite links the demotion revoked). A demotion that comes
    with a deactivation leaves the count to the ``user.deactivated`` row, so one
    revocation is never counted twice.
    """
    Action = AdminActionLog.Action
    rows = []
    deactivated = bool(prior.get("is_active")) and not target.is_active
    for flag, granted, revoked in (
        ("is_site_admin", Action.USER_SITE_ADMIN_GRANTED, Action.USER_SITE_ADMIN_REVOKED),
        (
            "can_access_all_content",
            Action.USER_ALL_CONTENT_GRANTED,
            Action.USER_ALL_CONTENT_REVOKED,
        ),
    ):
        now = getattr(target, flag)
        if prior[flag] != now:
            metadata = {"target_id": target.pk, "target_username": target.username}
            if (
                flag == "is_site_admin"
                and not now
                and site_invite_links_revoked is not None
                and not deactivated
            ):
                metadata["site_invite_links_revoked"] = site_invite_links_revoked
            rows.append(
                AdminActionLog.record(
                    action=granted if now else revoked,
                    source=source,
                    actor=actor,
                    metadata=metadata,
                )
            )
    return rows


def record_account_state_change(
    *, prior, target, actor=None, source, site_invite_links_revoked=0
):
    """Append a row when *target*'s ``is_active`` changed; return it or ``None`` (#1129).

    The sibling of :func:`record_access_flag_changes` for account state, with
    the same contract: ``prior`` holds the stored ``is_active`` read under the
    row lock before the change, *target* holds the saved value, and the two are
    diffed so a resubmitted value writes nothing. Callers invoke this in the
    transaction that saves the change, so a rolled-back deactivation leaves no
    row claiming it happened.

    A deactivation revokes the account's pending site invite links
    (``revoke_site_invite_links``); their number goes into this row's metadata
    as ``site_invite_links_revoked`` rather than as one
    ``invite_link.revoked`` row per link, so the log records the one decision
    an administrator made. Only the target's id and username are stored.
    """
    if prior["is_active"] == target.is_active:
        return None
    Action = AdminActionLog.Action
    metadata = {"target_id": target.pk, "target_username": target.username}
    if not target.is_active:
        metadata["site_invite_links_revoked"] = site_invite_links_revoked
    return AdminActionLog.record(
        action=Action.USER_REACTIVATED if target.is_active else Action.USER_DEACTIVATED,
        source=source,
        actor=actor,
        metadata=metadata,
    )


def record_account_email_confirmed(target, *, actor=None, source) -> "AdminActionLog":
    """Append a ``user.email_confirmed`` row for *target* (#3647).

    Call in the transaction that confirms the address. Only the target's id and
    username are stored: the address is personal data.
    """
    return AdminActionLog.record(
        action=AdminActionLog.Action.USER_EMAIL_CONFIRMED,
        source=source,
        actor=actor,
        metadata={"target_id": target.pk, "target_username": target.username},
    )


def record_invite_link_created(link, *, actor, source) -> "AdminActionLog":
    """Append an ``invite_link.created`` row for site invite *link* (#1129).

    Call in the transaction that creates the link. The metadata identifies the
    link by id and describes its terms; the raw token, its prefix and an
    emailed link's recipient address are never recorded (CLAUDE.md: no tokens
    or PII in logs), so the row cannot be used to redeem or to target anyone.
    """
    return AdminActionLog.record(
        action=AdminActionLog.Action.INVITE_LINK_CREATED,
        source=source,
        actor=actor,
        metadata={
            "invite_id": link.pk,
            "delivery": link.delivery,
            "single_use": link.single_use,
            "expires_at": link.expires_at.isoformat() if link.expires_at else None,
        },
    )


def record_invite_link_revoked(link, *, actor, source, reason="admin") -> "AdminActionLog":
    """Append an ``invite_link.revoked`` row for site invite *link* (#1129).

    ``reason`` is ``"admin"`` for an administrator's revoke and
    ``"email_failed"`` when an emailed invite is revoked because it could not
    be sent. Revocations that follow from a deactivation or demotion are not
    recorded here: the row for that change carries the count. Call in the
    transaction that revokes the link.
    """
    return AdminActionLog.record(
        action=AdminActionLog.Action.INVITE_LINK_REVOKED,
        source=source,
        actor=actor,
        metadata={"invite_id": link.pk, "delivery": link.delivery, "reason": reason},
    )


def record_legacy_token_revoked(token, *, actor, source) -> "AdminActionLog":
    """Append a ``legacy_token.revoked`` row for personal access token *token* (#3045).

    Call in the transaction that deletes the token. ``prefix`` is the non-secret
    display prefix the owner and the admin list already show; the raw value and
    the stored hash are never recorded (CLAUDE.md: no tokens in logs), so the
    row cannot be used to authenticate. The owner is stored by id and username.
    """
    return AdminActionLog.record(
        action=AdminActionLog.Action.LEGACY_TOKEN_REVOKED,
        source=source,
        actor=actor,
        metadata={
            "token_id": token.pk,
            "prefix": token.prefix,
            "owner_id": token.user_id,
            "owner_username": token.user.username,
        },
    )


def _maintenance_window_metadata(start, end) -> dict:
    """A window's dates as ISO 8601 UTC strings, for an audit row's metadata."""
    return {
        "scheduled_start_at": start.isoformat() if start else None,
        "expected_end_at": end.isoformat() if end else None,
    }


def record_site_setting_changes(*, before: dict, after, actor, source, now=None) -> list:
    """Append an audit row for each audited SiteSetting field that actually changed.

    ``before`` is a :func:`snapshot_site_setting` dict taken before mutation;
    ``after`` is the saved instance.

    Only real transitions are recorded. A PATCH that sets ``maintenance_mode``
    to the value it already held writes nothing — an audit log padded with
    non-events makes "how long were we in maintenance?" unanswerable, because
    every row then looks like a transition. This is also why the diff is done
    here rather than from ``update_fields``: a field can be *submitted* without
    being *changed*.

    Callers must invoke this inside the same transaction as the save, so a
    rolled-back change cannot leave behind a row claiming it happened.

    ``now`` is the moment the change was judged at (default: the current time). The
    maintenance rows compare what was in EFFECT on each side (#1128), and one clock
    reading for both sides is what keeps a window that begins during the save from
    looking like a transition somebody made.
    """
    Action = AdminActionLog.Action
    pending: list[tuple[str, dict]] = []
    now = timezone.now() if now is None else now

    # Effective state, not the stored flag: ending a window that began by itself
    # leaves maintenance_mode False on both sides, and would otherwise log nothing.
    start_before = before["maintenance_scheduled_start_at"]
    end_before = before["maintenance_expected_end_at"]
    active_before = maintenance_active(before["maintenance_mode"], start_before, now)
    active_after = after.maintenance_in_effect(now)
    if active_before != active_after:
        enabling = active_after
        # The notice users actually saw, so a retro can read it off this row
        # without correlating with a separate message.changed row.
        #
        # Which side that is depends on direction, and getting it wrong is easy:
        # when enabling, it is the new notice (what users are about to be
        # shown); when disabling, it is the OLD one (what they were shown for
        # the duration of the window). A single PATCH that both clears the
        # notice and switches maintenance off would otherwise record the
        # disable with an empty message and lose what was displayed.
        message = after.maintenance_message if enabling else before["maintenance_message"]
        metadata = {"message": (message or "")[:MAINTENANCE_MESSAGE_MAX_LENGTH]}
        if not enabling and start_before is not None and start_before <= now:
            # A window started without an "enabled" row, so this row is the only
            # place the beginning of the freeze is recorded.
            metadata["scheduled_start_at"] = start_before.isoformat()
        pending.append((
            Action.MAINTENANCE_MODE_ENABLED if enabling else Action.MAINTENANCE_MODE_DISABLED,
            metadata,
        ))

    # Dates only, so safe to persist verbatim.
    window_before = _maintenance_window_metadata(start_before, end_before)
    window_after = _maintenance_window_metadata(
        after.maintenance_scheduled_start_at, after.maintenance_expected_end_at
    )
    if window_before != window_after:
        if start_before is None:
            pending.append((Action.MAINTENANCE_WINDOW_SCHEDULED, window_after))
        elif after.maintenance_scheduled_start_at is None:
            pending.append((Action.MAINTENANCE_WINDOW_CANCELED, window_before))
        else:
            pending.append((
                Action.MAINTENANCE_WINDOW_CHANGED,
                {"from": window_before, "to": window_after},
            ))

    if before["maintenance_message"] != after.maintenance_message:
        pending.append((
            Action.MAINTENANCE_MESSAGE_CHANGED,
            {
                "from": (before["maintenance_message"] or "")[:MAINTENANCE_MESSAGE_MAX_LENGTH],
                "to": (after.maintenance_message or "")[:MAINTENANCE_MESSAGE_MAX_LENGTH],
            },
        ))

    if before["registration_mode"] != after.registration_mode:
        pending.append((
            Action.REGISTRATION_MODE_CHANGED,
            {"from": before["registration_mode"], "to": after.registration_mode},
        ))

    if before["uploads_enabled"] != after.uploads_enabled:
        pending.append((
            Action.UPLOADS_ENABLED if after.uploads_enabled else Action.UPLOADS_DISABLED,
            {},
        ))

    # Small integers or null: safe to persist verbatim.
    if before["pat_max_lifetime_days"] != after.pat_max_lifetime_days:
        pending.append((
            Action.PAT_MAX_LIFETIME_CHANGED,
            {"from": before["pat_max_lifetime_days"], "to": after.pat_max_lifetime_days},
        ))

    if before["pat_default_lifetime_days"] != after.pat_default_lifetime_days:
        pending.append((
            Action.PAT_DEFAULT_LIFETIME_CHANGED,
            {"from": before["pat_default_lifetime_days"], "to": after.pat_default_lifetime_days},
        ))

    # A public address, so safe to persist. Blank and null both mean unset.
    docs_before = before["docs_base_url"] or None
    docs_after = after.docs_base_url or None
    if docs_before != docs_after:
        pending.append((
            Action.DOCS_BASE_URL_CHANGED,
            {"from": docs_before, "to": docs_after},
        ))

    # Three states, all safe to persist. Null to False is recorded although sign-in
    # does not change: it is the decision that ends the automatic turn-on (#3647).
    confirm_before = before["require_email_confirmation"]
    confirm_after = after.require_email_confirmation
    if confirm_before is not confirm_after:
        pending.append((
            Action.EMAIL_CONFIRMATION_ENABLED
            if confirm_after
            else Action.EMAIL_CONFIRMATION_DISABLED,
            {"from": confirm_before, "to": confirm_after},
        ))

    return [
        AdminActionLog.record(action=action, source=source, actor=actor, metadata=metadata)
        for action, metadata in pending
    ]


# ---------------------------------------------------------------------------
# Email settings auditing (#306)
# ---------------------------------------------------------------------------
# Deliberately a SEPARATE list and a separate recorder from the SiteSetting
# pair above, not a generalization of them. The whole reason SMTP config lives
# in its own model is that a generic field loop would copy a password into an
# append-only table; sharing one recorder between the two would reintroduce
# exactly that risk the first time someone adds a field here.
#
# `password_ciphertext` is absent from this tuple on purpose. It is snapshotted
# separately as a bare boolean below, because even the *ciphertext* must not
# reach a row that is never rewritten.
AUDITED_EMAIL_SETTING_FIELDS = (
    "config_source",
    "host",
    "port",
    "username",
    "use_tls",
    "use_ssl",
    "from_email",
    "timeout",
)


def snapshot_email_setting(setting) -> dict:
    """Capture the audited fields of ``setting`` before it is mutated.

    The password is reduced to ``password_set`` — a boolean — at snapshot time,
    so no caller downstream of this function ever holds the secret.
    """
    snap = {field: getattr(setting, field) for field in AUDITED_EMAIL_SETTING_FIELDS}
    snap["password_set"] = setting.password_set
    snap["password_ciphertext"] = setting.password_ciphertext
    return snap


def record_email_settings_changes(*, before: dict, after, actor, source) -> list:
    """Append an audit row for each audited SiteEmailSetting change.

    Hand-written per field rather than a loop, for the same reason
    ``record_site_setting_changes`` is: a generic differ cannot know which
    values are safe to write into an append-only table, and this model holds
    one that never is.

    Follows the same "only real transitions are recorded" discipline — a PATCH
    that submits a field's existing value writes nothing, so the log stays
    readable as a list of things that actually happened.

    Must be called inside the same transaction as the save.
    """
    Action = AdminActionLog.Action
    pending: list[tuple[str, dict]] = []

    if before["config_source"] != after.config_source:
        pending.append((
            Action.EMAIL_SOURCE_CHANGED,
            {"from": before["config_source"], "to": after.config_source},
        ))

    # Host, port and the transport flags travel as one "server" record: they
    # are read together during an incident, and splitting them across four rows
    # would make a single edit look like four separate changes.
    server_before = (before["host"], before["port"], before["use_tls"], before["use_ssl"])
    server_after = (after.host, after.port, after.use_tls, after.use_ssl)
    if server_before != server_after:
        pending.append((
            Action.EMAIL_SERVER_CHANGED,
            {
                "from": _describe_email_server(*server_before),
                "to": _describe_email_server(*server_after),
            },
        ))

    if before["from_email"] != after.from_email:
        pending.append((
            Action.EMAIL_FROM_CHANGED,
            {"from": before["from_email"], "to": after.from_email},
        ))

    # Value deliberately omitted: an SMTP username is usually an email address,
    # and CLAUDE.md forbids logging PII. That a change happened, by whom, and
    # when is the auditable part.
    if before["username"] != after.username:
        pending.append((Action.EMAIL_USERNAME_CHANGED, {}))

    # Never a value, never a from/to, not even a length — the marker is the
    # entire record.
    if before["password_ciphertext"] != after.password_ciphertext:
        pending.append((Action.EMAIL_PASSWORD_CHANGED, {}))

    return [
        AdminActionLog.record(action=action, source=source, actor=actor, metadata=metadata)
        for action, metadata in pending
    ]


def _describe_email_server(host: str, port: int, use_tls: bool, use_ssl: bool) -> str:
    """Render a server tuple as 'host:port (starttls)' for the audit metadata."""
    if use_ssl:
        transport = "ssl"
    elif use_tls:
        transport = "starttls"
    else:
        transport = "plaintext"
    return f"{host or '(unset)'}:{port} ({transport})"


def record_email_test(*, success: bool, actor, source) -> "AdminActionLog":
    """Record a test-email attempt.

    Outcome only. The recipient is never logged: it is the admin's own address,
    which is PII, and CLAUDE.md forbids logging it.
    """
    return AdminActionLog.record(
        action=AdminActionLog.Action.EMAIL_TEST_SENT,
        source=source,
        actor=actor,
        metadata={"result": "success" if success else "failure"},
    )

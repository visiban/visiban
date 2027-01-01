"""Admin API views — all endpoints gated by IsSiteAdmin."""
import logging
from typing import NamedTuple
from datetime import timedelta, timezone as dt_timezone

from django.conf import settings
from django.contrib.auth import get_user_model, password_validation
from django.core.exceptions import ImproperlyConfigured
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.mail import EmailMessage
from django.db import transaction
from django.db.models import Count, Exists, F, OuterRef, Q
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema, extend_schema_field, inline_serializer
from rest_framework import serializers as drf_serializers
from rest_framework import status
from rest_framework.throttling import UserRateThrottle
from visiban.exceptions import INVALID_QUERY_PARAM, INVALID_QUERY_PARAM_SCHEMA, CodedValidationError
from visiban.pagination import (
    OffsetCountPagination, capped_history, count_header_parameters, set_count_headers,
)
from visiban.query_fallbacks import note_fallback
from visiban.request_shape import query_text
from rest_framework.response import Response
from rest_framework.views import APIView

from boards.permissions import get_board_role
from boards.serializers import AdminBoardInviteLinkSerializer
from visiban.invite_email import (
    InviteEmailBadRequestSerializer,
    InviteEmailErrorSerializer,
    InviteEmailField,
)
from . import credentials, email_confirmation_setting
from .adapter import account_mail_timeout, clear_login_lockout
from .email_confirmation import EMAIL_VERIFICATION_MODES, MANDATORY
from visiban.mail import (
    SMTP_HOST_NOT_ALLOWED_DETAIL,
    smtp_host_refused,
    ERROR_AUTH_FAILED,
    ERROR_BACKEND_PINNED,
    ERROR_CONFIG_UNUSABLE,
    ERROR_CONNECTION_REFUSED,
    ERROR_DNS_FAILURE,
    ERROR_TIMEOUT,
    ERROR_TLS_FAILURE,
    ERROR_UNKNOWN,
    EmailConfigUnusable,
    account_mail_available,
    build_smtp_backend,
    classify_smtp_error,
    env_email_config,
    resolve_email_config,
    sender_is_placeholder,
)
from .models import (
    AdminActionLog,
    DOCS_BASE_URL_MAX_LENGTH,
    InviteLink,
    MAINTENANCE_MESSAGE_MAX_LENGTH,
    PersonalAccessToken,
    MAX_ACTIVE_INVITE_LINKS,
    MAX_PENDING_EMAILED_INVITE_LINKS,
    PAT_HARD_MAX_LIFETIME_DAYS,
    SiteEmailSetting,
    SiteSetting,
    get_registration_mode,
    validate_docs_base_url,
    record_access_flag_changes,
    record_account_state_change,
    record_email_settings_changes,
    record_invite_link_created,
    record_invite_link_revoked,
    record_legacy_token_revoked,
    record_email_test,
    maintenance_window_errors,
    record_site_setting_changes,
    snapshot_email_setting,
    snapshot_site_setting,
)
from .confirmation_mail import account_address, claim_admin_link, confirmed_elsewhere, send_link
from .sign_in_confirmation import account_email_is_confirmed
from .invite_utils import effective_site_invite_status, live_site_invite_count, revoke_site_invite_links
from .permissions import INVITE_CREATE_SCOPES, IsSiteAdmin, IsSiteAdminReadOrSuperuserWrite, TokenHasScope
from .signup_lock import lock_signup_email
from .validators import (
    UsernameFormatValidator,
    reactivation_conflict,
    reactivation_conflict_message,
    registration_email_in_use,
    username_collides_with_email,
)
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)

logger = logging.getLogger(__name__)

# Combining these permissions ensures that a site admin with a forced-password-
# reset or forced-username-change flag cannot reach any admin endpoint.
# Declaring permission_classes = [IsSiteAdmin] alone would silently drop the
# global defaults.
#
# MustNotHavePendingUsernameChange was missing here until #1110: every other
# override site in the repo enumerates all three, so a site admin with
# must_change_username=True reached every /api/v1/admin/* route. Found by the
# architect review on #1110 while auditing this list as a scope-enforcement
# site; fixed here rather than deferred because it is a live gap, not a
# quality finding.
_ADMIN_PERMISSIONS = [
    IsSiteAdmin,
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
    TokenHasScope,
]

User = get_user_model()


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------

class SiteSettingSerializer(drf_serializers.Serializer):
    registration_mode = drf_serializers.ChoiceField(
        choices=SiteSetting.RegistrationMode.choices,
    )
    uploads_enabled = drf_serializers.BooleanField(required=False)
    maintenance_mode = drf_serializers.BooleanField(required=False)
    # Validated at the serializer boundary (never in the view or model), per the
    # project's input-validation rule. `allow_blank` is required because blank
    # is a meaningful value here: it means "use the built-in default notice".
    # max_length bounds what an operator can push into every user's banner and
    # into every 503 body on the instance.
    maintenance_message = drf_serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=MAINTENANCE_MESSAGE_MAX_LENGTH,
        trim_whitespace=True,
    )
    # A maintenance window planned in advance (#1128). null means no window. Turning
    # maintenance_mode off clears both.
    maintenance_scheduled_start_at = drf_serializers.DateTimeField(
        default_timezone=dt_timezone.utc,
        required=False,
        allow_null=True,
        help_text=(
            "When a scheduled maintenance window begins and non-admin writes stop. A new value "
            "must be in the future. null means no window. Added in 1.3 (#1128)."
        ),
    )
    maintenance_expected_end_at = drf_serializers.DateTimeField(
        default_timezone=dt_timezone.utc,
        required=False,
        allow_null=True,
        help_text=(
            "When the scheduled window is expected to be over. An estimate shown to people: it "
            "never turns maintenance off. Needs a start, and must be after it. Added in 1.3 (#1128)."
        ),
    )
    # Personal access token lifetime policy (#1572). null means unset (no site
    # maximum / no pre-filled expiry), which is the default and today's
    # behavior. An absent key leaves the stored value alone; null clears it.
    pat_max_lifetime_days = drf_serializers.IntegerField(
        required=False, allow_null=True, min_value=1, max_value=PAT_HARD_MAX_LIFETIME_DAYS,
    )
    pat_default_lifetime_days = drf_serializers.IntegerField(
        required=False, allow_null=True, min_value=1, max_value=PAT_HARD_MAX_LIFETIME_DAYS,
    )
    # Runtime docs base URL for the in-app help links (#2604). Blank and null
    # both mean "unset" and are stored as null, so there is one empty state for
    # the SPA to fall back from. An absent key leaves the stored value alone.
    docs_base_url = drf_serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        max_length=DOCS_BASE_URL_MAX_LENGTH,
        trim_whitespace=True,
    )
    # Not nullable: null (never decided) is read as false and cannot be written
    # back (#3647). ``email_confirmation_source`` tells the two apart.
    require_email_confirmation = drf_serializers.BooleanField(
        required=False,
        help_text=(
            "Whether people must confirm their email address before signing in. Reads the value in "
            "effect. Turning it on is refused with 400 while the caller's own address is "
            "unconfirmed or email is not set up. Added in 1.3 (#3647)."
        ),
    )
    email_confirmation_mode = drf_serializers.SerializerMethodField(
        help_text="The confirmation mode in effect. Read-only. Added in 1.3 (#3647).",
    )
    email_confirmation_source = drf_serializers.SerializerMethodField(
        help_text=(
            "Where the mode comes from: the EMAIL_VERIFICATION environment variable, the stored "
            "setting, or the default because nobody has decided. Read-only. Added in 1.3 (#3647)."
        ),
    )

    @extend_schema_field(drf_serializers.ChoiceField(choices=EMAIL_VERIFICATION_MODES))
    def get_email_confirmation_mode(self, instance) -> str:
        return email_confirmation_setting.mode_for(instance)

    @extend_schema_field(drf_serializers.ChoiceField(choices=email_confirmation_setting.SOURCES))
    def get_email_confirmation_source(self, instance) -> str:
        return email_confirmation_setting.source_for(instance)

    def __init__(self, *args, **kwargs):
        # The stored row, so validate() judges the state a partial PATCH would
        # PRODUCE (same reason as SiteEmailSettingSerializer below): checking
        # only the submitted fields would let "lower the max" and "raise the
        # default" each pass alone and leave default > max. The ``current``
        # kwarg is required for a write: without it validate() would compare
        # against nothing and pass, so the view always supplies it.
        self.current = kwargs.pop("current", None)
        # Who is changing the settings. Without one, turning email confirmation
        # on is refused.
        self.actor = kwargs.pop("actor", None)
        super().__init__(*args, **kwargs)

    def to_representation(self, instance):
        # Whether maintenance is in effect, not the stored "turned on by hand" flag:
        # during a scheduled window writes ARE blocked, and an admin client that read
        # false here would show the switch as off (#1128).
        data = super().to_representation(instance)
        data["maintenance_mode"] = instance.maintenance_in_effect()
        # The value in effect, for the same reason (#3647). Judged from the row
        # itself, not from what this request read before a PATCH changed it.
        data["require_email_confirmation"] = data["email_confirmation_mode"] == MANDATORY
        return data

    def validate_require_email_confirmation(self, value):
        if self.current is None:
            # Fail closed, as in validate() below.
            raise drf_serializers.ValidationError("Site settings could not be validated.")
        refusal = email_confirmation_setting.change_refusal(self.actor, value, self.current)
        if refusal:
            raise drf_serializers.ValidationError(refusal)
        return value

    def validate_docs_base_url(self, value):
        # Validated here, at the API boundary, with the same rule the model
        # field carries for the Django admin path (accounts.models).
        if not value:
            return None
        try:
            validate_docs_base_url(value)
        except DjangoValidationError as exc:
            raise drf_serializers.ValidationError(exc.messages) from exc
        return value

    def validate(self, attrs):
        if self.current is None and self.instance is None:
            # Fail closed: a write serializer built without the stored row
            # cannot judge the merged state (#1075).
            raise drf_serializers.ValidationError("Site settings could not be validated.")
        current = self.current if self.current is not None else self.instance

        def merged(field):
            return attrs[field] if field in attrs else getattr(current, field)

        max_days = merged("pat_max_lifetime_days")
        default_days = merged("pat_default_lifetime_days")
        if max_days is not None and default_days is not None and default_days > max_days:
            # A list, not a bare string: the locked re-check in the view returns this
            # detail as is, without the wrapping DRF does in is_valid() (#3600).
            raise drf_serializers.ValidationError({
                "pat_default_lifetime_days": [
                    f"The default expiry ({default_days} days) cannot be longer than the "
                    f"maximum lifetime ({max_days} days)."
                ],
            })

        # Maintenance window (#1128).
        turning_off = attrs.get("maintenance_mode") is False
        window_fields = ("maintenance_scheduled_start_at", "maintenance_expected_end_at")
        if turning_off:
            if any(attrs.get(field) is not None for field in window_fields):
                # Off cancels the window, so this asks for two opposite things.
                raise drf_serializers.ValidationError({
                    "maintenance_mode": (
                        "Turning maintenance off cancels the scheduled window. Send the dates "
                        "in a separate request."
                    ),
                })
            return attrs
        if (
            "maintenance_scheduled_start_at" in attrs
            and attrs["maintenance_scheduled_start_at"] is None
            and "maintenance_expected_end_at" not in attrs
        ):
            # Clearing the start cancels the window, and an estimate for no window
            # means nothing.
            attrs["maintenance_expected_end_at"] = None
        # Judged only when a date was sent: a window left inconsistent by a direct
        # database write must not make every other setting unsavable.
        if any(field in attrs for field in window_fields):
            errors = maintenance_window_errors(
                merged("maintenance_scheduled_start_at"),
                merged("maintenance_expected_end_at"),
                previous_start=current.maintenance_scheduled_start_at,
                now=timezone.now(),
            )
            if errors:
                raise drf_serializers.ValidationError(errors)
        return attrs


class SiteEmailSettingSerializer(drf_serializers.Serializer):
    """Read/write payload for DB-backed SMTP configuration (#306).

    A plain ``Serializer`` rather than a ``ModelSerializer``, matching
    ``SiteSettingSerializer`` above — and here it is load-bearing rather than
    stylistic. A ModelSerializer would expose ``password_ciphertext`` by
    default, and "the field that must never be returned is excluded only
    because someone remembered to exclude it" is the wrong default for a
    credential.

    The password is ``write_only``. Reads answer two booleans instead:
    ``password_set`` and ``password_decryptable``. The second is what makes a
    rotated encryption key visible *before* the next send fails.
    """

    config_source = drf_serializers.ChoiceField(
        choices=SiteEmailSetting.ConfigSource.choices,
        required=False,
    )
    host = drf_serializers.CharField(required=False, allow_blank=True, max_length=255,
                                     trim_whitespace=True)
    port = drf_serializers.IntegerField(required=False, min_value=1, max_value=65535)
    username = drf_serializers.CharField(required=False, allow_blank=True, max_length=255,
                                         trim_whitespace=True)
    # Blank is meaningful and distinct from absent: absent leaves the stored
    # password alone, blank clears it. See EmailSettingsView.patch.
    password = drf_serializers.CharField(required=False, allow_blank=True, max_length=1024,
                                         write_only=True, trim_whitespace=False)
    use_tls = drf_serializers.BooleanField(required=False)
    use_ssl = drf_serializers.BooleanField(required=False)
    from_email = drf_serializers.EmailField(required=False, allow_blank=True, max_length=255)
    timeout = drf_serializers.IntegerField(required=False, min_value=1, max_value=300)

    def __init__(self, *args, **kwargs):
        # The existing row, so validate() can reason about the state a partial
        # PATCH would produce rather than only about the submitted fields.
        self.current = kwargs.pop("current", None)
        super().__init__(*args, **kwargs)

    def _merged(self, attrs, field):
        if field in attrs:
            return attrs[field]
        return getattr(self.current, field) if self.current is not None else None

    def validate(self, attrs):
        # Cross-field validation, all against the POST-PATCH state — validating
        # only the submitted fields would let a two-step PATCH walk the row into
        # a combination neither request looked invalid on its own.
        use_tls = self._merged(attrs, "use_tls")
        use_ssl = self._merged(attrs, "use_ssl")
        if use_tls and use_ssl:
            # Django's SMTP backend raises ValueError when both are set, which
            # would surface as a 500 at send time instead of a 400 here.
            raise drf_serializers.ValidationError({
                "use_ssl": "STARTTLS and implicit SSL cannot both be enabled. "
                           "Use STARTTLS on port 587, or implicit SSL on port 465.",
            })

        # Only a host submitted in this request is judged, so saving an
        # unrelated field on a row stored before this check still works; the
        # send path re-checks the stored host (#1878).
        if attrs.get("host") and smtp_host_refused(attrs["host"]):
            raise drf_serializers.ValidationError(
                {"host": SMTP_HOST_NOT_ALLOWED_DETAIL}, code="smtp_host_not_allowed",
            )

        from_email = self._merged(attrs, "from_email")
        if from_email and sender_is_placeholder(from_email):
            raise drf_serializers.ValidationError({
                "from_email": "Enter your real sending address — example.com is a "
                              "placeholder and mail sent from it will not be deliverable.",
            })

        # Selecting the database as the authoritative source is the moment the
        # row starts routing real mail, so completeness is enforced here rather
        # than at send time. This is what makes the "admin saved host and port,
        # then got interrupted" half-row harmless: it simply never becomes
        # authoritative, and env configuration keeps working untouched.
        if self._merged(attrs, "config_source") == SiteEmailSetting.ConfigSource.DATABASE:
            host = self._merged(attrs, "host")
            username = self._merged(attrs, "username")
            has_password = bool(attrs.get("password")) or bool(
                self.current.password_ciphertext if self.current is not None else ""
            )
            missing = []
            if not host:
                missing.append("host")
            if not from_email:
                missing.append("from_email")
            if username and not has_password:
                missing.append("password")
            if missing:
                raise drf_serializers.ValidationError({
                    "config_source": (
                        "Cannot switch to the stored configuration until it is "
                        f"complete. Missing: {', '.join(missing)}."
                    ),
                })
            if self.current is not None and not self.current.password_decryptable:
                raise drf_serializers.ValidationError({
                    "config_source": (
                        "The stored SMTP password could not be decrypted because the "
                        "instance encryption key changed. Re-enter the password before "
                        "switching to the stored configuration."
                    ),
                })
        return attrs


def _email_settings_payload(cfg) -> dict:
    """Serialize the email settings row plus what is actually in effect.

    The ``effective_*`` block is deliberately computed rather than echoed back:
    an admin looking at this page needs to know which source is live *right
    now*, and the stored row alone cannot answer that — it says nothing about
    an explicit ``EMAIL_BACKEND`` override or about env values.
    """
    data = {
        "config_source": cfg.config_source,
        "host": cfg.host,
        "port": cfg.port,
        "username": cfg.username,
        "use_tls": cfg.use_tls,
        "use_ssl": cfg.use_ssl,
        "from_email": cfg.from_email,
        "timeout": cfg.timeout,
        "password_set": cfg.password_set,
        "password_decryptable": cfg.password_decryptable,
    }

    if getattr(settings, "EMAIL_BACKEND_EXPLICIT", False):
        # The operator pinned EMAIL_BACKEND, so neither env SMTP values nor the
        # stored row are consulted. Reporting "env" here would be a lie.
        effective_source = "env_backend_override"
        effective = env_email_config()
    else:
        try:
            # Reuse the row the caller already fetched, and skip decrypting the
            # password: nothing below reads it, and decrypting a secret only to
            # discard it would put the plaintext in this frame for no reason.
            effective = resolve_email_config(cfg, need_password=False)
            effective_source = effective.source
        except EmailConfigUnusable:
            # The selected configuration cannot be used (incomplete row,
            # undecryptable password, or a placeholder sender). Report the
            # source the operator actually selected — reporting anything else
            # would be a lie, and the UI surfaces the specific fault separately
            # via password_decryptable and the warning panel.
            effective = env_email_config()
            effective_source = cfg.config_source

    data.update({
        "effective_source": effective_source,
        "effective_host": effective.host,
        "effective_port": effective.port,
        "effective_from_email": effective.from_email,
        "effective_use_tls": effective.use_tls,
    })
    return data


class SiteEmailSettingsResponseSerializer(drf_serializers.Serializer):
    """Read-only response shape for GET/PATCH /api/admin/email-settings/ (#1294).

    Documents exactly what ``_email_settings_payload()`` above returns — the
    writable SMTP fields plus what mail delivery is actually resolving to
    right now. Never instantiated at runtime; it exists purely so
    drf-spectacular can describe this endpoint's response instead of falling
    back to "unable to guess serializer" (``SiteEmailSettingSerializer`` above
    documents the PATCH request body, but its own ``.data`` is never what this
    view returns).
    """

    config_source = drf_serializers.ChoiceField(choices=SiteEmailSetting.ConfigSource.choices)
    host = drf_serializers.CharField()
    port = drf_serializers.IntegerField()
    username = drf_serializers.CharField()
    use_tls = drf_serializers.BooleanField()
    use_ssl = drf_serializers.BooleanField()
    from_email = drf_serializers.EmailField()
    timeout = drf_serializers.IntegerField()
    password_set = drf_serializers.BooleanField()
    password_decryptable = drf_serializers.BooleanField()
    effective_source = drf_serializers.ChoiceField(
        choices=list(SiteEmailSetting.ConfigSource.choices)
        + [("env_backend_override", "Explicit EMAIL_BACKEND override")]
    )
    effective_host = drf_serializers.CharField()
    effective_port = drf_serializers.IntegerField()
    effective_from_email = drf_serializers.CharField()
    effective_use_tls = drf_serializers.BooleanField()


class AdminEmailSettingsView(APIView):
    """GET/PATCH the singleton SiteEmailSetting row (#306).

    Reading is open to any site admin; changing it is superuser-only (#2090).
    The settings choose which server outbound mail leaves through, so a change
    is a higher-trust action than the rest of the admin surface.
    """

    permission_classes = [
        IsSiteAdminReadOrSuperuserWrite,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]

    @extend_schema(responses=SiteEmailSettingsResponseSerializer)
    def get(self, request):
        return Response(_email_settings_payload(SiteEmailSetting.get()))

    @extend_schema(request=SiteEmailSettingSerializer, responses=SiteEmailSettingsResponseSerializer)
    def patch(self, request):
        # Materialize before locking — select_for_update has nothing to lock on
        # a first-boot instance where the row is absent.
        current = SiteEmailSetting.get()
        serializer = SiteEmailSettingSerializer(data=request.data, partial=True, current=current)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        validated = serializer.validated_data

        # Same locked validate-then-audit shape as AdminSettingsView.patch: the
        # lock is what keeps the audit trail truthful under concurrent admin
        # edits, not merely atomic. See that method's comment.
        with transaction.atomic():
            cfg = SiteEmailSetting.objects.select_for_update().get(pk=1)
            refusal = actor_standing_refusal(request.user)
            if refusal is not None:
                return Response(refusal.body, status=refusal.status)
            before = snapshot_email_setting(cfg)
            update_fields = []

            for field in ("config_source", "host", "port", "username",
                          "use_tls", "use_ssl", "from_email", "timeout"):
                if field in validated:
                    setattr(cfg, field, validated[field])
                    update_fields.append(field)

            # Absent means "keep the stored password"; blank means "clear it".
            # Collapsing the two would make it impossible to edit the host
            # without either re-typing the password or silently wiping it.
            if "password" in validated:
                cfg.set_password(validated["password"])
                update_fields.append("password_ciphertext")

            if update_fields:
                cfg.save(update_fields=update_fields)
                record_email_settings_changes(
                    before=before,
                    after=cfg,
                    actor=request.user,
                    source=AdminActionLog.Source.ADMIN_API,
                )

        return Response(_email_settings_payload(cfg))


class EmailTestThrottle(UserRateThrottle):
    """Bounds outbound SMTP connections opened by the admin test endpoint."""

    scope = "email_test"


ERROR_NO_RECIPIENT = "no_recipient"

# Fixed, neutral `detail` for every failure `code` the test endpoint returns
# (#1682). The response follows the 1.1 machine-error shape — a string `code`
# plus an always-present string `detail` — so `detail` is never null. It is
# deliberately constant per code rather than derived from the exception:
# smtplib error text is remote-controlled and on a rejected AUTH can echo
# base64-encoded credentials back, so nothing from the exception may reach the
# response. The single exception is `config_unusable`, whose EmailConfigUnusable
# carries one of a few fixed literals from visiban.mail (never interpolated
# from config or an exception); the entry here is its fallback.
EMAIL_TEST_ERROR_DETAILS: dict[str, str] = {
    ERROR_DNS_FAILURE: "The mail server's hostname could not be resolved. Check the host name.",
    ERROR_CONNECTION_REFUSED: "Nothing accepted a connection on the configured host and port. "
                              "Check the host, the port, and any firewall in between.",
    ERROR_TLS_FAILURE: "The secure connection to the mail server could not be established. "
                       "Check that STARTTLS or SSL matches the port.",
    ERROR_AUTH_FAILED: "The mail server rejected the username or password.",
    ERROR_TIMEOUT: "The mail server did not respond within the configured timeout.",
    ERROR_CONFIG_UNUSABLE: "The selected email configuration cannot be used to send mail. "
                           "Review Admin → Settings → Email.",
    ERROR_NO_RECIPIENT: "Your account has no email address, so there is nowhere "
                        "to send the test. Add one in your profile first.",
    ERROR_BACKEND_PINNED: "EMAIL_BACKEND is set on the server, so Visiban cannot test "
                          "the configuration below — it is not what sends mail.",
    ERROR_UNKNOWN: "The test email could not be sent. The error type is recorded in the "
                   "server log.",
}


def _email_test_failure(code: str, detail: str | None = None) -> Response:
    """Build the 400 failure envelope: ``{success: false, code, detail}``.

    ``detail`` falls back to the fixed per-code message, and an unrecognized
    code falls back to the ``unknown`` message, so ``detail`` is always a
    non-empty string and never exception text.
    """
    if not detail:
        detail = EMAIL_TEST_ERROR_DETAILS.get(code, EMAIL_TEST_ERROR_DETAILS[ERROR_UNKNOWN])
    return Response(
        {"success": False, "code": code, "detail": detail},
        status=status.HTTP_400_BAD_REQUEST,
    )


class AdminEmailTestView(APIView):
    """POST /api/v1/admin/email-settings/test/ — send a test email (#306).

    The recipient is always ``request.user.email`` and is never taken from the
    request body. An admin-gated endpoint that connects to an arbitrary
    host:port and delivers to an arbitrary address is an open relay, a spam
    vector, an exfiltration channel and a network probe; restricting delivery to
    the caller's own address costs nothing and removes all four.

    Failures return a code from the sanitized taxonomy in ``visiban.mail`` —
    never the raw smtplib error. Some MTAs echo the offending protocol line
    back in their error text, which on an AUTH failure can carry base64-encoded
    credentials, and that text would otherwise reach the client verbatim.
    """

    permission_classes = _ADMIN_PERMISSIONS
    throttle_classes = [EmailTestThrottle]

    # `code` is a CharField, not an enum: the taxonomy may grow in any minor
    # release and clients are told to treat an unrecognized code as `unknown`,
    # so an enum would make a new code a schema violation (#1682).
    @extend_schema(
        request=None,
        responses={
            200: inline_serializer(
                name="AdminEmailTestSuccess",
                fields={
                    "success": drf_serializers.BooleanField(),
                    "code": drf_serializers.CharField(allow_null=True),
                    "sent_to": drf_serializers.CharField(),
                },
            ),
            400: inline_serializer(
                name="AdminEmailTestFailure",
                fields={
                    "success": drf_serializers.BooleanField(),
                    "code": drf_serializers.CharField(
                        help_text="One of: " + ", ".join(EMAIL_TEST_ERROR_DETAILS) + ". "
                                  "Treat an unrecognized value as `unknown`.",
                    ),
                    "detail": drf_serializers.CharField(
                        help_text="Fixed, neutral message for the code; never SMTP error text.",
                    ),
                },
            ),
        },
    )
    def post(self, request):
        recipient = (request.user.email or "").strip()
        if not recipient:
            return _email_test_failure(ERROR_NO_RECIPIENT)

        # An operator who pinned EMAIL_BACKEND has opted out of both sources, so
        # opening an SMTP connection to the resolved host:port would test a path
        # that carries no production mail and report a green check for the wrong
        # thing — while still making an outbound connection on an install that
        # deliberately opted out of this feature.
        if getattr(settings, "EMAIL_BACKEND_EXPLICIT", False):
            return _email_test_failure(ERROR_BACKEND_PINNED)

        try:
            config = resolve_email_config()
            connection = build_smtp_backend(config, fail_silently=False)
            message = EmailMessage(
                subject="Visiban test email",
                body=(
                    "This is a test email from your Visiban instance.\n\n"
                    "If you received it, outbound email is configured correctly."
                ),
                from_email=config.from_email or None,
                to=[recipient],
                connection=connection,
            )
            message.send(fail_silently=False)
        except Exception as exc:  # noqa: BLE001 - mapped onto a sanitized taxonomy
            code = classify_smtp_error(exc)
            # Exception TYPE only — deliberately no exc_info, and never str(exc).
            #
            # For SMTPAuthenticationError the exception message *is* the remote
            # server's reply line, which is remote-controlled and on a rejected
            # AUTH routinely echoes the offending command back — including the
            # base64-encoded credentials. `test_auth_failure_returns_code_without
            # _leaking_the_raw_error` models exactly that payload. Writing it
            # with exc_info=True would hand the log the one value this feature
            # encrypts at rest, excludes from the audit trail, and strips from
            # every response — and log aggregators are a far wider audience than
            # the site admins entitled to the relay credential.
            #
            # `code` already carries the actionable taxonomy, so nothing
            # diagnostic is lost.
            logger.warning(
                "Admin SMTP test failed (code=%s, source=%s, exc=%s)",
                code,
                getattr(locals().get("config"), "source", "unresolved"),
                type(exc).__name__,
            )
            with transaction.atomic():
                record_email_test(
                    success=False,
                    actor=request.user,
                    source=AdminActionLog.Source.ADMIN_API,
                )
            # EmailConfigUnusable.detail is always one of visiban.mail's fixed
            # operator-facing literals; every other exception gets the fixed
            # per-code message and its text is discarded.
            detail = exc.detail if isinstance(exc, EmailConfigUnusable) else None
            return _email_test_failure(code, detail)

        with transaction.atomic():
            record_email_test(
                success=True,
                actor=request.user,
                source=AdminActionLog.Source.ADMIN_API,
            )
        # The recipient is echoed to the caller who supplied it implicitly (it
        # is their own address) but is never logged — CLAUDE.md forbids logging
        # email addresses.
        return Response({"success": True, "code": None, "sent_to": recipient})


class AdminLegacyTokenOwnerSerializer(drf_serializers.Serializer):
    id = drf_serializers.IntegerField()
    username = drf_serializers.CharField()


class AdminLegacyTokenSerializer(drf_serializers.ModelSerializer):
    """Read-only row of the legacy token list (#1571).

    The owner is a username, not an email: the admin needs to know whom to ask
    to rotate, and nothing more. ``prefix`` is the non-secret display prefix the
    owner sees in their own token list; the hash is never exposed.
    """

    owner = AdminLegacyTokenOwnerSerializer(source="user", read_only=True)

    class Meta:
        model = PersonalAccessToken
        fields = ["id", "name", "prefix", "owner", "created_at", "last_used_at", "expires_at"]
        read_only_fields = fields


class AdminLegacyTokenPagination(OffsetCountPagination):
    default_limit = 50
    max_limit = 200


class AdminActionLogSerializer(drf_serializers.ModelSerializer):
    """Read-only payload for the admin action log (#1126).

    The actor is rendered flat (``actor_id`` + ``actor_username``) rather than
    as a nested user object, matching ``created_by_username`` on the invite-link
    payload in this same module. Both columns are local, so a page of rows costs
    one query — and a nested object can always be *added* later without breaking
    the 1.x contract, whereas one shipped now could never be removed.

    ``actor_username`` is the username captured when the action happened, not a
    live lookup: it stays correct after a rename and survives deletion of the
    account. ``actor_id`` may therefore point at a user that no longer exists.
    """

    class Meta:
        model = AdminActionLog
        fields = ["id", "action", "actor_id", "actor_username", "source", "metadata", "created_at"]
        read_only_fields = fields


class OwnedBoardSummarySerializer(drf_serializers.Serializer):
    id = drf_serializers.IntegerField()
    uid = drf_serializers.CharField()
    name = drf_serializers.CharField()


class AdminUserSerializer(drf_serializers.ModelSerializer):
    """Full user representation for the admin users list."""

    owned_boards = drf_serializers.SerializerMethodField()

    @extend_schema_field(OwnedBoardSummarySerializer(many=True))
    def get_owned_boards(self, obj):
        # Use the pre-built map injected by AdminUsersView.get() when available.
        # This allows the list endpoint to load owned boards in a single query
        # rather than one query per user. Single-object responses (create, patch,
        # deactivate) do not inject the map and fall back to the live query.
        owned_map = self.context.get("_owned_boards_map")
        if owned_map is not None:
            return owned_map.get(obj.id, [])
        # Deferred import to avoid circular dependency at module load time
        # (boards imports accounts for User; accounts must not import boards at top level).
        from boards.models import Board
        note_fallback(self, "get_owned_boards")
        return list(Board.objects.filter(owner=obj).values("id", "uid", "name"))

    class Meta:
        model = User
        fields = [
            "id",
            "username",
            "email",
            "display_name",
            "first_name",
            "last_name",
            "avatar_url",
            "is_active",
            "is_site_admin",
            "can_access_all_content",
            "is_superuser",
            "must_change_password",
            "has_completed_tour",
            "date_joined",
            # Last browser sign-in (#3184). Null until the first one. API-token
            # and MCP use do not update it.
            "last_login",
            "owned_boards",
        ]
        # ``is_superuser`` is exposed read-only so the admin users page can
        # leave out actions the API refuses for a superuser (clearing
        # ``is_site_admin`` or ``can_access_all_content``, both implied by
        # superuser status). It is changed only through the Django admin.
        read_only_fields = ["id", "is_superuser", "date_joined", "last_login", "owned_boards"]


class AdminCreateUserSerializer(drf_serializers.Serializer):
    """Validates the payload for admin-created accounts."""
    username = drf_serializers.CharField(max_length=150, validators=[UsernameFormatValidator()])
    email = drf_serializers.EmailField()
    password = drf_serializers.CharField(min_length=settings.PASSWORD_MIN_LENGTH, write_only=True)
    force_password_reset = drf_serializers.BooleanField(default=True)

    # #1221: admin-created accounts get the same username/email cross-check as
    # self-service signup. A site admin is trusted, so this isn't about abuse —
    # it stops an operator from accidentally creating an account that switches
    # off an existing user's email login (see accounts.validators). Unlike the
    # self-service paths, the messages say what clashed: site admins can
    # already list every account's username and email, so there is nothing
    # to hide from them, and a precise message saves a support round trip.

    def validate_username(self, value):
        if User.objects.filter(username__iexact=value).exists():
            raise drf_serializers.ValidationError("A user with that username already exists.")
        if username_collides_with_email(value):
            raise drf_serializers.ValidationError("That username is another user's email address.")
        return value

    def validate_email(self, value):
        if User.objects.filter(email=value).exists():
            raise drf_serializers.ValidationError("A user with that email already exists.")
        # The registration rule, which also counts an address another account
        # has confirmed. The view holds the address lock while this runs.
        if registration_email_in_use(value):
            raise drf_serializers.ValidationError(
                "That email address is already another user's username or email."
            )
        return value

    def validate_password(self, value):
        password_validation.validate_password(value)
        return value


SUPERUSER_SITE_ADMIN_MESSAGE = (
    "Cannot remove site admin from a superuser; remove superuser status first."
)

SUPERUSER_ALL_CONTENT_MESSAGE = (
    "Cannot remove all-content access from a superuser; remove superuser status first."
)


ALL_CONTENT_GRANT_MESSAGE = "Only a superuser can grant all-content access."


class AdminPatchUserSerializer(drf_serializers.Serializer):
    """Validates partial updates allowed by site admins."""
    is_active = drf_serializers.BooleanField(required=False)
    is_site_admin = drf_serializers.BooleanField(required=False)
    can_access_all_content = drf_serializers.BooleanField(required=False)
    must_change_password = drf_serializers.BooleanField(required=False)
    has_completed_tour = drf_serializers.BooleanField(required=False)

    def _target(self):
        """The user being changed, from ``context["target"]``; raise if absent (#1075).

        The superuser guards below are meaningless without it. Before #1075 a
        missing target skipped them, so a caller that forgot the context could
        clear either flag on a superuser; now it is a programming error.
        """
        target = self.context.get("target")
        if target is None:
            raise ImproperlyConfigured(
                "AdminPatchUserSerializer needs context['target'], the user being changed."
            )
        return target

    def validate_is_site_admin(self, value):
        """Refuse to clear site admin on a superuser (#1597).

        Superuser status implies site admin (``accounts/signals.py``
        ``ensure_superuser_is_site_admin``), so the flag cannot be cleared
        while ``is_superuser`` is set. The view passes the target in context.
        """
        target = self._target()
        if not value and target.is_superuser:
            raise drf_serializers.ValidationError(SUPERUSER_SITE_ADMIN_MESSAGE)
        return value

    def validate_can_access_all_content(self, value):
        """Refuse to clear all-content access on a superuser (#1614).

        Superuser status implies this flag as well as site admin
        (``accounts/signals.py`` ``ensure_superuser_is_site_admin``), so it
        cannot be cleared while ``is_superuser`` is set; the same rule and
        context as ``validate_is_site_admin`` (#1597).
        """
        target = self._target()
        if not value and target.is_superuser:
            raise drf_serializers.ValidationError(SUPERUSER_ALL_CONTENT_MESSAGE)
        return value


class InviteLinkSerializer(drf_serializers.Serializer):
    """Read-only invite link representation — never returns the raw token."""
    id = drf_serializers.IntegerField(read_only=True)
    prefix = drf_serializers.CharField(read_only=True)
    expires_at = drf_serializers.DateTimeField(read_only=True, allow_null=True)
    single_use = drf_serializers.BooleanField(read_only=True)
    used_at = drf_serializers.DateTimeField(read_only=True, allow_null=True)
    revoked_at = drf_serializers.DateTimeField(read_only=True, allow_null=True)
    created_at = drf_serializers.DateTimeField(read_only=True)
    use_count = drf_serializers.IntegerField(read_only=True)
    status = drf_serializers.SerializerMethodField()
    created_by_username = drf_serializers.SerializerMethodField()
    # "link" (copied and shared by an admin) or "email" (sent by the send
    # endpoint, #731). Additive.
    delivery = drf_serializers.CharField(read_only=True)

    def get_status(self, obj) -> str:
        # The value redemption would act on: a pending link whose creator may
        # no longer admit accounts reports "revoked" (no new status value).
        return effective_site_invite_status(obj, self.context.get("creator_memo"))

    def get_created_by_username(self, obj) -> str | None:
        return obj.created_by.username if obj.created_by else None


class InviteLinkCreateResponseSerializer(InviteLinkSerializer):
    """Extends InviteLinkSerializer with the raw token — included once at creation only."""
    raw_token = drf_serializers.CharField(read_only=True)


class InviteLinkCreateSerializer(drf_serializers.Serializer):
    """Validates the payload for invite link creation."""
    expires_in_days = drf_serializers.IntegerField(required=False, allow_null=True)
    single_use = drf_serializers.BooleanField(default=False)

    def validate_expires_in_days(self, value):
        if value is not None and value not in InviteLink.VALID_TTL_DAYS:
            raise drf_serializers.ValidationError(
                f"expires_in_days must be one of {InviteLink.VALID_TTL_DAYS} or null."
            )
        return value


class InviteLinkEmailSerializer(drf_serializers.Serializer):
    """Validates the payload for emailing a site invite link (#731).

    ``expires_in_days`` takes the same choices as link creation minus "never":
    an emailed link is a live credential in a third party's inbox and must age
    out on its own. No free-text message field, by design.
    """
    email = InviteEmailField()
    expires_in_days = drf_serializers.ChoiceField(
        choices=InviteLink.VALID_TTL_DAYS, required=False, default=7,
    )


class TransferItemSerializer(drf_serializers.Serializer):
    board_id = drf_serializers.IntegerField()
    transfer_to = drf_serializers.IntegerField()


class DeactivateSerializer(drf_serializers.Serializer):
    """Validates the ownership-transfer payload for user deactivation."""
    transfers = TransferItemSerializer(many=True, default=list)


# ---------------------------------------------------------------------------
# Pagination
# ---------------------------------------------------------------------------

class AdminUserPagination(OffsetCountPagination):
    # Aligns with the project-wide {count, offset, page_size, results} envelope.
    # The frontend (AdminPage) reads page_size/offset/count; next/previous URL links are unused.
    default_limit = 50
    max_limit = 200


class AdminBoardInvitePagination(OffsetCountPagination):
    # Same envelope and bounds as the Users list: emailed invites alone can
    # reach 50 per board, so the cross-board list is unbounded without it.
    default_limit = 50
    max_limit = 200


class AdminActionLogPagination(OffsetCountPagination):
    # Offset pagination on a log that grows at the head can shift rows between
    # pages while a caller walks it (the reason CardQueryCursorPagination exists
    # for the card feed). Accepted here: this table gains a handful of rows a
    # month, so a page boundary moving under a reader is a theoretical concern
    # rather than an operational one, and the {count, offset, page_size,
    # results} envelope is what every admin list endpoint already returns.
    default_limit = 50
    max_limit = 200


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------

class AdminSettingsView(APIView):
    """GET/PATCH the singleton SiteSetting row."""
    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(responses=SiteSettingSerializer)
    def get(self, request):
        setting = SiteSetting.get()
        return Response(SiteSettingSerializer(setting).data)

    @extend_schema(request=SiteSettingSerializer, responses=SiteSettingSerializer)
    def patch(self, request):
        # Validation runs BEFORE the lock below, so a malformed request returns
        # 400 without ever holding a row lock on the singleton.
        # Materialize the singleton first: it is both what the lock below needs
        # on a first-boot instance where the row is absent, and the stored
        # state the serializer validates the merged PATCH against (#1572).
        stored = SiteSetting.get()
        serializer = SiteSettingSerializer(
            data=request.data, partial=True, current=stored, actor=request.user
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        validated = serializer.validated_data

        # Everything from the read through the audit write happens under one
        # locked transaction (#1126).
        #
        # The lock is what makes the audit trail truthful, not just the
        # atomicity. Read the row without it and two admins editing
        # concurrently produce a log that lies: A commits "X"→"Y", B (which
        # read "X" earlier) then commits "Z", and B's row claims "X"→"Z" — a
        # transition that never happened, with A's edit missing entirely.
        # Last-write-wins on the value itself is unchanged and acceptable; a
        # record that is confidently wrong about what changed is not, because
        # that is the single thing this table exists to report. Concurrent
        # admin edits are most likely during an incident, which is exactly when
        # the trail is read. Same select_for_update pattern, same row, same
        # reason as AdminInviteLinkListCreateView.post below.
        #
        # Cache invalidation is deliberately NOT repeated here: SiteSetting.save()
        # owns it. It evicts immediately (which is what makes the new value
        # visible in-process) AND again via transaction.on_commit. The second
        # eviction is the one that matters here — the immediate one lands
        # mid-transaction, where another worker can repopulate the cache from
        # the still-old committed row, so without the post-commit repeat that
        # stale value would survive until the TTL expired.
        with transaction.atomic():
            setting = SiteSetting.objects.select_for_update().get(pk=1)
            refusal = actor_standing_refusal(request.user)
            if refusal is not None:
                return Response(refusal.body, status=refusal.status)
            # Snapshotted under the lock so the diff compares against what was
            # actually stored, not against a value another request has since
            # replaced.
            before = snapshot_site_setting(setting)
            update_fields = []

            if "registration_mode" in validated:
                setting.registration_mode = validated["registration_mode"]
                update_fields.append("registration_mode")

            if "uploads_enabled" in validated:
                setting.uploads_enabled = validated["uploads_enabled"]
                update_fields.append("uploads_enabled")

            for field in (
                "maintenance_mode",
                "maintenance_message",
                "maintenance_scheduled_start_at",
                "maintenance_expected_end_at",
                "pat_max_lifetime_days",
                "pat_default_lifetime_days",
                "docs_base_url",
            ):
                if field in validated:
                    setattr(setting, field, validated[field])
                    update_fields.append(field)

            # Asked again of the locked row: another request may have changed the
            # setting since the serializer judged it (#3647).
            if "require_email_confirmation" in validated:
                value = validated["require_email_confirmation"]
                refusal = email_confirmation_setting.change_refusal(request.user, value, setting)
                if refusal:
                    return Response(
                        {"require_email_confirmation": [refusal]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if email_confirmation_setting.should_store(value, setting):
                    setting.require_email_confirmation = value
                    update_fields.append("require_email_confirmation")

            # Off cancels a scheduled window too, active or future (#1128).
            if validated.get("maintenance_mode") is False:
                update_fields = list(dict.fromkeys(update_fields + setting.end_maintenance()))

            # The window is judged again on the locked row, for the same reason as
            # the rule below, and against the start that row really held. This clock
            # reading is also the one the audit diff uses.
            now = timezone.now()
            window_submitted = (
                "maintenance_scheduled_start_at" in validated
                or "maintenance_expected_end_at" in validated
            )
            window_errors = maintenance_window_errors(
                setting.maintenance_scheduled_start_at,
                setting.maintenance_expected_end_at,
                previous_start=before["maintenance_scheduled_start_at"],
                now=now,
            ) if window_submitted else {}
            if window_errors:
                return Response(
                    {field: [message] for field, message in window_errors.items()},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # The serializer judged default <= max against the row read before
            # the lock; a concurrent PATCH may have changed the other half since.
            # Re-judged on the locked row so two PATCHes that each passed alone
            # cannot store a default the maximum refuses. Nothing is saved yet.
            recheck = SiteSettingSerializer(current=setting)
            try:
                recheck.validate({})
            except drf_serializers.ValidationError as exc:
                return Response(exc.detail, status=status.HTTP_400_BAD_REQUEST)

            if update_fields:
                setting.save(update_fields=update_fields)
                record_site_setting_changes(
                    before=before,
                    after=setting,
                    actor=request.user,
                    source=AdminActionLog.Source.ADMIN_API,
                    now=now,
                )

        return Response(SiteSettingSerializer(setting).data)


class AdminEmailConfirmationView(APIView):
    """GET /api/v1/admin/settings/email-confirmation/ — what turning the setting on would do (#3647).

    Everything the settings page shows next to "Require email confirmation":
    whether the caller may turn it on, and how many active accounts would have
    to confirm an address first. Kept apart from ``GET /admin/settings/`` because
    of the counts, which that endpoint's other readers don't need. The counts say
    how many accounts, never which.
    """

    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(
        operation_id="api_v1_admin_settings_email_confirmation_retrieve",
        responses=inline_serializer(
            name="AdminEmailConfirmationStatus",
            fields={
                "own_email_confirmed": drf_serializers.BooleanField(
                    help_text="Whether the caller's own account email is confirmed.",
                ),
                "mail_available": drf_serializers.BooleanField(
                    help_text="Whether email is set up. The mail server is not contacted.",
                ),
                "link_requested": drf_serializers.BooleanField(
                    help_text=(
                        "Whether opening the link the caller asked for will turn the setting on."
                    ),
                ),
                "unconfirmed_active_users": drf_serializers.IntegerField(
                    help_text="Active accounts with an address that is not confirmed.",
                ),
                "unconfirmed_site_admins": drf_serializers.IntegerField(
                    help_text="The site admins among unconfirmed_active_users.",
                ),
                "active_users_without_email": drf_serializers.IntegerField(
                    help_text="Active accounts with no address, counted apart.",
                ),
                "blocked_reason": drf_serializers.ChoiceField(
                    choices=list(email_confirmation_setting.BLOCKED_MESSAGES),
                    allow_null=True,
                    help_text="Why the caller can't turn the setting on now, or null.",
                ),
            },
        ),
    )
    def get(self, request):
        own_confirmed = account_email_is_confirmed(request.user)
        return Response({
            "own_email_confirmed": own_confirmed,
            "mail_available": account_mail_available(),
            "link_requested": not own_confirmed
            and email_confirmation_setting.link_requested_by(request.user, SiteSetting.get()),
            **email_confirmation_setting.confirmation_counts(),
            "blocked_reason": email_confirmation_setting.blocked_reason(request.user),
        })


# ``code`` values of the send-link endpoint, with the text for each.
LINK_ALREADY_CONFIRMED = "already_confirmed"
LINK_NO_EMAIL = "no_email"
LINK_MAIL_UNAVAILABLE = "mail_unavailable"
LINK_EMAIL_IN_USE = "email_in_use"
LINK_COOLDOWN = "cooldown"
LINK_SEND_FAILED = "send_failed"
CONFIRMATION_LINK_DETAILS = {
    LINK_ALREADY_CONFIRMED: "Your email address is already confirmed.",
    LINK_NO_EMAIL: "Your account has no email address. Add one in your profile first.",
    LINK_MAIL_UNAVAILABLE: "Visiban can't send email yet. Set up email first.",
    LINK_EMAIL_IN_USE: "Another account has confirmed this email address.",
    LINK_COOLDOWN: "A link was sent a short while ago. Wait a few minutes, then try again.",
    LINK_SEND_FAILED: "The confirmation link could not be sent. Check the email settings.",
}


def _confirmation_link_refusal(code, http_status, **kwargs) -> Response:
    return Response(
        {"code": code, "detail": CONFIRMATION_LINK_DETAILS[code]}, status=http_status, **kwargs
    )


class AdminEmailConfirmationLinkView(APIView):
    """POST /api/v1/admin/settings/email-confirmation/send-link/ — confirm the caller's own address (#3647).

    The first admin of an install is created on the server and is never mailed a
    link, so there has to be a way to ask for one. While nobody has decided the
    setting, asking also records the caller, and opening the link turns the
    setting on (``email_confirmation_setting.turn_on_after_link``): it proves that
    mail arrives. Once the setting has been decided the link only confirms the
    address.

    The address is always the caller's own account email, never taken from the
    request, so this cannot be pointed at another inbox. Interactive session
    only, like the other endpoints that mail a link for an account's address.
    """

    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(
        operation_id="api_v1_admin_settings_email_confirmation_send_link",
        request=None,
        # Session only: advertise the cookie scheme, not tokenAuth.
        auth=[{"cookieAuth": []}],
        responses={
            200: inline_serializer(
                name="AdminEmailConfirmationLinkSent",
                fields={
                    "detail": drf_serializers.CharField(),
                    "turns_on_setting": drf_serializers.BooleanField(
                        help_text="Whether opening the link turns the setting on.",
                    ),
                },
            ),
            403: OpenApiResponse(
                description="Not a site admin, or authenticated with a token rather than an interactive session."
            ),
            (409, "application/json"): inline_serializer(
                name="AdminEmailConfirmationLinkRefusal",
                fields={
                    "code": drf_serializers.CharField(
                        help_text="One of: " + ", ".join(CONFIRMATION_LINK_DETAILS) + ".",
                    ),
                    "detail": drf_serializers.CharField(),
                },
            ),
            429: OpenApiResponse(
                description="A link was sent a short while ago. Retry-After holds the seconds to wait."
            ),
            502: OpenApiResponse(description="The mail server did not accept the message."),
        },
    )
    def post(self, request):
        if not credentials.request_is_interactive_session(request):
            return Response(
                {"detail": "Sending a confirmation link is available from an interactive session only."},
                status=status.HTTP_403_FORBIDDEN,
            )
        user = request.user
        if account_email_is_confirmed(user):
            return _confirmation_link_refusal(LINK_ALREADY_CONFIRMED, status.HTTP_409_CONFLICT)
        if not (user.email or "").strip():
            return _confirmation_link_refusal(LINK_NO_EMAIL, status.HTTP_409_CONFLICT)
        if not account_mail_available():
            return _confirmation_link_refusal(LINK_MAIL_UNAVAILABLE, status.HTTP_409_CONFLICT)
        address = account_address(user)
        if address is None or confirmed_elsewhere(address):
            # The link could not be used, so it isn't sent.
            return _confirmation_link_refusal(LINK_EMAIL_IN_USE, status.HTTP_409_CONFLICT)
        wait = claim_admin_link(address.email)
        if wait:
            return _confirmation_link_refusal(
                LINK_COOLDOWN, status.HTTP_429_TOO_MANY_REQUESTS, headers={"Retry-After": str(wait)}
            )
        # Before the mail goes out, so a link opened at once finds the request.
        previous = email_confirmation_setting.recorded_link_request()
        turns_on = email_confirmation_setting.record_link_request(user)
        try:
            with account_mail_timeout(getattr(settings, "NOTIFICATION_EMAIL_TIMEOUT", 10)):
                send_link(request, address)
        except Exception as exc:  # noqa: BLE001 - answered with a fixed message
            # Only the class: a mail server's reply can hold protocol lines.
            logger.warning(
                "email_confirmation.link_failed user_id=%s exc=%s", user.pk, type(exc).__name__
            )
            if turns_on:
                email_confirmation_setting.withdraw_link_request(user, previous)
            return _confirmation_link_refusal(LINK_SEND_FAILED, status.HTTP_502_BAD_GATEWAY)
        return Response({
            "detail": "We sent a confirmation link to your email address.",
            "turns_on_setting": turns_on,
        })


class AdminActionLogView(APIView):
    """GET /api/admin/action-log/ — paginated instance-admin audit trail (#1126).

    Site-admin only, like every other endpoint in this module: an audit trail of
    privileged actions is itself sensitive, since it reveals when the instance
    was unattended and who holds admin rights.

    Read-only by design. There is no write endpoint and no delete endpoint —
    rows are appended by the actions themselves, and an audit log an admin can
    edit is not evidence of anything.
    """

    permission_classes = _ADMIN_PERMISSIONS
    pagination_class = AdminActionLogPagination

    @extend_schema(
        operation_id="api_v1_admin_action_log_list",
        parameters=[
            OpenApiParameter(
                "action", str, enum=list(AdminActionLog.Action.values), required=False,
                description="Only rows with this action.",
            ),
            OpenApiParameter(
                "offset", int, required=False,
                description="Zero-based row offset (default 0).",
            ),
            OpenApiParameter(
                "page_size", int, required=False,
                description=(
                    f"Rows per page (default {AdminActionLogPagination.default_limit}, "
                    f"max {AdminActionLogPagination.max_limit})."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="AdminActionLogList",
                fields={
                    "count": drf_serializers.IntegerField(),
                    "offset": drf_serializers.IntegerField(),
                    "page_size": drf_serializers.IntegerField(),
                    "results": AdminActionLogSerializer(many=True),
                },
            ),
            400: OpenApiResponse(
                description='Unknown `action` (`{"detail": ..., "code": "invalid_query_param"}`).',
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    def get(self, request):
        qs = AdminActionLog.objects.all()

        # Validated against the enum at the boundary rather than passed to the
        # ORM as-is: an unknown value is a caller error worth a 400, not a
        # silently empty page that reads like "nothing ever happened". The
        # body is the API's bad-query-param shape (#1832); this endpoint is
        # new in 1.2, so its field-keyed body appeared only in 1.2
        # pre-releases, never in a GA.
        action = request.query_params.get("action", "").strip()
        if action:
            if action not in AdminActionLog.Action.values:
                raise CodedValidationError(INVALID_QUERY_PARAM, f"'{action}' is not a valid action.")
            qs = qs.filter(action=action)

        paginator = self.pagination_class()
        page = paginator.paginate_queryset(qs, request)
        return paginator.get_paginated_response(
            AdminActionLogSerializer(page, many=True).data
        )


def legacy_token_queryset():
    """Unexpired personal access tokens created before 1.2 (#1571).

    ``scopes__isnull=True`` is the ORM form of ``PersonalAccessToken.is_legacy``
    (``scopes is None``): an empty scope list is an explicit grant of nothing,
    not a legacy token, and is not listed. A test pins the two to each other.
    An expired token is excluded because it can no longer authenticate.
    """
    now = timezone.now()
    return (
        PersonalAccessToken.objects.filter(scopes__isnull=True)
        .filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))
        .select_related("user")
        .order_by(F("last_used_at").desc(nulls_last=True), "-id")
    )


class AdminLegacyTokenListView(APIView):
    """GET /api/v1/admin/legacy-tokens/ — unexpired pre-1.2 tokens, for rotation (#1571).

    Revoking one is :class:`AdminLegacyTokenRevokeView`. Site
    admins only, like every endpoint in this module; a token needs the
    ``admin`` and ``read`` scopes (the path baseline). Lists every owner's
    tokens because the point is to find whom to ask to rotate before
    ``PAT_REFUSE_LEGACY_TOKENS`` is turned on.
    """

    permission_classes = _ADMIN_PERMISSIONS
    pagination_class = AdminLegacyTokenPagination

    @extend_schema(
        operation_id="api_v1_admin_legacy_tokens_list",
        parameters=[
            OpenApiParameter(
                "offset", int, required=False,
                description="Zero-based row offset (default 0).",
            ),
            OpenApiParameter(
                "page_size", int, required=False,
                description=(
                    f"Rows per page (default {AdminLegacyTokenPagination.default_limit}, "
                    f"max {AdminLegacyTokenPagination.max_limit})."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="AdminLegacyTokenList",
                fields={
                    "count": drf_serializers.IntegerField(),
                    "offset": drf_serializers.IntegerField(),
                    "page_size": drf_serializers.IntegerField(),
                    "results": AdminLegacyTokenSerializer(many=True),
                },
            ),
        },
    )
    def get(self, request):
        paginator = self.pagination_class()
        page = paginator.paginate_queryset(legacy_token_queryset(), request)
        return paginator.get_paginated_response(
            AdminLegacyTokenSerializer(page, many=True).data
        )


class AdminLegacyTokenRevokeView(APIView):
    """DELETE /api/v1/admin/legacy-tokens/{id}/ — revoke another user's legacy token (#3045).

    Same revocation as the owner's own ``DELETE /api/v1/auth/tokens/{id}/``: the
    row is deleted, so the next request with it fails as an unknown token and a
    WebSocket opened with it closes at its next credential re-check. The lookup
    is confined to ``scopes IS NULL`` rows (a scoped token is not this
    endpoint's to revoke) and answers 404 for anything else, an expired legacy
    token included (it is not listed and cannot authenticate). A repeat revoke
    is 404 too, since the row is gone; that keeps the call idempotent in effect
    and writes no second log row. The audit row shares the transaction.
    """

    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(
        operation_id="api_v1_admin_legacy_tokens_revoke",
        responses={
            204: None,
            404: inline_serializer(
                name="AdminLegacyTokenNotFound", fields={"detail": drf_serializers.CharField()},
            ),
        },
    )
    @transaction.atomic
    def delete(self, request, pk):
        # Locked so two concurrent revokes cannot both find the row and each
        # record a revocation; the loser sees no row and answers 404.
        token = (
            legacy_token_queryset()
            .select_for_update(of=("self",))
            .filter(pk=pk)
            .first()
        )
        if token is None:
            return Response({"detail": "Legacy token not found."}, status=status.HTTP_404_NOT_FOUND)
        record_legacy_token_revoked(token, actor=request.user, source=AdminActionLog.Source.ADMIN_API)
        token.delete()
        # Ids only: never the token value or hash, and no owner email.
        logger.info(
            "legacy_token.revoked pat_id=%d owner_id=%d revoked_by=%d",
            pk, token.user_id, request.user.pk,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


# A sign-in or a personal-access-token use within this many days keeps an
# active account out of the ``inactive`` status (#3184).
ADMIN_USER_INACTIVE_DAYS = 90
# The ``activity`` buckets on GET /api/admin/users/ (#3184): active accounts
# that signed in within this many days.
ADMIN_USER_ACTIVITY_WINDOWS = (7, 30, 90)


def _recent_token_use(since):
    """Whether the outer user row has a personal access token used since *since*."""
    return Exists(
        PersonalAccessToken.objects.filter(user_id=OuterRef("pk"), last_used_at__gte=since)
    )


def _inactive_q(now):
    # ``last_login`` changes only at a browser sign-in, so a service account or a
    # CLI user who works every day through a token would read as dormant on that
    # column alone, and the next click (bulk deactivate) deletes their tokens.
    # Recent token use therefore keeps an account out of ``inactive``.
    since = now - timedelta(days=ADMIN_USER_INACTIVE_DAYS)
    return (
        Q(is_active=True)
        & (Q(last_login__isnull=True) | Q(last_login__lt=since))
        & ~Q(_recent_token_use(since))
    )


# ``status`` values for GET /api/admin/users/ (#2501), each a factory taking the
# request's ``now`` and returning a filter on the search-filtered queryset.
# Factories, not Q objects built at import, because ``inactive`` is relative to
# the request time; one ``now`` per request is passed to both the count and the
# filter so a pill's count and its rows can never disagree. ``admins`` reads
# ``is_site_admin`` (what the admin page's "Admin" badge shows) whatever
# ``is_active`` says, so a deactivated admin is in both ``deactivated`` and
# ``admins`` and the counts do not sum.
ADMIN_USER_STATUS_FILTERS = {
    "all": lambda now: Q(),
    "active": lambda now: Q(is_active=True),
    "deactivated": lambda now: Q(is_active=False),
    "admins": lambda now: Q(is_site_admin=True),
    "inactive": _inactive_q,
}

# ``ordering`` values for GET /api/admin/users/ (#3184). ``username`` is unique,
# so it is a complete tie-break and paging is stable. Never-signed-in accounts
# sort last when newest first and FIRST when oldest first: oldest-first is the
# "find dormant accounts" view and a never-used account is the most dormant.
ADMIN_USER_ORDERINGS = {
    "username": ("username",),
    "-last_login": (F("last_login").desc(nulls_last=True), "username"),
    "last_login": (F("last_login").asc(nulls_first=True), "username"),
}


def admin_user_status_counts(qs, now) -> tuple[dict, dict]:
    """Per-status totals and activity buckets of *qs* in ONE aggregate query (#2501, #3184).

    Facet counts: *qs* is the search-filtered queryset with no ``status``
    applied, so each status number is the ``count`` the matching pill would
    return for the same search. The activity buckets count active accounts
    only, by ``last_login``. ``order_by()`` drops the list's ORDER BY, which an
    aggregate does not need.
    """
    status_aggs = {
        name: Count("id", filter=factory(now)) if name != "all" else Count("id")
        for name, factory in ADMIN_USER_STATUS_FILTERS.items()
    }
    activity_aggs = {
        f"active_{days}d": Count(
            "id", filter=Q(is_active=True, last_login__gte=now - timedelta(days=days))
        )
        for days in ADMIN_USER_ACTIVITY_WINDOWS
    }
    activity_aggs["never_signed_in"] = Count(
        "id", filter=Q(is_active=True, last_login__isnull=True)
    )
    # Prefixed so a status key can never collide with an activity key.
    row = qs.order_by().aggregate(
        **{f"s_{k}": v for k, v in status_aggs.items()},
        **{f"a_{k}": v for k, v in activity_aggs.items()},
    )
    counts = {k: row[f"s_{k}"] for k in status_aggs}
    activity = {k: row[f"a_{k}"] for k in activity_aggs}
    return counts, activity


class AdminUsersView(APIView):
    """
    GET  /api/admin/users/  — paginated list, optional ?search=, ?status= and ?ordering=
    POST /api/admin/users/  — create a new user
    """
    permission_classes = _ADMIN_PERMISSIONS
    pagination_class = AdminUserPagination

    @extend_schema(
        # An APIView pages by hand, so no paginator publishes these (#1975).
        parameters=[
            OpenApiParameter(
                "search", str, required=False,
                description="Filter by username, display name, or email (partial, case-insensitive).",
            ),
            OpenApiParameter(
                "status", str, enum=list(ADMIN_USER_STATUS_FILTERS), required=False,
                description=(
                    "*(1.3+)* Only `active` accounts, `deactivated` ones, site `admins` "
                    "(active or not), or `inactive` ones: active accounts with no sign-in "
                    f"and no personal-access-token use in the last {ADMIN_USER_INACTIVE_DAYS} "
                    "days. Default `all`. Applied before paging, so `count` reflects it."
                ),
            ),
            OpenApiParameter(
                "ordering", str, enum=list(ADMIN_USER_ORDERINGS), required=False,
                description=(
                    "*(1.3+)* Row order. `username` (default); `-last_login`, most recent "
                    "sign-in first, never-signed-in accounts last; `last_login`, oldest "
                    "sign-in first, never-signed-in accounts first. Ties sort by username."
                ),
            ),
            OpenApiParameter(
                "offset", int, required=False,
                description="Zero-based row offset (default 0).",
            ),
            OpenApiParameter(
                "page_size", int, required=False,
                description=(
                    f"Rows per page (default {AdminUserPagination.default_limit}, "
                    f"max {AdminUserPagination.max_limit})."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="AdminUserList",
                fields={
                    "count": drf_serializers.IntegerField(),
                    "offset": drf_serializers.IntegerField(),
                    "page_size": drf_serializers.IntegerField(),
                    "results": AdminUserSerializer(many=True),
                    "counts": inline_serializer(
                        name="AdminUserStatusCounts",
                        fields={
                            name: drf_serializers.IntegerField()
                            for name in ADMIN_USER_STATUS_FILTERS
                        },
                    ),
                    "activity": inline_serializer(
                        name="AdminUserActivityCounts",
                        fields={
                            **{
                                f"active_{days}d": drf_serializers.IntegerField()
                                for days in ADMIN_USER_ACTIVITY_WINDOWS
                            },
                            "never_signed_in": drf_serializers.IntegerField(),
                        },
                    ),
                },
            ),
            400: OpenApiResponse(
                description=(
                    f"`search` contains a NUL (0x00) character, `status` is not one of "
                    f"{', '.join(f'`{k}`' for k in ADMIN_USER_STATUS_FILTERS)}, or "
                    f"`ordering` is not one of {', '.join(f'`{k}`' for k in ADMIN_USER_ORDERINGS)} "
                    '(`{"detail": ..., "code": "invalid_query_param"}`).'
                ),
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    def get(self, request):
        ordering = query_text(request, "ordering").strip() or "username"
        if ordering not in ADMIN_USER_ORDERINGS:
            raise CodedValidationError(
                INVALID_QUERY_PARAM,
                f"'{ordering}' is not a valid ordering. Valid values are: "
                f"{', '.join(ADMIN_USER_ORDERINGS)}.",
            )
        qs = User.objects.all().order_by(*ADMIN_USER_ORDERINGS[ordering])
        search = query_text(request, "search").strip()
        if search:
            qs = qs.filter(
                Q(display_name__icontains=search)
                | Q(email__icontains=search)
                | Q(username__icontains=search)
            )
        # Validated against the closed set rather than ignored when unknown: a
        # typo silently answering "all" would read as "this filter matched
        # everyone" (same reasoning as AdminActionLogView's ``action``).
        status_filter = query_text(request, "status").strip() or "all"
        if status_filter not in ADMIN_USER_STATUS_FILTERS:
            raise CodedValidationError(
                INVALID_QUERY_PARAM,
                f"'{status_filter}' is not a valid status. Valid values are: "
                f"{', '.join(ADMIN_USER_STATUS_FILTERS)}.",
            )
        # Counted before the status filter: the pills show every status's total
        # for the current search, whichever one is selected.
        # One ``now`` for the counts and the filter, so the ``inactive`` pill's
        # count and its rows are judged against the same instant (#3184).
        now = timezone.now()
        counts, activity = admin_user_status_counts(qs, now)
        qs = qs.filter(ADMIN_USER_STATUS_FILTERS[status_filter](now))
        paginator = self.pagination_class()
        page = paginator.paginate_queryset(qs, request)

        # Build owned_boards in a single query across all users on this page,
        # then inject a pre-built map into the serializer context so
        # AdminUserSerializer.get_owned_boards() does not fire one query per user.
        # Deferred import to avoid circular dependency at module load time.
        from boards.models import Board as _Board
        user_ids = [u.id for u in page]
        board_rows = _Board.objects.filter(owner_id__in=user_ids).values("owner_id", "id", "uid", "name")
        owned_map: dict = {}
        for row in board_rows:
            owned_map.setdefault(row["owner_id"], []).append(
                {"id": row["id"], "uid": row["uid"], "name": row["name"]}
            )

        serializer = AdminUserSerializer(page, many=True, context={"_owned_boards_map": owned_map})
        response = paginator.get_paginated_response(serializer.data)
        response.data["counts"] = counts
        response.data["activity"] = activity
        return response

    @extend_schema(request=AdminCreateUserSerializer, responses={201: AdminUserSerializer})
    @transaction.atomic
    def post(self, request):
        from .signup_lock import lock_submitted_signup_email

        # The serializer checks that the address is free (#3555).
        lock_submitted_signup_email(request.data)
        refusal = actor_standing_refusal(request.user)
        if refusal is not None:
            return Response(refusal.body, status=refusal.status)
        serializer = AdminCreateUserSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        data = serializer.validated_data
        user = User.objects.create_user(
            username=data["username"],
            email=data["email"],
            password=data["password"],
        )
        user.must_change_password = data.get("force_password_reset", True)
        user.save(update_fields=["must_change_password"])
        # Inside this view's transaction, so a failed log write creates no
        # account. Only id and username are stored, never the password.
        AdminActionLog.record(
            action=AdminActionLog.Action.USER_PASSWORD_SET,
            source=AdminActionLog.Source.ADMIN_API,
            actor=request.user,
            metadata={"target_id": user.pk, "target_username": user.username},
        )

        return Response(AdminUserSerializer(user).data, status=status.HTTP_201_CREATED)


def lock_user_row(pk):
    """Return the stored user row, locked until the surrounding transaction ends.

    Callers read the "before" state of an access change through this so a
    concurrent change cannot slip between the read and the save (#1563).

    The lock is ``FOR NO KEY UPDATE``, the mode the deactivate endpoint takes.
    A plain ``FOR UPDATE`` also conflicts with ``FOR KEY SHARE``, which
    PostgreSQL takes on the creator's row when it checks the foreign key of an
    invite link row written by a join. A deactivation holds this lock while it
    revokes the user's invite links (waiting on the link rows), so a join that
    already holds a link row and then needs ``KEY SHARE`` on the same creator
    row would deadlock with it. ``NO KEY UPDATE`` does not conflict with
    ``KEY SHARE`` and still conflicts with itself and with ``FOR UPDATE``, so
    concurrent access changes of one user (and the group admin-minimum guard,
    #1814) still queue. It is sufficient because no caller changes the primary
    key or any unique key a foreign key can reference: they write only
    ``is_active``, ``is_site_admin``, ``can_access_all_content``,
    ``must_change_password`` and ``has_completed_tour``.
    """
    return User.objects.select_for_update(no_key=True).get(pk=pk)


def access_state(user):
    """The fields :func:`apply_access_loss_revocations` compares, from *user*."""
    return {
        "is_active": user.is_active,
        "is_site_admin": user.is_site_admin,
        "can_access_all_content": user.can_access_all_content,
    }


def apply_access_loss_revocations(target, actor, prior):
    """Revoke what a user's lost access should take with it (#1510, #1563).

    *prior* holds the stored ``is_active``, ``is_site_admin`` and
    ``can_access_all_content`` values from before the change; *target* holds
    the saved values. Shared by ``AdminUserDetailView.patch`` and the Django
    admin user form so the routes cannot drift apart. ``set_site_admin --revoke`` shares the
    locked read (:func:`lock_user_row`) but revokes unconditionally. Call inside the
    transaction that saves the change.

    Returns how many pending site invite links were revoked, which a
    deactivation's audit row records (#1129).
    """
    if prior["is_active"] and not target.is_active:
        # Deactivating must revoke the user's invite links exactly like the
        # dedicated deactivate endpoint (#1510): they were refused at
        # preview/join already, but stayed is_active=True in the admin lists
        # and kept counting toward the per-group active-link cap.
        return AdminUserDeactivateView._revoke_invite_links(target, actor)
    site_links_revoked = 0
    if (prior["is_site_admin"] and not target.is_site_admin) or (
        prior["can_access_all_content"] and not target.can_access_all_content
    ):
        # can_access_all_content is what makes the account a site admin on
        # every board; share links it enabled through that role end with it
        # (#1865). Standing is re-derived per board, so a link on a board the
        # account still administers by membership or ownership is kept.
        from boards.services.share_links import revoke_lapsed_share_links
        revoke_lapsed_share_links(enabler=target)
    if prior["is_site_admin"] and not target.is_site_admin:
        # Only an active site admin may admit accounts through a site invite
        # (registry Rule 2). Redemption re-checks the creator regardless;
        # revoking here also takes the links off the admin list and the
        # active-link cap.
        site_links_revoked = revoke_site_invite_links(target)
    if (
        target.is_active
        and prior["can_access_all_content"]
        and not target.can_access_all_content
    ):
        # can_access_all_content is the only flag that confers group-admin
        # rights (_require_group_admin; is_site_admin is admin-panel access
        # only): links held only through it lapse (links where the user is
        # still a group admin by membership are kept).
        from groups.views import _revoke_lapsed_admin_invite_links
        _revoke_lapsed_admin_invite_links(target)
    return site_links_revoked


class GuardRefusal(NamedTuple):
    """A refused account change: the HTTP status and body the admin API returns."""

    status: int
    body: dict


def last_active_site_admin(target):
    """True when *target* is the only active site admin left (nobody else could take over)."""
    return not User.objects.filter(is_site_admin=True, is_active=True).exclude(pk=target.pk).exists()


def lock_admin_accounts(*pks):
    """Lock the *pks* rows and every active site-admin and superuser row, in pk order.

    One ``FOR NO KEY UPDATE`` statement ordered by pk, the lock set
    ``VisibanUserAdmin.save_model`` takes, so every route that can lower the
    number of active site admins (the admin API demotion and both
    deactivation routes, the Django admin user form) acquires the rows in the
    same order and queues instead of deadlocking. While it is held, no other
    such route can change an active administrator's ``is_active``,
    ``is_site_admin`` or ``is_superuser``, so the last-admin count and the
    actor's standing read afterwards cannot move until this transaction ends,
    and concurrent changes of this kind are judged in turn, each against the
    state the previous one committed.

    ``FOR NO KEY UPDATE`` for the reason given on :func:`lock_user_row`. Take
    it as the first account-row lock of the transaction: a transaction that
    already holds one account row and then asks for this set would not be in
    pk order. Rows that start to match after the statement's snapshot (an
    account promoted meanwhile) are not locked; that only raises the count.
    Callers re-read state with fresh queries after this returns. A caller
    that re-checks the actor's standing (:func:`actor_standing_refusal`) must
    pass the actor's pk: an actor who is no longer an active administrator is
    otherwise not in the set, and the re-check would judge an unlocked row.
    """
    return list(
        User.objects.select_for_update(no_key=True)
        .filter(
            Q(pk__in=pks)
            | Q(is_site_admin=True, is_active=True)
            | Q(is_superuser=True, is_active=True)
        )
        .order_by("pk")
    )


def current_site_admin(actor):
    """*actor*'s account row as stored now, or ``None`` unless it is an active site admin."""
    return User.objects.filter(
        pk=getattr(actor, "pk", None), is_active=True, is_site_admin=True
    ).first()


def _not_a_site_admin():
    return GuardRefusal(status.HTTP_403_FORBIDDEN, {"detail": IsSiteAdmin.message})


def actor_standing_refusal(actor):
    """``403`` unless *actor* is, on a fresh read, still an active site admin.

    The permission check judged the account as loaded at authentication. Every
    admin write that can wait for a lock (an account change, a site invite, a
    board invite revoke) asks again here once it holds its lock, so a change
    committed meanwhile is seen (security invariants, Rule 35). Under
    :func:`lock_admin_accounts` the answer cannot change until the transaction
    ends; under any other lock a later change is ordered after the write. The
    body is the permission check's own.
    """
    return _not_a_site_admin() if current_site_admin(actor) is None else None


def site_admin_floor_refusal(locked_target, actor, *, deactivating=False, demoting=False):
    """Refusal for lowering the active site-admin count, judged under :func:`lock_admin_accounts`.

    The checks the admin API makes before its transaction run on unlocked
    reads, so they are made again here on the locked rows (#1956): the actor
    must still be an active site admin (another request may have demoted or
    deactivated them since this request was authenticated; the refusal is the
    ``403`` the permission check would now give), and *locked_target* must
    not be the last active site admin. Refusal bodies match the ones the
    unlocked checks return.
    """
    refusal = actor_standing_refusal(actor)
    if refusal is not None:
        return refusal
    if (
        (deactivating or demoting)
        and locked_target.is_active
        and locked_target.is_site_admin
        and last_active_site_admin(locked_target)
    ):
        verb = "deactivate" if deactivating else "demote"
        return GuardRefusal(
            status.HTTP_400_BAD_REQUEST,
            {"detail": f"Cannot {verb} the last active site admin."},
        )
    return None


def deactivation_refusal(target, actor, *, include_last_site_admin=False):
    """The one rule set for deactivating *target* by *actor*, or ``None`` if allowed.

    Shared by ``AdminUserDetailView.patch`` and the Django admin user form
    (``accounts/admin.py``) so the two routes cannot drift apart (#1577). The
    API's refusals (status and body) are returned unchanged: an actor may not
    deactivate their own account, and a board owner is not deactivated here
    because the ownership transfers belong to the dedicated deactivate
    endpoint. ``include_last_site_admin`` adds the last-active-site-admin
    refusal, which the Django admin form applies to every actor.
    """
    if target.pk == actor.pk:
        return GuardRefusal(
            status.HTTP_400_BAD_REQUEST,
            {"detail": "You cannot deactivate your own account."},
        )
    from boards.models import Board

    owned = list(Board.objects.filter(owner=target).values("id", "uid", "name"))
    if owned:
        return GuardRefusal(
            status.HTTP_409_CONFLICT,
            {
                "code": "owned_boards",
                "detail": "User owns boards that must be transferred before deactivation.",
                "owned_boards": owned,
            },
        )
    if include_last_site_admin and target.is_site_admin and last_active_site_admin(target):
        return GuardRefusal(
            status.HTTP_400_BAD_REQUEST,
            {"detail": "Cannot deactivate the last active site admin."},
        )
    return None


SUPERUSER_ONLY_CHANGE_MESSAGE = (
    "Only a superuser can change a superuser account's activation, "
    "all-content access or password-change requirement."
)


SUPERUSER_ONLY_LOCKOUT_MESSAGE = (
    "Only a superuser can clear the sign-in lockout on a superuser account."
)


def superuser_target_refusal(target, actor, *, message=SUPERUSER_ONLY_CHANGE_MESSAGE):
    """Refusal when a non-superuser *actor* changes a superuser *target*'s standing.

    A site admin who is not a superuser administers ordinary accounts; a
    superuser's activation, all-content access and forced-password-change
    flag stay with superusers. The callers decide which requested change
    this applies to.
    """
    if target.is_superuser and not actor.is_superuser:
        return GuardRefusal(
            status.HTTP_400_BAD_REQUEST, {"detail": message}
        )
    return None


def demotion_refusal(target, actor):
    """Refusal for removing superuser status from *target* by *actor*, or ``None``.

    Used by the Django admin user form for every actor. Removing superuser
    status also removes site-admin access (``accounts/signals.py``), so the
    refusals mirror the site-admin demotion rules: an actor may not remove
    their own status, and the last active superuser (or last active site
    admin) is kept so that at least one account can always administer the
    instance. *target* is the stored row; callers check the transition first.
    """
    if target.pk == actor.pk:
        return GuardRefusal(
            status.HTTP_400_BAD_REQUEST,
            {"detail": "You cannot remove your own superuser status."},
        )
    if target.is_active:
        other_superusers = User.objects.filter(is_superuser=True, is_active=True).exclude(pk=target.pk)
        if not other_superusers.exists():
            return GuardRefusal(
                status.HTTP_400_BAD_REQUEST,
                {"detail": "Cannot remove superuser status from the last active superuser."},
            )
        if target.is_site_admin and last_active_site_admin(target):
            return GuardRefusal(
                status.HTTP_400_BAD_REQUEST,
                {"detail": "Cannot demote the last active site admin."},
            )
    return None


REACTIVATION_RETRY_MESSAGE = (
    "This account was changed by another request, so it was not reactivated. Try again."
)


class AdminUserDetailView(APIView):
    """PATCH /api/admin/users/{id}/ — update is_active, is_site_admin, must_change_password."""
    permission_classes = _ADMIN_PERMISSIONS

    def _get_user_or_404(self, pk):
        try:
            return User.objects.get(pk=pk)
        except User.DoesNotExist:
            return None

    @extend_schema(request=AdminPatchUserSerializer, responses=AdminUserSerializer)
    def patch(self, request, pk):
        target = self._get_user_or_404(pk)
        if target is None:
            return Response({"detail": "User not found."}, status=status.HTTP_404_NOT_FOUND)

        serializer = AdminPatchUserSerializer(
            data=request.data, partial=True, context={"target": target}
        )
        if not serializer.is_valid():
            errors = dict(serializer.errors)
            # The admin UI reads ``detail``; carry the refusal reason there too.
            if SUPERUSER_SITE_ADMIN_MESSAGE in [str(e) for e in errors.get("is_site_admin", [])]:
                errors["detail"] = SUPERUSER_SITE_ADMIN_MESSAGE
            elif SUPERUSER_ALL_CONTENT_MESSAGE in [
                str(e) for e in errors.get("can_access_all_content", [])
            ]:
                errors["detail"] = SUPERUSER_ALL_CONTENT_MESSAGE
            return Response(errors, status=status.HTTP_400_BAD_REQUEST)

        validated = serializer.validated_data
        update_fields = []

        # Guard: a superuser's activation, all-content access and
        # password-change flag are changed by superusers only.
        if (
            "is_active" in validated
            or "can_access_all_content" in validated
            or "must_change_password" in validated
        ):
            refusal = superuser_target_refusal(target, request.user)
            if refusal is not None:
                return Response(refusal.body, status=refusal.status)

        # Guard: cannot deactivate yourself, nor a board owner via PATCH (the
        # dedicated deactivate endpoint carries the ownership transfers).
        if "is_active" in validated and not validated["is_active"]:
            refusal = deactivation_refusal(target, request.user)
            if refusal is not None:
                return Response(refusal.body, status=refusal.status)

        # Guard: cannot remove the last site admin.
        if "is_site_admin" in validated and not validated["is_site_admin"]:
            if target.pk == request.user.pk:
                return Response(
                    {"detail": "You cannot demote yourself from site admin."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            remaining = User.objects.filter(is_site_admin=True, is_active=True).exclude(pk=target.pk).count()
            if remaining == 0:
                return Response(
                    {"detail": "Cannot demote the last active site admin."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        # Apply each validated field to the target user.
        _PATCHABLE_FIELDS = (
            "is_active", "is_site_admin", "can_access_all_content",
            "must_change_password", "has_completed_tour",
        )
        for field in _PATCHABLE_FIELDS:
            if field in validated:
                setattr(target, field, validated[field])
                update_fields.append(field)

        if update_fields:
            # Atomic with the revocations below: a rolled-back deactivation must
            # not leave links revoked (and the on_commit broadcasts never fire).
            deactivating = validated.get("is_active") is False
            demoting = validated.get("is_site_admin") is False
            with transaction.atomic():
                if validated.get("is_active") is True:
                    # Before any row lock (see ``signup_lock``), so the names
                    # come from the unlocked read; compared again below.
                    lock_signup_email(target.email, target.username)
                if deactivating or demoting:
                    # The guards above ran on unlocked reads. Lock the target,
                    # the actor and every active administrator first, in pk
                    # order, so a concurrent demotion or deactivation of
                    # another administrator queues behind this one and the
                    # floor is judged again below on state that cannot move
                    # (#1956). The target row is then already held, so
                    # lock_user_row re-reads it without a second lock wait.
                    lock_admin_accounts(target.pk, request.user.pk)
                # Also what serializes a deactivation with the group
                # admin-minimum guard (#1814): a member removal or demotion
                # holds its group's admin account rows while it counts active
                # admins (groups.services.lock_member_accounts), so this
                # waits for it, and it waits for this. The revocations below
                # lock invite and board rows, never a group row, so the lock
                # order (account rows before group rows) holds.
                locked = lock_user_row(target.pk)
                # The caller, judged again on a fresh row for every change,
                # raising ones included (Rule 35). When the target is the
                # caller's own account, the row just locked is the one read,
                # so a demotion or deactivation this request waited for counts.
                # Otherwise nothing more is locked: a second account row here
                # would not be in pk order.
                actor = current_site_admin(request.user)
                if actor is None:
                    refusal = _not_a_site_admin()
                    return Response(refusal.body, status=refusal.status)
                # Re-check on the locked row: the serializer saw an unlocked
                # read, and superuser status may have been granted since.
                if locked.is_superuser and validated.get("is_site_admin") is False:
                    return Response(
                        {
                            "is_site_admin": [SUPERUSER_SITE_ADMIN_MESSAGE],
                            "detail": SUPERUSER_SITE_ADMIN_MESSAGE,
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if locked.is_superuser and validated.get("can_access_all_content") is False:
                    return Response(
                        {
                            "can_access_all_content": [SUPERUSER_ALL_CONTENT_MESSAGE],
                            "detail": SUPERUSER_ALL_CONTENT_MESSAGE,
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if (
                    "is_active" in validated
                    or "can_access_all_content" in validated
                    or "must_change_password" in validated
                ):
                    # Same rule as above, on the locked row.
                    refusal = superuser_target_refusal(locked, actor)
                    if refusal is not None:
                        return Response(refusal.body, status=refusal.status)
                if deactivating or demoting:
                    refusal = site_admin_floor_refusal(
                        locked, request.user, deactivating=deactivating, demoting=demoting
                    )
                    if refusal is not None:
                        return Response(refusal.body, status=refusal.status)
                if validated.get("is_active") is True and not locked.is_active:
                    if (locked.email, locked.username) != (target.email, target.username):
                        return Response(
                            {"detail": REACTIVATION_RETRY_MESSAGE, "code": "account_changed"},
                            status=status.HTTP_409_CONFLICT,
                        )
                    conflict = reactivation_conflict(locked)
                    if conflict is not None:
                        return Response(
                            {
                                "detail": reactivation_conflict_message(conflict),
                                "code": "email_in_use",
                            },
                            status=status.HTTP_409_CONFLICT,
                        )
                # All-content access reads and writes every board and group,
                # which is far more than the admin panel gives. A site admin
                # who could set it would hold that access at will, on their own
                # account or on any account they create, so only a superuser
                # grants it (#1830). A site admin can still revoke it. Judged
                # on the locked row, so a value that is already set stays the
                # no-op every other unchanged field is here, and on a fresh
                # read of the actor: request.user may have lost superuser
                # status or been deactivated since it was loaded.
                if (
                    validated.get("can_access_all_content") is True
                    and not locked.can_access_all_content
                    and not actor.is_superuser
                ):
                    return Response(
                        {
                            "can_access_all_content": [ALL_CONTENT_GRANT_MESSAGE],
                            "detail": ALL_CONTENT_GRANT_MESSAGE,
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                prior = access_state(locked)
                # A flag this request does not change takes its value from the
                # locked row: target was read before the lock, and a stale value
                # here would read as a change that nobody made.
                for flag in ("is_site_admin", "can_access_all_content"):
                    if flag not in validated:
                        setattr(target, flag, getattr(locked, flag))
                target.save(update_fields=update_fields)
                # Deactivating through PATCH must revoke the user's invite links
                # exactly like the dedicated deactivate endpoint (#1510): they
                # were refused at preview/join already, but stayed
                # is_active=True in the admin lists and kept counting toward
                # the per-group active-link cap.
                site_links_revoked = apply_access_loss_revocations(
                    target, request.user, prior
                )
                # is_active in either direction (#1129), in this transaction.
                record_account_state_change(
                    prior=prior,
                    target=target,
                    actor=request.user,
                    source=AdminActionLog.Source.ADMIN_API,
                    site_invite_links_revoked=site_links_revoked,
                )
                # After the revocations, so a demotion's row can carry how
                # many site invite links it revoked (#1129).
                record_access_flag_changes(
                    prior=prior,
                    target=target,
                    actor=request.user,
                    source=AdminActionLog.Source.ADMIN_API,
                    site_invite_links_revoked=site_links_revoked,
                )

        return Response(AdminUserSerializer(target).data)


# Revoked/used/expired site invite links returned by the admin list, most
# recent first (#1966); pending links are always all returned.
SITE_INVITE_LIST_MAX_PAST = 50


class AdminInviteLinkListCreateView(APIView):
    """
    GET  /api/admin/invite-links/  — list all invite links
    POST /api/admin/invite-links/  — create a new invite link
    """
    permission_classes = _ADMIN_PERMISSIONS
    required_scopes = INVITE_CREATE_SCOPES

    @extend_schema(
        responses=InviteLinkSerializer(many=True),
        parameters=count_header_parameters(
            "Since 1.3. Number of site invite links: every pending one plus every past one.",
            f"Since 1.3. `true` when more than {SITE_INVITE_LIST_MAX_PAST} past links exist "
            "and the oldest were left out, otherwise `false`.",
        ),
    )
    def get(self, request):
        # Every pending link (bounded by the active-link caps) plus only the
        # most recent past ones (#1966): revoked, used and expired rows are
        # never purged, so the full history grows without bound. Same shape as
        # the board invite list (``BOARD_INVITE_LIST_MAX_PAST``), and still a
        # bare array, so the response stays backward compatible. "Pending"
        # mirrors ``InviteLink.status`` on the stored fields; the computed
        # creator-standing check stays in the serializer.
        now = timezone.now()
        base = InviteLink.objects.select_related("created_by")
        pending_q = Q(revoked_at__isnull=True, used_at__isnull=True) & (
            Q(expires_at__isnull=True) | Q(expires_at__gte=now)
        )
        pending = list(base.filter(pending_q).order_by("-created_at", "-pk"))
        # The cap used to be silent (#1885): the headers now say how many
        # links exist and whether older past ones were left out.
        past, past_total = capped_history(
            base.exclude(pending_q).order_by("-created_at", "-pk"), SITE_INVITE_LIST_MAX_PAST,
        )
        links = sorted(pending + past, key=lambda link: (link.created_at, link.pk), reverse=True)
        return set_count_headers(
            Response(InviteLinkSerializer(links, many=True, context={"creator_memo": {}}).data),
            total=len(pending) + past_total, returned=len(links),
        )

    @extend_schema(request=InviteLinkCreateSerializer, responses={201: InviteLinkCreateResponseSerializer})
    @transaction.atomic
    def post(self, request):
        serializer = InviteLinkCreateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        # Serialize invite link creation through the SiteSetting row lock to
        # prevent two concurrent admin requests from both reading a count below
        # MAX_ACTIVE_INVITE_LINKS and both creating a link, overshooting the cap.
        # get_or_create ensures the singleton exists before acquiring the lock.
        SiteSetting.objects.get_or_create(pk=1)
        SiteSetting.objects.select_for_update().get(pk=1)
        refusal = actor_standing_refusal(request.user)
        if refusal is not None:
            return Response(refusal.body, status=refusal.status)

        # Soft cap: prevent token flood from a compromised admin account.
        # Emailed links (#731) are excluded — they have their own cap in
        # AdminInviteLinkSendView so emailed invites never crowd out the
        # admin's shareable links.
        # A link whose creator may no longer admit accounts does not hold a slot.
        active_count = live_site_invite_count(delivery=InviteLink.Delivery.LINK)
        if active_count >= MAX_ACTIVE_INVITE_LINKS:
            return Response(
                {"detail": f"Maximum active invite links ({MAX_ACTIVE_INVITE_LINKS}) reached. Revoke or wait for expiry before creating more."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = serializer.validated_data
        expires_in_days = data.get("expires_in_days")
        expires_at = (
            timezone.now() + timedelta(days=expires_in_days)
            if expires_in_days
            else None
        )

        link, raw_token = InviteLink.generate(
            created_by=request.user,
            expires_at=expires_at,
            single_use=data.get("single_use", False),
        )
        # Same transaction as the link (the view is @transaction.atomic): a
        # failed audit write leaves no link behind (#1129).
        record_invite_link_created(
            link, actor=request.user, source=AdminActionLog.Source.ADMIN_API
        )
        logger.info(
            "invite_link.created pk=%d prefix=%s created_by=%d single_use=%s expires_at=%s",
            link.pk, link.prefix, request.user.pk, link.single_use, link.expires_at,
        )
        # Attach raw_token as a transient attribute — the serializer reads it
        # once for the creation response; it is never persisted.
        link.raw_token = raw_token
        return Response(InviteLinkCreateResponseSerializer(link).data, status=status.HTTP_201_CREATED)


class AdminInviteLinkSendView(APIView):
    """POST /api/v1/admin/invite-links/send/ — email a single-use invite (#731).

    Unlike the group endpoint this one may say whether the address already has
    an account (``already_registered``): only site admins can call it, and they
    can already list every user and email address in the admin panel, so it
    reveals nothing new. The mail is still sent either way. The raw token only
    travels in the email and is never returned.
    """
    permission_classes = _ADMIN_PERMISSIONS
    required_scopes = INVITE_CREATE_SCOPES

    @extend_schema(
        request=InviteLinkEmailSerializer,
        responses={
            202: inline_serializer(
                name="AdminInviteEmailSent",
                fields={
                    "detail": drf_serializers.CharField(),
                    "sent_to": drf_serializers.CharField(),
                    "already_registered": drf_serializers.BooleanField(),
                    "delivery": drf_serializers.CharField(required=False),
                },
            ),
            400: InviteEmailBadRequestSerializer,
            403: InviteEmailErrorSerializer,
            502: InviteEmailErrorSerializer,
        },
    )
    def post(self, request):
        from visiban import invite_email

        if not invite_email.invite_email_enabled():
            return Response(
                {
                    "code": invite_email.CODE_INVITE_EMAIL_DISABLED,
                    "detail": "Sending invites by email is disabled on this instance.",
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        serializer = InviteLinkEmailSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        data = serializer.validated_data

        with transaction.atomic():
            # Same row lock as link creation, so concurrent sends cannot both
            # read a count below the emailed cap and overshoot it.
            SiteSetting.objects.get_or_create(pk=1)
            SiteSetting.objects.select_for_update().get(pk=1)
            refusal = actor_standing_refusal(request.user)
            if refusal is not None:
                return Response(refusal.body, status=refusal.status)
            pending_emailed = live_site_invite_count(delivery=InviteLink.Delivery.EMAIL)
            if pending_emailed >= MAX_PENDING_EMAILED_INVITE_LINKS:
                return Response(
                    {
                        "code": "invite_email_cap_reached",
                        "detail": (
                            f"Maximum pending emailed invites ({MAX_PENDING_EMAILED_INVITE_LINKS}) "
                            "reached. Revoke some or wait for them to expire."
                        ),
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # Throttles after the cap check so a refused request spends no
            # budget; the site endpoint has its own instance-wide ceiling that
            # group admins cannot drain (see InviteEmailGlobalSiteThrottle).
            recorded_throttles = invite_email.check_send_throttles(request, self, site=True)
            link, raw_token = InviteLink.generate(
                created_by=request.user,
                expires_at=timezone.now() + timedelta(days=int(data["expires_in_days"])),
                single_use=True,
                delivery=InviteLink.Delivery.EMAIL,
                recipient_email=data["email"],
            )
            record_invite_link_created(
                link, actor=request.user, source=AdminActionLog.Source.ADMIN_API
            )
            logger.info(
                "invite_link.created pk=%d prefix=%s created_by=%d single_use=%s delivery=email",
                link.pk, link.prefix, request.user.pk, link.single_use,
            )

        # After commit: the SiteSetting row lock must not be held across an
        # SMTP session (see visiban/invite_email.py).
        message = invite_email.build_site_invite_message(
            inviter_name=request.user.username,
            raw_token=raw_token,
            expires_at=link.expires_at,
            to=data["email"],
        )
        error_code = invite_email.send_invite_message(
            message, link_pk=link.pk, prefix=link.prefix, actor_id=request.user.pk, kind="site",
        )
        if error_code is not None:
            invite_email.refund_send_throttles(recorded_throttles)
            # The link was committed (and its creation recorded) before the
            # send, so its revocation is recorded too (#1129), together with
            # the revoke. The row count guards a concurrent admin revoke that
            # already recorded one.
            with transaction.atomic():
                revoked = InviteLink.objects.filter(
                    pk=link.pk, revoked_at__isnull=True
                ).update(revoked_at=timezone.now())
                if revoked:
                    record_invite_link_revoked(
                        link,
                        actor=request.user,
                        source=AdminActionLog.Source.ADMIN_API,
                        reason="email_failed",
                    )
            logger.info(
                "invite_link.revoked pk=%d prefix=%s revoked_by=%d reason=email_failed",
                link.pk, link.prefix, request.user.pk,
            )
            return Response(
                {
                    "code": error_code,
                    "detail": "The invite email could not be sent. The link was revoked.",
                },
                status=status.HTTP_502_BAD_GATEWAY,
            )

        normalized = invite_email.normalize_invite_email(data["email"])
        body = {
            "detail": "Invite sent",
            "sent_to": data["email"],
            "already_registered": User.objects.filter(email__iexact=normalized).exists(),
        }
        if invite_email.delivers_to_console():
            body["delivery"] = "console"
        return Response(body, status=status.HTTP_202_ACCEPTED)


class AdminInviteLinkRevokeView(APIView):
    """DELETE /api/admin/invite-links/{pk}/ — revoke an invite link.

    Deliberately NOT aligned with the rest of the revoke family (board-scoped,
    group-scoped and ``admin/board-invite-links``: 204 / 404 on a repeat / 400
    on a used link). This route has answered 200 with the revoked link and 400
    on a repeat revoke since 1.1, and changing a shipped status code is a
    breaking change for 1.x clients, so the divergence is permanent for 1.x
    (#1912, decided over #1867). drf-spectacular defaults a DELETE to 204, so
    the real responses are declared explicitly to keep the schema honest.
    """
    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(
        responses={
            200: InviteLinkSerializer,
            400: inline_serializer(
                name="AdminInviteLinkRevokeRefused", fields={"detail": drf_serializers.CharField()},
            ),
            404: inline_serializer(
                name="AdminInviteLinkNotFound", fields={"detail": drf_serializers.CharField()},
            ),
        },
    )
    @transaction.atomic
    def delete(self, request, pk):
        try:
            # Locked so two concurrent revokes cannot both pass the check
            # below and each record a revocation (#1129); the audit row shares
            # this transaction with the revoke.
            link = (
                InviteLink.objects.select_for_update(of=("self",))
                .select_related("created_by")
                .get(pk=pk)
            )
        except InviteLink.DoesNotExist:
            return Response({"detail": "Invite link not found."}, status=status.HTTP_404_NOT_FOUND)

        refusal = actor_standing_refusal(request.user)
        if refusal is not None:
            return Response(refusal.body, status=refusal.status)

        if link.revoked_at or link.used_at:
            return Response(
                {"detail": "Link is already used or revoked."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        link.revoked_at = timezone.now()
        link.save(update_fields=["revoked_at"])
        record_invite_link_revoked(
            link, actor=request.user, source=AdminActionLog.Source.ADMIN_API
        )
        logger.info(
            "invite_link.revoked pk=%d prefix=%s revoked_by=%d",
            link.pk, link.prefix, request.user.pk,
        )
        return Response(InviteLinkSerializer(link).data)


#: ``?status=`` values for the board-invite list (#439). Each is the ORM form of
#: ``BoardInviteLink.status`` — revoked > used > expired > pending — so a row is
#: listed under exactly the status its serialized ``status`` reports, and
#: offset pagination counts the same rows it returns.
BOARD_INVITE_STATUS_FILTERS = ("pending", "used", "expired", "revoked", "all")


def _board_invite_status_q(value, now):
    not_revoked = Q(revoked_at__isnull=True)
    unused = Q(used_at__isnull=True)
    if value == "revoked":
        return Q(revoked_at__isnull=False)
    if value == "used":
        return not_revoked & Q(used_at__isnull=False)
    if value == "expired":
        return not_revoked & unused & Q(expires_at__isnull=False, expires_at__lt=now)
    if value == "pending":
        return not_revoked & unused & (Q(expires_at__isnull=True) | Q(expires_at__gte=now))
    return Q()


class AdminBoardInviteLinkListView(APIView):
    """GET /api/v1/admin/board-invite-links/ — every board's invites (#439).

    Site-admin oversight across all boards, emailed invites and shareable
    links alike. ``?status=pending|used|expired|revoked|all`` (default
    ``pending``) filters in the ORM with the model's status precedence, then
    ``offset``/``page_size`` paginate with ``count`` like the Users list.
    """

    permission_classes = _ADMIN_PERMISSIONS
    pagination_class = AdminBoardInvitePagination

    @extend_schema(
        operation_id="api_v1_admin_board_invite_links_list",
        parameters=[
            OpenApiParameter(
                "status", str, enum=list(BOARD_INVITE_STATUS_FILTERS), required=False,
                description="Filter by status (default pending).",
            ),
            OpenApiParameter(
                "offset", int, required=False,
                description="Zero-based row offset (default 0).",
            ),
            OpenApiParameter(
                "page_size", int, required=False,
                description=(
                    f"Rows per page (default {AdminBoardInvitePagination.default_limit}, "
                    f"max {AdminBoardInvitePagination.max_limit})."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="AdminBoardInviteLinkList",
                fields={
                    "count": drf_serializers.IntegerField(),
                    "offset": drf_serializers.IntegerField(),
                    "page_size": drf_serializers.IntegerField(),
                    "results": AdminBoardInviteLinkSerializer(many=True),
                },
            ),
            400: OpenApiResponse(
                description='Unknown `status` (`{"detail": ..., "code": "invalid_query_param"}`).',
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    def get(self, request):
        from boards.models import BoardInviteLink

        value = request.query_params.get("status", "").strip() or "pending"
        # An unknown value is a caller error, not a silently empty page. The
        # body is the API's bad-query-param shape (#1832); this endpoint is
        # new in 1.2, so its field-keyed body appeared only in 1.2
        # pre-releases, never in a GA.
        if value not in BOARD_INVITE_STATUS_FILTERS:
            raise CodedValidationError(INVALID_QUERY_PARAM, f"'{value}' is not a valid status.")
        qs = (
            BoardInviteLink.objects.filter(_board_invite_status_q(value, timezone.now()))
            .select_related("board", "created_by")
            .order_by("-created_at", "-pk")
        )
        paginator = self.pagination_class()
        page = paginator.paginate_queryset(qs, request)
        context = {"registration_mode": get_registration_mode()}
        return paginator.get_paginated_response(
            AdminBoardInviteLinkSerializer(page, many=True, context=context).data
        )


class AdminBoardInviteLinkRevokeView(APIView):
    """DELETE /api/v1/admin/board-invite-links/{pk}/ — revoke any board's invite (#439).

    A site admin may revoke an invite on any board, whether or not they belong
    to it: this is the instance-wide kill switch for a leaked link. Same
    contract as the board-scoped revoke (#1867): 204 with no body on success, 400
    for a consumed invite (it keeps its "used" record), and 404 for an invite
    that is unknown or already revoked (a revoked row is hidden, as there). It
    publishes the same ``invite_link.revoked`` ``{id}`` event on the board's
    channel, so a board admin with the invite list open sees it go.
    """

    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(
        responses={
            204: None,
            400: inline_serializer(
                name="AdminBoardInviteRevokeRefused", fields={"detail": drf_serializers.CharField()},
            ),
            404: inline_serializer(
                name="AdminBoardInviteNotFound", fields={"detail": drf_serializers.CharField()},
            ),
        },
    )
    def delete(self, request, pk):
        from boards import broadcast as _board_broadcast
        from boards.models import BoardInviteLink

        with transaction.atomic():
            # Lock the bare row: PostgreSQL refuses FOR UPDATE on the nullable
            # side of the outer join select_related("created_by") would add.
            # A revoked row is hidden (404), matching the board-scoped revoke.
            link = BoardInviteLink.objects.select_for_update().filter(pk=pk, revoked_at__isnull=True).first()
            if link is None:
                return Response({"detail": "Invite not found."}, status=status.HTTP_404_NOT_FOUND)
            refusal = actor_standing_refusal(request.user)
            if refusal is not None:
                return Response(refusal.body, status=refusal.status)
            # Revoking a consumed invite would flip "used" to "revoked" and lose
            # the record that it was redeemed.
            if link.used_at is not None:
                return Response(
                    {"detail": "This invite has already been used and cannot be revoked."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            link.revoked_at = timezone.now()
            link.revoked_by = request.user
            link.save(update_fields=["revoked_at", "revoked_by"])
            # Minimal {id}, like the board-scoped revoke: non-admin
            # subscribers receive it too, so clients refetch the list.
            _board_broadcast.record_board_event(
                link.board_id, _board_broadcast.EVT_INVITE_LINK_REVOKED, {"id": link.pk},
                actor_id=request.user.pk,
            )
        logger.info(
            "board_invite.revoked pk=%d prefix=%s board_id=%d revoked_by=%d via=admin",
            link.pk, link.prefix, link.board_id, request.user.pk,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class AdminUserDeactivateView(APIView):
    """POST /api/admin/users/{pk}/deactivate/

    Atomically deactivates a user and transfers their board ownership.
    Returns 409 with owned_boards list if the user owns boards and no
    transfers are provided — this is the signal for the UI to show the
    offboarding modal.

    Also revokes all pending invite links created by the departing user.
    """
    permission_classes = _ADMIN_PERMISSIONS

    def _validate_transfers(self, transfers, target, owned_boards):
        """Validate ownership transfer entries. Returns an error Response or None."""
        from boards.models import Board

        owned_ids = {b["id"] for b in owned_boards}
        transferred_ids = {t["board_id"] for t in transfers}
        missing = owned_ids - transferred_ids
        if missing:
            missing_names = [b["name"] for b in owned_boards if b["id"] in missing]
            return Response(
                {"detail": f"Missing transfer target for: {', '.join(missing_names)}."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Bulk-fetch all transfer targets in 2 queries rather than 2 per entry.
        transfer_user_ids = {t["transfer_to"] for t in transfers}
        transfer_board_ids = {t["board_id"] for t in transfers}
        users_by_id = {
            u.pk: u
            for u in User.objects.filter(pk__in=transfer_user_ids, is_active=True)
        }
        boards_by_id = {
            b.id: b for b in Board.objects.filter(pk__in=transfer_board_ids)
        }

        for t in transfers:
            if t["transfer_to"] == target.pk:
                return Response(
                    {"detail": "Cannot transfer board ownership to the user being deactivated."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            to_user = users_by_id.get(t["transfer_to"])
            if to_user is None:
                return Response(
                    {"detail": f"Transfer target {t['transfer_to']} not found or inactive."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # Use get_board_role to honor group-inherited memberships, not
            # just direct BoardMembership rows.
            board_obj = boards_by_id.get(t["board_id"])
            if board_obj is None or get_board_role(to_user, board_obj) is None:
                board_name = next(
                    (b["name"] for b in owned_boards if b["id"] == t["board_id"]),
                    str(t["board_id"]),
                )
                return Response(
                    {"detail": f"Transfer target is not a member of '{board_name}'."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        return None

    @staticmethod
    def _apply_transfers(transfers, target):
        """Hand each validated board to its new owner; return the moved board ids.

        In board pk order, the order every multi-board lock takes (#1632). A
        board counts as moved only when its UPDATE matched a row still owned by
        *target*, so a board whose ownership changed meanwhile is neither
        rewritten nor announced.
        """
        from boards.models import Board

        moved = []
        for t in sorted(transfers, key=lambda t: t["board_id"]):
            if Board.objects.filter(id=t["board_id"], owner=target).update(owner_id=t["transfer_to"]):
                moved.append(t["board_id"])
        return moved

    @staticmethod
    def _announce_owner_transfers(board_ids, request):
        """Record ``board.updated`` for every board whose owner the deactivation moved (#1741).

        ``owner`` is a ``BoardSerializer`` field, so an open board page and a
        group's board list would otherwise show the deactivated owner until a
        reload. Same envelope as a board edit: persisted to the change feed
        here, inside the deactivation's transaction, and published to the
        board channel and (for a grouped board) its group channel from one
        ``on_commit`` callback, so a rolled-back deactivation announces nothing.
        Bounded by the boards the user owned.
        """
        if not board_ids:
            return
        from boards import broadcast as _board_broadcast
        from boards.views._helpers import serialize_boards_for_broadcast

        actor_id = request.user.pk
        sends = []
        for board_id, group_id, payload in serialize_boards_for_broadcast(board_ids, request):
            event_id = _board_broadcast.persist_board_event(
                board_id, _board_broadcast.EVT_BOARD_UPDATED, payload, actor_id=actor_id,
            )
            sends.append((board_id, group_id, payload, event_id))

        def _send(sends=sends, aid=actor_id):
            from groups.broadcast import broadcast_group_event

            for bid, gid, pl, eid in sends:
                _board_broadcast.broadcast_board_event(
                    bid, _board_broadcast.EVT_BOARD_UPDATED, pl, event_id=eid, actor_id=aid,
                )
                if gid is not None:
                    # GroupDetail's board list patches its row from this frame.
                    broadcast_group_event(gid, _board_broadcast.EVT_BOARD_UPDATED, pl, actor_id=aid)

        transaction.on_commit(_send)

    @extend_schema(request=DeactivateSerializer, responses=AdminUserSerializer)
    @transaction.atomic
    def post(self, request, pk):
        try:
            # FOR NO KEY UPDATE, not FOR UPDATE (#1632), as the user admin
            # delete locks its targets (#1616). A card write by this user holds
            # its board row FOR SHARE and needs FOR KEY SHARE on this row at
            # COMMIT (its activity, created_by and assignee foreign keys).
            # FOR UPDATE blocks that, while the owner transfer below UPDATEs
            # the board row and so waits on the card write's FOR SHARE: a
            # deadlock. FOR NO KEY UPDATE still serializes concurrent
            # deactivations and access changes of this user (it conflicts
            # with itself and with FOR UPDATE) and is the mode the is_active
            # UPDATE takes anyway. It is also what serializes a deactivation
            # with the group admin-minimum guard, which holds the group's
            # admin account rows while it counts active admins (#1814).
            #
            # The target is locked together with the actor and every active
            # administrator, in pk order (lock_admin_accounts), so concurrent
            # deactivations and demotions are judged in turn, each against
            # the state the previous one committed (#1956). The actor's
            # standing is judged first, before anything about the target is
            # answered; the get below re-reads the already-held target row.
            lock_admin_accounts(pk, request.user.pk)
            actor = current_site_admin(request.user)
            if actor is None:
                refusal = _not_a_site_admin()
                return Response(refusal.body, status=refusal.status)
            target = User.objects.select_for_update(no_key=True).get(pk=pk)
        except User.DoesNotExist:
            return Response({"detail": "User not found."}, status=status.HTTP_404_NOT_FOUND)

        if target.pk == request.user.pk:
            return Response(
                {"detail": "You cannot deactivate your own account."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        refusal = superuser_target_refusal(target, actor)
        if refusal is not None:
            return Response(refusal.body, status=refusal.status)

        if not target.is_active:
            return Response(
                {"detail": "User is already inactive."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # The actor's standing and the site-admin floor, on the locked rows.
        refusal = site_admin_floor_refusal(target, request.user, deactivating=True)
        if refusal is not None:
            return Response(refusal.body, status=refusal.status)

        from boards.models import Board

        owned_boards = list(Board.objects.filter(owner=target).values("id", "uid", "name"))

        serializer = DeactivateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        transfers = serializer.validated_data.get("transfers", [])

        if owned_boards and not transfers:
            return Response(
                {
                    "code": "owned_boards",
                    "detail": "User owns boards that must be transferred before deactivation.",
                    "owned_boards": owned_boards,
                },
                status=status.HTTP_409_CONFLICT,
            )

        if owned_boards:
            error = self._validate_transfers(transfers, target, owned_boards)
            if error is not None:
                return error

        moved_board_ids = self._apply_transfers(transfers, target) if owned_boards else []

        target.is_active = False
        target.save(update_fields=["is_active"])

        self._announce_owner_transfers(moved_board_ids, request)

        site_links_revoked = self._revoke_invite_links(target, request.user)
        # The view is @transaction.atomic, so a failed write rolls the
        # deactivation, the transfers and the revocations back together.
        record_account_state_change(
            prior={"is_active": True},
            target=target,
            actor=request.user,
            source=AdminActionLog.Source.ADMIN_API,
            site_invite_links_revoked=site_links_revoked,
        )

        logger.info(
            "user.deactivated pk=%d deactivated_by=%d transfers=%s",
            target.pk, request.user.pk,
            [(t["board_id"], t["transfer_to"]) for t in transfers],
        )
        return Response(AdminUserSerializer(target).data)


    @classmethod
    def _revoke_invite_links(cls, target, actor):
        """Delete the user's PATs and DRF auth token, revoke every pending site, board and group invite they created, and clear the share links they enabled.

        Shared by the deactivate endpoint and ``PATCH is_active=false`` (#1510)
        so the two deactivation paths cannot drift apart. Returns how many
        pending site invite links were revoked, for the deactivation's audit
        row (#1129).
        """
        # Security: revoke all personal access tokens so a deactivated user
        # cannot retain API access via previously issued tokens — and cannot
        # get them back on reactivation.
        target.personal_access_tokens.all().delete()
        # The DRF auth Token is revoked on the same terms: it never expires, so
        # reactivation must not bring a previously issued key back.
        from .credentials import revoke_auth_token

        revoke_auth_token(target)

        # Security: a departing admin's unused invite links must not remain valid.
        site_links_revoked = revoke_site_invite_links(target)

        # Same for the board invites they sent (#1444): a deactivated sender's
        # pending invites must stop working, not merely fail the sender
        # re-check at redemption. Each revocation is announced on its board so
        # an admin with the invite list open sees it go.
        cls._revoke_pending_board_invites(target, actor)

        # And their group invite links (#1490), announced on each group channel.
        cls._revoke_group_invite_links(target)

        # And the public share links they enabled (#1865), announced on each
        # board channel.
        from boards.services.share_links import revoke_lapsed_share_links
        revoke_lapsed_share_links(enabler=target)
        return site_links_revoked

    @staticmethod
    def _revoke_group_invite_links(target):
        from django.db import transaction as _transaction

        from groups import broadcast as _group_broadcast
        from groups.models import GroupInviteLink

        with _transaction.atomic():
            active = list(
                GroupInviteLink.objects.select_for_update().filter(
                    created_by=target, is_active=True, used_at__isnull=True,
                ).values_list("pk", "group_id")
            )
            if not active:
                return
            # used_at__isnull=True: a consumed single-use link stays "used" —
            # revoking it would erase that history, announce a revocation that
            # changed nothing, and break the register-then-join follow-up (#1445).
            GroupInviteLink.objects.filter(
                pk__in=[pk for pk, _ in active], used_at__isnull=True,
            ).update(is_active=False)

            # Deferred so a rolled-back deactivation never announces a
            # revocation that did not happen. Bounded: a creator holds a
            # capped number of active links per group.
            def _announce():
                for link_id, group_id in active:
                    _group_broadcast.broadcast_group_event(
                        group_id, _group_broadcast.EVT_INVITE_LINK_REVOKED, {"id": link_id},
                    )

            _transaction.on_commit(_announce)

    @staticmethod
    def _revoke_pending_board_invites(target, actor):
        from django.db import transaction as _transaction

        from boards import broadcast as _board_broadcast
        from boards.models import BoardInviteLink

        now = timezone.now()
        with _transaction.atomic():
            pending = list(
                BoardInviteLink.objects.select_for_update().filter(
                    created_by=target, used_at__isnull=True, revoked_at__isnull=True,
                ).values_list("pk", "board_id")
            )
            if not pending:
                return
            BoardInviteLink.objects.filter(pk__in=[pk for pk, _ in pending]).update(
                revoked_at=now, revoked_by=actor,
            )
            # One {id} event per invite keeps the board channel's contract
            # unchanged. The loop is bounded: a board holds at most 50 pending
            # emailed invites and 5 active shareable links (#439), and this
            # runs only on the rare admin action of deactivating an account.
            for link_id, board_id in pending:
                _board_broadcast.record_board_event(
                    board_id, _board_broadcast.EVT_INVITE_LINK_REVOKED, {"id": link_id},
                    actor_id=actor.pk,
                )


class AdminUserClearLockoutView(APIView):
    """POST /api/admin/users/{pk}/clear-lockout/ — clear a user's login lockout (#1203).

    A locked-out user (5 failed attempts / 5 min, per account — #1199) has no
    way to recover before the window expires on their own; a correct password
    reset now clears this automatically (see
    ``accounts.serializers.VisibanPasswordResetConfirmSerializer``), but that
    still requires working email delivery and the user actually completing the
    flow. This gives a site admin an early-recovery lever for the case where
    neither applies — e.g. the user calls support directly.

    Idempotent: clearing an account that isn't currently locked out is a
    harmless no-op (``clear_login_lockout`` deletes cache keys that may not
    exist), so this endpoint never needs to first check lockout state.
    """

    permission_classes = _ADMIN_PERMISSIONS

    @extend_schema(request=None, responses=AdminUserSerializer)
    def post(self, request, pk):
        try:
            target = User.objects.get(pk=pk)
        except User.DoesNotExist:
            return Response({"detail": "User not found."}, status=status.HTTP_404_NOT_FOUND)

        # The acting account as stored now, not as it was at authentication.
        actor = current_site_admin(request.user)
        if actor is None:
            refusal = _not_a_site_admin()
            return Response(refusal.body, status=refusal.status)

        # A superuser account's sign-in protection stays with superusers.
        refusal = superuser_target_refusal(
            target, actor, message=SUPERUSER_ONLY_LOCKOUT_MESSAGE
        )
        if refusal is not None:
            return Response(refusal.body, status=refusal.status)

        clear_login_lockout(request, target)

        # Same user-targeted admin-action logging shape as
        # AdminUserDeactivateView above: pk-only, no username/email (CLAUDE.md
        # forbids logging PII), recorded so an incident retrospective can see
        # who cleared a lockout and when.
        logger.info(
            "user.lockout_cleared pk=%d cleared_by=%d",
            target.pk, request.user.pk,
        )

        return Response(AdminUserSerializer(target).data)

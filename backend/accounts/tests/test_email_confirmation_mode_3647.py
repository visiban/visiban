"""One answer to "is email confirmation required?" (#3647).

``accounts.email_confirmation`` decides: the Django setting when it is not
``None`` (the environment variable, or an extension), then the site setting,
then ``optional``. allauth and dj-rest-auth get the same answer through
``ALLAUTH_SETTING_GETTER``. The migration's data step is covered in
``test_email_confirmation_migration_3647.py``.
"""

import ast
import json
import os
import subprocess
import sys
import threading
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from allauth.account import app_settings as allauth_account_settings
from allauth.account.models import EmailAddress
from allauth.core import context as allauth_context
from allauth.socialaccount.models import SocialAccount
from django.core.cache import cache
from django.core.checks import run_checks
from django.core.exceptions import ImproperlyConfigured
from django.core.management import call_command
from django.db import connection, connections
from django.test import (
    RequestFactory,
    SimpleTestCase,
    TestCase,
    TransactionTestCase,
    override_settings,
)
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from accounts import email_confirmation
from accounts.email_change import email_verification_mandatory
from accounts.email_confirmation import (
    MANDATORY,
    NONE,
    OPTIONAL,
    allauth_setting,
    configured_email_verification,
    effective_email_verification,
    email_confirmation_required,
    parse_email_verification,
    stored_email_verification,
)
from accounts.models import SiteSetting, User
from accounts.validators import answers_in_use_address_as_new

BACKEND_DIR = Path(__file__).resolve().parents[2]
REGISTER_URL = "/api/v1/auth/registration/"
PASSWORD = "Sup3rS3cr3t!xyz"
VERIFICATION_SENT = {"detail": "Verification e-mail sent.", "code": "email_unverified"}

# The suite may run with EMAIL_VERIFICATION set; these tests choose for themselves.
site_setting_decides = override_settings(ACCOUNT_EMAIL_VERIFICATION=None)


def store(value):
    """Store the site setting; ``"no row"`` removes the row."""
    SiteSetting.objects.all().delete()
    if value != "no row":
        SiteSetting.objects.create(pk=1, require_email_confirmation=value)


def in_request():
    return allauth_context.request_context(RequestFactory().get("/"))


class PrecedenceTests(TestCase):
    STORED = ("no row", None, False, True)

    def test_the_django_setting_wins_over_every_stored_value(self):
        for configured in (MANDATORY, OPTIONAL, NONE):
            for stored in self.STORED:
                with self.subTest(configured=configured, stored=stored):
                    store(stored)
                    with override_settings(ACCOUNT_EMAIL_VERIFICATION=configured), self.assertNumQueries(0):
                        self.assertEqual(effective_email_verification(), configured)
                        self.assertEqual(email_confirmation_required(), configured == MANDATORY)
                        self.assertEqual(allauth_account_settings.EMAIL_VERIFICATION.value, configured)
                        with in_request():
                            self.assertEqual(effective_email_verification(), configured)
                            self.assertEqual(allauth_account_settings.EMAIL_VERIFICATION.value, configured)

    @site_setting_decides
    def test_without_it_the_stored_value_decides(self):
        for stored, expected in (
            ("no row", OPTIONAL), (None, OPTIONAL), (False, OPTIONAL), (True, MANDATORY),
        ):
            with self.subTest(stored=stored):
                store(stored)
                self.assertIsNone(configured_email_verification())
                self.assertEqual(stored_email_verification(), expected)
                self.assertEqual(effective_email_verification(), expected)
                self.assertEqual(email_confirmation_required(), expected == MANDATORY)
                self.assertEqual(email_verification_mandatory(), expected == MANDATORY)
                with in_request():
                    self.assertEqual(effective_email_verification(), expected)
                    self.assertEqual(allauth_account_settings.EMAIL_VERIFICATION.value, expected)

    @site_setting_decides
    def test_reading_the_mode_never_creates_the_settings_row(self):
        store("no row")
        effective_email_verification()
        self.assertFalse(SiteSetting.objects.exists())

    def test_a_missing_django_setting_is_the_same_as_none(self):
        """The absent input: an extension's settings may delete the name."""
        store(True)
        with override_settings():
            from django.conf import settings

            del settings.ACCOUNT_EMAIL_VERIFICATION
            self.assertEqual(effective_email_verification(), MANDATORY)


class ParseTests(SimpleTestCase):
    def test_accepted_values(self):
        for value, expected in (
            (None, None), ("", None), ("  ", None),
            ("mandatory", MANDATORY), ("optional", OPTIONAL), ("none", NONE), (" mandatory ", MANDATORY),
            (True, MANDATORY), (False, OPTIONAL),
            (allauth_account_settings.EmailVerificationMethod.MANDATORY, MANDATORY),
        ):
            with self.subTest(value=value):
                result = parse_email_verification(value)
                self.assertEqual(result, expected)
                self.assertIn(type(result), (str, type(None)))

    def test_anything_else_is_refused_and_names_the_variable(self):
        for value in ("mandatroy", "true", "Mandatory", 1, ["mandatory"]):
            with self.subTest(value=value), self.assertRaisesMessage(
                ImproperlyConfigured, "EMAIL_VERIFICATION must be one of mandatory, optional, none"
            ):
                parse_email_verification(value, name="EMAIL_VERIFICATION")

    @override_settings(ACCOUNT_EMAIL_VERIFICATION="mandatroy")
    def test_a_mistyped_django_setting_is_refused_when_read_too(self):
        with self.assertRaises(ImproperlyConfigured):
            effective_email_verification()


class StartupTests(SimpleTestCase):
    """The environment variable, read by a real settings import."""

    databases = []

    def _boot(self, **env):
        return subprocess.run(
            [sys.executable, "-c", (
                "import json, django; from django.conf import settings; django.setup();"
                "print(json.dumps([settings.ACCOUNT_EMAIL_VERIFICATION]))"
            )],
            env={
                "PATH": os.environ.get("PATH", ""),
                "PYTHONPATH": str(BACKEND_DIR),
                "DJANGO_SETTINGS_MODULE": "visiban.settings",
                "DJANGO_SECRET_KEY": "test-only-not-a-real-key-for-the-settings-import-3647",
                "SECRET_KEY": "test-only-not-a-real-key-for-the-settings-import-3647",
                "DEBUG": "true",
                # Nothing listens here: importing the settings must not need a database.
                "DATABASE_URL": "postgres://u:p@127.0.0.1:1/none",
                # Always set, so a developer's backend/.env cannot supply it.
                "EMAIL_VERIFICATION": "",
                **env,
            },
            cwd=BACKEND_DIR, capture_output=True, text=True, timeout=120,
        )

    def test_blank_leaves_the_choice_to_the_site_setting(self):
        for value in ("", " "):
            with self.subTest(value=value):
                result = self._boot(EMAIL_VERIFICATION=value)
                self.assertEqual(result.returncode, 0, result.stderr[-2000:])
                self.assertEqual(json.loads(result.stdout.splitlines()[-1]), [None])

    def test_a_known_value_is_kept(self):
        result = self._boot(EMAIL_VERIFICATION="mandatory")
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.assertEqual(json.loads(result.stdout.splitlines()[-1]), ["mandatory"])

    def test_a_mistyped_value_stops_startup(self):
        result = self._boot(EMAIL_VERIFICATION="mandatroy")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured: EMAIL_VERIFICATION must be one of", result.stderr)


@site_setting_decides
class NoDatabaseOutsideARequestTests(SimpleTestCase):
    """allauth's system checks run in image builds and before ``migrate``.

    ``SimpleTestCase`` with no ``databases`` raises on any query, so passing is the proof.
    """

    databases = []

    def test_allauth_is_told_mandatory_with_no_request(self):
        self.assertIsNone(allauth_context.request)
        self.assertEqual(allauth_account_settings.EMAIL_VERIFICATION.value, MANDATORY)
        self.assertEqual(allauth_setting("ACCOUNT_EMAIL_VERIFICATION", OPTIONAL), MANDATORY)

    def test_the_system_checks_query_nothing_and_pass(self):
        from allauth.account.checks import settings_check

        self.assertEqual(
            [m for m in settings_check(None) if "EMAIL_VERIFICATION" in str(m.msg)], []
        )
        run_checks()

    def test_other_settings_are_read_as_allauth_reads_them(self):
        with override_settings(ACCOUNT_CHANGE_EMAIL="a value"):
            self.assertEqual(allauth_setting("ACCOUNT_CHANGE_EMAIL", None), "a value")
        self.assertEqual(allauth_setting("ACCOUNT_NOT_A_SETTING", "a default"), "a default")
        # Unset on purpose: allauth then falls back to the account setting.
        self.assertIsNone(allauth_setting("SOCIALACCOUNT_EMAIL_VERIFICATION", None))


@site_setting_decides
class PinTests(TestCase):
    def test_one_request_reads_the_value_once_and_keeps_it(self):
        store(False)
        with in_request():
            with self.assertNumQueries(1):
                self.assertEqual(effective_email_verification(), OPTIONAL)
            SiteSetting.objects.update(require_email_confirmation=True)
            with self.assertNumQueries(0):
                self.assertEqual(effective_email_verification(), OPTIONAL)
                self.assertEqual(allauth_account_settings.EMAIL_VERIFICATION.value, OPTIONAL)
            # What a view that changed the setting reports afterwards.
            self.assertEqual(stored_email_verification(), MANDATORY)
        with in_request():
            self.assertEqual(effective_email_verification(), MANDATORY)

    def test_whichever_side_reads_first_decides_for_both(self):
        store(True)
        with in_request():
            self.assertEqual(allauth_account_settings.EMAIL_VERIFICATION.value, MANDATORY)
            SiteSetting.objects.update(require_email_confirmation=False)
            self.assertTrue(email_confirmation_required())

    def test_outside_a_request_every_call_reads_the_current_value(self):
        store(False)
        self.assertFalse(email_confirmation_required())
        SiteSetting.objects.update(require_email_confirmation=True)
        self.assertTrue(email_confirmation_required())


@site_setting_decides
class ToggleDuringRegistrationTests(TestCase):
    """The setting changes right after a registration first reads it.

    dj-rest-auth reads the mode three times in one sign-up. Without the pin,
    turning the requirement off part-way is a 500 (no token was made) and
    turning it on leaves a working token on an account told to confirm first.
    """

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def _register_while_changing(self, email, *, start):
        store(start)
        read = email_confirmation.stored_email_verification
        reads = []

        def read_then_change():
            mode = read()
            if not reads:
                SiteSetting.objects.update(require_email_confirmation=not start)
            reads.append(mode)
            return mode

        with patch.object(email_confirmation, "stored_email_verification", read_then_change):
            response = APIClient().post(
                REGISTER_URL, {"email": email, "password1": PASSWORD, "password2": PASSWORD}, format="json"
            )
        self.assertEqual(len(reads), 1, "one request must read the setting once")
        return response

    def test_a_new_address_while_it_is_turned_off(self):
        response = self._register_while_changing("fresh3647@example.com", start=True)
        self.assertEqual(response.status_code, 201, response.content[:300])
        self.assertEqual(response.json(), VERIFICATION_SENT)
        self.assertFalse(Token.objects.filter(user__email="fresh3647@example.com").exists())

    def test_a_new_address_while_it_is_turned_on(self):
        response = self._register_while_changing("fresh3647@example.com", start=False)
        self.assertEqual(response.status_code, 201, response.content[:300])
        token = Token.objects.get(user__email="fresh3647@example.com")
        self.assertEqual(response.json(), {"key": token.key})

    def test_an_address_in_use_while_it_is_turned_off(self):
        User.objects.create_user(username="owner3647", email="owner3647@example.com", password=PASSWORD)
        response = self._register_while_changing("owner3647@example.com", start=True)
        self.assertEqual(response.status_code, 201, response.content[:300])
        self.assertEqual(response.json(), VERIFICATION_SENT)
        self.assertEqual(User.objects.filter(email="owner3647@example.com").count(), 1)
        self.assertFalse(Token.objects.exists())

    def test_an_address_in_use_while_it_is_turned_on(self):
        User.objects.create_user(username="owner3647", email="owner3647@example.com", password=PASSWORD)
        response = self._register_while_changing("owner3647@example.com", start=False)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(set(response.json()), {"email"})


@site_setting_decides
class ReadersFollowTheSiteSettingTests(TestCase):
    """Each former raw reader, driven by the stored value alone."""

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def test_registration_for_an_address_in_use(self):
        for stored in (True, False):
            store(stored)
            self.assertEqual(answers_in_use_address_as_new(), stored)

    def test_login_asks_for_confirmation_only_when_required(self):
        User.objects.create_user(username="u3647", email="u3647@example.com", password=PASSWORD)
        for stored, status in ((None, 200), (False, 200), (True, 400)):
            with self.subTest(stored=stored):
                store(stored)
                cache.clear()
                response = APIClient().post(
                    "/api/v1/auth/login/", {"username": "u3647", "password": PASSWORD}, format="json"
                )
                self.assertEqual(response.status_code, status, response.content[:300])

    def test_a_password_command_keeps_provider_links_unless_confirmation_is_required(self):
        """``changepassword`` runs with no request, where allauth itself is told ``mandatory``."""
        for stored, kept in (("no row", 1), (None, 1), (False, 1), (True, 0)):
            with self.subTest(stored=stored):
                store(stored)
                User.objects.filter(username="linked3647").delete()
                user = User.objects.create_user(username="linked3647", email="linked3647@example.com")
                EmailAddress.objects.create(user=user, email=user.email, primary=True, verified=False)
                SocialAccount.objects.create(user=user, provider="github", uid="uid-3647.1")
                with patch("getpass.getpass", return_value=PASSWORD):
                    call_command("changepassword", user.username, stdout=StringIO(), stderr=StringIO())
                self.assertEqual(user.socialaccount_set.count(), kept)

    def test_notification_mail_skips_unconfirmed_addresses_only_when_required(self):
        from types import SimpleNamespace

        from boards.notifications_email import _unverified_recipient_ids

        user = User.objects.create_user(username="n3647", email="n3647@example.com")
        candidates = [SimpleNamespace(recipient_id=user.pk, recipient=user)]
        for stored, skipped in ((None, set()), (False, set()), (True, {user.pk})):
            with self.subTest(stored=stored):
                store(stored)
                self.assertEqual(_unverified_recipient_ids(candidates), skipped)
        with self.assertNumQueries(0):
            self.assertEqual(_unverified_recipient_ids([]), set())


@site_setting_decides
class ThreadTests(TransactionTestCase):
    def test_a_thread_started_by_a_request_reads_the_stored_value(self):
        """A new thread has no request, so the notification thread must query, not assume."""
        store(False)
        seen = []

        def worker():
            try:
                seen.append(effective_email_verification())
            finally:
                connections.close_all()

        with in_request():
            thread = threading.Thread(target=worker)
            thread.start()
            thread.join()
        self.assertEqual(seen, [OPTIONAL])


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class OtherWritesKeepTheValueTests(TestCase):
    """Saving some other site setting must not turn "never decided" into a decision."""

    VALUES = (None, False, True)

    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.admin = User.objects.create_superuser("root3647", "root3647@example.com", PASSWORD)

    def _assert_kept(self, value):
        row = SiteSetting.objects.get(pk=1)
        self.assertIs(row.require_email_confirmation, value)
        self.assertEqual(row.email_confirmation_requested_by, 731958)
        self.assertFalse(row.uploads_enabled, "the write under test did not happen")

    def _store(self, value):
        store(value)
        SiteSetting.objects.update(email_confirmation_requested_by=731958, uploads_enabled=True)

    def test_the_django_admin_form(self):
        self.client.force_login(self.admin)
        url = reverse("admin:accounts_sitesetting_change", args=[1])
        for value in self.VALUES:
            with self.subTest(value=value):
                self._store(value)
                form = self.client.get(url).context["adminform"].form
                self.assertNotIn("require_email_confirmation", form.fields)
                self.assertNotIn("email_confirmation_requested_by", form.fields)
                response = self.client.post(url, {
                    "registration_mode": "open",
                    # A crafted post cannot write them either.
                    "require_email_confirmation": "false" if value else "true",
                    "email_confirmation_requested_by": "1",
                })
                self.assertEqual(response.status_code, 302, response.content[:300])
                self._assert_kept(value)

    def test_the_admin_api(self):
        client = APIClient()
        client.force_login(self.admin)
        for value in self.VALUES:
            with self.subTest(value=value):
                self._store(value)
                response = client.patch(
                    "/api/v1/admin/settings/", {"uploads_enabled": False}, format="json"
                )
                self.assertEqual(response.status_code, 200, response.content[:300])
                self.assertNotIn("require_email_confirmation", response.json())
                self.assertNotIn("email_confirmation_requested_by", response.json())
                self._assert_kept(value)


# --- source scan ---------------------------------------------------------------

#: Files that may name the raw setting, and why.
MAY_READ_THE_RAW_SETTING = {
    "visiban/settings.py": "defines it",
    "accounts/email_confirmation.py": "the accessor",
    "accounts/migrations/0049_remove_stale_primary_email_addresses.py": (
        "frozen; it runs before the site setting's column exists"
    ),
}


def raw_readers(source):
    """Line numbers in *source* that read the mode without the accessor.

    Finds the Django setting (``settings.ACCOUNT_EMAIL_VERIFICATION``, or its
    name as a string for ``getattr``) and allauth's ``EMAIL_VERIFICATION``
    (an attribute, a ``getattr`` string or an import). Prose does not count.
    """
    names = {"ACCOUNT_EMAIL_VERIFICATION", "EMAIL_VERIFICATION"}
    lines = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Attribute):
            hit = node.attr in names
        elif isinstance(node, ast.Constant):
            hit = isinstance(node.value, str) and node.value in names
        elif isinstance(node, ast.ImportFrom):
            hit = any(alias.name in names for alias in node.names)
        else:
            hit = False
        if hit:
            lines.append(node.lineno)
    return lines


class RawReaderScanTests(SimpleTestCase):
    def test_only_the_accessor_reads_the_setting(self):
        found = {}
        scanned = 0
        for path in BACKEND_DIR.rglob("*.py"):
            relative = path.relative_to(BACKEND_DIR)
            if relative.parts[0].startswith(".") or relative.parts[0] == "node_modules" or "tests" in relative.parts:
                continue
            scanned += 1
            lines = raw_readers(path.read_text(encoding="utf-8"))
            if lines:
                found[relative.as_posix()] = lines
        self.assertGreater(scanned, 200, "the scan is looking in the wrong place")
        self.assertEqual(
            set(found), set(MAY_READ_THE_RAW_SETTING),
            f"Read the mode with accounts.email_confirmation instead: {found}",
        )

    def test_the_scan_sees_each_way_of_reading_it(self):
        for source in (
            "settings.ACCOUNT_EMAIL_VERIFICATION",
            'getattr(settings, "ACCOUNT_EMAIL_VERIFICATION", None)',
            "app_settings.EMAIL_VERIFICATION",
            "from allauth.account.app_settings import EMAIL_VERIFICATION as mode",
        ):
            with self.subTest(source=source):
                self.assertEqual(raw_readers(source), [1])
        self.assertEqual(raw_readers('"""Under ``EMAIL_VERIFICATION=mandatory`` ..."""\n# EMAIL_VERIFICATION'), [])


class RegistrationSchemaTests(TestCase):
    def test_the_schema_documents_both_answers_in_every_mode(self):
        from drf_spectacular.generators import SchemaGenerator

        for configured in (None, MANDATORY, OPTIONAL):
            with self.subTest(configured=configured), override_settings(ACCOUNT_EMAIL_VERIFICATION=configured):
                with CaptureQueriesContext(connection) as queries:
                    schema = SchemaGenerator().get_schema(request=None, public=True)
                self.assertFalse([q for q in queries if "site_settings" in q["sql"]])
                post = next(
                    path["post"] for url, path in schema["paths"].items() if url.endswith("auth/registration/")
                )
                body = post["responses"]["201"]["content"]["application/json"]["schema"]
                parts = schema["components"]["schemas"][body["$ref"].rsplit("/", 1)[1]]["oneOf"]
                properties = [
                    set(schema["components"]["schemas"][part["$ref"].rsplit("/", 1)[1]]["properties"])
                    for part in parts
                ]
                self.assertCountEqual(properties, [{"key"}, {"detail", "code"}])

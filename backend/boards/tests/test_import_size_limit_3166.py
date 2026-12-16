"""The native import's byte limit, and the copy of it the import dialog reads (#3166).

The import dialog hardcoded 10 MB, so an admin who raised the server limit still
had a large export refused in the browser. The limit is now
``native_import_max_bytes()``: the larger of ``MAX_UPLOAD_SIZE`` and
``VISIBAN_IMPORT_MAX_SIZE``. ``/auth/site-config/`` serves the same value as
``board_import_max_bytes``, and these tests pin that the endpoint enforces exactly
the number the dialog is told.
"""

from django.conf import settings
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from visiban.import_limits import native_import_max_bytes

IMPORT_URL = "/api/v1/boards/import/"
SITE_CONFIG_URL = "/api/v1/auth/site-config/"
MB = 1024 * 1024


class NativeImportMaxBytesTests(TestCase):
    @override_settings(MAX_UPLOAD_SIZE=10 * MB, VISIBAN_IMPORT_MAX_SIZE=25 * MB)
    def test_import_limit_wins_when_larger(self):
        self.assertEqual(native_import_max_bytes(), 25 * MB)

    @override_settings(MAX_UPLOAD_SIZE=50 * MB, VISIBAN_IMPORT_MAX_SIZE=25 * MB)
    def test_raised_attachment_limit_still_wins(self):
        # An install that raised MAX_UPLOAD_SIZE_BYTES so large exports would
        # import must keep accepting them after the upgrade.
        self.assertEqual(native_import_max_bytes(), 50 * MB)

    def test_absent_settings_fall_back_to_the_defaults(self):
        with override_settings():
            del settings.MAX_UPLOAD_SIZE
            del settings.VISIBAN_IMPORT_MAX_SIZE
            self.assertEqual(native_import_max_bytes(), 25 * MB)

    def test_absent_import_setting_keeps_a_raised_upload_limit(self):
        with override_settings(MAX_UPLOAD_SIZE=40 * MB):
            del settings.VISIBAN_IMPORT_MAX_SIZE
            self.assertEqual(native_import_max_bytes(), 40 * MB)


class SiteConfigReportsTheEnforcedLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="importer3166", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _advertised(self) -> int:
        resp = APIClient().get(SITE_CONFIG_URL)
        self.assertEqual(resp.status_code, 200, resp.content)
        value = resp.json()["board_import_max_bytes"]
        self.assertIs(type(value), int)
        return value

    def _post(self, size: int):
        cache.clear()  # the import throttle
        upload = SimpleUploadedFile("board.json", b"x" * size, content_type="application/json")
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def _assert_enforces(self, limit: int):
        over = self._post(limit + 1)
        self.assertEqual(over.status_code, 400, over.content)
        self.assertEqual(over.json()["code"], ImportErrorCode.FILE_TOO_LARGE)
        # At the limit the size gate passes and the JSON parser refuses the bytes.
        at = self._post(limit)
        self.assertEqual(at.status_code, 400, at.content)
        self.assertEqual(at.json()["code"], ImportErrorCode.INVALID_FILE)

    @override_settings(MAX_UPLOAD_SIZE=1 * MB, VISIBAN_IMPORT_MAX_SIZE=2 * MB)
    def test_non_default_import_limit_is_advertised_and_enforced(self):
        self.assertEqual(self._advertised(), 2 * MB)
        self._assert_enforces(2 * MB)

    @override_settings(MAX_UPLOAD_SIZE=3 * MB, VISIBAN_IMPORT_MAX_SIZE=1 * MB)
    def test_non_default_upload_limit_is_advertised_and_enforced(self):
        self.assertEqual(self._advertised(), 3 * MB)
        self._assert_enforces(3 * MB)

    @override_settings(MAX_UPLOAD_SIZE=1 * MB, VISIBAN_IMPORT_MAX_SIZE=2 * MB)
    def test_size_message_names_the_enforced_limit(self):
        resp = self._post(2 * MB + 1)
        self.assertEqual(resp.json()["detail"], "File too large. Maximum size is 2 MB.")

    @override_settings(MAX_UPLOAD_SIZE=int(1.5 * MB), VISIBAN_IMPORT_MAX_SIZE=int(1.5 * MB))
    def test_size_message_keeps_the_fraction_of_a_megabyte(self):
        # The dialog shows "1.5 MB"; the server must not round it down to "1 MB".
        resp = self._post(int(1.5 * MB) + 1)
        self.assertEqual(resp.json()["detail"], "File too large. Maximum size is 1.5 MB.")

    @override_settings(MAX_UPLOAD_SIZE=512 * 1024, VISIBAN_IMPORT_MAX_SIZE=512 * 1024)
    def test_size_message_uses_kb_below_one_megabyte(self):
        resp = self._post(512 * 1024 + 1)
        self.assertEqual(resp.json()["detail"], "File too large. Maximum size is 512.0 KB.")

    @override_settings(MAX_UPLOAD_SIZE=1310720, VISIBAN_IMPORT_MAX_SIZE=1310720)
    def test_size_message_rounds_a_half_tenth_of_a_megabyte_up(self):
        # 1.25 MB: the dialog's toFixed(1) shows "1.3 MB"; round() would say "1.2".
        resp = self._post(1310720 + 1)
        self.assertIn("Maximum size is 1.3 MB.", resp.json()["detail"])

    @override_settings(MAX_UPLOAD_SIZE=1280, VISIBAN_IMPORT_MAX_SIZE=1280)
    def test_size_message_rounds_a_half_tenth_of_a_kilobyte_up(self):
        # 1.25 KB: the dialog shows "1.3 KB".
        resp = self._post(1280 + 1)
        self.assertIn("1.3 KB", resp.json()["detail"])

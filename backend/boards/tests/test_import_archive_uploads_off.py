"""With file uploads turned off in Site admin, an archive import stores no file.

The board is still imported; its files are counted as skipped and the summary
says why.
"""

from unittest import mock

from django.test import override_settings

from accounts.models import SiteSetting
from boards.models import Board, Card, CardAttachment, ImportByteCharge
from boards.views import import_export

from .test_import_archive import PNG, _Base, _board_json, _png_card, _zip


def _set_uploads(enabled):
    setting = SiteSetting.get()
    setting.uploads_enabled = enabled
    setting.save()


class ArchiveImportUploadsOffTests(_Base):
    def _post(self):
        return self.post_zip(_zip(_board_json([_png_card()]), files=[PNG]))

    def _assert_imported_without_files(self, resp):
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(
            resp.json()["import_summary"]["files"],
            {
                "imported": 0, "skipped": 1, "unsupported": 0, "bytes": 0, "references_skipped": 0,
                "uploads_disabled": True,
            },
        )
        self.assertEqual(Board.objects.count(), 1)
        self.assertFalse(CardAttachment.objects.exists())
        self.assertFalse(ImportByteCharge.objects.exists())
        self.assertEqual(self.stored_files(), [])
        self.assertIn("attachment:missing", Card.objects.get().description)

    def test_no_file_is_stored(self):
        _set_uploads(False)
        self._assert_imported_without_files(self._post())

    def test_site_admin_is_no_exception(self):
        self.user.is_site_admin = True
        self.user.save()
        _set_uploads(False)
        self._assert_imported_without_files(self._post())

    def test_switch_turned_off_after_the_files_were_planned(self):
        planned = import_export._plan_json_files

        def then_turn_off(*args, **kwargs):
            planned(*args, **kwargs)
            _set_uploads(False)

        with mock.patch.object(import_export, "_plan_json_files", side_effect=then_turn_off):
            self._assert_imported_without_files(self._post())

    @override_settings(ATTACHMENT_MAX_BYTES_PER_CARD=1)
    def test_file_limits_do_not_refuse_files_that_are_not_stored(self):
        _set_uploads(False)
        self._assert_imported_without_files(self._post())

    def test_uploads_on_stores_the_file(self):
        _set_uploads(True)
        resp = self._post()
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertNotIn("uploads_disabled", resp.json()["import_summary"]["files"])
        self.assertEqual(CardAttachment.objects.count(), 1)

    def test_archive_without_files_says_nothing_about_uploads(self):
        _set_uploads(False)
        resp = self.post_zip(_zip(_board_json()))
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertNotIn("uploads_disabled", resp.json()["import_summary"]["files"])

"""Attachment download headers and the upload name/type check (#3594)."""

from unittest.mock import patch
from urllib.parse import quote, unquote

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework import status
from rest_framework.test import APIClient

from boards.models import Card, CardAttachment
from boards.tests.test_serve_media_access import _make_board
from boards.views.cards import (
    _ALLOWED_MIME_TYPES, _EXTENSIONS_BY_TYPE, _extension_type_error, _type_for_filename,
)

User = get_user_model()

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
GIF = b"GIF89a" + b"\x00" * 16
NON_LATIN = "报告"


class _Base(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner_3594", password="pass")
        self.board, self.col, self.swim = _make_board(self.owner)
        self.card = Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="Card", priority="medium", position=0, created_by=self.owner,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.owner)


class DownloadHeaderTests(_Base):
    def _stored(self, filename, content=b"data"):
        return CardAttachment.objects.create(
            card=self.card, file=SimpleUploadedFile(filename, content),
            filename=filename, size=len(content), uploaded_by=self.owner,
        )

    def _get(self, attachment):
        response = self.client.get(f"/media/{quote(attachment.file.name)}")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        if response.streaming:
            b"".join(response.streaming_content)
        return response

    def _assert_headers(self, filename, content_type, disposition_type):
        response = self._get(self._stored(filename))
        self.assertEqual(response["Content-Type"], content_type)
        disposition = response["Content-Disposition"]
        self.assertTrue(disposition.startswith(f"{disposition_type}; "), disposition)
        self.assertEqual(unquote(disposition.split("filename*=utf-8''")[1]), filename)
        return response

    def _check_all(self):
        for ext in (".html", ".js", ".svg", ".txt", ".pdf", ".zip", ".png.gz"):
            with self.subTest(ext=ext):
                self._assert_headers(NON_LATIN + ext, "application/octet-stream", "attachment")
        for ext, content_type in (
            (".png", "image/png"), (".JPG", "image/jpeg"), (".jfif", "image/jpeg"),
            (".gif", "image/gif"), (".webp", "image/webp"),
        ):
            with self.subTest(ext=ext):
                self._assert_headers(NON_LATIN + ext, content_type, "inline")

    @override_settings(USE_X_ACCEL_REDIRECT=False)
    def test_inline_types_do_not_depend_on_the_host_type_table(self):
        with patch("mimetypes.guess_type", return_value=(None, None)):
            self._assert_headers(NON_LATIN + ".webp", "image/webp", "inline")

    @override_settings(USE_X_ACCEL_REDIRECT=False)
    def test_non_latin_name_streamed(self):
        self._check_all()

    @override_settings(USE_X_ACCEL_REDIRECT=True)
    def test_non_latin_name_x_accel(self):
        self._check_all()
        attachment = self._stored(NON_LATIN + ".txt")
        self.assertFalse(attachment.file.name.isascii())
        redirect = self._get(attachment)["X-Accel-Redirect"]
        self.assertTrue(redirect.isascii(), redirect)
        self.assertEqual(unquote(redirect), f"/protected-media/{attachment.file.name}")

    @override_settings(USE_X_ACCEL_REDIRECT=False)
    def test_dot_only_stored_name_still_downloads(self):
        attachment = self._stored("plain.txt")
        CardAttachment.objects.filter(pk=attachment.pk).update(filename="..")
        response = self._get(attachment)
        self.assertEqual(response["Content-Disposition"], 'attachment; filename="attachment"')


class ExtensionMapTests(SimpleTestCase):
    """The one table both the upload check and the archive import read (#3624)."""

    def test_every_allowed_type_has_extensions(self):
        self.assertEqual(set(_EXTENSIONS_BY_TYPE), _ALLOWED_MIME_TYPES)
        self.assertTrue(all(_EXTENSIONS_BY_TYPE.values()))

    def test_no_extension_belongs_to_two_types(self):
        extensions = [ext for exts in _EXTENSIONS_BY_TYPE.values() for ext in exts]
        self.assertEqual(len(extensions), len(set(extensions)))
        for extension in extensions:
            self.assertRegex(extension, r"^\.[a-z0-9]+$")

    def test_a_name_maps_to_the_type_its_upload_accepts(self):
        for declared_type, extensions in _EXTENSIONS_BY_TYPE.items():
            for extension in extensions:
                for name in (f"a{extension}", f"a.b{extension.upper()}"):
                    with self.subTest(name=name):
                        self.assertEqual(_type_for_filename(name), declared_type)
                        self.assertIsNone(_extension_type_error(name, declared_type))

    def test_other_names_map_to_no_type(self):
        for name in ("", "README", "png", "a.", "a.md", "a.png.gz"):
            with self.subTest(name=name):
                self.assertIsNone(_type_for_filename(name))


class UploadNameTypeTests(_Base):
    def _upload(self, name, content, content_type, **extra):
        return self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/attachments/",
            {"file": SimpleUploadedFile(name, content, content_type=content_type), **extra},
            format="multipart",
        )

    def test_extension_that_does_not_fit_the_type_is_refused(self):
        for name, content, content_type in (
            ("x.js", b"hello", "text/plain"),
            (NON_LATIN + ".html", GIF, "image/gif"),
            ("notes", b"hello", "text/plain"),
            ("notes.txt", b"a,b", "text/csv"),
            ("photo.png", b"\xff\xd8\xff\xe0", "image/jpeg"),
        ):
            with self.subTest(name=name):
                response = self._upload(name, content, content_type)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn("does not match its declared type", response.data["detail"])
        self.assertFalse(CardAttachment.objects.exists())

    def test_matching_extension_is_accepted_in_any_case(self):
        for name, content, content_type in (
            (NON_LATIN + ".PNG", PNG, "image/png"),
            ("app.log", b"hello", "text/plain"),
            ("scan.jfif", b"\xff\xd8\xff\xe0", "image/jpeg"),
        ):
            with self.subTest(name=name):
                response = self._upload(name, content, content_type)
                self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)

    def test_inline_upload_keeps_its_own_error_code(self):
        response = self._upload("shot.html", PNG, "image/png", source="comment")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("does not match", response.data["detail"])
        response = self._upload("shot.jpg", PNG, "image/png", source="comment")
        self.assertEqual(response.data["code"], "inline_image_rejected")

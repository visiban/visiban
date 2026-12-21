"""Kept JPEG segment lengths and grayscale palettes (#3321); inline files on import (#3320)."""
import hashlib
import io
import json
import struct
import zipfile

from django.core.files.base import ContentFile
from django.test import SimpleTestCase

from boards.inline_images import sanitize_inline_image
from boards.models import Board, BoardMembership, Card, CardAttachment, Column, Swimlane
from boards.tests.test_import_archive import _Base, _board_json, _card, _zip
from boards.tests.test_inline_image_upload_rules import SECRET, _jpeg, _png, _png_chunk

JFIF = b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
ADOBE = b"Adobe\x00\x64\x00\x00\x00\x00\x01"
# An ICC profile begins with its own size, after a 128-byte header.
PROFILE = struct.pack(">I", 140) + bytes(124) + b"profile-7319"
AFTER_END = b"7319.58-after-end"


def _seg(marker, body):
    return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body


def _icc(data, seq=1, total=1):
    return b"ICC_PROFILE\x00" + bytes((seq, total)) + data


def _jpeg_with(*segments):
    out = b"\xff\xd8" + b"".join(segments)
    out += _seg(0xC0, b"\x08" + struct.pack(">HH", 3, 4) + b"\x01\x01\x11\x00")
    out += _seg(0xDA, b"\x01\x01\x00\x00\x3f\x00")
    return out + b"\x12\x34" + b"\xff\xd9"


def _clean(data):
    return sanitize_inline_image(data, "image/jpeg")


class JpegKeptSegmentTests(SimpleTestCase):
    def assert_kept(self, *segments):
        data = _jpeg_with(*segments)
        self.assertEqual(_clean(data), data)

    def assert_dropped(self, *segments):
        self.assertEqual(_clean(_jpeg_with(*segments)), _jpeg_with())

    def test_app0_of_specified_length_is_kept(self):
        self.assert_kept(_seg(0xE0, JFIF))

    def test_app0_thumbnail_is_removed(self):
        with_thumbnail = _seg(0xE0, JFIF[:-2] + b"\x02\x01" + b"thumb1")  # 2 x 1 pixels
        self.assertEqual(_clean(_jpeg_with(with_thumbnail)), _jpeg_with(_seg(0xE0, JFIF)))

    def test_app0_of_another_length_is_dropped(self):
        self.assert_dropped(_seg(0xE0, JFIF + SECRET))
        self.assert_dropped(_seg(0xE0, JFIF[:-1]))
        self.assert_dropped(_seg(0xE0, JFIF[:-2] + b"\x02\x01"))  # thumbnail missing

    def test_second_app0_is_dropped(self):
        out = _clean(_jpeg_with(_seg(0xE0, JFIF), _seg(0xE0, JFIF)))
        self.assertEqual(out, _jpeg_with(_seg(0xE0, JFIF)))

    def test_app14_of_specified_length_is_kept_once(self):
        self.assert_kept(_seg(0xEE, ADOBE))
        out = _clean(_jpeg_with(_seg(0xEE, ADOBE), _seg(0xEE, ADOBE)))
        self.assertEqual(out, _jpeg_with(_seg(0xEE, ADOBE)))

    def test_app14_of_another_length_or_identifier_is_dropped(self):
        self.assert_dropped(_seg(0xEE, ADOBE + SECRET))
        self.assert_dropped(_seg(0xEE, ADOBE[:-1]))
        self.assert_dropped(_seg(0xEE, SECRET[:12]))

    def test_icc_profile_of_its_declared_length_is_kept(self):
        self.assert_kept(_seg(0xE2, _icc(PROFILE)))
        self.assert_kept(_seg(0xE2, _icc(PROFILE[:50], 1, 2)), _seg(0xE2, _icc(PROFILE[50:], 2, 2)))

    def test_icc_profile_of_another_length_is_dropped(self):
        self.assert_dropped(_seg(0xE2, _icc(PROFILE + SECRET)))
        self.assert_dropped(_seg(0xE2, _icc(PROFILE[:-1])))
        self.assert_dropped(_seg(0xE2, _icc(b"short")))
        self.assert_dropped(_seg(0xE2, b"ICC_PROFILE\x00"))

    def test_icc_segments_that_do_not_form_one_set_are_dropped(self):
        whole = _seg(0xE2, _icc(PROFILE))
        self.assert_dropped(whole, whole)
        self.assert_dropped(_seg(0xE2, _icc(PROFILE, 1, 2)))
        self.assert_dropped(_seg(0xE2, _icc(PROFILE, 2, 1)))

    def test_dropping_a_profile_keeps_the_segments_around_it(self):
        bad = _seg(0xE2, _icc(PROFILE + b"x"))
        out = _clean(_jpeg_with(_seg(0xE0, JFIF), bad, _seg(0xEE, ADOBE)))
        self.assertEqual(out, _jpeg_with(_seg(0xE0, JFIF), _seg(0xEE, ADOBE)))


class PngGrayscalePaletteTests(SimpleTestCase):
    def _png(self, color_type):
        return (
            b"\x89PNG\r\n\x1a\n"
            + _png_chunk(b"IHDR", struct.pack(">II", 4, 3) + bytes((8, color_type, 0, 0, 0)))
            + _png_chunk(b"PLTE", bytes(768))
            + _png_chunk(b"IDAT", b"pixels")
            + _png_chunk(b"IEND", b"")
        )

    def test_palette_dropped_for_grayscale_only(self):
        for color_type, kept in ((0, False), (4, False), (2, True), (3, True), (6, True)):
            with self.subTest(color_type=color_type):
                out = sanitize_inline_image(self._png(color_type), "image/png")
                self.assertEqual(b"PLTE" in out, kept)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _att(att_id, filename, data, source):
    return {
        "id": att_id, "filename": filename, "source": source, "size": len(data),
        "content_sha256": _sha(data), "uploaded_by": "alice",
    }


class ImportInlineFileTests(_Base):
    def _import(self, attachments, files, **card):
        resp = self.post_zip(_zip(_board_json([_card(attachments=attachments, **card)]), files=files))
        self.assertEqual(resp.status_code, 201, resp.content)
        return resp.json()["import_summary"]

    def _bytes(self, att):
        with att.file.open("rb") as fh:
            return fh.read()

    def test_inline_image_is_stored_cleaned(self):
        for source in ("description", "comment"):
            for name, data, ctype in (("a.jpg", _jpeg(), "image/jpeg"), ("a.png", _png(), "image/png")):
                with self.subTest(source=source, name=name):
                    CardAttachment.objects.all().delete()
                    summary = self._import([_att(1, name, data, source)], [data])
                    att = CardAttachment.objects.get()
                    cleaned = sanitize_inline_image(data, ctype)
                    stored = self._bytes(att)
                    self.assertEqual(stored, cleaned)
                    self.assertNotIn(SECRET, stored)
                    self.assertEqual((att.source, att.size, att.content_sha256), (source, len(cleaned), _sha(cleaned)))
                    self.assertEqual(summary["files"]["bytes"], len(cleaned))
                    self.assertNotIn("warnings", summary)

    def test_extra_bytes_of_an_inline_image_are_not_stored(self):
        for name, data, ctype, extra in (
            ("a.png", _png(trailing=AFTER_END), "image/png", AFTER_END),
            ("a.jpg", _jpeg_with(_seg(0xEE, ADOBE + SECRET)), "image/jpeg", SECRET),
        ):
            with self.subTest(name=name):
                CardAttachment.objects.all().delete()
                self.assertIn(extra, data)
                self._import([_att(1, name, data, "description")], [data])
                att = CardAttachment.objects.get()
                self.assertEqual(att.source, "description")
                self.assertEqual(self._bytes(att), sanitize_inline_image(data, ctype))
                self.assertNotIn(extra, self._bytes(att))

    def test_non_image_with_inline_source_becomes_an_ordinary_attachment(self):
        text = b"plain notes 7319.58"
        summary = self._import(
            [_att(1, "notes.txt", text, "description")], [text], description="![n](attachment:1)",
        )
        att = CardAttachment.objects.get()
        self.assertEqual((att.source, self._bytes(att), att.content_sha256), ("upload", text, _sha(text)))
        self.assertEqual(Card.objects.get().description, "![n](attachment:missing)")
        self.assertEqual(summary["files"]["imported"], 1)
        self.assertEqual(
            summary["warnings"], ["Files that could not be shown inline were added as ordinary attachments: 1."],
        )

    def test_cleaned_bytes_do_not_count_as_a_file_the_archive_carries(self):
        data = _png()
        cleaned = sanitize_inline_image(data, "image/png")
        summary = self._import(
            [_att(1, "a.png", data, "description"), _att(2, "b.png", cleaned, "upload")], [data],
        )
        self.assertEqual((summary["files"]["imported"], summary["files"]["skipped"]), (1, 1))

    def test_unreadable_image_with_inline_source_keeps_its_bytes(self):
        data = b"\x89PNG\r\n\x1a\nnot-a-chunk-list"
        summary = self._import([_att(1, "a.png", data, "comment")], [data])
        att = CardAttachment.objects.get()
        self.assertEqual((att.source, self._bytes(att)), ("upload", data))
        self.assertEqual(len(summary["warnings"]), 1)

    def test_the_same_bytes_without_an_inline_source_are_unchanged(self):
        data = _png()
        summary = self._import(
            [_att(1, "a.png", data, "description"), _att(2, "b.png", data, "upload")], [data],
        )
        inline, plain = CardAttachment.objects.order_by("filename")
        self.assertNotIn(SECRET, self._bytes(inline))
        self.assertEqual(self._bytes(plain), data)
        self.assertEqual(summary["files"]["bytes"], inline.size + plain.size)

    def test_export_then_import_keeps_inline_images(self):
        board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=board, name="Default", position=0)
        card = Card.objects.create(board=board, column=col, swimlane=lane, title="C", created_by=self.user)
        images = {}
        for source, name, raw, ctype in (
            ("description", "a.jpg", _jpeg(), "image/jpeg"), ("comment", "b.png", _png(), "image/png"),
        ):
            data = sanitize_inline_image(raw, ctype)
            images[source] = data
            CardAttachment.objects.create(
                card=card, file=ContentFile(data, name=name), filename=name, size=len(data),
                uploaded_by=self.user, source=source,
            )
        resp = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=zip")
        self.assertEqual(resp.status_code, 200)
        archive = b"".join(resp.streaming_content)
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            exported = json.loads(zf.read("board.json"))["cards"][0]["attachments"]
        self.assertEqual({a["source"] for a in exported}, {"description", "comment"})
        resp = self.post_zip(archive)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertNotIn("warnings", resp.json()["import_summary"])
        new = CardAttachment.objects.exclude(card=card)
        self.assertEqual({a.source: self._bytes(a) for a in new}, images)

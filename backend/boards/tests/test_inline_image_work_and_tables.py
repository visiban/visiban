"""Cleaning work per import, and JPEG tables that no scan reads (#3327)."""
import base64
import io
import json
import struct
import zipfile
import zlib
from unittest import mock

from django.core.files.base import ContentFile
from django.db import IntegrityError
from django.test import SimpleTestCase, override_settings

from boards import inline_images
from boards.import_errors import ImportErrorCode
from boards.inline_images import CleaningWork, InlineImageError, sanitize_inline_image
from boards.models import Board, BoardMembership, Card, CardAttachment, Column, ImportByteCharge, Swimlane
from boards.tests.test_import_archive import _Base, _board_json, _card, _zip
from boards.tests.test_inline_image_segments_import import _att
from boards.tests.test_inline_image_upload_rules import GIF_FRAME, SECRET, _jpeg, _png, _png_chunk, _webp

# One 16 x 16 picture written by libjpeg-turbo, with optimized Huffman tables.
BASELINE = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19i"
    "Z2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj"
    "Y2NjY2NjY2P/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAABQb/xAAYEAADAQEAAAAAAAAAAAAAAAAABCEx"
    "Bf/EABUBAQEAAAAAAAAAAAAAAAAAAAIE/8QAGREAAgMBAAAAAAAAAAAAAAAAAAIEERMh/9oADAMBAAIRAxEAPwCZWQyCi3PyCaqG"
    "QYV5+QgV9BQJ9V0//9k="
)
PROGRESSIVE = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19i"
    "Z2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj"
    "Y2NjY2NjY2P/wgARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAABAX/xAAVAQEBAAAAAAAAAAAAAAAAAAABBP/a"
    "AAwDAQACEAMQAAABmKSyd//EABYQAQEBAAAAAAAAAAAAAAAAAAIAA//aAAgBAQABBQIiOcRHO//EABURAQEAAAAAAAAAAAAAAAAA"
    "AAMA/9oACAEDAQE/AQe//8QAFhEBAQEAAAAAAAAAAAAAAAAAAQAS/9oACAECAQE/AR1f/8QAFBABAAAAAAAAAAAAAAAAAAAAIP/a"
    "AAgBAQAGPwIf/8QAFBABAAAAAAAAAAAAAAAAAAAAIP/aAAgBAQABPyEJ3//aAAwDAQACAAMAAAAQO//EABYRAQEBAAAAAAAAAAAA"
    "AAAAABEAIf/aAAgBAwEBPxAzb//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8QL//EABYQAAMAAAAAAAAAAAAAAAAAAAAh"
    "Mf/aAAgBAQABPxCaJIiiCP/Z"
)

SOI, EOI = b"\xff\xd8", b"\xff\xd9"
DATA = b"\x12\x34\xff\x00\xff\xd3\x56"  # with a stuffed byte and a restart marker
WARNING = "Files that could not be shown inline were added as ordinary attachments: {}."


def _seg(marker, body):
    return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body


def _dqt(table, value):
    return bytes((table,)) + bytes([value]) * 64


def _dht(table_class, table, value):
    return bytes((table_class << 4 | table, 1)) + bytes(15) + bytes((value,))


def _frame(marker=0xC0, tables=(0,)):
    body = b"\x08" + struct.pack(">HH", 3, 4) + bytes((len(tables),))
    return _seg(marker, body + b"".join(bytes((n + 1, 0x11, t)) for n, t in enumerate(tables)))


def _scan(*selectors, first=0, last=63):
    body = bytes((len(selectors),)) + b"".join(bytes((n + 1, s)) for n, s in enumerate(selectors))
    return _seg(0xDA, body + bytes((first, last, 0))) + DATA


def _clean(*parts):
    return sanitize_inline_image(SOI + b"".join(parts) + EOI, "image/jpeg")


def _file(*parts):
    return SOI + b"".join(parts) + EOI


class JpegTableUseTests(SimpleTestCase):
    def assert_kept(self, *parts):
        self.assertEqual(_clean(*parts), _file(*parts))

    def test_encoder_output_is_unchanged(self):
        for name, data in (("baseline", BASELINE), ("progressive", PROGRESSIVE)):
            with self.subTest(name=name):
                self.assertEqual(sanitize_inline_image(data, "image/jpeg"), data)

    def test_tables_no_scan_reads_are_removed_from_encoder_output(self):
        # Slot 3 is unused by both files, and slot 0 is defined again before any scan.
        extra = _seg(0xDB, _dqt(3, 9)) + _seg(0xC4, _dht(0, 3, 9) + _dht(1, 3, 9)) + _seg(0xDB, _dqt(0, 9))
        for name, data in (("baseline", BASELINE), ("progressive", PROGRESSIVE)):
            with self.subTest(name=name):
                self.assertEqual(sanitize_inline_image(data[:2] + extra + data[2:], "image/jpeg"), data)

    def test_replaced_definition_is_removed(self):
        frame, scan = _frame(), _scan(0x00)
        for name, marker, old, new in (
            ("dqt", 0xDB, _dqt(0, 1), _dqt(0, 2)),
            ("dqt precision", 0xDB, _dqt(0, 1), b"\x10" + bytes(128)),
            ("dht", 0xC4, _dht(1, 0, 1), _dht(1, 0, 2)),
            ("dri", 0xDD, b"\x00\x01", b"\x00\x02"),
        ):
            with self.subTest(table=name):
                new = _seg(marker, new)
                self.assertEqual(_clean(_seg(marker, old), frame, new, scan), _file(frame, new, scan))

    def test_definition_read_by_an_earlier_scan_is_kept(self):
        for name, marker, old, new in (
            ("dqt", 0xDB, _dqt(0, 1), _dqt(0, 2)),
            ("dht", 0xC4, _dht(0, 0, 1), _dht(0, 0, 2)),
            ("dri", 0xDD, b"\x00\x01", b"\x00\x02"),
        ):
            with self.subTest(table=name):
                self.assert_kept(_frame(), _seg(marker, old), _scan(0x00), _seg(marker, new), _scan(0x00))

    def test_table_shared_by_later_scans_is_kept_once(self):
        self.assert_kept(_seg(0xC4, _dht(0, 0, 1)), _frame(), _scan(0x00), _scan(0x00))

    def test_only_the_unread_tables_of_a_segment_are_removed(self):
        used = _dht(0, 1, 1) + _dht(1, 0, 2)
        mixed = _dht(0, 0, 3) + _dht(0, 1, 1) + _dht(1, 1, 4) + _dht(1, 0, 2)
        scan = _scan(0x10)  # DC table 1, AC table 0
        self.assertEqual(_clean(_frame(), _seg(0xC4, mixed), scan), _file(_frame(), _seg(0xC4, used), scan))

    def test_table_repeated_inside_one_segment_keeps_the_last(self):
        scan = _scan(0x00)
        self.assertEqual(
            _clean(_seg(0xDB, _dqt(0, 1) + _dqt(0, 2)), _frame(), scan), _file(_seg(0xDB, _dqt(0, 2)), _frame(), scan),
        )

    def test_quantization_tables_of_every_frame_component_are_kept(self):
        # The scan holds the first component only.
        self.assert_kept(_seg(0xDB, _dqt(0, 1) + _dqt(2, 2)), _frame(tables=(0, 2)), _scan(0x00))

    def test_progressive_scan_reads_one_class_of_table(self):
        dc, ac = _seg(0xC4, _dht(0, 0, 1)), _seg(0xC4, _dht(1, 0, 2))
        frame, dc_scan, ac_scan = _frame(0xC2), _scan(0x00, last=0), _scan(0x00, first=1)
        self.assert_kept(frame, dc, ac, dc_scan, ac_scan)
        self.assertEqual(_clean(frame, dc, ac, dc_scan), _file(frame, dc, dc_scan))
        self.assertEqual(_clean(frame, dc, ac, ac_scan), _file(frame, ac, ac_scan))

    def test_arithmetic_frames_read_arithmetic_tables(self):
        dac, dht = _seg(0xCC, b"\x00\x10\x10\x05"), _seg(0xC4, _dht(0, 0, 1))
        scan = _scan(0x00)
        self.assertEqual(_clean(_frame(0xC9), dac, dht, scan), _file(_frame(0xC9), dac, scan))
        self.assertEqual(_clean(_frame(0xC0), dac, dht, scan), _file(_frame(0xC0), dht, scan))
        dc_scan = _scan(0x00, last=0)
        self.assertEqual(
            _clean(_frame(0xCA), dac, dc_scan), _file(_frame(0xCA), _seg(0xCC, b"\x00\x10"), dc_scan),
        )

    def test_other_frame_types_keep_every_current_table(self):
        self.assert_kept(_seg(0xDB, _dqt(3, 1)), _frame(0xC3), _seg(0xC4, _dht(1, 3, 1)), _scan(0x00))

    def test_scan_without_its_tables_is_left_as_it_is(self):
        self.assert_kept(_frame(), _scan(0x00))

    def test_scan_data_without_an_end_is_refused(self):
        for tail in (b"", b"\xff", b"\xff\xff", b"\xff\x00", b"\xff\xd0"):
            with self.subTest(tail=tail), self.assertRaises(InlineImageError):
                sanitize_inline_image(SOI + _frame() + _scan(0x00) + tail, "image/jpeg")

    def test_fill_bytes_after_a_scan_stay_with_its_data(self):
        self.assert_kept(_frame(), _scan(0x00), b"\xff\xff")


def _units(data, content_type):
    work = CleaningWork()
    try:
        sanitize_inline_image(data, content_type, work)
    except InlineImageError:
        pass
    return work.units


def _gif_with_comment(sub_blocks, end=b"\x00"):
    head = b"GIF89a" + struct.pack("<HH", 1, 1) + bytes(3)
    return head + b"\x21\xfe" + b"\x01a" * sub_blocks + end + GIF_FRAME + b"\x3b"


class CleaningWorkTests(SimpleTestCase):
    def test_limit(self):
        self.assertEqual(inline_images.MAX_IMPORT_CLEANING_UNITS, 2_000_000)

    def test_each_segment_chunk_and_block_is_one_unit(self):
        # JPEG: DQT, SOF, SOS and EOI, plus one each for the 65-byte table and the scan.
        self.assertEqual(_units(_file(_seg(0xDB, _dqt(0, 1)), _frame(), _scan(0x00)), "image/jpeg"), 6)
        self.assertEqual(_units(_png(text=False), "image/png"), 3)
        self.assertEqual(_units(_webp(meta=False), "image/webp"), 2)
        # Comment, frame and trailer; both sub-block chains are short.
        self.assertEqual(_units(_gif_with_comment(3), "image/gif"), 3)

    def test_scan_data_counts_by_length(self):
        def jpeg(size):
            return _file(_frame(), _seg(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x12\x34" * (size // 2))

        small = _units(jpeg(256), "image/jpeg")
        photo = _units(jpeg(5_000_000), "image/jpeg")
        self.assertEqual(photo - small, (5_000_000 - 256) // 256)
        # An ordinary 5 MB photo stays far below the per-import total.
        self.assertLess(photo, 25_000)
        self.assertLess(photo * 50, inline_images.MAX_IMPORT_CLEANING_UNITS)

    def test_long_table_segments_and_sub_block_chains_count_more(self):
        tables = _seg(0xC4, (b"\x00" + bytes(16)) * 64)  # 1,088 bytes
        self.assertEqual(_units(_file(tables, _frame(), _scan(0x00)), "image/jpeg"), 5 + 17)
        # 159 sub-blocks and the terminator.
        self.assertEqual(_units(_gif_with_comment(159), "image/gif"), 3 + 10)

    def test_webp_frame_contents_count(self):
        def chunk(name, body):
            return name + struct.pack("<I", len(body)) + body

        frame = chunk(b"ANMF", bytes(16) + chunk(b"abcd", b"") * 5)
        body = b"WEBP" + chunk(b"VP8X", b"\x02" + bytes(9)) + frame
        self.assertEqual(_units(b"RIFF" + struct.pack("<I", len(body)) + body, "image/webp"), 2 + 5)

    def test_color_profile_counts_by_its_unpacked_size(self):
        def png(profile_chunk):
            plain = _png(text=False)
            return plain[:33] + _png_chunk(b"iCCP", b"p\x00\x00" + profile_chunk) + plain[33:]

        profile = struct.pack(">I", 8192) + bytes(8188)
        self.assertEqual(_units(png(zlib.compress(profile)), "image/png"), 4 + 4)
        # Not a zlib stream: counted as the largest profile that is unpacked.
        self.assertEqual(_units(png(b"plain words"), "image/png"), 4 + 4096)

    def test_a_refused_image_still_counts(self):
        self.assertEqual(_units(_png(text=False)[:-12], "image/png"), 2)
        self.assertEqual(_units(_gif_with_comment(160, end=b"")[:-len(GIF_FRAME) - 1], "image/gif"), 1 + 10)

    def test_work_adds_up_across_images(self):
        work = CleaningWork()
        for _ in range(2):
            sanitize_inline_image(_png(text=False), "image/png", work)
        self.assertEqual(work.units, 6)

    def test_no_total_applies_without_a_caller_that_checks_one(self):
        with mock.patch.object(inline_images, "MAX_IMPORT_CLEANING_UNITS", 0):
            self.assertNotIn(SECRET, sanitize_inline_image(_png(), "image/png"))


class ImportCleaningLimitTests(_Base):
    def setUp(self):
        super().setUp()
        self.first, self.second = _png(), _jpeg()
        self.first_units = _units(self.first, "image/png")

    def _post(self):
        card = _card(
            attachments=[
                _att(1, "a.png", self.first, "description"), _att(2, "b.jpg", self.second, "comment"),
                _att(3, "a-again.png", self.first, "description"),
            ],
            description="![a](attachment:1) ![b](attachment:2)",
        )
        return self.post_zip(_zip(_board_json([card]), files=[self.first, self.second]))

    def _import(self, limit):
        with mock.patch.object(inline_images, "MAX_IMPORT_CLEANING_UNITS", limit):
            resp = self._post()
        self.assertEqual(resp.status_code, 201, resp.content)
        stored = {}
        for att in CardAttachment.objects.all():
            with att.file.open("rb") as fh:
                stored[att.filename] = (att.source, fh.read())
        return resp.json()["import_summary"], stored

    def test_every_image_is_cleaned_below_the_limit(self):
        # One unit is left when the second image starts. The first counts once
        # though two entries list it.
        summary, stored = self._import(self.first_units + 1)
        first = sanitize_inline_image(self.first, "image/png")
        second = sanitize_inline_image(self.second, "image/jpeg")
        self.assertEqual(stored, {
            "a.png": ("description", first), "a-again.png": ("description", first), "b.jpg": ("comment", second),
        })
        self.assertNotIn("warnings", summary)
        self.assertEqual(ImportByteCharge.objects.get().bytes, len(first) + len(second))

    def test_images_past_the_limit_become_ordinary_attachments(self):
        summary, stored = self._import(self.first_units)
        first = sanitize_inline_image(self.first, "image/png")
        self.assertEqual(stored, {
            "a.png": ("description", first), "a-again.png": ("description", first), "b.jpg": ("upload", self.second),
        })
        self.assertEqual(summary["files"]["imported"], 3)
        self.assertEqual(summary["warnings"], [WARNING.format(1)])
        self.assertEqual(ImportByteCharge.objects.get().bytes, len(first) + len(self.second))
        kept = CardAttachment.objects.get(filename="a.png")
        self.assertEqual(Card.objects.get().description, f"![a](attachment:{kept.pk}) ![b](attachment:missing)")

    def test_images_past_the_limit_are_not_read(self):
        with mock.patch.object(inline_images, "sanitize_inline_image", side_effect=AssertionError):
            summary, _ = self._import(0)
        self.assertEqual(summary["warnings"], [WARNING.format(3)])

    def test_long_scan_data_uses_up_the_budget(self):
        scan = _seg(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x12\x34" * 2_000_000
        long_jpeg = _file(_frame(), scan)
        card = _card(
            attachments=[_att(1, "a.jpg", long_jpeg, "description"), _att(2, "b.png", self.first, "comment")],
            description="![a](attachment:1)",
        )
        with mock.patch.object(inline_images, "MAX_IMPORT_CLEANING_UNITS", 1000):
            resp = self.post_zip(_zip(_board_json([card]), files=[long_jpeg, self.first]))
        self.assertEqual(resp.status_code, 201, resp.content)
        # The first image started under the limit and used it up; the second is kept as uploaded.
        self.assertEqual(resp.json()["import_summary"]["warnings"], [WARNING.format(1)])
        self.assertEqual(CardAttachment.objects.get(filename="b.png").source, "upload")

    def test_each_import_starts_a_new_total(self):
        for _ in range(2):
            CardAttachment.objects.all().delete()
            summary, _ = self._import(self.first_units + 1)
            self.assertNotIn("warnings", summary)

    def test_failed_import_leaves_the_allowance_uncharged(self):
        with mock.patch.object(CardAttachment.objects, "bulk_create", side_effect=IntegrityError("boom")):
            resp = self._post()
        self.assertEqual(resp.status_code, 400, resp.content)
        self.assertFalse(ImportByteCharge.objects.exists())
        self.assertEqual(self.stored_files(), [])

    @override_settings(IMPORT_USER_DAILY_BYTES=10)
    def test_import_over_the_allowance_is_refused_and_uncharged(self):
        self.refused(self._post(), ImportErrorCode.IMPORT_DAILY_LIMIT)
        self.assertFalse(ImportByteCharge.objects.exists())

    def test_export_then_import_keeps_encoder_images_inline(self):
        board = Board.objects.create(name="Src", owner=self.user)
        BoardMembership.objects.create(board=board, user=self.user, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=board, name="To Do", position=0)
        lane = Swimlane.objects.create(board=board, name="Default", position=0)
        card = Card.objects.create(board=board, column=col, swimlane=lane, title="C", created_by=self.user)
        images = {"a.jpg": BASELINE, "b.jpg": PROGRESSIVE}
        for name, data in images.items():
            CardAttachment.objects.create(
                card=card, file=ContentFile(data, name=name), filename=name, size=len(data),
                uploaded_by=self.user, source="description",
            )
        resp = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=zip")
        self.assertEqual(resp.status_code, 200)
        archive = b"".join(resp.streaming_content)
        with zipfile.ZipFile(io.BytesIO(archive)) as zf:
            self.assertEqual(len(json.loads(zf.read("board.json"))["cards"][0]["attachments"]), 2)
        resp = self.post_zip(archive)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertNotIn("warnings", resp.json()["import_summary"])
        stored = {}
        for att in CardAttachment.objects.exclude(card=card):
            self.assertEqual(att.source, "description")
            with att.file.open("rb") as fh:
                stored[att.filename] = fh.read()
        self.assertEqual(stored, images)

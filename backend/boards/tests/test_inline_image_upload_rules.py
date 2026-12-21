"""Inline-image upload rules: metadata strip and 40-megapixel cap (#2896).

Owner rulings 7 and 8 on the #2887 threat model. An image uploaded with
``source=description`` or ``source=comment`` loses its Exif/XMP/text metadata
before it is stored, and is refused when the stripper cannot read it or when
it is over 40 megapixels. Other sources and non-image files are unchanged.
"""
import struct
import zlib
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards import inline_images
from boards.inline_images import InlineImageError, sanitize_inline_image
from boards.models import Board, BoardMembership, Card, CardAttachment, Column, Swimlane

PATCH_BROADCAST = "boards.broadcast.broadcast_board_event"

# Leak-check sentinel: letters and a decimal point, never pure digits (#2866).
SECRET = b"GPS-7319.58-camera-serial"


# --- builders ---------------------------------------------------------------

def _jpeg(width=4, height=3, *, extra_app=True):
    def seg(marker, body):
        return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body

    out = b"\xff\xd8"
    out += seg(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
    if extra_app:
        out += seg(0xE1, b"Exif\x00\x00" + SECRET)
        out += seg(0xE1, b"http://ns.adobe.com/xap/1.0/\x00" + SECRET)
        out += seg(0xED, b"Photoshop 3.0\x00" + SECRET)
        out += seg(0xFE, SECRET)
    out += seg(0xE2, b"ICC_PROFILE\x00\x01\x01profile")
    out += seg(0xDB, b"\x00" + bytes(64))
    out += seg(0xC0, b"\x08" + struct.pack(">HH", height, width) + b"\x01\x01\x11\x00")
    out += seg(0xDA, b"\x01\x01\x00\x00\x3f\x00")
    out += b"\x12\x34\xff\x00\x56" + b"\xff\xd9"
    return out


def _png_chunk(ctype, body):
    return struct.pack(">I", len(body)) + ctype + body + struct.pack(">I", zlib.crc32(ctype + body) & 0xFFFFFFFF)


def _png(width=4, height=3, *, text=True, trailing=b""):
    out = b"\x89PNG\r\n\x1a\n"
    out += _png_chunk(b"IHDR", struct.pack(">II", width, height) + b"\x08\x02\x00\x00\x00")
    if text:
        out += _png_chunk(b"tEXt", b"Comment\x00" + SECRET)
        out += _png_chunk(b"iTXt", b"XML:com.adobe.xmp\x00\x00\x00\x00\x00" + SECRET)
        out += _png_chunk(b"zTXt", b"Raw\x00\x00" + zlib.compress(SECRET))
        out += _png_chunk(b"eXIf", b"MM\x00*" + SECRET)
        out += _png_chunk(b"prVt", SECRET)  # unknown private chunk
    out += _png_chunk(b"IDAT", zlib.compress(bytes(width * height * 3 + height)))
    out += _png_chunk(b"IEND", b"")
    return out + trailing


def _webp_chunk(fourcc, body):
    return fourcc + struct.pack("<I", len(body)) + body + (b"\x00" if len(body) & 1 else b"")


def _webp(width=4, height=3, *, meta=True):
    flags = 0x0C if meta else 0x00
    vp8x = bytes((flags, 0, 0, 0)) + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    bits = (width - 1) | ((height - 1) << 14)
    vp8l = b"\x2f" + bits.to_bytes(4, "little") + b"\x00\x00\x00"
    chunks = _webp_chunk(b"VP8X", vp8x) + _webp_chunk(b"VP8L", vp8l)
    if meta:
        chunks += _webp_chunk(b"EXIF", b"MM\x00*" + SECRET) + _webp_chunk(b"XMP ", SECRET)
        chunks += _webp_chunk(b"PRVT", SECRET)  # unknown chunk
    return b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WEBP" + chunks


def _gif_ext(label, blocks):
    return b"\x21" + bytes((label,)) + b"".join(bytes((len(b),)) + b for b in blocks) + b"\x00"


GIF_LOOP = _gif_ext(0xFF, [b"NETSCAPE2.0", b"\x01\x00\x00"])
GIF_GCE = _gif_ext(0xF9, [b"\x04\x00\x0a\x00"])
GIF_FRAME = b"\x2c" + struct.pack("<HHHH", 0, 0, 1, 1) + b"\x00" + b"\x02" + b"\x02\x44\x01" + b"\x00"


def _gif(width=4, height=3, *, meta=False, loop=False):
    out = b"GIF89a" + struct.pack("<HH", width, height) + b"\x80\x00\x00" + bytes(6)
    if meta:
        out += _gif_ext(0xFE, [SECRET])
        out += _gif_ext(0xFF, [b"XMP DataXMP", SECRET])
    if loop:
        out += GIF_LOOP
    return out + GIF_GCE + GIF_FRAME + b"\x3b"


# --- unit: the stripper -----------------------------------------------------

class SanitizeInlineImageTests(TestCase):
    def test_jpeg_drops_exif_xmp_iptc_and_comments_keeps_icc_and_scan(self):
        out = sanitize_inline_image(_jpeg(), "image/jpeg")
        self.assertNotIn(SECRET, out)
        self.assertIn(b"ICC_PROFILE", out)
        self.assertIn(b"JFIF", out)
        self.assertTrue(out.endswith(b"\x12\x34\xff\x00\x56\xff\xd9"))
        # Running it again changes nothing: the output is already clean.
        self.assertEqual(sanitize_inline_image(out, "image/jpeg"), out)

    def test_jpeg_drops_bytes_after_eoi_and_non_icc_app2(self):
        # An appended second image (MPF) or a FlashPix APP2 can carry its own EXIF (#3268).
        src = _jpeg()
        soi_end = 2
        fpxr = b"\xff\xe2" + struct.pack(">H", len(b"FPXR\x00" + SECRET) + 2) + b"FPXR\x00" + SECRET
        src = src[:soi_end] + fpxr + src[soi_end:] + b"\xff\xd8\xff\xe1\x00\x20Exif\x00\x00" + SECRET
        out = sanitize_inline_image(src, "image/jpeg")
        self.assertNotIn(SECRET, out)
        self.assertIn(b"ICC_PROFILE", out)
        self.assertTrue(out.endswith(b"\x12\x34\xff\x00\x56\xff\xd9"))

    def test_jpeg_drops_jfxx_and_a_second_frame_header_cannot_dodge_the_cap(self):
        jfxx = b"JFXX\x00\x10" + SECRET
        src = _jpeg(extra_app=False)
        src = src[:2] + b"\xff\xe0" + struct.pack(">H", len(jfxx) + 2) + jfxx + src[2:]
        self.assertNotIn(SECRET, sanitize_inline_image(src, "image/jpeg"))
        big = _jpeg(width=8000, height=6000, extra_app=False)
        tiny_sof = b"\xff\xc0" + struct.pack(">H", 11) + b"\x08" + struct.pack(">HH", 1, 1) + b"\x01\x01\x11\x00"
        sos = big.index(b"\xff\xda")
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(big[:sos] + tiny_sof + big[sos:], "image/jpeg")

    def test_progressive_jpeg_keeps_every_scan(self):
        # Tables between scans are walked, not mistaken for the end of the image.
        src = _jpeg(extra_app=False)
        second = b"\xff\xc4\x00\x04\x00\xd9" + b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00" + b"\x77\xff\xd0\x88"
        src = src[:-2] + second + b"\xff\xd9"
        out = sanitize_inline_image(src, "image/jpeg")
        self.assertTrue(out.endswith(second + b"\xff\xd9"))

    def test_jpeg_scan_without_end_refused(self):
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(_jpeg()[:-2], "image/jpeg")

    def test_png_with_too_many_chunks_refused(self):
        src = _png(text=False)
        filler = _png_chunk(b"zzZz", b"") * 10_001
        src = src[:33] + filler + src[33:]
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(src, "image/png")

    def test_jpeg_and_webp_with_too_many_segments_refused(self):
        jpeg = _jpeg(extra_app=False)
        jpeg = jpeg[:2] + b"\xff\xfe\x00\x02" * 10_001 + jpeg[2:]
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(jpeg, "image/jpeg")
        webp = _webp(meta=False)
        filler = _webp_chunk(b"ZZZZ", b"") * 10_001
        webp = webp[:12] + webp[12:] + filler
        webp = webp[:4] + struct.pack("<I", len(webp) - 8) + webp[8:]
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(webp, "image/webp")

    def test_png_drops_text_and_exif_chunks_and_trailing_bytes(self):
        out = sanitize_inline_image(_png(trailing=SECRET), "image/png")
        self.assertNotIn(SECRET, out)
        self.assertNotIn(b"tEXt", out)
        self.assertNotIn(b"eXIf", out)
        self.assertIn(b"IDAT", out)
        self.assertTrue(out.endswith(_png_chunk(b"IEND", b"")))

    def test_webp_drops_exif_xmp_and_clears_vp8x_flags(self):
        out = sanitize_inline_image(_webp(), "image/webp")
        self.assertNotIn(SECRET, out)
        self.assertEqual(out[:4], b"RIFF")
        self.assertEqual(struct.unpack("<I", out[4:8])[0], len(out) - 8)
        self.assertEqual(out[20] & 0x0C, 0)  # VP8X flags byte
        self.assertIn(b"VP8L", out)

    def test_png_drops_unknown_chunk_keeps_rendering_chunks(self):
        out = sanitize_inline_image(_png(), "image/png")
        self.assertNotIn(b"prVt", out)
        self.assertNotIn(SECRET, out)
        self.assertIn(b"IHDR", out)
        self.assertIn(b"IDAT", out)

    def test_webp_drops_unknown_chunk_keeps_image(self):
        out = sanitize_inline_image(_webp(), "image/webp")
        self.assertNotIn(b"PRVT", out)
        self.assertNotIn(SECRET, out)
        self.assertIn(b"VP8L", out)

    def test_gif_drops_comment_and_xmp_extensions_keeps_loop(self):
        out = sanitize_inline_image(_gif(meta=True, loop=True), "image/gif")
        self.assertNotIn(SECRET, out)
        self.assertNotIn(b"XMP Data", out)
        self.assertIn(b"NETSCAPE2.0", out)
        self.assertEqual(out, _gif(loop=True))

    def test_gif_drops_unknown_extension_and_loop_with_payload(self):
        base = _gif()
        hdr = base[:base.index(GIF_GCE)]
        rest = base[base.index(GIF_GCE):]
        bad_loop = _gif_ext(0xFF, [b"NETSCAPE2.0", b"\x01" + SECRET])
        src = hdr + _gif_ext(0x99, [SECRET]) + bad_loop + rest
        self.assertEqual(sanitize_inline_image(src, "image/gif"), base)

    def test_gif_drops_oversized_gce_and_plain_text_keeps_normal_gce_and_loop(self):
        base = _gif(loop=True)
        hdr = base[:base.index(GIF_LOOP)]
        rest = base[base.index(GIF_LOOP):]
        big_gce = _gif_ext(0xF9, [b"\x04\x00\x0a\x00"] + [SECRET] * 3)
        wide_gce = _gif_ext(0xF9, [SECRET * 10])
        plain = _gif_ext(0x01, [b"\x0c" + bytes(11), SECRET])
        src = hdr + big_gce + wide_gce + plain + rest
        out = sanitize_inline_image(src, "image/gif")
        self.assertNotIn(SECRET, out)
        self.assertEqual(out, base)
        self.assertIn(GIF_GCE, out)
        self.assertIn(b"NETSCAPE2.0", out)

    def test_webp_odd_length_anmf_is_well_formed_riff(self):
        garbage = b"\x99"
        frame = bytes(16) + _webp_chunk(b"VP8L", b"\x2f" + bytes(7)) + garbage
        self.assertEqual(len(frame) & 1, 1)
        chunks = (_webp_chunk(b"VP8X", bytes((0x02, 0, 0, 0)) + bytes(6))
                  + b"ANMF" + struct.pack("<I", len(frame)) + frame + b"\x00")
        src = b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WEBP" + chunks
        out = sanitize_inline_image(src, "image/webp")
        self.assertEqual(struct.unpack("<I", out[4:8])[0], len(out) - 8)
        i = 12
        while i < len(out):
            (ln,) = struct.unpack("<I", out[i + 4:i + 8])
            i += 8 + ln + (ln & 1)
        self.assertEqual(i, len(out))
        self.assertNotIn(garbage, out[out.index(b"ANMF") + 24:])

    def test_webp_anmf_nested_metadata_dropped(self):
        frame = bytes(16) + _webp_chunk(b"EXIF", SECRET) + _webp_chunk(b"VP8L", b"\x2f" + bytes(7))
        chunks = _webp_chunk(b"VP8X", bytes((0x02, 0, 0, 0)) + bytes(6)) + _webp_chunk(b"ANMF", frame)
        src = b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WEBP" + chunks
        out = sanitize_inline_image(src, "image/webp")
        self.assertNotIn(SECRET, out)
        self.assertNotIn(b"EXIF", out)
        self.assertIn(b"ANMF", out)
        self.assertIn(b"VP8L", out)
        self.assertEqual(struct.unpack("<I", out[4:8])[0], len(out) - 8)

    def test_gif_without_extensions_is_unchanged(self):
        data = _gif()
        self.assertEqual(sanitize_inline_image(data, "image/gif"), data)

    def test_gif_trailing_bytes_dropped(self):
        out = sanitize_inline_image(_gif() + SECRET, "image/gif")
        self.assertEqual(out, _gif())

    def test_malformed_gifs_refused(self):
        good = _gif(meta=True)
        for data in (good[:-1], good[:30], good[:-5], b"GIF89a" + bytes(7),
                     _gif()[:-1] + b"\x99\x3b"):
            with self.subTest(size=len(data)), self.assertRaises(InlineImageError):
                sanitize_inline_image(data, "image/gif")

    def test_clean_images_pass(self):
        for data, ctype in ((_jpeg(extra_app=False), "image/jpeg"), (_png(text=False), "image/png"),
                            (_webp(meta=False), "image/webp")):
            with self.subTest(ctype=ctype):
                self.assertEqual(sanitize_inline_image(data, ctype), data)

    def test_over_40_megapixels_rejected_for_every_format(self):
        # 8000 x 5001 = 40.008 MP: just over the cap.
        for data, ctype in ((_jpeg(8000, 5001), "image/jpeg"), (_png(8000, 5001, text=False), "image/png"),
                            (_webp(8000, 5001), "image/webp"), (_gif(8000, 5001), "image/gif")):
            with self.subTest(ctype=ctype), self.assertRaisesRegex(InlineImageError, "40 megapixels"):
                sanitize_inline_image(data, ctype)

    def test_exactly_40_megapixels_accepted(self):
        sanitize_inline_image(_png(8000, 5000, text=False), "image/png")

    def test_unreadable_files_are_refused_not_passed_through(self):
        cases = [
            (_jpeg()[:40], "image/jpeg"),                        # truncated mid-segment
            (b"\xff\xd8" + b"\x00" * 20, "image/jpeg"),          # no marker
            (b"\xff\xd8\xff\xda\x00\x08" + bytes(6), "image/jpeg"),  # scan before any frame
            (_png()[:-12], "image/png"),                         # no IEND
            (b"\x89PNG\r\n\x1a\n" + _png_chunk(b"tEXt", SECRET), "image/png"),  # IHDR not first
            (_webp()[:30], "image/webp"),                        # truncated chunk
            (b"RIFF\x04\x00\x00\x00WEBP", "image/webp"),         # no image chunk
            (b"GIF8", "image/gif"),
            (_png(0, 3, text=False), "image/png"),               # zero width
        ]
        for data, ctype in cases:
            with self.subTest(ctype=ctype, size=len(data)), self.assertRaises(InlineImageError):
                sanitize_inline_image(data, ctype)

    def test_absent_or_unknown_type_is_refused(self):
        # Absent-input guard (#1075): no type means no pass-through.
        for ctype in ("", None, "application/pdf"):
            with self.subTest(ctype=ctype), self.assertRaises(InlineImageError):
                sanitize_inline_image(_png(), ctype)


# --- view: the upload endpoint -----------------------------------------------

class InlineImageUploadViewTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner3268", password="pass")
        self.board = Board.objects.create(name="Inline", owner=self.owner)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=BoardMembership.Role.ADMIN)
        col = Column.objects.create(board=self.board, name="Backlog", position=0, allow_card_creation=True)
        lane = Swimlane.objects.create(board=self.board, name="General", position=0)
        self.card = Card.objects.create(
            board=self.board, column=col, swimlane=lane, title="Card", created_by=self.owner, position=0,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        self.url = f"/api/v1/boards/{self.board.id}/cards/{self.card.id}/attachments/"

    def _upload(self, data, ctype, source=None, name="shot.png"):
        payload = {"file": SimpleUploadedFile(name, data, content_type=ctype)}
        if source:
            payload["source"] = source
        with patch(PATCH_BROADCAST):
            return self.client.post(self.url, payload, format="multipart")

    def _stored(self, pk):
        att = CardAttachment.objects.get(pk=pk)
        with att.file.open("rb") as fh:
            return att, fh.read()

    def test_description_and_comment_images_are_stored_without_metadata(self):
        for source in ("description", "comment"):
            with self.subTest(source=source):
                res = self._upload(_png(), "image/png", source)
                self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
                att, stored = self._stored(res.data["id"])
                self.assertNotIn(SECRET, stored)
                self.assertEqual(att.size, len(stored))
                import hashlib
                self.assertEqual(att.content_sha256, hashlib.sha256(stored).hexdigest())

    def test_plain_upload_and_paste_sources_are_unchanged(self):
        for source in (None, "upload", "paste"):
            with self.subTest(source=source):
                res = self._upload(_png(), "image/png", source)
                self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
                _, stored = self._stored(res.data["id"])
                self.assertIn(SECRET, stored)

    def test_non_image_file_on_inline_source_is_unchanged(self):
        pdf = b"%PDF-1.4\n" + SECRET
        res = self._upload(pdf, "application/pdf", "description", name="notes.pdf")
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        _, stored = self._stored(res.data["id"])
        self.assertEqual(stored, pdf)

    def test_oversized_inline_image_is_refused_and_nothing_stored(self):
        res = self._upload(_png(8000, 5001, text=False), "image/png", "comment")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.data["code"], "inline_image_rejected")
        self.assertIn("40 megapixels", res.data["detail"])
        self.assertFalse(CardAttachment.objects.exists())

    def test_unreadable_inline_image_is_refused_and_nothing_stored(self):
        res = self._upload(_png()[:-12], "image/png", "description")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.data["code"], "inline_image_rejected")
        self.assertFalse(CardAttachment.objects.exists())

    def test_image_name_with_another_declared_type_is_refused(self):
        # The stripper goes by the declared type, the renderer and media view by
        # the extension: a JPEG named photo.jpg declared text/plain would be shown
        # inline with its EXIF kept (#3268 completeness audit).
        # Text types carry no signature, so the allowlist check lets these through.
        cases = (
            (_jpeg(), "text/plain", "photo.jpg"),
            (_jpeg(), "text/csv", "photo.JPEG"),
            (_png(), "text/plain", "shot.png"),
            (_webp(), "text/plain", "a.webp"),
            (_gif(), "text/plain", "a.gif"),
            (_jpeg(), "text/plain", "pic.avif"),
        )
        for source in ("description", "comment"):
            for data, ctype, name in cases:
                with self.subTest(source=source, name=name, ctype=ctype):
                    res = self._upload(data, ctype, source, name=name)
                    self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, res.data)
                    self.assertEqual(res.data["code"], "inline_image_rejected")
        # A binary image type that disagrees with the bytes is refused earlier,
        # by the signature check, so it cannot reach the stripper either.
        for data, ctype, name in ((_png(), "image/jpeg", "shot.png"), (_jpeg(), "image/png", "photo.jpg")):
            with self.subTest(name=name, ctype=ctype):
                self.assertEqual(self._upload(data, ctype, "comment", name=name).status_code, 400)
        self.assertFalse(CardAttachment.objects.exists())

    def test_matching_name_and_type_still_stripped_and_listed_sources_unchanged(self):
        for data, ctype, name in ((_jpeg(), "image/jpeg", "a.jpg"), (_jpeg(), "image/jpeg", "a.JPEG"),
                                  (_png(), "image/png", "a.png"), (_webp(), "image/webp", "a.webp"),
                                  (_gif(), "image/gif", "a.gif")):
            with self.subTest(name=name):
                res = self._upload(data, ctype, "comment", name=name)
                self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
                if ctype != "image/gif":
                    self.assertNotIn(SECRET, self._stored(res.data["id"])[1])
        # The type check is for inline sources only: Links and files is unchanged.
        res = self._upload(b"plain words", "text/plain", "upload", name="notes.txt")
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        res = self._upload(b"plain words", "text/plain", "comment", name="notes.txt")
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)

    def test_oversized_plain_upload_is_still_accepted(self):
        res = self._upload(_png(8000, 5001, text=False), "image/png", "upload")
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)

    def test_inline_constants(self):
        self.assertEqual(inline_images.MAX_INLINE_IMAGE_PIXELS, 40_000_000)
        self.assertEqual(inline_images.INLINE_SOURCES, frozenset({"description", "comment"}))

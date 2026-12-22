"""Inline-image upload rules: metadata strip and 40-megapixel cap (#2896).

Owner rulings 7 and 8 on the #2887 threat model. An image uploaded with
``source=description`` or ``source=comment`` loses its Exif/XMP/text metadata
before it is stored, and is refused when the stripper cannot read it or when
it is over 40 megapixels. A non-image file with an inline source is refused
(#3310), and each kept chunk is held to its specified length (#3311). Other
sources are unchanged.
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
    # A minimal profile: its own size first, then the rest of the 128-byte header.
    out += seg(0xE2, b"ICC_PROFILE\x00\x01\x01" + struct.pack(">I", 135) + bytes(124) + b"profile")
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
        # The table's own value is 0xD9, which must not read as the end of the image.
        second = b"\xff\xc4\x00\x14\x00\x01" + bytes(15) + b"\xd9" + b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00" + b"\x77\xff\xd0\x88"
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


# --- unit: JPEG segment allow-list (#3323) --------------------------------------

def _segment(marker, body):
    return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body


def _jpeg_with_segment(marker, body):
    """A clean JPEG with one extra segment just before its first scan."""
    src = _jpeg(extra_app=False)
    sos = src.index(b"\xff\xda")
    return src[:sos] + _segment(marker, body) + src[sos:]


DQT8 = b"\x00" + bytes(64)
DHT = b"\x10\x02" + bytes(15) + b"\x01\x02"


class JpegSegmentTests(TestCase):
    def assert_refused(self, data):
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(data, "image/jpeg")

    def assert_kept(self, data):
        self.assertEqual(sanitize_inline_image(data, "image/jpeg"), data)

    def test_well_formed_tables_are_kept(self):
        # Both Huffman tables the scan reads, and the restart interval.
        for name, marker, body in (("dht", 0xC4, DHT + b"\x00" + bytes(16)), ("dri", 0xDD, b"\x00\x08")):
            with self.subTest(segment=name):
                self.assert_kept(_jpeg_with_segment(marker, body))

    def test_segment_without_tables_is_dropped(self):
        for marker in (0xDB, 0xC4, 0xCC):
            with self.subTest(marker=hex(marker)):
                self.assertEqual(sanitize_inline_image(_jpeg_with_segment(marker, b""), "image/jpeg"),
                                 _jpeg(extra_app=False))

    def test_table_after_the_last_scan_is_dropped(self):
        src = _jpeg(extra_app=False)
        late = _segment(0xDB, DQT8) + _segment(0xC4, DHT) + _segment(0xDD, b"\x00\x08")
        out = sanitize_inline_image(src[:-2] + late + src[-2:], "image/jpeg")
        self.assertEqual(out, src)

    def test_table_between_scans_is_kept(self):
        src = _jpeg(extra_app=False)
        second_scan = _segment(0xC4, DHT) + _segment(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x78"
        self.assert_kept(src[:-2] + second_scan + src[-2:])

    def test_late_table_and_bad_icc_profile_are_both_removed(self):
        src = _jpeg(extra_app=False)
        start = src.index(b"\xff\xe2")
        end = src.index(b"\xff\xdb")
        bad = _segment(0xE2, b"ICC_PROFILE\x00\x01\x01" + SECRET)
        late = _segment(0xDB, DQT8)
        dirty = src[:start] + bad + src[end:-2] + late
        # A second ICC segment after the late table: ranges arrive out of order.
        out = sanitize_inline_image(dirty + bad + src[-2:], "image/jpeg")
        self.assertEqual(out, src[:start] + src[end:])

    def test_malformed_tables_are_refused(self):
        cases = (
            ("dqt extra bytes", 0xDB, DQT8 + SECRET),
            ("dqt bad precision", 0xDB, b"\x20" + bytes(64)),
            ("dqt bad table id", 0xDB, b"\x04" + bytes(64)),
            ("dht extra bytes", 0xC4, DHT + SECRET),
            ("dht short", 0xC4, DHT[:-1]),
            ("dht bad class", 0xC4, b"\x20" + bytes(16)),
            ("dht bad table id", 0xC4, b"\x04" + bytes(16)),
            ("dht too many values", 0xC4, b"\x00\xff\xff" + bytes(14) + bytes(510)),
            ("dri extra bytes", 0xDD, b"\x00\x08" + SECRET),
            ("dri short", 0xDD, b"\x00"),
            ("dac odd", 0xCC, b"\x00\x10\x10"),
            ("dac repeated table", 0xCC, b"\x00\x10\x00\x10"),
            ("dac bad class", 0xCC, b"\x20\x10"),
            ("dac bad table id", 0xCC, b"\x04\x10"),
        )
        for name, marker, body in cases:
            with self.subTest(case=name):
                self.assert_refused(_jpeg_with_segment(marker, body))

    def test_frame_header_of_the_wrong_length_is_refused(self):
        frame = b"\x08" + struct.pack(">HH", 3, 4) + b"\x01\x01\x11\x00"
        src = _jpeg(extra_app=False)
        for name, body in (("extra", frame + SECRET), ("short", frame[:-1]),
                           ("no components", frame[:5] + b"\x00"),
                           ("five components", frame[:5] + b"\x05" + bytes(15))):
            with self.subTest(case=name):
                self.assert_refused(src.replace(_segment(0xC0, frame), _segment(0xC0, body)))

    def test_second_frame_header_is_refused(self):
        self.assert_refused(_jpeg_with_segment(0xC2, b"\x08" + struct.pack(">HH", 3, 4) + b"\x01\x01\x11\x00"))

    def test_scan_header_of_the_wrong_length_is_refused(self):
        header = b"\x01\x01\x00\x00\x3f\x00"
        src = _jpeg(extra_app=False)
        for name, body in (("extra", header + SECRET), ("short", header[:-1]),
                           ("no components", b"\x00\x00\x3f\x00"),
                           ("five components", b"\x05" + bytes(13))):
            with self.subTest(case=name):
                self.assert_refused(src.replace(_segment(0xDA, header), _segment(0xDA, body)))

    def test_every_other_marker_is_dropped(self):
        clean = _jpeg(extra_app=False)
        # Reserved 0x02-0xBF, JPG, DNL, DHP, EXP, a second SOI, APPn and JPGn.
        markers = [*range(0x02, 0xC0), 0xC8, 0xD8, 0xDC, 0xDE, 0xDF, *range(0xE3, 0xEE), 0xEF,
                   *range(0xF0, 0xFF)]
        for marker in markers:
            with self.subTest(marker=hex(marker)):
                self.assertEqual(sanitize_inline_image(_jpeg_with_segment(marker, SECRET), "image/jpeg"), clean)

    def test_standalone_markers_outside_scan_data_are_dropped(self):
        src = _jpeg(extra_app=False)
        self.assertEqual(sanitize_inline_image(src[:2] + b"\xff\x01\xff\xd0\xff\xd7" + src[2:], "image/jpeg"), src)


# --- unit: chunk lengths (#3311) -----------------------------------------------

def _png_with(*extra, color_type=2, ihdr=None, iend=b"", palette=None):
    out = b"\x89PNG\r\n\x1a\n"
    out += _png_chunk(b"IHDR", ihdr if ihdr is not None else
                      struct.pack(">II", 4, 3) + bytes((8, color_type, 0, 0, 0)))
    if palette is not None:
        out += _png_chunk(b"PLTE", palette)
    for ctype, body in extra:
        out += _png_chunk(ctype, body)
    return out + _png_chunk(b"IDAT", zlib.compress(bytes(39))) + _png_chunk(b"IEND", iend)


def _riff(*chunks):
    body = b"".join(_webp_chunk(f, b) for f, b in chunks)
    return b"RIFF" + struct.pack("<I", 4 + len(body)) + b"WEBP" + body


def _vp8x(flags=0, width=4, height=3):
    return bytes((flags, 0, 0, 0)) + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")


VP8 = b"\x00\x00\x00\x9d\x01\x2a" + struct.pack("<HH", 4, 3)
VP8L = b"\x2f" + (3 | (2 << 14)).to_bytes(4, "little") + bytes(3)
ICC = (132).to_bytes(4, "big") + bytes(128)
ANMF_HEADER = bytes(6) + (3).to_bytes(3, "little") + (2).to_bytes(3, "little") + bytes(4)
ALPH_RAW = b"\x00" + bytes(12)  # 4 x 3, uncompressed


class ChunkLengthTests(TestCase):
    def test_png_oversized_optional_chunk_is_dropped(self):
        cases = (
            (b"gAMA", 4, 2), (b"cHRM", 32, 2), (b"sRGB", 1, 2), (b"pHYs", 9, 2), (b"cICP", 4, 2),
            (b"sBIT", 1, 0), (b"sBIT", 3, 2), (b"sBIT", 3, 3), (b"sBIT", 2, 4), (b"sBIT", 4, 6),
            (b"bKGD", 2, 0), (b"bKGD", 6, 2), (b"bKGD", 1, 3), (b"bKGD", 2, 4), (b"bKGD", 6, 6),
            (b"tRNS", 2, 0), (b"tRNS", 6, 2), (b"tRNS", 2, 3),
        )
        for ctype, length, color_type in cases:
            palette = bytes(6) if color_type == 3 else None
            with self.subTest(ctype=ctype, color_type=color_type):
                good = _png_with((ctype, bytes(length)), color_type=color_type, palette=palette)
                self.assertEqual(sanitize_inline_image(good, "image/png"), good)
                bad = _png_with((ctype, bytes(length) + SECRET), color_type=color_type, palette=palette)
                self.assertEqual(sanitize_inline_image(bad, "image/png"),
                                 _png_with(color_type=color_type, palette=palette))

    def test_png_trns_without_a_valid_color_type_is_dropped(self):
        for color_type in (3, 4, 6):  # 3 with no palette, and types that take no tRNS
            with self.subTest(color_type=color_type):
                out = sanitize_inline_image(_png_with((b"tRNS", SECRET), color_type=color_type), "image/png")
                self.assertNotIn(SECRET, out)

    def test_png_oversized_required_chunk_is_refused(self):
        cases = {
            "IHDR": _png_with(ihdr=struct.pack(">II", 4, 3) + bytes((8, 2, 0, 0, 0)) + SECRET),
            "IEND": _png_with(iend=SECRET),
            "acTL": _png_with((b"acTL", bytes(8) + SECRET)),
            "fcTL": _png_with((b"fcTL", bytes(26) + SECRET)),
            "PLTE": _png_with(color_type=3, palette=bytes(771)),
            "PLTE not triples": _png_with(color_type=3, palette=bytes(4)),
            "second IHDR": _png_with((b"IHDR", bytes(13))),
        }
        for name, data in cases.items():
            with self.subTest(chunk=name), self.assertRaises(InlineImageError):
                sanitize_inline_image(data, "image/png")

    def test_png_animation_chunks_of_the_right_length_are_kept(self):
        data = _png_with((b"acTL", bytes(8)), (b"fcTL", bytes(26)), (b"fcTL", bytes(26)))
        self.assertEqual(sanitize_inline_image(data, "image/png"), data)

    def test_png_second_copy_of_a_single_chunk_is_dropped(self):
        data = _png_with((b"gAMA", bytes(4)), (b"gAMA", b"SECR"))
        self.assertEqual(sanitize_inline_image(data, "image/png"), _png_with((b"gAMA", bytes(4))))

    def test_png_iccp_holding_anything_but_one_profile_is_dropped(self):
        def iccp(payload):
            return (b"iCCP", b"icc\x00\x00" + payload)

        good = _png_with(iccp(zlib.compress(ICC)))
        self.assertEqual(sanitize_inline_image(good, "image/png"), good)
        for name, chunk in (
            ("not zlib", iccp(SECRET)),
            ("bytes after stream", iccp(zlib.compress(ICC) + SECRET)),
            ("wrong profile size", iccp(zlib.compress(ICC + SECRET))),
            ("truncated stream", iccp(zlib.compress(ICC)[:-4])),
            ("no name", (b"iCCP", SECRET)),
        ):
            with self.subTest(case=name):
                self.assertEqual(sanitize_inline_image(_png_with(chunk), "image/png"), _png_with())

    def test_png_only_the_first_iccp_is_unpacked(self):
        bad = (b"iCCP", b"icc\x00\x00" + SECRET)
        good = (b"iCCP", b"icc\x00\x00" + zlib.compress(ICC))
        with patch.object(inline_images, "_png_iccp_ok", wraps=inline_images._png_iccp_ok) as check:
            out = sanitize_inline_image(_png_with(bad, bad, good), "image/png")
        self.assertEqual(check.call_count, 1)
        self.assertEqual(out, _png_with())

    def test_png_frames_without_actl_are_dropped(self):
        src = _png_with((b"fcTL", bytes(26)), (b"fdAT", SECRET))
        self.assertEqual(sanitize_inline_image(src, "image/png"), _png_with())

    def test_webp_extra_image_and_animation_chunks_in_a_still_are_dropped(self):
        clean = _riff((b"VP8X", _vp8x()), (b"VP8 ", VP8))
        for fourcc, body in ((b"VP8 ", SECRET), (b"VP8L", SECRET), (b"ANMF", ANMF_HEADER + SECRET),
                             (b"ANIM", b"SECRET"), (b"ALPH", ALPH_RAW)):
            with self.subTest(fourcc=fourcc):
                src = _riff((b"VP8X", _vp8x()), (b"VP8 ", VP8), (fourcc, body))
                self.assertEqual(sanitize_inline_image(src, "image/webp"), clean)

    def test_webp_extra_image_chunks_in_an_animation_are_dropped(self):
        frame = ANMF_HEADER + _webp_chunk(b"VP8 ", VP8)
        head = ((b"VP8X", _vp8x(0x02)), (b"ANIM", bytes(6)))
        src = _riff(*head, (b"VP8 ", SECRET),
                    (b"ANMF", frame + _webp_chunk(b"VP8 ", SECRET) + _webp_chunk(b"VP8L", SECRET)))
        self.assertEqual(sanitize_inline_image(src, "image/webp"), _riff(*head, (b"ANMF", frame)))

    def test_webp_flood_of_dropped_frame_sub_chunks_is_refused(self):
        frame = ANMF_HEADER + _webp_chunk(b"JUNK", b"") * 10_001
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(_riff((b"VP8X", _vp8x(0x02)), (b"ANMF", frame)), "image/webp")

    def test_webp_dropped_sub_chunks_across_frames_count_against_the_file_cap(self):
        # Each frame is under the cap on its own; only the file-wide total is over it.
        frame = ANMF_HEADER + _webp_chunk(b"JUNK", b"") * 4_000
        head = (b"VP8X", _vp8x(0x02))
        sanitize_inline_image(_riff(head, (b"ANMF", frame), (b"ANMF", frame)), "image/webp")
        with self.assertRaises(InlineImageError):
            sanitize_inline_image(_riff(head, *[(b"ANMF", frame)] * 3), "image/webp")

    def test_webp_oversized_vp8x_and_anim_are_refused(self):
        cases = {
            "VP8X": _riff((b"VP8X", _vp8x() + SECRET), (b"VP8L", VP8L)),
            "ANIM": _riff((b"VP8X", _vp8x(0x02)), (b"ANIM", bytes(6) + SECRET), (b"ANMF", ANMF_HEADER)),
        }
        for name, data in cases.items():
            with self.subTest(chunk=name), self.assertRaises(InlineImageError):
                sanitize_inline_image(data, "image/webp")

    def test_webp_valid_alph_anim_iccp_and_frames_are_unchanged(self):
        cases = (
            _riff((b"VP8X", _vp8x(0x30)), (b"ICCP", ICC), (b"ALPH", ALPH_RAW), (b"VP8 ", VP8)),
            _riff((b"VP8X", _vp8x(0x10)), (b"ALPH", b"\x01" + bytes(40)), (b"VP8 ", VP8)),
            _riff((b"VP8X", _vp8x(0x12)), (b"ANIM", bytes(6)),
                  (b"ANMF", ANMF_HEADER + _webp_chunk(b"ALPH", ALPH_RAW) + _webp_chunk(b"VP8 ", VP8))),
        )
        for data in cases:
            with self.subTest(size=len(data)):
                self.assertEqual(sanitize_inline_image(data, "image/webp"), data)

    def test_webp_oversized_alph_is_dropped(self):
        clean = _riff((b"VP8X", _vp8x(0x10)), (b"VP8 ", VP8))
        for alph in (ALPH_RAW + SECRET, b"\x01" + SECRET * 60, b"\x02" + SECRET):
            with self.subTest(size=len(alph)):
                src = _riff((b"VP8X", _vp8x(0x10)), (b"ALPH", alph), (b"VP8 ", VP8))
                self.assertEqual(sanitize_inline_image(src, "image/webp"), clean)
                framed = _riff((b"VP8X", _vp8x(0x12)),
                               (b"ANMF", ANMF_HEADER + _webp_chunk(b"ALPH", alph) + _webp_chunk(b"VP8 ", VP8)))
                out = sanitize_inline_image(framed, "image/webp")
                self.assertNotIn(SECRET, out)
                self.assertNotIn(b"ALPH", out)
                self.assertIn(b"VP8 ", out)

    def test_webp_alph_without_a_known_size_is_dropped(self):
        out = sanitize_inline_image(_riff((b"ALPH", ALPH_RAW), (b"VP8 ", VP8)), "image/webp")
        self.assertNotIn(b"ALPH", out)

    def test_webp_oversized_iccp_is_dropped_and_its_flag_cleared(self):
        src = _riff((b"VP8X", _vp8x(0x20)), (b"ICCP", ICC + SECRET), (b"VP8L", VP8L))
        self.assertEqual(sanitize_inline_image(src, "image/webp"),
                         _riff((b"VP8X", _vp8x(0)), (b"VP8L", VP8L)))

    def test_webp_second_copy_of_a_single_chunk_is_dropped(self):
        first = ((b"VP8X", _vp8x(0x20)), (b"ICCP", ICC))
        src = _riff(*first, (b"ICCP", ICC), (b"VP8X", _vp8x(0)), (b"VP8L", VP8L))
        self.assertEqual(sanitize_inline_image(src, "image/webp"), _riff(*first, (b"VP8L", VP8L)))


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

    def test_non_image_file_on_inline_source_is_refused_and_nothing_stored(self):
        cases = (
            (b"%PDF-1.4\n" + SECRET, "application/pdf", "notes.pdf"),
            (SECRET, "text/plain", "notes.txt"),
            (SECRET, "text/csv", "rows.csv"),
            (b"PK\x03\x04" + SECRET, "application/zip", "bundle.zip"),
        )
        for source in ("description", "comment"):
            for data, ctype, name in cases:
                with self.subTest(source=source, ctype=ctype):
                    res = self._upload(data, ctype, source, name=name)
                    self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, res.data)
                    self.assertEqual(res.data["code"], "inline_image_rejected")
                    self.assertIn("Links and files", res.data["detail"])
        self.assertFalse(CardAttachment.objects.exists())

    def test_non_image_file_on_other_sources_is_unchanged(self):
        pdf = b"%PDF-1.4\n" + SECRET
        for source in (None, "upload", "paste"):
            with self.subTest(source=source):
                res = self._upload(pdf, "application/pdf", source, name="notes.pdf")
                self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
                self.assertEqual(self._stored(res.data["id"])[1], pdf)

    def test_inline_type_check_refuses_an_absent_type(self):
        # Absent-input guard (#1075).
        self.assertIsNotNone(inline_images.inline_type_error("notes", ""))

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

    def test_oversized_plain_upload_is_still_accepted(self):
        res = self._upload(_png(8000, 5001, text=False), "image/png", "upload")
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)

    def test_inline_constants(self):
        self.assertEqual(inline_images.MAX_INLINE_IMAGE_PIXELS, 40_000_000)
        self.assertEqual(inline_images.INLINE_SOURCES, frozenset({"description", "comment"}))

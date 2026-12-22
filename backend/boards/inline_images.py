"""Upload rules for inline images: metadata strip and pixel cap (#2896).

An image pasted or dropped into a card description or a comment (an
attachment uploaded with ``source=description`` or ``source=comment``) is
shown inline to everyone on the board. A camera photo carries GPS position,
camera serial and capture time in its metadata, and the person pasting it
rarely knows. Owner ruling 7 on the #2887 threat model: strip that metadata
on upload, and refuse the upload when stripping fails on a format that can
carry it. Ruling 8: refuse inline images over 40 megapixels, which a browser
must decode in full to show inline.

Why header-level parsing and no imaging library: Pillow is not a dependency,
and re-encoding an image is not needed to drop metadata. Each supported format
stores metadata in separable segments or chunks, so the image data is copied
byte for byte and only those segments are left out. A file the parser cannot
walk from start to end is refused, never passed through unchanged, because a
pass-through is exactly the case where metadata would leak.

What is removed, per format:

- JPEG: rewritten from an allow-list (#3323). Only the frame header, the
  Huffman, arithmetic, quantization and restart-interval tables, the scans,
  and APP0 (JFIF), APP2 (ICC color profile) and APP14 (Adobe color transform)
  are kept. So APP1 (Exif and XMP), APP13 (IPTC), COM comments, JPGn,
  reserved and any other markers go. A kept segment must match its declared
  structure (#3321, #3323), only one frame header, JFIF APP0 and Adobe APP14
  are allowed, and a JFIF thumbnail is removed. Tables that no scan reads are
  removed (#3327).
  Scan data is copied unchanged.
- PNG: rewritten from an allow-list (#3296). Only the chunks needed to
  render are kept; ``eXIf``, text chunks, ``tIME``, unknown or private chunks
  and any bytes after ``IEND`` go. ``PLTE`` goes too for the grayscale color
  types, which may not have one (#3321).
- WebP: rewritten from an allow-list (#3296). ``EXIF``, ``XMP `` and unknown
  chunks go, with the matching ``VP8X`` flag bits cleared so the file stays
  valid.
- GIF: rewritten block by block (#3296). Comment and application extensions go,
  except the ``NETSCAPE2.0`` and ``ANIMEXTS1.0`` looping extensions. Anything
  after the trailer goes too. A GIF that cannot be walked to its trailer is refused.

A kept PNG or WebP chunk is also held to its specified length and spare copies
are removed (#3311), and a
file that is not one of these four image types is refused (#3310).
"""
from __future__ import annotations

import re
import struct
import zlib

MAX_INLINE_IMAGE_PIXELS = 40_000_000

# Attachment sources whose image is rendered inline (#2896).
INLINE_SOURCES = frozenset({"description", "comment"})

INLINE_IMAGE_TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})

# The extensions an inline image may carry, with the declared type each must
# match (#3268). The web client shows a file inline by its extension
# (``isImage`` in ``linksAndFilesItems.ts``, which also reads ``.avif``) and the
# media view serves one inline by its extension, while the stripper above runs
# by the declared type. A file whose two disagree would be shown inline with
# its metadata kept, so an inline upload is refused when they do.
_INLINE_IMAGE_EXTENSIONS = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
                            ".webp": "image/webp", ".gif": "image/gif"}
_IMAGE_EXTENSIONS = frozenset({*_INLINE_IMAGE_EXTENSIONS, ".avif"})

_TYPE_MISMATCH = (
    "This image's file name and type do not match, so it was not uploaded. "
    "Save it again as PNG or JPEG and try again."
)


_NOT_AN_IMAGE = (
    "Only PNG, JPEG, WebP and GIF images can be added to a description or comment, "
    "so this file was not uploaded. Add it under Links and files instead."
)


def inline_type_error(filename: str, declared_type: str) -> str | None:
    """Why an inline upload's name and declared type are refused, or ``None``.

    Refused when the name has an image extension and the declared type is not
    the inline image type for it (``photo.jpg`` declared ``text/plain`` or
    ``image/png``, or any ``.avif``), since a reader that goes by the extension
    would show it inline unstripped. Also refused when the declared type is not
    an inline image type at all, or is absent (#3310): only those types are
    stripped, so anything else would be stored with its metadata.
    """
    dot = filename.rfind(".")
    ext = filename[dot:].lower() if dot != -1 else ""
    if ext in _IMAGE_EXTENSIONS and _INLINE_IMAGE_EXTENSIONS.get(ext) != declared_type:
        return _TYPE_MISMATCH
    if declared_type not in INLINE_IMAGE_TYPES:
        return _NOT_AN_IMAGE
    return None


# How much parsing one import may spend on its inline images (#3327).
# Counted in parsing steps. A photo takes about one step per 256 bytes of scan
# data (a 5 MB photo about 20,000); a screenshot takes tens to a few hundred.
MAX_IMPORT_CLEANING_UNITS = 2_000_000
_SCAN_BYTES_PER_UNIT = 256


class CleaningWork:
    """Running total of the parsing done on a set of images (#3327).

    Counted in parsing steps, not seconds, so the same files give the same
    result on any machine. Units stay counted when an image is refused.
    """

    def __init__(self) -> None:
        self.units = 0


class InlineImageError(ValueError):
    """The image cannot be accepted as an inline image; the message is user-facing."""


_UNREADABLE = (
    "This image could not be read to remove its location and camera details, "
    "so it was not uploaded. Try saving it again as PNG or JPEG."
)


def _check_pixels(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise InlineImageError(_UNREADABLE)
    if width * height > MAX_INLINE_IMAGE_PIXELS:
        megapixels = width * height / 1_000_000
        raise InlineImageError(
            f"This image is {width} x {height} pixels ({megapixels:.0f} megapixels). "
            "Images shown inline can be at most 40 megapixels; resize it, "
            "or add it under Links and files instead."
        )


# --- JPEG -----------------------------------------------------------------

_JPEG_KEEP_APP = frozenset({0xE0, 0xE2, 0xEE})
# Start-of-frame markers carry the dimensions; C4 (DHT), C8 (JPG) and
# CC (DAC) share the range but are not frames.
_JPEG_SOF = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
_JPEG_STANDALONE = frozenset(range(0xD0, 0xD8)) | {0x01}


# The kept segments below are all needed to decode the image, so one that does
# not match its structure refuses the file rather than being dropped (#3323):
# dropping it would store a broken picture. The APPn segments are optional and
# are dropped instead. Every other marker is left out. Unlike PNG, a table may
# repeat: progressive files redefine tables between scans, so ``_JpegTables``
# keeps each definition that a scan reads. The values in a table are not
# interpreted.


def _jpeg_frame_ok(body: bytes) -> bool:
    """Precision, height, width, component count, then 3 bytes per component."""
    return len(body) >= 6 and 1 <= body[5] <= 4 and len(body) == 6 + 3 * body[5]


def _jpeg_scan_header_ok(body: bytes) -> bool:
    """Component count, 2 bytes per component, then 3 bytes of scan parameters."""
    return bool(body) and 1 <= body[0] <= 4 and len(body) == 4 + 2 * body[0]


# The four parsers below split a table segment into its tables, keyed by slot:
# (marker, table id). ``None`` means the segment does not match its structure. A
# later table for the same slot in one segment replaces the earlier one, as it
# does in a decoder.
_JpegSlots = dict[tuple[int, int], bytes]


def _jpeg_quantization_tables(body: bytes) -> _JpegSlots | None:
    """Whole quantization tables only: an id byte, then 64 one- or two-byte values."""
    tables: _JpegSlots = {}
    i = 0
    while i < len(body):
        precision, table = body[i] >> 4, body[i] & 0x0F
        end = i + 1 + 64 * (precision + 1)
        if precision > 1 or table > 3 or end > len(body):
            return None
        tables[0xDB, table] = body[i:end]
        i = end
    return tables


def _jpeg_huffman_tables(body: bytes) -> _JpegSlots | None:
    """Whole Huffman tables only: an id byte, 16 code counts, then that many values."""
    tables: _JpegSlots = {}
    i = 0
    while i < len(body):
        table_class, table = body[i] >> 4, body[i] & 0x0F
        if table_class > 1 or table > 3 or i + 17 > len(body):
            return None
        values = sum(body[i + 1:i + 17])
        end = i + 17 + values
        if values > 256 or end > len(body):
            return None
        tables[0xC4, body[i]] = body[i:end]
        i = end
    return tables


def _jpeg_arithmetic_tables(body: bytes) -> _JpegSlots | None:
    """Arithmetic conditioning: (table id, value) pairs, each table at most once."""
    ids = body[::2]
    if len(body) % 2 or len(set(ids)) != len(ids) or any(i >> 4 > 1 or i & 0x0F > 3 for i in ids):
        return None
    return {(0xCC, body[i]): body[i:i + 2] for i in range(0, len(body), 2)}


def _jpeg_restart_interval(body: bytes) -> _JpegSlots | None:
    return {(0xDD, 0): body} if len(body) == 2 else None


_JPEG_TABLE_PARSERS = {0xC4: _jpeg_huffman_tables, 0xCC: _jpeg_arithmetic_tables,
                       0xDB: _jpeg_quantization_tables, 0xDD: _jpeg_restart_interval}
_JPEG_PROGRESSIVE = frozenset({0xC2, 0xCA})
_JPEG_ARITHMETIC = frozenset({0xC9, 0xCA})
# Baseline, extended and progressive frames, whose table use is worked out below.
_JPEG_KNOWN_FRAMES = frozenset({0xC0, 0xC1}) | _JPEG_PROGRESSIVE | _JPEG_ARITHMETIC


def _jpeg_slots_read(frame_marker: int, frame: bytes, header: bytes) -> set[tuple[int, int]] | None:
    """The table slots a scan reads, or ``None`` for a frame type not worked out here.

    Leans toward keeping: the quantization tables of every frame component
    count, not only those in this scan, since decoders differ on when they load
    them. A sequential scan reads a DC (class 0) and an AC (class 1) table per
    component; a progressive scan is one or the other, by its first coefficient.
    """
    if frame_marker not in _JPEG_KNOWN_FRAMES:
        return None
    slots = {(0xDD, 0)} | {(0xDB, table) for table in frame[8::3]}
    coding = 0xCC if frame_marker in _JPEG_ARITHMETIC else 0xC4
    progressive, first_coefficient = frame_marker in _JPEG_PROGRESSIVE, header[-3]
    for ids in header[2:-3:2]:
        if not progressive or first_coefficient == 0:
            slots.add((coding, ids >> 4))
        if not progressive or first_coefficient > 0:
            slots.add((coding, 0x10 | ids & 0x0F))
    return slots


class _JpegTables:
    """Drops each table definition that is replaced, or left, before a scan reads it (#3327).

    A scan decodes with the last definition of each slot it reads. That
    definition is always kept, so the decoded image is the same.
    """

    def __init__(self) -> None:
        self._current: dict[tuple[int, int], _JpegSlots] = {}  # slot -> the segment that defines it
        self._read: set[tuple[int, int]] = set()

    def define(self, segment: _JpegSlots) -> None:
        for slot in segment:
            self._drop_unread(slot)
            self._current[slot] = segment
            self._read.discard(slot)

    def scan(self, slots: set[tuple[int, int]] | None) -> None:
        self._read.update(self._current if slots is None else slots & self._current.keys())

    def finish(self) -> None:
        for slot in self._current:
            self._drop_unread(slot)

    def _drop_unread(self, slot: tuple[int, int]) -> None:
        if slot in self._current and slot not in self._read:
            del self._current[slot][slot]


def _jpeg_table_segment(segment: _JpegSlots) -> bytes:
    """The segment for the tables left in it; empty when there are none."""
    if not segment:
        return b""
    marker = next(iter(segment))[0]
    body = b"".join(segment.values())
    return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body


# The first marker that is not part of scan data: 0xFF followed by anything but
# a stuffed 0x00, a restart marker or a fill byte.
_JPEG_SCAN_END = re.compile(rb"\xff[^\x00\xd0-\xd7\xff]")


def _jpeg_scan_end(data: bytes, i: int) -> int:
    """Index of the first marker after the entropy-coded data starting at ``i``.

    Inside scan data a ``0xFF`` is followed by ``0x00`` (a stuffed byte), a
    restart marker or more fill bytes; any other byte ends the scan. A
    progressive JPEG has several scans with tables between them, so the walk
    resumes at that marker rather than copying the rest of the file, which
    would keep anything appended after the end of the image.
    """
    end = _JPEG_SCAN_END.search(data, i)
    if end is None:
        raise InlineImageError(_UNREADABLE)
    return end.start()


def _jpeg_app_ok(marker: int, body: bytes) -> bool:
    """Whether a JFIF APP0 or Adobe APP14 body has its specified length (#3321).

    JFIF is 14 bytes plus three per thumbnail pixel; Adobe is 12. A segment
    that does not match is dropped: the image can be shown without it.
    """
    if marker == 0xE0:
        return body.startswith(b"JFIF\x00") and len(body) >= 14 and len(body) == 14 + 3 * body[12] * body[13]
    return body.startswith(b"Adobe") and len(body) == 12


def _jpeg_icc_ok(bodies: list[bytes]) -> bool:
    """Whether the ICC APP2 segments hold exactly one complete profile (#3321).

    Each body is the identifier, a sequence number, the segment count and a
    slice of the profile. The profile starts with its own size.
    """
    total = len(bodies)
    if not 1 <= total <= 255 or any(len(b) < 14 or b[13] != total for b in bodies):
        return False
    ordered = sorted(bodies, key=lambda b: b[12])
    if [b[12] for b in ordered] != list(range(1, total + 1)):
        return False
    return _iccp_length_ok(b"".join(b[14:] for b in ordered))


def _strip_jpeg(data: bytes, work: CleaningWork) -> tuple[bytes, int, int]:
    if data[:2] != b"\xff\xd8":
        raise InlineImageError(_UNREADABLE)
    out: list[bytes | _JpegSlots] = [b"\xff\xd8"]  # Table segments stay split until the end.
    i = 2
    size: tuple[int, int] | None = None
    scanned = False
    segments = 0
    seen_app: set[int] = set()
    icc_at: list[int] = []  # Their places in ``out``.
    icc_bodies: list[bytes] = []
    tables = _JpegTables()
    frame_marker, frame = 0, b""
    n = len(data)
    while i < n:
        segments += 1
        work.units += 1
        if segments > _MAX_SEGMENTS:
            raise InlineImageError(_UNREADABLE)
        if data[i] != 0xFF:
            raise InlineImageError(_UNREADABLE)
        # Any number of 0xFF fill bytes may precede a marker.
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker in _JPEG_STANDALONE:
            continue  # Restart markers belong inside scan data, which is copied whole.
        if marker == 0xD9:  # End of image: anything after it is dropped (#3268).
            if not scanned:
                break  # EOI before any scan: no image data.
            out.append(b"\xff\xd9")
            if icc_bodies and not _jpeg_icc_ok(icc_bodies):
                for at in icc_at:
                    out[at] = b""
            tables.finish()
            stripped = b"".join(_jpeg_table_segment(p) if isinstance(p, dict) else p for p in out)
            return stripped, size[0], size[1]
        if i + 2 > n:
            raise InlineImageError(_UNREADABLE)
        (length,) = struct.unpack(">H", data[i:i + 2])
        if length < 2 or i + length > n:
            raise InlineImageError(_UNREADABLE)
        segment = data[i - 2:i + length]
        body = data[i + 2:i + length]
        i += length
        if marker in _JPEG_SOF:
            # A decoder accepts one frame; a second could also shrink the size the cap reads (#3268).
            if size is not None or not _jpeg_frame_ok(body):
                raise InlineImageError(_UNREADABLE)
            height, width = struct.unpack(">HH", body[1:5])
            size = (width, height)
            frame_marker, frame = marker, body
            out.append(segment)
            continue
        if marker in _JPEG_TABLE_PARSERS:
            work.units += len(body) // 64  # Count tables, not only segments.
            defined = _JPEG_TABLE_PARSERS[marker](body)
            if defined is None:
                raise InlineImageError(_UNREADABLE)
            tables.define(defined)
            out.append(defined)
            continue
        if marker == 0xDA:  # Start of scan: entropy-coded data up to the next marker.
            if size is None or not _jpeg_scan_header_ok(body):
                raise InlineImageError(_UNREADABLE)
            work.units += 1  # Working out its tables takes as long again.
            tables.scan(_jpeg_slots_read(frame_marker, frame, body))
            start = i
            i = _jpeg_scan_end(data, i)
            work.units += (i - start) // _SCAN_BYTES_PER_UNIT  # Long scan runs use up the budget too.
            out += (segment, data[start:i])
            scanned = True
            continue
        if marker not in _JPEG_KEEP_APP:
            continue  # Allow-list (#3323): COM, other APPn, JPGn, reserved and unknown markers.
        # APP2 is kept only for an ICC color profile; FlashPix and MPF (which can
        # carry a second image with its own EXIF) are dropped. The profile is
        # checked as a whole at the end of the image, across its segments.
        if marker == 0xE2:
            if not body.startswith(b"ICC_PROFILE\x00"):
                continue
            icc_at.append(len(out))
            icc_bodies.append(body)
        # APP0 only as JFIF: a JFXX extension can embed a thumbnail with its own EXIF.
        elif marker in (0xE0, 0xEE):
            if marker in seen_app or not _jpeg_app_ok(marker, body):
                continue
            seen_app.add(marker)
            if marker == 0xE0:
                # The thumbnail is a second copy of the picture that need not
                # match it (an earlier crop), so only the header is kept.
                segment = b"\xff\xe0\x00\x10" + body[:12] + b"\x00\x00"
        out.append(segment)
    raise InlineImageError(_UNREADABLE)


# --- PNG ------------------------------------------------------------------

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# Allow-list (#3296): only chunks needed to render survive; everything else,
# including unknown and private chunks, is dropped. The animation chunks
# (acTL, fcTL, fdAT), bKGD and cICP are rendering data too, so an APNG or a
# wide-gamut PNG is not flattened.
_PNG_KEEP = frozenset({b"IHDR", b"PLTE", b"IDAT", b"IEND", b"tRNS", b"gAMA", b"cHRM",
                       b"sRGB", b"iCCP", b"pHYs", b"sBIT", b"bKGD", b"cICP",
                       b"acTL", b"fcTL", b"fdAT"})
# A real image has a few dozen chunks; tens of thousands of empty ones only make
# the walk slow (#3268).
_PNG_MAX_CHUNKS = 10_000
# The same bound for JPEG segments and WebP chunks: a file of tiny segments
# would otherwise cost millions of loop turns per upload (perf-check on #3268).
_MAX_SEGMENTS = _PNG_MAX_CHUNKS

# Specified body lengths of the kept chunks (#3311). A kept chunk of any other
# length could carry arbitrary bytes. A wrong length refuses the file for a
# chunk the image cannot be shown without, and drops the chunk otherwise.
_PNG_REQUIRED_LENGTHS = {b"IHDR": 13, b"IEND": 0, b"acTL": 8, b"fcTL": 26}
_PNG_OPTIONAL_LENGTHS = {b"gAMA": 4, b"cHRM": 32, b"sRGB": 1, b"pHYs": 9, b"cICP": 4}
# These three depend on the IHDR color type (0, 2, 3, 4 or 6).
_PNG_SBIT_LENGTHS = {0: 1, 2: 3, 3: 3, 4: 2, 6: 4}
_PNG_BKGD_LENGTHS = {0: 2, 2: 6, 3: 1, 4: 2, 6: 6}
_PNG_TRNS_LENGTHS = {0: 2, 2: 6}  # color type 3 has one byte per palette entry
# A generous ceiling for an unpacked color profile (printer profiles run to a
# few MB), so a small iCCP chunk cannot unpack without limit.
_MAX_ICC_PROFILE_BYTES = 8 * 1024 * 1024


# Unpacking this much of a profile takes about as long as one parsing step.
_PROFILE_BYTES_PER_UNIT = 2048


def _png_iccp_ok(body: bytes, work: CleaningWork) -> bool:
    """Whether iCCP is a name, then one zlib stream holding exactly one profile (#3311)."""
    name_end = body.find(b"\x00", 0, 80)
    if name_end < 1 or body[name_end + 1:name_end + 2] != b"\x00":  # 0 = zlib
        return False
    stream = zlib.decompressobj()
    try:
        profile = stream.decompress(body[name_end + 2:], _MAX_ICC_PROFILE_BYTES)
    except zlib.error:
        # How much was unpacked is not known here, so count the most it can be.
        work.units += _MAX_ICC_PROFILE_BYTES // _PROFILE_BYTES_PER_UNIT
        return False
    work.units += len(profile) // _PROFILE_BYTES_PER_UNIT
    return stream.eof and not stream.unused_data and _iccp_length_ok(profile)


# Only the animation chunks repeat per frame; a second copy of anything else
# is dropped, or valid-length copies could carry data between them.
_PNG_REPEATABLE = frozenset({b"IDAT", b"fcTL", b"fdAT"})


def _png_length_ok(ctype: bytes, length: int, color_type: int, palette_entries: int) -> bool:
    if ctype in _PNG_OPTIONAL_LENGTHS:
        return length == _PNG_OPTIONAL_LENGTHS[ctype]
    if ctype == b"sBIT":
        return length == _PNG_SBIT_LENGTHS.get(color_type)
    if ctype == b"bKGD":
        return length == _PNG_BKGD_LENGTHS.get(color_type)
    if ctype == b"tRNS":
        if color_type == 3:
            return 1 <= length <= palette_entries
        return length == _PNG_TRNS_LENGTHS.get(color_type)
    return True  # IDAT and fdAT have no specified length; iCCP is checked by content


def _strip_png(data: bytes, work: CleaningWork) -> tuple[bytes, int, int]:
    if not data.startswith(_PNG_SIGNATURE):
        raise InlineImageError(_UNREADABLE)
    out = bytearray(_PNG_SIGNATURE)
    i = len(_PNG_SIGNATURE)
    size: tuple[int, int] | None = None
    n = len(data)
    chunks = 0
    color_type = -1
    palette_entries = 0
    seen: set[bytes] = set()
    while i + 8 <= n:
        chunks += 1
        work.units += 1
        if chunks > _PNG_MAX_CHUNKS:
            raise InlineImageError(_UNREADABLE)
        (length,) = struct.unpack(">I", data[i:i + 4])
        ctype = data[i + 4:i + 8]
        end = i + 12 + length
        if end > n:
            raise InlineImageError(_UNREADABLE)
        if ctype in _PNG_REQUIRED_LENGTHS and length != _PNG_REQUIRED_LENGTHS[ctype]:
            raise InlineImageError(_UNREADABLE)
        if size is None:
            if ctype != b"IHDR":
                raise InlineImageError(_UNREADABLE)
            size = struct.unpack(">II", data[i + 8:i + 16])
            color_type = data[i + 17]
        elif ctype == b"IHDR":
            raise InlineImageError(_UNREADABLE)
        if ctype == b"PLTE":
            if length % 3 or not 3 <= length <= 768 or ctype in seen:
                raise InlineImageError(_UNREADABLE)
            palette_entries = length // 3
        # A palette is not allowed in a grayscale image (color types 0 and 4).
        keep = (ctype in _PNG_KEEP and (ctype in _PNG_REPEATABLE or ctype not in seen)
                and not (ctype == b"PLTE" and color_type in (0, 4))
                and _png_length_ok(ctype, length, color_type, palette_entries))
        if ctype == b"iCCP":
            keep = keep and _png_iccp_ok(data[i + 8:i + 8 + length], work)
            # Only the first is tried, pass or fail: each try can unpack up to
            # _MAX_ICC_PROFILE_BYTES, so many bad copies would cost seconds of CPU.
            seen.add(ctype)
        elif ctype in (b"fcTL", b"fdAT"):
            keep = keep and b"acTL" in seen  # without it no decoder reads them
        if keep:
            out += data[i:end]
            seen.add(ctype)
        i = end
        if ctype == b"IEND":
            return bytes(out), size[0], size[1]
    raise InlineImageError(_UNREADABLE)


# --- WebP -----------------------------------------------------------------

# Allow-list (#3296); EXIF, XMP and unknown chunks are dropped.
_WEBP_KEEP = frozenset({b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"})
_VP8X_EXIF_FLAG = 0x08
_VP8X_XMP_FLAG = 0x04
_VP8X_ICC_FLAG = 0x20
_VP8X_ANIM_FLAG = 0x02
# VP8X and ANIM have fixed lengths (#3311).
_WEBP_REQUIRED_LENGTHS = {b"VP8X": 10, b"ANIM": 6}
# Compressed alpha is a VP8L stream, so its exact length is not known without
# decoding it. It is bounded by the raw plane plus room for the stream's own
# tables, which only a tiny image needs.
_ALPH_COMPRESSED_SLACK = 1024


def _alph_length_ok(body: bytes, size: tuple[int, int] | None) -> bool:
    """Whether an ALPH chunk's length fits the frame it belongs to (#3311)."""
    if not body or size is None:
        return False
    raw = 1 + size[0] * size[1]  # one header byte, then one byte per pixel
    compression = body[0] & 0x03
    if compression == 0:
        return len(body) == raw
    return compression == 1 and len(body) <= raw + _ALPH_COMPRESSED_SLACK


def _iccp_length_ok(body: bytes) -> bool:
    """An ICC profile starts with its own size, after a 128-byte header."""
    return len(body) >= 128 and int.from_bytes(body[:4], "big") == len(body)


def _webp_size(fourcc: bytes, body: bytes) -> tuple[int, int] | None:
    if fourcc == b"VP8X" and len(body) >= 10:
        width = int.from_bytes(body[4:7], "little") + 1
        height = int.from_bytes(body[7:10], "little") + 1
        return width, height
    if fourcc == b"VP8 " and len(body) >= 10 and body[3:6] == b"\x9d\x01\x2a":
        width, height = struct.unpack("<HH", body[6:10])
        return width & 0x3FFF, height & 0x3FFF
    if fourcc == b"VP8L" and len(body) >= 5 and body[0] == 0x2F:
        bits = int.from_bytes(body[1:5], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    return None


_ANMF_KEEP = frozenset({b"ALPH", b"VP8 ", b"VP8L"})


def _webp_anmf(body: bytes, work: CleaningWork) -> tuple[bytes, int]:
    """Rebuild an ANMF chunk keeping its frame header, one image and its alpha.

    Also returns how many sub-chunks were dropped, which the caller counts
    against the file's chunk cap.
    """
    if len(body) < 16:
        raise InlineImageError(_UNREADABLE)
    inner = bytearray(body[:16])
    frame = (int.from_bytes(body[6:9], "little") + 1, int.from_bytes(body[9:12], "little") + 1)
    has_alpha = has_frame = False
    dropped = 0
    j = 16
    while j + 8 <= len(body):
        work.units += 1
        (ln,) = struct.unpack("<I", body[j + 4:j + 8])
        if j + 8 + ln > len(body):
            raise InlineImageError(_UNREADABLE)
        fourcc = body[j:j + 4]
        keep = fourcc in _ANMF_KEEP
        if fourcc == b"ALPH":
            # Alpha belongs to the lossy image that follows it.
            after = j + 8 + ln + (ln & 1)
            keep = (not has_alpha and not has_frame and body[after:after + 4] == b"VP8 "
                    and _alph_length_ok(body[j + 8:j + 8 + ln], frame))
            has_alpha = has_alpha or keep
        elif keep:
            keep = not has_frame
            has_frame = True
        dropped += not keep
        if dropped > _MAX_SEGMENTS:
            raise InlineImageError(_UNREADABLE)
        if keep:
            inner += body[j:j + 8 + ln] + (b"\x00" if ln & 1 else b"")
        j += 8 + ln + (ln & 1)
    chunk = b"ANMF" + struct.pack("<I", len(inner)) + bytes(inner) + (b"\x00" if len(inner) & 1 else b"")
    return chunk, dropped


def _strip_webp(data: bytes, work: CleaningWork) -> tuple[bytes, int, int]:
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise InlineImageError(_UNREADABLE)
    (riff_size,) = struct.unpack("<I", data[4:8])
    # A file shorter than its RIFF header says is truncated; trailing bytes
    # past the RIFF size are not part of the image and are left out.
    if len(data) < 8 + riff_size:
        raise InlineImageError(_UNREADABLE)
    n = 8 + riff_size
    chunks = bytearray()
    has_image = False
    size: tuple[int, int] | None = None
    i = 12
    walked = 0
    seen: set[bytes] = set()
    vp8x_at: int | None = None
    animated = False
    while i + 8 <= n:
        walked += 1
        work.units += 1
        if walked > _MAX_SEGMENTS:
            raise InlineImageError(_UNREADABLE)
        fourcc = data[i:i + 4]
        (length,) = struct.unpack("<I", data[i + 4:i + 8])
        end = i + 8 + length + (length & 1)
        if i + 8 + length > n:
            raise InlineImageError(_UNREADABLE)
        body = data[i + 8:i + 8 + length]
        if size is None:
            size = _webp_size(fourcc, body)
        if fourcc in _WEBP_REQUIRED_LENGTHS and length != _WEBP_REQUIRED_LENGTHS[fourcc]:
            raise InlineImageError(_UNREADABLE)
        keep = fourcc in _WEBP_KEEP
        if fourcc in (b"VP8X", b"ANIM", b"ALPH", b"ICCP") and fourcc in seen:
            keep = False  # one of each; a second copy could carry data
        elif fourcc == b"VP8X":
            keep = not chunks  # it must lead the file
        elif fourcc in (b"ANIM", b"ANMF"):
            keep = animated  # a still image ignores them, whatever they hold
        elif fourcc in (b"VP8 ", b"VP8L"):
            # A still image has one bitstream; an animation keeps them in its frames.
            keep = not animated and not has_image
        elif fourcc == b"ALPH":
            keep = (not animated and not has_image and data[end:end + 4] == b"VP8 "
                    and _alph_length_ok(body, size))
        elif fourcc == b"ICCP":
            keep = _iccp_length_ok(body)
        if keep:
            seen.add(fourcc)
            has_image = has_image or fourcc in (b"VP8 ", b"VP8L", b"ANMF")
            if fourcc == b"ANMF":
                frame_chunk, dropped = _webp_anmf(body, work)
                chunks += frame_chunk
                walked += dropped
                if walked > _MAX_SEGMENTS:  # the last frame has no next loop turn to check it
                    raise InlineImageError(_UNREADABLE)
            else:
                if fourcc == b"VP8X":
                    vp8x_at = len(chunks)
                    animated = bool(body[0] & _VP8X_ANIM_FLAG)
                    flags = body[0] & ~(_VP8X_EXIF_FLAG | _VP8X_XMP_FLAG) & 0xFF
                    chunks += data[i:i + 8] + bytes((flags,)) + body[1:]
                else:
                    chunks += data[i:i + 8 + length]
                if length & 1:
                    chunks += b"\x00"  # RIFF pads odd-length chunks; keep the pad even if the file omitted it
        i = end
    if size is None or not has_image or i < n:
        raise InlineImageError(_UNREADABLE)
    if vp8x_at is not None and b"ICCP" not in seen:
        chunks[vp8x_at + 8] &= ~_VP8X_ICC_FLAG & 0xFF
    out = b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WEBP" + bytes(chunks)
    return out, size[0], size[1]


# --- GIF ------------------------------------------------------------------

# Extension application identifiers kept because they control looping.
_GIF_KEEP_APPS = frozenset({b"NETSCAPE2.0", b"ANIMEXTS1.0"})


# A sub-block is one length byte to read, much less than a whole block.
_GIF_SUB_BLOCKS_PER_UNIT = 16


def _gif_sub_blocks(data: bytes, i: int, work: CleaningWork) -> int:
    """Return the index just past the sub-block chain starting at ``i``."""
    n = len(data)
    count = 0
    length = -1
    while length != 0 and i < n:
        count += 1
        length = data[i]
        i += 1 + length
    work.units += count // _GIF_SUB_BLOCKS_PER_UNIT
    if length != 0:  # The data ended before the chain did.
        raise InlineImageError(_UNREADABLE)
    return i


def _gif_size(data: bytes, work: CleaningWork) -> tuple[bytes, int, int]:
    """Rewrite a GIF without comment or application extensions (#3296)."""
    if len(data) < 13 or data[:6] not in (b"GIF87a", b"GIF89a"):
        raise InlineImageError(_UNREADABLE)
    width, height = struct.unpack("<HH", data[6:10])
    n = len(data)
    i = 13
    if data[10] & 0x80:
        i += 3 * (2 << (data[10] & 7))
    if i > n:
        raise InlineImageError(_UNREADABLE)
    out = bytearray(data[:i])
    blocks = 0
    while i < n:
        blocks += 1
        work.units += 1
        if blocks > _MAX_SEGMENTS:
            raise InlineImageError(_UNREADABLE)
        introducer = data[i]
        if introducer == 0x3B:
            out.append(0x3B)
            return bytes(out), width, height
        if introducer == 0x21:
            if i + 2 > n:
                raise InlineImageError(_UNREADABLE)
            label = data[i + 1]
            if label == 0xFF:
                if i + 3 > n:
                    raise InlineImageError(_UNREADABLE)
                first = data[i + 2]
                ident = data[i + 3:i + 3 + first]
                end = _gif_sub_blocks(data, i + 2, work)
                # A looping extension is exactly one 3-byte sub-block; any other
                # payload could smuggle data under an allowed name.
                body = i + 3 + first
                keep = (len(ident) == first and ident in _GIF_KEEP_APPS
                        and end == body + 5 and data[body] == 3)
            else:
                end = _gif_sub_blocks(data, i + 2, work)
                # Allow-list: a graphic control extension that is exactly one
                # 4-byte sub-block. Plain text (browsers do not render it),
                # comments and unknown labels are dropped.
                keep = label == 0xF9 and data[i + 2] == 4 and end == i + 8
            if keep:
                out += data[i:end]
            i = end
        elif introducer == 0x2C:
            if i + 10 > n:
                raise InlineImageError(_UNREADABLE)
            j = i + 10
            if data[i + 9] & 0x80:
                j += 3 * (2 << (data[i + 9] & 7))
            j += 1  # LZW minimum code size
            if j > n:
                raise InlineImageError(_UNREADABLE)
            end = _gif_sub_blocks(data, j, work)
            out += data[i:end]
            i = end
        else:
            raise InlineImageError(_UNREADABLE)
    raise InlineImageError(_UNREADABLE)


_HANDLERS = {
    "image/jpeg": _strip_jpeg,
    "image/png": _strip_png,
    "image/webp": _strip_webp,
    "image/gif": _gif_size,
}


def sanitize_inline_image(data: bytes, content_type: str, work: CleaningWork | None = None) -> bytes:
    """Return ``data`` with metadata removed, or raise ``InlineImageError``.

    ``content_type`` must already have passed the upload signature check.
    Raises for a type this module does not handle, rather than passing it
    through (absent-input guard, #1075).

    ``work`` adds up the parsing across several images, for a caller that stops
    at a total; this function applies no total itself. A single upload passes
    none: its size limit bounds it.
    """
    handler = _HANDLERS.get((content_type or "").split(";")[0].strip().lower())
    if handler is None:
        raise InlineImageError(_UNREADABLE)
    stripped, width, height = handler(data, CleaningWork() if work is None else work)
    _check_pixels(width, height)
    return stripped

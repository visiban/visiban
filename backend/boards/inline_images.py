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

- JPEG: every APPn segment except APP0 (JFIF), APP2 (ICC color profile) and
  APP14 (Adobe color transform), so APP1 (Exif and XMP) and APP13 (IPTC) go;
  and COM comment segments. Data from the first scan on is copied unchanged.
- PNG: rewritten from an allow-list (#3296). Only the chunks needed to
  render are kept; ``eXIf``, text chunks, ``tIME``, unknown or private chunks
  and any bytes after ``IEND`` go.
- WebP: rewritten from an allow-list (#3296). ``EXIF``, ``XMP `` and unknown
  chunks go, with the matching ``VP8X`` flag bits cleared so the file stays
  valid.
- GIF: rewritten block by block (#3296). Comment and application extensions go,
  except the ``NETSCAPE2.0`` and ``ANIMEXTS1.0`` looping extensions. Anything
  after the trailer goes too. A GIF that cannot be walked to its trailer is refused.
"""
from __future__ import annotations

import struct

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


def inline_type_error(filename: str, declared_type: str) -> str | None:
    """Why an inline upload's name and declared type are refused, or ``None``.

    Refused when the name has an image extension and the declared type is not
    the inline image type for it (``photo.jpg`` declared ``text/plain`` or
    ``image/png``, or any ``.avif``), since a reader that goes by the extension
    would show it inline unstripped. A non-image name keeps its old path: a
    declared image type is stripped, anything else is stored as uploaded.
    """
    dot = filename.rfind(".")
    ext = filename[dot:].lower() if dot != -1 else ""
    if ext in _IMAGE_EXTENSIONS and _INLINE_IMAGE_EXTENSIONS.get(ext) != declared_type:
        return _TYPE_MISMATCH
    return None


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


def _jpeg_scan_end(data: bytes, i: int) -> int:
    """Index of the first marker after the entropy-coded data starting at ``i``.

    Inside scan data a ``0xFF`` is followed by ``0x00`` (a stuffed byte), a
    restart marker or more fill bytes; any other byte ends the scan. A
    progressive JPEG has several scans with tables between them, so the walk
    resumes at that marker rather than copying the rest of the file, which
    would keep anything appended after the end of the image.
    """
    n = len(data)
    while True:
        j = data.find(b"\xff", i)
        if j == -1 or j + 1 >= n:
            raise InlineImageError(_UNREADABLE)
        nxt = data[j + 1]
        if nxt == 0x00 or 0xD0 <= nxt <= 0xD7:
            i = j + 2
            continue
        if nxt == 0xFF:
            i = j + 1
            continue
        return j


def _strip_jpeg(data: bytes) -> tuple[bytes, int, int]:
    if data[:2] != b"\xff\xd8":
        raise InlineImageError(_UNREADABLE)
    out = bytearray(b"\xff\xd8")
    i = 2
    size: tuple[int, int] | None = None
    scanned = False
    segments = 0
    n = len(data)
    while i < n:
        segments += 1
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
            out += bytes((0xFF, marker))
            continue
        if marker == 0xD9:  # End of image: anything after it is dropped (#3268).
            if not scanned:
                break  # EOI before any scan: no image data.
            out += b"\xff\xd9"
            return bytes(out), size[0], size[1]
        if i + 2 > n:
            raise InlineImageError(_UNREADABLE)
        (length,) = struct.unpack(">H", data[i:i + 2])
        if length < 2 or i + length > n:
            raise InlineImageError(_UNREADABLE)
        segment = data[i - 2:i + length]
        body = data[i + 2:i + length]
        i += length
        if marker in _JPEG_SOF:
            if len(body) < 5:
                raise InlineImageError(_UNREADABLE)
            height, width = struct.unpack(">HH", body[1:5])
            # A second frame header must not shrink the size the cap reads (security-review on #3268).
            size = (width, height) if size is None else (max(size[0], width), max(size[1], height))
        if marker == 0xDA:  # Start of scan: entropy-coded data up to the next marker.
            if size is None:
                raise InlineImageError(_UNREADABLE)
            out += segment
            start = i
            i = _jpeg_scan_end(data, i)
            out += data[start:i]
            scanned = True
            continue
        if marker == 0xFE or (0xE0 <= marker <= 0xEF and marker not in _JPEG_KEEP_APP):
            continue
        # APP2 is kept only for an ICC color profile; FlashPix and MPF (which can
        # carry a second image with its own EXIF) are dropped.
        if marker == 0xE2 and not body.startswith(b"ICC_PROFILE\x00"):
            continue
        # APP0 only as JFIF: a JFXX extension can embed a thumbnail with its own EXIF.
        if marker == 0xE0 and not body.startswith(b"JFIF\x00"):
            continue
        out += segment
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


def _strip_png(data: bytes) -> tuple[bytes, int, int]:
    if not data.startswith(_PNG_SIGNATURE):
        raise InlineImageError(_UNREADABLE)
    out = bytearray(_PNG_SIGNATURE)
    i = len(_PNG_SIGNATURE)
    size: tuple[int, int] | None = None
    n = len(data)
    chunks = 0
    while i + 8 <= n:
        chunks += 1
        if chunks > _PNG_MAX_CHUNKS:
            raise InlineImageError(_UNREADABLE)
        (length,) = struct.unpack(">I", data[i:i + 4])
        ctype = data[i + 4:i + 8]
        end = i + 12 + length
        if end > n:
            raise InlineImageError(_UNREADABLE)
        if size is None:
            if ctype != b"IHDR" or length < 8:
                raise InlineImageError(_UNREADABLE)
            size = struct.unpack(">II", data[i + 8:i + 16])
        if ctype in _PNG_KEEP:
            out += data[i:end]
        i = end
        if ctype == b"IEND":
            return bytes(out), size[0], size[1]
    raise InlineImageError(_UNREADABLE)


# --- WebP -----------------------------------------------------------------

# Allow-list (#3296); EXIF, XMP and unknown chunks are dropped.
_WEBP_KEEP = frozenset({b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"})
_VP8X_EXIF_FLAG = 0x08
_VP8X_XMP_FLAG = 0x04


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


def _webp_anmf(body: bytes) -> bytes:
    """Rebuild an ANMF chunk keeping only its frame header and image sub-chunks."""
    if len(body) < 16:
        raise InlineImageError(_UNREADABLE)
    inner = bytearray(body[:16])
    j = 16
    while j + 8 <= len(body):
        (ln,) = struct.unpack("<I", body[j + 4:j + 8])
        if j + 8 + ln > len(body):
            raise InlineImageError(_UNREADABLE)
        if body[j:j + 4] in _ANMF_KEEP:
            inner += body[j:j + 8 + ln] + (b"\x00" if ln & 1 else b"")
        j += 8 + ln + (ln & 1)
    return b"ANMF" + struct.pack("<I", len(inner)) + bytes(inner) + (b"\x00" if len(inner) & 1 else b"")


def _strip_webp(data: bytes) -> tuple[bytes, int, int]:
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
    while i + 8 <= n:
        walked += 1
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
        has_image = has_image or fourcc in (b"VP8 ", b"VP8L", b"ANMF")
        if fourcc == b"VP8X" and len(body) >= 1:
            flags = body[0] & ~(_VP8X_EXIF_FLAG | _VP8X_XMP_FLAG) & 0xFF
            chunks += data[i:i + 8] + bytes((flags,)) + data[i + 9:i + 8 + length]
        elif fourcc == b"ANMF":
            chunks += _webp_anmf(body)
        elif fourcc in _WEBP_KEEP:
            chunks += data[i:i + 8 + length]
        if fourcc in _WEBP_KEEP and fourcc != b"ANMF" and length & 1:
            chunks += b"\x00"  # RIFF pads odd-length chunks; keep the pad even if the file omitted it
        i = end
    if size is None or not has_image or i < n:
        raise InlineImageError(_UNREADABLE)
    out = b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WEBP" + bytes(chunks)
    return out, size[0], size[1]


# --- GIF ------------------------------------------------------------------

# Extension application identifiers kept because they control looping.
_GIF_KEEP_APPS = frozenset({b"NETSCAPE2.0", b"ANIMEXTS1.0"})


def _gif_sub_blocks(data: bytes, i: int) -> int:
    """Return the index just past the sub-block chain starting at ``i``."""
    n = len(data)
    while True:
        if i >= n:
            raise InlineImageError(_UNREADABLE)
        length = data[i]
        i += 1 + length
        if length == 0:
            if i > n:
                raise InlineImageError(_UNREADABLE)
            return i


def _gif_size(data: bytes) -> tuple[bytes, int, int]:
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
                end = _gif_sub_blocks(data, i + 2)
                # A looping extension is exactly one 3-byte sub-block; any other
                # payload could smuggle data under an allowed name.
                body = i + 3 + first
                keep = (len(ident) == first and ident in _GIF_KEEP_APPS
                        and end == body + 5 and data[body] == 3)
            else:
                end = _gif_sub_blocks(data, i + 2)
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
            end = _gif_sub_blocks(data, j)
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


def sanitize_inline_image(data: bytes, content_type: str) -> bytes:
    """Return ``data`` with metadata removed, or raise ``InlineImageError``.

    ``content_type`` must already have passed the upload signature check.
    Raises for a type this module does not handle, rather than passing it
    through (absent-input guard, #1075).
    """
    handler = _HANDLERS.get((content_type or "").split(";")[0].strip().lower())
    if handler is None:
        raise InlineImageError(_UNREADABLE)
    stripped, width, height = handler(data)
    _check_pixels(width, height)
    return stripped

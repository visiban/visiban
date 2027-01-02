"""Board export and import with files: the zip archive format (#2897).

An archive is ``board.json`` (the ordinary JSON export, ``schema_version`` 2),
``manifest.json`` (``format_version`` plus the size and SHA-256 of every file)
and one ``files/<sha256>`` member per distinct file. Nothing else.

The import side follows the 2026-12-06 threat model and the 2026-12-19 owner
rulings on #2887. The rules, and why each exists:

* The archive is never extracted. Only ``board.json``, ``manifest.json`` and
  manifest-listed ``files/<sha256>`` members are read, into private temporary
  buffers; a member name never becomes a storage path. Symlink, encrypted,
  duplicate, directory and unexpected entries refuse the whole archive.
* Every limit is checked while reading, not only from the zip headers, which
  the uploader controls: per-file (``MAX_UPLOAD_SIZE``), total uncompressed
  (1 GiB), compression ratio (100:1 per member) and ``board.json`` (64 MiB).
  The archive size and entry count come from env vars whose hard ceilings
  (256 MiB, 5,000 entries) are in this module, so an env value cannot raise
  them. The directory's size is checked from the end record before the archive
  is opened.
* Every file's SHA-256 is recomputed and must match its member name and the
  manifest. A file row only ever points at bytes this request supplied:
  identical files share one stored copy within one archive, never with
  storage that already exists.
* Everything is validated before any file is written. Written paths are
  recorded before each write and removed in the caller's ``finally`` when the
  import does not commit (no sweeper job).
* At most ``MAX_CONCURRENT_ARCHIVE_IMPORTS`` run at once per instance, and a
  per-user rolling-24-hour byte allowance (``IMPORT_USER_DAILY_BYTES``) bounds
  repeated imports, which a per-board budget cannot.
"""

from __future__ import annotations

import collections
import contextlib
import datetime
import hashlib
import io
import json
import logging
import os
import re
import secrets
import stat
import struct
import tempfile
import threading
import zipfile
from contextlib import contextmanager

from django.conf import settings
from django.core.files import File
from django.core.files.storage import default_storage
from django.db import connection
from django.db.models import Sum
from django.utils import timezone

from ..import_errors import ImportErrorCode

logger = logging.getLogger(__name__)

MiB = 1024 * 1024
GiB = 1024 * MiB

#: Hard ceilings the env vars cannot raise (owner ruling 2026-12-19).
ARCHIVE_MAX_BYTES_CEILING = 256 * MiB
ARCHIVE_MAX_ENTRIES_CEILING = 5000
#: Fixed limits, not configurable.
ARCHIVE_MAX_UNCOMPRESSED_BYTES = 1 * GiB
ARCHIVE_MAX_COMPRESSION_RATIO = 100
ARCHIVE_BOARD_JSON_MAX_BYTES = 64 * MiB
# A central directory entry is 46 bytes plus its name, extra field and comment.
# The longest name an export writes is ``files/<sha256>`` (70 bytes), 116 bytes
# in all; the rest is room for what other zip tools add. At 5,000 entries this
# is 2,000,000 bytes.
ARCHIVE_DIRECTORY_BYTES_PER_ENTRY = 400
# So that a small entry limit still reports an entry count, not a directory size.
ARCHIVE_DIRECTORY_MIN_BYTES = 64 * 1024
# 5,000 entries at about 100 bytes each fit with a wide margin.
ARCHIVE_MANIFEST_MAX_BYTES = 4 * MiB
MAX_CONCURRENT_ARCHIVE_IMPORTS = 2
#: Export with files is capped so every export can be imported again.
EXPORT_FILES_MAX_BYTES = 1 * GiB
#: ``manifest.json`` ``format_version`` this release writes and reads. Stable:
#: a later release may add manifest keys, never remove or rename one.
ARCHIVE_FORMAT_VERSION = 1

BOARD_JSON = "board.json"
MANIFEST_JSON = "manifest.json"
_FILE_MEMBER_RE = re.compile(r"^files/([0-9a-f]{64})$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_CHUNK = 64 * 1024
# What one import's verified files may hold in memory together. They share one
# spool, so an import keeps at most one file open however many members it has;
# past this size the spool is an anonymous temp file.
_SPOOL_MEMORY_TOTAL_BYTES = 32 * MiB
#: JSON, CSV, Trello and group imports running at once, per site. Each holds
#: its whole parsed file until it answers, up to a few hundred MiB at the size
#: limits. Double the archive slots: an ordinary import takes seconds.
MAX_CONCURRENT_DOCUMENT_IMPORTS = 4
#: Of those, how many one account may run, so the others stay open to others.
MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER = 2
# A PostgreSQL advisory-lock namespace of its own (two-int form): the slots
# 0..MAX_CONCURRENT_ARCHIVE_IMPORTS-1 under it are the import slots.
_IMPORT_SLOT_NAMESPACE = 28970
_DAILY_ALLOWANCE_NAMESPACE = 28971
_DOCUMENT_SLOT_NAMESPACE = 28972
# One namespace per per-account slot (28973 and up); the key is the user id.
_USER_SLOT_NAMESPACE = 28973
# SQLite (local development) has no advisory locks: one process, one semaphore.
_LOCAL_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_ARCHIVE_IMPORTS)
_LOCAL_DOCUMENT_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_DOCUMENT_IMPORTS)
_LOCAL_USER_RUNNING: collections.Counter = collections.Counter()
_LOCAL_USER_LOCK = threading.Lock()


class ArchiveRefusal(Exception):
    """An archive import refused before anything was stored."""

    def __init__(self, code: str, detail: str, status: int = 400):
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status = status


def _bounded_setting(name: str, ceiling: int) -> int:
    """The setting, never above ``ceiling``; an absent or non-positive value is the ceiling.

    Read at call time so ``override_settings`` reaches it, and clamped here so
    neither the env nor a settings override can raise a ruled ceiling.
    """
    value = getattr(settings, name, ceiling)
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return ceiling
    return min(value, ceiling)


def archive_max_bytes() -> int:
    return _bounded_setting("IMPORT_ARCHIVE_MAX_BYTES", ARCHIVE_MAX_BYTES_CEILING)


def archive_max_entries() -> int:
    return _bounded_setting("IMPORT_ARCHIVE_MAX_ENTRIES", ARCHIVE_MAX_ENTRIES_CEILING)


def archive_max_directory_bytes() -> int:
    return max(ARCHIVE_DIRECTORY_MIN_BYTES, archive_max_entries() * ARCHIVE_DIRECTORY_BYTES_PER_ENTRY)


def archive_max_file_bytes() -> int:
    # Same per-file cap as an upload: an archive cannot bring a file the
    # attachment endpoint would refuse.
    return int(getattr(settings, "MAX_UPLOAD_SIZE", 10 * MiB))


def export_files_max_bytes() -> int:
    """Largest export with files: never more than an import accepts here."""
    return min(EXPORT_FILES_MAX_BYTES, archive_max_bytes())


def user_daily_bytes() -> int:
    """``IMPORT_USER_DAILY_BYTES``; 0 turns the allowance off."""
    value = getattr(settings, "IMPORT_USER_DAILY_BYTES", GiB)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return GiB  # fail closed to the default, never "off"
    return value


def format_bytes(n: int) -> str:
    if n >= GiB and n % GiB == 0:
        return f"{n // GiB} GiB"
    if n >= MiB:
        return f"{n / MiB:.0f} MiB" if n % MiB == 0 else f"{n / MiB:.1f} MiB"
    return f"{n} bytes"


def _check_directory(upload) -> None:
    """Refuse an archive whose central directory is over the size limit, before it is opened.

    The size checked is the one ``ZipFile`` uses.
    """
    unreadable = ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "The file is not a readable zip archive.")
    try:
        record = zipfile._EndRecData(upload)
    except (zipfile.BadZipFile, OSError, ValueError, EOFError, struct.error):
        raise unreadable from None
    if not record:
        raise unreadable
    size = record[zipfile._ECD_SIZE]
    if size > archive_max_directory_bytes():
        raise ArchiveRefusal(
            ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES,
            f"The archive's list of entries is too large for the limit of {archive_max_entries()} entries.",
        )
    # The directory ends before its end record, inside the file.
    if size + record[zipfile._ECD_OFFSET] > record[zipfile._ECD_LOCATION]:
        raise unreadable


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    return stat.S_ISLNK(info.external_attr >> 16)


class _Slice(io.RawIOBase):
    """Read-only view of ``size`` bytes at ``offset`` in a file other views share."""

    def __init__(self, shared, offset: int, size: int):
        super().__init__()
        self._shared = shared
        self._offset = offset
        self._size = size
        self._pos = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._pos

    def seek(self, pos: int, whence: int = os.SEEK_SET) -> int:
        base = {os.SEEK_SET: 0, os.SEEK_CUR: self._pos, os.SEEK_END: self._size}[whence]
        if base + pos < 0:
            raise ValueError("negative seek position")
        self._pos = base + pos
        return self._pos

    def readinto(self, buffer) -> int:
        length = min(len(buffer), max(self._size - self._pos, 0))
        # Another view may have moved the shared file since the last read.
        self._shared.seek(self._offset + self._pos)
        data = self._shared.read(length)
        buffer[: len(data)] = data
        self._pos += len(data)
        return len(data)


def _storage_refusal(exc: OSError) -> "ArchiveRefusal":
    """The server could not hold the files (disk full, no free file handle)."""
    logger.warning("Archive import could not use temporary storage: %s errno=%s", type(exc).__name__, exc.errno)
    return ArchiveRefusal(
        ImportErrorCode.IMPORT_STORAGE_UNAVAILABLE,
        "The server could not hold the archive's files. Try again later.",
        status=503,
    )


class ImportArchive:
    """One uploaded archive, validated in full before the importer writes anything.

    ``validate()`` reads every member it will use. Afterwards ``board_json``
    holds the board document and ``files`` maps each SHA-256 to the size and
    offset of its verified bytes in one private spooled file. ``written`` collects storage names as
    they are written; ``remove_written()`` deletes them when the import does not
    commit. ``close()`` releases the temporary copies.
    """

    def __init__(self, upload):
        self.upload = upload
        self.board_json: bytes | None = None
        self.files: dict[str, tuple[int, int]] = {}
        self._spool: tempfile.SpooledTemporaryFile | None = None
        self.stored: dict[str, str] = {}
        # SHA-256s added by ``add``: held for this import, not carried by the file.
        self.derived: set[str] = set()
        self.written: list[str] = []
        self._zip = None
        self._total = 0

    # -- validation -------------------------------------------------------

    def validate(self) -> None:
        try:
            self._validate()
        except OSError as exc:
            # Unreadable members are refused where they are read; what is left
            # is the server's own temporary storage.
            raise _storage_refusal(exc) from None

    def _validate(self) -> None:
        limit = archive_max_bytes()
        if self.upload.size > limit:
            raise ArchiveRefusal(
                ImportErrorCode.ARCHIVE_TOO_LARGE, f"The archive is larger than the {format_bytes(limit)} limit.",
            )
        _check_directory(self.upload)
        try:
            self.upload.seek(0)
            self._zip = zipfile.ZipFile(self.upload)
            infos = self._zip.infolist()
        except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, ValueError, EOFError):
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "The file is not a readable zip archive.") from None
        max_entries = archive_max_entries()
        if len(infos) > max_entries:
            raise ArchiveRefusal(
                ImportErrorCode.ARCHIVE_TOO_MANY_ENTRIES,
                f"The archive has {len(infos)} entries; the limit is {max_entries}.",
            )
        members = self._check_entries(infos)
        manifest = self._read_manifest(members.pop(MANIFEST_JSON))
        self.board_json = self._read_member(
            members.pop(BOARD_JSON), ARCHIVE_BOARD_JSON_MAX_BYTES, ImportErrorCode.ARCHIVE_BOARD_JSON_TOO_LARGE,
            "board.json",
        )
        if set(members) != set(manifest):
            unlisted = set(members) - set(manifest)
            if unlisted:
                raise ArchiveRefusal(
                    ImportErrorCode.ARCHIVE_UNSAFE_ENTRY, "The archive has a file that its manifest does not list.",
                )
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "The manifest lists a file the archive does not hold.")
        for sha, info in members.items():
            self._read_file(sha, info, manifest[sha])

    def _check_entries(self, infos) -> dict:
        seen, members = set(), {}
        for info in infos:
            name = info.filename
            if name in seen:
                raise ArchiveRefusal(ImportErrorCode.ARCHIVE_UNSAFE_ENTRY, "The archive has a duplicate entry.")
            seen.add(name)
            if info.flag_bits & 0x1:
                raise ArchiveRefusal(ImportErrorCode.ARCHIVE_UNSAFE_ENTRY, "The archive has an encrypted entry.")
            if _is_symlink(info):
                raise ArchiveRefusal(ImportErrorCode.ARCHIVE_UNSAFE_ENTRY, "The archive has a symbolic link.")
            if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ArchiveRefusal(
                    ImportErrorCode.ARCHIVE_INVALID, "The archive uses a compression method other than deflate.",
                )
            match = _FILE_MEMBER_RE.match(name)
            if name in (BOARD_JSON, MANIFEST_JSON):
                members[name] = info
            elif match:
                members[match.group(1)] = info
            else:
                # Directories, paths elsewhere, anything not in the format.
                raise ArchiveRefusal(
                    ImportErrorCode.ARCHIVE_UNSAFE_ENTRY, "The archive has an entry that is not part of a board export.",
                )
            self._check_ratio(info.file_size, info.compress_size)
        if BOARD_JSON not in members or MANIFEST_JSON not in members:
            raise ArchiveRefusal(
                ImportErrorCode.ARCHIVE_INVALID, "The archive is not a board export: board.json or manifest.json is missing.",
            )
        return members

    @staticmethod
    def _check_ratio(uncompressed: int, compressed: int) -> None:
        if uncompressed > ARCHIVE_MAX_COMPRESSION_RATIO * max(compressed, 1):
            raise ArchiveRefusal(
                ImportErrorCode.ARCHIVE_COMPRESSION_RATIO,
                f"An archive entry is compressed more than {ARCHIVE_MAX_COMPRESSION_RATIO}:1.",
            )

    def _iter_member(self, info, cap: int, cap_code: str, what: str):
        """Yield ``info``'s bytes, counting them against every limit while reading."""
        count = 0
        try:
            with self._zip.open(info) as src:
                while chunk := src.read(_CHUNK):
                    count += len(chunk)
                    self._total += len(chunk)
                    if count > cap:
                        raise ArchiveRefusal(cap_code, f"{what} is larger than the {format_bytes(cap)} limit.")
                    if self._total > ARCHIVE_MAX_UNCOMPRESSED_BYTES:
                        raise ArchiveRefusal(
                            ImportErrorCode.ARCHIVE_UNCOMPRESSED_TOO_LARGE,
                            f"The archive holds more than {format_bytes(ARCHIVE_MAX_UNCOMPRESSED_BYTES)} uncompressed.",
                        )
                    self._check_ratio(count, info.compress_size)
                    yield chunk
        except (zipfile.BadZipFile, OSError, EOFError, ValueError, NotImplementedError, RuntimeError):
            # A CRC mismatch, a truncated member, an unsupported feature.
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, f"{what} in the archive cannot be read.") from None

    def _read_member(self, info, cap: int, cap_code: str, what: str) -> bytes:
        if info.file_size > cap:
            raise ArchiveRefusal(cap_code, f"{what} is larger than the {format_bytes(cap)} limit.")
        return b"".join(self._iter_member(info, cap, cap_code, what))

    def _read_manifest(self, info) -> dict[str, int]:
        raw = self._read_member(info, ARCHIVE_MANIFEST_MAX_BYTES, ImportErrorCode.ARCHIVE_INVALID, "manifest.json")
        try:
            manifest = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError, RecursionError):
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "manifest.json is not valid JSON.") from None
        if not isinstance(manifest, dict):
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "manifest.json must be an object.")
        version = manifest.get("format_version")
        if isinstance(version, bool) or not isinstance(version, int) or version < 1:
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "manifest.json has no valid format_version.")
        if version > ARCHIVE_FORMAT_VERSION:
            raise ArchiveRefusal(
                ImportErrorCode.ARCHIVE_INVALID,
                f"The archive's format_version {version} is newer than this server reads ({ARCHIVE_FORMAT_VERSION}).",
            )
        files = manifest.get("files", [])
        if not isinstance(files, list):
            raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "manifest.json 'files' must be a list.")
        out = {}
        for entry in files:
            sha = entry.get("sha256") if isinstance(entry, dict) else None
            size = entry.get("size") if isinstance(entry, dict) else None
            if (
                not isinstance(sha, str) or not _SHA256_RE.match(sha)
                or isinstance(size, bool) or not isinstance(size, int) or size < 0
            ):
                raise ArchiveRefusal(ImportErrorCode.ARCHIVE_INVALID, "manifest.json has an invalid file entry.")
            if sha in out:
                raise ArchiveRefusal(ImportErrorCode.ARCHIVE_UNSAFE_ENTRY, "manifest.json lists a file twice.")
            out[sha] = size
        return out

    def _read_file(self, sha: str, info, listed_size: int) -> None:
        cap = archive_max_file_bytes()
        code = ImportErrorCode.ARCHIVE_FILE_TOO_LARGE
        if info.file_size > cap or listed_size > cap:
            raise ArchiveRefusal(code, f"A file in the archive is larger than the {format_bytes(cap)} file limit.")
        digest = hashlib.sha256()
        offset = self._end_of_spool()
        size = 0
        for chunk in self._iter_member(info, cap, code, "A file"):
            digest.update(chunk)
            self._spool.write(chunk)
            size += len(chunk)
        if digest.hexdigest() != sha or size != listed_size:
            raise ArchiveRefusal(
                ImportErrorCode.ARCHIVE_CHECKSUM_MISMATCH,
                "A file in the archive does not match its checksum or size in the manifest.",
            )
        self.files[sha] = (size, offset)

    def _end_of_spool(self) -> int:
        """Where the next file goes in the shared spool, which is made on first use."""
        if self._spool is None:
            self._spool = tempfile.SpooledTemporaryFile(max_size=_SPOOL_MEMORY_TOTAL_BYTES)
        return self._spool.seek(0, os.SEEK_END)

    # -- access to verified files -----------------------------------------

    def file_size(self, sha: str) -> int:
        return self.files[sha][0]

    def add(self, data: bytes) -> str:
        """Hold ``data`` as one more file of this import; its SHA-256.

        For bytes the import derived from a verified member (#3320), so they
        are sized, stored once and cleaned up like any other.
        """
        sha = hashlib.sha256(data).hexdigest()
        if sha not in self.files:
            try:
                offset = self._end_of_spool()
                self._spool.write(data)
            except OSError as exc:
                raise _storage_refusal(exc) from None
            self.derived.add(sha)
            self.files[sha] = (len(data), offset)
        return sha

    def _view(self, sha: str) -> _Slice:
        size, offset = self.files[sha]
        return _Slice(self._spool, offset, size)

    def open_file(self, sha: str, content_type: str):
        """A rewound file object of verified bytes, for ``_validate_upload_mime``."""
        wrapped = File(self._view(sha), name=sha)
        wrapped.content_type = content_type
        return wrapped

    def store(self, sha: str) -> str:
        """Write ``sha``'s bytes to storage once; the storage name, under a generated path.

        Never derived from the member name or the file's own name. The name is
        recorded in ``written`` before the write, so a write that fails half
        way is still removed.
        """
        if sha in self.stored:
            return self.stored[sha]
        now = timezone.now()
        name = f"attachments/{now:%Y}/{now:%m}/import-{secrets.token_hex(16)}"
        self.written.append(name)
        spool = self._view(sha)
        if settings.MEDIA_STORAGE == "s3":
            # save() would pick its own key, and a put that stores the object and
            # then fails would leave one that ``written`` does not name (#1466).
            saved = default_storage.write_exact(name, File(spool, name=name))
        else:
            saved = default_storage.save(name, File(spool, name=name))
        if saved != name:
            self.written.append(saved)
        self.stored[sha] = saved
        return saved

    def remove_written(self) -> None:
        """Delete every file this import wrote: called when it did not commit."""
        in_bucket = settings.MEDIA_STORAGE == "s3"
        for name in self.written:
            try:
                if in_bucket:
                    # The failure that brought us here has usually started the
                    # fail-fast period, which would refuse every call below.
                    default_storage.delete(name, fail_fast=False)
                elif default_storage.exists(name):
                    default_storage.delete(name)
            except OSError as exc:
                # Never the path: it is generated, but logs stay path-free (#1817).
                logger.warning("Archive import cleanup could not delete a file: %s", type(exc).__name__)
                if in_bucket:
                    break  # one timeout, not one per file; the orphan purge gets the rest
        self.written.clear()
        self.stored.clear()

    def close(self) -> None:
        self.files.clear()
        if self._spool is not None:
            # Closing flushes buffered bytes, which fails again on a full disk.
            with contextlib.suppress(OSError):
                self._spool.close()
            self._spool = None
        if self._zip is not None:
            self._zip.close()
            self._zip = None


@contextmanager
def _import_slot(namespace: int, count: int, local, kind: str):
    """Hold one of ``count`` instance-wide slots, or refuse with ``import_busy``.

    PostgreSQL session advisory locks, so the limit holds across every worker
    process; released in ``finally``, and by PostgreSQL if the connection dies.
    """
    busy = ArchiveRefusal(
        ImportErrorCode.IMPORT_BUSY,
        f"{count} {kind} are already running on this site. Try again in a minute.",
        status=429,
    )
    if connection.vendor != "postgresql":
        if not local.acquire(blocking=False):
            raise busy
        try:
            yield
        finally:
            local.release()
        return
    held = None
    with connection.cursor() as cursor:
        for slot in range(count):
            cursor.execute("SELECT pg_try_advisory_lock(%s, %s)", [namespace, slot])
            if cursor.fetchone()[0]:
                held = slot
                break
    if held is None:
        raise busy
    try:
        yield
    finally:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_unlock(%s, %s)", [namespace, held])


def archive_import_slot():
    """One of the instance's archive-import (``.zip``) slots."""
    return _import_slot(_IMPORT_SLOT_NAMESPACE, MAX_CONCURRENT_ARCHIVE_IMPORTS, _LOCAL_SLOTS, "archive imports")


@contextmanager
def _user_import_slot(user_id: int):
    """Hold one of the account's own import slots, or refuse with ``import_busy``.

    Released the same way as ``_import_slot``.
    """
    if user_id is None:
        raise ValueError("An import slot needs the account that is importing.")
    count = MAX_CONCURRENT_DOCUMENT_IMPORTS_PER_USER
    busy = ArchiveRefusal(
        ImportErrorCode.IMPORT_BUSY,
        f"You already have {count} file imports running. Try again in a minute.",
        status=429,
    )
    if connection.vendor != "postgresql":
        with _LOCAL_USER_LOCK:
            if _LOCAL_USER_RUNNING[user_id] >= count:
                raise busy
            _LOCAL_USER_RUNNING[user_id] += 1
        try:
            yield
        finally:
            with _LOCAL_USER_LOCK:
                _LOCAL_USER_RUNNING[user_id] -= 1
                if not _LOCAL_USER_RUNNING[user_id]:
                    del _LOCAL_USER_RUNNING[user_id]
        return
    held = None
    with connection.cursor() as cursor:
        for slot in range(count):
            namespace = _USER_SLOT_NAMESPACE + slot
            cursor.execute("SELECT pg_try_advisory_lock(%s, %s)", [namespace, user_id])
            if cursor.fetchone()[0]:
                held = namespace
                break
    if held is None:
        raise busy
    try:
        yield
    finally:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_unlock(%s, %s)", [held, user_id])


@contextmanager
def document_import_slot(user_id: int):
    """One of the slots for every other board or group import, dry runs included.

    Take it before the file is parsed. The account's own slot comes first, so
    an account at its limit never takes a site slot.
    """
    with _user_import_slot(user_id), _import_slot(
        _DOCUMENT_SLOT_NAMESPACE, MAX_CONCURRENT_DOCUMENT_IMPORTS, _LOCAL_DOCUMENT_SLOTS, "file imports",
    ):
        yield


def charge_daily_allowance(user, incoming_bytes: int) -> None:
    """Charge ``incoming_bytes`` to ``user``'s rolling 24-hour import allowance, or refuse.

    Call inside the import's ``transaction.atomic()`` block: the charge row
    rolls back with a failed import, and the advisory lock (PostgreSQL) keeps
    two concurrent imports by one user from both taking the last bytes.
    Fails closed on absent input (#1075).
    """
    from django.db import transaction

    from ..models import ImportByteCharge
    from .storage_budget import _advisory_xact_lock

    if user is None or getattr(user, "pk", None) is None:
        raise ValueError("charge_daily_allowance needs the importing user.")
    if isinstance(incoming_bytes, bool) or not isinstance(incoming_bytes, int) or incoming_bytes < 0:
        raise ValueError("charge_daily_allowance needs the incoming size as a non-negative int.")
    if not transaction.get_connection().in_atomic_block:
        raise transaction.TransactionManagementError("charge_daily_allowance must run inside transaction.atomic().")
    limit = user_daily_bytes()
    if not limit:
        return
    # Two-int advisory form takes int4: fold the user id like storage_budget does for boards.
    _advisory_xact_lock(_DAILY_ALLOWANCE_NAMESPACE, user.pk % (2**31))
    since = timezone.now() - datetime.timedelta(hours=24)
    used = ImportByteCharge.objects.filter(user=user, created_at__gte=since).aggregate(t=Sum("bytes"))["t"] or 0
    if used + incoming_bytes > limit:
        raise ArchiveRefusal(
            ImportErrorCode.IMPORT_DAILY_LIMIT,
            f"This import would take your file imports over the {format_bytes(limit)} allowed in 24 hours. "
            "Try again later, or import without files.",
        )
    if incoming_bytes:
        ImportByteCharge.objects.create(user=user, bytes=incoming_bytes)


class _Sink:
    """A write-only, non-seekable target: ``zipfile`` then writes data descriptors."""

    def __init__(self):
        self._chunks = []

    def write(self, data):
        self._chunks.append(bytes(data))
        return len(data)

    def flush(self):
        pass

    def drain(self) -> bytes:
        out = b"".join(self._chunks)
        self._chunks.clear()
        return out


def iter_board_archive(board_json, files):
    """Yield the bytes of a board archive, streaming each file.

    ``board_json`` is the JSON export as a seekable binary file, read from its
    start a piece at a time (#3357); the caller closes it.
    ``files`` is a list of ``(sha256, size, opener)`` with distinct SHA-256s;
    ``opener()`` returns a binary file object. Files are stored, not deflated:
    they are mostly compressed already, and storing keeps the ratio check on
    import trivially met.
    """
    sink = _Sink()
    stamp = timezone.now().timetuple()[:6]

    def info(name, compress):
        zi = zipfile.ZipInfo(name, date_time=stamp)
        zi.compress_type = compress
        zi.external_attr = (stat.S_IFREG | 0o644) << 16
        return zi

    manifest = {
        "format_version": ARCHIVE_FORMAT_VERSION,
        "files": [{"sha256": sha, "size": size} for sha, size, _ in files],
    }
    with zipfile.ZipFile(sink, "w", allowZip64=True) as zf:
        member = info(BOARD_JSON, zipfile.ZIP_DEFLATED)
        # Known up front, as ``writestr`` sets it: it decides the zip64 form.
        member.file_size = board_json.seek(0, os.SEEK_END)
        board_json.seek(0)
        with zf.open(member, "w") as dst:
            while chunk := board_json.read(_CHUNK):
                dst.write(chunk)
                if data := sink.drain():
                    yield data
        yield sink.drain()
        zf.writestr(info(MANIFEST_JSON, zipfile.ZIP_DEFLATED), json.dumps(manifest, indent=2).encode())
        yield sink.drain()
        for sha, size, opener in files:
            with opener() as src, zf.open(info(f"files/{sha}", zipfile.ZIP_STORED), "w", force_zip64=size > 2**31) as dst:
                while chunk := src.read(_CHUNK):
                    dst.write(chunk)
                    if data := sink.drain():
                        yield data
            yield sink.drain()
    yield sink.drain()

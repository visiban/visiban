"""Stable machine-readable ``code`` values for board-import error bodies (#1903).

Every error body from ``POST /boards/import/``, ``POST /boards/import/trello/``
and ``POST /groups/import/`` (#2972) is ``{"detail": <message>, "code": <code>}``. ``detail`` is prose for a person
and may be reworded in any release; ``code`` is the contract a client branches
on, so a value here is never renamed or removed (add new ones freely).

Errors raised by the framework before or around the importer (authentication,
permission, a missing group, throttling, a parse failure) carry DRF's own
error code for the exception instead: ``not_authenticated``,
``authentication_failed``, ``permission_denied``, ``not_found``, ``throttled``,
``parse_error`` and so on.
"""


class ImportErrorCode:
    """String constants, not an Enum: they go into JSON bodies as-is."""

    #: No ``file`` part in the upload.
    NO_FILE = "no_file"
    #: The upload is over the size limit (400 on the Visiban import, 413 on Trello).
    FILE_TOO_LARGE = "file_too_large"
    #: Neither a .json nor a .csv upload (Visiban import).
    UNSUPPORTED_FORMAT = "unsupported_format"
    #: The file cannot be read as the expected format: not UTF-8, not JSON or CSV,
    #: an empty CSV, or a JSON document that is not an export at all.
    INVALID_FILE = "invalid_file"
    #: The file exceeds a count limit (cards, columns, lists, comments, ...).
    LIMIT_EXCEEDED = "limit_exceeded"
    #: The ``options`` (Visiban) or ``mapping`` (Trello) field is invalid.
    INVALID_OPTIONS = "invalid_options"
    #: The ``name`` field is invalid.
    INVALID_NAME = "invalid_name"
    #: Trello: not exactly one of ``?dry_run=true`` / ``?confirm=true``.
    INVALID_MODE = "invalid_mode"
    #: Trello: the confirmed file is not the one that was previewed (``file_sha256``).
    FILE_MISMATCH = "file_mismatch"
    #: Any other problem with the file's contents (a missing field, a wrong type,
    #: a reference to an undefined column, ...). The fallback for a 400.
    INVALID_IMPORT = "invalid_import"
    # Board archive import, ``.zip`` with files (#2897). One code per ruled
    # limit so a client and the tests can tell them apart.
    #: The archive is over ``IMPORT_ARCHIVE_MAX_BYTES`` (ceiling 256 MiB).
    ARCHIVE_TOO_LARGE = "archive_too_large"
    #: More entries than ``IMPORT_ARCHIVE_MAX_ENTRIES`` (ceiling 5,000).
    ARCHIVE_TOO_MANY_ENTRIES = "archive_too_many_entries"
    #: One file is over ``MAX_UPLOAD_SIZE_BYTES``.
    ARCHIVE_FILE_TOO_LARGE = "archive_file_too_large"
    #: The members add up to more than 1 GiB uncompressed (counted while reading).
    ARCHIVE_UNCOMPRESSED_TOO_LARGE = "archive_uncompressed_too_large"
    #: A member is compressed more than 100:1.
    ARCHIVE_COMPRESSION_RATIO = "archive_compression_ratio"
    #: ``board.json`` is over 64 MiB.
    ARCHIVE_BOARD_JSON_TOO_LARGE = "archive_board_json_too_large"
    #: A symlink, encrypted, duplicate, directory or unlisted entry.
    ARCHIVE_UNSAFE_ENTRY = "archive_unsafe_entry"
    #: A file's bytes do not match its SHA-256 name or its manifest size.
    ARCHIVE_CHECKSUM_MISMATCH = "archive_checksum_mismatch"
    #: Not a readable zip, or not a board archive (manifest or board.json missing or invalid).
    ARCHIVE_INVALID = "archive_invalid"
    #: A file the attachment upload would refuse (type, content, per-card quota).
    ARCHIVE_FILE_REFUSED = "archive_file_refused"
    #: The instance already runs its maximum of concurrent archive imports (429).
    IMPORT_BUSY = "import_busy"
    #: The server could not hold an archive's files: disk full or no free file handle (503).
    IMPORT_STORAGE_UNAVAILABLE = "import_storage_unavailable"
    #: The importer's rolling 24-hour ``IMPORT_USER_DAILY_BYTES`` allowance is used up.
    IMPORT_DAILY_LIMIT = "import_daily_limit"
    #: The archive's files would take the board past ``ATTACHMENT_MAX_BYTES_PER_BOARD``
    #: (the same code as the attachment upload, ``services/storage_budget.py``).
    BOARD_STORAGE_QUOTA_EXCEEDED = "board_storage_quota_exceeded"
    #: The archive's files would take the site past ``ATTACHMENT_MAX_BYTES_PER_INSTANCE``.
    INSTANCE_STORAGE_QUOTA_EXCEEDED = "instance_storage_quota_exceeded"

    # Group bundles (#2972).
    #: The single-board import was given a group export.
    GROUP_BUNDLE = "group_bundle"
    #: ``POST /groups/import/`` was given a file that is not a group export.
    NOT_A_BUNDLE = "not_a_bundle"
    #: The group export's ``bundle_version`` is one this server does not read.
    UNSUPPORTED_BUNDLE_VERSION = "unsupported_bundle_version"

    ALL = (
        NO_FILE, FILE_TOO_LARGE, UNSUPPORTED_FORMAT, INVALID_FILE, LIMIT_EXCEEDED,
        INVALID_OPTIONS, INVALID_NAME, INVALID_MODE, FILE_MISMATCH, INVALID_IMPORT,
        ARCHIVE_TOO_LARGE, ARCHIVE_TOO_MANY_ENTRIES, ARCHIVE_FILE_TOO_LARGE, ARCHIVE_UNCOMPRESSED_TOO_LARGE,
        ARCHIVE_COMPRESSION_RATIO, ARCHIVE_BOARD_JSON_TOO_LARGE, ARCHIVE_UNSAFE_ENTRY, ARCHIVE_CHECKSUM_MISMATCH,
        ARCHIVE_INVALID, ARCHIVE_FILE_REFUSED, IMPORT_BUSY, IMPORT_DAILY_LIMIT,
        IMPORT_STORAGE_UNAVAILABLE,
        BOARD_STORAGE_QUOTA_EXCEEDED, INSTANCE_STORAGE_QUOTA_EXCEEDED,
        GROUP_BUNDLE, NOT_A_BUNDLE, UNSUPPORTED_BUNDLE_VERSION,
    )


def fallback_code(detail, status_code: int) -> str:
    """The ``code`` for an import error body that did not name one.

    A DRF exception's ``detail`` is an ``ErrorDetail`` carrying the
    exception's own code (``not_found``, ``throttled``, ...), so that wins.
    A plain-string 400 is a contents problem, a 413 is the size cap. Never
    returns an empty value: a body with no input to read still gets a code.

    A 400 keeps a closed vocabulary: an ``ErrorDetail`` code is used there
    only when it is one of ours or ``parse_error`` (a malformed multipart
    body), so a serializer's internal code (``invalid``, ``max_length``)
    can never leak in as a contract value.
    """
    code = getattr(detail, "code", None)
    if isinstance(code, str) and code:
        if status_code != 400 or code in ImportErrorCode.ALL or code == "parse_error":
            return code
    if status_code == 413:
        return ImportErrorCode.FILE_TOO_LARGE
    if status_code == 400:
        return ImportErrorCode.INVALID_IMPORT
    return "error"

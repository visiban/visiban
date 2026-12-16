"""The byte limit on a native (Visiban JSON or CSV) board import (#3166).

One function, read by the import endpoint that enforces the limit and by
``/auth/site-config/``, which tells the import dialog what to check before it
uploads. Both read it at call time, so ``override_settings`` on either input
reaches both, and the dialog can never be told a different number than the
server enforces.

WHY THE LARGER OF THE TWO SETTINGS. Before 1.3 a native import was capped by
``MAX_UPLOAD_SIZE`` (``MAX_UPLOAD_SIZE_BYTES``, the attachment limit, 10 MB by
default), while a Trello import had its own ``VISIBAN_IMPORT_MAX_SIZE``
(``IMPORT_MAX_SIZE_BYTES``, 25 MB). Since #3164 a native import may hold 5,000
cards, and a board with typical history fills 10 MB at about 2,000 cards, so the
attachment limit refused a large board's own export (with typical history the
50,000-row import cap now binds first, at about 2,850 cards). A native import now follows
the import limit too, but never drops below the attachment limit: an install
that raised ``MAX_UPLOAD_SIZE_BYTES`` so its large exports would import keeps
accepting them, and no install accepts a smaller native import than before.
The transport limits already cover the result: the bundled nginx allows 35 MB,
and Helm sizes its body limits from the larger of the same two values.
"""

from django.conf import settings

_DEFAULT_UPLOAD_BYTES = 10 * 1024 * 1024
_DEFAULT_IMPORT_BYTES = 25 * 1024 * 1024


def native_import_max_bytes() -> int:
    """Largest native board import file, in bytes: the larger of the two limits."""
    return max(
        getattr(settings, "MAX_UPLOAD_SIZE", _DEFAULT_UPLOAD_BYTES),
        getattr(settings, "VISIBAN_IMPORT_MAX_SIZE", _DEFAULT_IMPORT_BYTES),
    )

"""Per-board and instance-wide byte budgets for stored card files (#2418).

The per-card quotas (#2007: ``ATTACHMENT_MAX_PER_CARD``,
``ATTACHMENT_MAX_BYTES_PER_CARD``) bound one card, so a member with write
access, or a leaked token, could still fill the media volume by spreading
files over many cards. ``ATTACHMENT_MAX_BYTES_PER_BOARD`` bounds the file
bytes stored on one board and ``ATTACHMENT_MAX_BYTES_PER_INSTANCE`` the file
bytes stored on the whole site. Both default to ``0`` (no limit), so an
existing install keeps working until an operator sets them.

Only stored file bytes count. Text content (comments, descriptions,
checklist items) is bounded per row by its serializer's ``max_length`` and per
card by the count caps (#2376). At the defaults that is up to 1000 comments of
10,000 characters (about 10 MB of ASCII, up to about 40 MB of UTF-8) plus a
50,000-character description, while one card's files may reach a GiB; files
dominate and are what fills a volume.

Every writer that stores a file a user supplied calls
``storage_budget_refusal`` before the insert and inside the transaction that
does it: today the card attachment upload, and next the paste/drop, rich
comment and import-with-files writers. A refusal carries a stable ``code``
the caller returns as a ``400`` (REST) or reports in its own error shape
(import, MCP); nothing is stored.

Race safety: the usage is read under a PostgreSQL transaction-scoped advisory
lock, one per board and one for the instance, held until the caller's
transaction ends. Two uploads to different cards of one board (which the card
row lock does not serialize) therefore count one after the other, so two
cannot both take the last bytes. Lock order is card row (taken by the
caller) -> board budget lock -> instance budget lock; nothing else takes
these locks, so the order has no cycle. With the instance budget on, every
upload on the site waits for the one before it to commit; that cost is only
paid when an operator turns the instance budget on. The import with files
therefore checks last, just before COMMIT and after it has written its files
(#3355, ``board_is_new``), so an import holds the instance lock from its final
check until COMMIT (the new board's health pass, response and ``board.created``
event run in that window), not while it writes its files.
"""

from dataclasses import dataclass

from django.conf import settings
from django.db import connection
from django.db.models import Sum
from django.db.transaction import TransactionManagementError

# Stable ``code`` values of a refusal (#2418). Clients switch on these, so
# they are part of the API contract: never rename them.
BOARD_STORAGE_QUOTA_EXCEEDED = "board_storage_quota_exceeded"
INSTANCE_STORAGE_QUOTA_EXCEEDED = "instance_storage_quota_exceeded"

# Advisory lock keys, two-int form ``(namespace, objid)``. The namespaces are
# distinct from the change feed's (``services.feed.FEED_LOCK_NAMESPACE``) and
# from the migration lock (``migrate_with_lock.MIGRATION_LOCK_KEY``, one-int
# form, a separate key space).
BOARD_BUDGET_LOCK_NAMESPACE = 24180001
INSTANCE_BUDGET_LOCK_NAMESPACE = 24180002
_INSTANCE_OBJID = 0


@dataclass(frozen=True)
class StorageBudgetRefusal:
    """Why a write was refused: a stable ``code`` and a human ``detail``.

    The detail names the limit, never the current usage: a board member may
    not learn how much the rest of the site stores.
    """

    code: str
    detail: str

    def as_body(self):
        """The REST error body: ``{"code", "detail"}``."""
        return {"code": self.code, "detail": self.detail}


def format_bytes(n):
    """Whole MB below 1 GB, else GB to one decimal: for quota error messages."""
    mb = 1024 * 1024
    if n < 1024 * mb:
        return f"{max(n // mb, 1)} MB" if n >= mb else f"{n} bytes"
    return f"{n / (1024 * mb):.1f} GB".replace(".0 GB", " GB")


def _limit(name):
    # No getattr default: a settings module that dropped the name fails
    # loudly instead of silently meaning "no budget".
    return int(getattr(settings, name) or 0)


def _board_lock_key(board_id):
    # Board ids are bigints; the two-int advisory form takes int4 objids, so
    # fold into the signed 32-bit range. Two boards that fold to one key only
    # share a lock (stricter, never looser).
    return BOARD_BUDGET_LOCK_NAMESPACE, ((int(board_id) + 2**31) % 2**32) - 2**31


def _advisory_xact_lock(namespace, objid):
    """Hold ``(namespace, objid)`` until the current transaction ends.

    PostgreSQL only. Other backends (the SQLite test database) have no
    advisory locks; SQLite serializes writers on its own.
    """
    if connection.vendor != "postgresql":
        return
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s, %s)", [namespace, objid])


def _validate(board_id, incoming_bytes):
    """Fail closed on absent or malformed input (#1075): never "no budget"."""
    if board_id is None:
        raise ValueError("storage_budget_refusal needs the board the bytes are stored on.")
    if isinstance(incoming_bytes, bool) or not isinstance(incoming_bytes, int) or incoming_bytes < 0:
        raise ValueError("storage_budget_refusal needs the incoming size as a non-negative int.")
    if not connection.in_atomic_block:
        # An advisory xact lock taken outside a transaction is released at
        # the end of its own statement, so the check would not be race-safe.
        raise TransactionManagementError(
            "storage_budget_refusal must run inside the transaction.atomic() block that stores the bytes."
        )


def storage_budget_refusal(board_id, incoming_bytes, *, board_is_new=False):
    """A ``StorageBudgetRefusal`` when storing ``incoming_bytes`` more on
    ``board_id`` would exceed the per-board or instance-wide budget, else
    ``None`` (#2418).

    Call it inside the ``transaction.atomic()`` block that stores the bytes,
    after any per-card lock and check, and before the insert: the budget locks
    it takes are held until that block commits, so the stored rows are counted
    by the next caller. A budget of 0 is off. Files already over a lowered
    budget are kept; only new bytes are refused. Counts every file on the
    board's cards, archived ones included: they still occupy storage.

    ``board_is_new=True`` is for a writer that created the board in this
    same transaction and has already inserted its file rows (the import with
    files, #3355): those rows are the ``incoming_bytes``, so the board's own
    rows are left out of both sums instead of being counted twice. Caveat
    (#ISSUE): the caller charges deduplicated stored bytes (each SHA once)
    while later checks sum ``CardAttachment.size`` per row, so one file
    attached to many cards is checked as one copy but counts as many
    afterward. Nothing
    else can store on a board that has not committed. This lets that writer
    take the budget locks just before COMMIT, after its file writes, instead
    of holding the instance lock across them.

    Raises ``ValueError`` when ``board_id`` is ``None`` or ``incoming_bytes``
    is not a non-negative int, and ``TransactionManagementError`` outside an
    atomic block, whether or not a budget is set, so a wrong call fails in
    every test run rather than only on an install that set a budget.
    """
    _validate(board_id, incoming_bytes)
    board_max = _limit("ATTACHMENT_MAX_BYTES_PER_BOARD")
    instance_max = _limit("ATTACHMENT_MAX_BYTES_PER_INSTANCE")
    if not board_max and not instance_max:
        return None

    from ..models import CardAttachment

    if board_max:
        _advisory_xact_lock(*_board_lock_key(board_id))
        if board_is_new:
            used = 0
        else:
            used = CardAttachment.objects.filter(card__board_id=board_id).aggregate(t=Sum("size"))["t"] or 0
        if used + incoming_bytes > board_max:
            return StorageBudgetRefusal(
                BOARD_STORAGE_QUOTA_EXCEEDED,
                f"This upload would take the files stored on this board over its {format_bytes(board_max)} "
                "limit. Delete files from this board's cards to make room.",
            )
    if instance_max:
        _advisory_xact_lock(INSTANCE_BUDGET_LOCK_NAMESPACE, _INSTANCE_OBJID)
        others = CardAttachment.objects.all()
        if board_is_new:
            others = others.exclude(card__board_id=board_id)
        used = others.aggregate(t=Sum("size"))["t"] or 0
        if used + incoming_bytes > instance_max:
            return StorageBudgetRefusal(
                INSTANCE_STORAGE_QUOTA_EXCEEDED,
                f"This upload would take the files stored on this site over its {format_bytes(instance_max)} "
                "limit. Ask a site administrator to free space or raise the limit.",
            )
    return None

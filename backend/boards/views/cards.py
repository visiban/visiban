"""CardViewSet — CRUD endpoints for cards on a board, including move, archive, comments, etc."""

import hashlib
import logging
import os
from urllib.parse import urlencode

import django_filters
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from django.db import IntegrityError, connection, transaction
from django.db.models import Count, F, Max, Q, Sum
from rest_framework.generics import get_object_or_404
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from drf_spectacular.utils import (
    extend_schema, extend_schema_view, inline_serializer, OpenApiParameter, OpenApiResponse, OpenApiTypes,
)

from django.conf import settings as django_settings
from accounts.models import User, get_uploads_enabled
from accounts.permissions import TokenHasScope
from accounts.serializers import BoardUserSerializer
from visiban.exceptions import INVALID_QUERY_PARAM, INVALID_QUERY_PARAM_SCHEMA, CodedValidationError
from visiban.request_shape import (
    MAX_OFFSET, OFFSET_QUERY_PARAMETER, parse_offset, query_text, require_json_object,
)
from visiban.permissions import (
    MustNotHavePendingPasswordChange,
    MustNotHavePendingUsernameChange,
)

from ..card_signals import blocked_q, overdue_q, signal_today
from .. import broadcast as _broadcast
from .. import inline_images
from ..services.swimlane_team import default_assignee_id
from ..services import card_extensions, card_links, planned_children
from ..services import cards as card_services
from ..services import storage_budget
from ..services.storage_budget import format_bytes as _format_bytes
from ..services.notifications import (
    card_watcher_ids, create_notifications, notify_checklist_item_assigned, quoted_card_verb,
)
from ..services.entry_requirements import warn_record_items
from ..services.errors import CardNotFound, CardServiceError
from ..services.stage_history import stage_history
from ..rich_text import comment_body_errors
from ..utils import extract_mentions, _get_effective_member_ids, _get_assignable_member_ids
from ..models import (
    BoardMembership, Card, CardActivity, CardAttachment, CardReference,
    CardChecklist, CardComment, CardGateTransition, CardMovement, CardParentLink, CardRelation, Label,
    CustomFieldDefinition, CustomFieldValue, Notification,
)
from ..permissions import GROUP_ANCESTOR_SELECT_RELATED, SITE_ADMIN, get_board_roles
from ..serializers import (
    _PARKED_CUSTOM_FIELD_VALUES, _PARKED_DIMENSION_PLANS,
    BlockCardSerializer, BlockCategorySerializer, BlockUntilSerializer, CardBlockSerializer, DimensionPlanWriteSerializer, UnblockCardSerializer,
    CardSerializer, CardMovementSerializer, CardGateTransitionSerializer, CardCommentSerializer,
    CardActivitySerializer, CardAttachmentSerializer, CardChecklistSerializer,
    CardAttachmentUploadMetaSerializer, CardItemPatchSerializer, CardReferenceSerializer,
    CardRelationCreateSerializer, CardRelationSerializer,
    CardExtensionSectionListSerializer,
    CardExtensionUpdateResultSerializer, CardExtensionUpdateSerializer, CardStageHistorySerializer, CardTimelineEntrySerializer, ChildCandidateSerializer,
    ParentCandidateSerializer,
    CardChildrenReadSerializer, ChildBoardOptionsSerializer,
    CARD_CHILDREN_ROLLUP_CONTEXT_KEY,
    CARD_PARENTS_CONTEXT_KEY,
    _card_queryset,
)
from .card_query import CardQueryRateThrottle
from ._helpers import (
    BoundedIdFilter, get_board_for_user, _can_modify_others_content, _refetched_card_data,
    fetch_page_and_total, validate_full_reorder_order, LINKS_CHANGED_409,
)

logger = logging.getLogger(__name__)

# Broadcast event names — extracted to avoid string duplication.

# Permission error messages — extracted to avoid string duplication.
_PERM_DENIED = "You do not have permission to perform this action."
# Page size of GET .../children/ (#1104). Half the per-parent cap, so a full
# parent is two pages.
CHILDREN_PAGE_SIZE = 50

#: Add child's optional ``due_date`` (#2549): the card serializer's own field
#: shape, so the boundary accepts exactly what a card edit accepts.
_ADD_CHILD_DUE_DATE = serializers.DateField(required=False, allow_null=True)


def _picker_params(request):
    """``(search, board_id)`` for the two link pickers, or the coded 400 (#1104, #2209)."""
    search = query_text(request, "search").strip()
    raw_board = request.query_params.get("board", "")
    if not raw_board.isascii() or not raw_board.isdigit() or len(raw_board) > 18:
        raise serializers.ValidationError({
            "board": ["A valid integer is required."],
            "detail": "board: A valid integer is required.",
            "code": INVALID_QUERY_PARAM,
        })
    if len(search) > card_links.PARENT_CANDIDATE_SEARCH_MAX:
        msg = f"Ensure this field has no more than {card_links.PARENT_CANDIDATE_SEARCH_MAX} characters."
        raise serializers.ValidationError({
            "search": [msg],
            "detail": f"search: {msg}",
            "code": INVALID_QUERY_PARAM,
        })
    return search, int(raw_board)
_VIEWER_DENIED = "Viewers cannot perform this action."


def _record_relation_history(event_type, relation, from_card, to_card, actor):
    """Write one relation history row on each end of ``relation`` (#3137).

    Each row is told from its own card's side: the ``from_card`` of a
    ``blocks`` row "blocks" the other card, the ``to_card`` is "blocked_by" it,
    and a symmetric type reads the same from both ends. ``item_text`` is the
    other card's title now; the value sits in ``to_value`` on an added row and
    in ``from_value`` on a removed one, like the link rows (#2890).
    """
    added = event_type == CardActivity.EventType.RELATION_ADDED
    inverse = (
        relation.relation_type
        if relation.relation_type in CardRelation.SYMMETRIC_TYPES
        else "blocked_by"
    )
    rows = []
    for card, side, other in (
        (from_card, relation.relation_type, to_card),
        (to_card, inverse, from_card),
    ):
        rows.append(CardActivity(
            card=card, event_type=event_type, actor=actor,
            from_value="" if added else side,
            to_value=side if added else "",
            item_text=other.title,
        ))
    CardActivity.objects.bulk_create(rows)


def _annotation_denied(role):
    """403 response when ``role`` may not write card comments or attachments, else ``None``.

    Checked against the allow-list ``card_services.ANNOTATION_ROLES``, not by
    refusing viewers by name, so a role added later is refused until it is
    listed (#1829). A viewer keeps its documented ``_VIEWER_DENIED`` body.
    """
    if role in card_services.ANNOTATION_ROLES:
        return None
    detail = _VIEWER_DENIED if role == BoardMembership.Role.VIEWER else _PERM_DENIED
    return Response({"detail": detail}, status=status.HTTP_403_FORBIDDEN)


class AttachmentUploadThrottle(UserRateThrottle):
    """Per-user ceiling on attachment uploads (#2007), scope ``attachment_upload``.

    Added to the default throttles for ``POST .../attachments/`` only (see
    ``CardViewSet.get_throttles``), so listing attachments, and every other
    card request, is not counted against it. Each upload can write
    ``MAX_UPLOAD_SIZE`` bytes to the shared media volume, which the generic
    ``user`` scope alone let one account do thousands of times an hour.
    """

    scope = "attachment_upload"


class CardLinkWriteThrottle(UserRateThrottle):
    """Per-user ceiling on parent/child link writes (#2383), scope ``card_link_write``.

    Added to the default throttles for the four link writes only (see
    ``CardViewSet.get_throttles``): ``POST``/``DELETE .../parent/``,
    ``POST .../children/`` (Add child, #2208) and
    ``DELETE .../children/{child_id}/``. The children read is not counted.
    Each write records history on two cards and pings two boards, and a
    linked child's later moves change its parent's children read, so link
    churn is amplified beyond one request's cost (threat model, #1104).
    """

    scope = "card_link_write"


def _is_link_write(view, request):
    """True for the card-link writes the ``card_link_write`` scope counts."""
    action = getattr(view, "action", None)
    if action == "parent":
        return request.method in ("POST", "DELETE")
    # Add child (#2208) creates a card AND a link: it counts as a link write.
    if action == "children":
        return request.method == "POST"
    return action == "child_detail" and request.method == "DELETE"


def _with_parents(ctx, rows, user, *, board=None, served_board=None):
    """Opt ``ctx`` into ``Card.parent`` for ``rows``, resolved for ``user`` (#1104).

    Only the reads that name a viewer call this (list, retrieve, archived).
    Write actions do not, so their responses, like every event payload built
    from the same serializer, carry no ``parent``. On a parent-tier ``board``
    it also opts into ``children_rollup`` (#2210), resolved for the same
    viewer; without a board the field is omitted (fails closed, #1075).

    ``served_board`` is the same board for a read that must NOT opt into
    ``children_rollup`` (archived): it only spares ``parents_for_viewer`` the
    child-board query (#2536), and changes no field.
    """
    # Either board is the served board from get_board_for_user() (ancestor
    # chain loaded), so the children's board costs no extra query (#2536).
    hint = board if board is not None else served_board
    from ..services.planned_children import CARD_PLANNED_CONTEXT_KEY

    ctx[CARD_PLANNED_CONTEXT_KEY] = {}
    ctx[CARD_PARENTS_CONTEXT_KEY] = card_links.parents_for_viewer(
        [c.pk for c in rows], user, known_boards=() if hint is None else (hint,),
        # #2371: filled from the same links query, no extra query.
        planned=ctx[CARD_PLANNED_CONTEXT_KEY],
    )
    # #2446: a flag-off board's leftover parents carry a rollup too.
    rollups = card_links.rollups_for_board_cards(board, [c.pk for c in rows], user)
    if rollups is not None:
        ctx[CARD_CHILDREN_ROLLUP_CONTEXT_KEY] = rollups
    return ctx


def _attachment_quota_error(card_id, incoming_size):
    """400 response when one more file of ``incoming_size`` bytes would break a
    per-card quota (#2007), else ``None``.

    Must be called with the card row locked (``lock_card_for_write``): every
    upload to the card takes that lock before this read, so two concurrent
    uploads cannot both see room for the last slot. A quota of 0 is off.
    Existing attachments over a quota (an install that predates it, or an
    operator who lowered it) are left alone; only new uploads are refused.
    """
    max_count = int(getattr(django_settings, "ATTACHMENT_MAX_PER_CARD", 0) or 0)
    max_bytes = int(getattr(django_settings, "ATTACHMENT_MAX_BYTES_PER_CARD", 0) or 0)
    if not max_count and not max_bytes:
        return None
    usage = CardAttachment.objects.filter(card_id=card_id).aggregate(n=Count("pk"), total=Sum("size"))
    count, total = usage["n"], usage["total"] or 0
    if max_count and count >= max_count:
        detail = f"This card already has the maximum of {max_count} attachments. Delete one to upload another."
    elif max_bytes and total + incoming_size > max_bytes:
        detail = (
            f"This upload would take the card's attachments over its {_format_bytes(max_bytes)} limit. "
            "Delete an attachment to make room."
        )
    else:
        return None
    return Response(
        {"code": ATTACHMENT_QUOTA_EXCEEDED, "detail": detail},
        status=status.HTTP_400_BAD_REQUEST,
    )


# Error code of a refused over-quota upload (#2007).
ATTACHMENT_QUOTA_EXCEEDED = "attachment_quota_exceeded"

# Error code of a refused link past REFERENCE_MAX_PER_CARD (#2890).
REFERENCE_QUOTA_EXCEEDED = "reference_quota_exceeded"


def _record_item_activity(card, event_type, title, actor, from_value="", to_value=""):
    """One ``CardActivity`` row for a link or file write (#2890).

    ``item_text`` is the item's title at write time (see the EventType comment
    in models.py for the from/to format of the ``*_changed`` rows).
    """
    CardActivity.objects.create(
        card=card, event_type=event_type, item_text=(title or "")[:500],
        from_value=from_value, to_value=to_value, actor=actor,
    )


def _apply_item_patch(item, data, now):
    """Apply a validated ``CardItemPatchSerializer`` body to a link or file (#2890).

    Returns ``(changes, update_fields)``: ``changes`` is a list of
    ``(part, old, new)`` for the activity rows, empty when nothing changed (a
    PATCH that repeats the stored values writes no history). ``title`` on a
    file stores NULL when it is cleared or equals the file name.
    """
    changes, fields = [], []
    for part in ("title", "description", "url"):
        if part not in data:
            continue
        new = data[part]
        if part == "title" and isinstance(item, CardAttachment):
            new = new.strip() or None
            if new == item.filename:
                new = None
        old = getattr(item, part)
        if (old or "") != (new or ""):
            changes.append((part, old or "", new or ""))
            setattr(item, part, new)
            fields.append(part)
    if "pinned" in data:
        was = item.pinned_at is not None
        if data["pinned"] != was:
            item.pinned_at = now if data["pinned"] else None
            changes.append(("pinned", "yes" if was else "no", "yes" if data["pinned"] else "no"))
            fields.append("pinned_at")
    return changes, fields


def _item_patch_refused(item, owner_id, data, board, role, user):
    """403 response when ``user`` may not apply this PATCH to a link or file, else ``None`` (#2890).

    Pinning needs only an annotation role (checked by the caller), so anyone
    who may add an item may arrange the list. Editing the title, description
    or URL of someone else's item needs the moderator rights a delete of it
    needs (``_can_modify_others_content``). An item with no owner (its creator
    was deleted) counts as someone else's.
    """
    edits = {"title", "description", "url"} & set(data)
    if not edits:
        return None
    if owner_id is not None and owner_id == user.id:
        return None
    if _can_modify_others_content(board, role, user):
        return None
    return Response(
        {"detail": "You can only edit your own links and files."},
        status=status.HTTP_403_FORBIDDEN,
    )

# Error codes of a refused comment or checklist item past its per-card cap (#2376).
COMMENT_QUOTA_EXCEEDED = "comment_quota_exceeded"
CHECKLIST_QUOTA_EXCEEDED = "checklist_quota_exceeded"


def _per_card_cap_error(rows, setting, code, detail):
    """400 response when the card already holds the ``setting`` cap of ``rows``
    (a queryset of the card's comments or checklist items), else ``None`` (#2376).

    Must be called with the card row locked (``lock_card_for_write``) and
    before the insert: every create on the card takes that lock first, so two
    concurrent creates cannot both see room for the last slot. A cap of 0 is
    off. Rows already over a lowered cap are left alone; only new ones are
    refused. ``detail`` is formatted with ``cap``.
    """
    cap = int(getattr(django_settings, setting, 0) or 0)
    # Counted up to the cap only, so the check does not scan a card far over it.
    if not cap or rows.values("pk")[:cap].count() < cap:
        return None
    return Response(
        {"code": code, "detail": detail.format(cap=cap)},
        status=status.HTTP_400_BAD_REQUEST,
    )


# ---------------------------------------------------------------------------
# Upload validation helpers (used by attachments action)
# ---------------------------------------------------------------------------

# Allowlist of MIME types that may be uploaded as card attachments.
# Anything not in this set is rejected with HTTP 400.
_ALLOWED_MIME_TYPES: frozenset[str] = frozenset([
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
    "application/pdf",
    # OOXML office formats (all stored as ZIP internally)
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/zip",
    "text/plain",
    "text/csv",
])


def _sanitize_attachment_filename(raw_name: str) -> str:
    """Return a filename safe for use in a Content-Disposition header.

    django.utils.text.get_valid_filename() removes path separators and most
    special characters.  We additionally strip CR, LF, and null bytes which
    can inject extra HTTP headers or terminate the header value prematurely
    if a browser supplies a crafted filename.
    """
    from django.core.exceptions import SuspiciousFileOperation
    from django.utils.text import get_valid_filename
    try:
        safe = get_valid_filename(os.path.basename(raw_name))
    except SuspiciousFileOperation:
        return "attachment"
    # Strip characters that cannot appear in a quoted Content-Disposition value.
    safe = safe.translate({ord("\r"): None, ord("\n"): None, ord("\x00"): None})
    return safe or "attachment"


# Which signatures each declared binary type may carry (#2007). Before 1.3 any
# allowed signature satisfied any declared binary type, so a PDF
# declared as image/png passed. The OOXML types are ZIP containers and share
# the ZIP signature. WebP is checked separately (_is_webp): "RIFF" alone also
# starts WAV and AVI files.
_SIGNATURES_BY_TYPE: dict[str, tuple[bytes, ...]] = {
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/gif": (b"GIF87a", b"GIF89a"),
    "application/pdf": (b"%PDF-",),
    "application/zip": (b"PK\x03\x04",),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": (b"PK\x03\x04",),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": (b"PK\x03\x04",),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": (b"PK\x03\x04",),
}

# Markup that a browser could render as HTML if a text attachment were ever
# served inline (#372). Matched case-insensitively over the WHOLE body (#2007);
# before 1.3 only the first 4 KB was read, so the markup could simply follow
# 4 KB of padding.
_TEXT_MARKUP_MARKERS: tuple[bytes, ...] = (b"<script", b"<svg", b"<!doctype", b"<html", b"<iframe")
_TEXT_SNIFF_CHUNK = 64 * 1024


def _is_webp(header: bytes) -> bool:
    return header[:4] == b"RIFF" and header[8:12] == b"WEBP"


def _text_contains_markup(file) -> bool:
    """True when any of ``_TEXT_MARKUP_MARKERS`` appears anywhere in ``file``.

    Reads in chunks, carrying the tail of the previous chunk so a marker split
    across a chunk boundary is still found. The body is bounded by
    MAX_UPLOAD_SIZE, which the caller checked first. Leaves the file at 0.
    """
    keep = max(len(m) for m in _TEXT_MARKUP_MARKERS) - 1
    tail = b""
    file.seek(0)
    try:
        while True:
            chunk = file.read(_TEXT_SNIFF_CHUNK)
            if not chunk:
                return False
            window = (tail + chunk).lower()
            if any(marker in window for marker in _TEXT_MARKUP_MARKERS):
                return True
            tail = window[-keep:]
    finally:
        file.seek(0)


def _validate_upload_mime(file) -> str | None:
    """Validate a file upload against the allowlist and magic bytes.

    Returns an error message string if the file should be rejected, or None if
    it is acceptable.

    We do NOT trust the client-supplied Content-Type or the filename extension.
    The declared type must be on the allowlist, and for a binary type the first
    bytes must carry a signature of THAT type (#2007), not merely of some
    allowed type. Text types (plain text, CSV) have no signature; their whole
    body is checked for HTML/SVG markup instead.
    """
    declared_type = (file.content_type or "application/octet-stream").split(";")[0].strip().lower()

    if declared_type not in _ALLOWED_MIME_TYPES:
        return (
            f"File type '{declared_type}' is not allowed. "
            "Accepted types: images (JPEG, PNG, GIF, WebP), PDF, "
            "Office documents (DOCX, XLSX, PPTX), plain text, CSV, ZIP."
        )

    text_types = {"text/plain", "text/csv"}
    if declared_type in text_types:
        if _text_contains_markup(file):
            return (
                "File contains HTML/script content and cannot be uploaded as "
                f"{declared_type}. Rename it with an appropriate extension or "
                "remove the embedded markup."
            )
        return None

    # Read magic bytes without consuming the file object — seek back afterwards.
    file.seek(0)
    header = file.read(12)
    file.seek(0)

    if declared_type == "image/webp":
        matches = _is_webp(header)
    else:
        matches = any(header.startswith(magic) for magic in _SIGNATURES_BY_TYPE.get(declared_type, ()))
    if matches:
        return None

    return (
        f"File content does not match its declared type ({declared_type}). "
        "The file may be corrupt or its type may have been misrepresented."
    )


# ---------------------------------------------------------------------------
# Card filter
# ---------------------------------------------------------------------------

class CardFilter(django_filters.FilterSet):
    """django-filters FilterSet for cards; supports priority, assignee, column, swimlane, and due-date filters."""

    # help_text is the parameter description drf-spectacular publishes (#1887);
    # keep it in step with the query parameter table in docs/api/cards.md.
    priority = django_filters.CharFilter(
        field_name="priority", lookup_expr="exact",
        help_text="Filter by priority (`low`, `medium`, `high`, `urgent`).",
    )
    # BoundedIdFilter, not a bare NumberFilter (#1120) — see its docstring:
    # an out-of-64-bit-range id value crashes with an uncaught OverflowError
    # otherwise.
    assignee = BoundedIdFilter(field_name="assignee__id", help_text="Filter by assignee user ID.")
    unassigned = django_filters.BooleanFilter(
        field_name="assignee", lookup_expr="isnull",
        help_text="`true` returns only cards with no assignee; `false` only assigned cards.",
    )
    column = BoundedIdFilter(field_name="column__id", help_text="Filter by column ID.")
    swimlane = BoundedIdFilter(field_name="swimlane__id", help_text="Filter by swimlane ID.")
    due_before = django_filters.DateFilter(
        field_name="due_date", lookup_expr="lte",
        help_text="Cards with a due date on or before this date (`YYYY-MM-DD`).",
    )
    due_after = django_filters.DateFilter(
        field_name="due_date", lookup_expr="gte",
        help_text="Cards with a due date on or after this date (`YYYY-MM-DD`).",
    )
    overdue = django_filters.BooleanFilter(
        method="filter_overdue",
        help_text=(
            "`true` returns cards whose due date is before today; `false` returns "
            "cards with no due date or a due date of today or later."
        ),
    )

    blocked = django_filters.BooleanFilter(
        method="filter_blocked",
        help_text=(
            "`true` returns cards that are blocked manually or by an active blocking "
            "relation (`is_blocked`); `false` returns the rest."
        ),
    )

    def filter_overdue(self, queryset, name, value):
        # Shared predicate (#2245) and shared clock (#2312); this filter still
        # covers done and archived cards.
        condition = overdue_q(signal_today())
        return queryset.filter(condition) if value else queryset.exclude(condition)

    def filter_blocked(self, queryset, name, value):
        # The same union CardSerializer.is_blocked reports (#1149), shared with
        # the auto health status through boards.card_signals (#2245).
        condition = blocked_q()
        return queryset.filter(condition) if value else queryset.exclude(condition)

    class Meta:
        model = Card
        fields = ["priority", "assignee", "column", "swimlane"]


# ---------------------------------------------------------------------------
# Column-limit schema pieces (#1428) — shared by create, restore and PATCH
# ---------------------------------------------------------------------------

def _force_requested(request):
    """``?force=true`` — the same parse the move endpoint has always used."""
    return request.query_params.get("force", "").lower() == "true"


def _override_reason(request):
    """The optional body field ``override_reason`` sent with ``?force=true`` (#1923).

    Returned raw: the card service validates it (``clean_override_reason``)
    only after its role and object checks, so a caller who fails those sees
    403/404, not a 400 about the reason. Whether a reason is *required* is the
    service's decision too (assignee basis only).
    """
    data = request.data if hasattr(request.data, "get") else {}
    return data.get("override_reason")


_FORCE_PARAM = OpenApiParameter(
    name="force",
    type=OpenApiTypes.BOOL,
    location=OpenApiParameter.QUERY,
    required=False,
    description=(
        "Board admins/site admins only: pass `true` to override a soft WIP or "
        "weight limit of the column or the swimlane (`wip_limit_exceeded` / "
        "`weight_limit_exceeded` / `swimlane_wip_limit_exceeded` / "
        "`swimlane_weight_limit_exceeded`), or a class limit "
        "(`class_wip_limit_exceeded`, #1103). Ignored — the request is always "
        "blocked — when a hard WIP limit applies (`wip_hard_blocked` / "
        "`swimlane_wip_hard_blocked` / `class_wip_hard_blocked`)."
    ),
)


def _limit_conflict_response(name, description):
    return OpenApiResponse(
        description=description,
        response=inline_serializer(
            name=name,
            fields={
                "code": serializers.CharField(),
                "detail": serializers.CharField(required=False),
                "column_name": serializers.CharField(),
                # The `swimlane_*` codes only (#1150); `column_name` then names
                # the target cell's column and the counts are the swimlane's.
                "swimlane_name": serializers.CharField(required=False),
                # The `class_*` codes only (#1103); the count is that class's.
                "class_name": serializers.CharField(required=False),
                "current_count": serializers.IntegerField(required=False),
                "wip_limit": serializers.IntegerField(required=False),
                "current_weight": serializers.IntegerField(required=False),
                "weight_limit": serializers.IntegerField(required=False),
                "card_weight": serializers.IntegerField(required=False),
            },
        ),
    )


def _force_denied_response(name):
    return OpenApiResponse(
        description=(
            "Role/ownership check failed, or a non-admin passed `?force=true` to "
            "override a WIP/weight limit."
        ),
        response=inline_serializer(name=name, fields={"detail": serializers.CharField()}),
    )


# Row cap on GET /boards/{id}/cards/ (#791). Module-level so the schema below
# and CardViewSet._LIST_MAX_ROWS cannot drift apart.
_CARD_LIST_MAX_ROWS = 200

# Response headers on GET /boards/{id}/cards/ (#1724). The body stays a bare JSON
# array (a 1.0 contract), so the count and truncation signal travel in headers.
CARD_LIST_TOTAL_HEADER = "X-Total-Count"
CARD_LIST_TRUNCATED_HEADER = "X-Truncated"

_CARD_LIST_SCHEMA = extend_schema(
    description=(
        "List the board's active cards as a bare JSON array (not a pagination "
        f"envelope). At most {_CARD_LIST_MAX_ROWS} cards are returned per request. "
        f"`{CARD_LIST_TOTAL_HEADER}` gives the number of cards matching the filters "
        f"and `{CARD_LIST_TRUNCATED_HEADER}` is `true` when more matching cards "
        "exist after the returned ones; walk them with `limit`/`offset`. Rows are "
        "ordered by the requested ordering with the card id as a tiebreaker, so "
        "offset paging neither skips nor repeats a card on an unchanged board."
    ),
    parameters=[
        OpenApiParameter(
            name="limit",
            type={"type": "integer", "minimum": 0},
            location=OpenApiParameter.QUERY,
            required=False,
            description=(
                f"Maximum cards to return (default and maximum {_CARD_LIST_MAX_ROWS}; "
                "larger values are clamped to the maximum). `0` returns an empty "
                "array with the headers set. A negative or non-integer value is a 400 "
                'with `{"detail": ..., "code": "invalid_query_param"}`.'
            ),
        ),
        OpenApiParameter(
            name="offset",
            type={"type": "integer", "minimum": 0, "maximum": MAX_OFFSET},
            location=OpenApiParameter.QUERY,
            required=False,
            description=(
                "Number of matching cards to skip (default 0). A negative or "
                "non-integer value is treated as 0, as on every other endpoint. "
                'A value above 2^62 is a 400 with `{"detail": ..., "code": "invalid_query_param"}`.'
            ),
        ),
        # Parsed by hand in get_queryset(), so no filter backend publishes it
        # (#1887). The CardFilter parameters come from the filter backend.
        OpenApiParameter(
            name="search",
            type=OpenApiTypes.STR,
            location=OpenApiParameter.QUERY,
            required=False,
            description="Filter by title and description (partial, case-insensitive).",
        ),
        OpenApiParameter(
            name=CARD_LIST_TOTAL_HEADER,
            type=OpenApiTypes.INT,
            location=OpenApiParameter.HEADER,
            response=[200],
            description="Total number of active cards matching the filters, ignoring `limit`/`offset`.",
        ),
        OpenApiParameter(
            name=CARD_LIST_TRUNCATED_HEADER,
            type=OpenApiTypes.STR,
            enum=["true", "false"],
            location=OpenApiParameter.HEADER,
            response=[200],
            description=(
                "`true` when more matching cards exist after the returned ones "
                "(fetch them with a larger `offset`), otherwise `false`."
            ),
        ),
    ],
    responses={
        200: CardSerializer(many=True),
        400: OpenApiResponse(
            description=(
                "Every 400 is the coded "
                '`{"detail": ..., "code": "invalid_query_param"}` (#1832): a bad '
                "`limit` (negative or not an integer), an `offset` above 2^62, a "
                "`search` containing a NUL (0x00) character, and a "
                "filter value that fails its type check, such as `assignee` or "
                "`due_before`. A filter error also keeps the field-keyed entry it "
                "has had since 1.1 next to `detail` and `code` "
                '(`{"assignee": ["Enter a number."], "detail": "assignee: Enter a number.", '
                '"code": "invalid_query_param"}`).'
            ),
            response=INVALID_QUERY_PARAM_SCHEMA,
        ),
    },
)


def _parse_card_limit(request, maximum):
    """Parse the card list's optional ``limit`` query param (#1724, #1823).

    ``limit`` stays strict: silently treating ``limit=abc`` as the default
    would recreate the "client cannot tell what it got" bug #1724 fixed. A bad
    value is a ``{detail, code}`` 400 with ``code: "invalid_query_param"`` (the
    project's coded-error shape), not DRF's field-keyed ``{"limit": "..."}``.
    Absent or blank means ``maximum``; larger values clamp rather than reject,
    since asking for more than the cap is a reasonable request.
    """
    raw = request.query_params.get("limit", "")
    if raw == "":
        return maximum
    if not (raw.isascii() and raw.isdigit()):
        raise CodedValidationError(INVALID_QUERY_PARAM, "limit must be a non-negative integer.")
    # Past 19 digits the value exceeds the cap anyway; skipping int() also
    # sidesteps Python's int-from-str digit limit (a ValueError -> 500).
    return min(int(raw), maximum) if len(raw) <= 19 else maximum


# Per-card history lists (#1963): GET comments/, attachments/ and activities/.
# Their 1.0 response is the card's whole list as a bare array, and the web app
# reads it that way, so the default stays the whole list. ``limit``/``offset``
# are opt-in, and every response carries the card list's X-Total-Count /
# X-Truncated headers (#1724), so a client can bound the read without the
# response type changing.
_CARD_HISTORY_MAX_ROWS = 200


def _card_history_paging_parameters(noun):
    return [
        OpenApiParameter(
            name="limit",
            type={"type": "integer", "minimum": 0},
            location=OpenApiParameter.QUERY,
            required=False,
            description=(
                f"Since 1.3. Maximum {noun} to return (at most {_CARD_HISTORY_MAX_ROWS}; larger "
                f"values are clamped). Omit it to get every {noun[:-1]} on the card, as before. "
                "A negative or non-integer value is a 400 with "
                '`{"detail": ..., "code": "invalid_query_param"}`.'
            ),
        ),
        OpenApiParameter(
            name="offset",
            type={"type": "integer", "minimum": 0, "maximum": MAX_OFFSET},
            location=OpenApiParameter.QUERY,
            required=False,
            description=(
                f"Since 1.3. Number of {noun} to skip (default 0). A negative or non-integer "
                'value is treated as 0; a value above 2^62 is a 400 (`invalid_query_param`).'
            ),
        ),
        OpenApiParameter(
            name=CARD_LIST_TOTAL_HEADER,
            type=OpenApiTypes.INT,
            location=OpenApiParameter.HEADER,
            response=[200],
            description=f"Since 1.3. Total number of {noun} on the card, ignoring `limit`/`offset`.",
        ),
        OpenApiParameter(
            name=CARD_LIST_TRUNCATED_HEADER,
            type=OpenApiTypes.STR,
            enum=["true", "false"],
            location=OpenApiParameter.HEADER,
            response=[200],
            description=(
                f"Since 1.3. `true` when more {noun} exist after the returned ones "
                "(fetch them with a larger `offset`), otherwise `false`."
            ),
        ),
    ]


def _card_history_response(request, queryset, serialize):
    """Serve one card history list with opt-in paging (#1963).

    *queryset* must be totally ordered (a ``pk`` tiebreaker) so offset paging
    neither skips nor repeats a row. Without ``limit`` the whole list (from
    ``offset``) is returned exactly as before, and the total comes from the
    rows already read, so the default request still costs one query. With
    ``limit`` the page goes through ``fetch_page_and_total`` (#2239), which
    counts only when the page is full.
    """
    limit = (
        _parse_card_limit(request, _CARD_HISTORY_MAX_ROWS)
        if request.query_params.get("limit", "") != "" else None
    )
    offset = parse_offset(request)
    if limit is None:
        rows = list(queryset[offset:])
        if rows or offset == 0:
            total = offset + len(rows)
        else:
            total = queryset.order_by().count()
    else:
        rows, total = fetch_page_and_total(queryset, offset, limit)
    response = Response(serialize(rows))
    response[CARD_LIST_TOTAL_HEADER] = str(total)
    response[CARD_LIST_TRUNCATED_HEADER] = "true" if offset + len(rows) < total else "false"
    return response


_ENTER_COLUMN_409 = (
    "`wip_limit_exceeded` / `wip_hard_blocked` — the column is at its WIP limit; "
    "`weight_limit_exceeded` — the card's weight would push the column over its "
    "weight limit; `swimlane_wip_limit_exceeded` / `swimlane_wip_hard_blocked` / "
    "`swimlane_weight_limit_exceeded` — the same for the swimlane's own limits "
    "(#1150), with `swimlane_name` added and the swimlane's counts; "
    "`class_wip_limit_exceeded` / `class_wip_hard_blocked` — the column is at its "
    "limit for the card's class of service (#1103), with `class_name` added and "
    "that class's count. When several "
    "limits trip, the strictest is reported (hard before soft; column before "
    "swimlane before class). Same bodies and override rules as the move endpoint (#1428)."
)

_CARD_UPDATE_SCHEMA = extend_schema(
    description=(
        "Update card fields. Raising `weight` in a column with a `weight_limit` "
        "is checked when the board's `enforce_weight_limits` is on; lowering it, "
        "leaving it unchanged, or editing any other field is never blocked, even "
        "in a column already over its limits. One exception (#1103): changing the "
        "card's class of service in `custom_field_values` to a class its column "
        "limits is checked while the board enforces WIP limits. `column`, `swimlane` and "
        "`position` cannot change here — use the move endpoint."
    ),
    parameters=[_FORCE_PARAM],
    responses={
        200: CardSerializer,
        403: _force_denied_response("CardUpdatePermissionDenied"),
        409: _limit_conflict_response(
            "CardUpdateLimitConflict",
            "`weight_limit_exceeded` — the new weight would push the column over "
            "its weight limit; `swimlane_weight_limit_exceeded` — the same for "
            "the swimlane's weight limit (#1150), when the card's column counts "
            "toward it; `class_wip_limit_exceeded` / `class_wip_hard_blocked` — the "
            "card's new class of service is at its limit in this column (#1103).",
        ),
    },
)


# ---------------------------------------------------------------------------
# CardViewSet
# ---------------------------------------------------------------------------

# Activity types whose ``item_text`` names the checklist item (#2199) or the
# custom field (#1921): ``CardActivity.ITEM_TEXT_EVENT_TYPES``, shared with
# JSON import. The other checklist events already carry the item text in from/to.
_ITEM_TEXT_EVENT_TYPES = CardActivity.ITEM_TEXT_EVENT_TYPES


def _record_checklist_assign_due(card, item, actor, *, old_assignee, old_due):
    """Record History rows for a checklist item's assignee and due-date changes (#445).

    Called inside the write's transaction, after the card row lock, like the
    other checklist activity rows (#1587). from/to carry the username and the
    ISO date, and ``item_text`` the item's text (#2199), so the row stays
    readable, and says which item changed, after the user or the item is gone.
    """
    new_assignee = item.assignee
    if (old_assignee.pk if old_assignee else None) != (new_assignee.pk if new_assignee else None):
        CardActivity.objects.create(
            card=card, event_type=CardActivity.EventType.CHECKLIST_ITEM_ASSIGNED,
            from_value=old_assignee.username if old_assignee else "",
            to_value=new_assignee.username if new_assignee else "",
            item_text=item.text, actor=actor,
        )
    if old_due != item.due_date:
        CardActivity.objects.create(
            card=card, event_type=CardActivity.EventType.CHECKLIST_ITEM_DUE_CHANGED,
            from_value=old_due.isoformat() if old_due else "",
            to_value=item.due_date.isoformat() if item.due_date else "",
            item_text=item.text, actor=actor,
        )


@extend_schema_view(
    list=_CARD_LIST_SCHEMA,
    create=extend_schema(
        description=(
            "Create a card at the end of its column/swimlane cell. The column's "
            "WIP and weight limits are enforced exactly as on a move into it."
        ),
        parameters=[_FORCE_PARAM],
        responses={
            201: CardSerializer,
            403: _force_denied_response("CardCreatePermissionDenied"),
            404: OpenApiResponse(
                description=(
                    "The target column or swimlane was deleted while the create "
                    "waited for it (#1602)."
                ),
            ),
            409: _limit_conflict_response("CardCreateLimitConflict", _ENTER_COLUMN_409),
        },
    ),
    update=_CARD_UPDATE_SCHEMA,
    partial_update=_CARD_UPDATE_SCHEMA,
    destroy=extend_schema(responses={204: None, 409: LINKS_CHANGED_409}),
)
class CardViewSet(viewsets.ModelViewSet):
    """CRUD endpoints for cards on a board; viewers cannot create/edit/delete."""

    # See BoardViewSet.lookup_value_regex — same fix, own `pk` segment.
    lookup_value_regex = r"\d+"

    # Explicitly enumerate the global default permission chain (#989/#1050) so an
    # accidental change to DEFAULT_PERMISSION_CLASSES cannot silently drop the auth
    # gate from this viewset without a visible diff here.
    permission_classes = [
        IsAuthenticated,
        MustNotHavePendingPasswordChange,
        MustNotHavePendingUsernameChange,
        TokenHasScope,
    ]
    serializer_class = CardSerializer
    filterset_class = CardFilter
    # No DRF pagination class: the list response is a bare JSON array (a 1.0
    # contract; the SPA's search consumes it directly). Paging is done by hand in
    # list() with optional limit/offset params and count/truncation headers
    # (#1724), which keeps that shape. The full board state is loaded via /full/.
    pagination_class = None
    ordering_fields = ["position", "due_date", "created_at", "priority"]
    ordering = ["position"]

    # Cache the (board, role) tuple for the lifetime of the request so that
    # multiple _board_and_role() / _board() calls within one action (e.g.
    # get_queryset() + get_serializer_context() + perform_update()) do not
    # each issue a full select_related board fetch.  Matches the pattern
    # already used by ColumnViewSet and SwimlaneViewSet.
    _cached_board_role = None
    _cached_board_ctx = None

    def _board_and_role(self):
        if self._cached_board_role is None:
            self._cached_board_role = get_board_for_user(
                self.kwargs["board_pk"], self.request.user
            )
        return self._cached_board_role

    def _board(self):
        return self._board_and_role()[0]

    def _board_context(self):
        """Return per-request cached member IDs, assignable IDs, and labels qs.

        Mutation endpoints call `_refetched_card_data` once each; without a
        cache, every call re-fires `_get_effective_member_ids` +
        `_get_assignable_member_ids` (1-2 queries each) and a Label query.
        Cache once per request so consecutive mutation responses share the
        same resolved sets.
        """
        if self._cached_board_ctx is None:
            board = self._board()
            self._cached_board_ctx = {
                "board": board,
                "member_ids": _get_effective_member_ids(board),
                "assignable_ids": _get_assignable_member_ids(board),
                "labels_qs": board.labels.all(),
            }
        return self._cached_board_ctx

    def _refetch_card_data(self, card):
        bc = self._board_context()
        return _refetched_card_data(
            card, self.request, bc["board"],
            member_ids=bc["member_ids"],
            assignable_ids=bc["assignable_ids"],
            labels_qs=bc["labels_qs"],
        )

    def _batch_card_payloads(self, card_ids):
        """Serialize several cards in ONE prefetch pass (#449).

        `_refetch_card_data` runs the whole `_card_queryset` chain per call, so
        rendering N cards one at a time costs 7N queries. The chain costs the
        same for an N-row queryset as for a one-row one, so anything that has to
        render a set of cards — the peer cards whose blocker_count moves when a
        card is archived or deleted — goes through here instead.

        Filtered to this board, like ``render_card_payloads`` (#2229).
        """
        bc = self._board_context()
        ctx = {
            "request": self.request,
            "board": bc["board"],
            "_member_ids": bc["member_ids"],
            "_assignable_member_ids": bc["assignable_ids"],
            "_board_labels_qs": bc["labels_qs"],
        }
        return [
            CardSerializer(c, context=ctx).data
            for c in _card_queryset(
                Card.objects.filter(pk__in=list(card_ids), board_id=bc["board"].pk)
            )
        ]

    def get_throttles(self):
        """The default throttles, plus ``attachment_upload`` on an upload (#2007)
        and ``card_link_write`` on a link write (#2383).

        Appended rather than set through ``@action(throttle_classes=...)``,
        which would replace the default ``user`` scope and would also count the
        GET that lists attachments on the same route.
        """
        throttles = super().get_throttles()
        if getattr(self, "action", None) == "attachments" and self.request.method == "POST":
            throttles.append(AttachmentUploadThrottle())
        # Same shape for the card-link writes (#2383): appended, so the
        # ``user`` scope still counts them and the children GET is not counted.
        if _is_link_write(self, self.request):
            throttles.append(CardLinkWriteThrottle())
        # The parent picker search (#1104) shares the cross-board card query's
        # ``card_query`` budget: both search cards on boards beyond this one.
        if getattr(self, "action", None) in ("parent_candidates", "child_candidates"):
            throttles.append(CardQueryRateThrottle())
        return throttles

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            # Schema generation has no board_pk (#1887). Without this guard the
            # board lookup below raised KeyError, drf-spectacular could not
            # resolve the view's model, and its django-filter extension
            # silently dropped every CardFilter parameter from the published
            # schema of GET /boards/{id}/cards/. Never true on a request.
            return Card.objects.none()
        # Exclude archived cards from all standard list/detail endpoints.
        # Archived cards are accessible via the separate /archived/ action.
        qs = _card_queryset(Card.objects.filter(board=self._board(), archived_at__isnull=True))
        # Server-side text search — applied only when the ?search= param is present and non-empty.
        # This intentionally does not use DRF SearchFilter or CardFilter so that the search param
        # remains distinct from the django-filters params and the filter logic is easy to trace.
        # get_queryset() also serves retrieve/update/destroy, so a NUL in
        # ?search= is a 400 there too (#1887). It was a Postgres 500 on every
        # route before, and the board lookup above still answers a non-member
        # with 404 first.
        q = query_text(self.request, "search").strip()
        if q:
            qs = qs.filter(Q(title__ci_contains=q) | Q(description__ci_contains=q))
        return qs

    # Hard row cap on /cards/ list responses. The /full/ endpoint is the only
    # path that returns the complete board; /cards/ is for targeted lookups
    # (search, priority filter, etc.) and must bound its response so a board
    # with thousands of matching cards cannot return an unbounded payload.
    #
    # The cap used to truncate silently (#1724). The body is still a bare array
    # capped at this many rows when no params are sent, but the response now
    # carries X-Total-Count / X-Truncated, and limit/offset let a client walk
    # past the cap without changing the response shape.
    _LIST_MAX_ROWS = _CARD_LIST_MAX_ROWS

    def list(self, request, *args, **kwargs):
        # Resolve board access BEFORE validating params: a non-member or a
        # nonexistent board must get the same 404 whatever the query string,
        # never a 400 that confirms the endpoint shape for a board they cannot
        # see. The (board, role) tuple is cached, so get_queryset() reuses it.
        self._board()
        # Then validate params, still before any card query.
        limit = _parse_card_limit(request, self._LIST_MAX_ROWS)
        # Lenient like every other offset in the API (#1823): a negative or
        # non-integer offset is 0, not a 400. Only a value past MAX_OFFSET is
        # rejected, by parse_offset itself.
        offset = parse_offset(request)

        queryset = self.filter_queryset(self.get_queryset())
        # Make the order total: `position` (the default) and every other
        # ordering field repeat across cards, and offset paging over a
        # non-total order can skip or repeat a card at a page boundary.
        order = list(queryset.query.order_by)
        if not any(f.lstrip("-") in ("pk", "id") for f in order if isinstance(f, str)):
            queryset = queryset.order_by(*order, "pk")

        # Plain page plus a bare COUNT only when the page is full (#2239): a
        # Window(Count) on the page query read every matching card before the
        # LIMIT. Slice after ordering — slicing before filter_queryset() would
        # block OrderingFilter.
        rows, total = fetch_page_and_total(queryset, offset, limit)

        rows = list(rows)
        serializer = self.get_serializer(
            rows, many=True,
            context=_with_parents(self.get_serializer_context(), rows, request.user, board=self._board()),
        )
        response = Response(serializer.data)
        response[CARD_LIST_TOTAL_HEADER] = str(total)
        response[CARD_LIST_TRUNCATED_HEADER] = "true" if offset + len(rows) < total else "false"
        return response

    def retrieve(self, request, *args, **kwargs):
        """One card, with ``parent`` resolved for the caller (#1104)."""
        card = self.get_object()
        ctx = _with_parents(self.get_serializer_context(), [card], request.user, board=self._board())
        return Response(self.get_serializer(card, context=ctx).data)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        bc = self._board_context()
        ctx["board"] = bc["board"]
        ctx["_member_ids"] = bc["member_ids"]
        ctx["_assignable_member_ids"] = bc["assignable_ids"]
        ctx["_board_labels_qs"] = bc["labels_qs"]
        return ctx

    def handle_exception(self, exc):
        """Translate a card-service domain error into its frozen HTTP response.

        One clause covers every mutation action because each error in
        ``boards.services.errors`` carries the exact status and body its
        endpoint returned before the service extraction (#1107).

        This deliberately does not go through a DRF ``APIException``: DRF's
        ``_get_error_details`` coerces every value in an exception detail to a
        string, which would turn ``current_count``, ``wip_limit``,
        ``card_weight`` and ``current_version`` into strings and break the
        clients that compare them numerically.
        """
        if isinstance(exc, CardServiceError):
            return Response(exc.body(), status=exc.status)
        return super().handle_exception(exc)

    def create(self, request, *args, **kwargs):
        """POST: the mutation-role check runs before the body is validated (#2191).

        DRF validates the serializer before ``perform_create``, so a viewer
        sending an invalid body got a ``400`` naming the bad fields where a valid
        body gets ``403``. Mirrors ``update``: the rule stays in the service, only
        the ordering is the adapter's concern. The board and role are cached per
        request, so this adds no query, and the check takes no lock, so the
        card-create lock order inside ``create_card`` is unchanged. A caller with
        no access still gets the ``404`` from ``_board_and_role``.
        """
        board, role = self._board_and_role()
        card_services.require_mutation_role(actor=request.user, board=board, role=role)
        self._create_override = None
        self._create_entry_unmet = None
        response = super().create(request, *args, **kwargs)
        if self._create_override:
            # Additive (#1923), as the move and restore bodies carry it:
            # present only when a limit was overridden.
            response.data["override"] = self._create_override
        if self._create_entry_unmet:
            # Additive (#1923 MR B): only when a Warn requirement was unmet.
            response.data["entry_unmet"] = self._create_entry_unmet
        return response

    def perform_create(self, serializer):
        board, role = self._board_and_role()
        # #2211: opt-in, so only the web app's lane-team pre-assignment notifies.
        notify_assignee = serializer.validated_data.pop("notify_assignee", False)
        result = card_services.create_card(
            actor=self.request.user,
            board=board,
            role=role,
            column_id=serializer.validated_data["column"].pk,
            swimlane_id=serializer.validated_data["swimlane"].pk,
            # The serializer stays the validation and persistence mechanism —
            # its querysets are board-scoped, so a cross-board column, swimlane,
            # label or assignee id is already a 400 by the time we get here. The
            # service decides *where in the cell* the card lands.
            save=lambda position: serializer.save(
                board=board, created_by=self.request.user, position=position,
            ),
            render=self._refetch_card_data,
            force=_force_requested(self.request),
            override_reason=_override_reason(self.request),
            notify_assignee=notify_assignee,
        )
        # No return value: DRF's CreateModelMixin renders the 201 body from
        # serializer.data, exactly as it did before. The service's rendered
        # payload is the broadcast payload.
        # That body reads an instance without the queryset's annotations. The
        # broadcast payload already computed the open visit (#459), so hand it
        # over rather than spending a query on the same answer.
        serializer.instance._column_entered_at = result.payload["column_entered_at"]
        # Likewise the entry override (#2656) the service parked on its card.
        serializer.instance._entry_override_at = getattr(result.card, "_entry_override_at", None)
        serializer.instance._entry_override_reason = getattr(result.card, "_entry_override_reason", "")
        # A card created in this request has no dimension plans (#1922), so
        # park the empty list rather than let the 201 body query the manager.
        setattr(serializer.instance, _PARKED_DIMENSION_PLANS, [])
        # The 201 body reads the values twice: custom_field_values, and
        # dimension_states (#2651), which needs each row's definition. Park one
        # definition-joined read for both, as _card_queryset does, so the
        # second field costs no query of its own.
        setattr(serializer.instance, _PARKED_CUSTOM_FIELD_VALUES, list(
            CustomFieldValue.objects.filter(card=serializer.instance).select_related(
                "field_definition",
            ).order_by("field_definition__position", "field_definition_id")
        ))
        self._create_override = result.payload.get("override")
        self._create_entry_unmet = result.payload.get("entry_unmet")

    def perform_destroy(self, instance):
        board, role = self._board_and_role()
        card_services.delete_card(
            actor=self.request.user, board=board, role=role, card=instance,
            # Lets the service publish card.updated for any card this one was
            # blocking, whose blocker_count drops when the relations cascade
            # away (#449).
            render_many=self._batch_card_payloads,
        )

    @extend_schema(
        summary="Get a card's archived state",
        responses=inline_serializer(
            name="CardStatus", fields={"archived": serializers.BooleanField()}
        ),
    )
    @action(detail=True, methods=["get"], url_path="status")
    def card_status(self, request, board_pk=None, pk=None):
        """GET /api/boards/{board_pk}/cards/{pk}/status/

        Returns the archived state of a card regardless of whether it has been
        archived. This is used by the deep-link handler (``?card=``) to show a
        contextual message when the target card is not in the active board view:
        ``{"archived": true}`` means the card exists but is archived; a 404
        response means the card does not belong to this board or has been hard-
        deleted.

        All board members (including viewers) may call this endpoint — it is a
        read operation that exposes no sensitive data beyond what they already
        have access to via the board full endpoint.
        """
        board, _ = self._board_and_role()
        card = get_object_or_404(Card.objects.filter(board=board), pk=pk)
        return Response({"archived": card.archived_at is not None})

    def _plain_card_payload(self, card):
        """Serialize a card with the bare context the archive actions have always used.

        Deliberately *not* ``_refetch_card_data``: that path also threads the
        per-request member-id / assignable-id / label caches into the serializer
        context, which would change this response's query count. Switching these
        two actions onto the cached path is a worthwhile change, but a separate
        and separately measured one — not a side effect of the #1107 extraction.

        ``board`` is the instance already fetched by ``_board_and_role()``, which
        avoids a deferred ``card.board`` FK hit since board is not in
        ``select_related`` here.
        """
        # The card can be hard-deleted between the service's write and this
        # re-read (#1585). It is gone, so there is no card to return: answer
        # 404 like ``_refetched_card_data`` does (#1584) rather than leak a
        # bare ``DoesNotExist`` as a 500. For a render inside the service's
        # atomic block the raise rolls the write back with no broadcast; for
        # the post-commit renders of archive/unarchive the write is already
        # durable, and 404 is still the truthful answer, since a 200 would have
        # to invent a payload for a card that no longer exists.
        try:
            fresh = _card_queryset(Card.objects.filter(pk=card.pk)).get()
        except Card.DoesNotExist:
            raise CardNotFound() from None
        return CardSerializer(
            fresh, context={"request": self.request, "board": self._board()},
        ).data

    @extend_schema(
        # No request body (#1783): the action reads nothing from it. Without
        # this the schema inherited a required CardRequest body.
        request=None,
        responses={
            200: CardSerializer,
            404: OpenApiResponse(description="Card was deleted concurrently."),
        },
    )
    @action(detail=True, methods=["post"])
    def archive(self, request, board_pk=None, pk=None):
        """Soft-delete a card by setting archived_at to now.

        Member+ role required — same boundary as edit/delete. The card is
        removed from the active board view; analytics counts it only for the
        period it was active (entry -> archive timestamp).

        Archiving an already-archived card is a no-op that still returns the
        card, which is why the service reads it through the unfiltered manager.
        """
        board, role = self._board_and_role()
        result = card_services.archive_card(
            actor=request.user, board=board, role=role, card_id=pk,
            render=self._plain_card_payload,
            # Archiving a blocker drops its targets' blocker_count, so those
            # cards need their own card.updated frames (#449) — batched.
            render_many=self._batch_card_payloads,
        )
        return Response(result.payload)

    @extend_schema(
        summary="Restore an archived card",
        description=(
            "Clears `archived_at` so the card re-enters its column/swimlane, keeping its "
            "original position if that slot is free and otherwise going to the end of "
            "the cell. Archived "
            "cards do not count toward a column's limits, so the restore is checked "
            "like a move into the column: WIP and weight limits, hard WIP mode, and "
            "the board-admin `?force=true` override all apply (#1428)."
        ),
        parameters=[_FORCE_PARAM],
        # No request body (#1783): `force` is the query parameter above.
        request=None,
        responses={
            200: CardSerializer,
            403: _force_denied_response("CardRestorePermissionDenied"),
            404: OpenApiResponse(description="Card was deleted concurrently."),
            409: _limit_conflict_response("CardRestoreLimitConflict", _ENTER_COLUMN_409),
        },
    )
    @action(detail=True, methods=["post"])
    def unarchive(self, request, board_pk=None, pk=None):
        """Restore a card by clearing archived_at.

        The card keeps its original position when that slot is still free,
        and goes to the end of the cell when a live card has taken it. Because
        get_queryset() filters out archived cards, the service reads the raw
        manager directly. WIP/weight limits are enforced by the service (#1428).
        """
        board, role = self._board_and_role()
        result = card_services.unarchive_card(
            actor=request.user, board=board, role=role, card_id=pk,
            render=self._plain_card_payload,
            render_many=self._batch_card_payloads,
            force=_force_requested(request),
            override_reason=_override_reason(request),
        )
        return Response(result.payload)

    # -----------------------------------------------------------------------
    # Manual blocked state (#1149)
    # -----------------------------------------------------------------------

    @extend_schema(
        summary="Block a card",
        description=(
            "Marks the card manually blocked with a required reason and an optional "
            "`category` (`internal` / `external`, since 1.3) and an optional `until` "
            "date (\"Waiting until\", since 1.3): before that date the card stays blocked "
            "but is not stale. Records a "
            "`CardBlock` row and a `blocked` activity, bumps `version`, and "
            "broadcasts `card.updated`. Member+ role; a member may block only "
            "cards they created (the edit rule)."
        ),
        request=BlockCardSerializer,
        responses={
            200: CardSerializer,
            400: OpenApiResponse(description="`reason` is missing, blank, or over 500 characters, or `until` is out of range."),
            403: OpenApiResponse(description="Viewer or collaborator, or a member blocking another user's card."),
            404: OpenApiResponse(description="Card not found on this board, or archived."),
            409: OpenApiResponse(description="`code: card_already_blocked` — the card already has an open block."),
        },
    )
    @action(detail=True, methods=["post"])
    def block(self, request, board_pk=None, pk=None):
        """Block a card with a reason; the reason is validated here, at the boundary."""
        board, role = self._board_and_role()
        # Role first, as on PATCH: a viewer gets 403 before the body is read,
        # so a malformed body cannot be used to probe for a 400.
        role = card_services.require_mutation_role(actor=request.user, board=board, role=role)
        body = BlockCardSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        result = card_services.block_card(
            actor=request.user, board=board, role=role, card_id=pk,
            reason=body.validated_data["reason"],
            category=body.validated_data["category"],
            until=body.validated_data["until"],
            render=self._refetch_card_data,
        )
        return Response(result.payload)

    @extend_schema(
        summary="Set the \"Waiting until\" date of a card's open block",
        description=(
            "Added in 1.3 (#1842). Sets the open block's `blocked_until` date, tomorrow to "
            "90 days from today in the instance time zone, or clears it with null (the card "
            "stays blocked). Before that date the card is not stale; on that date it is judged on "
            "its real age again, with no write. A change records a `block_until_changed` "
            "activity, bumps `version`, and broadcasts `card.updated`; repeating the "
            "current date changes nothing. Same roles as block."
        ),
        request=BlockUntilSerializer,
        responses={
            200: CardSerializer,
            400: OpenApiResponse(description="`until` is missing, not a date or out of range, or a date came without a `reason`."),
            403: OpenApiResponse(description="Viewer or collaborator, or a member changing a block on another user's card."),
            404: OpenApiResponse(description="Card not found on this board, or archived."),
            409: OpenApiResponse(description="`code: card_not_blocked` — the card has no open block."),
        },
    )
    @action(detail=True, methods=["put"], url_path="block/until")
    def block_until(self, request, board_pk=None, pk=None):
        """Change the open block's "Waiting until" date; validated here, at the boundary (#1842)."""
        board, role = self._board_and_role()
        role = card_services.require_mutation_role(actor=request.user, board=board, role=role)
        body = BlockUntilSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        result = card_services.set_block_until(
            actor=request.user, board=board, role=role, card_id=pk,
            until=body.validated_data["until"], reason=body.validated_data["reason"],
            render=self._refetch_card_data,
        )
        return Response(result.payload)

    @extend_schema(
        summary="Set the category of a card's open block",
        description=(
            "Added in 1.3 (#3020). Sets the open block's `category` to `internal` or "
            "`external`, or clears it with null (uncategorized). A change records a "
            "`block_category_changed` activity, bumps `version`, and broadcasts "
            "`card.updated`; repeating the current category changes nothing. Closed "
            "blocks are never rewritten. Same roles as block."
        ),
        request=BlockCategorySerializer,
        responses={
            200: CardSerializer,
            400: OpenApiResponse(description="`category` is missing or not `internal`, `external` or null."),
            403: OpenApiResponse(description="Viewer or collaborator, or a member changing a block on another user's card."),
            404: OpenApiResponse(description="Card not found on this board, or archived."),
            409: OpenApiResponse(description="`code: card_not_blocked` — the card has no open block."),
        },
    )
    @action(detail=True, methods=["put"], url_path="block/category")
    def block_category(self, request, board_pk=None, pk=None):
        """Change the open block's category; validated here, at the boundary (#3020)."""
        board, role = self._board_and_role()
        role = card_services.require_mutation_role(actor=request.user, board=board, role=role)
        body = BlockCategorySerializer(data=request.data)
        body.is_valid(raise_exception=True)
        result = card_services.set_block_category(
            actor=request.user, board=board, role=role, card_id=pk,
            category=body.validated_data["category"],
            render=self._refetch_card_data,
        )
        return Response(result.payload)

    @extend_schema(
        summary="Unblock a card",
        description=(
            "Clears the card's manual block, closing its open `CardBlock` row with an "
            "optional resolution. Records an `unblocked` activity, bumps `version`, and "
            "broadcasts `card.updated`. Relation blocks (`blocker_count`) are not "
            "affected. Same roles as block."
        ),
        request=UnblockCardSerializer,
        responses={
            200: CardSerializer,
            400: OpenApiResponse(description="`resolution` is over 500 characters."),
            403: OpenApiResponse(description="Viewer or collaborator, or a member unblocking another user's card."),
            404: OpenApiResponse(description="Card not found on this board, or archived."),
            409: OpenApiResponse(description="`code: card_not_blocked` — the card has no open block."),
        },
    )
    @action(detail=True, methods=["post"])
    def unblock(self, request, board_pk=None, pk=None):
        """Clear a card's manual block, with an optional resolution."""
        board, role = self._board_and_role()
        role = card_services.require_mutation_role(actor=request.user, board=board, role=role)
        body = UnblockCardSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        result = card_services.unblock_card(
            actor=request.user, board=board, role=role, card_id=pk,
            resolution=body.validated_data["resolution"],
            render=self._refetch_card_data,
        )
        return Response(result.payload)

    @extend_schema(
        methods=["PATCH"],
        summary="Change parts of a card's plan for one dimension",
        description=(
            "Changes only the parts named in the body: an omitted key keeps its stored "
            "value, so overlapping saves of different parts never undo each other. "
            "`null` clears `owner_id` or `target_date`, `\"\"` clears `next_action`, and a plan "
            "left with all three empty is removed. Same validation, roles, history, `version` bump and "
            "`card.updated` broadcast as `PUT`."
        ),
        request=DimensionPlanWriteSerializer(partial=True),
        responses={
            200: CardSerializer,
            400: OpenApiResponse(description="`owner_id` is not an assignable member, `next_action` is over 200 characters, or `target_date` is not a date."),
            403: OpenApiResponse(description="Viewer or collaborator, or a member editing another user's card."),
            404: OpenApiResponse(description="Card not found on this board or archived, or the field is not a dimension on this board."),
        },
    )
    @extend_schema(
        methods=["PUT"],
        summary="Set a card's plan for one dimension",
        description=(
            "Replaces the owner, next action and optional target date of one "
            "dimension field (`is_dimension`) on the card (#1922). An omitted key "
            "is cleared; all three empty removes the plan. `owner_id` must be an "
            "assignable board member. Bumps `version` and broadcasts `card.updated`. "
            "Member+ role; a member may plan only cards they created (the edit rule)."
        ),
        request=DimensionPlanWriteSerializer,
        responses={
            200: CardSerializer,
            400: OpenApiResponse(description="`owner_id` is not an assignable member, `next_action` is over 200 characters, or `target_date` is not a date."),
            403: OpenApiResponse(description="Viewer or collaborator, or a member editing another user's card."),
            404: OpenApiResponse(description="Card not found on this board or archived, or the field is not a dimension on this board."),
        },
    )
    @action(detail=True, methods=["put", "patch"], url_path=r"dimension-plans/(?P<field_pk>[0-9]+)")
    def dimension_plan(self, request, board_pk=None, pk=None, field_pk=None):
        """Replace (PUT, #1922) or change named parts of (PATCH, #3479) the card's plan for one dimension."""
        board, role = self._board_and_role()
        role = card_services.require_mutation_role(actor=request.user, board=board, role=role)
        field = get_object_or_404(
            CustomFieldDefinition, pk=field_pk, board=board, is_dimension=True,
        )
        partial = request.method == "PATCH"
        body = DimensionPlanWriteSerializer(data=request.data, context={"board": board}, partial=partial)
        body.is_valid(raise_exception=True)
        # A key the body leaves out is cleared by PUT and kept by PATCH.
        kept = card_services.UNCHANGED
        result = card_services.set_dimension_plan(
            actor=request.user, board=board, role=role, card_id=pk, field=field,
            owner=body.validated_data.get("owner", kept if partial else None),
            next_action=body.validated_data.get("next_action", kept if partial else ""),
            target_date=body.validated_data.get("target_date", kept if partial else None),
            render=self._refetch_card_data,
        )
        return Response(result.payload)

    @extend_schema(
        summary="List a card's manual blocks",
        description=(
            "Every manual block of the card, newest first, open or closed, with who "
            "blocked and unblocked it and `duration_seconds`. Readable by every board "
            "member, viewers included, like the card's other history."
        ),
        responses=CardBlockSerializer(many=True),
    )
    @action(detail=True, methods=["get"])
    def blocks(self, request, board_pk=None, pk=None):
        """Return the card's block history (#1149)."""
        board = self._board()
        # Archived cards included, like movements/activities: history stays
        # readable for a card that is no longer on the board.
        card = get_object_or_404(Card, pk=pk, board=board)
        rows = card.blocks.select_related("blocked_by", "unblocked_by")
        return Response(CardBlockSerializer(rows, many=True).data)

    _ARCHIVED_PAGE_SIZE = 50

    @extend_schema(
        summary="List archived cards for a board with offset pagination",
        # Paged by hand with a fixed page size, so offset is the only
        # parameter and no paginator publishes it (#1975).
        parameters=[OFFSET_QUERY_PARAMETER],
        responses={
            200: inline_serializer(
                name="ArchivedCardsPage",
                fields={
                    "count": serializers.IntegerField(),
                    "offset": serializers.IntegerField(),
                    "page_size": serializers.IntegerField(),
                    "results": CardSerializer(many=True),
                },
            ),
            400: OpenApiResponse(
                description='`offset` is above 2^62 (`{"detail": ..., "code": "invalid_query_param"}`).',
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    @action(detail=False, methods=["get"], url_path="archived")
    def archived(self, request, board_pk=None):
        """List archived cards for this board, newest first.

        Returns a paginated window of up to 50 cards.  Use the ``offset``
        query parameter to page through results; the response includes
        ``count``, ``offset``, ``page_size``, and ``results``.

        Read access is intentionally open to all board members including
        viewers — listing archived cards is a read operation, consistent with
        viewer access to all other read endpoints. Only archive/unarchive
        (write operations) are restricted to member+.
        """
        board = self._board()
        archived = Card.objects.filter(board=board, archived_at__isnull=False)
        offset = parse_offset(request)
        # Page over bare ids, then hydrate only those (#3356): _card_queryset's
        # per-card subqueries would otherwise run for every row OFFSET skips.
        # The order is card_board_archived_idx's, with id breaking ties between
        # cards archived at the same instant so pages never repeat or drop one.
        #
        # No window count on the page query (#2239, as #1961 did for the
        # movements history): it read the board's whole archived history to
        # serve 50 rows. A short page carries the total; a full one runs a
        # bare COUNT(*).
        page_ids, total = fetch_page_and_total(
            archived.order_by("-archived_at", "-id").values_list("pk", flat=True), offset, self._ARCHIVED_PAGE_SIZE,
        )
        # Pre-compute shared context values so CardSerializer does not call
        # _get_effective_member_ids() once per card instance (O(n) queries).
        member_ids = _get_effective_member_ids(board)
        assignable_ids = _get_assignable_member_ids(board)
        board_labels_qs = Label.objects.filter(board=board)
        # Still filtered to archived cards of this board: one restored between
        # the two reads is left out rather than listed as archived.
        by_id = {c.pk: c for c in _card_queryset(archived.filter(pk__in=page_ids))} if page_ids else {}
        page = [by_id[pk] for pk in page_ids if pk in by_id]
        serializer = CardSerializer(page, many=True, context=_with_parents({
            "request": request,
            "board": board,
            "_member_ids": member_ids,
            "_assignable_member_ids": assignable_ids,
            "_board_labels_qs": board_labels_qs,
        }, page, request.user, served_board=board))
        return Response({
            "count": total,
            "offset": offset,
            "page_size": self._ARCHIVED_PAGE_SIZE,
            "results": serializer.data,
        })

    def update(self, request, *args, **kwargs):
        """Update card fields, recording a CardActivity entry per changed field.

        The invariants — role allow-list, ownership gate, the #1106 rejection of
        a column/swimlane change, the activity diff, the assignee notification,
        the version bump and the deferred broadcast — all live in
        ``boards.services.cards.update_card``. This method parses the request and
        hands the serializer down as the validated-write callable.
        """
        board, role = self._board_and_role()
        # Checked before get_object() so that a caller without the role gets 403
        # rather than 404 on a card that does not exist. The rule still lives in
        # the service; only the ordering is the adapter's concern.
        card_services.require_mutation_role(actor=request.user, board=board, role=role)
        partial = kwargs.pop("partial", False)
        card = self.get_object()

        # request.data need not be a dict (a top-level JSON list, say). Normalize
        # so the service can test field presence with `in`; a non-dict body then
        # fails the serializer's own validation below, exactly as before.
        submitted = request.data if isinstance(request.data, dict) else {}

        def apply():
            serializer = self.get_serializer(card, data=request.data, partial=partial)
            serializer.is_valid(raise_exception=True)
            self.perform_update(serializer)

        result = card_services.update_card(
            actor=request.user,
            board=board,
            role=role,
            card=card,
            submitted=submitted,
            apply=apply,
            render=self._refetch_card_data,
            force=_force_requested(request),
            override_reason=_override_reason(request),
        )
        return Response(result.payload)

    @extend_schema(
        summary="Move a card to a new column, swimlane, or position",
        description=(
            "Moves a card, creating a CardMovement audit record when the column or "
            "swimlane changes. Enforces per-column and per-swimlane WIP/weight limits "
            "and optimistic concurrency control (OCC) via the optional `version` "
            "field. A swimlane limit is checked only when the move adds to the "
            "swimlane's counted total (a move between two counted columns of one "
            "swimlane never trips it); a column limit only when the column changes. "
            "This is the "
            "only endpoint that may change a card's `column`/`swimlane`/`position` — "
            "PATCH/PUT on the card detail endpoint rejects such changes with "
            "`use_move_endpoint`."
        ),
        parameters=[
            OpenApiParameter(
                name="force",
                type=OpenApiTypes.BOOL,
                location=OpenApiParameter.QUERY,
                required=False,
                description=(
                    "Board admins/site admins only: pass `true` to override a soft "
                    "WIP or weight limit (`wip_limit_exceeded` / `weight_limit_exceeded` / "
                    "`swimlane_wip_limit_exceeded` / `swimlane_weight_limit_exceeded`), or a "
                    "class limit (`class_wip_limit_exceeded`, #1103). "
                    "Ignored — the move is always blocked — when a hard WIP limit "
                    "applies (`wip_hard_blocked` / `swimlane_wip_hard_blocked` / "
                    "`class_wip_hard_blocked`)."
                ),
            ),
        ],
        request=inline_serializer(
            name="CardMove",
            fields={
                "column_id": serializers.IntegerField(),
                "swimlane_id": serializers.IntegerField(
                    required=False, allow_null=True,
                    help_text=(
                        "Since 1.3 (#2370): omitted or null keeps the card's current swimlane, "
                        "read under the move's lock, so a column-only move never sends back a "
                        "stale lane."
                    ),
                ),
                "position": serializers.IntegerField(
                    required=False, default=0,
                    help_text=(
                        "Zero-based target index within the destination column/swimlane cell. "
                        "Clamped: a negative value moves the card first, a value past the "
                        "end moves it last."
                    ),
                ),
                "version": serializers.IntegerField(
                    required=False, allow_null=True,
                    help_text=(
                        "OCC version the client last observed; omit to skip the conflict check. "
                        "A move without it can still return 409 version_conflict if the card keeps "
                        "changing concurrently while the server retries its lock."
                    ),
                ),
                "gates_passed": serializers.IntegerField(
                    required=False, min_value=0,
                    help_text=(
                        "Gated stages (#1102): the sub-column index the card should end in "
                        "on the target column (0 = first sub-column). Omitted: a move within "
                        "the column keeps the card's sub-column, a move into another column "
                        "starts it at 0. Sent: each gate crossed is passed or reopened, one "
                        "record per gate. Must be 0 on a column without sub-columns; an "
                        "invalid value is a 400 `invalid_gates_passed`."
                    ),
                ),
            },
        ),
        responses={
            200: inline_serializer(
                name="CardMoveResponse",
                fields={
                    "card": CardSerializer(),
                    "movement": CardMovementSerializer(required=False),
                    # Additive (#1102): present only when the move crossed a gate.
                    "gate_transitions": CardGateTransitionSerializer(many=True, required=False),
                },
            ),
            400: OpenApiResponse(
                description=(
                    "`version` or `position` was supplied but was not an integer; or "
                    "`invalid_gates_passed` (#1102): `gates_passed` is not an integer, is "
                    "negative, or is past the target column's last sub-column."
                ),
                response=inline_serializer(
                    name="CardMoveVersionTypeError",
                    fields={
                        "detail": serializers.CharField(),
                        "code": serializers.CharField(required=False),
                        "max_gates_passed": serializers.IntegerField(required=False),
                    },
                ),
            ),
            403: OpenApiResponse(
                description=(
                    "Moving a card assigned to another member requires Moderator/Admin "
                    "access (`permission_denied`), or a non-admin attempted to force past "
                    "a WIP/weight limit."
                ),
                response=inline_serializer(
                    name="CardMovePermissionDenied",
                    fields={"code": serializers.CharField(required=False), "detail": serializers.CharField()},
                ),
            ),
            404: OpenApiResponse(
                description=(
                    "The card, or the target column or swimlane (#1602), was deleted "
                    "concurrently."
                ),
            ),
            409: OpenApiResponse(
                description=(
                    "`version_conflict` — the card was modified since the client's version; "
                    "`wip_limit_exceeded` / `wip_hard_blocked` — target column is at its WIP "
                    "limit; `weight_limit_exceeded` — target column is at its weight limit; "
                    "`swimlane_wip_limit_exceeded` / `swimlane_wip_hard_blocked` / "
                    "`swimlane_weight_limit_exceeded` — the target swimlane is at its own "
                    "limit (#1150; adds `swimlane_name`, counts are the swimlane's); "
                    "`class_wip_limit_exceeded` / `class_wip_hard_blocked` — the target "
                    "column is at its limit for the card's class of service (#1103; adds "
                    "`class_name`, the count is that class's). The "
                    "strictest tripped limit is reported."
                ),
                response=inline_serializer(
                    name="CardMoveConflict",
                    fields={
                        "code": serializers.CharField(),
                        "detail": serializers.CharField(required=False),
                        "current_version": serializers.IntegerField(required=False),
                        "column_name": serializers.CharField(required=False),
                        "swimlane_name": serializers.CharField(required=False),
                        "class_name": serializers.CharField(required=False),
                        "current_count": serializers.IntegerField(required=False),
                        "wip_limit": serializers.IntegerField(required=False),
                        "current_weight": serializers.IntegerField(required=False),
                        "weight_limit": serializers.IntegerField(required=False),
                        "card_weight": serializers.IntegerField(required=False),
                    },
                ),
            ),
        },
    )
    @action(detail=True, methods=["post"])
    def move(self, request, board_pk=None, pk=None):
        """Move a card to a new column/swimlane/position, creating a CardMovement.

        Every invariant — the row locks and their order, WIP soft/hard and weight
        enforcement, the force-override authorization, OCC, source-cell
        compaction and target-cell shift — lives in
        ``boards.services.cards.move_card``, which also owns the transaction.
        This method only parses the request body and query string.

        Note there is no ``@transaction.atomic`` here any more: the service opens
        the transaction, and it must be the one to do so because the card row is read
        and then locked, together with its source and target cells, inside that
        transaction (#1522). Nothing in this method may issue a locking or
        mutating query before the call.
        """
        # A JSON body that parses to a non-mapping (a bare number/string/array/
        # null/bool — valid JSON, just not a JSON *object*) makes every
        # `request.data.get(...)` below raise AttributeError, uncaught, as an
        # unhandled 500 instead of the documented 400 (#1120 baseline finding —
        # schemathesis's negative-data fuzzing sends exactly this). DRF has no
        # built-in "request body must be an object" check for a bare
        # `request.data.get()` call the way a serializer's `is_valid()` would.
        #
        # The board, role and mutation-role check run first (#2225), as in
        # ``create`` (#2191) and ``update``: a viewer or non-member sending a
        # non-object body got this 400 where a valid body gets 403 or 404. The
        # board and role are cached per request and the check takes no lock, so
        # it adds no query and issues nothing ahead of the service's locks.
        board, role = self._board_and_role()
        card_services.require_mutation_role(actor=request.user, board=board, role=role)
        if not isinstance(request.data, dict):
            return Response(
                {"detail": "Request body must be a JSON object."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        def render(card, movement):
            # Re-fetch through _card_queryset so CardSerializer has every
            # prefetch populated — the instance the service holds was loaded for
            # locking and would otherwise trigger ~7 extra queries.
            #
            # A card hard-deleted between the move's write and this re-read
            # answers 404, not a bare DoesNotExist 500 (#1585). The movement
            # row itself survives a card delete since #1469 (card SET_NULL)
            # and vanishes only with its board. We are inside the service's atomic
            # block, so the raise rolls the move back and nothing is broadcast.
            try:
                data = {
                    "card": CardSerializer(
                        _card_queryset(Card.objects.filter(pk=card.pk)).get(),
                        context={"request": request, "board": board},
                    ).data
                }
                if movement is not None:
                    # Re-fetch with FK relations loaded so CardMovementSerializer does
                    # not issue separate queries for moved_by, card.uid and card.title.
                    movement = CardMovement.objects.select_related(
                        "moved_by", "card", "from_column", "to_column",
                        "from_swimlane", "to_swimlane",
                    ).get(pk=movement.pk)
                    data["movement"] = CardMovementSerializer(movement).data
            except (Card.DoesNotExist, CardMovement.DoesNotExist):
                raise CardNotFound() from None
            return data

        result = card_services.move_card(
            actor=request.user,
            board=board,
            role=role,
            card_id=pk,
            target_column_id=request.data.get("column_id"),
            target_swimlane_id=request.data.get("swimlane_id"),
            position=request.data.get("position", 0),
            # Passed raw: the service coerces it, so the "version must be an
            # integer" 400 lands after the role, lookup and assignment checks
            # exactly as it did before the extraction.
            expected_version=request.data.get("version"),
            force=_force_requested(request),
            override_reason=_override_reason(request),
            render=render,
            # Passed raw for the same reason as ``version`` (#1102).
            gates_passed=request.data.get("gates_passed"),
        )
        return Response(result.payload)

    @extend_schema(
        summary="List the movement history for a card",
        description=(
            "Newest first, as a bare array. Every movement by default; `limit`/`offset` "
            "(since 1.3) bound the read, with the total in `X-Total-Count`."
        ),
        parameters=_card_history_paging_parameters("movements"),
        responses={
            200: CardMovementSerializer(many=True),
            400: OpenApiResponse(
                description="A bad `limit` or an `offset` above 2^62 (`invalid_query_param`).",
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    @action(detail=True, methods=["get"])
    def movements(self, request, board_pk=None, pk=None):
        """Return the movement history for a card (opt-in paging, #2255)."""
        board = self._board()
        card = get_object_or_404(Card, pk=pk, board=board)
        movements = card.movements.select_related(
            "card", "from_column", "to_column", "from_swimlane", "to_swimlane", "moved_by"
        ).order_by("-moved_at", "-pk")
        return _card_history_response(
            request, movements,
            lambda rows: CardMovementSerializer(rows, many=True, context={"request": request}).data,
        )

    @extend_schema(
        summary="List a card's stays in each stage",
        description=(
            "Since 1.3. Every stay of the card in a column, oldest first, split where its "
            "swimlane changed, plus the times it was manually blocked. The card is in the last "
            "segment now when that one's `left_at` is null; an archived card's last stay ends "
            "when it was archived. `measured` is false when the history does not say how long "
            "the stay was, and `left_at` can then be null on an earlier segment too. `restored` "
            "is true where a recorded restore from the archive started the stay."
        ),
        responses={
            200: CardStageHistorySerializer,
            422: OpenApiResponse(
                description="The card has more movements than `ANALYTICS_MAX_MOVEMENTS` (`analytics_too_large`).",
            ),
            503: OpenApiResponse(
                description=(
                    "The request ran past the server's time limit (`ANALYTICS_MAX_SECONDS`; "
                    "`code: analytics_timeout`, no `Retry-After`)."
                ),
            ),
        },
    )
    @action(detail=True, methods=["get"], url_path="stage-history")
    def stage_history(self, request, board_pk=None, pk=None):
        """Return the card's stays per stage and its blocked spans (#1388). Same access as ``movements``."""
        board = self._board()
        card = get_object_or_404(Card, pk=pk, board=board)
        return Response(CardStageHistorySerializer(stage_history(board, card)).data)

    @extend_schema(
        summary="List field-change activity for a card",
        description=(
            "Newest first, as a bare array. Every activity by default; `limit`/`offset` "
            "(since 1.3) bound the read, with the total in `X-Total-Count`."
        ),
        parameters=_card_history_paging_parameters("activities"),
        responses={
            200: CardActivitySerializer(many=True),
            400: OpenApiResponse(
                description="A bad `limit` or an `offset` above 2^62 (`invalid_query_param`).",
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    @action(detail=True, methods=["get"])
    def activities(self, request, board_pk=None, pk=None):
        """Return the field-change activity log for a card (opt-in paging, #1963)."""
        board = self._board()
        card = get_object_or_404(Card, pk=pk, board=board)
        qs = card.activities.select_related("actor", "assigned_by").order_by("-created_at", "-pk")
        return _card_history_response(
            request, qs, lambda rows: CardActivitySerializer(rows, many=True).data,
        )

    # ---------------------------------------------------------------------------
    # Unified timeline endpoint (#746)
    # ---------------------------------------------------------------------------

    # Maps ?event_types filter group names to their concrete event_type values
    # in CardActivity. "move" is handled separately (CardMovement items).
    _TIMELINE_ACTIVITY_GROUPS = {
        # Since 1.3: edits (#3136) and deletions (#3137).
        "comment": ["comment_added", "comment_edited", "comment_deleted"],
        "field": [
            "priority_change", "weight_change", "assignee_change",
            "label_change", "title_change", "description_change", "due_date_change",
            # The typed Next action (#2893).
            "next_action_change",
            # Manual block state (#1149) is a field of the card.
            "blocked", "unblocked",
            # Since 1.3 (#3020): the open block's category.
            "block_category_changed",
            # Since 1.3 (#1842): the open block's "Waiting until" date.
            "block_until_changed",
            # Every custom field value change (#1921), dimension or not.
            "custom_field_changed",
            # Since 1.3 (#2703): dimension plan edits.
            "dimension_owner_changed", "dimension_next_action_changed",
            "dimension_target_date_changed",
            # Since 1.3 (#2452): a card extension's record was edited.
            "extension_edited",
        ],
        "checklist": [
            "checklist_item_added", "checklist_item_checked",
            "checklist_item_unchecked", "checklist_item_deleted",
            # #445 (architect R3b): per-item assignee and due-date changes.
            "checklist_item_assigned", "checklist_item_due_changed",
        ],
        # Since 1.3 (#2890): file edits and links share the files group.
        "attachment": [
            "attachment_added", "attachment_deleted", "attachment_changed",
            "reference_added", "reference_removed", "reference_changed",
        ],
        "system": [
            "archived", "reactivated",
            # Since 1.3 (#1104): cross-board parent/child link changes.
            "parent_linked", "parent_unlinked", "child_linked", "child_unlinked",
            # Since 1.3 (#2208): the other end's whole board was deleted.
            "children_removed_board_deleted", "parent_removed_board_deleted",
            # Since 1.3 (#2371): planned children.
            "planned_released", "needed_changed",
            # Since 1.3 (#1923): a limit overridden with force.
            "override_used",
            # Since 1.3 (#3137): same-board relations added or removed.
            "relation_added", "relation_removed",
        ],
    }
    # Every group timeline() accepts, as published in the schema (#1975).
    # Derived from the map above so the enum cannot drift from the validation.
    # "gate" (#2365) is CardGateTransition rows, like "move" a source of its own.
    _TIMELINE_EVENT_GROUPS = ["move", "gate", *_TIMELINE_ACTIVITY_GROUPS]

    @extend_schema(
        summary="Unified, paginated timeline of card movements and field-change activities",
        description=(
            "Entries are `kind: move` (a column or lane move), `kind: activity` (a "
            "field change, comment, checklist, attachment or system event) and, since "
            "1.3, `kind: gate` (a gate of a split stage passed or reopened without a "
            "movement: a move between sub-columns inside a stage, a stage-settings "
            "remap, or an imported row). A gate crossed as part of a column or lane "
            "move is not a separate entry; that move entry's `from_gates_passed`, "
            "`from_gates_open` and `to_gates_passed` describe it. Clients that do not "
            "know a `kind` should skip the entry."
        ),
        # All three are parsed by hand in timeline() below (#1975).
        parameters=[
            OpenApiParameter(
                name="limit",
                type=OpenApiTypes.INT,
                location=OpenApiParameter.QUERY,
                required=False,
                description=(
                    "Page size (default 50). Values above 200 are clamped to 200, a "
                    "negative value is treated as 0, and a non-integer value as the default."
                ),
            ),
            OFFSET_QUERY_PARAMETER,
            OpenApiParameter(
                name="event_types",
                type={"type": "array", "items": {"type": "string", "enum": _TIMELINE_EVENT_GROUPS}},
                location=OpenApiParameter.QUERY,
                required=False,
                style="form",
                explode=False,
                description=(
                    "Comma-separated filter groups. Omit to include every event type. "
                    "An unknown group is a 400."
                ),
            ),
            OpenApiParameter(
                name="include_counts",
                type=bool,
                location=OpenApiParameter.QUERY,
                required=False,
                description=(
                    "Since 1.3. `true` adds `counts`: the card's total per filter group, "
                    "ignoring `event_types`. Omit it to skip the aggregate queries."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="CardTimelinePage",
                fields={
                    "count": serializers.IntegerField(),
                    "next": serializers.CharField(allow_null=True),
                    "previous": serializers.CharField(allow_null=True),
                    "results": CardTimelineEntrySerializer(many=True),
                    # Additive and optional (#967): present only with
                    # ?include_counts=true, so clients must treat it as absent.
                    "counts": inline_serializer(
                        name="CardTimelineCounts",
                        fields={g: serializers.IntegerField() for g in _TIMELINE_EVENT_GROUPS},
                        required=False,
                    ),
                },
            ),
            400: OpenApiResponse(
                description=(
                    "`event_types` names an unknown group, or `offset` is above 2^62 "
                    '(`{"detail": ..., "code": "invalid_query_param"}`).'
                ),
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    @action(detail=True, methods=["get"])
    def timeline(self, request, board_pk=None, pk=None):
        """Return a unified, paginated timeline of card movements and field-change activities.

        Query params:
          event_types  Comma-separated filter groups: move, gate, comment, field,
                       checklist, attachment, system. Omit to include all events.
          limit        Page size (default 50, max 200).
          offset       Page offset (default 0).
          include_counts  "true" adds ``counts`` (per-group totals, #967).

        Response shape:
          { count, next, previous, results: [CardTimelineEntry, ...], counts? }

        Entries are sorted newest-first. Movements and activities are merged at the
        Python level because QuerySet.union() does not preserve per-model fields.

        Gate entries (#2365, ``kind: "gate"``) are a new entry kind, included when
        ``event_types`` is omitted because that has always meant "every event
        type", and not opt-in behind a new parameter: a 1.x client that names its
        groups gets exactly the response it got before, and one that omits them
        gets an entry ``kind`` it can skip (the envelope is unchanged and ``kind``
        was never a closed enum). Only gate rows with no ``movement`` are entries:
        a gate crossed by a column or lane move is that move's
        ``from_gates_passed``/``to_gates_passed``, and listing it twice would
        make History show one move as several. The rows are read through the
        card fetched under this board, the same object-level check the movements
        and activities use, so a card on a board the reader cannot open still 404s.
        """
        board = self._board()
        card = get_object_or_404(Card, pk=pk, board=board)

        # --- Parse pagination params ---
        try:
            # Clamp below at 0: a negative limit makes fetch_cap negative -> slice AssertionError (500).
            limit = max(0, min(int(request.query_params.get("limit", 50)), 200))
        except (TypeError, ValueError):
            limit = 50
        offset = parse_offset(request)

        # --- Parse optional event_types filter ---
        raw_types = request.query_params.get("event_types", "")
        requested_groups = [g.strip() for g in raw_types.split(",") if g.strip()] if raw_types else []

        # Validate: unknown group names are a client error, not a silent empty page.
        # "move" is handled separately from the activity group map; add it explicitly
        # so validation accepts it.
        valid_groups = set(self._TIMELINE_ACTIVITY_GROUPS.keys()) | {"move", "gate"}
        invalid = [g for g in requested_groups if g not in valid_groups]
        # ``{detail}`` since 1.1; ``code`` is added (#1832) so it matches every
        # other bad query parameter. Additive, so 1.1 clients reading
        # ``detail`` are unaffected.
        if invalid:
            raise CodedValidationError(
                INVALID_QUERY_PARAM,
                f"Invalid event_types: {', '.join(sorted(set(invalid)))}. "
                f"Valid groups: {', '.join(sorted(valid_groups))}.",
            )

        include_moves = not requested_groups or "move" in requested_groups
        include_gates = not requested_groups or "gate" in requested_groups

        # Collect activity event_type values for the requested groups
        activity_event_types: list[str] = []
        if not requested_groups:
            # All groups
            for values in self._TIMELINE_ACTIVITY_GROUPS.values():
                activity_event_types.extend(values)
        else:
            for group in requested_groups:
                if group in self._TIMELINE_ACTIVITY_GROUPS:
                    activity_event_types.extend(self._TIMELINE_ACTIVITY_GROUPS[group])

        # --- Find the page ---
        # Each source is ordered newest-first, so its top (offset+limit) rows
        # are guaranteed to contain every row that could appear on the requested
        # page. Only their (timestamp, id) keys are read and merged; the rows
        # themselves are loaded for the page alone (#3359), so a deep page does
        # not load every full row before it.
        fetch_cap = offset + limit

        # Each source is read plain from row 0 to fetch_cap; a short read is
        # the source's exact total, and only a full one runs a bare COUNT(*)
        # (#2239). The Window(Count) these replaced read the card's whole
        # history on every page (#798's round-trip saving cost more than it saved).
        if include_moves:
            move_keys, move_count = fetch_page_and_total(
                CardMovement.objects.filter(card=card)
                # Tie-broken (#2400): each page re-reads rows 0..fetch_cap, so
                # same-instant rows must come back in the same order every time.
                .order_by("-moved_at", "-id")
                .values_list("moved_at", "id"),
                0, fetch_cap,
            )
        else:
            move_count = 0
            move_keys = []

        if activity_event_types:
            activity_keys, activity_count = fetch_page_and_total(
                CardActivity.objects.filter(card=card, event_type__in=activity_event_types)
                .order_by("-created_at", "-id")
                .values_list("created_at", "id"),
                0, fetch_cap,
            )
        else:
            activity_count = 0
            activity_keys = []

        if include_gates:
            gate_keys, gate_count = fetch_page_and_total(
                CardGateTransition.objects.filter(card=card, movement__isnull=True)
                .order_by("-created_at", "-id")
                .values_list("created_at", "id"),
                0, fetch_cap,
            )
        else:
            gate_count = 0
            gate_keys = []

        total_count = move_count + activity_count + gate_count

        # Merged newest-first. The sort is stable, so entries of one instant stay
        # in this source order (move, gate, activity) and then newest id first.
        keys = [
            (ts, kind, pk)
            for kind, source in (("move", move_keys), ("gate", gate_keys), ("activity", activity_keys))
            for ts, pk in source
        ]
        keys.sort(key=lambda k: k[0], reverse=True)
        page_rank = {(kind, pk): rank for rank, (_, kind, pk) in enumerate(keys[offset: offset + limit])}

        def _page_rows(kind, queryset):
            ids = [pk for k, pk in page_rank if k == kind]
            return list(queryset.filter(pk__in=ids)) if ids else []

        page_movements = _page_rows("move", CardMovement.objects.filter(card=card).select_related("moved_by"))
        page_gates = _page_rows("gate", CardGateTransition.objects.filter(card=card).select_related("actor"))
        # assigned_by (#2594) is joined, not fetched per row.
        page_activities = _page_rows(
            "activity", CardActivity.objects.filter(card=card).select_related("actor", "assigned_by"),
        )

        # --- Build the page's entries ---
        raw_entries: list[dict] = []

        for m in page_movements:
            actor_obj = m.moved_by
            raw_entries.append({
                "id": m.id,
                "kind": "move",
                "ts": m.moved_at,
                "actor": actor_obj,
                "event_type": m.movement_type or "move",
                "imported_from_username": m.imported_from_username,
                "data": {
                    "id": m.id,
                    "from_column": m.from_column_id,
                    "from_column_name": m.from_column_name,
                    "to_column": m.to_column_id,
                    "to_column_name": m.to_column_name,
                    "from_swimlane": m.from_swimlane_id,
                    "from_swimlane_name": m.from_swimlane_name,
                    "to_swimlane": m.to_swimlane_id,
                    "to_swimlane_name": m.to_swimlane_name,
                    "moved_at": m.moved_at.isoformat(),
                    "movement_type": m.movement_type,
                    "notes": m.notes,
                    # Additive (#2365): the gate position the move recorded
                    # (#1102), null when neither column is a split stage.
                    "from_gates_passed": m.from_gates_passed,
                    "from_gates_open": m.from_gates_open,
                    "to_gates_passed": m.to_gates_passed,
                    # Additive (#2655): the Warn record, null unless the card
                    # entered a ``warn`` column with unmet requirements.
                    "entry_unmet": warn_record_items(m.entry_unmet),
                },
            })

        # Gate entries (#2365): ``data`` is the CardGateTransition REST shape
        # (security invariant Rule 10), serialized in one pass over rows whose
        # actor was select_related, so the page adds no per-row query.
        gate_data = CardGateTransitionSerializer(page_gates, many=True).data if page_gates else []
        for g, g_data in zip(page_gates, gate_data):
            raw_entries.append({
                "id": g.id,
                "kind": "gate",
                "ts": g.created_at,
                "actor": g.actor,
                "event_type": "gate_passed" if g.kind == CardGateTransition.Kind.PASS else "gate_reopened",
                "imported_from_username": g.imported_from_username,
                "data": g_data,
            })

        # Block durations for the unblocked entries (#1149): an `unblocked`
        # activity is written in the transaction that closes its CardBlock,
        # just after it, so it belongs to the latest block closed at or
        # before the activity's time. One query over this card's closed
        # blocks, only when the page has an unblocked entry.
        block_spans = []
        if any(a.event_type == CardActivity.EventType.UNBLOCKED for a in page_activities):
            block_spans = list(
                card.blocks.filter(unblocked_at__isnull=False)
                .order_by("unblocked_at")
                .values_list("blocked_at", "unblocked_at")
            )

        def _block_duration(activity):
            match = None
            for blocked_at, unblocked_at in block_spans:
                if unblocked_at > activity.created_at:
                    break
                match = (blocked_at, unblocked_at)
            if match is None:
                return None
            return max(0, int((match[1] - match[0]).total_seconds()))

        # The parent moves behind this page's planned releases (#2551), for the
        # parents this viewer can open; no query when the page has none.
        parent_moves = planned_children.release_moves_for_viewer(page_activities, request.user)

        for a in page_activities:
            actor_obj = a.actor
            data = {
                "event_type": a.event_type,
                "from_value": a.from_value,
                "to_value": a.to_value,
            }
            if a.event_type in _ITEM_TEXT_EVENT_TYPES:
                # Additive key (#2199), present only on checklist assignee and
                # due-date entries and custom_field_changed (#1921, the field
                # name); null on rows written before 1.3.
                data["item_text"] = a.item_text
            if a.event_type == CardActivity.EventType.OVERRIDE_USED:
                # Additive key (#2594), present only on override_used entries:
                # who assigned the card on an assignee override, in the slim
                # shape ``actor`` uses. Null on admin overrides, on rows
                # written before it existed, on imported rows and once the
                # assigner's account is deleted; History then names no one.
                data["assigned_by"] = (
                    BoardUserSerializer(a.assigned_by).data if a.assigned_by_id and a.assigned_by else None
                )
                # Additive key (#2571): the column the override applied to, null on
                # rows written before it existed.
                data["column_name"] = a.column_name
            if a.event_type == CardActivity.EventType.UNBLOCKED:
                # Additive key (#1149), present only on unblocked entries;
                # null when no closed block matches (e.g. an imported entry
                # whose block history was not imported).
                data["block_duration_seconds"] = _block_duration(a)
            if a.event_type == CardActivity.EventType.PLANNED_RELEASED:
                # Additive key (#2551), present only on planned_released
                # entries. Null for every reason alike, a parent this viewer
                # cannot open included (Rule 19).
                data["parent_move"] = parent_moves.get(a.pk)
            raw_entries.append({
                "id": a.id,
                "kind": "activity",
                "ts": a.created_at,
                "actor": actor_obj,
                "event_type": a.event_type,
                "imported_from_username": a.imported_from_username,
                "data": data,
            })

        # --- Back into the merged order ---
        page = sorted(raw_entries, key=lambda e: page_rank[e["kind"], e["id"]])

        # --- Build next/previous URLs ---
        base_url = request.build_absolute_uri(request.path)
        query_base = {}
        if raw_types:
            query_base["event_types"] = raw_types
        query_base["limit"] = limit

        def _page_url(new_offset: int) -> str | None:
            if new_offset < 0 or new_offset >= total_count:
                return None
            params = {**query_base, "offset": new_offset}
            return f"{base_url}?{urlencode(params)}"

        next_url = _page_url(offset + limit)
        previous_url = _page_url(offset - limit) if offset > 0 else None

        serializer = CardTimelineEntrySerializer(page, many=True)
        body = {
            "count": total_count,
            "next": next_url,
            "previous": previous_url,
            "results": serializer.data,
        }
        if request.query_params.get("include_counts", "").lower() == "true":
            body["counts"] = self._timeline_group_counts(
                card,
                move_count if include_moves else None,
                gate_count if include_gates else None,
            )
        return Response(body)

    def _timeline_group_counts(self, card, move_count, gate_count=None):
        """Per-group totals for the card sheet's History filter (#967).

        Independent of ``event_types`` on purpose: a toggled-off group still
        shows its count, and the History tab label is the sum. Activities
        whose type is in no group are left out, as the timeline leaves them
        out, so the sum equals the unfiltered ``count``. ``move_count`` and
        ``gate_count`` are reused when the page already computed them (that
        group was included); ``gate`` counts the same movement-less rows the
        page lists (#2365).
        """
        group_of = {
            event_type: group
            for group, event_types in self._TIMELINE_ACTIVITY_GROUPS.items()
            for event_type in event_types
        }
        counts = dict.fromkeys(self._TIMELINE_EVENT_GROUPS, 0)
        counts["move"] = (
            move_count if move_count is not None
            else CardMovement.objects.filter(card=card).count()
        )
        counts["gate"] = (
            gate_count if gate_count is not None
            else CardGateTransition.objects.filter(card=card, movement__isnull=True).count()
        )
        rows = (
            CardActivity.objects.filter(card=card, event_type__in=group_of)
            .values("event_type")
            .annotate(n=Count("id"))
            .order_by()
        )
        for row in rows:
            counts[group_of[row["event_type"]]] += row["n"]
        return counts

    @extend_schema(
        summary="List comments on a card",
        description=(
            "Oldest first, as a bare array. Every comment by default; `limit`/`offset` "
            "(since 1.3) bound the read, with the total in `X-Total-Count`."
        ),
        methods=["GET"],
        parameters=_card_history_paging_parameters("comments"),
        responses={
            200: CardCommentSerializer(many=True),
            400: OpenApiResponse(
                description="A bad `limit` or an `offset` above 2^62 (`invalid_query_param`).",
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    @extend_schema(
        summary="Add a comment on a card",
        description="Also parses @mentions in the comment body and notifies mentioned board members.",
        methods=["POST"],
        request=CardCommentSerializer,
        responses={
            201: CardCommentSerializer,
            400: OpenApiResponse(
                description=(
                    "Invalid body, or the card already holds `COMMENT_MAX_PER_CARD` comments "
                    "(default 1000; `code`: `comment_quota_exceeded`, since 1.3). Nothing is stored."
                ),
            ),
            403: OpenApiResponse(
                description="Viewers cannot comment (collaborators and above may).",
                response=inline_serializer(name="CommentViewerDenied", fields={"detail": serializers.CharField()}),
            ),
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
        },
    )
    @action(detail=True, methods=["post", "get"])
    def comments(self, request, board_pk=None, pk=None):
        """List or add comments on a card; POST also handles @mention notifications."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card, pk=pk, board=board)
        if request.method == "GET":
            qs = card.comments.select_related("author").order_by("created_at", "pk")
            return _card_history_response(
                request, qs, lambda rows: CardCommentSerializer(rows, many=True).data,
            )
        # Collaborators are intentionally allowed to comment on cards; viewers
        # are not. See docs/features/rbac/roles.md permission table.
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        serializer = CardCommentSerializer(data=request.data, context={"request": request, "card": card})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            # Hold the card row for the whole write (#1587): a delete that
            # committed first answers 404 here; one that starts later waits.
            card_services.lock_card_for_annotation_write(card.pk)
            # Counted under the card lock, before the insert (#2376).
            refused = _per_card_cap_error(
                CardComment.objects.filter(card_id=card.pk), "COMMENT_MAX_PER_CARD",
                COMMENT_QUOTA_EXCEEDED,
                "This card already has the maximum of {cap} comments.",
            )
            if refused is not None:
                return refused
            comment = serializer.save(card=card, author=request.user)
            CardActivity.objects.create(
                card=card, event_type=CardActivity.EventType.COMMENT_ADDED,
                from_value="", to_value="", actor=request.user,
            )
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
            # Parse @username mentions and notify each mentioned board member.
            # Comments don't need a re-notification guard — each comment is a new event.
            member_ids = self._board_context()["member_ids"]
            mentioned_usernames = extract_mentions(comment.body, comment.body_format)
            mentioned_ids = set()
            if mentioned_usernames:
                # Materialized: the ids feed the watcher exclusion below.
                member_users = list(
                    User.objects.filter(
                        username__in=mentioned_usernames,
                        pk__in=member_ids,
                        notif_mentioned=True,
                    ).exclude(pk=request.user.pk)
                )
                mentioned_ids = {u.pk for u in member_users}
                create_notifications(
                    [
                        Notification(
                            recipient=u,
                            actor=request.user,
                            action_type=Notification.ActionType.MENTIONED,
                            verb=quoted_card_verb(f"{request.user.username} mentioned you in", card.title),
                            card=card,
                            board=board,
                            # Links open the Comments tab for this one (#2203).
                            mention_source=Notification.MentionSource.COMMENT,
                        )
                        for u in member_users
                    ],
                    # The comment body is not reachable from the Notification row
                    # (no FK), so a delivery backend that wants to quote the
                    # mention has to be handed it here.
                    context={
                        "source": "comment",
                        "comment_id": comment.pk,
                        "comment_body": comment.body,
                        # #2896: "plain" or "markdown", so a backend can
                        # render the body the way the board does.
                        "comment_body_format": comment.body_format,
                    },
                )
            # Notify the card's implicit watchers (creator + assignee, #1277).
            # Intersecting with member_ids is the access check: a creator or
            # assignee who has since lost board access must not keep receiving
            # the card's comments. A user @mentioned in this same comment already
            # got the more specific MENTIONED row, so they are not told twice.
            # mentioned_ids only holds mentions that produced a row, so a watcher
            # who opted out of mention notifications still gets COMMENT_ADDED.
            watcher_ids = card_watcher_ids(card) & set(member_ids)
            if watcher_ids:
                watchers = (
                    User.objects.filter(
                        pk__in=watcher_ids,
                        notif_comment_added=True,
                        is_active=True,
                    )
                    .exclude(pk=request.user.pk)
                    .exclude(pk__in=mentioned_ids)
                )
                create_notifications(
                    [
                        Notification(
                            recipient=u,
                            actor=request.user,
                            action_type=Notification.ActionType.COMMENT_ADDED,
                            verb=quoted_card_verb(f"{request.user.username} commented on", card.title),
                            card=card,
                            board=board,
                        )
                        for u in watchers
                    ],
                    context={
                        "comment_id": comment.pk, "comment_body": comment.body,
                        "comment_body_format": comment.body_format,  # #2896
                    },
                )
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"comments/(?P<comment_pk>[0-9]+)")
    def delete_comment(self, request, board_pk=None, pk=None, comment_pk=None):
        """Delete a comment. Non-moderator members and collaborators may only delete their own."""
        board, role = self._board_and_role()
        # Collaborators may delete their own comments; viewers may not.
        # See docs/features/rbac/roles.md permission table.
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        card = get_object_or_404(Card, pk=pk, board=board)
        comment = get_object_or_404(CardComment, pk=comment_pk, card=card)
        # Ownership gate: members and collaborators may only delete their own
        # comments unless the member has the moderator entitlement (#362).
        if comment.author_id != request.user.id:
            if not _can_modify_others_content(board, role, request.user):
                return Response(
                    {"detail": "You can only delete your own comments."},
                    status=status.HTTP_403_FORBIDDEN,
                )
        with transaction.atomic():
            # Hold the card row (#1587): the history row below is a child of
            # the card, so a delete that committed first answers 404 here.
            card_services.lock_card_for_write(card.pk)
            comment.delete()
            # #3137: the row records that a comment was removed, never its
            # body (from/to stay blank), so deleting a comment still removes
            # its words from everything a board member can read.
            CardActivity.objects.create(
                card=card, event_type=CardActivity.EventType.COMMENT_DELETED,
                from_value="", to_value="", actor=request.user,
            )
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(
        summary="Edit your own comment on a card",
        description=(
            "Since 1.3 (#3136). Replaces the comment's `body` and sets `edited_at`. Only the "
            "comment's author may edit it, with the role needed to post (collaborator and "
            "above); the moderator entitlement does not extend to editing someone else's "
            "words. Records a `comment_edited` history entry and broadcasts `card.updated`. "
            "Users @mentioned in the new body who were not mentioned before are notified; "
            "nobody else is, and card watchers are not re-notified. An unchanged body is a "
            "no-op that returns the comment as stored."
        ),
        request=CardCommentSerializer,
        responses={
            200: CardCommentSerializer,
            400: OpenApiResponse(description="Missing, blank or over-long `body`."),
            403: OpenApiResponse(
                description="Not the comment's author, or a viewer.",
                response=inline_serializer(name="CommentEditDenied", fields={"detail": serializers.CharField()}),
            ),
            404: OpenApiResponse(description="No such comment on this card, or the card is archived (since 1.3)."),
        },
    )
    @delete_comment.mapping.patch
    def edit_comment(self, request, board_pk=None, pk=None, comment_pk=None):
        """Edit a comment's body. Author only (#3136)."""
        board, role = self._board_and_role()
        # Same role rule as posting a comment: collaborators and above.
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        card = get_object_or_404(Card, pk=pk, board=board)
        comment = get_object_or_404(CardComment, pk=comment_pk, card=card)
        # Object-level ownership: only the author. Unlike delete, there is no
        # moderator override: a moderator may remove a comment, but putting
        # words in someone else's name is not moderation. A comment whose
        # author account was deleted (author_id NULL) is editable by nobody;
        # the comparison is against a concrete id so NULL never matches.
        if comment.author_id is None or comment.author_id != request.user.id:
            return Response(
                {"detail": "You can only edit your own comments."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = CardCommentSerializer(comment, data=request.data, context={"request": request, "card": card})
        serializer.is_valid(raise_exception=True)
        new_body = serializer.validated_data["body"]
        # #2896: omitted keeps the stored format (an older client's edit).
        new_format = serializer.validated_data.get("body_format")
        # The format the serializer just checked the body against: the
        # request's, else the one stored when the comment was read above.
        validated_format = new_format or comment.body_format
        with transaction.atomic():
            card_services.lock_card_for_annotation_write(card.pk)
            # Re-read under the card lock: a concurrent delete or edit that
            # committed first decides what "the old body" is, so a mention is
            # never notified twice by two racing edits.
            comment = get_object_or_404(CardComment.objects.select_related("author"), pk=comment.pk, card=card)
            # The author check again on the locked read: an account deleted in
            # between (author_id now NULL) must not edit as its former self.
            if comment.author_id is None or comment.author_id != request.user.id:
                return Response(
                    {"detail": "You can only edit your own comments."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            old_body = comment.body
            old_format = comment.body_format
            new_format = new_format or old_format
            # The stored format can change between the serializer's check and
            # this locked read: the author's own concurrent edit made the
            # comment Markdown. The body was then checked as plain text, which
            # checks nothing, and would be stored as Markdown. Check it here
            # against the format it is stored with. Raising rolls the
            # transaction back; nothing has been written yet.
            if new_format == CardComment.BodyFormat.MARKDOWN and validated_format != new_format:
                errors = comment_body_errors(new_body, card)
                if errors:
                    raise serializers.ValidationError({"body": errors})
            if new_body == old_body and new_format == old_format:
                return Response(CardCommentSerializer(comment).data)
            comment.body = new_body
            comment.body_format = new_format
            comment.edited_at = timezone.now()
            comment.save(update_fields=["body", "body_format", "edited_at", "updated_at"])
            CardActivity.objects.create(
                card=card, event_type=CardActivity.EventType.COMMENT_EDITED,
                from_value="", to_value="", actor=request.user,
            )
            card_data = self._refetch_card_data(card)
            _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
            # Only users the edit newly mentions: fixing a typo must not
            # re-notify anyone the original comment already reached (#3136).
            added_mentions = set(extract_mentions(new_body, new_format)) - set(extract_mentions(old_body, old_format))
            if added_mentions:
                member_ids = self._board_context()["member_ids"]
                member_users = list(
                    User.objects.filter(
                        username__in=added_mentions,
                        pk__in=member_ids,
                        notif_mentioned=True,
                    ).exclude(pk=request.user.pk)
                )
                create_notifications(
                    [
                        Notification(
                            recipient=u,
                            actor=request.user,
                            action_type=Notification.ActionType.MENTIONED,
                            verb=quoted_card_verb(f"{request.user.username} mentioned you in", card.title),
                            card=card,
                            board=board,
                            mention_source=Notification.MentionSource.COMMENT,
                        )
                        for u in member_users
                    ],
                    context={
                        "source": "comment",
                        "comment_id": comment.pk,
                        "comment_body": comment.body,
                        # #2896: "plain" or "markdown", so a backend can
                        # render the body the way the board does.
                        "comment_body_format": comment.body_format,
                    },
                )
        return Response(CardCommentSerializer(comment).data)

    @extend_schema(
        summary="List attachments on a card",
        description=(
            "Newest first, as a bare array. Every attachment by default; `limit`/`offset` "
            "(since 1.3) bound the read, with the total in `X-Total-Count`."
        ),
        methods=["GET"],
        parameters=_card_history_paging_parameters("attachments"),
        responses={
            200: CardAttachmentSerializer(many=True),
            400: OpenApiResponse(
                description="A bad `limit` or an `offset` above 2^62 (`invalid_query_param`).",
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
        },
    )
    @extend_schema(
        summary="Upload an attachment to a card",
        description=(
            "Multipart upload, max 10 MB by default (`MAX_UPLOAD_SIZE_BYTES`), validated by MIME type "
            "against an allowlist and by magic bytes against the declared type. Since 1.3 a card holds "
            "at most `ATTACHMENT_MAX_PER_CARD` files (default 100) and `ATTACHMENT_MAX_BYTES_PER_CARD` "
            "bytes (default 1 GiB), and uploads have their own per-user rate limit "
            "(`ATTACHMENT_THROTTLE_UPLOAD_RATE`, default 120/hour). An operator may also cap the file bytes "
            "stored on one board (`ATTACHMENT_MAX_BYTES_PER_BOARD`) and on the whole site "
            "(`ATTACHMENT_MAX_BYTES_PER_INSTANCE`); both are off by default."
        ),
        methods=["POST"],
        request={"multipart/form-data": inline_serializer(name="CardAttachmentUpload", fields={
            "file": serializers.FileField(),
            "title": serializers.CharField(max_length=200, required=False, allow_blank=True),
            "description": serializers.CharField(max_length=500, required=False, allow_blank=True),
            "source": serializers.ChoiceField(choices=CardAttachment.Source.choices, required=False),
        })},
        responses={
            201: CardAttachmentSerializer,
            400: OpenApiResponse(
                description=(
                    "No file provided, file too large, file type not allowed, content that does not match "
                    "the declared type, or a per-card quota reached (`code`: `attachment_quota_exceeded`, "
                    "since 1.3; nothing is stored), or the board's or site's storage budget reached "
                    "(`code`: `board_storage_quota_exceeded` or `instance_storage_quota_exceeded`, since 1.3; "
                    "nothing is stored), or an inline image (`source` `description` or `comment`) over 40 "
                    "megapixels or whose metadata could not be removed, or a non-image file with an inline "
                    "`source` (`code`: `inline_image_rejected`, since 1.3; nothing is stored)."
                ),
                response=inline_serializer(
                    name="CardAttachmentUploadError",
                    fields={"code": serializers.CharField(required=False), "detail": serializers.CharField()},
                ),
            ),
            429: OpenApiResponse(description="Upload rate limit exceeded (`attachment_upload` scope, since 1.3)."),
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
            403: OpenApiResponse(
                description="Viewers cannot upload attachments, or uploads are disabled site-wide.",
                response=inline_serializer(
                    name="CardAttachmentUploadDenied",
                    fields={"code": serializers.CharField(required=False), "detail": serializers.CharField()},
                ),
            ),
        },
    )
    @action(detail=True, methods=["get", "post"], url_path="attachments")
    def attachments(self, request, board_pk=None, pk=None):
        """List attachments on a card or upload a new one (max 10 MB)."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card, pk=pk, board=board)

        if request.method == "GET":
            qs = card.attachments.select_related("uploaded_by").order_by("-uploaded_at", "-pk")
            return _card_history_response(
                request, qs,
                lambda rows: CardAttachmentSerializer(rows, many=True, context={"request": request}).data,
            )

        # Collaborators are intentionally allowed to upload attachments;
        # viewers are not. See docs/features/rbac/roles.md permission table.
        denied = _annotation_denied(role)
        if denied is not None:
            return denied

        # Check instance-wide feature toggle. This applies to all users
        # including admins — disabling uploads halts all new uploads.
        if not get_uploads_enabled():
            return Response(
                {"code": "feature_disabled", "detail": "File uploads are disabled by the site administrator."},
                status=status.HTTP_403_FORBIDDEN,
            )

        file = request.FILES.get("file")
        if not file:
            return Response({"detail": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)
        # Optional details since 1.3 (#2890): title, description, source.
        meta = CardAttachmentUploadMetaSerializer(data={
            k: request.data[k] for k in ("title", "description", "source") if k in request.data
        })
        meta.is_valid(raise_exception=True)

        max_size = getattr(django_settings, "MAX_UPLOAD_SIZE", 10 * 1024 * 1024)
        if file.size > max_size:
            return Response(
                {"detail": f"File too large. Maximum size is {max_size // (1024 * 1024)} MB."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Validate MIME type and magic bytes against the allowlist.  This must
        # happen before the file is saved to storage so that an invalid upload
        # never touches the filesystem or object store.
        mime_error = _validate_upload_mime(file)
        if mime_error:
            # Log every rejection so an active probe (many failures from one user
            # or one IP) can be distinguished from benign user errors during an
            # incident review.  The filename is intentionally omitted — it can
            # contain PII supplied by the uploader (#923).
            logger.warning(
                "Attachment upload rejected: declared_type=%s board=%s card=%s user=%s reason=%s",
                getattr(file, "content_type", None),
                board.id,
                card.id,
                request.user.id,
                mime_error,
            )
            return Response({"detail": mime_error}, status=status.HTTP_400_BAD_REQUEST)

        # Inline images (#2896, owner rulings 7 and 8 on #2887): an image
        # uploaded for the description or a comment is shown inline, so its
        # location and camera metadata are removed and its size is capped
        # before anything is stored. A file the stripper cannot read is
        # refused, never stored with its metadata.
        source = meta.validated_data.get("source", CardAttachment.Source.UPLOAD)
        declared_type = (file.content_type or "").split(";")[0].strip().lower()
        # The stripper goes by the declared type, but the web client and the
        # media view show a file inline by its stored name's extension (#3268):
        # an image name declared as another type would be shown unstripped.
        if source in inline_images.INLINE_SOURCES:
            type_error = inline_images.inline_type_error(_sanitize_attachment_filename(file.name), declared_type)
            if type_error:
                logger.warning(
                    "Inline image upload rejected: declared_type=%s board=%s card=%s user=%s reason=type",
                    declared_type, board.id, card.id, request.user.id,
                )
                return Response(
                    {"code": "inline_image_rejected", "detail": type_error},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        # Only inline image types get here for an inline source; the sanitizer
        # refuses any other, so nothing is stored unstripped (#3310).
        if source in inline_images.INLINE_SOURCES:
            file.seek(0)
            try:
                cleaned = inline_images.sanitize_inline_image(file.read(), declared_type)
            except inline_images.InlineImageError as exc:
                logger.warning(
                    "Inline image upload rejected: declared_type=%s board=%s card=%s user=%s",
                    declared_type, board.id, card.id, request.user.id,
                )
                return Response(
                    {"code": "inline_image_rejected", "detail": str(exc)},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            file = SimpleUploadedFile(file.name, cleaned, content_type=declared_type)

        # Wrap create + broadcast in an atomic block so that on_commit only fires
        # after both the CardAttachment row and the serialized card_data are
        # consistent.  Without this, on_commit fires immediately on Django's
        # default ATOMIC_REQUESTS=False configuration, which can broadcast a
        # partial card state if the serializer raises after the row is saved.
        # Hashed before the transaction, so reading up to MAX_UPLOAD_SIZE bytes
        # never extends the time the card row stays locked.
        digest = hashlib.sha256()
        for chunk in file.chunks():
            digest.update(chunk)
        file.seek(0)
        with transaction.atomic():
            # Card row lock before the insert (#1587) — see lock_card_for_write.
            # An archived card takes no new attachment (#1957).
            card_services.lock_card_for_annotation_write(card.pk)
            # Per-card quotas (#2007), read under that lock so concurrent
            # uploads to one card are counted one after the other.
            over_quota = _attachment_quota_error(card.pk, file.size)
            if over_quota is not None:
                return over_quota
            # Per-board and instance-wide storage budgets (#2418), after the
            # card lock (lock order: card row -> budget locks); the budget
            # locks are held until this block commits the new row.
            over_budget = storage_budget.storage_budget_refusal(board.id, file.size)
            if over_budget is not None:
                return Response(over_budget.as_body(), status=status.HTTP_400_BAD_REQUEST)
            filename = _sanitize_attachment_filename(file.name)
            title = (meta.validated_data.get("title") or "").strip() or None
            attachment = CardAttachment.objects.create(
                card=card,
                file=file,
                title=None if title == filename else title,
                description=meta.validated_data.get("description", ""),
                source=meta.validated_data.get("source", CardAttachment.Source.UPLOAD),
                content_sha256=digest.hexdigest(),
                # Sanitize filename for safe use in Content-Disposition headers.
                # get_valid_filename() removes path traversal characters and
                # replaces spaces/special chars. We additionally strip CR, LF,
                # and null bytes which can inject extra headers or terminate the
                # header value early if the browser sends a crafted filename.
                filename=filename,
                size=file.size,
                uploaded_by=request.user,
            )
            # Attachment history (#1909, delivered by #2890).
            _record_item_activity(
                card, CardActivity.EventType.ATTACHMENT_ADDED, attachment.title or filename, request.user,
                to_value=attachment.title or filename,
            )
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        serializer = CardAttachmentSerializer(attachment, context={"request": request})
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"attachments/(?P<attachment_pk>[0-9]+)")
    def delete_attachment(self, request, board_pk=None, pk=None, attachment_pk=None):
        """Delete an attachment and its underlying file from storage."""
        board, role = self._board_and_role()
        # Collaborators may delete their own attachments; viewers may not.
        # See docs/features/rbac/roles.md permission table.
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        card = get_object_or_404(Card, pk=pk, board=board)
        attachment = get_object_or_404(CardAttachment, pk=attachment_pk, card=card)
        # Ownership gate: members and collaborators may only delete their own
        # attachments unless the member has the moderator entitlement (#362).
        # This mirrors the ownership check on delete_comment.
        if attachment.uploaded_by != request.user:
            if not _can_modify_others_content(board, role, request.user):
                return Response(
                    {"detail": "You can only delete your own attachments."},
                    status=status.HTTP_403_FORBIDDEN,
                )
        with transaction.atomic():
            # The file is removed after commit by the CardAttachment post_delete
            # receiver, so a refetch 404 (card deleted concurrently, #1584) rolls
            # the row back and the file survives with it.
            card_services.lock_card_for_write(card.pk)
            # Re-read under the lock (#2890): a concurrent DELETE that won the
            # lock already removed it, so this one 404s with no second history
            # row or frame, and the history title is the committed one.
            attachment = get_object_or_404(CardAttachment.objects.select_for_update(), pk=attachment_pk, card=card)
            _record_item_activity(
                card, CardActivity.EventType.ATTACHMENT_DELETED,
                attachment.title or attachment.filename, request.user,
                from_value=attachment.title or attachment.filename,
            )
            attachment.delete()
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(
        summary="Edit a file's title, description or pin",
        description=(
            "Since 1.3 (#2890). Every key optional. `pinned` sets `pinned_at` to now or null. "
            "A blank `title`, or one equal to the file name, stores no title (the list shows the "
            "file name). Pinning needs an annotation role; editing someone else's file also needs "
            "moderator rights. `url` is refused: replace a file by uploading a new one."
        ),
        request=CardItemPatchSerializer,
        responses={
            200: CardAttachmentSerializer,
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
        },
    )
    @delete_attachment.mapping.patch
    def patch_attachment(self, request, board_pk=None, pk=None, attachment_pk=None):
        """Edit a file's details (#2890)."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card, pk=pk, board=board)
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        attachment = get_object_or_404(CardAttachment, pk=attachment_pk, card=card)
        body = CardItemPatchSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        if "url" in data:
            return Response(
                {"url": ["A file has no link to edit. Upload a new file to replace it."]},
                status=status.HTTP_400_BAD_REQUEST,
            )
        refused = _item_patch_refused(attachment, attachment.uploaded_by_id, data, board, role, request.user)
        if refused is not None:
            return refused
        with transaction.atomic():
            card_services.lock_card_for_annotation_write(card.pk)
            attachment = get_object_or_404(
                CardAttachment.objects.select_related("uploaded_by").select_for_update(of=("self",)),
                pk=attachment_pk, card=card,
            )
            changes, fields = _apply_item_patch(attachment, data, timezone.now())
            if fields:
                attachment.save(update_fields=fields)
                for part, old, new in changes:
                    _record_item_activity(
                        card, CardActivity.EventType.ATTACHMENT_CHANGED,
                        attachment.title or attachment.filename, request.user,
                        from_value=f"{part}: {old}", to_value=f"{part}: {new}",
                    )
                card_data = self._refetch_card_data(card)
                _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        return Response(CardAttachmentSerializer(attachment, context={"request": request}).data)

    @extend_schema(
        summary="List the links on a card",
        description="Since 1.3 (#2890). Oldest first, as a bare array; at most `REFERENCE_MAX_PER_CARD`.",
        methods=["GET"],
        responses={200: CardReferenceSerializer(many=True)},
    )
    @extend_schema(
        summary="Add a link to a card",
        description=(
            "Since 1.3 (#2890). `url` must be an absolute http(s) URL with a host and no credentials; "
            "`title` is required. Nothing is fetched from the URL. A card holds at most "
            "`REFERENCE_MAX_PER_CARD` links (default 100)."
        ),
        methods=["POST"],
        request=CardReferenceSerializer,
        responses={
            201: CardReferenceSerializer,
            400: OpenApiResponse(
                description="Invalid body, or the card is at its link cap (`code`: `reference_quota_exceeded`).",
            ),
            403: OpenApiResponse(description="Viewers cannot add links."),
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
        },
    )
    @action(detail=True, methods=["get", "post"], url_path="references")
    def references(self, request, board_pk=None, pk=None):
        """List or add links on a card (#2890)."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card, pk=pk, board=board)
        if request.method == "GET":
            qs = card.references.select_related("created_by").order_by("created_at", "pk")
            return Response(CardReferenceSerializer(qs, many=True).data)
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        serializer = CardReferenceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        pinned = serializer.validated_data.pop("pinned", False)
        with transaction.atomic():
            # Counted under the card lock, before the insert, so two concurrent
            # adds cannot both take the last slot (#2376 pattern).
            card_services.lock_card_for_annotation_write(card.pk)
            refused = _per_card_cap_error(
                CardReference.objects.filter(card_id=card.pk), "REFERENCE_MAX_PER_CARD",
                REFERENCE_QUOTA_EXCEEDED,
                "This card already has the maximum of {cap} links. Remove one to add another.",
            )
            if refused is not None:
                return refused
            last = CardReference.objects.filter(card_id=card.pk).order_by("-position").values_list("position", flat=True).first()
            reference = serializer.save(
                card=card, created_by=request.user,
                position=0 if last is None else last + 1,
                pinned_at=timezone.now() if pinned else None,
            )
            _record_item_activity(
                card, CardActivity.EventType.REFERENCE_ADDED, reference.title, request.user, to_value=reference.title,
            )
            card_data = self._refetch_card_data(card)
            _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        return Response(CardReferenceSerializer(reference).data, status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="Edit a link on a card",
        description=(
            "Since 1.3 (#2890). Every key optional; `pinned` sets `pinned_at` to now or null. "
            "Pinning needs an annotation role; editing someone else's link also needs moderator rights."
        ),
        methods=["PATCH"],
        request=CardItemPatchSerializer,
        responses={
            200: CardReferenceSerializer,
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
        },
    )
    @extend_schema(
        summary="Remove a link from a card",
        description="Since 1.3 (#2890). Final: there is no restore. Removing someone else's link needs moderator rights.",
        methods=["DELETE"],
        responses={204: None},
    )
    @action(detail=True, methods=["patch", "delete"], url_path=r"references/(?P<reference_pk>[0-9]+)")
    def reference_detail(self, request, board_pk=None, pk=None, reference_pk=None):
        """Edit or remove a link on a card (#2890)."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card, pk=pk, board=board)
        denied = _annotation_denied(role)
        if denied is not None:
            return denied
        reference = get_object_or_404(CardReference, pk=reference_pk, card=card)
        if request.method == "DELETE":
            if reference.created_by_id != request.user.id and not _can_modify_others_content(board, role, request.user):
                return Response(
                    {"detail": "You can only remove your own links."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            with transaction.atomic():
                card_services.lock_card_for_write(card.pk)
                # Re-read under the lock, as for attachments: a lost race 404s.
                reference = get_object_or_404(CardReference.objects.select_for_update(), pk=reference_pk, card=card)
                _record_item_activity(
                    card, CardActivity.EventType.REFERENCE_REMOVED, reference.title, request.user,
                    from_value=reference.title,
                )
                CardReference.objects.filter(pk=reference.pk).delete()
                card_data = self._refetch_card_data(card)
                _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
            return Response(status=status.HTTP_204_NO_CONTENT)
        body = CardItemPatchSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        if data.get("title") == "":
            return Response({"title": ["This field may not be blank."]}, status=status.HTTP_400_BAD_REQUEST)
        refused = _item_patch_refused(reference, reference.created_by_id, data, board, role, request.user)
        if refused is not None:
            return refused
        with transaction.atomic():
            card_services.lock_card_for_annotation_write(card.pk)
            reference = get_object_or_404(
                CardReference.objects.select_related("created_by").select_for_update(of=("self",)),
                pk=reference_pk, card=card,
            )
            changes, fields = _apply_item_patch(reference, data, timezone.now())
            if fields:
                reference.save(update_fields=[*fields, "updated_at"])
                for part, old, new in changes:
                    _record_item_activity(
                        card, CardActivity.EventType.REFERENCE_CHANGED, reference.title, request.user,
                        from_value=f"{part}: {old}", to_value=f"{part}: {new}",
                    )
                card_data = self._refetch_card_data(card)
                _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        return Response(CardReferenceSerializer(reference).data)

    @extend_schema(
        summary="List checklist items on a card",
        methods=["GET"],
        responses=CardChecklistSerializer(many=True),
    )
    @extend_schema(
        summary="Add a checklist item to a card",
        description="`position` is assigned server-side (appended to the end); any client-supplied value is ignored.",
        methods=["POST"],
        request=CardChecklistSerializer,
        responses={
            201: CardChecklistSerializer,
            400: OpenApiResponse(
                description=(
                    "Invalid body, or the card already holds `CHECKLIST_MAX_ITEMS_PER_CARD` items "
                    "(default 500; `code`: `checklist_quota_exceeded`, since 1.3). Nothing is stored."
                ),
            ),
            403: OpenApiResponse(
                description="Viewers cannot add checklist items.",
                response=inline_serializer(name="ChecklistViewerDenied", fields={"detail": serializers.CharField()}),
            ),
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
        },
    )
    @action(detail=True, methods=["get", "post"], url_path="checklist")
    def checklist(self, request, board_pk=None, pk=None):
        """List checklist items on a card or add a new one."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card, pk=pk, board=board)
        if request.method == "GET":
            # select_related avoids an N+1: CardChecklistSerializer nests a
            # user serializer for ``created_by`` (#995 follow-up).
            items = card.checklist_items.select_related("created_by", "assignee")
            return Response(CardChecklistSerializer(items, many=True).data)
        # Allow-list: collaborator, member, admin, and site_admin may add
        # checklist items; only viewers are blocked. Using an allow-list rather
        # than a block-list ensures any future role must be explicitly granted
        # access rather than inheriting it silently.
        # SITE_ADMIN access is handled upstream by can_access_all_content.
        if role not in card_services.ANNOTATION_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        # context["board"] scopes assignee_id to the board's assignable members
        # (#445, IDOR); without it the serializer rejects every assignee id.
        serializer = CardChecklistSerializer(data=request.data, context={"board": board})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            # Card row lock before the insert (#1587) — see lock_card_for_write.
            # An archived card takes no new checklist item (#1957).
            card_services.lock_card_for_annotation_write(card.pk)
            # Counted under the card lock, before the insert (#2376).
            refused = _per_card_cap_error(
                CardChecklist.objects.filter(card_id=card.pk), "CHECKLIST_MAX_ITEMS_PER_CARD",
                CHECKLIST_QUOTA_EXCEEDED,
                "This card already has the maximum of {cap} checklist items. Delete one to add another.",
            )
            if refused is not None:
                return refused
            # Highest position + 1, read under the card lock (#3418). A count
            # repeats a position once an earlier item was deleted, and a read
            # before the lock gives two concurrent adds the same one.
            highest = CardChecklist.objects.filter(card_id=card.pk).aggregate(m=Max("position"))["m"]
            position = 0 if highest is None else highest + 1
            item = serializer.save(card=card, position=position, created_by=request.user)
            CardActivity.objects.create(
                card=card, event_type=CardActivity.EventType.CHECKLIST_ITEM_ADDED,
                from_value="", to_value=item.text, actor=request.user,
            )
            # An item created already assigned or dated records those too, so
            # History never shows an assignee or due date with no event (#445).
            _record_checklist_assign_due(card, item, request.user, old_assignee=None, old_due=None)
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
            # After the broadcast on purpose (#2196): see notify_checklist_item_assigned.
            notify_checklist_item_assigned(
                item=item, card=card, board=board, actor=request.user, previous_assignee=None,
            )
        return Response(CardChecklistSerializer(item, context={"board": board}).data, status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="Update a checklist item",
        methods=["PATCH"],
        request=CardChecklistSerializer,
        responses={200: CardChecklistSerializer, 404: OpenApiResponse(description="Card or item not found on this card, or the card is archived (since 1.3)."),},
    )
    @extend_schema(summary="Delete a checklist item", methods=["DELETE"], responses={204: None})
    @action(detail=True, methods=["patch", "delete"], url_path=r"checklist/(?P<item_pk>[0-9]+)")
    def checklist_item(self, request, board_pk=None, pk=None, item_pk=None):
        """Update (PATCH) or delete a single checklist item."""
        board, role = self._board_and_role()
        # Allow-list: collaborator, member, admin, and site_admin may edit/delete
        # checklist items; only viewers are blocked. Using an allow-list rather
        # than a block-list ensures any future role must be explicitly granted
        # access rather than inheriting it silently.
        # SITE_ADMIN access is handled upstream by can_access_all_content.
        if role not in card_services.ANNOTATION_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        card = get_object_or_404(Card, pk=pk, board=board)
        item = get_object_or_404(CardChecklist.objects.select_related("assignee"), pk=item_pk, card=card)
        # Ownership gate (unchanged by #445, architect R2): assigning and dating
        # an item are edits, so they follow the same creator-only rule. collaborators and members may only edit/delete items
        # they created. Admins and moderators may edit any item. Null created_by
        # (pre-migration rows or a deleted account, FK is SET_NULL) fails closed
        # to moderator-only, like comments and attachments (#1943).
        if item.created_by_id != request.user.id:
            if not _can_modify_others_content(board, role, request.user):
                raise PermissionDenied("You can only edit checklist items you created.")
        if request.method == "DELETE":
            with transaction.atomic():
                # The activity row is a card-FK insert, same race as a child
                # create (#1587) — see lock_card_for_write.
                card_services.lock_card_for_write(card.pk)
                # Work from the row as it is under the lock (#2196): a delete
                # that already committed answers 404 instead of recording a
                # second deletion, and History carries the current text.
                locked = get_object_or_404(CardChecklist, pk=item.pk, card=card)
                CardActivity.objects.create(
                    card=card, event_type=CardActivity.EventType.CHECKLIST_ITEM_DELETED,
                    from_value=locked.text, to_value="", actor=request.user,
                )
                locked.delete()
                card_data = self._refetch_card_data(card)
                board_id = board.id
                _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
            return Response(status=status.HTTP_204_NO_CONTENT)
        with transaction.atomic():
            # May insert a card-FK activity row below (#1587). An archived
            # card's items cannot be edited, only deleted (#1957).
            card_services.lock_card_for_annotation_write(card.pk)
            # Build the PATCH from the row as it is under the card lock (#2196).
            # The serializer saves every field of its instance, not only the
            # ones the request sent, so an instance read before the lock would
            # write its stale values back over a concurrent change, and the
            # old/new comparisons below would record changes nobody made. The
            # "old" values come from the same locked row. Validated here, once,
            # so the response is unchanged for an uncontended request (a 400
            # rolls back before anything is written).
            locked = get_object_or_404(CardChecklist.objects.select_related("assignee"), pk=item.pk, card=card)
            old_checked = locked.is_checked
            old_assignee = locked.assignee
            old_due = locked.due_date
            serializer = CardChecklistSerializer(locked, data=request.data, partial=True, context={"board": board})
            serializer.is_valid(raise_exception=True)
            item = serializer.save()
            if "is_checked" in request.data and request.data["is_checked"] != old_checked:
                checklist_event_type = (
                    CardActivity.EventType.CHECKLIST_ITEM_CHECKED
                    if item.is_checked
                    else CardActivity.EventType.CHECKLIST_ITEM_UNCHECKED
                )
                CardActivity.objects.create(
                    card=card, event_type=checklist_event_type,
                    from_value="", to_value=item.text, actor=request.user,
                )
            _record_checklist_assign_due(card, item, request.user, old_assignee=old_assignee, old_due=old_due)
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
            # After the broadcast on purpose (#2196): see notify_checklist_item_assigned.
            notify_checklist_item_assigned(
                item=item, card=card, board=board, actor=request.user, previous_assignee=old_assignee,
            )
        return Response(serializer.data)

    @extend_schema(
        summary="Reorder checklist items on a card",
        description=(
            "Accepts this card's full set of checklist item IDs, with no duplicates, in the "
            "desired order, and returns the reordered list. `order` must be exactly this "
            "card's current checklist item IDs — a partial list, a duplicate, or an ID from "
            "another card is rejected with `400`. This is the only way to change a checklist "
            "item's `position` — PATCH on the checklist item endpoint rejects such changes "
            "(#1292, same rule as `move`/`reorder` for cards, columns, and swimlanes)."
        ),
        request=inline_serializer(
            name="ChecklistReorder",
            fields={
                "order": serializers.ListField(
                    child=serializers.IntegerField(),
                    help_text="This card's checklist item IDs, all of them, no duplicates, in the desired display order.",
                ),
            },
        ),
        responses={200: CardChecklistSerializer(many=True), 404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3).")},
    )
    @action(detail=True, methods=["post"], url_path="checklist/reorder")
    def checklist_reorder(self, request, board_pk=None, pk=None):
        """Reorder checklist items on a card by accepting the full list of item IDs in the desired order."""
        board, role = self._board_and_role()
        # Same allow-list as checklist/checklist_item above: collaborator, member,
        # admin, and site_admin may reorder; only viewers are blocked. Deliberately
        # not ownership-gated like PATCH/DELETE on a single item — reordering
        # touches the whole list's display order, not one item's content, so it
        # doesn't fit the "only the creator" model the way editing text does.
        if role not in card_services.ANNOTATION_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        card = get_object_or_404(Card, pk=pk, board=board)
        # A JSON body that parses to a non-object (a bare number, string or list)
        # has no .get(); treat it as "no order given" so the validator below
        # answers 400 instead of an AttributeError surfacing as a 500 (#1570).
        order = request.data.get("order", []) if isinstance(request.data, dict) else []
        # `order` must be exactly this card's full set of checklist item IDs, no
        # duplicates, no IDs from another card (#1292). See
        # validate_full_reorder_order's docstring for why any mismatch — missing,
        # extra, duplicate, or foreign — is rejected outright rather than
        # partially applied. #1302 extends this same helper to
        # ColumnViewSet.reorder / SwimlaneViewSet.reorder, which had the same hole.
        existing_ids = set(card.checklist_items.values_list("id", flat=True))
        order_ints = validate_full_reorder_order(
            order, existing_ids, item_label="checklist item", scope_label="this card",
        )
        with transaction.atomic():
            # Reordering is an edit: refused on an archived card (#1957), and
            # the card row is held so an archive cannot commit mid-write.
            card_services.lock_card_for_annotation_write(card.pk)
            # Single-pass bulk_update suffices here — unlike Column/Swimlane,
            # CardChecklist has no unique_together(card, position) to violate
            # mid-update, so there's no need for the two-pass high-then-final
            # shift those reorder actions use to avoid a constraint clash. Safe to
            # index id_to_item directly below (no `if item_id in id_to_item` guard
            # needed): the set-equality check above already guarantees every id in
            # order_ints was just fetched into it.
            items = list(CardChecklist.objects.filter(card=card, pk__in=order_ints).only("id", "position"))
            id_to_item = {i.pk: i for i in items}
            for pos, item_id in enumerate(order_ints):
                id_to_item[item_id].position = pos
            CardChecklist.objects.bulk_update(list(id_to_item.values()), ["position"])
            # select_related("created_by") avoids an N+1: CardChecklistSerializer
            # nests a user serializer per item (#995 follow-up), same as the GET
            # path above in the `checklist` action.
            items_data = CardChecklistSerializer(
                card.checklist_items.select_related("created_by", "assignee").order_by("position", "id"), many=True
            ).data
            card_data = self._refetch_card_data(card)
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data, actor_id=request.user.id)
        return Response(items_data)

    # -- card relations (#449) ----------------------------------------------

    def _resolve_relations(self, card):
        """Return ``card``'s relations as view rows, resolved to its point of view.

        The model stores one canonical direction per relation (see
        ``CardRelation``), so the same row reads as "blocks" from one end and
        "blocked by" from the other. This is where that resolution happens:
        rows where ``card`` is ``from_card`` read forwards, rows where it is
        ``to_card`` read backwards, and the symmetric types read the same
        either way.

        Two queries total, each with the neighbor card joined — the join is
        what keeps ``LinkedCardSerializer`` from resolving a FK per row.
        Archived neighbors are deliberately included; they are flagged rather
        than hidden so a relation left dangling by an archive is visible enough
        to delete.
        """
        # Only same-board relation rows are listed (#2229).
        outgoing = card.outgoing_relations.filter(
            to_card__board_id=card.board_id,
        ).select_related("to_card")
        incoming = card.incoming_relations.filter(
            from_card__board_id=card.board_id,
        ).select_related("from_card")
        rows = []
        for rel in outgoing:
            rows.append({
                "id": rel.id,
                "relation_type": rel.relation_type,
                "direction": rel.relation_type,
                "card": rel.to_card,
                "created_at": rel.created_at,
            })
        for rel in incoming:
            rows.append({
                "id": rel.id,
                "relation_type": rel.relation_type,
                # A symmetric type reads identically from either end, so only
                # the asymmetric ones get an inverted direction label.
                "direction": (
                    rel.relation_type
                    if rel.relation_type in CardRelation.SYMMETRIC_TYPES
                    else "blocked_by"
                ),
                "card": rel.from_card,
                "created_at": rel.created_at,
            })
        # Stable, meaningful order: what blocks me first (it is the thing I can
        # act on), then what I block, then loose associations. Sorting in
        # Python rather than SQL because the two directions come from two
        # queries and the rank is a property of the resolved row, not the row
        # on disk.
        rank = {"blocked_by": 0, "blocks": 1}
        rows.sort(key=lambda r: (rank.get(r["direction"], 2), r["created_at"], r["id"]))
        return rows

    @extend_schema(
        methods=["GET"],
        responses={200: CardRelationSerializer(many=True)},
        description=(
            "List this card's relations, resolved to this card's point of view "
            "(`blocks`, `blocked_by`, `relates_to`)."
        ),
    )
    @extend_schema(
        methods=["POST"],
        request=CardRelationCreateSerializer,
        responses={
            201: CardRelationSerializer,
            404: OpenApiResponse(description="Card or target not found on this board, or the card is archived (since 1.3)."),
        },
        description=(
            "Link this card to another card on the same board. Minimum role: "
            "member. Cross-board targets, self-relations, duplicates and "
            "mutual blocks are rejected with 400, each carrying a `code`."
        ),
    )
    @action(detail=True, methods=["get", "post"], url_path="relations")
    def relations(self, request, board_pk=None, pk=None):
        """List this card's relations, or link it to another card on the board."""
        board, role = self._board_and_role()
        # Object-level authorization: `board=board` scopes the lookup to a board
        # this user was already resolved onto by _board_and_role(), so a card
        # PK from another board 404s instead of being operated on (IDOR).
        card = get_object_or_404(Card, pk=pk, board=board)

        if request.method == "GET":
            return Response(
                CardRelationSerializer(self._resolve_relations(card), many=True).data
            )

        # Allow-list: member, admin and site_admin may link cards. Viewers and
        # **collaborators** are both blocked. An allow-list rather than a
        # block-list means any future role must be granted access explicitly
        # rather than inheriting it silently.
        #
        # Deliberately one tier stricter than the checklist actions in this
        # same file, which admit collaborators. A checklist item is an
        # annotation *on* a card; a relation changes how a *different* card
        # reads for everyone on the board, because `blocker_count` renders on
        # every viewer's card face. The role docs describe collaborators as
        # having read-only access to cards themselves — they annotate, they do
        # not change card state — and a relation falls on the card-state side
        # of that line.
        #
        # This is also the reversible direction. Loosening a permission later
        # is backward compatible; tightening one is a breaking change for
        # anyone who had come to rely on it. Starting at member and relaxing to
        # collaborator later if that proves wrong costs nothing; the reverse
        # would need a major version. Keep this in step with `canEdit` in
        # frontend/src/components/Card/CardDetail.tsx, which gates the UI on
        # exactly this set.
        if role not in (BoardMembership.Role.MEMBER, BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied(_PERM_DENIED)

        # `board` in context is the second half of the IDOR gate: it scopes the
        # `to_card` lookup to this board, so the *target* card is verified to
        # belong to a board this user is a member of, not just the card in the
        # URL. Without it a member of board A could link to an arbitrary card on
        # board B and read back its id, title and column.
        serializer = CardRelationCreateSerializer(
            data=request.data, context={"board": board, "from_card": card},
        )

        # Validation runs INSIDE the transaction, behind a row lock on both
        # endpoint cards. The duplicate and mutual-block guards in the
        # serializer are `.exists()` reads, and under READ COMMITTED two
        # concurrent opposite-direction requests would each miss the other's
        # uncommitted insert and both commit — producing exactly the A-blocks-B
        # -and-B-blocks-A state the model docstring says cannot exist.
        # `unique_together` does not backstop that: (A, B, blocks) and
        # (B, A, blocks) are two different tuples.
        #
        # Locking is ordered by pk. Without it the query falls back to
        # `Card.Meta.ordering` (position), which is not unique and changes on a
        # move. Two link requests usually still lock in the same order (so a
        # two-request test cannot reliably show the bug), but not if a move
        # commits between their reads. pk never changes, so it holds against
        # other requests to this view and other pk-ordered lockers such as
        # `move_card`. The lock is board-scoped, so it can only ever lock rows
        # the caller already has access to. On a
        # backend without SELECT FOR UPDATE (SQLite, used by the test harness)
        # it is skipped — SQLite serializes writers at the database level, so
        # the race it guards against cannot occur there.
        # A ValidationError raised in here rolls back an empty transaction and
        # still reaches DRF as a 400.
        with transaction.atomic():
            if connection.features.has_select_for_update:
                lock_ids = {card.pk}
                # A JSON body that is not an object (a bare number, string,
                # array…) has no `.get()`; skip the target lock and let
                # `is_valid()` below answer it with the serializer's 400
                # rather than a 500 (backend-schema-fuzz, same class as move).
                raw_target = (
                    request.data.get("to_card") if isinstance(request.data, dict) else None
                )
                try:
                    lock_ids.add(int(raw_target))
                except (TypeError, ValueError, OverflowError):
                    # Not a usable id — the serializer will reject it in a
                    # moment; locking only the card in the URL is enough.
                    pass
                locked_rows = dict(
                    Card.objects.select_for_update()
                    .filter(board=board, pk__in=sorted(lock_ids))
                    .order_by("pk")
                    .values_list("pk", "archived_at")
                )
                # The card in the URL was deleted after the lookup above
                # (#1587): answer 404 now rather than insert a relation whose
                # deferred FK fails at COMMIT. A vanished *target* needs no
                # check here — the serializer's board-scoped lookup rejects it.
                if card.pk not in locked_rows:
                    raise CardNotFound()
                # An archived card takes no new relation (#1957); the target
                # side is refused by the serializer (`archived_card`).
                if locked_rows[card.pk] is not None:
                    raise CardNotFound()
            elif not Card.objects.filter(pk=card.pk, archived_at__isnull=True).exists():
                # Same answer on a backend without row locks, for a deleted
                # or an archived card (#1957).
                raise CardNotFound()

            serializer.is_valid(raise_exception=True)
            # from_card/to_card come back resolved and ordered by the
            # serializer: a `blocked_by` request inverts them, and a
            # `relates_to` request is normalized by card id. The view stores
            # what it is handed.
            from_card = serializer.validated_data["from_card"]
            to_card = serializer.validated_data["to_card"]

            try:
                relation = CardRelation.objects.create(
                    from_card=from_card,
                    to_card=to_card,
                    relation_type=serializer.validated_data["relation_type"],
                    created_by=request.user,
                )
            except IntegrityError:
                # Belt and braces for the same race on a backend where the lock
                # above was skipped: the unique constraint caught it, so report
                # it the way the serializer would have rather than as a 500.
                raise CodedValidationError(
                    "relation_exists", "That relation already exists."
                ) from None
            _record_relation_history(
                CardActivity.EventType.RELATION_ADDED, relation, from_card, to_card, request.user,
            )
            self._broadcast_relation_change(board, from_card, to_card, request)

        # Serialize from the requesting card's point of view, which may be
        # either end of the row once a symmetric type has been normalized.
        rows = [r for r in self._resolve_relations(card) if r["id"] == relation.id]
        return Response(
            CardRelationSerializer(rows[0]).data, status=status.HTTP_201_CREATED
        )

    @extend_schema(
        responses={204: OpenApiResponse(description="Relation removed.")},
        description=(
            "Remove a relation. The relation must involve this card at one end; "
            "either end may remove it. Minimum role: member."
        ),
    )
    @action(detail=True, methods=["delete"], url_path=r"relations/(?P<relation_pk>[0-9]+)")
    def relation_detail(self, request, board_pk=None, pk=None, relation_pk=None):
        """Delete one relation, from either end of it."""
        board, role = self._board_and_role()
        # Same allow-list as creating one — see the reasoning there.
        if role not in (BoardMembership.Role.MEMBER, BoardMembership.Role.ADMIN, SITE_ADMIN):
            raise PermissionDenied(_PERM_DENIED)
        card = get_object_or_404(Card, pk=pk, board=board)
        # The Q() is the object-level authorization for the relation itself:
        # without it, any relation PK on the instance could be deleted through
        # any card the user can reach. A relation is deletable from *either*
        # end because both cards display it, and the permission to unlink is
        # the same permission from both sides.
        #
        # There is deliberately **no** per-creator ownership gate here, unlike
        # `checklist_item` above. That gate exists because collaborators can
        # add checklist items and should not edit each other's; relations are
        # member-and-above only, and a member can already retitle, reassign and
        # move any card on the board. Withholding "unlink these two cards" from
        # someone who can rewrite both of them would be an arbitrary line. A
        # relation is also two-sided — `created_by` names who drew the link,
        # not who owns either endpoint — so "your own relation" is not a
        # coherent notion the way "your own comment" is. `created_by` is
        # retained for attribution and audit, not for authorization.
        relation = get_object_or_404(
            CardRelation.objects.select_related("from_card", "to_card"),
            Q(from_card=card) | Q(to_card=card),
            # Only same-board relation rows are addressable (#2229).
            from_card__board_id=F("to_card__board_id"),
            pk=relation_pk,
        )
        from_card, to_card = relation.from_card, relation.to_card

        with transaction.atomic():
            # Both ends get a history row (#3137), so hold both card rows,
            # in pk order like the create path, so a concurrent card delete
            # cannot commit between the relation delete and the inserts.
            locked = list(
                Card.objects.select_for_update()
                .filter(pk__in=sorted({from_card.pk, to_card.pk}))
                .order_by("pk")
                .values_list("pk", flat=True)
            )
            if len(locked) != len({from_card.pk, to_card.pk}):
                raise CardNotFound()
            # A concurrent DELETE of the same relation that committed first
            # leaves nothing to delete: answer 404 rather than write a second
            # relation_removed pair and broadcast again.
            if not CardRelation.objects.filter(pk=relation.pk).delete()[0]:
                raise CardNotFound()
            _record_relation_history(
                CardActivity.EventType.RELATION_REMOVED, relation, from_card, to_card, request.user,
            )
            self._broadcast_relation_change(board, from_card, to_card, request)
        return Response(status=status.HTTP_204_NO_CONTENT)

    # ─── Cross-board parent/child links (#1104) ─────────────────────────────
    #
    # Thin wrappers: every rule (roles on the OTHER board, two tiers, one
    # child board per parent, the cap, the locks, history and events) lives in
    # boards.services.card_links, the one write and read path for links.

    @extend_schema(
        methods=["POST"],
        request=inline_serializer(
            "CardParentLinkCreate", fields={"parent_id": serializers.IntegerField()},
        ),
        responses={
            201: OpenApiResponse(description="Linked: `{parent_id, child_id}`."),
            429: OpenApiResponse(description="Link-write rate limit exceeded (`card_link_write` scope, since 1.3)."),
        },
        description=(
            "Link this card (the child) to a parent card on another board. "
            "Minimum role: member on BOTH boards. A parent id that is missing or "
            "on a board the caller cannot open is a 404, identical in both cases; "
            "so is an archived child card (since 1.3). "
            "Two-tier, already-linked, archived-parent, other-child-board and "
            "100-children refusals are 400s carrying a `code`. An archived parent "
            "(`parent_archived`) still accepts a card that was linked to it and "
            "then unlinked, so an unlink can be undone (since 1.3)."
            " Rate-limited per user by the `card_link_write` scope (`CARD_LINK_THROTTLE_WRITE_RATE`, default 300/hour), shared by the four link writes (link, Add child, child-side unlink, parent-side unlink): over it, 429."
        ),
    )
    @extend_schema(
        methods=["DELETE"],
        responses={
            204: OpenApiResponse(description="Unlinked."),
            429: OpenApiResponse(description="Link-write rate limit exceeded (`card_link_write` scope, since 1.3)."),
        },
        description=(
            "Remove this card's parent link. Minimum role: member on this card's "
            "board; the caller need not be able to open the parent."
            " Rate-limited per user by the `card_link_write` scope (`CARD_LINK_THROTTLE_WRITE_RATE`, default 300/hour), shared by the four link writes (link, Add child, child-side unlink, parent-side unlink): over it, 429."
        ),
    )
    @action(detail=True, methods=["post", "delete"], url_path="parent")
    def parent(self, request, board_pk=None, pk=None):
        """Link this card to a parent, or remove its parent link."""
        board, role = self._board_and_role()
        # IDOR gate: the card in the URL must be on the board resolved above.
        card = get_object_or_404(Card.objects.select_related("board"), pk=pk, board=board)
        if request.method == "DELETE":
            if role not in card_links.LINK_WRITE_ROLES:
                raise PermissionDenied(_PERM_DENIED)
            link = get_object_or_404(
                CardParentLink.objects.select_related("parent", "child"), child=card,
            )
            card_links.remove_link(link, actor=request.user)
            return Response(status=status.HTTP_204_NO_CONTENT)

        body = require_json_object(request)
        link = card_links.create_link(
            user=request.user, child=card, child_role=role, parent_id=body.get("parent_id"),
        )
        return Response(
            {"parent_id": link.parent_id, "child_id": link.child_id},
            status=status.HTTP_201_CREATED,
        )

    @extend_schema(
        request=inline_serializer(
            "CardNeededUpdate",
            fields={"needed_at_column": serializers.IntegerField(allow_null=True)},
        ),
        responses={
            200: OpenApiResponse(description=(
                "`{needed_at_column, planned, planned_released_at}` after the change."
            )),
            404: OpenApiResponse(description="Card not found on this board, or the card is archived (since 1.3)."),
        },
        description=(
            "Change this child card's Needed (#2371, since 1.3): `null` is Now, a column id "
            "plans the child for when its parent reaches that column. Minimum role: member "
            "on this card's board. A column needs member or higher on the parent's board too, must "
            "come after the parent's current column, and the card must be in its board's "
            "first column; any refusal is a 400 on `needed_at_column` that names no column. "
            "The card's due date is kept either way. Records a `needed_changed` history row."
        ),
    )
    @action(detail=True, methods=["post"], url_path="needed")
    def needed(self, request, board_pk=None, pk=None):
        """Set this child's Needed: Now (null) or a later parent column (#2371)."""

        board, role = self._board_and_role()
        # IDOR gate: the card in the URL must be on the board resolved above.
        card = get_object_or_404(Card.objects.select_related("board"), pk=pk, board=board)
        body = require_json_object(request)
        if "needed_at_column" not in body:
            raise serializers.ValidationError({"needed_at_column": ["This field is required."]})
        link = planned_children.set_needed(
            card, user=request.user, child_role=role, value=body["needed_at_column"],
        )
        return Response({
            "needed_at_column": link.needed_at_column_id,
            "planned": link.needed_at_column_id is not None and link.planned_released_at is None,
            "planned_released_at": link.planned_released_at,
        })

    @extend_schema(
        methods=["GET"],
        # A collection body, so not the default ``*_retrieve`` (#1874).
        operation_id="api_v1_boards_cards_children_list",
        parameters=[OFFSET_QUERY_PARAMETER],
        responses={200: OpenApiResponse(response=CardChildrenReadSerializer, description=(
            "`{count, visible, offset, limit, results, board}`. When the caller cannot "
            "open the child board, `visible` is false, `results` is empty and `board` is "
            "omitted. `board` is sent only on a visible read of a card that has children."
        ))},
        description=(
            "This card's children, computed for the caller. Minimum role: any "
            "role on this card's board. Children are on one board; titles are "
            "returned only when the caller can open it."
        ),
    )
    @extend_schema(
        methods=["POST"],
        request=inline_serializer(
            "AddChild",
            fields={
                "board_id": serializers.IntegerField(), "title": serializers.CharField(),
                "apply_default_team": serializers.BooleanField(
                    required=False, default=True,
                    help_text=(
                        "Pre-assign the first eligible member of the parent's lane team "
                        "(#2211, since 1.3). Default true; false leaves the child unassigned."
                    ),
                ),
                "needed_at_column": serializers.IntegerField(
                    required=False, allow_null=True,
                    help_text=(
                        "Needed (#2371, since 1.3): a later column on this card's board, so the child "
                        "is planned until this card reaches it. Omitted or null: Needed: Now."
                    ),
                ),
                "due_date": serializers.DateField(
                    required=False, allow_null=True,
                    help_text=(
                        "The child's due date, YYYY-MM-DD (#2549, since 1.3). Omitted or null: none. "
                        "On a planned child it is stored but inactive (not Overdue, Due soon or "
                        "Stale) until the child is released."
                    ),
                ),
                "expected_assignee_id": serializers.IntegerField(
                    required=False, allow_null=True,
                    help_text=(
                        "The person the client showed as pre-assigned (#2211, since 1.3), or null "
                        "when it showed nobody. When given, the lane team's pick is applied only if "
                        "it is still this person; otherwise the child is created unassigned, never "
                        "assigned to someone else. Omitted: the current pick is applied."
                    ),
                ),
            },
        ),
        responses={
            201: OpenApiResponse(description="The new child card, as `POST .../cards/` returns it."),
            400: OpenApiResponse(description="Blank title, or a link rule (`link_not_allowed`, `parent_is_child`, `parent_archived`, `children_on_other_board`, `children_limit`). An archived parent always refuses Add child: the new card was never linked to it."),
            403: OpenApiResponse(description="Below `member` on this card's board."),
            404: OpenApiResponse(description="Unknown, unopenable, below-member or non-qualifying target board: one identical answer."),
            409: _limit_conflict_response("AddChildLimitConflict", _ENTER_COLUMN_409),
            429: OpenApiResponse(description="Link-write rate limit exceeded (`card_link_write` scope, since 1.3)."),
        },
        description=(
            "Add child (#2208): create a card on another board and link it under "
            "this one in one request. Minimum role: member on both boards."
            " Rate-limited per user by the `card_link_write` scope (`CARD_LINK_THROTTLE_WRITE_RATE`, default 300/hour), shared by the four link writes (link, Add child, child-side unlink, parent-side unlink): over it, 429."
        ),
    )
    @action(detail=True, methods=["get", "post"], url_path="children")
    def children(self, request, board_pk=None, pk=None):
        """List this parent card's children, or Add child (POST, #2208)."""
        board, role = self._board_and_role()
        card = get_object_or_404(Card.objects.select_related("board"), pk=pk, board=board)
        if request.method == "POST":
            return self._add_child(request, card, role)
        return Response(card_links.children_for_viewer(
            card, request.user, offset=parse_offset(request), limit=CHILDREN_PAGE_SIZE,
        ))

    def _add_child(self, request, parent, role):
        """``POST .../children/ {board_id, title}``: create a child card and link it (#2208).

        Check order: access (404) and the card on this board (IDOR) above,
        then role here (403) before the body, then the body (400), then the
        target board, whose every failure is one 404 (Rule 7), then the link
        rules under the locks (400, the link write's codes).
        """
        if role not in card_links.LINK_WRITE_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        body = require_json_object(request)
        title = body.get("title")
        if not isinstance(title, str) or not title.strip():
            raise serializers.ValidationError({"title": ["This field may not be blank."]})
        title = title.strip()
        max_len = Card._meta.get_field("title").max_length
        if len(title) > max_len or "\x00" in title:
            raise serializers.ValidationError({"title": [f"Ensure this field has no more than {max_len} characters and no NUL character."]})
        # #2211: the parent's lane team pre-assigns its first member who can be
        # assigned on the child board; the child board's own lanes are not
        # consulted. A strict bool so a typo never silently assigns someone.
        apply_team = body.get("apply_default_team", True)
        if not isinstance(apply_team, bool):
            raise serializers.ValidationError({"apply_default_team": ["Must be a boolean."]})
        # The dialog picks who to show when it opens and the server picks again
        # here; between the two the person shown can lose access, and the next
        # member, only named as "not assigned", would be assigned silently. So
        # the client sends whom it showed and a different pick assigns nobody.
        # Strict int-or-null (a bool is not an id); omitted keeps the old behavior.
        has_expected = "expected_assignee_id" in body
        expected = body.get("expected_assignee_id")
        if has_expected and expected is not None and (isinstance(expected, bool) or not isinstance(expected, int)):
            raise serializers.ValidationError({"expected_assignee_id": ["Must be an integer or null."]})
        # #2549: optional stored due date, validated here at the boundary by the
        # same DRF DateField the card serializer uses (YYYY-MM-DD or null).
        # Omitted or null stores none, as before. On a planned child it is
        # inactive until release (``card_signals.not_planned_q``), so it never
        # sits in Due soon while the work waits.
        try:
            due_date = _ADD_CHILD_DUE_DATE.run_validation(body.get("due_date"))
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({"due_date": exc.detail}) from exc

        def make_card(*, board, role, column, swimlane):
            # Read under create_child's board locks, so a member removed from
            # either board in the meantime is not assigned.
            assignee_id = (
                default_assignee_id(parent.swimlane, board, lane_board=parent.board) if apply_team else None
            )
            if has_expected and assignee_id != expected:
                assignee_id = None

            def render(card):
                return _refetched_card_data(
                    card, request, board,
                    member_ids=_get_effective_member_ids(board),
                    assignable_ids=_get_assignable_member_ids(board),
                    labels_qs=board.labels.all(),
                )

            return card_services.create_card(
                actor=request.user, board=board, role=role,
                column_id=column.pk, swimlane_id=swimlane.pk,
                save=lambda position: Card.objects.create(
                    board=board, column=column, swimlane=swimlane, title=title,
                    created_by=request.user, position=position, assignee_id=assignee_id,
                    due_date=due_date,
                ),
                render=render,
                # The lane team's pre-assigned member is told, like any assignment.
                notify_assignee=assignee_id is not None,
            )

        result = card_links.create_child(
            user=request.user, parent=parent, parent_role=role,
            board_id=body.get("board_id"), make_card=make_card,
            # #2371: optional; omitted or null is "Needed: Now", as before.
            needed_at_column=body.get("needed_at_column"),
        )
        return Response(result.payload, status=status.HTTP_201_CREATED)

    @extend_schema(
        responses={200: OpenApiResponse(response=ChildBoardOptionsSerializer, description=(
            "`{fixed_board, default, boards, can_set_default, boards_total, disabled_reason, default_team, "
            "unavailable, unavailable_total}`, "
            "computed for the caller. "
            "`fixed_board` is the board this card's children are already on "
            "(`{hidden: true}` when the caller cannot open it; otherwise with `can_add`, "
            "false when the caller may not add a child there), `default` the board's "
            "default child board when the caller can add cards there, `boards` every "
            "board the caller may add the child to (at most 100, by name; `boards_total` counts "
            "them all, #2449), each with `can_set_default`. `disabled_reason` is `parent_archived` "
            "when this card is archived (#2447), else null. `default_team` is the parent card's "
            "lane team as `{swimlane, member_ids}`, or null; when it is not null, each `boards` "
            "entry and a visible `fixed_board` also carry `default_assignee_id`. `unavailable` "
            "(since 1.3, #2719) lists the boards where the caller is member or higher that cannot "
            "take a child yet, as `{id, name, reason}` (`no_column`, `no_swimlane` or "
            "`first_column_closed`), at most 100, by name, so the chooser can show them disabled; "
            "`unavailable_total` (since 1.3, #2720) counts them all."
        ))},
        description=(
            "The Add child chooser's options for this card (#2208, since 1.3). Minimum "
            "role: any role on this card's board; `boards` lists only boards where the "
            "caller is member or higher, whose cards cannot have children, that have a "
            "swimlane, and whose first column allows card creation; `unavailable` names "
            "the caller's other member-or-higher boards that fail that rule (#2719)."
        ),
    )
    @action(detail=True, methods=["get"], url_path="child-board-options")
    def child_board_options(self, request, board_pk=None, pk=None):
        """Where Add child may put a new child of this card, for the caller (#2208)."""
        board, _role = self._board_and_role()
        card = get_object_or_404(Card.objects.select_related("board"), pk=pk, board=board)
        return Response(card_links.child_board_options_for_viewer(card, request.user))

    @extend_schema(
        responses={
            200: CardExtensionSectionListSerializer,
            404: OpenApiResponse(description=(
                "No access to this board, or the card is not on it (one body for both)."
            )),
        },
        description=(
            "Extension sections for this card's Details tab (#2212, since 1.3, "
            "EXPERIMENTAL: the shape may change before it is declared stable). "
            "Read-only. Minimum role: any role on this card's board; each "
            "extension declares its own `min_role` (default admin) and one above "
            "the caller's role is never called. Always `200`, with "
            '`{"sections": []}` when nothing is registered or visible.'
        ),
    )
    @action(detail=True, methods=["get"], url_path="extensions")
    def extensions(self, request, board_pk=None, pk=None):
        """Registered extension sections for this card, filtered by the caller's role (#2212).

        A separate endpoint on purpose: extension code never runs on the card
        serializer, the board load, MCP or the public share (Rule 10), and a
        slow or failing extension cannot slow or break those.
        """
        # slim: this endpoint reads only the board row and the caller's role
        # (precedent: analytics #928); no favorites/labels/memberships prefetch.
        board, role = get_board_for_user(board_pk, request.user, slim=True)
        card = get_object_or_404(Card, pk=pk, board=board)
        # Reuse the already-loaded board so extensions reading card.board
        # do not trigger a second query.
        card.board = board
        return Response({"sections": card_extensions.sections_for_card(card, request.user, role)})

    @extend_schema(
        # Both serializers are schema-only; the service validates the body.
        request=CardExtensionUpdateSerializer,
        responses={
            200: CardExtensionUpdateResultSerializer,
            400: OpenApiResponse(description=(
                "`{\"values\": [...]}` for a body that is not an object of 1 to 30 values or a "
                "value the extension refused; `{\"values\": {\"<key>\": [...]}}` per field."
            )),
            403: OpenApiResponse(description="You may read this section but not edit it on this card."),
            404: OpenApiResponse(description=(
                "No access to this board, no such card on it, the card is archived, or no such "
                "extension section for you (one body for an unknown and a hidden one)."
            )),
            503: OpenApiResponse(description=(
                "The extension failed; nothing was saved. `{\"detail\", \"code\": \"extension_failed\"}`."
            )),
        },
        description=(
            "Edit one card-detail extension section (#2452, since 1.3, experimental). Minimum "
            "role: the extension's `edit_min_role`, never below member; a member may edit only on "
            "cards they created, as for the card itself. Send only the fields that change; the last "
            "write wins per field. Records an `extension_edited` history row (who and when, no "
            "values) and sends `card.extension_changed` to subscribers at or above its `min_role`."
        ),
    )
    @action(
        detail=True, methods=["patch"], url_path=r"extensions/(?P<ext_id>[^/.]+)", url_name="extension",
    )
    def update_extension(self, request, board_pk=None, pk=None, ext_id=None):
        """Edit one extension's section on this card (#2452). See ``card_extensions.update_section``."""
        board, role = get_board_for_user(board_pk, request.user, slim=True)
        card = get_object_or_404(Card.objects.only("pk"), pk=pk, board=board)
        data = request.data
        try:
            section = card_extensions.update_section(
                board=board, card_id=card.pk, user=request.user, role=role, ext_id=ext_id,
                # Not require_json_object: a wrong body is judged after the
                # 404 and 403 checks, so it cannot probe for an extension.
                values=data.get("values") if isinstance(data, dict) else None,
            )
        except CardServiceError as exc:
            return Response(exc.body(), status=exc.status)
        return Response({"section": section})

    @extend_schema(
        operation_id="api_v1_boards_cards_parent_candidates_list",
        parameters=[
            OpenApiParameter(
                "board", OpenApiTypes.INT, required=True,
                description="The parent board to search (one of `GET /boards/{id}/parent-boards/`).",
            ),
            OpenApiParameter(
                "search", OpenApiTypes.STR, required=False,
                description=(
                    "Title text, or a card id (digits). Fewer than 2 characters that "
                    "are not all digits returns no rows. At most 200 characters."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="ParentCandidateList",
                fields={"results": ParentCandidateSerializer(many=True)},
            ),
            400: OpenApiResponse(
                description=(
                    "Every 400 is the coded "
                    '`{"detail": ..., "code": "invalid_query_param"}`: `board` missing, '
                    "not an integer, negative, or longer than 18 digits (also keyed `board`); `search` over 200 "
                    "characters (also keyed `search`); or `search` containing a NUL "
                    "(0x00) character (`detail` and `code` only)."
                ),
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
            404: OpenApiResponse(description=(
                "No access to this board or card, or `board` is not a parent board "
                "the caller may link to (one body for every case)."
            )),
            429: OpenApiResponse(description="Rate limit exceeded (`card_query` scope, shared with `GET /api/v1/cards/`)."),
        },
        description=(
            "Up to 20 cards on `board` that this card could be linked to as its "
            "parent (#1104, since 1.3; follows the 1.0+ compatibility rules from 1.3 GA). "
            "An all-digit search matches the card id exactly first. `disabled_reason` "
            "marks a card the link write would refuse. Minimum role: member on both "
            "boards. Rate-limited by the `card_query` scope: debounce the search."
        ),
    )
    @action(detail=True, methods=["get"], url_path="parent-candidates")
    def parent_candidates(self, request, board_pk=None, pk=None):
        """Search the cards this card could take as its parent."""
        # Check order is the contract: access (404) first, then the card on
        # this board (IDOR), then role (403), then params, then the parent
        # board, whose every failure is the same 404 (Rule 7).
        board, role = self._board_and_role()
        card = get_object_or_404(Card.objects.select_related("board"), pk=pk, board=board)
        if role not in card_links.LINK_WRITE_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        search, board_id = _picker_params(request)
        parent_board = card_links.resolve_parent_board(request.user, board, board_id)
        return Response({"results": card_links.parent_candidates_for_viewer(
            request.user, card, parent_board, search,
        )})

    @extend_schema(
        operation_id="api_v1_boards_cards_child_candidates_list",
        parameters=[
            OpenApiParameter(
                "board", OpenApiTypes.INT, required=True,
                description=(
                    "The child board to search: the board this card's children are on, "
                    "or, with none yet, one of `child-board-options`' `boards`."
                ),
            ),
            OpenApiParameter(
                "search", OpenApiTypes.STR, required=False,
                description=(
                    "Title text, or a card id (digits). Fewer than 2 characters that "
                    "are not all digits returns no rows. At most 200 characters."
                ),
            ),
        ],
        responses={
            200: inline_serializer(
                name="ChildCandidateList",
                fields={"results": ChildCandidateSerializer(many=True)},
            ),
            400: OpenApiResponse(
                description="Same coded `invalid_query_param` bodies as `parent-candidates`.",
                response=INVALID_QUERY_PARAM_SCHEMA,
            ),
            404: OpenApiResponse(description=(
                "No access to this board or card, or `board` is not a child board "
                "the caller may link from (one body for every case)."
            )),
            429: OpenApiResponse(description="Rate limit exceeded (`card_query` scope, shared with `GET /api/v1/cards/`)."),
        },
        description=(
            "Up to 20 cards on `board` that could be linked under this card as "
            "children: Link existing (#2209, since 1.3). `disabled_reason` marks a "
            "card the link write would refuse; under an archived parent that is "
            "`parent_archived` for every free card except one that was linked to "
            "this card and then unlinked. Minimum role: member on both boards. "
            "Rate-limited by the `card_query` scope: debounce the search."
        ),
    )
    @action(detail=True, methods=["get"], url_path="child-candidates")
    def child_candidates(self, request, board_pk=None, pk=None):
        """Search the cards this parent card could take as children (#2209)."""
        # Same check order as parent_candidates: access (404), the card on
        # this board (IDOR), role (403), params (400), then the child board,
        # whose every failure is one 404 (Rule 7).
        board, role = self._board_and_role()
        card = get_object_or_404(Card.objects.select_related("board"), pk=pk, board=board)
        if role not in card_links.LINK_WRITE_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        search, board_id = _picker_params(request)
        child_board = card_links.resolve_link_child_board(request.user, card, board_id)
        return Response({"results": card_links.child_candidates_for_viewer(
            request.user, card, child_board, search,
        )})

    @extend_schema(
        responses={
            204: OpenApiResponse(description="Unlinked."),
            429: OpenApiResponse(description="Link-write rate limit exceeded (`card_link_write` scope, since 1.3)."),
        },
        description=(
            "Unlink one child from this parent card. Minimum role: member on "
            "this card's board."
            " Rate-limited per user by the `card_link_write` scope (`CARD_LINK_THROTTLE_WRITE_RATE`, default 300/hour), shared by the four link writes (link, Add child, child-side unlink, parent-side unlink): over it, 429."
        ),
    )
    @action(detail=True, methods=["delete"], url_path=r"children/(?P<child_pk>[0-9]+)")
    def child_detail(self, request, board_pk=None, pk=None, child_pk=None):
        """Remove one child link, from the parent's end."""
        board, role = self._board_and_role()
        if role not in card_links.LINK_WRITE_ROLES:
            raise PermissionDenied(_PERM_DENIED)
        card = get_object_or_404(Card, pk=pk, board=board)
        # Scoped to this parent: a link elsewhere on the instance 404s.
        link = (
            CardParentLink.objects.select_related(
                "parent", f"child__board__{GROUP_ANCESTOR_SELECT_RELATED}",
            )
            .filter(parent=card, child_id=child_pk)
            .first()
        )
        # The caller must also hold a role on the child's board. A parent-board
        # member without one only ever sees a count of these children, so a
        # child id is not theirs to name: the answer is the same 404 as for an
        # id that is not linked, and nothing is unlinked.
        if link is None or get_board_roles(request.user, [link.child.board])[link.child.board_id] is None:
            raise NotFound()
        card_links.remove_link(link, actor=request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def _broadcast_relation_change(self, board, from_card, to_card, request):
        """Publish ``card.updated`` for BOTH ends of a relation (#449).

        A relation change is one write that alters two cards: the blocked card's
        `blocker_count` moves, and both cards' Relations lists do. The board
        store applies `card.updated` by replacing the card with that id
        wholesale, so a single frame structurally cannot update two cards, and a
        partial `{id, blocker_count}` payload would wipe every other field of
        that card in every connected client. Hence two frames, each carrying a
        complete re-serialized card.

        Both go through ``record_board_event`` inside the caller's
        ``transaction.atomic()``: each feed row and its deferred publish commit
        or roll back with the relation write, so a rolled-back relation
        broadcasts nothing. Two feed rows is the correct count for the
        resumable cursor (#1114), not waste — a client resuming past only one
        of them would hold the other card stale forever.

        Both cards are re-fetched in **one** ``_card_queryset`` pass rather than
        one per card: the prefetch chain costs the same for a two-row queryset
        as for a one-row one, so calling ``_refetch_card_data`` twice would
        duplicate the whole seven-query chain for nothing. The fetch happens
        after the relation row is written and inside the caller's transaction,
        so each payload's ``blocker_count`` reflects the write rather than a
        pre-write cache.
        """
        bc = self._board_context()
        # The blocked end's rollup state may have changed (#2210): ping its
        # parent's board, ids only. Zero queries on a parent-tier board.
        card_links.announce_children_changed([to_card.pk], board=board, actor_id=request.user.id)
        by_id = {
            c.pk: c
            for c in _card_queryset(
                Card.objects.filter(pk__in=[from_card.pk, to_card.pk], board_id=board.id)
            )
        }
        for card_pk in (from_card.pk, to_card.pk):
            refetched = by_id.get(card_pk)
            if refetched is None:
                continue
            _broadcast.record_board_event(
                board.id,
                _broadcast.EVT_CARD_UPDATED,
                CardSerializer(
                    refetched,
                    context={
                        "request": request,
                        "board": bc["board"],
                        "_member_ids": bc["member_ids"],
                        "_assignable_member_ids": bc["assignable_ids"],
                        "_board_labels_qs": bc["labels_qs"],
                    },
                ).data,
                actor_id=request.user.id,
            )

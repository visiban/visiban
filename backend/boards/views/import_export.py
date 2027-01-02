"""BoardViewSet mixin for CSV/JSON import and export actions."""

import asyncio
import collections
import collections.abc
import contextlib
import csv
import dataclasses
import datetime
import decimal
import functools
import hashlib
import io
import itertools
import json
import logging
import math
import os
import re
import reprlib
import tempfile
import traceback
import zoneinfo

from asgiref.sync import sync_to_async
from django.conf import settings as django_settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import DataError, IntegrityError, transaction
from django.core.handlers.asgi import ASGIRequest
from django.db.models import Prefetch
from django.http import HttpResponse, StreamingHttpResponse
from django.utils import timezone as django_timezone
from django.utils.text import slugify
from rest_framework import serializers as drf_serializers
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, ErrorDetail, ParseError
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.throttling import UserRateThrottle
from drf_spectacular.utils import extend_schema, inline_serializer, OpenApiParameter, OpenApiResponse, OpenApiTypes
from visiban.cache_outage import CACHE_OUTAGE_ERRORS, log_cache_outage
from visiban.client_disconnect import disconnect_signal
from visiban.colors import normalize_hex_color
from visiban.import_limits import native_import_max_bytes
from visiban.media_storage import MediaStorageUnavailable
from visiban.parsers import LimitedMultiPartParser


from ..services.entry_requirements import (
    EntryRequirementsInvalid, _clean_operand, format_operand, operators_for, warn_record_items,
)
from ..models import (
    Board, BoardExportLog, BoardFavorite, BoardMembership as BoardMembershipModel, Card,
    BlockCategory, CardActivity, CardAttachment, CardBlock, CardChecklist, CardComment, CardDimensionPlan, CardExternalRef, CardGateTransition,
    CardMovement, CardReference, CardRelation, Column, ColumnEntryRequirement, ComputedValueDefinition, CustomFieldDefinition, CustomFieldSet, CustomFieldValue, Label, StageTrack,
    SubColumn,
    Swimlane, SwimlaneCustomFieldDefinition, SwimlaneCustomFieldValue, SwimlaneTeamMember, SwimlaneTrackException,
)
from accounts.models import SiteSetting
from groups.health import valid_health_status
from groups.models import user_has_group_access

from .. import broadcast as _broadcast
from ..card_signals import signal_today, waiting_until_range
from ..column_policy import PolicyError, normalize_policy
from ..custom_field_types import FORMER_MEMBER_TEXT, parse_multi_select, parse_person_id
from ..services.card_links import links_left_out_for_viewer
from ..services.cards import active_wip_limit, counted_weight
from ..services.class_limits import active_class_limits
from ..services.date_shift import shift_board_dates
from ..services.json_limits import exceeds_json_limits, exceeds_text_limit
from ..services.staleness import parse_staleness_days
from ..permissions import SITE_ADMIN, group_derived_board_roles
from ..card_sections import board_card_sections, stored_card_sections
from ..serializers import CHOICE_COLORS_MAX, CardSectionsSchemaSerializer
from ..serializers import default_computed_value_label
from ..serializers import entry_requirements_prefetch as _entry_requirements_prefetch
from ..serializers import (
    _available_time_zones,
    BoardExportLogSerializer, BoardSerializer, CSVImportOptionsSerializer,
    CustomFieldDefinitionSerializer, ExternalRefSerializer, ImportDateAnchorSerializer, ImportOptionsSerializer,
    shift_today,
    SwimlaneCustomFieldDefinitionSerializer, _normalize_custom_field_value,
    _PARKED_SWIMLANE_CUSTOM_FIELD_VALUES, _run_custom_field_validator_hooks, _swimlane_custom_field_values,
)
from ..services import lane_field_tiers
from ..services import trello_import as _trello
from ..import_errors import ImportErrorCode, fallback_code
from ..import_schemas import (
    BoardImportResponseSerializer, ImportErrorSerializer, TrelloImportConfirmSerializer,
    TrelloImportPreviewSerializer,
)
from ..rich_text import imported_comment, imported_description, remap_attachment_refs
from ..services import board_archive as _archive
from ._helpers import annotate_board_counts, get_accessible_boards_queryset, get_board_for_user

# #843: rank of each BoardMembership.Role for the export-threshold comparison.
# Owner and site_admin are not ranked here — they always bypass the threshold
# in ``_can_export_at_min_role`` below.
_EXPORT_ROLE_RANK = {
    BoardMembershipModel.Role.VIEWER: 0,
    BoardMembershipModel.Role.COLLABORATOR: 1,
    BoardMembershipModel.Role.MEMBER: 2,
    BoardMembershipModel.Role.ADMIN: 3,
}


def _export_timestamp(user):
    """Return ``YYYYMMDD-HHMM`` for an export filename (#2440).

    Uses the exporting user's profile timezone so the stamp matches their wall
    clock. ``User.timezone`` is free-form text, so a blank or unknown value
    falls back to UTC instead of failing the download. The date and time come
    from one aware ``now`` so they cannot straddle midnight. No colon: browsers
    and Windows mangle it in filenames.
    """
    try:
        tz = zoneinfo.ZoneInfo(getattr(user, "timezone", "") or "UTC")
    except (zoneinfo.ZoneInfoNotFoundError, ValueError, OSError):
        tz = datetime.timezone.utc
    return django_timezone.now().astimezone(tz).strftime("%Y%m%d-%H%M")


def _role_at_export(board, user, role):
    """Return the audit-log string for the actor's role at export time (#842).

    Owner is captured distinctly from promoted admin so Jordan's retro use
    case can tell the two apart. Site admins with no board membership are
    recorded verbatim as ``site_admin``.
    """
    if role == SITE_ADMIN:
        return "site_admin"
    if board.owner_id == user.id:
        return "owner"
    return role


def _exported_thresholds(d):
    """The band and fixed-date keys of a field definition, as its shape allows (#2219).

    During a rolling deploy an instance without these columns can turn a field
    off, switch a band to ``above``, add day offsets or retype an empty field,
    and leave the new columns filled. Import refuses such a file whole, so a
    value that does not fit the row's type and shape is written as null.
    """
    band = d.field_type == "number" and d.threshold_direction == "band"
    dated = (
        d.field_type == "date"
        and d.threshold_direction in ("above", "below")
        and d.threshold_warn_days is None
        and d.threshold_alert_days is None
    )
    return {
        "threshold_low_alert": d.threshold_low_alert if band else None,
        "threshold_low_warn": d.threshold_low_warn if band else None,
        "threshold_high_warn": d.threshold_high_warn if band else None,
        "threshold_high_alert": d.threshold_high_alert if band else None,
        "threshold_warn_date": d.threshold_warn_date.isoformat() if dated and d.threshold_warn_date else None,
        "threshold_alert_date": d.threshold_alert_date.isoformat() if dated and d.threshold_alert_date else None,
    }


def _effective_export_min_role(board):
    """The threshold the export gate applies for ``board`` (#843, #1725).

    A blank value means the default (``viewer``). A stored value outside the
    ``Board.ExportMinRole`` set (``choices`` is not enforced on save) is
    treated as ``admin``, so a typo narrows export access rather than
    widening it. API, import and admin writes are validated; only a direct
    ORM or shell write can store one.
    """
    threshold = board.export_min_role or "viewer"
    if threshold not in _EXPORT_ROLE_RANK:
        return "admin"
    return threshold


def _can_export_at_min_role(board, user, role):
    """True iff the user's role meets ``board.export_min_role`` (#843).

    Owner and site_admin always bypass the threshold — they are always
    considered above any board-level role. An unrecognized stored threshold
    is treated as admin-only (see ``_effective_export_min_role``).
    """
    if role == SITE_ADMIN or board.owner_id == user.id:
        return True
    actor_rank = _EXPORT_ROLE_RANK.get(role)
    threshold_rank = _EXPORT_ROLE_RANK[_effective_export_min_role(board)]
    if actor_rank is None:
        return False
    return actor_rank >= threshold_rank

logger = logging.getLogger(__name__)


def _format_import_limit(max_bytes: int) -> str:
    """Format the import limit as the import dialog's ``formatImportLimit`` does.

    Whole MB stay whole, other values at or above 1 MB get one decimal place, and
    anything under 1 MB is shown in KB (or B), so the server message and the
    dialog never name different numbers for one limit (#3166).
    """
    # Integer half-up arithmetic: bytes / 2**20 is exact in a double, so this matches
    # JS ``toFixed(1)`` (half-up on the exact value), where Python's ``round`` and
    # ``:.1f`` round half-to-even ("1.2 MB" for 1.25 MB vs the dialog's "1.3 MB").
    mb_bytes = 1024 * 1024
    if max_bytes >= mb_bytes:
        whole, frac = divmod((max_bytes * 10 + mb_bytes // 2) // mb_bytes, 10)
        return f"{whole} MB" if frac == 0 else f"{whole}.{frac} MB"
    if max_bytes < 1024:
        return f"{max_bytes} B"
    tenths = (
        max_bytes * 10 +
        512  # pragma: no mutate -- equivalent: 10n+513 is odd, never a multiple of 1024, so the floor is unchanged
    ) // 1024
    return f"{tenths // 10}.{tenths % 10} KB"


class CsvExportRenderer(JSONRenderer):
    """Lets ``?format=csv`` pass DRF's ``URL_FORMAT_OVERRIDE`` negotiation.

    DRF 404s any ``?format=`` value no renderer claims, so ``format=csv`` failed
    even though CSV is the export's default (#1790). The export view builds its
    own CSV ``HttpResponse`` and never reaches a renderer, so this class only
    exists to claim ``csv``. It stays a JSON renderer (``application/json``) so
    DRF-built errors (401/403/404/429) under ``format=csv`` are byte-identical
    to ``format=json`` and match the OpenAPI schema. It is appended after the
    defaults so ``json`` and an omitted ``format`` negotiate as before.
    """

    format = "csv"


class ZipExportRenderer(CsvExportRenderer):
    """Claims ``?format=zip`` (export with files, #2897) the same way: errors stay JSON."""

    format = "zip"


class ApiExportRenderer(CsvExportRenderer):
    """Claims ``?format=api``, which has always answered with the CSV default."""

    format = "api"


class BoardImportThrottle(UserRateThrottle):
    """Limit authenticated users to 10 board imports per hour.

    Each import can create a board with up to ``_IMPORT_MAX_CARDS`` (5,000)
    cards and ``_IMPORT_MAX_ROWS`` rows. Without a cap,
    a single authenticated account could fill the database with arbitrary
    content through rapid repeated imports.
    """

    scope = "board_import"


def _query_flag(request, name):
    return str(request.query_params.get(name, "")).lower() in ("true", "1")


_IMPORTED_NAME_PREFIX = "Imported: "
_IMPORTED_NAME_FALLBACK = "Board"
# Longest numeric suffix reserved when truncating; " - 999999999" is 12 chars,
# far beyond any realistic duplicate count.
_IMPORTED_NAME_MAX_SUFFIX = 12
_CONTROL_CHARS_RE = re.compile(r"[\x01-\x1f\x7f]+")
_LONE_SURROGATE_RE = re.compile("[\ud800-\udfff]")


def _cell(row, name):
    """Return a stripped, unescaped CSV cell, treating a missing cell as empty.

    Every cell the importer reads comes through here, so the export's formula
    escaping (#3420) is undone in one place. The escape is recognized only at
    the start of the raw cell, which is the only place the export writes it: a
    value such as ``" '-5"`` is exported unchanged and must keep its apostrophe.
    An escaped cell is not left-stripped after unescaping, because the value
    may itself start with a tab or CR, which must survive.

    ``csv.DictReader`` fills the trailing cells of a row shorter than the
    header with ``None`` (not an absent key), so ``row.get(name, "")`` returns
    ``None`` and ``.strip()`` raises (#1496).
    """
    raw = row.get(name) or ""
    value = _unescape_csv_field(raw)
    return value.strip() if value == raw else value.rstrip()


def _imported_board_name(source_name, user, group):
    """Return the default name for a board created by the JSON or CSV importer.

    Both importers call this one helper so their naming cannot drift apart
    again (#1446: JSON used the file's name verbatim, CSV a fixed
    "Imported Board"). The result is ``Imported: <source_name>``; when a board
    with that name already exists in the same scope, the lowest unused
    ``" - N"`` suffix (N >= 1) is appended, so gaps left by deleted or renamed
    boards are filled first.

    The duplicate scope is where the new board lands and would visibly
    collide: the target group's boards, or — for an import with no group —
    every ungrouped board the caller can access (owned or shared with them),
    which is exactly the Dashboard's "My Boards" list. Board has no archived
    or soft-deleted state, so every board in the scope counts.

    There is no unique constraint on ``Board.name``: two concurrent imports
    can pick the same suffix. That is acceptable — a duplicate name is
    cosmetic and the user can rename either board.

    ``source_name`` is the board name from a JSON file or the uploaded CSV
    filename stem; NUL bytes are removed, other control characters (newline,
    tab, ...) become a space, surrounding whitespace is stripped, and an
    empty or non-string value falls back to ``"Board"``. The base is
    truncated so the prefix and any suffix fit ``Board.name``'s max_length.
    """
    max_length = Board._meta.get_field("name").max_length
    base = (_IMPORTED_NAME_PREFIX + _import_name_stem(source_name))[:max_length]

    if group is not None:
        scope = Board.objects.filter(group=group)
    else:
        scope = get_accessible_boards_queryset(user).filter(group__isnull=True)
    # Every candidate starts with this shared head, so one query fetches all
    # names that could collide; the exact comparison happens in Python
    # (SQLite's LIKE is case-insensitive, so the query may over-fetch).
    head = base[: max_length - _IMPORTED_NAME_MAX_SUFFIX]
    return _numbered_name(base, set(scope.filter(name__startswith=head).values_list("name", flat=True)))


def _import_name_stem(source_name, fallback=_IMPORTED_NAME_FALLBACK):
    """A name from an import file, cleaned as ``_imported_board_name`` describes."""
    # A lone UTF-16 surrogate (valid JSON) cannot be bound to a database
    # lookup; PostgreSQL answered a 500 (#2085). Replaced, not refused,
    # like the NUL and control characters beside it.
    stem = (
        _CONTROL_CHARS_RE.sub(" ", _LONE_SURROGATE_RE.sub("\ufffd", source_name.replace("\x00", ""))).strip()
        if isinstance(source_name, str) else ""
    )
    return stem or fallback


def _numbered_name(base, taken):
    """``base``, or ``base`` with the lowest unused ``" - N"`` suffix when it is in ``taken``."""
    max_length = Board._meta.get_field("name").max_length
    if base not in taken:
        return base
    n = 1
    while True:
        suffix = f" - {n}"
        candidate = base[: max_length - len(suffix)] + suffix
        if candidate not in taken:
            return candidate
        n += 1


class TrelloImportThrottle(UserRateThrottle):
    """Throttle for ``import/trello/`` that picks its scope from the mode (#456).

    A confirmed import shares the ``board_import`` budget (10/hour) with the
    native importer because both create a board. Dry-run previews use the
    looser ``board_import_preview`` scope: the wizard re-previews whenever the
    user changes a mapping option, and charging those against the import
    budget would lock users out before they ever imported anything.
    """

    scope = "board_import_preview"

    def allow_request(self, request, view):
        self.scope = "board_import" if _query_flag(request, "confirm") else "board_import_preview"
        self.rate = self.get_rate()
        self.num_requests, self.duration = self.parse_rate(self.rate)
        return super().allow_request(request, view)


class BoardExportThrottle(UserRateThrottle):
    """Limit authenticated users to 20 board exports per hour.

    A single export for a large board can return tens of MB and involves
    multiple prefetch queries. Without a cap, a board member could hammer
    the endpoint programmatically and create disproportionate DB load.
    """

    scope = "board_export"

    def allow_request(self, request, view):
        # The export-with-files size estimate (#2897) reads aggregates and no
        # board data, so opening the export dialog spends no export. It still
        # runs link counts (#3512), and ``throttle_classes`` on the action
        # replaces the default ``user`` throttle, so it is held to that scope
        # here and nowhere else (``BoardExportFilesThrottle`` skips it). Fail
        # open on a cache outage like the default throttle it stands in for;
        # a real export keeps failing closed.
        if _is_files_estimate(request):
            self.scope = "user"
            self.rate = self.get_rate()
            self.num_requests, self.duration = self.parse_rate(self.rate)
            try:
                return super().allow_request(request, view)
            except CACHE_OUTAGE_ERRORS as exc:
                log_cache_outage("the board export estimate throttle", exc)
                return True
        return super().allow_request(request, view)


def _is_files_estimate(request):
    return request.query_params.get("format") == "zip" and _query_flag(request, "estimate")


class BoardExportFilesThrottle(UserRateThrottle):
    """Export with files (``?format=zip``, #2897) gets its own scope on top of ``board_export``.

    Each download can read up to 1 GiB of files from storage (threat model on
    #2887, item 7). Other formats are not counted here.
    """

    scope = "board_export_files"

    def allow_request(self, request, view):
        if request.query_params.get("format") != "zip" or _is_files_estimate(request):
            return True
        return super().allow_request(request, view)


def _attachment_export_entry(att, with_files, files):
    """One card file in the JSON export (#2897); records it for the archive.

    ``id`` exists only so inline ``attachment:<id>`` images can be rewritten on
    import. ``content_sha256`` names the archive member; a row from before
    #2890 has none stored, so an export with files computes it.

    A row whose stored file is gone (or cannot be read) is listed but not
    carried, like a plain JSON export's files, so the import shows "File not
    included" for it. It is checked here, before the export is logged, so
    the archive stream never starts with a file it cannot send.
    """
    sha = att.content_sha256
    if with_files:
        try:
            if not att.file.name or not att.file.storage.exists(att.file.name):
                raise FileNotFoundError(att.file.name)
            if not sha:
                digest = hashlib.sha256()
                with att.file.open("rb") as fh:
                    while chunk := fh.read(65536):
                        digest.update(chunk)
                sha = digest.hexdigest()
        except MediaStorageUnavailable:
            # The bucket is down, not this file gone (#1466): a 503 before the
            # first byte, never an archive that quietly leaves files out.
            raise
        except OSError:
            logger.warning("Export with files: attachment %s has no readable stored file; not carried", att.pk)
        else:
            # Not ``att.file``: it leads back to the row, its card and all of
            # the card's history, for as long as the export runs (#3357).
            files.setdefault(sha, (att.size, functools.partial(att.file.storage.open, att.file.name, "rb")))
    return {
        "id": att.pk,
        "filename": att.filename,
        "title": att.title,
        "description": att.description,
        "pinned_at": att.pinned_at.isoformat() if att.pinned_at else None,
        "source": att.source,
        "size": att.size,
        "content_sha256": sha,
        "uploaded_by": att.uploaded_by.username if att.uploaded_by else None,
        "imported_from_username": att.imported_from_username,
    }


def _reference_export_entry(ref):
    """One card reference in the JSON export (#2897)."""
    return {
        "url": ref.url,
        "title": ref.title,
        "description": ref.description,
        "pinned_at": ref.pinned_at.isoformat() if ref.pinned_at else None,
        "created_by": ref.created_by.username if ref.created_by else None,
        "imported_from_username": ref.imported_from_username,
    }


def _movement_export_entry(mv):
    """One movement in a JSON export. A name falls back to the ``*_name``
    snapshot when the column or swimlane is gone (#1796, #2052): a movement
    outlives its column, and a null name would leave a re-import unable to
    attribute the visit. The key stays null only when there is no snapshot
    either (e.g. a creation movement's absent source), so the schema is
    unchanged; only previously-null names are filled in."""
    def name(fk, snapshot):
        if fk is not None:
            return fk.name
        return snapshot or None

    return {
        "from_column": name(mv.from_column, mv.from_column_name),
        "to_column": name(mv.to_column, mv.to_column_name),
        "from_swimlane": name(mv.from_swimlane, mv.from_swimlane_name),
        "to_swimlane": name(mv.to_swimlane, mv.to_swimlane_name),
        "moved_by": mv.moved_by.username if mv.moved_by else None,
        "moved_at": mv.moved_at.isoformat(),
        "notes": mv.notes,
        "movement_type": mv.movement_type,
        # Additive (#1675); null unless the row was imported.
        "imported_from_username": mv.imported_from_username,
        # Additive (#1102): gate snapshot of the move.
        "from_gates_passed": mv.from_gates_passed,
        "from_gates_open": mv.from_gates_open,
        "to_gates_passed": mv.to_gates_passed,
        # Additive (#3709): the entered sub-column's name as of the move, not
        # its current one; null on rows recorded before it.
        "to_sub_column": mv.to_sub_column_name,
        # Additive (#2655): the Warn record (#1923), null unless the card
        # entered a ``warn`` column with unmet requirements. Informational:
        # its uids name the source board's requirements, so import ignores it.
        "entry_unmet": warn_record_items(mv.entry_unmet),
    }


class _PersonNames:
    """Turns the stored ids of one export's person values into usernames (#1392).

    A file never carries a user id: ids differ between instances, so an import
    could read one as somebody else. An id whose account is gone becomes
    :data:`FORMER_MEMBER_TEXT`, which says there was a value and can match no
    username on import.

    Lazy, so an export with no person value costs no query. The first value
    loads the names every field value needs, and the first history row those
    the history needs, in bulk. A value written while the export runs is in
    neither and is looked up by itself.
    """

    def __init__(self, board):
        self._board = board
        self._names = {}
        self._loaded = set()

    def __call__(self, value, *, history=False):
        if value == "":
            return ""
        user_id = parse_person_id(value)
        if user_id is None:
            return FORMER_MEMBER_TEXT
        if history not in self._loaded:
            self._loaded.add(history)
            self._load(self._history_values() if history else self._field_values())
        if user_id not in self._names:
            self._load([value])
        return self._names[user_id] or FORMER_MEMBER_TEXT

    def _field_values(self):
        person = CustomFieldDefinition.FieldType.PERSON
        for model in (CustomFieldValue, SwimlaneCustomFieldValue):
            yield from model.objects.filter(
                field_definition__board=self._board, field_definition__field_type=person,
            ).values_list("value", flat=True).distinct()

    def _history_values(self):
        rows = CardActivity.objects.filter(
            board=self._board, value_type=CustomFieldDefinition.FieldType.PERSON,
        )
        for pair in rows.order_by().values_list("from_value", "to_value").distinct():
            yield from pair

    def _load(self, values):
        ids = {parse_person_id(value) for value in values} - {None} - self._names.keys()
        names = dict(get_user_model().objects.filter(pk__in=ids).values_list("pk", "username"))
        self._names.update({pk: names.get(pk) for pk in ids})


def _activity_export_entry(act, person_names):
    """One activity in a JSON export."""
    from_value, to_value = act.from_value, act.to_value
    if act.value_type == CustomFieldDefinition.FieldType.PERSON:
        from_value = person_names(from_value, history=True)
        to_value = person_names(to_value, history=True)
    return {
        "event_type": act.event_type,
        "from_value": from_value,
        "to_value": to_value,
        "actor": act.actor.username if act.actor else None,
        "created_at": act.created_at.isoformat(),
        "imported_from_username": act.imported_from_username,
        # Additive (#2199): null except on checklist
        # assignee and due-date entries.
        "item_text": act.item_text,
        # Additive (#2594): the assigner's username on an assignee
        # ``override_used`` row, else null. Informational: import does not
        # resolve it back to an account (see _imported_activity).
        "assigned_by": act.assigned_by.username if act.assigned_by_id and act.assigned_by else None,
        # Additive (#2571): the column the override applied to, on an
        # ``override_used`` row, else null. Import restores it on that type.
        "column_name": act.column_name,
        # Additive (#1392): "person" when from/to are usernames standing for
        # the people a person field named, else null.
        "value_type": act.value_type,
    }


def _block_export_entry(blk):
    """One manual block (#1149) in a JSON export, live card or deleted (#2413)."""
    return {
        "blocked_at": blk.blocked_at.isoformat(),
        "blocked_by": blk.blocked_by.username if blk.blocked_by else None,
        "reason": blk.reason,
        "unblocked_at": blk.unblocked_at.isoformat() if blk.unblocked_at else None,
        "unblocked_by": blk.unblocked_by.username if blk.unblocked_by else None,
        "resolution": blk.resolution,
        "column": blk.column_name,
        "imported_from_username": blk.imported_from_username,
        # Additive (#3020): "internal", "external", or null (uncategorized).
        "category": blk.category,
    }


def _gate_transition_export_entry(gt, movement_index):
    """One gate transition (#1102) in a JSON export, live card or deleted (#2413).

    ``movement_index`` maps a movement pk to its position in the same card's
    (or deleted-card entry's) exported ``movements`` list.
    """
    return {
        "kind": gt.kind,
        "from_index": gt.from_index,
        "to_index": gt.to_index,
        "column": gt.column_name,
        "sub_column": gt.sub_column_name,
        "reason": gt.reason,
        "cause": gt.cause,
        "actor": gt.actor.username if gt.actor else None,
        "created_at": gt.created_at.isoformat(),
        "imported_from_username": gt.imported_from_username,
        # Index into this card's ``movements`` (#1102).
        "movement_index": movement_index.get(gt.movement_id),
    }


def _deleted_history_reads(board):
    """``(rows, timestamp field)`` for each retained record type, in the order an entry lists them."""
    return (
        (
            CardMovement.objects.filter(board=board, card__isnull=True)
            .select_related("from_column", "to_column", "from_swimlane", "to_swimlane", "moved_by"),
            "moved_at",
        ),
        (
            CardActivity.objects.filter(board=board, card__isnull=True).select_related("actor", "assigned_by"),
            "created_at",
        ),
        (
            CardBlock.objects.filter(board=board, card__isnull=True).select_related("blocked_by", "unblocked_by"),
            "blocked_at",
        ),
        (
            CardGateTransition.objects.filter(board=board, card__isnull=True).select_related("actor"),
            "created_at",
        ),
    )


def _deleted_card_history_export(board, exported_uids=frozenset(), person_names=None):
    """Yield the board's retained history of hard-deleted cards, for the JSON export (#1796).

    Since #1469 (movements) and #1799 (activities), a hard-deleted card's rows
    stay on its board with ``card`` NULL and the card's uid and title kept as a
    snapshot; its ``CardBlock`` and ``CardGateTransition`` rows do the same
    (#2413). One entry per deleted card, by uid, ordered by its first row:
    ``{"card_uid", "card_title", "movements", "activities", "blocks",
    "gate_transitions"}``, each list shaped exactly like a card's own and
    oldest first. A gate transition's ``movement_index`` points into the same
    entry's ``movements``. ``card_title`` is the newest snapshot among the
    card's rows. Read by the rows' own ``board``, as Board History reads them:
    four queries for fewer than ``_EXPORT_CHUNK_SIZE`` rows of each type, no
    per-card query. Movements and activities, the two large types, each have a
    partial ``card IS NULL`` index (migrations 0146, 0147).

    With more rows than that, the ids and timestamps of every row are read
    first (four light queries). They fix the entries' order, and the entries
    are then built and yielded a group at a time, each group holding the cards
    whose rows together reach ``_EXPORT_CHUNK_SIZE`` (#3357). So the rows and
    entries held at once are bounded by the chunk, or by the one card with the
    longest history, and not by how many deleted cards the board has.

    Not in the CSV export: a CSV row is a card, and the CSV importer creates a
    card from every row, so a deleted card there would come back to life
    (decided: #2414).

    ``exported_uids`` are the uids of the cards the export already carries as
    live cards. This is read after the cards, so a card deleted while the
    export ran can be in both; its entry is left out here so the file names
    each card once (an import would otherwise restore it twice, live and
    deleted).
    """
    _stop_if_client_left()
    size = _EXPORT_CHUNK_SIZE
    person_names = person_names or _PersonNames(board)
    reads = [(rows.order_by(at, "id"), at) for rows, at in _deleted_history_reads(board)]
    pages = [list(rows[:size]) for rows, _ in reads]
    if all(len(page) < size for page in pages):
        yield from _deleted_card_entries(pages, exported_uids, person_names)
        return
    del pages
    # Card uid -> its first timestamp, and its row ids per record type.
    first, row_ids = {}, {}
    for i, (rows, at) in enumerate(reads):
        for pk, uid, when in rows.select_related(None).values_list("pk", "card_uid", at):
            if uid in exported_uids:
                continue
            if uid not in first or when < first[uid]:
                first[uid] = when
            row_ids.setdefault(uid, ([], [], [], []))[i].append(pk)
    group, held = [], 0
    # Sorted as _deleted_card_entries sorts: ties keep first-seen order.
    for uid in sorted(row_ids, key=first.__getitem__):
        group.append(row_ids.pop(uid))
        held += sum(map(len, group[-1]))
        if held >= size:
            _stop_if_client_left()
            yield from _deleted_card_entries(_deleted_history_rows(reads, group), exported_uids, person_names)
            group, held = [], 0
    if group:
        _stop_if_client_left()
        yield from _deleted_card_entries(_deleted_history_rows(reads, group), exported_uids, person_names)


def _deleted_history_rows(reads, group):
    """The rows of one group of deleted cards: a list per record type, fetched by primary key."""
    out = []
    for i, (rows, _) in enumerate(reads):
        ids = [pk for card_rows in group for pk in card_rows[i]]
        out.append(list(rows.filter(pk__in=ids)) if ids else [])
    return out


def _deleted_card_entries(rows_by_type, exported_uids, person_names):
    """Entries for ``rows_by_type`` (movements, activities, blocks, gate transitions), each oldest first."""
    movements, activities, blocks, gate_transitions = rows_by_type
    entries = {}
    newest = {}
    first = {}
    # Movement pk -> its index in its entry's ``movements`` (for
    # movement_index), and the deleted card it belongs to.
    movement_index = {}
    movement_card = {}

    def entry_for(row, at):
        entry = entries.get(row.card_uid)
        if entry is None:
            entry = entries[row.card_uid] = {
                "card_uid": row.card_uid, "card_title": row.card_title,
                "movements": [], "activities": [], "blocks": [], "gate_transitions": [],
            }
        if row.card_uid not in newest or at >= newest[row.card_uid]:
            newest[row.card_uid] = at
            entry["card_title"] = row.card_title
        if row.card_uid not in first or at < first[row.card_uid]:
            first[row.card_uid] = at
        return entry

    for mv in movements:
        entry = entry_for(mv, mv.moved_at)
        movement_index[mv.pk] = len(entry["movements"])
        movement_card[mv.pk] = mv.card_uid
        entry["movements"].append(_movement_export_entry(mv))
    for act in activities:
        entry_for(act, act.created_at)["activities"].append(_activity_export_entry(act, person_names))
    for blk in blocks:
        entry_for(blk, blk.blocked_at)["blocks"].append(_block_export_entry(blk))
    for gt in gate_transitions:
        entry = entry_for(gt, gt.created_at)
        # Only a movement of the same deleted card resolves to an index: the
        # index points into this entry's list.
        index = movement_index if movement_card.get(gt.movement_id) == gt.card_uid else {}
        entry["gate_transitions"].append(_gate_transition_export_entry(gt, index))
    # By each entry's first row of any kind. Timestamps compare as datetimes;
    # the old isoformat-string sort gave the same order (every value is UTC
    # with the same offset).
    return sorted(
        (e for e in entries.values() if e["card_uid"] not in exported_uids),
        key=lambda e: first[e["card_uid"]],
    )


# Rows per chunk of the board export (#1962), cards and deleted-card history. Each chunk is one card query
# plus one query per prefetch; a board of fewer than this many cards exports in
# the same queries as before chunking (see _iter_export_rows). A full first
# page, exactly this many cards, takes the id-list path and adds one query.
_EXPORT_CHUNK_SIZE = 500


# Explicit export ordering (#2774): none of these relations has a model
# ordering, so without it two exports of the same board may differ in key or
# list order. A stable order is what lets a later exporter of the gallery
# samples (#2774, not built yet) compare its output with committed files.
def _by_definition(rows):
    """Card values or plans in their field definition's ``(position, id)`` order."""
    return sorted(rows, key=lambda r: (r.field_definition.position, r.field_definition_id))


def _label_order(label):
    return (label.name, label.pk)


def _prefetched(obj, name):
    """The rows ``prefetch_related(name)`` cached on ``obj``, read without a queryset clone (#3443).

    ``obj.<name>.all()`` on a prefetched manager answers from the cache, but
    builds and clones a new QuerySet on every call. The export loops read a
    dozen relations per card, so on a large board those clones were most of
    the export's CPU. The cached QuerySet already holds its rows, so
    iterating it runs no query and copies nothing; the rows and their order
    are the ones ``.all()`` returns, so the output is unchanged. A relation
    prefetched with ``to_attr=_export_attr(name)`` is read from that list
    first. Without a prefetch it falls back to ``.all()`` (one query), as
    ``services.swimlane_team`` does for ``team_members``.
    """
    parked = obj.__dict__.get(_export_attr(name))
    if parked is not None:
        return parked
    cached = getattr(obj, "_prefetched_objects_cache", {}).get(name)
    if cached is not None:
        return cached
    return getattr(obj, name).all()


def _export_attr(name):
    """The ``to_attr`` an export ``Prefetch`` parks ``name``'s rows on (#3443)."""
    return f"_export_{name}"


def _iter_export_cards(queryset):
    """Yield the export's cards in ``(position, id)`` order, one chunk at a time (#1962).

    A card is released when the next one is asked for (#3357), so a caller
    must take what it needs from each card before going on: a relation read
    later would be queried again.
    """
    for card in _iter_export_rows(queryset, ("position", "id")):
        yield card
        _release_export_card(card)


def _release_export_card(card):
    """Cut the reference cycles between an exported card and its prefetched rows (#3357).

    Each prefetched row points back at the card that lists it, so without this
    a finished card and its history stay in memory until Python's cycle
    collector next runs, which can be many chunks later. The swimlane is this
    card's own instance (``select_related``), with the same cycle, and so is
    an attachment row with its own file field.
    """
    for att in card.__dict__.get(_export_attr("attachments"), ()):
        att.__dict__.pop("file", None)
    swimlane = card._state.fields_cache.get("swimlane")
    if swimlane is not None:
        swimlane.__dict__.pop(_PARKED_SWIMLANE_CUSTOM_FIELD_VALUES, None)
    for name in [name for name in card.__dict__ if name.startswith(_export_attr(""))]:
        del card.__dict__[name]
    card._state.fields_cache.clear()


class _ExportAbandoned(APIException):
    """The client disconnected, so the export was stopped (#3447).

    Nobody receives this answer. 499 and not a 5xx, like ``AnalyticsAbandoned``,
    so it is not logged as a server error.
    """

    status_code = 499
    default_detail = "The client closed the connection."
    default_code = "client_disconnected"


def _stop_if_client_left():
    """End the export once its client has gone.

    No signal (the test client, a management command, WSGI) means "never known
    to have disconnected", so the export runs to its end.
    """
    gone = disconnect_signal()
    if gone is not None and gone.is_set():
        raise _ExportAbandoned()


def _iter_export_rows(queryset, order):
    """Yield ``queryset`` in ``order`` (ending in ``id``), one chunk at a time (#1962).

    The first chunk is a plain ``LIMIT`` page. A board of fewer than
    ``_EXPORT_CHUNK_SIZE`` cards is wholly in a not-full page, so it exports in one card
    query, a single read, as before chunking. A first page that is full
    (``_EXPORT_CHUNK_SIZE`` cards) cannot show the board has no more, so the
    board then reads the whole ordered list of card ids once (integers only, one sort) and emits
    the cards in that list's order, a window of ``_EXPORT_CHUNK_SIZE`` ids at
    a time: first-page cards come from the page already read, the rest are
    fetched by primary key, so the database sorts the board twice in all
    rather than once per chunk (Card has no ``(board, position, id)`` index a
    keyset page could range-scan). Each fetch's ``prefetch_related`` runs for
    that window only, so at most two chunks of cards (the first page and one
    window) are held at a time.

    Why the id list, read before anything is yielded, decides membership and
    order: the export holds no snapshot across its queries, and cards move
    while it runs. Resuming from a ``position`` cursor after the first page
    emitted a first-page card twice when it moved past the cursor, and
    skipped a not-yet-read card that moved below it (an import of the first
    file creates a duplicate card). Every card is emitted once, at its place
    in the id list: a first-page card gone from the list (deleted meanwhile)
    is dropped, one created meanwhile is included, and a card deleted after
    the list was read is skipped when its window is fetched. The
    ``relations`` indexes are built from the cards as they are emitted, so
    they always point at the right entry. A first-page card that moved keeps
    the field values of the first read.

    Not ``QuerySet.iterator()``: that opens a server-side cursor on
    PostgreSQL, which can fail behind a transaction-mode pooler. That mode is
    not supported (docs/architecture/scaling.md), but this export does not
    depend on it. ``id`` breaks position ties
    (positions repeat across columns), which makes the order, and so the
    ``relations`` indexes, reproducible.

    Each chunk first checks that the client is still there (#3447).
    """
    _stop_if_client_left()
    size = _EXPORT_CHUNK_SIZE
    ordered = queryset.order_by(*order)
    first_page = list(ordered[:size])
    if len(first_page) < size:
        yield from first_page
        return
    held = {card.pk: card for card in first_page}
    del first_page
    ids = list(ordered.select_related(None).prefetch_related(None).values_list("pk", flat=True))
    for start in range(0, len(ids), size):
        _stop_if_client_left()
        window = ids[start:start + size]
        missing = [pk for pk in window if pk not in held]
        by_pk = {card.pk: card for card in queryset.filter(pk__in=missing)} if missing else {}
        for pk in window:
            # Popped, so this window is released before the next one is read.
            card = held.pop(pk, None) or by_pk.pop(pk, None)
            if card is not None:
                yield card


def _csv_export_chunks(header, rows, emitted):
    """Yield the CSV export's text, ``_EXPORT_CHUNK_SIZE`` rows at a time (#2585).

    One ``csv.writer`` buffer, emptied after each chunk, so the pieces join to
    the same text a single buffer would hold. The header leads the first chunk,
    so there is always one, even for an empty board. ``emitted`` is a
    one-item list counting the rows written, for the audit row.
    """
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(header)
    for row in rows:
        writer.writerow(row)
        emitted[0] += 1
        if emitted[0] % _EXPORT_CHUNK_SIZE == 0:
            yield buf.getvalue()
            buf.seek(0)
            buf.truncate()
    if buf.tell():
        yield buf.getvalue()


async def _stream_under_asgi(chunks, board_id, what="CSV export"):
    """Hand a sync chunk generator to an ASGI server one chunk at a time (#2585).

    ``chunks`` yields ``str`` (the CSV, encoded here as UTF-8) or ``bytes``
    (the export with files, #2897, passed through as they are).

    Django consumes a synchronous iterator whole before sending it under ASGI,
    which would put the body back in memory. Each ``next`` runs on the
    request's sync thread, where its database connection lives. This bounds
    the rows being built, not the bytes: daphne applies no backpressure, so
    what a slow client has not read waits in the proxy's or server's buffer.
    The caller's permissions were decided when the request was made.

    A failure after the response started must not escape: under daphne it
    stops the loop that reaps every application instance in the process, and
    ending the iteration normally would send a truncated file as a complete
    one. ``CancelledError`` is what Django's handler treats as "stop sending":
    the body is never terminated, so the client or proxy sees a failed
    download once it times out.
    """
    done = object()
    pull = sync_to_async(next)
    while True:
        try:
            chunk = await pull(chunks, done)
            # Encoded here so that an encoding error is caught too.
            if chunk is not done and not isinstance(chunk, bytes):
                chunk = chunk.encode("utf-8")
        except _ExportAbandoned:
            raise asyncio.CancelledError
        except Exception:
            logger.exception("%s of board %s failed after the response started", what, board_id)
            raise asyncio.CancelledError
        if chunk is done:
            return
        yield chunk


# A board's JSON export up to this size stays in memory and is sent whole; a
# larger one is on disk while it is built and sent (#3357).
_EXPORT_SPOOL_MEMORY_BYTES = 1024 * 1024
_EXPORT_SEND_BYTES = 64 * 1024


class _SpooledFileResponse(StreamingHttpResponse):
    """A streamed response that also closes ``spool``, the temporary file its body reads (#3357).

    Django calls ``close()`` once it has sent the body or stopped sending it. A
    ``finally`` in the body's generator would not run if the body was never
    started, and an async body has no ``close`` for Django to register.
    """

    def __init__(self, spool, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._spool = spool

    def close(self):
        try:
            super().close()
        finally:
            self._spool.close()


def _unless_client_left(response, spool):
    """``response``, or an empty one if the client has left, so that ``spool`` is closed promptly (#3357)."""
    gone = disconnect_signal()
    if gone is None or not gone.is_set():
        return response
    spool.close()
    return HttpResponse(status=status.HTTP_204_NO_CONTENT)


def _json_file_response(request, board, spool):
    """Serve the JSON export written to ``spool``, a piece at a time when it is large (#3357)."""
    size = spool.tell()
    spool.seek(0)
    if size <= _EXPORT_SPOOL_MEMORY_BYTES:
        with spool:
            return HttpResponse(spool.read(), content_type="application/json")
    body = iter(functools.partial(spool.read, _EXPORT_SEND_BYTES), b"")
    if isinstance(request._request, ASGIRequest):
        body = _stream_under_asgi(body, board.pk, "JSON export")
    response = _SpooledFileResponse(spool, body, content_type="application/json")
    # The size is known, so a download that stops early is seen as incomplete.
    response["Content-Length"] = str(size)
    return response


def _relations_export(board, card_index):
    """The board's card relations (#1448) as ``{from, kind, to}``, for the JSON export.

    ``from`` and ``to`` are indexes into the export's ``cards`` list. A live
    card has no other key in the file: it carries no id or uid, and a title
    (even with its swimlane) is not unique. The index is also how the file
    already cross-references (a gate transition's ``movement_index``), and the
    importer creates the cards in file order, so an index names the same card
    on both sides. Stored direction is kept: ``blocks`` reads "from blocks
    to", and ``relates_to`` (symmetric) is stored lower card id first. One
    query; a relation with an end outside the export is left out.
    """
    rows = (
        CardRelation.objects.filter(from_card__board=board)
        .order_by("id")
        .values_list("from_card_id", "relation_type", "to_card_id")
    )
    return [
        {"from": card_index[src], "kind": kind, "to": card_index[dst]}
        for src, kind, dst in rows
        if src in card_index and dst in card_index
    ]


def _external_ref_export(card):
    """The card's MR/PR link (#352) as ``{provider, ref, url}``, or None.

    Reads the select_related() cache; a card with no row raises
    RelatedObjectDoesNotExist (an ObjectDoesNotExist), mapped to None here.
    """
    try:
        ref = card.external_ref
    except CardExternalRef.DoesNotExist:
        return None
    return {"provider": ref.provider, "ref": ref.ref, "url": ref.url}


_IMPORT_SKIP_KEYS = (
    "cards", "comments", "checklist_items", "label_refs", "movements", "activities",
    # Not an option skip: colors replaced with the default because they were
    # not hex (#2093). Kept here so every import reports the same shape.
    "colors",
    # Not an option skip either (#2198): card and checklist item assignee names
    # that matched no user in the importer's visible pool (Rule 5), so the card
    # or item imported unassigned. Counts references, not distinct names.
    "assignees",
    # Additive (#2413): block and gate history, live and deleted cards, left
    # out with ``history`` off.
    "blocks", "gate_transitions",
    # Additive (#1448): card relations left out with ``cards`` off.
    "relations",
    # Additive (#2761): swimlane default-team usernames that matched no user the
    # importer can see (Rule 5), so the person is not on the imported team.
    "team_members",
    # Additive (#2761): board settings that name a column or field the file does
    # not define (commitment column, swimlane rollup field), left unset.
    "board_settings",
    # Additive (#1392): person field values, on cards and swimlanes, whose
    # username matched no user the importer can see (Rule 5), left unset.
    "person_values",
)


def _limit_error(message):
    """An error detail for a count cap, tagged ``limit_exceeded`` (#1903).

    Helpers return their error as a string that the view wraps in
    ``{"detail": ...}``; an ``ErrorDetail`` is still a string, and its
    ``code`` is what ``BoardImportExportMixin.finalize_response`` copies into
    the body, so a cap does not fall back to ``invalid_import``.
    """
    return ErrorDetail(message, code=ImportErrorCode.LIMIT_EXCEEDED)


_IMPORT_ACTIONS = frozenset({"import_board", "import_trello"})


def _with_import_error_code(response):
    """Add ``code`` beside ``detail`` on an import error body that lacks one (#1903).

    The sites with a specific code set it themselves; this is the backstop
    that makes the contract hold for every error body the two import actions
    return, including the ones DRF builds for a raised exception (a missing
    group's 404, a throttle's 429), whose ``detail`` carries its own code.
    A body without a ``detail`` key (none today) is left alone.
    """
    data = getattr(response, "data", None)
    if response.status_code >= 400 and isinstance(data, dict) and "detail" in data and "code" not in data:
        data["code"] = fallback_code(data["detail"], response.status_code)
    return response


def _flatten_serializer_errors(errors):
    """First message of a DRF error structure, for a flat ``{"detail": ...}``."""
    if isinstance(errors, dict):
        for key, value in errors.items():
            message = _flatten_serializer_errors(value)
            if key in ("non_field_errors", "detail"):
                return message
            return f"'{key}': {message}"
    if isinstance(errors, list) and errors:
        return _flatten_serializer_errors(errors[0])
    return str(errors)


def _parse_import_options(raw, serializer_class):
    """Parse the ``options`` multipart field of ``POST /boards/import/`` (#119).

    The endpoint is multipart-only (it carries the file), so ``options``
    arrives as a JSON-encoded string, the same convention as the Trello
    importer's ``mapping`` field. Returns ``(options, error_detail)``: an
    absent or blank field yields every flag ``True`` — the pre-#119
    behavior — and any malformed value is a 400 rather than a silent default.
    """
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return {key: True for key in ImportOptionsSerializer.OPTION_KEYS}, None
    if not isinstance(raw, str):
        return None, "'options' must be a JSON object."
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return None, "'options' is not valid JSON."
    if not isinstance(data, dict):
        return None, "'options' must be a JSON object."
    ser = serializer_class(data=data)
    if not ser.is_valid():
        # An unknown key is echoed back; bound it like every other echo (#1507).
        message = _bounded_text(_flatten_serializer_errors(ser.errors), _IMPORT_SERIALIZER_ECHO_MAX)
        return None, f"Invalid 'options': {message}"
    return dict(ser.validated_data), None


def _validate_import_field_sets(raw, field_names, swimlane_names):
    """Validate a JSON import's ``field_sets`` list (#2570).

    Returns ``(entries, error_detail)``. Each set names its members by custom
    field name and its lanes by swimlane name, like stage tracks. A field may
    belong to at most one set, and at most ``SET_CAP`` sets are accepted, the
    same rules the field-set API applies one request at a time.
    """
    if raw is None:
        return [], None
    if not isinstance(raw, list):
        return None, "'field_sets' must be a list."
    if len(raw) > CustomFieldSet.SET_CAP:
        return None, f"'field_sets' has {len(raw)} entries; a board may define at most {CustomFieldSet.SET_CAP}."
    entries, names, members = [], set(), set()
    sizes, scopes = set(CustomFieldSet.Size.values), set(CustomFieldSet.Scope.values)
    for i, fs in enumerate(raw):
        where = f"'field_sets' entry at index {i}"
        if not isinstance(fs, dict):
            return None, f"{where} must be an object."
        name = fs.get("name")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 100 or "\x00" in name:
            return None, f"{where}: 'name' must be a non-empty string of at most 100 characters."
        name = name.strip()
        if name in names:
            return None, f"{where}: duplicate field set name {_bounded_repr(name)}."
        names.add(name)
        desc = fs.get("description")
        if desc is not None and (
            not isinstance(desc, str) or len(desc) > CustomFieldSet.MAX_DESCRIPTION_LENGTH or "\x00" in desc
        ):
            return None, f"{where}: 'description' must be a string of at most {CustomFieldSet.MAX_DESCRIPTION_LENGTH} characters."
        size = fs.get("default_size", CustomFieldSet.Size.SUMMARY)
        scope = fs.get("scope", CustomFieldSet.Scope.ALL)
        if not isinstance(size, str) or size not in sizes:
            return None, f"{where}: unknown 'default_size' {_bounded_repr(size)}."
        if not isinstance(scope, str) or scope not in scopes:
            return None, f"{where}: unknown 'scope' {_bounded_repr(scope)}."
        fields = fs.get("fields") or []
        lanes = fs.get("swimlanes") or []
        if not isinstance(fields, list) or not isinstance(lanes, list):
            return None, f"{where}: 'fields' and 'swimlanes' must be lists."
        for fname in fields:
            if not isinstance(fname, str) or fname not in field_names:
                return None, f"{where}: 'fields' references a field not in 'custom_fields': {_bounded_repr(fname)}"
            if fname in members:
                return None, f"{where}: field {_bounded_repr(fname)} is already in another set."
            members.add(fname)
        for lname in lanes:
            if not isinstance(lname, str) or lname not in swimlane_names:
                return None, f"{where}: 'swimlanes' references an undefined swimlane: {_bounded_repr(lname)}"
        # A lane-scoped set with no lanes is kept as it is (deleting its last
        # lane leaves exactly that), so a round-trip does not change behavior.
        entries.append({
            "name": name, "description": (desc or "").strip() or None,
            "default_size": size, "scope": scope, "fields": fields,
            "swimlanes": lanes if scope == CustomFieldSet.Scope.SWIMLANES else [],
        })
    return entries, None


def _validate_import_field_definitions(raw, serializer_class, model, pin_attr, list_name):
    """Validate a JSON import's ``custom_fields`` / ``swimlane_custom_fields`` list.

    Returns ``(validated_data_list, error_detail)``. Each entry runs through
    the same serializer the field-definition API uses, so an import cannot
    create a definition the API would refuse (bad choices, a malformed
    ``choice_colors`` map, a NUL byte in a name).

    The serializer is run *without* a ``board`` context on purpose: with one,
    its name-uniqueness and cap checks query the database, and every entry of
    a not-yet-created batch would see zero siblings — so a file with 40 card
    fields or 5 pinned ones would pass one entry at a time. Those per-board
    rules are applied here, over the whole list, instead. ``position`` is
    read-only on the serializer; the list order is the position.
    """
    if raw is None:
        return [], None
    if not isinstance(raw, list):
        return None, f"'{list_name}' must be a list."
    if len(raw) > model.MAX_PER_BOARD:
        return None, f"'{list_name}' has {len(raw)} entries; a board may define at most {model.MAX_PER_BOARD}."
    validated = []
    for i, entry in enumerate(raw):
        if not isinstance(entry, dict):
            return None, f"'{list_name}' entry at index {i} must be an object."
        # The tier rule (#2439) needs a board to count against and raises
        # without one (#1075); this batch has none yet, so it opts out with the
        # explicit marker and _validate_import_lane_tiers checks the whole list.
        ser = serializer_class(data=entry, context={"tiers_checked_by_caller": True})
        if not ser.is_valid():
            # DRF messages can quote the value ('"x" is not a valid choice'),
            # so the message is bounded like every other echo (#1507).
            message = _bounded_text(_flatten_serializer_errors(ser.errors), _IMPORT_SERIALIZER_ECHO_MAX)
            return None, f"'{list_name}' entry at index {i}: {message}"
        validated.append(dict(ser.validated_data))
    dupes = _duplicates_detail(f"{list_name} names", [v["name"] for v in validated])
    if dupes:
        return None, dupes
    # Count each pin pool separately (#1922): pinned dimensions draw from
    # their own cap, so a board exported with 2 generic pins and 3 pinned
    # dimensions must import. ``pin_pool_cap`` is the same pool rule the API
    # write path enforces through ``assert_definition_caps``.
    from boards.serializers import pin_pool_cap

    has_dimension_pool = getattr(model, "MAX_PINNED_DIMENSIONS_PER_BOARD", None) is not None
    for dimension_pool in ((False, True) if has_dimension_pool else (False,)):
        pinned = sum(
            1 for v in validated
            if v.get(pin_attr) and bool(v.get("is_dimension")) == dimension_pool
        )
        cap, _message = pin_pool_cap(model, is_dimension=dimension_pool)
        if pinned > cap:
            kind = "checks" if dimension_pool else "fields"
            return None, (
                f"'{list_name}' pins {pinned} {kind} with '{pin_attr}'; "
                f"at most {cap} are allowed."
            )
    return validated, None


def _validate_import_parent_settings(data):
    """Return ``(settings_dict, error_detail)`` for a JSON import (#2454).

    The parent-item names and the child-cards flag ride along with an export.
    The names go through the same ``_clean_parent_name`` as the API write, so
    an import cannot smuggle in a bidi override or control character that the
    PATCH would refuse. Absent keys (an export from before #2454) leave the
    column defaults. A new board has no links and no board defaults to it, so
    the flag write cannot bypass ``check_flag_flip``.
    """
    from rest_framework import serializers as drf

    from boards.serializers import _clean_parent_name

    out = {}
    for key in ("parent_name_singular", "parent_name_plural"):
        if key not in data or data[key] is None:
            continue
        raw = data[key]
        if not isinstance(raw, str):
            return None, f"'{key}' must be a string."
        try:
            out[key] = _clean_parent_name(raw)
        except drf.ValidationError as exc:
            return None, f"'{key}': {exc.detail[0]}"
    if data.get("cards_can_have_children") is not None:
        if not isinstance(data["cards_can_have_children"], bool):
            return None, "'cards_can_have_children' must be true or false."
        out["cards_can_have_children"] = data["cards_can_have_children"]
    # #1923: the "let the assignee move it anyway" switch rides along. The
    # importer becomes the new board's admin, so restoring it widens nobody's
    # access; an export from before #1923 omits it and the column default (off) stays.
    if data.get("allow_assignee_override") is not None:
        if not isinstance(data["allow_assignee_override"], bool):
            return None, "'allow_assignee_override' must be true or false."
        out["allow_assignee_override"] = data["allow_assignee_override"]
    # #2891: the card section switches ride along, validated like the PATCH
    # (known keys, boolean values). An export from before #2891 omits them and
    # the column default (every section on) stays; a partial map fills the
    # missing keys with on. Display only, so restoring them widens nothing.
    # The file's ``child_cards`` is ignored whatever its value: it mirrors
    # ``cards_can_have_children`` (carried above), so it never fails an import.
    if data.get("card_sections") is not None:
        from ..card_sections import card_sections_error

        sections = data["card_sections"]
        if isinstance(sections, dict):
            sections = {k: v for k, v in sections.items() if k != "child_cards"}
        reason = card_sections_error(sections)
        if reason:
            # _encodable: a lone surrogate in an unknown key would 500 the renderer.
            return None, f"'card_sections' {_encodable(reason)}"
        out["card_sections"] = stored_card_sections(sections)
    # #2894: weight enforcement and a switch to card counts ride along. Without
    # them a switched board imports with the model default (enforced), so every
    # weight limit, a lane's own included, refuses by a weight the hidden
    # Weight section no longer shows. Absent keys (an older file) keep the
    # defaults: enforced, not switched. The marker is only valid as the
    # service writes it: switched requires enforcement off.
    for key in ("enforce_weight_limits", "weight_limits_suspended"):
        if data.get(key) is not None:
            if not isinstance(data[key], bool):
                return None, f"'{key}' must be true or false."
            out[key] = data[key]
    if out.get("weight_limits_suspended") and out.get("enforce_weight_limits", True):
        return None, "'weight_limits_suspended' is true only with 'enforce_weight_limits' false."
    # #3611: what a restore puts back is internal and not in the file. A
    # switched board imports so that a restore enforces every weight limit
    # again, as on a new board: with it off, a restore would leave the column
    # limits informational, or not be offered at all. Files from the 1.3
    # alphas carry a ``weight_limits_restore_enforcement`` key; it is ignored
    # whatever its value.
    if out.get("weight_limits_suspended"):
        out["weight_limits_restore_enforcement"] = True
    return out, None


# #2973: the board behavior and display settings a JSON backup carries since
# 1.3. Every key is additive: an older importer ignores it, and a file without
# it (any earlier export) keeps the column default. ``export_min_role`` is
# deliberately not among them: a file must not choose who may export the board
# it creates (see export_parity_registry.EXEMPT).
_IMPORT_BOARD_BOOL_SETTINGS = (
    "enforce_wip_limits", "enforce_wip_hard", "show_wip_at_limit", "show_row_chip_field_names",
    # #3174: the column-rules lock. Additive: a file without it imports with
    # the lock off, which is how every earlier export behaves.
    "always_show_column_rules",
    # #1456. Additive: a file without it imports with one order for all lanes.
    "per_swimlane_field_order",
)
_IMPORT_CARD_DENSITIES = ("comfortable", "standard", "dense")


def _validate_import_board_behavior(data):
    """Return ``(board_kwargs, error_detail)`` for the settings carried since #2973.

    Same rules as the board PATCH (``BoardSerializer``), so a file cannot plant
    a value the API refuses: a known card density, a list of known priorities
    (deduplicated in order, as the PATCH does), strict booleans. The staleness
    threshold and warning percentage are validated with the other 1.3 board
    settings in ``_validate_import_board_settings`` (#2913). Absent or null
    keys leave the column defaults, which is how every export from before 1.3
    imports.
    """
    from visiban.utils import MAX_ALLOWED_PRIORITIES_LENGTH

    out = {}
    priorities = data.get("allowed_priorities")
    if priorities is not None:
        valid = {p[0] for p in Card.Priority.choices}
        if (
            not isinstance(priorities, list)
            or len(priorities) > MAX_ALLOWED_PRIORITIES_LENGTH
            or not all(isinstance(v, str) and v in valid for v in priorities)
        ):
            return None, "'allowed_priorities' must be a list of priority values: " + str(sorted(valid)) + "."
        # Dedupe in order, matching BoardSerializer.validate_allowed_priorities.
        out["allowed_priorities"] = list(dict.fromkeys(priorities))
    density = data.get("card_density")
    if density is not None:
        if density not in _IMPORT_CARD_DENSITIES:
            return None, "'card_density' must be one of: " + str(sorted(_IMPORT_CARD_DENSITIES)) + "."
        out["card_density"] = density
    for key in _IMPORT_BOARD_BOOL_SETTINGS:
        if data.get(key) is not None:
            if not isinstance(data[key], bool):
                return None, f"'{key}' must be true or false."
            out[key] = data[key]
    return out, None


def _default_team_error(value):
    """A swimlane ``default_team`` (#2761): null, or a list of usernames, at most the API's cap."""
    from ..serializers import SwimlaneAdminSerializer

    if value is None:
        return None
    if not isinstance(value, list) or not all(isinstance(v, str) and v.strip() for v in value):
        return "must be a list of usernames"
    if len(value) > SwimlaneAdminSerializer.MAX_DEFAULT_TEAM:
        return f"has more than {SwimlaneAdminSerializer.MAX_DEFAULT_TEAM} entries"
    # Same bound as every other username in the file: these names go into the
    # same resolver query.
    username_len = _field_max_length(get_user_model(), "username")
    if any(len(v) > username_len for v in value):
        return f"has a username longer than {username_len} characters"
    return None


def _validate_import_board_settings(data):
    """Return ``(board_kwargs, refs, error_detail)`` for the 1.3 board settings (#2761).

    Same rules as the board PATCH, so a file cannot plant a value the API
    refuses: the time zone must be a tz database key, the preset a known id,
    the health fields the serializers' ranges. Absent or null keys leave the
    column defaults (a file from before #2761). ``refs`` holds the two
    settings a file carries by *name* (commitment column, rollup field); they
    are resolved to this board's new ids after the rows exist, and a name the
    file does not define is dropped and counted rather than failing the
    import. Health history is not imported: the manual status is attributed to
    the importer (``health_status_changed_by/at``), never to the file.
    """
    from groups.health import HealthStatus
    from groups.models import HEALTH_NOTE_MAX_LENGTH
    from groups.serializers import HEALTH_REVIEW_DAYS_MAX

    from ..models import BoardPresetId

    kwargs, refs = {}, {}
    tz = data.get("time_zone")
    if tz is not None:
        if not isinstance(tz, str):
            return None, None, "'time_zone' must be a string."
        if tz and tz not in _available_time_zones():
            return None, None, "'time_zone' must be an IANA time zone name such as America/Los_Angeles, or null for UTC."
        kwargs["time_zone"] = tz or None
    preset = data.get("default_preset")
    if preset is not None:
        if not isinstance(preset, str) or preset not in BoardPresetId.values:
            return None, None, "'default_preset' must be one of: " + str(sorted(BoardPresetId.values)) + ", or null."
        kwargs["default_preset"] = preset
    status_value = data.get("health_status")
    if status_value is not None:
        if not isinstance(status_value, str) or status_value not in HealthStatus.values:
            return None, None, "'health_status' must be null, \"on_track\", \"at_risk\" or \"off_track\"."
        kwargs["health_status"] = status_value
        note = data.get("health_status_note")
        if note is not None:
            if not isinstance(note, str) or "\x00" in note:
                return None, None, "'health_status_note' must be a string without NUL characters."
            # The POST health-status write flattens whitespace and nulls an empty note.
            note = " ".join(note.split())
            if len(note) > HEALTH_NOTE_MAX_LENGTH:
                return None, None, f"'health_status_note' must be at most {HEALTH_NOTE_MAX_LENGTH} characters."
            kwargs["health_status_note"] = note or None
    days = data.get("health_review_days")
    if days is not None:
        if isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= HEALTH_REVIEW_DAYS_MAX:
            return None, None, f"'health_review_days' must be a whole number from 1 to {HEALTH_REVIEW_DAYS_MAX}, or null."
        kwargs["health_review_days"] = days
    if data.get("health_auto_enabled") is not None:
        if not isinstance(data["health_auto_enabled"], bool):
            return None, None, "'health_auto_enabled' must be true or false."
        kwargs["health_auto_enabled"] = data["health_auto_enabled"]
    off_track = data.get("health_off_track_cards")
    if off_track is not None:
        if isinstance(off_track, bool) or not isinstance(off_track, int) or not 1 <= off_track <= 1000:
            return None, None, "'health_off_track_cards' must be a whole number from 1 to 1000."
        kwargs["health_off_track_cards"] = off_track
    # Staleness (#2913, #2973): carried since 1.3; a file without them keeps
    # the model defaults. The threshold follows the AC-13 rules, as a column
    # PATCH does, except that an int 0 is kept: the board API accepts 0, so
    # an exported board stored at 0 must import. Past 36500 is refused.
    if data.get("staleness_threshold_days") is not None:
        from ..services.staleness import StalenessDaysError, parse_staleness_days

        raw_days = data["staleness_threshold_days"]
        try:
            if isinstance(raw_days, int) and not isinstance(raw_days, bool) and raw_days == 0:
                # The board API accepts 0 (PositiveIntegerField, max-only
                # validator), so a board stored at 0 must re-import; the
                # AC-13 "1 day or more" rule is for columns and new input.
                kwargs["staleness_threshold_days"] = 0
            else:
                kwargs["staleness_threshold_days"] = parse_staleness_days(raw_days, allow_empty=False, board_default=True)
        except StalenessDaysError as exc:
            return None, None, f"'staleness_threshold_days': {exc}"
    warn_pct = data.get("stale_warning_pct")
    if warn_pct is not None:
        if isinstance(warn_pct, bool) or not isinstance(warn_pct, int) or not 0 <= warn_pct <= 100:
            return None, None, "'stale_warning_pct' must be a whole number from 0 to 100."
        kwargs["stale_warning_pct"] = warn_pct
    for key in ("commitment_column", "swimlane_rollup_field", "class_of_service_field"):
        if data.get(key) is not None:
            if not isinstance(data[key], str):
                return None, None, f"'{key}' must be a column or field name, or null."
            refs[key] = data[key]
    return kwargs, refs, None


def _import_class_limits(board, field_name, col_data, column_map, card_field_map, skipped):
    """Restore the class of service field and the column class limits (#1103), by name.

    Only a dropdown of this file can be the class field, the API's rule. A
    field or a class the file does not have is skipped and counted, like the
    rollup field: the rest of the board is still worth importing.
    """
    field = None
    if field_name is not None:
        field = card_field_map.get(field_name)
        if field is None or field.field_type != CustomFieldDefinition.FieldType.DROPDOWN:
            field = None
            skipped["board_settings"] += 1
        else:
            board.class_of_service_field = field
            Board.objects.filter(pk=board.pk).update(class_of_service_field=field)
    choices = set(field.choices_json or []) if field is not None else set()
    for col in col_data:
        submitted = col.get("class_wip_limits") or {}
        limits = {name: n for name, n in submitted.items() if name in choices}
        skipped["board_settings"] += len(submitted) - len(limits)
        if limits:
            column = column_map[col["name"]]
            column.class_wip_limits = {"field": field.pk, "limits": limits}
            column.save(update_fields=["class_wip_limits"])


DIMENSIONS_REENABLED_WARNING = (
    "Checks was turned back on for this board: an entry requirement in the "
    "file needs a check to be done, and it can't be met with Checks off."
)


DIMENSIONS_REENABLED_FOR_TRACKS_WARNING = (
    "Checks was turned back on for this board: a column in the file shows a "
    "check, and it can't be shown with Checks off."
)


def _reenable_dimensions_for_requirements(board):
    """Turn Dimensions back on when the file kept it off but has a ``satisfied``
    requirement or a stage track (#2891).

    The API refuses either combination in both directions (owner rulings
    2026-12-05); an import keeps the requirement or track, the admin's rule,
    and turns the display-only switch on rather than refusing the file.
    Returns the warning to show, or an empty list.
    """
    sections = stored_card_sections(board.card_sections)
    if sections["dimensions"]:
        return []
    if ColumnEntryRequirement.objects.filter(
        column__board=board, operator=ColumnEntryRequirement.Operator.SATISFIED,
    ).exists():
        warning = DIMENSIONS_REENABLED_WARNING
    elif StageTrack.objects.filter(column__board=board).exists():
        warning = DIMENSIONS_REENABLED_FOR_TRACKS_WARNING
    else:
        return []
    board.card_sections = {**sections, "dimensions": True}
    board.save(update_fields=["card_sections"])
    return [warning]


def _import_entry_requirements(col_data, column_map, field_map, field_set_map):
    """Create each imported column's entry requirements (#1923); return warnings.

    Names are resolved against this file's own fields and field sets. A
    requirement whose name matches nothing is skipped with a warning rather than
    failing the import, like an unknown assignee. A column that ends with no
    requirement imports with enforcement off, since a mode with nothing to check
    is not a state the replace-all write can produce. Imports are exempt from
    enforcement (Rule 14), and no ``CardOverride`` is imported: the override log
    is a record of who moved what on the source board, not board structure.
    """
    rows, warnings = [], []
    for col in col_data:
        column = column_map[col["name"]]
        kept = 0
        for req in col.get("entry_requirements") or ():
            field = field_map.get(req["field"]) if req.get("field") else None
            field_set = field_set_map.get(req["field_set"]) if req.get("field_set") else None
            if field is None and field_set is None:
                target = req.get("field") or req.get("field_set")
                warnings.append(
                    f"Skipped an entry requirement on column {_bounded_repr(col['name'])}: "
                    f"{_bounded_repr(target)} is not a field or field set in this file."
                )
                continue
            # Same checks as the PUT, so a file can't plant a row the API would
            # refuse (an operator the field type can't take, a min_count of 0).
            operator = req["operator"]
            reason = None  # pragma: no mutate -- equivalent: reason is only truth-tested (`if reason:`), and "" is as falsy as None (#2768)
            if field is not None and operator not in operators_for(
                field.field_type, is_dimension=field.is_dimension,
            ):
                reason = f"{operator} is not valid for a {field.field_type} field"
            else:
                try:
                    operand = _clean_operand(
                        operator, req.get("operand"),
                        0,  # pragma: no mutate -- equivalent: the index only keys the EntryRequirementsInvalid error dict, which this importer catches and discards (#2768)
                    )
                except EntryRequirementsInvalid:
                    reason = "its operand is not valid for that operator"
            if reason:
                warnings.append(
                    f"Skipped an entry requirement on column {_bounded_repr(col['name'])}: {reason}."
                )
                continue
            rows.append(ColumnEntryRequirement(
                column=column, field_definition=field, field_set=field_set, operator=operator,
                operand=operand, position=kept,
            ))
            kept += 1
        mode = col.get("entry_enforcement")
        if kept and mode:
            column.entry_enforcement = mode
            column.save(update_fields=["entry_enforcement"])
    ColumnEntryRequirement.objects.bulk_create(rows)
    return warnings


def _import_computed_values(board, entries, column_map, field_map, label_map):
    """Create the file's computed value definitions (#2856); return warnings.

    Every reference is a name, resolved only against the maps of the rows this
    import just created on ``board``, so nothing in a file can attach to
    another board's field, label or column. No id is read from the file.

    A definition whose field cannot be resolved to a number field has nothing
    to compute and is skipped. An unresolved label or column keeps the
    definition with that reference empty, the state deleting the label or
    column leaves behind: it counts no cards until an admin edits it (#1075),
    never every card.

    ``show_on_share_link`` (#3224) is absent in older files, which means off.

    ``group_by`` (#2664) is absent in older files, which means swimlane. A
    field grouping names its dropdown field by name, resolved only against
    this import's fields; one that does not resolve to a dropdown is skipped
    with a warning, since the widget has no groups without it.
    """
    rows, warnings = [], []
    for entry in entries:
        aggregate = entry.get("aggregate", ComputedValueDefinition.Aggregate.SUM)
        group_by = entry.get("group_by", ComputedValueDefinition.GroupBy.SWIMLANE)
        group_field = None
        if group_by == ComputedValueDefinition.GroupBy.FIELD:
            group_name = entry.get("group_field")
            group_field = field_map.get(group_name)
            if group_field is None or group_field.field_type != CustomFieldDefinition.FieldType.DROPDOWN:
                warnings.append(
                    f"Skipped a computed value: {_bounded_repr(group_name)} is not "
                    "a dropdown field in this file."
                )
                continue
        field_name = entry.get("field")
        field = None
        if field_name is not None:
            field = field_map.get(field_name)
            if field is None or field.field_type != CustomFieldDefinition.FieldType.NUMBER:
                warnings.append(
                    f"Skipped a computed value: {_bounded_repr(field_name)} is not "
                    "a number field in this file."
                )
                continue
        scope = entry.get("card_scope", ComputedValueDefinition.CardScope.ALL)
        scope_label, column_ids = None, []
        if scope == ComputedValueDefinition.CardScope.LABEL:
            name = entry.get("scope_label")
            if name is not None:
                scope_label = label_map.get(name)
                if scope_label is None:
                    warnings.append(
                        f"A computed value imports with no label: {_bounded_repr(name)} was not "
                        "imported. It counts no cards until an admin picks a label."
                    )
        elif scope == ComputedValueDefinition.CardScope.COLUMNS:
            for name in dict.fromkeys(entry.get("scope_columns") or ()):
                if name in column_map:
                    column_ids.append(column_map[name].pk)
                else:
                    warnings.append(
                        f"A computed value imports without a column: {_bounded_repr(name)} "
                        "is not a column in this file."
                    )
        label = (entry.get("label") or "").strip()
        placement = entry.get("placement", ComputedValueDefinition.Placement.SWIMLANE)
        rows.append(ComputedValueDefinition(
            board=board,
            position=len(rows),
            label=label or default_computed_value_label(aggregate, field),
            aggregate=aggregate,
            field=field,
            card_scope=scope,
            scope_label=scope_label,
            scope_column_ids=column_ids,
            filter_mode=entry.get("filter_mode", ComputedValueDefinition.FilterMode.FOLLOW),
            placement=placement,
            group_by=group_by,
            group_field=group_field,
            # #3224: only a real ``true`` on a swimlane value turns sharing on;
            # an older file, any other value or a Summary widget imports off.
            # Import never creates a share link, so this publishes nothing by
            # itself.
            show_on_share_link=(
                entry.get("show_on_share_link") is True
                and placement == ComputedValueDefinition.Placement.SWIMLANE
            ),
        ))
    ComputedValueDefinition.objects.bulk_create(rows)
    return warnings


def _validate_import_lane_tiers(swimlane_field_defs, raw_cap):
    """Return ``(lane_details_cap, error_detail)`` for a JSON import (#2439).

    The batch-wide half of ``assert_band_tiers``: at most ``BAND_MAX`` Band and at most
    the cap in Details, over the whole list in file order (its position). An
    export from before #2439 carries neither key, so every row imports NULL
    (a legacy board) and the cap is the default.
    """
    from boards.models import Board

    allowed = [value for value, _label in Board.LANE_DETAILS_CAP_CHOICES]
    if raw_cap is None:
        cap = Board._meta.get_field("lane_details_cap").default
    elif not isinstance(raw_cap, int) or isinstance(raw_cap, bool) or raw_cap not in allowed:
        # Strict int: 6.0 == 6 would otherwise pass and reach the column as a float.
        return None, f"'lane_details_cap' must be one of {allowed}."
    else:
        cap = raw_cap
    rows = [
        {"id": i, "position": i, "band_visibility": attrs.get("band_visibility")}
        for i, attrs in enumerate(swimlane_field_defs)
    ]
    if lane_field_tiers.is_legacy(rows):
        return cap, None
    try:
        lane_field_tiers.check_tier_counts(
            lane_field_tiers.resolve_tiers(rows, cap).values(), cap
        )
    except drf_serializers.ValidationError as exc:
        return None, f"'swimlane_custom_fields': {_flatten_serializer_errors(exc.detail)}"
    return cap, None


def _imported_person(name, user_map):
    """The stored form of a file's person *name*, or ``None`` if it matches nobody.

    Only a username counts, and only against the importer's pool (Rule 5): a
    file can't name a person by id. Board membership is not asked for, as for
    default teams: the new board has no members yet, and someone who is not one
    reads "Former member" until they are added (ADR 0037).
    """
    user = (user_map or {}).get(name.lower()) if isinstance(name, str) else None
    return None if user is None else str(user.pk)


def _imported_activity_values(act_data, event_type, user_map):
    """``(from_value, to_value, value_type)`` of one imported activity (#1392).

    A person change keeps its type marker only when every name in it matches.
    Otherwise both stay as the file wrote them, as plain text, so one row never
    mixes an id with a name.
    """
    values = act_data.get("from_value", ""), act_data.get("to_value", "")
    person = CustomFieldDefinition.FieldType.PERSON.value
    if event_type == CardActivity.EventType.CUSTOM_FIELD_CHANGED and act_data.get("value_type") == person:
        ids = [_imported_person(name, user_map) if name else "" for name in values]
        if None not in ids:
            return *ids, person
    return *values, None


def _imported_person_names(data, options, card_field_defs, swimlane_field_defs):
    """The distinct usernames the file's person values and history name (#1392).

    They feed the same ``IN`` query as card usernames, so they are bounded the
    same way: a name too long to be a username is dropped, and so is everything
    past ``_IMPORT_MAX_USERNAMES``. Neither can match, so each imports unset and
    is counted as skipped.
    """
    max_length = _field_max_length(get_user_model(), "username")
    seen = set()
    for name in _file_person_names(data, options, card_field_defs, swimlane_field_defs):
        if len(name) > max_length or name.lower() in seen:
            continue
        if len(seen) >= _IMPORT_MAX_USERNAMES:
            return
        seen.add(name.lower())
        yield name


def _file_person_names(data, options, card_field_defs, swimlane_field_defs):
    person = CustomFieldDefinition.FieldType.PERSON
    cards = data.get("cards", []) if options["cards"] else []
    for owners, definitions in ((cards, card_field_defs), (data["swimlanes"], swimlane_field_defs)):
        fields = {attrs["name"] for attrs in definitions if attrs.get("field_type") == person}
        for owner in owners if fields else ():
            values = owner.get("custom_field_values")
            if isinstance(values, dict):
                yield from (v for k, v in values.items() if k in fields and isinstance(v, str) and v)
    if options["history"]:
        for entry in itertools.chain(cards, data.get("deleted_card_history", [])):
            for act in entry.get("activities", []):
                if act.get("value_type") == person:
                    yield from (
                        v for v in (act.get("from_value"), act.get("to_value")) if isinstance(v, str) and v
                    )


def _import_field_values(raw, definitions_by_name, hook_name, *, user_map=None, skipped=None):
    """Normalize one owner's imported ``{field name: value}`` map.

    Returns ``[(definition, stored_value)]``. Lenient, like the importer's
    handling of an unknown priority or an invalid ``external_ref``: an entry
    naming no imported definition, or holding a value the field's type
    refuses, is dropped rather than failing the whole import. Every value
    passes through the API's own normalizer, so what is stored is exactly
    what a PATCH would have stored; an exported value (already canonical)
    round-trips unchanged. The ``boards.hooks`` validator list named by
    *hook_name* runs too, as on the API path, so an extension's value policy
    cannot be sidestepped by importing instead of editing.

    A person value is the exception to the normalizer (#1392): the file holds a
    username, matched in *user_map* (``_resolve_import_users``), and one that
    matches nobody is counted in ``skipped["person_values"]``.
    """
    if not isinstance(raw, dict):
        return []
    out = []
    for name, value in raw.items():
        definition = definitions_by_name.get(name) if isinstance(name, str) else None
        if definition is None:
            continue
        is_person = definition.field_type == CustomFieldDefinition.FieldType.PERSON
        if is_person:
            if value is None or value == "":
                continue
            value = _imported_person(value, user_map)
            if value is None:
                if skipped is not None:
                    skipped["person_values"] += 1
                continue
        try:
            stored = value if is_person else _normalize_custom_field_value(definition, value)
            stored = _run_custom_field_validator_hooks(definition, stored, hook_name=hook_name)
        except drf_serializers.ValidationError:
            continue
        if stored != "":
            out.append((definition, stored))
    return out


_CSV_CARD_FIELD_PREFIX = "Custom: "
_CSV_LANE_FIELD_PREFIX = "Swimlane Custom: "
_CSV_WARNINGS_SHOWN = 20
# What the ``Archived`` column accepts, lowercased (#3670). A blank cell is false.
_CSV_TRUE_CELLS = ("true", "yes", "1")
_CSV_FALSE_CELLS = ("false", "no", "0")


def _csv_custom_columns(fieldnames):
    """Find the ``Custom: `` / ``Swimlane Custom: `` columns of a CSV header (#1449).

    Returns ``(card_cols, lane_cols, error, warnings)``; each column is a
    ``(header, field name)`` pair in header order. The export writes these
    columns, so the importer reads them back. ``Swimlane Custom: `` is tested
    first only for clarity: neither prefix is a prefix of the other. A header
    with an empty name after the prefix is skipped with a warning. Two
    identical custom headers are an error: ``csv.DictReader`` keys a row by
    header, so the later column would silently overwrite the earlier one.
    """
    card_cols, lane_cols, warnings = [], [], []
    for header in fieldnames:
        # The importer strips every header, so an export of a field with an
        # empty name arrives as the bare ``Custom:`` (prefix minus its space).
        if header in (_CSV_CARD_FIELD_PREFIX.strip(), _CSV_LANE_FIELD_PREFIX.strip()):
            warnings.append(f"Skipped column {header!r}: the field name is empty.")
            continue
        if header.startswith(_CSV_LANE_FIELD_PREFIX):
            prefix, target = _CSV_LANE_FIELD_PREFIX, lane_cols
        elif header.startswith(_CSV_CARD_FIELD_PREFIX):
            prefix, target = _CSV_CARD_FIELD_PREFIX, card_cols
        else:
            continue
        name = header[len(prefix) :].strip()
        if not name:
            warnings.append(
                f"Skipped column {_bounded_text(header)!r}: the field name is empty."
            )
            continue
        target.append((header, name))
    custom_headers = [h for h, _ in card_cols + lane_cols]
    error = _duplicates_detail("custom field CSV headers", custom_headers)
    return card_cols, lane_cols, error, warnings


# Opt-in field type inference for CSV import (#1527; decision record
# ``csv-custom-field-type-inference`` in docs/adr/0018-csv-custom-field-type-inference.md).
# Deliberately narrow: a field's type is frozen once it holds a value (#1121),
# so a column typed wrongly here could never be retyped without deleting its
# values. Only shapes that the type's normalizer stores byte-for-byte are
# accepted, so inference changes a field's type and never a value.
_CSV_INFER_MIN_CELLS = 3
# A plain decimal: no ``+``, no exponent, and no leading zero, so an identifier
# like ``007`` or a ZIP code like ``02134`` stays text. ``-`` is allowed: a
# negative value comes back whole from an export (#1449, #3420).
_CSV_INFER_NUMBER_RE = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?")
_CSV_INFER_DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def _csv_is_iso_date(value):
    """True for a real calendar date written exactly as ``YYYY-MM-DD``."""
    if not _CSV_INFER_DATE_RE.fullmatch(value):
        return False
    try:
        datetime.date.fromisoformat(value)
    except ValueError:  # well-formed but impossible, e.g. 2026-02-30
        return False
    return True


def _infer_csv_field_type(values):
    """The custom field type a CSV column's non-empty cells all share, or ``text``.

    Conservative on purpose (#1527): at least ``_CSV_INFER_MIN_CELLS``
    non-empty cells, and every one of them must have the canonical shape of
    the type (``true``/``false``; a plain decimal; ``YYYY-MM-DD``). One cell
    that does not fit keeps the whole column text, so no value is dropped.
    ``url``, ``dropdown`` and ``multi_select`` are never inferred: a link is
    still readable as text, while choices inferred from the values seen would
    guess at a vocabulary the file does not carry.
    """
    values = [v for v in values if v]
    if len(values) < _CSV_INFER_MIN_CELLS:
        return "text"
    if all(v in ("true", "false") for v in values):
        return "checkbox"
    if all(_CSV_INFER_NUMBER_RE.fullmatch(v) for v in values):
        return "number"
    if all(_csv_is_iso_date(v) for v in values):
        return "date"
    return "text"


def _swimlane_values_from_rows(rows, lane_cols):
    """Collapse the repeated row-field cells of a CSV into one value per swimlane.

    The export denormalizes a swimlane field's value onto every card row of
    that lane (#1140), so on import each (lane, field) is seen once per card.
    The first non-empty cell wins; a later, different non-empty cell is a
    conflict (a hand-edited file) and is reported once per (lane, field)
    rather than silently overwriting. Returns ``({lane: {field: value}},
    warnings)``.
    """
    values, warnings, conflicted = {}, [], set()
    for row in rows:
        lane = _cell(row, "Swimlane")
        if not lane:
            continue
        for header, name in lane_cols:
            cell = _cell(row, header)
            if not cell:
                continue
            kept = values.setdefault(lane, {}).setdefault(name, cell)
            if kept != cell and (lane, name) not in conflicted:
                conflicted.add((lane, name))
                warnings.append(
                    f"Swimlane {_bounded_text(lane)!r} field {_bounded_text(name)!r} has "
                    f"conflicting values; kept {_bounded_text(kept)!r}."
                )
    return values, warnings


def _csv_cell_value(definition, cell, hook_name, where, warnings):
    """Normalize one custom-field CSV cell; ``None`` when it is empty or dropped.

    A dropped (NUL-bearing, over-length or refused) value adds a warning naming
    *where*. A NUL byte is dropped because PostgreSQL text columns reject it,
    which would otherwise 500 the whole import (and roll it back).
    *cell* comes from ``_cell``, so the export's formula escaping is already
    undone (#3420); nothing else is changed before normalizing.
    """
    if not cell:
        return None
    if "\x00" in cell:
        warnings.append(
            f"{where} field {_bounded_text(definition.name)!r}: value dropped "
            "(contains a NUL byte)."
        )
        return None
    if len(cell) > CustomFieldDefinition.MAX_VALUE_LENGTH:
        warnings.append(
            f"{where} field {_bounded_text(definition.name)!r}: value dropped "
            f"(over {CustomFieldDefinition.MAX_VALUE_LENGTH} characters)."
        )
        return None
    pairs = _import_field_values(
        {definition.name: cell}, {definition.name: definition}, hook_name
    )
    if not pairs:
        warnings.append(
            f"{where} field {_bounded_text(definition.name)!r}: value dropped (not accepted)."
        )
        return None
    return pairs[0][1]


def _cap_warnings(warnings):
    """Bound the warning list: the first few, then one ``...and N more`` entry."""
    if len(warnings) <= _CSV_WARNINGS_SHOWN:
        return list(warnings)
    rest = len(warnings) - _CSV_WARNINGS_SHOWN
    return [*warnings[:_CSV_WARNINGS_SHOWN], f"\u2026and {rest} more"]


def _list_len(value):
    return len(value) if isinstance(value, list) else 0


def _dict_items(value):
    """The object entries of ``value`` when it is a list, else none."""
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _import_color(item, default, skipped):
    """The color a JSON-imported row is stored with (#2093).

    A missing key takes ``default``. A present value must be hex (``#RGB`` is
    expanded); anything else is replaced by ``default`` and counted in
    ``skipped["colors"]`` rather than failing the import, because older
    Visiban exports can hold non-hex colors from before the API checked them
    and the import is the only way to bring such a board back.
    """
    if "color" not in item:
        return default
    normalized = normalize_hex_color(item["color"])
    if normalized is None:
        skipped["colors"] += 1
        return default
    return normalized


def _json_skip_counts(data, options):
    """What the chosen ``options`` leave out of a JSON import (#119).

    Counts only items the importer would otherwise have created, so a
    reference the importer drops anyway (a label name with no definition, an
    activity with an unknown event type) is not reported as skipped.
    """
    skipped = dict.fromkeys(_IMPORT_SKIP_KEYS, 0)
    cards = data.get("cards", [])
    cards_on = options["cards"]
    label_names = {
        lbl.get("name") for lbl in data.get("labels", [])
        if isinstance(lbl, dict) and isinstance(lbl.get("name"), str)
    }
    valid_event_types = {e[0] for e in CardActivity.EventType.choices}
    if not cards_on:
        skipped["cards"] = len(cards)
    for card in cards:
        if not cards_on or not options["labels"]:
            refs = card.get("labels", [])
            if isinstance(refs, list):
                skipped["label_refs"] += len(
                    {n for n in refs if isinstance(n, str) and n in label_names}
                )
        if not options["comments"]:
            skipped["comments"] += _list_len(card.get("comments", []))
        if not options["checklist"]:
            skipped["checklist_items"] += _list_len(card.get("checklist", []))
        if not options["history"]:
            skipped["movements"] += _list_len(card.get("movements", []))
            activities = card.get("activities", [])
            if isinstance(activities, list):
                skipped["activities"] += sum(
                    1 for act in activities
                    if isinstance(act, dict) and isinstance(act.get("event_type"), str)
                    and act["event_type"] in valid_event_types
                )
            # Block and gate history (#2413): only the rows the import writes
            # with ``history`` on (the open block a blocked card gets is card
            # state, written either way, so it is not counted).
            skipped["blocks"] += sum(
                1 for blk in _dict_items(card.get("blocks")) if _restorable_block(blk, keep_open=False)
            )
            skipped["gate_transitions"] += sum(
                1 for gt in _dict_items(card.get("gate_transitions")) if _restorable_gate_transition(gt)
            )
    # Retained history of hard-deleted cards (#1796, #2413) rides ``history``
    # too. The shape is validated before this runs.
    if not options["history"]:
        for entry in data.get("deleted_card_history", []):
            skipped["movements"] += _list_len(entry.get("movements", []))
            skipped["activities"] += sum(
                1 for act in entry.get("activities", [])
                if isinstance(act.get("event_type"), str) and act["event_type"] in valid_event_types
            )
            skipped["blocks"] += sum(
                1 for blk in entry.get("blocks", []) if _restorable_block(blk, keep_open=True)
            )
            skipped["gate_transitions"] += sum(
                1 for gt in entry.get("gate_transitions", []) if _restorable_gate_transition(gt)
            )
    # Relations (#1448) hang off cards: with ``cards`` off none is written.
    if not cards_on:
        skipped["relations"] = len(_relation_pairs(_dict_items(data.get("relations")), len(cards)))
    return skipped


def _restorable_block(entry, *, keep_open):
    """Whether the importer writes a row for this ``blocks`` entry (#1149, #2413).

    It needs a usable ``blocked_at`` and must not end before it starts. An
    open entry (no ``unblocked_at``) is written only for a deleted card
    (``keep_open``): a live card's own ``blocked_at`` decides its open block.
    """
    blocked_at = _aware_timestamp(entry.get("blocked_at"))
    if blocked_at is None:
        return False
    unblocked_at = _aware_timestamp(entry.get("unblocked_at"))
    if unblocked_at is None:
        return keep_open
    return unblocked_at >= blocked_at


_GATE_KINDS = frozenset(CardGateTransition.Kind.values)


def _restorable_gate_transition(entry):
    """Whether the importer writes a row for this ``gate_transitions`` entry (#1102)."""
    kind = entry.get("kind")
    return isinstance(kind, str) and kind in _GATE_KINDS


_RELATION_KINDS = frozenset(CardRelation.Type.values)
# Entries in the top-level ``relations`` list (#1448). Each writes at most one
# row and counts toward _IMPORT_MAX_ROWS; this bounds the list itself.
_IMPORT_MAX_RELATIONS = 10_000


def _relation_index(value, card_count):
    """``value`` as an index into the file's ``cards``, or None (bool is not an int here)."""
    if isinstance(value, int) and not isinstance(value, bool) and 0 <= value < card_count:
        return value
    return None


def _relation_pairs(entries, card_count):
    """The relations (#1448) an import writes, as ``(from_index, kind, to_index)``.

    Lenient, like ``external_ref`` and custom field values: an entry that is
    not an object, has an unknown ``kind``, names an index outside ``cards``
    (or not an integer), or relates a card to itself is dropped, not fatal.
    So are the entries the relation API would refuse: a duplicate, the
    reverse of a symmetric ``relates_to`` already listed, and the second half
    of a direct ``blocks`` two-cycle (the first one listed is kept). A
    symmetric pair is put lower index first; the importer creates the cards
    in file order, so that is also lower card id first, the model's canonical
    order. Longer cycles are not looked for, as in the API.
    """
    pairs = []
    seen = set()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        kind = entry.get("kind")
        if not isinstance(kind, str) or kind not in _RELATION_KINDS:
            continue
        src = _relation_index(entry.get("from"), card_count)
        dst = _relation_index(entry.get("to"), card_count)
        if src is None or dst is None or src == dst:
            continue
        if kind in CardRelation.SYMMETRIC_TYPES and src > dst:
            src, dst = dst, src
        if (src, kind, dst) in seen or (dst, kind, src) in seen:
            continue
        seen.add((src, kind, dst))
        pairs.append((src, kind, dst))
    return pairs


# CSV formula-injection escaping (#3420). A spreadsheet runs a cell that starts
# with =, +, -, @, tab or CR as a formula, so the export prefixes such a value
# with a single quote and the CSV importer removes it. Apostrophes already in
# front of a trigger count as part of the pattern: without that, a typed "'=x"
# would be exported as is and lose its apostrophe on import. The two patterns
# differ only in ``*`` / ``+``, which makes the round trip exact.
_CSV_NEEDS_ESCAPE_RE = re.compile(r"'*[=+\-@\t\r]")
_CSV_IS_ESCAPED_RE = re.compile(r"'+[=+\-@\t\r]")


def _sanitize_csv_field(value: str) -> str:
    """Neutralize a spreadsheet formula prefix without losing any character.

    Applied to every user-controlled string cell of a CSV export. The result
    never starts with a formula character; ``_unescape_csv_field`` returns the
    original value. Non-strings pass through.
    """
    if isinstance(value, str) and _CSV_NEEDS_ESCAPE_RE.match(value):
        return "'" + value
    return value


def _unescape_csv_field(value: str) -> str:
    """Undo ``_sanitize_csv_field`` on an imported cell.

    A CSV carries no version marker, so this also applies to hand-written files
    and to exports of earlier releases: only a cell of apostrophes followed by a
    formula character changes, and it loses one apostrophe.
    """
    return value[1:] if _CSV_IS_ESCAPED_RE.match(value) else value


def _is_canonical_number(value):
    """True for a string the number normalizer would store: a finite Decimal."""
    if not isinstance(value, str) or value != value.strip():
        return False
    try:
        return decimal.Decimal(value).is_finite()
    except (decimal.InvalidOperation, ValueError):
        return False


def _csv_custom_field_cell(definition, value):
    """One CSV cell for a custom field value, formula-sanitized.

    A ``multi_select`` value is stored as a JSON array string (#1391); a
    spreadsheet reader wants the entries, not JSON, so they are joined with
    ``"; "`` — the separator the Movement History column already uses. The
    joined cell is escaped once: only its start can be read as a formula, and
    escaping entries too would leave apostrophes inside the imported text.
    A person arrives here as their username (#1392).
    Every other type is the stored string, escaped the same way. The JSON export keeps the stored string
    unchanged: that format is read by tools, and its values are strings.

    ``number`` and ``checkbox`` values are written as stored when they have
    their canonical shape (#1449). A stored number like ``-5`` begins with a
    formula character, and escaping it would make a spreadsheet read text.
    The normalizer only stores a finite ``Decimal`` string (never one starting
    with ``=``, ``@``, a tab or a CR) and a checkbox only ``true``/``false``, so
    neither can carry a formula; a value that is not of that shape (written
    around the normalizer) still falls through to the sanitizer.
    """
    T = CustomFieldDefinition.FieldType
    if definition.field_type == T.NUMBER and _is_canonical_number(value):
        return value
    if definition.field_type == T.CHECKBOX and value in ("true", "false"):
        return value
    if definition.field_type == T.MULTI_SELECT:
        value = "; ".join(parse_multi_select(value))
    return _sanitize_csv_field(value)


def _is_truthy_non_string(value):
    """True for a value the importer would mishandle: truthy and not a ``str``.

    Falsy values (null, ``""``, 0, ``False``, ``[]``, ``{}``) were always coerced
    away by ``x or ""`` or ignored by a truthiness check, so they stay accepted
    for backward compatibility (#1451).
    """
    return bool(value) and not isinstance(value, str)


# ---------------------------------------------------------------------------
# JSON import value validation (#1507)
#
# Why two layers: the per-field checks below give each malformed value a 400
# that names where it is, which is what a user fixing a hand-edited file
# needs. They cannot be proven exhaustive, so ``_import_json`` also wraps its
# write block in a narrow catch for database- and value-shaped errors
# (``_IMPORT_WRITE_ERRORS``) that turns a missed case into a generic 400
# instead of a 500. That catch deliberately leaves TypeError / KeyError /
# AttributeError alone: once these checks have run, those mean a bug in the
# importer, and a quiet 400 would hide it.
#
# Limits are read from the model fields so a migration that widens a column
# widens the import with it. Integers are bounded to PostgreSQL ``integer``
# (production's backend) on every backend so SQLite tests see the same 400.
# ---------------------------------------------------------------------------
_IMPORT_INT_MAX = 2**31 - 1
_IMPORT_INT_MIN = -(2**31)
# Child-collection caps. Real exports sit far below these (the shipped sample
# boards top out at 8 labels and, per card, 3 comments, 10 movements, 21
# activities, 5 checklist items and 2 label refs); they exist so one import
# file cannot force millions of rows into a single transaction. Labels have
# no model-level cap, so this one is set far above any usable board: a
# board's own export must not be refused in practice.
_IMPORT_MAX_LABELS = 1000
_IMPORT_MAX_LABEL_REFS_PER_CARD = _IMPORT_MAX_LABELS
_IMPORT_MAX_CHILDREN_PER_CARD = {
    "comments": 1000,
    "checklist": 500,
    "movements": 2000,
    "activities": 5000,
    # Manual block history (#1149).
    "blocks": 1000,
    # Gate history (#1102): one row per gate crossed.
    "gate_transitions": 2000,
}
# Bound on every row one import writes, so _IMPORT_MAX_CARDS cards each just
# under their per-card caps are still refused. _board_rows + _card_rows count each row
# the import can insert, the importer-generated ones included, as an upper
# bound for every option combination; no import writes more than this.
_IMPORT_MAX_ROWS = 50_000
# Per-import item ceilings for the native JSON and CSV imports (#219, #3164),
# checked from the file before anything is written. One constant per
# dimension, shared by both paths and their error messages. The card cap
# matches the Trello importer's (``trello_import.MAX_CARDS``); it was 500 until
# #3164, which meant a board's own export over 500 cards could not be imported
# back. Resources are bounded by _IMPORT_MAX_ROWS and the file-size limit, not
# by this number. A board with typical history (the sample boards: ~5.5 KB and
# ~17.5 rows per exported card) reaches the row cap at about 2,850 cards; the
# file-size limit (native_import_max_bytes(), 25 MB by default since #3166, was
# 10 MB) holds about 4,700 such cards, so the row cap binds first. Before #3166
# the 10 MB file limit stopped it at about 1,900 cards. 5,000 cards fit only
# with little history (a bare card exports to ~750 bytes, and the row cap
# allows ~10 rows each). Measured on PostgreSQL for
# #3164: 5,000 cards / 49,435 rows imported in 7.8 s, well inside the 90 s
# proxy timeout, so the row cap stayed at 50,000.
_IMPORT_MAX_CARDS = 5_000
# What a native JSON import may hold before it is parsed (#3344): objects and
# arrays, and the commas between values (``json_limits.exceeds_json_limits``).
# The caps above need the parsed file, so these bound the objects parsing builds:
# measured at the limits, about 350 MB. Text comes on top and has its own bound
# below. Sized from the sample
# boards, which hold about 2.2 containers and 13 commas per row and card: a file
# at the 50,000-row and 5,000-card caps holds about 120,000 and 720,000, and
# the rest is room for custom fields and file entries.
_IMPORT_MAX_JSON_CONTAINERS = 500_000
_IMPORT_MAX_JSON_SEPARATORS = 2_000_000
# Memory for the text of a native JSON import, decoded and parsed
# (``json_limits.exceeds_text_limit``). Above what the 25 MB ``.json`` limit can
# reach (25 MB of plain text with one emoji takes 100 MB decoded and at most 100
# MB parsed), and above any 64 MB ``board.json`` without an emoji in it. With
# one, a real board fits up to about 50 MB.
_IMPORT_MAX_JSON_TEXT_BYTES = 256 * 1024 * 1024
_IMPORT_MAX_COLUMNS = 50
_IMPORT_MAX_SWIMLANES = 100
# Columns in a CSV import's header line, unnamed ones included. A wider header
# is refused before any row is read.
# The CSV export writes at most 18 fixed columns plus one per card and per
# swimlane custom field (30 each), so a board's own export always fits.
_IMPORT_MAX_CSV_COLUMNS = 100
# Entries in ``deleted_card_history`` (#1796). Rows are bounded by the caps
# above; this bounds an entry that carries none (an empty entry writes nothing).
_IMPORT_MAX_DELETED_CARDS = 10_000
# A card uid as ``Card.uid`` writes it (16 lowercase hex characters).
_CARD_UID_RE = re.compile(r"[0-9a-f]{16}")
# Distinct usernames a file may reference: card and checklist assignees,
# dimension plan owners, swimlane default team names, history names
# (moved_by, actor, blocked_by, unblocked_by) and, with ``import_members``,
# member names. Assignees, plan owners, default team names and member names
# are resolved to accounts in one query; history names are kept as text
# (#1675) but still count.
_IMPORT_MAX_USERNAMES = 1000
# Rows per UPDATE in the timestamp backfills: one unbatched bulk_update builds
# a single CASE with an arm per row, which PostgreSQL evaluates in O(n^2).
_IMPORT_BACKFILL_BATCH = 500
# How much of an attacker-supplied value an error message may echo back.
_IMPORT_ECHO_MAX = 60
_IMPORT_DUPES_SHOWN = 5
# A serializer message embeds the value inside fixed text, so it gets more room.
_IMPORT_SERIALIZER_ECHO_MAX = 200

_import_reprlib = reprlib.Repr()
_import_reprlib.maxstring = _IMPORT_ECHO_MAX
_import_reprlib.maxother = _IMPORT_ECHO_MAX
_import_reprlib.maxlist = _import_reprlib.maxdict = 3
_import_reprlib.maxlevel = 2


def _bounded_repr(value):
    """``repr`` of an uploaded value, cut to a bounded slice for an error message.

    ``reprlib`` stops walking a large list or string early, so building the
    message costs no more than its output — plain ``repr`` of a 10 MB string
    would echo all of it.
    """
    text = _import_reprlib.repr(value)
    return _encodable(text if len(text) <= _IMPORT_ECHO_MAX else text[: _IMPORT_ECHO_MAX - 3] + "...")


def _encodable(text):
    """*text* with anything UTF-8 cannot encode (a lone surrogate) escaped.

    JSON allows ``"\\ud800"``; echoed raw, it makes the response renderer
    fail to encode and the 400 becomes a 500.
    """
    return text.encode("utf-8", "backslashreplace").decode("utf-8")


def _field_max_length(model, field_name):
    return model._meta.get_field(field_name).max_length


def _coerce_text(obj, key):
    """Store a scalar number or bool at ``obj[key]`` as its text, in place.

    Before #1507 the database layer coerced these with ``str()`` (True ->
    "True", 5 -> "5"), so a file that relied on it keeps importing, and the
    coerced string is what the write block stores. NaN and infinity are not
    coerced: they are not valid JSON (Python's parser accepts them as an
    extension) and no exporter writes them, so they fall through to the
    "must be a string" 400. Null, lists and objects are left for the same 400.
    """
    value = obj[key]
    if isinstance(value, (bool, int)) or (isinstance(value, float) and math.isfinite(value)):
        obj[key] = str(value)


def _text_error(value, max_length=None):
    """Why *value* cannot be stored in a NOT NULL text column, or None.

    Callers skip an absent key (the importer's default applies), so this only
    sees values the file actually set; an explicit null is refused because
    every such column is NOT NULL. NUL bytes are refused because PostgreSQL
    text cannot hold them.
    """
    if not isinstance(value, str):
        return "must be a string"
    if "\x00" in value:
        return "must not contain NUL characters"
    if max_length is not None and len(value) > max_length:
        return f"must be at most {max_length} characters"
    return None


def _optional_name_error(value, max_length):
    # Falsy non-strings were always coerced to "" by ``or ""`` (#1451) and
    # stay accepted; anything else is stored verbatim in a *_name column.
    return None if not value else _text_error(value, max_length)


def _comment_body_format_error(value):
    """A comment's ``body_format`` (#2896): absent or null is plain."""
    if value is None or value in CardComment.BodyFormat.values:
        return None
    return f"must be one of {', '.join(CardComment.BodyFormat.values)}"


def _bool_error(value):
    return None if isinstance(value, bool) else "must be true or false"


def _staleness_days_error(value):
    """A column's ``staleness_threshold_days`` (#2913): null, or 1..36500 with the AC-13 messages."""
    from ..services.staleness import StalenessDaysError, parse_staleness_days

    try:
        parse_staleness_days(value, allow_empty=True)
    except StalenessDaysError as exc:
        return f"is invalid: {exc}"
    return None


def _int_error(value, *, nullable=False):
    """Why *value* is not a storable non-negative integer, or None."""
    if value is None and nullable:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return "must be a non-negative integer"
    if value > _IMPORT_INT_MAX:
        return f"must be at most {_IMPORT_INT_MAX}"
    return None


def _card_weight_error(value):
    """``_int_error`` for a card's weight, which also lets a negative through.

    Files exported before #3673 can hold one, and must stay importable: it is
    imported as 0 with a warning instead of refusing the file.
    """
    if not isinstance(value, bool) and isinstance(value, int) and value < 0:
        return None
    return _int_error(value)


def _negative_weights_warning(count):
    return f"Negative card weights imported as 0: {count}."


def _gate_index_error(value):
    """A gate transition ``from_index``/``to_index`` (#1102): 0..MAX_PER_COLUMN.

    The model columns are smallint, so ``_int_error``'s 2^31-1 cap would let a
    value through that Postgres rejects at bulk insert (a 500, not a 400).
    """
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return "must be a non-negative integer"
    if value > SubColumn.MAX_PER_COLUMN:
        return f"must be at most {SubColumn.MAX_PER_COLUMN}"
    return None


def _nullable_gate_index_error(value):
    """``_gate_index_error`` that also accepts null (movement gate snapshots)."""
    return None if value is None else _gate_index_error(value)


def _swimlane_limit_error(value):
    """A swimlane ``wip_limit``/``weight_limit`` (#1150): null or at least 1."""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        return "must be null or a positive integer"
    if value > _IMPORT_INT_MAX:
        return f"must be at most {_IMPORT_INT_MAX}"
    return None


def _class_wip_limits_error(value):
    """A column's ``class_wip_limits`` (#1103): null or ``{class name: limit}``.

    Whether each name is a class of the file's class field is decided when the
    column is created: an unknown one is skipped and counted, not refused.
    """
    if value is None:
        return None
    if not isinstance(value, dict):
        return "must be null or an object mapping a class to a limit"
    if len(value) > CHOICE_COLORS_MAX:
        return f"must have at most {CHOICE_COLORS_MAX} classes"
    if any(limit is None or _swimlane_limit_error(limit) for limit in value.values()):
        return f"must map each class to a whole number from 1 to {_IMPORT_INT_MAX}"
    return None


def _limit_enforcement_error(value):
    """A swimlane ``limit_enforcement`` (#1150): null, "block" or "hard"."""
    if value is None or (isinstance(value, str) and value in Swimlane.LimitEnforcement.values):
        return None
    return 'must be null, "block" or "hard"'


def _health_status_error(value):
    """A swimlane ``health_status`` (#2243): null or a HealthStatus value."""
    from groups.health import HealthStatus

    if value is None or (isinstance(value, str) and value in HealthStatus.values):
        return None
    return 'must be null, "on_track", "at_risk" or "off_track"'


def _limit_columns_error(value):
    """A swimlane ``limit_columns`` (#1150): null, or a non-empty list of
    column names; each name is checked against the file's columns later."""
    if value is None:
        return None
    if not isinstance(value, list) or not value or not all(isinstance(v, str) for v in value):
        return "must be null or a non-empty list of column names"
    return None


def _policy_error(value):
    """A column ``policy`` (#1101): null or the v1 shape, same rules as the API."""
    try:
        normalize_policy(value)
    except PolicyError as exc:
        return f"is invalid: {exc}"
    return None


def _bounded_text(value, limit=_IMPORT_ECHO_MAX):
    """A value for an error message: strings unquoted, both bounded."""
    if isinstance(value, str):
        return _encodable(value if len(value) <= limit else value[: limit - 3] + "...")
    return _bounded_repr(value)


def _duplicates_detail(kind, values):
    """``Duplicate <kind>: a, b`` with a bounded, truncated list, or None.

    One Counter pass rather than ``list.count`` per entry, which was O(n^2)
    on a list of thousands of labels.
    """
    dupes = sorted(v for v, n in collections.Counter(values).items() if n > 1)
    if not dupes:
        return None
    shown = ", ".join(_bounded_text(v) for v in dupes[:_IMPORT_DUPES_SHOWN])
    if len(dupes) > _IMPORT_DUPES_SHOWN:
        shown += f" (and {len(dupes) - _IMPORT_DUPES_SHOWN} more)"
    return f"Duplicate {kind}: {shown}"


def _check_keys(obj, specs, where):
    """Run ``(key, checker)`` pairs over the keys present in *obj*.

    String- and bool-valued keys are reported as ``'key' <problem>`` like the
    #1451 messages; integer keys keep the older unquoted ``key must be a
    non-negative integer`` form existing clients and tests match on.
    """
    for key, check in specs:
        if key in obj:
            if getattr(check, "func", None) in _TEXT_CHECKS:
                _coerce_text(obj, key)
            problem = check(obj[key])
            if problem:
                shown = key if check in _UNQUOTED_CHECKS else f"'{key}'"
                return f"{where}: {shown} {problem}"
    return None


_nullable_int_error = functools.partial(_int_error, nullable=True)
# Checkers whose keys get _coerce_text first. _optional_name_error is not one:
# movement column/swimlane names must already be strings (#1451).
_TEXT_CHECKS = (_text_error,)
_UNQUOTED_CHECKS = (_int_error, _nullable_int_error, _card_weight_error)


def _text(max_length=None):
    return functools.partial(_text_error, max_length=max_length)


# The activity types whose ``item_text`` names a checklist item (#2199) or a
# custom field (#1921); the same set the timeline sends
# (``CardActivity.ITEM_TEXT_EVENT_TYPES``). Other types import NULL.
_ITEM_TEXT_EVENT_TYPES = CardActivity.ITEM_TEXT_EVENT_TYPES


def _nullable_item_text(value):
    """``CardActivity.item_text`` (#2199): null, or text that fits the column.

    Not a ``_TEXT_CHECKS`` checker, so a number is refused rather than coerced:
    the key is new in 1.3 and no exporter ever wrote anything but a string.
    """
    if value is None:
        return None
    return _text_error(value, CardActivity._meta.get_field("item_text").max_length)


def _nullable_activity_column_name(value):
    """``CardActivity.column_name`` (#2571): null, or text that fits the column.

    Like ``_nullable_item_text``, a number is refused rather than coerced: no
    exporter ever wrote anything but a string or null.
    """
    if value is None:
        return None
    return _text_error(value, CardActivity._meta.get_field("column_name").max_length)


def _name_list_error(value):
    """A list of names (#1921 stage tracks, lane exceptions); null or absent is none."""
    if value is None:
        return None
    if not isinstance(value, list) or not all(isinstance(v, str) and v.strip() for v in value):
        return "must be a list of non-empty names"
    if len(set(value)) != len(value):
        return "must not repeat a name"
    if len(value) > CustomFieldDefinition.MAX_PER_BOARD:
        return f"has more than {CustomFieldDefinition.MAX_PER_BOARD} entries"
    return None


def _entry_enforcement_error(value):
    """A column's ``entry_enforcement`` (#1923): null, "warn", "block" or "hard"."""
    if value is None or (isinstance(value, str) and value in Column.EntryEnforcement.values):
        return None
    return 'must be null, "warn", "block" or "hard"'


def _entry_requirements_error(value):
    """A column's ``entry_requirements`` (#1923), by field and field set name.

    Structure only: a name that matches nothing in the file is not an error
    (the importer skips it with a warning), but a row that could never be
    stored, like one with both targets or an operand its operator ignores, is
    refused, because the database constraints would otherwise fail the import.
    """
    if value is None:
        return None
    cap = ColumnEntryRequirement.MAX_PER_COLUMN
    if not isinstance(value, list) or len(value) > cap:
        return f"must be a list of at most {cap} requirements"
    operators = set(ColumnEntryRequirement.Operator.values)
    needs_operand = {str(op) for op in ColumnEntryRequirement.OPERAND_OPERATORS}
    for i, req in enumerate(value):
        where = f"entry {i}"
        if not isinstance(req, dict):
            return f"{where} must be an object"
        field, field_set, operator = req.get("field"), req.get("field_set"), req.get("operator")
        if not isinstance(operator, str) or operator not in operators:
            return f"{where}: unknown 'operator' {_bounded_repr(operator)}"
        for key, name in (("field", field), ("field_set", field_set)):
            if name is not None and (not isinstance(name, str) or not name.strip()):
                return f"{where}: '{key}' must be a non-empty name or null"
        if operator == "set_complete":
            if field_set is None or field is not None:
                return f"{where}: 'set_complete' names a 'field_set' and no 'field'"
        elif field is None or field_set is not None:
            return f"{where}: '{operator}' names a 'field' and no 'field_set'"
        operand = req.get("operand")
        if operator in needs_operand:
            try:
                parsed = decimal.Decimal(str(operand))
            except (decimal.InvalidOperation, ValueError):
                return f"{where}: 'operand' must be a number"
            if isinstance(operand, bool) or not parsed.is_finite() or abs(parsed) >= 10**14:
                return f"{where}: 'operand' must be a number"
        elif operand is not None:
            return f"{where}: '{operator}' takes no 'operand'"
    return None


def _computed_values_error(value):
    """The top-level ``computed_values`` list (#2856): structure only.

    As for entry requirements, a name that matches nothing is the importer's
    warning, not an error here; a row the API could never store is refused.
    Null or absent is none (a file from before the key existed).
    """
    if value is None:
        return None
    if not isinstance(value, list):
        return "'computed_values' must be a list"
    Placement = ComputedValueDefinition.Placement
    # Each placement has its own cap (#2664). The total bound runs first so
    # an oversized list is refused before any entry is read.
    caps = {
        Placement.SWIMLANE: ComputedValueDefinition.MAX_PER_BOARD,
        Placement.SUMMARY: ComputedValueDefinition.MAX_SUMMARY_PER_BOARD,
    }
    if len(value) > sum(caps.values()):
        return _limit_error(
            f"Import contains {len(value)} computed values, which exceeds the limit of "
            f"{sum(caps.values())}."
        )
    choices = (
        ("aggregate", ComputedValueDefinition.Aggregate),
        ("card_scope", ComputedValueDefinition.CardScope),
        ("filter_mode", ComputedValueDefinition.FilterMode),
        ("placement", ComputedValueDefinition.Placement),
        ("group_by", ComputedValueDefinition.GroupBy),
    )
    max_columns = ComputedValueDefinition.MAX_SCOPE_COLUMNS
    for i, entry in enumerate(value):
        where = f"Computed value at index {i}"
        if not isinstance(entry, dict):
            return f"{where} must be an object"
        for key, enum in choices:
            if key in entry and not (isinstance(entry[key], str) and entry[key] in enum.values):
                return f"{where}: unknown '{key}' {_bounded_repr(entry[key])}"
        label = entry.get("label")
        if label is not None:
            max_length = ComputedValueDefinition.LABEL_MAX_LENGTH
            if problem := _text_error(label.strip() if isinstance(label, str) else label, max_length):
                return f"{where}: 'label' {problem}"
        for key in ("field", "scope_label", "group_field"):
            name = entry.get(key)
            if name is not None and (not isinstance(name, str) or not name.strip()):
                return f"{where}: '{key}' must be a non-empty name or null"
        columns = entry.get("scope_columns")
        if columns is not None and not (
            isinstance(columns, list)
            and len(columns) <= max_columns
            and all(isinstance(c, str) for c in columns)
        ):
            return f"{where}: 'scope_columns' must be a list of at most {max_columns} column names"
        aggregate = entry.get("aggregate", ComputedValueDefinition.Aggregate.SUM)
        if entry.get("field") is None and aggregate != ComputedValueDefinition.Aggregate.COUNT:
            return f"{where}: a number 'field' is required unless 'aggregate' is \"count\""
        placement = entry.get("placement", Placement.SWIMLANE)
        group_by = entry.get("group_by", ComputedValueDefinition.GroupBy.SWIMLANE)
        if placement == Placement.SWIMLANE and group_by != ComputedValueDefinition.GroupBy.SWIMLANE:
            return f"{where}: swimlane values must have 'group_by' \"swimlane\""
        if group_by == ComputedValueDefinition.GroupBy.FIELD and entry.get("group_field") is None:
            return f"{where}: a dropdown 'group_field' is required when 'group_by' is \"field\""
    for placement, cap in caps.items():
        count = sum(1 for e in value if e.get("placement", Placement.SWIMLANE) == placement)
        if count > cap:
            return _limit_error(
                f"Import contains {count} {placement} computed values, which exceeds "
                f"the limit of {cap}."
            )
    return None


def _sub_columns_error(value):
    """A stage's sub-column names (#1102): none, or 2 to the cap, like the stage action."""
    if problem := _name_list_error(value):
        return problem
    if value and not 2 <= len(value) <= SubColumn.MAX_PER_COLUMN:
        return f"must list between 2 and {SubColumn.MAX_PER_COLUMN} sub-columns, or none"
    max_len = _field_max_length(SubColumn, "name")
    if value and any(len(v) > max_len or "\x00" in v for v in value):
        return f"names must be at most {max_len} characters, without NUL"
    return None


@dataclasses.dataclass
class ImportTally:
    """Rows and distinct usernames counted so far, for caps that span several boards (#2972)."""

    rows: int = 0
    usernames: set = dataclasses.field(default_factory=set)


def _validate_json_import_values(data, member_names=frozenset(), member_rows=0, import_members=True, tally=None):
    """Value-level checks for a JSON import, run before the transaction (#1507).

    Assumes the shape checks in ``_import_json`` already passed (every list is
    a list of objects, names are strings). Returns an error detail or None.
    ``import_members`` defaults to True so a caller that omits it keeps the
    ``members`` length cap (#3110). With a ``tally`` (a group bundle, #2972)
    the row and username caps count on from it, and it is advanced when the
    board passes; without one they are this board's own.
    """
    if "description" in data:
        _coerce_text(data, "description")
        if problem := _text_error(data["description"]):
            return f"Board 'description' {problem}"

    if error := _computed_values_error(data.get("computed_values")):
        return error

    labels = data.get("labels", [])
    if len(labels) > _IMPORT_MAX_LABELS:
        return _limit_error(f"Import contains {len(labels)} labels, which exceeds the limit of {_IMPORT_MAX_LABELS}.")

    column_specs = (
        ("name", _text(_field_max_length(Column, "name"))),
        ("position", _int_error),
        ("color", _text(_field_max_length(Column, "color"))),
        ("wip_limit", _nullable_int_error),
        ("weight_limit", _nullable_int_error),
        ("allow_card_creation", _bool_error),
        ("is_done", _bool_error),
        # Explicit column policy (#1101), validated like a REST write.
        ("policy", _policy_error),
        # Gated stage (#1102) and its tracks (#1921), by name. Additive: a
        # file from before 1.3 has neither key.
        ("sub_columns", _sub_columns_error),
        ("tracks", _name_list_error),
        # Entry requirements (#1923), by field and field set name. Additive.
        ("entry_enforcement", _entry_enforcement_error),
        ("entry_requirements", _entry_requirements_error),
        # Per-column staleness (#2913). Additive: a file without them
        # imports every column on the board default.
        ("staleness_threshold_days", _staleness_days_error),
        ("never_stale", _bool_error),
        # Additive (#3493): a file without it counts the last sub-column as waiting.
        ("last_sub_column_is_work", _bool_error),
        # Additive (#1103): a file without it limits no class.
        ("class_wip_limits", _class_wip_limits_error),
    )
    swimlane_specs = (
        ("name", _text(_field_max_length(Swimlane, "name"))),
        ("position", _int_error),
        ("color", _text(_field_max_length(Swimlane, "color"))),
        ("contact_email", _text(_field_max_length(Swimlane, "contact_email"))),
        ("notes", _text()),
        # Row limits (#1150): restored as exported, never enforced on import.
        ("wip_limit", _swimlane_limit_error),
        ("weight_limit", _swimlane_limit_error),
        ("limit_enforcement", _limit_enforcement_error),
        ("limit_columns", _limit_columns_error),
        # Lane health status (#2243): the manual pin, restored as exported.
        ("health_status", _health_status_error),
        # Default team (#2761), by username; matched to people the importer can see.
        ("default_team", _default_team_error),
        # Dimensions marked not applicable for this lane (#1921), by name.
        ("not_applicable_tracks", _name_list_error),
        # The lane's own field order (#1456), by swimlane field name. Additive.
        ("custom_field_order", _name_list_error),
    )
    label_specs = (
        ("name", _text(_field_max_length(Label, "name"))),
        ("color", _text(_field_max_length(Label, "color"))),
    )
    for list_name, label, specs in (
        ("columns", "Column", column_specs),
        ("swimlanes", "Swimlane", swimlane_specs),
        ("labels", "Label", label_specs),
    ):
        items = data.get(list_name, [])
        for i, item in enumerate(items):
            if error := _check_keys(item, specs, f"{label} at index {i}"):
                return error
        # Names carry a (board, name) unique constraint.
        if detail := _duplicates_detail(f"{label.lower()} names", [item["name"] for item in items]):
            return detail

    # Column carries unique_together (board, position); a missing position
    # defaults to the entry's index, so an explicit value can also collide
    # with another entry's default. Swimlane position has no such constraint.
    positions = [col.get("position", i) for i, col in enumerate(data["columns"])]
    if detail := _duplicates_detail("column positions", positions):
        return detail

    # A swimlane's counted columns name columns of this file (#1150), the way
    # a card's column does.
    column_names = {col["name"] for col in data["columns"]}
    for i, lane in enumerate(data.get("swimlanes", [])):
        for name in lane.get("limit_columns") or ():
            if name not in column_names:
                return (
                    f"Swimlane at index {i}: 'limit_columns' references undefined "
                    f"column: {_bounded_repr(name)}"
                )

    card_specs = (
        ("title", _text(_field_max_length(Card, "title"))),
        ("description", _text()),
        ("weight", _card_weight_error),
        ("position", _int_error),
        ("blocked_reason", _text(_field_max_length(Card, "blocked_reason"))),
        ("next_action", _text(_field_max_length(Card, "next_action"))),
        # Sub-column index in its stage (#1102); range-checked below.
        ("gates_passed", _int_error),
    )
    # How many sub-columns each column of this file has (#1102).
    sub_counts = {col["name"]: len(col.get("sub_columns") or ()) for col in data["columns"]}
    movement_name = functools.partial(
        _optional_name_error, max_length=_field_max_length(CardMovement, "from_column_name"),
    )
    # A history row's kept source name (#1675) must fit its column.
    imported_name = functools.partial(
        _optional_name_error, max_length=_field_max_length(CardMovement, "imported_from_username"),
    )
    child_specs = {
        "comments": ("comment", (
            ("body", _text()),
            # #2896: absent (files from before 1.3) imports as plain.
            ("body_format", _comment_body_format_error),
            # A comment's kept source name (#1702), same column length.
            ("imported_from_username", imported_name),
        )),
        "checklist": ("checklist item", (
            ("text", _text(_field_max_length(CardChecklist, "text"))),
            ("is_checked", _bool_error),
            # #445: the assignee's username, resolved like card ``assignee``.
            ("assignee", lambda v: None if v is None or isinstance(v, str) else "must be a string"),
        )),
        "movements": ("movement", (
            ("from_column", movement_name), ("to_column", movement_name),
            ("from_swimlane", movement_name), ("to_swimlane", movement_name),
            ("notes", _text(_field_max_length(CardMovement, "notes"))),
            ("imported_from_username", imported_name),
            # Gate snapshot of the move (#1102); smallint columns, null for
            # moves that predate gated stages.
            ("from_gates_passed", _nullable_gate_index_error),
            ("from_gates_open", _nullable_gate_index_error),
            ("to_gates_passed", _nullable_gate_index_error),
            # #3709: null (or absent, as in older files) keeps the position.
            ("to_sub_column", functools.partial(
                _optional_name_error, max_length=_field_max_length(CardMovement, "to_sub_column_name"),
            )),
        )),
        "activities": ("activity", (
            ("from_value", _text()), ("to_value", _text()),
            ("imported_from_username", imported_name),
            # #2199: null (or absent, as in files from before 1.3) is no item name.
            ("item_text", _nullable_item_text),
            # #2571: null (or absent, as in files from before it) is no column.
            ("column_name", _nullable_activity_column_name),
            # #1392: null (or absent, as in older files) is plain text.
            ("value_type", _nullable_str),
        )),
        # Manual block history (#1149).
        "blocks": ("block", (
            ("reason", _text(_field_max_length(CardBlock, "reason"))),
            ("resolution", _text(_field_max_length(CardBlock, "resolution"))),
            ("column", movement_name),
            ("imported_from_username", imported_name),
        )),
        # Gate history (#1102). ``kind`` and ``cause`` are matched against
        # their enums when the row is built, like ``movement_type``.
        "gate_transitions": ("gate transition", (
            ("from_index", _gate_index_error), ("to_index", _gate_index_error),
            ("reason", _text(_field_max_length(CardGateTransition, "reason"))),
            ("column", movement_name),
            ("sub_column", functools.partial(
                _optional_name_error, max_length=_field_max_length(CardGateTransition, "sub_column_name"),
            )),
            ("imported_from_username", imported_name),
            # Position of the linked movement in this card's ``movements``
            # list (#1102); null when unlinked.
            ("movement_index", _nullable_int_error),
        )),
    }
    username_len = _field_max_length(get_user_model(), "username")
    # Lowercased: usernames are unique case-insensitively and resolve that way,
    # so one person spelled two ways is one distinct name (#3111).
    # Swimlane default team names (lengths checked with the swimlanes above)
    # go into the same resolver query as the card names, so they count too.
    usernames = {
        name.lower()
        for sw in data.get("swimlanes", [])
        for name in (sw.get("default_team") or ())
    }
    if tally is not None:
        usernames |= tally.usernames
    if len(usernames) > _IMPORT_MAX_USERNAMES:
        return _limit_error(f"Import references more than {_IMPORT_MAX_USERNAMES} distinct usernames.")
    total_rows = _board_rows(data) + (tally.rows if tally is not None else 0)
    for ci, card in enumerate(data.get("cards", [])):
        where = f"Card at index {ci}"
        if error := _check_keys(card, card_specs, where):
            return error
        col_ref = card.get("column")
        gates = card.get("gates_passed")
        # Both ``0`` defaults are floored by the ``max(..., 1)``, so 0 and 1 are the same value.
        if gates and gates >= max(
            sub_counts.get(col_ref, 0)  # pragma: no mutate -- floored to 1 by the max() below
            if isinstance(col_ref, str)
            else 0,  # pragma: no mutate -- floored to 1 by the max() below
            1,
        ):
            return f"{where}: 'gates_passed' must be less than the number of sub-columns of its column"
        if len(card.get("labels", [])) > _IMPORT_MAX_LABEL_REFS_PER_CARD:
            return _limit_error(f"{where}: 'labels' has more than {_IMPORT_MAX_LABEL_REFS_PER_CARD} entries")
        for child, (child_label, specs) in child_specs.items():
            items = card.get(child, [])
            cap = _IMPORT_MAX_CHILDREN_PER_CARD[child]
            if len(items) > cap:
                return _limit_error(f"{where}: '{child}' has {len(items)} entries; the limit is {cap}")
            for ji, entry in enumerate(items):
                if error := _check_keys(entry, specs, f"{where}, {child_label} at index {ji}"):
                    return error
        if error := _block_reason_error(card, where):
            return error
        if error := _card_files_error(card, where):
            return error
        total_rows += _card_rows(card)
        if total_rows > _IMPORT_MAX_ROWS:
            return _limit_error(f"Import would write more than {_IMPORT_MAX_ROWS} rows in total.")
        # A card has at most one plan per dimension field, and a board at
        # most MAX_PER_BOARD fields, so a longer map is not an export.
        plans = card.get("dimension_plans")
        if isinstance(plans, dict) and len(plans) > CustomFieldDefinition.MAX_PER_BOARD:
            return _limit_error(
                f"{where}: 'dimension_plans' has {len(plans)} entries; the limit is "
                f"{CustomFieldDefinition.MAX_PER_BOARD}"
            )
        # Usernames feed one ``IN`` query; bound how many and how long.
        for key, value in itertools.chain(
            _card_usernames(card),
            (("dimension_plans owner", name) for name in _imported_plan_owner_names([card])),
        ):
            if len(value) > username_len:
                return f"{where}: '{key}' must be at most {username_len} characters"
            usernames.add(value.lower())
        if len(usernames) > _IMPORT_MAX_USERNAMES:
            return _limit_error(f"Import references more than {_IMPORT_MAX_USERNAMES} distinct usernames.")

    # Retained history of hard-deleted cards (#1796): a card's movements and
    # activities without the card. Shape and values are checked here, in one
    # place, with the same specs, caps and timestamp rule as a card's own, and
    # its rows and names count against the same import-wide limits.
    from django.utils.dateparse import parse_datetime

    deleted = data.get("deleted_card_history", [])
    if not isinstance(deleted, list):
        return "'deleted_card_history' must be a list"
    if len(deleted) > _IMPORT_MAX_DELETED_CARDS:
        return _limit_error(
            f"'deleted_card_history' has {len(deleted)} entries; the limit is "
            f"{_IMPORT_MAX_DELETED_CARDS}"
        )
    title_check = (("card_title", _text(_field_max_length(CardMovement, "card_title"))),)
    for di, entry in enumerate(deleted):
        where = f"Deleted card history at index {di}"
        if not isinstance(entry, dict):
            return f"{where} must be an object"
        uid = entry.get("card_uid", "")
        if not isinstance(uid, str) or (uid and not _CARD_UID_RE.fullmatch(uid)):
            return f"{where}: 'card_uid' must be a card uid (16 lowercase hex characters)"
        if error := _check_keys(entry, title_check, where):
            return error
        for child, ts_keys, str_keys in (
            ("movements", ("moved_at",), (
                "from_column", "to_column", "from_swimlane", "to_swimlane", "moved_by",
                "imported_from_username",
            )),
            ("activities", ("created_at",), ("actor", "imported_from_username")),
            # A deleted card's retained blocks and gate history (#2413).
            ("blocks", ("blocked_at", "unblocked_at"), ("blocked_by", "unblocked_by", "imported_from_username")),
            ("gate_transitions", ("created_at",), ("actor", "imported_from_username")),
        ):
            items = entry.get(child, [])
            if not isinstance(items, list):
                return f"{where}: '{child}' must be a list"
            cap = _IMPORT_MAX_CHILDREN_PER_CARD[child]
            if len(items) > cap:
                return _limit_error(f"{where}: '{child}' has {len(items)} entries; the limit is {cap}")
            child_label, specs = child_specs[child]
            for ji, item in enumerate(items):
                item_where = f"{where}, {child_label} at index {ji}"
                if not isinstance(item, dict):
                    return f"{item_where} must be an object"
                for key in str_keys:
                    if _is_truthy_non_string(item.get(key)):
                        return f"{item_where}: '{key}' must be a string"
                for ts_key in ts_keys:
                    if _timestamp_error(item.get(ts_key), parse_datetime):
                        return f"{item_where}: invalid timestamp for '{ts_key}': {_bounded_repr(item.get(ts_key))}"
                if error := _check_keys(item, specs, item_where):
                    return error
        # A block needs a reason, as on a live card (#1149).
        if error := _block_reason_error({"blocks": entry.get("blocks", [])}, where):
            return error
        total_rows += sum(
            len(entry.get(child, [])) for child in ("movements", "activities", "blocks", "gate_transitions")
        )
        if total_rows > _IMPORT_MAX_ROWS:
            return _limit_error(f"Import would write more than {_IMPORT_MAX_ROWS} rows in total.")
        # Only the lists an entry may carry: _card_usernames would also walk
        # ``checklist``, which this section never validates.
        names = (
            (key, item.get(key))
            for child, key in (
                ("movements", "moved_by"), ("activities", "actor"),
                ("blocks", "blocked_by"), ("blocks", "unblocked_by"), ("gate_transitions", "actor"),
            )
            for item in entry.get(child, [])
        )
        for key, value in names:
            if not (isinstance(value, str) and value):
                continue
            if len(value) > username_len:
                return f"{where}: '{key}' must be at most {username_len} characters"
            usernames.add(value.lower())
        if len(usernames) > _IMPORT_MAX_USERNAMES:
            return _limit_error(f"Import references more than {_IMPORT_MAX_USERNAMES} distinct usernames.")

    # Board members (#1441): bounded list, lenient entries.
    if "members" in data and (error := _members_error(data["members"], capped=import_members)):
        return error
    # The member names are resolved in the same ``IN`` query as the data's
    # usernames (only with ``import_members``, which passes them in), so the
    # one cap covers the union (#1441).
    if len(usernames | member_names) > _IMPORT_MAX_USERNAMES:
        return _limit_error(f"Import references more than {_IMPORT_MAX_USERNAMES} distinct usernames.")

    # Card relations (#1448). The list itself must be a list and is bounded;
    # its entries are lenient (_relation_pairs drops a bad one), so nothing
    # inside an entry is a 400. Every entry counts toward the row limit.
    relations = data.get("relations", [])
    if not isinstance(relations, list):
        return "'relations' must be a list"
    if len(relations) > _IMPORT_MAX_RELATIONS:
        return _limit_error(
            f"'relations' has {len(relations)} entries; the limit is {_IMPORT_MAX_RELATIONS}"
        )
    # Members (#1441) write one membership row each, only with ``import_members``
    # (the caller passes 0 otherwise), so they count toward the same row cap.
    total_rows += len(relations) + member_rows
    if total_rows > _IMPORT_MAX_ROWS:
        return _limit_error(f"Import would write more than {_IMPORT_MAX_ROWS} rows in total.")
    if tally is not None:
        tally.rows, tally.usernames = total_rows, usernames | member_names
    return None


def _blank(value):
    return not isinstance(value, str) or not value.strip()


def _block_reason_error(card, where):
    """The reason rule of ``BlockCardSerializer``, applied to an import (#1149).

    A block needs a reason (the API refuses a blank one), so a file that
    carries a blocked card without ``blocked_reason``, or a block entry
    without ``reason``, is refused with a 400 rather than imported as a
    reasonless block or silently unblocked. Lengths and types are checked
    by the specs above; this adds only "required and not just whitespace".
    Entries the importer drops anyway (no usable ``blocked_at``) are not
    judged.
    """
    if card.get("blocked_at") and _blank(card.get("blocked_reason")):
        return f"{where}: 'blocked_reason' is required when 'blocked_at' is set"
    for ji, entry in enumerate(card.get("blocks", [])):
        if entry.get("blocked_at") and _blank(entry.get("reason")):
            return f"{where}, block at index {ji}: 'reason' is required"
    return None


def _value_rows(values, max_fields):
    # A custom-field value map writes at most one row per defined field.
    return min(len(values), max_fields) if isinstance(values, dict) else 0


def _board_rows(data):
    """Upper bound on the rows an import writes outside its cards.

    The board, the importer's membership and the persisted ``board.created``
    event; every column, swimlane and label; the custom field definitions;
    and the swimlane custom field values.
    """
    return (
        3
        + len(data.get("columns", []))
        + len(data.get("swimlanes", []))
        + len(data.get("labels", []))
        + _list_len(data.get("custom_fields"))
        + _list_len(data.get("swimlane_custom_fields"))
        + sum(
            _value_rows(sw.get("custom_field_values"), SwimlaneCustomFieldDefinition.MAX_PER_BOARD)
            for sw in data.get("swimlanes", [])
        )
        # Sub-columns and stage tracks (#1102, #1921), and lane exceptions.
        + sum(
            _list_len(col.get("sub_columns")) + _list_len(col.get("tracks"))
            for col in data.get("columns", [])
        )
        + sum(_list_len(sw.get("not_applicable_tracks")) for sw in data.get("swimlanes", []))
    )


def _csv_import_rows(rows, fieldnames, column_count, swimlane_count):
    """Upper bound on the rows a CSV import writes, and its label names (#3164).

    The CSV counterpart of ``_board_rows`` + ``_card_rows``, so a CSV import
    is held to the same ``_IMPORT_MAX_ROWS`` as a JSON one: since #3164 a file
    may carry 5,000 rows, and each can write up to 30 custom field values and
    any number of label links. Counted regardless of import options: 3 for
    the board (board, membership, ``board.created`` event); one per column,
    swimlane, label name and custom field definition; one per non-empty
    swimlane custom value per lane; and per row 1 for the card, 2 generated
    activities (weight, labels), one per label reference (repeats included,
    as written) and one per non-empty card custom field cell.
    """
    card_fields = [f for f in fieldnames if f.startswith(_CSV_CARD_FIELD_PREFIX)]
    lane_fields = [f for f in fieldnames if f.startswith(_CSV_LANE_FIELD_PREFIX)]
    labels = set()
    lane_values = set()
    total = 3 + column_count + swimlane_count + len(card_fields) + len(lane_fields)
    for row in rows:
        refs = [n.strip() for n in _cell(row, "Labels").split(",") if n.strip()]
        labels.update(refs)
        total += 3 + len(refs) + sum(1 for f in card_fields if _cell(row, f))
        lane = _cell(row, "Swimlane")
        lane_values.update((lane, f) for f in lane_fields if _cell(row, f))
    return total + len(labels) + len(lane_values), labels


def _card_rows(card):
    """Upper bound on the rows the importer writes for one card.

    The card; its comments, checklist items, movements, activities and
    blocks (plus one open block for a card that is blocked now);
    its MR/PR link and custom field values; plus what the importer
    generates itself: an "item added" activity per checklist item, a label
    link per label reference, and one label-change and one weight-change
    activity. Counted regardless of import options.
    """
    return (
        1
        + (1 if isinstance(card.get("external_ref"), dict) else 0)
        + _value_rows(card.get("custom_field_values"), CustomFieldDefinition.MAX_PER_BOARD)
        # Dimension plans (#2704), one row per field like the values above.
        + _value_rows(card.get("dimension_plans"), CustomFieldDefinition.MAX_PER_BOARD)
        + len(card.get("comments", []))
        + 2 * len(card.get("checklist", []))
        + len(card.get("movements", []))
        + len(card.get("activities", []))
        + len(card.get("labels", []))
        # Block history (#1149), plus the open block the importer writes for
        # a card that is blocked now.
        + len(card.get("blocks", []))
        + (1 if card.get("blocked_at") else 0)
        # Gate history (#1102).
        + len(card.get("gate_transitions", []))
        # References and files (#2897).
        + _list_len(card.get("references"))
        + _list_len(card.get("attachments"))
        + 2
    )


def _card_usernames(card):
    """``(key, username)`` for every truthy username string a card references."""
    if isinstance(card.get("assignee"), str) and card["assignee"]:
        yield "assignee", card["assignee"]
    for child, key in (
        # #445: checklist assignees are resolved to accounts, like card assignee.
        ("checklist", "assignee"),
        ("movements", "moved_by"), ("activities", "actor"),
        ("blocks", "blocked_by"), ("blocks", "unblocked_by"),
        ("gate_transitions", "actor"),
    ):
        for entry in card.get(child, []):
            value = entry.get(key)
            if isinstance(value, str) and value:
                yield key, value


# Characters that would split a CSV Movement History record or segment.
_CSV_HISTORY_SEPARATORS_RE = re.compile(r"[|;\r\n]+")
_IMPORTED_FROM_MAX_LENGTH = CardMovement._meta.get_field("imported_from_username").max_length


def _imported_from_username(entry, key):
    """The source username an imported history row keeps as text (#1675).

    Every imported movement, activity and comment (#1702) is attributed to
    the importer, so the file's ``moved_by`` / ``actor`` / ``author`` is kept
    only as this label. A file
    that Visiban exported from an imported board carries the row's original
    name in ``imported_from_username``; that wins over ``key`` (which names
    whoever imported it last), so an export/import round trip keeps the first
    source's name. Never None: ``""`` still marks the row as imported when
    the file names nobody. NUL characters are dropped (PostgreSQL text cannot
    hold them) and the value is cut to the column length.
    """
    for candidate in (entry.get("imported_from_username"), entry.get(key)):
        if isinstance(candidate, str):
            return candidate.replace("\x00", "")[:_IMPORTED_FROM_MAX_LENGTH]
    return ""


# What the write block's guard converts to a 400. Database- and value-shaped
# only; see the comment above the JSON import helpers for why TypeError,
# KeyError and AttributeError are not here. ValueError is a trade-off: it is
# how psycopg reports a NUL byte, but it means a genuine importer ValueError
# also surfaces as a 400 with a warning log rather than a 5xx.
_IMPORT_WRITE_ERRORS = (DataError, IntegrityError, DjangoValidationError, ValueError, OverflowError)


def _fill_activity_snapshots(activities, cards_by_pk=None):
    """Set ``board`` and the card snapshot on activity rows before ``bulk_create``.

    The manager's ``bulk_create`` fills them too (``fill_activity_snapshots``,
    #1799), but only on rows that lack them; setting them here from
    ``cards_by_pk`` costs no query for rows built with ``card_id=``. ``cards_by_pk`` maps ``card_id`` to the
    card for rows built with ``card_id=``; rows built with ``card=`` read the
    cached instance.
    """
    for act in activities:
        if act.card_id is None:
            # A deleted card's retained row (#1796) carries its own snapshot.
            continue
        card = cards_by_pk[act.card_id] if cards_by_pk is not None else act.card
        act.board_id = card.board_id
        act.card_uid = card.uid
        act.card_title = card.title


@contextlib.contextmanager
def _json_import_write_guard():
    """Turn a value the per-field checks missed into a 400, not a 500 (#1507).

    Must be entered *outside* ``transaction.atomic()`` so the atomic block has
    already rolled back when this sees the exception. Neither the response
    nor the log carries ``str(exc)``: database messages can quote the
    uploaded value. The log names the importer line that failed, so the
    missing per-field check can be found and added.
    """
    try:
        yield
    except _IMPORT_WRITE_ERRORS as exc:
        frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename == __file__]
        where = f"line {frames[-1].lineno}" if frames else "unknown line"
        logger.warning(
            "Board JSON import rejected — %s while writing (%s); a per-field check is missing.",
            type(exc).__name__, where,
        )
        raise ParseError(
            "The import file contains a value that cannot be stored.", code=ImportErrorCode.INVALID_IMPORT,
        ) from None


def _timestamp_error(value, parser):
    """True when a truthy timestamp is not a string the parser accepts.

    A number such as ``20200101`` used to pass ``parser(str(value))`` and then
    reach a Date/DateTimeField as an int (#1507), so the type is checked first.
    Django's parsers raise ValueError for well-formed but impossible values
    ("2024-02-30", "T25:00:00") rather than returning None (#1461).
    """
    if not value:
        return False
    if not isinstance(value, str):
        return True
    try:
        parsed = parser(value)
        if parsed is None:
            return True
        # An aware value whose UTC instant falls outside years 1-9999
        # ("9999-12-31T23:59:59-12:00") is stored by PostgreSQL but cannot
        # be read back into a Python datetime, so every later export of the
        # board would fail (#1507).
        if isinstance(parsed, datetime.datetime):
            if django_timezone.is_naive(parsed):
                parsed = django_timezone.make_aware(parsed)
            parsed.astimezone(datetime.timezone.utc)
    except (ValueError, OverflowError):
        return True
    return False


def _aware_timestamp(value):
    """An aware datetime for a timestamp string, or None when it is absent or unusable.

    Uses the parser the validation pass uses (``_timestamp_error``), so a value
    that passed validation parses here too; anything else is None.
    """
    from django.utils.dateparse import parse_datetime

    if not value or not isinstance(value, str):
        return None
    try:
        parsed = parse_datetime(value)
        if parsed is None:
            return None
        if django_timezone.is_naive(parsed):
            parsed = django_timezone.make_aware(parsed)
        parsed.astimezone(datetime.timezone.utc)
    except (ValueError, OverflowError):
        return None
    return parsed


def _assign_cell_positions(cards):
    """Renumber imported cards to 0..n-1 inside each (column, swimlane) cell (#2577).

    Every importer must hand ``Card.position`` out as a dense, unique,
    per-cell sequence: ``create_card`` appends at max(position)+1 (#2562), so
    duplicate positions leave a cell with an undefined order, and a stored
    position near 2**31-1 would overflow that append. Sorting by the position
    the card arrived with (CSV rows carry none, so they keep row order) and
    then file order keeps a JSON export's order stable. Positions are not
    validated against the card count, because a board with holes exports such
    positions legitimately; renumbering closes them instead of rejecting.
    """
    cells = {}
    for index, card in enumerate(cards):
        cells.setdefault((card.column.pk, card.swimlane.pk), []).append((card.position, index, card))
    for members in cells.values():
        members.sort(key=lambda m: (m[0], m[1]))
        for slot, (_, _, card) in enumerate(members):
            card.position = slot


def _imported_plan_owner_names(cards):
    """Every owner username the file's dimension plans name (#2704)."""
    for card in cards:
        plans = card.get("dimension_plans") if isinstance(card, dict) else None
        for plan in plans.values() if isinstance(plans, dict) else ():
            owner = plan.get("owner") if isinstance(plan, dict) else None
            if isinstance(owner, str) and owner:
                yield owner


def _imported_dimension_plans(raw, definitions_by_name, user_map):
    """Normalize one card's exported ``{dimension name: plan}`` map (#2704).

    Returns ``[(definition, owner, next_action, target_date)]``. Lenient like
    the value import: an entry naming no imported dimension field, or holding
    a malformed next action (not a string, or over the API's 200 characters),
    is dropped. A target date that is not ``YYYY-MM-DD`` imports as none. The
    owner resolves through the import's user map (Rule 5: the importer's
    visible pool, as for card assignees); an owner it cannot match imports as
    Unassigned, never as a guessed user. A plan left with no owner, no next
    action and no target date is not stored, as on the API.
    """
    from django.utils.dateparse import parse_date

    if not isinstance(raw, dict):
        return []
    out = []
    for name, plan in raw.items():
        definition = definitions_by_name.get(name) if isinstance(name, str) else None
        if definition is None or not definition.is_dimension or not isinstance(plan, dict):
            continue
        action = plan.get("next_action") or ""
        if not isinstance(action, str):
            continue
        action = action.strip()
        if "\x00" in action or len(action) > CardDimensionPlan.NEXT_ACTION_MAX_LENGTH:
            continue
        owner_name = plan.get("owner")
        owner = user_map.get(owner_name.lower()) if isinstance(owner_name, str) and owner_name else None
        target = plan.get("target_date")
        try:
            target = parse_date(target) if isinstance(target, str) else None
        except ValueError:
            target = None
        if owner is None and not action and target is None:
            continue
        out.append((definition, owner, action, target))
    return out


def _imported_value_changed_at(raw, now):
    """The exported ``value_changed_at`` to give an imported value, or None (#2651).

    None ("unknown", the API's ``changed_at: null``) for a missing, malformed
    or future time, the same as a value with no history. A file can only
    backdate its own cards' values, which it could already do through their
    activity rows.
    """
    at = _aware_timestamp(raw)
    if at is None or at > now:
        return None
    return at


def _imported_card_created_at(card_data, history_on, now):
    """The exported ``created_at`` to give an imported card, or None for "now" (#1906).

    A card is dated by its file only when that date is one the card could have
    had: not in the future, and not after the first entry of the history the
    import keeps for it (movement, activity or comment). Otherwise the card
    keeps the import time, as before, rather than carrying a date that
    contradicts its own history. Files without the field import as they
    always did.
    """
    created = _aware_timestamp(card_data.get("created_at"))
    if created is None or created > now:
        return None
    if history_on:
        for child, key in (("movements", "moved_at"), ("activities", "created_at"), ("comments", "created_at")):
            entries = card_data.get(child)
            for entry in entries if isinstance(entries, list) else []:
                at = _aware_timestamp(entry.get(key)) if isinstance(entry, dict) else None
                if at is not None and at < created:
                    return None
    return created


def _imported_card_blocks(card_obj, card_data, column_map, importer, history_on):
    """The ``CardBlock`` rows a JSON import writes for one card (#1149).

    With the history option, every *closed* block in the file's ``blocks``
    list is restored, attributed to the importer with the file's
    ``blocked_by`` kept as ``imported_from_username`` (#1675). Open entries
    in the list are never restored as such: the card's own ``blocked_at`` /
    ``blocked_reason`` decide whether it is blocked now, and exactly one open
    row is written for a blocked card, whatever the option, so
    ``Card.blocked_at`` and the open row cannot disagree (the
    one-open-block constraint would refuse a second one anyway).

    Entries without a usable ``blocked_at``, or that end before they start,
    are dropped, the same leniency the importer applies to an unknown
    movement type.
    """
    identity = {
        "card_id": card_obj.pk, "board_id": card_obj.board_id,
        "card_uid": card_obj.uid, "card_title": card_obj.title,
    }

    def _row(entry, **values):
        return _imported_block_row(
            entry, identity=identity, column_map=column_map,
            default_column=card_obj.column, importer=importer, **values,
        )

    rows = []
    entries = card_data.get("blocks", []) if history_on else []
    open_entry = None  # pragma: no mutate -- None and "" are both falsy for every use below
    for entry in entries:
        blocked_at = _aware_timestamp(entry.get("blocked_at"))
        if blocked_at is None:
            continue
        unblocked_at = _aware_timestamp(entry.get("unblocked_at"))
        if unblocked_at is None:
            open_entry = entry
            continue
        if unblocked_at < blocked_at:
            continue
        rows.append(_row(
            entry, blocked_at=blocked_at, unblocked_at=unblocked_at,
            reason=entry["reason"].strip(), resolution=(entry.get("resolution") or "").strip(),
            imported_name=_imported_from_username(entry, "blocked_by"),
        ))
    if card_obj.blocked_at is not None:
        row = _row(
            open_entry, blocked_at=card_obj.blocked_at, unblocked_at=None,
            reason=card_obj.blocked_reason, resolution="",
            imported_name=(
                _imported_from_username(open_entry, "blocked_by") if open_entry else ""
            ),
        )
        # The category describes the current block, not its history, so it is
        # read from the file's open entry even with history off (#3020).
        row.category = _imported_block_category(next((
            entry for entry in reversed(card_data.get("blocks", []))
            if _aware_timestamp(entry.get("blocked_at")) is not None
            and _aware_timestamp(entry.get("unblocked_at")) is None
        ), None))
        rows.append(row)
    return rows


def _imported_blocked_until(value):
    """A card's "Waiting until" date from a file, already checked to be a date (#1842).

    A date past the longest wait the API accepts is cut to it rather than
    refused, so a file cannot pause a card's stale signal for good. A past date
    is kept: it says the wait ended, and the card is judged on its real age.
    """
    if not value:
        return None
    from django.utils.dateparse import parse_date

    _first, last = waiting_until_range(signal_today())
    return min(parse_date(value), last)


def _imported_block_category(entry):
    """The file's block ``category`` (#3020), or None (uncategorized).

    Absent (every file from before the field), null, or a value this version
    does not know reads as uncategorized: the same leniency the importer
    applies to an unknown movement type, and uncategorized is how every
    block behaved before categories existed, so nothing is lost.
    """
    value = entry.get("category") if entry else None
    return value if value in BlockCategory.values else None


def _imported_block_row(entry, *, identity, column_map, default_column, importer,
                        blocked_at, unblocked_at, reason, resolution, imported_name):
    """One imported ``CardBlock``, on a live card or a deleted one (#1149, #2413).

    ``identity`` is ``card_id``, ``board_id``, ``card_uid`` and ``card_title``
    (bulk_create skips save(), so the snapshots are set here); ``card_id`` is
    None for a deleted card's row. Attributed to the importer (Rule 5) with
    the file's name in ``imported_from_username``. The file's column name
    when it gives one (None if that column is not on the imported board; the
    name is still kept), else ``default_column``.
    """
    column_name = (entry.get("column") or "") if entry else ""
    column = column_map.get(column_name) if column_name else default_column
    return CardBlock(
        **identity,
        blocked_at=blocked_at,
        blocked_by=importer,
        reason=reason,
        unblocked_at=unblocked_at,
        unblocked_by=importer if unblocked_at else None,
        resolution=resolution,
        column=column,
        column_name=column.name if column else column_name,
        column_uid=column.uid if column else "",
        imported_from_username=imported_name,
        category=_imported_block_category(entry),
    )


def _imported_deleted_card_blocks(entry, identity, column_map, importer):
    """The ``CardBlock`` rows a JSON import writes for one deleted card (#2413).

    Every entry ``_restorable_block`` accepts, open ones included: a deleted
    card has no ``blocked_at`` of its own to decide its open block, and the
    source board held the row open too (``flow_metrics`` already leaves an
    open block without a card out of blocked time, and the one-open-block
    constraint is per card, so it does not apply to card-less rows).
    """
    return [
        _imported_block_row(
            blk, identity=identity, column_map=column_map, default_column=None, importer=importer,
            blocked_at=_aware_timestamp(blk.get("blocked_at")),
            unblocked_at=_aware_timestamp(blk.get("unblocked_at")),
            reason=blk["reason"].strip(), resolution=(blk.get("resolution") or "").strip(),
            imported_name=_imported_from_username(blk, "blocked_by"),
        )
        for blk in entry.get("blocks", [])
        if _restorable_block(blk, keep_open=True)
    ]


def _imported_relations(data, cards, importer):
    """The ``CardRelation`` rows a JSON import writes (#1448), from the file's ``relations``.

    ``cards`` are the created cards in file order, so ``cards[i]`` is the
    card at index ``i`` of the file's ``cards`` list. Same-board by
    construction: every card is on the new board.
    """
    return [
        CardRelation(from_card=cards[src], to_card=cards[dst], relation_type=kind, created_by=importer)
        for src, kind, dst in _relation_pairs(data.get("relations", []), len(cards))
    ]


IMPORT_EXPORT_ROLE_RESET_NOTICE = (
    "The export restriction was reset to the default (anyone with read access can export). "
    "Set it again under Board settings > Export."
)


def _import_envelope(board_data, summary):
    """The 201 body every board import returns (#1903).

    The JSON/CSV import used to return the board's fields at the top level
    plus ``import_summary``; the Trello import returned ``{board, summary}``.
    Both now carry all four keys so one client can read either, and neither
    lost a key (1.x is additive only): the board's fields at the top level
    and under ``board``, the summary under both ``summary`` and
    ``import_summary``. The summary's own shape is still per source.
    """
    return {**board_data, "import_summary": summary, "board": board_data, "summary": summary}


def _members_export(board):
    """The board's direct members as ``[{username, role}]`` (#1441).

    Usernames and roles only, which ``/full/`` already shows every reader of
    the board; never an email (not unique on ``User``, and contact data the
    product does not otherwise give a viewer), a moderator, site-admin or
    all-content flag. Direct rows of active users with a role in the enum:
    group-inherited and owner-implied access are this server's, and an
    inactive account could not be matched on import anyway.
    """
    return [
        {"username": m.user.username, "role": m.role}
        for m in board.memberships.filter(
            role__in=BoardMembershipModel.Role.values, user__is_active=True,
        ).select_related("user").order_by("user__username")
    ]


# The highest role an import may grant (#1441): the invite ceiling. A file
# the importer may not have written never makes anyone a board admin; they
# promote people afterwards through the members endpoint, which records it.
_IMPORT_MEMBER_ROLE_CAP = BoardMembershipModel.Role.MEMBER
_IMPORT_MAX_MEMBERS = 1000


def _members_error(value, capped=True):
    """``members`` (#1441) must be a list of at most ``_IMPORT_MAX_MEMBERS``.

    The type is checked whether or not ``import_members`` is on, like
    ``relations``. The length cap applies only with it on (``capped``): off,
    nothing reads the entries, and the export has no member cap, so a large
    board's own file must still import (#3110). The entries are lenient: a
    malformed one is skipped and counted on import.
    """
    if not isinstance(value, list):
        return "'members' must be a list"
    if capped and len(value) > _IMPORT_MAX_MEMBERS:
        return _limit_error(f"'members' has {len(value)} entries; the limit is {_IMPORT_MAX_MEMBERS}")
    return None


def _imported_member_entries(raw):
    """Clean ``members`` entries to ``[(lowered_username, role)]``, plus a skip count.

    The first entry for a name wins. An entry that is not an object, has no
    string username, or names a role outside the enum is skipped, never fixed
    up, so a hostile file cannot reach a role by misspelling one.
    """
    entries, seen, skipped = [], set(), 0
    # Names feed the one ``IN`` query, so bound their length like a card's.
    username_len = _field_max_length(get_user_model(), "username")
    for item in raw or ():
        name = item.get("username") if isinstance(item, dict) else None
        role = item.get("role") if isinstance(item, dict) else None
        if (
            not (isinstance(name, str) and name)
            or len(name) > username_len
            or role not in BoardMembershipModel.Role.values
        ):
            skipped += 1
            continue
        if name.lower() in seen:
            skipped += 1
            continue
        seen.add(name.lower())
        entries.append((name.lower(), role))
    return entries, skipped


def _import_members(board, importer, group, entries, user_map, counts):
    """Add the file's members to the new board (#1441, opt-in ``import_members``).

    ``user_map`` comes from ``_resolve_import_users``, so only people in the
    importer's pool (Rule 5) can be matched; anyone else, inactive or not on
    the instance counts as ``unmatched`` alike.
    Roles are capped at ``_IMPORT_MEMBER_ROLE_CAP``. No row is written for the
    importer, or for someone the board already gives that role or higher
    (the group's role, or all-content access when the importer has it or is a site
    admin), the rule invite redemption applies (``invites._would_create_membership``): a direct row outranks the
    group role, so it would only ever lower or duplicate it. Each person added
    gets the ``board_invite`` notice an ordinary add sends (#2122).
    """
    from ..invites import ROLE_RANK

    cap_rank = ROLE_RANK[_IMPORT_MEMBER_ROLE_CAP]
    # Only a site admin's or all-content importer's run leaves these accounts
    # out; for anyone else they get a row like every other matched person, as
    # adding them on the Members tab does (#1706).
    sees_all_content = importer.is_site_admin or importer.can_access_all_content
    candidates = []
    for name, role in entries:
        user = user_map.get(name)
        if user is None:
            counts["unmatched"] += 1
            continue
        if user.pk == importer.pk or (sees_all_content and user.can_access_all_content):
            counts["skipped"] += 1
            continue
        candidates.append((user, role))
    # Only a group can give anyone a role on a board this import just created
    # (its one member is the importer, skipped above, so no explicit row or
    # owner role can exist for anyone else), so the group roles are read in
    # one batch, and only with a group.
    group_roles = (
        group_derived_board_roles([user for user, _ in candidates], board)
        if group is not None else {}
    )
    rows = []
    for user, role in candidates:
        capped = ROLE_RANK[role] > cap_rank
        if capped:
            role = _IMPORT_MEMBER_ROLE_CAP
        current = group_roles.get(user.pk)
        if current is not None and (
            ROLE_RANK.get(current, 0)  # pragma: no mutate -- current is a role from group_derived_board_roles, always in ROLE_RANK
            >= ROLE_RANK[role]
        ):
            counts["skipped"] += 1
            continue
        counts["role_capped"] += capped
        rows.append(BoardMembershipModel(board=board, user=user, role=role))
    BoardMembershipModel.objects.bulk_create(rows)
    counts["added"] = len(rows)
    # Usernames are local to one instance (a restore onto another instance, a
    # deleted owner or a rename can match a different person), so the importer
    # is told who was actually added. This discloses nothing new: the importer
    # is the new board's admin and can read the roster anyway.
    counts["added_members"] = sorted(
        ({"username": m.user.username, "role": m.role} for m in rows),
        key=lambda e: e["username"].lower(),
    )
    for role in BoardMembershipModel.Role.values:
        _trello._notify_added_members(
            board, importer, [m.user_id for m in rows if m.role == role],
            source="a Visiban export", role=role,
        )


def _resolve_import_users(usernames, importer, group=None):
    """Map imported usernames to users the importer can see, keyed by lowered username.

    Shared by the JSON and CSV importers so both apply one assignee rule:
    match case-insensitively (imported data may differ in casing from the
    stored username), but only against the pool the Trello importer uses
    (``trello_import.visible_users``): the importer, co-members of their
    boards and groups, and the target group. The uploader controls the file,
    so names are matched only against that pool. A name with no match is simply absent from the map, so the card
    imports unassigned instead of failing the whole import. Board membership
    of the *new* board is deliberately not the filter: the board is brand new
    and only the importer is a member of it, so that filter would drop every
    assignee.  One query for the whole import avoids a lookup per card (#420).
    """
    names = {n.lower() for n in usernames if n}
    if not names:
        return {}
    from django.db.models.functions import Lower
    return {
        u.username.lower(): u
        for u in _trello.visible_users(importer, group)
        .annotate(lower_username=Lower("username"))
        .filter(lower_username__in=names)
    }


_SHA256_HEX = re.compile(r"^[0-9a-f]{64}$")
# Entries a card's ``references`` / ``attachments`` lists may hold in a file
# (#2897). The per-card quotas then bound what is stored.
_IMPORT_MAX_FILE_ENTRIES_PER_CARD = 1000


def _nullable_text(max_length):
    def check(value):
        return None if value is None else _text_error(value, max_length)
    return check


def _nullable_str(value):
    return None if value is None or isinstance(value, str) else "must be a string"


def _sha256_error(value):
    if value is None or (isinstance(value, str) and _SHA256_HEX.match(value)):
        return None
    return "must be a lowercase hex SHA-256"


def _attachment_source_error(value):
    from ..models import CardAttachment
    if value is None or (isinstance(value, str) and value in CardAttachment.Source.values):
        return None
    return "is not a known source"


def _card_files_error(card, where):
    """Shape of a card's ``references`` and ``attachments`` (#2897); absent is none."""
    from ..models import CardAttachment, CardReference
    specs = {
        "references": ("reference", (
            ("url", _text(_field_max_length(CardReference, "url"))),
            ("title", _text(_field_max_length(CardReference, "title"))),
            ("description", _text(_field_max_length(CardReference, "description"))),
            ("created_by", _nullable_str),
            ("imported_from_username", _nullable_str),
        )),
        "attachments": ("attachment", (
            ("id", _nullable_int_error),
            ("filename", _text(_field_max_length(CardAttachment, "filename"))),
            ("title", _nullable_text(_field_max_length(CardAttachment, "title"))),
            ("description", _text(_field_max_length(CardAttachment, "description"))),
            ("source", _attachment_source_error),
            ("size", _nullable_int_error),
            ("content_sha256", _sha256_error),
            ("uploaded_by", _nullable_str),
            ("imported_from_username", _nullable_str),
        )),
    }
    from django.utils.dateparse import parse_datetime
    for key, (label, key_specs) in specs.items():
        items = card.get(key, [])
        if not isinstance(items, list):
            return f"{where}: '{key}' must be a list"
        if len(items) > _IMPORT_MAX_FILE_ENTRIES_PER_CARD:
            return _limit_error(
                f"{where}: '{key}' has {len(items)} entries; the limit is {_IMPORT_MAX_FILE_ENTRIES_PER_CARD}"
            )
        for ji, entry in enumerate(items):
            item_where = f"{where}, {label} at index {ji}"
            if not isinstance(entry, dict):
                return f"{item_where}: must be an object"
            if error := _check_keys(entry, key_specs, item_where):
                return error
            if _timestamp_error(entry.get("pinned_at"), parse_datetime):
                return f"{item_where}: 'pinned_at' must be an ISO 8601 timestamp"
    return None


def _zip_overhead(file_count):
    """Bytes a zip adds around its payload: local headers and central directory.

    About 100-150 bytes per entry; 256 each (files plus ``board.json`` and the
    manifest) plus the end record, so an export under the cap never produces an
    archive the import refuses as too large (#2897).
    """
    return 256 * (file_count + 2) + 22


def _prepare_inline_file(archive, sha, filename, content_type, work):
    """The SHA-256 to store for an inline entry, or ``None`` if it cannot be inline (#3320).

    The same type check and metadata handling as an upload with
    ``source=description`` or ``comment``. ``None`` means the caller keeps the
    file's bytes as an ordinary attachment, so one entry never fails an import.

    ``work`` is the import's ``CleaningWork``. Once it reaches
    ``MAX_IMPORT_CLEANING_UNITS`` the rest of the import's inline files are kept
    as ordinary attachments too, without being read (#3327).
    """
    from .. import inline_images

    if inline_images.inline_type_error(filename, content_type):
        return None
    if content_type not in inline_images.INLINE_IMAGE_TYPES:
        return None
    if work.units >= inline_images.MAX_IMPORT_CLEANING_UNITS:
        return None
    data = archive.open_file(sha, content_type).read()
    try:
        return archive.add(inline_images.sanitize_inline_image(data, content_type, work))
    except inline_images.InlineImageError:
        return None


def _plan_import_files(cards, archive):
    """Which listed files an import stores, validated before anything is written (#2897).

    Returns ``(plan, skipped, unsupported, stored_bytes, not_inline)``:
    ``plan`` maps ``id(card_data)`` to ``[(entry, sha, filename, source)]`` for
    each file the archive carries, ``skipped`` counts the listed files it does not (every
    file of a plain JSON import), and ``unsupported`` the carried files whose
    filename's extension maps to no allowed type (``_type_for_filename``). The two are reported apart because the
    user's fix differs: export again with files, or re-attach the file. Each file passes the upload checks (type allowlist and
    content signature, ``_validate_upload_mime``; a sanitized name) and the
    per-card quotas; a failure raises ``ArchiveRefusal`` before any write.
    ``stored_bytes`` counts each distinct file once: files with the same
    SHA-256 in one archive share one stored copy.

    An entry with an inline ``source`` goes through ``_prepare_inline_file``
    (#3320): its ``sha`` is then that of the cleaned bytes, which are what the
    quotas and ``stored_bytes`` count. One that cannot be inline is stored as
    uploaded with ``source`` reset to ``upload`` and counted in ``not_inline``.
    """
    from ..inline_images import INLINE_SOURCES, CleaningWork
    from ..models import CardAttachment
    from .cards import _sanitize_attachment_filename, _type_for_filename, _validate_upload_mime

    max_count = int(getattr(
        django_settings, "ATTACHMENT_MAX_PER_CARD",
        0,  # pragma: no mutate -- settings.py always defines it, so this default is never read
    ) or 0)
    max_bytes = int(getattr(
        django_settings, "ATTACHMENT_MAX_BYTES_PER_CARD",
        0,  # pragma: no mutate -- settings.py always defines it, so this default is never read
    ) or 0)
    plan, skipped, unsupported, checked, used = {}, 0, 0, set(), set()
    inline, not_inline, work = {}, 0, CleaningWork()
    for ci, card in enumerate(cards):
        rows, count, total = [], 0, 0
        for entry in card.get("attachments") or ():
            sha = entry.get("content_sha256")
            if archive is None or sha not in archive.files or sha in archive.derived:
                skipped += 1
                continue
            filename = _sanitize_attachment_filename(entry.get("filename") or "file")
            content_type = _type_for_filename(filename)
            if content_type is None:
                # A name an upload would refuse (no extension, an unknown one):
                # skip this one file rather than refuse the user's own export (#2897).
                unsupported += 1
                continue
            if (sha, content_type) not in checked:
                if problem := _validate_upload_mime(archive.open_file(sha, content_type)):
                    raise _archive.ArchiveRefusal(
                        ImportErrorCode.ARCHIVE_FILE_REFUSED,
                        f"Card at index {ci}: file {_bounded_repr(filename)} is refused: {problem}",
                    )
                checked.add((sha, content_type))
            source = entry.get("source") or CardAttachment.Source.UPLOAD
            if source in INLINE_SOURCES:
                # Once per distinct file and type, however many cards list it.
                if (sha, content_type) not in inline:
                    inline[sha, content_type] = _prepare_inline_file(
                        archive, sha, filename, content_type, work,
                    )
                cleaned = inline[sha, content_type]
                if cleaned is None:
                    source = CardAttachment.Source.UPLOAD
                    not_inline += 1
                else:
                    sha = cleaned
            count += 1
            total += archive.file_size(sha)
            used.add(sha)
            rows.append((entry, sha, filename, source))
        if (max_count and count > max_count) or (max_bytes and total > max_bytes):
            raise _archive.ArchiveRefusal(
                ImportErrorCode.ARCHIVE_FILE_REFUSED,
                f"Card at index {ci} has more files than a card may hold on this site.",
            )
        if rows:
            plan[id(card)] = rows
    stored_bytes = sum(archive.file_size(sha) for sha in used) if archive else 0
    return plan, skipped, unsupported, stored_bytes, not_inline


def _imported_references(card_pk, entries, importer):
    """``CardReference`` rows for a card's ``references``, and how many were skipped (#2897).

    A URL the reference rule refuses, or one over ``REFERENCE_MAX_PER_CARD``,
    is skipped and counted, never stored: the same URL rule as the REST write.
    """
    from ..models import CardReference, validate_external_ref_url

    cap = int(getattr(
        django_settings, "REFERENCE_MAX_PER_CARD",
        0,  # pragma: no mutate -- settings.py always defines it, so this default is never read
    ) or 0)
    rows, skipped = [], 0
    for entry in entries or ():
        url = entry.get("url")
        try:
            validate_external_ref_url(url)
        except (DjangoValidationError, TypeError, ValueError):
            skipped += 1
            continue
        if cap and len(rows) >= cap:
            skipped += 1
            continue
        rows.append(CardReference(
            card_id=card_pk, url=url, title=(entry.get("title") or url)[:200],
            description=entry.get("description") or "",
            pinned_at=_aware_timestamp(entry.get("pinned_at")), position=len(rows),
            # Invariant 5: the importer, with the file's name kept as text.
            created_by=importer, imported_from_username=_imported_from_username(entry, "created_by"),
        ))
    return rows, skipped


@dataclasses.dataclass
class JsonImportPlan:
    """One board document, validated and ready to write (#2972).

    Built by :func:`_plan_json_import`, which writes nothing, so a caller that
    imports several boards can refuse the whole upload before its transaction.
    """

    data: dict
    options: dict
    card_field_defs: list
    swimlane_field_defs: list
    lane_details_cap: int
    parent_settings: dict
    board_settings: dict
    board_setting_refs: dict
    field_sets: list
    #: Days the board's dates were moved by, so a group import can move what
    #: belongs to this board but sits outside its document (#3507).
    shift_days: int = 0
    # Filled by _plan_json_files.
    skipped: dict = dataclasses.field(default_factory=dict)
    file_plan: dict = dataclasses.field(default_factory=dict)
    files_skipped: int = 0
    files_unsupported: int = 0
    stored_bytes: int = 0
    files_not_inline: int = 0
    #: The archive's files were left out because Site admin has uploads off.
    uploads_disabled: bool = False


@dataclasses.dataclass
class JsonImportResult:
    """What :func:`_write_json_board` wrote, for :func:`_finish_json_board` and the summary."""

    board: Board
    #: Created cards, in file order: ``cards[i]`` is the file's card ``i``
    #: (empty with the ``cards`` option off).
    cards: list
    #: ``{column name: Column}`` of the new board.
    columns: dict
    warnings: list
    member_counts: dict | None
    files_imported: int
    references_skipped: int


#: The top-level keys of a board document that an import reads, and the two
#: that mark a group export. Anything else is dropped straight after the parse,
#: so it is not held for the length of the import. A new export key goes here.
_IMPORT_DOCUMENT_KEYS = frozenset("""
    schema_version name description date_anchor bundle bundle_version
    columns swimlanes labels cards members relations deleted_card_history
    custom_fields swimlane_custom_fields field_sets computed_values
    lane_details_cap parent_name_singular parent_name_plural cards_can_have_children
    allow_assignee_override card_sections enforce_weight_limits weight_limits_suspended
    time_zone commitment_column swimlane_rollup_field class_of_service_field
    default_preset health_status health_status_note health_review_days
    health_auto_enabled health_off_track_cards staleness_threshold_days stale_warning_pct
    allowed_priorities card_density
""".split()) | frozenset(_IMPORT_BOARD_BOOL_SETTINGS)


def _keep_keys(data, keys):
    """``data`` without the keys outside ``keys``; anything but an object as it is."""
    return {k: v for k, v in data.items() if k in keys} if isinstance(data, dict) else data


def _import_refusal_response(refusal):
    """The answer for an ``ArchiveRefusal``: busy and storage answers say when to retry."""
    response = Response({"detail": refusal.detail, "code": refusal.code}, status=refusal.status)
    if refusal.status in (status.HTTP_429_TOO_MANY_REQUESTS, status.HTTP_503_SERVICE_UNAVAILABLE):
        response["Retry-After"] = "60"
    return response


def _holds_import_slot(handler):
    """Run ``handler`` inside one import slot, or answer busy without running it."""

    @functools.wraps(handler)
    def wrapped(*args, **kwargs):
        # The request is the first argument of a function and the second of a method.
        request = next(a for a in args if hasattr(a, "user"))
        try:
            with _archive.document_import_slot(request.user.pk):
                return handler(*args, **kwargs)
        except _archive.ArchiveRefusal as refusal:
            return _import_refusal_response(refusal)

    return wrapped


def _load_json_upload(file, keys=_IMPORT_DOCUMENT_KEYS):
    """``(data, None)`` for an uploaded JSON file, or ``(None, refusing Response)``.

    Only the top-level ``keys`` of an object are returned.
    """
    raw = file.read()
    # Before the decode and the parse, for the .json upload and the
    # archive's board.json alike: nothing after this line can bound the
    # memory they take (#3344).
    if exceeds_json_limits(
        raw,
        max_containers=_IMPORT_MAX_JSON_CONTAINERS,
        max_separators=_IMPORT_MAX_JSON_SEPARATORS,
    ):
        return None, Response(
            {
                "detail": (
                    f"The file holds more than {_IMPORT_MAX_JSON_CONTAINERS:,} JSON objects and arrays, "
                    f"or more than {_IMPORT_MAX_JSON_SEPARATORS:,} commas between values. "
                    "Split the board and import the parts."
                ),
                "code": ImportErrorCode.LIMIT_EXCEEDED,
            },
            status=status.HTTP_400_BAD_REQUEST,
        )
    if exceeds_text_limit(raw, max_bytes=_IMPORT_MAX_JSON_TEXT_BYTES):
        return None, Response(
            {
                "detail": (
                    "The file's text would take more than "
                    f"{_IMPORT_MAX_JSON_TEXT_BYTES // (1024 * 1024)} MB of memory to read. "
                    "Split the board and import the parts."
                ),
                "code": ImportErrorCode.LIMIT_EXCEEDED,
            },
            status=status.HTTP_400_BAD_REQUEST,
        )
    try:
        # Rebound so the bytes are released before the tree is built.
        raw = raw.decode("utf-8")
        return _keep_keys(json.loads(raw), keys), None
    # JSONDecodeError is a ValueError, and so is the "too many digits"
    # refusal of a huge integer literal; deep nesting raises
    # RecursionError (#1507). Only the type is logged: the message can
    # quote the file.
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        logger.warning("Board JSON import rejected — malformed payload: %s", type(exc).__name__)
        return None, Response(
            {"detail": "The uploaded file is not valid JSON.", "code": ImportErrorCode.INVALID_FILE},
            status=status.HTTP_400_BAD_REQUEST,
        )


def _plan_json_import(data, options, importer, tally=None):
    """Validate one board document; a :class:`JsonImportPlan`, or the refusing ``Response``.

    Writes nothing. ``data`` is edited in place (the date shift, text
    coercion), so a caller that still needs the original passes a copy.
    ``tally`` makes the row and username caps span several boards (#2972).
    """
    if not isinstance(data, dict):
        return Response({"detail": "Invalid JSON: expected an object at the top level.", "code": ImportErrorCode.INVALID_FILE}, status=status.HTTP_400_BAD_REQUEST)

    # A group bundle (#2972) is refused by its marker keys, whatever their
    # value, so importing one here never quietly keeps a single board. In this
    # shared planner, so an archive's board.json and a bundle's own board
    # entries are covered too.
    if "bundle" in data or "bundle_version" in data:
        return Response(
            {"detail": "This file is a group export, not a board export. Import it as a group.", "code": ImportErrorCode.GROUP_BUNDLE},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # Reject malformed payloads where collection keys are present but not lists.
    # Without this guard a string or integer value triggers TypeError/AttributeError
    # downstream (e.g. iterating a string yields per-character "card" dicts that
    # then fail .get() with AttributeError) and may surface a stack trace to the
    # client in non-production error formatting (#921).
    for _key in ("cards", "columns", "swimlanes", "labels"):
        if _key in data and not isinstance(data[_key], list):
            return Response(
                {"detail": f"Invalid JSON: '{_key}' must be a list."},
                status=status.HTTP_400_BAD_REQUEST,
            )

    # Sample-board flow (#1452): move the file's dates to the import day
    # before validation, so shifted values face the same checks as any other.
    shift_from = options.get("shift_dates_from")
    shift_days = 0
    # #1949: a file that carries its own ``date_anchor`` (the shipped
    # samples, however they arrive: the gallery, "choose a file", a curl
    # download, an API client) is shifted from it by default. Read here in
    # the importer rather than in the import modal so every caller gets
    # the same board from the same file; an explicit ``shift_dates_from``
    # always wins and ``shift_dates: false`` opts out. A file without the
    # key is imported exactly as before, and so is one whose value is not
    # a string (null, a number, a list): an anchor is only ever written as
    # a ``YYYY-MM-DD`` string, and the import dialog (which offers the
    # opt-out) only recognizes a string, so the two agree on what counts.
    # A string anchor is always validated strictly.
    if shift_from is None and options.get("shift_dates", True) and isinstance(data.get("date_anchor"), str):
        anchor = ImportDateAnchorSerializer(data={"date_anchor": data["date_anchor"]})
        if not anchor.is_valid():
            return Response(
                {"detail": (
                    f"The file's 'date_anchor' is invalid: {anchor.errors['date_anchor'][0]} "
                    "Send the import option shift_dates as false to import its dates as written."
                )},
                status=status.HTTP_400_BAD_REQUEST,
            )
        shift_from = anchor.validated_data["date_anchor"].isoformat()
        # Reported like a sent option, so the response and the persisted
        # ``board.created`` event say which anchor the dates moved from.
        options = {**options, "shift_dates_from": shift_from}
    if shift_from:
        # ``shift_dates_to`` (#1949) picks the day the board is dated
        # around; the default is today on the shift clock (UTC).
        shift_to = options.get("shift_dates_to")
        target = datetime.date.fromisoformat(shift_to) if shift_to else shift_today()
        shift_days = (target - datetime.date.fromisoformat(shift_from)).days
        shift_board_dates(data, shift_days)
    elif "shift_dates_to" in options:
        # Nothing shifts (opted out, or no source date): a target was not
        # applied, so options_applied must not claim one.
        options = {k: v for k, v in options.items() if k != "shift_dates_to"}

    # Schema version guard — warn on missing (pre-versioning files) or future versions.
    # The current importer understands schema_version 1 and 2.  Files without the field
    # are treated as version 0 (pre-1.0 exports) and imported on a best-effort basis.
    # v2 adds archived_at per card, movement_type, movement notes, and comment created_at.
    _SUPPORTED_SCHEMA_VERSION = 2
    schema_version = data.get("schema_version", 0)
    if isinstance(schema_version, bool) or not isinstance(schema_version, int):
        return Response({"detail": "'schema_version' must be an integer."}, status=status.HTTP_400_BAD_REQUEST)
    if schema_version > _SUPPORTED_SCHEMA_VERSION:
        import logging as _logging
        _logging.getLogger(__name__).warning(
            "Importing board JSON with schema_version=%s (importer supports up to %s). "
            "Some fields may be ignored.",
            schema_version,
            _SUPPORTED_SCHEMA_VERSION,
        )

    # Enforce per-import item ceilings before touching the database (the
    # module-level _IMPORT_MAX_* constants, shared with the CSV path).

    card_count = len(data.get("cards", []))
    column_count = len(data.get("columns", []))
    swimlane_count = len(data.get("swimlanes", []))

    if card_count > _IMPORT_MAX_CARDS:
        return Response(
            {"detail": f"Import contains {card_count} cards, which exceeds the limit of {_IMPORT_MAX_CARDS}.", "code": ImportErrorCode.LIMIT_EXCEEDED},
            status=status.HTTP_400_BAD_REQUEST,
        )
    if column_count > _IMPORT_MAX_COLUMNS:
        return Response(
            {"detail": f"Import contains {column_count} columns, which exceeds the limit of {_IMPORT_MAX_COLUMNS}.", "code": ImportErrorCode.LIMIT_EXCEEDED},
            status=status.HTTP_400_BAD_REQUEST,
        )
    if swimlane_count > _IMPORT_MAX_SWIMLANES:
        return Response(
            {"detail": f"Import contains {swimlane_count} swimlanes, which exceeds the limit of {_IMPORT_MAX_SWIMLANES}.", "code": ImportErrorCode.LIMIT_EXCEEDED},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # Validate required fields
    if "name" not in data:
        return Response({"detail": "Missing required field: name"}, status=status.HTTP_400_BAD_REQUEST)
    if not data.get("columns"):
        return Response({"detail": "Missing required field: columns"}, status=status.HTTP_400_BAD_REQUEST)
    if not data.get("swimlanes"):
        return Response({"detail": "Missing required field: swimlanes"}, status=status.HTTP_400_BAD_REQUEST)

    # Per-item shape checks (#1451). The loops below call ``.get()`` on every
    # entry, so a non-object entry (``"movements": ["x"]``) would raise
    # AttributeError and surface as a 500. Reject it here with a 400 that
    # names the index, the same way #921 / #1185 handle the top-level lists.
    for _list_name, _label in (("columns", "Column"), ("swimlanes", "Swimlane"), ("labels", "Label")):
        for _i, _item in enumerate(data.get(_list_name, [])):
            if not isinstance(_item, dict):
                return Response(
                    {"detail": f"{_label} at index {_i} must be an object"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # A missing name used to reach ``item["name"]`` inside the
            # transaction and raise KeyError (500). An empty string has
            # always imported, so it stays accepted.
            if not isinstance(_item.get("name"), str):
                return Response(
                    {"detail": f"{_label} at index {_i}: name must be a string"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
    for _ci, _card in enumerate(data.get("cards", [])):
        if not isinstance(_card, dict):
            return Response(
                {"detail": f"Card at index {_ci} must be an object"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        for _child, _child_label in (
            ("comments", "comment"), ("movements", "movement"),
            ("activities", "activity"), ("checklist", "checklist item"),
            ("blocks", "block"), ("gate_transitions", "gate transition"),
        ):
            _items = _card.get(_child, [])
            if not isinstance(_items, list):
                return Response(
                    {"detail": f"Card at index {_ci}: '{_child}' must be a list"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            for _ji, _entry in enumerate(_items):
                if not isinstance(_entry, dict):
                    return Response(
                        {"detail": f"Card at index {_ci}, {_child_label} at index {_ji} must be an object"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                # Names/usernames feed dict lookups and ``.lower()``: only
                # str (or null/absent) is safe.
                _str_keys = {
                    "movements": (
                        "from_column", "to_column", "from_swimlane", "to_swimlane", "moved_by",
                        "imported_from_username",
                    ),
                    "activities": ("actor", "imported_from_username"),
                    "blocks": ("blocked_by", "unblocked_by", "imported_from_username"),
                    # Only the new key: a comment's ``author`` was never
                    # read, and a non-string one is still ignored (#1702).
                    "comments": ("imported_from_username",),
                    "checklist": ("assignee",),
                    "gate_transitions": ("actor", "imported_from_username"),
                }.get(_child, ())
                for _k in _str_keys:
                    if _is_truthy_non_string(_entry.get(_k)):
                        return Response(
                            {"detail": f"Card at index {_ci}, {_child_label} at index {_ji}: '{_k}' must be a string"},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
        if _is_truthy_non_string(_card.get("title")):
            return Response(
                {"detail": f"Card at index {_ci}: 'title' must be a string"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if _is_truthy_non_string(_card.get("assignee")):
            return Response(
                {"detail": f"Card at index {_ci}: 'assignee' must be a string"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Label references are looked up in a dict; a list/dict entry is
        # unhashable and would raise TypeError there. Other hashable
        # entries (0, False, null) never matched a label and imported fine.
        _refs = _card.get("labels", [])
        if not isinstance(_refs, list) or any(isinstance(_r, (list, dict)) for _r in _refs):
            return Response(
                {"detail": f"Card at index {_ci}: 'labels' must be a list of names"},
                status=status.HTTP_400_BAD_REQUEST,
            )

    # Validate cards have required fields
    for i, card_data in enumerate(data.get("cards", [])):
        for field in ("title", "column", "swimlane"):
            if not card_data.get(field):
                return Response(
                    {"detail": f"Card at index {i} is missing required field: {field}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

    # Validate all timestamp strings before touching the database.  A malformed
    # timestamp inside the atomic block would produce an unhandled 500; catching it
    # here returns a clean 400 and avoids a partial rollback.
    from django.utils.dateparse import parse_datetime as _parse_dt, parse_date as _parse_date
    for _ci, _card in enumerate(data.get("cards", [])):
        # Echoed values go through _bounded_repr (#1507): a 10 MB string
        # must not come back in the 400.
        for _key in ("archived_at", "blocked_at"):
            _v = _card.get(_key)
            if _timestamp_error(_v, _parse_dt):
                return Response(
                    {"detail": f"Card at index {_ci}: invalid timestamp for '{_key}': {_bounded_repr(_v)}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        _due = _card.get("due_date")
        if _timestamp_error(_due, _parse_date):
            return Response(
                {"detail": f"Card at index {_ci}: invalid due_date: {_bounded_repr(_due)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        _until = _card.get("blocked_until")
        if _timestamp_error(_until, _parse_date):
            return Response(
                {"detail": f"Card at index {_ci}: invalid blocked_until: {_bounded_repr(_until)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # #445: a checklist item's due date, same rule as the card's.
        for _ji, _entry in enumerate(_card.get("checklist", [])):
            _v = _entry.get("due_date")
            if _timestamp_error(_v, _parse_date):
                return Response(
                    {"detail": (
                        f"Card at index {_ci}, checklist item at index {_ji}: "
                        f"invalid due_date: {_bounded_repr(_v)}"
                    )},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        for _child, _child_label, _key in (
            ("comments", "comment", "created_at"),
            # #3136: when the author last edited the comment.
            ("comments", "comment", "edited_at"),
            ("movements", "movement", "moved_at"),
            ("activities", "activity", "created_at"),
            ("blocks", "block", "blocked_at"),
            ("blocks", "block", "unblocked_at"),
            ("gate_transitions", "gate transition", "created_at"),
        ):
            for _ji, _entry in enumerate(_card.get(_child, [])):
                _v = _entry.get(_key)
                if _timestamp_error(_v, _parse_dt):
                    return Response(
                        {"detail": (
                            f"Card at index {_ci}, {_child_label} at index {_ji}: "
                            f"invalid '{_key}': {_bounded_repr(_v)}"
                        )},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
        # #3136: a comment cannot have been edited before it was posted.
        for _ji, _entry in enumerate(_card.get("comments", [])):
            _edited = _aware_timestamp(_entry.get("edited_at"))
            _posted = _aware_timestamp(_entry.get("created_at"))
            if _edited is not None and _posted is not None and _edited < _posted:
                return Response(
                    {"detail": (
                        f"Card at index {_ci}, comment at index {_ji}: "
                        "'edited_at' is earlier than 'created_at'"
                    )},
                    status=status.HTTP_400_BAD_REQUEST,
                )

    # Types, ranges, lengths, NULs, duplicate names/positions and
    # child-collection caps (#1507) — see the comment above the helpers.
    _member_entries = (
        _imported_member_entries(data.get("members"))[0]
        if options.get("import_members") and isinstance(data.get("members"), list)
        else []
    )
    _member_names = {name for name, _role in _member_entries}
    _err = _validate_json_import_values(
        data, _member_names, len(_member_entries), bool(options.get("import_members")), tally,
    )
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)

    # Cards reference columns and swimlanes by name.  A mismatch between a
    # card's column/swimlane and the top-level definitions is a structural error
    # in the file; silent skipping would produce a 201 with fewer cards than
    # the payload declared.
    _valid_col_names = {_c.get("name", "") for _c in data.get("columns", [])}
    _valid_sw_names = {_s.get("name", "") for _s in data.get("swimlanes", [])}
    for _ci, _card in enumerate(data.get("cards", [])):
        # isinstance guard must short-circuit before the set membership
        # test: an unhashable "column"/"swimlane" (list/dict) crashes
        # `in _valid_col_names` with an unhandled TypeError instead of
        # this clean 400 (#1185).
        _col_ref = _card.get("column")
        if not isinstance(_col_ref, str) or _col_ref not in _valid_col_names:
            return Response(
                {"detail": f"Card at index {_ci} references undefined column: {_bounded_repr(_col_ref)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        _sw_ref = _card.get("swimlane")
        if not isinstance(_sw_ref, str) or _sw_ref not in _valid_sw_names:
            return Response(
                {"detail": f"Card at index {_ci} references undefined swimlane: {_bounded_repr(_sw_ref)}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

    # Custom field schemas (#371 card fields, #1140 row fields). Board
    # structure like columns and swimlanes, so always imported rather than
    # behind an option; validated here, before the transaction, like every
    # other 400 above.
    card_field_defs, _err = _validate_import_field_definitions(
        data.get("custom_fields"), CustomFieldDefinitionSerializer,
        CustomFieldDefinition, "show_on_card", "custom_fields",
    )
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
    swimlane_field_defs, _err = _validate_import_field_definitions(
        data.get("swimlane_custom_fields"), SwimlaneCustomFieldDefinitionSerializer,
        SwimlaneCustomFieldDefinition, "show_on_row", "swimlane_custom_fields",
    )
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
    lane_details_cap, _err = _validate_import_lane_tiers(
        swimlane_field_defs, data.get("lane_details_cap")
    )
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
    parent_settings, _err = _validate_import_parent_settings(data)
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
    board_settings, board_setting_refs, _err = _validate_import_board_settings(data)
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
    board_behavior, _err = _validate_import_board_behavior(data)
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
    board_settings.update(board_behavior)
    if board_settings.get("health_status") is not None:
        # A pin is attributed to the importer, not the file; no history row (#2242).
        board_settings["health_status_changed_at"] = django_timezone.now()
        board_settings["health_status_changed_by"] = importer
    # Stage tracks and lane exceptions (#1921) name dimension fields of
    # this file's ``custom_fields``, the way a card's column names a column.
    _dimension_names = {d["name"] for d in card_field_defs if d.get("is_dimension")}
    for _list_name, _label, _key in (
        ("columns", "Column", "tracks"), ("swimlanes", "Swimlane", "not_applicable_tracks"),
    ):
        for _i, _item in enumerate(data[_list_name]):
            for _name in _item.get(_key) or ():
                if _name not in _dimension_names:
                    return Response(
                        {"detail": (
                            f"{_label} at index {_i}: '{_key}' references a field that is not "
                            f"a check in 'custom_fields': {_bounded_repr(_name)}"
                        )},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

    field_sets, _err = _validate_import_field_sets(
        data.get("field_sets"), {d["name"] for d in card_field_defs},
        {sw["name"] for sw in data["swimlanes"] if isinstance(sw, dict)},
    )
    if _err:
        return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)

    return JsonImportPlan(
        data=data, options=options, card_field_defs=card_field_defs, swimlane_field_defs=swimlane_field_defs,
        lane_details_cap=lane_details_cap, parent_settings=parent_settings, board_settings=board_settings,
        board_setting_refs=board_setting_refs, field_sets=field_sets, shift_days=shift_days,
    )


def _plan_json_files(plan, archive=None):
    """Fill the plan's skip counts and file plan; raises ``ArchiveRefusal`` for a refused file.

    Files (#2897) are planned and checked before the transaction, so a
    refused file never follows a write. A plain JSON import stores none and
    reports every listed file as skipped, as does an archive while file
    uploads are off: no file is then checked against the upload limits.
    """
    plan.skipped = _json_skip_counts(plan.data, plan.options)
    plan.uploads_disabled = archive is not None and not _import_may_store_files()
    (
        plan.file_plan, plan.files_skipped, plan.files_unsupported, plan.stored_bytes, plan.files_not_inline,
    ) = _plan_import_files(
        plan.data.get("cards", []) if plan.options["cards"] else [], None if plan.uploads_disabled else archive,
    )


def _import_may_store_files():
    """The uploads switch, from the database: an import must not act on a cached copy."""
    return SiteSetting.get().uploads_enabled


def _drop_planned_files_if_uploads_off(plan):
    """Read the switch again inside the import's transaction, before any file is written."""
    if plan.file_plan and not _import_may_store_files():
        plan.uploads_disabled = True
        plan.files_skipped += sum(len(rows) for rows in plan.file_plan.values())
        plan.file_plan, plan.stored_bytes, plan.files_not_inline = {}, 0, 0


def _json_import_members(plan):
    """The file's members, only on request (#1441): ``(entries, skipped)``."""
    if not plan.options.get("import_members"):
        return [], 0
    return _imported_member_entries(plan.data.get("members"))


def _json_import_usernames(plan):
    """Every username of the file that the import resolves to an account.

    Collected up front so the card loop does not issue a per-card query
    (#420), and so an import of several boards resolves them all at once.
    """
    data, options, sw_data = plan.data, plan.options, plan.data["swimlanes"]
    # History rows (movement ``moved_by``,
    # activity ``actor``) are not resolved to accounts: they are
    # attributed to the importer and keep the file's name as text
    # (#1675), see _imported_from_username.
    all_usernames = {
        card_data["assignee"]
        for card_data in data.get("cards", [])
        if card_data.get("assignee")
    }
    # #2761: swimlane default teams resolve through the same pool.
    all_usernames |= {
        name for sw in sw_data for name in (sw.get("default_team") or ())
    }
    # #445: checklist assignees go through the same resolver (Rule 5):
    # the importer's visible pool only; an unmatched name imports the
    # item unassigned.
    if options["checklist"]:
        all_usernames |= {
            ci["assignee"]
            for card_data in data.get("cards", [])
            for ci in card_data.get("checklist", [])
            if ci.get("assignee")
        }
    # #2704: dimension plan owners, through the same resolver (Rule 5);
    # an unmatched owner imports the plan Unassigned.
    if options["cards"]:
        all_usernames |= set(_imported_plan_owner_names(data.get("cards", [])))
    # #1392: person field values and person history, through the same resolver.
    all_usernames |= set(_imported_person_names(
        data, options, plan.card_field_defs, plan.swimlane_field_defs,
    ))
    # #1441: the file's members, only on request, through the same
    # resolver and pool (Rule 5).
    all_usernames |= {name for name, _role in _json_import_members(plan)[0]}
    return all_usernames


def _write_json_board(plan, importer, *, name, group, archive=None, user_map=None):
    """Write one planned board and everything on it; a :class:`JsonImportResult`.

    Call inside the import's ``transaction.atomic()``, after the target
    group is locked (Rule 6). ``user_map`` is ``_resolve_import_users``'
    answer for a caller that resolves several boards' names in one pool
    (#2972); without it this board's names are resolved here, through the
    same function. :func:`_finish_json_board` must follow in the same
    transaction: nothing is announced here.
    """
    _drop_planned_files_if_uploads_off(plan)
    data, options, skipped = plan.data, plan.options, plan.skipped
    card_field_defs, swimlane_field_defs = plan.card_field_defs, plan.swimlane_field_defs
    board_setting_refs, field_sets = plan.board_setting_refs, plan.field_sets
    file_plan, stored_bytes, files_not_inline = plan.file_plan, plan.stored_bytes, plan.files_not_inline
    attachment_maps = {}
    files_imported = 0
    references_skipped = 0

    board = Board.objects.create(
        name=name,
        description=data.get("description", ""),
        owner=importer,
        group=group,
        lane_details_cap=plan.lane_details_cap,
        **plan.parent_settings,
        **plan.board_settings,
    )
    BoardMembershipModel.objects.create(
        board=board, user=importer, role=BoardMembershipModel.Role.ADMIN
    )

    # Create columns — bulk_create avoids one INSERT per column.
    col_data = data["columns"]
    col_objs = Column.objects.bulk_create([
        Column(
            board=board,
            name=col["name"],
            position=col.get("position", i),
            color=_import_color(col, "#6B7280", skipped),
            # 0 means no limit (#3245): stored as null, as a REST write stores it.
            wip_limit=active_wip_limit(col.get("wip_limit")),
            weight_limit=col.get("weight_limit"),
            allow_card_creation=col.get("allow_card_creation", i == 0),
            is_done=col.get("is_done", False),
            # Already validated by _policy_error; normalized here so
            # an import stores what a REST write would (#1101).
            policy=normalize_policy(col.get("policy")),
            # #2913: validated by _staleness_days_error; parsed
            # again so "14" stores 14 and "" the board default.
            staleness_threshold_days=parse_staleness_days(
                col.get("staleness_threshold_days"), allow_empty=True,
            ),
            never_stale=col.get("never_stale", False),
            last_sub_column_is_work=col.get("last_sub_column_is_work", False),
        )
        for i, col in enumerate(col_data)
    ])
    # #2916: REST create audits a column's initial staleness; bulk_create
    # bypasses that path, so write the same rows here (no-op when empty).
    from ..services.setting_changes import record_column_staleness_change
    for _col in col_objs:
        record_column_staleness_change(column=_col, actor=importer, old_value="")
    column_map = {col["name"]: obj for col, obj in zip(col_data, col_objs)}
    # Gated stages (#1102): validated above to be none or 2..cap
    # unique names per column. Imported, like every structure row,
    # without the limit checks a REST write applies.
    sub_column_map = {
        (sc.column.name, sc.name): sc
        for sc in SubColumn.objects.bulk_create([
            SubColumn(column=column_map[col["name"]], position=p, name=name)
            for col in col_data
            for p, name in enumerate(col.get("sub_columns") or ())
        ])
    }

    # Create swimlanes — bulk_create avoids one INSERT per swimlane.
    sw_data = data["swimlanes"]
    sw_objs = Swimlane.objects.bulk_create([
        Swimlane(
            board=board,
            name=sw["name"],
            position=sw.get("position", i),
            color=_import_color(sw, "#3B82F6", skipped),
            contact_email=sw.get("contact_email", ""),
            notes=sw.get("notes", ""),
            # Row limits (#1150), restored as exported: an import
            # never checks them, like the column limits above. The
            # counted columns are exported by name and re-keyed to
            # this board's new column ids.
            wip_limit=sw.get("wip_limit"),
            weight_limit=sw.get("weight_limit"),
            limit_enforcement=sw.get("limit_enforcement"),
            # Lane health status (#2243); a file from before 1.3
            # has no key and imports as "no status".
            health_status=sw.get("health_status"),
            # A pin is credited to the importer, not the file, as on
            # the board above: it starts its review clock and shows
            # the cue (#2248). No history row.
            health_status_changed_at=(
                django_timezone.now() if valid_health_status(sw.get("health_status")) else None
            ),
            health_status_changed_by=(
                importer if valid_health_status(sw.get("health_status")) else None
            ),
            limit_column_ids=(
                sorted({column_map[name].pk for name in sw["limit_columns"]})
                if sw.get("limit_columns") else None
            ),
        )
        for i, sw in enumerate(sw_data)
    ])
    swimlane_map = {sw["name"]: obj for sw, obj in zip(sw_data, sw_objs)}

    # Commitment column (#2761): a file keys columns by name and the
    # import mints new uids. Names are unique per file (validated), so
    # the match is exact. The API refuses a done column, so a done or
    # unknown name is left unset and counted.
    _commit = board_setting_refs.get("commitment_column")
    if _commit is not None:
        _col = column_map.get(_commit)
        if _col is None or _col.is_done:
            skipped["board_settings"] += 1
        else:
            board.commitment_column_uid = _col.uid
            Board.objects.filter(pk=board.pk).update(commitment_column_uid=_col.uid)

    # #2967: lane enforcement is audited too; REST create writes a row
    # per lane that has one, and bulk_create bypasses that path.
    from ..services.setting_changes import record_swimlane_enforcement_change
    for _sw in sw_objs:
        record_swimlane_enforcement_change(
            swimlane=_sw, actor=importer, old_value=None,
        )

    # Create labels — bulk_create avoids one INSERT per label. With the
    # ``labels`` option off, label_map stays empty, which also drops
    # every card label link and its LABEL_CHANGE activity below (#119).
    lbl_data = data.get("labels", []) if options["labels"] else []
    lbl_objs = Label.objects.bulk_create([
        Label(board=board, name=lbl["name"], color=_import_color(lbl, "#EAB308", skipped))
        for lbl in lbl_data
    ])
    label_map = {lbl["name"]: obj for lbl, obj in zip(lbl_data, lbl_objs)}

    # Custom field definitions, then the per-swimlane values. Values
    # are bulk-created, which skips the ``custom_field_value_changed``
    # signal — the same as every other row an import writes, none of
    # which is a user edit.
    card_field_map = {
        obj.name: obj
        for obj in CustomFieldDefinition.objects.bulk_create([
            CustomFieldDefinition(board=board, position=i, **attrs)
            for i, attrs in enumerate(card_field_defs)
        ])
    }
    swimlane_field_map = {
        obj.name: obj
        for obj in SwimlaneCustomFieldDefinition.objects.bulk_create([
            SwimlaneCustomFieldDefinition(board=board, position=i, **attrs)
            for i, attrs in enumerate(swimlane_field_defs)
        ])
    }
    # Each lane's own field order (#1456), by field name. A second write because
    # the lanes exist before their fields. A name this file does not define is
    # dropped, as the API drops an unknown id; without the board setting no lane
    # may hold an order, so the key is ignored.
    if board.per_swimlane_field_order:
        _ordered = []
        for sw, obj in zip(sw_data, sw_objs):
            obj.custom_field_order = [
                swimlane_field_map[name].pk
                for name in sw.get("custom_field_order") or () if name in swimlane_field_map
            ] or None
            if obj.custom_field_order:
                _ordered.append(obj)
        Swimlane.objects.bulk_update(_ordered, ["custom_field_order"])
    # Swimlane rollup field (#2761), by name. Only a number field of
    # this file can be summed (the API's rule); anything else is left
    # unset and counted.
    _rollup = board_setting_refs.get("swimlane_rollup_field")
    if _rollup is not None:
        _field = card_field_map.get(_rollup)
        if _field is None or _field.field_type != CustomFieldDefinition.FieldType.NUMBER:
            skipped["board_settings"] += 1
        else:
            board.swimlane_rollup_field = _field
            Board.objects.filter(pk=board.pk).update(swimlane_rollup_field=_field)
    _import_class_limits(
        board, board_setting_refs.get("class_of_service_field"), col_data, column_map, card_field_map, skipped,
    )
    # Stage tracks and lane exceptions (#1921), by dimension name;
    # every name was checked against these definitions above.
    StageTrack.objects.bulk_create([
        StageTrack(column=column_map[col["name"]], field_definition=card_field_map[name], position=p)
        for col in col_data
        for p, name in enumerate(col.get("tracks") or ())
    ])
    # An exception for a dimension no column tracks cannot be shown or
    # edited, yet entry requirements read it (#2832). Older exports can
    # carry one, so it is dropped and counted rather than refused.
    _tracked = {name for col in col_data for name in col.get("tracks") or ()}
    _lane_marks = [
        (sw["name"], name)
        for sw in sw_data
        for name in sw.get("not_applicable_tracks") or ()
    ]
    skipped["board_settings"] += sum(name not in _tracked for _, name in _lane_marks)
    SwimlaneTrackException.objects.bulk_create([
        SwimlaneTrackException(
            swimlane=swimlane_map[lane], field_definition=card_field_map[name],
            created_by=importer,
        )
        for lane, name in _lane_marks
        if name in _tracked
    ])
    # Field sets (#2570), by field and swimlane name; every name was
    # checked against this file above.
    field_set_map = {}
    for i, fs in enumerate(field_sets):
        field_set = CustomFieldSet.objects.create(
            board=board, position=i, name=fs["name"], description=fs["description"],
            default_size=fs["default_size"], scope=fs["scope"],
        )
        if fs["scope"] == CustomFieldSet.Scope.SWIMLANES:
            field_set.swimlanes.set([swimlane_map[n] for n in fs["swimlanes"] if n in swimlane_map])
        CustomFieldDefinition.objects.filter(
            pk__in=[card_field_map[n].pk for n in fs["fields"]],
        ).update(field_set=field_set)
        field_set_map[fs["name"]] = field_set
    import_warnings = _import_entry_requirements(
        col_data, column_map, card_field_map, field_set_map,
    )
    import_warnings += _reenable_dimensions_for_requirements(board)
    # #2967: the audited settings the file set (including the commitment
    # column) get their initial rows, attributed to the importer, so the
    # history does not start blank. Recorded after the dimensions
    # re-enable above so a row never disagrees with the final board.
    # A duplicate is an export plus this import, so it is covered too.
    from ..services.setting_changes import record_board_initial_settings
    record_board_initial_settings(board=board, actor=importer)
    # Computed values (#2856), after the fields, labels and columns
    # they name exist.
    import_warnings += _import_computed_values(
        board, data.get("computed_values") or (), column_map, card_field_map, label_map,
    )
    if files_not_inline:
        import_warnings.append(
            f"Files that could not be shown inline were added as ordinary attachments: {files_not_inline}."
        )
    if user_map is None:
        user_map = _resolve_import_users(_json_import_usernames(plan), importer, group)
    if swimlane_field_map:
        SwimlaneCustomFieldValue.objects.bulk_create([
            SwimlaneCustomFieldValue(
                swimlane=swimlane_map[sw["name"]], field_definition=definition, value=value,
            )
            for sw in sw_data
            for definition, value in _import_field_values(
                sw.get("custom_field_values"), swimlane_field_map,
                "SWIMLANE_CUSTOM_FIELD_VALIDATORS", user_map=user_map, skipped=skipped,
            )
        ])

    member_entries, member_skipped = _json_import_members(plan)
    member_counts = None
    if options.get("import_members"):
        member_counts = {
            "in_file": len(data.get("members") or ()), "added": 0, "unmatched": 0,
            "role_capped": 0, "skipped": member_skipped,
            "added_members": [],
        }
        _import_members(board, importer, group, member_entries, user_map, member_counts)

    # Default teams (#2761). The new board's member list is only the
    # importer, so the API's "listed member" rule cannot apply here;
    # the pool rule (Rule 5) decides instead. A row for someone not
    # (yet) on the board is inert: readers that act on a team filter
    # it by the board's member list (swimlane_team.listed_team_ids);
    # the swimlane's default_team field still lists the stored id.
    # Unmatched names are dropped and counted; order is kept.
    team_rows = []
    for sw in sw_data:
        seen = set()
        for name in sw.get("default_team") or ():
            member = user_map.get(name.lower())
            if member is None:
                skipped["team_members"] += 1
            elif member.pk not in seen:
                seen.add(member.pk)
                team_rows.append(
                    SwimlaneTeamMember(swimlane=swimlane_map[sw["name"]], user=member)
                )
    SwimlaneTeamMember.objects.bulk_create(team_rows)

    # ---------- Phase 1: build Card instances (no DB writes yet) ----------
    # We defer all per-card related objects until after bulk_create returns
    # PKs.  Keyed lists accumulate data that needs those PKs.
    valid_priorities = {c[0] for c in Card.Priority.choices}
    valid_event_types = {e[0] for e in CardActivity.EventType.choices}
    valid_movement_types = {t[0] for t in CardMovement.MovementType.choices}
    valid_gate_causes = {c[0] for c in CardGateTransition.Cause.choices}

    cards_to_create = []
    # Parallel list: the raw card_data dict for each Card instance so we
    # can correlate after bulk_create assigns PKs.
    cards_raw = []
    card_created_at = []          # exported created_at to restore, or None (#1906)
    import_now = django_timezone.now()

    # ``cards`` off imports structure (and labels) only; everything
    # below hangs off a card, so it is skipped with it (#119).
    negative_weights = sum(
        1 for c in (data.get("cards", []) if options["cards"] else []) if c.get("weight", 1) < 0
    )
    if negative_weights:
        import_warnings.append(_negative_weights_warning(negative_weights))
    for card_data in (data.get("cards", []) if options["cards"] else []):
        # Validated above: every card's column/swimlane names a
        # definition in this payload, and the maps are keyed by exactly
        # those names, so both lookups hit.
        column = column_map[card_data["column"]]
        swimlane = swimlane_map[card_data["swimlane"]]

        priority = card_data.get("priority", "medium")
        # isinstance guard must short-circuit before the membership
        # test: an unhashable priority (list/dict) crashes `in
        # valid_priorities` with an unhandled TypeError instead of
        # falling back to the default like any other invalid value
        # (#1185).
        if not isinstance(priority, str) or priority not in valid_priorities:
            priority = "medium"

        assignee_username = card_data.get("assignee")
        assignee = user_map.get(assignee_username.lower()) if assignee_username else None
        if assignee_username and assignee is None:
            skipped["assignees"] += 1

        card_obj = Card(
            board=board,
            column=column,
            swimlane=swimlane,
            title=card_data["title"],
            description=card_data.get("description", ""),
            next_action=(card_data.get("next_action") or "").strip(),
            priority=priority,
            assignee=assignee,
            due_date=card_data.get("due_date") or None,
            weight=counted_weight(card_data.get("weight", 1)),
            position=card_data.get("position", 0),
            # Range-checked against the column's sub-columns (#1102).
            gates_passed=card_data.get("gates_passed", 0),
            created_by=importer,
        )
        # Restore archived state directly on the instance — bulk_create
        # respects explicitly set field values so no UPDATE pass is needed.
        if card_data.get("archived_at"):
            card_obj.archived_at = card_data["archived_at"]
        # Manual blocked state (#1149) is card state, like archived_at,
        # so it is restored whatever the history option says; the
        # matching open CardBlock row is written in phase 2.
        blocked_at = _aware_timestamp(card_data.get("blocked_at"))
        if blocked_at is not None:
            card_obj.blocked_at = blocked_at
            card_obj.blocked_reason = card_data["blocked_reason"].strip()
            card_obj.blocked_until = _imported_blocked_until(card_data.get("blocked_until"))

        cards_to_create.append(card_obj)
        cards_raw.append(card_data)
        card_created_at.append(
            _imported_card_created_at(card_data, options["history"], import_now)
        )

    # Single INSERT for all cards.  PostgreSQL returns PKs in insertion
    # order, so cards_to_create[i].pk aligns with cards_raw[i] after this.
    _assign_cell_positions(cards_to_create)
    Card.objects.bulk_create(cards_to_create)

    # Files (#2897), before comments: their bodies name the new ids.
    if file_plan:
        # The storage budget is checked at the end of this function, not
        # here (#3355): its instance-wide lock is held until COMMIT, so
        # taking it before the file writes and the rest of the import made
        # every upload on the site wait for them.
        _archive.charge_daily_allowance(importer, stored_bytes)
        attachment_rows = []
        for card_obj, card_data in zip(cards_to_create, cards_raw):
            for entry, sha, filename, source in file_plan.get(id(card_data), ()):
                # A file that could not stay inline gets no id mapping, so
                # an image of it in the text becomes attachment:missing: a
                # new id would refuse the next edit of that text (#3320).
                kept = source == (entry.get("source") or CardAttachment.Source.UPLOAD)
                attachment_rows.append((card_data, entry.get("id") if kept else None, CardAttachment(
                    card_id=card_obj.pk, file=archive.store(sha), filename=filename,
                    size=archive.file_size(sha), content_sha256=sha,
                    title=entry.get("title") or None, description=entry.get("description") or "",
                    pinned_at=_aware_timestamp(entry.get("pinned_at")),
                    source=source,
                    # Invariant 5: the importer, with the file's name kept as text.
                    uploaded_by=importer,
                    imported_from_username=_imported_from_username(entry, "uploaded_by"),
                )))
        CardAttachment.objects.bulk_create([row for _, _, row in attachment_rows])
        files_imported = len(attachment_rows)
        for card_data, old_id, row in attachment_rows:
            if isinstance(old_id, int) and not isinstance(old_id, bool):
                attachment_maps.setdefault(id(card_data), {})[old_id] = row.pk
    # Every import path runs descriptions through the one resolver:
    # ids this import mapped point at the new files, any other id
    # becomes attachment:missing ("File not included").
    remapped = []
    for card_obj, card_data in zip(cards_to_create, cards_raw):
        body = remap_attachment_refs(card_obj.description, attachment_maps.get(id(card_data)))
        if body != card_obj.description:
            card_obj.description = body
            remapped.append(card_obj)
    if remapped:
        Card.objects.bulk_update(remapped, ["description"], batch_size=_IMPORT_BACKFILL_BATCH)
    references_to_create = []

    # created_at is auto_now_add, which overwrites any value set before
    # the INSERT, so the file's date is written in a second pass
    # (#1906) — the same way history timestamps are below.
    dated_cards = []
    for card_obj, ts in zip(cards_to_create, card_created_at):
        if ts:
            card_obj.created_at = ts
            dated_cards.append(card_obj)
    if dated_cards:
        Card.objects.bulk_update(dated_cards, ["created_at"], batch_size=_IMPORT_BACKFILL_BATCH)

    # ---------- Phase 2: build related objects using the assigned PKs ----------
    label_through = Card.labels.through
    label_through_objs = []

    # Auto-generated activities (weight, labels, checklist)
    auto_activities = []

    comments_to_create = []       # (CardComment obj, created_at str or None)
    checklists_to_create = []

    movements_to_create = []      # (CardMovement obj, moved_at str or None)
    blocks_to_create = []         # CardBlock objs (#1149)
    gate_transitions_to_create = []  # CardGateTransition objs (#1102)
    imported_activities = []      # (CardActivity obj, created_at str or None)
    external_refs_to_create = []
    field_values_to_create = []
    plans_to_create = []  # #2704

    def _imported_gate_transition(gt_data, movement_objs, **identity):
        """One imported gate transition (#1102), live card or deleted (#2413), or None.

        ``identity`` is as for ``_imported_movement``. An unknown
        ``kind`` is dropped and an unknown ``cause`` becomes
        ``import``. ``movement_objs`` are the same card's (or deleted
        entry's) imported movements, in file order, for
        ``movement_index``.
        """
        if not _restorable_gate_transition(gt_data):
            return None
        cause = gt_data.get("cause")
        if not isinstance(cause, str) or cause not in valid_gate_causes:
            cause = CardGateTransition.Cause.IMPORT
        gt_col_name = gt_data.get("column") or ""
        gt_col = column_map.get(gt_col_name)
        sub_name = gt_data.get("sub_column") or ""
        sub_obj = sub_column_map.get((gt_col_name, sub_name)) if gt_col else None
        # Re-link to the movement by its index in this card's
        # exported list; an absent or out-of-range index leaves
        # the link null (the file has no other safe key).
        mv_index = gt_data.get("movement_index")
        linked_mv = (
            movement_objs[mv_index]
            if isinstance(mv_index, int) and not isinstance(mv_index, bool)
            and 0 <= mv_index < len(movement_objs)
            else None
        )
        return CardGateTransition(
            **identity,
            movement=linked_mv,
            # bulk_create skips CardGateTransition.save().
            column=gt_col,
            column_name=gt_col.name if gt_col else gt_col_name,
            column_uid=gt_col.uid if gt_col else "",
            sub_column_name=sub_name,
            sub_column_uid=sub_obj.uid if sub_obj else "",
            kind=gt_data["kind"],
            from_index=gt_data.get("from_index", 0),
            to_index=gt_data.get("to_index", 0),
            reason=gt_data.get("reason", ""),
            cause=cause,
            actor=importer,
            imported_from_username=_imported_from_username(gt_data, "actor"),
            created_at=_aware_timestamp(gt_data.get("created_at")) or import_now,
        )

    def _imported_movement(mv_data, **identity):
        """One imported movement row, on a live card or a deleted one (#1796).

        ``identity`` is ``card_id``, ``board_id``, ``card_uid`` and
        ``card_title``; ``card_id`` is None for a deleted card's row.
        """
        from_col_name = mv_data.get("from_column") or ""
        to_col_name = mv_data.get("to_column") or ""
        from_sw_name = mv_data.get("from_swimlane") or ""
        to_sw_name = mv_data.get("to_swimlane") or ""
        from_col = column_map.get(from_col_name)
        to_col = column_map.get(to_col_name)
        from_sw = swimlane_map.get(from_sw_name)
        to_sw = swimlane_map.get(to_sw_name)
        raw_movement_type = mv_data.get("movement_type", CardMovement.MovementType.MOVE)
        # isinstance guard must short-circuit before the membership
        # test: an unhashable movement_type (list/dict) crashes `in
        # valid_movement_types` with an unhandled TypeError instead
        # of falling back to the default like any other invalid
        # value (#1185).
        movement_type = (
            raw_movement_type
            if isinstance(raw_movement_type, str) and raw_movement_type in valid_movement_types
            else CardMovement.MovementType.MOVE
        )
        return CardMovement(
            # bulk_create skips CardMovement.save(), which
            # fills board and the card snapshot on every other
            # path (#1469): ``identity`` carries them.
            **identity,
            from_column=from_col,
            to_column=to_col,
            from_swimlane=from_sw,
            to_swimlane=to_sw,
            from_column_name=from_col.name if from_col else from_col_name,
            to_column_name=to_col.name if to_col else to_col_name,
            from_swimlane_name=from_sw.name if from_sw else from_sw_name,
            to_swimlane_name=to_sw.name if to_sw else to_sw_name,
            from_column_uid=from_col.uid if from_col else "",
            to_column_uid=to_col.uid if to_col else "",
            from_swimlane_uid=from_sw.uid if from_sw else "",
            to_swimlane_uid=to_sw.uid if to_sw else "",
            # Imported history is the importer's record of
            # what the file says happened (#1675).
            moved_by=importer,
            imported_from_username=_imported_from_username(mv_data, "moved_by"),
            notes=mv_data.get("notes", ""),
            movement_type=movement_type,
            from_gates_passed=mv_data.get("from_gates_passed"),
            from_gates_open=mv_data.get("from_gates_open"),
            to_gates_passed=mv_data.get("to_gates_passed"),
            # #3709: the file's own word, never looked up by position. Kept
            # only beside a gate position, where History shows it, so a file
            # cannot park text on other rows.
            to_sub_column_name=(
                (mv_data.get("to_sub_column") or None)
                if mv_data.get("to_gates_passed") is not None else None
            ),
        )

    def _imported_activity(act_data, event_type, **identity):
        """One imported activity row; ``identity`` as for movements (#1796)."""
        from_value, to_value, value_type = _imported_activity_values(act_data, event_type, user_map)
        return CardActivity(
            **identity,
            event_type=event_type,
            from_value=from_value,
            to_value=to_value,
            value_type=value_type,
            actor=importer,
            imported_from_username=_imported_from_username(act_data, "actor"),
            # Kept only where History shows it (#2199), so a
            # file cannot park text on other rows.
            item_text=(
                act_data.get("item_text") if event_type in _ITEM_TEXT_EVENT_TYPES else None
            ),
            # #2571: a name snapshot, not an account, so it imports;
            # kept only on override rows, where History shows it.
            column_name=(
                act_data.get("column_name")
                if event_type == CardActivity.EventType.OVERRIDE_USED else None
            ),
            # ``assigned_by`` (#2594) is never set from the file: like
            # ``actor`` (#1675) and ``Card.assigned_by``, history is not
            # attributed to an account on a file's word, so an imported
            # override row names no assigner.
        )

    for card_obj, card_data in zip(cards_to_create, cards_raw):
        card_pk = card_obj.pk
        _refs, _refs_skipped = _imported_references(card_pk, card_data.get("references"), importer)
        references_to_create.extend(_refs)
        references_skipped += _refs_skipped

        changed_at_raw = card_data.get("custom_field_values_changed_at")
        if not isinstance(changed_at_raw, dict):
            changed_at_raw = {}
        for definition, value in _import_field_values(
            card_data.get("custom_field_values"), card_field_map,
            "CUSTOM_FIELD_VALIDATORS", user_map=user_map, skipped=skipped,
        ):
            field_values_to_create.append(CustomFieldValue(
                card_id=card_pk, field_definition=definition, value=value,
                value_changed_at=_imported_value_changed_at(
                    changed_at_raw.get(definition.name), import_now,
                ),
            ))
        for definition, owner, next_action, target in _imported_dimension_plans(
            card_data.get("dimension_plans"), card_field_map, user_map,
        ):
            plans_to_create.append(CardDimensionPlan(
                card_id=card_pk, field_definition=definition, owner=owner,
                next_action=next_action, target_date=target, updated_by=importer,
            ))

        # The file's own history for this card. When it already
        # records a label, weight or checklist change, that entry —
        # with its real actor and timestamp — is the history, and the
        # synthetic one below (actor = importer, time = now) would
        # double it on every export→import round trip. Skipped per
        # event type, not per item: a file that carries any checklist
        # history is trusted to carry all of it.
        history_types = set()
        if options["history"]:
            for act in card_data.get("activities", []):
                event_type = act.get("event_type") if isinstance(act, dict) else None
                if isinstance(event_type, str) and event_type in valid_event_types:
                    history_types.add(event_type)

        # MR/PR link (#352). Run through the same serializer the API
        # uses so an import file can never smuggle in a URL the API
        # would reject (e.g. a javascript: scheme rendered as a link on
        # the card face). An invalid or malformed entry is dropped
        # rather than failing the import — the same leniency the
        # importer applies to an unknown priority or event type.
        raw_ref = card_data.get("external_ref")
        if isinstance(raw_ref, dict):
            ref_ser = ExternalRefSerializer(data=raw_ref)
            if ref_ser.is_valid():
                external_refs_to_create.append(
                    CardExternalRef(card_id=card_pk, **ref_ser.validated_data)
                )

        # Weight-change activity for non-default weights. It is card
        # history the importer generates, so ``history`` gates it (#119).
        if (
            options["history"] and card_obj.weight and card_obj.weight > 1
            and CardActivity.EventType.WEIGHT_CHANGE not in history_types
        ):
            auto_activities.append(CardActivity(
                card_id=card_pk,
                event_type=CardActivity.EventType.WEIGHT_CHANGE,
                from_value="1",
                to_value=str(card_obj.weight),
                actor=importer,
            ))

        # Labels (M2M via through model) + label-change activity
        card_labels = [
            label_map[name]
            for name in card_data.get("labels", [])
            if name in label_map
        ]
        for label in card_labels:
            label_through_objs.append(
                label_through(card_id=card_pk, label_id=label.pk)
            )
        if card_labels and CardActivity.EventType.LABEL_CHANGE not in history_types:
            auto_activities.append(CardActivity(
                card_id=card_pk,
                event_type=CardActivity.EventType.LABEL_CHANGE,
                from_value="",
                to_value=f"+{', '.join(lb.name for lb in card_labels)}",
                actor=importer,
            ))

        # Comments
        for comment_data in (card_data.get("comments", []) if options["comments"] else []):
            # #2896: format validated above; attachment ids from the
            # file name nothing here (no files are imported).
            _comment_body, _comment_format = imported_comment(
                comment_data.get("body", ""), comment_data.get("body_format"),
                attachment_maps.get(id(card_data)),
            )
            comments_to_create.append((
                CardComment(
                    card_id=card_pk,
                    author=importer,
                    body=_comment_body,
                    body_format=_comment_format,
                    # The file's author is kept as text, never matched
                    # to an account, as for history rows (#1675, #1702).
                    imported_from_username=_imported_from_username(comment_data, "author"),
                    # #3136: kept so "edited" survives a round trip;
                    # validated as a timestamp with created_at above.
                    edited_at=comment_data.get("edited_at") or None,
                ),
                comment_data.get("created_at"),
            ))

        # Checklist items + checklist-added activities
        checklist_source = card_data.get("checklist", []) if options["checklist"] else []
        for ci_idx, checklist_data in enumerate(checklist_source):
            item_assignee = (
                user_map.get(checklist_data["assignee"].lower())
                if checklist_data.get("assignee") else None
            )
            if checklist_data.get("assignee") and item_assignee is None:
                skipped["assignees"] += 1  # #2198
            item = CardChecklist(
                card_id=card_pk,
                text=checklist_data.get("text", ""),
                is_checked=checklist_data.get("is_checked", False),
                position=ci_idx,
                assignee=item_assignee,
                due_date=checklist_data.get("due_date") or None,
                # The importer is the actor; a NULL creator would make
                # every imported item moderator-only (#1943).
                created_by=importer,
            )
            checklists_to_create.append(item)
            if CardActivity.EventType.CHECKLIST_ITEM_ADDED not in history_types:
                auto_activities.append(CardActivity(
                    card_id=card_pk,
                    event_type=CardActivity.EventType.CHECKLIST_ITEM_ADDED,
                    from_value="",
                    to_value=item.text,
                    actor=importer,
                ))

        # Movement history and imported activities are one option,
        # ``history`` (#119).
        history_on = options["history"]

        # Movement history
        card_movement_objs = []  # for gate_transitions' movement_index
        for mv_data in (card_data.get("movements", []) if history_on else []):
            mv_obj = _imported_movement(
                mv_data, card_id=card_pk, board_id=card_obj.board_id,
                card_uid=card_obj.uid, card_title=card_obj.title,
            )
            card_movement_objs.append(mv_obj)
            movements_to_create.append((mv_obj, mv_data.get("moved_at")))

        blocks_to_create.extend(
            _imported_card_blocks(card_obj, card_data, column_map, importer, history_on)
        )

        # Gate history (#1102), behind ``history`` like movements and
        # blocks, and attributed the same way (Rule 5): the importer is
        # the actor and the file's ``actor`` is kept only as text.
        for gt_data in (card_data.get("gate_transitions", []) if history_on else []):
            gt_obj = _imported_gate_transition(
                gt_data, card_movement_objs, card_id=card_pk, board_id=card_obj.board_id,
                card_uid=card_obj.uid, card_title=card_obj.title,
            )
            if gt_obj is not None:
                gate_transitions_to_create.append(gt_obj)

        # Imported activity log entries (field-change history)
        for act_data in (card_data.get("activities", []) if history_on else []):
            event_type = act_data.get("event_type", "")
            # isinstance guard must short-circuit before the membership
            # test: an unhashable event_type (list/dict) crashes `in
            # valid_event_types` with an unhandled TypeError instead of
            # being skipped like any other unknown event type (#1185).
            if not isinstance(event_type, str) or event_type not in valid_event_types:
                continue
            imported_activities.append((
                _imported_activity(act_data, event_type, card_id=card_pk),
                act_data.get("created_at"),
            ))

    # Retained history of hard-deleted cards (#1796), behind ``history``
    # like every card's own history and attributed the same way (Rule
    # 5): the importer is the actor, the file's name is kept as text.
    # The rows get no card (there is none to give them), the new board,
    # and the file's uid and title snapshot, so they land in this
    # board's History exactly as they sat in the source board's.
    for entry in (data.get("deleted_card_history", []) if options["history"] else []):
        identity = {
            "card_id": None, "board_id": board.pk,
            "card_uid": entry.get("card_uid", ""), "card_title": entry.get("card_title", ""),
        }
        entry_movement_objs = []  # for gate_transitions' movement_index
        for mv_data in entry.get("movements", []):
            mv_obj = _imported_movement(mv_data, **identity)
            entry_movement_objs.append(mv_obj)
            movements_to_create.append((mv_obj, mv_data.get("moved_at")))
        # Retained blocks and gate history (#2413), attributed the same way.
        blocks_to_create.extend(
            _imported_deleted_card_blocks(entry, identity, column_map, importer)
        )
        for gt_data in entry.get("gate_transitions", []):
            gt_obj = _imported_gate_transition(gt_data, entry_movement_objs, **identity)
            if gt_obj is not None:
                gate_transitions_to_create.append(gt_obj)
        for act_data in entry.get("activities", []):
            event_type = act_data.get("event_type", "")
            if not isinstance(event_type, str) or event_type not in valid_event_types:
                continue
            imported_activities.append(
                (_imported_activity(act_data, event_type, **identity), act_data.get("created_at"))
            )

    # ---------- Phase 3: bulk-insert all related objects ----------

    # Labels M2M — ignore_conflicts in case the same label appears twice
    # in a card's label list (defensive; exporter should deduplicate).
    if label_through_objs:
        label_through.objects.bulk_create(label_through_objs, ignore_conflicts=True)

    # Auto-generated activities (no timestamp backfill needed — these are
    # produced by the import itself, not carried over from the export).
    cards_by_pk = {c.pk: c for c in cards_to_create}
    if auto_activities:
        _fill_activity_snapshots(auto_activities, cards_by_pk)
        CardActivity.objects.bulk_create(auto_activities)

    # Checklist items
    if checklists_to_create:
        CardChecklist.objects.bulk_create(checklists_to_create)

    if external_refs_to_create:
        CardExternalRef.objects.bulk_create(external_refs_to_create)
    if references_to_create:
        CardReference.objects.bulk_create(references_to_create)

    if field_values_to_create:
        CustomFieldValue.objects.bulk_create(field_values_to_create)
    if plans_to_create:
        CardDimensionPlan.objects.bulk_create(plans_to_create)

    # Comments with optional timestamp backfill.
    # bulk_create returns objects with PKs; bulk_update then issues a single
    # UPDATE … SET created_at = CASE WHEN … covering all rows at once.
    if comments_to_create:
        comment_objs = [c for c, _ in comments_to_create]
        CardComment.objects.bulk_create(comment_objs)
        backfill = [
            (obj, ts) for obj, ts in comments_to_create if ts
        ]
        if backfill:
            for obj, ts in backfill:
                obj.created_at = ts
            CardComment.objects.bulk_update(
                [obj for obj, _ in backfill], ["created_at"], batch_size=_IMPORT_BACKFILL_BATCH,
            )

    # Movements with optional moved_at backfill.
    if movements_to_create:
        mv_objs = [m for m, _ in movements_to_create]
        CardMovement.objects.bulk_create(mv_objs)
        backfill = [
            (obj, ts) for obj, ts in movements_to_create if ts
        ]
        if backfill:
            for obj, ts in backfill:
                obj.moved_at = ts
            CardMovement.objects.bulk_update(
                [obj for obj, _ in backfill], ["moved_at"], batch_size=_IMPORT_BACKFILL_BATCH,
            )

    # Card relations (#1448), after the cards exist. Deduplicated in
    # _relation_pairs, so unique_together cannot fire.
    if options["cards"]:
        relations_to_create = _imported_relations(data, cards_to_create, importer)
        if relations_to_create:
            CardRelation.objects.bulk_create(relations_to_create)

    # Manual blocks (#1149). Timestamps are set on the instances, and
    # blocked_at is a plain default rather than auto_now_add, so no
    # backfill pass is needed.
    if blocks_to_create:
        CardBlock.objects.bulk_create(blocks_to_create)
    # Gate history (#1102); created_at is a plain default, as above.
    if gate_transitions_to_create:
        CardGateTransition.objects.bulk_create(gate_transitions_to_create)

    # Imported activities with optional created_at backfill.
    if imported_activities:
        act_objs = [a for a, _ in imported_activities]
        _fill_activity_snapshots(act_objs, cards_by_pk)
        CardActivity.objects.bulk_create(act_objs)
        backfill = [
            (obj, ts) for obj, ts in imported_activities if ts
        ]
        if backfill:
            for obj, ts in backfill:
                obj.created_at = ts
            CardActivity.objects.bulk_update(
                [obj for obj, _ in backfill], ["created_at"], batch_size=_IMPORT_BACKFILL_BATCH,
            )

    if file_plan:
        # Last, so the budget locks are held only from here to COMMIT and
        # every file write and row insert above runs without them (#3355).
        # The board was created in this transaction, so its stored rows are
        # the incoming bytes and are not read back. Charged per row, as every
        # later budget sum counts them: ``stored_bytes`` counts a file shared
        # by many cards once (#3464). A refusal rolls the
        # import back and ``_import_archive`` removes the written files.
        from ..services.storage_budget import storage_budget_refusal
        attached_bytes = sum(row.size for _, _, row in attachment_rows)
        refusal = storage_budget_refusal(board.pk, attached_bytes, board_is_new=True)
        if refusal is not None:
            raise _archive.ArchiveRefusal(refusal.code, refusal.detail)

    return JsonImportResult(
        board=board, cards=cards_to_create, columns=column_map, warnings=import_warnings,
        member_counts=member_counts, files_imported=files_imported, references_skipped=references_skipped,
    )


def _finish_json_board(result, plan, request):
    """Compute health, persist and schedule ``board.created``; the board's response data.

    Call in the import's transaction once everything the board shows is
    written: with several boards, after their links and default child boards
    (#2972), since computed health skips planned children and the payload
    carries ``default_child_board``.
    """
    board, options = result.board, plan.options
    if board.health_auto_enabled:
        # #2761: the flag arrives set, so compute once the cards exist,
        # as turning it on through the PATCH does (#2245).
        from ..services.health_compute import compute_board_health
        compute_board_health(board.pk, broadcast_board=False)

    # Re-fetch with annotations so BoardSerializer.get_member_count / card_count /
    # is_starred reads from annotation fast-paths instead of 3 fallback queries.
    # Register the broadcast inside the atomic block so a rollback does
    # not fire a phantom board.created event for a board that never
    # committed (#815).
    from django.db.models import Exists, OuterRef
    board = annotate_board_counts(Board.objects.select_related("owner", "group")).annotate(
        _is_starred=Exists(BoardFavorite.objects.filter(board=OuterRef("pk"), user=request.user)),
    ).get(pk=board.pk)
    board_data = BoardSerializer(board, context={"request": request}).data
    board_id = board.pk
    group_id = board.group_id
    # ``import_options`` is additive on the event payload (#119) so a
    # feed consumer can tell a partial import from a full one.
    event_payload = {**board_data, "import_options": options}
    event_id = _broadcast.persist_board_event(
        board_id, _broadcast.EVT_BOARD_CREATED, event_payload, actor_id=request.user.id,
    )
    def _broadcast_created(
        bid=board_id, bd=event_payload, gid=group_id, eid=event_id, aid=request.user.id,
    ):
        _broadcast.broadcast_board_event(
            bid, _broadcast.EVT_BOARD_CREATED, bd, event_id=eid, actor_id=aid,
        )
        # Group-scoped broadcast powers the boards-list live view (#753).
        if gid is not None:
            from groups.broadcast import broadcast_group_event
            broadcast_group_event(gid, _broadcast.EVT_BOARD_CREATED, bd, actor_id=aid)
    transaction.on_commit(_broadcast_created)
    return board_data


def _json_import_summary(result, plan, *, archive=None):
    """The import summary of one written board."""
    options, skipped, stored_bytes = plan.options, plan.skipped, plan.stored_bytes
    files_skipped, files_unsupported = plan.files_skipped, plan.files_unsupported
    member_counts, import_warnings = result.member_counts, result.warnings
    files_imported, references_skipped = result.files_imported, result.references_skipped
    import_summary = {
        "options_applied": options,
        "skipped": skipped,
        # Not a warning (nothing was lost from the file): the file never
        # carries who may export, so the new board starts at the default and
        # a restore must say so rather than silently drop a restriction (#2973).
        "notices": [IMPORT_EXPORT_ROLE_RESET_NOTICE],
    }
    if member_counts is not None:
        # Present only when ``import_members`` was true (#1441).
        import_summary["members"] = member_counts
    if import_warnings:
        # Present only when something was skipped, so a clean import keeps
        # the exact summary shape it had before #1923.
        import_summary["warnings"] = _cap_warnings(import_warnings)
    if archive is not None or files_skipped or references_skipped:
        # Files (#2897). Present only for an archive or a file that lists
        # files or references it could not keep, so other imports keep
        # their summary shape. ``skipped`` (not in the export) and
        # ``unsupported`` (a type that cannot be imported) files both
        # show "File not included"; only an archive has unsupported ones.
        import_summary["files"] = {
            "imported": files_imported, "skipped": files_skipped,
            "unsupported": files_unsupported, "bytes": stored_bytes,
            "references_skipped": references_skipped,
        }
        if plan.uploads_disabled and files_skipped:
            # Why they were skipped. Added only when it applies (additive).
            import_summary["files"]["uploads_disabled"] = True
    return import_summary


ExportSources = collections.namedtuple("ExportSources", (
    "cards", "custom_field_definitions", "swimlane_field_definitions",
    "swimlane_values_by_name", "custom_values_by_name", "dimension_plans_by_name", "custom_values_changed_at_by_name",
    "person_names",
))


def _export_sources(board, role):
    """The card queryset, field definitions and value readers both export formats share.

    ``role`` decides which swimlane fields are visible (Rule 8); anything but
    a board or site admin, ``None`` included, gets the non-admin view.
    """
    # Not materialized (#1962): both branches read it through
    # _iter_export_cards, in chunks, so the model instances and
    # their prefetched history are bounded per chunk however large the
    # board. The CSV body is streamed a chunk at a time (#2585); the JSON
    # document is written to a spooled file a card at a time (#3357).
    cards = (
        Card.objects.filter(board=board)
        .select_related("column", "swimlane", "assignee", "created_by")
        # Only what both formats read; the JSON branch adds the rest, so a
        # CSV chunk does not also load comments and activities (#2585).
        # Every per-card relation is parked on a plain list (``to_attr``,
        # read through _prefetched()), not a manager cache: Django builds a
        # filtered QuerySet per card per manager prefetch, a large share of
        # a big export's CPU (#3443). Same queries; nested lookups walk the
        # parked list.
        .prefetch_related(
            Prefetch("labels", to_attr=_export_attr("labels")),
            Prefetch("movements", to_attr=_export_attr("movements")),
            f"{_export_attr('movements')}__from_column",
            f"{_export_attr('movements')}__to_column",
            f"{_export_attr('movements')}__moved_by",
            # Custom field values (#371) — one query for the whole export,
            # with the definition joined so neither branch below resolves a
            # per-card FK.
            Prefetch("custom_field_values", to_attr=_export_attr("custom_field_values")),
            f"{_export_attr('custom_field_values')}__field_definition",
            # Dimension plans (#2704), owner and field joined.
            Prefetch("dimension_plans", to_attr=_export_attr("dimension_plans")),
            f"{_export_attr('dimension_plans')}__owner",
            f"{_export_attr('dimension_plans')}__field_definition",
            # References (#2897): the CSV "References" column and the JSON
            # per-card list.
            Prefetch("references", to_attr=_export_attr("references")),
            # Row field values (#1140). The CSV branch denormalizes these
            # onto every card row, so without this prefetch it would issue
            # two queries per *card* to walk card.swimlane.custom_field_values
            # — the export's worst N+1, on its largest loop. Parked where
            # _swimlane_custom_field_values() reads it (#3443): each card's
            # select_related swimlane is its own instance, so a manager
            # prefetch here built one QuerySet per card. No queryset: the
            # rows keep the manager's order, so the output is unchanged.
            Prefetch("swimlane__custom_field_values", to_attr=_PARKED_SWIMLANE_CUSTOM_FIELD_VALUES),
            f"swimlane__{_PARKED_SWIMLANE_CUSTOM_FIELD_VALUES}__field_definition",
        )
    )
    # Custom field definitions for this board, in display order (#371).
    # Materialized once: the CSV branch needs one column per definition and
    # the JSON branch exports the schema alongside the values, and both
    # must agree on the order.
    custom_field_definitions = list(
        board.custom_field_definitions.order_by("position", "id")
    )

    # Swimlane (row) field definitions (#1140), same contract as above.
    # Role-gated: an is_admin_only definition and its values are withheld
    # from a non-admin exporter, the same rule the JSON branch already
    # applies to swimlane contact_email/notes below. Filtering the
    # *definitions* rather than the values keeps the export clean — a
    # withheld field produces no column of blanks and no orphaned schema
    # entry — rather than blanking cells under a header.
    #
    # Deliberately NOT a claim that the field's existence is secret: a
    # definition's name and its is_admin_only flag reach every board role
    # through /full/ and through GET swimlane-custom-fields/, because a
    # reader needs the schema to render the values they *can* see. Only
    # the values are gated. If the schema is ever reclassified as
    # sensitive, this filter is not the place that would change — the
    # serializer and the viewset queryset are.
    _export_is_admin = role in (BoardMembershipModel.Role.ADMIN, SITE_ADMIN)
    swimlane_field_definitions = [
        definition
        for definition in board.swimlane_custom_field_definitions.order_by(
            "position", "id"
        )
        if _export_is_admin or not definition.is_admin_only
    ]

    # Hoisted out of the helper below: the CSV branch calls it once per
    # *card*, and rebuilding a set of at most 15 ids 500 times is work for
    # nothing.
    _visible_swimlane_field_ids = {
        definition.pk for definition in swimlane_field_definitions
    }

    person_names = _PersonNames(board)

    def _file_value(row):
        """A stored value as the file carries it: a person as their username (#1392)."""
        if row.field_definition.field_type == CustomFieldDefinition.FieldType.PERSON:
            return person_names(row.value)
        return row.value

    def _swimlane_values_by_name(swimlane):
        """Return ``{field name: value}`` for one swimlane.

        Keyed by name for the same reason as the card helper below, and
        filtered to the definitions the exporter may see.
        """
        visible = _visible_swimlane_field_ids
        # _swimlane_custom_field_values() reads the to_attr list the
        # Prefetch below parks the rows on (#1223); .all() would miss it
        # and issue one query per swimlane once that Prefetch is applied.
        return {
            row.field_definition.name: _file_value(row)
            for row in _swimlane_custom_field_values(swimlane)
            if row.field_definition_id in visible
        }

    def _custom_values_by_name(card):
        """Return ``{field name: value}`` for one card.

        Keyed by name rather than id because an export is read by people and
        by other tools, neither of which has this instance's PKs. Names are
        unique per board (``unique_together``), so the mapping is lossless.
        """
        return {
            row.field_definition.name: _file_value(row)
            for row in _by_definition(_prefetched(card, "custom_field_values"))
        }

    def _dimension_plans_by_name(card):
        """``{dimension name: {owner, next_action, target_date}}`` (#2704).

        Keyed by field name like the values; the owner is a username, as
        for the card's assignee, and is matched the same way on import.
        """
        return {
            plan.field_definition.name: {
                "owner": plan.owner.username if plan.owner else None,
                "next_action": plan.next_action,
                "target_date": plan.target_date.isoformat() if plan.target_date else None,
            }
            for plan in _by_definition(_prefetched(card, "dimension_plans"))
        }

    def _custom_values_changed_at_by_name(card):
        """``{field name: ISO time or None}``: when each value last changed (#2651)."""
        return {
            row.field_definition.name: (
                row.value_changed_at.isoformat() if row.value_changed_at else None
            )
            for row in _by_definition(_prefetched(card, "custom_field_values"))
        }

    return ExportSources(
        cards, custom_field_definitions, swimlane_field_definitions,
        _swimlane_values_by_name, _custom_values_by_name, _dimension_plans_by_name, _custom_values_changed_at_by_name,
        person_names,
    )


JsonExportDocument = collections.namedtuple("JsonExportDocument", ("payload", "card_index", "files"))


def _json_export_document(board, role, *, with_files=False):
    """One board's JSON export document, for an exporter who holds ``role`` on it.

    The caller has already applied the export gate. Returns the payload, the
    ``{card pk: index into "cards"}`` map, and the files an export with files
    adds (empty otherwise).

    The payload is whole, for a caller that reads it as an object (the group
    export plans it, #2972). The board's own export writes the same sections
    to a file instead: :func:`_write_json_export`.
    """
    card_index, export_files = {}, {}
    payload = {
        # The lazy sections are read here, in the document's order.
        key: list(value) if isinstance(value, collections.abc.Iterator) else value
        for key, value in _json_export_sections(board, role, card_index, export_files, with_files=with_files)
    }
    return JsonExportDocument(payload, card_index, export_files)


# The JSON export's text form: what a consumer's diff of two exports reads.
_JSON_EXPORT_ENCODER = json.JSONEncoder(indent=2, ensure_ascii=False)
# Text gathered before a write, so a board of many small cards is not one
# encode and one write per card.
_JSON_EXPORT_WRITE_CHARS = 64 * 1024


def _json_export_text(sections):
    """The document's text in pieces, one list item at a time (#3357).

    ``sections`` yields ``(key, value)``, and an iterator value is written as
    an array without being gathered first. The pieces join to exactly
    ``json.dumps(document, indent=2, ensure_ascii=False)``. Each value is
    encoded on its own and then indented to its depth: a line break inside a
    string is always escaped, so every literal one is the encoder's own.
    """
    encode = _JSON_EXPORT_ENCODER.encode
    before = "{\n  "
    for key, value in sections:
        yield f"{before}{encode(key)}: "
        before = ",\n  "
        if not isinstance(value, (list, collections.abc.Iterator)):
            yield encode(value).replace("\n", "\n  ")
            continue
        opened = False
        for item in value:
            yield (",\n    " if opened else "[\n    ") + encode(item).replace("\n", "\n    ")
            opened = True
        yield "\n  ]" if opened else "[]"
    yield "\n}"


def _write_json_export(board, role, out, *, with_files=False):
    """Write one board's JSON export to the binary file ``out`` as UTF-8, a card at a time (#3357).

    The same document as :func:`_json_export_document`, without holding it:
    what stays in memory is a chunk of cards (see :func:`_iter_export_rows`)
    and the pending text. Returns ``(card count, files)``. The caller has
    applied the export gate, and serves ``out`` only once this has returned,
    so an error on any card is still an error status and never a cut-off file.
    """
    card_index, export_files = {}, {}
    pending, held = [], 0
    for text in _json_export_text(
        _json_export_sections(board, role, card_index, export_files, with_files=with_files)
    ):
        pending.append(text)
        held += len(text)
        if held >= _JSON_EXPORT_WRITE_CHARS:
            out.write("".join(pending).encode("utf-8"))
            pending, held = [], 0
    out.write("".join(pending).encode("utf-8"))
    return len(card_index), export_files


def _json_export_sections(board, role, card_index, export_files, *, with_files=False):
    """Yield the JSON export's ``(key, value)`` pairs in document order (#3357).

    ``cards`` and ``deleted_card_history`` are iterators, and each must be read
    to its end before the next pair is taken: reading ``cards`` fills
    ``card_index`` (card pk to index) and ``export_files``, and the sections
    after it are built from those. Everything else is a plain JSON value.
    """
    (
        cards, custom_field_definitions, swimlane_field_definitions,
        _swimlane_values_by_name, _custom_values_by_name, _dimension_plans_by_name, _custom_values_changed_at_by_name,
        person_names,
    ) = _export_sources(board, role)
    # The definitions are already the ones this exporter may see.
    _swimlane_field_names = {d.pk: d.name for d in swimlane_field_definitions}

    def _swimlane_field_order_by_name(swimlane):
        """One lane's own field order as names, or ``None`` when it has none (#1456).

        Only fields the exporter may see: an admin-only field's name would
        otherwise reach a non-admin's file, which leaves out its definition.
        """
        if not board.per_swimlane_field_order:
            return None
        return [
            _swimlane_field_names[pk]
            for pk in swimlane.custom_field_order or () if pk in _swimlane_field_names
        ] or None

    # Prefetch columns and swimlanes onto the export-bound board in a
    # single trip so ``.all()`` reads from the prefetch cache instead
    # of issuing one ORDER BY query each (#994).  ``Meta.ordering``
    # on both models guarantees position order without an explicit
    # ``.order_by()`` (which would defeat the prefetch).  Done at the
    # call site because export calls ``get_board_for_user(pk, user)``
    # without ``with_archived_card_count=True``, so it does not get
    # that helper's /full/-scoped ``columns`` prefetch (#1351) and
    # still needs its own; other non-export consumers (cards list)
    # do not pay for prefetches they never read.
    from django.db.models import prefetch_related_objects
    from ..serializers import _swimlane_custom_field_prefetch
    prefetch_related_objects(
        [board],
        # Sub-columns and stage tracks (#1102, #1921) ride the column
        # prefetch so the per-column block below issues no query.
        Prefetch(
            "columns",
            queryset=Column.objects.prefetch_related(
                "sub_columns", "stage_tracks__field_definition", _entry_requirements_prefetch(),
            ),
        ),
        # The swimlane prefetch carries its row field values (#1140) so
        # the per-swimlane block below reads from cache rather than
        # issuing two queries per row.
        Prefetch(
            "swimlanes",
            queryset=Swimlane.objects.prefetch_related(
                _swimlane_custom_field_prefetch(), "track_exceptions__field_definition",
                "team_members__user",
            ),
        ),
    )
    columns = board.columns.all()
    swimlanes = board.swimlanes.all()
    # Stored team rows are not pruned when a person is demoted to viewer
    # or loses access (swimlane_team module), so export only the listed,
    # non-viewer members: a stale row would otherwise hand every exporter
    # a username the API shows only as an opaque id. One resolution for
    # the whole board, not one per lane (#2761).
    from ..utils import _get_assignable_member_ids
    _listed_team_user_ids = _get_assignable_member_ids(board, site_admin_ids=())
    # From the prefetch cache: no query.
    column_names_by_id = {col.pk: col.name for col in columns}
    labels = sorted(board.labels.all(), key=_label_order)
    # Names of this board's own rows only (#2856): a stored reference
    # to anything else exports as empty rather than leaking its name.
    field_names_by_id = {cf.pk: cf.name for cf in custom_field_definitions}
    label_names_by_id = {lbl.pk: lbl.name for lbl in labels}
    # Manual block history (#1149): JSON only, so the CSV branch does
    # not pay for queries it never reads. On the queryset, so it runs
    # per chunk like the other prefetches.
    # The JSON-only relations are parked on plain lists (``to_attr``, read
    # through _prefetched()): with a manager prefetch Django builds one
    # filtered QuerySet per card per relation just to hold the cached rows,
    # which was a large share of a big export's CPU (#3443). Same queries,
    # same rows: each nested lookup walks the parked list.
    cards = cards.select_related("external_ref").prefetch_related(
        f"{_export_attr('movements')}__from_swimlane",
        f"{_export_attr('movements')}__to_swimlane",
        Prefetch("comments", to_attr=_export_attr("comments")),
        f"{_export_attr('comments')}__author",
        Prefetch("checklist_items", to_attr=_export_attr("checklist_items")),
        f"{_export_attr('checklist_items')}__assignee",
        # assigned_by (#2594) joined into the same activity query.
        Prefetch(
            "activities", queryset=CardActivity.objects.select_related("actor", "assigned_by"),
            to_attr=_export_attr("activities"),
        ),
        Prefetch("blocks", to_attr=_export_attr("blocks")),
        f"{_export_attr('blocks')}__blocked_by", f"{_export_attr('blocks')}__unblocked_by",
        # Gate history (#1102), JSON only like blocks.
        Prefetch("gate_transitions", to_attr=_export_attr("gate_transitions")),
        f"{_export_attr('gate_transitions')}__actor",
        # References and files (#2897).
        f"{_export_attr('references')}__created_by",
        Prefetch("attachments", to_attr=_export_attr("attachments")),
        f"{_export_attr('attachments')}__uploaded_by",
    )

    # Uids of the cards emitted, so deleted_card_history below does
    # not also carry one deleted while the export ran.
    exported_uids = set()

    def card_entry(card):
        # Card pk -> its index in "cards": how ``relations`` (#1448) name a card.
        card_index[card.pk] = len(card_index)
        exported_uids.add(card.uid)
        # Read the prefetch cache + sorted() instead of issuing an ORDER BY
        # query per card for movements, comments, and checklist; through
        # _prefetched(), not .all(), so no queryset is cloned per read (#3443).
        movements = sorted(_prefetched(card, "movements"), key=lambda m: (m.moved_at, m.id))
        movement_index = {mv.pk: i for i, mv in enumerate(movements)}
        return {
            "title": card.title,
            "description": card.description,
            # Next action (#2893). Additive: schema_version stays 2,
            # and an importer that predates the key ignores it.
            "next_action": card.next_action,
            "column": card.column.name,
            "swimlane": card.swimlane.name,
            "priority": card.priority,
            "assignee": card.assignee.username if card.assignee else None,
            "labels": [lb.name for lb in sorted(_prefetched(card, "labels"), key=_label_order)],
            "due_date": card.due_date.isoformat() if card.due_date else None,
            "weight": card.weight,
            "position": card.position,
            "created_at": card.created_at.isoformat(),
            "created_by": card.created_by.username if card.created_by else None,
            "archived_at": card.archived_at.isoformat() if card.archived_at else None,
            # #371. Additive, so schema_version stays at 2. Restored on
            # JSON import against the "custom_fields" definitions below
            # (#1447), and by CSV import from its `Custom: ` columns (#1449).
            "custom_field_values": _custom_values_by_name(card),
            # #2651. Additive: when each value above last changed,
            # keyed the same way; restored on JSON import so a moved
            # board keeps its age in state.
            "custom_field_values_changed_at": _custom_values_changed_at_by_name(card),
            # #2704. Additive: each dimension's plan, restored on
            # JSON import with owners matched like assignees.
            "dimension_plans": _dimension_plans_by_name(card),
            # #352. Additive like custom_field_values above; unlike
            # them it *is* restored on import (validated through
            # ExternalRefSerializer). null when the card has no link.
            "external_ref": _external_ref_export(card),
            "comments": [
                {
                    "author": c.author.username if c.author else None,
                    "body": c.body,
                    "created_at": c.created_at.isoformat(),
                    # Additive (#1702); null unless the comment was imported.
                    "imported_from_username": c.imported_from_username,
                    # Additive (#3136); null unless the author edited it.
                    "edited_at": c.edited_at.isoformat() if c.edited_at else None,
                    # Additive (#2896): how the body renders.
                    "body_format": c.body_format,
                }
                for c in sorted(_prefetched(card, "comments"), key=lambda c: (c.created_at, c.pk))
            ],
            "checklist": [
                {
                    "text": item.text,
                    "is_checked": item.is_checked,
                    # Additive (#445); null when unset.
                    "assignee": item.assignee.username if item.assignee else None,
                    "due_date": item.due_date.isoformat() if item.due_date else None,
                }
                for item in sorted(_prefetched(card, "checklist_items"), key=lambda i: (i.position, i.pk))
            ],
            "movements": [
                _movement_export_entry(mv)
                for mv in movements
            ],
            "activities": [
                _activity_export_entry(act, person_names)
                for act in sorted(_prefetched(card, "activities"), key=lambda a: (a.created_at, a.pk))
            ],
            # Manual blocked state (#1149). Additive, like
            # custom_field_values: schema_version stays 2, and an
            # importer that predates these keys ignores them. The
            # current state rides on the card; `blocks` is the full
            # history, oldest first, restored with the history option.
            "blocked_at": card.blocked_at.isoformat() if card.blocked_at else None,
            "blocked_reason": card.blocked_reason,
            "blocked_until": card.blocked_until.isoformat() if card.blocked_until else None,
            "blocks": [
                _block_export_entry(blk)
                for blk in sorted(_prefetched(card, "blocks"), key=lambda b: (b.blocked_at, b.pk))
            ],
            # Gated stages (#1102). Additive: the card's sub-column
            # index and its gate history, oldest first, restored with
            # the history option.
            "gates_passed": card.gates_passed,
            "gate_transitions": [
                _gate_transition_export_entry(gt, movement_index)
                for gt in sorted(_prefetched(card, "gate_transitions"), key=lambda g: (g.created_at, g.pk))
            ],
            # References and file details (#2897). Additive: schema_version
            # stays 2. The files themselves ride only in an export with
            # files; a plain import shows them as "File not included".
            "references": [
                _reference_export_entry(ref)
                for ref in sorted(_prefetched(card, "references"), key=lambda r: (r.position, r.created_at, r.pk))
            ],
            "attachments": [
                _attachment_export_entry(att, with_files, export_files)
                for att in sorted(_prefetched(card, "attachments"), key=lambda a: (a.uploaded_at, a.pk))
            ],
        }

    yield from {
        "schema_version": 2,
        "name": board.name,
        "description": board.description,
        # #2439. Additive key; an import of an export without it uses the default.
        "lane_details_cap": board.lane_details_cap,
        # #2454. Additive keys; an import of an export without them keeps the defaults.
        "parent_name_singular": board.parent_name_singular,
        "parent_name_plural": board.parent_name_plural,
        "cards_can_have_children": board.cards_can_have_children,
        # #1923. Additive; an older importer ignores it.
        "allow_assignee_override": board.allow_assignee_override,
        # #2891. Additive; an older importer ignores it, and an import of
        # a file without it keeps every section on.
        # ``child_cards`` is the derived mirror of cards_can_have_children.
        "card_sections": board_card_sections(board),
        # #2894. Additive; an older importer ignores them, and an import
        # of a file without them enforces weight limits, as before.
        "enforce_weight_limits": board.enforce_weight_limits,
        "weight_limits_suspended": board.weight_limits_suspended,
        # #2761. Additive keys; an older file imports with the defaults.
        # The commitment column and rollup field are carried by name
        # (a file keys columns and fields by name; import mints ids).
        "time_zone": board.time_zone,
        "commitment_column": next(
            (col.name for col in columns if col.uid == board.commitment_column_uid), None,
        ) if board.commitment_column_uid else None,
        "swimlane_rollup_field": next(
            (cf.name for cf in custom_field_definitions if cf.pk == board.swimlane_rollup_field_id),
            None,
        ),
        # #1103. Additive, by name; the columns' "class_wip_limits" are its choices.
        "class_of_service_field": next(
            (cf.name for cf in custom_field_definitions if cf.pk == board.class_of_service_field_id),
            None,
        ),
        "default_preset": board.default_preset,
        # Manual health pin and settings only: no history, and the
        # author/time of the pin are not carried.
        "health_status": board.health_status,
        "health_status_note": board.health_status_note,
        "health_review_days": board.health_review_days,
        "health_auto_enabled": board.health_auto_enabled,
        "health_off_track_cards": board.health_off_track_cards,
        # #2913 / #2973. Additive; an older importer ignores them, and
        # an import of a file without them gets the model defaults.
        "staleness_threshold_days": board.staleness_threshold_days,
        "stale_warning_pct": board.stale_warning_pct,
        # #2973. Additive; ``export_min_role`` is deliberately not carried.
        "allowed_priorities": list(board.allowed_priorities or []),
        "enforce_wip_limits": board.enforce_wip_limits,
        "enforce_wip_hard": board.enforce_wip_hard,
        "card_density": board.card_density,
        "show_wip_at_limit": board.show_wip_at_limit,
        "show_row_chip_field_names": board.show_row_chip_field_names,
        # #3174. Additive; an older importer ignores it.
        "always_show_column_rules": board.always_show_column_rules,
        # #1456. Additive; an older importer ignores it.
        "per_swimlane_field_order": board.per_swimlane_field_order,
        "columns": [
            {
                "name": col.name,
                "position": col.position,
                "color": col.color,
                "wip_limit": col.wip_limit,
                "weight_limit": col.weight_limit,
                "allow_card_creation": col.allow_card_creation,
                "is_done": col.is_done,
                "policy": col.policy,
                # Gated stage (#1102) and its tracks (#1921), by name.
                # Additive keys; an older importer ignores them.
                "sub_columns": [sc.name for sc in col.sub_columns.all()],
                "tracks": [st.field_definition.name for st in col.stage_tracks.all()],
                # Entry requirements (#1923), by field or field set
                # name like tracks. ``operand`` is a decimal string,
                # as in the API. Additive.
                "entry_enforcement": col.entry_enforcement,
                "entry_requirements": [
                    {
                        "field": r.field_definition.name if r.field_definition_id else None,
                        "field_set": r.field_set.name if r.field_set_id else None,
                        "operator": r.operator,
                        "operand": format_operand(r.operand),
                    }
                    for r in col.entry_requirements.all()
                ],
                # Per-column staleness (#2913). Additive.
                "staleness_threshold_days": col.staleness_threshold_days,
                "never_stale": col.never_stale,
                # What time in the last sub-column counts as (#3493). Additive.
                "last_sub_column_is_work": col.last_sub_column_is_work,
                # Limits per class of service (#1103), {name: limit}: only the
                # ones that apply, without the field id. Additive.
                "class_wip_limits": active_class_limits(board, col) or None,
            }
            for col in columns
        ],
        "swimlanes": [
            {
                "name": sw.name,
                "position": sw.position,
                "color": sw.color,
                # Only admins may see swimlane PII (contact_email, notes)
                # — consistent with SwimlaneAdminSerializer vs SwimlaneSerializer.
                **(
                    {"contact_email": sw.contact_email, "notes": sw.notes}
                    if role in (BoardMembershipModel.Role.ADMIN, SITE_ADMIN)
                    else {}
                ),
                # Row field values (#1140), keyed by name and already
                # filtered to what this exporter's role may see.
                "custom_field_values": _swimlane_values_by_name(sw),
                # Row limits (#1150). Additive keys in schema_version
                # 2, like custom_field_values: an older importer
                # ignores them. Counted columns by name, since a file
                # keys columns by name and an import mints new ids.
                "wip_limit": sw.wip_limit,
                "weight_limit": sw.weight_limit,
                "limit_enforcement": sw.limit_enforcement,
                "limit_columns": (
                    [column_names_by_id[pk] for pk in sw.limit_column_ids if pk in column_names_by_id]
                    or None
                ) if sw.limit_column_ids is not None else None,
                # Lane health status (#2243), the manual pin; an
                # additive key, last so existing key order holds.
                "health_status": sw.health_status,
                # Default team (#2761), usernames in team order. The
                # public swimlane serializer shows the team to every
                # board role, so no role gate; usernames of exported
                # assignees are already in the file.
                "default_team": [
                    m.user.username for m in sw.team_members.all()
                    if m.user_id in _listed_team_user_ids and m.user.is_active
                ],
                # Dimensions not applicable in this lane (#1921), by name.
                "not_applicable_tracks": sorted(
                    exc.field_definition.name for exc in sw.track_exceptions.all()
                ),
                # The lane's own field order (#1456), by field name.
                "custom_field_order": _swimlane_field_order_by_name(sw),
            }
            for sw in swimlanes
        ],
        "labels": [
            {"name": lb.name, "color": lb.color}
            for lb in labels
        ],
        # The custom field schema (#371), so a consumer can type the
        # values above rather than guessing from their text form.
        "custom_fields": [
            {
                "name": cf.name,
                "field_type": cf.field_type,
                "choices": cf.choices_json,
                "position": cf.position,
                "show_on_card": cf.show_on_card,
                "is_required": cf.is_required,
                "help_text": cf.help_text,
                # Display-only number formatting (#1391). Additive
                # keys; the values in "cards" stay the raw number
                # string, so a consumer applies these or ignores them.
                "number_prefix": cf.number_prefix,
                "number_suffix": cf.number_suffix,
                "number_decimals": cf.number_decimals,
                "number_style": cf.number_style,
                # Per-choice display colors (#1391): additive
                # {choice: palette_key} map; "choices" stays the
                # plain string list and values are unchanged.
                "choice_colors": cf.choice_colors,
                # Threshold marking (#1122): additive display-only
                # config; the values in "cards" are unchanged. An
                # older server ignores these keys on import.
                "threshold_direction": cf.threshold_direction,
                "threshold_warn": cf.threshold_warn,
                "threshold_alert": cf.threshold_alert,
                "threshold_warn_days": cf.threshold_warn_days,
                "threshold_alert_days": cf.threshold_alert_days,
                # Band and fixed-date thresholds (#2219): additive too, but a
                # 1.3 beta refuses a file whose field uses one of them.
                **_exported_thresholds(cf),
                # Dimension fields (#1921): additive; restored on import.
                "is_dimension": cf.is_dimension,
                "choice_resolutions": cf.choice_resolutions,
            }
            for cf in custom_field_definitions
        ],
        # The swimlane (row) field schema (#1140), so a consumer can
        # type the per-swimlane values above. Additive alongside
        # "custom_fields" rather than merged into it: the two are
        # separate per-board sets attached to different objects, and
        # merging them would make a round-trip ambiguous about which
        # set a definition belongs to. schema_version is unchanged —
        # this is a new key, and no existing key moved or changed
        # meaning.
        "swimlane_custom_fields": [
            {
                "name": sf.name,
                "field_type": sf.field_type,
                "choices": sf.choices_json,
                "position": sf.position,
                "show_on_row": sf.show_on_row,
                "is_admin_only": sf.is_admin_only,
                "is_required": sf.is_required,
                "help_text": sf.help_text,
                # Display-only number formatting (#1391); see above.
                "number_prefix": sf.number_prefix,
                "number_suffix": sf.number_suffix,
                "number_decimals": sf.number_decimals,
                "number_style": sf.number_style,
                # Per-choice display colors (#1391); see above.
                "choice_colors": sf.choice_colors,
                # #2439; null on a board whose tiers were never set.
                "band_visibility": sf.band_visibility,
                # Threshold marking (#2217); see "custom_fields" above.
                # An admin-only field is absent from a non-admin's
                # file, so its thresholds are too.
                "threshold_direction": sf.threshold_direction,
                "threshold_warn": sf.threshold_warn,
                "threshold_alert": sf.threshold_alert,
                "threshold_warn_days": sf.threshold_warn_days,
                "threshold_alert_days": sf.threshold_alert_days,
                # Band and fixed-date thresholds (#2219): additive too, but a
                # 1.3 beta refuses a file whose field uses one of them.
                **_exported_thresholds(sf),
            }
            for sf in swimlane_field_definitions
        ],
        # Field sets (#2570), re-keyed by name like stage tracks:
        # members by custom field name, lanes by swimlane name.
        # Additive; schema_version stays 2.
        "field_sets": [
            {
                "name": fs.name,
                "description": fs.description,
                "position": fs.position,
                "default_size": fs.default_size,
                "scope": fs.scope,
                "fields": [
                    f.name for f in sorted(fs.fields.all(), key=lambda f: (f.position, f.id))
                ],
                "swimlanes": sorted(sw.name for sw in fs.swimlanes.all()),
            }
            for fs in board.custom_field_sets.prefetch_related("fields", "swimlanes").order_by("position", "id")
        ],
        # Computed value definitions (#2856), band order. Additive; the
        # field, label and columns are carried by name, like every other
        # cross-reference, since an import mints new ids.
        "computed_values": [
            {
                "label": cv.label,
                "aggregate": cv.aggregate,
                "field": field_names_by_id.get(cv.field_id),
                "card_scope": cv.card_scope,
                "scope_label": label_names_by_id.get(cv.scope_label_id),
                # A non-list can only come from a direct database
                # write; export it as none, as ``evaluate`` reads it.
                "scope_columns": [
                    column_names_by_id[pk]
                    for pk in (cv.scope_column_ids if isinstance(cv.scope_column_ids, list) else ())
                    if pk in column_names_by_id
                ],
                "filter_mode": cv.filter_mode,
                "placement": cv.placement,
                # #2664: what the values are grouped by, the group
                # field by name. Older importers ignore both keys.
                "group_by": cv.group_by,
                "group_field": field_names_by_id.get(cv.group_field_id),
                # #3224: whether the value shows on a public share link.
                "show_on_share_link": cv.show_on_share_link,
            }
            for cv in board.computed_value_definitions.order_by("position", "id")
        ],
    }.items()
    # Lazy: one card is built, written and dropped before the next (#3357).
    yield "cards", map(card_entry, _iter_export_cards(cards))
    # Retained history of hard-deleted cards (#1796), after "cards"
    # so every existing key keeps its place. Additive: schema_version
    # stays 2, and an importer that predates the key ignores it.
    yield "deleted_card_history", _deleted_card_history_export(board, exported_uids, person_names)
    # Card relations (#1448), last so every existing key keeps its
    # place. Additive: schema_version stays 2.
    yield "relations", _relations_export(board, card_index)
    # Board members by username and role (#1441), last so every
    # existing key keeps its place. Additive: schema_version stays
    # 2. Restored only with the opt-in ``import_members``.
    yield "members", _members_export(board)


class BoardImportExportMixin:
    """Mixin providing import and export @action methods for BoardViewSet."""

    def dispatch(self, request, *args, **kwargs):
        # The view and its request refer to each other, and the view to its
        # response: without this link a streamed export's temporary file is
        # closed promptly however the request ends (#3357).
        response = super().dispatch(request, *args, **kwargs)
        if isinstance(response, _SpooledFileResponse):
            del self.response
        return response

    def finalize_response(self, request, response, *args, **kwargs):
        # Runs after handle_exception, so it also sees the bodies DRF builds
        # for raised exceptions. Scoped to the two import actions: the error
        # ``code`` is their contract (#1903), not every board endpoint's.
        if getattr(self, "action", None) in _IMPORT_ACTIONS:
            _with_import_error_code(response)
        return super().finalize_response(request, response, *args, **kwargs)

    @extend_schema(
        summary="Import a board from a Visiban JSON or CSV export",
        request={"multipart/form-data": {"type": "object", "properties": {
            "file": {"type": "string", "format": "binary",
                     "description": "A .json or .csv Visiban export, or a .zip export with files (1.3+). The format is chosen from the "
                                    "file extension, falling back to the upload's content type."},
            "name": {"type": "string", "description": (
                "Board name, used exactly as given. When omitted, the board is named "
                "'Imported: <name>' — the name in a JSON file, or the CSV filename without "
                "its extension — with ' - 1', ' - 2', ... appended if that name is taken."
            )},
            "group_id": {"type": "integer", "description": "Place the imported board into this group."},
            "options": {"type": "string", "description": (
                "JSON object choosing what to import. Keys (all optional booleans, default true): "
                "labels, cards, comments, checklist, history. comments, checklist and history "
                "require cards. Date shift (JSON only, all optional): a file with a top-level "
                "date_anchor (the shipped samples) is shifted by default, with no option needed; "
                "shift_dates_from (YYYY-MM-DD) names the source day instead and always wins; "
                "shift_dates (boolean, default true) set to false imports the dates as written; "
                "shift_dates_to (YYYY-MM-DD, default today in UTC) is the day the board is dated "
                "around. Every date moves by the days from the source day to that day, so the "
                "shift can be backward. import_members (JSON only, boolean, default false) adds "
                "the file's members, matched by username among users the importer can see, "
                "roles capped at member. A CSV import accepts only labels, cards and "
                "infer_field_types."
            )},
        }, "required": ["file"]}},
        responses={
            201: OpenApiResponse(
                BoardImportResponseSerializer,
                description=(
                    "The new board: its fields at the top level and under `board`, plus the "
                    "import summary under both `import_summary` and `summary` (#1903)."
                ),
            ),
            **{code: ImportErrorSerializer for code in (400, 401, 403, 404, 429)},
        },
    )
    @action(detail=False, methods=["post"], url_path="import", parser_classes=[LimitedMultiPartParser],
            throttle_classes=[BoardImportThrottle])
    def import_board(self, request):
        """Import a board from a Visiban JSON or CSV export file."""
        file = request.FILES.get("file")
        if not file:
            return Response({"detail": "No file provided.", "code": ImportErrorCode.NO_FILE}, status=status.HTTP_400_BAD_REQUEST)

        filename = file.name.lower() if file.name else ""
        content_type = file.content_type or ""
        if filename.endswith(".zip") or "zip" in content_type:
            # Export with files (#2897): its own size limit, checked first.
            options, error = _parse_import_options(request.data.get("options"), ImportOptionsSerializer)
            if error:
                return Response({"detail": error, "code": ImportErrorCode.INVALID_OPTIONS}, status=status.HTTP_400_BAD_REQUEST)
            return self._import_archive(request, file, options)

        # The larger of MAX_UPLOAD_SIZE and VISIBAN_IMPORT_MAX_SIZE (#3166); the same
        # value /auth/site-config/ gives the import dialog for its pre-check.
        max_size = native_import_max_bytes()
        if file.size > max_size:
            return Response(
                {"detail": f"File too large. Maximum size is {_format_import_limit(max_size)}.", "code": ImportErrorCode.FILE_TOO_LARGE},
                status=status.HTTP_400_BAD_REQUEST,
            )

        filename = file.name.lower() if file.name else ""
        content_type = file.content_type or ""

        if filename.endswith(".json") or "json" in content_type:
            importer, options_serializer = self._import_json, ImportOptionsSerializer
        elif filename.endswith(".csv") or "csv" in content_type:
            importer, options_serializer = self._import_csv, CSVImportOptionsSerializer
        else:
            return Response(
                {"detail": "Unsupported file format. Upload a .json, .csv or .zip file.", "code": ImportErrorCode.UNSUPPORTED_FORMAT},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Validated before the file is read so a bad ``options`` field fails
        # fast and never reaches the transaction (#119).
        options, error = _parse_import_options(request.data.get("options"), options_serializer)
        if error:
            return Response({"detail": error, "code": ImportErrorCode.INVALID_OPTIONS}, status=status.HTTP_400_BAD_REQUEST)
        try:
            with _archive.document_import_slot(request.user.pk):
                return importer(request, file, options)
        except _archive.ArchiveRefusal as refusal:
            return _import_refusal_response(refusal)

    def _import_archive(self, request, file, options):
        """Import a board export with files, a ``.zip`` archive (#2897).

        The archive is validated in full (``board_archive.ImportArchive``)
        before the JSON importer runs, and the importer validates the board
        and every file before it writes one. Written files are removed here,
        in ``finally``, unless the import committed: their paths are recorded
        before each write, so no sweeper is needed.
        """
        archive = _archive.ImportArchive(file)
        committed = False
        try:
            with _archive.archive_import_slot():
                archive.validate()
                from django.core.files.base import ContentFile
                response = self._import_json(
                    request, ContentFile(archive.board_json, name="board.json"), options, archive=archive,
                )
                committed = response.status_code == status.HTTP_201_CREATED
                return response
        except _archive.ArchiveRefusal as refusal:
            return _import_refusal_response(refusal)
        finally:
            if not committed:
                archive.remove_written()
            archive.close()

    def _resolve_import_group(self, request):
        """Return the Group instance if group_id is provided, else None."""
        group_id = request.data.get("group_id")
        if not group_id:
            return None
        from groups.views import resolve_group_for_board_placement

        return resolve_group_for_board_placement(request.user, group_id)

    @staticmethod
    def _lock_import_group(group, user):
        """Take the target group ``FOR KEY SHARE`` before the board insert; 404 if it is gone.

        Call inside the import's ``transaction.atomic()``, before
        ``Board.objects.create``. The same group -> board order as every other
        board placement (``groups.services.lock_group_for_board_placement``,
        #1638): an import into a group deleted after ``_resolve_import_group``
        answers 404, the answer for an unknown group, instead of failing the
        new board's deferred group foreign key at COMMIT (#1719). A delete
        that arrives during the import waits for it and then detaches the
        board. ``user`` is then judged against the group-admin rule again on a
        re-read of the group (the rule ``_resolve_import_group`` applied).
        """
        if group is None:
            return
        from django.http import Http404
        from groups.services import lock_group_for_board_placement

        if not lock_group_for_board_placement(group.pk):
            raise Http404
        # Resolved before this transaction; judge the caller against the
        # group re-read inside it, so a change committed since is seen (a
        # fresh read, not a wait: see security-invariants Rule 6).
        from groups.views import require_group_admin_reread

        require_group_admin_reread(user, group)

    def _import_json(self, request, file, options, archive=None):
        """Create a new board from a Visiban JSON export file.

        Expected top-level shape::

            {
              "name": str,
              "description": str (optional),
              "columns": [{"name": str, "position": int, "color": str, ...}],
              "swimlanes": [{"name": str, ...}],
              "labels": [{"name": str, "color": str}],
              "cards": [{"title": str, "column": str, "swimlane": str, ...}]
            }

        Columns and swimlanes are referenced by name from cards. The entire
        board is created inside a single atomic transaction so a validation
        failure mid-way leaves no partial state.
        """
        data, error = _load_json_upload(file)
        if error is not None:
            return error
        plan = _plan_json_import(data, options, request.user)
        if isinstance(plan, Response):
            return plan

        explicit_name = request.data.get("name")
        if explicit_name and (problem := _text_error(explicit_name, _field_max_length(Board, "name"))):
            return Response({"detail": f"'name' {problem}", "code": ImportErrorCode.INVALID_NAME}, status=status.HTTP_400_BAD_REQUEST)

        group = self._resolve_import_group(request)
        # An explicit ``name`` is used exactly as given; only the default is
        # prefixed and de-duplicated (#1446).
        board_name = explicit_name or _imported_board_name(data["name"], request.user, group)
        _plan_json_files(plan, archive)

        with _json_import_write_guard(), transaction.atomic():
            self._lock_import_group(group, request.user)
            result = _write_json_board(plan, request.user, name=board_name, group=group, archive=archive)
            board_data = _finish_json_board(result, plan, request)
        import_summary = _json_import_summary(result, plan, archive=archive)
        return Response(_import_envelope(board_data, import_summary), status=status.HTTP_201_CREATED)

    @extend_schema(
        summary="Import a Trello board export (preview or confirm)",
        parameters=[
            OpenApiParameter("dry_run", bool, description="Return a preview of the mapping; creates nothing."),
            OpenApiParameter("confirm", bool, description="Create the board. Exactly one of dry_run/confirm is required."),
        ],
        request={"multipart/form-data": {"type": "object", "properties": {
            "file": {"type": "string", "format": "binary"},
            "name": {"type": "string", "description": "Board name; defaults to the Trello board name."},
            "group_id": {"type": "integer"},
            "mapping": {"type": "string", "description": "JSON object of mapping options."},
            "file_sha256": {"type": "string", "description": "Optional guard: must match the previewed file."},
        }, "required": ["file"]}},
        responses={200: OpenApiResponse(TrelloImportPreviewSerializer, description="Returned for ?dry_run=true."),
                   201: OpenApiResponse(TrelloImportConfirmSerializer, description="Returned for ?confirm=true."),
                   **{code: ImportErrorSerializer for code in (400, 401, 403, 404, 413, 429)}},
    )
    @action(detail=False, methods=["post"], url_path="import/trello", parser_classes=[LimitedMultiPartParser],
            throttle_classes=[TrelloImportThrottle])
    @_holds_import_slot
    def import_trello(self, request):
        """Import a Trello JSON export into a new board (#456).

        Stateless two-step flow: ``?dry_run=true`` returns the preview, and
        ``?confirm=true`` re-uploads the same file plus the chosen ``mapping``
        and creates the board. Both modes run the same parse/plan code, so the
        preview is exactly what confirm will do. Synchronous by design until a
        task queue exists; the size cap, count caps, and throttle bound it.
        """
        dry_run = _query_flag(request, "dry_run")
        confirm = _query_flag(request, "confirm")
        if dry_run == confirm:
            return Response(
                {"detail": "Specify exactly one of ?dry_run=true or ?confirm=true.", "code": ImportErrorCode.INVALID_MODE},
                status=status.HTTP_400_BAD_REQUEST,
            )

        file = request.FILES.get("file")
        if not file:
            return Response({"detail": "No file provided.", "code": ImportErrorCode.NO_FILE}, status=status.HTTP_400_BAD_REQUEST)

        max_size = django_settings.VISIBAN_IMPORT_MAX_SIZE
        too_large = Response(
            {"detail": f"File too large. The maximum size for a Trello import is {max_size // (1024 * 1024)} MB.", "code": ImportErrorCode.FILE_TOO_LARGE},
            status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        )
        if file.size is not None and file.size > max_size:
            return too_large
        # Bounded read — never trust the reported size alone.
        raw = file.read(max_size + 1)
        if len(raw) > max_size:
            return too_large

        # Group authorization runs in BOTH modes so a preview cannot be used
        # to probe a group the caller could not import into.
        group = self._resolve_import_group(request)

        file_sha256 = hashlib.sha256(raw).hexdigest()
        expected_sha = request.data.get("file_sha256")
        if confirm and expected_sha and (not isinstance(expected_sha, str) or expected_sha != file_sha256):
            return Response(
                {"detail": "The uploaded file does not match the file that was previewed. Preview it again.", "code": ImportErrorCode.FILE_MISMATCH},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            export = _trello.parse_trello_export(raw)
            # Release the upload bytes before planning; the parsed export is
            # all that is needed from here and this request can be large.
            del raw
            options = _trello.parse_options(request.data.get("mapping"), export)
            matched = _trello.match_members(export, request.user, group)
            plan = _trello.build_plan(export, options, matched)
        except _trello.TrelloImportError as exc:
            return Response({"detail": exc.detail, "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)

        preview = {**plan.preview, "file_sha256": file_sha256}
        if dry_run:
            return Response(preview, status=status.HTTP_200_OK)

        raw_name = request.data.get("name")
        if raw_name is not None and not isinstance(raw_name, str):
            return Response({"detail": "'name' must be a string.", "code": ImportErrorCode.INVALID_NAME}, status=status.HTTP_400_BAD_REQUEST)
        board_name = (raw_name or "").replace("\x00", "").strip() or None
        try:
            with transaction.atomic():
                self._lock_import_group(group, request.user)
                board = _trello.execute_plan(plan, request.user, group=group, board_name=board_name)
                board_data = self._broadcast_imported_board(request, board)
        except _trello.TrelloImportError as exc:
            return Response({"detail": exc.detail, "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)

        summary = {k: preview[k] for k in ("counts", "result", "warnings", "unmappable")}
        return Response(_import_envelope(board_data, summary), status=status.HTTP_201_CREATED)

    def _broadcast_imported_board(self, request, board):
        """Serialize the new board and schedule its ``board.created`` broadcast.

        Must run inside the import's atomic block: the event row is persisted
        in the same transaction (#1114) and the broadcast is deferred with
        ``on_commit`` so a rollback cannot announce a board that never
        existed (#815).
        """
        from django.db.models import Exists, OuterRef
        # Correlated-subquery counts (annotate_board_counts), not Count() over
        # two joined relations: joining members and cards multiplies them
        # inside the import transaction (#1723, #1765).
        board = annotate_board_counts(Board.objects.select_related("owner", "group")).annotate(
            _is_starred=Exists(BoardFavorite.objects.filter(board=OuterRef("pk"), user=request.user)),
        ).get(pk=board.pk)
        board_data = BoardSerializer(board, context={"request": request}).data
        board_id, group_id = board.pk, board.group_id
        event_id = _broadcast.persist_board_event(
            board_id, _broadcast.EVT_BOARD_CREATED, board_data, actor_id=request.user.id,
        )

        def _broadcast_created(
            bid=board_id, bd=board_data, gid=group_id, eid=event_id, aid=request.user.id,
        ):
            _broadcast.broadcast_board_event(
                bid, _broadcast.EVT_BOARD_CREATED, bd, event_id=eid, actor_id=aid,
            )
            if gid is not None:
                from groups.broadcast import broadcast_group_event
                broadcast_group_event(gid, _broadcast.EVT_BOARD_CREATED, bd, actor_id=aid)
        transaction.on_commit(_broadcast_created)
        return board_data

    def _import_csv(self, request, file, options):
        """Create a new board from a CSV file with one card per row.

        Required headers: Title, Column, Swimlane.
        Optional headers: Description, Priority, Weight, Labels (comma-separated),
                          Assignee (username), Due Date (YYYY-MM-DD),
                          Archived (true/yes/1 imports the card archived;
                          false/no/0 or blank imports it live, and so does
                          anything else, with a warning).
                          An Assignee that matches no user on this instance, or a
                          blank cell, imports the card unassigned.

        Columns, swimlanes, and labels are auto-created from the values seen in
        the file. Their order matches their first appearance in the CSV so that
        column/swimlane ordering reflects the original export. All objects are
        created inside a single atomic transaction.

        ``Custom: <name>`` and ``Swimlane Custom: <name>`` columns (written by
        the CSV export) restore card and swimlane custom field values (#1449).
        A CSV carries no field type, so each becomes a ``text`` definition and
        each cell is stored exactly as written; JSON is the lossless format for
        field types and choices. With the opt-in ``infer_field_types`` option
        (#1527) a column whose non-empty cells all have one type's canonical
        shape becomes a ``number``, ``checkbox`` or ``date`` field instead,
        listed in ``import_summary.inferred_field_types``.
        """
        # Normalize headers to canonical casing so that exports from external tools
        # (which commonly use lowercase or snake_case) import cleanly.  Unknown
        # headers are preserved as-is and simply ignored during card creation.
        _HEADER_MAP = {
            "title": "Title",
            "archived": "Archived",
            "column": "Column",
            "swimlane": "Swimlane",
            "description": "Description",
            "priority": "Priority",
            "weight": "Weight",
            "labels": "Labels",
            "assignee": "Assignee",
            "duedate": "Due Date",
            "due_date": "Due Date",
            "due date": "Due Date",  # defensive: handles pre-normalized header with space and lowercase
        }
        try:
            raw = file.read().decode("utf-8")
            reader = csv.DictReader(io.StringIO(raw))
            # Reads only the header line: the header may have at most
            # _IMPORT_MAX_CSV_COLUMNS columns (a board's own export has at
            # most 77); a wider file is refused before any row is read.
            width = len(reader.fieldnames or ())
            if width > _IMPORT_MAX_CSV_COLUMNS:
                return Response(
                    {"detail": f"CSV header has {width} columns, which exceeds the limit of {_IMPORT_MAX_CSV_COLUMNS}.",
                     "code": ImportErrorCode.LIMIT_EXCEEDED},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # Header names are normalized once, so every row shares the same
            # strings as its keys.
            names = {k: _HEADER_MAP.get(k.strip().lower(), k.strip()) for k in (reader.fieldnames or ())}
            # At most one row past the card cap, so an oversized file is refused
            # without reading the rest of it. Each row is normalized as it is
            # read, so the raw and normalized rows are never both held.
            rows = [
                {names[k]: v for k, v in row.items() if k is not None}
                for row in itertools.islice(reader, _IMPORT_MAX_CARDS + 1)
            ]
        except (UnicodeDecodeError, csv.Error) as exc:
            return Response({"detail": f"Invalid CSV: {exc}", "code": ImportErrorCode.INVALID_FILE}, status=status.HTTP_400_BAD_REQUEST)

        if not rows:
            return Response({"detail": "CSV file is empty.", "code": ImportErrorCode.INVALID_FILE}, status=status.HTTP_400_BAD_REQUEST)

        # Rebuild fieldnames from the normalized first row so header validation works.
        # Filter None entries — DictReader produces None keys for trailing commas in headers.
        # ``rows`` is non-empty, so DictReader has read a header line and
        # ``fieldnames`` is a list.
        reader.fieldnames = [
            _HEADER_MAP.get(f.strip().lower(), f.strip()) for f in reader.fieldnames if f is not None
        ]

        # Enforce row (card) ceiling early — before scanning for columns/swimlanes —
        # so that oversized imports are rejected without building intermediate data
        # structures.  Column and swimlane counts are validated after the first
        # pass collects unique names. Rows past the first one over the cap are
        # never read, so the message does not count them.
        if len(rows) > _IMPORT_MAX_CARDS:
            return Response(
                {"detail": f"Import contains more than {_IMPORT_MAX_CARDS} rows, which exceeds the card limit of {_IMPORT_MAX_CARDS}.",
                 "code": ImportErrorCode.LIMIT_EXCEEDED},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Validate required headers
        required_headers = {"Title", "Column", "Swimlane"}
        # An input with no header line yields no rows and was rejected as empty
        # above, so ``reader.fieldnames`` is set here.
        headers = set(reader.fieldnames)
        missing = required_headers - headers
        if missing:
            return Response(
                {"detail": f"CSV is missing required headers: {', '.join(sorted(missing))}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Assignee names feed one resolver query, bounded like the JSON path's
        # names. A name longer than any username cannot match, so it is left
        # out of the query and its card imports unassigned, as before.
        username_len = _field_max_length(get_user_model(), "username")
        csv_assignees = {
            name.lower()
            for name in (_cell(row, "Assignee") for row in rows)
            if name and len(name) <= username_len
        }
        if len(csv_assignees) > _IMPORT_MAX_USERNAMES:
            return Response(
                {"detail": f"Import references more than {_IMPORT_MAX_USERNAMES} distinct usernames.",
                 "code": ImportErrorCode.LIMIT_EXCEEDED},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Custom field columns (#1449). Validated before the transaction, like
        # the JSON path's definitions, with the same per-board rules. A CSV has
        # no type, so every derived definition is a ``text`` field unless the
        # client opted in to ``infer_field_types`` (#1527), which types a
        # column only when every non-empty cell already has that type's
        # canonical shape, and reports each inference back.
        card_cols, lane_cols, _err, csv_warnings = _csv_custom_columns(
            reader.fieldnames
        )
        if _err:
            return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
        lane_values, lane_warnings = _swimlane_values_from_rows(rows, lane_cols)
        infer_types = options.get("infer_field_types") is True
        inferred_field_types = []

        def _column_type(header, cells):
            if not infer_types:
                return "text"
            field_type = _infer_csv_field_type(cells)
            if field_type != "text":
                inferred_field_types.append({"column": header, "field_type": field_type})
            return field_type

        card_types = [
            _column_type(h, (_cell(row, h) for row in rows)) for h, _ in card_cols
        ]
        # A swimlane value is repeated on every card row of its lane (#1140),
        # so the evidence is one value per lane, not one per row: a single
        # number copied onto ten rows is still one observation.
        lane_types = [
            _column_type(h, (by_field.get(n, "") for by_field in lane_values.values()))
            for h, n in lane_cols
        ]
        card_field_defs, _err = _validate_import_field_definitions(
            [
                {"name": n, "field_type": t}
                for (_, n), t in zip(card_cols, card_types)
            ],
            CustomFieldDefinitionSerializer,
            CustomFieldDefinition,
            "show_on_card",  # pragma: no mutate -- CSV-derived definitions never set show_on_card, so the pinned count is 0 whatever the attribute is called
            "Custom columns",
        )
        if _err:
            return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
        lane_field_defs, _err = _validate_import_field_definitions(
            [
                {"name": n, "field_type": t}
                for (_, n), t in zip(lane_cols, lane_types)
            ],
            SwimlaneCustomFieldDefinitionSerializer,
            SwimlaneCustomFieldDefinition,
            "show_on_row",  # pragma: no mutate -- CSV-derived definitions never set show_on_row, so the pinned count is 0 whatever the attribute is called
            "Swimlane Custom columns",
        )
        if _err:
            return Response({"detail": _err}, status=status.HTTP_400_BAD_REQUEST)
        csv_warnings.extend(lane_warnings)

        # Validate each row has required fields and a parseable Due Date when present.
        # The date check mirrors the JSON path's pre-transaction due_date guard: a
        # malformed value would reach DateField inside bulk_create and produce an
        # unhandled DB type error instead of a clean 400.
        from django.utils.dateparse import parse_date as _parse_date_csv
        for i, row in enumerate(rows):
            for field in ("Title", "Column", "Swimlane"):
                if not _cell(row, field):
                    return Response(
                        {"detail": f"Row {i + 2} is missing required field: {field}"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            # Cell values must fit the model columns before any write (#1512):
            # PostgreSQL rejects NUL bytes and over-length / out-of-range values
            # with a DataError, which would surface as a 500. Only cells the
            # chosen options actually write are checked, so a file the importer
            # used to accept (an ignored column, a skipped card or label) still
            # imports. Column and Swimlane names are always written; the rest
            # follow ``cards`` / ``labels``. The echoed value is truncated.
            # ``Custom:`` cells keep their own NUL handling (#1449).
            _checked = [
                ("Column", _field_max_length(Column, "name")),
                ("Swimlane", _field_max_length(Swimlane, "name")),
            ]
            if options["cards"]:
                _checked += [
                    ("Title", _field_max_length(Card, "title")),
                    ("Description", None),
                    ("Assignee", None),
                ]
            for _field, _max in _checked:
                _text = _cell(row, _field)
                if "\x00" in _text:
                    return Response(
                        {"detail": f"Row {i + 2}: {_field} contains a NUL byte."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if _max is not None and len(_text) > _max:
                    return Response(
                        {"detail": f"Row {i + 2}: {_field} exceeds {_max} characters: {_bounded_text(_text)!r}"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            if options["labels"]:
                _label_text = _cell(row, "Labels")
                if "\x00" in _label_text:
                    return Response(
                        {"detail": f"Row {i + 2}: Labels contains a NUL byte."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                _label_max = _field_max_length(Label, "name")
                for _lbl in _label_text.split(","):
                    _lbl = _lbl.strip()
                    if len(_lbl) > _label_max:
                        return Response(
                            {"detail": f"Row {i + 2}: Labels entry exceeds {_label_max} characters: {_bounded_text(_lbl)!r}"},
                            status=status.HTTP_400_BAD_REQUEST,
                        )
            # A non-numeric Weight is never stored (it falls back to 1), so only
            # a parseable integer can overflow the column.
            _weight = _cell(row, "Weight") if options["cards"] else ""
            if _weight:
                try:
                    _weight_int = int(_weight)
                except (ValueError, TypeError):
                    _weight_int = 1
                if not _IMPORT_INT_MIN <= _weight_int <= _IMPORT_INT_MAX:
                    return Response(
                        {"detail": f"Row {i + 2}: Weight out of range: {_bounded_text(_weight)!r}"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            _due = _cell(row, "Due Date")
            try:
                _due_ok = not _due or _parse_date_csv(_due) is not None
            except ValueError:  # well-formed but impossible, e.g. 2020-02-30
                _due_ok = False
            if not _due_ok:
                return Response(
                    {"detail": f"Row {i + 2}: invalid Due Date: {_bounded_text(_due)!r}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        # Count unique columns and swimlanes from the CSV rows so we can enforce
        # the same per-import ceilings as the JSON import path.
        unique_columns = {_cell(row, "Column") for row in rows if _cell(row, "Column")}
        unique_swimlanes = {_cell(row, "Swimlane") for row in rows if _cell(row, "Swimlane")}
        if len(unique_columns) > _IMPORT_MAX_COLUMNS:
            return Response(
                {"detail": f"Import contains {len(unique_columns)} columns, which exceeds the limit of {_IMPORT_MAX_COLUMNS}.", "code": ImportErrorCode.LIMIT_EXCEEDED},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if len(unique_swimlanes) > _IMPORT_MAX_SWIMLANES:
            return Response(
                {"detail": f"Import contains {len(unique_swimlanes)} swimlanes, which exceeds the limit of {_IMPORT_MAX_SWIMLANES}.", "code": ImportErrorCode.LIMIT_EXCEEDED},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # The JSON import's label and whole-import row caps, applied to CSV
        # (#3164): without them a 5,000-row file could write far past
        # _IMPORT_MAX_ROWS through custom field cells and label references.
        csv_rows, csv_labels = _csv_import_rows(
            rows, reader.fieldnames, len(unique_columns), len(unique_swimlanes)
        )
        if len(csv_labels) > _IMPORT_MAX_LABELS:
            return Response(
                {"detail": f"Import contains {len(csv_labels)} labels, which exceeds the limit of {_IMPORT_MAX_LABELS}.", "code": ImportErrorCode.LIMIT_EXCEEDED},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if csv_rows > _IMPORT_MAX_ROWS:
            return Response(
                {"detail": f"Import would write more than {_IMPORT_MAX_ROWS} rows in total.", "code": ImportErrorCode.LIMIT_EXCEEDED},
                status=status.HTTP_400_BAD_REQUEST,
            )

        explicit_name = request.data.get("name")
        if explicit_name and (problem := _text_error(explicit_name, _field_max_length(Board, "name"))):
            return Response({"detail": f"'name' {problem}", "code": ImportErrorCode.INVALID_NAME}, status=status.HTTP_400_BAD_REQUEST)

        group = self._resolve_import_group(request)
        # A CSV carries no board name, so the default is derived from the
        # uploaded filename without its extension (#1446). An explicit
        # ``name`` is used exactly as given.
        board_name = explicit_name or _imported_board_name(
            os.path.splitext(file.name or "")[0], request.user, group
        )

        # What the chosen options leave out (#119). A CSV row has no comments,
        # checklist, or history.
        skipped = dict.fromkeys(_IMPORT_SKIP_KEYS, 0)
        if not options["cards"]:
            skipped["cards"] = len(rows)
        if not options["cards"] or not options["labels"]:
            skipped["label_refs"] = sum(
                len({n.strip() for n in _cell(row, "Labels").split(",") if n.strip()})
                for row in rows
            )

        with transaction.atomic():
            self._lock_import_group(group, request.user)
            board = Board.objects.create(
                name=board_name,
                description="",
                owner=request.user,
                group=group,
            )
            BoardMembershipModel.objects.create(
                board=board, user=request.user, role=BoardMembershipModel.Role.ADMIN
            )

            # Extract unique columns and swimlanes in order of first appearance
            column_map = {}
            swimlane_map = {}
            label_map = {}

            for row in rows:
                col_name = _cell(row, "Column")
                if col_name and col_name not in column_map:
                    column_map[col_name] = None  # pragma: no mutate -- placeholder overwritten with the created Column before any read

                sw_name = _cell(row, "Swimlane")
                if sw_name and sw_name not in swimlane_map:
                    swimlane_map[sw_name] = None  # pragma: no mutate -- placeholder overwritten with the created Swimlane before any read

                labels_str = _cell(row, "Labels") if options["labels"] else ""
                if labels_str:
                    for label_name in labels_str.split(","):
                        label_name = label_name.strip()
                        if label_name and label_name not in label_map:
                            label_map[label_name] = None  # pragma: no mutate -- placeholder overwritten with the created Label before any read

            # Create columns — bulk_create avoids one INSERT per column.
            col_names = list(column_map)
            col_objs = Column.objects.bulk_create([
                Column(board=board, name=name, position=i, color="#6B7280", allow_card_creation=(i == 0))
                for i, name in enumerate(col_names)
            ])
            for name, obj in zip(col_names, col_objs):
                column_map[name] = obj

            # Create swimlanes — bulk_create avoids one INSERT per swimlane.
            sw_names = list(swimlane_map)
            sw_objs = Swimlane.objects.bulk_create([
                Swimlane(board=board, name=name, position=i, color="#3B82F6")
                for i, name in enumerate(sw_names)
            ])
            for name, obj in zip(sw_names, sw_objs):
                swimlane_map[name] = obj

            # Custom field definitions and swimlane values (#1449). Row values
            # are structure, so they import whatever ``options["cards"]`` says
            # (as on the JSON path); card values follow it, further below.
            card_field_map = {
                obj.name: obj
                for obj in CustomFieldDefinition.objects.bulk_create(
                    [
                        CustomFieldDefinition(board=board, position=i, **attrs)
                        for i, attrs in enumerate(card_field_defs)
                    ]
                )
            }
            lane_field_map = {
                obj.name: obj
                for obj in SwimlaneCustomFieldDefinition.objects.bulk_create(
                    [
                        # CSV carries no tier columns, so band_visibility
                        # stays NULL: a legacy board (#2439).
                        SwimlaneCustomFieldDefinition(board=board, position=i, **attrs)
                        for i, attrs in enumerate(lane_field_defs)
                    ]
                )
            }
            lane_value_objs = []
            for lane_name, by_field in lane_values.items():
                for field_name, cell in by_field.items():
                    stored = _csv_cell_value(
                        lane_field_map[field_name],
                        cell,
                        "SWIMLANE_CUSTOM_FIELD_VALIDATORS",
                        f"Swimlane {_bounded_text(lane_name)!r}",
                        csv_warnings,
                    )
                    if stored is not None:
                        lane_value_objs.append(
                            SwimlaneCustomFieldValue(
                                swimlane=swimlane_map[lane_name],
                                field_definition=lane_field_map[field_name],
                                value=stored,
                            )
                        )
            if lane_value_objs:
                SwimlaneCustomFieldValue.objects.bulk_create(lane_value_objs)

            # Create labels — bulk_create avoids one INSERT per label.
            label_names = list(label_map)
            lbl_objs = Label.objects.bulk_create([
                Label(board=board, name=name, color="#EAB308")
                for name in label_names
            ])
            for name, obj in zip(label_names, lbl_objs):
                label_map[name] = obj

            # Collect valid card objects and their source rows in parallel lists so
            # we can bulk_create all cards in one INSERT, then attach activities and
            # label associations in two further bulk operations.  This mirrors the
            # JSON import path and avoids up to ~15,000 individual INSERTs for a
            # 5,000-card CSV (the cap since #3164) with weight/label metadata.
            cards_to_create = []
            valid_rows = []
            negative_weights = 0
            # The export writes the assignee's username; resolve with the same
            # rule as the JSON importer so a CSV round trip keeps assignees (#1442).
            csv_user_map = _resolve_import_users(
                csv_assignees, request.user, group,
            ) if options["cards"] else {}
            # A CSV carries no archive date, so an archived card is archived as
            # of the import (#3670).
            imported_at = django_timezone.now()
            # ``cards`` off imports structure (and labels) only (#119).
            for row in (rows if options["cards"] else []):
                # Every row's Column/Swimlane is non-empty (validated above) and
                # every such name was created into these maps, so both lookups hit.
                column = column_map[_cell(row, "Column")]
                swimlane = swimlane_map[_cell(row, "Swimlane")]

                priority = _cell(row, "Priority").lower() or "medium"
                if priority not in [c[0] for c in Card.Priority.choices]:
                    priority = "medium"

                due_date = _cell(row, "Due Date") or None
                assignee_name = _cell(row, "Assignee")
                assignee = csv_user_map.get(assignee_name.lower()) if assignee_name else None
                if assignee_name and assignee is None:
                    skipped["assignees"] += 1  # #2198

                weight_str = _cell(row, "Weight") or "1"
                try:
                    weight = int(weight_str)
                except (ValueError, TypeError):
                    weight = 1
                if weight < 0:
                    negative_weights += 1
                    weight = 0

                archived_cell = _cell(row, "Archived")
                archived = archived_cell.lower() in _CSV_TRUE_CELLS
                if archived_cell and not archived and archived_cell.lower() not in _CSV_FALSE_CELLS:
                    csv_warnings.append(
                        f"Card {_bounded_text(_cell(row, 'Title'))!r}: Archived value "
                        f"{_bounded_text(archived_cell)!r} is not recognized, so the card "
                        "was imported as not archived."
                    )

                cards_to_create.append(Card(
                    board=board,
                    column=column,
                    swimlane=swimlane,
                    title=_cell(row, "Title"),
                    # A CSV carries no files, so every ``attachment:<id>``
                    # image becomes ``attachment:missing`` ("File not
                    # included"), like every other import path (#2897).
                    description=imported_description(_cell(row, "Description")),
                    priority=priority,
                    assignee=assignee,
                    due_date=due_date,
                    weight=weight,
                    position=0,
                    created_by=request.user,
                    archived_at=imported_at if archived else None,
                ))
                valid_rows.append(row)

            if negative_weights:
                csv_warnings.append(_negative_weights_warning(negative_weights))

            _assign_cell_positions(cards_to_create)  # rows carry no position: row order (#2577)
            created_cards = Card.objects.bulk_create(cards_to_create)

            # Card custom field values, stored as written (#1449). Bulk-created,
            # so the value-changed signal does not fire — an import is not an edit.
            card_value_objs = []
            for card, row in zip(created_cards, valid_rows):
                for header, field_name in card_cols:
                    stored = _csv_cell_value(
                        card_field_map[field_name],
                        _cell(row, header),
                        "CUSTOM_FIELD_VALIDATORS",
                        f"Card {_bounded_text(card.title)!r}",
                        csv_warnings,
                    )
                    if stored is not None:
                        card_value_objs.append(
                            CustomFieldValue(
                                card_id=card.pk,
                                field_definition=card_field_map[field_name],
                                value=stored,
                            )
                        )
            if card_value_objs:
                CustomFieldValue.objects.bulk_create(card_value_objs)

            # Build activity records and label M2M associations in memory, then
            # flush both with a single bulk INSERT each.
            activities = []
            label_through_model = Card.labels.through
            label_through_objs = []

            for card, row in zip(created_cards, valid_rows):
                # Record weight change activity for non-default weights
                if card.weight and card.weight > 1:
                    activities.append(CardActivity(
                        card=card,
                        event_type=CardActivity.EventType.WEIGHT_CHANGE,
                        from_value="1",
                        to_value=str(card.weight),
                        actor=request.user,
                    ))

                # Assign labels — label_map is empty with ``labels`` off (#119).
                labels_str = _cell(row, "Labels")
                if labels_str:
                    card_labels = []
                    for label_name in labels_str.split(","):
                        label_name = label_name.strip()
                        label = label_map.get(label_name)
                        if label:
                            card_labels.append(label)
                    if card_labels:
                        label_through_objs.extend(
                            label_through_model(card_id=card.pk, label_id=lbl.pk)
                            for lbl in card_labels
                        )
                        activities.append(CardActivity(
                            card=card,
                            event_type=CardActivity.EventType.LABEL_CHANGE,
                            from_value="",
                            to_value=f"+{', '.join(lb.name for lb in card_labels)}",
                            actor=request.user,
                        ))

            if activities:
                _fill_activity_snapshots(activities)
                CardActivity.objects.bulk_create(activities)
            if label_through_objs:
                label_through_model.objects.bulk_create(label_through_objs, ignore_conflicts=True)

            # Re-fetch with annotations so BoardSerializer.get_member_count / card_count /
            # is_starred reads from annotation fast-paths instead of 3 fallback queries.
            # Register the broadcast inside the atomic block so a rollback does
            # not fire a phantom board.created event for a board that never
            # committed (#815).
            from django.db.models import Exists, OuterRef
            board = annotate_board_counts(Board.objects.select_related("owner", "group")).annotate(
                _is_starred=Exists(BoardFavorite.objects.filter(board=OuterRef("pk"), user=request.user)),
            ).get(pk=board.pk)
            board_data = BoardSerializer(board, context={"request": request}).data
            board_id = board.pk
            group_id = board.group_id
            # ``import_options`` is additive on the event payload (#119) so a
            # feed consumer can tell a partial import from a full one.
            event_payload = {**board_data, "import_options": options}
            event_id = _broadcast.persist_board_event(
                board_id, _broadcast.EVT_BOARD_CREATED, event_payload, actor_id=request.user.id,
            )
            def _broadcast_created(
                bid=board_id, bd=event_payload, gid=group_id, eid=event_id, aid=request.user.id,
            ):
                _broadcast.broadcast_board_event(
                    bid, _broadcast.EVT_BOARD_CREATED, bd, event_id=eid, actor_id=aid,
                )
                # Group-scoped broadcast powers the boards-list live view (#753).
                if gid is not None:
                    from groups.broadcast import broadcast_group_event
                    broadcast_group_event(gid, _broadcast.EVT_BOARD_CREATED, bd, actor_id=aid)
            transaction.on_commit(_broadcast_created)
        import_summary = {
            "options_applied": options,
            "skipped": skipped,
            "warnings": _cap_warnings(csv_warnings),
        }
        if infer_types:
            # Always present when inference was asked for, empty when nothing
            # was typed, so a client can tell "nothing inferred" from "not asked".
            import_summary["inferred_field_types"] = inferred_field_types
        return Response(_import_envelope(board_data, import_summary), status=status.HTTP_201_CREATED)

    # Schema only (#1783). The action is a file download
    # (Content-Disposition: attachment): CSV by default (also ?format=csv),
    # the JSON export with ?format=json. Without this the schema showed the viewset's Board serializer as a JSON body.
    # The JSON variant is described by its top-level keys; the nested entries
    # are documented in docs/api/board-export-json.md and keyed by name, not id.
    @extend_schema(
        parameters=[
            OpenApiParameter(
                name="format", type=OpenApiTypes.STR, location=OpenApiParameter.QUERY,
                required=False, enum=["csv", "json"],
                description="`json` for the JSON export; `csv` or omitted for CSV (the default).",
            ),
        ],
        responses={
            (200, "text/csv"): OpenApiResponse(
                response=OpenApiTypes.STR,
                description="CSV export, one row per card (the default).",
            ),
            (200, "application/json"): OpenApiResponse(
                response=inline_serializer(
                    name="BoardExport",
                    fields={
                        "schema_version": drf_serializers.IntegerField(),
                        "name": drf_serializers.CharField(),
                        "description": drf_serializers.CharField(),
                        "lane_details_cap": drf_serializers.IntegerField(),
                        "parent_name_singular": drf_serializers.CharField(),
                        "parent_name_plural": drf_serializers.CharField(),
                        "cards_can_have_children": drf_serializers.BooleanField(),
                        "allow_assignee_override": drf_serializers.BooleanField(),
                        "card_sections": CardSectionsSchemaSerializer(),
                        "enforce_weight_limits": drf_serializers.BooleanField(),
                        "weight_limits_suspended": drf_serializers.BooleanField(),
                        "time_zone": drf_serializers.CharField(allow_null=True),
                        "commitment_column": drf_serializers.CharField(allow_null=True),
                        "swimlane_rollup_field": drf_serializers.CharField(allow_null=True),
                        "class_of_service_field": drf_serializers.CharField(allow_null=True),
                        "default_preset": drf_serializers.CharField(allow_null=True),
                        "health_status": drf_serializers.CharField(allow_null=True),
                        "health_status_note": drf_serializers.CharField(allow_null=True),
                        "health_review_days": drf_serializers.IntegerField(allow_null=True),
                        "health_auto_enabled": drf_serializers.BooleanField(),
                        "health_off_track_cards": drf_serializers.IntegerField(),
                        "staleness_threshold_days": drf_serializers.IntegerField(),
                        "stale_warning_pct": drf_serializers.IntegerField(),
                        "allowed_priorities": drf_serializers.ListField(child=drf_serializers.CharField()),
                        "enforce_wip_limits": drf_serializers.BooleanField(),
                        "enforce_wip_hard": drf_serializers.BooleanField(),
                        "card_density": drf_serializers.CharField(),
                        "show_wip_at_limit": drf_serializers.BooleanField(),
                        "show_row_chip_field_names": drf_serializers.BooleanField(),
                        # #3174, additive.
                        "always_show_column_rules": drf_serializers.BooleanField(),
                        # #1456, additive.
                        "per_swimlane_field_order": drf_serializers.BooleanField(),
                        "columns": drf_serializers.ListField(child=drf_serializers.DictField()),
                        "swimlanes": drf_serializers.ListField(child=drf_serializers.DictField()),
                        "labels": drf_serializers.ListField(child=drf_serializers.DictField()),
                        "custom_fields": drf_serializers.ListField(child=drf_serializers.DictField()),
                        "swimlane_custom_fields": drf_serializers.ListField(child=drf_serializers.DictField()),
                        # Field sets (#2570).
                        "field_sets": drf_serializers.ListField(child=drf_serializers.DictField()),
                        # Computed value definitions (#2856), by name.
                        "computed_values": drf_serializers.ListField(child=drf_serializers.DictField()),
                        "cards": drf_serializers.ListField(child=drf_serializers.DictField()),
                        # Retained history of hard-deleted cards (#1796).
                        "deleted_card_history": drf_serializers.ListField(child=drf_serializers.DictField()),
                        # Card relations (#1448): {from, kind, to}, indexes into "cards".
                        "relations": drf_serializers.ListField(child=drf_serializers.DictField()),
                        # Board members (#1441): {username, role}.
                        "members": drf_serializers.ListField(child=drf_serializers.DictField()),
                    },
                ),
                description="JSON export (`?format=json`).",  # pragma: no mutate -- drf-spectacular emits one description per status code, from the first media type, so the document is unchanged
            ),
        },
    )
    @action(
        detail=True, methods=["get"], throttle_classes=[BoardExportThrottle, BoardExportFilesThrottle],
        renderer_classes=[*api_settings.DEFAULT_RENDERER_CLASSES, CsvExportRenderer, ZipExportRenderer, ApiExportRenderer],
    )
    def export(self, request, pk=None):
        """Export board data as CSV or JSON.

        Requires board membership (any role). A caller below the board's
        ``export_min_role`` gets 403 ``export_restricted``; owners and site
        admins bypass the threshold.
        """
        board, role = get_board_for_user(pk, request.user)
        # Viewers and collaborators can read every card/movement via the
        # paginated API, so denying them a bulk export of the same data is
        # inconsistent (#384). This policy was re-affirmed by the VoC panel
        # on 2026-04-21 (#800): PM and senior-engineer workflows rely on
        # self-serve export for stakeholder reports and incident retros.
        #
        # Bulk export is still a data-exfil vector, so the default ships
        # paired with two follow-up controls:
        #   * #806 — audit log for every export (user, role, format, rows)
        #   * #807 — per-board `export_min_role` setting (viewer default /
        #            admin opt-in) for regulated or sensitive boards
        if role not in (
            BoardMembershipModel.Role.VIEWER,
            BoardMembershipModel.Role.COLLABORATOR,
            BoardMembershipModel.Role.MEMBER,
            BoardMembershipModel.Role.ADMIN,
            SITE_ADMIN,
        ):
            return Response(
                {"detail": "Board export requires board membership."},  # pragma: no mutate -- fail-closed guard, unreachable via the API; killing it needs a patched-role or DB-level test
                status=status.HTTP_403_FORBIDDEN,
            )
        # #843: enforce the per-board export threshold on top of the base
        # membership gate. Owners and site admins bypass. The error body
        # includes a parseable ``code`` and ``min_role`` so the frontend can
        # render "Export is restricted to {label} and above" — the hidden-
        # button UX is the primary path, this covers direct-URL hits and
        # races between role changes and the broadcast.
        if not _can_export_at_min_role(board, request.user, role):
            return Response(
                {
                    "detail": "Export is restricted on this board.",
                    "code": "export_restricted",
                    "min_role": _effective_export_min_role(board),
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        export_format = request.query_params.get(
            "format",
            "csv",  # pragma: no mutate -- any format other than json takes the CSV branch
        )
        # Export with files (#2897): the JSON export plus the card files, as a zip.
        with_files = export_format == "zip"
        if with_files:
            if getattr(
                django_settings, "DEMO_MODE",
                False,  # pragma: no mutate -- settings.py always defines it, so this default is never read
            ):
                return Response(
                    {"detail": "Export with files is not available in the demo.", "code": "export_files_demo"},
                    status=status.HTTP_403_FORBIDDEN,
                )
            if _query_flag(request, "estimate"):
                # Size estimate for the export dialog (#2897): after the same
                # gates as the export, never logged (no board data leaves).
                # Counted like the export: files with the same SHA-256 once.
                # A row from before #2890 has no stored hash and counts on
                # its own, so the figure is an upper bound for those; it
                # leaves out board.json, which the export's cap check adds.
                sizes = {}
                for pk, sha, size in (
                    CardAttachment.objects.filter(card__board=board)
                    .values_list("pk", "content_sha256", "size").iterator()
                ):
                    sizes[sha or ("row", pk)] = size
                n_files = len(sizes)
                return Response({
                    "file_count": n_files,
                    # Includes the zip's per-entry overhead (#2897).
                    "file_bytes": sum(sizes.values()) + _zip_overhead(n_files),
                    "max_bytes": _archive.export_files_max_bytes(),
                    # No format of a single-board export carries a parent/child
                    # link (ADR 0020), so the dialog says so for a board that
                    # has some (#3512). Counted per viewer; never in the file.
                    "links_left_out": links_left_out_for_viewer([board.pk], request.user),
                    # Whether the caller may use the group's export, which keeps
                    # the links: null when the board is not directly in a
                    # group. The same access check as that endpoint's. Its size
                    # limits still apply and can refuse a large group.
                    "can_export_group": (
                        user_has_group_access(request.user, board.group) if board.group_id is not None else None
                    ),
                })
            export_format = "json"
        safe_name = slugify(board.name) or "board"
        stamp = _export_timestamp(request.user)

        if export_format == "json":
            # Written to a spooled file and served only once complete (#3357):
            # a failure part-way is a 500, not a cut-off 200. The response
            # closes the file; until there is one, this does.
            spool = tempfile.SpooledTemporaryFile(max_size=_EXPORT_SPOOL_MEMORY_BYTES)
            try:
                row_count, export_files = _write_json_export(board, role, spool, with_files=with_files)
                if with_files:
                    response = self._export_archive(
                        request, board, role, spool, export_files, safe_name, stamp, row_count,
                    )
                    if not response.streaming:  # refused: nothing will read the file
                        spool.close()
                        return response
                    return _unless_client_left(response, spool)
                response = _json_file_response(request, board, spool)
                response["Content-Disposition"] = f'attachment; filename="{safe_name}-{stamp}.json"'
                response["Cache-Control"] = "no-store"
                # #842: audit-log the successful export after the whole file is
                # written. Not wrapped in a transaction — a failure during the
                # network send should still leave the audit row in place because
                # the data was read from the DB. Failed/denied exports are
                # deliberately not logged; the permission gate returns earlier.
                BoardExportLog.objects.create(
                    board=board,
                    actor=request.user,
                    role_at_export=_role_at_export(board, request.user, role),
                    export_format="json",
                    row_count=row_count,
                )
                return _unless_client_left(response, spool)
            except BaseException:
                spool.close()
                raise

        (
            cards, custom_field_definitions, swimlane_field_definitions,
            _swimlane_values_by_name, _custom_values_by_name, _, _, _,
        ) = _export_sources(board, role)
        # Default: CSV export, streamed a chunk of cards at a time (#2585).
        # Custom field columns are appended after the fixed set (#371), so every
        # existing column keeps its position and a consumer reading by index
        # still works. The `Custom: ` prefix keeps a field named "Title" or
        # "Weight" from producing a duplicate header that the importer's
        # header map would then mis-bind.
        custom_field_headers = [f"Custom: {cf.name}" for cf in custom_field_definitions]
        # Row field columns (#1140) come after the card field columns, so both
        # the fixed set and the existing `Custom: ` block keep their indices.
        # A distinct `Swimlane Custom: ` prefix is required, not cosmetic: the
        # `Custom: ` namespace is already card fields', and a board may legally
        # define a card field and a row field with the same name — they are
        # separate per-board sets with separate uniqueness. Sharing the prefix
        # would produce two identical headers and an importer header map that
        # silently binds one onto the other.
        # Sanitized like every value cell. Today the literal prefix already
        # guarantees the cell cannot start with a formula character, so this is
        # a no-op — which is exactly why it is worth writing explicitly: the
        # safety currently rests on the prefix string, and a future export
        # variant that shortens or drops that prefix would silently reintroduce
        # formula injection through a user-controlled field name.
        swimlane_field_headers = [
            _sanitize_csv_field(f"Swimlane Custom: {sf.name}")
            for sf in swimlane_field_definitions
        ]
        header = [
            "Card ID", "Title", "Description", "Column", "Swimlane",
            "Priority", "Assignee", "Labels", "Due Date", "Weight",
            "Created At", "Created By", "Last Moved At", "Movement Count",
            "Movement History",
            *custom_field_headers,
            *swimlane_field_headers,
            # Last, after the custom field blocks (#3087), so no earlier column
            # moves. The CSV importer ignores it, like any unknown header.
            "Sub-column",
            # A card's references as text (#2897), appended last so no earlier
            # column moves. The CSV importer ignores it like "Sub-column": CSV
            # stays a spreadsheet view, and JSON or the archive carries them.
            "References",
            # Last again, for the same reason (#3670). Unlike the two above, the
            # importer reads it, so a round trip keeps archived cards archived.
            "Archived",
        ]

        # One query for the whole export, not one per card. A card's sub-column
        # is the one at index ``gates_passed`` of its stage (#1102).
        sub_column_names: dict[int, list[str]] = {}
        for column_id, name in (
            SubColumn.objects.filter(column__board=board)
            .order_by("column_id", "position", "id")
            .values_list("column_id", "name")
        ):
            sub_column_names.setdefault(column_id, []).append(name)

        s = _sanitize_csv_field  # local alias for brevity in the row below

        def _sub_column_cell(card):
            names = sub_column_names.get(card.column_id)
            if not names:
                return ""
            # Clamped: an out-of-range index reads as the last sub-column.
            return s(names[min(max(card.gates_passed, 0), len(names) - 1)])

        def _references_cell(card):
            # "title <url>" per reference, in panel order, "; " between them.
            # Sanitized as one cell: only its first character reaches a formula.
            refs = sorted(_prefetched(card, "references"), key=lambda r: (r.position, r.id))
            return s("; ".join(
                f"{r.title} <{r.url}>" if r.title and r.title != r.url else r.url for r in refs
            ))

        def _csv_row(card):
            movements = sorted(_prefetched(card, "movements"), key=lambda m: (m.moved_at, m.id))
            # Sorted in Python, not .order_by(): labels are prefetched, and Label has no
            # Meta.ordering, so the DB returns them in arbitrary order. A stable
            # order keeps exports diffable and the CSV shape tests deterministic.
            label_names = s(", ".join(sorted(lb.name for lb in _prefetched(card, "labels"))))
            last_moved = movements[-1].moved_at.isoformat() if movements else ""
            # Names inside Movement History are written as they are (#3420): the
            # cell always starts with a timestamp, so none can start a formula.
            history_parts = []
            for mv in movements:
                # Snapshot fallback (#2052): a deleted column leaves the FK null.
                from_col = mv.from_column.name if mv.from_column else mv.from_column_name
                to_col = mv.to_column.name if mv.to_column else mv.to_column_name
                moved_by = mv.moved_by.username if mv.moved_by else ""
                # An imported row (#1675) names its importer, then the source
                # file's username, inside the same segment. The source name is
                # free text from an import file, so the record and segment
                # separators (and line breaks) are replaced in it: the record
                # must keep its four pipe-delimited parts.
                if mv.imported_from_username is not None:
                    # A name made only of separators collapses to "".
                    source = " ".join(_CSV_HISTORY_SEPARATORS_RE.sub(" ", mv.imported_from_username).split())
                    moved_by += f" (imported, originally {source})" if source else " (imported)"
                history_parts.append(
                    f"{mv.moved_at.isoformat()}|{from_col}|{to_col}|{moved_by}"
                )
            history = "; ".join(history_parts)
            # Sanitized like every other user-controlled string in this export:
            # a value beginning with = + - @ is a formula to a spreadsheet.
            card_custom = _custom_values_by_name(card)
            custom_cells = [
                _csv_custom_field_cell(cf, card_custom.get(cf.name, ""))
                for cf in custom_field_definitions
            ]
            # Row field values denormalize onto every card row (#1140): the CSV
            # is one row per card, so a row field's value repeats for each card
            # in that swimlane. That is what makes the column usable in a pivot
            # without a second file to join against.
            swimlane_custom = _swimlane_values_by_name(card.swimlane)
            swimlane_cells = [
                _csv_custom_field_cell(sf, swimlane_custom.get(sf.name, ""))
                for sf in swimlane_field_definitions
            ]

            return [
                card.id,
                s(card.title),
                s(card.description),
                s(card.column.name),
                s(card.swimlane.name),
                card.priority,
                s(card.assignee.username) if card.assignee else "",
                label_names,
                card.due_date.isoformat() if card.due_date else "",
                card.weight,
                card.created_at.isoformat(),
                s(card.created_by.username) if card.created_by else "",
                last_moved,
                len(movements),
                history,
                *custom_cells,
                *swimlane_cells,
                _sub_column_cell(card),
                _references_cell(card),
                "true" if card.archived_at else "false",
            ]

        emitted = [0]
        chunks = _csv_export_chunks(header, map(_csv_row, _iter_export_cards(cards)), emitted)
        # The first chunk is built here, so a failure in it is still a 500 and
        # not a cut-off 200.
        first = next(chunks)
        # #842: the audit row is written before the first byte leaves, because
        # an interrupted download has still sent data. It carries the board's
        # card count until the stream completes, then the rows actually sent.
        audit = BoardExportLog.objects.create(
            board=board,
            actor=request.user,
            role_at_export=_role_at_export(board, request.user, role),
            export_format="csv",
            row_count=Card.objects.filter(board=board).count(),
        )

        def _body(head):
            yield from head
            yield from chunks
            if emitted[0] != audit.row_count:
                BoardExportLog.objects.filter(pk=audit.pk).update(row_count=emitted[0])

        # iter() over a one-item list drops the first chunk once it is sent.
        body = _body(iter([first]))
        del first
        if isinstance(request._request, ASGIRequest):
            body = _stream_under_asgi(body, board.pk)
        response = StreamingHttpResponse(body, content_type="text/csv")
        response["Content-Disposition"] = f'attachment; filename="{safe_name}-{stamp}.csv"'
        response["Cache-Control"] = "no-store"
        return response

    def _export_archive(self, request, board, role, board_json, export_files, safe_name, stamp, row_count):
        """Stream the export with files (#2897), or refuse it before the first byte.

        Over the cap it fails with a clear error and never truncates (owner
        ruling, 2026-12-19): the cap is what this site's import accepts, so
        every export can be imported again.

        ``board_json`` is the written JSON export, a binary file. The streamed
        response closes it; on a refusal or an error the caller does.
        """
        json_bytes = board_json.seek(0, os.SEEK_END)
        board_json.seek(0)
        file_bytes = sum(size for size, _ in export_files.values())
        cap = _archive.export_files_max_bytes()
        if file_bytes + json_bytes + _zip_overhead(len(export_files)) > cap or len(export_files) + 2 > _archive.archive_max_entries():
            return Response(
                {
                    "detail": (
                        f"This board's files come to more than the {_archive.format_bytes(cap)} an export with "
                        "files may hold. Export without files, or remove files from its cards."
                    ),
                    "code": "export_too_large",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        files = [(sha, size, opener) for sha, (size, opener) in export_files.items()]
        body = _archive.iter_board_archive(board_json, files)
        if isinstance(request._request, ASGIRequest):
            # Under daphne (production) Django would read a sync iterator
            # whole before the first byte: up to the cap in memory per export,
            # and a failure after the response started would escape (#2585).
            body = _stream_under_asgi(body, board.pk, "Export with files")
        response = _SpooledFileResponse(board_json, body, content_type="application/zip")
        response["Content-Disposition"] = f'attachment; filename="{safe_name}-{stamp}.zip"'
        response["Cache-Control"] = "no-store"
        # Logged before the first byte, like the streamed CSV (#2585): data
        # leaves the server from here on.
        BoardExportLog.objects.create(
            board=board,
            actor=request.user,
            role_at_export=_role_at_export(board, request.user, role),
            export_format="zip",
            row_count=row_count,
            files_included=True,
            file_count=len(export_files),
            file_bytes=file_bytes,
        )
        return response

    @extend_schema(
        summary="Board export history",
        description="Admin only. Recent export audit log entries for this board, newest first.",
        # Without this, drf-spectacular falls back to the viewset's default
        # `serializer_class` (BoardSerializer) for the response, which does not
        # match what this action actually returns and fails schema-conformance
        # checks (#1166). `many=True` plus the view's configured paginator is
        # what tells drf-spectacular to wrap it in the {count, offset, page_size,
        # results} envelope `get_paginated_response()` produces.
        responses=BoardExportLogSerializer(many=True),
    )
    @action(detail=True, methods=["get"], url_path="export-history")
    def export_history(self, request, pk=None):
        """Return recent ``BoardExportLog`` rows for this board (#842).

        Admin+ only — viewers and collaborators do not see audit data. Paginated
        using the viewset's configured paginator so boards with heavy export
        traffic don't blow the response size.
        """
        board, role = get_board_for_user(pk, request.user)
        if role not in (BoardMembershipModel.Role.ADMIN, SITE_ADMIN):
            return Response(
                {"detail": "Export history is restricted to board admins."},
                status=status.HTTP_403_FORBIDDEN,
            )
        qs = (
            BoardExportLog.objects.filter(board=board)
            .select_related("actor")
            .order_by("-created_at")
        )
        page = self.paginate_queryset(qs)
        if page is not None:
            data = BoardExportLogSerializer(
                page,
                many=True,
                context={"request": request},  # pragma: no mutate -- no field of BoardExportLogSerializer or its nested actor serializer reads the request
            ).data
            return self.get_paginated_response(data)
        data = BoardExportLogSerializer(
            qs,
            many=True,
            context={"request": request},  # pragma: no mutate -- no field of BoardExportLogSerializer or its nested actor serializer reads the request
        ).data
        return Response(data)

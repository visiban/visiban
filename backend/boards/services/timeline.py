"""The merged history feed: movements, gate transitions and activities as one list.

Two endpoints serve it: a card's ``timeline/`` (#746, offset pages) and a
board's ``timeline/`` (#446, cursor pages). They share the event groups and
:func:`build_entries`, so one row reads the same through both (security
invariants, Rule 10): neither can start showing something the other hides.

The board feed stores nothing of its own. It merges the three append-only
tables that already hold the history, so it covers a board's whole past
without a backfill and has no write path to keep in step with theirs.
"""

from __future__ import annotations

import base64
import binascii
import datetime
import re
from collections import defaultdict
from typing import NamedTuple

from django.db.models import F, Q

from accounts.serializers import BoardUserSerializer
from ..models import CardActivity, CardBlock, CardGateTransition, CardMovement
from ..serializers import CardGateTransitionSerializer
from . import planned_children
from .entry_requirements import warn_record_items

# Maps ``event_types`` group names to CardActivity event types. "move" and
# "gate" are sources of their own (CardMovement, CardGateTransition).
ACTIVITY_GROUPS = {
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
# Every group the card endpoint accepts, as published in the schema (#1975).
# Derived from the map above so the enum cannot drift from the validation.
EVENT_GROUPS = ["move", "gate", *ACTIVITY_GROUPS]

# The board endpoint's two extra groups (#446) are subsets of ``move`` and
# ``field``. Groups union, so ``move,archive`` is just ``move``.
ARCHIVE_MOVEMENT_TYPES = [CardMovement.MovementType.ARCHIVED, CardMovement.MovementType.UNARCHIVED]
BLOCK_EVENT_TYPES = ["blocked", "unblocked", "block_category_changed", "block_until_changed"]
BOARD_EVENT_GROUPS = [*EVENT_GROUPS, "archive", "block"]

# Entries of one instant are listed in this order, then newest id first. The
# position is stored in cursors: append to it, never reorder it.
KINDS = ("move", "gate", "activity")


def _block_duration(activity, spans):
    """Seconds the block an ``unblocked`` entry closed had lasted, or None.

    The activity is written in the transaction that closes its CardBlock, just
    after it (#1149), so it belongs to the latest block closed at or before the
    activity's time. ``spans`` is that card's closed blocks, oldest close first.
    """
    match = None
    for blocked_at, unblocked_at in spans:
        if unblocked_at > activity.created_at:
            break
        match = (blocked_at, unblocked_at)
    if match is None:
        return None
    return max(0, int((match[1] - match[0]).total_seconds()))


def build_entries(movements, gates, activities, viewer):
    """Return ``{(kind, id): entry}`` for loaded rows, in CardTimelineEntry shape.

    Callers select_related the actors (``moved_by``; ``actor``; ``actor`` and
    ``assigned_by``). Queries run here only for block durations, when an
    ``unblocked`` row is present, and for the parent moves of planned releases
    (#2551), which are filtered to what ``viewer`` may open.
    """
    entries = {}

    for m in movements:
        entries["move", m.id] = {
            "id": m.id,
            "kind": "move",
            "ts": m.moved_at,
            "actor": m.moved_by,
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
                # Additive (#3709): the entered sub-column's name as of the move.
                "to_sub_column_name": m.to_sub_column_name,
                # Additive (#2655): the Warn record, null unless the card
                # entered a ``warn`` column with unmet requirements.
                "entry_unmet": warn_record_items(m.entry_unmet),
            },
        }

    # Gate entries (#2365): ``data`` is the CardGateTransition REST shape
    # (security invariant Rule 10), serialized in one pass over rows whose
    # actor was select_related, so the page adds no per-row query.
    gate_data = CardGateTransitionSerializer(gates, many=True).data if gates else []
    for g, g_data in zip(gates, gate_data):
        entries["gate", g.id] = {
            "id": g.id,
            "kind": "gate",
            "ts": g.created_at,
            "actor": g.actor,
            "event_type": "gate_passed" if g.kind == CardGateTransition.Kind.PASS else "gate_reopened",
            "imported_from_username": g.imported_from_username,
            "data": g_data,
        }

    # Closed blocks of the cards with an unblocked entry (#1149), one query.
    block_spans = defaultdict(list)
    unblocked = [a for a in activities if a.event_type == CardActivity.EventType.UNBLOCKED]
    if unblocked:
        for card_id, blocked_at, unblocked_at in (
            # A block closed after the newest of them matches none (this also drops open blocks).
            CardBlock.objects.filter(
                card_id__in={a.card_id for a in unblocked},
                unblocked_at__lte=max(a.created_at for a in unblocked),
            )
            .order_by("unblocked_at")
            .values_list("card_id", "blocked_at", "unblocked_at")
        ):
            block_spans[card_id].append((blocked_at, unblocked_at))

    # The parent moves behind the planned releases (#2551), for the parents this
    # viewer can open; no query when there are none.
    parent_moves = planned_children.release_moves_for_viewer(activities, viewer)

    for a in activities:
        data = {
            "event_type": a.event_type,
            "from_value": a.from_value,
            "to_value": a.to_value,
        }
        if a.event_type in CardActivity.ITEM_TEXT_EVENT_TYPES:
            # Additive key (#2199), present only on checklist assignee and
            # due-date entries and custom_field_changed (#1921, the field
            # name); null on rows written before 1.3.
            data["item_text"] = a.item_text
        if a.event_type == CardActivity.EventType.CUSTOM_FIELD_CHANGED:
            # Additive key (#1392): "person" when from/to are user ids, which
            # the client resolves against the board's members; else null.
            data["value_type"] = a.value_type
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
            data["block_duration_seconds"] = _block_duration(a, block_spans[a.card_id])
        if a.event_type == CardActivity.EventType.PLANNED_RELEASED:
            # Additive key (#2551): null unless the viewer can open the parent.
            data["parent_move"] = parent_moves.get(a.pk)
        entries["activity", a.id] = {
            "id": a.id,
            "kind": "activity",
            "ts": a.created_at,
            "actor": a.actor,
            "event_type": a.event_type,
            "imported_from_username": a.imported_from_username,
            "data": data,
        }

    return entries


# ── Board feed (#446) ──────────────────────────────────────────────────────


class InvalidCursor(ValueError):
    """The ``cursor`` is not one this module issued."""


class Cursor(NamedTuple):
    """The sort key of the last entry served.

    It holds the values, not a reference to the row, so paging continues
    correctly after that row is purged (``purge_card_history``).
    """

    ts: datetime.datetime
    rank: int
    pk: int


_EPOCH = datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)
_MICROSECOND = datetime.timedelta(microseconds=1)
_CURSOR_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
_CURSOR_BODY_RE = re.compile(r"(0|-?[1-9][0-9]{0,17})\.([0-9])\.([1-9][0-9]{0,18})")
_MAX_PK = 2**63 - 1


def encode_cursor(cursor):
    """Return the opaque URL-safe token for ``cursor``."""
    body = f"{(cursor.ts - _EPOCH) // _MICROSECOND}.{cursor.rank}.{cursor.pk}"
    return base64.urlsafe_b64encode(body.encode("ascii")).decode("ascii").rstrip("=")


def decode_cursor(token):
    """Return the :class:`Cursor` in ``token``, or raise :class:`InvalidCursor`.

    Strict on purpose: anything but the exact text ``encode_cursor`` writes is
    refused, so a value the database could not compare never reaches a query.
    """
    if not _CURSOR_TOKEN_RE.fullmatch(token):
        raise InvalidCursor
    try:
        body = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)).decode("ascii")
        match = _CURSOR_BODY_RE.fullmatch(body)
        if match is None:
            raise InvalidCursor
        micros, rank, pk = (int(part) for part in match.groups())
        cursor = Cursor(_EPOCH + micros * _MICROSECOND, rank, pk)
    except (binascii.Error, UnicodeDecodeError, OverflowError) as exc:
        raise InvalidCursor from exc
    if rank >= len(KINDS) or pk > _MAX_PK or encode_cursor(cursor) != token:
        raise InvalidCursor
    return cursor


class BoardTimelineFilters(NamedTuple):
    """Validated filters. ``since`` is inclusive, ``until`` exclusive (instants)."""

    groups: frozenset = frozenset()
    actor_id: int | None = None
    swimlane_id: int | None = None
    since: datetime.datetime | None = None
    until: datetime.datetime | None = None


def _on_board(model, board):
    """Rows of ``model`` that belong to ``board``.

    Read by the row's own board (#1469), which keeps a hard-deleted card's
    rows and uses the ``(board, -time)`` index. Rows an older release wrote
    during a rolling upgrade may carry no board; they are found through their
    card, and only while some exist, because that branch defeats the index
    (see ``BoardAnalyticsMixin.movements``, #2783).
    """
    on_board = Q(board=board)
    if model.objects.filter(board__isnull=True, card__isnull=False).exists():
        on_board |= Q(board__isnull=True, card__board=board)
    return model.objects.filter(on_board)


def _after_cursor(queryset, ts_field, rank, cursor):
    """Keep the rows of the source ranked ``rank`` that sort after ``cursor``."""
    if cursor is None:
        return queryset
    if rank < cursor.rank:
        # This source's rows of that instant were all listed before the cursor.
        return queryset.filter(**{f"{ts_field}__lt": cursor.ts})
    # The plain upper bound lets the time index stop the scan.
    queryset = queryset.filter(**{f"{ts_field}__lte": cursor.ts})
    if rank == cursor.rank:
        queryset = queryset.filter(Q(**{f"{ts_field}__lt": cursor.ts}) | Q(pk__lt=cursor.pk))
    return queryset


def _entry_card(row):
    """The entry's ``card`` object: current values, or the snapshot once deleted."""
    if row.card_id is None:
        return {"id": None, "uid": row.card_uid, "title": row.card_title, "archived": False, "deleted": True}
    return {
        "id": row.card_id,
        "uid": row.live_uid,
        "title": row.live_title,
        "archived": row.live_archived_at is not None,
        "deleted": False,
    }


def board_timeline_page(board, filters, limit, viewer, cursor=None):
    """Return ``(entries, next_cursor)``: one page of ``board``'s merged feed.

    The caller has already checked access to ``board``; every query here is
    scoped to it. Order is newest first, then ``KINDS``, then newest id.

    Each source is asked for the first ``limit + 1`` sort keys after the
    cursor, which must contain every key of the page, and full rows are loaded
    only for the page. That is at most nine queries whatever the page size.

    A hard-deleted card's movements stay in the feed, as they do in the
    board's History. Its activities and gate transitions do not: field values
    of a deleted card leave the board only through the JSON export, behind the
    export gate (#1796).
    """
    groups = filters.groups or frozenset(EVENT_GROUPS)
    # Filtering on the card's own board also drops deleted cards' rows. For all
    # three sources it keeps a card's current title off a board it is not on:
    # nothing in the app leaves such a row, but a script could.
    live_card = Q(card__board=board)
    sources = {}
    if "move" in groups or "archive" in groups:
        scope = _on_board(CardMovement, board).filter(live_card | Q(card__isnull=True))
        wanted = scope if "move" in groups else scope.filter(movement_type__in=ARCHIVE_MOVEMENT_TYPES)
        sources["move"] = (scope.select_related("moved_by"), wanted, "moved_at", "moved_by_id")
    if "gate" in groups:
        # A gate crossed by a column or lane move is on that move's entry.
        scope = CardGateTransition.objects.filter(live_card, board=board, movement__isnull=True)
        sources["gate"] = (scope.select_related("actor"), scope, "created_at", "actor_id")
    event_types = [t for g in groups for t in ACTIVITY_GROUPS.get(g, ())]
    if "block" in groups:
        event_types += BLOCK_EVENT_TYPES
    if event_types:
        scope = _on_board(CardActivity, board).filter(live_card)
        wanted = scope.filter(event_type__in=set(event_types))
        sources["activity"] = (scope.select_related("actor", "assigned_by"), wanted, "created_at", "actor_id")

    keys = []
    for rank, kind in enumerate(KINDS):
        if kind not in sources:
            continue
        _, queryset, ts_field, actor_field = sources[kind]
        bounds = {
            actor_field: filters.actor_id,
            "card__swimlane_id": filters.swimlane_id,
            f"{ts_field}__gte": filters.since,
            f"{ts_field}__lt": filters.until,
        }
        queryset = queryset.filter(**{k: v for k, v in bounds.items() if v is not None})
        queryset = _after_cursor(queryset, ts_field, rank, cursor).order_by(f"-{ts_field}", "-id")
        keys += [Cursor(ts, rank, pk) for ts, pk in queryset.values_list(ts_field, "id")[: limit + 1]]
    keys.sort(key=lambda k: (k.ts, -k.rank, k.pk), reverse=True)
    page = keys[:limit]

    rows = {kind: [] for kind in KINDS}
    for rank, kind in enumerate(KINDS):
        ids = [k.pk for k in page if k.rank == rank]
        if ids:
            rows[kind] = list(
                sources[kind][0].filter(pk__in=ids).annotate(
                    live_uid=F("card__uid"), live_title=F("card__title"),
                    live_archived_at=F("card__archived_at"),
                )
            )
    entries = build_entries(rows["move"], rows["gate"], rows["activity"], viewer)
    for kind, kind_rows in rows.items():
        for row in kind_rows:
            entries[kind, row.pk]["card"] = _entry_card(row)

    # A row purged between the two reads is skipped; the cursor still holds.
    results = [entries[key] for k in page if (key := (KINDS[k.rank], k.pk)) in entries]
    return results, encode_cursor(page[-1]) if len(keys) > limit else None

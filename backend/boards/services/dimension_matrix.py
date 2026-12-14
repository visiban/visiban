"""The dimension matrix read: one row per card, one cell per dimension (#2652).

``GET /api/v1/boards/{id}/dimension-matrix/`` serves the matrix view (#1924)
on boards with 500+ cards and 12+ dimension fields. Card filtering is
client-side everywhere else, which cannot hold here:

* a sort ("Security review, oldest in state first") must be the same order on
  page 1 and page 11, so the whole filtered set is ordered on the server;
* the header counts ("12 open, 20 done, 5 n/a, 3 not set") and the group
  headers ("4 of 10 not ready") cover every card that matches the filters,
  not just the loaded page.

So the whole filtered set is read in a fixed number of queries (cards, their
dimension values, their plans, plus the board's dimension fields, columns,
lanes, lane exceptions and entry requirements) and ordered, counted and
grouped in Python. A board's live cards are bounded, so this is linear in
cards x dimensions; only the page is serialized. The query count does not
depend on the page size or the number of cards (pinned by a query-count test).

Resolution vocabulary (the #2653 Resolution filter's, so a link means the same
thing in Cards and Matrix): ``open``, ``not_set``, ``done``,
``not_applicable``. A swimlane's not-applicable exception
(``SwimlaneTrackException``) comes first: the cell reads ``not_applicable``
with ``lane_rule: true`` and keeps the card's own ``value``. A value whose
choice has no mapped resolution (or a choice since removed) is ``open``.
"""

import base64
import bisect
import binascii
import json
from datetime import datetime, timedelta, timezone as dt_timezone

from django.db.models import BooleanField, Count, Exists, ExpressionWrapper, OuterRef, Q
from django.utils import timezone
from rest_framework.fields import DateTimeField

from visiban.exceptions import INVALID_QUERY_PARAM, CodedValidationError

from ..models import (
    Card, CardDimensionPlan, CardParentLink, Column, ColumnEntryRequirement, CustomFieldDefinition,
    CustomFieldSet, CustomFieldValue, Swimlane, SwimlaneTrackException,
)
from ..card_signals import blocked_q, overdue_signal_q, planned_link_exists, signal_today
from . import entry_requirements
from .staleness import board_stale_days

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200
#: The most ids one list parameter accepts. A board has far fewer columns,
#: lanes, labels and dimension fields; the cap only bounds parsing.
_MAX_LIST = 100
_MAX_ID_DIGITS = 18
_CURSOR_MAX_LENGTH = 512

RESOLUTIONS = ("open", "not_set", "done", "not_applicable")
#: ``sort=<id>:state`` order (#1924): not set, open, done, not applicable.
_STATE_RANK = {"not_set": 0, "open": 1, "done": 2, "not_applicable": 3}
#: ``counts`` keys per resolution (the issue's header segments).
_COUNT_KEY = {"open": "open", "not_set": "unset", "done": "done", "not_applicable": "na"}
GROUPS = ("none", "column", "lane")
#: #3075 — the Filter panel's Due date presets (``FilterState.dueDate``).
DUE_PRESETS = ("overdue", "today", "this_week", "none")
PLANNED_MODES = ("hide", "only")
JOINS = ("and", "or")
LABEL_MATCHES = ("any", "all")
SORT_MODES = ("age", "state")
SORT_KEYWORDS = ("attention", "sitting")

_EPOCH = datetime(1970, 1, 1, tzinfo=dt_timezone.utc)
_DAY = timedelta(days=1)
_datetime = DateTimeField()


def _bad(message):
    return CodedValidationError(INVALID_QUERY_PARAM, message)


def _micros(moment):
    return (moment - _EPOCH) // timedelta(microseconds=1)


# ---------------------------------------------------------------------------
# Query parameters
# ---------------------------------------------------------------------------

def _parse_id(raw, name):
    raw = raw.strip()
    if not raw.isascii() or not raw.isdigit() or len(raw) > _MAX_ID_DIGITS:
        raise _bad(f"{name} must be a list of ids.")
    return int(raw)


def _id_list(params, name, *, allow_none=False):
    """A comma list (or repeated parameter) of ids; None when absent.

    Present but empty is a 400, never "no filter": a client that sends
    ``column=`` meant something, and silently widening it is fail-open.
    """
    if name not in params:
        return None
    parts = [p for raw in params.getlist(name) for p in raw.split(",")]
    if not parts or len(parts) > _MAX_LIST or any(not p.strip() for p in parts):
        raise _bad(f"{name} must be a list of ids.")
    out = set()
    for p in parts:
        if allow_none and p.strip() == "none":
            out.add(None)
        else:
            out.add(_parse_id(p, name))
    return out


def _dimension_ids(params, name, dims_by_id):
    ids = _id_list(params, name)
    if ids is None:
        return None
    unknown = ids - dims_by_id.keys()
    if unknown:
        # #1075: an unknown field id is a 400, never ignored.
        raise _bad(f"{name} names a field that is not a dimension field of this board.")
    return ids


MAX_SEARCH_LENGTH = 200


def parse_params(params, *, dims, search=""):
    """The validated matrix request, or a 400 ``invalid_query_param``.

    ``dims`` is :func:`board_dimensions` for the board; every field id in
    ``dims``, ``sort``, ``seg``, ``unassigned`` and ``stale`` must be one of
    them (#1075), so a typo is a 400 rather than a filter that filters nothing.
    """
    dims_by_id = {d.pk: d for d in dims}
    if len(search) > MAX_SEARCH_LENGTH:
        raise _bad(f"search must be at most {MAX_SEARCH_LENGTH} characters.")
    out = {"search": search, "_dims": dims}

    if "dims" in params:
        raw_parts = [p for raw in params.getlist("dims") for p in raw.split(",")]
        if not raw_parts or len(raw_parts) > _MAX_LIST or any(not p.strip() for p in raw_parts):
            raise _bad("dims must be a list of dimension field ids.")
        dims = []
        for p in raw_parts:
            fid = _parse_id(p, "dims")
            if fid not in dims_by_id:
                raise _bad("dims names a field that is not a dimension field of this board.")
            if fid not in dims:
                dims.append(fid)
        out["dims"] = dims
    else:
        out["dims"] = list(dims_by_id)

    sort = params.get("sort")
    out["sort"] = None
    if sort is not None:
        if sort in SORT_KEYWORDS:
            out["sort"] = (sort, None)
        else:
            fid_raw, sep, mode = sort.partition(":")
            if not sep or mode not in SORT_MODES:
                raise _bad("sort must be <field_id>:age, <field_id>:state, attention or sitting.")
            fid = _parse_id(fid_raw, "sort")
            if fid not in dims_by_id:
                raise _bad("sort names a field that is not a dimension field of this board.")
            out["sort"] = (mode, fid)

    group = params.get("group", "none")
    if group not in GROUPS:
        raise _bad("group must be none, column or lane.")
    out["group"] = group

    seg = {}
    for raw in params.getlist("seg") if "seg" in params else []:
        fid_raw, sep, res_raw = raw.partition(":")
        if not sep or not res_raw:
            raise _bad("seg must be <field_id>:<resolution>[,<resolution>].")
        fid = _parse_id(fid_raw, "seg")
        if fid not in dims_by_id:
            raise _bad("seg names a field that is not a dimension field of this board.")
        if fid in seg:
            raise _bad("seg names the same field twice.")
        resolutions = res_raw.split(",")
        if any(r not in RESOLUTIONS for r in resolutions):
            raise _bad(f"seg resolutions must be from {list(RESOLUTIONS)}.")
        seg[fid] = frozenset(resolutions)
    if len(seg) > _MAX_LIST:
        raise _bad("seg names too many fields.")
    out["seg"] = seg
    out["unassigned"] = _dimension_ids(params, "unassigned", dims_by_id) or set()
    out["stale"] = _dimension_ids(params, "stale", dims_by_id) or set()

    # #2746: "cards with an outstanding check" — any SHOWN dimension still open or not set.
    outstanding = params.get("outstanding")
    if outstanding is not None and outstanding not in ("true", "false", "1", "0"):
        raise _bad("outstanding must be true or false.")
    out["outstanding"] = outstanding in ("true", "1")

    out["column"] = _id_list(params, "column")
    out["lane"] = _id_list(params, "lane")
    out["label"] = _id_list(params, "label")
    out["assignee"] = _id_list(params, "assignee", allow_none=True)
    if "priority" in params:
        priorities = {p for raw in params.getlist("priority") for p in raw.split(",")}
        if not priorities or not priorities <= set(Card.Priority.values):
            raise _bad(f"priority must be a list from {sorted(Card.Priority.values)}.")
        out["priority"] = priorities
    else:
        out["priority"] = None

    # #3075 — the rest of the Filter panel, each additive and optional; absent means no filter.
    out["due"] = _choice(params, "due", DUE_PRESETS)
    out["due_from"] = _date(params, "due_from")
    out["due_to"] = _date(params, "due_to")
    out["blocked"] = _bool(params, "blocked")
    out["planned"] = _choice(params, "planned", PLANNED_MODES)
    # ``join=or``: the Filter panel's card dimensions (assignee, label, priority, blocked, planned,
    # due date and each dimension field's Resolution / Unassigned / Stale) match when ANY does (#1309).
    # Search, column, lane and ``outstanding`` always narrow, as on the board.
    out["join"] = _choice(params, "join", JOINS) or "and"
    # ``label`` has always matched a card with ANY of the labels, so absent stays "any" (API
    # compatibility); the Filter panel sends ``label_match=all`` unless its labels match any (#3048).
    out["label_match"] = _choice(params, "label_match", LABEL_MATCHES) or "any"

    raw_size = params.get("page_size")
    if raw_size is None:
        out["page_size"] = DEFAULT_PAGE_SIZE
    else:
        if not (raw_size.isascii() and raw_size.isdigit() and len(raw_size) <= 4
                and 1 <= int(raw_size) <= MAX_PAGE_SIZE):
            raise _bad(f"page_size must be between 1 and {MAX_PAGE_SIZE}.")
        out["page_size"] = int(raw_size)
    out["cursor"] = params.get("cursor")
    return out


def _choice(params, name, allowed):
    """One of ``allowed``, None when absent; any other value (empty included) is a 400 (#1075)."""
    if name not in params:
        return None
    value = params.get(name)
    if value not in allowed:
        raise _bad(f"{name} must be one of {list(allowed)}.")
    return value


def _bool(params, name):
    value = _choice(params, name, ("true", "false", "1", "0"))
    return value in ("true", "1")


def _date(params, name):
    """A ``YYYY-MM-DD`` date, None when absent; anything else is a 400."""
    if name not in params:
        return None
    raw = params.get(name) or ""
    try:
        if len(raw) != 10:
            raise ValueError
        return datetime.strptime(raw, "%Y-%m-%d").date()
    except ValueError:
        raise _bad(f"{name} must be a date (YYYY-MM-DD).") from None


def _card_dimension_qs(p):
    """The Filter panel's card dimensions the request names, one ``Q`` each (#3075).

    Joined by ``p["join"]`` with each other and with the dimension fields' filters. The rules are the
    board's own (``utils/filterCards.ts``): overdue is the shared #2313 rule (instance date, open cards,
    planned children excluded). The ``today`` and ``this_week`` presets read the plain due date against
    the instance's date; the web app does not send them, because the board reads those two against the
    viewer's date, and sends ``due_from`` / ``due_to`` built from it instead. The Custom range compares
    plain dates, no time zone involved; blocked is ``card_signals.blocked_q`` (manual or an active blocker).
    """
    qs = []
    if p["assignee"] is not None:
        ids = {a for a in p["assignee"] if a is not None}
        q = Q(assignee_id__in=ids)
        if None in p["assignee"]:
            q |= Q(assignee__isnull=True)
        qs.append(q)
    if p["priority"] is not None:
        qs.append(Q(priority__in=p["priority"]))
    if p["label"] is not None:
        through = Card.labels.through
        if p["label_match"] == "all":
            q = Q()
            for label_id in sorted(p["label"]):
                q &= Q(Exists(through.objects.filter(card_id=OuterRef("pk"), label_id=label_id)))
        else:
            q = Q(Exists(through.objects.filter(card_id=OuterRef("pk"), label_id__in=p["label"])))
        qs.append(q)
    if p["blocked"]:
        qs.append(blocked_q())
    if p["planned"] == "only":
        qs.append(Q(planned_link_exists()))
    elif p["planned"] == "hide":
        qs.append(~Q(planned_link_exists()))
    # A preset and the Custom range are one dimension, as in the Filter panel.
    if p["due"] is not None or p["due_from"] is not None or p["due_to"] is not None:
        today = signal_today()
        q = Q()
        if p["due"] == "overdue":
            q &= overdue_signal_q(today)
        elif p["due"] == "today":
            q &= Q(due_date=today)
        elif p["due"] == "this_week":
            q &= Q(due_date__gte=today, due_date__lt=today + 7 * _DAY)
        elif p["due"] == "none":
            q &= Q(due_date__isnull=True)
        if p["due_from"] is not None:
            q &= Q(due_date__gte=p["due_from"])
        if p["due_to"] is not None:
            q &= Q(due_date__lte=p["due_to"])
        qs.append(q)
    return qs


def encode_cursor(key):
    return base64.urlsafe_b64encode(json.dumps(list(key), separators=(",", ":")).encode()).decode().rstrip("=")


def decode_cursor(raw, length):
    """The sort key a cursor names, or a 400. Untrusted input: only a list of
    ``length`` plain integers is accepted. It only positions the caller inside
    rows already computed for them."""
    bad = _bad("cursor is not a valid cursor.")
    if not raw or len(raw) > _CURSOR_MAX_LENGTH:
        raise bad
    try:
        value = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise bad from None
    if not isinstance(value, list) or len(value) != length or any(type(v) is not int for v in value):
        raise bad
    return tuple(value)


# ---------------------------------------------------------------------------
# The read
# ---------------------------------------------------------------------------

def board_dimensions(board):
    """The board's dimension fields in field order (one query)."""
    return list(
        CustomFieldDefinition.objects.filter(board_id=board.pk, is_dimension=True)
        .order_by("position", "pk").only("pk", "choice_resolutions", "field_type", "field_set_id")
    )


def _cell_resolution(value, choice_resolutions, lane_na):
    if lane_na:
        return "not_applicable"
    if value is None or value == "":
        return "not_set"
    mapped = (choice_resolutions or {}).get(value)
    if mapped == "satisfied":
        return "done"
    if mapped == "not_applicable":
        return "not_applicable"
    return "open"


def _requirements(board, dims_by_id):
    """Per column, the entry requirements that name a dimension field, with the
    lanes they apply in (None: every lane). Two queries at most."""
    rows = list(
        ColumnEntryRequirement.objects.filter(
            column__board_id=board.pk, field_definition_id__in=list(dims_by_id),
        ).order_by("position", "pk").values_list(
            "column_id", "field_definition_id", "operator", "operand",
            "field_definition__field_set_id", "field_definition__field_set__scope",
        )
    )
    scoped_sets = {set_id for *_x, set_id, scope in rows if set_id and scope == CustomFieldSet.Scope.SWIMLANES}
    set_lanes = {}
    if scoped_sets:
        through = CustomFieldSet.swimlanes.through
        for set_id, lane_id in through.objects.filter(customfieldset_id__in=scoped_sets).values_list(
            "customfieldset_id", "swimlane_id",
        ):
            set_lanes.setdefault(set_id, set()).add(lane_id)
    by_column = {}
    for column_id, fid, operator, operand, set_id, scope in rows:
        lanes = set_lanes.get(set_id, set()) if set_id and scope == CustomFieldSet.Scope.SWIMLANES else None
        by_column.setdefault(column_id, []).append((fid, operator, operand, lanes))
    return by_column


def matrix_for_viewer(board, request_params):
    """The matrix read of ``board`` (#2652). The caller has authorized
    ``board`` for the requesting user (any role) and parsed ``request_params``
    with :func:`parse_params` against :func:`board_dimensions`.
    """
    p = request_params
    dims = p["_dims"]
    dims_by_id = {d.pk: d for d in dims}
    now = timezone.now()
    today = timezone.localdate()
    threshold = timedelta(days=board_stale_days(board))

    columns = list(Column.objects.filter(board_id=board.pk).order_by("position", "pk").values_list("pk", "position"))
    col_order = {pk: (pos, pk) for pk, pos in columns}
    lanes = list(Swimlane.objects.filter(board_id=board.pk).order_by("position", "pk").values_list("pk", "position"))
    lane_order = {pk: (pos, pk) for pk, pos in lanes}
    lane_na = set(
        SwimlaneTrackException.objects.filter(swimlane__board_id=board.pk, field_definition_id__in=list(dims_by_id))
        .values_list("swimlane_id", "field_definition_id")
    ) if dims_by_id else set()
    lane_na_by_lane = {}
    for lane_id, fid in lane_na:
        lane_na_by_lane.setdefault(lane_id, []).append(fid)
    reqs = _requirements(board, dims_by_id) if dims_by_id else {}
    col_ids = [pk for pk, _pos in columns]
    next_col = {pk: (col_ids[i + 1] if i + 1 < len(col_ids) else None) for i, pk in enumerate(col_ids)}

    from ..serializers import _annotate_column_entered_at

    cards = Card.objects.filter(board_id=board.pk, archived_at__isnull=True)
    if p["column"] is not None:
        cards = cards.filter(column_id__in=p["column"])
    if p["lane"] is not None:
        cards = cards.filter(swimlane_id__in=p["lane"])
    if p["search"]:
        cards = cards.filter(Q(title__ci_contains=p["search"]) | Q(description__ci_contains=p["search"]))
    seg, unassigned, stale = p["seg"], p["unassigned"], p["stale"]
    dim_qs = _card_dimension_qs(p)
    # #3075 — under ``join=or`` the dimension fields' filters (evaluated below, in Python) are
    # dimensions too, so the card dimensions cannot narrow the queryset by themselves: each row
    # carries whether ANY of them matched, in the same cards query (no extra query).
    field_dims = set(seg) | unassigned | stale
    any_join = p["join"] == "or"
    annotate_match = any_join and bool(dim_qs) and bool(field_dims)
    if dim_qs and not annotate_match:
        if any_join:
            either = Q()
            for q in dim_qs:
                either |= q
            cards = cards.filter(either)
        else:
            cards = cards.filter(*dim_qs)
    row_fields = ["pk", "title", "column_id", "swimlane_id", "assignee_id", "priority", "due_date", "blocked_at",
                  "position", "_column_entered_at"]
    cards = _annotate_column_entered_at(cards)
    if annotate_match:
        either = Q()
        for q in dim_qs:
            either |= q
        cards = cards.annotate(_dim_match=ExpressionWrapper(either, output_field=BooleanField()))
        row_fields.append("_dim_match")
    card_rows = list(cards.values_list(*row_fields))

    values, plans = {}, {}
    if dims_by_id and card_rows:
        # Only the filtered cards' values and plans: a narrow filter on a big board
        # must not read every card's rows (#2652 perf). Same two queries either way.
        live = {"card_id__in": [row[0] for row in card_rows], "card__archived_at__isnull": True,
                "field_definition_id__in": list(dims_by_id)}
        for card_id, fid, value, changed in CustomFieldValue.objects.filter(**live).values_list(
            "card_id", "field_definition_id", "value", "value_changed_at",
        ):
            values[(card_id, fid)] = (value, changed)
        for card_id, fid, owner_id, target in CardDimensionPlan.objects.filter(**live).values_list(
            "card_id", "field_definition_id", "owner_id", "target_date",
        ):
            plans[(card_id, fid)] = (owner_id, target)

    entries = []
    for row in card_rows:
        card_id, title, column_id, lane_id, assignee_id, priority, due, blocked_at, position, entered = row[:10]
        # Under ``or`` with no card dimension in the request, only a dimension field can make a row match.
        card_dims_match = bool(row[10]) if annotate_match else (bool(dim_qs) and any_join)
        cells = {}
        attention = 0
        last_change = None
        for d in dims:
            fid = d.pk
            value, changed = values.get((card_id, fid), (None, None))
            on_lane = (lane_id, fid) in lane_na
            resolution = _cell_resolution(value, d.choice_resolutions, on_lane)
            owner_id, target = plans.get((card_id, fid), (None, None))
            pending = resolution in ("open", "not_set")
            # #2617 rule: open (or not set) and the plan's target date has passed.
            needs = bool(pending and target is not None and target < today)
            attention += needs
            # Age in state (#2651): a set value ages from its changed_at; an
            # unknown changed_at or a cleared value ages from the column visit.
            age_from = changed if value not in (None, "") and changed is not None else entered
            if changed is not None and (last_change is None or changed > last_change):
                last_change = changed
            cells[fid] = {
                "value": value if value not in (None, "") else None, "resolution": resolution,
                "changed_at": changed, "owner_id": owner_id, "target_date": target,
                "needs_attention": needs, "lane_rule": on_lane, "_age_from": age_from, "_pending": pending,
            }
        # Which filters this card fails; counts[f] ignores only f's own seg.
        failed = []
        for fid, wanted in seg.items():
            if cells[fid]["resolution"] not in wanted:
                failed.append(("seg", fid))
        for fid in unassigned:
            if not (cells[fid]["_pending"] and cells[fid]["owner_id"] is None):
                failed.append(("unassigned", fid))
        for fid in stale:
            age_from = cells[fid]["_age_from"]
            if not (cells[fid]["_pending"] and age_from is not None and now - age_from >= threshold):
                failed.append(("stale", fid))
        join_relax = ()
        if any_join and field_dims and failed:
            # #3075: any one dimension matching is enough; a field's own filters (seg, Unassigned,
            # Stale) are one dimension, met when none of them failed for that field.
            failed_fields = {fid for _kind, fid in failed}
            if card_dims_match or field_dims - failed_fields:
                failed = []
            else:
                # counts[f] still ignores f's own seg under ``or``: this card would match if f's seg
                # let its resolution through and f's other filters (Unassigned, Stale) held, so the
                # header can show every segment, as it does under ``and``.
                other_failed = {fid for kind, fid in failed if kind != "seg"}
                join_relax = tuple(fid for fid in seg if fid not in other_failed)
                failed = [("join", None)]
        if p["outstanding"] and not any(cells[fid]["_pending"] for fid in p["dims"]):
            failed.append(("outstanding", None))
        sitting_from = last_change or entered
        entries.append({
            "id": card_id, "title": title, "column": column_id, "swimlane": lane_id,
            "assignee": assignee_id, "priority": priority, "due_date": due, "blocked_at": blocked_at,
            "column_entered_at": entered, "needs_attention": attention,
            "sitting_days": (now - sitting_from) // _DAY if sitting_from is not None else None,
            "_sitting_from": sitting_from, "_position": position, "_failed": failed, "_join_relax": join_relax,
            "cells": cells,
        })

    def _unmet(entry, column_id, fid=None):
        """Whether ``entry`` fails a dimension requirement of ``column_id``
        (only those on ``fid`` when given), in its own lane."""
        for req_fid, operator, operand, req_lanes in reqs.get(column_id, ()):
            if fid is not None and req_fid != fid:
                continue
            if req_lanes is not None and entry["swimlane"] not in req_lanes:
                continue
            # Every board dimension has a cell (``dims`` limits the output only).
            cell = entry["cells"][req_fid]
            d, v, on_lane = dims_by_id[req_fid], cell["value"], cell["lane_rule"]
            if not entry_requirements.condition_met(
                operator=operator, operand=operand, field_type=d.field_type, value=v,
                choice_resolutions=d.choice_resolutions, lane_not_applicable=on_lane,
            ):
                return True
        return False

    matched = [e for e in entries if not e["_failed"]]
    counts = {fid: {"open": 0, "done": 0, "na": 0, "unset": 0} for fid in p["dims"]}
    for e in entries:
        failed = e["_failed"]
        if not failed:
            for fid in p["dims"]:
                counts[fid][_COUNT_KEY[e["cells"][fid]["resolution"]]] += 1
        elif len(failed) == 1 and failed[0][0] == "seg" and failed[0][1] in counts:
            fid = failed[0][1]
            counts[fid][_COUNT_KEY[e["cells"][fid]["resolution"]]] += 1
        elif failed == [("join", None)]:
            for fid in e["_join_relax"]:
                if fid in counts:
                    counts[fid][_COUNT_KEY[e["cells"][fid]["resolution"]]] += 1

    group = p["group"]
    groups = []
    if group != "none":
        order = columns if group == "column" else lanes
        tally = {pk: {"total": 0, "not_ready": 0, "fields": set()} for pk, _pos in order}
        for e in matched:
            t = tally.get(e["column"] if group == "column" else e["swimlane"])
            if t is None:
                continue
            t["total"] += 1
            nxt = next_col.get(e["column"])
            if nxt is not None and _unmet(e, nxt):
                t["not_ready"] += 1
                # #2746: name the dimensions behind it ("needs Technical fit"), shown dimensions only.
                if group == "column":
                    t["fields"].update(fid for fid in p["dims"] if _unmet(e, nxt, fid))
        for pk, _pos in order:
            g = {"key": pk, "total": tally[pk]["total"], "not_ready": tally[pk]["not_ready"]}
            if group == "column":
                g["not_ready_field_ids"] = [fid for fid in p["dims"] if fid in tally[pk]["fields"]]
                g["next_column_id"] = next_col.get(pk)
            else:
                g["not_applicable_field_ids"] = sorted(lane_na_by_lane.get(pk, ()))
            groups.append(g)

    def sort_key(e):
        head = ()
        if group == "column":
            head = col_order.get(e["column"], (0, 0))
        elif group == "lane":
            head = lane_order.get(e["swimlane"], (0, 0))
        mode = p["sort"]
        middle = ()
        if mode is not None:
            kind, fid = mode
            if kind == "age":
                age_from = e["cells"][fid]["_age_from"]
                middle = (0, _micros(age_from)) if age_from is not None else (1, 0)
            elif kind == "state":
                middle = (_STATE_RANK[e["cells"][fid]["resolution"]],)
            elif kind == "attention":
                middle = (-e["needs_attention"],)
            else:  # sitting: longest since the last dimension change first
                sat = e["_sitting_from"]
                middle = (0, _micros(sat)) if sat is not None else (1, 0)
        # Stable tie-break on board order, then id: the cursor never skips or repeats.
        return (*head, *middle, *col_order.get(e["column"], (0, 0)), *lane_order.get(e["swimlane"], (0, 0)),
                e["_position"], e["id"])

    for e in matched:
        e["_key"] = sort_key(e)
    matched.sort(key=lambda e: e["_key"])
    if p["cursor"] is not None:
        after = decode_cursor(p["cursor"], _cursor_length(p))
        # ``matched`` is sorted by ``_key``, so the first row after the cursor is a bisect.
        keys = [e["_key"] for e in matched]
        matched_page = matched[bisect.bisect_right(keys, after):]
    else:
        matched_page = matched
    page = matched_page[: p["page_size"]]
    has_more = len(matched_page) > len(page)

    child_counts = {}
    if board.cards_can_have_children and page:
        child_counts = dict(
            CardParentLink.objects.filter(parent_id__in=[e["id"] for e in page], child__archived_at__isnull=True)
            .values("parent_id").annotate(n=Count("pk")).values_list("parent_id", "n")
        )

    rows = []
    for e in page:
        cells = {}
        for fid in p["dims"]:
            c = e["cells"][fid]
            blocks = None
            if c["_pending"]:
                # The nearest later column whose entry requirements this cell fails.
                for column_id in col_ids[col_ids.index(e["column"]) + 1:]:
                    if _unmet(e, column_id, fid):
                        blocks = column_id
                        break
            cells[str(fid)] = {
                "value": c["value"], "resolution": c["resolution"],
                "changed_at": _datetime.to_representation(c["changed_at"]) if c["changed_at"] else None,
                "owner_id": c["owner_id"],
                "target_date": c["target_date"].isoformat() if c["target_date"] else None,
                "needs_attention": c["needs_attention"], "lane_rule": c["lane_rule"],
                "blocks_column_id": blocks,
            }
        rows.append({
            "id": e["id"], "title": e["title"], "column": e["column"], "swimlane": e["swimlane"],
            "assignee": e["assignee"], "priority": e["priority"],
            "due_date": e["due_date"].isoformat() if e["due_date"] else None,
            "is_blocked": e["blocked_at"] is not None,
            "column_entered_at": (
                _datetime.to_representation(e["column_entered_at"]) if e["column_entered_at"] else None
            ),
            "needs_attention": e["needs_attention"], "sitting_days": e["sitting_days"],
            "child_count": child_counts.get(e["id"], 0) if board.cards_can_have_children else None,
            "dimensions": cells,
        })

    return {
        "dims": list(p["dims"]),
        "rows": rows,
        "counts": {str(fid): c for fid, c in counts.items()},
        "groups": groups,
        "total": len(matched),
        "next_cursor": encode_cursor(page[-1]["_key"]) if has_more else None,
    }


def _cursor_length(p):
    """The sort-key length a request's cursor must have, without a row to measure."""
    head = 0 if p["group"] == "none" else 2
    middle = 0
    if p["sort"] is not None:
        middle = 1 if p["sort"][0] in ("state", "attention") else 2
    return head + middle + 6

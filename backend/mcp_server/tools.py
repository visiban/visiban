"""MCP tool implementations.

Tools return plain Python dicts and take plain arguments — no MCP SDK types
appear here. The SDK-facing registration lives in :mod:`mcp_server.server`, so
an SDK API change is a one-file edit there rather than a rewrite of every tool
(#511). Later tool waves (#512 CRUD, #513 resources) add functions here and
register them there, and inherit authentication from the transport middleware
without writing any auth code of their own.

#512's six CRUD tools all reuse :mod:`boards.services.cards` for every write —
the role allow-list, WIP/weight enforcement, the ``CardMovement`` audit trail
and the deferred broadcast all live there, unchanged, exactly as the REST
``CardViewSet`` uses them (see ``boards/views/cards.py``). Nothing here
re-implements a card invariant; this module only translates MCP-shaped
arguments (a username, a label name, a bare ``card_id``) into what the service
functions and ``CardSerializer`` already expect, and translates the typed
errors in :mod:`boards.services.errors` back into a structured dict a caller
can branch on.

Error contract
--------------
Every tool that can fail *domain-wise* (a bad board id, a role that may not
write, a WIP limit, a validation failure) returns ``{"error": {"code": ...,
...}}`` as an ordinary return value — it does not raise. Raising would still
produce a `CallToolResult`, but the SDK's generic exception handling collapses
it to ``isError=True`` with only ``str(exception)`` as text and no
``structuredContent``, discarding every field (``wip_limit``,
``current_count``, ``current_version``, ...) a calling agent needs to act on
the failure. A tool's success payload is therefore ALWAYS a list or a plain
dict that carries no top-level ``"error"`` key, and a failure is ALWAYS a dict
with exactly that key.

On the wire (#2004, verified on mcp 2.3.0), ``server._as_tool_result`` turns
that returned error dict into ``isError=true`` with the dict unchanged under
``structuredContent.result`` and as the JSON text block; a success is
``isError=false``. Before #2004 an error went out as ``isError=false``; it
changed before 1.2 GA, the first release in which MCP is public. The envelope
is now part of the tools' public (agent-facing) shape, pinned by
test_mcp_crud.py's ``ToolResultEnvelopeTests``, so do not change it without a
major version bump.
"""
import datetime
import logging
import re

from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError as _DRFValidationError
from rest_framework.fields import DateTimeField as _DRFDateTimeField

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Card, CardMovement, Column, ComputedValueDefinition, Label, SubColumn,
    Swimlane,
)
from boards.permissions import (
    GROUP_ANCESTOR_SELECT_RELATED, SITE_ADMIN, get_board_role, get_board_roles,
)
from boards.serializers import (
    BlockCardSerializer, CardChecklistSerializer, CardMovementSerializer, CardSerializer,
    ColumnEntryRequirementSerializer, ComputedValueDefinitionSerializer, SubColumnSerializer, UnblockCardSerializer,
    _board_health_start, _card_checklist_items, _card_dimension_plans, _card_queryset,
    dimension_plans_prefetch, entry_requirements_prefetch,
)
from boards.services import cards as card_services
from boards.services import computed_values
from boards.services import flow_metrics, forecast
from boards.services.class_limits import active_class_limits
from boards.services.entry_requirements import warn_record_items
from boards.services.analytics_admission import AnalyticsBusy, AnalyticsTimedOut, AnalyticsTooLarge, analytics_slot
from groups.health import build_health_map, resolve_health_origin, valid_health_status
from boards.services.errors import (
    BoardNotFound, CardNotFound, CardServiceError,
)
from boards.sub_column_split import wait_sub_column_index
from boards.utils import assignable_ids_for
from boards.views._helpers import (
    _count_subquery, card_payload_context, fetch_page_and_total, get_accessible_boards_queryset,
    render_card_payloads,
)
from visiban.parsers import first_lone_surrogate
from visiban.request_shape import MAX_DB_INT, MAX_OFFSET

from .context import get_current_user

logger = logging.getLogger(__name__)


def _rest_datetime(value):
    """A datetime as the REST serializers render it (``Z`` suffix), or ``None``."""
    return None if value is None else _DRFDateTimeField().to_representation(value)


def _board_health_payload(board, health_map=None):
    """The four read-only board health keys (#2249), shared by ``list_boards``
    and the ``board://`` snapshot so both match the REST board serializer."""
    # A computed value only counts while auto health is on, as in
    # ``HealthStatusFieldsMixin._computed`` (#2245).
    computed = board.computed_health_status if board.health_auto_enabled else None
    start = _board_health_start(board)
    if health_map is None:
        health_map = {} if (
            valid_health_status(board.health_status) or valid_health_status(computed)
        ) else build_health_map([start])
    effective, source, origin = resolve_health_origin(
        board.health_status, start[1], health_map, computed,
    )
    return {
        "health_status": board.health_status,
        "effective_health_status": effective,
        "health_status_source": (
            None if source is None else {
                "id": source["id"],
                "name": source["name"],
                "changed_at": _rest_datetime(source["changed_at"]),
                # #2250: the REST shape, always withheld here. MCP has no
                # per-source-group access decision, and a note is more
                # sensitive than the enum, so the detail never rides MCP.
                "changed_by": None,
                "note": None,
            }
        ),
        "health_status_origin": origin,
    }


def _serialize_board(board, role, health_map=None):
    """Shape one board for the MCP wire format.

    ``id`` is the integer pk, matching how the REST API addresses boards, so a
    future write tool (#512) can reuse the identifier a caller already holds.

    The three health fields (#2249) are read-only and sent to every role, as
    ``BoardSerializer`` serves them to every member over REST. ``health_map``
    is the batch ancestor map ``list_boards`` builds once; when absent the
    resolver builds one for this board alone.
    """
    return {
        "id": board.id,
        "uid": board.uid,
        "name": board.name,
        "description": board.description,
        "role": role,
        "column_count": board._column_count,
        "swimlane_count": board._swimlane_count,
        "card_count": board._card_count,
        "created_at": board.created_at.isoformat(),
        "updated_at": board.updated_at.isoformat(),
        **_board_health_payload(board, health_map),
    }


def list_boards():
    """Return every board the authenticated MCP caller can access.

    The access rule is ``BoardViewSet.get_queryset()``'s, taken from the same
    shared ``get_accessible_boards_queryset()`` — ownership, direct membership,
    group-inherited access, and the site-admin bypass — rather than the
    narrower "has a BoardMembership row" reading. A board a user can open in the web UI but which the tool omits
    would be silently invisible to an AI agent acting on their behalf, which is
    a correctness bug, not a conservative default.

    ``role`` is therefore the *effective* role from ``get_board_role()``, not a
    raw ``BoardMembership.role`` column: it is ``"admin"`` for an owner with no
    membership row, the inherited role for group-derived access, and
    ``"site_admin"`` for a user with ``can_access_all_content``.
    """
    user = get_current_user()

    qs = get_accessible_boards_queryset(user)

    # Correlated per-board subqueries, not Count() over columns/swimlanes/cards.
    # Those are three INDEPENDENT one-to-many children of Board, so joining them
    # side by side multiplies rows (columns x swimlanes x cards per board) before
    # aggregation; distinct=True kept the values right but not the cost (#1768,
    # same class as #1723). Each count is computed independently instead.
    # card_count excludes archived cards to match the count the REST board list
    # reports.
    qs = qs.select_related(GROUP_ANCESTOR_SELECT_RELATED).annotate(
        _column_count=_count_subquery(Column),
        _swimlane_count=_count_subquery(Swimlane),
        _card_count=_count_subquery(Card, Q(archived_at__isnull=True)),
    )

    boards = list(qs)

    # One shared bulk resolver, fixed two queries for the whole batch. This used
    # to be a local re-implementation of get_board_role()'s precedence ladder,
    # carrying a "must be kept in step with it" comment — which #1107 replaced
    # with boards.permissions.get_board_roles() so there is only one copy of the
    # rules to keep in step with anything.
    roles = get_board_roles(user, boards)

    # One ancestor map for every board still needing a group walk (#2249):
    # at most one query for the whole list, whatever its length.
    health_map = build_health_map(
        _board_health_start(b) for b in boards
        if not valid_health_status(b.health_status)
        and not (b.health_auto_enabled and valid_health_status(b.computed_health_status))
    )

    results = []
    for board in boards:
        role = roles[board.id]
        if role is None:
            # Defense in depth: get_accessible_boards_queryset() admits a board
            # exactly when get_board_role() returns a role, so this should not
            # occur. If the two ever disagree, the role resolver wins and the
            # board is omitted rather than reported with a null role.
            continue
        results.append(_serialize_board(board, role, health_map))
    return results


# ---------------------------------------------------------------------------
# Shared board/card resolution (#512)
#
# Every read and write tool below resolves a board (or a card, deriving its
# board) and the caller's role on it before doing anything else. Centralized
# here so the IDOR posture — "board/card does not exist" and "board/card
# exists but the caller has no access" produce the IDENTICAL error — cannot
# drift per tool, matching the pattern boards.services.cards._board_scoped()
# already uses for column/swimlane lookups.
# ---------------------------------------------------------------------------

_ADMIN_ROLES = (BoardMembership.Role.ADMIN, SITE_ADMIN)


def _resolve_board(user, board_id):
    """Resolve *board_id* for the current MCP caller.

    Raises :class:`~boards.services.errors.BoardNotFound` both when the board
    does not exist and when it exists but ``user`` has no role on it — a
    probing client must not be able to tell those apart (IDOR).
    """
    try:
        board = Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).get(pk=board_id)
    except Board.DoesNotExist:
        raise BoardNotFound() from None
    role = get_board_role(user, board)
    if role is None:
        raise BoardNotFound() from None
    return board, role


def _resolve_board_for_card(user, card_id):
    """Resolve a card's board and the caller's role on it, from ``card_id`` alone.

    ``card_id`` is the only identifier ``move_card``/``update_card``/
    ``archive_card`` take — there is no accompanying ``board_id`` a caller
    could (correctly or maliciously) pair it with. The board is therefore
    derived from the card row itself, never trusted from the caller, and the
    same access check every other tool uses is applied to it (hard constraint,
    #512: "resolve and authorize the board first, do not trust a caller-
    supplied pairing").

    Returns ``(board, role, card)`` — the card is already fetched here so
    callers that don't need a row lock (``update_card``, ``archive_card``)
    never issue a second query for it. ``move_card`` still re-reads the card
    and locks it inside the service, as it must.

    A nonexistent card and a card on a board the caller cannot see return the
    identical error (reusing ``CardNotFound``, whose own docstring states this
    same guarantee) so a client cannot use the response to enumerate ids on
    boards it cannot see.
    """
    try:
        card = Card.objects.select_related(
            "board", f"board__{GROUP_ANCESTOR_SELECT_RELATED}",
        ).get(pk=card_id)
    except Card.DoesNotExist:
        raise CardNotFound() from None
    role = get_board_role(user, card.board)
    if role is None:
        raise CardNotFound() from None
    return card.board, role, card


# ---------------------------------------------------------------------------
# Errors (#512)
# ---------------------------------------------------------------------------

class ValidationFailed(Exception):
    """A translated MCP argument failed validation before reaching a service.

    Carries a plain ``{field: [messages]}`` dict — the same shape DRF's
    ``ValidationError`` normalizes to below — so ``_error_payload`` can render
    both through one code path.
    """

    def __init__(self, errors):
        self.errors = errors
        super().__init__(str(errors))


# Card-service error classes whose `.body()` carries no `code` key by design
# (see boards/services/errors.py — the omission is a frozen REST contract for
# some of these). MCP callers get a `code` on every error regardless, since
# there is no HTTP status code for them to branch on instead; this table
# supplies the ones already-coded errors don't need (their own `code` in
# `.body()` wins: the lookup below only runs when it is absent).
_ERROR_CODES = {
    "NotPermitted": "permission_denied",
    "BoardNotFound": "board_not_found",
    "CardNotFound": "card_not_found",
    "ColumnNotFound": "column_not_found",
    "SwimlaneNotFound": "swimlane_not_found",
    "CardCreationNotAllowed": "card_creation_not_allowed",
    "InvalidVersion": "invalid_version",
    "InvalidPosition": "invalid_position",
    "ForceNotPermitted": "force_not_permitted",
    # #1923: not reachable while MCP stays force-less; mapped so a future
    # override argument cannot fall back to internal_error.
    "OverrideReasonRequired": "override_reason_required",
    "InvalidOverrideReason": "invalid_override_reason",
    "ObjectNotFound": "object_not_found",
}

# Wire code for a CardServiceError subclass that has neither a ``code`` in its
# ``body()`` nor an ``_ERROR_CODES`` entry. The old fallback put the CamelCase
# Python class name on the wire, which would have frozen an implementation
# detail into the public code vocabulary (#1953). A generic snake_case code
# keeps the contract valid, and the log line plus the exhaustive test in
# mcp_server/tests/test_error_codes.py make the omission loud without turning
# an agent-facing error result into a crash.
_FALLBACK_ERROR_CODE = "internal_error"


def _normalize_drf_errors(detail):
    """Recursively turn DRF's ErrorDetail-laden validation detail into plain JSON.

    ``ErrorDetail`` is a ``str`` subclass so it serializes fine on its own, but
    nested dicts/lists of it are not automatically plain — normalizing here
    means the MCP error payload is guaranteed built only of dict/list/str.
    """
    if isinstance(detail, dict):
        return {k: _normalize_drf_errors(v) for k, v in detail.items()}
    if isinstance(detail, list):
        return [_normalize_drf_errors(v) for v in detail]
    return str(detail)


def _error_payload(exc):
    """Render any caught tool-domain exception as the tools' one error shape.

    See the module docstring's "Error contract" section — this is the single
    place that shape is built, so every tool's failures look the same.
    """
    if isinstance(exc, _DRFValidationError):
        return {"error": {"code": "validation_error", "errors": _normalize_drf_errors(exc.detail)}}
    if isinstance(exc, ValidationFailed):
        return {"error": {"code": "validation_error", "errors": exc.errors}}
    body = dict(exc.body())
    if "code" not in body:
        code = _ERROR_CODES.get(type(exc).__name__)
        if code is None:
            logger.error(
                "MCP tool error %s has no wire code; add it to _ERROR_CODES "
                "and docs/api/mcp.md",
                type(exc).__name__,
            )
            code = _FALLBACK_ERROR_CODE
        body["code"] = code
    return {"error": body}


# ---------------------------------------------------------------------------
# Card field translation (#512)
#
# An MCP agent identifies a person by username and a label by name — it has
# no reason to know Visiban's internal primary keys, and giving it one would
# leak an internal identifier space to every connected agent for no benefit.
# Username, not email, because it is the identifier the REST user shape
# (``BoardUserSerializer``) already shows every board member, so accepting it
# here reveals nothing a member could not already read (#1671). This
# is the one place that translates the agent-facing vocabulary into the
# `assignee_id`/`label_ids` field names and ids `CardSerializer` expects, so
# every write tool gets the same resolution rule and the same errors: an
# unmatched name is a structured validation_error, never a raw
# DoesNotExist/500.
# ---------------------------------------------------------------------------

# One message for every way an assignee can fail to resolve: no such user, a
# user with no role on the board, a member whose role is not assignable
# (viewer), or a value that is not a username at all. Distinct wording per
# case would let a caller learn which of those holds for an arbitrary string.
_ASSIGNEE_NOT_FOUND = "No assignable board member has this username."


# Arguments a tool used to take and no longer declares, with the message a
# caller that still sends one gets back. `assignee_email` was the working
# `create_card`/`update_card` assignee argument in v1.2.0-beta.1; #1671
# replaced it with `assignee` (a username), and later pre-releases kept it
# declared only to reject it. It is gone from the input schema (#2004), but
# the SDK ignores an argument a tool does not declare, so without this check
# a stale client's call would succeed and silently drop the assignment.
# server.py passes the raw arguments mapping (which still includes undeclared
# keys) to `reject_removed_arguments`.
_REMOVED_ARGUMENTS = {
    "assignee_email": "This argument was replaced by `assignee` (a username).",
    # Not removed but never accepted (#2893): `next_action` is in the card shape,
    # so a client that sends the shape back would otherwise get a success with
    # nothing written. `set_dimension_plan` takes its own `next_action` and does
    # not run this check.
    "next_action": "This field is read-only over MCP; `create_card` and `update_card` do not take it.",
}


def reject_removed_arguments(arguments):
    """Return a ``validation_error`` payload if a removed argument was sent with a value, else None.

    Any non-null value is refused, including ``""``. An explicit ``null`` is
    ignored, exactly as the pre-releases that still declared the argument
    ignored it (``if assignee_email is not None``): a client that sends every
    optional field as ``null`` asked for nothing, so its call must not start
    failing.
    """
    errors = {
        name: [_REMOVED_ARGUMENTS[name]]
        for name in sorted(arguments)
        if name in _REMOVED_ARGUMENTS and arguments[name] is not None
    }
    if not errors:
        return None
    return _error_payload(ValidationFailed(errors))


def surrogate_errors(arguments):
    """Return ``{argument: [message]}`` for each argument holding a lone UTF-16 surrogate (#2085).

    ``"\\ud800"`` is valid JSON but decodes to a ``str`` that UTF-8 cannot
    encode, so psycopg raises ``UnicodeEncodeError`` at the first query that
    binds it (a lookup, an INSERT) and the call dies as an opaque server
    error. The SDK refuses it on its legacy transport only; the modern
    (``mcp-protocol-version: 2026-07-28``) transport decodes with stdlib
    ``json.loads`` and lets it through, and a ``labels`` value sent as a
    JSON-encoded string is decoded by the SDK after that. So the check lives
    here, at the one place every tool passes through (``server._throttled``),
    on the final argument values, nested lists and mappings included.
    """
    errors = {}
    for name, value in arguments.items():
        code_point = first_lone_surrogate(value)
        if code_point is not None:
            errors[name] = [f"Surrogate characters are not allowed: U+{code_point:X}."]
    return errors


def surrogate_refusal(arguments):
    """The ``validation_error`` payload for :func:`surrogate_errors`, or ``None``."""
    errors = surrogate_errors(arguments)
    return _error_payload(ValidationFailed(errors)) if errors else None


_NUL_MESSAGE = "Must not contain NUL (0x00) characters."


def _nul_errors(**values):
    """Return ``{field: [message]}`` for each string (or string in a list) holding a NUL.

    PostgreSQL cannot compare a NUL (0x00) in a text value: ``username__iexact``,
    ``name__in`` and the like raise ``DataError``, an unhandled 500 (#2033; the
    REST analogue is ``visiban.request_shape.query_text``, #1887). An argument
    that reaches an ORM lookup is therefore checked here, BEFORE the lookup, and
    refused in the tool's ordinary ``validation_error`` field-error shape.
    Callers must skip the lookup for any field this returns.
    """
    errors = {}
    for field, value in values.items():
        items = value if isinstance(value, (list, tuple)) else [value]
        if any(isinstance(item, str) and "\x00" in item for item in items):
            errors[field] = [_NUL_MESSAGE]
    return errors


def _assignable_member_id(assignable_ids, username, current_id=None):
    """The pk of the assignable board member named ``username``, or ``None``.

    The one username rule every MCP tool that names a person shares (#512,
    #1671): scoped first to *assignable_ids*, the people the caller may assign
    (``assignable_ids_for``) and the card's current assignee, THEN matched case-insensitively, so a
    user with no assignable role on this board never resolves, nor does a
    deactivated account unless it is *current_id*, the person already named.
    ``len != 1``
    rather than ``== 0`` keeps the uniform error even if the case-insensitive
    uniqueness rule were ever relaxed. The caller refuses NUL bytes first.
    """
    matches = list(
        User.objects.filter(
            Q(is_active=True) | Q(pk=current_id), pk__in=assignable_ids, username__iexact=username,
        ).values_list("pk", flat=True)[:2]
    )
    return matches[0] if len(matches) == 1 else None


def _translate_card_fields(board, assignable_ids, *, title=None, description=None, priority=None,
                            assignee=None, labels=None, due_date=None, current_assignee_id=None):
    """Build a CardSerializer-shaped dict from MCP-facing arguments.

    Only keys the caller actually supplied (non-``None``) are included, so
    this doubles as the ``submitted`` mapping ``update_card`` passes to
    ``boards.services.cards.update_card`` for its per-field activity diff.

    ``labels=[]`` (an explicit empty list, as opposed to omitted/``None``)
    clears every label — the same "empty means clear" convention
    ``boards.services.custom_fields`` uses. ``assignee=""`` likewise
    unassigns the card. Neither is exercised by ``create_card`` (there is
    nothing to clear on a new card), only by ``update_card``.

    ``assignee`` is a username, matched case-insensitively — the same rule
    as login, and unique under the ``unique_username_ci`` constraint, so it
    resolves to at most one user.

    Raises :class:`ValidationFailed` if a username or label name does not
    resolve — never lets a bare ``DoesNotExist`` escape.
    """
    data = {}
    # Refused before any lookup below; a field in here skips its lookup.
    errors = _nul_errors(assignee=assignee, labels=labels)

    if title is not None:
        data["title"] = title
    if description is not None:
        data["description"] = description
    if priority is not None:
        data["priority"] = priority
    if due_date is not None:
        data["due_date"] = due_date

    if assignee is not None and "assignee" not in errors:
        if assignee == "":
            data["assignee_id"] = None
        else:
            assignee_id = _assignable_member_id(assignable_ids, assignee, current_assignee_id)
            if assignee_id is not None:
                data["assignee_id"] = assignee_id
            else:
                errors["assignee"] = [_ASSIGNEE_NOT_FOUND]

    if labels is not None and "labels" not in errors:
        if labels:
            label_qs = list(Label.objects.filter(board=board, name__in=labels))
            found_names = {label.name for label in label_qs}
            missing = [name for name in labels if name not in found_names]
            if missing:
                errors["labels"] = [f"Unknown label(s) on this board: {', '.join(missing)}."]
            else:
                data["label_ids"] = [label.pk for label in label_qs]
        else:
            data["label_ids"] = []

    if errors:
        raise ValidationFailed(errors)
    return data


# ---------------------------------------------------------------------------
# Card representation (#512)
#
# One function, reused by list_cards/create_card/update_card/move_card, so the
# agent-facing card shape cannot drift between "a card I just listed" and "a
# card I just wrote" — the same worry CardServiceError's module docstring
# raises about REST response bodies, applied to the MCP side.
# ---------------------------------------------------------------------------

def _serialize_user(user):
    """Identify a user the way the REST API does for other board members.

    A subset of ``BoardUserSerializer`` (``accounts/serializers.py``), which
    every REST board payload embeds for assignees, movers, commenters and
    activity actors, and which carries no email. ``id`` and ``avatar_url``
    are left out: an agent has no use for an internal user id (see "Card
    field translation" above) or an avatar. A parity test in
    ``tests/test_mcp.py`` (``UserFieldParityTests``) pins every user-bearing
    key to that REST shape.
    """
    if user is None:
        return None
    return {"username": user.username, "display_name": user.display_name}


def _serialize_card(card):
    """The agent-facing card shape.

    ``uid`` (and the ``uid`` inside ``column``/``swimlane``) is the stable key
    REST, the WebSocket frames and the change feed already carry (#1974), so
    an agent can correlate an MCP card with a ``card.*`` event or a REST card;
    ``version`` is the optimistic-concurrency counter ``move_card``/
    ``update_card`` accept back. All are columns on rows every caller already
    fetches (the card, and its ``select_related`` column and swimlane), so
    they cost no query. Additive only: the integer ``id`` keys stay.
    """
    return {
        "id": card.id,
        "uid": card.uid,
        "version": card.version,
        "title": card.title,
        "description": card.description,
        # Next action (#2893), additive: a column on the card row, no query.
        "next_action": card.next_action,
        "priority": card.priority,
        "assignee": _serialize_user(card.assignee) if card.assignee_id else None,
        "labels": sorted(label.name for label in card.labels.all()),
        "column": {"id": card.column_id, "uid": card.column.uid, "name": card.column.name},
        "swimlane": {"id": card.swimlane_id, "uid": card.swimlane.uid, "name": card.swimlane.name},
        "due_date": card.due_date.isoformat() if card.due_date else None,
        "position": card.position,
        "created_at": card.created_at.isoformat(),
        "updated_at": card.updated_at.isoformat(),
        # Manual blocked state (#1149), additive: REST's field names, read
        # from columns on the card row, so no extra query.
        "blocked_at": card.blocked_at.isoformat() if card.blocked_at else None,
        "blocked_reason": card.blocked_reason,
        # "Waiting until" (#1842), additive: a column on the card row, no query.
        "blocked_until": card.blocked_until.isoformat() if card.blocked_until else None,
        # Gated stages (#1102), additive: how many sub-columns of its stage
        # the card has passed (0 outside a stage). A card column on the row, so
        # no extra query; pair it with list_columns' sub_columns for the range.
        "gates_passed": card.gates_passed,
        # Dimension plans (#2704), additive: one entry per planned dimension,
        # field identified by name (the set_dimension_plan argument) and owner
        # by username. Read from _card_queryset's parked prefetch, which joins
        # the owner and the definition, so no query per card or per plan.
        "dimension_plans": [_serialize_dimension_plan(plan) for plan in _card_dimension_plans(card)],
    }


def _serialize_dimension_plan(plan):
    definition = plan.field_definition
    return {
        "field": {"id": definition.id, "uid": definition.uid, "name": definition.name},
        "owner": _serialize_user(plan.owner) if plan.owner_id else None,
        "next_action": plan.next_action,
        "target_date": plan.target_date.isoformat() if plan.target_date else None,
        "updated_at": plan.updated_at.isoformat(),
    }


def _fetch_card_or_not_found(card):
    """Re-read ``card`` through the shared prefetch chain, or raise ``CardNotFound``.

    A hard delete can commit between the service's write and this re-read
    (#1585). A bare ``Card.DoesNotExist`` is not a ``CardServiceError``, so the
    tools' handlers would let it escape as an unhandled exception; ``CardNotFound``
    is, and renders as the tools' usual ``card_not_found`` error. Callers run
    inside the service's transaction, so the raise also rolls the write back.
    """
    try:
        return _card_queryset(Card.objects.filter(pk=card.pk)).get()
    except Card.DoesNotExist:
        raise CardNotFound() from None


class _BroadcastRender:
    """``render`` callbacks for the create/move/update tools (#1926).

    The card service calls ``render`` inside its transaction and uses what it
    returns twice: as the ``card.created``/``card.moved``/``card.updated``
    WebSocket frame and change-feed row, and as ``result.payload``. Over REST
    the two are deliberately the same dict, a ``CardSerializer`` card. These
    tools return their own documented shape (``_serialize_card``) instead, and
    passing a render that built it put that shape on the wire: ``column`` and
    ``swimlane`` as ``{id, name}`` objects, labels as names, and no ``uid``,
    ``version`` or ``blocker_count``. No web client could apply the frame.

    So each callback returns the payload the equivalent REST endpoint
    broadcasts, and parks the tool's own shape on ``tool_card`` /
    ``tool_movement`` for the tool to return. Both come from one re-fetch
    through ``_card_queryset`` inside the transaction, for the reason the
    service renders there at all: rendering after commit would cost a second
    multi-query fetch and let a concurrent writer land in between.

    The re-fetch is needed because the instance the service holds is not
    safe to serialize directly: ``move_card`` loads only
    ``select_related("column", "swimlane")`` and ``update_card``'s caller has
    whatever ``_resolve_board_for_card`` fetched, so serializing either would
    cost the avoidable queries ``boards.views.cards._refetch_card_data``
    exists to avoid on the REST side. Reusing ``_card_queryset`` is the same
    fix, rather than a parallel prefetch chain that could drift from it.
    """

    def __init__(self, board):
        self._board = board
        self.tool_card = None
        self.tool_movement = None

    def card(self, card):
        """``render`` for create and update: a ``CardSerializer`` card."""
        fresh = _fetch_card_or_not_found(card)
        self.tool_card = _serialize_card(fresh)
        return CardSerializer(fresh, context=card_payload_context(self._board)).data

    def moved(self, card, movement):
        """``render`` for move: ``{card, movement}``, as the REST move endpoint
        builds it; ``movement`` is absent for a same-cell reorder, as there."""
        data = {"card": self.card(card)}
        self.tool_movement = _serialize_movement(movement)
        if movement is not None:
            # Re-fetched with its relations loaded, as REST does, so
            # CardMovementSerializer issues no query per related field.
            try:
                movement = CardMovement.objects.select_related(
                    "moved_by", "card", "from_column", "to_column",
                    "from_swimlane", "to_swimlane",
                ).get(pk=movement.pk)
            except CardMovement.DoesNotExist:
                raise CardNotFound() from None
            data["movement"] = CardMovementSerializer(movement).data
        return data


def _serialize_movement(movement):
    if movement is None:
        return None
    return {
        "id": movement.id,
        "from_column": movement.from_column_name or None,
        "to_column": movement.to_column_name or None,
        "from_swimlane": movement.from_swimlane_name or None,
        "to_swimlane": movement.to_swimlane_name or None,
        # The write-time uid snapshots REST's CardMovementSerializer serves
        # under the same names (#1974). They survive a rename or delete of the
        # column/swimlane, which the names above do not. ``or None`` like the
        # names: a creation row has no "from", and a row whose FK was already
        # null when the uid columns were backfilled stores "".
        "from_column_uid": movement.from_column_uid or None,
        "to_column_uid": movement.to_column_uid or None,
        "from_swimlane_uid": movement.from_swimlane_uid or None,
        "to_swimlane_uid": movement.to_swimlane_uid or None,
        # The sub-column entered, named as of the move (#3709); null where the
        # column had none and on movements recorded before it.
        "to_sub_column": movement.to_sub_column_name,
        "moved_at": movement.moved_at.isoformat(),
        "moved_by": _serialize_user(movement.moved_by) if movement.moved_by_id else None,
        # Same as the REST field (#1675): the source file's username on a row
        # created by a board import with history, null otherwise.
        "imported_from_username": movement.imported_from_username,
        # Same as the REST field (#2655): the Warn record of an entry into a
        # ``warn`` column with unmet entry requirements, null otherwise.
        "entry_unmet": warn_record_items(movement.entry_unmet),
    }


def _serialize_label(label):
    return {"id": label.id, "uid": label.uid, "name": label.name, "color": label.color}


# `actor`/`author` use the same `_serialize_user` shape as `assignee` and
# `moved_by`, mirroring how `CardActivitySerializer`/`CardCommentSerializer`
# embed `BoardUserSerializer` on the REST side.
def _serialize_activity(activity):
    return {
        "id": activity.id,
        "event_type": activity.event_type,
        "from_value": activity.from_value,
        "to_value": activity.to_value,
        "actor": _serialize_user(activity.actor) if activity.actor_id else None,
        "created_at": activity.created_at.isoformat(),
        "imported_from_username": activity.imported_from_username,
        # Additive (#2199): see CardActivitySerializer.item_text.
        "item_text": activity.item_text,
        # Additive (#2594): see CardActivitySerializer.assigned_by.
        "assigned_by": _serialize_user(activity.assigned_by) if activity.assigned_by_id else None,
        # Additive (#2571): see CardActivitySerializer.column_name.
        "column_name": activity.column_name,
        # Additive (#1392): see CardActivitySerializer.value_type.
        "value_type": activity.value_type,
    }


def _serialize_comment(comment):
    return {
        "id": comment.id,
        "body": comment.body,
        # Additive (#2896): "plain" or "markdown"; inline images in a markdown
        # body are ``attachment:<id>`` references, never file URLs.
        "body_format": comment.body_format,
        "author": _serialize_user(comment.author) if comment.author_id else None,
        "created_at": comment.created_at.isoformat(),
        "updated_at": comment.updated_at.isoformat(),
        # Same as the REST field (#1702): the source's author name on an
        # imported comment, whose ``author`` is the importer; null otherwise.
        "imported_from_username": comment.imported_from_username,
        # Additive (#3136): when the author last edited it; null if never.
        "edited_at": comment.edited_at.isoformat() if comment.edited_at else None,
    }


def _serialize_checklist_item(item):
    # The REST serializer, not a hand-written shape (#445, security-invariants
    # Rule 10): MCP serves the same fields REST serves to the same roles, so a
    # field added to CardChecklistSerializer cannot be forgotten here. No
    # board context: assignee_id is write-only and absent from .data.
    return dict(CardChecklistSerializer(item).data)


# ---------------------------------------------------------------------------
# Read tools (#512) — all board roles
# ---------------------------------------------------------------------------

def _columns_payload(board):
    """Build the ``list_columns`` shape for an already-resolved *board*.

    Split out of ``list_columns`` so ``board_snapshot`` (#513) can reuse the
    identical query without re-resolving/re-authorizing the board a second
    time — a board snapshot composes this, ``_swimlanes_payload``, and
    ``_cards_page`` on ONE resolved board rather than calling three public
    tools that would each pay their own ``_resolve_board`` query.
    """
    columns = (
        Column.objects.filter(board=board)
        .annotate(_card_count=Count("cards", filter=Q(cards__archived_at__isnull=True)))
        .prefetch_related("sub_columns", entry_requirements_prefetch())
        .order_by("position")
    )
    return [
        {
            "id": c.id,
            "uid": c.uid,  # #1974: the key column_uid in WS/change-feed events names
            "name": c.name,
            "position": c.position,
            "color": c.color,
            "wip_limit": c.wip_limit,
            # #1101: the column's written entry criteria / definition of done,
            # or null. Advisory: no move is refused for it, so an agent that
            # moves cards should read it rather than expect a 409.
            "policy": c.policy,
            "card_count": c._card_count,
            # #1102: the stage's ordered sub-columns, [] on a plain column.
            # REST's shape, so `gates_passed` on a card (0..len-1) is readable.
            "sub_columns": SubColumnSerializer(c.sub_columns.all(), many=True).data,
            # #3493: whether the last of them is a work step, not a wait.
            "last_sub_column_is_work": c.last_sub_column_is_work,
            # #1103: {class name: limit}, only the limits that apply now ({} for
            # none). Checked as well as wip_limit while the board enforces WIP.
            "class_wip_limits": active_class_limits(board, c),
            # #1923: REST's shape. A move or create into the column can be
            # refused with entry_requirements_unmet (and MCP has no override,
            # so Block acts as Hard); read these first instead of finding out
            # from the refusal.
            "entry_enforcement": c.entry_enforcement,
            "entry_requirements": ColumnEntryRequirementSerializer(
                c.entry_requirements.all(), many=True,
            ).data,
        }
        for c in columns
    ]


def list_columns(*, board_id):
    """List a board's columns, ordered by position.

    Every board member (including collaborator/viewer) may call this — it is
    a read of board structure, not of any per-role-restricted data.
    """
    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
    except CardServiceError as exc:
        return _error_payload(exc)
    return _columns_payload(board)


def _swimlanes_payload(board, role):
    """Build the ``list_swimlanes`` shape for an already-resolved *board*/*role*.

    ``contact_email`` is admin/site_admin-only, matching
    ``SwimlaneSerializer``/``SwimlaneAdminSerializer``'s existing split
    (``boards/views/swimlanes.py::get_serializer_class``) — it is customer PII
    stored on the swimlane, and a collaborator/viewer role sees the board
    structure without it, exactly as they do over REST. The key is OMITTED
    for those roles rather than sent empty: an empty string would be
    indistinguishable from "no contact email on file" and would misinform the
    caller rather than simply not tell it something. Split out of
    ``list_swimlanes`` for the same reuse reason as ``_columns_payload``.
    """
    can_see_contact_email = role in _ADMIN_ROLES
    swimlanes = (
        Swimlane.objects.filter(board=board)
        .annotate(_card_count=Count("cards", filter=Q(cards__archived_at__isnull=True)))
        .order_by("position")
    )
    results = []
    for s in swimlanes:
        # Gated on board.health_auto_enabled like the REST lane serializer
        # (SwimlaneSerializer._computed), which since #2248 always has the
        # board loaded: every write path clears the column when auto goes
        # off, so this only matters for a row left by a raw ORM write.
        computed = valid_health_status(s.computed_health_status) if board.health_auto_enabled else None
        pinned = valid_health_status(s.health_status)
        effective = pinned or computed
        origin = "manual" if pinned else ("computed" if computed else None)
        row = {
            "id": s.id,
            "uid": s.uid,  # #1974, as for columns
            "name": s.name,
            "position": s.position,
            "color": s.color,
            "card_count": s._card_count,
            "is_collapsed": s.is_collapsed,
            # The row's own limits (#1150), as list_columns returns wip_limit.
            "wip_limit": s.wip_limit,
            "weight_limit": s.weight_limit,
            # Lane health status (#2243): read-only here, every role, as
            # SwimlaneSerializer serves it to every member over REST.
            "health_status": s.health_status,
            # #2245, as SwimlaneSerializer: the pin, else the computed value
            # (not gated on the board's auto health: every write path clears
            # the computed column when auto goes off), else null.
            "effective_health_status": effective,
            "health_status_origin": origin,
            "computed_health_status": s.computed_health_status,
            "health_computed_at": _rest_datetime(s.health_computed_at),
        }
        if can_see_contact_email:
            row["contact_email"] = s.contact_email
        results.append(row)
    return results


def list_swimlanes(*, board_id):
    """List a board's swimlanes, ordered by position. See ``_swimlanes_payload``."""
    user = get_current_user()
    try:
        board, role = _resolve_board(user, board_id)
    except CardServiceError as exc:
        return _error_payload(exc)
    return _swimlanes_payload(board, role)


def list_computed_values(*, board_id):
    """A board's computed value definitions, each with its value per swimlane (#2857).

    Every board role may call it, as it may the REST definitions list and
    ``computed-values/results/``. The definition keys are the REST
    serializer's and ``lanes`` comes from the same
    ``boards.services.computed_values.evaluate``, so no number is computed
    here. MCP has no board filter, so every definition counts every
    unarchived card in its scope, as ``results/`` does with no card list.
    ``groups`` (#2664) also comes from ``evaluate``: values per swimlane,
    column or dropdown choice, as the definition's ``group_by`` says; the
    definition keys already carry ``group_by`` and ``group_field``.
    """
    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
    except CardServiceError as exc:
        return _error_payload(exc)
    definitions = list(
        ComputedValueDefinition.objects.filter(board=board)
        .select_related("field", "group_field").order_by("position", "id")
    )
    results = {r["id"]: r for r in computed_values.evaluate(board, definitions)}
    return [
        {
            **ComputedValueDefinitionSerializer(d).data,
            "lanes": results[d.id]["lanes"],
            "groups": results[d.id]["groups"],
        }
        for d in definitions
    ]


# Hard cap on list_cards rows, matching CardViewSet.list()'s `_LIST_MAX_ROWS`
# (boards/views/cards.py) — targeted lookups must bound their response the
# same way REST's do, not return an unbounded payload. Unlike before #1762 the
# cap is no longer silent: ``include_meta`` reports ``total``/``truncated`` and
# ``limit``/``offset`` page past it, mirroring REST's #1724 semantics.
_LIST_CARDS_MAX_ROWS = 200


def _parse_paging(limit, offset):
    """Validate list_cards ``limit``/``offset`` like REST's card list.

    ``limit`` is strict: negatives are rejected and it is clamped to the cap
    BEFORE any range check, so an oversized limit is a reasonable request, not
    an error. ``offset`` is lenient (#1823), as ``visiban.request_shape.parse_offset``
    is on REST: a negative or non-integer value is 0; only a value above
    ``MAX_OFFSET`` is rejected. Over the MCP transport the tool's input schema
    has already coerced the argument to an int (or rejected it); the non-int
    branches only guard direct Python callers.
    """
    errors = {}
    if limit is None:
        page_limit = _LIST_CARDS_MAX_ROWS
    elif not isinstance(limit, int) or limit < 0:
        errors["limit"] = ["Must be a non-negative integer."]
        page_limit = _LIST_CARDS_MAX_ROWS
    else:
        page_limit = min(limit, _LIST_CARDS_MAX_ROWS)

    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
        page_offset = 0
    elif offset > MAX_OFFSET:
        errors["offset"] = ["Must be a valid integer offset."]
        page_offset = 0
    else:
        page_offset = offset
    if errors:
        raise ValidationFailed(errors)
    return page_limit, page_offset


def _cards_page(board, *, column_id=None, swimlane_id=None, assignee=None,
                priority=None, label=None, include_archived=False,
                limit=_LIST_CARDS_MAX_ROWS, offset=0):
    """Return ``(rows, total)`` for an already-resolved *board*.

    ``total`` counts every matching card ignoring ``limit``/``offset`` so a
    caller can tell a capped page from a complete one (#1762). Split out of
    ``list_cards`` for the same reuse reason as ``_columns_payload`` —
    ``board_snapshot`` calls this with no filters (its own contract is "all
    active cards") without paying a second ``_resolve_board`` query.
    """
    qs = (
        Card.objects.filter(board=board)
        .select_related("column", "swimlane", "assignee")
        # Plans (#2704) ride the card shape; one query for the page.
        .prefetch_related("labels", dimension_plans_prefetch())
    )
    if not include_archived:
        qs = qs.filter(archived_at__isnull=True)
    if column_id is not None:
        qs = qs.filter(column_id=column_id)
    if swimlane_id is not None:
        qs = qs.filter(swimlane_id=swimlane_id)
    if assignee is not None:
        qs = qs.filter(assignee__username__iexact=assignee)
    if priority is not None:
        qs = qs.filter(priority=priority)
    if label is not None:
        # .distinct() guards against the label M2M join fan-out duplicating a
        # card that has more than one label matching... it can't match more
        # than one row for an exact `name=` filter (Label is unique per
        # board+name), but stays for defense-in-depth and because it costs
        # nothing extra with an already-selective board+name filter.
        qs = qs.filter(labels__name=label).distinct()
    # `id` makes the order total: position repeats across cells, and offset
    # paging over a non-total order can skip or repeat a card at a boundary.
    ordered = qs.order_by("column__position", "swimlane__position", "position", "id")
    # Plain page, bare COUNT only when the page is full (#2239, the same helper
    # REST's card list uses): a Window(Count) on the page query read every
    # matching card before the LIMIT. A short page's total is exact; the
    # helper keeps a racing COUNT from reporting fewer cards than returned.
    cards, total = fetch_page_and_total(ordered, offset, limit)
    return [_serialize_card(card) for card in cards], total


def list_cards(*, board_id, column_id=None, swimlane_id=None, assignee=None,
                priority=None, label=None, include_archived=False,
                limit=None, offset=None, include_meta=False):
    """List a board's cards, optionally filtered, ordered by board position.

    All filters are optional and compose with AND. ``assignee`` matches by
    username (case-insensitive), consistent with how ``create_card``/
    ``update_card`` accept an assignee and how cards report one — never an
    internal user id.

    The default return is a bare array (the 1.0 contract), capped at 200 rows.
    A bare array has nowhere to carry a truncation signal without breaking
    existing callers, so the signal is opt-in: ``include_meta=True`` returns
    ``{cards, total, truncated, limit, offset}`` instead (#1762), mirroring
    REST's ``X-Total-Count``/``X-Truncated``. ``limit``/``offset`` page past
    the cap with REST's semantics (limit clamped to 200 and non-negative; a negative offset is 0, #1823).
    """
    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
        page_limit, page_offset = _parse_paging(limit, offset)
        # Before the filters reach the ORM: a NUL is a 500 on PostgreSQL (#2033).
        nul = _nul_errors(assignee=assignee, priority=priority, label=label)
        if nul:
            raise ValidationFailed(nul)
    except (CardServiceError, ValidationFailed) as exc:
        return _error_payload(exc)
    rows, total = _cards_page(
        board, column_id=column_id, swimlane_id=swimlane_id, assignee=assignee,
        priority=priority, label=label, include_archived=include_archived,
        limit=page_limit, offset=page_offset,
    )
    if not include_meta:
        return rows
    return {
        "cards": rows,
        "total": total,
        "truncated": page_offset + len(rows) < total,
        "limit": page_limit,
        "offset": page_offset,
    }


# ---------------------------------------------------------------------------
# Write tools (#512) — admin/member only; enforced by
# boards.services.cards._require_mutation_role, not re-implemented here.
# ---------------------------------------------------------------------------

def create_card(*, board_id, column_id, swimlane_id, title, description=None,
                 priority=None, assignee=None, labels=None, due_date=None,
                 position=None):
    """Create a card, appended to the end of its column/swimlane cell.

    ``position`` composes two existing service entry points rather than
    adding placement logic of its own: ``boards.services.cards.create_card``
    always appends (the service decides where, not the caller — see its own
    docstring), so an explicit initial position is honored with a follow-up
    ``move_card`` call, both inside ``create_card_at_position``'s single
    transaction (#1992), so a failed reorder writes nothing and a retry
    cannot duplicate the card. That second call is a pure same-cell reorder
    (column and swimlane both unchanged), which ``move_card``'s own docstring
    notes is exempt from WIP/weight enforcement and writes no extra
    ``CardMovement`` row — so this never double-counts against a WIP limit or
    pollutes the audit trail with a redundant movement.

    The column's WIP and weight limits are enforced by the service exactly as
    for ``move_card`` (#1428), and as there this tool never passes ``force``:
    a create into a full column comes back as the same structured
    ``wip_limit_exceeded``/``wip_hard_blocked``/``weight_limit_exceeded``
    error (``swimlane_*`` for a full swimlane, #1150), and nothing is written.
    This tool sets no custom field, so a new card has no class of service and
    never trips a class limit (#1103).
    A column with unmet entry requirements (#1923) refuses with
    ``entry_requirements_unmet`` in Block and Hard mode (Block acts as Hard
    here: no override argument). Warn mode creates the card; the tool result
    does not carry the unmet list.
    """
    user = get_current_user()
    try:
        board, role = _resolve_board(user, board_id)
        # Role first, before any assignee/label lookup, so a role that may
        # not write gets permission_denied whatever the other arguments name.
        # The service repeats the check; this one only fixes the ordering.
        card_services.require_mutation_role(actor=user, board=board, role=role)
        assignable_ids = assignable_ids_for(board, user, role)
        data = _translate_card_fields(
            board,
            assignable_ids,
            title=title,
            description=description if description is not None else "",
            priority=priority if priority is not None else Card.Priority.MEDIUM,
            assignee=assignee,
            labels=labels,
            due_date=due_date,
        )
        data["column"] = column_id
        data["swimlane"] = swimlane_id

        serializer = CardSerializer(
            data=data, context={"board": board, "_assignable_member_ids": assignable_ids},
        )
        serializer.is_valid(raise_exception=True)

        def save(position):
            return serializer.save(board=board, created_by=user, position=position)

        # result.payload is the broadcast card (#1926); the tool returns its own shape.
        render = _BroadcastRender(board)
        if position is None:
            card_services.create_card(
                actor=user, board=board, role=role,
                column_id=column_id, swimlane_id=swimlane_id,
                save=save, render=render.card,
            )
            return render.tool_card

        # Create and reorder in ONE transaction (#1992): as two, a reorder
        # that failed left the card created behind an error with no card id,
        # and a client that retried made a duplicate. The service also takes
        # the cell's locks up front, which a bare atomic() here would not (see
        # its docstring). The reorder is a same-cell move, so its card.moved
        # frame is {card} with no movement, as for the same reorder over REST.
        move_render = _BroadcastRender(board)
        _created, moved = card_services.create_card_at_position(
            actor=user, board=board, role=role,
            column_id=column_id, swimlane_id=swimlane_id, position=position,
            save=save, render=render.card, render_moved=move_render.moved,
        )
        return (render if moved is None else move_render).tool_card
    except (CardServiceError, ValidationFailed, _DRFValidationError) as exc:
        return _error_payload(exc)


def move_card(*, card_id, to_column_id=None, to_swimlane_id=None, position=0, version=None,
              gates_passed=None, gate_reason=None):
    """Move a card to a new column, swimlane, and/or position.

    At least one of ``to_column_id``/``to_swimlane_id`` is required; the other
    keeps the value the card has when the move runs, not one this tool read
    earlier: the service resolves it under its own lock (#2370, #2657).

    WIP/weight limits are enforced exactly as they are over REST, with no
    override: this tool never exposes ``force``, so a blocked move always
    comes back as a structured ``wip_limit_exceeded``/``wip_hard_blocked``
    (or ``swimlane_*``, #1150; or ``class_wip_limit_exceeded``/
    ``class_wip_hard_blocked`` with ``class_name``, #1103)
    error rather than a 500. A forward move into a column whose entry
    requirements (#1923) are unmet comes back as ``entry_requirements_unmet``
    (``mode``, ``unmet``, ``also``) in Block and Hard mode; Block acts as Hard
    here because there is no override argument. Warn moves the card and
    records the unmet list on the movement; the result's ``movement`` carries
    it as ``entry_unmet`` (#2655), the same list the REST movement serves.

    ``version`` (#1974) is the REST move endpoint's optional ``version`` body
    field, passed to the same service argument, so the two agree on what
    increments it and on the ``version_conflict`` error (carrying
    ``current_version``) a stale value gets. Omitted, no check is made, which
    is exactly the pre-1.3 behavior.

    ``gates_passed`` (#1102) is the REST move's optional body field, through
    the same service argument: omitted keeps the card's sub-column within its
    column and starts it at 0 in a new one. When the move crosses a gate the
    result carries ``gate_transitions`` in the REST shape (Rule 10).
    ``gate_reason`` is the REST move's optional reason for going back, stored on
    each gate the move reopens and ignored when it reopens none.
    """
    user = get_current_user()
    if to_column_id is None and to_swimlane_id is None:
        return _error_payload(ValidationFailed({
            "to_column_id": ["At least one of to_column_id or to_swimlane_id is required."],
        }))
    try:
        board, role, _card = _resolve_board_for_card(user, card_id)
        render = _BroadcastRender(board)
        result = card_services.move_card(
            actor=user, board=board, role=role, card_id=card_id,
            # An omitted end is left to the service, which keeps the column
            # (#2657) or lane (#2370) the card is in at move time.
            target_column_id=(
                to_column_id if to_column_id is not None else card_services.KEEP_COLUMN
            ),
            target_swimlane_id=to_swimlane_id,
            position=position if position is not None else 0,
            render=render.moved, expected_version=version, gates_passed=gates_passed,
            gate_reason=gate_reason,
        )
        out = {"card": render.tool_card, "movement": render.tool_movement}
        if "gate_transitions" in result.payload:
            out["gate_transitions"] = result.payload["gate_transitions"]
        return out
    except CardServiceError as exc:
        return _error_payload(exc)


def update_card(*, card_id, title=None, description=None, priority=None,
                 assignee=None, labels=None, due_date=None, version=None):
    """Update one or more fields on a card.

    Cannot change ``column``/``swimlane`` — use ``move_card``, which is the
    only path that enforces WIP/weight limits and writes the movement audit
    trail (see ``boards.services.errors.UseMoveEndpoint``). An omitted
    (``None``) argument is left untouched; only ``labels=[]`` and
    ``assignee=""`` are recognized as an explicit "clear" — see
    ``_translate_card_fields``.

    ``version`` (#1974) is the same optional optimistic-concurrency guard
    ``move_card`` takes, checked by the service under the card lock; a stale
    value returns ``version_conflict`` with ``current_version`` and changes
    nothing. REST PATCH/PUT still take no version: this adds the guard to the
    MCP tool, not to the REST contract.
    """
    user = get_current_user()
    try:
        board, role, card = _resolve_board_for_card(user, card_id)
        # Same ordering as create_card: role before argument lookups.
        card_services.require_mutation_role(actor=user, board=board, role=role)
        assignable_ids = assignable_ids_for(board, user, role) | ({card.assignee_id} - {None})
        submitted = _translate_card_fields(
            board, assignable_ids, title=title, description=description, priority=priority,
            assignee=assignee, labels=labels, due_date=due_date,
            current_assignee_id=card.assignee_id,
        )
        serializer = CardSerializer(
            card, data=submitted, partial=True,
            context={"board": board, "_assignable_member_ids": assignable_ids},
        )
        serializer.is_valid(raise_exception=True)

        def apply():
            serializer.save()

        render = _BroadcastRender(board)
        card_services.update_card(
            actor=user, board=board, role=role, card=card,
            submitted=submitted, apply=apply, render=render.card,
            expected_version=version,
        )
        return render.tool_card
    except (CardServiceError, ValidationFailed, _DRFValidationError) as exc:
        return _error_payload(exc)


def block_card(*, card_id, reason, until=None):
    """Mark a card manually blocked with a required reason (#1149).

    The same service as ``POST .../cards/{id}/block/``, so REST and MCP share
    the role and ownership gate, the ``CardBlock`` row, the activity, the
    version bump and the ``card.updated`` frame. The reason is validated by
    the REST request serializer: required, non-blank, at most 500 characters.
    ``until`` (#1842) is REST's optional "Waiting until" date, checked by the
    same serializer; ``""`` means no date, like ``target_date``.
    """
    user = get_current_user()
    try:
        board, role, _card = _resolve_board_for_card(user, card_id)
        # Role before argument validation, as on REST.
        card_services.require_mutation_role(actor=user, board=board, role=role)
        body = BlockCardSerializer(data={"reason": reason, "until": until or None})
        body.is_valid(raise_exception=True)
        render = _BroadcastRender(board)
        card_services.block_card(
            actor=user, board=board, role=role, card_id=card_id,
            reason=body.validated_data["reason"], until=body.validated_data["until"], render=render.card,
        )
        return render.tool_card
    except (CardServiceError, ValidationFailed, _DRFValidationError) as exc:
        return _error_payload(exc)


def set_dimension_plan(*, card_id, field, owner=None, next_action=None, target_date=None):
    """Change the named parts of a card's plan for one dimension (#2704).

    The same serializer and service as ``PATCH .../cards/{id}/dimension-plans/
    {field_id}/`` (#1922, #3479): the role and ownership gate, owner scoped to
    the board's assignable members, the history rows (#2703), the version bump
    and the ``card.updated`` frame. Like :func:`update_card`, an omitted
    (``None``) argument is left as stored (#3597); ``""`` clears it. A plan with
    all three cleared is removed. A call that omits at least one argument and
    changes nothing writes and broadcasts nothing; one that sends all three
    always bumps the version and broadcasts, as on REST. The kept parts go to the service as ``UNCHANGED``, so it
    reads them under the card lock. REST ``PUT`` stays a full replace.

    MCP vocabulary, not REST's (#512): ``field`` is the dimension field's name
    on the card's board (unique per board, like a label name) and ``owner`` is
    a username resolved by :func:`_assignable_member_id`, so no tool asks an
    agent for an internal user or field id. A name that is not a dimension field
    on the card's board is ``not_found``, never another board's field.
    """
    from boards.models import CustomFieldDefinition  # noqa: PLC0415
    from boards.serializers import DimensionPlanWriteSerializer  # noqa: PLC0415

    user = get_current_user()
    try:
        board, role, _card = _resolve_board_for_card(user, card_id)
        role = card_services.require_mutation_role(actor=user, board=board, role=role)
        errors = _nul_errors(field=field, owner=owner)
        if errors:
            raise ValidationFailed(errors)
        definition = CustomFieldDefinition.objects.filter(
            board=board, name=field, is_dimension=True,
        ).first()
        if definition is None:
            raise card_services.ObjectNotFound()
        # Only what the agent sent; a key left out is kept (partial=True).
        submitted = {}
        assignable_ids = assignable_ids_for(board, user, role)
        current_owner_id = card_services.dimension_plan_owner_id(card_id, definition)
        if next_action is not None:
            submitted["next_action"] = next_action
        if owner == "":
            submitted["owner_id"] = None
        elif owner is not None:
            owner_id = _assignable_member_id(
                assignable_ids | ({current_owner_id} - {None}), owner, current_owner_id,
            )
            if owner_id is None:
                raise ValidationFailed({"owner": [_ASSIGNEE_NOT_FOUND]})
            submitted["owner_id"] = owner_id
        if target_date is not None:
            # "" means "no date"; anything else, malformed included, still goes
            # to the serializer.
            submitted["target_date"] = target_date or None
        body = DimensionPlanWriteSerializer(
            data=submitted, partial=True,
            context={
                "board": board, "_assignable_member_ids": assignable_ids, "_current_owner_id": current_owner_id,
            },
        )
        if not body.is_valid():
            # The serializer also refuses an inactive account; report it under
            # the argument the agent sent, with the same uniform message.
            body_errors = dict(body.errors)
            if "owner_id" in body_errors:
                del body_errors["owner_id"]
                body_errors["owner"] = [_ASSIGNEE_NOT_FOUND]
            raise ValidationFailed(body_errors)
        render = _BroadcastRender(board)
        kept = card_services.UNCHANGED
        card_services.set_dimension_plan(
            actor=user, board=board, role=role, card_id=card_id, field=definition,
            owner=body.validated_data.get("owner", kept),
            next_action=body.validated_data.get("next_action", kept),
            target_date=body.validated_data.get("target_date", kept),
            render=render.card,
        )
        return render.tool_card
    except (CardServiceError, ValidationFailed, _DRFValidationError) as exc:
        return _error_payload(exc)


def unblock_card(*, card_id, resolution=None):
    """Clear a card's manual block, with an optional resolution (#1149)."""
    user = get_current_user()
    try:
        board, role, _card = _resolve_board_for_card(user, card_id)
        card_services.require_mutation_role(actor=user, board=board, role=role)
        body = UnblockCardSerializer(data={} if resolution is None else {"resolution": resolution})
        body.is_valid(raise_exception=True)
        render = _BroadcastRender(board)
        card_services.unblock_card(
            actor=user, board=board, role=role, card_id=card_id,
            resolution=body.validated_data["resolution"], render=render.card,
        )
        return render.tool_card
    except (CardServiceError, ValidationFailed, _DRFValidationError) as exc:
        return _error_payload(exc)


def archive_card(*, card_id):
    """Soft-delete a card. Idempotent: archiving an already-archived card is a no-op."""
    user = get_current_user()
    try:
        board, role, card = _resolve_board_for_card(user, card_id)
        result = card_services.archive_card(
            actor=user, board=board, role=role, card_id=card_id,
            # Only the tool's return value: the service broadcasts its own
            # {card_uid} frame and renders blocked peers with render_many.
            render=lambda c: {
                "card_id": c.id,
                # #1974: the key the card.archived frame and the change feed
                # carry. A column on the row the service already loaded.
                "card_uid": c.uid,
                "archived_at": c.archived_at.isoformat() if c.archived_at else None,
            },
            # The cards this one blocks lose a blocker; their card.updated
            # frames must carry a full CardSerializer card, as from the REST
            # archive. Without render_many the service fell back to `render`
            # above, broadcasting {card_id, archived_at} as a card.updated
            # that clients could not apply (#1634).
            render_many=lambda ids: render_card_payloads(board, ids),
        )
        return result.payload
    except CardServiceError as exc:
        return _error_payload(exc)


# ---------------------------------------------------------------------------
# Resources (#513) — board:// and card://
#
# Unlike a tool, an MCPServer (formerly FastMCP) *resource* read has no
# structured-error return path at all in the pinned SDK (verified on mcp 1.30.0
# and 2.3.0): the resource function's return value treats ANY non-exception return
# value — including a `{"error": ...}` dict, the tools' own convention above
# — as the resource's successful content and JSON-serializes it verbatim.
# There is no isError/structuredContent channel for resources. The only way
# to signal failure is to raise. On 1.x the SDK flattened any exception to
# `ResourceError(str(exc))`; on 2.x only a raised `ResourceError` keeps its
# message (any other exception becomes a generic "Error creating resource"
# naming only the URI). This module must not import SDK types, so it raises
# ValueError and the `board_resource`/`card_resource` wrappers in server.py
# convert it to `ResourceError` — a single string
# message with no separate `code` field, surfaced as one JSON-RPC-level
# error for the `resources/read` call. Both functions below therefore raise
# ValueError on a resolution failure instead of returning `_error_payload()`.
#
# That message is deliberately the SAME generic "not found" wording
# `_resolve_board`/`_resolve_board_for_card` already produce for the
# equivalent tool-facing error (`boards.services.errors.ObjectNotFound`),
# whether the id does not exist or exists on a board the caller cannot see.
# Issue #513's acceptance criteria literally ask for a non-member to get a
# distinguishable "403" rather than the same response as a nonexistent card.
# That is not implemented: architect review (see MR description) confirmed
# this codebase's IDOR convention is deliberately uniform for exactly this
# reason — `ObjectNotFound`'s own docstring says the API "never reveals that
# an id the caller guessed exists on a board they cannot see" — and giving
# the two cases different wording IS the enumeration oracle that convention
# exists to close. It is also unimplementable literally: the SDK gives
# resource reads exactly one failure channel with no structured code to hang
# a 403-vs-404 distinction on in the first place.
# ---------------------------------------------------------------------------

def board_snapshot(*, board_id):
    """Read-only board snapshot (at most 200 active cards) for ``board://{board_id}``.

    Similar in content to ``GET /api/v1/boards/{id}/full/``
    (``BoardFullSerializer``) except that ``cards`` lists at most 200 active
    cards (``/full/`` has no cap); ``cards_total``/``cards_truncated`` flag a
    partial list (#1762). Deliberately NOT built from that
    serializer. Composed instead from ``_columns_payload``/
    ``_swimlanes_payload``/``_cards_page`` — the same query logic
    ``list_columns``/``list_swimlanes``/``list_cards`` already use and are
    already query-count-tested — resolving and authorizing the board exactly
    ONCE rather than once per section. ``BoardFullSerializer`` also carries
    several web-session-only fields (``share_token``, ``capabilities``,
    ``is_starred``, ``members``, ``current_user_role``, ...) that have no
    meaning for an AI agent reading board context; a share token in
    particular is a bearer credential and must never appear in agent-facing
    output, so an explicit allow-list (this function's return shape) is used
    rather than trimming a deny-list that could silently leak the next field
    BoardFullSerializer grows.
    """
    user = get_current_user()
    try:
        board, role = _resolve_board(user, board_id)
    except CardServiceError as exc:
        raise ValueError(exc.body()["detail"]) from None

    cards, cards_total = _cards_page(board)
    return {
        "id": board.id,
        # list_boards already carried it; the snapshot did not (#1974).
        "uid": board.uid,
        "name": board.name,
        "description": board.description,
        "created_at": board.created_at.isoformat(),
        "updated_at": board.updated_at.isoformat(),
        "columns": _columns_payload(board),
        "swimlanes": _swimlanes_payload(board, role),
        "cards": cards,
        # The snapshot is capped at 200 cards like list_cards; these two
        # additive keys make a partial snapshot detectable (#1762). Fetch the
        # rest with list_cards(limit/offset) when `cards_truncated` is true.
        "cards_total": cards_total,
        "cards_truncated": len(cards) < cards_total,
        "labels": [_serialize_label(label) for label in board.labels.all()],
        **_board_health_payload(board),
    }


# Rows of each per-card history list (movements, activities, comments) that the
# ``card://{card_id}`` resource returns (#1963); matches REST's history cap.
_CARD_DETAIL_HISTORY_MAX = 200


def card_detail(*, card_id):
    """Card detail + audit history for the ``card://{card_id}`` MCP resource.

    Movements, activities and comments are the 200 newest, with
    ``*_truncated`` flags (#1963, #2255).

    RBAC is enforced by ``_resolve_board_for_card`` — the same resolver every
    write tool uses — so board membership is required exactly as it is for
    ``move_card``/``update_card``/``archive_card``; see the module-level
    comment above for why its failure is raised rather than returned.

    Checklist items come from ``_card_queryset``'s shared prefetch chain (no
    extra query). The full movement history is fetched here for this one card
    because list reads no longer load it (#1883). Activities and comments are
    NOT part of that
    chain (it is built for listing many cards on a board at once, and most
    board reads never need a card's full comment/activity history), so they
    are fetched here as two additional queries scoped to this one card, each
    capped at its newest ``_CARD_DETAIL_HISTORY_MAX`` rows with a
    ``*_truncated`` flag (#1963) —
    matching the exact ``select_related`` shape the REST
    ``activities``/``comments`` actions already use
    (``boards/views/cards.py``) — each covered by an existing
    ``(card, ...)`` index (see ``CardActivity``/``CardComment`` Meta.indexes),
    so this is a fixed five-query read for one card, never an N+1 over many.
    """
    user = get_current_user()
    try:
        _board, _role, card = _resolve_board_for_card(user, card_id)
    except CardServiceError as exc:
        raise ValueError(exc.body()["detail"]) from None

    # Re-fetch with the shared prefetch chain so labels/checklist_items are
    # already loaded rather than queried lazily one at a time.
    try:
        card = _fetch_card_or_not_found(card)
    except CardServiceError as exc:
        # Raised, not returned, like the resolver failure above (#1585).
        raise ValueError(exc.body()["detail"]) from None

    data = _serialize_card(card)
    data["archived_at"] = card.archived_at.isoformat() if card.archived_at else None
    # Movements are fetched here for this single card rather than prefetched
    # for every card a list read serves (#1883).
    # Capped like activities and comments below (#2255): the newest
    # _CARD_DETAIL_HISTORY_MAX movements, one extra row fetched to flag a cap.
    movements = list(
        CardMovement.objects.filter(card=card).select_related("moved_by")
        .order_by("-moved_at", "-pk")[:_CARD_DETAIL_HISTORY_MAX + 1]
    )
    data["movements"] = [_serialize_movement(m) for m in movements[:_CARD_DETAIL_HISTORY_MAX]]
    data["movements_truncated"] = len(movements) > _CARD_DETAIL_HISTORY_MAX
    data["checklist_items"] = [_serialize_checklist_item(i) for i in _card_checklist_items(card)]
    # Activities and comments are capped (#1963): a long-lived card writes an
    # activity on every field edit, and the whole history in one resource read
    # grows without bound. Each list keeps its newest _CARD_DETAIL_HISTORY_MAX
    # rows; one extra row is fetched to tell a capped list from a complete one,
    # so the cap costs no COUNT. ``*_truncated`` are additive keys.
    activities = list(
        card.activities.select_related("actor", "assigned_by")
        .order_by("-created_at", "-pk")[:_CARD_DETAIL_HISTORY_MAX + 1]
    )
    data["activities"] = [_serialize_activity(a) for a in activities[:_CARD_DETAIL_HISTORY_MAX]]
    data["activities_truncated"] = len(activities) > _CARD_DETAIL_HISTORY_MAX
    # Comments read oldest first, so the newest ones are fetched and reversed:
    # a capped list drops the oldest comments, never the latest discussion.
    comments = list(
        card.comments.select_related("author")
        .order_by("-created_at", "-pk")[:_CARD_DETAIL_HISTORY_MAX + 1]
    )
    data["comments"] = [_serialize_comment(c) for c in reversed(comments[:_CARD_DETAIL_HISTORY_MAX])]
    data["comments_truncated"] = len(comments) > _CARD_DETAIL_HISTORY_MAX
    return data


# ---------------------------------------------------------------------------
# Flow-metrics tools (#1151)
#
# Read-only questions an agent asks about how work moves, answered by the
# #448 flow service (ADR #1532) and nothing else: these functions validate
# arguments, call ``flow_metrics`` for the numbers (``rolling_range`` plus the
# same range-bounded loaders the REST ``metrics/*`` endpoints use:
# ``load_range_flow`` and ``load_recent_dwell``), and trim the result. Like
# REST, they load only the cards that can change the window's answer, so the
# cost follows the board's recent activity, not its age (#2425, #2445). There is
# deliberately no aggregation over ``CardMovement`` here, so MCP and REST give
# identical numbers for identical inputs.
# ---------------------------------------------------------------------------

_FLOW_DEFAULT_WINDOW_DAYS = 90  # REST's ``days`` default
_FLOW_MAX_WINDOW_DAYS = 365  # REST's ``days`` bound (FlowMetricsQuerySerializer)
_AGING_HISTORY_DAYS = flow_metrics.DEFAULT_RANGE_DAYS  # REST's default dwell range
_AGING_MAX_ROWS = 100
# One message for a swimlane that does not exist and one that belongs to
# another board: a distinct message would confirm that a guessed id exists.
_SWIMLANE_NOT_ON_BOARD = "No swimlane with this id on this board."
# Same rule for a label (#2789): one message for missing and for another board's.
_LABEL_NOT_ON_BOARD = "No label with this id on this board."
# ``needs_attention``'s default and largest ``limit``: the list is per card, so it is capped like ``aging_cards``.
_ATTENTION_MAX_ROWS = 100


def _is_int(value):
    # bool is an int subclass; ``true`` is not a window size.
    return isinstance(value, int) and not isinstance(value, bool)


def _flow_args_errors(
    board, *, window_days=None, swimlane_id=None, label_id=None, percentile=None, limit=None, cards=None,
):
    """``{argument: [message]}`` for out-of-range flow arguments, bounded like REST."""
    errors = {}
    if window_days is not None and not (
        _is_int(window_days) and 1 <= window_days <= _FLOW_MAX_WINDOW_DAYS
    ):
        errors["window_days"] = [f"Must be a whole number from 1 to {_FLOW_MAX_WINDOW_DAYS}."]
    if percentile is not None and not (_is_int(percentile) and 1 <= percentile <= 99):
        errors["percentile"] = ["Must be a whole number from 1 to 99."]
    if swimlane_id is not None:
        # Bounded before the ORM sees it: an oversized int is a 500 on PostgreSQL.
        if not (_is_int(swimlane_id) and 1 <= swimlane_id <= MAX_DB_INT) or not (
            board.swimlanes.filter(pk=swimlane_id).exists()
        ):
            errors["swimlane_id"] = [_SWIMLANE_NOT_ON_BOARD]
    if label_id is not None:
        # REST's ``validate_label_id`` rule (#2789): a label of this board only.
        if not (_is_int(label_id) and 1 <= label_id <= MAX_DB_INT) or not (
            board.labels.filter(pk=label_id).exists()
        ):
            errors["label_id"] = [_LABEL_NOT_ON_BOARD]
    if limit is not None and not (_is_int(limit) and 1 <= limit <= _ATTENTION_MAX_ROWS):
        errors["limit"] = [f"Must be a whole number from 1 to {_ATTENTION_MAX_ROWS}."]
    if cards is not None and not (_is_int(cards) and 1 <= cards <= forecast.MAX_CARDS):
        errors["cards"] = [f"Must be a whole number from 1 to {forecast.MAX_CARDS}."]
    return errors


def _flow_date_range(board, *, window_days, from_date, to_date, now):
    """``(flow_range, errors, window_days, dates)`` for a rolling window or a date range (#2789).

    The REST ``FlowMetricsQuerySerializer`` rules, so MCP cannot reach a range
    REST refuses, except that MCP is stricter on the format (only ``YYYY-MM-DD``;
    REST's parser also takes compact and ISO week dates): dates inside its bounds, from <= to, at most
    ``_MAX_FLOW_RANGE_DAYS`` days, and never both ``window_days`` and dates. A
    missing end is filled like REST's (``to_date`` today in the board's zone,
    ``from_date`` the default range before it). ``window_days`` is None and
    ``dates`` is the resolved ``{"from_date", "to_date"}`` (ISO) when a date range is
    used; ``dates`` is all None for a rolling window. The range still goes through the loader's
    admission bounds (``ANALYTICS_MAX_MOVEMENTS``), which MCP never bypasses.
    """
    # Imported here: the views package imports DRF view machinery MCP does not otherwise need at import time.
    from boards.views.analytics import _MAX_FLOW_DATE, _MAX_FLOW_RANGE_DAYS, _MIN_FLOW_DATE

    zone = flow_metrics.zone_of(board)
    if from_date is None and to_date is None:
        days = _FLOW_DEFAULT_WINDOW_DAYS if window_days is None else window_days
        if not (_is_int(days) and 1 <= days <= _FLOW_MAX_WINDOW_DAYS):
            # ``_flow_args_errors`` reports it; never build a timedelta from an unchecked size (OverflowError).
            return None, {}, days, {"from_date": None, "to_date": None}
        return flow_metrics.rolling_range(days, now=now, zone=zone), {}, days, {"from_date": None, "to_date": None}
    errors = {}
    if window_days is not None:
        errors["window_days"] = ["Send either window_days or from_date/to_date, not both."]
    parsed = {}
    for name, value in (("from_date", from_date), ("to_date", to_date)):
        if value is None:
            continue
        try:
            # ``fromisoformat`` also takes ``20260101`` and ISO week dates (``2026-W01-1``), as does REST's DateField;
            # MCP documents and accepts only YYYY-MM-DD, so it is stricter than REST here.
            if not (isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value, flags=re.ASCII)):
                raise ValueError
            parsed[name] = datetime.date.fromisoformat(value)
        except ValueError:
            errors[name] = ["Must be a date in YYYY-MM-DD form."]
            continue
        if not _MIN_FLOW_DATE <= parsed[name] <= _MAX_FLOW_DATE:
            errors[name] = ["Date is out of range."]
    if errors:
        return None, errors, None, None
    end = parsed.get("to_date") or now.astimezone(zone).date()
    start = parsed.get("from_date") or end - datetime.timedelta(days=flow_metrics.DEFAULT_RANGE_DAYS - 1)
    if start > end:
        return None, {"from_date": ["from_date must not be after to_date."]}, None, None
    if (end - start).days + 1 > _MAX_FLOW_RANGE_DAYS:
        return None, {"to_date": [f"The date range must not exceed {_MAX_FLOW_RANGE_DAYS} days."]}, None, None
    dates = {"from_date": start.isoformat(), "to_date": end.isoformat()}
    return flow_metrics.date_range(start, end, now=now, zone=zone), {}, None, dates


def board_flow_metrics(*, board_id, window_days=None, swimlane_id=None, label_id=None, from_date=None, to_date=None):
    """Cycle and lead time, weekly throughput, WIP per column and blocked time for a board.

    Every board role may call it. Only cycle time, lead time (#2756) and throughput are the REST
    ``metrics/cycle-time`` (and its ``lead_time``) and ``metrics/throughput`` responses, minus their
    per-card lists (``samples``, ``card_uids``), which would make the payload
    scale with the board, and minus throughput's ``completed_in_range``, which
    MCP does not return. WIP comes from the same service but matches no REST
    response: it is ``flow_metrics.wip``. ``blocked_summary`` is the REST
    ``metrics/blocked`` response itself (by column uid, unrounded, reasons
    ranked by time), so an MCP client can rank reasons the way the Analytics
    page does (#2297). It is the only blocked-time key (#3610). It is cut by ``swimlane_id`` and ``label_id``
    (#2789) like the rest, because ``_block_spans`` reads the flow's filters (#2280). Percentiles stay
    ``null`` below the service's sample-size rule, and throughput counts whole
    ISO weeks only, dropping the partial week at each end of the window, so a
    short window yields few or no weeks (under five, the weekly median is
    null); both are passed through unchanged.
    """
    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
        errors = _flow_args_errors(board, window_days=window_days, swimlane_id=swimlane_id, label_id=label_id)
        # One ``now`` so the range and the flow agree, as in the REST views.
        now = timezone.now()
        flow_range, range_errors, window_days, dates = _flow_date_range(
            board, window_days=window_days, from_date=from_date, to_date=to_date, now=now,
        )
        errors.update(range_errors)
        if errors:
            raise ValidationFailed(errors)
    except (CardServiceError, ValidationFailed) as exc:
        return _error_payload(exc)

    # The analytics gate (#2428): never waits on MCP, and the slot is taken
    # and released in this (sync) thread, the one that runs the replay. The SDK
    # encodes the returned dict after that, outside the slot, on purpose
    # (#2846): encoding here would be done again by the SDK, and the result is
    # size-capped.
    try:
        with analytics_slot(user, board_id=board.pk, endpoint="mcp_board_flow_metrics", wait=False):
            # Range-bounded like REST's metrics/* endpoints (#2445): every number here
            # (cycle time, throughput, WIP, blocked time) is the same as on a
            # whole-history load (RangeNarrowingServiceTests, BoardFlowMetricsAgedTests).
            flow = flow_metrics.load_range_flow(
                board, flow_range, now=now, swimlane_id=swimlane_id, label_id=label_id,
            )

            cycle = flow_metrics.cycle_time(flow, flow_range)
            lead = flow_metrics.lead_time(flow, flow_range)
            throughput = flow_metrics.throughput(flow, flow_range, "week")
            wip = flow_metrics.wip(flow)
            blocked_summary = flow_metrics.blocked_summary(flow, flow_range)
            column_ids = {c.uid: c.id for c in flow.columns}
            return {
                "window_days": window_days,
                **dates,
                "swimlane_id": swimlane_id,
                "label_id": label_id,
                "window": {"start": flow_range.start.isoformat(), "end": flow_range.end.isoformat()},
                "cycle_time": {
                    "definition": cycle["definition"],
                    "sample_size": cycle["sample_size"],
                    "excluded_incomplete_history": cycle["excluded_incomplete_history"],
                    "percentiles": cycle["percentiles"],
                },
                # Additive (#2756): REST metrics/cycle-time's ``lead_time``, minus its samples.
                "lead_time": {
                    "definition": lead["definition"],
                    "sample_size": lead["sample_size"],
                    "excluded_incomplete_history": lead["excluded_incomplete_history"],
                    "percentiles": lead["percentiles"],
                },
                "throughput": {
                    "definition": throughput["definition"],
                    "period": throughput["period"],
                    "total": throughput["total"],
                    "median": throughput["median"],
                    "weeks": [{"start": w["start"], "count": w["count"]} for w in throughput["samples"]],
                },
                "wip": {
                    "definition": wip["definition"],
                    "columns": [
                        {
                            "column_id": column_ids[c["column_uid"]],
                            "column_uid": c["column_uid"],
                            "column_name": c["column_name"],
                            "count": c["count"],
                        }
                        for c in wip["columns"]
                    ],
                },
                "blocked_summary": blocked_summary,
                # Additive (#2751): metrics/swimlanes' board split, from the same service.
                **flow_metrics.split_fields(flow, list(flow_metrics.split_by_swimlane(flow, flow_range).values())),
            }
    except (AnalyticsBusy, AnalyticsTimedOut, AnalyticsTooLarge) as exc:
        return _error_payload(exc)


def _aging_sub_columns(board, page):
    """``{card id: {uid, name, is_wait}}`` for the page's cards in gated stages (#2751).

    For ``aging_cards``, which names the sub-column a card is aging in instead of
    a second dwell comparison: ``is_wait`` is the sub-column whose time counts as
    wait, by the flow service's rule (#1102, #3493). Two queries for the page, however many cards.
    """
    ids = [card.id for _, card, _, _ in page]
    if not ids:
        return {}
    stages: dict = {}
    last_is_work: dict = {}
    for column_id, uid, name, is_work in (
        SubColumn.objects.filter(column__board=board).order_by("column_id", "position", "id")
        .values_list("column_id", "uid", "name", "column__last_sub_column_is_work")
    ):
        stages.setdefault(column_id, []).append({"uid": uid, "name": name})
        last_is_work[column_id] = is_work
    found = {}
    for card_id, column_id, gates in Card.objects.filter(board=board, pk__in=ids).values_list("id", "column_id", "gates_passed"):
        subs = stages.get(column_id)
        if subs and len(subs) > 1:
            index = min(max(gates, 0), len(subs) - 1)
            found[card_id] = {**subs[index], "is_wait": index == wait_sub_column_index(len(subs), last_is_work[column_id])}
    return found


def aging_cards(*, board_id, percentile=85, swimlane_id=None, label_id=None):
    """Cards that have sat in their current column longer than its historical *percentile* dwell.

    The threshold per column is the nearest-rank *percentile* of the dwell of
    visits that closed in the last 90 days (``completed_dwell``, REST's default
    dwell range), over the same cards the list is drawn from: board-wide, or
    only the cards now in ``swimlane_id`` / carrying ``label_id`` (#2789), the
    cut the REST heatmap applies to both its history and its current stays. A column under the service's sample-size rule has
    ``threshold_days: null`` and flags nothing, so an empty ``cards`` list is not
    proof that nothing is aging: read ``columns``. Done columns and archived
    cards never appear. ``excluded_incomplete_history`` counts the live cards under
    the same filters that cannot be measured at all (#2828), so they are not
    mistaken for cards that are not aging.
    """
    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
        errors = _flow_args_errors(board, percentile=percentile, swimlane_id=swimlane_id, label_id=label_id)
        if errors:
            raise ValidationFailed(errors)
    except (CardServiceError, ValidationFailed) as exc:
        return _error_payload(exc)

    # The analytics gate (#2428): never waits on MCP, and the slot is taken
    # and released in this (sync) thread, the one that runs the replay.
    try:
        with analytics_slot(user, board_id=board.pk, endpoint="mcp_aging_cards", wait=False):
            now = timezone.now()
            history_range = flow_metrics.rolling_range(_AGING_HISTORY_DAYS, now=now, zone=flow_metrics.zone_of(board))
            # The REST heatmap's loader (analytics.py): only the cards that have an open
            # visit or a visit closing in the history range, not the whole board's past.
            flow = flow_metrics.load_recent_dwell(
                board, history_range, columns=list(Column.objects.filter(board=board).order_by("position")),
                swimlane_id=swimlane_id, label_id=label_id,
            )
            history = flow_metrics.completed_dwell(flow, history_range)
            by_column: dict[str, list] = {}
            for sample in history["samples"]:
                if sample["column_uid"] is not None:
                    by_column.setdefault(sample["column_uid"], []).append(sample["value_days"])
            columns = {c.uid: c for c in flow.columns if not c.is_done}
            thresholds = {
                uid: flow_metrics.percentile(sorted(by_column.get(uid, [])), percentile) for uid in columns
            }

            cards_by_uid = {card.uid: card for card in flow.cards}
            flagged = []
            dwell = flow_metrics.current_dwell(flow)
            for sample in dwell["samples"]:
                threshold = thresholds.get(sample["column_uid"])
                card = cards_by_uid[sample["card_uid"]]
                # No archived guard: archiving closes a card's visit, so current_dwell never emits it.
                if threshold is None or sample["value_days"] <= threshold:
                    continue
                ratio = sample["value_days"] / threshold if threshold > 0 else float("inf")
                flagged.append((ratio, card, sample, threshold))
            flagged.sort(key=lambda row: (-row[0], row[1].id))
            page = flagged[:_AGING_MAX_ROWS]

            # Enrichment only for the rows returned: two queries, however many cards.
            assignee_ids = {card.assignee_id for _, card, _, _ in page if card.assignee_id is not None}
            assignees = (
                {u.id: _serialize_user(u) for u in User.objects.filter(pk__in=assignee_ids)}
                if assignee_ids else {}
            )
            sub_columns = _aging_sub_columns(board, page)
            swimlane_ids = {card.swimlane_id for _, card, _, _ in page}
            swimlanes = (
                dict(Swimlane.objects.filter(board=board, pk__in=swimlane_ids).values_list("id", "name"))
                if swimlane_ids else {}
            )
            return {
                "percentile": percentile,
                "swimlane_id": swimlane_id,
                "label_id": label_id,
                "history_days": _AGING_HISTORY_DAYS,
                # Additive (#2828): the open stays current_dwell could not measure.
                "excluded_incomplete_history": dwell["excluded_incomplete_history"],
                "columns": [
                    {
                        "column_id": col.id,
                        "column_uid": uid,
                        "column_name": col.name,
                        "sample_size": len(by_column.get(uid, [])),
                        "threshold_days": thresholds[uid],
                    }
                    for uid, col in columns.items()
                ],
                "total": len(flagged),
                "truncated": len(flagged) > len(page),
                "limit": _AGING_MAX_ROWS,
                "cards": [
                    {
                        "id": card.id,
                        "uid": card.uid,
                        "title": card.title,
                        "column": {
                            "id": columns[sample["column_uid"]].id,
                            "uid": sample["column_uid"],
                            "name": columns[sample["column_uid"]].name,
                        },
                        "swimlane": (
                            {"id": card.swimlane_id, "name": swimlanes[card.swimlane_id]}
                            if card.swimlane_id in swimlanes else None
                        ),
                        "assignee": assignees.get(card.assignee_id),
                        "value_days": sample["value_days"],
                        "threshold_days": threshold,
                        "blocked": sample["is_blocked"],
                        # Additive (#2751): where in a gated stage the card is aging.
                        "sub_column": sub_columns.get(card.id),
                    }
                    for _, card, sample, threshold in page
                ],
            }
    except (AnalyticsBusy, AnalyticsTimedOut, AnalyticsTooLarge) as exc:
        return _error_payload(exc)


def needs_attention(
    *, board_id, window_days=None, swimlane_id=None, label_id=None, limit=_ATTENTION_MAX_ROWS,
    from_date=None, to_date=None,
):
    """The Analytics page's Needs attention list: cards blocked, past the cycle-time p85, or stalled (#2789).

    It is the REST ``metrics/attention`` response for ``days=window_days`` and
    the same filters, built by the same function (``_attention_payload`` in
    ``boards/views/analytics.py``) from the same range-bounded loader, so MCP
    and REST list the same cards in the same order; the numbers are never
    recomputed here. ``limit`` is REST's (the list's own order, so the cut drops
    cards not in progress first) and is capped at 100 like ``aging_cards``.
    The one change is the card directory's ``assignee``: MCP's user shape
    (``_serialize_user``, username and display name), never REST's id and
    avatar, so the tool is no broader than the other MCP tools (Rule 10).
    """
    # Imported here: the views package imports DRF view machinery MCP does not otherwise need at import time.
    from boards.views.analytics import _attention_payload

    # A direct caller's None means the cap, never "no limit": the payload's cut is what bounds it.
    if limit is None:
        limit = _ATTENTION_MAX_ROWS
    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
        errors = _flow_args_errors(
            board, window_days=window_days, swimlane_id=swimlane_id, label_id=label_id, limit=limit,
        )
        now = timezone.now()
        flow_range, range_errors, window_days, dates = _flow_date_range(
            board, window_days=window_days, from_date=from_date, to_date=to_date, now=now,
        )
        errors.update(range_errors)
        if errors:
            raise ValidationFailed(errors)
    except (CardServiceError, ValidationFailed) as exc:
        return _error_payload(exc)

    try:
        with analytics_slot(user, board_id=board.pk, endpoint="mcp_needs_attention", wait=False):
            # REST's metrics/attention loader (``_load_range_flow``), with the same filters.
            flow = flow_metrics.load_range_flow(
                board, flow_range, now=now, swimlane_id=swimlane_id, label_id=label_id,
            )
            payload = _attention_payload(board, flow, flow_range, limit)
            for entry in payload["cards"]:
                assignee = entry.get("assignee")
                entry["assignee"] = (
                    {"username": assignee["username"], "display_name": assignee["display_name"]}
                    if assignee else None
                )
            return {
                "window_days": window_days,
                **dates,
                "swimlane_id": swimlane_id,
                "label_id": label_id,
                "window": {"start": flow_range.start.isoformat(), "end": flow_range.end.isoformat()},
                **payload,
            }
    except (AnalyticsBusy, AnalyticsTimedOut, AnalyticsTooLarge) as exc:
        return _error_payload(exc)


def _isoformat_dates(value):
    """``value`` with every ``date`` turned into ``YYYY-MM-DD``, as REST's JSON renderer writes it."""
    if isinstance(value, datetime.date):
        return value.isoformat()
    if isinstance(value, dict):
        return {key: _isoformat_dates(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_isoformat_dates(item) for item in value]
    return value


def throughput_forecast(
    *, board_id, cards=None, by_date=None, window_days=None, swimlane_id=None, label_id=None,
    from_date=None, to_date=None,
):
    """A 50/85/95% throughput forecast: when the next ``cards`` cards finish, or how many finish by ``by_date`` (#3547).

    It is the REST ``metrics/forecast`` response (#1100) for the same days and
    filters, built by the same function (``_forecast_payload``) from the same
    range-bounded loader and the same daily series, so the two agree to the
    digit; only its dates are ISO strings. Exactly one of ``cards`` and
    ``by_date`` (``YYYY-MM-DD``, from tomorrow to ``HORIZON_DAYS`` days ahead in
    the board's zone) is sent, checked by the rule ``ForecastQuerySerializer``
    also uses. The payload holds counts and dates only: no card, user or label
    data, so it is no broader than REST for the same person. ``parent_id`` and
    ``exclude_external_blocks`` are not offered (REST-only filters).
    """
    # Imported here: the views package imports DRF view machinery MCP does not otherwise need at import time.
    from boards.views.analytics import _forecast_payload

    user = get_current_user()
    try:
        board, _role = _resolve_board(user, board_id)
        # One ``now`` for the horizon check, the range and the payload's "today", as in the REST view.
        now = timezone.now()
        errors = _flow_args_errors(
            board, window_days=window_days, swimlane_id=swimlane_id, label_id=label_id, cards=cards,
        )
        target_date = None
        if by_date is not None:
            # Strict YYYY-MM-DD, like ``from_date``: REST's DateField also takes compact and week dates.
            try:
                if not (isinstance(by_date, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", by_date, flags=re.ASCII)):
                    raise ValueError
                target_date = datetime.date.fromisoformat(by_date)
            except ValueError:
                errors["by_date"] = ["Must be a date in YYYY-MM-DD form."]
        if "cards" not in errors and "by_date" not in errors:
            today = now.astimezone(flow_metrics.zone_of(board)).date()
            for name, message in forecast.question_errors(
                has_cards=cards is not None, by_date=target_date, today=today,
            ).items():
                errors[name] = [message]
        flow_range, range_errors, window_days, dates = _flow_date_range(
            board, window_days=window_days, from_date=from_date, to_date=to_date, now=now,
        )
        errors.update(range_errors)
        if errors:
            raise ValidationFailed(errors)
    except (CardServiceError, ValidationFailed) as exc:
        return _error_payload(exc)

    try:
        with analytics_slot(user, board_id=board.pk, endpoint="mcp_throughput_forecast", wait=False):
            flow = flow_metrics.load_range_flow(
                board, flow_range, now=now, swimlane_id=swimlane_id, label_id=label_id,
            )
            sample = flow_metrics.daily_finishes(flow, flow_range)
            params = {"cards": cards, "by_date": target_date}
            payload = _forecast_payload(params, sample, flow_range.local_date(now))
            return {
                "window_days": window_days,
                **dates,
                "swimlane_id": swimlane_id,
                "label_id": label_id,
                "window": {"start": flow_range.start.isoformat(), "end": flow_range.end.isoformat()},
                **_isoformat_dates(payload),
            }
    except (AnalyticsBusy, AnalyticsTimedOut, AnalyticsTooLarge) as exc:
        return _error_payload(exc)

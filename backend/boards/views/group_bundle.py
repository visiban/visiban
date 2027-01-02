"""Export and import of a group of connected boards as one file (#2972).

A parent/child card link joins two boards, so a single-board export cannot
carry it. A *group bundle* holds every board of a group the exporter may
export, each in the unchanged single-board format, plus the links and default
child boards between them. ADR 0020 (``parent-links-export-import``) sets the
rules this module follows; the ones that shape the code:

* Everything that joins boards is written as indexes into the file. An import
  never looks up an existing board or card, so no file can reach one.
* The export reads links only through ``card_links.parents_for_viewer``.
* The import validates the whole file before its transaction, and writes every
  board in one transaction, all or nothing.
* ``CardParentUnlink`` (which pairs were unlinked) is neither exported nor
  imported.

The endpoints are thin actions on ``groups.views.GroupViewSet``. That module
imports this one lazily: a top-level import is circular, through
``boards/views/invites.py``.
"""

import collections
import datetime
import json

from django.db import transaction
from django.db.models import Count
from django.http import HttpResponse
from django.utils.dateparse import parse_datetime
from django.utils.text import slugify
from rest_framework import status
from rest_framework.response import Response

from groups.models import Group
from visiban.import_limits import native_import_max_bytes

from ..import_errors import ImportErrorCode
from ..models import Board, BoardExportLog
from ..permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles
from ..serializers import ImportOptionsSerializer
from ..services import card_links
from ..services.date_shift import shift_datetime
from . import import_export as single

BUNDLE_MARKER = "visiban-group"
BUNDLE_VERSION = 1
#: The top-level keys of a bundle that an import reads.
_BUNDLE_KEYS = frozenset({"bundle", "bundle_version", "group", "boards", "default_child_boards", "links"})
#: Boards in one bundle, checked on both sides before any per-board work.
MAX_BOARDS = 20

_LINK_READ_CHUNK = 500

MEMBERS_NOTICE = "Members were not imported. Add people to the group to give them access to its boards."


class ExportErrorCode:
    """``code`` values of a refused group export; the same contract as ``ImportErrorCode``."""

    NOTHING_TO_EXPORT = "nothing_to_export"
    EXPORT_RESTRICTED = "export_restricted"
    EXPORT_TOO_LARGE = "export_too_large"
    EXPORT_NOT_IMPORTABLE = "export_not_importable"


class _UnresolvedLink(Exception):
    """A planned link named a card or column the board writer did not create (defensive)."""


def _refuse(detail, code, status_code=status.HTTP_400_BAD_REQUEST):
    return Response({"detail": detail, "code": code}, status=status_code)


def _options():
    """The options of a bundle's boards: everything on, members left out."""
    return dict.fromkeys(ImportOptionsSerializer.OPTION_KEYS, True)


# ─── Export ──────────────────────────────────────────────────────────────────


def is_estimate(request):
    """``?estimate=true``: what an export would include, and how many links it leaves out.

    Names boards only; from the cards it reads nothing but a count of links.
    """
    return single._query_flag(request, "estimate")


def _visible_boards(user, group):
    """``[(board, role, exportable)]`` for the boards directly in ``group`` that ``user`` can see.

    A board they hold no role on is left out here, so nothing downstream can
    name or count it. ``exportable`` is that board's own export gate.
    """
    boards = list(
        Board.objects.filter(group=group)
        .select_related("owner", GROUP_ANCESTOR_SELECT_RELATED)
        .order_by("pk")
    )
    roles = get_board_roles(user, boards)
    return [
        (board, roles[board.pk], single._can_export_at_min_role(board, user, roles[board.pk]))
        for board in boards
        if roles.get(board.pk) is not None
    ]


def _too_large(detail):
    return _refuse(f"{detail} Export its boards one at a time.", ExportErrorCode.EXPORT_TOO_LARGE)


_TOO_MANY_ROWS = f"This group has more content than one export may hold ({single._IMPORT_MAX_ROWS} rows)."


def _links_export(boards, card_indexes, user):
    """The bundle's ``links``: what ``user`` can read, with both ends in the file.

    Read from the child side, so it is a fixed number of queries per
    ``_LINK_READ_CHUNK`` cards however many links there are. A board that opens
    the parent tier never holds a child (``card_links``), so it is skipped.
    """
    where = {pk: (b, c) for b, cards in enumerate(card_indexes) for pk, c in cards.items()}
    links = []
    for board, cards in zip(boards, card_indexes):
        if board.cards_can_have_children:
            continue
        ids = list(cards)
        for start in range(0, len(ids), _LINK_READ_CHUNK):
            single._stop_if_client_left()
            chunk = ids[start:start + _LINK_READ_CHUNK]
            planned = {}
            parents = card_links.parents_for_viewer(chunk, user, known_boards=boards, planned=planned)
            for child_id in chunk:
                entry = parents.get(child_id)
                if entry is None or entry["hidden"] or entry["id"] not in where:
                    continue
                plan = planned.get(child_id, {})
                links.append({
                    "parent": list(where[entry["id"]]),
                    "child": list(where[child_id]),
                    "needed_at_column": plan.get("needed_at_column_name"),
                    "planned_released_at": plan.get("planned_released_at"),
                })
    return links


def _bundle_text(group, board_texts, defaults, links):
    """The file, put together from board documents that are already serialized."""
    def dump(value):
        return json.dumps(value, ensure_ascii=False)

    fields = (
        ("bundle", dump(BUNDLE_MARKER)),
        ("bundle_version", dump(BUNDLE_VERSION)),
        ("group", dump({"name": group.name, "description": group.description})),
        ("boards", "[\n" + ",\n".join(board_texts) + "\n]"),
        ("default_child_boards", dump(defaults)),
        ("links", dump(links)),
    )
    return "{\n" + ",\n".join(f'"{key}": {value}' for key, value in fields) + "\n}\n"


def export_group_bundle(request, group):
    """``GET /groups/{id}/export/``. The caller has checked group membership.

    The caps are the import's own, and each board document goes through the
    import planner, so an export never writes a file the import would refuse.
    It stops at the first board that does not fit.
    """
    user = request.user
    visible = _visible_boards(user, group)
    if is_estimate(request):
        return Response({
            "max_boards": MAX_BOARDS,
            "boards": [{"id": b.pk, "name": b.name, "included": ok} for b, _role, ok in visible],
            # Here only, so the dialog can say it before the download (#3512).
            # The file never says that something was left out (ADR 0020).
            "links_left_out": card_links.links_left_out_for_viewer(
                [b.pk for b, _role, ok in visible if ok], user,
            ),
        })
    if not visible:
        return _refuse("This group has no boards you can export.", ExportErrorCode.NOTHING_TO_EXPORT)
    exported = [(board, role) for board, role, ok in visible if ok]
    if not exported:
        return _refuse(
            "Export is restricted on every board in this group.", ExportErrorCode.EXPORT_RESTRICTED,
            status.HTTP_403_FORBIDDEN,
        )
    if len(exported) > MAX_BOARDS:
        return _too_large(f"This group has {len(exported)} boards to export; the limit is {MAX_BOARDS}.")
    boards = [board for board, _role in exported]
    # Card counts first (one query), so a group that cannot fit is refused
    # before any board is read.
    counts = dict(
        Board.objects.filter(pk__in=[b.pk for b in boards]).annotate(n=Count("cards")).values_list("pk", "n")
    )
    for board in boards:
        if counts.get(board.pk, 0) > single._IMPORT_MAX_CARDS:
            return _too_large(f'"{board.name}" has more than {single._IMPORT_MAX_CARDS} cards.')
    if sum(counts.values()) > single._IMPORT_MAX_ROWS:
        return _too_large(_TOO_MANY_ROWS)

    max_bytes = native_import_max_bytes()
    size_error = f"This group's export is larger than the {single._format_import_limit(max_bytes)} import limit."
    tally = single.ImportTally()
    texts, card_indexes, size = [], [], 0
    for board, role in exported:
        document = single._json_export_document(board, role)
        # Serialized before it is planned: planning edits text in place.
        text = json.dumps(document.payload, ensure_ascii=False)
        size += len(text.encode("utf-8"))
        if size > max_bytes:
            return _too_large(size_error)
        plan = single._plan_json_import(document.payload, _options(), user, tally)
        if isinstance(plan, Response):
            single._with_import_error_code(plan)
            if plan.data["code"] == ImportErrorCode.LIMIT_EXCEEDED:
                return _too_large(f'"{board.name}": {plan.data["detail"]}')
            return _refuse(
                f'"{board.name}" could not be imported again, so it was not exported: {plan.data["detail"]}',
                ExportErrorCode.EXPORT_NOT_IMPORTABLE,
            )
        texts.append(text)
        card_indexes.append(document.card_index)

    index = {board.pk: i for i, board in enumerate(boards)}
    # A default outside the file is left out without a trace.
    defaults = [
        {"board": index[board.pk], "child_board": index[board.default_child_board_id]}
        for board in boards
        if board.default_child_board_id in index
    ]
    links = _links_export(boards, card_indexes, user)
    if tally.rows + len(links) + len(defaults) > single._IMPORT_MAX_ROWS:
        return _too_large(_TOO_MANY_ROWS)
    content = _bundle_text(group, texts, defaults, links).encode("utf-8")
    if len(content) > max_bytes:
        return _too_large(size_error)

    response = HttpResponse(content, content_type="application/json")
    name = f"{slugify(group.name) or 'group'}-{single._export_timestamp(user)}.json"
    response["Content-Disposition"] = f'attachment; filename="{name}"'
    response["Cache-Control"] = "no-store"
    # One audit row per board (#842), so each board's export history shows it.
    # Written together, before the file is returned.
    BoardExportLog.objects.bulk_create([
        BoardExportLog(
            board=board, actor=user, role_at_export=single._role_at_export(board, user, role),
            export_format="group", row_count=len(cards),
        )
        for (board, role), cards in zip(exported, card_indexes)
    ])
    return response


# ─── Import ──────────────────────────────────────────────────────────────────


#: What the link rules need to know about one board of the file. ``shift_days``
#: is how far the import moves that board's dates (0 without a ``date_anchor``).
BoardFacts = collections.namedtuple(
    "BoardFacts", ("opens_parent_tier", "card_count", "column_names", "shift_days"), defaults=(0,),
)

#: An accepted link, by index. ``column`` and ``released`` are None unless set.
ResolvedLink = collections.namedtuple("ResolvedLink", ("parent", "child", "column", "released"))


def _index(value, count):
    """``value`` if it is an index below ``count``, else None. A bool is not an index."""
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < count:
        return None
    return value


def _card_ref(value, boards):
    """``(board index, card index)`` for a ``[board, card]`` pair of the file, else None."""
    if not isinstance(value, list) or len(value) != 2:
        return None
    board = _index(value[0], len(boards))
    if board is None:
        return None
    card = _index(value[1], boards[board].card_count)
    return None if card is None else (board, card)


def _resolve_link(entry, boards):
    """One ``links`` entry as a :class:`ResolvedLink`, or None when it is malformed or not allowed.

    Judges the entry alone: the child sits on a board that does not open the
    parent tier, and the two ends are on different boards. The parent's board
    may have the setting off (#3513, ADR 0020 note of 2026-12-24): REST keeps a
    flag-off board's leftover parents (#2446, ``card_links.card_can_have_children``),
    the export writes their links, and so the import takes them back. Whether a
    card is both a parent and a child is a per-card question across entries,
    so :func:`resolve_links` answers it.
    """
    if not isinstance(entry, dict):
        return None
    parent, child = _card_ref(entry.get("parent"), boards), _card_ref(entry.get("child"), boards)
    if parent is None or child is None:
        return None
    # The board flags no longer keep both ends off one board, since a
    # flag-off board may hold a parent: refuse it explicitly, as REST does.
    if parent[0] == child[0] or boards[child[0]].opens_parent_tier:
        return None
    column, released = entry.get("needed_at_column"), entry.get("planned_released_at")
    if column is not None and not (isinstance(column, str) and column in boards[parent[0]].column_names):
        return None
    # The release is the child's own event, so it moves with the child's board
    # (#3507). Moved before it is checked, like every date a board shifts.
    released = shift_datetime(released, datetime.timedelta(days=boards[child[0]].shift_days))
    if released is not None and (not released or single._timestamp_error(released, parse_datetime)):
        return None
    return ResolvedLink(parent, child, column, single._aware_timestamp(released))


def resolve_links(entries, boards):
    """``(accepted links, dropped count)`` for a bundle's ``links``; no database access.

    The link rules REST applies (``card_links``), applied to the file: one
    parent per child, one child board per parent, at most
    ``CHILDREN_PER_PARENT_LIMIT`` children, and a card is never both a parent
    and a child. The first listed wins, and an entry that breaks a rule is
    dropped and counted, never repaired. A link with an archived end is kept:
    REST keeps it when a card is archived.

    The last rule is checked per card (#3513): with the setting off on both
    boards, the board flags no longer keep a child from being a parent, so an
    entry whose parent is already a child, or whose child is already a parent,
    is dropped whichever of the two was listed first.
    """
    accepted, linked, child_board, children = [], set(), {}, collections.Counter()
    for entry in entries:
        link = _resolve_link(entry, boards)
        if (
            link is None
            or link.child in linked
            or link.parent in linked
            or link.child in child_board
            or child_board.get(link.parent, link.child[0]) != link.child[0]
            or children[link.parent] >= card_links.CHILDREN_PER_PARENT_LIMIT
        ):
            continue
        linked.add(link.child)
        child_board[link.parent] = link.child[0]
        children[link.parent] += 1
        accepted.append(link)
    return accepted, len(entries) - len(accepted)


def resolve_default_child_boards(entries, boards):
    """``({board index: child board index}, dropped count)`` for ``default_child_boards``.

    The source must open the parent tier and the target must not, so a board
    is never its own default. Whether the target can take a new card is
    judged on the written board (``card_links.board_qualifies_as_child``).
    """
    accepted = {}
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        source, target = (_index(entry.get(key), len(boards)) for key in ("board", "child_board"))
        if source is None or target is None or source in accepted:
            continue
        if boards[source].opens_parent_tier and not boards[target].opens_parent_tier:
            accepted[source] = target
    return accepted, len(entries) - len(accepted)


BundlePlan = collections.namedtuple(
    "BundlePlan", ("name", "description", "boards", "links", "links_dropped", "defaults", "defaults_dropped"),
)


def _plan_bundle(data, importer):
    """Validate a parsed bundle; a :class:`BundlePlan`, or the refusing ``Response``. Writes nothing."""
    if not isinstance(data, dict) or data.get("bundle") != BUNDLE_MARKER:
        return _refuse(
            "This file is not a group export. Import a board export as a board.", ImportErrorCode.NOT_A_BUNDLE,
        )
    version = data.get("bundle_version")
    if type(version) is not int or version != BUNDLE_VERSION:  # a bool or 1.0 is not a version
        return _refuse(
            f"This group export uses a format version this server cannot read (it reads version {BUNDLE_VERSION}).",
            ImportErrorCode.UNSUPPORTED_BUNDLE_VERSION,
        )
    group = data.get("group")
    if not isinstance(group, dict):
        return _refuse("'group' must be an object.", ImportErrorCode.INVALID_IMPORT)
    # Only these two keys are read: role defaults, shared labels, health and
    # the parent group are settings of the server the file came from.
    description = group.get("description", "")
    for key, value in (("name", group.get("name")), ("description", description)):
        if problem := single._text_error(value):
            return _refuse(f"Group '{key}' {problem}.", ImportErrorCode.INVALID_IMPORT)
    documents = data.get("boards")
    if not isinstance(documents, list) or not documents:
        return _refuse("'boards' must be a list with at least one board.", ImportErrorCode.INVALID_IMPORT)
    if len(documents) > MAX_BOARDS:
        return _refuse(
            f"The file has {len(documents)} boards; the limit is {MAX_BOARDS}.", ImportErrorCode.LIMIT_EXCEEDED,
        )
    defaults, links = data.get("default_child_boards", []), data.get("links", [])
    for key, value in (("default_child_boards", defaults), ("links", links)):
        if not isinstance(value, list):
            return _refuse(f"'{key}' must be a list.", ImportErrorCode.INVALID_IMPORT)

    # The row cap is the bundle's: it starts from the links and defaults (one
    # row each) and every board counts on from there.
    tally = single.ImportTally(rows=len(links) + len(defaults))
    plans = []
    for i, document in enumerate(documents):
        plan = single._plan_json_import(document, _options(), importer, tally)
        if isinstance(plan, Response):
            single._with_import_error_code(plan)
            return _refuse(f"Board at index {i}: {plan.data['detail']}", plan.data["code"])
        single._plan_json_files(plan)
        plans.append(plan)
    facts = [
        BoardFacts(
            plan.parent_settings.get("cards_can_have_children", False),
            len(plan.data.get("cards", [])),
            frozenset(column["name"] for column in plan.data["columns"]),
            plan.shift_days,
        )
        for plan in plans
    ]
    accepted, links_dropped = resolve_links(links, facts)
    accepted_defaults, defaults_dropped = resolve_default_child_boards(defaults, facts)
    return BundlePlan(
        group["name"], description, plans, accepted, links_dropped, accepted_defaults, defaults_dropped,
    )


def _board_names(plans):
    """The boards' own names, cleaned, numbered where two in the file are the same."""
    max_length = Board._meta.get_field("name").max_length
    names = []
    for plan in plans:
        names.append(single._numbered_name(single._import_name_stem(plan.data["name"])[:max_length], set(names)))
    return names


def _write_defaults(defaults, results):
    """Set each accepted default child board; the number refused by the written target."""
    refused = 0
    for source, target in defaults.items():
        if card_links.board_qualifies_as_child(results[target].board):
            Board.objects.filter(pk=results[source].board.pk).update(default_child_board=results[target].board)
        else:
            refused += 1
    return refused


def _bundle_summary(plan, names, results, *, links_imported, defaults_dropped):
    """The boards' import summaries added up, plus what only a bundle has."""
    summaries = [single._json_import_summary(result, board) for result, board in zip(results, plan.boards)]
    skipped = collections.Counter()
    for summary in summaries:
        # update() keeps a key whose count is 0; adding Counters would drop it.
        skipped.update(summary["skipped"])
    files = collections.Counter(
        {"imported": 0, "skipped": 0, "unsupported": 0, "bytes": 0, "references_skipped": 0}
    )
    for summary in summaries:
        files.update(summary.get("files", {}))
    return {
        "skipped": {
            **skipped, "parent_links": plan.links_dropped, "default_child_boards": defaults_dropped,
        },
        "links_imported": links_imported,
        "notices": [single.IMPORT_EXPORT_ROLE_RESET_NOTICE, MEMBERS_NOTICE],
        "warnings": single._cap_warnings([
            f"{name}: {warning}" for name, result in zip(names, results) for warning in result.warnings
        ]),
        "files": dict(files),
    }


@single._holds_import_slot
def import_group_bundle(request, *, create_group, group_data):
    """``POST /groups/import/``: a new top-level group from a group export.

    ``create_group(name, description)`` creates the group owned by the
    importer, and ``group_data(group)`` is its response body; both are the
    group viewset's, so an imported group is made and announced exactly like
    any other. Each runs inside the import's transaction.
    """
    file = request.FILES.get("file")
    if not file:
        return _refuse("No file provided.", ImportErrorCode.NO_FILE)
    # The target and the options are fixed in this version. Refused rather
    # than ignored, so a client never believes one was applied.
    for key in ("group_id", "options"):
        if any(str(value).strip() for value in request.data.getlist(key)):
            return _refuse(
                f"'{key}' is not supported: a group export is always imported whole, into a new group.",
                ImportErrorCode.INVALID_OPTIONS,
            )
    explicit_name = request.data.get("name")
    if explicit_name:
        if problem := single._text_error(explicit_name, single._field_max_length(Group, "name")):
            return _refuse(f"'name' {problem}", ImportErrorCode.INVALID_NAME)
    max_size = native_import_max_bytes()
    if file.size > max_size:
        return _refuse(
            f"File too large. Maximum size is {single._format_import_limit(max_size)}.",
            ImportErrorCode.FILE_TOO_LARGE,
        )
    if not ((file.name or "").lower().endswith(".json") or "json" in (file.content_type or "")):
        return _refuse("Unsupported file format. Upload a .json group export.", ImportErrorCode.UNSUPPORTED_FORMAT)

    data, error = single._load_json_upload(file, keys=_BUNDLE_KEYS)
    if error is not None:
        return error
    if isinstance(data, dict) and isinstance(data.get("boards"), list):
        data["boards"] = [single._keep_keys(board, single._IMPORT_DOCUMENT_KEYS) for board in data["boards"]]
    plan = _plan_bundle(data, request.user)
    if isinstance(plan, Response):
        return plan
    user = request.user
    names = _board_names(plan.boards)
    imported_name = single._IMPORTED_NAME_PREFIX + single._import_name_stem(plan.name, fallback="Group")
    group_name = (explicit_name or "").strip() or imported_name[:single._field_max_length(Group, "name")]

    try:
        with single._json_import_write_guard(), transaction.atomic():
            group = create_group(group_name, plan.description)
            # Rule 6: the row lock and the admin re-read every board placement takes.
            single.BoardImportExportMixin._lock_import_group(group, user)
            # Rule 5: one pool and one query for the whole file.
            usernames = set().union(*(single._json_import_usernames(board) for board in plan.boards))
            user_map = single._resolve_import_users(usernames, user, group)
            results = [
                single._write_json_board(board, user, name=name, group=group, user_map=user_map)
                for board, name in zip(plan.boards, names)
            ]
            defaults_refused = _write_defaults(plan.defaults, results)
            try:
                link_rows = [
                    (
                        results[link.parent[0]].cards[link.parent[1]],
                        results[link.child[0]].cards[link.child[1]],
                        results[link.parent[0]].columns[link.column] if link.column is not None else None,
                        link.released,
                    )
                    for link in plan.links
                ]
            except (KeyError, IndexError):
                # A planned link always names a card and a column the writer made.
                # Defensive only: it turns a planner gap into a 400 (the atomic
                # block rolls back as the exception leaves it), never a 500.
                raise _UnresolvedLink from None
            links_imported = card_links.write_imported_links(
                link_rows, created_by=user, board_ids={result.board.pk for result in results},
            )
            # Last: computed health skips planned children, and each
            # board.created payload carries its default child board.
            for result, board in zip(results, plan.boards):
                single._finish_json_board(result, board, request)
            body = {
                "group": group_data(group),
                "boards": [{"id": result.board.pk, "name": result.board.name} for result in results],
                "import_summary": _bundle_summary(
                    plan, names, results, links_imported=links_imported,
                    defaults_dropped=plan.defaults_dropped + defaults_refused,
                ),
            }
    except _UnresolvedLink:
        return _refuse("The file's card links could not be resolved.", ImportErrorCode.INVALID_IMPORT)
    return Response(body, status=status.HTTP_201_CREATED)

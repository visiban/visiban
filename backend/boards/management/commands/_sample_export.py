"""Write the gallery sample files from the seeded demo boards (#2774).

The demo boards are the single source of truth: a demo spec that carries a
``gallery`` dict is also an import-gallery sample. This module seeds those
specs the way ``seed_demo_data --demo-site`` does, exports each board through
the real board exporter and writes (or compares) the committed files, so the
two sets of boards cannot drift:

* ``boards/sample_boards/<id>.json`` and ``sample-boards/<id>.csv``
* the gallery ``manifest.json`` entry
* the generated tables in ``docs/getting-started/sample-boards.md`` and
  ``sample-boards/README.md``

``export_sample_boards`` writes them and ``export_sample_boards --check`` (run
by ``SampleBoardDriftTests``) fails when the committed files differ from what
the specs export. It replaced the separate sample generator (#2774), so every
gallery sample, and both generated tables, come from here.

A sample is its demo board, less what a single-board file cannot carry (#3507).
Those differences are all made here, by ``_single_board``:

* no link to a card on another board, and no activity row about one, or about a
  file or reference the format has no payload for (``NOT_CARRIED_EVENT_TYPES``);
* no uid of the seeded database inside a Warn record;
* nothing dated after the anchor: the seed links boards a few hours after a
  card's last move, which on the demo is still in the past;
* the generic cast instead of the demo accounts (``PERSONA_TO_SAMPLE_USER``,
  ``_recast_visitor``), and no member list.

What the first point leaves out is not lost for a board with a default child
board (#3507): the links to that board and their history go into the parent's
manifest entry, under ``bundle``, and ``services.sample_boards`` puts them back
when it serves the two samples as one group export.

A ``gallery`` dict is ``{"id", "order", "title", "summary", "swimlane_theme",
"highlights"}``; ``id`` is the manifest id and the file name, a persisted
contract that is never renamed, and ``title`` is the board's name. A sample that
is also a recipe, a setup for one job (#2978), adds ``recipe``: ``{"job": str,
"uses": [str], "leaves_out": [str]}``.
"""

import collections
import csv
import datetime
import hashlib
import io
import json
import re
import secrets
from pathlib import Path

from django.db import transaction
from django.test.utils import override_settings
from rest_framework.test import APIRequestFactory, force_authenticate

from boards.models import CardActivity
from boards.services import sample_boards

#: Every sample is dated from this day (the manifest's ``date_anchor``), passed
#: to the seeder explicitly so the files never depend on the day they were
#: exported. Midnight UTC, the same shape the demo site's own anchor has.
SAMPLE_DATE_ANCHOR = datetime.datetime(2026, 3, 15, tzinfo=datetime.timezone.utc)

_BOARDS_DIR = Path(__file__).resolve().parents[2]
SAMPLE_DIR = _BOARDS_DIR / "sample_boards"
CSV_DIR = _BOARDS_DIR.parent.parent / "sample-boards"
DOCS_PAGE = _BOARDS_DIR.parent.parent / "docs" / "getting-started" / "sample-boards.md"
README_PAGE = CSV_DIR / "README.md"
MANIFEST_NAME = "manifest.json"

#: A sample ships the generic cast ``demo1``..``demo3`` only (import resolves
#: assignees against the importer's team, Rule 5 of security-invariants), so
#: the demo site's own accounts are renamed on the way out. The published
#: visitor has no counterpart: ``_recast_visitor`` hands its few mentions and
#: past assignments to one of these three first.
PERSONA_TO_SAMPLE_USER = {"maya": "demo1", "jordan": "demo2", "admin": "demo3"}
_VISITOR = "visitor"

#: The history of a link between two boards. A single-board sample leaves it out;
#: the bundle of the pair carries it.
LINK_EVENT_TYPES = frozenset({
    CardActivity.EventType.PARENT_LINKED, CardActivity.EventType.PARENT_UNLINKED,
    CardActivity.EventType.CHILD_LINKED, CardActivity.EventType.CHILD_UNLINKED,
    CardActivity.EventType.PLANNED_RELEASED, CardActivity.EventType.NEEDED_CHANGED,
})

#: Activity types a single-board sample leaves out. A file or a reference has no
#: payload in a plain JSON export, and a parent or child is a card on another
#: board, so each row would describe something the imported card does not have.
NOT_CARRIED_EVENT_TYPES = LINK_EVENT_TYPES | frozenset({
    CardActivity.EventType.ATTACHMENT_ADDED, CardActivity.EventType.ATTACHMENT_DELETED,
    CardActivity.EventType.ATTACHMENT_CHANGED,
    CardActivity.EventType.REFERENCE_ADDED, CardActivity.EventType.REFERENCE_REMOVED,
    CardActivity.EventType.REFERENCE_CHANGED,
    CardActivity.EventType.PARENT_REMOVED_BOARD_DELETED,
    CardActivity.EventType.CHILDREN_REMOVED_BOARD_DELETED,
    # #2452: a card extension's record is on no export, so the row would describe nothing.
    CardActivity.EventType.EXTENSION_EDITED,
})
_PERSONA_RE = re.compile(r"\b(" + "|".join(PERSONA_TO_SAMPLE_USER) + r")\b")
_MENTION_RE = re.compile(r"@(" + "|".join(PERSONA_TO_SAMPLE_USER) + r")\b")

#: Keys whose string value is prose, never a username. Every other string that
#: equals a persona username is a user field and is renamed.
_PROSE_KEYS = frozenset({"title", "description", "body", "text", "name", "notes", "note", "card_title", "help_text"})

_REQUIRED_GALLERY_KEYS = ("id", "order", "title", "summary", "swimlane_theme", "highlights")
_RECIPE_KEYS = {"job", "uses", "leaves_out"}


def remap_personas(value, key=None):
    """Rename the demo accounts to ``demo1``..``demo3`` in every user field and ``@mention``."""
    if isinstance(value, dict):
        return {k: remap_personas(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [remap_personas(v, key) for v in value]
    if isinstance(value, str):
        if key not in _PROSE_KEYS and value in PERSONA_TO_SAMPLE_USER:
            return PERSONA_TO_SAMPLE_USER[value]
        return _MENTION_RE.sub(lambda m: "@" + PERSONA_TO_SAMPLE_USER[m.group(1)], value)
    return value


_CHOICE_MAP_KEYS = frozenset({"choice_colors", "choice_resolutions"})


def sort_choice_maps(value):
    """Key-sort every per-choice map (``_CHOICE_MAP_KEYS``) so the export is the same on every database.

    The columns are JSONFields: SQLite keeps the insertion order, but PostgreSQL's
    jsonb reorders keys (shorter first, then bytewise), so the same board exported
    ``Story`` before ``Spike`` on one and after it on the other and the drift check
    failed only in CI (#2774). The maps are looked up by choice, never by position.
    """
    if isinstance(value, dict):
        return {
            k: (dict(sorted(v.items())) if k in _CHOICE_MAP_KEYS and isinstance(v, dict) else sort_choice_maps(v))
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [sort_choice_maps(v) for v in value]
    return value


def _recast_visitor(card):
    """Hand the visitor's part in ``card`` to one of the cast who has no other part in it.

    The visitor is every demo visitor at once, so it means nothing in a sample.
    On the demo it is only ever mentioned in a comment or was a card's first
    assignee. Its stand-in is the first of maya, jordan and admin who did not
    write the mentioning comment, did not assign the card to the visitor and is
    not who it passed to, so nobody mentions themselves or hands a card to its
    own assignee. Having passed the card on is fine: people hand off their own work.
    """
    mention = re.compile(rf"@{_VISITOR}\b")
    taken = {c["author"] for c in card["comments"] if mention.search(c["body"])}
    involved = bool(taken)
    for row in card["activities"]:
        if row["event_type"] == "assignee_change" and _VISITOR in (row["from_value"], row["to_value"]):
            involved = True
            taken |= {row["from_value"], row["to_value"]}
            if row["to_value"] == _VISITOR:
                taken.add(row["actor"])
    if not involved:
        return card
    stand_in = next((name for name in PERSONA_TO_SAMPLE_USER if name not in taken), None)
    if stand_in is None:
        raise ValueError(f"{card['title']!r}: every sample user already has a part in the visitor's history")

    def recast(value, key=None):
        if isinstance(value, dict):
            return {k: recast(v, k) for k, v in value.items()}
        if isinstance(value, list):
            return [recast(v, key) for v in value]
        if isinstance(value, str):
            return stand_in if value == _VISITOR and key not in _PROSE_KEYS else mention.sub(f"@{stand_in}", value)
        return value

    return recast(card)


def _clamp_to_anchor(value, key=None):
    """Bring every ``*_at`` time after the anchor back to it; an import shifts the anchor to its own day."""
    if isinstance(value, dict):
        return {k: _clamp_to_anchor(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [_clamp_to_anchor(v, key) for v in value]
    if isinstance(value, str) and key and key.endswith("_at") and "T" in value:
        if datetime.datetime.fromisoformat(value) > SAMPLE_DATE_ANCHOR:
            return SAMPLE_DATE_ANCHOR.isoformat()
    return value


_UNMET_UID_KEYS = ("requirement_uid", "field_uid", "field_set_uid")


def _single_board(data):
    """The exported board without what only the demo can hold (see the module docstring)."""
    for card in data["cards"]:
        card["activities"] = [a for a in card["activities"] if a["event_type"] not in NOT_CARRIED_EVENT_TYPES]
        for movement in card["movements"]:
            for item in movement["entry_unmet"] or ():
                # Random per seed, and they name a requirement of the seeded
                # board; the import ignores the record's uids.
                item.update({k: None for k in _UNMET_UID_KEYS if k in item})
    data["cards"] = [_recast_visitor(card) for card in data["cards"]]
    return _clamp_to_anchor(data)


def gallery_specs(specs):
    """The demo specs that are also gallery samples, validated."""
    found = [s for s in specs if "gallery" in s]
    for spec in found:
        missing = [k for k in _REQUIRED_GALLERY_KEYS if k not in spec["gallery"]]
        if missing:
            raise ValueError(f"{spec['name']}: gallery is missing {missing}")
        # One name per board (#3507): a visitor who likes a demo board looks for
        # that name in the import dialog.
        if spec["gallery"]["title"] != spec["name"]:
            raise ValueError(f"{spec['name']}: gallery title is {spec['gallery']['title']!r}, not the board's name")
        # The gallery shows every part of a recipe, so one with a part missing would
        # reach the dialog half empty.
        recipe = spec["gallery"].get("recipe")
        if recipe is not None and (set(recipe) != _RECIPE_KEYS or not all(recipe.values())):
            raise ValueError(f"{spec['name']}: a recipe needs a job, uses and leaves_out, all filled in")
    ids = [s["gallery"]["id"] for s in found]
    if len(ids) != len(set(ids)):
        raise ValueError(f"duplicate gallery ids: {sorted(ids)}")
    return found


def _call_export(board, user, export_format):
    """Run the board exporter's action as ``user``, past DRF's dispatch (it is the seed, not a request)."""
    from boards.views.boards import BoardViewSet

    django_request = APIRequestFactory().get(f"/api/v1/boards/{board.pk}/export/", {"format": export_format})
    force_authenticate(django_request, user=user)
    view = BoardViewSet(action_map={"get": "export"}, format_kwarg=None, args=(), kwargs={})
    request = view.initialize_request(django_request)
    view.request = request
    response = view.export(request, pk=board.pk)
    if response.status_code != 200:
        raise RuntimeError(f"Exporting {board.name!r} as {export_format} failed: {response.status_code}")
    if getattr(response, "streaming", False):
        return b"".join(response.streaming_content)
    return response.content


def _csv_bytes(raw, archived_ids):
    """The CSV the gallery ships: personas renamed, LF line endings, no archived history cards.

    ``Card ID`` is the database pk in the board export. A sample must not carry
    it: the pk depends on how many rows the database already holds, and on
    Postgres a rolled-back seed still advances the sequence, so two exports
    would differ. The cards are numbered 1..N in the order the exporter wrote
    them, which is what the committed CSVs have always had. ``Card ID`` is the
    only pk-valued column the CSV export writes (``views/import_export.py``);
    a future column that refers to a card must be remapped through ``number``.
    """
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8"), newline="")))
    header, body = rows[0], rows[1:]
    free_text = {i for i, name in enumerate(header) if name in ("Title", "Description") or name.startswith("Custom:")}
    card_id = header.index("Card ID")
    # The CSV is the board's face: the archived history behind the Analytics
    # tab has no place in it, and a CSV import has nowhere to put it.
    body = [row for row in body if row[card_id] not in archived_ids]
    number = {row[card_id]: str(n) for n, row in enumerate(body, start=1)}
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(header)
    for row in body:
        writer.writerow(
            number[cell] if i == card_id
            else cell if i in free_text
            else _PERSONA_RE.sub(lambda m: PERSONA_TO_SAMPLE_USER[m.group(1)], cell)
            for i, cell in enumerate(row)
        )
    return out.getvalue().encode("utf-8")


def _link_rows(data):
    """``{card index: rows}`` of an exported board's link history, ready to ship."""
    rows = {
        i: [a for a in card["activities"] if a["event_type"] in LINK_EVENT_TYPES]
        for i, card in enumerate(data["cards"])
    }
    return {i: _clamp_to_anchor(remap_personas(found)) for i, found in rows.items() if found}


#: One gallery board as exported: its two files and its link history (``_link_rows``).
SampleParts = collections.namedtuple("SampleParts", ("json_bytes", "csv_bytes", "link_rows"))


def sample_parts(board, admin):
    """Export one seeded board exactly as the gallery ships it."""
    data = json.loads(_call_export(board, admin, "json"))
    link_rows = _link_rows(data)
    data = _single_board(data)
    data = sort_choice_maps(remap_personas(data))
    # The exporter does not know the anchor; the writer adds it, right after
    # schema_version, as the importer reads it (#1949).
    data = {
        "schema_version": data["schema_version"],
        "date_anchor": SAMPLE_DATE_ANCHOR.date().isoformat(),
        # A sample's member list would name the seeded demo accounts, which
        # nobody importing a sample can or should get as members (#1441).
        **{k: v for k, v in data.items() if k not in ("schema_version", "members")},
    }
    json_bytes = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    archived_ids = {str(pk) for pk in board.cards.filter(archived_at__isnull=False).values_list("pk", flat=True)}
    return SampleParts(json_bytes, _csv_bytes(_call_export(board, admin, "csv"), archived_ids), link_rows)


def sample_bundle(parent, child, parts, admin):
    """The manifest's ``bundle`` value: what joins the samples of ``parent`` and ``child`` (boards) into one file.

    ``parts`` maps each board's pk to its :class:`SampleParts`. The links are
    read by the group export's own reader, so they have the form and the order a
    real export of the two boards has.
    """
    from boards.permissions import get_board_role
    from boards.views.group_bundle import _links_export
    from boards.views.import_export import _json_export_document

    boards = [parent, child]
    # The document's order is the order of the sample's cards: both are the board export.
    indexes = [_json_export_document(board, get_board_role(admin, board)).card_index for board in boards]
    bundle = {
        "group": {
            "name": f"{parent.name} and {child.name}",
            "description": (
                f"Two sample boards. Cards on {parent.name} have child cards on {child.name}."
            ),
        },
        "default_child_boards": [{"board": 0, "child_board": 1}],
        "links": _clamp_to_anchor(_links_export(boards, indexes, admin)),
        "activities": [
            {"board": b, "card": card, "rows": rows}
            for b, board in enumerate(boards) for card, rows in sorted(parts[board.pk].link_rows.items())
        ],
    }
    # A child board can have a second parent board (#2978): the history of its links to
    # that one names no card in this file.
    linked = {tuple(link[end]) for link in bundle["links"] for end in ("parent", "child")}
    bundle["activities"] = [entry for entry in bundle["activities"] if (entry["board"], entry["card"]) in linked]
    body = sample_boards.assemble_bundle(bundle, *(parts[board.pk].json_bytes for board in boards))
    return {**bundle, "sha256": hashlib.sha256(body).hexdigest()}


def _includes(data):
    """Which optional board features the sample carries, derived from the content."""
    cards = data["cards"]
    found = []
    if data["labels"] and any(c["labels"] for c in cards):
        found.append("labels")
    if any(c.get("checklist") for c in cards):
        found.append("checklists")
    if any(c.get("comments") for c in cards):
        found.append("comments")
    if any(len(c["movements"]) > 1 for c in cards):
        found.append("history")
    return found


def manifest_entry(gallery, json_bytes, bundle=None):
    data = json.loads(json_bytes)
    return {
        "id": gallery["id"],
        "title": gallery["title"],
        "description": gallery["summary"],
        "swimlane_theme": gallery["swimlane_theme"],
        # Active cards only: archived cards are not on the board after import.
        "card_count": sum(1 for c in data["cards"] if not c.get("archived_at")),
        "includes": _includes(data),
        "file": f"{gallery['id']}.json",
        "order": gallery["order"],
        "recipe": gallery.get("recipe"),
        "sha256": hashlib.sha256(json_bytes).hexdigest(),
        "schema_version": data["schema_version"],
        "date_anchor": data["date_anchor"],
        "bundle": bundle,
    }


def export_gallery_boards(specs, command=None):
    """Seed the gallery specs as the demo site does and export each; return ``{id: (json, csv, bundle)}``.

    ``bundle`` is :func:`sample_bundle` with the child's id for a board whose
    default child board is exported too, else ``None``.

    Every board is seeded before the first is exported, because the connected
    layer writes to boards already seeded (#3507). The seed runs in a
    transaction that is always rolled back: nothing is left in the database it
    ran against.
    """
    from boards.management.commands.seed_demo_data import Command

    specs = gallery_specs(specs)
    command = command or Command(stdout=io.StringIO())
    out = {}
    # Throwaway credentials: the accounts exist only inside the rolled-back transaction.
    secrets_ = {
        "DEMO_LOGIN_USERNAME": "visitor",
        "DEMO_LOGIN_PASSWORD": secrets.token_urlsafe(16),
        "DEMO_ADMIN_PASSWORD": secrets.token_urlsafe(16),
        "DEMO_MEMBER_PASSWORD": secrets.token_urlsafe(16),
    }
    with override_settings(**secrets_), transaction.atomic():
        users = command._ensure_demo_site_users()
        seeded = command._seed_demo_site_boards(specs, users, SAMPLE_DATE_ANCHOR)
        boards, parts, ids = {}, {}, {}
        for spec in specs:
            board, _cards = seeded[spec["name"]]
            board.refresh_from_db()
            boards[board.pk], ids[board.pk] = board, spec["gallery"]["id"]
            parts[board.pk] = sample_parts(board, users["admin"])
        for pk, board in boards.items():
            child = boards.get(board.default_child_board_id)
            bundle = child and {"child": ids[child.pk], **sample_bundle(board, child, parts, users["admin"])}
            out[ids[pk]] = (parts[pk].json_bytes, parts[pk].csv_bytes, bundle)
        transaction.set_rollback(True)
    return out


# Markdown link-reference definitions, not HTML comments: they render as
# nothing, and unlike ``<!-- -->`` they survive the MDX parse the docs site runs
# on every page (docs-site ``npm run check:mdx``, #2019).
TABLE_BEGIN = '[//]: # "BEGIN sample-table (generated by export_sample_boards; do not edit)"'
TABLE_END = '[//]: # "END sample-table"'


def render_readme_table(manifest):
    rows = ["| File | Board | Swimlane = | Cards |", "|------|-------|-----------|------:|"]
    for e in manifest:
        rows.append(f"| `{e['file']}` | {e['title']} | {e['swimlane_theme'].capitalize()} | {e['card_count']} |")
    return "\n".join(rows)


def render_docs_table(manifest, highlights):
    rows = [
        "| File | Board | Swimlane = | Cards | Highlights |",
        "|------|-------|-----------|------:|-----------|",
    ]
    for e in manifest:
        rows.append(
            f"| `{e['file']}` | {e['title']} | {e['swimlane_theme'].capitalize()} "
            f"| {e['card_count']} | {highlights[e['id']]} |"
        )
    return "\n".join(rows)


def splice_table(text, table):
    """Replace the generated region between the BEGIN/END markers."""
    start = text.index(TABLE_BEGIN) + len(TABLE_BEGIN)
    end = text.index(TABLE_END)
    return text[:start] + "\n\n" + table + "\n\n" + text[end:]


def expected_outputs(specs, sample_dir=SAMPLE_DIR, csv_dir=CSV_DIR, docs_page=DOCS_PAGE, readme_page=README_PAGE):
    """``{path: bytes}`` of every file the gallery specs own, computed without writing anything."""
    exported = export_gallery_boards(specs)
    galleries = {s["gallery"]["id"]: s["gallery"] for s in gallery_specs(specs)}
    outputs = {}
    entries = {}
    for sample_id, (json_bytes, csv_bytes, bundle) in exported.items():
        outputs[Path(sample_dir) / f"{sample_id}.json"] = json_bytes
        outputs[Path(csv_dir) / f"{sample_id}.csv"] = csv_bytes
        entries[sample_id] = manifest_entry(galleries[sample_id], json_bytes, bundle)

    manifest = sorted(entries.values(), key=lambda e: e["order"])
    outputs[Path(sample_dir) / MANIFEST_NAME] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    highlights = {sample_id: g["highlights"] for sample_id, g in galleries.items()}
    for page, table in (
        (Path(docs_page), render_docs_table(manifest, highlights)),
        (Path(readme_page), render_readme_table(manifest)),
    ):
        outputs[page] = splice_table(page.read_text(encoding="utf-8"), table).encode("utf-8")
    return outputs


def drifted_paths(outputs):
    """The paths whose committed bytes differ from ``outputs`` (a missing file counts)."""
    return sorted(p for p, body in outputs.items() if not p.exists() or p.read_bytes() != body)


def write_outputs(outputs):
    changed = drifted_paths(outputs)
    for path in changed:
        path.write_bytes(outputs[path])
    return changed

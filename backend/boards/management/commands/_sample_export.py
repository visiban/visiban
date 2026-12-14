"""Write the gallery sample files from the seeded demo boards (#2774).

The demo boards are the single source of truth: a demo spec that carries a
``gallery`` dict is also an import-gallery sample. This module seeds those
specs, exports each one through the real board exporter and writes (or
compares) the committed files, so the two sets of boards cannot drift:

* ``boards/sample_boards/<id>.json`` and ``sample-boards/<id>.csv``
* the gallery ``manifest.json`` entry
* the generated tables in ``docs/getting-started/sample-boards.md`` and
  ``sample-boards/README.md``

``export_sample_boards`` writes them and ``export_sample_boards --check`` (run
by ``SampleBoardDriftTests``) fails when the committed files differ from what
the specs export. Boards the generator still builds
(``seed_data/generate_seed_data.py``) keep their committed files and manifest
entries untouched until they are ported.

A ``gallery`` dict is ``{"id", "order", "title", "summary", "swimlane_theme",
"highlights"}``; ``id`` is the manifest id and the file name, a persisted
contract that is never renamed.
"""

import csv
import datetime
import hashlib
import importlib.util
import io
import json
import re
import secrets
import sys
from pathlib import Path

from django.db import transaction
from django.test.utils import override_settings
from rest_framework.test import APIRequestFactory, force_authenticate

#: Every sample is dated from this day (the manifest's ``date_anchor``), passed
#: to the seeder explicitly so the files never depend on the day they were
#: exported. Midnight UTC, the same shape the demo site's own anchor has.
SAMPLE_DATE_ANCHOR = datetime.datetime(2026, 3, 15, tzinfo=datetime.timezone.utc)

_BOARDS_DIR = Path(__file__).resolve().parents[2]
SAMPLE_DIR = _BOARDS_DIR / "sample_boards"
CSV_DIR = _BOARDS_DIR.parent.parent / "sample-boards"
DOCS_PAGE = _BOARDS_DIR.parent.parent / "docs" / "getting-started" / "sample-boards.md"
README_PAGE = CSV_DIR / "README.md"
SEED_DATA_DIR = _BOARDS_DIR / "seed_data"
MANIFEST_NAME = "manifest.json"

#: A sample ships the generic cast ``demo1``..``demo5`` only (import resolves
#: assignees against the importer's team, Rule 5 of security-invariants), so
#: the demo site's own accounts are renamed on the way out. ``admin`` and
#: ``visitor`` never appear in a sample.
PERSONA_TO_SAMPLE_USER = {"maya": "demo1", "jordan": "demo2", "admin": "demo3", "visitor": "demo4"}
_PERSONA_RE = re.compile(r"\b(" + "|".join(PERSONA_TO_SAMPLE_USER) + r")\b")
_MENTION_RE = re.compile(r"@(" + "|".join(PERSONA_TO_SAMPLE_USER) + r")\b")

#: Keys whose string value is prose, never a username. Every other string that
#: equals a persona username is a user field and is renamed.
_PROSE_KEYS = frozenset({"title", "description", "body", "text", "name", "notes", "note", "card_title", "help_text"})

_REQUIRED_GALLERY_KEYS = ("id", "order", "title", "summary", "swimlane_theme", "highlights")


def remap_personas(value, key=None):
    """Rename the demo accounts to ``demo1``..``demo5`` in every user field and ``@mention``."""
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


def gallery_specs(specs):
    """The demo specs that are also gallery samples, validated."""
    found = [s for s in specs if "gallery" in s]
    for spec in found:
        missing = [k for k in _REQUIRED_GALLERY_KEYS if k not in spec["gallery"]]
        if missing:
            raise ValueError(f"{spec['name']}: gallery is missing {missing}")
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


def sample_files(board, admin, gallery):
    """Export one seeded board as ``(json_bytes, csv_bytes)`` exactly as the gallery ships them."""
    data = json.loads(_call_export(board, admin, "json"))
    data = sort_choice_maps(remap_personas(data))
    # The gallery title, not the demo board's name, is the sample's name.
    data["name"] = gallery["title"]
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
    return json_bytes, _csv_bytes(_call_export(board, admin, "csv"), archived_ids)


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


def manifest_entry(gallery, json_bytes):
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
        "sha256": hashlib.sha256(json_bytes).hexdigest(),
        "schema_version": data["schema_version"],
        "date_anchor": data["date_anchor"],
    }


def export_gallery_boards(specs, command=None):
    """Seed each gallery spec on its own and export it; return ``{id: (json, csv)}``.

    Each board is exported right after its own spec and history are written,
    before the connected layer adds cross-board links, so a sample is that
    board alone. The seed runs in a transaction that is always rolled back:
    nothing is left in the database it ran against.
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
        for spec in specs:
            board, _cards = command._create_demo_site_board(spec, users, SAMPLE_DATE_ANCHOR)
            out[spec["gallery"]["id"]] = sample_files(board, users["admin"], spec["gallery"])
        transaction.set_rollback(True)
    return out


def _load_generator():
    """The generator module, which still owns the boards not yet ported (removed in the last port).

    The exporter borrows ``render_docs_table``, ``render_readme_table`` and ``splice_table`` from it
    so the docs tables stay byte-identical while both writers exist. Those three must move into this
    module (or a shared one) before ``boards/seed_data/`` is deleted, or the exporter breaks (#2774).
    """
    sys.path.insert(0, str(SEED_DATA_DIR))
    try:
        spec = importlib.util.spec_from_file_location("generate_seed_data_for_export", SEED_DATA_DIR / "generate_seed_data.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.remove(str(SEED_DATA_DIR))
        sys.modules.pop("generate_seed_data", None)


def expected_outputs(specs, sample_dir=SAMPLE_DIR, csv_dir=CSV_DIR, docs_page=DOCS_PAGE, readme_page=README_PAGE):
    """``{path: bytes}`` of every file the gallery specs own, computed without writing anything."""
    exported = export_gallery_boards(specs)
    galleries = {s["gallery"]["id"]: s["gallery"] for s in gallery_specs(specs)}
    outputs = {}
    entries = {}
    for sample_id, (json_bytes, csv_bytes) in exported.items():
        outputs[Path(sample_dir) / f"{sample_id}.json"] = json_bytes
        outputs[Path(csv_dir) / f"{sample_id}.csv"] = csv_bytes
        entries[sample_id] = manifest_entry(galleries[sample_id], json_bytes)

    # Boards the generator still writes keep their committed manifest entry.
    committed = json.loads((Path(sample_dir) / MANIFEST_NAME).read_text(encoding="utf-8"))
    manifest = sorted(
        [e for e in committed if e["id"] not in entries] + list(entries.values()), key=lambda e: e["order"],
    )
    outputs[Path(sample_dir) / MANIFEST_NAME] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    generator = _load_generator()
    highlights = {g["slug"]: g["highlights"] for g in generator._load_module("sample_gallery.py", "sample_gallery").GALLERY}
    highlights.update({sample_id: g["highlights"] for sample_id, g in galleries.items()})
    for page, table in (
        (Path(docs_page), generator.render_docs_table(manifest, highlights)),
        (Path(readme_page), generator.render_readme_table(manifest)),
    ):
        outputs[page] = generator.splice_table(page.read_text(encoding="utf-8"), table).encode("utf-8")
    return outputs


def drifted_paths(outputs):
    """The paths whose committed bytes differ from ``outputs`` (a missing file counts)."""
    return sorted(p for p, body in outputs.items() if not p.exists() or p.read_bytes() != body)


def write_outputs(outputs):
    changed = drifted_paths(outputs)
    for path in changed:
        path.write_bytes(outputs[path])
    return changed

"""Read access to the shipped sample boards (#1452).

The files and ``manifest.json`` are written by ``manage.py export_sample_boards``
(exported from the demo board specs, #2774) into ``boards/sample_boards/`` — inside
the backend build context so they ship in the image and always match the importer
in the same release.

The manifest is the only index. A caller-supplied id is looked up in a dict
built from it and the path comes from the manifest entry, never from the
request, so there is no path to traverse.

A sample whose board has child cards on another sample's board can be served
with it as one group export (#3507): :func:`read_bundle` puts the two files
together on request, with the links between them kept under the manifest's
``bundle`` key. The single-board files never carry a link (ADR 0020).
"""

import datetime
import json
from functools import lru_cache
from pathlib import Path

SAMPLE_DIR = Path(__file__).resolve().parents[1] / "sample_boards"
MANIFEST_NAME = "manifest.json"

# Manifest fields the list endpoint exposes. ``file``, ``sha256`` and ``bundle``
# are internal: a path component, the ETag, and what ``read_bundle`` adds to the
# two files (of which the list names only the child, as ``child_sample_id``).
SUMMARY_FIELDS = (
    "id", "title", "description", "swimlane_theme", "card_count",
    "includes", "order", "schema_version", "date_anchor", "recipe",
)


@lru_cache(maxsize=1)
def _manifest():
    entries = json.loads((SAMPLE_DIR / MANIFEST_NAME).read_text(encoding="utf-8"))
    return tuple(sorted(entries, key=lambda e: e["order"]))


@lru_cache(maxsize=1)
def _by_id():
    return {e["id"]: e for e in _manifest()}


def list_samples():
    """Summaries in gallery order."""
    return [
        {**{k: e[k] for k in SUMMARY_FIELDS}, "child_sample_id": e["bundle"]["child"] if e["bundle"] else None}
        for e in _manifest()
    ]


def get_entry(sample_id):
    """Return the manifest entry for an id, or ``None`` if unknown. Reads no file."""
    return _by_id().get(sample_id)


def read_body(entry):
    """Return the file bytes for an entry returned by :func:`get_entry`."""
    return (SAMPLE_DIR / entry["file"]).read_bytes()


def get_sample(sample_id):
    """Return ``(entry, bytes)`` for a manifest id, or ``None`` if unknown."""
    entry = get_entry(sample_id)
    if entry is None:
        return None
    return entry, read_body(entry)


def assemble_bundle(bundle, parent_bytes, child_bytes):
    """The group export of a parent sample (board 0) and its child sample (board 1), as bytes.

    ``bundle`` is a manifest entry's ``bundle`` value; its ``sha256`` is not
    read. The exporter calls this too, to compute that hash, so the two can
    never disagree about what is served.
    """
    # Imported here: the view module reaches back to this package through groups.
    from boards.views.group_bundle import BUNDLE_MARKER, BUNDLE_VERSION

    boards = [json.loads(parent_bytes), json.loads(child_bytes)]
    for entry in bundle["activities"]:
        rows = boards[entry["board"]]["cards"][entry["card"]]["activities"]
        rows.extend(entry["rows"])
        # Stable, so rows of the same instant keep the order they were written in.
        rows.sort(key=lambda row: datetime.datetime.fromisoformat(row["created_at"]))
    document = {
        "bundle": BUNDLE_MARKER,
        "bundle_version": BUNDLE_VERSION,
        "group": bundle["group"],
        "boards": boards,
        "default_child_boards": bundle["default_child_boards"],
        "links": bundle["links"],
    }
    return json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def read_bundle(entry):
    """The group export bytes for an entry whose ``bundle`` is set."""
    return assemble_bundle(entry["bundle"], read_body(entry), read_body(get_entry(entry["bundle"]["child"])))

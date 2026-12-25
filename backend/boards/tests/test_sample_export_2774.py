"""#2774: the gallery sample files are exported from the demo boards, and cannot drift from them.

``SampleBoardDriftTests`` is the CI check: it runs ``export_sample_boards
--check`` against the committed files. The rest exercise the exporter on a real
demo spec that is given a ``gallery`` dict for the test, written into a
temporary copy of the sample directories, so a regeneration never touches the
repo's own files.
"""

import csv
import io
import json
import re
import shutil
import tempfile
from pathlib import Path
from unittest import mock

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, TestCase, override_settings

from boards.management.commands import _sample_export as sample_export
from boards.management.commands._demo_site_data import BOARDS
from django.contrib.auth import get_user_model

from boards.models import Board
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user

User = get_user_model()

GALLERY = {
    "id": "logistics_probe", "order": 99, "title": "Logistics Probe", "summary": "A probe sample.",
    "swimlane_theme": "lane", "highlights": "Probe highlights",
}


def _advance_id_sequences(count=3):
    """Create and delete throwaway rows so the next board, card and user get higher pks.

    Postgres sequences are not rolled back with a transaction and SQLite
    AUTOINCREMENT never reuses a deleted id, so the export that follows sees
    database ids the previous one did not: a sample that carried a pk would
    change.
    """
    owner = _make_user()
    board = _make_board(owner, name="2774 throwaway")
    column, swimlane = _make_column(board), _make_swimlane(board)
    for n in range(count):
        _make_card(column, swimlane, title=f"2774 throwaway {n}")
    board.delete()
    owner.delete()


def _gallery_spec():
    spec = dict(next(b for b in BOARDS if b["name"] == "Logistics Exceptions"))
    # The sample's title is the board's name (#3507).
    spec["name"] = GALLERY["title"]
    spec["gallery"] = dict(GALLERY)
    return spec


@pytest.mark.slow
class SampleBoardDriftTests(TestCase):
    """The committed sample files are what the demo boards export.

    Marked slow so it runs in ``backend-test-slow``, the job whose MR ``changes:``
    list carries every file the check compares (the committed samples and CSVs,
    ``sample-boards/README.md`` and ``docs/getting-started/sample-boards.md``);
    ``backend-test`` only fires on ``backend/**``.
    """

    # Guards every sample a demo board exports (`_demo_site_gallery.py`), plus the manifest and the
    # two generated docs tables; every gallery sample, Sales Territory (Overlay) included, is exported from its demo board.
    def test_committed_files_match_the_demo_boards(self):
        out = io.StringIO()
        # Raises CommandError (a non-zero exit) naming each stale file.
        call_command("export_sample_boards", "--check", "--force", stdout=out)
        self.assertIn("match the demo boards", out.getvalue())

    def test_check_fails_and_names_the_file_when_a_spec_exports_something_uncommitted(self):
        with mock.patch("boards.management.commands.export_sample_boards.BOARDS", [_gallery_spec()]):
            with self.assertRaises(CommandError) as ctx:
                call_command("export_sample_boards", "--check", "--force", stdout=io.StringIO())
        self.assertIn("logistics_probe.json", str(ctx.exception))
        self.assertIn("export_sample_boards", str(ctx.exception))
        self.assertFalse((sample_export.SAMPLE_DIR / "logistics_probe.json").exists())


@pytest.mark.slow
class SampleExportTests(TestCase):
    """What one export writes, on a temporary copy of the sample directories."""

    @classmethod
    def setUpTestData(cls):
        cls.boards_before = Board.objects.count()
        cls.users_before = User.objects.count()
        spec = _gallery_spec()
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        cls.paths = {
            "sample_dir": root / "sample_boards", "csv_dir": root / "sample-boards",
            "docs_page": root / "docs" / "sample-boards.md", "readme_page": root / "sample-boards" / "README.md",
        }
        shutil.copytree(sample_export.SAMPLE_DIR, cls.paths["sample_dir"])
        shutil.copytree(sample_export.CSV_DIR, cls.paths["csv_dir"])
        cls.paths["docs_page"].parent.mkdir()
        shutil.copy(sample_export.DOCS_PAGE, cls.paths["docs_page"])
        cls.spec = spec
        # Move the id sequences before each run, so neither export starts from
        # pk 1 by chance and the two exports see different pks (#2774).
        _advance_id_sequences()
        cls.outputs = sample_export.expected_outputs([spec], **cls.paths)
        _advance_id_sequences()
        cls.second = sample_export.expected_outputs([spec], **cls.paths)
        cls.boards_after = Board.objects.count()
        cls.users_after = User.objects.count()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        cls.tmp.cleanup()

    def _json(self):
        return json.loads(self.outputs[self.paths["sample_dir"] / "logistics_probe.json"])

    def _csv_rows(self):
        raw = self.outputs[self.paths["csv_dir"] / "logistics_probe.csv"].decode()
        return list(csv.DictReader(io.StringIO(raw)))

    def test_the_export_is_deterministic(self):
        # The id sequences moved between the two runs, so this fails if any
        # database pk reaches a file.
        self.assertEqual(self.outputs, self.second)

    def test_csv_cards_are_numbered_from_one_not_by_database_pk(self):
        ids = [row["Card ID"] for row in self._csv_rows()]
        self.assertTrue(ids)
        self.assertEqual(ids, [str(n) for n in range(1, len(ids) + 1)])

    def test_nothing_is_left_in_the_database(self):
        self.assertEqual(self.boards_before, self.boards_after)
        self.assertEqual(self.users_before, self.users_after)

    def test_the_sample_is_named_and_dated_by_its_gallery_entry(self):
        data = self._json()
        self.assertEqual(data["name"], "Logistics Probe")
        self.assertEqual(list(data)[:3], ["schema_version", "date_anchor", "name"])
        self.assertEqual(data["date_anchor"], "2026-03-15")

    def test_no_demo_account_or_real_email_reaches_the_sample(self):
        text = self.outputs[self.paths["sample_dir"] / "logistics_probe.json"].decode()
        text += self.outputs[self.paths["csv_dir"] / "logistics_probe.csv"].decode()
        self.assertFalse(re.search(r'"(admin|visitor|maya|jordan)"', text))
        self.assertFalse(re.search(r"@(admin|visitor|maya|jordan)\b", text))
        for row in self._csv_rows():
            user_cells = [row["Assignee"], row["Created By"]]
            # A Movement History record is ``moved_at|from|to|moved_by``; the
            # moved_by part is the username (empty for a seeded entry with none).
            user_cells += [record.split("|")[3] for record in row["Movement History"].split("; ") if record]
            for cell in user_cells:
                self.assertFalse(re.search(r"\b(admin|visitor|maya|jordan)\b", cell), cell)
                self.assertRegex(cell, r"^(demo[1-3])?$")
        for address in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", text):
            # Fictional addresses only: the reserved ``.example`` TLD, or a host under example.com.
            domain = address.split("@", 1)[1]
            self.assertTrue(domain.endswith((".example", ".example.com")) or domain == "example.com", address)
        self.assertTrue(set(re.findall(r"\bdemo\d\b", text)) <= {f"demo{n}" for n in range(1, 4)})

    def test_the_csv_has_lf_endings_and_no_archived_history_cards(self):
        raw = self.outputs[self.paths["csv_dir"] / "logistics_probe.csv"]
        self.assertNotIn(b"\r", raw)
        rows = list(csv.reader(io.StringIO(raw.decode())))
        active = [c for c in self._json()["cards"] if not c["archived_at"]]
        self.assertEqual(len(rows) - 1, len(active))
        self.assertLess(len(active), len(self._json()["cards"]))

    def test_the_manifest_lists_exactly_the_exported_specs(self):
        # Since the generator was retired (#2774) every sample is a spec, so the
        # manifest is built from the specs passed in and keeps no committed entry
        # a spec does not back (a dropped spec drops its entry, and the drift
        # check fails on it).
        manifest = json.loads(self.outputs[self.paths["sample_dir"] / "manifest.json"])
        self.assertEqual([e["id"] for e in manifest], ["logistics_probe"])
        entry = manifest[-1]
        json_bytes = self.outputs[self.paths["sample_dir"] / "logistics_probe.json"]
        import hashlib
        self.assertEqual(entry["sha256"], hashlib.sha256(json_bytes).hexdigest())
        self.assertEqual(entry["card_count"], len([c for c in self._json()["cards"] if not c["archived_at"]]))
        self.assertEqual(entry["file"], "logistics_probe.json")

    def test_both_docs_tables_list_the_sample(self):
        docs = self.outputs[self.paths["docs_page"]].decode()
        readme = self.outputs[self.paths["readme_page"]].decode()
        self.assertIn("| `logistics_probe.json` | Logistics Probe |", docs)
        self.assertIn("Probe highlights", docs)
        self.assertIn("| `logistics_probe.json` | Logistics Probe |", readme)

    def test_write_then_check_is_clean_and_an_edit_is_drift(self):
        changed = sample_export.write_outputs(self.outputs)
        self.assertTrue(changed)
        self.assertEqual(sample_export.drifted_paths(self.outputs), [])
        sample = self.paths["sample_dir"] / "logistics_probe.json"
        sample.write_text(sample.read_text().replace("Logistics Probe", "Hand edited"), encoding="utf-8")
        self.assertEqual(sample_export.drifted_paths(self.outputs), [sample])
        # A second write restores it.
        self.assertEqual(sample_export.write_outputs(self.outputs), [sample])
        self.assertEqual(sample_export.drifted_paths(self.outputs), [])

    def test_the_command_writes_and_check_names_an_edited_file(self):
        target = "boards.management.commands.export_sample_boards.sample_export.expected_outputs"
        sample = self.paths["sample_dir"] / "logistics_probe.json"
        # The class temp dir is shared: put every file back so the other tests see the committed copy.
        before = {p: (p.read_bytes() if p.exists() else None) for p in self.outputs}
        self.addCleanup(lambda: [p.write_bytes(b) if b is not None else p.unlink(missing_ok=True) for p, b in before.items()])
        with mock.patch(target, return_value=self.outputs):
            call_command("export_sample_boards", "--force", stdout=io.StringIO())
            self.assertEqual(sample.read_bytes(), self.outputs[sample])
            call_command("export_sample_boards", "--check", "--force", stdout=io.StringIO())
            sample.write_text(sample.read_text().replace("Logistics Probe", "Hand edited"), encoding="utf-8")
            with self.assertRaises(CommandError) as ctx:
                call_command("export_sample_boards", "--check", "--force", stdout=io.StringIO())
            self.assertIn(str(sample), str(ctx.exception))


class SampleExportHelperTests(SimpleTestCase):
    def test_personas_are_renamed_in_user_fields_and_mentions_only(self):
        data = {
            "title": "admin", "assignee": "maya", "created_by": "admin",
            "comments": [{"author": "jordan", "body": "@maya please look; admin-only field", "imported_from_username": None}],
        }
        out = sample_export.remap_personas(data)
        self.assertEqual(out["title"], "admin")
        self.assertEqual((out["assignee"], out["created_by"]), ("demo1", "demo3"))
        self.assertEqual(out["comments"][0]["author"], "demo2")
        self.assertEqual(out["comments"][0]["body"], "@demo1 please look; admin-only field")

    def test_choice_maps_are_key_sorted_wherever_they_nest(self):
        # PostgreSQL jsonb reorders keys, SQLite keeps insertion order: sorting makes both export alike (#2774).
        data = {"fields": [{"choice_colors": {"Story": "blue", "Bug": "red", "Spike": "violet"}, "other": {"b": 1, "a": 2},
                            "choice_resolutions": {"Not needed": "not_applicable", "Approved": "satisfied"}}]}
        out = sample_export.sort_choice_maps(data)
        self.assertEqual(list(out["fields"][0]["choice_colors"]), ["Bug", "Spike", "Story"])
        self.assertEqual(list(out["fields"][0]["other"]), ["b", "a"])  # only the choice maps are reordered
        self.assertEqual(list(out["fields"][0]["choice_resolutions"]), ["Approved", "Not needed"])

    def test_a_gallery_entry_must_be_complete_and_unique(self):
        spec = {"name": "X", "gallery": {"id": "x"}}
        with self.assertRaisesMessage(ValueError, "gallery is missing"):
            sample_export.gallery_specs([spec])
        full = {"name": GALLERY["title"], "gallery": dict(GALLERY)}
        with self.assertRaisesMessage(ValueError, "duplicate gallery ids"):
            sample_export.gallery_specs([full, {**full}])

    def test_a_sample_has_the_name_of_its_demo_board(self):
        # #3507: two names for one board is how the demo and the dialog came to look unrelated.
        with self.assertRaisesMessage(ValueError, "not the board's name"):
            sample_export.gallery_specs([{"name": "Another name", "gallery": dict(GALLERY)}])

    def _card(self, comments=(), activities=()):
        return {"title": "T", "description": "the visitor center", "comments": list(comments), "activities": list(activities)}

    def _change(self, was, now, actor):
        return {"event_type": "assignee_change", "from_value": was, "to_value": now, "actor": actor}

    def test_the_visitor_is_recast_as_someone_with_no_other_part_in_the_card(self):
        card = self._card(comments=[{"author": "maya", "body": "@visitor can you check?"}])
        out = sample_export._recast_visitor(card)
        self.assertEqual(out["comments"][0]["body"], "@jordan can you check?")  # not maya: she wrote it
        self.assertEqual(out["description"], "the visitor center")

        card = self._card(activities=[self._change("Unassigned", "visitor", "maya"), self._change("visitor", "jordan", "admin")])
        out = sample_export._recast_visitor(card)
        # Not maya (assigned it) or jordan (it went to him); admin passed on his own card.
        self.assertEqual([(a["from_value"], a["to_value"]) for a in out["activities"]], [("Unassigned", "admin"), ("admin", "jordan")])

    def test_a_card_the_visitor_has_no_part_in_is_untouched(self):
        card = self._card(comments=[{"author": "maya", "body": "Done."}])
        self.assertIs(sample_export._recast_visitor(card), card)

    def test_a_card_that_leaves_no_stand_in_fails_the_export(self):
        card = self._card(
            comments=[{"author": "admin", "body": "@visitor please"}],
            activities=[self._change("Unassigned", "visitor", "maya"), self._change("visitor", "jordan", "maya")],
        )
        with self.assertRaisesMessage(ValueError, "already has a part"):
            sample_export._recast_visitor(card)

    def test_only_times_after_the_anchor_are_clamped(self):
        data = {
            "created_at": "2026-03-15T02:00:00+00:00", "moved_at": "2026-03-14T23:00:00+00:00", "archived_at": None,
            "body": "2026-03-16T00:00:00+00:00", "due_date": "2026-04-01", "position": 3,
        }
        self.assertEqual(sample_export._clamp_to_anchor(data), {**data, "created_at": "2026-03-15T00:00:00+00:00"})

    def test_specs_without_a_gallery_are_not_samples(self):
        self.assertEqual(sample_export.gallery_specs([{"name": "Plain"}]), [])


class ExportSampleBoardsGuardTests(SimpleTestCase):
    """The export seeds the demo boards and accounts, so it has seed_demo_data's DEBUG guard."""

    target = "boards.management.commands.export_sample_boards.sample_export.expected_outputs"

    @override_settings(DEBUG=False)
    def test_refused_without_debug_or_force_and_nothing_is_seeded(self):
        for args in ((), ("--check",)):
            with self.subTest(args=args), mock.patch(self.target) as expected:
                with self.assertRaisesMessage(CommandError, "Refusing to export: DEBUG is False"):
                    call_command("export_sample_boards", *args, stdout=io.StringIO())
                expected.assert_not_called()

    @override_settings(DEBUG=False)
    def test_force_runs_it_when_debug_is_false(self):
        for args in (("--force",), ("--check", "--force")):
            with self.subTest(args=args), mock.patch(self.target, return_value={}) as expected:
                call_command("export_sample_boards", *args, stdout=io.StringIO())
                expected.assert_called_once()

    @override_settings(DEBUG=True)
    def test_debug_runs_it_without_force(self):
        with mock.patch(self.target, return_value={}) as expected:
            call_command("export_sample_boards", "--check", stdout=io.StringIO())
        expected.assert_called_once()

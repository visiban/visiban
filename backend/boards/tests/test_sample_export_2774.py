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
from django.test import SimpleTestCase, TestCase

from boards.management.commands import _sample_export as sample_export
from boards.management.commands._demo_site_data import BOARDS
from django.contrib.auth import get_user_model

from boards.models import Board

User = get_user_model()

GALLERY = {
    "id": "logistics_probe", "order": 99, "title": "Logistics Probe", "summary": "A probe sample.",
    "swimlane_theme": "lane", "highlights": "Probe highlights",
}


def _gallery_spec():
    spec = dict(next(b for b in BOARDS if b["name"] == "Logistics Exceptions"))
    spec["gallery"] = dict(GALLERY)
    return spec


class SampleBoardDriftTests(TestCase):
    """The committed sample files are what the demo boards export."""

    # Until the first real `gallery` spec lands (#2774 MR 2) this guards only the manifest and the
    # two generated docs tables; no demo board is exported yet.
    def test_committed_files_match_the_demo_boards(self):
        out = io.StringIO()
        # Raises CommandError (a non-zero exit) naming each stale file.
        call_command("export_sample_boards", "--check", stdout=out)
        self.assertIn("match the demo boards", out.getvalue())

    def test_check_fails_and_names_the_file_when_a_spec_exports_something_uncommitted(self):
        with mock.patch("boards.management.commands.export_sample_boards.BOARDS", [_gallery_spec()]):
            with self.assertRaises(CommandError) as ctx:
                call_command("export_sample_boards", "--check", stdout=io.StringIO())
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
        cls.outputs = sample_export.expected_outputs([spec], **cls.paths)
        cls.second = sample_export.expected_outputs([spec], **cls.paths)
        cls.boards_after = Board.objects.count()
        cls.users_after = User.objects.count()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        cls.tmp.cleanup()

    def _json(self):
        return json.loads(self.outputs[self.paths["sample_dir"] / "logistics_probe.json"])

    def test_the_export_is_deterministic(self):
        self.assertEqual(self.outputs, self.second)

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
        for address in re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", text):
            # Fictional addresses only: the reserved ``.example`` TLD, or a host under example.com.
            domain = address.split("@", 1)[1]
            self.assertTrue(domain.endswith((".example", ".example.com")) or domain == "example.com", address)
        self.assertTrue(set(re.findall(r"\bdemo\d\b", text)) <= {f"demo{n}" for n in range(1, 6)})

    def test_the_csv_has_lf_endings_and_no_archived_history_cards(self):
        raw = self.outputs[self.paths["csv_dir"] / "logistics_probe.csv"]
        self.assertNotIn(b"\r", raw)
        rows = list(csv.reader(io.StringIO(raw.decode())))
        active = [c for c in self._json()["cards"] if not c["archived_at"]]
        self.assertEqual(len(rows) - 1, len(active))
        self.assertLess(len(active), len(self._json()["cards"]))

    def test_the_manifest_gains_the_entry_and_keeps_the_others_byte_for_byte(self):
        committed = json.loads((self.paths["sample_dir"] / "manifest.json").read_text())
        manifest = json.loads(self.outputs[self.paths["sample_dir"] / "manifest.json"])
        self.assertEqual([e["id"] for e in manifest], [e["id"] for e in committed] + ["logistics_probe"])
        self.assertEqual(manifest[:-1], committed)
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
            call_command("export_sample_boards", stdout=io.StringIO())
            self.assertEqual(sample.read_bytes(), self.outputs[sample])
            call_command("export_sample_boards", "--check", stdout=io.StringIO())
            sample.write_text(sample.read_text().replace("Logistics Probe", "Hand edited"), encoding="utf-8")
            with self.assertRaises(CommandError) as ctx:
                call_command("export_sample_boards", "--check", stdout=io.StringIO())
            self.assertIn(str(sample), str(ctx.exception))


class SampleExportHelperTests(SimpleTestCase):
    def test_personas_are_renamed_in_user_fields_and_mentions_only(self):
        data = {
            "title": "admin", "assignee": "maya", "created_by": "admin",
            "comments": [{"author": "jordan", "body": "@visitor please look; admin-only field", "imported_from_username": None}],
        }
        out = sample_export.remap_personas(data)
        self.assertEqual(out["title"], "admin")
        self.assertEqual((out["assignee"], out["created_by"]), ("demo1", "demo3"))
        self.assertEqual(out["comments"][0]["author"], "demo2")
        self.assertEqual(out["comments"][0]["body"], "@demo4 please look; admin-only field")

    def test_a_gallery_entry_must_be_complete_and_unique(self):
        spec = {"name": "X", "gallery": {"id": "x"}}
        with self.assertRaisesMessage(ValueError, "gallery is missing"):
            sample_export.gallery_specs([spec])
        full = {"name": "A", "gallery": dict(GALLERY)}
        with self.assertRaisesMessage(ValueError, "duplicate gallery ids"):
            sample_export.gallery_specs([full, {"name": "B", "gallery": dict(GALLERY)}])

    def test_specs_without_a_gallery_are_not_samples(self):
        self.assertEqual(sample_export.gallery_specs([{"name": "Plain"}]), [])

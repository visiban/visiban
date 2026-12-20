"""Pure-helper tests for survivors in the import/export code added since 2026-12-06 (#3277).

The weekly mutation run counted these as survivors: the import-limit size text
(#3166) and the allowed-priorities clause of the board-behavior validator
(#2973). No database: both helpers are called directly.
"""

from django.test import SimpleTestCase

from visiban.utils import MAX_ALLOWED_PRIORITIES_LENGTH

from boards.views.import_export import (
    _format_import_limit,
    _validate_import_board_behavior,
)


class FormatImportLimitTests(SimpleTestCase):
    def test_under_one_kilobyte_is_shown_in_bytes(self):
        self.assertEqual(_format_import_limit(0), "0 B")
        self.assertEqual(_format_import_limit(1), "1 B")
        self.assertEqual(_format_import_limit(1023), "1023 B")

    def test_exactly_one_kilobyte_switches_to_kb(self):
        # The boundary is "< 1024": 1024 is already KB, never "1024 B".
        self.assertEqual(_format_import_limit(1024), "1.0 KB")

    def test_kb_keeps_one_decimal_place(self):
        self.assertEqual(_format_import_limit(1536), "1.5 KB")
        self.assertEqual(_format_import_limit(10 * 1024), "10.0 KB")
        self.assertEqual(_format_import_limit(2048 + 100), "2.1 KB")

    def test_kb_rounds_half_up_on_the_exact_value(self):
        # 1.25 KB is exactly half a tenth: half-up gives 1.3, half-even would give 1.2.
        self.assertEqual(_format_import_limit(1280), "1.3 KB")
        # One byte below the half stays down (1.2490 KB).
        self.assertEqual(_format_import_limit(1279), "1.2 KB")

    def test_just_under_one_megabyte_stays_kb(self):
        self.assertEqual(_format_import_limit(1024 * 1024 - 1), "1024.0 KB")

    def test_megabytes(self):
        self.assertEqual(_format_import_limit(1024 * 1024), "1 MB")
        self.assertEqual(_format_import_limit(25 * 1024 * 1024), "25 MB")
        self.assertEqual(_format_import_limit(1024 * 1024 * 5 // 4), "1.3 MB")


class AllowedPrioritiesTests(SimpleTestCase):
    def _error(self, value):
        out, err = _validate_import_board_behavior({"allowed_priorities": value})
        return out, err

    def test_valid_list_is_deduplicated_in_order(self):
        out, err = self._error(["low", "high", "low"])
        self.assertIsNone(err)
        self.assertEqual(out["allowed_priorities"], ["low", "high"])

    def test_length_cap_is_inclusive(self):
        at_cap = ["low"] * MAX_ALLOWED_PRIORITIES_LENGTH
        out, err = self._error(at_cap)
        self.assertIsNone(err)
        self.assertEqual(out["allowed_priorities"], ["low"])
        out, err = self._error(at_cap + ["low"])
        self.assertIsNone(out)
        self.assertIn("'allowed_priorities' must be a list", err)

    def test_not_a_list_is_refused(self):
        for bad in ("low", {"low": 1}, 5, True):
            with self.subTest(bad=bad):
                out, err = self._error(bad)
                self.assertIsNone(out)
                self.assertIn("'allowed_priorities'", err)

    def test_unknown_or_non_string_entries_are_refused_without_raising(self):
        # An unhashable entry must be refused by the isinstance check, not blow up
        # in the ``in valid`` set lookup (TypeError), so ``and`` must stay ``and``.
        for bad in (["bogus"], ["low", 3], [["low"]], [{"a": 1}], [None], [1]):
            with self.subTest(bad=bad):
                out, err = self._error(bad)
                self.assertIsNone(out)
                self.assertIn("'allowed_priorities'", err)

    def test_one_bad_entry_among_valid_ones_refuses_the_list(self):
        out, err = self._error(["low", "high", "bogus"])
        self.assertIsNone(out)
        self.assertIsNotNone(err)

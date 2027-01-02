"""The throughput forecast's pure function (#1100): a stable contract with no board in it."""

import ast
import datetime
import sys
from pathlib import Path

from django.test import SimpleTestCase

from boards.services import flow_metrics, forecast
from boards.services.forecast import Bin, FinishCards, WithinDays, forecast_throughput, seed_for

# Two weeks of a small team: 11 finish days, 18 cards, weekends off.
FORTNIGHT = [0, 2, 1, 3, 1, 2, 0, 0, 1, 1, 2, 3, 1, 1]
STEADY = [1, 0, 2, 1] * 10  # 40 days, 30 of them with a finish


def run(sample, target, window=365, seed=None):
    return forecast_throughput(sample, target, window, seed_for(sample, window) if seed is None else seed)


class ContractTests(SimpleTestCase):
    def test_module_imports_only_the_standard_library(self):
        tree = ast.parse(Path(forecast.__file__).read_text())
        roots = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                roots.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                self.assertEqual(node.level, 0, "a relative import couples the forecast to boards")
                roots.add(node.module.split(".")[0])
        self.assertTrue(roots)
        self.assertLessEqual(roots, set(sys.stdlib_module_names))

    def test_rank_is_the_flow_metrics_rank(self):
        for n in (1, 5, 7, 20, 99, forecast.RUNS):
            for p in forecast.PERCENTILES:
                with self.subTest(p=p, n=n):
                    self.assertEqual(forecast._rank(p, n), flow_metrics.percentile_rank(p, n))
        self.assertEqual(forecast.PERCENTILES, flow_metrics.PERCENTILES)

    def test_golden_values_for_a_fixed_seed(self):
        # A changed value here changes what every install shows for the same
        # history: it needs a changelog entry, not only a new number.
        when = forecast_throughput(FORTNIGHT, FinishCards(20), 14, 1100)
        self.assertEqual(when.percentiles, {50: 16, 85: 19, 95: 21})
        # The percentiles alone are the same if all runs share one generator,
        # and then asking for one more card can give an earlier date.
        self.assertEqual([b.runs for b in when.histogram][:3], [19, 210, 787])
        many = forecast_throughput(FORTNIGHT, WithinDays(28), 14, 1100)
        self.assertEqual(many.percentiles, {50: 36, 85: 31, 95: 28})
        self.assertEqual(seed_for(FORTNIGHT, 14), 13479270206434724040)

    def test_same_inputs_give_the_same_answer(self):
        self.assertEqual(run(STEADY, FinishCards(12)), run(list(STEADY), FinishCards(12)))

    def test_window_keeps_the_most_recent_days(self):
        older = [9] * 30 + FORTNIGHT
        self.assertEqual(run(older, WithinDays(7), window=14), run(FORTNIGHT, WithinDays(7), window=14))
        self.assertEqual(seed_for(older, 14), seed_for(FORTNIGHT, 14))
        self.assertNotEqual(seed_for(older, 15), seed_for(FORTNIGHT, 14))
        # Longer than the sample: the whole sample.
        self.assertEqual(run(FORTNIGHT, WithinDays(7), window=90).sampled_days, 14)

    def test_out_of_range_input_raises(self):
        for target in (FinishCards(0), FinishCards(10_001), WithinDays(0), WithinDays(366)):
            with self.subTest(target=target), self.assertRaises(ValueError):
                run(STEADY, target)
        with self.assertRaises(ValueError):
            run([-1] + STEADY, FinishCards(1))
        with self.assertRaises(ValueError):
            run(STEADY, FinishCards(1), window=0)


class PercentileTests(SimpleTestCase):
    def test_more_cards_are_never_earlier(self):
        previous = {50: 0, 85: 0, 95: 0}
        for cards in (1, 2, 5, 10, 11, 12, 40):
            found = run(STEADY, FinishCards(cards)).percentiles
            for p in forecast.PERCENTILES:
                with self.subTest(cards=cards, p=p):
                    self.assertGreaterEqual(found[p], previous[p])
            previous = found

    def test_a_later_date_never_has_fewer_cards(self):
        previous = {50: 0, 85: 0, 95: 0}
        for days in (1, 2, 7, 8, 30, 90):
            found = run(STEADY, WithinDays(days)).percentiles
            for p in forecast.PERCENTILES:
                with self.subTest(days=days, p=p):
                    self.assertGreaterEqual(found[p], previous[p])
            previous = found

    def test_a_higher_percentile_is_the_more_cautious_answer(self):
        when = run(STEADY, FinishCards(30)).percentiles
        self.assertLess(when[50], when[85])
        self.assertLess(when[85], when[95])
        many = run(STEADY, WithinDays(30)).percentiles
        self.assertGreater(many[50], many[85])
        self.assertGreater(many[85], many[95])

    def test_percentiles_agree_with_the_histogram(self):
        found = run(STEADY, WithinDays(5))
        self.assertTrue(all(b.start == b.end for b in found.histogram), "needs one value per bin")
        for p in forecast.PERCENTILES:
            reached = sum(b.runs for b in found.histogram if b.start >= found.percentiles[p])
            beaten = sum(b.runs for b in found.histogram if b.start > found.percentiles[p])
            self.assertGreaterEqual(reached * 100, p * found.runs)
            self.assertLess(beaten * 100, p * found.runs)

    def test_one_card_every_day_is_certain(self):
        self.assertEqual(run([1] * 20, FinishCards(12)).percentiles, {50: 12, 85: 12, 95: 12})
        self.assertEqual(run([1] * 20, WithinDays(12)).histogram, (Bin(12, 12, forecast.RUNS),))


class HorizonTests(SimpleTestCase):
    def test_unreachable_count_has_no_date_and_no_bins(self):
        found = run(STEADY, FinishCards(10_000))
        self.assertEqual(found.percentiles, {50: None, 85: None, 95: None})
        self.assertEqual((found.histogram, found.runs_beyond_horizon), ((), found.runs))

    def test_some_runs_past_the_horizon_push_only_the_high_percentiles_out(self):
        # 365 days at a mean of 5/14 a day is about 130 cards.
        sparse = [1, 0, 0] * 4 + [1, 0]
        found = run(sparse, FinishCards(130))
        self.assertIsNotNone(found.percentiles[50])
        self.assertIsNone(found.percentiles[95])
        self.assertGreater(found.runs_beyond_horizon, 0)
        self.assertEqual(sum(b.runs for b in found.histogram) + found.runs_beyond_horizon, found.runs)

    def test_counts_never_run_past_the_horizon(self):
        self.assertEqual(run(STEADY, WithinDays(365)).runs_beyond_horizon, 0)


class HistogramTests(SimpleTestCase):
    def test_bins_are_equal_width_contiguous_and_complete(self):
        for target in (FinishCards(3), FinishCards(200), WithinDays(200)):
            with self.subTest(target=target):
                found = run(STEADY, target)
                self.assertLessEqual(len(found.histogram), forecast.MAX_BINS)
                self.assertEqual(len({b.end - b.start for b in found.histogram}), 1)
                for left, right in zip(found.histogram, found.histogram[1:]):
                    self.assertEqual(right.start, left.end + 1)
                self.assertEqual(sum(b.runs for b in found.histogram), found.runs)

    def test_bin_edges(self):
        self.assertEqual(forecast._bins([1, 1, 20]), (Bin(1, 1, 2), *(Bin(i, i, 0) for i in range(2, 20)), Bin(20, 20, 1)))
        wide = forecast._bins([1, 21])
        self.assertEqual((wide[0], wide[-1], len(wide)), (Bin(1, 2, 1), Bin(21, 22, 1), 11))


class HistoryFloorTests(SimpleTestCase):
    def _history(self, sample):
        return run(sample, FinishCards(1)).history

    def test_floor_edges(self):
        self.assertEqual(self._history([1] * 13), "insufficient")
        self.assertEqual(self._history([1] * 14), "limited")
        self.assertEqual(self._history([1] * 4 + [0] * 30), "insufficient")
        self.assertEqual(self._history([1] * 5 + [0] * 30), "limited")
        self.assertEqual(self._history([1] * 19 + [0] * 30), "limited")
        self.assertEqual(self._history([1] * 20 + [0] * 30), "ok")

    def test_one_bulk_day_does_not_pass(self):
        self.assertEqual(self._history([0] * 40 + [500]), "insufficient")

    def test_below_the_floor_there_are_no_numbers(self):
        for sample in ([], [0] * 60, [1] * 13):
            with self.subTest(days=len(sample)):
                found = run(sample, WithinDays(10))
                self.assertIsNone(found.percentiles)
                self.assertEqual((found.histogram, found.runs, found.runs_beyond_horizon), ((), 0, 0))
                self.assertEqual(found.sampled_days, len(sample))
                self.assertEqual(found.finished, sum(sample))


class QuestionErrorsTests(SimpleTestCase):
    """``question_errors`` (#3547): the rule REST and MCP share, including the absent-input case (#1075)."""

    TODAY = datetime.date(2026, 7, 15)

    def errors(self, has_cards, by_date):
        return forecast.question_errors(has_cards=has_cards, by_date=by_date, today=self.TODAY)

    def test_neither_and_both_are_refused(self):
        message = {"non_field_errors": "Send exactly one of cards and by_date."}
        self.assertEqual(self.errors(False, None), message)
        self.assertEqual(self.errors(True, self.TODAY + datetime.timedelta(days=1)), message)

    def test_horizon_edges(self):
        for offset, ok in ((-1, False), (0, False), (1, True), (365, True), (366, False)):
            with self.subTest(offset=offset):
                found = self.errors(False, self.TODAY + datetime.timedelta(days=offset))
                self.assertEqual(found == {}, ok)
        self.assertEqual(self.errors(True, None), {})

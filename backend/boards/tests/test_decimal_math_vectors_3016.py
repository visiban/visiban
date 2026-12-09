"""Decimal-safe number math against the shared golden vectors (#3016).

``fixtures/decimal_math_vectors.json`` is also read by the Vitest file
``frontend/src/test/exactNumber.test.ts``, so the server's ``Decimal`` and the
client's scaled-BigInt arithmetic cannot drift apart.
"""

import json
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase

from boards.services import computed_values

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "decimal_math_vectors.json").read_text())
A = computed_values.Aggregate


def _trim(number):
    """Plain text without trailing zeros, the form the vectors use."""
    text = format(number, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


class DecimalMathVectorTests(SimpleTestCase):
    def numbers(self, values):
        parsed = [computed_values.parse_number(v) for v in values]
        self.assertNotIn(None, parsed)
        return parsed

    def test_sum(self):
        # Decimals directly, not parse_number: one vector sits above 2^53, which
        # the 10^15 input bound would refuse. The sum itself must still be exact.
        for case in VECTORS["sum"]:
            value = computed_values._aggregate(A.SUM, [Decimal(v) for v in case["values"]])
            self.assertEqual(Decimal(str(value)), Decimal(case["expected"]), case)

    def test_sum_json_is_int_when_whole_else_float(self):
        self.assertIsInstance(computed_values._aggregate(A.SUM, self.numbers(["1e3", "+5"])), int)
        self.assertEqual(computed_values._aggregate(A.SUM, self.numbers(["0.1", "0.2"])), 0.3)

    def test_round_half_away_from_zero(self):
        for case in VECTORS["round"]:
            rounded = computed_values.round_half_away(
                Decimal(case["value"].strip()), case["places"],
            )
            self.assertEqual(format(rounded, "f"), case["expected"], case)

    def test_average(self):
        for case in VECTORS["average"]:
            average = computed_values.average(self.numbers(case["values"]))
            self.assertEqual(_trim(average), case["expected"], case)

    def test_average_through_the_aggregate(self):
        value = computed_values._aggregate(A.AVERAGE, self.numbers(["1", "1", "2"]))
        self.assertEqual(value, 1.33)

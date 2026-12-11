"""Decimal-safe number math against the shared golden vectors (#3016).

The ``round`` vectors are client-only: the server returns unrounded sums and
averages and the client rounds at display.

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

    def test_average_is_the_unrounded_quotient(self):
        # No server rounding (#3016): the client rounds once, at display, to the
        # field's decimals. Rounding here too would round twice (4.5454 -> 4.55 -> 4.6).
        for case in VECTORS["average"]:
            value = computed_values._aggregate(A.AVERAGE, self.numbers(case["values"]))
            self.assertEqual(value, case["json"], case)

"""The mutation runner's ordering plugin (``backend/mutation_order.py``, #3277).

It must move the tests that need no database ahead of the database tests and keep the
relative order inside each group: the set of tests is unchanged, so a mutant's verdict is
the same and only the first failure under ``-x`` comes sooner.
"""

from types import SimpleNamespace

from django.test import SimpleTestCase, TestCase, TransactionTestCase

import mutation_order
from mutmut_config import TARGETS, runner_command


def _item(name, cls=None, marker=None, fixtures=()):
    return SimpleNamespace(
        name=name,
        cls=cls,
        fixturenames=list(fixtures),
        get_closest_marker=lambda m, _marker=marker: (
            _marker if m == "django_db" else None
        ),
    )


class MutationOrderTests(SimpleTestCase):
    def test_no_database_tests_move_first_keeping_each_group_in_order(self):
        items = [
            _item("db_case", cls=TestCase),
            _item("pure_a", cls=SimpleTestCase),
            _item("transactional", cls=TransactionTestCase),
            _item("marked", marker=object()),
            _item("db_fixture", fixtures=("db",)),
            _item("tx_fixture", fixtures=("transactional_db",)),
            _item("live", fixtures=("live_server",)),
            _item("pure_b"),
        ]
        mutation_order.pytest_collection_modifyitems(items)
        self.assertEqual(
            [i.name for i in items],
            [
                "pure_a",
                "pure_b",
                "db_case",
                "transactional",
                "marked",
                "db_fixture",
                "tx_fixture",
                "live",
            ],
        )

    def test_all_database_tests_keep_their_order(self):
        items = [_item("b", cls=TestCase), _item("a", cls=TestCase)]
        mutation_order.pytest_collection_modifyitems(items)
        self.assertEqual([i.name for i in items], ["b", "a"])

    def test_no_items_is_a_no_op(self):
        items = []
        mutation_order.pytest_collection_modifyitems(items)
        self.assertEqual(items, [])

    def test_every_target_runner_loads_the_plugin(self):
        for target in TARGETS:
            self.assertIn(" -p mutation_order ", runner_command(target), target.name)

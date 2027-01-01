"""Dead rows from one slow test class do not slow the next.

CI's test Postgres runs with ``autovacuum=off``, so the rows a ``TestCase``
rolls back stay on disk until something vacuums them; ``backend/conftest.py``
does so after each ``slow`` class. The Postgres tests make their own table and
roll rows back in it, as a ``TestCase`` class does.
"""
import time
import warnings
from types import SimpleNamespace
from unittest import mock, skipUnless

import conftest
import pytest
from django.db import OperationalError, connection, transaction
from django.test import SimpleTestCase, TransactionTestCase
from psycopg import sql

from boards.tests.suite_isolation import (
    DEAD_TUPLE_THRESHOLD,
    is_slow_class_boundary,
    vacuum_dead_tables,
)

PROBE = "slow_vacuum_probe"


def _node():
    return SimpleNamespace(stash=pytest.Stash())


def _item(parent, slow=True):
    # Not Mock(parent=...): Mock takes `parent` for itself.
    markers = {"slow": object()} if slow else {}
    return SimpleNamespace(parent=parent, get_closest_marker=markers.get)


class SlowClassBoundaryTests(SimpleTestCase):
    def test_the_last_test_of_a_slow_class_is_a_boundary(self):
        self.assertTrue(is_slow_class_boundary(_item(_node()), _item(_node(), slow=False)))

    def test_the_next_test_of_the_same_class_is_not(self):
        parent = _node()
        self.assertFalse(is_slow_class_boundary(_item(parent), _item(parent)))

    def test_an_unmarked_class_is_not(self):
        self.assertFalse(is_slow_class_boundary(_item(_node(), slow=False), _item(_node())))

    def test_a_class_that_ends_on_an_unmarked_test_after_a_slow_one_is(self):
        parent = _node()
        last = _item(parent, slow=False)
        self.assertFalse(is_slow_class_boundary(_item(parent), last))
        self.assertTrue(is_slow_class_boundary(last, _item(_node())))

    def test_the_last_test_of_the_session_is_not(self):
        self.assertFalse(is_slow_class_boundary(_item(_node()), None))


class TeardownHookTests(SimpleTestCase):
    """Drives the conftest hook's own generator, with the helper patched."""

    def _run(self, item, nextitem, configured_name):
        blocker = mock.MagicMock()
        item.config = SimpleNamespace(
            stash={
                conftest._configured_db_name: configured_name,
                conftest.blocking_manager_key: blocker,
            }
        )
        with mock.patch("boards.tests.suite_isolation.vacuum_dead_tables") as vacuum:
            hook = conftest.pytest_runtest_teardown(item, nextitem)
            next(hook)
            vacuum.assert_not_called()  # not before the class teardown has run
            with self.assertRaises(StopIteration):
                next(hook)
        return vacuum.call_count

    def test_pytest_runs_it_as_a_wrapper(self):
        # The tests below drive the generator by hand, so only this proves
        # pytest resumes it after the class teardown; without the decorator
        # the hook would run as a plain hook and VACUUM would never happen.
        self.assertTrue(conftest.pytest_runtest_teardown.pytest_impl["wrapper"])

    def test_vacuums_at_a_slow_class_boundary(self):
        self.assertEqual(self._run(_item(_node()), _item(_node()), "some_other_name"), 1)

    def test_does_nothing_inside_a_class(self):
        parent = _node()
        self.assertEqual(self._run(_item(parent), _item(parent), "some_other_name"), 0)

    def test_does_nothing_when_no_test_database_was_set_up(self):
        name = str(connection.settings_dict["NAME"])
        self.assertEqual(self._run(_item(_node()), _item(_node()), name), 0)


class TeardownHookAbsentInputTests(SimpleTestCase):
    def test_no_recorded_database_name_neither_raises_nor_vacuums(self):
        item, nextitem = _item(_node()), _item(_node())
        item.config = SimpleNamespace(stash={conftest.blocking_manager_key: mock.MagicMock()})
        with mock.patch("boards.tests.suite_isolation.vacuum_dead_tables") as vacuum:
            hook = conftest.pytest_runtest_teardown(item, nextitem)
            next(hook)
            with self.assertRaises(StopIteration):
                next(hook)
        vacuum.assert_not_called()


class VacuumOffPostgresTests(SimpleTestCase):
    def test_a_driver_error_is_a_warning_and_returns_nothing(self):
        broken = mock.MagicMock(vendor="postgresql", in_atomic_block=False, connection=object())
        broken.get_autocommit.return_value = True
        broken.cursor.side_effect = OperationalError("connection lost")
        with mock.patch("django.db.connections", {"default": broken}):
            with self.assertWarns(UserWarning):
                self.assertEqual(vacuum_dead_tables(), [])

    def test_does_nothing_on_another_database(self):
        other = mock.Mock(vendor="sqlite")
        with mock.patch("django.db.connections", {"default": other}):
            self.assertEqual(vacuum_dead_tables(), [])
        other.cursor.assert_not_called()


@skipUnless(connection.vendor == "postgresql", "VACUUM and pg_stat_user_tables are PostgreSQL only")
class VacuumDeadTablesTests(TransactionTestCase):
    def setUp(self):
        with connection.cursor() as cursor:
            cursor.execute(sql.SQL("CREATE TABLE {} (n integer)").format(sql.Identifier(PROBE)))
        self.addCleanup(self._drop)

    def _drop(self):
        with connection.cursor() as cursor:
            cursor.execute(sql.SQL("DROP TABLE {}").format(sql.Identifier(PROBE)))

    def _roll_back_rows(self, count):
        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute(
                    sql.SQL("INSERT INTO {} SELECT generate_series(1, %s)").format(sql.Identifier(PROBE)),
                    [count],
                )
            transaction.set_rollback(True)

    def _query(self, sql):
        with connection.cursor() as cursor:
            cursor.execute(sql, [PROBE])
            return cursor.fetchone()

    def test_reclaims_rolled_back_rows_without_analyzing(self):
        self._roll_back_rows(DEAD_TUPLE_THRESHOLD * 5)
        self.assertGreater(self._query("SELECT pg_relation_size(%s::regclass)")[0], 0)

        self.assertIn(PROBE, vacuum_dead_tables())

        self.assertEqual(self._query("SELECT pg_relation_size(%s::regclass)")[0], 0)
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_stat_clear_snapshot()")
        self.assertEqual(
            self._query(
                "SELECT last_vacuum IS NOT NULL, last_analyze FROM pg_stat_user_tables "
                "WHERE relname = %s"
            ),
            (True, None),
        )
        self.assertEqual(
            self._query("SELECT count(*) FROM pg_stats WHERE tablename = %s"), (0,)
        )
        self.assertTrue(connection.get_autocommit())

    def test_leaves_a_table_below_the_threshold_alone(self):
        self._roll_back_rows(DEAD_TUPLE_THRESHOLD // 2)
        self.assertNotIn(PROBE, vacuum_dead_tables())

    def test_does_nothing_inside_a_transaction(self):
        self._roll_back_rows(DEAD_TUPLE_THRESHOLD * 5)
        # Make the dead rows visible to statistics before the transaction
        # starts (the flush only happens once the session is idle), so that
        # only the in-transaction guards stand between this call and a VACUUM.
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_stat_force_next_flush()")
            for _ in range(50):
                cursor.execute(
                    "SELECT n_dead_tup FROM pg_stat_user_tables WHERE relname = %s",
                    [PROBE],
                )
                if cursor.fetchone()[0] > DEAD_TUPLE_THRESHOLD:
                    break
                time.sleep(0.1)
        # PostgreSQL's refusal is caught and turned into a warning, so turn
        # warnings into errors: an attempted VACUUM here must fail the test.
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            with transaction.atomic():
                self.assertEqual(vacuum_dead_tables(), [])

    def test_closes_a_connection_it_had_to_open(self):
        connection.close()
        self.assertIsNone(connection.connection)
        vacuum_dead_tables()
        self.assertIsNone(connection.connection)

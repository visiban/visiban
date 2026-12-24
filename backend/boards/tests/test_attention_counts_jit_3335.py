"""The Home attention aggregate runs with PostgreSQL JIT off (#3335).

PostgreSQL only: SQLite has no ``jit`` setting and takes the plain path.
"""

import contextlib
import datetime
from unittest import skipUnless
from unittest.mock import patch

from django.db import connection, transaction
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from boards.models import Card, CardRelation, Swimlane
from boards.services import health_compute
from boards.services.health_compute import attention_counts_for_boards
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_user

POSTGRES = connection.vendor == "postgresql"


def _jit():
    with connection.cursor() as cursor:
        cursor.execute("SHOW jit")
        return cursor.fetchone()[0]


def _set_session_jit(value):
    with connection.cursor() as cursor:
        cursor.execute("SELECT set_config('jit', %s, false)", [value])


class _Fixture:
    def setUp(self):
        owner = _make_user("jit_owner")
        self.board = _make_board(owner, name="J", staleness_threshold_days=7)
        todo = _make_column(self.board, "Todo", 0)
        lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        old = _make_card(todo, lane, title="old")
        Card.objects.filter(pk=old.pk).update(created_at=timezone.now() - datetime.timedelta(days=30))
        blocked = _make_card(todo, lane, title="blocked", blocked_at=timezone.now())
        target = _make_card(todo, lane, title="related")
        CardRelation.objects.create(from_card=blocked, to_card=target, relation_type=CardRelation.Type.BLOCKS)
        self.expected = {self.board.pk: {"stale": 1, "blocked": 2}}
        self.addCleanup(_set_session_jit, _jit())
        _set_session_jit("on")

    def _count_recording_jit(self):
        """Run the count; return ``(result, jit value seen by the card aggregate)``."""
        seen = []

        def record(execute, sql, params, many, context):
            if 'FROM "cards"' in sql:
                context["cursor"].cursor.execute("SHOW jit")
                seen.append(context["cursor"].cursor.fetchone()[0])
            return execute(sql, params, many, context)

        with connection.execute_wrapper(record):
            result = attention_counts_for_boards([self.board.pk])
        return result, seen


@skipUnless(POSTGRES, "jit is a PostgreSQL setting")
class JitOffInsideACallersTransactionTests(_Fixture, TestCase):
    def test_aggregate_runs_with_jit_off_and_the_callers_value_returns(self):
        result, seen = self._count_recording_jit()
        self.assertEqual(seen, ["off"])
        self.assertEqual(result, self.expected)
        self.assertEqual(_jit(), "on")

    def test_counts_are_the_same_with_jit_on(self):
        # jit_above_cost=0 makes PostgreSQL compile even this small plan (when built with LLVM).
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute("SET LOCAL jit_above_cost = 0")
            with patch.object(health_compute, "_jit_off", lambda using: contextlib.nullcontext()):
                with_jit, seen = self._count_recording_jit()
        self.assertEqual(seen, ["on"])
        self.assertEqual(with_jit, self._count_recording_jit()[0])

    def test_a_failed_query_leaves_the_callers_value(self):
        with self.assertRaises(RuntimeError):
            with health_compute._jit_off("default"):
                raise RuntimeError("boom")
        self.assertEqual(_jit(), "on")


@skipUnless(POSTGRES, "jit is a PostgreSQL setting")
class JitOffOutsideATransactionTests(_Fixture, TransactionTestCase):
    def test_setting_ends_with_its_own_transaction(self):
        """No session state is left for the next user of a pooled connection."""
        self.assertFalse(connection.in_atomic_block)
        result, seen = self._count_recording_jit()
        self.assertEqual(seen, ["off"])
        self.assertEqual(result, self.expected)
        self.assertFalse(connection.in_atomic_block)
        self.assertEqual(_jit(), "on")

"""Migrate-time check of boards/0179: stored column wip_limit <= 0 becomes NULL (#3259)."""

import importlib

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase

BEFORE = [("boards", "0178_board_preview_log")]
AFTER = [("boards", "0179_column_wip_limit_zero_to_null")]

pytestmark = pytest.mark.migrations


class ColumnWipLimitZeroToNullTests(TransactionTestCase):
    def _migrate(self, targets):
        # Pin accounts at its leaf so the historical User model matches the live users table
        # (the boards target alone resolves accounts to an older state).
        executor = MigrationExecutor(connection)
        accounts_leaf = [
            n for n in executor.loader.graph.leaf_nodes() if n[0] == "accounts"
        ]
        targets = targets + accounts_leaf
        executor.migrate(targets)
        return executor.loader.project_state(targets).apps

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.migrate(executor.loader.graph.leaf_nodes())

    def _seed(self):
        apps = self._migrate(BEFORE)
        Board = apps.get_model("boards", "Board")
        User = apps.get_model("accounts", "User")
        owner = User.objects.create(username="own3259", password="x")
        Column = apps.get_model("boards", "Column")
        board = Board.objects.create(name="b3259", owner=owner)
        cols = {}
        for i, limit in enumerate([0, -1, None, 5]):
            cols[limit] = Column.objects.create(
                board=board, name=f"c{i}", position=i, wip_limit=limit, uid=f"u3259{i}"
            )
        return cols

    def _limits(self, apps, cols):
        Column = apps.get_model("boards", "Column")
        return {k: Column.objects.get(pk=c.pk).wip_limit for k, c in cols.items()}

    def test_zero_and_negative_become_null_others_untouched(self):
        cols = self._seed()
        apps = self._migrate(AFTER)
        self.assertEqual(
            self._limits(apps, cols), {0: None, -1: None, None: None, 5: 5}
        )

    def test_forward_is_idempotent(self):
        cols = self._seed()
        apps = self._migrate(AFTER)
        mod = importlib.import_module(
            "boards.migrations.0179_column_wip_limit_zero_to_null"
        )
        mod.zero_wip_limit_to_null(apps, None)
        self.assertEqual(
            self._limits(apps, cols), {0: None, -1: None, None: None, 5: 5}
        )

    def test_reverse_is_a_noop(self):
        cols = self._seed()
        self._migrate(AFTER)
        apps = self._migrate(BEFORE)
        self.assertEqual(
            self._limits(apps, cols), {0: None, -1: None, None: None, 5: 5}
        )

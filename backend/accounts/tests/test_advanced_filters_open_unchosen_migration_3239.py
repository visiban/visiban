"""Migrate-time check of accounts/0046's False -> NULL data step (#3239)."""

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase

BEFORE = [("accounts", "0045_notice_keys_moved_here")]
AFTER = [("accounts", "0046_advanced_filters_open_unchosen")]

pytestmark = pytest.mark.migrations


class AdvancedFiltersOpenUnchosenMigrationTests(TransactionTestCase):
    def _migrate(self, targets):
        executor = MigrationExecutor(connection)
        executor.migrate(targets)
        return executor.loader.project_state(targets).apps

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.migrate(executor.loader.graph.leaf_nodes())

    def _make(self, apps, name, value):
        User = apps.get_model("accounts", "User")
        return User.objects.create(username=name, advanced_filters_open=value).pk

    def _values(self, apps, pks):
        User = apps.get_model("accounts", "User")
        return [User.objects.get(pk=pk).advanced_filters_open for pk in pks]

    def test_false_becomes_null_and_other_values_are_untouched(self):
        apps = self._migrate(BEFORE)
        pks = [self._make(apps, "f3239", False), self._make(apps, "t3239", True), self._make(apps, "n3239", None)]
        apps = self._migrate(AFTER)
        self.assertEqual(self._values(apps, pks), [None, True, None])

    def test_rerun_is_idempotent(self):
        apps = self._migrate(BEFORE)
        pks = [self._make(apps, "f3239", False), self._make(apps, "t3239", True)]
        apps = self._migrate(AFTER)
        from importlib import import_module

        mod = import_module("accounts.migrations.0046_advanced_filters_open_unchosen")
        # Re-run with nothing matching: no change.
        mod.false_to_unchosen(apps, None)
        self.assertEqual(self._values(apps, pks), [None, True])
        # A new False row appears; a rerun changes only that row.
        new_pk = self._make(apps, "new3239", False)
        mod.false_to_unchosen(apps, None)
        self.assertEqual(self._values(apps, pks + [new_pk]), [None, True, None])

    def test_reverse_is_a_noop(self):
        apps = self._migrate(AFTER)
        pk = self._make(apps, "r3239", True)
        apps = self._migrate(BEFORE)  # must not raise
        self.assertEqual(self._values(apps, [pk]), [True])

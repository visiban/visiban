"""Migrate-time check of accounts/0043's upgrade-marker data step (#3174)."""

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase

BEFORE = [("accounts", "0042_site_setting_docs_base_url")]
AFTER = [("accounts", "0043_quiet_defaults_prefs")]

pytestmark = pytest.mark.migrations


class QuietDefaultsUpgradeMarkerMigrationTests(TransactionTestCase):
    def _migrate(self, targets):
        executor = MigrationExecutor(connection)
        executor.migrate(targets)
        return executor.loader.project_state(targets).apps

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.migrate(executor.loader.graph.leaf_nodes())

    def test_an_existing_install_is_stamped(self):
        apps = self._migrate(BEFORE)
        apps.get_model("accounts", "SiteSetting").objects.create(pk=1)
        apps = self._migrate(AFTER)
        stamped = apps.get_model("accounts", "SiteSetting").objects.get(pk=1).quiet_defaults_upgraded_at
        self.assertIsNotNone(stamped)

    def test_a_fresh_install_gets_no_row_and_no_marker(self):
        apps = self._migrate(BEFORE)
        apps.get_model("accounts", "SiteSetting").objects.all().delete()
        apps = self._migrate(AFTER)
        self.assertFalse(apps.get_model("accounts", "SiteSetting").objects.exists())

    def test_reverse_is_a_noop(self):
        self._migrate(AFTER)
        self._migrate(BEFORE)  # must not raise

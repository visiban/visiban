"""Migrate-time check of accounts/0053's data step (#3647).

An install that is already in use stores ``False``, so it keeps today's
behavior; a new one stays undecided (``NULL``, or no row at all).
"""

import importlib
from types import SimpleNamespace

import pytest
from django.apps import apps as live_apps
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase

BEFORE = [("accounts", "0052_user_session_epoch")]
AFTER = [("accounts", "0053_site_setting_require_email_confirmation")]


@pytest.mark.migrations
class RequireEmailConfirmationMigrationTests(TransactionTestCase):
    def _migrate(self, targets):
        executor = MigrationExecutor(connection)
        executor.migrate(targets)
        return executor.loader.project_state(targets).apps

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.migrate(executor.loader.graph.leaf_nodes())

    def _before(self):
        apps = self._migrate(BEFORE)
        apps.get_model("accounts", "SiteSetting").objects.all().delete()
        apps.get_model("accounts", "User").objects.all().delete()
        return apps

    def _after(self):
        return self._migrate(AFTER).get_model("accounts", "SiteSetting").objects

    def test_a_new_database_stays_undecided_with_no_row(self):
        self._before()
        self.assertFalse(self._after().exists())

    def test_an_install_with_users_and_no_row_gets_one(self):
        apps = self._before()
        apps.get_model("accounts", "User").objects.create(username="early3647")
        row = self._after().get()
        self.assertEqual(row.pk, 1)
        self.assertIs(row.require_email_confirmation, False)
        self.assertIsNone(row.email_confirmation_requested_by)

    def test_an_install_with_a_row_keeps_its_other_settings(self):
        apps = self._before()
        apps.get_model("accounts", "SiteSetting").objects.create(
            pk=1, registration_mode="closed", uploads_enabled=False
        )
        row = self._after().get()
        self.assertIs(row.require_email_confirmation, False)
        self.assertEqual(row.registration_mode, "closed")
        self.assertFalse(row.uploads_enabled)

    def test_reverse_does_not_raise(self):
        self._migrate(AFTER)
        self._migrate(BEFORE)


class DataStepTests(TestCase):
    """What the executor cannot show: a value that is already there, and the squash flag."""

    module = importlib.import_module("accounts.migrations.0053_site_setting_require_email_confirmation")

    def test_a_stored_choice_is_never_overwritten(self):
        SiteSetting = live_apps.get_model("accounts", "SiteSetting")
        for value, expected in ((True, True), (False, False), (None, False)):
            with self.subTest(value=value):
                SiteSetting.objects.all().delete()
                SiteSetting.objects.create(pk=1, require_email_confirmation=value)
                self.module.record_existing_installs_as_not_requiring(
                    live_apps, SimpleNamespace(connection=connection)
                )
                self.assertIs(SiteSetting.objects.get(pk=1).require_email_confirmation, expected)

    def test_a_squash_may_not_drop_the_data_step(self):
        self.assertFalse(self.module.Migration.operations[-1].elidable)

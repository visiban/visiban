"""#3174 / #3176: the quiet-defaults preferences on the identity object.

* ``User.show_column_rules`` (tri-state, null = has not chosen) and
  ``User.advanced_filters_open``, written through ``PATCH /auth/me/``.
* ``dismissed_notices`` on ``/auth/me/`` and ``/auth/user/``, and
  ``POST /auth/me/notices/<key>/dismiss/``: 204, idempotent, 404 for an unknown
  key, refused without a caller, and safe under two concurrent tabs.
* Upgrade-note eligibility: only accounts created before
  ``SiteSetting.quiet_defaults_upgraded_at`` may see ``upgrade_line`` /
  ``upgrade_line_admin``; a null marker makes nobody eligible (fail closed).
* The data step of accounts migration 0043.
"""

import importlib
import threading
from datetime import timedelta

from django.apps import apps as live_apps
from django.core.cache import cache
from django.db import IntegrityError, connection, connections, transaction
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import (
    SiteSetting,
    User,
    UserNoticeDismissal,
    dismissed_notice_keys,
    get_quiet_defaults_upgraded_at,
)
from boards.models import Board, BoardMembership
from boards.tests.lock_wait import assert_blocked_on_lock

ME = "/api/v1/auth/me/"
AUTH_USER = "/api/v1/auth/user/"
# #3127: the "Moved here" notes share the upgrade notes' audience (people who knew the old toolbar).
UPGRADE_KEYS = ["moved_board_actions", "moved_view", "upgrade_line", "upgrade_line_admin"]
ALL_KEYS = sorted(UserNoticeDismissal.Key.values)


def dismiss_url(key):
    return f"/api/v1/auth/me/notices/{key}/dismiss/"


def set_upgraded_at(value):
    """Set the upgrade marker the way only the migration does, and evict its cache."""
    setting = SiteSetting.get()
    setting.quiet_defaults_upgraded_at = value
    setting.save()


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="qd_user", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)


class ShowColumnRulesTests(_Base):
    def test_defaults_to_not_chosen(self):
        self.assertIsNone(self.user.show_column_rules)
        self.assertIsNone(self.client.get(ME).json()["show_column_rules"])

    def test_each_state_round_trips(self):
        for value in (True, False, None):
            with self.subTest(value=value):
                resp = self.client.patch(ME, {"show_column_rules": value}, format="json")
                self.assertEqual(resp.status_code, 200, resp.content)
                self.assertIs(resp.json()["show_column_rules"], value)
                self.user.refresh_from_db()
                self.assertIs(self.user.show_column_rules, value)
                self.assertIs(self.client.get(AUTH_USER).json()["show_column_rules"], value)

    def test_invalid_value_is_refused(self):
        for bad in ("sometimes", 7, [True], {"a": 1}):
            with self.subTest(value=bad):
                resp = self.client.patch(ME, {"show_column_rules": bad}, format="json")
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("show_column_rules", resp.json())
        self.user.refresh_from_db()
        self.assertIsNone(self.user.show_column_rules)

    def test_omitting_it_leaves_it_unchanged(self):
        User.objects.filter(pk=self.user.pk).update(show_column_rules=True)
        resp = self.client.patch(ME, {"display_name": "Q"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.user.refresh_from_db()
        self.assertIs(self.user.show_column_rules, True)


class AdvancedFiltersOpenTests(_Base):
    """#3204: tri-state, like show_column_rules. None = has not chosen, which is
    the only state the client seeds from (#3199), so seeding happens once per
    account rather than once per browser."""

    def test_defaults_to_not_chosen(self):
        self.assertIsNone(self.user.advanced_filters_open)
        self.assertIsNone(self.client.get(ME).json()["advanced_filters_open"])
        self.assertIsNone(self.client.get(AUTH_USER).json()["advanced_filters_open"])

    def test_round_trips(self):
        for value in (True, False):
            with self.subTest(value=value):
                resp = self.client.patch(ME, {"advanced_filters_open": value}, format="json")
                self.assertEqual(resp.status_code, 200, resp.content)
                self.assertIs(resp.json()["advanced_filters_open"], value)
                self.user.refresh_from_db()
                self.assertIs(self.user.advanced_filters_open, value)

    def test_stored_false_reads_back_as_a_choice_not_as_unset(self):
        """A person who chose closed is told apart from one who never chose: a
        second browser reads False, not null, and so never seeds (#3204)."""
        self.client.patch(ME, {"advanced_filters_open": False}, format="json")
        second_browser = APIClient()
        second_browser.force_authenticate(User.objects.get(pk=self.user.pk))
        self.assertIs(second_browser.get(ME).json()["advanced_filters_open"], False)

    def test_null_goes_back_to_not_chosen(self):
        User.objects.filter(pk=self.user.pk).update(advanced_filters_open=True)
        resp = self.client.patch(ME, {"advanced_filters_open": None}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertIsNone(resp.json()["advanced_filters_open"])
        self.user.refresh_from_db()
        self.assertIsNone(self.user.advanced_filters_open)

    def test_invalid_value_is_refused(self):
        for bad in ("sometimes", [True], {"a": 1}):
            with self.subTest(value=bad):
                resp = self.client.patch(ME, {"advanced_filters_open": bad}, format="json")
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertIn("advanced_filters_open", resp.json())
        self.user.refresh_from_db()
        self.assertIsNone(self.user.advanced_filters_open)

    def test_another_user_is_untouched(self):
        other = User.objects.create_user(username="qd_other", password="pass")
        res = self.client.patch(ME, {"advanced_filters_open": True, "show_column_rules": False}, format="json")
        self.assertEqual(res.status_code, 200)
        other.refresh_from_db()
        self.assertIsNone(other.advanced_filters_open)
        self.assertIsNone(other.show_column_rules)


class DismissedNoticesFieldTests(_Base):
    def test_read_only_on_patch(self):
        resp = self.client.patch(ME, {"dismissed_notices": ["tip_tracks"]}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertFalse(UserNoticeDismissal.objects.exists())

    def test_on_both_identity_endpoints_sorted(self):
        set_upgraded_at(timezone.now() + timedelta(days=1))  # this user is eligible
        UserNoticeDismissal.objects.create(user=self.user, key="tip_tracks")
        UserNoticeDismissal.objects.create(user=self.user, key="tip_entry_requirements")
        for url in (ME, AUTH_USER):
            with self.subTest(url=url):
                self.assertEqual(
                    self.client.get(url).json()["dismissed_notices"],
                    ["tip_entry_requirements", "tip_tracks"],
                )

    def test_another_users_dismissals_do_not_show(self):
        set_upgraded_at(timezone.now() + timedelta(days=1))
        other = User.objects.create_user(username="qd_other2", password="pass")
        UserNoticeDismissal.objects.create(user=other, key="tip_tracks")
        self.assertEqual(self.client.get(ME).json()["dismissed_notices"], [])

    def test_identity_read_costs_one_query_on_a_warm_cache(self):
        set_upgraded_at(timezone.now() + timedelta(days=1))
        get_quiet_defaults_upgraded_at()  # warm
        from accounts.serializers import CurrentUserSerializer

        with self.assertNumQueries(1):
            dismissed_notice_keys(self.user)
        # And the serializer reads it through the same helper, once.
        with self.assertNumQueries(1):
            CurrentUserSerializer(self.user).fields["dismissed_notices"].to_representation(self.user)


class UpgradeEligibilityTests(_Base):
    """Only accounts created before the upgrade marker may see the upgrade note."""

    def _keys_for(self, joined, upgraded_at):
        User.objects.filter(pk=self.user.pk).update(date_joined=joined)
        self.user.refresh_from_db()
        set_upgraded_at(upgraded_at)
        return dismissed_notice_keys(self.user)

    def test_joined_before_the_upgrade_is_eligible(self):
        now = timezone.now()
        self.assertEqual(self._keys_for(now - timedelta(days=30), now), [])

    def test_joined_after_the_upgrade_is_not(self):
        now = timezone.now()
        self.assertEqual(self._keys_for(now + timedelta(seconds=1), now), UPGRADE_KEYS)

    def test_joined_at_the_upgrade_instant_is_not(self):
        now = timezone.now()
        self.assertEqual(self._keys_for(now, now), UPGRADE_KEYS)

    def test_null_marker_makes_nobody_eligible(self):
        # Fail closed: an install whose upgrade time is unknown shows no upgrade note.
        self.assertEqual(self._keys_for(timezone.now() - timedelta(days=3650), None), UPGRADE_KEYS)

    def test_no_site_setting_row_makes_nobody_eligible(self):
        SiteSetting.objects.all().delete()
        cache.clear()
        self.assertEqual(dismissed_notice_keys(self.user), UPGRADE_KEYS)

    def test_ineligible_keys_merge_with_real_dismissals_without_duplicates(self):
        UserNoticeDismissal.objects.create(user=self.user, key="upgrade_line")
        UserNoticeDismissal.objects.create(user=self.user, key="tip_tracks")
        self.assertEqual(
            self._keys_for(timezone.now() + timedelta(seconds=1), timezone.now()),
            ["moved_board_actions", "moved_view", "tip_tracks", "upgrade_line", "upgrade_line_admin"],
        )

    def test_eligible_user_who_dismissed_one_note_keeps_the_other(self):
        UserNoticeDismissal.objects.create(user=self.user, key="upgrade_line")
        now = timezone.now()
        self.assertEqual(self._keys_for(now - timedelta(days=1), now), ["upgrade_line"])

    def test_user_without_date_joined_reports_upgrade_keys_dismissed(self):
        # Absent-input case (#1075): a user object with no join date fails
        # closed, never shown an upgrade note.
        set_upgraded_at(timezone.now() + timedelta(days=1))
        self.assertEqual(dismissed_notice_keys(self.user), [])
        self.user.date_joined = None
        self.assertEqual(dismissed_notice_keys(self.user), UPGRADE_KEYS)

    def test_marker_is_cached_and_a_save_evicts_it(self):
        when = timezone.now()
        set_upgraded_at(when)
        self.assertEqual(get_quiet_defaults_upgraded_at(), when)
        with self.assertNumQueries(0):
            self.assertEqual(get_quiet_defaults_upgraded_at(), when)
        set_upgraded_at(None)
        self.assertIsNone(get_quiet_defaults_upgraded_at())
        with self.assertNumQueries(0):
            self.assertIsNone(get_quiet_defaults_upgraded_at())


class NoticeDismissEndpointTests(_Base):
    def setUp(self):
        super().setUp()
        set_upgraded_at(timezone.now() + timedelta(days=1))  # eligible: no implied keys

    def test_every_known_key_dismisses_with_204(self):
        for key in ALL_KEYS:
            with self.subTest(key=key):
                resp = self.client.post(dismiss_url(key))
                self.assertEqual(resp.status_code, 204, resp.content)
                self.assertEqual(resp.content, b"")
        self.assertEqual(self.client.get(ME).json()["dismissed_notices"], ALL_KEYS)

    def test_idempotent(self):
        first = self.client.post(dismiss_url("tip_tracks"))
        stamped = UserNoticeDismissal.objects.get(user=self.user, key="tip_tracks").dismissed_at
        second = self.client.post(dismiss_url("tip_tracks"))
        self.assertEqual((first.status_code, second.status_code), (204, 204))
        row = UserNoticeDismissal.objects.get(user=self.user, key="tip_tracks")
        self.assertEqual(row.dismissed_at, stamped, "a repeat must not move the original time")

    def test_unknown_key_is_404_and_writes_nothing(self):
        for key in ("tip_unknown", "upgrade-line", "TIP_TRACKS", "x" * 64):
            with self.subTest(key=key):
                resp = self.client.post(dismiss_url(key))
                self.assertEqual(resp.status_code, 404, resp.content)
        self.assertFalse(UserNoticeDismissal.objects.exists())

    def test_only_post_is_allowed(self):
        for method in ("get", "put", "patch", "delete"):
            with self.subTest(method=method):
                self.assertEqual(getattr(self.client, method)(dismiss_url("tip_tracks")).status_code, 405)

    def test_unauthenticated_is_refused(self):
        # Absent-input case (#1075): no caller is refused, never written for nobody.
        resp = APIClient().post(dismiss_url("tip_tracks"))
        self.assertEqual(resp.status_code, 401, resp.content)
        self.assertFalse(UserNoticeDismissal.objects.exists())

    def test_forced_password_change_gate_still_applies(self):
        User.objects.filter(pk=self.user.pk).update(must_change_password=True)
        self.user.refresh_from_db()
        client = APIClient()
        client.force_authenticate(self.user)
        resp = client.post(dismiss_url("tip_tracks"))
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertFalse(UserNoticeDismissal.objects.exists())

    def test_acts_only_on_the_caller(self):
        other = User.objects.create_user(username="qd_other3", password="pass")
        self.client.post(dismiss_url("tip_sub_columns"))
        self.assertFalse(UserNoticeDismissal.objects.filter(user=other).exists())
        self.assertTrue(UserNoticeDismissal.objects.filter(user=self.user, key="tip_sub_columns").exists())

    def test_open_to_every_board_role(self):
        # The endpoint is per-account, not per-board: no role gates it.
        owner = User.objects.create_user(username="qd_owner", password="pass")
        board = Board.objects.create(name="Roles", owner=owner)
        for role in (BoardMembership.Role.VIEWER, BoardMembership.Role.COLLABORATOR):
            with self.subTest(role=role):
                person = User.objects.create_user(username=f"qd_{role}", password="pass")
                BoardMembership.objects.create(board=board, user=person, role=role)
                client = APIClient()
                client.force_authenticate(person)
                resp = client.post(dismiss_url("tip_tracks"))
                self.assertEqual(resp.status_code, 204, resp.content)
                self.assertTrue(UserNoticeDismissal.objects.filter(user=person, key="tip_tracks").exists())

    def test_unique_per_user_and_key(self):
        UserNoticeDismissal.objects.create(user=self.user, key="tip_tracks")
        with self.assertRaises(IntegrityError), transaction.atomic():
            UserNoticeDismissal.objects.create(user=self.user, key="tip_tracks")

    def test_rows_go_with_the_account(self):
        res = self.client.post(dismiss_url("tip_tracks"))
        self.assertEqual(res.status_code, 204)
        self.user.delete()
        self.assertFalse(UserNoticeDismissal.objects.exists())

    @override_settings(DEMO_MODE=True)
    def test_refused_in_the_public_demo(self):
        # The demo visitor is one shared account: one visitor's dismissal would
        # hide the notice for every visitor. Not in DEMO_ALLOWED_WRITES.
        resp = self.client.post(dismiss_url("tip_tracks"))
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertEqual(resp.json().get("code"), "demo_read_only")
        self.assertFalse(UserNoticeDismissal.objects.exists())


class ConcurrentDismissTests(TransactionTestCase):
    """Two tabs dismissing the same notice at once: both 204, one row (#3174).

    PostgreSQL only: the test holds an uncommitted row for (user, key) so both
    requests are proven to wait on the unique index, then rolls it back so the
    two race each other for real. SQLite has no such row-level wait.
    """

    HOLD_TIMEOUT = 10

    def setUp(self):
        if connection.vendor != "postgresql":
            self.skipTest("waiting on a uniqueness conflict needs PostgreSQL")
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="qd_race", password="pass")

    def test_two_concurrent_dismissals_both_succeed_with_one_row(self):
        holding = threading.Event()
        release = threading.Event()
        responses = {}

        def holder():
            try:
                with transaction.atomic():
                    UserNoticeDismissal.objects.create(user_id=self.user.pk, key="tip_tracks")
                    holding.set()
                    release.wait(self.HOLD_TIMEOUT)
                    # Roll back, so the two requests below race for the insert.
                    transaction.set_rollback(True)
            finally:
                connections.close_all()

        def worker(name):
            try:
                client = APIClient()
                client.force_authenticate(self.user)
                responses[name] = client.post(dismiss_url("tip_tracks"))
            finally:
                connections.close_all()

        holder_thread = threading.Thread(target=holder, name="dismissal-holder")
        threads = []
        holder_thread.start()
        try:
            self.assertTrue(holding.wait(self.HOLD_TIMEOUT))
            for name in ("tab-a", "tab-b"):
                thread = threading.Thread(target=worker, args=(name,), name=name)
                thread.start()
                threads.append(thread)
                assert_blocked_on_lock(self, thread, f"{name} did not wait on the uniqueness conflict")
        finally:
            release.set()
            holder_thread.join(self.HOLD_TIMEOUT)
            for thread in threads:
                thread.join(self.HOLD_TIMEOUT)

        self.assertEqual({name: r.status_code for name, r in responses.items()}, {"tab-a": 204, "tab-b": 204})
        self.assertEqual(UserNoticeDismissal.objects.filter(user=self.user, key="tip_tracks").count(), 1)


class UpgradeMarkerDataStepTests(TestCase):
    """The RunPython step of accounts 0043, run against the live models."""

    def setUp(self):
        self.step = importlib.import_module(
            "accounts.migrations.0043_quiet_defaults_prefs"
        ).record_quiet_defaults_upgrade

    def test_stamps_an_existing_row(self):
        SiteSetting.get()
        before = timezone.now()
        self.step(live_apps, None)
        stamped = SiteSetting.objects.get(pk=1).quiet_defaults_upgraded_at
        self.assertIsNotNone(stamped)
        self.assertGreaterEqual(stamped, before)

    def test_keeps_a_marker_that_is_already_set(self):
        earlier = timezone.now() - timedelta(days=90)
        SiteSetting.objects.create(pk=1, quiet_defaults_upgraded_at=earlier)
        self.step(live_apps, None)
        self.assertEqual(SiteSetting.objects.get(pk=1).quiet_defaults_upgraded_at, earlier)

    def test_fresh_install_without_a_row_creates_none(self):
        # A fresh install migrates before first use: nobody there saw the old
        # behavior, so the marker stays absent and nobody is eligible.
        SiteSetting.objects.all().delete()
        self.step(live_apps, None)
        self.assertFalse(SiteSetting.objects.exists())

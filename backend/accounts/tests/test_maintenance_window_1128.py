"""A maintenance window scheduled in advance (#1128).

Activation is derived: nothing runs at the start time, the state is worked out from
the stored dates and the clock on every read. These tests move the clock, never the
row, so they fail if activation ever depends on a write or on a cache entry expiring.
"""
from datetime import datetime, timedelta, timezone as dt_timezone
from io import StringIO
from unittest import mock

from django.core.cache import cache
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from accounts.models import (
    DEFAULT_MAINTENANCE_MESSAGE,
    MAINTENANCE_CACHE_KEY,
    MAINTENANCE_FACTS_CACHE_KEY,
    AdminActionLog,
    SiteSetting,
    User,
    get_maintenance_state,
    invalidate_maintenance_mode_cache,
    maintenance_active,
    maintenance_window_errors,
)
from accounts.tests.test_admin_group_sitesetting_concurrent_edits import _PLAIN_STATIC, page_data
from boards.models import Board

PASSWORD = "window-pass-123!"
SETTINGS_URL = "/api/v1/admin/settings/"
SITE_CONFIG_URL = "/api/v1/auth/site-config/"
BOARDS_URL = "/api/v1/boards/"

NOW = datetime(2031, 3, 4, 12, 0, tzinfo=dt_timezone.utc)
START = NOW + timedelta(hours=2)
END = START + timedelta(hours=2)
SECOND = timedelta(seconds=1)
Action = AdminActionLog.Action


def at(moment):
    """Freeze the clock the maintenance code reads."""
    return mock.patch("django.utils.timezone.now", return_value=moment)


def iso(moment):
    return moment.isoformat().replace("+00:00", "Z")


class PureFunctionTests(SimpleTestCase):
    def test_active_is_the_flag_or_a_start_that_has_passed(self):
        cases = [
            (False, None, False),
            (True, None, True),
            (False, NOW + SECOND, False),
            (False, NOW, True),
            (False, NOW - SECOND, True),
            (True, NOW + SECOND, True),
        ]
        for mode, start, expected in cases:
            with self.subTest(mode=mode, start=start):
                self.assertIs(maintenance_active(mode, start, NOW), expected)

    def test_window_rules(self):
        def errors(start, end, previous=None):
            return list(maintenance_window_errors(start, end, previous_start=previous, now=NOW))

        self.assertEqual(errors(None, None), [])
        self.assertEqual(errors(START, None), [])
        self.assertEqual(errors(START, END), [])
        self.assertEqual(errors(NOW, None), ["maintenance_scheduled_start_at"])
        self.assertEqual(errors(None, END), ["maintenance_expected_end_at"])
        self.assertEqual(errors(START, START), ["maintenance_expected_end_at"])
        far = NOW + timedelta(days=367)
        self.assertEqual(errors(far, None), ["maintenance_scheduled_start_at"])
        self.assertEqual(errors(START, far), ["maintenance_expected_end_at"])
        self.assertEqual(errors(NOW + timedelta(days=366), None), [])
        # A start that is not new may have passed.
        self.assertEqual(errors(NOW - SECOND, END, previous=NOW - SECOND), [])


class WindowBaseTest(TestCase):
    def setUp(self):
        invalidate_maintenance_mode_cache()
        self.addCleanup(invalidate_maintenance_mode_cache)
        self.member = User.objects.create_user(username="member-1128", password=PASSWORD)
        self.admin = User.objects.create_superuser(
            username="admin-1128", email="admin-1128@example.com", password=PASSWORD
        )
        self.admin.is_site_admin = True
        self.admin.save(update_fields=["is_site_admin"])
        self.member_client = APIClient()
        self.member_client.force_authenticate(self.member)
        self.admin_client = APIClient()
        self.admin_client.force_authenticate(self.admin)

    def schedule(self, start=START, end=END, mode=False, message=""):
        setting = SiteSetting.get()
        setting.maintenance_mode = mode
        setting.maintenance_message = message
        setting.maintenance_scheduled_start_at = start
        setting.maintenance_expected_end_at = end
        setting.save()
        return setting

    def patch_settings(self, body, moment=NOW):
        with at(moment):
            return self.admin_client.patch(SETTINGS_URL, body, format="json")

    def member_write_status(self, moment):
        with at(moment):
            return self.member_client.post(BOARDS_URL, {"name": "B"}, format="json").status_code

    def assert_cleared(self):
        setting = SiteSetting.get()
        self.assertFalse(setting.maintenance_mode)
        self.assertIsNone(setting.maintenance_scheduled_start_at)
        self.assertIsNone(setting.maintenance_expected_end_at)

    def actions(self):
        return list(AdminActionLog.objects.order_by("id").values_list("action", flat=True))


class ActivationTests(WindowBaseTest):
    def test_starts_on_time_with_a_warm_cache(self):
        """The cache holds the facts, so its TTL never delays the start."""
        self.schedule(message="Upgrading.")
        with at(START - SECOND):
            self.assertEqual(get_maintenance_state(), (False, "Upgrading."))  # warms the cache
        with mock.patch(
            "accounts.models.SiteSetting.get", side_effect=AssertionError("must stay warm")
        ):
            with at(START - SECOND):
                self.assertFalse(get_maintenance_state()[0])
            with at(START + SECOND):
                self.assertEqual(get_maintenance_state(), (True, "Upgrading."))

    def test_member_writes_stop_at_the_start(self):
        self.schedule()
        self.assertNotEqual(self.member_write_status(START - SECOND), 503)
        before = Board.objects.count()
        self.assertEqual(self.member_write_status(START + SECOND), 503)
        self.assertEqual(Board.objects.count(), before)

    def test_admins_keep_writing_and_reads_keep_working(self):
        self.schedule()
        self.assertEqual(self.patch_settings({"uploads_enabled": True}, START + SECOND).status_code, 200)
        with at(START + SECOND):
            self.assertEqual(self.member_client.get(BOARDS_URL).status_code, 200)

    def test_a_past_expected_end_never_lifts_the_block(self):
        self.schedule()
        self.assertEqual(self.member_write_status(END + timedelta(days=3)), 503)
        self.schedule(mode=True, start=None, end=None)
        self.assertEqual(self.member_write_status(END + timedelta(days=3)), 503)

    def test_old_cache_key_is_never_written_and_is_evicted(self):
        """1.2 pods unpack a 2-tuple from it during a rolling upgrade."""
        self.schedule()
        cache.delete(MAINTENANCE_CACHE_KEY)
        with at(START + SECOND):
            get_maintenance_state()
        self.assertIsNone(cache.get(MAINTENANCE_CACHE_KEY))
        self.assertEqual(len(cache.get(MAINTENANCE_FACTS_CACHE_KEY)), 4)

        # What an old pod left there must not be read here, and a save drops it.
        cache.set(MAINTENANCE_CACHE_KEY, (False, "old pod"), 60)
        with at(START + SECOND):
            self.assertTrue(get_maintenance_state()[0])
        SiteSetting.get().save()
        self.assertIsNone(cache.get(MAINTENANCE_CACHE_KEY))
        self.assertIsNone(cache.get(MAINTENANCE_FACTS_CACHE_KEY))


class PublicSurfaceTests(WindowBaseTest):
    def site_config(self, moment):
        with at(moment):
            return APIClient().get(SITE_CONFIG_URL).json()

    def test_null_without_a_window(self):
        self.assertIsNone(self.site_config(NOW)["maintenance_window"])

    def test_upcoming_window_is_announced_without_the_notice(self):
        self.schedule(message="Not public yet.")
        body = self.site_config(NOW)
        self.assertEqual(
            body["maintenance_window"], {"starts_at": iso(START), "expected_end_at": iso(END)}
        )
        self.assertFalse(body["maintenance_mode"])
        self.assertEqual(body["maintenance_message"], "")

    def test_active_window_reports_maintenance_on(self):
        self.schedule(end=None)
        body = self.site_config(START + SECOND)
        self.assertEqual(
            body["maintenance_window"], {"starts_at": iso(START), "expected_end_at": None}
        )
        self.assertTrue(body["maintenance_mode"])
        self.assertEqual(body["maintenance_message"], DEFAULT_MAINTENANCE_MESSAGE)

    def test_auth_user_follows_the_state_but_gains_no_field(self):
        self.schedule()
        with at(START + SECOND):
            body = self.member_client.get("/api/v1/auth/user/").json()
        self.assertTrue(body["maintenance_mode"])
        self.assertNotIn("maintenance_window", body)


class AdminApiTests(WindowBaseTest):
    def test_schedule_and_read_back(self):
        r = self.patch_settings({
            "maintenance_scheduled_start_at": iso(START), "maintenance_expected_end_at": iso(END),
        })
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["maintenance_scheduled_start_at"], iso(START))
        self.assertEqual(r.json()["maintenance_expected_end_at"], iso(END))
        self.assertFalse(r.json()["maintenance_mode"])
        self.assertEqual(SiteSetting.get().maintenance_scheduled_start_at, START)

    def test_non_admin_cannot_schedule(self):
        r = self.member_client.patch(
            SETTINGS_URL, {"maintenance_scheduled_start_at": iso(START)}, format="json"
        )
        self.assertEqual(r.status_code, 403)
        self.assert_cleared()

    def test_maintenance_mode_reads_the_effective_state(self):
        self.schedule()
        for moment, expected in ((START - SECOND, False), (START + SECOND, True)):
            with at(moment):
                self.assertIs(self.admin_client.get(SETTINGS_URL).json()["maintenance_mode"], expected)
        self.assertFalse(SiteSetting.get().maintenance_mode)  # the stored flag is untouched

    def test_invalid_windows_are_refused_and_store_nothing(self):
        cases = {
            "start now": ({"maintenance_scheduled_start_at": iso(NOW)}, "maintenance_scheduled_start_at"),
            "end without start": ({"maintenance_expected_end_at": iso(END)}, "maintenance_expected_end_at"),
            "end before start": (
                {"maintenance_scheduled_start_at": iso(START), "maintenance_expected_end_at": iso(NOW)},
                "maintenance_expected_end_at",
            ),
            "start years away": (
                {"maintenance_scheduled_start_at": iso(NOW + timedelta(days=4000))},
                "maintenance_scheduled_start_at",
            ),
            "end years away": (
                {"maintenance_scheduled_start_at": iso(START), "maintenance_expected_end_at": iso(NOW + timedelta(days=4000))},
                "maintenance_expected_end_at",
            ),
            "off with dates": (
                {"maintenance_mode": False, "maintenance_scheduled_start_at": iso(START)},
                "maintenance_mode",
            ),
        }
        for name, (body, field) in cases.items():
            with self.subTest(name):
                r = self.patch_settings(body)
                self.assertEqual(r.status_code, 400)
                self.assertIn(field, r.json())
                self.assert_cleared()
        self.assertEqual(self.actions(), [])

    def test_a_naive_datetime_is_read_as_utc(self):
        naive = (START).replace(tzinfo=None).isoformat()
        r = self.patch_settings({"maintenance_scheduled_start_at": naive})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(SiteSetting.get().maintenance_scheduled_start_at, START)

    def test_new_start_is_checked_against_the_stored_end(self):
        self.schedule()
        r = self.patch_settings({"maintenance_scheduled_start_at": iso(END + SECOND)})
        self.assertEqual(r.status_code, 400)

    def test_expected_end_can_move_while_the_window_is_active(self):
        self.schedule()
        later = END + timedelta(hours=1)
        r = self.patch_settings({
            "maintenance_scheduled_start_at": iso(START), "maintenance_expected_end_at": iso(later),
        }, START + SECOND)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(SiteSetting.get().maintenance_expected_end_at, later)
        self.assertTrue(r.json()["maintenance_mode"])

    def test_window_is_judged_again_on_the_locked_row(self):
        """A cancel that lands between validation and the lock leaves no orphan end."""
        self.schedule()
        stale = SiteSetting.get()
        SiteSetting.objects.filter(pk=1).update(
            maintenance_scheduled_start_at=None, maintenance_expected_end_at=None
        )
        with mock.patch("accounts.admin_views.SiteSetting.get", return_value=stale):
            r = self.patch_settings({"maintenance_expected_end_at": iso(END + SECOND)})
        self.assertEqual(r.status_code, 400)
        self.assertIn("maintenance_expected_end_at", r.json())
        self.assert_cleared()

    def test_an_inconsistent_stored_window_does_not_block_other_settings(self):
        self.schedule(start=None, end=END)
        self.assertEqual(self.patch_settings({"uploads_enabled": False}).status_code, 200)

    def test_clearing_the_start_drops_the_estimate_too(self):
        self.schedule()
        r = self.patch_settings({"maintenance_scheduled_start_at": None})
        self.assertEqual(r.status_code, 200, r.content)
        self.assert_cleared()

    def test_off_cancels_a_future_or_active_window(self):
        for moment in (NOW, START + SECOND):
            for mode in (False, True):
                with self.subTest(moment=moment, mode=mode):
                    self.schedule(mode=mode)
                    r = self.patch_settings({"maintenance_mode": False}, moment)
                    self.assertEqual(r.status_code, 200, r.content)
                    self.assertFalse(r.json()["maintenance_mode"])
                    self.assert_cleared()
                    self.assertNotEqual(self.member_write_status(START + SECOND), 503)


class CommandTests(WindowBaseTest):
    def run_command(self, *args, moment=NOW):
        out = StringIO()
        with at(moment):
            call_command("maintenance_mode", *args, stdout=out)
        return out.getvalue()

    def test_status_prints_the_window_and_changes_nothing(self):
        self.schedule()
        output = self.run_command()
        self.assertIn("is OFF", output)
        self.assertIn(f"starts {START.isoformat()}", output)
        self.assertIn(END.isoformat(), output)
        self.assertIn("is ON", self.run_command(moment=START + SECOND))
        self.assertEqual(SiteSetting.get().maintenance_scheduled_start_at, START)
        self.assertEqual(self.actions(), [])

    def test_off_cancels_an_active_window(self):
        self.schedule()
        output = self.run_command("--off", moment=START + SECOND)
        self.assertIn("is OFF", output)
        self.assertNotIn("Scheduled window", output)
        self.assert_cleared()
        self.assertEqual(
            self.actions(), [Action.MAINTENANCE_MODE_DISABLED, Action.MAINTENANCE_WINDOW_CANCELED]
        )
        self.assertEqual(set(AdminActionLog.objects.values_list("source", flat=True)), {"cli"})


@_PLAIN_STATIC
class DjangoAdminTests(WindowBaseTest):
    def setUp(self):
        super().setUp()
        SiteSetting.get()
        self.url = reverse("admin:accounts_sitesetting_change", args=[1])

    def submit(self, moment=NOW, start="keep", end="keep", **overrides):
        """Post the rendered form, as a browser does, with the named changes."""
        with at(moment):
            # Signed in on the frozen clock too, or the session has already expired.
            self.client.force_login(self.admin)
            data = page_data(self.client.get(self.url), **overrides)
            setting = SiteSetting.get()
            for field, value in (
                ("maintenance_scheduled_start_at", start), ("maintenance_expected_end_at", end)
            ):
                value = getattr(setting, field) if value == "keep" else value
                data[f"{field}_0"] = value.strftime("%Y-%m-%d") if value else ""
                data[f"{field}_1"] = value.strftime("%H:%M:%S") if value else ""
            return self.client.post(self.url, data)

    def test_schedule(self):
        self.assertEqual(self.submit(start=START, end=END).status_code, 302)
        self.assertEqual(SiteSetting.get().maintenance_scheduled_start_at, START)
        log = AdminActionLog.objects.get()
        self.assertEqual(log.action, Action.MAINTENANCE_WINDOW_SCHEDULED)
        self.assertEqual(log.source, "django_admin")

    def test_bad_dates_are_form_errors(self):
        for kwargs in (
            {"start": NOW}, {"end": END}, {"start": START, "end": START},
            {"start": NOW + timedelta(days=4000)},
            {"start": START, "end": NOW + timedelta(days=4000)},
        ):
            with self.subTest(kwargs):
                self.assertEqual(self.submit(**kwargs).status_code, 200)
                self.assert_cleared()

    def test_unticking_cancels_the_window(self):
        self.schedule(mode=True)
        self.assertEqual(self.submit(maintenance_mode=False).status_code, 302)
        self.assert_cleared()

    def test_unticking_while_setting_dates_is_refused(self):
        self.schedule(mode=True, start=None, end=None)
        self.assertEqual(self.submit(maintenance_mode=False, start=START).status_code, 200)
        self.assertTrue(SiteSetting.get().maintenance_mode)

    def test_clearing_the_start_ends_an_active_window(self):
        self.schedule()
        self.assertEqual(self.submit(START + SECOND, start=None).status_code, 302)
        self.assert_cleared()
        self.assertEqual(
            self.actions(), [Action.MAINTENANCE_MODE_DISABLED, Action.MAINTENANCE_WINDOW_CANCELED]
        )

    def test_an_unrelated_save_during_a_window_keeps_it(self):
        self.schedule()
        r = self.submit(START + SECOND, maintenance_message="Nearly done.")
        self.assertEqual(r.status_code, 302)
        self.assertEqual(SiteSetting.get().maintenance_scheduled_start_at, START)
        self.assertEqual(self.actions(), [Action.MAINTENANCE_MESSAGE_CHANGED])


class AuditTests(WindowBaseTest):
    def test_schedule_change_and_cancel_are_recorded_with_dates(self):
        window = {"scheduled_start_at": START.isoformat(), "expected_end_at": END.isoformat()}
        self.patch_settings({
            "maintenance_scheduled_start_at": iso(START), "maintenance_expected_end_at": iso(END),
        })
        self.patch_settings({"maintenance_expected_end_at": None})
        self.patch_settings({"maintenance_mode": False})
        rows = list(AdminActionLog.objects.order_by("id"))
        open_ended = {**window, "expected_end_at": None}
        self.assertEqual(
            [(r.action, r.metadata) for r in rows],
            [
                (Action.MAINTENANCE_WINDOW_SCHEDULED, window),
                (Action.MAINTENANCE_WINDOW_CHANGED, {"from": window, "to": open_ended}),
                (Action.MAINTENANCE_WINDOW_CANCELED, open_ended),
            ],
        )
        self.assertEqual({r.source for r in rows}, {"admin_api"})
        self.assertEqual({r.actor_id for r in rows}, {self.admin.pk})

    def test_ending_a_window_records_when_it_began(self):
        """The stored flag is False on both sides; only the effective state changed."""
        self.schedule(message="Upgrading.")
        self.assertEqual(self.member_write_status(START + SECOND), 503)
        self.assertEqual(self.actions(), [])  # nobody acted at the start
        self.patch_settings({"maintenance_mode": False}, START + timedelta(hours=1))
        disabled = AdminActionLog.objects.get(action=Action.MAINTENANCE_MODE_DISABLED)
        self.assertEqual(
            disabled.metadata,
            {"message": "Upgrading.", "scheduled_start_at": START.isoformat()},
        )

    def test_postponing_an_active_window_records_the_end_of_the_freeze(self):
        self.schedule()
        self.patch_settings(
            {"maintenance_scheduled_start_at": iso(END - SECOND)}, START + SECOND
        )
        self.assertEqual(
            self.actions(), [Action.MAINTENANCE_MODE_DISABLED, Action.MAINTENANCE_WINDOW_CHANGED]
        )

    def test_resubmitting_the_same_window_records_nothing(self):
        self.schedule()
        res = self.patch_settings({"maintenance_scheduled_start_at": iso(START)})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.actions(), [])

    def test_off_with_nothing_to_turn_off_records_nothing(self):
        res = self.patch_settings({"maintenance_mode": False})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.actions(), [])

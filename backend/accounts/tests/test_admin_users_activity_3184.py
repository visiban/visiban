"""Usage visibility on GET /api/v1/admin/users/ (#3184).

``last_login`` per row, the ``ordering`` param, the ``activity`` buckets and
the ``inactive`` status. ``inactive`` also excludes accounts with recent
personal-access-token use: ``last_login`` changes only at a browser sign-in,
so a CLI or service account that works daily through a token would otherwise
read as dormant, and the obvious next click (bulk deactivate) deletes its
tokens.
"""
from datetime import timedelta

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient
from unittest import mock

from accounts.models import PersonalAccessToken, User

URL = "/api/v1/admin/users/"
NOW = timezone.now().replace(microsecond=0)


def _user(username, *, last_login=None, active=True, site_admin=False):
    u = User.objects.create_user(username=username, email=f"{username}@example.com", password="pw-12345678!")
    User.objects.filter(pk=u.pk).update(is_active=active, is_site_admin=site_admin, last_login=last_login)
    return u


def _days_ago(days):
    return NOW - timedelta(days=days)


class AdminUsersActivityTests(TestCase):
    def setUp(self):
        # admin: signed in 1 day ago. recent: 3 days. month: 20 days.
        # quarter: 60 days. old: 200 days. never: never signed in.
        # gone: deactivated, 400 days. tokenuser: 300 days, token used yesterday.
        self.admin = _user("admin", last_login=_days_ago(1), site_admin=True)
        _user("recent", last_login=_days_ago(3))
        _user("month", last_login=_days_ago(20))
        _user("quarter", last_login=_days_ago(60))
        _user("old", last_login=_days_ago(200))
        _user("never")
        _user("gone", last_login=_days_ago(400), active=False)
        tokenuser = _user("tokenuser", last_login=_days_ago(300))
        PersonalAccessToken.objects.create(
            user=tokenuser, name="ci", prefix="vbn_abcd", token_hash="h" * 64,
            scopes=["read"], last_used_at=_days_ago(1),
        )
        self.client = APIClient()
        self.client.force_authenticate(User.objects.get(pk=self.admin.pk))
        patcher = mock.patch("accounts.admin_views.timezone.now", return_value=NOW)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _names(self, r):
        return [u["username"] for u in r.json()["results"]]

    # --- last_login -------------------------------------------------------

    def test_last_login_is_on_every_row(self):
        rows = {u["username"]: u for u in self.client.get(URL).json()["results"]}
        self.assertIsNone(rows["never"]["last_login"])
        self.assertIsNotNone(rows["recent"]["last_login"])

    def test_last_login_is_read_only_on_patch(self):
        target = User.objects.get(username="never")
        r = self.client.patch(f"{URL}{target.pk}/", {"last_login": NOW.isoformat()}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        target.refresh_from_db()
        self.assertIsNone(target.last_login)

    # --- ordering ---------------------------------------------------------

    def test_default_ordering_is_username(self):
        self.assertEqual(
            self._names(self.client.get(URL)),
            ["admin", "gone", "month", "never", "old", "quarter", "recent", "tokenuser"],
        )

    def test_newest_first_puts_never_signed_in_last(self):
        self.assertEqual(
            self._names(self.client.get(URL, {"ordering": "-last_login"})),
            ["admin", "recent", "month", "quarter", "old", "tokenuser", "gone", "never"],
        )

    def test_oldest_first_puts_never_signed_in_first(self):
        self.assertEqual(
            self._names(self.client.get(URL, {"ordering": "last_login"})),
            ["never", "gone", "tokenuser", "old", "quarter", "month", "recent", "admin"],
        )

    def test_ties_sort_by_username(self):
        _user("aaa-never")
        names = self._names(self.client.get(URL, {"ordering": "last_login"}))
        self.assertEqual(names[:2], ["aaa-never", "never"])

    def test_ordering_combines_with_status_and_paging(self):
        r = self.client.get(URL, {"ordering": "last_login", "status": "active", "page_size": 2, "offset": 1})
        self.assertEqual(self._names(r), ["tokenuser", "old"])

    def test_unknown_ordering_is_400_with_coded_body(self):
        for value in ("bogus", "-username", "password", "Last_login"):
            with self.subTest(value=value):
                r = self.client.get(URL, {"ordering": value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(r.json()["code"], "invalid_query_param")

    def test_blank_ordering_is_the_default(self):
        self.assertEqual(self._names(self.client.get(URL, {"ordering": "  "}))[0], "admin")

    # --- activity buckets -------------------------------------------------

    def test_activity_counts_active_accounts_by_last_sign_in(self):
        self.assertEqual(
            self.client.get(URL).json()["activity"],
            {"active_7d": 2, "active_30d": 3, "active_90d": 4, "never_signed_in": 1},
        )

    def test_activity_follows_search_and_ignores_status(self):
        r = self.client.get(URL, {"search": "re", "status": "deactivated"})
        # "re" matches recent only.
        self.assertEqual(
            r.json()["activity"],
            {"active_7d": 1, "active_30d": 1, "active_90d": 1, "never_signed_in": 0},
        )

    def test_window_boundaries(self):
        User.objects.filter(username="month").update(last_login=_days_ago(30))
        User.objects.filter(username="quarter").update(last_login=_days_ago(90) - timedelta(seconds=1))
        activity = self.client.get(URL).json()["activity"]
        self.assertEqual(activity["active_30d"], 3)  # exactly 30 days counts
        self.assertEqual(activity["active_90d"], 3)  # one second past 90 does not

    # --- inactive status --------------------------------------------------

    def test_inactive_lists_dormant_active_accounts(self):
        r = self.client.get(URL, {"status": "inactive"})
        self.assertEqual(self._names(r), ["never", "old"])

    def test_recent_token_use_keeps_an_account_out_of_inactive(self):
        self.assertNotIn("tokenuser", self._names(self.client.get(URL, {"status": "inactive"})))

    def test_old_token_use_does_not(self):
        PersonalAccessToken.objects.filter(user__username="tokenuser").update(last_used_at=_days_ago(91))
        self.assertIn("tokenuser", self._names(self.client.get(URL, {"status": "inactive"})))

    def test_unused_token_does_not(self):
        PersonalAccessToken.objects.filter(user__username="tokenuser").update(last_used_at=None)
        self.assertIn("tokenuser", self._names(self.client.get(URL, {"status": "inactive"})))

    def test_deactivated_accounts_are_never_inactive(self):
        self.assertNotIn("gone", self._names(self.client.get(URL, {"status": "inactive"})))

    def test_sign_in_exactly_90_days_ago_is_not_inactive(self):
        User.objects.filter(username="old").update(last_login=_days_ago(90))
        self.assertEqual(self._names(self.client.get(URL, {"status": "inactive"})), ["never"])

    def test_inactive_count_matches_its_rows(self):
        body = self.client.get(URL).json()
        r = self.client.get(URL, {"status": "inactive"})
        self.assertEqual(body["counts"]["inactive"], r.json()["count"])
        self.assertEqual(body["counts"]["inactive"], 2)

    def test_counts_and_activity_are_one_aggregate_query(self):
        with CaptureQueriesContext(connection) as plain:
            self.client.get(URL)
        with CaptureQueriesContext(connection) as sorted_inactive:
            self.client.get(URL, {"status": "inactive", "ordering": "last_login"})
        self.assertEqual(len(plain.captured_queries), len(sorted_inactive.captured_queries))
        aggregates = [q["sql"] for q in plain.captured_queries if q["sql"].count("COUNT(") >= 9]
        self.assertEqual(len(aggregates), 1, aggregates)

    def test_non_admin_is_refused(self):
        self.client.force_authenticate(User.objects.get(username="recent"))
        for params in ({"ordering": "last_login"}, {"status": "inactive"}):
            with self.subTest(params=params):
                self.assertEqual(self.client.get(URL, params).status_code, status.HTTP_403_FORBIDDEN)

    def test_last_login_absent_from_the_self_profile(self):
        """last_login stays an admin-only field (threat model, #3184)."""
        self.client.force_authenticate(User.objects.get(username="recent"))
        r = self.client.get("/api/v1/auth/me/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertNotIn("last_login", r.json())

"""#3317: the one-time "Marks on compact cards" note (``tip_compact_marks``).

The note explains the marks a Compact card draws, so it is for everyone who meets Compact cards, new accounts
included: unlike the upgrade and "Moved here" notes it is never implied dismissed for an account that joined after
the 1.3 upgrade marker. Dismissing it is the existing notice endpoint (204, idempotent, one row per user and key).
"""

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import SiteSetting, UserNoticeDismissal, dismissed_notice_keys

User = get_user_model()
KEY = "tip_compact_marks"
ME = "/api/v1/auth/me/"


class CompactMarksNoticeTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="marks_user", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _set_marker(self, value):
        setting = SiteSetting.get()
        setting.quiet_defaults_upgraded_at = value
        setting.save()

    def test_key_is_a_known_value_and_not_an_upgrade_key(self):
        self.assertIn(KEY, UserNoticeDismissal.Key.values)
        self.assertNotIn(KEY, [str(k) for k in UserNoticeDismissal.UPGRADE_KEYS])

    def test_new_account_is_not_implied_dismissed(self):
        # Joined after the upgrade marker: every upgrade key is implied, this one is not.
        self._set_marker(timezone.now() - timedelta(days=1))
        self.assertNotIn(KEY, dismissed_notice_keys(self.user))
        # Unknown marker (fails closed for upgrade notes) still leaves this note to show.
        self._set_marker(None)
        self.assertNotIn(KEY, dismissed_notice_keys(self.user))

    def test_dismiss_is_204_idempotent_and_listed_on_me(self):
        self._set_marker(timezone.now() + timedelta(days=1))
        url = f"/api/v1/auth/me/notices/{KEY}/dismiss/"
        self.assertEqual(self.client.post(url).status_code, 204)
        self.assertEqual(self.client.post(url).status_code, 204)
        self.assertEqual(UserNoticeDismissal.objects.filter(user=self.user, key=KEY).count(), 1)
        self.assertEqual(self.client.get(ME).json()["dismissed_notices"], [KEY])

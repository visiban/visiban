"""#3494: the first-use tips for dimensions and child cards are dismissible notices."""
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User, dismissed_notice_keys

KEYS = ("tip_dimensions", "tip_child_cards_use")


class DimensionChildTipNoticeKeyTests(TestCase):
    def test_new_account_is_not_implied_dismissed_and_can_dismiss(self):
        user = User.objects.create_user(username="tips3494", password="pw-tips-3494")
        client = APIClient()
        client.force_authenticate(user)
        for key in KEYS:
            with self.subTest(key=key):
                self.assertNotIn(key, dismissed_notice_keys(user))
                resp = client.post(f"/api/v1/auth/me/notices/{key}/dismiss/")
                self.assertEqual(resp.status_code, 204)
                self.assertIn(key, dismissed_notice_keys(user))

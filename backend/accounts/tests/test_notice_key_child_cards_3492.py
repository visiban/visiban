"""#3492: the one-time child cards line under a card's checklist (``tip_child_cards``).

It is for new accounts too, so unlike the upgrade notes it is never implied as dismissed.
"""

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import UserNoticeDismissal

KEY = "tip_child_cards"
ME = "/api/v1/auth/me/"


class ChildCardsNoticeKeyTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("newcomer", password="x-pass-3492!")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_new_account_has_not_dismissed_it(self):
        response = self.client.get(ME)
        self.assertNotIn(KEY, response.data["dismissed_notices"])
        self.assertNotIn(KEY, [str(k) for k in UserNoticeDismissal.UPGRADE_KEYS])

    def test_dismiss_stores_and_reports_it(self):
        response = self.client.post(f"/api/v1/auth/me/notices/{KEY}/dismiss/")
        self.assertEqual(response.status_code, 204)
        self.assertIn(KEY, self.client.get(ME).data["dismissed_notices"])

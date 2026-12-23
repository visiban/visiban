"""A cross-origin client can read the headers it needs (#3444)."""
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from boards.tests.conftest import _make_board, _make_user

ORIGIN = "https://app.example.com"


@override_settings(CORS_ALLOWED_ORIGINS=[ORIGIN])
class CorsExposeHeadersTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_board_export_download_exposes_its_headers(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/", HTTP_ORIGIN=ORIGIN)
        self.assertEqual(resp.status_code, 200)
        self.assertIn("filename=", resp["Content-Disposition"])
        self.assertEqual(resp["Access-Control-Allow-Origin"], ORIGIN)
        exposed = {h.strip() for h in resp["Access-Control-Expose-Headers"].split(",")}
        self.assertLessEqual(
            {"Content-Disposition", "Retry-After", "X-Total-Count", "X-Truncated"}, exposed
        )

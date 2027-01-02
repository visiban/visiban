"""The API answers in JSON only, whatever the client asks for."""
from django.conf import settings
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board
from groups.models import Group

BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
BOARD_NAME = "Quartz roadmap q7x"
GROUP_NAME = "Quartz division q7x"
URLS = ("/api/v1/boards/", "/api/v1/groups/")


# The test tree has no collectstatic manifest; an HTML page would need one.
@override_settings(STORAGES={
    **settings.STORAGES,
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
})
class ApiJsonOnlyTests(TestCase):
    def setUp(self):
        owner = User.objects.create_user(username="json_owner", password="pass")
        Board.objects.create(name=BOARD_NAME, owner=owner)
        Group.objects.create(name=GROUP_NAME, owner=owner)
        outsider = User.objects.create_user(username="json_outsider", password="pass")
        self.client = APIClient()
        self.client.force_login(outsider)

    def test_browser_accept_is_answered_as_json(self):
        for url in URLS:
            with self.subTest(url=url):
                r = self.client.get(url, HTTP_ACCEPT=BROWSER_ACCEPT)
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r["Content-Type"], "application/json")
                self.assertNotContains(r, BOARD_NAME)
                self.assertNotContains(r, GROUP_NAME)

    def test_html_only_requests_get_no_html_page(self):
        for url in URLS:
            for query, accept, code in (("", "text/html", 406), ("?format=api", "*/*", 404)):
                with self.subTest(url=url, query=query):
                    r = self.client.get(url + query, HTTP_ACCEPT=accept)
                    self.assertEqual(r.status_code, code)
                    self.assertEqual(r["Content-Type"], "application/json")
                    self.assertNotIn(BOARD_NAME, r.content.decode())
                    self.assertNotIn(GROUP_NAME, r.content.decode())

"""The ``attachment_upload`` throttle: uploads per user, on top of the ``user`` scope (#2007)."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from unittest import mock

from django.conf import settings
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework.throttling import UserRateThrottle

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardAttachment, Column, Swimlane
from boards.views.cards import AttachmentUploadThrottle

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 92
VARIABLE = "ATTACHMENT_THROTTLE_UPLOAD_RATE"


class AttachmentUploadThrottleTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        media = tempfile.mkdtemp(prefix="visiban-upload-rate-")
        self.addCleanup(shutil.rmtree, media, True)
        override = override_settings(MEDIA_ROOT=media)
        override.enable()
        self.addCleanup(override.disable)
        self.user = User.objects.create_user(username="uploader", password="pass")
        self.board = Board.objects.create(name="B", owner=self.user)
        column = Column.objects.create(board=self.board, name="A", position=0)
        swimlane = Swimlane.objects.create(board=self.board, name="G", position=0)
        self.urls = []
        for position in range(2):
            card = Card.objects.create(
                board=self.board, column=column, swimlane=swimlane, title="C", created_by=self.user, position=position,
            )
            self.urls.append(f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/attachments/")
        self.client = self.client_for(self.user)

    def client_for(self, user):
        BoardMembership.objects.get_or_create(
            board=self.board, user=user, defaults={"role": BoardMembership.Role.ADMIN}
        )
        client = APIClient()
        client.force_authenticate(user)
        return client

    def upload(self, url=None, client=None):
        file = SimpleUploadedFile("a.png", PNG, content_type="image/png")
        return (client or self.client).post(url or self.urls[0], {"file": file}, format="multipart")

    def test_scope_is_configured(self):
        self.assertEqual(AttachmentUploadThrottle.scope, "attachment_upload")
        self.assertIn("attachment_upload", settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"])

    def test_uploads_are_throttled_per_user_and_listing_is_not(self):
        with mock.patch.object(AttachmentUploadThrottle, "get_rate", return_value="2/hour"):
            self.assertEqual(self.upload().status_code, 201)
            self.assertEqual(self.upload().status_code, 201)
            refused = self.upload(self.urls[1])  # another card, the same user
            self.assertEqual(refused.status_code, 429)
            self.assertGreater(int(refused["Retry-After"]), 0)
            for _ in range(3):
                self.assertEqual(self.client.get(self.urls[0]).status_code, 200)
            self.assertEqual(CardAttachment.objects.count(), 2)
            other = self.client_for(User.objects.create_user(username="other", password="pass"))
            self.assertEqual(self.upload(client=other).status_code, 201)

    def test_the_user_scope_still_counts_uploads(self):
        with mock.patch.object(
            UserRateThrottle, "get_rate", autospec=True,
            side_effect=lambda throttle: "1/hour" if throttle.scope == "user" else "100/hour",
        ):
            self.assertEqual(self.upload().status_code, 201)
            self.assertEqual(self.upload().status_code, 429)


class AttachmentUploadRateSettingTests(SimpleTestCase):
    """The variable is read at startup, so each case loads settings in its own process."""

    def load(self, **env):
        code = (
            "import json; from visiban import settings; "
            "print(json.dumps(settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']['attachment_upload']))"
        )
        base = {key: value for key, value in os.environ.items() if key != VARIABLE}
        return subprocess.run(
            [sys.executable, "-c", code], cwd=settings.BASE_DIR, env={**base, **env},
            capture_output=True, text=True, timeout=60,
        )

    def rate(self, **env):
        result = self.load(**env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout.splitlines()[-1])

    def test_the_variable_sets_the_rate_and_empty_keeps_the_default(self):
        production = {
            "DEBUG": "False", "DJANGO_SECRET_KEY": "x1y2z3w4" * 8, "ALLOWED_HOSTS": "visiban.example.com",
            "CORS_ALLOWED_ORIGINS": "https://visiban.example.com", "FRONTEND_URL": "https://visiban.example.com",
        }
        self.assertEqual(self.rate(**production), "120/hour")
        self.assertEqual(self.rate(**production, **{VARIABLE: ""}), "120/hour")
        self.assertEqual(self.rate(**production, **{VARIABLE: "500/hour"}), "500/hour")
        self.assertEqual(self.rate(DEBUG="True", **{VARIABLE: "7/day"}), "7/day")

    def test_a_malformed_rate_refuses_to_start(self):
        for raw in ("100/fortnight", "lots", "0/hour"):
            with self.subTest(raw=raw):
                result = self.load(DEBUG="True", **{VARIABLE: raw})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(VARIABLE, result.stderr)

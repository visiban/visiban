"""Boolean flags read straight off a request body are parsed, not tested for truthiness (#3421)."""
from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import BoardMembership, Notification
from boards.tests.conftest import _make_board, _make_user

MARK_READ = "/api/v1/notifications/mark-read/"


class MarkReadAllTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.board = _make_board(self.user)
        self.named, self.other = [
            Notification.objects.create(
                recipient=self.user, verb="Test", board=self.board,
                action_type=Notification.ActionType.STALE,
            )
            for _ in range(2)
        ]
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post(self, value):
        Notification.objects.update(read=False)
        resp = self.client.post(MARK_READ, {"all": value, "ids": [self.named.pk]}, format="json")
        read = set(Notification.objects.filter(read=True).values_list("pk", flat=True))
        return resp.status_code, read

    def test_true_spellings_mark_everything(self):
        for value in (True, "true", "True", 1, "1"):
            with self.subTest(value=value):
                self.assertEqual(self.post(value), (200, {self.named.pk, self.other.pk}))

    def test_false_spellings_and_null_use_ids(self):
        for value in (False, "false", 0, "0", None):
            with self.subTest(value=value):
                self.assertEqual(self.post(value), (200, {self.named.pk}))

    def test_unparseable_is_400_and_marks_nothing(self):
        for value in ("banana", "", 2, [], {}, [True]):
            with self.subTest(value=value):
                self.assertEqual(self.post(value), (400, set()))


class MemberModeratorFlagTests(TestCase):
    def setUp(self):
        self.admin = _make_user()
        self.board = _make_board(self.admin)
        self.target = _make_user()
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def post(self, value):
        return self.client.post(
            f"/api/v1/boards/{self.board.pk}/members/",
            {"user_id": self.target.pk, "role": "member", "is_moderator": value},
            format="json",
        )

    def membership(self):
        return BoardMembership.objects.filter(board=self.board, user=self.target).first()

    def test_unparseable_value_is_400_and_grants_nothing(self):
        for value in ("banana", 2, [True]):
            with self.subTest(value=value):
                self.assertEqual(self.post(value).status_code, 400)
                self.assertIsNone(self.membership())

    def test_string_false_and_empty_do_not_grant(self):
        for value in ("false", "off", "", 0):
            with self.subTest(value=value):
                self.assertLess(self.post(value).status_code, 300)
                self.assertFalse(self.membership().is_moderator)

    def test_string_true_grants(self):
        self.assertLess(self.post("true").status_code, 300)
        self.assertTrue(self.membership().is_moderator)

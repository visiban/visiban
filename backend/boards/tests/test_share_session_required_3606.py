"""A person signed in to the browser creates a public share link; a token may only turn it off (#3606)."""
from django.test import TestCase
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from accounts.models import PersonalAccessToken, User
from boards.models import Board, BoardMembership
from boards.tests.session_client import session_client


class ShareLinkSessionTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="admin3606", password="pass")
        self.member = User.objects.create_user(username="member3606", password="pass")
        self.board = Board.objects.create(name="B", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role=BoardMembership.Role.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.member, role=BoardMembership.Role.MEMBER)
        self.url = f"/api/v1/boards/{self.board.pk}/share/"

    @staticmethod
    def _bearer(key):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {key}")
        return client

    def _pat(self, user, scopes=("read", "write")):
        return self._bearer(PersonalAccessToken.generate(user, "t", scopes=list(scopes))[1])

    def _stored(self):
        return Board.objects.values_list("share_token", "share_token_hash", "share_enabled_by").get(pk=self.board.pk)

    def _assert_session_required(self, response):
        self.assertEqual(response.status_code, 403, response.content)
        self.assertEqual(response.json(), {
            "detail": "This change needs a signed-in browser session; access tokens cannot create or rotate "
                      "a public share link.",
            "code": "session_required",
        })

    def test_only_a_session_creates_or_rotates_a_link(self):
        forced = APIClient()
        forced.force_authenticate(self.admin)
        clients = {
            "scoped PAT": self._pat(self.admin),
            "legacy PAT": self._bearer(PersonalAccessToken.generate(self.admin, "legacy")[1]),
            "API token": self._bearer(Token.objects.create(user=self.admin).key),
            "an authenticator with no credential object": forced,
        }
        for state in ("create", "rotate"):
            before = self._stored()
            for name, client in clients.items():
                with self.subTest(state=state, client=name):
                    self._assert_session_required(client.post(self.url, {"expires_in_days": 7}, format="json"))
                    self.assertEqual(self._stored(), before)
            r = session_client(self.admin).post(self.url, {}, format="json")
            self.assertEqual(r.status_code, 200, r.content)
            self.assertNotEqual(self._stored(), before)

    def test_a_write_token_may_turn_a_link_off(self):
        session_client(self.admin).post(self.url, {}, format="json")
        self.assertEqual(self._pat(self.admin, ["read"]).delete(self.url).status_code, 403)
        self.assertIsNotNone(self._stored()[0])
        self.assertEqual(self._pat(self.admin).delete(self.url).status_code, 200)
        self.assertEqual(self._stored(), (None, None, None))

    def test_the_role_is_judged_first(self):
        for client in (self._pat(self.member), session_client(self.member)):
            r = client.post(self.url, {}, format="json")
            self.assertEqual(r.status_code, 403)
            self.assertNotIn("code", r.json())
        outsider = User.objects.create_user(username="out3606", password="pass")
        self.assertEqual(self._pat(outsider).post(self.url, {}, format="json").status_code, 404)

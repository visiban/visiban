"""Which access token scopes creating and revoking an invite needs."""
from django.core import mail
from django.core.cache import cache
from django.test import override_settings
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient, APITestCase

from accounts.models import (
    SCOPE_ADMIN,
    SCOPE_READ,
    SCOPE_WRITE,
    InviteLink,
    PersonalAccessToken,
    User,
)
from boards.models import Board, BoardInviteLink, BoardMembership
from groups.models import Group, GroupInviteLink, GroupMembership

PASSWORD = "Pw-invite.long-enough"  # gitleaks:allow -- test-only fixture password, not a credential


@override_settings(
    INVITE_EMAIL_ENABLED=True, EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    EMAIL_BACKEND_EXPLICIT=True,
)
class InviteCreateScopeTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(
            username="invite_scopes", email="invite.scopes@example.com", password=PASSWORD, is_site_admin=True
        )
        self.group = Group.objects.create(name="Scopes", owner=self.user)
        GroupMembership.objects.get_or_create(
            group=self.group, user=self.user, defaults={"role": GroupMembership.Role.ADMIN}
        )
        self.board = Board.objects.create(name="Scopes", owner=self.user)
        BoardMembership.objects.get_or_create(
            board=self.board, user=self.user, defaults={"role": BoardMembership.Role.ADMIN}
        )
        board, group = f"/api/v1/boards/{self.board.pk}", f"/api/v1/groups/{self.group.pk}"
        admin = "/api/v1/admin"
        # (model, scopes the route already asked for, URL, body, success status)
        self.routes = {
            "board link": (BoardInviteLink, [SCOPE_WRITE], f"{board}/invite-links/", {"expiry_days": 7}, 201),
            "board email": (BoardInviteLink, [SCOPE_WRITE], f"{board}/invite-links/send/", {"email": "a@example.org"}, 202),
            "group link": (GroupInviteLink, [SCOPE_WRITE], f"{group}/invite-links/", {"name": "x"}, 201),
            "group email": (GroupInviteLink, [SCOPE_WRITE], f"{group}/invite-links/send/", {"email": "a@example.org"}, 202),
            "site link": (InviteLink, [SCOPE_ADMIN, SCOPE_WRITE], f"{admin}/invite-links/", {"name": "x"}, 201),
            "site email": (InviteLink, [SCOPE_ADMIN, SCOPE_WRITE], f"{admin}/invite-links/send/", {"email": "a@example.org"}, 201),
        }

    def client_for(self, credential):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {credential}")
        return client

    def scoped(self, scopes):
        return self.client_for(PersonalAccessToken.generate(self.user, "automation", scopes=scopes)[1])

    def create(self, client, name):
        """POST to one route; returns (response, invites it made)."""
        model, _, url, body, _ = self.routes[name]
        before = model.objects.count()
        with self.captureOnCommitCallbacks(execute=True):
            response = client.post(url, body, format="json")
        return response, model.objects.count() - before

    def assertCreates(self, client, name):
        response, made = self.create(client, name)
        self.assertIn(response.status_code, (200, 201, 202), response.content)
        self.assertEqual(made, 1)
        return response

    def test_a_scoped_token_without_read_creates_no_invite(self):
        for name, (_, scopes, *_rest) in self.routes.items():
            with self.subTest(name):
                mail.outbox.clear()
                response, made = self.create(self.scoped(scopes), name)
                self.assertEqual(response.status_code, 403, response.content)
                self.assertEqual(
                    response.json()["detail"], "This token does not carry the scope required for this endpoint."
                )
                self.assertEqual((made, mail.outbox), (0, []))

    def test_a_scoped_token_with_read_as_well_creates_one(self):
        for name, (_, scopes, *_rest) in self.routes.items():
            with self.subTest(name):
                self.assertCreates(self.scoped([*scopes, SCOPE_READ]), name)

    def test_read_does_not_replace_the_scopes_already_needed(self):
        for name, (_, scopes, *_rest) in self.routes.items():
            for missing in scopes:
                held = [SCOPE_READ, *(scope for scope in scopes if scope != missing)]
                with self.subTest(name, held=held):
                    response, made = self.create(self.scoped(held), name)
                    self.assertEqual((response.status_code, made), (403, 0))

    def test_a_token_with_an_empty_scope_list_creates_none(self):
        for name in self.routes:
            with self.subTest(name):
                response, made = self.create(self.scoped([]), name)
                self.assertEqual((response.status_code, made), (403, 0))

    def test_other_callers_are_unchanged(self):
        session = APIClient()
        session.force_login(self.user)
        callers = {
            "session": session,
            "login token": self.client_for(Token.objects.create(user=self.user).key),
            "token without scopes": self.scoped(None),
        }
        for caller, client in callers.items():
            for name in self.routes:
                with self.subTest(caller, route=name):
                    cache.clear()
                    self.assertCreates(client, name)

    def test_listing_and_revoking_need_what_they_needed_before(self):
        session = APIClient()
        session.force_login(self.user)
        for name in ("board link", "group link", "site link"):
            _, scopes, url, *_rest = self.routes[name]
            link = self.assertCreates(session, name).json()
            reading = [scope for scope in scopes if scope != SCOPE_WRITE] + [SCOPE_READ]
            with self.subTest(name):
                self.assertEqual(self.scoped(reading).get(url).status_code, 200)
                revoked = self.scoped(scopes).delete(f"{url}{link['id']}/")
                self.assertIn(revoked.status_code, (200, 204), revoked.content)

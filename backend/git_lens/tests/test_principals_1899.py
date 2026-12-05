"""Every caller kind against every board-scoped lens endpoint (#1899).

The lens routes are mounted only with ``GIT_LENS_ENABLED``, so the generated
role x endpoint matrix (``boards/tests/test_rbac_matrix_1573.py``) does not see
them. Reads are open to any board member, writes to board admins and
all-content accounts, and nothing is open to an anonymous or outside caller.
"""
from unittest.mock import MagicMock, patch

import pytest
from django.conf import settings

if not settings.GIT_LENS_ENABLED:  # pragma: no cover - exercised only in the flagged CI job
    pytest.skip(
        "git_lens experiment disabled; set GIT_LENS_ENABLED=true to run these.",
        allow_module_level=True,
    )

from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import BoardMembership
from boards.tests.conftest import _make_board, _make_user
from git_lens.models import LensConnection
from git_lens.types import LensAxis, LensData

# Callers who get nothing: no session, and a session with no role on the board.
OUTSIDE = ("anonymous", "outsider")
READERS = ("viewer", "collaborator", "member", "admin", "all_content")
WRITERS = ("admin", "all_content")
PRINCIPALS = OUTSIDE + READERS


class LensPrincipalMatrixTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        owner = _make_user("lens-owner")
        cls.board = _make_board(owner)
        cls.users = {"anonymous": None, "outsider": _make_user("lens-outsider")}
        for name, role in (
            ("viewer", BoardMembership.Role.VIEWER),
            ("collaborator", BoardMembership.Role.COLLABORATOR),
            ("member", BoardMembership.Role.MEMBER),
            ("admin", BoardMembership.Role.ADMIN),
        ):
            cls.users[name] = _make_user(f"lens-{name}")
            BoardMembership.objects.create(board=cls.board, user=cls.users[name], role=role)
        cls.users["all_content"] = _make_user("lens-all")
        cls.users["all_content"].can_access_all_content = True
        cls.users["all_content"].save(update_fields=["can_access_all_content"])
        LensConnection.objects.create(board=cls.board, provider="gitlab", repo_slug="g/p")
        cls.connection_url = f"/api/v1/git-lens/connections/{cls.board.id}/"
        cls.board_url = f"/api/v1/git-lens/board/{cls.board.id}/"

    def setUp(self):
        cache.clear()

    def _client(self, principal):
        client = APIClient()
        if self.users[principal] is not None:
            client.force_authenticate(self.users[principal])
        return client

    def _assert_denied(self, principal, response):
        expected = (401, 403) if principal == "anonymous" else (403, 404)
        self.assertIn(response.status_code, expected, principal)

    @patch("git_lens.views.providers.get_provider")
    def test_reads(self, get_provider):
        get_provider.return_value = MagicMock(return_value=LensData(
            columns=[LensAxis("open", "Open")], swimlanes=[LensAxis("v1", "v1")],
            issues=[], fetched_at="2026-01-01T00:00:00+00:00",
            source_provider="gitlab", source_repo="g/p",
            source_url="https://gitlab.com/g/p",
        ))
        for url in (self.connection_url, self.board_url):
            for principal in PRINCIPALS:
                with self.subTest(url=url, principal=principal):
                    get_provider.return_value.reset_mock()
                    response = self._client(principal).get(url)
                    if principal in READERS:
                        self.assertEqual(response.status_code, 200)
                    else:
                        self._assert_denied(principal, response)
                        # A refused caller never spends the provider's rate limit.
                        get_provider.return_value.assert_not_called()

    def test_refused_writes_change_nothing(self):
        for principal in PRINCIPALS:
            if principal in WRITERS:
                continue
            client = self._client(principal)
            for method in ("put", "delete"):
                with self.subTest(method=method, principal=principal):
                    response = getattr(client, method)(
                        self.connection_url,
                        {"provider": "gitlab", "repo_slug": "other/repo"}, format="json",
                    )
                    self._assert_denied(principal, response)
                    self.assertEqual(
                        list(LensConnection.objects.values_list("repo_slug", flat=True)), ["g/p"]
                    )

    def test_admitted_writes(self):
        for principal in WRITERS:
            with self.subTest(principal=principal):
                client = self._client(principal)
                response = client.put(
                    self.connection_url,
                    {"provider": "gitlab", "repo_slug": f"g/{principal}"}, format="json",
                )
                self.assertEqual(response.status_code, 200, response.content)
                self.assertEqual(client.delete(self.connection_url).status_code, 204)
                self.assertFalse(LensConnection.objects.exists())
                LensConnection.objects.create(
                    board=self.board, provider="gitlab", repo_slug="g/p"
                )

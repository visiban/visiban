"""An instance-wide ceiling on GitLab lens fetches in token mode (#3147).

``LENS_USER_FETCH_BUDGET`` is per user, so with the operator's
``GIT_LENS_GITLAB_TOKEN`` every account that can create a board could spend
about 5,000 calls an hour, the whole bucket of a Free service account.
``GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`` caps the whole instance's GitLab
fetches per window in token mode. Unset (0) keeps the per-user budgets only.
"""
import pytest
from django.conf import settings

if not settings.GIT_LENS_ENABLED:  # pragma: no cover - exercised only in the flagged CI job
    pytest.skip(
        "git_lens experiment disabled; set GIT_LENS_ENABLED=true to run these.",
        allow_module_level=True,
    )

from unittest.mock import patch  # noqa: E402

from django.core.cache import cache  # noqa: E402
from django.test import TestCase, override_settings  # noqa: E402
from rest_framework import status  # noqa: E402
from rest_framework.test import APIClient  # noqa: E402

from boards.tests.conftest import _make_board, _make_user  # noqa: E402
from git_lens import views  # noqa: E402
from git_lens.models import LensConnection  # noqa: E402
from git_lens.tests.test_api import _fake_lens_data  # noqa: E402

_TOKEN = "glpat-test-3147-not-a-real-token"


class InstanceGitLabBudgetTests(TestCase):
    def setUp(self):
        cache.clear()
        self.alice = _make_user("alice3147")
        self.bob = _make_user("bob3147")
        self.calls = {"n": 0}

        def counting(token, repo, config, filters):
            self.calls["n"] += 1
            return _fake_lens_data()

        patcher = patch("git_lens.views.providers.get_provider", return_value=counting)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _board(self, user, provider="gitlab", slug="g/p"):
        board = _make_board(user)
        LensConnection.objects.create(
            board=board, provider=provider, repo_slug=slug, column_dim="status", created_by=user,
        )
        return f"/api/v1/git-lens/board/{board.id}/"

    def _client(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c

    @override_settings(GIT_LENS_GITLAB_TOKEN=_TOKEN, GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=3)
    def test_one_user_cannot_exceed_the_ceiling_and_others_still_get_cached_boards(self):
        bob_url = self._board(self.bob, slug="g/bob")
        # Bob's board is cached before Alice spends the instance ceiling.
        self.assertEqual(self._client(self.bob).get(bob_url).status_code, status.HTTP_200_OK)
        alice = self._client(self.alice)
        last = None
        # Alice rotates repositories: well inside her own budgets, so only the
        # instance ceiling can stop her.
        for i in range(6):
            last = alice.get(self._board(self.alice, slug=f"g/a{i}"))
        self.assertEqual(self.calls["n"], 3, "the instance ceiling caps every user's fetches together")
        self.assertEqual(last.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(last.data["code"], "fetch_budget_exhausted")
        self.assertIn("instance-wide GitLab request limit", last.data["detail"])
        # Bob forces a refresh: no fetch is allowed, so he gets his cached board.
        resp = self._client(self.bob).get(bob_url + "?refresh=1")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(len(resp.data["issues"]), 1)
        self.assertEqual(self.calls["n"], 3)

    @override_settings(GIT_LENS_GITLAB_TOKEN=_TOKEN, GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=0)
    def test_unset_keeps_the_per_user_budgets_only(self):
        alice = self._client(self.alice)
        for i in range(6):
            self.assertEqual(alice.get(self._board(self.alice, slug=f"g/a{i}")).status_code, 200)
        self.assertEqual(self.calls["n"], 6)
        self.assertIsNone(views.gitlab_instance_fetch_budget())

    @override_settings(GIT_LENS_GITLAB_TOKEN="", GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=2)
    def test_anonymous_mode_has_no_instance_ceiling(self):
        alice = self._client(self.alice)
        for i in range(4):
            self.assertEqual(alice.get(self._board(self.alice, slug=f"g/a{i}")).status_code, 200)
        self.assertEqual(self.calls["n"], 4)
        self.assertIsNone(views.gitlab_instance_fetch_budget())

    @override_settings(GIT_LENS_GITLAB_TOKEN=_TOKEN, GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=1)
    def test_github_fetches_do_not_spend_the_gitlab_ceiling(self):
        conn = type("C", (), {"provider": LensConnection.Provider.GITHUB, "repo_slug": "o/r"})()
        for _ in range(3):
            self.assertIsNone(views._spent_fetch_budget(conn, self.alice))
        gl = type("C", (), {"provider": LensConnection.Provider.GITLAB, "repo_slug": "g/p"})()
        self.assertIsNone(views._spent_fetch_budget(gl, self.alice))
        self.assertEqual(views._spent_fetch_budget(gl, self.bob), "instance")

    @override_settings(GIT_LENS_GITLAB_TOKEN=_TOKEN, GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=1)
    def test_a_caller_over_a_personal_limit_does_not_spend_the_instance_ceiling(self):
        gl = type("C", (), {"provider": LensConnection.Provider.GITLAB, "repo_slug": "g/p"})()
        cache.set(f"git_lens:budget:user:{self.alice.id}", views.LENS_USER_FETCH_BUDGET, 300)
        self.assertEqual(views._spent_fetch_budget(gl, self.alice), "viewer")
        self.assertIsNone(views._spent_fetch_budget(gl, self.bob))

    @override_settings(GIT_LENS_GITLAB_TOKEN=_TOKEN, GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=40)
    def test_a_viewer_over_a_personal_limit_is_not_told_the_instance_is(self):
        url = self._board(self.alice, slug="g/mine")
        cache.set(f"git_lens:budget:user:{self.alice.id}", views.LENS_USER_FETCH_BUDGET, 300)
        resp = self._client(self.alice).get(url)
        self.assertEqual(resp.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(resp.data["code"], "fetch_budget_exhausted")
        self.assertIn("for this repository", resp.data["detail"])

    @override_settings(GIT_LENS_GITLAB_TOKEN=_TOKEN, GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=40)
    def test_bounds_report_the_ceiling(self):
        self.assertEqual(views.lens_bounds()["gitlab_instance_fetch_budget"], 40)
        with override_settings(GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET="junk"):
            self.assertIsNone(views.gitlab_instance_fetch_budget())
        with override_settings(GIT_LENS_GITLAB_TOKEN=""):
            self.assertIsNone(views.lens_bounds()["gitlab_instance_fetch_budget"])

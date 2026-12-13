"""Optional instance-level GitLab token and self-managed base URL (#1645).

Upstream HTTP is mocked; nothing here reaches the network. The rules under test:

* unset token and URL: the request is exactly the anonymous gitlab.com one it was;
* a token is sent only to the configured base URL's host, and only for a project
  that is public with its issues (and, for pipeline columns, its repository and
  merge requests) open to everyone; confidential issues are excluded;
* a bad base URL is refused, at boot and at fetch time, without echoing it;
* the token never appears in a log record.
"""
import logging
import os
import subprocess
import sys
from unittest import skipIf
from unittest.mock import MagicMock, patch

import requests
from django.conf import settings
from django.core.cache import cache
from django.test import SimpleTestCase, override_settings

from git_lens import providers
from git_lens.apps import GitLensConfig
from git_lens.gitlab_url import DEFAULT_GITLAB_URL, InvalidGitLabURL, normalize_gitlab_base_url
from git_lens.types import LensConfig, LensFilters

# Letters and a dot, never pure digits (#2866), so it cannot collide with an id.
TOKEN = "glpat-Sentinel.1645-xyzzy"
# GitLab's issues API always sends ``confidential``; token mode keeps an issue only
# when it is exactly False, so every token-mode fixture carries it.
ISSUE = {
    "iid": 7, "title": "t", "web_url": "u", "state": "opened", "labels": [], "assignees": [],
    "milestone": None, "confidential": False,
}
PUBLIC_PROJECT = {
    "visibility": "public",
    "issues_access_level": "enabled",
    "repository_access_level": "enabled",
    "merge_requests_access_level": "enabled",
}


CONF = {**ISSUE, "iid": 8, "confidential": True}
CONF_CLOSED = {**ISSUE, "iid": 9, "state": "closed", "confidential": True}
OPEN_OK = {**ISSUE, "iid": 10}
CLOSED_OK = {**ISSUE, "iid": 11, "state": "closed"}


def _state_router():
    """Open pass and closed pass answer different pages, each with a confidential issue."""
    def get(url, **kwargs):
        if url.rstrip("/").endswith("/issues"):
            if kwargs["params"].get("state") == "closed":
                return _resp([CLOSED_OK, CONF_CLOSED])
            return _resp([OPEN_OK, CONF])
        return _resp(PUBLIC_PROJECT)
    return get


def _resp(json_data, status=200, headers=None):
    m = MagicMock()
    m.status_code = status
    m.json.return_value = json_data
    m.headers = headers or {}
    return m


def _router(project=None, issues=None, status=200, headers=None):
    """A requests.get stand-in: the project endpoint answers *project*, every list
    endpoint answers *issues* (one short page)."""
    def get(url, **kwargs):
        if status != 200:
            return _resp({}, status=status, headers=headers)
        if url.rstrip("/").endswith(("/issues", "/branches", "/merge_requests")):
            return _resp(issues if issues is not None else [ISSUE])
        return _resp(project if project is not None else PUBLIC_PROJECT)
    return get


class _CacheCleared(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)


class BaseUrlValidationTests(SimpleTestCase):
    def test_unset_and_blank_mean_gitlab_com(self):
        for raw in (None, "", "   "):
            self.assertEqual(normalize_gitlab_base_url(raw), DEFAULT_GITLAB_URL)

    def test_accepted_forms_are_normalized(self):
        cases = {
            "https://gitlab.com": "https://gitlab.com",
            "https://GitLab.Example.com/": "https://gitlab.example.com",
            "https://git.example.com:8443": "https://git.example.com:8443",
            "https://example.com/gitlab/": "https://example.com/gitlab",
            "https://[2001:db8::1]": "https://[2001:db8::1]",
        }
        for raw, expected in cases.items():
            self.assertEqual(normalize_gitlab_base_url(raw), expected, raw)

    def test_refused_forms(self):
        for raw in (
            "http://gitlab.example.com",
            "ftp://gitlab.example.com",
            "gitlab.example.com",
            "https://",
            "https://user:pw@gitlab.example.com",
            "https://@gitlab.example.com",
            "https://gitlab.example.com/?x=1",
            "https://gitlab.example.com/#frag",
            "https://gitlab.example.com?",
            "https://gitlab.example.com/a/../b",
            "https://gitlab.example.com/./a",
            "https://gitlab.example.com/%2e%2e",
            "https://gitlab.example.com\\@evil.example",
            "https://gitlab.example.com/a b",
            "https://gitlab.example.com:0",
            "https://gitlab.example.com:99999",
            "https://gitlab.example.com/a\nb",
            42,
        ):
            with self.assertRaises(InvalidGitLabURL, msg=repr(raw)):
                normalize_gitlab_base_url(raw)

    def test_error_never_echoes_the_value(self):
        with self.assertRaises(InvalidGitLabURL) as cm:
            normalize_gitlab_base_url(f"https://bot:{TOKEN}@gitlab.example.com")
        self.assertNotIn(TOKEN, str(cm.exception))


@override_settings(GIT_LENS_GITLAB_TOKEN="", GIT_LENS_GITLAB_URL="")
class UnsetIsUnchangedTests(_CacheCleared):
    @patch("git_lens.providers.requests.get")
    def test_anonymous_401_is_still_auth_required(self, mock_get):
        mock_get.side_effect = _router(status=401)
        with self.assertRaises(providers.LensAuthError):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())

    @patch("git_lens.providers.requests.get")
    def test_anonymous_request_is_exactly_the_previous_one(self, mock_get):
        mock_get.side_effect = _router()
        data = providers.gitlab_fetch(None, "g/p", LensConfig("status", "milestone"), LensFilters())
        # One call, to gitlab.com, no Authorization, no confidential param and no
        # project-visibility probe: byte-for-byte the pre-#1645 request.
        self.assertEqual(mock_get.call_count, 1)
        args, kwargs = mock_get.call_args
        self.assertEqual(args[0], "https://gitlab.com/api/v4/projects/g%2Fp/issues")
        self.assertEqual(kwargs["headers"], {})
        self.assertEqual(
            kwargs["params"],
            {"per_page": 100, "scope": "all", "with_labels_details": "true", "page": 1},
        )
        self.assertEqual(data.source_url, "https://gitlab.com/g/p")
        self.assertEqual(providers.gitlab_auth_mode(), "anonymous")

    @patch("git_lens.providers.requests.get")
    def test_anonymous_mode_does_not_drop_confidential_flagged_items(self, mock_get):
        # The backstop is token-mode only; anonymous behavior is unchanged.
        mock_get.side_effect = _state_router()
        data = providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters(closed_limit=20))
        self.assertEqual({i.number for i in data.issues}, {8, 9, 10, 11})

    @patch("git_lens.providers.requests.get")
    def test_anonymous_mode_keeps_items_without_a_confidential_field(self, mock_get):
        # The exact-False rule is token-mode only; anonymous reads drop nothing.
        missing = {k: v for k, v in ISSUE.items() if k != "confidential"}
        mock_get.side_effect = _router(issues=[{**missing, "iid": 40}, {**ISSUE, "iid": 41, "confidential": None}])
        data = providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual({i.number for i in data.issues}, {40, 41})


@override_settings(GIT_LENS_GITLAB_TOKEN=TOKEN, GIT_LENS_GITLAB_URL="")
class TokenSetTests(_CacheCleared):
    @patch("git_lens.providers.requests.get")
    def test_token_sent_to_configured_host_after_visibility_check(self, mock_get):
        mock_get.side_effect = _router()
        data = providers.gitlab_fetch(None, "g/p", LensConfig("status", "milestone"), LensFilters())
        self.assertEqual(len(data.issues), 1)
        urls = [c.args[0] for c in mock_get.call_args_list]
        self.assertEqual(urls, [
            "https://gitlab.com/api/v4/projects/g%2Fp",
            "https://gitlab.com/api/v4/projects/g%2Fp/issues",
        ])
        for call in mock_get.call_args_list:
            self.assertEqual(call.kwargs["headers"], {"Authorization": f"Bearer {TOKEN}"})
            self.assertIs(call.kwargs["allow_redirects"], False)  # #1086 preserved
        self.assertEqual(mock_get.call_args_list[1].kwargs["params"]["confidential"], "false")
        self.assertEqual(providers.gitlab_auth_mode(), "token")

    @patch("git_lens.providers.requests.get")
    def test_private_project_is_refused_and_issues_never_read(self, mock_get):
        mock_get.side_effect = _router(project={**PUBLIC_PROJECT, "visibility": "private"})
        with self.assertRaises(providers.LensNotFound):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual(mock_get.call_count, 1)

    @patch("git_lens.providers.requests.get")
    def test_internal_project_is_refused(self, mock_get):
        mock_get.side_effect = _router(project={**PUBLIC_PROJECT, "visibility": "internal"})
        with self.assertRaises(providers.LensNotFound):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())

    @patch("git_lens.providers.requests.get")
    def test_members_only_issues_on_a_public_project_are_refused(self, mock_get):
        mock_get.side_effect = _router(project={**PUBLIC_PROJECT, "issues_access_level": "private"})
        with self.assertRaises(providers.LensNotFound):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())

    @patch("git_lens.providers.requests.get")
    def test_absent_visibility_fields_are_refused(self, mock_get):
        # #1075: a project payload without the fields denies, never passes.
        for project in ({}, {"visibility": "public"}, ["not", "a", "dict"]):
            cache.clear()
            mock_get.reset_mock()
            mock_get.side_effect = _router(project=project)
            with self.assertRaises(providers.LensNotFound, msg=repr(project)):
                providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())

    @patch("git_lens.providers.requests.get")
    def test_pipeline_columns_need_repository_and_merge_requests_open(self, mock_get):
        for field in ("repository_access_level", "merge_requests_access_level"):
            cache.clear()
            mock_get.side_effect = _router(project={**PUBLIC_PROJECT, field: "private"})
            with self.assertRaises(providers.LensNotFound, msg=field):
                providers.gitlab_fetch(None, "g/p", LensConfig("pipeline", "milestone"), LensFilters())
            # The status pivot reads issues only, so it is still allowed.
            providers.gitlab_fetch(None, "g/p", LensConfig("status", "milestone"), LensFilters())

    @patch("git_lens.providers.requests.get")
    def test_confidential_items_are_dropped_on_open_and_closed_pass(self, mock_get):
        # Backstop for a self-managed GitLab that ignores confidential=false (#1645).
        mock_get.side_effect = _state_router()
        data = providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters(closed_limit=20))
        self.assertEqual({i.number for i in data.issues}, {10, 11})

    @patch("git_lens.providers.requests.get")
    def test_missing_null_or_non_bool_confidential_is_dropped(self, mock_get):
        # #1075: a guard on a possibly-absent input denies when it is absent. Only an
        # explicit False is kept, on both the open and the closed pass.
        missing = {k: v for k, v in ISSUE.items() if k != "confidential"}
        open_items = [
            {**missing, "iid": 20},
            {**ISSUE, "iid": 21, "confidential": None},
            {**ISSUE, "iid": 22, "confidential": "false"},
            {**ISSUE, "iid": 23, "confidential": False},
        ]
        closed_items = [
            {**missing, "iid": 30, "state": "closed"},
            {**ISSUE, "iid": 31, "state": "closed", "confidential": None},
            {**ISSUE, "iid": 33, "state": "closed", "confidential": False},
        ]

        def get(url, **kwargs):
            if url.rstrip("/").endswith("/issues"):
                return _resp(closed_items if kwargs["params"].get("state") == "closed" else open_items)
            return _resp(PUBLIC_PROJECT)

        mock_get.side_effect = get
        data = providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters(closed_limit=20))
        self.assertEqual({i.number for i in data.issues}, {23, 33})

    @patch("git_lens.providers.requests.get")
    def test_not_found_verdict_is_cached_so_a_guessed_path_is_not_slower(self, mock_get):
        mock_get.side_effect = _router(status=404)
        with self.assertRaises(providers.LensNotFound):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual(mock_get.call_count, 1)
        with self.assertRaises(providers.LensNotFound):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual(mock_get.call_count, 1)  # answered from the cache, no outbound call
        # After the TTL (cache expiry) a project now public at that path is picked up.
        cache.clear()
        mock_get.side_effect = _router()
        data = providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual(len(data.issues), 1)

    @patch("git_lens.providers.requests.get")
    def test_visibility_verdict_is_cached(self, mock_get):
        mock_get.side_effect = _router()
        providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        project_calls = [c for c in mock_get.call_args_list if c.args[0].endswith("/projects/g%2Fp")]
        self.assertEqual(len(project_calls), 1)

    @patch("git_lens.providers.requests.get")
    def test_429_with_token_raises_rate_limited(self, mock_get):
        mock_get.side_effect = _router(status=429, headers={"Retry-After": "17"})
        with self.assertRaises(providers.LensRateLimited) as cm:
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual(cm.exception.retry_after, "17")

    @patch("git_lens.providers.requests.get")
    def test_rejected_instance_token_is_an_upstream_error_not_auth_required(self, mock_get):
        # A revoked/expired operator token must not send viewers to "connect your
        # account" (LensAuthError -> 409 auth_required); it is a 502-class failure
        # plus an operator warning that never names the token.
        for status in (401, 403):
            cache.clear()
            mock_get.side_effect = _router(status=status)
            with self.assertLogs("git_lens", level="WARNING") as logs:
                with self.assertRaises(providers.LensError) as cm:
                    providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
            self.assertIs(type(cm.exception), providers.LensError)
            self.assertNotIn(TOKEN, "\n".join(logs.output) + str(cm.exception))

    @patch("git_lens.providers.requests.get")
    def test_garbage_in_the_verdict_cache_is_refetched(self, mock_get):
        mock_get.side_effect = _router(project={**PUBLIC_PROJECT, "visibility": "private"})
        base = "https://gitlab.com/api/v4/projects/g%2Fp"
        import hashlib
        cache.set("git_lens:gitlab_public:" + hashlib.sha256(base.encode()).hexdigest(), "public", 60)
        with self.assertRaises(providers.LensNotFound):
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        self.assertEqual(mock_get.call_args_list[0].args[0], base)

    @patch("git_lens.providers.requests.get")
    def test_token_never_logged(self, mock_get):
        records = []

        class _Capture(logging.Handler):
            def emit(self, record):
                records.append(record)

        handler = _Capture(level=logging.DEBUG)
        watched = [logging.getLogger(), logging.getLogger("git_lens"), logging.getLogger("git_lens.outbound")]
        saved = [(lg, lg.level) for lg in watched]
        for lg in watched:
            lg.addHandler(handler)
            lg.setLevel(logging.DEBUG)
        try:
            mock_get.side_effect = _router()
            providers.gitlab_fetch(None, "g/p", LensConfig("pipeline", "milestone"), LensFilters())
            cache.clear()
            for side_effect in (_router(status=500), _router(status=401), requests.ConnectionError("boom")):
                mock_get.side_effect = side_effect
                with self.assertRaises((providers.LensError, requests.RequestException)):
                    providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
            GitLensConfig.ready(MagicMock())
        finally:
            for lg, level in saved:
                lg.removeHandler(handler)
                lg.setLevel(level)
        self.assertTrue(records, "expected the outbound log lines to be captured")
        for record in records:
            text = record.getMessage() + " " + repr(record.__dict__)
            self.assertNotIn(TOKEN, text)


@override_settings(GIT_LENS_GITLAB_TOKEN=TOKEN, GIT_LENS_GITLAB_URL="https://git.example.com/gitlab")
class CustomBaseUrlTests(_CacheCleared):
    @patch("git_lens.providers.requests.get")
    def test_requests_and_source_url_use_the_configured_base(self, mock_get):
        mock_get.side_effect = _router()
        data = providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        for call in mock_get.call_args_list:
            self.assertTrue(call.args[0].startswith("https://git.example.com/gitlab/api/v4/projects/g%2Fp"))
            self.assertIn("Authorization", call.kwargs["headers"])
        self.assertEqual(data.source_url, "https://git.example.com/gitlab/g/p")

    @patch("git_lens.providers.requests.get")
    def test_token_never_follows_a_url_to_another_host(self, mock_get):
        mock_get.return_value = _resp([])
        for url in (
            "https://gitlab.com/api/v4/projects/g%2Fp/issues",
            "https://git.example.com.evil.example/gitlab/api/v4/projects/x",
            "https://evil.example/gitlab/api/v4/projects/x",
            "https://git.example.com:444/gitlab/api/v4/projects/x",
            "http://git.example.com/gitlab/api/v4/projects/x",
            "https://git.example.com/other/api/v4/projects/x",
            "https://bot@git.example.com/gitlab/api/v4/projects/x",
        ):
            mock_get.reset_mock()
            providers._provider_get(
                url, headers={"Authorization": f"Bearer {TOKEN}"}, params={},
                raise_for=providers._raise_for_gitlab, provider="gitlab", kind="issues", repo="g/p",
            )
            self.assertNotIn("Authorization", mock_get.call_args.kwargs["headers"], url)

    @patch("git_lens.providers.requests.get")
    def test_repo_slug_cannot_change_the_host(self, mock_get):
        mock_get.side_effect = _router()
        providers.gitlab_fetch(None, "@evil.example/x", LensConfig(), LensFilters())
        for call in mock_get.call_args_list:
            self.assertTrue(call.args[0].startswith("https://git.example.com/gitlab/api/v4/projects/%40evil.example%2Fx"))


@override_settings(GIT_LENS_GITLAB_TOKEN=TOKEN, GIT_LENS_GITLAB_URL="http://gitlab.internal")
class BadBaseUrlAtFetchTests(SimpleTestCase):
    @patch("git_lens.providers.requests.get")
    def test_refused_without_any_request(self, mock_get):
        with self.assertRaises(providers.LensError) as cm:
            providers.gitlab_fetch(None, "g/p", LensConfig(), LensFilters())
        mock_get.assert_not_called()
        self.assertNotIn("gitlab.internal", str(cm.exception))


# git_lens.views imports the lens models, and the git_lens app is only installed
# with GIT_LENS_ENABLED; the backend-test-git-lens CI job runs this one.
@skipIf(not settings.GIT_LENS_ENABLED, "git_lens experiment disabled; set GIT_LENS_ENABLED=true")
class BoardCacheKeyTests(SimpleTestCase):
    def _key(self):
        from git_lens.types import LensFilters
        from git_lens.views import _board_cache_key

        return _board_cache_key("gitlab", "g/p", "status", "milestone", None, LensFilters())

    def test_base_url_and_token_mode_change_the_key_without_leaking_the_token(self):
        with override_settings(GIT_LENS_GITLAB_TOKEN="", GIT_LENS_GITLAB_URL=""):
            anon = self._key()
        with override_settings(GIT_LENS_GITLAB_TOKEN="", GIT_LENS_GITLAB_URL="https://git.example.com"):
            other_host = self._key()
        with override_settings(GIT_LENS_GITLAB_TOKEN=TOKEN, GIT_LENS_GITLAB_URL=""):
            with_token = self._key()
        with override_settings(GIT_LENS_GITLAB_TOKEN="another-token", GIT_LENS_GITLAB_URL=""):
            other_token = self._key()
        self.assertEqual(len({anon, other_host, with_token}), 3)
        self.assertEqual(with_token, other_token)  # only the mode, never the token value
        self.assertNotIn(TOKEN, with_token)


class StartupLogTests(SimpleTestCase):
    def test_startup_line_is_emitted_under_the_production_logging_config(self):
        import io
        import logging.config

        from django.conf import settings

        stream = io.StringIO()
        saved = {n: (logging.getLogger(n).level, logging.getLogger(n).handlers[:], logging.getLogger(n).propagate)
                 for n in ("git_lens", "git_lens.apps")}
        try:
            logging.config.dictConfig({**settings.LOGGING, "disable_existing_loggers": False})
            lg = logging.getLogger("git_lens.apps")
            self.assertTrue(lg.isEnabledFor(logging.INFO))
            # Swap the console handler's stream so the real handler chain is exercised.
            handlers = []
            c = lg
            while c:
                handlers += c.handlers
                c = c.parent if c.propagate else None
            self.assertTrue(handlers)
            for h in handlers:
                if isinstance(h, logging.StreamHandler):
                    h.setStream(stream)
            with override_settings(GIT_LENS_GITLAB_TOKEN=TOKEN, GIT_LENS_GITLAB_URL=""):
                GitLensConfig.ready(MagicMock())
        finally:
            for n, (lvl, hs, prop) in saved.items():
                lg = logging.getLogger(n)
                lg.setLevel(lvl)
                lg.handlers[:] = hs
                lg.propagate = prop
        self.assertIn("mode=token host=gitlab.com", stream.getvalue())
        self.assertNotIn(TOKEN, stream.getvalue())

    def test_logs_mode_and_host_never_the_token(self):
        with override_settings(GIT_LENS_GITLAB_TOKEN=TOKEN, GIT_LENS_GITLAB_URL="https://git.example.com"):
            with self.assertLogs("git_lens", level="INFO") as logs:
                GitLensConfig.ready(MagicMock())
        line = "\n".join(logs.output)
        self.assertIn("mode=token", line)
        self.assertIn("host=git.example.com", line)
        self.assertNotIn(TOKEN, line)
        with override_settings(GIT_LENS_GITLAB_TOKEN="", GIT_LENS_GITLAB_URL=""):
            with self.assertLogs("git_lens", level="INFO") as logs:
                GitLensConfig.ready(MagicMock())
        self.assertIn("mode=anonymous host=gitlab.com", "\n".join(logs.output))


_BOOT_SCRIPT = (
    "import django, os; os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'visiban.settings'); "
    "django.setup(); from django.conf import settings; print(settings.GIT_LENS_GITLAB_URL)"
)


class BootValidationTests(SimpleTestCase):
    databases = []

    def _boot(self, **overrides):
        env = {
            "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
            "DATABASE_URL": "sqlite:///dev.db",
            "DEBUG": "True",
            **overrides,
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
        }
        return subprocess.run(
            [sys.executable, "-c", _BOOT_SCRIPT], env=env, capture_output=True, text=True, timeout=60,
        )

    def test_bad_url_refuses_to_boot_without_echoing_it(self):
        result = self._boot(GIT_LENS_GITLAB_URL=f"https://bot:{TOKEN}@gitlab.example.com")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertNotIn(TOKEN, result.stderr + result.stdout)

    def test_valid_url_is_normalized_at_boot(self):
        result = self._boot(GIT_LENS_GITLAB_URL="https://Git.Example.com/")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip().splitlines()[-1], "https://git.example.com")

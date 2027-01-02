"""Checks that read the request's path use the path Django routes on.

Each test asks the same question twice, without a path prefix in front of the
application and with one (``SCRIPT_NAME``, or ``root_path`` under ASGI), and
expects the same answer.
"""
import ast
import io
from pathlib import Path
from unittest import mock

import pytest
from asgiref.sync import async_to_sync
from django.contrib.sessions.backends.db import SessionStore
from django.core.cache import cache
from django.core.handlers.asgi import ASGIRequest
from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.urls import get_script_prefix, set_script_prefix
from rest_framework.test import APIClient

from accounts.adapter import RegistrationAdapter
from accounts.middleware import OAuthInviteTokenMiddleware
from accounts.models import PersonalAccessToken, SiteSetting, User
from mcp_server.asgi_mount import McpPathRouter
from visiban.middleware import AdminIPRestrictionMiddleware

PREFIX = "/app"
PREFIXES = ("", PREFIX)
OUTSIDE = "203.0.113.9"
LOGIN_START = "/accounts/github/login/"


def asgi_request(path, prefix, client):
    """The request Daphne's scope gives Django: ``path`` carries the prefix."""
    scope = {
        "type": "http", "method": "GET", "path": prefix + path, "root_path": prefix,
        "query_string": b"", "headers": [], "client": [client, 1], "server": ["testserver", 80],
    }
    return ASGIRequest(scope, io.BytesIO())


@override_settings(DEBUG=False)
class AdminAddressCheckTests(SimpleTestCase):
    def status(self, path, prefix, client):
        middleware = AdminIPRestrictionMiddleware(lambda request: HttpResponse())
        wsgi = RequestFactory().get(path, SCRIPT_NAME=prefix, REMOTE_ADDR=client)
        statuses = {middleware(request).status_code for request in (wsgi, asgi_request(path, prefix, client))}
        self.assertEqual(len(statuses), 1, statuses)
        return statuses.pop()

    def test_the_answer_does_not_depend_on_the_prefix(self):
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                self.assertEqual(self.status("/admin/", prefix, OUTSIDE), 403)
                self.assertEqual(self.status("/admin/", prefix, "127.0.0.1"), 200)
                self.assertEqual(self.status("/api/v1/boards/", prefix, OUTSIDE), 200)


class MaintenanceExemptionTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        setting = SiteSetting.get()
        setting.maintenance_mode = True
        setting.save()

    def test_the_answer_does_not_depend_on_the_prefix(self):
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                login = self.client.post("/api/v1/auth/login/", {}, SCRIPT_NAME=prefix)
                self.assertEqual(login.status_code, 400, login.content[:200])
                other = self.client.post("/api/v1/boards/", {}, SCRIPT_NAME=prefix)
                self.assertEqual(other.status_code, 503)


class TokenScopeTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        SiteSetting.get()
        self.admin = User.objects.create_user(username="pathadmin", email="pathadmin@example.com", is_site_admin=True)

    def client_with(self, *scopes):
        _, raw = PersonalAccessToken.generate(user=self.admin, name="t", scopes=list(scopes))
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        return client

    def test_the_admin_api_asks_for_the_admin_scope(self):
        reader, admin = self.client_with("read"), self.client_with("read", "admin")
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                url = "/api/v1/admin/users/"
                self.assertContains(reader.get(url, SCRIPT_NAME=prefix), "admin", status_code=403)
                self.assertEqual(admin.get(url, SCRIPT_NAME=prefix).status_code, 200)
                self.assertEqual(reader.get("/api/v1/boards/", SCRIPT_NAME=prefix).status_code, 200)

    def test_a_scoped_token_cannot_create_tokens(self):
        writer = self.client_with("read", "write")
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                response = writer.post("/api/v1/auth/tokens/", {"name": "x"}, SCRIPT_NAME=prefix)
                self.assertContains(response, "cannot create or revoke", status_code=403)


class ProviderStartTests(SimpleTestCase):
    def request(self, path, prefix):
        request = RequestFactory().post(f"{path}?invite_token=vbnl_x", SCRIPT_NAME=prefix)
        request.session = SessionStore()
        return request

    def test_the_invite_follows_a_start(self):
        middleware = OAuthInviteTokenMiddleware(lambda request: HttpResponse())
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix), mock.patch("accounts.middleware.set_pending_invite") as pending:
                middleware.process_view(self.request("/accounts/login/", prefix), None, (), {})
                pending.assert_not_called()
                middleware.process_view(self.request(LOGIN_START, prefix), None, (), {})
                pending.assert_called_once_with(mock.ANY, "vbnl_x")

    def test_a_start_is_counted(self):
        from accounts.middleware import ProviderStartLimitMiddleware

        middleware = ProviderStartLimitMiddleware(lambda request: HttpResponse())
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix), mock.patch(
                "accounts.views.ProviderSignInThrottle.allow_request", return_value=True
            ) as allow:
                middleware.process_view(self.request("/accounts/login/", prefix), None, (), {})
                allow.assert_not_called()
                middleware.process_view(self.request(LOGIN_START, prefix), None, (), {})
                allow.assert_called_once()


class AccountPageMessageTests(SimpleTestCase):
    def queued(self, path, prefix):
        request = RequestFactory().get(path, SCRIPT_NAME=prefix)
        request.user = User(username="u")
        # The WSGI and ASGI handlers set this per request; RequestFactory does not.
        self.addCleanup(set_script_prefix, get_script_prefix())
        set_script_prefix(prefix or "/")
        with mock.patch("allauth.account.adapter.DefaultAccountAdapter.add_message") as add:
            RegistrationAdapter().add_message(request, 20, message="hello")
        return add.called

    def test_messages_are_queued_for_the_email_page_only(self):
        for prefix in PREFIXES:
            with self.subTest(prefix=prefix):
                self.assertTrue(self.queued("/accounts/email/", prefix))
                self.assertFalse(self.queued("/accounts/login/", prefix))


class McpMountTests(SimpleTestCase):
    def test_the_mount_extends_the_root_path_it_was_given(self):
        seen = []

        def app(name):
            async def run(scope, receive, send):
                seen.append((name, scope["path"], scope.get("root_path", "")))
            return run

        router = McpPathRouter(app("django"), app("mcp"))
        for path, root in (("/mcp", ""), ("/mcp/x", PREFIX), ("/api/v1/boards/", PREFIX)):
            async_to_sync(router)({"type": "http", "path": path, "root_path": root}, None, None)
        self.assertEqual(
            seen, [("mcp", "/", "/mcp"), ("mcp", "/x", PREFIX + "/mcp"), ("django", "/api/v1/boards/", PREFIX)]
        )


BACKEND = Path(__file__).resolve().parents[2]
SKIP_PARTS = {"tests", "migrations", ".venv", "node_modules", "site-packages"}
# These build a URL or a label, or hand the request on. Nothing is allowed or
# refused by them. Everything else reads request.path_info.
ALLOWED = {
    ("boards/views/cards.py", "timeline", "request.path"),
    ("boards/views/swimlanes.py", "set_collapsed", "request.path"),
    ("mcp_server/asgi_mount.py", "__call__", "scope path"),
    ("visiban/metrics.py", "__call__", "scope path"),
}


def raw_path_reads(source):
    """(enclosing function, kind) for each read of ``request.path`` or ``scope["path"]``."""
    found = set()

    def name_of(node):
        return node.id if isinstance(node, ast.Name) else node.attr if isinstance(node, ast.Attribute) else ""

    def is_path(node):
        return isinstance(node, ast.Constant) and node.value == "path"

    def visit(node, function):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            function = node.name
        if isinstance(node, ast.Attribute) and node.attr == "path":
            base = node.value
            if name_of(base).endswith(("request", "req")) or (
                isinstance(base, ast.Subscript) and isinstance(base.slice, ast.Constant) and base.slice.value == "request"
            ):
                found.add((function, "request.path"))
        elif isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Load):
            if name_of(node.value) == "scope" and is_path(node.slice):
                found.add((function, "scope path"))
        elif isinstance(node, ast.Call) and node.args:
            func = node.func
            if isinstance(func, ast.Attribute) and func.attr == "get":
                if name_of(func.value) == "scope" and is_path(node.args[0]):
                    found.add((function, "scope path"))
            elif name_of(func) == "getattr" and len(node.args) > 1 and is_path(node.args[1]):
                if name_of(node.args[0]).endswith(("request", "req")):
                    found.add((function, "request.path"))
        for child in ast.iter_child_nodes(node):
            visit(child, function)

    visit(ast.parse(source), None)
    return found


@pytest.mark.repo_files
class RoutedPathSourceTests(SimpleTestCase):
    def test_checks_read_the_routed_path(self):
        found = set()
        for path in BACKEND.rglob("*.py"):
            rel = path.relative_to(BACKEND)
            if SKIP_PARTS & set(rel.parts) or rel.name.startswith("test_"):
                continue
            found |= {(rel.as_posix(), *read) for read in raw_path_reads(path.read_text("utf-8"))}
        self.assertEqual(
            found, ALLOWED,
            "Use request.path_info, the path Django routes on, for any check. Only code that builds a URL is listed here.",
        )

    def test_the_scan_sees_each_form(self):
        for source in (
            "def f(request): return request.path == '/x/'",
            "def f(self): return self.request.path.startswith('/x/')",
            "def f(self): return self.context['request'].path in ('/x/',)",
            "def f(request): return getattr(request, 'path', '')",
            "def f(self): return self.scope['path']",
            "def f(scope): return scope.get('path', '')",
        ):
            with self.subTest(source=source):
                self.assertEqual({function for function, _ in raw_path_reads(source)}, {"f"})
        self.assertEqual(raw_path_reads("def f(request): return request.path_info"), set())

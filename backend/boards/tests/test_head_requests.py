"""A HEAD request is the GET of the same URL without a body.

Registry Rule 15 in ``docs/development/security-invariants.md``:
``visiban.middleware.HeadAsGetMiddleware`` hands every view the GET, so a HEAD
reads what a GET reads and changes nothing. The routes come from the URLconf,
so a route added later is covered without an edit here, except that an action
serving both a read and a write from one handler must also get a valid write
body in ``WRITE_BODIES`` (the failing test names it).
"""

import json
import re
from unittest import mock

from django.apps import apps
from django.conf import settings
from django.contrib.auth.models import AnonymousUser
from django.core import checks
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import transaction
from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from django.urls import get_resolver, resolve
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from accounts.checks import check_head_as_get_middleware_installed
from accounts.models import PersonalAccessToken, SiteSetting, User
from accounts.tests.test_auth_entry_points import _walk, sample_path
from boards.models import (
    Board, BoardInviteLink, BoardMembership, Card, Column, SavedFilter, Swimlane,
)
from groups.models import Group, GroupInviteLink, GroupMembership
from visiban.middleware import HeadAsGetMiddleware

HEAD_AS_GET = "visiban.middleware.HeadAsGetMiddleware"
# A route whose regex ``sample_path`` cannot turn into a path.
SAMPLE_PATHS = {r"^api/v(?!1/)[\w]+/": "/api/v2/"}
WRITE_METHODS = ("post", "put", "patch", "delete")

_BOARD = "/api/v1/boards/{pk}/"
_CARD = "/api/v1/boards/{board_pk}/cards/{pk}/"
_GROUP = "/api/v1/groups/{pk}/"
_BOARD_JOIN = "/api/v1/boards/join/{token}/"
_GROUP_JOIN = "/api/v1/groups/join/{token}/"

# Views that answer every method with one fixed error and write nothing.
FIXED_ANSWER_VIEWS = ("UnsupportedVersionView", "ApiNotFoundView")

# URL -> a body its write accepts, for every action whose one handler serves
# both GET and a write. The POST is run too, so a body that stops being valid
# fails here instead of quietly proving nothing.
WRITE_BODIES = {
    _BOARD + "invite-links/": lambda world: {"role": "viewer", "expiry_days": 7},
    _BOARD + "saved-filters/": lambda world: {"name": "new filter", "state_json": {}},
    _CARD + "attachments/": lambda world: {"file": SimpleUploadedFile("a.txt", b"text", "text/plain")},
    _CARD + "checklist/": lambda world: {"text": "new item"},
    _CARD + "comments/": lambda world: {"body": "new comment"},
    _CARD + "relations/": lambda world: {"to_card": world.other_card.pk, "direction": "relates_to"},
    _GROUP + "boards/": lambda world: {"name": "New board"},
    _GROUP + "labels/": lambda world: {"name": "new label", "color": "#123456"},
    _GROUP + "invite-links/": lambda world: {"role": "viewer"},
}


class World:
    """One board and one group, with an owner who administers both."""

    def __init__(self):
        self.owner = User.objects.create_user("head-owner", "head-owner@example.com", "Str0ng-pass-3560")
        self.group = Group.objects.create(name="Head group", owner=self.owner)
        GroupMembership.objects.create(group=self.group, user=self.owner, role=GroupMembership.Role.ADMIN)
        self.board = Board.objects.create(name="Head board", owner=self.owner)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=BoardMembership.Role.ADMIN)
        column = Column.objects.create(board=self.board, name="To do", position=0)
        lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.card, self.other_card = (
            Card.objects.create(
                board=self.board, column=column, swimlane=lane, title=title, position=n, created_by=self.owner
            )
            for n, title in enumerate(("Card", "Other card"))
        )
        _, self.board_token = BoardInviteLink.generate(board=self.board, created_by=self.owner)
        _, self.group_token = GroupInviteLink.generate(group=self.group, created_by=self.owner)


def run_rolled_back(function):
    """Run *function* and undo what it wrote."""
    with transaction.atomic():
        result = function()
        transaction.set_rollback(True)
    return result


def view_name(callback):
    return getattr(getattr(callback, "cls", None), "__name__", "")


def shared_handler_urls():
    """URL templates whose GET and a write method are served by one handler."""
    found = set()
    for route, pattern in _walk(get_resolver().url_patterns):
        callback = pattern.callback
        # A viewset maps methods to action names; a class view defines them.
        handlers = getattr(callback, "actions", None)
        if not handlers:
            view = getattr(callback, "cls", None) or getattr(callback, "view_class", None)
            handlers = {m: getattr(view, m, None) for m in ("get", *WRITE_METHODS)}
        read = handlers.get("get")
        shared = read is not None and any(handlers.get(m) == read for m in WRITE_METHODS)
        # DRF's ``.json`` twins of the same routes, and the two views that answer
        # every method with one fixed error.
        if shared and "(?P<format>" not in route and "drf_format_suffix" not in route \
                and view_name(callback) not in FIXED_ANSWER_VIEWS:
            found.add("/" + re.sub(r"\(\?P<(\w+)>[^)]*\)", r"{\1}", route).replace("^", "").replace("$", ""))
    return found


def stored_rows():
    """Every row of every board and group model, for a before/after comparison."""
    return {
        model._meta.label: sorted(map(repr, model._base_manager.values_list()))
        for app in ("boards", "groups")
        for model in apps.get_app_config(app).get_models()
    }


def send(client, method, url, body):
    if any(isinstance(value, SimpleUploadedFile) for value in body.values()):
        return client.generic(method, url, encode_multipart(BOUNDARY, body), MULTIPART_CONTENT)
    return client.generic(method, url, json.dumps(body), "application/json")


class HeadOnSharedHandlersTests(TestCase):
    """Actions that answer GET and a write from one handler."""

    @classmethod
    def setUpTestData(cls):
        cls.world = World()
        cls.user = cls.world.owner

    def setUp(self):
        self.client = self._session_client()

    def _session_client(self):
        client = APIClient(enforce_csrf_checks=True)
        client.force_login(self.user)
        return client

    def _token_client(self, scopes):
        _, raw = PersonalAccessToken.generate(user=self.user, name="t", scopes=scopes)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
        return client

    def _drf_token_client(self):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Token {Token.objects.create(user=self.user).key}")
        return client

    def _url(self, template):
        pk = self.world.card.pk if template.startswith(_CARD) else (
            self.world.group.pk if template.startswith(_GROUP) else self.world.board.pk
        )
        return template.format(board_pk=self.world.board.pk, pk=pk)

    def test_every_shared_handler_has_a_write_body(self):
        self.assertEqual(shared_handler_urls(), set(WRITE_BODIES))

    def test_the_write_bodies_are_accepted_by_a_write(self):
        client = self._token_client(["read", "write"])
        for template, body in WRITE_BODIES.items():
            with self.subTest(url=template):
                before = stored_rows()

                def write(template=template, body=body, before=before):
                    response = send(client, "POST", self._url(template), body(self.world))
                    return response, stored_rows() != before

                response, changed = run_rolled_back(write)
                self.assertIn(response.status_code, (200, 201), getattr(response, "data", None))
                self.assertTrue(changed)

    def test_head_answers_like_get_and_changes_nothing(self):
        clients = {
            "read token": self._token_client(["read"]),
            "read and write token": self._token_client(["read", "write"]),
            "session": self.client,
            "auth token": self._drf_token_client(),
        }
        for name, client in clients.items():
            for template, body in WRITE_BODIES.items():
                with self.subTest(credential=name, url=template):
                    url = self._url(template)
                    before = stored_rows()
                    head = send(client, "HEAD", url, body(self.world))
                    self.assertEqual(stored_rows(), before)
                    get = client.get(url)
                    self.assertEqual((get.status_code, head.status_code), (200, 200))
                    self.assertEqual(head.content, b"")
                    self.assertEqual(head["Content-Type"], get["Content-Type"])
                    self.assertEqual(head["Content-Length"], get["Content-Length"])

    def test_options_changes_nothing(self):
        client = self._token_client(["read"])
        for template, body in WRITE_BODIES.items():
            with self.subTest(url=template):
                before = stored_rows()
                response = send(client, "OPTIONS", self._url(template), body(self.world))
                self.assertEqual(response.status_code, 200)
                self.assertEqual(stored_rows(), before)

    def test_a_read_token_cannot_write(self):
        client = self._token_client(["read"])
        before = SavedFilter.objects.count()
        response = client.post(self._url(_BOARD + "saved-filters/"), {"name": "x"}, format="json")
        self.assertEqual(response.status_code, 403)
        self.assertEqual(SavedFilter.objects.count(), before)

    def test_head_needs_the_read_scope(self):
        response = self._token_client(["write"]).head(self._url(_BOARD + "saved-filters/"))
        self.assertEqual(response.status_code, 403)

    def test_anonymous_head_on_the_join_previews_answers_like_get(self):
        for template, token in ((_BOARD_JOIN, self.world.board_token), (_GROUP_JOIN, self.world.group_token)):
            with self.subTest(url=template):
                url = template.format(token=token)
                before = stored_rows()
                get, head = APIClient().get(url), APIClient().head(url)
                self.assertEqual((get.status_code, head.status_code), (200, 200))
                self.assertEqual(head.content, b"")
                self.assertEqual(stored_rows(), before)

    @override_settings(DEMO_MODE=True)
    def test_head_changes_nothing_in_demo_mode(self):
        self._assert_saved_filter_head_reads()

    def test_head_changes_nothing_in_maintenance_mode(self):
        site = SiteSetting.get()
        site.maintenance_mode = True
        site.save()
        self._assert_saved_filter_head_reads()

    def _assert_saved_filter_head_reads(self):
        before = stored_rows()
        url = self._url(_BOARD + "saved-filters/")
        response = send(self.client, "HEAD", url, {"name": "new filter", "state_json": {}})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(stored_rows(), before)


class HeadReachesEveryRouteAsGetTests(TestCase):
    """Every route the URLconf knows, DRF or not, is handed the GET."""

    def test_every_route_is_handed_a_get(self):
        seen = []

        def record(middleware, request, view_func, view_args, view_kwargs):
            seen.append((request.method, request.META["REQUEST_METHOD"]))
            return HttpResponse(status=204)

        # The CSRF middleware's view hook runs just before the view would.
        with mock.patch("django.middleware.csrf.CsrfViewMiddleware.process_view", record):
            routes = [route for route, _ in _walk(get_resolver().url_patterns)]
            self.assertGreater(len(routes), 100)
            for route in routes:
                with self.subTest(route=route):
                    seen.clear()
                    path = SAMPLE_PATHS.get(route) or sample_path(route)
                    resolve(path)
                    self.client.head(path)
                    self.assertEqual(seen, [("GET", "HEAD")])


class HeadAsGetMiddlewareTests(SimpleTestCase):
    def _method_seen(self, method):
        request = RequestFactory().generic(method, "/")
        request.user = AnonymousUser()
        return HeadAsGetMiddleware(lambda r: r.method)(request)

    def test_only_head_is_mapped(self):
        self.assertEqual(self._method_seen("HEAD"), "GET")
        self.assertEqual(self._method_seen("head"), "GET")
        for method in ("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE"):
            with self.subTest(method=method):
                self.assertEqual(self._method_seen(method), method)


class _SubclassedHeadAsGet(HeadAsGetMiddleware):
    pass


class HeadAsGetMiddlewareInstalledCheckTests(SimpleTestCase):
    def _errors(self, middleware):
        with override_settings(MIDDLEWARE=middleware):
            return [error.id for error in check_head_as_get_middleware_installed(None)]

    def test_project_settings_pass(self):
        self.assertEqual(check_head_as_get_middleware_installed(None), [])
        self.assertIn(check_head_as_get_middleware_installed, checks.registry.registry.get_checks())

    def test_dropping_the_middleware_fails(self):
        without = [m for m in settings.MIDDLEWARE if m != HEAD_AS_GET]
        self.assertEqual(self._errors(without), ["accounts.E011"])
        self.assertEqual(self._errors([]), ["accounts.E011"])

    def test_placing_it_after_a_middleware_that_reads_the_method_fails(self):
        without = [m for m in settings.MIDDLEWARE if m != HEAD_AS_GET]
        for reader in (
            "visiban.middleware.DemoModeMiddleware",
            "django.middleware.csrf.CsrfViewMiddleware",
            "visiban.middleware.MaintenanceModeMiddleware",
            "visiban.middleware.PendingAccountActionMiddleware",
        ):
            with self.subTest(reader=reader):
                others = [m for m in without if m == reader]
                self.assertEqual(self._errors([*others, HEAD_AS_GET]), ["accounts.E011"])

    def test_a_subclass_counts(self):
        dotted = f"{__name__}._SubclassedHeadAsGet"
        middleware = [dotted if m == HEAD_AS_GET else m for m in settings.MIDDLEWARE]
        self.assertEqual(self._errors(middleware), [])

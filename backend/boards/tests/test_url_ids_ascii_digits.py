"""Ids in URLs are ASCII digits (``[0-9]``), never ``\\d``.

In a Python string pattern ``\\d`` matches every Unicode decimal digit, and
``int()`` reads them too, so one resource would answer under many spellings of
its id while the proxies' own ``[0-9]`` routes see only one of them. Every
route therefore spells the class out, and any other digit is a 404.
"""
import re
from urllib.parse import quote

from django.test import SimpleTestCase, TestCase
from django.urls import get_resolver
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Column, Swimlane
from boards.routing import websocket_urlpatterns as board_ws
from groups.models import Group, GroupMembership
from groups.routing import websocket_urlpatterns as group_ws

ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩"
FULL_WIDTH_DIGITS = "０１２３４５６７８９"


def other_digits(number, digits):
    return "".join(digits[int(d)] for d in str(number))


def route_regexes(patterns):
    """Every regex in a URLconf, the routers' generated ones included."""
    for entry in patterns:
        yield entry.pattern.regex.pattern
        yield from route_regexes(getattr(entry, "url_patterns", ()))


def unicode_digit_routes(patterns):
    return sorted({r for r in route_regexes(patterns) if re.search(r"(?<!\\)(?:\\\\)*\\d", r)})


class RoutePatternTests(SimpleTestCase):
    def test_no_http_route_uses_the_unicode_digit_class(self):
        patterns = get_resolver().url_patterns
        # The scan must really reach the nested API routers.
        self.assertTrue(any("attachment_pk" in r for r in route_regexes(patterns)))
        self.assertEqual(unicode_digit_routes(patterns), [], "use [0-9] instead of \\d in this route")

    def test_no_websocket_route_uses_the_unicode_digit_class(self):
        self.assertEqual(unicode_digit_routes([*board_ws, *group_ws]), [], "use [0-9] instead of \\d in this route")

    def test_scan_reports_a_route_that_uses_it(self):
        from django.urls import include, path, re_path

        def view(request):
            """Never called; the route is only scanned."""

        nested = [path("x/", include([re_path(r"^boards/(?P<pk>\d+)/$", view)]))]
        self.assertEqual(unicode_digit_routes(nested), [r"^boards/(?P<pk>\d+)/$"])
        self.assertEqual(unicode_digit_routes([re_path(r"^boards/(?P<pk>[0-9]+)/$", view)]), [])

    def test_websocket_routes_accept_ascii_ids_only(self):
        for routes, kind in ((board_ws, "boards"), (group_ws, "groups")):
            with self.subTest(route=kind):
                self.assertIsNotNone(routes[0].pattern.match(f"ws/{kind}/12/"))
                for digits in (ARABIC_INDIC_DIGITS, FULL_WIDTH_DIGITS):
                    self.assertIsNone(routes[0].pattern.match(f"ws/{kind}/{other_digits(12, digits)}/"))


class IdSpellingTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user(username="reader", password="pw", email="reader@example.com")
        cls.board = Board.objects.create(name="Board", owner=cls.user)
        BoardMembership.objects.get_or_create(
            board=cls.board, user=cls.user, defaults={"role": BoardMembership.Role.ADMIN}
        )
        cls.column = Column.objects.create(board=cls.board, name="Backlog", position=0)
        Swimlane.objects.create(board=cls.board, name="General", position=0)
        cls.group = Group.objects.create(name="Group", owner=cls.user)
        GroupMembership.objects.get_or_create(
            group=cls.group, user=cls.user, defaults={"role": GroupMembership.Role.ADMIN}
        )

    def test_only_the_ascii_spelling_of_an_id_is_found(self):
        client = APIClient()
        client.force_authenticate(self.user)
        templates = {
            "/api/v1/boards/{}/": self.board.pk,
            "/api/v1/boards/{}/summary/": self.board.pk,
            "/api/v1/boards/{}/columns/": self.board.pk,
            f"/api/v1/boards/{self.board.pk}/columns/{{}}/": self.column.pk,
            "/api/v1/boards/{}/webhooks/": self.board.pk,
            "/api/v1/groups/{}/": self.group.pk,
        }
        for template, pk in templates.items():
            with self.subTest(url=template):
                # Found, whatever the view then decides (webhooks ask for more than a role).
                self.assertNotEqual(client.get(template.format(pk)).status_code, 404)
                for digits in (ARABIC_INDIC_DIGITS, FULL_WIDTH_DIGITS):
                    url = template.format(quote(other_digits(pk, digits)))
                    self.assertEqual(client.get(url).status_code, 404, url)

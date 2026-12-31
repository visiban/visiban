"""An ``@extend_schema`` action must not keep its last request alive (#3007).

drf-spectacular passes a schema *class* through the action's init kwargs, and
DRF's ``ViewInspector.__set__`` then assigned ``view`` on that class, so every
decorated action pinned its last view, request and response for the life of the
process. On ``/boards/{id}/full/`` that was ~107,000 objects that every later
full garbage collection walked, which made each pause longer and contributed to the nightly
load test's tail. See
``visiban/schema_view_ref.py`` and ``docs/development/nightly-load-test-card-search-history.md``.
"""

import gc
import inspect
import textwrap
import weakref

from django.test import SimpleTestCase, TestCase
from drf_spectacular.utils import extend_schema
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.test import APIClient, APIRequestFactory

from accounts.models import User
from boards.models import Board, BoardMembership, Column, Swimlane
from boards.views.boards import BoardViewSet
from visiban import schema_view_ref


class _Decorated(viewsets.ViewSet):
    authentication_classes = []
    permission_classes = []

    @extend_schema(summary="decorated")
    @action(detail=False, methods=["get"])
    def ping(self, request):
        return Response({"ok": True})


def _unpin(schema_class):
    """Drop a view the counterfactual pinned on *schema_class*, so it does not leak into other tests."""
    if "view" in vars(schema_class):
        delattr(schema_class, "view")


def _serve_once():
    """Serve one request through the decorated action; return a weakref to its view."""
    holder = {}

    class _Probe(_Decorated):
        def finalize_response(self, request, response, *args, **kwargs):
            holder["view"] = weakref.ref(self)
            return super().finalize_response(request, response, *args, **kwargs)

    view = _Probe.as_view({"get": "ping"}, **_Decorated.ping.kwargs)
    response = view(APIRequestFactory().get("/ping/"))
    assert response.status_code == 200
    return holder["view"]


class SchemaClassDoesNotPinViewTests(SimpleTestCase):
    def test_action_kwargs_carry_a_schema_class(self):
        # The premise: if drf-spectacular ever passes an instance instead, the
        # patch's class branch is dead and this file needs a fresh look.
        self.assertIsInstance(_Decorated.ping.kwargs["schema"], type)

    def test_view_is_freed_after_the_request(self):
        ref = _serve_once()
        gc.collect()
        self.assertIsNone(ref(), "the decorated action's schema class still references its last view")
        self.assertNotIn("view", vars(_Decorated.ping.kwargs["schema"]))

    def test_without_the_patch_the_view_is_pinned(self):
        # Counterfactual: DRF's own __set__ pins the view on the class. Proves the
        # test above can fail.
        schema_view_ref.uninstall()
        try:
            ref = _serve_once()
            gc.collect()
            self.assertIsNotNone(ref())
        finally:
            schema_view_ref.install()
            _unpin(_Decorated.ping.kwargs["schema"])

    def test_a_schema_instance_still_gets_its_view(self):
        # Only the class branch changed: an instance passed as ``schema=`` is
        # bound to this view, as DRF does, and view.schema resolves to it.
        inspector = _Decorated.ping.kwargs["schema"]()
        view = _Decorated(schema=inspector)
        self.assertIs(view.schema, inspector)
        self.assertIs(inspector.view, view)

    def test_absent_schema_is_a_no_op(self):
        # schema=None: recorded, nothing bound, no AttributeError.
        view = _Decorated(schema=None)
        self.assertIsNone(view.schema)


class BoardFullDoesNotOutliveItsRequestTests(TestCase):
    """The endpoint the nightly measured: /full/ is decorated with @extend_schema."""

    def setUp(self):
        self.user = User.objects.create_user(username="full3007", password="pass")
        self.board = Board.objects.create(name="Leak Board", owner=self.user)
        BoardMembership.objects.create(board=self.board, user=self.user, role=BoardMembership.Role.ADMIN)
        Column.objects.create(board=self.board, name="Backlog", position=0)
        Swimlane.objects.create(board=self.board, name="General", position=0)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_no_board_viewset_survives_the_request(self):
        # Compared against a baseline, not zero, so a BoardViewSet some other test in
        # this process still holds cannot make this order-dependent.
        gc.collect()
        before = sum(1 for o in gc.get_objects() if type(o) is BoardViewSet)
        response = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(response.status_code, 200)
        del response
        gc.collect()
        after = sum(1 for o in gc.get_objects() if type(o) is BoardViewSet)
        self.assertEqual(after, before, "a BoardViewSet (and its response) outlived the request")

    def test_without_the_patch_a_board_viewset_survives(self):
        # Counterfactual on the real endpoint: proves the test above can fail.
        schema_class = BoardViewSet.full.kwargs["schema"]
        gc.collect()
        before = sum(1 for o in gc.get_objects() if type(o) is BoardViewSet)
        schema_view_ref.uninstall()
        try:
            self.assertEqual(self.client.get(f"/api/v1/boards/{self.board.id}/full/").status_code, 200)
            gc.collect()
            after = sum(1 for o in gc.get_objects() if type(o) is BoardViewSet)
            self.assertGreater(after, before)
        finally:
            schema_view_ref.install()
            _unpin(schema_class)


# The statements of DRF 3.18.3's ``ViewInspector.__set__`` (no ``def`` line) that
# ``schema_view_ref._set_without_class_reference`` copies and then narrows.
_DRF_SET_BODY = """\
self.instance_schemas[instance] = other
if other is not None:
    other.view = instance
"""


def _set_body(source):
    """The statements of a dedented ``def``, without its signature line."""
    lines = textwrap.dedent(source).strip().splitlines()
    return textwrap.dedent("\n".join(lines[1:])).strip()


class DrfOriginalSetStillMatchesTests(SimpleTestCase):
    def test_drf_set_body_is_the_one_the_patch_copies(self):
        self.assertEqual(
            _set_body(inspect.getsource(schema_view_ref._ORIGINAL_SET)),
            _DRF_SET_BODY.strip(),
            "A djangorestframework bump changed ViewInspector.__set__ (pinned "
            "==3.18.3). Re-read visiban/schema_view_ref.py: its "
            "_set_without_class_reference copies this body and must follow it.",
        )

    def test_comparison_detects_a_drifted_body(self):
        drifted = (
            "def __set__(self, instance, other):\n"
            "    self.instance_schemas[instance] = other\n"
            "    if other is not None:\n"
            "        other.view = weakref.proxy(instance)\n"
        )
        self.assertNotEqual(_set_body(drifted), _DRF_SET_BODY.strip())

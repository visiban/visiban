"""``GET /api/v1/boards/{id}/relations/``: a board's relations as edges (#1387).

Same-board and live at both ends, ids only, any role. Share links get nothing.
"""

from unittest.mock import patch

import jsonschema
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from drf_spectacular.generators import SchemaGenerator
from rest_framework.test import APIClient

from boards.models import BoardMembership, Card, CardRelation
from boards.services import board_relations
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.tests.test_move_schema_contract import _openapi3_nullable_to_jsonschema

BLOCKS = CardRelation.Type.BLOCKS
RELATES = CardRelation.Type.RELATES_TO


class BoardRelationsTests(TestCase):
    def setUp(self):
        self.owner = _make_user()
        self.board = _make_board(self.owner)
        self.column = _make_column(self.board)
        self.lane = _make_swimlane(self.board)
        self.a, self.b, self.c = (self._card(t) for t in "ABC")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def _card(self, title):
        return _make_card(self.column, self.lane, title=title)

    def _link(self, a, b, kind=BLOCKS):
        return CardRelation.objects.create(from_card=a, to_card=b, relation_type=kind)

    def _get(self, client=None):
        return (client or self.client).get(f"/api/v1/boards/{self.board.pk}/relations/")

    def _ids(self):
        return [r["id"] for r in self._get().json()["results"]]

    # -- shape --------------------------------------------------------------

    def test_a_board_with_no_relations_is_empty_not_an_error(self):
        resp = self._get()
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"results": [], "total": 0, "truncated": False})

    def test_exact_shape_for_both_types(self):
        blocks = self._link(self.a, self.b)
        relates = self._link(self.a, self.c, RELATES)
        self.assertEqual(self._get().json(), {
            "results": [
                {"id": blocks.pk, "relation_type": "blocks", "from_card": self.a.pk, "to_card": self.b.pk},
                {"id": relates.pk, "relation_type": "relates_to", "from_card": self.a.pk, "to_card": self.c.pk},
            ],
            "total": 2,
            "truncated": False,
        })

    def test_live_response_matches_the_published_schema(self):
        self._link(self.a, self.b)
        schema = SchemaGenerator().get_schema(request=None, public=True)
        op = schema["paths"]["/api/v1/boards/{id}/relations/"]["get"]
        self.assertEqual(op["operationId"], "api_v1_boards_relations_list")
        self.assertIn("404", op["responses"])
        body = op["responses"]["200"]["content"]["application/json"]["schema"]
        jsonschema.validate(
            self._get().json(),
            _openapi3_nullable_to_jsonschema({**body, "components": schema["components"]}),
        )

    def test_a_three_card_loop_returns_all_three_relations(self):
        rows = {self._link(self.a, self.b).pk, self._link(self.b, self.c).pk, self._link(self.c, self.a).pk}
        self.assertEqual(set(self._ids()), rows)

    # -- which rows ---------------------------------------------------------

    def test_a_cross_board_row_never_appears_from_either_board(self):
        # The API refuses these; only a direct write can plant one (#2229).
        other = _make_board(self.owner, name="Other")
        foreign = _make_card(_make_column(other), _make_swimlane(other), title="Foreign")
        self._link(self.a, foreign)
        self._link(foreign, self.b)
        mine = self._link(self.a, self.b)
        self.assertEqual(self._ids(), [mine.pk])
        self.assertEqual(self._get().json()["total"], 1)
        self.assertEqual(self.client.get(f"/api/v1/boards/{other.pk}/relations/").json()["results"], [])

    def test_an_archived_card_at_either_end_drops_the_relation(self):
        kept = self._link(self.a, self.b)
        self._link(self.c, self.a)
        self._link(self.b, self.c)
        Card.objects.filter(pk=self.c.pk).update(archived_at=timezone.now())
        self.assertEqual(self._ids(), [kept.pk])

    # -- order and limit ----------------------------------------------------

    def test_blocks_first_then_newest_first(self):
        r1 = self._link(self.a, self.b, RELATES)
        b1 = self._link(self.a, self.b)
        r2 = self._link(self.a, self.c, RELATES)
        b2 = self._link(self.b, self.c)
        self.assertEqual(self._ids(), [b2.pk, b1.pk, r2.pk, r1.pk])

    def _fill(self, n):
        cards = [self.a, self.b, self.c, *(self._card(f"N{i}") for i in range(30))]
        pairs = [(x, y) for i, x in enumerate(cards) for y in cards[i + 1:]][:n]
        CardRelation.objects.bulk_create([CardRelation(from_card=x, to_card=y, relation_type=RELATES) for x, y in pairs])

    def test_limit_is_500(self):
        self.assertEqual(board_relations.BOARD_RELATIONS_LIMIT, 500)

    def test_500_relations_are_whole_and_501_are_cut(self):
        self._fill(500)
        with CaptureQueriesContext(connection) as whole:
            body = self._get().json()
        self.assertEqual((len(body["results"]), body["total"], body["truncated"]), (500, 500, False))
        # One more, the oldest type rank aside: a new Blocks row must survive the cut.
        newest = self._link(self.c, self.a)
        with CaptureQueriesContext(connection) as cut:
            body = self._get().json()
        self.assertEqual((len(body["results"]), body["total"], body["truncated"]), (500, 501, True))
        self.assertEqual(body["results"][0]["id"], newest.pk)
        # The COUNT is paid only past the limit.
        self.assertEqual(len(cut), len(whole) + 1)

    def test_the_cut_keeps_the_newest_of_a_type(self):
        old, mid, new = self._link(self.a, self.b), self._link(self.b, self.c), self._link(self.a, self.c)
        with patch.object(board_relations, "BOARD_RELATIONS_LIMIT", 2):
            body = self._get().json()
        self.assertEqual([r["id"] for r in body["results"]], [new.pk, mid.pk])
        self.assertNotIn(old.pk, [r["id"] for r in body["results"]])
        self.assertEqual(body["total"], 3)

    # -- access -------------------------------------------------------------

    def test_every_board_role_may_read(self):
        row = self._link(self.a, self.b)
        for role in BoardMembership.Role.values:
            with self.subTest(role=role):
                user = _make_user()
                BoardMembership.objects.create(board=self.board, user=user, role=role)
                client = APIClient()
                client.force_authenticate(user)
                resp = self._get(client)
                self.assertEqual(resp.status_code, 200)
                self.assertEqual([r["id"] for r in resp.json()["results"]], [row.pk])

    def test_a_non_member_gets_the_same_404_as_a_missing_board(self):
        client = APIClient()
        client.force_authenticate(_make_user())
        resp = self._get(client)
        missing = client.get("/api/v1/boards/99999999/relations/")
        self.assertEqual((resp.status_code, missing.status_code), (404, 404))
        self.assertEqual(resp.json(), missing.json())

    def test_anonymous_is_refused(self):
        self.assertIn(self._get(APIClient()).status_code, (401, 403))

    def test_an_account_that_must_change_its_password_or_username_is_refused(self):
        # The action must not pass permission_classes=, which would drop these gates.
        for flag in ("must_change_password", "must_change_username"):
            with self.subTest(flag=flag):
                user = _make_user(**{flag: True})
                BoardMembership.objects.create(board=self.board, user=user, role=BoardMembership.Role.ADMIN)
                client = APIClient()
                client.force_authenticate(user)
                self.assertEqual(self._get(client).status_code, 403)

    def test_writes_are_not_allowed(self):
        self.assertEqual(self.client.post(f"/api/v1/boards/{self.board.pk}/relations/", {}).status_code, 405)

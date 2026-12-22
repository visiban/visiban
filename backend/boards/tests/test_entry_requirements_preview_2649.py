"""Entry-requirements save preview (#2649).

POST .../columns/{id}/entry-requirements-preview/ takes the PUT's body, saves
nothing, and counts the cards in the column before this one that the proposed
requirements would hold back, with the evaluator's lane scoping.
"""

from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext

from boards.models import (
    Board, BoardMembership, Card, Column, ColumnEntryRequirement, CustomFieldDefinition,
    CustomFieldSet, CustomFieldValue, SwimlaneTrackException,
)

from .test_entry_requirements_1923 import _Fixture

AMOUNT_GT = "50000"


class PreviewTests(_Fixture):
    def _preview(self, user, data, column=None):
        url = f"/api/v1/boards/{self.board.pk}/columns/{(column or self.dst).pk}/entry-requirements-preview/"
        return self._client(user).post(url, data, format="json")

    def _body(self, mode="block", operator="gt", operand=AMOUNT_GT, field=None):
        return {"entry_enforcement": mode, "requirements": [
            {"field_uid": (field or self.amount).uid, "operator": operator, "operand": operand},
        ]}

    def _card(self, title, lane=None, amount=None, column=None):
        card = Card.objects.create(
            board=self.board, column=column or self.src, swimlane=lane or self.lane, title=title,
            created_by=self.admin, position=0,
        )
        if amount is not None:
            CustomFieldValue.objects.create(card=card, field_definition=self.amount, value=amount)
        return card

    def test_counts_unmet_cards_in_the_column_before(self):
        CustomFieldValue.objects.create(card=self.card, field_definition=self.amount, value="10")
        self._card("Big", amount="90000")
        self._card("Empty")
        self._card("Already in", column=self.dst)  # not waiting to enter
        archived = self._card("Archived")
        Card.objects.filter(pk=archived.pk).update(archived_at="2026-01-01T00:00:00Z")
        resp = self._preview(self.admin, self._body())
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json(), {
            "source_column": {"id": self.src.pk, "name": "Discovery"},
            "cards": 2, "newly_blocked": 2,
        })

    def test_saves_nothing(self):
        res = self._preview(self.admin, self._body())
        self.assertEqual(res.status_code, 200)
        self.assertFalse(ColumnEntryRequirement.objects.exists())
        self.dst.refresh_from_db()
        self.assertIsNone(self.dst.entry_enforcement)

    def test_warn_and_off_never_newly_block(self):
        body = self._preview(self.admin, self._body(mode="warn")).json()
        self.assertEqual((body["cards"], body["newly_blocked"]), (1, 0))
        body = self._preview(self.admin, self._body(mode=None)).json()
        self.assertEqual((body["cards"], body["newly_blocked"]), (0, 0))

    def test_newly_blocked_excludes_cards_the_saved_block_already_holds(self):
        self._require("block")  # saved: Amount > 50000, Block
        self._card("Mid", amount="60000")  # meets today, fails the stricter rule
        body = self._preview(self.admin, self._body(operand="70000")).json()
        self.assertEqual((body["cards"], body["newly_blocked"]), (2, 1))
        # Saved in Warn: every unmet card is newly blocked by a Block save.
        Column.objects.filter(pk=self.dst.pk).update(entry_enforcement="warn")
        body = self._preview(self.admin, self._body(operand="70000")).json()
        self.assertEqual((body["cards"], body["newly_blocked"]), (2, 2))

    def test_lane_scoping_matches_the_evaluator(self):
        field_set = CustomFieldSet.objects.create(board=self.board, name="MEDDIC", scope="swimlanes")
        field_set.swimlanes.add(self.lane)
        CustomFieldDefinition.objects.filter(pk=self.amount.pk).update(field_set=field_set)
        self._card("SMB", lane=self.other_lane)  # out of scope: never counted
        body = self._preview(self.admin, self._body()).json()
        self.assertEqual(body["cards"], 1)

    def test_set_complete_and_dimension_lane_na(self):
        field_set = CustomFieldSet.objects.create(board=self.board, name="Qual")
        champ = CustomFieldDefinition.objects.create(
            board=self.board, name="Champion", field_type="text", position=1, field_set=field_set,
        )
        dim = CustomFieldDefinition.objects.create(
            board=self.board, name="Legal", field_type="dropdown", position=2, is_dimension=True,
            choices_json=["Open", "Done"], choice_resolutions={"Done": "satisfied"},
        )
        filled = self._card("Filled")
        CustomFieldValue.objects.create(card=filled, field_definition=champ, value="Pat")
        CustomFieldValue.objects.create(card=filled, field_definition=dim, value="Done")
        na_lane = self._card("N/A lane", lane=self.other_lane)
        CustomFieldValue.objects.create(card=na_lane, field_definition=champ, value="Sam")
        SwimlaneTrackException.objects.create(swimlane=self.other_lane, field_definition=dim)
        body = self._preview(self.admin, {"entry_enforcement": "hard", "requirements": [
            {"field_set_uid": field_set.uid, "operator": "set_complete"},
            {"field_uid": dim.uid, "operator": "satisfied"},
        ]}).json()
        # self.card has neither value; "Filled" meets both; "N/A lane" is N/A.
        self.assertEqual((body["cards"], body["newly_blocked"]), (1, 1))

    def test_first_column_has_no_source(self):
        body = self._preview(self.admin, self._body(), column=self.src).json()
        self.assertEqual(body, {"source_column": None, "cards": 0, "newly_blocked": 0})

    def test_query_count_does_not_grow_with_cards(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(self._preview(self.admin, self._body()).status_code, 200)
            return len(ctx.captured_queries)

        self._require("block")
        from boards.tests.query_budget import warm_maintenance_state
        warm_maintenance_state()  # row + fresh cache entry: the PATCH/POST/DELETE reads maintenance state (#2982)
        count()  # warm per-request caches (user, site settings)
        before = count()
        for i in range(6):
            self._card(f"More {i}", amount=str(i))
        self.assertEqual(count(), before)

    def test_invalid_body_is_the_puts_400(self):
        resp = self._preview(self.admin, {"requirements": [{"field_uid": "nope", "operator": "gt"}]})
        self.assertEqual(resp.status_code, 400)

    def test_admin_only(self):
        self.assertEqual(self._preview(self.member, self._body()).status_code, 403)
        self.assertEqual(self._preview(self.viewer, self._body()).status_code, 403)
        self.assertEqual(self._client(self.admin).post(
            f"/api/v1/boards/{self.board.pk}/columns/{self.dst.pk}/entry-requirements-preview/",
            [], format="json",
        ).status_code, 400)

    def test_column_of_another_board_is_404(self):
        other = Board.objects.create(name="Other", owner=self.admin)
        BoardMembership.objects.create(board=other, user=self.admin, role=BoardMembership.Role.ADMIN)
        foreign = Column.objects.create(board=other, name="X", position=1)
        self.assertEqual(self._preview(self.admin, self._body(), column=foreign).status_code, 404)

    def test_non_member_is_refused(self):
        from accounts.models import User

        outsider = User.objects.create_user(username="er_outsider", password="pass")
        # Exactly 404: a non-member must not learn the board exists.
        self.assertEqual(self._preview(outsider, self._body()).status_code, 404)

    def test_takes_no_row_locks(self):
        # A dry run: counting a large column must not hold FOR NO KEY UPDATE locks (or any FOR UPDATE).
        with CaptureQueriesContext(connection) as ctx:
            self.assertEqual(self._preview(self.admin, self._body()).status_code, 200)
        self.assertFalse([q["sql"] for q in ctx.captured_queries if "FOR " in q["sql"] and "UPDATE" in q["sql"]])

    def test_values_load_in_chunks(self):
        from boards.services import entry_requirements as svc

        before = self._preview(self.admin, self._body()).json()["cards"]
        self._card("Low", amount="10")
        self._card("High", amount="90000")
        self._card("Empty")
        whole = self._preview(self.admin, self._body()).json()
        with mock.patch.object(svc, "_VALUE_CHUNK", 1):
            chunked = self._preview(self.admin, self._body()).json()
        self.assertEqual(whole["cards"], before + 2)
        self.assertEqual(chunked, whole)

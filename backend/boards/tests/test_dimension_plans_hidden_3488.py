"""Turning Dimension off hides a field's card plans instead of deleting them (#3488).

``CardDimensionPlan``'s default manager carries the filter, so each surface that
shows a plan is asserted here with the field off and again with it back on, and
each path that must still reach a hidden row (cascades, ``SET_NULL``) is too.
MCP is covered in ``mcp_server/tests/test_mcp_dimension_plan_2704.py``.
"""

import datetime
import json
import threading
from unittest import mock, skipUnless

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection, connections, transaction
from django.db.models import Prefetch
from django.test import TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    BoardEvent, BoardMembership, Card, CardActivity, CardDimensionPlan, Column, CustomFieldDefinition,
    CustomFieldValue, Swimlane,
)
from boards.services import cards as card_services
from boards.services.custom_fields import lock_field_cards
from boards.tests.conftest import _make_board
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.views.import_export import BoardExportThrottle, BoardImportThrottle

# Not pure digits (#2866): ids and timestamps share the responses it is searched in.
_NEXT_ACTION = "Book pen-test 7319.58"
_TARGET = datetime.date(2031, 4, 17)
_RELOAD = {"card_ids": [], "reload": True}
HOLD_TIMEOUT = 10.0


class _Fixture:
    """One board, two dimensions, one planned and one unplanned card."""

    def build(self):
        patcher = mock.patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.admin = User.objects.create_user(username="admin3488", password="pass")
        self.owner = User.objects.create_user(username="planowner3488", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.board = _make_board(self.admin)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=BoardMembership.Role.MEMBER)
        self.column = Column.objects.create(board=self.board, name="Backlog", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.dim = self.dimension("Security", 0)
        self.sibling = self.dimension("Legal", 1)
        self.card = self.make_card("Planned", 0)
        self.bare = self.make_card("Unplanned", 1)
        CustomFieldValue.objects.create(card=self.card, field_definition=self.dim, value="Pending")
        self.plan = self.make_plan(self.card, owner=self.owner, target_date=_TARGET)

    def dimension(self, name, position):
        return CustomFieldDefinition.objects.create(
            board=self.board, name=name, field_type="dropdown", choices_json=["Pending", "Approved"],
            is_dimension=True, choice_resolutions={"Approved": "satisfied"}, position=position,
        )

    def make_card(self, title, position, **kwargs):
        return Card.objects.create(
            board=self.board, column=self.column, swimlane=self.lane, title=title,
            created_by=self.admin, position=position, **kwargs,
        )

    def make_plan(self, card, field=None, **kwargs):
        kwargs.setdefault("next_action", _NEXT_ACTION)
        return CardDimensionPlan.objects.create(
            card=card, field_definition=field or self.dim, updated_by=self.admin, **kwargs,
        )

    def switch(self, on, client=None):
        resp = (client or self.client).patch(
            f"/api/v1/boards/{self.board.pk}/custom-fields/{self.dim.pk}/", {"is_dimension": on}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        return resp

    def plan_url(self, card, field):
        return f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/dimension-plans/{field.pk}/"

    def version(self, card):
        return Card.objects.values_list("version", flat=True).get(pk=card.pk)


class HiddenPlanReaderTests(_Fixture, TestCase):
    def setUp(self):
        self.build()

    def shown(self):
        """The field ids planned on ``self.card`` per REST surface that shows plans."""
        base = f"/api/v1/boards/{self.board.pk}"
        full = self.client.get(f"{base}/full/").data
        listed = self.client.get("/api/v1/cards/", {"board": self.board.pk}).data["results"]
        rows = {
            "detail": self.client.get(f"{base}/cards/{self.card.pk}/").data,
            "full": next(c for c in full["cards"] if c["id"] == self.card.pk),
            "query": next(c for c in listed if c["id"] == self.card.pk),
        }
        return {name: [p["field_id"] for p in row["dimension_plans"]] for name, row in rows.items()}

    def export(self):
        with mock.patch.object(BoardExportThrottle, "allow_request", return_value=True):
            resp = self.client.get(f"/api/v1/boards/{self.board.pk}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        raw = b"".join(resp.streaming_content) if resp.streaming else resp.content
        return json.loads(raw)

    def exported_plans(self):
        return next(c for c in self.export()["cards"] if c["title"] == "Planned")["dimension_plans"]

    def test_off_hides_the_plan_everywhere_and_on_brings_the_same_row_back(self):
        before = CardDimensionPlan.all_objects.filter(pk=self.plan.pk).values().get()
        exported = self.exported_plans()
        self.assertEqual(exported["Security"]["next_action"], _NEXT_ACTION)
        everywhere = {name: [self.dim.pk] for name in ("detail", "full", "query")}
        self.assertEqual(self.shown(), everywhere)

        self.switch(False)
        self.assertEqual(self.shown(), {name: [] for name in everywhere})
        self.assertEqual(self.exported_plans(), {})
        # Kept whole: owner, next action, target date, editor and edit time.
        self.assertEqual(CardDimensionPlan.all_objects.filter(pk=self.plan.pk).values().get(), before)

        self.switch(True)
        self.assertEqual(self.shown(), everywhere)
        self.assertEqual(self.exported_plans(), exported)
        self.assertEqual(CardDimensionPlan.all_objects.filter(pk=self.plan.pk).values().get(), before)

    def test_related_managers_and_bare_prefetches_use_the_filter(self):
        self.switch(False)
        dim = CustomFieldDefinition.objects.get(pk=self.dim.pk)
        self.assertFalse(CardDimensionPlan.objects.exists())
        self.assertFalse(self.card.dimension_plans.exists())
        self.assertFalse(dim.dimension_plans.exists())
        for lookup in ("dimension_plans", Prefetch("dimension_plans", to_attr="parked")):
            card = Card.objects.prefetch_related(lookup).get(pk=self.card.pk)
            self.assertEqual(getattr(card, "parked", None) or list(card.dimension_plans.all()), [])
        self.assertEqual(CardDimensionPlan.all_objects.get().card_id, self.card.pk)

    def test_a_sibling_dimension_and_a_card_with_no_plan_are_untouched(self):
        self.make_plan(self.card, field=self.sibling, next_action="Keep")
        activity = CardActivity.objects.count()
        planned, bare = self.version(self.card), self.version(self.bare)
        self.switch(False)
        self.assertEqual(self.shown()["detail"], [self.sibling.pk])
        # Off touches no card at all: nothing on it was lost, so no history either.
        self.assertEqual((self.version(self.card), self.version(self.bare)), (planned, bare))
        self.switch(True)
        self.assertEqual(self.version(self.bare), bare)
        self.assertEqual(CardActivity.objects.count(), activity)

    def test_a_hidden_plan_cannot_be_written(self):
        self.switch(False)
        for body in ({"next_action": "Overwrite"}, {}):
            resp = self.client.put(self.plan_url(self.card, self.dim), body, format="json")
            self.assertEqual(resp.status_code, 404)
        self.assertEqual(CardDimensionPlan.all_objects.get().next_action, _NEXT_ACTION)

    def test_a_returned_plan_is_edited_in_place(self):
        """``update_or_create`` must find the returned row, not collide with it."""
        self.switch(False)
        self.switch(True)
        resp = self.client.put(self.plan_url(self.card, self.dim), {"next_action": "Next"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        row = CardDimensionPlan.all_objects.get()
        self.assertEqual((row.pk, row.next_action, row.owner_id), (self.plan.pk, "Next", None))

    def test_a_field_retyped_while_off_keeps_its_plans_hidden(self):
        CustomFieldValue.objects.all().delete()
        self.switch(False)
        url = f"/api/v1/boards/{self.board.pk}/custom-fields/{self.dim.pk}/"
        resp = self.client.patch(url, {"field_type": "text", "choices": []}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(self.shown()["detail"], [])
        self.assertTrue(CardDimensionPlan.all_objects.filter(pk=self.plan.pk).exists())

    def test_import_drops_a_plan_for_a_field_that_is_not_a_dimension(self):
        """A file cannot plant a hidden plan that would surface on turn-on."""
        payload = self.export()
        for field in payload["custom_fields"]:
            if field["name"] == "Security":
                field["is_dimension"], field["choice_resolutions"] = False, {}
        CardDimensionPlan.all_objects.all().delete()
        upload = SimpleUploadedFile("b.json", json.dumps(payload).encode(), content_type="application/json")
        with mock.patch.object(BoardImportThrottle, "allow_request", return_value=True):
            resp = self.client.post("/api/v1/boards/import/", {"file": upload, "name": "Copy"}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(Card.objects.filter(title="Planned").count(), 2)
        self.assertFalse(CardDimensionPlan.all_objects.exists())


class HiddenPlanCascadeTests(_Fixture, TestCase):
    """Deletes use the base manager, so a hidden plan never blocks or outlives one."""

    def setUp(self):
        self.build()
        self.switch(False)

    def test_deleting_the_field_removes_its_hidden_plans(self):
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/custom-fields/{self.dim.pk}/")
        self.assertEqual(resp.status_code, 204)
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_deleting_the_card_removes_its_hidden_plans(self):
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/")
        self.assertEqual(resp.status_code, 204)
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_deleting_the_board_removes_its_hidden_plans(self):
        self.board.delete()
        self.assertFalse(CardDimensionPlan.all_objects.exists())

    def test_deleting_the_owner_account_returns_the_plan_unassigned(self):
        self.owner.delete()
        self.switch(True)
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/")
        plan = resp.data["dimension_plans"][0]
        self.assertIsNone(plan["owner"])
        self.assertEqual(plan["next_action"], _NEXT_ACTION)

    def test_an_owner_who_left_the_board_is_still_on_the_returned_plan(self):
        """As for a visible plan: removing a member rewrites no plan."""
        membership = BoardMembership.objects.get(board=self.board, user=self.owner)
        resp = self.client.delete(f"/api/v1/boards/{self.board.pk}/members/{membership.user_id}/")
        self.assertEqual(resp.status_code, 204, getattr(resp, "data", None))
        self.switch(True)
        resp = self.client.get(f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/")
        self.assertEqual(resp.data["dimension_plans"][0]["owner"]["id"], self.owner.pk)


class PlanReturnRefreshTests(_Fixture, TestCase):
    """Turning Dimension on tells clients holding a card without its plan (#3488)."""

    def setUp(self):
        self.build()
        self.switch(False)
        BoardEvent.objects.all().delete()

    def events(self):
        return list(BoardEvent.objects.order_by("pk").values_list("event", "data"))

    def test_on_bumps_planned_cards_and_sends_one_reload_after_the_definition(self):
        self.make_hidden_plan(self.bare)
        third = self.make_card("Third", 2)
        cards = (self.card, self.bare, third)
        before = [self.version(c) for c in cards]
        stamps = list(Card.objects.order_by("pk").values_list("updated_at", flat=True))
        self.switch(True)
        self.assertEqual([self.version(c) - v for c, v in zip(cards, before)], [1, 1, 0])
        self.assertEqual(list(Card.objects.order_by("pk").values_list("updated_at", flat=True)), stamps)
        events = self.events()
        self.assertEqual([name for name, _ in events], ["custom_field.updated", "card.bulk_updated"])
        self.assertEqual(events[1][1], _RELOAD)

    def make_hidden_plan(self, card):
        return CardDimensionPlan.all_objects.create(card=card, field_definition=self.dim, next_action="Kept")

    def test_an_archived_planned_card_is_bumped_but_sends_no_reload(self):
        Card.objects.filter(pk=self.card.pk).update(archived_at=timezone.now())
        before = self.version(self.card)
        self.switch(True)
        self.assertEqual(self.version(self.card), before + 1)
        self.assertEqual([name for name, _ in self.events()], ["custom_field.updated"])

    def test_no_reload_without_plans_when_already_on_or_when_turning_off(self):
        self.switch(True)
        self.switch(True)
        before = self.version(self.card)
        BoardEvent.objects.all().delete()
        self.switch(True)
        self.switch(False)
        self.assertEqual(self.version(self.card), before)
        CardDimensionPlan.all_objects.all().delete()
        self.switch(True)
        self.assertEqual(self.version(self.card), before)
        self.assertEqual([name for name, _ in self.events()], ["custom_field.updated"] * 3)

    def test_a_refused_turn_on_changes_nothing(self):
        """The dimension pin pool is full, so the save under the locks is refused."""
        for i in range(3):
            pinned = self.dimension(f"Pinned {i}", 5 + i)
            CustomFieldDefinition.objects.filter(pk=pinned.pk).update(show_on_card=True)
        before = self.version(self.card)
        resp = self.client.patch(
            f"/api/v1/boards/{self.board.pk}/custom-fields/{self.dim.pk}/",
            {"is_dimension": True, "show_on_card": True}, format="json",
        )
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(self.version(self.card), before)
        self.assertEqual(self.events(), [])

    def test_lock_field_cards_selects_nothing_unless_asked(self):
        with self.assertNumQueries(0):
            self.assertEqual(lock_field_cards(board_id=self.board.pk, field_id=self.dim.pk), [])

    def test_lock_field_cards_is_scoped_to_the_board(self):
        other = _make_board(self.admin, name="Other")
        self.assertEqual(lock_field_cards(board_id=other.pk, field_id=self.dim.pk, planned=True), [])


class HiddenPlanQueryCountTests(_Fixture, TestCase):
    def setUp(self):
        self.build()

    def queries(self, on):
        with CaptureQueriesContext(connection) as ctx:
            self.switch(on)
        return len(ctx)

    def test_off_and_on_cost_the_same_for_one_and_two_hundred_planned_cards(self):
        self.queries(False)  # warm caches
        self.queries(True)
        few = (self.queries(False), self.queries(True))
        cards = Card.objects.bulk_create([
            Card(
                board=self.board, column=self.column, swimlane=self.lane, title=f"C{i}",
                created_by=self.admin, position=i + 10,
            )
            for i in range(200)
        ])
        CardDimensionPlan.objects.bulk_create([
            CardDimensionPlan(card=card, field_definition=self.dim, next_action="Go") for card in cards
        ])
        many = (self.queries(False), self.queries(True))
        self.assertEqual(many, few)
        self.assertEqual(CardDimensionPlan.objects.filter(field_definition=self.dim).count(), 201)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class TurnOnLockOrderTests(_Fixture, TransactionTestCase):
    def setUp(self):
        self.build()
        self.make_plan(self.card, field=self.sibling, next_action="Old")
        self.switch(False)

    def _thread(self, name, fn, results):
        def run():
            try:
                results[name] = fn().status_code
            except Exception as exc:  # surfaced by the caller's assertEqual
                results[name] = exc
            finally:
                connections.close_all()

        thread = threading.Thread(target=run, name=name)
        thread.start()
        return thread

    def _client(self):
        client = APIClient()
        client.force_authenticate(self.admin)
        return client

    def test_turn_on_queues_on_a_card_a_plan_write_holds(self):
        """Cards before the definition: the turn-on waits on the card, no deadlock.

        The plan write is paused holding the card. If the turn-on took the
        definition first, a plan write for the same field would close a cycle.
        """
        held, release, results = threading.Event(), threading.Event(), {}
        real = card_services.lock_card_for_write

        def hold(*args, **kwargs):
            locked = real(*args, **kwargs)
            if threading.current_thread().name == "plan":
                held.set()
                release.wait(HOLD_TIMEOUT)
            return locked

        # Patched once, here in the main thread: a patch inside a thread leaks.
        with mock.patch("boards.services.cards.lock_card_for_write", side_effect=hold):
            plan = self._thread("plan", lambda: self._client().put(
                self.plan_url(self.card, self.sibling), {"next_action": "New"}, format="json",
            ), results)
            turn_on = None
            try:
                self.assertTrue(held.wait(HOLD_TIMEOUT), "the plan write never locked the card")
                turn_on = self._thread("on", lambda: self.switch(True, self._client()), results)
                assert_blocked_on_lock(self, turn_on, "turn-on did not wait for the planned card")
                # It holds no definition lock while it waits: the row is free.
                self.assertTrue(self._definition_is_free())
            finally:
                release.set()
                plan.join(HOLD_TIMEOUT)
                if turn_on is not None:
                    turn_on.join(HOLD_TIMEOUT)
        self.assertEqual(results, {"plan": 200, "on": 200})
        plans = dict(CardDimensionPlan.objects.values_list("field_definition__name", "next_action"))
        self.assertEqual(plans, {"Security": _NEXT_ACTION, "Legal": "New"})

    def _definition_is_free(self):
        with transaction.atomic():
            return CustomFieldDefinition.objects.select_for_update(skip_locked=True).filter(
                pk=self.dim.pk,
            ).first() is not None

"""Class of service limits (#1103, ADR 0039): which limits apply, and where they refuse a card."""

import threading
from types import SimpleNamespace
from unittest import skipUnless
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.db import connection, connections, transaction
from django.test import SimpleTestCase, TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.admin import CardAdmin
from boards.models import (
    Board, BoardMembership, Card, CardActivity, CardMovement, CardOverride, Column, CustomFieldDefinition,
    CustomFieldValue, Swimlane,
)
from boards.services import cards as card_services
from boards.services.class_limits import (
    CLASS_LIMIT_MAX, ClassLimitsInvalid, active_class_limits, card_class, clean_class_limits,
)

CHOICES = ["Expedite", "Fixed date", "Standard"]


class ActiveClassLimitsTests(SimpleTestCase):
    def active(self, stored, field_id=7):
        return active_class_limits(
            SimpleNamespace(class_of_service_field_id=field_id), SimpleNamespace(class_wip_limits=stored),
        )

    def test_only_the_boards_current_class_field_counts(self):
        stored = {"field": 7, "limits": {"Expedite": 1, "Standard": 4}}
        self.assertEqual(self.active(stored), {"Expedite": 1, "Standard": 4})
        self.assertEqual(self.active(stored, field_id=8), {})
        self.assertEqual(self.active(stored, field_id=None), {})
        # A board and a value that both lack a field do not match each other.
        self.assertEqual(self.active({"field": None, "limits": {"Expedite": 1}}, field_id=None), {})

    def test_a_malformed_value_is_no_limit_and_never_an_error(self):
        for stored in (
            None, [], "x", 5, {}, {"field": 7}, {"field": 7, "limits": None}, {"field": 7, "limits": ["Expedite"]},
            {"limits": {"Expedite": 1}},
            {"field": 7, "limits": {"Expedite": True, "A": "2", "B": 0, "C": -1, "D": None, "E": 1.5}},
        ):
            with self.subTest(stored=stored):
                self.assertEqual(self.active(stored), {})

    def test_a_card_or_a_board_without_a_class_field_has_no_class(self):
        # No database access is allowed here, so this also pins "no query".
        self.assertEqual(card_class(SimpleNamespace(class_of_service_field_id=None), SimpleNamespace(pk=1)), "")
        self.assertEqual(card_class(SimpleNamespace(class_of_service_field_id=7), SimpleNamespace(pk=None)), "")


class CleanClassLimitsTests(SimpleTestCase):
    field = SimpleNamespace(pk=7, field_type="dropdown", choices_json=CHOICES)

    def test_empty_limits_are_dropped_and_an_empty_map_is_null(self):
        value = {"field": 7, "limits": {"Expedite": 1, "Fixed date": 0, "Standard": None}}
        self.assertEqual(clean_class_limits(value, field=self.field), {"field": 7, "limits": {"Expedite": 1}})
        for limits in ({}, {"Expedite": 0}, {"Expedite": -3}, {"Expedite": None}):
            with self.subTest(limits=limits):
                self.assertIsNone(clean_class_limits({"field": 7, "limits": limits}, field=self.field))
        self.assertIsNone(clean_class_limits(None, field=self.field))
        self.assertIsNone(clean_class_limits(None, field=None))

    def test_bad_values_are_refused(self):
        for value, message in (
            ([], "null or an object"),
            ("x", "null or an object"),
            ({"field": 7}, "null or an object"),
            ({"field": 7, "limits": []}, "null or an object"),
            ({"field": 7, "limits": {}, "extra": 1}, "null or an object"),
            ({"field": 8, "limits": {"Expedite": 1}}, "class of service field"),
            ({"field": "7", "limits": {"Expedite": 1}}, "class of service field"),
            ({"field": True, "limits": {"Expedite": 1}}, "class of service field"),
            ({"field": 7, "limits": {"Nope": 1}}, '"Nope" is not a choice'),
            ({"field": 7, "limits": {"Nope": None}}, '"Nope" is not a choice'),
            ({"field": 7, "limits": {"Expedite": True}}, "whole number"),
            ({"field": 7, "limits": {"Expedite": "1"}}, "whole number"),
            ({"field": 7, "limits": {"Expedite": 1.5}}, "whole number"),
            ({"field": 7, "limits": {"Expedite": CLASS_LIMIT_MAX + 1}}, "at most"),
        ):
            with self.subTest(value=value), self.assertRaisesRegex(ClassLimitsInvalid, message):
                clean_class_limits(value, field=self.field)

    def test_no_class_field_refuses_any_limit(self):
        # The guard's absent input: without a class field there is nothing to match, so it refuses.
        with self.assertRaises(ClassLimitsInvalid):
            clean_class_limits({"field": 7, "limits": {"Expedite": 1}}, field=None)
        with self.assertRaises(ClassLimitsInvalid):
            clean_class_limits({"field": None, "limits": {"Expedite": 1}}, field=None)

    def test_a_field_retyped_away_from_dropdown_has_no_choices(self):
        text = SimpleNamespace(pk=7, field_type="text", choices_json=CHOICES)
        with self.assertRaisesRegex(ClassLimitsInvalid, "not a choice"):
            clean_class_limits({"field": 7, "limits": {"Expedite": 1}}, field=text)

    def test_the_stored_value_sent_back_is_accepted_even_when_inert(self):
        stored = {"field": 9, "limits": {"Old": 2}}
        self.assertEqual(clean_class_limits(dict(stored), field=self.field, stored=stored), stored)
        with self.assertRaises(ClassLimitsInvalid):
            clean_class_limits({"field": 9, "limits": {"Old": 3}}, field=self.field, stored=stored)


SOFT = {"enforce_wip_limits": True, "enforce_wip_hard": False}
HARD = {"enforce_wip_limits": True, "enforce_wip_hard": True}
OFF = {"enforce_wip_limits": False, "enforce_wip_hard": False}


class _ClassBoard:
    """Board: Backlog and Proposal, lanes Alpha and Beta, a Class dropdown named
    as the class field, and one Expedite card in Proposal, which allows one."""

    def build(self):
        self.admin = User.objects.create_user(username="class-admin", password="pass")
        self.member = User.objects.create_user(username="class-member", password="pass")
        self.board = Board.objects.create(name="Classes", owner=self.admin, enforce_weight_limits=False, **SOFT)
        for user, role in ((self.admin, "admin"), (self.member, "member")):
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        self.backlog = Column.objects.create(
            board=self.board, name="Backlog", position=0, allow_card_creation=True,
        )
        self.proposal = Column.objects.create(
            board=self.board, name="Proposal", position=1, allow_card_creation=True,
        )
        self.alpha = Swimlane.objects.create(board=self.board, name="Alpha", position=0)
        self.beta = Swimlane.objects.create(board=self.board, name="Beta", position=1)
        self.field = CustomFieldDefinition.objects.create(
            board=self.board, name="Class", field_type="dropdown", choices_json=CHOICES, position=0,
        )
        self.set_board(class_of_service_field=self.field)
        self.limit({"Expedite": 1})
        self.resident = self.card("Resident", "Expedite", column=self.proposal)

    def set_board(self, **values):
        Board.objects.filter(pk=self.board.pk).update(**values)
        self.board.refresh_from_db()

    def limit(self, limits, field=None, **values):
        Column.objects.filter(pk=self.proposal.pk).update(
            class_wip_limits={"field": (field or self.field).pk, "limits": limits}, **values,
        )
        self.proposal.refresh_from_db()

    def card(self, title, name=None, column=None, lane=None, **values):
        column, lane = column or self.backlog, lane or self.alpha
        card = Card.objects.create(
            board=self.board, column=column, swimlane=lane, title=title, created_by=self.member,
            position=Card.objects.filter(column=column, swimlane=lane).count(), **values,
        )
        if name:
            CustomFieldValue.objects.create(card=card, field_definition=self.field, value=name)
        return card

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def url(self, suffix=""):
        return f"/api/v1/boards/{self.board.pk}/cards/{suffix}"

    def move(self, card, column=None, lane=None, user=None, force=False):
        return self.client_for(user or self.member).post(
            self.url(f"{card.pk}/move/") + ("?force=true" if force else ""),
            {"column_id": (column or self.proposal).pk, "swimlane_id": (lane or self.alpha).pk, "position": 0},
            format="json",
        )

    def patch_card(self, card, user=None, force=False, **body):
        return self.client_for(user or self.member).patch(
            self.url(f"{card.pk}/") + ("?force=true" if force else ""), body, format="json",
        )

    def relabel(self, card, name, **kwargs):
        return self.patch_card(card, custom_field_values=self.values(name), **kwargs)

    def values(self, name, field=None):
        return [{"field_definition": (field or self.field).pk, "value": name}]

    def value(self, card):
        return CustomFieldValue.objects.filter(
            card=card, field_definition=self.field,
        ).values_list("value", flat=True).first()


class _ClassTestCase(_ClassBoard, TestCase):
    def setUp(self):
        patcher = patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.build()

    soft_body = {
        "code": "class_wip_limit_exceeded", "column_name": "Proposal", "class_name": "Expedite",
        "current_count": 1, "wip_limit": 1,
    }
    hard_body = {
        "detail": "Class WIP limit enforced — move blocked.", "code": "class_wip_hard_blocked",
        "column_name": "Proposal", "class_name": "Expedite", "current_count": 1, "wip_limit": 1,
    }

    def assertRefused(self, resp, body):
        self.assertEqual((resp.status_code, resp.json()), (409, body))

    def assertOverride(self, card, kinds, trigger):
        rows = CardOverride.objects.filter(card=card).order_by("id")
        self.assertEqual([(r.kind, r.trigger) for r in rows], [(k, trigger) for k in kinds])
        for row in rows:
            if row.kind == "class_wip":
                # Ids and limits only: a class name is a field value.
                self.assertEqual(row.unmet, [
                    {"kind": "class_wip", "scope": "class", "uid": self.proposal.uid, "limit": 1},
                ])


class PlacementTests(_ClassTestCase):
    """Move, create, restore and an in-place class change, in each enforcement mode."""

    def attempts(self):
        """``{path: (trigger, run(user, force))}``, each putting a second Expedite card in Proposal."""
        def move(user, force):
            return self.move(self.card("Mover", "Expedite"), user=user, force=force)

        def create(user, force):
            return self.client_for(user).post(self.url() + ("?force=true" if force else ""), {
                "title": "Created", "column": self.proposal.pk, "swimlane": self.alpha.pk,
                "custom_field_values": self.values("Expedite"),
            }, format="json")

        def restore(user, force):
            card = self.card("Archived", "Expedite", column=self.proposal, archived_at=timezone.now())
            return self.client_for(user).post(self.url(f"{card.pk}/unarchive/") + ("?force=true" if force else ""))

        def relabel(user, force):
            return self.relabel(self.card("Relabeled", "Standard", column=self.proposal), "Expedite", user=user, force=force)

        return {"move": move, "create": create, "restore": restore, "class_update": relabel}

    def cards_in_class(self):
        return CustomFieldValue.objects.filter(
            value="Expedite", card__column=self.proposal, card__archived_at__isnull=True,
        ).count()

    def reset(self):
        CardOverride.objects.all().delete()
        Card.objects.exclude(pk=self.resident.pk).delete()

    def test_block_refuses_every_path_and_only_an_admin_can_force(self):
        for trigger, run in self.attempts().items():
            with self.subTest(path=trigger):
                self.reset()
                self.assertRefused(run(self.member, False), self.soft_body)
                self.assertRefused(run(self.admin, False), self.soft_body)
                denied = run(self.member, True)
                self.assertEqual((denied.status_code, denied.json()), (403, {
                    "detail": "Only board admins can override a class limit.", "code": "force_not_permitted",
                }))
                self.assertEqual(self.cards_in_class(), 1)
                self.assertFalse(CardOverride.objects.exists())
                forced = run(self.admin, True)
                self.assertIn(forced.status_code, (200, 201), forced.content)
                self.assertEqual(self.cards_in_class(), 2)
                body = forced.json()
                self.assertOverride(Card.objects.get(pk=body.get("card", body)["id"]), ["class_wip"], trigger)

    def test_the_assignee_override_covers_a_class_limit_where_the_board_allows_it(self):
        """The assignee basis (#1923) is one rule for every kind of limit; assigning
        yourself, a hard limit, or the switch being off refuses it here too."""
        def attempt(assigned_by, **settings):
            self.reset()
            self.set_board(**{**SOFT, "allow_assignee_override": True, **settings})
            card = self.card("Assigned", "Standard", column=self.proposal, assignee=self.member, assigned_by=assigned_by)
            return card, self.relabel(card, "Expedite", force=True, override_reason="Customer outage")

        card, resp = attempt(self.admin)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertOverride(card, ["class_wip"], "class_update")
        self.assertEqual(CardOverride.objects.get(card=card).actor_basis, "assignee")
        for name, by, settings, status in (
            ("self-assigned", self.member, {}, 403),
            ("switch off", self.admin, {"allow_assignee_override": False}, 403),
            ("hard", self.admin, HARD, 409),
        ):
            with self.subTest(name):
                card, resp = attempt(by, **settings)
                self.assertEqual((resp.status_code, self.value(card)), (status, "Standard"))

    def test_hard_refuses_every_path_and_nobody_can_force(self):
        self.set_board(**HARD)
        for path, run in self.attempts().items():
            for user, force in ((self.member, False), (self.admin, False), (self.member, True), (self.admin, True)):
                with self.subTest(path=path, user=user.username, force=force):
                    self.reset()
                    self.assertRefused(run(user, force), self.hard_body)
        self.assertEqual(self.cards_in_class(), 1)

    def test_with_enforcement_off_a_limit_is_only_shown(self):
        self.set_board(**OFF)
        for path, run in self.attempts().items():
            with self.subTest(path=path):
                self.reset()
                self.assertIn(run(self.member, False).status_code, (200, 201))
                self.assertEqual(self.cards_in_class(), 2)

    def test_a_card_of_another_class_or_none_is_never_refused_or_counted(self):
        self.card("Plain", column=self.proposal)
        self.card("Other", "Standard", column=self.proposal)
        for name in (None, "Standard", "Fixed date"):
            with self.subTest(name=name):
                self.assertEqual(self.move(self.card(f"Free {name}", name)).status_code, 200)

    def test_archived_cards_do_not_count(self):
        Card.objects.filter(pk=self.resident.pk).update(archived_at=timezone.now())
        self.assertEqual(self.move(self.card("Next", "Expedite")).status_code, 200)

    def test_the_count_covers_every_swimlane_and_a_lane_only_move_is_exempt(self):
        self.assertRefused(self.move(self.card("Beta", "Expedite", lane=self.beta), lane=self.beta), self.soft_body)
        self.card("Over", "Expedite", column=self.proposal)
        for lane in (self.beta, self.alpha):
            self.assertEqual(self.move(self.resident, lane=lane).status_code, 200)

    def test_leaving_the_column_is_never_refused(self):
        self.card("Over", "Expedite", column=self.proposal)
        self.assertEqual(self.move(self.resident, column=self.backlog).status_code, 200)


class ClassChangeTests(_ClassTestCase):
    def test_leaving_a_class_or_saving_the_same_one_is_never_refused(self):
        self.card("Over", "Expedite", column=self.proposal)
        self.assertEqual(self.relabel(self.resident, "Expedite").status_code, 200)
        self.assertEqual(self.relabel(self.resident, "Standard").status_code, 200)
        self.relabel(self.resident, "Expedite", user=self.admin, force=True)
        self.assertEqual(self.relabel(self.resident, "").status_code, 200)
        self.assertIsNone(self.value(self.resident))

    def test_any_other_edit_of_a_card_in_a_full_class_goes_through(self):
        self.card("Over", "Expedite", column=self.proposal)
        self.assertEqual(self.patch_card(self.resident, title="Renamed").status_code, 200)
        other = CustomFieldDefinition.objects.create(
            board=self.board, name="Note", field_type="text", position=1,
        )
        resp = self.patch_card(self.resident, custom_field_values=self.values("Expedite", other))
        self.assertEqual(resp.status_code, 200)

    def test_a_refused_change_writes_nothing(self):
        card = self.card("Standard one", "Standard", column=self.proposal)
        version = card.version
        resp = self.patch_card(card, title="New title", custom_field_values=self.values("Expedite"))
        self.assertRefused(resp, self.soft_body)
        card.refresh_from_db()
        self.assertEqual((card.title, card.version, self.value(card)), ("Standard one", version, "Standard"))
        self.assertFalse(CardActivity.objects.filter(card=card).exists())

    def test_a_column_that_does_not_limit_the_class_is_not_checked(self):
        card = self.card("In backlog", "Standard")
        self.assertEqual(self.relabel(card, "Expedite").status_code, 200)

    def test_one_force_covers_a_class_change_and_a_weight_increase(self):
        self.set_board(enforce_weight_limits=True)
        Column.objects.filter(pk=self.proposal.pk).update(weight_limit=1, wip_limit=1)
        card = self.card("Heavier", "Standard", column=self.proposal, weight=1)
        body = {"weight": 5, "custom_field_values": self.values("Expedite")}
        # Weight is the column's own limit, so it is reported first; the full
        # column WIP limit is not checked, since no card was added.
        self.assertEqual(self.patch_card(card, **body).json()["code"], "weight_limit_exceeded")
        self.assertEqual(self.patch_card(card, user=self.admin, force=True, **body).status_code, 200)
        self.assertOverride(card, ["weight", "class_wip"], "weight_update")


class SeveralLimitsTests(_ClassTestCase):
    def test_the_column_is_reported_first_and_one_force_records_both(self):
        Column.objects.filter(pk=self.proposal.pk).update(wip_limit=1)
        card = self.card("Both", "Expedite")
        self.assertRefused(self.move(card), {
            "code": "wip_limit_exceeded", "column_name": "Proposal", "current_count": 1, "wip_limit": 1,
        })
        self.assertEqual(self.move(card, user=self.admin, force=True).status_code, 200)
        self.assertOverride(card, ["wip", "class_wip"], "move")

    def test_a_swimlane_limit_is_reported_before_the_class(self):
        Swimlane.objects.filter(pk=self.alpha.pk).update(wip_limit=1, limit_enforcement="block")
        card = self.card("Lane too", "Expedite", lane=self.beta)
        self.assertEqual(self.move(card).json()["code"], "swimlane_wip_limit_exceeded")
        self.assertEqual(self.move(card, user=self.admin, force=True).status_code, 200)
        self.assertOverride(card, ["wip", "class_wip"], "move")

    def test_a_hard_class_limit_is_reported_before_a_soft_lane_limit(self):
        self.set_board(**HARD)
        Swimlane.objects.filter(pk=self.alpha.pk).update(wip_limit=1, limit_enforcement="block")
        self.assertRefused(self.move(self.card("Hard", "Expedite", lane=self.beta)), self.hard_body)

    def test_the_class_limit_does_not_exempt_a_card_from_a_full_column(self):
        self.limit({"Expedite": 9}, wip_limit=1)
        self.assertEqual(self.move(self.card("Room in class", "Expedite")).json()["code"], "wip_limit_exceeded")

    def test_an_entry_refusal_carries_the_class_limit_in_also(self):
        from boards.models import ColumnEntryRequirement

        due = CustomFieldDefinition.objects.create(board=self.board, name="Link", field_type="text", position=1)
        ColumnEntryRequirement.objects.create(
            column=self.proposal, field_definition=due, operator="is_set", position=0,
        )
        Column.objects.filter(pk=self.proposal.pk).update(entry_enforcement="block")
        body = self.move(self.card("Unmet", "Expedite")).json()
        self.assertEqual((body["code"], body["also"]), ("entry_requirements_unmet", [self.soft_body]))


class WhichLimitsApplyTests(_ClassTestCase):
    def test_switching_the_class_field_makes_limits_inert_and_back_restores_them(self):
        other = CustomFieldDefinition.objects.create(
            board=self.board, name="Tier", field_type="dropdown", choices_json=["Expedite"], position=1,
        )
        for field in (other, None):
            self.set_board(class_of_service_field=field)
            self.assertEqual(self.move(self.card("Inert", "Expedite")).status_code, 200)
        self.set_board(class_of_service_field=self.field)
        self.assertEqual(self.move(self.card("Again", "Expedite")).status_code, 409)

    def test_a_malformed_stored_value_never_refuses_or_errors(self):
        for stored in ([], "x", {"field": self.field.pk}, {"field": self.field.pk, "limits": {"Expedite": "1"}}):
            with self.subTest(stored=stored):
                Column.objects.filter(pk=self.proposal.pk).update(class_wip_limits=stored)
                self.assertEqual(self.move(self.card("Any", "Expedite")).status_code, 200)

    def queries(self, name, limits):
        self.limit(limits)
        card = self.card(f"Counted {name}", name)
        board = Board.objects.get(pk=self.board.pk)
        column = Column.objects.get(pk=self.proposal.pk)
        with CaptureQueriesContext(connection) as ctx:
            card_services.enforce_column_limits(
                board=board, column=column, card=card, role="member", lock=False,
            )
        return len(ctx)

    def test_query_cost(self):
        self.assertEqual(self.queries("Expedite", {}), 0)
        # The card's class; and, for a limited class, the count.
        self.assertEqual(self.queries("Standard", {"Expedite": 9}), 1)
        self.assertEqual(self.queries("Expedite", {"Expedite": 9}), 2)


class AdminFormTests(_ClassTestCase):
    """The Django admin card form has no override, like every other limit there."""

    def errors(self, card, **changes):
        form_class = CardAdmin(Card, AdminSite()).get_form(SimpleNamespace(user=self.admin), card)
        from django.forms.models import model_to_dict

        data = {k: v for k, v in model_to_dict(card).items() if v is not None}
        data["labels"] = []
        form = form_class({**data, **changes}, instance=card)
        form.is_valid()
        return form.non_field_errors()

    def test_a_move_into_a_full_class_is_a_form_error(self):
        card = self.card("Admin move", "Expedite")
        self.assertEqual(self.errors(card, column=self.proposal.pk), [
            'Column "Proposal" is at its Expedite limit (1/1). Raise the limit, or override it as a '
            "board admin through the API with ?force=true.",
        ])
        self.set_board(**HARD)
        card = Card.objects.get(pk=card.pk)
        self.assertIn("so no role can add a card of that class", self.errors(card, column=self.proposal.pk)[0])

    def test_an_edit_that_adds_to_no_class_is_accepted(self):
        self.card("Over", "Expedite", column=self.proposal)
        self.assertEqual(self.errors(self.resident, weight=7), [])
        self.assertEqual(self.errors(self.card("Plain"), column=self.proposal.pk), [])


HOLD_TIMEOUT = 10


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ConcurrentPlacementTests(_ClassBoard, TransactionTestCase):
    """Two writers into one free slot of a class: exactly one gets it."""

    def setUp(self):
        self.build()
        self.limit({"Expedite": 2})
        self.first = self.card("First", "Expedite")

    def race(self, second):
        from boards.tests.lock_wait import assert_blocked_on_lock

        held, release = threading.Event(), threading.Event()
        results, errors = {}, []
        real = card_services.enforce_column_limits

        def hold(*args, **kwargs):
            out = real(*args, **kwargs)
            if threading.current_thread().name == "first":
                held.set()
                release.wait(HOLD_TIMEOUT)
            return out

        def worker(name, fn):
            try:
                results[name] = fn()
            except BaseException as exc:  # noqa: BLE001 - surfaced after join
                errors.append(exc)
            finally:
                connections.close_all()  # release this thread's PostgreSQL connection

        with patch("boards.services.cards.enforce_column_limits", side_effect=hold), \
                patch("boards.broadcast.broadcast_board_event"):
            one = threading.Thread(target=worker, args=("first", lambda: self.move(self.first)), name="first")
            one.start()
            self.assertTrue(held.wait(HOLD_TIMEOUT), "the first move never reached its placement check")
            two = threading.Thread(target=worker, args=("second", second), name="second")
            two.start()
            try:
                assert_blocked_on_lock(self, two, "the second request did not wait on the first move")
            finally:
                release.set()
                one.join(30)
                two.join(30)
        self.assertFalse(one.is_alive() or two.is_alive(), "a request hung")
        self.assertEqual(errors, [], "a request raised (a deadlock surfaces here)")
        self.assertEqual(results["first"].status_code, 200, results["first"].content)
        self.assertEqual(results["second"].status_code, 409, results["second"].content)
        self.assertEqual(
            (results["second"].json()["code"], results["second"].json()["current_count"]),
            ("class_wip_limit_exceeded", 2),
        )
        self.assertEqual(
            CustomFieldValue.objects.filter(value="Expedite", card__column=self.proposal).count(), 2,
        )

    def test_two_moves_from_different_cells(self):
        other = self.card("Second", "Expedite", lane=self.beta)
        self.race(lambda: self.move(other, lane=self.beta))
        self.assertFalse(CardMovement.objects.filter(card=other).exists())

    def test_a_move_and_a_class_change_already_in_the_column(self):
        other = self.card("Second", "Standard", column=self.proposal, lane=self.beta)
        self.race(lambda: self.relabel(other, "Expedite"))
        self.assertEqual(self.value(other), "Standard")


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ChoiceRenameColumnLockOrderTests(_ClassBoard, TransactionTestCase):
    """A choice rename locks the limited columns in pk order, as a move does (#1103)."""

    def setUp(self):
        self.build()

    def test_a_rename_and_a_move_on_a_reordered_board_both_succeed(self):
        from boards.tests.lock_wait import assert_blocked_on_lock

        # Board order differs from pk order: Proposal, Third, Backlog.
        third = Column.objects.create(board=self.board, name="Third", position=5)
        Column.objects.filter(pk=self.backlog.pk).update(position=9)
        Column.objects.filter(board=self.board).update(
            class_wip_limits={"field": self.field.pk, "limits": {"Expedite": 5}},
        )
        # In a lane with no renamed card, or the card locks serialize the two.
        mover = self.card("Mover", "Standard", lane=self.beta)
        choices = ["Urgent" if name == "Expedite" else name for name in CHOICES]

        def rename():
            return self.client_for(self.admin).patch(
                f"/api/v1/boards/{self.board.pk}/custom-fields/{self.field.pk}/",
                {"choices": choices, "choice_renames": {"Expedite": "Urgent"}}, format="json",
            )

        held, release = threading.Event(), threading.Event()
        results, errors = {}, []

        def hold():
            try:
                with transaction.atomic():
                    list(Column.objects.select_for_update(no_key=True).filter(pk=third.pk))
                    held.set()
                    release.wait(HOLD_TIMEOUT)
            finally:
                connections.close_all()  # release this thread's PostgreSQL connection

        def worker(name, fn):
            try:
                results[name] = fn()
            except BaseException as exc:  # noqa: BLE001 - surfaced after join
                errors.append(exc)
            finally:
                connections.close_all()  # release this thread's PostgreSQL connection

        with patch("boards.broadcast.broadcast_board_event"):
            threads = [threading.Thread(target=hold)]
            threads[0].start()
            try:
                self.assertTrue(held.wait(HOLD_TIMEOUT), "the blocker never took its column")
                for name, fn in (("rename", rename), ("move", lambda: self.move(mover, lane=self.beta))):
                    thread = threading.Thread(target=worker, args=(name, fn), name=name)
                    thread.start()
                    threads.append(thread)
                    assert_blocked_on_lock(self, thread, f"the {name} did not wait on a column lock")
            finally:
                release.set()
                for thread in threads:
                    thread.join(30)
        self.assertFalse(any(thread.is_alive() for thread in threads), "a request hung")
        self.assertEqual(errors, [], "a request raised (a deadlock surfaces here)")
        self.assertEqual({name: resp.status_code for name, resp in results.items()}, {"rename": 200, "move": 200})


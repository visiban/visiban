"""Renaming a dimension's choice carries the cards that hold it (#3489).

A card stores a choice by its text, so a rename used to leave finished cards
reading as open. A definition save may now send ``choice_renames`` and the cards
follow in the same transaction. Lock order and the plan side are #3488's.
"""

import threading
from unittest import mock, skipUnless

from django.db import connection, connections
from django.test import TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards import hooks
from boards.models import (
    BoardEvent, BoardMembership, Card, CardActivity, CardDimensionPlan, ColumnEntryRequirement,
    CustomFieldDefinition, CustomFieldValue,
)
from boards.services import cards as card_services
from boards.services.dimension_matrix import _cell_resolution
from boards.signals import custom_field_value_changed
from boards.tests.conftest import _make_board
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.tests.test_dimension_plans_hidden_3488 import _Fixture

HOLD_TIMEOUT = 10.0
_RELOAD = {"card_ids": [], "reload": True}
_CHANGED = CardActivity.EventType.CUSTOM_FIELD_CHANGED


class _RenameFixture(_Fixture):
    """One dimension with choices Pending, Approved (done) and Blocked, and three cards."""

    def build(self):
        super().build()
        self.column.allow_card_creation = True
        self.column.save(update_fields=["allow_card_creation"])
        self.dim.choices_json = ["Pending", "Approved", "Blocked"]
        self.dim.save(update_fields=["choices_json"])
        self.pending = self.card  # holds "Pending"
        self.done = self.hold(self.bare, "Approved")
        self.blocked = self.hold(self.make_card("Blocked one", 2), "Blocked")
        self.stamp = timezone.now() - timezone.timedelta(days=9)
        CustomFieldValue.objects.update(value_changed_at=self.stamp)
        BoardEvent.objects.all().delete()

    def hold(self, card, value, field=None):
        CustomFieldValue.objects.create(card=card, field_definition=field or self.dim, value=value)
        return card

    def url(self, suffix="", field=None):
        return f"/api/v1/boards/{self.board.pk}/custom-fields/{(field or self.dim).pk}/{suffix}"

    def patch(self, body, client=None, field=None):
        return (client or self.client).patch(self.url(field=field), body, format="json")

    def rename(self, renames, choices, **body):
        resp = self.patch({"choices": choices, "choice_renames": renames, **body})
        self.assertEqual(resp.status_code, 200, resp.data)
        return resp

    def values(self):
        return dict(CustomFieldValue.objects.filter(field_definition=self.dim).values_list("card_id", "value"))

    def expect_values(self, pending, done, blocked):
        self.assertEqual(self.values(), {
            self.pending.pk: pending, self.done.pk: done, self.blocked.pk: blocked,
        })

    def state(self, card):
        self.dim.refresh_from_db()
        return _cell_resolution(self.values()[card.pk], self.dim.choice_resolutions, False)

    def events(self):
        return list(BoardEvent.objects.order_by("pk").values_list("event", "data"))

    def event_names(self):
        return [name for name, _ in self.events()]


class ChoiceRenameTests(_RenameFixture, TestCase):
    def setUp(self):
        self.build()

    def test_rename_keeps_the_card_done_and_writes_history(self):
        ColumnEntryRequirement.objects.create(
            column=self.column, field_definition=self.dim,
            operator=ColumnEntryRequirement.Operator.SATISFIED, position=0,
        )
        before = {c.pk: self.version(c) for c in (self.pending, self.done)}
        edited = Card.objects.get(pk=self.done.pk).updated_at
        self.rename({"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked"], name="Security review")

        self.expect_values("Pending", "Signed off", "Blocked")
        self.assertEqual(self.state(self.done), "done")
        # Not a state change: the age shown in the matrix does not restart.
        self.assertEqual(
            set(CustomFieldValue.objects.values_list("value_changed_at", flat=True)), {self.stamp},
        )
        row = CardActivity.objects.get(event_type=_CHANGED)
        self.assertEqual(
            (row.card_id, row.from_value, row.to_value, row.actor_id, row.item_text, row.card_title),
            (self.done.pk, "Approved", "Signed off", self.admin.pk, "Security review", "Unplanned"),
        )
        self.assertEqual(self.version(self.done), before[self.done.pk] + 1)
        self.assertGreater(Card.objects.get(pk=self.done.pk).updated_at, edited)
        self.assertEqual(self.version(self.pending), before[self.pending.pk])
        detail = self.client.get(f"/api/v1/boards/{self.board.pk}/cards/{self.done.pk}/").data
        shown = next(v for v in detail["custom_field_values"] if v["field_definition"] == self.dim.pk)
        self.assertEqual(shown["value"], "Signed off")

    def test_a_stored_resolution_map_the_body_does_not_replace_follows(self):
        resp = self.rename(
            {"Approved": "Pending", "Pending": "Approved"}, ["Approved", "Pending", "Blocked"],
        )
        self.assertEqual(resp.data["choice_resolutions"], {"Pending": "satisfied"})
        self.expect_values("Approved", "Pending", "Blocked")
        self.assertEqual([self.state(self.pending), self.state(self.done)], ["open", "done"])

    def test_a_submitted_resolution_map_wins(self):
        resp = self.rename(
            {"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked"],
            choice_resolutions={"Signed off": "not_applicable", "Approved": "satisfied"},
        )
        self.assertEqual(resp.data["choice_resolutions"], {"Signed off": "not_applicable"})

    def test_rename_plus_remove_leaves_the_removed_choices_cards_alone(self):
        self.rename({"Approved": "Signed off"}, ["Pending", "Signed off"])
        self.expect_values("Pending", "Signed off", "Blocked")
        self.assertEqual(self.state(self.blocked), "open")

    def test_a_three_way_chain_applies_once(self):
        self.rename(
            {"Pending": "Approved", "Approved": "Blocked", "Blocked": "Stuck"},
            ["Approved", "Blocked", "Stuck"],
        )
        self.expect_values("Approved", "Blocked", "Stuck")
        self.assertEqual(self.state(self.done), "done")
        self.assertEqual(self.state(self.pending), "open")

    def test_rename_and_add_a_new_choice_with_the_old_name(self):
        self.rename({"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked", "Approved"])
        self.expect_values("Pending", "Signed off", "Blocked")
        self.dim.refresh_from_db()
        self.assertEqual(self.dim.choice_resolutions, {"Signed off": "satisfied"})

    def test_names_are_trimmed(self):
        self.rename({" Approved ": " Signed off "}, ["Pending", "Signed off ", "Blocked"])
        self.expect_values("Pending", "Signed off", "Blocked")

    def test_without_a_map_nothing_changes_on_any_card(self):
        """An old client: today's behavior, whatever form the empty map takes."""
        versions = [self.version(c) for c in (self.pending, self.done, self.blocked)]
        for extra in ({}, {"choice_renames": {}}, {"choice_renames": {"Approved": "Approved "}}):
            with self.subTest(extra=extra):
                self.dim.choices_json = ["Pending", "Approved", "Blocked"]
                self.dim.save(update_fields=["choices_json"])
                BoardEvent.objects.all().delete()
                resp = self.patch({"choices": ["Pending", "Signed off", "Blocked"], **extra})
                self.assertEqual(resp.status_code, 200, resp.data)
                self.assertNotIn("choice_renames", resp.data)
                self.expect_values("Pending", "Approved", "Blocked")
                self.assertEqual(self.state(self.done), "open")
                self.assertEqual(self.event_names(), ["custom_field.updated"])
        self.assertEqual([self.version(c) for c in (self.pending, self.done, self.blocked)], versions)
        self.assertFalse(CardActivity.objects.filter(event_type=_CHANGED).exists())

    def test_an_archived_card_is_updated_without_a_frame_or_hook(self):
        Card.objects.filter(pk=self.done.pk).update(archived_at=timezone.now())
        fired = []
        with mock.patch.object(hooks, "CARD_MUTATION_HOOKS", [lambda *a, **k: fired.append(a)]):
            with self.captureOnCommitCallbacks(execute=True):
                self.rename({"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked"])
        self.expect_values("Pending", "Signed off", "Blocked")
        self.assertEqual(self.event_names(), ["custom_field.updated"])
        self.assertEqual(fired, [])
        self.assertTrue(CardActivity.objects.filter(event_type=_CHANGED, card=self.done).exists())
        self.assertEqual(self.state(self.done), "done")

    def test_signal_once_per_changed_card_and_hook_once_per_live_card(self):
        self.hold(self.make_card("Also done", 3), "Approved")
        archived = self.hold(self.make_card("Archived", 4, archived_at=timezone.now()), "Approved")
        sent, fired = [], []

        def receiver(**kwargs):
            sent.append((kwargs["card"].pk, kwargs["old_value"], kwargs["new_value"], kwargs["actor"]))

        custom_field_value_changed.connect(receiver)
        self.addCleanup(custom_field_value_changed.disconnect, receiver)
        with mock.patch.object(hooks, "CARD_MUTATION_HOOKS", [lambda *a, **k: fired.append((a, k))]):
            with self.captureOnCommitCallbacks(execute=True):
                self.rename({"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked"])
        self.assertEqual(len(sent), 3)
        self.assertIn((archived.pk, "Approved", "Signed off", self.admin), sent)
        self.assertEqual(len(fired), 2)

    def test_rename_while_turning_dimension_on_sends_one_reload(self):
        self.switch(False)
        BoardEvent.objects.all().delete()
        # self.pending also has a plan: one version step, not two.
        before = [self.version(self.pending), self.version(self.done)]
        self.rename(
            {"Pending": "Waiting", "Approved": "Signed off"}, ["Waiting", "Signed off", "Blocked"],
            is_dimension=True, choice_resolutions={"Signed off": "satisfied"},
        )
        self.assertEqual(self.events()[1:], [("card.bulk_updated", _RELOAD)])
        self.assertEqual([self.version(self.pending), self.version(self.done)], [v + 1 for v in before])
        self.assertTrue(CardDimensionPlan.objects.filter(card=self.pending).exists())
        self.assertEqual(self.state(self.done), "done")

    def patch_queued_behind_a_rename(self, body, choice_resolutions=None):
        """Send ``body``; a rename commits after it was validated and before it has the locks."""
        from boards.views import custom_fields as views

        real, done = views.lock_board_and_row_or_404, []

        def rename_first(*args, **kwargs):
            if not done:
                done.append(True)
                CustomFieldDefinition.objects.filter(pk=self.dim.pk).update(
                    choices_json=["Pending", "Signed off"], choice_colors={"Signed off": "green"},
                    choice_resolutions=(
                        {"Signed off": "satisfied"} if choice_resolutions is None else choice_resolutions
                    ),
                )
            return real(*args, **kwargs)

        with mock.patch.object(views, "lock_board_and_row_or_404", side_effect=rename_first):
            resp = self.patch(body)
        self.assertEqual(resp.status_code, 200, resp.data)
        return resp.data

    def test_a_body_without_choices_queued_behind_a_rename_keeps_the_new_names(self):
        """It validated against the old list; it must not write that list back."""
        for body in (
            {"show_on_card": True},
            {"is_dimension": True},
            # What the field editor sends when only the pin and the name changed.
            {"name": "Sec review", "field_type": "dropdown", "show_on_card": True},
        ):
            with self.subTest(body=body):
                self.dim.save()  # the names from before the rename again
                data = self.patch_queued_behind_a_rename(body)
                self.assertEqual(data["choices"], ["Pending", "Signed off"])
                self.assertEqual(data["choice_colors"], {"Signed off": "green"})
                self.assertEqual(data["choice_resolutions"], {"Signed off": "satisfied"})
                self.assertEqual({key: data[key] for key in body}, body)

    def test_turning_dimension_off_behind_a_rename_still_clears_the_resolutions(self):
        """The flag really changes, so its own rules decide the map."""
        data = self.patch_queued_behind_a_rename({"is_dimension": False})
        self.assertEqual(data["choice_resolutions"], {})
        self.assertEqual(data["choices"], ["Pending", "Signed off"])
        self.assertEqual(data["choice_colors"], {"Signed off": "green"})

    def test_turning_dimension_on_behind_a_choice_edit_keeps_the_new_choices(self):
        """Only the flag was sent: the edited list and colors stay, and no resolution is set."""
        self.switch(False)
        # The queued edit is of a plain dropdown, which has no resolutions.
        data = self.patch_queued_behind_a_rename({"is_dimension": True}, choice_resolutions={})
        self.assertTrue(data["is_dimension"])
        self.assertEqual(data["choices"], ["Pending", "Signed off"])
        self.assertEqual(data["choice_colors"], {"Signed off": "green"})
        self.assertEqual(data["choice_resolutions"], {})

    def create_with(self, value, client=None):
        return (client or self.client).post(f"/api/v1/boards/{self.board.pk}/cards/", {
            "title": "Created", "column": self.column.pk, "swimlane": self.lane.pk,
            "custom_field_values": [{"field_definition": self.dim.pk, "value": value}],
        }, format="json")

    def create_behind_a_rename(self, value):
        real = card_services.lock_board_for_card_write

        def rename_first(*args, **kwargs):
            CustomFieldDefinition.objects.filter(pk=self.dim.pk).update(
                choices_json=["Pending", "Signed off", "Blocked"],
            )
            return real(*args, **kwargs)

        with mock.patch.object(card_services, "lock_board_for_card_write", side_effect=rename_first):
            return self.create_with(value)

    def test_a_create_validated_before_a_rename_is_refused_like_any_unknown_choice(self):
        resp = self.create_behind_a_rename("Approved")
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertFalse(Card.objects.filter(title="Created").exists())
        # Same body as a create sent after the rename. The refusal rolled the simulated one back, so do it again.
        self.rename({"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked"])
        self.assertEqual(resp.json(), self.create_with("Approved").json())
        self.assertEqual(
            resp.json(), {"custom_field_values": ["'Approved' is not a choice for 'Security'."]},
        )

    def test_a_create_with_a_choice_the_rename_kept_or_no_value_goes_through(self):
        for value in ("Pending", ""):
            with self.subTest(value=value):
                self.assertEqual(self.create_behind_a_rename(value).status_code, 201)

    def test_a_value_a_validator_hook_wrote_is_not_judged_against_the_choices(self):
        with mock.patch.object(hooks, "CUSTOM_FIELD_VALIDATORS", [lambda definition, value: "Set by hook"]):
            resp = self.create_with("Pending")
        self.assertEqual(resp.status_code, 201, resp.data)


class ChoiceRenameRefusalTests(_RenameFixture, TestCase):
    def setUp(self):
        self.build()

    def refused(self, body, text, field=None):
        before = CustomFieldDefinition.objects.filter(pk=(field or self.dim).pk).values().get()
        values = self.values()
        resp = self.patch(body, field=field)
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(len(resp.json()["choice_renames"]), 1)
        self.assertIn(text, resp.json()["choice_renames"][0])
        self.assertEqual(
            CustomFieldDefinition.objects.filter(pk=(field or self.dim).pk).values().get(), before,
        )
        self.assertEqual(self.values(), values)
        self.assertEqual(self.events(), [])
        self.assertFalse(CardActivity.objects.filter(event_type=_CHANGED).exists())

    def test_each_bad_map_is_a_400_and_writes_nothing(self):
        new = ["Pending", "Signed off", "Blocked"]
        cases = [
            (["Approved"], new, "must be an object"),
            ("Approved", new, "must be an object"),
            (None, new, "may not be null"),
            ({f"c{i}": "x" for i in range(101)}, new, "At most 100"),
            ({"Approved": 7}, new, "non-empty choice names"),
            ({"Approved": None}, new, "non-empty choice names"),
            ({"Approved": "  "}, new, "non-empty choice names"),
            ({" ": "Signed off"}, new, "non-empty choice names"),
            ({"Approved": "Signed\x00off"}, new, "NUL"),
            ({"Approved": "Signed off", "Approved ": "Pending"}, new, "more than once"),
            ({"Never": "Signed off"}, new, "choices have changed"),
            ({"Approved": "Elsewhere"}, new, '"Elsewhere" is not in the new choice list'),
            ({"Approved": "Signed off", "Blocked": "Signed off"}, ["Pending", "Signed off"], "same name"),
            # Blocked is removed and Approved takes its name: its cards would turn done.
            ({"Approved": "Blocked"}, ["Pending", "Blocked"], '"Blocked" is already a choice'),
        ]
        for renames, choices, text in cases:
            with self.subTest(renames=str(renames)[:60]):
                self.refused({"choices": choices, "choice_renames": renames}, text)

    def test_choices_must_be_in_the_same_request(self):
        self.refused({"choice_renames": {"Approved": "Signed off"}}, "new choice list in the same request")

    def test_only_a_dimension_takes_a_map(self):
        plain = CustomFieldDefinition.objects.create(
            board=self.board, name="Size", field_type="dropdown", choices_json=["S"], position=5,
        )
        multi = CustomFieldDefinition.objects.create(
            board=self.board, name="Tags", field_type="multi_select", choices_json=["S"], position=6,
        )
        body = {"choices": ["Small"], "choice_renames": {"S": "Small"}}
        self.refused(body, "only be used on a dimension", field=plain)
        self.refused(body, "only be used on a dimension", field=multi)
        # The save that turns Dimension off is judged by what the field will be.
        self.refused({
            "is_dimension": False, "choices": ["Pending", "Signed off", "Blocked"],
            "choice_renames": {"Approved": "Signed off"},
        }, "only be used on a dimension")

    def test_create_refuses_a_map(self):
        resp = self.client.post(f"/api/v1/boards/{self.board.pk}/custom-fields/", {
            "name": "New", "field_type": "dropdown", "choices": ["B"], "is_dimension": True,
            "choice_renames": {"A": "B"},
        }, format="json")
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("on an existing field", str(resp.data["choice_renames"]))

    def test_choices_changed_between_validation_and_the_lock(self):
        from boards.views import custom_fields as views

        real = views.lock_board_and_row_or_404

        def change_first(*args, **kwargs):
            CustomFieldDefinition.objects.filter(pk=self.dim.pk).update(choices_json=["Pending", "OK", "Blocked"])
            return real(*args, **kwargs)

        with mock.patch.object(views, "lock_board_and_row_or_404", side_effect=change_first):
            resp = self.patch({
                "choices": ["Pending", "Signed off", "Blocked"], "choice_renames": {"Approved": "Signed off"},
            })
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(
            resp.json()["choice_renames"], ["This field's choices have changed. Reload and try again."],
        )
        self.expect_values("Pending", "Approved", "Blocked")
        self.assertEqual(self.events(), [])

    def test_another_boards_field_is_not_reachable(self):
        other = _make_board(self.admin, name="Other")
        resp = self.client.patch(
            f"/api/v1/boards/{other.pk}/custom-fields/{self.dim.pk}/",
            {"choices": ["Signed off"], "choice_renames": {"Approved": "Signed off"}}, format="json",
        )
        self.assertEqual(resp.status_code, 404)
        self.expect_values("Pending", "Approved", "Blocked")

    def test_a_member_is_refused(self):
        client = APIClient()
        client.force_authenticate(self.owner)
        resp = self.patch(
            {"choices": ["Signed off"], "choice_renames": {"Approved": "Signed off"}}, client=client,
        )
        self.assertEqual(resp.status_code, 403)
        self.expect_values("Pending", "Approved", "Blocked")


class ChoiceRenameScaleTests(_RenameFixture, TestCase):
    def setUp(self):
        self.build()

    def fill(self, count, value="Approved"):
        cards = Card.objects.bulk_create([
            Card(
                board=self.board, column=self.column, swimlane=self.lane, title=f"C{i}",
                created_by=self.admin, position=i + 100,
            )
            for i in range(count)
        ])
        CustomFieldValue.objects.bulk_create([
            CustomFieldValue(card=card, field_definition=self.dim, value=value) for card in cards
        ])

    def test_a_hundred_cards_get_a_frame_each_and_one_more_gets_a_reload(self):
        self.fill(99)  # plus self.done
        self.rename({"Approved": "Signed off"}, ["Pending", "Signed off", "Blocked"])
        self.assertEqual(self.event_names(), ["custom_field.updated"] + ["card.updated"] * 100)
        shown = {
            v["value"] for name, data in self.events()[1:] for v in data["custom_field_values"]
            if v["field_definition"] == self.dim.pk
        }
        self.assertEqual(shown, {"Signed off"})
        self.fill(1, value="Signed off")
        BoardEvent.objects.all().delete()
        self.rename({"Signed off": "Approved"}, ["Pending", "Approved", "Blocked"])
        self.assertEqual(self.event_names(), ["custom_field.updated", "card.bulk_updated"])
        self.assertEqual(self.events()[1][1], _RELOAD)

    def queries(self, old, new):
        """Statements of one rename, without the one change-feed insert per card frame.

        SQLite also splits the one history bulk insert at its variable limit, so
        there the inserts are left out; Postgres counts them.
        """
        with CaptureQueriesContext(connection) as ctx:
            self.rename({old: new}, ["Pending", new, "Blocked"])
        skip = ['INSERT INTO "board_events"']
        if connection.vendor == "sqlite":
            skip.append('INSERT INTO "card_activities"')
        return len([q for q in ctx.captured_queries if not q["sql"].startswith(tuple(skip))])

    def test_query_count_does_not_grow_with_the_cards(self):
        self.fill(1)
        self.queries("Approved", "Signed off")  # warm caches
        few = self.queries("Signed off", "Approved")
        self.fill(58)
        self.assertEqual(self.queries("Approved", "Signed off"), few)
        self.fill(41, value="Signed off")
        over_cap = self.queries("Signed off", "Approved")
        self.fill(199)
        self.assertEqual(self.queries("Approved", "Signed off"), over_cap)


class ChoiceUsageTests(_RenameFixture, TestCase):
    def setUp(self):
        self.build()
        self.hold(self.make_card("Archived", 5, archived_at=timezone.now()), "Approved")
        self.hold(self.make_card("Orphan", 6), "Long gone")
        CustomFieldValue.objects.filter(card=self.blocked).delete()

    def test_counts_live_and_archived_in_choice_order_with_zeros(self):
        self.client.get(self.url("choice-usage/"))
        with CaptureQueriesContext(connection) as ctx:
            resp = self.client.get(self.url("choice-usage/"))
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data, {"choices": [
            {"choice": "Pending", "cards": 1, "archived_cards": 0},
            {"choice": "Approved", "cards": 1, "archived_cards": 1},
            {"choice": "Blocked", "cards": 0, "archived_cards": 0},
        ]})
        reads = [q for q in ctx.captured_queries if '"custom_field_values"' in q["sql"]]
        self.assertEqual(len(reads), 1)

    def test_any_dropdown_but_no_other_type(self):
        CustomFieldDefinition.objects.filter(pk=self.dim.pk).update(is_dimension=False)
        self.assertEqual(self.client.get(self.url("choice-usage/")).status_code, 200)
        text = CustomFieldDefinition.objects.create(board=self.board, name="Note", field_type="text", position=7)
        self.assertEqual(self.client.get(self.url("choice-usage/", field=text)).status_code, 404)

    def test_board_admins_only(self):
        for role, status in (
            (BoardMembership.Role.ADMIN, 200), (BoardMembership.Role.MEMBER, 403),
            (BoardMembership.Role.VIEWER, 403), (None, 404),
        ):
            with self.subTest(role=role):
                user = User.objects.create_user(username=f"usage-{role}", password="pass")
                if role is not None:
                    BoardMembership.objects.create(board=self.board, user=user, role=role)
                client = APIClient()
                client.force_authenticate(user)
                self.assertEqual(client.get(self.url("choice-usage/")).status_code, status)

    def test_a_field_on_another_board_is_404(self):
        other = _make_board(self.admin, name="Other")
        resp = self.client.get(f"/api/v1/boards/{other.pk}/custom-fields/{self.dim.pk}/choice-usage/")
        self.assertEqual(resp.status_code, 404)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ChoiceRenameLockTests(_RenameFixture, TransactionTestCase):
    """Board, cards, definition: a rename and a card write queue, they never deadlock."""

    def setUp(self):
        self.build()

    def _run(self, name, fn, results):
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

    def race(self, write):
        """Hold ``write`` right after its card lock, start the rename, then let go."""
        held, release, results = threading.Event(), threading.Event(), {}
        real = card_services.lock_card_for_write

        def hold(*args, **kwargs):
            locked = real(*args, **kwargs)
            if threading.current_thread().name == "write":
                held.set()
                release.wait(HOLD_TIMEOUT)
            return locked

        # Patched once, here in the main thread: a patch inside a thread leaks.
        with mock.patch("boards.services.cards.lock_card_for_write", side_effect=hold):
            writer, renamer = self._run("write", write, results), None
            try:
                self.assertTrue(held.wait(HOLD_TIMEOUT), "the card write never locked the card")
                renamer = self._run("rename", lambda: self.patch({
                    "choices": ["Pending", "Signed off", "Blocked"],
                    "choice_renames": {"Approved": "Signed off"},
                }, client=self._client()), results)
                assert_blocked_on_lock(self, renamer, "the rename did not wait for the card write")
            finally:
                release.set()
                writer.join(HOLD_TIMEOUT)
                if renamer is not None:
                    renamer.join(HOLD_TIMEOUT)
        self.assertEqual(results, {"write": 200, "rename": 200})

    def test_against_a_plan_write_for_the_same_field(self):
        """The plan write holds the card and still wants the definition row."""
        self.race(lambda: self._client().put(
            self.plan_url(self.done, self.dim), {"next_action": "New"}, format="json",
        ))
        self.expect_values("Pending", "Signed off", "Blocked")
        self.assertEqual(CardDimensionPlan.objects.get(card=self.done).next_action, "New")

    def test_a_value_written_first_is_renamed_too(self):
        self.race(lambda: self._client().patch(
            f"/api/v1/boards/{self.board.pk}/cards/{self.pending.pk}/",
            {"custom_field_values": [{"field_definition": self.dim.pk, "value": "Approved"}]}, format="json",
        ))
        self.expect_values("Signed off", "Signed off", "Blocked")

    def test_a_create_waiting_for_a_rename_cannot_store_the_old_name(self):
        """The rename holds the locks; the create has already validated the old name."""
        from boards.views import custom_fields as views

        held, release, results = threading.Event(), threading.Event(), {}
        real = views.rename_choice_values

        def hold(*args, **kwargs):
            held.set()
            release.wait(HOLD_TIMEOUT)
            return real(*args, **kwargs)

        body = {
            "title": "Created", "column": self.column.pk, "swimlane": self.lane.pk,
            "custom_field_values": [{"field_definition": self.dim.pk, "value": "Approved"}],
        }
        with mock.patch.object(views, "rename_choice_values", side_effect=hold):
            renamer, creator = self._run("rename", lambda: self.patch({
                "choices": ["Pending", "Signed off", "Blocked"], "choice_renames": {"Approved": "Signed off"},
            }, client=self._client()), results), None
            try:
                self.assertTrue(held.wait(HOLD_TIMEOUT), "the rename never reached its writes")
                creator = self._run("create", lambda: self._client().post(
                    f"/api/v1/boards/{self.board.pk}/cards/", body, format="json",
                ), results)
                assert_blocked_on_lock(self, creator, "the create did not wait for the rename")
            finally:
                release.set()
                renamer.join(HOLD_TIMEOUT)
                if creator is not None:
                    creator.join(HOLD_TIMEOUT)
        self.assertEqual(results, {"rename": 200, "create": 400})
        self.assertFalse(Card.objects.filter(title="Created").exists())
        self.expect_values("Pending", "Signed off", "Blocked")

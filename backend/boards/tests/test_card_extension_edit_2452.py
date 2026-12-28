"""Editing a card-detail extension section (#2452).

``PATCH .../cards/{c}/extensions/{ext_id}/``: who may edit, the one ``404`` for
an unknown and a hidden extension, value checks, rollback, the content-free
History row, and the role-gated ``card.extension_changed`` frame (Security
Invariants Rules 8 and 12). The extension double writes a real row (a group's
description, on no board surface), so a rollback is observable in the database.
"""
import asyncio
import json
import logging
import threading
from unittest import mock, skipUnless
from unittest.mock import AsyncMock

from django.contrib.auth.models import AnonymousUser
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import connection, connections, transaction
from django.test import SimpleTestCase, TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.test import APIClient

from accounts.tests.ws_helpers import bound_scope
from boards import hooks
from boards.broadcast import EVT_CARD_EXTENSION_CHANGED, broadcast_board_event
from boards.consumers import BoardConsumer, _now
from boards.models import BoardEvent, BoardMembership, Card, CardActivity
from boards.permissions import (
    card_detail_extension_edit_min_role,
    card_detail_extension_editable_for_role,
    role_audience_visible,
)
from boards.services import card_extensions
from boards.services.errors import CardNotFound
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.tests.lock_wait import assert_blocked_on_lock
from groups.models import Group

Role = BoardMembership.Role
#: Letters, so no id or timestamp in a response can contain it (#2866).
NEEDLE = "Zephyrine-ext-needle"
BROADCAST = "boards.broadcast.broadcast_board_event"
LOGGER = "boards.services.card_extensions"


class EditExt:
    """A record kept as JSON in a ``Group`` row's description, one per card."""

    id = "deal"
    min_role = "viewer"
    edit_min_role = "member"

    def __init__(self, **attrs):
        self.updates = []
        self.after_update = None
        for key, value in attrs.items():
            setattr(self, key, value)

    def row(self, card):
        return Group.objects.get_or_create(
            name=f"ext-record-{card.pk}", owner_id=card.board.owner_id,
            defaults={"description": json.dumps({"amount": 12, "stage": "Draft", "renews": None, "note": "one line"})},
        )[0]

    def section(self, card, user, role):
        data = json.loads(self.row(card).description)
        return {"title": f"Deal {NEEDLE}", "fields": [
            {"key": "amount", "label": "Amount", "type": "number", "value": data["amount"], "editable": True},
            {"key": "stage", "label": "Stage", "type": "choice", "value": data["stage"],
             "choices": ["Draft", "Signed"], "editable": True},
            {"key": "renews", "label": "Renews", "type": "date", "value": data["renews"], "editable": True},
            {"key": "note", "label": "Note", "type": "text", "value": data["note"], "editable": True},
            {"key": "locked", "label": "Locked", "type": "text", "value": "fixed"},
        ]}

    def update(self, card, user, role, values):
        self.updates.append((card.pk, user.pk, role, dict(values)))
        row = self.row(card)
        row.description = json.dumps({**json.loads(row.description), **values})
        row.save(update_fields=["description"])
        if self.after_update is not None:
            self.after_update()


def _raise(exc):
    def boom(*args, **kwargs):
        raise exc
    return boom


class EditBase(TestCase):
    def setUp(self):
        self.owner = _make_user()
        self.board = _make_board(self.owner)
        self.col = _make_column(self.board)
        self.lane = _make_swimlane(self.board)
        self.users = {}
        for role in (Role.VIEWER, Role.COLLABORATOR, Role.MEMBER, Role.ADMIN):
            self.users[role] = self._member(role)
        self.member = self.users[Role.MEMBER]
        self.card = _make_card(self.col, self.lane, created_by=self.member)
        self.ext = EditExt()
        patcher = mock.patch.object(hooks, "CARD_DETAIL_EXTENSIONS", [self.ext])
        patcher.start()
        self.addCleanup(patcher.stop)

    def _member(self, role, **extra):
        user = _make_user()
        BoardMembership.objects.create(board=self.board, user=user, role=role, **extra)
        return user

    def register(self, *exts):
        hooks.CARD_DETAIL_EXTENSIONS[:] = exts

    def url(self, ext_id="deal", card=None):
        return f"/api/v1/boards/{self.board.pk}/cards/{(card or self.card).pk}/extensions/{ext_id}/"

    def patch(self, user=None, values=..., *, ext_id="deal", card=None, body=None):
        client = APIClient()
        client.force_authenticate(user or self.member)
        if body is None:
            body = {"values": {"stage": "Signed"} if values is ... else values}
        with mock.patch(BROADCAST) as self.broadcast, self.captureOnCommitCallbacks(execute=True):
            return client.patch(self.url(ext_id, card), body, format="json")

    def get(self, user=None, card=None):
        client = APIClient()
        client.force_authenticate(user or self.member)
        res = client.get(f"/api/v1/boards/{self.board.pk}/cards/{(card or self.card).pk}/extensions/")
        self.assertEqual(res.status_code, 200)
        return res

    def stored(self):
        return json.loads(self.ext.row(self.card).description)

    def history(self):
        return CardActivity.objects.filter(event_type="extension_edited")

    def assertNothingHappened(self):
        self.assertEqual(self.history().count(), 0)
        self.broadcast.assert_not_called()


class HappyPathTests(EditBase):
    def test_edit_saves_returns_the_section_writes_history_and_a_frame(self):
        version = self.card.version
        res = self.patch(values={"stage": "Signed", "note": "  padded  "})
        self.assertEqual(res.status_code, 200, res.content)
        fields = {f["key"]: f for f in res.json()["section"]["fields"]}
        self.assertEqual((fields["stage"]["value"], fields["note"]["value"]), ("Signed", "padded"))
        self.assertEqual(self.get().json()["sections"], [res.json()["section"]])
        self.assertEqual(self.ext.updates, [
            (self.card.pk, self.member.pk, "member", {"stage": "Signed", "note": "padded"}),
        ])
        row = self.history().get()
        self.assertEqual((row.actor, row.from_value, row.to_value, row.item_text), (self.member, "", "", None))
        self.broadcast.assert_called_once_with(
            self.board.pk, "card.extension_changed", {"card_id": self.card.pk},
            actor_id=self.member.pk, audience_min_role="viewer",
        )
        self.card.refresh_from_db()
        self.assertEqual(self.card.version, version)

    def test_only_changed_keys_reach_update(self):
        self.patch(values={"stage": "Signed", "amount": 12, "note": "one line"})
        self.assertEqual(self.ext.updates[0][3], {"stage": "Signed"})

    def test_no_real_change_is_a_200_with_no_call_row_or_frame(self):
        res = self.patch(values={"stage": "Draft", "renews": ""})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["section"]["id"], "deal")
        self.assertEqual(self.ext.updates, [])
        self.assertNothingHappened()

    def test_null_and_empty_clear_a_field(self):
        for empty in (None, "", "   "):
            with self.subTest(empty=empty):
                self.patch(values={"note": "text"})
                self.assertEqual(self.patch(values={"note": empty}).status_code, 200)
                self.assertIsNone(self.stored()["note"])

    def test_null_section_when_the_edit_makes_it_disappear(self):
        self.ext.after_update = lambda: setattr(self.ext, "section", lambda *a: None)
        res = self.patch()
        self.assertEqual((res.status_code, res.json()), (200, {"section": None}))
        self.assertEqual(self.history().count(), 1)

    def test_the_frame_carries_the_extensions_own_min_role(self):
        self.ext.min_role = "collaborator"
        self.patch()
        self.assertEqual(self.broadcast.call_args.kwargs["audience_min_role"], "collaborator")


class RoleMatrixTests(EditBase):
    def _status(self, user, card=None):
        value = "Signed" if json.loads(self.ext.row(card or self.card).description)["stage"] == "Draft" else "Draft"
        before = len(self.ext.updates)
        res = self.patch(user, {"stage": value}, card=card)
        self.assertEqual(len(self.ext.updates) - before, 1 if res.status_code == 200 else 0)
        # What GET offers and what PATCH accepts are the same answer.
        if res.status_code != 404:
            [section] = self.get(user, card).json()["sections"]
            self.assertEqual(any(f.get("editable") for f in section["fields"]), res.status_code == 200)
        return res.status_code

    def test_each_role_against_each_edit_min_role(self):
        site = _make_user(is_superuser=True)
        moderator = self._member(Role.MEMBER, is_moderator=True)
        others = _make_card(self.col, self.lane, title="Other", position=1, created_by=self.owner)
        actors = {
            "viewer": (self.users[Role.VIEWER], self.card),
            "collaborator": (self.users[Role.COLLABORATOR], self.card),
            "member_own": (self.member, self.card),
            "member_others": (self.member, others),
            "moderator": (moderator, others),
            "admin": (self.users[Role.ADMIN], others),
            "site_admin": (site, others),
        }
        member_up = {"member_own", "moderator", "admin", "site_admin"}
        admin_up = {"admin", "site_admin"}
        cases = {
            "member": member_up, "admin": admin_up, "site_admin": {"site_admin"},
            # Below member is raised to member, never honored.
            "viewer": member_up, "collaborator": member_up,
            # Unset or invalid is admin.
            None: admin_up, "Member": admin_up, 3: admin_up,
        }
        for declared, allowed in cases.items():
            self.ext.edit_min_role = declared
            for name, (user, card) in actors.items():
                with self.subTest(edit_min_role=declared, actor=name):
                    self.assertEqual(self._status(user, card), 200 if name in allowed else 403)

    def test_a_collaborators_or_viewers_own_card_does_not_help(self):
        # Declaring the low role outright must not help either: it is raised to member.
        for position, role in enumerate((Role.VIEWER, Role.COLLABORATOR), start=2):
            self.ext.edit_min_role = role.value
            card = _make_card(
                self.col, self.lane, title=f"Mine {role}", position=position, created_by=self.users[role],
            )
            with self.subTest(role.value):
                self.assertEqual(self._status(self.users[role], card), 403)

    def test_outsider_and_anonymous(self):
        self.assertEqual(self.patch(_make_user()).status_code, 404)
        self.assertIn(APIClient().patch(self.url(), {"values": {"stage": "Signed"}}, format="json").status_code, (401, 403))
        self.assertEqual(self.ext.updates, [])

    def test_403_bodies(self):
        self.assertEqual(self.patch(self.users[Role.VIEWER]).json(), {"detail": "You can't edit this section."})
        others = _make_card(self.col, self.lane, title="Other", position=1, created_by=self.owner)
        self.assertEqual(self.patch(card=others).json(), {"detail": "You can only edit cards you created."})
        self.ext.update = None
        self.assertEqual(self.patch().json(), {"detail": "You can't edit this section."})
        self.assertNothingHappened()

    def test_a_raising_edit_min_role_is_editable_by_nobody(self):
        # AttributeError too: getattr with a default would read it as undeclared, which is admin.
        for error in (RuntimeError, AttributeError):
            class Boom(EditExt):
                @property
                def edit_min_role(self, error=error):
                    raise error(NEEDLE)

            ext = Boom()
            self.register(ext)
            with self.subTest(error.__name__), self.assertLogs("boards.permissions", logging.WARNING) as logs:
                self.assertEqual(self.patch(self.owner).status_code, 403)
                self.assertNotIn(NEEDLE, "\n".join(logs.output))
                self.assertEqual(ext.updates, [])

    def test_edit_role_is_never_below_the_read_role(self):
        self.ext.min_role, self.ext.edit_min_role = "admin", "member"
        self.assertEqual(card_detail_extension_edit_min_role(self.ext), "admin")

    def test_absent_or_unknown_role_edits_nothing(self):
        """#1075: the absent-input branch, next to the populated case."""
        self.assertTrue(card_detail_extension_editable_for_role(self.ext, "member"))
        for role in (None, "", "owner"):
            self.assertFalse(card_detail_extension_editable_for_role(self.ext, role))


class NotFoundTests(EditBase):
    def test_unknown_malformed_hidden_and_no_section_answer_one_body(self):
        hidden = EditExt(id="secret", min_role="admin")
        nothing = EditExt(id="nothing", section=lambda *a: None)
        self.register(self.ext, hidden, nothing)
        bodies = {}
        for ext_id in ("unknown", "Bad Id!", "x" * 300, "secret", "nothing"):
            # A wrong body changes nothing: the 404 comes first.
            for body in ({"values": {"stage": "Signed"}}, {"values": 3}, []):
                res = self.patch(ext_id=ext_id, body=body)
                self.assertEqual(res.status_code, 404, (ext_id, body))
                bodies[(ext_id, str(body))] = res.content
        self.assertEqual(len(set(bodies.values())), 1)
        self.assertEqual(hidden.updates + nothing.updates + self.ext.updates, [])
        self.assertNothingHappened()

    def test_a_duplicate_id_and_one_past_the_cap_are_not_editable(self):
        twin = EditExt()
        past = EditExt(id="past")
        fillers = [EditExt(id=f"f{i}") for i in range(card_extensions.MAX_SECTIONS - 1)]
        self.register(self.ext, twin, *fillers, past)
        self.assertEqual(self.patch().status_code, 200)
        self.assertEqual((len(self.ext.updates), twin.updates), (1, []))
        self.assertEqual(self.patch(ext_id="past").status_code, 404)
        self.assertEqual(past.updates, [])

    def test_missing_card_and_card_on_another_board(self):
        other = _make_board(self.member)
        elsewhere = _make_card(_make_column(other), _make_swimlane(other))
        self.assertEqual(self.patch(card=elsewhere).status_code, 404)
        self.assertEqual(self.patch(card=mock.Mock(pk=999999)).status_code, 404)

    def test_archived_card_is_404_and_offers_no_edit(self):
        self.card.archived_at = timezone.now()
        self.card.save(update_fields=["archived_at"])
        res = self.patch()
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.content, self.patch(ext_id="unknown").content)
        self.assertNothingHappened()
        self.assertNotIn(b"editable", self.get().content)

    def test_absent_inputs_fail_closed(self):
        """#1075: no board, card, user or role is a 404 and calls nothing."""
        good = {
            "board": self.board, "card_id": self.card.pk, "user": self.member, "role": "member",
            "ext_id": "deal", "values": {"stage": "Signed"},
        }
        for absent in (
            {"board": None}, {"card_id": None}, {"user": None}, {"user": AnonymousUser()},
            {"role": None}, {"role": "owner"}, {"ext_id": None},
        ):
            with self.subTest(absent=absent), self.assertRaises(CardNotFound):
                card_extensions.update_section(**{**good, **absent})
        self.assertEqual(self.ext.updates, [])
        self.assertIsNotNone(card_extensions.update_section(**good))


class MovedCardTests(EditBase):
    def test_a_card_moved_to_another_board_before_the_lock_is_not_edited(self):
        other = _make_board(self.owner)
        Card.objects.filter(pk=self.card.pk).update(board=other)
        with self.assertRaises(card_extensions.CardNotFound):
            card_extensions.update_section(
                board=self.board, card_id=self.card.pk, user=self.owner, role="admin",
                ext_id="deal", values={"stage": "Signed"},
            )
        self.assertEqual(self.ext.updates, [])
        self.assertEqual(self.history().count(), 0)


class ValueTests(EditBase):
    def assertRefused(self, values, errors):
        res = self.patch(values=values)
        self.assertEqual((res.status_code, res.json()), (400, {"values": errors}), values)
        self.assertEqual(self.ext.updates, [])
        self.assertNothingHappened()

    def test_a_body_that_is_not_an_object_of_values(self):
        whole = {"values": ["Send an object of field values."]}
        for body in ({}, [], {"values": []}, {"values": {}}, {"values": "x"}, {"values": None},
                     {"values": {f"k{i}": 1 for i in range(31)}}):
            res = self.patch(body=body)
            self.assertEqual((res.status_code, res.json()), (400, whole), body)
        self.assertNothingHappened()

    def test_each_type_refuses_a_wrong_value_with_fixed_copy(self):
        text = "Use at most 500 characters on one line."
        for key, bad, message in (
            ("stage", "Lost", "Choose one of the listed options."),
            ("stage", 3, "Choose one of the listed options."),
            ("amount", "12", "Enter a number."), ("amount", True, "Enter a number."),
            ("amount", 2**53, "Enter a number."), ("amount", 10**400, "Enter a number."),
            ("renews", "12/01/2026", "Enter a date as YYYY-MM-DD."),
            ("renews", "2026-13-01", "Enter a date as YYYY-MM-DD."),
            ("note", "x" * 501, text), ("note", "a\nb", text), ("note", "a\tb", text),
            ("note", "a\x00b", text), ("note", "a\u202eb", text), ("note", 5, text), ("note", ["a"], text),
        ):
            with self.subTest(key=key, bad=str(bad)[:20]):
                self.assertRefused({key: bad}, {key: [message]})

    def test_unknown_and_read_only_keys_read_the_same(self):
        self.assertRefused(
            {"locked": "x", "nope": "x", "stage": "Signed"},
            {"locked": ["This field can't be edited."], "nope": ["This field can't be edited."]},
        )

    def test_values_the_control_cannot_hold_are_read_only(self):
        self.ext.section = lambda *a: {"title": "T", "fields": [
            {"key": "lines", "label": "L", "type": "text", "value": "a\nb", "editable": True},
            {"key": "tab", "label": "L", "type": "text", "value": "a\tb", "editable": True},
            {"key": "big", "label": "L", "type": "number", "value": 2**53, "editable": True},
            {"key": "truthy", "label": "L", "type": "text", "value": "a", "editable": 1},
            {"key": "edge", "label": "L", "type": "number", "value": 2**53 - 1, "editable": True},
            {"key": "empty", "label": "L", "type": "text", "value": None, "editable": True},
        ]}
        fields = self.get().json()["sections"][0]["fields"]
        self.assertEqual([f["key"] for f in fields if "editable" in f], ["edge", "empty"])
        self.assertRefused({"lines": "x"}, {"lines": ["This field can't be edited."]})

    def test_a_refusal_by_the_extension_never_echoes_its_text(self):
        for exc in (DjangoValidationError(NEEDLE), DRFValidationError({"stage": [NEEDLE]})):
            self.ext.after_update = _raise(exc)
            with self.subTest(exc=type(exc).__name__), self.assertLogs(LOGGER, logging.WARNING) as logs:
                res = self.patch()
                self.assertEqual((res.status_code, res.json()), (400, {"values": ["This value was not accepted."]}))
            self.assertNotIn(NEEDLE, "\n".join(logs.output))
            self.assertEqual(self.stored()["stage"], "Draft")
            self.assertNothingHappened()


class FailureTests(EditBase):
    BODY = {"detail": "This section could not be saved. Please try again.", "code": "extension_failed"}

    def assertFailedAndRolledBack(self, res, logs):
        self.assertEqual((res.status_code, res.json()), (503, self.BODY))
        self.assertNotIn(NEEDLE, "\n".join(logs.output))
        self.assertNothingHappened()

    def test_a_crash_in_update_rolls_back_the_extensions_own_write(self):
        self.ext.row(self.card)
        self.ext.after_update = _raise(RuntimeError(NEEDLE))
        with self.assertLogs(LOGGER, logging.WARNING) as logs:
            res = self.patch()
        self.assertFailedAndRolledBack(res, logs)
        self.assertEqual(len(self.ext.updates), 1)
        self.assertEqual(self.stored()["stage"], "Draft")

    def test_a_crash_or_invalid_shape_in_the_second_section_rolls_back(self):
        self.ext.row(self.card)
        for section in (_raise(RuntimeError(NEEDLE)), lambda *a: {"title": NEEDLE, "fields": []}):
            self.ext.after_update = lambda section=section: setattr(self.ext, "section", section)
            with self.assertLogs(LOGGER, logging.WARNING) as logs:
                res = self.patch()
            self.assertFailedAndRolledBack(res, logs)
            del self.ext.section
            self.assertEqual(self.stored()["stage"], "Draft")

    @skipUnless(connection.vendor == "postgresql", "SQLite is not checked before COMMIT")
    def test_a_foreign_key_the_extension_broke_is_its_failure(self):
        """PostgreSQL would report it at COMMIT, as a 500 with the values in the log."""
        self.ext.row(self.card)
        self.ext.after_update = lambda: BoardMembership.objects.create(
            board_id=self.board.pk, user_id=2**31 - 5, role=Role.VIEWER)
        with self.assertLogs(LOGGER, logging.WARNING) as logs:
            res = self.patch()
        self.assertFailedAndRolledBack(res, logs)
        self.assertNotIn(str(2**31 - 5), "\n".join(logs.output))
        self.assertEqual(self.stored()["stage"], "Draft")

    def test_the_frame_is_sent_before_the_extensions_own_on_commit_work(self):
        order = []
        self.ext.after_update = lambda: transaction.on_commit(lambda: order.append(self.broadcast.call_count))
        self.assertEqual(self.patch().status_code, 200)
        self.assertEqual(order, [1])

    def test_a_section_that_fails_before_the_edit(self):
        self.ext.section = _raise(RuntimeError(NEEDLE))
        with self.assertLogs(LOGGER, logging.WARNING) as logs:
            res = self.patch()
        self.assertFailedAndRolledBack(res, logs)
        self.assertEqual(self.ext.updates, [])

    def test_an_extensions_own_on_commit_work_is_dropped_with_the_edit(self):
        ran = []

        def queue_then_fail():
            transaction.on_commit(lambda: ran.append(1))
            raise RuntimeError("no")

        self.ext.after_update = queue_then_fail
        with self.assertLogs(LOGGER, logging.WARNING):
            self.patch()
        self.assertEqual(ran, [])


class ReadOnlyUnchangedTests(EditBase):
    def test_a_read_only_extensions_get_is_byte_identical(self):
        fields = [{"key": "a", "label": "A", "type": "text", "value": "x", "editable": True}]
        self.ext.section = lambda *a: {"title": "T", "fields": fields}
        self.ext.update = None
        self.assertEqual(
            self.get(self.owner).content,
            b'{"sections":[{"id":"deal","title":"T","group":"about",'
            b'"fields":[{"key":"a","label":"A","type":"text","value":"x"}]}]}',
        )

    def test_a_read_only_extension_costs_no_moderator_lookup(self):
        self.ext.update = None
        with mock.patch.object(card_extensions, "can_modify_others_content") as lookup:
            self.get()
        lookup.assert_not_called()


class LeakTests(EditBase):
    def test_no_other_surface_carries_the_edit(self):
        self.patch(values={"note": f"value {NEEDLE}"})
        client = APIClient()
        client.force_authenticate(self.owner)
        base = f"/api/v1/boards/{self.board.pk}"
        card = f"{base}/cards/{self.card.pk}"
        for url in (
            f"{card}/timeline/", f"{card}/activities/", f"{card}/", f"{base}/events/?after=0",
            f"{base}/export/?format=json&include_history=true",
        ):
            res = client.get(url)
            self.assertEqual(res.status_code, 200, url)
            raw = b"".join(res.streaming_content) if res.streaming else res.content
            self.assertNotIn(NEEDLE.encode(), raw, url)
            self.assertNotIn(b'"deal"', raw, url)
        entry = client.get(f"{card}/timeline/?event_types=field").json()["results"][0]
        self.assertEqual(entry["event_type"], "extension_edited")
        self.assertEqual(entry["data"], {"event_type": "extension_edited", "from_value": "", "to_value": ""})
        self.assertEqual(entry["actor"]["id"], self.member.pk)
        self.assertNotIn("deal", json.dumps(entry))

    def test_nothing_reaches_the_change_feed(self):
        before = BoardEvent.objects.count()
        self.patch()
        self.assertEqual(BoardEvent.objects.count(), before)


class RoleAudienceTests(SimpleTestCase):
    def test_gate(self):
        event = EVT_CARD_EXTENSION_CHANGED
        for audience, role, visible in (
            ("member", "member", True), ("member", "admin", True), ("member", "site_admin", True),
            ("member", "collaborator", False), ("viewer", "viewer", True),
            # #1075: an absent or malformed audience, or an absent role, drops it.
            (None, "site_admin", False), ("", "site_admin", False), ("owner", "site_admin", False),
            (3, "site_admin", False), (["member"], "site_admin", False),
            ("viewer", None, False), ("viewer", "owner", False),
        ):
            with self.subTest(audience=audience, role=role):
                self.assertEqual(role_audience_visible(event, audience, role), visible)

    def test_an_ordinary_frame_is_gated_only_when_it_names_an_audience(self):
        self.assertTrue(role_audience_visible("card.updated", None, None))
        self.assertFalse(role_audience_visible("card.updated", "admin", "member"))

    def test_audience_rides_beside_the_envelope_never_in_it(self):
        layer = mock.Mock(group_send=AsyncMock())
        with mock.patch("boards.broadcast.get_channel_layer", return_value=layer):
            broadcast_board_event(7, EVT_CARD_EXTENSION_CHANGED, {"card_id": 1}, audience_min_role="member")
        message = layer.group_send.call_args.args[1]
        self.assertEqual(message["audience_min_role"], "member")
        self.assertEqual(message["payload"], {"event": "card.extension_changed", "data": {"card_id": 1}})


class ConsumerTests(TransactionTestCase):
    def setUp(self):
        self.owner = _make_user()
        self.board = _make_board(self.owner)
        self.subscriber = _make_user()

    def _consumer(self, role, fresh=True):
        BoardMembership.objects.update_or_create(
            board=self.board, user=self.subscriber, defaults={"role": role},
        )
        consumer = BoardConsumer()
        consumer.board_id = self.board.id
        consumer.room, consumer.channel_name = f"board_{self.board.id}", "test-channel"
        consumer.channel_layer, consumer.send, consumer.close = AsyncMock(), AsyncMock(), AsyncMock()
        consumer.scope = {
            "url_route": {"kwargs": {"board_id": self.board.id}}, "user": self.subscriber,
            **bound_scope(self.subscriber),
        }
        consumer._role = role
        consumer._access_verified_at = _now() if fresh else None
        return consumer

    def _delivered(self, consumer, **beside):
        payload = {"event": EVT_CARD_EXTENSION_CHANGED, "data": {"card_id": 1}}
        asyncio.run(consumer.board_event({"payload": payload, **beside}))
        if not consumer.send.called:
            return None
        return json.loads(consumer.send.call_args.kwargs["text_data"])

    def test_delivered_at_the_role_dropped_below_and_without_an_audience(self):
        self.assertEqual(
            self._delivered(self._consumer("member"), audience_min_role="member"),
            {"event": "card.extension_changed", "data": {"card_id": 1}},
        )
        self.assertIsNone(self._delivered(self._consumer("viewer"), audience_min_role="member"))
        self.assertIsNone(self._delivered(self._consumer("admin")))

    def test_dropped_after_a_demotion(self):
        consumer = self._consumer("admin", fresh=False)
        BoardMembership.objects.filter(board=self.board, user=self.subscriber).update(role="viewer")
        self.assertIsNone(self._delivered(consumer, audience_min_role="admin"))
        consumer.close.assert_not_called()


@skipUnless(connection.vendor == "postgresql", "row locks need PostgreSQL")
class ConcurrentEditTests(TransactionTestCase):
    def test_two_fields_edited_at_once_both_persist(self):
        owner = _make_user()
        board = _make_board(owner)
        card = _make_card(_make_column(board), _make_swimlane(board), created_by=owner)
        ext = EditExt()
        ext.row(card)
        holding, release, results = threading.Event(), threading.Event(), {}

        def pause_first():
            if not holding.is_set():
                holding.set()
                release.wait(10)

        ext.after_update = pause_first

        def edit(name, values):
            try:
                results[name] = card_extensions.update_section(
                    board=board, card_id=card.pk, user=owner, role="admin", ext_id="deal", values=values,
                )
            finally:
                connections.close_all()

        # Patched once in the main thread: a patch inside a thread leaks.
        with mock.patch.object(hooks, "CARD_DETAIL_EXTENSIONS", [ext]), mock.patch(BROADCAST):
            first = threading.Thread(target=edit, args=("first", {"stage": "Signed"}))
            second = threading.Thread(target=edit, args=("second", {"note": "second"}))
            first.start()
            self.assertTrue(holding.wait(10))
            second.start()
            try:
                assert_blocked_on_lock(self, second, "the second edit must wait for the first")
            finally:
                release.set()
            first.join(10)
            second.join(10)
        data = json.loads(ext.row(card).description)
        self.assertEqual((data["stage"], data["note"]), ("Signed", "second"))
        self.assertEqual(set(results), {"first", "second"})
        self.assertEqual(CardActivity.objects.filter(card=card, event_type="extension_edited").count(), 2)

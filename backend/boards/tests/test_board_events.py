"""Coverage for the board change feed — model, write path, endpoint, retention (#1114).

The feed's whole promise is that a consumer outside the Django process can drop
its WebSocket and still find out what it missed. That promise has four load-
bearing parts, and each gets its own class below:

* every event type the broadcast surface emits actually lands in the table
  (``EveryEmittedEventIsPersistedTests``) — a type that is broadcast but not
  persisted is an invisible hole in the feed that no consumer can detect;
* a rolled-back mutation writes no row and sends no frame
  (``RollbackWritesNothingTests``) — the feed must never describe a mutation the
  database refused;
* reads strip per-recipient fields exactly as the WebSocket consumer does
  (``ReadSideStrippingTests``) — otherwise the feed is a way to read back what
  the socket refuses to send;
* pruning bounds the table, and a cursor it removed fails loudly rather than
  returning a page that silently skips events (``RetentionAndGoneTests``, and
  ``PruneMarkTests`` for the per-board prune mark that makes the check exact),
  answering every cursor question from rows and marks the reader may see
  (``CursorFollowsFeedVisibilityTests``).
"""

import contextlib
import datetime
import types
from unittest.mock import patch

from django.core.management import call_command
from django.db import connection, transaction
from django.db.models import OuterRef
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from boards.broadcast import record_board_event
from boards.management.commands.prune_board_events import _MARK_CHUNK, record_pruned
from boards.models import BoardEvent, BoardEventPruneMark, BoardEventPruneTypeMark, BoardMembership, Card
from boards.permissions import PER_USER_EVENTS
from boards.services import cards as svc
from boards.services.feed import pruned_through, reader_position, reader_position_subquery
from boards.tests.conftest import (
    _make_board, _make_card, _make_column, _make_membership, _make_swimlane,
    _make_user,
)


def _render(card, movement=None):
    """Cheap payload renderer for direct service calls (see test_card_services)."""
    return {"id": card.pk, "title": card.title}


@contextlib.contextmanager
def _capture_frames():
    """Record what reaches the channel layer, without a running Redis.

    ``group_send`` has to be a real coroutine: ``broadcast_board_event`` calls it
    through ``async_to_sync``, and a plain callable would not exercise the code
    path production uses.
    """
    sent = []

    async def _group_send(group, message):
        sent.append((group, message))

    layer = types.SimpleNamespace(group_send=_group_send)
    with patch("boards.broadcast.get_channel_layer", return_value=layer):
        yield sent


class BoardEventTestBase(TestCase):
    def setUp(self):
        # Suppress the channel layer. Patched at the source module so every
        # indirect caller — including record_board_event's deferred publish — is
        # intercepted; see the note in boards.broadcast.record_board_event.
        self._broadcast_patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = self._broadcast_patcher.start()
        self.addCleanup(self._broadcast_patcher.stop)

        self.owner = _make_user("evt_owner")
        self.board = _make_board(self.owner, name="Feed Board")
        self.col_a = _make_column(self.board, "A", 0, allow_card_creation=True)
        self.col_b = _make_column(self.board, "B", 1)
        self.lane = _make_swimlane(self.board, "L", 0)

        self.member = _make_user("evt_member")
        _make_membership(self.board, self.member, BoardMembership.Role.MEMBER)
        self.viewer = _make_user("evt_viewer")
        _make_membership(self.board, self.viewer, BoardMembership.Role.VIEWER)

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def events(self, board=None):
        return list(
            BoardEvent.objects.filter(board_id=(board or self.board).id).order_by("id")
        )

    def event_types(self, board=None):
        return [e.event for e in self.events(board)]


class EveryEmittedEventIsPersistedTests(BoardEventTestBase):
    """A broadcast without a feed row is a hole the consumer cannot see.

    These drive the real write paths — HTTP endpoints and the card service — and
    assert the row landed, rather than calling ``record_board_event`` directly.
    Calling the helper would only prove the helper works; what can actually
    regress is a call site that goes back to a bare ``on_commit`` broadcast.
    """

    def test_card_lifecycle_events_are_persisted(self):
        card = svc.create_card(
            actor=self.owner, board=self.board, column_id=self.col_a.pk,
            swimlane_id=self.lane.pk,
            save=lambda position: _make_card(
                self.col_a, self.lane, title="C", position=position,
            ),
            render=_render,
        ).card
        svc.update_card(
            actor=self.owner, board=self.board, card=card,
            submitted={"title": "C2"},
            apply=lambda: Card.objects.filter(pk=card.pk).update(title="C2"),
            render=_render,
        )
        svc.move_card(
            actor=self.owner, board=self.board, card_id=card.pk,
            target_column_id=self.col_b.pk, target_swimlane_id=self.lane.pk,
            position=0, render=_render,
        )
        svc.archive_card(
            actor=self.owner, board=self.board, card_id=card.pk, render=_render,
        )
        svc.unarchive_card(
            actor=self.owner, board=self.board, card_id=card.pk, render=_render,
        )
        svc.delete_card(
            actor=self.owner, board=self.board,
            card=Card.objects.get(pk=card.pk),
        )

        self.assertEqual(
            self.event_types(),
            [
                "card.created", "card.updated", "card.moved",
                "card.archived", "card.unarchived", "card.deleted",
            ],
        )

    def test_persisted_payload_is_the_broadcast_payload(self):
        """The feed row and the frame must be the same data, not two renderings.

        ``captureOnCommitCallbacks(execute=True)`` is required throughout: a
        ``TestCase`` runs inside a transaction that is never committed, so
        ``on_commit`` callbacks are collected and dropped unless a test asks for
        them. Without it every broadcast assertion below would pass vacuously.
        """
        with self.captureOnCommitCallbacks(execute=True):
            card = svc.create_card(
                actor=self.owner, board=self.board, column_id=self.col_a.pk,
                swimlane_id=self.lane.pk,
                save=lambda position: _make_card(
                    self.col_a, self.lane, title="Same", position=position,
                ),
                render=_render,
            ).card
        row = self.events()[0]
        args, kwargs = self.broadcast.call_args
        self.assertEqual(row.data, args[2])
        self.assertEqual(kwargs["event_id"], row.pk)
        self.assertEqual(row.data["id"], card.pk)

    def test_actor_is_recorded(self):
        svc.create_card(
            actor=self.member, board=self.board, column_id=self.col_a.pk,
            swimlane_id=self.lane.pk,
            save=lambda position: _make_card(
                self.col_a, self.lane, title="Mine", position=position,
                created_by=self.member,
            ),
            render=_render,
        )
        self.assertEqual(self.events()[0].actor_id, self.member.pk)

    def test_structural_and_membership_events_are_persisted(self):
        """column.*, swimlane.*, label.*, member.*, board.* all reach the feed."""
        c = self.client_for(self.owner)
        b = self.board.pk

        col = c.post(f"/api/v1/boards/{b}/columns/", {"name": "New"}, format="json")
        self.assertEqual(col.status_code, 201)
        c.patch(f"/api/v1/boards/{b}/columns/{col.data['id']}/", {"name": "Ren"}, format="json")
        c.post(
            f"/api/v1/boards/{b}/columns/reorder/",
            {"order": [col.data["id"], self.col_a.pk, self.col_b.pk]}, format="json",
        )
        c.delete(f"/api/v1/boards/{b}/columns/{col.data['id']}/")

        lane = c.post(f"/api/v1/boards/{b}/swimlanes/", {"name": "L2"}, format="json")
        self.assertEqual(lane.status_code, 201)
        c.patch(f"/api/v1/boards/{b}/swimlanes/{lane.data['id']}/", {"name": "L3"}, format="json")
        c.post(
            f"/api/v1/boards/{b}/swimlanes/reorder/",
            {"order": [lane.data["id"], self.lane.pk]}, format="json",
        )
        c.delete(f"/api/v1/boards/{b}/swimlanes/{lane.data['id']}/")

        label = c.post(
            f"/api/v1/boards/{b}/labels/", {"name": "bug", "color": "#ff0000"}, format="json",
        )
        self.assertEqual(label.status_code, 201)
        c.patch(f"/api/v1/boards/{b}/labels/{label.data['id']}/", {"name": "defect"}, format="json")
        c.delete(f"/api/v1/boards/{b}/labels/{label.data['id']}/")

        outsider = _make_user("evt_outsider")
        c.post(f"/api/v1/boards/{b}/members/", {"user_id": outsider.pk}, format="json")
        c.post(
            f"/api/v1/boards/{b}/members/",
            {"user_id": outsider.pk, "role": "admin"}, format="json",
        )
        c.delete(f"/api/v1/boards/{b}/members/{outsider.pk}/")

        c.patch(f"/api/v1/boards/{b}/", {"name": "Renamed"}, format="json")
        c.post(f"/api/v1/boards/{b}/star/")

        self.assertEqual(
            self.event_types(),
            [
                "column.created", "column.updated", "column.reordered", "column.deleted",
                "swimlane.created", "swimlane.updated", "swimlane.reordered", "swimlane.deleted",
                "label.created", "label.updated", "label.deleted",
                "member.added", "member.updated", "member.removed",
                "board.updated", "board.star_changed",
            ],
        )

    def test_board_created_and_deleted_are_persisted(self):
        """board.deleted in particular — the row has to outlive its subject.

        This is the case a ``ForeignKey(Board, on_delete=CASCADE)`` could never
        satisfy: the cascade would remove the row in the same transaction that
        wrote it, and a consumer holding a cursor would never learn the board
        went away.
        """
        c = self.client_for(self.owner)
        created = c.post("/api/v1/boards/", {"name": "Ephemeral"}, format="json")
        self.assertEqual(created.status_code, 201)
        new_id = created.data["id"]
        self.assertEqual(
            [e.event for e in self.events(board=type("B", (), {"id": new_id})())],
            ["board.created"],
        )

        self.assertEqual(c.delete(f"/api/v1/boards/{new_id}/").status_code, 204)
        self.assertEqual(
            list(
                BoardEvent.objects.filter(board_id=new_id)
                .order_by("id").values_list("event", flat=True)
            ),
            ["board.created", "board.deleted"],
        )

    def test_board_created_and_updated_payloads_still_carry_is_starred(self):
        """Contract pin (#1559): ``is_starred`` stays in board.created/updated.

        The value is the ACTING user's and clients ignore it, but removing the
        field from a published event payload needs a major bump (1.x WebSocket
        contract). This fails if someone "fixes" #1559 on the server by
        dropping it.
        """
        c = self.client_for(self.owner)
        with self.captureOnCommitCallbacks(execute=True):
            created = c.post("/api/v1/boards/", {"name": "Pinned"}, format="json")
        self.assertEqual(created.status_code, 201)
        with self.captureOnCommitCallbacks(execute=True):
            updated = c.patch(
                f"/api/v1/boards/{self.board.pk}/", {"name": "Renamed"}, format="json"
            )
        self.assertEqual(updated.status_code, 200)

        payloads = {}
        for call in self.broadcast.call_args_list:
            _board_id, event, payload = call.args[:3]
            payloads.setdefault(event, payload)
        self.assertIn("board.created", payloads)
        self.assertIn("board.updated", payloads)
        self.assertIn("is_starred", payloads["board.created"])
        self.assertIn("is_starred", payloads["board.updated"])

    def test_saved_filter_events_are_persisted(self):
        c = self.client_for(self.owner)
        b = self.board.pk
        created = c.post(
            f"/api/v1/boards/{b}/saved-filters/",
            {"name": "Mine", "state_json": {"search": "x"}, "state_version": 1},
            format="json",
        )
        self.assertEqual(created.status_code, 201)
        c.delete(f"/api/v1/boards/{b}/saved-filters/{created.data['id']}/")
        self.assertEqual(
            self.event_types(), ["saved_filter.created", "saved_filter.deleted"],
        )

    def test_custom_field_events_are_persisted(self):
        """#1134: schema changes must reach the resumable feed, not just live sockets."""
        c = self.client_for(self.owner)
        base = f"/api/v1/boards/{self.board.pk}/custom-fields/"
        first = c.post(base, {"name": "One", "field_type": "text"}, format="json")
        second = c.post(base, {"name": "Two", "field_type": "text"}, format="json")
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        renamed = c.patch(f"{base}{first.data['id']}/", {"name": "Uno"}, format="json")
        self.assertEqual(renamed.status_code, 200)
        reordered = c.post(
            f"{base}reorder/", {"order": [second.data["id"], first.data["id"]]}, format="json"
        )
        self.assertEqual(reordered.status_code, 200)
        deleted = c.delete(f"{base}{first.data['id']}/")
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(
            self.event_types(),
            [
                "custom_field.created",
                "custom_field.created",
                "custom_field.updated",
                "custom_field.reordered",
                "custom_field.deleted",
            ],
        )
        events = self.events()
        self.assertTrue(all(e.actor_id == self.owner.pk for e in events))
        self.assertEqual(events[2].data["name"], "Uno")
        self.assertEqual(
            [f["id"] for f in events[3].data["custom_fields"]],
            [second.data["id"], first.data["id"]],
        )
        self.assertEqual(events[4].data, {"custom_field_uid": first.data["uid"]})

    def test_multi_select_definition_and_value_events_are_persisted(self):
        """#1391: a multi-select schema and value reach the feed as the
        serializer renders them — ``choices`` a list, ``value`` a string."""
        c = self.client_for(self.owner)
        b = self.board.pk
        created = c.post(
            f"/api/v1/boards/{b}/custom-fields/",
            {"name": "Platforms", "field_type": "multi_select", "choices": ["web", "ios"]},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        card = _make_card(self.col_a, self.lane, title="Ship it")
        updated = c.patch(
            f"/api/v1/boards/{b}/cards/{card.pk}/",
            {"custom_field_values": [
                {"field_definition": created.data["id"], "value": ["ios", "web"]}
            ]},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.data)
        events = {e.event: e for e in self.events()}
        self.assertEqual(events["custom_field.created"].data["field_type"], "multi_select")
        self.assertEqual(events["custom_field.created"].data["choices"], ["web", "ios"])
        self.assertEqual(
            events["card.updated"].data["custom_field_values"],
            [{"field_definition": created.data["id"], "value": '["web","ios"]'}],
        )

    def test_number_format_definition_events_are_persisted(self):
        """#1391 (MR B): the number-format options ride the definition events
        for both card and swimlane fields — additive keys, full serializer."""
        c = self.client_for(self.owner)
        b = self.board.pk
        created = c.post(
            f"/api/v1/boards/{b}/custom-fields/",
            {"name": "Budget", "field_type": "number", "number_prefix": "$",
             "number_decimals": 2},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        updated = c.patch(
            f"/api/v1/boards/{b}/custom-fields/{created.data['id']}/",
            {"number_suffix": " USD"}, format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.data)
        row = c.post(
            f"/api/v1/boards/{b}/swimlane-custom-fields/",
            {"name": "ARR", "field_type": "number", "number_suffix": "k"},
            format="json",
        )
        self.assertEqual(row.status_code, 201, row.data)
        events = {e.event: e.data for e in self.events()}
        self.assertEqual(
            {k: events["custom_field.created"][k] for k in ("number_prefix", "number_suffix", "number_decimals")},
            {"number_prefix": "$", "number_suffix": "", "number_decimals": 2},
        )
        self.assertEqual(events["custom_field.updated"]["number_suffix"], " USD")
        self.assertEqual(events["custom_field.updated"]["number_prefix"], "$")
        self.assertEqual(
            {k: events["swimlane_custom_field.created"][k] for k in ("number_prefix", "number_suffix", "number_decimals")},
            {"number_prefix": "", "number_suffix": "k", "number_decimals": None},
        )

    def test_number_style_rides_the_definition_events(self):
        """#3017: number_style is additive on the definition events, for both
        card and swimlane fields — the broadcast carries the serializer output."""
        c = self.client_for(self.owner)
        b = self.board.pk
        created = c.post(
            f"/api/v1/boards/{b}/custom-fields/",
            {"name": "Cost", "field_type": "number", "number_style": "currency",
             "number_prefix": "$", "number_decimals": 0},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        row = c.post(
            f"/api/v1/boards/{b}/swimlane-custom-fields/",
            {"name": "Done", "field_type": "number", "number_style": "percent",
             "number_suffix": "%"},
            format="json",
        )
        self.assertEqual(row.status_code, 201, row.data)
        events = {e.event: e.data for e in self.events()}
        self.assertEqual(events["custom_field.created"]["number_style"], "currency")
        self.assertEqual(events["swimlane_custom_field.created"]["number_style"], "percent")

    def test_choice_color_definition_events_are_persisted(self):
        """#1391 (MR C): ``choice_colors`` rides the definition events for both
        card and swimlane fields — an additive key on the full serializer,
        with ``choices`` still a plain string list."""
        c = self.client_for(self.owner)
        b = self.board.pk
        created = c.post(
            f"/api/v1/boards/{b}/custom-fields/",
            {"name": "Severity", "field_type": "dropdown", "choices": ["Low", "High"],
             "choice_colors": {"High": "red"}},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        updated = c.patch(
            f"/api/v1/boards/{b}/custom-fields/{created.data['id']}/",
            {"choices": ["Low", "Critical"]}, format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.data)
        row = c.post(
            f"/api/v1/boards/{b}/swimlane-custom-fields/",
            {"name": "Tier", "field_type": "multi_select", "choices": ["Gold"],
             "choice_colors": {"Gold": "amber"}},
            format="json",
        )
        self.assertEqual(row.status_code, 201, row.data)
        events = {e.event: e.data for e in self.events()}
        self.assertEqual(events["custom_field.created"]["choice_colors"], {"High": "red"})
        self.assertEqual(events["custom_field.created"]["choices"], ["Low", "High"])
        # The rename pruned High's color, and the event says so.
        self.assertEqual(events["custom_field.updated"]["choice_colors"], {})
        self.assertEqual(
            events["swimlane_custom_field.created"]["choice_colors"], {"Gold": "amber"}
        )

    def test_custom_field_schema_change_replays_from_a_cursor(self):
        c = self.client_for(self.owner)
        cursor = record_board_event(self.board.id, "card.created", {"n": 0})
        created = c.post(
            f"/api/v1/boards/{self.board.pk}/custom-fields/",
            {"name": "Missed", "field_type": "number"},
            format="json",
        )
        self.assertEqual(created.status_code, 201)
        resp = self.client_for(self.viewer).get(
            f"/api/v1/boards/{self.board.pk}/events/?after={cursor}"
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual([e["event"] for e in resp.data["results"]], ["custom_field.created"])
        self.assertEqual(resp.data["results"][0]["data"]["name"], "Missed")

    def test_broadcast_frame_carries_the_event_id(self):
        """``event_id`` is additive: the frozen {event, data} envelope is intact."""
        self._broadcast_patcher.stop()
        try:
            with _capture_frames() as sent:
                with self.captureOnCommitCallbacks(execute=True):
                    event_id = record_board_event(
                        self.board.id, "card.created", {"id": 1}, actor_id=self.owner.pk,
                    )
        finally:
            self.broadcast = self._broadcast_patcher.start()

        group, message = sent[0]
        self.assertEqual(group, f"board_{self.board.id}")
        self.assertEqual(message["type"], "board_event")
        payload = message["payload"]
        self.assertEqual(payload["event"], "card.created")
        self.assertEqual(payload["data"], {"id": 1})
        self.assertEqual(payload["event_id"], event_id)

    def test_event_id_is_absent_when_a_caller_broadcasts_without_persisting(self):
        """Omitted, not null — a client never has to tell the two apart."""
        self._broadcast_patcher.stop()
        try:
            from boards.broadcast import broadcast_board_event

            with _capture_frames() as sent:
                broadcast_board_event(self.board.id, "card.updated", {"id": 1})
        finally:
            self.broadcast = self._broadcast_patcher.start()
        self.assertNotIn("event_id", sent[0][1]["payload"])


class RollbackWritesNothingTests(BoardEventTestBase):
    """A rolled-back mutation must leave no trace in the feed and send nothing."""

    def test_rollback_writes_no_event_and_broadcasts_nothing(self):
        class Boom(Exception):
            pass

        def _explode():
            raise Boom()

        card = _make_card(self.col_a, self.lane, title="Doomed")
        # execute=True so "broadcast nothing" is a real assertion: without it a
        # TestCase never runs on_commit at all and the check passes vacuously.
        with self.captureOnCommitCallbacks(execute=True):
            with self.assertRaises(Boom):
                svc.update_card(
                    actor=self.owner, board=self.board, card=card,
                    submitted={"title": "never"}, apply=_explode, render=_render,
                )

        self.assertEqual(BoardEvent.objects.count(), 0)
        self.broadcast.assert_not_called()

    def test_explicit_rollback_of_a_recorded_event_leaves_nothing(self):
        """The row is written inside the caller's transaction, so it rolls back with it.

        Written as an explicit rollback rather than an exception because that is
        the acceptance criterion: an outer ``atomic`` block that aborts must take
        the feed row with it *and* leave ``on_commit`` unfired.
        """
        class Rollback(Exception):
            pass

        with self.captureOnCommitCallbacks(execute=True):
            with self.assertRaises(Rollback):
                with transaction.atomic():
                    record_board_event(
                        self.board.id, "card.created", {"id": 99}, actor_id=self.owner.pk,
                    )
                    # Visible inside the block — and gone once it unwinds.
                    self.assertEqual(BoardEvent.objects.count(), 1)
                    raise Rollback()

        self.assertEqual(BoardEvent.objects.count(), 0)
        self.broadcast.assert_not_called()


class EventsEndpointTests(BoardEventTestBase):
    """Cursor paging, validation, and access scoping on GET /boards/<id>/events/."""

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/events/"
        self.ids = [
            record_board_event(self.board.id, "card.created", {"n": n}, actor_id=self.owner.pk)
            for n in range(5)
        ]

    def test_returns_events_in_id_order(self):
        resp = self.client_for(self.owner).get(self.url)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual([e["id"] for e in resp.data["results"]], self.ids)
        self.assertIsNone(resp.data["next"])
        self.assertIsNone(resp.data["next_cursor"])

    def test_after_resumes_from_the_cursor(self):
        resp = self.client_for(self.owner).get(f"{self.url}?after={self.ids[1]}")
        self.assertEqual([e["id"] for e in resp.data["results"]], self.ids[2:])

    def test_limit_pages_and_next_is_the_cursor_for_the_following_page(self):
        c = self.client_for(self.owner)
        first = c.get(f"{self.url}?limit=2")
        self.assertEqual([e["id"] for e in first.data["results"]], self.ids[:2])
        self.assertEqual(first.data["next"], self.ids[1])

        second = c.get(f"{self.url}?after={first.data['next']}&limit=2")
        self.assertEqual([e["id"] for e in second.data["results"]], self.ids[2:4])

        last = c.get(f"{self.url}?after={second.data['next']}&limit=2")
        self.assertEqual([e["id"] for e in last.data["results"]], self.ids[4:])
        self.assertIsNone(last.data["next"])

    def test_next_cursor_and_deprecated_next_are_identical_and_walk_the_feed(self):
        """#1869: both keys on every page; following next_cursor visits every event."""
        c = self.client_for(self.owner)
        seen, after, pages = [], 0, 0
        while True:
            resp = c.get(f"{self.url}?after={after}&limit=2")
            self.assertEqual(resp.status_code, 200)
            self.assertIn("next_cursor", resp.data)
            self.assertIn("next", resp.data)
            self.assertEqual(resp.data["next_cursor"], resp.data["next"])
            seen += [e["id"] for e in resp.data["results"]]
            pages += 1
            if resp.data["next_cursor"] is None:
                # Final page is short, so both keys are null.
                self.assertLess(len(resp.data["results"]), 2)
                self.assertIsNone(resp.data["next"])
                break
            # A full page carries the last id as the cursor.
            self.assertEqual(resp.data["next_cursor"], resp.data["results"][-1]["id"])
            after = resp.data["next_cursor"]
        self.assertEqual(seen, self.ids)
        self.assertEqual(pages, 3)

    def test_openapi_marks_next_deprecated_and_next_cursor_required(self):
        from drf_spectacular.generators import SchemaGenerator

        page = SchemaGenerator().get_schema(request=None, public=True)[
            "components"]["schemas"]["BoardEventFeedPage"]
        self.assertIn("next_cursor", page["required"])
        self.assertTrue(page["properties"]["next_cursor"]["nullable"])
        self.assertTrue(page["properties"]["next"]["deprecated"])
        self.assertIn("next_cursor", page["properties"]["next"]["description"])

    def test_event_shape(self):
        row = self.client_for(self.owner).get(self.url).data["results"][0]
        self.assertEqual(
            set(row),
            {"id", "event", "data", "actor_id", "actor", "created_at", "redacted_at"},
        )
        self.assertEqual(row["event"], "card.created")
        # Additive (#1816): null unless purge_card_history redacted the row.
        self.assertIsNone(row["redacted_at"])
        self.assertEqual(row["actor_id"], self.owner.pk)

    def test_actor_is_the_nested_board_user_shape(self):
        """#1663: ``actor`` is additive and uses the same BoardUser shape as
        CardTimelineEntry.actor — and only that shape (no email or prefs)."""
        row = self.client_for(self.viewer).get(self.url).data["results"][0]
        self.assertEqual(
            row["actor"],
            {
                "id": self.owner.pk,
                "username": self.owner.username,
                "display_name": self.owner.display_name,
                "avatar_url": self.owner.avatar_url,
            },
        )

    def test_actor_resolves_for_a_user_who_has_left_the_board(self):
        """The case the members list cannot answer — the reason ``actor`` exists."""
        leaver = _make_user("evt_leaver")
        record_board_event(self.board.id, "card.updated", {}, actor_id=leaver.pk)
        row = self.client_for(self.owner).get(self.url).data["results"][-1]
        self.assertEqual(row["actor_id"], leaver.pk)
        self.assertEqual(row["actor"]["username"], "evt_leaver")

    def test_actor_is_null_without_an_actor_or_for_a_deleted_account(self):
        record_board_event(self.board.id, "card.updated", {"sys": True}, actor_id=None)
        gone = _make_user("evt_gone")
        record_board_event(self.board.id, "card.updated", {"gone": True}, actor_id=gone.pk)
        gone_id = gone.pk
        gone.delete()

        rows = self.client_for(self.owner).get(self.url).data["results"]
        system_row, deleted_row = rows[-2], rows[-1]
        self.assertIsNone(system_row["actor_id"])
        self.assertIsNone(system_row["actor"])
        # actor_id is a plain column, so it keeps the stale id; actor is null.
        self.assertEqual(deleted_row["actor_id"], gone_id)
        self.assertIsNone(deleted_row["actor"])

    def test_endpoint_query_count_is_constant_in_page_size_and_actor_count(self):
        """#1663 N+1 guard: the actor is resolved with one bulk fetch per page.

        Measured at the HTTP layer so the view's wiring is what is proven, not
        just the serializer in isolation: 5 rows by 1 actor and 55 rows by 6
        distinct actors must cost exactly the same number of queries.
        """
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        client = self.client_for(self.owner)
        with CaptureQueriesContext(connection) as small:
            resp = client.get(self.url)
        self.assertEqual(len(resp.data["results"]), 5)

        actors = [_make_user(f"evt_nq{n}") for n in range(5)]
        for n in range(50):
            record_board_event(
                self.board.id, "card.updated", {"n": n}, actor_id=actors[n % 5].pk,
            )
        with CaptureQueriesContext(connection) as large:
            resp = client.get(self.url)
        self.assertEqual(len(resp.data["results"]), 55)
        self.assertEqual({r["actor"]["id"] for r in resp.data["results"]},
                         {self.owner.pk, *(a.pk for a in actors)})
        self.assertEqual(len(large), len(small))

    def test_malformed_cursor_is_rejected_rather_than_silently_restarted(self):
        c = self.client_for(self.owner)
        self.assertEqual(c.get(f"{self.url}?after=abc").status_code, 400)
        self.assertEqual(c.get(f"{self.url}?after=-1").status_code, 400)

    def test_out_of_range_limit_is_rejected_rather_than_clamped(self):
        c = self.client_for(self.owner)
        self.assertEqual(c.get(f"{self.url}?limit=0").status_code, 400)
        self.assertEqual(c.get(f"{self.url}?limit=501").status_code, 400)
        self.assertEqual(c.get(f"{self.url}?limit=x").status_code, 400)

    def test_anonymous_is_rejected(self):
        self.assertEqual(APIClient().get(self.url).status_code, status.HTTP_401_UNAUTHORIZED)

    def test_non_member_cannot_read_the_feed(self):
        """404, the same answer /full/ gives — the feed invents no new access rule."""
        outsider = _make_user("evt_stranger")
        self.assertEqual(self.client_for(outsider).get(self.url).status_code, 404)

    def test_viewer_can_read_the_feed(self):
        """Parity with the WebSocket channel, which any board role may open."""
        resp = self.client_for(self.viewer).get(self.url)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(len(resp.data["results"]), 5)

    def test_a_cursor_never_leaks_another_board_s_events(self):
        """IDOR: ids are global, so the board filter is the only thing between them."""
        other_owner = _make_user("evt_other_owner")
        other = _make_board(other_owner, name="Other")
        record_board_event(other.id, "card.created", {"secret": True}, actor_id=other_owner.pk)

        resp = self.client_for(self.owner).get(f"{self.url}?after=0")
        self.assertEqual([e["id"] for e in resp.data["results"]], self.ids)
        self.assertNotIn(
            True, [e["data"].get("secret") for e in resp.data["results"]],
        )

        # And the reverse: our member cannot use a valid cursor to read theirs.
        self.assertEqual(
            self.client_for(self.member).get(
                f"/api/v1/boards/{other.pk}/events/"
            ).status_code,
            404,
        )

    def test_serializing_a_page_costs_two_queries_regardless_of_size(self):
        """actor_id is a column, not a relation — a page cannot N+1 on the actor.

        Serialization is inside ``assertNumQueries`` on purpose: fetching rows in
        one query proves nothing if ``to_representation`` then walks a FK per row.
        50 rows with distinct actors is the shape an N+1 would show up in. The
        second query is ``actor_map``'s single bulk user fetch (#1663).
        """
        from boards.serializers import BoardEventSerializer

        actors = [_make_user(f"evt_bulk{n}") for n in range(5)]
        for n in range(50):
            record_board_event(
                self.board.id, "card.updated", {"n": n}, actor_id=actors[n % 5].pk,
            )

        with self.assertNumQueries(2):
            rows = list(
                BoardEvent.objects.filter(board_id=self.board.id).order_by("id")[:500]
            )
            data = BoardEventSerializer(
                rows, many=True,
                context={"role": "admin", "actors": BoardEventSerializer.actor_map(rows)},
            ).data
            self.assertEqual(len(data), 55)
            self.assertTrue(all(row["actor"] is not None for row in data))

    def test_serializer_without_an_actor_map_never_fetches_per_row(self):
        """A caller that forgets ``context["actors"]`` gets ``actor: null`` —
        "show less", never a hidden per-row query."""
        from boards.serializers import BoardEventSerializer

        rows = self.events()
        with self.assertNumQueries(0):
            data = BoardEventSerializer(rows, many=True, context={"role": "admin"}).data
        self.assertTrue(all(row["actor"] is None for row in data))
        self.assertTrue(all(row["actor_id"] == self.owner.pk for row in data))

    def test_actor_map_issues_no_query_for_a_page_without_actors(self):
        from boards.serializers import BoardEventSerializer

        with self.assertNumQueries(0):
            self.assertEqual(BoardEventSerializer.actor_map([]), {})


class ReadSideStrippingTests(BoardEventTestBase):
    """is_moderator must not be readable from the feed by a role the socket hides it from."""

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/events/"
        self.target = _make_user("evt_mod")
        self.client_for(self.owner).post(
            f"/api/v1/boards/{self.board.pk}/members/",
            {"user_id": self.target.pk, "role": "member", "is_moderator": True},
            format="json",
        )
        self.assertEqual(self.event_types(), ["member.added"])
        self.assertIn("is_moderator", self.events()[0].data)

    def test_admin_sees_is_moderator(self):
        row = self.client_for(self.owner).get(self.url).data["results"][0]
        self.assertIn("is_moderator", row["data"])

    def test_member_does_not_see_is_moderator(self):
        row = self.client_for(self.member).get(self.url).data["results"][0]
        self.assertNotIn("is_moderator", row["data"])
        # The rest of the payload is untouched — this is a field strip, not a redaction.
        self.assertIn("role", row["data"])

    def test_viewer_does_not_see_is_moderator(self):
        row = self.client_for(self.viewer).get(self.url).data["results"][0]
        self.assertNotIn("is_moderator", row["data"])

    def test_target_sees_is_moderator_on_own_row(self):
        """A non-admin member promoted to moderator sees the flag on their OWN
        row (#1191) — mirrors the /full/ self-row exception from #1173."""
        row = self.client_for(self.target).get(self.url).data["results"][0]
        self.assertIn("is_moderator", row["data"])
        self.assertTrue(row["data"]["is_moderator"])

    def test_target_does_not_see_is_moderator_on_other_members_rows(self):
        """The self-row exception must not leak to a row about someone else."""
        self.client_for(self.owner).post(
            f"/api/v1/boards/{self.board.pk}/members/",
            {"user_id": self.member.pk, "role": "member", "is_moderator": True},
            format="json",
        )
        rows = self.client_for(self.target).get(self.url).data["results"]
        own_row = next(r for r in rows if r["data"]["user"]["id"] == self.target.pk)
        other_row = next(r for r in rows if r["data"]["user"]["id"] == self.member.pk)
        self.assertIn("is_moderator", own_row["data"])
        self.assertNotIn("is_moderator", other_row["data"])

    def test_site_admin_sees_is_moderator(self):
        """can_access_all_content resolves to SITE_ADMIN regardless of board
        membership (#920/#1191) — must see is_moderator on every row."""
        site_admin = _make_user("evt_site_admin", can_access_all_content=True)
        row = self.client_for(site_admin).get(self.url).data["results"][0]
        self.assertIn("is_moderator", row["data"])

    def test_all_surfaces_call_the_shared_moderator_visibility_rule(self):
        """No drift is possible: BoardFullSerializer.get_members(),
        BoardMembershipSerializer.to_representation, BoardEventSerializer.to_representation
        (this feed), and BoardConsumer.board_event all resolve to the exact
        same ``moderator_field_visible`` object rather than each restating
        the #920/#1173 rule (#1191) — and this spies on it to prove the three
        serializers.py callers actually invoke it, not just import it."""
        import boards.serializers as serializers_module
        import boards.consumers as consumers_module
        from boards.permissions import moderator_field_visible as shared_rule

        self.assertIs(serializers_module.moderator_field_visible, shared_rule)
        self.assertIs(consumers_module.moderator_field_visible, shared_rule)

        with patch("boards.serializers.moderator_field_visible", wraps=shared_rule) as spy:
            # BoardEventSerializer.to_representation, via the change feed.
            resp = self.client_for(self.member).get(self.url)
            self.assertEqual(resp.status_code, 200)
            feed_calls = spy.call_count
            self.assertGreater(feed_calls, 0)

            # BoardFullSerializer.get_members(), via /full/.
            resp = self.client_for(self.member).get(f"/api/v1/boards/{self.board.pk}/full/")
            self.assertEqual(resp.status_code, 200)
            self.assertGreater(spy.call_count, feed_calls)
            full_calls = spy.call_count

            # BoardMembershipSerializer.to_representation, via the admin-only
            # members POST response.
            resp = self.client_for(self.owner).post(
                f"/api/v1/boards/{self.board.pk}/members/",
                {"user_id": self.viewer.pk, "role": "member", "is_moderator": True},
                format="json",
            )
            self.assertEqual(resp.status_code, 200)
            self.assertGreater(spy.call_count, full_calls)

    def test_unknown_role_fails_closed(self):
        from boards.serializers import BoardEventSerializer

        row = BoardEventSerializer(self.events()[0], context={}).data
        self.assertNotIn("is_moderator", row["data"])

    def test_malformed_user_field_fails_closed_not_500(self):
        """A row whose stored `user` is not a dict (old/legacy shape, or a bug
        upstream) must strip is_moderator for a non-admin reader instead of
        raising (#1191 hardening)."""
        record_board_event(
            self.board.id,
            "member.updated",
            {"id": 99, "user": "not-a-dict", "role": "member", "is_moderator": True},
        )
        resp = self.client_for(self.member).get(self.url)
        self.assertEqual(resp.status_code, 200)
        row = next(r for r in resp.data["results"] if r["data"].get("id") == 99)
        self.assertNotIn("is_moderator", row["data"])


class RetentionAndGoneTests(BoardEventTestBase):
    """Pruning bounds the table; a pruned cursor fails loudly, not silently."""

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/events/"

    def _age(self, event, days):
        # auto_now_add ignores an assigned value, so rewrite the row directly.
        BoardEvent.objects.filter(pk=event.pk).update(
            created_at=timezone.now() - datetime.timedelta(days=days)
        )

    def test_prune_deletes_only_events_past_the_window(self):
        old = BoardEvent.objects.get(
            pk=record_board_event(self.board.id, "card.created", {"n": 1})
        )
        fresh = BoardEvent.objects.get(
            pk=record_board_event(self.board.id, "card.created", {"n": 2})
        )
        self._age(old, 45)

        call_command("prune_board_events")
        self.assertFalse(BoardEvent.objects.filter(pk=old.pk).exists())
        self.assertTrue(BoardEvent.objects.filter(pk=fresh.pk).exists())

    def test_prune_dry_run_deletes_nothing(self):
        old = BoardEvent.objects.get(
            pk=record_board_event(self.board.id, "card.created", {"n": 1})
        )
        self._age(old, 45)
        call_command("prune_board_events", "--dry-run")
        self.assertTrue(BoardEvent.objects.filter(pk=old.pk).exists())

    def test_prune_days_override(self):
        old = BoardEvent.objects.get(
            pk=record_board_event(self.board.id, "card.created", {"n": 1})
        )
        self._age(old, 3)
        call_command("prune_board_events")  # 30-day default keeps it
        self.assertTrue(BoardEvent.objects.filter(pk=old.pk).exists())
        call_command("prune_board_events", "--days", "1")
        self.assertFalse(BoardEvent.objects.filter(pk=old.pk).exists())

    def test_pruned_cursor_with_newer_events_returns_410(self):
        stale_id = record_board_event(self.board.id, "card.created", {"n": 1})
        record_board_event(self.board.id, "card.updated", {"n": 2})
        BoardEvent.objects.filter(pk=stale_id).delete()

        resp = self.client_for(self.owner).get(f"{self.url}?after={stale_id}")
        self.assertEqual(resp.status_code, 410)
        self.assertEqual(resp.data["code"], "cursor_expired")
        self.assertIn(f"/api/v1/boards/{self.board.pk}/full/", resp.data["resync_url"])

    def test_pruned_cursor_is_410_when_the_event_filter_empties_the_page(self):
        """The newer rows that expire a cursor need not match ``event`` (#2699)."""
        stale_id = record_board_event(self.board.id, "card.created", {"n": 1})
        record_board_event(self.board.id, "card.updated", {"n": 2})
        BoardEvent.objects.filter(pk=stale_id).delete()

        resp = self.client_for(self.owner).get(
            f"{self.url}?after={stale_id}&event=swimlane.reordered"
        )
        self.assertEqual(resp.status_code, 410)
        self.assertEqual(resp.data["code"], "cursor_expired")

    def test_live_cursor_with_an_empty_filtered_page_stays_200(self):
        cursor = record_board_event(self.board.id, "card.created", {"n": 1})
        record_board_event(self.board.id, "card.updated", {"n": 2})

        resp = self.client_for(self.owner).get(
            f"{self.url}?after={cursor}&event=swimlane.reordered"
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["results"], [])

    def test_pruned_cursor_with_nothing_newer_returns_an_empty_page(self):
        """An idle consumer must not be sent to re-sync for events that never existed."""
        stale_id = record_board_event(self.board.id, "card.created", {"n": 1})
        BoardEvent.objects.filter(pk=stale_id).delete()

        resp = self.client_for(self.owner).get(f"{self.url}?after={stale_id}")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["results"], [])
        self.assertIsNone(resp.data["next"])

    def test_after_zero_never_410s(self):
        record_board_event(self.board.id, "card.created", {"n": 1})
        resp = self.client_for(self.owner).get(f"{self.url}?after=0")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(len(resp.data["results"]), 1)

    def test_a_cursor_from_another_board_is_410_not_a_silent_page(self):
        other_owner = _make_user("evt_other2")
        other = _make_board(other_owner, name="Other2")
        foreign_id = record_board_event(other.id, "card.created", {"n": 1})
        record_board_event(self.board.id, "card.created", {"n": 2})

        resp = self.client_for(self.owner).get(f"{self.url}?after={foreign_id}")
        self.assertEqual(resp.status_code, 410)


class ReaderScopedPruneMarkTests(BoardEventTestBase):
    """A cursor is expired only by a pruned event its reader could have seen (#2079).

    Every prune here goes through ``prune_board_events``. The cursor row is aged
    with the rows after it, as retention does in practice: ids and timestamps
    move together, so a pruned row's predecessors are pruned with it.
    """

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/events/"
        self.site_admin = _make_user("evt_site_admin", is_superuser=True, is_staff=True)

    def _record(self, event="card.created", *, actor=None, aged=True):
        pk = record_board_event(
            self.board.id, event, {"user_id": actor.pk} if actor else {}, actor_id=actor.pk if actor else None
        )
        if aged:
            BoardEvent.objects.filter(pk=pk).update(created_at=timezone.now() - datetime.timedelta(days=45))
        return pk

    def _get(self, user, cursor):
        return self.client_for(user).get(f"{self.url}?after={cursor}")

    def assertNotExpired(self, user, cursor, ids=()):
        resp = self._get(user, cursor)
        self.assertEqual(resp.status_code, 200, user.username)
        self.assertEqual([e["id"] for e in resp.data["results"]], list(ids), user.username)

    def assertExpired(self, user, cursor):
        resp = self._get(user, cursor)
        self.assertEqual(resp.status_code, 410, user.username)
        self.assertEqual(resp.data["code"], "cursor_expired")
        return resp

    # -- per-user events ----------------------------------------------------

    def test_another_users_pruned_per_user_events_do_not_expire_a_reader(self):
        cursor = self._record()
        for event in sorted(PER_USER_EVENTS):
            self._record(event, actor=self.member)
        call_command("prune_board_events")

        self.assertNotExpired(self.owner, cursor)
        self.assertNotExpired(self.viewer, cursor)

    def test_a_users_own_pruned_per_user_event_expires_that_user(self):
        cursor = self._record()
        self._record("board.star_changed", actor=self.member)
        call_command("prune_board_events")

        self.assertExpired(self.member, cursor)

    def test_each_owner_is_marked_separately(self):
        """The owner's id, not the highest per-user id, decides."""
        cursor = self._record()
        member_star = self._record("board.star_changed", actor=self.member)
        viewer_star = self._record("board.star_changed", actor=self.viewer)
        call_command("prune_board_events")
        self.assertLess(member_star, viewer_star)

        # At the member's star, the member has missed nothing of their own, and
        # the viewer has missed their star.
        self.assertNotExpired(self.member, member_star)
        self.assertExpired(self.viewer, member_star)
        self.assertExpired(self.member, cursor)

    def test_a_per_user_row_with_no_actor_expires_nobody(self):
        """No reader matches such a row in the feed, so none is expired by it."""
        cursor = self._record()
        self._record("board.star_changed")
        call_command("prune_board_events")

        self.assertNotExpired(self.owner, cursor)
        self.assertNotExpired(self.member, cursor)

    # -- admin-only events --------------------------------------------------

    def test_pruned_admin_only_event_does_not_expire_a_reader_below_admin(self):
        cursor = self._record()
        self._record("share_link.updated")
        call_command("prune_board_events")

        self.assertNotExpired(self.member, cursor)
        self.assertNotExpired(self.viewer, cursor)

    def test_pruned_admin_only_event_expires_admins(self):
        admin = _make_user("evt_board_admin")
        _make_membership(self.board, admin, BoardMembership.Role.ADMIN)
        cursor = self._record()
        self._record("share_link.updated")
        call_command("prune_board_events")

        self.assertExpired(self.owner, cursor)
        self.assertExpired(admin, cursor)
        self.assertExpired(self.site_admin, cursor)

    # -- a real miss still expires everyone ---------------------------------

    def test_a_pruned_shared_event_expires_every_reader(self):
        cursor = self._record()
        self._record("card.updated")
        call_command("prune_board_events")

        for user in (self.owner, self.member, self.viewer, self.site_admin):
            self.assertExpired(user, cursor)

    def test_a_shared_event_pruned_before_an_invisible_one_still_expires(self):
        """A visible mark below the board-wide one is the case a single mark misses."""
        cursor = self._record()
        self._record("card.updated")
        invisible = self._record("share_link.updated")
        call_command("prune_board_events")

        self.assertExpired(self.member, cursor)
        # Past the visible one, only the invisible one is left to have missed.
        self.assertEqual(pruned_through(self.board.id), invisible)
        self.assertNotExpired(self.member, invisible - 1)

    def test_a_later_prune_of_a_visible_event_expires_a_reader_spared_earlier(self):
        cursor = self._record()
        self._record("share_link.updated")
        call_command("prune_board_events")
        self.assertNotExpired(self.member, cursor)

        self._record("card.updated")
        call_command("prune_board_events")
        self.assertExpired(self.member, cursor)

    def test_marks_survive_batches(self):
        cursor = self._record()
        visible = self._record("card.updated")
        self._record("share_link.updated")
        call_command("prune_board_events", "--batch-size", "1")

        self.assertExpired(self.member, cursor)
        self.assertNotExpired(self.member, visible)
        self.assertExpired(self.owner, visible)

    # -- a role that changes over time --------------------------------------

    def test_visibility_is_the_readers_role_now(self):
        cursor = self._record()
        self._record("share_link.updated")
        call_command("prune_board_events")
        self.assertNotExpired(self.member, cursor)

        # Promoted: the feed now shows admin-only rows, and this one is gone.
        BoardMembership.objects.filter(board=self.board, user=self.member).update(role=BoardMembership.Role.ADMIN)
        self.assertExpired(self.member, cursor)

        # Demoted again: the feed would no longer show that row.
        BoardMembership.objects.filter(board=self.board, user=self.member).update(role=BoardMembership.Role.VIEWER)
        self.assertNotExpired(self.member, cursor)

    # -- the record from before the per-type marks ---------------------------

    def test_a_mark_with_no_type_detail_expires_every_reader(self):
        """A #2058 mark does not say what was pruned, so it is assumed visible."""
        cursor = self._record(aged=False)
        BoardEventPruneMark.objects.create(board_id=self.board.id, max_pruned_id=cursor + 10)
        for user in (self.owner, self.member, self.viewer):
            self.assertExpired(user, cursor)

    def test_a_legacy_mark_keeps_expiring_after_later_typed_prunes(self):
        cursor = self._record()
        legacy = self._record()
        BoardEvent.objects.filter(pk__in=[cursor, legacy]).delete()
        BoardEventPruneMark.objects.create(board_id=self.board.id, max_pruned_id=legacy)
        self._record("share_link.updated")
        call_command("prune_board_events")

        self.assertEqual(BoardEventPruneMark.objects.get(board_id=self.board.id).max_pruned_id, legacy)
        self.assertExpired(self.member, cursor)
        self.assertNotExpired(self.member, legacy)

    def test_a_2058_pruner_raising_the_mark_stays_conservative(self):
        """A pruner from a main build between #2058 and #2079 writes only this column."""
        self._record("share_link.updated")
        call_command("prune_board_events")
        cursor = self._record(aged=False)
        BoardEventPruneMark.objects.filter(board_id=self.board.id).update(max_pruned_id=cursor + 10)
        self.assertExpired(self.member, cursor)

    def test_a_gap_from_an_unrecorded_prune_still_expires_after_the_first_typed_prune(self):
        """A pre-#2058 pruner left no record, and a later prune may remove only invisible rows.

        The rows it removed are of unknown type and sit below the new prune, so
        without a floor a reader whose cursor predates them would read on past
        the gap as soon as the board has a mark.
        """
        cursor = self._record()
        unrecorded = self._record("card.updated")
        BoardEvent.objects.filter(pk__in=[cursor, unrecorded]).delete()  # pre-#2058 run
        invisible = self._record("share_link.updated")
        call_command("prune_board_events")

        self.assertExpired(self.member, cursor)
        row = BoardEventPruneMark.objects.get(board_id=self.board.id)
        self.assertEqual((row.max_pruned_id, row.unrecorded_floor), (0, invisible - 1))
        self.assertNotExpired(self.member, invisible - 1)

    # -- 410 shape and fallback ---------------------------------------------

    def test_the_410_resume_point_follows_the_role_now_rule(self):
        """The resume point is this reader's (#2126), so a later promotion is judged like any cursor."""
        cursor = self._record()
        visible = self._record("card.updated")
        admin_only = self._record("share_link.updated")
        call_command("prune_board_events")

        gone = self.assertExpired(self.member, cursor)
        self.assertEqual(set(gone.data), {"detail", "code", "resync_url", "next_cursor"})
        resume = gone.data["next_cursor"]
        # `after=0` never expires, so a resume point of 0 would pass everything below.
        self.assertGreater(resume, cursor)
        self.assertEqual(resume, visible)
        self.assertNotExpired(self.member, resume)

        # Promoted: the feed now shows admin-only rows, and one after the resume
        # point is gone, exactly as for any other cursor
        # (test_visibility_is_the_readers_role_now).
        BoardMembership.objects.filter(board=self.board, user=self.member).update(role=BoardMembership.Role.ADMIN)
        again = self.assertExpired(self.member, resume)
        self.assertEqual(again.data["next_cursor"], admin_only)
        self.assertNotExpired(self.member, admin_only)

    def test_a_reader_spared_by_the_marks_pages_new_events(self):
        cursor = self._record()
        self._record("share_link.updated")
        call_command("prune_board_events")
        new = self._record(aged=False)
        self.assertNotExpired(self.member, cursor, ids=[new])

    def test_foreign_cursor_above_the_whole_record_still_410s(self):
        self._record("share_link.updated")
        call_command("prune_board_events")
        other = _make_board(_make_user("evt_type_other"), name="Other")
        foreign = record_board_event(other.id, "card.created", {})
        self._record(aged=False)
        self.assertExpired(self.member, foreign)

    def test_foreign_cursor_above_the_visible_mark_410s_whatever_else_was_pruned(self):
        """Above the reader's visible mark the cursor must be a row it may see (#2126).

        Pruned admin-only rows above the member's visible mark do not change the
        member's answer for a foreign cursor, and the owner, who could have read
        the admin-only row, is told as before.
        """
        self._record("card.updated")
        other = _make_board(_make_user("evt_type_below"), name="Other")
        foreign = record_board_event(other.id, "card.created", {})
        self._record("share_link.updated")
        call_command("prune_board_events")
        self._record(aged=False)

        self.assertExpired(self.member, foreign)
        self.assertExpired(self.owner, foreign)

    def test_foreign_cursor_below_a_visible_pruned_event_still_410s(self):
        other = _make_board(_make_user("evt_type_visible"), name="Other")
        foreign = record_board_event(other.id, "card.created", {})
        self._record("card.updated")
        call_command("prune_board_events")
        self._record(aged=False)

        self.assertExpired(self.member, foreign)

    def test_a_resume_point_keeps_reading_once_its_row_is_pruned(self):
        cursor = self._record()
        self._record("card.updated")
        row = self._record("share_link.updated", aged=False)
        call_command("prune_board_events")

        resume = self.assertExpired(self.member, cursor).data["next_cursor"]

        BoardEvent.objects.filter(pk=row).update(created_at=timezone.now() - datetime.timedelta(days=45))
        call_command("prune_board_events")
        new = self._record(aged=False)
        self.assertNotExpired(self.member, resume, ids=[new])

    # -- what the pruner writes ---------------------------------------------

    def test_one_mark_per_type_and_per_user_owner(self):
        low = self._record("card.created", actor=self.owner)
        high = self._record("card.created", actor=self.member)
        star = self._record("board.star_changed", actor=self.member)
        nobody = self._record("saved_filter.created")
        call_command("prune_board_events")

        self.assertLess(low, high)
        self.assertEqual(
            set(BoardEventPruneTypeMark.objects.filter(board_id=self.board.id).values_list(
                "event", "actor_id", "max_pruned_id",
            )),
            {
                # A shared event's actor is not kept: it says nothing about readers.
                ("card.created", 0, high),
                ("board.star_changed", self.member.pk, star),
                ("saved_filter.created", 0, nobody),
            },
        )

    def test_type_marks_are_monotonic(self):
        first = self._record("card.updated")
        call_command("prune_board_events")
        second = self._record("card.updated")
        call_command("prune_board_events")
        self.assertEqual(BoardEventPruneTypeMark.objects.get(event="card.updated").max_pruned_id, second)

        # An overlapping run that commits a lower id never moves it back.
        record_pruned([(first, self.board.id, "card.updated", None)])
        self.assertEqual(BoardEventPruneTypeMark.objects.get(event="card.updated").max_pruned_id, second)

    def test_marks_are_written_in_bounded_statements(self):
        """More marks than one statement holds, each raised exactly, in few queries."""
        rows = [(1000 + n, self.board.id, f"evt.{n}", None) for n in range(_MARK_CHUNK + 3)]
        record_pruned(rows)
        with CaptureQueriesContext(connection) as ctx:
            record_pruned([(pk + 5, b, e, a) for pk, b, e, a in rows])
        # One floor insert, then an insert and an update per chunk of marks.
        self.assertEqual(len(ctx.captured_queries), 1 + 2 * 2)
        self.assertEqual(
            dict(BoardEventPruneTypeMark.objects.filter(board_id=self.board.id).values_list("event", "max_pruned_id")),
            {e: pk + 5 for pk, _, e, _ in rows},
        )

    def test_the_prune_batch_reads_no_payload_column(self):
        self._record()
        with CaptureQueriesContext(connection) as ctx:
            call_command("prune_board_events")
        selects = [q["sql"] for q in ctx.captured_queries if q["sql"].startswith("SELECT") and "board_events" in q["sql"]]
        self.assertTrue(selects)
        for sql in selects:
            self.assertNotIn('"data"', sql)


class CursorFollowsFeedVisibilityTests(BoardEventTestBase):
    """The feed's cursor handling follows the feed's visibility rule (#2126).

    The cursor check and the ``410``'s ``next_cursor`` read only rows and marks
    the reader may see, so an id the reader is not shown gets the same answer
    as an id that is not on the board, every ``next_cursor`` handed out is a
    position the reader may see, and resuming from any of them is not a ``410``.
    """

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/events/"
        self.other_board = _make_board(_make_user("evt_vis_other"), name="Other")

    def _record(self, event="card.created", *, actor=None, aged=False, board=None):
        pk = record_board_event(
            (board or self.board).id, event, {"user_id": actor.pk} if actor else {},
            actor_id=actor.pk if actor else None,
        )
        if aged:
            BoardEvent.objects.filter(pk=pk).update(created_at=timezone.now() - datetime.timedelta(days=45))
        return pk

    def _off_board(self):
        return self._record(board=self.other_board)

    def _hidden_from_member(self, *, aged=False):
        """One row of each kind a member is not shown: admin-only, another user's star and saved filter."""
        return [
            self._record("share_link.updated", aged=aged),
            self._record("board.star_changed", actor=self.owner, aged=aged),
            self._record("saved_filter.created", actor=self.owner, aged=aged),
        ]

    def _get(self, user, cursor, limit=None):
        url = f"{self.url}?after={cursor}" + (f"&limit={limit}" if limit else "")
        return self.client_for(user).get(url)

    def assertSameAnswer(self, user, cursors):
        answers = [self._get(user, c) for c in cursors]
        first = answers[0]
        for cursor, resp in zip(cursors, answers):
            self.assertEqual(
                (resp.status_code, resp.data), (first.status_code, first.data), (user.username, cursor),
            )
        return first

    def assertResumes(self, user, cursor, ids=()):
        resp = self._get(user, cursor)
        self.assertEqual(resp.status_code, 200, (user.username, cursor))
        self.assertEqual([e["id"] for e in resp.data["results"]], list(ids), (user.username, cursor))

    # -- hidden ids and off-board ids ---------------------------------------

    def test_hidden_and_off_board_ids_get_one_answer_on_a_board_with_no_mark(self):
        self._record()
        hidden = self._hidden_from_member()
        foreign = self._off_board()
        newest = self._record()

        for user in (self.member, self.viewer):
            gone = self.assertSameAnswer(user, [*hidden, foreign])
            self.assertEqual(gone.status_code, 410)
            self.assertEqual(gone.data["next_cursor"], newest)

    def test_hidden_and_off_board_ids_get_one_answer_with_nothing_newer(self):
        self._record()
        hidden = self._hidden_from_member()
        foreign = self._off_board()

        for user in (self.member, self.viewer):
            resp = self.assertSameAnswer(user, [*hidden, foreign])
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.data["results"], [])

    def test_hidden_and_off_board_ids_get_one_answer_above_the_visible_mark(self):
        self._record(aged=True)
        call_command("prune_board_events")
        hidden = self._hidden_from_member()
        foreign = self._off_board()
        self._record()

        for user in (self.member, self.viewer):
            gone = self.assertSameAnswer(user, [*hidden, foreign])
            self.assertEqual(gone.status_code, 410)

    def test_pruned_hidden_rows_set_no_boundary_a_reader_can_observe(self):
        """Off-board ids below, between and above pruned hidden rows answer as the pruned ids do."""
        visible = self._record(aged=True)
        below = self._off_board()
        hidden = self._hidden_from_member(aged=True)
        above = self._off_board()
        call_command("prune_board_events")
        newest = self._record()

        for user in (self.member, self.viewer):
            gone = self.assertSameAnswer(user, [below, *hidden, above])
            self.assertEqual(gone.status_code, 410)
            self.assertEqual(gone.data["next_cursor"], newest)
            # Their own visible mark is still a position they may resume from.
            self.assertResumes(user, visible, ids=[newest])

    def test_admins_still_resume_from_admin_only_rows(self):
        admin = _make_user("evt_vis_admin")
        _make_membership(self.board, admin, BoardMembership.Role.ADMIN)
        site_admin = _make_user("evt_vis_site_admin", is_superuser=True, is_staff=True)
        self._record()
        admin_only = self._record("share_link.updated")
        newest = self._record()

        for user in (self.owner, admin, site_admin):
            self.assertResumes(user, admin_only, ids=[newest])
        self.assertEqual(self._get(self.member, admin_only).status_code, 410)

    def test_a_users_own_per_user_rows_stay_valid_cursors(self):
        self._record()
        star = self._record("board.star_changed", actor=self.member)
        newest = self._record()

        self.assertResumes(self.member, star, ids=[newest])
        self.assertEqual(self._get(self.viewer, star).status_code, 410)

    # -- every next_cursor handed out resumes --------------------------------

    def test_410_next_cursor_skips_a_hidden_newest_row(self):
        cursor = self._record(aged=True)
        self._record(aged=True)
        kept = self._record()
        call_command("prune_board_events")
        admin_only = self._record("share_link.updated")
        star = self._record("board.star_changed", actor=self.owner)

        for user in (self.member, self.viewer):
            gone = self._get(user, cursor)
            self.assertEqual(gone.status_code, 410)
            self.assertEqual(gone.data["next_cursor"], kept)
            self.assertResumes(user, kept)
        # The owner is shown both rows, so its resume point is unchanged by this.
        gone = self._get(self.owner, cursor)
        self.assertEqual(gone.data["next_cursor"], star)
        self.assertResumes(self.owner, star)
        self.assertGreater(star, admin_only)

    def test_410_next_cursor_skips_a_pruned_hidden_newest_row(self):
        """Everything after the cursor was pruned, the newest of it a row the member is not shown."""
        cursor = self._record(aged=True)
        missed = self._record(aged=True)
        admin_only = self._record("share_link.updated", aged=True)
        call_command("prune_board_events")

        gone = self._get(self.member, cursor)
        self.assertEqual(gone.status_code, 410)
        self.assertEqual(gone.data["next_cursor"], missed)
        self.assertResumes(self.member, missed)
        self.assertEqual(self._get(self.owner, cursor).data["next_cursor"], admin_only)

        # New rows of both kinds arrive and the member keeps reading.
        self._record("share_link.updated")
        new = self._record()
        self.assertResumes(self.member, missed, ids=[new])

    def test_410_next_cursor_on_a_board_with_no_mark_skips_a_hidden_newest_row(self):
        cursor = self._record()
        kept = self._record()
        self._record("share_link.updated")
        BoardEvent.objects.filter(pk=cursor).delete()  # pruned by a pre-#2058 run

        gone = self._get(self.member, cursor)
        self.assertEqual(gone.status_code, 410)
        self.assertEqual(gone.data["next_cursor"], kept)
        self.assertResumes(self.member, kept)
        new = self._record()
        self.assertResumes(self.member, kept, ids=[new])

    def test_a_resume_point_keeps_resuming_after_later_prunes_of_hidden_rows(self):
        cursor = self._record(aged=True)
        self._record(aged=True)
        kept = self._record()
        call_command("prune_board_events")
        resume = self._get(self.member, cursor).data["next_cursor"]
        self.assertEqual(resume, kept)

        # The resume row ages out with hidden rows after it; nothing the member
        # could have read is lost, so it is not expired.
        BoardEvent.objects.filter(pk=kept).update(created_at=timezone.now() - datetime.timedelta(days=45))
        self._hidden_from_member(aged=True)
        call_command("prune_board_events")
        new = self._record()
        self.assertResumes(self.member, resume, ids=[new])

    def test_paging_through_hidden_rows_hands_out_only_cursors_that_resume(self):
        """In-page cursors are rows the reader is shown, with hidden rows around them."""
        expected = []
        for _ in range(3):
            expected.append(self._record())
            self._hidden_from_member()

        seen, cursor = [], 0
        while True:
            resp = self._get(self.member, cursor, limit=1)
            self.assertEqual(resp.status_code, 200, cursor)
            seen += [e["id"] for e in resp.data["results"]]
            if resp.data["next_cursor"] is None:
                break
            cursor = resp.data["next_cursor"]
            self.assertIn(cursor, expected)
        self.assertEqual(seen, expected)

        # Hidden rows after the last cursor are pruned: still not a 410.
        BoardEvent.objects.filter(board_id=self.board.id, pk__gt=cursor).update(
            created_at=timezone.now() - datetime.timedelta(days=45)
        )
        call_command("prune_board_events")
        new = self._record()
        self.assertResumes(self.member, cursor, ids=[new])


class PruneMarkTests(BoardEventTestBase):
    """A cursor is expired iff an event after it was pruned (#2058).

    ``prune_board_events`` records each board's highest pruned id (per type, see
    ``ReaderScopedPruneMarkTests``) and the feed compares the cursor against it, so an
    idle consumer whose cursor row aged out keeps reading, while one that really
    missed a pruned event gets a 410 even when nothing newer exists yet. A board
    with no mark (pruned before the upgrade) keeps the older inference, which
    ``RetentionAndGoneTests`` covers.
    """

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/events/"

    def _record(self, board=None, aged_days=None):
        pk = record_board_event((board or self.board).id, "card.created", {"n": 1})
        if aged_days is not None:
            BoardEvent.objects.filter(pk=pk).update(
                created_at=timezone.now() - datetime.timedelta(days=aged_days)
            )
        return pk

    def _mark(self, board=None):
        return pruned_through((board or self.board).id)

    def test_cursor_row_pruned_with_nothing_missed_reads_the_new_event(self):
        """The reported bug: quiet board, cursor aged out, then a new event."""
        cursor = self._record(aged_days=45)
        call_command("prune_board_events")
        self.assertEqual(self._mark(), cursor)
        new = self._record()

        resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual([e["id"] for e in resp.data["results"]], [new])

    def test_cursor_row_pruned_and_a_later_event_pruned_returns_410(self):
        cursor = self._record(aged_days=45)
        self._record(aged_days=44)  # missed by the consumer, then pruned
        self._record()

        call_command("prune_board_events")
        resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 410)
        self.assertEqual(resp.data["code"], "cursor_expired")
        self.assertIn(f"/api/v1/boards/{self.board.pk}/full/", resp.data["resync_url"])

    def test_retained_cursor_before_a_pruned_event_returns_410(self):
        """The cursor row itself need not be gone: a missed event being gone is enough."""
        # ids follow insert order, created_at follows the clock; a row can carry
        # a later id and an earlier timestamp, so prune can take it and spare
        # the cursor before it.
        cursor = self._record()
        missed = self._record(aged_days=45)
        self.assertLess(cursor, missed)
        call_command("prune_board_events")
        self.assertTrue(BoardEvent.objects.filter(pk=cursor).exists())
        self.assertEqual(self._mark(), missed)

        resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 410)

    def test_missed_events_all_pruned_and_nothing_newer_returns_410(self):
        """The old inference's false negative: an empty page hid the loss."""
        cursor = self._record(aged_days=45)
        self._record(aged_days=44)
        call_command("prune_board_events")
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.id).exists())

        resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 410)
        self.assertEqual(resp.data["code"], "cursor_expired")

    def test_cursor_equal_to_the_mark_with_nothing_newer_is_an_empty_page(self):
        cursor = self._record(aged_days=45)
        call_command("prune_board_events")

        resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["results"], [])
        self.assertIsNone(resp.data["next_cursor"])

    def test_after_zero_starts_at_the_oldest_retained_event_even_after_a_prune(self):
        """`after=0` / omitted means "from the oldest retained event" (public contract).

        It is not a cursor the consumer holds, so it never 410s: answering a
        fresh consumer with 410 would loop it through /full/ forever.
        """
        self._record(aged_days=45)
        kept = self._record()
        call_command("prune_board_events")
        self.assertIsNotNone(self._mark())

        c = self.client_for(self.owner)
        for url in (f"{self.url}?after=0", self.url):
            resp = c.get(url)
            self.assertEqual(resp.status_code, 200, url)
            self.assertEqual([e["id"] for e in resp.data["results"]], [kept], url)

    def test_cursor_above_the_mark_that_is_not_this_boards_still_410s(self):
        """A missing row above the mark was never pruned here: it is a foreign cursor."""
        self._record(aged_days=45)
        call_command("prune_board_events")
        other = _make_board(_make_user("evt_mark_other"), name="Other")
        foreign = self._record(board=other)
        self._record()

        resp = self.client_for(self.owner).get(f"{self.url}?after={foreign}")
        self.assertEqual(resp.status_code, 410)

    def test_retained_cursor_above_the_mark_pages_normally(self):
        self._record(aged_days=45)
        call_command("prune_board_events")
        cursor = self._record()
        new = self._record()

        resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual([e["id"] for e in resp.data["results"]], [new])

    def test_board_with_no_mark_keeps_the_previous_inference(self):
        """Upgrade safety: a board pruned before #2058 has no mark, and no mark is not "nothing lost"."""
        cursor = self._record()
        BoardEvent.objects.filter(pk=cursor).delete()  # pruned by a pre-#2058 run
        self.assertIsNone(self._mark())
        c = self.client_for(self.owner)

        empty = c.get(f"{self.url}?after={cursor}")
        self.assertEqual(empty.status_code, 200)
        self.assertEqual(empty.data["results"], [])

        self._record()
        resp = c.get(f"{self.url}?after={cursor}")
        self.assertEqual(resp.status_code, 410)
        self.assertEqual(resp.data["code"], "cursor_expired")

    def test_prune_mark_is_monotonic_across_runs(self):
        first = self._record(aged_days=45)
        second = self._record(aged_days=10)
        call_command("prune_board_events")
        self.assertEqual(self._mark(), first)

        # A run that deletes nothing for the board leaves the mark alone.
        call_command("prune_board_events")
        self.assertEqual(self._mark(), first)

        call_command("prune_board_events", "--days", "5")
        self.assertEqual(self._mark(), second)

        # An overlapping run that commits a lower id never moves it back.
        record_pruned([(first, self.board.id, "card.created", None)])
        self.assertEqual(self._mark(), second)

    def test_dry_run_writes_no_mark(self):
        self._record(aged_days=45)
        call_command("prune_board_events", "--dry-run")
        self.assertFalse(BoardEventPruneMark.objects.exists())
        self.assertFalse(BoardEventPruneTypeMark.objects.exists())

    def test_marks_are_per_board_across_batches(self):
        other = _make_board(self.owner, name="Other Mark Board")
        a1 = self._record(aged_days=45)
        b1 = self._record(board=other, aged_days=45)
        a2 = self._record(aged_days=45)
        untouched = _make_board(self.owner, name="Untouched")
        self._record(board=untouched)

        call_command("prune_board_events", "--batch-size", "1")
        self.assertEqual(self._mark(), a2)
        self.assertEqual(self._mark(other), b1)
        self.assertIsNone(self._mark(untouched))
        self.assertLess(a1, a2)

    # -- query cost of the retention check ---------------------------------

    def _retention_queries(self, url):
        """(prune-mark lookups, board_events queries) one feed request runs.

        Counted by table rather than as a total so the assertion pins only the
        retention check. Every request makes two board_events queries: the
        commit-safe horizon probe (#2053) and the page fetch. Anything beyond
        them is the old EXISTS fallback.
        """
        with CaptureQueriesContext(connection) as ctx:
            resp = self.client_for(self.owner).get(url)
        sqls = [q["sql"] for q in ctx.captured_queries]
        return (
            resp.status_code,
            sum("board_event_prune_" in s for s in sqls),
            sum("board_events" in s for s in sqls),
        )

    def test_after_zero_runs_no_retention_query(self):
        self._record(aged_days=45)
        call_command("prune_board_events")
        self._record()
        self.assertEqual(self._retention_queries(f"{self.url}?after=0"), (200, 0, 2))

    def test_cursor_at_or_below_the_mark_costs_two_indexed_reads(self):
        cursor = self._record(aged_days=45)
        missed = self._record(aged_days=44)
        call_command("prune_board_events")
        self._record()
        # The floor by primary key, then the type marks by board.
        self.assertEqual(self._retention_queries(f"{self.url}?after={missed}"), (200, 2, 2))
        # The 410 adds its resume point: one Max(id) over the reader's rows,
        # reusing the marks the check already read (#2126).
        self.assertEqual(self._retention_queries(f"{self.url}?after={cursor}"), (410, 2, 3))

    def test_board_with_no_mark_adds_the_old_exists_check(self):
        cursor = self._record()
        self._record()
        self.assertEqual(self._retention_queries(f"{self.url}?after={cursor}"), (200, 1, 3))

    def test_mark_write_failure_rolls_back_the_batch_delete(self):
        """The delete and the mark share one transaction (#2058).

        If the rows could go without the mark covering them, a reader in
        between would see a cursor skip pruned events with no 410.
        """
        old = self._record(aged_days=45)
        with patch(
            "boards.management.commands.prune_board_events.record_pruned",
            side_effect=RuntimeError("mark write failed"),
        ):
            with self.assertRaises(RuntimeError):
                call_command("prune_board_events")
        self.assertTrue(BoardEvent.objects.filter(pk=old).exists())
        self.assertFalse(BoardEventPruneMark.objects.exists())
        self.assertFalse(BoardEventPruneTypeMark.objects.exists())

    # -- the 410's resume point ---------------------------------------------

    def _resume_loop(self, cursor, expected_next_cursor):
        """410 -> next_cursor -> resume: no second 410, and new events arrive."""
        c = self.client_for(self.owner)
        gone = c.get(f"{self.url}?after={cursor}")
        self.assertEqual(gone.status_code, 410)
        self.assertEqual(gone.data["code"], "cursor_expired")
        self.assertIn("resync_url", gone.data)
        self.assertEqual(gone.data["next_cursor"], expected_next_cursor)

        # (The consumer re-syncs via /full/ here.)
        resumed = c.get(f"{self.url}?after={gone.data['next_cursor']}")
        self.assertEqual(resumed.status_code, 200)
        self.assertEqual(resumed.data["results"], [])

        new = self._record()
        polled = c.get(f"{self.url}?after={gone.data['next_cursor']}")
        self.assertEqual(polled.status_code, 200)
        self.assertEqual([e["id"] for e in polled.data["results"]], [new])

    def test_410_on_an_empty_page_resumes_from_the_mark(self):
        """Nothing newer than the pruned events: the newest row is gone, the mark is not."""
        cursor = self._record(aged_days=45)
        missed = self._record(aged_days=44)
        call_command("prune_board_events")
        self._resume_loop(cursor, expected_next_cursor=missed)

    def test_410_with_newer_events_resumes_from_the_newest(self):
        cursor = self._record(aged_days=45)
        self._record(aged_days=44)
        self._record()
        newest = self._record()
        call_command("prune_board_events")
        self._resume_loop(cursor, expected_next_cursor=newest)

    def test_410_on_a_board_with_no_mark_resumes_from_the_newest(self):
        cursor = self._record()
        newest = self._record()
        BoardEvent.objects.filter(pk=cursor).delete()  # pruned by a pre-#2058 run
        self._resume_loop(cursor, expected_next_cursor=newest)

    def test_the_mark_is_read_after_the_page_fetch(self):
        """A prune landing between page fetch and mark read must 410, not skip.

        The prune is run just before the page query executes. Read in the
        current order (page, then mark) the mark already covers the deleted
        event, so the request 410s. Were the mark read first, it would predate
        the prune and the page would come back 200 without the pruned event.
        """
        cursor = self._record()  # retained
        missed = self._record(aged_days=45)  # later id, old timestamp: pruned
        newer = self._record()
        fired = []

        def prune_before_page_fetch(execute, sql, params, many, context):
            # Skip the horizon probe (#2053), which runs before the page fetch.
            is_page_fetch = (
                "board_events" in sql
                and "board_event_prune_marks" not in sql
                and "pg_try_advisory_xact_lock" not in sql
            )
            if not fired and is_page_fetch:
                fired.append(sql)
                call_command("prune_board_events")
            return execute(sql, params, many, context)

        with connection.execute_wrapper(prune_before_page_fetch):
            resp = self.client_for(self.owner).get(f"{self.url}?after={cursor}")

        self.assertTrue(fired)
        self.assertFalse(BoardEvent.objects.filter(pk=missed).exists())
        self.assertEqual(resp.status_code, 410)
        self.assertEqual(resp.data["next_cursor"], newer)


class ReaderPositionTests(BoardEventTestBase):
    """``reader_position``: a stored position reported on one reader's feed (#2135).

    Never above the stored value, built only from rows and marks the reader may
    see, and the list annotation (``reader_position_subquery``) gives the same
    answer as the one-row read.
    """

    def _record(self, event="card.created", *, actor=None, aged=False):
        pk = record_board_event(
            self.board.id, event, {"user_id": actor.pk} if actor else {}, actor_id=actor.pk if actor else None,
        )
        if aged:
            BoardEvent.objects.filter(pk=pk).update(created_at=timezone.now() - datetime.timedelta(days=45))
        return pk

    def _readers(self):
        return (
            ("webhook", BoardMembership.Role.VIEWER, None),
            ("member", BoardMembership.Role.MEMBER, self.member.pk),
            ("owner", BoardMembership.Role.ADMIN, self.owner.pk),
        )

    def test_rows_only(self):
        p1 = self._record()
        member_star = self._record("board.star_changed", actor=self.member)
        admin_only = self._record("share_link.updated")
        top = admin_only + 1
        expected = {
            "webhook": {0: 0, p1: p1, member_star: p1, admin_only: p1, top: p1},
            "member": {0: 0, p1: p1, member_star: member_star, admin_only: member_star, top: member_star},
            "owner": {0: 0, p1: p1, member_star: p1, admin_only: admin_only, top: admin_only},
        }
        for name, role, reader_id in self._readers():
            for cursor, want in expected[name].items():
                with self.subTest(reader=name, cursor=cursor):
                    self.assertEqual(reader_position(self.board.id, cursor, role=role, reader_id=reader_id), want)

    def test_marks_count_only_at_or_below_the_cursor_and_only_where_visible(self):
        p1 = self._record(aged=True)
        member_star = self._record("board.star_changed", actor=self.member, aged=True)
        moved = self._record("card.moved", aged=True)
        call_command("prune_board_events")
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.id).exists())
        role, reader_id = BoardMembership.Role.VIEWER, None
        self.assertEqual(reader_position(self.board.id, member_star, role=role, reader_id=reader_id), p1)
        self.assertEqual(reader_position(self.board.id, moved, role=role, reader_id=reader_id), moved)
        self.assertEqual(reader_position(self.board.id, p1 - 1, role=role, reader_id=reader_id), 0)
        self.assertEqual(
            reader_position(self.board.id, member_star, role=BoardMembership.Role.MEMBER, reader_id=self.member.pk),
            member_star,
        )

    def test_subquery_matches_the_one_row_read(self):
        self._record(aged=True)
        self._record("board.star_changed", actor=self.member, aged=True)
        call_command("prune_board_events")
        self._record()
        self._record("board.star_changed", actor=self.owner)
        self._record("share_link.updated")
        self._record("card.moved")
        for name, role, reader_id in self._readers():
            annotated = BoardEvent.objects.filter(board_id=self.board.id).annotate(
                pos=reader_position_subquery(OuterRef("board_id"), OuterRef("id"), role=role, reader_id=reader_id)
            )
            for row_id, pos in annotated.values_list("id", "pos"):
                with self.subTest(reader=name, cursor=row_id):
                    self.assertEqual(pos, reader_position(self.board.id, row_id, role=role, reader_id=reader_id))
                    self.assertLessEqual(pos, row_id)

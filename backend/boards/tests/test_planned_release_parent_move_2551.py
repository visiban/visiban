"""``parent_move`` on a planned child's release row (#2551, Security Invariants Rule 19).

The child's row stores only the id of the parent's ``CardMovement``. Who may
read the parent's title, column and mover is judged per viewer on every
timeline read; every other reader gets ``null``, the same answer as a row
that never had a cause.
"""
import importlib
import json
from unittest.mock import patch

from django.contrib.auth.models import AnonymousUser
from django.db import connection
from django.test.utils import CaptureQueriesContext

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardActivity, CardMovement, Column, Swimlane
from boards.services import planned_children
from boards.tests.test_planned_children_2371 import EV, PlannedFixture, Role, client_for
from groups.models import Group, GroupMembership

#: Letters, so no id or timestamp in a response can contain it (#2866).
SECRET_TITLE = "Zephyrine confidential pilot"
SECRET_COLUMN = "Quillon stage"


class MigrationShapeTests(PlannedFixture):
    def test_one_nullable_column_and_no_index_or_backfill(self):
        m = importlib.import_module("boards.migrations.0191_card_activity_cause_movement").Migration
        self.assertEqual([op.__class__.__name__ for op in m.operations], ["AddField", "AlterField"])
        self.assertTrue(m.operations[0].field.null)
        self.assertFalse(m.operations[0].field.db_index)


class ParentMoveFixture(PlannedFixture):
    def setUp(self):
        super().setUp()
        self.proposal.name = SECRET_COLUMN
        self.proposal.save(update_fields=["name"])
        self.parent.title = SECRET_TITLE
        self.parent.save(update_fields=["title"])

    def released_child(self, due=None):
        child = self.planned_child(due=due)
        r = self.move(self.parent, self.pboard, self.proposal, self.plane)
        self.assertEqual(r.status_code, 200, r.content)
        return child

    def timeline(self, child, user, **params):
        r = client_for(user).get(f"/api/v1/boards/{self.cboard.pk}/cards/{child.pk}/timeline/", params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def entry(self, child, user):
        entries = [e for e in self.timeline(child, user)["results"] if e["event_type"] == "planned_released"]
        self.assertEqual(len(entries), 1)
        return entries[0]

    def parent_move(self, child, user):
        data = self.entry(child, user)["data"]
        self.assertIn("parent_move", data)
        return data["parent_move"]

    def release_row(self, child):
        return CardActivity.objects.get(card=child, event_type=EV.PLANNED_RELEASED)


class VisibilityTests(ParentMoveFixture):
    def test_a_reader_of_both_boards_gets_name_column_and_mover(self):
        child = self.released_child(due="2026-12-04")
        self.assertEqual(self.parent_move(child, self.maya), {
            "card_id": self.parent.pk, "title": SECRET_TITLE, "board_id": self.pboard.pk,
            "column_name": SECRET_COLUMN,
            "moved_by": {
                "id": self.maya.pk, "username": "pc_maya",
                "display_name": self.maya.display_name, "avatar_url": self.maya.avatar_url,
            },
        })
        # The entry itself is unchanged: no actor, the cause code, the date.
        entry = self.entry(child, self.maya)
        self.assertIsNone(entry["actor"])
        self.assertEqual((entry["data"]["from_value"], entry["data"]["to_value"]), ("parent_reached", "2026-12-04"))

    def test_the_row_stores_only_the_movement_id(self):
        child = self.released_child()
        row = self.release_row(child)
        movement = CardMovement.objects.get(card=self.parent, to_column=self.proposal)
        self.assertEqual(row.cause_movement_id, movement.pk)
        self.assertIsNone(row.actor_id)
        stored = json.dumps({f.name: str(getattr(row, f.attname)) for f in CardActivity._meta.fields})
        self.assertNotIn(SECRET_TITLE, stored)
        self.assertNotIn(SECRET_COLUMN, stored)

    def test_group_inherited_and_all_content_access_see_it_too(self):
        child = self.released_child()
        group = Group.objects.create(name="Sales", owner=self.owner)
        Board.objects.filter(pk=self.pboard.pk).update(group=group)
        inherited = self.member("ingrid", child=Role.VIEWER)
        GroupMembership.objects.create(group=group, user=inherited, role="member")
        self.assertEqual(self.parent_move(child, inherited)["title"], SECRET_TITLE)
        site = User.objects.create_user(username="pc_site", password="pass", can_access_all_content=True)
        self.assertEqual(self.parent_move(child, site)["title"], SECRET_TITLE)

    def test_hidden_equals_legacy_equals_deleted_byte_for_byte(self):
        child = self.released_child(due="2026-12-04")
        hidden = client_for(self.sam).get(f"/api/v1/boards/{self.cboard.pk}/cards/{child.pk}/timeline/").content
        self.assertNotIn(SECRET_TITLE.encode(), hidden)
        self.assertNotIn(SECRET_COLUMN.encode(), hidden)
        self.assertNotIn(b"pc_maya", hidden.split(b'"planned_released"')[1].split(b'"kind"')[0])

        row = self.release_row(child)
        cause = row.cause_movement_id
        CardActivity.objects.filter(pk=row.pk).update(cause_movement_id=None)
        legacy = client_for(self.sam).get(f"/api/v1/boards/{self.cboard.pk}/cards/{child.pk}/timeline/").content
        legacy_maya = self.entry(child, self.maya)
        self.assertEqual(hidden, legacy)
        CardActivity.objects.filter(pk=row.pk).update(cause_movement_id=cause)
        self.assertEqual(self.entry(child, self.sam), legacy_maya)

        CardMovement.objects.filter(pk=cause).update(card=None)
        self.assertEqual(self.entry(child, self.maya), legacy_maya)
        # Purged: the id dangles.
        CardActivity.objects.filter(pk=row.pk).update(cause_movement_id=2**40)
        self.assertEqual(self.entry(child, self.maya), legacy_maya)

    def test_losing_access_turns_the_row_neutral_on_the_next_read(self):
        child = self.released_child()
        self.assertIsNotNone(self.parent_move(child, self.maya))
        BoardMembership.objects.filter(board=self.pboard, user=self.maya).delete()
        self.assertIsNone(self.parent_move(child, self.maya))

    def test_absent_or_anonymous_viewer_gets_nothing(self):
        row = self.release_row(self.released_child())
        with self.assertNumQueries(0):
            self.assertEqual(planned_children.release_moves_for_viewer([row], None), {})
            self.assertEqual(planned_children.release_moves_for_viewer([row], AnonymousUser()), {})
            self.assertEqual(planned_children.release_moves_for_viewer([], self.maya), {})
        self.assertEqual(list(planned_children.release_moves_for_viewer([row], self.maya)), [row.pk])


class LaterChangesTests(ParentMoveFixture):
    def test_renamed_parent_shows_its_current_title_and_the_column_as_it_was(self):
        child = self.released_child()
        Card.objects.filter(pk=self.parent.pk).update(title="Renamed deal")
        Column.objects.filter(pk=self.proposal.pk).update(name="Later name")
        move = self.parent_move(child, self.maya)
        self.assertEqual((move["title"], move["column_name"]), ("Renamed deal", SECRET_COLUMN))
        # A second move of the parent does not change which move released it.
        self.move(self.parent, self.pboard, self.won, self.plane)
        self.assertEqual(self.parent_move(child, self.maya)["column_name"], SECRET_COLUMN)

    def test_parent_on_another_board_is_judged_there(self):
        child = self.released_child()
        other = Board.objects.create(name="Private", owner=self.owner)
        col = Column.objects.create(board=other, name="X", position=0)
        lane = Swimlane.objects.create(board=other, name="Y", position=0)
        Card.objects.filter(pk=self.parent.pk).update(board=other, column=col, swimlane=lane)
        self.assertIsNone(self.parent_move(child, self.maya))
        BoardMembership.objects.create(board=other, user=self.sam, role=Role.VIEWER)
        self.assertEqual(self.parent_move(child, self.sam)["board_id"], other.pk)

    def test_archived_or_unlinked_parent_is_still_named(self):
        from django.utils import timezone
        child = self.released_child()
        Card.objects.filter(pk=self.parent.pk).update(archived_at=timezone.now())
        self.link(child).delete()
        self.assertEqual(self.parent_move(child, self.maya)["title"], SECRET_TITLE)

    def test_deleted_parent_reads_neutral(self):
        child = self.released_child()
        with patch("boards.broadcast.broadcast_board_event"):
            Card.objects.get(pk=self.parent.pk).delete()
        self.assertIsNone(self.parent_move(child, self.maya))

    def test_deleted_parent_board_reads_neutral(self):
        child = self.released_child()
        with patch("boards.broadcast.broadcast_board_event"):
            Board.objects.get(pk=self.pboard.pk).delete()
        self.assertIsNone(self.parent_move(child, self.maya))

    def test_deleted_mover_drops_only_the_name(self):
        child = self.released_child()
        CardMovement.objects.filter(card=self.parent).update(moved_by=None)
        move = self.parent_move(child, self.maya)
        self.assertIsNone(move["moved_by"])
        self.assertEqual(move["title"], SECRET_TITLE)


class NoCauseTests(ParentMoveFixture):
    def test_a_pulled_child_stores_no_cause(self):
        child = self.planned_child()
        self.move(child, self.cboard, self.doing, self.clane)
        self.assertIsNone(self.release_row(child).cause_movement_id)
        self.assertIsNone(self.parent_move(child, self.maya))

    def test_a_reorder_stores_no_cause(self):
        child = self.planned_child()
        Column.objects.filter(pk=self.proposal.pk).update(position=99)
        Column.objects.filter(pk=self.lead.pk).update(position=100)
        with patch("boards.broadcast.broadcast_board_event"):
            planned_children.release_on_reorder(self.pboard, actor=self.owner)
        self.assertIsNone(self.release_row(child).cause_movement_id)
        self.assertIsNone(self.parent_move(child, self.owner))

    def test_an_admin_column_edit_stores_no_cause(self):
        # admin.py calls release_on_move with no movement: it writes none.
        child = self.planned_child()
        planned_children.release_on_move(self.parent, to_column=self.proposal, actor=self.owner)
        self.assertIsNone(self.release_row(child).cause_movement_id)
        self.assertIsNone(self.parent_move(child, self.owner))

    def test_other_entries_carry_no_parent_move_key(self):
        child = self.released_child()
        for e in self.timeline(child, self.maya)["results"]:
            self.assertEqual("parent_move" in e["data"], e["event_type"] == "planned_released")


class QueryCountTests(ParentMoveFixture):
    def _rows(self, child, count):
        movement = CardMovement.objects.filter(card=self.parent).order_by("-pk").first()
        for i in range(count):
            card = Card.objects.create(
                board=self.pboard, column=self.lead, swimlane=self.plane, title=f"P{i}", position=i + 10,
            )
            m = CardMovement.objects.create(
                card=card, from_column=self.lead, from_column_name="Lead", to_column=self.proposal,
                to_column_name="Proposal", from_swimlane=self.plane, from_swimlane_name="Hooli",
                to_swimlane=self.plane, to_swimlane_name="Hooli", moved_by=movement.moved_by,
            )
            CardActivity.objects.create(
                card=child, event_type=EV.PLANNED_RELEASED, from_value="parent_reached", cause_movement_id=m.pk,
            )

    def test_flat_in_the_number_of_release_rows(self):
        child = self.released_child()
        client = client_for(self.maya)
        url = f"/api/v1/boards/{self.cboard.pk}/cards/{child.pk}/timeline/?limit=100"
        client.get(url)
        with CaptureQueriesContext(connection) as one:
            client.get(url)
        self._rows(child, 19)
        with CaptureQueriesContext(connection) as many:
            body = client.get(url).json()
        named = [e for e in body["results"] if e["data"].get("parent_move")]
        self.assertEqual(len(named), 20)
        self.assertEqual(len({e["data"]["parent_move"]["card_id"] for e in named}), 20)
        self.assertEqual(len(one), len(many))


class OtherSurfacesTests(ParentMoveFixture):
    def test_activities_mcp_and_export_never_carry_the_cause(self):
        from mcp_server.tools import _serialize_activity

        child = self.released_child()
        base = f"/api/v1/boards/{self.cboard.pk}"
        # The owner can open both boards: the omission is the surface's, not the role's.
        client = client_for(self.owner)
        activities = client.get(f"{base}/cards/{child.pk}/activities/")
        self.assertEqual(activities.status_code, 200)
        export = client.get(f"{base}/export/?format=json&include_history=true")
        self.assertEqual(export.status_code, 200)
        raw = export.content if not export.streaming else b"".join(export.streaming_content)
        self.assertIn(b"planned_released", raw)
        mcp = json.dumps(_serialize_activity(self.release_row(child)))
        for body in (activities.content.decode(), raw.decode(), mcp):
            self.assertNotIn(SECRET_TITLE, body)
            self.assertNotIn(SECRET_COLUMN, body)
            self.assertNotIn("cause_movement", body)
            self.assertNotIn("parent_move", body)

    def test_an_import_ignores_a_planted_cause(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        child = self.released_child()
        cause = self.release_row(child).cause_movement_id
        client = client_for(self.maya)
        export = client.get(f"/api/v1/boards/{self.cboard.pk}/export/?format=json&include_history=true")
        raw = export.content if not export.streaming else b"".join(export.streaming_content)
        doc = json.loads(raw)
        planted = 0
        for card in doc["cards"]:
            for row in card.get("activities", []):
                row["cause_movement_id"] = cause
                row["parent_move"] = {"title": SECRET_TITLE}
                planted += 1
        self.assertGreater(planted, 0)
        with patch("boards.broadcast.broadcast_board_event"):
            r = client.post(
                "/api/v1/boards/import/",
                {"file": SimpleUploadedFile("b.json", json.dumps(doc).encode(), content_type="application/json"),
                 "include_history": "true"},
                format="multipart",
            )
        self.assertEqual(r.status_code, 201, r.content)
        imported = CardActivity.objects.filter(event_type=EV.PLANNED_RELEASED).exclude(card=child)
        self.assertEqual(imported.count(), 1)
        self.assertIsNone(imported.get().cause_movement_id)


class BoardFeedTests(ParentMoveFixture):
    """The board timeline (#446) shares ``build_entries``, so it judges each viewer the same way."""

    def feed_parent_move(self, child, user):
        r = client_for(user).get(f"/api/v1/boards/{self.cboard.pk}/timeline/", {"event_types": "system"})
        self.assertEqual(r.status_code, 200, r.content)
        entries = [
            e for e in r.json()["results"]
            if e["event_type"] == "planned_released" and e["card"]["id"] == child.pk
        ]
        self.assertEqual(len(entries), 1)
        self.assertIn("parent_move", entries[0]["data"])
        return entries[0]["data"]["parent_move"]

    def test_the_board_feed_names_the_parent_only_to_a_reader_of_its_board(self):
        child = self.released_child()
        self.assertEqual(self.feed_parent_move(child, self.maya)["title"], SECRET_TITLE)
        self.assertIsNone(self.feed_parent_move(child, self.sam))

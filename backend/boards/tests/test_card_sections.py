"""Per-board card section switches (#2891, slice 5a of #2887).

``Board.card_sections`` is display only: switching a section off hides it in
the UI and never deletes, refuses or rewrites a card value. These tests pin the
API contract (shape, strict validation, partial PATCH merge, admin-only write,
member read), the audit rows, the Dimensions refusal (#2831), and that every
section's values survive and stay writable while the section is off.
"""

import datetime
import json

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.card_sections import (
    CARD_SECTION_KEYS, card_sections_error, default_card_sections, normalize_card_sections,
)
from boards.models import (
    Board, BoardMembership, BoardSettingChange, Card, CardChecklist, Column, ColumnEntryRequirement,
    CustomFieldDefinition, Swimlane,
)
from boards.serializers import CARD_SECTIONS_DIMENSIONS_LOCKED_MSG, BoardSerializer
from boards.tests.conftest import _make_board

ALL_ON = {key: True for key in CARD_SECTION_KEYS}


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_user(username="admin2891", password="pass")
        self.member = User.objects.create_user(username="member2891", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.board = _make_board(self.admin)
        BoardMembership.objects.create(board=self.board, user=self.member, role=BoardMembership.Role.MEMBER)
        self.todo = Column.objects.create(board=self.board, name="To Do", position=0)
        self.done = Column.objects.create(board=self.board, name="Done", position=1, is_done=True)
        self.lane = Swimlane.objects.create(board=self.board, name="General", position=0)
        self.card = Card.objects.create(
            board=self.board, column=self.todo, swimlane=self.lane, title="C", created_by=self.admin,
            position=0, priority="high", due_date=datetime.date(2020, 1, 1), weight=5,
        )

    @property
    def url(self):
        return f"/api/v1/boards/{self.board.pk}/"

    def patch(self, body, user=None):
        client = self.client
        if user is not None:
            client = APIClient()
            client.force_authenticate(user)
        return client.patch(self.url, {"card_sections": body}, format="json")


class DefaultsAndShapeTests(_Base):
    def test_new_board_reads_every_section_on(self):
        resp = self.client.get(self.url)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["card_sections"], ALL_ON)

    def test_full_endpoint_carries_the_same_map(self):
        Board.objects.filter(pk=self.board.pk).update(card_sections={**ALL_ON, "weight": False})
        resp = self.client.get(f"{self.url}full/")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["card_sections"], {**ALL_ON, "weight": False})

    def test_absent_or_partial_stored_value_reads_all_on(self):
        # Absent input is the safe case (#1075): a missing key shows the section.
        Board.objects.filter(pk=self.board.pk).update(card_sections={"priority": False})
        self.assertEqual(self.client.get(self.url).json()["card_sections"], {**ALL_ON, "priority": False})
        Board.objects.filter(pk=self.board.pk).update(card_sections={})
        self.assertEqual(self.client.get(self.url).json()["card_sections"], ALL_ON)

    def test_normalize_absent_input_is_all_on(self):
        self.assertEqual(normalize_card_sections(None), ALL_ON)
        self.assertEqual(normalize_card_sections("nope"), ALL_ON)
        self.assertEqual(normalize_card_sections({"weight": "false"}), ALL_ON)
        self.assertEqual(default_card_sections(), ALL_ON)

    def test_create_with_partial_map_fills_the_rest_on(self):
        resp = self.client.post("/api/v1/boards/", {"name": "New", "card_sections": {"weight": False}}, format="json")
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Board.objects.get(pk=resp.json()["id"]).card_sections, {**ALL_ON, "weight": False})


class WriteValidationTests(_Base):
    def test_partial_patch_merges_over_stored_value(self):
        self.assertEqual(self.patch({"weight": False}).status_code, 200)
        resp = self.patch({"priority": False})
        self.assertEqual(resp.status_code, 200, resp.content)
        expected = {**ALL_ON, "weight": False, "priority": False}
        self.assertEqual(resp.json()["card_sections"], expected)
        self.board.refresh_from_db()
        self.assertEqual(self.board.card_sections, expected)

    def test_unknown_key_rejected(self):
        resp = self.patch({"cover_image": False})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("unknown card section", str(resp.json()["card_sections"]))

    def test_non_boolean_values_rejected(self):
        for bad in ("false", 0, None, [], {}):
            with self.subTest(bad=bad):
                self.assertEqual(self.patch({"weight": bad}).status_code, 400)
        self.board.refresh_from_db()
        self.assertEqual(normalize_card_sections(self.board.card_sections), ALL_ON)

    def test_non_object_rejected(self):
        for bad in (True, ["weight"], "weight"):
            with self.subTest(bad=bad):
                self.assertEqual(self.patch(bad).status_code, 400)

    def test_error_helper(self):
        self.assertIsNone(card_sections_error({}))
        self.assertIsNone(card_sections_error({"weight": False}))
        self.assertIn("object", card_sections_error(None))

    def test_member_cannot_write(self):
        resp = self.patch({"weight": False}, user=self.member)
        self.assertEqual(resp.status_code, 403)
        self.board.refresh_from_db()
        self.assertEqual(normalize_card_sections(self.board.card_sections), ALL_ON)

    def test_member_can_read(self):
        client = APIClient()
        client.force_authenticate(self.member)
        resp = client.get(self.url)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["card_sections"], ALL_ON)

    def test_outsider_cannot_write(self):
        outsider = User.objects.create_user(username="outsider2891", password="pass")
        self.assertEqual(self.patch({"weight": False}, user=outsider).status_code, 404)
        self.board.refresh_from_db()
        self.assertEqual(normalize_card_sections(self.board.card_sections), ALL_ON)

    def _client_for(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def _viewer(self):
        viewer = User.objects.create_user(username="viewer2891", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        return viewer

    def _assert_unchanged(self):
        self.board.refresh_from_db()
        self.assertEqual(normalize_card_sections(self.board.card_sections), ALL_ON)

    def test_viewer_cannot_write(self):
        self.assertEqual(self.patch({"weight": False}, user=self._viewer()).status_code, 403)
        self._assert_unchanged()

    def test_viewer_can_read(self):
        client = self._client_for(self._viewer())
        for url in (self.url, f"{self.url}full/"):
            with self.subTest(url=url):
                resp = client.get(url)
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp.json()["card_sections"], ALL_ON)

    def test_member_cannot_full_update(self):
        resp = self._client_for(self.member).put(
            self.url, {"name": self.board.name, "card_sections": {"weight": False}}, format="json",
        )
        self.assertEqual(resp.status_code, 403)
        self._assert_unchanged()

    def test_outsider_cannot_read(self):
        client = self._client_for(User.objects.create_user(username="reader2891", password="pass"))
        for url in (self.url, f"{self.url}full/"):
            with self.subTest(url=url):
                self.assertEqual(client.get(url).status_code, 404)

    def test_unauthenticated_request_is_refused(self):
        anon = APIClient()
        responses = {
            "get": anon.get(self.url),
            "full": anon.get(f"{self.url}full/"),
            "patch": anon.patch(self.url, {"card_sections": {"weight": False}}, format="json"),
        }
        for name, resp in responses.items():
            with self.subTest(name=name):
                self.assertIn(resp.status_code, (401, 403))
        self._assert_unchanged()

    def test_schema_documents_every_key(self):
        field = BoardSerializer().fields["card_sections"]
        self.assertEqual(field.to_representation(None), ALL_ON)


class AuditTests(_Base):
    def test_each_changed_switch_is_one_audit_row(self):
        BoardSettingChange.objects.filter(board=self.board).delete()
        self.patch({"weight": False, "priority": False, "due_date": True})
        rows = {
            r.setting: (r.old_value, r.new_value, r.actor_id)
            for r in BoardSettingChange.objects.filter(board=self.board)
        }
        self.assertEqual(rows, {
            "card_sections.weight": ("true", "false", self.admin.pk),
            "card_sections.priority": ("true", "false", self.admin.pk),
        })

    def test_unchanged_patch_writes_no_row(self):
        BoardSettingChange.objects.filter(board=self.board).delete()
        self.patch({"weight": True})
        self.assertFalse(BoardSettingChange.objects.filter(board=self.board).exists())

    def test_board_created_with_a_section_off_records_it(self):
        resp = self.client.post("/api/v1/boards/", {"name": "New", "card_sections": {"checklist": False}}, format="json")
        rows = list(BoardSettingChange.objects.filter(board_id=resp.json()["id"]).values_list("setting", "new_value"))
        self.assertIn(("card_sections.checklist", "false"), rows)
        self.assertNotIn("card_sections.weight", [s for s, _ in rows])


class DimensionsRefusalTests(_Base):
    def setUp(self):
        super().setUp()
        self.field = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown", choices_json=["Pending", "Approved"],
            is_dimension=True, choice_resolutions={"Approved": "satisfied"},
        )

    def test_refused_while_an_entry_requirement_needs_a_dimension(self):
        ColumnEntryRequirement.objects.create(column=self.done, field_definition=self.field, operator="satisfied")
        resp = self.patch({"dimensions": False})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["card_sections"], [CARD_SECTIONS_DIMENSIONS_LOCKED_MSG])
        self.board.refresh_from_db()
        self.assertTrue(normalize_card_sections(self.board.card_sections)["dimensions"])

    def test_allowed_without_such_a_requirement(self):
        ColumnEntryRequirement.objects.create(column=self.done, field_definition=self.field, operator="filled")
        self.assertEqual(self.patch({"dimensions": False}).status_code, 200)

    def test_other_switches_never_refused_by_the_requirement(self):
        ColumnEntryRequirement.objects.create(column=self.done, field_definition=self.field, operator="satisfied")
        self.assertEqual(self.patch({"weight": False, "checklist": False}).status_code, 200)


class OffChangesNoStoredDataTests(_Base):
    """Per section: turning it off keeps every value, and the API still returns and accepts it."""

    def setUp(self):
        super().setUp()
        CardChecklist.objects.create(card=self.card, text="Step", position=0)
        self.card_url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/"

    def _snapshot(self):
        card = Card.objects.get(pk=self.card.pk)
        return (card.priority, card.due_date, card.weight, card.checklist_items.count())

    def test_each_section_off_keeps_values_and_api_contract(self):
        before = self._snapshot()
        for key in CARD_SECTION_KEYS:
            with self.subTest(section=key):
                self.assertEqual(self.patch({**ALL_ON, key: False}).status_code, 200)
                self.assertEqual(self._snapshot(), before)
                body = self.client.get(self.card_url).json()
                self.assertEqual(
                    (body["priority"], body["due_date"], body["weight"]), ("high", "2020-01-01", 5),
                )
                self.assertEqual(self.patch(ALL_ON).status_code, 200)

    def test_values_still_writable_with_every_section_off(self):
        self.patch({key: False for key in CARD_SECTION_KEYS})
        resp = self.client.patch(
            self.card_url, {"priority": "urgent", "due_date": "2030-02-03", "weight": 8}, format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        card = Card.objects.get(pk=self.card.pk)
        self.assertEqual((card.priority, card.due_date, card.weight), ("urgent", datetime.date(2030, 2, 3), 8))


class ImportExportTests(_Base):
    def _export(self):
        resp = self.client.get(f"{self.url}export/?format=json")
        self.assertEqual(resp.status_code, 200)
        return json.loads(resp.content)

    def _import(self, data):
        cache.clear()
        upload = SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json")
        return self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")

    def test_round_trip(self):
        Board.objects.filter(pk=self.board.pk).update(card_sections={**ALL_ON, "relations": False})
        data = self._export()
        self.assertEqual(data["card_sections"], {**ALL_ON, "relations": False})
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Board.objects.get(pk=resp.json()["id"]).card_sections, {**ALL_ON, "relations": False})

    def test_old_export_without_the_key_imports_all_on(self):
        data = self._export()
        data.pop("card_sections")
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(normalize_card_sections(Board.objects.get(pk=resp.json()["id"]).card_sections), ALL_ON)

    def test_partial_map_fills_the_rest_on(self):
        data = self._export()
        data["card_sections"] = {"weight": False}
        resp = self._import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(Board.objects.get(pk=resp.json()["id"]).card_sections, {**ALL_ON, "weight": False})

    def test_surrogate_key_is_a_400_not_a_500(self):
        data = self._export()
        raw = json.dumps(data).replace('"card_sections": {', '"card_sections": {"\\ud800": true, ', 1)
        cache.clear()
        upload = SimpleUploadedFile("b.json", raw.encode(), content_type="application/json")
        resp = self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 400)

    def test_invalid_map_refused(self):
        for bad in ({"cover": True}, {"weight": "no"}, ["weight"]):
            with self.subTest(bad=bad):
                data = self._export()
                data["card_sections"] = bad
                resp = self._import(data)
                self.assertEqual(resp.status_code, 400)
                self.assertIn("card_sections", resp.json()["detail"])

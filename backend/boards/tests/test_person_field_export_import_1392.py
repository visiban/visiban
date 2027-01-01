"""Person custom fields in exports and imports: usernames in, usernames out (#1392, ADR 0037)."""
import csv
import io
import json
from unittest.mock import patch

from django.db import connection
from django.test.utils import CaptureQueriesContext

from boards import hooks
from boards.models import (
    Board, BoardMembership, CardActivity, CardMovement, CustomFieldDefinition, CustomFieldValue,
    SwimlaneCustomFieldDefinition, SwimlaneCustomFieldValue,
)
from boards.tests.test_person_field_1392 import PersonFieldBase
from boards.views.import_export import _PersonNames, _imported_person_names

IMPORT_URL = "/api/v1/boards/import/"
ET = CardActivity.EventType


class PersonFieldFileBase(PersonFieldBase):
    def export(self, fmt="json", user=None):
        resp = self.api(user).get(f"/api/v1/boards/{self.board.pk}/export/?format={fmt}")
        self.assertEqual(resp.status_code, 200)
        text = (b"".join(resp.streaming_content) if resp.streaming else resp.content).decode("utf-8-sig")
        return json.loads(text) if fmt == "json" else text

    def load(self, data, user=None, **options):
        upload = io.BytesIO(json.dumps(data).encode())
        upload.name = "board.json"
        body = {"file": upload}
        if options:
            body["options"] = json.dumps(options)
        resp = self.api(user).post(IMPORT_URL, body, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.data)
        return Board.objects.get(pk=resp.data["id"]), resp.data["import_summary"]["skipped"]

    def values(self, board):
        return (
            CustomFieldValue.objects.filter(card__board=board).values_list("value", flat=True).first(),
            SwimlaneCustomFieldValue.objects.filter(swimlane__board=board).values_list("value", flat=True).first(),
        )

    def history(self, board):
        return list(CardActivity.objects.filter(
            board=board, event_type=ET.CUSTOM_FIELD_CHANGED,
        ).order_by("created_at", "pk").values_list("from_value", "to_value", "value_type"))

    def name_both(self, person):
        for url, field in self.targets():
            self.assertEqual(self.set(url, field, person.pk).status_code, 200)


class PersonFieldExportTests(PersonFieldFileBase):
    def test_json_carries_usernames_and_no_id_or_email(self):
        self.name_both(self.viewer)
        self.set(self.card_url, self.card_field, self.member.pk)
        data = self.export()
        self.assertEqual(data["schema_version"], 2)
        self.assertEqual(data["custom_fields"][0]["field_type"], "person")
        self.assertEqual(data["cards"][0]["custom_field_values"], {"AE": self.member.username})
        self.assertEqual(data["swimlanes"][0]["custom_field_values"], {"Manager": self.viewer.username})
        rows = [a for a in data["cards"][0]["activities"] if a["event_type"] == "custom_field_changed"]
        self.assertEqual(
            [(a["from_value"], a["to_value"], a["value_type"]) for a in rows],
            [("", self.viewer.username, "person"), (self.viewer.username, self.member.username, "person")])
        text = json.dumps(data)
        for person in (self.viewer, self.member):
            self.assertNotIn(person.email, text)

    def test_csv_carries_usernames(self):
        self.name_both(self.viewer)
        row = next(csv.DictReader(io.StringIO(self.export("csv"))))
        self.assertEqual(
            (row["Custom: AE"], row["Swimlane Custom: Manager"]), (self.viewer.username, self.viewer.username))

    def test_someone_who_left_keeps_their_username_and_a_deleted_account_has_none(self):
        self.name_both(self.left)
        self.leave(self.left)
        self.assertEqual(self.export()["cards"][0]["custom_field_values"], {"AE": self.left.username})
        self.left.delete()
        data = self.export()
        self.assertEqual(data["cards"][0]["custom_field_values"], {"AE": "Former member"})
        self.assertEqual(data["swimlanes"][0]["custom_field_values"], {"Manager": "Former member"})
        rows = [a for a in data["cards"][0]["activities"] if a["value_type"]]
        self.assertEqual([(a["from_value"], a["to_value"]) for a in rows], [("", "Former member")])

    def test_a_member_does_not_get_an_admin_only_person(self):
        SwimlaneCustomFieldDefinition.objects.filter(pk=self.lane_field.pk).update(is_admin_only=True)
        self.set(self.lane_url, self.lane_field, self.viewer.pk)
        Board.objects.filter(pk=self.board.pk).update(export_min_role="member")
        self.assertNotIn(self.viewer.username, json.dumps(self.export(user=self.member)["swimlanes"]))
        self.assertIn(self.viewer.username, json.dumps(self.export()["swimlanes"]))

    def test_the_marker_decides_after_a_recreate_as_text(self):
        value = str(self.member.pk)
        self.set(self.card_url, self.card_field, value)
        self.card_field.delete()
        text = CustomFieldDefinition.objects.create(board=self.board, name="AE", field_type="text", position=0)
        self.set(self.card_url, text, value)
        card = self.export()["cards"][0]
        self.assertEqual(card["custom_field_values"], {"AE": value})
        rows = [a for a in card["activities"] if a["event_type"] == "custom_field_changed"]
        self.assertEqual(
            [(a["to_value"], a["value_type"]) for a in rows], [(self.member.username, "person"), (value, None)])

    def test_a_deleted_cards_history_carries_usernames(self):
        self.set(self.card_url, self.card_field, self.member.pk)
        self.card.delete()
        data = self.export()
        self.assertEqual(
            [(a["to_value"], a["value_type"]) for a in data["deleted_card_history"][0]["activities"]],
            [(self.member.username, "person")])
        board, _ = self.load(data)
        self.assertEqual(self.history(board), [("", str(self.member.pk), "person")])

    def test_names_cost_no_query_per_card(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self.export()
            return len(ctx)

        def add(people):
            for person in people:
                card = self.card.__class__.objects.create(
                    board=self.board, column=self.card.column, swimlane=self.lane, title="More", position=9)
                CustomFieldValue.objects.create(card=card, field_definition=self.card_field, value=str(person.pk))
                CardActivity.objects.create(
                    card=card, event_type=ET.CUSTOM_FIELD_CHANGED, to_value=str(person.pk), value_type="person")
                CardMovement.objects.create(card=card, board=self.board, to_column=self.card.column)

        add([self.member])
        before = count()
        add([self.viewer, self.owner, self.left, self.gone, self.stranger])
        self.assertEqual(count(), before)


class PersonNamesTests(PersonFieldFileBase):
    def test_a_value_written_while_the_export_runs_is_still_named(self):
        self.set(self.card_url, self.card_field, self.member.pk)
        names = _PersonNames(self.board)
        self.assertEqual(names(str(self.member.pk)), self.member.username)
        self.set(self.card_url, self.card_field, self.viewer.pk)
        for queries in (1, 0):
            with self.assertNumQueries(queries):
                self.assertEqual(names(str(self.viewer.pk)), self.viewer.username)

    def test_a_stored_value_that_is_no_id_is_never_written_out(self):
        names = _PersonNames(self.board)
        with self.assertNumQueries(0):
            self.assertEqual([names(""), names("x@mail.test"), names("-1")], ["", "Former member", "Former member"])


    def test_imported_person_names_are_bounded_like_card_usernames(self):
        definitions = [{"name": "AE", "field_type": "person"}]
        cards = [{"custom_field_values": {"AE": name}} for name in ("ann", "ANN", "x" * 500, "bob", "cat")]
        data = {"cards": cards, "swimlanes": []}
        with patch("boards.views.import_export._IMPORT_MAX_USERNAMES", 2):
            names = list(_imported_person_names(data, {"cards": True, "history": False}, definitions, []))
        self.assertEqual(names, ["ann", "bob"])


class PersonFieldImportTests(PersonFieldFileBase):
    def test_a_round_trip_keeps_the_people_and_the_history(self):
        self.name_both(self.viewer)
        self.set(self.card_url, self.card_field, self.member.pk)
        board, skipped = self.load(self.export())
        self.assertEqual(self.values(board), (str(self.member.pk), str(self.viewer.pk)))
        self.assertEqual(skipped["person_values"], 0)
        a, b = str(self.viewer.pk), str(self.member.pk)
        self.assertEqual(self.history(board), [("", a, "person"), (a, b, "person")])
        # Stored though not a member of the new board; a write there can't add them.
        self.assertFalse(BoardMembership.objects.filter(board=board, user=self.member).exists())

    def test_names_match_case_insensitively(self):
        self.name_both(self.viewer)
        data = json.loads(json.dumps(self.export()).replace(self.viewer.username, self.viewer.username.upper()))
        self.assertEqual(self.values(self.load(data)[0]), (str(self.viewer.pk),) * 2)

    def test_an_unmatched_name_leaves_the_field_unset_and_is_counted(self):
        self.name_both(self.viewer)
        base = self.export()
        for why, name in (
            ("unknown", "nobody_here"), ("outside the visible pool", self.stranger.username),
            ("deactivated", self.gone.username), ("an id", str(self.member.pk)),
            ("an email", self.member.email), ("a deleted account", "Former member"), ("not text", 7),
        ):
            with self.subTest(why=why):
                data = json.loads(json.dumps(base))
                data["cards"][0]["custom_field_values"]["AE"] = name
                data["swimlanes"][0]["custom_field_values"]["Manager"] = name
                board, skipped = self.load(data)
                self.assertEqual(self.values(board), (None, None))
                self.assertEqual(skipped["person_values"], 2)

    def test_blank_values_are_not_counted(self):
        self.name_both(self.viewer)
        data = self.export()
        data["cards"][0]["custom_field_values"]["AE"] = ""
        data["swimlanes"][0]["custom_field_values"]["Manager"] = None
        board, skipped = self.load(data)
        self.assertEqual((self.values(board), skipped["person_values"]), ((None, None), 0))

    def test_history_with_one_unmatched_name_stays_text_on_both_sides(self):
        self.set(self.card_url, self.card_field, self.viewer.pk)
        self.set(self.card_url, self.card_field, self.member.pk)
        data = self.export()
        text = json.dumps(data).replace(self.member.username, "someone_else")
        board, _ = self.load(json.loads(text))
        self.assertEqual(self.history(board), [
            ("", str(self.viewer.pk), "person"), (self.viewer.username, "someone_else", None)])

    def test_a_marker_counts_only_on_a_field_change_and_only_as_person(self):
        self.set(self.card_url, self.card_field, self.member.pk)
        for change in ({"value_type": "user"}, {"event_type": "title_change"}):
            with self.subTest(change=change):
                data = self.export()
                row = next(a for a in data["cards"][0]["activities"] if a["value_type"])
                row.update(change)
                board, _ = self.load(data)
                self.assertFalse(CardActivity.objects.filter(board=board, value_type__isnull=False).exists())
                self.assertTrue(CardActivity.objects.filter(board=board, to_value=self.member.username).exists())

    def test_a_marker_of_another_type_is_refused(self):
        self.set(self.card_url, self.card_field, self.member.pk)
        data = self.export()
        data["cards"][0]["activities"][0]["value_type"] = ["person"]
        upload = io.BytesIO(json.dumps(data).encode())
        upload.name = "board.json"
        resp = self.api().post(IMPORT_URL, {"file": upload}, format="multipart")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("value_type", resp.data["detail"])

    def test_history_off_leaves_history_names_out(self):
        self.set(self.card_url, self.card_field, self.member.pk)
        board, skipped = self.load(self.export(), history=False)
        self.assertEqual(self.values(board)[0], str(self.member.pk))
        self.assertEqual((self.history(board), skipped["person_values"]), ([], 0))

    def test_a_file_from_an_earlier_release_still_imports(self):
        text = CustomFieldDefinition.objects.create(board=self.board, name="Note", field_type="text", position=1)
        self.set(self.card_url, text, str(self.member.pk))
        data = self.export()
        data["custom_fields"] = [f for f in data["custom_fields"] if f["field_type"] != "person"]
        data["swimlane_custom_fields"] = []
        for act in data["cards"][0]["activities"]:
            del act["value_type"]
        for version in (1, 2):
            with self.subTest(version=version):
                data["schema_version"] = version
                board, skipped = self.load(data)
                self.assertEqual(self.values(board), (str(self.member.pk), None))
                self.assertEqual(self.history(board), [("", str(self.member.pk), None)])
                self.assertEqual(skipped["person_values"], 0)

    def test_a_validator_hook_still_runs_and_cannot_name_someone_else(self):
        self.name_both(self.viewer)
        data = self.export()
        seen = []

        def swap(definition, value):
            seen.append(value)
            return str(self.member.pk)

        with patch.object(hooks, "CUSTOM_FIELD_VALIDATORS", [swap]):
            board, _ = self.load(data)
        self.assertEqual(seen, [str(self.viewer.pk)])
        self.assertEqual(self.values(board), (None, str(self.viewer.pk)))

    def test_csv_import_never_makes_a_person_field(self):
        self.name_both(self.viewer)
        upload = io.BytesIO(self.export("csv").encode())
        upload.name = "board.csv"
        resp = self.api().post(
            IMPORT_URL, {"file": upload, "options": json.dumps({"infer_field_types": True})}, format="multipart")
        self.assertEqual(resp.status_code, 201, resp.data)
        field = CustomFieldDefinition.objects.get(board_id=resp.data["id"], name="AE")
        self.assertEqual(
            (field.field_type, field.values.get().value), ("text", self.viewer.username))

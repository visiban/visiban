"""The ``person`` custom field type: writes, members, events and history (#1392, ADR 0037)."""
import json
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework import serializers
from rest_framework.test import APIClient

from boards import hooks
from boards.models import (
    Board, BoardEvent, BoardMembership, CardActivity, CustomFieldDefinition, CustomFieldValue,
    Swimlane, SwimlaneCustomFieldDefinition, SwimlaneCustomFieldValue,
)
from boards.serializers import (
    CustomFieldValuesField, SwimlaneCustomFieldValuesField, _normalize_custom_field_value,
    _run_custom_field_validator_hooks,
)
from boards.services.person_fields import PersonPool
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane
from groups.models import Group, GroupMembership

User = get_user_model()
R = BoardMembership.Role
PERSON = CustomFieldDefinition.FieldType.PERSON
REFUSED = "must be the id of an active member of this board."


class PersonFieldBase(TestCase):
    """A board in a group: owner, direct, group-inherited, all-content, removed and deactivated people."""

    def setUp(self):
        broadcast = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = broadcast.start()
        self.addCleanup(broadcast.stop)

        self.owner = self.user("owner")
        self.parent = Group.objects.create(name="Parent", owner=self.user("group_owner"))
        self.group = Group.objects.create(name="Team", owner=self.parent.owner, parent=self.parent)
        self.board = _make_board(self.owner, name="Accounts", group=self.group)
        self.lane = _make_swimlane(self.board, "Acme", 0)
        self.card = _make_card(_make_column(self.board, "Todo", 0, allow_card_creation=True), self.lane)

        self.admin, self.member, self.viewer, self.collaborator = (
            self.join(self.user(role), role) for role in (R.ADMIN, R.MEMBER, R.VIEWER, R.COLLABORATOR)
        )
        self.gone = self.join(self.user("gone", is_active=False), R.MEMBER)
        self.inherited = self.user("inherited")
        GroupMembership.objects.create(group=self.parent, user=self.inherited, role="viewer")
        # All-content access on top of a board or group role, and alone.
        self.wide_member = self.join(self.user("wide_member", can_access_all_content=True), R.VIEWER)
        self.wide_inherited = self.user("wide_inherited", can_access_all_content=True)
        GroupMembership.objects.create(group=self.group, user=self.wide_inherited, role="member")
        self.wide_only = self.user("wide_only", can_access_all_content=True)
        self.site_admin = self.join(self.user("site_admin", is_site_admin=True), R.VIEWER)
        self.stranger = self.user("stranger")
        self.left = self.join(self.user("left"), R.MEMBER)

        self.card_field = CustomFieldDefinition.objects.create(
            board=self.board, name="AE", field_type=PERSON, position=0)
        self.lane_field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Manager", field_type=PERSON, position=0, is_admin_only=False)
        self.card_url = f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/"
        self.lane_url = f"/api/v1/boards/{self.board.pk}/swimlanes/{self.lane.pk}/"

    def user(self, name, **kwargs):
        return User.objects.create_user(username=f"pf_{name}", email=f"{name}@mail.test", password="pw", **kwargs)

    def join(self, user, role):
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user

    def leave(self, user):
        BoardMembership.objects.filter(board=self.board, user=user).delete()

    def api(self, user=None):
        client = APIClient()
        client.force_authenticate(user or self.admin)
        return client

    def set(self, url, field, value, user=None):
        return self.api(user).patch(
            url, {"custom_field_values": [{"field_definition": field.pk, "value": value}]}, format="json")

    def targets(self):
        return ((self.card_url, self.card_field), (self.lane_url, self.lane_field))

    def stored(self, field):
        model = CustomFieldValue if isinstance(field, CustomFieldDefinition) else SwimlaneCustomFieldValue
        return model.objects.filter(field_definition=field).values_list("value", flat=True).first()

    def full(self, user):
        resp = self.api(user).get(f"/api/v1/boards/{self.board.pk}/full/")
        self.assertEqual(resp.status_code, 200)
        return resp.json()


class PersonFieldWriteTests(PersonFieldBase):
    def valid_people(self):
        return [
            self.owner, self.admin, self.member, self.viewer, self.collaborator, self.inherited,
            self.wide_member, self.wide_inherited, self.site_admin, self.left,
        ]

    def test_the_type_can_be_created_for_cards_and_swimlanes(self):
        for path in ("custom-fields", "swimlane-custom-fields"):
            resp = self.api().post(
                f"/api/v1/boards/{self.board.pk}/{path}/", {"name": "SA", "field_type": "person"}, format="json")
            self.assertEqual((resp.status_code, resp.data["field_type"]), (201, "person"))

    def test_every_active_listed_person_is_accepted_viewers_included(self):
        for url, field in self.targets():
            for person in self.valid_people():
                with self.subTest(url=url, person=person.username):
                    resp = self.set(url, field, str(person.pk))
                    self.assertEqual(resp.status_code, 200, resp.data)
                    self.assertIn(
                        {"field_definition": field.pk, "value": str(person.pk)}, resp.data["custom_field_values"])

    def test_anyone_else_is_refused_with_one_message(self):
        refused = {
            "stranger": self.stranger.pk, "deactivated": self.gone.pk, "all-content only": self.wide_only.pk,
            "unknown": 2**40, "too long": "9" * 30, "username": self.member.username,
            "email": self.member.email, "signed": f"+{self.member.pk}", "padded": f"0{self.member.pk}",
            "float": f"{self.member.pk}.0", "non-ASCII digit": "١", "NUL": f"{self.member.pk}\x00",
        }
        for url, field in self.targets():
            for why, value in refused.items():
                with self.subTest(url=url, why=why):
                    resp = self.set(url, field, value)
                    self.assertEqual(resp.status_code, 400)
                    self.assertEqual([str(e) for e in resp.data["custom_field_values"]], [f"'{field.name}' {REFUSED}"])
                    self.assertIsNone(self.stored(field))

    def test_other_shapes_are_refused(self):
        for url, field in self.targets():
            for value in (True, [str(self.member.pk)], {"id": self.member.pk}):
                with self.subTest(url=url, value=value):
                    self.assertEqual(self.set(url, field, value).status_code, 400)

    def test_create_applies_the_same_rule(self):
        values = lambda field, person: {"custom_field_values": [  # noqa: E731
            {"field_definition": field.pk, "value": person.pk}]}
        base = f"/api/v1/boards/{self.board.pk}"
        card = {"title": "New", "column": self.card.column_id, "swimlane": self.lane.pk}
        for path, body, field in (("cards", card, self.card_field), ("swimlanes", {"name": "L2"}, self.lane_field)):
            with self.subTest(path=path):
                bad = self.api().post(f"{base}/{path}/", {**body, **values(field, self.stranger)}, format="json")
                self.assertEqual(bad.status_code, 400)
                good = self.api().post(f"{base}/{path}/", {**body, **values(field, self.viewer)}, format="json")
                self.assertEqual(good.status_code, 201, good.data)
                self.assertEqual(self.stored(field), str(self.viewer.pk))

    def test_blank_and_null_clear_the_field(self):
        for url, field in self.targets():
            for blank in ("", None):
                with self.subTest(url=url, blank=blank):
                    self.set(url, field, self.member.pk)
                    self.assertEqual(self.set(url, field, blank).status_code, 200)
                    self.assertIsNone(self.stored(field))

    def test_an_unchanged_value_passes_after_the_person_left_and_a_new_one_does_not(self):
        def removed():
            self.leave(self.left)

        def deactivated():
            User.objects.filter(pk=self.left.pk).update(is_active=False)

        def deleted():
            User.objects.filter(pk=self.left.pk).delete()

        value = str(self.left.pk)
        for url, field in self.targets():
            self.set(url, field, value)
        for change in (removed, deactivated, deleted):
            change()
            for url, field in self.targets():
                with self.subTest(change=change.__name__, url=url):
                    self.assertEqual(self.set(url, field, value).status_code, 200)
                    self.assertEqual(self.stored(field), value)
        other = Swimlane.objects.create(board=self.board, name="Other", position=1)
        self.assertEqual(
            self.set(f"/api/v1/boards/{self.board.pk}/swimlanes/{other.pk}/", self.lane_field, value).status_code, 400)
        self.set(self.card_url, self.card_field, "")
        self.assertEqual(self.set(self.card_url, self.card_field, value).status_code, 400)

    def test_a_returning_person_can_be_named_again(self):
        self.leave(self.left)
        self.assertEqual(self.set(self.card_url, self.card_field, self.left.pk).status_code, 400)
        self.join(self.left, R.MEMBER)
        self.assertEqual(self.set(self.card_url, self.card_field, self.left.pk).status_code, 200)

    def test_another_boards_member_is_refused(self):
        other = Board.objects.create(name="Other", owner=self.stranger)
        BoardMembership.objects.create(board=other, user=self.member, role=R.MEMBER)
        self.assertEqual(self.set(self.card_url, self.card_field, self.stranger.pk).status_code, 400)

    def test_a_field_with_values_cannot_be_retyped_to_or_from_person(self):
        base = f"/api/v1/boards/{self.board.pk}"
        text = CustomFieldDefinition.objects.create(board=self.board, name="Note", field_type="text", position=1)
        lane_text = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Lane note", field_type="text", position=1)
        # The text is the id of a real member: the case that could become a reference.
        CustomFieldValue.objects.create(card=self.card, field_definition=text, value=str(self.member.pk))
        SwimlaneCustomFieldValue.objects.create(
            swimlane=self.lane, field_definition=lane_text, value=str(self.member.pk))
        self.set(self.card_url, self.card_field, self.member.pk)
        self.set(self.lane_url, self.lane_field, self.member.pk)
        for path, field, to in (
            ("custom-fields", text, "person"), ("custom-fields", self.card_field, "text"),
            ("swimlane-custom-fields", lane_text, "person"), ("swimlane-custom-fields", self.lane_field, "text"),
        ):
            with self.subTest(path=path, to=to):
                resp = self.api().patch(f"{base}/{path}/{field.pk}/", {"field_type": to}, format="json")
                self.assertEqual(resp.status_code, 400)
                self.assertIn("field_type", resp.data)

    def test_one_write_costs_the_same_however_many_people_it_names(self):
        more = [CustomFieldDefinition.objects.create(
            board=self.board, name=f"P{i}", field_type=PERSON, position=i) for i in range(1, 6)]

        def count(fields, person):
            body = {"custom_field_values": [{"field_definition": f.pk, "value": person.pk} for f in fields]}
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(self.api().patch(self.card_url, body, format="json").status_code, 200)
            return len(ctx)

        count(more, self.viewer)  # so both writes below only update rows
        self.assertEqual(count(more[:1], self.member), count(more, self.owner))


class PersonFieldGuardTests(PersonFieldBase):
    """The absent-input branch of each guard (#1075), and the validator hooks."""

    def test_no_pool_names_nobody_new(self):
        value = str(self.member.pk)
        with self.assertRaises(serializers.ValidationError):
            _normalize_custom_field_value(self.card_field, value)
        self.assertEqual(_normalize_custom_field_value(self.card_field, value, value), value)

    def test_no_board_in_context_rejects(self):
        for field_class, field in (
            (CustomFieldValuesField, self.card_field), (SwimlaneCustomFieldValuesField, self.lane_field),
        ):
            class Form(serializers.Serializer):
                custom_field_values = field_class()

            form = Form(data={"custom_field_values": [
                {"field_definition": field.pk, "value": str(self.member.pk)}]})
            with self.subTest(field=field_class.__name__):
                self.assertFalse(form.is_valid())

    def test_a_pool_without_a_board_raises_rather_than_accepting(self):
        with self.assertRaises(AttributeError):
            PersonPool(None).accepts(str(self.member.pk))

    def test_a_hook_may_refuse_clear_or_pick_another_member_only(self):
        definition = SimpleNamespace(name="AE", field_type=PERSON)
        value, pool = str(self.member.pk), PersonPool(self.board)

        def run(hook, people):
            with patch.object(hooks, "CUSTOM_FIELD_VALIDATORS", [hook]):
                return _run_custom_field_validator_hooks(definition, value, people=people)

        self.assertEqual(run(lambda d, v: None, None), value)
        self.assertEqual(run(lambda d, v: "", None), "")
        self.assertEqual(run(lambda d, v: str(self.viewer.pk), pool), str(self.viewer.pk))
        for people, other in ((pool, self.stranger), (None, self.viewer)):
            with self.assertRaises(serializers.ValidationError):
                run(lambda d, v, other=other: str(other.pk), people)

        def refuse(d, v):
            raise DjangoValidationError("no")

        with self.assertRaises(serializers.ValidationError):
            run(refuse, pool)


class PersonFieldMemberRowTests(PersonFieldBase):
    def readers(self):
        return {
            "owner": self.owner, "admin": self.admin, "member": self.member, "collaborator": self.collaborator,
            "viewer": self.viewer, "inherited": self.inherited, "site admin": self.site_admin,
            "all-content": self.wide_only,
        }

    def test_every_reader_can_resolve_exactly_the_people_a_write_accepts(self):
        """An owner, member or group member with all-content access keeps their board row.

        The client's rule is a row with a board role and ``is_active``. A row
        with role ``site_admin`` (all-content access alone) reaches only site
        admins, and is not a person the field may name.
        """
        pool = PersonPool(self.board)
        accepted = {u.pk for u in User.objects.all() if pool.accepts(str(u.pk))}
        self.assertLessEqual({self.wide_member.pk, self.wide_inherited.pk, self.owner.pk}, accepted)
        self.assertNotIn(self.wide_only.pk, accepted)
        for name, reader in self.readers().items():
            with self.subTest(reader=name):
                rows = self.full(reader)["members"]
                self.assertEqual(
                    {m["user"]["id"] for m in rows if m["role"] in R.values and m["is_active"]}, accepted)

    def test_an_owner_with_all_content_access_is_resolvable_by_everyone(self):
        User.objects.filter(pk=self.owner.pk).update(can_access_all_content=True)
        for name, reader in self.readers().items():
            with self.subTest(reader=name):
                row = next(m for m in self.full(reader)["members"] if m["user"]["id"] == self.owner.pk)
                self.assertEqual((row["role"], row["is_active"]), ("admin", True))

    def test_the_rows_do_not_say_who_has_all_content_access(self):
        for reader in (self.owner, self.admin, self.member, self.viewer):
            with self.subTest(reader=reader.username):
                rows = {m["user"]["id"]: m for m in self.full(reader)["members"]}
                self.assertNotIn(self.wide_only.pk, rows)
                self.assertEqual(
                    rows[self.wide_inherited.pk].keys(), rows[self.inherited.pk].keys())
                self.assertFalse([m for m in rows.values() if "has_all_content_access" in m])

    def test_member_writes_and_events_do_not_carry_is_active(self):
        """The web app reads a missing key as "this row did not come from /full/ yet" (#1301)."""
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.api().post(
                f"/api/v1/boards/{self.board.pk}/members/",
                {"user_id": self.gone.pk, "role": "viewer"}, format="json")
        self.assertEqual(resp.status_code, 200)
        self.assertNotIn("is_active", resp.data)
        event = BoardEvent.objects.get(board_id=self.board.pk, event="member.updated")
        self.assertNotIn("is_active", event.data)
        self.assertNotIn(self.gone.email, json.dumps(event.data))


class PersonFieldEventTests(PersonFieldBase):
    def payloads(self, call):
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(call().status_code, 200)
        return [c.args[2] for c in self.broadcast.call_args_list]

    def test_card_and_swimlane_events_carry_the_id_and_no_personal_data(self):
        for url, field in self.targets():
            with self.subTest(url=url):
                self.broadcast.reset_mock()
                payload = self.payloads(lambda: self.set(url, field, self.viewer.pk))[-1]
                self.assertEqual(
                    payload["custom_field_values"], [{"field_definition": field.pk, "value": str(self.viewer.pk)}])
                text = json.dumps(payload)
                self.assertNotIn(self.viewer.email, text)
                self.assertNotIn(self.viewer.username, text)

    def test_an_admin_only_person_is_left_out_of_events_the_feed_and_other_roles(self):
        SwimlaneCustomFieldDefinition.objects.filter(pk=self.lane_field.pk).update(is_admin_only=True)
        payload = self.payloads(lambda: self.set(self.lane_url, self.lane_field, self.viewer.pk))[-1]
        self.assertEqual(payload["custom_field_values"], [])
        event = BoardEvent.objects.get(board_id=self.board.pk, event="swimlane.updated")
        # The row webhooks and the change feed are both served from.
        self.assertEqual(event.data["custom_field_values"], [])
        feed = self.api(self.member).get(f"/api/v1/boards/{self.board.pk}/events/?since=0")
        self.assertEqual(feed.status_code, 200)
        self.assertNotIn(f'"value": "{self.viewer.pk}"', json.dumps(feed.json()))
        self.assertEqual(self.full(self.member)["swimlanes"][0]["custom_field_values"], [])
        self.assertEqual(
            self.full(self.admin)["swimlanes"][0]["custom_field_values"],
            [{"field_definition": self.lane_field.pk, "value": str(self.viewer.pk)}])

    def test_the_feed_drops_a_person_stored_before_the_field_became_admin_only(self):
        # The stored row still holds the value, so only the read-time filter can drop it.
        self.payloads(lambda: self.set(self.lane_url, self.lane_field, self.viewer.pk))
        event = BoardEvent.objects.get(board_id=self.board.pk, event="swimlane.updated")
        self.assertEqual(event.data["custom_field_values"],
                         [{"field_definition": self.lane_field.pk, "value": str(self.viewer.pk)}])
        SwimlaneCustomFieldDefinition.objects.filter(pk=self.lane_field.pk).update(is_admin_only=True)
        feed = self.api(self.member).get(f"/api/v1/boards/{self.board.pk}/events/?since=0")
        self.assertEqual(feed.status_code, 200)
        self.assertIn("swimlane.updated", json.dumps(feed.json()))
        self.assertNotIn(f'"value": "{self.viewer.pk}"', json.dumps(feed.json()))

    def test_the_public_share_page_carries_no_person(self):
        for url, field in self.targets():
            self.assertEqual(self.set(url, field, self.viewer.pk).status_code, 200)
        admin = APIClient()
        admin.force_login(self.admin)  # making a share link needs a browser session
        token = admin.post(f"/api/v1/boards/{self.board.pk}/share/").data["share_token"]
        resp = APIClient().get(f"/api/share/{token}/")
        self.assertEqual(resp.status_code, 200)
        text = resp.content.decode()
        self.assertIn(self.card.title, text)  # the card is there, its value is not
        for hidden in ("custom_field", self.card_field.name, self.lane_field.name, self.viewer.username, self.viewer.email):
            self.assertNotIn(f'"{hidden}', text)

    def test_nobody_is_notified(self):
        from boards.models import Notification
        for url, field in self.targets():
            self.payloads(lambda url=url, field=field: self.set(url, field, self.viewer.pk))
        self.assertFalse(Notification.objects.exists())


class PersonFieldHistoryTests(PersonFieldBase):
    def rows(self):
        return list(CardActivity.objects.filter(
            card=self.card, event_type=CardActivity.EventType.CUSTOM_FIELD_CHANGED,
        ).order_by("pk").values_list("from_value", "to_value", "item_text", "value_type"))

    def test_only_person_changes_are_marked(self):
        text = CustomFieldDefinition.objects.create(board=self.board, name="Note", field_type="text", position=1)
        a, b = str(self.member.pk), str(self.viewer.pk)
        for field, value in ((self.card_field, a), (self.card_field, b), (self.card_field, ""), (text, a)):
            self.set(self.card_url, field, value)
        self.assertEqual(self.rows(), [
            ("", a, "AE", "person"), (a, b, "AE", "person"), (b, "", "AE", "person"), ("", a, "Note", None),
        ])

    def test_the_marker_outlives_a_rename_and_a_recreate_as_text(self):
        value = str(self.member.pk)
        self.set(self.card_url, self.card_field, value)
        url = f"/api/v1/boards/{self.board.pk}/custom-fields/"
        self.api().patch(f"{url}{self.card_field.pk}/", {"name": "Seller"}, format="json")
        self.assertEqual(self.api().delete(f"{url}{self.card_field.pk}/").status_code, 204)
        again = self.api().post(url, {"name": "AE", "field_type": "text"}, format="json")
        self.set(self.card_url, CustomFieldDefinition.objects.get(pk=again.data["id"]), value)
        self.assertEqual(self.rows(), [("", value, "AE", "person"), ("", value, "AE", None)])

    def test_the_activity_list_and_the_timeline_send_the_marker(self):
        self.set(self.card_url, self.card_field, self.member.pk)
        activities = self.api().get(f"{self.card_url}activities/").json()
        rows = activities["results"] if isinstance(activities, dict) else activities
        self.assertEqual([r["value_type"] for r in rows if r["event_type"] == "custom_field_changed"], ["person"])
        timeline = self.api().get(f"{self.card_url}timeline/").json()
        entries = timeline["results"] if isinstance(timeline, dict) else timeline
        data = [e["data"] for e in entries if e["event_type"] == "custom_field_changed"]
        self.assertEqual(
            data, [{"event_type": "custom_field_changed", "from_value": "", "to_value": str(self.member.pk),
                    "item_text": "AE", "value_type": "person"}])


class PersonFieldSavedFilterTests(PersonFieldBase):
    """The filter shapes the web app stores for a person field pass the existing checks."""

    def save(self, state):
        return self.api().post(
            f"/api/v1/boards/{self.board.pk}/saved-filters/", {"name": "Mine", "state_json": state}, format="json")

    def test_me_is_stored_as_a_token_with_the_legacy_key_empty(self):
        for entry in (
            {"op": "in", "operands": ["me", "42"]}, {"op": "not_in", "operands": ["me"]},
            {"op": "empty"}, {"op": "not_empty"},
        ):
            with self.subTest(entry=entry):
                state = {"customFields": {str(self.card_field.pk): {"kind": "choice", "values": [], **entry}}}
                resp = self.save(state)
                self.assertEqual(resp.status_code, 201, resp.data)
                self.assertEqual(resp.data["state_json"]["customFields"], state["customFields"])
                self.api().delete(f"/api/v1/boards/{self.board.pk}/saved-filters/{resp.data['id']}/")
        rule = {"kind": "rule", "id": 1, "join": "and", "field": self.lane_field.pk, "op": "is", "values": ["me"]}
        self.assertEqual(self.save({"laneFilter": {"items": [rule]}}).status_code, 201)

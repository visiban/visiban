"""#3675: deleting or changing a card field says which entry requirements it touches.

* ``?dry_run=true`` on a field's DELETE and PATCH lists them and writes nothing.
* A real save is never refused for them; its response lists the ones no card
  can meet any more, and the requirement itself is left as the admin wrote it.
* A field set's dry-run delete also lists the set's own requirements.
"""

from unittest.mock import patch

from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from boards.models import (
    Board, BoardEvent, BoardMembership, Card, Column, ColumnEntryRequirement,
    CustomFieldDefinition, CustomFieldSet, CustomFieldValue, Swimlane,
)
from boards.services.entry_requirements import impossible_requirements, requirement_problem

R = BoardMembership.Role


class RequirementProblemTests(SimpleTestCase):
    def test_problem_per_condition(self):
        done = {"Yes": "satisfied", "No": "open"}
        cases = [
            (dict(operator="min_count", operand=3, field_type="multi_select", choices=["a", "b", "c"]), None),
            (dict(operator="min_count", operand=3, field_type="multi_select", choices=["a"]), "too_few_choices"),
            (dict(operator="filled", field_type="text"), None),
            (dict(operator="gte", operand=3, field_type="number"), None),
            (dict(operator="gte", operand=3, field_type="text"), "field_type"),
            (dict(operator="filled", field_type="checkbox"), "field_type"),
            (dict(operator="satisfied", field_type="dropdown", choices=["Yes"]), "field_type"),
            (dict(operator="satisfied", field_type="dropdown", is_dimension=True,
                  choices=["Yes", "No"], choice_resolutions=done), None),
            (dict(operator="satisfied", field_type="dropdown", is_dimension=True,
                  choices=["N/A"], choice_resolutions={"N/A": "not_applicable"}), None),
            # A resolution left for a choice that is gone does not count.
            (dict(operator="satisfied", field_type="dropdown", is_dimension=True,
                  choices=["No"], choice_resolutions=done), "no_done_choice"),
        ]
        for kwargs, expected in cases:
            with self.subTest(kwargs):
                self.assertEqual(requirement_problem(**kwargs), expected)

    def test_absent_definition_parts_read_as_a_problem_never_as_fine(self):
        self.assertEqual(
            requirement_problem(operator="min_count", operand=1, field_type="multi_select"), "too_few_choices",
        )
        self.assertEqual(
            requirement_problem(operator="min_count", field_type="multi_select", choices=["a"]), "too_few_choices",
        )
        self.assertEqual(
            requirement_problem(operator="satisfied", field_type="dropdown", is_dimension=True, choices=["a"]),
            "no_done_choice",
        )

    def test_impossible_requirements_needs_a_field_or_a_column(self):
        with self.assertRaises(ValueError):
            impossible_requirements()


class _Fixture(TestCase):
    def setUp(self):
        SiteSetting.get()
        self.admin = User.objects.create_user(username="fr_admin", password="pass")
        self.member = User.objects.create_user(username="fr_member", password="pass")
        self.outsider = User.objects.create_user(username="fr_outsider", password="pass")
        self.board = Board.objects.create(name="Fields", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role=R.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.member, role=R.MEMBER)
        self.src, self.proposal, self.commit = (
            Column.objects.create(board=self.board, name=name, position=i)
            for i, name in enumerate(("Discovery", "Proposal", "Commit"))
        )
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.tags = self._field("Tags", "multi_select", choices_json=["a", "b", "c"])
        # Commit first, so the order below is the columns' and not the rows'.
        self.filled = self._require(self.commit, None, self.tags, "filled")
        self.three = self._require(self.proposal, "hard", self.tags, "min_count", 3)

    def _field(self, name, field_type, **kw):
        return CustomFieldDefinition.objects.create(
            board=self.board, name=name, field_type=field_type,
            position=self.board.custom_field_definitions.count(), **kw,
        )

    def _require(self, column, mode, field, operator, operand=None):
        column.entry_enforcement = mode
        column.save(update_fields=["entry_enforcement"])
        return ColumnEntryRequirement.objects.create(
            column=column, field_definition=field, operator=operator, operand=operand,
            position=column.entry_requirements.count(),
        )

    def _client(self, user=None):
        client = APIClient()
        client.force_authenticate(user or self.admin)
        return client

    def _url(self, field, query=""):
        return f"/api/v1/boards/{self.board.pk}/custom-fields/{field.pk}/{query}"

    def _patch(self, body, field=None, query="", user=None):
        with patch("boards.broadcast.broadcast_board_event"):
            return self._client(user).patch(self._url(field or self.tags, query), body, format="json")

    def _names(self, items):
        return [(i["column_name"], i["problem"]) for i in items]


class DeleteFieldTests(_Fixture):
    def test_dry_run_names_every_column_and_deletes_nothing(self):
        resp = self._client().delete(self._url(self.tags, "?dry_run=true"))
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"affected_requirements": [
            {
                "requirement_uid": self.three.uid, "column_uid": self.proposal.uid, "column_name": "Proposal",
                "operator": "min_count", "operand": "3", "field_uid": self.tags.uid, "field_name": "Tags",
                "field_set_name": None, "entry_enforcement": "hard", "problem": None,
            },
            {
                "requirement_uid": self.filled.uid, "column_uid": self.commit.uid, "column_name": "Commit",
                "operator": "filled", "operand": None, "field_uid": self.tags.uid, "field_name": "Tags",
                "field_set_name": None, "entry_enforcement": None, "problem": None,
            },
        ]})
        self.assertTrue(CustomFieldDefinition.objects.filter(pk=self.tags.pk).exists())
        self.assertEqual(ColumnEntryRequirement.objects.count(), 2)
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk).exists())

    def test_a_plain_delete_still_succeeds(self):
        with patch("boards.broadcast.broadcast_board_event"):
            resp = self._client().delete(self._url(self.tags))
        self.assertEqual((resp.status_code, resp.content), (204, b""))
        self.assertFalse(ColumnEntryRequirement.objects.exists())

    def test_field_no_column_uses(self):
        free = self._field("Free", "text")
        resp = self._client().delete(self._url(free, "?dry_run=true"))
        self.assertEqual(resp.json(), {"affected_requirements": []})

    def test_query_count_does_not_grow_with_columns(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self._client().delete(self._url(self.tags, "?dry_run=true"))
            return len(ctx)

        count()  # the first request warms per-process caches
        before = count()
        for i in range(4):
            column = Column.objects.create(board=self.board, name=f"C{i}", position=10 + i)
            self._require(column, "warn", self.tags, "filled")
        self.assertEqual(count(), before)


class DryRunAccessTests(_Fixture):
    def test_admin_only_and_board_scoped(self):
        for user, status in ((self.member, 403), (self.outsider, 404)):
            with self.subTest(user.username):
                resp = self._client(user).delete(self._url(self.tags, "?dry_run=true"))
                self.assertEqual(resp.status_code, status)
                self.assertNotIn("Proposal", resp.content.decode())
                resp = self._patch({"choices": ["a"]}, query="?dry_run=true", user=user)
                self.assertEqual(resp.status_code, status)
                self.assertNotIn("Proposal", resp.content.decode())

        other = Board.objects.create(name="Other", owner=self.admin)
        url = f"/api/v1/boards/{other.pk}/custom-fields/{self.tags.pk}/?dry_run=true"
        self.assertEqual(self._client().delete(url).status_code, 404)


class ChangeFieldTests(_Fixture):
    def test_cutting_choices_below_the_number_is_flagged_before_and_after(self):
        resp = self._patch({"choices": ["a"]}, query="?dry_run=true")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(
            self._names(resp.json()["affected_requirements"]),
            [("Proposal", "too_few_choices"), ("Commit", None)],
        )
        self.tags.refresh_from_db()
        self.assertEqual(self.tags.choices_json, ["a", "b", "c"])
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk).exists())

        # The save a caller makes today keeps working, and says what it broke.
        resp = self._patch({"choices": ["a"]})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["choices"], ["a"])
        self.assertEqual(
            self._names(resp.json()["entry_requirement_warnings"]), [("Proposal", "too_few_choices")],
        )
        # The admin's number is never rewritten, and the column refuses a full card.
        self.three.refresh_from_db()
        self.assertEqual(self.three.operand, 3)
        card = Card.objects.create(
            board=self.board, column=self.src, swimlane=self.lane, title="Deal", created_by=self.admin, position=0,
        )
        CustomFieldValue.objects.create(card=card, field_definition=self.tags, value='["a"]')
        resp = self._client().post(
            f"/api/v1/boards/{self.board.pk}/cards/{card.pk}/move/",
            {"column_id": self.proposal.pk, "swimlane_id": self.lane.pk, "position": 0}, format="json",
        )
        self.assertEqual(resp.status_code, 409)

    def test_cutting_choices_that_still_leaves_enough(self):
        self.tags.choices_json = ["a", "b", "c", "d"]
        self.tags.save(update_fields=["choices_json"])
        resp = self._patch({"choices": ["a", "b", "c"]}, query="?dry_run=true")
        self.assertEqual(self._names(resp.json()["affected_requirements"]), [("Proposal", None), ("Commit", None)])
        self.assertEqual(self._patch({"choices": ["a", "b", "c"]}).json()["entry_requirement_warnings"], [])

    def test_edits_that_touch_no_requirement_list_nothing(self):
        for body in ({"name": "Labels"}, {"choices": ["c", "b", "a", "d"]}):
            with self.subTest(body):
                resp = self._patch(body, query="?dry_run=true")
                self.assertEqual(resp.json(), {"affected_requirements": []})
        # Already impossible: a rename is not what broke it, but the save still says so.
        self._patch({"choices": ["a"]})
        self.assertEqual(self._patch({"name": "L"}, query="?dry_run=true").json(), {"affected_requirements": []})
        self.assertEqual(len(self._patch({"name": "L"}).json()["entry_requirement_warnings"]), 1)

    def test_field_no_column_uses(self):
        free = self._field("Free", "multi_select", choices_json=["x", "y"])
        resp = self._patch({"choices": ["x"]}, field=free, query="?dry_run=true")
        self.assertEqual(resp.json(), {"affected_requirements": []})
        self.assertEqual(self._patch({"choices": ["x"]}, field=free).json()["entry_requirement_warnings"], [])

    def test_type_change(self):
        amount = self._field("Amount", "number")
        self._require(self.proposal, "block", amount, "gte", 50)
        for query, key in (("?dry_run=true", "affected_requirements"), ("", "entry_requirement_warnings")):
            resp = self._patch({"field_type": "text"}, field=amount, query=query)
            self.assertEqual(self._names(resp.json()[key]), [("Proposal", "field_type")])

    def test_check_with_no_choice_left_that_counts_as_done(self):
        check = self._field(
            "Design", "dropdown", is_dimension=True, choices_json=["Done", "To do"],
            choice_resolutions={"Done": "satisfied"},
        )
        self._require(self.proposal, "block", check, "satisfied")
        for body in ({"choices": ["To do"]}, {"choice_resolutions": {}}):
            with self.subTest(body):
                resp = self._patch(body, field=check, query="?dry_run=true")
                self.assertEqual(
                    self._names(resp.json()["affected_requirements"]), [("Proposal", "no_done_choice")],
                )
        # A rename carries the resolution, so nothing is dropped or broken.
        resp = self._patch(
            {"choices": ["Ready", "To do"], "choice_renames": {"Done": "Ready"}}, field=check, query="?dry_run=true",
        )
        self.assertEqual(resp.json(), {"affected_requirements": []})

    def test_dry_run_refuses_an_invalid_body_like_a_save(self):
        resp = self._patch({"choices": []}, query="?dry_run=true")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("choices", resp.json())

    def test_the_event_keeps_its_shape(self):
        self._patch({"choices": ["a"]})
        event = BoardEvent.objects.filter(board_id=self.board.pk).order_by("pk").first()
        self.assertNotIn("entry_requirement_warnings", str(event.data))


class RequirementSaveAndFieldSetTests(_Fixture):
    def test_saving_a_requirement_the_field_cannot_meet_is_flagged(self):
        url = f"/api/v1/boards/{self.board.pk}/columns/{self.proposal.pk}/entry-requirements/"
        for operand, expected in ((4, [("Proposal", "too_few_choices")]), (2, [])):
            body = {"requirements": [{"field_uid": self.tags.uid, "operator": "min_count", "operand": operand}]}
            resp = self._client().put(url, body, format="json")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(self._names(resp.json()["entry_requirement_warnings"]), expected)

    def test_field_set_dry_run_lists_the_requirements_deleted_with_it(self):
        field_set = CustomFieldSet.objects.create(board=self.board, name="MEDDIC", position=0)
        row = ColumnEntryRequirement.objects.create(
            column=self.commit, field_set=field_set, operator="set_complete", position=5,
        )
        resp = self._client().delete(f"/api/v1/boards/{self.board.pk}/field-sets/{field_set.pk}/?dry_run=true")
        self.assertEqual(resp.json()["affected_requirements"], [])
        (item,) = resp.json()["removed_requirements"]
        self.assertEqual(
            (item["requirement_uid"], item["column_name"], item["field_set_name"]), (row.uid, "Commit", "MEDDIC"),
        )
        self.assertTrue(CustomFieldSet.objects.filter(pk=field_set.pk).exists())

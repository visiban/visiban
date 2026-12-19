"""``?ordering=`` on the stock list endpoints (#2619, owner ruling: option A).

The parameter is supported and its behavior must not change. Each stock list
viewset pins an explicit ``ordering_fields`` allow-list equal to the serializer
fields DRF's implicit fallback honored before. These tests pin, per endpoint:

* the list itself (a snapshot: widening or narrowing it is a deliberate edit);
* that every listed field sorts, ascending and descending, without a 500;
* that a field that is not listed, or does not exist, is ignored as before
  (200, default order), not an error;
* that the swimlane PII fields stay admin-only, and an absent role gets the
  restricted list (#1075 absent-input rule).
"""
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, Column, CustomFieldDefinition, CustomFieldSet, Label, Swimlane,
    SwimlaneCustomFieldDefinition,
)
from boards.views.boards import BoardViewSet
from boards.views.columns import ColumnViewSet
from boards.views.custom_fields import CustomFieldDefinitionViewSet
from boards.views.field_sets import CustomFieldSetViewSet
from boards.views.labels import LabelViewSet
from boards.views.swimlane_custom_fields import SwimlaneCustomFieldDefinitionViewSet
from boards.views.swimlanes import SwimlaneViewSet
from groups.models import Group
from groups.views import GroupViewSet

# Snapshot of what each list honored when #2619 pinned it. Do not narrow in a
# 1.x release. Adding a field is allowed; edit the snapshot with it.
EXPECTED = {
    "boards": (BoardViewSet, [
        "id", "uid", "name", "description", "owner", "group", "staleness_threshold_days", "stale_warning_pct",
        "allowed_priorities", "enforce_wip_limits", "enforce_wip_hard", "enforce_weight_limits",
        "allow_assignee_override", "export_min_role", "card_density", "show_wip_at_limit",
        "always_show_column_rules", "show_row_chip_field_names", "lane_details_cap", "created_at", "updated_at",
        "health_status", "health_status_changed_at", "health_status_changed_by", "health_status_note",
        "default_preset", "health_review_days", "health_auto_enabled", "health_off_track_cards",
        "computed_health_status", "health_computed_at", "health_computed_counts", "swimlane_rollup_field",
        "commitment_column_uid", "time_zone", "cards_can_have_children", "default_child_board",
        "parent_name_singular", "parent_name_plural", "weight_limits_suspended",
    ]),
    "columns": (ColumnViewSet, [
        "id", "uid", "name", "position", "color", "wip_limit", "weight_limit", "allow_card_creation", "is_done",
        "policy", "sub_columns", "stage_tracks", "entry_enforcement", "entry_requirements",
        "staleness_threshold_days", "never_stale",
    ]),
    "swimlanes": (SwimlaneViewSet, [
        "id", "uid", "name", "contact_email", "notes", "position", "color", "is_collapsed", "created_at",
        "custom_field_values", "wip_limit", "weight_limit", "limit_enforcement", "limit_column_ids",
        "health_status", "computed_health_status", "health_computed_at", "health_computed_counts", "default_team",
        "health_status_changed_at", "health_status_changed_by", "health_status_note",
    ]),
    "labels": (LabelViewSet, ["id", "uid", "name", "color"]),
    "custom-fields": (CustomFieldDefinitionViewSet, [
        "id", "uid", "name", "field_type", "choices_json", "position", "show_on_card", "is_required", "help_text",
        "number_prefix", "number_suffix", "number_decimals", "choice_colors", "number_style",
        "threshold_direction", "threshold_warn", "threshold_alert", "threshold_warn_days", "threshold_alert_days",
        "created_at", "is_dimension", "choice_resolutions", "field_set",
    ]),
    # ``field_ids`` is a method-style field with no model column: sorting by it
    # raised a FieldError (500) before the pin, so it was never honored. Left
    # out on purpose; it is now ignored like any unknown field.
    "field-sets": (CustomFieldSetViewSet, [
        "id", "uid", "name", "description", "position", "default_size", "scope", "swimlanes", "created_at",
    ]),
    "swimlane-custom-fields": (SwimlaneCustomFieldDefinitionViewSet, [
        "id", "uid", "name", "field_type", "choices_json", "position", "show_on_row", "is_admin_only",
        "is_required", "help_text", "number_prefix", "number_suffix", "number_decimals", "choice_colors",
        "number_style", "band_visibility", "created_at",
    ]),
    "groups": (GroupViewSet, [
        "id", "name", "description", "owner", "parent", "created_at", "default_board_member_role",
        "allowed_priorities", "labels", "health_status", "health_status_changed_at", "health_status_changed_by",
        "health_status_note", "health_review_days",
    ]),
}
ADMIN_ONLY_SWIMLANE = {"contact_email", "notes"}


class ListOrderingFieldsTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="o2619-admin", password="pw", is_superuser=True, is_staff=True)
        self.viewer = User.objects.create_user(username="o2619-viewer", password="pw")
        self.board = Board.objects.create(name="Bravo", owner=self.admin)
        self.board2 = Board.objects.create(name="Alpha", owner=self.admin)
        for b in (self.board, self.board2):
            BoardMembership.objects.create(board=b, user=self.admin, role="admin")
            BoardMembership.objects.create(board=b, user=self.viewer, role="viewer")
        for name, pos in (("Bravo", 0), ("Alpha", 1)):
            Column.objects.create(board=self.board, name=name, position=pos)
            Swimlane.objects.create(board=self.board, name=name, position=pos, contact_email=f"{name}@x.test", notes=name)
            Label.objects.create(board=self.board, name=name)
            CustomFieldDefinition.objects.create(board=self.board, name=name, field_type="text", position=pos)
            CustomFieldSet.objects.create(board=self.board, name=name, position=pos)
            SwimlaneCustomFieldDefinition.objects.create(board=self.board, name=name, field_type="text", position=pos)
        self.g_b = Group.objects.create(name="Bravo", owner=self.admin)
        self.g_a = Group.objects.create(name="Alpha", owner=self.admin)
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def url(self, key):
        b = self.board.pk
        return {
            "boards": "/api/v1/boards/",
            "groups": "/api/v1/groups/",
        }.get(key, f"/api/v1/boards/{b}/{key}/")

    def names(self, resp):
        data = resp.data["results"] if isinstance(resp.data, dict) and "results" in resp.data else resp.data
        return [row["name"] for row in data]

    def test_every_list_pins_an_explicit_allow_list(self):
        for key, (view, expected) in EXPECTED.items():
            if view is SwimlaneViewSet:
                continue  # role-dependent property, covered below
            with self.subTest(key=key):
                self.assertEqual(list(view.ordering_fields), expected)

    def test_swimlane_lists_by_role(self):
        view = SwimlaneViewSet()
        view.swagger_fake_view = True
        self.assertEqual(list(view.ordering_fields), view.ORDERING_FIELDS_ADMIN)
        self.assertEqual(set(view.ORDERING_FIELDS_ADMIN), set(EXPECTED["swimlanes"][1]))
        self.assertEqual(set(view.ORDERING_FIELDS_ADMIN) - set(view.ORDERING_FIELDS_PUBLIC), ADMIN_ONLY_SWIMLANE)

    def test_every_listed_field_still_sorts(self):
        for key, (_view, expected) in EXPECTED.items():
            for field in expected:
                for sign in ("", "-"):
                    with self.subTest(key=key, ordering=sign + field):
                        resp = self.client.get(self.url(key), {"ordering": sign + field})
                        self.assertEqual(resp.status_code, 200)

    def test_sort_by_name_applies_in_both_directions(self):
        for key in ("boards", "columns", "swimlanes", "labels", "custom-fields", "field-sets",
                    "swimlane-custom-fields", "groups"):
            with self.subTest(key=key):
                asc = self.names(self.client.get(self.url(key), {"ordering": "name"}))
                desc = self.names(self.client.get(self.url(key), {"ordering": "-name"}))
                self.assertEqual(asc, sorted(asc))
                self.assertEqual(desc, sorted(desc, reverse=True))
                self.assertGreaterEqual(len(asc), 2)

    def test_unlisted_and_unknown_fields_are_ignored_not_errors(self):
        # ``member_count`` is a serializer method field, never sortable;
        # ``field_ids`` raised a 500 before the pin; ``bogus`` never existed.
        cases = [("boards", "member_count"), ("boards", "bogus"), ("columns", "-bogus"),
                 ("field-sets", "field_ids"), ("field-sets", "-field_ids"), ("groups", "bogus"),
                 ("labels", "board__name")]
        for key, term in cases:
            with self.subTest(key=key, ordering=term):
                default = self.names(self.client.get(self.url(key)))
                resp = self.client.get(self.url(key), {"ordering": term})
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(self.names(resp), default)

    def test_swimlane_pii_fields_sort_for_admin_only(self):
        url = self.url("swimlanes")
        default = self.names(self.client.get(url))
        for term in ("contact_email", "-notes"):
            admin = self.names(self.client.get(url, {"ordering": term}))
            self.assertEqual(admin, sorted(admin, reverse=term.startswith("-")))
        self.client.force_authenticate(self.viewer)
        viewer_default = self.names(self.client.get(url))
        self.assertEqual(viewer_default, default)
        for term in ("contact_email", "-contact_email", "notes", "-notes"):
            resp = self.client.get(url, {"ordering": term})
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(self.names(resp), viewer_default)
        resp = self.client.get(url, {"ordering": "-name"})
        self.assertEqual(self.names(resp), sorted(viewer_default, reverse=True))

    def test_swimlane_absent_role_gets_the_restricted_list(self):
        view = SwimlaneViewSet()
        view._board_and_role = lambda: (None, None)
        self.assertEqual(set(view.ordering_fields) & ADMIN_ONLY_SWIMLANE, set())


class ListOrderingDuplicateRowsTests(TestCase):
    """Pin today's duplicate rows for to-many sort fields (#2619, no behavior change).

    ``?ordering=<field>`` on a field that is backed by a reverse or many-to-many
    relation joins that relation, so a parent with N related rows is returned N
    times. Owner ruling A keeps these fields in the allow-list for all of 1.x, so
    the result is documented and pinned here. If a change makes these return one
    row per parent, that is a deliberate edit of ``EXPECTED_DUPLICATES`` and of
    ``docs/api/index.md`` (Ordering), not an accident.
    """

    # (list key, ordering field) -> rows returned for the one parent that has
    # two related rows (the list holds that parent plus one with none).
    EXPECTED_DUPLICATES = {
        ("field-sets", "swimlanes"): 2,
        ("columns", "sub_columns"): 2,
        ("columns", "stage_tracks"): 2,
        ("columns", "entry_requirements"): 2,
        ("groups", "labels"): 2,
        ("swimlanes", "custom_field_values"): 2,
    }

    def setUp(self):
        from boards.models import ColumnEntryRequirement, StageTrack, SubColumn, SwimlaneCustomFieldValue
        from groups.models import GroupLabel

        self.admin = User.objects.create_user(username="o2619d-admin", password="pw", is_superuser=True, is_staff=True)
        self.board = Board.objects.create(name="Dup", owner=self.admin)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        self.col = Column.objects.create(board=self.board, name="Multi", position=0)
        Column.objects.create(board=self.board, name="Plain", position=1)
        for i in range(2):
            SubColumn.objects.create(column=self.col, name=f"s{i}", position=i)
            fd = CustomFieldDefinition.objects.create(board=self.board, name=f"d{i}", field_type="text", position=i)
            StageTrack.objects.create(column=self.col, field_definition=fd, position=i)
            ColumnEntryRequirement.objects.create(column=self.col, field_definition=fd, operator="filled", position=i)
        self.lane = Swimlane.objects.create(board=self.board, name="Multi", position=0)
        Swimlane.objects.create(board=self.board, name="Plain", position=1)
        self.fset = CustomFieldSet.objects.create(board=self.board, name="Multi", position=0)
        CustomFieldSet.objects.create(board=self.board, name="Plain", position=1)
        self.fset.swimlanes.add(self.lane, Swimlane.objects.get(board=self.board, name="Plain"))
        for i in range(2):
            sfd = SwimlaneCustomFieldDefinition.objects.create(
                board=self.board, name=f"f{i}", field_type="text", position=i,
            )
            SwimlaneCustomFieldValue.objects.create(swimlane=self.lane, field_definition=sfd, value="v")
        self.group = Group.objects.create(name="Multi", owner=self.admin)
        Group.objects.create(name="Plain", owner=self.admin)
        for i in range(2):
            GroupLabel.objects.create(group=self.group, name=f"l{i}")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def test_to_many_sort_fields_repeat_a_row_per_related_item(self):
        urls = {"groups": "/api/v1/groups/"}
        for (key, field), expected in self.EXPECTED_DUPLICATES.items():
            with self.subTest(key=key, ordering=field):
                url = urls.get(key, f"/api/v1/boards/{self.board.pk}/{key}/")
                resp = self.client.get(url, {"ordering": field})
                self.assertEqual(resp.status_code, 200)
                data = resp.data["results"] if isinstance(resp.data, dict) and "results" in resp.data else resp.data
                multi = [row for row in data if row["name"] == "Multi"]
                self.assertEqual(len(multi), expected)

"""Export and import of a group of connected boards as one file (#2972, ADR 0020)."""

import copy
import io
import json
import pathlib
import zipfile
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from boards.import_errors import ImportErrorCode as C
from boards.models import (
    Board, BoardEvent, BoardExportLog, BoardMembership, Card, CardActivity, CardParentLink, CardParentUnlink,
    SwimlaneCustomFieldDefinition, SwimlaneCustomFieldValue,
)
from boards.services import card_links
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.views import group_bundle as gb
from boards.views import import_export as ie
from visiban import cache_outage
from groups.models import Group, GroupMembership
from groups.views import GroupBundleExportThrottle, GroupBundleImportThrottle

FIXTURE = pathlib.Path(__file__).parent / "fixtures" / "group_bundle_v1.json"
IMPORT = "/api/v1/groups/import/"
Role = BoardMembership.Role


def _fixture():
    return json.loads(FIXTURE.read_text("utf-8"))


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


def _post(client, data, *, filename="group.json", url=IMPORT, **fields):
    raw = data if isinstance(data, bytes) else json.dumps(data).encode("utf-8")
    return client.post(url, {"file": SimpleUploadedFile(filename, raw), **fields}, format="multipart")


class _Group(TestCase):
    """A group with a parent board, its child board, and every kind of link."""

    def setUp(self):
        cache.clear()
        self.owner = _make_user("bundle_owner")
        self.group = Group.objects.create(name="Delivery group", description="Two boards", owner=self.owner)
        GroupMembership.objects.create(group=self.group, user=self.owner, role=GroupMembership.Role.ADMIN)
        self.child_board = _make_board(self.owner, name="Delivery", group=self.group)
        self.todo = _make_column(self.child_board, "To do", allow_card_creation=True)
        self.child_lane = _make_swimlane(self.child_board)
        self.parent_board = _make_board(
            self.owner, name="Initiatives", group=self.group, cards_can_have_children=True,
            default_child_board=self.child_board,
        )
        self.plan = _make_column(self.parent_board, "Plan", allow_card_creation=True)
        self.build = _make_column(self.parent_board, "Build", order=1)
        lane = _make_swimlane(self.parent_board)
        self.parent = _make_card(self.plan, lane, "Launch")
        self.old_parent = _make_card(self.plan, lane, "Old launch", position=1, archived_at=timezone.now())
        self.released_at = timezone.now().replace(microsecond=0)
        for i, (title, parent, extra) in enumerate((
            ("Now", self.parent, {}),
            ("Planned", self.parent, {"needed_at_column": self.build}),
            ("Released", self.parent, {"needed_at_column": self.build, "planned_released_at": self.released_at}),
            ("Archived child", self.parent, {}),
            ("Child of archived", self.old_parent, {}),
        )):
            card = _make_card(
                self.todo, self.child_lane, title, position=i,
                archived_at=timezone.now() if title == "Archived child" else None,
            )
            CardParentLink.objects.create(parent=parent, child=card, created_by=self.owner, **extra)
        self.former = _make_card(self.todo, self.child_lane, "Former child", position=9)
        CardParentUnlink.objects.create(parent=self.parent, child=self.former)
        self.client = _client(self.owner)

    def _url(self, group=None):
        return f"/api/v1/groups/{(group or self.group).pk}/export/"

    def _export(self, user=None):
        res = (_client(user) if user else self.client).get(self._url())
        self.assertEqual(res.status_code, 200, res.content)
        return json.loads(res.content)

    def _refused(self, res, code, status=400):
        self.assertEqual((res.status_code, res.json()["code"]), (status, code), res.content)
        return res.json()["detail"]

    def _rows(self, group):
        return {
            link.child.title: (
                link.parent.title, link.needed_at_column and link.needed_at_column.name, link.planned_released_at,
            )
            for link in CardParentLink.objects.filter(child__board__group=group)
            .select_related("parent", "child", "needed_at_column")
        }


class RoundTripTests(_Group):
    def test_everything_between_the_boards_comes_back(self):
        before = self._rows(self.group)
        unlinks = CardParentUnlink.objects.count()
        activities = CardActivity.objects.count()
        old_activities = CardActivity.objects.filter(event_type__in=("parent_linked", "child_linked")).count()
        res = _post(self.client, self._export())
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()
        group = Group.objects.get(pk=body["group"]["id"])
        self.assertEqual((group.name, group.description, group.parent_id), ("Imported: Delivery group", "Two boards", None))
        self.assertEqual(group.owner, self.owner)
        self.assertEqual(body["group"]["board_count"], 2)
        self.assertEqual([b["name"] for b in body["boards"]], ["Delivery", "Initiatives"])
        self.assertEqual(self._rows(group), before)
        self.assertEqual(before["Planned"], ("Launch", "Build", None))
        self.assertEqual(before["Released"], ("Launch", "Build", self.released_at))
        # Every imported row is on the import's own boards, under the importer.
        for link in CardParentLink.objects.filter(child__board__group=group).select_related("parent", "needed_at_column"):
            self.assertEqual(link.created_by, self.owner)
            self.assertEqual(link.parent.board.group, group)
            if link.needed_at_column:
                self.assertEqual(link.needed_at_column.board_id, link.parent.board_id)
        parent = group.boards.get(name="Initiatives")
        self.assertEqual(parent.default_child_board, group.boards.get(name="Delivery"))
        self.assertEqual(CardParentUnlink.objects.count(), unlinks)
        self.assertEqual(
            CardActivity.objects.filter(event_type__in=("parent_linked", "child_linked")).count(), old_activities,
        )
        self.assertEqual(CardActivity.objects.count(), activities)
        summary = body["import_summary"]
        self.assertEqual(summary["links_imported"], 5)
        self.assertEqual(set(summary["skipped"]), {*ie._IMPORT_SKIP_KEYS, "parent_links", "default_child_boards"})
        self.assertEqual(set(summary["skipped"].values()), {0})
        self.assertEqual(summary["notices"], [
            "The export restriction was reset to the default (anyone with read access can export). "
            "Set it again under Board settings > Export.",
            "Members were not imported. Add people to the group to give them access to its boards.",
        ])
        self.assertEqual(summary["warnings"], [])
        self.assertEqual(
            summary["files"], {"imported": 0, "skipped": 0, "unsupported": 0, "bytes": 0, "references_skipped": 0},
        )

    def test_file_shape_and_headers(self):
        res = self.client.get(self._url())
        data = json.loads(res.content)
        self.assertEqual(
            list(data), ["bundle", "bundle_version", "group", "boards", "default_child_boards", "links"],
        )
        self.assertEqual((data["bundle"], data["bundle_version"]), ("visiban-group", 1))
        self.assertEqual(data["group"], {"name": "Delivery group", "description": "Two boards"})
        self.assertEqual(data["default_child_boards"], [{"board": 1, "child_board": 0}])
        self.assertIn(
            {"parent": [1, 0], "child": [0, 1], "needed_at_column": "Build", "planned_released_at": None},
            data["links"],
        )
        self.assertEqual(res["Cache-Control"], "no-store")
        self.assertRegex(res["Content-Disposition"], r'^attachment; filename="delivery-group-\d{8}-\d{4}\.json"$')
        # Each entry is the single-board document, unchanged.
        single = json.loads(self.client.get(f"/api/v1/boards/{self.child_board.pk}/export/?format=json").content)
        self.assertEqual(data["boards"][0], single)

    def test_group_name_override_and_repeated_board_names(self):
        data = _fixture()
        data["boards"][0]["name"] = data["boards"][1]["name"] = "Same\nname"
        data["boards"].append(copy.deepcopy(data["boards"][1]))
        res = _post(self.client, data, name="  My copy ")
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["group"]["name"], "My copy")
        self.assertEqual([b["name"] for b in res.json()["boards"]], ["Same name", "Same name - 1", "Same name - 2"])

    def test_blank_and_long_group_names(self):
        for name, expected in (("", "Imported: Group"), ("x" * 300, "Imported: " + "x" * 245)):
            data = _fixture()
            data["group"]["name"] = name
            res = _post(self.client, data)
            self.assertEqual(res.status_code, 201, res.content)
            self.assertEqual(res.json()["group"]["name"], expected)

    def test_other_group_settings_in_the_file_are_not_read(self):
        data = _fixture()
        data["group"].update(parent=self.group.pk, default_board_member_role="admin", health_status="off_track")
        res = _post(self.client, data)
        group = Group.objects.get(pk=res.json()["group"]["id"])
        self.assertIsNone(group.parent)
        self.assertIsNone(group.health_status)
        self.assertEqual(
            group.default_board_member_role, Group._meta.get_field("default_board_member_role").get_default(),
        )

    def test_committed_v1_fixture_imports(self):
        res = _post(self.client, _fixture())
        self.assertEqual(res.status_code, 201, res.content)
        group = Group.objects.get(pk=res.json()["group"]["id"])
        self.assertEqual(
            self._rows(group), {"Write docs": ("Launch", "Build", None), "Ship it": ("Launch", None, None)},
        )

    def test_board_warnings_name_their_board_and_files_are_counted(self):
        data = _fixture()
        data["boards"][0]["columns"][0]["entry_requirements"] = [
            {"field": "No such field", "field_set": None, "operator": "filled", "operand": None},
        ]
        data["boards"][1]["cards"][0]["attachments"] = [{"id": 1, "filename": "a.png", "size": 3}]
        summary = _post(self.client, data).json()["import_summary"]
        self.assertEqual(len(summary["warnings"]), 1)
        self.assertTrue(summary["warnings"][0].startswith("Initiatives: "), summary["warnings"])
        self.assertEqual(summary["files"]["skipped"], 1)

    def test_child_names_resolve_in_one_pool(self):
        data = _fixture()
        for board in data["boards"]:
            board["cards"][0]["assignee"] = "BUNDLE_owner"
        data["boards"][1]["cards"][1]["assignee"] = "nobody_here"
        with mock.patch.object(ie, "_resolve_import_users", wraps=ie._resolve_import_users) as resolver:
            res = _post(self.client, data)
        self.assertEqual(resolver.call_count, 1)
        self.assertEqual(set(resolver.call_args.args[0]), {"BUNDLE_owner", "nobody_here"})
        self.assertEqual(res.json()["import_summary"]["skipped"]["assignees"], 1)
        self.assertEqual(
            Card.objects.filter(board__group_id=res.json()["group"]["id"], assignee=self.owner).count(), 2,
        )

    def test_health_is_computed_after_the_links(self):
        data = _fixture()
        data["boards"][1]["health_auto_enabled"] = True
        seen = []

        def compute(board_id, **kwargs):
            seen.append(CardParentLink.objects.filter(child__board_id=board_id).count())

        with mock.patch("boards.services.health_compute.compute_board_health", side_effect=compute):
            self.assertEqual(_post(self.client, data).status_code, 201)
        self.assertEqual(seen, [2])


class ExportAccessTests(_Group):
    def _member(self, name, role=GroupMembership.Role.MEMBER):
        user = _make_user(name)
        GroupMembership.objects.create(group=self.group, user=user, role=role)
        return user

    def test_a_restricted_board_leaves_no_trace(self):
        user = self._member("bundle_member")
        self.parent_board.export_min_role = "admin"
        self.parent_board.save()
        raw = _client(user).get(self._url()).content.decode()
        data = json.loads(raw)
        self.assertEqual([b["name"] for b in data["boards"]], ["Delivery"])
        self.assertEqual((data["links"], data["default_child_boards"]), ([], []))
        for text in ("Initiatives", "Launch", "Old launch"):
            self.assertNotIn(text, raw)
        # The owner bypasses the threshold.
        self.assertEqual(len(self._export()["boards"]), 2)

    def test_a_board_the_member_has_no_role_on_is_not_even_estimated(self):
        user = self._member("bundle_member")
        # A stored role outside the enum is no access, and ends the ladder.
        BoardMembership.objects.create(board=self.parent_board, user=user, role="bogus")
        res = _client(user).get(self._url() + "?estimate=true")
        self.assertEqual(res.json(), {
            "max_boards": 20, "boards": [{"id": self.child_board.pk, "name": "Delivery", "included": True}],
            # The links to the hidden board are not counted (#3512).
            "links_left_out": 0,
        })
        self.assertNotIn("Launch", _client(user).get(self._url()).content.decode())

    def test_a_restricted_board_is_listed_in_the_estimate_but_never_in_the_file(self):
        # Decided (ADR 0020): a caller needs a role on the board to see its
        # name, so the estimate lists it with included false; the file does not.
        user = self._member("bundle_member")
        self.parent_board.export_min_role = "admin"
        self.parent_board.save()
        estimate = _client(user).get(self._url() + "?estimate=true").json()
        by_id = {b["id"]: b for b in estimate["boards"]}
        self.assertEqual(by_id[self.parent_board.pk], {"id": self.parent_board.pk, "name": "Initiatives", "included": False})
        self.assertTrue(by_id[self.child_board.pk]["included"])
        raw = _client(user).get(self._url()).content.decode()
        self.assertNotIn("Initiatives", raw)

    def test_refusals(self):
        user = self._member("bundle_member")
        Board.objects.filter(group=self.group).update(export_min_role="admin")
        detail = self._refused(_client(user).get(self._url()), "export_restricted", 403)
        self.assertEqual(detail, "Export is restricted on every board in this group.")
        estimate = _client(user).get(self._url() + "?estimate=1").json()
        self.assertEqual([b["included"] for b in estimate["boards"]], [False, False])
        for board in (self.child_board, self.parent_board):
            BoardMembership.objects.create(board=board, user=user, role="bogus")
        detail = self._refused(_client(user).get(self._url()), "nothing_to_export")
        self.assertEqual(detail, "This group has no boards you can export.")
        self.assertFalse(BoardExportLog.objects.exists())

    def test_non_members_navigation_only_and_anonymous_callers_are_refused(self):
        outsider = _make_user("bundle_outsider")
        # A board role alone is not group membership.
        BoardMembership.objects.create(board=self.child_board, user=outsider, role=Role.ADMIN)
        self.assertEqual(_client(outsider).get(self._url()).status_code, 404)
        self.assertEqual(APIClient().get(self._url()).status_code, 401)
        self.assertEqual(APIClient().post(IMPORT).status_code, 401)
        subgroup = Group.objects.create(name="Sub", owner=self.owner, parent=self.group)
        GroupMembership.objects.create(group=subgroup, user=outsider, role=GroupMembership.Role.MEMBER)
        for suffix in ("", "?estimate=true"):
            self.assertEqual(_client(outsider).get(self._url() + suffix).status_code, 403)

    def test_subgroup_boards_are_not_included(self):
        subgroup = Group.objects.create(name="Sub", owner=self.owner, parent=self.group)
        _make_board(self.owner, name="Nested", group=subgroup)
        self.assertEqual([b["name"] for b in self._export()["boards"]], ["Delivery", "Initiatives"])

    def test_links_and_defaults_to_a_board_outside_the_group_are_dropped(self):
        Board.objects.filter(pk=self.parent_board.pk).update(group=None)
        data = self._export()
        self.assertEqual((len(data["boards"]), data["links"]), (1, []))
        Board.objects.filter(pk=self.parent_board.pk).update(group=self.group)
        Board.objects.filter(pk=self.child_board.pk).update(group=None)
        data = self._export()
        self.assertEqual((len(data["boards"]), data["links"], data["default_child_boards"]), (1, [], []))

    def test_admin_only_lane_fields_and_thresholds_are_withheld_from_non_admins(self):
        lane_field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.child_board, name="Secret margin", field_type="number", is_admin_only=True,
            threshold_direction="above", threshold_warn="7319.58",
        )
        # #2219: the newer shapes live in columns of their own.
        SwimlaneCustomFieldDefinition.objects.create(
            board=self.child_board, name="Secret range", field_type="number", is_admin_only=True, position=1,
            threshold_direction="band", threshold_low_warn="-6204.37", threshold_high_warn="9108.29",
        )
        SwimlaneCustomFieldDefinition.objects.create(
            board=self.child_board, name="Secret cutoff", field_type="date", is_admin_only=True, position=2,
            threshold_direction="above", threshold_alert_date="2031-07-19",
        )
        SwimlaneCustomFieldValue.objects.create(swimlane=self.child_lane, field_definition=lane_field, value="8241.77")
        self.child_lane.notes = "SECRET-NOTE"
        self.child_lane.save()
        texts = (
            "Secret margin", "7319.58", "8241.77", "SECRET-NOTE",
            "Secret range", "-6204.37", "9108.29", "Secret cutoff", "2031-07-19",
        )
        raw = _client(self._member("bundle_member")).get(self._url()).content.decode()
        for text in texts:
            self.assertNotIn(text, raw)
        raw = self.client.get(self._url()).content.decode()
        for text in texts:
            self.assertIn(text, raw)

    def test_one_audit_row_per_board_and_none_for_an_estimate(self):
        user = self._member("bundle_member", GroupMembership.Role.VIEWER)
        self.assertEqual(_client(user).get(self._url() + "?estimate=true").status_code, 200)
        self.assertFalse(BoardExportLog.objects.exists())
        self._export(user)
        self._export()
        self.assertEqual(
            list(BoardExportLog.objects.order_by("pk").values_list(
                "board__name", "actor__username", "role_at_export", "export_format", "row_count",
            )),
            [
                ("Delivery", "bundle_member", "viewer", "group", 6),
                ("Initiatives", "bundle_member", "viewer", "group", 2),
                ("Delivery", "bundle_owner", "owner", "group", 6),
                ("Initiatives", "bundle_owner", "owner", "group", 2),
            ],
        )

    def test_a_board_that_could_not_be_imported_is_named(self):
        empty = _make_board(self.owner, name="Empty one", group=self.group)
        detail = self._refused(self.client.get(self._url()), "export_not_importable")
        self.assertEqual(
            detail,
            '"Empty one" could not be imported again, so it was not exported: Missing required field: columns',
        )
        _make_column(empty)
        self.assertIn("swimlanes", self._refused(self.client.get(self._url()), "export_not_importable"))
        self.assertFalse(BoardExportLog.objects.exists())

    def test_query_count_does_not_grow_with_links(self):
        def queries():
            with CaptureQueriesContext(connection) as ctx:
                self._export()
            return len(ctx)

        first = queries()
        for i in range(30):
            card = _make_card(self.todo, self.child_lane, f"More {i}", position=20 + i)
            CardParentLink.objects.create(parent=self.parent, child=card, needed_at_column=self.build)
        self.assertEqual(queries(), first)


class CapTests(_Group):
    def _boards(self, count):
        for i in range(count - self.group.boards.count()):
            board = _make_board(self.owner, name=f"Filler {i}", group=self.group)
            _make_column(board)
            _make_swimlane(board)

    def test_twenty_boards_pass_and_a_twenty_first_is_refused_on_both_sides(self):
        self._boards(20)
        data = self._export()
        self.assertEqual(len(data["boards"]), 20)
        self.assertEqual(_post(self.client, data).status_code, 201)
        data["boards"].append(data["boards"][0])
        with mock.patch.object(ie, "_plan_json_import") as planner:
            detail = self._refused(_post(self.client, data), C.LIMIT_EXCEEDED)
            self.assertEqual(detail, "The file has 21 boards; the limit is 20.")
            self._boards(21)
            detail = self._refused(self.client.get(self._url()), "export_too_large")
        self.assertEqual(
            detail, "This group has 21 boards to export; the limit is 20. Export its boards one at a time.",
        )
        planner.assert_not_called()

    def test_the_row_cap_counts_across_boards_links_and_defaults(self):
        data = self._export()
        tally = ie.ImportTally(rows=len(data["links"]) + len(data["default_child_boards"]))
        for board in copy.deepcopy(data["boards"]):
            self.assertIsInstance(ie._plan_json_import(board, gb._options(), self.owner, tally), ie.JsonImportPlan)
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", tally.rows):
            self.assertEqual(_post(self.client, data).status_code, 201)
            self._export()
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", tally.rows - 1):
            detail = self._refused(_post(self.client, data), C.LIMIT_EXCEEDED)
            self.assertEqual(
                detail, f"Board at index 1: Import would write more than {tally.rows - 1} rows in total.",
            )
            self._refused(self.client.get(self._url()), "export_too_large")
        # The second board alone breaks it on export, which then names it.
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", tally.rows - 7):
            self.assertIn('"Initiatives": ', self._refused(self.client.get(self._url()), "export_too_large"))

    def test_the_username_cap_counts_distinct_names_across_boards(self):
        # Two names on board 0 and a third on board 1 (plus a case variant of the first): the cap
        # only trips if the names are tallied across boards, since no board holds three alone.
        data = _fixture()
        data["boards"][0]["cards"][0]["assignee"] = "person0"
        data["boards"][0]["swimlanes"][0]["default_team"] = ["person0", "person1"]
        data["boards"][1]["cards"][0]["assignee"] = "person2"
        data["boards"][1]["cards"][1]["assignee"] = "PERSON0"
        with mock.patch.object(ie, "_IMPORT_MAX_USERNAMES", 2):
            detail = self._refused(_post(self.client, data), C.LIMIT_EXCEEDED)
        self.assertEqual(detail, "Board at index 1: Import references more than 2 distinct usernames.")
        with mock.patch.object(ie, "_IMPORT_MAX_USERNAMES", 3):
            self.assertEqual(_post(self.client, data).status_code, 201)

    def test_the_card_cap_stays_per_board_and_is_checked_before_reading(self):
        with mock.patch.object(ie, "_IMPORT_MAX_CARDS", 6):
            self._export()
        with mock.patch.object(ie, "_IMPORT_MAX_CARDS", 5), mock.patch.object(ie, "_json_export_document") as build:
            detail = self._refused(self.client.get(self._url()), "export_too_large")
        self.assertEqual(detail, '"Delivery" has more than 5 cards. Export its boards one at a time.')
        build.assert_not_called()
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", 7), mock.patch.object(ie, "_json_export_document") as build:
            self._refused(self.client.get(self._url()), "export_too_large")
        build.assert_not_called()

    def test_size_cap_on_both_sides(self):
        size = len(self.client.get(self._url()).content)
        with override_settings(MAX_UPLOAD_SIZE=size, VISIBAN_IMPORT_MAX_SIZE=size):
            data = self.client.get(self._url())
            self.assertEqual(data.status_code, 200)
            self.assertEqual(_post(self.client, data.content).status_code, 201)
        for limit in (size - 1, 10):
            with override_settings(MAX_UPLOAD_SIZE=limit, VISIBAN_IMPORT_MAX_SIZE=limit):
                detail = self._refused(self.client.get(self._url()), "export_too_large")
                self.assertIn("import limit. Export its boards one at a time.", detail)
                self._refused(_post(self.client, data.content), C.FILE_TOO_LARGE)


class ThrottleTests(_Group):
    def test_scopes_are_the_board_budgets(self):
        self.assertEqual(GroupBundleImportThrottle.scope, ie.BoardImportThrottle.scope)
        self.assertEqual(GroupBundleExportThrottle.scope, ie.BoardExportThrottle.scope)

    @staticmethod
    def _rates(export="2/hour", user="1000/hour"):
        """A ``get_rate`` that answers per scope, so the estimate's ``user`` scope is told apart."""
        return lambda throttle: {"board_export": export, "user": user}[throttle.scope]

    def test_an_export_is_charged_once_on_the_shared_counter_and_an_estimate_not_against_it(self):
        with mock.patch.object(GroupBundleExportThrottle, "get_rate", new=self._rates()), \
                mock.patch.object(ie.BoardExportThrottle, "get_rate", return_value="2/hour"):
            for _ in range(4):
                self.assertEqual(self.client.get(self._url() + "?estimate=true").status_code, 200)
            self.assertEqual(self.client.get(self._url()).status_code, 200)
            board = f"/api/v1/boards/{self.child_board.pk}/export/?format=json"
            self.assertEqual(self.client.get(board).status_code, 200)
            self.assertEqual(self.client.get(self._url()).status_code, 429)
            self.assertEqual(self.client.get(self._url() + "?estimate=true").status_code, 200)

    def test_an_estimate_is_still_held_to_the_default_user_throttle(self):
        # throttle_classes on the action replaces the default throttle, so the
        # estimate must not go unthrottled (it walks the group's boards).
        with mock.patch.object(GroupBundleExportThrottle, "get_rate", new=self._rates(user="2/hour")):
            self.assertEqual(self.client.get(self._url() + "?estimate=true").status_code, 200)
            self.assertEqual(self.client.get(self._url() + "?estimate=true").status_code, 200)
            self.assertEqual(self.client.get(self._url() + "?estimate=true").status_code, 429)

    def test_the_bundle_throttles_fail_open_on_a_cache_outage(self):
        # Like the module's other throttles: an unreachable cache is not a 500.
        import redis
        from visiban.cache_outage import FailOpenUserRateThrottle

        for throttle_cls in (GroupBundleExportThrottle, GroupBundleImportThrottle):
            self.assertTrue(issubclass(throttle_cls, FailOpenUserRateThrottle))
        from django.test import RequestFactory
        from rest_framework.request import Request

        request = Request(RequestFactory().get(self._url()))
        for throttle_cls in (GroupBundleExportThrottle, GroupBundleImportThrottle):
            with mock.patch(
                "visiban.cache_outage.UserRateThrottle.allow_request",
                side_effect=redis.exceptions.ConnectionError("down"),
            ), self.assertLogs("visiban.cache_outage", level="WARNING"):
                cache_outage._last_warned.clear()
                self.assertTrue(throttle_cls().allow_request(request, None))

    def test_an_import_is_charged_once_on_the_shared_counter(self):
        with mock.patch.object(GroupBundleImportThrottle, "get_rate", return_value="2/hour"), \
                mock.patch.object(ie.BoardImportThrottle, "get_rate", return_value="2/hour"):
            self.assertEqual(_post(self.client, _fixture()).status_code, 201)
            res = _post(self.client, _fixture()["boards"][1], url="/api/v1/boards/import/", filename="b.json")
            self.assertEqual(res.status_code, 201)
            self._refused(_post(self.client, _fixture()), "throttled", 429)


class ImportRefusalTests(_Group):
    def _refuse_edit(self, edit, code, detail=None):
        data = _fixture()
        data = edit(data) or data
        groups, boards = Group.objects.count(), Board.objects.count()
        got = self._refused(_post(self.client, data), code)
        if detail is not None:
            self.assertEqual(got, detail)
        self.assertEqual((Group.objects.count(), Board.objects.count()), (groups, boards))

    def test_the_board_import_refuses_a_bundle_by_either_key(self):
        url = "/api/v1/boards/import/"
        detail = "This file is a group export, not a board export. Import it as a group."
        board = _fixture()["boards"][0]
        for data in (_fixture(), {**board, "bundle": None}, {**board, "bundle_version": 0}):
            res = _post(self.client, data, url=url)
            self.assertEqual(self._refused(res, "group_bundle"), detail)
        # A real exported zip with the bundle swapped in for its board file, so the archive's own
        # validation runs rather than a mock of it.
        exported = self.client.get(f"/api/v1/boards/{self.child_board.pk}/export/?format=zip")
        self.assertEqual(exported.status_code, 200)
        buffer = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(b"".join(exported.streaming_content))) as source, \
                zipfile.ZipFile(buffer, "w") as archive:
            for info in source.infolist():
                body = json.dumps(_fixture()).encode() if info.filename == "board.json" else source.read(info)
                archive.writestr(info.filename, body)
        res = _post(self.client, buffer.getvalue(), url=url, filename="group.zip")
        self.assertEqual(self._refused(res, "group_bundle"), detail)

    def test_an_older_server_would_refuse_it_too(self):
        self.assertFalse({"name", "columns"} & set(self._export()))

    def test_not_a_bundle(self):
        detail = "This file is not a group export. Import a board export as a board."
        self._refuse_edit(lambda d: d["boards"][0], "not_a_bundle", detail)
        for marker in (None, "", True, "visiban-board", ["visiban-group"]):
            self._refuse_edit(lambda d, m=marker: d.update(bundle=m), "not_a_bundle", detail)
        self._refuse_edit(lambda d: [d], "not_a_bundle", detail)

    def test_unknown_versions_are_refused(self):
        detail = "This group export uses a format version this server cannot read (it reads version 1)."
        for version in (0, 2, "1", None, True, 1.0, [1]):
            self._refuse_edit(lambda d, v=version: d.update(bundle_version=v), "unsupported_bundle_version", detail)
        self._refuse_edit(lambda d: d.pop("bundle_version") and None, "unsupported_bundle_version", detail)

    def test_bad_envelopes(self):
        for edit, detail in (
            (lambda d: d.update(group=None), "'group' must be an object."),
            (lambda d: d.update(group={}), "Group 'name' must be a string."),
            (lambda d: d["group"].update(name="a\x00"), "Group 'name' must not contain NUL characters."),
            (lambda d: d["group"].update(description=None), "Group 'description' must be a string."),
            (lambda d: d.update(boards=[]), "'boards' must be a list with at least one board."),
            (lambda d: d.update(boards={"0": 1}), "'boards' must be a list with at least one board."),
            (lambda d: d.update(links={}), "'links' must be a list."),
            (lambda d: d.update(default_child_boards=None), "'default_child_boards' must be a list."),
        ):
            with self.subTest(detail):
                self._refuse_edit(edit, "invalid_import", detail)
        self._refuse_edit(lambda d: d["group"].update(description="\ud800"), "invalid_import")

    def test_a_bad_board_is_named_by_index_and_keeps_its_code(self):
        self._refuse_edit(lambda d: d["boards"][1].pop("columns") and None, "invalid_import",
                          "Board at index 1: Missing required field: columns")
        self._refuse_edit(lambda d: d["boards"].append("x"), "invalid_file",
                          "Board at index 2: Invalid JSON: expected an object at the top level.")
        self._refuse_edit(lambda d: d["boards"].append(_fixture()), "group_bundle",
                          "Board at index 2: This file is a group export, not a board export. Import it as a group.")

    def test_upload_and_field_refusals(self):
        self.assertEqual(self._refused(self.client.post(IMPORT, {}, format="multipart"), C.NO_FILE), "No file provided.")
        for filename in ("group.zip", "group.csv"):
            self.assertEqual(
                self._refused(_post(self.client, _fixture(), filename=filename), C.UNSUPPORTED_FORMAT),
                "Unsupported file format. Upload a .json group export.",
            )
        for raw in (b"{", b"\xff", b"[" * 100_000):
            self.assertEqual(
                self._refused(_post(self.client, raw), C.INVALID_FILE), "The uploaded file is not valid JSON.",
            )
        for key, value in (("group_id", str(self.group.pk)), ("options", "{}")):
            self.assertEqual(
                self._refused(_post(self.client, _fixture(), **{key: value}), C.INVALID_OPTIONS),
                f"'{key}' is not supported: a group export is always imported whole, into a new group.",
            )
            self.assertEqual(_post(self.client, _fixture(), **{key: " "}).status_code, 201)
        self.assertEqual(
            self._refused(_post(self.client, _fixture(), name="x" * 256), C.INVALID_NAME),
            "'name' must be at most 255 characters",
        )

    @override_settings(DEMO_MODE=True)
    def test_the_demo_refuses_the_import(self):
        self.assertEqual(_post(self.client, _fixture()).status_code, 403)


class AtomicityAndBroadcastTests(_Group):
    def test_a_late_failure_leaves_nothing(self):
        counts = [m.objects.count() for m in (Group, GroupMembership, Board, Card, BoardEvent, CardParentLink)]
        finish = ie._finish_json_board
        calls = []

        def fail_on_last(*args):
            calls.append(args)
            if len(calls) == 2:
                raise ValueError("SECRET-VALUE")
            return finish(*args)

        with mock.patch.object(ie, "_finish_json_board", side_effect=fail_on_last), \
                mock.patch("boards.broadcast.broadcast_board_event") as board_event, \
                mock.patch("groups.broadcast.broadcast_group_event") as group_event, \
                self.captureOnCommitCallbacks(execute=True) as callbacks:
            res = _post(self.client, _fixture())
        self.assertNotIn("SECRET-VALUE", res.content.decode())
        self._refused(res, C.INVALID_IMPORT)
        self.assertEqual([c for c in callbacks if "broadcast" in c.__qualname__], [])
        board_event.assert_not_called()
        group_event.assert_not_called()
        self.assertEqual(
            [m.objects.count() for m in (Group, GroupMembership, Board, Card, BoardEvent, CardParentLink)], counts,
        )

    def test_one_group_created_and_one_board_created_per_board(self):
        with mock.patch("boards.broadcast.broadcast_board_event") as board_event, \
                mock.patch("groups.broadcast.broadcast_group_event") as group_event, \
                self.captureOnCommitCallbacks(execute=True):
            res = _post(self.client, _fixture())
        ids = [b["id"] for b in res.json()["boards"]]
        gid = res.json()["group"]["id"]
        self.assertEqual([(c.args[0], c.args[1]) for c in board_event.call_args_list], [
            (ids[0], "board.created"), (ids[1], "board.created"),
        ])
        self.assertEqual([(c.args[0], c.args[1]) for c in group_event.call_args_list], [
            (gid, "group.created"), (gid, "board.created"), (gid, "board.created"),
        ])
        # Announced after the default child board was set.
        self.assertEqual(board_event.call_args_list[0].args[2]["default_child_board"], ids[1])
        self.assertEqual(
            list(BoardEvent.objects.filter(board_id__in=ids).order_by("pk").values_list("board_id", "event")),
            [(ids[0], "board.created"), (ids[1], "board.created")],
        )

    def test_the_group_row_is_locked_before_the_first_board(self):
        with mock.patch("groups.services.lock_group_for_board_placement", return_value=False):
            self._refused(_post(self.client, _fixture()), "not_found", 404)
        self.assertFalse(Group.objects.filter(name__startswith="Imported").exists())


class HostileLinkTests(_Group):
    def _import(self, **keys):
        data = {**_fixture(), **keys}
        res = _post(self.client, data)
        self.assertEqual(res.status_code, 201, res.content)
        return Group.objects.get(pk=res.json()["group"]["id"]), res.json()["import_summary"]

    def test_existing_ids_and_uids_link_nothing_outside_the_import(self):
        before = set(CardParentLink.objects.values_list("pk", flat=True))
        links = [
            {"parent": [self.parent_board.pk + 100, self.parent.pk], "child": [1, 0]},
            {"parent": self.parent.pk, "child": [1, 0]},
            {"parent": self.parent.uid, "child": self.former.uid},
            {"parent_id": self.parent.pk, "child_id": self.former.pk},
            {"parent": [0, self.parent.pk + 100], "child": [1, 1]},
        ]
        group, summary = self._import(
            links=links, default_child_boards=[{"board": 0, "child_board": self.child_board.pk + 100}],
        )
        self.assertEqual((summary["links_imported"], summary["skipped"]["parent_links"]), (0, 5))
        self.assertEqual(summary["skipped"]["default_child_boards"], 1)
        self.assertEqual(set(CardParentLink.objects.values_list("pk", flat=True)), before)
        self.assertFalse(group.boards.filter(default_child_board__isnull=False).exists())

    def test_a_default_child_board_that_cannot_take_a_card_is_dropped(self):
        data = _fixture()
        data["boards"][1]["columns"][0]["allow_card_creation"] = False
        res = _post(self.client, data)
        self.assertEqual(res.json()["import_summary"]["skipped"]["default_child_boards"], 1)
        self.assertFalse(
            Board.objects.filter(group_id=res.json()["group"]["id"], default_child_board__isnull=False).exists()
        )

    def test_the_writer_refuses_an_end_outside_the_import(self):
        new_parent = _make_card(self.plan, self.parent.swimlane, "P2", position=7)
        boards = {self.parent_board.pk, self.child_board.pk}
        before = CardParentLink.objects.count()
        for row, ids in (
            ((new_parent, self.former, None, None), {self.child_board.pk}),
            ((new_parent, self.former, None, None), {self.parent_board.pk}),
            ((new_parent, self.former, None, None), set()),
            ((new_parent, self.former, self.todo, None), boards),
        ):
            with self.assertRaisesMessage(RuntimeError, "names something outside the import"):
                card_links.write_imported_links([row], created_by=self.owner, board_ids=ids)
        self.assertEqual(CardParentLink.objects.count(), before)
        rows = [(new_parent, self.former, self.build, None)]
        self.assertEqual(card_links.write_imported_links(rows, created_by=self.owner, board_ids=boards), 1)


class UnresolvedLinkTests(_Group):
    def test_a_link_the_writer_cannot_resolve_is_a_400_and_rolls_back(self):
        real = gb._plan_bundle

        def broken(data, importer):
            plan = real(data, importer)
            link = plan.links[0]
            return plan._replace(links=[link._replace(column=9999)] + list(plan.links[1:]))

        groups_before, boards_before = Group.objects.count(), Board.objects.count()
        with mock.patch.object(gb, "_plan_bundle", side_effect=broken):
            res = _post(self.client, _fixture())
        self._refused(res, "invalid_import")
        self.assertEqual((Group.objects.count(), Board.objects.count()), (groups_before, boards_before))


class ResolverTests(SimpleTestCase):
    """The file-side link rules (ADR 0020, constraint 4), without a database."""

    BOARDS = [
        gb.BoardFacts(True, 3, frozenset({"Plan", "Build"})),
        gb.BoardFacts(False, 150, frozenset({"To do"})),
        gb.BoardFacts(False, 2, frozenset({"Doing"})),
        gb.BoardFacts(True, 1, frozenset({"Plan"})),
    ]

    def _link(self, parent=(0, 0), child=(1, 0), **extra):
        return {"parent": list(parent), "child": list(child), **extra}

    def _pairs(self, *entries):
        links, dropped = gb.resolve_links(list(entries), self.BOARDS)
        self.assertEqual(len(links) + dropped, len(entries))
        return [(link.parent, link.child) for link in links]

    def test_accepts_plain_planned_and_released(self):
        links, dropped = gb.resolve_links([
            self._link(),
            self._link(child=(1, 149), needed_at_column="Build", planned_released_at="2026-12-01T10:00:00Z"),
            self._link(child=(1, 2), needed_at_column=None, planned_released_at="2026-12-01T10:00:00+00:00"),
        ], self.BOARDS)
        self.assertEqual(dropped, 0)
        self.assertEqual([(x.column, x.released and x.released.isoformat()) for x in links], [
            (None, None), ("Build", "2026-12-01T10:00:00+00:00"), (None, "2026-12-01T10:00:00+00:00"),
        ])

    def test_malformed_entries_are_dropped(self):
        for bad in (None, "x", 5, [], {}, {"parent": [0, 0]}, {"child": [1, 0]}):
            self.assertEqual(self._pairs(bad), [], bad)
        for ref in (None, 0, "00", [0], [0, 0, 0], [True, 0], [0, False], [-1, 0], [0, -1], [4, 0], [0, 3],
                    [10**30, 0], [0, 10**30], [0.0, 0], ["0", 0], [None, None], {"0": 0}):
            self.assertEqual(self._pairs({"parent": ref, "child": [1, 0]}), [], ref)
        for ref in ([True, 0], [1, True], [1, 150], [1, -1], None):
            self.assertEqual(self._pairs({"parent": [0, 0], "child": ref}), [], ref)

    def test_unknown_columns_and_bad_times_drop_the_whole_link(self):
        for column in ("To do", "", "build", 0, False, ["Build"], {"a": 1}):
            self.assertEqual(self._pairs(self._link(needed_at_column=column)), [], column)
        for when in ("", "yesterday", 0, False, 5, "2026-02-30T00:00:00Z", ["x"]):
            self.assertEqual(self._pairs(self._link(planned_released_at=when)), [], when)

    def test_a_release_moves_with_its_childs_board(self):
        """#3507: by the child board's own shift, before it is checked, and not at all without one."""
        boards = [self.BOARDS[0]._replace(shift_days=100), self.BOARDS[1]._replace(shift_days=3), self.BOARDS[2]]

        def released(child, when):
            links, _dropped = gb.resolve_links([self._link(child=child, planned_released_at=when)], boards)
            return [link.released.isoformat() for link in links]

        self.assertEqual(released((1, 0), "2026-03-13T08:00:00+00:00"), ["2026-03-16T08:00:00+00:00"])
        self.assertEqual(released((1, 0), "2026-03-13T08:00:00Z"), ["2026-03-16T08:00:00+00:00"])
        self.assertEqual(released((2, 0), "2026-03-13T08:00:00+00:00"), ["2026-03-13T08:00:00+00:00"])
        # Unusable before the shift or because of it: refused, never a 500.
        self.assertEqual(released((1, 0), "2026-02-30T00:00:00Z"), [])
        self.assertEqual(released((1, 0), "9999-12-30T12:00:00+00:00"), ["9999-12-30T12:00:00+00:00"])
        for bad in (0, False, 5, ["x"]):
            self.assertEqual(released((1, 0), bad), [], bad)

    def test_tiers(self):
        # A parent on a flag-off board is kept since #3513 (test_group_bundle_flag_off_parent_3513).
        self.assertEqual(self._pairs(self._link(parent=(2, 0))), [((2, 0), (1, 0))])
        self.assertEqual(self._pairs(self._link(child=(3, 0))), [])  # a child on a parent board
        self.assertEqual(self._pairs(self._link(child=(0, 1))), [])  # one board
        self.assertEqual(self._pairs(self._link(parent=(1, 1))), [])
        # A child is never a parent: listing it as one is dropped, either way round.
        self.assertEqual(self._pairs(self._link(), self._link(parent=(1, 0), child=(2, 0))), [((0, 0), (1, 0))])

    def test_one_parent_per_child_first_listed_wins(self):
        self.assertEqual(self._pairs(self._link(parent=(0, 1)), self._link(), self._link()), [((0, 1), (1, 0))])
        # A dropped entry does not claim the child.
        self.assertEqual(self._pairs(self._link(needed_at_column="No"), self._link()), [((0, 0), (1, 0))])

    def test_one_child_board_per_parent(self):
        self.assertEqual(
            self._pairs(
                self._link(child=(2, 0)), self._link(child=(1, 0)), self._link(child=(2, 1)),
                self._link(parent=(0, 1), child=(1, 0)),
            ),
            [((0, 0), (2, 0)), ((0, 0), (2, 1)), ((0, 1), (1, 0))],
        )

    def test_at_most_one_hundred_children(self):
        links, dropped = gb.resolve_links([self._link(child=(1, i)) for i in range(101)], self.BOARDS)
        self.assertEqual((len(links), dropped), (100, 1))
        self.assertEqual(links[-1].child, (1, 99))

    def test_default_child_boards(self):
        def resolve(*entries):
            accepted, dropped = gb.resolve_default_child_boards(list(entries), self.BOARDS)
            self.assertEqual(len(accepted) + dropped, len(entries))
            return accepted

        def entry(board, child):
            return {"board": board, "child_board": child}

        self.assertEqual(resolve(entry(0, 1), entry(3, 1)), {0: 1, 3: 1})
        self.assertEqual(resolve(entry(0, 2), entry(0, 1)), {0: 2})
        for bad in (entry(0, 0), entry(0, 3), entry(1, 2), entry(0, 4), entry(-1, 1), entry(True, 1), entry(0, True),
                    entry(None, 1), entry("0", 1), {}, {"board": 0}, None, [0, 1]):
            self.assertEqual(resolve(bad), {}, bad)

    def test_an_absent_tally_leaves_the_caps_per_board(self):
        board = _fixture()["boards"][0]
        rows = ie.ImportTally()
        self.assertIsNone(ie._validate_json_import_values(copy.deepcopy(board), tally=rows))
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", rows.rows):
            self.assertIsNone(ie._validate_json_import_values(copy.deepcopy(board)))
            self.assertEqual(
                ie._validate_json_import_values(copy.deepcopy(board), tally=ie.ImportTally(rows=1)),
                f"Import would write more than {rows.rows} rows in total.",
            )

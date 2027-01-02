"""Board members in the JSON export, and the opt-in member import (#1441).

The export lists direct members as ``{username, role}`` (never an email). The
import adds them only with ``import_members``, matched by username within the
importer's pool (Rule 5), roles capped at ``member``, and counts the rest.
Design: docs/adr/0021-member-export-import.md#member-export-import.
"""

import json
from unittest.mock import patch

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Column, Notification, Swimlane
from boards.permissions import group_derived_board_roles
from boards.views import import_export
from groups.models import Group, GroupMembership

IMPORT_URL = "/api/v1/boards/import/"
# Not a username or a digit string, so it cannot collide with other output (#2866).
PLANTED_EMAIL = "leak-1441.sentinel@example.test"

ADMIN = BoardMembership.Role.ADMIN
MEMBER = BoardMembership.Role.MEMBER
COLLABORATOR = BoardMembership.Role.COLLABORATOR
VIEWER = BoardMembership.Role.VIEWER


def _file(data, name="b.json"):
    return SimpleUploadedFile(name, json.dumps(data).encode(), content_type="application/json")


def _payload(members=None):
    data = {
        "schema_version": 2, "name": "Imported",
        "columns": [{"name": "To Do", "position": 0}],
        "swimlanes": [{"name": "General", "position": 0}],
        "labels": [], "cards": [],
    }
    if members is not None:
        data["members"] = members
    return data


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="imp1441", password="pass", email=PLANTED_EMAIL)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        # The importer's existing board: its members are the importer's pool.
        self.board = Board.objects.create(name="Source", owner=self.user)
        Column.objects.create(board=self.board, name="To Do", position=0)
        Swimlane.objects.create(board=self.board, name="General", position=0)
        BoardMembership.objects.create(board=self.board, user=self.user, role=ADMIN)
        self.ana = self._member("Ana1441", COLLABORATOR)
        self.bo = self._member("bo1441", ADMIN)
        self.cy = self._member("cy1441", VIEWER)
        # Exists on the instance, but shares no board or group with the importer.
        self.outsider = User.objects.create_user(username="out1441", password="pass")

    def _member(self, username, role, **extra):
        user = User.objects.create_user(username=username, password="pass", email=PLANTED_EMAIL, **extra)
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user

    def _import(self, data, options=None, **extra):
        cache.clear()
        body = {"file": _file(data), **extra}
        if options is not None:
            body["options"] = json.dumps(options)
        return self.client.post(IMPORT_URL, body, format="multipart")

    def _imported(self, data, options=None, **extra):
        with self.captureOnCommitCallbacks(execute=True):
            resp = self._import(data, options, **extra)
        self.assertEqual(resp.status_code, 201, resp.content[:500])
        body = resp.json()
        return Board.objects.get(pk=body["id"]), body["import_summary"]

    @staticmethod
    def _roles(board):
        return dict(board.memberships.values_list("user__username", "role"))


class MemberExportTests(_Base):
    def test_export_lists_direct_members_by_username_and_role_only(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        self.assertEqual(resp.status_code, 200)
        data = json.loads(resp.content)
        self.assertEqual(data["schema_version"], 2)
        self.assertEqual(data["members"], [
            {"username": "Ana1441", "role": COLLABORATOR},
            {"username": "bo1441", "role": ADMIN},
            {"username": "cy1441", "role": VIEWER},
            {"username": "imp1441", "role": ADMIN},
        ])
        self.assertNotIn(PLANTED_EMAIL, resp.content.decode())

    def test_export_leaves_out_inactive_users_and_roles_outside_the_enum(self):
        User.objects.filter(pk=self.cy.pk).update(is_active=False)
        BoardMembership.objects.filter(user=self.ana).update(role="owner")
        BoardMembership.objects.filter(user=self.bo).update(is_moderator=True)
        data = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        self.assertEqual(data["members"], [
            {"username": "bo1441", "role": ADMIN}, {"username": "imp1441", "role": ADMIN},
        ])

    def test_a_viewer_with_export_rights_gets_the_same_list(self):
        self.client.force_authenticate(self.cy)
        data = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        self.assertEqual(len(data["members"]), 4)


class MemberImportOffTests(_Base):
    MEMBERS = [{"username": "Ana1441", "role": "collaborator"}]

    def test_members_count_toward_the_row_cap_only_with_the_option(self):
        members = [{"username": "Ana1441", "role": "viewer"}, {"username": "bo1441", "role": "viewer"}]
        # Board 3 + column 1 + swimlane 1 = 5 rows, plus 2 members = 7.
        with patch.object(import_export, "_IMPORT_MAX_ROWS", 6):
            over = self._import(_payload(members), {"import_members": True})
            off = self._import(_payload(members))
        self.assertEqual(over.status_code, 400)
        self.assertEqual(over.json()["code"], "limit_exceeded")
        self.assertEqual(off.status_code, 201, off.content[:300])
        with patch.object(import_export, "_IMPORT_MAX_ROWS", 7):
            ok = self._import(_payload(members), {"import_members": True})
        self.assertEqual(ok.status_code, 201, ok.content[:300])

    def test_overlong_member_name_is_skipped_not_resolved(self):
        from boards.views.import_export import _imported_member_entries

        long_name = "n" * 151
        entries, skipped = _imported_member_entries(
            [{"username": long_name, "role": "viewer"}, {"username": "Ana1441", "role": "viewer"}]
        )
        self.assertEqual(entries, [("ana1441", "viewer")])
        self.assertEqual(skipped, 1)
        resp = self._import(
            _payload([{"username": long_name, "role": "viewer"}]), {"import_members": True}
        )
        self.assertEqual(resp.status_code, 201, resp.content[:300])

    def test_absent_option_adds_no_one_and_echoes_nothing(self):
        new, summary = self._imported(_payload(self.MEMBERS))
        self.assertEqual(self._roles(new), {"imp1441": ADMIN})
        self.assertNotIn("import_members", summary["options_applied"])
        self.assertNotIn("members", summary)

    def test_false_adds_no_one(self):
        new, summary = self._imported(_payload(self.MEMBERS), {"import_members": False})
        self.assertEqual(self._roles(new), {"imp1441": ADMIN})
        self.assertIs(summary["options_applied"]["import_members"], False)
        self.assertNotIn("members", summary)

    def test_a_file_without_members_imports_as_before(self):
        new, summary = self._imported(_payload(), {"import_members": True})
        self.assertEqual(self._roles(new), {"imp1441": ADMIN})
        self.assertEqual(summary["members"], {
            "in_file": 0, "added": 0, "unmatched": 0, "role_capped": 0, "skipped": 0, "added_members": [],
        })

    def test_option_must_be_a_boolean(self):
        resp = self._import(_payload(self.MEMBERS), {"import_members": "true"})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["code"], "invalid_options")

    def test_csv_refuses_the_option(self):
        cache.clear()
        upload = SimpleUploadedFile("b.csv", b"Title,Column\nOne,To Do\n", content_type="text/csv")
        resp = self.client.post(
            IMPORT_URL, {"file": upload, "options": json.dumps({"import_members": True})}, format="multipart",
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("import_members", resp.json()["detail"])


class MemberImportOnTests(_Base):
    def test_round_trip_restores_pool_members_with_admin_capped(self):
        data = json.loads(self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json").content)
        new, summary = self._imported(data, {"import_members": True})
        self.assertEqual(self._roles(new), {
            "imp1441": ADMIN, "Ana1441": COLLABORATOR, "bo1441": MEMBER, "cy1441": VIEWER,
        })
        self.assertEqual(summary["members"], {
            "in_file": 4, "added": 3, "unmatched": 0, "role_capped": 1, "skipped": 1,
            "added_members": [
                {"username": "Ana1441", "role": COLLABORATOR},
                {"username": "bo1441", "role": MEMBER},
                {"username": "cy1441", "role": VIEWER},
            ],
        })
        self.assertEqual(
            {e["username"]: e["role"] for e in summary["members"]["added_members"]},
            {u: r for u, r in self._roles(new).items() if u != "imp1441"},
        )
        self.assertIs(summary["options_applied"]["import_members"], True)

    def test_hostile_file_is_matched_only_within_the_pool(self):
        User.objects.create_user(username="gone1441", password="pass", is_active=False)
        BoardMembership.objects.create(
            board=self.board, user=User.objects.get(username="gone1441"), role=VIEWER,
        )
        members = [
            {"username": "ANA1441", "role": "admin"},          # case-insensitive, capped
            {"username": "ana1441", "role": "viewer"},         # repeat: first wins
            {"username": "out1441", "role": "member"},         # exists, outside the pool
            {"username": "nobody1441", "role": "member"},      # not on the instance
            {"username": "gone1441", "role": "member"},        # inactive
            {"username": "imp1441", "role": "viewer"},         # the importer keeps admin
            {"username": "cy1441", "role": "site_admin"},      # outside the enum
            {"username": "cy1441", "role": "owner"},           # outside the enum
            {"username": "", "role": "member"},
            {"role": "member"},
            ["bo1441", "member"],
            "bo1441",
        ]
        new, summary = self._imported(_payload(members), {"import_members": True})
        self.assertEqual(self._roles(new), {"imp1441": ADMIN, "Ana1441": MEMBER})
        self.assertFalse(new.memberships.filter(is_moderator=True).exists())
        self.assertEqual(summary["members"], {
            "in_file": 12, "added": 1, "unmatched": 3, "role_capped": 1, "skipped": 8,
            "added_members": [{"username": "Ana1441", "role": MEMBER}],
        })

    def test_unmatched_counts_do_not_tell_outsiders_from_unknown_names(self):
        _, a = self._imported(_payload([{"username": "out1441", "role": "member"}]), {"import_members": True})
        _, b = self._imported(_payload([{"username": "nobody1441", "role": "member"}]), {"import_members": True})
        self.assertEqual(a["members"], b["members"])

    def test_each_added_member_is_notified_with_their_role(self):
        members = [{"username": "Ana1441", "role": "collaborator"}, {"username": "bo1441", "role": "admin"}]
        new, _ = self._imported(_payload(members), {"import_members": True})
        notes = Notification.objects.filter(board=new, action_type=Notification.ActionType.BOARD_INVITE)
        self.assertEqual(
            sorted(notes.values_list("recipient__username", flat=True)), ["Ana1441", "bo1441"],
        )
        self.assertTrue(all("a Visiban export" in n.verb for n in notes))
        self.assertFalse(notes.filter(recipient=self.user).exists())

    def test_an_all_content_user_gets_a_row_unless_a_site_admin_imports(self):
        BoardMembership.objects.filter(user=self.cy).delete()
        self.cy.delete()
        self._member("all1441", VIEWER, can_access_all_content=True)
        new, summary = self._imported(
            _payload([{"username": "all1441", "role": "viewer"}]), {"import_members": True},
        )
        self.assertEqual(self._roles(new), {"imp1441": ADMIN, "all1441": VIEWER})
        self.assertEqual((summary["members"]["added"], summary["members"]["skipped"]), (1, 0))
        self.user.is_site_admin = True
        self.user.save(update_fields=["is_site_admin"])
        new, summary = self._imported(
            _payload([{"username": "all1441", "role": "viewer"}]), {"import_members": True},
        )
        self.assertEqual(self._roles(new), {"imp1441": ADMIN})
        self.assertEqual(summary["members"]["skipped"], 1)

    def test_into_a_group_a_row_never_lowers_or_repeats_the_group_role(self):
        group = Group.objects.create(name="G1441", owner=self.user)
        GroupMembership.objects.create(group=group, user=self.user, role=GroupMembership.Role.ADMIN)
        GroupMembership.objects.create(group=group, user=self.ana, role=GroupMembership.Role.ADMIN)
        GroupMembership.objects.create(group=group, user=self.bo, role=GroupMembership.Role.MEMBER)
        GroupMembership.objects.create(group=group, user=self.cy, role=GroupMembership.Role.VIEWER)
        members = [
            {"username": "Ana1441", "role": "member"},   # group admin: no row
            {"username": "bo1441", "role": "viewer"},    # would lower member: no row
            {"username": "cy1441", "role": "member"},    # raises viewer: row
        ]
        new, summary = self._imported(_payload(members), {"import_members": True}, group_id=group.pk)
        self.assertEqual(self._roles(new), {"imp1441": ADMIN, "cy1441": MEMBER})
        self.assertEqual(summary["members"]["added"], 1)
        self.assertEqual(summary["members"]["skipped"], 2)


class MemberListValidationTests(_Base):
    def test_members_must_be_a_list_even_with_the_option_off(self):
        for value in ({"username": "Ana1441"}, "Ana1441", 7):
            with self.subTest(value=value):
                resp = self._import(_payload(value))
                self.assertEqual(resp.status_code, 400)
                self.assertIn("members", resp.json()["detail"])

    def test_members_list_is_capped(self):
        members = [{"username": f"u{i}x1441", "role": "viewer"} for i in range(1001)]
        resp = self._import(_payload(members), {"import_members": True})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["code"], "limit_exceeded")
        self.assertEqual(Board.objects.filter(name="Imported").count(), 0)

    def test_members_list_is_not_capped_with_the_option_off(self):
        # The export has no member cap, so a large board's file must import (#3110).
        members = [{"username": f"u{i}x1441", "role": "viewer"} for i in range(1001)]
        for options in (None, {"import_members": False}):
            with self.subTest(options=options):
                board, _summary = self._imported(_payload(members), options)
                self.assertEqual(self._roles(board), {"imp1441": ADMIN})

    def test_validator_keeps_the_cap_when_the_option_is_not_passed(self):
        data = _payload([{"username": f"u{i}x1441", "role": "viewer"} for i in range(1001)])
        self.assertIn("'members' has 1001 entries", str(import_export._validate_json_import_values(data)))
        self.assertIsNone(import_export._validate_json_import_values(data, import_members=False))


class MemberImportBulkTests(_Base):
    """The group-role lookup is one batch, not a query pair per name (perf)."""

    def _group_with_members(self, count, tag):
        group = Group.objects.create(name=f"GB{tag}x1441", owner=self.user)
        GroupMembership.objects.create(group=group, user=self.user, role=GroupMembership.Role.ADMIN)
        roles = [GroupMembership.Role.ADMIN, GroupMembership.Role.MEMBER, GroupMembership.Role.VIEWER]
        members = []
        for i in range(count):
            user = self._member(f"gb{tag}n{i}x1441", VIEWER)
            GroupMembership.objects.create(group=group, user=user, role=roles[i % 3])
            members.append({"username": user.username, "role": "member"})
        return group, members

    def _queries(self, count, tag):
        group, members = self._group_with_members(count, tag)
        with CaptureQueriesContext(connection) as ctx:
            self._imported(_payload(members), {"import_members": True}, group_id=group.pk)
        return len(ctx)

    def test_query_count_does_not_grow_with_the_number_of_group_matches(self):
        self._queries(5, "w")  # warm the per-process caches the first import fills
        self.assertEqual(self._queries(5, "a"), self._queries(25, "b"))

    def test_helper_resolves_each_users_group_role_in_one_query(self):
        group = Group.objects.create(name="GH1441", owner=self.user)
        GroupMembership.objects.create(group=group, user=self.ana, role=GroupMembership.Role.ADMIN)
        GroupMembership.objects.create(group=group, user=self.bo, role=GroupMembership.Role.VIEWER)
        # A stored role outside the enum is ignored (fails closed), like a missing one.
        GroupMembership.objects.create(group=group, user=self.cy, role="superuser")
        self.board.group = group
        self.board.save()
        board = Board.objects.select_related("group").get(pk=self.board.pk)
        users = [self.ana, self.bo, self.cy, self.outsider]
        with self.assertNumQueries(1):
            roles = group_derived_board_roles(users, board)
        self.assertEqual(roles, {
            self.ana.pk: GroupMembership.Role.ADMIN,
            self.bo.pk: GroupMembership.Role.VIEWER,
            self.cy.pk: None,
            self.outsider.pk: None,
        })

    def test_helper_on_a_board_without_a_group_is_all_none_and_queryless(self):
        with self.assertNumQueries(0):
            roles = group_derived_board_roles([self.ana], self.board)
        self.assertEqual(roles, {self.ana.pk: None})


class MemberImportEdgeTests(_Base):
    def test_without_a_group_every_matched_user_gets_a_row(self):
        new, summary = self._imported(
            _payload([{"username": "Ana1441", "role": "member"}, {"username": "cy1441", "role": "viewer"}]),
            {"import_members": True},
        )
        self.assertEqual(self._roles(new), {"imp1441": ADMIN, "Ana1441": MEMBER, "cy1441": VIEWER})
        self.assertEqual(summary["members"]["added"], 2)

    def test_a_site_admin_without_all_content_access_gets_a_row(self):
        # is_site_admin alone grants no board access (get_board_role), so a row
        # changes something; invite redemption adds one for them too.
        self._member("sa1441", VIEWER, is_site_admin=True)
        new, summary = self._imported(
            _payload([{"username": "sa1441", "role": "viewer"}]), {"import_members": True},
        )
        self.assertEqual(self._roles(new), {"imp1441": ADMIN, "sa1441": VIEWER})
        self.assertEqual(summary["members"]["added"], 1)

    def test_off_creates_no_notification_either(self):
        for options in (None, {"import_members": False}):
            with self.subTest(options=options):
                new, _ = self._imported(_payload(self.MEMBERS), options)
                self.assertFalse(Notification.objects.filter(board=new).exists())

    MEMBERS = [{"username": "Ana1441", "role": "collaborator"}]

    def test_members_count_toward_the_distinct_username_cap(self):
        members = [{"username": f"m{i}x1441", "role": "viewer"} for i in range(600)]
        cards = [{"title": f"c{i}", "column": "To Do", "swimlane": "General", "assignee": f"a{i}x1441"}
                 for i in range(500)]
        data = _payload(members)
        data["cards"] = cards
        on = self._import(data, {"import_members": True})
        self.assertEqual(on.status_code, 400)
        self.assertEqual(on.json()["code"], "limit_exceeded")
        # Not resolved when the option is off, so they do not count.
        off = self._import(data)
        self.assertEqual(off.status_code, 201, off.content[:300])

    def test_a_mixed_case_member_counts_once_toward_the_username_cap(self):
        # The same two people as assignee, history actor and member, spelled
        # differently, under a cap of exactly two (#3111).
        card = {"title": "c", "column": "To Do", "swimlane": "General", "assignee": "Ana1441",
                "activities": [{"event_type": "created", "actor": "BO1441",
                                "created_at": "2026-01-01T00:00:00Z"}]}
        data = _payload([{"username": "ana1441", "role": "viewer"}, {"username": "Bo1441", "role": "viewer"}])
        data["cards"] = [card]
        data["deleted_card_history"] = [{
            "card_title": "gone",
            "activities": [{"event_type": "created", "actor": "aNa1441",
                            "created_at": "2026-01-01T00:00:00Z"}],
        }]
        with patch.object(import_export, "_IMPORT_MAX_USERNAMES", 2):
            board, _summary = self._imported(data, {"import_members": True})
        self.assertEqual(
            self._roles(board), {"imp1441": ADMIN, "Ana1441": VIEWER, "bo1441": VIEWER},
        )

    def test_json_import_with_members_emits_one_board_created_and_no_member_added(self):
        sent = []

        async def _send(group, message):
            sent.append(message)

        layer = type("L", (), {"group_send": staticmethod(_send)})()
        members = [{"username": "Ana1441", "role": "member"}]
        with patch("boards.broadcast.get_channel_layer", return_value=layer), \
                patch("groups.broadcast.get_channel_layer", return_value=layer):
            self._imported(_payload(members), {"import_members": True})
        events = [m["payload"]["event"] for m in sent if "payload" in m]
        self.assertEqual(events.count("board.created"), 1)
        self.assertNotIn("member.added", events)

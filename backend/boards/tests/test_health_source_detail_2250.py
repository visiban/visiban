"""An inheriting board shows its source group's setter and note to authorized readers (#2250).

Owner decision (2026-12-11): a viewer sees ``health_status_source.changed_by``
and ``.note`` only if ``user_has_group_access(viewer, source_group)``: a member
of the source group or of a group above it, or ``can_access_all_content``. A
group owner who is not a member, a board-only member and a member of a
descendant group get nulls. The detail ships only on single-board payloads
(GET board, ``/full/``, the actor's own write response); lists, ``board.updated``
broadcasts and the change feed, MCP and exports never carry it. Both keys are
always present, null when withheld.

No-leak matrix (a)..(j), absent-input guards, and query counts.
"""
import json
from unittest import mock

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient, APIRequestFactory

from accounts.models import User
from boards.models import Board, BoardEvent, BoardMembership
from boards.serializers import BoardSerializer
from boards.tests.test_swimlane_health_status import _capture_frames
from groups.health_history import record_health_change
from groups.models import Group, GroupHealthChange, GroupMembership
from groups.serializers import HEALTH_SOURCE_DETAIL, health_source_detail

Role = BoardMembership.Role
# Leak sentinels: letters and a decimal point, never pure digits (#2866).
NOTE = "vendor-slip-7319.58"
SETTER_NAME = "Setter Qx-41.7"
SOURCE_KEYS = {"id", "name", "changed_at", "changed_by", "note"}


def _client(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


class _Fixture(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="sd_owner", password="pw")
        self.setter = User.objects.create_user(username="sd_setter", password="pw", display_name=SETTER_NAME)
        self.parent = Group.objects.create(name="Org", owner=self.owner)
        self.eng = Group.objects.create(name="Eng", owner=self.owner, parent=self.parent)
        self.sub = Group.objects.create(name="Eng-Sub", owner=self.owner, parent=self.eng)
        GroupMembership.objects.create(group=self.eng, user=self.setter, role=GroupMembership.Role.ADMIN)
        record_health_change(
            self.eng, change_model=GroupHealthChange, from_status=None, to_status="at_risk",
            user=self.setter, note=NOTE,
        )
        # The setter has since left the group, so their name is on no roster
        # of the board: any appearance of it is the source detail leaking.
        GroupMembership.objects.filter(group=self.eng, user=self.setter).delete()
        self.board = Board.objects.create(name="Inheriting", owner=self.owner, group=self.eng)
        BoardMembership.objects.create(board=self.board, user=self.owner, role=Role.ADMIN)
        self.url = f"/api/v1/boards/{self.board.pk}/"

    def _user(self, name, **kwargs):
        return User.objects.create_user(username=name, password="pw", **kwargs)

    def _group_member(self, group, name):
        user = self._user(name)
        GroupMembership.objects.create(group=group, user=user, role=GroupMembership.Role.MEMBER)
        return user

    def _board_member(self, user, role=Role.MEMBER):
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user


class SourceDetailMatrixTests(_Fixture):
    def _single_board_sources(self, user):
        """``health_status_source`` from GET board and ``/full/``, plus their raw text."""
        client = _client(user)
        r = client.get(self.url)
        self.assertEqual(r.status_code, 200, r.content)
        full = client.get(f"{self.url}full/")
        self.assertEqual(full.status_code, 200, full.content)
        return [r.json()["health_status_source"], full.json()["health_status_source"]], r.content + full.content

    def _assert_sees(self, user):
        sources, _ = self._single_board_sources(user)
        for source in sources:
            self.assertEqual(set(source), SOURCE_KEYS)
            self.assertEqual(source["id"], self.eng.pk)
            self.assertEqual(source["note"], NOTE)
            self.assertEqual(source["changed_by"]["id"], self.setter.pk)

    def _assert_withheld(self, user):
        sources, raw = self._single_board_sources(user)
        for source in sources:
            self.assertEqual(set(source), SOURCE_KEYS)  # (i) same shape, no marker
            self.assertIsNone(source["changed_by"])
            self.assertIsNone(source["note"])
            self.assertEqual(source["id"], self.eng.pk)
        # (h) the sentinels never appear in the raw text, lists included.
        listed = _client(user).get("/api/v1/boards/").content
        for text in (raw, listed):
            self.assertNotIn(NOTE, text.decode())
            self.assertNotIn(SETTER_NAME, text.decode())

    def test_a_member_of_the_source_group_sees(self):
        self._assert_sees(self._group_member(self.eng, "sd_a"))

    def test_b_member_of_an_ancestor_sees(self):
        self._assert_sees(self._group_member(self.parent, "sd_b"))

    def test_c_all_content_account_sees(self):
        user = self._user("sd_c", can_access_all_content=True)
        self._assert_sees(user)

    def test_d_board_only_member_is_withheld(self):
        self._assert_withheld(self._board_member(self._user("sd_d")))

    def test_d_board_admin_only_is_withheld(self):
        self._assert_withheld(self._board_member(self._user("sd_d2"), Role.ADMIN))

    def test_e_member_of_a_descendant_group_is_withheld(self):
        user = self._group_member(self.sub, "sd_e")
        self._assert_withheld(self._board_member(user))

    def test_f_group_owner_without_membership_is_withheld(self):
        other_owner = self._user("sd_f")
        Group.objects.filter(pk=self.eng.pk).update(owner=other_owner)
        self._assert_withheld(self._board_member(other_owner))

    def test_g_outsider_gets_404(self):
        self.assertEqual(_client(self._user("sd_g")).get(self.url).status_code, 404)

    def test_j_the_nearest_status_setting_group_is_the_one_checked(self):
        """A nearer group that sets a status shadows the farther one's note."""
        record_health_change(
            self.sub, change_model=GroupHealthChange, from_status=None, to_status="off_track",
            user=self.owner, note="sub-note-12.5x",
        )
        Board.objects.filter(pk=self.board.pk).update(group=self.sub)
        # Member of Eng: full access to Eng-Sub (an ancestor's member) -> sees Eng-Sub's note.
        sources, raw = self._single_board_sources(self._group_member(self.eng, "sd_j"))
        for source in sources:
            self.assertEqual((source["id"], source["note"]), (self.sub.pk, "sub-note-12.5x"))
        self.assertNotIn(NOTE, raw.decode())
        # Member of Eng-Sub only: also authorized on the nearest source.
        sources, raw = self._single_board_sources(self._group_member(self.sub, "sd_j2"))
        self.assertEqual(sources[0]["note"], "sub-note-12.5x")
        self.assertNotIn(NOTE, raw.decode())

    def test_lists_always_withhold_even_for_authorized_readers(self):
        user = self._group_member(self.eng, "sd_list")
        for url in ("/api/v1/boards/", f"/api/v1/groups/{self.eng.pk}/boards/"):
            r = _client(user).get(url)
            self.assertEqual(r.status_code, 200, url)
            self.assertNotIn(NOTE, r.content.decode(), url)
            body = r.json()
            rows = body["results"] if isinstance(body, dict) else body
            row = next(b for b in rows if b["id"] == self.board.pk)
            self.assertEqual(set(row["health_status_source"]), SOURCE_KEYS)
            self.assertIsNone(row["health_status_source"]["note"])


class SourceDetailBroadcastTests(_Fixture):
    """The board.updated payload and its change-feed row never carry the detail."""

    def test_authorized_admin_write_gets_detail_but_broadcast_and_feed_do_not(self):
        admin = self._group_member(self.eng, "sd_bc_admin")
        self._board_member(admin, Role.ADMIN)
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            r = _client(admin).patch(self.url, {"description": "x"}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["health_status_source"]["note"], NOTE)
        updates = [f for f in frames if f["event"] == "board.updated"]
        self.assertTrue(updates)
        for frame in updates:
            self.assertNotIn(NOTE, json.dumps(frame))
            self.assertIsNone(frame["data"]["health_status_source"]["note"])
        for event in BoardEvent.objects.filter(board_id=self.board.pk):
            self.assertNotIn(NOTE, json.dumps(event.data, default=str))

    def test_health_status_action_response_has_detail_and_broadcast_does_not(self):
        admin = self._group_member(self.eng, "sd_hs_admin")
        self._board_member(admin, Role.ADMIN)
        # Clearing the board's own (unset) status is a 400, so set and clear.
        _client(admin).post(f"{self.url}health-status/", {"status": "on_track"}, format="json")
        with _capture_frames() as frames, self.captureOnCommitCallbacks(execute=True):
            r = _client(admin).post(f"{self.url}health-status/", {"status": None}, format="json")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["health_status_source"]["note"], NOTE)
        for frame in frames:
            self.assertNotIn(NOTE, json.dumps(frame))
        # A board-only reader replaying the feed sees nothing either.
        reader = self._board_member(self._user("sd_hs_reader"), Role.VIEWER)
        replay = _client(reader).get(f"{self.url}events/?after=0")
        self.assertEqual(replay.status_code, 200, replay.content)
        self.assertIn("board.updated", replay.content.decode())
        self.assertNotIn(NOTE, replay.content.decode())

    def test_mcp_payload_always_withholds_the_detail(self):
        from mcp_server.tools import _board_health_payload

        payload = _board_health_payload(Board.objects.get(pk=self.board.pk))
        self.assertEqual(set(payload["health_status_source"]), SOURCE_KEYS)
        self.assertIsNone(payload["health_status_source"]["note"])
        self.assertIsNone(payload["health_status_source"]["changed_by"])
        self.assertNotIn(NOTE, json.dumps(payload, default=str))

    def test_export_carries_no_source_detail(self):
        r = _client(self.owner).get(f"{self.url}export/?format=json")
        self.assertEqual(r.status_code, 200)
        raw = b"".join(r.streaming_content) if getattr(r, "streaming", False) else r.content
        self.assertNotIn(NOTE, raw.decode())


class SourceDetailAbsentInputTests(_Fixture):
    """#1075: every absent input withholds."""

    def _request(self, user):
        from rest_framework.request import Request

        request = Request(APIRequestFactory().get("/"))
        request.user = user
        return request

    def test_serializer_without_the_marker_withholds_even_for_an_authorized_request(self):
        member = self._group_member(self.eng, "sd_ai_m")
        data = BoardSerializer(Board.objects.get(pk=self.board.pk), context={"request": self._request(member)}).data
        self.assertIsNone(data["health_status_source"]["note"])

    def test_marker_without_request_or_with_empty_context_withholds(self):
        board = Board.objects.get(pk=self.board.pk)
        for context in ({HEALTH_SOURCE_DETAIL: True}, {}, {HEALTH_SOURCE_DETAIL: "yes"}):
            source = BoardSerializer(board, context=context).data["health_status_source"]
            self.assertEqual(set(source), SOURCE_KEYS)
            self.assertIsNone(source["note"], context)
            self.assertIsNone(source["changed_by"], context)

    def test_marker_with_anonymous_user_withholds(self):
        from django.contrib.auth.models import AnonymousUser

        board = Board.objects.get(pk=self.board.pk)
        context = {HEALTH_SOURCE_DETAIL: True, "request": self._request(AnonymousUser())}
        self.assertIsNone(BoardSerializer(board, context=context).data["health_status_source"]["note"])

    def test_marker_with_authorized_request_shows(self):
        member = self._group_member(self.eng, "sd_ai_ok")
        board = Board.objects.get(pk=self.board.pk)
        context = {HEALTH_SOURCE_DETAIL: True, "request": self._request(member)}
        self.assertEqual(BoardSerializer(board, context=context).data["health_status_source"]["note"], NOTE)

    def test_helper_withholds_on_missing_source_user_or_group(self):
        member = self._group_member(self.eng, "sd_ai_h")
        withheld = {"changed_by": None, "note": None}
        self.assertEqual(health_source_detail(member, None), withheld)
        self.assertEqual(health_source_detail(None, {"id": self.eng.pk}), withheld)
        self.assertEqual(health_source_detail(member, {"id": 987654321}), withheld)
        self.assertEqual(health_source_detail(member, {"id": self.eng.pk})["note"], NOTE)

    def test_public_share_serializer_has_no_source(self):
        from boards.serializers import PublicBoardSerializer

        self.assertNotIn("health_status_source", PublicBoardSerializer(self.board).data)


class ListsNeverResolveDetailTests(_Fixture):
    """The lists must not even call the resolver: a count comparison cannot fail."""

    def test_list_surfaces_never_call_health_source_detail(self):
        user = self._group_member(self.eng, "sd_nolookup")
        urls = (
            "/api/v1/boards/",
            f"/api/v1/groups/{self.eng.pk}/boards/",
            f"/api/v1/groups/{self.parent.pk}/descendant-boards/",
            "/api/v1/groups/",
        )
        with mock.patch("groups.serializers.health_source_detail", side_effect=AssertionError("resolved")):
            for url in urls:
                r = _client(user).get(url)
                self.assertEqual(r.status_code, 200, url)
                self.assertNotIn(NOTE, r.content.decode(), url)
                self.assertNotIn(SETTER_NAME, r.content.decode(), url)


class SourceDetailQueryCountTests(_Fixture):
    def test_list_counts_are_unchanged_by_the_detail_and_single_board_is_constant(self):
        member = self._group_member(self.eng, "sd_q")
        client = _client(member)
        client.get("/api/v1/boards/")  # warm per-process caches
        with CaptureQueriesContext(connection) as with_note:
            client.get("/api/v1/boards/")
        GroupHealthChange.objects.all().delete()
        Group.objects.filter(pk=self.eng.pk).update(health_status_note=None, health_status_changed_by=None)
        with CaptureQueriesContext(connection) as without_note:
            client.get("/api/v1/boards/")
        self.assertEqual(len(with_note.captured_queries), len(without_note.captured_queries))
        # GET board: at most two extra queries (source group + membership) when inheriting (#2250).
        with CaptureQueriesContext(connection) as inheriting:
            client.get(self.url)
        Board.objects.filter(pk=self.board.pk).update(health_status="on_track")
        with CaptureQueriesContext(connection) as own:
            client.get(self.url)
        self.assertLessEqual(len(inheriting.captured_queries) - len(own.captured_queries), 2)

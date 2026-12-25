"""The parent/child links an export leaves out, said before the download (#3512, ADR 0020)."""

import json
from unittest import mock

from django.contrib.auth.models import AnonymousUser
import redis
from django.core.cache import cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from boards.models import BoardExportLog, BoardMembership, CardParentLink
from boards.services.card_links import links_left_out_for_viewer
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.tests.test_group_bundle_2972 import _client, _Group
from boards.views.import_export import BoardExportFilesThrottle, BoardExportThrottle
from groups.models import Group, GroupMembership

# Planted on a board the viewer can't open. Letters, so no id or timestamp can match them (#2866).
HIDDEN_BOARD = "Hidden acquisition board"
HIDDEN_CARD = "Hidden acquisition card"
# Every volatile value of an exported file.
VOLATILE = ("exported_at", "export_date")


class _Exports(_Group):
    """The #2972 group (every link inside it), plus boards outside it to link to."""

    def _outside(self, name, *, group=None, owner=None, card="Outside card", **extra):
        """A board with one column, lane and card: what a link outside the file needs."""
        board = _make_board(owner or self.owner, name=name, group=group, cards_can_have_children=True, **extra)
        return _make_card(_make_column(board, "Doing"), _make_swimlane(board), card)

    def _child_here(self, parent, title="Linked child", **extra):
        """A card on the group's child board under ``parent``."""
        position = self.todo.cards.count() + 20
        link = extra.pop("link", {})
        card = _make_card(self.todo, self.child_lane, title, position=position, **extra)
        return CardParentLink.objects.create(parent=parent, child=card, **link)

    def _estimate(self, user=None):
        res = _client(user or self.owner).get(self._url() + "?estimate=true")
        self.assertEqual(res.status_code, 200, res.content)
        return res

    def _count(self, user=None):
        return self._estimate(user).json()["links_left_out"]

    def _board_estimate(self, board, user=None):
        res = _client(user or self.owner).get(f"/api/v1/boards/{board.pk}/export/?format=zip&estimate=true")
        self.assertEqual(res.status_code, 200, res.content)
        return res

    def _notice(self, board, user=None):
        body = self._board_estimate(board, user).json()
        return body["links_left_out"], body["can_export_group"]

    def _member(self, name="links_member"):
        user = _make_user(name)
        GroupMembership.objects.create(group=self.group, user=user, role=GroupMembership.Role.MEMBER)
        return user


class GroupEstimateCountTests(_Exports):
    def test_a_group_that_loses_no_link_counts_zero(self):
        self.assertEqual(self._count(), 0)

    def test_counts_a_board_in_another_group_a_subgroup_and_no_group(self):
        other = Group.objects.create(name="Other group", owner=self.owner)
        sub = Group.objects.create(name="Subgroup", owner=self.owner, parent=self.group)
        for i, (name, group) in enumerate((("Elsewhere", other), ("Below", sub), ("Alone", None)), start=1):
            with self.subTest(name):
                self._child_here(self._outside(name, group=group), title=f"Child {i}")
                self.assertEqual(self._count(), i)

    def test_counts_a_board_left_out_by_its_export_restriction(self):
        user = self._member()
        self.assertEqual(self._count(user), 0)
        self.parent_board.export_min_role = "admin"
        self.parent_board.save()
        # The five links of the fixture, archived and planned ones included.
        self.assertEqual(self._count(user), 5)
        self.assertEqual(self._count(), 0)

    def test_counts_children_on_an_outside_board_too(self):
        outside = self._outside("Contractors")
        CardParentLink.objects.create(parent=self.parent, child=outside)
        self.assertEqual(self._count(), 1)

    def test_counts_archived_cards_and_planned_children_as_the_file_would_carry_them(self):
        parent = self._outside("Elsewhere")
        stage = _make_column(parent.board, "Build", order=1)
        self._child_here(parent, title="Archived", archived_at=timezone.now())
        self._child_here(parent, title="Planned", link={"needed_at_column": stage})
        self.assertEqual(self._count(), 2)

    def test_a_link_between_two_boards_that_are_both_left_out_is_not_counted(self):
        parent, child = self._outside("Elsewhere"), self._outside("Alone")
        CardParentLink.objects.create(parent=parent, child=child)
        self.assertEqual(self._count(), 0)

    def test_a_link_to_a_board_the_viewer_cannot_open_is_neither_counted_nor_named(self):
        # Decided for #3512: the count covers only links the viewer could otherwise have kept.
        stranger = _make_user("links_stranger")
        hidden = self._outside(HIDDEN_BOARD, owner=stranger, card=HIDDEN_CARD)
        self._child_here(hidden)
        res = self._estimate()
        body = res.json()
        self.assertEqual(body["links_left_out"], 0)
        self.assertIsInstance(body["links_left_out"], int)
        self.assertEqual(set(body), {"max_boards", "boards", "links_left_out"})
        self.assertEqual({b["id"] for b in body["boards"]}, {self.child_board.pk, self.parent_board.pk})
        for text in (HIDDEN_BOARD, HIDDEN_CARD):
            self.assertNotIn(text, res.content.decode())
        # A role on the board is all it takes for the link to count.
        BoardMembership.objects.create(board=hidden.board, user=self.owner, role=BoardMembership.Role.VIEWER)
        res = self._estimate()
        self.assertEqual(res.json()["links_left_out"], 1)
        for text in (HIDDEN_BOARD, HIDDEN_CARD):
            self.assertNotIn(text, res.content.decode())

    def test_query_count_does_not_grow_with_links(self):
        parent = self._outside("Elsewhere")

        def queries():
            with CaptureQueriesContext(connection) as ctx:
                self._count()
            return len(ctx)

        first = queries()
        for i in range(10):
            self._child_here(parent, title=f"More {i}")
        self.assertEqual(queries(), first)

    def test_the_exported_file_has_no_trace_of_the_left_out_link(self):
        before = self._stripped(self._export())
        outside = self._outside("Elsewhere board")
        CardParentLink.objects.create(parent=outside, child=self.former)
        self.assertEqual(self._count(), 1)
        data = self._export()
        self.assertEqual(self._stripped(data), before)
        self.assertNotIn("links_left_out", json.dumps(data))
        self.assertNotIn("Elsewhere board", json.dumps(data))

    def _stripped(self, value):
        if isinstance(value, dict):
            return {k: self._stripped(v) for k, v in value.items() if k not in VOLATILE}
        if isinstance(value, list):
            return [self._stripped(v) for v in value]
        return value


class BoardEstimateNoticeTests(_Exports):
    def test_a_parent_board_and_a_board_of_children_both_count_their_links(self):
        self.assertEqual(self._notice(self.parent_board), (5, True))
        self.assertEqual(self._notice(self.child_board), (5, True))
        self.assertFalse(BoardExportLog.objects.exists())

    def test_a_board_without_links_counts_zero(self):
        plain = self._outside("Plain", group=self.group).board
        self.assertEqual(self._notice(plain), (0, True))

    def test_can_export_group_is_null_when_the_board_is_in_no_group(self):
        outside = self._outside("Alone")
        self._child_here(outside)
        self.assertEqual(self._notice(outside.board), (1, None))

    def test_can_export_group_is_false_for_a_viewer_the_group_export_would_refuse(self):
        guest = _make_user("links_guest")
        for board in (self.child_board, self.parent_board):
            BoardMembership.objects.create(board=board, user=guest, role=BoardMembership.Role.VIEWER)
        self.assertEqual(self._notice(self.child_board, guest), (5, False))
        self.assertIn(_client(guest).get(self._url()).status_code, (403, 404))

    def test_a_linked_board_the_viewer_cannot_open_is_neither_counted_nor_named(self):
        self.parent_board.name = HIDDEN_BOARD
        self.parent_board.save()
        guest = _make_user("links_guest")
        BoardMembership.objects.create(board=self.child_board, user=guest, role=BoardMembership.Role.VIEWER)
        res = self._board_estimate(self.child_board, guest)
        body = res.json()
        self.assertEqual(body["links_left_out"], 0)
        self.assertEqual(
            set(body), {"file_count", "file_bytes", "max_bytes", "links_left_out", "can_export_group"},
        )
        self.assertNotIn(HIDDEN_BOARD, res.content.decode())
        self.assertNotIn(self.parent.title, res.content.decode())

    def test_the_file_carries_neither_field(self):
        for fmt in ("json", "csv"):
            with self.subTest(fmt):
                res = self.client.get(f"/api/v1/boards/{self.child_board.pk}/export/?format={fmt}")
                self.assertEqual(res.status_code, 200)
                raw = b"".join(res.streaming_content) if res.streaming else res.content
                for text in (b"links_left_out", b"can_export_group", b"Initiatives"):
                    self.assertNotIn(text, raw)


class BoardEstimateGateTests(_Exports):
    """The estimate sits behind the export's gates, and says nothing to a caller they refuse."""

    FIELDS = ("links_left_out", "can_export_group")

    def _url_zip(self, board):
        return f"/api/v1/boards/{board.pk}/export/?format=zip&estimate=true"

    def _assert_bare(self, res, status):
        self.assertIn(res.status_code, status, res.content)
        for field in self.FIELDS:
            self.assertNotIn(field, res.content.decode())

    def test_a_non_member_gets_404_without_the_fields(self):
        self._assert_bare(_client(_make_user("links_stranger")).get(self._url_zip(self.child_board)), (404,))

    def test_an_anonymous_caller_is_refused_without_the_fields(self):
        from rest_framework.test import APIClient

        self._assert_bare(APIClient().get(self._url_zip(self.child_board)), (401, 403))

    def test_a_viewer_below_export_min_role_gets_403_without_the_fields(self):
        self.child_board.export_min_role = "admin"
        self.child_board.save()
        guest = _make_user("links_viewer")
        BoardMembership.objects.create(board=self.child_board, user=guest, role=BoardMembership.Role.VIEWER)
        self._assert_bare(_client(guest).get(self._url_zip(self.child_board)), (403,))

    def test_can_export_group_is_true_for_a_site_admin_outside_the_group(self):
        admin = _make_user("links_admin", is_staff=True, is_superuser=True)
        self.assertFalse(GroupMembership.objects.filter(user=admin).exists())
        self.assertEqual(self._notice(self.child_board, admin)[1], True)

    def test_can_export_group_is_true_for_access_inherited_from_an_ancestor_group(self):
        top = Group.objects.create(name="Top", owner=self.owner)
        middle = Group.objects.create(name="Middle", owner=self.owner, parent=top)
        self.group.parent = middle
        self.group.save()
        member = _make_user("links_inheritor")
        GroupMembership.objects.create(group=top, user=member, role=GroupMembership.Role.MEMBER)
        BoardMembership.objects.create(board=self.child_board, user=member, role=BoardMembership.Role.VIEWER)
        self.assertEqual(self._notice(self.child_board, member)[1], True)


class BoardEstimateQueryTests(_Exports):
    def _queries(self, board, user):
        with CaptureQueriesContext(connection) as ctx:
            self._board_estimate(board, user)
        return len(ctx)

    def test_query_count_does_not_grow_with_links(self):
        parent = self._outside("Elsewhere")
        first = self._queries(self.child_board, self.owner)
        for i in range(10):
            self._child_here(parent, title=f"More {i}")
        self.assertEqual(self._queries(self.child_board, self.owner), first)

    def test_query_count_does_not_grow_with_group_nesting_depth(self):
        # A caller who is not in the group walks every ancestor to find that out.
        guest = _make_user("links_nested_guest")
        boards = []
        parent = None
        for depth in range(1, 4):
            parent = Group.objects.create(name=f"Level {depth}", owner=self.owner, parent=parent)
            board = _make_board(self.owner, name=f"Nested {depth}", group=parent)
            BoardMembership.objects.create(board=board, user=guest, role=BoardMembership.Role.VIEWER)
            boards.append(board)
        counts = [self._queries(board, guest) for board in boards]
        self.assertEqual(counts[0], counts[1], counts)
        self.assertEqual(counts[0], counts[2], counts)


class BoardEstimateThrottleTests(_Exports):
    """The estimate runs link counts, so it is held to the ``user`` scope and spends no export budget."""

    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.child_board.pk}/export/"
        rates = {
            **BoardExportThrottle.THROTTLE_RATES, "user": "2/hour", "board_export": "1/hour",
            "board_export_files": "1/hour",
        }
        patch = mock.patch.object(BoardExportThrottle, "THROTTLE_RATES", rates)
        patch_files = mock.patch.object(BoardExportFilesThrottle, "THROTTLE_RATES", rates)
        patch.start()
        patch_files.start()
        self.addCleanup(patch.stop)
        self.addCleanup(patch_files.stop)
        cache.clear()

    def _get(self, query):
        return self.client.get(f"{self.url}?{query}").status_code

    def test_the_estimate_is_limited_under_the_user_scope(self):
        statuses = [self._get("format=zip&estimate=true") for _ in range(3)]
        self.assertEqual(statuses, [200, 200, 429])

    def test_the_estimate_spends_no_export_budget(self):
        for _ in range(2):
            self.assertEqual(self._get("format=zip&estimate=true"), 200)
        # One real export of each kind is still available.
        self.assertEqual(self._get("format=zip"), 200)
        self.assertEqual(self._get("format=json"), 429)

    def test_a_real_export_still_counts(self):
        self.assertEqual(self._get("format=json"), 200)
        self.assertEqual(self._get("format=json"), 429)
        self.assertEqual(self._get("format=zip&estimate=true"), 200)

    def test_the_estimate_survives_a_cache_outage_and_a_real_export_does_not(self):
        down = redis.exceptions.ConnectionError("down")
        with mock.patch("rest_framework.throttling.SimpleRateThrottle.allow_request", side_effect=down):
            with self.assertLogs("visiban.cache_outage", level="WARNING"):
                self.assertEqual(self._get("format=zip&estimate=true"), 200)
            with self.assertRaises(redis.exceptions.ConnectionError):
                self._get("format=json")


class AbsentInputTests(_Exports):
    """#1075: no viewer, or no exported board, counts nothing and asks nothing."""

    def test_counts_nothing_without_a_viewer_or_a_board(self):
        ids = [self.child_board.pk]
        self.assertEqual(links_left_out_for_viewer(ids, self.owner), 5)
        with self.assertNumQueries(0):
            self.assertEqual(links_left_out_for_viewer(ids, None), 0)
            self.assertEqual(links_left_out_for_viewer(ids, AnonymousUser()), 0)
            self.assertEqual(links_left_out_for_viewer([], self.owner), 0)

    def test_a_site_admin_counts_every_board(self):
        admin = _make_user("links_admin", is_staff=True, is_superuser=True)
        self.assertTrue(admin.can_access_all_content)
        self.assertEqual(links_left_out_for_viewer([self.child_board.pk], admin), 5)

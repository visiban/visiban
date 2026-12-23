"""Tests for BoardViewSet actions: full, summary, analytics, members, destroy, validation."""
from unittest.mock import patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

import datetime

from django.utils import timezone

from accounts.models import User
from groups.models import Group, GroupMembership
from boards.models import Board, BoardMembership, Card, CardMovement, Column, Notification, Swimlane


PATCH_BROADCAST = "boards.broadcast.broadcast_board_event"


def _make_board(owner, name="Board"):
    board = Board.objects.create(name=name, owner=owner)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    col = Column.objects.create(board=board, name="Backlog", position=0, allow_card_creation=True)
    swim = Swimlane.objects.create(board=board, name="General", position=0)
    return board, col, swim


class BoardDestroyTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.other = User.objects.create_user(username="other", password="pass")
        self.board, _, _ = _make_board(self.owner)
        self.client = APIClient()

    @patch(PATCH_BROADCAST)
    def test_owner_can_delete_board(self, _):
        self.client.force_authenticate(self.owner)
        r = self.client.delete(f"/api/v1/boards/{self.board.id}/")
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Board.objects.filter(pk=self.board.id).exists())

    def test_non_owner_cannot_delete_board(self):
        self.client.force_authenticate(self.other)
        r = self.client.delete(f"/api/v1/boards/{self.board.id}/")
        self.assertIn(r.status_code, [status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND])

    # --- Pins the rule in docs/features/rbac/roles.md (#648): only the owner or a
    # can_access_all_content user may delete; board/group admins and the bare
    # is_site_admin flag may not. ---

    def _delete_as(self, user, board=None):
        board = board or self.board
        self.client.force_authenticate(user)
        return self.client.delete(f"/api/v1/boards/{board.id}/")

    def test_non_owner_board_admin_gets_403_and_board_survives(self):
        admin = User.objects.create_user(username="badmin", password="pass")
        BoardMembership.objects.create(board=self.board, user=admin, role=BoardMembership.Role.ADMIN)
        r = self._delete_as(admin)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(Board.objects.filter(pk=self.board.id).exists())

    def test_group_admin_on_group_board_gets_403(self):
        group = Group.objects.create(name="G648", owner=self.owner)
        self.board.group = group
        self.board.save()
        gadmin = User.objects.create_user(username="gadmin", password="pass")
        GroupMembership.objects.create(group=group, user=gadmin, role=GroupMembership.Role.ADMIN)
        r = self._delete_as(gadmin)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(Board.objects.filter(pk=self.board.id).exists())

    def test_is_site_admin_flag_alone_with_board_admin_gets_403(self):
        sa = User.objects.create_user(username="flagonly", password="pass", is_site_admin=True)
        self.assertFalse(sa.can_access_all_content)
        BoardMembership.objects.create(board=self.board, user=sa, role=BoardMembership.Role.ADMIN)
        r = self._delete_as(sa)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(Board.objects.filter(pk=self.board.id).exists())

    @patch(PATCH_BROADCAST)
    def test_can_access_all_content_non_owner_can_delete(self, _):
        sa = User.objects.create_user(username="allcontent", password="pass", can_access_all_content=True)
        r = self._delete_as(sa)
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Board.objects.filter(pk=self.board.id).exists())


class BoardFullTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_full_returns_board_structure(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        data = r.json()
        self.assertIn("columns", data)
        self.assertIn("swimlanes", data)
        self.assertIn("cards", data)

    def test_full_non_member_blocked(self):
        stranger = User.objects.create_user(username="stranger", password="pass")
        self.client.force_authenticate(stranger)
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)


class BoardSummaryTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_summary_returns_swimlanes(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/summary/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        data = r.json()
        self.assertIn("swimlanes", data)
        self.assertEqual(len(data["swimlanes"]), 1)
        row = data["swimlanes"][0]
        self.assertIn("velocity_7d", row)
        self.assertIn("velocity_30d", row)
        self.assertIn("stage_distribution", row)

    def test_summary_counts_cards(self):
        Card.objects.create(
            board=self.board, column=self.col, swimlane=self.swim,
            title="T", created_by=self.user, position=0,
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/summary/")
        row = r.json()["swimlanes"][0]
        self.assertEqual(row["total_cards"], 1)
        self.assertEqual(row["stage_distribution"]["Backlog"], 1)


class BoardAnalyticsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="u", password="pass")
        self.board, self.col, self.swim = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_analytics_returns_expected_keys(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        data = r.json()
        self.assertIn("swimlanes", data)
        self.assertIn("columns", data)

    def test_analytics_custom_days_param(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=7")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_analytics_stalled_days_param_is_ignored(self):
        """stalled_days is no longer a query param — it comes from the board setting."""
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?stalled_days=3")
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_analytics_non_integer_days_returns_400(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=abc")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json(), {"detail": "Query param 'days' must be a positive integer.", "code": "invalid_query_param"})

    def test_analytics_zero_days_returns_400(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=0")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json(), {"detail": "Query param 'days' must be a positive integer.", "code": "invalid_query_param"})

    def test_analytics_negative_days_returns_400(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=-5")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json(), {"detail": "Query param 'days' must be a positive integer.", "code": "invalid_query_param"})

    def test_analytics_days_exceeds_cap_returns_400(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=366")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("365", r.json()["detail"])
        self.assertEqual(r.json()["code"], "invalid_query_param")

    def test_analytics_stalled_days_exceeds_cap_returns_400(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?stalled_days=91")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(r.json(), {"detail": "Query param 'stalled_days' must not exceed 90.", "code": "invalid_query_param"})

    def test_analytics_bad_stalled_days_returns_coded_400(self):
        # #1825: every bad query parameter answers {detail, code: invalid_query_param}.
        for value in ("abc", "0", "-1"):
            with self.subTest(stalled_days=value):
                r = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?stalled_days={value}")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(
                    r.json(),
                    {"detail": "Query param 'stalled_days' must be a positive integer.", "code": "invalid_query_param"},
                )

    def test_analytics_period_filter_affects_dwell_times(self):
        """Period window clamps dwell time so all periods show non-null heatmap data.

        A card that entered "Done" 60 days ago and is still there should:
        - Show ~5d dwell in "Backlog" for 90d (entered 65d ago, left 60d ago — within window)
        - Show null in "Backlog" for 7d (entire Backlog dwell was >7 days ago — skipped)
        - Show ~7d dwell in "Done" for 7d (clamped: entered 60d ago but window is 7d)
        - Show ~60d dwell in "Done" for 90d (full dwell since entry)
        """
        col2 = Column.objects.create(board=self.board, name="Done", position=1)
        card = Card.objects.create(
            board=self.board, column=col2, swimlane=self.swim,
            title="Old card", created_by=self.user, position=0,
        )
        # Creation movement 65 days ago (outside 7d and 30d windows, inside 90d)
        old_ts = timezone.now() - datetime.timedelta(days=65)
        mv = CardMovement.objects.create(
            card=card,
            from_column=None, to_column=self.col,
            from_column_name="", to_column_name=self.col.name,
            from_column_uid="", to_column_uid=self.col.uid,
            from_swimlane_name="", to_swimlane_name=self.swim.name,
            from_swimlane_uid="", to_swimlane_uid=self.swim.uid,
            moved_by=self.user,
        )
        CardMovement.objects.filter(pk=mv.pk).update(moved_at=old_ts)
        # Transition movement 60 days ago — card has been in "Done" ever since
        transition_ts = timezone.now() - datetime.timedelta(days=60)
        mv2 = CardMovement.objects.create(
            card=card,
            from_column=self.col, to_column=col2,
            from_column_name=self.col.name, to_column_name=col2.name,
            from_column_uid=self.col.uid, to_column_uid=col2.uid,
            from_swimlane=self.swim, to_swimlane=self.swim,
            from_swimlane_name=self.swim.name, to_swimlane_name=self.swim.name,
            from_swimlane_uid=self.swim.uid, to_swimlane_uid=self.swim.uid,
            moved_by=self.user,
        )
        CardMovement.objects.filter(pk=mv2.pk).update(moved_at=transition_ts)

        r7 = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=7").json()
        r90 = self.client.get(f"/api/v1/boards/{self.board.id}/analytics/?days=90").json()

        medians_7 = r7["board_medians"]
        medians_90 = r90["board_medians"]

        # Backlog dwell (65→60 days ago) is entirely outside the 7d window — null.
        self.assertIsNone(medians_7.get("Backlog"), "7d should exclude Backlog dwell that ended 60d ago")
        # Backlog dwell is inside the 90d window — non-null (~5 days).
        self.assertIsNotNone(medians_90.get("Backlog"), "90d should include the ~5d Backlog dwell")

        # Done dwell: card entered 60d ago and is still there.
        # 7d clamps entry to period_cutoff — dwell ≈ 7 days (non-null).
        self.assertIsNotNone(medians_7.get("Done"), "7d should show clamped dwell for card still in Done")
        # 90d uses full entry time — dwell ≈ 60 days.
        self.assertIsNotNone(medians_90.get("Done"), "90d should show full dwell for card still in Done")
        done_7 = medians_7["Done"]
        done_90 = medians_90["Done"]
        self.assertLess(done_7, done_90, "clamped 7d dwell should be less than unclamped 90d dwell")


class BoardMembersTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="admin", password="pass")
        self.board, _, _ = _make_board(self.admin)
        self.target = User.objects.create_user(username="target", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    @patch(PATCH_BROADCAST)
    def test_admin_can_add_member(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": self.target.id, "role": "member"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertTrue(
            BoardMembership.objects.filter(board=self.board, user=self.target).exists()
        )

    @patch(PATCH_BROADCAST)
    def test_add_member_response_keeps_is_moderator_for_admin_caller(self, _):
        """The members POST endpoint requires admin, so its response must
        always carry is_moderator regardless of the #1191 refactor that routed
        BoardMembershipSerializer through the shared moderator_field_visible()
        rule — this caller's role is always admin/site_admin."""
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": self.target.id, "role": "member", "is_moderator": True},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertIn("is_moderator", r.data)
        self.assertTrue(r.data["is_moderator"])

    @patch(PATCH_BROADCAST)
    def test_admin_can_remove_member(self, _):
        BoardMembership.objects.create(board=self.board, user=self.target, role=BoardMembership.Role.MEMBER)
        r = self.client.delete(f"/api/v1/boards/{self.board.id}/members/{self.target.id}/")
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(
            BoardMembership.objects.filter(board=self.board, user=self.target).exists()
        )

    def test_non_admin_cannot_add_member(self):
        viewer = User.objects.create_user(username="viewer", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        self.client.force_authenticate(viewer)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": self.target.id, "role": "member"},
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_serializer_self_row_exception_for_non_admin_context(self):
        """Direct unit check on the shared rule (#1191): given a non-admin
        role context, BoardMembershipSerializer still reveals is_moderator on
        the row belonging to the requesting user. The endpoint that actually
        uses this serializer never resolves a non-admin role (it requires
        admin to reach this serializer at all) — this pins the serializer's
        own correctness independent of that caller."""
        from rest_framework.test import APIRequestFactory
        from boards.serializers import BoardMembershipSerializer

        membership = BoardMembership.objects.create(
            board=self.board, user=self.target, role=BoardMembership.Role.MEMBER, is_moderator=True,
        )
        request = APIRequestFactory().get("/")
        request.user = self.target
        data = BoardMembershipSerializer(
            membership, context={"role": "member", "board": self.board, "request": request},
        ).data
        self.assertIn("is_moderator", data)
        self.assertTrue(data["is_moderator"])

    def test_serializer_still_strips_other_rows_for_non_admin_context(self):
        """The self-row exception above must not leak to a row about someone else."""
        from rest_framework.test import APIRequestFactory
        from boards.serializers import BoardMembershipSerializer

        membership = BoardMembership.objects.create(
            board=self.board, user=self.target, role=BoardMembership.Role.MEMBER, is_moderator=True,
        )
        other = User.objects.create_user(username="other_row", password="pass")
        request = APIRequestFactory().get("/")
        request.user = other
        data = BoardMembershipSerializer(
            membership, context={"role": "viewer", "board": self.board, "request": request},
        ).data
        self.assertNotIn("is_moderator", data)

    def test_cannot_modify_site_admin_membership(self):
        site_admin = User.objects.create_user(username="sa", password="pass", is_site_admin=True)
        # The refusal applies to an existing membership only (#1706).
        BoardMembership.objects.create(board=self.board, user=site_admin, role="member")
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": site_admin.id, "role": "viewer"},
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_site_admin_without_membership_is_added_like_any_user(self):
        site_admin = User.objects.create_user(username="sa2", password="pass", is_site_admin=True)
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": site_admin.id, "role": "viewer"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

    @patch(PATCH_BROADCAST)
    def test_board_invite_notification_created_on_add(self, _):
        r = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": self.target.id, "role": "member"},
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        notif = Notification.objects.filter(
            recipient=self.target,
            actor=self.admin,
            action_type=Notification.ActionType.BOARD_INVITE,
            board=self.board,
        )
        self.assertTrue(notif.exists())
        self.assertIn(self.board.name, notif.first().verb)

    @patch(PATCH_BROADCAST)
    def test_board_invite_notification_not_created_on_role_update(self, _):
        # Pre-existing membership — should not re-notify on role change.
        BoardMembership.objects.create(board=self.board, user=self.target, role=BoardMembership.Role.VIEWER)
        res = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": self.target.id, "role": "member"},
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertFalse(
            Notification.objects.filter(
                recipient=self.target,
                action_type=Notification.ActionType.BOARD_INVITE,
            ).exists()
        )

    @patch(PATCH_BROADCAST)
    def test_board_invite_notification_suppressed_when_opted_out(self, _):
        self.target.notif_board_invite = False
        self.target.save()
        res = self.client.post(
            f"/api/v1/boards/{self.board.id}/members/",
            {"user_id": self.target.id, "role": "member"},
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertFalse(
            Notification.objects.filter(
                recipient=self.target,
                action_type=Notification.ActionType.BOARD_INVITE,
            ).exists()
        )


class AllowedPrioritiesValidationTests(TestCase):
    """BoardSerializer.validate_allowed_priorities rejects invalid enum values."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner2", password="pass")
        self.board, _, _ = _make_board(self.owner, name="PriBoard")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    @patch(PATCH_BROADCAST)
    def test_valid_priorities_accepted(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low", "high"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertEqual(self.board.allowed_priorities, ["low", "high"])

    def test_invalid_priority_rejected(self):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low", "bogus"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Invalid priority value", str(r.data))

    @patch(PATCH_BROADCAST)
    def test_empty_list_accepted(self, _):
        # Empty list means "all priorities allowed" — always valid.
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": []},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_all_valid_priorities_accepted(self):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low", "medium", "high", "urgent"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_non_list_value_rejected_not_500(self):
        # backend-schema-fuzz: a bare JSON boolean crashed
        # `any(v not in valid for v in value)` with an unhandled 500
        # ('bool' object is not iterable) instead of a 400.
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": True},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("allowed_priorities must be a list", str(r.data))

    def test_falsy_non_list_values_rejected_and_not_stored(self):
        # backend-schema-fuzz: `false` slipped past an early `if not value`
        # return, was stored, and made GET /boards/ violate the array schema.
        for bad in (False, 0, "", {}):
            with self.subTest(value=bad):
                r = self.client.patch(
                    f"/api/v1/boards/{self.board.id}/",
                    {"allowed_priorities": bad},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn("allowed_priorities must be a list", str(r.data))
                self.board.refresh_from_db()
                self.assertIsInstance(self.board.allowed_priorities, list)

    @patch(PATCH_BROADCAST)
    def test_duplicates_deduplicated_preserving_order(self, _):
        # #1169: backward compatible — a request with duplicates validated
        # and was stored as-is before this change, so it must still 200; only
        # the stored list is de-duplicated (first occurrence kept).
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low", "high", "low", "urgent", "high"]},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.board.refresh_from_db()
        self.assertEqual(self.board.allowed_priorities, ["low", "high", "urgent"])

    def test_oversized_list_rejected_before_scan(self):
        # #1169 L1: a list far longer than any legitimate client would send
        # must be rejected cheaply, before the any(...) validity scan.
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low"] * 1000},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("at most", str(r.data))

    @patch(PATCH_BROADCAST)
    def test_list_at_cap_still_accepted(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low"] * 100},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.content)
        self.board.refresh_from_db()
        self.assertEqual(self.board.allowed_priorities, ["low"])

    @patch(PATCH_BROADCAST)
    def test_length_cap_boundary(self, _):
        # #1186: the exact off-by-one boundary of the shared cap — one entry
        # over must be rejected, exactly at the cap must be accepted. Mirrors
        # groups/tests/test_allowed_priorities_validation.py::
        # test_length_cap_boundary for the twin GroupSerializer check.
        from visiban.utils import MAX_ALLOWED_PRIORITIES_LENGTH

        over = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low"] * (MAX_ALLOWED_PRIORITIES_LENGTH + 1)},
            format="json",
        )
        self.assertEqual(over.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("at most", str(over.data))

        at_cap = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"allowed_priorities": ["low"] * MAX_ALLOWED_PRIORITIES_LENGTH},
            format="json",
        )
        self.assertEqual(at_cap.status_code, status.HTTP_200_OK, at_cap.content)

    def test_unhashable_nested_item_rejected_not_500_on_patch(self):
        # #1185: a nested list/dict item is unhashable, so `v not in valid`
        # crashed with an unhandled TypeError ('unhashable type: ...') instead
        # of a normal 400.
        for bad_item in (["low"], {"low": True}, 1, None):
            with self.subTest(item=bad_item):
                r = self.client.patch(
                    f"/api/v1/boards/{self.board.id}/",
                    {"allowed_priorities": ["low", bad_item]},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn("allowed_priorities", r.data)

    def test_unhashable_nested_item_rejected_not_500_on_post(self):
        for bad_item in (["low"], {"low": True}, 1, None):
            with self.subTest(item=bad_item):
                r = self.client.post(
                    "/api/v1/boards/",
                    {"name": "New Board", "allowed_priorities": ["low", bad_item]},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn("allowed_priorities", r.data)


class CardDensityValidationTests(TestCase):
    """#961: per-board card_density choice validation and round-trip."""

    def setUp(self):
        self.owner = User.objects.create_user(username="density_owner", password="pass")
        self.board, _, _ = _make_board(self.owner, name="DensityBoard")
        self.client = APIClient()
        self.client.force_authenticate(self.owner)

    def test_new_board_defaults_to_comfortable(self):
        # New boards land on the design intent regardless of what the
        # 0051 backfill did to existing rows. Confirms the model default
        # survives factory creation.
        self.assertEqual(self.board.card_density, "comfortable")

    @patch(PATCH_BROADCAST)
    def test_admin_can_set_standard(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"card_density": "standard"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertEqual(self.board.card_density, "standard")

    @patch(PATCH_BROADCAST)
    def test_admin_can_set_standard_via_compact_alias_returns_400(self, _):
        # The legacy ``compact`` value (proposed pre-ship in the design bundle)
        # is rejected post-rename. Documents the breaking change so anyone with
        # a half-typed integration sees it.
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"card_density": "compact"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("card_density", str(r.data))

    @patch(PATCH_BROADCAST)
    def test_admin_can_set_dense(self, _):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"card_density": "dense"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertEqual(self.board.card_density, "dense")

    def test_invalid_density_rejected(self):
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"card_density": "extra-spacious"},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("card_density", str(r.data))

    @patch(PATCH_BROADCAST)
    def test_empty_string_density_rejected(self, _):
        """An empty string is not a valid choice — must 400, not silently blank
        the field (#1054)."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"card_density": ""},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("card_density", str(r.data))
        self.board.refresh_from_db()
        self.assertEqual(self.board.card_density, "comfortable")

    def test_card_density_in_serializer_output(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("card_density", r.data)
        self.assertEqual(r.data["card_density"], "comfortable")

    def test_card_density_in_full_endpoint(self):
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("card_density", r.data)

    def test_non_admin_cannot_set_card_density(self):
        """Members and viewers must receive 403 when attempting to change card_density."""
        for role in (BoardMembership.Role.MEMBER, BoardMembership.Role.VIEWER):
            user = User.objects.create_user(username=f"density_{role}", password="pass")
            BoardMembership.objects.create(board=self.board, user=user, role=role)
            c = APIClient()
            c.force_authenticate(user)
            r = c.patch(
                f"/api/v1/boards/{self.board.id}/",
                {"card_density": "standard"},
                format="json",
            )
            self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN, f"role={role} should be blocked")
            self.board.refresh_from_db()
            self.assertEqual(self.board.card_density, "comfortable")

    @patch(PATCH_BROADCAST)
    def test_admin_can_round_trip_back_to_comfortable(self, _):
        """Setting card_density to 'dense' then patching back to 'comfortable' must persist."""
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/", {"card_density": "dense"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertEqual(self.board.card_density, "dense")

        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/", {"card_density": "comfortable"}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertEqual(self.board.card_density, "comfortable")


class ShowWipAtLimitTests(TestCase):
    """#973: board-level `show_wip_at_limit` setting — default, round-trip, and
    the admin-only write gate (BoardViewSet.perform_update guards every board
    field, but this setting gets its own coverage since a missing permission
    check on a new field is a security issue, not just a quality one)."""

    def setUp(self):
        self.owner = User.objects.create_user(username="wip_ind_owner", password="pass")
        self.member = User.objects.create_user(username="wip_ind_member", password="pass")
        self.board, _, _ = _make_board(self.owner, name="WipIndicatorBoard")
        BoardMembership.objects.create(
            board=self.board, user=self.member, role=BoardMembership.Role.MEMBER
        )
        self.client = APIClient()

    def test_new_board_defaults_to_false(self):
        self.assertFalse(self.board.show_wip_at_limit)

    @patch(PATCH_BROADCAST)
    def test_admin_can_enable(self, _):
        self.client.force_authenticate(self.owner)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"show_wip_at_limit": True},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertTrue(self.board.show_wip_at_limit)

    def test_non_admin_cannot_write_show_wip_at_limit(self):
        """A board member (non-admin) PATCHing show_wip_at_limit gets a 403 and
        the field is left unchanged — perform_update's admin gate covers the
        whole board, including newly added fields (#973)."""
        self.client.force_authenticate(self.member)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"show_wip_at_limit": True},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
        self.board.refresh_from_db()
        self.assertFalse(self.board.show_wip_at_limit)

    def test_show_wip_at_limit_in_serializer_output(self):
        self.client.force_authenticate(self.owner)
        r = self.client.get(f"/api/v1/boards/{self.board.id}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("show_wip_at_limit", r.data)
        self.assertFalse(r.data["show_wip_at_limit"])

    def test_show_wip_at_limit_in_full_endpoint(self):
        self.client.force_authenticate(self.owner)
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn("show_wip_at_limit", r.data)
        self.assertFalse(r.data["show_wip_at_limit"])


class ShowRowChipFieldNamesTests(TestCase):
    """#1418: board-level `show_row_chip_field_names` setting — default, admin
    round-trip, the admin-only write gate, presence in both board serializers,
    and the `board.updated` broadcast payload that lets open viewers re-render
    their swimlane row chips live."""

    def setUp(self):
        self.owner = User.objects.create_user(username="chip_names_owner", password="pass")
        self.member = User.objects.create_user(username="chip_names_member", password="pass")
        self.board, _, _ = _make_board(self.owner, name="ChipNamesBoard")
        BoardMembership.objects.create(
            board=self.board, user=self.member, role=BoardMembership.Role.MEMBER
        )
        self.client = APIClient()

    def test_new_board_defaults_to_true(self):
        self.assertTrue(self.board.show_row_chip_field_names)

    @patch(PATCH_BROADCAST)
    def test_admin_can_disable_and_reenable(self, _):
        self.client.force_authenticate(self.owner)
        url = f"/api/v1/boards/{self.board.id}/"
        r = self.client.patch(url, {"show_row_chip_field_names": False}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertFalse(r.data["show_row_chip_field_names"])
        self.board.refresh_from_db()
        self.assertFalse(self.board.show_row_chip_field_names)

        r = self.client.patch(url, {"show_row_chip_field_names": True}, format="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertTrue(self.board.show_row_chip_field_names)

    def test_non_admin_cannot_write_show_row_chip_field_names(self):
        """Every non-admin board role PATCHing the setting gets a 403 and the
        value is left unchanged — perform_update's admin gate covers it."""
        users = {BoardMembership.Role.MEMBER: self.member}
        for role in (BoardMembership.Role.COLLABORATOR, BoardMembership.Role.VIEWER):
            user = User.objects.create_user(username=f"chip_names_{role}", password="pass")
            BoardMembership.objects.create(board=self.board, user=user, role=role)
            users[role] = user
        for role, user in users.items():
            with self.subTest(role=role):
                c = APIClient()
                c.force_authenticate(user)
                r = c.patch(
                    f"/api/v1/boards/{self.board.id}/",
                    {"show_row_chip_field_names": False},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)
                self.board.refresh_from_db()
                self.assertTrue(self.board.show_row_chip_field_names)

    def test_non_member_gets_404_and_value_unchanged(self):
        """A user with no membership cannot see the board at all (404, not
        403, so its existence is not disclosed) and cannot change the value."""
        outsider = User.objects.create_user(username="chip_names_outsider", password="pass")
        self.client.force_authenticate(outsider)
        r = self.client.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"show_row_chip_field_names": False},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.board.refresh_from_db()
        self.assertTrue(self.board.show_row_chip_field_names)

    def test_in_serializer_output(self):
        self.client.force_authenticate(self.member)
        r = self.client.get(f"/api/v1/boards/{self.board.id}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIs(r.data["show_row_chip_field_names"], True)

    def test_in_full_endpoint(self):
        self.client.force_authenticate(self.member)
        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIs(r.data["show_row_chip_field_names"], True)

    def test_board_updated_broadcast_carries_field(self):
        """Open viewers merge the `board.updated` payload into their board
        state, so the new value must be in the broadcast snapshot."""
        self.client.force_authenticate(self.owner)
        with patch(PATCH_BROADCAST) as mock_broadcast:
            with self.captureOnCommitCallbacks(execute=True):
                r = self.client.patch(
                    f"/api/v1/boards/{self.board.id}/",
                    {"show_row_chip_field_names": False},
                    format="json",
                )
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        payloads = [c[0][2] for c in mock_broadcast.call_args_list if c[0][1] == "board.updated"]
        self.assertEqual(len(payloads), 1)
        self.assertIs(payloads[0]["show_row_chip_field_names"], False)

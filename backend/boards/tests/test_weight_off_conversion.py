"""Turning weight off on a board with weight limits (#2894, slice 5b of #2887).

``boards.services.weight_limits`` and ``POST /boards/{id}/weight-limits/``:
the three outcomes (switch to card counts, remove, restore after a switch),
the average behind ``ceil(weight_limit / average)``, swimlanes with their own
``limit_enforcement`` (which override the board flag for weight), the admin
gate, the audit rows, the broadcasts and the row-lock serialization.
"""

import json
import threading
from unittest import skipUnless
from unittest.mock import patch

from django.db import connection, connections
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import SiteSetting, User
from boards.models import Board, BoardMembership, BoardSettingChange, Card, Column, Swimlane
from boards.services import weight_limits as wl
from boards.tests.conftest import _make_board
from boards.tests.lock_wait import assert_blocked_on_lock


class _Fixture:
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(username="admin-2894", password="pass")
        self.member = User.objects.create_user(username="member-2894", password="pass")
        self.viewer = User.objects.create_user(username="viewer-2894", password="pass")
        self.outsider = User.objects.create_user(username="outsider-2894", password="pass")
        self.board = _make_board(self.admin, enforce_wip_limits=True, enforce_weight_limits=True)
        BoardMembership.objects.create(board=self.board, user=self.member, role=BoardMembership.Role.MEMBER)
        BoardMembership.objects.create(board=self.board, user=self.viewer, role=BoardMembership.Role.VIEWER)
        self.backlog = Column.objects.create(board=self.board, name="Backlog", position=0, allow_card_creation=True)
        self.ready = Column.objects.create(
            board=self.board, name="Ready", position=1, weight_limit=12, allow_card_creation=True,
        )
        self.doing = Column.objects.create(
            board=self.board, name="In progress", position=2, weight_limit=8, wip_limit=3,
        )
        self.done = Column.objects.create(board=self.board, name="Done", position=3, is_done=True)
        self.lane = Swimlane.objects.create(board=self.board, name="General", position=0)
        self.platform = Swimlane.objects.create(board=self.board, name="Platform", position=1, weight_limit=20)

    def _card(self, column, weight, *, lane=None, archived=False):
        return Card.objects.create(
            board=self.board, column=column, swimlane=lane or self.lane, title="c",
            created_by=self.admin, weight=weight, position=0,
            archived_at=timezone.now() if archived else None,
        )

    def _post(self, user, action):
        self.client.force_authenticate(user)
        return self.client.post(f"/api/v1/boards/{self.board.pk}/weight-limits/", {"action": action}, format="json")

    def _get(self, user):
        self.client.force_authenticate(user)
        return self.client.get(f"/api/v1/boards/{self.board.pk}/weight-limits/")

    def _by_name(self, items):
        return {i["name"]: i for i in items}


class ProposalTests(_Fixture, TestCase):
    """Which cards the average counts, and its fallbacks."""

    def test_average_is_the_rows_open_weighted_cards(self):
        self._card(self.ready, 2)
        self._card(self.ready, 4)
        self._card(self.ready, 0)  # weight 0 adds nothing to a weight sum: left out
        self._card(self.ready, 9, archived=True)  # archived never counts
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Ready"]
        self.assertEqual((p["average_weight"], p["average_source"]), (3.0, "own"))
        self.assertEqual(p["proposed_wip_limit"], 4)  # ceil(12 / 3)

    def test_ceil_is_exact_on_a_fractional_average(self):
        for w in (2, 2, 3):  # average 7/3
            self._card(self.ready, w)
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Ready"]
        self.assertEqual(p["average_weight"], 2.3)
        self.assertEqual(p["proposed_wip_limit"], 6)  # ceil(12 * 3 / 7) = ceil(5.14)

    def test_no_weighted_card_in_the_row_uses_the_board_average(self):
        self._card(self.backlog, 4)
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Ready"]
        self.assertEqual((p["average_weight"], p["average_source"], p["proposed_wip_limit"]), (4.0, "board", 3))

    def test_no_weighted_card_on_the_board_uses_one(self):
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Ready"]
        self.assertEqual((p["average_weight"], p["average_source"], p["proposed_wip_limit"]), (None, "none", 12))

    def test_proposal_is_at_least_one(self):
        self._card(self.ready, 50)
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Ready"]
        self.assertEqual(p["proposed_wip_limit"], 1)

    def test_lane_average_counts_its_counted_columns_only(self):
        # Default: every column not marked done.
        self._card(self.ready, 4, lane=self.platform)
        self._card(self.done, 40, lane=self.platform)
        self._card(self.ready, 30, lane=self.lane)  # another lane
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Platform"]
        self.assertEqual((p["average_weight"], p["proposed_wip_limit"]), (4.0, 5))
        # Explicit counted columns.
        self.platform.limit_column_ids = [self.done.pk]
        self.platform.save(update_fields=["limit_column_ids"])
        p = self._by_name([x.as_dict() for x in wl.proposals(self.board)])["Platform"]
        self.assertEqual((p["average_weight"], p["proposed_wip_limit"]), (40.0, 1))

    def test_a_board_without_weight_limits_has_no_proposals(self):
        Column.objects.filter(board=self.board).update(weight_limit=None)
        Swimlane.objects.filter(board=self.board).update(weight_limit=None)
        self.assertEqual(wl.proposals(self.board), [])


class SwitchToCardCountsTests(_Fixture, TestCase):
    def setUp(self):
        super().setUp()
        SiteSetting.get()  # warm cache: exact on_commit counts below
        for w in (2, 2):
            self._card(self.ready, w, lane=self.platform)

    def test_switch_sets_wip_only_where_empty_and_keeps_weight_limits(self):
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            res = self._post(self.admin, "card_counts")
        self.assertEqual(res.status_code, 200, res.data)
        self.board.refresh_from_db()
        self.ready.refresh_from_db()
        self.doing.refresh_from_db()
        self.platform.refresh_from_db()
        self.assertFalse(self.board.enforce_weight_limits)
        self.assertTrue(self.board.weight_limits_suspended)
        self.assertTrue(self.board.weight_limits_restore_enforcement)  # it was on
        self.assertFalse(self.board.card_sections["weight"])
        self.assertEqual((self.ready.weight_limit, self.ready.wip_limit), (12, 6))
        self.assertEqual((self.doing.weight_limit, self.doing.wip_limit), (8, 3))  # kept its WIP limit
        self.assertEqual((self.platform.weight_limit, self.platform.wip_limit), (20, 10))
        self.assertEqual(Card.objects.filter(board=self.board).values_list("weight", flat=True).distinct().get(), 2)
        items = self._by_name(res.data["limits"])
        self.assertTrue(items["In progress"]["keeps_wip_limit"])
        self.assertTrue(res.data["board"]["weight_limits_suspended"])
        # board.updated + column.updated (Ready) + swimlane.updated (Platform).
        self.assertEqual(len(callbacks), 3)

    def test_switch_is_audited(self):
        self._post(self.admin, "card_counts")
        rows = {r.setting: (r.old_value, r.new_value, r.actor_id) for r in BoardSettingChange.objects.filter(board=self.board)}
        self.assertEqual(rows["weight_limits"], ("weight", "card_counts", self.admin.pk))
        self.assertEqual(rows["enforce_weight_limits"][:2], ("true", "false"))
        self.assertEqual(rows["weight_limits_suspended"][:2], ("false", "true"))
        self.assertEqual(rows["card_sections.weight"][:2], ("true", "false"))
        self.assertEqual(rows[f"column:{self.ready.uid}:wip_limit"][:2], ("", "6"))
        self.assertEqual(rows[f"swimlane:{self.platform.uid}:wip_limit"][:2], ("", "10"))
        self.assertNotIn(f"column:{self.doing.uid}:wip_limit", rows)

    def test_get_state_before_and_after(self):
        res = self._get(self.admin)
        self.assertEqual(res.status_code, 200)
        self.assertEqual((res.data["active"], res.data["restorable"]), (True, False))
        self.assertEqual([i["name"] for i in res.data["limits"]], ["Ready", "In progress", "Platform"])
        self._post(self.admin, "card_counts")
        res = self._get(self.admin)
        self.assertEqual((res.data["active"], res.data["restorable"]), (False, True))


class LaneOwnEnforcementTests(_Fixture, TestCase):
    """A lane that chose block or hard enforces its weight limit whatever the
    board flag says; switching to card counts must still make it inactive,
    keep its WIP mode, and a restore must bring it back."""

    def _create(self, weight, lane):
        self.client.force_authenticate(self.member)
        return self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/",
            {"title": "new", "column": self.backlog.pk, "swimlane": lane.pk, "weight": weight}, format="json",
        )

    def _check(self, mode):
        self.platform.limit_enforcement = mode
        self.platform.save(update_fields=["limit_enforcement"])
        self._card(self.backlog, 18, lane=self.platform)
        self.assertEqual(self._create(5, self.platform).status_code, 409)  # 18 + 5 > 20
        self.assertEqual(self._post(self.admin, "card_counts").status_code, 200)
        self.platform.refresh_from_db()
        self.assertEqual((self.platform.limit_enforcement, self.platform.weight_limit), (mode, 20))
        self.assertEqual(self.platform.wip_limit, 2)  # ceil(20 / 18)
        # The weight limit no longer refuses, but the new card-count limit does.
        Swimlane.objects.filter(pk=self.platform.pk).update(wip_limit=5)
        self.assertEqual(self._create(5, self.platform).status_code, 201)
        # "Keep card counts": weight shown again, limits stay inactive.
        self.client.force_authenticate(self.admin)
        res = self.client.patch(f"/api/v1/boards/{self.board.pk}/", {"card_sections": {"weight": True}}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(self._create(5, self.platform).status_code, 201)
        self.assertEqual(self._get(self.admin).data["restorable"], True)
        # Restore: the lane's weight limit refuses again.
        self.assertEqual(self._post(self.admin, "restore").status_code, 200)
        self.assertEqual(self._create(5, self.platform).status_code, 409)

    def test_block_lane(self):
        self._check(Swimlane.LimitEnforcement.BLOCK)

    def test_hard_lane(self):
        self._check(Swimlane.LimitEnforcement.HARD)

    def test_hard_lane_keeps_hard_wip_after_the_switch(self):
        self.platform.limit_enforcement = Swimlane.LimitEnforcement.HARD
        self.platform.wip_limit = 1
        self.platform.save(update_fields=["limit_enforcement", "wip_limit"])
        self._card(self.backlog, 1, lane=self.platform)
        self._post(self.admin, "card_counts")
        self.client.force_authenticate(self.admin)
        res = self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/?force=true",
            {"title": "x", "column": self.backlog.pk, "swimlane": self.platform.pk}, format="json",
        )
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["code"], "swimlane_wip_hard_blocked")

    def test_inheriting_lane_follows_the_board_flag(self):
        self._card(self.backlog, 18, lane=self.platform)
        self.assertEqual(self._create(5, self.platform).status_code, 409)
        self._post(self.admin, "card_counts")
        Swimlane.objects.filter(pk=self.platform.pk).update(wip_limit=None)
        self.assertEqual(self._create(5, self.platform).status_code, 201)

    def test_turning_enforcement_on_ends_the_suspension(self):
        self.platform.limit_enforcement = Swimlane.LimitEnforcement.BLOCK
        self.platform.save(update_fields=["limit_enforcement"])
        self._post(self.admin, "card_counts")
        self.client.force_authenticate(self.admin)
        res = self.client.patch(f"/api/v1/boards/{self.board.pk}/", {"enforce_weight_limits": True}, format="json")
        self.board.refresh_from_db()
        self.assertFalse(self.board.weight_limits_suspended)
        # The limits it enforces again are shown again, in the same write.
        self.assertTrue(self.board.card_sections["weight"])
        self.assertTrue(res.data["card_sections"]["weight"])
        self.assertTrue(BoardSettingChange.objects.filter(
            board=self.board, setting="card_sections.weight", old_value="false", new_value="true",
        ).exists())
        # Turned off again by hand: plain "off", no stale suspension, no restore.
        self.client.patch(f"/api/v1/boards/{self.board.pk}/", {"enforce_weight_limits": False}, format="json")
        self.board.refresh_from_db()
        self.assertFalse(self.board.weight_limits_suspended)
        self.assertFalse(self._get(self.admin).data["restorable"])
        Swimlane.objects.filter(pk=self.platform.pk).update(wip_limit=None)
        self._card(self.backlog, 18, lane=self.platform)
        self.assertEqual(self._create(5, self.platform).status_code, 409)  # the lane's own block applies


class RemoveAndRestoreTests(_Fixture, TestCase):
    def test_remove_clears_every_weight_limit_and_keeps_weights(self):
        card = self._card(self.ready, 5)
        res = self._post(self.admin, "remove")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertFalse(Column.objects.filter(board=self.board, weight_limit__isnull=False).exists())
        self.assertFalse(Swimlane.objects.filter(board=self.board, weight_limit__isnull=False).exists())
        self.doing.refresh_from_db()
        self.assertEqual(self.doing.wip_limit, 3)
        card.refresh_from_db()
        self.assertEqual(card.weight, 5)
        self.board.refresh_from_db()
        self.assertFalse(self.board.card_sections["weight"])
        self.assertFalse(self.board.weight_limits_suspended)
        self.assertTrue(self.board.enforce_weight_limits)
        self.assertEqual(BoardSettingChange.objects.get(board=self.board, setting="weight_limits").new_value, "removed")
        self.assertTrue(BoardSettingChange.objects.filter(setting=f"column:{self.ready.uid}:weight_limit", old_value="12").exists())
        # Cannot be restored.
        self.assertEqual(self._post(self.admin, "restore").status_code, 409)

    def test_restore_brings_back_enforcement_and_keeps_card_counts(self):
        self._post(self.admin, "card_counts")
        res = self._post(self.admin, "restore")
        self.assertEqual(res.status_code, 200, res.data)
        self.board.refresh_from_db()
        self.ready.refresh_from_db()
        self.assertTrue(self.board.enforce_weight_limits)
        self.assertFalse(self.board.weight_limits_suspended)
        self.assertFalse(self.board.weight_limits_restore_enforcement)
        self.assertTrue(self.board.card_sections["weight"])
        self.assertEqual((self.ready.weight_limit, self.ready.wip_limit), (12, 12))
        self.assertEqual(
            BoardSettingChange.objects.filter(board=self.board, setting="weight_limits").first().new_value, "weight",
        )

    def test_a_board_configured_with_weight_enforcement_off_is_not_restorable(self):
        # Weight limits stored but never enforced, before or without this switch.
        Board.objects.filter(pk=self.board.pk).update(enforce_weight_limits=False)
        self.assertFalse(self._get(self.admin).data["restorable"])
        res = self._post(self.admin, "restore")
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["code"], "nothing_to_restore")

    def test_stale_marker_under_enforcement_switches_nothing_off(self):
        Board.objects.filter(pk=self.board.pk).update(weight_limits_suspended=True)
        self.platform.limit_enforcement = Swimlane.LimitEnforcement.BLOCK
        self.platform.save(update_fields=["limit_enforcement"])
        self.board.refresh_from_db()
        self.assertTrue(wl.has_active_weight_limit(self.board))
        self.assertFalse(self._get(self.admin).data["restorable"])


class EnforcementOffBeforeTheSwitchTests(_Fixture, TestCase):
    """A board with ``enforce_weight_limits`` already off: a column's stored
    weight limit is informational, and only a lane with its own
    ``limit_enforcement`` enforces one. The switch and the restore act on that
    lane alone, and the restore never turns the board flag on."""

    def setUp(self):
        super().setUp()
        Board.objects.filter(pk=self.board.pk).update(enforce_weight_limits=False)
        self.board.refresh_from_db()
        # Ready keeps weight_limit 12 (informational); In progress 8 (informational).
        self.ready.weight_limit = 3
        self.ready.save(update_fields=["weight_limit"])
        self.platform.weight_limit = 50
        self.platform.limit_enforcement = Swimlane.LimitEnforcement.BLOCK
        self.platform.save(update_fields=["weight_limit", "limit_enforcement"])

    def _create(self, weight):
        self.client.force_authenticate(self.admin)
        return self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/",
            {"title": "t", "column": self.ready.pk, "swimlane": self.platform.pk, "weight": weight}, format="json",
        )

    def test_switch_and_restore_leave_the_informational_column_limit_alone(self):
        self.assertEqual(self._create(5).status_code, 201)  # 5 > 3: the column limit is informational
        state = self._get(self.admin).data
        self.assertTrue(state["active"])
        self.assertEqual([i["name"] for i in state["limits"]], ["Platform"])
        res = self._post(self.admin, "card_counts")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual([i["name"] for i in res.data["limits"]], ["Platform"])
        self.ready.refresh_from_db()
        self.board.refresh_from_db()
        self.assertIsNone(self.ready.wip_limit)  # never enforced, never converted
        self.assertFalse(self.board.weight_limits_restore_enforcement)
        Swimlane.objects.filter(pk=self.platform.pk).update(wip_limit=None)
        state = self._get(self.admin).data
        self.assertTrue(state["restorable"])
        self.assertEqual([i["name"] for i in state["limits"]], ["Platform"])
        res = self._post(self.admin, "restore")
        self.assertEqual(res.status_code, 200, res.data)
        self.board.refresh_from_db()
        self.ready.refresh_from_db()
        self.assertFalse(self.board.enforce_weight_limits)  # off before the switch, off after the restore
        self.assertFalse(self.board.weight_limits_suspended)
        self.assertTrue(self.board.card_sections["weight"])
        self.assertIsNone(self.ready.wip_limit)
        # The column's limit stays informational...
        self.assertEqual(self._create(1).status_code, 201)
        # ...and the lane's own weight limit refuses again: 5 + 1 + 45 > 50.
        res = self._create(45)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["code"], "swimlane_weight_limit_exceeded")

    def test_remove_clears_only_the_enforced_limit(self):
        self.assertEqual(self._post(self.admin, "remove").status_code, 200)
        self.ready.refresh_from_db()
        self.platform.refresh_from_db()
        self.assertEqual((self.ready.weight_limit, self.platform.weight_limit), (3, None))

    def test_nothing_enforced_is_409_and_changes_nothing(self):
        self.platform.limit_enforcement = None  # inherits the board flag: off
        self.platform.save(update_fields=["limit_enforcement"])
        self.assertFalse(self._get(self.admin).data["active"])
        self.assertEqual(self._get(self.admin).data["limits"], [])
        for action in (wl.CARD_COUNTS, wl.REMOVE):
            res = self._post(self.admin, action)
            self.assertEqual(res.status_code, 409, action)
            self.assertEqual(res.data["code"], "no_enforced_weight_limit")
        self.board.refresh_from_db()
        self.ready.refresh_from_db()
        self.platform.refresh_from_db()
        self.assertFalse(self.board.weight_limits_suspended)
        self.assertFalse(self.board.weight_limits_restore_enforcement)
        self.assertTrue(self.board.card_sections["weight"])
        self.assertEqual((self.ready.weight_limit, self.ready.wip_limit), (3, None))
        self.assertEqual((self.platform.weight_limit, self.platform.wip_limit), (50, None))
        self.assertFalse(BoardSettingChange.objects.filter(board=self.board).exists())
        self.assertFalse(self._get(self.admin).data["restorable"])

    def test_a_second_switch_or_a_remove_while_switched_is_409(self):
        Board.objects.filter(pk=self.board.pk).update(enforce_weight_limits=True)
        self.assertEqual(self._post(self.admin, "card_counts").status_code, 200)
        self.assertEqual(self._post(self.admin, "card_counts").status_code, 409)
        # Nothing is enforced while switched, so remove is refused too and the
        # kept limits stay restorable (the UI offers remove only while enforced).
        res = self._post(self.admin, "remove")
        self.assertEqual((res.status_code, res.data["code"]), (409, "no_enforced_weight_limit"))
        self.board.refresh_from_db()
        self.platform.refresh_from_db()
        self.assertTrue(self.board.weight_limits_restore_enforcement)
        self.assertTrue(self.board.weight_limits_suspended)
        self.assertEqual(self.platform.weight_limit, 50)


class CardCountEnforcementTests(TestCase):
    """The switch never changes WIP enforcement (maintainer ruling on #2894):
    on a board with WIP limits off, the card counts it sets are informational,
    and on a hard-WIP board they become limits an admin cannot override, where
    the weight limit could be. Both outcomes are deliberate and are disclosed
    per item as ``card_count_enforced`` / ``card_count_hard``, computed by the
    same mode functions the placement checks use."""

    def _setup(self, **flags):
        self.admin = User.objects.create_user(username="admin-cc-2894", password="p")
        self.board = _make_board(self.admin, enforce_weight_limits=True, **flags)
        self.src = Column.objects.create(board=self.board, name="Src", position=0, allow_card_creation=True)
        self.col = Column.objects.create(board=self.board, name="Ready", position=1, weight_limit=4)
        self.lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        for _ in range(2):
            Card.objects.create(
                board=self.board, column=self.col, swimlane=self.lane, title="x",
                created_by=self.admin, weight=2, position=0,
            )
        self.extra = Card.objects.create(
            board=self.board, column=self.src, swimlane=self.lane, title="y",
            created_by=self.admin, weight=2, position=0,
        )

    def _move(self, *, force=False):
        q = "?force=true" if force else ""
        return self.client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{self.extra.pk}/move/{q}",
            {"column_id": self.col.pk, "swimlane_id": self.lane.pk, "position": 0}, format="json",
        )

    def _switch(self):
        res = self.client.post(f"/api/v1/boards/{self.board.pk}/weight-limits/", {"action": "card_counts"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        return {i["name"]: i for i in res.data["limits"]}

    def _get_items(self):
        res = self.client.get(f"/api/v1/boards/{self.board.pk}/weight-limits/")
        return {i["name"]: i for i in res.data["limits"]}

    def test_wip_off_board_switch_sets_an_informational_card_count(self):
        self._setup(enforce_wip_limits=False, enforce_wip_hard=False)
        self.assertFalse(self._get_items()["Ready"]["card_count_enforced"])
        self.assertEqual(self._move().status_code, 409)  # 4 + 2 > 4: the weight limit refuses
        items = self._switch()
        self.col.refresh_from_db()
        self.assertEqual(self.col.wip_limit, 2)  # ceil(4 / 2)
        self.assertEqual((items["Ready"]["card_count_enforced"], items["Ready"]["card_count_hard"]), (False, False))
        # Deliberate (maintainer ruling on #2894): the switch never turns WIP
        # enforcement on, so on a board with WIP limits off the card count it
        # set is informational and the same move now succeeds. The response
        # says so (card_count_enforced false) and the UI tells the admin.
        self.assertEqual(self._move().status_code, 200)

    def test_a_kept_wip_limit_is_reported_as_it_is_enforced(self):
        self._setup(enforce_wip_limits=False, enforce_wip_hard=False)
        Column.objects.filter(pk=self.col.pk).update(wip_limit=9)
        item = self._switch()["Ready"]
        self.assertEqual((item["keeps_wip_limit"], item["card_count_enforced"]), (True, False))

    def test_wip_on_board_reports_enforced_not_hard(self):
        self._setup(enforce_wip_limits=True, enforce_wip_hard=False)
        item = self._switch()["Ready"]
        self.assertEqual((item["card_count_enforced"], item["card_count_hard"]), (True, False))
        self.assertEqual(self._move().status_code, 409)  # 2 cards at a card-count limit of 2

    def test_mixed_board_lane_with_its_own_mode_is_enforced_the_column_is_not(self):
        self._setup(enforce_wip_limits=False, enforce_wip_hard=False)
        block = Swimlane.objects.create(
            board=self.board, name="Block", position=1, weight_limit=10,
            limit_enforcement=Swimlane.LimitEnforcement.BLOCK,
        )
        hard = Swimlane.objects.create(
            board=self.board, name="Hard", position=2, weight_limit=10,
            limit_enforcement=Swimlane.LimitEnforcement.HARD,
        )
        Swimlane.objects.create(board=self.board, name="Inherits", position=3, weight_limit=10)
        before = self._get_items()
        items = self._switch()
        # WIP limits are off on the board: the column and the inheriting lane
        # get informational card counts; the lanes that chose their own mode
        # enforce theirs (block, or hard: no admin override).
        flags = {n: (i["card_count_enforced"], i["card_count_hard"]) for n, i in items.items()}
        self.assertEqual(flags, {
            "Ready": (False, False), "Block": (True, False), "Hard": (True, True), "Inherits": (False, False),
        })
        self.assertEqual({n: (i["card_count_enforced"], i["card_count_hard"]) for n, i in before.items()}, flags)
        block.refresh_from_db(), hard.refresh_from_db()
        self.assertIsNotNone(block.wip_limit)
        self.assertIsNotNone(hard.wip_limit)

    def test_hard_wip_board_card_count_cannot_be_overridden(self):
        self._setup(enforce_wip_limits=True, enforce_wip_hard=True)
        # Before: the weight limit is a block an admin may override.
        self.assertEqual(self._move(force=True).status_code, 200)
        Card.objects.filter(pk=self.extra.pk).update(column=self.src)
        items = self._switch()
        self.assertEqual((items["Ready"]["card_count_enforced"], items["Ready"]["card_count_hard"]), (True, True))
        # Deliberate (maintainer ruling on #2894): the switch keeps the board's
        # hard WIP mode, so the card count it set refuses even a forced admin
        # move. Disclosed by card_count_hard and in the UI copy.
        res = self._move(force=True)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data["code"], "wip_hard_blocked")


class ExportImportTests(_Fixture, TestCase):
    """The weight enforcement settings and a switch to card counts ride along
    with a JSON export, so an imported switched board does not enforce the
    weight limits its hidden Weight section no longer shows."""

    def _export(self):
        self.client.force_authenticate(self.admin)
        res = self.client.get(f"/api/v1/boards/{self.board.pk}/export/", {"format": "json"})
        self.assertEqual(res.status_code, 200)
        return json.loads(res.content)

    def _import(self, data):
        cache.clear()  # the import throttle
        self.client.force_authenticate(self.admin)
        upload = SimpleUploadedFile("b.json", json.dumps(data).encode(), content_type="application/json")
        return self.client.post("/api/v1/boards/import/", {"file": upload}, format="multipart")

    def test_a_switched_board_round_trips_switched(self):
        self.platform.limit_enforcement = Swimlane.LimitEnforcement.BLOCK
        self.platform.save(update_fields=["limit_enforcement"])
        self._card(self.backlog, 18, lane=self.platform)
        self.assertEqual(self._post(self.admin, "card_counts").status_code, 200)
        data = self._export()
        self.assertEqual(
            (data["enforce_weight_limits"], data["weight_limits_suspended"]), (False, True),
        )
        self.assertNotIn("weight_limits_restore_enforcement", data)  # internal (#3611)
        res = self._import(data)
        self.assertEqual(res.status_code, 201, res.content)
        imported = Board.objects.get(pk=res.data["id"])
        self.assertEqual(
            (imported.enforce_weight_limits, imported.weight_limits_suspended, imported.weight_limits_restore_enforcement),
            (False, True, True),
        )
        lane = imported.swimlanes.get(name="Platform")
        Swimlane.objects.filter(pk=lane.pk).update(wip_limit=None)
        column = imported.columns.get(name="Backlog")
        self.client.force_authenticate(self.admin)
        res = self.client.post(
            f"/api/v1/boards/{imported.pk}/cards/",
            {"title": "t", "column": column.pk, "swimlane": lane.pk, "weight": 5}, format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)  # 18 + 5 > 20, but suspended
        # And the restore is on offer there, putting enforcement back on.
        self.client.force_authenticate(self.admin)
        res = self.client.post(f"/api/v1/boards/{imported.pk}/weight-limits/", {"action": "restore"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        imported.refresh_from_db()
        self.assertTrue(imported.enforce_weight_limits)

    def test_a_switch_that_enforced_only_a_lane_limit_restores_every_limit_after_an_import(self):
        # #3611: the file does not say whether the board flag was on before the
        # switch. The import takes the default, on, so a restore there also
        # enforces the column limits; the source board restores only the lane's.
        self.platform.limit_enforcement = Swimlane.LimitEnforcement.BLOCK
        self.platform.save(update_fields=["limit_enforcement"])
        Board.objects.filter(pk=self.board.pk).update(enforce_weight_limits=False)
        self.assertEqual(self._post(self.admin, "card_counts").status_code, 200)
        self.board.refresh_from_db()
        self.assertFalse(self.board.weight_limits_restore_enforcement)
        res = self._import(self._export())
        self.assertEqual(res.status_code, 201, res.content)
        imported = Board.objects.get(pk=res.data["id"])
        # The settings page lists what the restore enforces, before the admin confirms it.
        offered = self.client.get(f"/api/v1/boards/{imported.pk}/weight-limits/").data
        self.assertTrue(offered["restorable"])
        self.assertIn("column", {item["kind"] for item in offered["limits"]})
        res = self.client.post(f"/api/v1/boards/{imported.pk}/weight-limits/", {"action": "restore"}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        imported.refresh_from_db()
        self.assertEqual((imported.enforce_weight_limits, imported.weight_limits_suspended), (True, False))

    def test_a_1_3_alpha_file_with_the_internal_key_imports_whatever_its_value(self):
        # #3611: 1.3 alphas wrote weight_limits_restore_enforcement. It is ignored.
        data = self._export()
        for value in (False, True, None, "yes", 3, {"a": 1}):
            with self.subTest(value=value):
                res = self._import({**data, "weight_limits_restore_enforcement": value})
                self.assertEqual(res.status_code, 201, res.content)
                imported = Board.objects.get(pk=res.data["id"])
                self.assertFalse(imported.weight_limits_restore_enforcement)
                res = self._import({
                    **data, "enforce_weight_limits": False, "weight_limits_suspended": True,
                    "weight_limits_restore_enforcement": value,
                })
                self.assertEqual(res.status_code, 201, res.content)
                self.assertTrue(Board.objects.get(pk=res.data["id"]).weight_limits_restore_enforcement)

    def test_an_older_file_without_the_keys_imports_as_before(self):
        data = self._export()
        for key in ("enforce_weight_limits", "weight_limits_suspended"):
            data.pop(key)
        res = self._import(data)
        self.assertEqual(res.status_code, 201, res.content)
        imported = Board.objects.get(pk=res.data["id"])
        self.assertEqual(
            (imported.enforce_weight_limits, imported.weight_limits_suspended, imported.weight_limits_restore_enforcement),
            (True, False, False),
        )

    def test_enforcement_off_without_a_switch_round_trips(self):
        Board.objects.filter(pk=self.board.pk).update(enforce_weight_limits=False)
        res = self._import(self._export())
        self.assertEqual(res.status_code, 201, res.content)
        imported = Board.objects.get(pk=res.data["id"])
        self.assertEqual((imported.enforce_weight_limits, imported.weight_limits_suspended), (False, False))

    def test_an_impossible_or_invalid_combination_is_400(self):
        base = self._export()
        before = Board.objects.count()
        for patch_ in (
            {"weight_limits_suspended": True},  # with enforcement on
            {"enforce_weight_limits": "false"},
            {"weight_limits_suspended": 1, "enforce_weight_limits": False},
        ):
            res = self._import({**base, **patch_})
            self.assertEqual(res.status_code, 400, patch_)
        # Suspended with the board flag absent: the default (on) makes it impossible too.
        data = {**base, "weight_limits_suspended": True}
        data.pop("enforce_weight_limits")
        self.assertEqual(self._import(data).status_code, 400)
        self.assertEqual(Board.objects.count(), before)


class PermissionTests(_Fixture, TestCase):
    def test_member_and_viewer_are_403_and_nothing_changes(self):
        for user in (self.member, self.viewer):
            for action in wl.ACTIONS:
                self.assertEqual(self._post(user, action).status_code, 403)
            self.assertEqual(self._get(user).status_code, 403)
        self.ready.refresh_from_db()
        self.assertEqual(self.ready.weight_limit, 12)
        self.assertFalse(BoardSettingChange.objects.filter(board=self.board).exists())

    def test_member_with_invalid_body_is_403_not_400(self):
        self.client.force_authenticate(self.member)
        res = self.client.post(f"/api/v1/boards/{self.board.pk}/weight-limits/", {}, format="json")
        self.assertEqual(res.status_code, 403)

    def test_non_member_is_404_and_anonymous_is_401(self):
        self.assertEqual(self._post(self.outsider, "remove").status_code, 404)
        self.client.force_authenticate(None)
        res = self.client.post(f"/api/v1/boards/{self.board.pk}/weight-limits/", {"action": "remove"}, format="json")
        self.assertIn(res.status_code, (401, 403))
        self.ready.refresh_from_db()
        self.assertEqual(self.ready.weight_limit, 12)

    def test_site_admin_may_and_get_follows_the_same_gate(self):
        site_admin = User.objects.create_user(username="site-2894", password="pass", is_staff=True, is_superuser=True)
        self.assertEqual(self._get(site_admin).status_code, 200)
        self.assertEqual(self._get(self.outsider).status_code, 404)
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(f"/api/v1/boards/{self.board.pk}/weight-limits/").status_code, (401, 403))

    def test_absent_or_unknown_action_is_400_and_changes_nothing(self):
        # Absent input (#1075): no action never falls through to a default outcome.
        self.client.force_authenticate(self.admin)
        url = f"/api/v1/boards/{self.board.pk}/weight-limits/"
        for body in ({}, {"action": None}, {"action": "keep"}, {"action": ""}):
            self.assertEqual(self.client.post(url, body, format="json").status_code, 400, body)
        self.ready.refresh_from_db()
        self.board.refresh_from_db()
        self.assertEqual(self.ready.weight_limit, 12)
        self.assertTrue(self.board.enforce_weight_limits)

    def test_service_refuses_an_unknown_action(self):
        with self.assertRaises(ValueError):
            wl.apply(self.board, action=None, actor=self.admin)


class WeightLimitsSchemaTests(_Fixture, TestCase):
    """The OpenAPI schema documents every status the POST really answers
    (the schema fuzz found the undocumented 409 on a restore of a board that
    was never switched)."""

    def _documented(self):
        from drf_spectacular.generators import SchemaGenerator

        schema = SchemaGenerator().get_schema(request=None, public=True)
        return schema["paths"]["/api/v1/boards/{id}/weight-limits/"]["post"]["responses"], schema

    def test_the_409_is_documented_with_both_codes(self):
        responses, schema = self._documented()
        self.assertIn("409", responses)
        ref = responses["409"]["content"]["application/json"]["schema"]["$ref"]
        body = schema["components"]["schemas"][ref.rsplit("/", 1)[1]]
        self.assertEqual(set(body["properties"]), {"code", "detail"})
        code = body["properties"]["code"]
        if "$ref" in code:  # drf-spectacular lifts a ChoiceField into its own component
            code = schema["components"]["schemas"][code["$ref"].rsplit("/", 1)[1]]
        self.assertEqual(sorted(code["enum"]), ["no_enforced_weight_limit", "nothing_to_restore"])

    def test_every_live_status_is_documented_and_matches_the_body_shape(self):
        responses, _ = self._documented()
        Board.objects.filter(pk=self.board.pk).update(enforce_weight_limits=False)
        res = self._post(self.admin, "restore")  # never switched
        self.assertEqual(res.status_code, 409)
        self.assertEqual(set(res.data), {"code", "detail"})
        self.assertIn(str(res.status_code), responses)
        for denied, who in ((403, self.viewer), (404, self.outsider)):
            res = self._post(who, "restore")
            self.assertEqual(res.status_code, denied)
            self.assertIn(str(denied), responses)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ConversionRaceTests(_Fixture, TransactionTestCase):
    """Two conversions serialize on the board row: the second waits for the
    first and acts on its result, never on the state the first replaced."""

    def test_restore_waits_for_card_counts_and_sees_its_result(self):
        WAIT = 10
        holding = threading.Event()
        release = threading.Event()
        results = {}
        real_apply = wl.apply

        def apply_and_hold(board, **kwargs):
            out = real_apply(board, **kwargs)
            if kwargs["action"] == wl.CARD_COUNTS:
                holding.set()
                if not release.wait(WAIT):
                    raise RuntimeError("never released")
            return out

        def call(name, action):
            try:
                client = APIClient()
                client.force_authenticate(self.admin)
                results[name] = client.post(
                    f"/api/v1/boards/{self.board.pk}/weight-limits/", {"action": action}, format="json",
                ).status_code
            finally:
                connections.close_all()

        # Patched once, in the main thread (a patch inside a thread leaks).
        with patch.object(wl, "apply", side_effect=apply_and_hold):
            t_switch = threading.Thread(target=call, args=("switch", wl.CARD_COUNTS), name="switch-2894")
            t_switch.start()
            self.assertTrue(holding.wait(WAIT))
            # Before the switch commits, a restore has nothing to restore (409):
            # its 200 below proves it waited and acted on the switch's result.
            t_restore = threading.Thread(target=call, args=("restore", wl.RESTORE), name="restore-2894")
            t_restore.start()
            try:
                assert_blocked_on_lock(self, t_restore, "restore did not wait on the board row lock")
            finally:
                release.set()
                t_switch.join(WAIT)
                t_restore.join(WAIT)
        self.assertEqual(results, {"switch": 200, "restore": 200})
        self.board.refresh_from_db()
        self.ready.refresh_from_db()
        # Restore ran second: the switch's WIP limits stay, enforcement is back on.
        self.assertEqual((self.ready.weight_limit, self.ready.wip_limit), (12, 12))
        self.assertTrue(self.board.enforce_weight_limits)
        self.assertFalse(self.board.weight_limits_suspended)
        settings_rows = list(
            BoardSettingChange.objects.filter(board=self.board, setting="weight_limits")
            .order_by("id").values_list("new_value", flat=True)
        )
        self.assertEqual(settings_rows, ["card_counts", "weight"])

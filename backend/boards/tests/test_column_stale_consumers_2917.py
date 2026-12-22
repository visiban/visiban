"""#2913 MR-B (#2917) and #3022: stale age from column entry, per-column thresholds.

One test per backend consumer of AC-4 (a, c, e-j, m, o), the AC-3 clock (a
swimlane move does not reset it, re-entering a column does, planned children,
the no-history fallback, a done column on the board value), the SQL/Python
parity, the heatmap's threshold_changes, the setting-changes endpoint's roles,
and #3022's board-threshold floor.
"""
import datetime

from django.core.exceptions import ValidationError
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardMembership, BoardSettingChange, Card, CardMovement, CardParentLink, Column, Notification,
    Swimlane,
)
from boards.serializers import (
    STALE_RULE_CONTEXT_KEY, CardSerializer, PublicBoardSerializer, _annotate_is_stale, _card_queryset,
    _row_is_stale,
)
from boards.services import health_compute
from boards.services.staleness import (
    MSG_ZERO_BOARD, StaleRule, board_stale_days, stale_age_start,
)
from groups.models import Group, GroupMembership


class _Fixture:
    def setUp(self):
        self.user = User.objects.create_user(username="st2917", password="x")
        User.objects.filter(pk=self.user.pk).update(notif_stale=True)
        self.board = Board.objects.create(name="Stale", owner=self.user, staleness_threshold_days=7)
        BoardMembership.objects.create(board=self.board, user=self.user, role="admin")
        self.todo = Column.objects.create(board=self.board, name="Todo", position=0, allow_card_creation=True)
        # 3 days of its own.
        self.doing = Column.objects.create(board=self.board, name="Doing", position=1, staleness_threshold_days=3)
        self.parked = Column.objects.create(board=self.board, name="Parked", position=2, never_stale=True)
        self.done = Column.objects.create(
            board=self.board, name="Done", position=3, is_done=True, staleness_threshold_days=2,
        )
        self.lane = Swimlane.objects.create(board=self.board, name="A", position=0)
        self.lane2 = Swimlane.objects.create(board=self.board, name="B", position=1)
        self.now = timezone.now()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def ago(self, days):
        return self.now - datetime.timedelta(days=days)

    def card(self, column, created_days_ago=20, title="c"):
        card = Card.objects.create(
            board=self.board, column=column, swimlane=self.lane, title=title, created_by=self.user, position=0,
        )
        Card.objects.filter(pk=card.pk).update(created_at=self.ago(created_days_ago))
        card.refresh_from_db()
        return card

    def row(self, card, days_ago, *, src=None, dst=None, lane=None):
        mv = CardMovement.objects.create(
            card=card, from_column=src, from_column_name=src.name if src else "",
            from_column_uid=src.uid if src else "", to_column=dst, to_column_name=dst.name if dst else "",
            to_column_uid=dst.uid if dst else "", from_swimlane=self.lane, to_swimlane=lane or self.lane,
            moved_by=self.user, movement_type=CardMovement.MovementType.MOVE,
        )
        CardMovement.objects.filter(pk=mv.pk).update(moved_at=self.ago(days_ago))

    def entered(self, column, days_ago, created_days_ago=20, title="c"):
        """A card created in Todo and moved into ``column`` ``days_ago``."""
        card = self.card(column, created_days_ago, title)
        self.row(card, created_days_ago, dst=self.todo)
        if column != self.todo:
            self.row(card, days_ago, src=self.todo, dst=column)
        return card

    def stale(self, card, rule=None):
        return CardSerializer(
            _card_queryset(Card.objects.filter(pk=card.pk)).get(),
            context={STALE_RULE_CONTEXT_KEY: rule} if rule else {},
        ).data["is_stale"]


class ClockTests(_Fixture, TestCase):
    """AC-3: age from column entry."""

    def test_swimlane_move_does_not_reset_the_clock(self):
        card = self.entered(self.doing, 5)
        self.row(card, 1, src=self.doing, dst=self.doing, lane=self.lane2)
        self.assertTrue(self.stale(card))

    def test_reentering_a_column_resets_the_clock(self):
        card = self.entered(self.doing, 9)
        self.row(card, 6, src=self.doing, dst=self.todo)
        self.row(card, 1, src=self.todo, dst=self.doing)
        Card.objects.filter(pk=card.pk).update(column=self.doing)
        self.assertFalse(self.stale(card))

    def test_per_column_threshold(self):
        # 5 days: past Doing's 3, inside the board's 7 (Todo).
        self.assertTrue(self.stale(self.entered(self.doing, 5)))
        self.assertFalse(self.stale(self.entered(self.todo, 5, created_days_ago=5)))
        self.assertFalse(self.stale(self.entered(self.parked, 500)))

    def test_done_column_judged_on_last_move_against_board_value(self):
        # Done stores 2 days; the API rule reads the board's 7 (AC-3).
        self.assertFalse(self.stale(self.entered(self.done, 5)))
        self.assertTrue(self.stale(self.entered(self.done, 8)))

    def test_no_history_falls_back_to_created_at(self):
        self.assertTrue(self.stale(self.card(self.doing, created_days_ago=4)))
        self.assertFalse(self.stale(self.card(self.doing, created_days_ago=2)))

    def test_planned_child_is_never_stale_and_release_restarts(self):
        parent = self.card(self.todo, title="p")
        child = self.entered(self.doing, 10, title="planned")
        link = CardParentLink.objects.create(parent=parent, child=child, needed_at_column=self.doing)
        self.assertFalse(self.stale(child))
        CardParentLink.objects.filter(pk=link.pk).update(planned_released_at=self.ago(1))
        self.assertFalse(self.stale(child))
        CardParentLink.objects.filter(pk=link.pk).update(planned_released_at=self.ago(4))
        self.assertTrue(self.stale(child))

    def test_stale_age_start_order(self):
        t = [self.ago(d) for d in (9, 6, 3, 1)]
        self.assertEqual(stale_age_start(column_entered_at=t[1], last_moved_at=t[3], created_at=t[0],
                                         planned_active=False, planned_released_at=None, waiting=False), t[1])
        self.assertEqual(stale_age_start(column_entered_at=None, last_moved_at=t[3], created_at=t[0],
                                         planned_active=False, planned_released_at=None, waiting=False), t[3])
        self.assertEqual(stale_age_start(column_entered_at=None, last_moved_at=None, created_at=t[0],
                                         planned_active=False, planned_released_at=t[2], waiting=False), t[2])
        self.assertIsNone(stale_age_start(column_entered_at=t[1], last_moved_at=None, created_at=t[0],
                                          planned_active=True, planned_released_at=None, waiting=False))
        # #1842: a waiting card has no stale clock.
        self.assertIsNone(stale_age_start(column_entered_at=t[1], last_moved_at=t[3], created_at=t[0],
                                          planned_active=False, planned_released_at=t[2], waiting=True))

    def test_sql_and_python_agree(self):
        cards = [
            self.entered(self.doing, 5), self.entered(self.doing, 1), self.entered(self.todo, 8),
            self.entered(self.parked, 90), self.entered(self.done, 3), self.entered(self.done, 9),
            self.card(self.doing, created_days_ago=4),
        ]
        swim = self.entered(self.doing, 5)
        self.row(swim, 1, src=self.doing, dst=self.doing, lane=self.lane2)
        cards.append(swim)
        rule = StaleRule.for_board(self.board, timezone.now())
        sql = dict(_annotate_is_stale(Card.objects.filter(board=self.board), rule).values_list("id", "_is_stale_annotated"))
        for card in _card_queryset(Card.objects.filter(board=self.board)):
            with self.subTest(card=card.pk):
                self.assertEqual(_row_is_stale(card, rule), sql[card.pk])
                self.assertEqual(_row_is_stale(card), sql[card.pk])
        # Doing 5d, Todo 20d, Done 9d (board value), no history 4d, the swimlane move.
        self.assertEqual(sum(sql[c.pk] for c in cards), 5)

    def test_is_stale_sql_inlines_the_visit_subquery_once(self):
        # Django inlines an annotation's correlated subquery at each reference;
        # the stale clock must add exactly one copy of it, not two (#2917).
        from boards.serializers import _annotate_column_entered_at, _annotate_last_move, _annotate_planned_clock

        rule = StaleRule.for_board(self.board, timezone.now())
        marker = 'FROM "card_movements" V0'
        base = _annotate_planned_clock(_annotate_column_entered_at(_annotate_last_move(Card.objects.all())))
        one_copy = str(_annotate_column_entered_at(Card.objects.all()).query).count(marker)
        before = str(base.query).count(marker)
        after = str(_annotate_is_stale(Card.objects.all(), rule).query).count(marker)
        self.assertGreater(one_copy, 0)
        self.assertEqual(after - before, one_copy)


class ConsumerTests(_Fixture, TestCase):
    """AC-4: every backend consumer reads the column and the clock."""

    def test_board_full_payload(self):
        stale, fresh = self.entered(self.doing, 5), self.entered(self.todo, 5, created_days_ago=5)
        rows = {c["id"]: c["is_stale"] for c in self.client.get(f"/api/v1/boards/{self.board.pk}/full/").json()["cards"]}
        self.assertTrue(rows[stale.pk])
        self.assertFalse(rows[fresh.pk])

    def test_share_payload(self):
        stale = self.entered(self.doing, 5)
        swim = self.entered(self.doing, 5)
        self.row(swim, 0.5, src=self.doing, dst=self.doing, lane=self.lane2)
        never = self.entered(self.parked, 90)
        rows = {c["uid"]: c["is_stale"] for c in PublicBoardSerializer(self.board).data["cards"]}
        self.assertEqual((rows[stale.uid], rows[swim.uid], rows[never.uid]), (True, True, False))

    def test_card_query(self):
        stale, never = self.entered(self.doing, 5), self.entered(self.parked, 90)
        res = self.client.get("/api/v1/cards/", {"board": self.board.pk})
        self.assertEqual(res.status_code, 200, res.content)
        rows = {c["id"]: c["is_stale"] for c in res.json()["results"]}
        self.assertTrue(rows[stale.pk])
        self.assertFalse(rows[never.pk])

    def test_health_counts(self):
        self.entered(self.doing, 5)
        self.entered(self.todo, 5, created_days_ago=5)
        self.entered(self.parked, 90)
        counts = health_compute.lane_counts(self.board)
        self.assertEqual(counts[self.lane.pk]["stale"], 1)

    def test_notify_text_and_scope(self):
        card = self.entered(self.doing, 5, title="Slow")
        self.entered(self.parked, 90, title="Parked card")
        self.entered(self.done, 90, title="Finished")
        call_command("notify_stale_cards")
        verbs = list(Notification.objects.filter(action_type=Notification.ActionType.STALE).values_list("card_id", "verb"))
        self.assertEqual([c for c, _ in verbs], [card.pk])
        self.assertIn('"Slow" has been in Doing for 5 days', verbs[0][1])

    def test_needs_attention_items(self):
        card = self.entered(self.doing, 5)
        self.row(card, 1, src=self.doing, dst=self.doing, lane=self.lane2)
        self.entered(self.parked, 90)
        body = self.client.get(f"/api/v1/boards/{self.board.pk}/metrics/attention/").json()
        self.assertEqual(body["stalled_threshold_days"], 7)
        items = {i["card_uid"]: i for i in body["items"]}
        item = items[card.uid]
        self.assertIn("stalled", item["reasons"])
        self.assertEqual(item["stale_threshold_days"], 3)
        self.assertAlmostEqual(item["column_age_days"], 5, places=1)
        self.assertAlmostEqual(item["unmoved_days"], 1, places=1)
        self.assertFalse(any("stalled" in i["reasons"] for uid, i in items.items() if uid != card.uid))

    def test_heatmap_thresholds_and_stalled_days_rule(self):
        doing = self.entered(self.doing, 5)
        parked = self.entered(self.parked, 90)
        url = f"/api/v1/boards/{self.board.pk}/analytics/"
        body = self.client.get(url).json()
        self.assertEqual(body["column_stale_threshold_days"], {"Todo": 7, "Doing": 3, "Parked": None, "Done": None})
        self.assertEqual((body["stalled_threshold_days"], body["staleness_threshold_days"]), (7, 7))
        stalled = {c["uid"]: c for sw in body["swimlanes"] for c in sw["stalled_cards"]}
        self.assertEqual(set(stalled), {doing.uid})
        self.assertAlmostEqual(stalled[doing.uid]["column_age_days"], 5, places=1)
        # stalled_days replaces every number but never a never-stale column (AC-4 m).
        body = self.client.get(url, {"stalled_days": 10}).json()
        self.assertEqual({c["uid"] for sw in body["swimlanes"] for c in sw["stalled_cards"]}, set())
        body = self.client.get(url, {"stalled_days": 1}).json()
        self.assertEqual({c["uid"] for sw in body["swimlanes"] for c in sw["stalled_cards"]}, {doing.uid})
        self.assertNotIn(parked.uid, {c["uid"] for sw in body["swimlanes"] for c in sw["stalled_cards"]})
        lane = body["swimlanes"][0]
        # A never-stale column is never colored.
        self.assertFalse(lane["age_is_outlier"]["Parked"])
        self.assertIsNone(lane["age_heat_level"]["Parked"])
        self.assertTrue(lane["age_is_outlier"]["Doing"])

    def test_heatmap_threshold_changes(self):
        at = [self.ago(d) for d in (40, 3, 2, 1, 0.5)]
        settings = [
            "staleness_threshold_days", f"column:{self.doing.uid}:staleness", "staleness_threshold_days",
            f"column:{self.done.uid}:staleness", f"column:{self.parked.uid}:staleness",
        ]
        for when, setting in zip(at, settings):
            row = BoardSettingChange.objects.create(board=self.board, actor=self.user, setting=setting,
                                                    old_value="", new_value="5")
            BoardSettingChange.objects.filter(pk=row.pk).update(created_at=when)
        body = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", {"days": 30}).json()
        # Out of range (40 days) and the done column are left out; newest first; no actor.
        self.assertEqual(body["threshold_changes_total"], 3)
        self.assertEqual([c["column_name"] for c in body["threshold_changes"]], ["Parked", None, "Doing"])
        self.assertEqual(set(body["threshold_changes"][0]), {"column_name", "changed_at", "old_value", "new_value"})


class SettingChangesEndpointTests(_Fixture, TestCase):
    def setUp(self):
        super().setUp()
        self.url = f"/api/v1/boards/{self.board.pk}/setting-changes/"
        BoardSettingChange.objects.create(board=self.board, actor=self.user, setting="staleness_threshold_days",
                                          old_value="7", new_value="5")
        BoardSettingChange.objects.create(board=self.board, actor=self.user,
                                          setting=f"column:{self.doing.uid}:staleness", old_value="", new_value="3")
        BoardSettingChange.objects.create(board=self.board, actor=self.user, setting="enforce_wip_limits",
                                          old_value="false", new_value="true")

    def as_user(self, role):
        user = User.objects.create_user(username=f"u-{role}", password="x")
        if role:
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        client = APIClient()
        client.force_authenticate(user)
        return client

    def test_admin_reads_the_staleness_group(self):
        res = self.client.get(self.url, {"group": "staleness"})
        self.assertEqual(res.status_code, 200, res.content)
        rows = res.json()["results"]
        self.assertEqual([r["setting"] for r in rows], [f"column:{self.doing.uid}:staleness", "staleness_threshold_days"])
        self.assertEqual((rows[0]["column_uid"], rows[0]["column_name"]), (self.doing.uid, "Doing"))
        self.assertEqual((rows[1]["column_uid"], rows[1]["column_name"]), (None, None))

    def test_member_403_non_member_404(self):
        self.assertEqual(self.as_user("member").get(self.url, {"group": "staleness"}).status_code, 403)
        self.assertEqual(self.as_user(None).get(self.url, {"group": "staleness"}).status_code, 404)

    def test_viewer_403(self):
        self.assertEqual(self.as_user("viewer").get(self.url, {"group": "staleness"}).status_code, 403)

    def test_anonymous_401(self):
        self.assertEqual(APIClient().get(self.url, {"group": "staleness"}).status_code, 401)

    def test_site_admin_non_member_reads(self):
        admin = User.objects.create_user(username="u-site-admin", password="x", can_access_all_content=True)
        client = APIClient()
        client.force_authenticate(admin)
        res = client.get(self.url, {"group": "staleness"})
        self.assertEqual(res.status_code, 200, res.content)

    def _group_user(self, group, role, name):
        user = User.objects.create_user(username=name, password="x")
        GroupMembership.objects.create(group=group, user=user, role=role)
        client = APIClient()
        client.force_authenticate(user)
        return user, client

    def _grouped_board(self):
        parent = Group.objects.create(name="Parent", owner=self.user)
        child = Group.objects.create(name="Child", owner=self.user, parent=parent)
        self.board.group = child
        self.board.save(update_fields=["group"])
        return parent, child

    def test_group_inherited_admin_reads_group_member_is_403(self):
        # No BoardMembership for either user: access comes only through the group.
        _, child = self._grouped_board()
        _, admin_client = self._group_user(child, GroupMembership.Role.ADMIN, "g-admin")
        _, member_client = self._group_user(child, GroupMembership.Role.MEMBER, "g-member")
        res = admin_client.get(self.url, {"group": "staleness"})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["count"], 2)
        self.assertEqual(member_client.get(self.url, {"group": "staleness"}).status_code, 403)

    def test_ancestor_group_admin_reads(self):
        parent, _ = self._grouped_board()
        _, client = self._group_user(parent, GroupMembership.Role.ADMIN, "anc-admin")
        self.assertEqual(client.get(self.url, {"group": "staleness"}).status_code, 200)

    def test_admin_of_unrelated_group_is_404(self):
        self._grouped_board()
        other = Group.objects.create(name="Other", owner=self.user)
        _, client = self._group_user(other, GroupMembership.Role.ADMIN, "other-admin")
        self.assertEqual(client.get(self.url, {"group": "staleness"}).status_code, 404)

    def test_removed_group_role_loses_access(self):
        _, child = self._grouped_board()
        admin, admin_client = self._group_user(child, GroupMembership.Role.ADMIN, "g-gone-admin")
        member, member_client = self._group_user(child, GroupMembership.Role.MEMBER, "g-gone-member")
        self.assertEqual(admin_client.get(self.url, {"group": "staleness"}).status_code, 200)
        self.assertEqual(member_client.get(self.url, {"group": "staleness"}).status_code, 403)
        GroupMembership.objects.filter(group=child, user__in=[admin, member]).delete()
        # With the group role gone neither can read the board at all: 404, not 403.
        self.assertEqual(admin_client.get(self.url, {"group": "staleness"}).status_code, 404)
        self.assertEqual(member_client.get(self.url, {"group": "staleness"}).status_code, 404)

    def test_group_admin_demoted_to_member_is_403(self):
        _, child = self._grouped_board()
        admin, client = self._group_user(child, GroupMembership.Role.ADMIN, "g-demoted")
        GroupMembership.objects.filter(group=child, user=admin).update(role=GroupMembership.Role.MEMBER)
        self.assertEqual(client.get(self.url, {"group": "staleness"}).status_code, 403)

    def test_staleness_pagination_honors_page_size_and_offset(self):
        BoardSettingChange.objects.filter(board=self.board).delete()
        rows = [
            BoardSettingChange.objects.create(
                board=self.board, actor=self.user, setting="staleness_threshold_days",
                old_value=str(i), new_value=str(i + 1),
            )
            for i in range(3)
        ]
        # An off-group row must not count toward the page.
        BoardSettingChange.objects.create(
            board=self.board, actor=self.user, setting="enforce_wip_limits", old_value="false", new_value="true",
        )
        for age, row in zip((3, 2, 1), rows):
            BoardSettingChange.objects.filter(pk=row.pk).update(created_at=self.ago(age))
        first = self.client.get(self.url, {"group": "staleness", "page_size": 1}).json()
        self.assertEqual((len(first["results"]), first["count"], first["page_size"]), (1, 3, 1))
        self.assertEqual(first["results"][0]["id"], rows[2].pk)
        second = self.client.get(self.url, {"group": "staleness", "page_size": 1, "offset": 1}).json()
        self.assertEqual([r["id"] for r in second["results"]], [rows[1].pk])
        self.assertEqual((second["count"], second["offset"]), (3, 1))

    def test_group_is_required_and_checked(self):
        self.assertEqual(self.client.get(self.url).status_code, 400)
        self.assertEqual(self.client.get(self.url, {"group": "wip"}).status_code, 400)

    def test_column_name_without_context_is_null(self):
        # #1075: no column map means no name, never a lookup.
        from boards.serializers import BoardSettingChangeSerializer

        row = BoardSettingChange.objects.get(setting__startswith="column:")
        self.assertIsNone(BoardSettingChangeSerializer(row).data["column_name"])


class BoardThresholdFloorTests(_Fixture, TestCase):
    """#3022: 0 is refused on write; a stored 0 reads as 1 day."""

    def test_patch_rejects_zero_accepts_one(self):
        url = f"/api/v1/boards/{self.board.pk}/"
        res = self.client.patch(url, {"staleness_threshold_days": 0}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn(MSG_ZERO_BOARD, str(res.json()))
        self.assertNotIn("Never goes stale", str(res.json()))  # #3061: the board default has no such control
        self.assertEqual(self.client.patch(url, {"staleness_threshold_days": 1}, format="json").status_code, 200)

    def test_model_validation_rejects_zero(self):
        # The Django admin's form runs the model's validators.
        self.board.staleness_threshold_days = 0
        with self.assertRaises(ValidationError) as ctx:
            self.board.full_clean()
        self.assertEqual(ctx.exception.message_dict["staleness_threshold_days"], [MSG_ZERO_BOARD])

    def test_stored_zero_reads_as_one_day(self):
        Board.objects.filter(pk=self.board.pk).update(staleness_threshold_days=0)
        self.board.refresh_from_db()
        self.assertEqual(board_stale_days(self.board), 1)
        rule = StaleRule.for_board(self.board, self.now)
        self.assertEqual(rule.cutoff_for(self.todo.pk), self.now - datetime.timedelta(days=1))
        self.assertFalse(self.stale(self.entered(self.todo, 0.5, created_days_ago=0.5)))
        self.assertTrue(self.stale(self.entered(self.todo, 2, created_days_ago=2)))
        body = self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/").json()
        self.assertEqual(body["staleness_threshold_days"], 0)
        self.assertEqual(body["column_stale_threshold_days"]["Todo"], 1)


class OpenVisitClockParityTests(_Fixture, TestCase):
    """Needs attention and the heatmap take the clock from the flow service's
    open visit, a third implementation beside the SQL annotation and the
    Python one. They must agree with ``is_stale`` where the visit and the
    movement rows disagree."""

    def _views(self, card):
        base = f"/api/v1/boards/{self.board.pk}"
        full = {c["id"]: c["is_stale"] for c in self.client.get(f"{base}/full/").json()["cards"]}
        att = {i["card_uid"]: i for i in self.client.get(f"{base}/metrics/attention/").json()["items"]}
        hm = self.client.get(f"{base}/analytics/").json()
        stalled = {c["uid"]: c for sw in hm["swimlanes"] for c in sw["stalled_cards"]}
        return full[card.pk], att.get(card.uid), stalled.get(card.uid)

    def test_entry_older_than_window_with_recent_lane_move(self):
        # Entered Doing 200 days ago (outside the 90-day window); a swimlane
        # move 1 day ago must not reset the column clock.
        card = self.entered(self.doing, 200, created_days_ago=300)
        self.row(card, 1, src=self.doing, dst=self.doing, lane=self.lane2)
        is_stale, att, stalled = self._views(card)
        self.assertTrue(is_stale)
        self.assertIsNotNone(att)
        self.assertIn("stalled", att["reasons"])
        self.assertAlmostEqual(att["column_age_days"], 200, places=0)
        self.assertIsNotNone(stalled)
        self.assertAlmostEqual(stalled["column_age_days"], 200, places=0)

    def test_admin_column_change_without_movement(self):
        # Column changed with no movement row (an admin edit): the clock falls
        # back to the last move, and every surface must say the same.
        card = self.entered(self.todo, 6, created_days_ago=6)
        Card.objects.filter(pk=card.pk).update(column=self.doing)
        is_stale, att, _stalled = self._views(card)
        self.assertEqual(is_stale, att is not None and "stalled" in att["reasons"])

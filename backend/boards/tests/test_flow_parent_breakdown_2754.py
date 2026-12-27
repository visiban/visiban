"""Break down by parent, and filter to one parent's children (#2754).

The threat model on #2754 sets the rules pinned here: a parent on a board the
viewer cannot open gets no group key (its children count as "No parent" with
the cards that have none), and every bad ``parent_id`` gets one fixed 400.
"""
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIRequestFactory

from boards.models import Board, BoardMembership, Card, CardBlock, CardParentLink, Column, Swimlane
from boards.services import flow_grouping
from boards.views.analytics import AnalyticsFilterQuerySerializer, FlowMetricsQuerySerializer

from .test_flow_metrics import GroupingFixture

User = get_user_model()

GROUPED = ("cycle-time", "throughput", "wip-age", "dwell")


class ParentFixture(GroupingFixture):
    def setUp(self):
        super().setUp()
        self.open_board = Board.objects.create(
            name="Initiatives", owner=self.user, parent_name_singular="Initiative", parent_name_plural="Initiatives",
        )
        BoardMembership.objects.create(board=self.open_board, user=self.user, role="viewer")
        stranger = User.objects.create_user(username="parent_stranger", password="pw")
        self.hidden_board = Board.objects.create(name="Secret plans", owner=stranger, parent_name_singular="Epic")
        BoardMembership.objects.create(board=self.hidden_board, user=stranger, role="admin")

    def parent(self, board, title, archived=False):
        column = Column.objects.get_or_create(board=board, name="Todo", defaults={"position": 0})[0]
        lane = Swimlane.objects.get_or_create(board=board, name="Main", defaults={"position": 0})[0]
        return Card.objects.create(
            board=board, column=column, swimlane=lane, title=title, created_by=board.owner,
            position=Card.objects.count(), archived_at=self.now if archived else None,
        )

    def done_child(self, parent=None, days=3):
        card = self.path(self.backlog, 20, self.doing, days + 2, self.done, 2)
        if parent is not None:
            CardParentLink.objects.create(parent=parent, child=card)
        return card

    def bad_parent_body(self, metric, parent_id):
        question = {"cards": 5} if metric == "forecast" else {}
        resp = self.client.get(self.url(metric), {"parent_id": parent_id, **question})
        self.assertEqual(resp.status_code, 400, resp.content)
        return resp.json()

    def bad_parent_cases(self):
        """The five ``parent_id`` values every endpoint refuses with one body (#2754 threat model)."""
        hidden_here = self.parent(self.hidden_board, "Hidden with children here")
        self.done_child(hidden_here)
        hidden_elsewhere = self.parent(self.hidden_board, "Hidden, no children here")
        not_a_parent = self.done_child(None)
        elsewhere_board = Board.objects.create(name="Another child board", owner=self.user)
        BoardMembership.objects.create(board=elsewhere_board, user=self.user, role="admin")
        visible_elsewhere = self.parent(self.open_board, "Children on another board")
        col = Column.objects.create(board=elsewhere_board, name="C", position=0)
        lane = Swimlane.objects.create(board=elsewhere_board, name="L", position=0)
        foreign_child = Card.objects.create(
            board=elsewhere_board, column=col, swimlane=lane, title="x", created_by=self.user, position=0,
        )
        CardParentLink.objects.create(parent=visible_elsewhere, child=foreign_child)
        missing = Card.objects.order_by("-pk").first().pk + 10_000
        return {
            "missing": missing,
            "hidden, children here": hidden_here.id,
            "hidden, no children here": hidden_elsewhere.id,
            "not a parent": not_a_parent.id,
            "children on another board": visible_elsewhere.id,
        }


class ParentBreakdownTests(ParentFixture):
    def test_groups_by_visible_parent_and_hidden_parents_count_as_no_parent(self):
        billing = self.parent(self.open_board, "Billing v2")
        secret = self.parent(self.hidden_board, "Acquire competitor")
        for _ in range(3):
            self.done_child(billing)
        self.done_child(secret)
        self.done_child(None)
        body = self.get("cycle-time", group_by="parent")
        grouping = body["grouping"]
        self.assertEqual(grouping["by"], "parent")
        self.assertEqual(
            [(g["key"], g["name"], g["sample_size"], g["archived"]) for g in grouping["groups"]],
            [(str(billing.id), "Billing v2", 3, False)],
        )
        # The hidden parent's child and the parentless card share "No parent".
        self.assertEqual(grouping["excluded"], 2)
        text = str(body)
        self.assertNotIn("Acquire competitor", text)
        self.assertNotIn(str(secret.id), [g["key"] for g in grouping["groups"]])
        self.assertNotIn("Secret plans", text)

    def test_a_hidden_parent_reads_exactly_like_a_board_where_it_never_existed(self):
        secret = self.parent(self.hidden_board, "Hidden")
        children = [self.done_child(secret) for _ in range(2)]
        self.done_child(None)
        with_hidden = {metric: self.get(metric, group_by="parent") for metric in GROUPED}
        CardParentLink.objects.filter(child__in=children).delete()
        without = {metric: self.get(metric, group_by="parent") for metric in GROUPED}
        for metric in GROUPED:
            with self.subTest(metric=metric):
                self.assertEqual(with_hidden[metric], without[metric])

    def test_hidden_parents_shared_or_not_give_identical_envelopes(self):
        one = self.parent(self.hidden_board, "One")
        two = self.parent(self.hidden_board, "Two")
        first, second = self.done_child(one), self.done_child(one)
        shared = {metric: self.get(metric, group_by="parent")["grouping"] for metric in GROUPED}
        CardParentLink.objects.filter(child=second).update(parent=two)
        split = {metric: self.get(metric, group_by="parent")["grouping"] for metric in GROUPED}
        self.assertEqual(shared, split)
        self.assertTrue(CardParentLink.objects.filter(child=first, parent=one).exists())

    def test_an_archived_parent_keeps_its_own_group_marked_archived(self):
        old = self.parent(self.open_board, "Finished initiative", archived=True)
        self.done_child(old)
        group = self.get("throughput", group_by="parent")["grouping"]["groups"][0]
        self.assertEqual((group["key"], group["name"], group["archived"]), (str(old.id), "Finished initiative", True))

    def test_ties_are_ordered_over_visible_parents_only(self):
        beta = self.parent(self.open_board, "beta")
        alpha = self.parent(self.open_board, "Alpha")
        hidden = self.parent(self.hidden_board, "Aardvark")
        for parent in (beta, alpha, hidden):
            self.done_child(parent)
        groups = self.get("cycle-time", group_by="parent")["grouping"]["groups"]
        self.assertEqual([g["key"] for g in groups], [str(alpha.id), str(beta.id)])

    def test_other_board_groupings_carry_no_archived_key(self):
        self.done_child(None)
        for group in self.get("cycle-time", group_by="swimlane")["grouping"]["groups"]:
            self.assertNotIn("archived", group)


class ParentFilterTests(ParentFixture):
    def test_filter_narrows_every_metric_to_one_parents_children(self):
        billing = self.parent(self.open_board, "Billing v2")
        other = self.parent(self.open_board, "Mobile")
        for _ in range(2):
            self.done_child(billing)
        self.done_child(other)
        self.done_child(None)
        self.assertEqual(self.get("cycle-time")["sample_size"], 4)
        self.assertEqual(self.get("cycle-time", parent_id=billing.id)["sample_size"], 2)
        self.assertEqual(self.get("throughput", parent_id=other.id)["total"], 1)
        # Owner decision 2026-11-29: the filter narrows the Swimlanes comparison too.
        resp = self.client.get(self.url("swimlanes"), {"parent_id": billing.id})
        self.assertEqual(resp.status_code, 200, resp.content)
        lane_row = next(row for row in resp.json()["swimlanes"] if row["id"] == self.lane.id)
        self.assertEqual(lane_row["finished"], 2)
        self.assertEqual(resp.json()["board"]["finished"], 2)
        overview = self.client.get(self.url("overview"), {"parent_id": billing.id})
        self.assertEqual(overview.status_code, 200, overview.content)
        self.assertEqual(overview.json()["cycle_time"]["sample_size"], 2)

    def test_blocked_reads_only_the_parents_children(self):
        # The closed blocks are read by their own query (``_block_spans``), not
        # from the loaded cards, so the filter must reach that query too.
        billing = self.parent(self.open_board, "Billing v2")
        child = self.path(self.backlog, 40, self.doing, 35)
        CardParentLink.objects.create(parent=billing, child=child)
        stranger = self.path(self.backlog, 40, self.doing, 35)
        for card, reason in ((child, "Child"), (stranger, "Not a child")):
            CardBlock.objects.create(
                card=card, board=self.board, column=self.doing, column_name="Doing", column_uid=self.doing.uid,
                reason=reason, blocked_at=self.ago(20), unblocked_at=self.ago(5),
            )
        unfiltered = self.client.get(self.url("blocked")).json()
        self.assertEqual(unfiltered["total"]["blocks"], 2)
        resp = self.client.get(self.url("blocked"), {"parent_id": billing.id})
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertEqual([r["reason"] for r in body["reasons"]], ["Child"])
        self.assertEqual(body["total"]["blocks"], 1)

    def test_a_visible_parent_with_no_cards_in_range_is_200(self):
        quiet = self.parent(self.open_board, "Quiet")
        old = self.path(self.backlog, 300, self.doing, 290, self.done, 280)
        CardParentLink.objects.create(parent=quiet, child=old)
        body = self.get("cycle-time", parent_id=quiet.id, days=30)
        self.assertEqual(body["sample_size"], 0)

    def test_every_bad_parent_id_is_one_body(self):
        cases = self.bad_parent_cases()
        for metric in ("cycle-time", "attention", "swimlanes", "overview", "forecast"):
            bodies = {name: self.bad_parent_body(metric, pk) for name, pk in cases.items()}
            with self.subTest(metric=metric):
                self.assertEqual(len({str(body) for body in bodies.values()}), 1, bodies)
                only = next(iter(bodies.values()))
                self.assertEqual(only["detail"], "parent_id: Not a parent on this board.")
                for pk in cases.values():
                    self.assertNotIn(str(pk), str(only))


class ParentListTests(ParentFixture):
    def url_parents(self):
        return f"/api/v1/boards/{self.board.pk}/metrics/parents/"

    def test_lists_only_visible_parents_unarchived_first(self):
        zeta = self.parent(self.open_board, "zeta")
        alpha = self.parent(self.open_board, "Alpha")
        done = self.parent(self.open_board, "Done one", archived=True)
        secret = self.parent(self.hidden_board, "Secret")
        for parent in (zeta, alpha, done, secret):
            self.done_child(parent)
        self.done_child(zeta)
        resp = self.client.get(self.url_parents())
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertEqual(
            body["parents"],
            [
                {"id": alpha.id, "title": "Alpha", "archived": False, "card_count": 1},
                {"id": zeta.id, "title": "zeta", "archived": False, "card_count": 2},
                {"id": done.id, "title": "Done one", "archived": True, "card_count": 1},
            ],
        )
        # The hidden board's "Epic" never reaches the term.
        self.assertEqual(body["term"], "Initiative")
        self.assertEqual(body["term_plural"], "Initiatives")
        self.assertNotIn("Secret", str(body))

    def test_term_is_null_when_visible_parent_boards_disagree_or_have_none(self):
        self.assertEqual(self.client.get(self.url_parents()).json(), {"term": None, "term_plural": None, "parents": []})
        second = Board.objects.create(name="Themes", owner=self.user, parent_name_singular="Theme")
        BoardMembership.objects.create(board=second, user=self.user, role="viewer")
        self.done_child(self.parent(self.open_board, "A"))
        self.done_child(self.parent(second, "B"))
        body = self.client.get(self.url_parents()).json()
        self.assertIsNone(body["term"])
        self.assertIsNone(body["term_plural"])

    def test_non_member_gets_the_404_of_a_missing_board(self):
        outsider = User.objects.create_user(username="parents_outsider", password="pw")
        self.client.force_authenticate(outsider)
        denied = self.client.get(self.url_parents())
        self.assertEqual(denied.status_code, 404)


class ParentAbsentInputTests(ParentFixture):
    """#1075: every guard that reads the viewer denies when it is absent."""

    def setUp(self):
        super().setUp()
        self.billing = self.parent(self.open_board, "Billing v2")
        self.child = self.done_child(self.billing)

    def test_visible_parents_without_a_user_is_empty(self):
        self.assertEqual(set(flow_grouping.visible_parents(self.board, self.user)), {self.billing.id})
        self.assertEqual(flow_grouping.visible_parents(self.board, None), {})

    def test_grouping_without_a_user_puts_every_card_in_no_parent(self):
        flow = self.flow()
        populated = flow_grouping.load_grouping(self.board, flow, flow_grouping.PARENT, user=self.user)
        self.assertEqual(populated.keys_by_card, {self.child.id: (str(self.billing.id),)})
        absent = flow_grouping.load_grouping(self.board, flow, flow_grouping.PARENT)
        self.assertEqual((absent.keys_by_card, absent.names), ({}, {}))

    def test_parent_id_validator_without_a_user_refuses(self):
        request = APIRequestFactory().get("/")
        populated = FlowMetricsQuerySerializer(
            data={"parent_id": self.billing.id}, context={"board": self.board, "user": self.user, "request": request},
        )
        self.assertTrue(populated.is_valid(), populated.errors)
        absent = FlowMetricsQuerySerializer(data={"parent_id": self.billing.id}, context={"board": self.board})
        self.assertFalse(absent.is_valid())
        self.assertEqual(absent.errors["parent_id"], [flow_grouping.PARENT_NOT_ON_BOARD])

    def test_the_heatmap_filter_serializer_refuses_without_a_user_and_raises_without_a_board(self):
        # analytics/ (#2754) takes parent_id through its own serializer: hold it to the same rule.
        request = APIRequestFactory().get("/")
        populated = AnalyticsFilterQuerySerializer(
            data={"parent_id": self.billing.id}, context={"board": self.board, "user": self.user, "request": request},
        )
        self.assertTrue(populated.is_valid(), populated.errors)
        absent = AnalyticsFilterQuerySerializer(data={"parent_id": self.billing.id}, context={"board": self.board})
        self.assertFalse(absent.is_valid())
        self.assertEqual(absent.errors["parent_id"], [flow_grouping.PARENT_NOT_ON_BOARD])
        with self.assertRaises(KeyError):
            AnalyticsFilterQuerySerializer(data={"parent_id": self.billing.id}).is_valid()


class VisibleParentsReadTests(ParentFixture):
    """``visible_parents`` reads one child per parent, not every child (#2754 perf)."""

    def every_child(self):
        return list(CardParentLink.objects.filter(child__board=self.board).values_list("child_id", flat=True))

    def test_one_child_per_parent_gives_the_same_entries_as_every_child(self):
        billing = self.parent(self.open_board, "Billing v2")
        mobile = self.parent(self.open_board, "Mobile", archived=True)
        secret = self.parent(self.hidden_board, "Secret")
        for _ in range(3):
            self.done_child(billing)
        Card.objects.filter(pk=self.done_child(billing).pk).update(archived_at=self.now)
        self.done_child(mobile)
        self.done_child(secret)
        by_one = flow_grouping.visible_parents(self.board, self.user)
        self.assertEqual(by_one, flow_grouping.visible_parents(self.board, self.user, child_ids=self.every_child()))
        self.assertEqual(set(by_one), {billing.id, mobile.id})
        # Live children only, on this board, whichever child names the parent.
        self.assertEqual(by_one[billing.id]["card_count"], 3)
        self.assertEqual(by_one[mobile.id]["card_count"], 1)

    def test_the_read_does_not_grow_with_children_per_parent(self):
        billing = self.parent(self.open_board, "Billing v2")
        mobile = self.parent(self.open_board, "Mobile")
        secret = self.parent(self.hidden_board, "Secret")
        for parent in (billing, mobile, secret):
            self.done_child(parent)
        real = flow_grouping.card_links.parents_for_viewer
        asked = []

        def spy(child_ids, *args, **kwargs):
            ids = list(child_ids)
            asked.append(len(ids))
            return real(ids, *args, **kwargs)

        with mock.patch.object(flow_grouping.card_links, "parents_for_viewer", spy):
            with CaptureQueriesContext(connection) as few:
                flow_grouping.visible_parents(self.board, self.user)
            for _ in range(5):
                self.done_child(billing)
                self.done_child(secret)
            with CaptureQueriesContext(connection) as many:
                flow_grouping.visible_parents(self.board, self.user)
        # One child id per parent, hidden ones included: the read is the same
        # whatever parent a request asks about.
        self.assertEqual(asked, [3, 3])
        self.assertEqual(len(many), len(few))


class HeatmapParentFilterTests(ParentFixture):
    """``analytics/`` (the heatmap Table view and Export CSV) takes the same ``parent_id`` (#2754)."""

    def heatmap(self, **params):
        return self.client.get(f"/api/v1/boards/{self.board.pk}/analytics/", params)

    def doing_count(self, body):
        lane = next(row for row in body["swimlanes"] if row["id"] == self.lane.id)
        return lane["throughput_card_count_per_column"][self.doing.name]

    def test_the_parent_id_heatmap_query_count_does_not_grow_with_parents_or_children(self):
        billing = self.parent(self.open_board, "Billing v2")
        self.done_child(billing)

        def queries():
            with CaptureQueriesContext(connection) as ctx:
                resp = self.heatmap(parent_id=billing.id)
            self.assertEqual(resp.status_code, 200, resp.content)
            return len(ctx.captured_queries)

        queries()  # warm any first-request reads
        few = queries()
        for i in range(4):
            sibling = self.parent(self.open_board, f"Sibling {i}")
            self.done_child(sibling)
            self.done_child(billing)
        self.done_child(self.parent(self.hidden_board, "Hidden"))
        self.assertEqual(queries(), few)

    def test_parent_id_narrows_the_heatmap_to_one_parents_children(self):
        billing = self.parent(self.open_board, "Billing v2")
        other = self.parent(self.open_board, "Mobile")
        for _ in range(2):
            self.done_child(billing)
        self.done_child(other)
        self.done_child(None)
        everything = self.heatmap()
        self.assertEqual(everything.status_code, 200, everything.content)
        self.assertEqual(self.doing_count(everything.json()), 4)
        narrowed = self.heatmap(parent_id=billing.id)
        self.assertEqual(narrowed.status_code, 200, narrowed.content)
        self.assertEqual(self.doing_count(narrowed.json()), 2)
        self.assertEqual(self.doing_count(self.heatmap(parent_id=other.id).json()), 1)

    def test_every_bad_parent_id_is_the_one_body_and_never_names_a_hidden_parent(self):
        cases = self.bad_parent_cases()
        bodies = {}
        for name, pk in cases.items():
            resp = self.heatmap(parent_id=pk)
            self.assertEqual(resp.status_code, 400, (name, resp.content))
            bodies[name] = resp.json()
        self.assertEqual(len({str(body) for body in bodies.values()}), 1, bodies)
        only = next(iter(bodies.values()))
        self.assertEqual(only["detail"], "parent_id: Not a parent on this board.")
        self.assertNotIn("Hidden", str(only))
        for pk in cases.values():
            self.assertNotIn(str(pk), str(only))


class NoParentBarTests(ParentFixture):
    """``excluded_percentiles`` on the cycle-time grouping draws "No initiative" (#2754)."""

    def test_cards_with_no_or_a_hidden_parent_share_the_excluded_percentiles(self):
        secret = self.parent(self.hidden_board, "Hidden")
        billing = self.parent(self.open_board, "Billing v2")
        self.done_child(billing)
        for _ in range(3):
            self.done_child(None, days=4)
        for _ in range(2):
            self.done_child(secret, days=4)
        grouping = self.get("cycle-time", group_by="parent")["grouping"]
        self.assertEqual(grouping["excluded"], 5)
        self.assertIsNotNone(grouping["excluded_percentiles"]["p50"])
        self.assertNotIn("Hidden", str(grouping))
        self.assertEqual([g["name"] for g in grouping["groups"]], ["Billing v2"])

    def test_under_five_excluded_samples_the_percentiles_are_withheld(self):
        self.done_child(None)
        grouping = self.get("cycle-time", group_by="parent")["grouping"]
        self.assertEqual(grouping["excluded"], 1)
        self.assertIsNone(grouping["excluded_percentiles"]["p50"])

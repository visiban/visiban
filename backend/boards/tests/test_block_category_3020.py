"""Block categories, Internal or External, and analytics that can leave External out (#3020).

Grouped by the thing that can break:

* ``BlockCategoryWriteTests`` — block with a category, change it on the open
  block, the audit trail, the version bump and the broadcast.
* ``BlockCategoryRbacTests`` — the block permission applies: viewers and
  collaborators are refused, a member only on their own card, another
  board's card is a 404, and the 403 comes before the body is read.
* ``BlockCategoryValidationTests`` — the body is checked at the boundary; an
  absent ``category`` on block is uncategorized, an absent one on the change
  endpoint is a 400, never a silent clear.
* ``BlockCategoryExportImportTests`` — the JSON round trip keeps it; a file
  without the key (every file from before it) imports as uncategorized.
* ``ExcludeExternalBlocksTests`` — the analytics option: only External
  leaves the blocked figures and the attention "blocked" reason; elapsed age
  and cycle time do not move; absent or false is today's behavior.
"""

import dataclasses
import io
import json

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient

from boards.models import BlockCategory, Board, Card, CardActivity, CardBlock, CardRelation
from boards.services import cards as card_services
from boards.services import flow_metrics as fm
from boards.services.errors import CardNotBlocked
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.tests.test_card_blocked_state import _BlockTestBase, _render
from boards.tests.test_flow_metrics import FlowFixture

ET = CardActivity.EventType


class _CategoryBase(_BlockTestBase):
    def _set(self, category, card=None, client=None):
        return (client or self.client).put(
            self._url(card or self.card, "block/category"), {"category": category}, format="json",
        )

    def _open_block(self, card=None):
        return CardBlock.objects.get(card=card or self.card, unblocked_at__isnull=True)


class BlockCategoryWriteTests(_CategoryBase):

    def test_existing_and_new_blocks_without_a_category_read_as_uncategorized(self):
        self._block()
        self.assertIsNone(self._open_block().category)
        resp = self.client.get(self._url(self.card, "blocks"))
        self.assertIsNone(resp.data[0]["category"])
        self.assertFalse(CardActivity.objects.filter(card=self.card, event_type=ET.BLOCK_CATEGORY_CHANGED).exists())

    def test_block_with_a_category_stores_it_and_records_it_in_the_audit_trail(self):
        resp = self.client.post(self._url(self.card, "block"), {"reason": "Acquisition", "category": "external"}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(self._open_block().category, BlockCategory.EXTERNAL)
        row = CardActivity.objects.get(card=self.card, event_type=ET.BLOCK_CATEGORY_CHANGED)
        self.assertEqual((row.from_value, row.to_value, row.actor), ("", "external", self.owner))

    def test_change_records_old_and_new_bumps_version_and_touches_only_the_open_block(self):
        self._block(reason="First")
        self._unblock()
        self._block(reason="Second")
        closed = CardBlock.objects.get(card=self.card, reason="First")
        version = Card.objects.get(pk=self.card.pk).version
        resp = self._set("internal")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.data["version"], version + 1)
        self.assertGreater(resp.data["updated_at"], self.card.updated_at.isoformat().replace("+00:00", "Z"))
        self.assertEqual(self._set("external").status_code, status.HTTP_200_OK)
        self.assertEqual(self._set(None).status_code, status.HTTP_200_OK)
        self.assertIsNone(self._open_block().category)
        closed.refresh_from_db()
        self.assertIsNone(closed.category)
        changes = list(
            CardActivity.objects.filter(card=self.card, event_type=ET.BLOCK_CATEGORY_CHANGED)
            .order_by("id").values_list("from_value", "to_value")
        )
        self.assertEqual(changes, [("", "internal"), ("internal", "external"), ("external", "")])

    def test_the_change_is_in_the_timeline_field_filter(self):
        self._block()
        self._set("external")
        resp = self.client.get(self._url(self.card, "timeline") + "?event_types=field")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertIn("block_category_changed", str(resp.data))

    def test_repeating_the_current_category_writes_nothing(self):
        resp = self._block()
        self.assertEqual(resp.status_code, 200)
        resp = self._set("external")
        self.assertEqual(resp.status_code, 200)
        version = Card.objects.get(pk=self.card.pk).version
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            resp = self._set("external")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(Card.objects.get(pk=self.card.pk).version, version)
        self.assertEqual(CardActivity.objects.filter(card=self.card, event_type=ET.BLOCK_CATEGORY_CHANGED).count(), 1)
        self.broadcast.assert_not_called()

    def test_change_broadcasts_card_updated_only_after_commit(self):
        resp = self._block()
        self.assertEqual(resp.status_code, 200)
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=False) as callbacks:
            resp = self._set("external")
            self.assertEqual(resp.status_code, 200)
            self.broadcast.assert_not_called()
        for cb in callbacks:
            cb()
        self.assertEqual([c.args[1] for c in self.broadcast.call_args_list], ["card.updated"])
        self.assertEqual(self.broadcast.call_args_list[0].args[2]["id"], self.card.id)

    def test_a_card_with_no_open_block_is_409_and_writes_nothing(self):
        resp = self._set("external")
        self.assertEqual(resp.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(resp.data["code"], "card_not_blocked")
        with self.assertRaises(CardNotBlocked):
            card_services.set_block_category(
                actor=self.owner, board=self.board, card_id=self.card.id, category="external", render=_render,
            )

    def test_an_archived_card_is_404(self):
        self._block()
        Card.objects.filter(pk=self.card.pk).update(archived_at=self.card.created_at)
        self.assertEqual(self._set("external").status_code, status.HTTP_404_NOT_FOUND)


class BlockCategoryRbacTests(_CategoryBase):

    def _client_for(self, role):
        from boards.tests.conftest import _make_membership
        user = _make_user(f"cat_{role}")
        _make_membership(self.board, user, role=role)
        client = APIClient()
        client.force_authenticate(user)
        return user, client

    def test_viewer_and_collaborator_cannot_change_a_category(self):
        self._block()
        for role in ("viewer", "collaborator"):
            _, client = self._client_for(role)
            self.assertEqual(self._set("external", client=client).status_code, status.HTTP_403_FORBIDDEN, role)
        self.assertIsNone(self._open_block().category)

    def test_viewer_403_comes_before_body_validation(self):
        self._block()
        _, viewer = self._client_for("viewer")
        resp = viewer.put(self._url(self.card, "block/category"), {}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)

    def test_member_only_on_their_own_card(self):
        member, client = self._client_for("member")
        own = _make_card(self.col, self.lane, title="Mine", created_by=member, position=2)
        self._block(card=own)
        self._block()
        self.assertEqual(self._set("external", card=own, client=client).status_code, status.HTTP_200_OK)
        self.assertEqual(self._set("external", client=client).status_code, status.HTTP_403_FORBIDDEN)
        self.assertIsNone(self._open_block().category)

    def test_a_card_on_another_board_is_404(self):
        stranger = _make_user("cat_stranger")
        board = _make_board(stranger)
        card = _make_card(_make_column(board), _make_swimlane(board))
        card_services.block_card(actor=stranger, board=board, card_id=card.id, reason="x", render=_render)
        resp = self.client.put(f"/api/v1/boards/{self.board.id}/cards/{card.id}/block/category/", {"category": "external"}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.assertIsNone(CardBlock.objects.get(card=card).category)

    def test_a_non_member_cannot_reach_the_board(self):
        self._block()
        outsider = APIClient()
        outsider.force_authenticate(_make_user("cat_outsider"))
        # Rule 7: a board the caller cannot see is a 404, never a 403 that leaks it exists.
        self.assertEqual(self._set("external", client=outsider).status_code, status.HTTP_404_NOT_FOUND)
        self.assertIsNone(self._open_block().category)


class BlockCategoryValidationTests(_CategoryBase):

    def test_block_refuses_an_unknown_category(self):
        resp = self.client.post(self._url(self.card, "block"), {"reason": "x", "category": "accepted"}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(CardBlock.objects.filter(card=self.card).exists())

    def test_block_with_null_category_is_uncategorized(self):
        resp = self.client.post(self._url(self.card, "block"), {"reason": "x", "category": None}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertIsNone(self._open_block().category)

    def test_change_without_a_category_is_400_not_a_clear(self):
        self._block()
        self._set("external")
        resp = self.client.put(self._url(self.card, "block/category"), {}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self._open_block().category, BlockCategory.EXTERNAL)

    def test_change_refuses_an_unknown_category(self):
        self._block()
        self.assertEqual(self._set("EXTERNAL").status_code, status.HTTP_400_BAD_REQUEST)


class BlockCategoryExportImportTests(_CategoryBase):

    def _export(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/export/?format=json")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        return json.loads(resp.content)

    def _import(self, data):
        f = io.BytesIO(json.dumps(data).encode())
        f.name = "board.json"
        resp = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", resp.content))
        return Board.objects.get(pk=resp.data["id"])

    def _history(self):
        self.client.post(self._url(self.card, "block"), {"reason": "First", "category": "internal"}, format="json")
        self._unblock()
        self.client.post(self._url(self.card, "block"), {"reason": "Second", "category": "external"}, format="json")
        self._block(card=self.other, reason="Plain")

    def test_export_carries_the_category_without_a_schema_bump(self):
        self._history()
        payload = self._export()
        self.assertEqual(payload["schema_version"], 2)  # additive, optional key
        card = next(c for c in payload["cards"] if c["title"] == "Waiting card")
        self.assertEqual([b["category"] for b in card["blocks"]], ["internal", "external"])
        other = next(c for c in payload["cards"] if c["title"] == "Other card")
        self.assertEqual([b["category"] for b in other["blocks"]], [None])

    def test_round_trip_restores_closed_and_open_categories(self):
        self._history()
        board = self._import(self._export())
        card = Card.objects.get(board=board, title="Waiting card")
        rows = list(CardBlock.objects.filter(card=card).order_by("blocked_at"))
        self.assertEqual([r.category for r in rows], ["internal", "external"])
        other = Card.objects.get(board=board, title="Other card")
        self.assertIsNone(CardBlock.objects.get(card=other).category)

    def test_history_off_still_restores_the_current_blocks_category(self):
        self._history()
        f = io.BytesIO(json.dumps(self._export()).encode())
        f.name = "board.json"
        resp = self.client.post(
            "/api/v1/boards/import/", {"file": f, "options": json.dumps({"history": False})}, format="multipart",
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, getattr(resp, "data", resp.content))
        card = Card.objects.get(board_id=resp.data["id"], title="Waiting card")
        row = CardBlock.objects.get(card=card)  # the closed block is history and is not restored
        self.assertEqual(row.category, BlockCategory.EXTERNAL)
        self.assertEqual(row.imported_from_username, "")

    def test_a_file_without_the_key_or_with_an_unknown_value_imports_uncategorized(self):
        self._history()
        payload = self._export()
        card = next(c for c in payload["cards"] if c["title"] == "Waiting card")
        del card["blocks"][0]["category"]
        card["blocks"][1]["category"] = "someday"
        board = self._import(payload)
        rows = CardBlock.objects.filter(card__board=board, card__title="Waiting card")
        self.assertEqual([r.category for r in rows], [None, None])


class ExcludeExternalBlocksTests(FlowFixture):

    def block(self, card, start, end=None, category=None, reason="Customer"):
        if end is None:
            Card.objects.filter(pk=card.pk).update(blocked_at=self.ago(start), blocked_reason=reason)
        return CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, column_name="Doing", column_uid=self.doing.uid,
            reason=reason, blocked_at=self.ago(start), unblocked_at=self.ago(end) if end is not None else None,
            category=category,
        )

    def excluding(self, flow=None):
        return dataclasses.replace(flow or self.flow(), exclude_external_blocks=True)

    def attention(self, flow):
        return {i["card_uid"]: i for i in fm.needs_attention(flow, self.last(30), stalled_days=90)["items"]}

    def test_off_by_default_every_category_counts(self):
        self.assertFalse(self.flow().exclude_external_blocks)
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 20, 10, category="external")
        self.assertEqual(fm.blocked_summary(self.flow(), self.last(30))["total"]["days"], 10)

    def test_only_external_leaves_blocked_time_and_reasons(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 25, 22, category=None, reason="Unsorted")
        self.block(card, 20, 18, category="internal", reason="Review")
        self.block(card, 15, 5, category="external", reason="Acquisition")
        summary = fm.blocked_summary(self.excluding(), self.last(30))
        self.assertEqual(summary["total"], {"days": 5, "blocks": 2})
        self.assertEqual({r["reason"] for r in summary["reasons"]}, {"Unsorted", "Review"})
        self.assertEqual(fm.blocked_summary(self.flow(), self.last(30))["total"]["blocks"], 3)

    def test_wip_age_blocked_days_drop_and_elapsed_age_does_not_move(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 20, 10, category="external")
        self.block(card, 8, 6, category="internal")
        plain = {s["card_uid"]: s for s in fm.age(self.flow(), self.last(30))["samples"]}[card.uid]
        excl = {s["card_uid"]: s for s in fm.age(self.excluding(), self.last(30))["samples"]}[card.uid]
        self.assertEqual((plain["value_days"], plain["blocked_days"]), (30, 12))
        self.assertEqual((excl["value_days"], excl["blocked_days"]), (30, 2))

    def test_cycle_time_is_unchanged(self):
        card = self.path(self.backlog, 40, self.doing, 30, self.done, 5)
        self.block(card, 20, 10, category="external")
        self.assertEqual(
            fm.cycle_time(self.excluding(), self.last(30))["percentiles"],
            fm.cycle_time(self.flow(), self.last(30))["percentiles"],
        )

    def test_swimlane_blocked_share_leaves_external_out(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 20, 10, category="external")
        lanes = list(self.board.swimlanes.all())
        share = lambda flow: {r["id"]: r["blocked_share"] for r in fm.swimlane_comparison(flow, self.last(30), lanes)["swimlanes"]}  # noqa: E731
        self.assertGreater(share(self.flow())[card.swimlane_id], 0)
        self.assertEqual(share(self.excluding())[card.swimlane_id], 0)

    def test_an_external_block_alone_no_longer_lists_a_card_as_blocked(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 3, category="external")
        self.assertEqual(self.attention(self.flow())[card.uid]["reasons"], ["blocked"])
        self.assertNotIn(card.uid, self.attention(self.excluding()))

    def test_internal_and_uncategorized_blocks_still_list_the_card(self):
        internal = self.path(self.backlog, 40, self.doing, 30)
        unsorted = self.path(self.backlog, 40, self.doing, 30)
        self.block(internal, 3, category="internal")
        self.block(unsorted, 3, category=None)
        items = self.attention(self.excluding())
        self.assertEqual(items[internal.uid]["reasons"], ["blocked"])
        self.assertEqual(items[unsorted.uid]["reasons"], ["blocked"])

    def test_stalled_and_past_p85_still_apply_to_an_externally_blocked_card(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 3, category="external")
        items = {i["card_uid"]: i for i in fm.needs_attention(self.excluding(), self.last(30), stalled_days=7)["items"]}
        self.assertEqual(items[card.uid]["reasons"], ["stalled"])
        self.assertIsNone(items[card.uid]["block_reason"])

    def test_a_relation_block_keeps_the_reason_beside_an_external_one(self):
        card = self.path(self.backlog, 40, self.doing, 30)
        blocker = self.path(self.backlog, 40, self.doing, 30)
        self.block(card, 3, category="external")
        CardRelation.objects.create(from_card=blocker, to_card=card, relation_type=CardRelation.Type.BLOCKS)
        self.assertEqual(self.attention(self.excluding())[card.uid]["reasons"], ["blocked"])


class ExcludeExternalBlocksApiTests(FlowFixture):
    """The query parameter reaches every blocked figure; absent and false are today's behavior."""

    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        card = self.path(self.backlog, 40, self.doing, 30)
        Card.objects.filter(pk=card.pk).update(blocked_at=self.ago(5), blocked_reason="Acquisition")
        CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, column_name="Doing", column_uid=self.doing.uid,
            reason="Acquisition", blocked_at=self.ago(5), category=BlockCategory.EXTERNAL,
        )
        # Not ``self.card``: that name is FlowFixture's card factory, used by ``path``.
        self.blocked_card = card

    def get(self, endpoint, query=""):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/{endpoint}/{query}")
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        return resp.data

    def test_blocked_endpoint(self):
        self.assertEqual(self.get("metrics/blocked")["total"]["blocks"], 1)
        self.assertEqual(self.get("metrics/blocked", "?exclude_external_blocks=false")["total"]["blocks"], 1)
        self.assertEqual(self.get("metrics/blocked", "?exclude_external_blocks=true")["total"]["blocks"], 0)

    def test_overview_and_attention_endpoints(self):
        overview = self.get("metrics/overview", "?exclude_external_blocks=true")
        self.assertEqual(overview["blocked"]["total"]["blocks"], 0)
        reasons = lambda payload: {i["card_uid"]: i["reasons"] for i in payload["items"]}.get(self.blocked_card.uid, [])  # noqa: E731
        # Still listed as stalled (30 days in Doing), never as blocked.
        self.assertNotIn("blocked", reasons(overview["attention"]))
        attention = self.get("metrics/attention", "?exclude_external_blocks=true")
        self.assertEqual(reasons(attention), reasons(overview["attention"]))
        self.assertIn("blocked", reasons(self.get("metrics/attention")))

    def test_wip_age_and_heatmap_endpoints(self):
        sample = self.get("metrics/wip-age", "?exclude_external_blocks=true")["samples"][0]
        self.assertEqual(sample["blocked_days"], 0)
        self.assertGreater(self.get("metrics/wip-age")["samples"][0]["blocked_days"], 0)
        heat_on = self.get("analytics", "?exclude_external_blocks=true")
        heat_off = self.get("analytics")
        self.assertNotEqual(heat_on["blocked"], heat_off["blocked"])

    def _external_block(self, card, days_ago=5):
        Card.objects.filter(pk=card.pk).update(blocked_at=self.ago(days_ago), blocked_reason="Acquisition")
        CardBlock.objects.create(
            card=card, board=self.board, column=self.doing, column_name="Doing", column_uid=self.doing.uid,
            reason="Acquisition", blocked_at=self.ago(days_ago), category=BlockCategory.EXTERNAL,
        )

    def test_the_option_adds_no_queries_per_card(self):
        """The exclusion is a filter on the block read and two set queries, never a read per card.

        Same shape as ``test_pre_buffer_seed_adds_no_queries_per_card``: one
        External-blocked card, then four more, and the count must not move on
        any endpoint the option reaches.
        """
        endpoints = ["analytics", "metrics/overview", "metrics/attention", "metrics/wip-age", "metrics/blocked"]
        query = "?exclude_external_blocks=true"

        def counts():
            out = {}
            for endpoint in endpoints:
                with CaptureQueriesContext(connection) as ctx:
                    self.get(endpoint, query)
                out[endpoint] = len(ctx)
            return out

        counts()  # warm per-process caches (SiteSetting and the like) so they do not skew the first read
        one = counts()
        for _ in range(4):
            self._external_block(self.path(self.backlog, 40, self.doing, 30))
        self.assertEqual(one, counts())

    def test_an_invalid_value_is_400(self):
        resp = self.client.get(f"/api/v1/boards/{self.board.id}/metrics/blocked/?exclude_external_blocks=maybe")
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(resp.data["code"], "invalid_query_param")

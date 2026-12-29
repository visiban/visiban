"""MCP flow metrics with a commitment point, and blocked ``reason_count`` (#2788 d, e).

``board_flow_metrics`` reads the same flow service as REST, so a board's
commitment point (#2050) must move its cycle time and age exactly as it moves
``metrics/cycle-time``; nothing pinned that through the MCP path before.
"""
import pytest
from django.conf import settings

if not settings.MCP_SERVER_ENABLED:  # pragma: no cover - exercised only in the flagged CI job
    pytest.skip(
        "MCP server disabled; set MCP_SERVER_ENABLED=true to run these.",
        allow_module_level=True,
    )

from rest_framework.test import APIClient

from boards.models import Board, CardBlock
from boards.services import flow_metrics

from .test_mcp_flow import McpFlowFixture


class McpCommitmentPointTests(McpFlowFixture):
    def seed(self):
        # Seven cards: 10 days in progress by the default rule, 5 from Review.
        for _ in range(7):
            self.path(self.backlog, 30, self.doing, 20, self.review, 15, self.done, 10)
        # One reopened card back in Review since 4 days ago (committed at 25).
        self.path(self.backlog, 30, self.review, 25, self.done, 20, self.review, 4)

    def test_cycle_time_follows_the_commitment_point_like_rest(self):
        self.seed()
        before = self.call("board_flow_metrics", board_id=self.board.id)["cycle_time"]
        Board.objects.filter(pk=self.board.pk).update(commitment_column_uid=self.review.uid)
        after = self.call("board_flow_metrics", board_id=self.board.id)["cycle_time"]
        self.assertEqual(after["definition"], flow_metrics.COMMITMENT_DEFINITIONS["cycle_time"])
        # The reopened card completed once, 5 days after committing: eight samples.
        self.assertEqual((before["sample_size"], after["sample_size"]), (8, 8))
        self.assertEqual(after["percentiles"]["p50"], 5)
        self.assertGreater(before["percentiles"]["p50"], after["percentiles"]["p50"])
        client = APIClient()
        client.force_authenticate(self.user)
        rest = client.get(f"/api/v1/boards/{self.board.id}/metrics/cycle-time/", {"days": 90}).json()
        self.assertEqual(after["percentiles"], rest["percentiles"])
        self.assertEqual(after["sample_size"], rest["sample_size"])


class McpBlockedReasonCountTests(McpFlowFixture):
    def test_blocked_reports_the_count_before_the_cut(self):
        card = self.path(self.backlog, 20, self.doing, 15)
        for n in range(flow_metrics.TOP_BLOCK_REASONS + 2):
            CardBlock.objects.create(
                card=card, board=self.board, column=self.doing, reason=f"Reason {n}",
                blocked_at=self.ago(10 - n * 0.1), unblocked_at=self.ago(9.95 - n * 0.1),
            )
        blocked = self.call("board_flow_metrics", board_id=self.board.id)["blocked_summary"]
        self.assertEqual(len(blocked["reasons"]), flow_metrics.TOP_BLOCK_REASONS)
        self.assertEqual(blocked["reason_count"], flow_metrics.TOP_BLOCK_REASONS + 2)

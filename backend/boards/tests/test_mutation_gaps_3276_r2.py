"""Exact values the 2026-12-25 weekly mutation run showed no listed test held (#3276).

``set_block_until`` (#1842) and ``set_dimension_plan`` (#3479) in
``services/cards.py``. The other survivors of that run are killed by existing
suites that are now listed in ``mutmut_config.py``.
"""
import datetime

from django.utils import timezone
from rest_framework import status

from boards import hooks
from boards.models import BoardMembership, Card, CardActivity, CardDimensionPlan
from boards.services import cards as card_services
from boards.tests.conftest import _make_membership, _make_user
from boards.tests.test_card_blocked_state import _BlockTestBase
from boards.tests.test_dimension_plans_1922 import _Base


class BlockUntilExactValueTests(_BlockTestBase):

    def setUp(self):
        super().setUp()
        self.assertEqual(self._block().status_code, status.HTTP_200_OK)
        self.until = timezone.localdate() + datetime.timedelta(days=5)

    def set_until(self, until, **kwargs):
        return card_services.set_block_until(
            actor=self.owner, board=self.board, card_id=self.card.pk, until=until,
            render=lambda card: {"id": card.pk}, **kwargs,
        )

    def test_a_service_call_without_a_reason_records_an_empty_one(self):
        self.set_until(self.until)
        row = CardActivity.objects.get(card=self.card, event_type=CardActivity.EventType.BLOCK_UNTIL_CHANGED)
        self.assertEqual(row.item_text, "")

    def test_a_change_calls_the_card_updated_hook(self):
        calls = []
        handler = lambda *args: calls.append(args)  # noqa: E731
        hooks.CARD_MUTATION_HOOKS.append(handler)
        self.addCleanup(hooks.CARD_MUTATION_HOOKS.remove, handler)
        with self.captureOnCommitCallbacks(execute=True):
            self.set_until(self.until)
        self.assertEqual(calls, [("card.updated", self.card.pk, self.board.pk, self.owner.pk)])

    def test_a_member_is_told_why_another_users_card_is_refused(self):
        member = _make_user("member3276r2")
        _make_membership(self.board, member, BoardMembership.Role.MEMBER)
        self.client.force_authenticate(member)
        resp = self.client.put(self._url(self.card, "block/until"), {"until": None}, format="json")
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(str(resp.data["detail"]), "You can only change blocks on cards you created.")


class EmptyDimensionPlanPatchTests(_Base):

    def test_an_empty_patch_on_a_card_with_no_plan_writes_nothing(self):
        before = Card.objects.get(pk=self.card.pk).version
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.patch(self.url(), {}, format="json")
        self.assertEqual((resp.status_code, resp.data["version"]), (200, before))
        self.assertEqual(Card.objects.get(pk=self.card.pk).version, before)
        self.assertFalse(CardDimensionPlan.all_objects.exists())
        self.broadcast.assert_not_called()

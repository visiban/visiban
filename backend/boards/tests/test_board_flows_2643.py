"""Upstream/downstream board pairs for the nav drawer and switcher (#2643).

Derived from card links on every read, never stored (#2207). The rule under
test is Rule 8: a board the viewer cannot open contributes nothing, not a
name, an id or a count, so every case below asserts on the whole response.
"""

import json

from django.contrib.auth.models import AnonymousUser
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import BoardMembership, CardParentLink
from boards.services import card_links
from boards.tests.conftest import _make_card, _make_user
from boards.tests.test_card_parent_links import _board_with_card

Role = BoardMembership.Role
URL = "/api/v1/boards/flows/"


class BoardFlowsTests(TestCase):
    def setUp(self):
        self.owner = _make_user("fl2643_owner")
        self.sales, self.deal = _board_with_card(self.owner, parent_tier=True, name="Sales", title="Deal")
        self.onboard, self.task = _board_with_card(self.owner, parent_tier=False, name="Onboarding", title="Task")
        self.hidden, self.secret = _board_with_card(self.owner, parent_tier=False, name="SECRET-B", title="S")
        CardParentLink.objects.create(parent=self.deal, child=self.task)
        CardParentLink.objects.create(parent=self.deal, child=self.secret)
        self.viewer = _make_user("fl2643_viewer")
        for board in (self.sales, self.onboard):
            BoardMembership.objects.create(board=board, user=self.viewer, role=Role.VIEWER)

    def _raw(self, user):
        client = APIClient()
        client.force_authenticate(user)
        res = client.get(URL)
        self.assertEqual(res.status_code, 200, res.content)
        return res.content.decode()

    def _get(self, user):
        client = APIClient()
        client.force_authenticate(user)
        res = client.get(URL)
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()

    def test_pairs_with_a_hidden_end_are_absent_not_counted(self):
        body = self._get(self.viewer)
        self.assertEqual(body, {"links": [{"upstream": self.sales.pk, "downstream": self.onboard.pk}]})
        # Nothing of the hidden board reaches the response, not even its id.
        self.assertNotIn(str(self.hidden.pk), {str(v) for link in body["links"] for v in link.values()})
        # The serialized JSON of the response, not just its link values: a leaked name or id anywhere fails.
        self.assertNotIn("SECRET-B", self._raw(self.viewer))

    def test_non_member_response_never_carries_the_hidden_board(self):
        """An authenticated user who can open none of the boards gets no trace of any of them."""
        raw = self._raw(_make_user("fl2643_outsider"))
        for needle in ("SECRET-B", "Sales", "Onboarding"):
            self.assertNotIn(needle, raw)
        self.assertEqual(json.loads(raw), {"links": []})

    def test_non_member_of_every_board_sees_no_pairs(self):
        self.assertEqual(self._get(_make_user("fl2643_stranger")), {"links": []})

    def test_member_of_only_the_child_board_sees_nothing(self):
        child_only = _make_user("fl2643_child_only")
        BoardMembership.objects.create(board=self.onboard, user=child_only, role=Role.ADMIN)
        self.assertEqual(self._get(child_only), {"links": []})

    def test_visibility_matches_get_board_roles_for_every_rung(self):
        """Group inheritance flows down only, and a stored role outside the enum
        grants nothing (#1112, #1721): the pairs follow ``get_board_roles``."""
        from boards.models import Board
        from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles
        from groups.models import Group, GroupMembership

        top = Group.objects.create(name="Top 2643", owner=self.owner)
        sub = Group.objects.create(name="Sub 2643", owner=self.owner, parent=top)
        Board.objects.filter(pk__in=[self.sales.pk, self.onboard.pk]).update(group=sub)

        inherited = _make_user("fl2643_inherited")
        GroupMembership.objects.create(group=top, user=inherited, role=GroupMembership.Role.MEMBER)
        # A member of a subgroup gets nothing from boards in its ancestors.
        upward = _make_user("fl2643_upward")
        Board.objects.filter(pk=self.sales.pk).update(group=top)
        GroupMembership.objects.create(group=sub, user=upward, role=GroupMembership.Role.MEMBER)
        # An invalid stored role on one end blocks inheritance there too.
        invalid = _make_user("fl2643_invalid")
        GroupMembership.objects.create(group=top, user=invalid, role=GroupMembership.Role.MEMBER)
        BoardMembership.objects.create(board=self.onboard, user=invalid, role="bogus_role")

        pair = [{"upstream": self.sales.pk, "downstream": self.onboard.pk}]
        self.assertEqual(self._get(inherited)["links"], pair)
        self.assertEqual(self._get(upward)["links"], [])
        self.assertEqual(self._get(invalid)["links"], [])
        boards = list(Board.objects.select_related(GROUP_ANCESTOR_SELECT_RELATED).filter(pk__in=[self.sales.pk, self.onboard.pk]))
        for user, expected in ((inherited, pair), (upward, []), (invalid, [])):
            roles = get_board_roles(user, boards)
            both = roles[self.sales.pk] is not None and roles[self.onboard.pk] is not None
            self.assertEqual(both, bool(expected), user.username)

    def test_site_admin_sees_every_pair(self):
        admin = _make_user("fl2643_admin")
        admin.can_access_all_content = True
        admin.save(update_fields=["can_access_all_content"])
        pairs = {(p["upstream"], p["downstream"]) for p in self._get(admin)["links"]}
        self.assertEqual(pairs, {(self.sales.pk, self.onboard.pk), (self.sales.pk, self.hidden.pk)})

    def test_owner_sees_both_pairs_once_however_many_links(self):
        # A second linked pair on the same two boards is still one pair.
        extra = _make_card(self.task.column, self.task.swimlane, title="Task 2")
        CardParentLink.objects.create(parent=self.deal, child=extra)
        self.assertEqual(len(self._get(self.owner)["links"]), 2)

    def test_archived_parent_or_child_ends_the_pair(self):
        CardParentLink.objects.filter(child=self.secret).delete()
        self.task.archived_at = timezone.now()
        self.task.save(update_fields=["archived_at"])
        self.assertEqual(self._get(self.owner), {"links": []})
        self.task.archived_at = None
        self.task.save(update_fields=["archived_at"])
        self.deal.archived_at = timezone.now()
        self.deal.save(update_fields=["archived_at"])
        self.assertEqual(self._get(self.owner), {"links": []})

    def test_same_board_link_is_not_a_pair(self):
        CardParentLink.objects.all().delete()
        sibling = _make_card(self.deal.column, self.deal.swimlane, title="Same board")
        CardParentLink.objects.create(parent=self.deal, child=sibling)
        self.assertEqual(self._get(self.owner), {"links": []})

    def test_one_child_board_under_several_upstream_boards_and_cycles(self):
        CardParentLink.objects.filter(child=self.secret).delete()
        ops, ops_card = _board_with_card(self.owner, parent_tier=True, name="Ops", title="Ops parent")
        task2 = _make_card(self.task.column, self.task.swimlane, title="Task 2")
        CardParentLink.objects.create(parent=ops_card, child=task2)
        # Cycle: a parent on Onboarding with a child on Sales.
        back_parent = _make_card(self.task.column, self.task.swimlane, title="Back")
        back_child = _make_card(self.deal.column, self.deal.swimlane, title="Back child")
        CardParentLink.objects.create(parent=back_parent, child=back_child)
        pairs = {(p["upstream"], p["downstream"]) for p in self._get(self.owner)["links"]}
        self.assertEqual(pairs, {
            (self.sales.pk, self.onboard.pk), (ops.pk, self.onboard.pk), (self.onboard.pk, self.sales.pk),
        })

    def test_query_count_does_not_grow_with_boards_or_links(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                card_links.board_flows_for_viewer(self.viewer)
            return len(ctx.captured_queries)

        before = count()
        for i in range(5):
            board, parent = _board_with_card(self.owner, parent_tier=True, name=f"Up {i}", title="P")
            BoardMembership.objects.create(board=board, user=self.viewer, role=Role.VIEWER)
            child = _make_card(self.task.column, self.task.swimlane, title=f"C {i}")
            CardParentLink.objects.create(parent=parent, child=child)
        self.assertEqual(count(), before)
        self.assertEqual(len(card_links.board_flows_for_viewer(self.viewer)), 6)


class BoardFlowsAbsentInputTests(TestCase):
    """#1075: the guard denies when its subject is absent, never passes."""

    def setUp(self):
        owner = _make_user("fl2643_abs_owner")
        _, parent = _board_with_card(owner, parent_tier=True, name="A", title="P")
        _, child = _board_with_card(owner, parent_tier=False, name="B", title="C")
        CardParentLink.objects.create(parent=parent, child=child)

    def test_no_user_fails_closed(self):
        self.assertEqual(card_links.board_flows_for_viewer(None), [])

    def test_anonymous_user_fails_closed(self):
        self.assertEqual(card_links.board_flows_for_viewer(AnonymousUser()), [])

    def test_unauthenticated_request_is_refused(self):
        self.assertIn(APIClient().get(URL).status_code, (401, 403))


class BoardFlowsSchemaTests(TestCase):
    def test_schema_publishes_the_links_envelope_not_a_page(self):
        import contextlib
        import io

        from drf_spectacular.generators import SchemaGenerator

        with contextlib.redirect_stderr(io.StringIO()):
            schema = SchemaGenerator().get_schema(request=None, public=True)
        body = schema["paths"]["/api/v1/boards/flows/"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        component = schema["components"]["schemas"][body["$ref"].rsplit("/", 1)[-1]]
        self.assertEqual(set(component["properties"]), {"links"})

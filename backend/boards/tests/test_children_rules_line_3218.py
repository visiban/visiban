"""The children reads carry each child-board column's rules line inputs (#3218).

The Children tab's Move dialog and Children mode's (one popover, two hosts)
show the same rules line as every other Move list ("Needs Design link · WIP
limit 5 · Stale after 14 days"). Both reads now send what ``columnRulesLine``
needs: each column's ``entry_requirements`` and
``effective_staleness_threshold_days``, and the board's
``entry_requirement_fields`` (uid and name of the fields those requirements
name). They must equal what the child board's own ``/full/`` read says, and
must never reach a viewer who cannot open the child board.
"""

from django.contrib.auth.models import AnonymousUser
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import BoardMembership, CardParentLink, ColumnEntryRequirement, CustomFieldDefinition
from boards.services.card_links import children_for_viewer
from boards.services.children_view import children_view_for_viewer
from boards.tests.conftest import _make_card, _make_column
from boards.tests.test_children_view_2370 import _ViewFixture

Role = BoardMembership.Role

#: Planted on the board the viewer cannot open; never a pure digit string (#2866).
HIDDEN_FIELD = "Budget SECRET-H 7319.58"


class ChildrenRulesLineTests(_ViewFixture, TestCase):
    #: What the line reads from a column, on every read that draws it.
    RULE_KEYS = ("entry_enforcement", "entry_requirements", "effective_staleness_threshold_days")

    def setUp(self):
        self._setup_view()
        c = self.cboard
        self.design = CustomFieldDefinition.objects.create(board=c, name="Design link", field_type="text", position=0)
        # A field no requirement names: never listed.
        CustomFieldDefinition.objects.create(board=c, name="Unrelated field", field_type="text", position=1)
        ColumnEntryRequirement.objects.create(column=self.col_doing, field_definition=self.design, operator="filled")
        self.col_doing.staleness_threshold_days = 14
        self.col_doing.wip_limit = 5
        self.col_doing.entry_enforcement = "block"
        self.col_doing.save(update_fields=["staleness_threshold_days", "wip_limit", "entry_enforcement"])
        self.col_c.never_stale = True
        self.col_c.save(update_fields=["never_stale"])
        c.staleness_threshold_days = 9
        c.save(update_fields=["staleness_threshold_days"])
        # The board nobody but the owner can open has rules of its own.
        hidden_field = CustomFieldDefinition.objects.create(
            board=self.hboard, name=HIDDEN_FIELD, field_type="text", position=0,
        )
        ColumnEntryRequirement.objects.create(column=self.hcol2, field_definition=hidden_field, operator="filled")
        self.viewer = self._user("rl_viewer", parent_role=Role.VIEWER, child_role=Role.VIEWER)
        self.children_url = f"/api/v1/boards/{self.pboard.pk}/cards/{self.parent.pk}/children/"

    def _board_columns(self, user):
        """The child board's own read: what every other Move list draws from."""
        body = self._client(user).get(f"/api/v1/boards/{self.cboard.pk}/full/").json()
        return {
            col["id"]: tuple(col[key] for key in self.RULE_KEYS)
            for col in body["columns"]
        }

    def _assert_matches_board_read(self, board):
        expected = self._board_columns(self.viewer)
        got = {col["id"]: tuple(col[key] for key in self.RULE_KEYS) for col in board["columns"]}
        self.assertEqual(got, expected)
        by_id = {col["id"]: col for col in board["columns"]}
        self.assertEqual(by_id[self.col_doing.pk]["effective_staleness_threshold_days"], 14)
        self.assertIsNone(by_id[self.col_c.pk]["effective_staleness_threshold_days"])  # never stale
        self.assertIsNone(by_id[self.col_done.pk]["effective_staleness_threshold_days"])  # done
        self.assertEqual(
            [r["field_uid"] for r in by_id[self.col_doing.pk]["entry_requirements"]], [self.design.uid],
        )
        self.assertEqual(board["entry_requirement_fields"], [{"uid": self.design.uid, "name": "Design link"}])

    def test_children_read_matches_the_child_boards_own_read(self):
        body = self._client(self.viewer).get(self.children_url).json()
        self._assert_matches_board_read(body["board"])

    def test_children_view_matches_the_child_boards_own_read(self):
        body = self._view(self.viewer)
        (board,) = [b for b in body["child_boards"] if b["id"] == self.cboard.pk]
        self._assert_matches_board_read(board)

    def test_both_reads_say_when_the_requirements_are_off(self):
        # #3520: a column whose requirements are off keeps the rows, so the rows alone
        # cannot tell the Move dialog whether the column asks for anything.
        for mode in ("warn", "block", "hard", None):
            with self.subTest(mode=mode):
                self.col_doing.entry_enforcement = mode
                self.col_doing.save(update_fields=["entry_enforcement"])
                (view_board,) = [b for b in self._view(self.viewer)["child_boards"] if b["id"] == self.cboard.pk]
                for board in (self._client(self.viewer).get(self.children_url).json()["board"], view_board):
                    self._assert_matches_board_read(board)
                    col = next(c for c in board["columns"] if c["id"] == self.col_doing.pk)
                    self.assertEqual(col["entry_enforcement"], mode)
                    self.assertEqual(len(col["entry_requirements"]), 1)

    def test_board_default_threshold_is_resolved_on_the_server(self):
        # A column with no days of its own follows the child board's default.
        follower = _make_column(self.cboard, name="Review", order=7)
        body = self._client(self.viewer).get(self.children_url).json()
        col = next(c for c in body["board"]["columns"] if c["id"] == follower.pk)
        self.assertEqual(col["effective_staleness_threshold_days"], 9)
        self.assertEqual(col["entry_requirements"], [])

    def test_a_board_the_viewer_cannot_open_sends_no_rules(self):
        # The locked row's child board: count only, so no field name, requirement or threshold.
        res = self._get(self.viewer)
        self.assertNotIn(HIDDEN_FIELD, res.content.decode())
        self.assertNotIn(self.hboard.pk, [b["id"] for b in res.json()["child_boards"]])
        res = self._client(self.viewer).get(f"/api/v1/boards/{self.pboard.pk}/cards/{self.locked_parent.pk}/children/")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertNotIn("board", res.json())
        self.assertNotIn(HIDDEN_FIELD, res.content.decode())

    def test_absent_viewer_gets_no_rules(self):
        # #1075: no viewer resolves no role, so neither read sends a child board.
        out = children_for_viewer(self.locked_parent, None)
        self.assertNotIn("board", out)
        out = children_for_viewer(self.parent, None)
        self.assertNotIn("board", out)
        view = children_view_for_viewer(self.pboard, None)
        self.assertEqual(view["child_boards"], [])
        self.assertNotIn(HIDDEN_FIELD, repr(view))
        # An anonymous user is absent too.
        self.assertNotIn("board", children_for_viewer(self.parent, AnonymousUser()))
        self.assertEqual(children_view_for_viewer(self.pboard, AnonymousUser())["child_boards"], [])

    def test_rules_cost_one_query_whatever_the_columns(self):
        def counts():
            with CaptureQueriesContext(connection) as card_ctx:
                self._client(self.viewer).get(self.children_url)
            with CaptureQueriesContext(connection) as view_ctx:
                self._view(self.viewer)
            return len(card_ctx), len(view_ctx)

        before = counts()
        for i in range(4):
            col = _make_column(self.cboard, name=f"Extra {i}", order=20 + i)
            field = CustomFieldDefinition.objects.create(
                board=self.cboard, name=f"F{i}", field_type="text", position=10 + i,
            )
            ColumnEntryRequirement.objects.create(column=col, field_definition=field, operator="filled")
            col.staleness_threshold_days = 3 + i
            col.save(update_fields=["staleness_threshold_days"])
            CardParentLink.objects.create(
                parent=self.parent, child=_make_card(col, self.lane_c, title=f"rl{i}"), created_by=self.owner,
            )
        self.assertEqual(counts(), before)

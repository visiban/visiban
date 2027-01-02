"""Child-board edits that change what Children mode shows ping the parent board (#2654).

Children mode (``GET /boards/{id}/children-view/``) shows each child's title
and assignee and each child board's name, WIP enforcement and columns (name,
color, WIP limit, order). Before #2654 none of those edits reached the parent
board. Now:

- a child's title or assignee edit sends ``card.children_changed
  {parent_id}`` to the parent's board, once per parent, and no sibling ping;
- a child board's name or WIP enforcement edit, and a column's create,
  name, color or WIP limit edit, reorder or delete, sends ONE
  ``card.children_bulk_changed {"parent_ids": []}`` per parent board;

each on commit, ids only (no title, name or board id), and never to a board
with no parent linked to the edited board. Column card counts moved by
cards with no parent are #2849's (``test_children_mode_pings_2849``).
"""
from unittest.mock import patch

from django.db import transaction

from accounts.models import SiteSetting
from boards import broadcast as _broadcast
from boards.models import Board, Card, Column, Swimlane
from boards.services import card_links
from boards.tests.test_planned_children_2371 import PATCH_BROADCAST, PlannedFixture, client_for

CHILDREN = _broadcast.EVT_CARD_CHILDREN_CHANGED
BULK = _broadcast.EVT_CARD_CHILDREN_BULK_CHANGED
SIBLINGS = _broadcast.EVT_CARD_PARENT_CHANGED


class _Fixture(PlannedFixture):
    def setUp(self):
        super().setUp()
        SiteSetting.get()  # warm the cache so the published frames are exact
        r = self.add_child()
        self.assertEqual(r.status_code, 201, r.content)
        self.child = Card.objects.get(pk=r.json()["id"])
        # A sibling, so a sibling ping would show if one were sent.
        self.assertEqual(self.add_child(title="Second").status_code, 201)
        # A parent board with no link to the child board: never pinged.
        self.other = Board.objects.create(name="Other", owner=self.owner, cards_can_have_children=True)
        self.loose = Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title="Loose")

    def sent(self, fn):
        """Run ``fn`` and return the ``(board_id, event, data)`` frames published on commit."""
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            r = fn()
            if r is not None:
                self.assertLess(r.status_code, 300, r.content)
        return [(c.args[0], c.args[1], c.args[2]) for c in bc.call_args_list]

    def only(self, frames, *events):
        return [f for f in frames if f[1] in events]


class ChildCardEditPingTests(_Fixture):
    def patch_card(self, card, body, user=None):
        return client_for(user or self.maya).patch(
            f"/api/v1/boards/{self.cboard.pk}/cards/{card.pk}/", body, format="json",
        )

    def test_title_edit_pings_the_parent_board_once_and_no_sibling(self):
        frames = self.sent(lambda: self.patch_card(self.child, {"title": "Renamed"}))
        self.assertEqual(self.only(frames, CHILDREN, BULK), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])
        self.assertEqual(self.only(frames, SIBLINGS), [])
        self.assertNotIn("Renamed", repr(self.only(frames, CHILDREN)))

    def test_assignee_edit_pings_the_parent_board_once(self):
        frames = self.sent(lambda: self.patch_card(self.child, {"assignee_id": self.maya.pk}))
        self.assertEqual(self.only(frames, CHILDREN, BULK), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])

    def test_title_and_assignee_in_one_write_ping_once(self):
        frames = self.sent(lambda: self.patch_card(self.child, {"title": "Both", "assignee_id": self.maya.pk}))
        self.assertEqual(self.only(frames, CHILDREN, BULK), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])

    def test_other_fields_unchanged_values_and_parentless_cards_ping_nothing(self):
        for card, body in (
            (self.child, {"description": "notes"}),
            (self.child, {"title": self.child.title}),
            (self.loose, {"title": "Loose 2"}),
        ):
            frames = self.sent(lambda: self.patch_card(card, body, user=self.owner))
            self.assertEqual(self.only(frames, CHILDREN, BULK), [], body)

    def test_bulk_shown_change_above_the_cap_sends_one_reload_frame_per_parent_board(self):
        # The command path (clear_viewer_assignees) passes many children at once.
        second = Card.objects.get(board=self.cboard, title="Second")
        ids = [self.child.pk, second.pk]
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            card_links.announce_child_shown_changed(ids, board=self.cboard, actor_id=None)
        below = [(c.args[0], c.args[1]) for c in bc.call_args_list]
        # Two children of ONE parent on one board: exactly one frame (the set() dedup).
        self.assertEqual(below, [(self.pboard.pk, CHILDREN)])
        with patch.object(card_links, "CONTAINER_RENAME_ID_CAP", 0), patch(PATCH_BROADCAST) as bc, \
                self.captureOnCommitCallbacks(execute=True):
            card_links.announce_child_shown_changed(ids, board=self.cboard, actor_id=None)
        self.assertEqual(
            [(c.args[0], c.args[1], c.args[2]) for c in bc.call_args_list],
            [(self.pboard.pk, BULK, {"parent_ids": [], "reload": True})],
        )

    def test_the_cap_is_per_parent_board(self):
        from boards.models import CardParentLink

        # pboard gets two linked parents (over a cap of 1); pboard2 gets one (under it).
        parent2 = Card.objects.create(
            board=self.pboard, column=self.parent.column, swimlane=self.parent.swimlane, title="P2",
        )
        pboard2 = Board.objects.create(name="Parents 2", owner=self.owner, cards_can_have_children=True)
        col2 = Column.objects.create(board=pboard2, name="P", position=0)
        lane2 = Swimlane.objects.create(board=pboard2, name="G", position=0)
        parent3 = Card.objects.create(board=pboard2, column=col2, swimlane=lane2, title="P3")
        kid2 = Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title="K2")
        kid3 = Card.objects.create(board=self.cboard, column=self.todo, swimlane=self.clane, title="K3")
        CardParentLink.objects.create(parent=parent2, child=kid2)
        CardParentLink.objects.create(parent=parent3, child=kid3)
        with patch.object(card_links, "CONTAINER_RENAME_ID_CAP", 1), patch(PATCH_BROADCAST) as bc, \
                self.captureOnCommitCallbacks(execute=True):
            card_links.announce_child_shown_changed(
                [self.child.pk, kid2.pk, kid3.pk], board=self.cboard, actor_id=None,
            )
        frames = sorted((c.args[0], c.args[1], repr(c.args[2])) for c in bc.call_args_list)
        self.assertEqual(frames, sorted([
            (self.pboard.pk, BULK, repr({"parent_ids": [], "reload": True})),
            (pboard2.pk, CHILDREN, repr({"parent_id": parent3.pk})),
        ]))

    def test_parent_tier_card_edit_reads_nothing(self):
        with self.assertNumQueries(0):
            card_links.announce_child_shown_changed([self.parent.pk], board=self.pboard, actor_id=None)

    def _rolled_back(self, fn):
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            try:
                with transaction.atomic():
                    fn()
                    raise RuntimeError("roll back")
            except RuntimeError:
                pass
        return bc

    def _committed(self, fn):
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            with transaction.atomic():
                fn()
        return bc

    def test_ping_waits_for_commit_and_a_rollback_sends_nothing(self):
        def fn():
            card_links.announce_child_shown_changed([self.child.pk], board=self.cboard, actor_id=None)
        self._rolled_back(fn).assert_not_called()
        # Positive control: the same write, committed, does send.
        self.assertEqual(self._committed(fn).call_count, 1)

    def test_board_ping_waits_for_commit_and_a_rollback_sends_nothing(self):
        def fn():
            card_links.announce_child_board_shown_changed(self.cboard, actor_id=None)
        self._rolled_back(fn).assert_not_called()
        self.assertEqual(self._committed(fn).call_count, 1)


class ChildBoardEditPingTests(_Fixture):
    def bulk_only(self, frames):
        return self.only(frames, CHILDREN, BULK)

    def expect_one_bulk(self, frames, msg=None):
        self.assertEqual(self.bulk_only(frames), [(self.pboard.pk, BULK, {"parent_ids": []})], msg)

    def test_board_name_and_wip_enforcement_edits_ping_each_parent_board_once(self):
        flip = {f: not getattr(self.cboard, f) for f in ("enforce_wip_limits", "enforce_wip_hard")}
        for body in ({"name": "Delivery 2"}, {"enforce_wip_limits": flip["enforce_wip_limits"]},
                     {"enforce_wip_hard": flip["enforce_wip_hard"]}):
            frames = self.sent(lambda: client_for(self.owner).patch(
                f"/api/v1/boards/{self.cboard.pk}/", body, format="json",
            ))
            self.expect_one_bulk(frames, body)
            self.assertNotIn("Delivery 2", repr(self.bulk_only(frames)))

    def test_board_description_edit_pings_nothing(self):
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/", {"description": "x"}, format="json",
        ))
        self.assertEqual(self.bulk_only(frames), [])

    def test_column_name_color_and_wip_edits_ping_each_parent_board_once(self):
        for body in ({"name": "Backlog"}, {"color": "#112233"}, {"wip_limit": 3}):
            frames = self.sent(lambda: client_for(self.owner).patch(
                f"/api/v1/boards/{self.cboard.pk}/columns/{self.doing.pk}/", body, format="json",
            ))
            self.expect_one_bulk(frames, body)

    def test_unchanged_column_values_ping_nothing(self):
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/columns/{self.doing.pk}/", {"name": self.doing.name}, format="json",
        ))
        self.assertEqual(self.bulk_only(frames), [])

    def test_done_flip_and_rename_in_one_write_is_still_one_frame(self):
        # The child sits in "To do"; flipping it done re-buckets the child, and
        # that rollup frame already re-reads Children mode, so no second frame.
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/columns/{self.todo.pk}/",
            {"name": "Queue", "is_done": True}, format="json",
        ))
        self.assertEqual(
            self.bulk_only(frames), [(self.pboard.pk, BULK, {"parent_ids": [self.parent.pk]})],
        )

    def test_done_flip_with_no_linked_child_sends_one_empty_list_frame(self):
        # "Doing" holds no linked child, so the rollup frame does not fire; Children
        # mode still shows is_done per column, so the shown-fields frame does.
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/columns/{self.doing.pk}/", {"is_done": True}, format="json",
        ))
        self.assertEqual(self.bulk_only(frames), [(self.pboard.pk, BULK, {"parent_ids": []})])

    def test_column_create_reorder_and_delete_ping_once_each(self):
        base = f"/api/v1/boards/{self.cboard.pk}/columns/"
        frames = self.sent(lambda: client_for(self.owner).post(base, {"name": "Review"}, format="json"))
        self.expect_one_bulk(frames, "create")
        review = Column.objects.get(board=self.cboard, name="Review")
        order = [self.todo.pk, review.pk, self.doing.pk]
        frames = self.sent(lambda: client_for(self.owner).post(f"{base}reorder/", {"order": order}, format="json"))
        self.expect_one_bulk(frames, "reorder")
        frames = self.sent(lambda: client_for(self.owner).delete(f"{base}{review.pk}/"))
        self.expect_one_bulk(frames, "delete")

    def test_a_board_with_no_linked_children_pings_nothing(self):
        lonely = Board.objects.create(name="Lonely", owner=self.owner)
        Swimlane.objects.create(board=lonely, name="L", position=0)
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{lonely.pk}/", {"name": "Lonely 2"}, format="json",
        ))
        self.assertEqual(self.bulk_only(frames), [])

    def test_parent_tier_reads_nothing_and_already_pinged_boards_are_skipped(self):
        with self.assertNumQueries(0):
            card_links.announce_child_board_shown_changed(self.pboard, actor_id=None)
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            card_links.announce_child_board_shown_changed(
                self.cboard, actor_id=None, already_pinged={self.pboard.pk},
            )
        bc.assert_not_called()

    def test_archived_children_and_parents_do_not_count(self):
        Card.objects.filter(board=self.cboard).update(archived_at=self.parent.created_at)
        with patch(PATCH_BROADCAST) as bc, self.captureOnCommitCallbacks(execute=True):
            card_links.announce_child_board_shown_changed(self.cboard, actor_id=None)
        bc.assert_not_called()


class RulesLinePingTests(_Fixture):
    """Every write that changes a child-board column's rules line pings the parent board (#3244).

    The Children Move dialog shows each column's rules line (#3218): its entry
    requirements by field name, its WIP limit and its stale rule. Each write
    below changes that line and sends ONE ids-free
    ``card.children_bulk_changed {"parent_ids": []}`` per parent board, on
    commit; the same write that changes nothing the line shows sends none.
    """

    def setUp(self):
        super().setUp()
        from boards.models import ColumnEntryRequirement, CustomFieldDefinition

        self.design = CustomFieldDefinition.objects.create(
            board=self.cboard, name="Design link", field_type="text", position=0,
        )
        self.loose_field = CustomFieldDefinition.objects.create(
            board=self.cboard, name="Unnamed by any rule", field_type="text", position=1,
        )
        ColumnEntryRequirement.objects.create(column=self.doing, field_definition=self.design, operator="filled")

    def bulk_only(self, frames):
        return self.only(frames, CHILDREN, BULK)

    def expect_one_bulk(self, frames, msg=None):
        self.assertEqual(self.bulk_only(frames), [(self.pboard.pk, BULK, {"parent_ids": []})], msg)

    def test_column_stale_rule_edits_ping_each_parent_board_once(self):
        for body in ({"staleness_threshold_days": 9}, {"never_stale": True}):
            frames = self.sent(lambda: client_for(self.owner).patch(
                f"/api/v1/boards/{self.cboard.pk}/columns/{self.doing.pk}/", body, format="json",
            ))
            self.expect_one_bulk(frames, body)

    def test_board_default_stale_threshold_edit_pings_each_parent_board_once(self):
        days = (self.cboard.staleness_threshold_days or 0) + 3
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/", {"staleness_threshold_days": days}, format="json",
        ))
        # expect_one_bulk pins the payload to exactly {"parent_ids": []}, so the edited
        # value cannot ride along. A bare str(days) assertNotIn would also match any
        # autoincrement id in the frame (#2866).
        self.expect_one_bulk(frames)

    def test_entry_requirements_put_pings_once_and_an_unchanged_put_pings_nothing(self):
        url = f"/api/v1/boards/{self.cboard.pk}/columns/{self.todo.pk}/entry-requirements/"
        body = {"requirements": [{"field_uid": self.design.uid, "operator": "filled"}]}
        frames = self.sent(lambda: client_for(self.owner).put(url, body, format="json"))
        self.expect_one_bulk(frames)
        # The same rows again change nothing the line shows.
        frames = self.sent(lambda: client_for(self.owner).put(url, body, format="json"))
        self.assertEqual(self.bulk_only(frames), [])

    def test_renaming_a_field_a_requirement_names_pings_once_and_no_name(self):
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/custom-fields/{self.design.pk}/", {"name": "Spec link"}, format="json",
        ))
        self.expect_one_bulk(frames)
        self.assertNotIn("Spec link", repr(self.bulk_only(frames)))

    def test_renaming_an_unnamed_field_or_keeping_the_name_pings_nothing(self):
        for field, body in (
            (self.loose_field, {"name": "Still unnamed"}),
            (self.design, {"name": self.design.name}),
        ):
            frames = self.sent(lambda: client_for(self.owner).patch(
                f"/api/v1/boards/{self.cboard.pk}/custom-fields/{field.pk}/", body, format="json",
            ))
            self.assertEqual(self.bulk_only(frames), [], body)

    def test_deleting_a_field_a_requirement_names_pings_once(self):
        frames = self.sent(lambda: client_for(self.owner).delete(
            f"/api/v1/boards/{self.cboard.pk}/custom-fields/{self.design.pk}/",
        ))
        self.expect_one_bulk(frames)

    def test_deleting_an_unnamed_field_pings_nothing(self):
        frames = self.sent(lambda: client_for(self.owner).delete(
            f"/api/v1/boards/{self.cboard.pk}/custom-fields/{self.loose_field.pk}/",
        ))
        self.assertEqual(self.bulk_only(frames), [])

    def test_renaming_a_field_set_pings_nothing(self):
        # The rules line never shows a set's name, so a rename changes nothing it shows.
        from boards.models import ColumnEntryRequirement, CustomFieldSet

        field_set = CustomFieldSet.objects.create(board=self.cboard, name="Qual")
        ColumnEntryRequirement.objects.create(column=self.todo, field_set=field_set, operator="set_complete")
        frames = self.sent(lambda: client_for(self.owner).patch(
            f"/api/v1/boards/{self.cboard.pk}/field-sets/{field_set.pk}/", {"name": "Qualified"}, format="json",
        ))
        self.assertEqual(self.bulk_only(frames), [])

    def test_deleting_a_field_set_a_requirement_names_pings_once(self):
        from boards.models import ColumnEntryRequirement, CustomFieldSet

        field_set = CustomFieldSet.objects.create(board=self.cboard, name="Qual")
        ColumnEntryRequirement.objects.create(column=self.todo, field_set=field_set, operator="set_complete")
        frames = self.sent(lambda: client_for(self.owner).delete(
            f"/api/v1/boards/{self.cboard.pk}/field-sets/{field_set.pk}/",
        ))
        self.expect_one_bulk(frames)


class WeightLimitSwitchPingTests(_Fixture):
    """The weight-limit switch to card counts writes column WIP limits (#3245)."""

    def _switch(self):
        return client_for(self.owner).post(
            f"/api/v1/boards/{self.cboard.pk}/weight-limits/", {"action": "card_counts"}, format="json",
        )

    def test_switch_that_changes_a_column_pings_each_parent_board_once(self):
        Board.objects.filter(pk=self.cboard.pk).update(enforce_weight_limits=True)
        Column.objects.filter(pk=self.todo.pk).update(weight_limit=6, wip_limit=None)
        frames = self.sent(self._switch)
        self.assertEqual(self.only(frames, CHILDREN, BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])

    def test_remove_action_pings_nothing(self):
        Board.objects.filter(pk=self.cboard.pk).update(enforce_weight_limits=True)
        Column.objects.filter(pk=self.todo.pk).update(weight_limit=6)
        frames = self.sent(lambda: client_for(self.owner).post(
            f"/api/v1/boards/{self.cboard.pk}/weight-limits/", {"action": "remove"}, format="json",
        ))
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])

    def test_switch_that_changes_no_column_pings_nothing(self):
        Board.objects.filter(pk=self.cboard.pk).update(enforce_weight_limits=True)
        Column.objects.filter(board=self.cboard).update(weight_limit=None)
        Swimlane.objects.filter(pk=self.clane.pk).update(weight_limit=6)
        frames = self.sent(self._switch)
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])


class AdminChildShownPingTests(_Fixture):
    """The Django admin's card and column saves ping as the REST writes do (#2654)."""

    def setUp(self):
        from django.contrib import admin as django_admin
        from django.test import RequestFactory

        super().setUp()
        self.site = django_admin.site
        type(self.owner).objects.filter(pk=self.owner.pk).update(is_staff=True, is_superuser=True)
        self.request = RequestFactory().post("/")
        self.request.user = self.owner

    def admin_save(self, admin_cls, model, obj, changed, change=True):
        class _Form:
            changed_data = changed

        def run():
            with transaction.atomic():
                admin_cls(model, self.site).save_model(self.request, obj, _Form(), change)
        return self.sent(run)

    def test_card_admin_title_edit_pings_the_parent_board(self):
        from boards.admin import CardAdmin

        card = Card.objects.get(pk=self.child.pk)
        card.title = "Admin renamed"
        frames = self.admin_save(CardAdmin, Card, card, ["title"])
        self.assertEqual(self.only(frames, CHILDREN), [(self.pboard.pk, CHILDREN, {"parent_id": self.parent.pk})])

    def test_card_admin_description_edit_pings_nothing(self):
        from boards.admin import CardAdmin

        card = Card.objects.get(pk=self.child.pk)
        card.description = "x"
        frames = self.admin_save(CardAdmin, Card, card, ["description"])
        self.assertEqual(self.only(frames, CHILDREN, BULK), [])

    def test_column_admin_rename_pings_once_and_other_fields_nothing(self):
        from boards.admin import ColumnAdmin

        col = Column.objects.get(pk=self.doing.pk)
        col.name = "Doing 2"
        frames = self.admin_save(ColumnAdmin, Column, col, ["name"])
        self.assertEqual(self.only(frames, BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])
        col = Column.objects.get(pk=self.doing.pk)
        frames = self.admin_save(ColumnAdmin, Column, col, ["allow_card_creation"])
        self.assertEqual(self.only(frames, BULK), [])

    def test_column_admin_stale_rule_edits_ping_once(self):
        """#3244: the column's stale rule shows on the Children Move dialog's rules line."""
        from boards.admin import ColumnAdmin

        for field, value in (("staleness_threshold_days", 11), ("never_stale", True)):
            col = Column.objects.get(pk=self.doing.pk)
            setattr(col, field, value)
            frames = self.admin_save(ColumnAdmin, Column, col, [field])
            self.assertEqual(self.only(frames, BULK), [(self.pboard.pk, BULK, {"parent_ids": []})], field)

    def test_board_admin_stale_threshold_edit_pings_once(self):
        """#3244: the board's default stale threshold feeds each column's rules line."""
        from boards.admin import BoardAdmin

        def save(board, field):
            # BoardAdmin keeps every field its form does not carry as stored
            # (admin_row_version), so this stand-in form carries the one field.
            class _Form:
                is_bound = True
                fields = {field: None}
                changed_data = [field]

            def run():
                with transaction.atomic():
                    BoardAdmin(Board, self.site).save_model(self.request, board, _Form(), True)
            return self.sent(run)

        board = Board.objects.get(pk=self.cboard.pk)
        board.staleness_threshold_days = (board.staleness_threshold_days or 0) + 4
        frames = save(board, "staleness_threshold_days")
        self.assertEqual(self.only(frames, BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])
        board = Board.objects.get(pk=self.cboard.pk)
        board.description = "not on the rules line"
        self.assertEqual(self.only(save(board, "description"), BULK), [])

    def test_board_admin_rename_pings_once(self):
        from boards.admin import BoardAdmin

        board = Board.objects.get(pk=self.cboard.pk)
        board.name = "Delivery admin"

        def run():
            with transaction.atomic():
                BoardAdmin(Board, self.site).save_model(self.request, board, None, True)
        self.assertEqual(self.only(self.sent(run), BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])

    def test_column_admin_delete_pings_once(self):
        from boards.admin import ColumnAdmin

        extra = Column.objects.create(board=self.cboard, name="Extra", position=5)

        def run():
            with transaction.atomic():
                ColumnAdmin(Column, self.site).delete_model(self.request, Column.objects.get(pk=extra.pk))
        self.assertEqual(self.only(self.sent(run), BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])

    def test_column_admin_bulk_delete_pings_once_per_parent_board(self):
        from boards.admin import ColumnAdmin

        a = Column.objects.create(board=self.cboard, name="A", position=5)
        b = Column.objects.create(board=self.cboard, name="B", position=6)

        def run():
            with transaction.atomic():
                ColumnAdmin(Column, self.site).delete_queryset(self.request, Column.objects.filter(pk__in=[a.pk, b.pk]))
        self.assertEqual(self.only(self.sent(run), BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])

    def test_column_admin_repoint_pings_a_shared_parent_board_once(self):
        from boards.admin import ColumnAdmin
        from boards.models import CardParentLink

        # A second child board whose child hangs off the same parent: the
        # re-point touches both child boards, one parent board hears of it.
        board2 = Board.objects.create(name="Delivery 2", owner=self.owner)
        col2 = Column.objects.create(board=board2, name="Backlog", position=0)
        lane2 = Swimlane.objects.create(board=board2, name="Team", position=0)
        kid2 = Card.objects.create(board=board2, column=col2, swimlane=lane2, title="Kid 2")
        CardParentLink.objects.create(parent=self.parent, child=kid2)

        col = Column.objects.get(pk=self.doing.pk)
        col.board = board2
        col.position = 5
        frames = self.admin_save(ColumnAdmin, Column, col, ["board", "position"])
        self.assertEqual(self.only(frames, BULK), [(self.pboard.pk, BULK, {"parent_ids": []})])


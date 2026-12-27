"""Tests for the seed_demo_data management command."""

import datetime
from io import StringIO
from unittest import mock

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from boards.management.commands import seed_demo_data as seed_module
from boards.management.commands.seed_demo_data import (
    DEMO_GROUP_NAME,
    LOAD_TEST_BOARD_NAME,
    LOAD_TEST_EXTRA_BOARD_PREFIX,
)
from accounts.models import AdminActionLog, User
from boards.models import (
    Board,
    BoardHealthChange,
    BoardMembership,
    Card,
    CardAttachment,
    CardChecklist,
    CardComment,
    CardExternalRef,
    CardActivity,
    CardBlock,
    CardGateTransition,
    CardMovement,
    CardParentLink,
    CardRelation,
    Column,
    ColumnEntryRequirement,
    CustomFieldDefinition,
    CustomFieldSet,
    CustomFieldValue,
    Notification,
    SavedFilter,
    StageTrack,
    SubColumn,
    Swimlane,
    SwimlaneCustomFieldDefinition,
    SwimlaneCustomFieldValue,
)
from groups.models import Group, GroupInviteLink, GroupLabel, GroupMembership, user_has_group_access

from boards.management.commands._analytics_history import HISTORY_TITLE_MARK
from boards.management.commands._demo_site_data import DEMO_SITE_SUBGROUPS
from boards.management.commands._demo_site_gallery import GALLERY_BOARDS

BOARD_NAME = "Visiban Demo Board"


def _seed(**kwargs):
    """Run seed_demo_data and return (stdout, stderr) as strings."""
    out, err = StringIO(), StringIO()
    call_command("seed_demo_data", stdout=out, stderr=err, **kwargs)
    return out.getvalue(), err.getvalue()


def _frozen_now(instant):
    """Hold ``timezone.now()`` (and so ``localdate()`` and ``auto_now*``) at ``instant``.

    Any test comparing time-derived values across two seeds needs this (#2812):
    demo-site rows count back from UTC midnight, the analytics history in whole
    hours (#2759), so a live clock changes ages at every hour boundary and
    dates at midnight. It does not reach ``default=timezone.now`` model fields,
    database ``Now()`` or ``datetime``/``date`` clock reads.
    """
    return mock.patch("django.utils.timezone.now", return_value=instant)


GALLERY_NAMES = frozenset(spec["name"] for spec in GALLERY_BOARDS)


def _demo_site_without_gallery(keep=()):
    """Make ``--demo-site`` seed (and ``--wipe``) no gallery board but those in ``keep`` (#3168).

    The gallery boards (#2774) are most of the demo seed's cost. Use this only
    where every assertion is about boards that are still seeded. Test-only: it
    patches the list the command reads, so there is no command line flag.
    """
    unknown = set(keep) - GALLERY_NAMES
    assert not unknown, f"not gallery boards: {unknown}"
    dropped = GALLERY_NAMES - set(keep)
    subset = [spec for spec in seed_module.DEMO_SITE_BOARDS if spec["name"] not in dropped]
    return mock.patch.object(seed_module, "DEMO_SITE_BOARDS", subset)


def _older_done_cards(board_name):
    """Titles of the board's done cards that finished longer ago than other done cards do.

    Five of the overlay's deals were won before their delivery work on Customer
    Implementation began (#3507). What a deal needed from Deal Support or Deal
    Desk was done while the deal was still open, so some of it is that old (#3529). A card
    is named here only if it needs to be; ``DemoSiteDataModuleTests`` checks that.
    """
    return {
        OVERLAY: {
            "Branch analytics renewal", "Network analytics renewal", "Accessibility compliance integration",
            "Population health dashboards", "Research workspace renewal",
        },
        "Deal Support": {
            "Approve a three-year ramp for Evergreen's clinical platform",
            "Demo the dashboards to Evergreen's population health team",
            "Compile Harborview's branch analytics usage review",
        },
        "Deal Desk": {
            "Agree one contract for all Atlas Retail Group stores", "Answer Brightwave Systems' security questionnaire",
            "Answer Avon Insurance's security questionnaire", "Answer Cirrus Cloud's security questionnaire",
        },
    }.get(board_name, set())


class _PinnedDemoSiteSeed:
    """Seed the demo site once per class and run each test at that instant.

    A class that seeds in ``setUpTestData`` and reads the clock in its tests
    fails when it straddles UTC midnight (#2812). A subclass that extends
    ``setUpTestData`` must call ``super()`` first.
    """

    @classmethod
    def setUpTestData(cls):
        cls.seeded_at = timezone.now()
        with _frozen_now(cls.seeded_at):
            _seed(demo_site=True)

    def setUp(self):
        super().setUp()
        clock = _frozen_now(self.seeded_at)
        clock.start()
        self.addCleanup(clock.stop)


@override_settings(DEBUG=True)
class SeedCreateTests(TestCase):
    def test_creates_board_with_correct_structure(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        self.assertEqual(board.columns.count(), 5)
        self.assertEqual(board.swimlanes.count(), 10)
        self.assertEqual(board.labels.count(), 3)

    def test_column_names_and_order(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        names = list(board.columns.order_by("position").values_list("name", flat=True))
        self.assertEqual(names, ["Backlog", "To Do", "Doing", "Review", "Done"])

    def test_creates_five_demo_users(self):
        _seed()
        for i in range(1, 6):
            self.assertTrue(
                User.objects.filter(username=f"demo{i}").exists(),
                f"demo{i} not created",
            )

    def test_demo_users_have_unusable_passwords(self):
        _seed()
        for user in User.objects.filter(username__startswith="demo"):
            self.assertFalse(user.has_usable_password(), f"{user.username} has a usable password")

    def test_creates_cards(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        # The board's face: the #2759 Analytics history cards are archived extras.
        count = board.cards.exclude(title__contains=HISTORY_TITLE_MARK).count()
        # Expect 110–130 cards across 10 swimlanes × 11–13 each
        self.assertGreaterEqual(count, 110)
        self.assertLessEqual(count, 130)

    def test_board_owner_is_admin_member(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        owner_membership = board.memberships.get(user=board.owner)
        self.assertEqual(owner_membership.role, BoardMembership.Role.ADMIN)

    def test_non_owner_users_are_members(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        non_admin = board.memberships.exclude(role=BoardMembership.Role.ADMIN)
        self.assertEqual(non_admin.count(), 4)

    def test_label_names(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        names = set(board.labels.values_list("name", flat=True))
        self.assertEqual(names, {"Bug", "Feature", "Improvement"})

    def test_output_reports_success(self):
        out, _ = _seed()
        self.assertIn("Seeded", out)
        self.assertIn(BOARD_NAME, out)


@override_settings(DEBUG=True)
class SeedDueDateTests(TestCase):
    def test_at_least_one_overdue_card(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        overdue = board.cards.filter(due_date__lt=timezone.now().date()).count()
        self.assertGreater(overdue, 0, "Expected at least one overdue card")

    def test_at_least_one_card_with_no_due_date(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        no_date = board.cards.filter(due_date__isnull=True).count()
        self.assertGreater(no_date, 0, "Expected at least one card with no due date")

    def test_at_least_one_future_due_date(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        future = board.cards.filter(due_date__gt=timezone.now().date()).count()
        self.assertGreater(future, 0, "Expected at least one card with a future due date")


@override_settings(DEBUG=True)
class SeedDueDateAnchorTests(TestCase):
    """Due dates track today (#1948): the hourly demo reseed must not drift overdue."""

    @staticmethod
    def _seed_on(day, seed=42):
        with mock.patch.object(
            seed_module.Command, "_due_date_anchor", return_value=day
        ):
            _seed(seed=seed, wipe=True)
        board = Board.objects.get(name=BOARD_NAME)
        rows = board.cards.order_by("title", "id").values_list("title", "due_date")
        return [(t, None if d is None else (d - day).days) for t, d in rows]

    def test_due_dates_are_offsets_from_pinned_today(self):
        day = datetime.date(2031, 7, 15)
        _seed_rows = self._seed_on(day)
        offsets = [o for _, o in _seed_rows if o is not None]
        self.assertTrue(offsets)
        self.assertTrue(any(o < 0 for o in offsets))
        self.assertTrue(any(o > 0 for o in offsets))
        board = Board.objects.get(name=BOARD_NAME)
        for due in board.cards.exclude(due_date__isnull=True).values_list("due_date", flat=True):
            self.assertLessEqual(abs((due - day).days), 30)

    def test_same_seed_on_different_days_gives_identical_titles_and_offsets(self):
        first = self._seed_on(datetime.date(2026, 1, 3))
        second = self._seed_on(datetime.date(2029, 11, 20))
        self.assertEqual(first, second)

    def test_movement_anchor_is_utc_date(self):
        """_movement_anchor uses the UTC clock, so movements land around it (#1948).

        Pin 23:59 UTC on a day far from the real one: a host-local
        date.today() would date every movement around the real today instead.
        """
        frozen = datetime.datetime(2030, 3, 9, 23, 59, tzinfo=datetime.timezone.utc)
        with mock.patch.object(seed_module.timezone, "now", return_value=frozen):
            _seed(wipe=True)
        board = Board.objects.get(name=BOARD_NAME)
        moved = list(
            CardMovement.objects.filter(card__board=board).values_list("moved_at", flat=True)
        )
        self.assertTrue(moved)
        self.assertLessEqual(max(moved).date(), datetime.date(2030, 3, 9))
        self.assertGreater(min(moved), frozen - datetime.timedelta(days=400))

    def test_default_anchor_is_utc_today(self):
        # Late evening UTC: a host-local or naive date.today() would differ on
        # a host ahead of UTC, so this proves the anchor is the UTC date.
        frozen = datetime.datetime(2030, 3, 9, 23, 59, tzinfo=datetime.timezone.utc)
        with mock.patch.object(seed_module.timezone, "now", return_value=frozen):
            self.assertEqual(
                seed_module.Command._due_date_anchor(), datetime.date(2030, 3, 9)
            )


@override_settings(DEBUG=True)
class SeedChecklistAndCommentsTests(TestCase):
    def test_some_cards_have_checklists(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        cards_with_checklist = (
            board.cards.filter(checklist_items__isnull=False).distinct().count()
        )
        self.assertGreater(cards_with_checklist, 0)

    def test_some_cards_have_comments(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        cards_with_comments = board.cards.filter(comments__isnull=False).distinct().count()
        self.assertGreater(cards_with_comments, 0)

    def test_checklist_items_have_mixed_checked_state(self):
        _seed()
        checked = CardChecklist.objects.filter(is_checked=True).count()
        unchecked = CardChecklist.objects.filter(is_checked=False).count()
        self.assertGreater(checked, 0, "Expected some checked items")
        self.assertGreater(unchecked, 0, "Expected some unchecked items")


@override_settings(DEBUG=True)
class SeedMovementHistoryTests(TestCase):
    def test_cards_not_in_backlog_have_movement_records(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        backlog = board.columns.get(name="Backlog")
        non_backlog_cards = board.cards.exclude(column=backlog)
        for card in non_backlog_cards[:5]:  # spot-check first 5
            self.assertGreater(
                CardMovement.objects.filter(card=card).count(),
                0,
                f"Card '{card.title}' in '{card.column.name}' has no movement history",
            )

    def test_movement_denormalized_names_are_populated(self):
        _seed()
        # Filter to a transition movement (from_column is set) since creation
        # movements legitimately have an empty from_column_name.
        mv = CardMovement.objects.filter(from_column__isnull=False).first()
        if mv:
            self.assertTrue(mv.from_column_name)
            self.assertTrue(mv.to_column_name)

    def test_backlog_cards_have_creation_movement(self):
        """Every card — including Backlog cards — must have a creation movement
        (from_column=None) so the History tab is never empty."""
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        backlog = board.columns.get(name="Backlog")
        backlog_cards = board.cards.filter(column=backlog)
        for card in backlog_cards:
            creation = CardMovement.objects.filter(card=card, from_column__isnull=True)
            self.assertTrue(
                creation.exists(),
                f"Backlog card '{card.title}' is missing its creation movement",
            )
            # An archived card also has its archive movement (#1889).
            self.assertEqual(
                CardMovement.objects.filter(card=card, movement_type=CardMovement.MovementType.MOVE).count(),
                1,
                f"Backlog card '{card.title}' should have exactly 1 movement (creation only)",
            )

    def test_movements_are_backdated(self):
        """Movements should be in the past, not at the current second."""
        _seed()
        now = timezone.now()
        future_movements = CardMovement.objects.filter(moved_at__gte=now)
        self.assertEqual(future_movements.count(), 0)

    def test_most_recent_movements_within_30_day_window(self):
        """The most recent movement per non-backlog card must fall within the last 30 days.

        Regression guard: when _add_movement_history used a fixed date
        the movements aged out of the 7d/30d analytics
        windows over time, causing Throughput to show all dashes.
        """
        import datetime
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        cutoff = timezone.now() - datetime.timedelta(days=30)
        leftmost_col = board.columns.order_by("position").first()
        # #2759 history cards finished up to 180 days ago on purpose.
        non_backlog_cards = board.cards.exclude(column=leftmost_col).exclude(title__contains=HISTORY_TITLE_MARK)
        stale_count = 0
        for card in non_backlog_cards:
            latest = CardMovement.objects.filter(card=card).order_by("-moved_at").first()
            if latest and latest.moved_at < cutoff:
                stale_count += 1
        self.assertEqual(
            stale_count,
            0,
            f"{stale_count} non-backlog cards have their latest movement outside the 30d analytics window",
        )


@override_settings(DEBUG=True)
class SeedGroupCustomFieldAndSubResourceTests(TestCase):
    """Fixtures added for #1125 so schemathesis_hooks.py (#1120) has a real
    row to seed group/custom-field/saved-filter/attachment/invite-link path
    parameters from."""

    def test_demo_group_created_and_owns_board(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        self.assertIsNotNone(board.group)
        self.assertEqual(board.group.name, DEMO_GROUP_NAME)

    def test_demo_group_has_label_and_invite_link(self):
        _seed()
        group = Group.objects.get(name=DEMO_GROUP_NAME)
        self.assertTrue(GroupLabel.objects.filter(group=group).exists())
        link = GroupInviteLink.objects.get(group=group)
        # A shareable group link always expires and never grants admin (#1727).
        self.assertIsNotNone(link.expires_at)
        self.assertNotEqual(link.role, GroupInviteLink.Role.ADMIN)

    def test_custom_field_definition_and_value_created(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        field = CustomFieldDefinition.objects.get(board=board)
        self.assertEqual(field.name, "Story Points")
        self.assertTrue(CustomFieldValue.objects.filter(field_definition=field).exists())

    def test_saved_filter_created(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        self.assertTrue(SavedFilter.objects.filter(board=board).exists())

    def test_card_attachment_created(self):
        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        attachment = CardAttachment.objects.filter(card__board=board).first()
        self.assertIsNotNone(attachment)
        self.assertTrue(attachment.file.name)
        self.assertGreater(attachment.size, 0)

    def test_demo2_to_demo5_are_group_members_and_demo1_is_admin(self):
        """#1570: exact roles, by username. A MEMBER row is what lets the fuzz
        user pass get_accessible_group_ids(); without it every group route 404s."""
        from groups.models import GroupMembership, get_accessible_group_ids

        _seed()
        group = Group.objects.get(name=DEMO_GROUP_NAME)
        roles = {
            m.user.username: m.role
            for m in GroupMembership.objects.filter(group=group).select_related("user")
        }
        self.assertEqual(roles["demo1"], GroupMembership.Role.ADMIN)
        for name in ("demo2", "demo3", "demo4", "demo5"):
            self.assertEqual(roles[name], GroupMembership.Role.MEMBER, name)
        demo2 = GroupMembership.objects.get(group=group, user__username="demo2").user
        self.assertIn(group.id, get_accessible_group_ids(demo2))

    def test_demo2_owns_a_fixture_card_with_all_children(self):
        """#1570: authorship-gated DELETEs need rows the fuzz user created."""
        from boards.models import CardComment, CardRelation

        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        card = CardAttachment.objects.get(card__board=board, uploaded_by__username="demo2").card
        self.assertEqual(card.created_by.username, "demo2")
        self.assertTrue(CardComment.objects.filter(card=card, author__username="demo2").exists())
        self.assertTrue(card.checklist_items.exists())
        # The hook hands out the card's first item, and a member may only edit
        # items it created (#1889: seeded items now always have a creator).
        self.assertEqual(card.checklist_items.order_by("id").first().created_by.username, "demo2")
        self.assertTrue(
            CardRelation.objects.filter(from_card=card).exists()
            or CardRelation.objects.filter(to_card=card).exists()
        )

    def test_fuzz_user_can_edit_the_checklist_item_the_hook_picks(self):
        """The ids the schema-fuzz hook resolves reach the success path for demo2 (#1570, #1889)."""
        import importlib

        from rest_framework.test import APIClient

        _seed()
        ids = importlib.import_module("schemathesis_hooks")._load_real_ids()
        board = Board.objects.get(name=BOARD_NAME)
        client = APIClient()
        client.force_authenticate(User.objects.get(username="demo2"))
        resp = client.patch(
            f"/api/v1/boards/{board.pk}/cards/{ids['card_id']}/checklist/{ids['checklist_item_id']}/",
            {"text": "Edited by the fuzz user"}, format="json",
        )
        self.assertEqual(resp.status_code, 200, getattr(resp, "data", None))

    def test_fixture_card_is_created_when_member_authored_none(self):
        """No RNG dependence: creates a new card, never rewrites an existing one's author."""
        from boards.management.commands.seed_demo_data import Command
        from boards.models import Card

        _seed()
        board = Board.objects.get(name=BOARD_NAME)
        member = board.memberships.exclude(user=board.owner).order_by("id").first().user
        CardAttachment.objects.filter(uploaded_by=member).delete()
        Card.objects.filter(board=board, created_by=member).update(created_by=board.owner)
        before = Card.objects.filter(board=board).count()
        authors = dict(Card.objects.filter(board=board).values_list("id", "created_by_id"))

        card = Command()._create_member_fixture_card(board, member)

        self.assertIsNotNone(card)
        card.refresh_from_db()
        self.assertEqual(card.created_by_id, member.id)
        self.assertEqual(Card.objects.filter(board=board).count(), before + 1)
        # No pre-existing card changed author.
        self.assertEqual(
            {k: v for k, v in Card.objects.filter(board=board).values_list("id", "created_by_id") if k in authors},
            authors,
        )
        self.assertTrue(CardAttachment.objects.filter(card=card, uploaded_by=member).exists())

    def test_new_fixtures_do_not_change_card_corpus(self):
        """The new fixtures are created with fixed literals *after* card/movement/
        archival generation, not from the shared `random` stream, so they must not
        perturb the deterministic card corpus (a reseed must reproduce the same titles)."""
        _seed()
        titles_with_fixtures = list(
            Card.objects.order_by("id").values_list("title", flat=True)
        )
        _seed(wipe=True)
        titles_after_reseed = list(
            Card.objects.order_by("id").values_list("title", flat=True)
        )
        self.assertEqual(titles_with_fixtures, titles_after_reseed)


@override_settings(DEBUG=True)
class SeedIdempotencyTests(TestCase):
    def test_running_twice_without_wipe_skips(self):
        _seed()
        out, _ = _seed()
        self.assertIn("already exists", out)
        self.assertEqual(Board.objects.filter(name=BOARD_NAME).count(), 1)

    def test_wipe_then_reseed_gives_single_board(self):
        _seed()
        _seed(wipe=True)
        self.assertEqual(Board.objects.filter(name=BOARD_NAME).count(), 1)

    def test_wipe_does_not_leak_demo_group(self):
        """Board.group is on_delete=SET_NULL, so deleting the board on --wipe
        does not cascade to the demo Group (#1125) — regression guard for the
        leak that would otherwise accumulate one orphaned Group per --wipe."""
        _seed()
        _seed(wipe=True)
        _seed(wipe=True)
        self.assertEqual(Group.objects.filter(name=DEMO_GROUP_NAME).count(), 1)


class SeedWipeGuardTests(TestCase):
    @override_settings(DEBUG=False)
    def test_wipe_refused_when_debug_false(self):
        # Set up the board using --force so the plain-run guard doesn't block us.
        _seed(force=True)
        with self.assertRaises(CommandError) as ctx:
            _seed(wipe=True)
        self.assertIn("Refusing", str(ctx.exception))
        self.assertIn("--force", str(ctx.exception))

    @override_settings(DEBUG=False)
    def test_wipe_with_force_succeeds_when_debug_false(self):
        _seed(force=True)
        _seed(wipe=True, force=True)
        # Board should exist exactly once
        self.assertEqual(Board.objects.filter(name=BOARD_NAME).count(), 1)

    @override_settings(DEBUG=True)
    def test_wipe_without_force_works_when_debug_true(self):
        _seed()
        _seed(wipe=True)
        self.assertEqual(Board.objects.filter(name=BOARD_NAME).count(), 1)


@override_settings(DEBUG=True)
class SeedDeterminismTests(TestCase):
    def test_card_count_is_deterministic(self):
        """Two runs with the same seed produce identical card counts."""
        _seed()
        count_1 = Card.objects.count()
        _seed(wipe=True)
        count_2 = Card.objects.count()
        self.assertEqual(count_1, count_2)

    def test_custom_seed_produces_same_count(self):
        """--seed N produces the same count as the default (count is seed-independent)."""
        _seed()
        _seed(wipe=True, seed=99)
        count_custom = Card.objects.exclude(title__contains=HISTORY_TITLE_MARK).count()
        # Card count range (11-13 per swimlane × 10 swimlanes) is the same regardless of seed.
        self.assertGreaterEqual(count_custom, 110)
        self.assertLessEqual(count_custom, 130)

    def test_different_seed_may_produce_different_card_titles(self):
        """--seed N shuffles titles differently — first card title should differ from seed 42."""
        _seed()
        first_title_default = Card.objects.order_by("id").first().title
        _seed(wipe=True, seed=99)
        first_title_custom = Card.objects.order_by("id").first().title
        # With different shuffle orders the first card is very likely different.
        # This is probabilistic; a false pass is astronomically unlikely.
        self.assertNotEqual(first_title_default, first_title_custom)

    def test_column_positions_are_deterministic(self):
        _seed()
        cols_1 = list(Column.objects.filter(board__name=BOARD_NAME).order_by("position").values_list("name", flat=True))
        _seed(wipe=True)
        cols_2 = list(Column.objects.filter(board__name=BOARD_NAME).order_by("position").values_list("name", flat=True))
        self.assertEqual(cols_1, cols_2)


@override_settings(DEBUG=True)
class SeedExportRetiredTests(TestCase):
    """The sample boards have one writer, export_sample_boards (#1459, #2774)."""

    def test_export_is_refused_and_names_the_generator(self):
        with self.assertRaises(CommandError) as ctx:
            _seed(export=True)
        self.assertIn("export_sample_boards", str(ctx.exception))
        self.assertFalse(Board.objects.filter(name=BOARD_NAME).exists())

    def test_command_no_longer_carries_the_snapshot_writers(self):
        from boards.management.commands.seed_demo_data import Command

        for name in ("_export", "_export_json", "_export_csv"):
            self.assertFalse(hasattr(Command, name), name)


class SeedProductionGuardTests(TestCase):
    """Plain (non-wipe) runs must also be guarded against production environments."""

    @override_settings(DEBUG=False)
    def test_plain_run_refused_when_debug_false(self):
        with self.assertRaises(CommandError) as ctx:
            _seed()
        self.assertIn("Refusing", str(ctx.exception))
        self.assertIn("--force", str(ctx.exception))

    @override_settings(DEBUG=False)
    def test_plain_run_with_force_succeeds_when_debug_false(self):
        _seed(force=True)
        self.assertTrue(Board.objects.filter(name=BOARD_NAME).exists())

    @override_settings(DEBUG=False)
    def test_guard_message_does_not_mention_wipe(self):
        """Error from plain run should not mislead users into thinking --wipe is required."""
        with self.assertRaises(CommandError) as ctx:
            _seed()
        # The message should say "seed", not be specific to --wipe
        self.assertIn("seed", str(ctx.exception).lower())


@override_settings(DEBUG=True)
class SeedArchivingTests(TestCase):
    """Archived card seeding introduced alongside card archiving (#226)."""

    def test_some_cards_are_archived_after_seed(self):
        _seed()
        archived = Card.objects.filter(archived_at__isnull=False).exclude(title__contains=HISTORY_TITLE_MARK).count()
        self.assertGreaterEqual(archived, 7, "Expected at least 7 archived cards")
        self.assertLessEqual(archived, 10, "Expected at most 10 archived cards")

    def test_archived_cards_have_past_timestamps(self):
        _seed()
        now = timezone.now()
        future_archived = Card.objects.filter(archived_at__gte=now).count()
        self.assertEqual(future_archived, 0, "No archived_at should be in the future")

    def test_archived_cards_span_multiple_days(self):
        """archived_at dates should be spread across 3–45 days ago, not all identical."""
        _seed()
        dates = set(
            Card.objects.filter(archived_at__isnull=False)
            .values_list("archived_at__date", flat=True)
        )
        self.assertGreater(len(dates), 1, "Expected archived cards on different dates")

    def test_output_reports_archived_count(self):
        out, _ = _seed()
        self.assertIn("archived", out.lower())


@override_settings(DEBUG=True)
class SeedScaleTests(TestCase):
    """--scale (#1082): the large-fixture variant for the nightly load-test job."""

    def test_scale_1_is_unchanged_default_behavior(self):
        """--scale 1 (the default) must be indistinguishable from no --scale at all —
        same board name, same swimlane count, no suffixed names."""
        _seed(scale=1)
        board = Board.objects.get(name=BOARD_NAME)
        self.assertEqual(board.swimlanes.count(), 10)
        names = list(board.swimlanes.order_by("position").values_list("name", flat=True))
        self.assertNotIn(" (2)", " ".join(names))
        self.assertFalse(Board.objects.filter(name=LOAD_TEST_BOARD_NAME).exists())

    @pytest.mark.slow
    def test_scale_n_creates_separate_load_test_board(self):
        """--scale > 1 must never touch 'Visiban Demo Board' — it seeds a
        distinctly-named board instead, so the manual demo refresh job and the
        nightly load-test job can never collide or overwrite each other."""
        _seed(scale=3)
        self.assertFalse(Board.objects.filter(name=BOARD_NAME).exists())
        board = Board.objects.get(name=LOAD_TEST_BOARD_NAME)
        self.assertEqual(board.swimlanes.count(), 30)

    @pytest.mark.slow
    def test_scale_n_seeds_deep_movement_history(self):
        """The load-test fixture carries ~10+ movements on moved cards (#1883),
        so a read that loads every movement per card shows up as latency; the
        default demo board is unchanged."""
        from django.db.models import Count

        _seed(scale=2)
        board = Board.objects.get(name=LOAD_TEST_BOARD_NAME)
        counts = list(
            board.cards.annotate(n=Count("movements")).values_list("n", flat=True)
        )
        self.assertGreater(max(counts), 10)
        # Rework moves must not change where a card currently sits.
        for card in board.cards.filter(archived_at__isnull=True):
            last = card.movements.order_by("-moved_at", "-id").first()
            if last.notes == "" and last.to_column_id is not None:
                self.assertEqual(last.to_column_id, card.column_id)

    def test_scale_1_has_no_rework_movements(self):
        _seed(scale=1)
        board = Board.objects.get(name=BOARD_NAME)
        from django.db.models import Count

        self.assertLessEqual(
            max(board.cards.annotate(n=Count("movements")).values_list("n", flat=True)), 8
        )

    def test_scale_n_replicates_swimlanes_with_suffixed_names(self):
        _seed(scale=2)
        board = Board.objects.get(name=LOAD_TEST_BOARD_NAME)
        names = list(board.swimlanes.order_by("position").values_list("name", flat=True))
        self.assertIn("Acme Corp", names)
        self.assertIn("Acme Corp (2)", names)

    def test_scale_n_exceeds_title_corpus_without_truncating(self):
        """At high scale the fixed title corpus is exhausted well before the
        target card count — cards must keep generating (with a cycled/suffixed
        title) rather than silently stopping early (the pre-#1082 `break`)."""
        # A small scale that still exceeds the corpus (129 titles; scale 2
        # already yields at least 220 cards); scale 20 proved the same property
        # with several times the cards (153 s on Postgres CI, #2524).
        from boards.management.commands.seed_demo_data import CARD_TITLES

        _seed(scale=3)
        board = Board.objects.get(name=LOAD_TEST_BOARD_NAME)
        self.assertGreater(board.cards.count(), len(CARD_TITLES))

    @pytest.mark.slow
    def test_scale_n_board_has_20_members_default_board_5(self):
        """#1723: the load-test board is padded to 20 members; the default stays at 5."""
        _seed(scale=2)
        self.assertEqual(Board.objects.get(name="Visiban Load Test Board").memberships.count(), 20)
        _seed()
        self.assertEqual(Board.objects.get(name="Visiban Demo Board").memberships.count(), 5)

    def test_scale_below_one_is_rejected(self):
        with self.assertRaises(CommandError) as ctx:
            _seed(scale=0)
        self.assertIn("--scale", str(ctx.exception))

    @pytest.mark.slow
    def test_scale_n_wipe_only_deletes_load_test_board(self):
        """--wipe with --scale > 1 must be scoped to the load-test board, leaving
        an existing demo board (if any) untouched."""
        _seed(scale=1)
        _seed(scale=3, wipe=True)
        self.assertTrue(Board.objects.filter(name=BOARD_NAME).exists())
        self.assertEqual(Board.objects.filter(name=LOAD_TEST_BOARD_NAME).count(), 1)


@override_settings(DEBUG=True)
class SeedExtraBoardsTests(TestCase):
    """--extra-boards (#1810): many-board fixture for the multi-board card_search scenario."""

    def test_default_seeds_no_extra_boards(self):
        _seed(scale=2)
        self.assertFalse(Board.objects.filter(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX).exists())

    @pytest.mark.slow
    def test_extra_boards_give_demo3_many_accessible_boards(self):
        from boards.views._helpers import get_accessible_boards_queryset

        out, _ = _seed(scale=2, extra_boards=4)
        self.assertEqual(Board.objects.filter(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX).count(), 4)
        demo = {u.username: u for u in User.objects.filter(username__in=["demo1", "demo2", "demo3"])}
        # Load-test board + 4 extras for demo3; demo1 and demo2 are unchanged.
        self.assertEqual(get_accessible_boards_queryset(demo["demo3"]).count(), 5)
        self.assertEqual(get_accessible_boards_queryset(demo["demo2"]).count(), 1)
        self.assertEqual(get_accessible_boards_queryset(demo["demo1"]).count(), 1)
        self.assertIn("5 accessible boards", out)

    def test_extra_boards_have_searchable_cards(self):
        _seed(scale=2, extra_boards=2)
        for board in Board.objects.filter(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX):
            self.assertEqual(board.cards.count(), 8)

    def test_assign_extra_board_cards_flag(self):
        out, _ = _seed(scale=2, extra_boards=2, assign_extra_board_cards=True)
        demo3 = User.objects.get(username="demo3")
        qs = Card.objects.filter(board__name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX)
        self.assertEqual(qs.filter(assignee=demo3).count(), 16)
        self.assertIn("Assigned 16 extra-board cards", out)

    def test_extra_board_cards_unassigned_by_default(self):
        _seed(scale=2, extra_boards=2)
        qs = Card.objects.filter(board__name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX)
        self.assertFalse(qs.filter(assignee__isnull=False).exists())

    @pytest.mark.slow
    def test_extra_boards_do_not_change_main_fixture(self):
        _seed(scale=2)
        before = sorted(Board.objects.get(name=LOAD_TEST_BOARD_NAME).cards.values_list("title", flat=True))
        _seed(scale=2, extra_boards=3, wipe=True)
        after = sorted(Board.objects.get(name=LOAD_TEST_BOARD_NAME).cards.values_list("title", flat=True))
        self.assertEqual(before, after)

    @pytest.mark.slow
    def test_wipe_replaces_extra_boards_rather_than_accumulating(self):
        _seed(scale=2, extra_boards=3)
        _seed(scale=2, extra_boards=2, wipe=True)
        self.assertEqual(Board.objects.filter(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX).count(), 2)

    @pytest.mark.slow
    def test_wipe_with_scale_1_leaves_extra_boards_alone(self):
        _seed(scale=2, extra_boards=2)
        _seed(scale=1, wipe=True)
        self.assertEqual(Board.objects.filter(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX).count(), 2)

    @pytest.mark.slow
    def test_scale_wipe_deletes_only_load_test_and_prefixed_boards(self):
        """The prefix match must not reach unrelated boards, including look-alikes."""
        from accounts.models import User

        owner = User.objects.create(username="wipe-owner-1810")
        keep = [
            Board.objects.create(name="Unrelated Board", owner=owner),
            # Contains the prefix but does not start with it.
            Board.objects.create(name=f"My {LOAD_TEST_EXTRA_BOARD_PREFIX} 001", owner=owner),
            # Similar start, not the prefix.
            Board.objects.create(name="Visiban Load Test Extra", owner=owner),
        ]
        _seed(scale=2, extra_boards=2)
        _seed(scale=2, extra_boards=1, wipe=True)
        for board in keep:
            self.assertTrue(Board.objects.filter(pk=board.pk).exists(), board.name)
        self.assertEqual(Board.objects.filter(name__startswith=LOAD_TEST_EXTRA_BOARD_PREFIX).count(), 1)

    def test_extra_boards_requires_scale_above_one(self):
        with self.assertRaises(CommandError) as ctx:
            _seed(extra_boards=2)
        self.assertIn("--scale", str(ctx.exception))

    def test_negative_extra_boards_rejected(self):
        with self.assertRaises(CommandError):
            _seed(scale=2, extra_boards=-1)


@override_settings(DEBUG=True)
class SeedNotificationsTests(TestCase):
    """--with-notifications (#1082): fixture data for the notification-poll endpoints."""

    def test_notifications_off_by_default(self):
        """The manual demo-board refresh job's existing behavior must not change
        unless --with-notifications is passed explicitly."""
        _seed()
        self.assertEqual(Notification.objects.count(), 0)

    def test_with_notifications_seeds_unread_rows_for_demo2(self):
        _seed(with_notifications=True)
        demo2 = User.objects.get(username="demo2")
        notifications = Notification.objects.filter(recipient=demo2)
        self.assertGreater(notifications.count(), 50, "expected more than the 50-row API cap")
        self.assertTrue(notifications.filter(read=False).exists())
        self.assertFalse(notifications.filter(read=True).exists())

    def test_with_notifications_reference_real_cards_and_board(self):
        _seed(with_notifications=True)
        board = Board.objects.get(name=BOARD_NAME)
        for notif in Notification.objects.filter(recipient__username="demo2")[:5]:
            self.assertEqual(notif.board_id, board.id)
            self.assertIsNotNone(notif.card_id)
            self.assertTrue(notif.verb)

    def test_seeded_mention_rows_carry_a_comment_source(self):
        """#2203: a MENTIONED row records where the mention lives; every other
        action type leaves mention_source null."""
        _seed(with_notifications=True)
        rows = Notification.objects.filter(recipient__username="demo2")
        mentioned = rows.filter(action_type=Notification.ActionType.MENTIONED)
        self.assertTrue(mentioned.exists())
        self.assertFalse(mentioned.exclude(mention_source=Notification.MentionSource.COMMENT).exists())
        others = rows.exclude(action_type=Notification.ActionType.MENTIONED)
        self.assertFalse(others.exclude(mention_source__isnull=True).exists())

    @pytest.mark.slow
    def test_with_notifications_works_alongside_scale(self):
        _seed(scale=2, with_notifications=True)
        board = Board.objects.get(name=LOAD_TEST_BOARD_NAME)
        demo2 = User.objects.get(username="demo2")
        self.assertTrue(Notification.objects.filter(recipient=demo2, board=board).exists())


@override_settings(
    DEBUG=True,
    DEMO_MODE=True,
    DEMO_LOGIN_USERNAME="visitor",
    DEMO_LOGIN_PASSWORD="test-visitor-pw-1",
    DEMO_ADMIN_PASSWORD="test-admin-pw-1",
    DEMO_MEMBER_PASSWORD="test-member-pw-1",
)
class SeedDemoSiteTests(TestCase):
    """#1034: --demo-site seeds the hosted-demo boards and accounts."""

    #: #1389/#1412/#1406: eight showcase boards, each a different workflow and swimlane entity
    #: (Sales Territory (Overlay) deliberately overlaps Sales Territory — #1412
    #: supersedes #1406's "keep the roster at six" decision at the user's
    #: explicit direction). Rollout Waves (#1406) is seeded after the other
    #: boards below (only the gallery boards, #2774, follow it), but is held to
    #: every #1363 showcase rule here.
    BOARD_NAMES = [
        "Software Team", "Property Management", "Construction",
        "Sales Territory", "Sales Territory (Overlay)", "Content Moderation", "Logistics Exceptions",
        "Rollout Waves",
    ]

    #: The boards written out in _demo_site_data. The overlay board is one of
    #: them, but it is the source of the sales_overlay sample (#2774) and is
    #: held to that sample's shape (DemoSiteOverlayBoardTests,
    #: test_sample_boards), so the showcase checks skip it.
    HAND_BUILT = [n for n in BOARD_NAMES if n != "Sales Territory (Overlay)"]

    #: The boards that are not showcase boards: the first-run board (#2600), the
    #: two connected boards (#2598), the boards written for the gallery (#2774) and the two sales child boards (#3529).
    OTHER_BOARD_NAMES = {
        "Simple Kanban", "Customer Implementation", "Platform Program", "Deal Support", "Deal Desk",
        "Software Development", "Legal & Compliance", "Team Board", "Product Roadmap", "Infrastructure & DevOps", "Hiring & Recruiting", "Content Production", "Project Delivery", "Customer Success", "Customer Support", "Sales Pipeline",
    }

    @staticmethod
    def spec(name):
        """The board's definition: its _demo_site_data spec."""
        from boards.management.commands._demo_site_data import BOARDS

        return next(spec for spec in BOARDS if spec["name"] == name)

    @classmethod
    def spec_card_count(cls, name):
        # The face of the board: the sample's #2759 history cards are archived extras.
        # A hand-built spec's cards are tuples; a sample's are dicts.
        count = sum(
            1 for c in cls.spec(name)["cards"]
            if not (isinstance(c, dict) and HISTORY_TITLE_MARK in c["title"])
        )
        if name == OVERLAY:
            # The spec's cards plus the deals the seeder adds (#2599).
            from boards.management.commands._demo_site_connected import OVERLAY_COLUMN_COUNTS

            count += sum(OVERLAY_COLUMN_COUNTS.values())
        return count

    def test_demo_site_password_sets_are_not_in_the_admin_action_log(self):
        """#1699: documented exception to the admin action log.

        ``--demo-site`` requires DEMO_MODE and the hourly reset empties every
        table including the action log, so a first seed and a re-seed (which
        re-sets the passwords) write no ``user.password_set`` entry. See the "Demo-site
        seed password" row of docs/development/security-invariants-revocation.md.
        """
        # No gallery boards (#3169): only the action log is asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
            _seed(demo_site=True)
        self.assertFalse(
            AdminActionLog.objects.filter(
                action=AdminActionLog.Action.USER_PASSWORD_SET
            ).exists()
        )

    def test_with_notifications_is_refused(self):
        # #3507: those notifications are about the default board, which --demo-site does not create.
        with self.assertRaisesMessage(CommandError, "--with-notifications"):
            _seed(demo_site=True, with_notifications=True)
        self.assertFalse(Board.objects.exists())

    @pytest.mark.slow
    def test_seeds_the_showcase_boards_plus_the_other_boards(self):
        _seed(demo_site=True)
        seeded = set(Board.objects.values_list("name", flat=True))
        self.assertEqual(seeded, set(self.BOARD_NAMES) | self.OTHER_BOARD_NAMES)
        for name in self.BOARD_NAMES:
            board = Board.objects.get(name=name)
            face = board.cards.exclude(title__contains=HISTORY_TITLE_MARK)
            self.assertEqual(face.count(), self.spec_card_count(name), name)
            self.assertGreaterEqual(face.count(), 15, name)
            self.assertEqual(board.columns.count(), len(self.spec(name)["columns"]), name)
            self.assertTrue(board.columns.filter(is_done=True).exists(), name)
            self.assertGreater(board.labels.count(), 0, name)

    @pytest.mark.slow
    def test_the_no_gallery_helper_seeds_no_gallery_board(self):
        """#3168: the subset the other tests here seed. The full seed, with all
        11 gallery boards, is test_seeds_the_showcase_boards_plus_the_other_boards."""
        self.assertEqual(len(GALLERY_NAMES), 11)
        self.assertLessEqual(GALLERY_NAMES, self.OTHER_BOARD_NAMES)
        full = seed_module.DEMO_SITE_BOARDS
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        self.assertIs(seed_module.DEMO_SITE_BOARDS, full)
        self.assertEqual(
            set(Board.objects.values_list("name", flat=True)),
            (set(self.BOARD_NAMES) | self.OTHER_BOARD_NAMES) - GALLERY_NAMES,
        )

    def test_reseed_revokes_existing_account_credentials(self):
        """#1600: re-seeding an existing demo account revokes its PATs and DRF Token.

        The visitor's password is published, so the re-set must cut off every
        credential issued under the previous one (applied to all four accounts).
        It must not set must_change_password: the visitor signs in with the
        published password.
        """
        from rest_framework.authtoken.models import Token

        from accounts.models import PersonalAccessToken

        names = ["visitor", "admin", "maya", "jordan"]
        existing = []
        for name in names:
            u = User.objects.create_user(username=name, email=f"{name}@example.com", password="old-pw-1234")
            PersonalAccessToken.generate(u, "stale")
            Token.objects.create(user=u)
            existing.append(u)
        bystander = User.objects.create_user(username="bystander", email="b@example.com", password="x-pw-1234")
        PersonalAccessToken.generate(bystander, "keep")
        Token.objects.create(user=bystander)

        # No gallery boards (#3169): only the accounts and their credentials are asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)

        for u in existing:
            u.refresh_from_db()
            self.assertFalse(u.has_usable_password() and u.check_password("old-pw-1234"), u.username)
            self.assertFalse(u.must_change_password, u.username)
            self.assertFalse(PersonalAccessToken.objects.filter(user=u).exists(), u.username)
            self.assertFalse(Token.objects.filter(user=u).exists(), u.username)
        # Only the re-seeded accounts are touched.
        self.assertTrue(PersonalAccessToken.objects.filter(user=bystander).exists())
        self.assertTrue(Token.objects.filter(user=bystander).exists())

    @override_settings(DEMO_LOGIN_USERNAME="showcase")
    def test_visitor_username_follows_setting(self):
        # No gallery boards (#3169): only the visitor account is asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        showcase = User.objects.get(username="showcase")
        self.assertFalse(showcase.is_site_admin)
        self.assertTrue(showcase.check_password("test-visitor-pw-1"))
        self.assertFalse(User.objects.filter(username="visitor").exists())

    def test_refuses_without_separate_admin_password(self):
        with override_settings(DEMO_ADMIN_PASSWORD=""):
            with self.assertRaises(CommandError):
                _seed(demo_site=True)
        with override_settings(DEMO_ADMIN_PASSWORD="test-visitor-pw-1"):
            with self.assertRaises(CommandError):
                _seed(demo_site=True)
        self.assertFalse(Board.objects.exists())

    def test_refuses_published_username_that_collides_with_admin(self):
        for name in ("admin", "Admin", "maya"):
            with self.subTest(name=name), override_settings(DEMO_LOGIN_USERNAME=name):
                with self.assertRaises(CommandError):
                    _seed(demo_site=True)
        self.assertFalse(Board.objects.exists())

    def test_refuses_without_admin_password(self):
        with override_settings(DEMO_LOGIN_PASSWORD=""):
            with self.assertRaises(CommandError):
                _seed(demo_site=True)
        self.assertFalse(Board.objects.exists())

    def test_refuses_without_member_password(self):
        with override_settings(DEMO_MEMBER_PASSWORD=""):
            with self.assertRaises(CommandError):
                _seed(demo_site=True)
        self.assertFalse(Board.objects.exists())

    @pytest.mark.slow
    def test_wipe_resets_tour_flag_and_password_for_existing_users(self):
        # No gallery boards (#3168): only the accounts are asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
            User.objects.filter(username__in=["admin", "maya"]).update(has_completed_tour=True)
            User.objects.filter(username="visitor").update(has_completed_tour=False)
            _seed(demo_site=True, wipe=True)
        for username in ("admin", "maya"):
            self.assertFalse(User.objects.get(username=username).has_completed_tour, username)
        # The visitor is re-pinned to "done" on every run (#1179).
        self.assertTrue(User.objects.get(username="visitor").has_completed_tour)

    @pytest.mark.slow
    def test_second_run_without_wipe_skips_existing_boards(self):
        # No gallery boards (#3168): only BOARD_NAMES is asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
            out, _ = _seed(demo_site=True)
        self.assertIn("already exists", out)
        for name in self.BOARD_NAMES:
            self.assertEqual(Board.objects.filter(name=name).count(), 1)
            self.assertEqual(Card.objects.filter(board__name=name).exclude(title__contains=HISTORY_TITLE_MARK).count(), self.spec_card_count(name))

    def test_refuses_without_demo_mode(self):
        with override_settings(DEMO_MODE=False):
            with self.assertRaises(CommandError):
                _seed(demo_site=True)
        self.assertFalse(User.objects.filter(username="admin").exists())

    def test_rejects_export_and_scale(self):
        with self.assertRaises(CommandError):
            _seed(demo_site=True, export=True)
        with self.assertRaises(CommandError):
            _seed(demo_site=True, scale=2)

    def test_demo_site_still_requires_force_when_debug_false(self):
        with override_settings(DEBUG=False):
            with self.assertRaises(CommandError):
                _seed(demo_site=True)

    @pytest.mark.slow
    def test_wipe_rerun_is_idempotent(self):
        # No gallery boards (#3168): only BOARD_NAMES and accounts are asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
            # #3196: Board.group is SET_NULL, so --wipe must delete the groups
            # itself. The seed uses get_or_create, so a plain reseed would pass
            # without the delete; plant state only a delete clears.
            admin = User.objects.get(username="admin")
            old_top = Group.objects.get(name="Acme Co", parent__isnull=True, owner=admin)
            Group.objects.create(name="Stale", parent=old_top, owner=admin)
            engineering = Group.objects.get(name="Engineering", parent=old_top)
            GroupLabel.objects.create(group=engineering, name="Stale label", color="#000000")
            other = User.objects.create_user(username="other-acme-owner", password="x")
            other_top = Group.objects.create(name="Acme Co", owner=other)
            _seed(demo_site=True, wipe=True)
        for name in self.BOARD_NAMES:
            self.assertEqual(Board.objects.filter(name=name).count(), 1)
            self.assertEqual(Card.objects.filter(board__name=name).exclude(title__contains=HISTORY_TITLE_MARK).count(), self.spec_card_count(name))
        self.assertEqual(User.objects.filter(username="admin").count(), 1)
        self.assertFalse(Group.objects.filter(name="Stale").exists())
        self.assertFalse(GroupLabel.objects.filter(name="Stale label").exists())
        tops = Group.objects.filter(name="Acme Co", parent__isnull=True, owner=admin)
        self.assertEqual(tops.count(), 1)
        self.assertNotEqual(tops.get().pk, old_top.pk)
        self.assertEqual(
            sorted(Group.objects.filter(parent=tops.get()).values_list("name", flat=True)),
            sorted(spec["name"] for spec in DEMO_SITE_SUBGROUPS),
        )
        self.assertEqual(GroupLabel.objects.filter(name="Internal").count(), 1)
        self.assertTrue(Group.objects.filter(pk=other_top.pk).exists())

    @pytest.mark.slow
    def test_wipe_removes_boards_retired_by_1389(self):
        """A database seeded before #1389 and reseeded with --wipe alone (no
        --reset-database) must not keep the retired showcase boards."""
        from boards.management.commands._demo_site_data import RETIRED_BOARD_NAMES

        # No gallery boards (#3168): the retired names are not among them, so
        # the expected board set is the full one less the gallery.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
            admin = User.objects.get(username="admin")
            for name in RETIRED_BOARD_NAMES:
                Board.objects.create(name=name, owner=admin)
            _seed(demo_site=True, wipe=True)
        self.assertFalse(Board.objects.filter(name__in=RETIRED_BOARD_NAMES).exists())
        self.assertEqual(
            set(Board.objects.values_list("name", flat=True)),
            (set(self.BOARD_NAMES) | self.OTHER_BOARD_NAMES) - GALLERY_NAMES,
        )

    @pytest.mark.slow
    def test_wipe_spares_same_named_boards_owned_by_someone_else(self):
        """#2774: --wipe matches name and owner, and a stranger's board does
        not stop the demo board of that name from being seeded."""
        admin = User.objects.create_user(username="admin", email="a@example.com", password="x-pw-1234")
        other = User.objects.create_user(username="someone", email="s@example.com", password="x-pw-1234")
        stale = Board.objects.create(name="Team Board", owner=admin)
        theirs = Board.objects.create(name="Team Board", owner=other)

        # "Team Board" is a gallery board, so it is the one kept (#3168).
        with _demo_site_without_gallery(keep=("Team Board",)):
            _seed(demo_site=True, wipe=True)

        self.assertFalse(Board.objects.filter(pk=stale.pk).exists())
        self.assertTrue(Board.objects.filter(pk=theirs.pk, owner=other).exists())
        self.assertFalse(theirs.cards.exists())
        self.assertFalse(theirs.memberships.exclude(user=other).exists())
        self.assertTrue(Board.objects.get(name="Team Board", owner=admin).cards.exists())

    def test_without_flag_no_demo_site_content(self):
        _seed()
        self.assertFalse(Board.objects.filter(name__in=self.BOARD_NAMES).exists())
        self.assertFalse(User.objects.filter(username="admin").exists())


_DEMO_SITE_SETTINGS = dict(
    DEBUG=True,
    DEMO_MODE=True,
    DEMO_LOGIN_USERNAME="visitor",
    DEMO_LOGIN_PASSWORD="test-visitor-pw-1",
    DEMO_ADMIN_PASSWORD="test-admin-pw-1",
    DEMO_MEMBER_PASSWORD="test-member-pw-1",
)


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class SeedDemoSiteContentTests(_PinnedDemoSiteSeed, TestCase):
    """#1034: what one ``--demo-site`` seed leaves behind, seeded once for the class.

    These tests only read the seed's output, so they share one seed (#2818).
    Each used to seed for itself, and ``SeedDemoSiteTests`` keeps the ones that
    seed with other settings, seed twice or create rows before seeding.
    """

    BOARD_NAMES = SeedDemoSiteTests.BOARD_NAMES

    def test_group_tree_holds_the_showcase_boards(self):
        """#3196: Acme Co and four subgroups; standalone boards stay ungrouped."""
        top = Group.objects.get(name="Acme Co", parent__isnull=True)
        self.assertEqual(
            {g.name: set(g.boards.values_list("name", flat=True)) for g in top.subgroups.all()},
            {
                "Engineering": {"Software Team", "Platform Program", "Rollout Waves"},
                "Operations": {"Logistics Exceptions", "Property Management", "Construction"},
                "Revenue": {"Sales Territory", "Sales Territory (Overlay)", "Deal Support", "Customer Implementation"},
                "Trust & Safety": {"Content Moderation"},
            },
        )
        self.assertFalse(top.boards.exists())
        self.assertFalse(Board.objects.filter(name__in={"Simple Kanban"} | GALLERY_NAMES, group__isnull=False).exists())
        self.assertEqual(
            set(top.subgroups.get(name="Engineering").labels.values_list("name", flat=True)),
            {"Customer-facing", "Internal"},
        )

    def test_visitor_is_member_never_group_admin_and_no_invite_link(self):
        """#3196: the published login is MEMBER on the top group only, admin owns."""
        visitor = User.objects.get(username="visitor")
        self.assertEqual(
            set(GroupMembership.objects.filter(user=visitor).values_list("group__name", "role")),
            {("Acme Co", GroupMembership.Role.MEMBER)},
        )
        self.assertEqual(
            GroupMembership.objects.get(group__name="Acme Co", user__username="admin").role,
            GroupMembership.Role.ADMIN,
        )
        # No invite link anywhere: the whole table, not just the Acme groups (#3196).
        self.assertFalse(GroupInviteLink.objects.exists())

    def test_visitor_sees_the_group_tree_through_the_api(self):
        """#3196 AC1: the sidebar's `/groups/` list holds all five groups and a
        subgroup's `/boards/` returns exactly its seeded boards."""
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(User.objects.get(username="visitor"))
        response = client.get("/api/v1/groups/", {"page_size": 200})
        self.assertEqual(response.status_code, 200)
        names = {g["name"] for g in response.data["results"]}
        self.assertTrue({"Acme Co", *(spec["name"] for spec in DEMO_SITE_SUBGROUPS)} <= names)
        engineering = Group.objects.get(name="Engineering", parent__name="Acme Co")
        response = client.get(f"/api/v1/groups/{engineering.pk}/boards/")
        self.assertEqual(response.status_code, 200)
        expected = next(spec for spec in DEMO_SITE_SUBGROUPS if spec["name"] == "Engineering")["boards"]
        self.assertEqual(sorted(b["name"] for b in response.data), sorted(expected))

    def test_visitor_reaches_every_subgroup_by_inheritance(self):
        """#3196: access resolves through the top-level membership; per-board
        memberships are kept and outrank the inherited role, so nothing the
        visitor could do before changes."""
        visitor = User.objects.get(username="visitor")
        for group in Group.objects.filter(parent__name="Acme Co"):
            self.assertTrue(user_has_group_access(visitor, group), group.name)
        board = Board.objects.get(name="Software Team")
        self.assertTrue(board.memberships.filter(user=visitor, role="member").exists())

    def test_overlay_pipeline_shows_every_stage(self):
        """#1416: the overlay board's nine-stage pipeline has cards in every
        stage. Since #1889 the stages, cards and moves are the sales_overlay
        sample's; a Lost card never passes through Won
        (DemoSiteHistoryReconciliationTests checks every card's path)."""
        board = Board.objects.get(name="Sales Territory (Overlay)")
        names = list(board.columns.order_by("position").values_list("name", flat=True))
        self.assertEqual(
            names,
            ["Identify", "Discover", "Qualify", "Shape", "Validate", "Commercial", "Commit", "Won", "Lost"],
        )
        for name in names:
            self.assertTrue(board.cards.filter(column__name=name).exists(), name)

    def test_overlay_coverage_model(self):
        """#1416/#1447/#1417: AD, Coverage, AE, SA, OAE, OSA and SVC lead the row; each AE has
        one AD, each overlay AE one overlay SA, each AD one services lead, and
        one account each is Partial and Gap."""
        board = Board.objects.get(name="Sales Territory (Overlay)")
        defs = list(SwimlaneCustomFieldDefinition.objects.filter(board=board).order_by("position"))
        order = [d.name for d in defs]
        self.assertEqual(order[:7], ["AD", "Coverage", "AE", "SA", "OAE", "OSA", "SVC"])
        by_name = {d.name: d for d in defs}
        for name in order[:7]:
            self.assertTrue(by_name[name].show_on_row and not by_name[name].is_admin_only, name)
        rows = {
            lane.name: dict(
                SwimlaneCustomFieldValue.objects.filter(swimlane=lane).values_list("field_definition__name", "value")
            )
            for lane in board.swimlanes.all()
        }
        ad_of, osa_of, svc_of = {}, {}, {}
        for r in rows.values():
            ad_of.setdefault(r["AE"], set()).add(r["AD"])
            svc_of.setdefault(r["AD"], set()).add(r["SVC"])
            if r["OAE"] != "Unassigned":
                osa_of.setdefault(r["OAE"], set()).add(r["OSA"])
        for mapping in (ad_of, osa_of, svc_of):
            self.assertTrue(all(len(v) == 1 for v in mapping.values()), mapping)
        self.assertEqual(sorted(r["Coverage"] for r in rows.values()).count("Full"), len(rows) - 2)
        self.assertEqual({r["Coverage"] for r in rows.values()}, {"Full", "Partial", "Gap"})

    def test_software_board_columns_match_spec(self):
        board = Board.objects.get(name="Software Team")
        names = list(board.columns.order_by("position").values_list("name", flat=True))
        self.assertEqual(names, ["Backlog", "In Progress", "Review", "Rollout", "Done"])

    def test_cards_have_comments_assignees_labels_and_history(self):
        for name in self.BOARD_NAMES:
            cards = Card.objects.filter(board__name=name)
            self.assertTrue(cards.filter(comments__isnull=False).exists(), name)
            self.assertTrue(cards.filter(assignee__isnull=False).exists(), name)
            self.assertTrue(cards.filter(labels__isnull=False).exists(), name)
            # Every card has at least its "created" movement.
            self.assertFalse(cards.filter(movements__isnull=True).exists(), name)

    def test_accounts_use_env_passwords_and_admin_flag(self):
        admin = User.objects.get(username="admin")
        self.assertTrue(admin.is_site_admin)
        # #1179: the admin's password is its own, never the published one.
        self.assertTrue(admin.check_password("test-admin-pw-1"))
        self.assertFalse(admin.check_password("test-visitor-pw-1"))
        visitor = User.objects.get(username="visitor")
        self.assertTrue(visitor.check_password("test-visitor-pw-1"))
        # #1179: the tour's completion PATCH is refused by the demo fence, so the
        # published visitor is seeded with it done — it must never auto-run.
        self.assertTrue(visitor.has_completed_tour)
        self.assertFalse(admin.has_completed_tour)  # unpublished accounts: tour on first login
        for username in ("maya", "jordan"):
            member = User.objects.get(username=username)
            self.assertFalse(member.is_site_admin)
            self.assertTrue(member.check_password("test-member-pw-1"))

    def test_published_account_is_not_an_admin_and_reaches_every_board(self):
        """#1179 seed contract: the credential on the login page holds no authority."""
        visitor = User.objects.get(username="visitor")
        self.assertFalse(visitor.is_site_admin)
        self.assertFalse(visitor.is_staff)
        self.assertFalse(visitor.is_superuser)
        self.assertFalse(
            BoardMembership.objects.filter(user=visitor, role=BoardMembership.Role.ADMIN).exists()
        )
        self.assertFalse(Board.objects.filter(owner=visitor).exists())
        boards = Board.objects.all()
        # Every board of the demo site and no other: there is no default demo board on it (#3507).
        self.assertEqual(boards.count(), 24)
        for board in boards:
            membership = BoardMembership.objects.get(board=board, user=visitor)
            self.assertEqual(membership.role, BoardMembership.Role.MEMBER, board.name)
            # No persistent moderator grant: editing seeded cards comes from the
            # DEMO_MODE-gated carve-out in boards.permissions, which self-disarms.
            self.assertFalse(membership.is_moderator, board.name)

    def test_every_url_value_points_at_a_reserved_domain(self):
        # Moved here from SeedDemoSiteEntityBoardsTests (#3169): it reads every URL value,
        # gallery boards' included, so it belongs on this class's full seed.
        from urllib.parse import urlsplit

        card_urls = CustomFieldValue.objects.filter(field_definition__field_type="url")
        row_urls = SwimlaneCustomFieldValue.objects.filter(field_definition__field_type="url")
        boards_with_urls = set(card_urls.values_list("card__board__name", flat=True))
        self.assertTrue({"Construction", "Sales Territory", "Logistics Exceptions"} <= boards_with_urls)
        for value in list(card_urls.values_list("value", flat=True)) + list(row_urls.values_list("value", flat=True)):
            host = urlsplit(value).hostname or ""
            self.assertTrue(host == "example.com" or host.endswith(".example.com"), value)

    def test_every_stage_on_every_seeded_board_holds_a_card(self):
        # Moved here from DemoSiteBoardStructureTests (#3169): it reads every row, gallery
        # boards' included, so it belongs on this class's full seed.
        # #2599: no stage is an empty header, on any board (overlay and connected boards included).
        subs = SubColumn.objects.select_related("column__board")
        self.assertTrue(subs.filter(column__board__name=OVERLAY).exists())
        for sub in subs:
            held = Card.objects.filter(column=sub.column, archived_at__isnull=True, gates_passed=sub.position)
            self.assertTrue(held.exists(), f"{sub.column.board.name} / {sub.column.name} / {sub.name}")

    def test_entry_requirements_use_block_and_warn_and_valid_operators(self):
        # Moved here from DemoSiteBoardStructureTests (#3169): it reads every row, gallery
        # boards' included, so it belongs on this class's full seed.
        from boards.services.entry_requirements import operators_for

        modes = {
            (OVERLAY, "Commercial"): "block", (OVERLAY, "Commit"): "warn",
            ("Customer Implementation", "UAT"): "block", ("Customer Implementation", "Live"): "warn",
            ("Platform Program", "In Delivery"): "warn",
            ("Software Development", "Testing"): "block", ("Legal & Compliance", "Approved"): "warn",
            ("Team Board", "Review"): "warn", ("Sales Pipeline", "Negotiation"): "block",
            ("Customer Support", "Escalated"): "block", ("Customer Success", "Renewal"): "block",
            ("Project Delivery", "Milestone Review"): "warn", ("Content Production", "Scheduled"): "warn",
            ("Hiring & Recruiting", "Offer Extended"): "block", ("Infrastructure & DevOps", "Change Window"): "warn",
            ("Product Roadmap", "In Build"): "warn", ("Rollout Waves", "Cutover"): "warn",
            ("Software Team", "Review"): "warn", ("Property Management", "Scheduled"): "warn",
            ("Construction", "In Progress"): "warn", ("Sales Territory", "In Progress"): "warn",
            ("Content Moderation", "Escalated"): "warn", ("Logistics Exceptions", "Awaiting Carrier"): "warn",
        }
        seeded = {
            (c.board.name, c.name): c.entry_enforcement
            for c in Column.objects.exclude(entry_enforcement=None).select_related("board")
        }
        self.assertEqual(seeded, modes)
        # The exact rows per column: dropping one or changing an operator or operand fails.
        from decimal import Decimal

        expected_rows = {
            (OVERLAY, "Commercial"): [("Deal value", "filled", None), ("Next step", "filled", None)],
            (OVERLAY, "Commit"): [("Champion", "filled", None), ("Win probability", "gte", Decimal("75"))],
            ("Customer Implementation", "UAT"): [("Go-live date", "filled", None), ("Environment", "filled", None)],
            ("Customer Implementation", "Live"): [("Implementation", "set_complete", None)],
            ("Platform Program", "In Delivery"): [("Initiative", "set_complete", None)],
            ("Software Development", "Testing"): [("Environments", "filled", None)],
            ("Legal & Compliance", "Approved"): [("Document", "filled", None)],
            ("Team Board", "Review"): [("Spec", "filled", None)],
            ("Sales Pipeline", "Negotiation"): [("Deal value", "filled", None), ("Expected close", "filled", None)],
            ("Customer Support", "Escalated"): [("Severity", "filled", None), ("Ticket", "filled", None)],
            ("Customer Success", "Renewal"): [("ARR at stake", "filled", None), ("Health score", "filled", None)],
            ("Project Delivery", "Milestone Review"): [("Milestone date", "filled", None)],
            ("Content Production", "Scheduled"): [("Publish date", "filled", None)],
            ("Hiring & Recruiting", "Offer Extended"): [("Level", "filled", None), ("Candidate profile", "filled", None)],
            ("Infrastructure & DevOps", "Change Window"): [("Maintenance window", "filled", None)],
            ("Product Roadmap", "In Build"): [("PRD", "filled", None)],
            ("Rollout Waves", "Cutover"): [("Runbook", "filled", None)],
            ("Software Team", "Review"): [("Target release", "filled", None)],
            ("Property Management", "Scheduled"): [("Vendor", "filled", None)],
            ("Construction", "In Progress"): [("Permit #", "filled", None)],
            ("Sales Territory", "In Progress"): [("Deal value", "filled", None)],
            ("Content Moderation", "Escalated"): [("Report reason", "filled", None)],
            ("Logistics Exceptions", "Awaiting Carrier"): [("Tracking link", "filled", None)],
        }
        self.assertEqual(set(expected_rows), set(modes))
        for (board_name, column_name), rows in expected_rows.items():
            actual = [
                (
                    (r.field_set.name if r.operator == "set_complete" else r.field_definition.name),
                    r.operator,
                    None if r.operand is None else Decimal(str(r.operand)),
                )
                for r in ColumnEntryRequirement.objects.filter(
                    column__board__name=board_name, column__name=column_name
                ).select_related("field_definition", "field_set").order_by("position")
            ]
            self.assertEqual(actual, rows, (board_name, column_name))
        for req in ColumnEntryRequirement.objects.select_related("field_definition", "field_set", "column"):
            # Requirements live only on columns that evaluate them.
            self.assertIn((req.column.board.name, req.column.name), modes)
            if req.operator == "set_complete":
                self.assertIsNotNone(req.field_set_id)
                self.assertEqual(req.field_set.board_id, req.column.board_id)
                continue
            field = req.field_definition
            self.assertEqual(field.board_id, req.column.board_id)
            self.assertIn(req.operator, operators_for(field.field_type, is_dimension=field.is_dimension))
        self.assertTrue(ColumnEntryRequirement.objects.filter(operator="set_complete").exists())

    def test_it_is_the_largest_board_on_the_site(self):
        # Moved here from DemoSiteFlagshipOverlayTests (#3169): it needs this class's full seed.
        # By the cards on its face: the archived Analytics history (#2759) grows with
        # a board's lanes, not with what a visitor sees.
        counts = {b.name: b.cards.filter(archived_at__isnull=True).count() for b in Board.objects.all()}
        self.assertEqual(len(counts), 24)
        overlay = counts.pop(OVERLAY)
        self.assertGreaterEqual(overlay, 130)
        self.assertGreater(overlay, max(counts.values()))

    def test_seeded_text_names_no_internal_codename(self):
        # Moved here from DemoSiteFlagshipOverlayTests (#3169): it reads every row, gallery
        # boards' included, so it belongs on this class's full seed.
        from boards.models import Label
        texts = list(Card.objects.values_list("title", flat=True)) + list(Card.objects.values_list("description", flat=True))
        texts += list(Board.objects.values_list("name", flat=True)) + list(Board.objects.values_list("description", flat=True))
        texts += list(CardComment.objects.values_list("body", flat=True))
        texts += list(Label.objects.values_list("name", flat=True))
        texts += list(Swimlane.objects.values_list("name", flat=True))
        texts += list(Column.objects.values_list("name", flat=True))
        for field in ("from_value", "to_value", "item_text"):
            texts += list(CardActivity.objects.values_list(field, flat=True))
        for text in texts:
            lowered = (text or "").lower()
            self.assertNotIn("second chair", lowered)
            self.assertNotIn("second_chair", lowered)

    def test_every_connected_pair_is_linked_on_the_full_site(self):
        # DemoSiteConnectedBoardsTests seeds no gallery board; the full set of links,
        # the gallery pairs (#3507) included, is held here.
        from boards.management.commands._demo_site_connected import DEFAULT_CHILD_BOARDS, LINKS

        links = CardParentLink.objects.select_related("parent", "child")
        self.assertEqual(
            sorted(links.values_list("parent__board__name", "parent__title", "child__board__name", "child__title")),
            sorted(row[:4] for row in LINKS),
        )
        self.assertEqual({(row[0], row[2]) for row in LINKS}, set(DEFAULT_CHILD_BOARDS.items()))
        parents = {link.parent_id for link in links}
        for link in links:
            self.assertIsNone(link.parent.archived_at)
            self.assertIsNone(link.child.archived_at)
            self.assertNotIn(link.child_id, parents)
        for parent, child in DEFAULT_CHILD_BOARDS.items():
            with self.subTest(parent):
                board = Board.objects.get(name=parent)
                self.assertTrue(board.cards_can_have_children)
                self.assertEqual(board.default_child_board.name, child)
                planned = links.filter(
                    parent__board=board, needed_at_column__isnull=False, planned_released_at__isnull=True,
                )
                self.assertTrue(planned.exists())
                for link in planned:
                    self.assertEqual(link.needed_at_column.board_id, board.pk)
                    self.assertGreater(link.needed_at_column.position, link.parent.column.position)
                    # Work that is not needed yet has not started.
                    self.assertEqual(link.child.column.position, 0, link.child.title)
        others = Board.objects.exclude(name__in=DEFAULT_CHILD_BOARDS)
        self.assertFalse(others.filter(cards_can_have_children=True).exists())

    def test_a_blocking_column_holds_no_card_that_does_not_meet_it(self):
        # #3507: a Block column would have refused the card. The one exception is
        # the overlay's forced move, which has its override.
        from boards.models import CardOverride
        from boards.services.entry_requirements import unmet_requirements

        forced = set(
            CardOverride.objects.filter(kind=CardOverride.Kind.ENTRY_REQUIREMENTS).values_list("card_id", flat=True)
        )
        self.assertEqual(len(forced), 1)
        checked = 0
        for column in Column.objects.exclude(entry_enforcement=None):
            for card in column.cards.filter(archived_at__isnull=True).select_related("board"):
                unmet = unmet_requirements(column=column, card=card, swimlane_id=card.swimlane_id)
                where = f"{card.board.name} / {column.name} / {card.title}"
                if column.entry_enforcement == Column.EntryEnforcement.BLOCK:
                    checked += 1
                    self.assertEqual(bool(unmet), card.pk in forced, where)
                else:
                    # A Warn column recorded what was missing on the move in.
                    record = card.movements.filter(to_column=column).order_by("-moved_at", "-id").first().entry_unmet
                    self.assertEqual([i["field_name"] for i in record or ()], [i["field_name"] for i in unmet], where)
        self.assertGreater(checked, 60)

    def test_sales_flavored_lane_history_stays_on_the_sales_boards(self):
        # Split from DemoSiteFlagshipOverlayTests (#3169): it reads every board.
        from boards.models import SwimlaneHealthChange

        sales = {"Sales Territory", OVERLAY}
        flavored = SwimlaneHealthChange.objects.filter(note__icontains="champion")
        self.assertTrue(flavored.filter(swimlane__board__name__in=sales).exists())
        self.assertFalse(flavored.exclude(swimlane__board__name__in=sales).exists())

    def test_visitor_is_not_attributed_seeded_content(self):
        visitor = User.objects.get(username="visitor")
        self.assertFalse(CardMovement.objects.filter(moved_by=visitor).exists())
        self.assertFalse(Card.objects.filter(assignee=visitor).exists())
        # #1363 narrows the rule to "receives notifications, may be @mentioned";
        # the visitor still never authors seeded content.
        self.assertFalse(CardComment.objects.filter(author=visitor).exists())
        self.assertFalse(CardChecklist.objects.filter(created_by=visitor).exists())
        self.assertFalse(CardRelation.objects.filter(created_by=visitor).exists())

    def test_locks_down_uploads_and_registration(self):
        from accounts.models import SiteSetting

        setting = SiteSetting.get()
        self.assertFalse(setting.uploads_enabled)
        self.assertEqual(setting.registration_mode, SiteSetting.RegistrationMode.CLOSED)

    # #2607: every activity type the product can emit is in the seeded corpus.

    def test_every_event_type_appears_at_least_once(self):
        seeded = set(CardActivity.objects.values_list("event_type", flat=True).distinct())
        # Derived from the model's choices, so a type added without a seed fails here.
        # Except extension_edited (#2452): only an installed card extension emits it,
        # and the demo has none, so a row would describe a section nobody can see.
        unseeded = {CardActivity.EventType.EXTENSION_EDITED.value}
        self.assertEqual(sorted(set(CardActivity.EventType.values) - seeded), sorted(unseeded))

    def test_dimension_plans_match_their_history(self):
        """#2703: each seeded plan is what its three history rows say it is."""
        from boards.models import CardDimensionPlan

        ET = CardActivity.EventType
        plans = list(CardDimensionPlan.objects.select_related("card", "field_definition", "owner"))
        self.assertEqual(sorted(p.field_definition.name for p in plans), ["Design review", "Legal review", "Security review"])  # Design review: Product Roadmap (#2774)
        for plan in plans:
            rows = CardActivity.objects.filter(card=plan.card, item_text=plan.field_definition.name)
            self.assertEqual(
                {r.event_type: r.to_value for r in rows if r.event_type.startswith("dimension_")},
                {
                    ET.DIMENSION_OWNER_CHANGED: plan.owner.username,
                    ET.DIMENSION_NEXT_ACTION_CHANGED: plan.next_action,
                    ET.DIMENSION_TARGET_DATE_CHANGED: plan.target_date.isoformat(),
                },
            )
        # One plan is overdue, so the card face has something needing attention.
        self.assertTrue(any(p.target_date < timezone.localdate() for p in plans))

    def test_blocks_overrides_and_links_have_their_backing_rows(self):
        from boards.models import CardOverride

        ET = CardActivity.EventType
        # An open block mirrors onto the card; a cleared one has its resolution.
        self.assertTrue(CardBlock.objects.filter(unblocked_at__isnull=True, card__blocked_at__isnull=False).exists())
        self.assertTrue(CardBlock.objects.filter(unblocked_at__isnull=False).exclude(resolution="").exists())
        self.assertEqual(CardActivity.objects.filter(event_type=ET.BLOCKED).count(), CardBlock.objects.count())
        # An override has both its audit row and its history row, per card.
        forced = set(CardOverride.objects.values_list("card_id", flat=True))
        self.assertEqual(forced, set(CardActivity.objects.filter(event_type=ET.OVERRIDE_USED).values_list("card_id", flat=True)))
        # History names the column on every seeded override (#2571).
        for row in CardActivity.objects.filter(event_type=ET.OVERRIDE_USED):
            self.assertIn(row.column_name, set(row.card.overrides.values_list("column_name", flat=True)), row.card.title)


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class SeedDemoSiteShowcaseTests(_PinnedDemoSiteSeed, TestCase):
    """#1363: the showcase boards show off the product and do not read as all-stale."""

    BOARD_NAMES = SeedDemoSiteTests.BOARD_NAMES

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): every assertion is about BOARD_NAMES. The visitor's
        # notifications come from a fixed list of showcase boards, so the tests that read
        # every Notification row see the same rows (test_visitor_has_a_nonempty_unread_inbox
        # pins the boards).
        with _demo_site_without_gallery():
            super().setUpTestData()
        cls.visitor = User.objects.get(username="visitor")

    def _cards(self, name):
        # The board's face, without the #2759 Analytics history cards.
        return Card.objects.filter(board__name=name).exclude(title__contains=HISTORY_TITLE_MARK)

    def test_each_board_has_checklists_partly_done(self):
        for name in self.BOARD_NAMES:
            items = CardChecklist.objects.filter(card__board__name=name)
            self.assertGreaterEqual(items.values("card").distinct().count(), 5, name)
            self.assertTrue(items.filter(is_checked=True).exists(), name)
            self.assertTrue(items.filter(is_checked=False).exists(), name)

    def test_each_board_has_card_custom_fields_with_one_pinned_and_values_on_most_cards(self):
        # The overlay board is the sales_overlay sample, with every field type
        # (test_sample_boards holds it to that).
        for name in SeedDemoSiteTests.HAND_BUILT:
            defs = CustomFieldDefinition.objects.filter(board__name=name)
            # Up to 3 plain fields, plus the dimension fields #2597 adds as tracks.
            self.assertTrue(1 <= defs.filter(is_dimension=False).count() <= 3, name)
            self.assertTrue(defs.filter(show_on_card=True).exists(), name)
            self.assertLessEqual(
                defs.filter(show_on_card=True).count(), CustomFieldDefinition.MAX_PINNED_PER_BOARD, name
            )
            with_values = self._cards(name).filter(custom_field_values__isnull=False).distinct().count()
            self.assertGreater(with_values, self._cards(name).count() // 2, name)
            # Dropdown values must be one of the definition's choices, or the
            # card editor would show a value it cannot offer.
            for value in CustomFieldValue.objects.filter(field_definition__in=defs, field_definition__field_type="dropdown"):
                self.assertIn(value.value, value.field_definition.choices_json, name)

    def test_each_board_has_public_and_admin_only_swimlane_fields_on_every_lane(self):
        for name in self.BOARD_NAMES:
            board = Board.objects.get(name=name)
            defs = SwimlaneCustomFieldDefinition.objects.filter(board=board)
            self.assertTrue(defs.filter(is_admin_only=False).exists(), name)
            self.assertTrue(defs.filter(is_admin_only=True).exists(), name)
            if name not in SeedDemoSiteTests.HAND_BUILT:
                # The sample leaves an optional row field empty where the
                # account has nothing to record (e.g. no overlay products yet).
                continue
            for lane in board.swimlanes.all():
                self.assertEqual(
                    SwimlaneCustomFieldValue.objects.filter(swimlane=lane).count(), defs.count(), lane.name
                )

    def test_each_board_has_relations_including_an_active_blocker(self):
        # The hand-built boards. The overlay board carries its sample's own
        # relations (two, since #1448) instead: DemoSiteOverlayBoardTests
        # test_the_board_carries_the_sample_relations.
        for name in SeedDemoSiteTests.HAND_BUILT:
            rels = CardRelation.objects.filter(from_card__board__name=name)
            self.assertGreaterEqual(rels.count(), 3, name)
            self.assertFalse(rels.exclude(to_card__board__name=name).exists(), name)
            # An active blocker: the blocking card is not yet done.
            self.assertTrue(
                rels.filter(relation_type=CardRelation.Type.BLOCKS, from_card__column__is_done=False).exists(),
                name,
            )
            # Symmetric relations are stored normalized, as the API stores them.
            for rel in rels.filter(relation_type=CardRelation.Type.RELATES_TO):
                self.assertLess(rel.from_card_id, rel.to_card_id, name)

    def test_software_team_has_fictional_mr_and_pr_refs(self):
        refs = CardExternalRef.objects.filter(card__board__name="Software Team")
        self.assertGreaterEqual(refs.count(), 3)
        self.assertEqual(
            set(refs.values_list("provider", flat=True)),
            {CardExternalRef.Provider.GITLAB, CardExternalRef.Provider.GITHUB},
        )
        for ref in refs:
            ref.full_clean()
            self.assertIn(".example.com/", ref.url)

    def test_visitor_has_a_nonempty_unread_inbox(self):
        inbox = Notification.objects.filter(recipient=self.visitor)
        self.assertGreaterEqual(inbox.count(), 5)
        # Spread across every showcase board, and every row points at a card.
        self.assertEqual(set(inbox.values_list("board__name", flat=True)), set(self.BOARD_NAMES))
        self.assertFalse(inbox.filter(card__isnull=True).exists())

    def test_visitor_sees_every_seeded_notification_through_the_api(self):
        """The list endpoint (and so the navbar inbox) returns unread rows only,
        so a row seeded as read would be invisible. Every seeded row must come
        back, covering all six action types."""
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(self.visitor)
        resp = client.get("/api/v1/notifications/")
        self.assertEqual(resp.status_code, 200)
        rows = resp.json()
        rows = rows["results"] if isinstance(rows, dict) else rows
        seeded = Notification.objects.filter(recipient=self.visitor)
        self.assertEqual({r["id"] for r in rows}, set(seeded.values_list("pk", flat=True)))
        self.assertEqual(
            {r["action_type"] for r in rows},
            {"mentioned", "assigned", "card_moved", "comment_added", "stale", "due_soon"},
        )

    def test_no_seeded_notification_credits_the_recipient(self):
        """Product invariant: nobody is notified about their own action."""
        for notification in Notification.objects.all():
            self.assertNotEqual(notification.actor_id, notification.recipient_id, notification.verb)
        people = set(User.objects.filter(username__in=["admin", "maya", "jordan"]).values_list("pk", flat=True))
        for notification in Notification.objects.filter(recipient=self.visitor):
            if notification.action_type in ("stale", "due_soon"):
                # System alerts, as notify_stale_cards / notify_due_soon create them.
                self.assertIsNone(notification.actor_id, notification.verb)
            else:
                self.assertIn(notification.actor_id, people, notification.verb)

    def test_visitor_notifications_agree_with_their_cards(self):
        inbox = Notification.objects.filter(recipient=self.visitor).select_related("card", "actor")
        for n in inbox:
            last = n.card.movements.order_by("-moved_at").first()
            if n.action_type == "mentioned":
                self.assertTrue(
                    n.card.comments.filter(author=n.actor, body__contains="@visitor").exists(), n.verb
                )
            elif n.action_type == "card_moved":
                self.assertEqual(n.actor_id, last.moved_by_id, n.verb)
                self.assertIn(last.to_column_name, n.verb)
            elif n.action_type == "stale":
                self.assertFalse(n.card.column.is_done, n.verb)
                self.assertLess(last.moved_at, timezone.now() - timezone.timedelta(days=7), n.verb)
            elif n.action_type == "assigned":
                # #1889: the card's history records the assignment the
                # notification reports, by its actor, at its time; the card has
                # moved on since, so the visitor is never its assignee.
                self.assertTrue(
                    n.card.activities.filter(
                        event_type="assignee_change", to_value="visitor", actor=n.actor, created_at=n.created_at,
                    ).exists(),
                    n.verb,
                )
                self.assertNotEqual(n.card.assignee_id, n.recipient_id, n.verb)
            elif n.action_type == "due_soon":
                self.assertIsNotNone(n.card.due_date, n.verb)
                self.assertLessEqual(n.card.due_date, timezone.localdate() + timezone.timedelta(days=1), n.verb)
            self.assertLessEqual(n.created_at, timezone.now(), n.verb)

    def test_staleness_mix_per_board_and_never_on_done_cards(self):
        """Fresh, aging and stale all present; stale is the minority (#1363).

        Mirrors the card tint: stale at >= staleness_threshold_days since the
        last move, aging once stale_warning_pct percent of the threshold is
        used (threshold * pct / 100, #1841).
        """
        now = timezone.now()
        for name in self.BOARD_NAMES:
            board = Board.objects.get(name=name)
            threshold = board.staleness_threshold_days
            warn = threshold * board.stale_warning_pct / 100
            buckets = {"fresh": 0, "aging": 0, "stale": 0}
            # Archived cards are off the board, so they show no tint (#1889:
            # the overlay board archives some closed deals).
            # Nor does a done card, so a won deal may be older than its delivery work (#3507).
            shown = self._cards(name).filter(archived_at__isnull=True).exclude(title__in=_older_done_cards(name))
            for card in shown.select_related("column"):
                last = card.movements.filter(movement_type="move").order_by("-moved_at").first().moved_at
                days = (now - last).total_seconds() / 86400
                bucket = "stale" if days >= threshold else "aging" if days >= warn else "fresh"
                buckets[bucket] += 1
                if card.column.is_done:
                    self.assertEqual(bucket, "fresh", f"{name}: {card.title}")
            self.assertGreaterEqual(buckets["fresh"], 8, (name, buckets))
            self.assertGreaterEqual(buckets["aging"], 2, (name, buckets))
            self.assertGreaterEqual(buckets["stale"], 2, (name, buckets))
            # Stale stays the minority; the bound scales with the board's volume (#2597).
            self.assertLessEqual(buckets["stale"], max(5, sum(buckets.values()) // 10), (name, buckets))

    def test_due_date_mix_per_board_and_never_overdue_when_done(self):
        today = timezone.localdate()
        for name in self.BOARD_NAMES:
            cards = self._cards(name)
            overdue = cards.filter(due_date__lt=today)
            self.assertTrue(1 <= overdue.count() <= max(5, cards.count() // 6), name)
            self.assertTrue(cards.filter(due_date=today).exists(), name)
            self.assertTrue(cards.filter(due_date__gt=today).exists(), name)
            self.assertTrue(cards.filter(due_date__isnull=True).exists(), name)
            self.assertFalse(overdue.filter(column__is_done=True).exists(), name)
            self.assertFalse(cards.filter(column__is_done=True, due_date__isnull=False).exists(), name)

    def test_generic_board_fixtures_are_unchanged_by_demo_site(self):
        """The #1125 schemathesis rows on the generic board, seeded beside a demo site, are untouched."""
        with _demo_site_without_gallery():
            _seed()
        board = Board.objects.get(name=BOARD_NAME)
        field = CustomFieldDefinition.objects.get(board=board)
        self.assertEqual((field.name, field.field_type, field.show_on_card), ("Story Points", "number", True))
        self.assertEqual(CustomFieldValue.objects.filter(field_definition=field).count(), 1)
        # Exactly the one member-owned relation seeded for the schema-fuzz (#1570);
        # the demo-site showcase relations must not leak onto this board.
        self.assertEqual(CardRelation.objects.filter(from_card__board=board).count(), 1)
        self.assertFalse(CardExternalRef.objects.filter(card__board=board).exists())


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class SeedDemoSiteEntityBoardsTests(TestCase):
    """#1389: the swimlane-as-entity boards, as the visitor sees them."""

    #: The entity boards #1389 added, plus Rollout Waves (#1406), each with
    #: exactly three pinned row fields.
    ENTITY_BOARDS = SeedDemoSiteTests.BOARD_NAMES[1:]

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): every assertion is about ENTITY_BOARDS or Logistics
        # Exceptions. The read-every-URL test lives in SeedDemoSiteContentTests (full seed).
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        cls.visitor = User.objects.get(username="visitor")

    def _full_as_visitor(self, board):
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(self.visitor)
        resp = client.get(f"/api/v1/boards/{board.id}/full/")
        self.assertEqual(resp.status_code, 200, board.name)
        return resp.json()

    def test_visitor_reads_the_pinned_row_values_but_not_the_admin_only_ones(self):
        for name in self.ENTITY_BOARDS:
            board = Board.objects.get(name=name)
            data = self._full_as_visitor(board)
            pinned = set(
                SwimlaneCustomFieldDefinition.objects.filter(board=board, show_on_row=True).values_list("id", flat=True)
            )
            hidden = set(
                SwimlaneCustomFieldDefinition.objects.filter(board=board, is_admin_only=True).values_list("id", flat=True)
            )
            self.assertTrue(hidden, name)  # both visibility modes stay on show
            for lane in data["swimlanes"]:
                seen = {v["field_definition"] for v in lane["custom_field_values"]}
                self.assertEqual(seen & pinned, pinned, (name, lane["name"]))
                self.assertFalse(seen & hidden, (name, lane["name"]))

    def test_person_fields_differ_per_row(self):
        """AE, SA and manager values are distinct per swimlane (fictional names)."""
        person_fields = {
            "Property Management": ["Property manager"],
            "Construction": ["Project manager"],
            "Sales Territory": ["AE", "SA", "Region"],
            "Content Moderation": ["Moderator lead"],
        }
        for board_name, fields in person_fields.items():
            for field in fields:
                values = list(
                    SwimlaneCustomFieldValue.objects.filter(
                        swimlane__board__name=board_name, field_definition__name=field
                    ).values_list("value", flat=True)
                )
                lanes = Board.objects.get(name=board_name).swimlanes.count()
                self.assertEqual(len(values), lanes, (board_name, field))
                self.assertEqual(len(set(values)), lanes, (board_name, field))

    def test_property_management_shows_unit_on_the_card_and_issue_type_labels(self):
        board = Board.objects.get(name="Property Management")
        self.assertEqual(
            set(board.labels.values_list("name", flat=True)),
            {"Plumbing", "Electrical", "HVAC", "Pest", "Appliance", "Turnover"},
        )
        unit = CustomFieldDefinition.objects.get(board=board, name="Unit")
        self.assertEqual(unit.field_type, "text")
        self.assertTrue(unit.show_on_card)
        cards = board.cards.exclude(title__contains=HISTORY_TITLE_MARK)
        self.assertEqual(CustomFieldValue.objects.filter(field_definition=unit).count(), cards.count())
        self.assertFalse(cards.filter(labels__isnull=True).exists())

    def test_sales_territory_shows_deal_value_and_crm_link_on_cards(self):
        board = Board.objects.get(name="Sales Territory")
        deal = CustomFieldDefinition.objects.get(board=board, name="Deal value")
        crm = CustomFieldDefinition.objects.get(board=board, name="CRM record")
        self.assertEqual((deal.field_type, deal.show_on_card), ("number", True))
        self.assertEqual((crm.field_type, crm.show_on_card), ("url", True))
        self.assertGreaterEqual(CustomFieldValue.objects.filter(field_definition=deal).count(), 5)
        self.assertGreaterEqual(CustomFieldValue.objects.filter(field_definition=crm).count(), 5)

    def test_every_seeded_value_is_one_the_api_would_store(self):
        """Values round-trip the API normalizer unchanged (URL, number, date,
        multi-select canonical form), so editing a seeded card in the demo
        never trips over a value the seed wrote but the API refuses."""
        from boards.serializers import _normalize_custom_field_value

        demo_boards = SeedDemoSiteTests.BOARD_NAMES
        rows = list(
            CustomFieldValue.objects.filter(card__board__name__in=demo_boards).select_related("field_definition")
        ) + list(
            SwimlaneCustomFieldValue.objects.filter(swimlane__board__name__in=demo_boards)
            .select_related("field_definition")
        )
        types = set()
        for row in rows:
            types.add(row.field_definition.field_type)
            self.assertEqual(_normalize_custom_field_value(row.field_definition, row.value), row.value, row.value)
        self.assertTrue({"text", "number", "date", "dropdown", "url", "multi_select"} <= types, types)

    def test_display_options_are_valid_and_used(self):
        from boards.custom_field_types import CHOICE_COLOR_KEYS

        demo_boards = SeedDemoSiteTests.BOARD_NAMES
        defs = list(CustomFieldDefinition.objects.filter(board__name__in=demo_boards)) + list(
            SwimlaneCustomFieldDefinition.objects.filter(board__name__in=demo_boards)
        )
        colored = formatted = 0
        for d in defs:
            if d.choice_colors:
                colored += 1
                self.assertIn(d.field_type, ("dropdown", "multi_select"), d.name)
                self.assertLessEqual(set(d.choice_colors), set(d.choices_json), d.name)
                self.assertLessEqual(set(d.choice_colors.values()), set(CHOICE_COLOR_KEYS), d.name)
            if d.number_prefix or d.number_suffix or d.number_decimals is not None:
                formatted += 1
                self.assertEqual(d.field_type, "number", d.name)
                self.assertLessEqual(len(d.number_prefix), 10, d.name)
        self.assertGreater(colored, 0)
        self.assertGreater(formatted, 0)

    def test_date_values_count_from_the_day_of_the_reset(self):
        today = timezone.localdate()
        etas = CustomFieldValue.objects.filter(card__board__name="Logistics Exceptions", field_definition__name="ETA")
        self.assertTrue(etas.exists())
        for eta in etas:
            self.assertGreaterEqual(datetime.date.fromisoformat(eta.value), today, eta.value)


@override_settings(**_DEMO_SITE_SETTINGS)
class DemoSiteResetIsDeterministicTests(TestCase):
    """#1389: an hourly reset reproduces the same boards, fields and values."""

    @staticmethod
    def _snapshot():
        names = SeedDemoSiteTests.BOARD_NAMES
        cards = list(
            Card.objects.filter(board__name__in=names).order_by("board__name", "title").values_list(
                "board__name", "title", "column__name", "swimlane__name", "priority", "due_date", "assignee__username",
            )
        )
        card_values = sorted(
            CustomFieldValue.objects.filter(card__board__name__in=names).values_list(
                "card__board__name", "card__title", "field_definition__name", "value",
            )
        )
        row_values = sorted(
            SwimlaneCustomFieldValue.objects.filter(swimlane__board__name__in=names).values_list(
                "swimlane__board__name", "swimlane__name", "field_definition__name", "value",
                "field_definition__is_admin_only", "field_definition__show_on_row",
            )
        )
        labels = sorted(
            Card.objects.filter(board__name__in=names).values_list("board__name", "title", "labels__name"),
            key=str,
        )
        last_moves = sorted(
            (c.board.name, c.title, (timezone.now() - c.movements.order_by("-moved_at").first().moved_at).days)
            for c in Card.objects.filter(board__name__in=names).select_related("board")
        )
        return cards, card_values, row_values, labels, last_moves

    def _assert_reseed_reproduces_at(self, instant):
        """Seed, wipe and reseed with the clock held just before a boundary (#2812)."""
        # One instant for both seeds AND both snapshots: ``last_moves`` ages are
        # whole days from "now", and history stamps sit whole hours from midnight.
        with _frozen_now(instant):
            _seed(demo_site=True)
            first = self._snapshot()
            _seed(demo_site=True, wipe=True)
            self.assertEqual(first, self._snapshot())
        # ``instant`` is in the past, so a seed path reading the real clock would
        # date a move after it.
        self.assertGreaterEqual(min(days for _, _, days in first[4]), 0)
        # The boundary is a live one: a second later the same rows give other
        # ages, which is what a run on an unfrozen clock compared.
        with _frozen_now(instant + datetime.timedelta(seconds=1)):
            self.assertNotEqual(
                first[4], self._snapshot()[4],
                "no seeded card's last move falls on this boundary any more; pick an hour that has one",
            )

    @staticmethod
    def _yesterday_at(hour):
        """The last tenth of a second of ``hour``:59 UTC, yesterday."""
        yesterday = timezone.now() - datetime.timedelta(days=1)
        return yesterday.replace(hour=hour, minute=59, second=59, microsecond=900_000)

    @pytest.mark.slow
    def test_wipe_and_reseed_reproduces_the_same_content(self):
        # 18:59 -> 19:00 UTC is the boundary the #2812 failure crossed.
        self._assert_reseed_reproduces_at(self._yesterday_at(18))

    @pytest.mark.slow
    def test_wipe_and_reseed_reproduces_the_same_content_before_utc_midnight(self):
        # This one is about the clock boundary; _snapshot reads no gallery board (#3168).
        with _demo_site_without_gallery():
            self._assert_reseed_reproduces_at(self._yesterday_at(23))


class DemoSiteRolloutBoardTests(TestCase):
    """#1406: the multi-site rollout showcase, with its own lane entity and row fields."""

    @staticmethod
    def spec():
        from boards.management.commands._demo_site_data import BOARDS, ROLLOUT_BOARD_NAME

        return next(b for b in BOARDS if b["name"] == ROLLOUT_BOARD_NAME)

    def test_the_spec_is_distinct_from_the_boards_it_must_not_overlap(self):
        from boards.management.commands._demo_site_data import BOARDS

        spec = self.spec()
        self.assertNotEqual(spec["name"], "Customer Implementation")
        others = [b for b in BOARDS if b["name"] != spec["name"]]
        # The "seed skips an existing name" rule would silently drop a duplicate.
        self.assertEqual(len({b["name"] for b in BOARDS}), len(BOARDS))
        for name in ("Property Management", "Sales Territory", "Customer Implementation"):
            other = next(b for b in others if b["name"] == name)
            self.assertFalse({f[0] for f in other["swimlane_fields"]} & {f[0] for f in spec["swimlane_fields"]}, name)
            self.assertFalse({n for n, _c in other["labels"]} & {n for n, _c in spec["labels"]}, name)
            self.assertFalse({f[0] for f in other["card_fields"]} & {f[0] for f in spec["card_fields"]}, name)

    def test_the_spec_follows_the_entity_board_pattern(self):
        spec = self.spec()
        self.assertEqual(len(spec["swimlanes"]), 4)
        self.assertTrue(16 <= len(spec["cards"]) <= 20)
        pinned = [f for f in spec["swimlane_fields"] if f[3] and not f[4]]
        self.assertEqual(len(pinned), 3)
        self.assertEqual(len([f for f in spec["swimlane_fields"] if f[4]]), 1)
        for values in spec["swimlane_field_values"].values():
            self.assertEqual(set(values), {f[0] for f in spec["swimlane_fields"]})
        # A spread of card ages: some fresh, some past the aging line.
        ages = {c[8] for c in spec["cards"]}
        self.assertTrue(min(ages) <= 1 and max(ages) >= 8)
        # Reserved-domain URLs only, and no pricing / tier language.
        text = repr(spec)
        self.assertNotIn("http://", text)
        for url in [v for vals in spec["card_field_values"].values() for v in vals.values() if str(v).startswith("https://")]:
            self.assertRegex(url, r"^https://[a-z.]+\.example\.com/")
        for word in ("pricing", "tier", "seat", "license", "licence", "subscription"):
            self.assertNotIn(word, text.lower())

    @override_settings(**_DEMO_SITE_SETTINGS)
    # #3307: seeds the demo site (>= ~10 s on Postgres CI).
    @pytest.mark.slow
    def test_seeded_board_counts_and_field_visibility(self):
        # No gallery boards (#3169): only the Rollout Waves board is asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        spec = self.spec()
        board = Board.objects.get(name=spec["name"])
        self.assertEqual(board.swimlanes.count(), 4)
        live = Card.objects.filter(board=board, archived_at__isnull=True)
        self.assertEqual(live.count(), len(spec["cards"]))
        self.assertEqual(
            set(SwimlaneCustomFieldDefinition.objects.filter(board=board, show_on_row=True).values_list("name", flat=True)),
            {"Wave lead", "Target go-live", "Sites in wave"},
        )
        hidden = SwimlaneCustomFieldDefinition.objects.get(board=board, is_admin_only=True)
        self.assertEqual(hidden.name, "Sponsor of record")
        self.assertFalse(hidden.show_on_row)
        # The row date counts from the day of the reset, not a fixed date.
        lane = board.swimlanes.get(name="Wave 2: Regional offices")
        value = SwimlaneCustomFieldValue.objects.get(swimlane=lane, field_definition__name="Target go-live")
        self.assertEqual(value.value, (timezone.localdate() + datetime.timedelta(days=12)).isoformat())

    def test_each_wave_cards_agree_with_its_target_go_live(self):
        """The board answers "which waves are ready to go live", so a wave that
        has not reached its target date cannot hold a Complete card, and a wave
        past its date holds nothing before Stabilizing.

        Ages and due dates tell the same story: a card cannot have entered a
        post-go-live column (Stabilizing, Complete) before its wave went live,
        and an open card of a wave not yet live is due by the wave's date."""
        spec = self.spec()
        names = [c[0] for c in spec["columns"]]
        lanes = [n for n, _c in spec["swimlanes"]]
        for lane_i, lane in enumerate(lanes):
            marker, offset = spec["swimlane_field_values"][lane]["Target go-live"]
            self.assertEqual(marker, "days_from_today")
            cards = [c for c in spec["cards"] if c[3] == lane_i]
            cols = [c[2] for c in cards]
            if offset > 0:
                self.assertNotIn(names.index("Complete"), cols, lane)
            else:
                self.assertGreaterEqual(min(cols), names.index("Stabilizing"), lane)
            for title, _d, col_i, _l, _p, _a, _labels, _comments, age, due in cards:
                if col_i >= names.index("Stabilizing"):
                    # Days since go-live is -offset; the card's last move
                    # (``age`` days ago) cannot predate it.
                    self.assertLessEqual(age, -offset, (lane, title))
                elif offset > 0 and due is not None:
                    self.assertLessEqual(due, offset, (lane, title))

    @override_settings(**_DEMO_SITE_SETTINGS)
    # #3307: seeds the demo site (>= ~10 s on Postgres CI).
    @pytest.mark.slow
    def test_a_reseed_writes_the_same_board(self):
        def snapshot():
            board = Board.objects.get(name="Rollout Waves")
            cards = sorted(
                (
                    c.title, c.column.name, c.swimlane.name, c.priority, c.assignee.username if c.assignee else None,
                    c.due_date, tuple(sorted(c.labels.values_list("name", flat=True))),
                )
                for c in Card.objects.filter(board=board).select_related("column", "swimlane", "assignee").prefetch_related("labels")
            )
            lane_values = sorted(
                (v.swimlane.name, v.field_definition.name, v.value)
                for v in SwimlaneCustomFieldValue.objects.filter(swimlane__board=board).select_related("swimlane", "field_definition")
            )
            card_values = sorted(
                CustomFieldValue.objects.filter(card__board=board).values_list(
                    "card__title", "field_definition__name", "value",
                )
            )
            checklists = sorted(
                CardChecklist.objects.filter(card__board=board).values_list("card__title", "text", "is_checked", "position")
            )
            relations = sorted(
                CardRelation.objects.filter(from_card__board=board).values_list(
                    "from_card__title", "relation_type", "to_card__title",
                )
            )
            return cards, lane_values, card_values, checklists, relations

        # Due dates and lane values count back from "today" at seed time, so one
        # frozen instant covers both seeds; a live clock fails across UTC midnight (#2812).
        # No gallery boards (#3169): the snapshot is of the Rollout Waves board alone.
        with _frozen_now(timezone.now()), _demo_site_without_gallery():
            _seed(demo_site=True)
            first = snapshot()
            _seed(demo_site=True, wipe=True, force=True)
            self.assertEqual(snapshot(), first)


class DemoSiteDataModuleTests(TestCase):
    """#1363: the showcase content stays deterministic and off the ``random`` stream."""

    def test_demo_site_data_never_uses_random(self):
        import ast
        import inspect

        from boards.management.commands import _demo_site_data

        tree = ast.parse(inspect.getsource(_demo_site_data))
        names = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                names.add(node.module or "")
            elif isinstance(node, ast.Name):
                names.add(node.id)
        self.assertNotIn("random", names)

    def test_every_card_has_an_explicit_age_and_due_offset(self):
        from boards.management.commands._demo_site_data import BOARDS

        for spec in (b for b in BOARDS if "cards" in b):
            done = {i for i, (_n, _c, is_done) in enumerate(spec["columns"]) if is_done}
            older = _older_done_cards(spec["name"])
            self.assertEqual(older, {c[0] for c in spec["cards"] if c[0] in older and c[2] in done and c[8] > 2})
            for card in spec["cards"]:
                title, col_i, last_moved, due = card[0], card[2], card[8], card[9]
                self.assertIsInstance(last_moved, int, title)
                # 3 and 7 straddle the aging / stale boundary depending on
                # the hour of the reset, so they are never authored.
                self.assertNotIn(last_moved, (3, 7), title)
                if col_i in done:
                    self.assertIsNone(due, title)
                    if title not in older:
                        self.assertLessEqual(last_moved, 2, title)


    def test_every_in_flight_column_mixes_fresh_and_long_dwelling_cards(self):
        """#1389: dwell and stale indicators need something to show in every
        column, and a column of only stale cards hides what "fresh" looks like."""
        from boards.management.commands._demo_site_data import BOARDS

        for spec in (b for b in BOARDS if "cards" in b):
            for col_i, (col_name, _color, is_done) in enumerate(spec["columns"]):
                if is_done:
                    continue
                ages = [card[8] for card in spec["cards"] if card[2] == col_i]
                self.assertTrue(any(age <= 2 for age in ages), (spec["name"], col_name, ages))
                self.assertTrue(any(age >= 4 for age in ages), (spec["name"], col_name, ages))

    def test_card_and_row_field_pin_caps_hold_in_the_spec(self):
        """The seeder writes the models directly, past the serializer caps."""
        from boards.management.commands._demo_site_data import BOARDS

        for spec in (b for b in BOARDS if "cards" in b):
            card_pinned = sum(1 for f in spec["card_fields"] if f[3])
            row_pinned = sum(1 for f in spec["swimlane_fields"] if f[3])
            self.assertLessEqual(card_pinned, CustomFieldDefinition.MAX_PINNED_PER_BOARD, spec["name"])
            self.assertLessEqual(row_pinned, SwimlaneCustomFieldDefinition.MAX_PINNED_PER_BOARD, spec["name"])

    def test_no_pricing_tiers_or_seat_caps_in_demo_copy(self):
        """No product pricing in the demo (www rule, #33); walk every string."""
        from boards.management.commands import _demo_site_data

        def strings(obj):
            if isinstance(obj, str):
                yield obj
            elif isinstance(obj, dict):
                for k, v in obj.items():
                    yield from strings(k)
                    yield from strings(v)
            elif isinstance(obj, (list, tuple)):
                for item in obj:
                    yield from strings(item)

        # BOARDS includes the overlay board, which is also the sales_overlay sample's source (#2774).
        # "Pricing" is also the Deal Desk lane for a customer's discounts (#3529), not a price of ours.
        for board, text in ((spec["name"], text) for spec in _demo_site_data.BOARDS for text in strings(spec)):
            if (board, text) == ("Deal Desk", "Pricing"):
                continue
            lowered = text.lower()
            for word in ("pric", "per seat", "seats", "plan tier", "subscription"):
                self.assertNotIn(word, lowered, text)


@override_settings(**_DEMO_SITE_SETTINGS)
class DemoSiteDoesNotPerturbDefaultSeedTests(TestCase):
    # #3307: seeds the demo site (>= ~10 s on Postgres CI).
    @pytest.mark.slow
    def test_generic_board_is_identical_with_and_without_demo_site(self):
        def snapshot():
            return list(
                Card.objects.filter(board__name=BOARD_NAME)
                .order_by("id")
                .values_list("title", "priority", "due_date", "column__name", "swimlane__name")
            )

        # Due dates count from today, so both seeds need the same day (#2812).
        # No gallery boards (#3169): only the generic board is compared.
        with _frozen_now(timezone.now()), _demo_site_without_gallery():
            _seed()
            plain = snapshot()
            self.assertTrue(plain)
            # The demo site is not the default board plus more (#3507): --wipe
            # clears the default board and its group, and nothing recreates them.
            _seed(wipe=True, demo_site=True)
            self.assertFalse(Board.objects.filter(name=BOARD_NAME).exists())
            self.assertFalse(Group.objects.filter(name="Visiban Demo Workspace").exists())
            _seed()
            self.assertEqual(plain, snapshot())


@override_settings(**_DEMO_SITE_SETTINGS)
class SeedResetDatabaseTests(TransactionTestCase):
    """#1180: the hosted demo's reset empties EVERY table, then reseeds.

    TransactionTestCase, not TestCase: flush TRUNCATEs on PostgreSQL, which
    refuses to run inside a transaction that still holds the deferred FK
    checks of rows the test itself inserted.
    """

    def test_reset_signs_everyone_out_and_removes_visitor_leftovers(self):
        from django.contrib.sessions.models import Session
        from django.contrib.sites.models import Site
        from django.utils import timezone as tz

        from boards.models import BoardEvent

        # No gallery boards (#3169): the boards asserted on are the showcase ones, and
        # the patch holds for the reset's reseed below too.
        gallery = _demo_site_without_gallery()
        gallery.start()
        self.addCleanup(gallery.stop)
        _seed(demo_site=True)
        stranger = User.objects.create_user(username="stranger", password="x-pw-123456")
        leftover = Board.objects.create(name="Made by a visitor", owner=stranger)
        BoardEvent.objects.create(board_id=leftover.pk, event="board_updated", data={})
        Session.objects.create(
            session_key="k" * 32, session_data="e30=", expire_date=tz.now() + tz.timedelta(days=1)
        )
        User.objects.filter(username="visitor").update(password="!")  # a dead login

        with mock.patch.dict("os.environ", {"SITE_DOMAIN": "try.visiban.test"}):
            out, _ = _seed(demo_site=True, wipe=True, force=True, reset_database=True)

        self.assertIn("every session ended", out)
        self.assertFalse(Session.objects.exists())
        self.assertFalse(User.objects.filter(username="stranger").exists())
        self.assertFalse(Board.objects.filter(name="Made by a visitor").exists())
        self.assertFalse(BoardEvent.objects.filter(board_id=leftover.pk).exists())
        # Back to seed state, with the PUBLISHED password re-applied.
        self.assertTrue(User.objects.get(username="visitor").check_password("test-visitor-pw-1"))
        for name in SeedDemoSiteTests.BOARD_NAMES:
            self.assertEqual(Card.objects.filter(board__name=name).exclude(title__contains=HISTORY_TITLE_MARK).count(), SeedDemoSiteTests.spec_card_count(name), name)
        self.assertEqual(Site.objects.get(pk=1).domain, "try.visiban.test")

    def test_reset_database_requires_demo_site(self):
        _seed()
        with self.assertRaises(CommandError):
            _seed(reset_database=True, force=True)
        self.assertTrue(Board.objects.filter(name=BOARD_NAME).exists())

    def test_reset_database_refuses_without_demo_mode(self):
        _seed()
        with override_settings(DEMO_MODE=False), self.assertRaises(CommandError):
            _seed(demo_site=True, reset_database=True, force=True)
        self.assertTrue(Board.objects.filter(name=BOARD_NAME).exists())

    def test_reset_database_requires_force_when_debug_false(self):
        _seed()
        with override_settings(DEBUG=False), self.assertRaises(CommandError):
            _seed(demo_site=True, reset_database=True)
        self.assertTrue(Board.objects.filter(name=BOARD_NAME).exists())

    def test_reset_mid_failure_rolls_back_to_the_pre_reset_state(self):
        # completeness-check (#1180): flush and reseed are one transaction.
        # A failure between them (this test forces one in _seed_demo_site,
        # after the flush already ran) must roll back to the PRE-reset state
        # — the old boards and the old, still-working published login —
        # rather than leaving the database flushed with no usable reseed.
        # No gallery boards (#3169): the test compares the board count with itself.
        gallery = _demo_site_without_gallery()
        gallery.start()
        self.addCleanup(gallery.stop)
        _seed(demo_site=True)
        self.assertTrue(User.objects.get(username="visitor").check_password("test-visitor-pw-1"))
        board_count_before = Board.objects.count()

        from boards.management.commands import seed_demo_data as seed_module

        with mock.patch.object(
            seed_module.Command, "_seed_demo_site", side_effect=RuntimeError("boom")
        ):
            with self.assertRaisesMessage(RuntimeError, "boom"):
                _seed(demo_site=True, wipe=True, force=True, reset_database=True)

        # Rolled back, not half-flushed: the old visitor account and its old
        # password are still there, and no boards were lost.
        self.assertTrue(User.objects.filter(username="visitor").exists())
        self.assertTrue(User.objects.get(username="visitor").check_password("test-visitor-pw-1"))
        self.assertEqual(Board.objects.count(), board_count_before)

    def test_reset_database_requires_force_even_when_debug_true(self):
        # security-review (#1180): --force is required unconditionally, not
        # only when DEBUG is False — DEBUG-gating it was a latent foot-gun
        # (a destructive flush one flag away from running on any deployment
        # shape that happened to have DEBUG on). The class default here is
        # DEBUG=True, so this omits the DEBUG=False override deliberately.
        _seed()
        with self.assertRaises(CommandError):
            _seed(demo_site=True, reset_database=True)
        self.assertTrue(Board.objects.filter(name=BOARD_NAME).exists())


# ── #1889: the overlay board is the sales_overlay sample; every card's history
#    accounts for its state; the overlay board's URL never moves ────────────

OVERLAY = "Sales Territory (Overlay)"


def _overlay_added():
    from boards.management.commands._demo_site_connected import OVERLAY_COLUMN_COUNTS

    return OVERLAY_COLUMN_COUNTS


OVERLAY_ADDED = _overlay_added()


def _sample(slug):
    """The shipped sample file the demo imports, parsed."""
    import json

    from boards.services import sample_boards

    _entry, body = sample_boards.get_sample(slug)
    return json.loads(body)


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteHistoryReconciliationTests(TestCase):
    """Every card on every board the hosted demo shows is explained by its history.

    Walks every seeded board, and fails on any card holding a value (label,
    assignee, priority, weight, due date, checklist state, comment, archive,
    cell) with no movement or activity in the API's form behind it, or whose
    history is not one coherent chain inside the card's life. See
    ``boards/tests/history_reconciliation.py`` for the rules and
    ``test_history_reconciliation.py`` for the proof they match the API.
    """

    @classmethod
    def setUpTestData(cls):
        _seed(demo_site=True)


    def test_the_overlay_is_first_in_the_board_list(self):
        # Moved here from DemoSiteConnectedBoardsTests (#3169): it reads the whole board
        # list, gallery boards' included, so it needs a full seed. Not in
        # SeedDemoSiteContentTests: its pinned clock ties every updated_at, which the
        # default Board ordering depends on.
        # #2456: the flagship leads, ahead of Simple Kanban (reverses #2600).
        self.assertEqual(Board.objects.first().name, OVERLAY)

    def test_every_demo_card_is_fully_explained_by_its_history(self):
        from boards.tests.history_reconciliation import board_history_problems

        boards = Board.objects.order_by("id")
        self.assertEqual(boards.count(), 24)
        for board in boards:
            with self.subTest(board.name):
                self.assertEqual(board_history_problems(board), {})

    def test_the_trail_is_not_vacuous(self):
        """Each kind of state the reconciler checks is actually present, so a
        clean result means the history was checked, not that nothing was there."""
        from boards.models import CardActivity

        for name in ("Software Team", OVERLAY, "Team Board"):
            kinds = set(CardActivity.objects.filter(card__board__name=name).values_list("event_type", flat=True))
            self.assertLessEqual(
                {"assignee_change", "label_change", "priority_change", "weight_change", "due_date_change",
                 "checklist_item_added", "checklist_item_checked", "comment_added"},
                kinds, name,
            )
        self.assertTrue(CardMovement.objects.filter(card__board__name="Team Board", movement_type="archived").exists())

    def test_the_visitor_is_never_credited_with_history(self):
        from boards.models import CardActivity

        visitor = User.objects.get(username="visitor")
        self.assertFalse(CardActivity.objects.filter(actor=visitor).exists())
        self.assertFalse(CardMovement.objects.filter(moved_by=visitor).exists())

    def test_every_moved_card_shows_activity_to_the_visitor(self):
        """#2596 guard: a seeded card with simulated moves has activity in the
        History tab the published visitor reads, not only its moves.

        Read through the timeline endpoint, as the visitor, so a change that
        stops the trail being written, dates it outside the card, or makes the
        endpoint hide it from a demo visitor fails here.

        Two halves (#3172). Every moved card (about 4,000) is checked in one
        query against the endpoint's own event-type map
        (``CardViewSet._TIMELINE_ACTIVITY_GROUPS``, the rows an unfiltered
        timeline lists). A spread of cards on every board is then read through
        the endpoint as the visitor, and its per-group counts must equal that
        query's for the same card: that proves the query is what the visitor's
        History tab shows, row for row, rather than a parallel definition. One
        request per card cost 333 s on CI (4,165 requests at ~25 ms each on
        Postgres, ~80 ms under coverage; no N+1, about 8 queries each), the
        slowest test in backend-test."""
        from collections import Counter

        from django.db.models import Exists, OuterRef
        from rest_framework.test import APIClient

        from boards.models import CardActivity, CardGateTransition
        from boards.views.cards import CardViewSet

        groups = CardViewSet._TIMELINE_ACTIVITY_GROUPS
        timeline_types = [t for types in groups.values() for t in types]
        moved = (
            Card.objects.filter(movements__movement_type="move", movements__from_column__isnull=False)
            .distinct().order_by("id")
        )
        # Every moved card, in one query: a column move it has by definition,
        # so it needs at least one activity the timeline lists.
        rows = list(
            moved.annotate(
                shown=Exists(CardActivity.objects.filter(card=OuterRef("pk"), event_type__in=timeline_types)),
            ).values_list("id", "board_id", "board__name", "title", "shown")
        )
        self.assertGreater(len(rows), 100)
        self.assertEqual([(board, title) for _id, _b, board, title, shown in rows if not shown], [])

        # The endpoint, as the visitor: up to 5 cards per board, first and last
        # included, spread evenly over that board's moved cards.
        by_board: dict[int, list[int]] = {}
        for card_id, board_id, *_rest in rows:
            by_board.setdefault(board_id, []).append(card_id)
        self.assertGreaterEqual(len(by_board), 8)
        client = APIClient()
        client.force_authenticate(User.objects.get(username="visitor"))
        for board_id, ids in by_board.items():
            for card_id in sorted({ids[round(i * (len(ids) - 1) / 4)] for i in range(5)}):
                with self.subTest(board=board_id, card=card_id):
                    r = client.get(
                        f"/api/v1/boards/{board_id}/cards/{card_id}/timeline/",
                        {"limit": 200, "include_counts": "true"},
                    )
                    self.assertEqual(r.status_code, 200)
                    stored = {
                        g: CardActivity.objects.filter(card_id=card_id, event_type__in=types).count()
                        for g, types in groups.items()
                    }
                    stored_moves = CardMovement.objects.filter(card_id=card_id).count()
                    # The counts (computed apart from the page) and the page
                    # itself, which holds the card's whole history at limit 200.
                    self.assertEqual({g: r.data["counts"][g] for g in groups}, stored)
                    self.assertEqual(r.data["counts"]["move"], stored_moves)
                    # Movement-less gate rows are entries of their own (#2365).
                    stored_gates = CardGateTransition.objects.filter(card_id=card_id, movement__isnull=True).count()
                    self.assertEqual(r.data["counts"]["gate"], stored_gates)
                    kinds = Counter(e["kind"] for e in r.data["results"])
                    self.assertEqual(r.data["count"], sum(stored.values()) + stored_moves + stored_gates)
                    self.assertLessEqual(r.data["count"], 200, "the page must hold the whole history")
                    self.assertEqual(len(r.data["results"]), r.data["count"])
                    self.assertEqual(kinds["activity"], sum(stored.values()))
                    self.assertEqual(kinds["move"], stored_moves)
                    self.assertEqual(kinds["gate"], stored_gates)
                    self.assertLessEqual({"move", "activity"}, set(kinds))

    def test_every_board_with_moves_has_recent_moves_for_the_activity_drawer(self):
        """#2596 guard: the board Activity drawer opens on rows, not "No
        activity yet", for every demo board with moves.

        Asks the board movements endpoint exactly as the drawer does (7 days
        back by date, archive rows excluded, pages followed up to its 100-row
        cap) and then applies the drawer's own windows to what comes back:
        the 24h default, and the 7-day window it widens to once on open when
        the last 24 hours are empty (BoardActivityDrawer, tested in
        boardActivityDrawer.test.tsx "auto-widen to 7 days"). The seeded
        boards' latest moves are days before seed time (the staleness tints
        and stalled-card analytics depend on that), so the demo relies on the
        widen: the window the visitor actually sees must hold rows."""
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(User.objects.get(username="visitor"))
        now = timezone.now()
        week_ago = (now - datetime.timedelta(days=7)).date().isoformat()
        # Column moves, not creations.
        boards = Board.objects.filter(
            cards__movements__movement_type="move", cards__movements__from_column__isnull=False,
        ).distinct().order_by("id")
        self.assertGreaterEqual(boards.count(), 8)
        for board in boards:
            with self.subTest(board.name):
                rows = []
                while len(rows) < 100:
                    r = client.get(
                        f"/api/v1/boards/{board.pk}/movements/",
                        {"moved_after": week_ago, "exclude_type": "archived,unarchived", "offset": len(rows)},
                    )
                    self.assertEqual(r.status_code, 200)
                    rows.extend(r.data["results"])
                    if not r.data["results"] or len(rows) >= r.data["count"]:
                        break
                times = [datetime.datetime.fromisoformat(m["moved_at"]) for m in rows[:100]]
                in_day = sum(t >= now - datetime.timedelta(hours=24) for t in times)
                in_week = sum(t >= now - datetime.timedelta(days=7) for t in times)
                shown = in_day if in_day else in_week
                self.assertGreater(shown, 0, f"24h: {in_day}, 7d: {in_week}")

@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteOverlayBoardTests(_PinnedDemoSiteSeed, TestCase):
    """The overlay board and the sales_overlay sample come from one spec (#1889, #2774)."""

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): the overlay is a showcase board, not a gallery one, and
        # every assertion is scoped to it.
        with _demo_site_without_gallery():
            super().setUpTestData()
        cls.board = Board.objects.get(name=OVERLAY)
        cls.data = _sample("sales_overlay")

    def test_the_overlay_is_built_from_the_gallery_spec(self):
        # One definition for the demo board and the gallery sample (#2774), sixth in
        # BOARDS so it keeps /boards/6.
        from boards.management.commands._demo_site_data import BOARDS
        from boards.management.commands._demo_site_gallery import SALES_OVERLAY

        self.assertIs(BOARDS[5], SALES_OVERLAY)
        self.assertEqual(SALES_OVERLAY["name"], OVERLAY)
        self.assertEqual(SALES_OVERLAY["gallery"]["id"], "sales_overlay")
        self.assertNotIn("sample", SALES_OVERLAY)

    def test_the_board_carries_the_sample_relations(self):
        # #1448: the seeded board carries the sample's relations, an active blocker
        # among them; the demo extras add none to the overlay board.
        titles = [c["title"] for c in self.data["cards"]]
        self.assertEqual(len(set(titles)), len(titles))

        def ends(kind, src, dst):
            return frozenset((src, dst)) if kind in CardRelation.SYMMETRIC_TYPES else (src, dst)

        expected = {(r["kind"], ends(r["kind"], titles[r["from"]], titles[r["to"]])) for r in self.data["relations"]}
        rels = CardRelation.objects.filter(from_card__board=self.board)
        actual = {(r.relation_type, ends(r.relation_type, r.from_card.title, r.to_card.title)) for r in rels}
        self.assertTrue(expected)
        self.assertEqual(actual, expected)
        self.assertTrue(
            rels.filter(relation_type=CardRelation.Type.BLOCKS, from_card__column__is_done=False).exists(),
        )

    def test_the_board_is_the_sample(self):
        # The sample is the whole board (#3507), the deals the seeder adds on top
        # of the spec (#2599) included, none of which reuse a spec title.
        titles = list(self.board.cards.values_list("title", flat=True))
        self.assertEqual(len(titles), len(set(titles)))
        self.assertEqual({c["title"] for c in self.data["cards"]}, set(titles))
        self.assertEqual(len(titles), len(self.data["cards"]))
        self.assertGreater(len(titles), sum(OVERLAY_ADDED.values()))
        self.assertEqual(
            list(self.board.columns.order_by("position").values_list("name", flat=True)),
            [c["name"] for c in self.data["columns"]],
        )
        self.assertEqual(
            list(self.board.swimlanes.order_by("position").values_list("name", flat=True)),
            [s["name"] for s in self.data["swimlanes"]],
        )
        # The two review gates the seeder adds as tracks (#2599) included.
        self.assertEqual(
            list(CustomFieldDefinition.objects.filter(board=self.board).order_by("position").values_list("name", flat=True)),
            [f["name"] for f in self.data["custom_fields"]],
        )
        self.assertEqual([f["name"] for f in self.data["custom_fields"]][-2:], ["Security review", "Legal review"])
        self.assertEqual(
            self.board.cards.filter(archived_at__isnull=False).count(),
            sum(1 for c in self.data["cards"] if c.get("archived_at")),
        )
        # Date values move with the rest of the board: the sample's anchor
        # becomes the reset day (the seeder dates the spec from it).
        from boards.services import sample_boards

        anchor = datetime.date.fromisoformat(sample_boards.get_entry("sales_overlay")["date_anchor"])
        shift = timezone.localdate() - anchor
        dates = {f["name"] for f in self.data["swimlane_custom_fields"] if f["field_type"] == "date"}
        for lane in self.data["swimlanes"]:
            stored = dict(
                SwimlaneCustomFieldValue.objects.filter(swimlane__board=self.board, swimlane__name=lane["name"])
                .values_list("field_definition__name", "value")
            )
            expected = {
                k: (datetime.date.fromisoformat(v) + shift).isoformat() if k in dates else v
                for k, v in lane["custom_field_values"].items()
            }
            self.assertEqual(stored, expected, lane["name"])

    def test_imported_cards_are_dated_to_their_creation(self):
        """The importer restores each card's exported created_at (#1906), which
        the sample file sets to the card's creation movement, so nothing in its
        history predates it."""
        cards = self.board.cards.all()
        self.assertEqual(cards.count(), len(self.data["cards"]))
        for card in cards:
            first = card.movements.order_by("moved_at", "id").first()
            self.assertEqual(card.created_at, first.moved_at, card.title)

    def test_the_sample_cards_are_seeded_not_imported(self):
        # Since #2774 the board is seeded from its spec, so no row carries import
        # provenance, and every card of the sample has its history on the board.
        titles = [c["title"] for c in self.data["cards"]]
        moves = CardMovement.objects.filter(card__board=self.board, card__title__in=titles)
        self.assertFalse(moves.filter(imported_from_username__isnull=False).exists())
        self.assertEqual(set(moves.values_list("card__title", flat=True)), set(titles))

    def test_the_demo_people_and_the_samples_cast_are_members(self):
        members = dict(self.board.memberships.values_list("user__username", "role"))
        self.assertEqual(members["admin"], BoardMembership.Role.ADMIN)
        for name in ("visitor", "maya", "jordan"):
            self.assertEqual(members[name], BoardMembership.Role.MEMBER, name)
        from boards.management.commands._demo_site_gallery import SALES_OVERLAY

        assigned = {card[0]: card[5] for card in SALES_OVERLAY["cards"] if card[5]}
        self.assertLessEqual(set(assigned.values()), set(members))
        # Every spec assignee is on the card, so no card lost its owner.
        self.assertEqual(
            dict(self.board.cards.filter(title__in=assigned).values_list("title", "assignee__username")),
            assigned,
        )

    def test_the_wip_limit_header_and_aging_cues_have_something_to_show(self):
        live = self.board.cards.filter(archived_at__isnull=True)
        over = [
            col.name for col in self.board.columns.all()
            if col.wip_limit and live.filter(column=col).count() > col.wip_limit
        ]
        # Validate and Commercial run over; the limits seeded on top (#2599)
        # stay above their counts.
        self.assertEqual(over, ["Validate", "Commercial"])
        self.assertTrue(self.board.columns.filter(weight_limit__isnull=False).exists())

    def test_no_event_is_in_the_future_whatever_the_hour_of_the_reset(self):
        """The board is dated back from midnight, and the few rows written after
        a card's last move (links, overrides) are capped at now, so a reset at
        any hour dates nothing after now."""
        from boards.models import CardActivity

        self.assertTrue(CardMovement.objects.filter(card__board=self.board).exists())
        for model, field in ((CardMovement, "moved_at"), (CardActivity, "created_at"), (CardComment, "created_at")):
            self.assertLessEqual(model.objects.filter(card__board=self.board).latest(field).__dict__[field], timezone.now())


class DemoSiteBoardOrderTests(TestCase):
    def test_the_overlay_board_is_the_sixth_board(self):
        """Its id after a reset, and so its URL, comes from this position."""
        from boards.management.commands._demo_site_data import BOARDS

        self.assertEqual([b["name"] for b in BOARDS].index(OVERLAY), 5)

    def test_the_creation_order_is_the_pinned_url_order(self):
        """Every board's id follows from this order, the gallery boards' included:
        OverlayBoardUrlTests seeds without the last nine to prove the ids themselves (#3168)."""
        from boards.management.commands._demo_site_data import BOARDS

        self.assertEqual(
            [b["name"] for b in BOARDS], [name for _, name in OverlayBoardUrlTests.EXPECTED]
        )


@override_settings(**_DEMO_SITE_SETTINGS)
class OverlayBoardUrlTests(TransactionTestCase):
    """#1889: the overlay board's URL, /boards/6, survives every demo reset.

    Recorded on unmodified main (254903166) against PostgreSQL before the
    overlay board became the imported sample: after
    ``seed_demo_data --force --wipe --demo-site --reset-database`` the boards
    are ids 1-8 in this order and the overlay board is /boards/6, on every
    reset. The SPA's board route is /boards/:id with the integer primary key.
    The reset's flush restarts the id sequences (TRUNCATE ... RESTART IDENTITY
    on PostgreSQL, sqlite_sequence on SQLite), so the ids depend only on the
    order the boards are created in; this pins that order.
    """

    EXPECTED = [
        (1, "Product Roadmap"),  # #3507: in the default demo board's place, so no later id moves
        (2, "Software Team"), (3, "Property Management"), (4, "Construction"),
        (5, "Sales Territory"), (6, OVERLAY), (7, "Content Moderation"), (8, "Logistics Exceptions"),
        (9, "Infrastructure & DevOps"),  # #3507: in the retired Trello import's place
        (10, "Simple Kanban"),  # appended after the sample boards (#2600), same reason
        (11, "Customer Implementation"),  # #2598, appended: no earlier id moves
        (12, "Platform Program"),
        (13, "Rollout Waves"),  # #1406, appended: no earlier id moves
        (14, "Software Development"),  # the gallery boards (#2774), appended last: no earlier id moves
        (15, "Legal & Compliance"),
        (16, "Team Board"),
        (17, "Sales Pipeline"),
        (18, "Customer Support"),
        (19, "Customer Success"),
        (20, "Project Delivery"),
        (21, "Content Production"),
        (22, "Hiring & Recruiting"),
        (23, "Deal Support"),  # #3529, appended: no earlier id moves
        (24, "Deal Desk"),
    ]

    @pytest.mark.slow
    def test_overlay_board_keeps_its_url(self):
        # Only the two gallery boards that sit among the others (#3168): the rest are
        # created last, so no asserted id depends on them. DemoSiteBoardOrderTests
        # pins their order.
        keep = {"Product Roadmap", "Infrastructure & DevOps"}
        names = [name for _pk, name in self.EXPECTED if name not in GALLERY_NAMES - keep]
        expected = list(enumerate(names, start=1))
        # The sales child boards come last, so without the gallery boards before them they are 14 and 15.
        self.assertEqual(expected, [*self.EXPECTED[:13], (14, "Deal Support"), (15, "Deal Desk")])
        with _demo_site_without_gallery(keep=keep):
            _seed(demo_site=True)  # an existing demo, so the sequences have moved on
            for _ in range(2):
                _seed(demo_site=True, wipe=True, force=True, reset_database=True)
                self.assertEqual(list(Board.objects.order_by("pk").values_list("pk", "name")), expected)
                self.assertEqual(f"/boards/{Board.objects.get(name=OVERLAY).pk}", "/boards/6")


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteSimpleBoardTests(TestCase):
    """#2600: a dead-simple first-run board: one swimlane, four columns, a few cards."""

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): every assertion is about Simple Kanban, and the
        # gallery boards are appended last, and the order asserted is the rest of the list's.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        cls.board = Board.objects.get(name="Simple Kanban")

    def test_shape_is_one_swimlane_and_four_columns(self):
        self.assertEqual(
            list(self.board.columns.order_by("position").values_list("name", flat=True)),
            ["Backlog", "To Do", "Doing", "Done"],
        )
        self.assertEqual(self.board.swimlanes.count(), 1)
        # The face of the board; the archived Analytics history (#2774) is not on it.
        self.assertEqual(self.board.cards.exclude(title__contains=HISTORY_TITLE_MARK).count(), 10)

    def test_nothing_beyond_the_basics(self):
        board = self.board
        self.assertFalse(CustomFieldDefinition.objects.filter(board=board).exists())
        self.assertFalse(SwimlaneCustomFieldDefinition.objects.filter(board=board).exists())
        self.assertFalse(CardRelation.objects.filter(from_card__board=board).exists())
        self.assertFalse(CardChecklist.objects.filter(card__board=board).exists())
        self.assertFalse(CardExternalRef.objects.filter(card__board=board).exists())
        self.assertFalse(board.columns.filter(sub_columns__isnull=False).exists())

    def test_activity_is_not_empty(self):
        board = self.board
        self.assertGreaterEqual(CardMovement.objects.filter(card__board=board, movement_type="move").count(), 2)
        self.assertGreaterEqual(CardComment.objects.filter(card__board=board).count(), 2)
        self.assertGreaterEqual(board.cards.exclude(assignee=None).values("assignee").distinct().count(), 3)
        self.assertGreaterEqual(board.labels.count(), 2)

    def test_visitor_can_open_it_as_a_plain_member(self):
        membership = BoardMembership.objects.get(board=self.board, user__username="visitor")
        self.assertEqual(membership.role, BoardMembership.Role.MEMBER)

    def test_is_appended_after_the_showcase_boards_and_other_urls_hold(self):
        from boards.management.commands._demo_site_data import BOARDS

        # /boards/10; the boards are created in the order of the list.
        self.assertEqual(BOARDS[9]["name"], "Simple Kanban")
        self.assertEqual(
            list(Board.objects.order_by("pk").values_list("name", flat=True)),
            [b["name"] for b in BOARDS if b["name"] not in GALLERY_NAMES],
        )
        # The board list is ordered by -updated_at (Board.Meta); the seeder touches
        # the overlay last (#2456), so it is listed first, ahead of Simple Kanban.
        names = list(Board.objects.values_list("name", flat=True))
        self.assertEqual(names[0], OVERLAY)
        self.assertIn("Simple Kanban", names[1:])

    def test_reseeding_with_wipe_recreates_it_once(self):
        # No gallery boards (#3169): only Simple Kanban is asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True, wipe=True)
        self.assertEqual(Board.objects.filter(name="Simple Kanban").count(), 1)
        self.assertEqual(
            Board.objects.get(name="Simple Kanban").cards.exclude(title__contains=HISTORY_TITLE_MARK).count(), 10,
        )


@override_settings(**_DEMO_SITE_SETTINGS)
class SeedWipeChangeFeedTests(TestCase):
    """#1889 (#1636): --wipe ends each deleted board's change feed."""

    @pytest.mark.slow
    def test_wipe_reseed_leaves_no_board_without_board_deleted(self):
        from boards.models import BoardEvent

        _seed(demo_site=True)
        before = set(Board.objects.values_list("pk", flat=True))
        _seed(demo_site=True, wipe=True)
        existing = set(Board.objects.values_list("pk", flat=True))
        gone = before - existing
        self.assertEqual(len(gone), 24)
        for board_id in gone:
            self.assertEqual(
                BoardEvent.objects.filter(board_id=board_id, event="board.deleted").count(), 1, board_id,
            )
        for board_id in set(BoardEvent.objects.values_list("board_id", flat=True)) - existing:
            self.assertTrue(BoardEvent.objects.filter(board_id=board_id, event="board.deleted").exists(), board_id)


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteFiltersAndDensityTests(TestCase):
    """#1889: the demo shows saved filters and the Dense layout."""

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3168): none has a saved filter or is asserted on.
        with _demo_site_without_gallery():
            _seed(demo_site=True)

    @pytest.mark.slow
    def test_the_visitor_has_saved_filters_that_match_cards(self):
        from rest_framework.test import APIClient

        visitor = User.objects.get(username="visitor")
        filters = SavedFilter.objects.filter(user=visitor)
        self.assertGreaterEqual(filters.values("board").distinct().count(), 3)
        client = APIClient()
        client.force_authenticate(visitor)
        for f in filters.select_related("board"):
            resp = client.get(f"/api/v1/boards/{f.board_id}/saved-filters/")
            self.assertEqual(resp.status_code, 200, f.name)
            rows = resp.json()
            rows = rows["results"] if isinstance(rows, dict) else rows
            self.assertIn(f.name, [r["name"] for r in rows])
            # Each filter selects something on its board, matched the way the
            # SPA matches it (frontend/src/utils/filterCards.ts).
            state = f.state_json
            cards = f.board.cards.filter(archived_at__isnull=True)
            if state["labelIds"]:
                cards = cards.filter(labels__in=state["labelIds"])
            if state["priorities"]:
                cards = cards.filter(priority__in=state["priorities"])
            today = timezone.localdate()
            if state["dueDate"] == "overdue":
                cards = cards.filter(due_date__lt=today)
            elif state["dueDate"] == "this_week":
                cards = cards.filter(due_date__gte=today, due_date__lt=today + datetime.timedelta(days=7))
            else:
                self.assertIsNone(state["dueDate"], f.name)
            self.assertTrue(cards.exists(), f.name)
        self.assertEqual(
            {f.state_json["dueDate"] for f in filters} - {None}, {"overdue", "this_week"},
        )

    def test_one_board_uses_the_dense_layout(self):
        self.assertEqual(Board.objects.get(name="Software Team").card_density, "dense")


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteBoardStructureTests(TestCase):
    """#2597: the showcase boards show 1.3 structure in their own vocabulary."""

    STRUCTURED = (
        "Software Team", "Property Management", "Construction",
        "Sales Territory", "Content Moderation", "Logistics Exceptions",
    )

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): every assertion is about a named board. The two that
        # read every stage / every entry requirement live in SeedDemoSiteContentTests.
        with _demo_site_without_gallery():
            _seed(demo_site=True)

    def test_larger_boards_have_volume_and_the_simple_board_stays_tiny(self):
        for name in self.STRUCTURED:
            count = Board.objects.get(name=name).cards.count()
            self.assertGreaterEqual(count, 60, name)
            self.assertLessEqual(count, 150, name)
        simple = Board.objects.get(name="Simple Kanban")
        self.assertEqual(simple.cards.exclude(title__contains=HISTORY_TITLE_MARK).count(), 10)
        self.assertFalse(simple.columns.exclude(wip_limit=None).exists())
        self.assertFalse(StageTrack.objects.filter(column__board=simple).exists())
        self.assertFalse(CustomFieldSet.objects.filter(board=simple).exists())
        self.assertIsNone(simple.health_status)

    def test_each_board_has_limits_stages_tracks_field_sets_and_health(self):
        for name in self.STRUCTURED:
            board = Board.objects.get(name=name)
            self.assertTrue(board.columns.exclude(wip_limit=None).exists(), name)
            self.assertTrue(SubColumn.objects.filter(column__board=board).exists(), name)
            self.assertTrue(StageTrack.objects.filter(column__board=board).exists(), name)
            self.assertGreaterEqual(CustomFieldSet.objects.filter(board=board).count(), 2, name)
            self.assertIn(board.health_status, ("on_track", "at_risk", "off_track"), name)
            self.assertTrue(BoardHealthChange.objects.filter(board=board, to_status=board.health_status).exists())

    def test_stages_hold_two_or_more_sub_columns_and_cards_sit_in_them(self):
        board = Board.objects.get(name="Content Moderation")
        review = board.columns.get(name="In Review")
        self.assertEqual(
            list(review.sub_columns.values_list("name", flat=True)), ["Triage", "Policy check", "Decision"],
        )
        gates = set(review.cards.values_list("gates_passed", flat=True))
        self.assertEqual(gates, {0, 1, 2})
        # Every card past gate N has one transition row per gate it passed.
        for card in review.cards.all():
            self.assertEqual(
                CardGateTransition.objects.filter(card=card, kind="pass").count(), card.gates_passed,
            )
        # A column outside the split keeps gates_passed at 0.
        self.assertFalse(board.cards.exclude(column=review).exclude(gates_passed=0).exists())

    def test_some_column_is_over_its_wip_limit_and_one_is_not(self):
        # The docs promise this per board, not just across the set.
        for name in self.STRUCTURED:
            counts = [
                column.cards.count() > column.wip_limit
                for column in Column.objects.filter(board__name=name).exclude(wip_limit=None)
            ]
            self.assertTrue(any(counts), f"{name}: no column over its WIP limit")
            self.assertTrue(not all(counts), f"{name}: no column at or under its WIP limit")

    def test_tracks_are_dimensions_with_values_on_the_stage_cards(self):
        for track in StageTrack.objects.filter(column__board__name__in=self.STRUCTURED):
            self.assertTrue(track.field_definition.is_dimension)
            self.assertEqual(track.field_definition.field_type, "dropdown")
            cards = track.column.cards.all()
            self.assertTrue(cards.exists())
            values = set(
                CustomFieldValue.objects.filter(
                    field_definition=track.field_definition, card__in=cards,
                ).values_list("value", flat=True)
            )
            self.assertGreaterEqual(len(values), 2, track.field_definition.name)
            self.assertTrue(values <= set(track.field_definition.choices_json))
            # Every choice resolves to a legal state.
            self.assertTrue(
                set(track.field_definition.choice_resolutions.values())
                <= {"open", "satisfied", "not_applicable"}
            )

    def test_field_sets_group_existing_fields_without_overlap(self):
        from boards.management.commands._demo_site_data import _STRUCTURE

        for name in self.STRUCTURED:
            board = Board.objects.get(name=name)
            seen = {}
            for set_name, _description, field_names in _STRUCTURE[name]["field_sets"]:
                for field in field_names:
                    # The seed's .update(field_set=...) would silently move a duplicate.
                    self.assertNotIn(field, seen, f"{name}: {field} is in {seen.get(field)} and {set_name}")
                    seen[field] = set_name
                    definition = CustomFieldDefinition.objects.get(board=board, name=field)
                    self.assertEqual(definition.field_set.name, set_name, f"{name}: {field}")
            for field_set in CustomFieldSet.objects.filter(board=board):
                self.assertEqual(
                    set(field_set.fields.values_list("name", flat=True)),
                    {f for f, s in seen.items() if s == field_set.name},
                    f"{name}: {field_set.name}",
                )

        board = Board.objects.get(name="Construction")
        permitting = CustomFieldSet.objects.get(board=board, name="Permitting")
        self.assertEqual(
            set(permitting.fields.values_list("name", flat=True)),
            {"Permit #", "Permit portal", "Inspection status"},
        )
        self.assertEqual(permitting.scope, CustomFieldSet.Scope.ALL)

    def test_connected_boards_carry_structure_in_their_own_vocabulary(self):
        # #2599: the delivery board and the program board above Software Team.
        expected = {
            "Customer Implementation": {"Build": ["Configure", "Integrate", "Verify"],
                                        "UAT": ["Customer testing", "Fixes", "Sign-off"]},
            "Platform Program": {"In Delivery": ["Design", "Build", "Rollout"]},
        }
        for name, stages in expected.items():
            board = Board.objects.get(name=name)
            for column, names in stages.items():
                self.assertEqual(
                    list(SubColumn.objects.filter(column__board=board, column__name=column)
                         .order_by("position").values_list("name", flat=True)), names, name,
                )
                self.assertIsNotNone(board.columns.get(name=column).wip_limit, f"{name} / {column}")
            self.assertTrue(CustomFieldSet.objects.filter(board=board).exists(), name)
            self.assertTrue(ColumnEntryRequirement.objects.filter(column__board=board).exists(), name)
            self.assertIn(board.health_status, ("on_track", "at_risk", "off_track"), name)
            # Every card carries every plain field of its board, except the (card, field)
            # pairs left empty on purpose (``held``).
            from boards.management.commands._demo_site_data import _STRUCTURE

            held = set(_STRUCTURE[name].get("held", ()))
            self.assertTrue(held, name)
            plain = list(CustomFieldDefinition.objects.filter(board=board, is_dimension=False))
            filled = set(CustomFieldValue.objects.filter(card__board=board).values_list("card__title", "field_definition__name"))
            # The finished history cards behind the board (#2759) are not the
            # board's face and carry no field values, like the other face checks here.
            missing = {
                (card.title, field.name)
                for card in board.cards.exclude(title__contains=HISTORY_TITLE_MARK) for field in plain
            } - filled
            self.assertEqual(missing, held, name)
        impl = Board.objects.get(name="Customer Implementation")
        self.assertTrue(StageTrack.objects.filter(column__board=impl, column__name="UAT").exists())
        self.assertTrue(impl.columns.exclude(weight_limit=None).exists())

    def test_held_cards_would_not_meet_the_next_columns_requirements(self):
        from boards.services.entry_requirements import unmet_requirements

        def held(board_name, from_column, to_column):
            target = Column.objects.get(board__name=board_name, name=to_column)
            return [
                card.title for card in Card.objects.filter(board__name=board_name, column__name=from_column)
                if unmet_requirements(column=target, card=card, swimlane_id=card.swimlane_id)
            ]

        self.assertEqual(len(held(OVERLAY, "Validate", "Commercial")), 2)
        self.assertIn("Cutover plan and rollback", held("Customer Implementation", "Build", "UAT"))
        self.assertIn("Operational readiness", held("Platform Program", "Planned", "In Delivery"))

    def test_a_warn_record_and_an_entry_requirements_override_are_seeded(self):
        from boards.models import CardOverride
        from boards.services.entry_requirements import UNMET_ITEM_KEYS

        board = Board.objects.get(name=OVERLAY)
        commit = board.columns.get(name="Commit")
        warned = CardMovement.objects.filter(card__board=board, entry_unmet__isnull=False)
        # The open deal whose champion was cleared, and the lost deals that never had one (#3507).
        movement = warned.exclude(card__column__is_done=True).get()
        self.assertEqual(warned.count(), 3)
        for other in warned:
            self.assertEqual((other.to_column_id, [i["field_name"] for i in other.entry_unmet]), (commit.pk, ["Champion"]))
        self.assertEqual(movement.to_column_id, commit.pk)
        # PostgreSQL JSONB does not preserve key order, so compare key sets.
        self.assertEqual([set(item) for item in movement.entry_unmet], [set(UNMET_ITEM_KEYS)])
        self.assertEqual(movement.entry_unmet[0]["field_name"], "Champion")
        self.assertEqual(movement.entry_unmet[0]["requirement_uid"], commit.entry_requirements.get(position=0).uid)

        override = CardOverride.objects.get(kind=CardOverride.Kind.ENTRY_REQUIREMENTS)
        # A real admin force writes one row per tripped kind: Commercial is over its WIP
        # limit too, so the same card carries a wip row and one activity naming both.
        wip_row = CardOverride.objects.get(card=override.card, kind=CardOverride.Kind.WIP)
        self.assertEqual(wip_row.movement_id, override.movement_id)
        self.assertEqual(wip_row.reason, override.reason)
        commercial = board.columns.get(name="Commercial")
        from django.db.models import Sum
        from boards.services.entry_requirements import snapshot, unmet_requirements

        self.assertEqual(
            wip_row.unmet,
            [{"kind": "wip", "scope": "column", "uid": commercial.uid, "limit": commercial.wip_limit}],
        )
        for row_ in (wip_row, override):
            self.assertEqual(row_.actor_basis, CardOverride.ActorBasis.ADMIN)
            self.assertEqual(row_.actor.username, "admin")
            self.assertEqual(row_.created_at, override.movement.moved_at)
        self.assertEqual(
            override.unmet,
            snapshot(unmet_requirements(column=commercial, card=override.card, swimlane_id=override.card.swimlane_id)),
        )
        # Commercial is under its weight limit, so no weight override is owed.
        self.assertLessEqual(commercial.cards.aggregate(t=Sum("weight"))["t"] or 0, commercial.weight_limit)
        self.assertFalse(CardOverride.objects.filter(kind=CardOverride.Kind.WEIGHT).exists())
        self.assertEqual(override.card.column_id, commercial.pk)
        self.assertTrue(override.reason)
        self.assertEqual(override.movement.to_column_id, commercial.pk)
        uids = set(commercial.entry_requirements.values_list("uid", flat=True))
        self.assertTrue(override.unmet)
        for item in override.unmet:
            self.assertEqual(item["kind"], "entry_requirements")
            self.assertIn(item["requirement_uid"], uids)
        row = override.card.activities.get(event_type=CardActivity.EventType.OVERRIDE_USED)
        self.assertEqual((row.to_value, row.item_text), ("wip,entry_requirements", override.reason))
        self.assertEqual(row.column_name, override.column_name)

    def test_needed_at_columns_and_staged_columns_exist_on_their_boards(self):
        from boards.management.commands._demo_site_connected import LINKS

        for pboard, ptitle, _cb, _ct, needed, _kind in LINKS:
            # The gallery pairs are held in SeedDemoSiteContentTests: they are not seeded here.
            if needed and pboard not in GALLERY_NAMES:
                self.assertTrue(Column.objects.filter(board__name=pboard, name=needed).exists(), (pboard, needed))
        # The visitor reads every stage of the overlay through the board itself.
        from rest_framework.test import APIClient

        client = APIClient()
        client.force_authenticate(User.objects.get(username="visitor"))
        response = client.get(f"/api/v1/boards/{Board.objects.get(name=OVERLAY).pk}/columns/")
        self.assertEqual(response.status_code, 200)
        columns = response.data["results"] if isinstance(response.data, dict) else response.data
        stages = {c["name"]: [s["name"] for s in c["sub_columns"]] for c in columns if c["sub_columns"]}
        self.assertEqual(stages, {
            "Validate": ["Technical validation", "Pilot", "Customer sign-off"],
            "Commercial": ["Pricing", "Legal review", "Approval"],
        })

    def test_filler_card_titles_are_unique_and_volume_is_in_bounds(self):
        from boards.management.commands._demo_site_data import BOARDS

        for spec in (b for b in BOARDS if b["name"] in self.STRUCTURED):
            titles = [c[0] for c in spec["cards"]]
            self.assertEqual(len(titles), len(set(titles)), spec["name"])
            self.assertGreaterEqual(len(titles), 60, spec["name"])
            self.assertLessEqual(len(titles), 150, spec["name"])


@override_settings(**_DEMO_SITE_SETTINGS)
class DemoSiteSubsetSlowTests(_PinnedDemoSiteSeed, TestCase):
    """Slow tests of other classes that assert on no gallery board, on one shared seed (#3168).

    Seeds, and reseeds, without the gallery boards. Add a test here only if every
    assertion is about boards that are still seeded: anything that reads all rows
    (every notification, every URL value) belongs in a full-seed class.
    """

    @classmethod
    def setUpTestData(cls):
        with _demo_site_without_gallery():
            super().setUpTestData()

    _cards = SeedDemoSiteShowcaseTests._cards

    @pytest.mark.slow
    def test_staleness_matches_the_api_annotation(self):
        from boards.serializers import _annotate_is_stale
        from boards.services.staleness import StaleRule

        for name in SeedDemoSiteTests.BOARD_NAMES:
            board = Board.objects.get(name=name)
            rule = StaleRule.for_board(board, timezone.now())
            live = self._cards(name).filter(archived_at__isnull=True).exclude(title__in=_older_done_cards(name))
            stale = _annotate_is_stale(live, rule).filter(_is_stale_annotated=True)
            self.assertTrue(2 <= stale.count() <= max(5, live.count() // 10), (name, stale.count()))
            self.assertFalse(stale.filter(column__is_done=True).exists(), name)

    @pytest.mark.slow
    def test_each_entity_board_pins_three_public_row_fields_with_values_on_every_lane(self):
        for name in SeedDemoSiteEntityBoardsTests.ENTITY_BOARDS:
            board = Board.objects.get(name=name)
            pinned = SwimlaneCustomFieldDefinition.objects.filter(board=board, show_on_row=True)
            self.assertGreaterEqual(pinned.count(), 3, name)
            self.assertLessEqual(pinned.count(), SwimlaneCustomFieldDefinition.MAX_PINNED_PER_BOARD, name)
            # The model defaults to admin-only; the visitor is a plain member.
            self.assertFalse(pinned.filter(is_admin_only=True).exists(), name)
            for lane in board.swimlanes.all():
                for definition in pinned:
                    self.assertTrue(
                        SwimlaneCustomFieldValue.objects.filter(swimlane=lane, field_definition=definition)
                        .exclude(value="").exists(),
                        (name, lane.name, definition.name),
                    )

    @pytest.mark.slow
    def test_reseeding_with_wipe_recreates_the_structure_once(self):
        with _demo_site_without_gallery():
            _seed(demo_site=True, wipe=True)
        board = Board.objects.get(name="Software Team")
        self.assertEqual(SubColumn.objects.filter(column__board=board).count(), 3)
        self.assertEqual(CustomFieldSet.objects.filter(board=board).count(), 2)
        self.assertEqual(Board.objects.filter(name="Software Team").count(), 1)


@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteConnectedBoardsTests(TestCase):
    """#2598: real parent and child boards, links, planned children and Children mode."""

    PARENT_BOARDS = (OVERLAY, "Platform Program")
    CHILD_BOARDS = ("Deal Support", "Software Team")

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): every assertion is about the overlay and program pairs. The
        # tests below read every CardParentLink, which is theirs alone here; the gallery pairs
        # are in SeedDemoSiteContentTests.test_every_connected_pair_is_linked_on_the_full_site.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        cls.visitor = User.objects.get(username="visitor")

    def test_each_hierarchy_is_a_parent_board_over_a_child_board(self):
        for name in self.PARENT_BOARDS:
            self.assertTrue(Board.objects.get(name=name).cards_can_have_children, name)
        for name in self.CHILD_BOARDS:
            self.assertFalse(Board.objects.get(name=name).cards_can_have_children, name)
        self.assertEqual(Board.objects.get(name=OVERLAY).default_child_board.name, "Deal Support")
        self.assertEqual(Board.objects.get(name="Platform Program").default_child_board.name, "Software Team")

    def test_links_follow_the_two_tier_rules(self):
        from boards.management.commands._demo_site_connected import LINKS

        links = CardParentLink.objects.select_related("parent__board", "child__board")
        self.assertEqual(links.count(), sum(1 for row in LINKS if row[0] in self.PARENT_BOARDS))
        self.assertLess(links.count(), len(LINKS))  # a pair whose boards are missing is skipped
        parents = {link.parent_id for link in links}
        for link in links:
            self.assertIn(link.parent.board.name, self.PARENT_BOARDS)
            self.assertIn(link.child.board.name, self.CHILD_BOARDS)
            self.assertNotIn(link.child_id, parents)  # a child is never a parent
        # One child board per parent (epic #2206 decision A).
        for parent_id in parents:
            self.assertEqual(
                links.filter(parent_id=parent_id).values("child__board_id").distinct().count(), 1,
            )

    def test_planned_children_wait_for_a_later_stage_and_one_is_released(self):
        planned = CardParentLink.objects.filter(
            needed_at_column__isnull=False, planned_released_at__isnull=True,
        ).select_related("parent__column", "needed_at_column")
        self.assertGreaterEqual(planned.count(), 5)
        for link in planned:
            self.assertEqual(link.needed_at_column.board_id, link.parent.board_id)
            self.assertGreater(link.needed_at_column.position, link.parent.column.position)
        released = CardParentLink.objects.filter(needed_at_column__isnull=False, planned_released_at__isnull=False)
        self.assertEqual(released.count(), 1)
        link = released.get()
        self.assertLessEqual(link.needed_at_column.position, link.parent.column.position)
        # The release cannot precede the parent reaching the needed column, and the
        # child is not moved before it was released.
        arrival = link.parent.movements.filter(to_column=link.needed_at_column).order_by("-moved_at").first()
        row = link.child.activities.get(event_type=CardActivity.EventType.PLANNED_RELEASED)
        self.assertGreaterEqual(link.planned_released_at, arrival.moved_at)
        self.assertGreaterEqual(row.created_at, arrival.moved_at)
        first_move = link.child.movements.filter(movement_type="move", from_column__isnull=False).order_by("moved_at").first()
        self.assertGreater(first_move.moved_at, link.planned_released_at)

    def test_links_leave_history_on_both_cards_and_one_pair_was_relinked(self):
        ET = CardActivity.EventType
        for link in CardParentLink.objects.all():
            self.assertTrue(link.child.activities.filter(event_type=ET.PARENT_LINKED).exists(), link.child.title)
            self.assertTrue(link.parent.activities.filter(event_type=ET.CHILD_LINKED).exists(), link.parent.title)
        child = Card.objects.get(
            board__name="Deal Support", title="Book a security specialist for Copperline's 5G core assessment",
        )
        kinds = list(child.activities.filter(event_type__in=[ET.PARENT_LINKED, ET.PARENT_UNLINKED])
                     .order_by("created_at", "id").values_list("event_type", flat=True))
        self.assertEqual(kinds, [ET.PARENT_LINKED, ET.PARENT_UNLINKED, ET.PARENT_LINKED])
        self.assertTrue(hasattr(child, "parent_link"))

    def test_released_planned_child_has_no_actor(self):
        # Mirrors services/planned_children.py: a parent-driven release names no
        # actor, so the parent's mover stays hidden on a hidden-parent timeline.
        released = CardParentLink.objects.get(planned_released_at__isnull=False)
        row = released.child.activities.get(event_type=CardActivity.EventType.PLANNED_RELEASED)
        self.assertIsNone(row.actor)
        self.assertEqual(row.from_value, "parent_reached")

    def test_rerun_without_wipe_warns_that_the_build_out_was_skipped(self):
        Board.objects.filter(name="Deal Support").delete()
        with _demo_site_without_gallery():
            out, _err = _seed(demo_site=True)
        self.assertIn("Re-run with --wipe", out)
        self.assertFalse(Board.objects.get(name=OVERLAY).default_child_board)

    def test_visitor_reads_every_connected_board_and_children_mode(self):
        from rest_framework.test import APIClient
        from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED, get_board_roles

        names = self.PARENT_BOARDS + self.CHILD_BOARDS
        boards = list(Board.objects.filter(name__in=names).select_related(GROUP_ANCESTOR_SELECT_RELATED))
        roles = get_board_roles(self.visitor, boards)
        placed = {
            b: Group.objects.get(name=spec["name"], parent__name="Acme Co").pk
            for spec in DEMO_SITE_SUBGROUPS
            for b in spec["boards"]
        }
        for board in boards:
            # The board has a group ancestor (#3196), but the visitor's direct
            # MEMBER membership still decides the role, and Children mode below
            # must still answer with the group-ancestor path in play (#2443).
            self.assertEqual(board.group_id, placed.get(board.name), board.name)
            self.assertEqual(roles[board.pk], BoardMembership.Role.MEMBER, board.name)
        client = APIClient()
        client.force_authenticate(self.visitor)
        for name in self.PARENT_BOARDS:
            response = client.get(f"/api/v1/boards/{Board.objects.get(name=name).pk}/children-view/")
            self.assertEqual(response.status_code, 200, name)
            self.assertTrue(response.data["lanes"], name)
            # Per-lane child counts match the links seeded under that lane's parents.
            links = CardParentLink.objects.filter(parent__board__name=name).select_related("child__column")
            expected = {}
            for link in links:
                expected[link.parent.swimlane_id] = expected.get(link.parent.swimlane_id, 0) + 1
            got = {lane["id"]: lane["total"] for lane in response.data["lanes"] if lane["total"]}
            self.assertEqual(got, expected, name)
            self.assertGreaterEqual(len(got), 2, name)
            blocked = sum(lane["blocked"] for lane in response.data["lanes"])
            # A child reads blocked from a manual block or an active blocker.
            self.assertGreaterEqual(blocked, links.filter(child__blocked_at__isnull=False).count(), name)
        overlay_data = client.get(f"/api/v1/boards/{Board.objects.get(name=OVERLAY).pk}/children-view/").data
        self.assertGreaterEqual(overlay_data["board_total"]["blocked"], 1)
        for name in self.CHILD_BOARDS:
            response = client.get(f"/api/v1/boards/{Board.objects.get(name=name).pk}/")
            self.assertEqual(response.status_code, 200, name)
            # A child board is not a parent board: Children mode is refused.
            self.assertEqual(client.get(f"/api/v1/boards/{Board.objects.get(name=name).pk}/children-view/").status_code, 400)

    def test_children_mode_has_work_in_progress_by_state(self):
        links = CardParentLink.objects.filter(child__board__name="Deal Support")
        columns = set(links.values_list("child__column__name", flat=True))
        self.assertEqual(columns, {"Requested", "Assigned", "In progress", "Done"})
        self.assertTrue(links.filter(child__blocked_at__isnull=False).exists())  # a blocked child



@override_settings(**_DEMO_SITE_SETTINGS)
# #3307: the class seeds the demo site in setUpTestData (~45-135 s on Postgres CI), far past
# the ~10 s `slow` threshold, so backend-test and the per-push pg matrix skip it.
@pytest.mark.slow
class DemoSiteFlagshipOverlayTests(TestCase):
    """#2599: the overlay board is the largest, most complete showcase."""

    @classmethod
    def setUpTestData(cls):
        # No gallery boards (#3169): every assertion is about the overlay board. The tests that
        # compare it with every board or read every row are in SeedDemoSiteContentTests.
        with _demo_site_without_gallery():
            _seed(demo_site=True)
        cls.board = Board.objects.get(name=OVERLAY)

    def test_the_overlay_board_has_a_us_time_zone(self):
        self.assertEqual(self.board.time_zone, "America/New_York")

    def test_the_sample_pipeline_and_lanes_are_kept(self):
        data = _sample("sales_overlay")
        self.assertEqual(
            list(self.board.columns.order_by("position").values_list("name", flat=True)),
            [c["name"] for c in data["columns"]],
        )
        self.assertEqual(self.board.swimlanes.count(), len(data["swimlanes"]))

    def test_it_shows_stages_tracks_field_sets_limits_and_health(self):
        self.assertEqual(
            list(SubColumn.objects.filter(column__board=self.board, column__name="Commercial")
                 .order_by("position").values_list("name", flat=True)),
            ["Pricing", "Legal review", "Approval"],
        )
        tracks = StageTrack.objects.filter(column__board=self.board)
        self.assertEqual({t.field_definition.name for t in tracks}, {"Security review", "Legal review"})
        self.assertEqual(CustomFieldSet.objects.filter(board=self.board).count(), 3)
        self.assertTrue(self.board.columns.exclude(weight_limit=None).exists())
        self.board.refresh_from_db()
        self.assertEqual(self.board.health_status, "at_risk")
        self.assertTrue(self.board.enforce_wip_limits)

    def test_demo_lanes_carry_health_history_matching_their_pin(self):
        # #3052: a demo lane shows history, and its pin equals the newest row.
        from boards.management.commands import _demo_site_connected, _demo_site_data
        from boards.models import SwimlaneHealthChange

        specs = {name: st.get("lane_health", {}) for name, st in _demo_site_data._STRUCTURE.items()}
        specs[OVERLAY] = _demo_site_connected.OVERLAY_STRUCTURE["lane_health"]
        seeded_lanes = 0
        for board in Board.objects.filter(name__in=list(specs)):
            spec = specs[board.name]
            for lane in board.swimlanes.order_by("position", "id"):
                rows = SwimlaneHealthChange.objects.filter(swimlane=lane)
                if lane.name not in spec:
                    # Absent input: a lane with no spec has no history and no pin.
                    self.assertFalse(rows.exists(), (board.name, lane.name))
                    self.assertIsNone(lane.health_status, (board.name, lane.name))
                    continue
                seeded_lanes += 1
                newest = rows.order_by("-changed_at", "-id").first()
                self.assertEqual(rows.count(), len(spec[lane.name]), (board.name, lane.name))
                self.assertEqual(lane.health_status, newest.to_status)
                self.assertEqual(lane.health_status_changed_at, newest.changed_at)
                self.assertEqual(lane.health_status_changed_by_id, newest.changed_by_id)
                self.assertEqual(lane.health_status_note, spec[lane.name][-1][3])
        self.assertGreaterEqual(seeded_lanes, 10)
        lanes = list(self.board.swimlanes.order_by("position", "id")[:3])
        self.assertTrue(SwimlaneHealthChange.objects.filter(swimlane=lanes[1], from_status="on_track", to_status="on_track").exists())
        # (The "sales history stays on the sales boards" check reads every board: it is
        # SeedDemoSiteContentTests.test_sales_flavored_lane_history_stays_on_the_sales_boards.)

    def test_lanes_carry_wip_limits_and_some_are_over(self):
        from django.db.models import Count, Q

        # The product counts open cards in non-done columns (services/cards.py).
        lanes = {
            lane.name: (lane.n, lane.wip_limit)
            for lane in self.board.swimlanes.exclude(wip_limit=None).annotate(
                n=Count("cards", filter=Q(cards__archived_at__isnull=True, cards__column__is_done=False))
            )
        }
        self.assertGreaterEqual(len(lanes), 3)
        self.assertEqual(lanes["Harborview Bank"], (10, 4))
        self.assertEqual(lanes["Copperline Telecom"], (9, 5))
        self.assertEqual(lanes["Granite Peak Energy"], (8, 12))

    def test_weight_is_the_deal_size(self):
        from boards.management.commands._demo_site_connected import _weight_for

        values = dict(
            CustomFieldValue.objects.filter(card__board=self.board, field_definition__name="Deal value")
            .values_list("card_id", "value")
        )
        from boards.management.commands._demo_site_gallery import SALES_OVERLAY

        generated = Card.objects.filter(board=self.board, archived_at__isnull=True).exclude(
            title__in=[c[0] for c in SALES_OVERLAY["cards"]],
        )
        self.assertGreaterEqual(generated.count(), 50)
        for card in generated:
            self.assertEqual(card.weight, _weight_for(int(values[card.id])), card.title)

    def test_commercial_is_a_dwell_hot_spot(self):
        now = timezone.now()

        def waited(card):
            return (now - card.movements.order_by("-moved_at").first().moved_at).days

        open_cards = Card.objects.filter(board=self.board, archived_at__isnull=True, column__is_done=False)
        commercial = [waited(c) for c in open_cards.filter(column__name="Commercial")]
        self.assertGreaterEqual(len([w for w in commercial if w >= 14]), 3)
        others = [(c.column.name, c.title, waited(c)) for c in open_cards.exclude(column__name="Commercial")]
        self.assertTrue(others)
        for column, title, days in others:
            self.assertLess(days, max(commercial), f"{column}: {title} has waited as long as Commercial's oldest")
        # Commercial's oldest deal is the oldest open card on the whole board.
        self.assertEqual(max(commercial), max(days for _, _, days in others + [("Commercial", "", max(commercial))]))



@override_settings(**_DEMO_SITE_SETTINGS)
class DemoSiteActivityVocabularyTests(TestCase):
    """#2607: the seeded activity corpus survives a wipe and reseed.

    The checks that only read one seed are in ``SeedDemoSiteContentTests`` (#2818).
    """

    @pytest.mark.slow
    def test_the_corpus_is_the_same_after_a_wipe_and_reseed(self):
        from collections import Counter

        def corpus():
            return Counter(CardActivity.objects.values_list("card__board__name", "event_type"))

        def fingerprint():
            # Deterministic payload fields only: no ids, no timestamps.
            return sorted(CardActivity.objects.values_list(
                "card__board__name", "card__title", "event_type", "from_value", "to_value", "item_text",
            ), key=lambda r: tuple(str(x) for x in r))

        # from_value / to_value carry dates counted from today (#2812).
        with _frozen_now(timezone.now()):
            _seed(demo_site=True)
            first, first_fp = corpus(), fingerprint()
            _seed(demo_site=True, wipe=True)
            self.assertEqual(first, corpus())
            self.assertEqual(first_fp, fingerprint())

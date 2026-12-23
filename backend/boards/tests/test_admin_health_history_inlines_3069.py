"""Read-only health history inlines on the board and group admin pages (#3069).

Mirrors the swimlane inline (#3052): no add, change or delete; newest first;
the author is joined in one query; a board save from the admin records one row
per real change. The group admin is view-only (no change permission), so it
never writes history; its page only shows it.
"""
from django.contrib.admin.sites import AdminSite
from django.db import connection
from django.test import RequestFactory, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone

from accounts.models import User
from boards.admin import BoardAdmin, BoardHealthChangeInline
from boards.models import Board, BoardHealthChange
from groups.admin import GroupAdmin, GroupHealthChangeInline
from groups.models import Group, GroupHealthChange

# Rendered admin pages need a static storage that works without collectstatic.
_STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}
NOTE = "inline-note-3069"


@override_settings(STORAGES=_STORAGES)
class HealthInlineTests(TestCase):
    def setUp(self):
        self.root = User.objects.create_superuser(username="root_3069", email="r3069@example.test", password="pw")
        self.board = Board.objects.create(name="B3069", owner=self.root)
        self.group = Group.objects.create(name="G3069", owner=self.root)

    def _rows(self, model, **fk):
        now = timezone.now()
        for i, status in enumerate(("on_track", "at_risk", "off_track")):
            model.objects.create(
                changed_by=User.objects.create_user(username=f"au{model.__name__}{i}", password="pw"),
                changed_at=now + timezone.timedelta(minutes=i), to_status=status,
                note=NOTE if i == 2 else "", **fk,
            )

    def test_permission_methods_deny_everything(self):
        request = RequestFactory().get("/")
        request.user = self.root
        for inline_cls, model in ((BoardHealthChangeInline, Board), (GroupHealthChangeInline, Group)):
            inline = inline_cls(model, AdminSite())
            self.assertFalse(inline.has_add_permission(request, None))
            self.assertFalse(inline.has_change_permission(request, None))
            self.assertFalse(inline.has_delete_permission(request, None))
            self.assertEqual(set(inline.readonly_fields), set(inline.fields))

    def test_inlines_are_registered_on_both_admins(self):
        self.assertIn(BoardHealthChangeInline, BoardAdmin.inlines)
        self.assertIn(GroupHealthChangeInline, GroupAdmin.inlines)

    def test_queryset_is_newest_first_with_constant_queries(self):
        self._rows(BoardHealthChange, board=self.board)
        request = RequestFactory().get("/")
        request.user = self.root
        inline = BoardHealthChangeInline(Board, AdminSite())
        with CaptureQueriesContext(connection) as ctx:
            rows = list(inline.get_queryset(request))
            authors = [r.changed_by.username for r in rows]
        self.assertEqual(len(ctx), 1)
        self.assertEqual([r.to_status for r in rows], ["off_track", "at_risk", "on_track"])
        self.assertEqual(len(authors), 3)

    def test_board_page_renders_history_read_only(self):
        self._rows(BoardHealthChange, board=self.board)
        self.client.force_login(self.root)
        r = self.client.get(reverse("admin:boards_board_change", args=[self.board.pk]))
        self.assertEqual(r.status_code, 200)
        self.assertContains(r, "Health history")
        self.assertContains(r, NOTE)
        # No add-another row and no delete checkbox on the history inline.
        self.assertNotContains(r, "health_changes-0-DELETE")
        self.assertNotContains(r, "health_changes-__prefix__")

    def test_group_page_renders_history_read_only(self):
        self._rows(GroupHealthChange, group=self.group)
        self.client.force_login(self.root)
        r = self.client.get(reverse("admin:groups_group_change", args=[self.group.pk]))
        self.assertEqual(r.status_code, 200)
        self.assertContains(r, "Health history")
        self.assertContains(r, NOTE)
        self.assertNotContains(r, "health_changes-0-DELETE")

    def test_group_admin_cannot_write_history(self):
        """The group admin has no change permission, so a POST adds no row."""
        self.client.force_login(self.root)
        url = reverse("admin:groups_group_change", args=[self.group.pk])
        res = self.client.post(url, {"name": "renamed", "health_changes-TOTAL_FORMS": "0", "health_changes-INITIAL_FORMS": "0"})
        self.assertEqual(res.status_code, 403)
        self.assertEqual(GroupHealthChange.objects.filter(group=self.group).count(), 0)
        self.group.refresh_from_db()
        self.assertEqual(self.group.name, "G3069")

    def test_board_admin_save_adds_one_row_per_real_change(self):
        request = RequestFactory().post("/")
        request.user = self.root
        model_admin = BoardAdmin(Board, AdminSite())
        board = Board.objects.get(pk=self.board.pk)
        board.health_status = "at_risk"
        with self.captureOnCommitCallbacks(execute=True):
            model_admin.save_model(request, board, None, True)
        change = BoardHealthChange.objects.get(board=self.board)
        self.assertEqual((change.from_status, change.to_status, change.changed_by), (None, "at_risk", self.root))
        # A second save with the same value is not a change: still one row.
        board = Board.objects.get(pk=self.board.pk)
        with self.captureOnCommitCallbacks(execute=True):
            model_admin.save_model(request, board, None, True)
        self.assertEqual(BoardHealthChange.objects.filter(board=self.board).count(), 1)


@override_settings(STORAGES=_STORAGES)
class HealthInlineCapTests(TestCase):
    """#3069 perf-check: the inline shows the newest 100 rows per parent, in constant queries."""

    def setUp(self):
        self.root = User.objects.create_superuser(username="root_cap", email="rcap@example.test", password="pw")
        self.board = Board.objects.create(name="Bcap", owner=self.root)
        self.other = Board.objects.create(name="Bother", owner=self.root)

    def _bulk(self, board, n, prefix, hours_ago=24):
        base = timezone.now() - timezone.timedelta(hours=hours_ago)
        BoardHealthChange.objects.bulk_create(
            BoardHealthChange(
                board=board, changed_by=self.root, changed_at=base + timezone.timedelta(minutes=i),
                to_status="on_track", note=f"{prefix}-{i}",
            )
            for i in range(n)
        )

    def _page(self, board):
        self.client.force_login(self.root)
        with CaptureQueriesContext(connection) as ctx:
            r = self.client.get(reverse("admin:boards_board_change", args=[board.pk]))
        self.assertEqual(r.status_code, 200)
        return r, len(ctx)

    def test_inline_is_capped_per_parent_and_query_count_is_constant(self):
        self._bulk(self.other, 130, "other")  # a busier sibling must not eat this board's window
        self._bulk(self.board, 50, "few")
        # Throwaway load: Django's ContentType cache is per-process, so the first admin change
        # page in a cold process costs one extra ContentType query. Without this the measured
        # q_few exceeded q_many by one whenever no earlier test had warmed the cache (the test
        # failed when run alone and in PG-matrix shard ordering). Both measured loads must be warm.
        self._page(self.board)
        r_few, q_few = self._page(self.board)
        self.assertContains(r_few, "few-0")
        self.assertContains(r_few, "few-49")
        self.assertContains(r_few, "Health history (latest 100)")
        self._bulk(self.board, 120, "many", hours_ago=10)  # all newer than the "few" rows
        r_many, q_many = self._page(self.board)
        self.assertEqual(r_many.content.decode().count("many-"), 100)
        self.assertContains(r_many, "many-119")  # newest kept
        self.assertNotContains(r_many, "few-")  # older rows fell out of the window
        self.assertNotContains(r_many, "other-")
        self.assertEqual(q_few, q_many)

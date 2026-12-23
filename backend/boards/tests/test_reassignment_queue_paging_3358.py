"""The needs-reassignment page counts in SQL and reads only its own cards (#3358)."""

from unittest import mock

from django.db import connection
from django.db.models.signals import post_init
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, Column, Swimlane
from boards.services import reassignment as service
from boards.views import reassignment as views

URL = "/api/v1/needs-reassignment/"
R = BoardMembership.Role


class QueuePagingTests(TestCase):
    def setUp(self):
        make = lambda name, **kw: User.objects.create_user(username=name, password="pass", **kw)  # noqa: E731
        self.root = make("q_root", can_access_all_content=True, is_site_admin=True)
        self.owner, self.member, self.viewer = make("q_owner"), make("q_member"), make("q_viewer")
        self.gone, self.off = make("q_gone"), make("q_off", is_active=False)
        self.boards = []
        # Names sort against the ids, so the facet and the row order differ.
        for name in ("Zulu", "Mike", "Alpha"):
            board = Board.objects.create(name=name, owner=self.owner)
            BoardMembership.objects.create(board=board, user=self.member, role=R.MEMBER)
            BoardMembership.objects.create(board=board, user=self.viewer, role=R.VIEWER)
            BoardMembership.objects.create(board=board, user=self.off, role=R.MEMBER)
            Column.objects.create(board=board, name="Todo", position=0)
            Swimlane.objects.create(board=board, name="Lane", position=0)
            self.boards.append(board)
        # Interleaved across boards, so card id order is not board order.
        people = [self.gone, self.viewer, self.member, self.off, None]
        for i in range(30):
            self.card(self.boards[i % 3], people[i % 5], f"c{i}")
        self.card(self.boards[0], self.gone, "archived", archived_at=timezone.now())
        self.client = APIClient()
        self.client.force_authenticate(self.root)

    def card(self, board, assignee, title, **extra):
        return Card.objects.create(
            board=board, column=board.columns.first(), swimlane=board.swimlanes.first(), title=title,
            created_by=self.owner, assignee=assignee, position=Card.objects.count(), **extra,
        )

    def get(self, **params):
        res = self.client.get(URL, params)
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()

    def expected(self):
        """The per-card derivation the page used to be sliced from."""
        boards = views.administered_boards(self.root)
        rows = service.cards_needing_reassignment(boards, reader_roles=views.reader_roles_for(boards))
        return [(r.card_id, r.board_id, r.assignee_id, r.reason) for r in rows]

    def rows(self, body):
        return [
            (r["card"]["id"], r["board"]["id"], r["assignee"]["id"], r["reason"]) for r in body["results"]
        ]

    def test_every_page_size_walks_the_same_queue(self):
        expected = self.expected()
        self.assertEqual(len(expected), 18)
        # 6 per board, so these sizes end pages inside, on and across boards.
        for size in (1, 4, 6, 7, 50):
            with self.subTest(size=size), mock.patch.object(views, "PAGE_SIZE", size):
                walked, page = [], 1
                while True:
                    body = self.get(page=page)
                    self.assertEqual(body["count"], 18)
                    if not body["results"]:
                        break
                    walked += self.rows(body)
                    page += 1
                self.assertEqual(walked, expected)

    def test_titles_and_facet(self):
        body = self.get()
        titles = dict(Card.objects.values_list("pk", "title"))
        self.assertEqual([r["card"]["title"] for r in body["results"]], [titles[r[0]] for r in self.expected()])
        self.assertEqual([(b["name"], b["count"]) for b in body["boards"]], [("Alpha", 6), ("Mike", 6), ("Zulu", 6)])

    def test_board_filter_pages_that_board_and_keeps_the_facet(self):
        target = self.boards[1]
        with mock.patch.object(views, "PAGE_SIZE", 4):
            first, second = self.get(board=target.pk), self.get(board=target.pk, page=2)
        self.assertEqual((first["count"], second["count"]), (6, 6))
        self.assertEqual(len(second["boards"]), 3)
        self.assertEqual(
            self.rows(first) + self.rows(second), [r for r in self.expected() if r[1] == target.pk],
        )

    def test_window_past_the_end_reads_no_cards(self):
        boards = views.administered_boards(self.root)
        flagged = service.flagged_assignees(boards, reader_roles=views.reader_roles_for(boards))
        with self.assertNumQueries(0):
            self.assertEqual(service.flagged_card_window(flagged, 18, 50), [])
            self.assertEqual(service.flagged_card_window([], 0, 50), [])

    def test_absent_reader_role_gets_the_redacted_reason(self):
        # #1075: a missing role map never yields the full rule. The deactivated
        # member is flagged for an admin and not for an unknown reader.
        boards = views.administered_boards(self.root)
        flagged = service.flagged_assignees(boards, reader_roles=None)
        self.assertEqual({f.assignee_id for f in flagged}, {self.gone.pk, self.viewer.pk})
        self.assertEqual(service.flagged_assignees([], reader_roles=None), [])

    def test_rows_read_do_not_grow_with_the_instance(self):
        def read():
            fetched, instances = [], []

            def count_rows(execute, sql, params, many, context):
                result = execute(sql, params, many, context)
                if 'FROM "cards"' in sql:
                    fetched.append(sql)
                return result

            def on_init(sender, **kwargs):
                instances.append(sender)

            post_init.connect(on_init, sender=Card)
            try:
                with connection.execute_wrapper(count_rows), CaptureQueriesContext(connection) as ctx:
                    self.assertEqual(len(self.get()["results"]), 5)
            finally:
                post_init.disconnect(on_init, sender=Card)
            return fetched, instances, len(ctx)

        with mock.patch.object(views, "PAGE_SIZE", 5):
            before = read()
            for i in range(60):
                self.card(self.boards[i % 3], self.gone if i % 2 else self.member, f"more{i}")
            after = read()
        self.assertEqual(before[2], after[2])
        for fetched, instances, _ in (before, after):
            self.assertEqual(instances, [])
            # Every statement on cards is either grouped by pair or limited to the page.
            self.assertEqual(len(fetched), 2, fetched)
            self.assertIn("GROUP BY", fetched[0])
            self.assertIn("LIMIT 5", fetched[1])

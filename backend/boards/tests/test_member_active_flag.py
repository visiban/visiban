"""``is_active`` on ``/full/`` member rows: which readers get it, and what it says."""
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership

R = BoardMembership.Role


class MemberActiveFlagTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="maf_owner", password="pw")
        self.board = Board.objects.create(name="B", owner=self.owner)
        self.readers = {
            role: User.objects.create_user(username=f"maf_{role}", password="pw") for role in R.values
        }
        self.gone = User.objects.create_user(username="maf_gone", password="pw", is_active=False)
        self.plain_site = User.objects.create_user(username="maf_site", password="pw", is_site_admin=True)
        for role, user in self.readers.items():
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        for user in (self.gone, self.plain_site):
            BoardMembership.objects.create(board=self.board, user=user, role=R.MEMBER)

    def rows(self, user):
        api = APIClient()
        api.force_authenticate(user)
        resp = api.get(f"/api/v1/boards/{self.board.pk}/full/")
        self.assertEqual(resp.status_code, 200)
        return {m["user"]["username"]: m for m in resp.json()["members"]}

    def test_admins_read_it_on_every_row(self):
        wide = User.objects.create_user(username="maf_wide", password="pw", can_access_all_content=True)
        for reader in (self.owner, self.readers["admin"], self.plain_site, wide):
            with self.subTest(reader=reader.username):
                rows = self.rows(reader)
                self.assertEqual(
                    {name for name, row in rows.items() if row["is_active"] is False}, {"maf_gone"},
                )

    def test_other_readers_read_it_on_every_row_too(self):
        """Every board reader, by the owner's ruling on ADR 0037 (#1392)."""
        for role in (R.MEMBER, R.COLLABORATOR, R.VIEWER):
            with self.subTest(role=role):
                rows = self.rows(self.readers[role])
                self.assertEqual(
                    {name: row["is_active"] for name, row in rows.items()},
                    {name: name != "maf_gone" for name in rows},
                )
                self.assertIn("maf_gone", rows)

    def test_rows_for_accounts_with_all_content_access_cost_no_query_each(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                rows = self.rows(self.plain_site)
            return len(ctx), rows

        User.objects.create_user(username="maf_w0", password="pw", can_access_all_content=True)
        before, _ = count()
        for i in range(1, 4):
            User.objects.create_user(
                username=f"maf_w{i}", password="pw", can_access_all_content=True, is_active=i != 3,
            )
        after, rows = count()
        self.assertEqual(after, before)
        self.assertIs(rows["maf_w3"]["is_active"], False)

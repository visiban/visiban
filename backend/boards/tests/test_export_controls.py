"""Tests for per-board export threshold (#843) and export audit log (#842).

Covers the permission boundary (below-threshold roles cannot export), the
audit-log write on success (no write on denial), the owner/site-admin bypass,
the role-at-export capture, and the admin-only export-history endpoint.
"""

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardExportLog, BoardMembership, Card, Column, Swimlane,
)


def _make_board(owner, export_min_role="viewer"):
    board = Board.objects.create(
        name="Export Board", owner=owner, export_min_role=export_min_role
    )
    BoardMembership.objects.create(
        board=board, user=owner, role=BoardMembership.Role.ADMIN
    )
    col = Column.objects.create(board=board, name="Todo", position=0)
    swim = Swimlane.objects.create(board=board, name="General", position=0)
    Card.objects.create(
        board=board, column=col, swimlane=swim, title="C1",
        created_by=owner, position=0,
    )
    Card.objects.create(
        board=board, column=col, swimlane=swim, title="C2",
        created_by=owner, position=1,
    )
    return board


def _add_member(board, user, role):
    BoardMembership.objects.create(board=board, user=user, role=role)


class ExportMinRoleGateTests(TestCase):
    """#843 — the per-board threshold is enforced on /export/."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.viewer = User.objects.create_user(username="viewer", password="pass")
        self.collab = User.objects.create_user(username="collab", password="pass")
        self.member = User.objects.create_user(username="member", password="pass")
        self.admin = User.objects.create_user(username="admin_user", password="pass")
        self.board = _make_board(self.owner)
        _add_member(self.board, self.viewer, BoardMembership.Role.VIEWER)
        _add_member(self.board, self.collab, BoardMembership.Role.COLLABORATOR)
        _add_member(self.board, self.member, BoardMembership.Role.MEMBER)
        _add_member(self.board, self.admin, BoardMembership.Role.ADMIN)

    def _get(self, user, fmt="csv"):
        # ``?format=csv`` is sent explicitly (accepted since #1790) so the gate
        # is exercised on the format-negotiation path as well as the default.
        c = APIClient()
        c.force_authenticate(user)
        qs = f"?format={fmt}"
        return c.get(f"/api/v1/boards/{self.board.id}/export/{qs}")

    def test_default_viewer_threshold_allows_every_role(self):
        for u in (self.viewer, self.collab, self.member, self.admin, self.owner):
            r = self._get(u)
            self.assertEqual(r.status_code, status.HTTP_200_OK, f"{u.username} blocked")

    def test_admin_threshold_blocks_below_admin(self):
        self.board.export_min_role = "admin"
        self.board.save(update_fields=["export_min_role"])
        for u in (self.viewer, self.collab, self.member):
            r = self._get(u)
            self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN, f"{u.username}")
            body = r.json()
            self.assertEqual(body["code"], "export_restricted")
            self.assertEqual(body["min_role"], "admin")
        r_admin = self._get(self.admin)
        self.assertEqual(r_admin.status_code, status.HTTP_200_OK)

    def test_member_threshold_allows_member_and_above(self):
        self.board.export_min_role = "member"
        self.board.save(update_fields=["export_min_role"])
        self.assertEqual(self._get(self.viewer).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self._get(self.collab).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self._get(self.member).status_code, status.HTTP_200_OK)
        self.assertEqual(self._get(self.admin).status_code, status.HTTP_200_OK)

    def test_collaborator_threshold_allows_collab_and_above(self):
        """export_min_role='collaborator': viewer is blocked, collaborator and above pass."""
        self.board.export_min_role = "collaborator"
        self.board.save(update_fields=["export_min_role"])
        r_viewer = self._get(self.viewer)
        self.assertEqual(r_viewer.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(r_viewer.json()["min_role"], "collaborator")
        self.assertEqual(self._get(self.collab).status_code, status.HTTP_200_OK)
        self.assertEqual(self._get(self.member).status_code, status.HTTP_200_OK)
        self.assertEqual(self._get(self.admin).status_code, status.HTTP_200_OK)

    def test_owner_bypasses_admin_threshold(self):
        """Even if the threshold is ``admin`` and the owner has no explicit
        admin membership (edge case), the owner can still export."""
        self.board.export_min_role = "admin"
        self.board.save(update_fields=["export_min_role"])
        # Remove the owner's explicit admin membership to prove the bypass is
        # driven by Board.owner, not by the membership row.
        BoardMembership.objects.filter(board=self.board, user=self.owner).delete()
        self.board.memberships.create(user=self.owner, role=BoardMembership.Role.VIEWER)
        r = self._get(self.owner)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_site_admin_bypasses_threshold(self):
        self.board.export_min_role = "admin"
        self.board.save(update_fields=["export_min_role"])
        site_admin = User.objects.create_user(
            username="site", password="pass", can_access_all_content=True
        )
        r = self._get(site_admin)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_denied_export_does_not_create_audit_row(self):
        """Failed / denied exports are deliberately not logged."""
        self.board.export_min_role = "admin"
        self.board.save(update_fields=["export_min_role"])
        self._get(self.viewer)
        self.assertEqual(
            BoardExportLog.objects.filter(board=self.board).count(), 0
        )

    def test_patch_export_min_role_validates_allowed_values(self):
        c = APIClient()
        c.force_authenticate(self.owner)
        bad = c.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"export_min_role": "site_admin"},
            format="json",
        )
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("export_min_role must be one of", str(bad.json()["export_min_role"][0]))
        blank = c.patch(
            f"/api/v1/boards/{self.board.id}/", {"export_min_role": ""}, format="json",
        )
        self.assertEqual(blank.status_code, status.HTTP_400_BAD_REQUEST)

        ok = c.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"export_min_role": "admin"},
            format="json",
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK)
        self.board.refresh_from_db()
        self.assertEqual(self.board.export_min_role, "admin")

    def test_non_admin_cannot_change_export_min_role(self):
        c = APIClient()
        c.force_authenticate(self.member)
        r = c.patch(
            f"/api/v1/boards/{self.board.id}/",
            {"export_min_role": "admin"},
            format="json",
        )
        # perform_update() raises PermissionDenied → 403 for non-admin edits.
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)


class ExportMinRoleUnrecognizedValueTests(TestCase):
    """#1725 — a stored threshold outside the allowed set is admin-only.

    ``update()`` is used because it skips model validation, as a direct ORM
    or shell write would.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.users = {}
        self.board = _make_board(self.owner)
        for role in ("viewer", "collaborator", "member", "admin"):
            u = User.objects.create_user(username=f"u_{role}", password="pass")
            _add_member(self.board, u, role)
            self.users[role] = u

    def _get(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c.get(f"/api/v1/boards/{self.board.id}/export/?format=csv")

    def test_unrecognized_threshold_allows_admins_only(self):
        Board.objects.filter(pk=self.board.pk).update(export_min_role="admins")
        for role in ("viewer", "collaborator", "member"):
            r = self._get(self.users[role])
            self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN, role)
            self.assertEqual(r.json()["min_role"], "admin")
        self.assertEqual(self._get(self.users["admin"]).status_code, status.HTTP_200_OK)
        self.assertEqual(self._get(self.owner).status_code, status.HTTP_200_OK)

    def test_model_field_serializer_and_gate_share_allowed_values(self):
        from boards.serializers import BoardSerializer
        from boards.views.import_export import _EXPORT_ROLE_RANK

        values = {"viewer", "collaborator", "member", "admin"}
        self.assertEqual(set(Board.ExportMinRole.values), values)
        field = Board._meta.get_field("export_min_role")
        self.assertEqual({c[0] for c in field.choices}, values)
        ser_field = BoardSerializer().fields["export_min_role"]
        self.assertEqual(set(ser_field.choices), values)
        self.assertEqual({str(k) for k in _EXPORT_ROLE_RANK}, values)


class NormalizeExportMinRoleMigrationTests(TestCase):
    """#1725 — migration 0086 maps an out-of-set value to ``admin`` only."""

    def test_only_out_of_set_rows_change(self):
        import importlib

        from django.apps import apps

        mod = importlib.import_module("boards.migrations.0086_normalize_board_export_min_role")
        owner = User.objects.create_user(username="mig_owner", password="pass")
        boards = {
            v: Board.objects.create(name=f"B-{i}", owner=owner)
            for i, v in enumerate(["viewer", "collaborator", "member", "admin", "typo", ""])
        }
        for v, b in boards.items():
            Board.objects.filter(pk=b.pk).update(export_min_role=v)
        mod.normalize_export_min_role(apps, None)
        got = {v: Board.objects.get(pk=b.pk).export_min_role for v, b in boards.items()}
        self.assertEqual(
            got,
            {"viewer": "viewer", "collaborator": "collaborator", "member": "member",
             "admin": "admin", "typo": "admin", "": "viewer"},
        )


class ExportAuditLogTests(TestCase):
    """#842 — BoardExportLog is written after every successful export."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.admin = User.objects.create_user(username="admin_user", password="pass")
        self.member = User.objects.create_user(username="member", password="pass")
        self.board = _make_board(self.owner)
        _add_member(self.board, self.admin, BoardMembership.Role.ADMIN)
        _add_member(self.board, self.member, BoardMembership.Role.MEMBER)

    def _export(self, user, fmt="csv"):
        c = APIClient()
        c.force_authenticate(user)
        qs = "" if fmt == "csv" else f"?format={fmt}"
        return c.get(f"/api/v1/boards/{self.board.id}/export/{qs}")

    def test_csv_export_creates_log_row(self):
        r = self._export(self.member, fmt="csv")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        log = BoardExportLog.objects.get(board=self.board)
        self.assertEqual(log.actor, self.member)
        self.assertEqual(log.role_at_export, "member")
        self.assertEqual(log.export_format, "csv")
        self.assertEqual(log.row_count, 2)

    def test_json_export_creates_log_row(self):
        r = self._export(self.admin, fmt="json")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        log = BoardExportLog.objects.get(board=self.board)
        self.assertEqual(log.actor, self.admin)
        self.assertEqual(log.role_at_export, "admin")
        self.assertEqual(log.export_format, "json")

    def test_owner_export_records_role_as_owner_not_admin(self):
        """Owner is a distinct audit identity — Jordan's retro case."""
        r = self._export(self.owner)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        log = BoardExportLog.objects.filter(board=self.board).latest("created_at")
        self.assertEqual(log.role_at_export, "owner")

    def test_site_admin_export_records_role_as_site_admin(self):
        site = User.objects.create_user(
            username="site", password="pass", can_access_all_content=True
        )
        r = self._export(site)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        log = BoardExportLog.objects.filter(board=self.board).latest("created_at")
        self.assertEqual(log.role_at_export, "site_admin")

    def test_role_at_export_is_snapshotted_not_recomputed(self):
        """After the export, if the actor is demoted, the audit row still
        shows their role at the time of export — the whole point of the log.
        """
        self._export(self.member)
        log = BoardExportLog.objects.get(board=self.board, actor=self.member)
        # Demote the member to viewer.
        BoardMembership.objects.filter(board=self.board, user=self.member).update(
            role=BoardMembership.Role.VIEWER
        )
        log.refresh_from_db()
        self.assertEqual(log.role_at_export, "member")

    def test_audit_row_survives_actor_deactivation(self):
        """``actor`` is SET_NULL so an admin investigating can still see the
        row and the role after the user is deleted."""
        self._export(self.member)
        log_id = BoardExportLog.objects.get(board=self.board, actor=self.member).id
        self.member.delete()
        log = BoardExportLog.objects.get(pk=log_id)
        self.assertIsNone(log.actor)
        self.assertEqual(log.role_at_export, "member")


class ExportHistoryEndpointTests(TestCase):
    """#842 — GET /boards/{id}/export-history/ is admin+ only."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.admin = User.objects.create_user(username="admin_user", password="pass")
        self.member = User.objects.create_user(username="member", password="pass")
        self.viewer = User.objects.create_user(username="viewer", password="pass")
        self.board = _make_board(self.owner)
        _add_member(self.board, self.admin, BoardMembership.Role.ADMIN)
        _add_member(self.board, self.member, BoardMembership.Role.MEMBER)
        _add_member(self.board, self.viewer, BoardMembership.Role.VIEWER)

        # Seed a couple of export log rows so the response has something.
        BoardExportLog.objects.create(
            board=self.board, actor=self.owner,
            role_at_export="owner", export_format="json", row_count=5,
        )
        BoardExportLog.objects.create(
            board=self.board, actor=self.admin,
            role_at_export="admin", export_format="csv", row_count=3,
        )

    def _get(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c.get(f"/api/v1/boards/{self.board.id}/export-history/")

    def test_admin_can_read_history(self):
        r = self._get(self.admin)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        data = r.json()
        # The viewset's pagination wraps results under ``results``.
        entries = data["results"] if isinstance(data, dict) and "results" in data else data
        self.assertEqual(len(entries), 2)

    def test_owner_can_read_history(self):
        """Owner is treated as admin+ for export-history — board.owner FK
        always implies admin-level access through get_board_for_user()."""
        r = self._get(self.owner)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_member_cannot_read_history(self):
        r = self._get(self.member)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_viewer_cannot_read_history(self):
        r = self._get(self.viewer)
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

    def test_unauthenticated_gets_401(self):
        r = APIClient().get(f"/api/v1/boards/{self.board.id}/export-history/")
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_history_ordered_newest_first(self):
        r = self._get(self.admin)
        data = r.json()
        entries = data["results"] if isinstance(data, dict) and "results" in data else data
        timestamps = [e["created_at"] for e in entries]
        self.assertEqual(timestamps, sorted(timestamps, reverse=True))

    def test_history_payload_fields(self):
        r = self._get(self.admin)
        data = r.json()
        entries = data["results"] if isinstance(data, dict) and "results" in data else data
        entry = entries[0]
        self.assertEqual(
            set(entry.keys()),
            {
                "id", "actor", "actor_role_label", "export_format", "row_count",
                "created_at", "files_included", "file_count", "file_bytes",
            },
        )

    def test_history_with_null_actor_reports_null(self):
        """#1192: actor is a SET_NULL FK — an export row whose actor has since
        been deleted must serialize with `actor: null` rather than omitting the
        field or erroring."""
        BoardExportLog.objects.create(
            board=self.board, actor=None,
            role_at_export="member", export_format="json", row_count=1,
        )
        r = self._get(self.admin)
        data = r.json()
        entries = data["results"] if isinstance(data, dict) and "results" in data else data
        null_actor_entries = [e for e in entries if e["actor"] is None]
        self.assertEqual(len(null_actor_entries), 1)


class ExportMinRoleScopeTests(TestCase):
    """``export_min_role`` scopes the export action and file formats only.

    The setting is documented as limiting the export
    action (``/export/``, movement exports, and the web UI's export controls),
    not ordinary reads. These tests pin that scope so a change to it is a
    deliberate, documented decision rather than a side effect.
    """

    def setUp(self):
        self.owner = User.objects.create_user(username="scope_owner", password="pass")
        self.viewer = User.objects.create_user(username="scope_viewer", password="pass")
        self.board = _make_board(self.owner, export_min_role="admin")
        _add_member(self.board, self.viewer, BoardMembership.Role.VIEWER)
        self.client = APIClient()
        self.client.force_authenticate(self.viewer)

    def test_export_min_role_scopes_export_action_only(self):
        # The export action itself honors the threshold.
        r = self.client.get(f"/api/v1/boards/{self.board.id}/export/")
        self.assertEqual(r.status_code, status.HTTP_403_FORBIDDEN)

        # Ordinary reads are governed by board membership, not the threshold.
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(len(r.data), 2)

        r = self.client.get(f"/api/v1/boards/{self.board.id}/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.data["id"], self.board.id)
        self.assertEqual(r.data["name"], self.board.name)

        r = self.client.get(f"/api/v1/boards/{self.board.id}/full/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(sorted(c["title"] for c in r.data["cards"]), ["C1", "C2"])

        r = self.client.get("/api/v1/cards/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        titles = sorted(c["title"] for c in r.data["results"])
        self.assertEqual(titles, ["C1", "C2"])

    def test_export_min_role_scopes_export_action_only_card_actions(self):
        card = Card.objects.filter(board=self.board).first()
        # Seed a timeline entry through the real comment endpoint.
        owner_client = APIClient()
        owner_client.force_authenticate(self.owner)
        r = owner_client.post(
            f"/api/v1/boards/{self.board.id}/cards/{card.id}/comments/",
            {"body": "scope note"}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/{card.id}/timeline/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(r.data["results"]), 1)
        self.assertEqual(r.data["results"][0]["event_type"], "comment_added")

        archived = Card.objects.create(
            board=self.board, column=card.column, swimlane=card.swimlane,
            title="Archived", created_by=self.owner, position=5,
            archived_at=timezone.now(),
        )
        r = self.client.get(f"/api/v1/boards/{self.board.id}/cards/archived/")
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        rows = r.data["results"] if isinstance(r.data, dict) else r.data
        self.assertEqual([c["id"] for c in rows], [archived.id])

    def test_export_min_role_scopes_export_action_only_mcp(self):
        from mcp_server import tools
        from mcp_server.context import reset_current_user, set_current_user

        # Setup: the viewer holds a viewer membership and the board threshold
        # is admin, so the viewer is below export_min_role.
        self.assertEqual(self.board.export_min_role, "admin")
        self.assertTrue(
            BoardMembership.objects.filter(
                board=self.board, user=self.viewer, role=BoardMembership.Role.VIEWER
            ).exists()
        )
        token = set_current_user(self.viewer)
        try:
            listed = tools.list_cards(board_id=self.board.id)
            snapshot = tools.board_snapshot(board_id=self.board.id)
        finally:
            reset_current_user(token)
        self.assertNotIn("error", listed)
        self.assertNotIn("error", snapshot)
        cards = listed["cards"] if isinstance(listed, dict) else listed
        self.assertEqual(sorted(c["title"] for c in cards), ["C1", "C2"])
        self.assertEqual(sorted(c["title"] for c in snapshot["cards"]), ["C1", "C2"])

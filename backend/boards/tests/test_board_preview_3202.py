"""Preview as… a member: descriptor, uniform 404, history, parity (#3202)."""

import datetime
import json
import threading
from io import StringIO
from pathlib import Path
from unittest import skipUnless

import pytest
from django.core.management import call_command
from django.db import connection, connections
from django.test import TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from groups.models import Group, GroupMembership
from boards.models import (
    Board, BoardEvent, BoardMembership, BoardPreviewLog, CardActivity, Notification,
)
from boards.services import board_preview
from boards.services.board_preview import (
    DEFAULT_SUBJECT, PREVIEW_LOG_WINDOW, PreviewSubject, SubjectNotPreviewable,
    build_descriptor, resolve_column_rules, resolve_subject,
)

CASES_PATH = Path(__file__).resolve().parents[3] / "frontend" / "src" / "utils" / "columnRulesCases.json"


def _url(board, tail="preview"):
    return f"/api/v1/boards/{board.pk}/{tail}/"


class _World:
    """A board with an owner, an admin and one member of each previewable role."""

    def build(self):
        self.owner = User.objects.create_user(username="owner3202", password="x")
        self.admin = User.objects.create_user(username="admin3202", password="x")
        self.board = Board.objects.create(name="Preview board", owner=self.owner)
        BoardMembership.objects.create(board=self.board, user=self.admin, role="admin")
        self.by_role = {}
        for role in ("member", "collaborator", "viewer"):
            user = User.objects.create_user(username=f"{role}3202", password="x", display_name=f"{role.title()} Kim")
            BoardMembership.objects.create(board=self.board, user=user, role=role)
            self.by_role[role] = user
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def start(self, subject=..., client=None, board=None):
        body = {} if subject is ... else {"subject": subject}
        return (client or self.client).post(_url(board or self.board), body, format="json")


@pytest.mark.repo_files
class SharedCaseTableTests(TestCase):
    """The Python twin answers every row of the table the TS rule also reads."""

    def test_every_case_in_the_shared_table(self):
        table = json.loads(CASES_PATH.read_text())
        self.assertGreaterEqual(len(table["cases"]), 8)
        for case in table["cases"]:
            with self.subTest(case["name"]):
                show, layer = resolve_column_rules(case.get("board_lock"), case.get("own_switch"))
                self.assertEqual((show, layer), (case["show"], case["deciding_layer"]))


class DescriptorRoleFieldTests(_World, TestCase):
    """Role × field: every previewable role and the default sentinel."""

    def setUp(self):
        self.build()

    def test_role_by_field(self):
        expected = {
            # A plain member acts only on their own cards (ownership gate).
            "member": ("member", False, False),
            "collaborator": ("collaborator", False, False),
            "viewer": ("viewer", False, False),
        }
        for role, (eff, move, assign) in expected.items():
            with self.subTest(role):
                user = self.by_role[role]
                res = self.start(user.pk)
                self.assertEqual(res.status_code, 201, res.content)
                body = res.json()
                self.assertEqual(body["effective_role"], eff)
                self.assertEqual(body["can_move_others"], move)
                self.assertEqual(body["can_assign"], assign)
                self.assertEqual(body["subject_kind"], "member")
                self.assertEqual(body["subject"], {
                    "id": user.pk, "username": user.username,
                    "display_name": user.display_name, "avatar_url": user.avatar_url,
                })
                self.assertEqual(set(body), {
                    "subject", "subject_kind", "effective_role", "can_move_others", "can_assign",
                    "show_column_rules", "deciding_layer", "advanced_open",
                })

    def test_moderator_member_acts_on_others_cards(self):
        """The moderator flag is what lets a member move and assign others' cards."""
        member = self.by_role["member"]
        BoardMembership.objects.filter(board=self.board, user=member).update(is_moderator=True)
        body = self.start(member.pk).json()
        self.assertEqual(body["effective_role"], "member")
        self.assertEqual((body["can_move_others"], body["can_assign"]), (True, True))
        # A stored flag on a collaborator is ignored (#1944), as the server ignores it.
        collab = self.by_role["collaborator"]
        BoardMembership.objects.filter(board=self.board, user=collab).update(is_moderator=True)
        body = self.start(collab.pk).json()
        self.assertEqual((body["can_move_others"], body["can_assign"]), (False, False))

    def test_default_sentinel_is_a_member_with_default_settings(self):
        res = self.start(DEFAULT_SUBJECT)
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.json(), {
            "subject": None, "subject_kind": "default", "effective_role": "member",
            "can_move_others": False, "can_assign": False, "show_column_rules": False,
            "deciding_layer": "site_default", "advanced_open": None,
        })

    def test_column_rules_layers(self):
        member = self.by_role["member"]
        for lock, own, show, layer in (
            (True, False, True, "board_lock"),
            (False, True, True, "own_switch"),
            (False, False, False, "own_switch"),
            (False, None, False, "site_default"),
        ):
            with self.subTest(lock=lock, own=own):
                Board.objects.filter(pk=self.board.pk).update(always_show_column_rules=lock)
                User.objects.filter(pk=member.pk).update(show_column_rules=own)
                body = self.start(member.pk).json()
                self.assertEqual((body["show_column_rules"], body["deciding_layer"]), (show, layer))

    def test_advanced_open_reads_the_subjects_setting(self):
        member = self.by_role["member"]
        User.objects.filter(pk=member.pk).update(advanced_filters_open=True)
        self.assertIs(self.start(member.pk).json()["advanced_open"], True)
        User.objects.filter(pk=member.pk).update(advanced_filters_open=False)
        self.assertIs(self.start(member.pk).json()["advanced_open"], False)

    def test_owner_and_all_content_users_may_preview(self):
        for caller in (self.owner, User.objects.create_user(username="ac3202", password="x", can_access_all_content=True)):
            with self.subTest(caller.username):
                client = APIClient()
                client.force_authenticate(caller)
                self.assertEqual(self.start(self.by_role["member"].pk, client=client).status_code, 201)

    def test_roles_below_admin_get_403_and_outsiders_404(self):
        for role, user in self.by_role.items():
            with self.subTest(role):
                client = APIClient()
                client.force_authenticate(user)
                self.assertEqual(self.start(client=client).status_code, 403)
                self.assertEqual(client.get(_url(self.board, "preview-history")).status_code, 403)
        # is_site_admin alone grants no board access (permissions.get_board_role).
        for name, flags in (("outsider3202", {}), ("siteadmin3202", {"is_site_admin": True})):
            with self.subTest(name):
                client = APIClient()
                client.force_authenticate(User.objects.create_user(username=name, password="x", **flags))
                self.assertEqual(self.start(client=client).status_code, 404)
                self.assertEqual(client.get(_url(self.board, "preview-history")).status_code, 404)

    def test_malformed_subject_is_400(self):
        for raw in ("sam", True, 1.5, [1], {"id": 1}):
            with self.subTest(raw=raw):
                self.assertEqual(self.start(raw).status_code, 400)

    def test_preview_writes_no_notification_activity_or_event(self):
        before = (Notification.objects.count(), CardActivity.objects.count(), BoardEvent.objects.count())
        res = self.start(self.by_role["member"].pk)
        self.assertEqual(res.status_code, 201)
        after = (Notification.objects.count(), CardActivity.objects.count(), BoardEvent.objects.count())
        self.assertEqual(before, after)


class UniformNotFoundTests(_World, TestCase):
    """Every non-previewable target answers the same 404 (Rule 7)."""

    def setUp(self):
        self.build()

    def test_every_refused_target_is_one_404(self):
        deactivated = User.objects.create_user(username="gone3202", password="x", is_active=False)
        BoardMembership.objects.create(board=self.board, user=deactivated, role="member")
        site_admin = User.objects.create_user(username="sa3202", password="x", is_site_admin=True)
        BoardMembership.objects.create(board=self.board, user=site_admin, role="member")
        # On no member list; a listed one is ListedAllContentTests.
        all_content = User.objects.create_user(username="all3202", password="x", can_access_all_content=True)
        other_admin = User.objects.create_user(username="admin2_3202", password="x")
        BoardMembership.objects.create(board=self.board, user=other_admin, role="admin")
        outsider = User.objects.create_user(username="out3202", password="x")
        targets = {
            "other admin": other_admin.pk, "owner": self.owner.pk, "site admin": site_admin.pk,
            "all content": all_content.pk, "deactivated": deactivated.pk, "not on board": outsider.pk,
            "missing id": 987654321, "the caller": self.admin.pk, "zero": 0, "negative": -4,
        }
        bodies = set()
        for name, pk in targets.items():
            with self.subTest(name):
                res = self.start(pk)
                self.assertEqual(res.status_code, 404)
                bodies.add(res.content)
        self.assertEqual(len(bodies), 1)
        self.assertEqual(BoardPreviewLog.objects.count(), 0)


class ListedAllContentTests(_World, TestCase):
    """An all-content account on the member list, by who is asking."""

    def setUp(self):
        self.build()

    def _all_content(self, name, role=None, **fields):
        user = User.objects.create_user(username=name, password="x", can_access_all_content=True, **fields)
        if role:
            BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user

    def test_board_admin_gets_what_the_listed_role_shows(self):
        for role, ordinary in self.by_role.items():
            with self.subTest(role):
                settings = {"show_column_rules": True, "advanced_filters_open": True}
                User.objects.filter(pk=ordinary.pk).update(**settings)
                listed = self._all_content(f"ac_{role}3202", role, **settings)
                bodies = []
                for user in (ordinary, listed):
                    res = self.start(user.pk)
                    self.assertEqual(res.status_code, 201, res.content)
                    body = res.json()
                    subject = body.pop("subject")
                    self.assertEqual(set(subject), {"id", "username", "display_name", "avatar_url"})
                    self.assertEqual(subject["id"], user.pk)
                    bodies.append(body)
                self.assertEqual(bodies[0], bodies[1])
                self.assertEqual(bodies[1]["effective_role"], role)
        rows = self.client.get(_url(self.board, "preview-history")).json()["results"]
        self.assertEqual(
            {frozenset(r["subject"]) for r in rows}, {frozenset({"id", "username", "display_name", "avatar_url"})},
        )
        self.assertTrue(User.objects.get(username="ac_member3202").can_access_all_content)

    def test_moderator_flag_counts_as_for_any_member(self):
        listed = self._all_content("ac_mod3202", "member")
        BoardMembership.objects.filter(board=self.board, user=listed).update(is_moderator=True)
        body = self.start(listed.pk).json()
        self.assertEqual((body["can_move_others"], body["can_assign"]), (True, True))

    def test_group_role_lists_the_account(self):
        group = Group.objects.create(name="Preview group", owner=self.owner)
        Board.objects.filter(pk=self.board.pk).update(group=group)
        listed = self._all_content("ac_group3202")
        GroupMembership.objects.create(group=group, user=listed, role="viewer")
        self.assertEqual(self.start(listed.pk).json()["effective_role"], "viewer")
        GroupMembership.objects.filter(group=group, user=listed).update(role="admin")
        self.assertEqual(self.start(listed.pk).status_code, 404)

    def test_unlisted_or_admin_listed_is_404(self):
        for user in (self._all_content("ac_off3202"), self._all_content("ac_admin3202", "admin")):
            with self.subTest(user.username):
                self.assertEqual(self.start(user.pk).status_code, 404)
        self.assertEqual(BoardPreviewLog.objects.count(), 0)

    def test_a_caller_who_reads_all_content_access_is_refused(self):
        listed = self._all_content("ac_listed3202", "member")
        for name, flags in (("sa_admin3202", {"is_site_admin": True}), ("ac_caller3202", {"can_access_all_content": True})):
            with self.subTest(name):
                caller = User.objects.create_user(username=name, password="x", **flags)
                BoardMembership.objects.create(board=self.board, user=caller, role="admin")
                client = APIClient()
                client.force_authenticate(caller)
                self.assertEqual(self.start(listed.pk, client=client).status_code, 404)

    def test_absent_caller_or_role_fails_closed(self):
        listed = self._all_content("ac_absent3202", "member")
        with self.assertRaises(SubjectNotPreviewable):
            resolve_subject(self.board, listed.pk, None)
        subject = resolve_subject(self.board, listed.pk, self.admin)
        d = build_descriptor(self.board, None, subject)
        self.assertEqual((d["effective_role"], d["can_move_others"], d["can_assign"]), (None, False, False))


class AbsentInputTests(_World, TestCase):
    """#1075: a missing subject is the default sentinel, never the caller."""

    def setUp(self):
        self.build()

    def test_no_body_and_null_subject_mean_default(self):
        for subject in (..., None):
            with self.subTest(subject=subject):
                body = self.start(subject).json()
                self.assertEqual(body["subject_kind"], "default")
                self.assertIsNone(body["subject"])

    def test_resolve_subject_without_a_caller_refuses_an_id(self):
        with self.assertRaises(SubjectNotPreviewable):
            resolve_subject(self.board, self.by_role["member"].pk, None)

    def test_resolve_subject_with_absent_raw_is_default_not_caller(self):
        subject = resolve_subject(self.board, None, self.admin)
        self.assertIsNone(subject.user)
        self.assertEqual(subject.kind, "default")

    def test_descriptor_without_a_user_reads_no_settings(self):
        d = build_descriptor(self.board, "admin", PreviewSubject(kind="default", user=None, role="member"))
        self.assertEqual((d["deciding_layer"], d["advanced_open"]), ("site_default", None))

    def test_unknown_caller_role_ranks_lowest(self):
        self.assertEqual(board_preview.effective_role(None, "member"), None)
        self.assertEqual(board_preview.effective_role("admin", "viewer"), "viewer")


class PreviewHistoryTests(_World, TestCase):
    def setUp(self):
        self.build()

    def test_starts_dedupe_within_the_window(self):
        member = self.by_role["member"]
        self.start(member.pk)
        self.start(member.pk)
        self.start(DEFAULT_SUBJECT)
        self.assertEqual(BoardPreviewLog.objects.count(), 2)
        BoardPreviewLog.objects.update(created_at=timezone.now() - PREVIEW_LOG_WINDOW - datetime.timedelta(seconds=1))
        self.start(member.pk)
        self.assertEqual(BoardPreviewLog.objects.count(), 3)

    def test_history_is_admin_only_and_ids_only(self):
        member = self.by_role["member"]
        self.start(member.pk)
        self.start()
        res = self.client.get(_url(self.board, "preview-history"))
        self.assertEqual(res.status_code, 200)
        rows = res.json()["results"]
        self.assertEqual([r["subject_kind"] for r in rows], ["default", "member"])
        self.assertEqual(rows[1]["subject"]["id"], member.pk)
        self.assertEqual(rows[1]["actor"]["id"], self.admin.pk)
        self.assertEqual(set(rows[0]), {"id", "actor", "subject", "subject_kind", "created_at"})

    def test_history_is_board_scoped(self):
        other = Board.objects.create(name="Other", owner=self.admin)
        BoardPreviewLog.objects.create(board=other, actor=self.admin, subject_kind="default")
        self.assertEqual(self.client.get(_url(self.board, "preview-history")).json()["results"], [])

    def test_pruner_deletes_only_old_rows(self):
        old = BoardPreviewLog.objects.create(board=self.board, actor=self.admin, subject_kind="default")
        BoardPreviewLog.objects.filter(pk=old.pk).update(created_at=timezone.now() - datetime.timedelta(days=91))
        fresh = BoardPreviewLog.objects.create(board=self.board, actor=self.admin, subject_kind="default")
        out = StringIO()
        call_command("prune_board_preview_logs", "--dry-run", stdout=out)
        self.assertIn("Would delete 1", out.getvalue())
        self.assertEqual(BoardPreviewLog.objects.count(), 2)
        call_command("prune_board_preview_logs", stdout=StringIO())
        self.assertEqual(list(BoardPreviewLog.objects.values_list("pk", flat=True)), [fresh.pk])

    def test_pruner_rejects_zero_days(self):
        from django.core.management.base import CommandError
        with self.assertRaises(CommandError):
            call_command("prune_board_preview_logs", "--days", "0", stdout=StringIO())


@skipUnless(connection.vendor == "postgresql", "row locks need PostgreSQL")
class ConcurrentStartTests(_World, TransactionTestCase):
    """Two simultaneous starts by one admin of one subject write one row."""

    def setUp(self):
        self.build()

    def test_two_concurrent_starts_write_one_row(self):
        member_pk = self.by_role["member"].pk
        barrier = threading.Barrier(2)
        codes = []

        def worker():
            client = APIClient()
            client.force_authenticate(User.objects.get(pk=self.admin.pk))
            barrier.wait()
            codes.append(self.start(member_pk, client=client).status_code)
            connections.close_all()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(codes, [201, 201])
        self.assertEqual(BoardPreviewLog.objects.count(), 1)

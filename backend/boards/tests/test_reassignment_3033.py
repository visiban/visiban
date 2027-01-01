"""Needs reassignment queue (#3033): the rule, the endpoints and the digest."""

import datetime
import unittest

from django.conf import settings
from django.core import mail
from django.core.management import call_command
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board,
    BoardMembership,
    Card,
    CardActivity,
    CardMovement,
    Column,
    Notification,
    Swimlane,
)
from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED
from boards.services.reassignment import (
    REASON_NO_ACCESS,
    REASON_VIEW_ONLY,
    ALL_READERS_UNREDACTED,
    AccessSnapshot,
    cards_needing_reassignment,
)
from boards.utils import _get_assignable_member_ids, _get_effective_member_ids
from boards.views.reassignment import MAX_BULK_CARDS, administered_boards
from groups.models import Group, GroupMembership

URL = "/api/v1/needs-reassignment/"
ASSIGN_URL = "/api/v1/needs-reassignment/assign/"
R = BoardMembership.Role
G = GroupMembership.Role


def _user(name, **extra):
    return User.objects.create_user(username=name, password="pass", **extra)


def _board(name, owner, group=None):
    board = Board.objects.create(name=name, owner=owner, group=group)
    BoardMembership.objects.create(board=board, user=owner, role=R.ADMIN)
    Column.objects.create(board=board, name="Todo", position=0)
    Swimlane.objects.create(board=board, name="Lane", position=0)
    return board


def _card(board, title, assignee=None, **extra):
    return Card.objects.create(
        board=board, column=board.columns.first(), swimlane=board.swimlanes.first(),
        title=title, created_by=board.owner, assignee=assignee,
        position=Card.objects.filter(board=board).count(), **extra,
    )


def _loaded(*boards):
    return list(
        Board.objects.filter(pk__in=[b.pk for b in boards]).select_related(GROUP_ANCESTOR_SELECT_RELATED)
    )


class ReassignmentRuleTests(TestCase):
    """The service's ladder is the assignable ladder, case by case."""

    def setUp(self):
        self.owner = _user("owner")
        self.parent = Group.objects.create(name="Parent", owner=self.owner)
        self.child = Group.objects.create(name="Child", owner=self.owner, parent=self.parent)
        self.board = _board("Board", self.owner, group=self.child)
        self.people = {}
        cases = {
            "explicit_member": ("explicit", R.MEMBER),
            "explicit_collab": ("explicit", R.COLLABORATOR),
            "explicit_viewer": ("explicit", R.VIEWER),
            "explicit_bogus": ("explicit", "bogus"),
            "group_member": ("child", G.MEMBER),
            "group_viewer": ("child", G.VIEWER),
            "parent_admin": ("parent", G.ADMIN),
            # Highest role wins: viewer on the child, admin on the parent is admin.
            "near_viewer": ("child+parent", None),
            # An explicit viewer row does not limit a group admin.
            "viewer_over_group": ("viewer+child_admin", None),
            # It does narrow a group member.
            "viewer_over_member": ("viewer+child_member", None),
            "nobody": (None, None),
        }
        for name, (kind, role) in cases.items():
            u = _user(name)
            self.people[name] = u
            if kind == "explicit":
                BoardMembership.objects.create(board=self.board, user=u, role=role)
            elif kind == "child":
                GroupMembership.objects.create(group=self.child, user=u, role=role)
            elif kind == "parent":
                GroupMembership.objects.create(group=self.parent, user=u, role=role)
            elif kind == "child+parent":
                GroupMembership.objects.create(group=self.child, user=u, role=G.VIEWER)
                GroupMembership.objects.create(group=self.parent, user=u, role=G.ADMIN)
            elif kind in ("viewer+child_admin", "viewer+child_member"):
                BoardMembership.objects.create(board=self.board, user=u, role=R.VIEWER)
                GroupMembership.objects.create(
                    group=self.child, user=u, role=G.ADMIN if kind.endswith("admin") else G.MEMBER,
                )
        self.people["site_admin"] = _user("site_admin", can_access_all_content=True)
        self.people["owner"] = self.owner
        # Owner ruling: a deactivated account that still holds a role is flagged.
        self.people["inactive_member"] = _user("inactive_member", is_active=False)
        BoardMembership.objects.create(board=self.board, user=self.people["inactive_member"], role=R.MEMBER)

    def test_parity_with_assignable_and_effective_sets(self):
        board = _loaded(self.board)[0]
        snap = AccessSnapshot([board], user_ids={u.pk for u in self.people.values()})
        assignable = _get_assignable_member_ids(self.board)
        effective = _get_effective_member_ids(self.board)
        for name, u in self.people.items():
            reason = snap.reason(board.pk, u.pk)
            with self.subTest(name=name):
                if not u.is_active:
                    # The assignable pool ignores is_active (the card PATCH
                    # checks it separately); the queue flags it as no_access.
                    self.assertEqual(reason, REASON_NO_ACCESS)
                    continue
                self.assertEqual(reason is None, u.pk in assignable)
                if reason is not None:
                    expected = REASON_VIEW_ONLY if u.pk in effective else REASON_NO_ACCESS
                    self.assertEqual(reason, expected)

    def test_flags_and_reasons_on_cards(self):
        for name, u in self.people.items():
            _card(self.board, f"card {name}", assignee=u)
        _card(self.board, "unassigned")
        _card(self.board, "archived", assignee=self.people["nobody"],
              archived_at=datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc))
        flagged = {
            Card.objects.get(pk=f.card_id).title: f.reason
            for f in cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED)
        }
        self.assertEqual(flagged, {
            "card explicit_viewer": REASON_VIEW_ONLY,
            "card explicit_bogus": REASON_NO_ACCESS,
            "card group_viewer": REASON_VIEW_ONLY,
            "card viewer_over_member": REASON_VIEW_ONLY,
            "card nobody": REASON_NO_ACCESS,
            "card inactive_member": REASON_NO_ACCESS,
        })

    def test_deactivated_assignee_with_a_role_is_no_access(self):
        # Deactivation outranks every grant: explicit admin, group admin,
        # ownership and can_access_all_content alike, with or without user_ids.
        parent_admin = self.people["parent_admin"]
        site_admin = self.people["site_admin"]
        User.objects.filter(pk__in=[parent_admin.pk, site_admin.pk, self.owner.pk]).update(is_active=False)
        board = _loaded(self.board)[0]
        for snap in (
            AccessSnapshot([board], user_ids={parent_admin.pk, site_admin.pk, self.owner.pk}),
            AccessSnapshot([board]),
        ):
            for u in (parent_admin, site_admin, self.owner):
                with self.subTest(user=u.username):
                    self.assertEqual(snap.reason(board.pk, u.pk), REASON_NO_ACCESS)
        # Reactivating clears the flag: it is derived, never stored.
        card = _card(self.board, "c", assignee=parent_admin)
        self.assertEqual(
            [(f.card_id, f.reason) for f in cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED, card_ids=[card.pk])],
            [(card.pk, REASON_NO_ACCESS)],
        )
        User.objects.filter(pk=parent_admin.pk).update(is_active=True)
        self.assertEqual(cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED, card_ids=[card.pk]), [])

    def test_absent_input_is_denied_not_skipped(self):
        # AC5 / #1075: no resolvable access resolves to a reason, never to "assignable".
        snap = AccessSnapshot(_loaded(self.board), user_ids=set())
        self.assertEqual(snap.reason(self.board.pk, None), REASON_NO_ACCESS)
        self.assertEqual(snap.reason(999999, self.owner.pk), REASON_NO_ACCESS)
        self.assertEqual(snap.reason(self.board.pk, self.people["nobody"].pk), REASON_NO_ACCESS)
        self.assertEqual(administered_boards(None), [])
        self.assertEqual(cards_needing_reassignment([], reader_roles=ALL_READERS_UNREDACTED), [])

    def test_flag_clears_when_access_is_restored(self):
        card = _card(self.board, "c", assignee=self.people["nobody"])
        self.assertEqual([f.card_id for f in cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED)], [card.pk])
        GroupMembership.objects.create(group=self.parent, user=self.people["nobody"], role=G.MEMBER)
        self.assertEqual(cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED), [])

    def test_query_count_is_fixed_over_the_board_set(self):
        def count(n):
            boards = []
            for i in range(n):
                b = _board(f"b{n}-{i}", self.owner, group=self.child)
                _card(b, "x", assignee=_user(f"gone{n}-{i}"))
                _card(b, "y", assignee=self.people["group_viewer"])
                boards.append(b)
            loaded = _loaded(*boards)
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(len(cards_needing_reassignment(loaded, reader_roles=ALL_READERS_UNREDACTED)), 2 * n)
            return len(ctx.captured_queries)

        self.assertEqual(count(2), count(6))

    def test_admin_ids_match_webhook_board_admins(self):
        from webhooks.notices import board_admin_ids

        snap = AccessSnapshot(_loaded(self.board))
        self.assertEqual(snap.admin_ids(self.board.pk), set(board_admin_ids(self.board)))


class QueueEndpointTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = _user("qadmin")
        self.group = Group.objects.create(name="Eng", owner=self.admin)
        self.sub = Group.objects.create(name="Infra", owner=self.admin, parent=self.group)
        GroupMembership.objects.create(group=self.group, user=self.admin, role=G.ADMIN)
        self.member = _user("qmember")
        self.gone = _user("gone", email="gone@example.com")
        self.viewer = _user("viewer")
        self.board_a = _board("Alpha", self.admin, group=self.sub)
        other_owner = _user("other")
        # Admin of Eng, but an explicit member row on Beta beats the group role.
        # Outside the group: a group admin administers every board in it.
        self.board_b = _board("Beta", other_owner)
        BoardMembership.objects.create(board=self.board_b, user=self.admin, role=R.MEMBER)
        self.board_hidden = _board("Hidden", other_owner)
        BoardMembership.objects.create(board=self.board_a, user=self.member, role=R.MEMBER)
        BoardMembership.objects.create(board=self.board_a, user=self.viewer, role=R.VIEWER)
        self.c1 = _card(self.board_a, "Gone card", assignee=self.gone)
        self.c2 = _card(self.board_a, "Viewer card", assignee=self.viewer)
        self.c_ok = _card(self.board_a, "Fine", assignee=self.member)
        self.c_beta = _card(self.board_b, "Beta card", assignee=self.gone)
        self.c_hidden = _card(self.board_hidden, "Hidden card", assignee=self.gone)

    def _get(self, user, **params):
        self.client.force_authenticate(user)
        return self.client.get(URL, params)

    def test_admin_sees_only_boards_they_administer(self):
        res = self._get(self.admin)
        self.assertEqual(res.status_code, 200)
        rows = res.json()["results"]
        self.assertEqual({r["card"]["title"] for r in rows}, {"Gone card", "Viewer card"})
        self.assertEqual({r["reason"] for r in rows}, {"no_access", "view_only"})
        self.assertEqual(res.json()["boards"], [{"id": self.board_a.pk, "name": "Alpha", "count": 2}])
        self.assertEqual(res.json()["count"], 2)
        for r in rows:
            self.assertNotIn("email", r["assignee"])
        self.assertNotIn(b"gone@example.com", res.content)
        self.assertNotIn(b"Beta card", res.content)
        self.assertNotIn(b"Hidden card", res.content)

    def test_no_window_reaches_a_board_the_caller_does_not_administer(self):
        # The caller picks the window (#3596), so walk it row by row and past the end.
        walked = []
        for offset in range(6):
            body = self._get(self.admin, offset=offset, page_size=1).json()
            self.assertEqual(body["count"], 2)
            self.assertEqual([b["id"] for b in body["boards"]], [self.board_a.pk])
            walked += [r["card"]["id"] for r in body["results"]]
        self.assertEqual(walked, [self.c1.pk, self.c2.pk])

    def test_pending_account_changes_are_refused(self):
        # Same default chain as every other endpoint: a forced password or
        # username change pending refuses both the list and the bulk action.
        for field in ("must_change_password", "must_change_username"):
            User.objects.filter(pk=self.admin.pk).update(**{field: True})
            self.admin.refresh_from_db()
            with self.subTest(field=field):
                self.assertEqual(self._get(self.admin).status_code, 403)
                res = self.client.post(
                    ASSIGN_URL, {"card_ids": [self.c1.pk], "assignee_id": None}, format="json"
                )
                self.assertEqual(res.status_code, 403)
                self.c1.refresh_from_db()
                self.assertEqual(self.c1.assignee_id, self.gone.pk)
            User.objects.filter(pk=self.admin.pk).update(**{field: False})

    def test_site_admin_sees_every_boards_queue(self):
        # can_access_all_content resolves to the site_admin role on every board,
        # including boards they hold no membership on.
        root = _user("root", can_access_all_content=True, is_site_admin=True)
        res = self._get(root)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            {r["card"]["title"] for r in res.json()["results"]},
            {"Gone card", "Viewer card", "Beta card", "Hidden card"},
        )
        self.assertEqual(self._get(root, board=self.board_hidden.pk).json()["count"], 1)

    def test_member_sees_an_empty_queue(self):
        res = self._get(self.member)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["results"], [])

    def test_board_filter_404_without_access_403_without_admin(self):
        self.assertEqual(self._get(self.admin, board=self.board_hidden.pk).status_code, 404)
        self.assertEqual(self._get(self.admin, board=999999).status_code, 404)
        self.assertEqual(self._get(self.member, board=self.board_a.pk).status_code, 403)
        res = self._get(self.admin, board=self.board_a.pk)
        self.assertEqual(res.json()["count"], 2)
        self.assertEqual(self._get(self.admin, board="x").status_code, 400)

    def test_group_filter_narrows_never_widens(self):
        self.assertEqual(self._get(self.admin, group=self.sub.pk).json()["count"], 2)
        other = Group.objects.create(name="Other", owner=self.admin)
        self.assertEqual(self._get(self.admin, group=other.pk).json()["count"], 0)

    def test_board_filter_outside_the_group_filter_keeps_its_own_answer(self):
        # A group that holds none of the named boards must not turn a refusal into an empty list.
        other = Group.objects.create(name="Other", owner=self.admin)
        for board, code in ((self.board_hidden, 404), (self.board_b, 403), (self.board_a, 200)):
            with self.subTest(board=board.name):
                res = self._get(self.admin, board=board.pk, group=other.pk)
                self.assertEqual(res.status_code, code)
                if code == 200:
                    self.assertEqual((res.json()["count"], res.json()["results"]), (0, []))

    def test_anonymous_is_rejected(self):
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(URL).status_code, (401, 403))
        self.assertIn(self.client.post(ASSIGN_URL, {}, format="json").status_code, (401, 403))

    def test_group_filter_the_caller_cannot_see_matches_nothing(self):
        # A stranger's group holding a board with a flagged card: naming it must not
        # surface that board, and must not answer differently from an empty group.
        stranger = _user("stranger")
        secret = Group.objects.create(name="Secret", owner=stranger)
        self.board_hidden.group = secret
        self.board_hidden.save(update_fields=["group"])
        res = self._get(self.admin, group=secret.pk)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["count"], 0)
        self.assertEqual(res.json()["boards"], [])
        self.assertNotIn(b"Hidden card", res.content)
        self.assertEqual(self._get(self.admin, group=999999).json()["count"], 0)

    @override_settings(DEMO_MODE=True)
    def test_demo_mode_refuses_the_bulk_assign(self):
        res = self._assign(self.admin, [self.c1.pk], self.member.pk)
        self.assertEqual(res.status_code, 403)
        self.c1.refresh_from_db()
        self.assertEqual(self.c1.assignee_id, self.gone.pk)
        # The queue itself is a read and stays open in the demo.
        self.assertEqual(self._get(self.admin).status_code, 200)

    def test_pat_scopes(self):
        from accounts.models import PersonalAccessToken

        self.client.force_authenticate(None)
        _, read_only = PersonalAccessToken.generate(self.admin, "ro", scopes=["read"])
        body = {"card_ids": [self.c1.pk], "assignee_id": self.member.pk}
        auth = {"HTTP_AUTHORIZATION": f"Token {read_only}"}
        self.assertEqual(self.client.get(URL, **auth).status_code, 200)
        self.assertEqual(self.client.post(ASSIGN_URL, body, format="json", **auth).status_code, 403)
        self.c1.refresh_from_db()
        self.assertEqual(self.c1.assignee_id, self.gone.pk)
        _, writer = PersonalAccessToken.generate(self.admin, "rw", scopes=["read", "write"])
        res = self.client.post(ASSIGN_URL, body, format="json", HTTP_AUTHORIZATION=f"Token {writer}")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["results"], [{"card_id": self.c1.pk, "status": "assigned", "code": None}])

    def _assign(self, user, card_ids, assignee_id):
        self.client.force_authenticate(user)
        return self.client.post(
            ASSIGN_URL, {"card_ids": card_ids, "assignee_id": assignee_id}, format="json"
        )

    def test_bulk_assign_reports_per_card(self):
        res = self._assign(
            self.admin,
            [self.c1.pk, self.c2.pk, self.c_ok.pk, self.c_beta.pk, self.c_hidden.pk, 999999],
            self.member.pk,
        )
        self.assertEqual(res.status_code, 200)
        codes = {r["card_id"]: (r["status"], r["code"]) for r in res.json()["results"]}
        self.assertEqual(codes, {
            self.c1.pk: ("assigned", None),
            self.c2.pk: ("assigned", None),
            self.c_ok.pk: ("skipped", "not_flagged"),
            self.c_beta.pk: ("skipped", "forbidden"),
            self.c_hidden.pk: ("skipped", "not_found"),
            999999: ("skipped", "not_found"),
        })
        self.c1.refresh_from_db()
        self.assertEqual(self.c1.assignee_id, self.member.pk)
        self.assertEqual(self.c1.assigned_by_id, self.admin.pk)
        act = CardActivity.objects.get(card=self.c1, event_type=CardActivity.EventType.ASSIGNEE_CHANGE)
        self.assertEqual((act.actor_id, act.from_value, act.to_value), (self.admin.pk, "gone", "qmember"))
        self.c_beta.refresh_from_db()
        self.assertEqual(self.c_beta.assignee_id, self.gone.pk)
        self.assertEqual(self._get(self.admin).json()["count"], 0)

    def test_bulk_rejects_unassignable_target_and_unassigns(self):
        res = self._assign(self.admin, [self.c1.pk], self.viewer.pk)
        self.assertEqual(res.json()["results"][0]["code"], "not_assignable")
        res = self._assign(self.admin, [self.c1.pk], None)
        self.assertEqual(res.json()["results"][0]["status"], "assigned")
        self.c1.refresh_from_db()
        self.assertIsNone(self.c1.assignee_id)

    def test_bulk_rejects_inactive_assignee(self):
        self.member.is_active = False
        self.member.save(update_fields=["is_active"])
        res = self._assign(self.admin, [self.c1.pk], self.member.pk)
        self.assertEqual(res.json()["results"][0]["code"], "not_assignable")

    def test_compare_and_set_rederives_flag_under_the_lock(self):
        from unittest import mock

        from boards.views import reassignment as view_mod

        real = view_mod._assign_on_board

        def restore_access_then_assign(*args, **kwargs):
            # Access comes back after the pre-check, before the card lock.
            BoardMembership.objects.create(board=self.board_a, user=self.gone, role=R.MEMBER)
            return real(*args, **kwargs)

        with mock.patch.object(view_mod, "_assign_on_board", side_effect=restore_access_then_assign):
            res = self._assign(self.admin, [self.c1.pk], self.member.pk)
        self.assertEqual(res.json()["results"][0]["code"], "not_flagged")
        self.c1.refresh_from_db()
        self.assertEqual(self.c1.assignee_id, self.gone.pk)

    def test_bulk_validation(self):
        """Every refusal is ``{field: [message]}`` in the rendered body, as serializer errors are (#3596)."""
        not_an_id = ["A valid integer is required."]
        too_many = list(range(1, MAX_BULK_CARDS + 2))
        self.client.force_authenticate(self.admin)
        for payload, expected in (
            ({"card_ids": [], "assignee_id": None}, {"card_ids": ["A non-empty list of card ids is required."]}),
            ({"assignee_id": None}, {"card_ids": ["A non-empty list of card ids is required."]}),
            ({"card_ids": 5, "assignee_id": None}, {"card_ids": ["A non-empty list of card ids is required."]}),
            ({"card_ids": too_many, "assignee_id": None}, {"card_ids": ["At most 100 cards per request."]}),
            ({"card_ids": ["x"], "assignee_id": None}, {"card_ids": not_an_id}),
            ({"card_ids": [True], "assignee_id": None}, {"card_ids": not_an_id}),
            ({"card_ids": [self.c1.pk]}, {"assignee_id": ["Required; null unassigns."]}),
            ({"card_ids": [self.c1.pk], "assignee_id": "x"}, {"assignee_id": not_an_id}),
            ({"card_ids": [self.c1.pk], "assignee_id": 2**70}, {"assignee_id": not_an_id}),
            # Not about a field, so not field-keyed.
            ([1], {"detail": "Request body must be a JSON object."}),
        ):
            with self.subTest(expected=expected, payload=str(payload)[:60]):
                res = self.client.post(ASSIGN_URL, payload, format="json")
                self.assertEqual((res.status_code, res.json()), (400, expected))

    def test_list_filter_errors_are_lists(self):
        for name in ("board", "group"):
            for value in ("x", "-1", "1.5", str(2**70)):
                with self.subTest(name=name, value=value):
                    res = self._get(self.admin, **{name: value})
                    self.assertEqual(
                        (res.status_code, res.json()), (400, {name: ["A valid integer is required."]})
                    )


@override_settings(FRONTEND_URL="https://visiban.test")
class DigestCommandTests(TestCase):
    def setUp(self):
        self.admin = _user("dadmin", email="dadmin@example.com", email_notif_card_assigned=True)
        self.quiet_admin = _user("quiet", email="quiet@example.com")
        self.gone = _user("dgone", email="dgone@example.com", email_notif_card_assigned=True)
        self.board = _board("Ops", self.admin)
        BoardMembership.objects.create(board=self.board, user=self.quiet_admin, role=R.ADMIN)
        self.cards = [_card(self.board, f"Task {i}", assignee=self.gone) for i in range(25)]

    def _bell(self):
        return {
            n.recipient_id: n for n in Notification.objects.filter(
                action_type=Notification.ActionType.NEEDS_REASSIGNMENT
            )
        }

    def test_one_bell_row_per_admin_count_only_upserted_then_cleared(self):
        call_command("notify_needs_reassignment", "--no-email")
        bell = self._bell()
        self.assertEqual(set(bell), {self.admin.pk, self.quiet_admin.pk})
        self.assertEqual(bell[self.admin.pk].verb, "25 cards need reassignment")
        self.assertIsNone(bell[self.admin.pk].card_id)
        self.assertNotIn("Task", bell[self.admin.pk].verb)
        self.assertNotIn(self.gone.pk, bell)
        Notification.objects.filter(pk=bell[self.admin.pk].pk).update(read=True)

        Card.objects.filter(pk__in=[c.pk for c in self.cards[1:]]).update(assignee=None)
        call_command("notify_needs_reassignment", "--no-email")
        again = self._bell()
        self.assertEqual(again[self.admin.pk].pk, bell[self.admin.pk].pk)
        self.assertEqual(again[self.admin.pk].verb, "1 card needs reassignment")
        self.assertFalse(again[self.admin.pk].read)

        # Demoted admin loses the notice; an empty queue clears the rest.
        BoardMembership.objects.filter(board=self.board, user=self.quiet_admin).update(role=R.MEMBER)
        call_command("notify_needs_reassignment", "--no-email")
        self.assertEqual(set(self._bell()), {self.admin.pk})
        Card.objects.filter(pk=self.cards[0].pk).update(assignee=None)
        call_command("notify_needs_reassignment", "--no-email")
        self.assertEqual(self._bell(), {})

    def test_digest_is_one_email_per_opted_in_admin_with_cap(self):
        call_command("notify_needs_reassignment")
        self.assertEqual(len(mail.outbox), 1)
        msg = mail.outbox[0]
        self.assertEqual(msg.to, ["dadmin@example.com"])
        self.assertIn("Ops (25)", msg.body)
        self.assertEqual(msg.body.count("  - Task"), 20)
        self.assertIn("and 5 more: https://visiban.test/needs-reassignment?board=", msg.body)
        self.assertNotIn("dgone", msg.body)

    def test_in_app_toggle_off_keeps_bell_but_sends_no_email(self):
        # Both toggles gate the digest, as for every assignment email
        # (docs/features/notifications.md).
        User.objects.filter(pk=self.admin.pk).update(notif_card_assigned=False)
        call_command("notify_needs_reassignment")
        self.assertEqual(mail.outbox, [])
        self.assertIn(self.admin.pk, self._bell())

    def test_each_admin_counts_the_cards_their_own_queue_lists(self):
        # An all-content assignee with a viewer row reads as view only to a
        # board admin and as assignable to a site admin.
        site = _user(
            "dsite", email="dsite@example.com", email_notif_card_assigned=True,
            is_site_admin=True,
        )
        BoardMembership.objects.create(board=self.board, user=site, role=R.ADMIN)
        assignee = _user("dallcontent", can_access_all_content=True)
        BoardMembership.objects.create(board=self.board, user=assignee, role=R.VIEWER)
        _card(self.board, "Held by a viewer", assignee=assignee)

        call_command("notify_needs_reassignment")

        bell = self._bell()
        self.assertEqual(bell[self.admin.pk].verb, "26 cards need reassignment")
        self.assertEqual(bell[site.pk].verb, "25 cards need reassignment")
        bodies = {m.to[0]: m.body for m in mail.outbox}
        self.assertIn("Ops (26)", bodies["dadmin@example.com"])
        self.assertIn("Ops (25)", bodies["dsite@example.com"])

    def test_digest_flattens_titles_and_carries_notification_headers(self):
        Card.objects.filter(pk=self.cards[0].pk).update(title="Evil\nBcc: x@example.com")
        call_command("notify_needs_reassignment")
        msg = mail.outbox[0]
        self.assertIn("  - Evil Bcc: x@example.com", msg.body)
        self.assertNotIn("\nBcc:", msg.body)
        self.assertEqual(msg.extra_headers["List-Unsubscribe"], "<https://visiban.test/settings>")
        self.assertEqual(msg.extra_headers["Auto-Submitted"], "auto-generated")

    @override_settings(NOTIFICATION_EMAIL_ENABLED=False)
    def test_master_switch_stops_the_digest_but_not_the_bell(self):
        # NOTIFICATION_EMAIL_ENABLED=false stops all notification mail
        # (docs/administration/email.md); the in-app notice is unaffected.
        call_command("notify_needs_reassignment")
        self.assertEqual(mail.outbox, [])
        self.assertEqual(set(self._bell()), {self.admin.pk, self.quiet_admin.pk})

    def test_suppression_block_stops_the_digest(self):
        from boards.notifications_email import suppress_notification_email

        with suppress_notification_email():
            call_command("notify_needs_reassignment")
        self.assertEqual(mail.outbox, [])
        self.assertEqual(set(self._bell()), {self.admin.pk, self.quiet_admin.pk})

    def test_ex_assignee_without_access_gets_nothing(self):
        # AC4: the flagged (no_access) assignee receives no notice of any kind,
        # and an older card notification no longer surfaces in their inbox.
        Notification.objects.create(
            recipient=self.gone, action_type=Notification.ActionType.ASSIGNED,
            verb="You were assigned", card=self.cards[0], board=self.board,
        )
        call_command("notify_needs_reassignment")
        Card.objects.filter(pk=self.cards[0].pk).update(due_date=datetime.date.today())
        self.gone.notif_due_soon = True
        self.gone.save(update_fields=["notif_due_soon"])
        # Positive control: a due-soon assignee who still has access IS notified,
        # so an empty result for the ex-assignee is not a producer that never ran.
        keeper = _user("dkeeper", notif_due_soon=True)
        BoardMembership.objects.create(board=self.board, user=keeper, role=R.MEMBER)
        Card.objects.filter(pk=self.cards[1].pk).update(
            assignee=keeper, due_date=datetime.date.today()
        )
        call_command("notify_due_soon")
        self.assertTrue(Notification.objects.filter(recipient=keeper).exists())
        self.assertFalse(
            Notification.objects.filter(recipient=self.gone).exclude(
                action_type=Notification.ActionType.ASSIGNED
            ).exists()
        )
        self.assertTrue(all("dgone@example.com" not in m.to for m in mail.outbox))
        client = APIClient()
        client.force_authenticate(self.gone)
        self.assertEqual(client.get("/api/v1/notifications/").json(), [])
        self.assertEqual(client.get(URL).json()["results"], [])


class ExAssigneeNoticeMatrixTests(TestCase):
    """AC4: a flagged (no_access) ex-assignee is told nothing, on every producer.

    WebSocket: a member who lost access is refused/evicted, proved by
    test_consumer_access_recheck.BoardConsumerAccessRecheckUnitTests
    .test_removed_member_is_evicted_on_the_next_frame_after_the_window.

    Each test pairs the ex-assignee's empty result with a positive control (an
    admin who does get the notice, or the same call succeeding for them), so a
    producer that silently stopped working altogether cannot pass. Every opt-in
    the ex-assignee could hold is turned on.
    """

    def setUp(self):
        self.admin = _user(
            "madmin", notif_stale=True, notif_card_moved=True, notif_comment_added=True,
        )
        self.gone = _user(
            "mgone", email="mgone@example.com", notif_stale=True, notif_card_moved=True,
            notif_mentioned=True, notif_comment_added=True, notif_due_soon=True,
            email_notif_card_moved=True, email_notif_mentioned=True,
            email_notif_comment_added=True,
        )
        self.board = _board("Matrix", self.admin)
        self.card = _card(self.board, "Matrix card", assignee=self.gone)
        # The card's other implicit watcher (its creator) is a member, so the
        # comment fan-out has a recipient to prove it ran.
        self.member = _user("mmember", notif_comment_added=True)
        BoardMembership.objects.create(board=self.board, user=self.member, role=R.MEMBER)
        Card.objects.filter(pk=self.card.pk).update(created_by=self.member)
        self.assertEqual(
            [(f.card_id, f.reason) for f in cards_needing_reassignment(_loaded(self.board), reader_roles=ALL_READERS_UNREDACTED)],
            [(self.card.pk, REASON_NO_ACCESS)],
        )

    def _gone_rows(self):
        return Notification.objects.filter(recipient=self.gone)

    def test_stale_card_notice(self):
        Board.objects.filter(pk=self.board.pk).update(staleness_threshold_days=1)
        mv = CardMovement.objects.create(
            card=self.card, from_column=None, from_swimlane=None,
            to_column=self.board.columns.first(), to_swimlane=self.board.swimlanes.first(),
            moved_by=self.admin,
        )
        CardMovement.objects.filter(pk=mv.pk).update(moved_at=timezone.now() - datetime.timedelta(days=30))
        Notification.objects.all().delete()
        call_command("notify_stale_cards", verbosity=0)
        self.assertTrue(Notification.objects.filter(
            recipient=self.admin, action_type=Notification.ActionType.STALE, card=self.card,
        ).exists())
        self.assertFalse(self._gone_rows().exists())

    def test_card_moved_notice(self):
        CardMovement.objects.create(
            card=self.card, from_column=None, from_swimlane=None,
            to_column=self.board.columns.first(), to_swimlane=self.board.swimlanes.first(),
            moved_by=self.admin, to_column_name="Todo",
        )
        self.assertFalse(self._gone_rows().exists())
        self.assertTrue(all("mgone@example.com" not in m.to for m in mail.outbox))

    def test_comment_mention_and_watcher_notices(self):
        client = APIClient()
        client.force_authenticate(self.admin)
        res = client.post(
            f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/comments/",
            {"body": "@mgone can you take a look?"},
        )
        self.assertEqual(res.status_code, 201)
        self.assertTrue(Notification.objects.filter(
            recipient=self.member, action_type=Notification.ActionType.COMMENT_ADDED,
        ).exists())
        self.assertFalse(self._gone_rows().exists())
        self.assertTrue(all("mgone@example.com" not in m.to for m in mail.outbox))

    def test_change_feed_is_refused(self):
        client = APIClient()
        client.force_authenticate(self.admin)
        self.assertEqual(client.get(f"/api/v1/boards/{self.board.pk}/events/").status_code, 200)
        client.force_authenticate(self.gone)
        res = client.get(f"/api/v1/boards/{self.board.pk}/events/")
        self.assertIn(res.status_code, (403, 404))
        self.assertNotIn(b"Matrix card", res.content)

    @unittest.skipUnless(
        settings.MCP_SERVER_ENABLED, "MCP server disabled; set MCP_SERVER_ENABLED=true to run these."
    )
    def test_mcp_list_cards_with_assignee_filter(self):
        from mcp_server import tools
        from mcp_server.context import reset_current_user, set_current_user

        def list_as(user):
            token = set_current_user(user)
            try:
                return tools.list_cards(board_id=self.board.pk, assignee="mgone")
            finally:
                reset_current_user(token)

        self.assertEqual([c["title"] for c in list_as(self.admin)], ["Matrix card"])
        result = list_as(self.gone)
        self.assertIsInstance(result, dict)
        self.assertIn("error", result)
        self.assertNotIn("Matrix card", str(result))


# Pinned by perf-check: administered_boards (board + role reads) plus the fixed
# five of cards_needing_reassignment, whatever the number of cards or assignees.
CUE_QUERY_BUDGET = 9


def _cue_url(board_id):
    return f"/api/v1/boards/{board_id}/needs-reassignment/"


class BoardCueEndpointTests(TestCase):
    """The in-board Needs reassignment cue (#3203): board admins only.

    Owner ruling 2026-12-16: in 1.3 the cue's card ids and reasons reach board
    admins and nobody else, because a per-card flag tells its reader that a
    teammate lost access or was deactivated. Served from its own endpoint, never
    from a per-card transport.
    """

    def setUp(self):
        self.client = APIClient()
        self.owner = _user("cue_owner")
        self.group = Group.objects.create(name="CueGroup", owner=self.owner)
        self.board = _board("Cue", self.owner, group=self.group)
        self.explicit_admin = _user("cue_explicit_admin")
        BoardMembership.objects.create(board=self.board, user=self.explicit_admin, role=R.ADMIN)
        self.group_admin = _user("cue_group_admin")
        GroupMembership.objects.create(group=self.group, user=self.group_admin, role=G.ADMIN)
        # A group admin is a board admin whatever an older, lower board row says.
        self.demoted = _user("cue_demoted")
        GroupMembership.objects.create(group=self.group, user=self.demoted, role=G.ADMIN)
        BoardMembership.objects.create(board=self.board, user=self.demoted, role=R.MEMBER)
        self.site_admin = _user("cue_root", can_access_all_content=True, is_site_admin=True)
        self.member = _user("cue_member")
        BoardMembership.objects.create(board=self.board, user=self.member, role=R.MEMBER)
        self.viewer = _user("cue_viewer")
        BoardMembership.objects.create(board=self.board, user=self.viewer, role=R.VIEWER)
        self.collaborator = _user("cue_collaborator")
        BoardMembership.objects.create(board=self.board, user=self.collaborator, role=R.COLLABORATOR)
        self.outsider = _user("cue_outsider")
        self.gone = _user("cue_gone")
        self.c_gone = _card(self.board, "Gone card", assignee=self.gone)
        self.c_view = _card(self.board, "Viewer card", assignee=self.viewer)
        _card(self.board, "Fine card", assignee=self.member)
        _card(self.board, "Unassigned card")
        _card(self.board, "Archived gone card", assignee=self.gone, archived_at=timezone.now())

    def _get(self, user, board_id=None):
        self.client.force_authenticate(user)
        return self.client.get(_cue_url(board_id or self.board.pk))

    def _expected(self):
        return [
            {"card_id": self.c_gone.pk, "reason": "no_access"},
            {"card_id": self.c_view.pk, "reason": "view_only"},
        ]

    def test_role_by_field_only_board_admins_get_ids_and_reasons(self):
        admins = {
            "owner": self.owner,
            "explicit admin": self.explicit_admin,
            "inherited group admin": self.group_admin,
            "group admin with a lower explicit row": self.demoted,
            "site admin": self.site_admin,
        }
        for label, user in admins.items():
            with self.subTest(role=label):
                res = self._get(user)
                self.assertEqual(res.status_code, 200)
                body = res.json()
                self.assertEqual(set(body), {"board", "count", "cards"})
                self.assertEqual(body["board"], self.board.pk)
                self.assertEqual(body["count"], 2)
                self.assertEqual(body["cards"], self._expected())
                for row in body["cards"]:
                    self.assertEqual(set(row), {"card_id", "reason"})
        refused = {
            "member": (self.member, 403),
            "viewer": (self.viewer, 403),
            "collaborator": (self.collaborator, 403),
            "no access": (self.outsider, 404),
        }
        for label, (user, status_code) in refused.items():
            with self.subTest(role=label):
                res = self._get(user)
                self.assertEqual(res.status_code, status_code)
                self.assertNotIn("cards", res.json())
                self.assertNotIn("count", res.json())
                for reason in ("no_access", "view_only"):
                    self.assertNotIn(reason.encode(), res.content)
        self.client.force_authenticate(None)
        res = self.client.get(_cue_url(self.board.pk))
        self.assertIn(res.status_code, (401, 403))
        self.assertNotIn(b"no_access", res.content)

    def test_unknown_board_is_a_404_like_a_board_without_access(self):
        self.assertEqual(self._get(self.owner, board_id=999999).status_code, 404)
        self.assertEqual(self._get(self.outsider).status_code, 404)

    def test_access_change_is_reflected_on_the_next_read(self):
        BoardMembership.objects.filter(board=self.board, user=self.explicit_admin).update(role=R.MEMBER)
        self.assertEqual(self._get(self.explicit_admin).status_code, 403)
        # The flag clears the moment the assignee's access comes back.
        BoardMembership.objects.create(board=self.board, user=self.gone, role=R.MEMBER)
        self.assertEqual(self._get(self.owner).json()["cards"], [{"card_id": self.c_view.pk, "reason": "view_only"}])

    def test_pending_account_change_is_refused(self):
        for field in ("must_change_password", "must_change_username"):
            User.objects.filter(pk=self.owner.pk).update(**{field: True})
            self.owner.refresh_from_db()
            with self.subTest(field=field):
                res = self._get(self.owner)
                self.assertEqual(res.status_code, 403)
                self.assertNotIn(b"no_access", res.content)
            User.objects.filter(pk=self.owner.pk).update(**{field: False})

    def test_count_matches_the_site_queue_for_a_board_admin(self):
        # Same server predicate as the site Needs reassignment page: the board's
        # count there (the ?board= filter and the board facet) equals the cue's.
        for user in (self.owner, self.group_admin, self.site_admin):
            with self.subTest(user=user.username):
                cue = self._get(user).json()
                site = self.client.get(URL, {"board": self.board.pk}).json()
                self.assertEqual(cue["count"], site["count"])
                facet = {b["id"]: b["count"] for b in self.client.get(URL).json()["boards"]}
                self.assertEqual(cue["count"], facet[self.board.pk])
                self.assertEqual(
                    {r["card_id"] for r in cue["cards"]}, {r["card"]["id"] for r in site["results"]}
                )

    def test_query_count_does_not_grow_with_flagged_cards(self):
        self.client.force_authenticate(self.owner)
        with CaptureQueriesContext(connection) as small:
            self.client.get(_cue_url(self.board.pk))
        for i in range(6):
            _card(self.board, f"More gone {i}", assignee=_user(f"cue_more_gone_{i}"))
        with CaptureQueriesContext(connection) as large:
            res = self.client.get(_cue_url(self.board.pk))
        self.assertEqual(res.json()["count"], 8)
        self.assertEqual(len(small), len(large))
        self.assertEqual(len(large), CUE_QUERY_BUDGET, [q["sql"][:80] for q in large.captured_queries])

    def test_no_flag_on_any_per_card_transport(self):
        # The cue is never folded into a card payload: not the board's /full/,
        # the card list, the card itself, nor the MCP card shape.
        self.client.force_authenticate(self.owner)
        urls = [
            f"/api/v1/boards/{self.board.pk}/full/",
            f"/api/v1/boards/{self.board.pk}/cards/",
            f"/api/v1/boards/{self.board.pk}/cards/{self.c_gone.pk}/",
        ]
        for url in urls:
            with self.subTest(url=url):
                res = self.client.get(url)
                self.assertEqual(res.status_code, 200)
                for marker in (b"needs_reassignment", b"no_access", b"view_only"):
                    self.assertNotIn(marker, res.content)
        from boards.serializers import CardSerializer

        self.assertFalse([f for f in CardSerializer().fields if "reassign" in f])
        from mcp_server.tools import _serialize_card

        shape = _serialize_card(Card.objects.get(pk=self.c_gone.pk))
        self.assertFalse([k for k in shape if "reassign" in k or k == "reason"])


class BoardCueAbsentInputTests(TestCase):
    """#1075: the cue's gate denies when its subject or board can't be resolved."""

    def setUp(self):
        self.owner = _user("cue_absent_owner")
        self.board = _board("CueAbsent", self.owner)
        _card(self.board, "Gone card", assignee=_user("cue_absent_gone"))

    def _call(self, user, board_pk):
        from django.contrib.auth.models import AnonymousUser
        from rest_framework.test import APIRequestFactory

        from boards.views.reassignment import BoardNeedsReassignmentView

        request = APIRequestFactory().get("/")
        request.user = user if user is not None else AnonymousUser()
        return BoardNeedsReassignmentView().get(request, board_pk=board_pk)

    def test_populated_case_serves_the_board(self):
        self.assertEqual(self._call(self.owner, self.board.pk).data["count"], 1)

    def test_missing_board_is_refused(self):
        from rest_framework.exceptions import NotFound

        with self.assertRaises(NotFound):
            self._call(self.owner, None)

    def test_missing_user_is_refused_not_served_empty(self):
        from rest_framework.exceptions import PermissionDenied

        for user in (None, AnonymousUserLike()):
            with self.subTest(user=user), self.assertRaises(PermissionDenied):
                self._call(user, self.board.pk)


class AnonymousUserLike:
    """A user object with no session: ``is_authenticated`` is False."""

    is_authenticated = False
    can_access_all_content = False

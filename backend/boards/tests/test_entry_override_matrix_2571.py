"""The entry-requirements override matrix in one place (#2571).

#2571's "Move anyway" surfaces show or hide the override per role, and the
client's eligibility helper mirrors ``_require_force``. These pin every cell
of the owner decision of 2026-11-27 against the move endpoint, so a client
that offers a button the server refuses (or the reverse) fails here first:

* board admins may override a Block column, with a reason;
* the card's assignee (member role) may too, only while the board switch is
  on and somebody else assigned them (``assigned_by`` set and not the actor);
* a NULL ``assigned_by`` and a self-assignment are refused (fail closed, #1075);
* viewers and collaborators never qualify, even as the assignee;
* a Hard column refuses everyone;
* the reason is required for every entry override, stripped, at most 500
  characters, and readable on the private card payload only.
"""

from boards.models import BoardMembership, Card, CardOverride
from boards.services.errors import OVERRIDE_REASON_MAX_LENGTH, ForceNotPermitted

from .test_entry_requirements_1923 import _Fixture

R = BoardMembership.Role


class EntryOverrideMatrixTests(_Fixture):
    def setUp(self):
        super().setUp()
        self._require("block")

    def _assign(self, assignee, assigned_by, *, switch=True):
        Card.objects.filter(pk=self.card.pk).update(assignee=assignee, assigned_by=assigned_by)
        self.card.refresh_from_db()
        self.board.allow_assignee_override = switch
        self.board.save(update_fields=["allow_assignee_override"])

    def _assert_not_moved(self):
        self.card.refresh_from_db()
        self.assertEqual(self.card.column_id, self.src.pk)
        self.assertFalse(CardOverride.objects.filter(card=self.card).exists())

    def test_admin_overrides_with_a_reason(self):
        resp = self._move(self.admin, force=True, reason="Signed off by legal")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(CardOverride.objects.get(card=self.card).actor_basis, "admin")

    def test_admin_whitespace_reason_counts_as_missing(self):
        resp = self._move(self.admin, force=True, reason="   ")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["code"], "override_reason_required")
        self._assert_not_moved()

    def test_assignee_with_the_switch_on_overrides(self):
        self._assign(self.member, self.admin, switch=True)
        resp = self._move(self.member, force=True, reason="I own this deal")
        self.assertEqual(resp.status_code, 200, resp.content)
        row = CardOverride.objects.get(card=self.card)
        self.assertEqual((row.actor_basis, row.assigned_by_id), ("assignee", self.admin.pk))

    def test_assignee_with_the_switch_off_is_refused_with_the_admins_only_wording(self):
        self._assign(self.member, self.admin, switch=False)
        resp = self._move(self.member, force=True, reason="I own this deal")
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(resp.json()["detail"], ForceNotPermitted._DETAIL["entry_requirements"])
        self._assert_not_moved()

    def test_assignee_with_a_null_assigned_by_is_refused(self):
        # Absent input fails closed (#1075): legacy and imported assignments.
        self._assign(self.member, None, switch=True)
        resp = self._move(self.member, force=True, reason="mine")
        self.assertEqual(resp.status_code, 403)
        self.assertEqual(resp.json()["detail"], ForceNotPermitted._ASSIGNEE_ON_DETAIL_ENTRY)
        self.assertNotIn("reason", resp.json())
        self._assert_not_moved()

    def test_self_assigned_member_is_refused_with_the_self_assigned_reason(self):
        self._assign(self.member, self.member, switch=True)
        resp = self._move(self.member, force=True, reason="mine")
        self.assertEqual(resp.status_code, 403)
        body = resp.json()
        self.assertEqual(body["reason"], "self_assigned")
        self.assertEqual(body["detail"], ForceNotPermitted.SELF_ASSIGNED_DETAIL)
        self._assert_not_moved()

    def test_viewer_and_collaborator_assignees_never_qualify(self):
        collaborator = self._user("er_collab", R.COLLABORATOR)
        for user in (self.viewer, collaborator):
            with self.subTest(user=user.username):
                self._assign(user, self.admin, switch=True)
                resp = self._move(user, force=True, reason="mine")
                self.assertEqual(resp.status_code, 403, resp.content)
                self._assert_not_moved()

    def test_hard_refuses_the_admin_and_the_eligible_assignee(self):
        self.dst.entry_enforcement = "hard"
        self.dst.save(update_fields=["entry_enforcement"])
        self._assign(self.member, self.admin, switch=True)
        for user in (self.admin, self.member):
            with self.subTest(user=user.username):
                resp = self._move(user, force=True, reason="please")
                self.assertEqual(resp.status_code, 409)
                self.assertEqual(resp.json()["mode"], "hard")
                self._assert_not_moved()

    def test_reason_at_the_limit_is_accepted_and_one_past_it_is_refused(self):
        too_long = self._move(self.admin, force=True, reason="x" * (OVERRIDE_REASON_MAX_LENGTH + 1))
        self.assertEqual(too_long.status_code, 400)
        self.assertIn("override_reason", too_long.json())
        self._assert_not_moved()
        ok = self._move(self.admin, force=True, reason="y" * OVERRIDE_REASON_MAX_LENGTH)
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(len(CardOverride.objects.get(card=self.card).reason), OVERRIDE_REASON_MAX_LENGTH)

    def test_reason_reaches_the_private_card_payload(self):
        resp = self._move(self.admin, force=True, reason="  Customer signed  ")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["card"]["entry_override_reason"], "Customer signed")
        self.assertIsNotNone(resp.json()["card"]["entry_override_at"])

    def _user(self, username, role):
        from accounts.models import User

        user = User.objects.create_user(username=username, password="pass")
        BoardMembership.objects.create(board=self.board, user=user, role=role)
        return user
